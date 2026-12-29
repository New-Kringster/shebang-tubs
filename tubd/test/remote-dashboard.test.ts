import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHandler, type HandlerDeps } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { RemoteDashboard } from '../src/remote-dashboard.ts';

test('only the signed-in owner can opt in, from any address, and only with consent and a linked account', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'remote-owner-'));
  const auth = new Auth(dir);
  await auth.init();
  let consent = false;
  let calls = 0;
  const device = createServer((_req, res) => { calls++; res.writeHead(403).end(); });
  device.listen(0, '127.0.0.1');
  await once(device, 'listening');
  const remoteDashboard = new RemoteDashboard({
    dir, owner: () => auth.shebangSub, name: () => 'Local', consent: () => consent,
    localPort: (device.address() as AddressInfo).port,
    store: { async list() { return []; }, async start() { assert.fail(); }, async stop() { assert.fail(); } },
  });
  await remoteDashboard.init();
  const server = createServer(createHandler({ auth, remoteDashboard, store: {}, shebang: { start: async (origin: string) => ({ url: origin + '/approve', browser: 'b' }) } } as unknown as HandlerDeps));
  t.after(async () => {
    remoteDashboard.close();
    server.close();
    device.close();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1/remote-dashboard';
  const body = JSON.stringify({ enabled: true, code: 'e'.repeat(43) });
  const post = async (headers: Record<string, string>) => (await fetch(url, { method: 'POST', headers, body })).status;
  const csrf = { 'x-tubd-csrf': '1' };
  assert.equal(await post(csrf), 401);
  assert.equal(await post({ authorization: 'Bearer ' + auth.apiKey }), 403);
  const cookie = 'tubd_session=' + await auth.setup('owner', 'fixture-password');
  const owner = { cookie, ...csrf };
  const connect = url.replace('remote-dashboard', 'connect');
  for (const route of [connect, connect + '/sign-in']) {
    const send = (headers: Record<string, string>) => fetch(route, { method: 'POST', body: '{"scope":"show"}', headers });
    assert.equal((await send(csrf)).status, 401);
    assert.equal((await send({ authorization: 'Bearer ' + auth.apiKey })).status, 403);
    assert.equal((await send({ cookie })).status, 403);
  }
  assert.equal((await fetch(connect)).status, 401);
  assert.equal((await fetch(connect, { headers: { authorization: 'Bearer ' + auth.apiKey } })).status, 403);
  assert.equal((await fetch(connect, { headers: { cookie, 'x-forwarded-for': '192.0.2.1', 'x-forwarded-proto': 'https' } })).status, 200);
  // Turning it on needs the account's approval, which comes back to the address it was asked from.
  const away = { ...owner, 'x-forwarded-for': '192.0.2.1' }, host = new URL(url).host;
  const ask = async (origin: string) => { const r = await fetch(connect + '/sign-in', { method: 'POST', body: '{"scope":"manage"}', headers: { ...away, ...(origin ? { origin } : {}) } }); return [r.status, (await r.json()).url]; };
  assert.deepEqual(await ask('https://' + host), [200, 'https://' + host + '/approve']);
  for (const origin of ['https://evil.example', 'https://' + host + '.evil.example', '']) assert.equal((await ask(origin))[0], 403, origin);
  const state = await fetch(connect, { headers: { cookie } });
  assert.equal(state.status, 200);
  assert.equal((await state.json()).connected, false);
  assert.equal(await post({ cookie }), 403);
  assert.equal(await post(owner), 403);
  await auth.linkShebang({ sub: 'one' });
  assert.equal(await post(owner), 403);
  consent = true;
  const page = await fetch(url, { headers: owner });
  assert.equal(page.status, 200);
  const html = await page.text();
  const csp = page.headers.get('content-security-policy') ?? '';
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
  assert.ok(nonce && csp.includes("style-src 'nonce-" + nonce + "'"));
  assert.ok(csp.includes("connect-src 'self'") && csp.includes("form-action 'none'"));
  assert.ok(html.includes('<style nonce="' + nonce + '">') && html.includes('<script nonce="' + nonce + '">'));
  assert.ok(html.includes('id="tubbie"'));
  assert.ok(html.includes('data:font/woff2;base64,') && html.includes('prefers-reduced-motion'));
  assert.ok(!html.includes(auth.apiKey));
  assert.equal(calls, 0);
  assert.equal(await post(owner), 409);
  assert.equal(calls, 1);
  assert.equal(remoteDashboard.status().enabled, false);
  const file = path.join(dir, 'directory.json');
  for (const entry of [{ connect: false, sub: 'one' }, { connect: true, sub: 'two' }]) {
    await writeFile(file, JSON.stringify({ ...entry, key: 'tub_' + 'k'.repeat(43) }));
    assert.equal(await post(owner), 409);
    assert.equal(await remoteDashboard.directoryId(), undefined);
  }
  assert.equal(calls, 1);
  assert.equal((await fetch(url, { headers: owner, method: 'POST', body: '{"enabled":false}' })).status, 200);
});

