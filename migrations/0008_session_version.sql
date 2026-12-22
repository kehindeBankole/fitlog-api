-- "Sign out everywhere" (POST /me/sessions/revoke): sessions carry the version they were issued at
-- (JWT claim `sv`); bumping it makes every older token fail. Tokens without `sv` count as version 0,
-- so existing sessions stay valid after this migration.
ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0;
