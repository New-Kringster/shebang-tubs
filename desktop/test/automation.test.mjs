import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AccountStore } from '../src/account-store.mjs';
import { Notice } from '../src/common.mjs';
import { Fleet, FleetSessionExpired } from '../src/fleet.mjs';
import { LocalNode, localEndpoint, suggestedName } from '../src/local-node.mjs';

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-automation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function fixture(t, fn) {
  const s = createServer(fn);
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(() => { s.close(); s.closeAllConnections(); });
  return 'http://127.0.0.1:' + s.address().port;
}

test('resume uses the OS vault, revalidates the account and keeps a temporary outage separate from revocation', async t => {
  const dir = await directory(t);
  const account = { accessToken: 'fixture-original', subject: 'studio', label: 'old' };
  const controller = new AbortController();
  const storage = {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text',
    encryptString: () => assert.fail('Do not use Linux basic_text'),
  };
  let me = 'studio', status = 200;
  const origin = await fixture(t, (req, res) => {
    if (req.url.startsWith('/.well-known/')) {
      assert.equal(req.headers.authorization, undefined);
      return res.end(JSON.stringify({ issuer: origin, userinfo_endpoint: origin + '/me' }));
    }
    assert.equal(req.headers.authorization, 'Bearer fixture-original');
    res.writeHead(status).end(JSON.stringify({ sub: me, email: 'verified@example.test' }));
  });
  const vault = new AccountStore(dir, storage, origin, 'linux');
  assert.equal(vault.save(account, true), false);
  await assert.rejects(readFile(vault.path));
  // A test double for an OS keyring. No bearer is stored in the file.
  let blob;
  storage.getSelectedStorageBackend = () => 'gnome_libsecret';
  storage.encryptString = data => { blob = data; return Buffer.from('opaque'); };
  storage.decryptString = data => { assert.equal(data.toString(), 'opaque'); return blob; };
  assert(vault.save(account, true));
  assert.equal((await stat(vault.path)).mode & 0o777, 0o600);
  assert.equal((await readFile(vault.path, 'utf8')).includes(account.accessToken), false);
  assert.equal(await new AccountStore(dir, storage, origin + '/other').resume(controller.signal), undefined);
  status = 503;
  await assert.rejects(vault.resume(controller.signal));
  status = 200;
  assert.deepEqual(await vault.resume(controller.signal), {
    account: { ...account, label: 'verified@example.test' }, paused: true,
  });
  const defaultsSync = { enabled: true, base: { version: 1, advanced: true } };
  assert(vault.save(account, false, defaultsSync));
  assert.deepEqual((await vault.resume(controller.signal)).defaultsSync, defaultsSync);
  me = 'other';
  assert.equal(await vault.resume(controller.signal), undefined);
  await assert.rejects(readFile(vault.path));
  assert(vault.save(account, false));
  status = 401;
  assert.equal(await vault.resume(controller.signal), undefined);
  await assert.rejects(readFile(vault.path));
});

test('a missing or restricted Fleet directory drops remote controls without expiring a verified login', async t => {
  const id = 'i_' + 'b'.repeat(20);
  let status = 200;
  const origin = await fixture(t, (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer fixture');
    if (status === 404) return res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><!-- shebang-relay-offline -->');
    res.writeHead(status).end(JSON.stringify(req.url === '/v1/fleet'
      ? { instances: [{ id, name: 'studio', status: 'online' }] }
      : { tubs: [{ name: 'garden', state: 'running' }] }));
  });
  const fleet = new Fleet([], () => {}, async () => undefined, origin);
  const account = { accessToken: 'fixture' };
  const list = () => fleet.action({ id: 'portal-' + id, op: 'list' });
  for (const denial of [404, 403]) {
    await fleet.discover(account);
    await list();
    assert.equal(fleet.view()[0].tubs[0].name, 'garden');
    status = denial;
    await assert.rejects(fleet.discover(account), e => e instanceof Notice && !(e instanceof FleetSessionExpired));
    assert.deepEqual(fleet.view(), []);
    status = 200;
  }
  await fleet.discover(account);
  assert.equal(fleet.view()[0].tubs, undefined, 'stale controls do not reappear after recovery');
  await list();
  status = 401;
  await assert.rejects(fleet.action({ id: 'portal-' + id, op: 'stop', name: 'garden' }), FleetSessionExpired);
  assert.deepEqual(fleet.view(), []);
  await assert.rejects(fleet.discover(account), FleetSessionExpired);
  assert.deepEqual(fleet.view(), []);
});

