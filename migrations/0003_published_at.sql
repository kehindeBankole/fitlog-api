-- When an outfit was first made public. Set once on the first private -> public change and
-- kept after that (also if it goes private again), so toggling cannot bump it to the top of feeds.
ALTER TABLE outfits ADD COLUMN published_at TEXT;
UPDATE outfits SET published_at = created_at WHERE is_public = 1;

DROP INDEX idx_outfits_user_public_created;
CREATE INDEX idx_outfits_user_public_published ON outfits(user_id, is_public, published_at);
