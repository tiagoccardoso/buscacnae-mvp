import { requirePlatformAdmin } from "@/lib/admin/auth";
import { getIntegrationReadiness } from "@/lib/admin/metrics";

export default async function AdminIntegrationsPage() {
  await requirePlatformAdmin();
  const items = getIntegrationReadiness();
  return (
    <section className="tile stack" aria-labelledby="i-t">
      <h2 id="i-t" className="title-3">Integrações</h2>
      <p className="footnote">Mostra apenas se cada credencial está configurada no servidor. Nenhum valor é exibido e nenhuma chamada paga é feita por esta página.</p>
      <div className="table-responsive">
        <table className="table">
          <thead><tr><th>Integração</th><th>Situação</th><th>Observação</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.name}><td data-label="Integração">{i.name}</td><td data-label="Situação">{i.configured ? "Configurada" : "Não configurada"}</td><td data-label="Observação">{i.note}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