test('offline revocation survives restart, never erases a newer approval and keeps visibility', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubs-revocation-'));
  const id = 'i_' + 'f'.repeat(20);
  const file = path.join(dir, 'remote-dashboard.json');
  const saved = async () => JSON.parse(await readFile(file, 'utf8'));
  let visible = false, outage = false;
  let grant: string | undefined;
  let delayed: Promise<void> | undefined;
  let attempts = 0;
  const device = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const input = body && JSON.parse(body);
    if (req.url === '/device/join') {
      grant = input.grant;
      visible = true;
    } else if (req.url === '/device/disable') {
      attempts++;
      if (outage) return res.writeHead(503).end();
      if (delayed) await delayed;
      if (grant !== input.grant) return res.writeHead(403).end();
      grant = undefined;
    } else if (req.url === '/device/hide') {
      if (outage) return res.writeHead(503).end();
      visible = false;
      grant = undefined;
    } else if (req.url !== '/device/presence') return res.writeHead(404).end();
    res.end(JSON.stringify({ id }));
  });
  device.listen(0, '127.0.0.1');
  await once(device, 'listening');
  let subject: string | undefined;
  const create = () => new RemoteDashboard({
    dir, owner: () => subject, name: () => 'Office', consent: () => true,
    bind: async sub => { subject = sub; }, localPort: (device.address() as AddressInfo).port,
    store: { async list() { return []; }, async start() { assert.fail(); }, async stop() { assert.fail(); } },
  });
  let remote = create();
  const restart = async () => { remote.close(); remote = create(); await remote.init(); };
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (let n = 0; n < 150; n++) {
      if (await check()) return;
      await new Promise(done => setTimeout(done, 25));
    }
    assert.fail('Timed out waiting for Connect to settle');
  };
  t.after(async () => {
    remote.close();
    device.close();
    await rm(dir, { recursive: true, force: true });
  });
  const enable = () => remote.connect({ scope: 'manage', code: 'x'.repeat(43), sub: 'one' });
  await remote.init();
  assert.equal((await enable()).enabled, true);
  outage = true;
  assert.equal((await remote.connect({ scope: 'revoke' })).enabled, false);
  assert.equal(attempts, 1);
  assert.ok(grant && visible);
  assert.equal((await saved()).revoked, true);

  outage = false;
  await restart();
  assert.equal(remote.status().enabled, false);
  await until(async () => !grant && !(await saved().catch(() => undefined)));
  assert.equal(attempts, 2);
  assert.equal((await remote.connection()).connected, true);
  assert.equal(visible, true);

  await enable();
  outage = true;
  await remote.connect({ scope: 'revoke' });
  const previous = grant;
  let release!: () => void;
  delayed = new Promise<void>(resolve => { release = resolve; });
  outage = false;
  await restart();
  await until(() => attempts === 4);
  await enable();
  assert.notEqual(previous, grant);
  release();
  await new Promise(done => setTimeout(done, 120));
  assert.equal((await saved()).grant, grant);
  assert.equal((await saved()).revoked, undefined);
  await restart();
  assert.equal(remote.status().enabled, true);

  outage = true;
  assert.equal((await remote.connect({ scope: 'hide' })).retiring, true);
  assert.equal(remote.status().enabled, false);
  assert.equal(subject, undefined);
  outage = false;
  await restart();
  await until(async () => !visible && !(await remote.connection()).retiring);
  assert.equal((await remote.connection()).connected, false);
  assert.equal(grant, undefined);
});

