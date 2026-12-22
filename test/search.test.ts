import { describe, expect, it } from "vitest";
import { api, signIn, type Json } from "./helpers";

const search = (token: string, q: string, limit?: number) =>
  api("GET", `/users/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ""}`, { token });
const handles = (res: { json: Json }) => res.json.users.map((p: Json) => p.user.handle);

describe("GET /users/search", () => {
  it("matches handle prefixes first, then display-name words, case-insensitively", async () => {
    const tag = `s${crypto.randomUUID().slice(0, 5)}`;
    const me = await signIn("searcher");
    const exact = (await api("POST", "/auth/dev", { body: { handle: tag } })).json;
    const longer = (await api("POST", "/auth/dev", { body: { handle: `${tag}_longer` } })).json;
    const named = await signIn("named");
    await api("PATCH", "/me", { token: named.token, body: { displayName: `Ada ${tag.toUpperCase()}son` } });
    await api("POST", "/auth/dev", { body: { handle: `x${tag}` } }); // contains, doesn't start with: no match

    const res = await search(me.token, `@${tag.toUpperCase()}`);
    expect(res.status).toBe(200);
    expect(handles(res)).toEqual([tag, `${tag}_longer`, named.user.handle]);
    expect(res.json.users[0]).toMatchObject({ followerCount: 0, followingCount: 0, isFollowing: false, blockedByMe: false });
    expect(res.json.users[0].user).not.toHaveProperty("email");

    await api("POST", `/users/${exact.user.id}/follow`, { token: me.token });
    expect((await search(me.token, tag)).json.users[0]).toMatchObject({ isFollowing: true, followerCount: 1 });
    expect(handles(await search(me.token, tag, 1))).toEqual([tag]);
    expect(longer.user.handle).toBe(`${tag}_longer`);
  });

  it("treats _ and % literally and leaves out me, blocks either way and hidden accounts", async () => {
    const tag = `t${crypto.randomUUID().slice(0, 5)}`;
    const me = (await api("POST", "/auth/dev", { body: { handle: `${tag}_me` } })).json;
    const blockedByMe = (await api("POST", "/auth/dev", { body: { handle: `${tag}_a` } })).json;
    const blocksMe = (await api("POST", "/auth/dev", { body: { handle: `${tag}_b` } })).json;
    const visible = (await api("POST", "/auth/dev", { body: { handle: `${tag}_c` } })).json;
    await api("POST", "/auth/dev", { body: { handle: `${tag}xc` } }); // "_" must not match any character
    await api("POST", `/users/${blockedByMe.user.id}/block`, { token: me.token });
    await api("POST", `/users/${me.user.id}/block`, { token: blocksMe.token });

    expect(handles(await search(me.token, `${tag}_`))).toEqual([visible.user.handle]);
    expect((await search(me.token, "%")).json.users).toEqual([]);

    const { env } = await import("cloudflare:workers");
    await env.DB.prepare("UPDATE users SET hidden_at = ? WHERE id = ?").bind(new Date().toISOString(), visible.user.id).run();
    expect(handles(await search(me.token, `${tag}_`))).toEqual([]);
  });

  it("validates q and needs a session", async () => {
    const me = await signIn("val");
    expect((await search(me.token, "")).status).toBe(400);
    expect((await search(me.token, "@")).status).toBe(400);
    expect((await search(me.token, "a".repeat(31))).status).toBe(400);
    expect((await search(me.token, "ab", 21)).status).toBe(400);
    expect((await api("GET", "/users/search?q=ab")).status).toBe(401);
  });
});
