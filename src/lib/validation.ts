import type { z } from "zod";
import type { AppContext } from "../types";
import { badRequest } from "./errors";

type Issue = { path: string; message: string };

const toIssues = (error: z.ZodError): Issue[] =>
  error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message }));

/** Parses and validates a JSON body. Throws a 400 ApiError with `details` on failure. */
export async function parseJson<S extends z.ZodType>(c: AppContext, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest("Request body must be valid JSON");
  }
  const result = schema.safeParse(raw);
  if (!result.success) throw badRequest("Invalid request body", toIssues(result.error));
  return result.data;
}

/** Validates query-string parameters. Throws a 400 ApiError with `details` on failure. */
export function parseQuery<S extends z.ZodType>(c: AppContext, schema: S): z.infer<S> {
  const result = schema.safeParse(c.req.query());
  if (!result.success) throw badRequest("Invalid query parameters", toIssues(result.error));
  return result.data;
}
