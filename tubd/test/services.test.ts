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
  let agreed = true;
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
        store: { servicesConsent: () => (agreed ? { agreed: true } : {}) } as unknown as Store,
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

  it('connecting needs the owner to have agreed to Shebang services', async () => {
    agreed = false;
    const r = await fetch(`${base}/v1/services/connect`, { method: 'POST', headers: ownerHeaders(), body: JSON.stringify({ origin: base }) });
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { error: string }).error, /agree to Shebang services/);
    agreed = true;
  });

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
    const profile = await fetch(base + '/v1/services?profile=true', { headers: ownerHeaders() });
    assert.equal((await profile.json()).avatar, 'https://avatars.githubusercontent.com/u/2');
    assert.equal((await services.status()).avatar, undefined);

    const st = (await (await fetch(`${base}/v1/services`, { headers: { authorization: `Bearer ${auth.apiKey}` } })).json()) as { connected: boolean; email: string; tier: string; services: { id: string; guide: string }[] };
    assert.deepEqual([st.connected, st.email, st.tier, (st as { access?: string }).access], [true, 'owner@example.com', 'free', 'beta']);
    assert.deepEqual(st.services.map((x) => x.id), ['mqtt', 'turn', 'email']);
  });

  it('refreshes a pre-photo session only from matching, consented Services accounts', async () => {
    const linked = { sub: 'owner-sub', email: 'owner@example.com' };
    await auth.linkShebang(linked);
    const cookie = 'tubd_session=' + await auth.loginShebang('browser', linked);
    const photo = async () => (await (await fetch(base + '/v1/session', { headers: { cookie } })).json()).shebangAvatar;
    assert.equal(auth.shebangAvatar, undefined);
    assert.equal(await photo(), fake.state.profile.avatar_url);
    assert.equal((await (await fetch(base + '/v1/session', { headers: ownerHeaders() })).json()).shebangAvatar, undefined);
    agreed = false;
    assert.equal(await photo(), undefined);
    agreed = true;
    assert.equal(await services.ownerAvatar('different-sub'), undefined);
    const original = fake.state.profile;
    fake.state.profile = { avatar_sub: linked.sub, avatar_url: null };
    assert.equal(await services.ownerAvatar(linked.sub), null);
    fake.state.profile = {};
    assert.equal(await services.ownerAvatar('different-sub'), undefined);
    assert.equal(await services.ownerAvatar(linked.sub), undefined);
    fake.state.profile = original;
    await auth.unlinkShebang();
  });

  it('an answer about an account that was replaced meanwhile is asked again', async () => {
    const inner = services as unknown as { fetch: typeof fetch; saved: { key: string; email?: string } };
    const [realFetch, realSaved, original] = [inner.fetch, inner.saved, fake.state.profile];
    fake.state.keys.add('another-account');
    let asked = 0;
    inner.fetch = async (...args) => {
      const res = await realFetch(...args);
      if (++asked === 1) {
        inner.saved = { ...realSaved, key: 'another-account', email: 'another@example.com' };
        fake.state.profile = { avatar_sub: 'someone-else', avatar_url: 'https://avatars.githubusercontent.com/u/3' };
      }
      return res;
    };
    try {
      const st = await services.status((sub) => sub === 'owner-sub');
      assert.equal(asked, 2);
      assert.deepEqual([st.sameAccount, st.avatar], [undefined, 'https://avatars.githubusercontent.com/u/3']);
    } finally {
      [inner.fetch, inner.saved, fake.state.profile] = [realFetch, realSaved, original];
      fake.state.keys.delete('another-account');
    }
  });

  it('says whether the services account is the one the owner signs in with, by its ID alone', async () => {
    const same = async (headers: Record<string, string> = ownerHeaders()) => {
      const st = await (await fetch(base + '/v1/services?profile=true', { headers })).json();
      assert.ok(!JSON.stringify(st).includes('owner-sub'), 'the ID itself stays here');
      return st.sameAccount;
    };
    const original = fake.state.profile;
    try {
      assert.equal(await same(), undefined, 'no shebang account linked');
      // The email differs, and the owner signed in with a password: neither matters.
      await auth.linkShebang({ sub: 'owner-sub', name: 'Sam Rivers' });
      assert.equal(await same(), true);
      assert.equal(await same({ authorization: `Bearer ${auth.apiKey}` }), undefined, 'agents are not told');
      fake.state.profile = {}; // a services server from before avatar_sub
      assert.equal(await same(), undefined);
      fake.state.profile = original;
      await auth.linkShebang({ sub: 'someone-else', email: 'owner@example.com' });
      assert.equal(await same(), undefined, 'the same email is no match');
    } finally {
      fake.state.profile = original;
      await auth.unlinkShebang();
    }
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
    assert.equal(lost.env.SHEBANG_EMAIL_URL, undefined);

    const mail = await services.provision('chat', ['email'], true);
    assert.equal(mail.env.SHEBANG_EMAIL_URL, 'https://services.test/v1/email');
    assert.equal(mail.env.SHEBANG_TURN_URL, undefined);

    await services.release('chat');
    await services.release('chat'); // already gone is fine
    assert.deepEqual(fake.state.deleted, ['chat@e6d385']);
  });

  it('a public account enters an access code before its tubs get services', async () => {
    fake.state.access = 'public';
    const again = await connect();
    await fetch(base + again.back.pathname + again.back.search, { redirect: 'manual', headers: { cookie: again.browser } });
    assert.equal(services.connected, true);
    assert.equal(services.beta, false);
    const status = async () => (await (await fetch(`${base}/v1/services`, { headers: ownerHeaders() })).json()) as { access: string };
    assert.equal((await status()).access, 'public');
    await assert.rejects(services.provision('cam', ['turn'], false), /beta: enter your access code in Settings/);

    const redeem = (code: string, headers: Record<string, string> = ownerHeaders()) => fetch(`${base}/v1/services/access-code`, { method: 'POST', headers, body: JSON.stringify({ code }) });
    assert.equal((await redeem('GOOD-CODE-123', { authorization: `Bearer ${auth.apiKey}`, 'content-type': 'application/json' })).status, 403, 'the owner, not an agent');
    const wrong = await redeem('nope');
    assert.equal(wrong.status, 400);
    assert.match(((await wrong.json()) as { error: string }).error, /not valid/);
    assert.equal((await redeem('  ')).status, 400);
    const ok = await redeem('good code 123');
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { access: string }).access, 'beta');
    assert.equal(services.beta, true);
    assert.equal((await services.provision('cam', ['turn'], false)).created, true);

    // Taken out of the beta later: the next refusal says so, and tubd remembers.
    fake.state.access = 'public';
    await assert.rejects(services.provision('cam2', ['turn'], false), /beta/);
    assert.equal(services.beta, false);
    fake.state.access = 'beta';
    assert.equal((await status()).access, 'beta');
    assert.equal(services.beta, true);
  });

  it('disconnecting revokes the key; provisioning then asks to connect', async () => {
    const r = await fetch(`${base}/v1/services`, { method: 'DELETE', headers: ownerHeaders() });
    assert.equal(r.status, 200);
    assert.equal(services.connected, false);
    assert.equal(fake.state.revoked.length, 2);
    await assert.rejects(services.provision('chat', ['mqtt'], false), /connect shebang services in Settings/);
  });
});
