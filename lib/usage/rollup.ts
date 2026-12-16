import { sql } from "@/lib/db";

/**
 * Compacta eventos de consumo antigos em agregados diários (provider_usage_daily) e remove os brutos.
 * Uma única instrução (DELETE ... RETURNING alimentando o INSERT) mantém a operação atômica: não perde nem conta em dobro.
 * Os eventos brutos ficam por 45 dias (cobrem qualquer ciclo mensal); os agregados ficam indefinidamente.
 */
export async function rollupProviderUsage(options: { rawRetentionDays?: number } = {}): Promise<{ rolledUpEvents: number }> {
  const days = Math.min(Math.max(Math.trunc(options.rawRetentionDays ?? 45), 7), 365);
  const rows = (await sql`
    WITH moved AS (
      DELETE FROM provider_usage_events
      WHERE occurred_at < NOW() - (${days} * INTERVAL '1 day')
      RETURNING occurred_at, provider, operation, status, COALESCE(feature, '') AS feature, COALESCE(reason, '') AS reason, from_cache, quantity, COALESCE(duration_ms, 0) AS duration_ms
    ), grouped AS (
      SELECT (occurred_at AT TIME ZONE 'America/Sao_Paulo')::date AS day, provider, operation, status, feature, reason, from_cache,
             count(*) AS events, sum(quantity) AS quantity, sum(duration_ms) AS duration_ms_total
      FROM moved GROUP BY 1, 2, 3, 4, 5, 6, 7
    ), upserted AS (
      INSERT INTO provider_usage_daily (day, provider, operation, status, feature, reason, from_cache, events, quantity, duration_ms_total)
      SELECT day, provider, operation, status, feature, reason, from_cache, events, quantity, duration_ms_total FROM grouped
      ON CONFLICT (day, provider, operation, status, feature, reason, from_cache) DO UPDATE SET
        events = provider_usage_daily.events + EXCLUDED.events,
        quantity = provider_usage_daily.quantity + EXCLUDED.quantity,
        duration_ms_total = provider_usage_daily.duration_ms_total + EXCLUDED.duration_ms_total
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM moved) AS n, (SELECT count(*) FROM upserted) AS groups_written
  `) as Array<{ n: unknown }>;
  return { rolledUpEvents: Number(rows[0]?.n ?? 0) };
}
