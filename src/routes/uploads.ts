import { Hono } from "hono";
import { z } from "zod";
import { isDevelopment, requireAuth } from "../lib/auth";
import { ApiError, notFound } from "../lib/errors";
import { rateLimit } from "../lib/rate-limit";
import { contentTypeFor, newObjectKey, PUT_URL_TTL_SECONDS, uploadUrl, verifyDevSignature } from "../lib/storage";
import { parseJson } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

/** Largest outfit photo, cutout or item crop. The app downsamples to 2048 px, so a PNG stays well under this. */
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
/** Largest profile photo (the app sends a ~512 px JPEG). */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

const imageBytes = z.number().int().min(1).max(MAX_IMAGE_BYTES);

/** Every slot names the exact byte size of the file that will be PUT to it; the URL is signed for that size. */
const body = z
  .object({
    photoBytes: imageBytes.optional(),
    cutoutBytes: imageBytes.optional(),
    /** One entry per item crop (PNG), up to 20. */
    itemImageBytes: z.array(imageBytes).max(20).default([]),
  })
  .refine((b) => b.photoBytes !== undefined || b.cutoutBytes !== undefined || b.itemImageBytes.length > 0, "Ask for at least one slot");

const avatarBody = z.object({ bytes: z.number().int().min(1).max(MAX_AVATAR_BYTES) });

async function slot(c: AppContext, name: string, ext: "jpg" | "png", bytes: number) {
  const key = newObjectKey(c.get("userId"), name, ext);
  const contentType = contentTypeFor(key);
  return {
    key,
    uploadUrl: await uploadUrl(c, key, { bytes, contentType }),
    method: "PUT" as const,
    contentType,
    contentLength: bytes,
  };
}

const expiresAt = () => new Date(Date.now() + PUT_URL_TTL_SECONDS * 1000).toISOString();

/** Dev-only: the object key is everything after /uploads/. */
const keyFromPath = (c: AppContext) =>
  c.req.path.replace(/^\/uploads\//, "").split("/").map(decodeURIComponent).join("/");

async function requireDevSignature(c: AppContext, method: "GET" | "PUT") {
  if (!isDevelopment(c.env)) throw notFound();
  const key = keyFromPath(c);
  const put = method === "PUT" ? { bytes: Number(c.req.query("bytes")), contentType: contentTypeFor(key) } : undefined;
  const ok = await verifyDevSignature(c.env, method, key, c.req.query("expires") ?? "", c.req.query("sig") ?? "", put);
  if (!ok) throw new ApiError(403, "Invalid or expired upload signature");
  return { key, put };
}

export const uploads = new Hono<AppEnv>()
  .post("/", requireAuth, rateLimit("UPLOAD_LIMITER"), async (c) => {
    const { photoBytes, cutoutBytes, itemImageBytes } = await parseJson(c, body);
    const [photo, cutout, ...items] = await Promise.all([
      photoBytes === undefined ? null : slot(c, "photo", "jpg", photoBytes),
      cutoutBytes === undefined ? null : slot(c, "cutout", "png", cutoutBytes),
      ...itemImageBytes.map((bytes, i) => slot(c, `item${i}`, "png", bytes)),
    ]);
    return c.json({ ...(photo && { photo }), ...(cutout && { cutout }), itemImages: items, expiresAt: expiresAt() }, 201);
  })
  // One slot for a profile photo (JPEG). PUT the image, then PATCH /me { avatarKey }.
  .post("/avatar", requireAuth, rateLimit("UPLOAD_LIMITER"), async (c) => {
    const { bytes } = await parseJson(c, avatarBody);
    return c.json({ avatar: await slot(c, "avatar", "jpg", bytes), expiresAt: expiresAt() }, 201);
  })
  // DEV ONLY fallback for presigned R2 URLs, backed by the BUCKET binding. Enforces the signed size
  // and type the way R2 does for presigned URLs.
  .put("/*", async (c) => {
    const { key, put } = await requireDevSignature(c, "PUT");
    const length = Number(c.req.header("Content-Length"));
    if (length !== put!.bytes || c.req.header("Content-Type") !== put!.contentType) {
      throw new ApiError(403, "Upload does not match its signed size and type");
    }
    if (!c.req.raw.body) throw new ApiError(400, "Empty body");
    await c.env.BUCKET.put(key, c.req.raw.body, { httpMetadata: { contentType: put!.contentType } });
    return c.body(null, 200);
  })
  .get("/*", async (c) => {
    const { key } = await requireDevSignature(c, "GET");
    const object = await c.env.BUCKET.get(key);
    if (!object) throw notFound();
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("ETag", object.httpEtag);
    headers.set("Cache-Control", "private, max-age=300");
    return new Response(object.body, { headers });
  });
