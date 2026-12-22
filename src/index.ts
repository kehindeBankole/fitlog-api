import { Hono } from "hono";
import { ApiError } from "./lib/errors";
import { deleteStaleCodes } from "./lib/email-codes";
import { isDevelopment } from "./lib/auth";
import { LEGAL_DRAFT, privacyPolicyHtml, termsHtml } from "./lib/legal";
import { sweepOrphanedUserObjects, sweepUnattachedObjects } from "./lib/sweep";
import { admin } from "./routes/admin";
import { auth } from "./routes/auth";
import { engagement } from "./routes/engagement";
import { feed } from "./routes/feed";
import { health } from "./routes/health";
import { items } from "./routes/items";
import { me } from "./routes/me";
import { outfits } from "./routes/outfits";
import { reports } from "./routes/reports";
import { uploads } from "./routes/uploads";
import { users } from "./routes/users";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>();

// Public routes
app.route("/health", health);

// Public legal pages (no auth), linked from the App Store listing and the app.
const legalPage = (html: string) =>
  new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
// While the text is a draft (LEGAL_DRAFT), only the dev server shows it, so deploys don't publish it early.
app.get("/privacy", (c) => (LEGAL_DRAFT && !isDevelopment(c.env) ? c.notFound() : legalPage(privacyPolicyHtml())));
app.get("/terms", (c) => (LEGAL_DRAFT && !isDevelopment(c.env) ? c.notFound() : legalPage(termsHtml())));
app.route("/auth", auth);

// Authenticated routes: each router applies requireAuth itself.
app.route("/me", me);
app.route("/uploads", uploads); // POST is authenticated; dev PUT/GET use signed URLs
app.route("/outfits", outfits);
app.route("/outfits", engagement); // likes + comments: public outfits too, not owner only
app.route("/items", items);
app.route("/users", users);
app.route("/feed", feed);
app.route("/reports", reports);

// Moderator only: Bearer ADMIN_SECRET; 404 when the secret is not set.
app.route("/admin", admin);

app.notFound((c) => c.json({ error: "Not found" }, 404));

app.onError((err, c) => {
  if (err instanceof ApiError) {
    const body = err.details === undefined ? { error: err.message } : { error: err.message, details: err.details };
    return c.json(body, err.status, err.status === 429 ? { "Retry-After": "60" } : undefined);
  }
  console.error(JSON.stringify({ msg: "unhandled error", path: c.req.path, error: String(err), stack: err.stack }));
  return c.json({ error: "Internal server error" }, 500);
});

export default {
  fetch: app.fetch,

  // Daily cron (wrangler.jsonc triggers.crons): remove R2 objects left behind by deleted accounts,
  // uploads older than 24 hours that nothing references, and email sign-in codes that have expired.
  async scheduled(_controller, env, _ctx) {
    const codes = await deleteStaleCodes(env.DB);
    console.log(JSON.stringify({ msg: "email code sweep", deleted: codes.meta.changes }));
    const result = await sweepOrphanedUserObjects(env);
    console.log(JSON.stringify({ msg: "orphan sweep", checked: result.checked, orphans: result.orphans.length, objects: result.objects }));
    const unattached = await sweepUnattachedObjects(env);
    console.log(JSON.stringify({ msg: "unattached upload sweep", scanned: unattached.scanned, deleted: unattached.deleted.length }));
  },
} satisfies ExportedHandler<Env>;
