import { sql } from "@/lib/db";
import { isAuxiliaryDbEnabled } from "@/lib/usage/env";

/**
 * Configurações administráveis com validação e padrão seguro. O padrão de cada chave preserva o comportamento
 * anterior (ou o valor sugerido), de modo que a ausência da tabela/linha nunca altera o funcionamento.
 */
export type SettingKey = "cache.search_ttl_hours" | "cache.count_ttl_hours" | "cache.company_ttl_days";

type SettingDef = { min: number; max: number; integer: boolean; fallback: () => number; label: string };

export const SETTING_DEFS: Record<SettingKey, SettingDef> = {
  "cache.search_ttl_hours": {
    min: 1, max: 24 * 30, integer: true, label: "Validade do cache de pesquisas (horas)",
    fallback: () => {
      const env = Number(process.env.DISCOVERY_CACHE_TTL_HOURS || "24");
      return Number.isFinite(env) && env > 0 ? env : 24;
    }
  },
  "cache.count_ttl_hours": { min: 1, max: 24 * 30, integer: true, label: "Validade do cache de contagens (horas)", fallback: () => 24 },
  "cache.company_ttl_days": { min: 1, max: 365, integer: true, label: "Validade das fichas empresariais (dias)", fallback: () => 30 }
};

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFS, key);
}

export function validateSettingValue(key: SettingKey, value: unknown): number {
  const def = SETTING_DEFS[key];
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim().replace(",", "."));
  if (!Number.isFinite(n) || n < def.min || n > def.max || (def.integer && !Number.isInteger(n))) {
    throw new Error(`Valor inválido para ${def.label}: informe entre ${def.min} e ${def.max}.`);
  }
  return n;
}

const MEMO_MS = 60_000;
let memo: { at: number; values: Map<string, unknown> } | null = null;

export function resetSettingsMemoForTests() {
  memo = null;
}

async function loadAll(): Promise<Map<string, unknown>> {
  if (memo && Date.now() - memo.at < MEMO_MS) return memo.values;
  const values = new Map<string, unknown>();
  if (isAuxiliaryDbEnabled()) {
    try {
      const rows = (await sql`SELECT key, value FROM platform_settings`) as Array<{ key: string; value: unknown }>;
      for (const row of rows) values.set(row.key, row.value);
    } catch {
      // tabela ausente/indisponível: usa os padrões
    }
  }
  memo = { at: Date.now(), values };
  return values;
}

/** Valor efetivo (do banco, se válido; senão o padrão). Nunca lança erro. */
export async function getNumericSetting(key: SettingKey): Promise<number> {
  const values = await loadAll();
  try {
    if (values.has(key)) return validateSettingValue(key, values.get(key));
  } catch {
    // valor inválido gravado por fora: ignora
  }
  return SETTING_DEFS[key].fallback();
}

export async function listEffectiveSettings() {
  const values = await loadAll();
  return (Object.keys(SETTING_DEFS) as SettingKey[]).map((key) => {
    let value = SETTING_DEFS[key].fallback();
    let custom = false;
    try {
      if (values.has(key)) {
        value = validateSettingValue(key, values.get(key));
        custom = true;
      }
    } catch {
      // mantém o padrão
    }
    return { key, label: SETTING_DEFS[key].label, value, custom, min: SETTING_DEFS[key].min, max: SETTING_DEFS[key].max };
  });
}
