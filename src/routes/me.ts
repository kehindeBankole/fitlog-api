import { Hono } from "hono";
import { requireAuth } from "../lib/auth";
import { notFound } from "../lib/errors";
import { maybeSignedUrl } from "../lib/storage";
import { getUserById, toUserJson } from "../lib/users";
import type { AppEnv } from "../types";

export const me = new Hono<AppEnv>().use(requireAuth).get("/", async (c) => {
  const user = await getUserById(c.env.DB, c.get("userId"));
  if (!user) throw notFound("User not found");
  const avatarUrl = await maybeSignedUrl(c, user.avatar_key);
  return c.json(toUserJson(user, avatarUrl));
});
