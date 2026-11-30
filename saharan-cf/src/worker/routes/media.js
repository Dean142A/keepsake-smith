// Serve the media library from R2 at /media/<key>.
//
// Responses are put in the edge cache so repeat hits cost no R2 class-B
// operation, which matters on the Free plan: ~10 images a page at 20-50k
// views a month would otherwise be the bulk of the usage.

import { securityHeaders } from '../lib/respond.js';

// R2 will not infer these, and the library holds 23 SVGs.
const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf',
};

const IMMUTABLE = 'public, max-age=31536000, immutable';

export async function handleMedia(request, env, ctx) {
  const url = new URL(request.url);
  const key = decodeURIComponent(url.pathname.replace(/^\/media\//, ''));

  if (!key || key.includes('..')) return new Response('Not found', { status: 404 });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }

  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const object = await env.MEDIA.get(key, {
    onlyIf: request.headers.get('if-none-match')
      ? { etagDoesNotMatch: request.headers.get('if-none-match') }
      : undefined,
    range: request.headers.get('range') || undefined,
  });

  if (object === null) return new Response('Not found', { status: 404 });

  const ext = key.split('.').pop().toLowerCase();
  const headers = new Headers(securityHeaders());
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', IMMUTABLE);
  if (!headers.get('content-type') || headers.get('content-type') === 'application/octet-stream') {
    headers.set('content-type', TYPES[ext] || 'application/octet-stream');
  }
  // An SVG is a document: serve it sandboxed so an uploaded file cannot run
  // script against this origin.
  if (ext === 'svg') headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");

  // Conditional request matched, or a HEAD: no body.
  if (!object.body) return new Response(null, { status: 304, headers });

  // R2 reports `object.range` even when the request asked for no range, so the
  // request header — not the object — decides whether this is a partial reply.
  const rangeRequested = !!request.headers.get('range');
  const status = rangeRequested && object.range ? 206 : 200;
  if (status === 206 && object.size) {
    const { offset = 0, length = object.size } = object.range;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
  }
  headers.set('accept-ranges', 'bytes');

  const response = new Response(request.method === 'HEAD' ? null : object.body, { status, headers });
  // Only full 200s are cacheable.
  if (status === 200 && request.method === 'GET') ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}
