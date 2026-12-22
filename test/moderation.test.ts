import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { escape, reportEmail } from "../src/lib/report-email";
import { api, BASE, putSlot, signIn, uploadSlots, type Json } from "./helpers";

type Session = Awaited<ReturnType<typeof signIn>>;

/** Calls the worker with env overrides (fake EMAIL binding, ADMIN_SECRET, a limiter...). */
async function call(method: string, path: string, opts: { token?: string; body?: unknown; env?: Record<string, unknown>; headers?: Record<string, string> }) {
  const ctx = createExecutionContext();
  const headers: Record<string, string> = { "Content-Type": "application/json", ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
    { ...env, ...opts.env } as unknown as Env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as Json };
}

const ADMIN = "test-admin-secret";
const unhide = (targetType: string, targetId: string, secret = ADMIN) =>
  call("POST", "/admin/unhide", { body: { targetType, targetId }, env: { ADMIN_SECRET: ADMIN }, headers: { Authorization: `Bearer ${secret}` } });

const report = (s: Session, targetType: string, targetId: string, reason = "spam", note?: string) =>
  api("POST", "/reports", { token: s.token, body: { targetType, targetId, reason, note } });

const publicOutfit = async (s: Session, note = "look") =>
  (await api("POST", "/outfits", { token: s.token, body: { wornOn: "2026-12-22", isPublic: true, note } })).json;

const follow = (from: Session, to: Session) => api("POST", `/users/${to.user.id}/follow`, { token: from.token });
const feedIds = async (s: Session) => (await api("GET", "/feed", { token: s.token })).json.entries.map((e: Json) => e.outfit.id);

describe("POST /reports", () => {
  it("stores one report per person per target and validates the target", async () => {
    const [owner, reporter] = [await signIn("own"), await signIn("rep")];
    const outfit = await publicOutfit(owner);

    expect((await report(reporter, "outfit", outfit.id, "nudity", "  not ok ")).status).toBe(201);
    expect((await report(reporter, "outfit", outfit.id, "spam")).status).toBe(200); // repeat: nothing new
    const rows = await env.DB.prepare("SELECT reason, note FROM reports WHERE target_id = ?").bind(outfit.id).all();
    expect(rows.results).toEqual([{ reason: "nudity", note: "not ok" }]);

    expect((await report(owner, "outfit", outfit.id)).status).toBe(400); // your own
    expect((await report(owner, "user", owner.user.id)).status).toBe(400); // yourself
    const hidden = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-22" } })).json;
    expect((await report(reporter, "outfit", hidden.id)).status).toBe(404); // private: can't see it
    expect((await report(reporter, "outfit", crypto.randomUUID())).status).toBe(404);
    expect((await report(reporter, "outfit", outfit.id, "rude")).status).toBe(400); // unknown reason
    expect((await report(reporter, "post", outfit.id)).status).toBe(400);
    expect((await api("POST", "/reports", { body: {} })).status).toBe(401);
  });

  it("emails the moderator with the target, reporter and reason, escaped", async () => {
    const [owner, reporter] = [await signIn("mailown"), await signIn("mailrep")];
    const outfit = await publicOutfit(owner);
    const comment = (await api("POST", `/outfits/${outfit.id}/comments`, { token: owner.token, body: { body: "<b>buy now</b>" } })).json;
    const sent: Json[] = [];
    const EMAIL = { send: async (m: Json) => (sent.push(m), { messageId: "m" }) };
    const res = await call("POST", "/reports", {
      token: reporter.token,
      body: { targetType: "comment", targetId: comment.id, reason: "spam", note: "<script>x</script>" },
      env: { ENVIRONMENT: "production", EMAIL, EMAIL_FROM: "Fitlog <login@fitlog.test>", MODERATION_EMAIL: "mod@fitlog.test" },
    });
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail).toMatchObject({ to: "mod@fitlog.test", from: "Fitlog <login@fitlog.test>" });
    expect(mail.subject).toBe(`Report: Spam, comment by @${owner.user.handle}`);
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain(`@${reporter.user.handle}`);
      expect(part).toContain(comment.id);
      expect(part).toContain("1 person has reported it");
    }
    expect(mail.text).toContain("<b>buy now</b>");
    expect(mail.html).toContain("&lt;b&gt;buy now&lt;/b&gt;");
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<b>");
    expect(mail.html).not.toMatch(/<a\s/); // link-free
    expect(mail.html).toContain("Didot");
  });

  it("still stores the report when the email fails", async () => {
    const [owner, reporter] = [await signIn("failown"), await signIn("failrep")];
    const EMAIL = { send: async () => { throw new Error("E_RECIPIENT_PLAN_RESTRICTED"); } };
    const res = await call("POST", "/reports", {
      token: reporter.token,
      body: { targetType: "user", targetId: owner.user.id, reason: "harassment" },
      env: { ENVIRONMENT: "production", EMAIL, EMAIL_FROM: "x <a@b.test>", MODERATION_EMAIL: "mod@fitlog.test" },
    });
    expect(res.status).toBe(201);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE target_id = ?").bind(owner.user.id).first("n")).toBe(1);
  });

  it("is rate limited per user", async () => {
    const [owner, reporter] = [await signIn("rlown"), await signIn("rlrep")];
    let n = 0;
    const REPORT_LIMITER = { limit: async () => ({ success: ++n <= 1 }) };
    const send = async () =>
      call("POST", "/reports", { token: reporter.token, body: { targetType: "user", targetId: owner.user.id, reason: "spam" }, env: { REPORT_LIMITER } });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(429);
  });
});

