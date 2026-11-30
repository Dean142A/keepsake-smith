// Incremental rebuilds (step 5) and the Workers Builds deploy hook.
//
// Publishing does not regenerate the whole site. It records the paths that the
// change can have invalidated in `rebuild_queue`, then fires the build hook;
// the build drains the queue and passes those paths to the generator as
// `--only`, so a new post rewrites roughly a dozen files rather than 233.

/** Every path a change to this post can invalidate. */
export async function affectedPaths(env, post) {
  const paths = new Set(['/', '/all/', '/feed/index.xml', '/sitemap.xml']);

  if (post.slug) paths.add(`/${post.slug}/`);

  // Its categories and tags, and their first pages of pagination.
  const { results: terms } = await env.DB.prepare(
    `SELECT t.taxonomy, t.slug FROM post_terms pt JOIN terms t ON t.id = pt.term_id WHERE pt.post_id = ?`,
  ).bind(post.id).all();
  for (const t of terms || []) {
    paths.add(t.taxonomy === 'category' ? `/category/${t.slug}/` : `/tag/${t.slug}/`);
  }

  // Its author archive.
  if (post.author_id) {
    const author = await env.DB.prepare('SELECT slug FROM users WHERE id = ?').bind(post.author_id).first();
    if (author?.slug) paths.add(`/author/${author.slug}/`);
  }

  // Pagination shifts for every archive the post belongs to, so include the
  // second page of each; later pages are rare enough to leave to a full build.
  for (const p of [...paths]) {
    if (p.startsWith('/category/') || p.startsWith('/tag/') || p.startsWith('/author/') || p === '/all/') {
      paths.add(`${p}page/2/`);
    }
  }

  return [...paths];
}

export async function queueRebuild(env, post, change = {}) {
  const paths = await affectedPaths(env, post);
  const reason = `post ${post.id} -> ${change.status || post.status}`;
  const at = new Date().toISOString();
  const stmt = env.DB.prepare('INSERT INTO rebuild_queue (path, reason, queued_at) VALUES (?, ?, ?)');
  await env.DB.batch(paths.map((p) => stmt.bind(p, reason, at)));
  return { paths, queued: paths.length };
}

/**
 * Fire the Workers Builds deploy hook. The URL is a secret
 * (`wrangler secret put DEPLOY_HOOK_URL`) because anyone holding it can start
 * a build and burn the Free plan's build minutes.
 */
export async function triggerDeploy(env) {
  if (!env.DEPLOY_HOOK_URL) return { ok: false, reason: 'DEPLOY_HOOK_URL is not set' };
  try {
    const res = await fetch(env.DEPLOY_HOOK_URL, { method: 'POST' });
    if (!res.ok) return { ok: false, reason: `deploy hook returned ${res.status}` };
    return { ok: true, startedAt: new Date().toISOString() };
  } catch (err) {
    return { ok: false, reason: String(err && err.message) };
  }
}
