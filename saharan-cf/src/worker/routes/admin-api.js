// /api/admin/* — everything the dashboard talks to.
//
// Every route here requires a session; capability checks mirror the WordPress
// roles the users were migrated with.

import { json, bad, sameOrigin } from '../lib/respond.js';
import { currentUser, currentSessionId, createSession, destroySession, sessionCookie, clearCookie, verifyPassword, hashPassword, generatePassword, can } from '../lib/auth.js';
import { queueRebuild, triggerDeploy } from '../lib/deploy.js';
import { bumpContentVersion, contentVersion } from './export.js';
import { turnstileConfigured } from '../lib/turnstile.js';
import { send as sendMail, mailConfigured } from '../lib/mail.js';
import { requestReset, checkReset, performReset } from './password-reset.js';

const nowIso = () => new Date().toISOString();

/**
 * Authors see their own work and nothing else.
 *
 * `publish` is the dividing line, not the role name: editors and admins hold
 * it, authors do not. Expressed once here so a new endpoint cannot quietly
 * decide for itself -- which is how every read route in this file ended up
 * unguarded in the first place.
 */
const ownOnly = (user) => !can(user, 'publish');

/** Is this post theirs, or are they senior enough for it not to matter? */
async function mayTouchPost(env, postId, user) {
  if (!ownOnly(user)) return true;
  const row = await env.DB.prepare('SELECT author_id FROM posts WHERE id = ?').bind(postId).first();
  return !!row && row.author_id === user.id;
}

/** The same question for an upload. */
async function mayTouchMedia(env, mediaId, user) {
  if (!ownOnly(user)) return true;
  const row = await env.DB.prepare('SELECT uploaded_by FROM media WHERE id = ?').bind(mediaId).first();
  return !!row && row.uploaded_by === user.id;
}

/** An ISO timestamp, or null. Anything unparseable is treated as "clear it". */
function isoOrNull(value) {
  if (value === null || value === '' || value === undefined) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * What the Settings screen may write, and how to check it.
 *
 * `settings` is a key-value table shared with machinery -- content_version
 * lives there, and the newsletter list used to -- so the screen works from
 * an allow-list rather than offering the table.
 */
const EDITABLE_SETTINGS = {
  site_title: { label: 'Site title', fallback: 'saharanstyles',
    check: (v) => (String(v).trim() ? null : 'cannot be empty') },
  site_description: { label: 'Tagline', type: 'textarea',
    hint: 'Used as the description search engines show.' },
  posts_per_page: { label: 'Posts per page', fallback: '10',
    hint: 'How many stories an archive page lists before paginating.',
    check: (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 50 ? null : 'must be a whole number from 1 to 50') },
  admin_email: { label: 'Admin email',
    hint: 'Where contact-form messages are forwarded.',
    check: (v) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v)) ? null : 'does not look like an email address') },
  mail_from: { label: 'Send mail as',
    hint: 'Must be a verified sender in Brevo, or mail is refused.',
    check: (v) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v)) ? null : 'does not look like an email address') },
  mail_from_name: { label: 'Sender name' },
  seo_title_template: { label: 'Title template', fallback: '%title% | %sitename%',
    hint: 'Uses %title% and %sitename%.' },
  nav_items: { label: 'Navigation menu', type: 'textarea', fallback: '',
    hint: 'One per line, as "Label = /path/". Leave blank for the default sections.',
    check: (v) => {
      for (const line of String(v).split('\n').map((l) => l.trim()).filter(Boolean)) {
        if (!/^[^=]+=\s*\/\S*$/.test(line)) return `"${line.slice(0, 40)}" is not "Label = /path/"`;
      }
      return null;
    } },
};

// Enough history to undo a bad afternoon, not so much that the table outgrows
// the writing in it -- which is exactly what WordPress's unbounded revisions
// do to wp_posts.
const REVISION_LIMIT = 20;

