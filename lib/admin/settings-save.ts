import { sql } from "@/lib/db";
import { isSettingKey, validateSettingValue, type SettingKey } from "@/lib/settings/platform-settings";

export class SettingsSaveError extends Error {}

/**
 * Grava (ou restaura o padrão de) uma configuração e a auditoria na MESMA transação, registrando o valor anterior.
 * Sem `server-only`: a autorização (platform_admin) é feita pela action que chama esta função.
 */
export async function applySettingChange(input: { actorUserId: string; key: string; value?: unknown; restore?: boolean }): Promise<{ key: SettingKey; previous: unknown; next: number | null }> {
  if (!isSettingKey(input.key)) throw new SettingsSaveError("Configuração desconhecida.");
  const key = input.key;
  const rows = (await sql`SELECT value FROM platform_settings WHERE key = ${key}`) as Array<{ value: unknown }>;
  const previous = rows[0]?.value ?? null;
  if (input.restore) {
    await sql.transaction([
      { text: `DELETE FROM platform_settings WHERE key = $1`, params: [key] },
      { text: `INSERT INTO admin_audit_logs (actor_user_id, action, target_type, target_id, outcome, details) VALUES ($1,'setting.restore','setting',$2,'ok',$3::jsonb)`, params: [input.actorUserId, key, JSON.stringify({ previous })] }
    ]);
    return { key, previous, next: null };
  }
  let value: number;
  try {
    value = validateSettingValue(key, input.value);
  } catch (error) {
    throw new SettingsSaveError(error instanceof Error ? error.message : "Valor inválido.");
  }
  await sql.transaction([
    {
      text: `INSERT INTO platform_settings (key, value, updated_at, updated_by) VALUES ($1, to_jsonb($2::numeric), NOW(), $3)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
      params: [key, value, input.actorUserId]
    },
    { text: `INSERT INTO admin_audit_logs (actor_user_id, action, target_type, target_id, outcome, details) VALUES ($1,'setting.save','setting',$2,'ok',$3::jsonb)`, params: [input.actorUserId, key, JSON.stringify({ previous, value })] }
  ]);
  return { key, previous, next: value };
}
