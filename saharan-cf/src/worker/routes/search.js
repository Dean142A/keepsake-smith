// Full-text search over D1's FTS5 index.

import { json, bad } from '../lib/respond.js';

/**
 * FTS5 MATCH takes a query language, not free text: bare input like
 * `fashion AND "` or `foo*bar` is a syntax error, and `-` / `:` / `^` are
 * operators. Quote every token so user input is always treated as literal
 * terms, and give the last token a prefix `*` so search feels live.
 */
export function toMatchQuery(input) {
  const tokens = String(input)
    .toLowerCase()
    .replace(/["'()*:^-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1)
    .slice(0, 8);
  if (!tokens.length) return null;
  const quoted = tokens.map((t) => `"${t}"`);
  quoted[quoted.length - 1] = `"${tokens[tokens.length - 1]}"*`;
  return quoted.join(' AND ');
}

export async function handleSearch(request, env) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
  const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit')) || 10));

  if (q.length < 2) return json({ query: q, results: [] });

  const match = toMatchQuery(q);
  if (!match) return json({ query: q, results: [] });

  try {
    const { results } = await env.DB.prepare(
      `SELECT p.id, p.slug, p.title, p.excerpt, p.published_at,
              snippet(posts_fts, 2, '<mark>', '</mark>', '&hellip;', 18) AS snippet,
              bm25(posts_fts, 10.0, 4.0, 1.0) AS rank
         FROM posts_fts
         JOIN posts p ON p.id = posts_fts.rowid
        WHERE posts_fts MATCH ?
          AND p.status = 'publish' AND p.type = 'post'
        ORDER BY rank
        LIMIT ?`,
    )
      .bind(match, limit)
      .all();

    return json({
      query: q,
      results: (results || []).map((r) => ({
        id: r.id, slug: r.slug, title: r.title,
        excerpt: r.excerpt, snippet: r.snippet, published_at: r.published_at,
      })),
    });
  } catch (err) {
    // A malformed MATCH should read as "no results", not a 500.
    if (/fts5|syntax/i.test(String(err && err.message))) return json({ query: q, results: [] });
    throw err;
  }
}
