-- BuscaCNAE - Fase B: compra com cotação, pagamento confirmado e aquisição só depois.
-- NÃO aplicar em produção sem aprovação. Aplicado apenas na branch de homologação.
-- Aditivo: nenhuma tabela existente é alterada; o fluxo atual segue como padrão (feature flag desligada).

CREATE TABLE IF NOT EXISTS stripe_processed_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Cotação: contagem exata por categoria (filtros cumulativos) para um conjunto de filtros.
CREATE TABLE IF NOT EXISTS acquisition_quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filter_snapshot JSONB NOT NULL,
  filter_hash TEXT NOT NULL,
  counts JSONB NOT NULL, -- {"basic":n,"phone":n,"email":n,"complete":n}
  counts_confirmed BOOLEAN NOT NULL DEFAULT FALSE, -- falso enquanto o custo real da contagem não foi validado
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS acquisition_quotes_profile_idx ON acquisition_quotes (profile_id, created_at DESC);

-- Pedido: uma categoria e uma quantidade contratada.
CREATE TABLE IF NOT EXISTS acquisition_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quote_id UUID REFERENCES acquisition_quotes(id) ON DELETE SET NULL,
  filter_snapshot JSONB NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('basic','phone','email','complete')),
  contracted_quantity INTEGER NOT NULL CHECK (contracted_quantity > 0),
  unit_amount_cents INTEGER NOT NULL CHECK (unit_amount_cents > 0),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'brl',
  status TEXT NOT NULL DEFAULT 'quoted' CHECK (status IN
    ('quoted','pending_payment','paid','processing','partially_fulfilled','completed','failed','refunded')),
  stripe_checkout_session_id TEXT UNIQUE,
  stripe_payment_intent_id TEXT,
  delivered_count INTEGER NOT NULL DEFAULT 0 CHECK (delivered_count >= 0),
  refunded_cents INTEGER NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  refund_pending_cents INTEGER NOT NULL DEFAULT 0 CHECK (refund_pending_cents >= 0), -- intenção registrada antes de chamar o Stripe
  next_page INTEGER NOT NULL DEFAULT 1, -- obsoleta (substituída por next_offset); mantida por compatibilidade
  next_offset INTEGER NOT NULL DEFAULT 0, -- registros já percorridos no fornecedor (cursor da aquisição)
  CHECK (refunded_cents + refund_pending_cents <= amount_cents),
  last_error TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS acquisition_orders_profile_idx ON acquisition_orders (profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS acquisition_orders_pending_idx ON acquisition_orders (status) WHERE status IN ('paid','processing');

-- Empresas adquiridas por pedido (deduplicadas por CNPJ; base do retomar e da entrega).
CREATE TABLE IF NOT EXISTS acquisition_order_items (
  order_id UUID NOT NULL REFERENCES acquisition_orders(id) ON DELETE CASCADE,
  cnpj TEXT NOT NULL,
  row_data JSONB, -- dados da linha da pesquisa (entrega/CSV); sem payload bruto do fornecedor
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (order_id, cnpj)
);

-- Reserva atômica de créditos do fornecedor (evita estourar o orçamento com pedidos simultâneos).
-- Contador atômico por ciclo (mês): uma única linha por ciclo; UPDATE condicional evita estourar o teto.
CREATE TABLE IF NOT EXISTS credit_budget_state (
  cycle_key TEXT PRIMARY KEY,
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0)
);

CREATE TABLE IF NOT EXISTS credit_reservations (
  order_id UUID PRIMARY KEY REFERENCES acquisition_orders(id) ON DELETE CASCADE,
  cycle_key TEXT NOT NULL,
  credits_reserved INTEGER NOT NULL CHECK (credits_reserved > 0),
  credits_used INTEGER NOT NULL DEFAULT 0 CHECK (credits_used >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ
);
