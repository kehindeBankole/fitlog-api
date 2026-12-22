import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { badRequest, notFound, unauthorized } from "../lib/errors";
import { deleteObjects } from "../lib/storage";
import { parseJson } from "../lib/validation";
import type { AppEnv } from "../types";
import { TARGET_TABLES } from "./reports";

/** SHA-256 both sides first, so the comparison is constant-time whatever the lengths. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return crypto.subtle.timingSafeEqual(x, y);
}

/** `Authorization: Bearer <ADMIN_SECRET>`. Without ADMIN_SECRET set, /admin does not exist (404). */
const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const secret = c.env.ADMIN_SECRET;
  if (!secret) throw notFound();
  const given = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!given || !(await sameSecret(given, secret))) throw unauthorized();
  await next();
});

const userBody = z.object({ userId: z.uuid().transform((v) => v.toLowerCase()) });

const markReviewed = (db: D1Database, targetType: string, targetId: string, now: string) =>
  db
    .prepare("UPDATE reports SET reviewed_at = ? WHERE target_type = ? AND target_id = ? AND reviewed_at IS NULL")
    .bind(now, targetType, targetId);

const targetBody = z.object({
  targetType: z.enum(["outfit", "comment", "user"]),
  targetId: z.uuid().transform((v) => v.toLowerCase()),
});

export const admin = new Hono<AppEnv>()
  .use(requireAdmin)
  // After review: show the target again and mark its reports reviewed, so only new reports count towards hiding it.
  .post("/unhide", async (c) => {
    const { targetType, targetId } = await parseJson(c, targetBody);
    const now = new Date().toISOString();
    const [unhidden, reviewed] = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE ${TARGET_TABLES[targetType]} SET hidden_at = NULL WHERE id = ?`).bind(targetId),
      markReviewed(c.env.DB, targetType, targetId, now),
    ]);
    if (!unhidden!.meta.changes) throw notFound(`${targetType} not found`);
    console.log(JSON.stringify({ msg: "unhidden", targetType, targetId, reviewedReports: reviewed!.meta.changes }));
    return c.json({ unhidden: true, reviewedReports: reviewed!.meta.changes });
  })
  // Delete a reported outfit (with its photos, likes, comments and saves) or comment. Nobody is emailed.
  // For accounts use /suspend.
  .post("/remove", async (c) => {
    const { targetType, targetId } = await parseJson(c, targetBody);
    if (targetType === "user") throw badRequest("Use POST /admin/suspend for accounts", [{ path: "targetType", message: "outfit or comment" }]);
    const now = new Date().toISOString();
    const db = c.env.DB;
    let keys: (string | null)[] = [];
    if (targetType === "outfit") {
      const outfit = await db.prepare("SELECT photo_key, cutout_key FROM outfits WHERE id = ?").bind(targetId).first<{ photo_key: string | null; cutout_key: string | null }>();
      if (!outfit) throw notFound("outfit not found");
      keys = [outfit.photo_key, outfit.cutout_key];
    }
    // Cascades remove the outfit's item links, likes, comments and saves.
    const [deleted, reviewed] = await db.batch([
      db.prepare(`DELETE FROM ${TARGET_TABLES[targetType]} WHERE id = ?`).bind(targetId),
      markReviewed(db, targetType, targetId, now),
    ]);
    if (!deleted!.meta.changes) throw notFound(`${targetType} not found`);
    await deleteObjects(c.env, keys);
    console.log(JSON.stringify({ msg: "removed by moderator", targetType, targetId, reviewedReports: reviewed!.meta.changes }));
    return c.json({ removed: true, reviewedReports: reviewed!.meta.changes });
  })
  // Suspend an account: hidden from everyone, sessions revoked, sign-in refused (403). Nothing is deleted.
  .post("/suspend", async (c) => {
    const { userId } = await parseJson(c, userBody);
    const now = new Date().toISOString();
    const db = c.env.DB;
    const [updated, reviewed] = await db.batch([
      db
        .prepare(
          "UPDATE users SET suspended_at = ?1, hidden_at = COALESCE(hidden_at, ?1), session_version = session_version + 1 WHERE id = ?2",
        )
        .bind(now, userId),
      markReviewed(db, "user", userId, now),
    ]);
    if (!updated!.meta.changes) throw notFound("user not found");
    console.log(JSON.stringify({ msg: "suspended", userId }));
    return c.json({ suspended: true, reviewedReports: reviewed!.meta.changes });
  })
  // Undo a suspension: visible again and able to sign in. Old sessions stay revoked.
  .post("/unsuspend", async (c) => {
    const { userId } = await parseJson(c, userBody);
    const res = await c.env.DB.prepare("UPDATE users SET suspended_at = NULL, hidden_at = NULL WHERE id = ? AND suspended_at IS NOT NULL")
      .bind(userId)
      .run();
    if (!res.meta.changes) throw notFound("No suspended user with that id");
    console.log(JSON.stringify({ msg: "unsuspended", userId }));
    return c.json({ unsuspended: true });
  });
