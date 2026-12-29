// Restarts a newer tubd needs (src/parts/restarts.ts): none happen when it starts. They are
// listed, and one call finishes them. Docker is a stand-in on PATH (test/docker-bin.ts).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { registry } from '../src/actions/catalog/index.ts';
import { applyPack } from '../src/buildpacks.ts';
import { SharedKeys } from '../src/keys.ts';
import { readMeta } from '../src/meta.ts';
import { Holds } from '../src/parts/hold.ts';
import { NotHere } from '../src/parts/wanted.ts';
import { MeshHead, OWN_HEAD_SERVER } from '../src/mesh-head.ts';
import { keepGateway } from '../src/mesh-gateway.ts';
import { SharedSites } from '../src/shared-sites.ts';
import { TubStore, type StoreConfig } from '../src/store.ts';
import { Subnets } from '../src/subnets.ts';
import { Updates } from '../src/updates.ts';
import { useDocker, type World } from './docker-bin.ts';
import { partsOnTheirWay } from './parts-kit.ts';

const SERVER = 'https://head.invalid';
const OLD = 'shebang-tubs/gateway:old';
const NEW = 'shebang-tubs/gateway:new';

interface Tub { mesh?: boolean | Record<string, unknown>; state?: string; port?: number; yaml?: string; subnets?: Record<string, string>; setup?: Record<string, unknown> }

/** An instance whose tubs run as an older tubd left them, and the newer tubd on it. */
async function upgraded(t: TestContext, tubs: Record<string, Tub>, extra: Partial<StoreConfig> = {}, o: { holds?: boolean } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-restarts-'));
  const state = path.join(dir, '.tubd');
  const world: World = { containers: {}, networks: {} };
  const records: Record<string, object> = {};
  await mkdir(path.join(state, 'overrides'), { recursive: true });
  for (const [name, tub] of Object.entries(tubs)) {
    const app = path.join(dir, 'tubs', name);
    await mkdir(app, { recursive: true });
    await writeFile(path.join(app, 'compose.yaml'), 'services:\n  app:\n    image: node\n');
    await writeFile(path.join(app, 'tub.yaml'), tub.yaml ?? `name: ${name}\npublic: { service: app, port: 3000 }\n`);
    const mesh = tub.mesh && { hostname: `${name}-host`, loginServer: SERVER, hub: { client: { url: 'https://head.invalid/c', sha256: 'a'.repeat(64) } }, ...(tub.mesh === true ? {} : tub.mesh) };
    records[name] = { fixedPorts: [], createdAt: '', ...(tub.port ? { port: tub.port } : {}), ...(mesh ? { mesh } : {}), ...(tub.subnets ? { subnets: tub.subnets } : {}) };
    for (const service of ['app', ...(mesh ? ['tubd-mesh'] : [])]) world.containers[`tub-${name}-${service}-1`] = { state: 'created', image: 'node', project: `tub-${name}`, service };
    if (mesh) {
      // Its leaf has run: it is on the gateway.
      await mkdir(path.join(state, 'mesh', name), { recursive: true });
      await writeFile(path.join(state, 'mesh', name, 'uplink.json'), '{}');
      await writeFile(path.join(state, 'mesh', name, 'state.json'), JSON.stringify({ server: SERVER, config: { node: { id: `node-${name}` } } }));
    }
  }
  await writeFile(path.join(state, 'state.json'), JSON.stringify({ tubs: records }));
  const docker = useDocker(dir, world);
  t.after(async () => {
    docker.restore();
    await rm(dir, { recursive: true, force: true });
  });
  const make = (gateway: string, cfg: Partial<StoreConfig>) => new TubStore({
    dir, hostAddress: 'localhost', portRange: [20000, 20100],
    instance: { mesh: true, meshChosen: true, meshHead: { kind: 'join', server: SERVER, code: 'c' } } as never,
    subnets: new Subnets({ stateDir: state, docker: (args) => import('../src/run.ts').then((m) => m.run('docker', args)), range: '10.123.0.0/16', hostRoutes: async () => [] }),
    gatewayImage: async () => gateway, ...cfg,
  });
  const before = make(OLD, {});
  for (const [name, tub] of Object.entries(tubs)) {
    if (tub.mesh) await before.start(name);
    docker.change((w) => {
      for (const c of Object.values(w.containers)) if (c.project === `tub-${name}`) c.state = tub.state ?? 'running';
    });
  }
  // Only now, or the start above would have ended it.
  const file = path.join(state, 'state.json');
  const saved = JSON.parse(await readFile(file, 'utf8')) as { tubs: Record<string, object> };
  for (const [name, { setup }] of Object.entries(tubs)) if (setup) Object.assign(saved.tubs[name]!, { setup: { seen: [], at: '2026-12-28T00:00:00Z', ...setup } });
  await writeFile(file, JSON.stringify(saved));
  const holds = new Holds(state);
  await holds.init();
  const store = make(NEW, { ...(o.holds === false ? {} : { holds }), ...extra });
  // Every up of the newer tubd, with how it was asked for.
  const ups: unknown[] = [];
  const inner = store as unknown as { compose(...a: unknown[]): { up(opts?: object): Promise<string> } };
  const compose = inner.compose.bind(store);
  inner.compose = (...a) => {
    const c = compose(...a), up = c.up.bind(c);
    c.up = (opts = {}) => {
      ups.push([a[0], opts]);
      return up(opts);
    };
    return c;
  };
  const calls = docker.changes().length;
  return { dir, state, docker, holds, store, ups, pending: (name: string) => path.join(state, 'mesh', name, 'refresh-pending'), changes: () => docker.changes().slice(calls), again: (h = holds) => make(NEW, { holds: h, ...extra }) };
}

const gatewayOf = (state: string) => `tubd-${createHash('sha256').update(path.join(state, 'mesh')).digest('hex').slice(0, 12)}-gateway`;
/** What waits, looked at now. */
const waits = async (store: TubStore) => (await store.restartsView({ waiting: true })).waiting ?? assert.fail('it can\'t be told');
const exists = (file: string) => stat(file).then(() => true, () => false);

test('a mesh tub with an older sidecar is listed, not restarted, when a newer tubd starts', async (t) => {
  const { store, ups, state, docker, changes } = await upgraded(t, { private: { mesh: true } });
  await store.startMesh();
  await store.startRestarts();
  assert.deepEqual(ups, []);
  assert.deepEqual(changes(), []);
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, OLD);
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['private'] }]);
});

test('listing what waits writes nothing', async (t) => {
  const { store, state, dir, changes } = await upgraded(t, { private: { mesh: true }, plain: { subnets: { default: '10.123.0.0/26' } }, off: { state: 'exited' } });
  const files = () => Promise.all([...['state.json', 'overrides/private.yaml', 'overrides/plain.yaml', 'subnets.json', 'holds.json'].map((f) => path.join(state, f)), path.join(dir, 'tubs/plain/deployment.yaml'), path.join(dir, 'tubs/private/deployment.yaml')].map((f) => readFile(f, 'utf8').catch(() => undefined)));
  const before = await files();
  const first = await waits(store);
  assert.deepEqual(first, [{ part: 'gateway', tubs: ['private'] }]);
  assert.deepEqual(await waits(store), first);
  assert.deepEqual(await files(), before);
  assert.deepEqual(changes(), []);
});

test('finishing restarts it once, on the new gateway, and then nothing waits', async (t) => {
  const { store, ups, state, docker, holds, pending } = await upgraded(t, { private: { mesh: true }, second: { mesh: true } });
  await store.startMesh();
  await store.finishRestarts();
  assert.deepEqual(ups, [['private', { repair: true }], ['second', { repair: true }]]);
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, NEW);
  assert.equal(docker.get().containers['tub-private-tubd-mesh-1']!.image, NEW);
  assert.deepEqual(await waits(store), []);
  assert.equal(await exists(pending('private')), false);
  assert.equal(holds.isApproved('gateway'), false, 'the next new version asks again');
  await store.finishRestarts();
  assert.equal(ups.length, 2);
});

test('stopped and paused tubs are neither listed nor started', async (t) => {
  const { store, ups, docker } = await upgraded(t, { off: { mesh: true, state: 'exited' }, frozen: { mesh: true, state: 'paused' }, plain: { state: 'exited' }, ice: { state: 'paused' }, live: { mesh: true } });
  await store.startMesh();
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['live'] }]);
  await store.finishRestarts();
  assert.deepEqual(ups, [['live', { repair: true }]]);
  assert.equal(docker.get().containers['tub-off-app-1']!.state, 'exited');
  assert.equal(docker.get().containers['tub-frozen-app-1']!.state, 'paused');
});

test('a gateway that no running tub is on is replaced at start and never listed', async (t) => {
  const { store, ups, state, docker, holds } = await upgraded(t, { off: { mesh: true, state: 'exited' } });
  assert.deepEqual(await waits(store), []);
  await store.startMesh();
  assert.deepEqual(await waits(store), []);
  await store.startRestarts();
  assert.deepEqual(await waits(store), []);
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, NEW);
  assert.deepEqual(ups, []);
  assert.equal(holds.isApproved('gateway'), false);
});

test('a restart that was cut short is finished at the next start', async (t) => {
  const { store, ups, state, docker, pending } = await upgraded(t, { private: { mesh: true, state: 'created' }, other: { mesh: true } });
  await writeFile(pending('private'), '');
  await store.startMesh();
  await store.startRestarts();
  assert.deepEqual(ups, [['private', { repair: true }]]);
  assert.equal(await exists(pending('private')), false);
  assert.equal(docker.get().containers['tub-private-tubd-mesh-1']!.image, OLD, 'on the gateway that runs: the other tub is still on it');
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, OLD);
});

