// /api/admin/* — everything the dashboard talks to.
//
// Every route here requires a session; capability checks mirror the WordPress
// roles the users were migrated with.

import { json, bad, sameOrigin } from '../lib/respond.js';
import { currentUser, createSession, destroySession, sessionCookie, clearCookie, verifyPassword, can } from '../lib/auth.js';
import { queueRebuild, triggerDeploy } from '../lib/deploy.js';
import { bumpContentVersion, contentVersion } from './export.js';
import { turnstileConfigured } from '../lib/turnstile.js';
import { send as sendMail, mailConfigured } from '../lib/mail.js';

const nowIso = () => new Date().toISOString();
const slugify = (s) =>
  String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 90);

/** Strip tags and entities to make the FTS copy of a post body. */
const toText = (html) =>
  String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();

/**
 * Every write here can change what the build would render, and the build reads
 * /api/export.json, whose edge cache is keyed on `content_version`. Bumping it
 * in one place rather than in each handler is the only way this does not drift
 * out of date the next time a handler is added.
 */
export async function handleAdminApi(request, env, ctx, path) {
  const res = await route(request, env, ctx, path);
  const wrote = request.method !== 'GET' && res.status < 400
    && path !== '/login' && path !== '/logout';
  if (wrote) {
    const bump = bumpContentVersion(env);
    if (ctx && ctx.waitUntil) ctx.waitUntil(bump); else await bump;
  }
  return res;
}

