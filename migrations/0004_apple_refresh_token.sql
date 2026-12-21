-- Apple refresh token per user, so DELETE /me can revoke Sign in with Apple (App Store guideline 5.1.1(v)).
-- Encrypted at rest (AES-GCM, key derived from SESSION_SECRET): "v1.<iv b64url>.<ciphertext b64url>".
-- NULL for dev users, for users who signed in before this existed, and while the Apple key is not configured.
ALTER TABLE users ADD COLUMN apple_refresh_token TEXT;
