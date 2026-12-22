import { z } from "zod";
import { badRequest, notFound } from "./errors";
import { isOwnedKey } from "./storage";

const uuid = z.uuid();

/** Route ids are UUIDs; anything else cannot exist, so it is a 404. */
export function idParam(value: string, what: string): string {
  if (!uuid.safeParse(value).success) throw notFound(`${what} not found`);
  return value.toLowerCase();
}

type KeyField = "photoKey" | "cutoutKey" | "imageKey";

/**
 * Each field takes only the kind of slot POST /uploads made for it, and where it is stored.
 * An object belongs to one row: deleting or replacing that row deletes the object.
 */
const KEY_FIELDS: Record<KeyField, { suffix: RegExp; table: "outfits" | "items"; column: string }> = {
  photoKey: { suffix: /-photo\.jpg$/, table: "outfits", column: "photo_key" },
  cutoutKey: { suffix: /-cutout\.png$/, table: "outfits", column: "cutout_key" },
  imageKey: { suffix: /-item\d+\.png$/, table: "items", column: "image_key" },
};

const keyError = (path: string, message: string) => badRequest("Invalid request body", [{ path, message }]);

/** Object keys sent by the client must come from POST /uploads for this user, as the right kind of slot. */
export function assertOwnedKeys(userId: string, keys: Partial<Record<KeyField, string | null | undefined>>) {
  for (const [field, key] of Object.entries(keys) as [KeyField, string | null | undefined][]) {
    if (!key) continue;
    if (!isOwnedKey(userId, key)) throw keyError(field, "Unknown upload key");
    if (!KEY_FIELDS[field].suffix.test(key)) throw keyError(field, "Wrong kind of upload key");
  }
}

/** Refuses a key that another of the user's outfits or items already uses (`exceptId`: the row being written). */
export async function assertKeysUnused(
  db: D1Database,
  userId: string,
  exceptId: string,
  keys: Partial<Record<KeyField, string | null | undefined>>,
) {
  for (const [field, key] of Object.entries(keys) as [KeyField, string | null | undefined][]) {
    if (!key) continue;
    const { table, column } = KEY_FIELDS[field];
    const used = await db
      .prepare(`SELECT 1 FROM ${table} WHERE user_id = ?1 AND ${column} = ?2 AND id != ?3 LIMIT 1`)
      .bind(userId, key, exceptId)
      .first();
    if (used) throw keyError(field, "Upload key already used");
  }
}

export const objectKey = z.string().min(1).max(512);
