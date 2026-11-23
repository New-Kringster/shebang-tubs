// Sign-in providers against in-memory stand-ins for sherlock, Clerk and Auth0.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { TubError } from '../src/errors.ts';
import { MetaError, parseMeta } from '../src/meta.ts';
import { AUTH0_CLI_CLIENT_ID, AUTH0_TUBD_SCOPES, auth0TenantDomain, clerkFrontendApi, Providers, sherlockRedirects, tubAuthUrls } from '../src/providers.ts';
import { setEnv } from '../src/store.ts';
import { AUTH0, AUTH0_USER_TOKEN, fakeAuthApis as fakeApis, jwt, PK, SK } from './fakes.ts';

const rejectsWith = (p: Promise<unknown>, status: number, match?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TubError && e.status === status && (!match || match.test(e.message)));

describe('tub.yaml auth', () => {
  const base = 'name: notes\npublic: {service: app, port: 3000}\n';
  it('takes a provider name, or a mapping with callbacks', () => {
    assert.deepEqual(parseMeta(base + 'auth: sherlock\n').auth, { provider: 'sherlock', callbacks: ['/auth/callback'] });
    assert.deepEqual(parseMeta(base + 'auth: {provider: auth0, callbacks: [/login/cb, /cb]}\n').auth, { provider: 'auth0', callbacks: ['/login/cb', '/cb'] });
    assert.equal(parseMeta(base + 'auth: default\n').auth?.provider, 'default');
  });
  it('refuses unknown providers, bad callbacks and auth without a public service', () => {
    assert.throws(() => parseMeta(base + 'auth: firebase\n'), MetaError);
    assert.throws(() => parseMeta(base + 'auth: {provider: clerk, callbacks: [https://evil.example/cb]}\n'), MetaError);
    assert.throws(() => parseMeta('name: notes\nauth: sherlock\n'), MetaError);
  });
});

describe('helpers', () => {
  it('reads the tenant from an Auth0 Management API token', () => {
    assert.equal(auth0TenantDomain(AUTH0_USER_TOKEN), AUTH0.domain);
    assert.throws(() => auth0TenantDomain(jwt({ aud: 'https://evil.example/userinfo' })), TubError);
    assert.throws(() => auth0TenantDomain('garbage'), TubError);
  });
  it('decodes the Clerk frontend API from a publishable key', () => {
    assert.equal(clerkFrontendApi(PK), 'happy-cat-12.clerk.accounts.dev');
    assert.equal(clerkFrontendApi('pk_test_bm9wZQ=='), undefined);
    assert.equal(clerkFrontendApi('sk_test_x'), undefined);
  });
  it('builds callback URLs per address, and keeps only those sherlock accepts', () => {
    const { redirects, origins } = tubAuthUrls(['https://notes.example.com', 'http://192.168.1.5:20001'], ['/auth/callback']);
    assert.deepEqual(redirects, ['https://notes.example.com/auth/callback', 'http://192.168.1.5:20001/auth/callback']);
    assert.deepEqual(origins, ['https://notes.example.com', 'http://192.168.1.5:20001']);
    assert.deepEqual(sherlockRedirects([...redirects, 'http://localhost:20001/auth/callback']), [
      'https://notes.example.com/auth/callback',
      'http://localhost:20001/auth/callback',
    ]);
  });
  it('setEnv replaces keys in place, appends new ones and keeps the file private', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-env-'));
    const f = path.join(dir, '.env');
    await writeFile(f, '# secrets\nA=1\nTUB_AUTH_PROVIDER=clerk\nB=2\n');
    await setEnv(f, { TUB_AUTH_PROVIDER: 'auth0', C: 'x=y' });
    assert.equal(await readFile(f, 'utf8'), '# secrets\nA=1\nTUB_AUTH_PROVIDER=auth0\nB=2\nC=x=y\n');
    assert.equal((await stat(f)).mode & 0o777, 0o600);
    await rm(dir, { recursive: true });
  });
});

