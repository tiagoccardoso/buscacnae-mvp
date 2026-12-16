-- Administração da plataforma, auditoria e registro de consumo de fornecedores.
-- Aplicar PRIMEIRO na branch de homologação do Neon; produção só com autorização expressa.
-- Todas as tabelas são novas: nenhuma tabela existente é alterada.

-- Administradores globais (master). Tabela própria, NÃO relacionada às roles do CRM nem a users.role.
-- Concessão apenas por script de operador (scripts/admin/platform-admin.mjs); não há endpoint web para conceder.
CREATE TABLE IF NOT EXISTS platform_admins (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  granted_by TEXT NOT NULL,            -- identificação do operador (ex.: usuário do SO), nunca segredo
  reason TEXT,
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_platform_admins_active ON platform_admins (user_id) WHERE revoked_at IS NULL;

-- Auditoria de ações administrativas (somente inserção pela aplicação).
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_user_id UUID,
  actor_label TEXT,
  action TEXT NOT NULL CHECK (length(action) <= 120),
  target_type TEXT CHECK (target_type IS NULL OR length(target_type) <= 60),
  target_id TEXT CHECK (target_id IS NULL OR length(target_id) <= 120),
  outcome TEXT NOT NULL DEFAULT 'ok' CHECK (outcome IN ('ok', 'denied', 'error')),
  details JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_time ON admin_audit_logs (occurred_at DESC);

-- Eventos de consumo de fornecedores. Sem chaves, tokens ou payloads cadastrais.
CREATE TABLE IF NOT EXISTS provider_usage_events (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  provider TEXT NOT NULL CHECK (length(provider) <= 40),
  operation TEXT NOT NULL CHECK (length(operation) <= 60),   -- ex.: search, detail, cache_hit_search, cache_hit_detail
  profile_id UUID,
  feature TEXT CHECK (feature IS NULL OR length(feature) <= 60),
  reason TEXT CHECK (reason IS NULL OR length(reason) <= 60),                 -- motivo da consulta externa
  search_id TEXT,
  order_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'cache_hit', 'aborted')),
  http_status INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit TEXT NOT NULL DEFAULT 'request',                       -- request | row
  duration_ms INTEGER,
  cost_estimated_cents INTEGER,                               -- preenchido só quando há regra de custo configurada
  cost_confirmed_cents INTEGER,
  from_cache BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_provider_usage_events_time ON provider_usage_events (provider, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_provider_usage_events_profile ON provider_usage_events (profile_id, occurred_at DESC);

-- Plano/contrato de cada fornecedor, cadastrado manualmente pelo administrador (a API do fornecedor não informa saldo).
CREATE TABLE IF NOT EXISTS provider_cost_configurations (
  provider TEXT PRIMARY KEY,
  plan_name TEXT,
  monthly_fee_cents INTEGER CHECK (monthly_fee_cents IS NULL OR monthly_fee_cents >= 0),
  credits_total INTEGER CHECK (credits_total IS NULL OR credits_total >= 0),
  credits_per_search_request NUMERIC(10,4),
  credits_per_detail_request NUMERIC(10,4),
  cycle_renewal_day SMALLINT CHECK (cycle_renewal_day IS NULL OR cycle_renewal_day BETWEEN 1 AND 31),
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);
