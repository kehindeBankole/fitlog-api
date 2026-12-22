-- Email sign-in: a unique, normalised (trimmed, lowercased) email per user. NULL for Apple and dev users.
ALTER TABLE users ADD COLUMN email TEXT;
CREATE UNIQUE INDEX idx_users_email ON users(email) WHERE email IS NOT NULL;

-- The one live sign-in code per email. Only an HMAC of the code is stored.
-- attempts counts verify tries for this code (max 5). sends/window_start cap new codes per email per hour.
CREATE TABLE email_codes (
  email        TEXT PRIMARY KEY,
  code_hash    TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  sends        INTEGER NOT NULL,
  window_start TEXT NOT NULL
);
