import { Hono } from "hono";
import { rateLimit } from "../lib/rate-limit";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { ApiError, notFound } from "../lib/errors";
import { CATEGORIES, getItem, listItems, toItemJson, type ItemRow } from "../lib/items";
import { assertKeysUnused, assertOwnedKeys, idParam, objectKey } from "../lib/params";
import { deleteObjects } from "../lib/storage";
import { parseJson, parseQuery } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();

const createBody = z.object({
  /** Optional client-generated UUID, so offline-created items sync idempotently. */
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(80),
  category: z.enum(CATEGORIES),
  colour: optionalText(40),
  brand: optionalText(80),
  imageKey: objectKey.nullable().optional(),
});

const patchBody = createBody.omit({ id: true }).partial().refine((b) => Object.keys(b).length > 0, "No fields to update");

const listQuery = z.object({ category: z.enum(CATEGORIES).optional() });

async function ownedItem(c: AppContext): Promise<ItemRow> {
  const id = idParam(c.req.param("id")!, "Item");
  const item = await getItem(c.env.DB, id);
  // 404, not 403, so other users' item ids are not revealed.
  if (!item || item.user_id !== c.get("userId")) throw notFound("Item not found");
  return item;
}

export const items = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/", async (c) => {
    const { category } = parseQuery(c, listQuery);
    const rows = await listItems(c.env.DB, c.get("userId"), category);
    return c.json({ items: await Promise.all(rows.map((r) => toItemJson(c, r))) });
  })
  .post("/", rateLimit("WRITE_LIMITER"), async (c) => {
    const userId = c.get("userId");
    const body = await parseJson(c, createBody);
    assertOwnedKeys(userId, { imageKey: body.imageKey });

    const id = body.id?.toLowerCase() ?? crypto.randomUUID();
    const existing = await getItem(c.env.DB, id);
    if (existing) {
      if (existing.user_id !== userId) throw new ApiError(409, "Item id already in use");
      return c.json(await toItemJson(c, existing), 200);
    }
    await assertKeysUnused(c.env.DB, userId, id, { imageKey: body.imageKey });

    const row: ItemRow = {
      id,
      user_id: userId,
      name: body.name,
      category: body.category,
      colour: body.colour ?? null,
      brand: body.brand ?? null,
      image_key: body.imageKey ?? null,
    };
    await c.env.DB.prepare(
      "INSERT INTO items (id, user_id, name, category, colour, brand, image_key) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(row.id, row.user_id, row.name, row.category, row.colour, row.brand, row.image_key)
      .run();
    return c.json(await toItemJson(c, row), 201);
  })
  .get("/:id", async (c) => c.json(await toItemJson(c, await ownedItem(c))))
  .patch("/:id", rateLimit("WRITE_LIMITER"), async (c) => {
    const item = await ownedItem(c);
    const body = await parseJson(c, patchBody);
    assertOwnedKeys(c.get("userId"), { imageKey: body.imageKey });
    await assertKeysUnused(c.env.DB, c.get("userId"), item.id, { imageKey: body.imageKey });

    const updated: ItemRow = {
      ...item,
      name: body.name ?? item.name,
      category: body.category ?? item.category,
      colour: body.colour !== undefined ? body.colour : item.colour,
      brand: body.brand !== undefined ? body.brand : item.brand,
      image_key: body.imageKey !== undefined ? body.imageKey : item.image_key,
    };
    await c.env.DB.prepare("UPDATE items SET name = ?, category = ?, colour = ?, brand = ?, image_key = ? WHERE id = ?")
      .bind(updated.name, updated.category, updated.colour, updated.brand, updated.image_key, item.id)
      .run();
    if (item.image_key && item.image_key !== updated.image_key) {
      c.executionCtx.waitUntil(deleteObjects(c.env, [item.image_key]));
    }
    return c.json(await toItemJson(c, updated));
  })
  .delete("/:id", rateLimit("WRITE_LIMITER"), async (c) => {
    const item = await ownedItem(c);
    // outfit_items rows go with it (ON DELETE CASCADE).
    await c.env.DB.prepare("DELETE FROM items WHERE id = ?").bind(item.id).run();
    await deleteObjects(c.env, [item.image_key]);
    return c.body(null, 204);
  });
