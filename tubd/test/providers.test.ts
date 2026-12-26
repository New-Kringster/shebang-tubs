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
    const guide = (await readFile(new URL('../../guide/accounts.md', import.meta.url), 'utf8')).replace(/\s+/g, ' ');
    assert.match(guide, /Until an upcoming change to shebang accounts, nobody is asked for consent and `suite_id` is absent/);
    assert.match(guide, /`name` can be the person's email/);
    assert.match(guide, /Keep all tubs in a suite on one instance/);
    assert.match(guide, /added by hand are removed/);
    assert.match(guide, /releases an app.*?remove `suite` from the tub/);
    // A new name is a new suite for two or more tubs, so what is stored has to be replaced.
    assert.match(guide, /two or more tubs, a new name starts a new suite/);
    assert.match(guide, /Everyone gets a different `suite_id`/);
    assert.match(guide, /A suite of one tub, or of a tub and its copy, keeps its `suite_id`s when renamed/);
    assert.match(guide, /Save `suite_id` at each sign-in, replacing the stored value/);
    assert.match(guide, /Deleting the last tub leaves the suite on/);
    // Pictures move and old refresh tokens end: the list of changes is on the account docs' page.
    assert.match(guide, /allow `https:\/\/auth\.shebang\.pro` in `img-src`/);
    assert.match(guide, /Refresh tokens issued before the change will stop working/);
    assert.match(guide, /https:\/\/docs\.shebang\.pro\/account#the-switch-to-app-only-ids/);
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
  const NO_OWNER = 'Connect Shebang services in Settings for suite "Post", then deploy its tubs again.';
  const DIFFERENT = 'All tubs in suite "Post" must have the same owner. If another shebang account owns one of their apps, that account must first release it at auth.shebang.pro/account. Then deploy each tub again with Shebang services connected in Settings.';
  const FAILED = 'Couldn\'t update suite "Post". The next deploy will try again.';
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
      for (const mode of [500, 400, 401, 409, 'unreachable', { redirect: 302 }, { redirect: 307 }] as const) {
        t.api.s.suite = mode;
        assert.deepEqual(await t.p.syncSuite(t.client, 'Post', []), { answer: 'failed', note: FAILED });
      }
      t.api.s.suite = 'ok';
      assert.deepEqual(await t.p.syncSuite({ ...t.client, secret: 'wrong' }, 'Post', []), { answer: 'unknown' });
      assert.deepEqual(await t.p.viewSuite({ ...t.client, secret: 'wrong' }), { answer: 'unknown' });
      assert.deepEqual(t.api.s.leaked, []);
      const lines = log.mock.calls.map((c) => String(c.arguments[0]));
      assert.equal(lines.length, 9);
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

  it('a tub that never had a suite makes no call, beside others that do', async () => {
    const t = await withPost('app', 'bee');
    for (const auth of ['shebang', 'clerk', 'custom', undefined]) assert.deepEqual(await t.deploy('cat', auth), { notes: [], calls: [] });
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
    const note = 'This tub will join suite "Post" the first time you deploy it with a public address.';
    assert.deepEqual(await t.deploy('bee', inSuite('Post'), { host: null }), { notes: [note], calls: [] });
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).calls, []);
    assert.equal((await t.deploy('bee', inSuite('Post'), { host: 'b.example.com' })).calls.length, 1);
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
    await t.done();
  });

  it('a tub whose client was deleted joins again after the deploys its note asks for, as a new app', async () => {
    const t = await withPost('app', 'bee');
    const old = await t.id('app');
    t.api.forget(old);
    const { notes } = await t.deploy('app', 'shebang');
    assert.equal(notes.length, 1);
    assert.match(notes[0], /no longer knows the sign-in for app,.*Remove auth from tub\.yaml and deploy, then put it back and deploy again\..*new IDs/);
    assert.deepEqual((await t.deploy('app', undefined)).notes, []);
    assert.deepEqual((await t.deploy('app', inSuite('Post'))).notes, []);
    assert.notEqual(await t.id('app'), old);
    assert.equal(t.api.s.appOf.get(await t.id('app')), undefined, 'a new app');
    assert.deepEqual(await t.suites(), { Post: ['app', 'bee'] });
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
