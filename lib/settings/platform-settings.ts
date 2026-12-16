import { sql } from "@/lib/db";
import { hasQueryExecutorForTests } from "@/lib/db";

/**
 * Configurações administráveis com validação e padrão seguro. O padrão de cada chave preserva o comportamento
 * anterior (ou o valor sugerido), de modo que a ausência da tabela/linha nunca altera o funcionamento.
 */
export type SettingKey =
  | "cache.search_ttl_hours"
  | "cache.count_ttl_hours"
  | "cache.company_ttl_days"
  | "limits.quotes_per_hour"
  | "limits.quotes_per_day"
  | "budget.cycle_credit_limit"
  | "alerts.min_margin_percent";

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
  "cache.company_ttl_days": { min: 1, max: 365, integer: true, label: "Validade das fichas empresariais (dias)", fallback: () => 30 },
  "limits.quotes_per_hour": { min: 1, max: 120, integer: true, label: "Orçamentos novos por cliente por hora", fallback: () => 30 },
  "limits.quotes_per_day": { min: 1, max: 1000, integer: true, label: "Orçamentos novos por cliente por dia", fallback: () => 150 },
  "budget.cycle_credit_limit": {
    min: 0, max: 1_000_000_000, integer: true, label: "Teto de créditos reservados por ciclo (0 = usar os créditos do plano cadastrado)",
    fallback: () => {
      const env = Number(process.env.ACQUISITION_CREDIT_LIMIT);
      return Number.isFinite(env) && env > 0 ? Math.trunc(env) : 0;
    }
  },
  "alerts.min_margin_percent": { min: -100, max: 100, integer: false, label: "Margem mínima por empresa entregue (%) antes de alertar", fallback: () => 0 }
};

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFS, key);
}

/** Aceita "1.000" (milhar pt-BR), "1.000,5" e "2,5"; "2.5" continua sendo decimal. */
export function parseLocalizedNumber(raw: string): number {
  const text = raw.trim().replace(/\s/g, "");
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) return Number(text.replace(/\./g, "").replace(",", "."));
  return Number(text.replace(",", "."));
}

export function validateSettingValue(key: SettingKey, value: unknown): number {
  const def = SETTING_DEFS[key];
  const n = typeof value === "number" ? value : parseLocalizedNumber(String(value ?? ""));
  if (!Number.isFinite(n) || n < def.min || n > def.max || (def.integer && !Number.isInteger(n))) {
    throw new Error(`Valor inválido para ${def.label}: informe entre ${def.min} e ${def.max}.`);
  }
  return n;
}

const MEMO_MS = 60_000;
let memo: { at: number; values: Map<string, unknown> } | null = null;
let lastGood: Map<string, unknown> | null = null;

/** Descarta o cache de 60 s desta instância (as demais aplicam o novo valor em até 60 s). */
export function invalidateSettingsMemo() {
  memo = null;
}
export const resetSettingsMemoForTests = invalidateSettingsMemo;

/** Configurações dependem do banco, não da chave de telemetria: só ficam desligadas no runner de testes sem executor. */
function settingsDbEnabled() {
  return !(process.env.NODE_TEST_CONTEXT && !hasQueryExecutorForTests());
}

async function loadAll(): Promise<Map<string, unknown>> {
  if (memo && Date.now() - memo.at < MEMO_MS) return memo.values;
  const values = new Map<string, unknown>();
  if (settingsDbEnabled()) {
    try {
      const rows = (await sql`SELECT key, value FROM platform_settings`) as Array<{ key: string; value: unknown }>;
      for (const row of rows) values.set(row.key, row.value);
      lastGood = values;
    } catch {
      // Falha de leitura: mantém o último valor bom (não derruba um teto configurado) e NÃO guarda a falha no cache.
      return lastGood ?? values;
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
