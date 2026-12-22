import { describe, expect, it } from "vitest";
import { containsBlockedWords, isAllowedHandle } from "../src/lib/content-filter";
import { api, signIn, type Json } from "./helpers";

describe("content filter", () => {
  it.each([
    "fuck", "Fucking great fit", "MOTHERFUCKER", "this is shit", "sh1t", "$hit", "shiiiit", "f.u.c.k this", "f u c k",
    "what a b!tch", "cünt", "kill yourself", "go die", "you're a retard", "ilovefuckingcats",
  ])("blocks %j", (text) => expect(containsBlockedWords(text)).toBe(true));

  it.each([
    "Scunthorpe", "I live in Scunthorpe", "assassin's creed jacket", "class act", "cocktail dress", "Moby Dick",
    "my cat is a pussycat", "hell yeah", "damn, nice", "sniggering", "spicy", "raccoon print", "Dickens", "shiitake",
    "cockpit chic", "therapist", "grape", "Sussex", "hancock", "top 10 looks", "bass player", "glasses", "skunk",
    "fagioli soup", "Penistone", "arsenal fan", "a b c", "U S A", "", "Ça va ?", "Kiss me 😘", "Fukushima trip", "fukuoka",
  ])("allows %j", (text) => expect(containsBlockedWords(text)).toBe(false));

  it("checks handles as parts and as a whole", () => {
    for (const h of ["fuck_you", "big.shit", "xfuckx", "the_c_u_n_t", "n1gger", "shithead99"]) expect(isAllowedHandle(h), h).toBe(false);
    for (const h of ["scunthorpe_fc", "ada_b", "ada.lovelace", "class_act", "cocktail.hour", "dick_tracy", "the_assassin"]) {
      expect(isAllowedHandle(h), h).toBe(true);
    }
  });
});

describe("filter on the API", () => {
  const notAllowed = (res: { status: number; json: Json }, path: string, message: string) => {
    expect(res.status).toBe(400);
    expect(res.json.details).toEqual([{ path, message }]);
  };

  it("refuses blocked usernames and names on sign-up and PATCH /me, and says so in handle-available", async () => {
    notAllowed(await api("POST", "/auth/dev", { body: { handle: "fuck_this" } }), "handle", "That username isn't allowed. Try another.");
    const me = await signIn("filtered");
    notAllowed(await api("PATCH", "/me", { token: me.token, body: { handle: "shit.head" } }), "handle", "That username isn't allowed. Try another.");
    notAllowed(await api("PATCH", "/me", { token: me.token, body: { displayName: "Big Bitch Energy" } }), "displayName", "That name isn't allowed. Try another.");
    expect((await api("PATCH", "/me", { token: me.token, body: { displayName: "Scunthorpe Style" } })).status).toBe(200);

    expect((await api("GET", "/auth/handle-available?handle=fuck_this")).json).toEqual({ available: false, reason: "notAllowed" });
    expect((await api("GET", "/auth/handle-available?handle=scunthorpe_fc")).json).toEqual({ available: true });
  });

  it("refuses blocked comments and keeps ordinary ones", async () => {
    const me = await signIn("commenter");
    const outfit = (await api("POST", "/outfits", { token: me.token, body: { wornOn: "2026-12-22", isPublic: true } })).json;
    notAllowed(
      await api("POST", `/outfits/${outfit.id}/comments`, { token: me.token, body: { body: "kill yourself" } }),
      "body",
      "Your comment has words that aren't allowed on Fitlog.",
    );
    expect((await api("POST", `/outfits/${outfit.id}/comments`, { token: me.token, body: { body: "Cocktail-ready, love it" } })).status).toBe(201);
  });
});

describe("joined-word handles on every path (fuckface)", () => {
  const handles = ["fuckface", "FuckFace", "fuck.face", "fvckface", "phuckface", "fvck_off"];

  it.each(handles)("handle-available refuses %s", async (h) => {
    expect((await api("GET", `/auth/handle-available?handle=${h}`)).json).toEqual({ available: false, reason: "notAllowed" });
  });

  it.each(handles)("sign-up and PATCH /me refuse %s", async (h) => {
    const signUp = await api("POST", "/auth/dev", { body: { handle: h } });
    expect(signUp.status).toBe(400);
    expect(signUp.json.details).toEqual([{ path: "handle", message: "That username isn't allowed. Try another." }]);
    const me = await signIn("renamer");
    const patch = await api("PATCH", "/me", { token: me.token, body: { handle: h } });
    expect(patch.status).toBe(400);
    expect(patch.json.details).toEqual([{ path: "handle", message: "That username isn't allowed. Try another." }]);
  });
});