describe("auto-hide after 3 reporters", () => {
  it("hides an outfit from everyone but its owner until an admin unhides it", async () => {
    const owner = await signIn("hideown");
    const [a, b, c, fan] = [await signIn("ra"), await signIn("rb"), await signIn("rc"), await signIn("fan")];
    const outfit = await publicOutfit(owner);
    await follow(fan, owner);
    await api("POST", `/outfits/${outfit.id}/save`, { token: fan.token });
    expect(await feedIds(fan)).toEqual([outfit.id]);

    await report(a, "outfit", outfit.id);
    await report(b, "outfit", outfit.id);
    expect(await feedIds(fan)).toEqual([outfit.id]); // 2 is not enough
    await report(c, "outfit", outfit.id);

    expect(await feedIds(fan)).toEqual([]);
    expect((await api("GET", `/outfits/${outfit.id}/entry`, { token: fan.token })).status).toBe(404);
    expect((await api("GET", `/users/${owner.user.id}/outfits`, { token: fan.token })).json.outfits).toEqual([]);
    expect((await api("GET", "/me/saves", { token: fan.token })).json.entries).toEqual([]);
    expect((await api("POST", `/outfits/${outfit.id}/like`, { token: fan.token })).status).toBe(404);
    // The owner still sees it everywhere they look.
    expect((await api("GET", `/outfits/${outfit.id}/entry`, { token: owner.token })).status).toBe(200);
    expect((await api("GET", `/users/${owner.user.id}/outfits`, { token: owner.token })).json.outfits).toHaveLength(1);

    // Admin: wrong secret 401, no secret configured 404, right secret restores it.
    expect((await unhide("outfit", outfit.id, "wrong")).status).toBe(401);
    expect((await api("POST", "/admin/unhide", { body: { targetType: "outfit", targetId: outfit.id } })).status).toBe(404);
    const ok = await unhide("outfit", outfit.id);
    expect(ok.json).toEqual({ unhidden: true, reviewedReports: 3 });
    expect(await feedIds(fan)).toEqual([outfit.id]);
    expect((await unhide("outfit", crypto.randomUUID())).status).toBe(404);

    // Reviewed reports no longer count; the same people can't report it twice.
    for (const s of [a, b, c]) expect((await report(s, "outfit", outfit.id)).status).toBe(200);
    expect(await feedIds(fan)).toEqual([outfit.id]);
  });

  it("hides a comment from others (and from the comment count), not from its author", async () => {
    const owner = await signIn("cown");
    const troll = await signIn("troll");
    const reporters = [await signIn("c1"), await signIn("c2"), await signIn("c3")];
    const outfit = await publicOutfit(owner);
    const comment = (await api("POST", `/outfits/${outfit.id}/comments`, { token: troll.token, body: { body: "spam!" } })).json;
    for (const r of reporters) await report(r, "comment", comment.id);

    const ids = async (s: Session) => (await api("GET", `/outfits/${outfit.id}/comments`, { token: s.token })).json.comments.map((x: Json) => x.id);
    expect(await ids(owner)).toEqual([]);
    expect(await ids(reporters[0]!)).toEqual([]);
    expect(await ids(troll)).toEqual([comment.id]);
    expect((await api("GET", `/outfits/${outfit.id}/entry`, { token: owner.token })).json.commentCount).toBe(0);
    expect((await api("GET", `/outfits/${outfit.id}/entry`, { token: troll.token })).json.commentCount).toBe(1);
  });

  it("hides an account: profile 404 and their outfits and comments gone for others", async () => {
    const bad = await signIn("badacct");
    const fan = await signIn("badfan");
    const reporters = [await signIn("u1"), await signIn("u2"), await signIn("u3")];
    const outfit = await publicOutfit(bad);
    const other = await publicOutfit(fan);
    await api("POST", `/outfits/${other.id}/comments`, { token: bad.token, body: { body: "hi" } });
    await follow(fan, bad);
    for (const r of reporters) await report(r, "user", bad.user.id);

    expect((await api("GET", `/users/${bad.user.id}`, { token: fan.token })).status).toBe(404);
    expect((await api("GET", `/users?handle=${bad.user.handle}`, { token: fan.token })).status).toBe(404);
    expect(await feedIds(fan)).toEqual([]);
    expect((await api("GET", `/outfits/${outfit.id}/entry`, { token: fan.token })).status).toBe(404);
    expect((await api("GET", `/outfits/${other.id}/comments`, { token: fan.token })).json.comments).toEqual([]);
    // They still use the app normally.
    expect((await api("GET", "/me", { token: bad.token })).status).toBe(200);
    expect((await api("GET", `/users/${bad.user.id}`, { token: bad.token })).status).toBe(200);

    expect((await unhide("user", bad.user.id)).status).toBe(200);
    expect((await api("GET", `/users/${bad.user.id}`, { token: fan.token })).status).toBe(200);
  });
});

