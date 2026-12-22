import type { AppContext } from "../types";
import { itemsForOutfits, toItemJson, type ItemJson, type ItemRow } from "./items";
import { paginate } from "./cursor";
import { maybeSignedUrl } from "./storage";

export type OutfitRow = {
  id: string;
  user_id: string;
  worn_on: string;
  cutout_key: string | null;
  photo_key: string | null;
  temp_c: number | null;
  conditions: string | null;
  activity: string | null;
  note: string | null;
  is_public: number;
  created_at: string;
  /** First time the outfit was made public; never cleared. Not part of Outfit JSON. */
  published_at: string | null;
  /** Set when reports hid it (src/lib/moderation.ts). Not part of Outfit JSON. */
  hidden_at?: string | null;
};

export type OutfitJson = {
  id: string;
  wornOn: string;
  photoUrl: string | null;
  cutoutUrl: string | null;
  tempC: number | null;
  conditions: string | null;
  activity: string | null;
  note: string | null;
  isPublic: boolean;
  createdAt: string;
  items: ItemJson[];
};

export const getOutfit = (db: D1Database, id: string) =>
  db.prepare("SELECT * FROM outfits WHERE id = ?").bind(id).first<OutfitRow>();

const toOutfitJson = async (c: AppContext, row: OutfitRow, items: ItemRow[]): Promise<OutfitJson> => {
  const [photoUrl, cutoutUrl, itemJson] = await Promise.all([
    maybeSignedUrl(c, row.photo_key),
    maybeSignedUrl(c, row.cutout_key),
    Promise.all(items.map((i) => toItemJson(c, i))),
  ]);
  return {
    id: row.id,
    wornOn: row.worn_on,
    photoUrl,
    cutoutUrl,
    tempC: row.temp_c,
    conditions: row.conditions,
    activity: row.activity,
    note: row.note,
    isPublic: row.is_public === 1,
    createdAt: row.created_at,
    items: itemJson,
  };
};

/** Maps rows to JSON with their items, using one query for all items. */
export async function outfitsToJson(c: AppContext, rows: OutfitRow[]): Promise<OutfitJson[]> {
  const items = await itemsForOutfits(c.env.DB, rows.map((r) => r.id));
  return Promise.all(rows.map((r) => toOutfitJson(c, r, items.get(r.id) ?? [])));
}

export const outfitToJson = async (c: AppContext, row: OutfitRow) => (await outfitsToJson(c, [row]))[0]!;

/**
 * A user's outfits, newest first (by date worn, then creation time). `after` is a decoded cursor.
 * `publicOnly` for someone else's profile.
 */
/** A user's outfits, newest worn first. `publicOnly` (someone else's grid) also leaves out outfits hidden by reports. */
export async function listOutfits(db: D1Database, userId: string, limit: number, after: string[] | null, publicOnly = false) {
  const base = `SELECT * FROM outfits WHERE user_id = ?${publicOnly ? " AND is_public = 1 AND hidden_at IS NULL" : ""}`;
  const order = "ORDER BY worn_on DESC, created_at DESC, id DESC LIMIT ?";
  const stmt = after
    ? db.prepare(`${base} AND (worn_on, created_at, id) < (?, ?, ?) ${order}`).bind(userId, ...after, limit + 1)
    : db.prepare(`${base} ${order}`).bind(userId, limit + 1);
  const { results } = await stmt.all<OutfitRow>();
  return paginate(results, limit, (r) => [r.worn_on, r.created_at, r.id]);
}
