-- Reverte sql/neon_api_consumption.sql.
DROP TABLE IF EXISTS provider_usage_daily;
ALTER TABLE provider_usage_events DROP COLUMN IF EXISTS reason;
DROP TABLE IF EXISTS platform_settings;
DROP TABLE IF EXISTS provider_request_leases;
