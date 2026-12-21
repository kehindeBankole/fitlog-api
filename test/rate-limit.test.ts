import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { api, BASE, signIn } from "./helpers";

describe("rate limits", () => {
  it("allows 10 comments a minute per user, then returns 429 with Retry-After", async () => {
    const owner = await signIn("rlowner");
    const chatty = await signIn("chatty");
    const quiet = await signIn("quiet");
    const o = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-21", isPublic: true } })).json;

    for (let i = 0; i < 10; i++) {
      expect((await api("POST", `/outfits/${o.id}/comments`, { token: chatty.token, body: { body: `c${i}` } })).status).toBe(201);
    }
    const res = await exports.default.fetch(
      new Request(`${BASE}/outfits/${o.id}/comments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${chatty.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ body: "one too many" }),
      }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(await res.json()).toEqual({ error: "Too many requests. Try again in a minute." });

    // Limits are per user, and reads are not limited.
    expect((await api("POST", `/outfits/${o.id}/comments`, { token: quiet.token, body: { body: "hi" } })).status).toBe(201);
    expect((await api("GET", `/outfits/${o.id}/comments`, { token: chatty.token })).status).toBe(200);
  });

  it("limits follows to 30 a minute", async () => {
    const me = await signIn("follower");
    const target = await signIn("followed");
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await api("POST", `/users/${target.user.id}/follow`, { token: me.token })).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("limits likes to 60 a minute", async () => {
    const owner = await signIn("likeo");
    const me = await signIn("liker");
    const o = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-21", isPublic: true } })).json;
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) statuses.push((await api("POST", `/outfits/${o.id}/like`, { token: me.token })).status);
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  });
});
