import { Hono } from "hono";
import { z } from "zod";
import { AppleTokenError, nonceMatches, verifyAppleIdentityToken } from "../lib/apple";
import { appleKeyConfig, exchangeAuthorizationCode, sealRefreshToken } from "../lib/apple-tokens";
import { isDevelopment } from "../lib/auth";
import { ApiError, notFound, unauthorized } from "../lib/errors";
import { issueSession } from "../lib/session";
import { maybeSignedUrl } from "../lib/storage";
import { createUser, getUserByAppleSub, getUserByHandle, HANDLE_PATTERN, setAppleRefreshToken, toUserJson, type UserRow } from "../lib/users";
import { parseJson } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

const handle = z.string().trim().toLowerCase().regex(HANDLE_PATTERN, "3-30 chars: a-z, 0-9, _ or .");

const appleBody = z.object({
  identityToken: z.string().min(1),
  // The raw nonce; Apple's token carries its SHA-256 (hex) in the `nonce` claim.
  nonce: z.string().min(16).max(128),
  // ASAuthorizationAppleIDCredential.authorizationCode (UTF-8). Exchanged for a refresh token so
  // DELETE /me can revoke the Apple sign-in. Optional; ignored until the Apple key is configured.
  authorizationCode: z.string().min(1).max(2048).optional(),
  // Apple only shares the user's name on the first sign-in, so the app forwards it.
  displayName: z.string().trim().min(1).max(80).optional(),
  handle: handle.optional(),
});

const devBody = z.object({
  handle,
  displayName: z.string().trim().min(1).max(80).optional(),
});

/** Best effort: a failed exchange is logged and sign-in continues. The newest token replaces the old one. */
async function storeAppleRefreshToken(env: Env, user: UserRow, code: string, appleSub: string) {
  const config = appleKeyConfig(env);
  if (!config) return;
  const refreshToken = await exchangeAuthorizationCode(config, code, appleSub);
  if (refreshToken) await setAppleRefreshToken(env.DB, user.id, await sealRefreshToken(refreshToken, env));
}

async function sessionResponse(c: AppContext, user: UserRow, status: 200 | 201) {
  const session = await issueSession(user.id, c.env.SESSION_SECRET);
  const avatarUrl = await maybeSignedUrl(c, user.avatar_key);
  return c.json({ token: session.token, expiresAt: session.expiresAt, user: toUserJson(user, avatarUrl) }, status);
}

export const auth = new Hono<AppEnv>()
  .post("/apple", async (c) => {
    const body = await parseJson(c, appleBody);
    let identity;
    try {
      identity = await verifyAppleIdentityToken(body.identityToken, c.env.APPLE_BUNDLE_ID);
    } catch (err) {
      if (err instanceof AppleTokenError) throw unauthorized(err.message);
      console.error(JSON.stringify({ msg: "apple verification failed", error: String(err) }));
      throw new ApiError(502, "Could not verify Apple identity token");
    }
    if (!(await nonceMatches(body.nonce, identity.nonce))) throw unauthorized("Token nonce does not match");

    const existing = await getUserByAppleSub(c.env.DB, identity.sub);
    const user =
      existing ??
      (await createUser(c.env.DB, { appleSub: identity.sub, handle: body.handle, displayName: body.displayName }));
    if (body.authorizationCode) await storeAppleRefreshToken(c.env, user, body.authorizationCode, identity.sub);
    return sessionResponse(c, user, existing ? 200 : 201);
  })
  // DEV ONLY: sign in by handle, no Apple. Returns 404 outside ENVIRONMENT=development.
  .post("/dev", async (c) => {
    if (!isDevelopment(c.env)) throw notFound();
    const body = await parseJson(c, devBody);
    const existing = await getUserByHandle(c.env.DB, body.handle);
    if (existing) return sessionResponse(c, existing, 200);
    const created = await createUser(c.env.DB, {
      appleSub: null,
      handle: body.handle,
      displayName: body.displayName,
    });
    return sessionResponse(c, created, 201);
  });
