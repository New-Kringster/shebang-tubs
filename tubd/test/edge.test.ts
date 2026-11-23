// Public addresses: the Cloudflare client and the Edge, against an in-memory
// stand-in for the Cloudflare API and a recorded docker.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Cloudflare } from '../src/cloudflare.ts';
import { CLOUDFLARE_SCOPES, CloudflareConnect } from '../src/cloudflare-connect.ts';
import { CloudflareLogin, decodeOriginCert } from '../src/cloudflare-login.ts';
import { Edge, ingressRules } from '../src/edge.ts';
import { TubError } from '../src/errors.ts';
import { buildOverride } from '../src/override.ts';
import { fakeCloudflare, fakeDocker, fakeLoginStore, originCertPem } from './fakes.ts';

const rejectsWith = (p: Promise<unknown>, status: number, match?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TubError && e.status === status && (!match || match.test(e.message)));

describe('ingressRules', () => {
  it('routes each hostname to its tub alias, sorted, then 404', () => {
    assert.deepEqual(
      ingressRules([
        { tub: 'notes', hostname: 'notes.example.com', port: 3000 },
        { tub: 'blog', hostname: 'b.example.com', port: 8080 },
      ]),
      [
        { hostname: 'b.example.com', service: 'http://tub-blog:8080' },
        { hostname: 'notes.example.com', service: 'http://tub-notes:3000' },
        { service: 'http_status:404' },
      ],
    );
  });
});

describe('buildOverride with a public address', () => {
  const meta = { name: 'notes', public: { service: 'app', port: 3000 }, export: { quiesce: [], exclude: [] } };
  it('keeps the default network when the service declares none', () => {
    const out = buildOverride('notes', meta, 20001, [], { network: 'tubd-abc123-edge', alias: 'tub-notes', keepDefault: true });
    assert.match(out, /networks:\n      default: \{\}\n      tubd-edge:\n        aliases: \["tub-notes"\]/);
    assert.match(out, /\nnetworks:\n  tubd-edge:\n    name: "tubd-abc123-edge"\n    external: true\n$/);
  });
  it('adds only the edge network when the service lists its own', () => {
    const out = buildOverride('notes', meta, 20001, [], { network: 'tubd-abc123-edge', alias: 'tub-notes', keepDefault: false });
    assert.doesNotMatch(out, /default: \{\}/);
    assert.match(out, /tubd-edge:\n        aliases/);
  });
  it('leaves networks alone without a public address', () => {
    assert.doesNotMatch(buildOverride('notes', meta, 20001, []), /networks/);
  });
});

