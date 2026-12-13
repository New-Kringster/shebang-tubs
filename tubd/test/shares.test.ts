import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { parseMeta } from '../src/meta.ts';
import { buildOverride } from '../src/override.ts';
import {
  garageInit,
  gatewayFiles,
  servicesMounting,
  ShareHeadError,
  Shares,
  shareEnv,
  storeFiles,
  volumeOptions,
  type HeadShare,
  type ShareDeps,
  type ShareKey,
  type SystemTub,
} from '../src/shares.ts';

/** One instance's view, with a head shared between instances. */
function world() {
  const head: { share?: HeadShare & { by: string }; online: boolean; claims: number } = { online: true, claims: 0 };
  const instance = (place: string, opts: { partToken?: boolean; claimRace?: string } = {}) => {
    const tubs = new Map<string, SystemTub>();
    const joined = new Set<string>();
    const removed: string[] = [];
    const deployed: string[] = [];
    const garage: string[][] = [];
    let port = 20100;
    const deps: ShareDeps = {
      local: async (project) => {
        const out: Awaited<ReturnType<ShareDeps['local']>> = {};
        for (const [tub, sys] of tubs) if (sys.project === project) out[sys.kind] = { tub, sys };
        return out;
      },
      token: async (project, prefer) => {
        for (const t of [prefer, `${project}-s3`, `${project}-s3gw`]) if (t && tubs.has(t) && joined.has(t)) return `${place}:${t}`;
        return opts.partToken ? `${place}:part` : undefined;
      },
      deploy: async (name, _files, sys) => {
        deployed.push(name);
        tubs.set(name, { ...sys, port: sys.port || port++ });
        joined.add(name);
      },
      record: async (name, sys) => {
        tubs.set(name, sys);
      },
      remove: async (name) => {
        removed.push(name);
        tubs.delete(name);
      },
      garage: () => async (args) => {
        garage.push(args);
        if (args[0] === 'node') return { code: 0, out: '25840568edeb1e8dc206b8b2faa3f469@127.0.0.1:3901\n' };
        if (args[0] === 'layout' && args[1] === 'show') return { code: 0, out: 'No nodes currently have a role in the cluster.\nCurrent cluster layout version: 0\n' };
        return { code: 0, out: '' };
      },
      head: async (token, method, body) => {
        if (method === 'GET') return { share: head.share ? { ...head.share, online: head.online } : null };
        if (method === 'PUT') {
          head.claims++;
          if (opts.claimRace && !head.share) head.share = { project: 'notes', home: opts.claimRace, machine: `notes-s3-${opts.claimRace}`, online: true, stale: false, by: 'race', ...(body as ShareKey) };
          if (head.share && !head.share.by.startsWith(place)) throw new ShareHeadError(409, `notes's files already live on ${head.share.home}`, { reason: 'taken', home: head.share.home! });
          head.share = { project: 'notes', home: place, machine: `notes-s3-${place}`, online: true, stale: false, by: token, ...(body as ShareKey) };
          return { share: head.share };
        }
        return { deleted: true };
      },
      place: () => place,
      plugin: async () => undefined,
    };
    return { shares: new Shares(deps), tubs, removed, deployed, garage };
  };
  return { head, instance };
}

test('shares: the first instance becomes the home; it asks with a gateway, then keeps a store and drops the gateway', async () => {
  const w = world();
  const home = w.instance('home');
  const conn = await home.shares.ensure('notes');
  assert.equal(conn.role, 'home');
  assert.equal(conn.home, 'home');
  assert.deepEqual(home.deployed, ['notes-s3gw', 'notes-s3']);
  assert.deepEqual(home.removed, ['notes-s3gw']);
  assert.deepEqual([...home.tubs.keys()], ['notes-s3']);
  assert.equal(home.tubs.get('notes-s3')!.key!.accessKeyId, conn.key.accessKeyId);
  assert.match(conn.key.accessKeyId, /^GK[0-9a-f]{24}$/);
  assert.equal(w.head.share!.home, 'home');
  // Garage: a role, the bucket, the key, allowed on it.
  assert.deepEqual(home.garage.map((a) => a.slice(0, 2).join(' ')), ['node id', 'layout show', 'layout assign', 'layout apply', 'bucket create', 'key import', 'bucket allow']);
  // Again: the store is here, no new tubs, the same key claimed again.
  const again = await home.shares.ensure('notes');
  assert.deepEqual(again.key, conn.key);
  assert.deepEqual(home.deployed, ['notes-s3gw', 'notes-s3']);
});

