import { createHash } from "node:crypto";
import { sql } from "@/lib/db";
import { LEAD_PRICING_TABLE, type LeadPricingTierKey } from "@/lib/lead-pricing";
import { deliveryColumns, MAX_ORDER_QUANTITY, MAX_PENDING_ORDERS_PER_PROFILE, MIN_CHARGE_CENTS } from "@/lib/acquisition/filters";
import { acquireProviderLease, releaseProviderLease } from "@/lib/usage/lease";

/**
 * Compra com cotação: Filtros → Contagem → Orçamento → Pagamento confirmado → Aquisição → Entrega.
 * Regras de cobrança do plano (informadas pelo operador): por registro retornado; consulta por CNPJ = 1 registro;
 * vazio/erro não consomem. Por isso só se adquire DEPOIS do pagamento e exatamente a quantidade vendida.
 * Sem `server-only`: a lógica de banco/Stripe é testável com PGlite e um provedor simulado.
 */

export type AcquisitionCategory = LeadPricingTierKey; // basic | phone | email | complete

export type AcquisitionFilters = Record<string, unknown>;

/** Cada categoria (cumulativa) vira um filtro de "mais_filtros" da pesquisa. */
export function categoryFilterFlags(category: AcquisitionCategory): { requirePhone: boolean; requireEmail: boolean } {
  return {
    requirePhone: category === "phone" || category === "complete",
    requireEmail: category === "email" || category === "complete"
  };
}

export function unitAmountCents(category: AcquisitionCategory): number {
  const tier = LEAD_PRICING_TABLE.find((entry) => entry.key === category);
  if (!tier) throw new Error("Categoria inválida.");
  return tier.unitAmountCents;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonicalize(v)])
    );
  }
  return value;
}

/** Chave determinística: a mesma pesquisa sempre gera o mesmo hash (ordem das chaves e vazios não importam). */
export function hashFilters(filters: AcquisitionFilters): string {
  return createHash("sha256").update(JSON.stringify(canonicalize(filters))).digest("hex");
}

/* ------------------------------ provedor ------------------------------ */

export interface AcquisitionProvider {
  /** Página com `limit` registros. `total` é o total do filtro informado pelo fornecedor (se vier). */
  fetchPage(filters: AcquisitionFilters, category: AcquisitionCategory, page: number, limit: number): Promise<{ total: number | null; cnpjs: string[]; /** linhas devolvidas (o que o plano cobra); padrão: cnpjs.length */ rows?: number; /** dados de entrega alinhados a `cnpjs` */ items?: Array<Record<string, unknown> | null> }>;
}

/* ------------------------------ cotação ------------------------------ */

export type QuoteCounts = Record<AcquisitionCategory, number>;
export type Quote = { id: string; counts: QuoteCounts; countsConfirmed: boolean; fromCache: boolean; expiresAt: string };

const CATEGORIES: AcquisitionCategory[] = ["basic", "phone", "email", "complete"];

/**
 * Conta por categoria (1 página de 1 registro por categoria). Reaproveita cotação válida de qualquer cliente com os
 * mesmos filtros (contagem não é dado sensível) — sem nova chamada ao fornecedor.
 */