describe('Edge', () => {
  let dir: string;
  const TOKEN = 'cf-good-token';
  let cf: ReturnType<typeof fakeCloudflare>;
  let dk: ReturnType<typeof fakeDocker>;
  const make = () => new Edge(dir, { cloudflare: (t) => new Cloudflare(t, cf.fetchFn), docker: dk.docker, image: 'cloudflared:test' });

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-edge-'));
    cf = fakeCloudflare(TOKEN);
    dk = fakeDocker();
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('starts off, and refuses addresses until set up', async () => {
    const edge = make();
    await edge.init();
    assert.deepEqual(await edge.status(), { enabled: false, connect: false, zones: undefined, login: undefined });
    assert.throws(() => edge.hostname('notes'), (e: unknown) => e instanceof TubError && e.status === 409);
  });

  it('refuses a bad domain, a wrong token and a zone the token cannot see', async () => {
    const edge = make();
    await edge.init();
    await rejectsWith(edge.enable('not a domain', TOKEN), 400);
    await rejectsWith(edge.enable('example.com', 'wrong'), 400, /Cloudflare Tunnel > Edit/);
    await rejectsWith(edge.enable('other.org', TOKEN), 400, /can't see a zone named other.org/);
    assert.equal(cf.s.tunnels.size, 0, 'nothing was created');
  });

  it('creates the tunnel and starts cloudflared with the token in its environment', async () => {
    const edge = make();
    await edge.init();
    const st = await edge.enable('Example.com.', TOKEN);
    assert.equal(st.enabled, true);
    assert.equal(st.domain, 'example.com');
    assert.equal(st.status, 'healthy');
    assert.equal(st.connections, 2);
    assert.equal(st.connector, 'running');
    const [[id, t]] = [...cf.s.tunnels];
    assert.match(t.name, /^tubd-[a-f0-9]{6}$/);
    assert.deepEqual(cf.s.ingress.get(id), [{ service: 'http_status:404' }]);
    assert.equal((await stat(path.join(dir, 'tunnel.json'))).mode & 0o777, 0o600);

    const runCall = dk.calls.find((c) => c.args[0] === 'run')!;
    assert.ok(!runCall.args.some((a) => a.includes('run-token')), 'the tunnel token is not in argv');
    assert.equal(runCall.env?.TUNNEL_TOKEN, `run-token-${id}`);
    assert.equal(runCall.args[runCall.args.indexOf('--network') + 1], edge.network);
    assert.ok(dk.networks.has(edge.network));
    await rejectsWith(edge.enable('example.com', TOKEN), 409);
  });

  it('a restart keeps the tunnel and does not start a second connector', async () => {
    const before = dk.calls.filter((c) => c.args[0] === 'run').length;
    const edge = make();
    await edge.init();
    assert.equal(edge.domain, 'example.com');
    assert.equal(dk.calls.filter((c) => c.args[0] === 'run').length, before);
  });

  it('checks labels: format and reserved names', async () => {
    const edge = make();
    await edge.init();
    assert.equal(edge.hostname('my-notes'), 'my-notes.example.com');
    assert.throws(() => edge.hostname('Bad_Name'), (e: unknown) => e instanceof TubError && e.status === 400);
    assert.throws(() => edge.hostname('-x'), (e: unknown) => e instanceof TubError && e.status === 400);
    assert.throws(() => edge.hostname('www'), (e: unknown) => e instanceof TubError && e.status === 409);
  });

  it('creates a proxied CNAME marked with the tub, once', async () => {
    const edge = make();
    await edge.init();
    await edge.checkFree('notes', 'notes.example.com');
    await edge.addRecord('notes', 'notes.example.com');
    await edge.addRecord('notes', 'notes.example.com');
    const recs = cf.s.records.filter((r) => r.name === 'notes.example.com');
    assert.equal(recs.length, 1);
    const [id] = [...cf.s.tunnels.keys()];
    assert.deepEqual(
      { type: recs[0].type, content: recs[0].content, proxied: recs[0].proxied, comment: recs[0].comment },
      { type: 'CNAME', content: `${id}.cfargotunnel.com`, proxied: true, comment: 'shebang-tub:notes' },
    );
  });

  it('never takes over a record it did not create, or one made for another tub', async () => {
    const edge = make();
    await edge.init();
    await rejectsWith(edge.checkFree('x', 'dash.example.com'), 409);
    await rejectsWith(edge.addRecord('x', 'old.example.com'), 409);
    await rejectsWith(edge.checkFree('blog', 'notes.example.com'), 409);
    await edge.removeRecord('blog', 'notes.example.com');
    await edge.removeRecord('x', 'dash.example.com');
    assert.ok(cf.s.records.some((r) => r.name === 'notes.example.com'), "another tub's record survives");
    assert.ok(cf.s.records.some((r) => r.id === 'r-dash'), 'a foreign record survives');
    await edge.removeRecord('notes', 'notes.example.com');
    assert.ok(!cf.s.records.some((r) => r.name === 'notes.example.com'));
  });

  it('turning off deletes the tunnel and the connector; turning on again starts fresh', async () => {
    const edge = make();
    await edge.init();
    const [id] = [...cf.s.tunnels.keys()];
    await edge.disable();
    assert.equal(cf.s.tunnels.get(id)?.deleted, true);
    assert.equal(dk.containers.size, 0);
    await assert.rejects(readFile(path.join(dir, 'tunnel.json')), { code: 'ENOENT' });
    assert.deepEqual(await edge.status(), { enabled: false, connect: false, zones: undefined, login: undefined });
    await edge.enable('example.com', TOKEN);
    assert.equal([...cf.s.tunnels.values()].filter((t) => !t.deleted).length, 1);
  });

  it('turning off works when the tunnel was already deleted in Cloudflare', async () => {
    const edge = make();
    await edge.init();
    for (const t of cf.s.tunnels.values()) t.deleted = true;
    await edge.disable();
    assert.equal(edge.enabled, false);
    await edge.enable('example.com', TOKEN);
  });

  it('adopts the tunnel an interrupted setup left behind', async () => {
    await rm(path.join(dir, 'tunnel.json')); // tubd lost its record, the tunnel lives on
    const edge = make();
    await edge.init();
    const live = () => [...cf.s.tunnels].filter(([, t]) => !t.deleted).map(([id]) => id);
    const [existing] = live();
    await edge.enable('example.com', TOKEN);
    assert.deepEqual(live(), [existing]);
  });
});

describe('Connect Cloudflare', () => {
  let dir: string;
  let cf: ReturnType<typeof fakeCloudflare>;
  let dk: ReturnType<typeof fakeDocker>;
  const RELAY = 'https://relay.example/tubs/oauth';
  let connect: CloudflareConnect;
  const make = () =>
    new Edge(dir, { cloudflare: (t) => new Cloudflare(t, cf.fetchFn), connect, docker: dk.docker, image: 'cloudflared:test' });

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-connect-'));
    cf = fakeCloudflare('unused-api-token');
    dk = fakeDocker();
    connect = new CloudflareConnect('client-1', RELAY, cf.fetchFn);
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('sends the owner to Cloudflare with PKCE, the scopes tubd needs and the dashboard address in state', async () => {
    const edge = make();
    await edge.init();
    assert.equal((await edge.status()).connect, true);
    assert.throws(() => edge.connectUrl('javascript:alert(1)'), (e: unknown) => e instanceof TubError && e.status === 400);
    const u = new URL(edge.connectUrl('http://192.168.1.5:7070/#/settings'));
    assert.equal(u.origin + u.pathname, 'https://dash.cloudflare.com/oauth2/auth');
    const q = u.searchParams;
    assert.equal(q.get('client_id'), 'client-1');
    assert.equal(q.get('redirect_uri'), RELAY);
    assert.equal(q.get('response_type'), 'code');
    assert.deepEqual(q.get('scope')?.split(' '), CLOUDFLARE_SCOPES);
    assert.equal(q.get('code_challenge_method'), 'S256');
    const [nonce, origin] = (q.get('state') ?? '').split('.');
    assert.ok(nonce.length >= 16);
    assert.equal(Buffer.from(origin, 'base64url').toString(), 'http://192.168.1.5:7070');
  });

  it('takes the code once, with the matching state, and lists the domains', async () => {
    const edge = make();
    await edge.init();
    const url = edge.connectUrl('http://192.168.1.5:7070');
    const state = new URL(url).searchParams.get('state')!;
    const code = cf.consent(url);
    await rejectsWith(edge.connectFinish(code, 'forged.state'), 400, /expired or was already used/);
    assert.deepEqual(await edge.connectFinish(code, state), { zones: ['example.com'] });
    await rejectsWith(edge.connectFinish(code, state), 400, /expired or was already used/);
    assert.deepEqual((await edge.status()).zones, ['example.com']);
  });

  it('turns public addresses on with the sign-in and keeps the grant, not a token, on disk', async () => {
    const edge = make();
    await edge.init();
    await rejectsWith(edge.enable('example.com'), 400, /connect Cloudflare first/);
    const url = edge.connectUrl('http://tubs.local:7070');
    await edge.connectFinish(cf.consent(url), new URL(url).searchParams.get('state')!);
    const st = await edge.enable('example.com');
    assert.equal(st.enabled, true);
    assert.equal(st.via, 'sign-in');
    assert.equal(st.status, 'healthy');
    const saved = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8'));
    assert.equal(saved.token, undefined);
    assert.equal(saved.grant.refreshToken, cf.s.refresh);
    assert.equal((await stat(path.join(dir, 'tunnel.json'))).mode & 0o777, 0o600);
  });

  it('refreshes an expiring token once for many callers, and saves the new refresh token', async () => {
    const edge = make();
    await edge.init();
    const saved = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8'));
    saved.grant.expiresAt = Date.now() + 10_000; // inside the one-minute margin
    await writeFile(path.join(dir, 'tunnel.json'), JSON.stringify(saved));
    const fresh = make();
    await fresh.init();
    const before = cf.s.refreshes;
    await Promise.all([fresh.status(), fresh.checkFree('a', 'a.example.com'), fresh.checkFree('b', 'b.example.com'), fresh.setRoutes([])]);
    assert.equal(cf.s.refreshes, before + 1, 'one refresh; a second would reuse a spent refresh token');
    const after = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8'));
    assert.equal(after.grant.refreshToken, cf.s.refresh);
    assert.ok(after.grant.expiresAt > Date.now() + 60_000);
    await fresh.checkFree('c', 'c.example.com');
    assert.equal(cf.s.refreshes, before + 1, 'a fresh token is not refreshed again');
  });

  it('turning off revokes the sign-in', async () => {
    const edge = make();
    await edge.init();
    const rt = cf.s.refresh;
    await edge.disable();
    assert.ok(cf.s.revoked.includes(rt));
    assert.equal(edge.enabled, false);
  });

  it('is not offered without an OAuth client', async () => {
    const edge = new Edge(dir, { cloudflare: (t) => new Cloudflare(t, cf.fetchFn), docker: dk.docker });
    await edge.init();
    assert.equal((await edge.status()).connect, false);
    assert.throws(() => edge.connectUrl('http://192.168.1.5:7070'), (e: unknown) => e instanceof TubError && e.status === 409);
  });
});

describe('Connect Cloudflare (cloudflared login)', () => {
  let dir: string;
  let cf: ReturnType<typeof fakeCloudflare>;
  let dk: ReturnType<typeof fakeDocker>;
  let store: ReturnType<typeof fakeLoginStore>;
  const CERT_TOKEN = 'cert-api-token';
  const make = () =>
    new Edge(dir, {
      cloudflare: (t) => new Cloudflare(t, cf.fetchFn),
      login: new CloudflareLogin({ fetch: store.fetchFn as typeof fetch, storeUrl: 'https://store.example/' }),
      docker: dk.docker,
      image: 'cloudflared:test',
    });

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-login-'));
    cf = fakeCloudflare(CERT_TOKEN);
    dk = fakeDocker();
    store = fakeLoginStore();
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('reads the certificate format cloudflared writes', () => {
    assert.deepEqual(decodeOriginCert(originCertPem('t')), { zoneId: 'zone1', accountId: 'acct1', apiToken: 't' });
    assert.throws(() => decodeOriginCert('-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----'), TubError);
  });

  it('gives the owner a Cloudflare tunnel login link with a callback key only tubd knows', async () => {
    const edge = make();
    await edge.init();
    const a = edge.login();
    const b = edge.login(); // a newer link replaces the first
    const u = new URL(b.url);
    assert.equal(u.origin + u.pathname, 'https://dash.cloudflare.com/argotunnel');
    const cb = new URL(u.searchParams.get('callback')!);
    assert.equal(cb.origin, 'https://store.example');
    assert.equal(cb.pathname.length, 1 + 44, 'a 32-byte key, as cloudflared sends');
    assert.notEqual(a.url, b.url);
    assert.equal(await a.done, undefined, 'the replaced login stops waiting');
    assert.deepEqual((await edge.status()).login, { state: 'waiting', url: b.url });
    store.authorize(b.url, originCertPem(CERT_TOKEN));
    const cert = await b.done;
    assert.deepEqual(cert, { zoneId: 'zone1', accountId: 'acct1', apiToken: CERT_TOKEN });
    assert.equal((await edge.status()).login?.state, 'setting-up');

    const st = await edge.enableLogin(cert!);
    assert.equal(st.enabled, true);
    assert.equal(st.via, 'login');
    assert.equal(st.domain, 'example.com');
    assert.equal(st.login, undefined);
    const saved = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8'));
    assert.equal(saved.token, CERT_TOKEN);
    assert.equal(saved.login, true);
    await edge.disable();
  });

  it('finds the domain from DNS records when the key cannot read zones', async () => {
    cf.s.noZoneRead.add(CERT_TOKEN);
    const edge = make();
    await edge.init();
    const { url, done } = edge.login();
    store.authorize(url, originCertPem(CERT_TOKEN));
    assert.equal((await edge.enableLogin((await done)!)).domain, 'example.com');
    await edge.disable();
    cf.s.noZoneRead.clear();
  });

  it('says why when the key Cloudflare made is not enough', async () => {
    const edge = make();
    await edge.init();
    const { url, done } = edge.login();
    store.authorize(url, originCertPem('a-key-cloudflare-made-with-less-access'));
    await assert.rejects(edge.enableLogin((await done)!));
    const st = await edge.status();
    assert.equal(st.enabled, false);
    assert.equal(st.login?.state, 'failed');
    assert.match(st.login?.error ?? '', /use an API token instead/);
  });

  it('a link that is never used expires', async () => {
    const login = new CloudflareLogin({ fetch: store.fetchFn as typeof fetch, storeUrl: 'https://store.example/' });
    const { key } = login.start();
    const before = store.s.polls;
    assert.equal(await login.collect(key, Date.now() + 1500), undefined);
    assert.ok(store.s.polls - before <= 3, 'a store that answers at once is not hammered');
  });
});

describe('the dashboard at <label>.<domain>', () => {
  let dir: string;
  let cf: ReturnType<typeof fakeCloudflare>;
  let dk: ReturnType<typeof fakeDocker>;
  const make = () =>
    new Edge(dir, {
      cloudflare: (t) => new Cloudflare(t, cf.fetchFn),
      docker: dk.docker,
      image: 'cloudflared:test',
      dashboard: { label: 'tub', container: 'tubd-self', port: 7070 },
    });
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-dash-'));
    cf = fakeCloudflare('t');
    dk = fakeDocker();
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('reserves the label, routes it to tubd on the edge network and gives it a marked record', async () => {
    const edge = make();
    await edge.init();
    assert.equal(edge.dashboardHost, undefined, 'nothing while the tunnel is off');
    await edge.publishDashboard(); // a no-op, not an error
    await edge.enable('example.com', 't');
    assert.throws(() => edge.hostname('tub'), (e: unknown) => e instanceof TubError && e.status === 409);
    await edge.publishDashboard();
    const connect = dk.calls.find((c) => c.args[0] === 'network' && c.args[1] === 'connect');
    assert.deepEqual(connect?.args, ['network', 'connect', '--alias', 'tubd-dashboard', edge.network, 'tubd-self']);
    const rec = cf.s.records.filter((r) => r.name === 'tub.example.com');
    assert.equal(rec.length, 1);
    assert.equal(rec[0].comment, 'shebang-tub:_dashboard');
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }]);
    const [id] = [...cf.s.tunnels.keys()];
    assert.deepEqual(cf.s.ingress.get(id), [
      { hostname: 'notes.example.com', service: 'http://tub-notes:3000' },
      { hostname: 'tub.example.com', service: 'http://tubd-dashboard:7070' },
      { service: 'http_status:404' },
    ]);
    await edge.unpublishDashboard();
    assert.equal(cf.s.records.filter((r) => r.name === 'tub.example.com').length, 0);
    assert.ok(dk.calls.some((c) => c.args.join(' ') === `network disconnect ${edge.network} tubd-self`));
  });

  it('will not take over a name that already has a record', async () => {
    cf.s.records.push({ id: 'r-tub', type: 'A', name: 'tub.example.com', content: '192.0.2.9' });
    const edge = make();
    await edge.init();
    await rejectsWith(edge.publishDashboard(), 409, /did not create/);
  });
});
