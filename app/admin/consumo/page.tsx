import { requirePlatformAdmin } from "@/lib/admin/auth";
import { billingCycleBounds, cacheHitRate, estimateCredits, getCostConfig, getDailyUsage, getUsageTotals, projectCycleCredits, usageWindowStart } from "@/lib/admin/metrics";
import { saveCostConfigAction } from "./actions";

const int = (v: number | null) => (v === null ? "indisponível" : Math.round(v).toLocaleString("pt-BR"));
const brl = (cents: number | null) => (cents === null ? "não informado" : (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));

export default async function AdminConsumptionPage() {
  await requirePlatformAdmin();
  const config = await getCostConfig("casadosdados");
  const cycle = billingCycleBounds(config?.cycleRenewalDay ?? null);
  const since = usageWindowStart(cycle?.start ?? null);
  const [totals, daily] = await Promise.all([getUsageTotals("casadosdados", since), getDailyUsage("casadosdados", since)]);
  const creditsUsed = totals ? estimateCredits(totals, config) : null;
  const daysElapsed = cycle ? Math.max(1, cycle.daysTotal - cycle.daysLeft) : 0;
  const projected = cycle ? projectCycleCredits(creditsUsed, daysElapsed, cycle.daysTotal) : null;
  const requests = totals ? totals.searchOk + totals.searchError + totals.detailOk + totals.detailError + totals.otherRequests : null;
  const hit = totals ? cacheHitRate(totals) : null;

  return (
    <div className="stack">
      <section className="tile stack" aria-labelledby="c-reg">
        <h2 id="c-reg" className="title-3">Consultas empresariais — registrado</h2>
        <p className="footnote">Período: {cycle ? `ciclo atual (desde ${cycle.start.toLocaleDateString("pt-BR", { timeZone: "UTC" })})` : "últimos 30 dias (defina o dia de renovação para usar o ciclo)"}. O plano cobra por registro retornado, não por requisição.</p>
        {!totals ? (
          <p className="notice warning">Não há registros de consumo disponíveis (tabela ainda não criada ou sem dados).</p>
        ) : (
          <div className="stat-group">
            <div><span className="caption">Requisições ao fornecedor</span><strong className="title-2">{int(requests)}</strong></div>
            <div><span className="caption">Pesquisas: requisições (ok / falha)</span><strong className="title-2">{int(totals.searchOk)} / {int(totals.searchError)}</strong></div>
            <div><span className="caption">Registros retornados (cobrados)</span><strong className="title-2">{int(totals.searchRows)}</strong></div>
            <div><span className="caption">Detalhamentos (ok / falha)</span><strong className="title-2">{int(totals.detailOk)} / {int(totals.detailError)}</strong></div>
            <div><span className="caption">Evitadas pelo cache</span><strong className="title-2">{int(totals.cacheHitsSearch + totals.cacheHitsDetail)}</strong></div>
            <div><span className="caption">Aproveitamento do cache</span><strong className="title-2">{hit === null ? "—" : `${(hit * 100).toFixed(1)}%`}</strong></div>
            <div><span className="caption">Latência média / p95</span><strong className="title-2">{totals.avgDurationMs === null ? "—" : `${totals.avgDurationMs} / ${totals.p95DurationMs} ms`}</strong></div>
          </div>
        )}
      </section>

      <section className="tile stack" aria-labelledby="c-est">
        <h2 id="c-est" className="title-3">Créditos e ciclo — estimado</h2>
        {config && creditsUsed !== null ? (
          <div className="stat-group">
            <div><span className="caption">Créditos usados (estimado)</span><strong className="title-2">{int(creditsUsed)}</strong></div>
            <div><span className="caption">Contratados</span><strong className="title-2">{int(config.creditsTotal)}</strong></div>
            <div><span className="caption">Disponíveis (estimado)</span><strong className="title-2">{config.creditsTotal === null ? "—" : int(config.creditsTotal - creditsUsed)}</strong></div>
            <div><span className="caption">Consumido</span><strong className="title-2">{config.creditsTotal ? `${((creditsUsed / config.creditsTotal) * 100).toFixed(1)}%` : "—"}</strong></div>
            <div><span className="caption">Projeção até o fim do ciclo</span><strong className="title-2">{int(projected)}</strong></div>
            <div><span className="caption">Dias restantes</span><strong className="title-2">{cycle ? cycle.daysLeft : "—"}</strong></div>
          </div>
        ) : (
          <p className="notice info">Informe o plano e as regras de créditos abaixo para estimar o consumo. A API do fornecedor não informa saldo; estes valores são estimativas e devem ser conciliados com o painel do fornecedor.</p>
        )}
        {config ? <p className="footnote">Plano: {config.planName ?? "—"} · Mensalidade: {brl(config.monthlyFeeCents)}</p> : null}
      </section>

      <section className="tile stack" aria-labelledby="c-dia">
        <h2 id="c-dia" className="title-3">Por dia</h2>
        {daily.length === 0 ? (
          <p className="notice info">Sem eventos no período.</p>
        ) : (
          <div className="table-responsive">
            <table className="table">
              <thead><tr><th>Dia</th><th>Requisições</th><th>Evitadas pelo cache</th></tr></thead>
              <tbody>
                {daily.map((d) => (
                  <tr key={d.day}><td data-label="Dia">{d.day}</td><td data-label="Requisições">{int(d.requests)}</td><td data-label="Cache">{int(d.cacheHits)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="tile stack" aria-labelledby="c-cfg">
        <h2 id="c-cfg" className="title-3">Plano contratado (cadastro manual)</h2>
        <form action={saveCostConfigAction} className="stack">
          <label className="field">Nome do plano<input className="input" name="plan_name" defaultValue={config?.planName ?? ""} maxLength={120} /></label>
          <label className="field">Mensalidade (R$)<input className="input" name="monthly_fee" inputMode="decimal" defaultValue={config?.monthlyFeeCents === null || !config ? "" : (config.monthlyFeeCents! / 100).toString()} /></label>
          <label className="field">Créditos contratados no ciclo<input className="input" name="credits_total" inputMode="numeric" defaultValue={config?.creditsTotal ?? ""} /></label>
          <label className="field">Créditos por registro retornado (pesquisa)<input className="input" name="credits_per_search" inputMode="decimal" defaultValue={config?.creditsPerSearchRequest ?? ""} /></label>
          <label className="field">Créditos por consulta de detalhamento<input className="input" name="credits_per_detail" inputMode="decimal" defaultValue={config?.creditsPerDetailRequest ?? ""} /></label>
          <label className="field">Dia de renovação (1–31)<input className="input" name="renewal_day" inputMode="numeric" defaultValue={config?.cycleRenewalDay ?? ""} /></label>
          <label className="field">Observações<textarea className="textarea" name="notes" maxLength={500} defaultValue={config?.notes ?? ""} /></label>
          <button className="button" type="submit">Salvar plano</button>
        </form>
        <p className="footnote">A alteração é registrada na auditoria. Use as regras do seu contrato: não existe valor padrão.</p>
      </section>
    </div>
  );
}