async function route(request, env, ctx, path) {
  const url = new URL(request.url);
  const method = request.method;

  // ---------------------------------------------------------------- session
  if (path === '/login' && method === 'POST') return login(request, env);
  if (path === '/logout' && method === 'POST') {
    await destroySession(env, request);
    return json({ ok: true }, { headers: { 'set-cookie': clearCookie() } });
  }

  const user = await currentUser(env, request);
  if (!user) return bad('Not signed in', 401);

  if (path === '/me' && method === 'GET') return json({ user });

  // Everything past here changes state or reads private data.
  if (method !== 'GET' && !sameOrigin(request)) return bad('bad origin', 403);

  // ---------------------------------------------------------------- summary
  if (path === '/summary' && method === 'GET') {
    const [posts, pending, media, users] = await Promise.all([
      env.DB.prepare("SELECT count(*) n, sum(status='publish') pub, sum(status='draft') draft FROM posts WHERE type='post'").first(),
      env.DB.prepare("SELECT count(*) n FROM comments WHERE status='pending'").first(),
      env.DB.prepare('SELECT count(*) n FROM media').first(),
      env.DB.prepare('SELECT count(*) n FROM users').first(),
    ]);
    const queued = await env.DB.prepare('SELECT count(*) n FROM rebuild_queue WHERE done_at IS NULL').first();
    const messages = await env.DB.prepare("SELECT count(*) n FROM contact_messages WHERE status = 'new'").first();
    const subs = await env.DB.prepare("SELECT count(*) n FROM subscribers WHERE status = 'active'").first();
    const live = await liveBuild(env, url);
    const current = await contentVersion(env);
    return json({
      posts: posts?.n ?? 0, published: posts?.pub ?? 0, drafts: posts?.draft ?? 0,
      pendingComments: pending?.n ?? 0, media: media?.n ?? 0, users: users?.n ?? 0,
      queuedRebuilds: queued?.n ?? 0, newMessages: messages?.n ?? 0,
      subscribers: subs?.n ?? 0,
      // Shown as a banner: without a key the forms stay open but are defended
      // only by the honeypot and the per-IP limit, and the owner should know.
      turnstile: turnstileConfigured(env) ? 'on' : 'off',
      deployHook: describeHook(env.DEPLOY_HOOK_URL).looksLikeWorkersHook ? 'on' : 'off',
      mail: mailConfigured(env) ? 'on' : 'off',
      // What readers are actually being served, against what the database
      // holds. A hook that fires into a disconnected build project reports
      // success and changes nothing, so "it said it was rebuilding" is not
      // evidence of anything; this is.
      lastBuiltAt: live?.builtAt ?? null,
      liveContentVersion: live?.contentVersion ?? null,
      contentVersion: current,
      liveIsCurrent: !!live && live.contentVersion === current,
    });
  }

  // ---------------------------------------------------------------- posts
  if (path === '/posts' && method === 'GET') return listPosts(url, env);
  if (path === '/posts' && method === 'POST') return createPost(request, env, user);

  const postMatch = path.match(/^\/posts\/(\d+)$/);
  if (postMatch) {
    const id = Number(postMatch[1]);
    if (method === 'GET') return getPost(id, env);
    if (method === 'PUT') return updatePost(id, request, env, ctx, user);
    if (method === 'DELETE') return deletePost(id, env, ctx, user);
  }

  // ---------------------------------------------------------------- comments
  if (path === '/comments' && method === 'GET') {
    const status = url.searchParams.get('status') || 'pending';
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.post_id, c.author_name, c.author_email, c.content, c.status, c.created_at,
              p.title AS post_title, p.slug AS post_slug
         FROM comments c LEFT JOIN posts p ON p.id = c.post_id
        WHERE c.status = ?
        ORDER BY c.created_at DESC LIMIT 200`,
    ).bind(status).all();
    return json({ comments: results || [] });
  }

  const commentMatch = path.match(/^\/comments\/(\d+)$/);
  if (commentMatch && (method === 'PUT' || method === 'DELETE')) {
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
    const id = Number(commentMatch[1]);
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }
    const body = await request.json().catch(() => ({}));
    const status = String(body.status || '');
    if (!['approved', 'pending', 'spam', 'trash'].includes(status)) return bad('bad status');
    const row = await env.DB.prepare('SELECT post_id FROM comments WHERE id = ?').bind(id).first();
    await env.DB.prepare('UPDATE comments SET status = ? WHERE id = ?').bind(status, id).run();
    // Comments render client-side, so approving one needs no rebuild.
    return json({ ok: true, post_id: row?.post_id ?? null });
  }

  // ------------------------------------------------------- contact messages
  if (path === '/messages' && method === 'GET') {
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
    const status = url.searchParams.get('status') || 'new';
    const { results } = await env.DB.prepare(
      `SELECT id, name, email, message, created_at, emailed, status
         FROM contact_messages WHERE status = ?
        ORDER BY created_at DESC LIMIT 200`,
    ).bind(status).all();
    const counts = await env.DB.prepare(
      `SELECT status, count(*) AS n FROM contact_messages GROUP BY status`,
    ).all();
    return json({
      messages: results || [],
      counts: Object.fromEntries((counts.results || []).map((r) => [r.status, r.n])),
    });
  }

  const messageMatch = path.match(/^\/messages\/(\d+)$/);
  if (messageMatch) {
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
    const id = Number(messageMatch[1]);
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM contact_messages WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }
    if (method === 'PUT') {
      const body = await request.json().catch(() => ({}));
      if (!['new', 'read', 'archived'].includes(body.status)) return bad('bad status');
      await env.DB.prepare('UPDATE contact_messages SET status = ? WHERE id = ?').bind(body.status, id).run();
      return json({ ok: true });
    }
  }

  // ------------------------------------------------------------- mail test
  // Proof, not a setting. A key can be stored, valid, and still produce no
  // mail -- Brevo refuses a sender address that is not verified on the
  // account, and nothing in the contact flow would surface that: the message
  // is saved either way and `emailed` just stays 0. One button that sends a
  // real email and shows Brevo's own words is the shortest way to know.
  if (path === '/mail-test' && method === 'POST') {
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
    const to = await env.DB.prepare("SELECT value FROM settings WHERE key = 'admin_email'").first();
    if (!to?.value) return bad('No admin_email is set, so there is nowhere to send a test.');
    const at = nowIso();
    const result = await sendMail(env, {
      to: to.value,
      subject: 'Saharan Styles: test email',
      text: `This is a test from the Saharan Styles admin, sent at ${at}.\n\n`
        + 'If it arrived, the contact form will forward messages to this address.\n'
        + `Requested by ${user.display_name || user.login}.`,
    });
    if (!result.ok) return json({ ...result, error: result.reason }, { status: 502 });
    return json({ ok: true, to: to.value, id: result.id || null });
  }

  // ----------------------------------------------------------- subscribers
  // The newsletter has no provider yet, so the list lives here and leaves as a
  // CSV when one is chosen. Reader addresses, so the same capability as
  // moderating messages.
  if (path === '/subscribers' && method === 'GET') {
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
    const { results } = await env.DB.prepare(
      `SELECT id, email, created_at, status FROM subscribers
        ORDER BY created_at DESC LIMIT 2000`,
    ).all();
    const counts = await env.DB.prepare('SELECT status, count(*) AS n FROM subscribers GROUP BY status').all();
    return json({
      subscribers: results || [],
      counts: Object.fromEntries((counts.results || []).map((r) => [r.status, r.n])),
    });
  }

  if (path === '/subscribers.csv' && method === 'GET') {
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
    const { results } = await env.DB.prepare(
      `SELECT email, created_at FROM subscribers WHERE status = 'active' ORDER BY created_at`,
    ).all();
    // A leading =, +, - or @ in a cell is executed as a formula by Excel and
    // Sheets. The addresses come from a public form, so they are prefixed.
    const cell = (v) => {
      const t = String(v ?? '');
      return /^[=+\-@]/.test(t) ? `"'${t.replace(/"/g, '""')}"` : `"${t.replace(/"/g, '""')}"`;
    };
    const csv = ['email,subscribed_at', ...(results || []).map((r) => `${cell(r.email)},${cell(r.created_at)}`)].join('\r\n');
    return new Response(csv + '\r\n', {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="saharanstyles-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`,
        'cache-control': 'no-store',
      },
    });
  }

  const subMatch = path.match(/^\/subscribers\/(\d+)$/);
  if (subMatch) {
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
    const id = Number(subMatch[1]);
    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM subscribers WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }
    if (method === 'PUT') {
      const body = await request.json().catch(() => ({}));
      if (!['active', 'unsubscribed'].includes(body.status)) return bad('bad status');
      await env.DB.prepare('UPDATE subscribers SET status = ? WHERE id = ?').bind(body.status, id).run();
      return json({ ok: true });
    }
  }

  // ---------------------------------------------------------------- media
  if (path === '/media' && method === 'GET') {
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const per = 60;
    const { results } = await env.DB.prepare(
      `SELECT id, r2_key, filename, mime_type, width, height, filesize, alt, uploaded_at
         FROM media ORDER BY uploaded_at DESC, id DESC LIMIT ? OFFSET ?`,
    ).bind(per, (page - 1) * per).all();
    const total = await env.DB.prepare('SELECT count(*) n FROM media').first();
    return json({ media: results || [], page, pages: Math.ceil((total?.n ?? 0) / per) });
  }

  if (path === '/media' && method === 'POST') return uploadMedia(request, env, user);

  const mediaMatch = path.match(/^\/media\/(\d+)$/);
  if (mediaMatch && method === 'PUT') {
    const body = await request.json().catch(() => ({}));
    await env.DB.prepare('UPDATE media SET alt = ?, title = ? WHERE id = ?')
      .bind(String(body.alt ?? '').slice(0, 300), String(body.title ?? '').slice(0, 300), Number(mediaMatch[1])).run();
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- terms
  if (path === '/terms' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.taxonomy, t.slug, t.name, t.description,
              (SELECT count(*) FROM post_terms pt JOIN posts p ON p.id = pt.post_id
                WHERE pt.term_id = t.id AND p.status = 'publish') AS count
         FROM terms t ORDER BY t.taxonomy, t.name`,
    ).all();
    return json({ terms: results || [] });
  }

  if (path === '/terms' && method === 'POST') {
    if (!can(user, 'write')) return bad('Not allowed', 403);
    const body = await request.json().catch(() => ({}));
    const taxonomy = body.taxonomy === 'post_tag' ? 'post_tag' : 'category';
    const name = String(body.name || '').trim().slice(0, 120);
    if (!name) return bad('Name required');
    const slug = slugify(body.slug || name) || `term-${Date.now()}`;
    const exists = await env.DB.prepare('SELECT id FROM terms WHERE taxonomy = ? AND slug = ?').bind(taxonomy, slug).first();
    if (exists) return bad('A term with that slug already exists');
    const res = await env.DB.prepare(
      'INSERT INTO terms (taxonomy, slug, name, description) VALUES (?, ?, ?, ?) RETURNING id',
    ).bind(taxonomy, slug, name, String(body.description || '').slice(0, 1000)).first();
    return json({ ok: true, id: res?.id }, { status: 201 });
  }

  const termMatch = path.match(/^\/terms\/(\d+)$/);
  if (termMatch && method === 'DELETE') {
    if (!can(user, 'publish')) return bad('Not allowed', 403);
    await env.DB.prepare('DELETE FROM terms WHERE id = ?').bind(Number(termMatch[1])).run();
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- users
  if (path === '/users' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.login, u.slug, u.display_name, u.email, u.role, u.role_title,
              u.avatar_media_id, m.r2_key AS avatar_key,
              (u.password_hash IS NOT NULL) AS can_sign_in,
              (SELECT count(*) FROM posts p WHERE p.author_id = u.id AND p.type='post') AS posts
         FROM users u LEFT JOIN media m ON m.id = u.avatar_media_id
        ORDER BY u.display_name`,
    ).all();
    return json({ users: results || [] });
  }

  const userMatch = path.match(/^\/users\/(\d+)$/);
  if (userMatch && method === 'PUT') {
    const id = Number(userMatch[1]);
    const body = await request.json().catch(() => ({}));
    const sets = [];
    const binds = [];

    // The role itself is an admin-only change; a profile is not.
    if (body.role !== undefined) {
      if (!can(user, 'manageUsers')) return bad('Not allowed', 403);
      if (!['admin', 'editor', 'author', 'subscriber'].includes(body.role)) return bad('bad role');
      if (id === user.id && body.role !== 'admin') return bad('You cannot remove your own admin role', 400);
      sets.push('role = ?'); binds.push(body.role);
    }

    // Anyone who can write may set their own byline; editors may set anyone's.
    const ownProfile = id === user.id;
    if (body.role_title !== undefined || body.avatar_media_id !== undefined) {
      if (!ownProfile && !can(user, 'moderate')) return bad('You can only edit your own profile.', 403);
    }
    if (body.role_title !== undefined) {
      sets.push('role_title = ?');
      binds.push(String(body.role_title).trim().slice(0, 120) || null);
    }
    if (body.avatar_media_id !== undefined) {
      const mediaId = body.avatar_media_id === null ? null : Number(body.avatar_media_id);
      if (mediaId !== null) {
        const hit = await env.DB.prepare('SELECT id FROM media WHERE id = ?').bind(mediaId).first();
        if (!hit) return bad('That image is not in the media library.', 400);
      }
      sets.push('avatar_media_id = ?'); binds.push(mediaId);
    }

    if (!sets.length) return bad('Nothing to change');
    await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, id).run();
    // The byline and portrait appear on every post by this author.
    await queueAuthorRebuild(env, id);
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- deploy
  if (path === '/deploy' && method === 'POST') {
    if (!can(user, 'deploy')) return bad('Not allowed', 403);
    const result = await triggerDeploy(env);
    // api() in the dashboard throws on a non-2xx and reads `error`, so the
    // reason has to live there or the UI shows a bare "Request failed (502)".
    return json(result.ok ? result : { ...result, error: result.reason },
                { status: result.ok ? 202 : 502 });
  }

  if (path === '/deploy' && method === 'GET') {
    const { results } = await env.DB.prepare(
      'SELECT path, reason, queued_at, done_at FROM rebuild_queue ORDER BY id DESC LIMIT 50',
    ).all();
    return json({
      queue: results || [],
      configured: !!env.DEPLOY_HOOK_URL,
      // Shape only, never the value: the id in the path IS the credential.
      // Enough to tell "pasted the wrong thing" from "paste did not land".
      hook: describeHook(env.DEPLOY_HOOK_URL),
    });
  }

  return bad('Not found', 404);
}

