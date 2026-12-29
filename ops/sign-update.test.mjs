import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { chmod, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openList } from '../tubd/src/parts/list.ts';
import { sha, signed } from '../tubd/test/parts-kit.ts';
import { joinUpdate } from './join-update.mjs';
import { makeKey } from './make-key.mjs';
import { readOldKeys } from './old-keys.mjs';
import { signUpdate } from './sign-update.mjs';
import { KEYS, SECRETS, listen, quiet, scratch, writeRun, writeUpdate } from './update-kit.mjs';
import { checkList, sh, urlOf } from './updates.mjs';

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
  await assert.rejects(signUpdate(at('a'), 'c2VjcmV0/c2VjcmV0', { keys: KEYS, say: quiet }), (err) => /can't be opened \(ENOENT\)/.test(err.message) && !err.message.includes('c2Vj'));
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

test('no command repeats a key it was given by mistake', async (t) => {
  const { tmp, key, at } = await setup(t), pem = await readFile(key, 'utf8'), body = pem.split('\n')[1];
  await writeRun(at('a'));
  const before = (await readdir(tmp)).sort();
  const cases = [
    ['sign-update.mjs', (k) => [k, at('a')]], ['sign-update.mjs', (k) => [at('a'), k]],
    ['make-key.mjs', (k) => [k, 'x']], ['make-key.mjs', (k) => ['stable', k]],
    ['join-update.mjs', (k) => [k, 'x', 'y']], ['join-update.mjs', (k) => ['x', at('a'), k]],
    ['publish-update.mjs', (k) => [k]], ['publish-update.mjs', (k) => [at('a'), k]],
    ['build-update.mjs', (k) => [k, '0.1.0', 'x']], ['build-update.mjs', (k) => ['stable', k, 'x']], ['build-update.mjs', (k) => ['stable', '0.1.0', k]],
    ['build-update.mjs', (k) => ['stable', '0.1.0', 'x', '--previous', k]], ['build-update.mjs', (k) => ['stable', '0.1.0', 'x', '--parts', k]],
  ];
  // As it is in the file, with its lines joined, and without its first and last line.
  for (const given of [pem, pem.trim().replaceAll('\n', ' '), body]) for (const [name, args] of cases) {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--no-warnings', command(name), ...args(given)], { cwd: tmp, encoding: 'utf8' });
    assert.equal(status, 1, name);
    assert.ok(!(stdout + stderr).includes(body.slice(20, 40)), `${name} repeats the key`);
    assert.match(stderr, /holds a key/, name);
  }
  assert.deepEqual((await readdir(tmp)).sort(), before);
  // Any other text that is no folder isn't repeated either.
  await assert.rejects(signUpdate('c2VjcmV0/c2VjcmV0', key, { keys: KEYS, say: quiet }), (err) => /not a folder/.test(err.message) && !err.message.includes('c2Vj'));
  await assert.rejects(signUpdate(key, at('a'), { keys: KEYS, say: quiet }), /not a folder/);
});

test('a key file of another user is refused', async (t) => {
  const { at, refused } = await setup(t), uid = process.getuid();
  await writeRun(at('a'));
  t.mock.method(process, 'getuid', () => uid + 1);
  await refused(at('a'), /others can read/);
});

test('a list that changes while it is signed is not written', async (t) => {
  const { at, refused } = await setup(t), { stringify } = JSON;
  await writeRun(at('a'));
  t.mock.method(JSON, 'stringify', (value, ...more) => stringify(value?.target ? { ...value, revision: 'b'.repeat(40) } : value, ...more));
  await refused(at('a'), /says something else/);
});

test('a part of another channel is no part of a list', async (t) => {
  const { at } = await setup(t), version = '0.69.0-nightly.20261201000000';
  const change = (l) => ({ ...l, parts: { ...l.parts, head: { ...l.parts.head, version, artifacts: l.parts.head.artifacts.map((a) => ({ ...a, url: urlOf(version, a.url.split('/').at(-1)) })) } } });
  const list = await writeRun(at('a'), { change });
  assert.throws(() => checkList(list), /head 0\.69\.0-nightly\.20261201000000 is not from the stable channel/);
});

test('runs whose shared archives differ are not joined', async (t) => {
  const { at } = await setup(t);
  await writeRun(at('amd'), { arches: ['amd64'] });
  await writeRun(at('arm'), { arches: ['arm64'], shared: 'other' });
  await assert.rejects(joinUpdate(at('out'), [at('amd'), at('arm')], { say: quiet }), /dashboard\.tar\.gz is not the same in both runs/);
  assert.deepEqual(await readdir(at('out')).catch(() => []), []);
});

test('kept parts can come from the one list named of a replaced key', async (t) => {
  const { at, refused } = await setup(t), next = generateKeyPairSync('ed25519');
  const previous = await writeUpdate(at('old')), text = signed(previous, SECRETS.stable);
  await writeRun(at('a'), { version: '0.71.0', parts: ['dashboard'], previous });
  await writeFile(at('next'), next.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const keys = { ...KEYS, stable: next.publicKey.export({ type: 'spki', format: 'pem' }) }, old = { stable: { key: KEYS.stable.split('\n')[1], sha256: sha(text), leaked: false } };
  await refused(at('a'), /signature/, { file: at('next'), keys });
  await refused(at('a'), /signature/, { file: at('next'), keys, old: { stable: { ...old.stable, sha256: sha('x') } } });
  await signUpdate(at('a'), at('next'), { keys, old, say: quiet });
  // It never signs, or opens, anything new.
  await writeRun(at('b'), { version: '0.71.0', parts: ['dashboard'], previous });
  await refused(at('b'), /not the stable key/, { keys, old });
});

test('ops/old-keys.json names a key and one list for each channel, or nothing', async (t) => {
  const { at } = await setup(t), key = KEYS.stable.split('\n')[1], sha256 = sha('x'), leaked = false;
  // The one of this repository, whatever it names.
  assert.ok(Object.keys(readOldKeys()).every((channel) => channel in KEYS));
  for (const [value, message] of [[{ beta: { key, sha256, leaked } }, /beta/], [{ stable: { key, leaked } }, /stable/], [{ stable: { key, sha256: 'x', leaked } }, /stable/], [{ stable: { key: 'x', sha256, leaked } }, /stable/],
    // Why it was replaced is never guessed.
    [{ stable: { key, sha256 } }, /leaked/], [{ stable: { key, sha256, leaked: 'false' } }, /leaked/], [{ stable: { key, sha256, leaked: null } }, /leaked/],
    [{ stable: { key, sha256, leaked, any: true } }, /stable/], [[], /old-keys/]]) {
    await writeFile(at('old.json'), JSON.stringify(value));
    assert.throws(() => readOldKeys(at('old.json')), message);
  }
  for (const value of [{}, { stable: { key, sha256, leaked } }, { nightly: { key, sha256, leaked: true } }]) {
    await writeFile(at('old.json'), JSON.stringify(value));
    assert.deepEqual(readOldKeys(at('old.json')), value);
  }
});
