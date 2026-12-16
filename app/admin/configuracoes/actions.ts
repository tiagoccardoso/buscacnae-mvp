"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/admin/auth";
import { recordAdminAudit } from "@/lib/admin/audit";
import { applySettingChange, SettingsSaveError } from "@/lib/admin/settings-save";
import { invalidateSettingsMemo } from "@/lib/settings/platform-settings";

/** Salva (ou restaura o padrão de) uma configuração operacional. Só platform_admin; valor validado; auditoria atômica. */
export async function saveSettingAction(formData: FormData): Promise<void> {
  const { user } = await requirePlatformAdmin();
  const key = String(formData.get("key") ?? "");
  const restore = formData.get("restore") !== null;
  let message = "";
  try {
    await applySettingChange({ actorUserId: user.id, key, value: formData.get("value"), restore });
  } catch (error) {
    await recordAdminAudit({ actorUserId: user.id, action: restore ? "setting.restore" : "setting.save", targetType: "setting", targetId: key.slice(0, 80), outcome: "error" });
    message = error instanceof SettingsSaveError ? error.message : "Não foi possível salvar a configuração.";
  }
  invalidateSettingsMemo();
  revalidatePath("/admin/configuracoes");
  redirect(message ? `/admin/configuracoes?error=${encodeURIComponent(message)}` : "/admin/configuracoes?saved=1");
}
