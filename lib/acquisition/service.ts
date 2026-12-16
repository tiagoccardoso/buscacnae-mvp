import { createHash } from "node:crypto";
import { sql } from "@/lib/db";
import { fetchCasaDosDadosPage } from "@/lib/discovery/providers/casadosdados";
import { getCostConfig } from "@/lib/admin/metrics";
import { getNumericSetting } from "@/lib/settings/platform-settings";
import { runWithUsageContext } from "@/lib/usage/context";
import { createOneTimeCheckoutSession, getStripeClient } from "@/lib/stripe";
import {
  categoryFilterFlags,
  confirmOrderPaid,
  listStalledOrderIds,
  listUnsettledOrderIds,
  releaseUnusedCredits,
  markOrderUnpaid,
  parseAcquisitionPaidEvent,
  parseAcquisitionUnpaidEvent,
  runAcquisitionStep,
  settlePartialOrder,
  type AcquisitionProvider,
  type OrderRow
} from "@/lib/acquisition/core";

/** A flag controla só a CRIAÇÃO de pedidos novos; pagamentos de pedidos já criados são sempre tratados. */
export function isAcquisitionFlowEnabled(): boolean {
  return process.env.ACQUISITION_FLOW_ENABLED === "true";
}

/**
 * Teto de créditos reservados por ciclo: o valor configurado no painel; com 0, os créditos do plano cadastrado;
 * só sem plano cadastrado não há teto (o painel de eficiência alerta).
 */
async function creditLimit(): Promise<number | null> {
  const value = await getNumericSetting("budget.cycle_credit_limit");
  if (value > 0) return value;
  const plan = await getCostConfig("casadosdados");
  return plan?.creditsTotal && plan.creditsTotal > 0 ? plan.creditsTotal : null;
}

export const casaDosDadosAcquisitionProvider: AcquisitionProvider = {
  async fetchPage(filters, category, page, limit) {
    const flags = categoryFilterFlags(category);
    const result = await fetchCasaDosDadosPage({ ...(filters as Record<string, unknown>), ...flags } as never, page, limit);
    return { total: result.total, cnpjs: result.cnpjs, rows: result.rows, items: result.items };
  }
};

/** Cria (ou reaproveita) o checkout do pedido: um pedido pendente tem no máximo UMA sessão de pagamento aberta. */
export async function startOrderCheckout(order: OrderRow, urls: { successUrl: string; cancelUrl: string; customerEmail?: string | null }) {
  if (order.status !== "pending_payment") throw new Error("Pedido não está aguardando pagamento.");
  const stripe = getStripeClient();
  if (order.stripe_checkout_session_id) {
    const existing = await stripe.checkout.sessions.retrieve(order.stripe_checkout_session_id);
    if (existing.status === "open") return existing;
  }
  const session = await createOneTimeCheckoutSession({
    // Parâmetros estáveis + chave de idempotência por pedido: chamadas simultâneas ou repetidas devolvem a MESMA sessão.
    idempotencyKey: `acq-checkout:${order.id}`,
    amountCents: order.amount_cents,
    currency: order.currency,
    orderId: order.id,
    orderAccessToken: createHash("sha256").update(`acq:${order.id}`).digest("hex").slice(0, 32),
    successUrl: urls.successUrl,
    cancelUrl: urls.cancelUrl,
    customerEmail: urls.customerEmail,
    productName: "Lista de empresas",
    productDescription: `${order.contracted_quantity} empresas`,
    metadata: { acquisition_order_id: order.id }
  });
  await sql`UPDATE acquisition_orders SET stripe_checkout_session_id = ${session.id}, updated_at = NOW() WHERE id = ${order.id} AND status = 'pending_payment'`;
  return session;
}

async function refundViaStripe(orderId: string) {
  return settlePartialOrder(orderId, async ({ paymentIntentId, amountCents, idempotencyKey }) => {
    await getStripeClient().refunds.create(
      { payment_intent: paymentIntentId, amount: amountCents, reason: "requested_by_customer", metadata: { acquisition_order_id: orderId } },
      { idempotencyKey }
    );
  });
}

