// "I forgot my password" — the way back in that did not exist.
//
// Until now a forgotten password meant an administrator running
// scripts/set-password.mjs from a laptop. Workable for two accounts; not for
// a masthead. Mail already goes out through Brevo for the contact form, so
// this reuses it rather than adding a dependency.
//
// Three things are worth knowing before changing anything here:
//
// 1. /forgot answers the same way whatever happens. Account unknown, no email
//    on file, role cannot sign in, rate limit hit, Brevo down -- all return
//    the identical 200. Anything else turns this form into a way to ask the
//    site which of a list of addresses has an account.
//
// 2. Only sha256(token) is stored, as with sessions. A dump of
//    password_resets cannot be turned into a reset; the raw token exists
//    solely in the link in the person's mailbox.
//
// 3. The link puts the token in the URL *fragment*, not the query string.
//    A fragment is never sent to the server, so the token stays out of the
//    edge logs, out of any Referer header, and out of analytics. The admin
//    page reads it in JS and posts it back.

import { json, bad, sameOrigin } from '../lib/respond.js';
import { hashPassword, sha256Hex, newToken } from '../lib/auth.js';
import { send } from '../lib/mail.js';

/** Long enough to walk to another device and find the mail; short enough. */
const TTL_MINUTES = 60;
/** Per address, per hour -- so nobody's inbox can be used as a weapon. */
const PER_ACCOUNT_PER_HOUR = 3;
/** Per IP, per hour, across all accounts. */
const PER_IP_PER_HOUR = 10;
/** Mirrors /me/password. */
const MIN_LENGTH = 12;

/**
 * The one answer /forgot ever gives.
 *
 * It deliberately does not say whether anything was sent, because saying so
 * is the leak. It does name the two reasons a real account might still get
 * nothing, so somebody stuck is not left with no next step at all.
 */
const SAME_ANSWER = {
  ok: true,
  message: 'If that account exists and can sign in, a reset link is on its way. '
    + 'It is good for an hour. If nothing arrives, check the spam folder, or ask an administrator '
    + '— an account with no email address on file cannot be reset this way.',
};

const nowIso = () => new Date().toISOString();
const hoursAgo = (n) => new Date(Date.now() - n * 3600_000).toISOString();

/**
 * Ask for a link.
 *
 * Takes a username or an email address, as the sign-in box does.
 */
export async function requestReset(request, env) {
  if (!sameOrigin(request)) return bad('bad origin', 403);
  const body = await request.json().catch(() => ({}));
  const identifier = String(body.login || '').trim().slice(0, 160);
  if (!identifier) return bad('Enter your username or email address.');

  const ip = request.headers.get('cf-connecting-ip') || '';

  // Everything from here returns SAME_ANSWER, whatever it finds.
  const flood = await env.DB.prepare(
    'SELECT count(*) n FROM password_resets WHERE requested_ip = ? AND created_at > ?',
  ).bind(ip, hoursAgo(1)).first();
  if ((flood?.n ?? 0) >= PER_IP_PER_HOUR) return json(SAME_ANSWER);

  // Subscribers are excluded here rather than later: the import gave every
  // migrated writer that role, and login() refuses it, so a reset link would
  // walk someone through setting a password and then bounce them at the door.
  const { results } = await env.DB.prepare(
    `SELECT id, login, display_name, email
       FROM users
      WHERE (login = ?1 OR email = ?1)
        AND role <> 'subscriber'
        AND email IS NOT NULL AND email <> ''
      ORDER BY (login = ?1) DESC, id ASC`,
  ).bind(identifier).all();

  const matches = results || [];
  if (!matches.length) return json(SAME_ANSWER);

  // Two accounts from the WordPress import share one email address. Asking by
  // username is unambiguous (login is UNIQUE); asking by email is not, and
  // guessing would reset the wrong account. Write to the address -- whoever
  // owns it already knows both names -- and let them come back with one.
  const byEmail = matches[0].login !== identifier;
  if (byEmail && matches.length > 1) {
    await send(env, {
      to: matches[0].email,
      subject: 'Saharan Styles: which account?',
      text: `This address is on more than one Saharan Styles account:\n\n`
        + matches.map((m) => `  • ${m.login}  (${m.display_name})`).join('\n')
        + `\n\nTo reset one of them, go back to ${env.SITE_URL}/login-access/ and enter the `
        + `username rather than the email address.\n\nIf you did not ask for this, nothing has `
        + `changed and you can ignore this message.`,
    });
    return json(SAME_ANSWER);
  }

  const user = matches[0];

  const recent = await env.DB.prepare(
    'SELECT count(*) n FROM password_resets WHERE user_id = ? AND created_at > ?',
  ).bind(user.id, hoursAgo(1)).first();
  if ((recent?.n ?? 0) >= PER_ACCOUNT_PER_HOUR) return json(SAME_ANSWER);

  // A new link supersedes any outstanding one, so a forwarded or shoulder-read
  // older mail stops working the moment a fresh one is asked for. Retired, not
  // deleted: the rate limit above counts rows, and deleting them here would
  // hold that count at one and cancel the limit out.
  await env.DB.prepare(
    'UPDATE password_resets SET invalidated_at = ? WHERE user_id = ? AND invalidated_at IS NULL',
  ).bind(nowIso(), user.id).run();

  // Sweep. Nothing older than a day can be live (the TTL is an hour) or still
  // counted (the window is an hour), so there is nothing to keep.
  await env.DB.prepare('DELETE FROM password_resets WHERE created_at < ?').bind(hoursAgo(24)).run();

  const token = newToken();
  await env.DB.prepare(
    'INSERT INTO password_resets (id, user_id, expires_at, created_at, requested_ip) VALUES (?, ?, ?, ?, ?)',
  ).bind(
    await sha256Hex(token),
    user.id,
    new Date(Date.now() + TTL_MINUTES * 60_000).toISOString(),
    nowIso(),
    ip,
  ).run();

  const link = `${env.SITE_URL}/login-access/#reset=${token}`;
  const result = await send(env, {
    to: user.email,
    toName: user.display_name,
    subject: 'Reset your Saharan Styles password',
    text: `Hello ${user.display_name},\n\n`
      + `Someone asked to reset the password for "${user.login}". Open this link to choose a new one:\n\n`
      + `${link}\n\n`
      + `The link works once and expires in ${TTL_MINUTES} minutes.\n\n`
      + `If this was not you, ignore this message — your password has not changed, and the link `
      + `stops working on its own.`,
  });
  // The reader is told nothing either way; this is for whoever reads the logs
  // when somebody says the mail never came.
  if (!result.ok) console.error('password reset mail failed', user.login, result.reason);

  return json(SAME_ANSWER);
}

