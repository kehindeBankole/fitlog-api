import { Hono } from "hono";
import { containsBlockedWords, HANDLE_NOT_ALLOWED, isAllowedHandle, NAME_NOT_ALLOWED } from "../lib/content-filter";
import { z } from "zod";
import { AppleTokenError, nonceMatches, verifyAppleIdentityToken } from "../lib/apple";
import { appleKeyConfig, exchangeAuthorizationCode, sealRefreshToken } from "../lib/apple-tokens";
import { isDevelopment } from "../lib/auth";
import { checkCode, consumeCode, issueCode } from "../lib/email-codes";
import { emailSender } from "../lib/email-sender";
import { signInEmail } from "../lib/sign-in-email";
import { ApiError, badRequest, notFound, unauthorized } from "../lib/errors";
import { ipRateLimit } from "../lib/rate-limit";
import { sessionResponse } from "../lib/session-response";
import { issueSignupTicket, verifySignupTicket } from "../lib/signup-ticket";
import { createUser, getUserByAppleSub, getUserByEmail, getUserByHandle, HANDLE_PATTERN, setAppleRefreshToken, type UserRow } from "../lib/users";
import { parseJson, parseQuery } from "../lib/validation";
import type { AppEnv } from "../types";

const handleFormat = z.string().trim().toLowerCase().regex(HANDLE_PATTERN, "3-30 chars: a-z, 0-9, _ or .");
const handle = handleFormat.refine(isAllowedHandle, HANDLE_NOT_ALLOWED);
const displayName = z.string().trim().min(1).max(80).refine((v) => !containsBlockedWords(v), NAME_NOT_ALLOWED);

const appleBody = z.object({
  identityToken: z.string().min(1),
  // The raw nonce; Apple's token carries its SHA-256 (hex) in the `nonce` claim.
  nonce: z.string().min(16).max(128),
  // ASAuthorizationAppleIDCredential.authorizationCode (UTF-8). Exchanged for a refresh token so
  // DELETE /me can revoke the Apple sign-in. Optional; ignored until the Apple key is configured.
  authorizationCode: z.string().min(1).max(2048).optional(),
  // Apple only shares the user's name on the first sign-in, so the app forwards it.
  displayName: displayName.optional(),
  handle: handle.optional(),
});

/** Trimmed and lowercased before validation, so "Ada@Example.com " and "ada@example.com" are one account. */
const email = z.string().trim().toLowerCase().max(254).pipe(z.email("Enter a valid email address"));
const code = z.string().trim().regex(/^\d{6}$/, "6 digits");

const emailStartBody = z.object({ email });
const emailVerifyBody = z.object({
  email,
  code,
  // For a new account: with a handle, creates it in one step; without one, answers needsHandle and a
  // signupTicket for POST /email/complete. Ignored when the email already has an account.
  handle: handle.optional(),
  displayName: displayName.optional(),
});
const emailCompleteBody = z.object({
  signupTicket: z.string().min(1).max(2048),
  handle,
  displayName: displayName.optional(),
});
const handleQuery = z.object({ handle: handleFormat });

const devBody = z.object({
  handle,
  displayName: displayName.optional(),
});

/** Best effort: a failed exchange is logged and sign-in continues. The newest token replaces the old one. */
async function storeAppleRefreshToken(env: Env, user: UserRow, code: string, appleSub: string) {
  const config = appleKeyConfig(env);
  if (!config) return;
  const refreshToken = await exchangeAuthorizationCode(config, code, appleSub);
  if (refreshToken) await setAppleRefreshToken(env.DB, user.id, await sealRefreshToken(refreshToken, env));
}

export const auth = new Hono<AppEnv>()
  .use("/email/*", ipRateLimit("AUTH_IP_LIMITER"))
  .use("/handle-available", ipRateLimit("AUTH_IP_LIMITER"))
  // Step 1 of email sign-in or sign-up: email a 6-digit code. isNewUser tells the app to ask for a handle.
  .post("/email/start", async (c) => {
    const body = await parseJson(c, emailStartBody);
    const sender = emailSender(c.env);
    if (!sender) {
      console.error(JSON.stringify({ msg: "email sign-in requested but EMAIL/EMAIL_FROM are not configured" }));
      throw new ApiError(503, "Email sign-in isn't available right now.");
    }
    const issued = await issueCode(c.env.DB, c.env.SESSION_SECRET, body.email);
    if (!issued) throw new ApiError(429, "Too many codes for this email. Try again in an hour.");
    try {
      await sender.send({ to: body.email, ...signInEmail(issued) });
    } catch (err) {
      console.error(JSON.stringify({ msg: "sign-in email failed", error: String(err) }));
      throw new ApiError(502, "Couldn't send the email. Try again.");
    }
    const isNewUser = !(await getUserByEmail(c.env.DB, body.email));
    return c.json(sender.revealsCodes ? { isNewUser, devCode: issued } : { isNewUser });
  })
  // Step 2: the code proves the email. Signs in, or creates the account with the chosen handle.
  .post("/email/verify", async (c) => {
    const body = await parseJson(c, emailVerifyBody);
    const result = await checkCode(c.env.DB, c.env.SESSION_SECRET, body.email, body.code);
    if (result === "wrong") throw unauthorized("That code isn't right.");
    if (result === "expired") throw unauthorized("That code has expired. Ask for a new one.");
    if (result === "locked") throw unauthorized("Too many wrong codes. Ask for a new one.");

    const existing = await getUserByEmail(c.env.DB, body.email);
    if (existing) {
      await consumeCode(c.env.DB, body.email);
      return sessionResponse(c, existing, 200);
    }
    if (!body.handle) {
      // Code first: the code was right, so spend it and hand back a ticket for choosing the handle.
      await consumeCode(c.env.DB, body.email);
      const { ticket, expiresAt } = await issueSignupTicket(body.email, c.env.SESSION_SECRET);
      return c.json({ needsHandle: true, signupTicket: ticket, expiresAt });
    }
    const created = await createUser(c.env.DB, {
      appleSub: null,
      email: body.email,
      handle: body.handle,
      displayName: body.displayName,
    }); // 409 with details [{ path: "handle" }] if it was taken meanwhile; the code stays valid
    await consumeCode(c.env.DB, body.email);
    return sessionResponse(c, created, 201);
  })
  // Step 3 of the code-first sign-up: the ticket from /email/verify plus the chosen handle.
  .post("/email/complete", async (c) => {
    const body = await parseJson(c, emailCompleteBody);
    const verifiedEmail = await verifySignupTicket(body.signupTicket, c.env.SESSION_SECRET);
    if (!verifiedEmail) throw unauthorized("That sign-up has expired. Start again.");
    if (await getUserByEmail(c.env.DB, verifiedEmail)) {
      throw new ApiError(409, "This email already has an account. Sign in instead.", [{ path: "signupTicket", message: "Already used" }]);
    }
    const created = await createUser(c.env.DB, {
      appleSub: null,
      email: verifiedEmail,
      handle: body.handle,
      displayName: body.displayName,
    }); // 409 with details [{ path: "handle" }] if taken; the ticket stays valid for another try
    return sessionResponse(c, created, 201);
  })
  // For the sign-up form while the user types. Same rules as PATCH /me; 400 if the format is invalid.
  .get("/handle-available", async (c) => {
    const q = parseQuery(c, handleQuery);
    // A blocked word reads as "not available", with a reason the app can show.
    if (!isAllowedHandle(q.handle)) return c.json({ available: false, reason: "notAllowed" });
    return c.json({ available: !(await getUserByHandle(c.env.DB, q.handle)) });
  })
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
