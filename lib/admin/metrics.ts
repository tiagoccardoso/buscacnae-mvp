import { sql } from "@/lib/db";

/** Métricas do painel administrativo. Valores "registrados" vêm de eventos reais; "estimados" são calculados com regras manuais. */

export type CostConfig = {
  provider: string;
  planName: string | null;
  monthlyFeeCents: number | null;
  creditsTotal: number | null;
  creditsPerSearchRequest: number | null;
  creditsPerDetailRequest: number | null;
  cycleRenewalDay: number | null;
  notes: string | null;
  updatedAt: string | null;
};

export type UsageTotals = {
  searchOk: number;
  searchError: number;
  detailOk: number;
  detailError: number;
  otherRequests: number;
  cacheHitsSearch: number;
  cacheHitsDetail: number;
  aborted: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
};

const num = (value: unknown): number => (typeof value === "bigint" ? Number(value) : typeof value === "string" ? Number(value) : typeof value === "number" ? value : 0) || 0;
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : num(value));

/** Início e fim do ciclo de cobrança a partir do dia de renovação (dia 31 vira o último dia do mês). */
export function billingCycleBounds(renewalDay: number | null, now = new Date()) {
  if (!renewalDay || renewalDay < 1 || renewalDay > 31) return null;
  const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const at = (y: number, m: number) => new Date(Date.UTC(y, m, Math.min(renewalDay, lastDay(y, m))));
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const thisCycleStart = at(y, m);
  const start = now >= thisCycleStart ? thisCycleStart : at(m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1);
  const nextY = start.getUTCMonth() === 11 ? start.getUTCFullYear() + 1 : start.getUTCFullYear();
  const nextM = (start.getUTCMonth() + 1) % 12;
  const end = at(nextY, nextM);
  return { start, end, daysTotal: Math.round((end.getTime() - start.getTime()) / 86_400_000), daysLeft: Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 86_400_000)) };
}

/** Início da janela de consumo: início do ciclo, ou 30 dias atrás quando o ciclo não foi configurado. */
export function usageWindowStart(cycleStart: Date | null, now = Date.now()): Date {
  return cycleStart ?? new Date(now - 30 * 86_400_000);
}

/** Créditos ESTIMADOS: requisições bem-sucedidas × regra de créditos informada manualmente. Sem regra => null (não inventa). */
export function estimateCredits(totals: Pick<UsageTotals, "searchOk" | "detailOk">, config: Pick<CostConfig, "creditsPerSearchRequest" | "creditsPerDetailRequest"> | null) {
  if (!config || config.creditsPerSearchRequest === null || config.creditsPerDetailRequest === null) return null;
  return totals.searchOk * config.creditsPerSearchRequest + totals.detailOk * config.creditsPerDetailRequest;
}

/** Projeção linear até o fim do ciclo, com base no consumo já ocorrido. Estimativa. */
export function projectCycleCredits(used: number | null, daysElapsed: number, daysTotal: number) {
  if (used === null || daysElapsed <= 0 || daysTotal <= 0) return null;
  return (used / daysElapsed) * daysTotal;
}

export function cacheHitRate(totals: Pick<UsageTotals, "searchOk" | "detailOk" | "cacheHitsSearch" | "cacheHitsDetail">) {
  const served = totals.searchOk + totals.detailOk + totals.cacheHitsSearch + totals.cacheHitsDetail;
  if (served === 0) return null;
  return (totals.cacheHitsSearch + totals.cacheHitsDetail) / served;
}

export async function getCostConfig(provider: string): Promise<CostConfig | null> {
  try {
    const rows = (await sql`SELECT * FROM provider_cost_configurations WHERE provider = ${provider}`) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) return null;
    return {
      provider: String(row.provider),
      planName: (row.plan_name as string | null) ?? null,
      monthlyFeeCents: numOrNull(row.monthly_fee_cents),
      creditsTotal: numOrNull(row.credits_total),
      creditsPerSearchRequest: numOrNull(row.credits_per_search_request),
      creditsPerDetailRequest: numOrNull(row.credits_per_detail_request),
      cycleRenewalDay: numOrNull(row.cycle_renewal_day),
      notes: (row.notes as string | null) ?? null,
      updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : null
    };
  } catch {
    return null;
  }
}

