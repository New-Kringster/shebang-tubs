// What a tub runs, and on which data, when a deploy or a restore is refused or
// fails halfway. A real store, history and snapshots, with a stand-in for Compose.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parse } from 'yaml';
import type { TubError } from '../src/errors.ts';
import { builtImageName } from '../src/override.ts';
import { run } from '../src/run.ts';
import type { SnapshotDisk } from '../src/snapshots.ts';
import { TubStore, type DeployResult, type HealthWait } from '../src/store.ts';

const roots: string[] = [];
const PATH = process.env.PATH;
let docker: string;
before(async () => {
  // A stand-in for Docker that only knows images by name: a file each, with the id in it.
  docker = await mkdtemp(path.join(os.tmpdir(), 'tubd-restore-docker-'));
  await writeFile(path.join(docker, 'docker'), `#!/bin/sh
cd "$(dirname "$0")/images" || exit 1
case "$1 $2" in
  'image inspect') cat "$5" ;;
  'image ls') ;;
  'tag '*) if [ -e "$2" ]; then cp "$2" "$3"; else echo "$2" > "$3"; fi ;;
  *) echo "not here: $*" >&2; exit 1 ;;
esac
`);
  await chmod(path.join(docker, 'docker'), 0o755);
  process.env.PATH = `${docker}:${PATH}`;
});
after(async () => {
  process.env.PATH = PATH;
  await Promise.all([docker, ...roots].map((d) => rm(d, { recursive: true, force: true })));
});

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
  const images = path.join(docker, 'images');
  await rm(images, { recursive: true, force: true });
  await mkdir(images);
  /** What the name of the image of "web" stands for now. */
  const image = () => readFile(path.join(images, builtImageName('notes', 'web')), 'utf8').then((id) => id.trim(), () => undefined);
  const alerts: { kind: string; title: string; detail?: string }[] = [];
  const released: string[] = [];
  const store = new TubStore({
    dir: root, hostAddress: 'localhost', portRange: [20000, 20999],
    shebang: { connected: true, appName: (tub: string) => tub, provision: async (_tub: string, _uses: string[], have: boolean) => ({ id: 'a1', env: { SHEBANG_APP_KEY: 'k' }, created: !have }), release: async (tub: string) => void released.push(tub) } as never,
    alerts: { emit: async (kind: string, a: { title: string; detail?: string }) => void alerts.push({ kind, title: a.title, detail: a.detail }), resolve: async () => undefined } as never,
  });
  await store.init();
  const live = path.join(store.tubsDir, 'notes');
  const read = (file: string) => readFile(path.join(live, file), 'utf8').catch(() => undefined);
  const now = { calls: [] as string[], running: false, /** Whether the last start also cleaned up after one that was cut short. */ repaired: false, /** Versions that don't start. */ broken: new Set<string>(), /** Why it won't start now, if it won't. */ refuses: async (): Promise<string | false> => false, /** Runs while a new version is checked. */ meanwhile: async () => {}, stopped: () => {}, started: () => {} };
  const priv = store as unknown as {
    compose: unknown;
    deployStaged(name: string, staging: string, opts: unknown): Promise<{ version?: string }>;
    volumeDirs(): Promise<void>;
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
      // Like Compose, a build gives its images the tub's names, and a run starts what its service depends on.
      build: async (services: string[]) => {
        for (const s of services) await writeFile(path.join(images, builtImageName('notes', s)), `built from ${await readFile(path.join(dir, 'code'), 'utf8')}\n`);
      },
      runOnce: async (_profile: string, service: string) => { now.calls.push(`${service} on ${await image()}`); now.running = true; },
      stop: async () => { now.calls.push(`stop ${await read('code')}`); now.running = false; now.stopped(); },
      up: async (opts: { repair?: boolean } = {}) => {
        const code = (await read('code'))!;
        now.calls.push(`up ${code}`);
        now.repaired = !!opts.repair;
        now.started();
        const why = now.broken.has(code) ? `${code} does not start` : await now.refuses();
        if (why) throw new Error(why);
        now.running = true;
      },
    };
  };
  const files = (code: string, more: Files = {}): Files => ({ 'tub.yaml': 'name: notes\n', 'compose.yaml': 'services: { web: { image: a } }\n', code, ...more });
  const deploy = async (code: string, more?: Files, opts: object = {}) => {
    const staging = path.join(root, `next-${code}`);
    await fill(staging, files(code, more));
    try {
      return (await priv.deployStaged('notes', staging, { message: `Deployed ${code}`, snapshot: false, ...opts })).version!;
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
  /** A snapshot of this data and .env, taken with a version. `disk`: of a tub on a disk that has instant ones. */
  const snapshot = async (code: string, data: string, env: Files[string], more: Files = {}, disk?: SnapshotDisk) => {
    const dir = await mkdtemp(path.join(root, 'data-'));
    await fill(dir, { 'data/x': data, ...more, '.env': env });
    return (await store.snapshots.take('notes', dir, { reason: 'manual', code, ...(disk ? { disk } : {}) })).snapshot.id;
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
  /** A snapshot whose data can't be read any more. The rest of it can. */
  const damage = async (id: string) => {
    const file = store.snapshots.zipOf('notes', id);
    const zip = await readFile(file);
    // The header of data/x ends with its name and the extra fields; its bytes follow.
    const at = zip.indexOf('data/x');
    zip[at + 'data/x'.length + zip.readUInt16LE(at - 2)]! ^= 0xff;
    await writeFile(file, zip);
    return id;
  };
  const failed = (work: Promise<unknown>) => work.then(() => assert.fail('it went ahead'), (e: unknown) => e as TubError);
  const left = async () => (await readdir(path.join(store.stateDir, 'staging'))).filter((f) => f.startsWith('notes'));
  return { store, priv, now, alerts, released, live, read, deploy, recorded, snapshot, damage, image, images, one, two, all, failed, left };
}

describe('a deploy', () => {
  it('minds only the links it uses', async () => {
    const t = await setup();
    const link = { link: '../../x' };
    await t.deploy('three', { Dockerfile: link, '.dockerignore': link, 'wrangler.json': link, 'images/logo.png': link, '.env.preview': link });
    assert.equal(await t.read('code'), 'three');
    const leaves = 'is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file itself';
    let err = await t.failed(t.deploy('four', { 'images/web.tar': link }));
    assert.deepEqual(err.issues!.map((i) => i.message), [`images/web.tar ${leaves}`]);
    await writeFile(path.join(t.live, '..', '..', 'preview.env'), 'A=1\n');
    err = await t.failed(t.deploy('four', { '.env.preview': { link: '../preview.env' } }, { preview: { of: 'app', branch: 'b' } }));
    assert.deepEqual(err.issues!.map((i) => i.message), [`.env.preview ${leaves}`]);
    assert.equal(await t.read('code'), 'three');
  });

  /** Mounts a folder of the tub. */
  const mounts = (source: string): Files => ({ 'compose.yaml': `services: { web: { image: a, volumes: [{ type: bind, source: ${source}, target: /x }] } }\n` });
  const LEAVES = 'is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file or folder itself, or mount the other disk at that folder';

  it('is checked on the data the tub keeps, not on what came with it', async () => {
    const t = await setup();
    await fill(t.live, { 'data/shared': { link: '../../../elsewhere' }, 'data/again': { link: 'x' } });
    const before = await t.all();
    for (const [source, more] of [['./data/shared', { 'data/shared/a': 'a' }], ['./settings', { settings: { link: 'data/shared' } }], ['./data/shared/a', {}]] as [string, Files][]) {
      const err = await t.failed(t.deploy('three', { ...mounts(source), ...more }));
      assert.deepEqual([err.status, err.issues!.map((i) => i.message)], [422, [`bind mount ${path.normalize(source)} ${LEAVES}`]]);
      assert.deepEqual([await t.all(), t.now.calls, await t.left()], [before, [], []]);
    }
    // A link that stays in it is fine, also from its data to the files of the new version.
    await fill(t.live, { 'data/conf': { link: '../conf' } });
    await t.deploy('three', { ...mounts('./data/conf/a'), 'conf/a': 'a', settings: { link: 'data/again' } });
    assert.equal(await t.read('code'), 'three');
    // Going back to a version is no different.
    const four = await t.recorded('four', mounts('./data/shared'));
    assert.deepEqual((await t.failed(t.store.revert('notes', four))).issues!.map((i) => i.message), [`bind mount data/shared ${LEAVES}`]);
    assert.equal(await t.read('code'), 'three');
  });

  it('is checked with the compose files it finds in that data', async () => {
    const t = await setup();
    const files = { 'compose.yaml': 'include: [data/more.yaml]\nservices: { web: { image: a } }\n', 'data/more.yaml': 'services: { more: { image: a } }\n' };
    await fill(t.live, { 'data/more.yaml': 'services: { more: { image: a, env_file: ../../x.env } }\n' });
    const before = await t.all();
    const err = await t.failed(t.deploy('three', files));
    assert.deepEqual(err.issues!.map((i) => `${i.service}: ${i.message}`), ['more: env_file ../../x.env is outside the tub folder, so it would not travel with the tub']);
    assert.deepEqual(await t.all(), before);
    await writeFile(path.join(t.live, 'data', 'more.yaml'), files['data/more.yaml']);
    await t.deploy('three', files);
    assert.equal(await t.read('code'), 'three');
  });

  it('needs a data folder, a restore folder and an .env of the tub\'s own', async () => {
    for (const name of ['data', 'restore', '.env']) {
      const t = await setup();
      const beside = path.join(t.live, '..', `beside-${name}`);
      await (name === '.env' ? writeFile(beside, 'B=beside\n') : mkdir(beside));
      await rm(path.join(t.live, name), { recursive: true });
      await symlink(`../beside-${name}`, path.join(t.live, name));
      const err = await t.failed(t.deploy('three'));
      assert.deepEqual(err.issues!.map((i) => i.message), [`${name} is a link out of the tub folder, so it would not travel with the tub. Replace the link with the ${name === '.env' ? 'file itself' : 'folder itself, or mount the other disk at that folder'}`]);
      assert.equal(await t.read('code'), 'two');
    }
  });

  it('takes the place of an empty folder that isn\'t tubd\'s to change', async () => {
    const t = await setup();
    await mkdir(path.join(t.live, 'made'));
    await chmod(path.join(t.live, 'made'), 0o555);
    await t.deploy('three', { 'made/f': 'f' });
    assert.deepEqual([await t.read('code'), await t.read('made/f'), await t.left()], ['three', 'f', []]);
  });

  it('that is refused on that data leaves the images with the version that runs', async () => {
    const t = await setup();
    const built = { 'compose.yaml': 'include: [data/more.yaml]\nservices: { web: { build: . } }\n', Dockerfile: 'FROM a\n', 'data/more.yaml': 'services: {}\n' };
    await fill(t.live, { 'data/more.yaml': 'services: {}\n' });
    await t.deploy('three', built);
    await writeFile(path.join(t.live, 'data', 'more.yaml'), 'services: { more: { env_file: ../../x.env } }\n');
    const before = await t.all();
    assert.equal((await t.failed(t.deploy('four', built))).status, 422);
    assert.deepEqual([await t.all(), await t.image()], [before, 'built from three']);
  });
});

describe('a deploy that fails after its start', () => {
  /** Deploys "three", which fails once it runs, set to go back by itself. */
  async function fails(t: Awaited<ReturnType<typeof setup>>) {
    const version = await t.deploy('three');
    t.priv.waitHealthy = async () => ({ state: 'failed', service: 'web', reason: 'web keeps restarting', services: [], ms: 1 });
    t.alerts.length = 0;
    return () => t.store.settle('notes', { name: 'notes', created: false, version } as DeployResult, { onFailure: 'revert' });
  }

  it('is said to be still there when the version before is refused', async () => {
    const t = await setup();
    const sha = await t.recorded('linked', { 'compose.yaml': 'services: { web: { image: a, env_file: app.env } }\n', 'app.env': { link: '../app.env' } });
    const settle = await fails(t);
    const err = await t.failed(settle());
    assert.equal(await t.read('code'), 'three');
    const title = `notes failed after its deploy and could not go back to ${sha.slice(0, 7)}`;
    const leaves = 'web: env_file app.env is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file or folder itself, or mount the other disk at that folder';
    assert.deepEqual(t.alerts.map((a) => [a.title, a.detail]), [[title, `web keeps restarting\nGoing back failed: the tub did not pass checks: ${leaves}\nThe version that failed is still in place\nLogs: GET /v1/tubs/notes/deploys`]]);
    assert.equal(err.message, `${title}: the tub did not pass checks. The version that failed is still in place`);
    assert.equal(err.status, 422);
    assert.equal(err.issues!.length, 1);
  });

  it('is said to be gone when the version before took its place and failed too', async () => {
    const t = await setup();
    const settle = await fails(t);
    t.now.broken.add('two');
    const err = await t.failed(settle());
    assert.equal(await t.read('code'), 'two');
    const short = t.two.slice(0, 7);
    assert.equal(err.message, `notes failed after its deploy and could not go back to ${short}: two does not start. ${short} is in place now, but its deploy failed`);
    assert.equal(t.alerts.length, 1);
    assert.match(t.alerts[0]!.detail!, new RegExp(`^${short} is in place now, but its deploy failed$`, 'm'));
  });
});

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
    assert.deepEqual(t.now.calls, ['stop two', 'up one']);
    assert.deepEqual([await t.read('code'), await t.read('data/x')], ['one', 'old']);
    // The sign-in keys belong to the tub's address, not to its data.
    assert.equal(await t.read('.env'), 'A=old\nCLERK_SECRET_KEY=mine\n');
    await t.store.restoreSnapshot('notes', r.safety!);
    assert.equal(await t.read('data/x'), 'written during the build');
  });

  it('ends with the version and data from before when the deploy fails after the swap', async () => {
    const t = await setup();
    const id = await t.snapshot(t.one, 'old', 'A=old\n');
    const before = await t.all();
    t.now.broken.add('one');
    const err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.deepEqual(t.now.calls, ['stop two', 'up one', 'stop one', 'up two']);
    assert.deepEqual(await t.all(), before);
    assert.match(err.message, /^the restore failed, so notes is back on the code and data it had: one does not start$/);
    assert.match(t.alerts.at(-1)!.detail!, /^the restore failed, so notes is back on the code and data it had: one does not start\n/);
    assert.deepEqual(await t.left(), []);
    // And it deploys on from there.
    await t.deploy('three');
    assert.deepEqual([await t.read('code'), await t.read('data/x')], ['three', 'today']);
  });

  it('does so for a failure in the middle of the swap, and leaves a stopped tub stopped', async () => {
    const t = await setup();
    t.now.running = false;
    const before = await t.all();
    t.priv.volumeDirs = () => Promise.reject(new Error('the disk is full'));
    const err = await t.failed(t.store.restoreSnapshot('notes', await t.snapshot(t.one, 'old', 'A=old\n'), { code: true }));
    assert.match(err.message, /so notes is back on the code and data it had: the disk is full$/);
    assert.deepEqual(t.now.calls, ['stop two', 'stop two']);
    assert.deepEqual(await t.all(), before);
  });

  it('gives up the registration with shebang services only once it stays with a version without', async () => {
    const t = await setup();
    const id = await t.snapshot(t.one, 'old', 'A=old\n');
    await t.deploy('app', { 'tub.yaml': 'name: notes\nshebang: [email]\n' });
    const before = await t.all();
    t.now.broken.add('one');
    await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.deepEqual(await t.all(), before);
    assert.deepEqual(t.released, []);
    t.now.broken.clear();
    const { safety } = await t.store.restoreSnapshot('notes', id, { code: true });
    assert.deepEqual(t.released, ['notes']);
    // The other way around: one made for a version that fails goes with it.
    t.now.broken.add('app');
    await t.failed(t.store.restoreSnapshot('notes', safety!, { code: true }));
    assert.deepEqual(t.released, ['notes', 'notes']);
    assert.equal(await t.read('code'), 'one');
  });

  it('puts the data back when the tub does not start on the snapshot\'s', async () => {
    const t = await setup();
    const before = await t.all();
    t.now.refuses = async () => (await t.read('data/x')) === 'old' && 'cannot read this data';
    const err = await t.failed(t.store.restoreSnapshot('notes', await t.snapshot(t.two, 'old', 'A=old\n')));
    assert.match(err.message, /so notes is back on the code and data it had: cannot read this data$/);
    assert.deepEqual(await t.all(), before);
  });

  it('names the snapshot to restore when going back fails too', async () => {
    const t = await setup();
    const id = await t.snapshot(t.one, 'old', 'A=old\n');
    t.now.broken.add('one').add('two');
    const err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    const safety = (await t.store.snapshots.list('notes')).find((s) => s.id !== id)!;
    assert.match(err.message, new RegExp(`^the restore failed: one does not start\\. Going back failed too: two does not start\\. Its data from before is in snapshot ${safety.id}$`));
    assert.deepEqual([await t.read('code'), await t.read('data/x')], ['two', 'today']);
  });
});

