import { sign, verify } from "hono/utils/jwt/jwt";

/** Session lifetime. The app signs in again (Apple or dev) when a token expires. */
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const ISSUER = "fitlog-api";

export type Session = { token: string; expiresAt: string };

/** `version`: the user's session_version; POST /me/sessions/revoke bumps it so older tokens fail. */
export async function issueSession(userId: string, secret: string, { version = 0, now = Date.now() } = {}): Promise<Session> {
  const iat = Math.floor(now / 1000);
  const exp = iat + SESSION_TTL_SECONDS;
  const token = await sign({ sub: userId, iss: ISSUER, iat, exp, sv: version }, secret, "HS256");
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Returns the user id and session version of a valid, unexpired token, or null. Tokens from before versions count as 0. */
export async function verifySession(token: string, secret: string): Promise<{ userId: string; version: number } | null> {
  try {
    const payload = await verify(token, secret, { alg: "HS256", iss: ISSUER });
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    const version = payload.sv === undefined ? 0 : payload.sv;
    return Number.isInteger(version) ? { userId: payload.sub, version: version as number } : null;
  } catch {
    return null;
  }
}
