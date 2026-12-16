import { sql } from "@/lib/db";

/** Métricas do painel "Eficiência da API". "Registrado" = eventos/pedidos reais; "estimado" = calculado com regras manuais. */

const num = (value: unknown): number => (typeof value === "bigint" ? Number(value) : typeof value === "string" ? Number(value) : typeof value === "number" ? value : 0);

export type UsageByOrigin = { feature: string; reason: string; credits: number; calls: number; cacheHits: number; errors: number };

export const FEATURE_LABELS: Record<string, string> = {
  search: "Busca (fluxo atual)",
  prepare_order: "Preparação de pedido (fluxo atual)",
  map_area_search: "Mapa: buscar nesta área",
  company_page: "Ficha da empresa",
  quote: "Orçamento (contagem)",
  acquisition: "Aquisição após pagamento",
  "(sem origem)": "Sem origem registrada"
};

/** Créditos por origem: pesquisa = registros devolvidos; detalhe = 1 por consulta; erro/vazio não consomem. */
export async function getUsageByOrigin(provider: string, since: Date): Promise<UsageByOrigin[] | null> {
  try {
    const rows = (await sql`
      SELECT COALESCE(feature, '(sem origem)') AS feature, COALESCE(reason, '') AS reason,
             COALESCE(SUM(quantity) FILTER (WHERE status = 'ok' AND operation IN ('search', 'detail')), 0) AS credits,
             count(*) FILTER (WHERE status IN ('ok', 'error')) AS calls,
             COALESCE(SUM(quantity) FILTER (WHERE status = 'cache_hit'), 0) AS cache_hits,
             count(*) FILTER (WHERE status = 'error') AS errors
      FROM provider_usage_events
      WHERE provider = ${provider} AND occurred_at >= ${since.toISOString()}
      GROUP BY 1, 2 ORDER BY credits DESC, calls DESC
    `) as Record<string, unknown>[];
    return rows.map((r) => ({ feature: String(r.feature), reason: String(r.reason), credits: num(r.credits), calls: num(r.calls), cacheHits: num(r.cache_hits), errors: num(r.errors) }));
  } catch {
    return null;
  }
}

export type DailyCredits = { day: string; credits: number; cacheHits: number };

export async function getDailyCredits(provider: string, since: Date): Promise<DailyCredits[]> {
  try {
    const rows = (await sql`
      SELECT to_char(date_trunc('day', occurred_at AT TIME ZONE 'America/Sao_Paulo'), 'YYYY-MM-DD') AS day,
             COALESCE(SUM(quantity) FILTER (WHERE status = 'ok' AND operation IN ('search', 'detail')), 0) AS credits,
             COALESCE(SUM(quantity) FILTER (WHERE status = 'cache_hit'), 0) AS cache_hits
      FROM provider_usage_events WHERE provider = ${provider} AND occurred_at >= ${since.toISOString()}
      GROUP BY 1 ORDER BY 1
    `) as Record<string, unknown>[];
    return rows.map((r) => ({ day: String(r.day), credits: num(r.credits), cacheHits: num(r.cache_hits) }));
  } catch {
    return [];
  }
}

export type FunnelRaw = {
  quotes: number;
  quotesUnconfirmed: number;
  orders: number;
  paidOrders: number;
  /** Pedidos criados na janela que já foram pagos (base da conversão de orçamentos da janela). */
  paidFromWindow: number;
  grossCents: number;
  refundedCents: number;
  delivered: number;
  contracted: number;
  failedOrders: number;
  stalledOrders: number;
  creditsUsed: number;
  /** Créditos gastos nas contagens dos orçamentos (custo do funil que não vira venda). */
  quoteCredits: number;
  budgetReserved: number | null;
  byStatus: Array<{ status: string; count: number }>;
};

