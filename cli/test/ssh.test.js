// @ts-check
// Which lines go into and out of authorized_keys. Real logins: tubd/test/ssh-docker.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fakeTubd, KEY, run, tempConfig } from './helpers.js';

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

test('sets itself up after any command, once, and not where it was turned down', async () => {
  const tubd = await fakeTubd({ ssh: { authority: CA, principal: ME, machine: 'desk', state: 'waiting' } });
  const { dir: config, cleanup } = tempConfig();
  const lines = () => { try { return readFileSync(path.join(config, '.ssh', 'authorized_keys'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  const signedIn = path.join(config, 'shebang-tubs');
  try {
    // Signed in before SSH: a key, and nothing about SSH.
    mkdirSync(signedIn, { recursive: true });
    writeFileSync(path.join(signedIn, 'credentials.json'), JSON.stringify({ default: tubd.url, instances: { [tubd.url]: { key: KEY, name: 'tester@box' } } }), { mode: 0o600 });
    const first = await run(['status'], { config });
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stderr, /added one line[^]*until the owner presses Allow/);
    assert.deepEqual([tubd.machines.length, tubd.machines[0].auto, lines()], [1, true, 1]);
    const second = await run(['status'], { config });
    assert.deepEqual([second.stderr, tubd.machines.length], ['', 1], 'nothing changed, nothing said');

    assert.equal((await run(['ssh', 'off'], { config })).code, 0);
    await run(['status'], { config });
    assert.deepEqual([tubd.machines.length, lines()], [1, 0], 'off stays off');
    await run(['ssh', 'setup'], { config });
    assert.deepEqual([tubd.machines.length, tubd.machines[1].auto, lines()], [2, undefined, 1], 'until asked for');

    await run(['logout'], { config });
    tubd.keys.add(KEY);
    await run(['login', tubd.url, '--connect', 'tubc_good', '--no-ssh'], { config });
    await run(['status'], { config });
    assert.deepEqual([tubd.machines.length, lines()], [2, 0], '--no-ssh stays no');
    // A key from the environment is a script's, not this machine's agent.
    await run(['status'], { config: path.join(config, 'ci'), env: { SHEBANG_TUBS_URL: tubd.url, SHEBANG_TUBS_KEY: KEY } });
    assert.equal(tubd.machines.length, 2);
  } finally {
    await tubd.close();
    cleanup();
  }
});

test('an instance that cannot do it, or a machine the owner removed, changes nothing here', async () => {
  for (const ssh of [undefined, { authority: CA, principal: ME, machine: 'desk', state: 'off' }]) {
    const tubd = await fakeTubd({ ssh });
    const { dir: config, cleanup } = tempConfig();
    try {
      mkdirSync(path.join(config, 'shebang-tubs'), { recursive: true });
      writeFileSync(path.join(config, 'shebang-tubs', 'credentials.json'), JSON.stringify({ default: tubd.url, instances: { [tubd.url]: { key: KEY } } }), { mode: 0o600 });
      for (let i = 0; i < 2; i++) assert.deepEqual(await run(['status'], { config }).then((r) => [r.code, r.stderr]), [0, '']);
      assert.equal(tubd.machines.length, 1, 'asked once');
      assert.throws(() => statSync(path.join(config, '.ssh', 'authorized_keys')));
    } finally {
      await tubd.close();
      cleanup();
    }
  }
});

test('says which assistant is running it', async () => {
  const tubd = await fakeTubd();
  const { dir: config, cleanup } = tempConfig();
  const none = Object.fromEntries(['AI_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_CI', 'GEMINI_CLI', 'CURSOR_AGENT', 'OPENCODE', 'OPENCODE_CLIENT', 'COPILOT_CLI'].map((k) => [k, '']));
  try {
    for (const [env, said] of /** @type {[Record<string, string>, string][]} */ ([
      [{}, ''], [{ CLAUDECODE: '1' }, ' (claude)'], [{ CLAUDECODE: '1', CODEX_THREAD_ID: 'x' }, ' (codex)'], [{ AI_AGENT: 'claude-code_2' }, ' (claude)'], [{ AI_AGENT: 'other' }, ''],
    ])) {
      await run(['status'], { config, env: { ...none, ...env, SHEBANG_TUBS_URL: tubd.url, SHEBANG_TUBS_KEY: KEY } });
      assert.match(String(tubd.seen.at(-1)?.headers['user-agent']), new RegExp(`^shebang-tubs/[0-9.]+${said.replace(/[()]/g, '\\$&')}$`));
    }
  } finally {
    await tubd.close();
    cleanup();
  }
});
