// Incremental rebuilds (step 5) and the Workers Builds deploy hook.
//
// Publishing records the paths the change can have invalidated in
// `rebuild_queue`, then fires the Workers Builds hook.
//
// The queue is an audit trail, not an instruction: CI does a full rebuild every
// time. Generating 233 pages from a 1 MB snapshot takes a couple of seconds,
// which is noise next to container start and `npm ci`, and a full build cannot
// leave a page stale because the queue logic missed an edge. `--only` is still
// there in the generator for local work.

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
  const hook = env.DEPLOY_HOOK_URL;
  if (!hook) return { ok: false, reason: 'DEPLOY_HOOK_URL is not set' };

  // A pasted secret is easy to get wrong, so say which way it is wrong.
  let target;
  try {
    target = new URL(hook.trim());
  } catch {
    return { ok: false, reason: 'DEPLOY_HOOK_URL is not a valid URL. Re-copy it from Settings -> Builds.' };
  }
  if (!/^https:$/.test(target.protocol)) {
    return { ok: false, reason: `DEPLOY_HOOK_URL must be https, got "${target.protocol}"` };
  }
  // Only ever Cloudflare. A copy that did not take leaves whatever was on the
  // clipboard before -- which, the first time this was set, was a link to one
  // of the site's own posts. Firing a POST at an arbitrary host because a
  // paste went wrong is not a thing this should be able to do.
  if (target.hostname !== 'api.cloudflare.com') {
    return {
      ok: false,
      reason: `DEPLOY_HOOK_URL points at ${target.hostname}, not at Cloudflare. `
        + 'Re-copy it from Settings -> Builds and run scripts/set-deploy-hook.sh.',
    };
  }

  try {
    const res = await fetch(target.toString(), { method: 'POST' });
    const body = (await res.text().catch(() => '')).slice(0, 300);
    if (!res.ok) {
      console.error('deploy hook failed', res.status, body);
      return { ok: false, reason: `the deploy hook returned ${res.status}. ${body || 'No detail returned.'}` };
    }
    // Every CI build is a full rebuild, so a build that has been started will
    // regenerate all of these whatever else lands before it finishes. Closing
    // them here keeps the queue honest without the build needing D1 write
    // credentials of its own.
    await env.DB.prepare(
      "UPDATE rebuild_queue SET done_at = datetime('now') WHERE done_at IS NULL",
    ).run();
    return { ok: true, startedAt: new Date().toISOString() };
  } catch (err) {
    console.error('deploy hook threw', err && err.message);
    return { ok: false, reason: `could not reach the deploy hook: ${err && err.message}` };
  }
}
