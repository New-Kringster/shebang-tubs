import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha, signed } from '../tubd/test/parts-kit.ts';
import { cleanNightlies } from './nightlies.mjs';
import { publishUpdate } from './publish-update.mjs';
import { KEYS, SECRETS, fakeGithub, listen, quiet, scratch, writeUpdate } from './update-kit.mjs';
import { stampOf } from './updates.mjs';

const DAY = 86_400_000;
const nightly = (daysAgo, base = '0.70.0') => `${base}-nightly.${stampOf(Date.now() - daysAgo * DAY)}`;

async function setup(t) {
  const tmp = await scratch(t), github = fakeGithub();
  let n = 0;
  const update = async (options) => { const dir = path.join(tmp, String(++n)); return { dir, list: await writeUpdate(dir, options) }; };
  const publish = (dir, typed, deps) => publishUpdate(dir, typed, { keys: KEYS, ask: github.ask, say: quiet, ...deps });
  const feed = (tag = 'nightly') => JSON.parse(JSON.parse(github.releases.get(tag).assets.get('tubs.signed.json').data).body);
  return { github, update, publish, feed };
}

test('a stable update goes up as a draft and is public only when all of it is there', async (t) => {
  const { github, update, publish } = await setup(t), { dir, list } = await update();
  github.on = (action) => { if (action === 'edit') assert.equal(github.releases.get('v0.70.0').assets.size, 11); };
  await publish(dir, '0.70.0');
  const release = github.releases.get('v0.70.0');
  assert.deepEqual([release.isDraft, release.isPrerelease, github.latest, release.target], [false, false, 'v0.70.0', list.revision]);
  assert.deepEqual([...release.assets.keys()].sort(), ['core-amd64.tar.gz', 'core-arm64.tar.gz', 'dashboard.tar.gz', 'gateway-amd64.tar.gz', 'gateway-arm64.tar.gz',
    'gateway-clients.tar.gz', 'head-amd64.tar.gz', 'head-arm64.tar.gz', 'sites-amd64.tar.gz', 'sites-arm64.tar.gz', 'tubs.signed.json']);
  const writes = github.writes();
  assert.ok(writes[0].startsWith('create v0.70.0 --draft'));
  assert.ok(writes.at(-1).startsWith('edit v0.70.0 --draft=false'));
  assert.equal(writes.filter((w) => w.startsWith('upload')).length, 11);
  assert.equal(github.releases.size, 1);
});

test('stable is published only by writing its version, after hearing what that does', async (t) => {
  const { github, update, publish } = await setup(t), { dir } = await update();
  for (const typed of [undefined, '0.70', '0.70.1', 'v0.70.0', 'yes']) {
    const heard = listen();
    await assert.rejects(publish(dir, typed, { say: heard.say }), /write its version after the folder: 0\.70\.0/);
    assert.match(heard.text(), /0\.70\.0 public, for every instance on the stable channel/);
    assert.match(heard.text(), /core-arm64\.tar\.gz/);
  }
  assert.deepEqual(github.calls, []);
});

test('an upload that fails or arrives short leaves a draft, and the next run goes on from it', async (t) => {
  const { github, update, publish } = await setup(t), { dir } = await update();
  let uploads = 0;
  github.on = (action) => { if (action === 'upload' && ++uploads === 4) throw Error('gh release upload failed: connection reset'); };
  await assert.rejects(publish(dir, '0.70.0'), /connection reset/);
  const release = github.releases.get('v0.70.0');
  assert.deepEqual([release.isDraft, release.assets.size, github.latest], [true, 3, undefined]);
  // One was cut off, one is of another try, and one doesn't belong.
  const [first, second, third] = [...release.assets.keys()], whole = release.assets.get(first).data;
  release.assets.set(first, { data: whole.subarray(0, 10), state: 'starter' });
  release.assets.set(second, { data: Buffer.alloc(release.assets.get(second).data.length), state: 'uploaded' });
  release.assets.set('tubs.json', { data: Buffer.from('{}'), state: 'uploaded' });
  github.calls.length = 0;
  github.on = () => {};
  await publish(dir, '0.70.0');
  assert.ok(!github.calls.some((c) => c.startsWith('create') || c.startsWith(`upload v0.70.0 ${path.join(dir, third)}`)));
  assert.deepEqual(release.assets.get(first).data, whole);
  assert.deepEqual([release.isDraft, release.assets.size, release.assets.has('tubs.json')], [false, 11, false]);
});

