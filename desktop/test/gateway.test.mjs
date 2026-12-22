// The gateway against the real tubd link, the real Connect broker and a
// stand-in dashboard.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { fleetFixture } from '../../../shebang-services/test/fleet-fixture.mjs';
import { Gateways } from '../src/gateway.mjs';

const until = async (check, label) => {
  for (let i = 0; i < 300; i++) { if (await check()) return; await delay(20); }
  assert.fail(label);
};
async function setup(t, { token = () => 'test-one', ...options } = {}) {
  const f = await fleetFixture();
  const m = await f.machine('studio', true, { live: true, full: true });
  await m.remote.connect({ scope: 'manage', agree: true, sub: 'one', code: await approve(f) });
  await until(() => m.remote.status().online, 'Connect is up');
  const { id } = await m.remote.connection();
  const seen = { changes: 0, tokens: [], ports: undefined };
  const gateways = new Gateways({ base: f.portal, authorize: async rejected => { seen.tokens.push(rejected); return token(rejected); },
    changed: () => { seen.changes++; }, savePorts: ports => { seen.ports = { ...ports }; }, head: 60, improveEvery: 50, ...options });
  t.after(async () => { await gateways.close(); await f.close(); });
  await gateways.sync([id]);
  const ask = async (path, init = {}) => fetch(gateways.origin(id) + path, { ...init, headers: { cookie: gateways.cookie(id), 'x-tubd-csrf': '1', ...init.headers }, signal: AbortSignal.timeout(6000) });
  return { f, m, id, gateways, seen, ask };
}
async function approve(f) {
  const reply = await fetch(f.portal + '/v1/fleet/approvals', { method: 'POST', headers: { authorization: 'Bearer test-one', 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'manage', instance: null }) });
  return (await reply.json()).code;
}
const via = m => new Set(m.routes.map(r => r.split(' ')[0]));

test('a linked machine opens by itself: first through Connect, then at its own address', async t => {
  const { m, id, gateways, ask, seen } = await setup(t);
  const info = await ask('/v1/instance');
  assert.equal(info.status, 200);
  assert.equal((await info.json()).directoryId, id);
  assert.equal(m.routes[0], 'connect POST /v1/desktop/session', 'No password, no sign-in page');
  await until(() => gateways.via(id) === 'direct', 'It finds the shorter way');
  m.routes.length = 0;
  assert.equal((await ask('/v1/tubs')).status, 200);
  assert.deepEqual([...via(m)], ['direct']);
  assert.equal(seen.ports[id], Number(new URL(gateways.origin(id)).port));
  // The person leaves home. Nothing on screen has to change.
  const { origin } = { origin: gateways.origin(id) };
  m.away = true;
  for (const link of gateways.open.get(id).links) link.close();
  m.routes.length = 0;
  assert.equal((await ask('/v1/tubs')).status, 200);
  assert.deepEqual([...via(m)], ['connect']);
  assert.equal(gateways.origin(id), origin);
  // And comes back.
  m.away = false;
  gateways.wake();
  await until(() => gateways.via(id) === 'direct', 'Back at its own address');
});

test('the address on this computer answers only to Desktop and never gives out the machine’s session', async t => {
  const { m, id, gateways, ask } = await setup(t);
  await ask('/v1/instance');
  const real = [...m.routes];
  const origin = gateways.origin(id), cookie = gateways.cookie(id);
  const raw = headers => new Promise(resolve => request(origin + '/v1/instance', { headers }, res => { res.resume(); resolve(res.statusCode); }).on('error', () => resolve(0)).end());
  assert.equal(await raw({}), 403);
  assert.equal(await raw({ cookie: 'tubd_session=guess' }), 403);
  assert.equal(await raw({ cookie: cookie + 'x' }), 403);
  assert.equal(await raw({ cookie, host: 'elsewhere.test' }), 403);
  assert.equal(await raw({ cookie, origin: 'http://127.0.0.1:1' }), 403);
  assert.deepEqual(m.routes, real, 'None of these reached the machine');
  assert.equal(await raw({ cookie, origin }), 200);
  const { token } = gateways.open.get(id).session;
  assert.ok(m.auth.checkSession(token));
  assert.equal(m.auth.checkSession(cookie.split('=')[1]), false, 'The key works nowhere else');
  const page = await ask('/');
  assert.ok(!(await page.text()).includes(token) && !JSON.stringify([...page.headers]).includes(token));
  // Signing out inside the page ends that session. The next look gets a new one.
  const out = await ask('/v1/session', { method: 'DELETE' });
  assert.equal(out.headers.get('set-cookie'), null);
  assert.equal(m.auth.checkSession(token), false);
  assert.equal((await ask('/v1/tubs')).status, 200);
});

