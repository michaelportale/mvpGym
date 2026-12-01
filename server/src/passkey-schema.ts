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
  purpose TEXT NOT NULL CHECK(purpose IN ('register', 'authenticate')),
  challenge TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT REFERENCES sessions(token_hash) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  CHECK ((purpose = 'register' AND user_id IS NOT NULL AND session_hash IS NOT NULL)
    OR (purpose = 'authenticate' AND user_id IS NULL AND session_hash IS NULL))
) STRICT;
CREATE UNIQUE INDEX session_passkey_challenge ON passkey_challenges(session_hash)
  WHERE session_hash IS NOT NULL;
CREATE INDEX passkey_challenge_expiry ON passkey_challenges(expires_at);
`
