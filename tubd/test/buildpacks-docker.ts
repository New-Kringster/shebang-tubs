// Build packs against real Docker: a folder with a Dockerfile, one of plain
// files, and a Node app with neither, each deployed as a zip with no compose
// file, each answering on its port, each leaving compose.yaml in the tub.
// Run: TUBD_RAILPACK=<railpack CLI> node test/buildpacks-docker.ts
// (needs Docker, 7z, the buildx plugin when Docker has no containerd image
// store, and the network for the images; a few minutes the first time).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-packs-docker-'));
setProjectPrefix('tubdtest-');
await mkdir(path.join(root, '.tubd'), { recursive: true });
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21970, 21989] });
const step = (s: string) => console.log(`- ${s}`);
const page = async (port: number) => {
  for (let i = 0; i < 100; i++) {
    const text = await fetch(`http://localhost:${port}/`).then((r) => (r.ok ? r.text() : ''), () => '');
    if (text) return text.trim();
    await new Promise((r) => setTimeout(r, 200));
  }
  return 'unreachable';
};
const zipOf = async (files: Record<string, string>) => {
  const dir = await mkdtemp(path.join(root, 'src-'));
  for (const [f, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, f)), { recursive: true });
    await writeFile(path.join(dir, f), text);
  }
  const zip = path.join(root, `upload-${Date.now()}.zip`);
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: dir });
  return zip;
};
const made: string[] = [];

try {
  await store.init();

  step('a Dockerfile, on the port it EXPOSEs');
  const a = await store.deploy('pack-docker', await zipOf({ Dockerfile: 'FROM nginx:1.27-alpine\nEXPOSE 80\nRUN echo from-a-dockerfile > /usr/share/nginx/html/index.html\n' }), undefined, 'agent');
  made.push('pack-docker');
  assert.ok(a.warnings.some((w) => w.message.includes('no persistent volume')));
  assert.equal(await page(a.port!), 'from-a-dockerfile');
  assert.ok(existsSync(path.join(root, 'tubs', 'pack-docker', 'compose.yaml')), 'compose.yaml is in the tub');
  const logA = await store.deploys.get('pack-docker', a.deploy!);
  assert.match(logA.log, /Building it as its Dockerfile: it has a Dockerfile/);
  assert.match(logA.log, /It listens on 80/);

  step('plain files, served by Caddy, without the tub\'s secrets');
  const b = await store.deploy('pack-static', await zipOf({ 'public/index.html': 'from-plain-files', '.env': 'SECRET=1\n' }), undefined, 'agent');
  made.push('pack-static');
  assert.ok(!b.warnings.some((w) => w.message.includes('no persistent volume')));
  assert.equal(await page(b.port!), 'from-plain-files');
  const leaked = await fetch(`http://localhost:${b.port!}/.env`);
  assert.equal(leaked.status, 404, '.env is not served');

  step('a Node app with no Dockerfile, through Railpack');
  const c = await store.deploy(
    'pack-node',
    await zipOf({
      'package.json': '{"name":"pack-node","version":"1.0.0","scripts":{"start":"node server.js"}}',
      'server.js': "require('http').createServer((q, s) => s.end('from-railpack on ' + process.env.PORT)).listen(process.env.PORT)\n",
    }),
    undefined,
    'agent',
  );
  made.push('pack-node');
  assert.ok(c.warnings.some((w) => w.message.includes('no persistent volume')));
  assert.equal(await page(c.port!), 'from-railpack on 8080');
  const tub = path.join(root, 'tubs', 'pack-node');
  assert.ok(existsSync(path.join(tub, 'railpack-plan.json')), 'the plan is in the tub');
  assert.match(await readFile(path.join(tub, 'compose.yaml'), 'utf8'), /railpack-frontend/);
  const logC = await store.deploys.get('pack-node', c.deploy!);
  assert.match(logC.log, /Building it as a Railpack app: it has package\.json/);
  assert.match(logC.log, /Railpack found .*node/);

  step('a new version of it builds the same way');
  const c2 = await store.deploy(
    'pack-node',
    await zipOf({
      'package.json': '{"name":"pack-node","version":"1.0.1","scripts":{"start":"node server.js"}}',
      'server.js': "require('http').createServer((q, s) => s.end('v2 on ' + process.env.PORT)).listen(process.env.PORT)\n",
    }),
    undefined,
    'agent',
  );
  assert.equal(await page(c2.port!), 'v2 on 8080');

  step('a pack and port chosen for it');
  const d = await store.deploy('pack-port', await zipOf({ 'site/index.html': 'chosen' }), undefined, 'agent', { pack: 'static', root: 'site', port: 8088 });
  made.push('pack-port');
  assert.equal(await page(d.port!), 'chosen');
  console.log('ok');
} finally {
  for (const n of made) await store.remove(n).catch((e: Error) => console.error(`${n}: ${e.message}`));
  await run('docker', ['buildx', 'rm', 'tubdtest-builder']).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
