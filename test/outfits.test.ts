import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { api, signIn, uploadSlots, type Json } from "./helpers";

type Session = Awaited<ReturnType<typeof signIn>>;

async function putObject(url: string, body: string) {
  const { exports } = await import("cloudflare:workers");
  return exports.default.fetch(new Request(url, { method: "PUT", body, headers: { "Content-Type": "image/png" } }));
}

describe("outfit CRUD", () => {
  let alice: Session;
  let bob: Session;
  let tee: Json;

  beforeAll(async () => {
    alice = await signIn("alice");
    bob = await signIn("bob");
    tee = (await api("POST", "/items", { token: alice.token, body: { name: "White tee", category: "top", colour: "white" } })).json;
  });

  it("creates, reads, lists, updates and deletes an outfit", async () => {
    const slots = await uploadSlots(alice.token);
    expect((await putObject(slots.cutout.uploadUrl, "cutout-bytes")).status).toBe(200);

    const created = await api("POST", "/outfits", {
      token: alice.token,
      body: {
        wornOn: "2026-12-20",
        photoKey: slots.photo.key,
        cutoutKey: slots.cutout.key,
        tempC: 6.5,
        conditions: "rain",
        activity: "work",
        itemIds: [tee.id],
      },
    });
    expect(created.status).toBe(201);
    const outfit = created.json;
    expect(Object.keys(outfit).sort()).toEqual(
      ["activity", "conditions", "createdAt", "cutoutUrl", "id", "isPublic", "items", "note", "photoUrl", "tempC", "wornOn"].sort(),
    );
    expect(outfit).toMatchObject({ wornOn: "2026-12-20", tempC: 6.5, isPublic: false, note: null, items: [tee] });
    expect(outfit.cutoutUrl).toMatch(/^http.*sig=/);

    // Signed GET URL serves the uploaded bytes.
    const { exports } = await import("cloudflare:workers");
    expect(new TextDecoder().decode(await (await exports.default.fetch(outfit.cutoutUrl)).arrayBuffer())).toBe("cutout-bytes");

    expect((await api("GET", `/outfits/${outfit.id}`, { token: alice.token })).json.id).toBe(outfit.id);
    const list = await api("GET", "/outfits", { token: alice.token });
    expect(list.json.outfits.map((o: Json) => o.id)).toContain(outfit.id);

    const patched = await api("PATCH", `/outfits/${outfit.id}`, { token: alice.token, body: { note: "cosy", isPublic: true } });
    expect(patched.status).toBe(200);
    expect(patched.json).toMatchObject({ note: "cosy", isPublic: true, conditions: "rain" });

    expect((await api("DELETE", `/outfits/${outfit.id}`, { token: alice.token })).status).toBe(204);
    expect((await api("GET", `/outfits/${outfit.id}`, { token: alice.token })).status).toBe(404);
    expect(await env.BUCKET.get(slots.cutout.key)).toBeNull();
    // The closet item outlives the outfit.
    expect((await api("GET", `/items/${tee.id}`, { token: alice.token })).status).toBe(200);
  });

  it("lists newest first and paginates with a cursor", async () => {
    const u = await signIn("pager");
    for (const day of ["2026-12-01", "2026-12-03", "2026-12-02"]) {
      await api("POST", "/outfits", { token: u.token, body: { wornOn: day } });
    }
    const p1 = await api("GET", "/outfits?limit=2", { token: u.token });
    expect(p1.json.outfits.map((o: Json) => o.wornOn)).toEqual(["2026-12-03", "2026-12-02"]);
    expect(p1.json.nextCursor).toBeTypeOf("string");
    const p2 = await api("GET", `/outfits?limit=2&cursor=${encodeURIComponent(p1.json.nextCursor)}`, { token: u.token });
    expect(p2.json.outfits.map((o: Json) => o.wornOn)).toEqual(["2026-12-01"]);
    expect(p2.json.nextCursor).toBeNull();
  });

  it("is idempotent for a client-supplied id", async () => {
    const id = crypto.randomUUID();
    const first = await api("POST", "/outfits", { token: alice.token, body: { id, wornOn: "2026-12-10" } });
    const again = await api("POST", "/outfits", { token: alice.token, body: { id, wornOn: "2026-12-10" } });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.json.id).toBe(id);
    // Bob cannot claim Alice's id.
    expect((await api("POST", "/outfits", { token: bob.token, body: { id, wornOn: "2026-12-10" } })).status).toBe(409);
  });

  it("links and unlinks items", async () => {
    const o = (await api("POST", "/outfits", { token: alice.token, body: { wornOn: "2026-12-11" } })).json;
    const linked = await api("POST", `/outfits/${o.id}/items`, { token: alice.token, body: { itemIds: [tee.id, tee.id] } });
    expect(linked.status).toBe(200);
    expect(linked.json.items.map((i: Json) => i.id)).toEqual([tee.id]);
    const unlinked = await api("DELETE", `/outfits/${o.id}/items/${tee.id}`, { token: alice.token });
    expect(unlinked.json.items).toEqual([]);
  });
});

