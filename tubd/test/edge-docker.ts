// Public addresses against real Docker, with a stand-in for the Cloudflare
// API: deploys examples/notes, makes it public, and checks that the edge
// network reaches it the way cloudflared would. Run: node test/edge-docker.ts
// (needs Docker, 7z and the notes example's images; takes a few minutes).
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cloudflare } from '../src/cloudflare.ts';
import { CloudflareLogin } from '../src/cloudflare-login.ts';
import { Edge } from '../src/edge.ts';
import { run } from '../src/run.ts';
import { TubStore } from '../src/store.ts';
import { fakeCloudflare, fakeLoginStore, originCertPem } from './fakes.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-edge-docker-'));
const cf = fakeCloudflare('token');
const loginStore = fakeLoginStore();
const edge = new Edge(path.join(root, '.tubd'), {
  cloudflare: (t) => new Cloudflare(t, cf.fetchFn),
  login: new CloudflareLogin({ fetch: loginStore.fetchFn as typeof fetch, storeUrl: 'https://store.example/' }),
});
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21200, 21299], edge });
const docker = (...args: string[]) => run('docker', args);
const step = (s: string) => console.log(`- ${s}`);
const fetchOnEdge = (url: string) =>
  docker('run', '--rm', '--network', edge.network, 'curlimages/curl:8.11.1', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '5', url).catch(
    (e: Error) => `failed: ${e.message.split('\n')[0]}`,
  );
const networksOf = async (container: string) =>
  Object.keys(JSON.parse(await docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', container)) as object);

try {
  await store.init();
  await edge.init();
  const zip = path.join(root, 'notes.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.', '-x!data', '-x!restore', '-x!.env', '-x!images'], { cwd: path.join(repo, 'examples', 'notes') });
  step('deploying notes');
  await store.deploy('notes', zip);
  const app = 'tub-notes-app-1';

  step('a private tub is not on an edge network');
  await assert.rejects(store.setDomain('notes'), /public addresses are off/);
  assert.deepEqual(await networksOf(app), ['tub-notes_default']);

  step('turning on public addresses starts cloudflared on the edge network');
  const st = await store.enableTunnel('example.com', 'token');
  assert.equal(st.enabled, true);
  const connector = (await docker('ps', '-a', '--filter', `network=${edge.network}`, '--format', '{{.Image}}')).trim();
  assert.equal(connector, 'cloudflare/cloudflared:2026.11.0');

  step('making notes public');
  const info = await store.setDomain('notes');
  assert.equal(info.publicUrl, 'https://notes.example.com');
  assert.deepEqual((await networksOf(app)).sort(), [edge.network, 'tub-notes_default'].sort());
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200', 'cloudflared can reach the tub');
  const env = await docker('inspect', '-f', '{{json .Config.Env}}', app);
  assert.ok(env.includes('TUB_PUBLIC_URL=https://notes.example.com'), 'the tub sees its public address');
  const [tunnelId] = [...cf.s.tunnels.keys()];
  assert.deepEqual(cf.s.ingress.get(tunnelId), [
    { hostname: 'notes.example.com', service: 'http://tub-notes:3000' },
    { service: 'http_status:404' },
  ]);
  assert.equal(cf.s.records.filter((r) => r.comment === 'shebang-tub:notes').length, 1);
  assert.match(await fetchOnEdge('http://tub-notes-rest-1:3000/'), /^failed/, 'only the public service is on the edge network');

  step('moving the address deletes the old record');
  await store.setDomain('notes', 'my-notes');
  assert.deepEqual(cf.s.records.filter((r) => r.comment === 'shebang-tub:notes').map((r) => r.name), ['my-notes.example.com']);

  step('a redeploy keeps the address');
  await store.deploy('notes', zip);
  assert.equal((await store.get('notes')).domain, 'my-notes.example.com');
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200');

  step('making it private takes it off the edge network');
  await store.clearDomain('notes');
  assert.deepEqual(await networksOf(app), ['tub-notes_default']);
  assert.equal(cf.s.records.filter((r) => r.comment).length, 0);
  assert.deepEqual(cf.s.ingress.get(tunnelId), [{ service: 'http_status:404' }]);

  step('turning off public addresses cleans up everything');
  await store.setDomain('notes');
  await store.disableTunnel();
  assert.equal(cf.s.tunnels.get(tunnelId)?.deleted, true);
  assert.equal(cf.s.records.filter((r) => r.comment).length, 0);
  assert.deepEqual(await networksOf(app), ['tub-notes_default']);
  assert.equal((await docker('network', 'ls', '-q', '--filter', `name=${edge.network}`)).trim(), '', 'the edge network is gone');
  assert.equal((await docker('ps', '-aq', '--filter', `label=tubd.instance`, '--filter', `name=${edge.network.replace('-edge', '-tunnel')}`)).trim(), '');

  step('Connect Cloudflare turns public addresses on by itself once the owner authorizes');
  const started = await store.tunnelLogin();
  assert.equal(started.login?.state, 'waiting');
  loginStore.authorize(started.login!.url!, originCertPem('token'));
  let on = await store.tunnelStatus();
  for (let i = 0; i < 60 && !on.enabled; i++) {
    await new Promise((r) => setTimeout(r, 500));
    on = await store.tunnelStatus();
  }
  assert.equal(on.enabled, true);
  assert.equal(on.via, 'login');
  assert.equal(on.domain, 'example.com');
  await store.setDomain('notes');
  assert.equal(await fetchOnEdge('http://tub-notes:3000/health'), '200');
  await store.disableTunnel();
  console.log('PASS');
} finally {
  await store.remove('notes').catch(() => undefined);
  await docker('rm', '-f', edge.network.replace('-edge', '-tunnel')).catch(() => undefined);
  await docker('network', 'rm', edge.network).catch(() => undefined);
  // Database files belong to the containers' users; delete them from a container.
  await docker('run', '--rm', '-v', `${root}:/x`, 'alpine:3', 'rm', '-rf', '/x/tubs').catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}
