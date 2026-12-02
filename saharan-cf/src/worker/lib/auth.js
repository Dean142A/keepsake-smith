// Session auth for /admin. PBKDF2-SHA256 via WebCrypto — no dependencies and
// nothing that needs Node APIs.
//
// WordPress phpass hashes are deliberately NOT migrated; passwords are set
// fresh with scripts/set-password.mjs.

// Workers' WebCrypto refuses more than 100000 PBKDF2 iterations
// ("iteration counts above 100000 are not supported"). Miniflare does not,
// so a higher count passes locally and then 500s in production. 100000 is
// the platform maximum, and PBKDF2 is the only KDF Workers offers.
const ITERATIONS = 100000;
const MAX_ITERATIONS = 100000;
const KEY_LEN = 32;
const SESSION_DAYS = 14;

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    KEY_LEN * 8,
  );
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await derive(password, salt, ITERATIONS);
  return ['pbkdf2', ITERATIONS, toHex(salt), toHex(bits)].join('$');
}

export async function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('pbkdf2$')) return false;
  const [, iter, salt, want] = stored.split('$');
  // A hash written with a higher count than Workers will run cannot be
  // verified here. Fail closed rather than throwing a 500 at the caller.
  if (Number(iter) > MAX_ITERATIONS) {
    console.error(`stored hash uses ${iter} iterations; Workers caps at ${MAX_ITERATIONS}. Re-run scripts/set-password.mjs.`);
    return false;
  }
  const bits = await derive(password, fromHex(salt), Number(iter));
  return timingSafeEqual(toHex(bits), want);
}

/**
 * A fresh password for a new account, or a reset.
 *
 * Shown to the administrator once and never stored in the clear. The
 * alphabet drops the characters people mistype reading one off a screen --
 * 0/O and 1/l/I -- leaving 31, so sixteen of them is about 79 bits. The
 * dashes are for transcription only and add nothing either way.
 *
 * Rejection sampling rather than a plain modulo: 65536 is not a multiple of
 * 31, so `n % 31` would make the first five letters very slightly likelier.
 * The bias is tiny, but discarding the overhang costs one extra draw in two
 * thousand and removes the need to argue about it.
 */
export function generatePassword(length = 16) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const limit = Math.floor(65536 / alphabet.length) * alphabet.length;
  const chars = [];
  while (chars.length < length) {
    for (const n of crypto.getRandomValues(new Uint16Array(length))) {
      if (n >= limit) continue;
      chars.push(alphabet[n % alphabet.length]);
      if (chars.length === length) break;
    }
  }
  return chars.join('').replace(/(.{4})(?=.)/g, '$1-');
}

/** Constant-time compare, so a wrong guess leaks nothing through timing. */
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Exported because password-reset tokens are stored the same way sessions
 * are -- the hash in the table, the token only in the holder's hands.
 */
export const sha256Hex = async (s) => toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

/** A fresh 256-bit token, hex. The shape of both session and reset tokens. */
export const newToken = () => toHex(crypto.getRandomValues(new Uint8Array(32)));

export async function createSession(env, user, request) {
  // The cookie carries the raw token; only its hash is stored, so a dump of
  // the sessions table cannot be replayed as a login.
  const token = newToken();
  const id = await sha256Hex(token);
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await env.DB.prepare(
    'INSERT INTO sessions (id, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(id, user.id, expires, new Date().toISOString(), (request.headers.get('user-agent') || '').slice(0, 200))
    .run();
  return { token, expires };
}

export const sessionCookie = (token, expires) =>
  `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=${new Date(expires).toUTCString()}`;

export const clearCookie = () => 'sid=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';

export function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

/** Resolve the signed-in user, or null. Expired sessions are swept on use. */
export async function currentUser(env, request) {
  const token = readCookie(request, 'sid');
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const id = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.login, u.slug, u.display_name, u.email, u.role, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
  )
    .bind(id)
    .first();
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
    return null;
  }
  return row;
}

/**
 * The row id of the session making this request.
 *
 * Needed when signing someone out of everywhere *except* here -- changing
 * your own password should not log you out of the tab you changed it in.
 */
export async function currentSessionId(env, request) {
  const token = readCookie(request, 'sid');
  return token ? sha256Hex(token) : null;
}

export async function destroySession(env, request) {
  const token = readCookie(request, 'sid');
  if (!token) return;
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256Hex(token)).run();
}

const RANK = { admin: 3, editor: 2, author: 1, subscriber: 0 };
const NEEDS = { manageUsers: 3, manageSettings: 3, deploy: 2, publish: 2, moderate: 2, write: 1, upload: 1 };

export const can = (user, action) => !!user && (RANK[user.role] ?? 0) >= (NEEDS[action] ?? 3);
