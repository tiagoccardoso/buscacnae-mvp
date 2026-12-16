import { sql } from "@/lib/db";

/**
 * Administração GLOBAL do BuscaCNAE (role `platform_admin`).
 * - A fonte da verdade é a tabela `platform_admins` (concessão só por script de operador).
 * - A role NUNCA vem de cookie, parâmetro, localStorage nem do CRM (owner/admin/member não conferem acesso global).
 * - Consulta o banco a cada chamada: revogar (`revoked_at`) tem efeito imediato.
 */
export async function isPlatformAdmin(userId: string | null | undefined): Promise<boolean> {
  if (!userId || !/^[0-9a-f-]{32,36}$/i.test(userId)) return false;
  try {
    const rows = (await sql`
      SELECT 1 AS ok
      FROM platform_admins pa
      JOIN users u ON u.id = pa.user_id
      WHERE pa.user_id = ${userId} AND pa.revoked_at IS NULL AND u.is_active = TRUE
      LIMIT 1
    `) as unknown[];
    return rows.length > 0;
  } catch {
    return false; // sem tabela/erro de banco: nega (fail closed)
  }
}