/** Stands in for a disk that takes instant snapshots, which hold the data as it was, links included. */
const DISK: SnapshotDisk = { snapshot: async (from, to) => void (await run('cp', ['-a', from, to])), restore: async () => assert.fail('the tub has no such disk') };

describe('restoring a snapshot whose data has a link in it', () => {
  const MOUNTS = { 'compose.yaml': 'services: { web: { image: a, volumes: [{ type: bind, source: ./data/shared, target: /x }] } }\n', 'tub.yaml': 'name: notes\nexport: { exclude: [data/db] }\n' };
  const OUT = { link: '../../../elsewhere' };
  const says = 'bind mount data/shared is a link out of the tub folder, so it would not travel with the tub. Replace the link with the file or folder itself, or mount the other disk at that folder';

  it('is refused before the data is swapped, when it is mounted and leads out of the tub', async () => {
    for (const code of [false, true]) {
      const t = await setup();
      const three = await t.deploy('three', MOUNTS);
      if (code) await t.deploy('four');
      await fill(t.live, { 'data/db/live': 'the only copy' });
      const id = await t.snapshot(three, 'old', 'A=old\n', { 'data/shared': OUT }, DISK);
      const before = await t.all();
      const err = await t.failed(t.store.restoreSnapshot('notes', id, { code }));
      assert.deepEqual([err.status, err.message, err.issues!.map((i) => i.message)], [422, 'the restore failed, so notes is back on the code and data it had: the tub did not pass checks', [says]]);
      assert.deepEqual([await t.all(), await t.read('data/db/live'), await t.left()], [before, 'the only copy', []]);
      assert.deepEqual((await readdir(t.store.tubsDir)).sort(), ['notes']);
    }
  });

  it('goes ahead when it leads elsewhere in the tub', async () => {
    for (const code of [false, true]) {
      const t = await setup();
      const three = await t.deploy('three', { ...MOUNTS, 'conf/a': 'a' });
      if (code) await t.deploy('four');
      await t.store.restoreSnapshot('notes', await t.snapshot(three, 'old', 'A=old\n', { 'data/shared': { link: '../conf' } }, DISK), { code });
      assert.deepEqual([await t.read('code'), await t.read('data/x'), t.now.running], ['three', 'old', true]);
    }
  });

  it('goes ahead without its code when the tub runs with the same already', async () => {
    const t = await setup();
    await t.deploy('three', MOUNTS);
    await fill(t.live, { 'data/shared': OUT, locked: 'x' });
    // Files it could not copy are no reason either.
    await chmod(path.join(t.live, 'locked'), 0);
    await run('mkfifo', [path.join(t.live, 'pipe')]);
    await t.store.restoreSnapshot('notes', await t.snapshot(t.one, 'old', 'A=old\n', { 'data/shared': OUT }, DISK));
    assert.deepEqual([await t.read('data/x'), t.now.running], ['old', true]);
  });

  it('is refused for that link also when the tub breaks another rule already, and only then', async () => {
    for (const broken of [{ 'compose.override.yaml': { link: '../shared.yaml' } }, { 'compose.override.yaml': 'services: { web: { env_file: ../app.env } }\n' }] as Files[]) {
      const t = await setup();
      const three = await t.deploy('three', MOUNTS);
      await fill(t.live, broken);
      const before = await t.all();
      const err = await t.failed(t.store.restoreSnapshot('notes', await t.snapshot(three, 'old', 'A=old\n', { 'data/shared': OUT }, DISK)));
      assert.deepEqual([err.status, err.issues?.map((i) => i.message)], [422, [says]]);
      assert.deepEqual(await t.all(), before);
      await t.store.restoreSnapshot('notes', await t.snapshot(three, 'old', 'A=old\n', { 'data/shared/a': 'a' }, DISK));
      assert.deepEqual([await t.read('data/x'), t.now.running], ['old', true]);
    }
  });

  it('says what the tub breaks already instead of what Compose makes of it', async () => {
    const t = await setup();
    await fill(t.live, { 'compose.override.yaml': 'services: { web: { env_file: ../app.env } }\n' });
    t.now.meanwhile = () => Promise.reject(new Error('app.env, line 1: A=secret'));
    const err = await t.failed(t.store.restoreSnapshot('notes', await t.snapshot(t.two, 'old', 'A=old\n')));
    assert.deepEqual([err.message, err.issues?.map((i) => i.message)], ['the restore failed, so notes is back on the code and data it had: the tub did not pass checks', ['env_file ../app.env is outside the tub folder, so it would not travel with the tub', 'Compose can\'t read this tub either. Correct the above to see why']]);
  });

  it('keeps the tub down no longer with many small files in its folder', async () => {
    const t = await setup();
    const many: Files = Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`lib/${i % 40}/${i}.js`, 'x']));
    const three = await t.deploy('three', { ...MOUNTS, ...many, 'lib/latest': { link: '39' } });
    // What a plain copy of them takes here.
    let since = performance.now();
    await run('cp', ['-a', path.join(t.live, 'lib'), path.join(t.live, '..', '..', 'lib')]);
    const copied = performance.now() - since;
    let down = 0;
    t.now.stopped = () => void (since = performance.now());
    t.now.started = () => void (down = performance.now() - since);
    await t.store.restoreSnapshot('notes', await t.snapshot(three, 'old', 'A=old\n', {}, DISK));
    assert.ok(down < copied * 4 + 500, `${Math.round(down)} ms, a copy ${Math.round(copied)} ms`);
  });
});

