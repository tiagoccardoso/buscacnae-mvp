import { requirePlatformAdmin } from "@/lib/admin/auth";
import { getRecentAudit } from "@/lib/admin/metrics";
import { formatDateTime } from "@/lib/format";

export default async function AdminAuditPage() {
  await requirePlatformAdmin();
  const entries = await getRecentAudit(100);
  return (
    <section className="tile stack" aria-labelledby="aud">
      <h2 id="aud" className="title-3">Auditoria administrativa</h2>
      {entries.length === 0 ? (
        <p className="notice info">Nenhum evento registrado.</p>
      ) : (
        <div className="table-responsive">
          <table className="table">
            <thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Alvo</th><th>Resultado</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td data-label="Quando">{formatDateTime(e.occurredAt)}</td>
                  <td data-label="Quem">{e.actor}</td>
                  <td data-label="Ação">{e.action}</td>
                  <td data-label="Alvo">{e.target}</td>
                  <td data-label="Resultado">{e.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
