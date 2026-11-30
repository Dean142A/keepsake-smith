-- Full-text search over posts, backed by FTS5.
-- External-content table: the index stores only the terms, the rows stay in `posts`.

CREATE VIRTUAL TABLE posts_fts USING fts5(
  title,
  excerpt,
  content_text,
  content = 'posts',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

-- Keep the index in step with `posts`. Everything is indexed; the search
-- route filters to status='publish' by joining back to `posts`.
CREATE TRIGGER posts_fts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts(rowid, title, excerpt, content_text)
  VALUES (new.id, new.title, new.excerpt, new.content_text);
END;

CREATE TRIGGER posts_fts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, excerpt, content_text)
  VALUES ('delete', old.id, old.title, old.excerpt, old.content_text);
END;

CREATE TRIGGER posts_fts_au AFTER UPDATE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, excerpt, content_text)
  VALUES ('delete', old.id, old.title, old.excerpt, old.content_text);
  INSERT INTO posts_fts(rowid, title, excerpt, content_text)
  VALUES (new.id, new.title, new.excerpt, new.content_text);
END;
