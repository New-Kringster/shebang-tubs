// Code history, snapshots and following GitHub, against real Docker with a
// stand-in for GitHub (repositories are bare repos on disk, cloned over
// file://). Deploys a one-page nginx tub, publishes it to a new private
// repo, deploys a developer's push, snapshots and restores its data,
// reverts it, pushes an upload back to GitHub, checks deployment.yaml inside
// the container and what a template export leaves out. Run: node test/github-docker.ts
// (needs Docker, git, 7z and nginx:1.27-alpine; takes about a minute).
import assert from 'node:assert/strict';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../src/actions/catalog/index.ts';
import { CodeHost } from '../src/code-host.ts';
import { TubError } from '../src/errors.ts';
import type { GitHub } from '../src/modules/github/github.ts';
import github from '../src/modules/github/module.ts';
import { ModuleHost } from '../src/modules/host.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { POLL_MS, TubStore } from '../src/store.ts';
import { fakeGitHub } from './fakes.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-github-docker-'));
setProjectPrefix('tubdtest-');
const fake = fakeGitHub(path.join(root, 'github'));
await mkdir(path.join(root, 'github', 'braven'), { recursive: true });
await mkdir(path.join(root, '.tubd'), { recursive: true });
const code = new CodeHost({ following: () => store.following() });
const modules = new ModuleHost({ stateDir: path.join(root, '.tubd'), registry, services: { 'code-host': code, 'github-app': { api: fake.api, web: fake.web, fetch: fake.fetchFn } } });
const account = () => code.account as GitHub;
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21900, 21949], get github() { return code.account; } });
const step = (s: string) => console.log(`- ${s}`);
const src = path.join(root, 'src');
const work = path.join(root, 'work');
/** One Docker makes for ghback's image. */
let volume = '';
const git = (...args: string[]) => run('git', ['-C', work, ...args], { env: { GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@example.com' } });
const page = async (port: number) => {
  for (let i = 0; i < 50; i++) {
    const text = await fetch(`http://localhost:${port}/`).then((r) => r.text(), () => '');
    if (text) return text.trim();
    await new Promise((r) => setTimeout(r, 200));
  }
  return 'unreachable';
};
const zipOf = async (dir: string) => {
  const zip = path.join(root, `upload-${Date.now()}.zip`);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: dir });
  return zip;
};
const poll = () => store.pollSources(Date.now() + 2 * POLL_MS);
const remoteFile = (file: string) => run('git', ['--git-dir', path.join(root, 'github', 'braven', 'site.git'), 'show', `main:${file}`]).then((t) => t.trim());

try {
  await store.init();
  await modules.init([github]);
  await account().useToken(fake.s.token);

  step('deploying a tub from an upload');
  await mkdir(path.join(src, 'site'), { recursive: true });
  await mkdir(path.join(src, 'data'), { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: ghsite\npublic: { service: web, port: 80 }\n');
  await writeFile(
    path.join(src, 'compose.yaml'),
    'services:\n  web:\n    image: nginx:1.27-alpine\n    volumes:\n      - ./site:/usr/share/nginx/html:ro\n      - ./data:/data\n',
  );
  await writeFile(path.join(src, 'site', 'index.html'), 'v1\n');
  await writeFile(path.join(src, 'data', 'count'), '1\n');
  await writeFile(path.join(src, '.env'), 'SECRET=never-pushed\n');
  const first = await store.deploy('ghsite', await zipOf(src), undefined, 'agent');
  assert.equal(await page(first.port!), 'v1');
  assert.deepEqual((await store.versions('ghsite')).versions.map((v) => v.message), ['Deployed an upload']);

  step('deployment.yaml says where it runs, inside the container too; a move keeps the old place');
  const inside = () => run('docker', ['compose', '-p', 'tubdtest-ghsite', 'exec', '-T', 'web', 'cat', '/run/tub/deployment.yaml'], { cwd: path.join(root, 'tubs', 'ghsite') });
  assert.match(await inside(), new RegExp(`public_url: http://localhost:${first.port}`));
  assert.ok(!(await store.versions('ghsite')).versions[0]!.files.includes('deployment.yaml'), 'never in the history');
  await store.setExternal('ghsite', { url: 'https://site.example.org', via: 'Caddy' });
  const moved = await store.deployment('ghsite');
  assert.equal(moved.public_url, 'https://site.example.org');
  assert.equal(moved.previous?.public_url, `http://localhost:${first.port}`);
  assert.match(await inside(), /public_url: https:\/\/site\.example\.org/, 'the container was recreated with the new file');
  await store.clearExternal('ghsite', 'https://site.example.org');

  step('a template export is the code only');
  const tpl = await store.export('ghsite', { template: true });
  const listing = await run('7z', ['l', '-slt', tpl]);
  const names = [...listing.matchAll(/^Path = (.+)$/gm)].map((m) => m[1]!).slice(1);
  assert.ok(names.includes('tub.yaml') && names.includes('HOW-TO-RUN.md') && names.some((n) => n.startsWith('site')), names.join(', '));
  for (const gone of ['.env', 'deployment.yaml', 'data', 'restore']) assert.ok(!names.some((n) => n === gone || n.startsWith(`${gone}/`)), `${gone} left out`);
  await rm(tpl, { force: true });

  step('publishing it to a new private repository, in a folder of it');
  const repo = await account().createRepo('site');
  assert.equal(repo.private, true);
  const set = await store.setSource('ghsite', { repo: 'braven/site', dir: 'apps/site' }, 'agent');
  assert.match(set.published ?? '', /^[0-9a-f]{40}$/);
  assert.equal(await remoteFile('apps/site/site/index.html'), 'v1');
  const tree = await run('git', ['--git-dir', path.join(root, 'github', 'braven', 'site.git'), 'ls-tree', '-r', '--name-only', 'main']);
  assert.ok(!/\.env|data\//.test(tree), `no secrets or data on GitHub: ${tree}`);
  const author = await run('git', ['--git-dir', path.join(root, 'github', 'braven', 'site.git'), 'log', '-1', '--format=%an <%ae>', 'main']);
  assert.equal(author.trim(), 'braven <42+braven@users.noreply.github.com>');

  step('deploying a developer\'s push on the next check');
  await run('git', ['clone', '-q', `file://${root}/github/braven/site.git`, work]);
  await writeFile(path.join(work, 'apps', 'site', 'site', 'index.html'), 'v2\n');
  await writeFile(path.join(work, 'README.md'), 'outside the tub\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'Say v2');
  await git('push', '-q', 'origin', 'main');
  await poll();
  assert.equal(await page(first.port!), 'v2');
  let info = await store.get('ghsite');
  assert.equal(info.source?.sha, (await git('rev-parse', 'HEAD')).trim());
  assert.match((await store.versions('ghsite')).versions[0]!.message, /^Deployed braven\/site@[0-9a-f]{7}: Say v2$/);
  await poll();
  assert.equal((await store.versions('ghsite')).versions.length, 2, 'the same commit is not deployed twice');

  step('turned off, a push waits; turned on again, it is deployed at once');
  await modules.set('github', false);
  await writeFile(path.join(work, 'apps', 'site', 'site', 'more.html'), 'more\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'Add more');
  await git('push', '-q', 'origin', 'main');
  await poll();
  await assert.rejects(store.checkSource('ghsite', { force: true }), /GitHub is off/);
  assert.equal((await store.versions('ghsite')).versions.length, 2);
  assert.equal(await page(first.port!), 'v2', 'it keeps running');
  let caught: Promise<void> | undefined;
  code.attached = () => { caught = store.pollSources(Infinity); };
  await modules.set('github', true);
  await caught;
  info = await store.get('ghsite');
  assert.equal(info.source?.sha, (await git('rev-parse', 'HEAD')).trim());

  step('a snapshot, then its data put back');
  const snap = await store.snapshot('ghsite', { by: 'owner', note: 'before the experiment' });
  assert.equal(snap.code, info.version);
  await writeFile(path.join(root, 'tubs', 'ghsite', 'data', 'count'), '2\n');
  await writeFile(path.join(root, 'tubs', 'ghsite', '.env'), 'SECRET=changed\n');
  const restored = await store.restoreSnapshot('ghsite', snap.id, { by: 'owner' });
  assert.ok(restored.safety, 'a snapshot of the data before the restore');
  assert.equal(await readFile(path.join(root, 'tubs', 'ghsite', 'data', 'count'), 'utf8'), '1\n');
  assert.equal(await readFile(path.join(root, 'tubs', 'ghsite', '.env'), 'utf8'), 'SECRET=never-pushed\n');
  assert.equal(await page(first.port!), 'v2');

  step('reverting to the first version');
  const versions = (await store.versions('ghsite')).versions;
  const reverted = await store.revert('ghsite', versions.at(-1)!.short, 'owner');
  assert.ok(reverted.snapshot, 'a snapshot of the data first');
  assert.equal(await page(first.port!), 'v1');
  assert.match((await store.versions('ghsite')).versions[0]!.message, /^Reverted to [0-9a-f]{7} \(Deployed an upload\)$/);

  step('an upload to a tub that follows GitHub is pushed there');
  await writeFile(path.join(src, 'site', 'index.html'), 'v3\n');
  const up = await store.deploy('ghsite', await zipOf(src), undefined, 'agent');
  assert.match(up.pushed ?? '', /^[0-9a-f]{40}$/, JSON.stringify(up.warnings));
  assert.equal(await remoteFile('apps/site/site/index.html'), 'v3');
  assert.equal(await remoteFile('README.md'), 'outside the tub', 'the rest of the repository stays');
  await poll();
  assert.equal(await page(first.port!), 'v3', 'tubd does not redeploy its own push');

  step('a library that is a git repository deploys file by file');
  const lib = path.join(src, 'site', 'vendor', 'lib');
  await mkdir(lib, { recursive: true });
  await writeFile(path.join(lib, 'lib.js'), 'one\n');
  await run('git', ['init', '-q', lib]);
  // Settings no git can read: only its files count.
  await appendFile(path.join(lib, '.git', 'config'), '[broken\n');
  // A name git refuses: the version is made without it, and says so.
  await writeFile(path.join(lib, 'git~1'), 'x\n');
  await writeFile(path.join(lib, '.env'), 'KEY=x\n');
  const vendored = await store.deploy('ghsite', await zipOf(src), undefined, 'agent');
  assert.deepEqual(vendored.warnings.filter((w) => /history|pushed/.test(w.message)).map((w) => w.message), [
    'the tub\'s history has this version without site/vendor/lib/git~1, which could not be read or recorded',
    'the tub\'s history has this version without site/vendor/lib/.env, which may hold keys. Keep a copy: going back to this version removes it',
  ]);
  assert.equal(await remoteFile('apps/site/site/vendor/lib/lib.js'), 'one');
  await writeFile(path.join(lib, 'lib.js'), 'two\n');
  await store.deploy('ghsite', await zipOf(src), undefined, 'agent');
  assert.equal(await remoteFile('apps/site/site/vendor/lib/lib.js'), 'two');
  await store.revert('ghsite', vendored.version!, 'owner');
  assert.equal(await readFile(path.join(root, 'tubs', 'ghsite', 'site', 'vendor', 'lib', 'lib.js'), 'utf8'), 'one\n');
  await rm(path.join(src, 'site', 'vendor'), { recursive: true });
  await store.deploy('ghsite', await zipOf(src), undefined, 'agent');
  assert.equal(await page(first.port!), 'v3');

  step('an upload never overwrites a push tubd has not deployed');
  await git('pull', '-q', '--rebase', 'origin', 'main');
  await writeFile(path.join(work, 'apps', 'site', 'site', 'index.html'), 'v4\n');
  await git('commit', '-q', '-am', 'Say v4');
  await git('push', '-q', 'origin', 'main');
  await writeFile(path.join(src, 'site', 'index.html'), 'v5\n');
  const blocked = await store.deploy('ghsite', await zipOf(src), undefined, 'agent');
  assert.equal(blocked.pushed, undefined);
  assert.match(blocked.warnings.map((w) => w.message).join(), /has commits on main that tubd has not deployed/);
  assert.equal(await remoteFile('apps/site/site/index.html'), 'v4');
  await poll();
  assert.equal(await page(first.port!), 'v4');

  step('a commit outside the tub\'s folder, or with [skip cd], is not deployed');
  const count = async () => (await store.versions('ghsite')).versions.length;
  const had = await count();
  await writeFile(path.join(work, 'README.md'), 'still outside the tub\n');
  await git('commit', '-q', '-am', 'Only the readme');
  await git('push', '-q', 'origin', 'main');
  let checked = await store.checkSource('ghsite');
  assert.equal(checked.deployed, false);
  assert.match(checked.skipped ?? '', /the folder apps\/site is the same/);
  assert.equal((await store.get('ghsite')).source?.sha, (await git('rev-parse', 'HEAD')).trim(), 'the tub runs that commit too');
  await writeFile(path.join(work, 'apps', 'site', 'site', 'index.html'), 'v4 skipped\n');
  await git('commit', '-q', '-am', 'Not yet [skip cd]');
  await git('push', '-q', 'origin', 'main');
  checked = await store.checkSource('ghsite');
  assert.match(checked.skipped ?? '', /\[skip cd\]/);
  assert.equal(await count(), had);
  assert.equal(await page(first.port!), 'v4');

  step('with automatic deploys off, a commit waits until someone deploys it');
  await store.setSourceSettings('ghsite', { autoDeploy: false });
  await writeFile(path.join(work, 'apps', 'site', 'site', 'index.html'), 'v4 waiting\n');
  await git('commit', '-q', '-am', 'Waits');
  await git('push', '-q', 'origin', 'main');
  await poll();
  assert.equal(await page(first.port!), 'v4');
  assert.equal((await store.get('ghsite')).source?.pending?.sha, (await git('rev-parse', 'HEAD')).trim());
  checked = await store.checkSource('ghsite', { force: true, by: 'agent' });
  assert.equal(checked.deployed, true);
  assert.equal(await page(first.port!), 'v4 waiting');
  assert.equal((await store.get('ghsite')).source?.pending, undefined);
  await store.setSourceSettings('ghsite', { autoDeploy: true });

  step('a commit that is not a tub is remembered as failed, and the tub keeps running');
  // (Without tub.yaml it would still deploy, as a plain compose project: take compose.yaml away instead.)
  await git('rm', '-q', 'apps/site/compose.yaml');
  await git('commit', '-q', '-m', 'Break it');
  await git('push', '-q', 'origin', 'main');
  await poll();
  info = await store.get('ghsite');
  assert.match(info.source?.failed?.error ?? '', /no compose\.yaml/);
  assert.match(info.source?.failed?.error ?? '', /tub\.yaml.*--name ghsite/);
  assert.equal(await page(first.port!), 'v4 waiting');

  step('a folder with only a Dockerfile follows GitHub through a build pack, as chosen');
  await mkdir(path.join(work, 'apps', 'plain'), { recursive: true });
  await writeFile(path.join(work, 'apps', 'plain', 'Dockerfile'), 'FROM nginx:1.27-alpine\nRUN echo plain > /usr/share/nginx/html/index.html\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'A plain app');
  await git('push', '-q', 'origin', 'main');
  const plain = await store.setSource('ghplain', { repo: 'braven/site', dir: 'apps/plain', build: { pack: 'dockerfile', port: 80 } }, 'agent');
  assert.equal(await page(plain.deploy!.port!), 'plain');
  assert.deepEqual((await store.get('ghplain')).source?.build, { pack: 'dockerfile', port: 80 });
  assert.match(await readFile(path.join(root, 'tubs', 'ghplain', 'compose.yaml'), 'utf8'), /build pack: dockerfile/);

  step('somebody else\'s app stays theirs until the owner\'s repository really runs in its place');
  const stateFile = path.join(store.stateDir, 'state.json');
  const saved = async () => JSON.parse(await readFile(stateFile, 'utf8'));
  const theirs = await saved();
  assert.equal(theirs.tubs.ghplain.source.outside, false);
  theirs.tubs.ghplain.outside = true;
  // As before tubd asked GitHub: the next deploy finds out.
  delete theirs.tubs.ghplain.source.outside;
  await writeFile(stateFile, JSON.stringify(theirs));
  await writeFile(path.join(work, 'apps', 'plain', 'Dockerfile'), 'FROM nginx:1.27-alpine\nRUN exit 3\n');
  await git('commit', '-q', '-am', 'Break the plain app');
  await git('push', '-q', 'origin', 'main');
  await assert.rejects(store.checkSource('ghplain', { force: true }), /the build failed/);
  let kept = (await saved()).tubs.ghplain;
  assert.deepEqual([kept.outside, kept.source.outside], [true, false]);
  await writeFile(path.join(work, 'apps', 'plain', 'Dockerfile'), 'FROM nginx:1.27-alpine\nRUN echo mended > /usr/share/nginx/html/index.html\n');
  await git('commit', '-q', '-am', 'Mend the plain app');
  await git('push', '-q', 'origin', 'main');
  await store.checkSource('ghplain', { force: true });
  kept = (await saved()).tubs.ghplain;
  assert.deepEqual([kept.outside, kept.source.outside], [undefined, false]);

  step('a refused upload does not bring GitHub\'s version when its setup is answered');
  const asks = await saved();
  const need = [{ id: 'values', type: 'values', title: 'Settings', required: true, fields: [{ key: 'NEW', required: true }] }];
  asks.tubs.ghplain.setup = { seen: [], at: new Date().toISOString(), update: need };
  await writeFile(stateFile, JSON.stringify(asks));
  assert.equal((await store.answerSetup('ghplain', { step: 'values', state: 'done', answer: { NEW: 'x' } })).updates, false);
  asks.tubs.ghplain.setup = { seen: [], at: new Date().toISOString(), update: [{ ...need[0], fields: [{ key: 'NEWER', required: true }] }], source: true };
  await writeFile(stateFile, JSON.stringify(asks));
  assert.equal((await store.answerSetup('ghplain', { step: 'values', state: 'done', answer: { NEWER: 'x' } })).updates, true);
  for (let i = 0; i < 240 && (await saved()).tubs.ghplain.setup; i++) await new Promise((r) => setTimeout(r, 250));
  assert.equal((await saved()).tubs.ghplain.setup, undefined);
  await store.remove('ghplain');

  step('links in a repository work while they stay in the tub\'s folder, and are refused when they leave it');
  const links = path.join(work, 'apps', 'links');
  await mkdir(path.join(links, 'conf', 'html'), { recursive: true });
  await writeFile(path.join(links, 'tub.yaml'), 'name: ghlinks\npublic: { service: web, port: 80 }\n');
  await writeFile(path.join(links, 'compose.yaml'), 'services: { web: { image: "nginx:1.27-alpine", env_file: app.env, volumes: ["./pages:/usr/share/nginx/html:ro"] } }\n');
  await writeFile(path.join(links, 'conf', 'app.env'), 'A=1\n');
  await writeFile(path.join(links, 'conf', 'html', 'index.html'), 'linked\n');
  const link = async (name: string, to: string) => {
    await rm(path.join(links, name), { force: true });
    await symlink(to, path.join(links, name));
  };
  const pushLinks = async () => {
    await git('add', '-A');
    await git('commit', '-q', '-m', 'Links');
    await git('push', '-q', 'origin', 'main');
  };
  await link('app.env', 'conf/app.env');
  await link('pages', 'conf/html');
  // Nothing uses these here.
  await mkdir(path.join(links, 'images'));
  for (const name of ['Dockerfile', '.dockerignore', 'wrangler.json']) await link(name, `../../${name}`);
  await link('images/logo.png', '../../logo.png');
  await pushLinks();
  const linked = await store.setSource('ghlinks', { repo: 'braven/site', dir: 'apps/links' }, 'agent');
  assert.equal(await page(linked.deploy!.port!), 'linked');
  const refused = async () => {
    await pushLinks();
    const err = await store.checkSource('ghlinks', { force: true }).then(() => undefined, (e: unknown) => e);
    assert.ok(err instanceof TubError && err.status === 422, String(err));
    return err.issues!.map((i) => (i.service ? `${i.service}: ${i.message}` : i.message));
  };
  const leaves = 'is a link out of the tub folder, so it would not travel with the tub. Replace the link with the';
  const file = `${leaves} file itself`;
  const any = `${leaves} file or folder itself, or mount the other disk at that folder`;
  await link('pages', '../site/site');
  assert.deepEqual(await refused(), [`web: bind mount pages ${any}`]);
  await link('app.env', '../site/tub.yaml');
  assert.deepEqual(await refused(), [`web: env_file app.env ${any}`]);
  await link('.env', '../site/tub.yaml');
  assert.deepEqual(await refused(), [`.env ${file}`]);
  await rm(path.join(links, '.env'));
  await link('images/web.tar', '../../web.tar');
  assert.deepEqual(await refused(), [`images/web.tar ${file}`]);
  assert.equal(await page(linked.deploy!.port!), 'linked');
  await store.remove('ghlinks');

  step('a restore with its code that fails halfway ends with the tub as it was');
  const back = path.join(root, 'back');
  const version = async (html: string, more: string) => {
    await rm(back, { recursive: true, force: true });
    await mkdir(path.join(back, 'data'), { recursive: true });
    await writeFile(path.join(back, 'data', 'count'), 'first\n');
    await writeFile(path.join(back, 'tub.yaml'), 'name: ghback\npublic: { service: web, port: 80 }\n');
    await writeFile(path.join(back, 'Dockerfile'), `FROM nginx:1.27-alpine\nRUN echo ${html} > /usr/share/nginx/html/index.html\nVOLUME /kept\n`);
    await writeFile(path.join(back, 'compose.yaml'), `services:\n  web: { build: ., volumes: ["./data:/data"]${more}\n`);
    return store.deploy('ghback', await zipOf(back), undefined, 'agent');
  };
  const inBack = (file: string) => path.join(root, 'tubs', 'ghback', file);
  // The first one only starts when a check of its data passes.
  await version('one', `, depends_on: { check: { condition: service_completed_successfully } } }
  check: { image: "nginx:1.27-alpine", volumes: ["./data:/data"], command: ["test", "!", "-e", "/data/bad"] }
  side: { image: "nginx:1.27-alpine" }`);
  await writeFile(inBack('data/bad'), 'x\n');
  const bad = await store.snapshot('ghback', { by: 'owner' });
  await rm(inBack('data/bad'));
  await writeFile(inBack('data/count'), 'today\n');
  const two = await version('two', ' }');
  assert.equal(await page(two.port!), 'two');
  // Outside data/: in a volume its image asks for, and in the container itself.
  const web = (cmd: string) => run('docker', ['exec', 'tubdtest-ghback-web-1', 'sh', '-c', cmd]);
  await web('echo kept > /kept/x; echo own > /own');
  volume = (await run('docker', ['inspect', '--format', '{{range .Mounts}}{{if eq .Destination "/kept"}}{{.Name}}{{end}}{{end}}', 'tubdtest-ghback-web-1'])).trim();
  const whole = path.join(root, 'whole.zip');
  await copyFile(store.snapshots.zipOf('ghback', bad.id), whole);
  await truncate(store.snapshots.zipOf('ghback', bad.id), 100);
  await assert.rejects(store.restoreSnapshot('ghback', bad.id, { by: 'owner' }), /^Error: the restore failed, so ghback is back on the code and data it had: 7z x exited 2: /);
  assert.equal(await web('cat /kept/x /own'), 'kept\nown\n');
  await rename(whole, store.snapshots.zipOf('ghback', bad.id));
  const failed = await store.restoreSnapshot('ghback', bad.id, { code: true, by: 'owner' }).then(() => undefined, (e: Error) => e);
  assert.match(failed?.message ?? 'it went ahead', /^the restore failed, so ghback is back on the code and data it had: /);
  assert.equal(await page(two.port!), 'two');
  assert.equal(await readFile(inBack('data/count'), 'utf8'), 'today\n');
  assert.equal(await web('cat /kept/x'), 'kept\n');
  await assert.rejects(readFile(inBack('data/bad')));
  assert.equal((await store.versions('ghback')).version, two.version);
  assert.equal((await store.versions('ghback')).versions[0]!.sha, two.version);
  const services = await run('docker', ['ps', '-a', '--filter', 'label=com.docker.compose.project=tubdtest-ghback', '--format', '{{.Label "com.docker.compose.service"}} {{.State}}']);
  assert.equal(services.trim(), 'web running');
  // Its image has its name again: the next start runs the same thing.
  await store.stop('ghback');
  await store.start('ghback');
  assert.equal(await page(two.port!), 'two');
  await store.remove('ghback');

  step('deleting the tub deletes its history and snapshots');
  await store.remove('ghsite');
  assert.equal(store.history.has('ghsite'), false);
  assert.deepEqual(await store.snapshots.list('ghsite'), []);
  console.log('ok');
} finally {
  await store.remove('ghsite').catch(() => undefined);
  await store.remove('ghplain').catch(() => undefined);
  await store.remove('ghlinks').catch(() => undefined);
  await store.remove('ghback').catch(() => undefined);
  // Compose leaves one that went from a container to its replacement.
  if (volume) await run('docker', ['volume', 'rm', volume]).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
