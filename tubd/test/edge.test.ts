// Public addresses: the Cloudflare client and the Edge, against an in-memory
// stand-in for the Cloudflare API and a recorded docker.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, type TestContext } from 'node:test';
import { Cloudflare } from '../src/cloudflare.ts';
import { CLOUDFLARE_SCOPES, CloudflareConnect } from '../src/cloudflare-connect.ts';
import { CloudflareLogin, decodeOriginCert } from '../src/cloudflare-login.ts';
import { Edge, ingressRules, type EdgeOptions } from '../src/edge.ts';
import { cdnHostname } from '../src/cdn-host.ts';
import { TubError } from '../src/errors.ts';
import { buildOverride } from '../src/override.ts';
import { Holds } from '../src/parts/hold.ts';
import type { RelayApi, RelayRoute } from '../src/shebang-services.ts';
import { fakeCloudflare, fakeDocker, fakeLoginStore, originCertPem } from './fakes.ts';

const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 100; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`waited in vain: ${what}`);
};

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

describe('buildOverride with public addresses', () => {
  const ports = new Map([['app', { hostPort: 20001, port: 3000 }]]);
  const attach = (keepDefault: boolean) => ({ network: 'tubd-abc123-edge', services: new Map([['app', { aliases: ['tub-notes'], keepDefault }]]) });
  it('keeps the default network when the service declares none', () => {
    const out = buildOverride('notes', ports, [], attach(true));
    assert.match(out, /networks:\n      default: \{\}\n      tubd-edge:\n        aliases: \["tub-notes"\]/);
    assert.match(out, /\nnetworks:\n  tubd-edge:\n    name: "tubd-abc123-edge"\n    external: true\n$/);
  });
  it('adds only the edge network when the service lists its own', () => {
    const out = buildOverride('notes', ports, [], attach(false));
    assert.doesNotMatch(out, /default: \{\}/);
    assert.match(out, /tubd-edge:\n        aliases/);
  });
  it('leaves networks alone without a public address', () => {
    assert.doesNotMatch(buildOverride('notes', ports, []), /networks/);
  });
  it('gives every public service its own port, and puts only those with an address on the edge', () => {
    const two = new Map([['web', { hostPort: 20001, port: 8080 }], ['api', { hostPort: 20002, port: 3000 }]]);
    const out = buildOverride('shop', two, [], { network: 'n', services: new Map([['api', { aliases: ['tub-shop-api'], keepDefault: true }]]) });
    assert.match(out, /"web":\n    ports: !override\n      - "20001:8080"\n  "api":\n    ports: !override\n      - "20002:3000"\n    networks:/);
    assert.equal((out.match(/tubd-edge:\n        aliases/g) ?? []).length, 1);
    assert.match(out, /aliases: \["tub-shop-api"\]/);
  });
});

