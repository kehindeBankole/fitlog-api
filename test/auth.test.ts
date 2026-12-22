import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { sign } from "hono/utils/jwt/jwt";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import { issueSession } from "../src/lib/session";
import { api, BASE, signIn } from "./helpers";

const SECRET = "test-session-secret-0123456789abcdef";

describe("auth middleware", () => {
  it("rejects requests with no bearer token", async () => {
    const res = await api("GET", "/me");
    expect(res.status).toBe(401);
    expect(res.json).toEqual({ error: "Missing bearer token" });
  });

  it("rejects a malformed token", async () => {
    const res = await api("GET", "/outfits", { token: "not-a-jwt" });
    expect(res.status).toBe(401);
    expect(res.json.error).toBe("Invalid or expired session");
  });

  it("rejects a token signed with another secret", async () => {
    const { user } = await signIn();
    const { token } = await issueSession(user.id, "some-other-secret");
    expect((await api("GET", "/me", { token })).status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const { user } = await signIn();
    const { token } = await issueSession(user.id, SECRET, { now: Date.now() - 31 * 24 * 3600 * 1000 });
    expect((await api("GET", "/me", { token })).status).toBe(401);
  });

  it("rejects a token with the wrong issuer", async () => {
    const { user } = await signIn();
    const now = Math.floor(Date.now() / 1000);
    const token = await sign({ sub: user.id, iss: "someone-else", iat: now, exp: now + 60 }, SECRET, "HS256");
    expect((await api("GET", "/me", { token })).status).toBe(401);
  });

  it("rejects a valid token for a user that no longer exists", async () => {
    const { token } = await issueSession(crypto.randomUUID(), SECRET);
    expect((await api("GET", "/me", { token })).status).toBe(401);
  });

  it("accepts a valid session and returns the current user", async () => {
    const { token, user } = await signIn("meuser");
    const res = await api("GET", "/me", { token });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(user);
    expect(Object.keys(res.json).sort()).toEqual(["avatarUrl", "createdAt", "displayName", "email", "handle", "id"]);
  });

  it("leaves /health public", async () => {
    expect(await api("GET", "/health")).toEqual({ status: 200, json: { ok: true } });
  });
});

describe("POST /auth/dev", () => {
  it("creates a user once, then signs the same user in again", async () => {
    const first = await api("POST", "/auth/dev", { body: { handle: "Repeat_User", displayName: "Rae" } });
    expect(first.status).toBe(201);
    expect(first.json.user).toMatchObject({ handle: "repeat_user", displayName: "Rae", avatarUrl: null });
    expect(typeof first.json.token).toBe("string");
    expect(new Date(first.json.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const second = await api("POST", "/auth/dev", { body: { handle: "repeat_user" } });
    expect(second.status).toBe(200);
    expect(second.json.user.id).toBe(first.json.user.id);
  });

  it("is not available outside development", async () => {
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request(`${BASE}/auth/dev`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: "prod_user" }),
      }),
      { ...env, ENVIRONMENT: "production" },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
  });
});

const NONCE = "8c1f0a6e-3b7d-4e1a-9f2c-5d6e7f8a9b0c";

describe("POST /auth/apple", () => {
  it("returns 401 for a token that is not a valid Apple JWT", async () => {
    const res = await api("POST", "/auth/apple", { body: { identityToken: "a.b.c", nonce: NONCE } });
    expect(res.status).toBe(401);
  });

  it("returns 400 when the nonce is missing", async () => {
    const res = await api("POST", "/auth/apple", { body: { identityToken: "a.b.c" } });
    expect(res.status).toBe(400);
    expect(res.json.details[0].path).toBe("nonce");
  });

  it("returns 400 when identityToken is missing", async () => {
    const res = await api("POST", "/auth/apple", { body: {} });
    expect(res.status).toBe(400);
    expect(res.json.details[0].path).toBe("identityToken");
  });
});
