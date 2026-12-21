import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { api, signIn, type Json } from "./helpers";

type Session = Awaited<ReturnType<typeof signIn>>;

const post = (s: Session, wornOn: string, isPublic: boolean) =>
  api("POST", "/outfits", { token: s.token, body: { wornOn, isPublic } }).then((r) => r.json);

describe("follows and profiles", () => {
  it("follows, unfollows, counts, and is idempotent", async () => {
    const a = await signIn("fa");
    const b = await signIn("fb");

    const followed = await api("POST", `/users/${b.user.id}/follow`, { token: a.token });
    expect(followed.status).toBe(200);
    expect(followed.json).toMatchObject({ user: { id: b.user.id }, followerCount: 1, followingCount: 0, isFollowing: true });
    expect((await api("POST", `/users/${b.user.id}/follow`, { token: a.token })).json.followerCount).toBe(1);

    const aProfile = await api("GET", `/users/${a.user.id}`, { token: b.token });
    expect(aProfile.json).toMatchObject({ followerCount: 0, followingCount: 1, isFollowing: false });

    const unfollowed = await api("DELETE", `/users/${b.user.id}/follow`, { token: a.token });
    expect(unfollowed.json).toMatchObject({ followerCount: 0, isFollowing: false });
    expect((await api("DELETE", `/users/${b.user.id}/follow`, { token: a.token })).status).toBe(200);
  });

  it("rejects following yourself and unknown users", async () => {
    const a = await signIn("self");
    expect((await api("POST", `/users/${a.user.id}/follow`, { token: a.token })).status).toBe(400);
    expect((await api("POST", `/users/${crypto.randomUUID()}/follow`, { token: a.token })).status).toBe(404);
    expect((await api("POST", "/users/not-a-uuid/follow", { token: a.token })).status).toBe(404);
  });

  it("looks users up by exact handle", async () => {
    const a = await signIn("lookme");
    const b = await signIn("looker");
    const res = await api("GET", `/users?handle=${a.user.handle.toUpperCase()}`, { token: b.token });
    expect(res.status).toBe(200);
    expect(res.json.user.id).toBe(a.user.id);
    expect((await api("GET", "/users?handle=nobody_here_123", { token: b.token })).status).toBe(404);
    expect((await api("GET", "/users", { token: b.token })).status).toBe(400);
  });

  it("requires auth", async () => {
    expect((await api("GET", `/users/${crypto.randomUUID()}`)).status).toBe(401);
    expect((await api("GET", "/feed")).status).toBe(401);
  });
});

