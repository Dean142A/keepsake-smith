-- saharanstyles: D1 schema
-- WordPress IDs are preserved throughout so re-imports are idempotent
-- and old /?p=<id> style URLs stay resolvable.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------- settings
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL
);

-- ---------------------------------------------------------------- authors
CREATE TABLE users (
  id             INTEGER PRIMARY KEY,
  login          TEXT NOT NULL UNIQUE,
  slug           TEXT NOT NULL UNIQUE,
  display_name   TEXT NOT NULL,
  email          TEXT,
  bio            TEXT,
  avatar_media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
  role           TEXT NOT NULL DEFAULT 'author'
                   CHECK (role IN ('admin','editor','author','subscriber')),
  -- set by scripts/set-password.mjs; WP phpass hashes are NOT migrated
  password_hash  TEXT,
  created_at     TEXT NOT NULL
);

-- ---------------------------------------------------------------- media
CREATE TABLE media (
  id          INTEGER PRIMARY KEY,
  r2_key      TEXT NOT NULL UNIQUE,   -- e.g. 2025/01/foo.jpg
  filename    TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  width       INTEGER,
  height      INTEGER,
  filesize    INTEGER,
  alt         TEXT,
  title       TEXT,
  caption     TEXT,
  -- JSON: {"medium":{"key":"2025/01/foo-300x200.jpg","w":300,"h":200}, ...}
  sizes       TEXT NOT NULL DEFAULT '{}',
  uploaded_at TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX media_uploaded_at ON media(uploaded_at DESC);

-- ---------------------------------------------------------------- terms
CREATE TABLE terms (
  id          INTEGER PRIMARY KEY,
  taxonomy    TEXT NOT NULL CHECK (taxonomy IN ('category','post_tag')),
  slug        TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT,
  parent_id   INTEGER REFERENCES terms(id) ON DELETE SET NULL,
  UNIQUE (taxonomy, slug)
);

-- ---------------------------------------------------------------- posts
CREATE TABLE posts (
  id            INTEGER PRIMARY KEY,
  type          TEXT NOT NULL DEFAULT 'post' CHECK (type IN ('post','page')),
  slug          TEXT NOT NULL,
  title         TEXT NOT NULL,
  excerpt       TEXT,
  content_html  TEXT NOT NULL DEFAULT '',
  -- tag-stripped copy of content_html, kept only to feed the FTS index
  content_text  TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('publish','draft','pending','private','trash')),
  author_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  featured_media_id   INTEGER REFERENCES media(id) ON DELETE SET NULL,
  primary_category_id INTEGER REFERENCES terms(id) ON DELETE SET NULL,
  comments_open INTEGER NOT NULL DEFAULT 1,
  published_at  TEXT,
  updated_at    TEXT,
  -- SEO. Rank Math was inactive on the source site, so these are mostly null
  -- and the build falls back to the templates in `settings`.
  seo_title       TEXT,
  seo_description TEXT,
  canonical_url   TEXT,
  focus_keyword   TEXT,
  og_media_id     INTEGER REFERENCES media(id) ON DELETE SET NULL,
  noindex         INTEGER NOT NULL DEFAULT 0,
  UNIQUE (type, slug)
);
CREATE INDEX posts_feed     ON posts(type, status, published_at DESC);
CREATE INDEX posts_author   ON posts(author_id, status, published_at DESC);

CREATE TABLE post_terms (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  term_id INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, term_id)
);
CREATE INDEX post_terms_term ON post_terms(term_id);

-- ---------------------------------------------------------------- comments
CREATE TABLE comments (
  id           INTEGER PRIMARY KEY,
  post_id      INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  parent_id    INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  author_name  TEXT NOT NULL,
  author_email TEXT,
  author_url   TEXT,
  content      TEXT NOT NULL,
  -- new submissions land as 'pending' and are published only on approval
  status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('approved','pending','spam','trash')),
  created_at   TEXT NOT NULL,
  ip           TEXT,
  user_agent   TEXT
);
CREATE INDEX comments_post     ON comments(post_id, status, created_at);
CREATE INDEX comments_moderate ON comments(status, created_at DESC);

-- ---------------------------------------------------------------- redirects
CREATE TABLE redirects (
  from_path TEXT PRIMARY KEY,
  to_path   TEXT NOT NULL,
  status    INTEGER NOT NULL DEFAULT 301
);

-- ---------------------------------------------------------------- admin auth
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,          -- opaque random token id
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX sessions_user ON sessions(user_id);

-- ---------------------------------------------------- incremental rebuilds
-- Publishing enqueues the paths that went stale; the build drains the queue
-- and regenerates only those. See step 5.
CREATE TABLE rebuild_queue (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  path       TEXT NOT NULL,
  reason     TEXT,
  queued_at  TEXT NOT NULL,
  claimed_at TEXT,
  done_at    TEXT
);
CREATE INDEX rebuild_pending ON rebuild_queue(done_at, queued_at);
