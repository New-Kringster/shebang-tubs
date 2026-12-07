// The machine's CPU and memory over time, for the dashboard's System graph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MachineSampler } from '../src/store.ts';

test('the sampler keeps a point per read after the first, and only the last two hours', async () => {
  const s = new MachineSampler(30_000, 60_000);
  const t0 = Date.now();
  await s.sample(t0);
  assert.equal(s.history().at.length, 0, 'the first read is only a baseline for the CPU');
  // /proc/stat moves on between reads (it counts in hundredths of a second).
  await new Promise((r) => setTimeout(r, 60));
  await s.sample(t0 + 30_000);
  await new Promise((r) => setTimeout(r, 60));
  await s.sample(t0 + 60_000);
  let h = s.history();
  assert.deepEqual(h.at, [t0 + 30_000, t0 + 60_000]);
  for (const v of [...h.cpuPercent, ...h.memoryPercent]) assert.ok(v >= 0 && v <= 100, `${v} is a share`);
  await new Promise((r) => setTimeout(r, 60));
  await s.sample(t0 + 95_000);
  h = s.history();
  assert.deepEqual(h.at, [t0 + 60_000, t0 + 95_000], 'points older than the window go');
});
