# Fitlog API v1

The contract the iOS app codes against. Source: `src/routes/*`. Tests: `test/*`.

## Run it locally

```sh
npm install
cp .dev.vars.example .dev.vars        # sets ENVIRONMENT=development and a dev SESSION_SECRET
npx wrangler d1 migrations apply DB --local
npm run dev                            # http://localhost:8787
```

- Everything is local: D1 and R2 are simulated under `.wrangler/state`. Nothing is deployed.
- From the iOS Simulator, `http://localhost:8787` reaches the Mac. From a real device, run `npm run dev -- --ip 0.0.0.0` and use the Mac's LAN IP. Local HTTP needs an ATS exception in the debug build.
- `npm test` runs the test suite. `npm run typecheck` checks types.

## Conventions

- JSON keys are camelCase. Every request with a body sends `Content-Type: application/json`.
- Ids are UUID strings (lowercase). Timestamps (`createdAt`, `expiresAt`) are ISO-8601 UTC, e.g. `"2026-12-21T10:16:29.079Z"`. `wornOn` is a calendar date, `YYYY-MM-DD`.
- Optional fields are always present in responses, as `null` when empty.
- Image fields (`photoUrl`, `cutoutUrl`, `imageUrl`, `avatarUrl`) are **short-lived signed URLs** (about 1 hour). Do not store them. Store the outfit/item id and refetch to get fresh URLs. Cache downloaded image bytes locally by id.
- Authenticated routes need `Authorization: Bearer <token>`. All routes except `/health`, `/auth/*` and the dev upload URLs are authenticated.

### Errors

Every error is JSON with an `error` string. Validation errors also include `details`.

```json
{ "error": "Invalid request body", "details": [{ "path": "wornOn", "message": "Invalid ISO date" }] }
```

| Status | When |
|---|---|
| 400 | Body is not JSON, fails validation, references an unknown item, or uses an upload key that is not yours |
| 401 | Missing, invalid or expired session token, invalid Apple identity token, or a wrong, expired or locked email code. |
| 403 | Dev upload URL has a bad or expired signature |
| 404 | Route does not exist, or the outfit/item does not exist **or belongs to someone else** |
| 409 | Handle (or email) already taken, or a client-supplied id is already used by another user. Sign-up conflicts name the field: `details: [{ "path": "handle" }]` |
| 429 | Rate limit hit (comments, likes, follows, email sign-in per IP). Wait for the `Retry-After` seconds (60). Also: more than 5 email codes for one address in an hour. |
| 413 / 411 | Dev upload too large (20 MB) / missing `Content-Length` |
| 500 | Server error |
| 502 | Could not reach Apple to verify the token, or the sign-in email could not be sent |
| 503 | Email sign-in is not set up on this server yet |

## Objects

### User

```json
{
  "id": "1657ff0c-efaf-4210-acc1-b8b5aa9e7b28",
  "handle": "ada",
  "displayName": "Ada",
  "avatarUrl": null,
  "createdAt": "2026-12-21T10:14:34.749Z"
}
```

### Me

Your own User, plus your private email. Returned only by `GET /me`, `PATCH /me` and as `user` in the session response from the sign-in routes. Everyone else's User never has it.

```json
{ "id": "…", "handle": "ada", "displayName": "Ada", "avatarUrl": null, "createdAt": "…", "email": "ada@example.com" }
```

`email` is `null` for accounts made with Apple or `/auth/dev`.

### Item

`category` is one of `top`, `bottom`, `outerwear`, `shoes`, `bag`, `accessory`.

```json
{
  "id": "7b578100-1136-4fec-8c2f-1166eab649e7",
  "name": "Black tee",
  "category": "top",
  "colour": "black",
  "brand": null,
  "imageUrl": "https://…signed…"
}
```

### Profile

```json
{
  "user": { /* User */ },
  "followerCount": 12,
  "followingCount": 30,
  "isFollowing": true,
  "blockedByMe": false
}
```

`isFollowing`: whether **I** follow this user. `blockedByMe`: whether I blocked them (show "Unblock" instead of "Follow").

### FeedEntry

The Outfit is unchanged; feed-only data sits next to it. `publishedAt` is when the outfit was **first** made public (see `GET /feed`); `null` only for my own outfit that was never public (from `GET /outfits/:id/entry` or `GET /me/saves`). `savedByMe` is whether **I** saved it; saves are private, so there is no save count.

