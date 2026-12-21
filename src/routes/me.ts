import { Hono } from "hono";
import { requireAuth } from "../lib/auth";
import { notFound } from "../lib/errors";
import { deletePrefix, maybeSignedUrl, userKeyPrefix } from "../lib/storage";
import { deleteUserRows, getUserById, toUserJson } from "../lib/users";
import type { AppEnv } from "../types";

export const me = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/", async (c) => {
    const user = await getUserById(c.env.DB, c.get("userId"));
    if (!user) throw notFound("User not found");
    const avatarUrl = await maybeSignedUrl(c, user.avatar_key);
    return c.json(toUserJson(user, avatarUrl));
  })
  // Account deletion (PRD §9): every R2 object under users/<id>/, then every row.
  // Objects go first: if R2 fails, the account still exists and the app can retry.
  // Once the row is gone, existing session tokens stop working (auth checks the user exists).
  .delete("/", async (c) => {
    const userId = c.get("userId");
    const objects = await deletePrefix(c.env, userKeyPrefix(userId));
    await deleteUserRows(c.env.DB, userId);
    console.log(JSON.stringify({ msg: "account deleted", userId, objects }));
    return c.body(null, 204);
  });
