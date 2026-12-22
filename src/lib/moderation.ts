/**
 * Who can see what, after reports and blocks.
 *
 * - A target (outfit, comment, user) hidden by reports (`hidden_at`) is invisible to everyone but its owner.
 * - A block in either direction hides each user's outfits, comments and profile content from the other.
 *
 * The SQL helpers take the viewer as a numbered parameter (e.g. "?1") so they can be dropped into
 * queries that bind the viewer once. Every read path that shows other people's things uses them.
 */
import type { OutfitRow } from "./outfits";
import type { UserRow } from "./users";

/** SQL: there is a block between users `a` and `b`, in either direction. */
const blockBetweenSql = (a: string, b: string) =>
  `EXISTS (SELECT 1 FROM blocks bl WHERE (bl.blocker_id = ${a} AND bl.blocked_id = ${b}) OR (bl.blocker_id = ${b} AND bl.blocked_id = ${a}))`;

/** SQL: the user in column `col` is visible to viewer `v`: it is the viewer, or not hidden and not blocked either way. */
export const userVisibleSql = (col: string, v: string) =>
  `(${col} = ${v} OR (NOT ${blockBetweenSql(col, v)} AND NOT EXISTS (SELECT 1 FROM users hu WHERE hu.id = ${col} AND hu.hidden_at IS NOT NULL)))`;

/** SQL: outfit/comment row `alias` is visible to viewer `v` (ignoring is_public): theirs, or not hidden and its author visible. */
export const ownedRowVisibleSql = (alias: string, v: string) =>
  `(${alias}.user_id = ${v} OR (${alias}.hidden_at IS NULL AND ${userVisibleSql(`${alias}.user_id`, v)}))`;

export type BlockState = { blockedByMe: boolean; blockedMe: boolean };

export async function blockState(db: D1Database, viewerId: string, otherId: string): Promise<BlockState> {
  if (viewerId === otherId) return { blockedByMe: false, blockedMe: false };
  const { results } = await db
    .prepare("SELECT blocker_id FROM blocks WHERE (blocker_id = ?1 AND blocked_id = ?2) OR (blocker_id = ?2 AND blocked_id = ?1)")
    .bind(viewerId, otherId)
    .all<{ blocker_id: string }>();
  return { blockedByMe: results.some((r) => r.blocker_id === viewerId), blockedMe: results.some((r) => r.blocker_id === otherId) };
}

type Hideable = { hidden_at?: string | null };

/** The user's profile can be opened by the viewer: themselves, or not hidden and not blocked by them. */
export function canOpenProfile(user: UserRow & Hideable, viewerId: string, blocks: BlockState): boolean {
  if (user.id === viewerId) return true;
  return !user.hidden_at && !blocks.blockedMe;
}

/** The viewer may see this outfit: their own, or public, not hidden, and its author visible to them. */
export async function canSeeOutfit(db: D1Database, outfit: OutfitRow & Hideable, viewerId: string): Promise<boolean> {
  if (outfit.user_id === viewerId) return true;
  if (outfit.is_public !== 1 || outfit.hidden_at) return false;
  const row = await db
    .prepare(`SELECT ${userVisibleSql("?2", "?1")} AS ok`)
    .bind(viewerId, outfit.user_id)
    .first<{ ok: number }>();
  return row?.ok === 1;
}

/** The viewer may see this comment (its outfit already checked): their own, or not hidden and its author visible. */
export async function canSeeComment(db: D1Database, comment: { user_id: string } & Hideable, viewerId: string): Promise<boolean> {
  if (comment.user_id === viewerId) return true;
  if (comment.hidden_at) return false;
  const row = await db
    .prepare(`SELECT ${userVisibleSql("?2", "?1")} AS ok`)
    .bind(viewerId, comment.user_id)
    .first<{ ok: number }>();
  return row?.ok === 1;
}
