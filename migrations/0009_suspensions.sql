-- Moderator suspensions (POST /admin/suspend): a suspended account is hidden, can't sign in, and its
-- sessions are revoked. Separate from hidden_at, which reports set and which doesn't block sign-in.
ALTER TABLE users ADD COLUMN suspended_at TEXT;
