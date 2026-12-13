// The deploy pipeline against real Docker: a tub is built before its folder
// changes, so a broken build leaves the running version, its folder and its
// history as they were; and every deploy keeps a log of its steps and the
// build's own output. Run: node test/deploy-docker.ts (needs Docker, 7z and
// nginx:1.27-alpine; about half a minute).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TubError } from '../src/errors.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-deploy-docker-'));
setProjectPrefix('tubdtest-');
await mkdir(path.join(root, '.tubd'), { recursive: true });
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21950, 21969] });
const step = (s: string) => console.log(`- ${s}`);
const src = path.join(root, 'src');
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
const version = (text: string, extra = '') =>
  Promise.all([
    writeFile(path.join(src, 'Dockerfile'), `FROM nginx:1.27-alpine\nRUN echo building-${text}\n${extra}RUN echo '${text}' > /usr/share/nginx/html/index.html\n`),
  ]);

try {
  await store.init();
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: built\npublic: { service: web, port: 80 }\n');
  await writeFile(path.join(src, 'compose.yaml'), 'services:\n  web:\n    build: .\n');

  step('a deploy that builds, with its log');
  await version('v1');
  const first = await store.deploy('built', await zipOf(src), undefined, 'agent');
  assert.equal(await page(first.port!), 'v1');
  assert.deepEqual(first.built, ['web']);
  assert.ok(first.deploy, 'the result names its log');
  assert.equal(first.next, 'Only on the owner\'s network so far. To put it online: shebang-tubs domain built', 'a private tub says how to go online');
  const log1 = await store.deploys.get('built', first.deploy!);
  assert.equal(log1.ok, true);
  assert.equal(log1.by, 'agent');
  assert.match(log1.log, /Building web/);
  assert.match(log1.log, /building-v1/, "the build's own output");
  assert.match(log1.log, /Starting it/);
  assert.match(log1.log, /Done\n$/);

  step('a build that fails changes nothing');
  await version('v2', 'RUN echo about-to-fail && exit 3\n');
  const before = (await store.versions('built')).versions.length;
  await assert.rejects(store.deploy('built', await zipOf(src), undefined, 'agent'), (e: unknown) => e instanceof TubError && e.status === 422 && /the build failed, so nothing changed/.test(e.message));
  assert.equal(await page(first.port!), 'v1', 'the old version still answers');
  assert.match(await readFile(path.join(root, 'tubs', 'built', 'Dockerfile'), 'utf8'), /v1/, 'its folder holds the old code');
  assert.equal((await store.versions('built')).versions.length, before, 'no version recorded');
  const failed = await store.deploys.get('built', 'latest');
  assert.equal(failed.ok, false);
  assert.match(failed.error ?? '', /build failed/);
  assert.match(failed.log, /about-to-fail/, 'the failing step is in the log');
  assert.doesNotMatch(failed.log, /Taking a snapshot|Starting/, 'it stopped before changing anything');

  step('the next good deploy goes through, and the list shows all three');
  await version('v3');
  const third = await store.deploy('built', await zipOf(src), undefined, 'owner');
  assert.equal(await page(third.port!), 'v3');
  const list = await store.deploys.list('built');
  assert.deepEqual(list.map((d) => d.ok), [true, false, true]);
  assert.equal(list[0]!.version, third.version);

  step('deleting the tub forgets its deploys');
  await store.remove('built');
  assert.deepEqual(await store.deploys.list('built'), []);
  console.log('ok');
} finally {
  await run('docker', ['compose', '-p', 'tubdtest-built', 'down', '--rmi', 'local'], { cwd: root }).catch(() => undefined);
  await run('docker', ['run', '--rm', '-v', `${root}:/w`, 'alpine:3', 'sh', '-c', 'rm -rf /w/*']).catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
