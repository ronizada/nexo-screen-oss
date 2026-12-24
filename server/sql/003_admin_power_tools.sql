-- Nexo Screen · Suspensão de contas e configurações globais (aviso/manutenção)
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS suspended_reason VARCHAR(160) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS nexo_server_settings (
  key VARCHAR(64) PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