test('a failure stops there, names the part, keeps the approval, and the next start finishes it', async (t) => {
  const { store, ups, docker, holds, pending, again } = await upgraded(t, { alpha: { mesh: true }, beta: { mesh: true }, plain: {} });
  docker.change((w) => {
    w.networks['tub-plain_default'] = { subnet: '172.20.0.0/16' };
    w.fail = { '-p tub-alpha .* up ': 'no space left on device' };
  });
  await store.startMesh();
  await assert.rejects(store.finishRestarts(), (err: Error & { part?: string }) => err.part === 'gateway' && /no space left/.test(err.message));
  assert.deepEqual(ups, [['alpha', { repair: true }]]);
  assert.ok(holds.isApproved('gateway') && holds.isApproved('networks'));
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['alpha', 'beta'] }, { part: 'networks', tubs: ['plain'] }]);
  assert.equal(await exists(pending('alpha')), true);
  docker.change((w) => void delete w.fail);
  const next = again();
  await next.startMesh();
  await next.startRestarts();
  assert.deepEqual(await waits(next), []);
  assert.equal(holds.isApproved('gateway') || holds.isApproved('networks'), false);
  assert.equal(docker.get().containers['tub-beta-tubd-mesh-1']!.image, NEW);
  assert.notEqual(docker.get().networks['tub-plain_default']!.subnet, '172.20.0.0/16');
});

test('a tub on a network Docker sized waits under networks, and moves when finished', async (t) => {
  const { store, ups, docker } = await upgraded(t, { plain: {}, off: { state: 'exited' }, meshed: { mesh: true } });
  docker.change((w) => {
    for (const n of ['plain', 'off', 'meshed']) w.networks[`tub-${n}_default`] = { subnet: '172.20.0.0/16' };
    // On the current gateway already: only its network is old.
    for (const c of Object.values(w.containers)) if (c.image === OLD) c.image = NEW;
  });
  await store.startMesh();
  await store.startRestarts();
  assert.deepEqual(ups, []);
  const waiting = await waits(store);
  assert.deepEqual(waiting.map((w) => w.part), ['gateway', 'networks']);
  assert.deepEqual(waiting[1], { part: 'networks', tubs: ['plain'] });
  await store.finishRestarts();
  assert.deepEqual(ups.map((u) => (u as [string])[0]), ['meshed', 'plain'], 'the mesh tub once, for both');
  assert.match(docker.get().networks['tub-plain_default']!.subnet, /^10\.123\..*\/26$/);
  assert.deepEqual(await waits(store), []);
});

test('a move whose new subnet was recorded but never applied still waits', async (t) => {
  const { store, ups, docker } = await upgraded(t, { plain: { subnets: { default: '10.123.0.0/26' } }, ok: { subnets: { default: '10.123.0.64/26' } } });
  docker.change((w) => {
    w.networks['tub-plain_default'] = { subnet: '172.20.0.0/16' };
    w.networks['tub-ok_default'] = { subnet: '10.123.0.64/26' };
  });
  assert.deepEqual(await waits(store), [{ part: 'networks', tubs: ['plain'] }]);
  await store.finishRestarts();
  assert.deepEqual(ups, [['plain', {}]]);
  assert.equal(docker.get().networks['tub-plain_default']!.subnet, '10.123.0.0/26');
});

test('a move cut short is finished at the next start, unless the owner stopped the tub', async (t) => {
  const { store, state, docker, holds, again } = await upgraded(t, { plain: {}, halted: {} });
  const nets = ['tub-plain_default', 'tub-halted_default'];
  docker.change((w) => {
    for (const n of nets) w.networks[n] = { subnet: '172.20.0.0/16' };
    w.fail = { 'tub-(plain|halted) .* up ': 'killed' };
  });
  await holds.approve('networks', []);
  for (const name of ['plain', 'halted']) await (store as unknown as { moveNetworks(n: string[]): Promise<void> }).moveNetworks([name]).catch(() => undefined);
  docker.change((w) => {
    for (const c of Object.values(w.containers)) c.state = 'created';
    delete w.fail;
  });
  await store.stop('halted');
  await again().startRestarts();
  const { containers, networks } = docker.get();
  assert.equal(containers['tub-plain-app-1']!.state, 'running');
  assert.match(networks['tub-plain_default']!.subnet, /\/26$/);
  assert.equal(containers['tub-halted-app-1']!.state, 'exited');
  assert.equal(holds.isApproved('networks'), false);
  assert.equal(await exists(path.join(state, 'overrides', 'plain.restart')), false);
});

test('a restart the owner asks for goes ahead, on the gateway that runs', async (t) => {
  const { store, ups, state, docker } = await upgraded(t, { private: { mesh: true }, other: { mesh: true } });
  await store.start('private');
  assert.equal(ups.length, 1);
  assert.equal(docker.get().containers['tub-private-tubd-mesh-1']!.image, OLD);
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, OLD);
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['other', 'private'] }]);
});

test('a sidecar without the gateway waits under gateway too when its client changed', async (t) => {
  const client = (sha: string) => ({ builds: { get: async () => ({ 'shebang-mesh-linux-amd64': sha.repeat(64) }) } }) as never;
  const was = process.env.TUBD_MESH_GATEWAY;
  process.env.TUBD_MESH_GATEWAY = '0';
  t.after(() => void (was === undefined ? delete process.env.TUBD_MESH_GATEWAY : (process.env.TUBD_MESH_GATEWAY = was)));
  const mesh = { hub: { client: { url: 'local:shebang-mesh-linux-amd64', sha256: 'a'.repeat(64) } } };
  const { store, ups, docker } = await upgraded(t, { private: { mesh } }, { meshHead: client('b') });
  assert.match(docker.get().containers['tub-private-tubd-mesh-1']!.image, /^shebang-tubs\/mesh:aaaaaaaaaaaa-/);
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['private'] }]);
  await store.finishRestarts();
  assert.equal(ups.length, 1);
  assert.match(docker.get().containers['tub-private-tubd-mesh-1']!.image, /^shebang-tubs\/mesh:bbbbbbbbbbbb-/);
  assert.deepEqual(await waits(store), []);
});

test('the gateway: only another image is held, and an unclear answer from Docker changes nothing', async (t) => {
  const { state, docker, holds, changes } = await upgraded(t, { private: { mesh: true } });
  const root = path.join(state, 'mesh'), name = gatewayOf(state);
  const opts = { holds, image: async () => NEW };
  assert.equal(await keepGateway(root, SERVER, undefined, opts), OLD);
  assert.deepEqual(holds.list(), [{ part: 'gateway', container: name, from: OLD, to: NEW }]);
  docker.change((w) => void (w.fail = { [`^inspect .*${name}`]: 'Cannot connect to the Docker daemon' }));
  await assert.rejects(keepGateway(root, SERVER, undefined, opts), /Cannot connect/);
  assert.deepEqual(changes(), []);
  docker.change((w) => void delete w.fail);
  assert.equal(await keepGateway(root, 'https://other.invalid', undefined, opts), NEW, 'another head needs a new container anyway');
  assert.deepEqual(holds.list(), []);
  assert.equal(docker.get().containers[name]!.image, NEW);
});

test('while the gateway\'s part is on its way, the running one stays and the mesh doesn\'t change', async (t) => {
  const parts = partsOnTheirWay();
  const image = () => parts.wanted.image('gateway');
  const { store, state, docker, holds, changes, ups } = await upgraded(t, { private: { mesh: true }, plain: { subnets: { default: '10.123.0.0/26' } } }, { gatewayImage: image });
  const setup = { status: 503, message: 'Tubs is still setting up the mesh. Try again shortly.' };
  await store.startMesh();
  assert.deepEqual([changes(), ups, holds.list()], [[], [], []]);
  await assert.rejects(store.setMesh('plain', true), setup);
  await assert.rejects(store.setInstanceMesh(true), setup);
  await assert.rejects(store.setMeshHead({ kind: 'join', server: SERVER, code: 'c' }), setup);
  assert.deepEqual(changes(), []);
  // A tub on the mesh can still be started again.
  await store.start('private');
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, OLD);
  assert.deepEqual(holds.list(), []);

  const other = path.join(state, 'other');
  await assert.rejects(keepGateway(other, SERVER, undefined, { holds, image }), setup, 'without a running one there is nothing to keep');
  parts.come();
  await store.startMesh();
  await store.startRestarts();
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['private'] }]);
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, OLD);
  await keepGateway(other, SERVER, undefined, { holds, image });
  assert.equal(changes().some((c) => c.startsWith('build')), false);
});

