// Which image a helper container runs while a newer one waits for the owner.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Holds } from '../src/parts/hold.ts';

const OLD = 'caddy:2.10-alpine', NEW = 'caddy:2.11-alpine';

async function holds(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-holds-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const make = async () => {
    const h = new Holds(dir);
    await h.init();
    return h;
  };
  return { dir, make, h: await make() };
}

test('a container that is missing or stopped gets the wanted image, and nothing waits', async (t) => {
  const { h } = await holds(t);
  assert.equal(h.pick('addresses', 'c', undefined, NEW), NEW);
  assert.equal(h.pick('addresses', 'c', { running: false, image: OLD }, NEW), NEW);
  assert.deepEqual(h.list(), []);
});

test('a running container keeps its image, and the newer one waits', async (t) => {
  const { h } = await holds(t);
  assert.equal(h.pick('addresses', 'c', { running: true, image: OLD }, NEW), OLD);
  assert.deepEqual(h.list(), [{ part: 'addresses', container: 'c', from: OLD, to: NEW }]);
});

test('an approval lets the newer image in, also after a restart, until it is done', async (t) => {
  const { dir, h, make } = await holds(t);
  const running = { running: true, image: OLD };
  h.pick('addresses', 'c', running, NEW);
  await h.approve('addresses');
  assert.equal((await stat(path.join(dir, 'holds.json'))).mode & 0o777, 0o600);
  for (const x of [h, await make()]) {
    assert.equal(x.pick('addresses', 'c', running, NEW), NEW);
    assert.deepEqual(x.list(), []);
    assert.equal(x.pick('sites', 's', { running: true, image: 'sites:1' }, 'sites:2'), 'sites:1', 'only the part that was approved');
  }
  await h.done('addresses');
  for (const x of [h, await make()]) assert.equal(x.pick('addresses', 'c', running, NEW), OLD, 'the next version asks again');
});

test('an approval that cannot be saved does not count', async (t) => {
  const { dir, h } = await holds(t);
  await rm(dir, { recursive: true });
  await assert.rejects(h.approve('addresses'), { code: 'ENOENT' });
  assert.equal(h.pick('addresses', 'c', { running: true, image: OLD }, NEW), OLD);
});

test('another repository is another program, and is replaced', async (t) => {
  const { h } = await holds(t);
  const picks = (from: string, to: string) => h.pick('addresses', 'c', { running: true, image: from }, to);
  assert.equal(picks('cloudflare/cloudflared:x', 'fatedier/frpc:y'), 'fatedier/frpc:y');
  assert.equal(picks('localhost:5000/a', 'localhost:5000/b'), 'localhost:5000/b', 'a port is not a tag');
  assert.deepEqual(h.list(), []);
  const digest = `localhost:5000/a:1@sha256:${'0'.repeat(64)}`;
  assert.equal(picks(digest, 'localhost:5000/a:2'), digest, 'the same program by digest');
});

test('a hold goes once the container runs the wanted image', async (t) => {
  const { h } = await holds(t);
  h.pick('addresses', 'c', { running: true, image: OLD }, NEW);
  assert.equal(h.pick('addresses', 'c', { running: true, image: NEW }, NEW), NEW);
  assert.deepEqual(h.list(), []);
});