/** Trabalho do pedido depois do pagamento: um lote de aquisição e, se não entregou tudo, o reembolso proporcional. */
export async function processPaidOrder(orderId: string, options: { maxPagesPerStep?: number } = {}) {
  const step = await runWithUsageContext({ feature: "acquisition", reason: "post_payment_acquisition" }, async () =>
    runAcquisitionStep({ orderId, provider: casaDosDadosAcquisitionProvider, creditLimit: await creditLimit(), maxPagesPerStep: options.maxPagesPerStep })
  );
  if (step.status === "partially_fulfilled" || step.status === "failed") await refundViaStripe(orderId);
  return step;
}

/** Retomada (cron): continua pedidos pagos parados e conclui reembolsos pendentes. */
export async function resumeStalledOrders(limit = 5) {
  const ids = await listStalledOrderIds(120, limit);
  const results: Array<{ orderId: string; status: string }> = [];
  for (const id of ids) {
    try {
      const step = await processPaidOrder(id);
      results.push({ orderId: id, status: step.status });
    } catch (error) {
      console.error("[aquisicao] retomada falhou", id, error instanceof Error ? error.message : "erro");
      results.push({ orderId: id, status: "error" });
    }
  }
  for (const id of await listUnsettledOrderIds(120, limit)) {
    await refundViaStripe(id).catch((error) => console.error("[aquisicao] reembolso do pedido terminal falhou", id, error instanceof Error ? error.message : "erro"));
    await releaseUnusedCredits(id).catch(() => undefined);
  }
  const pendingRefunds = (await sql`SELECT id FROM acquisition_orders WHERE refund_pending_cents > 0 AND updated_at < NOW() - INTERVAL '2 minutes' LIMIT ${limit}`) as Array<{ id: string }>;
  for (const row of pendingRefunds) await refundViaStripe(row.id).catch((error) => console.error("[aquisicao] reembolso pendente falhou", row.id, error instanceof Error ? error.message : "erro"));
  return results;
}

/** Devolve true se o evento era de aquisição (e já foi tratado); false = deixa o fluxo antigo tratar. */
export async function handleAcquisitionStripeEvent(event: Parameters<typeof parseAcquisitionPaidEvent>[0], schedule: (task: () => Promise<unknown>) => void): Promise<boolean> {
  const unpaidOrder = parseAcquisitionUnpaidEvent(event);
  if (unpaidOrder) {
    await markOrderUnpaid(unpaidOrder);
    return true;
  }
  const paid = parseAcquisitionPaidEvent(event);
  if (!paid) return false;
  const outcome = await confirmOrderPaid(paid);
  if (outcome === "paid") {
    schedule(() => processPaidOrder(paid.orderId).catch((error) => console.error("[aquisicao] falha no lote", error instanceof Error ? error.message : "erro")));
  } else if (outcome === "mismatch") {
    // Pagamento que não corresponde ao pedido (valor/moeda/pedido inexistente): nada é adquirido e o valor é devolvido.
    console.error("[aquisicao] pagamento divergente; reembolsando", paid.orderId, paid.eventId);
    if (paid.paymentIntentId && paid.amountTotalCents > 0) {
      try {
        await getStripeClient().refunds.create(
          { payment_intent: paid.paymentIntentId, amount: paid.amountTotalCents, metadata: { acquisition_order_id: paid.orderId, reason: "mismatch" } },
          { idempotencyKey: `acq-mismatch:${paid.eventId}` }
        );
      } catch (error) {
        // Libera o evento para o Stripe reenviar e o reembolso ser tentado de novo (mesma chave de idempotência).
        await sql`DELETE FROM stripe_processed_events WHERE event_id = ${paid.eventId}`;
        throw error;
      }
    }
  }
  return true;
}
