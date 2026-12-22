// Sign-in providers against in-memory stand-ins for sherlock and Clerk.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { TubError } from '../src/errors.ts';
import { accountRequired, MetaError, parseMeta } from '../src/meta.ts';
import { clerkFrontendApi, Providers, sherlockRedirects, tubAuthUrls } from '../src/providers.ts';
import { setEnv } from '../src/store.ts';
import { fakeAuthApis as fakeApis, PK, SK } from './fakes.ts';

const rejectsWith = (p: Promise<unknown>, status: number, match?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TubError && e.status === status && (!match || match.test(e.message)));

describe('tub.yaml auth', () => {
  const base = 'name: notes\npublic: {service: app, port: 3000}\n';
  it('takes a provider name, or a mapping with callbacks', () => {
    assert.deepEqual(parseMeta(base + 'auth: sherlock\n').auth, { provider: 'sherlock', callbacks: ['/auth/callback'] });
    assert.deepEqual(parseMeta(base + 'auth: {provider: custom, callbacks: [/login/cb, /cb]}\n').auth, { provider: 'custom', callbacks: ['/login/cb', '/cb'] });
    assert.equal(parseMeta(base + 'auth: default\n').auth?.provider, 'default');
    assert.equal(parseMeta(base + 'auth: shebang\n').auth?.provider, 'sherlock', 'shebang is the name people use');
    assert.equal(parseMeta(base + 'auth: {provider: shebang}\naccount: /settings/account\n').account, '/settings/account');
  });
  it('needs an account page on deploy only when users sign in with their shebang account', () => {
    const need = (yaml: string, fallback?: 'sherlock' | 'clerk') => accountRequired(parseMeta(base + yaml), fallback);
    assert.match(need('auth: sherlock\n') ?? '', /account: \/settings\/account/);
    assert.match(need('auth: default\n', 'sherlock') ?? '', /shebang account/);
    assert.equal(need('auth: sherlock\naccount: /me\n'), undefined);
    assert.equal(need('auth: default\n', 'clerk'), undefined);
    assert.equal(need('auth: clerk\n'), undefined);
    assert.equal(need('auth: custom\n'), undefined);
    assert.equal(need(''), undefined);
    assert.throws(() => parseMeta(base + 'account: settings\n'), MetaError);
    assert.throws(() => parseMeta(base + 'account: https://evil.example/x\n'), MetaError);
  });
  it('refuses unknown providers, bad callbacks and auth without a public service', () => {
    assert.throws(() => parseMeta(base + 'auth: firebase\n'), MetaError);
    assert.throws(() => parseMeta(base + 'auth: {provider: clerk, callbacks: [https://evil.example/cb]}\n'), MetaError);
    assert.throws(() => parseMeta('name: notes\nauth: sherlock\n'), MetaError);
    assert.throws(() => parseMeta(base + 'auth: {provider: shebang, login: https://evil.example/}\n'), MetaError);
  });
  it('takes the path that starts sign-in, for test sign-ins', () => {
    assert.equal(parseMeta(base + 'auth: {provider: shebang, login: /login}\naccount: /me\n').auth?.login, '/login');
    assert.equal(parseMeta(base + 'auth: shebang\n').auth?.login, undefined);
  });
});

