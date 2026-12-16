import { notFound } from "next/navigation";
import { getCurrentUser, type CurrentUser } from "@/lib/auth/server";
import { isPlatformAdmin } from "@/lib/admin/platform-admin";
import { recordAdminAudit } from "@/lib/admin/audit";

export type PlatformAdminContext = { user: CurrentUser };

/** Para Server Components, layouts, páginas e Server Actions. Quem não for admin recebe 404 (a existência da área não é revelada). */
export async function requirePlatformAdmin(): Promise<PlatformAdminContext> {
  const user = await getCurrentUser();
  if (!user || !(await isPlatformAdmin(user.id))) {
    if (user) await recordAdminAudit({ actorUserId: user.id, action: "admin.access", outcome: "denied" });
    notFound();
  }
  return { user };
}

/** Para Route Handlers: devolve o contexto ou uma resposta 404 uniforme (sem detalhes). */
export async function assertPlatformAdminForApi(): Promise<{ ok: true; user: CurrentUser } | { ok: false; response: Response }> {
  const user = await getCurrentUser();
  if (!user || !(await isPlatformAdmin(user.id))) {
    if (user) await recordAdminAudit({ actorUserId: user.id, action: "admin.api_access", outcome: "denied" });
    return { ok: false, response: new Response(JSON.stringify({ error: "Não encontrado." }), { status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" } }) };
  }
  return { ok: true, user };
}
