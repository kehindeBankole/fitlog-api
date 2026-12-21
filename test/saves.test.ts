import { describe, expect, it } from "vitest";
import { api, signIn, type Json } from "./helpers";

const outfit = (token: string, isPublic: boolean, wornOn = "2026-12-01") =>
  api("POST", "/outfits", { token, body: { wornOn, isPublic } }).then((r) => r.json as Json);

describe("saves", () => {
  it("saves and unsaves a public outfit, idempotently, and shows it in feed and entry", async () => {
    const [alice, bob] = [await signIn("alice"), await signIn("bob")];
    const o = await outfit(alice.token, true);
    await api("POST", `/users/${alice.user.id}/follow`, { token: bob.token });

    expect((await api("POST", `/outfits/${o.id}/save`, { token: bob.token })).json).toEqual({ savedByMe: true });
    expect((await api("POST", `/outfits/${o.id}/save`, { token: bob.token })).status).toBe(200);

    const feed = await api("GET", "/feed", { token: bob.token });
    expect(feed.json.entries[0]).toMatchObject({ outfit: { id: o.id }, savedByMe: true });
    const entry = await api("GET", `/outfits/${o.id}/entry`, { token: bob.token });
    expect(entry.json).toMatchObject({ outfit: { id: o.id }, author: { id: alice.user.id }, savedByMe: true, likeCount: 0 });
    // Saves are private: the owner's view doesn't show Bob's save.
    expect((await api("GET", `/outfits/${o.id}/entry`, { token: alice.token })).json.savedByMe).toBe(false);

    expect((await api("DELETE", `/outfits/${o.id}/save`, { token: bob.token })).json).toEqual({ savedByMe: false });
    expect((await api("GET", "/me/saves", { token: bob.token })).json.entries).toEqual([]);
  });

  it("can't save or see a private outfit of someone else (404), but can save my own", async () => {
    const [alice, bob] = [await signIn("alice"), await signIn("bob")];
    const secret = await outfit(alice.token, false);
    for (const [m, p] of [["POST", "save"], ["DELETE", "save"], ["GET", "entry"]] as const) {
      expect((await api(m, `/outfits/${secret.id}/${p}`, { token: bob.token })).status).toBe(404);
    }
    expect((await api("POST", `/outfits/${crypto.randomUUID()}/save`, { token: bob.token })).status).toBe(404);
    expect((await api("POST", `/outfits/${secret.id}/save`, { token: alice.token })).status).toBe(200);
    expect((await api("GET", `/outfits/${secret.id}/entry`, { token: alice.token })).json).toMatchObject({ savedByMe: true, publishedAt: null });
  });

  it("lists my saves newest first with a cursor, hiding outfits that went private until they're public again", async () => {
    const [alice, bob] = [await signIn("alice"), await signIn("bob")];
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const o = await outfit(alice.token, true, `2026-12-0${i + 1}`);
      ids.push(o.id);
      await api("POST", `/outfits/${o.id}/save`, { token: bob.token });
      await new Promise((r) => setTimeout(r, 5)); // distinct created_at
    }

    const first = await api("GET", "/me/saves?limit=2", { token: bob.token });
    expect(first.json.entries.map((e: Json) => e.outfit.id)).toEqual([ids[2], ids[1]]);
    expect(first.json.entries[0]).toMatchObject({ savedByMe: true, author: { id: alice.user.id } });
    expect(typeof first.json.entries[0].savedAt).toBe("string");
    const second = await api("GET", `/me/saves?limit=2&cursor=${first.json.nextCursor}`, { token: bob.token });
    expect(second.json.entries.map((e: Json) => e.outfit.id)).toEqual([ids[0]]);
    expect(second.json.nextCursor).toBeNull();

    await api("PATCH", `/outfits/${ids[1]}`, { token: alice.token, body: { isPublic: false } });
    const hidden = await api("GET", "/me/saves", { token: bob.token });
    expect(hidden.json.entries.map((e: Json) => e.outfit.id)).toEqual([ids[2], ids[0]]);
    // A stale bookmark can still be removed while the outfit is private.
    expect((await api("DELETE", `/outfits/${ids[1]}/save`, { token: bob.token })).status).toBe(200);
    await api("PATCH", `/outfits/${ids[1]}`, { token: alice.token, body: { isPublic: true } });
    expect((await api("GET", "/me/saves", { token: bob.token })).json.entries).toHaveLength(2);

    expect((await api("GET", "/me/saves?cursor=nope", { token: bob.token })).status).toBe(400);
    expect((await api("GET", "/me/saves")).status).toBe(401);
  });

  it("goes away with the outfit and with either account", async () => {
    const [alice, bob] = [await signIn("alice"), await signIn("bob")];
    const a = await outfit(alice.token, true);
    const b = await outfit(alice.token, true);
    await api("POST", `/outfits/${a.id}/save`, { token: bob.token });
    await api("POST", `/outfits/${b.id}/save`, { token: bob.token });
    await api("DELETE", `/outfits/${a.id}`, { token: alice.token });
    expect((await api("GET", "/me/saves", { token: bob.token })).json.entries.map((e: Json) => e.outfit.id)).toEqual([b.id]);
    await api("DELETE", "/me", { token: alice.token });
    expect((await api("GET", "/me/saves", { token: bob.token })).json.entries).toEqual([]);
  });
});
