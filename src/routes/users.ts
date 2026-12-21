import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { decodeCursor } from "../lib/cursor";
import { badRequest, notFound } from "../lib/errors";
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

async function profile(c: AppContext, user: UserRow) {
  const [avatarUrl, counts] = await Promise.all([
    maybeSignedUrl(c, user.avatar_key),
    followCounts(c.env.DB, user.id, c.get("userId")),
  ]);
  return { user: toUserJson(user, avatarUrl), ...counts };
}

async function targetUser(c: AppContext): Promise<UserRow> {
  const user = await getUserById(c.env.DB, idParam(c.req.param("id")!, "User"));
  if (!user) throw notFound("User not found");
  return user;
}

export const users = new Hono<AppEnv>()
  .use(requireAuth)
  // Exact handle lookup, so people can find each other to follow.
  .get("/", async (c) => {
    const { handle } = parseQuery(c, lookupQuery);
    const user = await getUserByHandle(c.env.DB, handle);
    if (!user) throw notFound("User not found");
    return c.json(await profile(c, user));
  })
  .get("/:id", async (c) => c.json(await profile(c, await targetUser(c))))
  // Profile grid: someone else's public outfits, or all of mine when :id is me.
  .get("/:id/outfits", async (c) => {
    const target = await targetUser(c);
    const q = parseQuery(c, outfitsQuery);
    const after = q.cursor ? decodeCursor(q.cursor, 3) : null;
    if (q.cursor && !after) throw badRequest("Invalid cursor");
    const isMe = target.id === c.get("userId");
    const { page, nextCursor } = await listOutfits(c.env.DB, target.id, q.limit, after, !isMe);
    return c.json({ outfits: await outfitsToJson(c, page), nextCursor });
  })
  .post("/:id/follow", rateLimit("FOLLOW_LIMITER"), async (c) => {
    const target = await targetUser(c);
    const me = c.get("userId");
    if (target.id === me) throw badRequest("You cannot follow yourself");
    await c.env.DB.prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)")
      .bind(me, target.id, new Date().toISOString())
      .run();
    return c.json(await profile(c, target));
  })
  .delete("/:id/follow", async (c) => {
    const target = await targetUser(c);
    await c.env.DB.prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").bind(c.get("userId"), target.id).run();
    return c.json(await profile(c, target));
  });