test('a file that is short after its upload is never made public', async (t) => {
  const { github, update, publish } = await setup(t), { dir } = await update();
  let looks = 0;
  github.on = (action) => {
    const asset = github.releases.get('v0.70.0')?.assets.get('sites-arm64.tar.gz');
    if (action === 'view' && asset && ++looks) asset.data = asset.data.subarray(0, 100);
  };
  await assert.rejects(publish(dir, '0.70.0'), /sites-arm64\.tar\.gz did not arrive whole/);
  assert.ok(looks);
  assert.equal(github.releases.get('v0.70.0').isDraft, true);
  assert.ok(!github.writes().some((w) => w.startsWith('edit')));
});

test('what is public already is never published again', async (t) => {
  const { github, update, publish } = await setup(t);
  for (const version of ['0.70.0', nightly(0)]) {
    const { dir } = await update({ version });
    await publish(dir, version);
    const writes = github.writes().length;
    await assert.rejects(publish(dir, version), /public already/);
    const other = await update({ version, content: 'other' });
    await assert.rejects(publish(other.dir, version), /public already/);
    assert.equal(github.writes().length, writes, version);
  }
});

test('a nightly is a prerelease, and its feed moves last', async (t) => {
  const { github, update, publish, feed } = await setup(t), stable = await update({ version: '0.69.0' });
  await publish(stable.dir, '0.69.0');
  const version = nightly(1), one = await update({ version });
  await publish(one.dir);
  assert.deepEqual([github.releases.get('v' + version).isPrerelease, github.releases.get('nightly').isPrerelease, github.latest], [true, true, 'v0.69.0']);
  assert.equal(feed().version, version);
  const next = nightly(0), two = await update({ version: next, parts: ['dashboard'], previous: one.list });
  github.on = (action, [tag]) => {
    if (action === 'upload' && tag === 'nightly') assert.equal(github.releases.get('v' + next).isDraft, false);
    else assert.equal(feed().version, github.calls.some((c) => c.startsWith('upload nightly')) ? next : version);
  };
  await publish(two.dir);
  assert.equal(feed().version, next);
  assert.deepEqual([...github.releases.get('v' + next).assets.keys()].sort(), ['dashboard.tar.gz', 'tubs.signed.json']);
  assert.equal(github.latest, 'v0.69.0');
});

test('a nightly cut off before its feed moved can be finished', async (t) => {
  const { github, update, publish, feed } = await setup(t);
  const one = await update({ version: nightly(1) }), two = await update({ version: nightly(0) });
  await publish(one.dir);
  for (const lost of [false, true]) {
    github.on = (action, [tag]) => { if (action === 'upload' && tag === 'nightly') { if (lost) github.releases.get('nightly').assets.clear(); throw Error('cut off'); } };
    await assert.rejects(publish(two.dir), /cut off/);
  }
  assert.equal(github.releases.get('v' + two.list.version).isDraft, false);
  github.on = () => {};
  github.calls.length = 0;
  await publish(two.dir);
  assert.equal(feed().version, two.list.version);
  assert.ok(github.writes()[0].startsWith('upload nightly'));
});

test('an update may name only files that are public, and follow only the list that is', async (t) => {
  const { github, update, publish } = await setup(t);
  const one = await update({ version: '0.70.0' });
  await publish(one.dir, '0.70.0');
  const two = await update({ version: '0.71.0', parts: ['dashboard'], previous: one.list });
  const core = github.releases.get('v0.70.0').assets.get('core-arm64.tar.gz'), whole = core.data;
  core.data = whole.subarray(1);
  await assert.rejects(publish(two.dir, '0.71.0'), /core-arm64\.tar\.gz of v0\.70\.0 is not public/);
  assert.ok(!github.releases.has('v0.71.0'));
  core.data = whole;
  await publish(two.dir, '0.71.0');
  // Made from 0.70.0 while 0.71.0 is out: its dashboard would be the old one again.
  const three = await update({ version: '0.72.0', parts: ['head'], previous: one.list });
  await assert.rejects(publish(three.dir, '0.72.0'), /dashboard is not as 0\.71\.0 published it/);
  const old = await update({ version: '0.70.5' });
  await assert.rejects(publish(old.dir, '0.70.5'), /not newer than 0\.71\.0/);
  // Whoever can write to the releases, but has no key.
  github.releases.get('v0.71.0').assets.get('tubs.signed.json').data = Buffer.from(signed(two.list, SECRETS.nightly));
  const four = await update({ version: '0.73.0' });
  await assert.rejects(publish(four.dir, '0.73.0'), /signature/);
  assert.deepEqual([...github.releases.keys()], ['v0.70.0', 'v0.71.0']);
});

