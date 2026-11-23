// Shebang services (MQTT, TURN) for tubs: tub.yaml, connecting the owner's
// account (against a stand-in for services.shebang.pro), and giving tubs apps.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHandler, type Store } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { MetaError, parseMeta } from '../src/meta.ts';
import { ShebangServices } from '../src/shebang-services.ts';
import { WebAssets } from '../src/web.ts';
import { fakeShebangServices } from './fakes.ts';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

describe('tub.yaml shebang services', () => {
  it('reads a list (or one name) of shebang services', () => {
    assert.deepEqual(parseMeta('name: chat\nshebang: [mqtt, turn, mqtt]\n').shebang, ['mqtt', 'turn']);
    assert.deepEqual(parseMeta('name: chat\nshebang: turn\n').shebang, ['turn']);
    assert.equal(parseMeta('name: chat\n').shebang, undefined);
    assert.throws(() => parseMeta('name: chat\nshebang: [redis]\n'), MetaError);
  });
});

describe('connecting shebang services and provisioning apps', () => {
  let dir: string;
  let base: string;
  let server: http.Server;
  let auth: Auth;
  let session: string;
  const fake = fakeShebangServices();
  let services: ShebangServices;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-services-'));
    auth = new Auth(dir);
    await auth.init();
    session = await auth.setup('owner', 'a long enough password');
    services = new ShebangServices(dir, { url: 'https://services.test', fetch: fake.fetchFn as typeof fetch, instanceId: () => 'e6d385' });
    await services.init();
    server = http.createServer(
      createHandler({
        store: {} as Store,
        auth,
        web: await WebAssets.load(webDir),
        downloads: new Downloads(),
        instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
        onboarding: { done: true, finish: async () => undefined },
        services,
      }),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const ownerHeaders = () => ({ cookie: `tubd_session=${session}`, 'x-tubd-csrf': '1', 'content-type': 'application/json' });

  async function connect() {
    const r = await fetch(`${base}/v1/services/connect`, { method: 'POST', headers: ownerHeaders(), body: JSON.stringify({ origin: base }) });
    assert.equal(r.status, 200, await r.clone().text());
    const { url } = (await r.json()) as { url: string };
    assert.match(url, /^https:\/\/services\.test\/v1\/connect\?/);
    assert.equal(new URL(url).searchParams.get('redirect_uri'), `${base}/v1/services/callback`);
    const browser = r.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith('tubd_services='))!;
    const back = new URL(fake.consent(url));
    return { back, browser };
  }

  it('only the owner connects, and only back to the address they came to', async () => {
    const asKey = await fetch(`${base}/v1/services/connect`, { method: 'POST', headers: { authorization: `Bearer ${auth.apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ origin: base }) });
    assert.equal(asKey.status, 403);
    const elsewhere = await fetch(`${base}/v1/services/connect`, { method: 'POST', headers: ownerHeaders(), body: JSON.stringify({ origin: 'https://evil.example' }) });
    assert.equal(elsewhere.status, 400);
  });

  it('connects with PKCE in the browser that started it, then reports the account', async () => {
    const { back, browser } = await connect();
    const stolen = await fetch(base + back.pathname + back.search, { redirect: 'manual', headers: { cookie: 'tubd_services=someone-else' } });
    assert.equal(stolen.status, 302);
    assert.match(stolen.headers.get('location')!, /error=/);
    assert.equal(services.connected, false);

    const again = await connect();
    const done = await fetch(base + again.back.pathname + again.back.search, { redirect: 'manual', headers: { cookie: again.browser } });
    assert.equal(done.status, 302);
    assert.equal(done.headers.get('location'), '/#/settings');
    assert.equal(services.connected, true);

    const st = (await (await fetch(`${base}/v1/services`, { headers: { authorization: `Bearer ${auth.apiKey}` } })).json()) as { connected: boolean; email: string; tier: string; services: { id: string; guide: string }[] };
    assert.deepEqual([st.connected, st.email, st.tier], [true, 'owner@example.com', 'free']);
    assert.deepEqual(st.services.map((x) => x.id), ['mqtt', 'turn']);
  });

  it('gives a tub an app once, rotating only when its .env lost the secrets', async () => {
    const first = await services.provision('chat', ['mqtt', 'turn'], false);
    assert.equal(first.created, true);
    assert.equal(fake.state.apps.has('chat@e6d385'), true);
    assert.equal(first.env.SHEBANG_APP_KEY, fake.state.apps.get('chat@e6d385')!.key);
    assert.equal(first.env.MQTT_PASSWORD, fake.state.apps.get('chat@e6d385')!.mqtt.password);
    assert.equal(first.env.MQTT_TOPIC_PREFIX, `apps/${first.id}/`);
    assert.equal(first.env.SHEBANG_TURN_URL, 'https://services.test/v1/turn/credentials');

    const redeploy = await services.provision('chat', ['mqtt', 'turn'], true);
    assert.equal(redeploy.created, false);
    assert.equal(redeploy.env.SHEBANG_APP_KEY, undefined, 'secrets the tub already has are left alone');
    assert.equal(redeploy.id, first.id);

    const lost = await services.provision('chat', ['turn'], false);
    assert.notEqual(lost.env.SHEBANG_APP_KEY, first.env.SHEBANG_APP_KEY);
    assert.equal(lost.env.MQTT_URL, undefined, 'only the services the tub asks for');

    await services.release('chat');
    await services.release('chat'); // already gone is fine
    assert.deepEqual(fake.state.deleted, ['chat@e6d385']);
  });

  it('disconnecting revokes the key; provisioning then asks to connect', async () => {
    const r = await fetch(`${base}/v1/services`, { method: 'DELETE', headers: ownerHeaders() });
    assert.equal(r.status, 200);
    assert.equal(services.connected, false);
    assert.equal(fake.state.revoked.length, 1);
    await assert.rejects(services.provision('chat', ['mqtt'], false), /connect shebang services in Settings/);
  });
});
