# fitlog-api

The backend for the Fitlog iOS app: accounts, outfit and closet sync, image uploads, follows, feed, likes, comments and saves. It runs on Cloudflare Workers (Hono + TypeScript), with D1 for data and R2 for images.

- **API contract:** [docs/API.md](docs/API.md), every endpoint, object and error.
- **Going live:** [docs/DEPLOY.md](docs/DEPLOY.md), what's set up on Cloudflare, what's left, and how to deploy, roll back and rotate secrets.
- **Product scope:** [PRD.md](PRD.md).

## Run locally (2 min)

Needs Node 22+.

```sh
npm install
cp .dev.vars.example .dev.vars                # dev SESSION_SECRET, ENVIRONMENT=development
npx wrangler d1 migrations apply DB --local   # creates the local database
npm run dev                                   # http://localhost:8787
```

Check it: `curl localhost:8787/health` returns `{"ok":true}`.

- Everything is local: D1 and R2 are simulated in `.wrangler/state`. Nothing touches Cloudflare.
- Sign in without Apple: `POST /auth/dev {"handle":"ada"}` (development only; `404` in production).
- After pulling new migrations, run the `migrations apply ... --local` line again.
- From a real iPhone: `npm run dev -- --ip 0.0.0.0` and point the app at the Mac's LAN IP.

## Test

```sh
npm test             # vitest in the Workers runtime, with a fresh local D1 per run
npm run typecheck    # src and test
```

Apple's servers are stubbed in the tests, so no network is needed.

## Layout

| Path | What |
|---|---|
| `src/routes/` | One file per resource: auth, me, outfits, items, uploads, users, feed, engagement (likes, comments, saves, detail) |
| `src/lib/` | Shared logic: sessions, Apple sign-in, storage, pagination, validation |
| `migrations/` | D1 schema, applied in order (`0001`…) |
| `test/` | One test file per area |

## Configuration

- `wrangler.jsonc`: bindings (D1 `DB`, R2 `BUCKET`, rate limiters), vars and the daily cleanup cron.
- Secrets: `SESSION_SECRET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` are required in production. The Apple key secrets are optional (see DEPLOY.md). Never commit them; locally they live in the gitignored `.dev.vars`.
- After changing bindings: `npm run types` regenerates `worker-configuration.d.ts`.
