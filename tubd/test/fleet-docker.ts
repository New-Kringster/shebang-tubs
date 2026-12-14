// Two real HTTP handlers, independent state and sessions, real worker Docker.
// The test transport maps only the worker's mesh origin to a loopback port.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHandler } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { Fleet } from '../src/fleet.ts';
import { InstanceSettings } from '../src/instance.ts';
import { setProjectPrefix } from '../src/override.ts';
import { TubStore } from '../src/store.ts';
import { WebAssets } from '../src/web.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'fleet-test-'));
const servers: Server[] = [];
setProjectPrefix('fleetcheck-' + process.pid + '-');
const mesh = 'http://100.80.4.2:7070';
async function instance(label: string, remote?: string) {
  const dir = path.join(root, label);
  const settings = new InstanceSettings(dir);
  const store = new TubStore({ dir, instance: settings, hostAddress: 'localhost', portRange: [22100, 22150] });
  await store.init();
  await settings.init();
  await settings.set({ mesh: true });
  const auth = new Auth(store.stateDir);
  await auth.init();
  const token = await auth.setup('test', 'only a temporary password');
  const fleet = new Fleet(store.stateDir, settings.uuid, async (url, init) => {
    assert.ok(remote && String(url).startsWith(mesh + '/'));
    return fetch(String(url).replace(mesh, remote), init);
  });
  await fleet.init();
  const handler = createHandler({
    auth, store, fleet, settings, web: await WebAssets.load(path.resolve('web')), downloads: new Downloads(),
    instance: { version: 'test', hostAddress: 'localhost', portRange: [22100, 22150] },
    onboarding: { done: true, finish: async () => {} },
  });
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  async function call(method: string, suffix = '', data?: object | string) {
    const response = await fetch(base + '/v1/fleet' + suffix, {
      method, headers: { cookie: 'tubd_session=' + token, 'x-tubd-csrf': '1', 'content-type': typeof data === 'string' ? 'application/octet-stream' : 'application/json' },
      body: typeof data === 'string' ? data : JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  }
  return { call, store, base, id: settings.uuid, fleet };
}
const worker = await instance('worker');
try {
  const controller = await instance('controller', worker.base);
  const { code } = await worker.call('POST', '/pair');
  await controller.call('POST', '/workers', { code, url: mesh });
  assert.equal((await worker.call('GET')).role, 'worker');
  const route = '/workers/' + worker.id + '/tubs/demo';
  await controller.call('PUT', route, 'services:\n  web:\n    image: nginx:1.27-alpine\n    ports: ["80"]\n');
  await worker.store.syncMesh();
  const inventory = await controller.call('GET');
  assert.equal(inventory.workers[0].online, true);
  assert.equal(inventory.workers[0].tubs[0].name, 'demo');
  assert.equal(inventory.workers[0].tubs[0].meshWanted, false);
  assert.equal(worker.store.meshStatus().sync.total, 0);
  assert.deepEqual((await controller.call('POST', route, { operation: 'mesh' })).result, { on: false });
  assert.deepEqual(await controller.store.list(), []);
  assert.deepEqual((await controller.call('POST', route, { operation: 'stop' })).result, { stopped: 'demo' });
  assert.deepEqual((await controller.call('POST', route, { operation: 'start' })).result, { started: 'demo' });
  await controller.call('DELETE', '/workers/' + worker.id + '?confirm=' + worker.id);
  assert.equal((await worker.call('GET')).role, 'standalone');
  assert.equal((await worker.store.get('demo')).name, 'demo');
  console.log('PASS: paired, deployed only on worker, no mesh sidecar, stopped, started and detached');
} finally {
  for (const server of servers) server.close();
  await worker.store.remove('demo').catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
