-- Newsletter sign-ups get a table of their own.
--
-- They were parked in `settings` under a namespaced key ("subscriber:<email>")
-- until a provider was chosen. That was fine until the build started reading
-- the site's content back out of the Worker: `settings` is read wholesale
-- there, so reader addresses sat one slip of an allow-list away from being
-- served publicly. A table also means they can be counted, exported and
-- unsubscribed, none of which a settings key supports.

CREATE TABLE IF NOT EXISTS subscribers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  ip         TEXT,
  status     TEXT NOT NULL DEFAULT 'active'
               CHECK (status IN ('active','unsubscribed'))
);
CREATE INDEX IF NOT EXISTS subscribers_created ON subscribers(created_at DESC);

INSERT OR IGNORE INTO subscribers (email, created_at)
  SELECT substr(key, length('subscriber:') + 1), value
    FROM settings WHERE key LIKE 'subscriber:%';
DELETE FROM settings WHERE key LIKE 'subscriber:%';
