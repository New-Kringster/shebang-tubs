// Which image a helper container runs while a newer one waits for the owner.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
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
  await h.approve('addresses', []);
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
  await assert.rejects(h.approve('addresses', []), { code: 'ENOENT' });
  assert.equal(h.pick('addresses', 'c', { running: true, image: OLD }, NEW), OLD);
  await mkdir(dir);
  await h.approve('addresses', []);
  assert.equal(h.pick('addresses', 'c', { running: true, image: OLD }, NEW), NEW, 'a failed save does not block the next');
});

test('overlapping changes are all saved, in order', async (t) => {
  const { dir, h, make } = await holds(t);
  const approved = async () => {
    const saved = (JSON.parse(await readFile(path.join(dir, 'holds.json'), 'utf8')) as { approved: Record<string, object> }).approved;
    for (const x of [h, await make()]) {
      for (const part of ['addresses', 'sites', 'head'] as const) {
        const now = x.pick(part, part, { running: true, image: OLD }, NEW);
        assert.equal(now, part in saved ? NEW : OLD, `${part}: memory and disk agree`);
      }
    }
    return Object.keys(saved);
  };
  await Promise.all([h.approve('addresses', [], [NEW]), h.approve('sites', [], [NEW])]);
  assert.deepEqual(await approved(), ['addresses', 'sites']);
  await Promise.all([h.approve('head', [], [NEW]), h.done('addresses'), h.done('sites')]);
  assert.deepEqual(await approved(), ['head']);
});

test('an unreadable file counts as no approvals, and says so', async (t) => {
  const { dir, make } = await holds(t);
  const said = t.mock.method(console, 'error', () => undefined);
  await make();
  assert.equal(said.mock.callCount(), 0, 'a missing file is normal');
  // The fourth and fifth are how it was saved before it named tubs and versions, which was never released.
  for (const text of ['{"approved":{"sites":{"tubs":[],"to":["sites:2"]}}}\n"]}', '', 'null', '{"approved":["sites"]}', '{"approved":{"sites":["blog"]}}',
    '{"approved":{"sites":{"tubs":["blog"]}}}', '{"approved":{"sites":{"tubs":[],"to":"sites:2"}}}', '{"approved":{"sites":{"tubs":[1],"to":["sites:2"]}}}']) {
    said.mock.resetCalls();
    await writeFile(path.join(dir, 'holds.json'), text);
    const h = await make();
    assert.equal(h.pick('sites', 's', { running: true, image: 'sites:1' }, 'sites:2'), 'sites:1');
    assert.match(String(said.mock.calls[0]?.arguments[0]), /holds\.json/, JSON.stringify(text));
  }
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

test('a part nobody uses may move without an approval, only while that runs', async (t) => {
  const { dir, h } = await holds(t);
  const running = { running: true, image: OLD };
  const waiting = [{ part: 'addresses', container: 'c', from: OLD, to: NEW }];
  const saved = () => readFile(path.join(dir, 'holds.json'), 'utf8').catch(() => 'none');
  h.pick('addresses', 'c', running, NEW);
  await assert.rejects(h.unused('addresses', async () => {
    assert.equal(h.pick('addresses', 'c', running, NEW), NEW);
    assert.equal(h.pick('sites', 's', { running: true, image: 'sites:1' }, 'sites:2'), 'sites:1', 'only that part');
    assert.equal(h.isApproved('addresses'), false);
    assert.equal(await saved(), 'none', 'killed here, the next start looks again');
    throw new Error('pull failed');
  }), /pull failed/);
  assert.deepEqual(h.list().filter((x) => x.part === 'addresses'), waiting, 'not moved: it waits again');
  assert.equal(h.pick('addresses', 'c', running, NEW), OLD);
  await h.unused('addresses', async () => void h.pick('addresses', 'c', running, NEW));
  assert.deepEqual(h.list().filter((x) => x.part === 'addresses'), []);
  // The owner's own approval is not touched by it.
  await h.approve('addresses', []);
  await h.unused('addresses', async () => undefined);
  assert.equal(h.isApproved('addresses'), true);
});

test('an approval is for the tubs it was given for, and that is saved', async (t) => {
  const { dir, h, make } = await holds(t);
  assert.deepEqual(h.agreed('gateway'), []);
  await h.approve('gateway', ['alpha', 'beta']);
  await h.approve('networks', ['plain']);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'holds.json'), 'utf8')), { approved: { gateway: { tubs: ['alpha', 'beta'], to: [] }, networks: { tubs: ['plain'], to: [] } } });
  for (const x of [h, await make()]) assert.deepEqual([x.agreed('gateway'), x.agreed('networks')], [['alpha', 'beta'], ['plain']]);
  await h.approve('gateway', ['beta']);
  await h.done('networks');
  for (const x of [h, await make()]) assert.deepEqual([x.agreed('gateway'), x.agreed('networks'), x.isApproved('networks')], [['beta'], [], false]);
});

