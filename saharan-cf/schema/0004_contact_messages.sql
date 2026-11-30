-- The Contact page posts here. Messages are stored first and emailed second,
-- so nothing is lost if the mail provider is not configured or is down.
CREATE TABLE contact_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  ip         TEXT,
  emailed    INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','read','archived'))
);
CREATE INDEX contact_messages_new ON contact_messages(status, created_at DESC);
