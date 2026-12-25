// How the dashboard places the deploy graph: ages in words, rows, the fade and the lines.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { longAgo, placeRows, wires } from '../web/deploy-graph.js';

const now = Date.UTC(2026, 11, 25, 12);
const ago = (s: number) => new Date(now - s * 1000).toISOString();
const deploy = (id: string, min: number, branch = 'notes') => ({ id, tub: 'notes', branch, at: ago(min * 60), state: 'ok' as const, title: id });
const snap = (id: string, min: number) => ({ id, at: ago(min * 60), reason: 'schedule' });

describe('ages in words', () => {
  it('stay relative however long ago', () => {
    const cases: [number, string][] = [
      [-20, 'just now'], [10, 'just now'], [50, '1 min ago'], [600, '10 mins ago'], [3599, '59 mins ago'], [3600, '1 hour ago'], [86_399, '23 hours ago'],
      [86_400, '1 day ago'], [18 * 86_400, '18 days ago'], [30 * 86_400, '1 month ago'], [95 * 86_400, '3 months ago'], [364 * 86_400, '11 months ago'], [365 * 86_400, '1 year ago'], [800 * 86_400, '2 years ago'],
    ];
    for (const [s, words] of cases) assert.equal(longAgo(ago(s), now), words);
  });
});

describe('graph rows', () => {
  const six = [1, 10, 20, 30, 40, 50, 60].map((m, i) => deploy(`d${i}`, m));
  const names = (p: ReturnType<typeof placeRows>) => p.shown.map((r) => r.deploy?.id ?? r.snap!.id);

  it('fade after three builds, unless there are no more or all are shown', () => {
    assert.deepEqual(placeRows(six, []).shown.map((r) => r.fade), [1, 1, 1, 0.5, 0.24, 0.08]);
    assert.deepEqual(placeRows(six.slice(0, 3), []).shown.map((r) => r.fade), [1, 1, 1]);
    const all = placeRows(six, [], { open: true });
    assert.equal(all.shown.length, 7);
    assert.ok(all.shown.every((r) => r.fade === 1) && !all.folded);
  });

  it('put snapshots between builds, above the first and below the last', () => {
    const p = placeRows([deploy('a', 10), deploy('b', 30)], [snap('low', 90), snap('top', 2), snap('mid', 20)]);
    assert.deepEqual(names(p), ['top', 'a', 'mid', 'b', 'low']);
    assert.equal(p.height, 66 * 2 + 46 * 3);
    assert.deepEqual(names(placeRows([], [])), []);
  });

  it('put the snapshot a deploy took below that deploy', () => {
    const b = { ...deploy('b', 10), ms: 120_000 };
    const taken = [snap('before-b', 9), snap('later', 5)];
    assert.deepEqual(names(placeRows([b, deploy('a', 30)], taken, { main: 'notes' })), ['later', 'b', 'before-b', 'a']);
    const preview = { ...deploy('p', 9.5, 'dark'), ms: 120_000 };
    assert.deepEqual(names(placeRows([preview, b, deploy('a', 30)], taken, { main: 'notes' })), ['later', 'p', 'b', 'before-b', 'a']);
  });

  it('fade a snapshot with the build above it, and hide it with it', () => {
    const p = placeRows(six, [snap('s3', 35), snap('gone', 70), snap('s0', 5)]);
    assert.equal(p.shown.find((r) => r.snap?.id === 's3')!.fade, 0.5);
    assert.equal(p.shown.find((r) => r.snap?.id === 's0')!.fade, 1);
    assert.ok(!names(p).includes('gone'));
  });
});

describe('graph lines', () => {
  const x = (lane: number) => lane * 100;
  const main = { key: 'notes', main: true as const, lane: 0, color: 0, state: 'main' as const };
  const draw = (deploys: ReturnType<typeof deploy>[], extra: object) => {
    const graph = { branches: [main, { key: 'dark', name: 'dark', lane: 1, color: 1, state: 'open' as const, ...extra }], deploys, keepsData: true };
    return Object.fromEntries(wires(graph, placeRows(deploys, [], { open: true }), x, 10).map((w) => [w.key, w.d]));
  };

  it('leave above the deploy they began at and come back below the one that took them', () => {
    const d = draw([deploy('m2', 1), deploy('d1', 2, 'dark'), deploy('m1', 3)], { split: 'm1', merge: 'm2' });
    assert.equal(d.notes, 'M0 33V165');
    assert.equal(d.dark, 'M0 165V142Q0 132 10 132H90Q100 132 100 122V99M100 99V76Q100 66 90 66H10Q0 66 0 56V33');
  });

  it('run off the bottom when they began before the graph', () => {
    assert.equal(draw([deploy('d1', 2, 'dark'), deploy('m1', 3)], { split: null }).dark, 'M100 33V132');
  });

  it('are nothing for a single deploy', () => {
    assert.equal(draw([deploy('m1', 3)], {}).notes, undefined);
  });
});
