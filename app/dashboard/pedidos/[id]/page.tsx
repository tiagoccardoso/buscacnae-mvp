import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import Link from "next/link";
import { OrderStatusRefresher } from "@/components/acquisition/order-status-refresher";
import { SectionHeader } from "@/components/ui/section-header";
import { ProgressBar } from "@/components/ui/progress-bar";
import { getCurrentUser } from "@/lib/auth/server";
import { sql } from "@/lib/db";
import { LEAD_PRICING_TABLE } from "@/lib/lead-pricing";
import { processPaidOrder } from "@/lib/acquisition/service";
import { cancelPendingOrderAction } from "../../cotacao/actions";

export const maxDuration = 300;

type Props = { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

type OrderView = {
  id: string; category: string; status: string; contracted_quantity: number; delivered_count: number; amount_cents: number;
  refunded_cents: number; refund_pending_cents: number; stale: boolean; created_at: string | Date;
};

const STATUS_COPY: Record<string, { title: string; text: string }> = {
  pending_payment: { title: "Aguardando pagamento", text: "Assim que o pagamento for confirmado, montamos a sua lista." },
  paid: { title: "Pagamento confirmado", text: "Estamos iniciando a montagem da sua lista." },
  processing: { title: "Montando a lista", text: "Você pode sair desta tela: avisamos aqui quando terminar." },
  completed: { title: "Lista pronta", text: "Todas as empresas contratadas foram entregues." },
  partially_fulfilled: { title: "Lista entregue parcialmente", text: "Havia menos empresas disponíveis do que o contratado. O valor proporcional foi devolvido." },
  refunded: { title: "Pedido reembolsado", text: "Não foi possível entregar empresas neste pedido e o valor foi devolvido." },
  failed: { title: "Pedido não concluído", text: "Não foi possível concluir este pedido." }
};

export default async function OrderPage({ params, searchParams }: Props) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in?message=Faça login para continuar.");
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const query = searchParams ? await searchParams : {};

  const rows = (await sql`
    SELECT id, category, status, contracted_quantity, delivered_count, amount_cents, refunded_cents, refund_pending_cents, created_at,
           (updated_at < NOW() - INTERVAL '30 seconds') AS stale
    FROM acquisition_orders WHERE id = ${id} AND profile_id = ${user.id}
  `) as OrderView[];
  const order = rows[0];
  if (!order) notFound();

  const working = order.status === "paid" || order.status === "processing";
  // Retoma o lote se estiver parado (a trava por pedido impede execução dupla; o cron cobre quem não abre a tela).
  if (working && order.stale) after(() => processPaidOrder(order.id, { maxPagesPerStep: 2 }).then(() => undefined).catch((error) => console.error("[pedido] retomada pela tela falhou", error instanceof Error ? error.message : "erro")));

  const copy = STATUS_COPY[order.status] ?? STATUS_COPY.failed;
  const tier = LEAD_PRICING_TABLE.find((entry) => entry.key === order.category);
  const percent = order.contracted_quantity > 0 ? (order.delivered_count / order.contracted_quantity) * 100 : 0;
  const canDownload = order.delivered_count > 0 && ["completed", "partially_fulfilled", "refunded", "processing"].includes(order.status);
  const refunded = Number(order.refunded_cents);
  const justPaid = query.pago === "1" && order.status === "pending_payment";

  return (
    <section className="section" aria-labelledby="order-title">
      <OrderStatusRefresher active={working || justPaid} />
      <SectionHeader id="order-title" eyebrow="Pedido" title={copy.title} copy={copy.text} />

      <div className="card stack">
        <dl className="order-summary">
          <div><dt className="caption">Categoria</dt><dd>{tier?.label ?? order.category}</dd></div>
          <div><dt className="caption">Contratadas</dt><dd>{order.contracted_quantity.toLocaleString("pt-BR")} empresas</dd></div>
          <div><dt className="caption">Entregues</dt><dd>{order.delivered_count.toLocaleString("pt-BR")} empresas</dd></div>
          <div><dt className="caption">{order.status === "pending_payment" ? "Valor do pedido" : "Valor pago"}</dt><dd>{money(order.amount_cents)}</dd></div>
          {refunded > 0 || order.refund_pending_cents > 0 ? (
            <div><dt className="caption">Valor devolvido</dt><dd>{money(refunded + Number(order.refund_pending_cents))}{order.refund_pending_cents > 0 ? " (em processamento)" : ""}</dd></div>
          ) : null}
        </dl>

        {working || order.status === "completed" || order.status === "partially_fulfilled" ? (
          <ProgressBar value={percent} label="Progresso da entrega" />
        ) : null}

        {justPaid ? <div className="notice" role="status">Pagamento enviado. Aguardando a confirmação do banco; esta tela atualiza sozinha.</div> : null}

        <div className="actions">
          {canDownload ? (
            <a className="button" href={`/dashboard/pedidos/${order.id}/download`}>Baixar lista (CSV)</a>
          ) : null}
          {order.status === "pending_payment" && !justPaid ? (
            <form action={cancelPendingOrderAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <button type="submit" className="button-secondary">Cancelar pedido</button>
            </form>
          ) : null}
          <Link className="button-ghost" href="/dashboard/search">Nova busca</Link>
        </div>
      </div>
    </section>
  );
}
