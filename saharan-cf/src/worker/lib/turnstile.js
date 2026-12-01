// Cloudflare Turnstile verification, and what to do when it is not configured.
//
// TURNSTILE_SECRET_KEY is set with `wrangler secret put` and never committed.
//
// This used to fail closed when the key was absent, which is the right default
// for a gate and the wrong one here: it made the contact form, the comment form
// and the newsletter sign-up all refuse every submission on a live site, with
// "Could not verify you are human" shown to readers who were. Nothing those
// forms accept is published without a person approving it -- comments land as
// `pending`, messages land in the admin's Messages screen, subscribers are just
// an address -- so an unprotected form means spam in a moderation queue, while
// a closed form means a reader who cannot reach the publication at all.
//
// So with no key the gate degrades instead of closing: the honeypot and the
// per-IP rate limit still apply, `degraded` is returned so callers can tighten
// up, and the admin dashboard says plainly that Turnstile is not configured.
// Configuring it is still the thing to do; it is no longer a prerequisite for
// the site working.

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function turnstileConfigured(env) {
  return !!env.TURNSTILE_SECRET_KEY;
}

export async function verifyTurnstile(env, token, request) {
  // The bypass is an explicit flag, never inferred from the hostname: once
  // routes are configured, `wrangler dev` rewrites the request URL to the
  // production host, so a host check silently never fires locally. The flag
  // is passed by `npm run dev` and is absent from wrangler.toml, so it cannot
  // be switched on in production by accident.
  if (env.ALLOW_FORMS_WITHOUT_TURNSTILE === 'true') return { ok: true, reason: 'dev-bypass' };

  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) return { ok: true, reason: 'not-configured', degraded: true };

  // A key is configured, so from here the gate is real and fails closed.
  if (!token) return { ok: false, reason: 'missing-token' };

  const body = new FormData();
  body.append('secret', secret);
  body.append('response', String(token));
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) body.append('remoteip', ip);

  try {
    const res = await fetch(VERIFY_URL, { method: 'POST', body });
    const data = await res.json();
    return { ok: !!data.success, reason: (data['error-codes'] || []).join(',') };
  } catch (err) {
    return { ok: false, reason: 'verify-failed' };
  }
}