/**
 * Read the build stamp out of the deployed static site. Served by Static
 * Assets from the same deployment the reader gets, so it says what is live
 * rather than what the database thinks should be.
 */
async function liveBuild(env, url) {
  try {
    const res = await env.ASSETS.fetch(new Request(new URL('/build-info.json', url)));
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;   // older deployment, built before this file existed
  }
}

/**
 * Describe the stored hook without disclosing it. A Workers Builds hook is
 * https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/<id>, and
 * the id is the credential, so only the shape is reported.
 */
function describeHook(value) {
  if (!value) return { set: false };
  const raw = String(value);
  const out = {
    set: true,
    length: raw.length,
    trimmedLength: raw.trim().length,
    hasWhitespace: /\s/.test(raw),
    looksTruncated: raw.trim().length < 40,
  };
  try {
    const u = new URL(raw.trim());
    out.parses = true;
    out.scheme = u.protocol.replace(':', '');
    out.host = u.hostname;                       // api.cloudflare.com is not secret
    out.pathShape = u.pathname.replace(/[0-9a-f]{8,}/gi, '<id>');
    out.looksLikeWorkersHook = u.hostname === 'api.cloudflare.com'
      && u.pathname.includes('/workers/builds/deploy_hooks/');
  } catch {
    out.parses = false;
    out.startsWith = raw.trim().slice(0, 8).replace(/[^a-zA-Z:/.-]/g, '?');
  }
  return out;
}

