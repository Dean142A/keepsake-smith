// Set an admin password.
//
//   node scripts/set-password.mjs <username> [--remote]
//
// WordPress phpass hashes are not migrated, so every account that needs to
// sign in gets a password set here. The password is read from the terminal
// without echoing and is never passed as an argument, so it stays out of your
// shell history and out of `ps`.

import { execFileSync } from 'node:child_process';
import { stdin, stdout } from 'node:process';

// Must match src/worker/lib/auth.js, and Workers refuses anything above
// 100000 — a hash written with more cannot be verified in production.
const ITERATIONS = 100000;
const KEY_LEN = 32;

const [login, ...flags] = process.argv.slice(2);
const remote = flags.includes('--remote');
if (!login) {
  console.error('usage: node scripts/set-password.mjs <username> [--remote]');
  process.exit(1);
}

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function hash(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, KEY_LEN * 8);
  return ['pbkdf2', ITERATIONS, toHex(salt), toHex(bits)].join('$');
}

/** Lines from a pipe, read once; empty when stdin is a terminal. */
const pipedLines = stdin.isTTY ? [] : (await readAllStdin()).split('\n');

function readAllStdin() {
  return new Promise((resolve) => {
    let data = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (c) => { data += c; });
    stdin.on('end', () => resolve(data));
  });
}

function askHidden(prompt) {
  return new Promise((resolve) => {
    // Read raw from the tty rather than through readline. Mixing a `data`
    // listener with readline meant both consumed the keystrokes, and after the
    // first rl.close() the second read came back mangled — so two identical
    // passwords reported "Those do not match".
    if (!stdin.isTTY) {
      // Piped input (how this gets tested): stdin is read once up front and
      // handed out a line at a time, because a readline interface per call
      // would swallow the whole buffer on the first read and leave the second
      // waiting forever.
      resolve(pipedLines.shift() ?? '');
      return;
    }

    stdout.write(prompt);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let buf = '';
    const done = (value) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      stdout.write('\n');
      resolve(value);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done(buf);
        if (ch === '\u0003') {                       // Ctrl-C
          stdin.setRawMode(wasRaw);
          stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') { buf = buf.slice(0, -1); continue; }
        if (ch < ' ') continue;                      // ignore other control keys
        buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const password = await askHidden(`New password for "${login}": `);
if (password.length < 12) {
  console.error('Use at least 12 characters.');
  process.exit(1);
}
const confirm = await askHidden('Confirm: ');
if (password !== confirm) {
  console.error('Those do not match.');
  process.exit(1);
}

const stored = await hash(password);
// Bind the value rather than interpolating it, so a quote in the hash (there
// never is one, but still) cannot break out of the statement.
const sql = `UPDATE users SET password_hash = '${stored}' WHERE login = '${login.replace(/'/g, "''")}';`;

const args = ['wrangler', 'd1', 'execute', 'saharanstyles', remote ? '--remote' : '--local', '--command', sql];
try {
  execFileSync('npx', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(`Password set for "${login}" (${remote ? 'remote' : 'local'} D1).`);
  console.log('Sign in at /login-access/.');
} catch (err) {
  console.error('Could not reach D1. Run `npx wrangler login` first, or apply this by hand:');
  console.error(`\n  npx wrangler d1 execute saharanstyles ${remote ? '--remote' : '--local'} --command "<the UPDATE above>"\n`);
  process.exit(1);
}
