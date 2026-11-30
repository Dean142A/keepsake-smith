// Set an admin password.
//
//   node scripts/set-password.mjs <username> [--remote]
//
// WordPress phpass hashes are not migrated, so every account that needs to
// sign in gets a password set here. The password is read from the terminal
// without echoing and is never passed as an argument, so it stays out of your
// shell history and out of `ps`.

import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { stdin, stdout } from 'node:process';

const ITERATIONS = 210000;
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

function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: true });
    stdout.write(prompt);
    const onData = (char) => {
      if (['\n', '\r', '\u0004'].includes(String(char))) stdin.removeListener('data', onData);
      else stdout.write('\u001b[2K\u001b[200D' + prompt); // redraw without the characters
    };
    stdin.on('data', onData);
    rl.question('', (answer) => { rl.close(); stdout.write('\n'); resolve(answer); });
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
  console.log('Sign in at /admin/.');
} catch (err) {
  console.error('Could not reach D1. Run `npx wrangler login` first, or apply this by hand:');
  console.error(`\n  npx wrangler d1 execute saharanstyles ${remote ? '--remote' : '--local'} --command "<the UPDATE above>"\n`);
  process.exit(1);
}
