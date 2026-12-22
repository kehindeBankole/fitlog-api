import { Hono } from "hono";
import { containsBlockedWords, HANDLE_NOT_ALLOWED, isAllowedHandle, NAME_NOT_ALLOWED } from "../lib/content-filter";
import { rateLimit } from "../lib/rate-limit";
import { z } from "zod";
import { appleKeyConfig, openRefreshToken, revokeRefreshToken } from "../lib/apple-tokens";
import { requireAuth } from "../lib/auth";
import { sessionResponse } from "../lib/session-response";
import { decodeCursor, paginate } from "../lib/cursor";
import { badRequest, notFound } from "../lib/errors";
import type { OutfitRow } from "../lib/outfits";
import { ownedRowVisibleSql } from "../lib/moderation";
import { feedEntries } from "../lib/social";
import { objectKey } from "../lib/params";
import { deleteObjects, deletePrefix, isAvatarKey, maybeSignedUrl, userKeyPrefix } from "../lib/storage";
import { deleteUserRows, getUserById, HANDLE_PATTERN, toMeJson, toUserJson, updateUserProfile, type UserRow } from "../lib/users";
import { parseJson, parseQuery } from "../lib/validation";
import type { AppEnv } from "../types";

const profileChanges = z
  .object({
    handle: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, "3-30 chars: a-z, 0-9, _ or .").refine(isAllowedHandle, HANDLE_NOT_ALLOWED).optional(),
    // null or "" clears the display name.
    displayName: z
      .string()
      .trim()
      .max(80)
      .refine((v) => !containsBlockedWords(v), NAME_NOT_ALLOWED)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v)),
    // A key from POST /uploads/avatar, already uploaded; null removes the photo.
    avatarKey: objectKey.nullable().optional(),
  })
  .refine(
    (b) => b.handle !== undefined || b.displayName !== undefined || b.avatarKey !== undefined,
    "Send handle, displayName and/or avatarKey",
  );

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

const savesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
});

export const me = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/", async (c) => {
    const user = await getUserById(c.env.DB, c.get("userId"));
    if (!user) throw notFound("User not found");
    const avatarUrl = await maybeSignedUrl(c, user.avatar_key);
    return c.json(toMeJson(user, avatarUrl));
  })
  // Handle picker and name edit. 409 when another user has the handle.
  // My saved outfits, newest save first. Outfits that went private are left out (the save is kept).
  .get("/saves", async (c) => {
    const q = parseQuery(c, savesQuery);
    const after = q.cursor ? decodeCursor(q.cursor, 2) : null;
    if (q.cursor && !after) throw badRequest("Invalid cursor");
    const me = c.get("userId");
    const base = `SELECT o.*, s.created_at AS saved_at FROM saves s JOIN outfits o ON o.id = s.outfit_id
                  WHERE s.user_id = ?1 AND (o.is_public = 1 OR o.user_id = ?1) AND ${ownedRowVisibleSql("o", "?1")}`;
    const order = "ORDER BY s.created_at DESC, s.outfit_id DESC";
    const stmt = after
      ? c.env.DB.prepare(`${base} AND (s.created_at, s.outfit_id) < (?2, ?3) ${order} LIMIT ?4`).bind(me, ...after, q.limit + 1)
      : c.env.DB.prepare(`${base} ${order} LIMIT ?2`).bind(me, q.limit + 1);
    const rows = (await stmt.all<OutfitRow & { saved_at: string }>()).results;
    const { page, nextCursor } = paginate(rows, q.limit, (r) => [r.saved_at, r.id]);
    const entries = await feedEntries(c, page, me);
    return c.json({ entries: entries.map((e, i) => ({ ...e, savedAt: page[i]!.saved_at })), nextCursor });
  })
  // Accounts I blocked, newest first (settings → Blocked accounts). Capped at 500; no paging needed yet.
  .get("/blocks", async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT u.*, b.created_at AS blocked_at FROM blocks b JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = ? ORDER BY b.created_at DESC LIMIT 500`,
    )
      .bind(c.get("userId"))
      .all<UserRow & { blocked_at: string }>();
    const users = await Promise.all(
      results.map(async (u) => ({ ...toUserJson(u, await maybeSignedUrl(c, u.avatar_key)), blockedAt: u.blocked_at })),
    );
    return c.json({ users });
  })
  .patch("/", rateLimit("WRITE_LIMITER"), async (c) => {
    const userId = c.get("userId");
    const changes = await parseJson(c, profileChanges);
    if (changes.avatarKey) {
      const unknown = !isAvatarKey(userId, changes.avatarKey) || !(await c.env.BUCKET.head(changes.avatarKey));
      if (unknown) throw badRequest("Invalid request body", [{ path: "avatarKey", message: "Upload the photo to an avatar slot first" }]);
    }
    const before = await getUserById(c.env.DB, userId);
    if (!before) throw notFound("User not found");
    await updateUserProfile(c.env.DB, userId, changes);
    const user = await getUserById(c.env.DB, userId);
    if (!user) throw notFound("User not found");
    // The replaced or removed photo. Best effort: a leftover object is only storage, never shown.
    if (before.avatar_key && before.avatar_key !== user.avatar_key) {
      try {
        await deleteObjects(c.env, [before.avatar_key]);
      } catch (err) {
        console.warn(JSON.stringify({ msg: "old avatar not deleted", key: before.avatar_key, error: String(err) }));
      }
    }
    return c.json(toMeJson(user, await maybeSignedUrl(c, user.avatar_key)));
  })
  // Account deletion (PRD §9): revoke Sign in with Apple, then every R2 object under users/<id>/, then every row.
  // Revocation is best effort: Apple being down must not block deleting the account.
  // Objects go first: if R2 fails, the account still exists and the app can retry.
  // Once the row is gone, existing session tokens stop working (auth checks the user exists).
  // "Sign out everywhere": every token issued before this stops working (401). Returns a fresh
  // session for the device that asked, so it stays signed in.
  .post("/sessions/revoke", rateLimit("WRITE_LIMITER"), async (c) => {
    const user = await c.env.DB.prepare("UPDATE users SET session_version = session_version + 1 WHERE id = ? RETURNING *")
      .bind(c.get("userId"))
      .first<UserRow>();
    if (!user) throw notFound();
    return sessionResponse(c, user, 200);
  })
  .delete("/", async (c) => {
    const userId = c.get("userId");
    const appleRevoked = await revokeApple(c.env, userId);
    const email = (await getUserById(c.env.DB, userId))?.email ?? null;
    const objects = await deletePrefix(c.env, userKeyPrefix(userId));
    await deleteUserRows(c.env.DB, userId, email);
    console.log(JSON.stringify({ msg: "account deleted", userId, objects, appleRevoked }));
    return c.body(null, 204);
  });
