import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { backup, recover } from '../src/recovery.js';

test('portable cluster backup authenticates manifest and payload before a restore writes anything', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dr-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'set');
  const pass = 'temporary test passphrase';
  const info = { hosts: [{ id: 'worker', tubs: ['app'] }], pools: [], collections: [{ name: 'files', keys: ['asset'] }] };
  const writes = [];
  const request = async (method, route, opts) => {
    if (method === 'PUT') {
      writes.push([route, await opts.body.text()]);
      return Response.json({ ok: true });
    }
    if (route === 'backup') return Response.json(info);
    if (route === 'objects/files/asset') return new Response('object contents');
    return new Response('secret archive contents', { headers: { 'content-type': 'application/zip' } });
  };
  await backup(dir, pass, request);
  await assert.rejects(backup(dir, pass, request), /EEXIST/);
  const file = path.join(dir, '0.enc');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await readFile(file)).includes('secret archive'), false);
  assert.equal((await recover(dir, pass)).items.length, 2);
  const item = { index: 0, target: 'replacement', confirm: 'app' };
  await assert.rejects(recover(dir, 'incorrect passphrase', request, item));
  await assert.rejects(recover(dir, pass, request, { ...item, confirm: 'wrong' }));
  assert.deepEqual(writes, []);
  await recover(dir, pass, request, item);
  await recover(dir, pass, request, { index: 1, target: 'local', confirm: 'files' });
  assert.deepEqual(writes, [['recover/replacement/app', 'secret archive contents'], ['objects/files/asset', 'object contents']]);
  const bytes = await readFile(file);
  bytes[0] ^= 1;
  await writeFile(file, bytes);
  await assert.rejects(recover(dir, pass, request, item));
  assert.equal(writes.length, 2);
  const failed = path.join(root, 'broken');
  await assert.rejects(backup(failed, pass, async (method, route) => {
    if (route === 'backup') return Response.json(info);
    throw Error('offline');
  }), /offline/);
  await assert.rejects(stat(failed), /ENOENT/);
});
