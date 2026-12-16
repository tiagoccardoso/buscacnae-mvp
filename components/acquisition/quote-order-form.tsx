"use client";

import { useMemo, useState } from "react";
import { useFormStatus } from "react-dom";
import { MAX_ORDER_QUANTITY, MIN_CHARGE_CENTS } from "@/lib/acquisition/filters";

export type QuoteCategoryOption = {
  key: "basic" | "phone" | "email" | "complete";
  label: string;
  helper: string;
  unitCents: number;
  available: number;
};

function PayButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="button button-lg full" disabled={disabled || pending} aria-busy={pending}>
      {pending ? "Abrindo pagamento..." : "Pagar e receber a lista"}
    </button>
  );
}

const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function QuoteOrderForm({ quoteId, options, action }: { quoteId: string; options: QuoteCategoryOption[]; action: (formData: FormData) => void | Promise<void> }) {
  const firstAvailable = options.find((option) => option.available > 0 && option.unitCents * option.available >= MIN_CHARGE_CENTS) ?? null;
  const [category, setCategory] = useState<string>(firstAvailable?.key ?? "");
  const selected = options.find((option) => option.key === category) ?? null;
  const defaultQuantity = (available: number) => String(Math.min(available, 100));
  const [quantityText, setQuantityText] = useState<string>(selected ? defaultQuantity(selected.available) : "");

  const quantity = Math.trunc(Number(quantityText));
  const valid = !!selected && Number.isInteger(quantity) && quantity >= 1 && quantity <= Math.min(selected.available, MAX_ORDER_QUANTITY) && selected.unitCents * quantity >= MIN_CHARGE_CENTS;
  const total = selected && Number.isInteger(quantity) ? selected.unitCents * quantity : 0;
  const minQuantity = selected ? Math.ceil(MIN_CHARGE_CENTS / selected.unitCents) : 1;
  const hint = useMemo(() => {
    if (!selected) return firstAvailable ? "Escolha uma categoria." : "Nenhuma categoria tem volume suficiente para o pedido mínimo. Ajuste a busca.";
    if (!Number.isInteger(quantity) || quantity < 1) return "Informe a quantidade.";
    if (quantity > MAX_ORDER_QUANTITY) return `Cada pedido pode ter até ${MAX_ORDER_QUANTITY.toLocaleString("pt-BR")} empresas.`;
    if (quantity > selected.available) return `Há ${selected.available.toLocaleString("pt-BR")} empresas disponíveis nesta categoria.`;
    if (total < MIN_CHARGE_CENTS) return `O pedido mínimo desta categoria é de ${minQuantity} empresas (${money(MIN_CHARGE_CENTS)}).`;
    return "";
  }, [selected, quantity, total, minQuantity]);

  return (
    <form action={action} className="stack" aria-label="Escolher categoria e quantidade">
      <input type="hidden" name="quoteId" value={quoteId} />
      <fieldset className="quote-options">
        <legend className="caption">Categoria da lista</legend>
        {options.map((option) => {
          const unavailable = option.available < 1 || option.unitCents * option.available < MIN_CHARGE_CENTS;
          const checked = category === option.key;
          return (
            <label key={option.key} className={`card quote-option${checked ? " is-selected" : ""}${unavailable ? " is-disabled" : ""}`}>
              <input
                type="radio"
                name="category"
                value={option.key}
                checked={checked}
                disabled={unavailable}
                onChange={() => { setCategory(option.key); setQuantityText(defaultQuantity(option.available)); }}
              />
              <span className="quote-option-body">
                <strong className="title-3">{option.label}</strong>
                <span className="footnote">{option.helper}</span>
                <span className="quote-option-numbers">
                  <span>{option.available.toLocaleString("pt-BR")} empresas</span>
                  <span>{money(option.unitCents)} por empresa</span>
                </span>
                {unavailable ? <span className="footnote">{option.available < 1 ? "Nenhuma empresa nesta categoria." : "Volume abaixo do pedido mínimo."}</span> : null}
              </span>
            </label>
          );
        })}
      </fieldset>

      <label className="field">
        Quantidade de empresas
        <input
          className="input"
          name="quantity"
          type="number"
          inputMode="numeric"
          min={minQuantity}
          max={selected ? Math.min(selected.available, MAX_ORDER_QUANTITY) : undefined}
          step={1}
          value={quantityText}
          onChange={(event) => setQuantityText(event.target.value)}
          aria-describedby="quote-hint"
          disabled={!selected}
          required
        />
      </label>

      <div className="quote-total" aria-live="polite">
        <span className="caption">Total</span>
        <strong className="title-2">{valid ? money(total) : "—"}</strong>
        <span id="quote-hint" className="footnote">{hint || "Você paga apenas pelas empresas entregues. Se entregarmos menos, devolvemos a diferença automaticamente."}</span>
      </div>

      <PayButton disabled={!valid} />
    </form>
  );
}