/** A changed byline or portrait restates every page that shows this author. */
async function queueAuthorRebuild(env, authorId) {
  const author = await env.DB.prepare('SELECT slug FROM users WHERE id = ?').bind(authorId).first();
  const { results } = await env.DB.prepare(
    `SELECT slug FROM posts WHERE author_id = ? AND status = 'publish' AND type = 'post'`,
  ).bind(authorId).all();
  const paths = ['/', '/all/', ...(author?.slug ? [`/author/${author.slug}/`] : []),
    ...(results || []).map((r) => `/${r.slug}/`)];
  const at = new Date().toISOString();
  const stmt = env.DB.prepare('INSERT INTO rebuild_queue (path, reason, queued_at) VALUES (?, ?, ?)');
  await env.DB.batch(paths.map((p) => stmt.bind(p, `author ${authorId} profile`, at)));
}

// ------------------------------------------------------------------ login
async function login(request, env) {
  if (!sameOrigin(request)) return bad('bad origin', 403);
  const body = await request.json().catch(() => ({}));
  const login = String(body.login || '').trim().slice(0, 80);
  const password = String(body.password || '');
  if (!login || !password) return bad('Enter your username and password.');

  // Two migrated accounts share one email address, so "login OR email" can
  // match either row. Prefer an exact username, then an account that actually
  // has a password, so signing in by email cannot land on the wrong one.
  const row = await env.DB.prepare(
    `SELECT id, login, slug, display_name, email, role, password_hash
       FROM users
      WHERE login = ?1 OR email = ?1
      ORDER BY (login = ?1) DESC, (password_hash IS NOT NULL) DESC, id ASC
      LIMIT 1`,
  ).bind(login).first();

  // Always run a verification so a missing user and a wrong password cost the
  // same time and cannot be told apart.
  const ok = await verifyPassword(password, row?.password_hash || 'pbkdf2$210000$00$00');
  if (!row || !ok) return bad('That username or password is not right.', 401);
  if (row.role === 'subscriber') return bad('That account cannot sign in here.', 403);

  const { token, expires } = await createSession(env, row, request);
  const { password_hash, ...safe } = row;
  return json({ user: safe }, { headers: { 'set-cookie': sessionCookie(token, expires) } });
}

