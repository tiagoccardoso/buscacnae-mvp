import { requirePlatformAdmin } from "@/lib/admin/auth";
import {
  ALERT_THRESHOLDS, billingCycleBounds, contributionMargin, creditAlertLevel, estimateCredits, estimateUnitCostCents,
  getCostConfig, getRevenueSummary, getTokenUsage, getUsageTotals, usageWindowStart
} from "@/lib/admin/metrics";

const brl = (cents: number | null) => (cents === null ? "indisponível" : (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const int = (v: number | null) => (v === null ? "indisponível" : Math.round(v).toLocaleString("pt-BR"));

export default async function AdminFinancePage() {
  await requirePlatformAdmin();
  const config = await getCostConfig("casadosdados");
  const cycle = billingCycleBounds(config?.cycleRenewalDay ?? null);
  const since = usageWindowStart(cycle?.start ?? null);
  const [revenue, totals, tokens] = await Promise.all([getRevenueSummary(since), getUsageTotals("casadosdados", since), getTokenUsage(since)]);
  const creditsUsed = totals ? estimateCredits(totals, config) : null;
  const unitCost = estimateUnitCostCents(config);
  const margin = contributionMargin(revenue?.grossCents ?? null, creditsUsed, unitCost);
  const level = creditAlertLevel(creditsUsed, config?.creditsTotal ?? null);

  return (
    <div className="stack">
      {level !== null ? (
        <p className={`notice ${level >= 85 ? "warning" : "info"}`} role="status">
          Alerta: o consumo estimado de créditos atingiu {level}% do contratado (limiares: {ALERT_THRESHOLDS.join("/")}%).
        </p>
      ) : null}

      <section className="tile stack" aria-labelledby="f-rec">
        <h2 id="f-rec" className="title-3">Receita paga — registrada</h2>
        <p className="footnote">Período: {cycle ? "ciclo atual do fornecedor" : "últimos 30 dias"}. Soma bruta dos pedidos pagos em reais. Descontos, reembolsos e taxas do Stripe não são gravados no banco e por isso aparecem como indisponíveis.</p>
        {!revenue ? (
          <p className="notice warning">Não foi possível ler os pedidos.</p>
        ) : (
          <>
            <div className="stat-group">
              <div><span className="caption">Pedidos pagos</span><strong className="title-2">{int(revenue.paidCount)}</strong></div>
              <div><span className="caption">Receita bruta</span><strong className="title-2">{brl(revenue.grossCents)}</strong></div>
              <div><span className="caption">Ticket médio</span><strong className="title-2">{revenue.paidCount ? brl(revenue.grossCents / revenue.paidCount) : "—"}</strong></div>
              <div><span className="caption">Taxas / reembolsos / descontos</span><strong className="title-2">indisponível</strong></div>
            </div>
            <div className="table-responsive">
              <table className="table">
                <thead><tr><th>Origem</th><th>Pedidos</th><th>Receita bruta</th></tr></thead>
                <tbody>{revenue.byOrigin.map((o) => (<tr key={o.origin}><td data-label="Origem">{o.origin}</td><td data-label="Pedidos">{int(o.count)}</td><td data-label="Receita bruta">{brl(o.grossCents)}</td></tr>))}</tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="tile stack" aria-labelledby="f-mar">
        <h2 id="f-mar" className="title-3">Margem de contribuição — estimada</h2>
        {margin ? (
          <div className="stat-group">
            <div><span className="caption">Custo estimado do fornecedor</span><strong className="title-2">{brl(margin.costCents)}</strong></div>
            <div><span className="caption">Margem de contribuição</span><strong className="title-2">{brl(margin.marginCents)}</strong></div>
            <div><span className="caption">Margem %</span><strong className="title-2">{margin.marginPct === null ? "—" : `${(margin.marginPct * 100).toFixed(1)}%`}</strong></div>
          </div>
        ) : (
          <p className="notice info">Cadastre mensalidade, créditos contratados e regras de créditos em Consumo e custos para estimar o custo. Receita bruta menos custo estimado não é lucro contábil: não inclui infraestrutura, IA, taxas nem impostos.</p>
        )}
      </section>

      <section className="tile stack" aria-labelledby="f-ia">
        <h2 id="f-ia" className="title-3">IA (OpenAI) — registrado</h2>
        {tokens ? (
          <div className="stat-group">
            <div><span className="caption">Tokens consumidos</span><strong className="title-2">{int(tokens.tokens)}</strong></div>
            <div><span className="caption">Chamadas ok / erro</span><strong className="title-2">{int(tokens.callsOk)} / {int(tokens.callsError)}</strong></div>
            <div><span className="caption">Custo em reais</span><strong className="title-2">indisponível</strong></div>
          </div>
        ) : (
          <p className="notice warning">Sem registros de IA disponíveis.</p>
        )}
        <p className="footnote">O custo em reais depende da tabela de preços do modelo contratado, que não está cadastrada.</p>
      </section>
    </div>
  );
}
