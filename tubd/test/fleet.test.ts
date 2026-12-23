import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import type { Store } from '../src/api.ts';
import { Fleet, workerOrigin } from '../src/fleet.ts';

it('only sends controller credentials to HTTPS or a literal mesh address', () => {
  assert.equal(workerOrigin('http://100.80.2.3:7070'), 'http://100.80.2.3:7070');
  assert.equal(workerOrigin('https://worker.example/'), 'https://worker.example');
  for (const value of ['http://worker.example', 'http://100.128.0.1', 'http://100.80.1.1.example', 'https://a:b@worker.example', 'https://worker.example/api']) {
    assert.throws(() => workerOrigin(value));
  }
});

it('expires and consumes pairing codes and rejects a stale or misdirected controller key', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'worker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const worker = new Fleet(dir, 'worker');
  const expired = worker.pairing();
  t.mock.timers.tick(600001);
  await assert.rejects(worker.accept(expired.code, 'controller'), /expired/);
  const { code } = worker.pairing();
  await assert.rejects(worker.accept(code, 'worker'), /cannot pair/);
  const { key } = await worker.accept(code, 'controller');
  await assert.rejects(worker.accept(code, 'controller'), /invalid/);
  assert.throws(() => worker.pairing(), /standalone/);
  const filename = path.join(dir, 'fleet.json');
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  const stored = await readFile(filename, 'utf8');
  assert.ok(!stored.includes(key) && !stored.includes(code));
  const restored = new Fleet(dir, 'worker');
  await restored.init();
  const request = (token: string, controller: string, id: string, op = 'inventory') =>
    restored.execute({ list: async () => [] } as unknown as Store, { name: 'test', version: '1' }, token, controller, id, op, 'app', (async function* () {})());
  await assert.rejects(request(code, 'controller', 'worker'), /invalid/);
  await assert.rejects(request(key, 'other', 'worker'), /invalid/);
  await assert.rejects(request(key, 'controller', 'other'), /invalid/);
  await assert.rejects(request(key, 'controller', 'worker', 'owners'), /unsupported/);
  assert.deepEqual(await request(key, 'controller', 'worker'), { name: 'test', version: '1', tubs: [] });
  const withImage = await restored.execute({ list: async () => [] } as unknown as Store,
    { name: 'test', version: '1', profile: { type: 'image/png', base64: 'YQ==', revision: 'one' } },
    key, 'controller', 'worker', 'inventory', '', (async function* () {})());
  assert.deepEqual(withImage, { name: 'test', version: '1', tubs: [], profile: { iconUrl: 'data:image/png;base64,YQ==' } });
  await restored.leave();
  await assert.rejects(request(key, 'controller', 'worker'), /invalid/);
});

it('keeps independent workers and isolates an outage across a controller restart', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'controller-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const code = 'x'.repeat(43);
  const key = 'y'.repeat(43);
  const transport: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, 'error');
    const u = new URL(String(input));
    const id = u.hostname.split('.')[0]!;
    const bearer = new Headers(init?.headers).get('authorization');
    if (u.pathname.endsWith('/pair')) {
      assert.equal(bearer, 'Bearer ' + code);
      return Response.json({ id, key });
    }
    assert.equal(bearer, 'Bearer ' + key);
    if (id === 'offline') throw new Error('disconnected');
    const profile = new Headers(init?.headers).has('x-tubs-profile') ? { icon: 'trees', color: '#ccbbee' } : undefined;
    return Response.json({ name: id, version: '1', tubs: [], profile });
  };
  const fleet = new Fleet(dir, 'control', transport);
  await fleet.add('https://offline.example', code);
  await fleet.add('https://live.example', code);
  assert.throws(() => fleet.pairing(), /standalone/);
  const restored = new Fleet(dir, 'control', transport);
  await restored.init();
  const view = await restored.inventory();
  assert.deepEqual(view.workers.map(w => w.online), [false, true]);
  assert.ok(!JSON.stringify(view).includes(key));
  assert.equal(view.workers[1]?.profile, undefined);
  assert.deepEqual((await restored.inventory(true)).workers[1]?.profile, { icon: 'trees', color: '#ccbbee' });
  await assert.rejects(restored.remove('offline', false), /unreachable/);
  assert.equal(restored.status().workers.length, 2);
  await restored.remove('offline', true);
  assert.deepEqual(restored.status().workers.map(w => w.id), ['live']);
});
