-- Saved (bookmarked) outfits. Private to the saver: nobody else sees who saved what or how often.
-- Rows go with the user or the outfit (ON DELETE CASCADE). A save on an outfit that later goes private
-- is kept but hidden from GET /me/saves until the outfit is public again.
CREATE TABLE saves (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  outfit_id  TEXT NOT NULL REFERENCES outfits(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, outfit_id)
);
-- GET /me/saves: newest save first, keyset on (created_at, outfit_id).
CREATE INDEX idx_saves_user_created ON saves(user_id, created_at, outfit_id);
