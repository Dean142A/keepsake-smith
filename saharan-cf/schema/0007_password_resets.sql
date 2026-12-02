-- Password reset links.
--
-- There was no way back in for someone who forgot their password: an
-- administrator had to run scripts/set-password.mjs from a laptop. That is
-- fine for two accounts and untenable for a masthead.
--
-- Only the SHA-256 of the token is stored, exactly as with sessions, so a
-- dump of this table cannot be replayed as a reset. The raw token exists in
-- one place only -- the link in the person's mailbox.
CREATE TABLE IF NOT EXISTS password_resets (
  id           TEXT PRIMARY KEY,            -- sha256(token), never the token
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  requested_ip TEXT,
  -- Why rows are retired rather than deleted: asking for a new link has to
  -- kill the old one, but the per-account rate limit counts rows in the last
  -- hour. Delete on supersede and the counter can never climb above one --
  -- the limit would silently cancel itself out. Rows are swept after a day.
  invalidated_at TEXT
);

-- Both lookups this table gets: "how many has this account asked for lately"
-- (the per-account cap) and the cascade when a user is deleted.
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets (user_id, created_at);
-- The per-IP cap scans by address and time.
CREATE INDEX IF NOT EXISTS idx_password_resets_ip ON password_resets (requested_ip, created_at);