export async function createQuote(input: {
  profileId: string;
  filters: AcquisitionFilters;
  provider: AcquisitionProvider;
  ttlHours: number;
  maxQuotesPerHour?: number;
  maxQuotesPerDay?: number;
  /** Só vira true depois que o custo real da contagem (limite 1) for validado com créditos reais. */
  countsConfirmed?: boolean;
}): Promise<Quote> {
  const hash = hashFilters(input.filters);
  const ttlHours = Math.max(0.01, input.ttlHours);
  const cached = (await sql`
    SELECT id, counts, counts_confirmed, expires_at FROM acquisition_quotes
    WHERE filter_hash = ${hash} AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1
  `) as Array<{ id: string; counts: QuoteCounts; counts_confirmed: boolean; expires_at: string | Date }>;
  if (cached[0]) {
    // Cotação de outro cliente reaproveitada: gera uma nova linha própria (mesmos números, sem chamar o fornecedor).
    const row = (await sql`
      INSERT INTO acquisition_quotes (profile_id, filter_snapshot, filter_hash, counts, counts_confirmed, expires_at)
      SELECT ${input.profileId}, filter_snapshot, filter_hash, counts, counts_confirmed, expires_at FROM acquisition_quotes WHERE id = ${cached[0].id}
      RETURNING id, counts, counts_confirmed, expires_at
    `) as Array<{ id: string; counts: QuoteCounts; counts_confirmed: boolean; expires_at: string | Date }>;
    return toQuote(row[0], true);
  }

  // Cada cotação nova custa até 4 créditos: limite por cliente/hora e uma única consulta por filtro ao mesmo tempo.
  const recent = (await sql`
    SELECT count(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS hour, count(*)::int AS day
    FROM acquisition_quotes WHERE profile_id = ${input.profileId} AND created_at > NOW() - INTERVAL '1 day'
  `) as Array<{ hour: number; day: number }>;
  if ((recent[0]?.hour ?? 0) >= (input.maxQuotesPerHour ?? 30) || (recent[0]?.day ?? 0) >= (input.maxQuotesPerDay ?? 150)) {
    throw new AcquisitionError("rate_limited", "Muitas cotações em pouco tempo. Tente novamente mais tarde.");
  }
  const lease = await acquireProviderLease(`quote:${hash}`, 60_000);
  if (!lease.acquired && !lease.degraded) {
    for (let i = 0; i < 20; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const peer = await createQuoteFromCache(input.profileId, hash);
      if (peer) return peer;
    }
    throw new AcquisitionError("rate_limited", "Cotação equivalente em andamento. Tente novamente em instantes.");
  }
  try {
  const counts = { basic: 0, phone: 0, email: 0, complete: 0 } as QuoteCounts;
  for (const category of CATEGORIES) {
    const page = await input.provider.fetchPage(input.filters, category, 1, 1);
    counts[category] = Math.max(0, Math.trunc(page.total ?? page.cnpjs.length));
  }
  // Filtros cumulativos: phone ⊆ base, email ⊆ base e complete = phone ∩ email ⊆ min(phone, email).
  counts.phone = Math.min(counts.phone, counts.basic);
  counts.email = Math.min(counts.email, counts.basic);
  counts.complete = Math.min(counts.complete, counts.phone, counts.email);

  const row = (await sql`
    INSERT INTO acquisition_quotes (profile_id, filter_snapshot, filter_hash, counts, counts_confirmed, expires_at)
    VALUES (${input.profileId}, ${JSON.stringify(input.filters)}::jsonb, ${hash}, ${JSON.stringify(counts)}::jsonb,
            ${input.countsConfirmed === true}, NOW() + (${ttlHours} * INTERVAL '1 hour'))
    RETURNING id, counts, counts_confirmed, expires_at
  `) as Array<{ id: string; counts: QuoteCounts; counts_confirmed: boolean; expires_at: string | Date }>;
  return toQuote(row[0], false);
  } finally {
    await releaseProviderLease(lease);
  }
}

async function createQuoteFromCache(profileId: string, hash: string): Promise<Quote | null> {
  const cached = (await sql`
    SELECT id FROM acquisition_quotes WHERE filter_hash = ${hash} AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1
  `) as Array<{ id: string }>;
  if (!cached[0]) return null;
  const row = (await sql`
    INSERT INTO acquisition_quotes (profile_id, filter_snapshot, filter_hash, counts, counts_confirmed, expires_at)
    SELECT ${profileId}, filter_snapshot, filter_hash, counts, counts_confirmed, expires_at FROM acquisition_quotes WHERE id = ${cached[0].id}
    RETURNING id, counts, counts_confirmed, expires_at
  `) as Array<{ id: string; counts: QuoteCounts; counts_confirmed: boolean; expires_at: string | Date }>;
  return toQuote(row[0], true);
}

function toQuote(row: { id: string; counts: QuoteCounts; counts_confirmed: boolean; expires_at: string | Date }, fromCache: boolean): Quote {
  return {
    id: row.id,
    counts: row.counts,
    countsConfirmed: row.counts_confirmed,
    fromCache,
    expiresAt: new Date(row.expires_at).toISOString()
  };
}

/* ------------------------------ pedido ------------------------------ */


export type OrderRow = {
  id: string;
  profile_id: string;
  category: AcquisitionCategory;
  contracted_quantity: number;
  unit_amount_cents: number;
  amount_cents: number;
  currency: string;
  status: string;
  delivered_count: number;
  refunded_cents: number;
  next_page: number;
  stripe_checkout_session_id: string | null;
  stripe_payment_intent_id: string | null;
  filter_snapshot: AcquisitionFilters;
};

