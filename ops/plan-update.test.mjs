import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { REPOSITORIES } from '../tubd/src/parts/list.ts';
import { sha, signed } from '../tubd/test/parts-kit.ts';
import { PARTS, partHash } from './parts.mjs';
import { planUpdate } from './plan-update.mjs';
import { KEYS, SECRETS, fakeGithub, listen, quiet, repository, scratch } from './update-kit.mjs';
import { ARCHES, SHIPS, fileName, stampOf, urlOf } from './updates.mjs';

const NOW = Date.now(), DAY = 86_400_000, DIGEST = 'sha256:' + sha('go');
const MAIN = { ref: 'refs/heads/main', repository: 'New-Kringster/shebang-tubs' };

/** A repository, GitHub, and a plan for the commit it is at. */
async function setup(t) {
  const repo = await repository(t), tmp = await scratch(t), github = fakeGithub(), asked = [];
  await repo.write('tubd/package.json', (await readFile(path.join(repo.dir, 'tubd/package.json'), 'utf8')).replace(/"version": "[^"]+"/, '"version": "0.69.4"'));
  let revision = await repo.commit(), n = 0;
  const sh = async (cmd, args) => { asked.push([cmd, ...args]); return JSON.stringify({ digest: DIGEST }); };
  const it = { repo, github, asked };
  it.commit = async () => (revision = await repo.commit());
  it.plan = async (options = {}, deps = {}) => {
    it.out = path.join(tmp, String(++n));
    return planUpdate({ channel: 'nightly', version: '', parts: '', out: it.out, ...options }, { repo: repo.dir, run: { ...MAIN, sha: revision }, keys: KEYS, ask: github.ask, docker: sh, now: NOW, say: quiet, ...deps });
  };
  /** Puts a list of what is committed on GitHub, as instances get it. */
  it.publish = async (version, { days = 10, key, at = revision } = {}) => {
    const nightly = version.includes('nightly'), channel = nightly ? 'nightly' : 'stable', parts = {};
    for (const part of PARTS) {
      const kinds = part === 'relay' ? [] : SHIPS[part];
      const artifacts = kinds.flatMap((kind) => (kind === 'files' ? [undefined] : ARCHES).map((arch) => ({ kind, ...(arch ? { arch, tag: `${REPOSITORIES[part]}:${version}`, id: 'sha256:' + sha(part) } : {}), url: urlOf(version, fileName(part, arch)), sha256: sha(part), bytes: 1 })));
      parts[part] = { version, revision: at, hash: await partHash(repo.dir, part), needs: {}, artifacts };
    }
    parts.relay.artifacts = parts.core.artifacts;
    const text = signed({ target: 'tubs', format: 1, version, channel, revision: at, expires: new Date(NOW + days * DAY).toISOString(), parts }, key ?? SECRETS[channel]);
    const release = (tagName) => github.releases.set(tagName, { tagName, isDraft: false, isPrerelease: nightly, assets: new Map([['tubs.signed.json', { data: Buffer.from(text), state: 'uploaded' }]]) });
    release('v' + version);
    if (nightly) release('nightly'); else github.latest = 'v' + version;
    return text;
  };
  return it;
}
const yesterday = '0.70.0-nightly.' + stampOf(NOW - DAY);

test('the first nightly has every part, and the next minor version with one stamp', async (t) => {
  const { plan, asked, github } = await setup(t);
  assert.deepEqual(await plan(), { build: true, channel: 'nightly', base: '0.70.0', stamp: stampOf(NOW), version: '0.70.0-nightly.' + stampOf(NOW), parts: '', previous: false, go: 'golang:1.27-alpine@' + DIGEST });
  assert.deepEqual(asked, [['docker', 'buildx', 'imagetools', 'inspect', 'golang:1.27-alpine', '--format', '{{json .Manifest}}']]);
  assert.deepEqual(github.writes(), []);
});

test('a nightly stops when no part changed, until its list has under 7 days left', async (t) => {
  const it = await setup(t);
  await it.publish(yesterday, { days: 7 });
  await it.repo.add('docs/other.md');
  await it.commit();
  const heard = listen();
  assert.deepEqual(await it.plan({}, { say: heard.say }), { build: false });
  assert.match(heard.text(), /Nothing changed since 0\.70\.0-nightly/);
  assert.deepEqual(it.asked, []);
  for (const days of [6.99, 1, -3]) {
    const text = await it.publish(yesterday, { days });
    const plan = await it.plan();
    assert.deepEqual([plan.build, plan.previous], [true, true], String(days));
    // As it was signed: each build opens it again.
    assert.equal(await readFile(path.join(it.out, 'previous.signed.json'), 'utf8'), text);
  }
});

test('a nightly is built when a part changed', async (t) => {
  const it = await setup(t);
  await it.publish(yesterday);
  await it.repo.add('tubd/web/app.js');
  await it.commit();
  assert.equal((await it.plan()).build, true);
});

test('a nightly list that instances cannot get is put back, though nothing changed', async (t) => {
  const it = await setup(t), text = await it.publish(yesterday);
  it.github.releases.get('nightly').assets.clear();
  const { build, previous } = await it.plan();
  assert.deepEqual([build, previous], [true, true]);
  assert.equal(await readFile(path.join(it.out, 'previous.signed.json'), 'utf8'), text);
});

const missing = (version, commit) => ({ message: `published version ${version} came from commit ${commit}, which is missing from main's history. ` +
  `If this run used an older main, start a new run on the latest main. If main was rewritten, merge ${commit} back into main` });
test('a commit older than what is published is not built', async (t) => {
  for (const [channel, version, options] of [['nightly', yesterday, {}], ['stable', '0.70.0', { channel: 'stable', version: '0.71.0' }]]) {
    const it = await setup(t), before = await it.repo.git('rev-parse', 'HEAD');
    await it.repo.add('tubd/web/app.js');
    const newer = await it.commit();
    await it.publish(version);
    await it.repo.git('checkout', '-q', before);
    // Such as an old run that is started again: its time would make it the newest.
    await assert.rejects(it.plan(options, { run: { ...MAIN, sha: before } }), missing(version, newer), channel);
    // Or main was rewritten: the commit isn't there at all.
    await it.publish(version, { at: 'b'.repeat(40) });
    await assert.rejects(it.plan(options, { run: { ...MAIN, sha: before } }), missing(version, 'b'.repeat(40)), channel);
  }
});

test('stable takes the version that was typed, if it is a newer one', async (t) => {
  const it = await setup(t), stable = (version, more) => it.plan({ channel: 'stable', version, ...more });
  const first = await stable('0.70.0');
  assert.deepEqual([first.build, first.version, first.base, first.stamp, first.previous], [true, '0.70.0', '0.70.0', '', false]);
  await it.publish('0.70.0');
  // Somebody asked for it, so it isn't stopped: a list can need a later expiry.
  assert.deepEqual([(await stable(' 0.71.0 ')).version, (await stable('0.71.0')).previous], ['0.71.0', true]);
  for (const version of ['0.70.0', '0.69.0']) await assert.rejects(stable(version), /not newer than the published version 0\.70\.0/);
  for (const version of ['', 'v0.71.0', '0.71', '0.71.0-nightly.20261201180000', '$(id)', '0.71.0\nbuild=true', '0.71.0; id']) await assert.rejects(stable(version), /version such as 0\.69\.0/, version);
  await assert.rejects(it.plan({ version: '9.0.0' }), /leave the version blank.*tubd\/package\.json/);
});

test('only parts there are can be asked for', async (t) => {
  const it = await setup(t), ask = (parts, more) => it.plan({ parts, ...more });
  await assert.rejects(ask('dashboard'), /every part/);
  await it.publish(yesterday);
  await assert.rejects(ask('dashboard'), /nothing changed in dashboard/);
  for (const file of ['tubd/web/app.js', 'tubd/src/main.ts']) await it.repo.add(file);
  await it.commit();
  assert.equal((await ask(' dashboard, core ')).parts, 'dashboard,core');
  for (const parts of ['dash', 'dashboard,', 'dashboard core', '$(id)', '--previous=x', 'core\ngo=x', 'constructor']) await assert.rejects(ask(parts), /no part named/, parts);
});

test('a channel without a key in keys.ts is refused before anything is asked', async (t) => {
  const it = await setup(t), heard = /tubd\/src\/parts\/keys\.ts has no (stable|nightly) key/;
  for (const options of [{}, { channel: 'stable', version: '0.70.0' }]) await assert.rejects(it.plan(options, { keys: { stable: '', nightly: '' } }), heard);
  await assert.rejects(it.plan({ channel: 'stable', version: '0.70.0' }, { keys: { ...KEYS, stable: '' } }), heard);
  await assert.rejects(it.plan({ channel: 'beta' }), /expected stable or nightly/);
  assert.deepEqual([it.github.calls, it.asked], [[], []]);
});

test('it runs only on main of the one repository, and on the commit of the run', async (t) => {
  const it = await setup(t), sha = await it.repo.git('rev-parse', 'HEAD');
  for (const run of [{ ref: 'refs/heads/other' }, { ref: 'refs/tags/main' }, { ref: undefined }, { repository: 'someone/shebang-tubs' }]) {
    await assert.rejects(it.plan({}, { run: { ...MAIN, sha, ...run } }), /only on main of New-Kringster\/shebang-tubs/);
  }
  await assert.rejects(it.plan({}, { run: { ...MAIN, sha: 'b'.repeat(40) } }), /This run uses a different commit/);
  assert.deepEqual(it.github.calls, []);
});

test('nothing is kept from a list whose key leaked, or taken from one with a wrong signature', async (t) => {
  const it = await setup(t), text = await it.publish(yesterday), keys = { ...KEYS, nightly: KEYS.stable };
  const old = { nightly: { key: KEYS.nightly.split('\n')[1], sha256: sha(text), leaked: true } };
  await assert.rejects(it.plan({}, { keys }), /signature/);
  const plan = await it.plan({}, { keys, old });
  assert.deepEqual([plan.build, plan.previous], [true, false]);
  await assert.rejects(it.plan({ parts: 'dashboard' }, { keys, old }), /every part/);
});

test('an answer that is no digest is not passed on', async (t) => {
  const it = await setup(t);
  for (const digest of [undefined, 'x', DIGEST + '\nchannel=stable']) await assert.rejects(it.plan({}, { docker: async () => JSON.stringify({ digest }) }), /digest of golang/);
});