describe('a snapshot of a tub whose .env is a link', () => {
  /** As restored with the code of the first version. */
  const restored = async (env: string, more: Files, disk?: SnapshotDisk) => {
    const t = await setup();
    const id = await t.snapshot(t.one, 'old', { link: env }, more, disk);
    const before = await t.all();
    const err = await t.store.restoreSnapshot('notes', id, { code: true }).then(() => undefined, (e: unknown) => e as TubError);
    if (err) assert.deepEqual([await t.all(), t.now.calls], [before, []]);
    return err ? [err.status, err.message] : await t.read('.env');
  };

  it('gives its values back with the code, wherever in the snapshot they are', async () => {
    for (const disk of [undefined, DISK]) assert.equal(await restored('data/env', { 'data/env': 'A=linked\n' }, disk), 'A=linked\nCLERK_SECRET_KEY=mine\n');
    assert.equal(await restored('./restore/../restore/env', { 'restore/env': { link: 'more' }, 'restore/more': 'A=further\n' }), 'A=further\nCLERK_SECRET_KEY=mine\n');
    assert.equal(await restored('data/env', { 'data/env': { link: 'more' }, 'data/more': 'A=further\n' }, DISK), 'A=further\nCLERK_SECRET_KEY=mine\n');
  });

  const refusal = (env: string, instead: string) => [409, `.env was a symlink to ${env} when this snapshot was taken. ${env} is missing from the snapshot or can't be read from it. Nothing changed. ${instead}`];

  it('is refused with a reason when they are not in it', async () => {
    for (const [env, more, disk] of [
      ['../shared.env', { '../shared.env': 'A=shared\n' }], [import.meta.filename, {}], ['conf/env', { 'conf/env': 'A=conf\n' }], ['data', {}],
      ['data/env', { '../shared.env': 'A=shared\n', 'data/env': { link: '../../shared.env' } }, DISK],
    ] as [string, Files, SnapshotDisk?][]) assert.deepEqual(await restored(env, more, disk), refusal(env, 'Download the snapshot as a zip file to get the data'));
  });

  it('is offered without the code only where that works', async () => {
    for (const [env, works] of [['conf/env', true], ['conf/out', false], ['../notes/conf/env', false]] as const) {
      const t = await setup();
      await t.deploy('three', { 'conf/env': 'A=conf\n', 'conf/out': 'A=conf\n' });
      const id = await t.snapshot(t.one, 'old', { link: env }, { 'conf/env': 'A=was\n', 'conf/out': 'A=was\n', '../notes/conf/env': 'A=was\n' });
      await rm(path.join(t.live, 'conf', 'out'));
      await symlink('../../out.env', path.join(t.live, 'conf', 'out'));
      const err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
      assert.deepEqual([err.status, err.message], refusal(env, works ? 'Restore only the data instead' : 'Download the snapshot as a zip file to get the data'));
      const only = await t.store.restoreSnapshot('notes', id).then(() => true, () => false);
      assert.deepEqual([only, await t.read('data/x'), t.now.running], [works, works ? 'old' : 'today', true]);
    }
  });
});

