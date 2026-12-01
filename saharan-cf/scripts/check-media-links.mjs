// Every /media/ URL the built site points at, checked against the live site.
//
//   node scripts/check-media-links.mjs                 # against SITE_URL
//   node scripts/check-media-links.mjs --base http://localhost:8787
//   node scripts/check-media-links.mjs --out missing.txt
//
// The generator cannot catch these on its own: a post body is HTML carried
// over from WordPress, so it can point at an upload that no longer exists
// anywhere. Ten posts came across with images that were already broken on the
// source site -- the files are absent from the WordPress uploads directory
// too, so there is nothing to re-upload and an editor has to replace them.
// This says which post each one is in, which is the part that is tedious to
// work out by hand.
//
// Exits 0 whatever it finds: it is a report, not a gate. A build that failed
// on a dead image inherited from WordPress would block publishing for a
// problem the publisher cannot fix from the admin.

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const valueOf = (f) => { const i = args.indexOf(f); return i === -1 ? undefined : args[i + 1]; };
const DIST = valueOf('--dist') || 'dist';
const OUT = valueOf('--out');
const BASE = (valueOf('--base') || process.env.SITE_URL || siteUrlFromWranglerToml() || 'https://www.saharanstyles.com')
  .replace(/\/+$/, '');
const CONCURRENCY = 12;

function siteUrlFromWranglerToml() {
  try { return (readFileSync('wrangler.toml', 'utf8').match(/^\s*SITE_URL\s*=\s*"([^"]+)"/m) || [])[1]; }
  catch { return undefined; }
}

function htmlFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) htmlFiles(p, out);
    else if (p.endsWith('.html')) out.push(p);
  }
  return out;
}

// url -> the first page that references it; one example is enough to go and fix it.
const refs = new Map();
for (const file of htmlFiles(DIST)) {
  const html = readFileSync(file, 'utf8');
  const add = (u) => { if (u.startsWith('/media/') && !refs.has(u)) refs.set(u, file); };
  for (const m of html.matchAll(/(?:src|href)="(\/media\/[^"']+)"/g)) add(m[1]);
  // srcset is a comma-separated list of "<url> <descriptor>".
  for (const m of html.matchAll(/srcset="([^"]+)"/g)) {
    for (const part of m[1].split(',')) add(part.trim().split(/\s+/)[0]);
  }
}

const urls = [...refs.keys()];
console.error(`checking ${urls.length} media URL(s) against ${BASE}`);

const missing = [];
let done = 0;
async function worker(queue) {
  for (const url of queue) {
    let status = 0;
    try {
      const res = await fetch(BASE + url, { method: 'HEAD' });
      status = res.status;
    } catch { status = 0; }
    done++;
    if (status !== 200) missing.push({ url, status, page: refs.get(url) });
    if (done % 100 === 0) console.error(`  ${done}/${urls.length}`);
  }
}
const queues = Array.from({ length: CONCURRENCY }, (_, i) => urls.filter((_, j) => j % CONCURRENCY === i));
await Promise.all(queues.map(worker));

missing.sort((a, b) => a.page.localeCompare(b.page) || a.url.localeCompare(b.url));
for (const m of missing) console.log(`${m.status}  ${m.url}\n      in ${m.page}`);
console.error(`\n${missing.length} missing of ${urls.length}`);
if (OUT) {
  writeFileSync(OUT, missing.map((m) => `${m.status}\t${m.url}\t${m.page}`).join('\n') + '\n');
  console.error(`-> ${OUT}`);
}