describe('Providers', () => {
  let dir: string;
  let api: ReturnType<typeof fakeApis>;
  const make = async () => {
    const p = new Providers(dir, { fetch: api.fetchFn });
    await p.init();
    return p;
  };
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-providers-'));
    api = fakeApis();
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('starts with sherlock (the default) and Clerk on, as neither needs setting up', async () => {
    const p = await make();
    const st = p.status();
    assert.equal(st.default, 'sherlock');
    assert.deepEqual(st.providers.map((x) => [x.id, x.enabled]), [['sherlock', true], ['clerk', true], ['auth0', false]]);
    assert.ok(st.providers.every((x) => x.guide && x.env.includes('TUB_AUTH_PROVIDER')));
  });

  it('sherlock: registers a confidential client per tub with only the addresses it accepts', async () => {
    const p = await make();
    const r = await p.provision('sherlock', 'notes', ['https://notes.example.com/auth/callback', 'http://192.168.1.5:20001/auth/callback'], []);
    assert.deepEqual(r.env, {
      TUB_AUTH_PROVIDER: 'sherlock',
      SHEBANG_AUTH_ISSUER: 'https://auth.shebang.pro/auth/v1',
      SHEBANG_AUTH_CLIENT_ID: 'sh-1',
      SHEBANG_AUTH_CLIENT_SECRET: 'sh-secret-1',
    });
    assert.deepEqual(api.s.sherlockClients[0].redirect_uris, ['https://notes.example.com/auth/callback']);
    assert.equal(api.s.sherlockClients[0].token_endpoint_auth_method, 'client_secret_post');
    await rejectsWith(p.provision('sherlock', 'notes', ['http://192.168.1.5:20001/auth/callback'], []), 409, /make the tub public/);
  });

  it('clerk: with nothing connected, each tub gets its own application to claim', async () => {
    const p = await make();
    await p.update({ enabled: ['sherlock'] });
    await rejectsWith(p.provision('clerk', 'notes', [], []), 409, /not connected/);
    const st = await p.update({ enabled: ['sherlock', 'clerk'] });
    assert.deepEqual(st.providers.find((x) => x.id === 'clerk')?.shared, false);
    const a = await p.provision('clerk', 'notes', [], []);
    const b = await p.provision('clerk', 'blog', [], []);
    assert.equal(a.env.TUB_AUTH_PROVIDER, 'clerk');
    const n = /^sk_test_app(\d+)$/.exec(a.env.CLERK_SECRET_KEY)?.[1];
    assert.ok(n, 'the new application\'s secret key');
    assert.equal(clerkFrontendApi(a.env.CLERK_PUBLISHABLE_KEY), `app-${n}.clerk.accounts.dev`);
    assert.equal(a.client, `app_${n}`);
    assert.equal(a.claimUrl, `https://dashboard.clerk.com/apps/claim?token=claim-${n}`);
    assert.notEqual(b.env.CLERK_SECRET_KEY, a.env.CLERK_SECRET_KEY, 'tubs do not share an application');
    assert.equal(await p.clerkClaimed(a.env.CLERK_SECRET_KEY), false);
    api.s.clerkApps[0].claimed = true;
    assert.equal(await p.clerkClaimed(a.env.CLERK_SECRET_KEY), true);
    await rejectsWith(p.update({ enabled: ['sherlock', 'clerk'], clerk: { shared: true } }), 400, /publishable key and the secret key/);
  });

  it('clerk: refuses bad or mismatched keys of the owner\'s own app, then hands every tub those keys', async () => {
    const p = await make();
    await rejectsWith(p.update({ enabled: ['sherlock', 'clerk'], clerk: { publishableKey: 'nope', secretKey: SK } }), 400, /not a Clerk publishable key/);
    await rejectsWith(p.update({ enabled: ['sherlock', 'clerk'], clerk: { publishableKey: PK, secretKey: 'sk_live_x' } }), 400, /different Clerk instances/);
    await rejectsWith(p.update({ enabled: ['sherlock', 'clerk'], clerk: { publishableKey: PK, secretKey: 'sk_test_wrong' } }), 400, /secret key is invalid/);
    const st = await p.update({ enabled: ['sherlock', 'clerk'], default: 'clerk', clerk: { publishableKey: PK, secretKey: SK } });
    assert.equal(st.default, 'clerk');
    assert.equal(st.providers.find((x) => x.id === 'clerk')?.detail, 'happy-cat-12.clerk.accounts.dev');
    assert.ok(!JSON.stringify(st).includes(SK), 'status never shows secrets');
    assert.equal((await stat(path.join(dir, 'auth-providers.json'))).mode & 0o777, 0o600);
    assert.equal(st.providers.find((x) => x.id === 'clerk')?.shared, true);
    const r = await p.provision('clerk', 'notes', [], []);
    assert.deepEqual(r, { env: { TUB_AUTH_PROVIDER: 'clerk', CLERK_PUBLISHABLE_KEY: PK, CLERK_SECRET_KEY: SK } });
  });

  it('keeps stored secrets when the form leaves them blank, and survives a restart', async () => {
    const p = await make();
    assert.equal(p.default, 'clerk');
    await p.update({ enabled: ['sherlock', 'clerk'], clerk: { publishableKey: '', secretKey: '' } });
    assert.deepEqual((await p.provision('clerk', 'x', [], [])).env.CLERK_SECRET_KEY, SK);
  });

  it('auth0: refuses bad credentials, then creates one application per tub on every connection', async () => {
    const p = await make();
    await rejectsWith(p.update({ enabled: ['sherlock', 'clerk', 'auth0'], auth0: { ...AUTH0, clientSecret: 'wrong' } }), 400, /Auth0 answered 401/);
    await p.update({ enabled: ['sherlock', 'clerk', 'auth0'], auth0: { ...AUTH0, domain: 'https://Tenant.us.auth0.com/' } });
    const r = await p.provision('auth0', 'notes', ['https://notes.example.com/auth/callback'], ['https://notes.example.com']);
    assert.deepEqual(r.env, {
      TUB_AUTH_PROVIDER: 'auth0',
      AUTH0_DOMAIN: 'tenant.us.auth0.com',
      AUTH0_ISSUER_BASE_URL: 'https://tenant.us.auth0.com',
      AUTH0_CLIENT_ID: r.client,
      AUTH0_CLIENT_SECRET: r.env.AUTH0_CLIENT_SECRET,
    });
    const c = api.s.auth0Clients.get(r.client!)!;
    assert.equal(c.app_type, 'regular_web');
    assert.deepEqual(c.callbacks, ['https://notes.example.com/auth/callback']);
    assert.deepEqual(c.client_metadata, { 'shebang-tub': 'notes' });
    assert.deepEqual(api.s.enabled.filter((e) => e.client === r.client).map((e) => e.conn), ['con-db', 'con-google']);

    assert.equal(await p.readdress('auth0', 'notes', r.client, ['https://n2.example.com/cb'], ['https://n2.example.com']), undefined);
    assert.deepEqual(c.callbacks, ['https://n2.example.com/cb']);
    assert.deepEqual(c.web_origins, ['https://n2.example.com']);

    await p.release('auth0', 'other-tub', r.client);
    assert.ok(api.s.auth0Clients.has(r.client!), "never deletes another tub's application");
    await p.release('auth0', 'notes', r.client);
    assert.ok(!api.s.auth0Clients.has(r.client!));
  });

  it('connect auth0: the owner approves, tubd makes its own application with only the access it needs', async () => {
    const p = new Providers(dir, { fetch: api.fetchFn, instanceId: () => 'abc123' });
    await p.init();
    const started = await p.auth0Connect();
    assert.equal(started.state, 'waiting');
    assert.equal(started.code, 'ABCD-EFGH');
    assert.match(started.url ?? '', /^https:\/\/auth0\.auth0\.com\/activate\?user_code=/);
    assert.ok(!JSON.stringify(started).includes('dev-1'), 'the device code stays in tubd');
    assert.deepEqual(api.s.deviceScope.split(' '), ['openid', 'read:clients', 'create:clients', 'delete:clients', 'create:client_grants']);
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(p.auth0ConnectStatus().state, 'waiting', 'nothing happens until the owner approves');

    api.s.approved = true;
    const done = async () => {
      for (let i = 0; i < 40 && p.auth0ConnectStatus().state === 'waiting'; i++) await new Promise((r) => setTimeout(r, 100));
      return p.auth0ConnectStatus();
    };
    assert.deepEqual(await done(), { state: 'connected' });
    const mine = [...api.s.auth0Clients.values()].filter((c) => (c.client_metadata as Record<string, string>)?.['shebang-tubd'] === 'abc123');
    assert.equal(mine.length, 1);
    assert.equal(mine[0].app_type, 'non_interactive');
    assert.deepEqual(api.s.grants.at(-1), { client_id: mine[0].client_id, audience: `https://${AUTH0.domain}/api/v2/`, scope: AUTH0_TUBD_SCOPES });
    const st = p.status();
    assert.equal(st.providers.find((x) => x.id === 'auth0')?.enabled, true);
    assert.equal(st.providers.find((x) => x.id === 'auth0')?.detail, AUTH0.domain);
    const saved = await readFile(path.join(dir, 'auth-providers.json'), 'utf8');
    assert.ok(saved.includes(String(mine[0].client_secret)) && !saved.includes(AUTH0_USER_TOKEN), "keeps tubd's application, not the owner's token");

    const r = await p.provision('auth0', 'notes', ['https://notes.example.com/cb'], ['https://notes.example.com']);
    assert.equal(r.env.AUTH0_DOMAIN, AUTH0.domain);
    await p.release('auth0', 'notes', r.client);

    // Connecting again replaces tubd's application instead of piling them up.
    api.s.approved = false;
    await p.auth0Connect();
    api.s.approved = true;
    assert.equal((await done()).state, 'connected');
    const now = [...api.s.auth0Clients.values()].filter((c) => (c.client_metadata as Record<string, string>)?.['shebang-tubd'] === 'abc123');
    assert.equal(now.length, 1);
    assert.notEqual(now[0].client_id, mine[0].client_id);
    assert.equal(AUTH0_CLI_CLIENT_ID.length, 32);
  });

  it('will not turn off a provider tubs use, and keeps one on', async () => {
    const p = await make();
    await rejectsWith(p.update({ enabled: ['sherlock', 'auth0'] }, { clerk: ['notes'] }), 409, /used by notes/);
    await rejectsWith(p.update({ enabled: [] }), 400);
    await rejectsWith(p.update({ enabled: ['sherlock', 'okta'] }), 400, /unknown/);
    const st = await p.update({ enabled: ['sherlock', 'auth0'] });
    assert.equal(st.default, 'sherlock', 'the default moves off a provider that was turned off');
    assert.ok(!(await readFile(path.join(dir, 'auth-providers.json'), 'utf8')).includes(SK), 'a turned-off provider forgets its keys');
  });
});
