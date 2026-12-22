import { sign } from "hono/utils/jwt/jwt";
import { describe, expect, it } from "vitest";
import { api, signIn } from "./helpers";

const SECRET = "test-session-secret-0123456789abcdef"; // vitest.config.ts

describe("POST /me/sessions/revoke (sign out everywhere)", () => {
  it("makes every older token fail and gives this device a new one", async () => {
    const phone = await signIn("everywhere");
    // A second device signed in to the same account.
    const tablet = (await api("POST", "/auth/dev", { body: { handle: phone.user.handle } })).json;
    expect((await api("GET", "/me", { token: tablet.token })).status).toBe(200);

    const res = await api("POST", "/me/sessions/revoke", { token: phone.token });
    expect(res.status).toBe(200);
    expect(Object.keys(res.json).sort()).toEqual(["expiresAt", "token", "user"]);
    expect(res.json.user).toMatchObject({ id: phone.user.id, handle: phone.user.handle });

    for (const old of [phone.token, tablet.token]) {
      const r = await api("GET", "/me", { token: old });
      expect(r.status).toBe(401);
      expect(r.json.error).toBe("Invalid or expired session"); // no hint that it was revoked
    }
    expect((await api("GET", "/me", { token: res.json.token })).status).toBe(200);

    // Signing in again afterwards works and gets the current version.
    const again = (await api("POST", "/auth/dev", { body: { handle: phone.user.handle } })).json;
    expect((await api("GET", "/me", { token: again.token })).status).toBe(200);

    // Revoking twice: the first new token fails too.
    const second = await api("POST", "/me/sessions/revoke", { token: res.json.token });
    expect((await api("GET", "/me", { token: res.json.token })).status).toBe(401);
    expect((await api("GET", "/me", { token: again.token })).status).toBe(401);
    expect((await api("GET", "/me", { token: second.json.token })).status).toBe(200);
  });

  it("keeps tokens from before session versions working until the first revoke", async () => {
    const me = await signIn("legacy");
    const now = Math.floor(Date.now() / 1000);
    // What sessions looked like before migration 0008: no `sv` claim.
    const legacy = await sign({ sub: me.user.id, iss: "fitlog-api", iat: now, exp: now + 60 }, SECRET, "HS256");
    expect((await api("GET", "/me", { token: legacy })).status).toBe(200);
    expect((await api("POST", "/me/sessions/revoke", { token: me.token })).status).toBe(200);
    expect((await api("GET", "/me", { token: legacy })).status).toBe(401);
  });

  it("refuses a forged version and needs a session", async () => {
    const me = await signIn("forged");
    const now = Math.floor(Date.now() / 1000);
    // The right secret with the current version works, so the failures below are about `sv` alone.
    const good = await sign({ sub: me.user.id, iss: "fitlog-api", iat: now, exp: now + 60, sv: 0 }, SECRET, "HS256");
    expect((await api("GET", "/me", { token: good })).status).toBe(200);
    for (const sv of [1, "0", 0.5, null]) {
      const token = await sign({ sub: me.user.id, iss: "fitlog-api", iat: now, exp: now + 60, sv }, SECRET, "HS256");
      expect((await api("GET", "/me", { token })).status, JSON.stringify(sv)).toBe(401);
    }
    expect((await api("POST", "/me/sessions/revoke")).status).toBe(401);
  });
});