/** Snapshot a post as it was, before it is overwritten. */
async function saveRevision(env, before, user) {
  if (!before) return;
  await env.DB.prepare(
    `INSERT INTO post_revisions (post_id, title, content_html, excerpt, status, author_id, saved_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    before.id, before.title, before.content_html, before.excerpt ?? null,
    before.status, before.author_id ?? null, user?.id ?? null, nowIso(),
  ).run();

  await env.DB.prepare(
    `DELETE FROM post_revisions WHERE post_id = ? AND id NOT IN (
       SELECT id FROM post_revisions WHERE post_id = ? ORDER BY id DESC LIMIT ?)`,
  ).bind(before.id, before.id, REVISION_LIMIT).run();
}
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
  // The session and password-reset routes change no published content, so
  // they must not invalidate the export cache the build reads.
  const NO_CONTENT_CHANGE = new Set(['/login', '/logout', '/forgot', '/reset', '/reset/check']);
  const wrote = request.method !== 'GET' && res.status < 400 && !NO_CONTENT_CHANGE.has(path);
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
  // Signed out by definition -- these three are the way back in, so they sit
  // above the currentUser() gate below.
  if (path === '/forgot' && method === 'POST') return requestReset(request, env);
  if (path === '/reset/check' && method === 'POST') return checkReset(request, env);
  if (path === '/reset' && method === 'POST') return performReset(request, env);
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
    // An author's dashboard is about their own desk: their posts, their
    // drafts, comments waiting on their stories. Site-wide figures would be
    // both useless to them and more than they should see.
    const mine = ownOnly(user);
    const [posts, pending, media, users] = await Promise.all([
      mine
        ? env.DB.prepare("SELECT count(*) n, sum(status='publish') pub, sum(status='draft') draft FROM posts WHERE type='post' AND author_id = ?").bind(user.id).first()
        : env.DB.prepare("SELECT count(*) n, sum(status='publish') pub, sum(status='draft') draft FROM posts WHERE type='post'").first(),
      mine
        ? env.DB.prepare("SELECT count(*) n FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.status='pending' AND p.author_id = ?").bind(user.id).first()
        : env.DB.prepare("SELECT count(*) n FROM comments WHERE status='pending'").first(),
      mine
        ? env.DB.prepare('SELECT count(*) n FROM media WHERE uploaded_by = ?').bind(user.id).first()
        : env.DB.prepare('SELECT count(*) n FROM media').first(),
      env.DB.prepare('SELECT count(*) n FROM users').first(),
    ]);
    const queued = await env.DB.prepare('SELECT count(*) n FROM rebuild_queue WHERE done_at IS NULL').first();
    const messages = await env.DB.prepare("SELECT count(*) n FROM contact_messages WHERE status = 'new'").first();
    const subs = await env.DB.prepare("SELECT count(*) n FROM subscribers WHERE status = 'active'").first();
    // A schedule whose time has passed and which is still sitting there means
    // the cron is not running. Nothing else would ever say so: the post just
    // quietly never appears.
    const overdue = await env.DB.prepare(
      "SELECT count(*) n FROM posts WHERE publish_at IS NOT NULL AND publish_at <= ? AND status <> 'trash'",
    ).bind(new Date(Date.now() - 30 * 60000).toISOString()).first();
    const live = await liveBuild(env, url);
    const current = await contentVersion(env);
    // Everything past the author's own desk is withheld rather than zeroed:
    // the dashboard checks for the key, so absent means "not your business"
    // and 0 would have meant "none", which is a different statement.
    if (mine) {
      return json({
        scope: 'own',
        posts: posts?.n ?? 0, published: posts?.pub ?? 0, drafts: posts?.draft ?? 0,
        pendingComments: pending?.n ?? 0, media: media?.n ?? 0,
      });
    }

    return json({
      scope: 'all',
      posts: posts?.n ?? 0, published: posts?.pub ?? 0, drafts: posts?.draft ?? 0,
      pendingComments: pending?.n ?? 0, media: media?.n ?? 0, users: users?.n ?? 0,
      queuedRebuilds: queued?.n ?? 0, newMessages: messages?.n ?? 0,
      subscribers: subs?.n ?? 0,
      // Shown as a banner: without a key the forms stay open but are defended
      // only by the honeypot and the per-IP limit, and the owner should know.
      turnstile: turnstileConfigured(env) ? 'on' : 'off',
      deployHook: describeHook(env.DEPLOY_HOOK_URL).looksLikeWorkersHook ? 'on' : 'off',
      mail: mailConfigured(env) ? 'on' : 'off',
      overdueScheduled: overdue?.n ?? 0,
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
  if (path === '/posts' && method === 'GET') return listPosts(url, env, user);
  if (path === '/posts' && method === 'POST') return createPost(request, env, user);

  const postMatch = path.match(/^\/posts\/(\d+)$/);
  if (postMatch) {
    const id = Number(postMatch[1]);
    if (method === 'GET') return getPost(id, env, user);
    if (method === 'PUT') return updatePost(id, request, env, ctx, user);
    // Two steps, as in WordPress: DELETE moves to the trash, and only a
    // second DELETE with ?permanent=1 destroys it. Nothing a publisher can
    // click once takes the words away for good.
    if (method === 'DELETE') {
      return url.searchParams.get('permanent') === '1'
        ? purgePost(id, env, ctx, user)
        : deletePost(id, env, ctx, user);
    }
  }

  const revisionsMatch = path.match(/^\/posts\/(\d+)\/revisions$/);
  if (revisionsMatch && method === 'GET') {
    if (!can(user, 'write')) return bad('Not allowed', 403);
    // Revisions hold earlier drafts of the post, so they need the same
    // ownership check the post itself gets.
    if (!await mayTouchPost(env, Number(revisionsMatch[1]), user)) return bad('Not found', 404);
    const { results } = await env.DB.prepare(
      `SELECT r.id, r.title, r.status, r.created_at, length(r.content_html) AS size,
              u.display_name AS saved_by_name
         FROM post_revisions r LEFT JOIN users u ON u.id = r.saved_by
        WHERE r.post_id = ? ORDER BY r.id DESC`,
    ).bind(Number(revisionsMatch[1])).all();
    return json({ revisions: results || [], limit: REVISION_LIMIT });
  }

  const revisionRestore = path.match(/^\/posts\/(\d+)\/revisions\/(\d+)$/);
  if (revisionRestore && method === 'POST') {
    if (!can(user, 'write')) return bad('Not allowed', 403);
    const postId = Number(revisionRestore[1]);
    if (!await mayTouchPost(env, postId, user)) return bad('Not found', 404);
    const rev = await env.DB.prepare('SELECT * FROM post_revisions WHERE id = ? AND post_id = ?')
      .bind(Number(revisionRestore[2]), postId).first();
    if (!rev) return bad('Not found', 404);
    const current = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(postId).first();
    if (!current) return bad('Not found', 404);

    // Restoring is itself a change worth being able to undo.
    await saveRevision(env, current, user);
    await env.DB.prepare(
      'UPDATE posts SET title = ?, content_html = ?, content_text = ?, excerpt = ?, updated_at = ? WHERE id = ?',
    ).bind(rev.title, rev.content_html, toText(rev.content_html), rev.excerpt, nowIso(), postId).run();

    // Status is deliberately not restored: bringing a post back from an older
    // draft should not quietly unpublish the live one.
    const deploy = current.status === 'publish' ? await triggerDeploy(env) : { ok: false, reason: 'not published' };
    return json({ ok: true, restored: rev.created_at, deploy });
  }

  const restoreMatch = path.match(/^\/posts\/(\d+)\/restore$/);
  if (restoreMatch && method === 'POST') return restorePost(Number(restoreMatch[1]), env, ctx, user);

  // ---------------------------------------------------------------- comments
  if (path === '/comments' && method === 'GET') {
    // Comment rows carry the commenter's email address.
    if (!can(user, 'moderate')) return bad('Not allowed', 403);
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

  // ---------------------------------------------------------------- settings
  // An allow-list, not the whole table: `settings` also holds
  // content_version, which the export cache keys on, and nothing good comes
  // of letting that be typed into by hand.
  if (path === '/settings' && (method === 'GET' || method === 'PUT')) {
    if (!can(user, 'manageSettings')) return bad('Not allowed', 403);

    if (method === 'PUT') {
      const body = await request.json().catch(() => ({}));
      const writes = [];
      for (const [key, spec] of Object.entries(EDITABLE_SETTINGS)) {
        if (body[key] === undefined) continue;
        const problem = spec.check?.(body[key]);
        if (problem) return bad(`${spec.label}: ${problem}`);
        writes.push([key, String(body[key] ?? '')]);
      }
      if (!writes.length) return bad('Nothing to change.');
      const stmt = env.DB.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      );
      await env.DB.batch(writes.map(([k, v]) => stmt.bind(k, v)));
      // Titles, the menu and posts-per-page are all rendered into pages.
      const deploy = await triggerDeploy(env);
      return json({ ok: true, changed: writes.map(([k]) => k), deploy });
    }

    const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
    const have = Object.fromEntries((results || []).map((r) => [r.key, r.value]));
    return json({
      settings: Object.fromEntries(
        Object.entries(EDITABLE_SETTINGS).map(([k, spec]) => [k, have[k] ?? spec.fallback ?? '']),
      ),
      fields: Object.entries(EDITABLE_SETTINGS).map(([k, spec]) => ({ key: k, label: spec.label, hint: spec.hint, type: spec.type || 'text' })),
    });
  }

  // ------------------------------------------------------------ own password
  // Separate from the admin reset: this one needs the current password, so a
  // walked-away-from session cannot be used to lock the owner out.
  if (path === '/me/password' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const current = String(body.current ?? '');
    const next = String(body.next ?? '');
    if (next.length < 12) return bad('Use at least 12 characters.');

    const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
    if (!row?.password_hash) return bad('Your account has no password yet; an administrator sets the first one.', 409);
    if (!await verifyPassword(current, row.password_hash)) return bad('That is not your current password.', 403);

    await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
      .bind(await hashPassword(next), user.id).run();
    // Every other session, but not this one.
    const keep = await currentSessionId(env, request);
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').bind(user.id, keep ?? '').run();
    return json({ ok: true });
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
    // The library is shared, deliberately. A newsroom's pictures are supplied
    // by whoever has them -- a picture desk, an editor, another writer -- so a
    // library scoped to your own uploads would leave an author unable to
    // illustrate their own piece. What stays scoped is *changing* a file:
    // renaming or deleting someone else's upload still needs `publish`.
    const { results } = await env.DB.prepare(
      `SELECT id, r2_key, filename, mime_type, width, height, filesize, alt, uploaded_at, uploaded_by
         FROM media ORDER BY uploaded_at DESC, id DESC LIMIT ? OFFSET ?`,
    ).bind(per, (page - 1) * per).all();
    const total = await env.DB.prepare('SELECT count(*) n FROM media').first();
    return json({
      media: results || [], page, pages: Math.ceil((total?.n ?? 0) / per),
      scope: 'all', mayEditAll: !ownOnly(user), me: user.id,
    });
  }

  if (path === '/media' && method === 'POST') return uploadMedia(request, env, user);

  const mediaMatch = path.match(/^\/media\/(\d+)$/);
  if (mediaMatch && method === 'DELETE') {
    return deleteMedia(Number(mediaMatch[1]), url, env, ctx, user);
  }
  if (mediaMatch && method === 'PUT') {
    if (!await mayTouchMedia(env, Number(mediaMatch[1]), user)) {
      return bad('That file was added by someone else. Ask an editor to change it.', 403);
    }
    const body = await request.json().catch(() => ({}));
    await env.DB.prepare('UPDATE media SET alt = ?, title = ? WHERE id = ?')
      .bind(String(body.alt ?? '').slice(0, 300), String(body.title ?? '').slice(0, 300), Number(mediaMatch[1])).run();
    return json({ ok: true });
  }

  // ---------------------------------------------------------------- terms
  // Deliberately open to any signed-in user: the editor sidebar needs the
  // category and tag names to put a post in one. Only the management screen
  // is hidden from authors, not the list itself.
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
    // As in WordPress: a tag is a keyword anyone writing may coin, a category
    // is a section of the publication. Inventing a section changes the nav and
    // the archives, so it stays with `publish`.
    if (taxonomy === 'category' && !can(user, 'publish')) {
      return bad('Only an editor can add a category.', 403);
    }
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
    const termId = Number(termMatch[1]);
    const term = await env.DB.prepare('SELECT * FROM terms WHERE id = ?').bind(termId).first();
    if (!term) return bad('Not found', 404);
    // WordPress will not let you delete the default category either: every
    // post has to be able to fall back to something.
    if (term.taxonomy === 'category' && term.slug === 'uncategorized') {
      return bad('Uncategorized is the fallback category and cannot be deleted.', 409);
    }

    const affected = await env.DB.prepare(
      `SELECT count(*) n, sum(p.status = 'publish') pub FROM post_terms pt
         JOIN posts p ON p.id = pt.post_id WHERE pt.term_id = ?`,
    ).bind(termId).first();

    // post_terms is ON DELETE CASCADE, so the labels go with the term.
    await env.DB.prepare('DELETE FROM terms WHERE id = ?').bind(termId).run();

    // A post with no category at all renders without its section strip and
    // drops out of every archive, so anything left bare gets the fallback.
    let rehomed = 0;
    if (term.taxonomy === 'category') {
      const fallback = await env.DB.prepare(
        "SELECT id FROM terms WHERE taxonomy = 'category' AND slug = 'uncategorized'",
      ).first();
      if (fallback) {
        const res = await env.DB.prepare(
          `INSERT OR IGNORE INTO post_terms (post_id, term_id)
             SELECT p.id, ? FROM posts p
              WHERE p.type = 'post' AND NOT EXISTS (
                SELECT 1 FROM post_terms pt JOIN terms t ON t.id = pt.term_id
                 WHERE pt.post_id = p.id AND t.taxonomy = 'category')`,
        ).bind(fallback.id).run();
        rehomed = res?.meta?.changes ?? 0;
      }
    }

    const deploy = (affected?.pub ?? 0) > 0
      ? await triggerDeploy(env)
      : { ok: false, reason: 'no published post used it' };
    return json({ ok: true, name: term.name, posts: affected?.n ?? 0, rehomed, deploy });
  }

  // ---------------------------------------------------------------- users
  if (path === '/users' && method === 'GET') {
    // Rows carry colleagues' email addresses, and the only reason to read
    // the list is to reassign a byline, which needs `publish` anyway.
    if (!can(user, 'publish')) return bad('Not allowed', 403);
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.login, u.slug, u.display_name, u.email, u.role, u.role_title,
              u.avatar_media_id, m.r2_key AS avatar_key,
              (u.password_hash IS NOT NULL AND u.role <> 'subscriber') AS can_sign_in,
              (u.password_hash IS NOT NULL) AS has_password,
              (SELECT count(*) FROM posts p WHERE p.author_id = u.id AND p.type='post') AS posts
         FROM users u LEFT JOIN media m ON m.id = u.avatar_media_id
        ORDER BY u.display_name`,
    ).all();
    return json({ users: results || [] });
  }

  if (path === '/users' && method === 'POST') return createUser(request, env, user);

  const passwordMatch = path.match(/^\/users\/(\d+)\/password$/);
  if (passwordMatch && method === 'POST') return resetPassword(Number(passwordMatch[1]), env, user);

  const userMatch = path.match(/^\/users\/(\d+)$/);
  if (userMatch && method === 'DELETE') {
    return deleteUser(Number(userMatch[1]), url, env, ctx, user);
  }
  if (userMatch && method === 'PUT') {
    const id = Number(userMatch[1]);
    // Your own profile, or anyone's if you manage users. Without this, an
    // author could rewrite a colleague's byline or swap their portrait.
    if (id !== user.id && !can(user, 'manageUsers')) return bad('Not allowed', 403);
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
    if (!can(user, 'deploy')) return bad('Not allowed', 403);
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
  // Subscribers have no capabilities at all -- `write` needs rank 1 and they
  // are rank 0 -- so letting them in would mean an admin with nothing in it.
  //
  // Worth knowing why this bites: the WordPress import gave every writer the
  // subscriber role, so this is the whole masthead, not a few readers. Say
  // what to change rather than just refusing.
  if (row.role === 'subscriber') {
    return bad(
      `${row.display_name} has the "subscriber" role, which cannot sign in. `
      + 'An administrator can change it to author or editor on the Users screen.',
      403,
    );
  }

  const { token, expires } = await createSession(env, row, request);
  const { password_hash, ...safe } = row;
  return json({ user: safe }, { headers: { 'set-cookie': sessionCookie(token, expires) } });
}

