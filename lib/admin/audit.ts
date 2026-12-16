import { sql } from "@/lib/db";

export type AdminAuditInput = {
  actorUserId?: string | null;
  actorLabel?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  outcome?: "ok" | "denied" | "error";
  details?: Record<string, unknown>;
};

const SENSITIVE_KEY = /(token|secret|password|senha|api[-_]?key|authorization|cookie)/i;

/** Remove qualquer chave que pareça segredo e limita o tamanho dos valores antes de gravar. */
export function sanitizeAuditDetails(details: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details ?? {})) {
    if (SENSITIVE_KEY.test(key)) continue;
    out[key] = typeof value === "string" ? value.slice(0, 300) : value;
  }
  return out;
}

/** A auditoria nunca derruba a operação principal: falha de gravação é registrada no log do servidor. */
export async function recordAdminAudit(input: AdminAuditInput): Promise<void> {
  try {
    await sql`
      INSERT INTO admin_audit_logs (actor_user_id, actor_label, action, target_type, target_id, outcome, details)
      VALUES (${input.actorUserId ?? null}, ${input.actorLabel ?? null}, ${input.action.slice(0, 120)}, ${input.targetType ?? null},
              ${input.targetId ?? null}, ${input.outcome ?? "ok"}, ${JSON.stringify(sanitizeAuditDetails(input.details))}::jsonb)
    `;
  } catch (error) {
    console.error("[admin-audit] falha ao gravar auditoria", error instanceof Error ? error.message : "erro");
  }
}
