// Run from tubd/ on Linux with Docker, 7z and the packaged Mesh client.
// Two disposable WireGuard heads on Docker's bridge, with no published
// ports or public DNS, exercise the real gateway and Compose handover.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { ClientBuilds, hubPublicRoutes, createHubAgentHandler } from '../../mesh/src/hub-routes.ts';
import { send, HttpError } from '../../mesh/src/http.ts';
import { run } from '../src/run.ts';
import { Subnets } from '../src/subnets.ts';
import { setProjectPrefix } from '../src/override.ts';
import { MeshHead, MESH_ROOT } from '../src/mesh-head.ts';
import { removeGatewayLink } from '../src/mesh-gateway.ts';
import { scopeFor } from '../src/mesh-switch.ts';
import { InstanceSettings } from '../src/instance.ts';
import { TubStore } from '../src/store.ts';
import { FleetRouting, type Routes } from '../src/fleet-routing.ts';

const root = await mkdtemp(join(tmpdir(), 'tubs-switch-'));
const prefix = 'fleet-test-' + process.pid + '-';
const docker = (...args: string[]) => run('docker', args).then(out => out.trim());
const ip = await docker('network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}');
const listeners: Server[] = [];
const agents: string[] = [];
const servers: string[] = [];
const databases: DatabaseSync[] = [];
const account = { sub: 'owner' };
const subnets = new Subnets({ stateDir: join(root, '.tubd'), docker: args => docker(...args) });
const settings = new InstanceSettings(join(root, '.tubd'), 'kitchen');
const local = new MeshHead({ stateDir: join(root, '.tubd'), id: () => 'local', self: 'local', ownerName: () => 'test' });
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [28450, 28469],
  subnets, instance: settings, meshHead: local, meshHub: true });