test('terminals and large bodies travel the same way, on either route', async t => {
  const { m, id, gateways, ask } = await setup(t, { improveEvery: 1e9 });
  for (const route of ['connect', 'direct']) {
    if (route === 'direct') { gateways.open.get(id).improveEvery = 0; await until(() => { gateways.wake(); return gateways.via(id) === 'direct'; }, 'direct'); }
    const origin = gateways.origin(id);
    const shell = new WebSocket(origin.replace('http', 'ws') + '/v1/tubs/notes/terminal?service=web', { headers: { origin, cookie: gateways.cookie(id) } });
    let text = '';
    shell.on('message', data => { text += data; });
    await once(shell, 'open');
    shell.send(Buffer.from('node -v\r'));
    await until(() => text.includes('v22.23.2'), 'The shell answers');
    assert.ok(m.routes.includes(route + ' /v1/tubs/notes/terminal'), route);
    shell.terminate();
    for (const headers of [{ cookie: gateways.cookie(id) }, { origin: 'https://elsewhere.test', cookie: gateways.cookie(id) }, { origin }]) {
      const bad = new WebSocket(origin.replace('http', 'ws') + '/v1/tubs/notes/terminal?service=web', { headers });
      await once(bad, 'error');
    }
    const body = Buffer.alloc(12 << 20, 7), sum = createHash('sha256').update(body).digest('hex');
    m.extra = async (req, res, url) => {
      if (url.pathname !== '/v1/echo') return false;
      const hash = createHash('sha256');
      for await (const part of req) hash.update(part);
      res.writeHead(200, { 'x-sum': hash.digest('hex') });
      res.end(body);
      return true;
    };
    const reply = await ask('/v1/echo', { method: 'PUT', body });
    assert.equal(reply.headers.get('x-sum'), sum);
    const slow = reply.body.getReader(), hash = createHash('sha256');
    for (let i = 0; ; i++) {
      const { done, value } = await slow.read();
      if (done) break;
      hash.update(value);
      if (i < 5) await delay(20);
    }
    assert.equal(hash.digest('hex'), sum);
  }
});

