// Sign-in providers against in-memory stand-ins for sherlock and Clerk.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import { TubError } from '../src/errors.ts';
import { accountRequired, MetaError, parseMeta } from '../src/meta.ts';
import { clerkFrontendApi, PROVIDER_GUIDE, Providers, sherlockRedirects, tubAuthUrls } from '../src/providers.ts';
import { setEnv, TubStore } from '../src/store.ts';
import { StateFile, type TubRecord } from '../src/state.ts';
import { ShebangServices } from '../src/shebang-services.ts';
import { fakeAuthApis as fakeApis, fakeShebangServices, PK, SK } from './fakes.ts';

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
  it('takes a suite, trimmed, with the shebang account under either name', () => {
    const suite = (s: string, provider = 'shebang') => parseMeta(base + `auth: {provider: ${provider}, suite: ${s}}\n`).auth?.suite;
    assert.equal(suite('Postcard suite'), 'Postcard suite');
    assert.equal(suite('"  my-suite "', 'sherlock'), 'my-suite');
    assert.equal(suite('a'), 'a');
    // Characters are counted as the account server does: one for each emoji, not two.
    assert.equal(suite('\u{1F41F}'.repeat(60)), '\u{1F41F}'.repeat(60));
    assert.equal(suite(` ${'x'.repeat(60)} `), 'x'.repeat(60));
    assert.ok(!('suite' in parseMeta(base + 'auth: shebang\n').auth!));
  });
  it('refuses a suite with another provider, or a name the account server would refuse, showing how to write it', () => {
    const shown = (e: unknown) => e instanceof MetaError && e.message.includes('auth: { provider: shebang, suite: my-suite }');
    for (const p of ['clerk', 'custom', 'default']) assert.throws(() => parseMeta(base + `auth: {provider: ${p}, suite: my-suite}\n`), shown, p);
    for (const s of ['""', '"  "', '~', '7', '[a]', 'x'.repeat(61), '"a\\nb"', '"a\\tb"', '"a\\x7fb"', '"a\\u2028b"', '"a\\u202eb"']) {
      assert.throws(() => parseMeta(base + `auth: {provider: shebang, suite: ${s}}\n`), shown, s);
    }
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

  it('says what holds on both sides of the coming change', async () => {
    const guide = await readFile(new URL('../../guide/accounts.md', import.meta.url), 'utf8');
    assert.match(guide, /start with a coming change to shebang\s+accounts/);
    assert.match(guide, /Until then[^.]*`suite_id` is\s+absent/);
    assert.match(guide, /`name` can be the person's\s+email/);
    assert.match(guide, /belong on one instance/);
    assert.doesNotMatch(accountRequired(parseMeta('name: notes\npublic: {service: app, port: 3000}\nauth: shebang\n'), undefined)!, /account API/);
  });

  it('tells agents to ask for a name and picture, not the email or the wider account API', () => {
    assert.match(PROVIDER_GUIDE.sherlock, /scope "openid profile"/);
    assert.match(PROVIDER_GUIDE.sherlock, /don't ask for or rely on the email/);
    assert.doesNotMatch(PROVIDER_GUIDE.sherlock, /account API/);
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

describe('app suites', () => {
  let log: ReturnType<typeof mock.method>;
  before(() => void (log = mock.method(console, 'error', () => {})));
  after(() => log.mock.restore());

  const setup = async (opts: { consent?: () => boolean; connect?: boolean } = {}) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-suites-'));
    const api = fakeApis();
    await mkdir(path.join(root, 'p'));
    const providers = new Providers(path.join(root, 'p'), { fetch: api.fetchFn, ...opts });
    await providers.init();
    // Nobody owns an app until shebang services records it.
    api.s.owner = null;
    const services = fakeShebangServices();
    services.state.claim = api.claim;
    if (opts.connect !== false) {
      services.state.keys.add('shebang_acct_test');
      await writeFile(path.join(root, 'p', 'shebang-services.json'), JSON.stringify({ key: 'shebang_acct_test', connectedAt: '2026-01-01T00:00:00Z' }));
    }
    const shebang = new ShebangServices(path.join(root, 'p'), { url: 'https://services.test', fetch: services.fetchFn as typeof fetch });
    await shebang.init();
    const store = new TubStore({ dir: root, hostAddress: '192.0.2.7', portRange: [20000, 20999], providers, shebang });
    const file = new StateFile(store.stateDir);
    const priv = store as unknown as {
      syncAuth(n: string, d: string, m: unknown, r: TubRecord): Promise<unknown>;
      recordOwner(n: string, d: string, r: TubRecord): Promise<boolean>;
      syncSuites(n: string, recordedNow?: boolean): Promise<string[]>;
      compose(): unknown;
      remove(n: string): Promise<void>;
    };
    // No Docker here: removing a tub only has its folder and record to deal with.
    priv.compose = () => ({ down: async () => undefined });
    const rec = async (name: string) => (await file.read()).tubs[name];
    const edit = async (name: string, fn: (r: TubRecord) => void) => {
      const state = await file.read();
      fn(state.tubs[name]);
      await file.write(state);
    };
    /** What a deploy of `name` with this auth: does about sign-in and suites. Returns its notes and the suite calls it made. */
    const deploy = async (name: string, auth: string | undefined, o: { host?: string | null; preview?: boolean } = {}) => {
      const dir = path.join(store.tubsDir, name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'tub.yaml'), `name: ${name}\npublic: {service: app, port: 3000}\n${auth ? `auth: ${auth}\n` : ''}`);
      const state = await file.read();
      const r = (state.tubs[name] ??= { fixedPorts: [], createdAt: '2026-01-01T00:00:00Z', port: 20001, domain: `${name}.example.com` });
      if (o.host === null) delete r.domain;
      else if (o.host) r.domain = o.host;
      if (o.preview) r.preview = { of: 'notes', sha: 'x', title: '', url: '', author: '', branch: 'bee' } as TubRecord['preview'];
      await priv.syncAuth(name, dir, parseMeta(await readFile(path.join(dir, 'tub.yaml'), 'utf8')), r);
      const recordedNow = await priv.recordOwner(name, dir, r);
      await file.write(state);
      return sync(name, recordedNow);
    };
    const changes = () => api.s.suiteCalls.filter((c) => c.method !== 'GET');
    const sync = async (name: string, recordedNow = false) => {
      const from = api.s.suiteCalls.length;
      const notes = await priv.syncSuites(name, recordedNow);
      const made = api.s.suiteCalls.slice(from);
      return { notes, calls: made.filter((c) => c.method !== 'GET') };
    };
    /** The suites at the account server, by tub name: what people's apps are told. */
    const suites = async () => {
      const tubs = (await file.read()).tubs;
      const tubOf = (app: string) => Object.keys(tubs).find((n) => (api.s.appOf.get(tubs[n].auth?.client ?? '') ?? tubs[n].auth?.client) === app) ?? app;
      return Object.fromEntries(api.s.suites.map((x) => [x.name + (x.on ? '' : ' (off)'), [...x.apps].map(tubOf).sort()]));
    };
    const id = async (name: string) => (await rec(name)).auth!.client!;
    return { root, api, services, store, priv, file, rec, deploy, sync, changes, suites, id, done: () => rm(root, { recursive: true, force: true }) };
  };
  const inSuite = (s: string) => `{provider: shebang, suite: ${s}}`;
  const OFF = 'Suite "Post" is off. Its owner turned it off at auth.shebang.pro/account.';
  const NO_OWNER = 'Suite "Post" needs Shebang services connected in Settings.';
  const DIFFERENT = 'Suite "Post" needs all its tubs to have the same owner. Deploy each one again with Shebang services connected in Settings.';
  const ELSEWHERE = 'Suite "Post" can\'t take a tub whose app is in another suite. Take it out of that suite first.';
  const FAILED = 'Suite "Post" couldn\'t be updated. The next deploy tries again.';
  /** Each of these deployed into Post. */
  const withPost = async (...names: string[]) => {
    const t = await setup();
    for (const n of names) await t.deploy(n, inSuite('Post'));
    t.api.s.suiteCalls.length = 0;
    return t;
  };

  describe('the call', () => {
    const one = async () => {
      const t = await setup();
      await t.deploy('app', 'shebang');
      t.api.s.sherlockClients[0].client_secret = 'a:b c%d+é';
      const p = (t.store as unknown as { cfg: { providers: Providers } }).cfg.providers;
      return { ...t, p, client: { id: await t.id('app'), secret: 'a:b c%d+é' } };
    };
    it('puts the name and the other apps, with each half of the credentials percent-encoded, or turns the suite off', async () => {
      const t = await one();
      await t.deploy('bee', 'shebang');
      assert.deepEqual(await t.p.syncSuite(t.client, 'Post', [await t.id('bee')]), { answer: 'ok' });
      assert.deepEqual(await t.p.syncSuite(t.client, undefined, []), { answer: 'ok' });
      assert.deepEqual(t.api.s.suiteCalls, [{ method: 'PUT', client: 'sh-1', name: 'Post', apps: ['sh-2'] }, { method: 'DELETE', client: 'sh-1' }]);
      assert.deepEqual(await t.suites(), { 'Post (off)': ['app', 'bee'] });
      await t.done();
    });
    it('a server without the calls is nothing to note', async () => {
      const t = await one();
      t.api.s.suite = 'unsupported';
      assert.deepEqual(await t.p.syncSuite(t.client, 'Post', []), { answer: 'unsupported' });
      await t.done();
    });
    it('any other answer, a redirect or none has a note, and says no secret and no server words anywhere', async () => {
      const t = await one();
      log.mock.resetCalls();
      for (const mode of [500, 400, 409, 'unreachable', { redirect: 302 }, { redirect: 307 }] as const) {
        t.api.s.suite = mode;
        assert.deepEqual(await t.p.syncSuite(t.client, 'Post', []), { answer: 'failed', note: FAILED });
      }
      t.api.s.suite = 'ok';
      assert.deepEqual(await t.p.syncSuite({ ...t.client, secret: 'wrong' }, 'Post', []), { answer: 'unknown', note: FAILED });
      assert.deepEqual(await t.p.viewSuite({ ...t.client, secret: 'wrong' }), { answer: 'unknown' });
      assert.deepEqual(t.api.s.leaked, []);
      const lines = log.mock.calls.map((c) => String(c.arguments[0]));
      assert.equal(lines.length, 8);
      assert.match(lines[0], /500/);
      assert.ok(lines.every((l) => !l.includes(t.client.secret) && !l.includes('about')), lines.join('\n'));
      await t.done();
    });
    it('stops when the time is up', async () => {
      const t = await one();
      const p = new Providers(path.join(t.root, 'p'), { fetch: ((_u: unknown, init?: RequestInit) => (init?.signal?.aborted ? Promise.reject(new Error('aborted')) : Promise.resolve(Response.json({})))) as typeof fetch });
      assert.equal((await p.syncSuite(t.client, 'Post', [], AbortSignal.abort())).answer, 'failed');
      await t.done();
    });
  });

  it('two tubs with one suite name: one PUT names both, and an unchanged suite makes no call', async () => {
    const t = await setup();
    await t.deploy('app', inSuite('Post'));
    const { calls, notes } = await t.deploy('bee', inSuite('Post'));
    assert.deepEqual(calls, [{ method: 'PUT', client: await t.id('app'), name: 'Post', apps: [await t.id('bee')] }], 'as the one already in it');
    assert.deepEqual(notes, []);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
    for (const n of ['app', 'bee', 'app']) assert.deepEqual(await t.deploy(n, inSuite('Post')), { notes: [], calls: [] });
    const asked = t.api.s.suiteCalls.length;
    await t.deploy('app', inSuite('Post'));
    assert.equal(t.api.s.suiteCalls.length, asked, 'not even a look');
    await t.done();
  });

  it('two tubs that name it before either call make it with one PUT', async () => {
    const t = await setup();
    t.api.s.suite = 'unsupported'; // both were deployed before the account server had suites
    await t.deploy('app', inSuite('Post'));
    assert.deepEqual((await t.deploy('bee', inSuite('Post'))).notes, []);
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).calls.map((c) => [c.client, c.apps]), [[await t.id('app'), [await t.id('bee')]]]);
    assert.deepEqual((await t.deploy('bee', inSuite('Post'))).calls, []);
    await t.done();
  });

  it('a tub that never had a suite makes no call, beside others that do', async () => {
    const t = await withPost('app', 'bee');
    for (const auth of ['shebang', 'clerk', 'custom', undefined]) assert.deepEqual(await t.deploy('cat', auth), { notes: [], calls: [] });
    await t.done();
  });

  it('removing suite from one updates the list as one that stays; from the last, turns it off', async () => {
    const t = await withPost('app', 'bee', 'cat');
    assert.deepEqual((await t.deploy('app', 'shebang')).calls, [{ method: 'PUT', client: await t.id('bee'), name: 'Post', apps: [await t.id('cat')] }]);
    assert.deepEqual(await t.suites(), { Post: ['bee', 'cat'] });
    assert.deepEqual((await t.deploy('bee', 'shebang')).calls, [{ method: 'PUT', client: await t.id('cat'), name: 'Post', apps: [] }]);
    assert.deepEqual((await t.deploy('cat', 'shebang')).calls, [{ method: 'DELETE', client: await t.id('cat') }]);
    assert.deepEqual(await t.suites(), { 'Post (off)': ['cat'] });
    for (const n of ['app', 'bee', 'cat']) assert.deepEqual((await t.deploy(n, 'shebang')).calls, [], 'done, so nothing more');
    await t.deploy('cat', inSuite('Post'));
    assert.deepEqual(await t.suites(), { Post: ['cat'] }, 'and it can come back');
    await t.done();
  });

  it('moving to another suite: out of the old one first, then in, each as a tub that is already there', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('cat', inSuite('Mail'));
    await t.deploy('dog', inSuite('Mail'));
    const { calls, notes } = await t.deploy('app', inSuite('Mail'));
    assert.deepEqual(calls, [
      { method: 'PUT', client: await t.id('bee'), name: 'Post', apps: [] },
      { method: 'PUT', client: await t.id('cat'), name: 'Mail', apps: [await t.id('app'), await t.id('dog')].sort() },
    ]);
    assert.deepEqual(notes, []);
    assert.deepEqual(await t.suites(), { Post: ['bee'], Mail: ['app', 'cat', 'dog'] });
    // The last one moves too: it is alone, so naming it is enough and Post ends.
    assert.equal((await t.deploy('bee', inSuite('Mail'))).calls.length, 1);
    assert.deepEqual(await t.suites(), { Mail: ['app', 'bee', 'cat', 'dog'] });
    await t.done();
  });

  it('when it can\'t be taken out of the old suite, it is not put in the new one, which still works for the others', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('cat', inSuite('Mail'));
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
    assert.deepEqual((await t.deploy('app', inSuite('Mail'))).notes, [FAILED]);
    t.api.s.suite = 'ok';
    const b = await t.id('bee');
    t.api.s.suite = ({ client, method }) => (client === b && method === 'PUT' ? 500 : 'ok');
    await t.deploy('dog', inSuite('Mail'));
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'], Mail: ['cat', 'dog'] });
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('app', inSuite('Mail'))).notes, []);
    assert.deepEqual(await t.suites(), { Post: ['bee'], Mail: ['app', 'cat', 'dog'] });
    await t.done();
  });

  it('a rename, one deploy at a time, ends with everyone in the new name', async () => {
    const t = await withPost('app', 'bee', 'cat');
    for (const n of ['bee', 'app', 'cat']) assert.deepEqual((await t.deploy(n, inSuite('Mail'))).notes, []);
    assert.deepEqual(await t.suites(), { Mail: ['app', 'bee', 'cat'] });
    for (const n of ['app', 'bee', 'cat']) assert.deepEqual((await t.deploy(n, inSuite('Mail'))).calls, []);
    // A suite of one keeps its people: it is renamed in place, with one call.
    const u = await withPost('app');
    assert.deepEqual((await u.deploy('app', inSuite('Mail'))).calls, [{ method: 'PUT', client: await u.id('app'), name: 'Mail', apps: [] }]);
    assert.deepEqual(await u.suites(), { Mail: ['app'] });
    await t.done();
    await u.done();
  });

  it('a rename that is refused or fails on the way ends right too, once it may', async () => {
    for (const fail of ['owner', 'server'] as const) {
      const t = await withPost('app', 'bee', 'cat');
      const apps = await Promise.all(['app', 'bee', 'cat'].map(t.id));
      if (fail === 'owner') for (const x of apps) t.api.s.blocked.add(x);
      else t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
      for (const n of ['app', 'bee', 'cat']) {
        // The last of them asks for the new name; the ones before it ask to leave the old one.
        const failed = n === 'cat' ? FAILED.replace('Post', 'Mail') : FAILED;
        assert.deepEqual((await t.deploy(n, inSuite('Mail'))).notes, [fail === 'owner' ? OFF : failed]);
      }
      assert.deepEqual(await t.suites(), { Post: ['app', 'bee', 'cat'] });
      t.api.s.blocked.clear();
      t.api.s.suite = 'ok';
      assert.deepEqual((await t.deploy('bee', inSuite('Mail'))).notes, []);
      assert.deepEqual(await t.suites(), { Mail: ['app', 'bee', 'cat'] }, fail);
      await t.done();
    }
  });

  it('the owner\'s off is a note, tried again at the next deploy of a tub in it, and nothing is turned on that nobody changed', async () => {
    const t = await withPost('app', 'bee');
    const apps = [await t.id('app'), await t.id('bee')];
    for (const x of apps) t.api.s.blocked.add(x);
    t.api.s.suites[0].on = false;
    assert.deepEqual(await t.deploy('app', inSuite('Post')), { notes: [], calls: [] }, 'nothing changed, so no call');
    assert.deepEqual((await t.deploy('cat', inSuite('Post'))).notes, [OFF]);
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).notes, [OFF], 'a refused change is tried again');
    t.api.s.blocked.clear();
    assert.deepEqual(await t.suites(), { 'Post (off)': ['app', 'bee'] });
    assert.deepEqual((await t.deploy('bee', inSuite('Post'))).notes, []);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee', 'cat'] });
    // Off again, and allowed again, with nothing changed in a tub.yaml: it stays off.
    t.api.s.suites[0].on = false;
    for (const n of ['app', 'bee', 'cat']) assert.deepEqual((await t.deploy(n, inSuite('Post'))).calls, []);
    await t.done();
  });

  it('no recorded owner: connect the services, or deploy the tub that is waited for', async () => {
    const t = await setup({ connect: false });
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).notes, [NO_OWNER]);
    const u = await setup();
    await u.deploy('app', 'shebang');
    u.api.release(await u.id('app'));
    assert.deepEqual((await u.deploy('app', inSuite('Post'))).notes, ['Suite "Post" is waiting for app. Deploy app again.']);
    assert.equal((await u.rec('app')).auth!.owner, undefined);
    assert.deepEqual((await u.deploy('app', inSuite('Post'))).notes, []);
    assert.deepEqual(await u.suites(), { Post: ['app'] });
    await t.done();
    await u.done();
  });

  it('a tub with another owner, or in a suite made elsewhere, is a note and changes nothing', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('cat', 'shebang');
    t.api.s.owners.set(await t.id('cat'), 'someone');
    assert.deepEqual((await t.deploy('cat', inSuite('Post'))).notes, [DIFFERENT]);
    assert.deepEqual((await t.deploy('cat', inSuite('Post'))).notes, [DIFFERENT]);
    assert.equal((await t.rec('cat')).auth!.owner, 'owned', 'asked once more, and it is somebody else\'s');
    t.api.s.owners.set(await t.id('cat'), 'me');
    t.api.s.suites.push({ name: 'By hand', on: true, apps: new Set([await t.id('cat'), 'other']) });
    const { notes, calls } = await t.deploy('cat', inSuite('Post'));
    assert.deepEqual(notes, [ELSEWHERE]);
    assert.ok(calls.every((c) => c.client !== 'sh-3'), 'the newcomer never calls: that would change the suite it is in');
    assert.deepEqual((await t.suites()).Post, ['app', 'bee']);
    await t.done();
  });

  it('a call whose answer was lost may have worked, so going back asks again', async () => {
    const t = await withPost('app');
    const lost = ({ method }: { method: string }) => (method === 'GET' ? ('ok' as const) : ('lost' as const));
    await t.deploy('bee', inSuite('Mail'));
    // Moving: the server renames the suite, and the answer never arrives.
    t.api.s.suite = lost;
    assert.deepEqual((await t.deploy('app', inSuite('Mail'))).notes, ['Suite "Mail" couldn\'t be updated. The next deploy tries again.']);
    assert.deepEqual(await t.suites(), { Mail: ['app', 'bee'] });
    t.api.s.suite = 'ok';
    await t.deploy('app', inSuite('Post'));
    assert.deepEqual(await t.suites(), { Mail: ['bee'], Post: ['app'] });
    // Turning it off, and wanting it again.
    t.api.s.suite = lost;
    await t.deploy('app', 'shebang');
    t.api.s.suite = 'ok';
    await t.deploy('app', inSuite('Post'));
    assert.deepEqual(await t.suites(), { Mail: ['bee'], Post: ['app'] });
    // Making one, and dropping it.
    t.api.s.suite = lost;
    await t.deploy('cat', inSuite('Third'));
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('cat', 'shebang')).calls.map((c) => c.method), ['DELETE']);
    assert.deepEqual((await t.suites())['Third (off)'], ['cat']);
    await t.done();
  });

  it('a tub that was taken out at the account server does not call, and is named again', async () => {
    const t = await withPost('app', 'bee', 'cat');
    // Its owner released it and it was recorded again: it is in no suite now.
    t.api.s.suites[0].apps.delete(await t.id('app'));
    const { notes, calls } = await t.deploy('dog', inSuite('Post'));
    assert.deepEqual([notes, calls.map((c) => c.client)], [[], [await t.id('bee')]]);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee', 'cat', 'dog'] });
    await t.done();
  });

  it('a look that fails is a note, also when the tub itself was taken out', async () => {
    const t = await withPost('app', 'bee');
    t.api.release(await t.id('app'));
    const b = await t.id('bee');
    t.api.s.suite = ({ client }) => (client === b ? 500 : 'ok');
    assert.deepEqual(await t.deploy('app', 'shebang'), { notes: [FAILED], calls: [] });
    t.api.s.suite = 'ok';
    assert.deepEqual(await t.deploy('app', 'shebang'), { notes: [], calls: [] });
    assert.deepEqual(await t.suites(), { Post: ['bee'] });
    await t.done();
  });

  it('a server without the calls: no note, nothing saved, tried again', async () => {
    const t = await setup();
    t.api.s.suite = 'unsupported';
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).notes, []);
    assert.equal((await t.rec('app')).suite, undefined);
    t.api.s.suite = 'ok';
    assert.equal((await t.deploy('app', inSuite('Post'))).calls.length, 1);
    await t.done();
  });

  it('a tub that is deleted is taken out by one that stays, now or at its next deploy; the last one makes no call', async () => {
    const t = await withPost('app', 'bee', 'cat');
    await t.priv.remove('app');
    assert.deepEqual(t.changes().map((c) => [c.method, c.client]), [['PUT', await t.id('bee')]]);
    assert.deepEqual(await t.suites(), { Post: ['bee', 'cat'] });
    t.api.s.suite = 500;
    await t.priv.remove('bee');
    t.api.s.suite = 'ok';
    assert.equal((await t.rec('bee')), undefined, 'a failed call does not keep the tub');
    assert.equal((await t.deploy('cat', inSuite('Post'))).calls.length, 1);
    assert.deepEqual(await t.suites(), { Post: ['cat'] });
    t.api.s.suiteCalls.length = 0;
    await t.priv.remove('cat');
    assert.deepEqual(t.api.s.suiteCalls, []);
    await t.done();
  });

  it('changing to another provider, or to none, leaves the suite; the last one turns it off, and coming back joins again', async () => {
    const t = await withPost('app', 'bee');
    const [a, b] = [await t.id('app'), await t.id('bee')];
    assert.deepEqual((await t.deploy('app', 'custom')).calls, [{ method: 'PUT', client: b, name: 'Post', apps: [] }]);
    assert.deepEqual((await t.deploy('bee', undefined)).calls, [{ method: 'DELETE', client: b }]);
    assert.deepEqual((await t.deploy('bee', undefined)).calls, []);
    await t.deploy('app', inSuite('Post'));
    assert.notEqual(await t.id('app'), a, 'a new client, of the same app');
    assert.deepEqual(await t.suites(), { Post: ['app'], 'Post (off)': [b] });
    await t.deploy('bee', inSuite('Post'));
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
    await t.done();
  });

  it('a new client of the same app makes no call; a new app takes the old one\'s place', async () => {
    const t = await withPost('app', 'bee');
    assert.deepEqual((await t.deploy('bee', inSuite('Post'), { host: 'b2.example.com' })).calls, []);
    // Its address goes, and with it the client in its record: it is still the same app.
    assert.deepEqual(await t.deploy('bee', inSuite('Post'), { host: null }).then((r) => r.calls), []);
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).calls, []);
    assert.deepEqual((await t.deploy('bee', inSuite('Post'), { host: 'b3.example.com' })).calls, []);
    // Its secret is lost, so its next client is a new app.
    await writeFile(path.join(t.store.tubsDir, 'bee', '.env'), '');
    assert.deepEqual((await t.deploy('bee', inSuite('Post'), { host: 'b4.example.com' })).calls, [{ method: 'PUT', client: await t.id('app'), name: 'Post', apps: [await t.id('bee')] }]);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
    await t.done();
  });

  it('a new app that names no suite any more leaves the old app\'s place empty', async () => {
    const t = await withPost('app', 'bee');
    await writeFile(path.join(t.store.tubsDir, 'bee', '.env'), '');
    assert.deepEqual((await t.deploy('bee', 'shebang', { host: 'b2.example.com' })).calls, [{ method: 'PUT', client: await t.id('app'), name: 'Post', apps: [] }]);
    await t.done();
  });

  it('a tub with no public address yet says when it joins, and is not in the others\' list', async () => {
    const t = await withPost('app');
    const note = 'Suite "Post" gets this tub at its first deploy with a public address.';
    assert.deepEqual(await t.deploy('bee', inSuite('Post'), { host: null }), { notes: [note], calls: [] });
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).calls, []);
    assert.equal((await t.deploy('bee', inSuite('Post'), { host: 'b.example.com' })).calls.length, 1);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
    await t.done();
  });

  it('two that both failed to leave: the last to give it up gets the other out, then turns it off', async () => {
    const t = await withPost('app', 'bee');
    const b = await t.id('bee');
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
    await t.deploy('app', 'shebang');
    t.api.s.suite = 'ok';
    await t.deploy('bee', 'shebang');
    assert.deepEqual(await t.suites(), { 'Post (off)': ['bee'] });
    assert.deepEqual(t.changes().slice(1).map((c) => [c.method, c.client]), [['PUT', b], ['DELETE', b]]);
    assert.deepEqual((await t.deploy('app', 'shebang')).calls, []);
    // Turning it off fails: tried again.
    const u = await withPost('app');
    u.api.s.suite = 'unreachable';
    assert.deepEqual((await u.deploy('app', 'shebang')).notes, [FAILED]);
    u.api.s.suite = 'ok';
    assert.deepEqual((await u.deploy('app', 'shebang')).calls.map((c) => c.method), ['DELETE']);
    await t.done();
    await u.done();
  });

  it('a new suite with the name of one that could not be left does not hide the old one', async () => {
    const t = await withPost('app');
    t.api.s.suite = 500;
    await t.deploy('app', 'shebang');
    t.api.s.suite = 'ok';
    await t.deploy('bee', inSuite('Post'));
    assert.equal(t.api.s.suites.length, 2);
    assert.deepEqual((await t.deploy('app', 'shebang')).calls, [{ method: 'DELETE', client: await t.id('app') }]);
    assert.deepEqual(await t.suites(), { 'Post (off)': ['app'], Post: ['bee'] });
    // Wanting it again, they become one.
    await t.deploy('app', inSuite('Post'));
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
    await t.done();
  });

  for (const again of [false, true]) {
    it(`leaving after the owner released another tub${again ? ', which is recorded again already' : ''}: the leaver never stays in a suite that is on`, async () => {
      const t = await withPost('app', 'bee');
      t.api.release(await t.id('bee'));
      if (again) t.api.claim(await t.id('bee'));
      await t.deploy('app', 'shebang');
      await t.deploy('bee', inSuite('Post'));
      await t.deploy('bee', inSuite('Post'));
      assert.deepEqual(await t.suites(), { 'Post (off)': ['app'], Post: ['bee'] });
      await t.done();
    });
  }

  it('a tub whose client was deleted keeps nobody in the suite, and nobody out', async () => {
    const t = await withPost('app', 'bee', 'cat');
    t.api.forget(await t.id('app'));
    assert.deepEqual((await t.deploy('cat', 'shebang')).notes, []);
    assert.deepEqual(await t.suites(), { Post: ['bee'] });
    assert.deepEqual((await t.deploy('dog', inSuite('Post'))).notes, []);
    assert.deepEqual(await t.suites(), { Post: ['bee', 'dog'] });
    assert.deepEqual((await t.deploy('bee', inSuite('Post'))).calls, []);
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).notes, [FAILED]);
    await t.done();
  });

  it('a tub released before it joins is recorded again at its next deploy, and then joins', async () => {
    const t = await withPost('app');
    await t.deploy('bee', 'shebang');
    t.api.release(await t.id('bee'));
    const asked = t.services.state.ownerCalls.length;
    assert.deepEqual((await t.deploy('bee', inSuite('Post'))).notes, [DIFFERENT]);
    assert.equal(t.services.state.ownerCalls.length, asked, 'it was down as recorded');
    assert.deepEqual((await t.deploy('bee', inSuite('Post'))).notes, []);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
    await t.done();
  });

  it('two that were released both join within two deploys of each', async () => {
    const t = await withPost('app');
    for (const n of ['bee', 'cat']) {
      await t.deploy(n, 'shebang');
      t.api.release(await t.id(n));
    }
    for (const n of ['bee', 'cat', 'bee', 'cat']) await t.deploy(n, inSuite('Post'));
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee', 'cat'] });
    await t.done();
  });

  it('turning off never hits a suite the tub moved to with others in it', async () => {
    const t = await withPost('app');
    await t.deploy('cat', inSuite('Mail'));
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 'lost' : 'ok');
    await t.deploy('app', inSuite('Mail'));
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
    assert.equal((await t.deploy('app', 'shebang')).notes.length, 1);
    assert.deepEqual(await t.suites(), { Mail: ['app', 'cat'] });
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('app', 'shebang')).notes, []);
    assert.deepEqual(await t.suites(), { Mail: ['cat'] });
    await t.done();
  });

  // Random deploys, deletions, new apps, failures and things done on the account page. Whatever happened, two
  // calm deploys of every tub put the suites right, and a third changes nothing.
  it('ends as the tub.yaml files say, whatever happened before', async () => {
    for (let run = 1; run <= 20; run++) {
      let seed = run * 7919;
      const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
      const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
      const t = await setup();
      const names = ['app', 'bee', 'cat', 'dog'];
      const want = new Map<string, string | undefined>();
      const lines: string[] = [];
      // Released and deleted apps: the owner's word, so they may be missing until their tub.yaml changes.
      const out = new Set<string>();
      let hosts = 0;
      const deploy = async (name: string, host?: string) => {
        const suite = want.get(name);
        const r = await t.deploy(name, suite === 'custom' ? 'custom' : suite ? inSuite(suite) : 'shebang', { host });
        lines.push(`deploy ${name}: ${suite} ${host ?? ''} ${JSON.stringify(r)}`);
        return r;
      };
      const appOf = async (name: string) => {
        const client = (await t.rec(name))?.auth?.client;
        return client && (t.api.s.appOf.get(client) ?? client);
      };
      for (let step = 0; step < 14; step++) {
        const calm = random() < 0.5;
        t.api.s.suite = () => (calm || random() < 0.6 ? 'ok' : pick(['lost', 'lost', 500, 'unreachable'] as const));
        const name = pick(names);
        const event = random();
        const client = (await t.rec(name))?.auth?.client;
        const known = t.api.s.sherlockClients.some((c) => c.client_id === client);
        if (event < 0.08 && want.has(name)) {
          await t.priv.remove(name);
          want.delete(name);
          lines.push(`remove ${name}`);
        } else if (event < 0.3 && client && known) {
          const what = pick(['release', 'release and claim', 'forget', 'off', 'allow']);
          lines.push(`${what} ${name}`);
          const app = (await appOf(name))!;
          const suite = t.api.s.suites.find((s) => s.apps.has(app));
          if (what === 'forget') t.api.forget(client);
          if (what.startsWith('release')) t.api.release(client);
          if (what === 'release and claim') t.api.claim(client);
          if (what === 'forget' || what.startsWith('release')) out.add(app);
          if (what === 'off' && suite) {
            Object.assign(suite, { on: false, offBy: 'owner' });
            for (const a of suite.apps) t.api.s.blocked.add(a);
          }
          if (what === 'allow') t.api.s.blocked.clear();
        } else {
          want.set(name, pick(['One', 'One', 'Two', 'Two', undefined, 'custom']));
          const anew = random();
          if (anew < 0.08 && client) await writeFile(path.join(t.store.tubsDir, name, '.env'), '');
          // An address can't change while the client in use is unknown (keepUsers).
          await deploy(name, anew < 0.08 || (anew < 0.2 && (known || !client)) ? `${name}${++hosts}.example.com` : undefined);
        }
      }
      t.api.s.suite = 'ok';
      t.api.s.blocked.clear();
      for (const _ of [1, 2]) for (const name of [...want.keys()].sort(() => random() - 0.5)) await deploy(name);
      const why = () => `run ${run}\n${lines.join('\n')}\n${JSON.stringify(t.api.s.suites.map((s) => ({ ...s, apps: [...s.apps] })))}`;
      const apps = new Map<string, string>();
      for (const name of want.keys()) apps.set((await appOf(name)) ?? name, name);
      for (const suite of t.api.s.suites) {
        const inIt = [...suite.apps].map((a) => apps.get(a));
        const live = inIt.find((n) => n !== undefined);
        if (live === undefined || (!suite.on && want.get(live) === undefined)) continue;
        if (!suite.on && inIt.every((n) => n === undefined || want.get(n) !== suite.name)) continue;
        assert.ok(suite.on || suite.offBy === 'owner', why());
        for (const n of inIt) assert.equal(n && want.get(n), suite.name, why());
      }
      for (const wanted of ['One', 'Two']) {
        const all = [...apps].filter(([, name]) => want.get(name) === wanted).map(([app]) => app).filter((a) => !out.has(a));
        const holds = t.api.s.suites.filter((s) => all.some((a) => s.apps.has(a)));
        if (all.length) assert.ok(holds.length === 1 && holds[0].name === wanted && all.every((a) => holds[0].apps.has(a)), why());
      }
      // One that was taken out joins again once another tub's deploy sees it is gone.
      if (![...apps.keys()].some((a) => out.has(a))) for (const name of want.keys()) assert.deepEqual((await deploy(name)).calls, [], why());
      await t.done();
    }
  });

  it('a preview is in no suite, whatever its tub.yaml says', async () => {
    const t = await withPost('app');
    assert.deepEqual(await t.deploy('app-pr-1', inSuite('Post'), { preview: true }), { notes: [], calls: [] });
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).calls, []);
    await t.done();
  });

  it('a tub whose tub.yaml can\'t be read stays where it is', async () => {
    const t = await withPost('app', 'bee');
    await writeFile(path.join(t.store.tubsDir, 'bee', 'tub.yaml'), 'name: [');
    assert.equal((await t.deploy('cat', inSuite('Post'))).calls.length, 1);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee', 'cat'] });
    await t.done();
  });

  it('a suite whose tubs all lost their secrets gets a note, and no call from a tub outside it', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('cat', inSuite('Mail'));
    t.api.s.suiteCalls.length = 0;
    await writeFile(path.join(t.store.tubsDir, 'bee', '.env'), '');
    assert.deepEqual(await t.deploy('app', inSuite('Mail')), { notes: [FAILED], calls: [] });
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'], Mail: ['cat'] });
    await t.done();
  });

  it('asks nothing once the owner no longer agrees to Shebang services', async () => {
    let agreed = true;
    const t = await setup({ consent: () => agreed });
    await t.deploy('app', inSuite('Post'));
    agreed = false;
    assert.deepEqual((await t.deploy('app', undefined)).calls, []);
    await t.done();
  });

  it('never fails a deploy, and keeps no secret in the state', async () => {
    const t = await withPost('app', 'bee');
    assert.ok(!(await readFile(path.join(t.store.stateDir, 'state.json'), 'utf8')).includes('sh-secret'));
    await writeFile(path.join(t.store.stateDir, 'state.json'), '{');
    assert.deepEqual(await t.priv.syncSuites('app'), []);
    await t.done();
  });
});