test('nothing is published that an instance would refuse', async (t) => {
  const { github, update, publish } = await setup(t);
  const refused = async (dir, message, deps) => { await assert.rejects(publish(dir, '0.70.0', deps), message); assert.deepEqual(github.calls, []); };
  const { dir, list } = await update();
  await refused(dir, /no stable key/, { keys: { stable: '', nightly: '' } });
  await refused(dir, /signature/, { keys: { stable: KEYS.nightly, nightly: KEYS.nightly } });
  await refused(dir, /expired/, { now: Date.now() + 100 * DAY });
  await writeFile(path.join(dir, 'head-arm64.tar.gz'), 'x');
  await refused(dir, /head-arm64\.tar\.gz is not the file/);
  await writeFile(path.join(dir, 'tubs.signed.json'), signed(list, SECRETS.nightly));
  await refused(dir, /signature/);
  await refused((await update({ arches: ['amd64'] })).dir, /core 0\.70\.0 lacks core-arm64/);
});

test('old nightlies go, but for those the current list still points to', async (t) => {
  const { github, update, publish, feed } = await setup(t);
  const add = (tagName, more) => github.releases.set(tagName, { tagName, isDraft: false, isPrerelease: true, assets: new Map(), ...more });
  const old = nightly(40), used = await update({ version: old });
  await publish(used.dir);
  const gone = 'v' + nightly(20), draft = 'v' + nightly(16), young = 'v' + nightly(13);
  add(gone);
  add(draft, { isDraft: true });
  add(young);
  // A stable release, whatever it is marked as, other prereleases, and a nightly that somebody made a full release.
  const others = ['v0.59.0', 'v0.61.0-beta.1', 'v0.62.0-nightly.1', 'x' + nightly(30)], full = ['v0.60.0', 'v' + nightly(30, '0.63.0')];
  for (const tag of others) add(tag);
  for (const tag of full) add(tag, { isPrerelease: false });
  const now = await update({ version: nightly(0), parts: ['dashboard'], previous: used.list });
  const heard = listen();
  await publish(now.dir, undefined, { say: heard.say });
  assert.deepEqual([...github.releases.keys()].sort(), ['v' + old, 'nightly', young, ...others, ...full, 'v' + now.list.version].sort());
  assert.deepEqual(github.writes().filter((w) => w.startsWith('delete ')).sort(), [`delete ${draft} --yes`, `delete ${gone} --yes --cleanup-tag`].sort());
  assert.match(heard.text(), new RegExp(`Removed ${gone}`));
  assert.equal(feed().parts.core.version, old);
});

test('nothing is removed when the current list can\'t be trusted', async (t) => {
  const { github, update, publish } = await setup(t);
  const { dir, list } = await update({ version: nightly(1) });
  await publish(dir);
  github.releases.set('v' + nightly(20), { tagName: 'v' + nightly(20), isPrerelease: true, assets: new Map() });
  const feed = github.releases.get('nightly').assets.get('tubs.signed.json');
  const clean = () => cleanNightlies(github.ask, { keys: KEYS, say: quiet });
  const refused = async (message) => { await assert.rejects(clean(), message); assert.ok(!github.calls.some((c) => c.startsWith('delete'))); };
  feed.data = Buffer.from(signed(list, SECRETS.stable));
  await refused(/signature/);
  feed.data = Buffer.from('not a list');
  await refused(/JSON/);
  github.releases.get('nightly').assets.clear();
  await refused(/no current nightly list/);
  github.on = (action) => { if (action === 'view') throw Error('gh release view failed: HTTP 502'); };
  await refused(/502/);
  // One that expired still names what instances have.
  github.on = () => {};
  github.releases.get('nightly').assets.set('tubs.signed.json', { data: Buffer.from(signed({ ...list, expires: '2020-01-01T00:00:00.000Z' }, SECRETS.nightly)), state: 'uploaded' });
  await clean();
  assert.ok(github.calls.some((c) => c.startsWith('delete')));
});

const uploadsTo = (github, tag) => github.calls.filter((c) => c.startsWith(`upload ${tag} `) || c.startsWith(`delete-asset ${tag} `)).length;

test('a release that another run makes public meanwhile gets no more files', async (t) => {
  for (const at of ['upload', 'delete-asset']) {
    const { github, update, publish } = await setup(t), { dir } = await update();
    const strays = Object.fromEntries(['a', 'b'].map((name) => [name, { data: Buffer.from(name), state: 'uploaded' }]));
    github.releases.set('v0.70.0', { tagName: 'v0.70.0', isDraft: true, isPrerelease: false, assets: new Map(at === 'upload' ? [] : Object.entries(strays)) });
    let once = false;
    github.on = (action) => {
      if (once && action === 'view') github.releases.get('v0.70.0').isDraft = false;
      if (action === at) once = true;
    };
    await assert.rejects(publish(dir, '0.70.0'), /v0\.70\.0 is public already/);
    assert.equal(uploadsTo(github, 'v0.70.0'), 1, at);
    assert.ok(!github.calls.some((c) => c.startsWith('edit')));
  }
});

