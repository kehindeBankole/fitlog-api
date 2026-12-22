import { Hono } from "hono";
import { rateLimit } from "../lib/rate-limit";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { ownedItemIds } from "../lib/items";
import { decodeCursor } from "../lib/cursor";
import { getOutfit, listOutfits, outfitsToJson, outfitToJson, type OutfitRow } from "../lib/outfits";
import { assertKeysUnused, assertOwnedKeys, idParam, objectKey } from "../lib/params";
import { deleteObjects } from "../lib/storage";
import { parseJson, parseQuery } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const itemIds = z.array(z.uuid()).max(50);

const fields = {
  wornOn: z.iso.date(),
  photoKey: objectKey.nullable().optional(),
  cutoutKey: objectKey.nullable().optional(),
  tempC: z.number().min(-90).max(70).nullable().optional(),
  conditions: optionalText(60),
  activity: optionalText(60),
  note: optionalText(1000),
  isPublic: z.boolean().optional(),
};

const createBody = z.object({
  /** Optional client-generated UUID, so offline-created outfits sync idempotently. */
  id: z.uuid().optional(),
  ...fields,
  itemIds: itemIds.optional(),
});

const patchBody = z
  .object(fields)
  .partial()
  .refine((b) => Object.keys(b).length > 0, "No fields to update");

const linkBody = z.object({ itemIds: itemIds.min(1) });

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});

async function ownedOutfit(c: AppContext): Promise<OutfitRow> {
  const id = idParam(c.req.param("id")!, "Outfit");
  const outfit = await getOutfit(c.env.DB, id);
  // Owner only. 404, not 403, so other users' outfit ids (public or private) are not revealed.
  if (!outfit || outfit.user_id !== c.get("userId")) throw notFound("Outfit not found");
  return outfit;
}

/** Normalises item ids and checks they all belong to the current user. */
async function ownedItemsOrThrow(c: AppContext, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.map((i) => i.toLowerCase()))];
  const owned = await ownedItemIds(c.env.DB, c.get("userId"), unique);
  const missing = unique.filter((id) => !owned.has(id));
  if (missing.length) {
    throw badRequest("Invalid request body", missing.map((id) => ({ path: "itemIds", message: `Unknown item ${id}` })));
  }
  return unique;
}

const linkStatements = (c: AppContext, outfitId: string, itemIds: string[]) => {
  const stmt = c.env.DB.prepare("INSERT OR IGNORE INTO outfit_items (outfit_id, item_id) VALUES (?, ?)");
  return itemIds.map((id) => stmt.bind(outfitId, id));
};

