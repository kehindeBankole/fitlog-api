// Optional secrets: not in `secrets.required`, so `wrangler types` doesn't generate them.
// Without them the Worker skips Apple token exchange and revocation (see src/lib/apple-tokens.ts).
export {};

interface OptionalAppleSecrets {
  /** Apple Developer Team ID (10 characters). */
  APPLE_TEAM_ID?: string;
  /** Key ID of the Sign in with Apple .p8 key. */
  APPLE_KEY_ID?: string;
  /** Contents of the .p8 file (PEM, PKCS#8 P-256). */
  APPLE_PRIVATE_KEY?: string;
  /** Bearer secret for /admin/* (moderation unhide). Unset: /admin answers 404. */
  ADMIN_SECRET?: string;
  /** Where each new report is emailed (a secret, so the address stays out of the public repo). Unset: reports are stored, not emailed. */
  MODERATION_EMAIL?: string;
}

declare global {
  interface Env extends OptionalAppleSecrets {}
  namespace Cloudflare {
    interface Env extends OptionalAppleSecrets {}
  }
}
