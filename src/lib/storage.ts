import { AwsClient } from "aws4fetch";
import type { AppContext } from "../types";
import { ApiError } from "./errors";

/**
 * Image storage: R2 object keys in D1, short-lived signed URLs in responses.
 *
 * Production: SigV4-presigned URLs against R2's S3 API (needs R2_ACCOUNT_ID,
 * R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).
 * Development without R2 keys: URLs point at this Worker's /uploads/<key>,
 * HMAC-signed with SESSION_SECRET, backed by the BUCKET binding.
 * Either way the client just PUTs/GETs the URL it was given.
 */

export const GET_URL_TTL_SECONDS = 60 * 60;
export const PUT_URL_TTL_SECONDS = 15 * 60;

type Method = "GET" | "PUT";

const hasR2Credentials = (env: Env) =>
  Boolean(env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_ACCOUNT_ID && !env.R2_ACCOUNT_ID.startsWith("REPLACE"));

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

/** Object keys are namespaced per user so ownership can be checked from the key alone. */
export const userKeyPrefix = (userId: string) => `users/${userId}/`;
export const isOwnedKey = (userId: string, key: string) =>
  key.startsWith(userKeyPrefix(userId)) && !key.includes("..");
export const newObjectKey = (userId: string, name: string, ext: "jpg" | "png") =>
  `${userKeyPrefix(userId)}${crypto.randomUUID()}-${name}.${ext}`;
/** Keys from POST /uploads/avatar. Only these may become an avatar, so replacing one never deletes an outfit photo. */
export const isAvatarKey = (userId: string, key: string) => isOwnedKey(userId, key) && key.endsWith("-avatar.jpg");

async function presignR2(env: Env, method: Method, key: string, ttl: number): Promise<string> {
  const client = new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
  });
  const url = new URL(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${encodeKey(key)}`);
  url.searchParams.set("X-Amz-Expires", String(ttl));
  const signed = await client.sign(new Request(url, { method }), { aws: { signQuery: true } });
  return signed.url;
}

// ---- Development fallback: HMAC-signed Worker URLs ----

const hmacKey = (secret: string) =>
  crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);

const devPayload = (method: Method, key: string, expires: number) =>
  new TextEncoder().encode(`${method}\n${key}\n${expires}`);

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

const fromHex = (hex: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

async function devSignedUrl(c: AppContext, method: Method, key: string, ttl: number): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + ttl;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(c.env.SESSION_SECRET), devPayload(method, key, expires));
  const url = new URL(`/uploads/${encodeKey(key)}`, c.req.url);
  url.searchParams.set("expires", String(expires));
  url.searchParams.set("sig", toHex(sig));
  return url.toString();
}

/** Checks a dev URL's signature (constant-time via WebCrypto) and expiry. */
export async function verifyDevSignature(env: Env, method: Method, key: string, expires: string, sig: string) {
  const exp = Number(expires);
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const sigBytes = fromHex(sig);
  if (!sigBytes) return false;
  return crypto.subtle.verify("HMAC", await hmacKey(env.SESSION_SECRET), sigBytes, devPayload(method, key, exp));
}

// ---- Public API ----

async function urlFor(c: AppContext, method: Method, key: string, ttl: number) {
  if (hasR2Credentials(c.env)) return presignR2(c.env, method, key, ttl);
  if (c.env.ENVIRONMENT === "development") return devSignedUrl(c, method, key, ttl);
  throw new ApiError(500, "Image storage is not configured");
}

/** Short-lived GET URL for an object key. */
export const signedUrl = (c: AppContext, key: string) => urlFor(c, "GET", key, GET_URL_TTL_SECONDS);

/** Signed GET URL, or null when there is no key. */
export const maybeSignedUrl = (c: AppContext, key: string | null) => (key ? signedUrl(c, key) : Promise.resolve(null));

/** Short-lived PUT URL the app uploads the object to directly. */
export const uploadUrl = (c: AppContext, key: string) => urlFor(c, "PUT", key, PUT_URL_TTL_SECONDS);

/** Deletes objects from R2. Missing keys are ignored. */
export async function deleteObjects(env: Env, keys: (string | null)[]) {
  const present = keys.filter((k): k is string => Boolean(k));
  if (present.length) await env.BUCKET.delete(present);
}

/** Deletes every object under a prefix, one listed page (max 1000 keys) at a time. Returns the count. */
export async function deletePrefix(env: Env, prefix: string, pageSize = 1000): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor, limit: pageSize });
    if (page.objects.length) {
      await env.BUCKET.delete(page.objects.map((o) => o.key));
      deleted += page.objects.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return deleted;
}