describe('sherlock test users', () => {
  // sherlock's /oauth/v1/test-users, in memory, for one client.
  const fakeTestUsers = (opts: { missing?: boolean } = {}) => {
    const users: { id: string; email: string; name: string; created_at: string; expires_at: string }[] = [];
    const seen: string[] = [];
    let n = 0;
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';
      seen.push(`${method} ${u.pathname}`);
      const auth = new Headers(init?.headers).get('authorization');
      if (opts.missing) return new Response('<html>404</html>', { status: 404 });
      if (auth !== `Basic ${Buffer.from('cid:sec').toString('base64')}`) return Response.json({ error: 'invalid_client', message: 'Authenticate as the app' }, { status: 401 });
      const m = /^\/oauth\/v1\/test-users(?:\/([^/]+))?(\/sign-in)?$/.exec(u.pathname);
      if (!m) return new Response('no', { status: 404 });
      if (method === 'GET') return Response.json({ test_users: users, limit: 3 });
      if (method === 'POST' && !m[1]) {
        const t = Date.parse('2026-12-11T00:00:00Z') + ++n * 1000;
        const user = { id: `u${n}`, email: `test-${n}@test-users.shebang.invalid`, name: 'Test user', created_at: new Date(t).toISOString(), expires_at: new Date(t + 86_400_000).toISOString() };
        users.push(user);
        return Response.json(user, { status: 201 });
      }
      if (method === 'DELETE') {
        users.splice(users.findIndex((x) => x.id === m[1]), 1);
        return Response.json({ deleted: true, id: m[1] });
      }
      const body = JSON.parse(String(init?.body));
      return Response.json({ url: `https://auth.shebang.pro/oauth/test-login?ticket=${m[1]}:${body.start_url}`, expires_at: '2026-12-11T00:05:00Z' });
    };
    return { users, seen, fetch: fetch as typeof globalThis.fetch };
  };
  const now = Date.parse('2026-12-11T01:00:00Z');

  it('makes a test user once, then uses it again, and links from the start page', async () => {
    const f = fakeTestUsers();
    const p = new Providers(os.tmpdir(), { fetch: f.fetch });
    const first = await p.sherlockTestLogin({ id: 'cid', secret: 'sec' }, 'https://notes.example.com/login', { now });
    assert.equal(first.user.id, 'u1');
    assert.match(first.url, /ticket=u1:https:\/\/notes\.example\.com\/login$/);
    assert.equal(first.linkExpiresAt, '2026-12-11T00:05:00Z');
    const again = await p.sherlockTestLogin({ id: 'cid', secret: 'sec' }, 'https://notes.example.com/', { now });
    assert.equal(again.user.id, 'u1', 'the same test user');
    assert.equal(f.users.length, 1);
    assert.equal((await p.sherlockTestLogin({ id: 'cid', secret: 'sec' }, 'https://notes.example.com/', { now, fresh: true })).user.id, 'u2');
    assert.ok(f.seen.every((x) => x.startsWith('GET /oauth/v1/') || x.startsWith('POST /oauth/v1/')), 'only the test-users API, on the issuer\'s origin');
  });
  it('makes a new one when the last is about to expire, deleting the oldest at the limit', async () => {
    const f = fakeTestUsers();
    const p = new Providers(os.tmpdir(), { fetch: f.fetch });
    for (let i = 0; i < 3; i++) await p.sherlockTestLogin({ id: 'cid', secret: 'sec' }, 'https://n.example.com/', { now, fresh: true });
    const late = Date.parse('2026-12-11T23:55:00Z');
    const r = await p.sherlockTestLogin({ id: 'cid', secret: 'sec' }, 'https://n.example.com/', { now: late });
    assert.equal(r.user.id, 'u4');
    assert.deepEqual(f.users.map((u) => u.id), ['u2', 'u3', 'u4'], 'the oldest made room');
  });
  it('says plainly when sherlock has no test users yet, or the credentials are wrong', async () => {
    await rejectsWith(new Providers(os.tmpdir(), { fetch: fakeTestUsers({ missing: true }).fetch }).sherlockTestLogin({ id: 'cid', secret: 'sec' }, 'https://n.example.com/'), 501, /does not offer test users yet/);
    await rejectsWith(new Providers(os.tmpdir(), { fetch: fakeTestUsers().fetch }).sherlockTestLogin({ id: 'cid', secret: 'bad' }, 'https://n.example.com/'), 400, /401/);
  });
});