// ------------------------------------------------------------------ posts
async function listPosts(url, env) {
  const status = url.searchParams.get('status');
  const type = url.searchParams.get('type') || 'post';
  const q = (url.searchParams.get('q') || '').trim();
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const per = 25;

  const where = ['p.type = ?'];
  const binds = [type];
  if (status && status !== 'all') { where.push('p.status = ?'); binds.push(status); }
  if (q) { where.push('p.title LIKE ?'); binds.push(`%${q}%`); }

  const { results } = await env.DB.prepare(
    `SELECT p.id, p.slug, p.title, p.status, p.published_at, p.updated_at,
            u.display_name AS author_name,
            (SELECT count(*) FROM comments c WHERE c.post_id = p.id AND c.status='pending') AS pending_comments,
            (SELECT group_concat(t.name, ', ') FROM post_terms pt JOIN terms t ON t.id = pt.term_id
              WHERE pt.post_id = p.id AND t.taxonomy='category') AS categories
       FROM posts p LEFT JOIN users u ON u.id = p.author_id
      WHERE ${where.join(' AND ')}
      ORDER BY COALESCE(p.published_at, p.updated_at) DESC
      LIMIT ? OFFSET ?`,
  ).bind(...binds, per, (page - 1) * per).all();

  const total = await env.DB.prepare(
    `SELECT count(*) n FROM posts p WHERE ${where.join(' AND ')}`,
  ).bind(...binds).first();

  return json({ posts: results || [], page, pages: Math.max(1, Math.ceil((total?.n ?? 0) / per)) });
}

