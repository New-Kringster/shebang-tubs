import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { Cluster, healthy } from '../src/cluster.ts';
import { SharedObjects } from '../src/shared-objects.ts';
import type { TubInfo } from '../src/store.ts';
import { Readable } from 'node:stream';

const machine = { cpus: 4, cpuPercent: 50, memory: { availableBytes: 4 * 2 ** 30 }, disk: { freeBytes: 20 * 2 ** 30 } };
const peers = () => ['a', 'b', 'c'].map((id, i) => ({ id, url: 'http://100.80.1.' + (i + 1) + ':7070' }));
const running = { createdAt: 'now', services: [{ service: 'app', state: 'running', health: 'healthy' }] } as TubInfo;

test('per-collection credentials, version checks, restart, rotation and revocation', async t => {
  const dir = await mkdtemp('/tmp/objects-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const s = new SharedObjects(dir);
  const token = (await s.key('demo', false)).token!;
  const body = Buffer.from('abc');
  const first = await s.access('demo','file',token,'PUT',undefined,'*',body);
  await assert.rejects(s.access('demo','file',token,'PUT',undefined,'*',body), /version/);
  await assert.rejects(s.access('demo','file',token,'PUT',undefined,undefined,body), /If-Match/);
  await assert.rejects(s.access('demo','../secret',token,'GET'), /invalid/);
  await assert.rejects(s.access('other','file',token,'GET'), /invalid/);
  assert.deepEqual((await new SharedObjects(dir).access('demo','file',token,'GET')).data, body);
  const second = await s.access('demo','file',token,'PUT',first.tag,undefined,Buffer.from('different'));
  await assert.rejects(s.access('demo','file',token,'DELETE',first.tag), /version/);
  const next = (await s.key('demo', false)).token!;
  await assert.rejects(s.access('demo','file',token,'GET'), /invalid/);
  await s.access('demo','file',next,'DELETE',second.tag);
  await s.key('demo', true);
  await assert.rejects(s.access('demo','file',next,'GET'), /invalid/);
});

test('placement avoids collisions, persists members and excludes stale deployments', async t => {
  const dir = await mkdtemp('/tmp/pool-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const created: string[] = [];
  const c = new Cluster(dir, peers, async (id, op) => {
    if (op === 'capacity') return { machine: { ...machine, cpus: id === 'c' ? 8 : 4 }, occupied: id === 'a' };
    created.push(id);
    return { createdAt: 'now' };
  });
  await assert.rejects(c.place('demo', 2, { cpu: 3 }, Readable.from(['x'])), /not enough/);
  assert.deepEqual(created, []);
  await c.place('demo', 2, { memoryMiB: 100 }, Readable.from(['x']));
  assert.deepEqual(created, ['c', 'b']);
  const restored = new Cluster(dir, peers, async id => ({ createdAt: id === 'c' ? 'new' : 'now', ready: true, port: 22000 }));
  await restored.init();
  const { members } = await restored.backends('demo');
  assert.equal(members[0]!.healthy, false);
  assert.ok('upstream' in members[1]!);
  assert.equal(members[1]!.upstream, 'http://100.80.1.2:22000');
  assert.equal(healthy(running), true);
  assert.equal(healthy({ ...running, services: [] }), false);
  assert.equal(healthy({ ...running, activity: 'deploying' }), false);
});

test('migration restores the source only when destination submission has not begun', async t => {
  const dir = await mkdtemp('/tmp/move-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const fail of ['archive','create']) {
    let stopped = false;
    const c = new Cluster(dir, peers, async (_id, op) => {
      if (op === 'archive') stopped = true;
      if (op === fail) throw Error('outage');
      if (op === 'capacity') return { occupied: false };
      if (op === 'get') return stopped ? { ...running, services: [] } : running;
      if (op === 'start') stopped = false;
      if (op === 'archive') return new Response('copy');
    });
    await assert.rejects(c.move('demo','a','b'), /outage/);
    assert.equal(stopped, fail === 'create');
  }
});
