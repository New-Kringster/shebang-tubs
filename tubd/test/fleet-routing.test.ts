import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { mkdtemp, readFile, writeFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { health, healthyEnrollment, FleetRouting, type Routes } from '../src/fleet-routing.ts';
import { handshake, scopeFor, waitForHandshake, Departures } from '../src/mesh-switch.ts';

const primary = { id: 'primary', name: 'Studio', mesh: 'https://studio.test', proxy: 'https://studio.test' };
const secondary = { id: 'backup', name: 'Work', mesh: 'https://work.test', proxy: 'https://work.test' };
const cloud = { id: 'shebang', name: 'Shebang Mesh', mesh: 'https://services.shebang.pro' };
const members = [primary, secondary, cloud];

test('user services fail over independently, debounce outages and return to the preferred leader', async () => {
  const down = new Set<string>();
  const history: Routes[] = [];
  const check = async (service: string, address: string) => {
    assert.notEqual(address, cloud.mesh, 'only authenticated Connect can offer cloud fallback');
    return !down.has(address + service);
  };
  let enabled = true;
  const routing = new FleetRouting({ enabled: () => enabled, check, apply: async selection => { history.push(selection); } });
  const active = () => [routing.routes.mesh?.id, routing.routes.proxy?.id];
  await routing.update(members);
  assert.deepEqual(active(), ['primary', 'primary']);
  down.add(primary.mesh + 'mesh');
  await routing.refresh();
  assert.equal(history.length, 1);
  await routing.refresh();
  assert.deepEqual(active(), ['backup', 'primary']);
  down.add(secondary.mesh + 'mesh');
  down.add(primary.proxy + 'proxy');
  await routing.refresh();
  await routing.refresh();
  assert.deepEqual(active(), ['shebang', 'backup']);
  down.clear();
  await routing.refresh();
  assert.deepEqual(active(), ['shebang', 'backup']);
  await routing.refresh();
  assert.deepEqual(active(), ['primary', 'primary']);
  await routing.update([primary], primary.id);
  assert.deepEqual(active(), [undefined, undefined], 'never follow self');
  enabled = false;
  await routing.update(members);
  assert.deepEqual(active(), [undefined, undefined]);
  await routing.reset();
  assert.deepEqual(history.at(-1), {});
  routing.stop();
});

test('failed enrollments put just that head on cooldown, then retry automatically', async () => {
  let now = 100;
  const routing = new FleetRouting({ enabled: () => true, now: () => now, check: async () => true, apply: async () => {} });
  await routing.update(members);
  const route = routing.routes.mesh!;
  await assert.rejects(healthyEnrollment(route, async () => { throw Error('private details'); },
    () => routing.failed('mesh', route)), /Studio/);
  await routing.refresh();
  assert.equal(routing.routes.mesh?.id, secondary.id);
  assert.equal(routing.routes.proxy?.id, primary.id);
  now += 91000;
  await routing.refresh();
  await routing.refresh();
  assert.equal(routing.routes.mesh?.id, primary.id);
  await routing.update([cloud]);
  assert.equal(routing.routes.mesh?.id, cloud.id);
  await routing.update([]);
  assert.equal(routing.routes.mesh, undefined);
});

test('a late health result cannot restore a withdrawn provider', async () => {
  let ready!: () => void;
  const gate = new Promise<void>(resolve => { ready = resolve; });
  const history: Routes[] = [];
  const routing = new FleetRouting({ enabled: () => true, check: async () => { await gate; return true; },
    apply: async result => { history.push(result); } });
  const old = routing.update(members);
  const newer = routing.update([secondary]);
  ready();
  await Promise.all([old, newer]);
  assert.equal(history.length, 1);
  assert.equal(history[0].mesh?.id, secondary.id);
});

test('checks use fixed HTTPS paths, small versioned responses and no authority', async () => {
  for (const body of ['{}', 'unavailable', '{"version":1,"mesh":1}', '{"version":2,"mesh":true}', ' '.repeat(2000) + '{"version":1,"mesh":true}'])
    assert.equal(await health('mesh', primary.mesh, async () => new Response(body)), false);
  assert.equal(await health('mesh', 'http://leader.test', async () => { throw Error(); }), false);
  assert.equal(await health('mesh', primary.mesh, async (url, opts) => {
    assert.equal(url, primary.mesh + '/fleet/v1/health');
    assert.equal(opts?.redirect, 'error');
    assert.equal(opts?.credentials, 'omit');
    return Response.json({ version: 1, mesh: true });
  }), true);
});

test('stale live clients trigger standby, not disabled or stopped clients or one lost sample', async () => {
  const host = (data: object) => handshake({ updatedAt: 1000, lastHandshake: 999, ...data }, 1000);
  assert.equal(host({}), 'live');
  assert.equal(host({ lastHandshake: 812 }), 'stale');
  assert.equal(host({ node: { disabled: true } }), 'unknown');
  assert.equal(host({ updatedAt: 980 }), 'unknown');
  assert.equal(host({ controlStale: true }), 'stale');
  let now = 0, broken = true;
  const routing = new FleetRouting({ enabled: () => true, check: async () => true, now: () => now,
    usable: async route => !broken || route.id !== primary.id, apply: async () => {} });
  await routing.update(members);
  await routing.refresh();
  assert.equal(routing.routes.mesh?.id, primary.id);
  broken = false;
  await routing.refresh();
  broken = true;
  await routing.refresh();
  assert.equal(routing.routes.mesh?.id, primary.id);
  await routing.refresh();
  assert.equal(routing.routes.mesh?.id, secondary.id);
  assert.equal(routing.routes.proxy?.id, primary.id);
  now += 30000;
  await routing.refresh();
  await routing.refresh();
  assert.equal(routing.routes.mesh?.id, secondary.id);
  now += 70000;
  broken = false;
  await routing.refresh();
  await routing.refresh();
  assert.equal(routing.routes.mesh?.id, primary.id);
});

test('a replacement needs a recent real handshake and control response before commit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tubs-handshake-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const since = Date.now(), now = Math.floor(since / 1000);
  const status = async (data: object) => writeFile(join(root, 'status.json'), JSON.stringify(data));
  for (const extra of [{ lastHandshake: 0 }, { controlStale: true }, { updatedAt: now - 30 }, { updatedAt: now + 300 }]) {
    await status({ updatedAt: now, lastHandshake: now, ...extra });
    await assert.rejects(waitForHandshake(root, since, 0), /previous enrollment/);
  }
  await status({ updatedAt: now, lastHandshake: now - 2 });
  await waitForHandshake(root, since, 0);
  assert.notEqual(scopeFor(primary.mesh), scopeFor(secondary.mesh));
  assert.equal(scopeFor(primary.mesh + '/'), scopeFor(primary.mesh));
});

test('retiring an offline head persists only the exact departure token, and resumes after restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tubs-departure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'mesh-departures');
  const token = 'test-credential';
  const server = secondary.mesh;
  await writeFile(join(root, 'state.json'), JSON.stringify({ server, token, privateKey: 'never',
    config: { node: { id: 'test' } } }));
  const offline = new Departures(root, async () => { throw Error('unavailable'); });
  await offline.queue(root, primary.mesh);
  await assert.rejects(stat(dir));
  await offline.queue(root, server);
  await delay(20);
  const [entry] = await readdir(dir);
  assert.deepEqual(JSON.parse(await readFile(join(dir, entry), 'utf8')), { server, token });
  assert.equal((await stat(join(dir, entry))).mode & 0o777, 0o600);
  const retry = new Departures(root, async (url, options) => {
    assert.equal(url, server + '/hub/v1/node');
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer ' + token);
    assert.equal(options?.method, 'DELETE');
    assert.equal(options?.redirect, 'error');
    return new Response(null, { status: 410 });
  });
  await retry.sweep();
  assert.deepEqual(await readdir(dir), []);
});
