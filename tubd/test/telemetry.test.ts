import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Telemetry } from '../src/telemetry.ts';

async function setup(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), 'telemetry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const posts: string[] = [];
  const state = { allowed: true, ready: true };
  /** A tubd start: `before` is what an instance set up earlier was doing. */
  const start = async (before?: boolean) => {
    const c = new Telemetry(dir, {
      allowed: () => state.allowed,
      ready: () => state.ready,
      metrics: async () => ({ tubs: 3, pageviews5m: 1, liveVisitors: 1, pageviews24h: 5, visitors24h: 2, requests24h: 8 }),
      fetch: async (_, opts) => {
        if (opts?.body) posts.push(String(opts.body));
        return Response.json({ latest: '1.2.3', items: [] });
      },
    });
    await c.init(before);
    return c;
  };
  return { dir, posts, state, start };
}

test('telemetry starts on for a new instance and waits until setup is finished', async t => {
  const { posts, state, start } = await setup(t);
  state.ready = false;
  const c = await start();
  assert.equal(c.status().enabled, true);
  assert.equal(c.status().reporting, false);
  await c.report();
  assert.equal(posts.length, 0, 'nothing leaves before the owner has seen the choice');
  state.ready = true;
  await c.report();
  assert.equal(JSON.parse(posts[0]).tubs, 3);
  // The next start finds setup finished. That must not read as an old instance with telemetry off.
  assert.equal((await start(false)).status().enabled, true);
});

test('the owner can always turn telemetry off, and the news feed keeps working', async t => {
  const { posts, start } = await setup(t);
  const c = await start();
  await c.set(false);
  await c.report();
  // Agreeing to Shebang services no longer overrides a saved no.
  const restarted = await start(true);
  assert.equal(restarted.status().enabled, false);
  await restarted.report();
  await restarted.refresh();
  assert.equal(posts.length, 0);
  assert.equal(restarted.status().feed?.latest, '1.2.3');
  await restarted.set(true);
  await restarted.report();
  assert.equal(posts.length, 1);
});

test('an update keeps what an existing instance was doing', async t => {
  for (const before of [true, false]) {
    const { start } = await setup(t);
    assert.equal((await start(before)).status().enabled, before);
    assert.equal((await start(!before)).status().enabled, before, 'decided once, on the first start');
  }
});

test('the operator can block reports, and a damaged choice stays off', async t => {
  const { dir, posts, state, start } = await setup(t);
  state.allowed = false;
  const c = await start();
  await c.report();
  assert.deepEqual([posts.length, c.status().enabled, c.status().blocked], [0, true, true]);
  state.allowed = true;
  await writeFile(path.join(dir, 'telemetry.json'), '{"ena');
  const damaged = await start(true);
  await damaged.report();
  assert.equal(damaged.status().enabled, false);
  assert.equal(posts.length, 0);
});
