import { describe, expect, it } from "vitest";
import { api, signIn } from "./helpers";

describe("PATCH /me", () => {
  it("changes the handle and display name, and GET /me shows them", async () => {
    const { token, user } = await signIn("picker");
    const handle = `new_${user.id.slice(0, 8)}`;
    const res = await api("PATCH", "/me", { token, body: { handle: `  ${handle.toUpperCase()} `, displayName: "Ada L." } });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ id: user.id, handle, displayName: "Ada L." });
    expect((await api("GET", "/me", { token })).json.handle).toBe(handle);
  });

  it("changes only what is sent, and clears the display name with null or an empty string", async () => {
    const { token, user } = await signIn("partial");
    await api("PATCH", "/me", { token, body: { displayName: "Name" } });
    const cleared = await api("PATCH", "/me", { token, body: { displayName: null } });
    expect(cleared.json).toMatchObject({ handle: user.handle, displayName: null });
    await api("PATCH", "/me", { token, body: { displayName: "Again" } });
    expect((await api("PATCH", "/me", { token, body: { displayName: "" } })).json.displayName).toBeNull();
  });

  it("returns 409 when another user has the handle", async () => {
    const taken = await signIn("taken");
    const { token, user } = await signIn("wants");
    const res = await api("PATCH", "/me", { token, body: { handle: taken.user.handle } });
    expect(res.status).toBe(409);
    expect(res.json.error).toBe("That handle is taken.");
    expect((await api("GET", "/me", { token })).json.handle).toBe(user.handle);
  });

  it("keeping your own handle is not a conflict", async () => {
    const { token, user } = await signIn("same");
    expect((await api("PATCH", "/me", { token, body: { handle: user.handle } })).status).toBe(200);
  });

  it.each([
    ["an invalid handle", { handle: "no spaces!" }, "handle"],
    ["a display name over 80 chars", { displayName: "x".repeat(81) }, "displayName"],
  ])("returns 400 for %s", async (_, body, path) => {
    const { token } = await signIn("bad");
    const res = await api("PATCH", "/me", { token, body });
    expect(res.status).toBe(400);
    expect(res.json.details[0].path).toBe(path);
  });

  it("returns 400 for an empty body", async () => {
    const { token } = await signIn("empty");
    expect((await api("PATCH", "/me", { token, body: {} })).status).toBe(400);
  });

  it("requires a session", async () => {
    expect((await api("PATCH", "/me", { body: { displayName: "x" } })).status).toBe(401);
  });
});
