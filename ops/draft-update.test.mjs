import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { signed } from '../tubd/test/parts-kit.ts';
import { draftUpdate } from './draft-update.mjs';
import { publishUpdate } from './publish-update.mjs';
import { KEYS, SECRETS, fakeGithub, quiet, scratch, writeRun, writeUpdate } from './update-kit.mjs';

async function setup(t) {
  const tmp = await scratch(t), github = fakeGithub(), at = (name) => path.join(tmp, name);
  const draft = (name) => draftUpdate(at(name), { ask: github.ask, say: quiet });
  return { github, at, draft };
}

test('a stable update becomes a draft with its unsigned list, which its owner signs and publishes', async (t) => {
  const { github, at, draft } = await setup(t), first = await writeUpdate(at('first'), { version: '0.69.0' });
  await publishUpdate(at('first'), '0.69.0', { keys: KEYS, ask: github.ask, say: quiet });
  const list = await writeRun(at('next'), { version: '0.70.0', parts: ['dashboard', 'head'], previous: first });
  await draft('next');
  const release = github.releases.get('v0.70.0');
  assert.deepEqual([release.isDraft, release.isPrerelease, release.target, github.latest], [true, false, list.revision, 'v0.69.0']);
  assert.deepEqual([...release.assets.keys()].sort(), ['dashboard.tar.gz', 'head-amd64.tar.gz', 'head-arm64.tar.gz', 'previous.signed.json', 'tubs.json']);
  assert.ok(!github.writes().some((w) => w.startsWith('edit') && w.includes('v0.70.0')));
  // The same folder, signed: the artifacts are there already.
  await writeFile(path.join(at('next'), 'tubs.signed.json'), signed(list, SECRETS.stable));
  github.calls.length = 0;
  await publishUpdate(at('next'), '0.70.0', { keys: KEYS, ask: github.ask, say: quiet });
  assert.deepEqual(github.writes().filter((w) => w.startsWith('upload')).length, 1);
  assert.deepEqual([[...release.assets.keys()].sort(), release.isDraft, github.latest], [['dashboard.tar.gz', 'head-amd64.tar.gz', 'head-arm64.tar.gz', 'tubs.signed.json'], false, 'v0.70.0']);
});

test('a draft that was cut off is filled by the next run, and holds nothing of an earlier one', async (t) => {
  const { github, at, draft } = await setup(t);
  await writeRun(at('one'), { version: '0.70.0', content: 'one' });
  let uploads = 0;
  github.on = (action) => { if (action === 'upload' && ++uploads === 5) throw Error('cut off'); };
  await assert.rejects(draft('one'), /cut off/);
  github.on = () => {};
  github.releases.get('v0.70.0').assets.set('tubs.signed.json', { data: Buffer.from('{}'), state: 'uploaded' });
  await writeRun(at('two'), { version: '0.70.0', content: 'two' });
  await draft('two');
  const { assets, isDraft } = github.releases.get('v0.70.0');
  assert.deepEqual([isDraft, assets.size, assets.has('tubs.signed.json')], [true, 11, false]);
});

test('a public release is never touched, and a nightly gets no draft', async (t) => {
  const { github, at, draft } = await setup(t);
  await writeUpdate(at('one'), { version: '0.70.0' });
  await publishUpdate(at('one'), '0.70.0', { keys: KEYS, ask: github.ask, say: quiet });
  const writes = github.writes().length;
  await writeRun(at('two'), { version: '0.70.0', content: 'two' });
  await assert.rejects(draft('two'), /v0\.70\.0 is public already/);
  await writeRun(at('nightly'), { version: '0.71.0-nightly.20261201180000' });
  await assert.rejects(draft('nightly'), /only stable updates can wait as drafts/);
  await writeRun(at('three'), { version: '0.71.0' });
  await writeFile(path.join(at('three'), 'head-arm64.tar.gz'), 'x');
  await assert.rejects(draft('three'), /head-arm64\.tar\.gz is not the file/);
  assert.equal(github.writes().length, writes);
});
