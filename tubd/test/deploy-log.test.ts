// Each deploy's log: listed newest first, even when several start in one second.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DeployLogs } from '../src/deploy-log.ts';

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
