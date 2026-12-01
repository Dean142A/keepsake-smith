// Turn the WordPress JSON export into D1 seed SQL.
//
// Usage: node scripts/convert.mjs <export-dir> <uploads-dir> <remote-media-dir> <out-dir>

import { readExport, phpUnserialize, imageSize, sq } from './lib/wp.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [exportDir, uploadsDir, remoteDir, outDir] = process.argv.slice(2);
if (!outDir) { console.error('usage: convert.mjs <export-dir> <uploads-dir> <remote-media-dir> <out-dir>'); process.exit(1); }
mkdirSync(outDir, { recursive: true });

const SITE = 'https://www.saharanstyles.com';
const OLD_HOSTS = ['http://saharan.local', 'https://saharan.local', 'http://www.saharanstyles.com', 'https://www.saharanstyles.com', 'http://saharanstyles.com', 'https://saharanstyles.com'];
const MEDIA_PREFIX = '/media';   // Worker route that streams from R2

const ex = (n) => readExport(join(exportDir, `${n}.json`));
const posts = ex('posts'), terms = ex('terms'), postTerms = ex('post_terms');
const postMeta = ex('post_meta'), users = ex('users'), userMeta = ex('user_meta');
const comments = ex('comments'), options = ex('options');

const opt = Object.fromEntries(options.map((o) => [o.k, o.v]));
const warn = [];

// ---------------------------------------------------------------- meta index
const metaOf = new Map();
for (const m of postMeta) {
  if (!metaOf.has(m.post_id)) metaOf.set(m.post_id, {});
  metaOf.get(m.post_id)[m.k] = m.v;
}
const umetaOf = new Map();
for (const m of userMeta) {
  if (!umetaOf.has(m.user_id)) umetaOf.set(m.user_id, {});
  umetaOf.get(m.user_id)[m.k] = m.v;
}

// ---------------------------------------------------------------- media
// Every attachment in the library, plus the thumbnail variants WordPress
// generated (post bodies reference the sized files, not just the originals).
const attachments = posts.filter((p) => p.type === 'attachment');
const media = [];
const keyByOldPath = new Map();   // uploads-relative path -> r2 key (identity, but validated)
const mediaIdByKey = new Map();

for (const a of attachments) {
  const meta = metaOf.get(a.id) || {};
  const file = meta._wp_attached_file;
  if (!file) { warn.push(`attachment ${a.id} has no _wp_attached_file; skipped`); continue; }
  const abs = join(uploadsDir, file);
  let width = null, height = null, filesize = null, sizes = {};
  if (existsSync(abs)) {
    filesize = statSync(abs).size;
    const probed = imageSize(readFileSync(abs, { encoding: null }));
    width = probed.width; height = probed.height;
  } else {
    warn.push(`attachment ${a.id}: file missing on disk: ${file}`);
  }
  if (meta._wp_attachment_metadata) {
    try {
      const m = phpUnserialize(meta._wp_attachment_metadata);
      width = m.width || width; height = m.height || height;
      const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
      for (const [name, s] of Object.entries(m.sizes || {})) {
        if (!s?.file) continue;
        sizes[name] = { key: dir + s.file, w: s.width ?? null, h: s.height ?? null };
        keyByOldPath.set(dir + s.file, dir + s.file);
      }
    } catch (err) { warn.push(`attachment ${a.id}: unreadable _wp_attachment_metadata (${err.message})`); }
  }
  keyByOldPath.set(file, file);
  mediaIdByKey.set(file, a.id);
  media.push({
    id: a.id, r2_key: file, filename: file.split('/').pop(),
    mime_type: a.mime || 'application/octet-stream',
    width, height, filesize,
    alt: meta._wp_attachment_image_alt || null,
    title: a.title || null, caption: a.excerpt || null,
    sizes: JSON.stringify(sizes),
    uploaded_at: a.date, uploaded_by: a.author,
  });
}

// Rescued Google-hosted images become media rows too, so the admin Media
// screen shows them and the editor can reuse them.
const remoteManifest = existsSync(join(remoteDir, 'manifest.json'))
  ? JSON.parse(readFileSync(join(remoteDir, 'manifest.json'), 'utf8')) : {};
