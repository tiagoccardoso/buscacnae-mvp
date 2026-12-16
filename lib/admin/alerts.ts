import { creditAlertLevel } from "@/lib/admin/metrics";

export type AdminAlert = { id: string; severity: "info" | "warning" | "critical"; title: string; detail: string };

export type AlertInput = {
  creditsUsed: number | null;
  creditsTotal: number | null;
  creditsProjected: number | null;
  /** Dias já decorridos do ciclo (a projeção só é confiável depois de alguns dias). */
  cycleDaysElapsed: number;
  /** Margem estimada por empresa entregue, em % (null = sem dados). */
  marginPctPerLead: number | null;
  minMarginPct: number;
  refundRate: number | null;
  refundVolume: number;
  cacheHitRate: number | null;
  providerCalls: number;
  errorRate: number | null;
  stalledOrders: number;
  failedOrders: number;
  budgetReserved: number | null;
  budgetLimit: number | null;
  quotesUnconfirmed: boolean;
};

/** Avalia os alertas operacionais do painel. Função pura: sem acesso a banco, fácil de testar. */
export function evaluateAlerts(input: AlertInput): AdminAlert[] {
  const alerts: AdminAlert[] = [];

  const level = creditAlertLevel(input.creditsUsed, input.creditsTotal);
  if (level !== null) {
    alerts.push({
      id: `credits-${level}`,
      severity: level >= 95 ? "critical" : level >= 85 ? "warning" : "info",
      title: `Créditos do plano em ${level}% ou mais`,
      detail: `${Math.round(input.creditsUsed ?? 0).toLocaleString("pt-BR")} de ${Math.round(input.creditsTotal ?? 0).toLocaleString("pt-BR")} créditos usados no ciclo (estimado).`
    });
  }
  if (input.cycleDaysElapsed >= 3 && input.creditsProjected !== null && input.creditsTotal && input.creditsProjected > input.creditsTotal) {
    alerts.push({
      id: "credits-projection",
      severity: "warning",
      title: "Projeção acima do plano",
      detail: `No ritmo atual o ciclo termina com cerca de ${Math.round(input.creditsProjected).toLocaleString("pt-BR")} créditos, acima dos ${Math.round(input.creditsTotal).toLocaleString("pt-BR")} contratados.`
    });
  }
  if (input.marginPctPerLead !== null && input.marginPctPerLead < input.minMarginPct) {
    alerts.push({
      id: "margin",
      severity: input.marginPctPerLead < 0 ? "critical" : "warning",
      title: input.marginPctPerLead < 0 ? "Margem negativa por empresa entregue" : "Margem abaixo do mínimo",
      detail: `Margem estimada de ${input.marginPctPerLead.toFixed(1)}% por empresa entregue (mínimo configurado: ${input.minMarginPct}%). Revise preços, cache ou o plano do fornecedor.`
    });
  }
  if (input.refundRate !== null && input.refundVolume >= 5 && input.refundRate > 0.1) {
    alerts.push({ id: "refunds", severity: "warning", title: "Reembolsos acima de 10%", detail: `${(input.refundRate * 100).toFixed(1)}% do valor pago foi devolvido por entrega parcial. A base pode estar menor que a contagem.` });
  }
  if (input.errorRate !== null && input.providerCalls >= 20 && input.errorRate > 0.1) {
    alerts.push({ id: "errors", severity: "warning", title: "Muitos erros do fornecedor", detail: `${(input.errorRate * 100).toFixed(1)}% das chamadas falharam no período.` });
  }
  if (input.cacheHitRate !== null && input.providerCalls >= 50 && input.cacheHitRate < 0.2) {
    alerts.push({ id: "cache", severity: "info", title: "Cache pouco aproveitado", detail: `Só ${(input.cacheHitRate * 100).toFixed(1)}% das consultas foram evitadas pelo cache. Avalie ampliar a validade, respeitando os termos do fornecedor.` });
  }
  if (input.stalledOrders > 0) {
    alerts.push({ id: "stalled", severity: "critical", title: "Pedidos pagos parados", detail: `${input.stalledOrders} pedido(s) pago(s) sem andamento há mais de 10 minutos. Verifique o cron de retomada.` });
  }
  if (input.failedOrders > 0) {
    alerts.push({ id: "failed", severity: "warning", title: "Pedidos que falharam", detail: `${input.failedOrders} pedido(s) falharam no período; os valores pagos devem ter sido devolvidos.` });
  }
  if (input.budgetLimit && input.budgetReserved !== null) {
    const pct = (input.budgetReserved / input.budgetLimit) * 100;
    if (pct >= 85) alerts.push({ id: "budget", severity: pct >= 100 ? "critical" : "warning", title: "Teto de reservas do ciclo quase esgotado", detail: `${Math.round(input.budgetReserved).toLocaleString("pt-BR")} de ${Math.round(input.budgetLimit).toLocaleString("pt-BR")} créditos reservados (${pct.toFixed(0)}%). Novos pedidos pagos podem falhar e ser reembolsados.` });
  }
  if (input.quotesUnconfirmed) {
    alerts.push({ id: "count-unconfirmed", severity: "info", title: "Custo da contagem ainda não validado", detail: "O custo real de uma contagem com limite de 1 registro não foi confirmado com créditos reais. Os orçamentos seguem marcados como não confirmados." });
  }
  const order = { critical: 0, warning: 1, info: 2 } as const;
  return alerts.sort((a, b) => order[a.severity] - order[b.severity]);
}
