-- Sign in with Apple. An identity links Apple's stable user id (`sub`, the
-- same for this app on every device) to one of our users. Our user id is our
-- own UUID, never Apple's, so it can serve as the App Store appAccountToken.
-- The refresh token is kept (AES-GCM, see appleSignIn.ts) only to revoke the
-- sign-in when the account is deleted. No email or name is stored.
CREATE TABLE IF NOT EXISTS auth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL CHECK (provider IN ('apple')),
  subject TEXT NOT NULL,
  refresh_token_enc TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_identities_provider_subject ON auth_identities (provider, subject);
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_identities_user_provider ON auth_identities (user_id, provider);

-- host_sessions.subject only allowed 'operator'. SQLite can't change a CHECK,
-- so the table is rebuilt with the same columns (nothing references it). The
-- worker from before this migration keeps working on the new table.
CREATE TABLE host_sessions_rebuilt (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  subject TEXT NOT NULL CHECK (subject IN ('operator', 'apple')),
  credential_tag TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  user_id TEXT REFERENCES users(id)
);
INSERT INTO host_sessions_rebuilt (id, token_hash, subject, credential_tag, created_at, expires_at, user_id)
  SELECT id, token_hash, subject, credential_tag, created_at, expires_at, user_id FROM host_sessions;
DROP TABLE host_sessions;
ALTER TABLE host_sessions_rebuilt RENAME TO host_sessions;
CREATE UNIQUE INDEX IF NOT EXISTS idx_host_sessions_token_hash ON host_sessions (token_hash);
CREATE INDEX IF NOT EXISTS idx_host_sessions_expires_at ON host_sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_host_sessions_user_id ON host_sessions (user_id);
