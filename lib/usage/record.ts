import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { isAuxiliaryDbEnabled } from "@/lib/usage/env";
import { getUsageContext } from "@/lib/usage/context";

const MISSING_TABLE_PAUSE_MS = 5 * 60_000;
let pausedUntil = 0;

/** Postgres 42P01 (undefined_table) ou mensagem equivalente. */
export function isMissingRelationError(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : "";
  return code === "42P01" || /relation .* does not exist/i.test(message);
}

/** Uso interno em testes. */
export function resetUsagePauseForTests() {
  pausedUntil = 0;
}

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
  /** Motivo da consulta externa (ex.: pre_payment_search); por padrão vem do contexto. */
  reason?: string;
  /** Chave de idempotência; por padrão gera uma nova a cada evento (cada tentativa/retry é um evento distinto). */
  idempotencyKey?: string;
};

/**
 * Registra um evento de consumo SEM dados cadastrais, chaves ou tokens. Deve ser aguardado (em serverless a função pode encerrar antes); nunca lança erro nem falha a operação principal.
 * Importante: "request" NÃO é "crédito". O custo só é estimado quando há regra configurada (provider_cost_configurations).
 */
export async function recordProviderUsage(input: UsageEventInput): Promise<void> {
  if (!isAuxiliaryDbEnabled()) return;
  // Esquema ainda não migrado: pausa o registro por alguns minutos em vez de falhar a cada chamada.
  if (Date.now() < pausedUntil) return;
  const context = getUsageContext();
  try {
    await sql`
      INSERT INTO provider_usage_events
        (idempotency_key, provider, operation, profile_id, feature, reason, search_id, order_id, status, http_status, attempt, quantity, unit, duration_ms, from_cache)
      VALUES
        (${input.idempotencyKey ?? randomUUID()}, ${input.provider}, ${input.operation}, ${context.profileId ?? null}, ${context.feature ?? null}, ${input.reason ?? context.reason ?? null},
         ${context.searchId ?? null}, ${context.orderId ?? null}, ${input.status}, ${input.httpStatus ?? null}, ${input.attempt ?? 0},
         ${Math.max(0, Math.trunc(input.quantity ?? 1))}, ${input.unit ?? "request"}, ${input.durationMs === null || input.durationMs === undefined ? null : Math.round(input.durationMs)},
         ${input.fromCache === true})
      ON CONFLICT (idempotency_key) DO NOTHING
    `;
  } catch (error) {
    if (isMissingRelationError(error)) {
      pausedUntil = Date.now() + MISSING_TABLE_PAUSE_MS;
      console.warn("[usage] tabela provider_usage_events ausente; registro pausado até a migração (sql/neon_platform_admin.sql).");
      return;
    }
    console.error("[usage] falha ao registrar consumo", error instanceof Error ? error.message : "erro");
  }
}

export function operationFromPath(path: string, method: string): string {
  if (method === "POST" && /(search|pesquisa)/i.test(path)) return "search";
  if (method === "GET" && /\/cnpj\//i.test(path)) return "detail";
  return "other";
}
