// The deploy graph: where branches leave and join, their lanes and colours,
// and which deploys can be gone back to or published.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeployRecord, EndedBranch } from '../src/deploy-log.ts';
import { buildGraph, COLORS, pickColor, titleOf, type OpenBranch } from '../src/deploy-graph.ts';

const t = (min: number) => new Date(Date.UTC(2026, 11, 20, 0, min)).toISOString();
const sha = (c: string) => c.repeat(40);
/** A deploy that began `min` minutes in and took one. */
const rec = (id: string, min: number, more: Partial<DeployRecord> = {}): DeployRecord => ({ id, tub: 'notes', message: id, startedAt: t(min), finishedAt: t(min + 1), ok: true, version: `v-${id}`, ...more });
const git = (branch: string, c: string, min: number) => ({ git: { branch, sha: sha(c), at: t(min), subject: `${branch} ${c}` } });
const open = (branch: string, records: DeployRecord[], more: Partial<OpenBranch> = {}): OpenBranch => ({ tub: `notes-${branch}`, branch, records, ...more });
const ended = (branch: string, how: EndedBranch['how'], min: number, records: DeployRecord[], more: Partial<EndedBranch> = {}) => ({ tub: `notes-${branch}`, branch, how, at: t(min), records, ...more });
const graph = (main: DeployRecord[], o: OpenBranch[] = [], e: ReturnType<typeof ended>[] = []) => buildGraph({ name: 'notes', followed: 'main', version: main.find((r) => r.ok)?.version ?? 'v', main, open: o, ended: e });
const line = (g: ReturnType<typeof graph>, name: string) => g.branches.find((b) => b.name === name)!;
const cans = (g: ReturnType<typeof graph>) => Object.fromEntries(g.deploys.map((d) => [d.id, d.can]));

describe('deploy graph titles', () => {
  it('say what the code was, however it got there', () => {
    assert.equal(titleOf('Deployed o/r@abc1234: Add search'), 'Add search');
    assert.equal(titleOf('Preview of #12: Dark mode (abc1234)'), 'Dark mode');
    assert.equal(titleOf('Reverted to 1234567 (Deployed o/r@abc1234: Add search)'), 'Add search');
    assert.equal(titleOf('Redeployed 1234567 (Deployed an upload) without the build cache'), 'Deployed an upload');
    assert.equal(titleOf('Deployed the Browserless template'), 'Deployed the Browserless template');
  });
});

