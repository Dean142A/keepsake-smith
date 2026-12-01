// Page templates, rebuilt to the 2026 design (saharanuidesign/*.pdf).
// Plain template literals — no framework, so a rebuild is milliseconds.

export const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
/** "April 13th" — the form the design uses in the post rail. */
export function fmtDayOrdinal(iso) {
  if (!iso) return '';
  const [, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const n = d % 100;
  const suffix = n >= 11 && n <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[d % 10] || 'th');
  return `${MONTHS[m - 1]} ${d}${suffix}`;
}
export const isoDate = (v) => (v ? String(v).replace(' ', 'T') + 'Z' : '');

export const postUrl   = (p) => `/${p.slug}/`;
export const termUrl   = (t) => (t.taxonomy === 'category' ? `/category/${t.slug}/` : `/tag/${t.slug}/`);
export const authorUrl = (a) => `/author/${a.author_slug ?? a.slug}/`;
export const initials  = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

/** Responsive <img> from the WordPress size variants we migrated. */
export function img(media, { sizes = '100vw', loading = 'lazy', alt } = {}) {
  if (!media?.image_key) return '';
  const variants = Object.values(media.sizes || {}).filter((s) => s.w).sort((a, b) => a.w - b.w);
  const srcset = variants.map((s) => `/media/${s.key} ${s.w}w`).join(', ');
  return `<img src="/media/${esc(media.image_key)}"${srcset ? ` srcset="${esc(srcset)}" sizes="${esc(sizes)}"` : ''}`
    + `${media.image_w ? ` width="${media.image_w}" height="${media.image_h}"` : ''}`
    + ` loading="${loading}" decoding="async" alt="${esc(alt ?? media.image_alt ?? '')}">`;
}

/** Imported bodies carry their own <h1>s; the post title owns that level. */
export const demoteHeadings = (html) => String(html || '')
  .replace(/<h1(\s[^>]*)?>/gi, '<h2$1>').replace(/<\/h1>/gi, '</h2>');

const kicker = (post) => {
  const cats = post.categories ?? [];
  if (!cats.length) return '';
  return `<div class="kicker">${cats.map((c) => `<a href="${termUrl(c)}">${esc(c.name)}</a>`).join('<span class="sep">,</span>')}</div>`;
};

const mins = (p) => `${p.readingMinutes} MIN${p.readingMinutes === 1 ? '' : 'S'}`;

export function card(post, { index = null, eager = false, sizes = '(max-width: 767px) 100vw, 33vw' } = {}) {
  return `
<article class="card">
  <a href="${postUrl(post)}" class="card-media" tabindex="-1" aria-hidden="true">${img(post, { sizes, loading: eager ? 'eager' : 'lazy' })}</a>
  ${index !== null ? `<div class="card-index">${String(index).padStart(2, '0')}</div>` : ''}
  ${kicker(post)}
  <h3><a href="${postUrl(post)}">${esc(post.title)}</a></h3>
  ${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}
  <div class="card-foot">
    <span>${esc(post.author_name ?? '')}</span>
    <span>${mins(post)}</span>
  </div>
</article>`;
}

// ---------------------------------------------------------------- shell