export class AcquisitionError extends Error {
  constructor(readonly code: "quote_expired" | "quote_not_found" | "invalid_quantity" | "below_minimum" | "budget_exceeded" | "rate_limited", message: string) {
    super(message);
  }
}

/** Cria o pedido pendente de pagamento. A quantidade não pode passar do que a cotação contou. */
export async function createOrderFromQuote(input: { profileId: string; quoteId: string; category: AcquisitionCategory; quantity: number }): Promise<OrderRow> {
  const quantity = Math.trunc(input.quantity);
  const quotes = (await sql`
    SELECT id, filter_snapshot, counts, (expires_at > NOW()) AS valid FROM acquisition_quotes
    WHERE id = ${input.quoteId} AND profile_id = ${input.profileId}
  `) as Array<{ id: string; filter_snapshot: AcquisitionFilters; counts: QuoteCounts; valid: boolean }>;
  const quote = quotes[0];
  if (!quote) throw new AcquisitionError("quote_not_found", "Cotação não encontrada.");
  if (!quote.valid) throw new AcquisitionError("quote_expired", "A cotação expirou. Refaça a contagem.");
  const available = Number(quote.counts[input.category] ?? 0);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > available) {
    throw new AcquisitionError("invalid_quantity", "Quantidade acima do disponível nesta categoria.");
  }
  if (quantity > MAX_ORDER_QUANTITY) {
    throw new AcquisitionError("invalid_quantity", `Cada pedido pode ter até ${MAX_ORDER_QUANTITY.toLocaleString("pt-BR")} empresas. Faça pedidos em partes.`);
  }
  const unit = unitAmountCents(input.category);
  const amount = unit * quantity;
  if (amount < MIN_CHARGE_CENTS) throw new AcquisitionError("below_minimum", "Valor abaixo do mínimo de cobrança.");

  // Reenvio/duas abas: reaproveita o pedido pendente idêntico em vez de criar outro checkout.
  const same = (await sql`
    SELECT * FROM acquisition_orders WHERE profile_id = ${input.profileId} AND quote_id = ${quote.id} AND category = ${input.category}
      AND contracted_quantity = ${quantity} AND status = 'pending_payment' ORDER BY created_at DESC LIMIT 1
  `) as OrderRow[];
  if (same[0]) return same[0];
  const pending = (await sql`SELECT count(*)::int AS n FROM acquisition_orders WHERE profile_id = ${input.profileId} AND status = 'pending_payment' AND created_at > NOW() - INTERVAL '1 day'`) as Array<{ n: number }>;
  if ((pending[0]?.n ?? 0) >= MAX_PENDING_ORDERS_PER_PROFILE) {
    throw new AcquisitionError("rate_limited", "Você tem pedidos aguardando pagamento. Conclua ou cancele um deles antes de criar outro.");
  }
  const rows = (await sql`
    INSERT INTO acquisition_orders (profile_id, quote_id, filter_snapshot, category, contracted_quantity, unit_amount_cents, amount_cents, status)
    VALUES (${input.profileId}, ${quote.id}, ${JSON.stringify(quote.filter_snapshot)}::jsonb, ${input.category}, ${quantity}, ${unit}, ${amount}, 'pending_payment')
    RETURNING *
  `) as OrderRow[];
  return rows[0];
}

/* ------------------------------ pagamento (webhook) ------------------------------ */

export type PaidEvent = {
  eventId: string;
  eventType: string;
  orderId: string;
  checkoutSessionId: string;
  paymentIntentId: string | null;
  amountTotalCents: number;
  currency: string;
  paymentStatus: string;
};

/**
 * Confirma o pagamento de forma idempotente. A barreira real é a transição atômica `pending_payment → paid`;
 * o registro do `event.id` impede reprocessar o mesmo evento. Valida valor, moeda e `payment_status === 'paid'`.
 */
