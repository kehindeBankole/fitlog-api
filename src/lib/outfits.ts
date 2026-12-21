import type { AppContext } from "../types";
import { itemsForOutfits, toItemJson, type ItemJson, type ItemRow } from "./items";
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

// Pagination cursor: opaque base64 of the last row's sort key (worn_on, created_at, id).
type Cursor = { w: string; c: string; i: string };

export const encodeCursor = (r: OutfitRow) => btoa(JSON.stringify({ w: r.worn_on, c: r.created_at, i: r.id } satisfies Cursor));

export function decodeCursor(s: string): Cursor | null {
  try {
    const v = JSON.parse(atob(s));
    return typeof v?.w === "string" && typeof v?.c === "string" && typeof v?.i === "string" ? v : null;
  } catch {
    return null;
  }
}

/** My outfits, newest first (by date worn, then creation time). */
export async function listOutfits(db: D1Database, userId: string, limit: number, after: Cursor | null) {
  const base = "SELECT * FROM outfits WHERE user_id = ?";
  const order = "ORDER BY worn_on DESC, created_at DESC, id DESC LIMIT ?";
  const stmt = after
    ? db
        .prepare(`${base} AND (worn_on, created_at, id) < (?, ?, ?) ${order}`)
        .bind(userId, after.w, after.c, after.i, limit + 1)
    : db.prepare(`${base} ${order}`).bind(userId, limit + 1);
  const { results } = await stmt.all<OutfitRow>();
  const page = results.slice(0, limit);
  return { rows: page, nextCursor: results.length > limit ? encodeCursor(page[page.length - 1]!) : null };
}
