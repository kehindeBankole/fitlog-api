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
}

/** Email sign-in delivery. Unset until the sending domain is onboarded (docs/DEPLOY.md, "Email sign-in"). */
interface OptionalEmailConfig {
  /** Cloudflare Email Service `send_email` binding. */
  EMAIL?: SendEmail;
  /** Sender, e.g. "Fitlog <login@example.com>", on the onboarded domain. */
  EMAIL_FROM?: string;
}

declare global {
  interface Env extends OptionalAppleSecrets, OptionalEmailConfig {}
  namespace Cloudflare {
    interface Env extends OptionalAppleSecrets, OptionalEmailConfig {}
  }
}