test('of two updates published at once, the older never ends up as the current one', async (t) => {
  // The older run waits before the command given, until the newer one is done.
  for (const [channel, at] of [['nightly', 'upload'], ['nightly', 'edit'], ['stable', 'upload']]) {
    const { github, update, publish, feed } = await setup(t), stable = channel === 'stable';
    const first = await update({ version: stable ? '0.69.0' : nightly(2) });
    await publish(first.dir, first.list.version);
    const versions = stable ? ['0.70.0', '0.71.0'] : [nightly(1), nightly(0)];
    const [older, newer] = [await update({ version: versions[0] }), await update({ version: versions[1] })];
    let waited = false;
    github.on = async (action, [tag]) => {
      if (waited || action !== at || tag !== 'v' + versions[0]) return;
      waited = true;
      await publish(newer.dir, versions[1]);
    };
    await assert.rejects(publish(older.dir, versions[0]), /not newer than/);
    assert.equal(feed(stable ? github.latest : 'nightly').version, versions[1], `${channel} ${at}`);
    // Only what was sent to GitHub before the newer one was out is public.
    assert.equal(github.releases.get('v' + versions[0]).isDraft, at === 'upload');
  }
});

/** A release made some other way, with none of an update's files. */
const plain = (github, tagName, more) => github.releases.set(tagName, { tagName, isDraft: false, isPrerelease: false, assets: new Map(), ...more });

test('a current release without a list does not hide the last published one', async (t) => {
  const { github, update, publish } = await setup(t);
  for (const version of ['0.70.0', '0.72.0']) await publish((await update({ version })).dir, version);
  plain(github, 'v0.73.0');
  plain(github, 'v0.80.0', { isDraft: true });
  github.latest = 'v0.73.0';
  const old = await update({ version: '0.71.0' });
  await assert.rejects(publish(old.dir, '0.71.0'), /0\.71\.0 is not newer than 0\.72\.0/);
  assert.ok(!github.releases.has('v0.71.0'));
  await publish((await update({ version: '0.74.0' })).dir, '0.74.0');
  assert.equal(github.latest, 'v0.74.0');
  // A list that isn't its release's own says nothing of what is newest.
  plain(github, 'v0.75.0', { assets: new Map([['tubs.signed.json', github.releases.get('v0.70.0').assets.get('tubs.signed.json')]]) });
  plain(github, 'v0.76.0');
  github.latest = 'v0.76.0';
  await assert.rejects(publish((await update({ version: '0.77.0' })).dir, '0.77.0'), /v0\.75\.0 has the list of 0\.70\.0/);
});

test('releases without any list are not taken for no releases', async (t) => {
  for (const [version, tag, more] of [['0.70.0', 'v0.60.0', {}], [nightly(0), 'v' + nightly(1), { isPrerelease: true }], [nightly(0), 'nightly', { isPrerelease: true }]]) {
    const { github, update, publish } = await setup(t), { dir } = await update({ version });
    plain(github, tag, more);
    if (tag === 'v0.60.0') github.latest = tag;
    await assert.rejects(publish(dir, version), /none of the .* releases has a tubs\.signed\.json/, tag);
    assert.deepEqual(github.writes(), []);
  }
  // Those of the other channel, and drafts, don't count.
  const { github, update, publish } = await setup(t);
  plain(github, 'v' + nightly(1), { isPrerelease: true });
  plain(github, 'v0.60.0', { isDraft: true });
  await publish((await update()).dir, '0.70.0');
});

test('a nightly feed that was lost is compared with the newest nightly, and mended by the same command', async (t) => {
  const { github, update, publish, feed } = await setup(t);
  const [zero, one, two] = [await update({ version: nightly(2) }), await update({ version: nightly(1) }), await update({ version: nightly(0) })];
  await publish(one.dir);
  await publish(two.dir);
  github.releases.get('nightly').assets.clear();
  await assert.rejects(publish(zero.dir), /not newer than/);
  assert.equal(github.releases.get('nightly').assets.size, 0);
  await assert.rejects(publish(one.dir), /not newer than/);
  await publish(two.dir);
  assert.equal(feed().version, two.list.version);
});

