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
      env.DB.prepare("INSERT INTO comments (id, outfit_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), bobOutfit.id, aliceId, "nice", now),
      env.DB.prepare("INSERT INTO comments (id, outfit_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), outfit.id, bobId, "love it", now),
    ]);
    expect((await api("POST", `/outfits/${outfit.id}/save`, { token: bob.token })).status).toBe(200);
    await api("PATCH", `/outfits/${bobOutfit.id}`, { token: bob.token, body: { isPublic: true } });
    expect((await api("POST", `/outfits/${bobOutfit.id}/save`, { token: alice.token })).status).toBe(200);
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
    expect(await count("SELECT COUNT(*) AS n FROM saves WHERE user_id = ? OR outfit_id = ?", aliceId, outfit.id)).toBe(0);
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

describe("DELETE /me for an email account", () => {
  const ip = () => ({ "CF-Connecting-IP": `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  const start = (email: string) => api("POST", "/auth/email/start", { body: { email }, headers: ip() });
  const verify = (body: Record<string, unknown>) => api("POST", "/auth/email/verify", { body, headers: ip() });

  it("frees the email and handle, removes a pending code, and the same person can sign up again fresh", async () => {
    const email = `leaver.${crypto.randomUUID().slice(0, 8)}@example.com`;
    const handle = `leaver_${crypto.randomUUID().slice(0, 6)}`;
    const first = await verify({ email, code: (await start(email)).json.devCode, handle });
    expect(first.status).toBe(201);
    const outfit = (await api("POST", "/outfits", { token: first.json.token, body: { wornOn: "2026-12-22" } })).json;

    // A second code asked for and never used: its row holds the address.
    expect((await start(email)).json.isNewUser).toBe(false);
    expect(await count("SELECT COUNT(*) AS n FROM email_codes WHERE email = ?", email)).toBe(1);

    expect((await api("DELETE", "/me", { token: first.json.token })).status).toBe(204);
    expect(await count("SELECT COUNT(*) AS n FROM users WHERE email = ? OR handle = ?", email, handle)).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM email_codes WHERE email = ?", email)).toBe(0);
    expect((await api("GET", `/auth/handle-available?handle=${handle}`, { headers: ip() })).json.available).toBe(true);

    // Same email and handle: a brand-new account with nothing from the old one.
    const again = await start(email);
    expect(again.json.isNewUser).toBe(true);
    const second = await verify({ email, code: again.json.devCode, handle });
    expect(second.status).toBe(201);
    expect(second.json.user).toMatchObject({ handle, email });
    expect(second.json.user.id).not.toBe(first.json.user.id);
    expect((await api("GET", "/outfits", { token: second.json.token })).json.outfits).toEqual([]);
    expect((await api("GET", `/outfits/${outfit.id}`, { token: second.json.token })).status).toBe(404);
    expect((await api("GET", "/me", { token: first.json.token })).status).toBe(401);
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
