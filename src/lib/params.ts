import { z } from "zod";
import { badRequest, notFound } from "./errors";
import { isOwnedKey } from "./storage";

const uuid = z.uuid();

/** Route ids are UUIDs; anything else cannot exist, so it is a 404. */
export function idParam(value: string, what: string): string {
  if (!uuid.safeParse(value).success) throw notFound(`${what} not found`);
  return value.toLowerCase();
}

/** Object keys sent by the client must come from POST /uploads for this user. */
export function assertOwnedKeys(userId: string, keys: Record<string, string | null | undefined>) {
  for (const [field, key] of Object.entries(keys)) {
    if (key && !isOwnedKey(userId, key)) {
      throw badRequest("Invalid request body", [{ path: field, message: "Unknown upload key" }]);
    }
  }
}

export const objectKey = z.string().min(1).max(512);
