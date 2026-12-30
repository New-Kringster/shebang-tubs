// Run from tubd/ on Linux with Docker, after building mesh/dist/shebang-mesh-linux-<arch>.
// A computer with systemd joins two throwaway heads for good. Its own user
// switches the tunnel off and on without being root (mesh/client/control.go),
// its owner moves it, and root takes it to the other head and away again.
// With MESH_OLD_CLIENT=<shebang-mesh 0.1.0> it also moves a computer that
// still runs that one, which doesn't know that it can be moved.
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { account, docker, MeshLab } from './mesh-lab.ts';

const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
const client = resolve('../mesh/dist/shebang-mesh-linux-' + arch);
await access(client);
const prefix = 'mesh-switch-' + process.pid + '-';
const lab = new MeshLab(prefix);
const laptop = prefix + 'laptop';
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
  await Promise.all([lab.init(), lab.computerWith(client)]);
  const [home, work] = await Promise.all([lab.head('home'), lab.head('work')]);
  await home.hub.putNetwork(account, 'guests', {});
  const code = async (head: typeof home, name: string, uses = 1) =>
    (await head.hub.createCode(account, { network: 'default', deviceType: 'external', name, uses, ttlMinutes: 5 })).code;
  await Promise.all([lab.computer('laptop', client), lab.device('nas', client, home, await code(home, 'nas'))]);
  const other = await until('the nas', async () => home.hub.view(account).nodes.find(n => n.name === 'nas' && n.online));

  await sudo('shebang-mesh', 'join', await code(home, 'laptop'), '--server', home.mesh, '--control', '1000');
  let joined = await connected(home.mesh);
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

  // Moved while it was off: it says where it is as soon as it is back.
  await turn(false);
  await until('it is off', async () => !await sudo('ip', 'link', 'show', 'shm0').catch(() => ''));
  await home.hub.patchNode(account, joined.node.id, { network: 'default' });
  await turn(true);
  await until('its network', async () => { const v = await view(); return v.lastHandshake > 0 && v.node.network === 'default'; });

  // The new program can't be put in place: the tunnel goes on as it was.
  await docker('cp', client, laptop + ':/opt/new-mesh');
  await sudo('mkdir', '-p', '/usr/local/bin/shebang-mesh.new/full');
  assert(await refused(sudo('/opt/new-mesh', 'control', '1000')));
  await connected(home.mesh);
  assert(await refused(sudo('/opt/new-mesh', 'join', await code(work, 'laptop'), '--server', work.mesh, '--replace')));
  await connected(work.mesh);
  await sudo('rm', '-r', '/usr/local/bin/shebang-mesh.new');
  await sudo('shebang-mesh', 'join', await code(home, 'laptop'), '--server', home.mesh, '--replace');
  joined = await connected(home.mesh);
  console.log('Moved while it was off, and still up after a change that failed');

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

  // Run by hand, without a service. It has the same switch, and makes room when it is moved.
  await docker('cp', client, laptop + ':/usr/local/bin/shebang-mesh');
  await docker('exec', '-d', laptop, 'shebang-mesh', 'join', await code(home, 'laptop'), '--server', home.mesh, '--foreground', '--control', '1000');
  const hand = await connected(home.mesh);
  await turn(false);
  await until('it is off', async () => !await sudo('ip', 'link', 'show', 'shm0').catch(() => ''));
  assert.equal((await until('the switch is back', view)).on, false);
  await turn(true);
  assert.equal((await connected(home.mesh)).node.id, hand.node.id);
  // Without a service manager nothing could start it again, so it isn't stopped either.
  const byHand = async () => (await sudo('pgrep', 'shebang-mesh')).trim();
  const first = await byHand();
  assert(await refused(sudo('unshare', '-m', 'sh', '-c', 'mount -t tmpfs none /run/systemd && shebang-mesh control 1001')));
  assert.equal(await byHand(), first, 'it was stopped');
  // A move that can't be saved: the tunnel comes back, without the terminal it had.
  await sudo('mkdir', '/var/lib/shebang-mesh/state.json.tmp');
  assert(await refused(sudo('shebang-mesh', 'join', await code(work, 'laptop'), '--server', work.mesh, '--replace')));
  await sudo('rmdir', '/var/lib/shebang-mesh/state.json.tmp');
  assert.equal((await connected(home.mesh)).node.id, hand.node.id);
  assert.notEqual(await byHand(), first, 'it never stopped');
  await sudo('shebang-mesh', 'join', await code(work, 'laptop'), '--server', work.mesh, '--replace');
  await connected(work.mesh);
  assert.equal((await sudo('pgrep', '-c', 'shebang-mesh')).trim(), '1', 'the one run by hand is still there');
  await sudo('shebang-mesh', 'leave');
  console.log('The same for one that is run by hand');

  if (process.env.MESH_OLD_CLIENT) for (let round = 1; round <= 5; round++) {
    await docker('cp', resolve(process.env.MESH_OLD_CLIENT), laptop + ':/usr/local/bin/shebang-mesh');
    await sudo('shebang-mesh', 'join', await code(home, 'laptop'), '--server', home.mesh);
    await until('online with the old program', async () => home.hub.view(account).nodes.some(n => n.name === 'laptop' && n.online));
    await sudo('/opt/new-mesh', 'join', await code(work, 'laptop'), '--server', work.mesh, '--replace', '--control', '1000');
    await connected(work.mesh);
    await delay(1500);
    await connected(work.mesh);
    assert.equal(await service('ActiveState'), 'active');
    assert.equal(home.hub.view(account).nodes.some(n => n.name === 'laptop'), false);
    await sudo('shebang-mesh', 'leave');
    assert.equal(await exists('/var/lib/shebang-mesh'), false);
    console.log('Moved from the old program, round ' + round);
  }
  console.log('PASS');
} catch (error) {
  console.log(await sudo('sh', '-c', 'journalctl -u shebang-mesh --no-pager -n 40; systemctl --failed --no-pager').catch(() => docker('logs', '--tail', '20', laptop)));
  throw error;
} finally {
  await lab.close();
}
