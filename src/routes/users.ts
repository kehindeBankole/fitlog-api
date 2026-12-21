import { Hono } from "hono";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { badRequest, notFound } from "../lib/errors";
import { idParam } from "../lib/params";
import { followCounts } from "../lib/social";
import { maybeSignedUrl } from "../lib/storage";
import { getUserByHandle, getUserById, HANDLE_PATTERN, toUserJson, type UserRow } from "../lib/users";
import { parseQuery } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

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
  .post("/:id/follow", async (c) => {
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
