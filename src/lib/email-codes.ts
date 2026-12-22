/** Six-digit email sign-in codes: generated, stored as an HMAC, checked with limited attempts. */

export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
export const MAX_SENDS_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

type CodeRow = { email: string; code_hash: string; expires_at: string; attempts: number; sends: number; window_start: string };

/** Uniform 000000–999999 (rejection sampling, no modulo bias). */
export function generateCode(): string {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0]! >= limit);
  return String(buf[0]! % 1_000_000).padStart(6, "0");
}

async function hashCode(secret: string, email: string, code: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`email-code:${email}:${code}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const equal = (a: string, b: string) => {
  const [x, y] = [new TextEncoder().encode(a), new TextEncoder().encode(b)];
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
};

/**
 * Stores a fresh code for `email`, replacing any earlier one and resetting its attempts.
 * Returns null when this email already had MAX_SENDS_PER_HOUR codes in the last hour.
 */
export async function issueCode(db: D1Database, secret: string, email: string, now = Date.now()): Promise<string | null> {
  const existing = await db.prepare("SELECT * FROM email_codes WHERE email = ?").bind(email).first<CodeRow>();
  const windowOpen = existing && now - Date.parse(existing.window_start) < HOUR_MS;
  const sends = windowOpen ? existing.sends : 0;
  if (sends >= MAX_SENDS_PER_HOUR) return null;

  const code = generateCode();
  await db
    .prepare(
      `INSERT INTO email_codes (email, code_hash, expires_at, attempts, sends, window_start) VALUES (?1, ?2, ?3, 0, ?4, ?5)
       ON CONFLICT(email) DO UPDATE SET code_hash = ?2, expires_at = ?3, attempts = 0, sends = ?4, window_start = ?5`,
    )
    .bind(email, await hashCode(secret, email, code), new Date(now + CODE_TTL_MS).toISOString(), sends + 1,
      windowOpen ? existing.window_start : new Date(now).toISOString())
    .run();
  return code;
}

export type CodeCheck = "ok" | "wrong" | "expired" | "locked";

/**
 * Counts one attempt (atomically) and compares. "locked" after MAX_ATTEMPTS tries; "expired" when there
 * is no live code. A correct code is not consumed here: call consumeCode once the sign-in succeeded,
 * so a taken handle can be fixed and retried with the same code.
 */
export async function checkCode(db: D1Database, secret: string, email: string, code: string, now = Date.now()): Promise<CodeCheck> {
  const row = await db
    .prepare(
      `UPDATE email_codes SET attempts = attempts + 1
       WHERE email = ? AND attempts < ? AND expires_at > ? RETURNING code_hash, attempts`,
    )
    .bind(email, MAX_ATTEMPTS, new Date(now).toISOString())
    .first<{ code_hash: string; attempts: number }>();
  if (!row) {
    const live = await db.prepare("SELECT attempts, expires_at FROM email_codes WHERE email = ?").bind(email).first<CodeRow>();
    return live && Date.parse(live.expires_at) > now ? "locked" : "expired";
  }
  return equal(row.code_hash, await hashCode(secret, email, code)) ? "ok" : "wrong";
}

export const consumeCode = (db: D1Database, email: string) => db.prepare("DELETE FROM email_codes WHERE email = ?").bind(email).run();

/** Cron cleanup: codes whose hour-long send window and expiry have both passed. */
export const deleteStaleCodes = (db: D1Database, now = Date.now()) =>
  db
    .prepare("DELETE FROM email_codes WHERE expires_at < ?1 AND window_start < ?2")
    .bind(new Date(now).toISOString(), new Date(now - HOUR_MS).toISOString())
    .run();
