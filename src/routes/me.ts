import { Hono } from "hono";
import { z } from "zod";
import { appleKeyConfig, openRefreshToken, revokeRefreshToken } from "../lib/apple-tokens";
import { requireAuth } from "../lib/auth";
import { notFound } from "../lib/errors";
import { deletePrefix, maybeSignedUrl, userKeyPrefix } from "../lib/storage";
import { deleteUserRows, getUserById, HANDLE_PATTERN, toUserJson, updateUserProfile } from "../lib/users";
import { parseJson } from "../lib/validation";
import type { AppEnv } from "../types";

const profileChanges = z
  .object({
    handle: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, "3-30 chars: a-z, 0-9, _ or .").optional(),
    // null or "" clears the display name.
    displayName: z
      .string()
      .trim()
      .max(80)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v)),
  })
  .refine((b) => b.handle !== undefined || b.displayName !== undefined, "Send handle and/or displayName");

/** "revoked", "failed", or why it was skipped. */
async function revokeApple(env: Env, userId: string): Promise<string> {
  const user = await getUserById(env.DB, userId);
  if (!user?.apple_refresh_token) return "no-token";
  const config = appleKeyConfig(env);
  if (!config) return "not-configured";
  const token = await openRefreshToken(user.apple_refresh_token, env);
  if (!token) return "unreadable"; // sealed under an older SESSION_SECRET
  return (await revokeRefreshToken(config, token)) ? "revoked" : "failed";
}

export const me = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/", async (c) => {
    const user = await getUserById(c.env.DB, c.get("userId"));
    if (!user) throw notFound("User not found");
    const avatarUrl = await maybeSignedUrl(c, user.avatar_key);
    return c.json(toUserJson(user, avatarUrl));
  })
  // Handle picker and name edit. 409 when another user has the handle.
  .patch("/", async (c) => {
    const userId = c.get("userId");
    const changes = await parseJson(c, profileChanges);
    await updateUserProfile(c.env.DB, userId, changes);
    const user = await getUserById(c.env.DB, userId);
    if (!user) throw notFound("User not found");
    return c.json(toUserJson(user, await maybeSignedUrl(c, user.avatar_key)));
  })
  // Account deletion (PRD §9): revoke Sign in with Apple, then every R2 object under users/<id>/, then every row.
  // Revocation is best effort: Apple being down must not block deleting the account.
  // Objects go first: if R2 fails, the account still exists and the app can retry.
  // Once the row is gone, existing session tokens stop working (auth checks the user exists).
  .delete("/", async (c) => {
    const userId = c.get("userId");
    const appleRevoked = await revokeApple(c.env, userId);
    const objects = await deletePrefix(c.env, userKeyPrefix(userId));
    await deleteUserRows(c.env.DB, userId);
    console.log(JSON.stringify({ msg: "account deleted", userId, objects, appleRevoked }));
    return c.body(null, 204);
  });
