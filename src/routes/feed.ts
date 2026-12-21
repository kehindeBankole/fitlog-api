import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { decodeCursor, paginate } from "../lib/cursor";
import { badRequest } from "../lib/errors";
import { outfitsToJson, type OutfitRow } from "../lib/outfits";
import { engagementFor, usersJsonById } from "../lib/social";
import { parseQuery } from "../lib/validation";
import type { AppEnv } from "../types";

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().optional(),
});

/** Public outfits from people I follow, newest first by first-publish time. My own outfits are not included. */
export const feed = new Hono<AppEnv>().use(requireAuth).get("/", async (c) => {
  const q = parseQuery(c, listQuery);
  const after = q.cursor ? decodeCursor(q.cursor, 2) : null;
  if (q.cursor && !after) throw badRequest("Invalid cursor");
  const me = c.get("userId");

  const base = `SELECT o.* FROM outfits o JOIN follows f ON f.followee_id = o.user_id
                WHERE f.follower_id = ? AND o.is_public = 1`;
  const order = "ORDER BY o.published_at DESC, o.id DESC LIMIT ?";
  const stmt = after
    ? c.env.DB.prepare(`${base} AND (o.published_at, o.id) < (?, ?) ${order}`).bind(me, ...after, q.limit + 1)
    : c.env.DB.prepare(`${base} ${order}`).bind(me, q.limit + 1);
  const { page, nextCursor } = paginate((await stmt.all<OutfitRow>()).results, q.limit, (r) => [r.published_at!, r.id]);

  const ids = page.map((r) => r.id);
  const [outfits, authors, engagement] = await Promise.all([
    outfitsToJson(c, page),
    usersJsonById(c, page.map((r) => r.user_id)),
    engagementFor(c.env.DB, ids, me),
  ]);
  const entries = page.map((row, i) => ({
    outfit: outfits[i]!,
    author: authors.get(row.user_id)!,
    publishedAt: row.published_at!,
    ...engagement.get(row.id)!,
  }));
  return c.json({ entries, nextCursor });
});