describe("blocks", () => {
  it("removes follows both ways and hides each side's outfits and comments from the other", async () => {
    const [me, them, bystander] = [await signIn("blocker"), await signIn("blocked"), await signIn("by")];
    const mine = await publicOutfit(me);
    const theirs = await publicOutfit(them);
    const third = await publicOutfit(bystander);
    await follow(me, them);
    await follow(them, me);
    await api("POST", `/outfits/${third.id}/comments`, { token: them.token, body: { body: "from them" } });
    await api("POST", `/outfits/${third.id}/comments`, { token: me.token, body: { body: "from me" } });

    const blocked = await api("POST", `/users/${them.user.id}/block`, { token: me.token });
    expect(blocked.status).toBe(200);
    expect(blocked.json).toMatchObject({ blockedByMe: true, isFollowing: false, followerCount: 0, followingCount: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM follows WHERE ?1 IN (follower_id, followee_id)").bind(me.user.id).first("n")).toBe(0);

    // Me (blocker): their profile opens to unblock, but shows nothing of theirs.
    expect((await api("GET", `/users/${them.user.id}`, { token: me.token })).json.blockedByMe).toBe(true);
    expect((await api("GET", `/users/${them.user.id}/outfits`, { token: me.token })).json.outfits).toEqual([]);
    expect((await api("GET", `/outfits/${theirs.id}/entry`, { token: me.token })).status).toBe(404);
    expect((await api("POST", `/users/${them.user.id}/follow`, { token: me.token })).status).toBe(403);
    const bodies = async (s: Session) => (await api("GET", `/outfits/${third.id}/comments`, { token: s.token })).json.comments.map((x: Json) => x.body);
    expect(await bodies(me)).toEqual(["from me"]);

    // Them (blocked): my profile looks missing; my outfits and comments are invisible; they can't follow.
    expect((await api("GET", `/users/${me.user.id}`, { token: them.token })).status).toBe(404);
    expect((await api("GET", `/users?handle=${me.user.handle}`, { token: them.token })).status).toBe(404);
    expect((await api("GET", `/outfits/${mine.id}/entry`, { token: them.token })).status).toBe(404);
    expect((await api("POST", `/outfits/${mine.id}/comments`, { token: them.token, body: { body: "hey" } })).status).toBe(404);
    expect((await api("POST", `/users/${me.user.id}/follow`, { token: them.token })).status).toBe(404);
    expect(await bodies(them)).toEqual(["from them"]);

    // Bystanders see both.
    expect(await bodies(bystander)).toEqual(["from them", "from me"]);

    // The list, then unblock: visible again, follows stay removed.
    const list = (await api("GET", "/me/blocks", { token: me.token })).json.users;
    expect(list.map((u: Json) => u.id)).toEqual([them.user.id]);
    expect(list[0]).toHaveProperty("blockedAt");
    expect(list[0]).not.toHaveProperty("email");
    const unblocked = await api("DELETE", `/users/${them.user.id}/block`, { token: me.token });
    expect(unblocked.json).toMatchObject({ blockedByMe: false, isFollowing: false });
    expect((await api("GET", `/outfits/${theirs.id}/entry`, { token: me.token })).status).toBe(200);
    expect((await api("GET", `/users/${me.user.id}`, { token: them.token })).status).toBe(200);
    expect((await api("GET", "/me/blocks", { token: me.token })).json.users).toEqual([]);
  });

  it("can't block yourself, is idempotent, and needs a session", async () => {
    const [me, them] = [await signIn("self"), await signIn("twice")];
    expect((await api("POST", `/users/${me.user.id}/block`, { token: me.token })).status).toBe(400);
    expect((await api("POST", `/users/${them.user.id}/block`, { token: me.token })).status).toBe(200);
    expect((await api("POST", `/users/${them.user.id}/block`, { token: me.token })).status).toBe(200);
    expect((await api("DELETE", `/users/${them.user.id}/block`, { token: me.token })).status).toBe(200);
    expect((await api("DELETE", `/users/${them.user.id}/block`, { token: me.token })).status).toBe(200);
    expect((await api("POST", `/users/${them.user.id}/block`)).status).toBe(401);
  });

  it("disappears with either account", async () => {
    const [me, them] = [await signIn("gone1"), await signIn("gone2")];
    await api("POST", `/users/${them.user.id}/block`, { token: me.token });
    await report(me, "user", them.user.id);
    await api("DELETE", "/me", { token: me.token });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM blocks WHERE blocker_id = ?").bind(me.user.id).first("n")).toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ?").bind(me.user.id).first("n")).toBe(0);
  });
});

