import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { deletePrefix } from "../src/lib/storage";
import { api, signIn, uploadSlots } from "./helpers";

const put = (url: string, body: string) =>
  exports.default.fetch(new Request(url, { method: "PUT", body, headers: { "Content-Type": "image/png" } }));

const count = async (sql: string, ...params: unknown[]) =>
  (await env.DB.prepare(sql).bind(...params).first<{ n: number }>("n")) ?? -1;

describe("DELETE /me", () => {
  it("deletes the user's rows and every R2 object, and leaves other users alone", async () => {
    const alice = await signIn("alice");
    const bob = await signIn("bob");
    const aliceId = alice.user.id as string;
    const bobId = bob.user.id as string;

    // Alice: outfit with photo + cutout, an item with a crop, plus an orphan upload never attached to anything.
    const slots = await uploadSlots(alice.token, 1);
    for (const s of [slots.photo, slots.cutout, slots.itemImages[0]]) expect((await put(s.uploadUrl, "x")).status).toBe(200);
    const orphan = await uploadSlots(alice.token);
    expect((await put(orphan.photo.uploadUrl, "x")).status).toBe(200);
    const item = (await api("POST", "/items", { token: alice.token, body: { name: "Tee", category: "top", imageKey: slots.itemImages[0].key } })).json;
    const outfit = (
      await api("POST", "/outfits", {
        token: alice.token,
        body: { wornOn: "2026-12-21", photoKey: slots.photo.key, cutoutKey: slots.cutout.key, itemIds: [item.id], isPublic: true },
      })
    ).json;

    // Social rows (P1 tables) both ways, inserted directly since those routes don't exist yet.
    const bobOutfit = (await api("POST", "/outfits", { token: bob.token, body: { wornOn: "2026-12-21" } })).json;
    const bobSlots = await uploadSlots(bob.token);
    expect((await put(bobSlots.photo.uploadUrl, "bob")).status).toBe(200);
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO follows VALUES (?, ?, ?)").bind(aliceId, bobId, now),
      env.DB.prepare("INSERT INTO follows VALUES (?, ?, ?)").bind(bobId, aliceId, now),
      env.DB.prepare("INSERT INTO likes VALUES (?, ?, ?)").bind(aliceId, bobOutfit.id, now),
      env.DB.prepare("INSERT INTO likes VALUES (?, ?, ?)").bind(bobId, outfit.id, now),
      env.DB.prepare("INSERT INTO comments VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), bobOutfit.id, aliceId, "nice", now),
      env.DB.prepare("INSERT INTO comments VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), outfit.id, bobId, "love it", now),
    ]);
    expect((await env.BUCKET.list({ prefix: `users/${aliceId}/` })).objects).toHaveLength(4);

    const res = await api("DELETE", "/me", { token: alice.token });
    expect(res.status).toBe(204);

    // Every row that references Alice is gone.
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE id = ?", aliceId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM outfits WHERE user_id = ?", aliceId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM items WHERE user_id = ?", aliceId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM outfit_items WHERE outfit_id = ? OR item_id = ?", outfit.id, item.id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM follows WHERE follower_id = ? OR followee_id = ?", aliceId, aliceId)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM likes WHERE user_id = ? OR outfit_id = ?", aliceId, outfit.id)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM comments WHERE user_id = ? OR outfit_id = ?", aliceId, outfit.id)).toBe(0);
    // Every object under users/<aliceId>/ is gone, including the orphan upload.
    expect((await env.BUCKET.list({ prefix: `users/${aliceId}/` })).objects).toHaveLength(0);

    // The old session no longer works.
    expect((await api("GET", "/me", { token: alice.token })).status).toBe(401);
    expect((await api("DELETE", "/me", { token: alice.token })).status).toBe(401);

    // Bob is untouched.
    expect((await api("GET", "/me", { token: bob.token })).status).toBe(200);
    expect((await api("GET", `/outfits/${bobOutfit.id}`, { token: bob.token })).status).toBe(200);
    expect(await env.BUCKET.head(bobSlots.photo.key)).not.toBeNull();
  });

  it("requires auth", async () => {
    expect((await api("DELETE", "/me")).status).toBe(401);
  });

  it("lets the same handle sign up again as a new account", async () => {
    const first = await api("POST", "/auth/dev", { body: { handle: "comeback_kid" } });
    await api("DELETE", "/me", { token: first.json.token });
    const second = await api("POST", "/auth/dev", { body: { handle: "comeback_kid" } });
    expect(second.status).toBe(201);
    expect(second.json.user.id).not.toBe(first.json.user.id);
  });
});

describe("deletePrefix", () => {
  it("pages through more than one list page", async () => {
    // A small page size exercises the cursor loop without writing 1000+ objects.
    const prefix = `users/${crypto.randomUUID()}/`;
    await Promise.all(Array.from({ length: 7 }, (_, i) => env.BUCKET.put(`${prefix}${i}.png`, "x")));
    await env.BUCKET.put("users/someone-else/keep.png", "x");
    expect(await deletePrefix(env, prefix, 3)).toBe(7);
    expect((await env.BUCKET.list({ prefix })).objects).toHaveLength(0);
    expect(await env.BUCKET.head("users/someone-else/keep.png")).not.toBeNull();
  });
});
