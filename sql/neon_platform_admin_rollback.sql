-- Reverte sql/neon_platform_admin.sql (remove somente as tabelas criadas por ele).
DROP TABLE IF EXISTS provider_cost_configurations;
DROP TABLE IF EXISTS provider_usage_events;
DROP TABLE IF EXISTS admin_audit_logs;
DROP TABLE IF EXISTS platform_admins;
