// Build a local SQLite snapshot of the site's content for the generator.
//
//   node scripts/fetch-content.mjs <out.sqlite>            # from /api/export.json
//   node scripts/fetch-content.mjs <out.sqlite> --via-wrangler
//   node scripts/fetch-content.mjs --stale-paths            # what is queued
//
// Default source is the running Worker's /api/export.json, which serves the
// published content and nothing else. That matters because Workers Builds gives
// the build command no Cloudflare credentials: reading content over HTTPS means
// no CLOUDFLARE_API_TOKEN has to exist, be pasted into a dashboard, or be kept
// in sync with a rotation policy. See src/worker/routes/export.js.
//
// --via-wrangler is the escape hatch for a machine that is logged in with
// `wrangler login` and wants to read D1 directly -- including drafts, which the
// export deliberately omits. It is not used in CI.
//
// `wrangler d1 export` is not an option either way: it refuses any database
// holding a virtual table, and posts_fts is FTS5. The snapshot has no FTS
// table -- search runs in the Worker against D1, the generator never queries it.

import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
};
const outPath = args.find((a) => !a.startsWith('--') && a !== valueOf('--from'));

const stalePathsOnly = has('--stale-paths');
const viaWrangler = has('--via-wrangler');
const DB_NAME = process.env.D1_NAME || 'saharanstyles';
const SITE_URL = (valueOf('--from') || process.env.SITE_URL || siteUrlFromWranglerToml() || 'https://www.saharanstyles.com')
  .replace(/\/+$/, '');

if (!outPath && !stalePathsOnly) {
  console.error('usage: fetch-content.mjs <out.sqlite> [--from <site-url>] [--via-wrangler]');
  process.exit(1);
}

/** Keep the default in one place: wrangler.toml already names the site. */
function siteUrlFromWranglerToml() {
  try {
    const m = readFileSync('wrangler.toml', 'utf8').match(/^\s*SITE_URL\s*=\s*"([^"]+)"/m);
    return m && m[1];
  } catch { return undefined; }
}

// ---------------------------------------------------------------- sources

async function fromExport() {
  const url = `${SITE_URL}/api/export.json`;
  console.error(`==> GET ${url}`);
  let res;
  try {
    res = await fetch(url, { headers: { 'user-agent': 'saharanstyles-build' } });
  } catch (err) {
    fail(`could not reach ${url}: ${err && err.message}`,
      'The build reads the published content from the running Worker.',
      'If the Worker is not deployed yet, seed a local snapshot instead:',
      '  bash scripts/seed-local.sh');
  }
  if (!res.ok) {
    fail(`${url} returned ${res.status}`,
      res.status === 404
        ? 'That Worker is older than this build script -- deploy the Worker first\n(`npx wrangler deploy`), then run the build again.'
        : (await res.text().catch(() => '')).slice(0, 300));
  }
  const data = await res.json();
  if (!data || !Array.isArray(data.posts)) fail(`${url} did not return a content export`);
  console.error(`    version ${data.version}, generated ${data.generated_at}, cache ${res.headers.get('x-export-cache') || '-'}`);
  return data;
}