```json
{
  "outfit": { /* Outfit */ },
  "author": { /* User */ },
  "publishedAt": "2026-12-21T10:00:00.000Z",
  "likeCount": 2,
  "commentCount": 1,
  "likedByMe": true,
  "savedByMe": false
}
```

### Comment

```json
{
  "id": "0d6c1f9e-3f0a-4d8e-9a57-1b2c3d4e5f60",
  "outfitId": "e9ea60e6-a93d-48b4-ab50-6aac8d941551",
  "body": "love the coat",
  "createdAt": "2026-12-21T11:02:10.512Z",
  "author": { /* User */ }
}
```

### Outfit

```json
{
  "id": "e9ea60e6-a93d-48b4-ab50-6aac8d941551",
  "wornOn": "2026-12-21",
  "photoUrl": "https://…signed…",
  "cutoutUrl": "https://…signed…",
  "tempC": 7.5,
  "conditions": "cloudy",
  "activity": "work",
  "note": null,
  "isPublic": false,
  "createdAt": "2026-12-21T10:16:29.079Z",
  "items": [ /* Item */ ]
}
```

## Endpoints

| Method | Path | Auth |
|---|---|---|
| GET | `/health` | no |
| POST | `/auth/email/start` | no |
| POST | `/auth/email/verify` | no |
| POST | `/auth/email/complete` | no (signup ticket) |
| GET | `/auth/handle-available?handle=` | no |
| POST | `/auth/apple` | no |
| POST | `/auth/dev` | no, development only |
| GET / PATCH / DELETE | `/me` | yes |
| GET | `/me/saves` | yes |
| POST | `/uploads` | yes |
| GET | `/outfits` | yes |
| POST | `/outfits` | yes |
| GET / PATCH / DELETE | `/outfits/:id` | yes, owner only |
| POST | `/outfits/:id/items` | yes, owner only |
| DELETE | `/outfits/:id/items/:itemId` | yes, owner only |
| GET / POST | `/items` | yes |
| GET / PATCH / DELETE | `/items/:id` | yes, owner only |
| GET | `/users?handle=` | yes |
| GET | `/users/:id` | yes |
| GET | `/users/:id/outfits` | yes |
| POST / DELETE | `/users/:id/follow` | yes |
| GET | `/feed` | yes |
| GET | `/outfits/:id/entry` | yes, outfit visible to me |
| POST / DELETE | `/outfits/:id/like` | yes, outfit visible to me |
| POST / DELETE | `/outfits/:id/save` | yes, outfit visible to me (DELETE also works on a save of an outfit that went private) |
| GET / POST | `/outfits/:id/comments` | yes, outfit visible to me |
| DELETE | `/outfits/:id/comments/:commentId` | yes, comment author or outfit owner |

"Visible to me" means the outfit is mine or `isPublic` is true. Anything else is `404`. `GET /outfits/:id` itself stays owner only (sync uses it); for detail screens use `GET /outfits/:id/entry`.

---

### GET /health

`200` → `{ "ok": true }`

---

### Email sign-in

Sign-up and sign-in are the same two steps: email → 6-digit code. The app asks for a handle in between only when `isNewUser` is true. All three routes are limited to 30 requests a minute per IP.

Emails are normalised (trimmed, lowercased), so `Ada@Example.com` and `ada@example.com` are one account. The email is private: it appears only in your own Me object, never in a User object.

#### POST /auth/email/start

```json
{ "email": "ada@example.com" }
```

Emails a code and returns `200`:

```json
{ "isNewUser": true }
```

- The code is 6 digits, lasts **10 minutes** and allows **5** verify attempts. A new `start` replaces the previous code.
- At most 5 codes per email per hour; the 6th is `429` "Too many codes for this email. Try again in an hour."
- `isNewUser: true`: no account has this email, so show the handle step before the code.
- **Development only** (`ENVIRONMENT=development`): nothing is sent. The code is printed in the `wrangler dev` log and returned as `"devCode": "123456"`, so the simulator flow works without email.
- Errors: `400` invalid email, `429`, `502` the email could not be sent, `503` email sending is not set up (production without the `EMAIL` binding).

Trade-off: `isNewUser` reveals whether an email has an account. Accepted for this app.

#### POST /auth/email/verify

```json
{ "email": "ada@example.com", "code": "123456", "handle": "ada", "displayName": "Ada" }
```

