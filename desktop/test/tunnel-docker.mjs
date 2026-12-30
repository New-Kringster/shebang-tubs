// Run from desktop/ on Linux with Docker, after npm run assets and npm run mesh.
// The Tunnel page's own code against two real heads and a computer with
// systemd: the script that would run after the password, the program that
// ships with Desktop, and the switch through its socket. Only the password
// window is left out.
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hubOwnerRoutes } from '../../mesh/src/hub-routes.ts';
import { account, docker, MeshLab } from '../../tubd/test/mesh-lab.ts';
import { check, request } from '../src/common.mjs';
import { Tunnel } from '../src/tunnel.mjs';

const client = resolve('.runtime/mesh/shebang-mesh');
await access(client);
const lab = new MeshLab('desktop-tunnel-' + process.pid + '-');
const root = await mkdtemp(join(tmpdir(), 'desktop-tunnel-')), sockets = join(root, 'sockets'), unit = join(root, 'unit');
await mkdir(sockets);
// Where the code is left for the program, at the same place for both.
process.env.TMPDIR = join(root, 'tmp');
await mkdir(process.env.TMPDIR);
const until = async (what, read, seconds = 20) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await delay(200)) {
    const got = await read();
    if (got) return got;
  }
  throw Error('Waited too long: ' + what);
};
let laptop, servers = [];
try {
  await Promise.all([lab.init(), lab.computerWith(client)]);
  const [studio, workshop] = await Promise.all([lab.head('studio'), lab.head('workshop')]);
  await studio.hub.putNetwork(account, 'guests', {});
  // Each machine's own routes for its head, as its dashboard has them.
  const rows = await Promise.all([studio, workshop].map(async head => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://local'), change = req.method === 'PUT' ? 'PATCH' : req.method;
      if (url.pathname === '/v1/mesh/head') return res.end(JSON.stringify({ choice: { kind: 'own', publicUrl: head.mesh }, own: { on: true, ready: true } }));
      url.pathname = url.pathname.replace('/v1/mesh/head/hub', '/v1/hub').replace('/v1/mesh/head/', '/v1/hub/');
      await hubOwnerRoutes(head.hub, account, req, res, url, change).catch(error => res.writeHead(error.status ?? 500).end());
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    return { id: head.name, name: head.name, access: 'full', status: 'Online', origin: 'http://127.0.0.1:' + server.address().port };
  }));
  const fleet = { view: () => rows, async direct(row, path, options, timeout) {
    const res = await request(row.origin + '/v1/' + path, options, timeout);
    check(res.ok);
    return res.data;
  } };
  const members = head => head.hub.view(account).nodes;
  // The computer sees the program where Desktop has it, and its switch is in a folder we can reach.
  laptop = await lab.computer('laptop', client, '-v', dirname(client) + ':' + dirname(client) + ':ro', '-v', sockets + ':/run/shebang-mesh', '-v', process.env.TMPDIR + ':' + process.env.TMPDIR + ':ro');
  await docker('exec', laptop, 'rm', '/usr/local/bin/shebang-mesh');
  const sudo = (...args) => docker('exec', laptop, ...args), has = path => sudo('test', '-e', path).then(() => true, () => false);
  let no = false;
  const asked = [];
  const tunnel = new Tunnel({ fleet, client, socket: join(sockets, 'control.sock'), unit, async run(file, args, options) {
    assert.equal(file, '/usr/bin/pkexec');
    assert.equal(args[0], '--disable-internal-agent');
    assert.deepEqual(options.env, { PATH: '/usr/bin:/bin', LANG: 'C' });
    asked.push(args[5]);
    if (no) throw Object.assign(Error('Dismissed'), { code: 126 });
    try {
      return await docker('exec', '-w', '/', ...Object.entries(options.env).flatMap(([k, v]) => ['-e', k + '=' + v]), laptop, ...args.slice(1));
    } finally {
      if (await has('/etc/systemd/system/shebang-mesh.service')) await writeFile(unit, ''); else await rm(unit, { force: true });
    }
  } });
  const connected = (place, network) => until('connected to ' + network + ' at ' + place, async () => {
    const v = await tunnel.view();
    return v.state === 'connected' && v.at?.place === place && v.at.network === network && v;
  });

  assert.equal((await tunnel.view()).state, 'none');
  no = true;
  assert.equal(await tunnel.plug({ place: 'studio', network: 'default' }), false);
  no = false;
  assert.deepEqual(studio.hub.codes(account), [], 'a code nobody used is still there');
  assert.equal(await has('/usr/local/bin/shebang-mesh'), false);
  console.log('Saying no to the password changes nothing');

  assert.equal(await tunnel.plug({ place: 'studio', network: 'default' }), true);
  const first = await connected('studio', 'default');
  assert.equal(first.name, 'laptop');
  assert.equal(await sudo('stat', '-c', '%u:%g %a', '/usr/local/bin/shebang-mesh'), '0:0 755');
  assert.deepEqual(members(studio).map(n => n.name), ['laptop']);
  assert.deepEqual(first.places.map(p => [p.name, p.networks.map(n => n.name)]), [['studio', ['default', 'guests']], ['workshop', ['default']]]);
  console.log('Plugged in at ' + first.address);

  asked.length = 0;
  await tunnel.turn(false);
  await until('off', async () => (await tunnel.view()).state === 'off');
  await until('the tunnel is gone', async () => !await sudo('ip', 'link', 'show', 'shm0').catch(() => ''));
  await tunnel.turn(true);
  await connected('studio', 'default');
  assert.equal(await tunnel.plug({ place: 'studio', network: 'guests' }), true);
  const guest = await connected('studio', 'guests');
  assert.notEqual(guest.address, first.address);
  await until('its new address', async () => (await sudo('ip', '-4', 'addr', 'show', 'shm0').catch(() => '')).includes(guest.address + '/'));
  assert.deepEqual(asked, []);
  console.log('Off, on and to another network of the same machine without a password');

  assert.equal(await tunnel.plug({ place: 'workshop', network: 'default' }), true);
  await connected('workshop', 'default');
  assert.deepEqual([members(studio).length, members(workshop).length], [0, 1]);
  assert.deepEqual(asked, ['join']);
  console.log('Moved to the other machine, and gone from the first');

  // Someone else's tunnel: set up in a terminal, without this person.
  await sudo('shebang-mesh', 'leave');
  const { code } = await workshop.hub.createCode(account, { network: 'default', deviceType: 'external', uses: 1, ttlMinutes: 5 });
  await docker('cp', client, laptop + ':/usr/local/bin/shebang-mesh');
  await sudo('shebang-mesh', 'join', code, '--server', workshop.mesh);
  tunnel.last = undefined;
  assert.equal((await tunnel.view()).state, 'locked');
  await assert.rejects(tunnel.plug({ place: 'studio', network: 'default' }));
  assert.equal(await tunnel.allow(), true);
  await connected('workshop', 'default');
  console.log('A tunnel from a terminal gets its switch');

  assert.equal(await tunnel.remove(), true);
  assert.equal((await tunnel.view()).state, 'none');
  assert.equal(members(workshop).length, 0);
  for (const path of ['/var/lib/shebang-mesh', '/usr/local/bin/shebang-mesh', '/run/shebang-mesh/control.sock']) assert.equal(await has(path), false, path + ' is left behind');
  console.log('Removed, with nothing left behind');
  console.log('PASS');
} catch (error) {
  if (laptop) console.log(await docker('exec', laptop, 'sh', '-c', 'journalctl -u shebang-mesh --no-pager -n 40').catch(() => ''));
  throw error;
} finally {
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  await lab.close();
  await rm(root, { recursive: true, force: true });
}
