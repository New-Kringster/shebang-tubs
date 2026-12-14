// Going back to a recent version needs no build: each deploy keeps its built
// images, tagged with its code, for the last few versions. Run: node
// test/images-docker.ts (needs Docker, 7z and busybox:1.36).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { builtImageName, setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-images-docker-'));
setProjectPrefix('tubdtest-');
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21850, 21859] });
const step = (s: string) => console.log(`- ${s}`);
const src = path.join(root, 'src');
const repo = builtImageName('imgy', 'web');
const tags = async () => (await run('docker', ['image', 'ls', '--format', '{{.Tag}}', repo])).split('\n').filter((t) => t.startsWith('tree-')).sort();
const page = async (port: number) => {
  for (let i = 0; i < 30; i++) {
    const t = await fetch(`http://localhost:${port}/`).then((r) => r.text(), () => undefined);
    if (t !== undefined) return t.trim();
    await new Promise((r) => setTimeout(r, 500));
  }
  return 'no answer';
};
const deploy = async (v: string) => {
  await writeFile(path.join(src, 'Dockerfile'), `FROM busybox:1.36\nRUN mkdir /w && echo ${v} > /w/index.html\nCMD ["httpd", "-f", "-p", "80", "-h", "/w"]\n`);
  const zip = path.join(root, `${v}.zip`);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  return store.deploy('imgy', zip, undefined, 'agent');
};

try {
  await store.init();
  await mkdir(src, { recursive: true });
  await writeFile(path.join(src, 'tub.yaml'), 'name: imgy\npublic: { service: web, port: 80 }\n');
  await writeFile(path.join(src, 'compose.yaml'), 'services:\n  web:\n    build: .\n');

  step('each deploy keeps its images');
  const v1 = await deploy('one');
  assert.deepEqual(v1.built, ['web']);
  await deploy('two');
  assert.equal((await tags()).length, 2);
  assert.equal(await page(v1.port!), 'two');

  step('going back to the first uses its image, without building');
  const back = await store.revert('imgy', v1.version!, 'agent');
  assert.deepEqual(back.built, [], 'nothing was built');
  assert.equal(await page(v1.port!), 'one');
  assert.equal((await tags()).length, 2, 'the revert has the same code as the first, so the same tag');

  step('only the last five versions keep theirs');
  for (const v of ['three', 'four', 'five', 'six', 'seven']) await deploy(v);
  const left = await tags();
  assert.ok(left.length <= 5, left.join(' '));
  const old = await store.revert('imgy', v1.version!, 'agent');
  assert.deepEqual(old.built, ['web'], 'too old: built again');
  assert.equal(await page(v1.port!), 'one');

  step('removing the tub removes them');
  await store.remove('imgy');
  assert.deepEqual(await tags(), []);
  console.log('ok');
} finally {
  await store.remove('imgy').catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