test('manual approvals and older Connect directories survive changing the login without changing the machine', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tubs-legacy-'));
  const id = 'i_' + 'z'.repeat(20);
  let hidden = 0, offline = false;
  const device = createServer((req, res) => {
    if (offline && req.url === '/device/presence') return res.writeHead(503).end();
    if (req.url === '/device/hide') hidden++;
    if (req.url === '/device') return res.writeHead(400).end();
    res.end(JSON.stringify({ id }));
  });
  device.listen(0, '127.0.0.1');
  await once(device, 'listening');
  t.after(async () => { device.close(); await rm(root, { recursive: true, force: true }); });

  for (const setup of ['new', 'manual', 'grant', 'visible', 'disabled', 'offline']) {
    offline = setup === 'offline';
    const dir = await mkdtemp(path.join(root, setup));
    const auth = new Auth(dir);
    await auth.init();
    const token = await auth.setupShebang({ sub: 'owner' });
    const directory = path.join(dir, 'directory.json');
    const entry = { sub: 'owner', connect: setup !== 'disabled', key: 'tub_' + 'm'.repeat(43), extra: 'preserved' };
    if (setup !== 'new') await writeFile(directory, JSON.stringify(entry));
    const current = async () => JSON.parse(await readFile(directory, 'utf8'));
    const build = () => new RemoteDashboard({
      dir, owner: () => auth.fleetSubject, bind: sub => auth.bindFleet(sub), consent: () => true,
      localPort: (device.address() as AddressInfo).port, name: () => 'Office',
      store: { async list() { return []; }, async start() { assert.fail(); }, async stop() { assert.fail(); } },
    });
    let remote = build();
    try {
      if (setup === 'new' || setup === 'manual' || setup === 'grant') {
        // Cover manual enable with a pre-existing record even before its first heartbeat.
        await remote.change({ enabled: true, code: 'w'.repeat(43) });
        assert.equal((await current()).id, id);
        if (setup !== 'new') assert.equal((await current()).extra, 'preserved');
        if (setup === 'grant') {
          await auth.bindFleet(undefined);
          await writeFile(directory, JSON.stringify(entry));
        }
      }
      if (setup === 'grant' || setup === 'visible' || setup === 'disabled' || offline) {
        remote = build();
        await remote.init();
        if (setup === 'visible') {
          for (let n = 0; n < 100 && !(await current()).id; ++n)
            await new Promise(done => setTimeout(done, 20));
        }
      }
      await auth.changePassword('', 'fixture-password', token, 'studio');
      assert.equal(auth.shebangSub, undefined);
      if (setup === 'disabled') {
        assert.equal(auth.fleetSubject, undefined);
        assert.equal((await remote.connection()).connected, false);
        continue;
      }
      assert.equal(auth.fleetSubject, 'owner', setup);
      if (offline) {
        const status = await remote.connection();
        assert.equal(status.connected, true);
        assert.equal(status.id, undefined);
        assert.equal(await remote.directoryId(), undefined);
        let withdrawals = 0;
        const handler = createHandler({
          auth, remoteDashboard: remote, store: { setServicesConsent: () => { withdrawals++; } },
          settings: { async sawOwnerAt() {} }, onboarding: { done: true }, activity: undefined,
          instance: {}, web: { serve: () => false },
        } as unknown as HandlerDeps);
        const local = createServer(handler);
        local.listen(0, '127.0.0.1');
        await once(local, 'listening');
        t.after(() => { local.close(); });
        const url = 'http://127.0.0.1:' + (local.address() as AddressInfo).port;
        const response = await fetch(url + '/v1/services/consent', { method: 'PUT', body: '{"agreed":false}',
          headers: { cookie: 'tubd_session=' + token, 'x-tubd-csrf': '1', 'content-type': 'application/json' } });
        assert.equal(response.status, 409);
        assert.match(await response.text(), /Turn off Connect in Fleet/);
        assert.equal(withdrawals, 0);
        assert.equal(hidden, 0);
        assert.equal((await remote.connect({ scope: 'hide' })).connected, false);
        assert.equal(auth.fleetSubject, undefined);
        continue;
      }
      await auth.linkShebang({ sub: 'owner' });
      await auth.unlinkShebang();
      assert.equal(auth.fleetSubject, 'owner');
      assert.equal((await current()).id, id);
      assert.equal((await remote.connection()).id, id);
      assert.equal((await remote.connection()).connected, true);
      assert.equal((await remote.connection()).enabled, setup !== 'visible');
      await assert.rejects(auth.linkShebang({ sub: 'someone-else' }), /Disconnect/);
    } finally { remote.close(); }
  }
  assert.equal(hidden, 1, 'only explicit Disconnect removes the entry');
});