describe('helpers', () => {
  it('decodes the Clerk frontend API from a publishable key', () => {
    assert.equal(clerkFrontendApi(PK), 'happy-cat-12.clerk.accounts.dev');
    assert.equal(clerkFrontendApi('pk_test_bm9wZQ=='), undefined);
    assert.equal(clerkFrontendApi('sk_test_x'), undefined);
  });
  it('builds callback URLs per address, and keeps only those sherlock accepts', () => {
    const { redirects, origins } = tubAuthUrls(['https://notes.example.com', 'http://192.168.1.5:20001'], ['/auth/callback']);
    assert.deepEqual(redirects, ['https://notes.example.com/auth/callback', 'http://192.168.1.5:20001/auth/callback']);
    assert.deepEqual(origins, ['https://notes.example.com', 'http://192.168.1.5:20001']);
    assert.deepEqual(tubAuthUrls(['https://home.tubs.dev/notes/'], ['/auth/callback']), {
      redirects: ['https://home.tubs.dev/notes/auth/callback'], origins: ['https://home.tubs.dev'],
    });
    assert.deepEqual(sherlockRedirects([...redirects, 'http://localhost:20001/auth/callback']), [
      'https://notes.example.com/auth/callback',
      'http://localhost:20001/auth/callback',
    ]);
  });
  it('setEnv replaces keys in place, appends new ones and keeps the file private', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-env-'));
    const f = path.join(dir, '.env');
    await writeFile(f, '# secrets\nA=1\nTUB_AUTH_PROVIDER=clerk\nB=2\n');
    await setEnv(f, { TUB_AUTH_PROVIDER: 'custom', C: 'x=y' });
    assert.equal(await readFile(f, 'utf8'), '# secrets\nA=1\nTUB_AUTH_PROVIDER=custom\nB=2\nC=x=y\n');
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

  it('starts with every provider on and sherlock the default, as none needs setting up', async () => {
    const p = await make();
    const st = p.status();
    assert.equal(st.default, 'sherlock');
    assert.deepEqual(st.providers.map((x) => [x.id, x.enabled]), [['sherlock', true], ['clerk', true], ['custom', true]]);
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

  it('custom: connects nothing, and gives each tub a secret of its own', async () => {
    const p = await make();
    await p.update({ enabled: ['sherlock', 'clerk', 'custom'] });
    const before = api.s.sherlockClients.length;
    const a = await p.provision('custom', 'notes', ['https://notes.example.com/cb'], ['https://notes.example.com']);
    const b = await p.provision('custom', 'other', [], []);
    assert.equal(a.env.TUB_AUTH_PROVIDER, 'custom');
    assert.match(a.env.TUB_AUTH_SECRET ?? '', /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(a.env.TUB_AUTH_SECRET, b.env.TUB_AUTH_SECRET);
    assert.equal(a.client, undefined);
    assert.equal(api.s.sherlockClients.length, before, 'no provider is called');
    assert.equal(await p.readdress('custom', 'notes', undefined, ['https://n2.example.com/cb'], ['https://n2.example.com']), undefined, 'a new address keeps the secret');
  });

  it('an instance from before Auth0 was removed loses it and gains custom', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-providers-old-'));
    await writeFile(path.join(d, 'auth-providers.json'), JSON.stringify({ default: 'auth0', enabled: ['sherlock', 'auth0'], auth0: { domain: 't.auth0.com', clientId: 'a', clientSecret: 'old-secret' } }));
    const p = new Providers(d, { fetch: api.fetchFn });
    await p.init();
    const st = p.status();
    assert.deepEqual(st.providers.map((x) => [x.id, x.enabled]), [['sherlock', true], ['clerk', false], ['custom', true]]);
    assert.equal(st.default, 'sherlock');
    await p.update({});
    assert.ok(!(await readFile(path.join(d, 'auth-providers.json'), 'utf8')).includes('old-secret'), 'the Auth0 keys are forgotten');
    await rm(d, { recursive: true, force: true });
  });

  it('without the Shebang services agreement Sherlock is blocked: not on, not the default, not given to a tub', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-providers-consent-'));
    let agreed = false;
    const p = new Providers(d, { fetch: api.fetchFn, consent: () => agreed });
    await p.init();
    let st = p.status();
    const sherlock = () => st.providers.find((x) => x.id === 'sherlock')!;
    assert.deepEqual([sherlock().enabled, sherlock().blocked], [false, true]);
    assert.equal(st.default, 'clerk', 'the default moves to the next provider that is on');
    await rejectsWith(p.provision('sherlock', 'notes', ['https://notes.example.com/cb'], []), 409, /Shebang services/);
    // Saving while blocked leaves Sherlock as it was, so agreeing later brings it back.
    st = await p.update({ enabled: ['clerk', 'custom'] });
    agreed = true;
    st = p.status();
    assert.deepEqual([sherlock().enabled, sherlock().blocked, st.default], [true, undefined, 'sherlock']);
    // Turned off while agreed, it can't be turned back on once the agreement is withdrawn.
    st = await p.update({ enabled: ['clerk', 'custom'] });
    agreed = false;
    await rejectsWith(p.update({ enabled: ['sherlock', 'clerk'] }), 409, /agree to them first/);
    await rejectsWith(p.update({ enabled: ['sherlock'] }), 409);
    await rm(d, { recursive: true, force: true });
  });

  it('will not turn off a provider tubs use, and keeps one on', async () => {
    const p = await make();
    await rejectsWith(p.update({ enabled: ['sherlock', 'custom'] }, { clerk: ['notes'] }), 409, /used by notes/);
    await rejectsWith(p.update({ enabled: [] }), 400);
    await rejectsWith(p.update({ enabled: ['sherlock', 'okta'] }), 400, /unknown/);
    const st = await p.update({ enabled: ['sherlock', 'custom'] });
    assert.equal(st.default, 'sherlock', 'the default moves off a provider that was turned off');
    assert.ok(!(await readFile(path.join(dir, 'auth-providers.json'), 'utf8')).includes(SK), 'a turned-off provider forgets its keys');
  });
});
