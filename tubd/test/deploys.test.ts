// The deploy workflow without Docker: required keys in tub.yaml, the deploy
// hook's token, and private registry logins (with a stand-in docker login).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { registry } from '../src/actions/catalog/index.ts';
import { parseMeta } from '../src/meta.ts';
import { Registries, registryKey } from '../src/modules/registries/registries.ts';
import { pulledServicesOf, TubStore } from '../src/store.ts';

describe('required keys', () => {
  it('takes required: true on a need, and nothing else there', () => {
    const meta = parseMeta('name: notes\nneeds: [SMTP_HOST, {key: API_KEY, about: "from the provider", required: true}]\n');
    assert.deepEqual(meta.needs, [{ key: 'SMTP_HOST' }, { key: 'API_KEY', about: 'from the provider', required: true }]);
    assert.deepEqual(parseMeta('name: notes\nneeds: [{key: A, required: false}]\n').needs, [{ key: 'A' }]);
    assert.throws(() => parseMeta('name: notes\nneeds: [{key: A, required: "yes"}]\n'), /required is true or false/);
  });
});

describe('a deploy keeps the tub\'s settings', () => {
  it('names every field of a tub\'s record in the record a deploy writes', async () => {
    // A deploy writes the record anew from the one before. A field left out is silently dropped
    // by the next deploy (as gate, maintenance and hook were in 0.54/0.55.2): carry it, or list it here.
    const NOT_CARRIED = new Set(['aliases']); // read once into addresses when state.json loads
    const state = await readFile(new URL('../src/state.ts', import.meta.url), 'utf8');
    const rec = state.slice(state.indexOf('export interface TubRecord'));
    const fields = [...rec.slice(0, rec.indexOf('\n}\n')).matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!);
    assert.ok(fields.length > 15, 'found the record\'s fields');
    const store = await readFile(new URL('../src/store.ts', import.meta.url), 'utf8');
    const at = store.indexOf('const draft: TubRecord = {');
    const draft = store.slice(at, store.indexOf('\n      };\n', at)).replace(/\/\/.*$/gm, '');
    // As a key of the record: `gate: ...`, or shorthand `{ domain }`.
    const missing = fields.filter((f) => !NOT_CARRIED.has(f) && !new RegExp(`[{\\s]${f}\\s*(:|,|})`).test(draft) && !(f === 'ports' && /\.\.\.recPorts/.test(draft)));
    assert.deepEqual(missing, []);
  });
});

