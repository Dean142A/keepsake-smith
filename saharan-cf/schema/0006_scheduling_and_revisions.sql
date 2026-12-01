-- Scheduling, and a history to fall back on.

-- Why a separate column rather than WordPress's 'future' status: the status
-- column carries a CHECK constraint, and SQLite cannot alter one -- adding a
-- value means rebuilding the table, with its foreign keys and its FTS
-- triggers, against a live database. A nullable timestamp beside it costs
-- nothing and is reversible.
--
-- A post with publish_at set and status 'draft' is scheduled. The cron in
-- src/worker/index.js flips it when the time comes.
ALTER TABLE posts ADD COLUMN publish_at TEXT;
CREATE INDEX IF NOT EXISTS posts_scheduled ON posts(publish_at) WHERE publish_at IS NOT NULL;

-- Revisions. WordPress keeps one per save and never prunes, which is how a
-- wp_posts table ends up ten times the size of the writing in it. This keeps
-- the last REVISION_LIMIT per post (see admin-api.js) and drops the rest.
CREATE TABLE IF NOT EXISTS post_revisions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id      INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  content_html TEXT NOT NULL,
  excerpt      TEXT,
  status       TEXT,
  -- who the post belonged to at the time, and who saved over it
  author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  saved_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS post_revisions_post ON post_revisions(post_id, created_at DESC);
