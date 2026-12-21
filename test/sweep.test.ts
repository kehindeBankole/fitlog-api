import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { sweepOrphanedUserObjects } from "../src/lib/sweep";
import { api, signIn, uploadSlots } from "./helpers";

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
