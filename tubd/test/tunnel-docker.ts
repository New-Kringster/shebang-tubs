// Run after building mesh/dist/shebang-mesh-linux-<arch>. Exercises real
// Docker namespaces, enrollment, DNS, isolation, and live route revocation.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { createHubAgentHandler, ClientBuilds, hubPublicRoutes } from '../../mesh/src/hub-routes.ts';
import { send, HttpError } from '../../mesh/src/http.ts';
import { randomUUID } from 'node:crypto';
import { run } from '../src/run.ts';
import { Subnets } from '../src/subnets.ts';
import { buildOverride } from '../src/override.ts';
import { enrollSidecar, joinedHead } from '../src/mesh-head.ts';
import { gatewayAttachment, removeGatewayLink } from '../src/mesh-gateway.ts';

const root = await mkdtemp('/tmp/tubs-gateway-');
const docker = (args: string[]) => run('docker', args);
const subnets = new Subnets({ stateDir: root, docker, hostRoutes: async () => [] });
const ip = (await docker(['network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}'])).trim();
const account = { sub: 'test' };
const db = new DatabaseSync(':memory:');
const cfg = { ...HUB_DEFAULTS, prefix: '198.18.0.0/15', publicUrl: 'http://' + ip, endpoint: ip + ':51820' };
const host = Object.assign(new JsonHubHost(), { connected: () => true });
const hub = new Hub(host, db, cfg);
const secret = randomUUID(),
  agent = createHubAgentHandler(hub, secret);
const head = 'lab-' + randomUUID();
const api = createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, 'http://local');
    if (url.pathname.startsWith('/agent/')) return agent(req, res);
    if (!['/hub/v1/join', '/hub/v1/gateway'].includes(url.pathname)) return send(res, 404, {});
    await hubPublicRoutes(hub, new ClientBuilds(root), req, res, url, req.method!);
  } catch (e) {
    send(res, e instanceof HttpError ? e.status : 500, { error: String(e) });
  }
});
await new Promise<void>((r) => api.listen(0, ip, r));
const addr = api.address();
assert(addr && typeof addr === 'object');
const server = 'http://' + ip + ':' + addr.port;
const names = ['alpha', 'bravo'];
const compose = (n: string, ...args: string[]) =>
  docker([
    'compose',
    '-p',
    root.split('/').pop()!.toLowerCase() + '-' + n,
    '-f',
    root + '/' + n + '/compose.yaml',
    '-f',
    root + '/' + n + '/override.yaml',
    ...args,
  ]);
const friend = { sub: 'friend' };
const ping = (from: string, to: string) =>
  compose(from, 'exec', '-T', 'app', 'ping', '-c1', '-W1', to).then(
    () => true,
    () => false,
  );
try {
  await docker([
    'run',
    '-d',
    '--name',
    head,
    '--cap-add',
    'NET_ADMIN',
    '--sysctl',
    'net.ipv4.ip_forward=1',
    '--sysctl',
    'net.ipv4.conf.all.send_redirects=0',
    '--sysctl',
    'net.netfilter.nf_conntrack_acct=1',
    '-e',
    'HUB_CONTROL_URL=' + server,
    '-e',
    'HUB_AGENT_SECRET=' + secret,
    'shebang-hub:0.5.0',
  ]);
  cfg.endpoint =
    (await docker(['inspect', '--format', '{{.NetworkSettings.Networks.bridge.IPAddress}}', head])).trim() + ':51820';
  for (let i = 0; i < 15 && !host.view.hub.hubKey; i++) await sleep(1000);
  for (const name of names) {
    const dir = root + '/' + name + '/' + name;
    await mkdir(dir, { recursive: true });
    const { code } = await hub.createCode(name === 'alpha' ? account : friend, { name, deviceType: 'tub' });
    await enrollSidecar({ server, code }, name, dir);
    const attach = await gatewayAttachment(root + '/' + name, name, server, subnets, []);
    await writeFile(
      root + '/' + name + '/compose.yaml',
      'services:\n  app:\n    image: alpine:3.22\n    command: sleep infinity\n',
    );
    await writeFile(
      root + '/' + name + '/override.yaml',
      buildOverride(name, new Map(), [], undefined, undefined, {
        service: 'app',
        hostname: name,
        loginServer: server,
        stateDir: dir,
        networks: [],
        hub: attach,
      }),
    );
    await compose(name, 'up', '-d');
  }
  for (const n of names) await compose(n, 'exec', '-T', 'tubd-mesh', 'ip', 'route', 'replace', 'blackhole', cfg.prefix);
  const a = hub.view(account).nodes[0]!,
    b = hub.view(friend).nodes[0]!;
  const { id, code } = await hub.tunnel(account, { op: 'create', name: 'pair' });
  await hub.tunnel(friend, { op: 'join', code });
  await hub.tunnel(account, { op: 'attach', id, target: 'net:default' });
  await hub.tunnel(friend, { op: 'attach', id, target: 'node:' + b.id });
  await sleep(3500);
  assert.equal(await ping('alpha', b.address), false, 'closed initially');
  await hub.tunnel(friend, { op: 'rules', id, ports: ['icmp'] });
  for (let i = 0; i < 12 && !(await ping('alpha', b.address)); i++) await sleep(1000);
  assert(await ping('alpha', b.address), 'incoming rule');
  assert.equal(await ping('bravo', a.address), false, 'reverse direction blocked');
  await hub.tunnel(account, { op: 'remove', id });
  await sleep(4500);
  assert.equal(await ping('alpha', b.address), false, 'revoked');
  console.log('Two accounts, two gateways, network to device, one-way ICMP and removal passed.');
} catch (e) {
  console.log((await docker(['logs', head])).slice(-900));
  throw e;
} finally {
  await docker(['rm', '-fv', head]).catch(() => {});
  for (const name of names) {
    await compose(name, 'down', '-t', '1').catch(() => {});
    await removeGatewayLink(root + '/' + name, name);
  }
  api.closeAllConnections();
  api.close();
  db.close();
  await docker(['run', '--rm', '-v', root + ':/lab', 'alpine:3.22', 'sh', '-c', 'rm -rf /lab/* /lab/.gateway*']);
  await rm(root, { recursive: true, force: true });
}