test('shares: a second instance finds the home and keeps a gateway with the key the head gave', async () => {
  const w = world();
  const home = await w.instance('home').shares.ensure('notes');
  const office = w.instance('office', { partToken: true });
  const conn = await office.shares.ensure('notes');
  assert.equal(conn.role, 'remote');
  assert.equal(conn.home, 'home');
  assert.deepEqual(conn.key, home.key);
  assert.deepEqual(office.deployed, ['notes-s3gw'], 'with a part already on the mesh it asks with it, then makes the gateway');
  assert.equal(office.tubs.get('notes-s3gw')!.home, 'home');
  assert.notEqual(conn.port, 0);
});

test('shares: refused, naming the home, while the head can\'t reach its store or after it left', async () => {
  const w = world();
  await w.instance('home').shares.ensure('notes');
  w.head.online = false;
  await assert.rejects(w.instance('office').shares.ensure('notes'), /live on home, which the mesh head can't reach/);
  w.head.online = true;
  w.head.share!.stale = true;
  await assert.rejects(w.instance('office2').shares.ensure('notes'), /kept on home, whose store has left the mesh/);
});

test('shares: losing the race to claim, the store made here goes and the winner is used', async () => {
  const w = world();
  const late = w.instance('late', { claimRace: 'early' });
  const conn = await late.shares.ensure('notes');
  assert.equal(conn.role, 'remote');
  assert.equal(conn.home, 'early');
  assert.ok(late.removed.includes('notes-s3'));
  assert.deepEqual([...late.tubs.keys()], ['notes-s3gw']);
});

test('shares: one project at a time on an instance', async () => {
  const w = world();
  const home = w.instance('home');
  const [a, b] = await Promise.all([home.shares.ensure('notes'), home.shares.ensure('notes')]);
  assert.deepEqual(a.key, b.key);
  assert.equal(home.deployed.filter((d) => d === 'notes-s3').length, 1);
});

test('garage setup: a store with a role already skips the layout; a bucket or key already there is fine; a real refusal is not', async () => {
  const key: ShareKey = { bucket: 'notes', region: 'garage', accessKeyId: 'GK0123456789abcdef01234567', secretAccessKey: 'a'.repeat(64) };
  const calls: string[] = [];
  await garageInit(async (args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'node') return { code: 0, out: 'abcdef0123456789@127.0.0.1:3901' };
    if (args[0] === 'layout') return { code: 0, out: 'ID  Zone  Capacity\nabcdef  home  1T\nCurrent cluster layout version: 1' };
    if (args[0] === 'bucket' && args[1] === 'create') return { code: 1, out: 'Error: CreateBucket returned BucketAlreadyExists (409)' };
    if (args[0] === 'key') return { code: 1, out: 'Error: ImportKey returned KeyAlreadyExists (409)' };
    return { code: 0, out: '' };
  }, key);
  assert.deepEqual(calls, ['node id', 'layout show', 'bucket create', 'key import', 'bucket allow']);
  await assert.rejects(
    garageInit(async (args) => (args[0] === 'node' ? { code: 0, out: 'abcdef0123456789@x' } : args[0] === 'layout' ? { code: 0, out: 'version: 1' } : { code: 1, out: 'Error: no space' }), key),
    /refused garage bucket create: Error: no space/,
  );
});

test('store and gateway files: Garage keeps its data under data/ (the tub\'s disk); the gateway forwards to the store by part name', () => {
  const f = storeFiles('notes', 'f'.repeat(64));
  const c = parse(f['compose.yaml']!) as { services: Record<string, { image: string; volumes: string[]; ports?: unknown }> };
  assert.deepEqual(c.services.garage!.volumes, ['./garage.toml:/etc/garage.toml:ro', './data/meta:/var/lib/garage/meta', './data/data:/var/lib/garage/data']);
  assert.equal(c.services.garage!.ports, undefined, 'its port is published by tubd, on 127.0.0.1 only');
  assert.equal(parseMeta(f['tub.yaml']!).project, 'notes');
  assert.match(f['garage.toml']!, /replication_factor = 1/);
  assert.match(f['garage.toml']!, /rpc_secret = "f{64}"/);
  const g = parse(gatewayFiles('notes')['compose.yaml']!) as { services: Record<string, { command: string[] }> };
  assert.deepEqual(g.services.gateway!.command, ['TCP-LISTEN:3900,fork,reuseaddr', 'TCP:notes-s3:3900']);
  assert.equal(parseMeta(gatewayFiles('notes')['tub.yaml']!).name, 'notes-s3gw');
});

