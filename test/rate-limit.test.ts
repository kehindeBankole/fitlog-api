import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { api, BASE, signIn } from "./helpers";

/**
 * Deterministic stand-in for a Rate Limiting binding: allows `max` calls per key, then refuses.
 * The real binding uses wall-clock windows, which makes count-based tests flaky at window edges.
 * The limits themselves (10/60/30 per minute) live in wrangler.jsonc.
 */
function fakeLimiter(max: number) {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  const limiter: RateLimit = {
    async limit({ key }) {
      keys.push(key);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= max };
    },
  };
  return { limiter, keys };
}

const limiters = () => ({ COMMENT: fakeLimiter(2), LIKE: fakeLimiter(2), FOLLOW: fakeLimiter(2) });

async function call(l: ReturnType<typeof limiters>, method: string, path: string, token: string, body?: unknown) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...env, COMMENT_LIMITER: l.COMMENT.limiter, LIKE_LIMITER: l.LIKE.limiter, FOLLOW_LIMITER: l.FOLLOW.limiter },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe("rate limits", () => {
  it("returns 429 with Retry-After once the comment limiter refuses, keyed per user", async () => {
    const l = limiters();
    const owner = await signIn("rlowner");
    const chatty = await signIn("chatty");
    const quiet = await signIn("quiet");
    const o = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-21", isPublic: true } })).json;

    expect((await call(l, "POST", `/outfits/${o.id}/comments`, chatty.token, { body: "a" })).status).toBe(201);
    expect((await call(l, "POST", `/outfits/${o.id}/comments`, chatty.token, { body: "b" })).status).toBe(201);
    const res = await call(l, "POST", `/outfits/${o.id}/comments`, chatty.token, { body: "c" });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(await res.json()).toEqual({ error: "Too many requests. Try again in a minute." });

    // The refused comment was not written.
    const comments = await api("GET", `/outfits/${o.id}/comments`, { token: chatty.token });
    expect(comments.json.comments.map((c: { body: string }) => c.body)).toEqual(["a", "b"]);
    // Keyed by user id: another user is unaffected.
    expect((await call(l, "POST", `/outfits/${o.id}/comments`, quiet.token, { body: "hi" })).status).toBe(201);
    expect(new Set(l.COMMENT.keys)).toEqual(new Set([chatty.user.id, quiet.user.id]));
  });

  it("limits likes and follows with their own limiters", async () => {
    const l = limiters();
    const owner = await signIn("likeo");
    const me = await signIn("liker");
    const o = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-21", isPublic: true } })).json;

    const likes = [];
    for (let i = 0; i < 3; i++) likes.push((await call(l, "POST", `/outfits/${o.id}/like`, me.token)).status);
    expect(likes).toEqual([200, 200, 429]);

    const follows = [];
    for (let i = 0; i < 3; i++) follows.push((await call(l, "POST", `/users/${owner.user.id}/follow`, me.token)).status);
    expect(follows).toEqual([200, 200, 429]);
    // Separate counters: comments still allowed.
    expect((await call(l, "POST", `/outfits/${o.id}/comments`, me.token, { body: "ok" })).status).toBe(201);
  });

  it("does not limit reads, unlikes or unfollows", async () => {
    const l = limiters();
    const owner = await signIn("readso");
    const me = await signIn("reader2");
    const o = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-21", isPublic: true } })).json;
    for (let i = 0; i < 5; i++) {
      expect((await call(l, "GET", `/outfits/${o.id}/comments`, me.token)).status).toBe(200);
      expect((await call(l, "DELETE", `/outfits/${o.id}/like`, me.token)).status).toBe(200);
      expect((await call(l, "DELETE", `/users/${owner.user.id}/follow`, me.token)).status).toBe(200);
    }
    expect([...l.COMMENT.keys, ...l.LIKE.keys, ...l.FOLLOW.keys]).toEqual([]);
  });

  it("does not consume the limit for unauthenticated requests", async () => {
    const l = limiters();
    expect((await call(l, "POST", `/outfits/${crypto.randomUUID()}/like`, "bad-token")).status).toBe(401);
    expect(l.LIKE.keys).toEqual([]);
  });
});

describe("upload slot rate limit", () => {
  it("shares UPLOAD_LIMITER between POST /uploads and /uploads/avatar, per user", async () => {
    const { limiter, keys } = fakeLimiter(2);
    const me = await signIn("uplimit");
    const post = async (path: string, body: unknown) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(`${BASE}${path}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${me.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        { ...env, UPLOAD_LIMITER: limiter },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res.status;
    };
    expect(await post("/uploads", { photoBytes: 1 })).toBe(201);
    expect(await post("/uploads/avatar", { bytes: 1 })).toBe(201);
    expect(await post("/uploads", { photoBytes: 1 })).toBe(429);
    expect(await post("/uploads/avatar", { bytes: 1 })).toBe(429);
    expect(new Set(keys)).toEqual(new Set([me.user.id]));
  });
});

describe("write and lookup rate limits", () => {
  async function as(token: string, bindings: Record<string, RateLimit>, method: string, path: string, body?: unknown) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { ...env, ...bindings },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res.status;
  }

  it("counts outfit, item and profile writes on WRITE_LIMITER, and leaves reads alone", async () => {
    const me = await signIn("writes");
    const outfit = (await api("POST", "/outfits", { token: me.token, body: { wornOn: "2026-12-22" } })).json;
    const item = (await api("POST", "/items", { token: me.token, body: { name: "Tee", category: "top" } })).json;
    const writes: [string, string, unknown?][] = [
      ["POST", "/outfits", { wornOn: "2026-12-22" }],
      ["PATCH", `/outfits/${outfit.id}`, { note: "x" }],
      ["POST", `/outfits/${outfit.id}/items`, { itemIds: [item.id] }],
      ["DELETE", `/outfits/${outfit.id}/items/${item.id}`],
      ["POST", "/items", { name: "Hat", category: "accessory" }],
      ["PATCH", `/items/${item.id}`, { name: "Tee 2" }],
      ["PATCH", "/me", { displayName: "W" }],
      ["DELETE", `/items/${item.id}`],
      ["DELETE", `/outfits/${outfit.id}`],
    ];
    for (const [method, path, body] of writes) {
      const refuse = fakeLimiter(0);
      expect(await as(me.token, { WRITE_LIMITER: refuse.limiter }, method, path, body), `${method} ${path}`).toBe(429);
      expect(refuse.keys).toEqual([me.user.id]);
    }
    const refuse = fakeLimiter(0).limiter;
    for (const path of ["/outfits", "/items", "/me", `/users/${me.user.id}`]) {
      expect(await as(me.token, { WRITE_LIMITER: refuse }, "GET", path), path).toBe(200);
    }
  });

  it("limits handle lookup and search on LOOKUP_LIMITER", async () => {
    const me = await signIn("lookups");
    const { limiter, keys } = fakeLimiter(1);
    const b = { LOOKUP_LIMITER: limiter };
    expect(await as(me.token, b, "GET", "/users/search?q=ab")).toBe(200);
    expect(await as(me.token, b, "GET", "/users/search?q=ab")).toBe(429);
    expect(await as(me.token, b, "GET", `/users?handle=${me.user.handle}`)).toBe(429);
    expect(new Set(keys)).toEqual(new Set([me.user.id]));
  });
});