export async function confirmOrderPaid(event: PaidEvent): Promise<"paid" | "duplicate" | "ignored" | "mismatch"> {
  if (event.paymentStatus !== "paid") return "ignored";
  // UMA instrução: registrar o evento e liberar o pedido são atômicos. Se falhar, nada fica gravado e o Stripe reenvia.
  const rows = (await sql`
    WITH ev AS (
      INSERT INTO stripe_processed_events (event_id, event_type) VALUES (${event.eventId}, ${event.eventType})
      ON CONFLICT (event_id) DO NOTHING RETURNING event_id
    ), upd AS (
      UPDATE acquisition_orders
      SET status = 'paid', paid_at = NOW(), updated_at = NOW(),
          stripe_checkout_session_id = ${event.checkoutSessionId}, stripe_payment_intent_id = ${event.paymentIntentId}
      WHERE id = ${event.orderId} AND status = 'pending_payment'
        AND amount_cents = ${event.amountTotalCents} AND lower(currency) = ${event.currency.toLowerCase()}
        AND EXISTS (SELECT 1 FROM ev)
      RETURNING id
    )
    SELECT (SELECT count(*)::int FROM ev) AS ev, (SELECT count(*)::int FROM upd) AS upd
  `) as Array<{ ev: number; upd: number }>;
  if ((rows[0]?.ev ?? 0) === 0) return "duplicate"; // evento já processado por completo
  if ((rows[0]?.upd ?? 0) > 0) return "paid";
  const exists = (await sql`SELECT status, paid_at FROM acquisition_orders WHERE id = ${event.orderId}`) as Array<{ status: string; paid_at: string | null }>;
  // Cancelado/expirado e ainda assim pago (nunca confirmado antes) = divergência: nada é adquirido e o valor é devolvido.
  if (exists[0] && exists[0].status === "failed" && !exists[0].paid_at) return "mismatch";
  // Já avançou (outro evento do mesmo pagamento) = duplicado; valor/moeda divergentes ou pedido inexistente = divergência.
  return exists[0] && exists[0].status !== "pending_payment" ? "duplicate" : "mismatch";
}

/** Checkout expirado/falho: o pedido pendente não será pago. */
export async function markOrderUnpaid(orderId: string): Promise<void> {
  await sql`UPDATE acquisition_orders SET status = 'failed', last_error = 'Pagamento não concluído.', updated_at = NOW() WHERE id = ${orderId} AND status = 'pending_payment'`;
}

/* ------------------------------ orçamento de créditos ------------------------------ */

/** Créditos do pedido: 1 por registro + 1 por consulta de detalhe (conservador) + folga para duplicados. */
export function creditsForOrder(quantity: number): number {
  return quantity * 2 + 50;
}

