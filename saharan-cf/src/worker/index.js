// saharanstyles Worker.
//
// Static pages are served by Workers Static Assets without ever reaching this
// code; `run_worker_first` in wrangler.toml lists the paths that come here,
// and `not_found_handling = "none"` lets an asset miss fall through so old
// WordPress URLs can be redirected.

import { json, bad, securityHeaders } from './lib/respond.js';
import { handleMedia } from './routes/media.js';
import { handleSearch } from './routes/search.js';
import { listComments, createComment } from './routes/comments.js';
import { handleAdminApi } from './routes/admin-api.js';
import { handleContact } from './routes/contact.js';
import { handleExport, bumpContentVersion } from './routes/export.js';
import { handlePreview } from './routes/preview.js';
import { queueRebuild, triggerDeploy } from './lib/deploy.js';
import { currentUser } from './lib/auth.js';

const CANONICAL_HOST = 'www.saharanstyles.com';
const ADMIN_PATH = '/login-access';

export default {
  /**
   * Cron. Publishes anything whose scheduled time has come.
   *
   * A static site cannot publish itself at a given minute -- the page does
   * not exist until a build writes it -- so scheduling needs something that
   * wakes up. This flips due posts and fires one build for the batch, rather
   * than one per post.
   *
   * Every quarter hour, so a scheduled post is live within fifteen minutes of
   * its time. Cron triggers are free; a tighter schedule would only burn
   * invocations to shave minutes off something an editor set days ahead.
   */
  async scheduled(event, env, ctx) {
    const { results } = await env.DB.prepare(
      `SELECT id, slug, title, publish_at FROM posts
        WHERE publish_at IS NOT NULL AND publish_at <= ? AND status <> 'trash'`,
    ).bind(new Date().toISOString()).all();

    if (!results || !results.length) return;

    for (const post of results) {
      await env.DB.prepare(
        `UPDATE posts SET status = 'publish', published_at = COALESCE(published_at, publish_at),
                publish_at = NULL, updated_at = ? WHERE id = ?`,
      ).bind(new Date().toISOString(), post.id).run();
      await queueRebuild(env, post, { status: 'publish' });
      console.log('scheduled publish', post.id, post.slug);
    }

    // The export's cache key has to move, or the build would read the old
    // content and publish nothing new.
    await bumpContentVersion(env);
    const deploy = await triggerDeploy(env);
    console.log(`published ${results.length} scheduled post(s); build ${deploy.ok ? 'started' : 'not started: ' + deploy.reason}`);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      // ---------------------------------------------------- apex -> www
      if (url.hostname === 'saharanstyles.com') {
        url.hostname = CANONICAL_HOST;
        return Response.redirect(url.toString(), 301);
      }

      // ---------------------------------------------------- media (R2)
      if (pathname.startsWith('/media/')) return await handleMedia(request, env, ctx);

      // ---------------------------------------------------- public API
      if (pathname === '/api/search') return await handleSearch(request, env);

      // The build reads its content from here, so it needs no credentials.
      // Published content only -- see routes/export.js.
      if (pathname === '/api/export.json') return await handleExport(request, env, ctx);

      if (pathname === '/api/comments') {
        if (request.method === 'GET') return await listComments(request, env);
        if (request.method === 'POST') return await createComment(request, env);
        return bad('Method not allowed', 405);
      }

      if (pathname === '/api/subscribe' && request.method === 'POST') {
        return await handleSubscribe(request, env);
      }

      if (pathname === '/api/contact' && request.method === 'POST') {
        return await handleContact(request, env);
      }

      // Draft preview, rendered from D1 with the build's own templates.
      const preview = pathname.match(/^\/preview\/(\d+)\/?$/);
      if (preview) return await handlePreview(request, env, Number(preview[1]));

      // ---------------------------------------------------- admin
      if (pathname.startsWith('/api/admin/')) {
        return await handleAdminApi(request, env, ctx, pathname.replace('/api/admin', ''));
      }

      // The admin lives at /login-access, not /admin. WordPress's
      // wps-hide-login did the same thing on the old site: an obvious path
      // collects constant credential-stuffing traffic. /admin is NOT
      // redirected here -- that would hand the real path straight back.
      if (pathname === ADMIN_PATH) return Response.redirect(new URL(ADMIN_PATH + '/', url).toString(), 301);

      if (pathname.startsWith(ADMIN_PATH + '/')) {
        // Single-page app: every admin path serves the same shell, which then
        // checks the session itself. The API is what actually enforces auth.
        //
        // Static assets may ask for /admin/admin.css and /admin/admin.js by
        // their real paths; only unknown paths fall back to the shell.
        if (/\.[a-z0-9]+$/i.test(pathname)) {
          const file = await env.ASSETS.fetch(request);
          if (file.status !== 404) return withSecurity(file);
        }
        return await serveAdminShell(env, url, request);
      }

      // ---------------------------------------------------- feed
      // The generator writes /feed/index.xml; serve it at /feed/ too.
      if (pathname === '/feed' || pathname === '/feed/') {
        const res = await env.ASSETS.fetch(new Request(new URL('/feed/index.xml', url), request));
        return new Response(res.body, {
          status: res.status,
          headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=900' },
        });
      }

      // ---------------------------------------------------- legacy queries
      // These must be settled before the asset lookup: the path is "/", which
      // the asset server answers with the homepage, query string ignored.
      if (url.searchParams.has('s')) {
        const q = url.searchParams.get('s');
        return Response.redirect(new URL(`/search/?q=${encodeURIComponent(q)}`, url).toString(), 301);
      }
      if (url.searchParams.has('p') || url.searchParams.has('page_id')) {
        const id = url.searchParams.get('p') || url.searchParams.get('page_id');
        const row = await env.DB.prepare(
          'SELECT to_path, status FROM redirects WHERE from_path = ? LIMIT 1',
        ).bind(`/?p=${id}`).first();
        if (row) return Response.redirect(new URL(row.to_path, url).toString(), row.status || 301);
      }

      // ---------------------------------------------------- static assets
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return withSecurity(asset);

      // ---------------------------------------------------- redirects
      const target = await lookupRedirect(env, url);
      if (target) return Response.redirect(new URL(target.to_path, url).toString(), target.status || 301);

      // ---------------------------------------------------- 404
      const notFound = await env.ASSETS.fetch(new Request(new URL('/404.html', url), request));
      return new Response(notFound.body, {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8', ...securityHeaders() },
      });
    } catch (err) {
      console.error('worker error', pathname, err && err.stack);
      return new Response('Something went wrong.', {
        status: 500,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
  },
};

/**
 * Serve the admin shell for any /admin/* path.
 *
 * The asset server normalises "/admin/index.html" to "/admin/" with a 307, so
 * asking for the file by name and passing the status through is a redirect
 * loop. Ask for the directory, and follow one redirect if it still gives one.
 */
async function serveAdminShell(env, url, request) {
  let res = await env.ASSETS.fetch(new Request(new URL(ADMIN_PATH + '/', url), request));
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    res = await env.ASSETS.fetch(new Request(new URL(res.headers.get('location'), url), request));
  }
  return new Response(res.body, {
    status: res.status === 200 ? 200 : res.status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...securityHeaders({ 'cache-control': 'no-store' }),
    },
  });
}