test('odd answers from a machine neither hang a screen nor stop Desktop', async t => {
  const { m, id, gateways, ask } = await setup(t, { improveEvery: 1e9 });
  assert.equal((await ask('/v1/tubs')).status, 200);
  const gateway = gateways.open.get(id), origin = gateways.origin(id);
  let cut = false;
  m.extra = async (req, res, url) => {
    // A switch of protocols nobody asked for.
    if (url.pathname === '/v1/odd') { req.socket.write('HTTP/1.1 101 Sure\r\nConnection: upgrade\r\nUpgrade: odd\r\n\r\n'); return true; }
    // Cut off with the first bytes of its answer.
    if (url.pathname === '/v1/cut' && cut) { res.writeHead(200, { 'content-length': 50000 }); res.write('x'); setImmediate(() => req.socket.destroy()); return true; }
    return false;
  };
  await assert.rejects(ask('/v1/odd', { method: 'POST' }), error => error.name !== 'TimeoutError');
  cut = true;
  for (let i = 0; i < 20; i++) await assert.rejects(ask('/v1/cut').then(reply => reply.text()), error => error.name !== 'TimeoutError');
  // A refused terminal passes on that it was refused and no more, and the
  // connection it leaves behind can break.
  const upgrades = m.upgrade;
  for (const say of ['HTTP/1.1 200 OK\r\nSet-Cookie: tubd_session=secret\r\nContent-Length: 2\r\n\r\nno', 'HTTP/1.1 403 No\r\nX-Inside: secret\r\nContent-Length: 0\r\n\r\n']) {
    m.upgrade = socket => { socket.write(say); return true; };
    const raw = connect({ port: Number(new URL(origin).port), host: '127.0.0.1' });
    let text = '';
    raw.on('data', data => { text += data; }).on('error', () => {});
    raw.write('GET /v1/tubs/notes/terminal?service=web HTTP/1.1\r\nHost: ' + new URL(origin).host + '\r\nOrigin: ' + origin + '\r\nCookie: ' + gateways.cookie(id) +
      '\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ' + 'a'.repeat(22) + '==\r\n\r\n');
    await once(raw, 'close');
    assert.match(text, say.includes('403') ? /^HTTP\/1\.1 403 / : /^HTTP\/1\.1 502 /);
    assert(!text.includes('secret'));
    gateway.route.session.destroy(new Error('broken'));
    await until(async () => (await ask('/v1/tubs').catch(() => ({}))).status === 200, 'It connects again');
  }
  m.upgrade = upgrades;
});

// Node ends the whole process with an assertion when HTTP/2 or TLS loses a
// stream that is no real socket while it writes to it. Both ends are here.
test('a connection that is cut at full speed never stops either end', async t => {
  const { m, id, gateways, ask } = await setup(t, { improveEvery: 1e9 });
  const part = Buffer.alloc(256 << 10, 5);
  m.extra = async (req, res, url) => {
    if (url.pathname !== '/v1/flood') return false;
    req.resume();
    res.on('error', () => {});
    res.writeHead(200);
    const more = () => { while (!res.destroyed && res.write(part)); };
    res.on('drain', more);
    more();
    return true;
  };
  assert.equal((await ask('/v1/tubs')).status, 200);
  const gateway = gateways.open.get(id);
  let cuts = 0;
  for (const route of ['connect', 'direct']) for (let round = 0; round < 24; round++) {
    m.away = route === 'connect';
    if (m.away) for (const link of gateway.links) if (link.via === 'direct') link.close();
    if (route === 'direct') { gateway.improveEvery = 0; await until(() => { gateways.wake(); return gateways.via(id) === 'direct'; }, 'direct'); }
    const stop = new AbortController();
    const flows = Array.from({ length: 4 }, (_, i) => (async () => {
      const reply = await fetch(gateways.origin(id) + '/v1/flood', { method: 'POST', duplex: 'half', signal: stop.signal,
        headers: { cookie: gateways.cookie(id), 'x-tubd-csrf': '1' }, body: i % 2 ? Buffer.alloc(24 << 20, 1) : undefined });
      for await (const _ of reply.body);
    })().catch(() => {}));
    await delay(8 + round * 3);
    const link = [...gateway.links].find(l => l.via === route);
    if (link) {
      cuts++;
      if (round % 3 === 0) link.socket.terminate();
      else if (round % 3 === 1) for (const ws of route === 'direct' ? m.desktop.ws.clients : m.remote.tunnels) ws.terminate();
      else link.close();
    }
    stop.abort();
    await Promise.all(flows);
    assert.equal((await ask('/v1/tubs')).status, 200, route + ' comes back');
  }
  assert.ok(cuts > 30, 'Cut ' + cuts + ' times');
  await gateways.close();
  await until(() => !m.desktop.links.size, 'The machine keeps no dead links');
});

