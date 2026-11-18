-- Accounts: credentials (PBKDF2-HMAC-SHA256), recovery codes, OAuth identities. Users may exist before they
-- join any office, so sessions lose the mandatory office binding (nullable until phase 2 replaces
-- it with the active organization).

ALTER TABLE users ADD COLUMN email TEXT;
CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE users ADD COLUMN recovery_hashes TEXT NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN platform_admin INTEGER NOT NULL DEFAULT 0;

CREATE TABLE oauth_accounts (
  provider            TEXT NOT NULL, -- github | google
  provider_account_id TEXT NOT NULL,
  user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_account_id)
);
CREATE INDEX oauth_accounts_user ON oauth_accounts(user_id);

CREATE TABLE sessions_new (
  token_hash  BLOB PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  office_id   INTEGER REFERENCES offices(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
INSERT INTO sessions_new SELECT token_hash, user_id, office_id, created_at, expires_at FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;
CREATE INDEX sessions_expires ON sessions(expires_at);
