// Real tubd workers with independent project prefixes. Only mesh IP routing is mapped to loopback.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { setProjectPrefix } from '../src/override.ts';
import { Fleet } from '../src/fleet.ts';
import { createHandler } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { InstanceSettings } from '../src/instance.ts';
import { TubStore } from '../src/store.ts';
import { WebAssets } from '../src/web.ts';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const image = process.env.TUBD_TEST_IMAGE;
if (!image) throw Error('set TUBD_TEST_IMAGE');
const root = await mkdtemp('/tmp/cluster-');
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const id = 'cl' + randomUUID().slice(0, 7);
setProjectPrefix(id + '0-');
const workers: string[] = [];
const routes = new Map<string, string>();
const settings = new InstanceSettings(root);
const store = new TubStore({ dir: root, instance: settings, hostAddress: 'localhost', portRange: [28000, 28040] });
await store.init();
await settings.init();
const auth = new Auth(store.stateDir);
await auth.init();
const token = await auth.setup('lab', randomUUID());
const fleet = new Fleet(store.stateDir, settings.uuid, (url, init) => {
  const u = new URL(String(url));
  const target = routes.get(u.origin);
  if (!target) throw Error('unexpected origin');
  return fetch(target + u.pathname, init);
});
await fleet.init();
const server = createServer(createHandler({
  auth, store, fleet, settings, web: await WebAssets.load('web'), downloads: new Downloads(),
  instance: { version: 'test', hostAddress: 'localhost', portRange: [28000, 28040] },
  onboarding: { done: true, finish: async () => {} },
}));
await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
async function api(path: string, method = 'GET', data?: object | string, expected = 200) {
  const res = await fetch(base + '/v1/' + path, { method, body: typeof data === 'string' ? data : JSON.stringify(data),
    headers: { cookie: 'tubd_session=' + token, 'x-tubd-csrf': '1', 'content-type': typeof data === 'string' ? 'application/octet-stream' : 'application/json' } });
  const json = await res.json();
  assert.equal(res.status, expected, json.error);
  return json;
}
try {
  for (const n of [1, 2]) {
    const name = id + n;
    const dir = root + '/' + name;
    workers.push(docker('run', '-d', '--name', name, '-p', '127.0.0.1::7070',
      '-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', dir + ':' + dir,
      '-e', 'TUBD_DIR=' + dir, '-e', 'TUBD_PROJECT_PREFIX=' + name + '-', '-e', 'TUBD_LIMITS=off',
      '-e', 'TUBD_DISKS=off', '-e', 'TUBD_SERVICES_URL=off', '-e', 'TUBD_DASHBOARD_LABEL=off', image));
    const addr = 'http://' + docker('port', name, '7070/tcp');
    const url = 'http://100.80.1.' + n + ':7070';
    routes.set(url, addr);
    for (let i = 0; i < 40; i++) {
      if (await fetch(addr + '/health').then(r => r.ok, () => false)) break;
      await wait(500);
    }
    const setup = await fetch(addr + '/v1/setup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' },
      body: JSON.stringify({ username: 'owner', password: randomUUID() }) });
    const pair = await fetch(addr + '/v1/fleet/pair', { method: 'POST', body: '{}', headers: {
      cookie: setup.headers.get('set-cookie')!.split(';')[0]!, 'x-tubd-csrf': '1', 'content-type': 'application/json' } });
    await api('fleet/workers', 'POST', { url, code: (await pair.json()).code });
  }
  const [a, b] = fleet.status().workers;
  const compose = 'services:\n  job:\n    image: ' + image + '\n    command: ["sleep", "600"]\n';
  const pool = 'cluster/services/demo';
  await api(pool + '?replicas=2&cpu=99999', 'PUT', compose, 409);
  assert.equal((await api(pool + '?replicas=2', 'PUT', compose)).members.length, 2);
  assert.equal((await api(pool)).members.filter((m: any) => m.healthy).length, 2);
  const target = (await api('cluster/services'))[0].members[0];
  const manage = (operation: string, extra = {}, status = 200) =>
    api('cluster/manage/demo/' + target.id, 'POST', { operation, createdAt: target.createdAt, minimum: 1, ...extra }, status);
  await manage('sleep', { createdAt: 'stale' }, 409);
  await manage('sleep', { minimum: 2 }, 409);
  await manage('sleep');
  assert.equal((await api(pool)).members.filter((m: any) => m.healthy).length, 1);
  await manage('heal', {}, 409);
  await manage('wake');
  await manage('quota', { limits: { mode: 'container', cpus: 0.5, memory: '256M' } });
  docker('stop', id + (target.id === a!.id ? 1 : 2) + '-demo-job-1');
  await manage('heal');
  assert.equal((await api(pool)).members.filter((m: any) => m.healthy).length, 2);
  console.log('PASS: drain minimum, deployment identity, standby, wake, quota and repair');
  const rolled = await api('cluster/roll/demo', 'PUT', compose.replace('600', '601'));
  assert.equal(rolled.updated.length, 2);
  const spare = rolled.updated[1] === a!.id ? 1 : 2;
  const spareName = id + spare + '-demo-job-1';
  const original = docker('inspect', '--format', '{{.Id}}', spareName);
  const broken = compose.replace('["sleep", "600"]', '["sh", "-c", "exit 1"]');
  const failure = await api('cluster/roll/demo', 'PUT', broken, 502);
  assert.match(failure.error, /Previous code restored, health: healthy/);
  assert.equal(docker('inspect', '--format', '{{.Id}}', spareName), original);
  assert.equal((await api(pool)).members.filter((m: any) => m.healthy).length, 2);
  assert.equal((await api('cluster/metrics')).sources.filter((s: any) => s.data?.machine).length, 3);
  for (const path of ['audit','metrics','backup','logs/demo']) {
    const res = await fetch(base + '/v1/cluster/' + path, { headers: { authorization: 'Bearer ' + auth.apiKey } });
    assert.equal(res.status, 403);
  }
  assert.equal((await api('cluster/logs/demo')).sources.filter((s: any) => s.data).length, 2);
  const audit = await api('cluster/audit');
  assert.equal(audit.sources.filter((s: any) => s.data?.receipts?.some((r: any) => r.summary.includes('roll'))).length, 2);
  docker('stop', '-t', '1', id + '1');
  assert.equal((await api(pool)).members.filter((m: any) => m.healthy).length, 1);
  await api('cluster/backup', 'GET', undefined, 503);
  await api('cluster/roll/demo', 'PUT', compose, 409);
  docker('start', id + '1');
  const restarted = 'http://' + docker('port', id + '1', '7070/tcp');
  routes.set(a!.url, restarted);
  for (let i = 0; i < 40; i++) {
    if (await fetch(restarted + '/health').then(r => r.ok, () => false)) break;
    await wait(500);
  }
  assert.equal((await api(pool)).members.filter((m: any) => m.healthy).length, 2);
  const tub = (w: string) => 'fleet/workers/' + w + '/tubs/cargo';
  await api(tub(a!.id), 'PUT', compose);
  docker('exec', id + '1', 'sh', '-c', 'mkdir -p "$TUBD_DIR/tubs/cargo/data"; echo transferred > "$TUBD_DIR/tubs/cargo/data/marker"');
  await api('cluster/move/cargo', 'POST', { source: a!.id, destination: b!.id, confirm: 'cargo' });
  assert.equal(docker('exec', id + '2', 'sh', '-c', 'cat "$TUBD_DIR/tubs/cargo/data/marker"'), 'transferred');
  assert.equal((await api(tub(a!.id), 'POST', { operation: 'get' })).result.services.some((s: any) => s.state === 'running'), false);
  assert.equal((await api(tub(b!.id), 'POST', { operation: 'get' })).result.meshWanted, false);
  const { token: key } = await api('cluster/storage/demo', 'POST', { confirm: 'demo' });
  const endpoint = base + '/v1/shared/demo/marker';
  const headers = { authorization: 'Bearer ' + key, 'if-none-match': '*' };
  assert.equal((await fetch(endpoint, { method: 'PUT', headers, body: 'shared' })).status, 204);
  assert.equal(await (await fetch(endpoint, { headers: { authorization: headers.authorization } })).text(), 'shared');
  const { backup, recover } = await import('../../cli/src/recovery.js');
  const dir = root + '/encrypted';
  const pass = randomUUID();
  const client = async (method: string, route: string, options?: { body?: Blob }) => {
    const res = await fetch(base + '/v1/cluster/' + route, { method, body: options?.body,
      headers: { cookie: 'tubd_session=' + token, 'x-tubd-csrf': '1', 'content-type': 'application/octet-stream' } });
    if (!res.ok) throw Error(route + ' ' + res.status + ' ' + (await res.text()).slice(0, 160));
    return res;
  };
  await backup(dir, pass, client);
  const report = await recover(dir, pass, client, undefined);
  assert.equal(report.items.length, 5);
  const cargo = report.items.find((i: any) => i.name === 'cargo' && i.host === b!.id);
  const selection = { index: cargo.index, target: 'local', confirm: 'cargo' };
  await recover(dir, pass, client, selection);
  assert.equal(docker('exec', id + '0-cargo-job-1', 'true'), '');
  await assert.rejects(recover(dir, pass, client, selection), /412/);
  await store.remove('cargo');
  console.log('PASS: rolling update, offline refusal, logs, audit, encrypted backup and fresh restore');
  await api(pool + '?confirm=demo', 'DELETE');
  await api('cluster/register/demo', 'POST', { workers: [a!.id, b!.id], confirm: 'demo' });
  assert.equal((await api(pool)).members.length, 2);
  console.log('PASS: rollback, unchanged spare, metrics, access controls, restored pool');
  console.log('PASS: capacity, replicas, worker outage, private data migration, shared objects, mesh opt-in');
} finally {
  server.close();
  for (const n of [0, 1, 2]) for (const name of ['demo','cargo']) {
    const project = id + n + '-' + name;
    for (const resource of ['container','network','volume']) {
      const ids = docker(resource, 'ls', ...(resource === 'container' ? ['-a'] : []), '-q', '--filter', 'label=com.docker.compose.project=' + project);
      if (ids) docker(resource, 'rm', ...(resource === 'container' ? ['-f'] : []), ...ids.split('\n'));
    }
  }
  if (workers.length) docker('rm', '-f', ...workers);
  docker('run', '--rm', '-v', root + ':/cleanup', image, 'sh', '-c', 'rm -rf /cleanup/' + id + '[12]');
  await rm(root, { recursive: true, force: true });
}