describe('redeploy pulls', () => {
  it('keeps locally provisioned runtimes and still refreshes registry images', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-local-pull-'));
    try {
      await writeFile(path.join(dir, 'compose.yaml'), `services:
  site: { image: "shebang-tubs/sites:1.20261209.1" }
  local: { image: "local/app:test", pull_policy: never }
  remote: { image: "registry.example.com/shebang-tubs/sites:latest" }
  db: { image: "postgres:17" }
`);
      assert.deepEqual(await pulledServicesOf(dir), ['remote', 'db']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('only the tub\'s own services that run an image from a registry', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-pull-'));
    try {
      await writeFile(path.join(dir, 'compose.yaml'), 'services:\n  web:\n    build: .\n  db:\n    image: postgres:17\n  both:\n    image: me/app:1\n    build: .\n  bare: {}\n');
      assert.deepEqual(await pulledServicesOf(dir), ['db']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('deploy hooks', () => {
  let dir: string;
  let store: TubStore;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-hooks-'));
    store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], edge: { dashboardHost: 'tubs.example.com' } as never });
    await store.init();
    await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify({ tubs: { notes: { fixedPorts: [], createdAt: '2026-12-13T00:00:00Z' } } }));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('hands out a token once and keeps only its hash', async () => {
    const h = await store.createHook('notes');
    assert.match(h.token, /^tubh_[A-Za-z0-9_-]{32}$/);
    assert.equal(h.path, '/v1/hooks/deploy/notes');
    assert.equal(h.url, 'https://tubs.example.com/v1/hooks/deploy/notes');
    const saved = await readFile(path.join(store.stateDir, 'state.json'), 'utf8');
    assert.ok(!saved.includes(h.token), 'the token itself is not kept');
    assert.match(saved, /"hash": ?"[0-9a-f]{64}"/);
    assert.ok((await store.get('notes')).hook?.since, 'the tub shows it has a hook');
  });

  it('adds a tub only where the name is free, when asked to', async () => {
    const zip = path.join(dir, 'compose.yaml');
    await writeFile(zip, 'services:\n  web:\n    image: nginx\n');
    const taken = (e: Error & { status?: number }) => e.status === 412;
    await assert.rejects(store.deploy('notes', zip, undefined, 'owner', undefined, { createOnly: true }), taken);
    await mkdir(path.join(dir, 'tubs', 'folder-only'), { recursive: true });
    await assert.rejects(store.deploy('folder-only', zip, undefined, 'owner', undefined, { createOnly: true }), taken);
    assert.ok(!(await store.list()).some(t => t.name === 'folder-only'));
  });

  it('takes that wish from the request', async () => {
    const seen: unknown[] = [];
    const deps = { store: { deploy: async (...a: unknown[]) => { seen.push(a[5]); return {}; }, settle: async () => ({}) } };
    for (const match of ['*', undefined]) await registry.actions.find(x => x.id === 'tub.deploy')!.run({ name: 'notes' } as never,
      { raw: () => Readable.from([Buffer.from('x')]), by: 'owner', header: (n: string) => n === 'if-none-match' ? match : undefined } as never, deps as never);
    assert.deepEqual(seen, [{ createOnly: true }, {}]);
  });

  it('refuses a wrong token, an old one, and a tub without a hook, all alike', async () => {
    const first = (await store.createHook('notes')).token;
    const second = (await store.createHook('notes')).token;
    for (const [n, t] of [['notes', 'tubh_wrong'], ['notes', first], ['nope', second], ['../x', second]] as const) {
      await assert.rejects(store.runHook(n, t), (e: Error & { status?: number }) => (e.status === 401 || e.status === 404) && !/exist/.test(e.message), `${n} ${t.slice(0, 8)}`);
    }
    // The right token gets past the check: with no version yet, the deploy itself says so.
    await assert.rejects(store.runHook('notes', second, { wait: true }), /no version to deploy again/);
    await store.deleteHook('notes');
    await assert.rejects(store.runHook('notes', second), (e: Error & { status?: number }) => e.status === 401);
    assert.equal((await store.get('notes')).hook, undefined);
  });
});

describe('registry logins', () => {
  let dir: string;
  const calls: { args: string[]; input: string }[] = [];
  let refuse = false;
  const login = async (args: string[], input: string) => {
    calls.push({ args, input });
    if (refuse) throw new Error('Error response from daemon: Get "https://ghcr.io/v2/": denied: denied');
    return 'Login Succeeded';
  };
  before(async () => void (dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-registries-'))));
  after(() => rm(dir, { recursive: true, force: true }));

  it('names registries the way Docker does', () => {
    assert.equal(registryKey('ghcr.io'), 'ghcr.io');
    assert.equal(registryKey('https://registry.gitlab.com/'), 'registry.gitlab.com');
    assert.equal(registryKey('Docker.io'), 'https://index.docker.io/v1/');
    assert.equal(registryKey('reg.example.com:5050'), 'reg.example.com:5050');
    assert.throws(() => registryKey('not a host'), /not a registry host/);
  });

  it('checks a login with the password on stdin, keeps it privately, and writes it for docker', async () => {
    const conf = path.join(dir, 'docker', 'config.json');
    const r = new Registries(path.join(dir, 'state', 'registries.json'), login, conf);
    const v = await r.set('ghcr.io', 'braven', 'ghp_secret', 'owner');
    assert.deepEqual(calls.at(-1), { args: ['login', 'ghcr.io', '--username', 'braven', '--password-stdin'], input: 'ghp_secret' });
    assert.ok(!calls.at(-1)!.args.includes('ghp_secret'), 'never on the command line');
    assert.equal(v.host, 'ghcr.io');
    assert.ok(!JSON.stringify(v).includes('ghp_secret'));
    assert.ok(!JSON.stringify(await r.list()).includes('ghp_secret'), 'reads never show it');
    assert.equal((await stat(path.join(dir, 'state', 'registries.json'))).mode & 0o777, 0o600);
    const docker = JSON.parse(await readFile(conf, 'utf8')) as { auths: Record<string, { auth: string }> };
    assert.equal(Buffer.from(docker.auths['ghcr.io']!.auth, 'base64').toString(), 'braven:ghp_secret');
    assert.equal((await stat(conf)).mode & 0o777, 0o600);
  });

  it('keeps what else is in docker\'s config, puts logins back at start, and forgets one', async () => {
    const conf = path.join(dir, 'docker2', 'config.json');
    const r = new Registries(path.join(dir, 'state2', 'registries.json'), login, conf);
    await r.set('docker.io', 'braven', 'dckr_pat');
    await writeFile(conf, JSON.stringify({ auths: {}, currentContext: 'x' }));
    await r.apply();
    const after1 = JSON.parse(await readFile(conf, 'utf8')) as { auths: Record<string, unknown>; currentContext: string };
    assert.equal(after1.currentContext, 'x');
    assert.ok(after1.auths['https://index.docker.io/v1/'], 'back after the config was made anew');
    assert.deepEqual((await r.list()).map((l) => l.host), ['docker.io']);
    assert.deepEqual(await r.remove('docker.io'), { removed: 'docker.io' });
    assert.deepEqual((JSON.parse(await readFile(conf, 'utf8')) as { auths: object }).auths, {});
    await assert.rejects(r.remove('docker.io'), /no login/);
  });

  it('keeps nothing when the registry refuses the login', async () => {
    refuse = true;
    const r = new Registries(path.join(dir, 'state3', 'registries.json'), login, path.join(dir, 'docker3', 'config.json'));
    await assert.rejects(r.set('ghcr.io', 'braven', 'wrong'), /ghcr\.io did not accept that login: .*denied/);
    assert.deepEqual(await r.list(), []);
    await assert.rejects(r.set('ghcr.io', '', 'x'), /username is required/);
    refuse = false;
  });
});
