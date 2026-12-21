import { describe, expect, it } from "vitest";
import { AppleTokenError, nonceMatches, sha256Hex, verifyAppleIdentityToken, type AppleJwk } from "../src/lib/apple";

const BUNDLE = "com.kehinde.fitlog";
const now = Math.floor(Date.now() / 1000);

const b64url = (data: string | ArrayBuffer) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function keyPair(kid: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { privateKey: pair.privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } as AppleJwk };
}

async function appleToken(privateKey: CryptoKey, kid: string, claims: Record<string, unknown>) {
  const head = b64url(JSON.stringify({ alg: "RS256", kid }));
  const body = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

const validClaims = { iss: "https://appleid.apple.com", aud: BUNDLE, sub: "001234.abc", exp: now + 600, iat: now };

describe("verifyAppleIdentityToken", async () => {
  const k1 = await keyPair("k1");
  const loader = async () => [k1.jwk];

  it("accepts a correctly signed token", async () => {
    const token = await appleToken(k1.privateKey, "k1", { ...validClaims, email: "a@privaterelay.appleid.com" });
    await expect(verifyAppleIdentityToken(token, BUNDLE, loader)).resolves.toEqual({
      sub: "001234.abc",
      email: "a@privaterelay.appleid.com",
    });
  });

  it.each([
    ["wrong audience", { aud: "com.someone.else" }, "Invalid token audience"],
    ["wrong issuer", { iss: "https://evil.example" }, "Invalid token issuer"],
    ["expired", { exp: now - 3600 }, "Token expired"],
    ["missing subject", { sub: "" }, "Token has no subject"],
  ])("rejects a token with %s", async (_, override, message) => {
    const token = await appleToken(k1.privateKey, "k1", { ...validClaims, ...override });
    await expect(verifyAppleIdentityToken(token, BUNDLE, loader)).rejects.toThrow(new AppleTokenError(message));
  });

  it("rejects a token signed by a different key", async () => {
    const other = await keyPair("k1");
    const token = await appleToken(other.privateKey, "k1", validClaims);
    await expect(verifyAppleIdentityToken(token, BUNDLE, loader)).rejects.toThrow("Invalid token signature");
  });

  it("rejects a non-RS256 token", async () => {
    const token = `${b64url(JSON.stringify({ alg: "HS256", kid: "k1" }))}.${b64url(JSON.stringify(validClaims))}.sig`;
    await expect(verifyAppleIdentityToken(token, BUNDLE, loader)).rejects.toThrow("Unsupported token algorithm");
  });

  it("refetches keys once when the kid is unknown (key rotation)", async () => {
    const k2 = await keyPair("k2");
    const calls: boolean[] = [];
    const rotating = async (force: boolean) => {
      calls.push(force);
      return force ? [k1.jwk, k2.jwk] : [k1.jwk];
    };
    const token = await appleToken(k2.privateKey, "k2", validClaims);
    await expect(verifyAppleIdentityToken(token, BUNDLE, rotating)).resolves.toMatchObject({ sub: "001234.abc" });
    expect(calls).toEqual([false, true]);
  });

  it("rejects an unknown kid after refetching", async () => {
    const k3 = await keyPair("k3");
    const token = await appleToken(k3.privateKey, "k3", validClaims);
    await expect(verifyAppleIdentityToken(token, BUNDLE, loader)).rejects.toThrow("Unknown signing key");
  });
});

describe("Apple nonce", async () => {
  const k1 = await keyPair("k1");
  const loader = async () => [k1.jwk];
  const raw = "3f6a1c2e-raw-nonce-from-the-app";

  it("hashes like the app does (SHA-256, lowercase hex)", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("returns the token's nonce claim, which matches the raw nonce's hash", async () => {
    const token = await appleToken(k1.privateKey, "k1", { ...validClaims, nonce: await sha256Hex(raw) });
    const identity = await verifyAppleIdentityToken(token, BUNDLE, loader);
    expect(await nonceMatches(raw, identity.nonce)).toBe(true);
  });

  it("rejects a different nonce, or a token without one", async () => {
    expect(await nonceMatches("someone-elses-nonce", await sha256Hex(raw))).toBe(false);
    expect(await nonceMatches(raw, undefined)).toBe(false);
    expect(await nonceMatches(raw, raw)).toBe(false); // raw in the claim is not accepted
  });
});
