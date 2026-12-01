// Static site generator.
//
//   node src/build/build.mjs --db <sqlite> --out dist [--only <path> ...]
//
// A full run writes every page. `--only` writes just the listed paths, which is
// what the incremental rebuild (step 5) drains from the rebuild_queue.

import { open } from './db.mjs';
import * as T from './templates.mjs';
import { mkdirSync, writeFileSync, cpSync, existsSync, rmSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt; };
const only = argv.reduce((acc, a, i) => (a === '--only' ? [...acc, argv[i + 1]] : acc), []);

const DB_PATH = arg('db', join(process.env.TMPDIR || '/tmp', 'saharanstyles-verify.db'));
const OUT = arg('out', 'dist');
const CLEAN = argv.includes('--clean');

if (!existsSync(DB_PATH)) {
  // The generator reads a snapshot; it does not know how to make one. Saying
  // so beats the bare "unable to open database file" that node:sqlite throws,
  // which is what a clean CI container used to get from `npm run build`.
  console.error(`
No content snapshot at ${DB_PATH}.

  npm run build            fetches the published content and builds (what CI runs)
  npm run seed:local       builds a snapshot from seeds/ instead

To point at one you already have:
  node src/build/build.mjs --db <file.sqlite> --out dist
`);
  process.exit(1);
}
const db = open(DB_PATH);
const S = db.settings;
const SITE_URL = (S.site_url || 'https://www.saharanstyles.com').replace(/\/$/, '');
const PER_PAGE = Number(S.posts_per_page || 10);

/** Read a [vars] string out of wrangler.toml. */
function fromWranglerToml(key) {
  try {
    const m = readFileSync('wrangler.toml', 'utf8')
      .match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm'));
    return (m && m[1]) || '';
  } catch { return ''; }
}

const site = {
  title: S.site_title || 'saharanstyles',
  description: S.site_description || '',
  url: SITE_URL,
  logo: '/media/2026/04/MainLogo.svg',
  brand: 'Saharan Styles',   // the footer wordmark, as the Elementor footer had it
  // Public site key (it ships in the HTML); the secret half is a wrangler
  // secret. wrangler.toml is the source of truth because Workers Builds does
  // not put [vars] in the build command's environment -- reading only the env
  // here would quietly ship a site with no widget on it. With no key anywhere
  // the widget is omitted and the Worker falls back to the honeypot and the
  // per-IP rate limit (src/worker/lib/turnstile.js).
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || fromWranglerToml('TURNSTILE_SITE_KEY'),
};
// `newsletter()` is rendered from pages that have no `site` in scope.
T.setTurnstileSiteKey(site.turnstileSiteKey);

if (CLEAN && existsSync(OUT)) rmSync(OUT, { recursive: true });

let written = 0, skipped = 0;
const wanted = only.length ? new Set(only.map((p) => (p.endsWith('/') || p.includes('.') ? p : p + '/'))) : null;

function write(path, html) {
  if (wanted && !wanted.has(path)) { skipped++; return; }
  const file = path.endsWith('/') ? join(OUT, path, 'index.html') : join(OUT, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, html);
  written++;
}

// ---------------------------------------------------------------- data
const posts = db.publishedPosts();
const pages = db.pages();
const categories = db.terms('category').filter((t) => t.count > 0);
const tags = db.terms('post_tag').filter((t) => t.count > 0);
const authors = db.authors();

// A post and a page sharing a slug would overwrite each other at the root.
const slugs = new Map();
for (const p of [...posts, ...pages]) {
  if (slugs.has(p.slug)) throw new Error(`slug collision at /${p.slug}/ between ${slugs.get(p.slug)} and ${p.type} ${p.id}`);
  slugs.set(p.slug, `${p.type} ${p.id}`);
}

const frontId = Number(S.front_page_id || 0);
const contentPages = pages.filter((p) => p.id !== frontId);

/**
 * The masthead menu.
 *
 * Editable from Settings as "Label = /path/" lines, because adding a section
 * used to mean editing this file. Blank falls back to the four sections the
 * design shows, skipping any that have no published posts.
 */
const navItems = parseNav(S.nav_items) || [
  { href: '/', label: 'All Stories' },
  ...['culture', 'fashion', 'history', 'travel']
    .map((s) => categories.find((c) => c.slug === s))
    .filter(Boolean)
    .map((c) => ({ href: T.termUrl(c), label: c.name })),
  { href: '/all/', label: 'More' },
];

