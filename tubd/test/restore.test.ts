// Putting a snapshot back with the code it was taken with, and a deploy that
// goes back by itself: what the tub runs, and on which data, when that fails
// halfway. A real store, history and snapshots, with a stand-in for Compose.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from 'yaml';
import type { TubError } from '../src/errors.ts';
import { TubStore, type HealthWait } from '../src/store.ts';

const roots: string[] = [];
after(() => Promise.all(roots.map((d) => rm(d, { recursive: true, force: true }))));

type Files = Record<string, string | { link: string }>;
async function fill(dir: string, files: Files): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await (typeof text === 'string' ? writeFile(path.join(dir, name), text) : symlink(text.link, path.join(dir, name)));
  }
}

/** A store with the tub "notes": its first version, then its second, which runs. */
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-restore-'));
  roots.push(root);
  const alerts: { kind: string; title: string; detail?: string }[] = [];
  const store = new TubStore({
    dir: root, hostAddress: 'localhost', portRange: [20000, 20999],
    alerts: { emit: async (kind: string, a: { title: string; detail?: string }) => void alerts.push({ kind, title: a.title, detail: a.detail }), resolve: async () => undefined } as never,
  });
  await store.init();
  const live = path.join(store.tubsDir, 'notes');
  const read = (file: string) => readFile(path.join(live, file), 'utf8').catch(() => undefined);
  const now = { calls: [] as string[], running: false, /** Versions that don't start. */ broken: new Set<string>(), /** Runs while a new version is checked. */ meanwhile: async () => {} };
  const priv = store as unknown as {
    compose: unknown;
    deployStaged(name: string, staging: string, opts: unknown): Promise<{ version?: string }>;
    waitHealthy(): Promise<HealthWait>;
    state: { read(): Promise<{ tubs: Record<string, { version?: string }> }> };
  };
  priv.compose = (_name: string, dir: string) => {
    const config = async () => {
      if (dir !== live) await now.meanwhile();
      return { services: (parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as { services: object }).services };
    };
    return {
      config, exportConfig: config,
      fillIn: async (v: unknown) => v,
      ps: async () => [{ service: 'web', state: now.running ? 'running' : 'exited' }],
      stop: async () => { now.calls.push('stop'); now.running = false; },
      up: async () => {
        const code = (await read('code'))!;
        now.calls.push(`up ${code}`);
        if (now.broken.has(code)) throw new Error(`${code} does not start`);
        now.running = true;
      },
    };
  };
  const files = (code: string, more: Files = {}): Files => ({ 'tub.yaml': 'name: notes\n', 'compose.yaml': 'services: { web: { image: a } }\n', code, ...more });
  const deploy = async (code: string, more?: Files) => {
    const staging = path.join(root, `next-${code}`);
    await fill(staging, files(code, more));
    try {
      return (await priv.deployStaged('notes', staging, { message: `Deployed ${code}`, snapshot: false })).version!;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  };
  /** A version as it was recorded before there was a check it would not pass. */
  const recorded = async (code: string, more: Files) => {
    const dir = path.join(root, `was-${code}`);
    await fill(dir, files(code, more));
    return (await store.history.commit('notes', dir, `Deployed ${code}`))!;
  };
  /** A snapshot of this data and .env, taken with a version. */
  const snapshot = async (code: string, data: string, env: string) => {
    const dir = await mkdtemp(path.join(root, 'data-'));
    await fill(dir, { 'data/x': data, '.env': env });
    return (await store.snapshots.take('notes', dir, { reason: 'manual', code })).snapshot.id;
  };
  const one = await deploy('one');
  const two = await deploy('two');
  await fill(live, { 'data/x': 'today', '.env': 'A=today\nCLERK_SECRET_KEY=mine\n' });
  now.calls.length = 0;
  /** All that a restore could change. */
  const all = async () => ({
    code: await read('code'), data: await read('data/x'), env: await read('.env'), files: (await readdir(live)).sort(),
    version: (await store.versions('notes')).version, history: (await store.versions('notes')).versions.map((v) => v.sha),
    record: (await priv.state.read()).tubs.notes, override: await readFile(path.join(store.stateDir, 'overrides', 'notes.yaml'), 'utf8'), running: now.running,
  });
  const failed = (work: Promise<unknown>) => work.then(() => assert.fail('it went ahead'), (e: unknown) => e as TubError);
  const left = async () => (await readdir(path.join(store.stateDir, 'staging'))).filter((f) => f.startsWith('notes'));
  return { store, priv, now, alerts, live, read, deploy, recorded, snapshot, one, two, all, failed, left };
}

describe('restoring a snapshot with its code', () => {
  it('leaves the tub running on its data when that version is refused', async () => {
    const t = await setup();
    const sha = await t.recorded('linked', { 'compose.yaml': 'services: { web: { image: a, env_file: app.env } }\n', 'app.env': { link: '../app.env' } });
    const id = await t.snapshot(sha, 'old', 'A=old\n');
    const before = await t.all();
    const err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.equal(err.status, 422);
    assert.match(err.issues![0]!.message, /^env_file app\.env is a link out of the tub folder/);
    assert.deepEqual(t.now.calls, []);
    assert.deepEqual(await t.all(), before);
    assert.deepEqual((await t.store.snapshots.list('notes')).map((s) => s.id), [id], 'no snapshot is left of a restore that did not happen');
    assert.deepEqual(await t.left(), []);
  });

  it('checks the version with the .env it will have', async () => {
    const t = await setup();
    const sha = await t.recorded('needy', { 'tub.yaml': 'name: notes\nneeds: [{ key: KEY, about: "a key", required: true }]\n' });
    await writeFile(path.join(t.live, '.env'), 'KEY=today\n');
    const err = await t.failed(t.store.restoreSnapshot('notes', await t.snapshot(sha, 'old', 'A=old\n'), { code: true }));
    assert.match(err.message, /\.env has no value for KEY/);
    assert.deepEqual(t.now.calls, []);
    await writeFile(path.join(t.live, '.env'), 'A=today\n');
    await t.store.restoreSnapshot('notes', await t.snapshot(sha, 'old', 'KEY=old\n'), { code: true });
    assert.deepEqual([await t.read('code'), await t.read('data/x'), await t.read('.env')], ['needy', 'old', 'KEY=old\n']);
  });

  it('swaps data and code together, and keeps what was written until then', async () => {
    const t = await setup();
    const id = await t.snapshot(t.one, 'old', 'A=old\nCLERK_SECRET_KEY=old\n');
    t.now.meanwhile = () => writeFile(path.join(t.live, 'data', 'x'), 'written during the build');
    const r = await t.store.restoreSnapshot('notes', id, { code: true });
    assert.deepEqual(t.now.calls, ['stop', 'up one']);
    assert.deepEqual([await t.read('code'), await t.read('data/x')], ['one', 'old']);
    // The sign-in keys belong to the tub's address, not to its data.
    assert.equal(await t.read('.env'), 'A=old\nCLERK_SECRET_KEY=mine\n');
    await t.store.restoreSnapshot('notes', r.safety!);
    assert.equal(await t.read('data/x'), 'written during the build');
  });
});