// ------------------------------------------------------------------ posts
async function listPosts(url, env, user) {
  const status = url.searchParams.get('status');
  const type = url.searchParams.get('type') || 'post';
  const q = (url.searchParams.get('q') || '').trim();
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const per = 25;

  const where = ['p.type = ?'];
  const binds = [type];
  // The list is the whole screen, so scoping it here is what makes the Posts
  // screen an author's own rather than the newsroom's.
  if (ownOnly(user)) { where.push('p.author_id = ?'); binds.push(user.id); }
  if (status === 'scheduled') {
    // Not a real status -- see schema/0006. Without its own tab these sit
    // among the drafts, which is where a forgotten schedule goes to hide.
    where.push('p.publish_at IS NOT NULL');
  } else if (status && status !== 'all') {
    where.push('p.status = ?'); binds.push(status);
    if (status === 'draft') where.push('p.publish_at IS NULL');
  } else {
    // "All" means everything except the trash, which has its own tab.
    // Without this, deleting something leaves it sitting in the default view.
    where.push("p.status <> 'trash'");
  }
  if (q) { where.push('p.title LIKE ?'); binds.push(`%${q}%`); }

  const counts = ownOnly(user)
    ? await env.DB.prepare(
      `SELECT CASE WHEN publish_at IS NOT NULL THEN 'scheduled' ELSE status END AS status,
              count(*) AS n FROM posts WHERE type = ? AND author_id = ? GROUP BY 1`,
    ).bind(type, user.id).all()
    : await env.DB.prepare(
      `SELECT CASE WHEN publish_at IS NOT NULL THEN 'scheduled' ELSE status END AS status,
              count(*) AS n FROM posts WHERE type = ? GROUP BY 1`,
    ).bind(type).all();

  const { results } = await env.DB.prepare(
    `SELECT p.id, p.slug, p.title, p.status, p.published_at, p.publish_at, p.updated_at,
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

  return json({
    posts: results || [],
    page,
    pages: Math.max(1, Math.ceil((total?.n ?? 0) / per)),
    counts: Object.fromEntries((counts.results || []).map((r) => [r.status, r.n])),
  });
}

async function getPost(id, env, user) {
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!post) return bad('Not found', 404);
  // Scoping the list is not enough on its own: without this, an author who
  // changes the id in the URL reads any colleague's unpublished draft.
  if (ownOnly(user) && post.author_id !== user.id) return bad('Not found', 404);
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

  // The publish date is the editor's to set: a piece filed late gets its real
  // date, and an archive import keeps its original one. Only fall back to
  // "now" when publishing something that has never had a date at all.
  let publishedAt = body.published_at !== undefined
    ? (isoOrNull(body.published_at) ?? existing.published_at)
    : existing.published_at;
  if (status === 'publish' && !publishedAt) publishedAt = nowIso();

  // Scheduling. A date in the future on something not yet published parks it
  // as a draft with publish_at set; the cron handler flips it when due. See
  // the comment in schema/0006 for why this is not a 'future' status.
  let publishAt = body.publish_at !== undefined ? isoOrNull(body.publish_at) : existing.publish_at;
  let effectiveStatus = status;
  if (publishAt && new Date(publishAt) > new Date()) {
    if (status === 'publish') effectiveStatus = 'draft';   // not yet; the cron will
  } else if (publishAt) {
    // A schedule in the past is just a publish date.
    publishedAt = publishAt;
    publishAt = null;
    if (status === 'draft' && body.publish_at !== undefined) effectiveStatus = 'publish';
  }

  // The author is reassignable by anyone who can publish -- an editor putting
  // out a freelancer's piece needs the byline to be theirs.
  let authorId = existing.author_id;
  if (body.author_id !== undefined && can(user, 'publish')) {
    const n = Number(body.author_id);
    const found = n ? await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(n).first() : null;
    if (body.author_id !== null && !found) return bad('That author does not exist.', 400);
    authorId = found ? found.id : null;
  }

  await saveRevision(env, existing, user);

  await env.DB.prepare(
    `UPDATE posts SET title = ?, slug = ?, excerpt = ?, content_html = ?, content_text = ?,
            status = ?, author_id = ?, featured_media_id = ?, primary_category_id = ?, comments_open = ?,
            seo_title = ?, seo_description = ?, published_at = ?, publish_at = ?, updated_at = ?
      WHERE id = ?`,
  ).bind(
    title, slug,
    String(body.excerpt ?? existing.excerpt ?? '').slice(0, 600),
    html, toText(html), effectiveStatus, authorId,
    body.featured_media_id ?? existing.featured_media_id,
    body.primary_category_id ?? existing.primary_category_id,
    body.comments_open === undefined ? existing.comments_open : (body.comments_open ? 1 : 0),
    body.seo_title ?? existing.seo_title,
    body.seo_description ?? existing.seo_description,
    publishedAt, publishAt, nowIso(), id,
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
  const affected = await queueRebuild(env, { ...existing, slug, status: effectiveStatus }, body);
  let deploy = { ok: false, reason: 'not-requested' };
  if (body.deploy !== false && (effectiveStatus === 'publish' || existing.status === 'publish')) {
    deploy = await triggerDeploy(env);
  }

  return json({
    ok: true, slug, status: effectiveStatus, published_at: publishedAt, publish_at: publishAt,
    scheduled: !!publishAt, rebuild: affected, deploy,
  });
}

/** Move to the trash. Reversible, and the only thing the Delete link does. */
async function deletePost(id, env, ctx, user) {
  if (!can(user, 'write')) return bad('Not allowed', 403);
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!post) return bad('Not found', 404);
  // An author can bin their own draft, as in WordPress, but not a colleague's.
  if (ownOnly(user) && post.author_id !== user.id) return bad('Not found', 404);
  if (post.status === 'trash') return json({ ok: true, status: 'trash' });

  await env.DB.prepare("UPDATE posts SET status = 'trash', updated_at = ? WHERE id = ?").bind(nowIso(), id).run();
  await queueRebuild(env, post, { status: 'trash' });
  // A trashed post must stop being served, so this rebuilds like a publish
  // does -- otherwise the page stays up until something else triggers a build.
  const deploy = post.status === 'publish' ? await triggerDeploy(env) : { ok: false, reason: 'was not published' };
  return json({ ok: true, status: 'trash', deploy });
}

/** Out of the trash, as a draft -- never straight back to the live site. */
async function restorePost(id, env, ctx, user) {
  if (!can(user, 'write')) return bad('Not allowed', 403);
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!post) return bad('Not found', 404);
  if (ownOnly(user) && post.author_id !== user.id) return bad('Not found', 404);
  if (post.status !== 'trash') return bad('That is not in the trash.');
  await env.DB.prepare("UPDATE posts SET status = 'draft', updated_at = ? WHERE id = ?").bind(nowIso(), id).run();
  return json({ ok: true, status: 'draft' });
}

/**
 * Destroy it. Only reachable from the trash, and only with ?permanent=1.
 *
 * post_terms and comments are ON DELETE CASCADE, and the FTS triggers drop
 * the index row, so one DELETE is enough -- but say what went with it, because
 * "and 12 comments" is the part someone wants to know before confirming.
 */
async function purgePost(id, env, ctx, user) {
  // Still `publish`: this destroys readers' comments along with the post,
  // which is not an author's call to make about their own piece.
  if (!can(user, 'publish')) return bad('Not allowed', 403);
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  if (!post) return bad('Not found', 404);
  if (post.status !== 'trash') {
    return bad('Move it to the trash first. Permanent deletion is only possible from there.', 409);
  }
  const comments = await env.DB.prepare('SELECT count(*) n FROM comments WHERE post_id = ?').bind(id).first();
  await env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(id).run();
  // The page is already off the site (trashing rebuilt), so no deploy here.
  return json({ ok: true, deleted: { post: post.title, comments: comments?.n ?? 0 } });
}

/**
 * Add a contributor.
 *
 * The account is created without a password unless one is asked for; an
 * account that cannot sign in is harmless and is exactly what a byline-only
 * contributor needs. When a password is asked for, it is generated here and
 * returned once in the response. It is never stored in the clear, never
 * logged, and cannot be read back afterwards -- a second reset is the only
 * way to see one again.
 */
async function createUser(request, env, actor) {
  if (!can(actor, 'manageUsers')) return bad('Not allowed', 403);
  const body = await request.json().catch(() => ({}));

  const displayName = String(body.display_name ?? '').trim().slice(0, 120);
  if (displayName.length < 2) return bad('Give the person a name.');

  const login = (String(body.login ?? '').trim() || slugify(displayName)).toLowerCase().slice(0, 60);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(login)) {
    return bad('A username can use letters, numbers, dots, dashes and underscores.');
  }

  const email = String(body.email ?? '').trim().slice(0, 160);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad('That email address does not look right.');

  const role = String(body.role ?? 'author');
  if (!['admin', 'editor', 'author', 'subscriber'].includes(role)) return bad('bad role');

  // login and slug are both UNIQUE, so say which collided rather than
  // letting a constraint error surface as a 500.
  const slug = await uniqueUserSlug(env, slugify(displayName) || login);
  const clash = await env.DB.prepare('SELECT login FROM users WHERE login = ?').bind(login).first();
  if (clash) return bad(`The username "${login}" is taken.`, 409);

  const wantsPassword = body.with_password === true;
  const password = wantsPassword ? generatePassword() : null;

  const row = await env.DB.prepare(
    `INSERT INTO users (login, slug, display_name, email, role, role_title, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(
    login, slug, displayName, email || null, role,
    String(body.role_title ?? '').trim().slice(0, 120) || null,
    password ? await hashPassword(password) : null,
    nowIso(),
  ).first();

  return json({ ok: true, id: row?.id, login, slug, password }, { status: 201 });
}

/** users.slug is UNIQUE and shows up in /author/<slug>/, so keep it readable. */
async function uniqueUserSlug(env, base) {
  const stem = (base || 'user').slice(0, 60);
  for (let n = 0; n < 50; n++) {
    const candidate = n ? `${stem}-${n + 1}` : stem;
    const taken = await env.DB.prepare('SELECT 1 FROM users WHERE slug = ?').bind(candidate).first();
    if (!taken) return candidate;
  }
  return `${stem}-${Date.now().toString(36)}`;
}

/**
 * Issue a new password for someone, returned once.
 *
 * This is a reset, not a reveal: the old one is unrecoverable and this
 * replaces it. Every session that person holds is dropped, so a password
 * changed because it leaked actually locks the holder out.
 */
async function resetPassword(id, env, actor) {
  if (!can(actor, 'manageUsers')) return bad('Not allowed', 403);
  const target = await env.DB.prepare('SELECT id, display_name FROM users WHERE id = ?').bind(id).first();
  if (!target) return bad('Not found', 404);

  const password = generatePassword();
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .bind(await hashPassword(password), id).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();

  return json({ ok: true, name: target.display_name, password });
}

/**
 * Delete a user, after deciding what happens to anything they wrote.
 *
 * posts.author_id is ON DELETE SET NULL, so deleting an author without
 * thinking about it would strip the byline off every article they wrote and
 * leave them reading "by —". So this refuses until told: ?reassign=<id> moves
 * their work to someone else, ?purge_posts=1 trashes it. Sessions cascade, so
 * the person is signed out everywhere the moment they are removed.
 */
async function deleteUser(id, url, env, ctx, actor) {
  if (!can(actor, 'manageUsers')) return bad('Not allowed', 403);
  if (id === actor.id) return bad('You cannot delete your own account.', 409);

  const target = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  if (!target) return bad('Not found', 404);

  // Locking everyone out of the admin is not a thing one click should do.
  if (target.role === 'admin') {
    const admins = await env.DB.prepare(
      "SELECT count(*) n FROM users WHERE role = 'admin' AND password_hash IS NOT NULL",
    ).first();
    if ((admins?.n ?? 0) <= 1 && target.password_hash) {
      return bad('That is the only administrator who can sign in. Give someone else admin access first.', 409);
    }
  }

  const owned = await env.DB.prepare(
    "SELECT count(*) n, sum(status = 'publish') pub FROM posts WHERE author_id = ?",
  ).bind(id).first();
  const n = owned?.n ?? 0;

  const reassign = Number(url.searchParams.get('reassign')) || 0;
  const purge = url.searchParams.get('purge_posts') === '1';

  if (n > 0 && !reassign && !purge) {
    const { results } = await env.DB.prepare(
      'SELECT id, display_name, role FROM users WHERE id <> ? ORDER BY display_name',
    ).bind(id).all();
    return json({
      error: `${target.display_name} has ${n} post(s). Choose what happens to them.`,
      needsChoice: true,
      posts: n,
      published: owned?.pub ?? 0,
      candidates: results || [],
    }, { status: 409 });
  }

  if (reassign) {
    const to = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(reassign).first();
    if (!to) return bad('That author does not exist.', 400);
    await env.DB.prepare('UPDATE posts SET author_id = ? WHERE author_id = ?').bind(reassign, id).run();
  } else if (purge) {
    // Trash rather than destroy: this is already a big enough action, and the
    // posts can still be recovered from the Trash tab afterwards.
    await env.DB.prepare("UPDATE posts SET status = 'trash', updated_at = ? WHERE author_id = ?")
      .bind(nowIso(), id).run();
  }

  // Queue the rebuild *before* the row goes: queueAuthorRebuild reads the
  // user's slug and their posts to work out which pages change, and after the
  // DELETE there is nothing left for it to find.
  const hadPublished = (owned?.pub ?? 0) > 0;
  if (hadPublished) await queueAuthorRebuild(env, id);

  await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();

  // Bylines and author archives change, so the site has to be rebuilt.
  let deploy = { ok: false, reason: 'they had nothing published' };
  if (hadPublished) deploy = await triggerDeploy(env);
  return json({ ok: true, deleted: target.display_name, posts: n, reassigned: reassign || null, trashed: purge, deploy });
}

// ------------------------------------------------------------------ media
const UPLOAD_TYPES = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
  'image/webp': 'webp', 'image/avif': 'avif', 'application/pdf': 'pdf',
};
const MAX_UPLOAD = 25 * 1024 * 1024;

/**
 * Where a media row is still pointed at. Checked before deleting, because a
 * broken image in a published article is the kind of damage nobody notices
 * for weeks -- there is no error, just a grey box.
 */
async function mediaUsage(env, row) {
  const [featured, avatars, inBody] = await Promise.all([
    env.DB.prepare(
      "SELECT id, title, status FROM posts WHERE featured_media_id = ? OR og_media_id = ?",
    ).bind(row.id, row.id).all(),
    env.DB.prepare('SELECT id, display_name FROM users WHERE avatar_media_id = ?').bind(row.id).all(),
    // The body carries image URLs as text, so the key is the only link.
    // instr() rather than LIKE: D1 refuses `content_html LIKE '%key%'` with
    // "LIKE or GLOB pattern too complex", and LIKE would be wrong anyway --
    // an underscore in a filename is a single-character wildcard, so
    // "IMG_5118.jpg" would also match "IMG-5118.jpg".
    env.DB.prepare('SELECT id, title, status FROM posts WHERE instr(content_html, ?) > 0')
      .bind(row.r2_key).all(),
  ]);
  const posts = new Map();
  for (const p of [...(featured.results || []), ...(inBody.results || [])]) posts.set(p.id, p);
  return {
    posts: [...posts.values()],
    users: avatars.results || [],
    get total() { return this.posts.length + this.users.length; },
  };
}

/**
 * Delete a media item and the R2 objects behind it.
 *
 * Refuses while anything still points at it, unless ?force=1 -- so the normal
 * path cannot silently break a live page, and the override exists for the
 * cases where that is exactly what you mean.
 */
async function deleteMedia(id, url, env, ctx, user) {
  // Authors may remove what they uploaded; anything else needs `publish`.
  if (ownOnly(user) && !await mayTouchMedia(env, id, user)) {
    return bad('That file was added by someone else. Ask an editor to delete it.', 403);
  }
  const row = await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(id).first();
  if (!row) return bad('Not found', 404);

  const usage = await mediaUsage(env, row);
  if (usage.total && url.searchParams.get('force') !== '1') {
    return json({
      error: 'That image is still in use.',
      inUse: true,
      posts: usage.posts.map((p) => ({ id: p.id, title: p.title, status: p.status })),
      users: usage.users.map((u) => ({ id: u.id, name: u.display_name })),
    }, { status: 409 });
  }

  // Every derivative, not just the original: WordPress generated -300x200 and
  // friends, and they are listed in `sizes`. Leaving them behind would quietly
  // keep paying for storage of a file nobody can reach.
  const keys = new Set([row.r2_key]);
  try {
    for (const size of Object.values(JSON.parse(row.sizes || '{}'))) {
      if (size && size.key) keys.add(size.key);
    }
  } catch { /* a malformed sizes blob should not block the delete */ }

  const removed = [];
  for (const key of keys) {
    try { await env.MEDIA.delete(key); removed.push(key); }
    catch (err) { console.error('R2 delete failed', key, err && err.message); }
  }

  // The row goes whether or not R2 cooperated: a dangling object costs
  // storage, a dangling row shows a broken thumbnail in the library forever.
  await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id).run();

  let deploy = { ok: false, reason: 'nothing published referenced it' };
  if (usage.posts.some((p) => p.status === 'publish')) deploy = await triggerDeploy(env);

  return json({ ok: true, removed: removed.length, objects: keys.size, deploy });
}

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
