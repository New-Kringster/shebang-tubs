// Moving a public address from one tub to another, through a real TubStore with
// stand-ins for Docker, the tunnel and the account server.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import type { Route } from '../src/edge.ts';
import { TubError } from '../src/errors.ts';
import { Providers } from '../src/providers.ts';
import type { InstanceState, TubRecord } from '../src/state.ts';
import { TubStore } from '../src/store.ts';
import { fakeAuthApis } from './fakes.ts';

mock.method(console, 'error', () => {});
const rejectsWith = (p: Promise<unknown>, status: number, match: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TubError && e.status === status && match.test(e.message));

type Tub = { rec?: Partial<TubRecord>; yaml?: string; state?: string };

async function setup(tubs: Record<string, Tub>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-move-'));
  const api = fakeAuthApis();
  await mkdir(path.join(root, 'p'));
  const providers = new Providers(path.join(root, 'p'), { fetch: api.fetchFn });
  await providers.init();
  /** Everything that reached the tunnel and Docker, in order. */
  const did: string[] = [];
  const fail: { routes?: boolean; record?: boolean; up?: string } = {};
  let routes: Route[] = [];
  /** Whose DNS record each address has. */
  const records: Record<string, string> = {};
  const ownProxy = new Set<string>();
  const nothing = async () => {};
  const edge = {
    enabled: true, network: 'edge-test', domains: ['example.com'],
    refreshFriend: nothing, checkFree: nothing, ensureNetwork: nothing, addRecord: nothing, removeRecord: nothing,
    hostname: (label: string) => `${label}.example.com`,
    setRoutes: async (r: Route[]) => {
      did.push('routes');
      routes = r;
      if (fail.routes) { fail.routes = false; throw new Error('tunnel down'); }
    },
    handRecord: async (from: string, to: string, host: string) => {
      if (fail.record) { fail.record = false; throw new TubError(502, 'no record'); }
      did.push(`record ${host} ${from} > ${to}`);
      records[host] = to;
    },
    rulesRefusal: (h: string) => (ownProxy.has(h) ? `${h} is served by your own npm` : undefined),
  };
  const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [20000, 20999], providers, edge: edge as never });
  await store.init();
  const priv = store as unknown as { compose(name: string, dir: string, rec: TubRecord): unknown; state: { read(): Promise<InstanceState> } };
  priv.compose = (name, _dir, rec) => ({
    up: async () => {
      did.push(`up ${name} ${rec.domain ?? '-'}`);
      if (fail.up === name) { fail.up = undefined; throw new Error(`${name} would not start`); }
    },
    ps: async () => [{ service: 'web', state: tubs[name]!.state ?? 'running' }],
  });
  const all: Record<string, TubRecord> = {};
  let port = 20001;
  for (const [name, t] of Object.entries(tubs)) {
    const dir = path.join(store.tubsDir, name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'compose.yaml'), 'services:\n  web:\n    image: nginx\n  api:\n    image: nginx\n');
    await writeFile(path.join(dir, 'tub.yaml'), `name: ${name}\n${t.yaml ?? 'public: { service: web, port: 80 }\n'}`);
    all[name] = { port: port++, fixedPorts: [], createdAt: '2026-12-30T00:00:00Z', ...t.rec };
    for (const h of [t.rec?.domain, ...(t.rec?.addresses ?? []).map((a) => a.host)]) if (h) records[h] = name;
  }
  const file = path.join(store.stateDir, 'state.json');
  await writeFile(file, JSON.stringify({ tubs: all }));
  const rec = async (name: string) => (await priv.state.read()).tubs[name]!;
  const override = (name: string) => readFile(path.join(store.stateDir, 'overrides', `${name}.yaml`), 'utf8').catch(() => '');
  const env = (name: string) => readFile(path.join(store.tubsDir, name, '.env'), 'utf8').catch(() => '');
  return { store, did, fail, records, ownProxy, rec, override, env, saved: () => readFile(file, 'utf8'), to: (host: string) => routes.find((r) => r.hostname === host)?.tub, done: () => rm(root, { recursive: true, force: true }) };
}