export const outfits = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/", async (c) => {
    const query = parseQuery(c, listQuery);
    const cursor = query.cursor ? decodeCursor(query.cursor, 3) : null;
    if (query.cursor && !cursor) throw badRequest("Invalid cursor");
    const { page, nextCursor } = await listOutfits(c.env.DB, c.get("userId"), query.limit, cursor);
    return c.json({ outfits: await outfitsToJson(c, page), nextCursor });
  })
  .post("/", rateLimit("WRITE_LIMITER"), async (c) => {
    const userId = c.get("userId");
    const body = await parseJson(c, createBody);
    assertOwnedKeys(userId, { photoKey: body.photoKey, cutoutKey: body.cutoutKey });

    const id = body.id?.toLowerCase() ?? crypto.randomUUID();
    const existing = await getOutfit(c.env.DB, id);
    if (existing) {
      if (existing.user_id !== userId) throw new ApiError(409, "Outfit id already in use");
      return c.json(await outfitToJson(c, existing), 200);
    }
    await assertKeysUnused(c.env.DB, userId, id, { photoKey: body.photoKey, cutoutKey: body.cutoutKey });

    const now = new Date().toISOString();
    const row: OutfitRow = {
      id,
      user_id: userId,
      worn_on: body.wornOn,
      photo_key: body.photoKey ?? null,
      cutout_key: body.cutoutKey ?? null,
      temp_c: body.tempC ?? null,
      conditions: body.conditions ?? null,
      activity: body.activity ?? null,
      note: body.note ?? null,
      is_public: body.isPublic ? 1 : 0,
      created_at: now,
      published_at: body.isPublic ? now : null,
    };
    // Check item ownership before writing anything, then write outfit + links in one batch.
    const linked = body.itemIds?.length ? await ownedItemsOrThrow(c, body.itemIds) : [];
    const insert = c.env.DB.prepare(
      `INSERT INTO outfits (id, user_id, worn_on, photo_key, cutout_key, temp_c, conditions, activity, note, is_public, created_at, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(row.id, row.user_id, row.worn_on, row.photo_key, row.cutout_key, row.temp_c, row.conditions, row.activity, row.note, row.is_public, row.created_at, row.published_at);
    await c.env.DB.batch([insert, ...linkStatements(c, row.id, linked)]);
    return c.json(await outfitToJson(c, row), 201);
  })
  .get("/:id", async (c) => c.json(await outfitToJson(c, await ownedOutfit(c))))
  .patch("/:id", rateLimit("WRITE_LIMITER"), async (c) => {
    const outfit = await ownedOutfit(c);
    const body = await parseJson(c, patchBody);
    assertOwnedKeys(c.get("userId"), { photoKey: body.photoKey, cutoutKey: body.cutoutKey });
    await assertKeysUnused(c.env.DB, c.get("userId"), outfit.id, { photoKey: body.photoKey, cutoutKey: body.cutoutKey });

    const pick = <T,>(value: T | undefined, current: T) => (value !== undefined ? value : current);
    const updated: OutfitRow = {
      ...outfit,
      worn_on: pick(body.wornOn, outfit.worn_on),
      photo_key: pick(body.photoKey, outfit.photo_key),
      cutout_key: pick(body.cutoutKey, outfit.cutout_key),
      temp_c: pick(body.tempC, outfit.temp_c),
      conditions: pick(body.conditions, outfit.conditions),
      activity: pick(body.activity, outfit.activity),
      note: pick(body.note, outfit.note),
      is_public: body.isPublic === undefined ? outfit.is_public : body.isPublic ? 1 : 0,
    };
    // Set on the first publish only; kept if it goes private and public again.
    if (updated.is_public === 1 && !updated.published_at) updated.published_at = new Date().toISOString();
    await c.env.DB.prepare(
      `UPDATE outfits SET worn_on = ?, photo_key = ?, cutout_key = ?, temp_c = ?, conditions = ?, activity = ?, note = ?, is_public = ?, published_at = ?
       WHERE id = ?`,
    )
      .bind(updated.worn_on, updated.photo_key, updated.cutout_key, updated.temp_c, updated.conditions, updated.activity, updated.note, updated.is_public, updated.published_at, outfit.id)
      .run();

    const replaced = [outfit.photo_key, outfit.cutout_key].filter(
      (k) => k && k !== updated.photo_key && k !== updated.cutout_key,
    );
    if (replaced.length) c.executionCtx.waitUntil(deleteObjects(c.env, replaced));
    return c.json(await outfitToJson(c, updated));
  })
  .delete("/:id", rateLimit("WRITE_LIMITER"), async (c) => {
    const outfit = await ownedOutfit(c);
    // outfit_items, likes and comments go with it (ON DELETE CASCADE). Closet items stay.
    await c.env.DB.prepare("DELETE FROM outfits WHERE id = ?").bind(outfit.id).run();
    await deleteObjects(c.env, [outfit.photo_key, outfit.cutout_key]);
    return c.body(null, 204);
  })
  .post("/:id/items", rateLimit("WRITE_LIMITER"), async (c) => {
    const outfit = await ownedOutfit(c);
    const body = await parseJson(c, linkBody);
    await c.env.DB.batch(linkStatements(c, outfit.id, await ownedItemsOrThrow(c, body.itemIds)));
    return c.json(await outfitToJson(c, outfit));
  })
  .delete("/:id/items/:itemId", rateLimit("WRITE_LIMITER"), async (c) => {
    const outfit = await ownedOutfit(c);
    const itemId = idParam(c.req.param("itemId")!, "Item");
    await c.env.DB.prepare("DELETE FROM outfit_items WHERE outfit_id = ? AND item_id = ?").bind(outfit.id, itemId).run();
    return c.json(await outfitToJson(c, outfit));
  });