export function currentCycleKey(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Reserva atômica por ciclo (mês): um contador numa única linha. `INSERT … ON CONFLICT DO UPDATE … WHERE` trava a linha
 * e reavalia o teto com o valor mais recente, então pedidos simultâneos (mesmo em conexões diferentes) não estouram o limite.
 * `limit = null` = sem teto configurado.
 */
export async function reserveCredits(orderId: string, credits: number, limit: number | null, cycleKey: string = currentCycleKey()): Promise<boolean> {
  const existing = (await sql`SELECT 1 FROM credit_reservations WHERE order_id = ${orderId}`) as unknown[];
  if (existing.length > 0) return true; // retomada de pedido já reservado
  // Contador e reserva na MESMA instrução: ou os dois são gravados ou nenhum (sem contador inflado numa falha no meio).
  const effectiveLimit = limit ?? 2_000_000_000;
  const rows = (await sql`
    WITH bud AS (
      INSERT INTO credit_budget_state (cycle_key, reserved) SELECT ${cycleKey}::text, ${credits}::int WHERE ${credits}::int <= ${effectiveLimit}::int
      ON CONFLICT (cycle_key) DO UPDATE SET reserved = credit_budget_state.reserved + ${credits}::int
      WHERE credit_budget_state.reserved + ${credits}::int <= ${effectiveLimit}::int
      RETURNING cycle_key
    )
    INSERT INTO credit_reservations (order_id, cycle_key, credits_reserved)
    SELECT ${orderId}, cycle_key, ${credits}::int FROM bud ON CONFLICT (order_id) DO NOTHING RETURNING order_id
  `) as unknown[];
  return rows.length > 0;
}

/** Devolve ao ciclo o que foi reservado e não gasto (pedido concluído ou encerrado). */
export async function releaseUnusedCredits(orderId: string): Promise<void> {
  await sql`
    WITH rel AS (
      UPDATE credit_reservations SET released_at = NOW() WHERE order_id = ${orderId} AND released_at IS NULL
      RETURNING cycle_key, credits_reserved, credits_used
    )
    UPDATE credit_budget_state s SET reserved = GREATEST(0, s.reserved - GREATEST(0, rel.credits_reserved - rel.credits_used))
    FROM rel WHERE s.cycle_key = rel.cycle_key
  `;
}

/* ------------------------------ aquisição (retomável) ------------------------------ */

/**
 * Tamanho da próxima página: o maior `s ≤ min(restante, máx)` com `offset % s == 0`. A API pagina por (pagina, limite) =>
 * deslocamento (pagina-1)*limite; só assim a página começa exatamente em `offset` e a última traz só o que falta.
 */
export function pickPageSize(offset: number, remaining: number, max: number): number {
  for (let size = Math.min(remaining, max); size >= 1; size -= 1) {
    if (offset % size === 0) return size;
  }
  return 1;
}

export type StepResult = { status: "completed" | "partially_fulfilled" | "processing" | "busy" | "skipped" | "failed"; delivered: number; pagesFetched: number };

const STEP_LEASE_TTL_MS = 420_000; // > maxPagesPerStep (5) × timeout do fornecedor (60 s)

/**
 * Executa um lote limitado de páginas e persiste o progresso (cursor por deslocamento + CNPJs). Pode ser chamada de novo
 * quantas vezes for preciso (webhook, página do pedido, cron): só uma instância trabalha por pedido (trava, FALHA FECHADA)
 * e o cursor só avança se ainda estiver onde esta execução o leu — nada é comprado duas vezes.
 */
export async function runAcquisitionStep(input: {
  orderId: string;
  provider: AcquisitionProvider;
  maxPagesPerStep?: number;
  maxPageSize?: number;
  creditLimit?: number | null;
}): Promise<StepResult> {
  const lease = await acquireProviderLease(`order:${input.orderId}`, STEP_LEASE_TTL_MS);
  // Fluxo pago nunca segue sem trava (banco/tabela indisponível = tenta de novo depois, sem risco de cobrança dupla).
  if (!lease.acquired) return { status: "busy", delivered: 0, pagesFetched: 0 };
  try {
    const orders = (await sql`SELECT * FROM acquisition_orders WHERE id = ${input.orderId}`) as Array<OrderRow & { next_offset: number }>;
    const order = orders[0];
    if (!order || !["paid", "processing"].includes(order.status)) return { status: "skipped", delivered: order?.delivered_count ?? 0, pagesFetched: 0 };

    if (!(await reserveCredits(order.id, creditsForOrder(order.contracted_quantity), input.creditLimit ?? null))) {
      // Nada foi comprado: o chamador reembolsa integralmente (status failed + nenhum registro entregue).
      await sql`UPDATE acquisition_orders SET status = 'failed', last_error = 'Orçamento de créditos do ciclo insuficiente.', updated_at = NOW() WHERE id = ${order.id}`;
      return { status: "failed", delivered: 0, pagesFetched: 0 };
    }
    await sql`UPDATE acquisition_orders SET status = 'processing', updated_at = NOW() WHERE id = ${order.id} AND status = 'paid'`;

    const flags = categoryFilterFlags(order.category);
    const filters = { ...order.filter_snapshot, ...flags };
    const maxSize = input.maxPageSize ?? 50;
    const hardStopOffset = order.contracted_quantity * 2 + maxSize; // paginação instável: não compra sem fim
    let pagesFetched = 0;
    let delivered = order.delivered_count;
    let offset = order.next_offset;
    const maxPages = Math.max(1, input.maxPagesPerStep ?? 5);
    let exhausted = false;

    while (delivered < order.contracted_quantity && pagesFetched < maxPages) {
      if (offset >= hardStopOffset) { exhausted = true; break; }
      const size = pickPageSize(offset, order.contracted_quantity - delivered, maxSize);
      const result = await input.provider.fetchPage(filters, order.category, offset / size + 1, size);
      pagesFetched += 1;
      const rowsReturned = result.rows ?? result.cnpjs.length;
      if (rowsReturned === 0) { exhausted = true; break; }
      const missing = order.contracted_quantity - delivered;
      const allowed = new Set(deliveryColumns(order.category).map((column) => column.key));
      // Persiste só o que a categoria comprada inclui (sem telefone/e-mail não pagos).
      const take = result.cnpjs.slice(0, missing).map((cnpj, index) => {
        const item = result.items?.[index];
        return { cnpj, data: item ? Object.fromEntries(Object.entries(item).filter(([key]) => allowed.has(key))) : null };
      });
      // Atômico por página e condicionado ao cursor: se outra execução já avançou, nada é gravado.
      const rows = (await sql`
        WITH cur AS (SELECT 1 AS ok FROM acquisition_orders WHERE id = ${order.id} AND next_offset = ${offset}),
        ins AS (
          INSERT INTO acquisition_order_items (order_id, cnpj, row_data)
          SELECT ${order.id}, e->>'cnpj', e->'data' FROM cur, jsonb_array_elements(${JSON.stringify(take)}::jsonb) AS e ON CONFLICT DO NOTHING RETURNING 1
        ), cnt AS (SELECT count(*)::int AS n FROM acquisition_order_items WHERE order_id = ${order.id}),
        res AS (
          UPDATE credit_reservations SET credits_used = credits_used + ${rowsReturned} WHERE order_id = ${order.id} AND EXISTS (SELECT 1 FROM cur) RETURNING 1
        )
        UPDATE acquisition_orders SET delivered_count = (SELECT n FROM cnt) + (SELECT count(*) FROM ins)::int,
               next_offset = ${offset + rowsReturned}, updated_at = NOW()
        WHERE id = ${order.id} AND next_offset = ${offset} RETURNING delivered_count
      `) as Array<{ delivered_count: number }>;
      if (rows.length === 0) return { status: "busy", delivered, pagesFetched }; // cursor mudou: outra execução assumiu
      delivered = rows[0].delivered_count;
      offset += rowsReturned;
      if (rowsReturned < size) { exhausted = true; break; }
    }

    if (delivered >= order.contracted_quantity) {
      await sql`UPDATE acquisition_orders SET status = 'completed', updated_at = NOW() WHERE id = ${order.id}`;
      await releaseUnusedCredits(order.id);
      return { status: "completed", delivered, pagesFetched };
    }
    if (exhausted) {
      await sql`UPDATE acquisition_orders SET status = 'partially_fulfilled', updated_at = NOW() WHERE id = ${order.id}`;
      await releaseUnusedCredits(order.id);
      return { status: "partially_fulfilled", delivered, pagesFetched };
    }
    return { status: "processing", delivered, pagesFetched };
  } catch (error) {
    await sql`UPDATE acquisition_orders SET last_error = ${(error instanceof Error ? error.message : "erro").slice(0, 300)}, updated_at = NOW() WHERE id = ${input.orderId}`;
    throw error;
  } finally {
    await releaseProviderLease(lease);
  }
}

/** Pedidos terminais (parcial/falho) com reembolso ainda não concluído: o cron conclui (idempotente). */
export async function listUnsettledOrderIds(olderThanSeconds = 120, limit = 10): Promise<string[]> {
  const rows = (await sql`
    SELECT id FROM acquisition_orders
    WHERE status IN ('partially_fulfilled','failed') AND stripe_payment_intent_id IS NOT NULL
      AND (amount_cents::bigint * GREATEST(contracted_quantity - delivered_count, 0)) / contracted_quantity > refunded_cents
      AND updated_at < NOW() - (${olderThanSeconds} * INTERVAL '1 second')
    ORDER BY updated_at ASC LIMIT ${limit}
  `) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/** Pedidos pagos parados (webhook interrompido, lote longo, falha do fornecedor): candidatos à retomada por cron. */
export async function listStalledOrderIds(olderThanSeconds = 120, limit = 10): Promise<string[]> {
  const rows = (await sql`
    SELECT id FROM acquisition_orders
    WHERE status IN ('paid','processing') AND updated_at < NOW() - (${olderThanSeconds} * INTERVAL '1 second')
    ORDER BY updated_at ASC LIMIT ${limit}
  `) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

/* ------------------------------ reembolso proporcional ------------------------------ */

/** floor(pago × não entregues ÷ contratados) menos o já reembolsado, limitado ao saldo pago. */
export function computeRefundCents(input: { amountPaidCents: number; contracted: number; delivered: number; alreadyRefundedCents: number }): number {
  const undelivered = Math.max(0, input.contracted - Math.max(0, input.delivered));
  if (undelivered === 0 || input.contracted <= 0) return 0;
  const proportional = Math.floor((input.amountPaidCents * undelivered) / input.contracted);
  // Desconta o que já foi devolvido: chamadas repetidas nunca reembolsam duas vezes.
  return Math.max(0, Math.min(proportional - input.alreadyRefundedCents, input.amountPaidCents - input.alreadyRefundedCents));
}

export type RefundFn = (args: { paymentIntentId: string; amountCents: number; idempotencyKey: string }) => Promise<void>;

/**
 * Reembolsa o que não foi entregue. Registra a INTENÇÃO (refund_pending_cents) por atualização condicional antes de chamar
 * o Stripe; a chave de idempotência inclui o total acumulado. Se algo falhar no meio, a próxima chamada reaproveita a
 * mesma intenção e a mesma chave (sem reembolso em dobro). Vale para entrega parcial e para pedido pago que falhou sem entregar.
 */
export async function settlePartialOrder(orderId: string, refund: RefundFn): Promise<{ refundedCents: number }> {
  const orders = (await sql`SELECT * FROM acquisition_orders WHERE id = ${orderId}`) as Array<OrderRow & { refund_pending_cents: number }>;
  const order = orders[0];
  if (!order || !["partially_fulfilled", "failed", "refunded"].includes(order.status) || !order.stripe_payment_intent_id) return { refundedCents: 0 };

  let pending = Number(order.refund_pending_cents);
  if (pending === 0) {
    const cents = computeRefundCents({
      amountPaidCents: order.amount_cents,
      contracted: order.contracted_quantity,
      delivered: order.delivered_count,
      alreadyRefundedCents: order.refunded_cents
    });
    if (cents <= 0) return { refundedCents: 0 };
    const claimed = (await sql`
      UPDATE acquisition_orders SET refund_pending_cents = ${cents}, updated_at = NOW()
      WHERE id = ${order.id} AND refund_pending_cents = 0 AND refunded_cents = ${order.refunded_cents} RETURNING refund_pending_cents
    `) as Array<{ refund_pending_cents: number }>;
    if (claimed.length === 0) return { refundedCents: 0 }; // outra execução assumiu o reembolso
    pending = cents;
  }
  await refund({ paymentIntentId: order.stripe_payment_intent_id, amountCents: pending, idempotencyKey: `acq-refund:${order.id}:${order.refunded_cents + pending}` });
  const finalStatus = order.delivered_count === 0 ? "refunded" : order.status;
  await sql`
    UPDATE acquisition_orders SET refunded_cents = refunded_cents + refund_pending_cents, refund_pending_cents = 0, status = ${finalStatus}, updated_at = NOW()
    WHERE id = ${order.id} AND refund_pending_cents > 0
  `;
  return { refundedCents: pending };
}

/* ------------------------------ eventos do Stripe ------------------------------ */

type StripeEventLike = {
  id: string;
  type: string;
  data: { object: Record<string, unknown> & { id?: string; metadata?: Record<string, string> | null; payment_status?: string; amount_total?: number | null; currency?: string | null; payment_intent?: unknown } };
};

export const ACQUISITION_EVENT_TYPES = ["checkout.session.completed", "checkout.session.async_payment_succeeded"];

/** Se o evento é de um pedido de aquisição, devolve os dados normalizados (senão null: segue o fluxo antigo). */
export function parseAcquisitionPaidEvent(event: StripeEventLike): PaidEvent | null {
  if (!ACQUISITION_EVENT_TYPES.includes(event.type)) return null;
  const session = event.data.object;
  const orderId = session.metadata?.acquisition_order_id;
  if (!orderId || !session.id) return null;
  const intent = session.payment_intent;
  return {
    eventId: event.id,
    eventType: event.type,
    orderId,
    checkoutSessionId: session.id,
    paymentIntentId: typeof intent === "string" ? intent : intent && typeof intent === "object" && "id" in intent ? String((intent as { id: string }).id) : null,
    amountTotalCents: Number(session.amount_total ?? -1),
    currency: String(session.currency ?? ""),
    paymentStatus: String(session.payment_status ?? "")
  };
}

export const ACQUISITION_UNPAID_EVENT_TYPES = ["checkout.session.expired", "checkout.session.async_payment_failed"];

export function parseAcquisitionUnpaidEvent(event: StripeEventLike): string | null {
  if (!ACQUISITION_UNPAID_EVENT_TYPES.includes(event.type)) return null;
  return event.data.object.metadata?.acquisition_order_id ?? null;
}
