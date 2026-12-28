// The steps docs/telemetry.md gives for a leaked nightly key, after somebody with the key and with write access to the
// releases put a file of their own into the last nightly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha, signed, tgz } from '../tubd/test/parts-kit.ts';
import { buildUpdate } from './build-update.mjs';
import { joinUpdate } from './join-update.mjs';
import { cleanNightlies } from './nightlies.mjs';
import { PARTS } from './parts.mjs';
import { publishUpdate } from './publish-update.mjs';
import { signUpdate } from './sign-update.mjs';
import { KEYS, SECRETS, fakeGithub, machine, quiet, repository, scratch } from './update-kit.mjs';
import { placeOf, stampOf } from './updates.mjs';

const DAY = 86_400_000, NOW = Date.now();
const SIGNED = 'tubs.signed.json', CLIENTS = 'gateway-clients.tar.gz';

/** A repository with a nightly of yesterday on GitHub, and what each step of an update takes. `file` holds the key that signs. */
async function setup(t) {
  const repo = await repository(t), tmp = await scratch(t), github = fakeGithub(), at = (...names) => path.join(tmp, ...names);
  const keyFile = async (name, key) => { await writeFile(at(name), key.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 }); return at(name); };
  const next = generateKeyPairSync('ed25519');
  const it = { repo, github, at, keys: KEYS, old: {}, file: await keyFile('old', SECRETS.nightly) };
  const deps = () => ({ keys: it.keys, old: it.old, say: quiet });
  it.build = (out, { arch, ago = 0, ...options } = {}) => buildUpdate({ channel: 'nightly', base: '0.70.0', stamp: stampOf(NOW - ago), out: at(out), ...options },
    { repo: repo.dir, sh: machine({ arch }).sh, now: NOW, ...deps() });
  it.sign = (dir) => signUpdate(at(dir), it.file, deps());
  it.publish = (dir) => publishUpdate(at(dir), undefined, { ask: github.ask, ...deps() });
  it.make = async (dir, options) => {
    for (const arch of ['amd64', 'arm64']) await it.build(`${dir}-${arch}`, { arch, ...options });
    await joinUpdate(at(dir), [at(dir + '-amd64'), at(dir + '-arm64')], { say: quiet });
    return it.sign(dir);
  };
  it.feed = () => JSON.parse(JSON.parse(github.releases.get('nightly').assets.get(SIGNED).data).body);
  /** The first steps: the old key named with the list that is on `nightly`, and a new one in its place. */
  it.replace = async () => {
    it.old = { nightly: { key: KEYS.nightly.split('\n')[1], sha256: sha(github.releases.get('nightly').assets.get(SIGNED).data), leaked: true } };
    it.keys = { ...KEYS, nightly: next.publicKey.export({ type: 'spki', format: 'pem' }) };
    it.file = await keyFile('new', next.privateKey);
  };
  it.first = await it.make('first', { ago: DAY });
  await it.publish('first');
  /** Puts `change` of the last list, signed with the leaked key, on both releases. */
  it.attack = (change) => {
    const list = change(structuredClone(it.first)), text = Buffer.from(signed(list, SECRETS.nightly));
    for (const tag of ['nightly', 'v' + it.first.version]) github.releases.get(tag).assets.get(SIGNED).data = text;
    return text;
  };
  return it;
}

/** Both lists and the archive of the mesh's clients, replaced under the same version. */
function replaceClients({ github, first, attack }) {
  const evil = tgz([{ name: 'shebang-mesh-linux-amd64', data: 'evil' }]);
  github.releases.get('v' + first.version).assets.get(CLIENTS).data = evil;
  attack((list) => {
    Object.assign(list.parts.gateway.artifacts.find((a) => a.kind === 'files'), { sha256: sha(evil), bytes: evil.length });
    return list;
  });
  return sha(evil);
}

