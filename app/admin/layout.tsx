import type { Metadata } from "next";
import Link from "next/link";
import { requirePlatformAdmin } from "@/lib/admin/auth";
import { AdminNav } from "@/components/admin/admin-nav";

export const metadata: Metadata = { title: "Administração da Plataforma", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * A autorização também é repetida em cada página/ação: o layout não é reexecutado em toda navegação
 * entre páginas irmãs e não protege Route Handlers nem Server Actions.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requirePlatformAdmin();
  return (
    <main className="page">
      <div className="container">
        <header className="dashboard-header enter">
          <div className="stack-xs">
            <span className="eyebrow">Administração da Plataforma</span>
            <h1 className="title-large">BuscaCNAE · Administração</h1>
            <p className="footnote dashboard-account">
              {user.email} · <Link href="/dashboard">Voltar ao ambiente comercial</Link>
            </p>
          </div>
          <AdminNav />
        </header>
        <div className="dashboard-body">{children}</div>
      </div>
    </main>
  );
}
