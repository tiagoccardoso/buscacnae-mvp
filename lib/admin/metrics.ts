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
  /** Requisições de pesquisa bem-sucedidas (contagem de chamadas). */
  searchOk: number;
  /** Registros retornados pelas pesquisas (é o que o plano cobra). */
  searchRows: number;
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
export function estimateCredits(totals: Pick<UsageTotals, "searchRows" | "detailOk">, config: Pick<CostConfig, "creditsPerSearchRequest" | "creditsPerDetailRequest"> | null) {
  // Plano cobra por REGISTRO retornado (informado pelo usuário): créditos = registros da pesquisa × regra + detalhes × regra.
  // A coluna credits_per_search_request guarda os créditos por registro retornado.
  if (!config || config.creditsPerSearchRequest === null || config.creditsPerDetailRequest === null) return null;
  return totals.searchRows * config.creditsPerSearchRequest + totals.detailOk * config.creditsPerDetailRequest;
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
        count(*) FILTER (WHERE operation = 'search' AND status = 'ok') AS search_ok,
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'search' AND status = 'ok'), 0) AS search_rows,
        count(*) FILTER (WHERE operation = 'search' AND status = 'error') AS search_error,
        COALESCE(SUM(quantity) FILTER (WHERE operation = 'detail' AND status = 'ok'), 0) AS detail_ok,
        count(*) FILTER (WHERE operation = 'detail' AND status = 'error') AS detail_error,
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
      searchOk: num(r.search_ok), searchRows: num(r.search_rows), searchError: num(r.search_error), detailOk: num(r.detail_ok), detailError: num(r.detail_error),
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

// ---------- Fase 2: financeiro, IA, usuários e integrações ----------

export type RevenueSummary = {
  paidCount: number;
  grossCents: number;
  byOrigin: Array<{ origin: string; count: number; grossCents: number }>;
};

/** Receita BRUTA paga (status "paid") nas três tabelas de pedidos. Pedidos filhos de um lote (mesma sessão de checkout) são excluídos: o valor entra uma vez, pelo lote. Descontos, reembolsos e taxas do Stripe NÃO estão no banco: ficam indisponíveis. */
export async function getRevenueSummary(since: Date): Promise<RevenueSummary | null> {
  try {
    const iso = since.toISOString();
    const rows = (await sql`
      SELECT 'Acesso à lista' AS origin, count(*) AS n, COALESCE(sum(total_amount_cents), 0) AS cents FROM search_access_orders o WHERE o.status = 'paid' AND o.currency = 'brl' AND o.paid_at >= ${iso}
        AND NOT EXISTS (SELECT 1 FROM search_access_bulk_orders b WHERE b.status = 'paid' AND b.stripe_checkout_session_id IS NOT NULL AND b.stripe_checkout_session_id = o.stripe_checkout_session_id)
      UNION ALL
      SELECT 'Lotes', count(*), COALESCE(sum(total_amount_cents), 0) FROM search_access_bulk_orders WHERE status = 'paid' AND currency = 'brl' AND paid_at >= ${iso}
      UNION ALL
      SELECT 'Formatação com IA', count(*), COALESCE(sum(amount_cents), 0) FROM search_ai_format_orders WHERE status = 'paid' AND currency = 'brl' AND paid_at >= ${iso}
    `) as Record<string, unknown>[];
    const byOrigin = rows.map((r) => ({ origin: String(r.origin), count: num(r.n), grossCents: num(r.cents) }));
    return { paidCount: byOrigin.reduce((a, b) => a + b.count, 0), grossCents: byOrigin.reduce((a, b) => a + b.grossCents, 0), byOrigin };
  } catch {
    return null;
  }
}

/** Custo por crédito = mensalidade ÷ créditos contratados (estimativa; ignora excedentes e descontos contratuais). */
export function estimateUnitCostCents(config: Pick<CostConfig, "monthlyFeeCents" | "creditsTotal"> | null) {
  if (!config || config.monthlyFeeCents === null || !config.creditsTotal) return null;
  return config.monthlyFeeCents / config.creditsTotal;
}

/** Margem de contribuição ESTIMADA = receita bruta paga − custo estimado do fornecedor (não é lucro contábil). */
export function contributionMargin(grossCents: number | null, creditsUsed: number | null, unitCostCents: number | null) {
  if (grossCents === null || creditsUsed === null || unitCostCents === null) return null;
  const costCents = creditsUsed * unitCostCents;
  return { costCents, marginCents: grossCents - costCents, marginPct: grossCents > 0 ? (grossCents - costCents) / grossCents : null };
}

