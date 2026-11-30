// Page templates. Plain template literals — no framework, no dependencies, so a
// rebuild is a few milliseconds and Workers Builds minutes stay cheap.

export const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}
export const isoDate = (v) => (v ? String(v).replace(' ', 'T') + 'Z' : '');

export const postUrl   = (p) => `/${p.slug}/`;
export const termUrl   = (t) => (t.taxonomy === 'category' ? `/category/${t.slug}/` : `/tag/${t.slug}/`);
// On a post row `slug` is the post's own slug, so the author's slug must win.
export const authorUrl = (a) => `/author/${a.author_slug ?? a.slug}/`;

/** Responsive <img> built from the WordPress size variants we migrated. */
export function img(media, { sizes = '100vw', loading = 'lazy', className = '', alt } = {}) {
  if (!media?.image_key) return '';
  const prefix = '/media/';
  const variants = Object.values(media.sizes || {})
    .filter((s) => s.w)
    .sort((a, b) => a.w - b.w);
  const srcset = variants.map((s) => `${prefix}${s.key} ${s.w}w`).join(', ');
  const main = `${prefix}${media.image_key}`;
  return `<img src="${esc(main)}"${srcset ? ` srcset="${esc(srcset)}" sizes="${esc(sizes)}"` : ''}`
    + `${media.image_w ? ` width="${media.image_w}" height="${media.image_h}"` : ''}`
    + ` loading="${loading}" decoding="async"`
    + `${className ? ` class="${esc(className)}"` : ''}`
    + ` alt="${esc(alt ?? media.image_alt ?? '')}">`;
}

/** Imported bodies contain their own <h1>s; the post title owns that level. */
export function demoteHeadings(html) {
  return String(html || '')
    .replace(/<h1(\s[^>]*)?>/gi, '<h2$1>')
    .replace(/<\/h1>/gi, '</h2>');
}

function kicker(post) {
  const cats = post.categories?.length ? post.categories : [];
  if (!cats.length) return '';
  return `<div class="kicker">${cats.map((c) => `<a href="${termUrl(c)}">${esc(c.name)}</a>`).join('<span class="sep">|</span>')}</div>`;
}