describe('a restore during a restart that tubd began and was cut short', () => {
  /** The tub is off, and only what tubd left behind says that it should run. */
  async function cutShort() {
    const t = await setup();
    const mark = path.join(t.store.stateDir, 'overrides', 'notes.restart');
    await writeFile(mark, '');
    t.now.running = false;
    return { ...t, finished: async () => ({ running: t.now.running, repaired: t.now.repaired, mark: existsSync(mark) }) };
  }
  const done = { running: true, repaired: true, mark: false };

  it('finishes it with the data', async () => {
    const t = await cutShort();
    await t.store.restoreSnapshot('notes', await t.snapshot(t.two, 'old', 'A=old\n'));
    assert.equal(await t.read('data/x'), 'old');
    assert.deepEqual(await t.finished(), done);
  });

  it('finishes it when it goes back, from before its start and after', async () => {
    let t = await cutShort();
    await t.failed(t.store.restoreSnapshot('notes', await t.damage(await t.snapshot(t.two, 'old', 'A=old\n'))));
    assert.equal(await t.read('data/x'), 'today');
    assert.deepEqual(await t.finished(), done);
    t = await cutShort();
    t.now.broken.add('one');
    await t.failed(t.store.restoreSnapshot('notes', await t.snapshot(t.one, 'old', 'A=old\n'), { code: true }));
    assert.equal(await t.read('code'), 'two');
    assert.deepEqual(await t.finished(), done);
  });
});

