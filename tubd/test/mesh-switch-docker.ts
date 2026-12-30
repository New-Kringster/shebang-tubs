// Run from tubd/ on Linux with Docker, after building mesh/dist/shebang-mesh-linux-<arch>.
// A computer with systemd joins two throwaway heads for good. Its own user
// switches the tunnel off and on without being root (mesh/client/control.go),
// its owner moves it, and root takes it to the other head and away again.
import assert from 'node:assert/strict';
import { access, cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { account, docker, MeshLab } from './mesh-lab.ts';

const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
const client = resolve('../mesh/dist/shebang-mesh-linux-' + arch);
await access(client);
const prefix = 'mesh-switch-' + process.pid + '-';
const lab = new MeshLab(prefix);
const root = await mkdtemp(join(tmpdir(), 'mesh-switch-'));
const laptop = prefix + 'laptop', nas = prefix + 'nas', image = 'shebang-tubs/test-computer:' + process.pid;
const sudo = (...args: string[]) => docker('exec', laptop, ...args);
const as = (user: string, ...args: string[]) => docker('exec', '-u', user, laptop, ...args);
const socket = '/var/run/shebang-mesh/control.sock';
type View = { on: boolean; server: string; lastHandshake: number; node: { id: string; name: string; network: string; address: string } };
const view = async (): Promise<View> => JSON.parse(await as('1000', 'curl', '-sf', '--unix-socket', socket, 'http://mesh/'));
const turn = async (on: boolean): Promise<View> => JSON.parse(await as('1000', 'curl', '-sf', '--unix-socket', socket, '-X', 'PUT', '-d', JSON.stringify({ on }), 'http://mesh/'));
const refused = (work: Promise<unknown>) => work.then(() => false, () => true);
async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 20): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await delay(250)) {
    const got = await read().catch(() => undefined);
    if (got) return got;
  }
  throw Error('Waited too long: ' + what);
}
const connected = (server: string) => until('connected to ' + server, async () => {
  const v = await view();
  return v.on && v.server === server && v.lastHandshake > 0 && v;
});
const pings = (address: string) => sudo('ping', '-c1', '-W1', address).then(() => true, () => false);
const service = (key: string) => sudo('systemctl', 'show', 'shebang-mesh', '-P', key);
const exists = (path: string) => sudo('test', '-e', path).then(() => true, () => false);
try {
  await cp(client, join(root, 'shebang-mesh'));
  // Without udev, sysctl and the like: nothing here may reach the real computer.
  await writeFile(join(root, 'Dockerfile'), [
    'FROM debian:bookworm-slim',
    'RUN apt-get update -qq && apt-get install -yqq --no-install-recommends systemd iproute2 iputils-ping nftables curl >/dev/null \\',
    '  && systemctl mask systemd-sysctl systemd-modules-load systemd-udevd systemd-remount-fs systemd-logind getty.target dev-hugepages.mount sys-kernel-debug.mount sys-kernel-tracing.mount sys-fs-fuse-connections.mount \\',
    '  && useradd -u 1000 braven && useradd -u 1001 guest',
    'COPY shebang-mesh /usr/local/bin/shebang-mesh',
    'CMD ["/bin/sh", "-c", "mount -o remount,rw /sys/fs/cgroup && exec /lib/systemd/systemd"]',
  ].join('\n'));
  await Promise.all([lab.init(), docker('build', '-q', '-t', image, root)]);
  const [home, work] = await Promise.all([lab.head('home'), lab.head('work')]);
  await home.hub.putNetwork(account, 'guests', {});
  const code = async (head: typeof home, name: string, uses = 1) =>
    (await head.hub.createCode(account, { network: 'default', deviceType: 'external', name, uses, ttlMinutes: 5 })).code;
  await docker('run', '-d', '--name', laptop, '--hostname', 'laptop', '--cap-add', 'NET_ADMIN', '--cap-add', 'SYS_ADMIN',
    '--security-opt', 'apparmor=unconfined', '--security-opt', 'seccomp=unconfined', '--device', '/dev/net/tun',
    '--cgroupns', 'private', '--tmpfs', '/run', '--tmpfs', '/run/lock', '-e', 'container=docker', image);
  await docker('run', '-d', '--name', nas, '--cap-add', 'NET_ADMIN', '--device', '/dev/net/tun', '--entrypoint', 'shebang-mesh',
    image, 'up', '--code', await code(home, 'nas'), '--server', home.mesh, '--state', '/tmp/mesh');
  await until('systemd', async () => /running|degraded/.test(await sudo('sh', '-c', 'systemctl is-system-running || true')));
  const other = await until('the nas', async () => home.hub.view(account).nodes.find(n => n.name === 'nas' && n.online));

  await sudo('shebang-mesh', 'join', await code(home, 'laptop'), '--server', home.mesh, '--control', '1000');
  const joined = await connected(home.mesh);
  assert.equal(joined.node.name, 'laptop');
  await until('reach the nas', () => pings(other.address));
  assert(await refused(as('1001', 'curl', '-sf', '--unix-socket', socket, 'http://mesh/')), 'another user reached the switch');
  assert(await refused(as('1000', 'cat', '/var/lib/shebang-mesh/state.json')), 'its user can read the key');
  assert(await refused(as('1000', 'shebang-mesh', 'leave')), 'its user can take it off');
  console.log('Joined, and only its own user reaches the switch');

  const pid = await service('MainPID');
  assert.equal((await turn(false)).on, false);
  await until('the tunnel is gone', async () => !await sudo('ip', 'link', 'show', 'shm0').catch(() => ''));
  assert.equal(await pings(other.address), false);
  assert.equal((await until('the switch is back', view)).on, false);
  assert.equal(await service('MainPID'), pid);
  assert.equal(await service('NRestarts'), '0');
  assert.match(await sudo('shebang-mesh', 'status'), /switched off/);
  await sudo('systemctl', 'restart', 'shebang-mesh');
  assert.equal((await until('the switch after a restart', view)).on, false);
  assert.equal(await sudo('ip', 'link', 'show', 'shm0').catch(() => ''), '');
  console.log('Off means off, also after a restart');
  await turn(true);
  await connected(home.mesh);
  await until('reach the nas again', () => pings(other.address));
  console.log('On again');

  await home.hub.patchNode(account, joined.node.id, { network: 'guests' });
  const moved = await until('the new network', async () => { const v = await view(); return v.node.network === 'guests' && v; });
  assert.notEqual(moved.node.address, joined.node.address);
  await until('its new address', async () => (await sudo('ip', '-4', 'addr', 'show', 'shm0')).includes(moved.node.address + '/'));
  console.log('Its owner moved it to another network of the same head');

  assert(await refused(sudo('shebang-mesh', 'join', 'AAAA-BBBB-CCCC', '--server', work.mesh, '--replace')));
  assert.equal((await connected(home.mesh)).node.id, joined.node.id);
  await sudo('shebang-mesh', 'join', await code(work, 'laptop'), '--server', work.mesh, '--replace');
  const there = await connected(work.mesh);
  assert.equal(home.hub.view(account).nodes.some(n => n.id === joined.node.id), false, 'still at the first head');
  // The old tunnel hears that it was removed. That mustn't take the new one with it.
  await delay(2000);
  assert.equal((await connected(work.mesh)).node.id, there.node.id);
  assert.equal(await service('ActiveState'), 'active');
  console.log('Moved to the other head, still switched by the same user');

  await turn(false);
  await until('it waits', async () => /is switched off at this computer\.$/.test(await sudo('journalctl', '-u', 'shebang-mesh', '--no-pager', '-n', '1')));
  await work.hub.removeNode(account, there.node.id);
  await turn(true);
  await until('it removed itself', async () => !await exists('/etc/systemd/system/shebang-mesh.service') && !await exists(socket));
  console.log('Taken off at the head while it was off: gone once switched on');

  // A machine that joined without a switch, as every one did before, gets it later.
  await sudo('shebang-mesh', 'join', await code(home, 'laptop'), '--server', home.mesh);
  await until('online', async () => home.hub.view(account).nodes.some(n => n.name === 'laptop' && n.online));
  assert.equal(await exists(socket), false);
  await sudo('shebang-mesh', 'control', '1000');
  await connected(home.mesh);
  await sudo('shebang-mesh', 'leave');
  assert.equal(home.hub.view(account).nodes.some(n => n.name === 'laptop'), false);
  for (const path of [socket, '/var/lib/shebang-mesh', '/usr/local/bin/shebang-mesh', '/etc/systemd/system/shebang-mesh.service'])
    assert.equal(await exists(path), false, path + ' is left behind');
  console.log('The switch added later, and nothing left after leaving');
  console.log('PASS');
} catch (error) {
  console.log(await sudo('sh', '-c', 'journalctl -u shebang-mesh --no-pager -n 40; systemctl --failed --no-pager').catch(() => docker('logs', '--tail', '20', laptop)));
  throw error;
} finally {
  for (const name of [laptop, nas]) await docker('rm', '-f', '-v', name).catch(() => {});
  await lab.close();
  await docker('image', 'rm', image).catch(() => {});
  await rm(root, { recursive: true, force: true });
}
