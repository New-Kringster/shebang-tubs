// Each deploy's log: listed newest first, even when several start in one second.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DeployLogs, type DeployFacts } from '../src/deploy-log.ts';

const dirs: string[] = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

describe('deploy logs', () => {
  it('list deploys in the order they started, even within one second', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-deploylog-'));
    dirs.push(d);
    const logs = new DeployLogs(d);
    const a = await logs.start('notes', 'first');
    await a.finish({ ok: true });
    const b = await logs.start('notes', 'second');
    await b.finish({ ok: false, error: 'the build failed' });
    const c = await logs.start('notes', 'third');
    await c.finish({ ok: true });
    const list = await logs.list('notes');
    assert.deepEqual(list.map((x) => x.message), ['third', 'second', 'first']);
    assert.equal((await logs.get('notes', 'latest')).message, 'third');
  });

  it('close what was running when tubd stopped, and keep the last one that worked', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-deploylog-'));
    dirs.push(d);
    const logs = new DeployLogs(d);
    const good = await logs.start('notes', 'works');
    await good.finish({ ok: true, version: 'v1' });
    for (let i = 0; i < 24; i++) await (await logs.start('notes', `fails ${i}`)).finish({ ok: false, error: 'no' });
    const list = await logs.list('notes');
    assert.equal(list.length, 21);
    assert.equal(list.at(-1)!.version, 'v1');
    const cut = await logs.start('notes', 'cut short');
    await new DeployLogs(d).init();
    const r = await logs.get('notes', cut.id);
    assert.equal(r.ok, false);
    assert.ok(r.finishedAt);
    assert.match(r.log, /restarted/);
  });

  it('keep ids written before milliseconds were in them in order', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-deploylog-'));
    dirs.push(d);
    const old = '20200101T000000-abcd';
    const logs = new DeployLogs(d);
    const n = await logs.start('notes', 'new');
    await n.finish({ ok: true });
    await writeFile(path.join(d, 'deploys', 'notes', `${old}.json`), JSON.stringify({ id: old, tub: 'notes', message: 'old', startedAt: '2020-01-01T00:00:00Z' }) + '\n');
    assert.deepEqual((await logs.list('notes')).map((x) => x.message), ['new', 'old']);
    assert.equal((await logs.get('notes', old)).message, 'old');
  });
});

describe('a branch that is gone', () => {
  const fresh = async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-deploylog-'));
    dirs.push(d);
    return new DeployLogs(d);
  };
  const deployed = async (logs: DeployLogs, tub: string, message: string, facts?: DeployFacts) => {
    const w = await logs.start(tub, message, 'github', facts);
    w.step(`the log of ${message}`);
    return w.finish({ ok: true });
  };

  it('a deploy keeps the commit it ran and where its branch began', async () => {
    const logs = await fresh();
    const git = { branch: 'dark', sha: 'a'.repeat(40), at: '2026-12-20T10:00:00Z', subject: 'Dark mode' };
    const base = { sha: 'b'.repeat(40), at: '2026-12-19T10:00:00Z' };
    await deployed(logs, 'notes-dark', 'Preview', { git, base });
    const [rec] = await logs.list('notes-dark');
    assert.deepEqual(rec!.git, git);
    assert.deepEqual(rec!.base, base);
  });

  it('keeps its deploys and logs under the tub it previewed', async () => {
    const logs = await fresh();
    await deployed(logs, 'notes', 'main');
    const rec = await deployed(logs, 'notes-dark', 'dark');
    await logs.archive('notes', { tub: 'notes-dark', branch: 'dark', how: 'merged', at: '2026-12-20T10:00:00Z' });
    assert.deepEqual(await logs.list('notes-dark'), []);
    assert.deepEqual((await logs.list('notes')).map((x) => x.message), ['main']);
    const [e] = await logs.ended('notes');
    assert.equal(e!.how, 'merged');
    assert.deepEqual(e!.records.map((x) => x.id), [rec.id]);
    assert.match((await logs.get('notes', rec.id)).log, /the log of dark/);
    await logs.remove('notes');
    assert.deepEqual(await logs.ended('notes'), []);
  });

  it('keeps the last ten, and nothing for one that never deployed', async () => {
    const logs = await fresh();
    await logs.archive('notes', { tub: 'notes-none', branch: 'none', how: 'closed', at: '2026-12-01T00:00:00Z' });
    assert.deepEqual(await logs.ended('notes'), []);
    for (let i = 0; i < 11; i++) {
      await deployed(logs, `notes-b${i}`, `b${i}`);
      await logs.archive('notes', { tub: `notes-b${i}`, branch: `b${i}`, how: 'closed', at: new Date(Date.UTC(2026, 11, 1, i)).toISOString() });
    }
    assert.deepEqual((await logs.ended('notes')).map((x) => x.branch), ['b10', 'b9', 'b8', 'b7', 'b6', 'b5', 'b4', 'b3', 'b2', 'b1']);
  });
});
