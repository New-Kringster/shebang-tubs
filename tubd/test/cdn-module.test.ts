// The CDN as a module: off frees what it holds and loses nothing, and the rest of Tubs carries on.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Activity } from '../src/activity.ts';
import { AgentKeys } from '../src/agents.ts';
import { registry } from '../src/actions/catalog/index.ts';
import type { CallCtx } from '../src/actions/registry.ts';
import { createHandler, type HandlerDeps, type Store } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { cdnAddress } from '../src/cdn-host.ts';
import { TubError } from '../src/errors.ts';
import { InstanceSettings } from '../src/instance.ts';
import { ModuleHost } from '../src/modules/host.ts';
import cdnModule from '../src/modules/cdn/module.ts';
import { Cdn } from '../src/modules/cdn/cdn.ts';
import { Functions } from '../src/modules/cdn/functions.ts';
import { useDocker } from './docker-bin.ts';
import { loadModule } from './load-module.ts';

let dir: string, made = 0;
before(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-cdn-module-')); });
const opened: ModuleHost[] = [];
// A test that failed halfway leaves its port open, and the run would wait for it.
after(async () => {
  await Promise.all(opened.map((m) => m.close().catch(() => undefined)));
  await rm(dir, { recursive: true, force: true });
});

const freePort = async () => {
  const srv = http.createServer().listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const { port } = srv.address() as AddressInfo;
  await new Promise((r) => srv.close(r));
  return port;
};

/** Tubs' side of the CDN, with an address that only notes what is asked of it. */
async function tubs(opts: { drainMs?: number; publish?: () => Promise<void>; state?: string; runtimeDir?: string } = {}) {
  const state = opts.state ?? path.join(dir, String(++made));
  await mkdir(state, { recursive: true });
  const port = await freePort();
  const edge = {
    cdnHost: 'cdn.example.org', online: false, held: false, asked: [] as string[],
    get cdnReady() { return this.online; },
    async withdrawCdn() { this.asked.push('withdraw'); this.online = false; },
    async releaseCdn() { this.asked.push('release'); if (!this.online) this.held = false; },
  };
  const address = cdnAddress({ edge, ready: Promise.resolve(), local: '', publish: async () => {
    edge.asked.push('publish');
    await opts.publish?.();
    edge.online = edge.held = true;
  } });
  const modules = new ModuleHost({ stateDir: state, registry, drainMs: opts.drainMs, services: {
    'cdn-address': address, 'cdn-place': { port, host: '127.0.0.1', runtimeDir: opts.runtimeDir }, 'functions-image': async () => 'unused',
  } });
  opened.push(modules);
  await modules.init([cdnModule]);
  const deps = { modules } as HandlerDeps;
  const act = (id: string, input: object = {}, body?: Readable) => Promise.resolve(registry.get(id)!.run(input as never, { raw: () => body } as unknown as CallCtx, deps)) as Promise<any>;
  const put = (at: string, data: string | Buffer) => act('cdn.upload', { path: at }, Readable.from([Buffer.from(data)]));
  const get = (at: string) => fetch(`http://127.0.0.1:${port}/${at}`);
  return { modules, edge, address, act, put, get, state, port };
}

describe('turning it off and on', () => {
  it('closes the port and takes the address out, then serves every link again', async () => {
    const t = await tubs();
    const { url } = await t.put('logo.txt', 'tubs');
    assert.equal(url, 'https://cdn.example.org/logo.txt');
    assert.equal(await (await t.get('logo.txt')).text(), 'tubs');
    const { about, losing, without } = t.modules.list()[0]!;
    assert.deepEqual([about, losing, without], ['Public links for files, pages and small functions', '1 link', 'will stop working, even in apps, but you’ll keep your files.']);

    assert.equal((await t.modules.set('cdn', false)).state, 'off');
    await assert.rejects(t.get('logo.txt'), 'nothing listens');
    assert.equal(t.edge.online, false);
    assert.equal(t.edge.held, true, 'its name is kept');
    await assert.rejects(t.act('cdn.list'), (e: TubError) => e.status === 409 && /CDN & Functions is off/.test(e.message));

    assert.equal((await t.modules.set('cdn', true)).state, 'on');
    await t.address.settled();
    assert.equal(await (await t.get('logo.txt')).text(), 'tubs');
    assert.equal(t.edge.online, true);
    assert.equal((await t.act('cdn.list')).items[0].url, url);
    await t.modules.close();
  });

  it('a file being downloaded arrives whole', async () => {
    const t = await tubs();
    const big = Buffer.alloc(32 * 1024 * 1024, 'tubs');
    await t.put('big.bin', big);
    const res = await new Promise<http.IncomingMessage>((ok, no) => http.get(`http://127.0.0.1:${t.port}/big.bin`, ok).on('error', no));
    const off = t.modules.set('cdn', false);
    await delay(50);
    const got: Buffer[] = [];
    for await (const part of res) got.push(part as Buffer);
    assert.ok(Buffer.concat(got).equals(big));
    assert.equal((await off).state, 'off');
  });

  it('ends the functions runtime', async () => {
    const running = () => spawnSync('pgrep', ['-P', String(process.pid), 'workerd']).stdout.toString().trim();
    const t = await tubs();
    await t.act('cdn.function', { name: 'hi', code: 'export default { fetch: () => new Response("hi") }' });
    assert.equal(await (await t.get('api/hi')).text(), 'hi');
    assert.notEqual(running(), '');
    await t.modules.set('cdn', false);
    await delay(100);
    assert.equal(running(), '');
    await t.modules.set('cdn', true);
    assert.equal(await (await t.get('api/hi')).text(), 'hi');
    await t.modules.close();
  });

  it('drops what expired meanwhile and never serves it', async () => {
    const t = await tubs();
    await t.act('cdn.upload', { path: 'soon.txt', expires: Date.now() + 300 }, Readable.from([Buffer.from('x')]));
    await t.modules.set('cdn', false);
    await delay(350);
    await t.modules.set('cdn', true);
    assert.equal((await t.get('soon.txt')).status, 404);
    assert.deepEqual((await t.act('cdn.list')).items, []);
    await t.modules.close();
  });

  it('starts without waiting for its address, and with nothing to serve gives the name up', async () => {
    const t = await tubs({ publish: () => delay(300) });
    await t.address.settled();
    assert.deepEqual(t.edge.asked, ['release']);
    await t.put('a.txt', 'a');
    await t.modules.set('cdn', false);
    const began = Date.now();
    await t.modules.set('cdn', true);
    assert.ok(Date.now() - began < 250, 'on before the address is');
    assert.equal((await t.get('a.txt')).status, 200);
    await t.modules.close();
  });
});

describe('the address stays out once it is off', () => {
  it('when it was still being published', async () => {
    let answer!: () => void;
    const cloudflare = new Promise<void>((ok) => { answer = ok; });
    const t = await tubs({ drainMs: 20, publish: () => cloudflare });
    const upload = t.put('a.txt', 'a').catch(() => undefined);
    await delay(20);
    const off = t.modules.set('cdn', false);
    await delay(60);
    answer();
    await Promise.all([upload, off]);
    assert.equal(t.edge.online, false);
  });

  it('when an upload outlives the stop', async () => {
    const t = await tubs({ drainMs: 20 });
    const body = new Readable({ read() {} });
    const upload = t.act('cdn.upload', { path: 'late.txt' }, body);
    const refused = assert.rejects(upload, (e: TubError) => e.status === 409 && /off/.test(e.message));
    await t.modules.set('cdn', false);
    body.push('late');
    body.push(null);
    await refused;
    await t.address.settled();
    assert.equal(t.edge.online, false);
    assert.ok(!t.edge.asked.includes('publish'));
  });
});

describe('its functions container', () => {
  /** A machine where the container of an earlier run is still there. */
  const machine = async () => {
    const at = path.join(dir, `machine-${++made}`), runtimeDir = path.join(at, 'state');
    await mkdir(runtimeDir, { recursive: true });
    const { name } = new Functions(runtimeDir);
    const docker = useDocker(at, { containers: { [name!]: { state: 'running', image: 'workerd', labels: { 'tubd.worker': name! } } }, networks: {} });
    return { docker, runtimeDir, there: () => name! in docker.get().containers };
  };

  it('goes when Tubs starts with the CDN off', async () => {
    const m = await machine();
    try {
      const state = path.join(dir, 'starts-off');
      await mkdir(state);
      await writeFile(path.join(state, 'modules.json'), '{"on":{"cdn":false}}');
      const t = await tubs({ state, runtimeDir: m.runtimeDir });
      assert.equal((await t.modules.set('cdn', false)).state, 'off');
      assert.equal(m.there(), false);
    } finally { m.docker.restore(); }
  });

  it('turning it off does not wait for an image still on its way', async () => {
    const m = await machine();
    try {
      const functions = new Functions(m.runtimeDir, () => new Promise(() => {}));
      const run = assert.rejects(functions.run('export default {}'), (e: TubError) => e.status === 503);
      await delay(20);
      const ended = await Promise.race([functions.end().then(() => 'ended'), delay(3000).then(() => 'waited')]);
      assert.equal(ended, 'ended');
      await run;
      assert.equal(m.there(), false);
      assert.ok(!m.docker.changes().some((c) => c.startsWith('run')), 'nothing is started after the end');
    } finally { m.docker.restore(); }
  });

  it('a stop that failed halfway can be finished, and the CDN started again', async () => {
    const m = await machine();
    try {
      const t = await tubs({ runtimeDir: m.runtimeDir });
      await t.put('a.txt', 'a');
      m.docker.change((w) => { w.fail = { '^rm': 'Docker is busy' }; });
      await assert.rejects(t.modules.set('cdn', false), /Docker is busy/);
      assert.equal((await t.modules.set('cdn', true)).state, 'on');
      assert.equal((await t.get('a.txt')).status, 200);
      m.docker.change((w) => { delete w.fail; });
      assert.equal((await t.modules.set('cdn', false)).state, 'off');
      assert.equal(m.there(), false);
      assert.equal((await t.modules.set('cdn', false)).state, 'off');
      await t.modules.close();
    } finally { m.docker.restore(); }
  });
});

it('closing it twice is fine', async () => {
  const state = path.join(dir, 'twice');
  await mkdir(state);
  const cdn = new Cdn(path.join(state, 'cdn.sqlite'), () => '', async () => {});
  await cdn.close();
  await cdn.close();
});

it('a newer copy from another folder takes over while other actions answer', async () => {
  const t = await tubs();
  await t.put('a.txt', 'a');
  const copy = path.join(dir, 'cdn-copy');
  await cp(path.join(import.meta.dirname, '../src/modules/cdn'), copy, { recursive: true });
  const cdn = path.join(copy, 'cdn.ts');
  await writeFile(cdn, (await readFile(cdn, 'utf8')).replace("res.setHeader('Referrer-Policy', 'no-referrer');", "$&\n    res.setHeader('X-Copy', 'newer');"));
  let answered = 0, going = true;
  const others = (async () => { while (going) { await t.act('module.list'); answered++; await delay(1); } })();
  assert.equal((await t.get('a.txt')).headers.get('x-copy'), null);
  await t.modules.replace('cdn', await loadModule(copy));
  going = false;
  await others;
  assert.equal((await t.get('a.txt')).headers.get('x-copy'), 'newer');
  assert.equal((await t.act('cdn.list')).items.length, 1);
  assert.ok(answered > 1);
  await t.modules.replace('cdn', cdnModule);
  await t.modules.close();
});

it('the API and MCP say when it is off', async () => {
  const t = await tubs();
  const state = path.join(dir, 'api');
  await mkdir(state);
  const auth = new Auth(state), agents = new AgentKeys(state), settings = new InstanceSettings(state), activity = new Activity(state);
  await Promise.all([auth.init(), agents.init(), settings.init(), activity.init()]);
  const server = http.createServer(createHandler({ auth, agents, settings, activity, modules: t.modules, store: { servicesConsent: () => ({}) } as unknown as Store,
    instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] }, onboarding: { done: true, finish: async () => undefined } } as unknown as HandlerDeps));
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let headers: Record<string, string> = { 'x-tubd-csrf': '1' };
  const req = (method: string, p: string, body?: unknown, h = headers) => fetch(base + p, { method, headers: { ...h, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const setup = await req('POST', '/v1/setup', { username: 'braven', password: 'owner password 1' });
    headers = { ...headers, cookie: setup.headers.get('set-cookie')!.split(';')[0]! };
    await req('PUT', '/v1/access', { mode: 'full' });
    const dev = await (await req('POST', '/v1/agent-login/device', { name: 'agent' })).json();
    await req('POST', '/v1/agent-login/approve', { code: dev.user_code });
    const { access_token } = await (await req('POST', '/v1/agent-login/token', { device_code: dev.device_code })).json();
    const mcp = async (method: string, params = {}) => (await (await req('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, { authorization: `Bearer ${access_token}` })).json()).result;
    const tools = async () => (await mcp('tools/list')).tools.map((x: { name: string }) => x.name).filter((n: string) => n.startsWith('cdn_') || n.startsWith('module_'));
    const receipts = async () => (await (await req('GET', '/v1/activity')).json()).filter((r: { feature?: string }) => r.feature).map((r: { feature: string; actor: string }) => [r.feature, r.actor]);
    const listed = async () => (await (await req('GET', '/v1/actions')).json()).find((a: { id: string }) => a.id === 'cdn.list');

    assert.ok((await tools()).includes('cdn_list'));
    assert.equal((await listed()).allowed, true);

    // An agent without full access hears nothing of it.
    await req('PUT', '/v1/access', { mode: 'scoped' });
    assert.equal((await req('GET', '/v1/modules', undefined, { authorization: `Bearer ${access_token}` })).status, 403);
    await req('PUT', '/v1/access', { mode: 'full' });

    const off = await req('PUT', '/v1/modules/cdn', { on: false });
    assert.deepEqual([off.status, await off.json()], [200, { id: 'cdn', title: 'CDN & Functions', about: 'Public links for files, pages and small functions', on: false, state: 'off' }]);
    assert.deepEqual(await (await req('GET', '/v1/modules')).json(), [{ id: 'cdn', title: 'CDN & Functions', about: 'Public links for files, pages and small functions', on: false, state: 'off' }]);
    assert.equal((await req('GET', '/v1/cdn')).status, 409);
    const { allowed, reason } = await listed();
    assert.equal(allowed, false);
    assert.match(reason, /is off/);
    assert.deepEqual((await tools()).sort(), ['module_list', 'module_set']);
    const cached = await mcp('tools/call', { name: 'cdn_list', arguments: {} });
    assert.equal(cached.isError, true);
    assert.match(cached.content[0].text, /is off/);

    await mcp('tools/call', { name: 'module_set', arguments: { id: 'cdn', on: true } });
    assert.equal((await req('GET', '/v1/cdn')).status, 200);
    assert.deepEqual(await receipts(), [['cdn', 'agent'], ['cdn', 'owner']], 'an open dashboard sees which feature changed');
    assert.equal((await req('PUT', '/v1/modules/nope', { on: true })).status, 404);
  } finally {
    server.closeAllConnections();
    server.close();
    await t.modules.close();
  }
});
