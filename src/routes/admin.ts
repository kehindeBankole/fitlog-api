import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { notFound, unauthorized } from "../lib/errors";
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
      c.env.DB.prepare("UPDATE reports SET reviewed_at = ? WHERE target_type = ? AND target_id = ? AND reviewed_at IS NULL").bind(
        now,
        targetType,
        targetId,
      ),
    ]);
    if (!unhidden!.meta.changes) throw notFound(`${targetType} not found`);
    console.log(JSON.stringify({ msg: "unhidden", targetType, targetId, reviewedReports: reviewed!.meta.changes }));
    return c.json({ unhidden: true, reviewedReports: reviewed!.meta.changes });
  });