test('an approved restart whose image is gone moves nothing, keeps its approval, and finishes once the image is back', async (t) => {
  const own = await mkdtemp(path.join(os.tmpdir(), 'tubd-restarts-own-'));
  t.after(() => rm(own, { recursive: true, force: true }));
  const RUNS = { sites: 'shebang-tubs/sites:old', head: 'shebang-tubs/mesh-hub:old', gateway: OLD };
  const setup = 'Tubs is still setting up';
  for (const part of ['sites', 'head', 'gateway'] as const) {
    const parts = partsOnTheirWay(own), dir = path.join(own, part), holds = new Holds(dir);
    parts.come();
    await mkdir(path.join(dir, 'blog'), { recursive: true });
    await writeFile(path.join(dir, 'blog/wrangler.json'), '{"assets":{"directory":"."}}');
    const sharedSites = new SharedSites({ stateDir: dir, container: () => 'tubd-abc-sites', holds, binDir: parts.wanted });
    const meshHead = new MeshHead({ stateDir: dir, id: () => 'abc', self: 'tubd-container', ownerName: () => 'studio', agentPort: 0, holds, parts: parts.wanted });
    t.after(() => meshHead.close());
    const { store, state, docker, changes, again } = await upgraded(t, { private: { mesh: true }, blog: { subnets: { default: '10.123.0.0/26' } } }, {
      holds, sharedSites, meshHead, gatewayImage: () => parts.wanted.image('gateway'),
      instance: { mesh: true, meshChosen: true, meshHead: { kind: 'own', host: '192.0.2.1', port: 51820, publicUrl: 'https://me.example', followDashboard: false } } as never,
    });
    const names = { sites: 'tubd-abc-sites', head: 'tubd-abc-hub', gateway: gatewayOf(state) };
    const at = { endpoint: '192.0.2.1:51820', port: 51820, publicUrl: 'https://me.example' };
    const look = async () => {
      await sharedSites.init();
      await meshHead.start(at);
      await store.start('private');
    };
    await sharedSites.publish('blog', path.join(dir, 'blog'), 21001);
    await meshHead.start(at);
    docker.change((w) => {
      w.containers[names.sites]!.image = RUNS.sites;
      Object.assign(w.containers[names.head]!, { image: RUNS.head, labels: { 'tubd.mesh-head.want': `${RUNS.head} 51820` } });
    });
    await look();
    const held = holds.list(), waiting = await waits(store);
    assert.deepEqual(held.map((h) => h.part).sort(), ['gateway', 'head', 'sites']);
    assert.deepEqual(waiting, [{ part: 'sites', tubs: ['blog'] }, { part: 'gateway', tubs: ['private'] }]);

    parts.go(part);
    assert.deepEqual(await waits(store), waiting, `${part}: looking still finds what waits`);
    await look();
    assert.deepEqual(holds.list().toSorted((a, b) => a.part.localeCompare(b.part)), held.toSorted((a, b) => a.part.localeCompare(b.part)), `${part}: keeping what runs clears no hold`);
    const before = changes().length;
    await assert.rejects(store.finishRestarts(), (err: Error & { status: number }) => err.status === 503 && err.message.startsWith(`${part}: ${setup}`), part);
    assert.match((await store.restartsView()).restarts.failed!.error, new RegExp(`^${part}: ${setup}`));
    assert.equal(docker.get().containers[names[part]]!.image, RUNS[part]);
    assert.equal(holds.isApproved(part), true, part);
    if (part === 'gateway') assert.deepEqual(holds.agreed(part), ['private']);
    if (part === 'sites') assert.deepEqual(changes().slice(before), [], 'nothing after it either');

    // Another tubd, which knows only what was saved.
    const saved = new Holds(dir);
    await saved.init();
    await assert.rejects(again(saved).finishRestarts(), { status: 503 }, part);
    assert.equal(saved.isApproved(part), true, part);

    parts.come();
    await store.finishRestarts();
    for (const p of ['sites', 'head', 'gateway'] as const) {
      assert.equal(docker.get().containers[names[p]]!.image, parts.images[p], `${part}: ${p}`);
      assert.equal(holds.isApproved(p), false);
    }
    assert.deepEqual([holds.list(), await waits(store)], [[], []]);
  }
});

test('while the clients are missing, a sidecar without the gateway keeps its image', async (t) => {
  const was = process.env.TUBD_MESH_GATEWAY;
  process.env.TUBD_MESH_GATEWAY = '0';
  t.after(() => void (was === undefined ? delete process.env.TUBD_MESH_GATEWAY : (process.env.TUBD_MESH_GATEWAY = was)));
  const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-restarts-own-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = (text: string) => writeFile(path.join(root, 'shebang-mesh-linux-amd64'), text);
  await client('first');
  const parts = partsOnTheirWay(root);
  parts.come();
  const meshHead = new MeshHead({ stateDir: root, id: () => 'abc', ownerName: () => 'studio', parts: parts.wanted });
  // What they enrolled with is older than what they run.
  const mesh = { hub: { client: { url: 'local:shebang-mesh-linux-amd64', sha256: 'a'.repeat(64) } } };
  const { store, ups, docker, holds, dir, state } = await upgraded(t, { private: { mesh }, off: { mesh, state: 'exited' }, never: { mesh, state: 'exited' } }, { meshHead, gatewayImage: () => parts.wanted.image('gateway') });
  await store.start('private');
  const image = (name: string) => docker.get().containers[`tub-${name}-tubd-mesh-1`]?.image;
  /** What a deploy does before anything runs. */
  const write = async (name: string) => {
    const at = path.join(dir, 'tubs', name), { tubs } = JSON.parse(await readFile(path.join(state, 'state.json'), 'utf8'));
    return (store as unknown as { writeOverride(...a: unknown[]): Promise<unknown> }).writeOverride(name, at, await readMeta(at), tubs[name]);
  };
  const runs = image('private')!;
  assert.match(runs, /^shebang-tubs\/mesh:/);
  assert.doesNotMatch(runs, /:aaaa/);
  docker.change((w) => {
    w.containers['tub-off-tubd-mesh-1']!.image = runs;
    delete w.containers['tub-never-tubd-mesh-1'];
  });

  parts.go('gateway');
  assert.deepEqual(await waits(store), [], 'nobody can tell');
  await write('private');
  await write('off');
  await store.start('private');
  await store.start('off');
  assert.deepEqual([image('private'), image('off')], [runs, runs]);
  await assert.rejects(write('never'), { status: 503, message: 'Tubs is still setting up the mesh. Try again shortly.' });
  // Another program is no stand-in.
  await store.stop('off');
  docker.change((w) => void (w.containers['tub-off-tubd-mesh-1']!.image = OLD));
  await assert.rejects(write('off'), { status: 503 });

  await holds.approve('gateway', ['private'], [NEW]);
  await assert.rejects(store.finishRestarts(), { status: 503 });
  assert.deepEqual(holds.agreed('gateway'), ['private']);
  parts.come();
  await rm(path.join(root, 'shebang-mesh-linux-amd64'));
  await client('second');
  const count = ups.length;
  await store.finishRestarts();
  assert.equal(ups.length, count + 1);
  assert.notEqual(image('private'), runs);
  assert.equal(holds.isApproved('gateway'), false);
});

test('finishing waits for other work, and runs once at a time', async (t) => {
  const { store } = await upgraded(t, { private: { mesh: true } });
  const starting = store.start('private');
  await assert.rejects(store.finishRestarts(), { status: 409 });
  await starting;
  const first = store.finishRestarts();
  await assert.rejects(store.finishRestarts(), { status: 409 });
  await first;
});

test('without holds the sidecars are refreshed at start, as before', async (t) => {
  const { store, ups } = await upgraded(t, { private: { mesh: true }, off: { mesh: true, state: 'exited' } }, {}, { holds: false });
  await store.startMesh();
  assert.deepEqual(ups, [['private', { repair: true }]]);
  assert.deepEqual(await waits(store), []);
});

/** Marks a part as held, as its container's owner does when it looks at it. */
const hold = (holds: Holds, part: 'addresses' | 'sites' | 'head' | 'relay') => holds.pick(part, part, { running: true, image: 'x:1' }, 'x:2');

test('each part lists the running tubs behind it, in the order they are finished', async (t) => {
  const done: string[] = [];
  let machines = [{ id: 'node-meshed', kind: 'device' }, { id: 'node-asleep', kind: 'device' }, { id: 'assist', kind: 'assist' }];
  let traffic = { tubs: ['shop', 'asleep'], elsewhere: false, direct: false };
  let guests = false;
  const role: { role?: string } = {};
  const own = { loginServer: OWN_HEAD_SERVER };
  const { store, holds, state } = await upgraded(t, { shop: { port: 20001 }, site: {}, meshed: { mesh: true }, asleep: { mesh: true, state: 'exited' } }, {
    instance: Object.assign(role, { mesh: true, meshChosen: true, meshHead: { kind: 'own', host: '192.0.2.1', port: 51820, publicUrl: 'https://me.example' } }) as never,
    edge: { heldTraffic: async () => traffic, finishHeld: async () => void done.push('addresses') } as never,
    sharedSites: { has: () => false, open: async () => ['site', 'asleep'], finishHeld: async () => void done.push('sites') } as never,
    meshHead: { on: true, api: {}, hub: { cfg: { publicUrl: 'https://me.example' }, view: () => ({ nodes: machines }) }, start: async () => void done.push('head') } as never,
  });
  // Both are on this instance's own head, and up to date.
  const file = path.join(state, 'state.json');
  const saved = JSON.parse(await readFile(file, 'utf8')) as { tubs: Record<string, { mesh?: object }> };
  for (const n of ['meshed', 'asleep']) {
    Object.assign(saved.tubs[n]!.mesh!, own);
    await writeFile(path.join(state, 'mesh', n, 'state.json'), JSON.stringify({ server: OWN_HEAD_SERVER, config: { node: { id: `node-${n}` } } }));
  }
  await writeFile(file, JSON.stringify(saved));
  store.relay = { reach: async () => ({ elsewhere: guests, apps: false, ports: [20001] }), checkImages: async () => undefined, update: async () => void done.push('relay') };
  (store as unknown as { outdatedTubs(): Promise<object> }).outdatedTubs = async () => ({ gateway: [], networks: [], images: new Map(), unread: new Map() });
  for (const p of ['addresses', 'sites', 'head', 'relay'] as const) hold(holds, p);
  assert.deepEqual(await waits(store), [
    { part: 'addresses', tubs: ['shop'] },
    { part: 'sites', tubs: ['site'] },
    { part: 'head', tubs: ['meshed'] },
    { part: 'relay', tubs: ['shop'] },
  ]);
  machines = [...machines, { id: 'laptop', kind: 'device' }];
  guests = true;
  traffic = { tubs: [], elsewhere: false, direct: true };
  role.role = 'leader';
  assert.deepEqual(await waits(store), [
    { part: 'addresses', tubs: [], elsewhere: true },
    { part: 'sites', tubs: ['site'] },
    { part: 'head', tubs: ['meshed'], elsewhere: true },
    { part: 'relay', tubs: ['shop'], elsewhere: true },
  ]);
  await store.startRestarts();
  assert.deepEqual(done, [], 'each of them affects something');
  await store.finishRestarts();
  assert.deepEqual(done, ['addresses', 'sites', 'head', 'relay']);
});

