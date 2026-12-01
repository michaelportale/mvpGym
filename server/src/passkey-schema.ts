export const PASSKEY_SCHEMA = `
CREATE TABLE passkeys (
  credential_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL CHECK(counter BETWEEN 0 AND 4294967295),
  transports TEXT NOT NULL CHECK(json_valid(transports) AND json_type(transports) = 'array'),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX user_passkeys ON passkeys(user_id);

CREATE TABLE passkey_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX passkey_challenge_expiry ON passkey_challenges(expires_at);

CREATE TABLE passkey_login_claims (
  challenge TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX passkey_login_claim_expiry ON passkey_login_claims(expires_at);
`
