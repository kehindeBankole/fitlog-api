import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { sweepOrphanedUserObjects, sweepUnattachedObjects } from "../src/lib/sweep";
import { api, putSlot, signIn, uploadSlots } from "./helpers";

const keysUnder = async (prefix: string) => (await env.BUCKET.list({ prefix })).objects.map((o) => o.key);

describe("orphaned R2 object sweep", () => {
  it("deletes prefixes of users that no longer exist and keeps live users' objects", async () => {
    const live = await signIn("live");
    const slots = await uploadSlots(live.token);
    await env.BUCKET.put(slots.photo.key, "x"); // attached or not, a live user's objects stay

    // An account deleted while an upload was in flight: the row is gone, the object arrived later.
    const gone = await signIn("gone");
    const late = await uploadSlots(gone.token, 1);
    expect((await api("DELETE", "/me", { token: gone.token })).status).toBe(204);
    await env.BUCKET.put(late.photo.key, "late");
    await env.BUCKET.put(late.itemImages[0].key, "late");

    // A prefix for an id that never existed.
    const ghost = crypto.randomUUID();
    await env.BUCKET.put(`users/${ghost}/a.png`, "x");
    // Objects outside users/ are out of scope.
    await env.BUCKET.put("system/keep.txt", "x");

    const result = await sweepOrphanedUserObjects(env);

    expect(result.orphans.sort()).toEqual([gone.user.id, ghost].sort());
    expect(result.objects).toBe(3);
    expect(await keysUnder(`users/${gone.user.id}/`)).toEqual([]);
    expect(await keysUnder(`users/${ghost}/`)).toEqual([]);
    expect(await keysUnder(`users/${live.user.id}/`)).toEqual([slots.photo.key]);
    expect(await env.BUCKET.head("system/keep.txt")).not.toBeNull();

    // Running again finds nothing.
    expect((await sweepOrphanedUserObjects(env)).orphans).toEqual([]);
  });

  it("checks more than 100 prefixes (D1 parameter chunking)", async () => {
    const ids = Array.from({ length: 130 }, () => crypto.randomUUID());
    await Promise.all(ids.map((id) => env.BUCKET.put(`users/${id}/x.png`, "x")));
    const result = await sweepOrphanedUserObjects(env);
    expect(result.orphans).toEqual(expect.arrayContaining(ids));
    expect((await env.BUCKET.list({ prefix: "users/", delimiter: "/" })).delimitedPrefixes.some((p) => ids.includes(p.slice(6, -1)))).toBe(false);
  });

  it("runs from the scheduled handler", async () => {
    const ghost = crypto.randomUUID();
    await env.BUCKET.put(`users/${ghost}/a.png`, "x");
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "17 3 * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await keysUnder(`users/${ghost}/`)).toEqual([]);
  });
});

describe("unattached upload sweep", () => {
  const HOUR = 60 * 60 * 1000;

  it("deletes only uploads older than 24 hours that nothing references", async () => {
    const me = await signIn("sweeper");
    const slots = await uploadSlots(me.token, 1);
    for (const s of [slots.photo, slots.cutout, slots.itemImages[0]]) expect((await putSlot(s)).status).toBe(200);
    const item = (await api("POST", "/items", { token: me.token, body: { name: "Tee", category: "top", imageKey: slots.itemImages[0].key } })).json;
    expect(
      (await api("POST", "/outfits", { token: me.token, body: { wornOn: "2026-12-22", photoKey: slots.photo.key, cutoutKey: slots.cutout.key, itemIds: [item.id] } }))
        .status,
    ).toBe(201);
    const avatar = (await api("POST", "/uploads/avatar", { token: me.token, body: { bytes: 1 } })).json.avatar;
    expect((await putSlot(avatar)).status).toBe(200);
    expect((await api("PATCH", "/me", { token: me.token, body: { avatarKey: avatar.key } })).status).toBe(200);

    // Uploaded, but the POST /outfits never came (a sync that failed in between).
    const pending = (await uploadSlots(me.token)).photo;
    expect((await putSlot(pending)).status).toBe(200);

    const attached = [slots.photo.key, slots.cutout.key, slots.itemImages[0].key, avatar.key];
    const mine = async () => (await keysUnder(`users/${me.user.id}/`)).sort();

    // Other tests in this file leave objects too; look only at this user's.
    const deletedMine = async (now?: number) =>
      (await sweepUnattachedObjects(env, now)).deleted.filter((k) => k.startsWith(`users/${me.user.id}/`));

    // Just uploaded and not attached yet: kept.
    expect(await deletedMine()).toEqual([]);
    // 23 hours later: still kept.
    expect(await deletedMine(Date.now() + 23 * HOUR)).toEqual([]);
    expect(await mine()).toEqual([...attached, pending.key].sort());

    // 25 hours later: only the unattached upload goes.
    expect(await deletedMine(Date.now() + 25 * HOUR)).toEqual([pending.key]);
    expect(await mine()).toEqual([...attached].sort());
  });

  it("checks more than 100 old objects (D1 parameter chunking)", async () => {
    const me = await signIn("bulk");
    const keys = Array.from({ length: 130 }, (_, i) => `users/${me.user.id}/${crypto.randomUUID()}-item${i}.png`);
    await Promise.all(keys.map((k) => env.BUCKET.put(k, "x")));
    const result = await sweepUnattachedObjects(env, Date.now() + 25 * HOUR);
    expect(result.deleted).toEqual(expect.arrayContaining(keys));
    expect(await keysUnder(`users/${me.user.id}/`)).toEqual([]);
  });

  it("runs from the scheduled handler, keeping fresh uploads", async () => {
    const me = await signIn("cron");
    const fresh = (await uploadSlots(me.token)).photo;
    expect((await putSlot(fresh)).status).toBe(200);
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: "17 3 * * *" }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await keysUnder(`users/${me.user.id}/`)).toEqual([fresh.key]);
  });
});
