// Reader comments: list the approved ones, accept new ones as pending.
//
// The old site ran Akismet and still collected 818 spam comments against 0
// genuine ones, so submission is gated on Turnstile and nothing is ever
// published without a human approving it in /admin.

import { json, bad, sameOrigin } from '../lib/respond.js';
import { verifyTurnstile } from '../lib/turnstile.js';

const MAX_LEN = 4000;
const MAX_PER_WINDOW = 3;
const WINDOW_MINUTES = 10;

/** Comments are stored as text and rendered as text; strip markup on the way in. */
const clean = (s, max) => String(s ?? '').replace(/<[^>]*>/g, '').trim().slice(0, max);

export async function listComments(request, env) {
  const url = new URL(request.url);
  const postId = Number(url.searchParams.get('post'));
  if (!Number.isInteger(postId) || postId <= 0) return bad('post id required');

  const { results } = await env.DB.prepare(
    `SELECT id, parent_id, author_name, content, created_at
       FROM comments
      WHERE post_id = ? AND status = 'approved'
      ORDER BY created_at ASC
      LIMIT 200`,
  )
    .bind(postId)
    .all();

  return json(
    { comments: results || [] },
    { headers: { 'cache-control': 'public, max-age=60' } },
  );
}

export async function createComment(request, env) {
  if (!sameOrigin(request)) return bad('bad origin', 403);

  const form = await request.formData().catch(() => null);
  if (!form) return bad('expected form data');

  const postId = Number(form.get('post_id'));
  const author = clean(form.get('author_name'), 80);
  const email = clean(form.get('author_email'), 160);
  const content = clean(form.get('content'), MAX_LEN);
  const website = clean(form.get('website'), 200); // honeypot: real users never see it

  if (website) return json({ message: 'Thanks — your comment is awaiting review.' }); // silently drop
  if (!Number.isInteger(postId) || postId <= 0) return bad('unknown post');
  if (author.length < 2) return bad('Please give your name.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad('Please give a valid email address.');
  if (content.length < 2) return bad('Please write a comment.');

  const turnstile = await verifyTurnstile(env, form.get('cf-turnstile-response'), request);
  if (!turnstile.ok) return bad('Could not verify you are human. Please try again.', 403);

  const post = await env.DB.prepare(
    `SELECT id, comments_open FROM posts WHERE id = ? AND status = 'publish'`,
  )
    .bind(postId)
    .first();
  if (!post) return bad('unknown post', 404);
  if (!post.comments_open) return bad('Comments are closed on this story.', 403);

  // Light rate limit per IP; Turnstile is the real gate.
  const ip = request.headers.get('cf-connecting-ip') || '';
  const since = new Date(Date.now() - WINDOW_MINUTES * 60000).toISOString();
  const recent = await env.DB.prepare(
    'SELECT count(*) AS n FROM comments WHERE ip = ? AND created_at > ?',
  )
    .bind(ip, since)
    .first();
  if ((recent?.n ?? 0) >= MAX_PER_WINDOW) return bad('That is a lot of comments at once. Try again shortly.', 429);

  await env.DB.prepare(
    `INSERT INTO comments (post_id, parent_id, author_name, author_email, author_url, content, status, created_at, ip, user_agent)
     VALUES (?, NULL, ?, ?, NULL, ?, 'pending', ?, ?, ?)`,
  )
    .bind(
      postId, author, email, content,
      new Date().toISOString(), ip,
      (request.headers.get('user-agent') || '').slice(0, 200),
    )
    .run();

  return json({ message: 'Thanks — your comment is awaiting review.' }, { status: 201 });
}
