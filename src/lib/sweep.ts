import { deletePrefix } from "./storage";

const USERS_PREFIX = "users/";

/**
 * Deletes R2 prefixes users/<id>/ whose user row no longer exists.
 *
 * Catches objects uploaded after DELETE /me (an upload URL issued before deletion stays valid
 * for up to 15 minutes). Live users' objects are never touched: a prefix is only deleted
 * when its user id is absent from D1, and users exist before they can request upload URLs.
 */
export async function sweepOrphanedUserObjects(env: Env): Promise<{ checked: number; orphans: string[]; objects: number }> {
  const orphans: string[] = [];
  let checked = 0;
  let objects = 0;
  let cursor: string | undefined;

  do {
    // delimiter "/" lists each users/<id>/ once instead of every object under it.
    const page = await env.BUCKET.list({ prefix: USERS_PREFIX, delimiter: "/", cursor, limit: 1000 });
    const ids = page.delimitedPrefixes.map((p) => p.slice(USERS_PREFIX.length, -1)).filter(Boolean);
    checked += ids.length;

    // D1 allows at most 100 bound parameters per statement.
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const { results } = await env.DB.prepare(`SELECT id FROM users WHERE id IN (${chunk.map(() => "?").join(",")})`)
        .bind(...chunk)
        .all<{ id: string }>();
      const live = new Set(results.map((r) => r.id));
      for (const id of chunk) {
        if (live.has(id)) continue;
        objects += await deletePrefix(env, `${USERS_PREFIX}${id}/`);
        orphans.push(id);
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  return { checked, orphans, objects };
}

/** An upload must sit unattached this long before the sweep may delete it (upload URLs live 15 minutes). */
export const UNATTACHED_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes objects under users/ that are older than 24 hours and that no outfit (photo or cutout),
 * item (image) or user (avatar) references: uploads whose POST /outfits, POST /items or PATCH /me
 * never happened, such as a sync that failed in between. Conservative on purpose: anything
 * referenced, or newer than the cutoff, stays.
 */
export async function sweepUnattachedObjects(
  env: Env,
  now = Date.now(),
): Promise<{ scanned: number; deleted: string[] }> {
  const cutoff = now - UNATTACHED_MIN_AGE_MS;
  const deleted: string[] = [];
  let scanned = 0;
  let cursor: string | undefined;

  do {
    const page = await env.BUCKET.list({ prefix: USERS_PREFIX, cursor, limit: 1000 });
    scanned += page.objects.length;
    const old = page.objects.filter((o) => o.uploaded.getTime() < cutoff).map((o) => o.key);

    // D1 allows at most 100 bound parameters per statement; numbered params are reused across the four lookups.
    for (let i = 0; i < old.length; i += 100) {
      const chunk = old.slice(i, i + 100);
      const list = chunk.map((_, j) => `?${j + 1}`).join(",");
      const { results } = await env.DB.prepare(
        `SELECT photo_key AS k FROM outfits WHERE photo_key IN (${list})
         UNION SELECT cutout_key FROM outfits WHERE cutout_key IN (${list})
         UNION SELECT image_key FROM items WHERE image_key IN (${list})
         UNION SELECT avatar_key FROM users WHERE avatar_key IN (${list})`,
      )
        .bind(...chunk)
        .all<{ k: string }>();
      const referenced = new Set(results.map((r) => r.k));
      const unattached = chunk.filter((k) => !referenced.has(k));
      if (unattached.length) {
        await env.BUCKET.delete(unattached);
        deleted.push(...unattached);
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  return { scanned, deleted };
}
