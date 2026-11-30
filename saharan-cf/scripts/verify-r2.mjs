// Check every object in the media manifest actually reached R2, and re-upload
// the ones that did not.
//
//   node scripts/verify-r2.mjs <manifest.json> <uploads-dir> <remote-dir> [--fix]
//
// Uploading 1115 objects through `wrangler r2 object put` is not perfectly
// reliable — a handful time out. This HEADs each key against the live site,
// which is fast, and re-puts whatever is missing.

import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [manifestPath, uploadsDir, remoteDir, ...flags] = process.argv.slice(2);
if (!manifestPath || !uploadsDir || !remoteDir) {
  console.error('usage: verify-r2.mjs <manifest.json> <uploads-dir> <remote-dir> [--fix]');
  process.exit(1);
}
const fix = flags.includes('--fix');
const BASE = process.env.SITE || 'https://www.saharanstyles.com';
const BUCKET = process.env.BUCKET || 'saharanstyles-media';
const CONCURRENCY = 12;

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const keys = [...manifest.uploads, ...manifest.rescued];

const localPath = (key) =>
  key.startsWith('rescued/')
    ? join(remoteDir, 'files', key.slice('rescued/'.length))
    : join(uploadsDir, key);

const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf',
};

const missing = [];
let checked = 0;

async function head(key) {
  const url = `${BASE}/media/${key.split('/').map(encodeURIComponent).join('/')}`;
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) });
    if (!res.ok) missing.push(key);
  } catch {
    missing.push(key);
  }
  if (++checked % 100 === 0) process.stderr.write(`  checked ${checked}/${keys.length}\n`);
}

const queue = [...keys];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) await head(queue.shift());
}));

console.log(`checked ${keys.length} objects`);
console.log(`missing from R2: ${missing.length}`);
missing.slice(0, 20).forEach((k) => console.log('  ' + k));
if (missing.length > 20) console.log(`  ... and ${missing.length - 20} more`);

if (!missing.length || !fix) {
  if (missing.length) console.log('\nRe-run with --fix to upload them.');
  process.exit(missing.length ? 1 : 0);
}

console.log('\nre-uploading:');
let fixed = 0;
for (const key of missing) {
  const file = localPath(key);
  if (!existsSync(file)) { console.log(`  SKIP (not on disk) ${key}`); continue; }
  const ext = key.split('.').pop().toLowerCase();
  try {
    execFileSync('npx', [
      'wrangler', 'r2', 'object', 'put', `${BUCKET}/${key}`,
      '--file', file,
      '--content-type', TYPES[ext] || 'application/octet-stream',
      '--cache-control', 'public, max-age=31536000, immutable',
      '--remote',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    console.log(`  ok   ${key}`);
    fixed++;
  } catch (err) {
    console.log(`  FAIL ${key}`);
  }
}
console.log(`\nre-uploaded ${fixed} of ${missing.length}`);