function withSecurity(res) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(securityHeaders())) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

/**
 * Old WordPress URLs. Matched on the path, then on path + query, so that the
 * unpretty permalinks (`/?p=123`) stored in the table resolve too.
 */
async function lookupRedirect(env, url) {
  const candidates = [url.pathname];
  if (!url.pathname.endsWith('/')) candidates.push(url.pathname + '/');
  else candidates.push(url.pathname.replace(/\/$/, ''));

  const placeholders = candidates.map(() => '?').join(', ');
  const row = await env.DB.prepare(
    `SELECT to_path, status FROM redirects WHERE from_path IN (${placeholders}) LIMIT 1`,
  ).bind(...candidates).first();
  return row || null;
}

async function handleSubscribe(request, env) {
  const { verifyTurnstile } = await import('./lib/turnstile.js');
  const form = await request.formData().catch(() => null);
  if (!form) return bad('expected form data');

  const email = String(form.get('email') || '').trim().slice(0, 160).toLowerCase();
  // The footer form carries the same hidden field as the others; a bot that
  // fills every input is told it worked and nothing is stored.
  if (String(form.get('website') || '').trim()) return json({ message: 'Thanks \u2014 you are on the list.' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad('Please give a valid email address.');

  const turnstile = await verifyTurnstile(env, form.get('cf-turnstile-response'), request);
  if (!turnstile.ok) return bad('Could not verify you are human. Please try again.', 403);

  // Per-IP ceiling. With Turnstile configured this is a backstop; without it,
  // it is the only thing standing between a script and the list.
  const ip = request.headers.get('cf-connecting-ip') || '';
  const since = new Date(Date.now() - 10 * 60000).toISOString();
  const recent = await env.DB.prepare(
    'SELECT count(*) AS n FROM subscribers WHERE ip = ? AND created_at > ?',
  ).bind(ip, since).first();
  if ((recent?.n ?? 0) >= 3) return bad('That is a lot of sign-ups at once. Try again shortly.', 429);

  // Nothing here sends mail; the list is exported when a provider is chosen.
  // Signing up twice is not an error, and must not overwrite the first date.
  await env.DB.prepare(
    `INSERT INTO subscribers (email, created_at, ip) VALUES (?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET status = 'active'`,
  ).bind(email, new Date().toISOString(), ip).run();

  return json({ message: 'Thanks \u2014 you are on the list.' }, { status: 201 });
}