async function getPost(id, env) {
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!post) return bad('Not found', 404);
  const { results: terms } = await env.DB.prepare(
    'SELECT t.id, t.taxonomy, t.name FROM post_terms pt JOIN terms t ON t.id = pt.term_id WHERE pt.post_id = ?',
  ).bind(id).all();
  const image = post.featured_media_id
    ? await env.DB.prepare('SELECT id, r2_key, alt FROM media WHERE id = ?').bind(post.featured_media_id).first()
    : null;
  return json({ post, terms: terms || [], featured: image });
}

async function createPost(request, env, user) {
  if (!can(user, 'write')) return bad('Not allowed', 403);
  const body = await request.json().catch(() => ({}));
  const title = String(body.title || 'Untitled').slice(0, 300);
  const slug = await uniqueSlug(env, slugify(body.slug || title) || `post-${Date.now()}`, body.type || 'post');
  const res = await env.DB.prepare(
    `INSERT INTO posts (type, slug, title, excerpt, content_html, content_text, status, author_id, comments_open, published_at, updated_at)
     VALUES (?, ?, ?, '', '', '', 'draft', ?, 1, NULL, ?) RETURNING id`,
  ).bind(body.type === 'page' ? 'page' : 'post', slug, title, user.id, nowIso()).first();
  return json({ ok: true, id: res?.id }, { status: 201 });
}

async function uniqueSlug(env, base, type, ignoreId = 0) {
  let slug = base, n = 2;
  for (;;) {
    const clash = await env.DB.prepare('SELECT id FROM posts WHERE type = ? AND slug = ? AND id <> ?')
      .bind(type, slug, ignoreId).first();
    if (!clash) return slug;
    slug = `${base}-${n++}`;
  }
}

async function updatePost(id, request, env, ctx, user) {
  if (!can(user, 'write')) return bad('Not allowed', 403);
  const existing = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!existing) return bad('Not found', 404);
  if (existing.author_id !== user.id && !can(user, 'publish')) return bad('You can only edit your own posts.', 403);

  const body = await request.json().catch(() => ({}));
  const wantsPublish = body.status === 'publish';
  if (wantsPublish && !can(user, 'publish')) return bad('You do not have permission to publish.', 403);

  const title = String(body.title ?? existing.title).slice(0, 300);
  const html = String(body.content_html ?? existing.content_html);
  const status = ['publish', 'draft', 'pending', 'private'].includes(body.status) ? body.status : existing.status;
  const slug = body.slug !== undefined
    ? await uniqueSlug(env, slugify(body.slug) || existing.slug, existing.type, id)
    : existing.slug;

  const publishedAt = status === 'publish' ? (existing.published_at || nowIso()) : existing.published_at;

  await env.DB.prepare(
    `UPDATE posts SET title = ?, slug = ?, excerpt = ?, content_html = ?, content_text = ?,
            status = ?, featured_media_id = ?, primary_category_id = ?, comments_open = ?,
            seo_title = ?, seo_description = ?, published_at = ?, updated_at = ?
      WHERE id = ?`,
  ).bind(
    title, slug,
    String(body.excerpt ?? existing.excerpt ?? '').slice(0, 600),
    html, toText(html), status,
    body.featured_media_id ?? existing.featured_media_id,
    body.primary_category_id ?? existing.primary_category_id,
    body.comments_open === undefined ? existing.comments_open : (body.comments_open ? 1 : 0),
    body.seo_title ?? existing.seo_title,
    body.seo_description ?? existing.seo_description,
    publishedAt, nowIso(), id,
  ).run();

  if (Array.isArray(body.term_ids)) {
    const wanted = [...new Set(body.term_ids.map(Number).filter(Number.isInteger))].slice(0, 40);
    // Check the ids exist first: an unknown one would otherwise fail the
    // foreign key and surface as a 500 rather than a useful message.
    let valid = [];
    if (wanted.length) {
      const { results } = await env.DB.prepare(
        `SELECT id FROM terms WHERE id IN (${wanted.map(() => '?').join(', ')})`,
      ).bind(...wanted).all();
      valid = (results || []).map((r) => r.id);
    }
    const unknown = wanted.filter((t) => !valid.includes(t));
    if (unknown.length) return bad(`Unknown category or tag: ${unknown.join(', ')}`, 400);

    await env.DB.prepare('DELETE FROM post_terms WHERE post_id = ?').bind(id).run();
    for (const termId of valid) {
      await env.DB.prepare('INSERT OR IGNORE INTO post_terms (post_id, term_id) VALUES (?, ?)')
        .bind(id, termId).run();
    }
  }

  // Queue only the paths this change can affect, then fire the deploy hook.
  const affected = await queueRebuild(env, { ...existing, slug, status }, body);
  let deploy = { ok: false, reason: 'not-requested' };
  if (body.deploy !== false && (status === 'publish' || existing.status === 'publish')) {
    deploy = await triggerDeploy(env);
  }

  return json({ ok: true, slug, status, rebuild: affected, deploy });
}

