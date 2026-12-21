import { Hono } from "hono";
import { ApiError } from "./lib/errors";
import { health } from "./routes/health";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>();

app.route("/health", health);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  if (err instanceof ApiError) {
    const body = err.details === undefined ? { error: err.message } : { error: err.message, details: err.details };
    return c.json(body, err.status);
  }
  console.error(JSON.stringify({ msg: "unhandled error", path: c.req.path, error: String(err), stack: err.stack }));
  return c.json({ error: "Internal server error" }, 500);
});

export default app;