describe("outfit ownership", () => {
  let alice: Session;
  let bob: Session;
  let privateOutfit: Json;
  let publicOutfit: Json;

  beforeAll(async () => {
    alice = await signIn("alice");
    bob = await signIn("bob");
    privateOutfit = (await api("POST", "/outfits", { token: alice.token, body: { wornOn: "2026-12-21", note: "secret" } })).json;
    publicOutfit = (await api("POST", "/outfits", { token: alice.token, body: { wornOn: "2026-12-21", isPublic: true } })).json;
  });

  it("user B cannot read user A's private outfit", async () => {
    const res = await api("GET", `/outfits/${privateOutfit.id}`, { token: bob.token });
    expect(res.status).toBe(404);
    expect(res.json).toEqual({ error: "Outfit not found" });
  });

  it("user B cannot read A's public outfit through /outfits/:id either (owner only until the feed ships)", async () => {
    expect((await api("GET", `/outfits/${publicOutfit.id}`, { token: bob.token })).status).toBe(404);
  });

  it("user B cannot update, delete or link items to A's outfit", async () => {
    expect((await api("PATCH", `/outfits/${privateOutfit.id}`, { token: bob.token, body: { note: "pwned" } })).status).toBe(404);
    expect((await api("DELETE", `/outfits/${privateOutfit.id}`, { token: bob.token })).status).toBe(404);
    const bobItem = (await api("POST", "/items", { token: bob.token, body: { name: "Cap", category: "accessory" } })).json;
    expect((await api("POST", `/outfits/${privateOutfit.id}/items`, { token: bob.token, body: { itemIds: [bobItem.id] } })).status).toBe(404);

    const still = await api("GET", `/outfits/${privateOutfit.id}`, { token: alice.token });
    expect(still.json).toMatchObject({ note: "secret", items: [] });
  });

  it("user B's list does not include A's outfits", async () => {
    const res = await api("GET", "/outfits", { token: bob.token });
    expect(res.json.outfits).toEqual([]);
  });

  it("A cannot link B's items or use B's upload keys", async () => {
    const bobItem = (await api("POST", "/items", { token: bob.token, body: { name: "Boots", category: "shoes" } })).json;
    const link = await api("POST", `/outfits/${privateOutfit.id}/items`, { token: alice.token, body: { itemIds: [bobItem.id] } });
    expect(link.status).toBe(400);

    const bobSlots = await uploadSlots(bob.token);
    const steal = await api("POST", "/outfits", { token: alice.token, body: { wornOn: "2026-12-21", photoKey: bobSlots.photo.key } });
    expect(steal.status).toBe(400);
    expect(steal.json.details).toEqual([{ path: "photoKey", message: "Unknown upload key" }]);
  });

  it("items are owner only too", async () => {
    const aliceItem = (await api("POST", "/items", { token: alice.token, body: { name: "Coat", category: "outerwear" } })).json;
    expect((await api("GET", `/items/${aliceItem.id}`, { token: bob.token })).status).toBe(404);
    expect((await api("PATCH", `/items/${aliceItem.id}`, { token: bob.token, body: { name: "x" } })).status).toBe(404);
    expect((await api("DELETE", `/items/${aliceItem.id}`, { token: bob.token })).status).toBe(404);
    expect((await api("GET", "/items", { token: bob.token })).json.items.map((i: Json) => i.id)).not.toContain(aliceItem.id);
  });
});
