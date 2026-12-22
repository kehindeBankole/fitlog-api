import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { api, signIn, uploadSlots, type Json } from "./helpers";

const put = (url: string, body = "jpeg") =>
  exports.default.fetch(new Request(url, { method: "PUT", body, headers: { "Content-Type": "image/jpeg" } }));

async function uploadedAvatar(token: string): Promise<string> {
  const res = await api("POST", "/uploads/avatar", { token });
  expect(res.status).toBe(201);
  expect(res.json.avatar).toMatchObject({ method: "PUT", contentType: "image/jpeg" });
  expect(res.json.avatar.key).toMatch(/-avatar\.jpg$/);
  expect((await put(res.json.avatar.uploadUrl)).status).toBe(200);
  return res.json.avatar.key;
}

describe("profile photo", () => {
  it("sets, shows to others, replaces (deleting the old photo) and clears the avatar", async () => {
    const me = await signIn("avatar");
    const viewer = await signIn("viewer");
    const first = await uploadedAvatar(me.token);

    const set = await api("PATCH", "/me", { token: me.token, body: { avatarKey: first } });
    expect(set.status).toBe(200);
    expect(set.json.avatarUrl).toEqual(expect.any(String));
    expect((await api("GET", "/me", { token: me.token })).json.avatarUrl).toEqual(expect.any(String));
    const profile = await api("GET", `/users/${me.user.id}`, { token: viewer.token });
    expect(profile.json.user.avatarUrl).toEqual(expect.any(String));
    // The signed URL serves the uploaded bytes.
    expect(await (await exports.default.fetch(new Request(profile.json.user.avatarUrl))).text()).toBe("jpeg");

    const second = await uploadedAvatar(me.token);
    expect((await api("PATCH", "/me", { token: me.token, body: { avatarKey: second } })).status).toBe(200);
    expect(await env.BUCKET.head(first)).toBeNull();
    expect(await env.BUCKET.head(second)).not.toBeNull();

    // Setting the same key again keeps it.
    expect((await api("PATCH", "/me", { token: me.token, body: { avatarKey: second } })).status).toBe(200);
    expect(await env.BUCKET.head(second)).not.toBeNull();

    const cleared = await api("PATCH", "/me", { token: me.token, body: { avatarKey: null } });
    expect(cleared.json.avatarUrl).toBeNull();
    expect(await env.BUCKET.head(second)).toBeNull();
    expect((await api("GET", `/users/${me.user.id}`, { token: viewer.token })).json.user.avatarUrl).toBeNull();
  });

  it("leaves the handle and name alone when only the avatar changes", async () => {
    const me = await signIn("only");
    await api("PATCH", "/me", { token: me.token, body: { displayName: "Kept" } });
    const res = await api("PATCH", "/me", { token: me.token, body: { avatarKey: await uploadedAvatar(me.token) } });
    expect(res.json).toMatchObject({ handle: me.user.handle, displayName: "Kept" });
  });

  it("rejects keys that are not your uploaded avatar", async () => {
    const me = await signIn("strict");
    const other = await signIn("other");
    const rejected = async (avatarKey: string) => {
      const res = await api("PATCH", "/me", { token: me.token, body: { avatarKey } });
      expect(res.status).toBe(400);
      expect((res.json.details as Json[])[0]).toMatchObject({ path: "avatarKey" });
    };
    // Someone else's avatar.
    await rejected(await uploadedAvatar(other.token));
    // A slot that was never uploaded.
    await rejected((await api("POST", "/uploads/avatar", { token: me.token })).json.avatar.key);
    // Your own outfit photo: replacing the avatar later would delete it.
    const slots = await uploadSlots(me.token);
    expect((await put(slots.photo.uploadUrl)).status).toBe(200);
    await rejected(slots.photo.key);
    expect((await api("GET", "/me", { token: me.token })).json.avatarUrl).toBeNull();
  });

  it("requires a session for the upload slot", async () => {
    expect((await api("POST", "/uploads/avatar")).status).toBe(401);
  });

  it("is deleted with the account", async () => {
    const me = await signIn("goner");
    const key = await uploadedAvatar(me.token);
    await api("PATCH", "/me", { token: me.token, body: { avatarKey: key } });
    expect((await api("DELETE", "/me", { token: me.token })).status).toBe(204);
    expect(await env.BUCKET.head(key)).toBeNull();
  });
});