export function card(post, { index = null, eager = false } = {}) {
  return `
<article class="card">
  <a href="${postUrl(post)}" class="card-media" tabindex="-1" aria-hidden="true">${img(post, { sizes: '(max-width: 767px) 100vw, 33vw', loading: eager ? 'eager' : 'lazy' })}</a>
  ${index !== null ? `<div class="card-index">${String(index).padStart(2, '0')}</div>` : ''}
  ${kicker(post)}
  <h3><a href="${postUrl(post)}">${esc(post.title)}</a></h3>
  ${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}
  <div class="card-foot">
    <span>${esc(post.author_name ?? '')}</span>
    <span>${post.readingMinutes} MIN${post.readingMinutes === 1 ? '' : 'S'}</span>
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

export function ticker(latest) {
  if (!latest) return '';
  return `<div class="ticker"><div class="container">
  <span class="ticker-label">Now Reading</span>
  <a class="ticker-item" href="${postUrl(latest)}"><strong>${esc(latest.title)}</strong>${latest.excerpt ? ` <span>— ${esc(latest.excerpt)}</span>` : ''}</a>
</div></div>`;
}

export function masthead({ site, navItems, current }) {
  return `<header class="masthead">
  <div class="container">
    <a class="masthead-logo" href="/" aria-label="${esc(site.title)} home">
      ${site.logo ? `<img src="${esc(site.logo)}" alt="${esc(site.title)}" width="150" height="53">` : esc(site.title)}
    </a>
    <button class="icon-btn nav-toggle" aria-expanded="false" aria-controls="primary-nav" aria-label="Menu">
      <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true"><path d="M0 1h18M0 6h18M0 11h18" stroke="currentColor" stroke-width="1.3"/></svg>
    </button>
    <nav class="nav" id="primary-nav" aria-label="Primary">
      ${navItems.map((n) => `<a href="${esc(n.href)}"${n.href === current ? ' aria-current="page"' : ''}>${esc(n.label)}</a>`).join('\n      ')}
    </nav>
    <div class="masthead-actions">
      <a class="btn btn--solid btn--sm" href="/subscribe/">Subscribe</a>
      <a class="icon-btn" href="/search/" aria-label="Search">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="5.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M11 11l4 4" stroke="currentColor" stroke-width="1.3"/></svg>
      </a>
    </div>
  </div>
</header>`;
}

export function siteFooter({ site, categories }) {
  const col = (heading, links) => `<div><h4>${esc(heading)}</h4><ul>${links.map((l) => `<li><a href="${esc(l.href)}"${/^https?:/.test(l.href) ? ' rel="noopener"' : ''}>${esc(l.label)}</a></li>`).join('')}</ul></div>`;
  return `<footer class="site-footer">
  <div class="container">
    <div class="footer-cols">
      <div class="footer-brand">
        ${site.logo ? `<img src="${esc(site.logo)}" alt="${esc(site.title)}" width="150" height="53">` : `<h4>${esc(site.title)}</h4>`}
        <p>${esc(site.description)}</p>
      </div>
      ${col('Explore', [{ href: '/', label: 'Home' }, { href: '/all/', label: 'All Stories' }, { href: '/contact/', label: 'Contact Us' }, { href: '/search/', label: 'Search' }, { href: '/sitemap.xml', label: 'Sitemap' }])}
      ${col('Sections', categories.slice(0, 8).map((c) => ({ href: termUrl(c), label: c.name })))}
      ${col('Elsewhere', [
        { href: 'https://www.instagram.com/saharan_style/', label: 'Instagram' },
        { href: 'https://x.com/SaharanStyle', label: 'X (Twitter)' },
        { href: 'https://wa.me/2349131416165', label: 'Support' },
        { href: '/terms/', label: 'Terms of Use' },
        { href: '/privacy/', label: 'Privacy Policy' },
        { href: '/cookie-policy/', label: 'Cookies Policy' },
      ])}
    </div>
    <div class="footer-bottom">
      <span>&copy; ${new Date().getFullYear()} ${esc(site.brand || site.title)}. All rights reserved.</span>
      <a href="/feed/">RSS</a>
    </div>
  </div>
</footer>`;
}

// ---------------------------------------------------------------- pages

export function contributors(list) {
  if (!list.length) return '';
  return `
<div class="container">
  <div class="section-head"><h2>This Issue&rsquo;s Contributors</h2></div>
  <div class="contributors">${list.map((a) => `
    <a class="contributor" href="${authorUrl(a)}">
      <span class="contributor-name">${esc(a.display_name)}</span>
      <span class="contributor-count">${a.count} ${a.count === 1 ? 'story' : 'stories'}</span>
    </a>`).join('')}</div>
</div>`;
}

export function homePage({ featured, recent, sections, people = [] }) {
  return `
${featured ? `<section class="hero">
  <div class="hero-media">${img(featured, { sizes: '100vw', loading: 'eager' })}</div>
  <div class="hero-body"><div class="hero-inner">
    <h1><a href="${postUrl(featured)}">${esc(featured.title)}</a></h1>
    ${featured.excerpt ? `<p>${esc(featured.excerpt)}</p>` : ''}
    <a class="btn" href="${postUrl(featured)}">Read more &rarr;</a>
  </div></div>
</section>` : ''}

<div class="container">
  <div class="section-head"><h2>Recent Stories</h2></div>
  <div class="grid">${recent.map((p, i) => card(p, { index: i + 1, eager: i < 3 })).join('')}</div>
</div>

${sections.slice(0, 1).map((s) => `
<section class="${s.dark ? 'band--dark' : 'band'}">
  <div class="container">
    <div class="section-head"><h2>${esc(s.term.name)}</h2></div>
    <div class="grid">${s.posts.map((p) => card(p)).join('')}</div>
    <div class="section-foot"><a class="btn" href="${termUrl(s.term)}">See more &rarr;</a></div>
  </div>
</section>`).join('')}

${contributors(people)}

${sections.slice(1).map((s) => `
<section class="${s.dark ? 'band--dark' : 'band'}">
  <div class="container">
    <div class="section-head"><h2>${esc(s.term.name)}</h2></div>
    <div class="grid">${s.posts.map((p) => card(p)).join('')}</div>
    <div class="section-foot"><a class="btn" href="${termUrl(s.term)}">See more &rarr;</a></div>
  </div>
</section>`).join('')}
`;
}

export function postPage({ post, related }) {
  return `
<article class="article">
  <div class="article-head">
    <a class="back-home" href="/">&larr; Back to home</a>
    ${kicker(post)}
    <h1>${esc(post.title)}</h1>
    <div class="article-meta">
      ${post.author_name && post.author_slug ? `<a href="${authorUrl(post)}">${esc(post.author_name)}</a>` : (post.author_name ? `<span>${esc(post.author_name)}</span>` : '')}
      <time datetime="${esc(isoDate(post.published_at))}">${fmtDate(post.published_at)}</time>
      <span>${post.readingMinutes} MIN${post.readingMinutes === 1 ? '' : 'S'}</span>
    </div>
  </div>
  ${post.image_key ? `<figure class="article-hero">${img(post, { sizes: '(max-width: 767px) 100vw, 760px', loading: 'eager' })}</figure>` : ''}
  <div class="article-body">${demoteHeadings(post.content_html)}</div>
  ${post.tags?.length ? `<div class="tags">${post.tags.map((t) => `<a href="${termUrl(t)}">${esc(t.name)}</a>`).join('')}</div>` : ''}
</article>

<section class="comments">
  <h2>Comments</h2>
  <div id="comments" data-post="${post.id}"><p class="comment-note">Loading comments&hellip;</p></div>
  <form class="comment-form" id="comment-form" method="post" action="/api/comments">
    <input type="hidden" name="post_id" value="${post.id}">
    <input name="author_name" placeholder="Name" required maxlength="80" autocomplete="name">
    <input name="author_email" type="email" placeholder="Email (not published)" required maxlength="160" autocomplete="email">
    <textarea name="content" placeholder="Join the conversation" required maxlength="4000"></textarea>
    <div class="cf-turnstile" data-sitekey="%%TURNSTILE_SITE_KEY%%"></div>
    <button class="btn" type="submit">Post comment</button>
    <p class="comment-note">Comments are reviewed before they appear.</p>
  </form>
</section>

${related.length ? `<div class="container">
  <div class="section-head"><h2>More like this</h2></div>
  <div class="grid">${related.map((p) => card(p)).join('')}</div>
</div>` : ''}
`;
}

export function pagePage({ page }) {
  return `
<article class="article">
  <div class="article-head"><h1>${esc(page.title)}</h1></div>
  <div class="article-body">${page.content_html}</div>
</article>`;
}

export function archivePage({ heading, sub, posts, pagination }) {
  return `
<div class="archive-head">
  <h1>${esc(heading)}</h1>
  ${sub ? `<p>${esc(sub)}</p>` : ''}
</div>
<div class="container">
  <div class="grid" style="margin-top:36px">${posts.map((p, i) => card(p, { index: i + 1, eager: i < 3 })).join('')}</div>
  ${pagination}
</div>`;
}

export function paginate({ base, page, pages }) {
  if (pages <= 1) return '';
  const href = (n) => (n === 1 ? base : `${base}page/${n}/`);
  const out = [];
  if (page > 1) out.push(`<a href="${href(page - 1)}" rel="prev">&larr;</a>`);
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= 2) {
      out.push(n === page ? `<span class="is-current" aria-current="page">${n}</span>` : `<a href="${href(n)}">${n}</a>`);
    } else if (out[out.length - 1] !== '<span>&hellip;</span>') {
      out.push('<span>&hellip;</span>');
    }
  }
  if (page < pages) out.push(`<a href="${href(page + 1)}" rel="next">&rarr;</a>`);
  return `<nav class="pagination" aria-label="Pagination">${out.join('')}</nav>`;
}

export function searchPage() {
  return `
<div class="archive-head">
  <h1>Search</h1>
  <form class="search-form" role="search" action="/search/" method="get">
    <label class="visually-hidden" for="q">Search stories</label>
    <input id="q" name="q" type="search" placeholder="Search stories" autocomplete="off" autofocus>
    <button class="btn" type="submit">Search</button>
  </form>
</div>
<div class="search-results" id="search-results" aria-live="polite"></div>`;
}

export function notFoundPage() {
  return `
<div class="archive-head">
  <h1>Page not found</h1>
  <p>That story may have moved. Try a search, or head back to the homepage.</p>
  <form class="search-form" role="search" action="/search/" method="get">
    <label class="visually-hidden" for="q404">Search stories</label>
    <input id="q404" name="q" type="search" placeholder="Search stories">
    <button class="btn" type="submit">Search</button>
  </form>
</div>`;
}


export function subscribePage({ site }) {
  return `
<div class="archive-head">
  <h1>Subscribe</h1>
  <p>New stories from ${esc(site.title)}, straight to your inbox. No more than one email a week.</p>
</div>
<div class="comments">
  <form class="comment-form" id="subscribe-form" method="post" action="/api/subscribe">
    <label class="visually-hidden" for="sub-email">Email address</label>
    <input id="sub-email" name="email" type="email" placeholder="you@example.com" required maxlength="160" autocomplete="email">
    <div class="cf-turnstile" data-sitekey="%%TURNSTILE_SITE_KEY%%"></div>
    <button class="btn" type="submit">Subscribe</button>
    <p class="comment-note">We only use your address to send the newsletter. Unsubscribe any time.</p>
  </form>
</div>`;
}
