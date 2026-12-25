import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import http2, { type ClientHttp2Session } from 'node:http2';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { test, type TestContext } from 'node:test';
import tls from 'node:tls';
import { WebSocket, WebSocketServer, createWebSocketStream } from 'ws';
import { createHandler, createUpgradeHandler, type HandlerDeps } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { DesktopLink, linkAddresses, linkPath } from '../src/desktop-link.ts';
import { RemoteDashboard } from '../src/remote-dashboard.ts';

const id = 'i_' + 'd'.repeat(20);
const until = async (check: () => unknown, label: string) => {
  for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 25)); }
  assert.fail(label);
};

async function setup(t: TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'desktop-link-'));
  const auth = new Auth(dir);
  await auth.init();
  await auth.setup('owner', 'fixture-password');
  const origins: string[] = [], opened: string[] = [], links: { origin?: string }[] = [];
  let dash: { name: string; public: boolean; state: string; host?: string } = { name: 'box', public: false, state: 'off' };
  // Connect: approves anything, passes on tickets and pairs both ends.
  const broker = http.createServer(async (req, res) => {
    for await (const _ of req);
    res.end(JSON.stringify({ id }));
  });
  const sockets = new WebSocketServer({ server: broker });
  let control: WebSocket | undefined, hello: Record<string, unknown> | undefined, tunnel: Duplex | undefined, ticket = '';
  sockets.on('connection', (ws, req) => {
    if (req.url === '/device/tunnel') {
      assert.equal(req.headers.authorization, 'Tubs ' + ticket);
      tunnel = createWebSocketStream(ws);
      return;
    }
    ws.once('message', data => {
      hello = JSON.parse(String(data));
      control = ws;
      ws.send(JSON.stringify({ ready: true, id, sub: hello!.sub }));
    });
  });
  broker.listen(0, '127.0.0.1');
  await once(broker, 'listening');
  const desktop = new DesktopLink({ auth, addresses: () => ['http://127.0.0.1:' + port] });
  let consent = true;
  const agreedTo: (string | undefined)[] = [];
  const remote = new RemoteDashboard({ dir, owner: () => auth.fleetSubject, bind: (sub, session) => auth.bindFleet(sub, session), consent: () => consent, agree: async terms => { agreedTo.push(terms); consent = true; }, name: () => 'box', desktop,
    localPort: (broker.address() as AddressInfo).port, store: { async list() { return []; }, async start() {}, async stop() {} } });
  auth.remoteControl = () => remote.controlled;
  await remote.init();
  const deps = { auth, desktop, remoteDashboard: remote, web: { serve: () => false }, instance: { version: 'test' }, onboarding: { done: true },
    settings: { name: 'box', async sawOwnerAt(origin: string) { origins.push(origin); } },
    store: { dashboardAddress: () => dash, servicesConsent: () => ({}), async openTerminal(name: string) { opened.push(name); throw Object.assign(Error('no shell here'), { status: 409 }); } },
  } as unknown as HandlerDeps;
  const server = http.createServer(createHandler(deps));
  desktop.attach(server);
  const upgrade = createUpgradeHandler(deps);
  server.on('upgrade', (req, socket, head) => { links.push({ origin: req.headers.origin }); void upgrade(req, socket, head); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const ends: Duplex[] = [];
  t.after(async () => {
    for (const end of ends) end.destroy();
    remote.close(); desktop.close(); server.close(); server.closeAllConnections(); sockets.close(); broker.close(); broker.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });
  const manage = (session?: string) => remote.connect({ scope: 'manage', sub: 'one', code: 'c'.repeat(43), agree: true }, session);
  const client = (stream: Duplex) => {
    ends.push(stream);
    stream.on('error', () => {});
    const session = http2.connect('http://tubs', { createConnection: () => stream });
    session.on('error', () => {});
    return session;
  };
  async function viaConnect() {
    tunnel = undefined;
    ticket = createHash('sha256').update(String(Math.random())).digest('base64url');
    control!.send(JSON.stringify({ request: ticket.replace(/./, 'r'), op: 'tunnel', ticket, id, sub: 'one', expires: Date.now() + 9000 }));
    await until(() => tunnel, 'The machine dials back');
    return client(tunnel!);
  }
  async function direct(token: string, wrong = false) {
    const ws = new WebSocket('ws://127.0.0.1:' + port + linkPath);
    await once(ws, 'open');
    const raw = createWebSocketStream(ws);
    raw.on('error', () => {});
    const hash = createHash('sha256').update(token).digest('hex');
    const derive = (use: string) => createHmac('sha256', hash).update('tubs-desktop-link/' + use).digest();
    const secure = tls.connect({ socket: raw, ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', checkServerIdentity: () => undefined,
      pskCallback: () => ({ identity: derive('name').toString('hex'), psk: wrong ? Buffer.alloc(32) : derive('key') }) });
    // Node does not pass the end of such a stream on by itself.
    ws.on('close', () => { raw.destroy(); secure.destroy(); });
    await Promise.race([once(secure, 'secureConnect'), once(secure, 'close').then(() => { throw Error('Refused'); })]);
    return client(secure);
  }
  return { auth, remote, desktop, dir, port, agreedTo, origins, opened, links, manage, viaConnect, direct, hello: () => hello, online: () => until(() => remote.status().online, 'Connect is up'),
    set dash(value: typeof dash) { dash = value; }, set consent(value: boolean) { consent = value; } };
}

type Reply = { status: number; data: any; headers: http.IncomingHttpHeaders; upgraded?: boolean };
function call(session: ClientHttp2Session, method: string, url: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ method, path: url, headers: { host: '127.0.0.1:41000', 'x-tubd-csrf': '1', ...headers },
      createConnection: () => session.request({ ':method': 'CONNECT', ':authority': 'tubs' }, { endStream: false }) as unknown as import('node:net').Socket }, res => {
      const parts: Buffer[] = [];
      res.on('data', d => parts.push(d)).on('end', () => {
        const text = Buffer.concat(parts).toString();
        let data: unknown = text;
        try { data = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode!, data, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('turning on Connect records the terms that were shown, and only a real version', async t => {
  const m = await setup(t);
  const ask = { scope: 'show', sub: 'one', code: 'c'.repeat(43), agree: true };
  const { terms } = await m.remote.connection();
  assert.match(terms, /^\d{4}-\d\d-\d\d$/);
  m.consent = false;
  for (const bad of [1, '', 'latest']) await assert.rejects(m.remote.connect({ ...ask, terms: bad }), { status: 400 });
  assert.deepEqual(m.agreedTo, []);
  await m.remote.connect({ ...ask, terms });
  m.consent = false;
  await m.remote.connect(ask); // an older Desktop
  await m.remote.connect({ ...ask, terms }); // agreed already: nothing to record
  assert.deepEqual(m.agreedTo, [terms, undefined]);
});

test('the linked account gets the whole dashboard through Connect, with no other sign-in', async t => {
  const m = await setup(t);
  await m.manage();
  await m.online();
  assert.equal(m.hello()!.full, true);
  assert.equal((await m.remote.connection()).full, true);
  const link = await m.viaConnect();
  // The link by itself is not a sign-in.
  assert.equal((await call(link, 'GET', '/v1/instance')).status, 401);
  assert.equal((await call(link, 'POST', '/v1/desktop/session', { 'x-tubd-csrf': '0' })).status, 403);
  const { status, data } = await call(link, 'POST', '/v1/desktop/session');
  assert.equal(status, 200);
  assert.deepEqual(data.addresses, ['http://127.0.0.1:' + m.port]);
  assert.equal(data.seconds, 86400);
  const cookie = 'tubd_session=' + data.token;
  const info = await call(link, 'GET', '/v1/instance', { cookie });
  assert.equal(info.status, 200);
  assert.equal(info.data.name, 'box');
  assert.deepEqual(m.origins, [], 'The address on the person’s computer is not where this machine lives');
  // Private pages count this as private, without the machine being on a network with it.
  assert.equal((await call(link, 'GET', '/v1/connect', { cookie })).data.enabled, true);
  // More time, for the same session.
  const again = await call(link, 'POST', '/v1/desktop/session', { cookie });
  assert.equal(again.status, 200);
  assert.equal(again.data.token, undefined);
  // The stored copy never holds the token.
  assert.ok(!(await readFile(path.join(m.dir, 'sessions.json'), 'utf8')).includes(data.token));
  // A terminal goes the same way and is refused only by this stand-in store.
  const shell = await call(link, 'GET', '/v1/tubs/notes/terminal?service=web', { cookie, connection: 'upgrade', upgrade: 'websocket', origin: 'http://127.0.0.1:41000' });
  assert.equal(shell.status, 409);
  assert.deepEqual(m.opened, ['notes']);
  assert.equal((await call(link, 'GET', '/v1/tubs/notes/terminal?service=web', { cookie, connection: 'upgrade', upgrade: 'websocket', origin: 'https://elsewhere.test' })).status, 403);
  assert.deepEqual(m.opened, ['notes']);
  // Anyone else on the network can't ask for a session.
  const stranger = await fetch('http://127.0.0.1:' + m.port + '/v1/desktop/session', { method: 'POST', headers: { 'x-tubd-csrf': '1' } });
  assert.equal(stranger.status, 404);
});

test('a machine is reached at its own address with a key from the session', async t => {
  const m = await setup(t);
  const knock = async (headers = {}) => {
    const ws = new WebSocket('ws://127.0.0.1:' + m.port + linkPath, { headers });
    return new Promise(resolve => { ws.on('open', () => { ws.terminate(); resolve('open'); }).on('unexpected-response', (_q, res) => { resolve(res.statusCode); ws.terminate(); }).on('error', () => {}); });
  };
  assert.equal(await knock(), 403, 'Nobody has a session to prove');
  await m.manage();
  await m.online();
  const { data } = await call(await m.viaConnect(), 'POST', '/v1/desktop/session');
  assert.equal(await knock({ origin: 'https://elsewhere.test' }), 403);
  assert.equal(await knock({ cookie: 'tubd_session=' + data.token }), 403);
  const cookie = 'tubd_session=' + data.token;
  await assert.rejects(m.direct(data.token, true));
  await assert.rejects(m.direct('x'.repeat(43)));
  const link = await m.direct(data.token);
  assert.equal((await call(link, 'GET', '/v1/instance')).status, 401);
  assert.equal((await call(link, 'GET', '/v1/instance', { cookie })).status, 200);
  assert.equal((await call(link, 'POST', '/v1/desktop/session', { cookie })).data.seconds > 86000, true);
  assert.equal((await call(link, 'POST', '/v1/desktop/session')).status, 401, 'Only Connect can vouch for a new one');
  const body = Buffer.alloc(3 << 20, 'x');
  assert.equal((await call(link, 'POST', '/v1/session', { 'content-type': 'application/json' }, body)).status >= 400, true);
  // A dashboard its owner keeps off the internet stays off it.
  m.dash = { name: 'box', public: false, state: 'reserved', host: 'box.example.test' };
  assert.equal(await knock({ host: 'box.example.test' }), 403);
  assert.equal(await knock(), 'open');
});

test('turning off remote control ends open links and sessions at once', async t => {
  const m = await setup(t);
  for (const off of [() => m.remote.connect({ scope: 'revoke' }), () => m.remote.connect({ scope: 'hide' }),
    () => m.remote.connect({ scope: 'show', sub: 'one', code: 'c'.repeat(43), agree: true })]) {
    await m.manage();
    await m.online();
    const link = await m.viaConnect();
    const { data } = await call(link, 'POST', '/v1/desktop/session');
    const near = await m.direct(data.token);
    const cookie = 'tubd_session=' + data.token;
    assert.equal((await call(near, 'GET', '/v1/instance', { cookie })).status, 200);
    const own = await m.auth.login('here', 'owner', 'fixture-password');
    await off();
    await until(() => link.destroyed && near.destroyed, 'Both links close');
    assert.equal(m.auth.checkSession(data.token), false);
    assert.equal(m.auth.checkSession(own), true, 'Other sign-ins are untouched');
    assert.equal((await m.remote.connection()).full, false);
    await assert.rejects(m.direct(data.token));
  }
});

test('a session follows the linked account, has an end and never outlives a restart without approval', async t => {
  const m = await setup(t);
  await m.manage();
  const { token } = await m.auth.openLinkSession('one');
  await assert.rejects(m.auth.openLinkSession('two'), /linked to this machine/);
  await assert.rejects(m.auth.openLinkSession(''), /linked to this machine/);
  assert.ok(m.auth.checkSession(token));
  assert.ok((await m.auth.renewSession(token))! >= 86398);
  await m.auth.bindFleet();
  assert.equal(m.auth.checkSession(token), false);
  assert.equal(await m.auth.extendLinkSession(token), undefined);
  await m.auth.bindFleet('one');
  assert.ok(m.auth.checkSession(token));
  for (let i = 0; i < 40; i++) await m.auth.openLinkSession('one');
  assert.equal(m.auth.checkSession(token), false, 'The oldest make room');
  assert.equal(Object.keys(JSON.parse(await readFile(path.join(m.dir, 'sessions.json'), 'utf8'))).length, 33);
  const later = Date.now() + 8 * 86_400_000;
  const last = (await m.auth.openLinkSession('one')).token;
  t.mock.method(Date, 'now', () => later);
  assert.equal(m.auth.checkSession(last), false);
  assert.equal(await m.auth.extendLinkSession(last), undefined);
});

test('nothing is accepted while remote control is not known to be on', async t => {
  const m = await setup(t);
  await m.manage();
  await m.online();
  const { data } = await call(await m.viaConnect(), 'POST', '/v1/desktop/session');
  assert.equal(m.auth.checkSession(data.token), true);
  m.auth.remoteControl = () => false;
  assert.equal(m.auth.checkSession(data.token), false);
  assert.equal((m.auth as any).linkActive('one'), false);
});

test('only plain web addresses are offered', () => {
  assert.deepEqual(linkAddresses([undefined, 'http://192.168.1.5:7070', 'http://192.168.1.5:7070/x', 'https://box.example.test', 'file:///etc', 'http://0.0.0.0:7070', 'http://a:b@host', 'nope']),
    ['http://192.168.1.5:7070', 'https://box.example.test']);
});

test('with several owners, the session belongs to the one who linked the machine', async t => {
  const m = await setup(t);
  await m.auth.addOwner('second', 'another-password');
  await m.manage(await m.auth.login('there', 'second', 'another-password'));
  await m.online();
  const { data } = await call(await m.viaConnect(), 'POST', '/v1/desktop/session');
  assert.equal(m.auth.profile(data.token).username, 'second');
  assert.equal(m.auth.checkSession(await m.auth.login('here', 'second', 'another-password')), true);
  await m.remote.connect({ scope: 'revoke' });
  assert.equal(m.auth.checkSession(data.token), false);
});
