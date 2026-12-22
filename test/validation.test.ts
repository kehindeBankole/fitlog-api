import { describe, expect, it } from "vitest";
import { api, putSlot, signIn, type Json } from "./helpers";

describe("input validation", async () => {
  const { token } = await signIn("validator");

  it("rejects a body that is not JSON", async () => {
    const res = await api("POST", "/outfits", { token, rawBody: "{not json" });
    expect(res).toEqual({ status: 400, json: { error: "Request body must be valid JSON" } });
  });

  it.each([
    ["missing wornOn", {}, "wornOn"],
    ["impossible date", { wornOn: "2026-02-30" }, "wornOn"],
    ["wrong date format", { wornOn: "21/12/2026" }, "wornOn"],
    ["tempC as string", { wornOn: "2026-12-21", tempC: "cold" }, "tempC"],
    ["isPublic as string", { wornOn: "2026-12-21", isPublic: "yes" }, "isPublic"],
    ["note too long", { wornOn: "2026-12-21", note: "x".repeat(1001) }, "note"],
    ["non-uuid itemIds", { wornOn: "2026-12-21", itemIds: ["abc"] }, "itemIds.0"],
  ])("POST /outfits rejects %s", async (_, body, path) => {
    const res = await api("POST", "/outfits", { token, body });
    expect(res.status).toBe(400);
    expect(res.json.error).toBe("Invalid request body");
    expect(res.json.details.map((d: { path: string }) => d.path)).toContain(path);
  });

  it("POST /outfits rejects unknown item ids", async () => {
    const res = await api("POST", "/outfits", { token, body: { wornOn: "2026-12-21", itemIds: [crypto.randomUUID()] } });
    expect(res.status).toBe(400);
    expect(res.json.details[0].path).toBe("itemIds");
  });

  it("PATCH /outfits/:id rejects an empty body", async () => {
    const o = (await api("POST", "/outfits", { token, body: { wornOn: "2026-12-21" } })).json;
    const res = await api("PATCH", `/outfits/${o.id}`, { token, body: {} });
    expect(res.status).toBe(400);
  });

  it.each([
    ["missing name", { category: "top" }, "name"],
    ["unknown category", { name: "Hat", category: "hat" }, "category"],
    ["blank name", { name: "   ", category: "top" }, "name"],
  ])("POST /items rejects %s", async (_, body, path) => {
    const res = await api("POST", "/items", { token, body });
    expect(res.status).toBe(400);
    expect(res.json.details.map((d: { path: string }) => d.path)).toContain(path);
  });

  it("returns 404 for ids that are not UUIDs", async () => {
    expect((await api("GET", "/outfits/not-a-uuid", { token })).status).toBe(404);
    expect((await api("GET", "/items/123", { token })).status).toBe(404);
  });

  it("validates list query parameters", async () => {
    expect((await api("GET", "/outfits?limit=0", { token })).status).toBe(400);
    expect((await api("GET", "/outfits?limit=abc", { token })).status).toBe(400);
    expect((await api("GET", "/outfits?cursor=!!!", { token })).status).toBe(400);
    expect((await api("GET", "/items?category=hat", { token })).status).toBe(400);
  });

  it("validates POST /uploads", async () => {
    const bad = [
      undefined, // no body
      {}, // no slots
      { itemImageBytes: Array.from({ length: 21 }, () => 10) },
      { photoBytes: 0 },
      { photoBytes: 1.5 },
      { cutoutBytes: 16 * 1024 * 1024 + 1 },
      { itemImageBytes: [10, -1] },
      { itemImages: 2 }, // the old shape, without sizes
    ];
    for (const body of bad) expect((await api("POST", "/uploads", { token, body })).status, JSON.stringify(body)).toBe(400);

    const res = await api("POST", "/uploads", { token, body: { cutoutBytes: 16 * 1024 * 1024, itemImageBytes: [3, 4] } });
    expect(res.status).toBe(201);
    expect(res.json).not.toHaveProperty("photo"); // only the slots asked for
    expect(res.json.cutout).toMatchObject({ contentType: "image/png", contentLength: 16 * 1024 * 1024 });
    expect(res.json.itemImages.map((s: Json) => s.contentLength)).toEqual([3, 4]);
  });

  it("returns JSON 404 for unknown routes", async () => {
    expect(await api("GET", "/nope")).toEqual({ status: 404, json: { error: "Not found" } });
  });
});

describe("dev upload URLs", async () => {
  const { token } = await signIn("uploader");

  it("rejects tampered or unsigned upload URLs", async () => {
    const slots = (await api("POST", "/uploads", { token, body: { photoBytes: 1 } })).json;
    const url = new URL(slots.photo.uploadUrl);
    url.searchParams.set("sig", "0".repeat(64));
    const { exports } = await import("cloudflare:workers");
    const put = (u: string) => exports.default.fetch(new Request(u, { method: "PUT", body: "x" }));
    expect((await put(url.toString())).status).toBe(403);
    expect((await put(slots.photo.uploadUrl.split("?")[0])).status).toBe(403);
    // A PUT signature cannot be used to GET.
    expect((await exports.default.fetch(slots.photo.uploadUrl)).status).toBe(403);
  });

  it("accepts only the signed size and type, like R2's presigned URLs", async () => {
    const { photo } = (await api("POST", "/uploads", { token, body: { photoBytes: 3 } })).json;
    expect(photo).toMatchObject({ contentType: "image/jpeg", contentLength: 3 });
    expect((await putSlot(photo, "four")).status).toBe(403); // bigger
    expect((await putSlot(photo, "xy")).status).toBe(403); // smaller
    expect((await putSlot({ ...photo, contentType: "image/png" }, "abc")).status).toBe(403); // other type
    const forged = new URL(photo.uploadUrl);
    forged.searchParams.set("bytes", "999"); // the size is part of the signature
    expect((await putSlot({ ...photo, uploadUrl: forged.toString(), contentLength: 999 })).status).toBe(403);
    expect((await putSlot(photo, "abc")).status).toBe(200);
  });
});
