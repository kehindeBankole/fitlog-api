import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { signedUrl, uploadUrl } from "../src/lib/storage";
import type { AppEnv } from "../src/types";

describe("R2 presigned URLs (production mode)", () => {
  const prodEnv = {
    ...env,
    ENVIRONMENT: "production",
    R2_ACCOUNT_ID: "acc123",
    R2_BUCKET_NAME: "fitlog-images",
    R2_ACCESS_KEY_ID: "AKIDEXAMPLE",
    R2_SECRET_ACCESS_KEY: "secret",
  };
  const app = new Hono<AppEnv>()
    .get("/get", async (c) => c.text(await signedUrl(c, "users/u1/a b-photo.jpg")))
    .get("/put", async (c) => c.text(await uploadUrl(c, "users/u1/x-cutout.png", { bytes: 1234, contentType: "image/png" })));

  it("signs GET and PUT URLs against the R2 S3 endpoint with SigV4 query auth", async () => {
    const get = new URL(await (await app.request("/get", {}, prodEnv)).text());
    expect(get.origin).toBe("https://acc123.r2.cloudflarestorage.com");
    expect(get.pathname).toBe("/fitlog-images/users/u1/a%20b-photo.jpg");
    expect(get.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(get.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(get.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);

    const put = new URL(await (await app.request("/put", {}, prodEnv)).text());
    expect(put.searchParams.get("X-Amz-Expires")).toBe("900");
    // R2 rejects a PUT whose Content-Length or Content-Type differs from the signed one.
    expect(put.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(get.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  });

  it("fails closed in production without R2 credentials", async () => {
    const res = await app.request("/get", {}, { ...prodEnv, R2_ACCESS_KEY_ID: "" });
    expect(res.status).toBe(500);
  });
});
