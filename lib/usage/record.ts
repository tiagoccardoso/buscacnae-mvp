import { randomUUID } from "node:crypto";
import { hasQueryExecutorForTests, sql } from "@/lib/db";
import { getUsageContext } from "@/lib/usage/context";

export type UsageStatus = "ok" | "error" | "cache_hit" | "aborted";

export type UsageEventInput = {
  provider: string;
  operation: string;
  status: UsageStatus;
  attempt?: number;
  httpStatus?: number | null;
  durationMs?: number | null;
  quantity?: number;
  unit?: "request" | "row" | "token";
  fromCache?: boolean;
  /** Chave de idempotência; por padrão gera uma nova a cada evento (cada tentativa/retry é um evento distinto). */
  idempotencyKey?: string;
};

/**
 * Registra um evento de consumo SEM dados cadastrais, chaves ou tokens. Deve ser aguardado (em serverless a função pode encerrar antes); nunca lança erro nem falha a operação principal.
 * Importante: "request" NÃO é "crédito". O custo só é estimado quando há regra configurada (provider_cost_configurations).
 */
export async function recordProviderUsage(input: UsageEventInput): Promise<void> {
  // Em processos do runner de testes (node --test) sem executor de banco de teste, não grava:
  // evita rede/banco real e não altera a contagem de requisições dos testes dos provedores.
  if (process.env.NODE_TEST_CONTEXT && !hasQueryExecutorForTests()) return;
  if (process.env.USAGE_TRACKING_DISABLED === "true") return;
  const context = getUsageContext();
  try {
    await sql`
      INSERT INTO provider_usage_events
        (idempotency_key, provider, operation, profile_id, feature, search_id, order_id, status, http_status, attempt, quantity, unit, duration_ms, from_cache)
      VALUES
        (${input.idempotencyKey ?? randomUUID()}, ${input.provider}, ${input.operation}, ${context.profileId ?? null}, ${context.feature ?? null},
         ${context.searchId ?? null}, ${context.orderId ?? null}, ${input.status}, ${input.httpStatus ?? null}, ${input.attempt ?? 0},
         ${Math.max(0, Math.trunc(input.quantity ?? 1))}, ${input.unit ?? "request"}, ${input.durationMs === null || input.durationMs === undefined ? null : Math.round(input.durationMs)},
         ${input.fromCache === true})
      ON CONFLICT (idempotency_key) DO NOTHING
    `;
  } catch (error) {
    console.error("[usage] falha ao registrar consumo", error instanceof Error ? error.message : "erro");
  }
}

export function operationFromPath(path: string, method: string): string {
  if (method === "POST" && /(search|pesquisa)/i.test(path)) return "search";
  if (method === "GET" && /\/cnpj\//i.test(path)) return "detail";
  return "other";
}
