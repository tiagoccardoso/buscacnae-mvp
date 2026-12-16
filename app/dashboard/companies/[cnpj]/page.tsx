import { getNumericSetting } from "@/lib/settings/platform-settings";
import { runWithUsageContext } from "@/lib/usage/context";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { EstablishmentDetails } from "@/components/establishment-details";
import { CompanyCrmPanel } from "@/components/crm/company-crm-panel";
import { fetchCasaDosDadosCompanyByCnpj, isCasaDosDadosError } from "@/lib/discovery/providers/casadosdados";
import { formatCnpj } from "@/lib/format";
import { createDbClient } from "@/lib/db-client";
import { getCurrentUser } from "@/lib/auth/server";
import { resolveCompanyProfile, type EstablishmentRow } from "@/lib/company-profile";
import { companyFromEstablishment } from "@/lib/company-model";
import { normalizeCnpj } from "@/lib/utils";

type CompanyPageProps = {
  params: Promise<{ cnpj: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CompanyPage({ params, searchParams }: CompanyPageProps) {
  const { cnpj } = await params;
  const query = searchParams ? await searchParams : {};
  const user = await getCurrentUser();
  const db = createDbClient();

  if (!user) {
    redirect("/sign-in");
  }

  // CNPJ sempre normalizado (aceita máscara na URL; numérico ou alfanumérico de 14 posições).
  let decodedCnpj = cnpj;
  try {
    decodedCnpj = decodeURIComponent(cnpj);
  } catch {
    notFound();
  }
  const normalizedCnpj = normalizeCnpj(decodedCnpj);
  if (normalizedCnpj.length !== 14) {
    notFound();
  }

  const { data } = await db
    .from("establishments")
    .select("*")
    .eq("cnpj", normalizedCnpj)
    .maybeSingle();

  if (!data) {
    notFound();
  }

  // Fonte única: Casa dos Dados. Nenhuma outra consulta externa acontece ao abrir a ficha.
  const profile = await resolveCompanyProfile(data as EstablishmentRow, (cnpj: string) => runWithUsageContext({ profileId: user.id, feature: "company_page", reason: "ficha_incompleta" }, () => fetchCasaDosDadosCompanyByCnpj(cnpj)), (error) => {
    console.warn("[company] consulta detalhada indisponível", {
      kind: isCasaDosDadosError(error) ? error.kind : "unknown",
      status: isCasaDosDadosError(error) ? error.status : null
    });
  }, { freshTtlMs: (await getNumericSetting("cache.company_ttl_days")) * 86_400_000 });
  const company = profile.company;
  // Modelo normalizado para o cabeçalho da ficha (situação, matriz/filial, localidade).
  const normalized = companyFromEstablishment(company as unknown as Record<string, unknown>);

  if (profile.updatePayload) {
    const { error } = await db.from("establishments").update(profile.updatePayload).eq("id", company.id);
    if (error) {
      console.error("Falha ao persistir dados detalhados do estabelecimento", { code: error.code ?? null });
    }
  }

  // Retorno contextual ao Mapa Empresarial (preserva a busca de origem).
  const fromMap = query.from === "mapa";
  const originSearch = typeof query.search === "string" && UUID_PATTERN.test(query.search) ? query.search : "";
  const backHref = fromMap
    ? originSearch
      ? `/dashboard/mapa?search=${originSearch}`
      : "/dashboard/mapa"
    : null;

  return (
    <section className="section" aria-labelledby="company-title">
      {backHref ? (
        <div>
          <Link href={backHref} className="button-ghost button-sm">
            ← Voltar ao mapa
          </Link>
        </div>
      ) : null}

      <div className="section-header">
        <span className="eyebrow">Ficha do estabelecimento</span>
        <h2 id="company-title" className="title-1">
          {company.company_name}
        </h2>
        <p className="footnote numeric">{formatCnpj(company.cnpj)}</p>
        <div className="inline-list" aria-label="Resumo cadastral">
          {normalized.status ? (
            <span className={`pill ${normalized.status.trim().toUpperCase() === "ATIVA" ? "success" : "warning"}`}>{normalized.status}</span>
          ) : null}
          {normalized.headquartersOrBranch ? (
            <span className="pill">{normalized.headquartersOrBranch === "matriz" ? "Matriz" : "Filial"}</span>
          ) : null}
          {normalized.address.city ? (
            <span className="pill">
              {normalized.address.city}
              {normalized.address.state ? `/${normalized.address.state}` : ""}
            </span>
          ) : null}
        </div>
        <p className="section-copy">
          Informações cadastrais empresariais, reunidas em uma leitura única.
        </p>
      </div>

      {profile.pendingRevalidation ? (
        <div className="notice info" role="status">
          Esta ficha foi registrada em uma versão anterior da plataforma e ainda não pôde ser atualizada agora.
          Contatos e dados tributários podem estar desatualizados; uma nova atualização será tentada na próxima abertura.
        </div>
      ) : null}

      <CompanyCrmPanel
        establishmentId={String(company.id)}
        returnTo={`/dashboard/companies/${normalizedCnpj}`}
        phone={typeof company.phone === "string" ? company.phone : null}
        companyName={String(company.trade_name || company.company_name || "")}
      />

      <EstablishmentDetails establishment={company as unknown as Record<string, unknown>} />
    </section>
  );
}
