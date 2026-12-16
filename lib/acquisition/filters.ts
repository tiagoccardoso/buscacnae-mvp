import type { AcquisitionFilters } from "@/lib/acquisition/core";

/** Campos do formulário de busca existente que a compra por cotação reaproveita. */
export type QuoteFormFields = {
  cnae: string;
  stateCode: string;
  cityName: string;
  citySelection: string;
  stateWide: boolean;
  companySizes: string[];
  simplesOnly: boolean;
  capitalSocialMin: number | null;
  capitalSocialMax: number | null;
  activityStartYear: number | null;
  activityStartYearExact: boolean;
};

/** Pedido mínimo (Stripe, BRL) e teto de quantidade por pedido: valem no servidor e na tela. */
export const MIN_CHARGE_CENTS = 50;
export const MAX_ORDER_QUANTITY = 20_000;
export const MAX_PENDING_ORDERS_PER_PROFILE = 5;

export type FiltersResult = { ok: true; filters: AcquisitionFilters } | { ok: false; error: string };

function digits(value: string) {
  return value.replace(/\D/g, "");
}

function firstLine(value: string) {
  return value.split(/\n+/).map((item) => item.trim()).filter(Boolean);
}

function parseSingleCity(citySelection: string, fallbackCity: string, stateCode: string): { cityName: string; invalid: boolean; multiple: boolean } {
  const raw = citySelection.trim();
  if (!raw) return { cityName: fallbackCity.trim(), invalid: false, multiple: false };
  try {
    const parsed = JSON.parse(raw) as Array<{ cityName?: string; stateCode?: string }>;
    const cities = (Array.isArray(parsed) ? parsed : []).filter((item) => item && typeof item.cityName === "string" && item.cityName.trim());
    if (cities.length > 1) return { cityName: "", invalid: false, multiple: true };
    const only = cities[0];
    if (!only) return { cityName: fallbackCity.trim(), invalid: false, multiple: false };
    if (only.stateCode && only.stateCode.toUpperCase() !== stateCode) return { cityName: "", invalid: true, multiple: false };
    return { cityName: String(only.cityName).trim(), invalid: false, multiple: false };
  } catch {
    return { cityName: fallbackCity.trim(), invalid: false, multiple: false };
  }
}

/**
 * Filtros da compra por cotação: UM CNAE, UM estado e (opcionalmente) UMA cidade por compra.
 * Contato por e-mail/telefone NÃO é filtro aqui: é a categoria escolhida na cotação.
 */
export function buildQuoteFilters(input: QuoteFormFields): FiltersResult {
  const cnaes = Array.from(new Set(firstLine(input.cnae).map(digits).filter(Boolean)));
  if (cnaes.length === 0) return { ok: false, error: "Selecione um CNAE." };
  if (cnaes.length > 1) return { ok: false, error: "Na compra por cotação, escolha um CNAE por vez." };
  if (!/^\d{7}$/.test(cnaes[0])) return { ok: false, error: "Informe um CNAE válido com 7 dígitos (ex.: 4781-4/00)." };

  const states = Array.from(new Set(firstLine(input.stateCode).map((item) => item.toUpperCase()).filter((item) => item.length === 2)));
  if (states.length === 0) return { ok: false, error: "Selecione um estado." };
  if (states.length > 1) return { ok: false, error: "Na compra por cotação, escolha um estado por vez." };
  const stateCode = states[0];

  let cityName = "";
  if (!input.stateWide) {
    const city = parseSingleCity(input.citySelection, input.cityName, stateCode);
    if (city.multiple) return { ok: false, error: "Na compra por cotação, escolha uma cidade por vez." };
    if (city.invalid) return { ok: false, error: "A cidade selecionada não pertence ao estado informado." };
    if (!city.cityName) return { ok: false, error: "Selecione uma cidade." };
    cityName = city.cityName;
  }

  const min = input.capitalSocialMin;
  const max = input.capitalSocialMax;
  const swap = min !== null && max !== null && min > max;
  const currentYear = new Date().getFullYear();
  const year = input.activityStartYear !== null && Number.isInteger(input.activityStartYear) && input.activityStartYear >= 1900 && input.activityStartYear <= currentYear
    ? input.activityStartYear
    : null;

  return {
    ok: true,
    filters: {
      cnae: cnaes[0],
      stateCode,
      cityName,
      companySizes: Array.from(new Set(input.companySizes.map((item) => item.trim()).filter(Boolean))).sort(),
      simplesOnly: input.simplesOnly,
      capitalSocialMin: swap ? max : min,
      capitalSocialMax: swap ? min : max,
      activityStartYear: year,
      activityStartYearExact: year !== null && input.activityStartYearExact
    }
  };
}

/** Colunas do CSV de entrega: contatos só nas categorias que os incluem. */
export function deliveryColumns(category: "basic" | "phone" | "email" | "complete"): Array<{ key: string; label: string }> {
  const base = [
    { key: "cnpj", label: "CNPJ" }, { key: "companyName", label: "Razão social" }, { key: "tradeName", label: "Nome fantasia" },
    { key: "registrationStatus", label: "Situação" }, { key: "openedAt", label: "Abertura" }, { key: "primaryCnaeCode", label: "CNAE" },
    { key: "primaryCnaeDescription", label: "Atividade" }, { key: "companySize", label: "Porte" }, { key: "stateCode", label: "UF" },
    { key: "cityName", label: "Cidade" }, { key: "neighborhood", label: "Bairro" }, { key: "cep", label: "CEP" },
    { key: "addressLine", label: "Logradouro" }, { key: "addressNumber", label: "Número" }
  ];
  if (category === "phone" || category === "complete") base.push({ key: "phone", label: "Telefone" });
  if (category === "email" || category === "complete") base.push({ key: "email", label: "E-mail" });
  return base;
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Neutraliza injeção de fórmulas em planilhas.
  // Prefixa só o que pode virar fórmula; telefones como "+55 41 9999-0000" ficam intactos.
  if (/^[=@\t\r]/.test(text) || (/^[+\-]/.test(text) && !/^[+\-][\d\s().-]*$/.test(text))) text = `'${text}`;
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildDeliveryCsv(category: "basic" | "phone" | "email" | "complete", rows: Array<{ cnpj: string; row_data: Record<string, unknown> | null }>): string {
  const columns = deliveryColumns(category);
  const lines = [columns.map((c) => csvCell(c.label)).join(";")];
  for (const row of rows) {
    const data = { ...(row.row_data ?? {}), cnpj: row.cnpj };
    lines.push(columns.map((c) => csvCell((data as Record<string, unknown>)[c.key])).join(";"));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}