test('an open terminal survives the move to a shorter route', async t => {
  const { m, id, gateways, ask } = await setup(t, { improveEvery: 1e9 });
  await ask('/v1/instance');
  const gateway = gateways.open.get(id);
  // The first look for a shorter way starts right after signing in.
  await until(() => gateways.via(id) === 'direct', 'direct');
  for (const link of gateway.links) link.close();
  m.away = true;
  await ask('/v1/tubs');
  assert.equal(gateways.via(id), 'connect');
  const origin = gateways.origin(id);
  const shell = new WebSocket(origin.replace('http', 'ws') + '/v1/tubs/notes/terminal?service=web', { headers: { origin, cookie: gateways.cookie(id) } });
  let text = '';
  shell.on('message', data => { text += data; });
  await once(shell, 'open');
  m.away = false;
  await gateway.wake();
  assert.equal(gateways.via(id), 'direct');
  assert.equal(gateway.links.size, 2);
  shell.send(Buffer.from('uname -a\r'));
  await until(() => text.includes('GNU/Linux'), 'It keeps going on the old route');
  shell.terminate();
  await until(() => gateway.links.size === 1, 'Then that one closes');
});

test('nothing is sent twice, and a machine that is away fails fast', async t => {
  const { m, id, gateways, ask } = await setup(t);
  await ask('/v1/instance');
  let writes = 0;
  m.extra = async (req, res, url) => {
    if (url.pathname !== '/v1/change') return false;
    writes++;
    req.socket.destroy();
    return true;
  };
  await assert.rejects(ask('/v1/change', { method: 'POST', body: '{}' }), error => error.cause.code === 'UND_ERR_SOCKET');
  assert.equal(writes, 1);
  assert.equal((await ask('/v1/tubs')).status, 200, 'Other requests carry on');
  // Off, or without a network.
  m.away = true;
  m.remote.close();
  for (const link of gateways.open.get(id).links) link.close();
  await assert.rejects(ask('/v1/tubs'), error => error.cause.code === 'UND_ERR_SOCKET');
  const began = Date.now();
  await assert.rejects(ask('/v1/tubs'));
  assert.ok(Date.now() - began < 300);
  assert.equal(gateways.via(id), undefined);
});

test('turning off remote control on the machine locks Desktop out at once', async t => {
  const { m, id, gateways, ask } = await setup(t);
  await ask('/v1/instance');
  await until(() => gateways.via(id) === 'direct', 'direct');
  const { token } = gateways.open.get(id).session;
  await m.remote.connect({ scope: 'revoke' });
  assert.equal(m.auth.checkSession(token), false);
  await assert.rejects(ask('/v1/tubs'));
  assert.equal(gateways.refused(id), 403);
});

test('another app with the person’s Shebang login gets nothing, and an expired one is renewed', async t => {
  const other = await setup(t, { token: () => 'test-other' });
  await assert.rejects(other.ask('/v1/instance'));
  assert.deepEqual(other.m.routes, []);
  const renewed = await setup(t, { token: rejected => rejected === 'test-old' ? 'test-one' : 'test-old' });
  assert.equal((await renewed.ask('/v1/instance')).status, 200);
  assert.deepEqual(renewed.seen.tokens, [undefined, 'test-old']);
});

test('signing out gives the session back and closes the address', async t => {
  const { m, id, gateways, ask, seen } = await setup(t);
  await ask('/v1/instance');
  const { token } = gateways.open.get(id).session, origin = gateways.origin(id), cookie = gateways.cookie(id);
  await gateways.sync([]);
  assert.equal(gateways.origin(id), undefined);
  await until(() => !m.auth.checkSession(token), 'The session ends');
  await assert.rejects(fetch(origin + '/v1/instance', { headers: { cookie } }));
  // Its place may be taken by something else next time.
  const squatter = createServer(() => assert.fail('Nothing is sent here')).listen(seen.ports[id], '127.0.0.1');
  await once(squatter, 'listening');
  await gateways.sync([id]);
  assert.notEqual(gateways.origin(id), origin);
  assert.equal((await ask('/v1/instance')).status, 200);
  squatter.close();
});
