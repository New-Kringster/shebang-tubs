import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { chmod, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openList } from '../tubd/src/parts/list.ts';
import { signed } from '../tubd/test/parts-kit.ts';
import { joinUpdate } from './join-update.mjs';
import { makeKey } from './make-key.mjs';
import { signUpdate } from './sign-update.mjs';
import { KEYS, SECRETS, listen, quiet, scratch, writeRun, writeUpdate } from './update-kit.mjs';
import { sh } from './updates.mjs';

const command = (name) => fileURLToPath(new URL(name, import.meta.url));

/** A folder for updates and the test's stable key in a file. */
async function setup(t) {
  const tmp = await scratch(t), key = path.join(tmp, 'key'), at = (name) => path.join(tmp, name);
  await writeFile(key, SECRETS.stable.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const refused = async (dir, message, { file = key, ...deps } = {}) => {
    await assert.rejects(signUpdate(dir, file, { keys: KEYS, say: quiet, ...deps }), message);
    assert.ok(!(await readdir(dir)).some((name) => name.startsWith('tubs.signed')), 'something was signed');
  };
  return { tmp, key, at, refused };
}

test('a new key: the private half in a file of your own, and only the public half printed', async (t) => {
  const tmp = await scratch(t), file = path.join(tmp, 'key');
  const printed = await sh(process.execPath, [command('make-key.mjs'), 'stable', file]);
  assert.match(printed, /^-----BEGIN PUBLIC KEY-----\n[\w+/=]+\n-----END PUBLIC KEY-----\n$/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const made = await readFile(file, 'utf8');
  await assert.rejects(makeKey('stable', file), /EEXIST/);
  assert.equal(await readFile(file, 'utf8'), made);
  await assert.rejects(makeKey('beta', path.join(tmp, 'other')), /stable or nightly/);
  await writeRun(path.join(tmp, 'a'));
  await signUpdate(path.join(tmp, 'a'), file, { keys: { stable: printed, nightly: '' }, say: quiet });
  assert.equal(openList(await readFile(path.join(tmp, 'a/tubs.signed.json'), 'utf8'), 'stable', { stable: printed, nightly: '' }).version, '0.70.0');
});

test('a signed update is what an instance opens, and its key is nowhere in it', async (t) => {
  const { key, at } = await setup(t), heard = listen();
  const list = await writeRun(at('a'));
  await signUpdate(at('a'), key, { keys: KEYS, say: heard.say });
  assert.deepEqual(openList(await readFile(at('a/tubs.signed.json'), 'utf8'), 'stable', KEYS), list);
  const secret = (await readFile(key, 'utf8')).split('\n')[1];
  for (const text of [heard.text(), await readFile(at('a/tubs.signed.json'), 'utf8')]) assert.ok(!text.includes(secret));
});

test('only a key that is yours alone, and the one instances have, signs', async (t) => {
  const { tmp, key, at, refused } = await setup(t);
  await writeRun(at('a'));
  for (const mode of [0o640, 0o604, 0o620]) {
    await chmod(key, mode);
    await refused(at('a'), /others can read/);
  }
  await chmod(key, 0o600);
  const file = async (name, text) => { await writeFile(at(name), text, { mode: 0o600 }); return { file: at(name) }; };
  await refused(at('a'), /not the stable key/, await file('nightly', SECRETS.nightly.export({ type: 'pkcs8', format: 'pem' })));
  await refused(at('a'), /Ed25519/, await file('ec', generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' })));
  await refused(at('a'), /no private key/, await file('public', KEYS.stable));
  // The key itself in place of its file: it must not come back in the message.
  const pem = await readFile(key, 'utf8');
  const err = await sh(process.execPath, [command('sign-update.mjs'), at('a'), pem]).catch((e) => e);
  assert.match(err.message, /can't be opened \(ENOENT\)/);
  assert.ok(!err.message.slice(err.message.indexOf('failed:')).includes(pem.split('\n')[1]));
  await signUpdate(path.join(tmp, 'a'), key, { keys: KEYS, say: quiet });
});

test('every new file is hashed again, and a list that is not whole is not signed', async (t) => {
  const { at, refused } = await setup(t);
  await writeRun(at('a'));
  const file = at('a/head-arm64.tar.gz'), good = await readFile(file), bad = Buffer.from(good);
  bad[good.length >> 1] ^= 1;
  await writeFile(file, bad);
  await refused(at('a'), /head-arm64\.tar\.gz is not the file/);
  await rm(file);
  await refused(at('a'), /head-arm64/);
  await writeRun(at('b'), { arches: ['amd64'] });
  await refused(at('b'), /core 0\.70\.0 lacks core-arm64\.tar\.gz/);
  let n = 0;
  for (const [change, message] of [
    [(l) => { l.parts.sites.artifacts.pop(); }, /sites 0\.70\.0 lacks sites-arm64/],
    [(l) => { l.parts.gateway.artifacts = l.parts.gateway.artifacts.filter((a) => a.kind === 'image'); }, /gateway 0\.70\.0 lacks gateway-clients/],
    [(l) => { l.parts.relay.artifacts = []; }, /relay 0\.70\.0 lacks core-amd64/],
    [(l) => { l.parts.head.artifacts[0].id = 'sha256:' + '0'.repeat(64); }, /head-amd64\.tar\.gz holds another image/],
    [(l) => { l.parts.dashboard.needs = { core: '0.71.0' }; }, /dashboard needs core 0\.71\.0/],
    [(l) => { l.parts.dashboard.artifacts[0].url = l.parts.dashboard.artifacts[0].url.replace('v0.70.0', 'v0.69.0'); }, /dashboard 0\.70\.0 lacks/],
    [(l) => { l.expires = '2020-01-01T00:00:00.000Z'; }, /expired/],
  ]) {
    await writeRun(at('c' + ++n), { change });
    await refused(at('c' + n), message);
  }
});

test('a kept part is signed only as an earlier signed list has it', async (t) => {
  const { key, at, refused } = await setup(t);
  const previous = await writeUpdate(at('old'));
  const next = { version: '0.71.0', parts: ['dashboard'], previous };
  await writeRun(at('a'), next);
  await signUpdate(at('a'), key, { keys: KEYS, say: quiet });
  await writeRun(at('b'), { ...next, change: (l) => ({ ...l, parts: { ...l.parts, core: { ...l.parts.core, hash: 'f'.repeat(64) } } }) });
  await refused(at('b'), /core is not as 0\.70\.0 published it/);
  await writeRun(at('c'), next);
  await writeFile(at('c/previous.signed.json'), signed(previous, SECRETS.nightly));
  await refused(at('c'), /signature/);
  await rm(at('c/previous.signed.json'));
  await refused(at('c'), /previous\.signed\.json/);
});

test('two runs become one update', async (t) => {
  const { key, at } = await setup(t);
  const runs = [await writeRun(at('amd'), { arches: ['amd64'] }), await writeRun(at('arm'), { arches: ['arm64'], change: (l) => ({ ...l, expires: '2026-01-01T00:00:00.000Z' }) })];
  const list = await joinUpdate(at('all'), [at('amd'), at('arm')], { say: quiet });
  assert.equal(list.expires, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(list.parts.core.artifacts, runs.flatMap((l) => l.parts.core.artifacts));
  assert.deepEqual(list.parts.relay.artifacts, list.parts.core.artifacts);
  assert.deepEqual(list.parts.dashboard, runs[0].parts.dashboard);
  assert.equal((await readdir(at('all'))).length, 11);
  await writeRun(at('arm2'), { arches: ['arm64'] });
  await joinUpdate(at('all2'), [at('amd'), at('arm2')], { say: quiet });
  await signUpdate(at('all2'), key, { keys: KEYS, say: quiet });
});

test('runs of different updates are not joined', async (t) => {
  const { at } = await setup(t);
  await writeRun(at('amd'), { arches: ['amd64'] });
  let n = 0;
  const refused = async (options, message) => {
    const dir = at('arm' + ++n);
    await writeRun(dir, { arches: ['arm64'], ...options });
    await assert.rejects(joinUpdate(at('out'), [at('amd'), dir], { say: quiet }), message);
    assert.deepEqual(await readdir(at('out')).catch(() => []), []);
  };
  await refused({ version: '0.70.1' }, /differ in version/);
  await refused({ change: (l) => ({ ...l, revision: 'b'.repeat(40) }) }, /differ in revision/);
  await refused({ change: (l) => { l.parts.head.hash = 'f'.repeat(64); } }, /differ in the hash of head/);
  await refused({ change: (l) => { l.parts.head.needs = { core: '0.69.0' }; } }, /differ in head/);
  await refused({ arches: ['amd64'] }, /both runs are for amd64/);
  const previous = await writeUpdate(at('old'), { version: '0.69.0' });
  await refused({ parts: ['core', 'sites'], previous }, /which parts they built/);
  await writeRun(at('arm'), { arches: ['arm64'] });
  await writeFile(at('arm/sites-arm64.tar.gz'), 'x');
  await assert.rejects(joinUpdate(at('out'), [at('amd'), at('arm')], { say: quiet }), /sites-arm64\.tar\.gz is not the file/);
  assert.deepEqual(await readdir(at('out')), []);
  await assert.rejects(joinUpdate(at('old'), [at('amd'), at('arm')], { say: quiet }), /not empty/);
});