/** Funil comercial novo (cotação → pedido pago → entrega) no período. Devolve null se as tabelas ainda não existem. */
export async function getFunnelRaw(since: Date, cycleKey: string): Promise<FunnelRaw | null> {
  try {
    const iso = since.toISOString();
    const [q, o, c, b, s, qc] = await Promise.all([
      sql`SELECT count(*) AS n, count(*) FILTER (WHERE NOT counts_confirmed) AS unconfirmed FROM acquisition_quotes WHERE created_at >= ${iso}`,
      // Uma única base para tudo que é "pago": paid_at na janela (pedidos antigos pagos agora entram; pagos antes, não).
      sql`SELECT count(*) FILTER (WHERE created_at >= ${iso}) AS orders,
                 count(*) FILTER (WHERE paid_at >= ${iso}) AS paid,
                 count(*) FILTER (WHERE paid_at >= ${iso} AND created_at >= ${iso}) AS paid_from_window,
                 COALESCE(SUM(amount_cents) FILTER (WHERE paid_at >= ${iso}), 0) AS gross,
                 COALESCE(SUM(refunded_cents) FILTER (WHERE paid_at >= ${iso}), 0) AS refunded,
                 COALESCE(SUM(delivered_count) FILTER (WHERE paid_at >= ${iso}), 0) AS delivered,
                 COALESCE(SUM(contracted_quantity) FILTER (WHERE paid_at >= ${iso}), 0) AS contracted,
                 count(*) FILTER (WHERE status = 'failed' AND paid_at >= ${iso}) AS failed,
                 count(*) FILTER (WHERE status IN ('paid','processing') AND updated_at < NOW() - INTERVAL '10 minutes') AS stalled
          FROM acquisition_orders`,
      sql`SELECT COALESCE(SUM(r.credits_used), 0) AS used FROM credit_reservations r JOIN acquisition_orders o ON o.id = r.order_id WHERE o.paid_at >= ${iso}`,
      sql`SELECT reserved FROM credit_budget_state WHERE cycle_key = ${cycleKey}`,
      sql`SELECT status, count(*) AS n FROM acquisition_orders WHERE created_at >= ${iso} GROUP BY status ORDER BY n DESC`,
      sql`SELECT COALESCE(SUM(quantity), 0) AS used FROM provider_usage_events WHERE feature = 'quote' AND status = 'ok' AND operation IN ('search', 'detail') AND occurred_at >= ${iso}`
    ]);
    const qr = (q as Record<string, unknown>[])[0] ?? {};
    const or = (o as Record<string, unknown>[])[0] ?? {};
    const cr = (c as Record<string, unknown>[])[0] ?? {};
    const qcr = (qc as Record<string, unknown>[])[0] ?? {};
    const br = (b as Record<string, unknown>[])[0];
    return {
      quotes: num(qr.n), quotesUnconfirmed: num(qr.unconfirmed), orders: num(or.orders), paidOrders: num(or.paid), paidFromWindow: num(or.paid_from_window), grossCents: num(or.gross),
      refundedCents: num(or.refunded), delivered: num(or.delivered), contracted: num(or.contracted), failedOrders: num(or.failed), stalledOrders: num(or.stalled),
      creditsUsed: num(cr.used), quoteCredits: num(qcr.used), budgetReserved: br ? num(br.reserved) : null,
      byStatus: (s as Record<string, unknown>[]).map((r) => ({ status: String(r.status), count: num(r.n) }))
    };
  } catch {
    return null;
  }
}

export type FunnelSummary = {
  conversion: number | null;
  netCents: number;
  refundRate: number | null;
  fulfilmentRate: number | null;
  creditsPerLead: number | null;
  /** Créditos por empresa entregue incluindo os gastos nas contagens dos orçamentos (custo do funil completo). */
  creditsPerLeadFull: number | null;
  revenuePerLeadCents: number | null;
  costPerLeadCents: number | null;
  marginPctPerLead: number | null;
};

/** Indicadores derivados do funil. Custo por crédito = mensalidade ÷ créditos do plano (estimativa). */
export function summarizeFunnel(raw: FunnelRaw, unitCostCents: number | null): FunnelSummary {
  const netCents = raw.grossCents - raw.refundedCents;
  const creditsPerLead = raw.delivered > 0 ? raw.creditsUsed / raw.delivered : null;
  const creditsPerLeadFull = raw.delivered > 0 ? (raw.creditsUsed + raw.quoteCredits) / raw.delivered : null;
  const revenuePerLeadCents = raw.delivered > 0 ? netCents / raw.delivered : null;
  // A margem usa o custo do funil COMPLETO (aquisição + contagens dos orçamentos, inclusive os que não viraram venda).
  const costPerLeadCents = creditsPerLeadFull !== null && unitCostCents !== null ? creditsPerLeadFull * unitCostCents : null;
  const marginPctPerLead = revenuePerLeadCents !== null && costPerLeadCents !== null && revenuePerLeadCents > 0
    ? ((revenuePerLeadCents - costPerLeadCents) / revenuePerLeadCents) * 100
    : revenuePerLeadCents === 0 && costPerLeadCents !== null && costPerLeadCents > 0 ? -100 : null;
  return {
    conversion: raw.quotes > 0 ? Math.min(1, raw.paidFromWindow / raw.quotes) : null,
    netCents,
    refundRate: raw.grossCents > 0 ? raw.refundedCents / raw.grossCents : null,
    fulfilmentRate: raw.contracted > 0 ? raw.delivered / raw.contracted : null,
    creditsPerLead,
    creditsPerLeadFull,
    revenuePerLeadCents,
    costPerLeadCents,
    marginPctPerLead
  };
}

/** Créditos que o cache evitou (estimativa conservadora): detalhes evitados + pesquisas evitadas × média de registros por pesquisa. */
export function estimateCreditsAvoided(input: { cacheHitsDetail: number; cacheHitsSearch: number; searchRows: number; searchOk: number }): number {
  const avgRows = input.searchOk > 0 ? input.searchRows / input.searchOk : 0;
  return Math.round(input.cacheHitsDetail + input.cacheHitsSearch * avgRows);
}
