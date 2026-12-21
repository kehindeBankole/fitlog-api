/**
 * Verifies Sign in with Apple identity tokens (RS256 JWTs) with WebCrypto.
 * https://developer.apple.com/documentation/sign_in_with_apple/sign_in_with_apple_rest_api/verifying_a_user
 */

export const APPLE_ISSUER = "https://appleid.apple.com";
const APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys";
const CLOCK_SKEW_SECONDS = 60;
const JWKS_TTL_MS = 60 * 60 * 1000;

export type AppleJwk = JsonWebKey & { kid: string; alg?: string };
/** `nonce` is the claim as Apple put it in the token: the SHA-256 hex the app set on the request. */
export type AppleIdentity = { sub: string; email?: string; nonce?: string };
export type JwksLoader = (forceRefresh: boolean) => Promise<AppleJwk[]>;

export class AppleTokenError extends Error {}

// Apple's public keys are shared by every request, so caching them per isolate is safe.
let cached: { keys: AppleJwk[]; fetchedAt: number } | undefined;

export const fetchAppleJwks: JwksLoader = async (forceRefresh) => {
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_TTL_MS) return cached.keys;
  const res = await fetch(APPLE_JWKS_URL);
  if (!res.ok) throw new Error(`Apple JWKS fetch failed: ${res.status}`);
  const body = (await res.json()) as { keys?: AppleJwk[] };
  if (!Array.isArray(body.keys)) throw new Error("Apple JWKS response has no keys");
  cached = { keys: body.keys, fetchedAt: Date.now() };
  return body.keys;
};

const b64urlToBytes = (s: string): Uint8Array<ArrayBuffer> => {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const decodeJson = (part: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(new TextDecoder().decode(b64urlToBytes(part)));
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch {}
  throw new AppleTokenError("Malformed identity token");
};

export async function verifyAppleIdentityToken(
  token: string,
  bundleId: string,
  loadKeys: JwksLoader = fetchAppleJwks,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<AppleIdentity> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AppleTokenError("Malformed identity token");
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  const header = decodeJson(headerPart);
  if (header.alg !== "RS256" || typeof header.kid !== "string") {
    throw new AppleTokenError("Unsupported token algorithm");
  }

  let jwk = (await loadKeys(false)).find((k) => k.kid === header.kid);
  // Apple rotates keys; refetch once if the kid is unknown.
  jwk ??= (await loadKeys(true)).find((k) => k.kid === header.kid);
  if (!jwk) throw new AppleTokenError("Unknown signing key");

  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(signaturePart), signed);
  if (!valid) throw new AppleTokenError("Invalid token signature");

  const claims = decodeJson(payloadPart);
  if (claims.iss !== APPLE_ISSUER) throw new AppleTokenError("Invalid token issuer");
  const aud = claims.aud;
  const audOk = Array.isArray(aud) ? aud.includes(bundleId) : aud === bundleId;
  if (!audOk) throw new AppleTokenError("Invalid token audience");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < nowSeconds) {
    throw new AppleTokenError("Token expired");
  }
  if (typeof claims.sub !== "string" || !claims.sub) throw new AppleTokenError("Token has no subject");

  return {
    sub: claims.sub,
    email: typeof claims.email === "string" ? claims.email : undefined,
    nonce: typeof claims.nonce === "string" ? claims.nonce : undefined,
  };
}

/** Lowercase hex SHA-256 of a UTF-8 string, as the app computes it for `request.nonce`. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Replay protection: the app makes a random nonce, gives Apple its SHA-256, and sends us the raw value.
 * The token is only accepted if its `nonce` claim is the hash of what we were sent.
 */
export async function nonceMatches(rawNonce: string, claim: string | undefined): Promise<boolean> {
  if (!claim) return false;
  return (await sha256Hex(rawNonce)) === claim.toLowerCase();
}