describe('the CDN address', () => {
  it('checks TUBD_CDN_HOST', () => {
    assert.equal(cdnHostname(''), undefined);
    assert.equal(cdnHostname(' CDN.Example.com '), 'cdn.example.com');
    for (const bad of ['example.com', 'https://cdn.example.com', 'cdn.example.com/x', 'cdn_.example.com']) assert.throws(() => cdnHostname(bad), /TUBD_CDN_HOST/);
  });

  it('is cdn-<name> by default, or the chosen address while its domain is connected', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'tubd-cdn-'));
    const cf = fakeCloudflare('cf-token'), dk = fakeDocker();
    const make = (cdnHost?: string) => new Edge(tmp, { cloudflare: t => new Cloudflare(t, cf.fetchFn), docker: dk.docker, cdnHost,
      dashboard: { label: 'home', container: 'tubd-self', port: 7070 } });
    try {
      const edge = make();
      await edge.init();
      await edge.enable('example.com', 'cf-token');
      assert.equal(edge.cdnHost, 'cdn-home.example.com');
      const missing = make('cdn.other.org');
      await missing.init();
      assert.equal(missing.cdnHost, undefined, 'never another address');
      const chosen = make('cdn.example.com');
      await chosen.init();
      assert.equal(chosen.cdnHost, 'cdn.example.com');
      const notes = { tub: 'notes', hostname: 'notes.example.com', port: 3000 };
      await chosen.publishCdn([notes]);
      assert.equal(chosen.cdnReady, true);
      const [ingress] = [...cf.s.ingress.values()];
      assert.ok(ingress!.some((r: { hostname?: string; service: string }) => r.hostname === 'cdn.example.com' && r.service === 'http://tubd-dashboard:7072'));
      assert.ok(ingress!.some((r: { hostname?: string }) => r.hostname === 'notes.example.com'));
      assert.throws(() => chosen.hostname('cdn'), /serves the CDN/);

      // Off: out of the routes, and still its own.
      const serves = () => [...cf.s.ingress.values()][0]!.some((r: { hostname?: string }) => r.hostname === 'cdn.example.com');
      const { fetchFn } = cf;
      let down = true;
      const flaky = new Edge(tmp, { cloudflare: t => new Cloudflare(t, (...a) => down ? Promise.reject(new Error('Cloudflare is down')) : fetchFn(...a)), docker: dk.docker,
        cdnHost: 'cdn.example.com', dashboard: { label: 'home', container: 'tubd-self', port: 7070 } });
      await chosen.withdrawCdn();
      assert.equal(chosen.cdnReady, false);
      assert.ok(!serves());
      assert.ok([...cf.s.ingress.values()][0]!.some((r: { hostname?: string }) => r.hostname === 'notes.example.com'), 'the others stay');
      assert.ok([...cf.s.records.values()].some((r) => r.name === 'cdn.example.com'), 'its DNS record stays');
      assert.throws(() => chosen.hostname('cdn'), /reserved for the CDN/);
      // Routes set while it is off leave it out.
      await chosen.setRoutes([notes]);
      assert.ok(!serves());
      const restarted = make('cdn.example.com');
      await restarted.init();
      assert.throws(() => restarted.hostname('cdn'), /reserved for the CDN/, 'also after a restart');
      await restarted.publishCdn([notes]);
      assert.ok(serves(), 'the same address again');
      // The name goes back once the CDN is on and empty.
      await restarted.withdrawCdn();
      await restarted.releaseCdn();
      assert.equal(restarted.hostname('cdn'), 'cdn.example.com');
      const later = make('cdn.example.com');
      await later.init();
      assert.equal(later.hostname('cdn'), 'cdn.example.com');

      // Cloudflare out of reach the first time: the name is kept all the same, so no tub takes it before the next try.
      down = false;
      await flaky.init();
      down = true;
      await assert.rejects(flaky.publishCdn([notes]), /Cloudflare/);
      assert.throws(() => flaky.hostname('cdn'), /reserved for the CDN/);
      const afterwards = make('cdn.example.com');
      await afterwards.init();
      assert.throws(() => afterwards.hostname('cdn'), /reserved for the CDN/, 'also after a restart');

      // Out of reach later: it says so, and asking again tries again.
      down = false;
      await flaky.publishCdn([notes]);
      down = true;
      await assert.rejects(flaky.withdrawCdn(), /Cloudflare/);
      down = false;
      assert.ok(serves());
      await flaky.withdrawCdn();
      assert.ok(!serves());
    } finally { await rm(tmp, { recursive: true, force: true }); }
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
    assert.deepEqual(st.edges, [{ colo: 'sin07', since: '2026-11-24T01:00:00Z' }, { colo: 'sin12' }]);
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
    assert.equal(edge.hostname('@', 'example.com'), 'example.com');
    assert.equal(edge.hostname('www', 'example.com'), 'www.example.com');
    assert.equal(edge.hostname('my-notes'), 'my-notes.example.com');
    assert.throws(() => edge.hostname('Bad_Name'), (e: unknown) => e instanceof TubError && e.status === 400);
    assert.throws(() => edge.hostname('-x'), (e: unknown) => e instanceof TubError && e.status === 400);
    assert.throws(() => edge.hostname('www'), (e: unknown) => e instanceof TubError && e.status === 409);
  });

  it('keeps unrelated apex DNS records and refuses a conflicting address', async () => {
    const edge = make();
    await edge.init();
    const txt = { type: 'TXT', name: 'example.com', content: 'verification', id: 'keep-me' };
    cf.s.records.push(txt);
    try {
      await edge.addRecord('notes', 'example.com');
      await edge.removeRecord('notes', 'example.com');
      assert.ok(cf.s.records.includes(txt));
      txt.type = 'A';
      await assert.rejects(edge.checkFree('notes', 'example.com'), /already has/);
    } finally {
      cf.s.records = cf.s.records.filter(r => r.id !== txt.id);
    }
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

  it('hands a record to another tub in place, and only one that is the first tub’s', async () => {
    const edge = make();
    await edge.init();
    await edge.addRecord('notes', 'n2.example.com');
    const before = cf.s.records.find((r) => r.name === 'n2.example.com')!;
    const { id, content } = before;
    await edge.handRecord('notes', 'photos', 'n2.example.com');
    const now = cf.s.records.filter((r) => r.name === 'n2.example.com');
    assert.deepEqual(now.map((r) => [r.id, r.content, r.comment]), [[id, content, 'shebang-tub:photos']], 'the same record: the address never stops resolving');
    await edge.handRecord('notes', 'photos', 'n2.example.com'); // done already
    await edge.checkFree('photos', 'n2.example.com');
    await rejectsWith(edge.handRecord('notes', 'blog', 'n2.example.com'), 409);
    await rejectsWith(edge.handRecord('x', 'photos', 'dash.example.com'), 409);
    assert.ok(!cf.s.records.find((r) => r.id === 'r-dash')!.comment?.startsWith('shebang-tub:'));
    // One that somebody deleted at Cloudflare comes back.
    await edge.removeRecord('photos', 'n2.example.com');
    await edge.handRecord('photos', 'notes', 'n2.example.com');
    assert.equal(cf.s.records.find((r) => r.name === 'n2.example.com')?.comment, 'shebang-tub:notes');
    await edge.removeRecord('notes', 'n2.example.com');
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

  it('connects a second domain with a tunnel and connector of its own, and routes each address to its domain', async () => {
    const edge = make();
    await edge.init();
    await rejectsWith(edge.enable('example.com', TOKEN), 409, /already connected/);
    const st = await edge.enable('example.org', TOKEN);
    assert.deepEqual(edge.domains, ['example.com', 'example.org']);
    assert.equal(st.domain, 'example.com', 'the first stays the main one');
    assert.deepEqual(st.tunnels?.map((t) => t.domain), ['example.com', 'example.org']);
    const live = [...cf.s.tunnels].filter(([, t]) => !t.deleted);
    const second = live.find(([, t]) => /^tubd-[a-f0-9]{6}-[a-f0-9]{4}$/.test(t.name));
    assert.ok(second, 'the second tunnel has a name of its own');
    const runs = dk.calls.filter((c) => c.args[0] === 'run');
    const last = runs.at(-1)!;
    assert.match(last.args[last.args.indexOf('--name') + 1], /^tubd-[a-f0-9]{6}-tunnel-[a-f0-9]{4}$/);
    assert.equal(last.args[last.args.indexOf('--network') + 1], edge.network, 'every connector shares the one edge network');
    assert.equal(last.env?.TUNNEL_TOKEN, `run-token-${second[0]}`);

    assert.equal(edge.hostname('notes'), 'notes.example.com');
    assert.equal(edge.hostname('notes', 'example.org'), 'notes.example.org');
    assert.throws(() => edge.hostname('notes', 'example.net'), (e: unknown) => e instanceof TubError && e.status === 400);
    await edge.addRecord('notes', 'notes.example.org');
    const rec = cf.s.records.find((r) => r.name === 'notes.example.org')!;
    assert.equal(rec.content, `${second[0]}.cfargotunnel.com`, 'its record points at its own tunnel');
    await edge.setRoutes([
      { tub: 'notes', hostname: 'notes.example.com', port: 3000 },
      { tub: 'notes', hostname: 'notes.example.org', port: 3000 },
    ]);
    const first = live.find(([, t]) => /^tubd-[a-f0-9]{6}$/.test(t.name))!;
    assert.deepEqual(cf.s.ingress.get(first[0])?.map((r) => r.hostname), ['notes.example.com', undefined]);
    assert.deepEqual(cf.s.ingress.get(second[0])?.map((r) => r.hostname), ['notes.example.org', undefined]);
  });

  it('routes approved friend addresses through the owner and releases only shared names',async()=>{
    const edge=make();await edge.init();
    const local=[{tub:'notes',hostname:'notes.example.org',port:3000}];
    await edge.setRoutes(local);
    await rejectsWith(edge.setSharedHosts(['notes.example.org']),409);
    await rejectsWith(edge.setSharedHosts(['x.other.org']),409);
    await rejectsWith(edge.setSharedHosts(['admin.example.org']),409);
    await edge.setSharedHosts(['music.example.org','pics.example.org']);
    await edge.setRoutes(local);
    const routes=()=>[...cf.s.ingress.values()].flat();
    assert.match(routes().find(r=>r.hostname==='pics.example.org')!.service,/^http:\/\/tubd-share-proxy:\d+$/);
    assert.equal(routes().find(r=>r.hostname==='notes.example.org')!.service,'http://tub-notes:3000');
    await rejectsWith(edge.checkFree('app','pics.example.org'),409);
    await edge.setSharedHosts([]);
    assert.ok(!routes().some(r=>r.hostname==='pics.example.org'));
    assert.ok(!cf.s.records.some(r=>r.name==='music.example.org'));
    assert.ok(cf.s.records.some(r=>r.name==='notes.example.org'));
  });

  it('a restart brings both back; disconnecting one keeps the other', async () => {
    const edge = make();
    await edge.init();
    assert.deepEqual(edge.domains, ['example.com', 'example.org']);
    await edge.removeRecord('notes', 'notes.example.org');
    const org = [...cf.s.tunnels].find(([, t]) => !t.deleted && /-[a-f0-9]{4}$/.test(t.name))![0];
    await edge.disable('example.org');
    assert.equal(cf.s.tunnels.get(org)?.deleted, true);
    assert.deepEqual(edge.domains, ['example.com']);
    assert.ok([...dk.containers.keys()].every((c) => !/-tunnel-[a-f0-9]{4}$/.test(c)), 'its connector is gone');
    assert.equal((await edge.status()).enabled, true);
    const again = make();
    await again.init();
    assert.deepEqual(again.domains, ['example.com']);
  });

  it('reads the one-tunnel file of earlier versions', async () => {
    const file = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8'));
    await writeFile(path.join(dir, 'tunnel.json'), JSON.stringify(file.tunnels[0]));
    const edge = make();
    await edge.init();
    assert.deepEqual(edge.domains, ['example.com']);
    assert.equal(edge.hostname('x'), 'x.example.com');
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
    assert.deepEqual(await edge.connectFinish(code, state), { zones: ['example.com', 'example.org'] });
    await rejectsWith(edge.connectFinish(code, state), 400, /expired or was already used/);
    assert.deepEqual((await edge.status()).zones, ['example.com', 'example.org']);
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
    const saved = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8')).tunnels[0];
    assert.equal(saved.token, undefined);
    assert.equal(saved.grant.refreshToken, cf.s.refresh);
    assert.equal((await stat(path.join(dir, 'tunnel.json'))).mode & 0o777, 0o600);
  });

  it('refreshes an expiring token once for many callers, and saves the new refresh token', async () => {
    const edge = make();
    await edge.init();
    const file = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8'));
    file.tunnels[0].grant.expiresAt = Date.now() + 10_000; // inside the one-minute margin
    await writeFile(path.join(dir, 'tunnel.json'), JSON.stringify(file));
    const fresh = make();
    await fresh.init();
    const before = cf.s.refreshes;
    await Promise.all([fresh.status(), fresh.checkFree('a', 'a.example.com'), fresh.checkFree('b', 'b.example.com'), fresh.setRoutes([])]);
    assert.equal(cf.s.refreshes, before + 1, 'one refresh; a second would reuse a spent refresh token');
    const after = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8')).tunnels[0];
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
    const saved = JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8')).tunnels[0];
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
    assert.deepEqual(connect?.args, ['network', 'connect', '--alias', 'tubd-dashboard', '--gw-priority=-1', edge.network, 'tubd-self'], 'joins without taking the default route');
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

  it('moves to another domain made the main one: the new record first, then the old one goes', async () => {
    const edge = make();
    await edge.init(); // example.com is connected already, from the test before
    await edge.enable('example.org', 't');
    await edge.publishDashboard();
    assert.equal(edge.dashboardHost, 'tub.example.com');
    await edge.setMain('example.org');
    assert.deepEqual(edge.domains, ['example.org', 'example.com']);
    assert.equal(edge.dashboardHost, 'tub.example.org');
    assert.equal(cf.s.records.filter((r) => r.name === 'tub.example.org').length, 1);
    assert.equal(cf.s.records.filter((r) => r.name === 'tub.example.com').length, 0);
    assert.equal(edge.hostname('notes'), 'notes.example.org', 'new addresses go to the main domain');
    const again = make();
    await again.init();
    assert.equal(again.domain, 'example.org', 'the choice is saved');
    await rejectsWith(edge.setMain('example.net'), 400, /not connected/);
    // Someone else's record at the new name refuses the move, and nothing changes.
    cf.s.records.push({ id: 'r-tub-com', type: 'A', name: 'tub.example.com', content: '192.0.2.9' });
    await rejectsWith(edge.setMain('example.com'), 409, /tub\.example\.com is taken/);
    assert.equal(edge.domain, 'example.org');
    assert.equal(cf.s.records.filter((r) => r.name === 'tub.example.org').length, 1, 'the dashboard keeps its record');
    cf.s.records = cf.s.records.filter((r) => r.id !== 'r-tub-com');
    await edge.setMain('example.com');
    await edge.unpublishDashboard();
    await edge.disable('example.org');
  });

  it('will not take over a name that already has a record', async () => {
    cf.s.records.push({ id: 'r-tub', type: 'A', name: 'tub.example.com', content: '192.0.2.9' });
    const edge = make();
    await edge.init();
    await rejectsWith(edge.publishDashboard(), 409, /did not create/);
  });
});

describe('tubs.dev through Shebang services', () => {
  let dir: string;
  const TOKEN = 'cf-good-token';
  let cf: ReturnType<typeof fakeCloudflare>;
  let dk: ReturnType<typeof fakeDocker>;
  /** A stand-in for shebang services' relay API: one relay, names taken by others, routes as sent. */
  const relay = () => {
    const s = { relays: new Map<string, { instance: string; routes: RelayRoute[] }>(), taken: new Set(['taken-tubs', 'notes-other']), calls: [] as string[] };
    const api: RelayApi = {
      check: async (name, instance) => {
        const mine = s.relays.get(name)?.instance === instance;
        return s.taken.has(name) && !mine ? { name, hostname: `${name}.tubs.dev`, available: false, reason: 'taken', message: `${name}.tubs.dev is taken. Choose another name.` } : { name, hostname: `${name}.tubs.dev`, available: true };
      },
      create: async (name, instance) => {
        s.calls.push(`create ${name}`);
        if (s.taken.has(name)) throw new TubError(409, `${name}.tubs.dev is taken. Choose another name.`);
        s.relays.set(name, { instance, routes: s.relays.get(name)?.routes ?? [] });
        return { name, domain: 'tubs.dev', hostname: `${name}.tubs.dev`, frp: { serverAddr: 'frp.shebang.pro', serverPort: 7000, user: name, token: `frp-token-${name}` } };
      },
      health: async (name) => (s.relays.get(name)?.routes.length ? { status: 'healthy', connections: 1, edges: [], routes: s.relays.get(name)!.routes } : { status: 'inactive', connections: 0, edges: [], routes: [] }),
      // Like shebang services': the login, then one proxy per route.
      frpcConfig: async (name) =>
        [`user = "${name}"`, `metadatas.token = "frp-token-${name}"`, ...(s.relays.get(name)?.routes ?? []).map((r) => `[[proxies]]\nname = "web:${r.hostname}"\ncustomDomains = ["${r.hostname}"]`)].join('\n') + '\n',
      hostname: async (name, hostname) => ({ hostname, available: !s.taken.has(hostname.replace(/\.tubs\.dev$/, '')) && (hostname === `${name}.tubs.dev` || hostname.endsWith(`-${name}.tubs.dev`)), message: `${hostname} is taken` }),
      setRoutes: async (name, routes) => {
        s.calls.push(`routes ${name} ${routes.map((r) => r.hostname).join(',')}`);
        s.relays.get(name)!.routes = routes;
      },
      remove: async (name) => {
        s.calls.push(`remove ${name}`);
        s.relays.delete(name);
      },
    };
    return { s, api };
  };
  let r: ReturnType<typeof relay>;
  let offered = true;
  const make = (opts: EdgeOptions = {}) =>
    new Edge(dir, {
      cloudflare: (t) => new Cloudflare(t, cf.fetchFn),
      docker: dk.docker,
      image: 'cloudflared:test',
      frpcImage: 'frpc:test',
      dashboard: { label: 'sunny-tubs', container: 'tubd-self', port: 7070 },
      relay: () => (offered ? r.api : undefined),
      ...opts,
    });

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-relay-'));
    cf = fakeCloudflare(TOKEN);
    dk = fakeDocker();
    r = relay();
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('is refused without Shebang services, and asks shebang services about the name', async () => {
    offered = false;
    const edge = make();
    await edge.init();
    assert.equal(edge.relayOffered, false);
    await rejectsWith(edge.enableRelay('sunny-tubs'), 409, /Shebang service/);
    offered = true;
    assert.equal((await edge.checkRelay('taken-tubs')).available, false);
    assert.equal((await edge.checkRelay('sunny-tubs')).available, true);
    await rejectsWith(edge.enableRelay('taken-tubs'), 409, /taken/);
    assert.equal(edge.enabled, false);
  });

  it('runs frpc with the configuration shebang services hands out; tubs are <label>-<name>.tubs.dev and the dashboard <name>.tubs.dev', async () => {
    const edge = make();
    await edge.init();
    const st = await edge.enableRelay('sunny-tubs');
    assert.equal(st.domain, 'tubs.dev');
    assert.equal(st.via, 'relay');
    assert.equal(st.status, 'idle', 'frpc running with no addresses yet is ready, not down');
    assert.equal(edge.relayName, 'sunny-tubs');
    const container = `tubd-${edge.instanceId}-tunnel-tubsdev`;
    const runCall = dk.calls.find((c) => c.args[0] === 'run' && c.args.includes(container));
    assert.ok(runCall, 'the connector runs');
    assert.equal(runCall.env, undefined, 'no token in its environment: it is in the configuration');
    assert.deepEqual(runCall.args.slice(-3), ['frpc:test', '-c', '/etc/frp/frpc.toml']);
    assert.equal(runCall.args[runCall.args.indexOf('-v') + 1], `${path.join(dir, 'frpc')}:/etc/frp:ro`, 'the folder is mounted, so a rewritten file shows');
    const toml = path.join(dir, 'frpc', 'frpc.toml');
    assert.match(await readFile(toml, 'utf8'), /metadatas\.token = "frp-token-sunny-tubs"/);
    assert.equal((await stat(toml)).mode & 0o777, 0o600, 'the token is readable by tubd only');
    assert.equal(edge.hostname('notes'), 'notes-sunny-tubs.tubs.dev');
    assert.equal(edge.dashboardHost, 'sunny-tubs.tubs.dev');
    assert.throws(() => edge.hostname('x'.repeat(60)), (e: unknown) => e instanceof TubError && e.status === 400);

    await edge.checkFree('notes', 'notes-sunny-tubs.tubs.dev');
    await rejectsWith(edge.checkFree('other', 'notes-other.tubs.dev'), 409);
    await edge.addRecord('notes', 'notes-sunny-tubs.tubs.dev'); // no DNS call of its own: the route brings the record
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes-sunny-tubs.tubs.dev', port: 3000 }]);
    assert.deepEqual(r.s.relays.get('sunny-tubs')!.routes, [
      { hostname: 'notes-sunny-tubs.tubs.dev', service: 'http://tub-notes:3000', tub: 'notes' },
      { hostname: 'sunny-tubs.tubs.dev', service: 'http://tubd-dashboard:7070', tub: '_dashboard' },
    ]);
    // New routes mean a new configuration: written, and frpc restarted to read it. The same routes again change nothing.
    assert.match(await readFile(toml, 'utf8'), /customDomains = \["notes-sunny-tubs\.tubs\.dev"\]/);
    const restarts = () => dk.calls.filter((c) => c.args[0] === 'restart' && c.args[1] === container).length;
    assert.equal(restarts(), 1);
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes-sunny-tubs.tubs.dev', port: 3000 }]);
    assert.equal(restarts(), 1);
    assert.equal((await edge.status()).status, 'healthy');
    // Connecting again under the same name adopts it; another name is refused.
    await edge.enableRelay('sunny-tubs');
    await rejectsWith(edge.enableRelay('other-tubs'), 409, /already connected/);
  });

  it('puts a domain of the owner\'s own first: it becomes the main one, and tubs.dev stays an extra', async () => {
    const edge = make();
    await edge.init();
    await edge.enable('example.com', TOKEN);
    assert.deepEqual(edge.domains, ['example.com', 'tubs.dev']);
    assert.equal(edge.domain, 'example.com');
    assert.equal(edge.dashboardHost, 'sunny-tubs.example.com');
    assert.equal(edge.hostname('notes'), 'notes.example.com');
    assert.equal(edge.hostname('notes', 'tubs.dev'), 'notes-sunny-tubs.tubs.dev');
    await edge.setRoutes([
      { tub: 'notes', hostname: 'notes.example.com', port: 3000 },
      { tub: 'notes', hostname: 'notes-sunny-tubs.tubs.dev', port: 3000 },
    ]);
    // tubs.dev no longer carries the dashboard: it is on the main domain now.
    assert.deepEqual(r.s.relays.get('sunny-tubs')!.routes.map((x) => x.hostname), ['notes-sunny-tubs.tubs.dev']);
    // (The second address at <name>.tubs.dev is gone since 0.30: Mobile connect has a relay of its own.)
    assert.equal(edge.relayDashboardHost, undefined);
  });

  it('switched off, tubs.dev keeps the name and learns of new addresses; on again it asks for its configuration first', async () => {
    const edge = make();
    await edge.init();
    const container = `tubd-${edge.instanceId}-tunnel-tubsdev`;
    const routes = ['notes', 'wiki'].map((tub) => ({ tub, hostname: `${tub}-sunny-tubs.tubs.dev`, port: 3000 }));
    await edge.pause('tubs.dev', true);
    await edge.setRoutes(routes);
    await edge.reloadRelay();
    await edge.enableRelay('sunny-tubs');
    assert.ok(!dk.containers.has(container));
    assert.ok(!r.s.calls.includes('remove sunny-tubs'));
    assert.deepEqual(r.s.relays.get('sunny-tubs')!.routes.map((x) => x.hostname), routes.map((x) => x.hostname));
    // The name is no longer this machine's, or nobody can say: it stays off.
    const { frpcConfig } = r.api;
    r.api.frpcConfig = async () => { throw new TubError(403, 'sunny-tubs.tubs.dev belongs to another machine.'); };
    await rejectsWith(edge.pause('tubs.dev', false), 403, /another machine/);
    assert.ok(!dk.containers.has(container));
    assert.equal((await edge.status()).tunnels!.find((x) => x.via === 'relay')!.paused, true);
    r.api.frpcConfig = frpcConfig;
    await edge.pause('tubs.dev', false);
    assert.ok(dk.containers.has(container));
    assert.match(await readFile(path.join(dir, 'frpc', 'frpc.toml'), 'utf8'), /customDomains = \["wiki-sunny-tubs\.tubs\.dev"\]/);
  });

  it('disconnecting tubs.dev hands the name back to shebang services', async () => {
    const edge = make();
    await edge.init();
    await edge.disable('tubs.dev');
    assert.ok(r.s.calls.includes('remove sunny-tubs'));
    await assert.rejects(stat(path.join(dir, 'frpc')), { code: 'ENOENT' }, 'frpc\'s configuration and its token go with it');
    assert.equal(r.s.relays.size, 0);
    assert.deepEqual(edge.domains, ['example.com']);
    assert.equal(edge.relayName, undefined);
  });

  it('keeps the frpc that runs until the owner agrees to a newer one', async () => {
    const holds = new Holds(dir);
    await make().init();
    const first = make();
    await first.init();
    await first.enableRelay('sunny-tubs');
    const container = `tubd-${first.instanceId}-tunnel-tubsdev`;
    const replaced = () => dk.calls.filter((c) => ['rm', 'run'].includes(c.args[0]!) && c.args.includes(container)).length;
    const before = replaced();
    const edge = make({ frpcImage: 'frpc:new', holds });
    await edge.init();
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes-sunny-tubs.tubs.dev', port: 3000 }]);
    assert.equal(replaced(), before);
    assert.deepEqual(dk.calls.filter((c) => c.args.includes(container)).at(-1)!.args, ['restart', container], 'it still learns of new routes');
    assert.deepEqual(holds.list(), [{ part: 'addresses', container, from: 'frpc:test', to: 'frpc:new' }]);
    // Without a clear answer from Docker it is left alone, and the hold too. Only a new route is an error.
    const waiting = holds.list(), routes = ['notes', 'wiki'].map((tub) => ({ tub, hostname: `${tub}-sunny-tubs.tubs.dev`, port: 3000 }));
    dk.unclear.add(container);
    await assert.doesNotReject(edge.setRoutes(routes.slice(0, 1)), 'nothing new for it');
    await assert.rejects(edge.setRoutes(routes), /Cannot connect/);
    assert.equal(dk.containers.get(container), 'frpc:test');
    assert.deepEqual(holds.list(), waiting);
    dk.unclear.clear();
    await edge.setRoutes(routes);
    assert.deepEqual(dk.calls.filter((c) => c.args.includes(container)).at(-1)!.args, ['restart', container], 'frpc still learns of the route it missed');
    await holds.approve('addresses', []);
    await edge.reloadRelay();
    assert.equal(dk.containers.get(container), 'frpc:new');
    assert.deepEqual(holds.list(), []);
    // Before shebang services 0.2.0 this was cloudflared: another program doesn't wait.
    await holds.done('addresses');
    dk.containers.set(container, 'cloudflared:test');
    await edge.reloadRelay();
    assert.equal(dk.containers.get(container), 'frpc:new');
    await edge.disable('tubs.dev');
  });
});

describe('a tunnel switched off', () => {
  const TOKEN = 'cf-good-token';
  const notes = { tub: 'notes', hostname: 'notes.example.com', port: 3000 };
  const wiki = { tub: 'wiki', hostname: 'wiki.example.com', port: 80 };

  async function connected(t: { after: (fn: () => Promise<void>) => void }) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-off-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const cf = fakeCloudflare(TOKEN), dk = fakeDocker();
    const make = (opts: EdgeOptions = {}) => new Edge(dir, { cloudflare: (x) => new Cloudflare(x, cf.fetchFn), docker: dk.docker, image: 'cloudflared:test', ...opts });
    const edge = make();
    await edge.init();
    await edge.enable('example.com', TOKEN);
    await edge.enable('example.org', TOKEN);
    await edge.addRecord('notes', notes.hostname);
    await edge.setRoutes([notes]);
    const connector = `tubd-${edge.instanceId}-tunnel`;
    const routed = () => [...cf.s.ingress.values()].flat().map((r) => r.hostname).filter(Boolean).sort();
    return { dir, cf, dk, make, edge, connector, routed, running: () => [...dk.containers.keys()].filter((c) => c.startsWith(connector) && !dk.stopped.has(c)).length };
  }

  it('stops its connector, and keeps the tunnel, its records and the other domain', async (t) => {
    const { cf, dk, edge, connector, routed, running } = await connected(t);
    assert.equal(running(), 2);
    const [records, tunnels] = [JSON.stringify([...cf.s.records]), JSON.stringify([...cf.s.tunnels])];
    await edge.pause('example.com', true);
    assert.ok(!dk.containers.has(connector), 'nothing is left that Docker could start again');
    assert.equal(running(), 1);
    assert.equal(JSON.stringify([...cf.s.records]), records);
    assert.equal(JSON.stringify([...cf.s.tunnels]), tunnels);
    assert.deepEqual(routed(), ['notes.example.com']);
    const st = await edge.status();
    assert.deepEqual(st.tunnels!.map((x) => [x.domain, x.paused, x.status]), [['example.com', true, undefined], ['example.org', undefined, 'healthy']]);
    assert.deepEqual(edge.domains, ['example.com', 'example.org'], 'it is still the main domain');
    assert.equal(edge.hostname('x'), 'x.example.com');
  });

  it('does not become the main domain while it is off: the dashboard would go off the internet with it', async (t) => {
    const { edge } = await connected(t);
    await edge.pause('example.org', true);
    await assert.rejects(edge.setMain('example.org'), (e: unknown) => e instanceof TubError && e.status === 409 && /Turn example\.org on first/.test(e.message));
    assert.deepEqual(edge.domains, ['example.com', 'example.org']);
    await edge.pause('example.org', false);
    await edge.setMain('example.org');
    assert.deepEqual(edge.domains, ['example.org', 'example.com']);
  });

  it('stays off over a restart, an update and a changed address, and learns of the change', async (t) => {
    const { cf, dk, make, edge, connector, routed } = await connected(t);
    await edge.pause('example.com', true);
    const next = make({ image: 'cloudflared:new', front: () => true, caddyImage: 'caddy:test' });
    await next.init();
    await next.addRecord('wiki', wiki.hostname);
    await next.setRoutes([notes, wiki]);
    await next.finishHeld();
    await next.ensureConnector();
    assert.ok(!dk.containers.has(connector));
    assert.deepEqual(routed(), ['notes.example.com', 'wiki.example.com']);
    assert.equal((await next.connectorAddresses()).length, 2, 'the other connector and Caddy: a request from anywhere else names no visitor');
    await next.pause('example.com', false);
    assert.equal(dk.containers.get(connector), 'cloudflared:new');
    assert.equal((await next.status()).tunnels![0]!.paused, undefined);
    assert.equal([...cf.s.tunnels.values()].filter((x) => !x.deleted).length, 2, 'the same tunnels');
    const again = make({ image: 'cloudflared:new' });
    await again.init();
    assert.ok(dk.containers.has(connector));
  });

  it('is off after a crash halfway, and on again only when its connector started', async (t) => {
    const { dir, dk, make, edge, connector } = await connected(t);
    await edge.pause('example.com', true);
    dk.containers.set(connector, 'cloudflared:test'); // tubd stopped between the choice and the connector
    const next = make();
    await next.init();
    assert.ok(!dk.containers.has(connector));
    dk.failRun.add('cloudflared:test');
    await assert.rejects(next.pause('example.com', false));
    assert.equal((await next.status()).tunnels![0]!.paused, true);
    assert.equal(JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8')).tunnels[0].paused, true);
    dk.failRun.clear();
    await next.pause('example.com', false);
    assert.ok(dk.containers.has(connector));
  });

  it('stays on when Docker gives no clear answer', async (t) => {
    const { dir, dk, edge, connector } = await connected(t);
    dk.unclear.add(connector);
    await rejectsWith(edge.pause('example.com', true), 502);
    dk.unclear.clear();
    assert.ok(dk.containers.has(connector));
    assert.equal((await edge.status()).tunnels![0]!.paused, undefined);
    assert.equal(JSON.parse(await readFile(path.join(dir, 'tunnel.json'), 'utf8')).tunnels[0].paused, undefined);
  });

  it('waits for no agreement to an update, and can be disconnected', async (t) => {
    const { dir, cf, dk, make, edge, connector } = await connected(t);
    const holds = new Holds(dir);
    const next = make({ image: 'cloudflared:new', holds });
    await next.init();
    await next.setRoutes([notes]);
    assert.ok(holds.list().some((x) => x.container === connector));
    assert.deepEqual((await next.heldTraffic()).tubs, ['notes']);
    await next.pause('example.com', true);
    assert.ok(!holds.list().some((x) => x.container === connector), 'it carries nothing');
    assert.deepEqual((await next.heldTraffic()).tubs, []);
    await next.disable('example.com');
    assert.deepEqual(next.domains, ['example.org']);
    assert.equal([...cf.s.tunnels.values()].filter((x) => !x.deleted).length, 1);
    assert.equal(dk.containers.has(connector), false);
    await rejectsWith(edge.pause('nowhere.example', true), 400);
    await next.addProxy({ domain: 'home.example', kind: 'direct', email: 'a@home.example' });
    await rejectsWith(next.pause('home.example', true), 409, /reverse proxy/);
  });
});

describe('traffic analytics: tubd\'s Caddy in front of the tunnels', () => {
  let dir: string;
  const TOKEN = 'cf-good-token';
  let cf: ReturnType<typeof fakeCloudflare>;
  let dk: ReturnType<typeof fakeDocker>;
  let front = true;
  const make = () =>
    new Edge(dir, {
      cloudflare: (t) => new Cloudflare(t, cf.fetchFn),
      docker: dk.docker,
      image: 'cloudflared:test',
      caddyImage: 'caddy:test',
      dashboard: { label: 'tub', container: 'tubd-self', port: 7070 },
      shebangPaths: () => true,
      front: () => front,
      leaveMs: 20,
    });
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-front-'));
    cf = fakeCloudflare(TOKEN);
    dk = fakeDocker();
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('sends every tub address through Caddy, which logs it, and the dashboard straight to tubd', async () => {
    const edge = make();
    await edge.init();
    await edge.enable('example.com', TOKEN);
    await edge.publishDashboard();
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }]);
    const caddy = `tubd-${edge.instanceId}-caddy`;
    const [id] = [...cf.s.tunnels.keys()];
    assert.deepEqual(cf.s.ingress.get(id), [
      { hostname: 'notes.example.com', service: `http://${caddy}:8080` },
      { hostname: 'tub.example.com', service: 'http://tubd-dashboard:7070' },
      { service: 'http_status:404' },
    ]);
    const run = dk.calls.find((c) => c.args[0] === 'run' && c.args.includes(caddy))!.args;
    assert.ok(!run.includes('-p'), 'no ports on the machine: the connectors reach it over the edge network');
    assert.ok(run.includes(`${path.join(dir, 'caddy', 'logs')}:/var/log/tubd-caddy`), 'its log is where tubd reads it');
    assert.equal(edge.trafficLog, path.join(dir, 'caddy', 'logs', 'access.log'));
    const conf = JSON.parse(await readFile(path.join(dir, 'caddy', 'etc', 'caddy.json'), 'utf8')) as { apps: { http: { servers: { front: { routes: { match?: { host: string[] }[]; handle: { routes?: { match?: unknown; handle: { upstreams: { dial: string }[] }[] }[] }[] }[] } } } } };
    const notes = conf.apps.http.servers.front.routes[0]!;
    assert.deepEqual(notes.match, [{ host: ['notes.example.com'] }]);
    assert.deepEqual(notes.handle[0]!.routes!.map((r) => r.handle[0]!.upstreams[0]!.dial), ['tubd-dashboard:7070', 'tub-notes:3000'], 'analytics\' path to tubd, the rest to the tub');
    assert.equal(conf.apps.http.servers.front.routes.length, 2, 'the tub, then 404 for anything else: the dashboard is not in front');
    assert.equal((await edge.status()).front, 'running');
    // The same routes again: Caddy is left alone.
    const n = dk.calls.length;
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }]);
    assert.equal(dk.calls.slice(n).filter((c) => c.args.includes(caddy)).length, 0);
    // A new address: Caddy reloads before the tunnel sends it there.
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }, { tub: 'blog', hostname: 'blog.example.com', port: 80 }]);
    assert.deepEqual(dk.calls.at(-1)?.args.slice(0, 3), ['exec', caddy, 'caddy']);
  });

  it('sends them to the tubs straight when Caddy will not start, and when traffic analytics is off', async () => {
    const edge = make();
    await edge.init();
    const caddy = `tubd-${edge.instanceId}-caddy`;
    const [id] = [...cf.s.tunnels.keys()];
    dk.containers.delete(caddy);
    dk.failRun.add('caddy:test');
    const was = console.error;
    console.error = () => undefined;
    try {
      await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }]);
    } finally {
      console.error = was;
    }
    assert.deepEqual(cf.s.ingress.get(id)?.[0], { hostname: 'notes.example.com', path: '^/_shebang/', service: 'http://tubd-dashboard:7070' });
    assert.deepEqual(cf.s.ingress.get(id)?.[1], { hostname: 'notes.example.com', service: 'http://tub-notes:3000' });
    dk.failRun.delete('caddy:test');
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }]);
    assert.equal(cf.s.ingress.get(id)?.[0]?.service, `http://${caddy}:8080`, 'back in front once it starts');

    front = false;
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }]);
    assert.equal(cf.s.ingress.get(id)?.[1]?.service, 'http://tub-notes:3000');
    assert.equal((await edge.status()).front, undefined);
    await until(() => !dk.containers.has(caddy), 'Caddy goes: nothing is left for it');
    front = true;
  });

  it('keeps serving an address until the connectors send it to its tub straight, so visitors notice nothing', async () => {
    front = true;
    const edge = make();
    await edge.init();
    const caddy = `tubd-${edge.instanceId}-caddy`;
    const [id] = [...cf.s.tunnels.keys()];
    const served = async () => {
      const conf = JSON.parse(await readFile(path.join(dir, 'caddy', 'etc', 'caddy.json'), 'utf8')) as { apps: { http: { servers: { front: { routes: { match?: { host: string[] }[] }[] } } } } };
      return conf.apps.http.servers.front.routes.flatMap((r) => r.match?.[0]?.host ?? []).sort();
    };
    const notes = { tub: 'notes', hostname: 'notes.example.com', port: 3000 };
    const blog = { tub: 'blog', hostname: 'blog.example.com', port: 80 };
    const gate = { user: 'guest', hash: '$2a$14$' + 'x'.repeat(53) };
    await edge.setRoutes([notes, blog]);
    // What Caddy still served when Cloudflare was told of the new routes.
    const seen: { up: boolean; hosts: string[] }[] = [];
    const real = cf.s.ingress.set.bind(cf.s.ingress);
    cf.s.ingress.set = (k, v) => {
      seen.push({ up: dk.containers.has(caddy), hosts: JSON.parse(readFileSync(path.join(dir, 'caddy', 'etc', 'caddy.json'), 'utf8')).apps.http.servers.front.routes.flatMap((r: { match?: { host: string[] }[] }) => r.match?.[0]?.host ?? []).sort() });
      return real(k, v);
    };
    try {
      // One has a password, so Caddy stays for it: the other is served until it has moved.
      front = false;
      await edge.setRoutes([{ ...notes, rules: { gate } }, blog]);
      assert.deepEqual(seen.at(-1), { up: true, hosts: ['blog.example.com', 'notes.example.com'] });
      assert.ok(cf.s.ingress.get(id)!.some((r) => r.service === 'http://tub-blog:80'));
      await until(async () => (await served()).join() === 'notes.example.com', 'the one that moved is let go');
      // None needs it any more: it goes, but after they moved.
      await edge.setRoutes([notes, blog]);
      assert.deepEqual(seen.at(-1), { up: true, hosts: ['notes.example.com'] });
      await until(() => !dk.containers.has(caddy), 'Caddy goes');
      // Back in front before it went: it stays.
      front = true;
      await edge.setRoutes([notes, blog]);
      front = false;
      await edge.setRoutes([notes, blog]);
      front = true;
      await edge.setRoutes([notes, blog]);
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(dk.containers.has(caddy), true);
      assert.deepEqual(await served(), ['blog.example.com', 'notes.example.com']);
    } finally {
      cf.s.ingress.set = real;
    }
  });

  it('with analytics off, puts Caddy in front of only the addresses with a password or a maintenance page, and never lets them past it', async () => {
    front = false;
    const edge = make();
    await edge.init();
    const caddy = `tubd-${edge.instanceId}-caddy`;
    const [id] = [...cf.s.tunnels.keys()];
    const gate = { user: 'guest', hash: '$2a$14$' + 'x'.repeat(53) };
    await edge.setRoutes([
      { tub: 'notes', hostname: 'notes.example.com', port: 3000, rules: { gate } },
      { tub: 'blog', hostname: 'blog.example.com', port: 80 },
      { tub: 'shop', hostname: 'shop.example.com', port: 8080, rules: { maintenance: { tub: 'shop', message: 'Back at <5>' } } },
    ]);
    const ingress = cf.s.ingress.get(id)!;
    const to = (h: string) => ingress.filter((r) => r.hostname === h).map((r) => r.service);
    assert.deepEqual(to('notes.example.com'), [`http://${caddy}:8080`]);
    assert.deepEqual(to('shop.example.com'), [`http://${caddy}:8080`]);
    assert.ok(to('blog.example.com').includes('http://tub-blog:80'), 'an address without rules goes to its tub straight');
    type H = { handler: string; status_code?: number; body?: string; providers?: { http_basic: { accounts: { username: string; password: string }[] } } };
    const conf = JSON.parse(await readFile(path.join(dir, 'caddy', 'etc', 'caddy.json'), 'utf8')) as { apps: { http: { servers: { front: { routes: { match?: { host: string[] }[]; handle: H[] }[] } } } }; logging: { logs: Record<string, unknown> } };
    const routes = conf.apps.http.servers.front.routes;
    const of = (h: string) => routes.find((r) => r.match?.[0]?.host[0] === h);
    assert.equal(of('blog.example.com'), undefined, 'Caddy only gets the ones with rules');
    assert.equal(of('notes.example.com')!.handle[0]!.handler, 'authentication');
    assert.deepEqual(of('notes.example.com')!.handle[0]!.providers!.http_basic.accounts, [{ username: 'guest', password: gate.hash }]);
    const shop = of('shop.example.com')!.handle;
    assert.equal(shop.length, 1, 'maintenance replaces the proxy');
    assert.equal(shop[0]!.status_code, 503);
    assert.match(shop[0]!.body!, /shop is down for maintenance/);
    assert.match(shop[0]!.body!, /Back at &#60;5&#62;/, 'the message is escaped');
    assert.equal(conf.logging.logs.access, undefined, 'no access log without analytics');

    // Caddy won't start: the addresses with rules are left out, never sent to their tubs without them.
    dk.containers.delete(caddy);
    dk.failRun.add('caddy:test');
    const was = console.error;
    console.error = () => undefined;
    try {
      await edge.setRoutes([
        { tub: 'notes', hostname: 'notes.example.com', port: 3000, rules: { gate } },
        { tub: 'blog', hostname: 'blog.example.com', port: 80 },
      ]);
    } finally {
      console.error = was;
      dk.failRun.delete('caddy:test');
    }
    const after = cf.s.ingress.get(id)!;
    assert.equal(after.some((r) => r.hostname === 'notes.example.com'), false);
    assert.ok(after.some((r) => r.hostname === 'blog.example.com'));

    // Rules gone: Caddy goes too.
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000 }]);
    await until(() => !dk.containers.has(caddy), 'Caddy goes');
    front = true;
  });
});

