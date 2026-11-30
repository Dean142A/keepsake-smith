// Rescue images that were hotlinked from Google Docs rather than uploaded to
// the media library. 183 such URLs appear across 32 of the 51 posts; the links
// are served by Google's Docs image CDN and can stop resolving at any time, so
// we pull them local now and serve them from R2 afterwards.
//
// Usage: node scripts/fetch-remote-media.mjs <export-dir> <out-dir>

import { readExport, imageSize } from './lib/wp.mjs';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const [exportDir, outDir] = process.argv.slice(2);
if (!exportDir || !outDir) { console.error('usage: fetch-remote-media.mjs <export-dir> <out-dir>'); process.exit(1); }

const REMOTE_HOSTS = [/lh\d-rt\.googleusercontent\.com/, /lh\d\.googleusercontent\.com/];
const CONCURRENCY = 6;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };

const posts = readExport(join(exportDir, 'posts.json'));

// Collect every distinct remote image URL referenced by post/page bodies.
const urls = new Set();
for (const p of posts) {
  if (p.type === 'attachment' || !p.content) continue;
  for (const m of p.content.matchAll(/https?:\/\/[^\s"'<>\\)]+/g)) {
    const u = m[0].replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/[.,;)]+$/, '');
    if (REMOTE_HOSTS.some((re) => re.test(u))) urls.add(u);
  }
}
const list = [...urls].sort();
console.log(`${list.length} distinct remote image URLs across ${posts.filter((p) => p.type !== 'attachment' && /googleusercontent/.test(p.content || '')).length} posts`);

mkdirSync(join(outDir, 'files'), { recursive: true });
const manifestPath = join(outDir, 'manifest.json');
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};

let done = 0, failed = 0, skipped = 0, bytes = 0;
const bySha = new Map(); // de-duplicate identical images reused across posts

async function fetchOne(url) {
  if (manifest[url]?.file) { skipped++; return; }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(45000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) throw new Error('empty body');
      const sha = createHash('sha256').update(buf).digest('hex').slice(0, 16);
      const probed = imageSize(buf);
      const mime = probed.mime || res.headers.get('content-type')?.split(';')[0] || 'image/jpeg';
      const ext = EXT[mime] || 'bin';
      const name = `${sha}.${ext}`;
      if (bySha.has(sha)) {
        manifest[url] = { ...bySha.get(sha), duplicate_of: bySha.get(sha).file };
      } else {
        writeFileSync(join(outDir, 'files', name), buf);
        const rec = { file: name, mime, bytes: buf.length, width: probed.width, height: probed.height, sha256: sha };
        bySha.set(sha, rec);
        manifest[url] = rec;
        bytes += buf.length;
      }
      done++;
      return;
    } catch (err) {
      if (attempt === 3) { failed++; manifest[url] = { error: String(err.message || err) }; console.error(`  FAIL ${url.slice(0, 80)} :: ${err.message}`); }
      else await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

// Fixed-size worker pool.
const queue = [...list];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) {
    const u = queue.shift();
    await fetchOne(u);
    if ((done + failed) % 25 === 0) console.log(`  ${done + failed + skipped}/${list.length}`);
  }
}));

writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const uniq = new Set(Object.values(manifest).filter((m) => m.file).map((m) => m.file)).size;
console.log(`\nfetched=${done} skipped=${skipped} failed=${failed}`);
console.log(`${uniq} unique files, ${(bytes / 1048576).toFixed(1)} MB -> ${outDir}/files`);
console.log(`manifest -> ${manifestPath}`);
