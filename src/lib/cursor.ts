/** Opaque keyset-pagination cursors: base64url JSON of the last row's sort key. */

export function encodeCursor(values: string[]): string {
  return btoa(JSON.stringify(values)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Returns the `size` string values, or null if the cursor is malformed. */
export function decodeCursor(cursor: string, size: number): string[] | null {
  try {
    const b64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const v: unknown = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "=")));
    return Array.isArray(v) && v.length === size && v.every((x) => typeof x === "string") ? v : null;
  } catch {
    return null;
  }
}

/** Fetch `limit + 1` rows, then call this to split off the page and the next cursor. */
export function paginate<T>(rows: T[], limit: number, key: (row: T) => string[]) {
  const page = rows.slice(0, limit);
  return { page, nextCursor: rows.length > limit ? encodeCursor(key(page[page.length - 1]!)) : null };
}