test('at start, only the parts that affect nothing are replaced, and not knowing counts as affecting', async (t) => {
  const done: string[] = [];
  const said = t.mock.method(console, 'error', () => undefined);
  const { store, holds } = await upgraded(t, { off: { state: 'exited' } }, {
    edge: { heldTraffic: async () => ({ tubs: ['off'], elsewhere: false, direct: false }), finishHeld: async () => void done.push('addresses') } as never,
    sharedSites: { has: () => false, open: async () => { throw new Error('unreadable'); }, finishHeld: async () => void done.push('sites') } as never,
  });
  hold(holds, 'addresses');
  hold(holds, 'sites');
  await store.startRestarts();
  assert.deepEqual(done, ['addresses']);
  assert.deepEqual(await waits(store), [{ part: 'sites', tubs: [], elsewhere: true, unknown: true }], 'and that is said');
  assert.match(String(said.mock.calls[0]?.arguments[0]), /unreadable/);
});

test('a replacement at start that fails is no approval: once a tub uses the part, it waits', async (t) => {
  const said = t.mock.method(console, 'error', () => undefined);
  let fails = true;
  const saved: string[] = [], moved: string[] = [];
  const { store, state, holds, docker, again } = await upgraded(t, { shop: { state: 'exited', subnets: { default: '10.123.0.0/26' } } }, {
    edge: { heldTraffic: async () => ({ tubs: ['shop'], elsewhere: false, direct: false }), finishHeld: async () => {
      moved.push('addresses');
      saved.push(await readFile(path.join(state, 'holds.json'), 'utf8').catch(() => ''));
      if (fails) throw new Error('pull failed');
    } } as never,
  });
  hold(holds, 'addresses');
  await store.startRestarts();
  assert.deepEqual(moved, ['addresses']);
  assert.match(said.mock.calls.map((c) => c.arguments[0]).join('\n'), /addresses: pull failed/);
  fails = false;
  docker.change((w) => void (w.containers['tub-shop-app-1']!.state = 'running'));
  // A newer tubd still, on the same state.
  const next = new Holds(state);
  await next.init();
  assert.equal(next.pick('addresses', 'addresses', { running: true, image: 'x:1' }, 'x:3'), 'x:1', 'the owner agreed to nothing');
  const later = again(next);
  await later.startRestarts();
  assert.deepEqual(moved, ['addresses']);
  assert.deepEqual(await waits(later), [{ part: 'addresses', tubs: ['shop'] }]);
  assert.doesNotMatch(saved.join(), /addresses/, 'nor is it saved while it runs: tubd may be killed there');
  // In the tubd where it failed, the hold is back as well.
  assert.deepEqual(await waits(store), [{ part: 'addresses', tubs: ['shop'] }]);
});

test('a running mesh tub whose tub.yaml is unreadable is listed, and finishing says it was not refreshed', async (t) => {
  const { store, ups, state, dir, docker, holds } = await upgraded(t, { private: { mesh: true }, off: { mesh: true, state: 'exited' }, frozen: { mesh: true, state: 'paused' } });
  const yaml = (name: string) => path.join(dir, 'tubs', name, 'tub.yaml');
  const good = await readFile(yaml('private'), 'utf8');
  for (const n of ['private', 'off', 'frozen']) await writeFile(yaml(n), 'name: [');
  t.mock.method(console, 'error', () => undefined);
  await store.startMesh();
  await store.startRestarts();
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, OLD, 'still under the running tub');
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['private'] }]);
  docker.change((w) => void (w.fail = { '-p tub-off .* ps ': 'Cannot connect to the Docker daemon' }));
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['off', 'private'] }], 'can\'t tell whether it runs');
  docker.change((w) => void delete w.fail);
  await assert.rejects(store.finishRestarts(), (err: Error & { part?: string }) => err.part === 'gateway' && /private/.test(err.message));
  assert.ok(holds.isApproved('gateway'));
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['private'] }]);
  await writeFile(yaml('private'), good);
  await store.finishRestarts();
  assert.deepEqual(ups, [['private', { repair: true }]]);
  assert.deepEqual(await waits(store), []);
});

test('open sites count as running while Docker gives no clear answer', async (t) => {
  let unclear = false;
  const running = new Map<string, string>();
  const sites = await mkdtemp(path.join(os.tmpdir(), 'tubd-restarts-sites-'));
  t.after(() => rm(sites, { recursive: true, force: true }));
  const { store, dir, holds } = await upgraded(t, { blog: { subnets: { default: '10.123.0.0/26' } } }, {
    sharedSites: new SharedSites({ stateDir: sites, container: () => 'sites', docker: async (args) => {
      const name = args.at(-1)!;
      if (args[0] === 'run') running.set(args[args.indexOf('--name') + 1]!, 'x');
      if (args[0] !== 'inspect') return '';
      if (unclear) throw new Error('Cannot connect to the Docker daemon');
      return running.has(name) ? 'true' : Promise.reject(new Error('No such object'));
    } }),
  });
  t.mock.method(console, 'error', () => undefined);
  await writeFile(path.join(dir, 'tubs/blog/index.html'), 'hi');
  await writeFile(path.join(dir, 'tubs/blog/wrangler.json'), '{"assets":{"directory":"."}}');
  await store.sites.publish('blog', path.join(dir, 'tubs/blog'), 21001);
  hold(holds, 'sites');
  assert.deepEqual(await waits(store), [{ part: 'sites', tubs: ['blog'] }]);
  unclear = true;
  assert.deepEqual(await waits(store), [{ part: 'sites', tubs: ['blog'] }]);
});

test('addresses wait while Docker does not say what a connector runs, held or not', async (t) => {
  const done: string[] = [];
  let unclear: string[] | undefined = ['x:2'];
  const { store } = await upgraded(t, { shop: { subnets: { default: '10.123.0.0/26' } } }, {
    edge: { heldTraffic: async () => ({ tubs: ['shop'], elsewhere: false, direct: false, unclear }), finishHeld: async () => void done.push('addresses') } as never,
  });
  await store.startRestarts();
  assert.deepEqual(await waits(store), [{ part: 'addresses', tubs: ['shop'] }]);
  assert.deepEqual(done, []);
  unclear = undefined;
  assert.deepEqual(await waits(store), []);
});

/** The owner's two calls (src/actions/catalog/instance.ts) on this store. */
function calls(store: TubStore, state: string) {
  const deps = { store, instance: { version: 'test' }, settings: { updates: new Updates(state) } };
  const call = (id: string, input: object = {}) => Promise.resolve(registry.get(id)!.run(input as never, {} as never, deps as never));
  type Got = { version: string; online: boolean; waiting?: unknown; restarts: { running: boolean; tub?: string; failed?: { error: string; tub?: string } } };
  return {
    get: () => call('updates.get') as Promise<Got>,
    /** With what waits, which is worked out only when asked. */
    ask: () => call('updates.get', { waiting: true }) as Promise<Got>,
    finish: (tubs?: string[]) => call('updates.finish', tubs ? { tubs } : {}),
  };
}

/** Holds this tub's next up until `open`, and says when it got there. */
function gate(store: TubStore, name: string) {
  const inner = store as unknown as { compose(...a: unknown[]): { up(opts?: object): Promise<string> } };
  const compose = inner.compose.bind(store);
  let arrive = () => {}, open = () => {};
  const there = new Promise<void>((r) => (arrive = r)), opened = new Promise<void>((r) => (open = r));
  inner.compose = (...a) => {
    const c = compose(...a), up = c.up.bind(c);
    if (a[0] === name) c.up = async (opts) => {
      arrive();
      await opened;
      return up(opts);
    };
    return c;
  };
  return { there, open };
}

const idle = async (get: () => Promise<{ restarts: { running: boolean } }>) => {
  while ((await get()).restarts.running) await new Promise((r) => setTimeout(r, 10));
};

test("the owner's call answers before the work ends, and the tub being restarted is named meanwhile", async (t) => {
  const { store, state, ups } = await upgraded(t, { alpha: { mesh: true }, beta: { mesh: true } });
  const { get, ask, finish } = calls(store, state);
  const waiting = [{ part: 'gateway', tubs: ['alpha', 'beta'] }];
  assert.deepEqual(await ask(), { version: 'test', online: false, waiting, restarts: { running: false } });
  const alpha = gate(store, 'alpha'), beta = gate(store, 'beta');
  assert.deepEqual(await finish(), { started: true });
  assert.deepEqual((await get()).restarts, { running: true }, 'no tub yet');
  await alpha.there;
  assert.deepEqual(ups, []);
  assert.deepEqual((await get()).restarts, { running: true, tub: 'alpha' });
  await assert.rejects(finish(), { status: 409 });
  alpha.open();
  await beta.there;
  assert.deepEqual(await ask(), { version: 'test', online: false, waiting, restarts: { running: true, tub: 'beta' } }, 'what waited when it started, though alpha is done');
  beta.open();
  await idle(get);
  assert.deepEqual(await ask(), { version: 'test', online: false, waiting: [], restarts: { running: false } });
});