export async function getUsageTotals(provider: string, since: Date): Promise<UsageTotals | null> {
  try {
    const rows = (await sql`
      SELECT
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'search' AND status = 'ok'), 0) AS search_ok,
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'search' AND status = 'error'), 0) AS search_error,
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'detail' AND status = 'ok'), 0) AS detail_ok,
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'detail' AND status = 'error'), 0) AS detail_error,
        COALESCE(SUM(quantity) FILTER (WHERE operation NOT IN ('search', 'detail') AND status IN ('ok', 'error')), 0) AS other_requests,
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'search' AND status = 'cache_hit'), 0) AS cache_search,
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'detail' AND status = 'cache_hit'), 0) AS cache_detail,
        COALESCE(SUM(quantity) FILTER (WHERE status = 'aborted'), 0) AS aborted,
        AVG(duration_ms) FILTER (WHERE status = 'ok') AS avg_ms,
        PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status = 'ok') AS p95_ms
      FROM provider_usage_events
      WHERE provider = ${provider} AND occurred_at >= ${since.toISOString()}
    `) as Record<string, unknown>[];
    const r = rows[0] ?? {};
    return {
      searchOk: num(r.search_ok), searchError: num(r.search_error), detailOk: num(r.detail_ok), detailError: num(r.detail_error),
      otherRequests: num(r.other_requests), cacheHitsSearch: num(r.cache_search), cacheHitsDetail: num(r.cache_detail), aborted: num(r.aborted),
      avgDurationMs: numOrNull(r.avg_ms) === null ? null : Math.round(num(r.avg_ms)),
      p95DurationMs: numOrNull(r.p95_ms) === null ? null : Math.round(num(r.p95_ms))
    };
  } catch {
    return null;
  }
}

export async function getDailyUsage(provider: string, since: Date) {
  try {
    const rows = (await sql`
      SELECT to_char(date_trunc('day', occurred_at AT TIME ZONE 'America/Sao_Paulo'), 'YYYY-MM-DD') AS day,
             COALESCE(SUM(quantity) FILTER (WHERE status IN ('ok', 'error')), 0) AS requests,
             COALESCE(SUM(quantity) FILTER (WHERE status = 'cache_hit'), 0) AS cache_hits
      FROM provider_usage_events
      WHERE provider = ${provider} AND occurred_at >= ${since.toISOString()}
      GROUP BY 1 ORDER BY 1
    `) as Record<string, unknown>[];
    return rows.map((r) => ({ day: String(r.day), requests: num(r.requests), cacheHits: num(r.cache_hits) }));
  } catch {
    return [];
  }
}

export async function getPlatformOverview() {
  const count = async (query: Promise<unknown>) => {
    try {
      const rows = (await query) as Array<Record<string, unknown>>;
      return num(rows[0]?.n);
    } catch {
      return null;
    }
  };
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const [users, newUsers30, activeUsers, searches30] = await Promise.all([
    count(sql`SELECT count(*) AS n FROM users`),
    count(sql`SELECT count(*) AS n FROM users WHERE created_at >= ${since30}`),
    count(sql`SELECT count(*) AS n FROM users WHERE is_active = TRUE`),
    count(sql`SELECT count(*) AS n FROM search_queries WHERE created_at >= ${since30}`)
  ]);
  return { users, newUsers30, activeUsers, searches30 };
}

export async function getRecentAudit(limit = 50) {
  try {
    const rows = (await sql`
      SELECT id, occurred_at, actor_label, actor_user_id, action, target_type, target_id, outcome
      FROM admin_audit_logs ORDER BY occurred_at DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}
    `) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id), occurredAt: new Date(String(r.occurred_at)).toISOString(), actor: (r.actor_label as string | null) ?? (r.actor_user_id as string | null) ?? "—",
      action: String(r.action), target: [r.target_type, r.target_id].filter(Boolean).join(":") || "—", outcome: String(r.outcome)
    }));
  } catch {
    return [];
  }
}