describe("GET /feed", () => {
  it("shows only public outfits from people I follow, newest first, with author and counts", async () => {
    const me = await signIn("reader");
    const friend = await signIn("friend");
    const stranger = await signIn("stranger");

    const fPublic1 = await post(friend, "2026-12-01", true);
    const fPrivate = await post(friend, "2026-12-02", false);
    const fPublic2 = await post(friend, "2026-11-01", true); // worn earlier, published later: feed sorts by publish time
    await post(stranger, "2026-12-03", true);
    await post(me, "2026-12-04", true); // my own outfits are not in my feed
    // Pin publish times so the order doesn't depend on millisecond timing.
    await env.DB.prepare("UPDATE outfits SET published_at = ? WHERE id = ?").bind("2026-12-21T10:00:00.000Z", fPublic1.id).run();
    await env.DB.prepare("UPDATE outfits SET published_at = ? WHERE id = ?").bind("2026-12-21T11:00:00.000Z", fPublic2.id).run();

    expect((await api("GET", "/feed", { token: me.token })).json).toEqual({ entries: [], nextCursor: null });

    await api("POST", `/users/${friend.user.id}/follow`, { token: me.token });
    await api("POST", `/outfits/${fPublic1.id}/like`, { token: me.token });
    await api("POST", `/outfits/${fPublic1.id}/like`, { token: stranger.token });
    await api("POST", `/outfits/${fPublic1.id}/comments`, { token: stranger.token, body: { body: "nice" } });

    const feed = await api("GET", "/feed", { token: me.token });
    expect(feed.status).toBe(200);
    expect(feed.json.entries.map((e: Json) => e.outfit.id)).toEqual([fPublic2.id, fPublic1.id]);
    expect(feed.json.entries.map((e: Json) => e.outfit.id)).not.toContain(fPrivate.id);
    const first = feed.json.entries[1];
    expect(first.author).toMatchObject({ id: friend.user.id, handle: friend.user.handle });
    expect(first).toMatchObject({ likeCount: 2, commentCount: 1, likedByMe: true, publishedAt: "2026-12-21T10:00:00.000Z" });
    expect(feed.json.entries[0]).toMatchObject({ likeCount: 0, commentCount: 0, likedByMe: false });
    expect(Object.keys(first.outfit)).toContain("items");

    // Making an outfit private removes it from the feed.
    await api("PATCH", `/outfits/${fPublic2.id}`, { token: friend.token, body: { isPublic: false } });
    expect((await api("GET", "/feed", { token: me.token })).json.entries.map((e: Json) => e.outfit.id)).toEqual([fPublic1.id]);

    // Unfollowing empties it.
    await api("DELETE", `/users/${friend.user.id}/follow`, { token: me.token });
    expect((await api("GET", "/feed", { token: me.token })).json.entries).toEqual([]);
  });

  it("orders by first publish: a later-published outfit goes on top, re-publishing does not bump", async () => {
    const me = await signIn("pubreader");
    const friend = await signIn("pubfriend");
    await api("POST", `/users/${friend.user.id}/follow`, { token: me.token });
    const old = await post(friend, "2026-12-01", false); // created first, private
    const recent = await post(friend, "2026-12-02", true);
    await env.DB.prepare("UPDATE outfits SET published_at = ? WHERE id = ?").bind("2026-12-21T09:00:00.000Z", recent.id).run();

    const ids = async () => (await api("GET", "/feed", { token: me.token })).json.entries.map((e: Json) => e.outfit.id);
    expect(await ids()).toEqual([recent.id]);

    // Publishing the older outfit now puts it on top (publish time is later than `recent`).
    await api("PATCH", `/outfits/${old.id}`, { token: friend.token, body: { isPublic: true } });
    expect(await ids()).toEqual([old.id, recent.id]);
    const firstPublish = (await env.DB.prepare("SELECT published_at FROM outfits WHERE id = ?").bind(recent.id).first<string>("published_at"))!;

    // Private, then public again: `recent` keeps its original publish time and position.
    await api("PATCH", `/outfits/${recent.id}`, { token: friend.token, body: { isPublic: false } });
    expect(await ids()).toEqual([old.id]);
    await api("PATCH", `/outfits/${recent.id}`, { token: friend.token, body: { isPublic: true } });
    expect(await ids()).toEqual([old.id, recent.id]);
    expect(await env.DB.prepare("SELECT published_at FROM outfits WHERE id = ?").bind(recent.id).first<string>("published_at")).toBe(firstPublish);
  });

  it("paginates with a cursor", async () => {
    const me = await signIn("pagereader");
    const friend = await signIn("pagefriend");
    await api("POST", `/users/${friend.user.id}/follow`, { token: me.token });
    for (let i = 0; i < 5; i++) await post(friend, "2026-12-01", true);
    // Same-millisecond inserts tie on createdAt and fall back to id order; paging must still match one big page.
    const ids = (await api("GET", "/feed?limit=50", { token: me.token })).json.entries.map((e: Json) => e.outfit.id);
    expect(ids).toHaveLength(5);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const qs: string = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : "?limit=2";
      const res = await api("GET", `/feed${qs}`, { token: me.token });
      expect(res.status).toBe(200);
      seen.push(...res.json.entries.map((e: Json) => e.outfit.id));
      cursor = res.json.nextCursor;
      pages++;
    } while (cursor);
    expect(seen).toEqual(ids);
    expect(pages).toBe(3);
    expect((await api("GET", "/feed?cursor=garbage", { token: me.token })).status).toBe(400);
    expect((await api("GET", "/feed?limit=51", { token: me.token })).status).toBe(400);
  });
});

describe("likes", () => {
  it("likes and unlikes a public outfit idempotently", async () => {
    const owner = await signIn("likeowner");
    const fan = await signIn("fan");
    const o = await post(owner, "2026-12-21", true);
    expect((await api("POST", `/outfits/${o.id}/like`, { token: fan.token })).json).toEqual({ likeCount: 1, likedByMe: true });
    expect((await api("POST", `/outfits/${o.id}/like`, { token: fan.token })).json).toEqual({ likeCount: 1, likedByMe: true });
    expect((await api("DELETE", `/outfits/${o.id}/like`, { token: fan.token })).json).toEqual({ likeCount: 0, likedByMe: false });
    expect((await api("DELETE", `/outfits/${o.id}/like`, { token: fan.token })).status).toBe(200);
  });

  it("hides private outfits from non-owners; owners can like their own", async () => {
    const owner = await signIn("privowner");
    const other = await signIn("privother");
    const o = await post(owner, "2026-12-21", false);
    expect((await api("POST", `/outfits/${o.id}/like`, { token: other.token })).status).toBe(404);
    expect((await api("POST", `/outfits/${o.id}/like`, { token: owner.token })).status).toBe(200);
    expect((await api("POST", `/outfits/${crypto.randomUUID()}/like`, { token: owner.token })).status).toBe(404);
  });
});

