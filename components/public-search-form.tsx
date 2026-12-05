"use client";

import { useActionState } from "react";
import { startPublicSearchAction } from "@/app/home-actions";
import { SearchFilterBuilder } from "@/components/search-filter-builder";
import { SearchSubmitButton } from "@/components/search-submit-button";
import type { ComponentProps } from "react";

type Props = ComponentProps<typeof SearchFilterBuilder>;

export function PublicSearchForm(props: Props) {
  const [state, formAction, isPending] = useActionState(startPublicSearchAction, { error: "" });

  return (
    <form
      action={formAction}
      className="search-form"
      data-analytics-event="search_started"
      data-analytics-label="Home search form"
      aria-label="Pesquisa de empresas por CNAE e região"
    >
      <SearchFilterBuilder {...props} />

      <div className="search-submit">
        {!isPending && state.error ? <div className="notice danger" role="alert">{state.error}</div> : null}
        <SearchSubmitButton idleLabel="Ver volume e valor da lista" pendingLabel="Pesquisando e calculando o valor..." />
        <p className="footnote">
          Você pesquisa primeiro. O e-mail só é pedido antes do checkout, junto com o envio do acesso para acompanhar a compra depois.
        </p>
      </div>
    </form>
  );
}
