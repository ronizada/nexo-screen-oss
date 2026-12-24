-- Nexo Screen · Admin, Analytics, Telemetria e Recuperação Assistida por Token
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS last_app_version VARCHAR(40) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS nexo_admin_recovery_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES nexo_users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  created_by VARCHAR(40) NOT NULL DEFAULT 'admin',
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS nexo_admin_recovery_user_idx
  ON nexo_admin_recovery_tokens(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS nexo_metrics_samples (
  bucket TIMESTAMPTZ PRIMARY KEY,
  rss_mb REAL NOT NULL DEFAULT 0,
  heap_mb REAL NOT NULL DEFAULT 0,
  cpu_pct REAL NOT NULL DEFAULT 0,
  event_loop_lag_ms REAL NOT NULL DEFAULT 0,
  db_latency_ms REAL NOT NULL DEFAULT 0,
  active_ws INTEGER NOT NULL DEFAULT 0,
  active_rooms INTEGER NOT NULL DEFAULT 0,
  active_lives INTEGER NOT NULL DEFAULT 0,
  online_users INTEGER NOT NULL DEFAULT 0,
  req_count INTEGER NOT NULL DEFAULT 0,
  err_4xx INTEGER NOT NULL DEFAULT 0,
  err_5xx INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS nexo_analytics_events (
  id UUID PRIMARY KEY,
  kind VARCHAR(40) NOT NULL,
  severity VARCHAR(12) NOT NULL DEFAULT 'info',
  actor VARCHAR(60) NOT NULL DEFAULT '',
  summary VARCHAR(220) NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS nexo_analytics_events_created_idx
  ON nexo_analytics_events(created_at DESC);
CREATE INDEX IF NOT EXISTS nexo_analytics_events_kind_idx
  ON nexo_analytics_events(kind, created_at DESC);
