import { requirePlatformAdmin } from "@/lib/admin/auth";
import { getPlatformOverview } from "@/lib/admin/metrics";

const fmt = (value: number | null) => (value === null ? "indisponível" : value.toLocaleString("pt-BR"));

export default async function AdminOverviewPage() {
  await requirePlatformAdmin();
  const overview = await getPlatformOverview();
  return (
    <div className="stack">
      <section className="tile stack" aria-labelledby="ov-usuarios">
        <h2 id="ov-usuarios" className="title-3">Usuários e pesquisas</h2>
        <div className="stat-group">
          <div><span className="caption">Usuários cadastrados</span><strong className="title-2">{fmt(overview.users)}</strong></div>
          <div><span className="caption">Contas ativas</span><strong className="title-2">{fmt(overview.activeUsers)}</strong></div>
          <div><span className="caption">Novos cadastros (30 dias)</span><strong className="title-2">{fmt(overview.newUsers30)}</strong></div>
          <div><span className="caption">Pesquisas (30 dias)</span><strong className="title-2">{fmt(overview.searches30)}</strong></div>
        </div>
        <p className="footnote">Valores registrados no banco operacional. &quot;Indisponível&quot; significa que a consulta não pôde ser feita.</p>
      </section>
      <section className="tile stack">
        <h2 className="title-3">Próximas métricas</h2>
        <p className="footnote">Receita, taxas do Stripe, margem, Vercel, Neon e IA entram na fase 2. Nenhum valor financeiro é exibido antes de existir fonte real.</p>
      </section>
    </div>
  );
}