test('a failure in the background is logged and names its tub, and the next attempt clears it', async (t) => {
  const { store, state, docker } = await upgraded(t, { alpha: { mesh: true }, beta: { mesh: true } });
  const { get, ask, finish } = calls(store, state);
  const said = t.mock.method(console, 'error', () => undefined);
  docker.change((w) => void (w.fail = { '-p tub-beta .* up ': 'no space left on device' }));
  await finish();
  await idle(get);
  const { restarts, waiting } = await ask();
  assert.equal(restarts.failed?.tub, 'beta');
  assert.match(restarts.failed!.error, /no space left on device/);
  assert.deepEqual(waiting, [{ part: 'gateway', tubs: ['beta'] }], 'looked at again: alpha is done');
  assert.match(said.mock.calls.map((c) => c.arguments[0]).join('\n'), /beta.*no space left on device/s);
  // Refused, so it is no attempt.
  const activity = (store as unknown as { activity: Map<string, string> }).activity;
  activity.set('alpha', 'deploying');
  await assert.rejects(finish(), { status: 409, message: /alpha is deploying/ });
  activity.delete('alpha');
  assert.equal((await get()).restarts.failed?.tub, 'beta');
  docker.change((w) => void delete w.fail);
  const beta = gate(store, 'beta');
  await finish();
  await beta.there;
  assert.deepEqual((await get()).restarts, { running: true, tub: 'beta' });
  beta.open();
  await idle(get);
  assert.deepEqual(await ask(), { version: 'test', online: false, waiting: [], restarts: { running: false } });
});

test("a failure that is no one tub's names none", async (t) => {
  const { store, state, docker } = await upgraded(t, { alpha: { mesh: true } });
  const { get, finish } = calls(store, state);
  t.mock.method(console, 'error', () => undefined);
  docker.change((w) => void (w.fail = { '^run ': 'no such image' }));
  await finish();
  await idle(get);
  const { failed } = (await get()).restarts;
  assert.match(failed!.error, /no such image/);
  assert.equal('tub' in failed!, false);
});

test('what waits is looked at only when asked, and afresh each time', async (t) => {
  const { store, state, docker, dir } = await upgraded(t, { alpha: { mesh: true }, beta: { mesh: true } });
  const { get, ask } = calls(store, state);
  const log = async () => (await readFile(path.join(dir, 'calls.log'), 'utf8')).split('\n');
  const before = (await log()).length;
  assert.deepEqual(await get(), { version: 'test', online: false, restarts: { running: false } });
  assert.equal((await log()).length, before, 'no Docker work');
  const start = (await log()).length;
  assert.deepEqual((await ask()).waiting, [{ part: 'gateway', tubs: ['alpha', 'beta'] }]);
  const one = (await log()).length - start;
  assert.ok(one > 0);
  const [a, b] = await Promise.all([ask(), ask()]);
  assert.deepEqual(a, b);
  assert.equal((await log()).length - start, 2 * one, 'two at the same time share one look');
  docker.change((w) => Object.values(w.containers).filter((c) => c.project === 'tub-beta').forEach((c) => (c.state = 'exited')));
  assert.deepEqual((await ask()).waiting, [{ part: 'gateway', tubs: ['alpha'] }]);
});

test('a tub the owner was not shown is not restarted', async (t) => {
  const { store, state, holds, docker, ups } = await upgraded(t, { alpha: { mesh: true }, beta: { mesh: true } });
  const { get, finish } = calls(store, state);
  const said = t.mock.method(console, 'error', () => undefined);
  await assert.rejects(finish(['alpha']), { status: 409, message: 'beta needs a restart to finish updating' });
  await assert.rejects(finish([]), { status: 409, message: '2 tubs need a restart to finish updating' });
  assert.equal(holds.isApproved('gateway'), false);
  assert.deepEqual(ups, []);
  assert.deepEqual((await get()).restarts, { running: false }, 'refused, so not a failure');
  // Nor does a refusal hide the last failure.
  docker.change((w) => void (w.fail = { '-p tub-beta .* up ': 'no space left on device' }));
  await finish(['beta', 'alpha', 'gone']);
  await idle(get);
  assert.equal((await get()).restarts.failed?.tub, 'beta');
  const logged = said.mock.callCount();
  await assert.rejects(finish(['alpha']), { status: 409 });
  assert.equal((await get()).restarts.failed?.tub, 'beta');
  assert.equal(said.mock.callCount(), logged, 'the caller is told, so it is not logged');
  docker.change((w) => void delete w.fail);
  assert.deepEqual(await finish(['beta']), { started: true });
  await idle(get);
  assert.deepEqual((await get()).restarts, { running: false });
});

test('when what waits cannot be worked out, the rest of the answer still arrives', async (t) => {
  const { store, state } = await upgraded(t, { alpha: { mesh: true } });
  const said = t.mock.method(console, 'error', () => undefined);
  const { restarts } = store as unknown as { restarts: { waiting(): Promise<unknown> } };
  t.mock.method(restarts, 'waiting', async () => { throw new Error('no idea'); }, { times: 1 });
  const { ask } = calls(store, state);
  assert.deepEqual(await ask(), { version: 'test', online: false, restarts: { running: false } });
  assert.match(String(said.mock.calls[0]?.arguments[0]), /no idea/);
  assert.deepEqual((await ask()).waiting, [{ part: 'gateway', tubs: ['alpha'] }], 'and it is asked again');
});

test('a restart cut short shows while the next start finishes it, and an ordinary start does not', async (t) => {
  const { store, state, holds, again } = await upgraded(t, { alpha: { mesh: true }, beta: { mesh: true } });
  await store.startRestarts();
  assert.deepEqual((await calls(store, state).get()).restarts, { running: false });
  await holds.approve('gateway', ['alpha', 'beta'], [NEW]);
  const next = again(), { ask } = calls(next, state);
  const beta = gate(next, 'beta');
  const started = next.startRestarts();
  await beta.there;
  const waiting = [{ part: 'gateway', tubs: ['alpha', 'beta'] }];
  assert.deepEqual(await ask(), { version: 'test', online: false, waiting, restarts: { running: true, tub: 'beta' } }, 'what waited when it started, though alpha is done');
  beta.open();
  await started;
  assert.deepEqual(await ask(), { version: 'test', online: false, waiting: [], restarts: { running: false } });
});

test('a tub that failed at start is not named for the parts after it', async (t) => {
  const { store, state, holds, docker } = await upgraded(t, { alpha: { mesh: true }, beta: { mesh: true } });
  const { get } = calls(store, state);
  t.mock.method(console, 'error', () => undefined);
  let during: unknown;
  store.relay = {
    reach: async () => ({ elsewhere: true, apps: false, ports: [] }), checkImages: async () => undefined,
    update: async () => {
      during = (await get()).restarts;
      throw new Error('relay image missing');
    },
  };
  hold(holds, 'relay');
  await holds.approve('gateway', ['alpha', 'beta'], [NEW]);
  await holds.approve('relay', []);
  docker.change((w) => void (w.fail = { '-p tub-beta .* up ': 'no space left on device' }));
  await store.startRestarts();
  assert.deepEqual(during, { running: true });
  assert.deepEqual((await get()).restarts, { running: false, failed: { error: 'relay: relay image missing' } });
});

/** Sets the state of all of a tub's containers, as `docker unpause` would. */
const set = (docker: ReturnType<typeof useDocker>, state: string, ...names: string[]) => docker.change((w) => {
  for (const c of Object.values(w.containers)) if (names.some((n) => c.project === `tub-${n}`)) c.state = state;
});
const OLD_NETWORK = '172.20.0.0/16';
const onOldNetworks = (docker: ReturnType<typeof useDocker>, ...names: string[]) => docker.change((w) => {
  for (const n of names) w.networks[`tub-${n}_default`] = { subnet: OLD_NETWORK };
});
/** The first part to be finished: `then` runs once the owner's approval is saved, before any tub's turn. */
const first = (then: () => unknown) => ({ heldTraffic: async () => ({ tubs: [], elsewhere: true, direct: false, unclear: ['caddy:new'] }), finishHeld: async () => void (await then()) }) as never;
const restarted = (ups: unknown[]) => ups.map((u) => (u as [string])[0]);

test('a paused tub that is resumed while others restart is left alone, and waits: networks', async (t) => {
  const { store, state, holds, docker, ups } = await upgraded(t, { alpha: { mesh: true }, old: {}, ice: { state: 'paused' } });
  onOldNetworks(docker, 'old', 'ice');
  const { get, ask, finish } = calls(store, state);
  const alpha = gate(store, 'alpha');
  await finish(['alpha', 'old']);
  await alpha.there;
  set(docker, 'running', 'ice');
  alpha.open();
  await idle(get);
  assert.deepEqual(restarted(ups), ['alpha', 'old']);
  assert.equal(docker.get().networks['tub-ice_default']!.subnet, OLD_NETWORK);
  assert.deepEqual(await ask(), { version: 'test', online: false, waiting: [{ part: 'networks', tubs: ['ice'] }], restarts: { running: false } });
  assert.equal(holds.isApproved('networks'), false);
  // The next call finds it, so that one covers it.
  await store.finishRestarts();
  assert.deepEqual(restarted(ups), ['alpha', 'old', 'ice']);
  assert.deepEqual(await waits(store), []);
});

test('a paused tub that is resumed while others restart is left alone, and waits: gateway', async (t) => {
  const { store, state, docker, ups } = await upgraded(t, { alpha: { mesh: true }, ice: { mesh: true, state: 'paused' } }, { edge: first(() => set(docker, 'running', 'ice')) });
  await store.finishRestarts();
  assert.deepEqual(restarted(ups), ['alpha']);
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, NEW);
  assert.equal(docker.get().containers['tub-ice-tubd-mesh-1']!.image, OLD);
  assert.deepEqual((await waits(store)).filter((w) => w.part !== 'addresses'), [{ part: 'gateway', tubs: ['ice'] }]);
});

