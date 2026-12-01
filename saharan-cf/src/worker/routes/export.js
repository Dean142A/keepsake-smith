// GET /api/export.json — the content the build needs, as JSON.
//
// Why this exists at all: the build runs in Workers Builds, which authenticates
// the *deploy* step but hands the build command no credentials. A build that
// read D1 with `wrangler d1 execute --remote` would therefore need its own
// CLOUDFLARE_API_TOKEN pasted into the dashboard. Reading the content back out
// of the running Worker instead means the build needs no credentials of any
// kind, locally or in CI, and there is no long-lived account token to leak.
//
// What it is safe to serve without auth: exactly what the static site already
// serves. Published posts and pages, their media, terms and bylines. Nothing
// else -- no drafts, no comments, no addresses, no password hashes, no
// settings that are not already rendered into every page. The filters below
// are the security boundary, so they are explicit allow-lists rather than
// "everything except".
//
// D1 reads are metered, so an open endpoint that scanned the posts table on
// every hit would be a cheap way to burn the Free plan's daily row budget.
// Instead each response is stored in the Cloudflare cache under a key that
// includes `content_version` (bumped by every admin write): a hit costs one
// row read, and only a genuine content change can force a full scan.

import { securityHeaders } from '../lib/respond.js';

// Settings rendered into the public pages anyway. `admin_email` is deliberately
// absent: it is the owner's personal address and appears nowhere on the site.
const PUBLIC_SETTINGS = new Set([
  'site_title', 'site_description', 'site_url', 'posts_per_page', 'front_page_id',
  'date_format', 'timezone', 'seo_title_template', 'seo_archive_title_template',
  'media_prefix', 'comments_default_status',
  // The masthead menu. Public by definition -- it is on every page.
  'nav_items',
]);

export async function contentVersion(env) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'content_version'").first();
  return String(row?.value || '0');
}

/** Record that the content changed, so the next export is rebuilt. */
export async function bumpContentVersion(env) {
  await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES ('content_version', ?)
     ON CONFLICT(key) DO UPDATE SET value = ?`,
  ).bind(Date.now().toString(36), Date.now().toString(36)).run();
}

export async function handleExport(request, env, ctx) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 });
  }

  const version = await contentVersion(env);
  // A cache key of our own making, not the request URL: a visitor cannot vary
  // it, so no query string can be used to force a miss.
  const key = new Request(`https://export.saharanstyles.invalid/v/${version}.json`);
  const cache = caches.default;

  const hit = await cache.match(key);
  if (hit) {
    const res = new Response(hit.body, hit);
    res.headers.set('x-export-cache', 'hit');
    return res;
  }

  const payload = await collect(env, version);
  const body = JSON.stringify(payload);
  const res = new Response(body, {
    headers: securityHeaders({
      'content-type': 'application/json; charset=utf-8',
      // Two jobs. The key already changes on every admin write, so freshness
      // there does not depend on this. What s-maxage buys is a ceiling on how
      // often anyone can make the Worker scan the posts table: at 5 minutes
      // that is 288 scans a day however hard the endpoint is hit, which is
      // nothing against D1's daily budget. It doubles as the staleness window
      // for a change made outside the admin -- a `wrangler d1 execute` by hand
      // does not bump the version, and waiting five minutes is a better answer
      // than remembering to bump it.
      'cache-control': 'public, max-age=60, s-maxage=300',
      'x-robots-tag': 'noindex, nofollow',
      'x-export-cache': 'miss',
      'x-content-version': version,
    }),
  });
  if (ctx) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function collect(env, version) {
  const q = (sql) => env.DB.prepare(sql).all().then((r) => r.results || []);

  // One pass, all read-only. Published posts and pages define everything else:
  // a draft's featured image is not exported, because the draft is not either.
  const PUBLISHED = `status = 'publish' AND type IN ('post','page')`;
  const PUBLISHED_P = `p.status = 'publish' AND p.type IN ('post','page')`;

  const [settingRows, posts, postTerms, terms, users, media, redirects, queue] = await Promise.all([
    q('SELECT key, value FROM settings'),
    q(`SELECT id, type, slug, title, excerpt, content_html, status, author_id,
              featured_media_id, primary_category_id, comments_open,
              published_at, updated_at, seo_title, seo_description,
              canonical_url, noindex
         FROM posts WHERE ${PUBLISHED}`),
    q(`SELECT pt.post_id, pt.term_id FROM post_terms pt
         JOIN posts p ON p.id = pt.post_id WHERE ${PUBLISHED_P}`),
    q('SELECT id, taxonomy, slug, name, description, parent_id FROM terms'),
    // No email, no login, no password_hash. Only the byline fields.
    q(`SELECT id, slug, display_name, bio, role_title, avatar_media_id
         FROM users
        WHERE id IN (SELECT author_id FROM posts WHERE ${PUBLISHED})`),
    // Only images the published content actually points at.
    q(`SELECT id, r2_key, filename, mime_type, width, height, filesize,
              alt, title, caption, sizes, uploaded_at
         FROM media
        WHERE id IN (SELECT featured_media_id FROM posts WHERE ${PUBLISHED})
           OR id IN (SELECT avatar_media_id FROM users
                      WHERE id IN (SELECT author_id FROM posts WHERE ${PUBLISHED}))`),
    q('SELECT from_path, to_path, status FROM redirects'),
    q('SELECT DISTINCT path FROM rebuild_queue WHERE done_at IS NULL'),
  ]);

  const settings = {};
  for (const row of settingRows) {
    if (PUBLIC_SETTINGS.has(row.key)) settings[row.key] = row.value;
  }

  return {
    version,
    generated_at: new Date().toISOString(),
    settings,
    users,
    media,
    terms,
    posts,
    post_terms: postTerms,
    redirects,
    // Informational: the admin shows it, and a build may log it. Builds are
    // full rebuilds, so nothing depends on draining this list.
    stale_paths: queue.map((r) => r.path),
  };
}