describe('deploy graph lines', () => {
  it('split at the deploy of the commit they began from', () => {
    const main = [rec('m3', 30, git('main', 'c', 29)), rec('m2', 20, git('main', 'b', 19)), rec('m1', 10, git('main', 'a', 9))];
    const g = graph(main, [open('dark', [rec('d1', 40, { base: { sha: sha('b'), at: t(19) } })])]);
    assert.equal(line(g, 'dark').split, 'm2');
  });

  it('or at the newest one no later than that commit, then at the bottom', () => {
    const main = [rec('m2', 20, git('main', 'b', 19)), rec('m1', 10, git('main', 'a', 9))];
    assert.equal(line(graph(main, [open('dark', [rec('d1', 40, { base: { sha: sha('f'), at: t(15) } })])]), 'dark').split, 'm1');
    assert.equal(line(graph(main, [open('dark', [rec('d1', 40, { base: { sha: sha('f'), at: t(1) } })])]), 'dark').split, null);
  });

  it('never split above their own first deploy, at a failure or at a revert', () => {
    const base = { base: { sha: sha('b'), at: t(19) } };
    const late = [rec('m2', 50, git('main', 'b', 19)), rec('m1', 10, git('main', 'a', 9))];
    assert.equal(line(graph(late, [open('dark', [rec('d1', 40, base)])]), 'dark').split, 'm1');
    const back = [rec('m4', 30, { ...git('main', 'b', 19), message: 'Reverted to 1234567 (x)' }), rec('m3', 25, { ok: false, error: 'no', ...git('main', 'b', 19) }), rec('m2', 20, git('main', 'b', 19))];
    assert.equal(line(graph(back, [open('dark', [rec('d1', 40, base)])]), 'dark').split, 'm2');
  });

  it('merge at the first deploy after it, and stay open-ended until then', () => {
    const e = ended('login', 'merged', 30, [rec('l1', 20)]);
    const m1 = rec('m1', 10);
    assert.equal(line(graph([m1], [], [e]), 'login').merge, undefined);
    assert.equal(line(graph([m1], [], [e]), 'login').state, 'merged');
    const g = graph([rec('m3', 40), rec('m2', 31), m1], [], [e]);
    assert.equal(line(g, 'login').merge, 'm2');
    assert.equal(line(graph([rec('m2', 31, { ok: false }), rec('m3', 40), m1], [], [e]), 'login').merge, 'm3');
    assert.equal(line(graph([rec('m2', 25), m1], [], [{ ...e, into: 'm2' }]), 'login').merge, 'm2', 'the deploy that held it already');
    assert.equal(line(graph([rec('m2', 31), m1], [], [{ ...e, how: 'closed' }]), 'login').merge, undefined);
  });

  it('share a lane only when their rows do not overlap', () => {
    const main = [rec('m4', 40), rec('m3', 30), rec('m2', 20), rec('m1', 10)];
    const early = ended('a', 'merged', 18, [rec('a1', 15)]);
    const late = open('b', [rec('b1', 35)]);
    const across = open('c', [rec('c2', 45), rec('c1', 12)]);
    const g = graph(main, [late, across], [early]);
    assert.equal(line(g, 'c').lane, 1);
    assert.equal(line(g, 'a').lane, 2);
    assert.equal(line(g, 'b').lane, 2);
  });

  it('that ended never go past the sixth lane', () => {
    const many = Array.from({ length: 9 }, (_, i) => ended(`b${i}`, 'closed', 60 + i, [rec(`x${i}`, 20 + i), rec(`y${i}`, 40 + i)]));
    assert.equal(Math.max(...graph([rec('m1', 10)], [], many).branches.map((b) => b.lane)), 5);
  });

  it('go on along the same line when a stopped preview starts again', () => {
    const g = graph([rec('m1', 10)], [open('dark', [rec('d2', 40)])], [ended('dark', 'stopped', 30, [rec('d1', 20)]), ended('old', 'stopped', 9, [rec('o1', 8)])]);
    assert.deepEqual(g.deploys.filter((d) => d.branch === 'notes-dark').map((d) => [d.id, d.tub]), [['d2', 'notes-dark'], ['d1', 'notes']]);
    assert.equal(line(g, 'old').state, 'stopped');
  });

  it('have a colour each while one is free, and keep it', () => {
    const used = new Set<number>();
    const got = Array.from({ length: COLORS - 1 }, (_, i) => pickColor(`branch-${i}`, used));
    assert.equal(new Set(got).size, COLORS - 1);
    assert.ok(!got.includes(0), 'the followed branch has its own');
    assert.equal(pickColor('dark', new Set()), pickColor('dark', new Set()));
    assert.ok(pickColor('one-more', used) > 0);
  });

  it('are one, without a name, for a tub that follows nothing', () => {
    const g = buildGraph({ name: 'web', main: [rec('m1', 10)], open: [], ended: [] });
    assert.deepEqual(g.branches, [{ key: 'web', main: true, lane: 0, color: 0, state: 'main' }]);
    assert.equal(g.deploys[0]!.live, true);
    assert.deepEqual(buildGraph({ name: 'web', main: [], open: [], ended: [] }).deploys, []);
  });
});

