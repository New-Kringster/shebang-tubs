// Run from tubd/ on Linux with Docker, 7z and the packaged Mesh client.
// Two disposable WireGuard heads on Docker's bridge, with no published
// ports or public DNS, exercise the real gateway and Compose handover.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { run } from '../src/run.ts';
import { Subnets } from '../src/subnets.ts';
import { setProjectPrefix } from '../src/override.ts';
import { MeshHead } from '../src/mesh-head.ts';
import { removeGatewayLink } from '../src/mesh-gateway.ts';
import { scopeFor } from '../src/mesh-switch.ts';
import { InstanceSettings } from '../src/instance.ts';
import { TubStore } from '../src/store.ts';
import { FleetRouting, type Routes } from '../src/fleet-routing.ts';
import { account, docker, MeshLab } from './mesh-lab.ts';

const root = await mkdtemp(join(tmpdir(), 'tubs-switch-'));
const prefix = 'fleet-test-' + process.pid + '-';
const lab = new MeshLab(prefix);
const subnets = new Subnets({ stateDir: join(root, '.tubd'), docker: args => docker(...args) });
const settings = new InstanceSettings(join(root, '.tubd'), 'kitchen');
const local = new MeshHead({ stateDir: join(root, '.tubd'), id: () => 'local', self: 'local', ownerName: () => 'test' });
const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [28450, 28469],
  subnets, instance: settings, meshHead: local, meshHub: true });
setProjectPrefix(prefix);
async function createHead(name: string) {
  const { mesh, hub, agent } = await lab.head(name);
  await hub.putNetwork(account, 'tubs', {});
  const code = async (host: string) => (await hub.createCode(account,
    { network: 'tubs', deviceType: 'tub', name: host.slice(0, 32), uses: 1, ttlMinutes: 2 })).code;
  return { id: name, name, mesh, hub, code, agent };
}
const directory = (server: string) => join(store.stateDir, 'mesh-' + scopeFor(server));
const online = async (server: string) => {
  const state = JSON.parse(await readFile(join(directory(server), 'paper', 'state.json'), 'utf8'));
  assert.equal(state.server, server);
  for (let i = 0; i < 60 && !(await store.meshInfo('paper')).online; i++) await delay(250);
  assert.equal((await store.meshInfo('paper')).online, true);
  assert.equal(await docker('exec', prefix + 'paper-app-1', 'wget', '-qO-', 'http://127.0.0.1:3000/'), 'hello');
};
try {
  console.log('Preparing two isolated WireGuard hubs');
  await lab.init();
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
  await store.setMesh('paper', true);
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
  for (const { mesh } of lab.heads) await removeGatewayLink(directory(mesh), 'paper').catch(() => {});
  await lab.close();
  await docker('run', '--rm', '-v', root + ':/lab', 'alpine:3.22', 'sh', '-c', 'rm -rf /lab/* /lab/.tubd');
  await rm(root, { recursive: true, force: true });
}
