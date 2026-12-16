-- Reverte sql/neon_acquisition_orders.sql (só tabelas novas da Fase B).
DROP TABLE IF EXISTS credit_reservations;
DROP TABLE IF EXISTS credit_budget_state;
DROP TABLE IF EXISTS acquisition_order_items;
DROP TABLE IF EXISTS acquisition_orders;
DROP TABLE IF EXISTS acquisition_quotes;
DROP TABLE IF EXISTS stripe_processed_events;