function parseNav(raw) {
  const items = String(raw || '').split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf('=');
      if (at < 0) return null;
      const label = line.slice(0, at).trim();
      const href = line.slice(at + 1).trim();
      return label && href.startsWith('/') ? { href, label } : null;
    })
    .filter(Boolean);
  return items.length ? items : null;
}

const chrome = (current) => ({
  ticker: T.ticker(posts.slice(0, 6)),
  nav: T.masthead({ navItems, current }),
  footer: T.siteFooter({ site, categories, pages: contentPages }),
});

const page = (opts) => T.layout({ site, ...chrome(opts.canonicalPath), ...opts, canonical: SITE_URL + (opts.canonicalPath || '/') });

// ---------------------------------------------------------------- home
{
  // The hero is whatever the editor has put in the "TOP" category — that is
  // how the WordPress homepage picked it (a one-member category used as a pin).
  // Falls back to the newest post if nothing is pinned.
  const topTerm = categories.find((c) => c.slug === 'top') || db.terms('category').find((c) => c.slug === 'top');
  const pinned = topTerm ? db.postsInTerm(topTerm.id)[0] : null;
  const featured = pinned || posts[0];
  const recent = posts.filter((p) => p.id !== featured?.id).slice(0, 6);
  const sections = ['culture', 'fashion', 'history']
    .map((slug) => categories.find((c) => c.slug === slug))
    .filter(Boolean)
    // The source homepage alternates cream rows with two dark (#151515) bands.
    .map((term) => ({ term, posts: db.postsInTerm(term.id).slice(0, 3) }))
    .filter((s) => s.posts.length);

  // The dark band is an asymmetric mosaic: one tall card, two beside it, one wide.
  const used = new Set([featured?.id, ...recent.map((p) => p.id)]);
  const pool = posts.filter((p) => !used.has(p.id));
  const mosaic = pool.length >= 4
    ? { tall: pool[0], pair: pool.slice(1, 3), wide: pool[3] }
    : null;

  write('/', page({
    canonicalPath: '/',
    description: site.description,
    bodyClass: 'home',
    ogImage: featured?.image_key ? `${SITE_URL}/media/${featured.image_key}` : undefined,
    content: T.homePage({ featured, recent, sections, mosaic, people: authors.slice(0, 4) }),
  }));
}

// ---------------------------------------------------------------- posts
for (const post of posts) {
  const related = post.categories.length
    ? db.postsInTerm(post.categories[0].id).filter((p) => p.id !== post.id).slice(0, 3)
    : [];
  write(T.postUrl(post), page({
    canonicalPath: T.postUrl(post),
    title: post.seo_title || post.title,
    description: post.seo_description || post.excerpt || site.description,
    bodyClass: 'single',
    noindex: !!post.noindex,
    ogImage: post.image_key ? `${SITE_URL}/media/${post.image_key}` : undefined,
    content: T.postPage({ post, related, navItems, site }),
  }));
}

// ---------------------------------------------------------------- pages
for (const p of contentPages) {
  write(`/${p.slug}/`, page({
    canonicalPath: `/${p.slug}/`,
    title: p.seo_title || p.title,
    description: p.seo_description || p.excerpt || site.description,
    bodyClass: p.slug === 'contact' ? 'contact' : 'page',
    content: p.slug === 'contact' ? T.contactPage({ page: p, site }) : T.pagePage({ page: p }),
  }));
}

// ---------------------------------------------------------------- archives
function writeArchive({ base, heading, sub, list, showSort = true }) {
  const pageCount = Math.max(1, Math.ceil(list.length / PER_PAGE));
  for (let n = 1; n <= pageCount; n++) {
    const slice = list.slice((n - 1) * PER_PAGE, n * PER_PAGE);
    const path = n === 1 ? base : `${base}page/${n}/`;
    write(path, page({
      canonicalPath: path,
      title: n === 1 ? heading : `${heading} — page ${n}`,
      description: sub || `${heading} stories from ${site.title}.`,
      bodyClass: 'archive',
      noindex: n > 1,
      content: T.archivePage({
        heading, sub: n === 1 ? sub : `Page ${n} of ${pageCount}`,
        posts: slice, showSort, base,
        pagination: T.paginate({ base, page: n, pages: pageCount }),
      }),
    }));
  }
}