test('a tub that needs it only after a failed finish is not restarted at the next start', async (t) => {
  const { store, state, docker, again } = await upgraded(t, { alpha: { mesh: true }, ice: { mesh: true, state: 'paused' }, old: {}, cold: { state: 'paused' } });
  onOldNetworks(docker, 'old', 'cold');
  docker.change((w) => void (w.fail = { '-p tub-alpha .* up ': 'no space left on device' }));
  await assert.rejects(store.finishRestarts(), /no space left/);
  const saved = JSON.parse(await readFile(path.join(state, 'holds.json'), 'utf8')) as object;
  docker.change((w) => void delete w.fail);
  set(docker, 'running', 'ice', 'cold');
  // A new process: only the file tells it what the owner agreed to.
  const kept = new Holds(state);
  await kept.init();
  const next = again(kept);
  await next.startMesh();
  await next.startRestarts();
  const { containers, networks } = docker.get();
  assert.deepEqual([containers['tub-alpha-tubd-mesh-1']!.image, containers['tub-ice-tubd-mesh-1']!.image], [NEW, OLD]);
  assert.notEqual(networks['tub-old_default']!.subnet, OLD_NETWORK);
  assert.equal(networks['tub-cold_default']!.subnet, OLD_NETWORK);
  assert.deepEqual(await waits(next), [{ part: 'gateway', tubs: ['ice'] }, { part: 'networks', tubs: ['cold'] }]);
  assert.equal(kept.isApproved('gateway') || kept.isApproved('networks'), false);
  assert.deepEqual(saved, { approved: { gateway: { tubs: ['alpha'], to: [NEW] }, networks: { tubs: ['old'], to: [] } } });
});

test('a tub that could not be read when the owner agreed is not restarted', async (t) => {
  const { store, state, docker, ups } = await upgraded(t, { alpha: { mesh: true }, fog: { mesh: true }, haze: {} }, { edge: first(async () => {
    saved = JSON.parse(await readFile(path.join(state, 'holds.json'), 'utf8'));
    docker.change((w) => void delete w.fail);
  }) });
  let saved: unknown;
  onOldNetworks(docker, 'haze');
  t.mock.method(console, 'error', () => undefined);
  docker.change((w) => void (w.fail = { '-p tub-(fog|haze) .* ps ': 'Cannot connect to the Docker daemon' }));
  const waiting = (await waits(store)).find((w) => w.part === 'gateway');
  assert.deepEqual(waiting, { part: 'gateway', tubs: ['alpha', 'fog'] }, 'fog may be on the gateway, so it is shown');
  await store.finishRestarts();
  assert.deepEqual(restarted(ups), ['alpha']);
  assert.deepEqual((await waits(store)).filter((w) => w.part !== 'addresses'), [{ part: 'gateway', tubs: ['fog'] }, { part: 'networks', tubs: ['haze'] }]);
  assert.deepEqual(saved, { approved: { addresses: { tubs: [], to: ['caddy:new'] }, gateway: { tubs: ['alpha'], to: [NEW] } } });
});

test('at start, an approval for another version than this tubd wants counts for nothing', async (t) => {
  const done: string[] = [];
  const { store, ups, state, holds, docker } = await upgraded(t, { alpha: { mesh: true }, shop: { subnets: { default: '10.123.0.0/26' } } }, {
    edge: { heldTraffic: async () => ({ tubs: ['shop'], elsewhere: false, direct: false }), finishHeld: async () => void done.push('addresses') } as never,
    sharedSites: { has: () => false, open: async () => ['shop'], finishHeld: async () => void done.push('sites') } as never,
  });
  store.relay = { reach: async () => ({ elsewhere: true, apps: false, ports: [] }), checkImages: async () => undefined, update: async () => void done.push('relay') };
  // The owner agreed to one update, which was cut short, and then came the next. Only the sites want the same in both.
  for (const part of ['addresses', 'relay'] as const) await holds.approve(part, ['shop'], ['x:1.5']);
  await holds.approve('sites', ['shop'], ['x:2']);
  await holds.approve('gateway', ['alpha'], ['shebang-tubs/gateway:between']);
  for (const part of ['addresses', 'sites', 'relay'] as const) hold(holds, part);
  await store.startMesh();
  await store.startRestarts();
  assert.deepEqual(done, ['sites']);
  assert.deepEqual(ups, []);
  assert.equal(docker.get().containers[gatewayOf(state)]!.image, OLD);
  assert.deepEqual(['addresses', 'gateway', 'relay'].filter((part) => holds.isApproved(part as 'relay')), [], 'the owner is asked again');
  assert.deepEqual((await waits(store)).map((w) => w.part), ['addresses', 'gateway', 'relay']);
});

test('nor does one count for a sidecar that wants another image, with no gateway to say so', async (t) => {
  const was = process.env.TUBD_MESH_GATEWAY;
  process.env.TUBD_MESH_GATEWAY = '0';
  t.after(() => void (was === undefined ? delete process.env.TUBD_MESH_GATEWAY : (process.env.TUBD_MESH_GATEWAY = was)));
  const { store, ups, holds } = await upgraded(t, { private: { mesh: { hub: { client: { url: 'local:shebang-mesh-linux-amd64', sha256: 'a'.repeat(64) } } } } },
    { meshHead: { builds: { get: async () => ({ 'shebang-mesh-linux-amd64': 'b'.repeat(64) }) } } as never });
  await holds.approve('gateway', ['private'], ['shebang-tubs/mesh:between']);
  await store.startRestarts();
  assert.deepEqual(ups, []);
  assert.equal(holds.isApproved('gateway'), false);
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['private'] }]);
});

test('a new call covers what it finds, and a part due only to an earlier approval keeps the tubs of that one', async (t) => {
  const { store, docker, holds, ups } = await upgraded(t, { alpha: { mesh: true }, ice: { mesh: true, state: 'paused' }, cold: { state: 'paused' } }, { edge: first(() => set(docker, 'running', 'ice', 'cold')) });
  onOldNetworks(docker, 'cold');
  await holds.approve('gateway', ['alpha', 'ice'], [NEW]);
  await holds.approve('networks', ['cold']);
  await store.finishRestarts();
  assert.deepEqual(restarted(ups), ['alpha', 'cold']);
});

test('a restart already begun on a tub is finished, whatever was agreed since', async (t) => {
  const { store, state, docker, holds, ups } = await upgraded(t, { alpha: { mesh: true }, half: { mesh: true }, plain: {}, rest: {} });
  onOldNetworks(docker, 'plain', 'rest');
  await writeFile(path.join(state, 'mesh', 'half', 'refresh-pending'), '');
  await writeFile(path.join(state, 'overrides', 'plain.restart'), '');
  await holds.approve('gateway', [], [NEW]);
  await holds.approve('networks', []);
  await store.startRestarts();
  assert.deepEqual(restarted(ups), ['half', 'plain']);
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['alpha'] }, { part: 'networks', tubs: ['rest'] }]);
});

type Setup = { hold?: boolean; go?: string; first?: boolean; failed?: string; rebuild?: boolean };
const tubsOf = async (state: string) => (JSON.parse(await readFile(path.join(state, 'state.json'), 'utf8')) as { tubs: Record<string, { setup?: Setup }> }).tubs;
/** Writes the setup of these tubs into the state. */
async function setup(state: string, setups: Record<string, Setup>): Promise<void> {
  const tubs = await tubsOf(state);
  for (const [name, s] of Object.entries(setups)) tubs[name]!.setup = { seen: [], at: '2026-12-28T00:00:00Z', ...s } as Setup;
  await writeFile(path.join(state, 'state.json'), JSON.stringify({ tubs }));
}
async function until(ok: () => boolean | Promise<boolean>): Promise<void> {
  // A slow machine may take a while.
  for (let i = 0; i < 2400; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail('never happened');
}

/** Set up by its owner first: until then it is off, whatever of it Docker runs. */
const HELD = { hold: true };

test('a tub that waits for its owner\'s answers is neither listed nor started, whatever was left of it', async (t) => {
  const { store, ups, state, dir, docker, holds, pending, changes } = await upgraded(t, {
    // Its first start failed halfway: some of it runs, and an earlier restart of it was cut short.
    asked: { mesh: true, setup: { ...HELD, failed: 'no space left on device' } },
    bare: { setup: HELD }, unread: { mesh: true, setup: HELD }, live: { mesh: true },
  });
  docker.change((w) => {
    w.networks['tub-bare_default'] = { subnet: '172.20.0.0/16' };
    w.fail = { '-p tub-unread .* ps ': 'Cannot connect to the Docker daemon' };
  });
  const marks = [pending('asked'), path.join(state, 'overrides', 'bare.restart')];
  for (const m of marks) await writeFile(m, '');
  const files = () => Promise.all([path.join(state, 'overrides/asked.yaml'), path.join(state, 'overrides/bare.yaml'), path.join(dir, 'tubs/asked/deployment.yaml'), path.join(dir, 'tubs/bare/deployment.yaml'), ...marks].map((f) => readFile(f, 'utf8').catch(() => undefined)));
  const before = await files();
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['live'] }]);
  await store.startMesh();
  await store.startRestarts();
  assert.deepEqual(ups, [], 'its mark resumes nothing when tubd starts');
  await store.finishRestarts();
  assert.deepEqual(ups, [['live', { repair: true }]]);
  assert.ok(!changes().some((c) => /tub-(asked|bare|unread)/.test(c)), changes().join('\n'));
  assert.deepEqual(await files(), before);
  assert.deepEqual([holds.isApproved('gateway'), await waits(store)], [false, []]);
});