test('an older directory read cannot restore revoked controls or a previous account', async t => {
  const remote = 'i_' + 'a'.repeat(20), row = 'portal-' + remote;
  const listing = JSON.stringify({ instances: [{ id: remote, status: 'online', name: 'studio' }] });
  let paused, release, code = 200;
  const origin = await fixture(t, async (req, res) => {
    if (req.url.endsWith('actions')) return res.writeHead(403).end();
    if (paused) { paused.resolve(); await release.promise; }
    res.writeHead(code).end(listing);
  });
  const fleet = new Fleet([], () => {}, async () => undefined, origin);
  const account = { accessToken: 'fixture' };
  assert.deepEqual([...(await fleet.discover(account)).keys()], [remote]);
  assert.equal(fleet.row(row).status, 'Online');
  code = 503;
  await assert.rejects(fleet.discover(account));
  assert.equal(fleet.row(row).status, 'Online');
  code = 200;
  paused = Promise.withResolvers();
  release = Promise.withResolvers();
  const read = fleet.discover(account);
  await paused.promise;
  await assert.rejects(fleet.action({ id: row, op: 'list' }));
  release.resolve();
  assert.equal(await read, undefined, 'a list that no longer counts confirms nothing');
  assert.equal(fleet.row(row).status, 'Disabled');
  paused = Promise.withResolvers();
  release = Promise.withResolvers();
  const old = fleet.discover(account);
  await paused.promise;
  fleet.clearRemote();
  release.resolve();
  await assert.rejects(old);
  assert.deepEqual(fleet.view(), []);
});

test('direct counts are read once per short window, never by running a remote action', async t => {
  const requests = [];
  let signedIn = false;
  const origin = await fixture(t, (req, res) => {
    assert.equal(req.method, 'GET');
    requests.push(req.url);
    if (req.url === '/v1/stats?machine=1')
      return res.end(JSON.stringify({ machine: { cpuPercent: 12, memory: { totalBytes: 8, availableBytes: 6 }, hostname: 'never expose' } }));
    res.end(JSON.stringify(req.url === '/v1/instance' ? { name: 'studio' } :
      [{ name: 'garden', services: [{ state: 'running' }], secret: 'never expose' }]));
  });
  const fleet = new Fleet([], () => {}, async () => signedIn ? 'tubd_session=ok' : undefined);
  const id = fleet.attach(origin);
  await fleet.refreshDirect(true);
  assert.deepEqual(requests, []);
  signedIn = true;
  await Promise.all([fleet.refreshDirect(true), fleet.refreshDirect(true)]);
  await fleet.refreshDirect(true);
  assert.deepEqual(requests, ['/v1/instance', '/v1/tubs', '/v1/stats?machine=1', '/v1/instance']);
  assert.deepEqual(fleet.row(id).glance, { cpu: 12, memory: { used: 2, total: 8 } });
  assert.deepEqual(fleet.row(id).tubs, [{ name: 'garden', state: 'running' }]);
  signedIn = false;
  await fleet.refreshDirect(true);
  assert.equal(fleet.row(id).tubs, undefined);
  assert.equal(fleet.row(id).status, 'Sign in');
});

