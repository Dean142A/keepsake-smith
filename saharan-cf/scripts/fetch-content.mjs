// Pull the content out of D1 into a local SQLite file for the build.
//
//   node scripts/fetch-content.mjs <out.sqlite> [--queue-only]
//
// `wrangler d1 export` is not usable here: it refuses any database holding a
// virtual table, and posts_fts is FTS5 ("cannot export databases with virtual
// tables"). So each content table is read with a SELECT instead and replayed
// locally. The snapshot deliberately has no FTS table — search runs in the
// Worker against D1, the generator never queries it.

import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// --queue-only is checked across all arguments: called on its own there is no
// output path, and positional parsing would otherwise swallow the flag as one.
const args = process.argv.slice(2);
const queueOnly = args.includes('--queue-only');
const outPath = args.find((a) => !a.startsWith('--'));
if (!outPath && !queueOnly) {
  console.error('usage: fetch-content.mjs <out.sqlite> | --queue-only');
  process.exit(1);
}
const DB_NAME = process.env.D1_NAME || 'saharanstyles';

/** Run a read-only query against the remote D1 and return the rows. */
function query(sql) {
  const raw = execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', DB_NAME, '--remote', '-y', '--json', '--command', sql],
    { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  // wrangler prints a banner before the JSON on some versions.
  const start = raw.indexOf('[');
  const parsed = JSON.parse(raw.slice(start));
  return parsed[0]?.results ?? [];
}

if (queueOnly) {
  for (const row of query('SELECT DISTINCT path FROM rebuild_queue WHERE done_at IS NULL')) {
    console.log(row.path);
  }
  process.exit(0);
}

if (existsSync(outPath)) rmSync(outPath);
const db = new DatabaseSync(outPath);

// Only the tables the generator reads; no virtual tables, no sessions.
// Every migration except the FTS one — the snapshot has no virtual table.
// Strip line comments *before* splitting: the schema has a comment reading
// "set by scripts/set-password.mjs; WP phpass hashes..." and that semicolon
// would otherwise cut a CREATE TABLE in half.
const schemaFiles = readdirSync('schema')
  .filter((f) => f.endsWith('.sql') && !f.includes('fts'))
  .sort();
const schema = schemaFiles
  .map((f) => readFileSync(join('schema', f), 'utf8'))
  .join('\n')
  .replace(/--[^\n]*/g, '')
  .split(';')
  .map((s) => s.trim())
  .filter((s) => s && !/^PRAGMA/i.test(s));
for (const stmt of schema) {
  try { db.exec(stmt + ';'); } catch (err) {
    if (!/already exists/i.test(String(err.message))) throw err;
  }
}

const TABLES = {
  settings: ['key', 'value'],
  users: ['id', 'login', 'slug', 'display_name', 'email', 'bio', 'role', 'created_at', 'role_title', 'avatar_media_id'],
  media: ['id', 'r2_key', 'filename', 'mime_type', 'width', 'height', 'filesize', 'alt', 'title', 'caption', 'sizes', 'uploaded_at', 'uploaded_by'],
  terms: ['id', 'taxonomy', 'slug', 'name', 'description', 'parent_id'],
  posts: ['id', 'type', 'slug', 'title', 'excerpt', 'content_html', 'content_text', 'status', 'author_id', 'featured_media_id', 'primary_category_id', 'comments_open', 'published_at', 'updated_at', 'seo_title', 'seo_description', 'canonical_url', 'focus_keyword', 'noindex'],
  post_terms: ['post_id', 'term_id'],
  comments: ['id', 'post_id', 'parent_id', 'author_name', 'author_email', 'author_url', 'content', 'status', 'created_at', 'ip', 'user_agent'],
  redirects: ['from_path', 'to_path', 'status'],
};

db.exec('PRAGMA foreign_keys = OFF;');
for (const [table, cols] of Object.entries(TABLES)) {
  const rows = query(`SELECT ${cols.join(', ')} FROM ${table}`);
  if (!rows.length) { console.error(`  ${table.padEnd(12)} 0`); continue; }
  const insert = db.prepare(
    `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
  );
  for (const row of rows) insert.run(...cols.map((c) => row[c] ?? null));
  console.error(`  ${table.padEnd(12)} ${rows.length}`);
}
db.exec('PRAGMA foreign_keys = ON;');
db.close();
console.error(`snapshot -> ${outPath}`);