describe("comments", () => {
  it("adds, lists oldest-first with a cursor, and deletes", async () => {
    const owner = await signIn("cowner");
    const a = await signIn("ca");
    const b = await signIn("cb");
    const o = await post(owner, "2026-12-21", true);

    const created = await api("POST", `/outfits/${o.id}/comments`, { token: a.token, body: { body: "  love the coat  " } });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ outfitId: o.id, body: "love the coat", author: { id: a.user.id } });
    expect(Object.keys(created.json).sort()).toEqual(["author", "body", "createdAt", "id", "outfitId"]);
    const c2 = (await api("POST", `/outfits/${o.id}/comments`, { token: b.token, body: { body: "same" } })).json;
    const c3 = (await api("POST", `/outfits/${o.id}/comments`, { token: owner.token, body: { body: "thanks!" } })).json;
    // Pin times: comments posted in the same millisecond would otherwise tie and sort by random id.
    for (const [i, id] of [created.json.id, c2.id, c3.id].entries()) {
      await env.DB.prepare("UPDATE comments SET created_at = ? WHERE id = ?").bind(`2026-12-21T10:00:0${i}.000Z`, id).run();
    }

    const p1 = await api("GET", `/outfits/${o.id}/comments?limit=2`, { token: b.token });
    expect(p1.json.comments.map((c: Json) => c.id)).toEqual([created.json.id, c2.id]);
    const p2 = await api("GET", `/outfits/${o.id}/comments?limit=2&cursor=${encodeURIComponent(p1.json.nextCursor)}`, { token: b.token });
    expect(p2.json).toMatchObject({ comments: [{ id: c3.id }], nextCursor: null });

    // b cannot delete a's comment; the outfit owner can; a can delete their own.
    expect((await api("DELETE", `/outfits/${o.id}/comments/${created.json.id}`, { token: b.token })).status).toBe(403);
    expect((await api("DELETE", `/outfits/${o.id}/comments/${created.json.id}`, { token: owner.token })).status).toBe(204);
    expect((await api("DELETE", `/outfits/${o.id}/comments/${c2.id}`, { token: b.token })).status).toBe(204);
    expect((await api("DELETE", `/outfits/${o.id}/comments/${c2.id}`, { token: b.token })).status).toBe(404);
  });

  it("validates the body and hides private outfits", async () => {
    const owner = await signIn("vowner");
    const other = await signIn("vother");
    const pub = await post(owner, "2026-12-21", true);
    const priv = await post(owner, "2026-12-21", false);
    expect((await api("POST", `/outfits/${pub.id}/comments`, { token: other.token, body: { body: "   " } })).status).toBe(400);
    expect((await api("POST", `/outfits/${pub.id}/comments`, { token: other.token, body: { body: "x".repeat(501) } })).status).toBe(400);
    expect((await api("GET", `/outfits/${priv.id}/comments`, { token: other.token })).status).toBe(404);
    expect((await api("POST", `/outfits/${priv.id}/comments`, { token: other.token, body: { body: "hi" } })).status).toBe(404);
    expect((await api("GET", `/outfits/${priv.id}/comments`, { token: owner.token })).status).toBe(200);
  });
});

describe("GET /users/:id/outfits", () => {
  it("shows another user's public outfits only, and all of mine for me", async () => {
    const owner = await signIn("profowner");
    const viewer = await signIn("profviewer");
    const pub1 = await post(owner, "2026-12-03", true);
    const priv = await post(owner, "2026-12-02", false);
    const pub2 = await post(owner, "2026-12-01", true);

    const theirs = await api("GET", `/users/${owner.user.id}/outfits`, { token: viewer.token });
    expect(theirs.status).toBe(200);
    expect(theirs.json.outfits.map((o: Json) => o.id)).toEqual([pub1.id, pub2.id]);
    expect(theirs.json.nextCursor).toBeNull();

    const mine = await api("GET", `/users/${owner.user.id}/outfits`, { token: owner.token });
    expect(mine.json.outfits.map((o: Json) => o.id)).toEqual([pub1.id, priv.id, pub2.id]);
  });

  it("paginates, validates and 404s unknown users", async () => {
    const owner = await signIn("profpager");
    const viewer = await signIn("profpview");
    for (const d of ["2026-12-01", "2026-12-02", "2026-12-03"]) await post(owner, d, true);
    const p1 = await api("GET", `/users/${owner.user.id}/outfits?limit=2`, { token: viewer.token });
    expect(p1.json.outfits.map((o: Json) => o.wornOn)).toEqual(["2026-12-03", "2026-12-02"]);
    const p2 = await api("GET", `/users/${owner.user.id}/outfits?limit=2&cursor=${encodeURIComponent(p1.json.nextCursor)}`, { token: viewer.token });
    expect(p2.json).toMatchObject({ outfits: [{ wornOn: "2026-12-01" }], nextCursor: null });
    expect((await api("GET", `/users/${owner.user.id}/outfits?cursor=bad`, { token: viewer.token })).status).toBe(400);
    expect((await api("GET", `/users/${crypto.randomUUID()}/outfits`, { token: viewer.token })).status).toBe(404);
  });
});