describe('a newer tubd with newer images', () => {
  const TOKEN = 'cf-good-token';
  const notes = { tub: 'notes', hostname: 'notes.example.com', port: 3000 };
  const blog = { tub: 'blog', hostname: 'blog.example.com', port: 80 };

  /** An instance with a tunnel and Caddy in front, both on the older images, and a newer tubd on the same state. */
  async function upgrade(t: { after: (fn: () => Promise<void>) => void }) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-held-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const cf = fakeCloudflare(TOKEN), dk = fakeDocker();
    const make = (opts: EdgeOptions) => new Edge(dir, { cloudflare: (x) => new Cloudflare(x, cf.fetchFn), docker: dk.docker, front: () => true, ...opts });
    const old = make({ image: 'cloudflared:old', caddyImage: 'caddy:old' });
    await old.init();
    await old.enable('example.com', TOKEN);
    await old.setRoutes([notes]);
    const holds = new Holds(dir);
    const replaced = () => dk.calls.filter((c) => ['rm', 'run', 'pull'].includes(c.args[0]!)).length;
    const ingress = () => Object.fromEntries([...cf.s.ingress.values()].flat().map((r) => [r.hostname ?? '', r.service]));
    return {
      dk, holds, replaced, ingress, before: replaced(),
      connector: `tubd-${old.instanceId}-tunnel`, caddy: `tubd-${old.instanceId}-caddy`,
      make, edge: make({ image: 'cloudflared:new', caddyImage: 'caddy:new', holds }),
      without: () => make({ image: 'cloudflared:new', caddyImage: 'caddy:new' }),
    };
  }

  it('leaves the connector and Caddy running, reloads Caddy, and names both', async (t) => {
    const { dk, holds, replaced, before, connector, caddy, edge } = await upgrade(t);
    await edge.init();
    await edge.setRoutes([notes]);
    await edge.setRoutes([notes, blog]);
    assert.equal(replaced(), before);
    assert.deepEqual(dk.calls.at(-1)!.args.slice(0, 4), ['exec', caddy, 'caddy', 'reload'], 'a new address still reaches the older Caddy');
    assert.deepEqual(holds.list(), [
      { part: 'addresses', container: connector, from: 'cloudflared:old', to: 'cloudflared:new' },
      { part: 'addresses', container: caddy, from: 'caddy:old', to: 'caddy:new' },
    ]);
  });

  it('replaces them once the owner agrees, without a change of routes', async (t) => {
    const { dk, holds, connector, caddy, edge } = await upgrade(t);
    await edge.init();
    await edge.setRoutes([notes]);
    await holds.approve('addresses', []);
    await edge.ensureConnector();
    await edge.setRoutes([notes]);
    assert.equal(dk.containers.get(connector), 'cloudflared:new');
    assert.equal(dk.containers.get(caddy), 'caddy:new');
    assert.deepEqual(holds.list(), []);
  });

  it('keeps what waits when the owner agreed to other images', async (t) => {
    const { dk, holds, connector, caddy, edge } = await upgrade(t);
    await holds.approve('addresses', [], ['cloudflared:new', 'caddy:between']);
    await edge.init();
    await edge.setRoutes([notes]);
    assert.equal(dk.containers.get(connector), 'cloudflared:new');
    assert.equal(dk.containers.get(caddy), 'caddy:old');
    assert.deepEqual(holds.list().map((h) => h.container), [caddy]);
  });

  it('gives Caddy the new image when the ports it publishes change', async (t) => {
    const { dk, holds, connector, caddy, edge } = await upgrade(t);
    await edge.init();
    await edge.setRoutes([notes]);
    await edge.addProxy({ domain: 'example.org', kind: 'direct' });
    assert.equal(dk.containers.get(caddy), 'caddy:new');
    assert.deepEqual(holds.list().map((h) => h.container), [connector]);
  });

  it('replaces the ones that were stopped: they carry nothing', async (t) => {
    const { dk, holds, connector, caddy, edge } = await upgrade(t);
    dk.stopped.add(connector).add(caddy);
    await edge.init();
    await edge.setRoutes([notes]);
    assert.equal(dk.containers.get(connector), 'cloudflared:new');
    assert.equal(dk.containers.get(caddy), 'caddy:new');
    assert.deepEqual(holds.list(), []);
  });

  it('says whose traffic the waiting ones carry, and moves them all when the owner agrees', async (t) => {
    const { dk, holds, connector, caddy, edge } = await upgrade(t);
    assert.deepEqual(await edge.heldTraffic(), { tubs: [], elsewhere: false, direct: false });
    await edge.init();
    assert.deepEqual(await edge.heldTraffic(), { tubs: [], elsewhere: true, direct: false }, 'no routes yet, so no telling');
    await edge.setRoutes([notes, blog]);
    assert.deepEqual(await edge.heldTraffic(), { tubs: ['notes', 'blog'], elsewhere: false, direct: false });
    await edge.setRoutes([]);
    assert.deepEqual(await edge.heldTraffic(), { tubs: [], elsewhere: false, direct: false });
    await edge.setRoutes([notes]);
    await holds.approve('addresses', []);
    await edge.finishHeld();
    assert.equal(dk.containers.get(connector), 'cloudflared:new');
    assert.equal(dk.containers.get(caddy), 'caddy:new');
    assert.deepEqual(holds.list(), []);
    assert.deepEqual(await edge.heldTraffic(), { tubs: [], elsewhere: false, direct: false });
  });

  it('counts direct addresses behind a waiting Caddy, and says so', async (t) => {
    const { holds, caddy, edge } = await upgrade(t);
    await edge.init();
    await edge.setRoutes([notes]);
    await edge.addProxy({ domain: 'example.org', kind: 'direct' });
    const wiki = { tub: 'wiki', hostname: 'wiki.example.org', port: 80 };
    await edge.setRoutes([notes, wiki]);
    assert.deepEqual((await edge.heldTraffic()).tubs, ['notes'], 'Caddy is new: only the tunnel waits');
    holds.pick('addresses', caddy, { running: true, image: 'caddy:old' }, 'caddy:new');
    assert.deepEqual(await edge.heldTraffic(), { tubs: ['notes', 'wiki'], elsewhere: false, direct: true });
  });

  it('says it when one could not be moved', async (t) => {
    const { dk, holds, connector, edge } = await upgrade(t);
    await edge.init();
    await edge.setRoutes([notes]);
    await holds.approve('addresses', []);
    const real = dk.docker;
    const broken = Object.assign(edge as unknown as { docker: typeof real }, { docker: async (...a: Parameters<typeof real>) => {
      if (JSON.stringify(a).includes('"run"')) throw new Error('no space left on device');
      return real(...a);
    } });
    await assert.rejects(edge.finishHeld(), /no space left/);
    broken.docker = real;
    await edge.finishHeld();
    assert.equal(dk.containers.get(connector), 'cloudflared:new');
  });

  it('puts the routes back behind Caddy when a retry starts it', async (t) => {
    const { dk, holds, caddy, edge, ingress } = await upgrade(t);
    const locked = { ...blog, rules: { maintenance: { tub: 'blog', message: 'Back soon' } } };
    await edge.init();
    await edge.setRoutes([notes, locked]);
    const through = { 'notes.example.com': `http://${caddy}:8080`, 'blog.example.com': `http://${caddy}:8080`, '': 'http_status:404' };
    assert.deepEqual(ingress(), through);
    await holds.approve('addresses', []);
    dk.failRun.add('caddy:new');
    await assert.rejects(edge.finishHeld(), /already/);
    assert.deepEqual(ingress(), { 'notes.example.com': 'http://tub-notes:3000', '': 'http_status:404' }, 'without Caddy: straight, and never past the rules');
    dk.failRun.clear();
    await edge.finishHeld();
    assert.equal(dk.containers.get(caddy), 'caddy:new');
    assert.deepEqual(ingress(), through);
  });

  it('leaves everything as it is while Docker gives no clear answer', async (t) => {
    const { dk, holds, replaced, before, connector, caddy, edge, ingress } = await upgrade(t);
    const said = (t as unknown as TestContext).mock.method(console, 'error', () => undefined);
    const front = `http://${caddy}:8080`;
    dk.unclear.add(connector).add(caddy);
    await edge.init();
    await edge.setRoutes([notes]);
    assert.equal(dk.containers.get(caddy), 'caddy:old');
    assert.equal(dk.containers.get(connector), 'cloudflared:old');
    assert.equal(replaced(), before, 'nothing removed or made at start');
    assert.equal(ingress()['notes.example.com'], front, 'still online, through the Caddy that runs');
    assert.match(said.mock.calls.map((c) => c.arguments[0]).join('\n'), /Cannot connect/);

    dk.unclear.clear();
    await edge.init();
    await edge.setRoutes([notes]);
    const waiting = holds.list();
    assert.equal(waiting.length, 2);
    dk.unclear.add(connector).add(caddy);
    await edge.setRoutes([notes]);
    await assert.rejects(edge.ensureConnector(), /Cannot connect/);
    assert.deepEqual(holds.list(), waiting, 'both still wait');

    // A change Caddy didn't get is reported, and reaches it the next time.
    await assert.rejects(edge.setRoutes([notes, blog]), /Cannot connect/);
    assert.deepEqual(holds.list(), waiting);
    assert.equal(ingress()['notes.example.com'], front);
    dk.unclear.clear();
    await edge.setRoutes([notes, blog]);
    assert.deepEqual(dk.calls.at(-1)!.args.slice(0, 4), ['exec', caddy, 'caddy', 'reload']);

    // Agreed to, but not done: it says so, and nothing was touched.
    await holds.approve('addresses', []);
    dk.unclear.add(caddy);
    await assert.rejects(edge.finishHeld(), /Cannot connect/);
    assert.equal(dk.containers.get(caddy), 'caddy:old');
    assert.equal(ingress()['notes.example.com'], front);
    dk.unclear.clear();
    await edge.finishHeld();
    assert.equal(dk.containers.get(caddy), 'caddy:new');
  });

  it('keeps an address with rules online when only its rules put Caddy in front', async (t) => {
    const { dk, caddy, make, ingress } = await upgrade(t);
    const locked = { ...notes, rules: { maintenance: { tub: 'notes', message: 'Back soon' } } };
    const only = () => make({ image: 'cloudflared:old', caddyImage: 'caddy:old', front: () => false });
    const first = only();
    await first.init();
    await first.setRoutes([locked]);
    assert.equal(ingress()['notes.example.com'], `http://${caddy}:8080`);
    const next = only();
    await next.init();
    dk.unclear.add(caddy);
    await next.setRoutes([locked]);
    assert.equal(ingress()['notes.example.com'], `http://${caddy}:8080`);
    assert.equal(dk.containers.get(caddy), 'caddy:old');
  });

  const closed = <R extends { tub: string }>(r: R) => ({ ...r, rules: { maintenance: { tub: r.tub, message: 'Back soon' } } });
  /** Traffic analytics off: only an address with rules puts Caddy in front. */
  async function onlyRules(t: Parameters<typeof upgrade>[0]) {
    const u = await upgrade(t);
    u.dk.containers.delete(u.caddy);
    const edge = u.make({ image: 'cloudflared:old', caddyImage: 'caddy:old', front: () => false });
    await edge.init();
    await edge.enable('example.org', TOKEN);
    await edge.setRoutes([notes]);
    assert.equal(u.dk.containers.has(u.caddy), false, 'nothing for Caddy to do');
    return { ...u, edge, through: `http://${u.caddy}:8080` };
  }

  it('keeps an address online when its first rules can not reach Caddy', async (t) => {
    const { dk, caddy, edge, ingress, through } = await onlyRules(t);
    const wiki = { tub: 'wiki', hostname: 'wiki.example.org', port: 80 };
    const straight = { 'notes.example.com': 'http://tub-notes:3000', '': 'http_status:404' };
    dk.unclear.add(caddy);
    await rejectsWith(edge.setRoutes([closed(notes), blog, wiki]), 502, /left as it is/);
    assert.deepEqual(ingress(), { ...straight, 'wiki.example.org': 'http://tub-wiki:80' }, 'as it was, and the other domain got its route');
    dk.unclear.clear();
    await edge.setRoutes([closed(notes), blog, wiki]);
    const applied = { 'notes.example.com': through, 'blog.example.com': 'http://tub-blog:80', 'wiki.example.org': 'http://tub-wiki:80', '': 'http_status:404' };
    assert.deepEqual(ingress(), applied);

    // Opened and closed again: the file still has the same rules, but no Caddy runs with them.
    await edge.setRoutes([notes, blog, wiki]);
    assert.equal(ingress()['notes.example.com'], 'http://tub-notes:3000');
    dk.unclear.add(caddy);
    await rejectsWith(edge.setRoutes([closed(notes), blog, wiki]), 502, /left as it is/);
    assert.equal(ingress()['notes.example.com'], 'http://tub-notes:3000');
    dk.unclear.clear();
    await edge.setRoutes([closed(notes), blog, wiki]);
    assert.deepEqual(ingress(), applied);
  });

  it('keeps every address as it was when Caddy can not be told of a change to one', async (t) => {
    const { dk, caddy, edge, ingress, through } = await onlyRules(t);
    const org = { tub: 'wiki', hostname: 'wiki.example.org', port: 80 };
    await edge.setRoutes([closed(notes), blog, closed(org)]);
    const was = { 'notes.example.com': through, 'blog.example.com': 'http://tub-blog:80', 'wiki.example.org': through, '': 'http_status:404' };
    assert.deepEqual(ingress(), was);
    dk.unclear.add(caddy);
    await rejectsWith(edge.setRoutes([closed(notes), closed(blog), closed(org)]), 502, /left as it is/);
    assert.deepEqual(ingress(), was, 'blog is not sent to a Caddy that does not know it');
    await rejectsWith(edge.setRoutes([notes, blog, closed(org)]), 502, /left as it is/);
    assert.deepEqual(ingress(), was, 'the caller is told notes is still closed, so it is');
    dk.unclear.clear();
    // Nobody sets the routes again: finishing what waits brings them in step too.
    await edge.finishHeld();
    assert.deepEqual(ingress(), { ...was, 'notes.example.com': 'http://tub-notes:3000' });
  });

  it('never opens a closed address it could not tell Caddy about, also right after a start', async (t) => {
    const { dk, caddy, make, edge, ingress, through } = await onlyRules(t);
    const org = { tub: 'wiki', hostname: 'wiki.example.org', port: 80 };
    await edge.setRoutes([closed(notes), closed(org)]);
    const next = make({ image: 'cloudflared:old', caddyImage: 'caddy:old', front: () => false });
    await next.init();
    dk.unclear.add(caddy);
    // Caddy lacks something from the first call on, so no call says which tunnels it is in front of.
    const other = { ...org, rules: { maintenance: { tub: 'wiki', message: 'Back later' } } };
    await rejectsWith(next.setRoutes([closed(notes), other]), 502);
    await rejectsWith(next.setRoutes([notes, other]), 502);
    assert.equal(ingress()['notes.example.com'], through, 'the owner is told it is still closed');
  });

  it('counts what it could not look at as in use, until a clear look', async (t) => {
    const { dk, connector, make } = await upgrade(t);
    const old = make({ image: 'cloudflared:old', caddyImage: 'caddy:old', front: () => false });
    await old.init();
    await old.enable('example.org', TOKEN);
    const second = [...dk.containers.keys()].find((c) => /-tunnel-[a-f0-9]{4}$/.test(c))!;
    const elsewhere = { tub: 'blog', hostname: 'blog.example.org', port: 80 };
    const next = async (...unclear: string[]) => {
      const h = new Holds('/nonexistent');
      const edge = make({ image: 'cloudflared:new', caddyImage: 'caddy:new', front: () => false, holds: h });
      for (const n of unclear) dk.unclear.add(n);
      await edge.init();
      await edge.setRoutes([elsewhere]);
      return { h, edge };
    };
    (t as unknown as TestContext).mock.method(console, 'error', () => undefined);
    // Its own connector, or the network they are all on.
    for (const n of [second, `tubd-${old.instanceId}-edge`]) {
      const { h, edge } = await next(n);
      assert.deepEqual((await edge.heldTraffic()).tubs, ['blog'], n);
      dk.unclear.clear();
      assert.deepEqual((await edge.heldTraffic()).tubs, ['blog'], 'a clear look finds the older image');
      assert.deepEqual(h.list().map((x) => x.container).sort(), [connector, second].sort());
    }
    const { h, edge } = await next(second);
    assert.deepEqual((await edge.heldTraffic()).unclear, ['cloudflared:new']);
    dk.unclear.clear();
    dk.containers.set(second, 'cloudflared:new');
    assert.deepEqual(await edge.heldTraffic(), { tubs: [], elsewhere: false, direct: false }, 'up to date after all');
    assert.deepEqual(h.list().map((x) => x.container), [connector]);
  });

  it('counts a direct Caddy it could not look at', async (t) => {
    const { dk, caddy, make } = await upgrade(t);
    const old = make({ image: 'cloudflared:old', caddyImage: 'caddy:old', front: () => false });
    await old.init();
    await old.addProxy({ domain: 'example.net', kind: 'direct' });
    const wiki = { tub: 'wiki', hostname: 'wiki.example.net', port: 80 };
    await old.setRoutes([wiki]);
    (t as unknown as TestContext).mock.method(console, 'error', () => undefined);
    const edge = make({ image: 'cloudflared:new', caddyImage: 'caddy:new', front: () => false, holds: new Holds('/nonexistent') });
    dk.unclear.add(caddy);
    await edge.init();
    await edge.setRoutes([wiki]);
    const { tubs, direct } = await edge.heldTraffic();
    assert.deepEqual({ tubs, direct }, { tubs: ['wiki'], direct: true });
  });

  it('removes a Caddy that failed to start, but not one it did not make', async (t) => {
    const { dk, holds, caddy, edge } = await upgrade(t);
    const real = dk.docker;
    // Made by something else between tubd's look and its own start.
    Object.assign(edge as unknown as { docker: typeof real }, { docker: async (...a: Parameters<typeof real>) => {
      if (a[0][0] === 'inspect' && a[0].at(-1) === caddy) throw new Error('No such container');
      return real(...a);
    } });
    await edge.init();
    await edge.setRoutes([notes]);
    assert.equal(dk.containers.get(caddy), 'caddy:old');
    Object.assign(edge as unknown as { docker: typeof real }, { docker: real });
    await holds.approve('addresses', [], ['caddy:new']);
    dk.failRun.add('caddy:new');
    dk.calls.length = 0;
    await assert.rejects(edge.finishHeld());
    assert.deepEqual(dk.calls.filter((c) => ['run', 'rm'].includes(c.args[0]!) && c.args.includes(caddy)).map((c) => c.args[0]).slice(0, 3), ['rm', 'run', 'rm']);
  });

  it('has nothing waiting for a domain that was disconnected', async (t) => {
    const { holds, edge } = await upgrade(t);
    await edge.init();
    await edge.setRoutes([notes]);
    assert.equal(holds.list().length, 2);
    await edge.disable();
    assert.deepEqual(holds.list(), []);
  });

  it('replaces them at once without holds', async (t) => {
    const { dk, connector, caddy, without } = await upgrade(t);
    const edge = without();
    await edge.init();
    await edge.setRoutes([notes]);
    assert.equal(dk.containers.get(connector), 'cloudflared:new');
    assert.equal(dk.containers.get(caddy), 'caddy:new');
  });
});