describe('a restore that fails', () => {
  /** A version with a live database, which its snapshots leave out. */
  const DB = { 'tub.yaml': 'name: notes\nexport: { exclude: [data/db, data/none] }\n' };

  it('leaves data alone that it has not begun to swap', async () => {
    for (const code of [false, true]) {
      const t = await setup();
      await t.deploy('three', DB);
      await fill(t.live, { 'data/db/live': 'the only copy' });
      const id = await t.damage(await t.snapshot(t.one, 'old', 'A=old\n'));
      const before = await t.all();
      const err = await t.failed(t.store.restoreSnapshot('notes', id, { code }));
      assert.match(err.message, /^the restore failed, so notes is back on the code and data it had: 7z x exited 2: /);
      assert.equal(await t.read('data/db/live'), 'the only copy');
      assert.deepEqual(await t.all(), before);
    }
  });

  it('names what is in no snapshot once the swap has begun', async () => {
    const t = await setup();
    await t.deploy('three', DB);
    await fill(t.live, { 'data/db/live': 'the only copy' });
    const id = await t.snapshot(t.one, 'old', 'A=old\n');
    t.now.broken.add('one');
    let err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.equal(err.message, 'the restore failed, so notes is back on the code and data it had, except data/db, which no snapshot holds: one does not start');
    assert.deepEqual([await t.read('code'), await t.read('data/x'), await t.read('data/db/live')], ['three', 'today', undefined]);
    // Nothing is left of it to miss.
    err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.equal(err.message, 'the restore failed, so notes is back on the code and data it had: one does not start');
    await fill(t.live, { 'data/db/live': 'a new one' });
    t.now.broken.add('three');
    err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.match(err.message, /Going back failed too: three does not start\. Its data from before is in snapshot \S+, except data\/db, which no snapshot holds$/);
  });

  it('says so when the tub does not start again on that data', async () => {
    const t = await setup();
    const id = await t.damage(await t.snapshot(t.two, 'old', 'A=old\n'));
    t.now.broken.add('two');
    const err = await t.failed(t.store.restoreSnapshot('notes', id));
    assert.match(err.message, /Going back failed too: two does not start\. Its data was not touched$/);
    assert.equal(await t.read('data/x'), 'today');
  });

  /** Its own images, with a service that dumps its data for a snapshot. */
  const BUILT = { 'tub.yaml': 'name: notes\n', 'compose.yaml': 'services: { web: { build: . }, export: { build: ., profiles: [tub-export] } }\n', Dockerfile: 'FROM a\n' };

  it('leaves the names of the images with the version that runs, also when it fails before the swap', async () => {
    const t = await setup();
    const three = await t.deploy('three', BUILT);
    await t.deploy('four', BUILT);
    const id = await t.snapshot(three, 'old', 'A=old\n');
    const before = await t.all();
    t.now.calls.length = 0;
    t.store.snapshots.take = () => Promise.reject(new Error('the disk is full'));
    const err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.equal(err.message, 'the disk is full');
    assert.deepEqual(t.now.calls, ['export on built from four']);
    assert.equal(await t.image(), 'built from four');
    assert.deepEqual(await t.all(), before);
  });

  it('takes the snapshot of the data with the version that runs, not with the one it built', async () => {
    const t = await setup();
    const three = await t.deploy('three', BUILT);
    await t.deploy('four', BUILT);
    t.now.calls.length = 0;
    await t.store.restoreSnapshot('notes', await t.snapshot(three, 'old', 'A=old\n'), { code: true });
    assert.deepEqual(t.now.calls, ['export on built from four', 'stop four', 'up three']);
    assert.equal(await t.image(), 'built from three');
  });

  it('leaves a stopped tub stopped, also when that snapshot had to start some of it', async () => {
    const t = await setup();
    await t.deploy('three', BUILT);
    t.now.running = false;
    const before = await t.all();
    t.now.refuses = async () => (await t.read('data/x')) === 'old' && 'cannot read this data';
    await t.failed(t.store.restoreSnapshot('notes', await t.snapshot(t.two, 'old', 'A=old\n'), { code: true }));
    assert.deepEqual(await t.all(), before);
  });

  it('says where the code is when going back stops before it is there again', async () => {
    const t = await setup();
    const three = await t.deploy('three', BUILT);
    await t.deploy('four', BUILT);
    const id = await t.snapshot(three, 'old', 'A=old\n');
    t.now.refuses = async () => {
      await rm(t.images, { recursive: true });
      return 'Docker is gone';
    };
    const err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    const [left] = await t.left();
    const code = path.join(t.store.stateDir, 'staging', left!);
    assert.match(err.message, /^the restore failed: Docker is gone\. Going back failed too: docker tag exited 1: /);
    assert.ok(err.message.endsWith(`. Its code from before is in ${code}`), err.message);
    assert.equal(await readFile(path.join(code, 'code'), 'utf8'), 'four');
  });

  it('is told apart from one that worked and only left something behind', async (ctx) => {
    const t = await setup();
    const said = ctx.mock.method(console, 'error', () => {});
    const id = await t.snapshot(t.two, 'old', 'A=old\n');
    t.store.snapshots.prune = () => Promise.reject(new Error('cannot delete an old snapshot'));
    assert.equal((await t.store.restoreSnapshot('notes', id)).restored, id);
    assert.equal(await t.read('data/x'), 'old');
    assert.deepEqual(said.mock.calls.map((c) => c.arguments[0]), ['notes: old snapshots not deleted: cannot delete an old snapshot']);
  });

  it('does not count as done for a tub whose folder is gone', async () => {
    const t = await setup();
    const id = await t.snapshot(t.one, 'old', 'A=old\n');
    await rm(t.live, { recursive: true });
    const err = await t.failed(t.store.restoreSnapshot('notes', id, { code: true }));
    assert.equal(err.status, 409);
    assert.match(err.message, /^the folder of notes is gone: deploy it again, then restore the data$/);
  });
});

describe('a snapshot fetched back from elsewhere', () => {
  it('is asked for by an id only, before any file is touched', async () => {
    const t = await setup();
    let fetched = false;
    const err = await t.failed(t.store.shelf.takeIn('notes', 'not an id', async () => { fetched = true; }));
    assert.equal(err.status, 400);
    assert.equal(fetched, false);
  });
});
