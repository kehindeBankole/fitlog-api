import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { LEGAL_DRAFT } from "../src/lib/legal";
import { CODE_TTL_MS } from "../src/lib/email-codes";
import { UNATTACHED_MIN_AGE_MS } from "../src/lib/sweep";
import { BASE } from "./helpers";

const get = async (path: string) => {
  const { exports } = await import("cloudflare:workers");
  const res = await exports.default.fetch(new Request(`${BASE}${path}`));
  return { res, text: await res.text() };
};

describe("legal pages", () => {
  it("serve /privacy and /terms as locked-down HTML without a session", async () => {
    for (const path of ["/privacy", "/terms"]) {
      const { res, text } = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
      expect(text).toMatch(/^<!DOCTYPE html>/);
      expect(text).toContain('href="/privacy"');
      expect(text).toContain('href="/terms"');
      expect(text).not.toMatch(/<script|https?:\/\//); // no scripts, no third-party loads
    }
  });

  it("states the retention numbers the code enforces", async () => {
    const { text } = await get("/privacy");
    expect(text).toContain(`expire after ${CODE_TTL_MS / 60_000} minutes`);
    expect(text).toContain(`deleted after ${UNATTACHED_MIN_AGE_MS / 3_600_000} hours`);
    expect(text).toContain("Your location is not sent to Fitlog");
  });

  it("marks what the owner still has to fill in", async () => {
    const { text } = await get("/privacy");
    expect(text).toContain("<mark>[contact email]</mark>");
  });

  it("is not served in production while it is a draft", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request(`${BASE}/privacy`), { ...env, ENVIRONMENT: "production" }, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(LEGAL_DRAFT ? 404 : 200);
  });
});
