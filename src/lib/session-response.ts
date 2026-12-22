import type { AppContext } from "../types";
import { ApiError } from "./errors";

export const SUSPENDED_MESSAGE = "This account has been suspended for breaking the Terms of use.";
import { issueSession } from "./session";
import { maybeSignedUrl } from "./storage";
import { toMeJson, type UserRow } from "./users";

/** `{ token, expiresAt, user: Me }` for sign-in, sign-up and "sign out everywhere". */
export async function sessionResponse(c: AppContext, user: UserRow, status: 200 | 201) {
  if (user.suspended_at) throw new ApiError(403, SUSPENDED_MESSAGE);
  const session = await issueSession(user.id, c.env.SESSION_SECRET, { version: user.session_version ?? 0 });
  const avatarUrl = await maybeSignedUrl(c, user.avatar_key);
  return c.json({ token: session.token, expiresAt: session.expiresAt, user: toMeJson(user, avatarUrl) }, status);
}