Two ways to make a new account:

- **Code first (recommended):** verify without `handle`. A wrong code shows at once, before the user picks a username. For a new email the right code answers `200` `{ "needsHandle": true, "signupTicket": "…", "expiresAt": "…" }` (no session yet), then `POST /auth/email/complete` creates the account.
- **One step:** verify with `handle` (same rules as `PATCH /me`), which creates the account straight away.

For an email that already has an account, `handle` is ignored and the response is a session either way.

- `displayName` optional, new accounts only.
- Response with a session: the same as `POST /auth/apple`, `{ token, expiresAt, user }`, where `user` is a Me with your email. `201` for a new account, `200` for an existing one. Tell the two `200`s apart by `needsHandle`.
- `401` with a message to show: "That code isn't right.", "That code has expired. Ask for a new one." or "Too many wrong codes. Ask for a new one." (after 5 tries, even the right code fails until a new `start`).
- `403` "This account has been suspended for breaking the Terms of use." for a suspended account.
- `409` with `details: [{ "path": "handle" }]` when the handle was taken since the user chose it. The code stays valid (each try still counts toward the 5), so let the user pick another and verify again.
- Codes are single use: after a successful verify (including the code-first `needsHandle` answer), the same code is `401`.

#### POST /auth/email/complete

Step 2 of the code-first sign-up.

```json
{ "signupTicket": "…", "handle": "ada", "displayName": "Ada" }
```

- `201`: the session, `{ token, expiresAt, user }`.
- `409` with `details: [{ "path": "handle" }]` when the handle is taken. The ticket still works: let the user choose another and send it again.
- `400` for a handle or name that breaks the rules or the word filter (see "Word filter").
- `401` "That sign-up has expired. Start again." when the ticket is older than 15 minutes or isn't a ticket. Go back to `start`.
- `409` with `details: [{ "path": "signupTicket" }]` once the ticket has made its account (it is single use). Start again; the email now signs in.
- The ticket is not a session token, and a session token is not a ticket.

#### GET /auth/handle-available?handle=ada

`200` → `{ "available": true }`. Case-insensitive. `400` if the handle breaks the rules (3–30 characters: a–z, 0–9, `_` or `.`), so check the format in the app first and call this only for valid input.

A handle with a blocked word (see "Word filter") answers `{ "available": false, "reason": "notAllowed" }`. Show "That username isn't allowed" rather than "taken".

---

### POST /auth/apple

Exchange a Sign in with Apple identity token for a Fitlog session. The token's `aud` must be the bundle id (`APPLE_BUNDLE_ID` in `wrangler.jsonc`).

**Nonce (required).** Before showing the Apple sheet, the app makes a random string (the raw nonce) and sets `request.nonce` to its SHA-256 as lowercase hex. Apple copies that hash into the token's `nonce` claim. Send the raw nonce here; the server hashes it and compares. A token without a matching nonce is rejected with `401`, so a captured token cannot be replayed. In the app, use `AppleNonce` (`raw` here, `hashed` on the request).

Apple sends the user's name only on the first sign-in, so pass it as `displayName` when you have it. `handle` is optional: without it, a new user gets `user_xxxxxxxxxx`. Both are ignored for an existing user.

Request:

```json
{
  "identityToken": "eyJraWQiOiJXNldjT0tCIiwiYWxnIjoiUlMyNTYifQ…",
  "nonce": "D1A3C0E4-6F0B-4E7A-9B52-0C8F7A1E2D3B",
  "authorizationCode": "c1a2b3…",
  "displayName": "Ada",
  "handle": "ada"
}
```

`authorizationCode`: `ASAuthorizationAppleIDCredential.authorizationCode` as UTF-8. Send it on every Apple sign-in; it's single-use and expires after 5 minutes. The server exchanges it with Apple for a refresh token, which lets `DELETE /me` revoke the Apple sign-in. Optional: without it (or before the server's Apple key is set up) sign-in works the same, but the account can't be revoked with Apple. A failed exchange never fails the sign-in. `nonce`: 16 to 128 characters. `handle`: 3 to 30 characters, `a-z 0-9 _ .`, lowercased by the server.

Response `201` (new user) or `200` (existing user):

```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…",
  "expiresAt": "2027-01-20T10:14:34.000Z",
  "user": { "id": "…", "handle": "ada", "displayName": "Ada", "avatarUrl": null, "createdAt": "…", "email": null }
}
```

