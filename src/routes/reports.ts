import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { emailSender } from "../lib/email-sender";
import { badRequest, notFound } from "../lib/errors";
import { blockState, canOpenProfile, canSeeComment, canSeeOutfit } from "../lib/moderation";
import { getOutfit } from "../lib/outfits";
import { rateLimit } from "../lib/rate-limit";
import { reportEmail } from "../lib/report-email";
import { getUserById } from "../lib/users";
import { parseJson } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

/** Distinct unreviewed reporters that hide a target until an admin reviews it. */
export const HIDE_THRESHOLD = 3;

export const REPORT_REASONS = ["spam", "nudity", "harassment", "hate", "violence", "self_harm", "other"] as const;
export const TARGET_TABLES = { outfit: "outfits", comment: "comments", user: "users" } as const;
export type TargetType = keyof typeof TARGET_TABLES;

const reportBody = z.object({
  targetType: z.enum(["outfit", "comment", "user"]),
  targetId: z.uuid().transform((v) => v.toLowerCase()),
  reason: z.enum(REPORT_REASONS),
  // Optional free text for the moderator; "" counts as none.
  note: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => v || null),
});

type Target = { ownerId: string; summary: string };

/** The target, if the reporter can see it; 404 otherwise (same as reading it). 400 for your own things. */
async function resolveTarget(c: AppContext, type: TargetType, id: string): Promise<Target> {
  const db = c.env.DB;
  const me = c.get("userId");
  let target: Target | null = null;
  if (type === "outfit") {
    const outfit = await getOutfit(db, id);
    if (outfit && (await canSeeOutfit(db, outfit, me))) {
      const parts = [`Worn ${outfit.worn_on}`, outfit.activity, outfit.note].filter(Boolean);
      target = { ownerId: outfit.user_id, summary: parts.join(" · ") };
    }
  } else if (type === "comment") {
    const comment = await db
      .prepare("SELECT id, outfit_id, user_id, body, hidden_at FROM comments WHERE id = ?")
      .bind(id)
      .first<{ outfit_id: string; user_id: string; body: string; hidden_at: string | null }>();
    const outfit = comment && (await getOutfit(db, comment.outfit_id));
    if (comment && outfit && (await canSeeOutfit(db, outfit, me)) && (await canSeeComment(db, comment, me))) {
      target = { ownerId: comment.user_id, summary: comment.body };
    }
  } else {
    const user = await getUserById(db, id);
    if (user && canOpenProfile(user, me, await blockState(db, me, user.id))) {
      target = { ownerId: user.id, summary: user.display_name ? `${user.display_name} (@${user.handle})` : `@${user.handle}` };
    }
  }
  if (!target) throw notFound(`${type[0]!.toUpperCase()}${type.slice(1)} not found`);
  if (target.ownerId === me) throw badRequest(type === "user" ? "You cannot report yourself" : "You cannot report your own posts");
  return target;
}

/** Emails the moderator. Best effort: the report is already stored, so a failed email is logged, not returned. */
async function notifyModerator(c: AppContext, input: Parameters<typeof reportEmail>[0]) {
  const sender = emailSender(c.env);
  const to = c.env.MODERATION_EMAIL;
  if (!sender || !to) {
    console.warn(JSON.stringify({ msg: "report email skipped: email not configured", reportId: input.reportId }));
    return;
  }
  try {
    await sender.send({ to, ...reportEmail(input) });
  } catch (err) {
    console.error(JSON.stringify({ msg: "report email failed", reportId: input.reportId, error: String(err) }));
  }
}

export const reports = new Hono<AppEnv>()
  .use(requireAuth)
  // Report an outfit, comment or account. One report per person per target: a repeat is 200 and changes nothing.
  // At HIDE_THRESHOLD distinct reporters the target is hidden from everyone but its owner until reviewed.
  .post("/", rateLimit("REPORT_LIMITER"), async (c) => {
    const body = await parseJson(c, reportBody);
    const me = c.get("userId");
    const target = await resolveTarget(c, body.targetType, body.targetId);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const inserted = await c.env.DB.prepare(
      `INSERT OR IGNORE INTO reports (id, reporter_id, target_type, target_id, reason, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, me, body.targetType, body.targetId, body.reason, body.note, now)
      .run();
    if (!inserted.meta.changes) return c.json({ reported: true }, 200);

    const count = await c.env.DB.prepare(
      "SELECT COUNT(DISTINCT reporter_id) AS n FROM reports WHERE target_type = ? AND target_id = ? AND reviewed_at IS NULL",
    )
      .bind(body.targetType, body.targetId)
      .first<number>("n");
    let hiddenNow = false;
    if ((count ?? 0) >= HIDE_THRESHOLD) {
      const hidden = await c.env.DB.prepare(`UPDATE ${TARGET_TABLES[body.targetType]} SET hidden_at = ? WHERE id = ? AND hidden_at IS NULL`)
        .bind(now, body.targetId)
        .run();
      hiddenNow = hidden.meta.changes > 0;
    }

    const [reporter, owner] = await Promise.all([getUserById(c.env.DB, me), getUserById(c.env.DB, target.ownerId)]);
    await notifyModerator(c, {
      reportId: id,
      targetType: body.targetType,
      targetId: body.targetId,
      targetSummary: target.summary,
      ownerHandle: owner?.handle ?? "deleted",
      reporterHandle: reporter?.handle ?? "deleted",
      reason: body.reason,
      note: body.note,
      reporterCount: count ?? 1,
      hiddenNow,
      createdAt: now,
    });
    console.log(JSON.stringify({ msg: "report", reportId: id, targetType: body.targetType, targetId: body.targetId, reporters: count, hiddenNow }));
    return c.json({ reported: true }, 201);
  });
