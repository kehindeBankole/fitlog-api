import { sign, verify } from "hono/utils/jwt/jwt";

/** Session lifetime. The app signs in again (Apple or dev) when a token expires. */
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const ISSUER = "fitlog-api";

export type Session = { token: string; expiresAt: string };

export async function issueSession(userId: string, secret: string, now = Date.now()): Promise<Session> {
  const iat = Math.floor(now / 1000);
  const exp = iat + SESSION_TTL_SECONDS;
  const token = await sign({ sub: userId, iss: ISSUER, iat, exp }, secret, "HS256");
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Returns the user id for a valid, unexpired session token, or null. */
export async function verifySession(token: string, secret: string): Promise<string | null> {
  try {
    const payload = await verify(token, secret, { alg: "HS256", iss: ISSUER });
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}