const NOTES = { rec: { domain: 'notes.example.com', addresses: [{ host: 'n2.example.com' }] } };

describe('moving an address to another tub', () => {
  it('opens the other tub there, in one change of the routes, and hands over the DNS record', async () => {
    const t = await setup({ notes: NOTES, photos: {} });
    const { from, to } = await t.store.moveAddress('notes', 'n2', 'photos');
    assert.deepEqual([from.domain, from.publics?.[0]?.addresses], ['notes.example.com', ['notes.example.com']]);
    assert.deepEqual([to.name, to.domain], ['photos', 'n2.example.com']);
    assert.equal(t.to('n2.example.com'), 'photos');
    assert.equal(t.to('notes.example.com'), 'notes');
    // The other tub is ready before visitors are sent there, and the routes change once: nobody finds the address gone.
    assert.deepEqual(t.did, ['up photos n2.example.com', 'routes', 'record n2.example.com notes > photos', 'up notes notes.example.com']);
    assert.match(await t.override('photos'), /edge-test/);
    await t.done();
  });

  it('the next address becomes the main one, and a tub left with none leaves the edge network', async () => {
    const t = await setup({ notes: NOTES, photos: { rec: { domain: 'photos.example.com' } } });
    await t.store.moveAddress('notes', 'notes.example.com', 'photos');
    assert.deepEqual([(await t.rec('notes')).domain, (await t.rec('notes')).addresses], ['n2.example.com', undefined]);
    assert.deepEqual([(await t.rec('photos')).domain, (await t.rec('photos')).addresses], ['photos.example.com', [{ host: 'notes.example.com' }]], 'the main address of the other tub stays');
    await t.store.moveAddress('notes', 'n2', 'photos');
    assert.equal((await t.rec('notes')).domain, undefined);
    assert.doesNotMatch(await t.override('notes'), /edge-test/);
    await t.done();
  });

  it('reaches the service that is asked for, also another one of the same tub', async () => {
    const two = 'public:\n  - { service: web, port: 80 }\n  - { service: api, port: 81 }\n';
    const t = await setup({ notes: NOTES, shop: { yaml: two, rec: { ports: { api: 20100 } } } });
    await rejectsWith(t.store.moveAddress('notes', 'n2', 'shop', 'db'), 400, /db is not a public service of shop/);
    await t.store.moveAddress('notes', 'n2', 'shop', 'api');
    assert.deepEqual([(await t.rec('shop')).domain, (await t.rec('shop')).addresses], [undefined, [{ host: 'n2.example.com', service: 'api' }]]);
    t.did.length = 0;
    await t.store.moveAddress('shop', 'n2', 'shop', 'web');
    assert.deepEqual([(await t.rec('shop')).domain, (await t.rec('shop')).addresses], ['n2.example.com', undefined]);
    assert.deepEqual(t.did, ['up shop n2.example.com', 'routes'], 'the record was its own already');
    t.did.length = 0;
    await t.store.moveAddress('shop', 'n2', 'shop');
    assert.deepEqual(t.did, [], 'it opens that already');
    await t.done();
  });

  it('stays paused when it was, and a redirect it was part of ends', async () => {
    const t = await setup({ notes: { rec: { domain: 'example.com', addresses: [{ host: 'www.example.com' }], paused: ['www.example.com'], redirect: { from: 'www.example.com', to: 'example.com' } } }, photos: {} });
    await t.store.moveAddress('notes', 'www.example.com', 'photos');
    assert.deepEqual([(await t.rec('photos')).paused, (await t.rec('notes')).paused], [['www.example.com'], undefined]);
    assert.equal(t.to('www.example.com'), undefined);
    assert.equal((await t.rec('notes')).redirect, undefined);
    await t.done();
  });

  it('leaves a stopped tub stopped, on either side', async () => {
    const t = await setup({ notes: { ...NOTES, state: 'exited' }, photos: { state: 'exited' } });
    await t.store.moveAddress('notes', 'n2', 'photos');
    assert.deepEqual(t.did, ['routes', 'record n2.example.com notes > photos']);
    assert.match(await t.override('photos'), /edge-test/, 'it is reachable once it starts');
    await t.done();
  });

  it('gives the other tub’s sign-in the address, and takes it off the first', async () => {
    const auth = 'public: { service: web, port: 80 }\naccount: /account\nauth: shebang\n';
    const t = await setup({ notes: { rec: {}, yaml: auth }, photos: { yaml: auth } });
    await t.store.setDomain('notes', 'a');
    await t.store.addAddress('notes', 'b');
    await t.store.moveAddress('notes', 'b', 'photos');
    assert.deepEqual((await t.rec('photos')).auth?.redirects.filter((r) => r.startsWith('https:')), ['https://b.example.com/auth/callback']);
    assert.deepEqual((await t.rec('notes')).auth?.redirects.filter((r) => r.startsWith('https:')), ['https://a.example.com/auth/callback']);
    assert.match(await t.env('photos'), /SHEBANG_AUTH_CLIENT_ID=/);
    await t.done();
  });

  for (const [what, set] of [
    ['the tunnel refuses the routes', { routes: true }],
    ['the DNS record can’t be handed over', { record: true }],
    ['the other tub won’t start with it', { up: 'photos' }],
    ['the first tub won’t start without it', { up: 'notes' }],
  ] as const) {
    it(`changes nothing when ${what}`, async () => {
      const auth = 'public: { service: web, port: 80 }\naccount: /account\nauth: shebang\n';
      const t = await setup({ notes: NOTES, photos: { yaml: auth } });
      const before = await t.saved();
      Object.assign(t.fail, set);
      await assert.rejects(t.store.moveAddress('notes', 'n2', 'photos'));
      assert.equal(await t.saved(), before);
      assert.equal(t.to('n2.example.com') ?? 'notes', 'notes', 'visitors get the first tub again');
      assert.equal(t.records['n2.example.com'], 'notes');
      assert.equal(await t.env('photos'), '');
      assert.doesNotMatch(await t.override('photos'), /edge-test/);
      assert.equal((await t.store.get('photos')).activity, undefined);
      // And it can be tried again.
      assert.equal((await t.store.moveAddress('notes', 'n2', 'photos')).to.domain, 'n2.example.com');
      await t.done();
    });
  }

  it('refuses what can’t have it, and says why', async () => {
    const t = await setup({
      notes: NOTES, internal: { yaml: '' }, preview: { rec: { domain: 'pr-1.example.com', preview: { of: 'notes', branch: 'x', title: 'X', url: '' } as never } },
      locked: { rec: { gate: { user: 'guest', hash: 'x', since: '' } } },
    });
    t.ownProxy.add('n2.example.com');
    const before = await t.saved();
    await rejectsWith(t.store.moveAddress('notes', 'nope', 'locked'), 404, /notes has no address nope/);
    await rejectsWith(t.store.moveAddress('notes', 'n2', 'gone'), 404, /no tub named gone/);
    await rejectsWith(t.store.moveAddress('notes', 'n2', 'internal'), 400, /internal has no public service/);
    await rejectsWith(t.store.moveAddress('notes', 'n2', 'locked'), 409, /locked has a password in front of it/);
    await rejectsWith(t.store.moveAddress('notes', 'n2', 'preview'), 409, /preview is a preview/);
    await rejectsWith(t.store.moveAddress('preview', 'pr-1', 'locked'), 409, /preview is a preview/);
    assert.equal(await t.saved(), before);
    assert.deepEqual(t.did, []);
    await t.done();
  });
});
