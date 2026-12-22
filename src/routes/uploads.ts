import { Hono } from "hono";
import { z } from "zod";
import { isDevelopment, requireAuth } from "../lib/auth";
import { ApiError, notFound } from "../lib/errors";
import { newObjectKey, PUT_URL_TTL_SECONDS, uploadUrl, verifyDevSignature } from "../lib/storage";
import { parseJson } from "../lib/validation";
import type { AppContext, AppEnv } from "../types";

const MAX_DEV_UPLOAD_BYTES = 20 * 1024 * 1024;

const body = z.object({
  /** Number of extra upload slots for item crops (PNG). */
  itemImages: z.number().int().min(0).max(20).default(0),
});

async function slot(c: AppContext, name: string, ext: "jpg" | "png") {
  const key = newObjectKey(c.get("userId"), name, ext);
  return {
    key,
    uploadUrl: await uploadUrl(c, key),
    method: "PUT" as const,
    contentType: ext === "jpg" ? "image/jpeg" : "image/png",
  };
}

/** Dev-only: the object key is everything after /uploads/. */
const keyFromPath = (c: AppContext) =>
  c.req.path.replace(/^\/uploads\//, "").split("/").map(decodeURIComponent).join("/");

async function requireDevSignature(c: AppContext, method: "GET" | "PUT") {
  if (!isDevelopment(c.env)) throw notFound();
  const key = keyFromPath(c);
  const ok = await verifyDevSignature(c.env, method, key, c.req.query("expires") ?? "", c.req.query("sig") ?? "");
  if (!ok) throw new ApiError(403, "Invalid or expired upload signature");
  return key;
}

export const uploads = new Hono<AppEnv>()
  .post("/", requireAuth, async (c) => {
    const hasBody = Number(c.req.header("Content-Length") ?? "0") > 0 || c.req.header("Transfer-Encoding");
    const { itemImages } = hasBody ? await parseJson(c, body) : body.parse({});
    const [photo, cutout, ...items] = await Promise.all([
      slot(c, "photo", "jpg"),
      slot(c, "cutout", "png"),
      ...Array.from({ length: itemImages }, (_, i) => slot(c, `item${i}`, "png")),
    ]);
    const expiresAt = new Date(Date.now() + PUT_URL_TTL_SECONDS * 1000).toISOString();
    return c.json({ photo, cutout, itemImages: items, expiresAt }, 201);
  })
  // One slot for a profile photo (JPEG). PUT the image, then PATCH /me { avatarKey }.
  .post("/avatar", requireAuth, async (c) => {
    const avatar = await slot(c, "avatar", "jpg");
    const expiresAt = new Date(Date.now() + PUT_URL_TTL_SECONDS * 1000).toISOString();
    return c.json({ avatar, expiresAt }, 201);
  })
  // DEV ONLY fallback for presigned R2 URLs: signed by POST /uploads, backed by the BUCKET binding.
  .put("/*", async (c) => {
    const key = await requireDevSignature(c, "PUT");
    const length = Number(c.req.header("Content-Length"));
    if (!Number.isFinite(length) || length <= 0) throw new ApiError(411, "Content-Length required");
    if (length > MAX_DEV_UPLOAD_BYTES) throw new ApiError(413, "Upload too large");
    if (!c.req.raw.body) throw new ApiError(400, "Empty body");
    await c.env.BUCKET.put(key, c.req.raw.body, {
      httpMetadata: { contentType: c.req.header("Content-Type") ?? "application/octet-stream" },
    });
    return c.body(null, 200);
  })
  .get("/*", async (c) => {
    const key = await requireDevSignature(c, "GET");
    const object = await c.env.BUCKET.get(key);
    if (!object) throw notFound();
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("ETag", object.httpEtag);
    headers.set("Cache-Control", "private, max-age=300");
    return new Response(object.body, { headers });
  });