let nextId = Math.max(0, ...posts.map((p) => p.id), ...comments.map((c) => c.id)) + 1000;
const keyByRemoteUrl = new Map();
const rescuedByFile = new Map();
for (const [url, rec] of Object.entries(remoteManifest)) {
  if (!rec.file) continue;
  if (rescuedByFile.has(rec.file)) { keyByRemoteUrl.set(url, rescuedByFile.get(rec.file)); continue; }
  const key = `rescued/${rec.file}`;
  const id = nextId++;
  media.push({
    id, r2_key: key, filename: rec.file, mime_type: rec.mime,
    width: rec.width ?? null, height: rec.height ?? null, filesize: rec.bytes ?? null,
    alt: null, title: null, caption: null, sizes: '{}',
    uploaded_at: '2026-11-30 00:00:00', uploaded_by: 1,
  });
  keyByRemoteUrl.set(url, key);
  rescuedByFile.set(rec.file, key);
  mediaIdByKey.set(key, id);
}

// ---------------------------------------------------------------- terms
//
// Term names are rendered as text and escaped on the way out, so an entity
// left in the stored value is printed literally: WordPress had the tag
// "A&amp;W", which the archive heading then showed as `A&amp;W`. WordPress
// stores some names pre-escaped, so they are decoded once on the way in.
const decodeEntities = (s) =>
  String(s ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    // &amp; last, so "&amp;lt;" does not become "<".
    .replace(/&amp;/g, '&');

const termById = new Map();           // term_taxonomy_id -> row
const termRows = [];
for (const t of terms) {
  termById.set(t.id, t);
  termRows.push({
    id: t.term_id, taxonomy: t.taxonomy, slug: t.slug, name: decodeEntities(t.name),
    description: t.description ? decodeEntities(t.description) : null,
    parent_id: t.parent ? t.parent : null,
  });
}
const termIdSet = new Set(termRows.map((r) => r.id));
const ptRows = [];
const ptSeen = new Set();
for (const r of postTerms) {
  const t = termById.get(r.term_taxonomy_id);
  if (!t) continue;
  const key = `${r.post_id}:${t.term_id}`;
  if (ptSeen.has(key)) continue;
  ptSeen.add(key);
  ptRows.push({ post_id: r.post_id, term_id: t.term_id });
}

// ---------------------------------------------------------------- content
const stripBlocks = (html) => html
  // Gutenberg delimiters are HTML comments; drop them and keep the markup.
  .replace(/<!--\s*\/?wp:[^>]*?-->/g, '')
  .replace(/<!--\s*\/?wp:[\s\S]*?-->/g, '');

function rewriteUrls(html, ctx) {
  let out = html;

  // 1. Local uploads -> /media/<path>
  for (const host of OLD_HOSTS) {
    const re = new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/wp-content/uploads/', 'g');
    out = out.replace(re, `${MEDIA_PREFIX}/`);
  }
  out = out.replace(/\/wp-content\/uploads\//g, `${MEDIA_PREFIX}/`);

  // 2. Rescued remote images -> /media/rescued/<file>
  for (const [url, key] of keyByRemoteUrl) {
    if (!out.includes(url.slice(0, 60))) continue;
    // Match the URL with &, &amp; and & separator spellings.
    const variants = new Set([url, url.replace(/&/g, '&amp;')]);
    for (const v of variants) {
      out = out.split(v).join(`${MEDIA_PREFIX}/${key}`);
    }
  }

  // 3. Internal links on the old/new host -> root-relative
  for (const host of OLD_HOSTS) {
    out = out.split(host + '/').join('/');
    out = out.split(host).join('/');
  }

  // 4. The dev hostname also leaked into prose on the legal pages
  //    ('when you visit saharan.local (the "Site")'), where it is the site's
  //    name rather than a link. Name the real site instead.
  out = out.replace(/\bsaharan\.local\b/g, 'www.saharanstyles.com');

  // 5. Anything still pointing at the Google CDN failed to download.
  const leftover = out.match(/https?:\/\/lh\d[^"'\s<>\\)]*/g);
  if (leftover) ctx.leftover = (ctx.leftover || 0) + leftover.length;
  return out;
}

function toText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

const ctx = {};
const contentPosts = posts.filter((p) => p.type === 'post' || p.type === 'page');
const out = [];
const seenSlug = new Set();

for (const p of contentPosts) {
  const meta = metaOf.get(p.id) || {};
  let html = rewriteUrls(stripBlocks(p.content || ''), ctx).trim();
  let slug = p.slug || '';
  if (!slug) { slug = `post-${p.id}`; warn.push(`post ${p.id} ("${(p.title || '').slice(0, 40)}") had no slug; using ${slug}`); }
  const dedupeKey = `${p.type}:${slug}`;
  if (seenSlug.has(dedupeKey)) { slug = `${slug}-${p.id}`; warn.push(`duplicate slug ${dedupeKey}; renamed to ${slug}`); }
  seenSlug.add(`${p.type}:${slug}`);

  let primaryCat = meta.rank_math_primary_category ? Number(meta.rank_math_primary_category) : null;
  if (primaryCat && !termIdSet.has(primaryCat)) {
    // Stale Rank Math value pointing at a term that no longer exists.
    warn.push(`post ${p.id} (${slug}): primary category ${primaryCat} no longer exists; cleared`);
    primaryCat = null;
  }
  out.push({
    id: p.id, type: p.type, slug, title: p.title || '(untitled)',
    excerpt: p.excerpt || null,
    content_html: html, content_text: toText(html),
    status: p.status === 'inherit' ? 'draft' : p.status,
    author_id: p.author,
    featured_media_id: meta._thumbnail_id ? Number(meta._thumbnail_id) : null,
    primary_category_id: primaryCat,
    comments_open: p.comment_status === 'open' ? 1 : 0,
    published_at: p.date, updated_at: p.modified,
    seo_title: meta.rank_math_title || null,
    seo_description: meta.rank_math_description || null,
    canonical_url: meta.rank_math_canonical_url || null,
    focus_keyword: meta.rank_math_focus_keyword || null,
    noindex: /noindex/.test(meta.rank_math_robots || '') ? 1 : 0,
  });
}

// ---------------------------------------------------------------- users
const CAP_TO_ROLE = { administrator: 'admin', editor: 'editor', author: 'author', contributor: 'author', subscriber: 'subscriber' };
const userRows = users.map((u) => {
  const um = umetaOf.get(u.id) || {};
  let role = 'author';
  const caps = um.wp_capabilities || '';
  for (const [cap, mapped] of Object.entries(CAP_TO_ROLE)) if (caps.includes(`"${cap}"`)) { role = mapped; break; }
  return {
    id: u.id, login: u.login, slug: u.slug || `user-${u.id}`,
    display_name: u.display_name || u.login, email: u.email || null,
    bio: um.description || null, role, created_at: u.registered,
  };
});

// ---------------------------------------------------------------- comments
const postIds = new Set(out.map((p) => p.id));
const STATUS = { '1': 'approved', '0': 'pending', spam: 'spam', trash: 'trash', 'post-trashed': 'trash' };
const commentRows = [];
const rejected = [];

// The source site has no genuine human comments. All 835 rows are either
// WordPress pingbacks/trackbacks (15, of which the 6 "approved" ones are the
// site linking to itself) or unapproved spam (818 comment rows, mostly Binance
// referral spam and shorturl.fm link drops). Verified: zero comments exist that
// are not a pingback and contain no URL.
//
// So nothing is imported. Every source row is written to
// seeds/_rejected-comments.json instead, so the decision is reviewable and the
// client can pull any row back in. The source database is untouched either way.
for (const c of comments) {
  const status = STATUS[c.approved] ?? 'pending';
  const type = c.ctype || 'comment';
  let reason = null;
  if (type === 'pingback' || type === 'trackback') reason = `${type} (not a reader comment)`;
  else if (status !== 'approved') reason = 'never approved; spam';
  else if (!postIds.has(c.post_id)) reason = `references missing post ${c.post_id}`;

  if (reason) {
    rejected.push({ id: c.id, post_id: c.post_id, type, status, author: c.author, email: c.email, url: c.url, date: c.date, reason, content: c.content });
    continue;
  }
  commentRows.push({
    id: c.id, post_id: c.post_id, parent_id: c.parent || null,
    author_name: c.author || 'Anonymous', author_email: c.email || null,
    author_url: c.url || null, content: c.content || '',
    status, created_at: c.date, ip: c.ip || null, user_agent: c.agent || null,
  });
}
const rejectedByReason = rejected.reduce((a, r) => { const k = r.reason.replace(/ \(.*/, '').replace(/post \d+/, 'post'); a[k] = (a[k] || 0) + 1; return a; }, {});

// ---------------------------------------------------------------- settings
const frontId = Number(opt.page_on_front || 0) || null;
const settingRows = [
  ['site_title', opt.blogname || 'saharanstyles'],
  ['site_description', opt.blogdescription || ''],
  ['site_url', SITE],
  ['posts_per_page', opt.posts_per_page || '10'],
  ['front_page_id', frontId ? String(frontId) : ''],
  ['date_format', opt.date_format || 'F j, Y'],
  ['timezone', opt.timezone_string || 'Africa/Lagos'],
  ['admin_email', opt.admin_email || ''],
  ['comments_default_status', 'pending'],
  // SEO fallbacks: Rank Math was inactive on the source site, so there are no
  // per-post titles to inherit and these templates generate them instead.
  ['seo_title_template', '%title% | %sitename%'],
  ['seo_archive_title_template', '%term% | %sitename%'],
  ['media_prefix', MEDIA_PREFIX],
];

// ---------------------------------------------------------------- redirects
// The old permalink structure was /%postname%/, which the new site keeps, so
// individual posts need no redirect. What does need one is everything
// WordPress served at its own paths.
const redirectRows = [];
const addRedirect = (from, to, status = 301) => { if (from !== to) redirectRows.push({ from_path: from, to_path: to, status }); };

// Only published content is built, so only published content gets a redirect.
// The front page lives at / rather than at its own slug.
const frontPageId = Number(opt.page_on_front || 0);
const live = out.filter((p) => p.status === 'publish');
const pathOf = (p) => (p.id === frontPageId ? '/' : `/${p.slug}/`);
for (const p of live) addRedirect(`/?p=${p.id}`, pathOf(p));                // unpretty permalinks
for (const p of live) addRedirect(`/${p.slug}/feed/`, '/feed/');            // per-post comment feeds
for (const t of termRows) {
  const base = t.taxonomy === 'category' ? `/category/${t.slug}/` : `/tag/${t.slug}/`;
  addRedirect(`${base}feed/`, '/feed/');
}
addRedirect('/wp-sitemap.xml', '/sitemap.xml');
addRedirect('/sitemap_index.xml', '/sitemap.xml');     // linked from the old footer
addRedirect('/wp-sitemap-posts-post-1.xml', '/sitemap.xml');
addRedirect('/feed/rss/', '/feed/');
addRedirect('/feed/atom/', '/feed/');
addRedirect('/comments/feed/', '/feed/');
// Deliberately NO redirect from /wp-admin or /wp-login.php: the admin lives
// at a non-obvious path, and redirecting would publish it to every bot that
// probes the old WordPress URLs. They fall through to the 404 page.
addRedirect('/home/', '/');                            // the front page's own slug
// Author archives were served under the login name as well as the nicename.
for (const u of userRows) {
  const login = u.login.replace(/\s+/g, '%20');
  addRedirect(`/author/${login}/`, `/author/${u.slug}/`);
}

// ---------------------------------------------------------------- emit
function insertMany(table, cols, rows) {
  // A file with no statement at all is rejected by `wrangler d1 execute`,
  // so an empty table still gets a valid no-op.
  if (!rows.length) return `-- ${table}: no rows\nSELECT 1;\n`;
  const lines = [`-- ${table}: ${rows.length} rows`];
  const header = `INSERT INTO ${table} (${cols.join(', ')}) VALUES`;

  // Chunk by byte size rather than row count: a single post body runs to tens
  // of kilobytes and D1 rejects an over-long statement with SQLITE_TOOBIG.
  const MAX_BYTES = 60000;
  let batch = [];
  let bytes = 0;
  const flush = () => {
    if (!batch.length) return;
    lines.push(header, batch.join(',\n') + ';');
    batch = [];
    bytes = 0;
  };

  for (const r of rows) {
    const tuple = '  (' + cols.map((c) => sq(r[c])).join(', ') + ')';
    if (batch.length && bytes + tuple.length > MAX_BYTES) flush();
    batch.push(tuple);
    bytes += tuple.length + 2;
  }
  flush();

  return lines.join('\n') + '\n';
}

const files = {
  '0010_settings.sql': insertMany('settings', ['key', 'value'], settingRows.map(([key, value]) => ({ key, value }))),
  '0020_users.sql': insertMany('users', ['id', 'login', 'slug', 'display_name', 'email', 'bio', 'role', 'created_at'], userRows),
  '0030_media.sql': insertMany('media', ['id', 'r2_key', 'filename', 'mime_type', 'width', 'height', 'filesize', 'alt', 'title', 'caption', 'sizes', 'uploaded_at', 'uploaded_by'], media),
  '0040_terms.sql': insertMany('terms', ['id', 'taxonomy', 'slug', 'name', 'description', 'parent_id'], termRows),
  '0050_posts.sql': insertMany('posts', ['id', 'type', 'slug', 'title', 'excerpt', 'content_html', 'content_text', 'status', 'author_id', 'featured_media_id', 'primary_category_id', 'comments_open', 'published_at', 'updated_at', 'seo_title', 'seo_description', 'canonical_url', 'focus_keyword', 'noindex'], out),
  '0060_post_terms.sql': insertMany('post_terms', ['post_id', 'term_id'], ptRows),
  '0080_redirects.sql': insertMany('redirects', ['from_path', 'to_path', 'status'],
    [...new Map(redirectRows.map((r) => [r.from_path, r])).values()]),
  '0070_comments.sql': insertMany('comments', ['id', 'post_id', 'parent_id', 'author_name', 'author_email', 'author_url', 'content', 'status', 'created_at', 'ip', 'user_agent'], commentRows),
};
for (const [name, body] of Object.entries(files)) writeFileSync(join(outDir, name), body);

writeFileSync(join(outDir, '_rejected-comments.json'), JSON.stringify(rejected, null, 2));

// Media manifest for the R2 upload step.
writeFileSync(join(outDir, 'media-manifest.json'), JSON.stringify({
  uploads: [...new Set(media.filter((m) => !m.r2_key.startsWith('rescued/')).flatMap((m) => [m.r2_key, ...Object.values(JSON.parse(m.sizes)).map((s) => s.key)]))].sort(),
  rescued: media.filter((m) => m.r2_key.startsWith('rescued/')).map((m) => m.r2_key).sort(),
}, null, 2));

// ---------------------------------------------------------------- report
const fmt = (n) => String(n).padStart(5);
console.log('seed rows');
console.log(`  settings    ${fmt(settingRows.length)}`);
console.log(`  users       ${fmt(userRows.length)}`);
console.log(`  media       ${fmt(media.length)}  (${media.filter((m) => m.r2_key.startsWith('rescued/')).length} rescued from Google)`);
console.log(`  terms       ${fmt(termRows.length)}`);
console.log(`  posts       ${fmt(out.length)}  (${out.filter((p) => p.type === 'post').length} posts, ${out.filter((p) => p.type === 'page').length} pages)`);
console.log(`  post_terms  ${fmt(ptRows.length)}`);
console.log(`  redirects   ${fmt(new Set(redirectRows.map((r) => r.from_path)).size)}`);
console.log(`  comments    ${fmt(commentRows.length)}  (${rejected.length} not imported: ${JSON.stringify(rejectedByReason)})`);
const mf = JSON.parse(readFileSync(join(outDir, 'media-manifest.json'), 'utf8'));
console.log(`\nR2 objects to upload: ${mf.uploads.length} from uploads/ + ${mf.rescued.length} rescued`);
if (ctx.leftover) console.log(`\nWARNING: ${ctx.leftover} Google CDN URLs could not be rewritten (download failed?)`);
if (warn.length) { console.log(`\n${warn.length} warnings:`); warn.slice(0, 25).forEach((w) => console.log('  - ' + w)); if (warn.length > 25) console.log(`  ... and ${warn.length - 25} more`); }
