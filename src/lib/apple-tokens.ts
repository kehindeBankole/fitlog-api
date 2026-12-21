/**
 * Sign in with Apple server-to-server calls: exchange the authorization code for a refresh token
 * at sign-in, and revoke it when the account is deleted (App Store guideline 5.1.1(v)).
 * https://developer.apple.com/documentation/sign_in_with_apple/generate_and_validate_tokens
 * https://developer.apple.com/documentation/sign_in_with_apple/revoke_tokens
 *
 * Needs APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY (the .p8). Without them both steps are
 * skipped and that is logged once per isolate, so the app works before the key exists.
 */
import { APPLE_ISSUER } from "./apple";
import { open, seal } from "./secret-box";

const TOKEN_URL = "https://appleid.apple.com/auth/token";
const REVOKE_URL = "https://appleid.apple.com/auth/revoke";
const CLIENT_SECRET_TTL_SECONDS = 5 * 60;
const SEAL_PURPOSE = "apple-refresh-token";

export type AppleKeyConfig = { teamId: string; keyId: string; privateKey: string; clientId: string };

let warnedUnconfigured = false;

/** The key config, or null (logged once) when any Apple secret is missing. */
export function appleKeyConfig(env: Env): AppleKeyConfig | null {
  if (env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY) {
    return { teamId: env.APPLE_TEAM_ID, keyId: env.APPLE_KEY_ID, privateKey: env.APPLE_PRIVATE_KEY, clientId: env.APPLE_BUNDLE_ID };
  }
  if (!warnedUnconfigured) {
    warnedUnconfigured = true;
    console.warn(JSON.stringify({ msg: "apple key not configured; skipping token exchange and revocation" }));
  }
  return null;
}

const b64url = (data: string | Uint8Array) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** ES256 JWT Apple accepts as `client_secret`. WebCrypto's ECDSA output is already JWS (r || s). */
export async function appleClientSecret(config: AppleKeyConfig, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const header = b64url(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const payload = b64url(
    JSON.stringify({ iss: config.teamId, iat: nowSeconds, exp: nowSeconds + CLIENT_SECRET_TTL_SECONDS, aud: APPLE_ISSUER, sub: config.clientId }),
  );
  const key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(config.privateKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

const subjectOf = (idToken: unknown): string | undefined => {
  if (typeof idToken !== "string") return undefined;
  try {
    const part = idToken.split(".")[1] ?? "";
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
    return typeof json.sub === "string" ? json.sub : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Exchanges the one-time authorization code for a refresh token. Returns null on any failure
 * (logged): sign-in still succeeds, the account just can't be revoked with Apple later.
 * `expectedSub` must match the token response, so a code from another Apple account is ignored.
 */
export async function exchangeAuthorizationCode(config: AppleKeyConfig, code: string, expectedSub: string): Promise<string | null> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: await appleClientSecret(config),
      code,
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) {
    console.error(JSON.stringify({ msg: "apple code exchange failed", status: res.status, body: (await res.text()).slice(0, 200) }));
    return null;
  }
  const body = (await res.json()) as { refresh_token?: unknown; id_token?: unknown };
  if (typeof body.refresh_token !== "string" || !body.refresh_token) {
    console.error(JSON.stringify({ msg: "apple code exchange returned no refresh token" }));
    return null;
  }
  if (subjectOf(body.id_token) !== expectedSub) {
    console.error(JSON.stringify({ msg: "apple code exchange subject mismatch" }));
    return null;
  }
  return body.refresh_token;
}

/** Revokes the refresh token (and the app's access for that Apple ID). True on HTTP 200. */
export async function revokeRefreshToken(config: AppleKeyConfig, refreshToken: string): Promise<boolean> {
  const res = await fetch(REVOKE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: await appleClientSecret(config),
      token: refreshToken,
      token_type_hint: "refresh_token",
    }),
  });
  if (!res.ok) console.error(JSON.stringify({ msg: "apple revoke failed", status: res.status }));
  return res.ok;
}

export const sealRefreshToken = (token: string, env: Env) => seal(token, env.SESSION_SECRET, SEAL_PURPOSE);
export const openRefreshToken = (sealed: string, env: Env) => open(sealed, env.SESSION_SECRET, SEAL_PURPOSE);

/** For tests: reset the once-per-isolate warning. */
export const resetAppleTokenWarningForTests = () => {
  warnedUnconfigured = false;
};
