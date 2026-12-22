import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types";
import { unauthorized } from "./errors";
import { verifySession } from "./session";
import { getUserById } from "./users";

/** Requires `Authorization: Bearer <session token>` for a user that still exists; sets `userId`. */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  // Two routers share /outfits; don't verify (and query D1) twice for one request.
  if (c.get("userId")) return next();
  const header = c.req.header("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) throw unauthorized("Missing bearer token");

  const session = await verifySession(match[1]!, c.env.SESSION_SECRET);
  if (!session) throw unauthorized("Invalid or expired session");

  // A deleted user, or a token from before "sign out everywhere", is refused the same way.
  const user = await getUserById(c.env.DB, session.userId);
  // Suspension also bumps session_version; checking suspended_at as well keeps it fail-closed.
  if (!user || user.suspended_at || (user.session_version ?? 0) !== session.version) throw unauthorized("Invalid or expired session");

  c.set("userId", session.userId);
  await next();
});

export const isDevelopment = (env: Env) => env.ENVIRONMENT === "development";
