// The instance as its own mesh head (src/mesh-head.ts): the agent it runs, the
// codes its own tubs join with, the machines' routes; and another head joined
// with a code. Docker is a fake here; the real WireGuard side is the lab
// (test/mesh-head-lab.ts).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InstanceSettings } from '../src/instance.ts';
import { Holds } from '../src/parts/hold.ts';
import { TubStore } from '../src/store.ts';
import { ShebangServices } from '../src/shebang-services.ts';
import { partsOnTheirWay } from './parts-kit.ts';
import { checkJoinCode, enrollSidecar, joinedHead, MESH_ROOT, MeshHead, OWN_HEAD_SERVER } from '../src/mesh-head.ts';

const WG = (n: number) => Buffer.alloc(32, n).toString('base64');

/** A mesh/ of the files the head reads, with two client builds. */
async function meshRoot(dir: string) {
  const root = path.join(dir, 'mesh');
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, 'dist'));
  for (const f of ['agent.Dockerfile', 'package.json', 'src/hub-agent.ts', 'src/hub-render.ts']) await copyFile(path.join(MESH_ROOT, f), path.join(root, f));
  for (const a of ['amd64', 'arm64']) await writeFile(path.join(root, 'dist', `shebang-mesh-linux-${a}`), `build ${a}`);
  return root;
}

/** Docker as the head uses it: networks, tubd's container, the agent's image and container. */
function fakeDocker() {
  const calls: string[][] = [];
  const world = { network: false, selfOn: false, image: false, agent: '' as string, unclear: '' };
  const run = async (cmd: string, args: string[]) => {
    assert.equal(cmd, 'docker');
    calls.push(args);
    const a = args.join(' ');
    if (a.startsWith('network inspect')) {
      if (!world.network) throw new Error('no such network');
      return 'id';
    }
    if (a.startsWith('network create')) return void (world.network = true), 'id';
    if (a.startsWith('network connect')) return void (world.selfOn = true), '';
    if (a.startsWith('inspect --format {{if index')) return world.selfOn ? 'yes' : '';
    if (a.startsWith('image inspect')) {
      if (!world.image) throw new Error('no such image');
      return 'sha256:x';
    }
    if (args[0] === 'build') return void (world.image = true), 'sha256:x';
    if (a.startsWith('inspect --format {{index .Config.Labels')) {
      if (world.unclear) throw new Error(world.unclear);
      if (!world.agent) throw new Error('no such container');
      return world.agent;
    }
    if (a.startsWith('inspect -f {{.State.Running}} {{.Config.Image}}')) {
      if (!world.agent) throw new Error('no such container');
      return `true ${world.agent.split(' ')[0]}`;
    }
    if (a.startsWith('inspect --format {{.State.Status}}')) {
      if (!world.agent) throw new Error('no such container');
      return 'running';
    }
    if (args[0] === 'rm') return void (world.agent = ''), '';
    if (args[0] === 'run') {
      const want = args.find((x) => x.startsWith('tubd.mesh-head.want='))!.slice('tubd.mesh-head.want='.length);
      world.agent = `${want} running`;
      return 'cid';
    }
    throw new Error(`unexpected docker ${a}`);
  };
  return { calls, world, run: run as never };
}

