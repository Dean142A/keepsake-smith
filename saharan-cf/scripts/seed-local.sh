#!/usr/bin/env bash
# Build a local SQLite database from schema/ + seeds/ and sanity-check it.
# D1 is SQLite, so this catches schema and seed errors before touching the
# real database. Use `wrangler d1 execute` to apply the same files remotely.
#
# Usage: scripts/seed-local.sh [out.db]
set -euo pipefail
cd "$(dirname "$0")/.."

DB="${1:-${TMPDIR:-/tmp}/saharanstyles-verify.db}"
rm -f "$DB"

echo "building $DB"
for f in schema/*.sql; do
  printf '  schema %s\n' "$(basename "$f")"
  sqlite3 "$DB" < "$f"
done
for f in seeds/*.sql; do
  printf '  seed   %s\n' "$(basename "$f")"
  sqlite3 "$DB" < "$f"
done

echo
echo "row counts"
sqlite3 "$DB" <<'SQL'
.mode list
.separator '  '
SELECT 'settings',   count(*) FROM settings
UNION ALL SELECT 'users',      count(*) FROM users
UNION ALL SELECT 'media',      count(*) FROM media
UNION ALL SELECT 'terms',      count(*) FROM terms
UNION ALL SELECT 'posts',      count(*) FROM posts
UNION ALL SELECT 'post_terms', count(*) FROM post_terms
UNION ALL SELECT 'comments',   count(*) FROM comments
UNION ALL SELECT 'posts_fts',  count(*) FROM posts_fts;
SQL

echo
echo "integrity"
sqlite3 "$DB" <<'SQL'
.mode list
.separator '  '
PRAGMA foreign_keys = ON;
SELECT 'fk violations', count(*) FROM pragma_foreign_key_check;
SELECT 'posts w/ missing author', count(*) FROM posts p
  LEFT JOIN users u ON u.id = p.author_id WHERE p.author_id IS NOT NULL AND u.id IS NULL;
SELECT 'posts w/ missing featured image', count(*) FROM posts p
  LEFT JOIN media m ON m.id = p.featured_media_id WHERE p.featured_media_id IS NOT NULL AND m.id IS NULL;
SELECT 'post_terms orphans', count(*) FROM post_terms pt
  LEFT JOIN terms t ON t.id = pt.term_id WHERE t.id IS NULL;
SELECT 'comments on missing posts', count(*) FROM comments c
  LEFT JOIN posts p ON p.id = c.post_id WHERE p.id IS NULL;
SELECT 'posts still linking saharan.local', count(*) FROM posts WHERE content_html LIKE '%saharan.local%';
SELECT 'posts still linking googleusercontent', count(*) FROM posts WHERE content_html LIKE '%googleusercontent%';
SELECT 'media rows with no key', count(*) FROM media WHERE r2_key IS NULL OR r2_key = '';
SQL

echo
echo "search smoke test (FTS5)"
sqlite3 "$DB" <<'SQL'
.mode list
.separator '  '
SELECT p.slug, round(-bm25(posts_fts), 2) AS score
FROM posts_fts
JOIN posts p ON p.id = posts_fts.rowid
WHERE posts_fts MATCH 'fashion' AND p.status = 'publish' AND p.type = 'post'
ORDER BY bm25(posts_fts) LIMIT 5;
SQL
echo
echo "db -> $DB"
