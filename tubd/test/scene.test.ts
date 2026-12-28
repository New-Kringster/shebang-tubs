import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coresBusy, cpuLines } from '../src/store.ts';
import { layout, scaleTop, weekLevels } from '../web/week.js';

const HOUR = 3600_000, now = 1_800_000_000_000;

describe('How busy each core is', () => {
  const before = 'cpu  30 0 10 60 0 0 0 0 0 0\ncpu0 10 0 5 35 0\ncpu1 20 0 5 25 0\nintr 5';
  const after = 'cpu  90 0 10 100 0 0 0 0 0 0\ncpu0 60 0 5 35 0\ncpu1 20 0 5 25 0\ncpu2 1 0 0 9 0\nintr 9';
  it('reads the total and one line for each core', () => {
    const { all, cores } = cpuLines(before);
    assert.deepEqual(all, { idle: 60, total: 100 });
    assert.deepEqual([...cores.keys()], ['cpu0', 'cpu1']);
  });
  it('compares only cores seen in both readings, and a sleeping one is idle', () => {
    assert.deepEqual(coresBusy(cpuLines(before).cores, cpuLines(after).cores), [100, 0]);
  });
  it('has nothing to say without /proc/stat', () => assert.equal(coresBusy(cpuLines('').cores, cpuLines('').cores), undefined));
});

describe('The week at sea', () => {
  it('keeps a quiet machine calm and never cuts a peak', () => {
    assert.equal(scaleTop([2, 6], 0.03), 30);
    assert.equal(scaleTop([2, 51], 0.03), 75);
    assert.equal(scaleTop([2], 0.98), 100);
    assert.equal(scaleTop([], null), 30);
  });
  it('marks the hours nothing was read, before the first sample and in a gap', () => {
    const at = Array.from({ length: 48 }, (_, i) => now - (i < 24 ? 96 - i : 48 - i) * HOUR);
    const { level, read } = weekLevels({ at, cpu: at.map(() => 25), step: HOUR }, 168, now, 50);
    assert.equal(read[10], 0);
    assert.equal(read[80], 1);
    assert.equal(read[110], 0);
    assert.equal(read[150], 1);
    assert.ok(Math.abs(level[80]! - 0.5) < 0.01);
  });
  it('is all unread without samples', () => {
    const { read } = weekLevels({ at: [], cpu: [], step: HOUR }, 20, now, 30);
    assert.ok(read.every((v) => v === 0));
  });
  it('keeps Tubbie inside the card and ends the week at its edge at every width', () => {
    for (const width of [280, 330, 559, 560, 859, 860, 1100, 1200]) {
      const at = layout(width);
      assert.ok(at.left > 0 && at.left + at.size <= width && at.now === width, String(width));
    }
  });
});
