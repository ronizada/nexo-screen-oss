-- Nexo Screen 0.5.0. Executado apenas quando DATABASE_URL está configurada.
-- IDs e tokens são gerados pela aplicação; nenhuma extensão PostgreSQL é necessária.
CREATE TABLE IF NOT EXISTS nexo_users (
  id UUID PRIMARY KEY,
  username VARCHAR(24) NOT NULL UNIQUE,
  email VARCHAR(254) NOT NULL UNIQUE,
  display_name VARCHAR(40) NOT NULL,
  password_hash TEXT NOT NULL,
  recovery_question VARCHAR(50) NOT NULL,
  recovery_answer_hash TEXT NOT NULL,
  recovery_code_hash CHAR(64) NOT NULL,
  bio VARCHAR(180) NOT NULL DEFAULT '',
  custom_status VARCHAR(60) NOT NULL DEFAULT '',
  accent_color VARCHAR(7) NOT NULL DEFAULT '#8093ff',
  profile_bg_primary VARCHAR(7) NOT NULL DEFAULT '',
  profile_bg_secondary VARCHAR(7) NOT NULL DEFAULT '',
  avatar_mime VARCHAR(20),
  avatar_data BYTEA,
  banner_mime VARCHAR(20),
  banner_data BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS custom_status VARCHAR(60) NOT NULL DEFAULT '';
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS banner_mime VARCHAR(20);
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS banner_data BYTEA;
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS profile_bg_primary VARCHAR(7) NOT NULL DEFAULT '';
ALTER TABLE nexo_users ADD COLUMN IF NOT EXISTS profile_bg_secondary VARCHAR(7) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS nexo_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES nexo_users(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS nexo_sessions_user_idx ON nexo_sessions(user_id);
CREATE INDEX IF NOT EXISTS nexo_sessions_expiry_idx ON nexo_sessions(expires_at);

CREATE TABLE IF NOT EXISTS nexo_spaces (
  id UUID PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  description VARCHAR(300) NOT NULL DEFAULT '',
  owner_id UUID NOT NULL REFERENCES nexo_users(id),
  avatar_mime VARCHAR(20),
  avatar_data BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE nexo_spaces ADD COLUMN IF NOT EXISTS avatar_mime VARCHAR(20);
ALTER TABLE nexo_spaces ADD COLUMN IF NOT EXISTS avatar_data BYTEA;

CREATE TABLE IF NOT EXISTS nexo_space_members (
  space_id UUID NOT NULL REFERENCES nexo_spaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES nexo_users(id) ON DELETE CASCADE,
  role VARCHAR(10) NOT NULL CHECK (role IN ('owner', 'moderator', 'member')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS nexo_space_members_user_idx ON nexo_space_members(user_id);

CREATE TABLE IF NOT EXISTS nexo_space_invites (
  id UUID PRIMARY KEY,
  space_id UUID NOT NULL REFERENCES nexo_spaces(id) ON DELETE CASCADE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  created_by UUID NOT NULL REFERENCES nexo_users(id),
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS nexo_space_direct_invites (
  id UUID PRIMARY KEY,
  space_id UUID NOT NULL REFERENCES nexo_spaces(id) ON DELETE CASCADE,
  inviter_id UUID NOT NULL REFERENCES nexo_users(id) ON DELETE CASCADE,
  invitee_id UUID NOT NULL REFERENCES nexo_users(id) ON DELETE CASCADE,
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS nexo_space_direct_invites_invitee_idx
  ON nexo_space_direct_invites(invitee_id, status, created_at DESC);