export const ALERT_THRESHOLDS = [50, 70, 85, 95, 100] as const;

/** Maior limiar (50/70/85/95/100%) já atingido pelo consumo; null abaixo de 50% ou sem dados. */
export function creditAlertLevel(used: number | null, total: number | null): number | null {
  if (used === null || !total || total <= 0) return null;
  const pct = (used / total) * 100;
  let level: number | null = null;
  for (const threshold of ALERT_THRESHOLDS) if (pct >= threshold) level = threshold;
  return level;
}

export async function getTokenUsage(since: Date) {
  try {
    const rows = (await sql`
      SELECT COALESCE(sum(quantity) FILTER (WHERE unit = 'token' AND status = 'ok'), 0) AS tokens,
             count(*) FILTER (WHERE status = 'ok') AS calls_ok,
             count(*) FILTER (WHERE status = 'error') AS calls_error
      FROM provider_usage_events WHERE provider = 'openai' AND occurred_at >= ${since.toISOString()}
    `) as Record<string, unknown>[];
    const r = rows[0] ?? {};
    return { tokens: num(r.tokens), callsOk: num(r.calls_ok), callsError: num(r.calls_error) };
  } catch {
    return null;
  }
}

export type AdminUserRow = { id: string; name: string; email: string; isActive: boolean; emailVerified: boolean; createdAt: string; lastLoginAt: string | null; isPlatformAdmin: boolean };

/** Lista global de usuários. Nunca seleciona password_hash nem tokens. Paginação e busca parametrizadas. */
export async function listUsers(options: { query?: string; page?: number; pageSize?: number }): Promise<{ rows: AdminUserRow[]; total: number } | null> {
  const pageSize = Math.min(Math.max(options.pageSize ?? 25, 1), 100);
  const page = Math.min(Math.max(options.page ?? 1, 1), 10_000);
  const like = options.query ? `%${options.query.replace(/[\\%_]/g, (c) => `\\${c}`).slice(0, 80)}%` : null;
  try {
    // O total vem de uma consulta própria: não depende de a página pedida ter linhas.
    const totalRows = (await sql`SELECT count(*) AS n FROM users u WHERE (${like}::text IS NULL OR u.email ILIKE ${like} OR u.name ILIKE ${like})`) as Record<string, unknown>[];
    const rows = (await sql`
      SELECT u.id, u.name, u.email, u.is_active, u.email_verified, u.created_at, u.last_login_at,
             EXISTS (SELECT 1 FROM platform_admins pa WHERE pa.user_id = u.id AND pa.revoked_at IS NULL) AS is_platform_admin
      FROM users u
      WHERE (${like}::text IS NULL OR u.email ILIKE ${like} OR u.name ILIKE ${like})
      ORDER BY u.created_at DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `) as Record<string, unknown>[];
    return {
      total: num(totalRows[0]?.n),
      rows: rows.map((r) => ({
        id: String(r.id), name: String(r.name ?? ""), email: String(r.email ?? ""), isActive: r.is_active === true, emailVerified: r.email_verified === true,
        createdAt: new Date(String(r.created_at)).toISOString(), lastLoginAt: r.last_login_at ? new Date(String(r.last_login_at)).toISOString() : null,
        isPlatformAdmin: r.is_platform_admin === true
      }))
    };
  } catch {
    return null;
  }
}

/** Integrações: informa SOMENTE se a variável está configurada (nunca o valor) e não faz chamadas externas. */
export function getIntegrationReadiness(env: Record<string, string | undefined> = process.env) {
  const has = (name: string) => Boolean(env[name] && env[name]!.trim());
  return [
    { name: "Consulta empresarial (fornecedor de dados)", configured: has("CASA_DOS_DADOS_API_KEY"), note: "A API não informa saldo; o consumo é registrado localmente." },
    { name: "Banco de dados (Neon)", configured: has("DATABASE_URL"), note: "Monitoramento de consumo exige token da API do Neon (não configurado)." },
    { name: "Pagamentos (Stripe)", configured: has("STRIPE_SECRET_KEY") && has("STRIPE_WEBHOOK_SECRET"), note: "Receita lida dos pedidos locais; taxas e reembolsos exigiriam a API do Stripe." },
    { name: "IA (OpenAI)", configured: has("OPENAI_API_KEY"), note: "Tokens registrados a partir da resposta do modelo." },
    { name: "Hospedagem (Vercel)", configured: has("VERCEL_API_TOKEN"), note: "Monitoramento exige token da API da Vercel (não configurado)." }
  ];
}