describe("report email", () => {
  it("escapes everything user-written and names the unhide call when hidden", () => {
    const mail = reportEmail({
      reportId: "r1",
      targetType: "outfit",
      targetId: "o1",
      targetSummary: `Worn 2026-12-22 · "quote" & <tag>`,
      ownerHandle: "owner",
      reporterHandle: "rep",
      reason: "self_harm",
      note: null,
      reporterCount: 3,
      hiddenNow: true,
      createdAt: "2026-12-22T00:00:00.000Z",
    });
    expect(mail.html).toContain(escape(`Worn 2026-12-22 · "quote" & <tag>`));
    expect(mail.html).not.toContain("<tag>");
    expect(mail.text).toContain("Hidden automatically: 3 people have reported it.");
    expect(mail.text).toContain(`POST /admin/unhide {"targetType":"outfit","targetId":"o1"}`);
    expect(mail.subject).toBe("Report: Self-harm, outfit by @owner");
     expect(mail.text).toContain(`POST /admin/remove {"targetType":"outfit","targetId":"o1"}`);
  });

  it("names the suspend call for an account", () => {
    const mail = reportEmail({
      reportId: "r2", targetType: "user", targetId: "u9", targetSummary: "@troll", ownerHandle: "troll", reporterHandle: "rep",
      reason: "harassment", note: "keeps messaging", reporterCount: 1, hiddenNow: false, createdAt: "2026-12-22T00:00:00.000Z",
    });
    expect(mail.text).toContain(`POST /admin/suspend {"userId":"u9"}`);
    expect(mail.html).toContain(escape(`POST /admin/suspend {"userId":"u9"}`));
    expect(mail.text).not.toContain("/admin/unhide");
  });
});