it('keeps a shared proxy slot while paused and releases it on removal', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shared-domain-'));
  try {
    const edge = new Edge(dir, { docker: fakeDocker().docker });
    await edge.init();
    const labels: string[] = [];
    const peer = 'guest-abcdefghijklmnopqrst';
    edge.friendProvider = {
      read: async () => ({ domain: 'example.org', labels: [...labels], peer, max: 1, name: 'Studio' }),
      change: async (id, domain, label, remove) => {
        assert.equal(id, peer);
        assert.equal(domain, 'example.org');
        if (remove) labels.splice(labels.indexOf(label), 1);
        else labels.push(label);
      },
      update: async () => {},
    };
    assert.equal((await edge.status()).domain, 'example.org');
    const hostname = edge.hostname('music', 'example.org');
    await edge.checkFree('notes', hostname);
    const routes = [{ tub: 'notes', hostname, port: 80 }];
    await edge.setRoutes(routes);
    await edge.addRecord('notes', hostname);
    assert.equal(edge.friendTargets()[0]?.host, 'tub-notes');
    await rejectsWith(edge.checkFree('notes', 'full.example.org'), 409);
    // Another tub takes the address over: the same slot, and the friend's side is told whose it is.
    await edge.setRoutes([{ tub: 'radio', hostname, port: 80 }]);
    await edge.handRecord('notes', 'radio', hostname);
    assert.deepEqual([edge.friendTargets()[0]?.host, labels], ['tub-radio', ['music']]);
    await rejectsWith(edge.handRecord('notes', 'blog', hostname), 409);
    await edge.setRoutes(routes);
    await edge.handRecord('radio', 'notes', hostname);
    await edge.setRoutes([]);
    assert.equal(edge.friendTargets().length, 0);
    assert.deepEqual(labels, ['music']);
    await edge.setRoutes(routes);
    // Without sharing (src/modules/sharing/) the friend's domain is offered to no one, also by a look that was under way.
    const lent = edge.friendProvider;
    let go!: () => void;
    edge.friendProvider = { ...lent, read: async () => { await new Promise<void>((ok) => { go = ok; }); return lent.read(); } };
    const late = edge.status();
    edge.friendProvider = undefined;
    await edge.refreshFriend();
    go();
    assert.equal((await late).sharedProxy, undefined);
    assert.equal((await edge.status()).sharedProxy, undefined);
    assert.equal(edge.friendTargets().length, 1, 'the tub keeps its address for when sharing is back');
    edge.friendProvider = lent;
    assert.equal((await edge.status()).sharedProxy?.domain, 'example.org');
    await edge.removeRecord('notes', hostname);
    assert.deepEqual(labels, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
