// The wording tub carries tubd's folder and nothing else of the repo (test/ui/wording/pack.ts): its stand-in must start there.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile), TUBD = path.join(import.meta.dirname, '..');

test('the packed wording tub starts, with a machine on an older Tubs in it', { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wording-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'app');
  await run(process.execPath, [path.join(TUBD, 'test/ui/wording/pack.ts'), app]);
  await symlink(path.join(TUBD, 'node_modules'), path.join(app, 'node_modules'));
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', `
    const { startMock } = await import('./test/ui/mock.ts');
    const mock = await startMock(0, { unchecked: true });
    const ask = async (mode) => (await fetch(mock.url + '/v1/ssh', { headers: { cookie: 'mock=' + mode } })).status;
    console.log(JSON.stringify([await ask(''), await ask('older')]));
    process.exit(0);`], { cwd: app });
  assert.deepEqual(JSON.parse(stdout), [200, 404]);
});
