import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { TubStore } from '../src/store.ts';

test('a private project service on the mesh must stay up even if a helper is running', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-private-project-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'tubs', 'part');
  await mkdir(app, { recursive: true });
  await mkdir(path.join(dir, '.tubd'));
  await writeFile(path.join(app, 'tub.yaml'), 'name: part\nproject: demo');
  await writeFile(path.join(app, 'compose.yaml'), 'services: {api: {image: node}, helper: {image: alpine}}');
  const file = path.join(dir, '.tubd', 'state.json');
  const record = { fixedPorts: [], createdAt: '' };
  await writeFile(file, JSON.stringify({ tubs: { part: { ...record, mesh: { hostname: 'part-test', hub: {} } } } }));
  const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20100] });
  const running = { service: 'helper', state: 'running', health: '', exitCode: 0 };
  const services = [running, { ...running, service: 'api', state: 'exited' }];
  (store as unknown as { compose(): object }).compose = () => ({
    ps: async () => services,
    containerId: async () => undefined,
    logs: async () => '',
  });
  const check = () => store.waitHealthy('part', { settleMs: 0 });
  const failed = await check();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.service, 'api');
  assert.match(failed.reason ?? '', /mesh/);
  services.pop();
  assert.equal((await check()).state, 'failed', 'the mesh service is missing altogether');
  services.push({ ...running, service: 'api' });
  services.push({ ...running, service: 'migrate', state: 'exited' });
  assert.equal((await check()).state, 'healthy');
  await writeFile(file, JSON.stringify({ tubs: { part: record } }));
  services[1]!.state = 'exited';
  assert.equal((await check()).state, 'healthy', 'no mesh or published port requires a permanent listener');
});
