// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { KEY, fakeTubd, readZip, run, tempConfig } from './helpers.js';

const credFile = (config) => path.join(config, 'shebang-tubs', 'credentials.json');
const readCreds = (config) => JSON.parse(readFileSync(credFile(config), 'utf8'));

/** Writes a saved login for `url` straight into the config folder. */
function saveLogin(config, url, key = KEY) {
  const dir = path.join(config, 'shebang-tubs');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(dir, 'credentials.json'),
    JSON.stringify({ default: url, instances: { [url]: { key, keyId: 'key_1', name: 'tester@box', instance: { name: 'Fake tubs', version: '9.9.9' }, savedAt: new Date().toISOString() } } }),
    { mode: 0o600 },
  );
}

describe('design', () => {
  test('reads, sets from a file, prints the CSS, and clears the design system', async () => {
    const tubd = await fakeTubd();
    const { dir, cleanup } = tempConfig();
    try {
      saveLogin(dir, tubd.url);
      const none = await run(['design'], { config: dir });
      assert.equal(none.code, 0, none.stderr);
      assert.match(none.stdout, /None set/);
      const noCss = await run(['design', '--css'], { config: dir });
      assert.equal(noCss.code, 1);
      assert.match(noCss.stderr, /set no design system/);
      const file = path.join(dir, 'design.json');
      writeFileSync(file, 'not json');
      const bad = await run(['design', 'set', file], { config: dir });
      assert.equal(bad.code, 2);
      assert.match(bad.stderr, /is not JSON: .* help design shows the fields/);
      const body = { mode: 'light', colors: { accent: '#2c5fd4' }, fonts: { heading: 'Archivo', body: 'Archivo' } };
      writeFileSync(file, JSON.stringify(body));
      const set = await run(['design', 'set', file], { config: dir });
      assert.equal(set.code, 0, set.stderr);
      assert.deepEqual(JSON.parse(tubd.seen.find((x) => x.path === '/v1/design' && x.method === 'PUT').body.toString()), body);
      assert.match(set.stdout, /The owner chose this look/);
      const css = await run(['design', '--css'], { config: dir });
      assert.equal(css.code, 0, css.stderr);
      assert.equal(css.stdout, ':root {\n  --ds-accent: #2c5fd4;\n}\n', 'only the CSS, ready to redirect into a file');
      const json = await run(['design', '--json'], { config: dir });
      assert.equal(JSON.parse(json.stdout).set, true);
      writeFileSync(file, json.stdout);
      const again = await run(['design', 'set', file], { config: dir });
      assert.equal(again.code, 0, again.stderr);
      assert.deepEqual(JSON.parse(tubd.seen.filter((x) => x.path === '/v1/design' && x.method === 'PUT').at(-1).body.toString()), JSON.parse(json.stdout).design, 'design --json goes back in as it is');
      const cleared = await run(['design', 'clear'], { config: dir });
      assert.equal(cleared.code, 0, cleared.stderr);
      assert.match(cleared.stdout, /None set/);
      const help = (await run(['help', 'design'], { config: dir })).stdout;
      assert.match(help, /"accentText": "#ffffff"/);
      assert.match(help, /says what they like/);
    } finally {
      cleanup();
      await tubd.close();
    }
  });
});

describe('keys', () => {
  test('keeps a key from stdin, never from the command line, lists names only, and forgets it', async () => {
    const tubd = await fakeTubd();
    const { dir, cleanup } = tempConfig();
    try {
      assert.equal((await run(['login', tubd.url, '--connect', 'tubc_good'], { config: dir })).code, 0);
      const none = await run(['keys'], { config: dir });
      assert.equal(none.code, 0, none.stderr);
      assert.match(none.stdout, /^No shared keys yet\./);
      assert.match(none.stdout, /STRIPE_KEY  Stripe secret key  \(shop\)/);

      const set = await run(['keys', 'set', 'OPENAI_API_KEY', '--about', 'OpenAI'], { config: dir, input: 'sk-secret-value\n' });
      assert.equal(set.code, 0, set.stderr);
      assert.deepEqual(JSON.parse(tubd.seen.findLast((s) => s.path === '/v1/keys/OPENAI_API_KEY').body.toString()), { value: 'sk-secret-value', about: 'OpenAI' });
      assert.match(set.stdout, /^Kept OPENAI_API_KEY\.\nNow in notes \(restarted\)\.\nNot in busy: busy deploying/);
      assert.ok(!set.stdout.includes('sk-secret-value'));

      const list = await run(['keys'], { config: dir });
      assert.match(list.stdout, /OPENAI_API_KEY  OpenAI  \(15 characters, in notes\)/);
      assert.ok(!list.stdout.includes('sk-secret-value'));

      assert.equal((await run(['keys', 'set', 'OPENAI_API_KEY=sk-x'], { config: dir, input: '' })).code, 2, 'no value as an argument');
      assert.equal((await run(['keys', 'set', 'EMPTY'], { config: dir, input: '' })).code, 2, 'no empty value');

      const rm = await run(['keys', 'rm', 'OPENAI_API_KEY'], { config: dir });
      assert.equal(rm.code, 0, rm.stderr);
      assert.match(rm.stdout, /^Forgot OPENAI_API_KEY\. notes still has it in \.env\./);
      assert.notEqual((await run(['keys', 'rm', 'OPENAI_API_KEY'], { config: dir })).code, 0);
    } finally {
      cleanup();
      await tubd.close();
    }
  });
});

describe('browse', () => {
  test('lists what to fix on each page, exits 1 while there is something, and saves screenshots', async () => {
    const tubd = await fakeTubd();
    const { dir, cleanup } = tempConfig();
    try {
      assert.equal((await run(['login', tubd.url, '--connect', 'tubc_good'], { config: dir })).code, 0);
      const r = await run(['browse', 'notes'], { config: dir });
      assert.equal(r.code, 1, 'something to fix');
      assert.match(r.stdout, /^2 pages of notes at https:\/\/notes\.example\.com, signed out \(2\.4 s\), at 390 and 1280 px:/);
      assert.match(r.stdout, /\n\/  200  0\.8 s  fine\n/);
      assert.match(r.stdout, /\n\/settings  200  0\.8 s\n  - scrolls sideways at 390 px, by 120 px \(table\.list\)\n/);
      assert.match(r.stdout, /1 thing to fix\.$/m);
      assert.deepEqual(JSON.parse(tubd.seen.findLast((s) => s.path === '/v1/tubs/notes/browse').body.toString()), {});

      const api = await run(['browse', 'notes', '/health'], { config: dir });
      assert.equal(api.code, 0);
      assert.match(api.stdout, /JSON response.*Only HTTP was checked/);

      const shots = path.join(dir, 'shots');
      const one = await run(['browse', 'notes', '/', '--signed-in', '--fresh', '--start', '/login', '--pages', '3', '--shots', shots], { config: dir });
      assert.equal(one.code, 0, one.stderr);
      assert.deepEqual(JSON.parse(tubd.seen.findLast((s) => s.path === '/v1/tubs/notes/browse').body.toString()), { paths: ['/'], pages: 3, signedIn: true, fresh: true, start: '/login', shots: true });
      assert.match(one.stdout, /signed in as test-1@test-users\.shebang\.invalid/);
      assert.match(one.stdout, /Nothing to fix\.$/m);
      assert.equal(readFileSync(path.join(shots, 'home-390.jpg')).toString('hex'), 'ffd8ffd9');
      assert.ok(existsSync(path.join(shots, 'home-1280.jpg')));

      const j = await run(['browse', 'notes', '--json', '--shots', shots], { config: dir });
      assert.equal(j.code, 1);
      assert.equal(JSON.parse(j.stdout).pages[0].phone.shot, path.join(shots, 'home-390.jpg'), 'the JSON names the saved file, not the base64');
      assert.equal((await run(['browse', 'notes', '--pages', 'lots'], { config: dir })).code, 2);
    } finally {
      cleanup();
      await tubd.close();
    }
  });
});

