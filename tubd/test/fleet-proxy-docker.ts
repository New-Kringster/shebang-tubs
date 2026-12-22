// A disposable Caddy, local CA and two real controllers. All TLS and DNS
// changes are confined to this test process. Nothing binds host web ports.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import dns from 'node:dns';
import { WebSocket } from 'ws';
import { run } from '../src/run.ts';
import { FleetProxy } from '../src/fleet-proxy.ts';
import { directCaddyConfig, CADDY_IMAGE } from '../src/proxies.ts';
import { tunnelPath } from '../src/fleet-tunnel.ts';
import type { TubStore } from '../src/store.ts';

const docker = (...args: string[]) => run('docker', args).then(out => out.trim());
const root = await mkdtemp(join(tmpdir(), 'web-fleet-'));
const dir = join(root, 'caddy', 'etc');
await mkdir(dir, { recursive: true });
const name = 'test-leader-proxy-' + process.pid;
const ip = await docker('network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}');
const owner = randomUUID(), member = randomUUID();
const domain = 'example.test';
const original = dns.lookup;
const defaults = getCACertificates('default');
let caddy = '';
// Resolve only the owned test names, as the Docker edge network and the
// user's wildcard DNS would. Never resolve them outside the lab.
dns.lookup = ((hostname: string, ...args: unknown[]) => {
  const address = hostname === 'tub-paper' ? '127.0.0.1'
    : hostname.endsWith('.' + domain) ? caddy : undefined;
  assert(address || hostname === ip || hostname === '127.0.0.1', 'unexpected name ' + hostname);
  return Reflect.apply(original, dns, [address || hostname, ...args]);
}) as typeof dns.lookup;
const keyFile = join(dir, 'key.pem'), certFile = join(dir, 'cert.pem');
await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=isolated-test',
  '-addext', 'subjectAltName=IP:' + ip + ',DNS:*.' + domain, '-out', certFile, '-keyout', keyFile]);
const key = await readFile(keyFile), cert = await readFile(certFile);
setDefaultCACertificates([...defaults, cert.toString()]);
const server = secureServer({ cert, key }, (_, reply) => reply.writeHead(404).end());
server.listen(0, ip);
await once(server, 'listening');
const addr = server.address();
assert(addr && typeof addr === 'object');
const endpoint = 'https://' + ip + ':' + addr.port;
const app = createServer(async (req, res) => {
  let size = 0;
  for await (const chunk of req) size += chunk.length;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ method: req.method, path: req.url, size }));
});
app.listen(0, '127.0.0.1');
await once(app, 'listening');
const appAddress = app.address();
assert(appAddress && typeof appAddress === 'object');
const publication = { name: 'paper', createdAt: '2026-06-01', domain: 'paper.local.test', port: appAddress.port };
let allowed = true, visible = true, ticket = '', active = '';
const store: Pick<TubStore, 'fleetApps' | 'fleetAddress'> = {
  fleetApps: async only => visible && (!only || only === 'paper') ? [publication] : [],
};
const controller = new FleetProxy({ dir: root, store, edge: {
  attachDashboard: async () => 'http://tubd-dashboard:7070',
  fleetDomain: async () => domain,
  fleetRoutes: async routes => {
    active = '';
    if (!routes.length) return;
    assert.equal(routes.length, 1);
    const { hostname, proof, socket } = routes[0];
    const config = directCaddyConfig([{ tub: '_fleet', hostname, paths: [], fleetProof: proof,
      upstream: 'unix//etc/tubd-caddy/' + socket }]) as any;
    config.apps.http.servers.tubs.automatic_https = { disable_certificates: true, disable_redirects: true };
    config.apps.http.servers.tubs.tls_connection_policies = [{}];
    config.apps.tls = { certificates: { load_files: [{ key: '/etc/tubd-caddy/key.pem', certificate: '/etc/tubd-caddy/cert.pem' }] } };
    await writeFile(join(dir, 'caddy.json'), JSON.stringify(config));
    if (!caddy) {
      await docker('run', '--name', name, '-d', '-v', dir + ':/etc/tubd-caddy:ro', CADDY_IMAGE,
        'caddy', 'run', '--config', '/etc/tubd-caddy/caddy.json');
      caddy = await docker('inspect', '-f', '{{.NetworkSettings.IPAddress}}', name);
    } else await docker('exec', name, 'caddy', 'reload', '--config', '/etc/tubd-caddy/caddy.json');
    active = 'https://' + hostname;
  },
}, address: () => endpoint, membership: () => ({ member, group: owner }),
authorized: async peer => allowed && peer === member,
authorize: async (route, appName) => ticket = await controller.host.issue(member, appName, route.server),
failed: () => { throw Error('unexpected failure'); } });
server.on('upgrade', (req, socket, head) => {
  void controller.host.accept(req, socket, head).then(ok => {
    if (!ok) socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
  });
});
async function until(predicate: () => boolean, label: string) {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await delay(100); }
  throw Error('timeout: ' + label);
}
try {
  await controller.init();
  controller.follow({ id: owner, name: 'studio', server: endpoint });
  await assert.rejects(controller.host.issue(randomUUID(), 'paper', endpoint));
  await assert.rejects(controller.host.issue(member, 'http://bad.test', endpoint));
  await assert.rejects(controller.change('private', true));
  await controller.change('paper', true);
  await controller.tick();
  await until(() => !!active, 'Caddy not ready');
  await delay(800);
  await controller.tick();
  const url = store.fleetAddress!('paper', publication.createdAt, publication.domain);
  assert.equal(url, active, 'TLS check before preferring this route');
  assert.equal(store.fleetAddress!('paper', 'another-install', publication.domain), undefined);
  const replay = new WebSocket(endpoint.replace('https:', 'wss:') + tunnelPath, { headers: { authorization: 'Tubs ' + ticket } });
  const [err] = await once(replay, 'error');
  assert.match(err.message, /403/);
  const response = await fetch(active + '/posts?id=5');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: '/posts?id=5', size: 0, method: 'GET' });
  const post = await fetch(active + '/upload', { method: 'POST', body: Buffer.alloc(3 * 1024 * 1024, 4) });
  assert.equal(post.status, 200);
  assert.deepEqual(await post.json(), { path: '/upload', size: 3145728, method: 'POST' });
  console.log('Caddy served a live HTTPS site and a 3 MiB upload. A second use of the ticket was rejected.');
  visible = false;
  await controller.tick();
  await until(() => !active, 'unpublished route not closed');
  assert.equal(store.fleetAddress!('paper', publication.createdAt, publication.domain), undefined);
  visible = true;
  await controller.tick();
  await until(() => !!active, 'republished route not ready');
  allowed = false;
  await controller.tick();
  await until(() => !active, 'revocation');
  await assert.rejects(controller.host.issue(member, 'paper', endpoint));
  await controller.change('paper', false);
  assert.equal((await controller.status()).apps[0].enabled, false);
  console.log('Unpublishing stopped traffic, then removal revoked the active member.');
} catch (e) {
  console.log((await docker('logs', '--tail', '5', name).catch(() => '')).slice(0, 900));
  throw e;
} finally {
  await controller.close();
  app.closeAllConnections();
  app.close();
  server.close();
  server.closeAllConnections();
  await docker('rm', '-f', '-v', name).catch(() => {});
  dns.lookup = original;
  setDefaultCACertificates(defaults);
  await rm(root, { recursive: true, force: true });
}
