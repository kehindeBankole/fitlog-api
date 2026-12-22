import type { AppContext } from "../types";
import { maybeSignedUrl } from "./storage";
import { toUserJson, type UserJson, type UserRow } from "./users";
import { ownedRowVisibleSql } from "./moderation";
import { outfitsToJson, type OutfitJson, type OutfitRow } from "./outfits";

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(",");

/** Users by id, as JSON with signed avatar URLs. */
export async function usersJsonById(c: AppContext, ids: string[]): Promise<Map<string, UserJson>> {
  const unique = [...new Set(ids)];
  const map = new Map<string, UserJson>();
  if (!unique.length) return map;
  const { results } = await c.env.DB.prepare(`SELECT * FROM users WHERE id IN (${placeholders(unique.length)})`)
    .bind(...unique)
    .all<UserRow>();
  await Promise.all(results.map(async (u) => map.set(u.id, toUserJson(u, await maybeSignedUrl(c, u.avatar_key)))));
  return map;
}

export type Engagement = { likeCount: number; commentCount: number; likedByMe: boolean; savedByMe: boolean };

/** Like/comment counts, and whether the viewer liked and saved each outfit, in one batch. */
export async function engagementFor(db: D1Database, outfitIds: string[], viewerId: string): Promise<Map<string, Engagement>> {
  const map = new Map<string, Engagement>(
    outfitIds.map((id) => [id, { likeCount: 0, commentCount: 0, likedByMe: false, savedByMe: false }]),
  );
  if (!outfitIds.length) return map;
  const ph = placeholders(outfitIds.length);
  const [likes, comments, liked, saved] = await db.batch<{ outfit_id: string; n?: number }>([
    db.prepare(`SELECT outfit_id, COUNT(*) AS n FROM likes WHERE outfit_id IN (${ph}) GROUP BY outfit_id`).bind(...outfitIds),
    // Counts only the comments this viewer can see (see GET /outfits/:id/comments).
    db.prepare(
      `SELECT c.outfit_id, COUNT(*) AS n FROM comments c
       WHERE c.outfit_id IN (${outfitIds.map((_, i) => `?${i + 2}`).join(",")}) AND ${ownedRowVisibleSql("c", "?1")}
       GROUP BY c.outfit_id`,
    ).bind(viewerId, ...outfitIds),
    db.prepare(`SELECT outfit_id FROM likes WHERE user_id = ? AND outfit_id IN (${ph})`).bind(viewerId, ...outfitIds),
    db.prepare(`SELECT outfit_id FROM saves WHERE user_id = ? AND outfit_id IN (${ph})`).bind(viewerId, ...outfitIds),
  ]);
  for (const r of likes!.results) map.get(r.outfit_id)!.likeCount = r.n!;
  for (const r of comments!.results) map.get(r.outfit_id)!.commentCount = r.n!;
  for (const r of liked!.results) map.get(r.outfit_id)!.likedByMe = true;
  for (const r of saved!.results) map.get(r.outfit_id)!.savedByMe = true;
  return map;
}

export type FeedEntryJson = { outfit: OutfitJson; author: UserJson; publishedAt: string | null } & Engagement;

/** Outfits as feed entries (the outfit, its author and the viewer's engagement), in input order. */
export async function feedEntries(c: AppContext, rows: OutfitRow[], viewerId: string): Promise<FeedEntryJson[]> {
  const [outfits, authors, engagement] = await Promise.all([
    outfitsToJson(c, rows),
    usersJsonById(c, rows.map((r) => r.user_id)),
    engagementFor(c.env.DB, rows.map((r) => r.id), viewerId),
  ]);
  return rows.map((row, i) => ({
    outfit: outfits[i]!,
    author: authors.get(row.user_id)!,
    publishedAt: row.published_at,
    ...engagement.get(row.id)!,
  }));
}

export async function followCounts(db: D1Database, userId: string, viewerId: string) {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM follows WHERE followee_id = ?1) AS followers,
         (SELECT COUNT(*) FROM follows WHERE follower_id = ?1) AS following,
         EXISTS (SELECT 1 FROM follows WHERE follower_id = ?2 AND followee_id = ?1) AS is_following`,
    )
    .bind(userId, viewerId)
    .first<{ followers: number; following: number; is_following: number }>();
  return { followerCount: row!.followers, followingCount: row!.following, isFollowing: row!.is_following === 1 };
}