describe("admin remove and suspend", () => {
  const admin = (path: string, body: unknown, secret = ADMIN) =>
    call("POST", path, { body, env: { ADMIN_SECRET: ADMIN }, headers: { Authorization: `Bearer ${secret}` } });

  it("needs the admin secret", async () => {
    const id = crypto.randomUUID();
    expect((await admin("/admin/remove", { targetType: "outfit", targetId: id }, "wrong")).status).toBe(401);
    expect((await admin("/admin/suspend", { userId: id }, "wrong")).status).toBe(401);
    expect((await call("POST", "/admin/suspend", { body: { userId: id } })).status).toBe(404); // no ADMIN_SECRET set
  });

  it("removes a reported outfit with its photos and comments, and a single comment", async () => {
    const owner = await signIn("removed");
    const viewer = await signIn("reporter");
    const slots = await uploadSlots(owner.token);
    expect((await putSlot(slots.photo)).status).toBe(200);
    const outfit = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-22", isPublic: true, photoKey: slots.photo.key } })).json;
    const comment = (await api("POST", `/outfits/${outfit.id}/comments`, { token: viewer.token, body: { body: "nice" } })).json;
    expect((await report(viewer, "outfit", outfit.id)).status).toBe(201);

    const other = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-22", isPublic: true } })).json;
    const lone = (await api("POST", `/outfits/${other.id}/comments`, { token: viewer.token, body: { body: "hm" } })).json;
    const removedComment = await admin("/admin/remove", { targetType: "comment", targetId: lone.id });
    expect(removedComment).toEqual({ status: 200, json: { removed: true, reviewedReports: 0 } });
    expect((await api("GET", `/outfits/${other.id}/comments`, { token: owner.token })).json.comments).toEqual([]);

    expect(await admin("/admin/remove", { targetType: "outfit", targetId: outfit.id })).toEqual({ status: 200, json: { removed: true, reviewedReports: 1 } });
    expect((await api("GET", `/outfits/${outfit.id}`, { token: owner.token })).status).toBe(404);
    expect(await env.BUCKET.head(slots.photo.key)).toBeNull();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM comments WHERE id = ?").bind(comment.id).first("n")).toBe(0);

    expect((await admin("/admin/remove", { targetType: "outfit", targetId: outfit.id })).status).toBe(404);
    expect((await admin("/admin/remove", { targetType: "user", targetId: owner.user.id })).status).toBe(400);
  });

  it("suspends: hidden, signed out, can't sign in again; unsuspend restores sign-in", async () => {
    const bad = await signIn("suspended");
    const viewer = await signIn("watcher");
    const outfit = (await api("POST", "/outfits", { token: bad.token, body: { wornOn: "2026-12-22", isPublic: true } })).json;

    expect(await admin("/admin/suspend", { userId: bad.user.id })).toEqual({ status: 200, json: { suspended: true, reviewedReports: 0 } });
    expect((await api("GET", "/me", { token: bad.token })).status).toBe(401);
    const again = await api("POST", "/auth/dev", { body: { handle: bad.user.handle } });
    expect(again.status).toBe(403);
    expect(again.json.error).toBe("This account has been suspended for breaking the Terms of use.");
    expect((await api("GET", `/users/${bad.user.id}`, { token: viewer.token })).status).toBe(404);
    expect((await api("GET", `/outfits/${outfit.id}/entry`, { token: viewer.token })).status).toBe(404);

    expect((await admin("/admin/unsuspend", { userId: bad.user.id })).status).toBe(200);
    expect((await api("GET", "/me", { token: bad.token })).status).toBe(401); // old sessions stay revoked
    const back = await api("POST", "/auth/dev", { body: { handle: bad.user.handle } });
    expect(back.status).toBe(200);
    expect((await api("GET", "/me", { token: back.json.token })).status).toBe(200);
    expect((await api("GET", `/users/${bad.user.id}`, { token: viewer.token })).status).toBe(200);

    expect((await admin("/admin/unsuspend", { userId: bad.user.id })).status).toBe(404);
    expect((await admin("/admin/suspend", { userId: crypto.randomUUID() })).status).toBe(404);
  });
});