describe('login', () => {
  test('test-login prints a sign-in link for a test user and how to open it', async () => {
    const tubd = await fakeTubd();
    const { dir, cleanup } = tempConfig();
    try {
      assert.equal((await run(['login', tubd.url, '--connect', 'tubc_good'], { config: dir })).code, 0);
      const r = await run(['test-login', 'notes', '--start', '/login', '--fresh'], { config: dir });
      assert.equal(r.code, 0, r.stderr);
      assert.deepEqual(JSON.parse(tubd.seen.find((s) => s.path === '/v1/tubs/notes/test-login').body.toString()), { start: '/login', fresh: true });
      assert.match(r.stdout, /^https:\/\/auth\.shebang\.pro\/oauth\/test-login\?ticket=t\n/);
      assert.match(r.stdout, /test-1@test-users\.shebang\.invalid/);
      assert.match(r.stdout, /starts at https:\/\/notes\.example\.com\/login/);
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('with the connect code: signed in at once, no approval, the key never printed; a wrong code says so', async () => {
    const tubd = await fakeTubd();
    const { dir, cleanup } = tempConfig();
    try {
      const r = await run(['login', tubd.url, '--connect', 'tubc_good', '--name', 'claude@laptop'], { config: dir });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(tubd.seen.filter((s) => s.path === '/v1/agent-login/device').length, 0, 'no device flow');
      assert.deepEqual(JSON.parse(tubd.seen.find((s) => s.path === '/v1/agent-login/code').body.toString()), { code: 'tubc_good', name: 'claude@laptop' });
      assert.ok(r.stdout.includes(`Logged in to Fake tubs (${tubd.url}) as claude@laptop.`));
      assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY));
      assert.equal(readCreds(dir).instances[tubd.url].key, KEY);
      const rules = await run(['rules'], { config: dir });
      assert.equal(rules.code, 0, rules.stderr);
      assert.equal(rules.stdout.trim(), '- Never spend money or sign me up for anything.\n- Use Postgres.');

      const bad = await run(['login', tubd.url, '--connect', 'tubc_old'], { config: tempConfig().dir });
      assert.equal(bad.code, 1);
      assert.match(bad.stderr, /Login with the connect code failed: that connect code is not this instance's/);
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('pending, then slow_down, then approved: saves the key 0600 in a 0700 folder and never prints it', { timeout: 30_000 }, async () => {
    const tubd = await fakeTubd({
      tokenReplies: [
        [400, { error: 'authorization_pending' }],
        [400, { error: 'slow_down' }],
        [200, null],
      ],
    });
    const { dir, cleanup } = tempConfig();
    try {
      const started = Date.now();
      const r = await run(['login', tubd.url + '/some/path/', '--name', 'tester@box'], { config: dir });
      assert.equal(r.code, 0, r.stderr);
      assert.ok(Date.now() - started >= 5000, 'slow_down adds 5 s to the interval');

      const device = tubd.seen.find((s) => s.path === '/v1/agent-login/device');
      assert.deepEqual(JSON.parse(device.body.toString()), { name: 'tester@box', url: tubd.url + '/some/path/' });
      const polls = tubd.seen.filter((s) => s.path === '/v1/agent-login/token');
      assert.equal(polls.length, 3);
      for (const p of polls) assert.deepEqual(JSON.parse(p.body.toString()), { device_code: 'dev-secret-code' });

      assert.match(r.stdout, /B C D F - G H J K/);
      assert.ok(r.stdout.includes(`${tubd.url}/#/approve/BCDF-GHJK`));
      assert.match(r.stdout, /Send this link to the owner/);
      assert.ok(r.stdout.includes(`Logged in to Fake tubs (${tubd.url}) as tester@box. Key ${KEY.slice(0, 10)}… saved to ${credFile(dir)}.`));
      assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY), 'the full key is never printed');

      assert.equal(statSync(credFile(dir)).mode & 0o777, 0o600);
      assert.equal(statSync(path.dirname(credFile(dir))).mode & 0o777, 0o700);
      const creds = readCreds(dir);
      assert.equal(creds.default, tubd.url);
      const saved = creds.instances[tubd.url];
      assert.equal(saved.key, KEY);
      assert.equal(saved.keyId, 'key_1');
      assert.equal(saved.name, 'tester@box');
      assert.deepEqual(saved.instance, { name: 'Fake tubs', version: '9.9.9' });
      assert.ok(!Number.isNaN(Date.parse(saved.savedAt)));
      assert.ok(!existsSync(path.join(dir, 'shebang-tubs', 'pending.json')), 'the pending login is cleared');
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('the default agent name is user@host', async () => {
    const tubd = await fakeTubd();
    const { dir, cleanup } = tempConfig();
    try {
      const r = await run(['login', tubd.url], { config: dir });
      assert.equal(r.code, 0, r.stderr);
      const { name } = JSON.parse(tubd.seen[0].body.toString());
      assert.match(name, /^[^@]+@.+$/);
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('a denied login stops with a clear message and saves nothing', async () => {
    const tubd = await fakeTubd({ tokenReplies: [[400, { error: 'authorization_pending' }], [400, { error: 'access_denied' }]] });
    const { dir, cleanup } = tempConfig();
    try {
      const r = await run(['login', tubd.url], { config: dir });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /owner declined/);
      assert.ok(!existsSync(credFile(dir)));
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('an expired code stops with a clear message', async () => {
    const tubd = await fakeTubd({ tokenReplies: [[400, { error: 'expired_token' }]] });
    const { dir, cleanup } = tempConfig();
    try {
      const r = await run(['login', tubd.url], { config: dir });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /expired/);
      assert.ok(!existsSync(credFile(dir)));
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('polling stops at expires_in', async () => {
    const tubd = await fakeTubd({
      device: { device_code: 'd', user_code: 'AAAA-BBBB', verification_uri_complete: 'http://x/a', expires_in: 1, interval: 0.2 },
      tokenReplies: [[400, { error: 'authorization_pending' }]],
    });
    const { dir, cleanup } = tempConfig();
    try {
      const r = await run(['login', tubd.url], { config: dir });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /expired before it was approved/);
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('--no-wait prints the link and exits; login again resumes the same code', async () => {
    const tubd = await fakeTubd();
    const { dir, cleanup } = tempConfig();
    try {
      const first = await run(['login', tubd.url, '--no-wait'], { config: dir });
      assert.equal(first.code, 0, first.stderr);
      assert.match(first.stdout, /B C D F - G H J K/);
      assert.equal(tubd.seen.filter((s) => s.path === '/v1/agent-login/token').length, 0);
      const pending = path.join(dir, 'shebang-tubs', 'pending.json');
      assert.equal(statSync(pending).mode & 0o777, 0o600);

      const second = await run(['login', tubd.url], { config: dir });
      assert.equal(second.code, 0, second.stderr);
      assert.equal(tubd.seen.filter((s) => s.path === '/v1/agent-login/device').length, 1, 'no second device request');
      assert.match(second.stdout, /Logged in to Fake tubs/);
      assert.ok(!existsSync(pending));
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('logging in again revokes the key it replaces', async () => {
    const tubd = await fakeTubd({ keys: [KEY, 'old-key-0000000000'] });
    const { dir, cleanup } = tempConfig();
    try {
      saveLogin(dir, tubd.url, 'old-key-0000000000');
      const r = await run(['login', tubd.url], { config: dir });
      assert.equal(r.code, 0, r.stderr);
      const del = tubd.seen.find((s) => s.path === '/v1/agents/self');
      assert.equal(del?.headers.authorization, 'Bearer old-key-0000000000');
      assert.equal(readCreds(dir).instances[tubd.url].key, KEY);
    } finally {
      cleanup();
      await tubd.close();
    }
  });
});

describe('with a saved key', () => {
  /** @type {Awaited<ReturnType<typeof fakeTubd>>} */
  let tubd;
  /** @type {ReturnType<typeof tempConfig>} */
  let cfg;
  before(async () => {
    tubd = await fakeTubd();
    cfg = tempConfig();
    saveLogin(cfg.dir, tubd.url);
  });
  after(async () => {
    cfg.cleanup();
    await tubd.close();
  });

  test('status prints the instance, agent and key prefix', async () => {
    const r = await run(['status'], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(tubd.url));
    assert.match(r.stdout, /Fake tubs/);
    assert.match(r.stdout, /tester@box/);
    assert.ok(r.stdout.includes(`${KEY.slice(0, 10)}…`));
    assert.ok(!r.stdout.includes(KEY));
    const s = tubd.seen.at(-1);
    assert.equal(s.path, '/v1/session');
    assert.equal(s.headers.authorization, `Bearer ${KEY}`);
    const alias = await run(['whoami'], { config: cfg.dir });
    assert.equal(alias.code, 0);
    assert.equal(alias.stdout, r.stdout);
  });

  test('JSON answers print pretty, text as it is', async () => {
    const list = await run(['list'], { config: cfg.dir });
    assert.equal(list.code, 0, list.stderr);
    assert.deepEqual(JSON.parse(list.stdout), { method: 'GET', path: '/v1/tubs', query: {} });
    assert.match(list.stdout, /\n  "method"/);
    const guide = await run(['guide'], { config: cfg.dir });
    assert.equal(guide.stdout, '# How tubs work\n\nRead this first.\n');
  });

  test('only retries an explicitly refused cluster upload, never an occupied name or failed rollout', async () => {
    const server = await fakeTubd({ deploymentReplies: [
      [409, { error: 'cluster change in progress' }], [200, { ok: true }],
      [409, { error: 'service already exists' }], [502, { error: 'cluster change in progress' }],
    ] });
    const { dir, cleanup } = tempConfig();
    try {
      saveLogin(dir, server.url);
      const file = path.join(dir, 'app.yaml');
      writeFileSync(file, 'services: {}\n');
      const args = ['cluster', 'place', 'sample', file, '2'];
      const placed = await run(args, { config: dir });
      assert.equal(placed.code, 0, placed.stderr);
      assert.match(placed.stderr, /Waiting up to two minutes/);
      assert.equal(server.seen.length, 2);
      assert.deepEqual(server.seen[0].body, server.seen[1].body);
      assert.notEqual((await run(args, { config: dir })).code, 0);
      assert.notEqual((await run(['cluster', 'roll', 'sample', file], { config: dir })).code, 0);
      assert.equal(server.seen.length, 4);
    } finally {
      cleanup();
      await server.close();
    }
  });

  test('cluster and fleet pack code folders, keep prepared uploads intact and reject bad paths locally', async () => {
    const dir = path.join(cfg.dir, 'pool-code');
    mkdirSync(dir);
    const compose = path.join(dir, 'compose.yaml');
    writeFileSync(compose, 'services: {}\n');
    writeFileSync(path.join(dir, '.env'), 'LOCAL=private');
    writeFileSync(path.join(dir, '.tubignore'), 'scratch\n');
    writeFileSync(path.join(dir, 'scratch'), 'ignored');
    for (const [args, url] of [
      [['cluster', 'place', 'sample', dir, '2'], '/v1/cluster/services/sample'],
      [['cluster', 'roll', 'sample', dir], '/v1/cluster/roll/sample'],
      [['fleet', 'a', 'sample', 'deploy', dir], '/v1/fleet/workers/a/tubs/sample'],
    ]) {
      const result = await run(args, { config: cfg.dir });
      assert.equal(result.code, 0, result.stderr);
      const last = tubd.seen.at(-1);
      assert.equal(last.method, 'PUT');
      assert.equal(last.path, url);
      assert.deepEqual([...readZip(last.body).keys()].sort(), ['.tubignore', 'compose.yaml']);
    }
    const raw = await run(['cluster', 'roll', 'sample', compose], { config: cfg.dir });
    assert.equal(raw.code, 0, raw.stderr);
    assert.deepEqual(tubd.seen.at(-1).body, readFileSync(compose));
    const count = tubd.seen.length;
    const bad = await run(['cluster', 'place', 'sample', path.join(dir, 'absent'), '2'], { config: cfg.dir });
    assert.notEqual(bad.code, 0);
    assert.match(bad.stderr, /No such deployment path/);
    assert.equal(tubd.seen.length, count);
  });

  test('commands map to the API', async () => {
    const cases = [
      [['logs', 'notes', '--service', 'app', '--tail', '50'], 'GET', '/v1/tubs/notes/logs', { service: 'app', tail: '50' }],
      [['delete', 'notes', '--confirm', 'notes'], 'DELETE', '/v1/tubs/notes', { confirm: 'notes' }],
      [['revert', 'notes', 'abc123'], 'POST', '/v1/tubs/notes/revert', {}, { version: 'abc123' }],
      [['restore', 'notes', 's1', '--code'], 'POST', '/v1/tubs/notes/snapshots/s1/restore', {}, { code: true }],
      [['domain', 'notes', 'my-notes', '--domain', 'example.com'], 'PUT', '/v1/tubs/notes/domain', {}, { label: 'my-notes', domain: 'example.com' }],
      [['icon', 'notes', 'notebook', '--color', '#336699'], 'PUT', '/v1/tubs/notes/icon', {}, { icon: 'notebook', color: '#336699' }],
      [['github', 'create', 'my-repo', '--public'], 'POST', '/v1/github/repos', {}, { name: 'my-repo', private: false }],
      [['source', 'notes', 'me/notes', '--branch', 'main'], 'PUT', '/v1/tubs/notes/source', {}, { repo: 'me/notes', branch: 'main' }],
      [['check', 'notes', '--force'], 'POST', '/v1/tubs/notes/source/check', {}, { force: true }],
      [['env', 'notes'], 'GET', '/v1/tubs/notes/env', {}, undefined],
      [['env', 'notes', '--reveal'], 'GET', '/v1/tubs/notes/env', { reveal: 'true' }, undefined],
      [['env', 'notes', 'A=1', 'B=x=y', '--unset', 'OLD', '--apply'], 'PUT', '/v1/tubs/notes/env', {}, { values: { A: '1', B: 'x=y', OLD: null }, apply: true }],
      [['files', 'notes', 'db'], 'GET', '/v1/tubs/notes/files', { path: 'db' }],
      [['pause', 'notes'], 'POST', '/v1/tubs/notes/power/pause', {}],
      [['password', 'notes', '--user', 'ana'], 'PUT', '/v1/tubs/notes/gate', {}, { user: 'ana' }],
      [['password', 'notes', 'off'], 'DELETE', '/v1/tubs/notes/gate', {}],
      [['maintenance', 'notes', 'on', '--message', 'Back at 5'], 'POST', '/v1/tubs/notes/maintenance', {}, { message: 'Back at 5' }],
      [['maintenance', 'notes', 'off'], 'DELETE', '/v1/tubs/notes/maintenance', {}],
      [['network', 'set', 'data', '100.96.19.0/24', 'restricted'], 'PUT', '/v1/mesh/head/networks/data', {}, { subnet: '100.96.19.0/24', defaultDeny: true, isolated: false, enforce: true }],
      [['network', 'move', 'pg', 'data'], 'PUT', '/v1/mesh/head/nodes/pg', {}, { network: 'data' }],
      [['network', 'allow', 'api', 'node:pg', '5432/tcp'], 'POST', '/v1/mesh/head/rules', {}, { from: 'api', to: 'node:pg', ports: ['5432/tcp'] }],
      [['network', 'check', 'api1', 'pg', 'tcp', '5432'], 'GET', '/v1/mesh/head/check', { from: 'api1', to: 'pg', protocol: 'tcp', port: '5432' }],
      [['network', 'traffic'], 'GET', '/v1/mesh/head/traffic', {}],
      [["mesh", "notes", "on"], "PUT", "/v1/tubs/notes/mesh", {}, { on: true }],
      [["owners"], "GET", "/v1/owners", {}, undefined],
      [['cluster', 'plan', 'demo', '1', '512', '1024'], 'GET', '/v1/cluster/plan/demo', { cpu: '1', memoryMiB: '512', diskMiB: '1024' }],
      [['cluster', 'list'], 'GET', '/v1/cluster/services', {}],
      [['cluster', 'status', 'demo'], 'GET', '/v1/cluster/services/demo', {}],
      [['cluster', 'move', 'demo', 'a', 'b', '--confirm', 'demo'], 'POST', '/v1/cluster/move/demo', {}, { source: 'a', destination: 'b', confirm: 'demo' }],
      [["fleet"], "GET", "/v1/fleet", {}, undefined],
      [["fleet", "worker-1", "notes", "start"], "POST", "/v1/fleet/workers/worker-1/tubs/notes", {}, { operation: "start" }],
      [["address", "notes", "@", "example.com"], "POST", "/v1/tubs/notes/addresses", {}, { label: "@", domain: "example.com" }],
      [["redirect", "notes", "example.com", "www"], "PUT", "/v1/tubs/notes/redirect", {}, { domain: "example.com", target: "www" }],
      [["scan", "notes", "nightly"], "PUT", "/v1/tubs/notes/scan", {}, { nightly: true }],
      [["terminal-limits", "4", "15"], "PUT", "/v1/terminal/limits", {}, { concurrent: 4, idleMinutes: 15 }],
      [["retention", "notes", "14"], "PUT", "/v1/tubs/notes/snapshots/limits", {}, { maxAgeDays: 14 }],
      [['redeploy', 'notes'], 'POST', '/v1/tubs/notes/redeploy', {}, {}],
      [['redeploy', 'notes', '--no-cache', '--wait', '--revert-on-failure'], 'POST', '/v1/tubs/notes/redeploy', {}, { noCache: true, wait: true, onFailure: 'revert' }],
      [['hook', 'notes'], 'POST', '/v1/tubs/notes/hook', {}],
      [['hook', 'notes', 'off'], 'DELETE', '/v1/tubs/notes/hook', {}],
      [['registry'], 'GET', '/v1/registries', {}],
      [['registry', 'ghcr.io', 'off'], 'DELETE', '/v1/registries/ghcr.io', {}],
      [['resume', 'notes'], 'POST', '/v1/tubs/notes/power/resume', {}],
      [['stats'], 'GET', '/v1/stats', {}],
      [['stats', 'notes'], 'GET', '/v1/tubs/notes/stats', {}],
      [['images'], 'GET', '/v1/images', {}],
      [['images', 'prune'], 'POST', '/v1/images/prune', {}],
      [['start', 'notes'], 'POST', '/v1/tubs/notes/start', {}],
      [['limits', 'notes'], 'GET', '/v1/tubs/notes/limits', {}],
      [['disk', 'notes'], 'GET', '/v1/tubs/notes/disk', {}],
      [['disk', 'notes', 'on'], 'PUT', '/v1/tubs/notes/disk', {}, { disk: true }],
      [['disk', 'notes', '--max', '500G'], 'PUT', '/v1/tubs/notes/disk', {}, { maxBytes: '500G' }],
      [['disk', 'notes', 'off'], 'PUT', '/v1/tubs/notes/disk', {}, { disk: false }],
      [['limits', 'notes', 'off'], 'PUT', '/v1/tubs/notes/limits', {}, { mode: 'off' }],
      [['limits', 'notes', 'fair', '--priority', 'high'], 'PUT', '/v1/tubs/notes/limits', {}, { mode: 'fair', priority: 'high' }],
      [['limits', 'notes', 'capped', '--cpus', '1.5', '--memory', '512M', '--memory-high', '400M', '--pids', '200'], 'PUT', '/v1/tubs/notes/limits', {}, { mode: 'capped', cpus: 1.5, memory: '512M', memoryHigh: '400M', pids: 200 }],
    ];
    for (const [args, method, p, q, body] of cases) {
      const r = await run(/** @type {string[]} */ (args), { config: cfg.dir });
      assert.equal(r.code, 0, `${args.join(' ')}: ${r.stderr}`);
      const s = tubd.seen.at(-1);
      assert.equal(s.method, method, args.join(' '));
      assert.equal(s.path, p, args.join(' '));
      assert.deepEqual(Object.fromEntries(s.query), q, args.join(' '));
      if (body) assert.deepEqual(JSON.parse(s.body.toString()), body, args.join(' '));
    }
    {
      const r = await run(['registry', 'ghcr.io', '--user', 'braven', '--password-env', 'REG_TOKEN'], { config: cfg.dir, env: { REG_TOKEN: 'ghp_secret' } });
      assert.equal(r.code, 0, r.stderr);
      const s = tubd.seen.at(-1);
      assert.equal(s.method, 'PUT');
      assert.equal(s.path, '/v1/registries');
      assert.deepEqual(JSON.parse(s.body.toString()), { host: 'ghcr.io', username: 'braven', password: 'ghp_secret' });
      const no = await run(['registry', 'ghcr.io', '--user', 'braven'], { config: cfg.dir });
      assert.equal(no.code, 2, 'the password only from a variable');
    }
  });

  test('logs --follow prints lines as they come until the stream ends', async () => {
    const r = await run(['logs', 'notes', '-f', '--tail', '5'], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'web-1  | one\nweb-1  | two\nweb-1  | three\n');
    assert.deepEqual(Object.fromEntries(tubd.seen.at(-1).query), { tail: '5', follow: '1' });
  });

  test('start --wait waits on tubd and prints the health; images with another word is refused', async () => {
    const r = await run(['start', 'notes', '--wait', '--timeout', '120'], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { started: 'notes', health: { state: 'healthy', services: [], timeout: '120' } });
    assert.match(r.stderr, /Waiting for notes to be up \(at most 120 s\)/);
    assert.equal((await run(['images', 'delete'], { config: cfg.dir })).code, 2);
    assert.equal((await run(['limits', 'notes', 'capped'], { config: cfg.dir })).code, 2, 'capped with no cap');
    assert.equal((await run(['limits', 'notes', 'unlimited'], { config: cfg.dir })).code, 2);
    assert.equal((await run(['start', 'notes', '--wait', '--timeout', 'soon'], { config: cfg.dir })).code, 2);
  });

  test('health checks an existing tub without starting or deploying it', async () => {
    const before = tubd.seen.length;
    const ok = await run(['health', 'notes'], { config: cfg.dir });
    assert.equal(ok.code, 0, ok.stderr);
    assert.deepEqual(JSON.parse(ok.stdout), { state: 'healthy', services: [], timeout: '30' });
    const bad = await run(['health', 'broken', '--timeout', '12'], { config: cfg.dir });
    assert.equal(bad.code, 1);
    assert.equal(JSON.parse(bad.stdout).reason, 'web keeps restarting');
    assert.equal((await run(['health', 'notes', '--timeout', '0'], { config: cfg.dir })).code, 2);
    assert.deepEqual(tubd.seen.slice(before).map((s) => [s.method, s.path, s.query.get('timeout')]), [
      ['GET', '/v1/tubs/notes/wait', '30'],
      ['GET', '/v1/tubs/broken/wait', '12'],
    ]);
  });

  test('database backups are private, never overwritten and require confirmation on restore', async () => {
    const file = path.join(cfg.dir, 'backup.dump');
    const db = ['database', 'notes', 'db', 'postgres'];
    const options = { config: cfg.dir };
    const exported = await run([...db, 'export', file], options);
    assert.equal(exported.code, 0, exported.stderr);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const dump = Buffer.from([0, 255, 42]);
    writeFileSync(file, dump);
    assert.notEqual((await run([...db, 'export', file], options)).code, 0);
    assert.deepEqual(readFileSync(file), dump);
    const before = tubd.seen.length;
    assert.equal((await run([...db, 'restore', file], options)).code, 2);
    assert.equal(tubd.seen.length, before);
    const restored = await run([...db, 'restore', file, '--confirm', 'notes'], options);
    assert.equal(restored.code, 0, restored.stderr);
    const request = tubd.seen.at(-1);
    assert.equal(request.path, '/v1/tubs/notes/database/db/postgres');
    assert.deepEqual(request.body, dump);
    assert.equal(request.query.get('confirm'), 'notes');
  });

  test('delete without a matching --confirm sends nothing', async () => {
    const before = tubd.seen.length;
    const r = await run(['delete', 'notes'], { config: cfg.dir });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--confirm notes/);
    assert.equal(tubd.seen.length, before);
  });

  test('a tubd error prints {error} to stderr and exits 1', async () => {
    const r = await run(['get', 'missing'], { config: cfg.dir });
    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /no tub named missing/);
  });

  test('the api escape hatch sends any method, path and body', async () => {
    const r = await run(['api', 'post', '/v1/tubs/notes/external', '{"url":"https://notes.example.com"}'], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { method: 'POST', path: '/v1/tubs/notes/external', query: {}, body: { url: 'https://notes.example.com' } });
    const s = tubd.seen.at(-1);
    assert.equal(s.headers['content-type'], 'application/json');
    assert.equal(s.headers.authorization, `Bearer ${KEY}`);

    const file = path.join(cfg.dir, 'body.json');
    writeFileSync(file, '{"maxCount": 3}');
    const r2 = await run(['api', 'PUT', '/v1/tubs/notes/snapshots/limits', `@${file}`], { config: cfg.dir });
    assert.equal(r2.code, 0, r2.stderr);
    assert.deepEqual(JSON.parse(r2.stdout).body, { maxCount: 3 });

    const bad = await run(['api', 'GET', 'v1/tubs'], { config: cfg.dir });
    assert.equal(bad.code, 2);
  });

  test('export --template writes the zip and asks for kind "template"', async () => {
    const r = await run(['export', 'notes', '--template'], { config: cfg.dir, cwd: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    const s = tubd.seen.at(-1);
    assert.equal(s.path, '/v1/tubs/notes/export');
    assert.deepEqual(JSON.parse(s.body.toString()), { kind: 'template', offline: false });
    const file = path.join(cfg.dir, 'notes-template.tub.zip');
    assert.equal(readFileSync(file, 'utf8'), 'PK-fake-zip-bytes');
    assert.equal(JSON.parse(r.stdout).saved, file);
  });

  test('export takes its passphrase from the named variable, -o names the file', async () => {
    const out = path.join(cfg.dir, 'full.zip');
    const r = await run(['export', 'notes', '--offline', '--passphrase-env', 'TUB_PHRASE', '-o', out], { config: cfg.dir, env: { TUB_PHRASE: 'correct horse' } });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(tubd.seen.at(-1).body.toString()), { kind: 'full', offline: true, passphrase: 'correct horse' });
    assert.ok(existsSync(out));
    const missing = await run(['export', 'notes', '--passphrase-env', 'NOT_SET_ANYWHERE'], { config: cfg.dir });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /NOT_SET_ANYWHERE/);
  });

  test('import sends an export zip as it is to a new tub, named after the file', async () => {
    const zipFile = path.join(cfg.dir, 'missing.tub.zip');
    writeFileSync(zipFile, Buffer.from('PK\u0003\u0004export-bytes'));
    const r = await run(['import', zipFile, '--passphrase-env', 'TUB_PHRASE'], { config: cfg.dir, env: { TUB_PHRASE: 'p4ss' } });
    assert.equal(r.code, 0, r.stderr);
    const s = tubd.seen.at(-1);
    assert.deepEqual([s.method, s.path, s.headers['content-type'], s.headers['x-tub-passphrase']], ['PUT', '/v1/tubs/missing', 'application/zip', 'p4ss']);
    assert.deepEqual(s.body, readFileSync(zipFile), 'the zip as it is: data, dumps and .env included');
    assert.match(r.stderr, /Importing .* as missing, with its data/);

    const taken = path.join(cfg.dir, 'notes.tub.zip');
    writeFileSync(taken, Buffer.from('PK\u0003\u0004x'));
    const exists = await run(['import', taken], { config: cfg.dir });
    assert.equal(exists.code, 2);
    assert.match(exists.stderr, /notes already exists here: import makes a new tub/);
    const notZip = path.join(cfg.dir, 'plain.zip');
    writeFileSync(notZip, 'hello');
    assert.match((await run(['import', notZip, '--name', 'missing'], { config: cfg.dir })).stderr, /is not a zip file/);
  });

  test('a mistaken parent-folder deploy never uploads this CLI’s own login', async () => {
    const parent = path.join(cfg.dir, 'workspace');
    const config = path.join(parent, 'cfg');
    saveLogin(config, tubd.url);
    const app = path.join(parent, 'app');
    mkdirSync(app);
    writeFileSync(path.join(app, 'index.html'), '<title>Example</title>');
    const before = tubd.seen.length;
    const wrong = await run(['deploy', '.', '--name', 'demo'], { config, cwd: parent });
    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /sign-in.*app folder/);
    assert.equal(tubd.seen.length, before, 'nothing reached the instance');
    assert.equal((await run(['deploy', 'app', '--name', 'demo'], { config, cwd: parent })).code, 0);
    writeFileSync(path.join(parent, '.tubignore'), 'cfg/\n');
    assert.equal((await run(['deploy', '.', '--name', 'demo'], { config, cwd: parent })).code, 0);
    assert.ok(!readZip(tubd.seen.at(-1).body).has('cfg/shebang-tubs/credentials.json'));
  });

  test('deploy says data/ and restore/ stay behind when the tub is new', async () => {
    const dir = path.join(cfg.dir, 'withdata');
    for (const [rel, text] of Object.entries({ 'tub.yaml': 'name: missing\n', 'compose.yaml': 'services: {}\n', 'restore/app.dump': 'dump' })) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    const r = await run(['deploy', dir], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /restore\/ stays here: deploy carries code only, so missing starts with no data\. .*import the zip/);
    const existing = await run(['deploy', dir, '--name', 'notes'], { config: cfg.dir });
    assert.doesNotMatch(existing.stderr, /stays here/, 'an existing tub keeps its own data: nothing to say');
  });

  test('deploy zips the folder, leaves out what it should, and names the tub from tub.yaml', async () => {
    const tub = path.join(cfg.dir, 'mytub');
    const files = {
      'tub.yaml': '# a tub\nname: notes-app   # the name\ntemplate: standard\nservices:\n  name: not-this\n',
      'compose.yaml': 'services: {}\n',
      'src/index.js': 'console.log("hi");\n'.repeat(100),
      'src/ünïcode.txt': 'utf-8 name\n',
      'run.sh': '#!/bin/sh\necho hi\n',
      'data/db.sqlite': 'secret data',
      'restore/dump.sql': 'dump',
      'images/app.tar': 'image',
      '.env': 'SECRET=1',
      'deployment.yaml': 'local: true',
      'sub/deployment.yaml': 'kept: nested deployment.yaml is code',
      'sub/data/kept.txt': 'only top-level data/ is left out',
      '.git/HEAD': 'ref',
      'sub/.git/HEAD': 'ref',
      'node_modules/x/index.js': 'x',
      'web/node_modules/y/index.js': 'y',
      'build/out.js': 'built',
      'notes.local': 'ignored by prefix',
      '.tubignore': '# build output\nbuild/\nnotes.local\n',
    };
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(tub, rel)), { recursive: true });
      writeFileSync(path.join(tub, rel), text);
    }
    chmodSync(path.join(tub, 'run.sh'), 0o755);
    symlinkSync('compose.yaml', path.join(tub, 'link.yaml'));

    const r = await run(['deploy', tub, '--passphrase-env', 'TUB_PHRASE'], { config: cfg.dir, env: { TUB_PHRASE: 'p4ss' } });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /Skipped symlink link\.yaml/);
    assert.equal(JSON.parse(r.stdout).deployed, 'notes-app');

    const s = tubd.seen.at(-1);
    assert.equal(s.method, 'PUT');
    assert.equal(s.path, '/v1/tubs/notes-app');
    assert.equal(s.headers['content-type'], 'application/zip');
    assert.equal(s.headers['x-tub-passphrase'], 'p4ss');

    const zip = readZip(s.body);
    assert.deepEqual([...zip.keys()].sort(), [
      '.tubignore', 'compose.yaml', 'run.sh', 'src/index.js', 'src/ünïcode.txt', 'sub/data/kept.txt', 'sub/deployment.yaml', 'tub.yaml',
    ]);
    assert.equal(zip.get('src/index.js')?.data.toString(), files['src/index.js']);
    assert.equal(zip.get('src/ünïcode.txt')?.flags & 0x0800, 0x0800);
    assert.equal(zip.get('run.sh')?.mode, 0o100755);
    assert.equal((zip.get('tub.yaml')?.mode ?? 0) & 0o170000, 0o100000);

    // A real unzip, when there is one, agrees with the reader above.
    const zipFile = path.join(cfg.dir, 'uploaded.zip');
    writeFileSync(zipFile, s.body);
    let names;
    try {
      execFileSync('unzip', ['-tq', zipFile], { stdio: 'ignore' });
      names = execFileSync('unzip', ['-Z1', zipFile]).toString().trim().split('\n').sort();
    } catch (err) {
      if (/** @type {any} */ (err).code !== 'ENOENT') throw err;
    }
    if (names) assert.deepEqual(names, [...zip.keys()].sort());
  });

  test('deploy --add-env sends that file as the .env, and only then', async () => {
    const dir = path.join(cfg.dir, 'withenv');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'tub.yaml'), 'name: notes\n');
    writeFileSync(path.join(dir, 'compose.yaml'), 'services: {}\n');
    writeFileSync(path.join(dir, '.env'), 'LOCAL=dev\n');
    writeFileSync(path.join(cfg.dir, 'first.env'), 'API_KEY=k1\n');
    const r = await run(['deploy', dir, '--add-env', path.join(cfg.dir, 'first.env'), '--no-cache'], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    const s = tubd.seen.at(-1);
    assert.equal(s.query.get('noCache'), 'true');
    const zip = readZip(s.body);
    assert.equal(zip.get('.env')?.data.toString(), 'API_KEY=k1\n', 'the named file, not the folder\'s .env');
    assert.equal((zip.get('.env')?.mode ?? 0) & 0o777, 0o600);
    await run(['deploy', dir], { config: cfg.dir });
    assert.equal(readZip(tubd.seen.at(-1).body).has('.env'), false);
    assert.equal((await run(['deploy', dir, '--add-env', path.join(cfg.dir, 'missing.env')], { config: cfg.dir })).code, 2);
  });

  test('deploy --wait prints the deploy and its health, and exits 1 when the tub failed', async () => {
    const dir = path.join(cfg.dir, 'waiting');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'tub.yaml'), 'name: notes\n');
    writeFileSync(path.join(dir, 'compose.yaml'), 'services: {}\n');
    const ok = await run(['deploy', dir, '--wait'], { config: cfg.dir });
    assert.equal(ok.code, 0, ok.stderr);
    const okOut = JSON.parse(ok.stdout);
    assert.equal(okOut.deployed, 'notes');
    assert.equal(okOut.health.state, 'healthy');
    const bad = await run(['deploy', dir, '--wait', '--name', 'broken'], { config: cfg.dir });
    assert.equal(bad.code, 1);
    const badOut = JSON.parse(bad.stdout);
    assert.deepEqual([badOut.health.state, badOut.health.reason, badOut.health.logs], ['failed', 'web keeps restarting', 'boom\n']);
    const reverted = await run(['deploy', dir, '--revert-on-failure'], { config: cfg.dir });
    assert.equal(reverted.code, 1);
    assert.equal(JSON.parse(reverted.stdout).reverted.from, 'broken-sha');
  });

  test('deploy --wait shows warnings in progress before waiting and preserves them in JSON', async () => {
    const dir = path.join(cfg.dir, 'ephemeral');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), '{}');
    const r = await run(['deploy', dir, '--name', 'ephemeral', '--wait'], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /Warning: No persistent volume\nWaiting for ephemeral/);
    assert.equal(JSON.parse(r.stdout).warnings[0].message, 'No persistent volume');
    assert.match((await run(['deploy', '--help'], { config: cfg.dir })).stdout, /Compose volume/);
  });

  test('a failed redeploy exits 1 when waiting, even when the previous version was restored', async () => {
    for (const flag of ['--wait', '--revert-on-failure']) {
      const failed = await run(['redeploy', 'broken', flag], { config: cfg.dir });
      assert.equal(failed.code, 1);
      const result = JSON.parse(failed.stdout);
      assert.equal(result.health.reason, 'web keeps restarting');
      assert.equal(!!result.reverted, flag === '--revert-on-failure');
      assert.equal((await run(['redeploy', 'notes', flag], { config: cfg.dir })).code, 0);
    }
    assert.equal((await run(['redeploy', 'broken'], { config: cfg.dir })).code, 0, 'without a wait, only acceptance is known');
  });

  test('deploy warns before uploading a tub on shebang accounts with no account page', async () => {
    const dir = path.join(cfg.dir, 'accounts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'compose.yaml'), 'services: {}\n');
    const shapes = [
      ['name: notes\nauth: shebang\n', true],
      ['name: notes\nauth: {provider: sherlock, callbacks: [/cb]}\n', true],
      ['name: notes\nauth:\n  callbacks: [/cb]\n  provider: sherlock\n', true],
      ['name: notes\nauth: sherlock\naccount: /settings/account\n', false],
      ['name: notes\nauth:\n  provider: clerk\nshebang: [mqtt]\n', false],
    ];
    for (const [yaml, warns] of shapes) {
      writeFileSync(path.join(dir, 'tub.yaml'), String(yaml));
      const r = await run(['deploy', dir], { config: cfg.dir });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(/names no account page/.test(r.stderr), warns, String(yaml));
    }
  });

  test('a deploy that fails its checks prints each reason', async () => {
    const dir = path.join(cfg.dir, 'unchecked');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'tub.yaml'), 'name: unchecked\n');
    writeFileSync(path.join(dir, 'compose.yaml'), 'services: {}\n');
    const r = await run(['deploy', dir], { config: cfg.dir });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the tub did not pass checks:\n- tub\.yaml names no account page\n- db: mounts the Docker socket/);
  });

  test('deploy takes a plain site name from Wrangler, after --name and tub.yaml', async () => {
    const dir = path.join(cfg.dir, 'site-name');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'index.html'), 'ok');
    const wrangler = path.join(dir, 'wrangler.jsonc');
    writeFileSync(wrangler, '{ // a site\n "name":"reading-room", "assets":{"directory":"."}, }');
    const deploy = (...args) => run(['deploy', dir, ...args], { config: cfg.dir });
    assert.equal((await deploy('--wait')).code, 0);
    assert.ok(tubd.seen.some((s) => s.method === 'PUT' && s.path === '/v1/tubs/reading-room'));
    assert.equal((await deploy('--pack', 'static')).code, 2);
    writeFileSync(wrangler, '{"name":"bad/name","assets":{"directory":"."}}');
    const invalid = await deploy();
    assert.equal(invalid.code, 2);
    assert.match(invalid.stderr, /wrangler.jsonc.*--name/);
    writeFileSync(wrangler, '{"name":"reading-room","assets":{"directory":"."}}');
    writeFileSync(path.join(dir, 'Dockerfile'), 'FROM scratch');
    const dockerfile = await deploy();
    assert.equal(dockerfile.code, 2, 'Dockerfile wins over Wrangler');
    assert.match(dockerfile.stderr, /Pass --name <tub>.*existing name updates/);
    writeFileSync(path.join(dir, 'compose.yml'), 'services: {}');
    assert.equal((await deploy('--pack', 'site')).code, 2, 'Compose owns the folder');
    writeFileSync(path.join(dir, 'tub.yaml'), 'name: another-name\n');
    assert.equal((await deploy()).code, 0);
    assert.equal(tubd.seen.at(-1).path, '/v1/tubs/another-name');
    assert.equal((await deploy('--name', 'chosen')).code, 0);
    assert.equal(tubd.seen.at(-1).path, '/v1/tubs/chosen');
  });

  test('deploy --name overrides tub.yaml; a folder without either is refused', async () => {
    const tub = path.join(cfg.dir, 'nameless');
    mkdirSync(tub, { recursive: true });
    writeFileSync(path.join(tub, 'compose.yaml'), 'services: {}\n');
    const refused = await run(['deploy', tub], { config: cfg.dir });
    assert.equal(refused.code, 2);
    assert.match(refused.stderr, /no tub\.yaml/);
    const r = await run(['deploy', tub, '--name', 'other'], { config: cfg.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(tubd.seen.at(-1).path, '/v1/tubs/other');
    assert.equal(tubd.seen.at(-1).headers['x-tub-passphrase'], undefined);
  });
});

describe('keys the instance refuses', () => {
  test('a 401 tells the agent to log in again', async () => {
    const tubd = await fakeTubd({ keys: ['some-other-key'] });
    const { dir, cleanup } = tempConfig();
    try {
      saveLogin(dir, tubd.url);
      const r = await run(['list'], { config: dir });
      assert.equal(r.code, 1);
      assert.equal(r.stderr.trim(), `Not logged in to ${tubd.url} (or the key was revoked). Run: npx -y shebang-tubs login ${tubd.url}`);
      const st = await run(['status'], { config: dir });
      assert.equal(st.code, 1);
    } finally {
      cleanup();
      await tubd.close();
    }
  });

  test('status without any login exits 1', async () => {
    const { dir, cleanup } = tempConfig();
    try {
      const r = await run(['status'], { config: dir });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /Not logged in/);
    } finally {
      cleanup();
    }
  });
});

test('logout revokes the key on the server and removes it from the file', async () => {
  const tubd = await fakeTubd();
  const { dir, cleanup } = tempConfig();
  try {
    saveLogin(dir, tubd.url);
    const r = await run(['logout'], { config: dir });
    assert.equal(r.code, 0, r.stderr);
    const del = tubd.seen.find((s) => s.method === 'DELETE' && s.path === '/v1/agents/self');
    assert.equal(del?.headers.authorization, `Bearer ${KEY}`);
    assert.ok(!tubd.keys.has(KEY));
    assert.match(r.stdout, /revoked/);
    assert.ok(!r.stdout.includes(KEY));
    assert.ok(!existsSync(credFile(dir)));

    // Logging out of a key the server already forgot still clears the file.
    saveLogin(dir, tubd.url);
    const again = await run(['logout', '--url', tubd.url], { config: dir });
    assert.equal(again.code, 0, again.stderr);
    assert.ok(!existsSync(credFile(dir)));
  } finally {
    cleanup();
    await tubd.close();
  }
});

test('--url picks one of several saved instances', async () => {
  const a = await fakeTubd({ keys: ['key-a-000000000'] });
  const b = await fakeTubd({ keys: ['key-b-000000000'] });
  const { dir, cleanup } = tempConfig();
  try {
    const now = new Date().toISOString();
    mkdirSync(path.join(dir, 'shebang-tubs'), { recursive: true });
    writeFileSync(credFile(dir), JSON.stringify({ default: a.url, instances: { [a.url]: { key: 'key-a-000000000', savedAt: now }, [b.url]: { key: 'key-b-000000000', savedAt: now } } }));
    assert.equal((await run(['list'], { config: dir })).code, 0);
    assert.equal(a.seen.length, 1);
    const r = await run(['list', '--url', b.url + '/'], { config: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(b.seen.at(-1)?.headers.authorization, 'Bearer key-b-000000000');
  } finally {
    cleanup();
    await a.close();
    await b.close();
  }
});

test('SHEBANG_TUBS_URL and SHEBANG_TUBS_KEY together work without the file', async () => {
  const tubd = await fakeTubd();
  const { dir, cleanup } = tempConfig();
  try {
    const r = await run(['instance'], { config: dir, env: { SHEBANG_TUBS_URL: tubd.url + '/', SHEBANG_TUBS_KEY: KEY } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(tubd.seen.at(-1)?.path, '/v1/instance');
    assert.equal(tubd.seen.at(-1)?.headers.authorization, `Bearer ${KEY}`);
    assert.ok(!existsSync(credFile(dir)));
    const st = await run(['status'], { config: dir, env: { SHEBANG_TUBS_URL: tubd.url, SHEBANG_TUBS_KEY: KEY } });
    assert.equal(st.code, 0, st.stderr);
    assert.match(st.stdout, /from SHEBANG_TUBS_KEY/);
    assert.ok(!st.stdout.includes(KEY));
  } finally {
    cleanup();
    await tubd.close();
  }
});

test('projects: every project, or one by name', async () => {
  const tubd = await fakeTubd();
  const { dir, cleanup } = tempConfig();
  try {
    const env = { SHEBANG_TUBS_URL: tubd.url, SHEBANG_TUBS_KEY: KEY };
    await run(['projects'], { config: dir, env });
    assert.equal(tubd.seen.at(-1)?.path, '/v1/projects');
    await run(['projects', 'notes'], { config: dir, env });
    assert.equal(tubd.seen.at(-1)?.path, '/v1/projects/notes');
    assert.equal(tubd.seen.at(-1)?.method, 'GET');
  } finally {
    cleanup();
    await tubd.close();
  }
});

test('guide: the instance copy when it answers, the bundled one when not, and topics', async () => {
  const tubd = await fakeTubd();
  const { dir, cleanup } = tempConfig();
  try {
    const env = { SHEBANG_TUBS_URL: tubd.url, SHEBANG_TUBS_KEY: KEY };
    // This fake tubd has no topics (an older instance): the bundled topic, with the instance's address.
    const topic = await run(['guide', 'accounts'], { config: dir, env });
    assert.equal(topic.code, 0, topic.stderr);
    assert.match(topic.stdout, /^# Sign-in and accounts/);
    assert.match(topic.stdout, /account: \/settings\/account/);
    assert.match(topic.stderr, /bundled with shebang-tubs/);
    // Not logged in anywhere: still works, offline.
    const offline = await run(['guide'], { config: dir });
    assert.equal(offline.code, 0, offline.stderr);
    assert.match(offline.stdout, /<instance URL>/);
    assert.match(offline.stdout, /Read a topic file before you work on that area\.\n$/);
    assert.ok(!offline.stdout.includes('{{'));
    const bad = await run(['guide', 'nope'], { config: dir });
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /accounts, services, relay, data, ui, commands, format/);
  } finally {
    cleanup();
    await tubd.close();
  }
});

test('help, command --help and unknown commands', async () => {
  const { dir, cleanup } = tempConfig();
  try {
    const help = await run(['help'], { config: dir });
    assert.equal(help.code, 0);
    for (const c of ['login', 'deploy', 'export', 'api', 'put-file', 'auth-providers']) assert.match(help.stdout, new RegExp(`\\n  ${c}\\b`));
    const one = await run(['deploy', '--help'], { config: dir });
    assert.equal(one.code, 0);
    assert.match(one.stdout, /^Usage: npx -y shebang-tubs deploy <dir>/);
    const unknown = await run(['frobnicate'], { config: dir });
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /Unknown command "frobnicate"/);
    assert.match(unknown.stderr, /Commands:/);
    const badFlag = await run(['list', '--nope'], { config: dir });
    assert.equal(badFlag.code, 2);
  } finally {
    cleanup();
  }
});
