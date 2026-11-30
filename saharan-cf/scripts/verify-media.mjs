// Cross-check every media reference in the converted content against the
// objects we are actually going to upload to R2, so broken images are found
// before launch rather than after.
//
// Usage: node scripts/verify-media.mjs <seeds-dir> <uploads-dir> <remote-media-dir>

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const [seedsDir, uploadsDir, remoteDir] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(join(seedsDir, 'media-manifest.json'), 'utf8'));
const have = new Set([...manifest.uploads, ...manifest.rescued]);

// Pull the content back out of the seed SQL via the verification database so we
// check exactly what will ship.
const db = process.env.VERIFY_DB || join(process.env.TMPDIR || '/tmp', 'saharanstyles-verify.db');
if (!existsSync(db)) { console.error(`no verification db at ${db}; run scripts/seed-local.sh first`); process.exit(1); }
const html = execFileSync('sqlite3', [db, 'SELECT content_html FROM posts;'], { encoding: 'utf8', maxBuffer: 1 << 28 });

// Only root-relative media URLs are ours. An external link may legitimately
// contain "/media/" in its path (e.g. a Wikipedia #/media/File:… anchor), so
// anchor the match to an attribute boundary.
const refs = new Set();
for (const m of html.matchAll(/(?:src|href|srcset)\s*=\s*["'](\/media\/[^"']+)["']/g)) {
  for (const part of m[1].split(',')) {
    const url = part.trim().split(/\s+/)[0];
    if (url.startsWith('/media/')) refs.add(decodeURIComponent(url.slice('/media/'.length)));
  }
}

const missing = [...refs].filter((r) => !have.has(r)).sort();
const onDisk = (k) => existsSync(join(uploadsDir, k)) || existsSync(join(remoteDir, 'files', k.replace(/^rescued\//, '')));
const notInLibrary = missing.filter(onDisk);
const trulyGone = missing.filter((k) => !onDisk(k));

const orphans = manifest.uploads.filter((k) => !existsSync(join(uploadsDir, k)));

console.log(`media references in content : ${refs.size}`);
console.log(`objects queued for R2       : ${have.size}`);
console.log(`manifest files missing on disk: ${orphans.length}`);
console.log(`refs resolvable             : ${refs.size - missing.length}`);
console.log(`refs on disk but unlisted   : ${notInLibrary.length}`);
console.log(`refs with no file anywhere  : ${trulyGone.length}`);

if (notInLibrary.length) {
  console.log('\nOn disk but not in the media library (add these to the upload set):');
  notInLibrary.forEach((k) => console.log('  ' + k));
}
if (trulyGone.length) {
  console.log('\nReferenced by posts but the file does not exist in the WordPress copy.');
  console.log('These are already broken on the source site; re-upload them to the same');
  console.log('path and they will resolve, because the HTML still points at /media/<path>:');
  trulyGone.forEach((k) => console.log('  ' + k));
}
process.exitCode = (notInLibrary.length || orphans.length) ? 1 : 0;