Errors: `400` missing nonce, `401` invalid/expired Apple token or nonce mismatch, `409` handle taken, `502` Apple keys unreachable.

Sessions last 30 days. There is no refresh endpoint: on any `401`, sign in again.

---

### POST /auth/dev  (development only)

Sign in by handle without Apple. Creates the user on first call. Returns `404` unless the server runs with `ENVIRONMENT=development` (the local default from `.dev.vars`). Never ship code that depends on it.

Request:

```json
{ "handle": "ada_dev", "displayName": "K" }
```

Response: same shape as `/auth/apple` (`201` new, `200` existing).

```sh
curl -s -X POST localhost:8787/auth/dev -H 'content-type: application/json' -d '{"handle":"ada_dev"}'
```

---

### GET /me

Response `200`: a Me (your User plus `email`).

### PATCH /me

Change your handle, display name and/or profile photo (the handle picker and profile edit). Send at least one field; fields you leave out are not changed.

```json
{ "handle": "ada", "displayName": "Ada L.", "avatarKey": "users/…/…-avatar.jpg" }
```

`handle`: same rule as sign-in (3 to 30 of `a-z 0-9 _ .`, trimmed and lowercased). Keeping your own handle is fine. `displayName`: up to 80 characters; `null` or `""` clears it. `avatarKey`: a key from `POST /uploads/avatar` that you have already uploaded; `null` removes the photo. The previous photo is deleted from storage when you replace or remove it. Every User then shows it as `avatarUrl` (a signed URL, valid 1 hour; don't cache it longer).

Response `200`: the updated Me. Errors: `400` invalid field or empty body, or `avatarKey` that isn't your uploaded avatar (`details[0].path` is `avatarKey`), `409` `{ "error": "That handle is taken." }`.

### POST /me/sessions/revoke

"Sign out of all devices". No body. Every session token issued before this call stops working at once: other devices get `401` on their next request and must sign in again. The device that asked gets a fresh session, so it stays signed in.

Response `200`: the same shape as sign-in, `{ "token": "…", "expiresAt": "…", "user": Me }`. Replace the stored token with this one. Errors: `401`, `429` (write limit).

Normal sign-out stays on the device: forget the token. Use this when a phone is lost or the user wants every other device signed out.

### DELETE /me

Deletes the account permanently (PRD §9). There is no undo, so confirm in the app first. No body.

Response `204`. What it removes:
- The Sign in with Apple link: the server revokes the stored Apple refresh token first (best effort; if Apple is unreachable the deletion still goes ahead).
- Every image the user uploaded (everything under `users/<id>/` in R2), including uploads never attached to an outfit.
- The user (with their email), their outfits, items and item links, follows in both directions, their likes, comments and saves, and other people's likes, comments and saves on their outfits.
- Any unused sign-in code for their email.

After `204`, the old token returns `401`. Clear the local SwiftData store and sign out. The handle and the email are free again. Signing in with the same Apple ID or email later creates a new, empty account.

If the request fails (`500`), the account still exists, though some images may already be gone. Retry the DELETE.

---

### POST /uploads

Get upload slots for an outfit's photo and cutout and for item crops. Ask only for the slots you will fill. Each slot is signed for the exact size of its file, so send the byte count of each file. Upload the bytes straight to each `uploadUrl`, then send the `key`s to `POST /outfits` or `POST /items`.

Request (all optional, at least one slot):

```json
{ "photoBytes": 812345, "cutoutBytes": 1934521, "itemImageBytes": [204800, 198012] }
```

- `photoBytes`, `cutoutBytes`: the exact size of the JPEG photo and of the PNG cutout, 1 byte to 16 MiB (16,777,216).
- `itemImageBytes`: one exact size per PNG item crop, up to 20 entries, each 1 byte to 16 MiB.

Errors: `400` no slots, a size that is missing, not a whole number or out of range, or more than 20 item crops. `429` above 20 calls a minute (shared with `POST /uploads/avatar`).

Response `201`: only the slots you asked for (`photo` and `cutout` are left out when not requested; `itemImages` is always an array, in request order).

```json
{
  "photo":  { "key": "users/<userId>/<uuid>-photo.jpg",  "uploadUrl": "https://…", "method": "PUT", "contentType": "image/jpeg", "contentLength": 812345 },
  "cutout": { "key": "users/<userId>/<uuid>-cutout.png", "uploadUrl": "https://…", "method": "PUT", "contentType": "image/png", "contentLength": 1934521 },
  "itemImages": [
    { "key": "users/<userId>/<uuid>-item0.png", "uploadUrl": "https://…", "method": "PUT", "contentType": "image/png", "contentLength": 204800 },
    { "key": "users/<userId>/<uuid>-item1.png", "uploadUrl": "https://…", "method": "PUT", "contentType": "image/png", "contentLength": 198012 }
  ],
  "expiresAt": "2026-12-21T10:31:28.000Z"
}
```

Upload each file:

```
PUT <uploadUrl>
Content-Type: <contentType>
Content-Length: <bytes>

<raw image bytes>
```

- `200` means stored. Upload URLs expire after 15 minutes: ask for new slots if one expires.
- `Content-Type` and `Content-Length` must be exactly the slot's `contentType` and `contentLength`. Any other size or type is refused with `403`, so a slot can't be used for a bigger file.
- Do not add an `Authorization` header to the upload request. The URL carries its own signature.
- Photo is JPEG; cutout and item crops are PNG (they need transparency).
- In production the URLs point at R2 directly. In local dev (no R2 keys) they point at this Worker (`/uploads/<key>?expires=…&sig=…`). The client code is the same.
- Keys can only be used by the user who requested them (`400 Unknown upload key` otherwise). Unused slots cost nothing.
- Each key goes in its own kind of field: a `photo` slot in `photoKey`, a `cutout` slot in `cutoutKey`, an `itemImages` slot in an item's `imageKey`, an `avatar` slot in `avatarKey`. Anything else is `400 Wrong kind of upload key`.
- One key, one outfit or item: a key another of your outfits or items already uses is `400 Upload key already used` (retrying the same create, or re-sending a row's own key in a PATCH, is fine). Deleting a row deletes its images, so sharing would break the other row.
- An uploaded file that no outfit, item or profile photo uses is deleted after 24 hours (daily cleanup). Attach it with `POST /outfits`, `POST /items`, `PATCH /outfits/:id`, `PATCH /items/:id` or `PATCH /me` soon after uploading.

### POST /uploads/avatar

A slot for a profile photo. Request: `{ "bytes": 48213 }`, the exact size of the JPEG, 1 byte to 2 MiB (2,097,152). Errors: `400` missing or out-of-range `bytes`, `429` as for `POST /uploads`. Response `201`:

```json
{
  "avatar": { "key": "users/…/…-avatar.jpg", "uploadUrl": "https://…", "method": "PUT", "contentType": "image/jpeg", "contentLength": 48213 },
  "expiresAt": "2026-12-22T12:15:00.000Z"
}
```

PUT the JPEG to `uploadUrl` as above (a square crop around 512 px is plenty), then `PATCH /me { "avatarKey": key }`. Only avatar keys are accepted there, so an outfit photo can't become (and later be deleted as) an avatar.

---

### GET /outfits

My outfits, newest first (by `wornOn`, then `createdAt`).

Query: `limit` 1 to 100 (default 50), `cursor` from the previous page.

Response `200`:

```json
{ "outfits": [ /* Outfit */ ], "nextCursor": "eyJ3Ijoi…" }
```

`nextCursor` is `null` on the last page. Next page: `GET /outfits?limit=50&cursor=<nextCursor>` (URL-encode the cursor).

---

### POST /outfits

Request (only `wornOn` is required):

```json
{
  "id": "e9ea60e6-a93d-48b4-ab50-6aac8d941551",
  "wornOn": "2026-12-21",
  "photoKey": "users/<userId>/<uuid>-photo.jpg",
  "cutoutKey": "users/<userId>/<uuid>-cutout.png",
  "tempC": 7.5,
  "conditions": "cloudy",
  "activity": "work",
  "note": "First cold day",
  "isPublic": false,
  "itemIds": ["7b578100-1136-4fec-8c2f-1166eab649e7"]
}
```

| Field | Rules |
|---|---|
| `id` | Optional UUID. Send the SwiftData model's id so offline-created outfits sync once: repeating the POST with the same id returns the existing outfit with `200`. |
| `wornOn` | Required, real date `YYYY-MM-DD` |
| `photoKey`, `cutoutKey` | Optional, from `POST /uploads` |
| `tempC` | Optional number, -90 to 70 |
| `conditions`, `activity` | Optional strings, max 60 |
| `note` | Optional string, max 1000 |
| `isPublic` | Optional, default `false` |
| `itemIds` | Optional, up to 50 of **your** item ids. Unknown ids → `400`, nothing is saved. |

Response `201`: the Outfit (with `items`). `200` if `id` already existed for you. `409` if `id` belongs to someone else.

---

### GET /outfits/:id

Response `200`: the Outfit. `404` if it does not exist or is not yours, including other users' public outfits: use `GET /outfits/:id/entry` for those.

### GET /outfits/:id/entry

One outfit as a FeedEntry (outfit, author, counts, `likedByMe`, `savedByMe`), for Feed or Profile → detail. Works for my own outfits and for anyone's public outfit, followed or not (the same rule as likes, comments and profile grids). `404` otherwise.

---

### PATCH /outfits/:id

Send only the fields to change. Same rules as `POST /outfits`, without `id` and `itemIds`. Send `null` to clear an optional field. An empty body is `400`.

```json
{ "note": "cosy", "isPublic": true }
```

Response `200`: the updated Outfit. Replacing `photoKey`/`cutoutKey` deletes the old image.

---

### DELETE /outfits/:id

Response `204`, no body. Deletes the outfit and its photo and cutout. Linked closet items stay.

---

### POST /outfits/:id/items

Link closet items to an outfit. Already-linked items are ignored.

```json
{ "itemIds": ["7b578100-1136-4fec-8c2f-1166eab649e7"] }
```

Response `200`: the Outfit with its updated `items`. Unknown or other users' item ids → `400`, nothing linked.

### DELETE /outfits/:id/items/:itemId

Unlink one item (the item stays in the closet). Response `200`: the Outfit.

---

### GET /items

My closet items, sorted by category then name. Optional query `category=top|bottom|outerwear|shoes|bag|accessory`.

Response `200`:

```json
{ "items": [ /* Item */ ] }
```

### POST /items

```json
{
  "id": "7b578100-1136-4fec-8c2f-1166eab649e7",
  "name": "Black tee",
  "category": "top",
  "colour": "black",
  "brand": "Uniqlo",
  "imageKey": "users/<userId>/<uuid>-item0.png"
}
```

`name` (1 to 80) and `category` are required. `colour` max 40, `brand` max 80. `id` works like outfits: optional UUID, idempotent retry returns `200`.

Response `201`: the Item.

To reuse an item across outfits (PRD "same item, one closet entry"), create it once, then link its id to each outfit.

### GET /items/:id

Response `200`: the Item. `404` if not yours.

### PATCH /items/:id

Rename, recategorise or change the crop. Partial, like outfits.

```json
{ "name": "Charcoal tee", "category": "top" }
```

Response `200`: the updated Item.

### DELETE /items/:id

Response `204`. Removes the item from every outfit it was linked to, and deletes its crop image.

---

## Social (PRD P1)

### GET /users?handle=ada

Exact handle lookup (case-insensitive), so people can find each other. Response `200`: a Profile. `404` if no such handle. `400` if `handle` is missing or invalid.

### GET /users/search?q=ad

Find People. Accounts whose handle starts with `q`, or whose display name has a word starting with `q` (case-insensitive; a leading `@` is ignored). Handle matches come first (an exact handle at the top), then name matches. Leaves out you, hidden accounts and anyone you blocked or who blocked you.

`q`: 1 to 30 characters. `limit`: 1 to 20, default 20. There is no paging: refine the query instead.

```json
{ "users": [ /* Profile */ ] }
```

Errors: `400` empty or too long `q`.

### GET /users/:id

Response `200`: a Profile.

### GET /users/:id/outfits

The Profile tab grid. For another user: only their public outfits. For me (`:id` is my id): all my outfits, public and private.

Same order and paging as `GET /outfits` (newest `wornOn` first). Query: `limit` 1 to 100 (default 50), `cursor`.

Response `200`:

```json
{ "outfits": [ /* Outfit */ ], "nextCursor": null }
```

`404` for an unknown user.

### POST /users/:id/follow

No body. Follows the user. Following someone you already follow is fine.

Response `200`: the followed user's Profile (`isFollowing: true`, updated `followerCount`). `400` for yourself, `404` for an unknown user. Rate limit: 30 a minute.

### DELETE /users/:id/follow

Unfollow. Unfollowing someone you don't follow is fine. Response `200`: their Profile (`isFollowing: false`).

---

### GET /feed

Public outfits from people I follow, newest **published** first (by `publishedAt`, not `wornOn` or `createdAt`). My own outfits are not in my feed. Outfits made private drop out right away.

Query: `limit` 1 to 50 (default 20), `cursor` from the previous page.

Response `200`:

```json
{
  "entries": [ /* FeedEntry */ ],
  "nextCursor": "WyIyMDI2LTEyLTIxVDEw…"
}
```

`nextCursor` is `null` on the last page. Next page: `GET /feed?cursor=<nextCursor>` (URL-encode it).

**Publish time rule.** `publishedAt` is set the first time an outfit becomes public: on `POST /outfits` with `isPublic: true`, or on the first `PATCH` to `isPublic: true`. It is never cleared or moved. So:
- An old outfit published today goes to the top of followers' feeds.
- Making an outfit private removes it from feeds. Making it public again puts it back at its **original** position. Toggling cannot bump a post to the top.

---

### POST /outfits/:id/like

No body. Liking twice is fine. Rate limit: 60 a minute. Response `200`:

```json
{ "likeCount": 3, "likedByMe": true }
```

### DELETE /outfits/:id/like

Unlike. Response `200`: `{ "likeCount": 2, "likedByMe": false }`.

Both return `404` if the outfit is not visible to me.

---

### POST /outfits/:id/save

Saves (bookmarks) an outfit. No body. Saving twice is fine. Saves are private: the owner is not told and there is no count. I can save my own outfits too. Response `200`: `{ "savedByMe": true }`. `404` if the outfit is not visible to me.

### DELETE /outfits/:id/save

Unsave. Response `200`: `{ "savedByMe": false }`, also when it was not saved. Works even if the outfit has since gone private, so a stale bookmark can be removed. `404` only when there was nothing to remove and the outfit is not visible to me.

### GET /me/saves

My saved outfits, newest **save** first. Query: `limit` 1 to 50 (default 20), `cursor` from the previous page.

Response `200`:

```json
{
  "entries": [ { /* FeedEntry */, "savedAt": "2026-12-21T10:00:00.000Z" } ],
  "nextCursor": null
}
```

An outfit that goes private drops out of the list but the save is kept: it comes back if the outfit is made public again. A save disappears for good when the outfit or either account is deleted.

---

### GET /outfits/:id/comments

Oldest first, so a thread reads top to bottom. Query: `limit` 1 to 100 (default 50), `cursor`.

Response `200`:

```json
{ "comments": [ /* Comment */ ], "nextCursor": null }
```

### POST /outfits/:id/comments

```json
{ "body": "love the coat" }
```

`body`: 1 to 500 characters after trimming, with no blocked words (`400`, see "Word filter"). Rate limit: 10 a minute. Response `201`: the Comment.

### DELETE /outfits/:id/comments/:commentId

The comment's author or the outfit's owner can delete it. Response `204`. `403` for anyone else who can see the outfit, `404` if the comment or outfit doesn't exist or isn't visible.

---

## Word filter

Usernames, display names and comments are checked against a short list of slurs and strong profanity (`src/lib/blocked-words.ts`). Whole words only, so "Scunthorpe", "assassin" and "cocktail" pass. Simple disguises are caught: case, accents, `sh1t`/`$hit`, `fuuuck`, `f.u.c.k`. A match is `400` with the field and a message to show as it is:

| Where | `details[0]` |
|---|---|
| `handle` (sign-up, `PATCH /me`) | `{ "path": "handle", "message": "That username isn't allowed. Try another." }` |
| `displayName` (sign-up, `PATCH /me`) | `{ "path": "displayName", "message": "That name isn't allowed. Try another." }` |
| comment `body` | `{ "path": "body", "message": "Your comment has words that aren't allowed on Fitlog." }` |

Existing usernames and comments aren't checked again. Outfit notes and item names aren't filtered: other people see them only on public outfits, and reports cover them.

---

## Moderation

### What's hidden from whom

- **Reports.** When 3 different people report the same outfit, comment or account, it is hidden from everyone except its owner until a moderator reviews it. The owner isn't told and still sees it everywhere. Hidden outfits leave the feed, profile grids, saves and `/entry` (`404`); hidden comments leave comment lists and `commentCount`; a hidden account's profile is `404` and its outfits and comments disappear.
- **Blocks.** A block works both ways for content: neither person sees the other's outfits or comments (they are left out of lists, and opening one is `404`). The blocked person can't open the blocker's profile (`404`, as if it didn't exist), follow them, or comment on or like their outfits. The blocker can still open the blocked profile, with `blockedByMe: true` and an empty grid, to unblock. Blocking removes follows in both directions; unblocking doesn't restore them. Nobody is told.

Everyone else is unaffected. Your own things are never hidden from you.

### POST /reports

```json
{ "targetType": "outfit", "targetId": "e9ea60e6-…", "reason": "spam", "note": "optional, up to 500 characters" }
```

`targetType`: `outfit`, `comment` or `user`. `reason`: `spam`, `nudity`, `harassment`, `hate`, `violence`, `self_harm` or `other`. `note` is optional (`null` or `""` for none).

Response `201` `{ "reported": true }` for a new report, `200` with the same body if you already reported it (nothing changes; it is never an error). Each new report is emailed to the moderator.

Errors: `400` invalid field, or your own outfit, comment or account; `404` the target doesn't exist or you can't see it; `429` more than 10 reports a minute.

After a report, the app can offer to block the account too.

### POST /users/:id/block

No body. Response `200`: their Profile, with `blockedByMe: true` and follows removed. Blocking twice is fine. Errors: `400` yourself, `404` no such user. Shares the follow rate limit.

### DELETE /users/:id/block

Response `200`: their Profile, with `blockedByMe: false`. Fine when not blocked.

### GET /me/blocks

The accounts I blocked, newest first (for a "Blocked accounts" screen in settings):

```json
{ "users": [{ /* User */, "blockedAt": "2026-12-22T11:00:00.000Z" }] }
```

### POST /admin/unhide (moderator only)

`Authorization: Bearer <ADMIN_SECRET>`, not a session token. `404` when the server has no `ADMIN_SECRET`, `401` for a wrong one.

```json
{ "targetType": "outfit", "targetId": "e9ea60e6-…" }
```

Makes the target visible again and marks its reports reviewed, so only new reports count towards hiding it again. People who already reported it can't report it a second time. Response `200` `{ "unhidden": true, "reviewedReports": 3 }`; `404` if the target doesn't exist. The moderation email for the third report includes this exact call.

### POST /admin/remove (moderator only)

Same auth and body as unhide, `targetType` `outfit` or `comment`. Deletes it for good: an outfit with its photos, item links, likes, comments and saves; a comment on its own. Its reports are marked reviewed. Nobody is notified. Response `200` `{ "removed": true, "reviewedReports": 1 }`. `404` if it doesn't exist, `400` for `user` (use suspend).

### POST /admin/suspend, POST /admin/unsuspend (moderator only)

Same auth. Body `{ "userId": "…" }`.

- **Suspend:** the account is hidden from everyone (profile, outfits, comments), every session is revoked, and signing in again answers `403` `{ "error": "This account has been suspended for breaking the Terms of use." }`. Nothing is deleted. Reports on the account are marked reviewed. Response `200` `{ "suspended": true, "reviewedReports": 2 }`.
- **Unsuspend:** visible again and able to sign in. Old sessions stay revoked. Response `200` `{ "unsuspended": true }`, `404` if the account isn't suspended.

In the app, a `403` from sign-in should show the error message.

---

## Rate limits

Per user, per minute:
- comments 10, likes 60, follows and blocks 30, reports 10 (`POST` only; unlikes, unfollows and unblocks are not limited);
- upload slots 20 (`POST /uploads` and `POST /uploads/avatar` together);
- writes 300: `POST`, `PATCH` and `DELETE` on `/outfits`, `/outfits/:id`, `/outfits/:id/items`, `/items`, `/items/:id`, plus `PATCH /me`. Sync of a large closet can reach this: stop on `429` and continue on the next sync;
- user lookups 120: `GET /users?handle=` and `GET /users/search` together. Debounce search-as-you-type.

Other reads are not limited. Over the limit:

```
HTTP/1.1 429 Too Many Requests
Retry-After: 60

{ "error": "Too many requests. Try again in a minute." }
```

Show the message and don't retry automatically before `Retry-After`. Limits are counted per Cloudflare location, so they are approximate.

