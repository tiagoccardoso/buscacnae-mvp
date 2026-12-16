"use server";

import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/server";
import { sql } from "@/lib/db";
import { AcquisitionError, createOrderFromQuote, createQuote, type AcquisitionCategory } from "@/lib/acquisition/core";
import { buildQuoteFilters } from "@/lib/acquisition/filters";
import { casaDosDadosAcquisitionProvider, isAcquisitionFlowEnabled, startOrderCheckout } from "@/lib/acquisition/service";
import { isCasaDosDadosError } from "@/lib/discovery/providers/casadosdados";
import { getStripeClient } from "@/lib/stripe";
import { getNumericSetting } from "@/lib/settings/platform-settings";
import { runWithUsageContext } from "@/lib/usage/context";
import { parseNumber } from "@/lib/utils";

const CATEGORIES: AcquisitionCategory[] = ["basic", "phone", "email", "complete"];

function text(formData: FormData, name: string) {
  return String(formData.get(name) ?? "").trim();
}

function numberOrNull(value: string) {
  return value ? parseNumber(value) : null;
}

/** Busca → cotação: conta por categoria e leva à tela de orçamento. Nada é comprado aqui. */
export async function createQuoteAction(formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in?message=Faça login para continuar.");
  if (!isAcquisitionFlowEnabled()) redirect("/dashboard/search");

  const yearText = text(formData, "activityStartYear");
  const built = buildQuoteFilters({
    cnae: text(formData, "cnae"),
    stateCode: text(formData, "stateCode"),
    cityName: text(formData, "cityName"),
    citySelection: text(formData, "citySelection"),
    stateWide: formData.get("stateWide") === "on",
    companySizes: text(formData, "companySizes").split(/\n+/).map((item) => item.trim()).filter(Boolean),
    simplesOnly: formData.get("simplesOnly") === "on",
    capitalSocialMin: numberOrNull(text(formData, "capitalSocialMin")),
    capitalSocialMax: numberOrNull(text(formData, "capitalSocialMax")),
    activityStartYear: yearText ? Number(yearText) : null,
    activityStartYearExact: formData.get("activityStartYearExact") === "on"
  });
  if (!built.ok) redirect(`/dashboard/search?error=${encodeURIComponent(built.error)}`);

  let quoteId: string;
  try {
    const [ttlHours, maxQuotesPerHour, maxQuotesPerDay] = await Promise.all([
      getNumericSetting("cache.count_ttl_hours"),
      getNumericSetting("limits.quotes_per_hour"),
      getNumericSetting("limits.quotes_per_day")
    ]);
    const quote = await runWithUsageContext({ profileId: user.id, feature: "quote", reason: "pre_payment_count" }, () =>
      createQuote({ profileId: user.id, filters: built.filters, provider: casaDosDadosAcquisitionProvider, ttlHours, maxQuotesPerHour, maxQuotesPerDay })
    );
    quoteId = quote.id;
  } catch (error) {
    const message = error instanceof AcquisitionError
      ? error.message
      : isCasaDosDadosError(error)
        ? "Não foi possível consultar o volume agora. Tente novamente em instantes."
        : "Não foi possível montar o orçamento. Tente novamente.";
    redirect(`/dashboard/search?error=${encodeURIComponent(message)}`);
  }
  redirect(`/dashboard/cotacao/${quoteId}`);
}

/** Orçamento → pedido + checkout. A aquisição só começa depois do pagamento confirmado pelo Stripe. */
export async function createOrderAction(formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in?message=Faça login para continuar.");
  if (!isAcquisitionFlowEnabled()) redirect("/dashboard/search");

  const quoteId = text(formData, "quoteId");
  const category = text(formData, "category") as AcquisitionCategory;
  const quantity = Math.trunc(Number(text(formData, "quantity")));
  const back = (message: string): never => redirect(`/dashboard/cotacao/${encodeURIComponent(quoteId)}?error=${encodeURIComponent(message)}`);
  if (!CATEGORIES.includes(category)) back("Escolha uma categoria.");
  if (!Number.isInteger(quantity) || quantity < 1) back("Informe a quantidade de empresas.");

  let checkoutUrl: string | null = null;
  try {
    const order = await createOrderFromQuote({ profileId: user.id, quoteId, category, quantity });
    const base = (await import("@/lib/env")).getBaseUrl();
    const session = await startOrderCheckout(order, {
      successUrl: new URL(`/dashboard/pedidos/${order.id}?pago=1`, base).toString(),
      cancelUrl: new URL(`/dashboard/cotacao/${quoteId}`, base).toString(),
      customerEmail: user.email
    });
    checkoutUrl = session.url ?? null;
  } catch (error) {
    if (error instanceof AcquisitionError) back(error.message);
    console.error("[cotacao] falha ao criar pedido", error instanceof Error ? error.message : "erro");
    back("Não foi possível iniciar o pagamento. Tente novamente.");
  }
  if (!checkoutUrl) back("Não foi possível iniciar o pagamento. Tente novamente.");
  redirect(checkoutUrl as string);
}

/** Cancela um pedido ainda não pago do próprio cliente. */
export async function cancelPendingOrderAction(formData: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in?message=Faça login para continuar.");
  const orderId = text(formData, "orderId");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) redirect("/dashboard/history");
  const rows = (await sql`SELECT stripe_checkout_session_id FROM acquisition_orders WHERE id = ${orderId} AND profile_id = ${user.id} AND status = 'pending_payment'`) as Array<{ stripe_checkout_session_id: string | null }>;
  if (rows[0]) {
    const sessionId = rows[0].stripe_checkout_session_id;
    if (sessionId) {
      // Nunca cancela um pedido com pagamento em curso: pago/aguardando confirmação segue o fluxo normal; sessão aberta é expirada.
      try {
        const stripe = getStripeClient();
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (session.status === "complete" || session.payment_status === "paid") redirect(`/dashboard/pedidos/${orderId}?pago=1`);
        if (session.status === "open") await stripe.checkout.sessions.expire(sessionId);
      } catch (error) {
        if (error instanceof Error && error.message === "NEXT_REDIRECT") throw error;
        if ((error as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw error;
        console.error("[cotacao] não foi possível confirmar o checkout antes de cancelar", error instanceof Error ? error.message : "erro");
        redirect(`/dashboard/pedidos/${orderId}`);
      }
    }
    await sql`UPDATE acquisition_orders SET status = 'failed', last_error = 'Cancelado pelo cliente.', updated_at = NOW() WHERE id = ${orderId} AND profile_id = ${user.id} AND status = 'pending_payment'`;
  }
  redirect("/dashboard/history");
}