for (const c of categories) writeArchive({ base: T.termUrl(c), heading: c.name, sub: c.description || '', list: db.postsInTerm(c.id) });
for (const t of tags)       writeArchive({ base: T.termUrl(t), heading: `#${t.name}`, sub: '', list: db.postsInTerm(t.id) });
for (const a of authors)    writeArchive({ base: T.authorUrl(a), heading: a.display_name, sub: a.bio || '', list: db.postsByAuthor(a.id) });

// "All" is a page in WordPress but behaves as the full archive.
writeArchive({ base: '/all/', heading: 'All Stories', sub: site.description, list: posts });

// ---------------------------------------------------------------- search + 404
write('/subscribe/', page({ canonicalPath: '/subscribe/', title: 'Subscribe', description: `Subscribe to ${site.title}.`, bodyClass: 'subscribe', content: T.subscribePage({ site }) }));
write('/search/', page({ canonicalPath: '/search/', title: 'Search', bodyClass: 'search', noindex: true, content: T.searchPage() }));
write('/404.html', page({ canonicalPath: '/404.html', title: 'Page not found', bodyClass: 'error404', noindex: true, content: T.notFoundPage() }));

// ---------------------------------------------------------------- feed
{
  const items = posts.slice(0, 25).map((p) => `
  <item>
    <title>${T.esc(p.title)}</title>
    <link>${SITE_URL}${T.postUrl(p)}</link>
    <guid isPermaLink="true">${SITE_URL}${T.postUrl(p)}</guid>
    <pubDate>${new Date(T.isoDate(p.published_at)).toUTCString()}</pubDate>
    ${p.author_name ? `<dc:creator><![CDATA[${p.author_name}]]></dc:creator>` : ''}
    ${p.categories.map((c) => `<category><![CDATA[${c.name}]]></category>`).join('')}
    <description><![CDATA[${p.excerpt || ''}]]></description>
  </item>`).join('');
  write('/feed/index.xml', `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${T.esc(site.title)}</title>
  <link>${SITE_URL}/</link>
  <description>${T.esc(site.description)}</description>
  <language>en</language>
  <atom:link href="${SITE_URL}/feed/" rel="self" type="application/rss+xml"/>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>${items}
</channel>
</rss>`);
}

// ---------------------------------------------------------------- sitemap
{
  const urls = [
    { loc: '/', pri: '1.0' },
    ...posts.map((p) => ({ loc: T.postUrl(p), last: p.updated_at || p.published_at, pri: '0.8' })),
    ...contentPages.map((p) => ({ loc: `/${p.slug}/`, last: p.updated_at, pri: '0.5' })),
    ...categories.map((c) => ({ loc: T.termUrl(c), pri: '0.6' })),
    ...tags.map((t) => ({ loc: T.termUrl(t), pri: '0.3' })),
    ...authors.map((a) => ({ loc: T.authorUrl(a), pri: '0.3' })),
    { loc: '/all/', pri: '0.6' },
  ];
  write('/sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${SITE_URL}${u.loc}</loc>${u.last ? `<lastmod>${String(u.last).slice(0, 10)}</lastmod>` : ''}<priority>${u.pri}</priority></url>`).join('\n')}
</urlset>`);
  // What the admin reads to tell the owner whether readers are seeing the
  // current content. Without it, a deploy hook firing into a disconnected
  // Workers Builds project looks exactly like one that works: the admin says
  // "rebuilding", and nothing ever changes.
  writeFileSync(join(OUT, 'build-info.json'), JSON.stringify({
    builtAt: new Date().toISOString(),
    contentVersion: S.content_version ?? null,
    pages: written,
  }, null, 2) + '\n');
  written++;

  // /api/ is disallowed because the content export lives there: it serves only
  // what is already on the site, but a crawler indexing a 700 KB JSON copy of
  // every article would be duplicate content and wasted D1 reads.
  write('/robots.txt', `User-agent: *\nAllow: /\nDisallow: /login-access/\nDisallow: /search/\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
}

// ---------------------------------------------------------------- static assets
if (!only.length) {
  cpSync('src/site', OUT, { recursive: true });
  cpSync('src/admin', join(OUT, 'login-access'), { recursive: true });
  written += 5;
}

db.close();
console.log(`built ${written} file(s) -> ${OUT}${skipped ? `  (${skipped} skipped by --only)` : ''}`);
console.log(`  ${posts.length} posts, ${contentPages.length} pages, ${categories.length} categories, ${tags.length} tags, ${authors.length} authors`);
