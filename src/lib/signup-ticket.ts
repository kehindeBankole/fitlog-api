import { sign, verify } from "hono/utils/jwt/jwt";

/**
 * Proof that an email's sign-in code was right, for the second step of a new account
 * (POST /auth/email/verify without a handle → POST /auth/email/complete).
 *
 * An HS256 token with its own issuer, so it can't be used as a session and a session can't be used
 * as a ticket. Short-lived, and single use in effect: it only creates the account for an email that
 * has none, so once the account exists the same ticket is refused. A taken handle (409) leaves it
 * usable, so the user can try another handle without a new code.
 */
export const SIGNUP_TICKET_TTL_SECONDS = 15 * 60;
const ISSUER = "fitlog-signup";

export async function issueSignupTicket(email: string, secret: string, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const exp = iat + SIGNUP_TICKET_TTL_SECONDS;
  const ticket = await sign({ iss: ISSUER, sub: email, iat, exp }, secret, "HS256");
  return { ticket, expiresAt: new Date(exp * 1000).toISOString() };
}

/** The verified email, or null for a ticket that is forged, expired or not a signup ticket. */
export async function verifySignupTicket(ticket: string, secret: string): Promise<string | null> {
  try {
    const payload = await verify(ticket, secret, { alg: "HS256", iss: ISSUER });
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}