test('own head: the agent with its port and image, tubd on the head\'s network, and nothing done twice', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-head-'));
  const docker = fakeDocker();
  const head = new MeshHead({ stateDir: dir, id: () => 'abc123', self: 'tubd-container', ownerName: () => 'braven', meshRoot: await meshRoot(dir), run: docker.run, agentPort: 0 });
  try {
    assert.equal(head.on, false);
    assert.equal(head.hub, undefined);
    await head.start({ endpoint: 'mesh.example.com:51821', port: 51821, publicUrl: 'https://tub.example.com/' });
    const said = docker.calls.map((c) => c.join(' '));
    assert.ok(said.includes('network create --label tubd.mesh-head=abc123 tubd-abc123-head'));
    assert.ok(said.includes('network connect --alias tubd-head-control --gw-priority=-1 tubd-abc123-head tubd-container'), 'tubd answers the agent on the head\'s network, keeping its own default route');
    assert.ok(said.some((c) => c.startsWith('build -q -t shebang-tubs/mesh-hub:') && c.endsWith(`agent.Dockerfile ${path.join(dir, 'mesh')}`)));
    const runArgs = docker.calls.find((c) => c[0] === 'run')!;
    assert.ok(runArgs.join(' ').includes('-p 51821:51820/udp'));
    assert.ok(runArgs.includes('NET_ADMIN'));
    assert.ok(runArgs.includes('tubd-abc123-hub'));
    const control = runArgs.find((x) => x.startsWith('HUB_CONTROL_URL='))!;
    assert.match(control, /^HUB_CONTROL_URL=http:\/\/tubd-head-control:\d+$/);
    const secret = runArgs.find((x) => x.startsWith('HUB_AGENT_SECRET='))!.slice('HUB_AGENT_SECRET='.length);
    assert.ok(secret.length >= 32);

    // The agent checks in with its key: machines can join.
    assert.equal((await head.status()).ready, false);
    const port = Number(control.split(':').at(-1));
    const hello = await fetch(`http://127.0.0.1:${port}/agent/hello`, { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ publicKey: WG(200) }) });
    assert.equal(hello.status, 200);
    const wrong = await fetch(`http://127.0.0.1:${port}/agent/state`, { headers: { authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);
    const st = await head.status();
    assert.equal(st.ready, true);
    assert.equal(st.agent, 'running');
    assert.equal(st.settings?.publicUrl, 'https://tub.example.com', 'no trailing slash');

    // Again with the same settings: nothing is remade.
    const before = docker.calls.length;
    await head.start({ endpoint: 'mesh.example.com:51821', port: 51821, publicUrl: 'https://tub.example.com' });
    assert.deepEqual(docker.calls.slice(before).filter((c) => ['run', 'rm', 'build'].includes(c[0]!)), []);
    // A new port: the agent is made again with it.
    await head.start({ endpoint: 'mesh.example.com:51900', port: 51900, publicUrl: 'https://tub.example.com' });
    assert.ok(docker.calls.slice(before).some((c) => c[0] === 'run' && c.join(' ').includes('-p 51900:51820/udp')));
    assert.equal(head.hub!.cfg.endpoint, 'mesh.example.com:51900', 'machines are told the new endpoint');
  } finally {
    await head.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('own head: a running agent keeps its image until the owner agrees or moves the port', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-head-'));
  const docker = fakeDocker();
  const root = await meshRoot(dir);
  const holds = new Holds(dir);
  const heads: MeshHead[] = [];
  t.after(async () => {
    for (const h of heads) await h.close();
    await rm(dir, { recursive: true, force: true });
  });
  const at = (port: number) => ({ endpoint: `mesh.example.com:${port}`, port, publicUrl: 'https://tub.example.com' });
  const make = () => {
    const h = new MeshHead({ stateDir: dir, id: () => 'abc123', self: 'tubd-container', ownerName: () => 'braven', meshRoot: root, run: docker.run, agentPort: 0, holds });
    heads.push(h);
    return h;
  };
  const image = () => docker.world.agent.split(' ')[0]!;
  const OLD = 'shebang-tubs/mesh-hub:0123456789ab';
  /** The agent as an older tubd left it, its image pruned since, and what a newer one replaces. */
  const upgrade = () => {
    docker.world.agent = `${OLD} 51820 running`;
    docker.world.image = false;
    docker.calls.length = 0;
  };
  const replaced = () => docker.calls.filter((c) => ['rm', 'run'].includes(c[0]!));

  upgrade();
  const head = make();
  await head.start(at(51820));
  assert.deepEqual(replaced(), []);
  const [held] = holds.list();
  assert.deepEqual({ ...held, to: '' }, { part: 'head', container: 'tubd-abc123-hub', from: OLD, to: '' });
  assert.match(held!.to, /^shebang-tubs\/mesh-hub:[0-9a-f]{12}$/);
  await holds.approve('head', []);
  await head.start(at(51820));
  assert.equal(image(), held!.to);
  assert.deepEqual(holds.list(), []);

  await holds.done('head');
  upgrade();
  await head.start(at(51820));
  assert.equal(image(), OLD);
  await head.start(at(51900));
  assert.equal(image(), held!.to, 'a new port needs a new container anyway');
  assert.deepEqual(holds.list(), []);

  upgrade();
  docker.world.unclear = 'Cannot connect to the Docker daemon';
  await assert.rejects(head.start(at(51820)), /Cannot connect/);
  assert.deepEqual(replaced(), [], 'not knowing is no reason to replace it');
  docker.world.unclear = '';
  await head.start(at(51820));
  assert.equal(holds.list().length, 1);
  await head.stop();
  assert.deepEqual(holds.list(), [], 'off: nothing runs, so nothing waits');
});

test('own head: on the installed parts, the agent stays while they are on their way, and the clients come without a restart', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-head-'));
  const docker = fakeDocker();
  const root = await meshRoot(dir);
  const parts = partsOnTheirWay(path.join(root, 'dist'));
  const holds = new Holds(dir);
  const make = (id: string) => new MeshHead({ stateDir: path.join(dir, id), id: () => id, self: 'tubd-container', ownerName: () => 'braven', meshRoot: path.join(dir, 'none'), run: docker.run, agentPort: 0, holds, parts: parts.wanted });
  const head = make('abc123'), fresh = make('def456');
  const server = http.createServer((req, res) => void head.machines(req, res, new URL(req.url!, 'http://tubd'), req.method!)
    .catch((e: { status?: number; message: string }) => res.writeHead(e.status ?? 500).end(e.message)));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    server.close();
    await head.close();
    await fresh.close();
    await rm(dir, { recursive: true, force: true });
  });
  const get = async (route: string) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`);
    return [r.status, await r.text()] as const;
  };
  const at = { endpoint: 'mesh.example.com:51820', port: 51820, publicUrl: 'https://tub.example.com' };
  const setup = { status: 503, message: 'Tubs is still setting up the mesh. Try again shortly.' };
  const OLD = 'shebang-tubs/mesh-hub:0123456789ab';

  await assert.rejects(fresh.start(at), setup);
  docker.world.agent = `${OLD} 51820 running`;
  docker.calls.length = 0;
  await head.start(at);
  await head.hub!.agentHello(WG(200));
  assert.equal(docker.world.agent, `${OLD} 51820 running`);
  assert.deepEqual(holds.list(), []);
  for (const route of ['/hub/dl/SHA256SUMS', '/j/ABCD-EFGH-JKLM', '/hub/dl/shebang-mesh-linux-amd64']) assert.deepEqual(await get(route), [503, setup.message], route);
  await assert.rejects(head.bundledClient(), setup);
  assert.equal((await get('/hub/v1/node'))[0], 401, 'machines that have joined still reach their head');

  parts.come();
  const [status, sums] = await get('/hub/dl/SHA256SUMS');
  assert.equal(status, 200);
  assert.match(sums, /shebang-mesh-linux-amd64/);
  assert.match((await head.bundledClient()).url, /^local:shebang-mesh-linux-/);
  await head.start(at);
  assert.deepEqual(holds.list(), [{ part: 'head', container: 'tubd-abc123-hub', from: OLD, to: parts.images.head }]);
  assert.deepEqual(docker.calls.filter((c) => ['rm', 'run', 'build'].includes(c[0]!)), []);
});

test('own head: its tubs join over the head\'s network with a single-use code, and the machines\' routes answer only while it is on', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-head-'));
  const docker = fakeDocker();
  const head = new MeshHead({ stateDir: dir, id: () => 'abc123', self: 'tubd-container', ownerName: () => 'braven', meshRoot: await meshRoot(dir), run: docker.run, agentPort: 0 });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://tubd');
    void head.machines(req, res, url, req.method ?? 'GET').then((done) => {
      if (!done) res.writeHead(404).end('tubd');
    }, (e: { status?: number; message: string; extra?: object }) => res.writeHead(e.status ?? 500).end(JSON.stringify({ error: e.message, ...e.extra })));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(head.api.join('notes-tub', 'tubs'), /mesh head is off/);
    for (const [method, route] of [['GET', 'node'], ['POST', 'node/report'], ['GET', 'node/project']] as const) {
      const unavailable = await fetch(`${base}/hub/v1/${route}`, { method, headers: { authorization: 'Bearer shebang_node_test' } });
      assert.equal(unavailable.status, 503, 'a starting head must not send machines to dashboard sign-in');
    }
    assert.equal((await fetch(`${base}/hub/dl/SHA256SUMS`)).status, 404, 'off: not the head\'s path');
    await head.start({ endpoint: 'mesh.example.com:51820', port: 51820, publicUrl: 'https://tub.example.com' });
    await head.hub!.agentHello(WG(200));

    let address = 'https://tub.example.com';
    await head.start({ endpoint: 'mesh.example.com:51820', port: 51820, publicUrl: address }, () => address);
    const j = await head.api.join('notes-tub', 'tubs');
    assert.equal(j.server, OWN_HEAD_SERVER);
    assert.equal(j.server, 'http://tubd-head-control:7070');
    assert.deepEqual(j.head, { network: 'tubd-abc123-head', endpoint: 'tubd-abc123-hub:51820' });
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    assert.deepEqual(j.client, { url: `local:shebang-mesh-linux-${arch}`, sha256: createHash('sha256').update(`build ${arch}`).digest('hex') });

    const builds = await fetch(`${base}/hub/dl/SHA256SUMS`);
    assert.equal(builds.headers.get('x-tubs-head'), 'braven');
    const sums = await builds.text();
    address = 'https://renamed.example.org';
    for (const command of Object.values(head.hub!.commands(j.code))) assert.ok(command.includes(address));
    assert.equal((await head.status()).settings?.publicUrl, address);
    await checkJoinCode(base, j.code);
    await checkJoinCode(base, j.code);
    const script = await (await fetch(`${base}/j/${j.code}`)).text();
    assert.ok(script.includes(address) && !script.includes('tub.example.com'));
    address = 'https://tub.example.com';
    assert.match(sums, new RegExp(`^${j.client.sha256}  shebang-mesh-linux-${arch}$`, 'm'));
    assert.equal((await fetch(`${base}/v1/tubs`)).status, 404, 'anything else is tubd\'s');

    // The tub's sidecar joins with it, as shebang-mesh would.
    const joined = await fetch(`${base}/hub/v1/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: j.code, publicKey: WG(1), hostname: 'notes-tub', os: 'Linux' }) });
    assert.equal(joined.status, 201);
    const cfg = (await joined.json()) as { node: { name: string; address: string }; hub: { endpoint: string } };
    assert.equal(cfg.node.name, 'notes-tub');
    assert.equal(head.hub!.view({ sub: 'owner' }).nodes[0]?.deviceType, 'tub');
    assert.match(cfg.node.address, /^100\.(9[6-9]|10\d|11[01])\./, 'the own head\'s pool, not shebang\'s');
    assert.equal(cfg.hub.endpoint, 'mesh.example.com:51820');
    const again = await fetch(`${base}/hub/v1/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: j.code, publicKey: WG(2) }) });
    assert.equal(again.status, 404, 'single use');
    await assert.rejects(checkJoinCode(base, j.code), /used up/);
    const join = { server: base, code: (await head.hub!.createCode({ sub: 'owner' }, { network: 'tubs', uses: 2 })).code };
    const release = await enrollSidecar(join, 'remote', dir);
    const saved = await import('node:fs/promises').then(fs => fs.readFile(path.join(dir, 'state.json'), 'utf8'));
    assert.ok(!saved.includes(join.code));
    const enrollment = JSON.parse(saved);
    assert.equal(Buffer.from(enrollment.privateKey, 'base64').length, 32);
    assert.equal(enrollment.config.node.name, 'remote');
    assert.equal(enrollment.config.token, undefined);
    await release();
    assert.equal(head.hub!.view({ sub: 'owner' }).nodes.length, 1);
    await checkJoinCode(base, join.code);
    await assert.rejects(enrollSidecar(join, 'rollback', path.join(dir, 'missing')), /ENOENT/);
    assert.equal(head.hub!.view({ sub: 'owner' }).nodes.length, 1);
    await assert.rejects(checkJoinCode(base, join.code), /used up/);

    assert.equal((await head.api.list()).limit, 250);
    const settings = { endpoint: 'mesh.example.com:51820', port: 51820, publicUrl: address };
    await head.start({ ...settings, maxDevices: 1 }, () => address);
    const second = await head.api.join('second-tub', 'tubs');
    const joinAnother = () => fetch(`${base}/hub/v1/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: second.code, publicKey: WG(3), hostname: 'second-tub' }) });
    await assert.rejects(enrollSidecar({ server: base, code: second.code }, 'full', dir), /full/);
    assert.equal((await joinAnother()).status, 409, 'an offline device occupies its slot');
    await head.start({ ...settings, maxDevices: 2 }, () => address);
    assert.equal((await joinAnother()).status, 201, 'raising the cap allows the waiting join');
    await assert.rejects(head.start({ ...settings, maxDevices: 1 }, () => address), /Remove devices/);
    assert.equal((await head.api.list()).limit, 2);
    await head.api.remove((await head.api.list()).nodes.find(n => n.hostname === 'second-tub')!.id);
    const list = await head.api.list();
    assert.equal(list.loginServer, 'https://tub.example.com');
    assert.equal(list.nodes[0]?.network, 'tubs');
    assert.ok(list.networks?.some(n => n.name === 'tubs'));
    assert.deepEqual(list.nodes.map((n) => [n.name, n.hostname, n.dnsName]), [['notes-tub', 'notes-tub', 'notes-tub.mesh.internal']]);
    await head.api.remove(list.nodes[0]!.id);
    assert.deepEqual((await head.api.list()).nodes, []);
    await head.api.remove('gone'); // already gone: fine

    await head.stop();
    assert.equal(head.hub, undefined);
    assert.ok(docker.calls.some((c) => c.join(' ') === 'rm -f tubd-abc123-hub'), 'off: nothing listens on UDP');
    assert.equal((await fetch(`${base}/hub/dl/SHA256SUMS`)).status, 404);
    // On again: the state was kept.
    await head.start({ endpoint: 'mesh.example.com:51820', port: 51820, publicUrl: 'https://tub.example.com' });
    assert.deepEqual(head.hub!.view({ sub: 'owner' }).networks.map((n) => n.name), ['default', 'tubs']);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await head.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a head joined with a code: the client from that head, its machines from what the sidecars keep, and leaving with their own tokens', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-joined-'));
  try {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const sha = 'a'.repeat(64);
    const asked: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url} ${(init?.headers as Record<string, string> | undefined)?.authorization ?? ''}`.trim());
      if (url.endsWith('/hub/dl/SHA256SUMS')) return new Response(`${sha}  shebang-mesh-linux-${arch}\n${'b'.repeat(64)}  shebang-mesh-darwin-arm64\n`);
      if (url.endsWith('/hub/v1/node')) return new Response('{}', { status: 200 });
      return new Response('no', { status: 404 });
    }) as typeof fetch;
    const sidecar = async (name: string, state: object, status?: object) => {
      const d = path.join(dir, name);
      await mkdir(d);
      await writeFile(path.join(d, 'state.json'), JSON.stringify(state));
      if (status) await writeFile(path.join(d, 'status.json'), JSON.stringify(status));
      return { dir: d, hostname: `${name}-home` };
    };
    const sidecars = [
      await sidecar('notes', { server: 'https://head.example.com', token: 'shebang_node_1', config: { node: { id: 'n1', name: 'notes-home', address: '100.96.16.2' } } }, { lastHandshake: Math.floor(Date.now() / 1000) - 30 }),
      await sidecar('chat', { server: 'https://head.example.com/', token: 'shebang_node_2', config: { node: { id: 'n2', name: 'chat-home', address: '100.96.16.3' } } }, { lastHandshake: Math.floor(Date.now() / 1000) - 3600 }),
      await sidecar('old', { server: 'https://services.shebang.pro', token: 'shebang_node_3', config: { node: { id: 'n3', name: 'old-home' } } }),
      await sidecar('fresh', {}),
    ];
    const api = joinedHead('https://head.example.com/', 'ABCD-EFGH-JKLM', async () => sidecars, fetchFn);

    const j = await api.join('ignored', 'tubs');
    assert.deepEqual(j, { server: 'https://head.example.com', code: 'ABCD-EFGH-JKLM', client: { url: `https://head.example.com/hub/dl/shebang-mesh-linux-${arch}`, sha256: sha } });

    const list = await api.list();
    assert.deepEqual(list.nodes.map((n) => [n.id, n.hostname, n.addresses[0], n.online]), [['n1', 'notes-home', '100.96.16.2', true], ['n2', 'chat-home', '100.96.16.3', false]], 'only machines on this head, online by their last handshake');

    await writeFile(path.join(dir, 'notes', 'status.json'), JSON.stringify({ lastHandshake: Math.floor(Date.now() / 1000), controlStale: true }));
    assert.equal((await api.list()).nodes.find(n => n.id === 'n1')?.controlStale, true);
    await writeFile(path.join(dir, 'notes', 'status.json'), JSON.stringify({ lastHandshake: Math.floor(Date.now() / 1000), updatedAt: Math.floor(Date.now() / 1000) - 60 }));
    assert.equal((await api.list()).nodes.find(n => n.id === 'n1')?.online, false, 'stopped sidecar with a recent handshake');

    // A recent handshake can predate the head switching this machine off.
    sidecars.push(await sidecar('paused', {
      server: 'https://head.example.com', token: 'paused-token',
      config: { node: { id: 'n4', name: 'paused-home', disabled: true } },
    }, { lastHandshake: Math.floor(Date.now() / 1000) }));
    assert.equal((await api.list()).nodes.find((n) => n.id === 'n4')?.online, false);
    await api.remove('n2');
    assert.ok(asked.includes('DELETE https://head.example.com/hub/v1/node Bearer shebang_node_2'), 'with the machine\'s own token');
    await assert.rejects(api.remove('n3'), /no machine/);

    const down = joinedHead('https://down.example.com', 'X', async () => [], (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as typeof fetch);
    await assert.rejects(down.join('', 'tubs'), /can't reach the mesh head at https:\/\/down.example.com: connect ECONNREFUSED/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a local head follows the published dashboard across domain changes and restarts, preserving custom URLs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-address-'));
  const instance = new InstanceSettings(dir);
  const head = new MeshHead({ stateDir: dir, id: () => 'abc123', self: 'tubd-container', ownerName: () => 'studio', meshRoot: await meshRoot(dir), run: fakeDocker().run, agentPort: 0 });
  const edge = { dashboardLabel: 'studio', dashboardHost: 'studio.old.example' };
  const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], instance, meshHead: head, edge: edge as never });
  try {
    await instance.init();
    const own = { kind: 'own' as const, host: '192.0.2.2', port: 51820, publicUrl: 'https://studio.old.example' };
    await instance.setMeshHead({ ...own, maxDevices: 11 });
    await store.startMesh();
    assert.equal(head.hub?.cfg.maxNodes, 11);
    await store.setInstanceMesh(false);
    await store.syncMesh();
    await store.startMesh();
    assert.equal(head.on, false);
    await store.setInstanceMesh(true);
    await store.syncMesh();
    assert.equal(head.hub?.cfg.maxNodes, 11);
    edge.dashboardHost = 'studio.new.example';
    assert.equal((await store.meshHeadView()).own.settings?.publicUrl, 'https://studio.new.example');
    assert.ok(head.hub!.commands('example').unix.includes('https://studio.new.example/j/'));
    await store.startMesh();
    assert.equal(head.hub!.cfg.publicUrl, 'https://studio.new.example');
    await store.setMeshHead({ ...own, publicUrl: 'https://private.example:8443' });
    await store.syncMesh();
    edge.dashboardHost = 'renamed.new.example';
    assert.equal(head.hub!.cfg.publicUrl, 'https://private.example:8443');
    await store.setMeshHead({ ...own, publicUrl: 'https://renamed.new.example' });
    await store.syncMesh();
    edge.dashboardHost = 'renamed.latest.example';
    assert.equal(head.hub!.cfg.publicUrl, 'https://renamed.latest.example');
    for (const host of ['2001:db8::7', '[2001:db8::7]']) {
      await store.setMeshHead({ ...own, host });
      await store.syncMesh();
      assert.equal(head.hub!.cfg.endpoint, '[2001:db8::7]:51820');
      await store.startMesh();
      assert.equal(head.hub!.cfg.endpoint, '[2001:db8::7]:51820');
    }
    await assert.rejects(store.setMeshHead({ ...own, host: '[2001:db8::7]:99' }), /host is the address/);
  } finally {
    await head.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the hosted editor uses the connected account only on the selected, enabled hub', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-hosted-'));
  const instance = new InstanceSettings(dir);
  const requests: string[] = [];
  const consent = { agreed: true };
  try {
    await instance.init();
    await writeFile(path.join(dir, 'shebang-services.json'), JSON.stringify({ key: 'test-key', access: 'beta' }));
    const shebang = new ShebangServices(dir, { url: 'https://services.example', fetch: async (url, init) => {
      requests.push([init?.method, url, new Headers(init?.headers).get('authorization')].join(' '));
      return Response.json({ nodes: [], limits: { machines: 10 } });
    } });
    await shebang.init();
    const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], instance, shebang, consent: consent as never });
    const read = () => Promise.resolve().then(() => store.managedMesh('GET', ''));
    await instance.setMeshHead({ kind: 'shebang' }, true);
    await assert.rejects(read(), /Select Shebang/);
    await store.setMeshHead({ kind: 'shebang', hosted: true, enable: true });
    await store.syncMesh();
    await read();
    consent.agreed = false;
    await assert.rejects(read(), /agree to Shebang/);
    consent.agreed = true;
    await instance.setMeshHead({ kind: 'join', server: 'https://other.example', code: 'abcd' }, true);
    await assert.rejects(read(), /Select Shebang/);
    await instance.setMeshHead({ kind: 'shebang', via: 'hub' }, false);
    await assert.rejects(read(), /Select Shebang/);
    assert.deepEqual(requests, Array(2).fill('GET https://services.example/v1/hub Bearer test-key'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
