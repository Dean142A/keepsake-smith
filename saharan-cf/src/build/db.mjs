// Read the content for a build out of SQLite.
//
// Locally this is the file scripts/seed-local.sh produces. In CI it is whatever
// `wrangler d1 export --remote` wrote, so the build never needs network access
// or a D1 binding — it just needs a .sqlite file.

import { DatabaseSync } from 'node:sqlite';

export function open(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);

  const settings = Object.fromEntries(all('SELECT key, value FROM settings').map((r) => [r.key, r.value]));

  const POST_FIELDS = `
    p.id, p.type, p.slug, p.title, p.excerpt, p.content_html, p.status,
    p.author_id, p.featured_media_id, p.primary_category_id,
    p.published_at, p.updated_at, p.seo_title, p.seo_description,
    p.canonical_url, p.noindex,
    u.display_name AS author_name, u.slug AS author_slug,
    u.role_title AS author_role, au.r2_key AS author_image_key,
    m.r2_key AS image_key, m.alt AS image_alt, m.width AS image_w, m.height AS image_h, m.sizes AS image_sizes`;

  const POST_JOIN = `
    FROM posts p
    LEFT JOIN users u ON u.id = p.author_id
    LEFT JOIN media m ON m.id = p.featured_media_id
    LEFT JOIN media au ON au.id = u.avatar_media_id`;

  const hydrate = (r) => {
    if (!r) return r;
    r.sizes = r.image_sizes ? JSON.parse(r.image_sizes) : {};
    delete r.image_sizes;
    r.terms = termsOf(r.id);
    r.categories = r.terms.filter((t) => t.taxonomy === 'category');
    r.tags = r.terms.filter((t) => t.taxonomy === 'post_tag');
    r.readingMinutes = readingTime(r.content_html);
    return r;
  };

  const termsStmt = db.prepare(`
    SELECT t.id, t.taxonomy, t.slug, t.name
    FROM post_terms pt JOIN terms t ON t.id = pt.term_id
    WHERE pt.post_id = ? ORDER BY t.taxonomy, t.name`);
  const termsOf = (postId) => termsStmt.all(postId);

  return {
    settings,

    publishedPosts: () =>
      all(`SELECT ${POST_FIELDS} ${POST_JOIN}
           WHERE p.type='post' AND p.status='publish'
           ORDER BY p.published_at DESC`).map(hydrate),

    pages: () =>
      all(`SELECT ${POST_FIELDS} ${POST_JOIN}
           WHERE p.type='page' AND p.status='publish'
           ORDER BY p.id`).map(hydrate),

    postBySlug: (slug) =>
      hydrate(one(`SELECT ${POST_FIELDS} ${POST_JOIN}
                   WHERE p.type='post' AND p.slug=? AND p.status='publish'`, slug)),

    terms: (taxonomy) =>
      all(`SELECT t.id, t.taxonomy, t.slug, t.name, t.description,
                  (SELECT count(*) FROM post_terms pt JOIN posts p ON p.id=pt.post_id
                    WHERE pt.term_id=t.id AND p.status='publish' AND p.type='post') AS count
           FROM terms t WHERE t.taxonomy=? ORDER BY t.name`, taxonomy),

    postsInTerm: (termId) =>
      all(`SELECT ${POST_FIELDS} ${POST_JOIN}
           JOIN post_terms pt ON pt.post_id = p.id
           WHERE pt.term_id=? AND p.type='post' AND p.status='publish'
           ORDER BY p.published_at DESC`, termId).map(hydrate),

    authors: () =>
      all(`SELECT u.id, u.slug, u.display_name, u.bio, u.role_title,
                  (SELECT r2_key FROM media WHERE id = u.avatar_media_id) AS image_key,
                  (SELECT count(*) FROM posts p WHERE p.author_id=u.id AND p.status='publish' AND p.type='post') AS count
           FROM users u
           WHERE (SELECT count(*) FROM posts p WHERE p.author_id=u.id AND p.status='publish' AND p.type='post') > 0
           ORDER BY u.display_name`),

    postsByAuthor: (authorId) =>
      all(`SELECT ${POST_FIELDS} ${POST_JOIN}
           WHERE p.author_id=? AND p.type='post' AND p.status='publish'
           ORDER BY p.published_at DESC`, authorId).map(hydrate),

    redirects: () => all('SELECT from_path, to_path, status FROM redirects'),

    close: () => db.close(),
  };
}

/** Roughly WordPress-ish reading time; the source theme showed "N MINS". */
export function readingTime(html) {
  const words = String(html || '').replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}
