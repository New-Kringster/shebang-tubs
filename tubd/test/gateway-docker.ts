// Run after building mesh/dist/shebang-mesh-linux-<arch>. Exercises real
// Docker namespaces, enrollment, DNS, isolation, and live route revocation.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { ClientBuilds, hubPublicRoutes } from '../../mesh/src/hub-routes.ts';
import { send, HttpError } from '../../mesh/src/http.ts';
import { run } from '../src/run.ts';
import { Subnets } from '../src/subnets.ts';
import { buildOverride } from '../src/override.ts';
import { enrollSidecar, joinedHead } from '../src/mesh-head.ts';
import { gatewayAttachment, keepGateway, removeGatewayLink } from '../src/mesh-gateway.ts';
import { Holds } from '../src/parts/hold.ts';

const root = await mkdtemp('/tmp/tubs-gateway-');
const docker = (args: string[]) => run('docker', args);
const subnets = new Subnets({ stateDir: root, docker, hostRoutes: async () => [] });
const ip = (await docker(['network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}'])).trim();
const account = { sub: 'test' };
const db = new DatabaseSync(':memory:');
const hub = new Hub(new JsonHubHost(), db, { ...HUB_DEFAULTS, publicUrl: 'http://' + ip, endpoint: ip + ':51820' });
await hub.agentHello(Buffer.alloc(32, 7).toString('base64'));
const api = createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, 'http://local');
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
// The gateway's image under a tag of this run's own, as if an older tubd had made it.
const older = 'shebang-tubs/gateway:' + root.split('-').pop()!.toLowerCase();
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
const ping = () =>
  compose('alpha', 'exec', '-T', 'app', 'ping', '-c1', '-W1', 'bravo.mesh.internal').then(
    () => true,
    () => false,
  );
try {
  for (const name of names) {
    const dir = root + '/' + name;
    await mkdir(dir);
    const { code } = await hub.createCode(account, { name, deviceType: 'tub' });
    await enrollSidecar({ server, code }, name, dir);
    const attach = await gatewayAttachment(root, name, server, subnets, []);
    await writeFile(dir + '/compose.yaml', 'services:\n  app:\n    image: alpine:3.22\n    command: sleep infinity\n');
    await writeFile(
      dir + '/override.yaml',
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
  for (let i = 0; i < 20 && !(await ping()); i++) await sleep(1000);
  assert.equal(hub.agentState().peers.length, 1);
  assert.equal(hub.agentState().peers[0]!.allowedIps.length, 2);
  assert(await ping(), 'local DNS and ping');
  assert.equal((await compose('alpha', 'exec', '-T', 'tubd-mesh', 'wg', 'show', 'interfaces')).trim(), '');
  const joined = joinedHead(server, '', async () => names.map((hostname) => ({ hostname, dir: root + '/' + hostname })));
  hub.agentReport({ peers: [{ publicKey: hub.agentState().peers[0]!.publicKey, lastHandshake: Math.floor(Date.now() / 1000) }] });
  const b = hub.view(account).nodes.find((n) => n.name === 'bravo')!;
  await hub.putNetwork(account, 'private', { isolated: true });
  await hub.patchNode(account, b.id, { network: 'private' });
  await sleep(5000);
  assert.equal(await ping(), false, 'isolation');
  const remote = (await joined.list()).nodes.find((n) => n.id === b.id)!;
  assert.equal(remote.network, 'private');
  assert.equal(remote.online, true);
  await hub.putNetwork(account, 'private', { isolated: false });
  await hub.addRule(account, { from: 'default', to: 'private', ports: ['icmp'] });
  await sleep(5000);
  assert(await ping(), 'new permission');
  await hub.putRules(account, []);
  await sleep(3500);
  assert.equal(await ping(), false, 'revocation');

  // A newer tubd keeps the running gateway until the owner agrees, and only then replaces it.
  await hub.addRule(account, { from: 'default', to: 'private', ports: ['icmp'] });
  const image = await keepGateway(root, server);
  await docker(['tag', image, older]);
  assert.equal(await keepGateway(root, server, undefined, { image: async () => older }), older);
  const holds = new Holds(root);
  const attach = () => gatewayAttachment(root, 'alpha', server, subnets, [], undefined, { holds });
  assert.equal((await attach()).image, older, 'the leaf follows the gateway that runs');
  assert.deepEqual(holds.list().map((h) => [h.from, h.to]), [[older, image]]);
  const gateway = holds.list()[0]!.container;
  const started = () => docker(['inspect', '-f', '{{.Id}} {{.State.StartedAt}}', gateway]);
  const before = await started();
  await attach();
  assert.equal(await started(), before, 'left running');
  await holds.approve('gateway', ['alpha']);
  assert.equal((await attach()).image, image);
  assert.notEqual(await started(), before);
  assert.deepEqual(holds.list(), []);
  let back = false;
  for (let i = 0; i < 20 && !back; i++) {
    await sleep(1000);
    back = await ping();
  }
  assert(back, 'the tubs meet again through the new gateway, without a restart');
  console.log('Gateway, Docker DNS, isolation, rule changes and holding the gateway passed');
} finally {
  for (const name of names) {
    await compose(name, 'down', '-t', '1').catch(() => {});
    await removeGatewayLink(root, name);
  }
  await docker(['rmi', older]).catch(() => {}); // only the tag: the image has its own name too
  api.close();
  db.close();
  await docker(['run', '--rm', '-v', root + ':/lab', 'alpine:3.22', 'sh', '-c', 'rm -rf /lab/* /lab/.gateway*']);
  await rm(root, { recursive: true, force: true });
}
