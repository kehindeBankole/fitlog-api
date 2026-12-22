import { Hono } from "hono";
import { COMMENT_NOT_ALLOWED, containsBlockedWords } from "../lib/content-filter";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { decodeCursor, paginate } from "../lib/cursor";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { getOutfit, type OutfitRow } from "../lib/outfits";
import { idParam } from "../lib/params";
import { rateLimit } from "../lib/rate-limit";
import { canSeeOutfit, ownedRowVisibleSql } from "../lib/moderation";
import { engagementFor, feedEntries, usersJsonById } from "../lib/social";
import { parseJson, parseQuery } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

type CommentRow = { id: string; outfit_id: string; user_id: string; body: string; created_at: string; hidden_at?: string | null };

const commentBody = z.object({
  body: z.string().trim().min(1).max(500).refine((v) => !containsBlockedWords(v), COMMENT_NOT_ALLOWED),
});
const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});

/** The outfit, if the viewer may see it (owner; or public, not hidden, no block either way). Otherwise 404. */
async function visibleOutfit(c: AppContext): Promise<OutfitRow> {
  const outfit = await getOutfit(c.env.DB, idParam(c.req.param("id")!, "Outfit"));
  if (!outfit || !(await canSeeOutfit(c.env.DB, outfit, c.get("userId")))) throw notFound("Outfit not found");
  return outfit;
}

async function likeState(c: AppContext, outfitId: string) {
  const e = (await engagementFor(c.env.DB, [outfitId], c.get("userId"))).get(outfitId)!;
  return { likeCount: e.likeCount, likedByMe: e.likedByMe };
}

async function commentsToJson(c: AppContext, rows: CommentRow[]) {
  const authors = await usersJsonById(c, rows.map((r) => r.user_id));
  return rows.map((r) => ({ id: r.id, outfitId: r.outfit_id, body: r.body, createdAt: r.created_at, author: authors.get(r.user_id)! }));
}

/** Detail, likes, comments and saves, mounted under /outfits next to the owner-only outfit routes. */
export const engagement = new Hono<AppEnv>()
  .use("/:id/like", requireAuth)
  .use("/:id/save", requireAuth)
  .use("/:id/entry", requireAuth)
  // One outfit as a feed entry, for Feed or Profile -> detail: mine, or anyone's public one.
  .get("/:id/entry", async (c) => {
    const outfit = await visibleOutfit(c);
    return c.json((await feedEntries(c, [outfit], c.get("userId")))[0]);
  })
  // Saves are private bookmarks: no counts, nobody else is told.
  .post("/:id/save", async (c) => {
    const outfit = await visibleOutfit(c);
    await c.env.DB.prepare("INSERT OR IGNORE INTO saves (user_id, outfit_id, created_at) VALUES (?, ?, ?)")
      .bind(c.get("userId"), outfit.id, new Date().toISOString())
      .run();
    return c.json({ savedByMe: true });
  })
  // Also works after the outfit went private, so a stale bookmark can always be removed.
  .delete("/:id/save", async (c) => {
    const id = idParam(c.req.param("id")!, "Outfit");
    const removed = await c.env.DB.prepare("DELETE FROM saves WHERE user_id = ? AND outfit_id = ?").bind(c.get("userId"), id).run();
    if (!removed.meta.changes) await visibleOutfit(c); // nothing to remove: 404 unless the outfit is visible
    return c.json({ savedByMe: false });
  })
  .use("/:id/comments", requireAuth)
  .use("/:id/comments/*", requireAuth)
  .post("/:id/like", rateLimit("LIKE_LIMITER"), async (c) => {
    const outfit = await visibleOutfit(c);
    await c.env.DB.prepare("INSERT OR IGNORE INTO likes (user_id, outfit_id, created_at) VALUES (?, ?, ?)")
      .bind(c.get("userId"), outfit.id, new Date().toISOString())
      .run();
    return c.json(await likeState(c, outfit.id));
  })
  .delete("/:id/like", async (c) => {
    const outfit = await visibleOutfit(c);
    await c.env.DB.prepare("DELETE FROM likes WHERE user_id = ? AND outfit_id = ?").bind(c.get("userId"), outfit.id).run();
    return c.json(await likeState(c, outfit.id));
  })
  // Oldest first, so a thread reads top to bottom.
  .get("/:id/comments", async (c) => {
    const outfit = await visibleOutfit(c);
    const q = parseQuery(c, listQuery);
    const after = q.cursor ? decodeCursor(q.cursor, 2) : null;
    if (q.cursor && !after) throw badRequest("Invalid cursor");
    // Comments hidden by reports, or by someone blocked either way, are left out (your own always show).
    const base = `SELECT * FROM comments c WHERE c.outfit_id = ?2 AND ${ownedRowVisibleSql("c", "?1")}`;
    const order = "ORDER BY c.created_at, c.id LIMIT ?3";
    const stmt = after
      ? c.env.DB.prepare(`${base} AND (c.created_at, c.id) > (?4, ?5) ${order}`).bind(c.get("userId"), outfit.id, q.limit + 1, ...after)
      : c.env.DB.prepare(`${base} ${order}`).bind(c.get("userId"), outfit.id, q.limit + 1);
    const { page, nextCursor } = paginate((await stmt.all<CommentRow>()).results, q.limit, (r) => [r.created_at, r.id]);
    return c.json({ comments: await commentsToJson(c, page), nextCursor });
  })
  .post("/:id/comments", rateLimit("COMMENT_LIMITER"), async (c) => {
    const outfit = await visibleOutfit(c);
    const { body } = await parseJson(c, commentBody);
    const row: CommentRow = {
      id: crypto.randomUUID(),
      outfit_id: outfit.id,
      user_id: c.get("userId"),
      body,
      created_at: new Date().toISOString(),
    };
    await c.env.DB.prepare("INSERT INTO comments (id, outfit_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(row.id, row.outfit_id, row.user_id, row.body, row.created_at)
      .run();
    return c.json((await commentsToJson(c, [row]))[0], 201);
  })
  // The comment's author or the outfit's owner can delete it.
  .delete("/:id/comments/:commentId", async (c) => {
    const outfit = await visibleOutfit(c);
    const commentId = idParam(c.req.param("commentId")!, "Comment");
    const comment = await c.env.DB.prepare("SELECT * FROM comments WHERE id = ? AND outfit_id = ?").bind(commentId, outfit.id).first<CommentRow>();
    if (!comment) throw notFound("Comment not found");
    const me = c.get("userId");
    if (comment.user_id !== me && outfit.user_id !== me) throw new ApiError(403, "Only the author or the outfit owner can delete this comment");
    await c.env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(comment.id).run();
    return c.body(null, 204);
  });