test('only the very same list finishes a public nightly', async (t) => {
  const { github, update, publish, feed } = await setup(t), version = nightly(0);
  const one = await update({ version: nightly(1) }), two = await update({ version });
  await publish(one.dir);
  github.on = (action, [tag]) => { if (action === 'upload' && tag === 'nightly') throw Error('cut off'); };
  await assert.rejects(publish(two.dir), /cut off/);
  github.on = () => {};
  const other = await update({ version, change: (l) => ({ ...l, expires: new Date(Date.now() + 5 * DAY).toISOString() }) });
  github.calls.length = 0;
  await assert.rejects(publish(other.dir), /public already/);
  assert.deepEqual(github.writes(), []);
  assert.equal(feed().version, one.list.version);
});

test('the feed stays when something is wrong just before or after it moves', async (t) => {
  const { github, update, publish, feed } = await setup(t);
  const one = await update({ version: nightly(3) });
  await publish(one.dir);
  // A file that is gone once its release is public.
  const two = await update({ version: nightly(2) });
  let edited = false;
  github.on = (action) => {
    if (edited) github.releases.get('v' + two.list.version).assets.delete('head-arm64.tar.gz');
    if (action === 'edit') edited = true;
  };
  await assert.rejects(publish(two.dir), /head-arm64\.tar\.gz of v.* is not public/);
  assert.equal(feed().version, one.list.version);
  // A feed that comes back as something else.
  const three = await update({ version: nightly(1) });
  let moved = false;
  github.on = (action, [tag]) => {
    if (moved) github.releases.get('nightly').assets.get('tubs.signed.json').data = Buffer.from('{}');
    if (action === 'upload' && tag === 'nightly') moved = true;
  };
  await assert.rejects(publish(three.dir), /does not give the new nightly list back/);
});

test('a nightly release that is a draft stops everything', async (t) => {
  const { github, update, publish } = await setup(t), { dir } = await update({ version: nightly(0) });
  plain(github, 'nightly', { isDraft: true, isPrerelease: true });
  await assert.rejects(publish(dir), /nightly release is a draft/);
  assert.deepEqual(github.writes(), []);
});

test('a draft with a file that is not of the update stays one', async (t) => {
  const { github, update, publish } = await setup(t), { dir } = await update();
  github.on = (action, [, file]) => { if (action === 'upload' && file.endsWith('tubs.signed.json')) github.releases.get('v0.70.0').assets.set('more.txt', { data: Buffer.from('x'), state: 'uploaded' }); };
  await assert.rejects(publish(dir, '0.70.0'), /has files that are not of this update/);
  assert.equal(github.releases.get('v0.70.0').isDraft, true);
});

test('it says so when GitHub gives another release as the latest', async (t) => {
  const { github, update, publish } = await setup(t), { dir } = await update();
  let edited = false;
  github.on = (action) => { if (edited) { plain(github, 'v0.60.0'); github.latest = 'v0.60.0'; } if (action === 'edit') edited = true; };
  await assert.rejects(publish(dir, '0.70.0'), /another release as the latest/);
});

test('the last list signed with a replaced key can be followed, and nothing else signed with it', async (t) => {
  const { github, update, publish, feed } = await setup(t);
  const one = await update({ version: nightly(2) }), two = await update({ version: nightly(1) }), three = await update({ version: nightly(0) });
  await publish(one.dir);
  const keys = { ...KEYS, nightly: KEYS.stable }, text = await readFile(path.join(one.dir, 'tubs.signed.json'), 'utf8');
  const old = { nightly: { key: KEYS.nightly.split('\n')[1], sha256: sha(text), leaked: false } };
  for (const next of [two, three]) await writeFile(path.join(next.dir, 'tubs.signed.json'), signed(next.list, SECRETS.stable));
  await assert.rejects(publish(two.dir, undefined, { keys }), /signature/);
  await assert.rejects(publish(two.dir, undefined, { keys, old: { nightly: { ...old.nightly, sha256: sha('other') } } }), /signature/);
  await assert.rejects(publish(two.dir, undefined, { keys, old: { nightly: { ...old.nightly, key: KEYS.stable.split('\n')[1] } } }), /signature/);
  assert.equal(feed().version, one.list.version);
  await publish(two.dir, undefined, { keys, old });
  assert.equal(feed().version, two.list.version);
  // Whoever has the old key signs another list.
  github.releases.get('nightly').assets.get('tubs.signed.json').data = Buffer.from(signed(one.list, SECRETS.nightly) + ' ');
  await assert.rejects(publish(three.dir, undefined, { keys, old }), /signature/);
});
