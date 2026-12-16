"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/admin/auth";
import { recordAdminAudit, sanitizeAuditDetails } from "@/lib/admin/audit";
import { sql } from "@/lib/db";

function optNumber(value: FormDataEntryValue | null, { min, max, integer }: { min: number; max: number; integer?: boolean }) {
  const raw = String(value ?? "").trim().replace(",", ".");
  if (raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) throw new Error("valor inválido");
  return n;
}

/** Cadastro MANUAL do plano da Casa dos Dados (a API não informa saldo). Exige admin; gera auditoria. */
export async function saveCostConfigAction(formData: FormData): Promise<void> {
  const { user } = await requirePlatformAdmin();
  const provider = "casadosdados"; // fixo no servidor: nunca vem do formulário
  try {
    const plan = String(formData.get("plan_name") ?? "").trim().slice(0, 120) || null;
    const feeReais = optNumber(formData.get("monthly_fee"), { min: 0, max: 1_000_000 });
    const credits = optNumber(formData.get("credits_total"), { min: 0, max: 1_000_000_000, integer: true });
    const perSearch = optNumber(formData.get("credits_per_search"), { min: 0, max: 100_000 });
    const perDetail = optNumber(formData.get("credits_per_detail"), { min: 0, max: 100_000 });
    const day = optNumber(formData.get("renewal_day"), { min: 1, max: 31, integer: true });
    const notes = String(formData.get("notes") ?? "").trim().slice(0, 500) || null;
    const auditDetails = JSON.stringify(sanitizeAuditDetails({ plan, credits, day }));
    // Mutação e auditoria na MESMA transação: sem auditoria gravada, a alteração não é confirmada.
    await sql.transaction([
      {
        text: `INSERT INTO provider_cost_configurations (provider, plan_name, monthly_fee_cents, credits_total, credits_per_search_request, credits_per_detail_request, cycle_renewal_day, notes, updated_at, updated_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),$9)
          ON CONFLICT (provider) DO UPDATE SET plan_name = EXCLUDED.plan_name, monthly_fee_cents = EXCLUDED.monthly_fee_cents, credits_total = EXCLUDED.credits_total,
            credits_per_search_request = EXCLUDED.credits_per_search_request, credits_per_detail_request = EXCLUDED.credits_per_detail_request,
            cycle_renewal_day = EXCLUDED.cycle_renewal_day, notes = EXCLUDED.notes, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
        params: [provider, plan, feeReais === null ? null : Math.round(feeReais * 100), credits, perSearch, perDetail, day, notes, user.id]
      },
      {
        text: `INSERT INTO admin_audit_logs (actor_user_id, action, target_type, target_id, outcome, details) VALUES ($1,'cost_config.save','provider',$2,'ok',$3::jsonb)`,
        params: [user.id, provider, auditDetails]
      }
    ]);
  } catch {
    await recordAdminAudit({ actorUserId: user.id, action: "cost_config.save", targetType: "provider", targetId: provider, outcome: "error" });
    throw new Error("Não foi possível salvar. Confira os valores informados.");
  }
  revalidatePath("/admin/consumo");
}
