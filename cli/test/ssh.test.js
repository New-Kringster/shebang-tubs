// @ts-check
// Which lines go into and out of authorized_keys. Real logins: tubd/test/ssh-docker.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const mod = new URL('../src/ssh.js', import.meta.url).href;
const CA = `ssh-ed25519 ${'A'.repeat(68)}`, OTHER = `ssh-ed25519 ${'B'.repeat(68)}`, ME = 'tubs-0123456789abcdef';

/** @param {(home: string, js: (code: string) => string, file: string) => void} fn */
function withHome(fn) {
  const home = mkdtempSync(path.join(tmpdir(), 'tubs-home-'));
  const js = (/** @type {string} */ code) => execFileSync(process.execPath, ['--input-type=module', '-e', `import * as m from ${JSON.stringify(mod)}; ${code}`], { env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home }, encoding: 'utf8', stdio: 'pipe' }).trim();
  try { fn(home, js, path.join(home, '.ssh', 'authorized_keys')); } finally { rmSync(home, { recursive: true, force: true }); }
}

test('adds one line once, and takes only that line out', () => withHome((home, js, file) => {
  mkdirSync(path.dirname(file), { mode: 0o700 });
  writeFileSync(file, 'ssh-ed25519 AAAAmine me', { mode: 0o600 }); // no newline at its end
  assert.equal(js(`console.log(m.trust('${CA}', '${ME}'), m.trust('${CA}', '${ME}'), m.trust('${OTHER}', '${ME}'))`), 'true false true');
  assert.equal(readFileSync(file, 'utf8'), `ssh-ed25519 AAAAmine me\ncert-authority,principals="${ME}" ${CA} shebang-tubs\ncert-authority,principals="${ME}" ${OTHER} shebang-tubs\n`);
  js(`m.distrust('${CA}')`);
  assert.equal(readFileSync(file, 'utf8'), `ssh-ed25519 AAAAmine me\ncert-authority,principals="${ME}" ${OTHER} shebang-tubs\n`);
}));

test('makes the file private when there is none', () => withHome((home, js, file) => {
  js(`m.trust('${CA}', '${ME}')`);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
}));

test('writes nothing when the answer is not an authority', () => withHome((home, js, file) => {
  for (const [ca, me] of [['undefined', 'undefined'], [`${CA}\\nssh-rsa x`, ME], [CA, 'x",command="y']])
    assert.throws(() => js(`m.trust(${JSON.stringify(ca).replace('\\\\n', '\\n')}, ${JSON.stringify(me)})`));
  assert.throws(() => statSync(file));
}));
