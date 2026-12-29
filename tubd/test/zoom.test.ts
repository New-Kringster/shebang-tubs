import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blend, ease, lineOf, read, within, zoom } from '../web/zoom.js';

const MIN = 60_000, HOUR = 60 * MIN;
const now = 1_800_000_000_000;
const every = (step: number, n: number, value: (t: number) => number) => {
  const at = Array.from({ length: n }, (_, i) => now - (n - 1 - i) * step);
  return lineOf(at, at.map(value), step * 3);
};

test('a reading between two is on the line, and a gap has none', () => {
  const line = lineOf([0, 10, 100, 110], [0, 10, 50, 60], 30);
  assert.deepEqual(line.cut, [true, false, true, false]);
  assert.equal(read(line, 5), 5);
  assert.equal(read(line, 100), 50);
  assert.equal(read(line, 50), null);
  assert.equal(read(line, -1), undefined);
  assert.equal(read(line, 111), undefined);
});

test('a span cuts a line exactly at its edges and never across a gap', () => {
  const line = lineOf([0, 10, 100, 110], [0, 10, 50, 60], 30);
  assert.deepEqual(within(line, { from: 5, to: 105 }), { at: [5, 10, 100, 105], vals: [5, 10, 50, 55], cut: [true, false, true, false] });
  assert.deepEqual(within(line, { from: 20, to: 105 }), { at: [100, 105], vals: [50, 55], cut: [true, false] });
  assert.deepEqual(within(line, { from: 0, to: 110 }), line);
  // Also when the first reading after it is the last one shown.
  assert.deepEqual(within(line, { from: 0, to: 100 }), { at: [0, 10, 100], vals: [0, 10, 50], cut: [true, false, true] });
});

test('zooming starts and ends exactly on the two ranges, and scales evenly between', () => {
  const hour = { from: now - HOUR, to: now }, week = { from: now - 169 * HOUR, to: now - HOUR };
  for (const [a, b] of [[hour, week], [week, hour]] as const) {
    const at = zoom(a, b);
    assert.deepEqual(at(0), a);
    assert.deepEqual(at(1), b);
    let last = a.to - a.from;
    const ratios = [];
    for (let i = 1; i <= 10; i++) {
      const s = at(i / 10), span = s.to - s.from;
      ratios.push(span / last);
      last = span;
    }
    for (const r of ratios) assert.ok(Math.abs(r - ratios[0]!) < 1e-6, 'each step scales by the same amount');
  }
  const same = zoom(hour, { from: hour.from + MIN, to: hour.to + MIN })(0.5);
  assert.deepEqual(same, { from: hour.from + MIN / 2, to: hour.to + MIN / 2 });
});

test('one line becomes the other, with the longer one around the shorter all the way', () => {
  const hour = every(30_000, 121, () => 10), week = every(HOUR, 168, () => 30);
  const out = blend(hour, week);
  assert.equal(read(out(0), now - 30 * MIN), 10);
  assert.equal(read(out(0.5), now - 30 * MIN), 20);
  assert.equal(read(out(1), now - 30 * MIN), 30);
  for (const p of [0, 0.5, 1]) assert.equal(read(out(p), now - 50 * HOUR), 30);
  // What is on screen at each end is the range itself.
  assert.deepEqual(within(out(0), { from: hour.at[0]!, to: now }).vals.filter((v) => v !== 10), []);
});

test('a gap stays a gap on the way', () => {
  const a = lineOf([0, 10, 100, 110], [1, 1, 1, 1], 30), b = lineOf([0, 55, 110], [5, 5, 5], 200);
  assert.equal(read(blend(a, b)(0.2), 50), null);
  assert.equal(read(blend(a, b)(0.9), 55), 5);
  assert.equal(read(blend(a, a)(0.9), 50), null);
});

test('where one range ends before the other begins, the line carries on', () => {
  const week = lineOf([0, 60, 120], [1, 1, 1], 200), recent = lineOf([150, 160, 170], [3, 3, 3], 30);
  assert.deepEqual(blend(week, recent)(0.5).cut, [true, false, false, false, false, false]);
});

test('easing runs from 0 to 1 and never turns back', () => {
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  for (let i = 1; i <= 50; i++) assert.ok(ease(i / 50) >= ease((i - 1) / 50));
});
