import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { decodeCursor } from "../lib/cursor";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { blockState, canOpenProfile, userVisibleSql, type BlockState } from "../lib/moderation";
import { listOutfits, outfitsToJson } from "../lib/outfits";
import { idParam } from "../lib/params";
import { rateLimit } from "../lib/rate-limit";
import { followCounts } from "../lib/social";
import { maybeSignedUrl } from "../lib/storage";
import { getUserByHandle, getUserById, HANDLE_PATTERN, toUserJson, type UserRow } from "../lib/users";
import { parseQuery } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

const outfitsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});

const lookupQuery = z.object({ handle: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, "Invalid handle") });

const searchQuery = z.object({
  // A leading "@" is ignored, so pasting "@ada" works.
  q: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^@/, ""))
    .pipe(z.string().min(1, "Type at least one character").max(30)),
  limit: z.coerce.number().int().min(1).max(20).default(20),
});

/** LIKE pattern for "starts with": escapes the wildcards, since handles can contain "_". */
const likePrefix = (s: string) => `${s.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;

type SearchRow = UserRow & { followers: number; following: number; is_following: number };

async function profile(c: AppContext, user: UserRow, blocks?: BlockState) {
  const [avatarUrl, counts, state] = await Promise.all([
    maybeSignedUrl(c, user.avatar_key),
    followCounts(c.env.DB, user.id, c.get("userId")),
    blocks ?? blockState(c.env.DB, c.get("userId"), user.id),
  ]);
  return { user: toUserJson(user, avatarUrl), ...counts, blockedByMe: state.blockedByMe };
}

/**
 * A user the viewer may open: 404 when hidden by reports or when they blocked the viewer
 * (indistinguishable from a missing account). Someone the viewer blocked still opens, so they can unblock.
 */
async function openableUser(c: AppContext, user: UserRow | null) {
  if (!user) throw notFound("User not found");
  const blocks = await blockState(c.env.DB, c.get("userId"), user.id);
  if (!canOpenProfile(user, c.get("userId"), blocks)) throw notFound("User not found");
  return { user, blocks };
}

async function targetUser(c: AppContext): Promise<UserRow> {
  const user = await getUserById(c.env.DB, idParam(c.req.param("id")!, "User"));
  if (!user) throw notFound("User not found");
  return user;
}

export const users = new Hono<AppEnv>()
  .use(requireAuth)
  // Find People: handles starting with q, or display names with a word starting with q. Up to 20,
  // handle matches first (exact, then shortest), then names. Leaves out me, hidden accounts and blocks either way.
  // Registered before /:id so "search" isn't read as an id.
  .get("/search", rateLimit("LOOKUP_LIMITER"), async (c) => {
    const { q, limit } = parseQuery(c, searchQuery);
    const me = c.get("userId");
    const { results } = await c.env.DB.prepare(
      `SELECT u.*,
         (SELECT COUNT(*) FROM follows WHERE followee_id = u.id) AS followers,
         (SELECT COUNT(*) FROM follows WHERE follower_id = u.id) AS following,
         EXISTS (SELECT 1 FROM follows WHERE follower_id = ?1 AND followee_id = u.id) AS is_following
       FROM users u
       WHERE u.id != ?1 AND ${userVisibleSql("u.id", "?1")}
         AND ((u.handle >= ?2 AND u.handle < ?3) OR (' ' || lower(u.display_name)) LIKE ?4 ESCAPE '\\')
       ORDER BY u.handle = ?2 DESC, (u.handle >= ?2 AND u.handle < ?3) DESC, length(u.handle), u.handle
       LIMIT ?5`,
    )
      // Handles are lowercase, so a range on the unique index finds the prefix without LIKE.
      .bind(me, q, `${q}\uffff`, `% ${likePrefix(q)}`, limit)
      .all<SearchRow>();
    const users = await Promise.all(
      results.map(async (u) => ({
        user: toUserJson(u, await maybeSignedUrl(c, u.avatar_key)),
        followerCount: u.followers,
        followingCount: u.following,
        isFollowing: u.is_following === 1,
        blockedByMe: false, // blocked accounts are never in results
      })),
    );
    return c.json({ users });
  })
  // Exact handle lookup, so people can find each other to follow.
  .get("/", rateLimit("LOOKUP_LIMITER"), async (c) => {
    const { handle } = parseQuery(c, lookupQuery);
    const { user, blocks } = await openableUser(c, await getUserByHandle(c.env.DB, handle));
    return c.json(await profile(c, user, blocks));
  })
  .get("/:id", async (c) => {
    const { user, blocks } = await openableUser(c, await targetUser(c));
    return c.json(await profile(c, user, blocks));
  })
  // Profile grid: someone else's public outfits, or all of mine when :id is me.
  .get("/:id/outfits", async (c) => {
    const { user: target, blocks } = await openableUser(c, await targetUser(c));
    const q = parseQuery(c, outfitsQuery);
    const after = q.cursor ? decodeCursor(q.cursor, 3) : null;
    if (q.cursor && !after) throw badRequest("Invalid cursor");
    // Someone I blocked: their profile opens (to unblock) but shows no outfits.
    if (blocks.blockedByMe) return c.json({ outfits: [], nextCursor: null });
    const isMe = target.id === c.get("userId");
    const { page, nextCursor } = await listOutfits(c.env.DB, target.id, q.limit, after, !isMe);
    return c.json({ outfits: await outfitsToJson(c, page), nextCursor });
  })
  .post("/:id/follow", rateLimit("FOLLOW_LIMITER"), async (c) => {
    const { user: target, blocks } = await openableUser(c, await targetUser(c));
    const me = c.get("userId");
    if (target.id === me) throw badRequest("You cannot follow yourself");
    if (blocks.blockedByMe) throw new ApiError(403, "Unblock this account to follow it.");
    await c.env.DB.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)")
      .bind(me, target.id, new Date().toISOString())
      .run();
    return c.json(await profile(c, target));
  })
  .delete("/:id/follow", async (c) => {
    const target = await targetUser(c);
    await c.env.DB.prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").bind(c.get("userId"), target.id).run();
    return c.json(await profile(c, target));
  })
  // Block: removes follows both ways; afterwards neither sees the other's outfits or comments,
  // and the blocked user can't open the blocker's profile. They are not told.
  .post("/:id/block", rateLimit("FOLLOW_LIMITER"), async (c) => {
    const target = await targetUser(c);
    const me = c.get("userId");
    if (target.id === me) throw badRequest("You cannot block yourself");
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)").bind(me, target.id, new Date().toISOString()),
      c.env.DB.prepare("DELETE FROM follows WHERE (follower_id = ?1 AND followee_id = ?2) OR (follower_id = ?2 AND followee_id = ?1)").bind(me, target.id),
    ]);
    return c.json(await profile(c, target));
  })
  .delete("/:id/block", async (c) => {
    const target = await targetUser(c);
    await c.env.DB.prepare("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?").bind(c.get("userId"), target.id).run();
    return c.json(await profile(c, target));
  });
