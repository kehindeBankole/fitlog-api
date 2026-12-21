import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { sha256Hex } from "../src/lib/apple";
import { appleClientSecret, resetAppleTokenWarningForTests } from "../src/lib/apple-tokens";
import { open, seal } from "../src/lib/secret-box";
import { BASE } from "./helpers";

const BUNDLE = "com.kehinde.fitlog";
const RAW_NONCE = "raw-nonce-0123456789abcdef";

const b64url = (data: string | ArrayBuffer) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const decodePart = (part: string) => JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));

// Apple's identity-token signing key (RS256), served from the mocked JWKS endpoint.
const appleKid = `test-${crypto.randomUUID()}`;
const appleRsa = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const appleJwk = { ...((await crypto.subtle.exportKey("jwk", appleRsa.publicKey)) as JsonWebKey), kid: appleKid, alg: "RS256" };

// Our .p8 (ES256), as the APPLE_PRIVATE_KEY secret.
const p8 = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
const p8Pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...new Uint8Array((await crypto.subtle.exportKey("pkcs8", p8.privateKey)) as ArrayBuffer)))}\n-----END PRIVATE KEY-----\n`;
const appleSecrets = { APPLE_TEAM_ID: "TEAM123456", APPLE_KEY_ID: "KEY1234567", APPLE_PRIVATE_KEY: p8Pem };

async function identityToken(sub: string) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid: appleKid }));
  const body = b64url(JSON.stringify({ iss: "https://appleid.apple.com", aud: BUNDLE, sub, iat: now, exp: now + 600, nonce: await sha256Hex(RAW_NONCE) }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", appleRsa.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

/** Stub of appleid.apple.com. Records token and revoke calls. */
function mockApple(opts: { tokenStatus?: number; tokenSub?: (code: string) => string; revokeStatus?: number } = {}) {
  const calls: { url: string; form: URLSearchParams }[] = [];
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://appleid.apple.com/auth/keys") return Response.json({ keys: [appleJwk] });
    if (url === "https://appleid.apple.com/auth/token" || url === "https://appleid.apple.com/auth/revoke") {
      const form = new URLSearchParams(String(init?.body ?? ""));
      calls.push({ url, form });
      if (url.endsWith("/token")) {
        if (opts.tokenStatus && opts.tokenStatus !== 200) return Response.json({ error: "invalid_grant" }, { status: opts.tokenStatus });
        const code = form.get("code") ?? "";
        const sub = opts.tokenSub?.(code) ?? code.replace("code-for-", "");
        return Response.json({ access_token: "a", token_type: "Bearer", expires_in: 3600, refresh_token: `refresh-${code}`, id_token: `x.${b64url(JSON.stringify({ sub }))}.y` });
      }
      return new Response(null, { status: opts.revokeStatus ?? 200 });
    }
    return realFetch(input, init);
  });
  return calls;
}

async function call(method: string, path: string, opts: { body?: unknown; token?: string; secrets?: boolean } = {}) {
  const ctx = createExecutionContext();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
    opts.secrets === false ? env : { ...env, ...appleSecrets },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function appleSignIn(sub: string, opts: { code?: string | null; secrets?: boolean } = {}) {
  const code = opts.code === undefined ? `code-for-${sub}` : opts.code;
  return call("POST", "/auth/apple", {
    body: { identityToken: await identityToken(sub), nonce: RAW_NONCE, ...(code ? { authorizationCode: code } : {}) },
    secrets: opts.secrets,
  });
}

const storedToken = (userId: string) =>
  env.DB.prepare("SELECT apple_refresh_token AS t FROM users WHERE id = ?").bind(userId).first<{ t: string | null }>().then((r) => r?.t ?? null);

beforeEach(() => resetAppleTokenWarningForTests());
afterEach(() => vi.restoreAllMocks());

describe("secret box", () => {
  it("round-trips, and rejects another secret, purpose or a tampered value", async () => {
    const sealed = await seal("r.token", "secret-a", "p");
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain("r.token");
    expect(await open(sealed, "secret-a", "p")).toBe("r.token");
    expect(await open(sealed, "secret-b", "p")).toBeNull();
    expect(await open(sealed, "secret-a", "other")).toBeNull();
    expect(await open(`${sealed.slice(0, -2)}AA`, "secret-a", "p")).toBeNull();
    expect(await seal("r.token", "secret-a", "p")).not.toBe(sealed); // fresh IV each time
  });
});

describe("Apple client secret", () => {
  it("is an ES256 JWT Apple can verify with the .p8's public key", async () => {
    const jwt = await appleClientSecret({ teamId: "TEAM123456", keyId: "KEY1234567", privateKey: p8Pem, clientId: BUNDLE }, 1_800_000_000);
    const [h, p, s] = jwt.split(".") as [string, string, string];
    expect(decodePart(h)).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(decodePart(p)).toEqual({ iss: "TEAM123456", iat: 1_800_000_000, exp: 1_800_000_300, aud: "https://appleid.apple.com", sub: BUNDLE });
    const sig = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (ch) => ch.charCodeAt(0));
    expect(sig.length).toBe(64); // raw r || s
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, p8.publicKey, sig, new TextEncoder().encode(`${h}.${p}`));
    expect(ok).toBe(true);
  });
});

describe("Sign in with Apple: refresh token and revocation", () => {
  it("stores the refresh token sealed at sign-in, and revokes it on DELETE /me", async () => {
    const calls = mockApple();
    const sub = `001.${crypto.randomUUID()}`;
    const signIn = await appleSignIn(sub);
    expect(signIn.status).toBe(201);
    expect(signIn.json.user).not.toHaveProperty("appleRefreshToken");

    expect(calls.map((c) => c.url)).toEqual(["https://appleid.apple.com/auth/token"]);
    const token = calls[0]!.form;
    expect(Object.fromEntries(token)).toMatchObject({ client_id: BUNDLE, code: `code-for-${sub}`, grant_type: "authorization_code" });
    expect(decodePart(token.get("client_secret")!.split(".")[1]!)).toMatchObject({ iss: "TEAM123456", sub: BUNDLE });

    const sealed = await storedToken(signIn.json.user.id);
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain(`refresh-code-for-${sub}`);

    const del = await call("DELETE", "/me", { token: signIn.json.token });
    expect(del.status).toBe(204);
    const revoke = calls.at(-1)!;
    expect(revoke.url).toBe("https://appleid.apple.com/auth/revoke");
    expect(Object.fromEntries(revoke.form)).toMatchObject({ client_id: BUNDLE, token: `refresh-code-for-${sub}`, token_type_hint: "refresh_token" });
    expect(await storedToken(signIn.json.user.id)).toBeNull(); // the row is gone
  });

  it("a later sign-in replaces the stored token", async () => {
    mockApple();
    const sub = `001.${crypto.randomUUID()}`;
    const first = await appleSignIn(sub);
    const before = await storedToken(first.json.user.id);
    const again = await appleSignIn(sub, { code: `code-for-${sub}` });
    expect(again.status).toBe(200);
    const after = await storedToken(first.json.user.id);
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
  });

  it("without the Apple key: no Apple calls, sign-in and deletion work, one warning", async () => {
    const calls = mockApple();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = await appleSignIn(`001.${crypto.randomUUID()}`, { secrets: false });
    const b = await appleSignIn(`001.${crypto.randomUUID()}`, { secrets: false });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await storedToken(a.json.user.id)).toBeNull();
    expect((await call("DELETE", "/me", { token: a.json.token, secrets: false })).status).toBe(204);
    expect(calls).toEqual([]);
    expect(warn.mock.calls.filter(([m]) => String(m).includes("apple key not configured"))).toHaveLength(1);
  });

  it("no authorizationCode: nothing to exchange", async () => {
    const calls = mockApple();
    const res = await appleSignIn(`001.${crypto.randomUUID()}`, { code: null });
    expect(res.status).toBe(201);
    expect(calls).toEqual([]);
  });

  it.each([
    ["Apple rejects the code", { tokenStatus: 400 }],
    ["the code belongs to another Apple account", { tokenSub: () => "someone-else" }],
  ])("%s: sign-in still succeeds, nothing stored", async (_, opts) => {
    mockApple(opts);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await appleSignIn(`001.${crypto.randomUUID()}`);
    expect(res.status).toBe(201);
    expect(await storedToken(res.json.user.id)).toBeNull();
  });

  it("a failed revoke does not block deleting the account", async () => {
    const calls = mockApple({ revokeStatus: 503 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const signIn = await appleSignIn(`001.${crypto.randomUUID()}`);
    const del = await call("DELETE", "/me", { token: signIn.json.token });
    expect(del.status).toBe(204);
    expect(calls.at(-1)!.url).toBe("https://appleid.apple.com/auth/revoke");
    expect(await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(signIn.json.user.id).first()).toBeNull();
  });

  it("rejects a mismatched nonce before talking to the token endpoint", async () => {
    const calls = mockApple();
    const res = await call("POST", "/auth/apple", {
      body: { identityToken: await identityToken(`001.${crypto.randomUUID()}`), nonce: "a-different-raw-nonce-123", authorizationCode: "c" },
    });
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });
});
