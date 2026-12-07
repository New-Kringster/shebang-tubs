// Pull-request previews against real Docker, with a stand-in for GitHub (bare
// repos on disk; a test writes refs/pull/<n>/head itself). A tub follows main;
// a pull request gets <tub>-pr<N> with empty data and .env.preview laid over
// .env, seeded by the agent's command; a new commit updates it; a fork's pull
// request is skipped until an agent deploys it by hand; closing a pull request
// removes its preview, and deleting the tub removes the rest.
// Run: node test/previews-docker.ts (needs Docker, git and busybox:1.36).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GitHub } from '../src/github.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';
import { fakeGitHub } from './fakes.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-previews-docker-'));
setProjectPrefix('tubdtest-');
const fake = fakeGitHub(path.join(root, 'github'));
await mkdir(path.join(root, 'github', 'braven'), { recursive: true });
await mkdir(path.join(root, '.tubd'), { recursive: true });
const gh = new GitHub(path.join(root, '.tubd'), { api: fake.api, web: fake.web, fetch: fake.fetchFn as typeof fetch });
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21990, 21999], github: gh });
const step = (s: string) => console.log(`- ${s}`);
const work = path.join(root, 'work');
const git = (...args: string[]) => run('git', ['-C', work, ...args], { env: { GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@example.com' } });
const page = async (port: number, want?: RegExp) => {
  let last = '';
  for (let i = 0; i < 75; i++) {
    last = (await fetch(`http://localhost:${port}/`).then((r) => (r.ok ? r.text() : ''), () => '')).trim();
    if (last && (!want || want.test(last))) return last;
    await new Promise((r) => setTimeout(r, 200));
  }
  return last || 'unreachable';
};
const commit = async (text: string, msg: string) => {
  await writeFile(path.join(work, 'site', 'index.html'), `${text}\n`);
  await git('add', '-A');
  await git('commit', '-q', '-m', msg);
  return (await git('rev-parse', 'HEAD')).trim();
};
const pr = (number: number, sha: string, extra: { fork?: boolean } = {}) => ({ number, title: `Change ${number}`, sha, base: 'main', ...extra });

try {
  await store.init();
  await gh.useToken(fake.s.token);
  await gh.createRepo('app');

  step('a tub that follows main');
  await mkdir(path.join(work, 'site'), { recursive: true });
  await git('init', '-q', '-b', 'main');
  await writeFile(path.join(work, 'tub.yaml'), 'name: pvw\npublic: { service: web, port: 80 }\ninit: ["sh", "-c", "echo MODE=production > .env"]\n');
  await writeFile(
    path.join(work, 'compose.yaml'),
    [
      'services:',
      '  web:',
      '    image: busybox:1.36',
      '    env_file: .env',
      '    volumes: ["./site:/site:ro", "./data:/data"]',
      '    command: ["sh", "-c", "mkdir -p /www && echo \\"$$MODE $$(cat /site/index.html)\\" > /www/index.html && httpd -f -p 80 -h /www"]',
      '',
    ].join('\n'),
  );
  await writeFile(path.join(work, '.env.preview'), 'MODE=preview\n');
  await commit('v1', 'First');
  await git('remote', 'add', 'origin', `file://${root}/github/braven/app.git`);
  await git('push', '-q', 'origin', 'main');
  const main = await store.setSource('pvw', { repo: 'braven/app' }, 'agent');
  assert.equal(await page(main.deploy!.port!), 'production v1');

  step('a pull request gets a preview with empty data, .env.preview and its seed');
  await git('checkout', '-q', '-b', 'feature');
  const v2 = await commit('v2', 'Try v2');
  await git('push', '-q', 'origin', 'feature:refs/pull/1/head');
  fake.s.pulls.set('braven/app', [pr(1, v2)]);
  await store.setPreviews('pvw', { on: true, seed: { service: 'web', command: 'echo 42 > /data/rows && chmod -R a+rwX /data' } });
  let sync = await store.syncPreviews('pvw');
  assert.deepEqual(sync, { deployed: ['pvw-pr1'], removed: [], failed: {} });
  let list = await store.previews('pvw');
  const p1 = list.previews[0]!;
  assert.equal(p1.name, 'pvw-pr1');
  assert.equal(p1.sha, v2);
  assert.equal(p1.seeded?.ok, true, JSON.stringify(p1.seeded));
  assert.equal(await page(p1.port!, /v2/), 'preview v2');
  assert.equal((await store.exec('pvw-pr1', 'web', 'cat /data/rows')).stdout.trim(), '42', 'the seed filled its data');
  assert.notEqual((await store.exec('pvw', 'web', 'cat /data/rows 2>/dev/null || echo none')).stdout.trim(), '42', 'the tub\'s own data is untouched');
  assert.equal(await page(main.deploy!.port!), 'production v1', 'the tub itself runs main');
  assert.deepEqual(await store.syncPreviews('pvw'), { deployed: [], removed: [], failed: {} }, 'an unchanged pull request is not deployed again');

  step('a new commit on the pull request updates its preview, keeping its data');
  const v3 = await commit('v3', 'Try v3');
  await git('push', '-q', '-f', 'origin', 'feature:refs/pull/1/head');
  fake.s.pulls.set('braven/app', [pr(1, v3)]);
  sync = await store.syncPreviews('pvw');
  assert.deepEqual(sync.deployed, ['pvw-pr1']);
  assert.equal(await page(p1.port!, /v3/), 'preview v3');
  assert.equal((await store.exec('pvw-pr1', 'web', 'cat /data/rows')).stdout.trim(), '42');

  step('a fork\'s pull request waits for an agent to deploy it by hand, then stays');
  await git('push', '-q', 'origin', 'feature:refs/pull/2/head');
  fake.s.pulls.set('braven/app', [pr(1, v3), pr(2, v3, { fork: true })]);
  sync = await store.syncPreviews('pvw');
  assert.deepEqual(sync.deployed, []);
  const byHand = await store.previewPull('pvw', 2, 'agent');
  assert.equal(byHand.name, 'pvw-pr2');
  sync = await store.syncPreviews('pvw');
  assert.deepEqual(sync.removed, [], 'kept while the pull request is open');
  list = await store.previews('pvw');
  assert.deepEqual(list.previews.map((p) => [p.name, p.manual ?? false]), [['pvw-pr2', true], ['pvw-pr1', false]]);

  step('a pull request whose folder breaks is remembered as failed, and its preview keeps running');
  await writeFile(path.join(work, 'compose.yaml'), 'services:\n  web:\n    build: .\n');
  await writeFile(path.join(work, 'Dockerfile'), 'FROM busybox:1.36\nRUN exit 3\n');
  await writeFile(path.join(work, 'site', 'index.html'), 'v4\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'Break it');
  const v4 = (await git('rev-parse', 'HEAD')).trim();
  await git('push', '-q', '-f', 'origin', 'feature:refs/pull/1/head');
  fake.s.pulls.set('braven/app', [pr(1, v4), pr(2, v3, { fork: true })]);
  sync = await store.syncPreviews('pvw');
  assert.ok(sync.failed['pvw-pr1'], JSON.stringify(sync));
  assert.equal((await store.previews('pvw')).failed['1']?.sha, v4);
  assert.equal(await page(p1.port!), 'preview v3');
  assert.deepEqual((await store.syncPreviews('pvw')).failed, {}, 'the same commit is not tried again');

  step('closing a pull request removes its preview');
  fake.s.pulls.set('braven/app', [pr(2, v3, { fork: true })]);
  sync = await store.syncPreviews('pvw');
  assert.deepEqual(sync.removed, ['pvw-pr1']);
  assert.ok(!(await store.list()).some((t) => t.name === 'pvw-pr1'));
  assert.deepEqual((await store.previews('pvw')).failed, {}, 'its failure is forgotten');

  step('deleting the tub deletes its previews');
  await store.remove('pvw');
  assert.deepEqual((await store.list()).map((t) => t.name), []);
  console.log('ok');
} finally {
  for (const n of ['pvw-pr1', 'pvw-pr2', 'pvw']) await store.remove(n).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