async function deletePost(id, env, ctx, user) {
  if (!can(user, 'publish')) return bad('Not allowed', 403);
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!post) return bad('Not found', 404);
  await env.DB.prepare("UPDATE posts SET status = 'trash', updated_at = ? WHERE id = ?").bind(nowIso(), id).run();
  await queueRebuild(env, post, { status: 'trash' });
  return json({ ok: true });
}

// ------------------------------------------------------------------ media
const UPLOAD_TYPES = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/avif': 'avif', 'application/pdf': 'pdf',
};
const MAX_UPLOAD = 25 * 1024 * 1024;

async function uploadMedia(request, env, user) {
  if (!can(user, 'upload')) return bad('Not allowed', 403);
  const form = await request.formData().catch(() => null);
  const file = form && form.get('file');
  if (!file || typeof file === 'string') return bad('No file received');
  if (file.size > MAX_UPLOAD) return bad('That file is larger than 25 MB.', 413);

  // SVG is intentionally not accepted: the old library holds 23 of them from
  // Elementor, but accepting new ones means accepting active content.
  const ext = UPLOAD_TYPES[file.type];
  if (!ext) return bad('That file type is not allowed. Use JPEG, PNG, GIF, WebP, AVIF or PDF.', 415);

  const now = new Date();
  const stem = slugify(String(file.name || 'upload').replace(/\.[^.]+$/, '')) || 'upload';
  const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${stem}-${Date.now().toString(36)}.${ext}`;

  const bytes = await file.arrayBuffer();
  await env.MEDIA.put(key, bytes, {
    httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' },
  });

  const dims = imageSize(new Uint8Array(bytes));
  const res = await env.DB.prepare(
    `INSERT INTO media (r2_key, filename, mime_type, width, height, filesize, alt, sizes, uploaded_at, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, '', '{}', ?, ?) RETURNING id`,
  ).bind(key, key.split('/').pop(), file.type, dims.width, dims.height, file.size, nowIso(), user.id).first();

  return json({ ok: true, id: res?.id, key, url: `/media/${key}`, width: dims.width, height: dims.height }, { status: 201 });
}

/** Dimensions from the file header; no image library in the Worker. */
function imageSize(b) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return { width: view.getUint32(16), height: view.getUint32(20) };
    if (b[0] === 0x47 && b[1] === 0x49) return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      let p = 2;
      while (p + 9 < b.length) {
        if (b[p] !== 0xff) { p++; continue; }
        const m = b[p + 1];
        if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
        const len = view.getUint16(p + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return { width: view.getUint16(p + 7), height: view.getUint16(p + 5) };
        }
        p += 2 + len;
      }
    }
  } catch { /* fall through */ }
  return { width: null, height: null };
}
