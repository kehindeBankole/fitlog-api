-- Moderation: reports, auto-hide after 3 distinct reporters, and blocks.

-- One report per reporter per target. target_id is an outfit, comment or user id; no foreign key,
-- so a report outlives the deleted outfit or comment it was about (the email already went out).
-- reviewed_at is set when an admin unhides the target; only unreviewed reports count towards hiding.
CREATE TABLE reports (
  id          TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('outfit', 'comment', 'user')),
  target_id   TEXT NOT NULL,
  reason      TEXT NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL,
  reviewed_at TEXT,
  UNIQUE (reporter_id, target_type, target_id)
);
CREATE INDEX idx_reports_target ON reports(target_type, target_id);

-- Set when a target is auto-hidden; NULL when visible. Hidden things stay visible to their owner.
ALTER TABLE outfits ADD COLUMN hidden_at TEXT;
ALTER TABLE comments ADD COLUMN hidden_at TEXT;
ALTER TABLE users ADD COLUMN hidden_at TEXT;

-- blocker_id blocked blocked_id. Either direction hides each one's outfits and comments from the other.
CREATE TABLE blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX idx_blocks_blocked ON blocks(blocked_id);
