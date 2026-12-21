import type { AppContext } from "../types";
import { maybeSignedUrl } from "./storage";

export const CATEGORIES = ["top", "bottom", "outerwear", "shoes", "bag", "accessory"] as const;
export type Category = (typeof CATEGORIES)[number];

export type ItemRow = {
  id: string;
  user_id: string;
  name: string;
  category: Category;
  colour: string | null;
  brand: string | null;
  image_key: string | null;
};

export type ItemJson = {
  id: string;
  name: string;
  category: Category;
  colour: string | null;
  brand: string | null;
  imageUrl: string | null;
};

export const toItemJson = async (c: AppContext, row: ItemRow): Promise<ItemJson> => ({
  id: row.id,
  name: row.name,
  category: row.category,
  colour: row.colour,
  brand: row.brand,
  imageUrl: await maybeSignedUrl(c, row.image_key),
});

export const getItem = (db: D1Database, id: string) =>
  db.prepare("SELECT * FROM items WHERE id = ?").bind(id).first<ItemRow>();

export async function listItems(db: D1Database, userId: string, category?: Category) {
  const stmt = category
    ? db.prepare("SELECT * FROM items WHERE user_id = ? AND category = ? ORDER BY name COLLATE NOCASE, id").bind(userId, category)
    : db.prepare("SELECT * FROM items WHERE user_id = ? ORDER BY category, name COLLATE NOCASE, id").bind(userId);
  return (await stmt.all<ItemRow>()).results;
}

/** Returns the subset of `ids` that exist and belong to `userId`. */
export async function ownedItemIds(db: D1Database, userId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const placeholders = ids.map(() => "?").join(",");
  const { results } = await db
    .prepare(`SELECT id FROM items WHERE user_id = ? AND id IN (${placeholders})`)
    .bind(userId, ...ids)
    .all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/** Items linked to each outfit, keyed by outfit id. */
export async function itemsForOutfits(db: D1Database, outfitIds: string[]): Promise<Map<string, ItemRow[]>> {
  const map = new Map<string, ItemRow[]>(outfitIds.map((id) => [id, []]));
  if (!outfitIds.length) return map;
  const placeholders = outfitIds.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT oi.outfit_id, i.* FROM outfit_items oi JOIN items i ON i.id = oi.item_id
       WHERE oi.outfit_id IN (${placeholders}) ORDER BY i.category, i.name COLLATE NOCASE`,
    )
    .bind(...outfitIds)
    .all<ItemRow & { outfit_id: string }>();
  for (const { outfit_id, ...item } of results) map.get(outfit_id)?.push(item);
  return map;
}
