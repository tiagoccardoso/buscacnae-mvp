import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { isAuxiliaryDbEnabled } from "@/lib/usage/env";
import { isMissingRelationError } from "@/lib/usage/record";

export type ProviderLease = { acquired: boolean; degraded: boolean; owner: string; key: string };

/**
 * Trava distribuída (Neon) para que apenas UMA instância execute uma consulta externa equivalente.
 * - `INSERT ... ON CONFLICT DO UPDATE ... WHERE expirada`: atômico; assume a trava só se estiver livre ou vencida.
 * - Não mantém transação aberta durante a chamada externa. A trava vence sozinha (TTL) se a função for interrompida.
 * - Se o banco/tabela não estiver disponível, devolve `degraded` e o fluxo segue sem trava (comportamento anterior).
 */
export async function acquireProviderLease(key: string, ttlMs: number): Promise<ProviderLease> {
  const owner = randomUUID();
  const lease: ProviderLease = { acquired: false, degraded: false, owner, key: key.slice(0, 200) };
  if (!isAuxiliaryDbEnabled()) return { ...lease, degraded: true };
  try {
    const rows = (await sql`
      INSERT INTO provider_request_leases (lease_key, owner, expires_at)
      VALUES (${lease.key}, ${owner}, NOW() + (${Math.max(1000, Math.trunc(ttlMs))} * INTERVAL '1 millisecond'))
      ON CONFLICT (lease_key) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at, created_at = NOW()
      WHERE provider_request_leases.expires_at < NOW()
      RETURNING owner
    `) as Array<{ owner: string }>;
    return { ...lease, acquired: rows[0]?.owner === owner };
  } catch (error) {
    if (!isMissingRelationError(error)) console.warn("[lease] indisponível; seguindo sem trava", error instanceof Error ? error.message : "erro");
    return { ...lease, degraded: true };
  }
}

export async function releaseProviderLease(lease: ProviderLease): Promise<void> {
  if (!lease.acquired) return;
  try {
    await sql`DELETE FROM provider_request_leases WHERE lease_key = ${lease.key} AND owner = ${lease.owner}`;
  } catch {
    // a trava vence sozinha
  }
}
