// Pull-request previews against real Docker, with a stand-in for GitHub (bare
// repos on disk; a test writes refs/pull/<n>/head itself). A tub follows main;
// a pull request gets <tub>-pr<N> with empty data and .env.preview laid over
// .env, seeded by the agent's command; a new commit updates it; a fork's pull
// request is skipped until an agent deploys it by hand; closing a pull request
// removes its preview, and deleting the tub removes the rest. A branch can be
// previewed by name, until it is stopped, merged or deleted, and published:
// its code in the tub, with the tub's own .env and data.
// Run: node test/previews-docker.ts (needs Docker, git and busybox:1.36).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/** The previews made along the way, to clean up after a failure. */
const extra: string[] = [];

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
  const stateFile = path.join(root, '.tubd', 'state.json');
  const records = async () => JSON.parse(await readFile(stateFile, 'utf8')).tubs;
  const saved = await records();
  assert.equal(saved['pvw-pr2'].outside, true, 'a fork is somebody else\'s code, so it gets no shared keys unasked');
  assert.equal(saved['pvw-pr1'].outside, undefined);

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

  let graph = await store.deployGraph('pvw');
  const lane = (name: string) => graph.branches.find((b) => b.name === name)!;
  assert.equal(lane('pr-1').state, 'closed', 'its deploys stay in the graph');
  assert.ok(graph.deploys.some((d) => d.branch === lane('pr-1').key && d.state === 'failed'));
  const oldLog = graph.deploys.find((d) => d.branch === lane('pr-1').key)!;
  assert.match((await store.deploys.get(oldLog.tub, oldLog.id)).log, /./, 'and so do their logs');
  assert.equal(lane('pr-2').fork, true);
  assert.ok(!graph.deploys.some((d) => d.branch === lane('pr-2').key && d.can), 'a fork\'s build has no Publish');
  await assert.rejects(store.publishBuild('pvw', graph.deploys.find((d) => d.branch === lane('pr-2').key && d.state === 'ok')!.id), /from forks/);

  step('a branch is previewed by name, and follows its commits');
  const branchOff = async (name: string, text: string, msg: string) => {
    await git('checkout', '-q', '-B', name, 'main');
    const c = await commit(text, msg);
    await git('push', '-q', '-f', 'origin', name);
    return c;
  };
  await branchOff('try/dark', 'dark 1', 'Dark mode');
  await branchOff('try-dark', 'other 1', 'Another one');
  assert.deepEqual((await store.branches('pvw')).branches.map((b) => b.name).sort(), ['try-dark', 'try/dark']);
  await assert.rejects(store.previewBranch('pvw', 'main'), /already follows/);
  await assert.rejects(store.previewBranch('pvw', 'nope'), /doesn't exist/);
  await git('push', '-q', 'origin', 'main:same');
  await assert.rejects(store.previewBranch('pvw', 'same'), /no new commits/);
  const dark = await store.previewBranch('pvw', 'try/dark', 'owner');
  const other = await store.previewBranch('pvw', 'try-dark', 'owner');
  extra.push(dark.name, other.name);
  assert.notEqual(dark.name, other.name, 'names that shorten alike stay apart');
  assert.equal(await page(dark.deploy.port!), 'preview dark 1');
  assert.deepEqual((await store.branches('pvw')).branches, [], 'nothing left to preview');
  await git('checkout', '-q', 'try/dark');
  const dark2 = await commit('dark 2', 'Darker');
  await git('push', '-q', 'origin', 'try/dark');
  assert.deepEqual((await store.syncPreviews('pvw')).deployed, [dark.name]);
  assert.equal(await page(dark.deploy.port!, /dark 2/), 'preview dark 2');
  graph = await store.deployGraph('pvw');
  const mainDeploy = graph.deploys.find((d) => d.branch === 'pvw')!;
  assert.equal(lane('try/dark').split, mainDeploy.id, 'it leaves main at the commit it began from');
  assert.equal(graph.deploys[0]!.title, 'Darker');

  step('publishing it runs its code with the tub\'s own .env and data');
  await store.exec('pvw', 'web', 'echo mine > /data/own && chmod -R a+rwX /data');
  const build = graph.deploys.find((d) => d.sha === dark2)!;
  assert.equal(build.can, 'publish');
  await assert.rejects(store.publishBuild('pvw', build.id, { live: 'e'.repeat(40) }), /live version changed/);
  const older = graph.deploys.find((d) => d.title === 'Dark mode')!;
  await assert.rejects(store.publishBuild('pvw', older.id), /latest build/);
  await store.publishBuild('pvw', build.id, { live: graph.live!.version, by: 'owner' });
  assert.equal(await page(main.deploy!.port!, /dark 2/), 'production dark 2');
  assert.equal((await store.exec('pvw', 'web', 'cat /data/own')).stdout.trim(), 'mine');
  assert.equal((await records()).pvw.outside, undefined, 'the owner\'s own branch');
  graph = await store.deployGraph('pvw');
  assert.deepEqual([graph.deploys[0]!.did, graph.deploys[0]!.from!.branch, graph.deploys[0]!.live], ['published', 'try/dark', true]);
  assert.equal(graph.deploys.find((d) => d.id === build.id)!.can, undefined, 'it is live now');
  assert.equal((await store.checkSource('pvw')).deployed, false, 'main has nothing new, so it stays');

  step('reverting it, then publishing the build left behind');
  await store.revert('pvw', mainDeploy.version!, 'owner');
  assert.equal(await page(main.deploy!.port!, /v1/), 'production v1');
  graph = await store.deployGraph('pvw');
  const left = graph.deploys.find((d) => d.did === 'published')!;
  assert.equal(left.can, 'publish');
  await store.publishBuild('pvw', left.id, { by: 'owner' });
  assert.equal(await page(main.deploy!.port!, /dark 2/), 'production dark 2');

  step('publishing a preview of a repository followed before brings whose code it is');
  await git('checkout', '-q', 'try/dark');
  const dark3 = await commit('dark 3', 'Darkest');
  await git('push', '-q', 'origin', 'try/dark');
  await store.syncPreviews('pvw');
  const all = await records();
  all[dark.name].outside = true;
  await writeFile(stateFile, JSON.stringify({ tubs: all }));
  await store.publishBuild('pvw', (await store.deployGraph('pvw')).deploys.find((d) => d.sha === dark3 && d.branch !== 'pvw')!.id, { by: 'owner' });
  assert.equal((await records()).pvw.outside, true);
  const theirs = (await records()).pvw.version;

  step('and so does going back to such a version later');
  const own = await records();
  delete own.pvw.outside;
  delete own[dark.name].outside;
  await writeFile(stateFile, JSON.stringify({ tubs: own }));
  await store.revert('pvw', mainDeploy.version!, 'owner');
  assert.equal((await records()).pvw.outside, undefined);
  await store.revert('pvw', theirs, 'owner');
  assert.equal((await records()).pvw.outside, true);

  step('the next push to main deploys as usual, and a merged branch goes');
  await git('checkout', '-q', 'main');
  await git('merge', '-q', '--no-ff', '-m', 'Merge dark mode', 'try/dark');
  await git('push', '-q', 'origin', 'main');
  assert.equal((await store.checkSource('pvw')).deployed, true);
  assert.deepEqual((await store.syncPreviews('pvw')).removed, [dark.name]);
  graph = await store.deployGraph('pvw');
  assert.equal(lane('try/dark').state, 'merged');
  assert.equal(lane('try/dark').merge, graph.live!.id, 'into the deploy that holds it');
  assert.ok((await store.branches('pvw')).branches.every((b) => b.name !== 'try/dark'));

  step('a pull request\'s preview takes over from its branch\'s');
  await git('checkout', '-q', 'try-dark');
  const o2 = await commit('other 2', 'Another two');
  await git('push', '-q', 'origin', 'try-dark', 'try-dark:refs/pull/3/head');
  fake.s.pulls.set('braven/app', [{ ...pr(3, o2), branch: 'try-dark' }]);
  sync = await store.syncPreviews('pvw');
  assert.ok(sync.deployed.includes('pvw-pr3'), JSON.stringify(sync));
  assert.ok(!(await store.list()).some((t) => t.name === other.name));
  graph = await store.deployGraph('pvw');
  assert.equal(graph.branches.filter((b) => b.name === 'try-dark').length, 1, 'on the same line');
  assert.equal(lane('try-dark').pr, 3);

  step('a pull request that is squashed is merged, not closed');
  fake.s.pulls.set('braven/app', [{ ...pr(3, o2), branch: 'try-dark', mergedAt: new Date().toISOString() }]);
  await store.syncPreviews('pvw');
  graph = await store.deployGraph('pvw');
  assert.equal(lane('try-dark').state, 'merged');

  step('a branch squashed through its pull request and deleted is merged; one only deleted is closed');
  const sq = await branchOff('squashed', 'sq', 'Squash me');
  await branchOff('dropped', 'dr', 'Drop me');
  extra.push('pvw-squashed', 'pvw-dropped', 'pvw-broken');
  await store.previewBranch('pvw', 'squashed', 'owner');
  await store.previewBranch('pvw', 'dropped', 'owner');
  fake.s.pulls.set('braven/app', [{ ...pr(4, sq), branch: 'squashed', mergedAt: new Date().toISOString() }]);
  await git('push', '-q', 'origin', ':squashed', ':dropped');
  assert.deepEqual((await store.syncPreviews('pvw')).removed.sort(), ['pvw-dropped', 'pvw-squashed']);
  graph = await store.deployGraph('pvw');
  assert.deepEqual([lane('squashed').state, lane('squashed').pr, lane('dropped').state], ['merged', 4, 'closed']);

  step('a first preview shows while it builds; one stopped while it waits to be updated stays stopped');
  extra.push('pvw-slow', 'pvw-gone');
  const until = async (what: string, ok: () => Promise<boolean>) => {
    for (let i = 0; !(await ok()); i++) {
      if (i > 200) throw new Error(`never: ${what}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  await branchOff('slow', 'slow 1', 'Slow');
  await branchOff('gone', 'gone 1', 'Gone');
  const first = store.previewBranch('pvw', 'slow', 'owner');
  await until('the first preview in the graph', async () => (graph = await store.deployGraph('pvw')).deploys.some((d) => d.branch === lane('slow')?.key && d.state === 'running'));
  await assert.rejects(store.previewBranch('pvw', 'slow', 'owner'), /already deploying/);
  await first;
  await store.previewBranch('pvw', 'gone', 'owner');
  await branchOff('slow', 'slow 2', 'Slower');
  await branchOff('gone', 'gone 2', 'Goner');
  const syncing = store.syncPreviews('pvw');
  await until('an update under way', async () => (await store.list()).some((x) => x.name === 'pvw-slow' && x.activity === 'deploying'));
  await store.stopBranchPreview('pvw', 'gone');
  assert.deepEqual((await syncing).deployed, ['pvw-slow']);
  assert.ok(!(await store.list()).some((x) => x.name === 'pvw-gone'), 'it did not come back');
  graph = await store.deployGraph('pvw');
  assert.equal(lane('gone').state, 'stopped');
  await store.stopBranchPreview('pvw', 'slow');

  step('a branch whose first preview fails is in the graph, tried again for a newer commit, and can be stopped');
  await git('checkout', '-q', '-B', 'broken', 'main');
  await writeFile(path.join(work, 'compose.yaml'), 'services:\n  web:\n    build: .\n');
  await writeFile(path.join(work, 'Dockerfile'), 'FROM busybox:1.36\nRUN exit 3\n');
  await commit('b1', 'Break it');
  await git('push', '-q', 'origin', 'broken');
  await assert.rejects(store.previewBranch('pvw', 'broken', 'owner'));
  graph = await store.deployGraph('pvw');
  const bad = graph.deploys.find((d) => d.branch === lane('broken').key)!;
  assert.deepEqual([bad.state, bad.can, lane('broken').byHand], ['failed', undefined, true]);
  await assert.rejects(store.publishBuild('pvw', bad.id), /build failed/);
  assert.deepEqual((await store.syncPreviews('pvw')).failed, {}, 'the same commit is not tried again');
  fake.s.down = true;
  await assert.rejects(store.syncPreviews('pvw'), /could not reach GitHub/);
  graph = await store.deployGraph('pvw');
  assert.equal(lane('broken').state, 'open');
  assert.ok(graph.deploys.length > 5, 'and the graph still draws');
  fake.s.down = false;
  await git('checkout', '-q', 'main', '--', 'compose.yaml');
  await git('rm', '-q', '-f', 'Dockerfile');
  await commit('b2', 'Mend it');
  await git('push', '-q', 'origin', 'broken');
  assert.deepEqual((await store.syncPreviews('pvw')).deployed, ['pvw-broken']);
  await store.stopBranchPreview('pvw', 'broken');
  graph = await store.deployGraph('pvw');
  assert.equal(lane('broken').state, 'stopped');
  await assert.rejects(store.stopBranchPreview('pvw', 'broken'), /no preview/);

  step('deleting the tub deletes its previews');
  await store.previewBranch('pvw', 'broken', 'owner');
  await store.remove('pvw');
  assert.deepEqual((await store.list()).map((t) => t.name), []);
  assert.deepEqual(await readdir(path.join(root, '.tubd', 'deploys')), [], 'and every log');
  console.log('ok');
} finally {
  for (const n of ['pvw-pr1', 'pvw-pr2', 'pvw-pr3', ...extra, 'pvw']) await store.remove(n).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
