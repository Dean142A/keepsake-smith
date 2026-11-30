export const json = (data, init = {}) =>
  new Response(JSON.stringify(data), {
    ...init,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(init.headers || {}) },
  });

export const bad = (message, status = 400) => json({ error: message }, { status });

/** Same-origin guard for state-changing requests. */
export function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true; // non-CORS (classic form post, curl)
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

export function securityHeaders(extra = {}) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'SAMEORIGIN',
    ...extra,
  };
}
