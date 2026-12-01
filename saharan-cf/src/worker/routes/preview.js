// Draft preview.
//
// A static site has no page for an unpublished post -- the build only writes
// what is published -- so "View" on a draft used to land on a 404. This
// renders one on demand from D1 using src/build/templates.mjs, the very same
// templates the build uses, so what an editor checks is what readers will
// get rather than an approximation of it.
//
// The templates import nothing, which is what makes this possible: the same
// module runs under Node in the build and inside the Worker here.
//
// Signed-in only, and noindex, because this serves unpublished work.

import * as T from '../../build/templates.mjs';
import { currentUser } from '../lib/auth.js';

const POST_FIELDS = `
  p.id, p.type, p.slug, p.title, p.excerpt, p.content_html, p.status,
  p.author_id, p.featured_media_id, p.published_at, p.updated_at,
  p.seo_title, p.seo_description, p.canonical_url, p.noindex,
  u.display_name AS author_name, u.slug AS author_slug, u.role_title AS author_role,
  au.r2_key AS author_image_key,
  m.r2_key AS image_key, m.alt AS image_alt, m.width AS image_w, m.height AS image_h, m.sizes AS image_sizes`;

const readingTime = (html) => {
  const words = String(html || '').replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
};

export async function handlePreview(request, env, id) {
  const user = await currentUser(env, request);
  if (!user) {
    return new Response('Sign in to preview drafts.', {
      status: 401, headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  const post = await env.DB.prepare(
    `SELECT ${POST_FIELDS} FROM posts p
       LEFT JOIN users u ON u.id = p.author_id
       LEFT JOIN media m ON m.id = p.featured_media_id
       LEFT JOIN media au ON au.id = u.avatar_media_id
      WHERE p.id = ?`,
  ).bind(id).first();
  if (!post) return new Response('No such post.', { status: 404 });

  const [settingRows, terms, cats, recent, pages] = await Promise.all([
    env.DB.prepare('SELECT key, value FROM settings').all(),
    env.DB.prepare(
      `SELECT t.id, t.taxonomy, t.slug, t.name FROM post_terms pt
         JOIN terms t ON t.id = pt.term_id WHERE pt.post_id = ? ORDER BY t.taxonomy, t.name`,
    ).bind(id).all(),
    env.DB.prepare(
      `SELECT t.id, t.taxonomy, t.slug, t.name,
              (SELECT count(*) FROM post_terms pt JOIN posts p ON p.id = pt.post_id
                WHERE pt.term_id = t.id AND p.status = 'publish' AND p.type = 'post') AS count
         FROM terms t WHERE t.taxonomy = 'category' ORDER BY t.name`,
    ).all(),
    env.DB.prepare(
      `SELECT id, slug, title FROM posts WHERE type = 'post' AND status = 'publish'
        ORDER BY published_at DESC LIMIT 6`,
    ).all(),
    env.DB.prepare(
      `SELECT id, slug, title FROM posts WHERE type = 'page' AND status = 'publish' ORDER BY id`,
    ).all(),
  ]);

  const S = Object.fromEntries((settingRows.results || []).map((r) => [r.key, r.value]));
  const site = {
    title: S.site_title || 'saharanstyles',
    description: S.site_description || '',
    url: env.SITE_URL || S.site_url || '',
    logo: '/media/2026/04/MainLogo.svg',
    brand: 'Saharan Styles',
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
  };

  post.sizes = post.image_sizes ? JSON.parse(post.image_sizes) : {};
  post.terms = terms.results || [];
  post.categories = post.terms.filter((t) => t.taxonomy === 'category');
  post.tags = post.terms.filter((t) => t.taxonomy === 'post_tag');
  post.readingMinutes = readingTime(post.content_html);

  const categories = (cats.results || []).filter((c) => c.count > 0);
  // Settings first, then the same fallback the build uses; see navItems in
  // src/build/build.mjs. A preview showing a different menu than the live
  // site would be a preview of something that does not exist.
  const fromSettings = String(S.nav_items || '').split('\n')
    .map((line) => line.trim()).filter(Boolean)
    .map((line) => {
      const at = line.indexOf('=');
      if (at < 0) return null;
      const label = line.slice(0, at).trim();
      const href = line.slice(at + 1).trim();
      return label && href.startsWith('/') ? { href, label } : null;
    })
    .filter(Boolean);

  const navItems = fromSettings.length ? fromSettings : [
    { href: '/', label: 'All Stories' },
    ...['culture', 'fashion', 'history', 'travel']
      .map((slug) => categories.find((c) => c.slug === slug))
      .filter(Boolean)
      .map((c) => ({ href: `/category/${c.slug}/`, label: c.name })),
    { href: '/all/', label: 'More' },
  ];

  const body = post.type === 'page'
    ? T.pagePage({ page: post })
    : T.postPage({ post, related: [], navItems, site });

  const html = T.layout({
    site,
    title: post.title,
    description: post.seo_description || post.excerpt || '',
    canonical: '',
    noindex: true,
    content: banner(post) + body,
    ticker: T.ticker(recent.results || []),
    nav: T.masthead({ navItems, current: '' }),
    footer: T.siteFooter({ site, categories, pages: pages.results || [] }),
  });

  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

/** Unmissable, so a preview is never mistaken for the live page. */
function banner(post) {
  const state = post.publish_at ? `Scheduled for ${post.publish_at.slice(0, 16).replace('T', ' ')}`
    : post.status === 'publish' ? 'Published' : `Status: ${post.status}`;
  return `<div style="background:#b32d2e;color:#fff;padding:10px 16px;font:600 13px/1.4 system-ui,sans-serif;text-align:center">
    Preview &mdash; not visible to readers. ${state}.
    <a href="/login-access/#/edit/${post.id}" style="color:#fff;text-decoration:underline;margin-left:8px">Back to the editor</a>
  </div>`;
}
