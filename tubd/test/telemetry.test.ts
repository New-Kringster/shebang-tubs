import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Telemetry } from '../src/telemetry.ts';

test('services require telemetry without changing the standalone preference or announcement feed', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'telemetry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const posts: string[] = [];
  let agreed = false;
  let allowed = true;
  const client = () => new Telemetry(dir, {
    required: () => agreed,
    allowed: () => allowed,
    metrics: async () => ({ tubs: 3, pageviews5m: 1, liveVisitors: 1, pageviews24h: 5, visitors24h: 2, requests24h: 8 }),
    fetch: async (_, opts) => {
      if (opts?.body) posts.push(String(opts.body));
      return Response.json({ latest: '1.2.3', items: [] });
    },
  });
  const c = client();
  await c.init();
  await c.report();
  assert.equal(posts.length, 0);
  agreed = true;
  assert.equal(c.status().required, true);
  assert.equal(c.status().enabled, true);
  await assert.rejects(c.set(false), { status: 409 });
  await c.set(true);
  await c.report();
  assert.equal(JSON.parse(posts[0]).tubs, 3);
  allowed = false;
  await c.report();
  assert.equal(posts.length, 1, 'the operator can block reporting');
  allowed = true;
  agreed = false;
  assert.equal(c.status().required, false);
  assert.equal(c.status().reporting, false);
  await c.set(true);
  const optedIn = client();
  await optedIn.init();
  await optedIn.report();
  assert.equal(posts.length, 2);
  await optedIn.set(false);
  const restarted = client();
  await restarted.init();
  await restarted.report();
  await restarted.refresh();
  assert.equal(posts.length, 2);
  assert.equal(restarted.status().feed?.latest, '1.2.3');
});