export function layout({ site, title, description, canonical, bodyClass = '', head = '', content, nav, footer, ticker, noindex = false, ogImage }) {
  const fullTitle = title ? `${title} | ${site.title}` : site.title;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
${noindex ? '<meta name="robots" content="noindex, follow">' : ''}
<meta property="og:site_name" content="${esc(site.title)}">
<meta property="og:title" content="${esc(title || site.title)}">
${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
${canonical ? `<meta property="og:url" content="${esc(canonical)}">` : ''}
${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate" type="application/rss+xml" title="${esc(site.title)}" href="/feed/">
<link rel="stylesheet" href="/styles.css">
${(site.turnstileSiteKey || ENV_TURNSTILE_KEY) ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}
${head}
</head>
<body class="${esc(bodyClass)}">
${ticker}
${nav}
<main id="main">
${content}
</main>
${footer}
<script src="/site.js" defer></script>
</body>
</html>`;
}

export function ticker(latest = []) {
  if (!latest.length) return '';
  const items = latest.slice(0, 6).map((p) => `<a href="${postUrl(p)}">${esc(p.title)}</a>`).join('<span aria-hidden="true">&nbsp;&nbsp;&mdash;&nbsp;&nbsp;</span>');
  return `<div class="ticker">
  <span class="ticker-label">Now Reading</span>
  <div class="ticker-track">${items}</div>
</div>`;
}

export function masthead({ navItems, current }) {
  return `<header class="masthead">
  <div class="container">
    <button class="icon-btn nav-toggle" aria-expanded="false" aria-controls="primary-nav" aria-label="Menu">
      <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true"><path d="M0 1h18M0 6h18M0 11h18" stroke="currentColor" stroke-width="1.3"/></svg>
    </button>
    <nav class="nav" id="primary-nav" aria-label="Primary">
      ${navItems.map((n) => `<a href="${esc(n.href)}"${n.href === current ? ' aria-current="page"' : ''}>${esc(n.label)}</a>`).join('\n      ')}
    </nav>
    <div class="masthead-actions">
      <a class="btn btn--subscribe" href="/subscribe/">Subscribe</a>
    </div>
  </div>
</header>`;
}

const SOCIAL = [
  ['YouTube', 'https://www.youtube.com/@saharanstyles', 'M23 7.1a3 3 0 0 0-2.1-2.1C19 4.5 12 4.5 12 4.5s-7 0-8.9.5A3 3 0 0 0 1 7.1 31 31 0 0 0 .5 12 31 31 0 0 0 1 16.9a3 3 0 0 0 2.1 2.1c1.9.5 8.9.5 8.9.5s7 0 8.9-.5a3 3 0 0 0 2.1-2.1 31 31 0 0 0 .5-4.9 31 31 0 0 0-.5-4.9zM9.8 15.3V8.7l5.7 3.3z'],
  ['Instagram', 'https://www.instagram.com/saharan_style/', 'M12 2.2c3.2 0 3.6 0 4.8.1 1.2.1 1.8.2 2.2.4.6.2 1 .5 1.4.9.4.4.7.8.9 1.4.2.4.3 1 .4 2.2.1 1.2.1 1.6.1 4.8s0 3.6-.1 4.8c-.1 1.2-.2 1.8-.4 2.2a3.8 3.8 0 0 1-.9 1.4c-.4.4-.8.7-1.4.9-.4.2-1 .3-2.2.4-1.2.1-1.6.1-4.8.1s-3.6 0-4.8-.1c-1.2-.1-1.8-.2-2.2-.4a3.8 3.8 0 0 1-1.4-.9 3.8 3.8 0 0 1-.9-1.4c-.2-.4-.3-1-.4-2.2C2.2 15.6 2.2 15.2 2.2 12s0-3.6.1-4.8c.1-1.2.2-1.8.4-2.2.2-.6.5-1 .9-1.4.4-.4.8-.7 1.4-.9.4-.2 1-.3 2.2-.4C8.4 2.2 8.8 2.2 12 2.2zm0 3.1a6.7 6.7 0 1 0 0 13.4 6.7 6.7 0 0 0 0-13.4zm0 11a4.3 4.3 0 1 1 0-8.6 4.3 4.3 0 0 1 0 8.6zm6.9-11.3a1.6 1.6 0 1 1-3.1 0 1.6 1.6 0 0 1 3.1 0z'],
  ['Facebook', 'https://www.facebook.com/saharanstyles', 'M22 12a10 10 0 1 0-11.6 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.3c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.4v7A10 10 0 0 0 22 12z'],
  ['X (Twitter)', 'https://x.com/SaharanStyle', 'M18.9 2H22l-7 8 8.2 12h-6.4l-5-7.3L6 22H2.9l7.5-8.6L2.5 2H9l4.5 6.6zm-1.1 18h1.7L7.3 3.8H5.5z'],
];

export function siteFooter({ site, categories, pages = [] }) {
  const col = (heading, links) => `<div>
    ${heading ? `<h4>${esc(heading)}</h4>` : ''}
    <ul>${links.map((l) => `<li><a href="${esc(l.href)}"${/^https?:/.test(l.href) ? ' rel="noopener"' : ''}>${esc(l.label)}</a></li>`).join('')}</ul>
  </div>`;

  const cats = categories.filter((c) => c.slug !== 'top');
  const half = Math.ceil(cats.length / 2);

  return `<footer class="site-footer">
  <div class="container">
    <div class="footer-brand">
      <a href="/" aria-label="${esc(site.title)} home">
        ${site.logo ? `<img src="${esc(site.logo)}" alt="${esc(site.brand || site.title)}" width="196" height="70">` : esc(site.title)}
      </a>
    </div>

    <div class="footer-cols">
      ${col('Read', [{ href: '/', label: 'Home' }, { href: '/all/', label: 'All Stories' }, { href: '/search/', label: 'Search' }, { href: '/feed/', label: 'RSS' }])}
      ${col('Sections', cats.slice(0, half).map((c) => ({ href: termUrl(c), label: c.name })))}
      ${col('More', cats.slice(half).map((c) => ({ href: termUrl(c), label: c.name })))}
      ${col('Contact', [{ href: '/contact/', label: 'Contact Us' }, { href: 'https://wa.me/2349131416165', label: 'Support' }, { href: '/subscribe/', label: 'Newsletter' }])}
      ${col('Legal', [{ href: '/terms/', label: 'Terms of Use' }, { href: '/privacy/', label: 'Privacy Policy' }, { href: '/cookie-policy/', label: 'Cookies Policy' }])}
      ${col('Follow', SOCIAL.map(([label, href]) => ({ href, label })))}
    </div>

    <div class="footer-bottom">
      <div class="footer-social">
        ${SOCIAL.map(([label, href, path]) => `<a href="${esc(href)}" rel="noopener" aria-label="${esc(label)}"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg></a>`).join('')}
      </div>
      <span>&copy; ${new Date().getFullYear()} ${esc(site.brand || site.title)}. All rights reserved.</span>
      <span class="footer-credit">Built By Deao Studios</span>
    </div>
  </div>
</footer>`;
}

// ---------------------------------------------------------------- home

export function homePage({ featured, recent, sections, people = [], mosaic = null }) {
  return `
${featured ? `<div class="container"><section class="hero">
  <div class="hero-media">${img(featured, { sizes: '100vw', loading: 'eager' })}</div>
  <div class="hero-body">
    <h1><a href="${postUrl(featured)}">${esc(featured.title)}</a></h1>
    ${featured.excerpt ? `<p>${esc(featured.excerpt)}</p>` : ''}
    <a class="btn btn--onimage" href="${postUrl(featured)}">Read More <span aria-hidden="true">&rarr;</span></a>
  </div>
</section></div>` : ''}

<div class="container">
  <div class="section-head"><h2>Recent Stories</h2></div>
  <div class="grid">${recent.map((p, i) => card(p, { index: i + 1, eager: i < 3 })).join('')}</div>
</div>

${mosaic ? mosaicBand(mosaic) : ''}

${people.length ? `<div class="container">
  <div class="section-head"><h2>This Issue&rsquo;s Contributors</h2></div>
  <div class="contributors">${people.map(contributor).join('')}</div>
</div>` : ''}

${sections.map((s) => `
<section class="band">
  <div class="container">
    <div class="section-head"><h2>${esc(s.term.name)}</h2></div>
    <div class="grid">${s.posts.map((p) => card(p)).join('')}</div>
    <div style="display:flex;justify-content:center;margin:44px 0 10px">
      <a class="btn btn--ghost" href="${termUrl(s.term)}">See More <span aria-hidden="true">&rarr;</span></a>
    </div>
  </div>
</section>`).join('')}

${newsletter()}
`;
}

function mosaicBand({ tall, pair, wide }) {
  const mcard = (p, cls, sizes) => `<div class="${cls}">${card(p, { sizes })}</div>`;
  return `<section class="band--dark">
  <div class="container">
    <div class="mosaic">
      ${tall ? mcard(tall, 'm-tall', '(max-width: 767px) 100vw, 600px') : ''}
      <div class="m-pair">${(pair || []).map((p) => card(p, { sizes: '(max-width: 767px) 100vw, 480px' })).join('')}</div>
      ${wide ? mcard(wide, 'm-wide', '(max-width: 767px) 100vw, 1011px') : ''}
    </div>
  </div>
</section>`;
}

const contributor = (a) => `
<a class="contributor" href="${authorUrl(a)}">
  <div class="contributor-media">${a.image_key
    ? img({ image_key: a.image_key, sizes: {}, image_alt: a.display_name }, { sizes: '25vw' })
    : `<div class="contributor-initials">${esc(initials(a.display_name))}</div>`}</div>
  <div class="contributor-name">${esc(a.display_name)}</div>
  <div class="contributor-role">${esc(a.role_title || 'Contributor')}</div>
</a>`;

/** The challenge widget, or nothing when no site key is configured. */
// The widget renders only when there is a site key to render it with; with no
// key the Worker falls back to the honeypot and the per-IP rate limit rather
// than refusing every submission. See src/worker/lib/turnstile.js.
//
// The module-level fallback is here so `newsletter()`, which appears on pages
// that have no `site` in scope, gets the widget too rather than silently going
// without. build.mjs sets it once it has resolved the key.
let ENV_TURNSTILE_KEY = '';
export const setTurnstileSiteKey = (key) => { ENV_TURNSTILE_KEY = key || ''; };

export const turnstile = (site) => {
  const key = site?.turnstileSiteKey || ENV_TURNSTILE_KEY;
  return key ? `<div class="cf-turnstile" data-sitekey="${esc(key)}"></div>` : '';
};

/**
 * A field no person ever sees or tabs into, and that scripted submitters fill
 * because they fill everything. Every form that accepts reader input carries
 * it; the handlers answer a filled one with a cheerful success message and
 * store nothing, so a bot gets no signal that it was caught.
 *
 * Deliberately not `display:none`: that is the first thing a bot checks.
 */
export const honeypot = () => `
      <div class="hp" aria-hidden="true">
        <label for="hp-website">Website</label>
        <input id="hp-website" name="website" type="text" tabindex="-1" autocomplete="off">
      </div>`;

export const newsletter = () => `
<section class="newsletter">
  <div class="container">
    <h2>Get a Dose of What's Trending, Straight to Your Inbox.</h2>
    <p>The Saharan Styles Catch-Up Newsletter</p>
    <form method="post" action="/api/subscribe" id="newsletter-form">
      <label class="visually-hidden" for="nl-email">Email address</label>
      <input id="nl-email" name="email" type="email" placeholder="you@example.com" required maxlength="160" autocomplete="email">
      ${honeypot()}
      ${turnstile()}
      <button class="btn" type="submit">Subscribe</button>
    </form>
  </div>
</section>`;

// ---------------------------------------------------------------- post

export function postPage({ post, related, navItems, site }) {
  const cats = (post.categories ?? []).map((c) => c.name).join(', ');
  return `
<div class="container--post article-top">
  <a class="back-home" href="/"><span aria-hidden="true">&larr;</span> Back to home</a>
  <h1 class="article-title">${esc(post.title)}</h1>
  ${post.image_key ? `<figure class="article-hero">${img(post, { sizes: '(max-width: 767px) 100vw, 1662px', loading: 'eager' })}</figure>` : ''}
</div>

<div class="container--post">
  <div class="article-layout">
    <aside class="article-rail">
      <div class="author-card">
        <div class="author-avatar">${post.author_image_key
          ? img({ image_key: post.author_image_key, sizes: {}, image_alt: post.author_name }, { sizes: '90px' })
          : `<span class="initials">${esc(initials(post.author_name))}</span>`}</div>
        <div>
          <div class="author-name">${esc(post.author_name || 'Saharan Styles')}</div>
          <div class="author-role">${esc(post.author_role || 'Writer, Saharan Styles')}</div>
        </div>
      </div>
      <div class="rail-rule"></div>
      <div class="chips">
        <span class="chip">${post.readingMinutes} Min Read</span>
        ${cats ? `<span class="chip">${esc(cats)}</span>` : ''}
        <button class="chip chip--icon" type="button" id="copy-link" aria-label="Copy link to this story">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
            <path d="M6.5 9.5a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.6.6"/>
            <path d="M9.5 6.5a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.6-.6"/>
          </svg>
        </button>
      </div>
      <div class="published">Published <span class="dot" aria-hidden="true">&bull;</span> ${fmtDayOrdinal(post.published_at)}</div>

      ${related.length ? `<div class="related">
        <h3>Related Articles</h3>
        ${related.map((p) => `<a class="related-item" href="${postUrl(p)}">
          <span class="thumb">${img(p, { sizes: '98px' })}</span>
          <span>${esc(p.title)}</span>
        </a>`).join('')}
      </div>` : ''}
    </aside>

    <div class="article-body">${demoteHeadings(post.content_html)}</div>
  </div>

  <div class="article-end-rule"></div>
  <nav class="cat-strip" aria-label="Sections">
    ${navItems.map((n) => `<a href="${esc(n.href)}">${esc(n.label)}</a>`).join('')}
  </nav>

  <section class="comments">
    <h2>Comments</h2>
    <div id="comments" data-post="${post.id}"><p class="comment-note">Loading comments&hellip;</p></div>
    <form class="comment-form" id="comment-form" method="post" action="/api/comments">
      <input type="hidden" name="post_id" value="${post.id}">
      <input name="author_name" placeholder="Name" required maxlength="80" autocomplete="name">
      <input name="author_email" type="email" placeholder="Email (not published)" required maxlength="160" autocomplete="email">
      <textarea name="content" placeholder="Join the conversation" required maxlength="4000"></textarea>
      ${honeypot()}
      ${turnstile(site)}
      <button class="btn" type="submit">Post comment</button>
      <p class="comment-note">Comments are reviewed before they appear.</p>
    </form>
  </section>
</div>

${newsletter()}
`;
}

// ---------------------------------------------------------------- page

export const pagePage = ({ page }) => `
<div class="container"><article class="page-narrow">
  <h1>${esc(page.title)}</h1>
  <div class="article-body">${demoteHeadings(page.content_html)}</div>
</article></div>`;

export const contactPage = ({ page, site }) => `
<div class="container">
  <div class="contact-hero">
    <h1>We&rsquo;d love to hear from you.</h1>
    ${page?.excerpt ? `<p>${esc(page.excerpt)}</p>` : `<p>Tell us what you are working on, what you would like to read, or what we got wrong. We read everything that arrives.</p>`}
  </div>
  <div class="contact-layout">
    <div class="contact-arrow" aria-hidden="true">
      <svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="9">
        <path d="M14 86L86 14"/><path d="M30 14h56v56"/>
      </svg>
    </div>
    <form method="post" action="/api/contact" id="contact-form">
      <div class="field">
        <label for="c-name">Your Full Name</label>
        <input id="c-name" name="name" type="text" placeholder="Donny Annabel" required maxlength="120" autocomplete="name">
      </div>
      <div class="field">
        <label for="c-email">Email Address</label>
        <input id="c-email" name="email" type="email" placeholder="email address" required maxlength="160" autocomplete="email">
      </div>
      <div class="field">
        <label for="c-msg">Write your message</label>
        <textarea id="c-msg" name="message" placeholder="Tell us what you've been waiting to tell us" required maxlength="4000"></textarea>
      </div>
      ${honeypot()}
      ${turnstile(site)}
      <button class="btn" type="submit">Send message</button>
      <p class="comment-note" style="margin-top:14px">We reply to most messages within a few days.</p>
    </form>
  </div>
</div>`;

// ---------------------------------------------------------------- archive

export function archivePage({ heading, sub, posts, pagination, showSort = false, sort = 'newest', base = '' }) {
  return `
<div class="container">
  <div class="archive-head">
    <h1>${esc(heading)}</h1>
    ${sub ? `<p>${esc(sub)}</p>` : ''}
  </div>
  ${showSort ? `<div class="archive-tools">
    <label class="visually-hidden" for="sort">Sort stories</label>
    <select class="sort-select" id="sort" data-base="${esc(base)}">
      <option value="newest"${sort === 'newest' ? ' selected' : ''}>Sort by Newest</option>
      <option value="oldest"${sort === 'oldest' ? ' selected' : ''}>Sort by Oldest</option>
      <option value="az"${sort === 'az' ? ' selected' : ''}>Sort A&ndash;Z</option>
    </select>
  </div>` : '<div style="height:44px"></div>'}
  <div class="grid">${posts.map((p, i) => card(p, { index: i + 1, eager: i < 3 })).join('')}</div>
  ${pagination}
</div>
${newsletter()}`;
}

export function paginate({ base, page, pages }) {
  if (pages <= 1) return '';
  const href = (n) => (n === 1 ? base : `${base}page/${n}/`);
  const out = [];
  if (page > 1) out.push(`<a href="${href(page - 1)}" rel="prev" aria-label="Previous page">&larr;</a>`);
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= 2) {
      out.push(n === page ? `<span class="is-current" aria-current="page">${n}</span>` : `<a href="${href(n)}">${n}</a>`);
    } else if (out[out.length - 1] !== '<span>&hellip;</span>') {
      out.push('<span>&hellip;</span>');
    }
  }
  if (page < pages) out.push(`<a href="${href(page + 1)}" rel="next" aria-label="Next page">&rarr;</a>`);
  return `<nav class="pagination" aria-label="Pagination">${out.join('')}</nav>`;
}

export const searchPage = () => `
<div class="container">
  <div class="archive-head">
    <h1>Search</h1>
    <form class="search-form" role="search" action="/search/" method="get">
      <label class="visually-hidden" for="q">Search stories</label>
      <input id="q" name="q" type="search" placeholder="Search stories" autocomplete="off" autofocus>
      <button class="btn" type="submit">Search</button>
    </form>
  </div>
  <div class="search-results" id="search-results" aria-live="polite"></div>
</div>`;

export const notFoundPage = () => `
<div class="container">
  <div class="archive-head">
    <h1>Page not found</h1>
    <p>That story may have moved. Try a search, or head back to the homepage.</p>
    <form class="search-form" role="search" action="/search/" method="get">
      <label class="visually-hidden" for="q404">Search stories</label>
      <input id="q404" name="q" type="search" placeholder="Search stories">
      <button class="btn" type="submit">Search</button>
    </form>
  </div>
</div>`;

export const subscribePage = ({ site }) => `
<div class="container">
  <div class="archive-head">
    <h1>Subscribe</h1>
    <p>New stories from ${esc(site.title)}, straight to your inbox. No more than one email a week.</p>
  </div>
</div>
${newsletter()}`;
