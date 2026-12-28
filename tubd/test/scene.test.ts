import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coresBusy, cpuLines } from '../src/store.ts';
import { dayGrid } from '../web/dots.js';
import { calendar, layout, scaleTop, weekLevels } from '../web/week.js';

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

describe('The calendar of changes', () => {
  const wednesday = new Date(2026, 11, 30, 9);
  it('starts on a Sunday and ends today', () => {
    const { cells } = calendar({}, 26, wednesday);
    assert.equal(cells.length, 25 * 7 + 4);
    assert.equal(cells[0]!.date.getDay(), 0);
    assert.equal(cells.at(-1)!.date.toDateString(), wednesday.toDateString());
    assert.ok(cells.every((c) => c.step === 0));
  });
  it('counts only the days it shows', () => {
    const { cells, total } = calendar({ '2026-12-30': 2, '2026-12-20': 3, '2026-12-19': 50 }, 2, wednesday);
    assert.equal(total, 5);
    assert.equal(cells.at(-1)!.n, 2);
    assert.equal(cells[0]!.n, 3);
  });
  it('is not turned pale by one wild day, and a single change stays faint', () => {
    const days = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, '0')}`, 8]));
    const { cells } = calendar({ ...days, '2026-12-21': 900 }, 8, wednesday);
    assert.equal(cells.find((c) => c.n === 8)!.step, 4);
    assert.equal(calendar({ '2026-12-30': 1 }, 4, wednesday).cells.at(-1)!.step, 1);
  });
  it('fits its place at any size of dot', () => {
    for (const dot of [1.6, 1.8, 2, 2.4]) for (const w of [100, 149, 175, 232]) {
      const wide = Math.round(w / dot), tall = Math.round(54 / dot), { pitch, weeks } = dayGrid(wide, tall);
      assert.ok(weeks * pitch - 1 <= wide && 7 * pitch - 1 <= tall && weeks >= 12, `${dot} ${w}`);
    }
  });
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
