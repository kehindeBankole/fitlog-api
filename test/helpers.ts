import { exports } from "cloudflare:workers";

export const BASE = "http://fitlog.test";

export type Json = Record<string, any>;

export async function api(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.rawBody !== undefined) body = opts.rawBody;
  else if (opts.body !== undefined) body = JSON.stringify(opts.body);
  if (body !== undefined) headers["Content-Type"] ??= "application/json";
  const res = await exports.default.fetch(new Request(`${BASE}${path}`, { method, headers, body }));
  const text = await res.text();
  const json: Json | null = text ? JSON.parse(text) : null;
  return { status: res.status, json: json as Json };
}

let n = 0;
/** Signs in a fresh user through the dev endpoint; returns their token and user JSON. */
export async function signIn(prefix = "user") {
  const handle = `${prefix}_${Date.now().toString(36)}${(n++).toString(36)}`.slice(0, 30);
  const res = await api("POST", "/auth/dev", { body: { handle } });
  if (res.status !== 201) throw new Error(`signIn failed: ${res.status} ${JSON.stringify(res.json)}`);
  return { token: res.json.token as string, user: res.json.user as Json };
}

export async function uploadSlots(token: string, itemImages = 0) {
  const res = await api("POST", "/uploads", { token, body: { itemImages } });
  if (res.status !== 201) throw new Error(`uploads failed: ${res.status}`);
  return res.json;
}
