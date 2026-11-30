// Cloudflare Turnstile verification.
//
// TURNSTILE_SECRET_KEY is set with `wrangler secret put` and never committed.
// If it is absent the gate fails closed on production and opens in local dev,
// so `wrangler dev` stays usable without a real key.

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export async function verifyTurnstile(env, token, request) {
  const secret = env.TURNSTILE_SECRET_KEY;

  // The bypass is an explicit flag, never inferred from the hostname: once
  // routes are configured, `wrangler dev` rewrites the request URL to the
  // production host, so a host check silently never fires locally. The flag
  // is passed by `npm run dev` and is absent from wrangler.toml, so it cannot
  // be switched on in production by accident.
  if (env.ALLOW_FORMS_WITHOUT_TURNSTILE === 'true') return { ok: true, reason: 'dev-bypass' };

  if (!secret) return { ok: false, reason: 'not-configured' };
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
