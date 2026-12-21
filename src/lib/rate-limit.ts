import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types";
import { ApiError } from "./errors";

type LimiterName = "COMMENT_LIMITER" | "LIKE_LIMITER" | "FOLLOW_LIMITER";

/**
 * Per-user rate limit using a Workers Rate Limiting binding (limits in wrangler.jsonc).
 * Must run after requireAuth. Over the limit: 429 with Retry-After.
 */
export const rateLimit = (name: LimiterName) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const { success } = await c.env[name].limit({ key: c.get("userId") });
    // The app's onError adds Retry-After: 60 to every 429.
    if (!success) throw new ApiError(429, "Too many requests. Try again in a minute.");
    await next();
  });