test('tub.yaml shared: needs a project, takes named volumes, keeps the project short enough for its gateway', () => {
  assert.deepEqual(parseMeta('name: web\nproject: notes\nshared: { uploads: {}, avatars: {} }').shared, ['avatars', 'uploads']);
  assert.deepEqual(parseMeta('name: web\nproject: notes\nshared: [uploads]').shared, ['uploads']);
  assert.deepEqual(parseMeta('name: web\nproject: notes\nshared: { uploads: { mode: home } }').shared, ['uploads']);
  assert.equal(parseMeta('name: web\nproject: notes').shared, undefined);
  assert.throws(() => parseMeta('name: web\nshared: { uploads: {} }'), /shared needs project/);
  assert.throws(() => parseMeta('name: web\nproject: notes\nshared: { Up/loads: {} }'), /must be a named volume/);
  assert.throws(() => parseMeta('name: web\nproject: notes\nshared: { uploads: { mode: sync } }'), /mode: home is the only mode/);
  assert.throws(() => parseMeta(`name: web\nproject: ${'a'.repeat(28)}\nshared: { uploads: {} }`), /too long for shared volumes/);
  assert.throws(() => parseMeta('name: web\nproject: notes\nshared: uploads'), /lists the named volumes/);
});

test('the override: a shared volume is the rclone plugin\'s, its services get S3, and a system tub\'s port is on 127.0.0.1 only', () => {
  const key: ShareKey = { bucket: 'notes', region: 'garage', accessKeyId: 'GK0123456789abcdef01234567', secretAccessKey: 'b'.repeat(64) };
  const compose = { services: { web: { image: 'x', volumes: ['uploads:/srv/uploads', 'cache:/c'] }, worker: { image: 'y', volumes: [{ type: 'volume', source: 'uploads', target: '/u' }] }, db: { image: 'z' } }, volumes: { uploads: {}, cache: {} } };
  const users = servicesMounting(compose, ['uploads']);
  assert.deepEqual(users, ['web', 'worker']);
  const text = buildOverride('notes-web', new Map(), [], undefined, undefined, undefined, [{ name: 'cache', device: '/tubs/notes-web/data/volumes/cache' }], undefined, {}, {
    shared: { volumes: [{ name: 'uploads', driver: 'rclone', options: volumeOptions(20100, key, 'uploads') }], env: { services: users, vars: shareEnv('notes', key) } },
  });
  const o = parse(text) as { services: Record<string, { environment?: Record<string, string> }>; volumes: Record<string, { driver: string; driver_opts: Record<string, string> }> };
  assert.equal(o.volumes.uploads!.driver, 'rclone');
  assert.equal(o.volumes.uploads!.driver_opts['s3-endpoint'], 'http://127.0.0.1:20100');
  assert.equal(o.volumes.uploads!.driver_opts.path, 'notes/uploads');
  assert.equal(o.volumes.uploads!.driver_opts['vfs-cache-mode'], 'full');
  assert.equal(o.volumes.cache!.driver, 'local', 'a volume not shared stays in the tub folder');
  assert.equal(o.services.web!.environment!.S3_ENDPOINT, 'http://notes-s3:3900');
  assert.equal(o.services.worker!.environment!.AWS_ACCESS_KEY_ID, key.accessKeyId);
  assert.equal(o.services.db, undefined, 'a service that mounts no shared volume gets no key');

  // A system tub on the mesh: the sidecar publishes the port, on 127.0.0.1 only.
  const meshed = parse(buildOverride('notes-s3', new Map(), [], undefined, undefined, { service: 'garage', hostname: 'notes-s3-home', loginServer: 'http://head', stateDir: '/m', networks: [], hub: { image: 'mesh:1' } }, [], undefined, {}, { loopback: { service: 'garage', hostPort: 20100, port: 3900 } })) as { services: Record<string, { ports?: string[] }> };
  assert.deepEqual(meshed.services['tubd-mesh']!.ports, ['127.0.0.1:20100:3900']);
  // Off the mesh: the service itself.
  const plain = buildOverride('notes-s3', new Map(), [], undefined, undefined, undefined, [], undefined, {}, { loopback: { service: 'garage', hostPort: 20100, port: 3900 } });
  assert.match(plain, /ports: !override\n {6}- "127.0.0.1:20100:3900"/);
});