/** Read a table straight out of D1. Needs `wrangler login` or a token. */
function wranglerQuery(sql) {
  let raw;
  try {
    raw = execFileSync(
      'npx',
      ['wrangler', 'd1', 'execute', DB_NAME, '--remote', '-y', '--json', '--command', sql],
      { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    const out = String(err.stdout || '') + String(err.stderr || '');
    if (/CLOUDFLARE_API_TOKEN|not authenticated|login/i.test(out)) {
      fail('--via-wrangler needs credentials for this account.',
        '  npx wrangler login',
        '',
        'Or drop the flag: the default path reads the published content from',
        `${SITE_URL}/api/export.json and needs none.`);
    }
    fail(`failed to read D1 ("${DB_NAME}"):`, out.trim().slice(0, 800));
  }
  const start = raw.indexOf('[');            // some versions print a banner first
  return JSON.parse(raw.slice(start))[0]?.results ?? [];
}

function fromWrangler() {
  const data = { version: 'wrangler', generated_at: new Date().toISOString() };
  data.settings = Object.fromEntries(
    wranglerQuery('SELECT key, value FROM settings').map((r) => [r.key, r.value]),
  );
  data.users = wranglerQuery('SELECT id, login, slug, display_name, bio, role, role_title, avatar_media_id, created_at FROM users');
  data.media = wranglerQuery('SELECT id, r2_key, filename, mime_type, width, height, filesize, alt, title, caption, sizes, uploaded_at FROM media');
  data.terms = wranglerQuery('SELECT id, taxonomy, slug, name, description, parent_id FROM terms');
  data.posts = wranglerQuery(`SELECT id, type, slug, title, excerpt, content_html, status, author_id,
      featured_media_id, primary_category_id, comments_open, published_at, updated_at,
      seo_title, seo_description, canonical_url, noindex FROM posts`);
  data.post_terms = wranglerQuery('SELECT post_id, term_id FROM post_terms');
  data.redirects = wranglerQuery('SELECT from_path, to_path, status FROM redirects');
  data.stale_paths = wranglerQuery('SELECT DISTINCT path FROM rebuild_queue WHERE done_at IS NULL').map((r) => r.path);
  return data;
}

function fail(...lines) {
  console.error('');
  for (const l of lines) if (l) console.error(l);
  console.error('');
  process.exit(1);
}

// ---------------------------------------------------------------- snapshot

/** Replay schema/*.sql, minus the FTS migration, into a fresh file. */
function createSchema(path) {
  if (existsSync(path)) rmSync(path);
  const db = new DatabaseSync(path);
  // Strip line comments *before* splitting on ';': the schema has a comment
  // reading "set by scripts/set-password.mjs; WP phpass hashes..." whose
  // semicolon would otherwise cut a CREATE TABLE in half.
  const statements = readdirSync('schema')
    .filter((f) => f.endsWith('.sql') && !f.includes('fts'))
    .sort()
    .map((f) => readFileSync(join('schema', f), 'utf8'))
    .join('\n')
    .replace(/--[^\n]*/g, '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s && !/^PRAGMA/i.test(s));
  for (const stmt of statements) {
    try { db.exec(stmt + ';'); } catch (err) {
      if (!/already exists|duplicate column/i.test(String(err.message))) throw err;
    }
  }
  return db;
}

// Columns the schema marks NOT NULL that the export does not carry, because
// they are private (users.login) or only feed the FTS index (content_text).
// Filled with something harmless and inert rather than left to fail the insert.
const FILL = {
  users: (r) => ({ login: r.slug, role: r.role || 'author', created_at: r.created_at || '1970-01-01T00:00:00Z' }),
  posts: () => ({ content_text: '' }),
  media: (r) => ({ sizes: r.sizes || '{}', uploaded_at: r.uploaded_at || '1970-01-01T00:00:00Z' }),
};

function insertAll(db, table, rows) {
  if (!rows || !rows.length) { console.error(`  ${table.padEnd(12)} 0`); return; }
  const merged = rows.map((r) => ({ ...r, ...(FILL[table] ? FILL[table](r) : {}) }));
  const cols = [...new Set(merged.flatMap((r) => Object.keys(r)))];
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
  );
  for (const row of merged) stmt.run(...cols.map((c) => row[c] ?? null));
  console.error(`  ${table.padEnd(12)} ${merged.length}`);
}

// ---------------------------------------------------------------- main

const data = viaWrangler ? fromWrangler() : await fromExport();

if (stalePathsOnly) {
  for (const p of data.stale_paths || []) console.log(p);
  process.exit(0);
}

const db = createSchema(outPath);
db.exec('PRAGMA foreign_keys = OFF;');

// The version goes into the snapshot so the generator can stamp it on
// build-info.json; the admin compares that against the live content version
// to say whether what readers see is current. The export's settings
// allow-list deliberately leaves it out, so it is added here.
insertAll(db, 'settings', [
  ...Object.entries(data.settings || {}).map(([key, value]) => ({ key, value })),
  { key: 'content_version', value: String(data.version ?? '') },
]);
insertAll(db, 'users', data.users);
insertAll(db, 'media', data.media);
insertAll(db, 'terms', data.terms);
insertAll(db, 'posts', data.posts);
insertAll(db, 'post_terms', data.post_terms);
insertAll(db, 'redirects', data.redirects);

db.exec('PRAGMA foreign_keys = ON;');
const check = db.prepare('PRAGMA foreign_key_check').all();
db.close();
if (check.length) {
  // Not fatal: the export omits a draft's media on purpose, so a dangling
  // reference from an unpublished row is expected. Say so rather than hide it.
  console.error(`  note: ${check.length} dangling reference(s) in the snapshot`);
}
console.error(`snapshot -> ${outPath} (content version ${data.version})`);
