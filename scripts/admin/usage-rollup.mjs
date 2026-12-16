#!/usr/bin/env node
/** Compacta eventos de consumo com mais de 45 dias (ver lib/usage/rollup.ts). Usa DATABASE_URL; nenhum segredo é impresso. */
import { neon } from "@neondatabase/serverless";
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL não definida.");
  process.exit(1);
}
const sql = neon(process.env.DATABASE_URL);
const days = Math.min(Math.max(Number.parseInt(process.argv[2] ?? "45", 10) || 45, 7), 365);
const rows = await sql`
  WITH moved AS (
    DELETE FROM provider_usage_events WHERE occurred_at < NOW() - (${days} * INTERVAL '1 day')
    RETURNING occurred_at, provider, operation, status, COALESCE(feature, '') AS feature, COALESCE(reason, '') AS reason, from_cache, quantity, COALESCE(duration_ms, 0) AS duration_ms
  ), grouped AS (
    SELECT (occurred_at AT TIME ZONE 'America/Sao_Paulo')::date AS day, provider, operation, status, feature, reason, from_cache,
           count(*) AS events, sum(quantity) AS quantity, sum(duration_ms) AS duration_ms_total
    FROM moved GROUP BY 1, 2, 3, 4, 5, 6, 7
  ), upserted AS (
    INSERT INTO provider_usage_daily (day, provider, operation, status, feature, reason, from_cache, events, quantity, duration_ms_total)
    SELECT day, provider, operation, status, feature, reason, from_cache, events, quantity, duration_ms_total FROM grouped
    ON CONFLICT (day, provider, operation, status, feature, reason, from_cache) DO UPDATE SET
      events = provider_usage_daily.events + EXCLUDED.events, quantity = provider_usage_daily.quantity + EXCLUDED.quantity,
      duration_ms_total = provider_usage_daily.duration_ms_total + EXCLUDED.duration_ms_total
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM moved) AS n, (SELECT count(*) FROM upserted) AS groups_written`;
console.log(`Eventos compactados: ${rows[0].n}`);