test('a deployment and a visit to the dashboard invalidate just the affected count', async t => {
  let tubs = [], lists = 0, writes = 0;
  const origin = await fixture(t, (req, res) => {
    if (req.url === '/v1/instance') return res.end('{"name":"studio"}');
    if (req.url === '/v1/tubs' && req.method === 'GET') {
      lists++;
      return res.end(JSON.stringify(tubs));
    }
    if (req.url === '/v1/stats?machine=1') return res.end('{}');
    assert.equal(req.method, 'PUT');
    assert.equal(req.url, '/v1/tubs/garden');
    writes++;
    tubs = [{ name: 'garden', services: [{ state: 'running' }] }];
    req.resume();
    res.end('{}');
  });
  const fleet = new Fleet([], () => {}, async () => 'tubd_session=ok');
  const id = fleet.attach(origin);
  await fleet.refreshDirect(true);
  assert.deepEqual(fleet.row(id).tubs, []);
  await fleet.upload(id, 'garden', Buffer.from('test'));
  await fleet.refreshDirect(true);
  assert.deepEqual(fleet.row(id).tubs, [{ name: 'garden', state: 'running' }]);
  tubs = [];
  const inFlight = fleet.refreshDirect(false);
  fleet.invalidateList(id);
  await Promise.all([inFlight, fleet.refreshDirect(true), fleet.refreshDirect(true)]);
  assert.deepEqual(fleet.row(id).tubs, []);
  assert.equal(lists, 3);
  assert.equal(writes, 1);
});

test('an earlier list cannot restore stale controls after switching dashboards', async t => {
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  let lists = 0;
  const origin = await fixture(t, async (req, res) => {
    if (req.url === '/v1/instance') return res.end('{"name":"studio"}');
    if (req.url === '/v1/stats?machine=1') return res.end('{}');
    const n = ++lists;
    if (n === 2) {
      waiting.resolve();
      await release.promise;
    }
    res.end(JSON.stringify([{ name: n === 3 ? 'current' : 'earlier', state: 'running' }]));
  });
  const fleet = new Fleet([], () => {}, async () => 'tubd_session=ok');
  const id = fleet.attach(origin);
  await fleet.refreshDirect(true);
  assert.equal(fleet.row(id).tubs[0].name, 'earlier');
  fleet.invalidateList(id);
  assert.equal(fleet.row(id).tubs, undefined);
  const old = fleet.refreshDirect(true);
  await waiting.promise;
  fleet.invalidateList(id);
  const next = fleet.refreshDirect(true);
  release.resolve();
  await Promise.all([old, next]);
  assert.equal(fleet.row(id).tubs[0].name, 'current');
  assert.equal(lists, 3);
});

test('a waiting deployment rechecks the reviewed destination and a lost reply only triggers a read', async t => {
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  let probes = 0, writes = 0;
  const origin = await fixture(t, async (req, res) => {
    if (req.method === 'PUT') {
      writes++;
      req.resume();
      res.destroy();
      return;
    }
    if (req.url === '/v1/tubs') return res.end(writes ? '[{"name":"garden","state":"running"}]' : '[]');
    if (++probes === 2) {
      waiting.resolve();
      await release.promise;
    }
    res.end(JSON.stringify({ name: probes === 1 ? 'studio' : 'replacement' }));
  });
  const fleet = new Fleet([], () => {}, async () => 'tubd_session=ok');
  const id = fleet.attach(origin);
  await fleet.refreshDirect(true);
  const old = fleet.refreshDirect(false);
  await waiting.promise;
  const upload = fleet.upload(id, 'garden', Buffer.from('test'));
  release.resolve();
  await old;
  await assert.rejects(upload, /identity changed/);
  assert.equal(writes, 0);
  await assert.rejects(fleet.upload(id, 'garden', Buffer.from('new review')), /unconfirmed/);
  assert.equal(fleet.row(id).tubs, undefined);
  await fleet.refreshDirect(true);
  assert.equal(writes, 1);
  assert.equal(fleet.row(id).tubs[0].name, 'garden');
});