describe('deploy graph actions', () => {
  it('go back to any earlier build that worked', () => {
    const g = graph([rec('m4', 40, { finishedAt: undefined, ok: undefined }), rec('m3', 30), rec('m2', 20, { ok: false }), rec('m1', 10)]);
    assert.deepEqual(cans(g), { m4: undefined, m3: undefined, m2: undefined, m1: 'revert' });
    assert.equal(g.live!.id, 'm3');
    assert.equal(g.deploys[0]!.state, 'running');
  });

  it('after a revert, builds left behind can be published', () => {
    const g = graph([rec('r', 40, { message: 'Reverted to 1234567 (b)', code: { version: 'v-b', at: t(20), title: 'b' } }), rec('c', 30), rec('b', 20), rec('a', 10)]);
    assert.deepEqual(cans(g), { r: undefined, c: 'publish', b: undefined, a: 'revert' });
    assert.equal(g.deploys[0]!.did, 'reverted');
  });

  it('the same from records that only say so in their message', () => {
    const v = (c: string) => ({ version: sha(c) });
    const g = graph([rec('r', 40, { message: `Reverted to ${'b'.repeat(7)} (Deployed o/r@abc1234: Add search)`, ...v('d') }), rec('c', 30, v('c')), rec('b', 20, v('b')), rec('a', 10, v('a'))]);
    assert.deepEqual(cans(g), { r: undefined, c: 'publish', b: undefined, a: 'revert' });
    assert.equal(g.deploys[0]!.title, 'Add search');
  });

  it('publish a branch\'s newest build that worked, when it is newer than what is live', () => {
    const main = [rec('m1', 30)];
    assert.deepEqual(cans(graph(main, [open('dark', [rec('d3', 50, { ok: false }), rec('d2', 40), rec('d1', 35)])])), { d3: undefined, d2: 'publish', d1: undefined, m1: undefined });
    assert.equal(cans(graph(main, [open('dark', [rec('d1', 20)])])).d1, undefined, 'older than what is live');
    assert.equal(cans(graph(main, [open('dark', [rec('d1', 40)], { fork: true, pr: 4 })])).d1, undefined, 'a stranger\'s code');
    assert.equal(cans(graph(main, [], [ended('dark', 'stopped', 50, [rec('d1', 40)])])).d1, undefined, 'its preview is gone');
  });

  it('after publishing a branch, only a newer build of it can be', () => {
    const p = rec('p', 50, { message: 'Published dark', from: { branch: 'dark', sha: sha('d') }, code: { at: t(40), title: 'Dark' } });
    const d1 = rec('d1', 40, git('dark', 'd', 39));
    const g = graph([p, rec('m1', 30)], [open('dark', [rec('d2', 60, git('dark', 'e', 59)), d1])]);
    assert.deepEqual(cans(g), { d2: 'publish', p: undefined, d1: undefined, m1: 'revert' });
    assert.equal(cans(graph([p, rec('m1', 30)], [open('dark', [d1])])).d1, undefined);
  });

  it('offers nothing while nothing runs yet, and any branch over what no deploy here put there', () => {
    const input = { name: 'notes', followed: 'main', main: [rec('m1', 10, { ok: false, error: 'no' })], open: [open('dark', [rec('d1', 20)])], ended: [] };
    const g = buildGraph(input);
    assert.deepEqual(cans(g), { d1: undefined, m1: undefined });
    assert.equal(g.live, undefined);
    assert.deepEqual(cans(buildGraph({ ...input, version: 'v-older' })), { d1: 'publish', m1: undefined });
  });

  it('puts the live deploy back once a saved file or a failed start replaced its code', () => {
    const input = { name: 'notes', main: [rec('m2', 20, { ok: false, error: 'unhealthy' }), rec('m1', 10)], open: [], ended: [] };
    assert.deepEqual(cans(buildGraph({ ...input, version: 'v-m2' })), { m2: undefined, m1: 'revert' });
    assert.deepEqual(cans(buildGraph({ ...input, version: 'v-m1' })), { m2: undefined, m1: undefined });
  });

  it('the same version deployed again leaves newer builds as they were', () => {
    const g = graph([rec('m2', 50, { version: 'v-m1' }), rec('m1', 10)], [open('dark', [rec('d1', 40)])]);
    assert.deepEqual(cans(g), { m2: undefined, d1: 'publish', m1: undefined });
  });

  it('publishes nothing once the tub follows no repository', () => {
    assert.equal(cans(buildGraph({ name: 'notes', version: 'v-m1', main: [rec('m1', 10)], open: [open('dark', [rec('d1', 40)])], ended: [] })).d1, undefined);
  });
});
