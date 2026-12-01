// Things the build and the Worker must agree on.
//
// The preview route renders unpublished posts with the same templates the
// build uses, which only tells the truth if it also assembles them the same
// way. When this logic lived in both places it had already drifted: the
// build reads the Turnstile key from wrangler.toml, the preview read it from
// env, and nothing would have caught the day they disagreed except someone
// noticing a missing widget in a preview.
//
// Imports nothing, like templates.mjs, so it runs under Node in the build
// and inside the Worker.

/** The site object every template takes. */
export function siteFrom(settings, { url, turnstileSiteKey }) {
  return {
    title: settings.site_title || 'saharanstyles',
    description: settings.site_description || '',
    url: url || settings.site_url || '',
    logo: '/media/2026/04/MainLogo.svg',
    brand: 'Saharan Styles',   // the footer wordmark, as the Elementor footer had it
    turnstileSiteKey: turnstileSiteKey || '',
  };
}

/**
 * The masthead menu, from the Settings screen's "Label = /path/" lines.
 * Returns null when there is nothing usable, so the caller can fall back.
 */
export function parseNav(raw) {
  const items = String(raw || '')
    .split('\n')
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

/** The four sections the design shows, skipping any with nothing published. */
export function defaultNav(categories) {
  return [
    { href: '/', label: 'All Stories' },
    ...['culture', 'fashion', 'history', 'travel']
      .map((slug) => (categories || []).find((c) => c.slug === slug))
      .filter(Boolean)
      .map((c) => ({ href: `/category/${c.slug}/`, label: c.name })),
    { href: '/all/', label: 'More' },
  ];
}

/** Settings first, the design's sections otherwise. */
export const navFor = (settings, categories) =>
  parseNav(settings.nav_items) || defaultNav(categories);