const image = 'shebang-tubs/test-head:' + process.pid;
setProjectPrefix(prefix);
async function listen(server: Server) {
  listeners.push(server);
  await new Promise<void>(r => server.listen(0, ip, r));
  const address = server.address();
  assert(address && typeof address === 'object');
  return 'http://' + ip + ':' + address.port;
}
async function createHead(name: string) {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  const state = new JsonHubHost();
  const hub = new Hub(state, db, { ...HUB_DEFAULTS, publicUrl: 'http://' + ip, endpoint: ip + ':51820' });
  await hub.init();
  const mesh = await listen(createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, 'http://local');
      if (!await hubPublicRoutes(hub, new ClientBuilds(root), req, res, url, req.method!)) send(res, 404, {});
    } catch (error) { send(res, error instanceof HttpError ? error.status : 500, { error: 'unavailable' }); }
  }));
  servers.push(mesh);
  const secret = randomBytes(32).toString('base64url');
  const admin = await listen(createServer(createHubAgentHandler(hub, secret)));
  const agent = prefix + name;
  agents.push(agent);
  await docker('run', '-d', '--name', agent, '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv4.ip_forward=1',
    '--sysctl', 'net.ipv4.conf.all.send_redirects=0', '--sysctl', 'net.netfilter.nf_conntrack_acct=1',
    '-e', 'HUB_CONTROL_URL=' + admin, '-e', 'HUB_AGENT_SECRET=' + secret, image);
  const address = await docker('inspect', '--format', '{{.NetworkSettings.IPAddress}}', agent);
  hub.cfg.endpoint = address + ':51820';
  for (let i = 0; i < 80 && !hub.view(account).ready; i++) await delay(250);
  assert(hub.view(account).ready, 'agent registered');
  await hub.putNetwork(account, 'tubs', {});
  const code = async (host: string) => (await hub.createCode(account,
    { network: 'tubs', deviceType: 'tub', name: host.slice(0, 32), uses: 1, ttlMinutes: 2 })).code;
  return { id: name, name, mesh, hub, code, agent };
}
const directory = (server: string) => join(store.stateDir, 'mesh-' + scopeFor(server));
const online = async (server: string) => {
  const state = JSON.parse(await readFile(join(directory(server), 'paper', 'state.json'), 'utf8'));
  assert.equal(state.server, server);
  assert.equal((await store.meshInfo('paper')).online, true);
  assert.equal(await docker('exec', prefix + 'paper-app-1', 'wget', '-qO-', 'http://127.0.0.1:3000/'), 'hello');
};
try {
  console.log('Preparing two isolated WireGuard hubs');
  await docker('build', '-q', '-t', image, '-f', join(MESH_ROOT, 'agent.Dockerfile'), MESH_ROOT);
  const first = await createHead('studio');
  const next = await createHead('workshop');
  await store.init();
  await settings.init();
  await settings.setRole('node');
  store.setFleetSource('direct');
  const src = join(root, 'source');
  await mkdir(src);
  await writeFile(join(src, 'compose.yaml'), [
    'services:', '  app:', '    image: node:22-alpine',
        '    command: ' + JSON.stringify(['node', '-e', "require('node:http').createServer((req,res)=>res.end('hello')).listen(3000,'0.0.0.0')"]),
    '    ports:', '      - "127.0.0.1:${APP_PORT:-8080}:3000"', '',
  ].join('\n'));
  await writeFile(join(src, 'tub.yaml'), 'name: paper\npublic:\n  service: app\n  port: 3000\n');
  const zip = join(root, 'paper.zip');
  await run('7z', ['a', '-tzip', '-bso0', '-bsp0', zip, '.'], { cwd: src });
  await store.deploy('paper', zip);
  let preferred = true;
  const apply = async ({ mesh }: Routes) => {
    const head = mesh && [first, next].find(h => h.id === mesh.id);
    await store.followMesh(head && { id: head.id, name: head.name, server: head.mesh, code: head.code,
      failed() { console.log('Gateway could not reach ' + head.name); } });
    const { errors } = store.meshStatus().sync;
    if (Object.keys(errors).length) console.log(errors);
  };
  const routing = new FleetRouting({ enabled: service => service === 'mesh', apply,
    usable: target => store.fleetLinkUsable(target.server),
    check: async (_, endpoint) => endpoint !== first.mesh || preferred });
  await routing.update([first, next]);
  await store.setInstanceMesh(true);
  await store.syncMesh();
  assert.deepEqual(store.meshStatus().sync.errors, {});
  await online(first.mesh);
  console.log('Fresh WireGuard handshake and running app on the primary');

  // Fail the new peer after it accepts the invitation, with control still
  // reachable. The existing node state and name must remain usable.
  const before = await docker('inspect', '-f', '{{.Id}} {{.State.StartedAt}}', prefix + 'paper-app-1');
  await docker('stop', '-t', '1', next.agent);
  preferred = false;
  await routing.refresh();
  await routing.refresh();
  assert.match(store.meshStatus().sync.errors.paper, /handshake/i);
  assert.equal(await docker('inspect', '-f', '{{.Id}} {{.State.StartedAt}}', prefix + 'paper-app-1'), before);
  await online(first.mesh);
  assert.equal(next.hub.view(account).nodes.length, 0, 'incomplete enrollment revoked');
  console.log('No handshake on replacement, original container kept serving without a restart');
  await docker('start', next.agent);
  await delay(2000);
  await store.syncMesh();
  assert.deepEqual(store.meshStatus().sync.errors, {});
  await online(next.mesh);
  console.log('Secondary accepted the app and completed the handover');

  await store.stop('paper');
  preferred = true;
  await routing.refresh();
  await routing.refresh();
  assert.equal(await docker('inspect', '-f', '{{.State.Running}}', prefix + 'paper-app-1'), 'false');
  console.log('A stopped app stays stopped while its preferred head recovers');
  await store.start('paper');
  await store.syncMesh();
  assert.deepEqual(store.meshStatus().sync.errors, {});
  await online(first.mesh);
  console.log('Started app returned to the primary');
  if (process.argv.includes('--outage')) {
    // Keep the HTTP API up and let a real WireGuard handshake expire.
    // This takes about three minutes without modifying the client clock.
    await docker('stop', '-t', '1', first.agent);
    console.log('Primary still responds to HTTP. Waiting for the last UDP handshake to age out.');
    for (let n = 0; n < 48 && await store.fleetLinkUsable(first.mesh); n++) await delay(5000);
    assert.equal(await store.fleetLinkUsable(first.mesh), false);
    await routing.refresh();
    assert.equal(routing.routes.mesh?.id, first.id);
    await routing.refresh();
    assert.equal(routing.routes.mesh?.id, next.id);
    await online(next.mesh);
    console.log('Healthy backup took over during a UDP-only outage');
  }
  await store.stop('paper');
  store.setFleetSource(undefined);
  await routing.reset();
  for (let i = 0; i < 100 && (await store.meshInfo('paper')).on; i++) await delay(250);
  assert.equal(store.meshOn, false);
  assert.equal((await store.meshInfo('paper')).on, false);
  assert.equal(await docker('inspect', '-f', '{{.State.Running}}', prefix + 'paper-app-1'), 'false');
  console.log('Leaving the fleet retired the enrollment without starting the stopped app');
  routing.stop();
} catch (error) {
  console.log(await docker('ps', '-a', '--filter', 'name=' + prefix, '--format', '{{.Names}} {{.Status}}'));
  for (const service of ['app', 'tubd-mesh']) {
    console.log(await docker('logs', '--tail', '6', prefix + 'paper-' + service + '-1').catch(() => 'No service log'));
  }
  throw error;
} finally {
  await store.remove('paper').catch(() => {});
  const ids = await docker('ps', '-aq', '--filter', 'label=com.docker.compose.project=' + prefix + 'paper');
  if (ids) await docker('rm', '-f', '-v', ...ids.split('\n')).catch(() => {});
  for (const server of servers) await removeGatewayLink(directory(server), 'paper').catch(() => {});
  for (const agent of agents) await docker('rm', '-f', '-v', agent).catch(() => {});
  for (const s of listeners) { s.close(); s.closeAllConnections(); }
  for (const db of databases) db.close();
  await docker('image', 'rm', image).catch(() => {});
  await docker('run', '--rm', '-v', root + ':/lab', 'alpine:3.22', 'sh', '-c', 'rm -rf /lab/* /lab/.tubd');
  await rm(root, { recursive: true, force: true });
}
