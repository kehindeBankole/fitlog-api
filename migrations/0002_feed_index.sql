-- GET /feed: public outfits of followed users, newest first.
CREATE INDEX idx_outfits_user_public_created ON outfits(user_id, is_public, created_at);
