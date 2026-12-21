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
