import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { generateCode, MAX_ATTEMPTS, MAX_SENDS_PER_HOUR } from "../src/lib/email-codes";
import { api, BASE, signIn, type Json } from "./helpers";

/** A fresh client IP per call site, so the shared per-IP limiter never couples tests. */
const ip = () => ({ "CF-Connecting-IP": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
const freshEmail = () => `Person.${crypto.randomUUID().slice(0, 8)}@Example.COM `;
const freshHandle = () => `h_${crypto.randomUUID().slice(0, 8)}`;

const start = (email: string, headers = ip()) => api("POST", "/auth/email/start", { body: { email }, headers });
const verify = (body: Json, headers = ip()) => api("POST", "/auth/email/verify", { body, headers });

describe("email sign-in", () => {
  it("signs up with a handle, then signs in again with a new code; email is normalised", async () => {
    const email = freshEmail();
    const handle = freshHandle();
    const first = await start(email);
    expect(first.status).toBe(200);
    expect(first.json.isNewUser).toBe(true);
    expect(first.json.devCode).toMatch(/^\d{6}$/);

    const created = await verify({ email, code: first.json.devCode, handle, displayName: "Ada" });
    expect(created.status).toBe(201);
    expect(created.json.user).toMatchObject({ handle, displayName: "Ada" });
    const normalised = email.trim().toLowerCase();
    expect(created.json.user.email).toBe(normalised); // your own Me carries it
    const me = await api("GET", "/me", { token: created.json.token });
    expect(me.json).toMatchObject({ id: created.json.user.id, email: normalised });

    // Same address, different case and spacing: the same account.
    const again = await start(email.trim().toLowerCase());
    expect(again.json.isNewUser).toBe(false);
    const signedIn = await verify({ email: ` ${email.toUpperCase()}`, code: again.json.devCode, handle: "ignored_handle" });
    expect(signedIn.status).toBe(200);
    expect(signedIn.json.user.id).toBe(created.json.user.id);
    expect(signedIn.json.user.handle).toBe(handle);

    // Codes are single use.
    expect((await verify({ email, code: again.json.devCode })).status).toBe(401);
  });

  it("shows the email only to its owner, never on public users", async () => {
    const email = freshEmail();
    const handle = freshHandle();
    const owner = (await verify({ email, code: (await start(email)).json.devCode, handle })).json;
    const normalised = email.trim().toLowerCase();
    const patched = await api("PATCH", "/me", { token: owner.token, body: { displayName: "Owner" } });
    expect(patched.json).toMatchObject({ displayName: "Owner", email: normalised });

    const viewer = await signIn("viewer");
    expect(viewer.user.email).toBeNull(); // dev accounts have none
    const outfit = (await api("POST", "/outfits", { token: owner.token, body: { wornOn: "2026-12-22", isPublic: true } })).json;
    await api("POST", `/outfits/${outfit.id}/comments`, { token: owner.token, body: { body: "mine" } });
    await api("POST", `/users/${owner.user.id}/follow`, { token: viewer.token });

    const publicViews = [
      await api("GET", `/users/${owner.user.id}`, { token: viewer.token }),
      await api("GET", `/users?handle=${handle}`, { token: viewer.token }),
      await api("GET", `/users/${owner.user.id}/outfits`, { token: viewer.token }),
      await api("GET", "/feed", { token: viewer.token }),
      await api("GET", `/outfits/${outfit.id}/entry`, { token: viewer.token }),
      await api("GET", `/outfits/${outfit.id}/comments`, { token: viewer.token }),
    ];
    for (const res of publicViews) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.json)).not.toContain(normalised);
      expect(JSON.stringify(res.json)).not.toContain('"email"');
    }
    expect(JSON.stringify(publicViews[3]!.json)).toContain(owner.user.id); // the feed did include the owner
  });

  it("rejects a wrong code, locks after 5 tries, and a new code resets it", async () => {
    const email = freshEmail();
    const { devCode } = (await start(email)).json;
    const wrong = devCode === "000000" ? "111111" : "000000";
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      const res = await verify({ email, code: wrong, handle: freshHandle() });
      expect(res.status).toBe(401);
      expect(res.json.error).toBe("That code isn't right.");
    }
    expect((await verify({ email, code: wrong })).status).toBe(401);
    // The 6th try fails even with the right code.
    const locked = await verify({ email, code: devCode, handle: freshHandle() });
    expect(locked.json.error).toBe("Too many wrong codes. Ask for a new one.");

    const fresh = (await start(email)).json.devCode;
    expect((await verify({ email, code: fresh, handle: freshHandle() })).status).toBe(201);
  });

  it("expires codes after 10 minutes", async () => {
    const email = freshEmail();
    const { devCode } = (await start(email)).json;
    const later = Date.now() + 10 * 60 * 1000 + 1000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      const res = await verify({ email, code: devCode, handle: freshHandle() });
      expect(res.status).toBe(401);
      expect(res.json.error).toBe("That code has expired. Ask for a new one.");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("one-step sign-up: a taken handle is a 409 that keeps the code usable", async () => {
    const taken = freshHandle();
    const owner = freshEmail();
    await verify({ email: owner, code: (await start(owner)).json.devCode, handle: taken });

    const email = freshEmail();
    const { devCode } = (await start(email)).json;
    const conflict = await verify({ email, code: devCode, handle: taken.toUpperCase() });
    expect(conflict.status).toBe(409);
    expect(conflict.json.details[0].path).toBe("handle");
    expect((await verify({ email, code: devCode, handle: freshHandle() })).status).toBe(201);
  });

  it("checks handle availability with the PATCH /me rules", async () => {
    const taken = freshHandle();
    const owner = freshEmail();
    await verify({ email: owner, code: (await start(owner)).json.devCode, handle: taken });

    const check = (h: string) => api("GET", `/auth/handle-available?handle=${encodeURIComponent(h)}`, { headers: ip() });
    expect((await check(taken)).json).toEqual({ available: false });
    expect((await check(taken.toUpperCase())).json).toEqual({ available: false });
    expect((await check(freshHandle())).json).toEqual({ available: true });
    expect((await check("ab")).status).toBe(400);
    expect((await check("no spaces")).status).toBe(400);
  });

  it("validates input", async () => {
    expect((await start("not-an-email")).status).toBe(400);
    expect((await verify({ email: freshEmail(), code: "12345" })).status).toBe(400);
    expect((await verify({ email: freshEmail(), code: "123456", handle: freshHandle() })).status).toBe(401); // no code issued
  });

  it(`caps new codes at ${MAX_SENDS_PER_HOUR} per email per hour`, async () => {
    const email = freshEmail();
    for (let i = 0; i < MAX_SENDS_PER_HOUR; i++) expect((await start(email)).status).toBe(200);
    const res = await start(email);
    expect(res.status).toBe(429);
    expect(res.json.error).toBe("Too many codes for this email. Try again in an hour.");
  });

  it("generates uniform 6-digit codes", () => {
    const codes = Array.from({ length: 2000 }, generateCode);
    expect(codes.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(1990);
  });
});

describe("email sign-in in production", () => {
  async function prodCall(path: string, body: unknown, extra: Partial<Env>) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...ip() }, body: JSON.stringify(body) }),
      { ...env, ENVIRONMENT: "production", ...extra },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return { status: res.status, json: (await res.json()) as Json };
  }

  it("sends through the EMAIL binding and never returns the code", async () => {
    const sent: Json[] = [];
    const EMAIL = { send: async (m: Json) => (sent.push(m), { messageId: "m1" }) } as unknown as SendEmail;
    const email = freshEmail();
    const res = await prodCall("/auth/email/start", { email }, { EMAIL, EMAIL_FROM: "Fitlog <login@fitlog.test>" });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ isNewUser: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ from: "Fitlog <login@fitlog.test>", to: email.trim().toLowerCase() });
    const code = /(\d{6}) is your Fitlog code/.exec(sent[0]!.subject)![1]!;
    expect(sent[0]!.text).toContain(code);
    // The code is in the HTML body twice: the hidden preheader and the large display line.
    expect(sent[0]!.html.split(code).length - 1).toBeGreaterThanOrEqual(2);
    expect(sent[0]!.html).toContain("Didot");

    const ok = await prodCall("/auth/email/verify", { email, code, handle: freshHandle() }, {});
    expect(ok.status).toBe(201);
  });

  it("is 503 when email isn't configured, and 502 when sending fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await prodCall("/auth/email/start", { email: freshEmail() }, { EMAIL: undefined, EMAIL_FROM: undefined } as unknown as Partial<Env>)).status).toBe(503);
      const failing = { send: async () => { throw new Error("E_SENDER_DOMAIN_NOT_AVAILABLE"); } } as unknown as SendEmail;
      const res = await prodCall("/auth/email/start", { email: freshEmail() }, { EMAIL: failing, EMAIL_FROM: "x@fitlog.test" });
      expect(res.status).toBe(502);
      expect(res.json.error).toBe("Couldn't send the email. Try again.");
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("code-first sign-up (verify without a handle, then complete)", () => {
  const complete = (body: Json, headers = ip()) => api("POST", "/auth/email/complete", { body, headers });

  it("checks the code first, then creates the account with the ticket and a handle", async () => {
    const email = freshEmail();
    const { devCode } = (await start(email)).json;
    const wrongFirst = await verify({ email, code: devCode === "000000" ? "111111" : "000000" });
    expect(wrongFirst.status).toBe(401); // a wrong code shows before any handle is chosen

    const step = await verify({ email, code: devCode });
    expect(step.status).toBe(200);
    expect(step.json).toMatchObject({ needsHandle: true });
    expect(typeof step.json.signupTicket).toBe("string");
    expect(Date.parse(step.json.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(step.json).not.toHaveProperty("token");
    // The code is spent.
    expect((await verify({ email, code: devCode })).status).toBe(401);

    const handle = freshHandle();
    const done = await complete({ signupTicket: step.json.signupTicket, handle, displayName: "Ada" });
    expect(done.status).toBe(201);
    expect(done.json.user).toMatchObject({ handle, displayName: "Ada", email: email.trim().toLowerCase() });
    expect((await api("GET", "/me", { token: done.json.token })).status).toBe(200);

    // Single use: the account exists now.
    const again = await complete({ signupTicket: step.json.signupTicket, handle: freshHandle() });
    expect(again.status).toBe(409);
  });

  it("keeps the ticket usable after a taken or blocked handle", async () => {
    const taken = freshHandle();
    const owner = freshEmail();
    await verify({ email: owner, code: (await start(owner)).json.devCode, handle: taken });

    const email = freshEmail();
    const ticket = (await verify({ email, code: (await start(email)).json.devCode })).json.signupTicket;
    const conflict = await complete({ signupTicket: ticket, handle: taken });
    expect(conflict.status).toBe(409);
    expect(conflict.json.details[0].path).toBe("handle");
    expect((await complete({ signupTicket: ticket, handle: "fuck_off" })).status).toBe(400);
    expect((await complete({ signupTicket: ticket, handle: freshHandle() })).status).toBe(201);
  });

  it("still counts wrong codes and locks out without a handle", async () => {
    const email = freshEmail();
    const { devCode } = (await start(email)).json;
    const wrong = devCode === "000000" ? "111111" : "000000";
    for (let i = 0; i < MAX_ATTEMPTS; i++) expect((await verify({ email, code: wrong })).status).toBe(401);
    const locked = await verify({ email, code: devCode });
    expect(locked.status).toBe(401);
    expect(locked.json.error).toBe("Too many wrong codes. Ask for a new one.");
  });

  it("refuses forged, expired and session tokens as tickets, and a ticket as a session", async () => {
    const { issueSignupTicket } = await import("../src/lib/signup-ticket");
    const secret = "test-session-secret-0123456789abcdef";
    const expired = (await issueSignupTicket("old@example.com", secret, Date.now() - 16 * 60 * 1000)).ticket;
    const forged = (await issueSignupTicket("x@example.com", "another-secret")).ticket;
    const session = (await signIn("ticketless")).token;
    for (const signupTicket of [expired, forged, session, "nope"]) {
      const res = await complete({ signupTicket, handle: freshHandle() });
      expect(res.status, signupTicket.slice(0, 12)).toBe(401);
    }
    const email = freshEmail();
    const ticket = (await verify({ email, code: (await start(email)).json.devCode })).json.signupTicket;
    expect((await api("GET", "/me", { token: ticket })).status).toBe(401);
  });

  it("signs an existing account straight in, ignoring the missing handle", async () => {
    const email = freshEmail();
    await verify({ email, code: (await start(email)).json.devCode, handle: freshHandle() });
    const res = await verify({ email, code: (await start(email)).json.devCode });
    expect(res.status).toBe(200);
    expect(res.json).toHaveProperty("token");
  });
});