test('an approval is for the versions that waited then, and counts for no other', async (t) => {
  const { h, make } = await holds(t);
  const running = { running: true, image: OLD }, NEWER = 'caddy:2.12-alpine';
  h.pick('addresses', 'c', running, NEW);
  await h.approve('addresses', [], ['cloudflared:2']);
  // Cut short, and the next tubd wants yet another version.
  for (const x of [h, await make()]) {
    assert.equal(x.covers('addresses'), true, 'nothing else waits');
    assert.deepEqual(x.allowed('addresses'), [NEW, 'cloudflared:2']);
    assert.equal(x.pick('addresses', 'c', running, NEWER), OLD);
    assert.equal(x.covers('addresses'), false);
    assert.equal(x.pick('addresses', 'c', running, NEW), NEW);
    assert.equal(x.covers('addresses', ['cloudflared:2']), true);
    assert.equal(x.covers('addresses', ['cloudflared:3']), false, 'for one no container was found to wait for');
    assert.equal(x.pick('addresses', 'd', { running: true, image: 'cloudflared:1' }, 'cloudflared:2'), 'cloudflared:2');
  }
  assert.equal(h.covers('sites'), false, 'no approval');
  // Agreed to again: what the first approval let move already no longer waits, so that one still counts.
  h.pick('addresses', 'e', running, NEWER);
  await h.approve('addresses', []);
  assert.deepEqual([h.pick('addresses', 'c', running, NEW), h.pick('addresses', 'e', running, NEWER)], [NEW, NEWER]);
  await h.done('addresses');
  assert.equal(h.pick('addresses', 'c', running, NEW), OLD);
});

test('with a hash, that tells versions apart and not the image\'s name', async (t) => {
  const { h, make } = await holds(t);
  const pick = (x: Holds, image: string, hash?: string) => x.pick('relay', 'b', { running: true, image, hash }, 'tubd:2', 'new');
  assert.equal(pick(h, 'tubd:1', 'new'), 'tubd:1', 'the same version in an older release: it stays on it');
  assert.deepEqual(h.list(), []);
  for (const hash of ['old', '', undefined]) {
    assert.equal(pick(h, 'tubd:2', hash), 'tubd:2', 'another version under the same name');
    assert.deepEqual(h.list(), [{ part: 'relay', container: 'b', from: 'tubd:2', to: 'new' }]);
  }
  await h.approve('relay', []);
  for (const x of [h, await make()]) {
    assert.equal(pick(x, 'tubd:1', 'old'), 'tubd:2');
    assert.deepEqual(x.list(), []);
    assert.deepEqual(x.allowed('relay'), ['new']);
    assert.equal(x.pick('relay', 'b', { running: true, image: 'tubd:1', hash: 'old' }, 'tubd:2', 'newer'), 'tubd:1');
  }
});

test('while nobody uses a part, what waited is what may move', async (t) => {
  const { h } = await holds(t);
  h.pick('relay', 'b', { running: true, image: OLD }, NEW);
  assert.deepEqual(h.allowed('relay'), []);
  await h.unused('relay', async () => assert.deepEqual(h.allowed('relay'), [NEW]));
  assert.deepEqual(h.allowed('relay'), []);
});
