// Scheduled tasks: cron schedules, tub.yaml's tasks, and the runs kept.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parseMeta } from '../src/meta.ts';
import { cronMatches, nextRun, parseCron, TaskRuns } from '../src/tasks.ts';

const dirs: string[] = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
const at = (s: string) => new Date(s); // local time, as tubd's schedules are

describe('cron schedules', () => {
  it('match the minutes they name', () => {
    const c = parseCron('*/15 9-17 * * mon-fri');
    assert.ok(cronMatches(c, at('2026-12-07T09:30:00')), 'a Monday');
    assert.ok(!cronMatches(c, at('2026-12-07T09:31:00')));
    assert.ok(!cronMatches(c, at('2026-12-06T09:30:00')), 'a Sunday');
    assert.ok(!cronMatches(c, at('2026-12-07T18:00:00')));
  });

  it('read macros, lists, steps from a start, names and 7 as Sunday', () => {
    assert.ok(cronMatches(parseCron('@daily'), at('2026-12-07T00:00:00')));
    assert.ok(cronMatches(parseCron('@hourly'), at('2026-12-07T13:00:00')));
    const c = parseCron('5/20 0,12 * jan,dec 7');
    assert.deepEqual([...c.minute], [5, 25, 45]);
    assert.ok(c.dow.has(0) && !c.dow.has(7));
    assert.deepEqual([...c.month], [1, 12]);
  });

  it('either day field matches when both are given, as in cron', () => {
    const c = parseCron('0 0 1 * mon');
    assert.ok(cronMatches(c, at('2026-12-01T00:00:00')), 'the 1st, a Tuesday');
    assert.ok(cronMatches(c, at('2026-12-07T00:00:00')), 'a Monday');
    assert.ok(!cronMatches(c, at('2026-12-08T00:00:00')));
  });

  it('find the next run', () => {
    assert.equal(nextRun(parseCron('30 3 * * *'), at('2026-12-07T04:00:00'))?.getTime(), at('2026-12-08T03:30:00').getTime());
    assert.equal(nextRun(parseCron('0 0 30 2 *'), at('2026-12-07T04:00:00')), undefined, 'February has no 30th');
  });

  it('say what is wrong with a bad one', () => {
    assert.throws(() => parseCron('* * *'), /five fields/);
    assert.throws(() => parseCron('61 * * * *'), /not a minute/);
    assert.throws(() => parseCron('5-1 * * * *'), /backwards/);
    assert.throws(() => parseCron('*/0 * * * *'), /step/);
    assert.throws(() => parseCron('* * * foo *'), /not a month/);
  });
});

describe('tasks in tub.yaml', () => {
  it('are read and checked', () => {
    const m = parseMeta('name: notes\ntasks:\n  - { name: digest, service: app, command: "php artisan digest", schedule: "0 8 * * *", timeout: 120 }\n  - { name: vacuum, service: db, command: [vacuumdb, -a], schedule: "@weekly" }\n');
    assert.deepEqual(m.tasks?.map((t) => t.name), ['digest', 'vacuum']);
    assert.equal(m.tasks?.[0]!.timeout, 120);
    assert.throws(() => parseMeta('name: notes\ntasks: [{ name: x, service: app, command: ls, schedule: "nope" }]\n'), /task x: nope is not a schedule/);
    assert.throws(() => parseMeta('name: notes\ntasks: [{ name: x, service: app, schedule: "@daily" }]\n'), /needs command/);
    assert.throws(() => parseMeta('name: notes\ntasks: [{ name: x, service: a, command: ls, schedule: "@daily" }, { name: x, service: a, command: ls, schedule: "@daily" }]\n'), /two tasks named x/);
  });

  it('keep the newest 20 runs of each', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-tasks-'));
    dirs.push(d);
    const runs = new TaskRuns(d);
    for (let i = 0; i < 25; i++) await runs.add('notes', { task: 'a', at: String(i), by: 'schedule', ok: true, ms: 1, output: '' });
    await runs.add('notes', { task: 'b', at: 'x', by: 'agent', ok: false, ms: 1, output: 'boom' });
    const again = await new TaskRuns(d).list('notes');
    assert.equal(again.filter((r) => r.task === 'a').length, 20);
    assert.equal(again[0]!.task, 'b');
    assert.equal(again.find((r) => r.task === 'a')!.at, '24');
  });

  it('keeps every one of the runs that end together', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-tasks-'));
    dirs.push(d);
    const runs = new TaskRuns(d), names = Array.from({ length: 12 }, (_, i) => `t${i}`);
    await Promise.all(names.map((task) => runs.add('notes', { task, at: 'x', by: 'schedule', ok: true, ms: 1, output: '' })));
    assert.deepEqual((await new TaskRuns(d).list('notes')).map((r) => r.task).sort(), names.toSorted());
  });
});
