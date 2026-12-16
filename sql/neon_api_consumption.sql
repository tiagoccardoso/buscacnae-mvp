-- Otimização do consumo da API de dados empresariais (fase A). Somente tabelas/colunas novas e idempotentes.
-- Aplicar PRIMEIRO na branch de homologação do Neon; produção só com autorização expressa.
-- Depende de sql/neon_platform_admin.sql (provider_usage_events).

-- Travas de deduplicação entre instâncias serverless (lease com expiração; nunca mantém transação aberta).
CREATE TABLE IF NOT EXISTS provider_request_leases (
  lease_key TEXT PRIMARY KEY CHECK (length(lease_key) <= 200),
  owner TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_provider_request_leases_expires ON provider_request_leases (expires_at);

-- Configurações administráveis (prazos de cache, limites). Valores validados pela aplicação.
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY CHECK (length(key) <= 80),
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

-- Motivo da consulta externa (ex.: pre_payment_search, company_page, detail_enrichment).
ALTER TABLE provider_usage_events ADD COLUMN IF NOT EXISTS reason TEXT CHECK (reason IS NULL OR length(reason) <= 60);

-- Agregação diária (os eventos brutos são compactados para limitar o crescimento do Neon).
CREATE TABLE IF NOT EXISTS provider_usage_daily (
  day DATE NOT NULL,
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  status TEXT NOT NULL,
  feature TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  from_cache BOOLEAN NOT NULL DEFAULT FALSE,
  events BIGINT NOT NULL DEFAULT 0,
  quantity BIGINT NOT NULL DEFAULT 0,
  duration_ms_total BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, provider, operation, status, feature, reason, from_cache)
);
