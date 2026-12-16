import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { QuoteOrderForm, type QuoteCategoryOption } from "@/components/acquisition/quote-order-form";
import { SectionHeader } from "@/components/ui/section-header";
import { LEAD_PRICING_TABLE } from "@/lib/lead-pricing";
import { getCurrentUser } from "@/lib/auth/server";
import { sql } from "@/lib/db";
import { isAcquisitionFlowEnabled } from "@/lib/acquisition/service";
import type { QuoteCounts } from "@/lib/acquisition/core";
import { createOrderAction } from "../actions";

type Props = { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function QuotePage({ params, searchParams }: Props) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in?message=Faça login para continuar.");
  if (!isAcquisitionFlowEnabled()) notFound();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const query = searchParams ? await searchParams : {};
  const error = typeof query.error === "string" ? query.error : "";

  const rows = (await sql`
    SELECT counts, filter_snapshot, expires_at, (expires_at > NOW()) AS valid FROM acquisition_quotes WHERE id = ${id} AND profile_id = ${user.id}
  `) as Array<{ counts: QuoteCounts; filter_snapshot: Record<string, unknown>; expires_at: string | Date; valid: boolean }>;
  const quote = rows[0];
  if (!quote) notFound();

  const filters = quote.filter_snapshot;
  const options: QuoteCategoryOption[] = LEAD_PRICING_TABLE.map((tier) => ({
    key: tier.key,
    label: tier.label,
    helper: tier.key === "basic" ? "Qualquer empresa do recorte, com dados cadastrais." : tier.key === "phone" ? "Somente empresas com telefone." : tier.key === "email" ? "Somente empresas com e-mail." : "Somente empresas com telefone e e-mail.",
    unitCents: tier.unitAmountCents,
    available: Math.max(0, Number(quote.counts[tier.key] ?? 0))
  }));
  const place = String(filters.cityName ?? "") ? `${filters.cityName}/${filters.stateCode}` : `${filters.stateCode} (estado inteiro)`;

  return (
    <section className="section" aria-labelledby="quote-title">
      <SectionHeader
        id="quote-title"
        eyebrow="Orçamento"
        title="Escolha a categoria e a quantidade da sua lista."
        copy={`CNAE ${String(filters.cnae ?? "")} · ${place}. O valor é conhecido antes de pagar e a lista só é montada depois da confirmação do pagamento.`}
      />
      {error ? <div className="notice danger" role="alert">{error}</div> : null}
      {!quote.valid ? (
        <div className="notice" role="status">
          Este orçamento expirou. <Link href="/dashboard/search">Refaça a busca</Link> para atualizar os volumes.
        </div>
      ) : (
        <div className="card stack">
          <QuoteOrderForm quoteId={id} options={options} action={createOrderAction} />
          <p className="footnote">Orçamento válido até {new Date(quote.expires_at).toLocaleString("pt-BR")}. Se houver menos empresas do que o contratado no momento da entrega, o valor proporcional é devolvido.</p>
        </div>
      )}
    </section>
  );
}
