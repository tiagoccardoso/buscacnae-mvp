import { requirePlatformAdmin } from "@/lib/admin/auth";
import { evaluateAlerts } from "@/lib/admin/alerts";
import { estimateCreditsAvoided, FEATURE_LABELS, getDailyCredits, getFunnelRaw, getUsageByOrigin, summarizeFunnel } from "@/lib/admin/efficiency";
import { billingCycleBounds, cacheHitRate, estimateCredits, estimateUnitCostCents, getCostConfig, getUsageTotals, projectCycleCredits, usageWindowStart } from "@/lib/admin/metrics";
import { currentCycleKey } from "@/lib/acquisition/core";
import { getNumericSetting } from "@/lib/settings/platform-settings";

const int = (v: number | null) => (v === null ? "—" : Math.round(v).toLocaleString("pt-BR"));
const brl = (cents: number | null) => (cents === null ? "—" : (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const pct = (v: number | null, digits = 1) => (v === null ? "—" : `${(v * 100).toFixed(digits)}%`);

const STATUS_LABELS: Record<string, string> = {
  quoted: "Orçado", pending_payment: "Aguardando pagamento", paid: "Pago", processing: "Em montagem", partially_fulfilled: "Entrega parcial",
  completed: "Concluído", failed: "Falhou", refunded: "Reembolsado"
};

export default async function AdminEfficiencyPage() {
  await requirePlatformAdmin();
  const config = await getCostConfig("casadosdados");
  const cycle = billingCycleBounds(config?.cycleRenewalDay ?? null);
  const since = usageWindowStart(cycle?.start ?? null);
  const [totals, origins, daily, funnelRaw, minMargin, budgetLimit] = await Promise.all([
    getUsageTotals("casadosdados", since),
    getUsageByOrigin("casadosdados", since),
    getDailyCredits("casadosdados", since),
    getFunnelRaw(since, currentCycleKey()),
    getNumericSetting("alerts.min_margin_percent"),
    getNumericSetting("budget.cycle_credit_limit")
  ]);

  const creditsUsed = totals ? estimateCredits(totals, config) : null;
  const daysElapsed = cycle ? Math.max(1, cycle.daysTotal - cycle.daysLeft) : 0;
  const projected = cycle ? projectCycleCredits(creditsUsed, daysElapsed, cycle.daysTotal) : null;
  const unitCost = estimateUnitCostCents(config);
  const funnel = funnelRaw ? summarizeFunnel(funnelRaw, unitCost) : null;
  const hit = totals ? cacheHitRate(totals) : null;
  const avoided = totals ? estimateCreditsAvoided(totals) : null;
  const calls = totals ? totals.searchOk + totals.searchError + totals.detailOk + totals.detailError + totals.otherRequests : 0;
  const errors = totals ? totals.searchError + totals.detailError : 0;

  const alerts = evaluateAlerts({
    creditsUsed, creditsTotal: config?.creditsTotal ?? null, creditsProjected: projected, cycleDaysElapsed: daysElapsed,
    marginPctPerLead: funnel?.marginPctPerLead ?? null, minMarginPct: minMargin,
    refundRate: funnel?.refundRate ?? null, refundVolume: funnelRaw?.paidOrders ?? 0,
    cacheHitRate: hit, providerCalls: calls, errorRate: calls > 0 ? errors / calls : null,
    stalledOrders: funnelRaw?.stalledOrders ?? 0, failedOrders: funnelRaw?.failedOrders ?? 0,
    budgetReserved: funnelRaw?.budgetReserved ?? null, budgetLimit: budgetLimit > 0 ? budgetLimit : null,
    quotesUnconfirmed: (funnelRaw?.quotesUnconfirmed ?? 0) > 0
  });

  const maxDaily = Math.max(1, ...daily.map((d) => d.credits));
  const maxOrigin = Math.max(1, ...(origins ?? []).map((o) => o.credits));

  return (
    <div className="stack">
      <section className="tile stack" aria-labelledby="e-alert">
        <h2 id="e-alert" className="title-3">Alertas</h2>
        {alerts.length === 0 ? (
          <p className="notice success">Nenhum alerta no período.</p>
        ) : (
          <ul className="stack-xs admin-alert-list">
            {alerts.map((alert) => (
              <li key={alert.id} className={`notice ${alert.severity === "critical" ? "danger" : alert.severity === "warning" ? "warning" : "info"}`}>
                <strong><span className="sr-only">{alert.severity === "critical" ? "Crítico: " : alert.severity === "warning" ? "Atenção: " : "Informação: "}</span>{alert.title}.</strong> {alert.detail}
              </li>
            ))}
          </ul>
        )}
        <p className="footnote">Avaliados a cada abertura desta tela. Não há envio por e-mail: nenhum serviço de e-mail está configurado no projeto.</p>
      </section>

      <section className="tile stack" aria-labelledby="e-api">
        <h2 id="e-api" className="title-3">Uso do fornecedor — registrado</h2>
        <p className="footnote">Período: {cycle ? `ciclo atual (desde ${cycle.start.toLocaleDateString("pt-BR", { timeZone: "UTC" })})` : "últimos 30 dias"}. Crédito = registro devolvido pela pesquisa + 1 por consulta de detalhe; erro e resposta vazia não consomem (regra informada pelo operador).</p>
        {!totals ? (
          <p className="notice warning">Sem registros de consumo disponíveis (tabela ainda não criada ou sem dados).</p>
        ) : (
          <div className="stat-group">
            <div><span className="caption">Créditos consumidos (estimado)</span><strong className="title-2">{int(creditsUsed)}</strong></div>
            <div><span className="caption">Chamadas ao fornecedor</span><strong className="title-2">{int(calls)}</strong></div>
            <div><span className="caption">Aproveitamento do cache</span><strong className="title-2">{pct(hit)}</strong></div>
            <div><span className="caption">Créditos evitados pelo cache (estimado)</span><strong className="title-2">{int(avoided)}</strong></div>
            <div><span className="caption">Taxa de erro</span><strong className="title-2">{calls > 0 ? pct(errors / calls) : "—"}</strong></div>
            <div><span className="caption">Latência p95</span><strong className="title-2">{totals.p95DurationMs === null ? "—" : `${totals.p95DurationMs} ms`}</strong></div>
          </div>
        )}
      </section>

      <section className="tile stack" aria-labelledby="e-origin">
        <h2 id="e-origin" className="title-3">Para onde vão os créditos</h2>
        {!origins || origins.length === 0 ? (
          <p className="notice info">Sem eventos no período.</p>
        ) : (
          <div className="table-responsive">
            <table className="table">
              <caption className="sr-only">Créditos por origem e motivo</caption>
              <thead><tr><th scope="col">Origem</th><th scope="col">Motivo</th><th scope="col">Créditos</th><th scope="col">Chamadas</th><th scope="col">Evitadas pelo cache</th><th scope="col">Erros</th></tr></thead>
              <tbody>
                {origins.map((o) => (
                  <tr key={`${o.feature}|${o.reason}`}>
                    <td data-label="Origem">{FEATURE_LABELS[o.feature] ?? o.feature}</td>
                    <td data-label="Motivo">{o.reason || "—"}</td>
                    <td data-label="Créditos">
                      <span className="admin-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, (o.credits / maxOrigin) * 100)}%` }} /></span>
                      {int(o.credits)}
                    </td>
                    <td data-label="Chamadas">{int(o.calls)}</td>
                    <td data-label="Evitadas pelo cache">{int(o.cacheHits)}</td>
                    <td data-label="Erros">{int(o.errors)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="tile stack" aria-labelledby="e-day">
        <h2 id="e-day" className="title-3">Créditos por dia</h2>
        {daily.length === 0 ? (
          <p className="notice info">Sem eventos no período.</p>
        ) : (
          <div className="table-responsive">
            <table className="table">
              <caption className="sr-only">Créditos consumidos e consultas evitadas por dia</caption>
              <thead><tr><th scope="col">Dia</th><th scope="col">Créditos</th><th scope="col">Evitadas pelo cache</th></tr></thead>
              <tbody>
                {daily.map((d) => (
                  <tr key={d.day}>
                    <td data-label="Dia">{d.day.split("-").reverse().join("/")}</td>
                    <td data-label="Créditos"><span className="admin-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, (d.credits / maxDaily) * 100)}%` }} /></span>{int(d.credits)}</td>
                    <td data-label="Evitadas pelo cache">{int(d.cacheHits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="tile stack" aria-labelledby="e-funnel">
        <h2 id="e-funnel" className="title-3">Compra por orçamento — funil e margem</h2>
        {!funnelRaw || !funnel ? (
          <p className="notice info">O fluxo novo ainda não tem dados (tabelas não criadas ou nenhum orçamento no período).</p>
        ) : (
          <>
            <div className="stat-group">
              <div><span className="caption">Orçamentos</span><strong className="title-2">{int(funnelRaw.quotes)}</strong></div>
              <div><span className="caption">Pedidos pagos</span><strong className="title-2">{int(funnelRaw.paidOrders)}</strong></div>
              <div><span className="caption">Conversão orçamento → pago</span><strong className="title-2">{pct(funnel.conversion)}</strong></div>
              <div><span className="caption">Receita líquida de reembolsos</span><strong className="title-2">{brl(funnel.netCents)}</strong></div>
              <div><span className="caption">Reembolsado</span><strong className="title-2">{brl(funnelRaw.refundedCents)} ({pct(funnel.refundRate)})</strong></div>
              <div><span className="caption">Empresas entregues / contratadas</span><strong className="title-2">{int(funnelRaw.delivered)} / {int(funnelRaw.contracted)}</strong></div>
              <div><span className="caption">Créditos por empresa (aquisição)</span><strong className="title-2">{funnel.creditsPerLead === null ? "—" : funnel.creditsPerLead.toFixed(2).replace(".", ",")}</strong></div>
              <div><span className="caption">Créditos por empresa (com as contagens dos orçamentos)</span><strong className="title-2">{funnel.creditsPerLeadFull === null ? "—" : funnel.creditsPerLeadFull.toFixed(2).replace(".", ",")}</strong></div>
              <div><span className="caption">Receita por empresa</span><strong className="title-2">{brl(funnel.revenuePerLeadCents === null ? null : Math.round(funnel.revenuePerLeadCents))}</strong></div>
              <div><span className="caption">Custo estimado por empresa</span><strong className="title-2">{unitCost === null ? "informe o plano" : brl(funnel.costPerLeadCents === null ? null : Math.round(funnel.costPerLeadCents))}</strong></div>
              <div><span className="caption">Margem estimada por empresa</span><strong className="title-2">{funnel.marginPctPerLead === null ? "—" : `${funnel.marginPctPerLead.toFixed(1)}%`}</strong></div>
            </div>
            {funnelRaw.byStatus.length > 0 ? (
              <ul className="admin-chip-list" aria-label="Pedidos por estado">
                {funnelRaw.byStatus.map((s) => <li key={s.status} className="chip">{STATUS_LABELS[s.status] ?? s.status}: {int(s.count)}</li>)}
              </ul>
            ) : null}
            <p className="footnote">Custo por crédito = mensalidade ÷ créditos do plano (estimativa; ignora excedentes e descontos). A margem considera também os créditos gastos nas contagens dos orçamentos. O teto de reservas usa o mês calendário (UTC); os alertas de crédito usam o ciclo do plano. A margem não é lucro contábil.</p>
          </>
        )}
      </section>
    </div>
  );
}
