import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../types";
import { ApiError } from "./errors";

type LimiterName = "COMMENT_LIMITER" | "LIKE_LIMITER" | "FOLLOW_LIMITER" | "AUTH_IP_LIMITER" | "REPORT_LIMITER" | "UPLOAD_LIMITER" | "WRITE_LIMITER" | "LOOKUP_LIMITER";

/**
 * Per-user rate limit using a Workers Rate Limiting binding (limits in wrangler.jsonc).
 * Must run after requireAuth. Over the limit: 429 with Retry-After.
 */
/** Per-IP limit for unauthenticated auth routes (CF-Connecting-IP; "local" in tests and dev). */
export const ipRateLimit = (name: LimiterName) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const ip = c.req.header("CF-Connecting-IP") ?? "local";
    const { success } = await c.env[name].limit({ key: ip });
    if (!success) throw new ApiError(429, "Too many requests. Try again in a minute.");
    await next();
  });

export const rateLimit = (name: LimiterName) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const { success } = await c.env[name].limit({ key: c.get("userId") });
    // The app's onError adds Retry-After: 60 to every 429.
    if (!success) throw new ApiError(429, "Too many requests. Try again in a minute.");
    await next();
  });