test('a tub held while its restart was queued is left alone', async (t) => {
  const { store, ups, state, docker, pending } = await upgraded(t, { asked: { mesh: true }, bare: {} });
  docker.change((w) => void (w.networks['tub-bare_default'] = { subnet: '172.20.0.0/16' }));
  await writeFile(pending('asked'), '');
  const inside = store as unknown as { moveNetworks(n: string[]): Promise<void>; refreshHubSidecars(n: string[]): Promise<void>; exclusive(fn: () => Promise<void>): Promise<void>; activity: Map<string, string> };
  const file = path.join(state, 'overrides/asked.yaml'), was = await readFile(file, 'utf8');
  let free = () => {};
  const other = inside.exclusive(() => new Promise((r) => void (free = r)));
  const queued = [inside.refreshHubSidecars(['asked']), inside.moveNetworks(['bare'])];
  await until(() => inside.activity.has('asked') && inside.activity.has('bare'));
  await setup(state, { asked: HELD, bare: HELD });
  free();
  await Promise.all([other, ...queued]);
  assert.deepEqual(ups, []);
  assert.equal(await readFile(file, 'utf8'), was);
  assert.equal(await exists(path.join(state, 'overrides/bare.yaml')), false);
  assert.equal(await exists(path.join(state, 'overrides/bare.restart')), false);
});

test('a tub that runs while it still has something to ask waits like any other', async (t) => {
  const { store, ups } = await upgraded(t, { asks: { mesh: true, setup: { hold: false } }, updates: { mesh: true, setup: { hold: false, update: [] } } });
  assert.deepEqual(await waits(store), [{ part: 'gateway', tubs: ['asks', 'updates'] }]);
  await store.finishRestarts();
  assert.deepEqual(ups.map((u) => (u as [string])[0]), ['asks', 'updates']);
});

test('what a part serves is not restarted for a tub that waits for its owner', async (t) => {
  const done: string[] = [];
  const { store, holds } = await upgraded(t, { shop: { port: 20001, setup: HELD }, site: { setup: HELD } }, {
    edge: { heldTraffic: async () => ({ tubs: ['shop'], elsewhere: false, direct: false }), finishHeld: async () => void done.push('addresses') } as never,
    sharedSites: { has: () => false, open: async () => ['site'], finishHeld: async () => void done.push('sites') } as never,
  });
  store.relay = { reach: async () => ({ elsewhere: false, apps: false, ports: [20001] }), checkImages: async () => undefined, update: async () => void done.push('relay') };
  for (const p of ['addresses', 'sites', 'relay'] as const) hold(holds, p);
  assert.deepEqual(await waits(store), []);
  await store.startRestarts();
  assert.deepEqual(done, ['addresses', 'sites', 'relay'], 'nobody uses them yet, so they follow this tubd at once');
});

test('a site whose first start failed opens only when its owner starts it', async (t) => {
  const own = await mkdtemp(path.join(os.tmpdir(), 'tubd-restarts-held-'));
  t.after(() => rm(own, { recursive: true, force: true }));
  const parts = partsOnTheirWay(own);
  parts.come();
  const holds = new Holds(own);
  const sharedSites = new SharedSites({ stateDir: own, container: () => 'tubd-abc-sites', holds, binDir: parts.wanted });
  const { store, state, dir, docker } = await upgraded(t, { blog: { port: 21001, setup: HELD } }, { holds, sharedSites, sitesBin: parts.wanted });
  const blog = path.join(dir, 'tubs/blog');
  await rm(path.join(blog, 'compose.yaml'));
  await writeFile(path.join(blog, 'tub.yaml'), 'name: blog\npublic: { service: app, port: 8080 }\n');
  await writeFile(path.join(blog, 'wrangler.json'), '{"assets":{"directory":"."}}');
  await writeFile(path.join(blog, 'index.html'), 'hi');
  const setup = async () => (JSON.parse(await readFile(path.join(state, 'state.json'), 'utf8')) as { tubs: { blog: { setup?: { hold?: boolean; failed?: string } } } }).tubs.blog.setup;
  docker.change((w) => void (w.fail = { '^run .*-sites': 'port is already allocated' }));
  await assert.rejects(store.start('blog'), /already allocated/);
  assert.deepEqual([(await setup())?.hold, (await setup())?.failed], [true, 'docker run exited 1: port is already allocated']);
  docker.change((w) => void delete w.fail);
  const open = () => docker.get().containers['tubd-abc-sites']?.state;
  for (const again of [() => sharedSites.finishHeld(), () => sharedSites.attach('edge'), () => store.startSites()]) {
    await again();
    assert.equal(open(), undefined);
  }
  // As an older tubd left it: held, and still on the list.
  await sharedSites.publish('blog', blog, 21001);
  docker.change((w) => { for (const n of Object.keys(w.containers)) if (n.startsWith('tubd-abc')) delete w.containers[n]; });
  await store.startSites();
  assert.equal(open(), undefined);
  const mark = path.join(state, 'overrides/blog.restart');
  await writeFile(mark, '');
  await store.start('blog');
  assert.equal(open(), 'running');
  assert.deepEqual([await setup(), await exists(mark)], [undefined, false], 'the start that worked ends its setup and what was cut short');
  assert.deepEqual(await sharedSites.open(), ['blog']);
});

interface Inside {
  launch(name: string): Promise<void>;
  carryOn(name: string, go: string): void;
  exclusive(fn: () => Promise<void>): Promise<void>;
  deployStaged(): Promise<never>;
  carrying: Set<string>;
}

/** A files-only site, blog, on an instance whose parts can be missing. */
async function withSite(t: TestContext, tubs: Record<string, Tub> = {}, extra: Partial<StoreConfig> = {}) {
  const own = await mkdtemp(path.join(os.tmpdir(), 'tubd-restarts-site-'));
  t.after(() => rm(own, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => undefined);
  const parts = partsOnTheirWay(own), holds = new Holds(own);
  const sharedSites = new SharedSites({ stateDir: own, container: () => 'tubd-abc-sites', holds, binDir: parts.wanted });
  const alerts: string[] = [];
  const at = await upgraded(t, { blog: { port: 21001 }, ...tubs }, {
    holds, sharedSites, sitesBin: parts.wanted,
    alerts: { emit: async (kind: string) => void alerts.push(kind), resolve: async () => undefined } as never,
    ...extra,
  });
  const blog = path.join(at.dir, 'tubs/blog');
  await rm(path.join(blog, 'compose.yaml'));
  await writeFile(path.join(blog, 'tub.yaml'), 'name: blog\npublic: { service: app, port: 8080 }\n');
  await writeFile(path.join(blog, 'wrangler.json'), '{"assets":{"directory":"."}}');
  await writeFile(path.join(blog, 'index.html'), 'hi');
  // Each start of an app whose setup is answered.
  const launches: string[] = [];
  const inside = at.store as unknown as Inside;
  const launch = inside.launch.bind(at.store);
  inside.launch = (name) => {
    launches.push(name);
    return launch(name);
  };
  return { ...at, blog, parts, sharedSites, alerts, launches, idle: () => until(() => !inside.carrying.size), site: () => at.docker.get().containers['tubd-abc-sites']?.state };
}

test('an app whose owner has answered waits for a part that is on its way, and starts once it is here', async (t) => {
  // Without a compose file the deploy stops before anything changed; with one, only at the start itself.
  for (const packed of [false, true]) {
    const { store, state, blog, parts, alerts, launches, idle, site } = await withSite(t);
    if (packed) {
      parts.come();
      await applyPack(blog, 'blog', {}, { sites: parts.wanted });
      parts.go('sites');
    }
    await setup(state, { blog: { hold: true, go: 'start' } });
    await store.settleSetups();
    await idle();
    const waits = async () => {
      const s = (await tubsOf(state)).blog!.setup;
      assert.deepEqual([s?.hold, s?.go, s?.failed], [true, 'start', undefined]);
    };
    await waits();
    // What its owner sees: nothing failed.
    assert.equal((await store.get('blog')).setup, undefined);
    assert.deepEqual([(await store.waitHealthy('blog')).state, (await store.waitHealthy('blog')).reason], ['setup', 'blog is set up and will start shortly']);
    assert.deepEqual([await store.deploys.list('blog'), alerts], [[], []]);
    // The next minutes don't try it again. Its owner can, and hears why not.
    await store.settleSetups();
    await idle();
    assert.deepEqual(launches, ['blog']);
    await assert.rejects(store.start('blog'), { status: 503, message: /still setting up sites/ });
    await waits();
    await store.startSites();
    assert.equal(site(), undefined);

    parts.come();
    await store.settleSetups();
    await idle();
    assert.equal(site(), 'running');
    assert.equal((await tubsOf(state)).blog!.setup, undefined);
    assert.deepEqual([launches.length, (await store.deploys.list('blog')).map((d) => d.ok), alerts.filter((a) => a !== 'deploy.done')], [3, [true], []]);
  }
});

test('an app stopped while its start waits for a part stays off until someone starts it', async (t) => {
  const { store, state, parts, alerts, launches, idle, site, again } = await withSite(t);
  await setup(state, { blog: { hold: true, go: 'start' } });
  await store.settleSetups();
  await idle();
  await store.stop('blog');
  parts.come();
  await store.settleSetups();
  await idle();
  // The next tubd leaves it off too.
  const next = again();
  await next.startSites();
  await next.settleSetups();
  assert.equal((next as unknown as Inside).carrying.size, 0);
  assert.deepEqual([site(), launches], [undefined, ['blog']]);
  assert.equal((await store.get('blog')).setup, undefined, 'its page shows a stopped app');
  const { state: health, reason } = await store.waitHealthy('blog');
  assert.deepEqual([health, reason], ['setup', 'blog is set up but was stopped']);
  await store.start('blog');
  assert.equal(site(), 'running');
  assert.equal((await tubsOf(state)).blog!.setup, undefined);
  assert.deepEqual(alerts.filter((a) => a !== 'deploy.done'), []);
});

test('a stop wins from a start after setup, whichever of them came first', async (t) => {
  const { store, state, parts, launches, idle, site } = await withSite(t);
  const inside = store as unknown as Inside;
  const wait = { hold: true, go: 'start' };
  const left = async () => {
    const s = (await tubsOf(state)).blog!.setup;
    return [s?.hold, s?.go, site()];
  };
  // Behind a start under way, which finds its part missing.
  await setup(state, { blog: wait });
  const start = assert.rejects(store.start('blog'), { status: 503 });
  await Promise.all([start, store.stop('blog')]);
  assert.deepEqual([await left(), launches.length], [[true, 'rebuild', undefined], 1]);
  // Before one that waits its turn.
  parts.come();
  await setup(state, { blog: wait });
  let free = () => {};
  const other = inside.exclusive(() => new Promise((r) => void (free = r)));
  const stop = store.stop('blog');
  inside.carryOn('blog', 'start');
  await new Promise((r) => setTimeout(r, 50));
  free();
  await Promise.all([other, stop]);
  await idle();
  assert.deepEqual([await left(), launches.length], [[true, 'rebuild', undefined], 1]);
});

test('an app its owner starts just as tubd carries on with it is started once', async (t) => {
  const { store, state, parts, launches, idle, site } = await withSite(t);
  const inside = store as unknown as Inside;
  parts.come();
  await setup(state, { blog: { hold: true, go: 'start' } });
  let free = () => {};
  const other = inside.exclusive(() => new Promise((r) => void (free = r)));
  const start = store.start('blog');
  inside.carryOn('blog', 'start');
  await new Promise((r) => setTimeout(r, 50));
  free();
  await Promise.all([other, start]);
  await idle();
  assert.deepEqual([site(), launches], ['running', ['blog']]);
});

test('an app stopped before the start after its setup was over keeps what that start still had to do', async (t) => {
  const asks = 'name: asks\nsetup: [{ type: text, key: WHO, title: Who is it for? }]\n';
  const { store, state, docker, launches, idle } = await withSite(t, { fresh: {}, ran: {}, done: {}, asks: { yaml: asks } });
  // tubd was killed during each of them.
  await setup(state, { fresh: { go: 'start', first: true }, ran: { go: 'start', rebuild: true }, done: { go: 'start' }, asks: { go: 'start', rebuild: true } });
  const all = ['fresh', 'ran', 'done', 'asks'];
  for (const n of all) await store.stop(n);
  await store.settleSetups();
  await idle();
  assert.deepEqual([launches, all.map((n) => docker.get().containers[`tub-${n}-app-1`]!.state)], [[], all.map(() => 'exited')]);
  const tubs = await tubsOf(state);
  assert.deepEqual(all.map((n) => [tubs[n]!.setup?.hold, tubs[n]!.setup?.go, tubs[n]!.setup?.rebuild]),
    [[true, 'rebuild', undefined], [undefined, 'rebuild', true], [undefined, undefined, undefined], [undefined, undefined, true]]);
  assert.equal(tubs.done!.setup, undefined);
  assert.deepEqual((await store.setups()).map((s) => s.tub), ['asks'], 'what is still open is still asked');
  for (const n of all) await store.start(n);
  assert.deepEqual(launches, ['fresh', 'ran', 'asks']);
  const after = await tubsOf(state);
  assert.deepEqual(all.map((n) => after[n]!.setup?.go), all.map(() => undefined));
});

test('a new version of an app that was stopped after its setup doesn\'t ask its owner everything again', async (t) => {
  const yaml = 'name: shop\nsetup: [{ type: text, key: WHO, title: Who is it for? }]\n';
  const { store, state, ups } = await withSite(t, { shop: { yaml } });
  await (store as unknown as { baseline(name: string): Promise<void> }).baseline('shop');
  for (const by of ['controller', 'agent']) {
    // Started without the optional answer, then stopped.
    await setup(state, { shop: { hold: true, go: 'rebuild' } });
    await store.redeploy('shop', { by });
    assert.equal((await tubsOf(state)).shop!.setup?.hold, undefined, by);
  }
  assert.equal(ups.length, 2);
});

test('settings saved for an app whose first start failed try it again, unless it was stopped since', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-restarts-keys-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const keys = new SharedKeys(dir);
  const asks = (name: string) => ({ yaml: `name: ${name}\nneeds: [{ key: TOKEN, about: a token }]\n`, state: 'exited' });
  for (const [way, save] of [
    ['by its owner', async (store: TubStore) => { for (const n of ['failed', 'stopped']) await store.setEnvKeys(n, { TOKEN: 'one' }, { apply: true, by: 'owner' }); }],
    ['as a shared key', async (store: TubStore) => void await store.setSharedKey('TOKEN', 'two')],
  ] as const) {
    const { store, state, docker, launches, idle } = await withSite(t, { failed: asks('failed'), stopped: asks('stopped') }, { keys });
    const setups = { hold: true, go: 'start', first: true, failed: 'no space left on device' };
    await setup(state, { failed: setups, stopped: setups });
    await store.stop('stopped');
    await save(store);
    await idle();
    assert.deepEqual(launches, ['failed'], way);
    assert.equal(docker.get().containers['tub-stopped-app-1']!.state, 'exited', way);
  }
});