test('recognizes existing setup images only via local Docker metadata and rejects remote engines', async t => {
  const dir = await directory(t);
  await writeFile(join(dir, 'version'), 'a'.repeat(64));
  const endpoint = 'unix:///var/run/docker.sock';
  assert(localEndpoint(endpoint));
  assert(localEndpoint('npipe:////./pipe/docker_engine'));
  assert(localEndpoint('npipe:////./pipe/dockerDesktopLinuxEngine'));
  for (const host of ['ssh://studio', 'tcp://127.0.0.1:1234', 'unix://relative.sock', 'npipe:////server/pipe/docker_engine']) {
    const n = new LocalNode({ profile: dir, context: dir, env: { DOCKER_HOST: host }, cli: () => assert.fail() });
    await assert.rejects(n.check(), /local Linux/);
  }
  assert.equal(suggestedName('  Home_PC.local'), 'home-pc');
  let image = 'shebang-tubs/setup:' + 'a9_b'.repeat(5), host = '127.0.0.1';
  const cli = async args => {
    assert.deepEqual(args.slice(0, 2), ['--host', endpoint]);
    if (args[2] === 'info') return 'linux test';
    if (args[2] === 'ps') return 'a'.repeat(12);
    if (args[2] === 'container') return JSON.stringify({ State: { Running: true }, Config: { Image: image },
      NetworkSettings: { Ports: { '7070/tcp': [{ HostIp: host, HostPort: '7070' }] } } });
    assert.fail('Unexpected Docker mutation');
  };
  const node = new LocalNode({ profile: dir, context: dir, env: { DOCKER_HOST: endpoint }, cli });
  assert.equal((await node.check()).existing, 'http://127.0.0.1:7070');
  image = 'shebang-tubs/setup:foreign';
  assert.equal((await node.check()).existing, undefined);
  image = 'shebang-tubs/tubd:local';
  host = '192.168.1.20';
  assert.equal((await node.check()).existing, undefined);
  assert.equal(node.record, undefined);
});

test('the engine must be Docker Desktop to accept its rewritten socket mount', async t => {
  const dir = await directory(t);
  await writeFile(join(dir, 'version'), 'a'.repeat(64));
  const endpoint = 'unix:///Users/owner/.docker/run/docker.sock';
  let engine = 'linux local true';
  const node = new LocalNode({
    profile: dir, context: dir, env: { DOCKER_HOST: endpoint },
    cli: async args => {
      assert.deepEqual(args.slice(0, 4), ['--host', endpoint, 'info', '--format']);
      assert.match(args[4], /eq .OperatingSystem "Docker Desktop"/);
      return engine;
    },
  });
  const record = node.record = {
    endpoint, engine: 'local', key: '1'.repeat(20), image: 'sha256:' + 'a'.repeat(64),
    container: 'b'.repeat(64), directory: '/var/lib/docker/volumes/test/_data', port: 59220,
  };
  const proxy = '/run/host-services/docker.proxy.sock';
  const socket = { Type: 'bind', Source: proxy, Destination: '/var/run/docker.sock' };
  const volume = { Type: 'volume', Name: node.resource, Destination: record.directory };
  const port = { HostIp: '127.0.0.1', HostPort: String(record.port) };
  const container = {
    Id: record.container, Image: record.image,
    Config: { Labels: { 'pro.shebang.tubs.desktop': record.key } },
    HostConfig: { PortBindings: { '7070/tcp': [port] } }, Mounts: [volume, socket],
  };
  const reject = candidate => assert.throws(() => node.verify(candidate), /no longer matches/);
  reject(container);
  await node.connect();
  assert.equal(node.verify(container), container);
  for (const patch of [{ Source: '/tmp/docker.sock' }, { Destination: '/tmp/docker.sock' }, { Type: 'volume' }])
    reject({ ...container, Mounts: [volume, { ...socket, ...patch }] });
  reject({ ...container, Mounts: [{ ...volume, Name: 'other' }, socket] });
  reject({ ...container, Image: 'sha256:' + 'f'.repeat(64) });
  reject({ ...container, Id: 'c'.repeat(64) });
  reject({ ...container, Config: { Labels: {} } });
  port.HostIp = '0.0.0.0';
  reject(container);
  port.HostIp = '127.0.0.1';
  engine = 'linux local false';
  await node.connect();
  reject(container);
  socket.Source = '/var/run/docker.sock';
  assert.equal(node.verify(container), container);
  engine = 'linux other true';
  await assert.rejects(node.connect(), /no longer matches/);
});

