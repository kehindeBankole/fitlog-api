-- Fitlog initial schema. See PRD.md section 8.
-- ids are text UUIDs; timestamps are ISO-8601 UTC text; *_key columns hold R2 object keys.

CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  apple_sub    TEXT UNIQUE,
  handle       TEXT NOT NULL UNIQUE,
  display_name TEXT,
  avatar_key   TEXT,
  created_at   TEXT NOT NULL
);

CREATE TABLE outfits (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  worn_on     TEXT NOT NULL,            -- YYYY-MM-DD
  cutout_key  TEXT,
  photo_key   TEXT,
  temp_c      REAL,
  conditions  TEXT,
  activity    TEXT,
  note        TEXT,
  is_public   INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_outfits_user_worn_on ON outfits(user_id, worn_on);

CREATE TABLE items (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  category   TEXT NOT NULL CHECK (category IN ('top', 'bottom', 'outerwear', 'shoes', 'bag', 'accessory')),
  colour     TEXT,
  brand      TEXT,
  image_key  TEXT
);
CREATE INDEX idx_items_user_id ON items(user_id);

CREATE TABLE outfit_items (
  outfit_id TEXT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
  item_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  PRIMARY KEY (outfit_id, item_id)
);
CREATE INDEX idx_outfit_items_item_id ON outfit_items(item_id);

CREATE TABLE follows (
  follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX idx_follows_followee_id ON follows(followee_id);

CREATE TABLE likes (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  outfit_id  TEXT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, outfit_id)
);
CREATE INDEX idx_likes_outfit_id ON likes(outfit_id);

CREATE TABLE comments (
  id         TEXT PRIMARY KEY,
  outfit_id  TEXT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_comments_outfit_id ON comments(outfit_id, created_at);
CREATE INDEX idx_comments_user_id ON comments(user_id);