/**
 * Is this link still good?
 *
 * The page asks before drawing the form, so an expired link says so straight
 * away instead of after someone has thought up and typed a new password.
 */
export async function checkReset(request, env) {
  if (!sameOrigin(request)) return bad('bad origin', 403);
  const body = await request.json().catch(() => ({}));
  const row = await lookup(env, body.token);
  if (!row) return bad(EXPIRED, 400);
  return json({ ok: true, login: row.login, name: row.display_name });
}

const EXPIRED = 'That link has expired or has already been used. Ask for a new one.';

/** Consume the link and set the password. */
export async function performReset(request, env) {
  if (!sameOrigin(request)) return bad('bad origin', 403);
  const body = await request.json().catch(() => ({}));
  const password = String(body.password || '');
  if (password.length < MIN_LENGTH) return bad(`Use at least ${MIN_LENGTH} characters.`);

  const row = await lookup(env, body.token);
  if (!row) return bad(EXPIRED, 400);

  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .bind(await hashPassword(password), row.user_id).run();
  // Single use, and every other outstanding link for this account dies with
  // it. Retired rather than deleted, so a burst of requests still counts.
  await env.DB.prepare(
    'UPDATE password_resets SET invalidated_at = ? WHERE user_id = ? AND invalidated_at IS NULL',
  ).bind(nowIso(), row.user_id).run();
  // Someone resetting may be doing it because the old password leaked, so
  // every session that password opened has to go -- including, if they are
  // signed in elsewhere, the attacker's.
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id).run();

  // Tell the owner, always. If a reset they did not ask for just succeeded,
  // this mail is the only thing that would tell them.
  await send(env, {
    to: row.email,
    toName: row.display_name,
    subject: 'Your Saharan Styles password was changed',
    text: `Hello ${row.display_name},\n\n`
      + `The password for "${row.login}" was just changed, and everywhere that account was `
      + `signed in has been signed out.\n\n`
      + `If that was you, there is nothing to do.\n\n`
      + `If it was not, go to ${env.SITE_URL}/login-access/ and reset it again straight away, `
      + `then tell an administrator.`,
  });

  return json({ ok: true, login: row.login });
}

/** A live, unexpired link, with the account behind it. Expired rows are swept. */
async function lookup(env, rawToken) {
  const token = String(rawToken || '');
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const id = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT r.id, r.user_id, r.expires_at, u.login, u.display_name, u.email, u.role
       FROM password_resets r JOIN users u ON u.id = r.user_id
      WHERE r.id = ? AND r.invalidated_at IS NULL`,
  ).bind(id).first();
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    await env.DB.prepare('UPDATE password_resets SET invalidated_at = ? WHERE id = ?')
      .bind(nowIso(), id).run();
    return null;
  }
  // The role could have changed to subscriber between asking and clicking.
  if (row.role === 'subscriber') return null;
  return row;
}
