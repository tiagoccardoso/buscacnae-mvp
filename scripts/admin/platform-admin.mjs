#!/usr/bin/env node
/**
 * Procedimento de operador para a role `platform_admin` (não existe endpoint web para conceder).
 *   node scripts/admin/platform-admin.mjs list
 *   node scripts/admin/platform-admin.mjs grant  <email> --reason "motivo"
 *   node scripts/admin/platform-admin.mjs revoke <email> --reason "motivo"
 * Usa DATABASE_URL do ambiente (use a branch de homologação para testes). Nenhum segredo é impresso.
 * Cada concessão/revogação é gravada em admin_audit_logs. O e-mail é só um localizador: a concessão fica no user_id.
 */
import { neon } from "@neondatabase/serverless";
import os from "node:os";

const [command, emailArg, ...rest] = process.argv.slice(2);
const reasonIndex = rest.indexOf("--reason");
const reason = reasonIndex >= 0 ? String(rest[reasonIndex + 1] ?? "").trim().slice(0, 300) : "";
const operator = `${os.userInfo().username}@${os.hostname()}`;

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL não definida.");
  process.exit(1);
}
const sql = neon(process.env.DATABASE_URL);

async function findUser(email) {
  const rows = await sql`SELECT id, email, is_active, email_verified FROM users WHERE lower(email) = lower(${email})`;
  return rows[0] ?? null;
}

// Concessão/revogação e auditoria na MESMA transação: sem log gravado, a mudança não é confirmada.
function auditQuery(action, userId, details) {
  return sql`INSERT INTO admin_audit_logs (actor_label, action, target_type, target_id, outcome, details)
             VALUES (${operator}, ${action}, 'user', ${userId}, 'ok', ${JSON.stringify(details)}::jsonb)`;
}
if (/(token|secret|senha|password|api[-_ ]?key|bearer|postgres(ql)?:\/\/|[A-Za-z0-9_\-]{32,})/i.test(reason)) {
  console.error("O motivo parece conter credencial ou valor longo; descreva apenas a justificativa.");
  process.exit(1);
}

if (command === "list") {
  const rows = await sql`SELECT u.email, pa.granted_at, pa.granted_by, pa.revoked_at FROM platform_admins pa JOIN users u ON u.id = pa.user_id ORDER BY pa.granted_at`;
  console.table(rows);
} else if ((command === "grant" || command === "revoke") && emailArg) {
  if (!reason) {
    console.error('Informe --reason "motivo".');
    process.exit(1);
  }
  const user = await findUser(emailArg);
  if (!user) {
    console.error("Usuário não encontrado.");
    process.exit(1);
  }
  if (command === "grant") {
    if (!user.is_active) {
      console.error("A conta está inativa.");
      process.exit(1);
    }
    await sql.transaction([
      sql`INSERT INTO platform_admins (user_id, granted_by, reason) VALUES (${user.id}, ${operator}, ${reason})
          ON CONFLICT (user_id) DO UPDATE SET revoked_at = NULL, revoked_by = NULL, granted_at = NOW(), granted_by = ${operator}, reason = ${reason}`,
      auditQuery("platform_admin.grant", user.id, { reason, email_verified: user.email_verified })
    ]);
    console.log(`platform_admin concedido ao usuário ${user.id}.${user.email_verified ? "" : " Aviso: e-mail ainda não verificado."}`);
  } else {
    await sql.transaction([
      sql`UPDATE platform_admins SET revoked_at = NOW(), revoked_by = ${operator} WHERE user_id = ${user.id} AND revoked_at IS NULL`,
      auditQuery("platform_admin.revoke", user.id, { reason })
    ]);
    console.log(`platform_admin revogado do usuário ${user.id}.`);
  }
} else {
  console.error('Uso: platform-admin.mjs list | grant <email> --reason "..." | revoke <email> --reason "..."');
  process.exit(1);
}