test('settings saved for an app whose rebuild failed build it again', async (t) => {
  const { store, state, launches, idle } = await withSite(t, { ran: {}, off: { state: 'exited' } });
  await store.start('ran');
  await setup(state, { ran: { go: 'rebuild', rebuild: true }, off: { hold: true, go: 'rebuild' } });
  for (const n of ['ran', 'off']) await store.setEnvKeys(n, { WHO: 'Robin' }, { apply: true });
  await idle();
  assert.deepEqual(launches, ['ran'], 'not one that was stopped');
});

test('an update that fails after its setup is an alert, also for an app that once waited for a part', async (t) => {
  const { store, state, parts, alerts, idle } = await withSite(t);
  await setup(state, { blog: { hold: true, go: 'start' } });
  await store.settleSetups();
  await idle();
  assert.deepEqual(alerts, []);
  parts.come();
  await setup(state, { blog: { go: 'update' } });
  (store as unknown as { checkSource(): Promise<never> }).checkSource = async () => { throw new Error('the repository is gone'); };
  await store.settleSetups();
  await idle();
  assert.deepEqual(alerts, ['deploy.failed']);
});

test('an app that waits for the mesh is tried again once its clients are here too', async (t) => {
  let here = false;
  const clientDir = () => { if (here) return '/nowhere'; throw new NotHere('gateway'); };
  const { store, state, launches, idle } = await withSite(t, { shop: {} }, { meshHead: { get clientDir() { return clientDir(); } } as never });
  (store as unknown as Inside).deployStaged = async () => { throw new NotHere('gateway'); };
  await setup(state, { shop: { hold: true, go: 'start' } });
  for (let i = 0; i < 3; i++) {
    await store.settleSetups();
    await idle();
  }
  assert.deepEqual(launches, ['shop']);
  here = true;
  await store.settleSetups();
  await idle();
  assert.deepEqual(launches, ['shop', 'shop']);
});

test('an app held again is off: its site closes and its containers stop, but not those of one that ran before', async (t) => {
  const { store, state, blog, parts, sharedSites, docker, launches, site } = await withSite(t, { shop: {}, ran: {} });
  parts.come();
  // tubd was killed after both had come up, before it said so. The next start of each fails.
  await sharedSites.publish('blog', blog, 21001);
  await setup(state, { blog: { go: 'start', first: true }, shop: { go: 'start', first: true }, ran: { go: 'start', rebuild: true } });
  await rm(path.join(blog, 'index.html'));
  await writeFile(path.join(blog, 'tub.yaml'), 'name: [');
  docker.change((w) => {
    for (const n of ['shop', 'ran']) w.containers[`tub-${n}-app-1`]!.state = 'running';
    w.fail = { '-p tub-(shop|ran) .* up ': 'no space left on device' };
  });
  await store.settleSetups();
  await until(async () => {
    const { blog: b, shop, ran } = await tubsOf(state);
    return launches.length === 3 && !!b!.setup?.failed && !!shop!.setup?.failed && ran!.setup?.go !== 'start';
  });
  assert.deepEqual([site(), await sharedSites.open()], [undefined, []]);
  assert.equal(docker.get().containers['tub-shop-app-1']!.state, 'exited', 'stopped, and still there for its logs');
  const { shop, ran } = await tubsOf(state);
  assert.equal(shop!.setup!.hold, true);
  assert.match(shop!.setup!.failed!, /no space left on device/);
  assert.match((await store.deploys.list('shop'))[0]!.error!, /no space left on device/);
  assert.equal(ran!.setup?.hold, undefined);
  assert.equal(docker.get().containers['tub-ran-app-1']!.state, 'running');
});

test('a new version that ends the setup of an app and fails to start leaves it off too', async (t) => {
  const { store, state, docker } = await withSite(t, { shop: {} });
  await setup(state, { shop: HELD });
  docker.change((w) => {
    w.containers['tub-shop-app-1']!.state = 'running';
    w.fail = { '-p tub-shop .* up ': 'no space left on device' };
  });
  await (store as unknown as { baseline(name: string): Promise<void> }).baseline('shop');
  await assert.rejects(store.redeploy('shop', { by: 'agent' }), /no space left on device/);
  const { shop } = await tubsOf(state);
  assert.deepEqual([shop!.setup!.hold, /no space left/.test(shop!.setup!.failed!)], [true, true]);
  assert.equal(docker.get().containers['tub-shop-app-1']!.state, 'exited');
});

test('an app Docker gave up on is started again, unless it waits for its owner\'s answers', async (t) => {
  const { store, state, docker } = await upgraded(t, { asked: { mesh: true }, live: { mesh: true } });
  await setup(state, { asked: { ...HELD, failed: 'port is already allocated' } });
  docker.change((w) => {
    for (const n of ['asked', 'live']) Object.assign(w.containers[`tub-${n}-app-1`]!, { state: 'exited', error: 'cannot join network namespace of a non running container', shares: `tub-${n}-tubd-mesh-1` });
  });
  assert.deepEqual(await store.startStranded(), ['live/app']);
  assert.equal(docker.get().containers['tub-asked-app-1']!.state, 'exited');
});
