// node test/sites-docker.ts needs Docker, 7z and the current sites image
// (or TUBD_SITES_DIR pointing at the contents of the tubd image's /opt/sites).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Checks } from '../src/check.ts';
import { setProjectPrefix } from '../src/override.ts';
import { run } from '../src/run.ts';
import { SharedSites } from '../src/shared-sites.ts';
import { TubStore } from '../src/store.ts';

const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-sites-'));
const instance = `sitecheck-${process.pid}`;
setProjectPrefix(`${instance}-`);
const sitesBin = process.env.TUBD_SITES_DIR;
const sharedSites = new SharedSites({ stateDir: path.join(root, '.tubd'), container: () => `${instance}-sites`, binDir: sitesBin });
const store = new TubStore({ dir: root, hostAddress: '127.0.0.1', portRange: [21700, 21739], sharedSites, sitesBin });
const checks = new Checks({
  instance,
  docker: (args) => run('docker', args),
  target: (name) => store.checkTarget(name),
  testLogin: async () => assert.fail('no sign-in required'),
});

async function deploy(name: string, files: Record<string, string>) {
  const dir = path.join(root, name);
  await mkdir(dir);
  for (const [file, content] of Object.entries(files)) await writeFile(path.join(dir, file), content);
  const zip = dir + '.zip';
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: dir });
  const tub = await store.deploy(name, zip, undefined, 'agent');
  const health = await store.waitHealthy(name, { timeoutMs: 30_000, settleMs: 1000 });
  assert.equal(health.state, 'healthy', health.logs ?? health.reason);
  return `http://127.0.0.1:${tub.port}`;
}

try {
  await store.init();
  await store.startSites();
  const url = await deploy('counter', {
    'wrangler.json': JSON.stringify({ main: 'worker.js', compatibility_date: '2026-11-01', kv_namespaces: [{ binding: 'KV', id: 'counter' }] }),
    '.env': 'TEST_BINDING=present\n',
    'worker.js': `export default { async fetch(request, env) {
      if (env.TEST_BINDING !== 'present') return new Response('no binding', { status: 500 });
      const n = Number(await env.KV.get('n')) + 1;
      await env.KV.put('n', String(n));
      return Response.json(n);
    } };`,
  });
  assert.equal(await (await fetch(url)).json(), 1);
  await store.stop('counter');
  await store.start('counter');
  assert.equal((await store.waitHealthy('counter', { settleMs: 1000 })).state, 'healthy');
  assert.equal(await (await fetch(url)).json(), 2);
  await store.redeploy('counter');
  assert.equal((await store.waitHealthy('counter', { settleMs: 1000 })).state, 'healthy');
  assert.equal(await (await fetch(url)).json(), 3, 'a fresh redeploy uses the local image and keeps KV');
  const generated = await readFile(path.join(store.tubsDir, 'counter', 'compose.yaml'), 'utf8');
  const carried = await deploy('carried', {
    'wrangler.json': JSON.stringify({ main: 'worker.js', compatibility_date: '2026-11-01' }),
    'worker.js': 'export default { fetch() { return new Response("moved") } }',
    'tub.yaml': 'name: carried\npublic: {service: app, port: 8080}\n',
    'compose.yaml': generated.replace(/^    user: .*\n/m, '').replace('--env-file', '--add-env'),
  });
  assert.equal(await (await fetch(carried)).text(), 'moved', 'the old generated site works on upload without .env');
  assert.equal(await readFile(path.join(store.tubsDir, 'carried', '.env'), 'utf8'), '');
  await deploy('bookshop', {
    'wrangler.json': '{"assets":{"directory":"."}}',
    'index.html': '<title>Bookshop</title><a href="/hours">Hours</a>',
    'hours.html': '<title>Hours</title>Open daily',
  });
  await store.redeploy('bookshop');
  assert.equal((await store.waitHealthy('bookshop', { settleMs: 1000 })).state, 'healthy');
  const report = await checks.run('bookshop', { paths: ['/', '/hours'] });
  assert.deepEqual(report.pages.map((p) => [p.title, p.status]), [['Bookshop', 200], ['Hours', 200]]);
  await store.stop('bookshop');
  await assert.rejects(store.checkTarget('bookshop'), /is stopped/);
  console.log('sites-docker: ok');
} finally {
  for (const name of ['counter', 'carried', 'bookshop']) await store.remove(name).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