test('nothing somebody put into a nightly with a leaked key is in the next one', async (t) => {
  const it = await setup(t), { github, at, first } = it, evil = replaceClients(it);
  // What the two releases have is the same, and of a version that was published.
  const text = github.releases.get('nightly').assets.get(SIGNED).data;
  assert.deepEqual([it.feed().version, github.releases.get('v' + first.version).assets.get(SIGNED).data], [first.version, text]);
  await it.replace();

  await writeFile(at('previous'), text);
  await assert.rejects(it.build('kept', { previous: at('previous') }), /leaked.*build every part new, without --previous/);
  await assert.rejects(it.build('some', { previous: at('previous'), parts: ['dashboard'] }), /leaked.*build every part new/);
  await assert.rejects(it.build('some', { parts: ['dashboard'] }), /takes every part/);

  const list = await it.make('whole');
  await it.publish('whole');
  assert.deepEqual(it.feed(), list);
  assert.ok(PARTS.every((part) => list.parts[part].version === list.version));
  const artifacts = PARTS.flatMap((part) => list.parts[part].artifacts);
  assert.ok(artifacts.every((a) => placeOf(a).release === 'v' + list.version && a.sha256 !== evil));

  // The releases from before can go, and the next nightly keeps parts of this one again.
  github.releases.delete('v' + first.version);
  await writeFile(at('previous'), await readFile(at('whole', SIGNED)));
  await it.repo.add('tubd/web/app.js');
  await it.repo.commit();
  const later = await it.build('later', { ago: -60_000, previous: at('previous') });
  assert.deepEqual(later.parts.gateway, list.parts.gateway);
  await it.sign('later');
  await it.publish('later');
  assert.equal(it.feed().version, later.version);
});

test('a part from before a leak is neither signed nor published, wherever its entry came from', async (t) => {
  const it = await setup(t), { github, at } = it;
  replaceClients(it);
  const text = github.releases.get('nightly').assets.get(SIGNED).data.toString(), stolen = it.feed();
  await it.replace();
  const { version } = await it.make('whole');
  // As if a build had kept the gateway, and somebody signed it by hand.
  const file = at('whole', 'tubs.json'), whole = JSON.parse(await readFile(file, 'utf8'));
  whole.parts.gateway = stolen.parts.gateway;
  await writeFile(file, JSON.stringify(whole));
  await writeFile(at('whole', 'previous.signed.json'), text);
  await assert.rejects(it.sign('whole'), /leaked/);
  await writeFile(at('whole', SIGNED), signed(whole, createPrivateKey(await readFile(it.file))));
  const writes = github.writes().length;
  const refused = () => assert.rejects(it.publish('whole'), new RegExp(`gateway is of ${stolen.version}.*leaked`));
  await refused();
  // Also without the old list to compare with.
  const nightlies = [...github.releases];
  github.releases.delete('nightly');
  await assert.rejects(it.publish('whole'), /leaked/);
  github.releases.clear();
  await refused();
  for (const [tag, release] of nightlies) github.releases.set(tag, release);
  assert.equal(github.writes().length, writes);
  assert.ok(!github.releases.has('v' + version));
});

test('a leaked key\'s list with a version far ahead can be got rid of', async (t) => {
  const it = await setup(t), { github } = it, far = '9.0.0-nightly.' + stampOf(NOW - DAY);
  const text = it.attack((list) => JSON.parse(JSON.stringify(list).replaceAll(list.version, far)));
  github.releases.set('v' + far, { tagName: 'v' + far, isDraft: false, isPrerelease: true, assets: new Map([[SIGNED, { data: text, state: 'uploaded' }]]) });
  await it.replace();
  const list = await it.make('whole');
  await assert.rejects(it.publish('whole'), /not newer than 9\.0\.0/);
  // As documented: every nightly release goes first, and `nightly` with them.
  for (const [tag, { isPrerelease }] of [...github.releases]) if (isPrerelease) github.releases.delete(tag);
  await it.publish('whole');
  assert.equal(it.feed().version, list.version);
});

test('old nightlies stay while the current list is a leaked key\'s', async (t) => {
  const it = await setup(t), { github } = it, tag = 'v0.69.0-nightly.' + stampOf(NOW - 40 * DAY);
  github.releases.set(tag, { tagName: tag, isDraft: false, isPrerelease: true, assets: new Map() });
  // It says that nothing else is used.
  it.attack((list) => list);
  await it.replace();
  await assert.rejects(cleanNightlies(github.ask, { keys: it.keys, old: it.old, now: NOW, say: quiet }), /leaked/);
  assert.ok(github.releases.has(tag));
  assert.ok(!github.calls.some((c) => c.startsWith('delete')));
});
