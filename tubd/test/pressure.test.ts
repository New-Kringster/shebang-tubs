import test from 'node:test';
import assert from 'node:assert/strict';
import { pressure } from '../web/pressure.js';

const empty = { cpus: 4, load: [], memory: null, disk: null };
test('host stress uses the busiest resource, including five-minute load over capacity', () => {
  const m = { cpus: 4, load: [42, 2, 0], memory: { totalBytes: 100, availableBytes: 34 }, disk: { totalBytes: 500, freeBytes: 160 } };
  assert.deepEqual(pressure(m).peak, { name: 'Memory', value: .66, word: 'Sweating', tone: 'warn' });
  assert.equal(pressure({ ...m, disk: null }).peak?.name, 'Memory');
  assert.deepEqual(pressure({ ...m, load: [0, 5, 0] }).peak, { name: 'CPU load', value: 1.25, word: 'At capacity', tone: 'bad' });
});
test('missing readings are not zero and a genuine idle machine still has a reading', () => {
  assert.equal(pressure(empty).peak, null);
  assert.equal(pressure({ ...empty, cpus: 0, load: [0, 1], disk: { totalBytes: 0, freeBytes: 0 } }).peak, null);
  assert.equal(pressure({ ...empty, load: [0, 0] }).peak?.value, 0);
});
test('CPU and memory thresholds apply before rounding', () => {
  const words = [0, 24, 25, 59, 60, 84, 85, 100].map(used =>
    pressure({ ...empty, memory: { totalBytes: 100, availableBytes: 100 - used } }).peak?.word);
  assert.deepEqual(words, ['Barely awake', 'Barely awake', 'Comfortable', 'Comfortable', 'Sweating', 'Sweating', 'Critical', 'At capacity']);
});

test('disk warns at 90% and becomes critical at 95%, without masking a more severe resource', () => {
  const disk = (used: number) => ({ totalBytes: 1000, freeBytes: 1000 - used });
  assert.deepEqual([899, 900, 949, 950, 1000].map(used => pressure({ ...empty, disk: disk(used) }).peak?.tone),
    ['ok', 'warn', 'warn', 'bad', 'bad']);
  assert.equal(pressure({ ...empty, load: [0, 3.4], disk: disk(940) }).peak?.name, 'CPU load');
  assert.equal(pressure({ ...empty, load: [0, 2.4], disk: disk(950) }).peak?.name, 'Disk');
});
