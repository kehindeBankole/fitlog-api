import { ApiError } from "./errors";

export type UserRow = {
  id: string;
  apple_sub: string | null;
  handle: string;
  display_name: string | null;
  avatar_key: string | null;
  created_at: string;
  /** Sealed Apple refresh token (src/lib/secret-box.ts); never leaves the server. */
  apple_refresh_token: string | null;
  /** Normalised (trimmed, lowercased). Private: never in UserJson. */
  email: string | null;
  /** Set when reports hid the account (src/lib/moderation.ts). Never in UserJson. */
  hidden_at?: string | null;
  /** Bumped by POST /me/sessions/revoke; tokens carry it as `sv`. 0 for new users (column default). */
  session_version?: number;
  /** Set by POST /admin/suspend: no sign-in, no sessions. Never in UserJson. */
  suspended_at?: string | null;
};

export type UserJson = {
  id: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
};

/** The signed-in user's own view: a User plus their private email. Never use it for other people. */
export type MeJson = UserJson & { email: string | null };

export const HANDLE_PATTERN = /^[a-z0-9_.]{3,30}$/;

export const getUserById = (db: D1Database, id: string) =>
  db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();

export const getUserByAppleSub = (db: D1Database, sub: string) =>
  db.prepare("SELECT * FROM users WHERE apple_sub = ?").bind(sub).first<UserRow>();

export const getUserByHandle = (db: D1Database, handle: string) =>
  db.prepare("SELECT * FROM users WHERE handle = ?").bind(handle).first<UserRow>();

const randomHandle = () => `user_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;

export async function createUser(
  db: D1Database,
  input: { appleSub: string | null; handle?: string; displayName?: string | null; email?: string },
): Promise<UserRow> {
  const row: UserRow = {
    id: crypto.randomUUID(),
    apple_sub: input.appleSub,
    handle: input.handle ?? randomHandle(),
    display_name: input.displayName ?? null,
    avatar_key: null,
    created_at: new Date().toISOString(),
    apple_refresh_token: null,
    email: input.email ?? null,
  };
  try {
    await db
      .prepare(
        "INSERT INTO users (id, apple_sub, handle, display_name, avatar_key, created_at, email) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(row.id, row.apple_sub, row.handle, row.display_name, row.avatar_key, row.created_at, row.email)
      .run();
  } catch (err) {
    throw handleConflict(err);
  }
  return row;
}

const handleConflict = (err: unknown) => {
  const text = String(err);
  if (text.includes("UNIQUE constraint failed: users.handle")) {
    return new ApiError(409, "That handle is taken.", [{ path: "handle", message: "That handle is taken." }]);
  }
  if (text.includes("UNIQUE constraint failed: users.email")) {
    return new ApiError(409, "That email already has an account.", [{ path: "email", message: "That email already has an account." }]);
  }
  return err;
};

export const getUserByEmail = (db: D1Database, email: string) =>
  db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<UserRow>();

export const setAppleRefreshToken = (db: D1Database, id: string, sealed: string | null) =>
  db.prepare("UPDATE users SET apple_refresh_token = ? WHERE id = ?").bind(sealed, id).run();

/**
 * Changes the handle, display name and/or avatar key. `null` clears a display name or avatar.
 * Throws 409 if the handle is taken.
 */
export async function updateUserProfile(
  db: D1Database,
  id: string,
  changes: { handle?: string; displayName?: string | null; avatarKey?: string | null },
): Promise<void> {
  const sets: string[] = [];
  const values: (string | null)[] = [];
  if (changes.handle !== undefined) {
    sets.push("handle = ?");
    values.push(changes.handle);
  }
  if (changes.displayName !== undefined) {
    sets.push("display_name = ?");
    values.push(changes.displayName);
  }
  if (changes.avatarKey !== undefined) {
    sets.push("avatar_key = ?");
    values.push(changes.avatarKey);
  }
  if (sets.length === 0) return;
  try {
    await db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...values, id).run();
  } catch (err) {
    throw handleConflict(err);
  }
}

export const toUserJson = (row: UserRow, avatarUrl: string | null): UserJson => ({
  id: row.id,
  handle: row.handle,
  displayName: row.display_name,
  avatarUrl,
  createdAt: row.created_at,
});

/** Only for the caller themselves: GET/PATCH /me and the session response. Public users go through toUserJson. */
export const toMeJson = (row: UserRow, avatarUrl: string | null): MeJson => ({
  ...toUserJson(row, avatarUrl),
  email: row.email,
});

/**
 * Deletes the user row. ON DELETE CASCADE removes their outfits, items, outfit_items,
 * follows (both directions), likes, comments and saves, plus other users' likes, comments
 * and saves on their outfits. email_codes is keyed by address, not user, so a pending code
 * for their email is deleted in the same batch; the address is then free to sign up again.
 */
export const deleteUserRows = (db: D1Database, id: string, email: string | null) =>
  db.batch([
    db.prepare("DELETE FROM users WHERE id = ?").bind(id),
    ...(email ? [db.prepare("DELETE FROM email_codes WHERE email = ?").bind(email)] : []),
  ]);
