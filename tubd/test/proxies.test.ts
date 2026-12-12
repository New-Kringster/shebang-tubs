// Public addresses through reverse proxies: the settings, each proxy's
// configuration, applying it to Nginx Proxy Manager and Caddy (in-memory
// stand-ins for their APIs) and Traefik (a file), and the Edge serving a
// domain through them beside its tunnels.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Edge } from '../src/edge.ts';
import { TubError } from '../src/errors.ts';
import { applyCaddy, applyNpm, applyTraefik, caddyfile, checkProxy, directCaddyConfig, edgeCaddyConfig, npmMarker, snippet, type ProxyConfig, type ProxyRoute } from '../src/proxies.ts';

const rejectsWith = (p: Promise<unknown>, status: number, match?: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TubError && e.status === status && (!match || match.test(e.message)));
const throwsWith = (f: () => unknown, status: number, match?: RegExp) =>
  assert.throws(f, (e: unknown) => e instanceof TubError && e.status === status && (!match || match.test(e.message)));

const notes: ProxyRoute = { tub: 'notes', hostname: 'notes.example.com', upstream: 'http://tub-notes:3000', paths: [{ path: '/_shebang/', upstream: 'http://tubd-dashboard:7070' }] };
const blog: ProxyRoute = { tub: 'blog', hostname: 'blog.example.com', upstream: 'http://tub-blog:80', paths: [] };

/** A JSON API on a Map, answering like fetch. */
function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('proxy settings', () => {
  it('fill in defaults and refuse what cannot work', () => {
    assert.deepEqual(checkProxy({ domain: 'Example.com.', kind: 'direct', email: 'me@example.com' }), { domain: 'example.com', kind: 'direct', reach: 'network', email: 'me@example.com' });
    assert.deepEqual(checkProxy({ domain: 'example.com', kind: 'traefik' }), { domain: 'example.com', kind: 'traefik', reach: 'host', entryPoint: 'websecure' });
    assert.equal(checkProxy({ domain: 'example.com', kind: 'caddy', url: 'http://caddy:2019/', container: 'caddy' }).reach, 'network', 'a container means network reach');
    throwsWith(() => checkProxy({ domain: 'nope', kind: 'direct' }), 400, /domain/);
    throwsWith(() => checkProxy({ domain: 'example.com', kind: 'haproxy' }), 400, /kind/);
    throwsWith(() => checkProxy({ domain: 'example.com', kind: 'npm', url: 'http://npm:81' }), 400, /user and password/);
    throwsWith(() => checkProxy({ domain: 'example.com', kind: 'npm', url: 'http://npm:81', user: 'a@b.c', password: 'x' }), 400, /email/);
    throwsWith(() => checkProxy({ domain: 'example.com', kind: 'caddy' }), 400, /admin API/);
    throwsWith(() => checkProxy({ domain: 'example.com', kind: 'caddy', url: 'http://u:p@caddy:2019' }), 400, /username/);
    throwsWith(() => checkProxy({ domain: 'example.com', kind: 'traefik', reach: 'network' }), 400, /container/);
    // Manual: nothing to sign in to.
    assert.equal(checkProxy({ domain: 'example.com', kind: 'npm', manual: true }).manual, true);
  });
});

describe('proxy configuration', () => {
  it('direct Caddy: HTTPS for each address, its paths first', () => {
    const c = directCaddyConfig([notes], 'me@example.com') as { apps: { http: { servers: { tubs: { listen: string[]; routes: { match: unknown; handle: { routes: unknown[] }[] }[] } } }; tls: unknown } };
    const srv = c.apps.http.servers.tubs;
    assert.deepEqual(srv.listen, [':443'], 'plain HTTP is left to Caddy, which redirects it');
    assert.deepEqual(srv.routes[0]!.match, [{ host: ['notes.example.com'] }]);
    // Who the visitor is goes in CF-Connecting-IP, whatever the request claimed: tubd trusts its own Caddy's.
    const who = { headers: { request: { set: { 'Cf-Connecting-Ip': ['{http.request.remote.host}'] } } } };
    assert.deepEqual(srv.routes[0]!.handle[0]!.routes, [
      { match: [{ path: ['/_shebang/*'] }], handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: 'tubd-dashboard:7070' }], ...who }] },
      { handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: 'tub-notes:3000' }], ...who }] },
    ]);
    assert.deepEqual(c.apps.tls, { automation: { policies: [{ issuers: [{ module: 'acme', email: 'me@example.com' }] }] } });
    assert.equal((c as unknown as { logging: { logs: Record<string, unknown> } }).logging.logs.access, undefined, 'no access log without traffic analytics');
  });

  it('Caddy in front of the tunnels: plain HTTP on the edge network, the visitor from the connector, every request logged', () => {
    const c = edgeCaddyConfig({ front: [notes], direct: [blog], log: true }) as {
      logging: { logs: { default: { exclude: string[] }; access: { writer: { filename: string; roll_gzip: boolean }; include: string[] } } };
      apps: { http: { servers: Record<string, { listen: string[]; automatic_https?: { disable: boolean }; trusted_proxies?: { ranges: string[] }; client_ip_headers?: string[]; logs?: { default_logger_name: string }; routes: { match?: unknown; handle: { handler: string; routes?: { handle: { headers?: unknown }[] }[]; status_code?: number }[] }[] }> }; tls?: unknown };
    };
    const front = c.apps.http.servers.front!;
    assert.deepEqual(front.listen, [':8080']);
    assert.deepEqual(front.automatic_https, { disable: true }, 'no certificates or redirects: the connectors did TLS');
    assert.ok(front.trusted_proxies!.ranges.includes('172.16.0.0/12'), "Docker's networks");
    assert.deepEqual(front.client_ip_headers, ['Cf-Connecting-Ip', 'X-Forwarded-For'], 'tunnels say CF-Connecting-IP; tubs.dev X-Forwarded-For');
    assert.deepEqual(front.logs, { default_logger_name: 'front' });
    assert.deepEqual(front.routes[0]!.match, [{ host: ['notes.example.com'] }]);
    assert.deepEqual(front.routes[0]!.handle[0]!.routes![1]!.handle[0]!.headers, { request: { set: { 'Cf-Connecting-Ip': ['{http.vars.client_ip}'] } } });
    assert.deepEqual(front.routes.at(-1)!.handle[0], { handler: 'static_response', status_code: 404, body: 'no tub at this address' }, 'an address no tub has');
    assert.deepEqual(c.apps.http.servers.tubs!.logs, { default_logger_name: 'direct' });
    assert.deepEqual(c.logging.logs.access.include, ['http.log.access.front', 'http.log.access.direct']);
    assert.deepEqual(c.logging.logs.default.exclude, c.logging.logs.access.include, 'requests only in access.log');
    assert.equal(c.logging.logs.access.writer.filename, '/var/log/tubd-caddy/access.log');
    assert.equal(c.logging.logs.access.writer.roll_gzip, false, 'a rolled file keeps its inode, so tubd can finish it');
    assert.ok(c.apps.tls, 'direct addresses get certificates');
    assert.equal((edgeCaddyConfig({ front: [notes] }) as { apps: { tls?: unknown } }).apps.tls, undefined, 'no TLS app without direct addresses');
  });

  it('a Caddyfile to paste', () => {
    assert.equal(caddyfile([notes, blog]), 'blog.example.com {\n\treverse_proxy tub-blog:80\n}\n\nnotes.example.com {\n\thandle /_shebang/* {\n\t\treverse_proxy tubd-dashboard:7070\n\t}\n\thandle {\n\t\treverse_proxy tub-notes:3000\n\t}\n}');
  });

  it('Traefik: a router and service per address, paths ahead', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-traefik-'));
    try {
      const file = path.join(dir, 'sub', 'tubd.yaml');
      const c = checkProxy({ domain: 'example.com', kind: 'traefik', certResolver: 'le' });
      await applyTraefik(file, c, [notes], 'tubd-abc123-example-com');
      const text = await readFile(file, 'utf8');
      assert.match(text, /^# Written by shebang tubs/);
      const cfg = JSON.parse(text.slice(text.indexOf('\n') + 1)) as { http: { routers: Record<string, { rule: string; tls: unknown; priority?: number; entryPoints: string[] }>; services: Record<string, { loadBalancer: { servers: { url: string }[] } }> } };
      const r = cfg.http.routers['tubd-abc123-example-com-notes-example-com']!;
      assert.equal(r.rule, 'Host(`notes.example.com`)');
      assert.deepEqual(r.entryPoints, ['websecure']);
      assert.deepEqual(r.tls, { certResolver: 'le' });
      assert.equal(cfg.http.routers['tubd-abc123-example-com-notes-example-com-p0']!.rule, 'Host(`notes.example.com`) && PathPrefix(`/_shebang/`)');
      assert.equal(cfg.http.services['tubd-abc123-example-com-notes-example-com']!.loadBalancer.servers[0]!.url, 'http://tub-notes:3000');
      // No address left: no file.
      await applyTraefik(file, c, [], 'tubd-abc123-example-com');
      await assert.rejects(stat(file));
      assert.equal(snippet(c, [notes], 't').format, 'Traefik dynamic configuration (YAML)');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('the owner\'s Caddy', () => {
  /** Caddy's admin API, for /config/apps/http/servers. */
  function fakeCaddy(servers: Record<string, { listen: string[]; routes?: { '@id'?: string; match?: unknown }[] }>) {
    const calls: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${u.pathname}`);
      if (u.pathname === '/config/apps/http/servers' && method === 'GET') return json(200, servers);
      const m = /^\/config\/apps\/http\/servers\/([^/]+)\/routes$/.exec(u.pathname);
      if (m && (method === 'PATCH' || method === 'PUT')) {
        servers[decodeURIComponent(m[1]!)]!.routes = JSON.parse(String(init!.body));
        return json(200);
      }
      return json(404, { error: 'unknown path' });
    }) as typeof fetch;
    return { f, calls, servers };
  }

  it('puts tubd\'s routes first in the :443 server and keeps the owner\'s, replacing its own', async () => {
    const theirs = { '@id': 'mine', match: [{ host: ['home.example.com'] }] };
    const caddy = fakeCaddy({ admin: { listen: [':8080'] }, srv0: { listen: [':443'], routes: [{ '@id': 'tubd-abc-example-com-old-example-com' }, theirs] } });
    const c = checkProxy({ domain: 'example.com', kind: 'caddy', url: 'http://caddy:2019' });
    await applyCaddy(c, [notes, blog], 'tubd-abc-example-com', caddy.f);
    const routes = caddy.servers.srv0!.routes!;
    assert.deepEqual(routes.map((r) => r['@id']), ['tubd-abc-example-com-blog-example-com', 'tubd-abc-example-com-notes-example-com', 'mine']);
    assert.deepEqual(caddy.calls, ['GET /config/apps/http/servers', 'PATCH /config/apps/http/servers/srv0/routes']);
    await applyCaddy(c, [], 'tubd-abc-example-com', caddy.f);
    assert.deepEqual(caddy.servers.srv0!.routes, [theirs], 'only the owner\'s left');
    await rejectsWith(applyCaddy({ ...c, server: 'nope' }, [notes], 't', caddy.f), 409, /no server named nope/);
    await rejectsWith(applyCaddy(c, [notes], 't', (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch), 502, /admin 0\.0\.0\.0:2019/);
  });
});

describe('the owner\'s Nginx Proxy Manager', () => {
  function fakeNpm() {
    let next = 10;
    const hosts = new Map<number, Record<string, unknown> & { id: number }>();
    hosts.set(1, { id: 1, domain_names: ['home.example.com'], forward_host: '192.168.1.5', forward_port: 80, advanced_config: '' });
    const calls: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${u.pathname}`);
      if (u.pathname === '/api/tokens') {
        const b = JSON.parse(String(init!.body)) as { identity: string; secret: string };
        return b.secret === 'right' ? json(200, { token: 'tok' }) : json(401, { error: { message: 'Invalid password' } });
      }
      if ((init?.headers as Record<string, string>).authorization !== 'Bearer tok') return json(401);
      if (u.pathname === '/api/nginx/proxy-hosts' && method === 'GET') return json(200, [...hosts.values()]);
      if (u.pathname === '/api/nginx/proxy-hosts' && method === 'POST') {
        const h = { ...JSON.parse(String(init!.body)), id: next++ };
        if (h.certificate_id === 'new') h.certificate_id = 99;
        hosts.set(h.id, h);
        return json(201, h);
      }
      const m = /^\/api\/nginx\/proxy-hosts\/(\d+)$/.exec(u.pathname);
      if (m && method === 'PUT') return (hosts.set(Number(m[1]), { ...JSON.parse(String(init!.body)), id: Number(m[1]) }), json(200, hosts.get(Number(m[1]))));
      if (m && method === 'DELETE') return (hosts.delete(Number(m[1])), json(200, true));
      return json(404);
    }) as typeof fetch;
    return { f, calls, hosts };
  }
  const c = checkProxy({ domain: 'example.com', kind: 'npm', url: 'http://npm:81', user: 'admin@example.com', password: 'right', email: 'me@example.com' });
  const tag = 'tubd-abc-example-com';

  it('adds a proxy host per address with a new certificate, then updates and removes only its own', async () => {
    const npm = fakeNpm();
    await applyNpm(c, [notes], tag, npm.f);
    const made = [...npm.hosts.values()].find((h) => (h.domain_names as string[])[0] === 'notes.example.com')!;
    assert.equal(made.forward_host, 'tub-notes');
    assert.equal(made.forward_port, 3000);
    assert.equal(made.certificate_id, 99, 'asked for a new certificate');
    assert.equal(made.ssl_forced, true);
    assert.equal(made.allow_websocket_upgrade, true);
    assert.equal(made.advanced_config, npmMarker(tag));
    assert.deepEqual(made.locations, [{ path: '/_shebang/', forward_scheme: 'http', forward_host: 'tubd-dashboard', forward_port: 7070, advanced_config: '' }]);
    assert.deepEqual((made.meta as Record<string, unknown>).letsencrypt_email, 'me@example.com');

    // Unchanged: no write.
    npm.calls.length = 0;
    await applyNpm(c, [notes], tag, npm.f);
    assert.deepEqual(npm.calls, ['POST /api/tokens', 'GET /api/nginx/proxy-hosts']);

    // Moved: updated in place, keeping its certificate.
    await applyNpm(c, [{ ...notes, upstream: 'http://tub-notes:4000' }], tag, npm.f);
    assert.equal(npm.hosts.get(made.id)!.forward_port, 4000);
    assert.equal(npm.hosts.get(made.id)!.certificate_id, 99);

    // Gone: deleted; the owner's own host stays.
    await applyNpm(c, [], tag, npm.f);
    assert.deepEqual([...npm.hosts.keys()], [1]);
  });

  it('refuses a hostname the owner already proxies, and a wrong password', async () => {
    const npm = fakeNpm();
    await rejectsWith(applyNpm(c, [{ ...blog, hostname: 'home.example.com' }], tag, npm.f), 502, /did not make \(#1\)/);
    assert.equal(npm.hosts.get(1)!.forward_host, '192.168.1.5', 'untouched');
    await rejectsWith(applyNpm({ ...c, password: 'wrong' }, [notes], tag, npm.f), 502, /check user and password/);
  });
});

describe('the Edge with proxy domains', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-edge-proxy-'));
    for (const d of ['direct', 'busy', 'npm', 'traefik']) await mkdir(path.join(dir, d));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Docker, recorded: containers by name with their image and whether they run. */
  function docker() {
    const calls: string[][] = [];
    const containers = new Map<string, { image: string; networks: Set<string>; ports?: string }>();
    containers.set('npm', { image: 'jc21/nginx-proxy-manager', networks: new Set(['bridge']) });
    const networks = new Set<string>();
    let busy80 = false;
    const run = async (args: string[]) => {
      calls.push(args);
      const [cmd] = args;
      if (cmd === 'network' && args[1] === 'inspect') {
        if (!networks.has(args[2]!)) throw new Error('no such network');
        return '[]';
      }
      if (cmd === 'network' && args[1] === 'create') return (networks.add(args.at(-1)!), 'id');
      if (cmd === 'network' && args[1] === 'connect') return (containers.get(args.at(-1)!)!.networks.add(args.at(-2)!), '');
      if (cmd === 'network' && args[1] === 'disconnect') return (containers.get(args.at(-1)!)?.networks.delete(args.at(-2)!), '');
      if (cmd === 'inspect') {
        const c = containers.get(args.at(-1)!);
        if (!c) throw new Error('no such container');
        if (args[2]!.includes('Networks')) return JSON.stringify(Object.fromEntries([...c.networks].map((n) => [n, {}])));
        if (args[2]!.includes('Running')) return `true ${c.image}${args[2]!.includes('tubd.caddy.ports') ? ` ${c.ports ?? ''}` : ''}`;
        return 'running';
      }
      if (cmd === 'run') {
        if (busy80) throw new Error('Bind for 0.0.0.0:80 failed: port is already allocated');
        const image = args[args.indexOf('caddy', args.indexOf('--name') + 2) - 1]!;
        const ports = args.find((a) => a.startsWith('tubd.caddy.ports='))?.split('=')[1];
        return (containers.set(args[args.indexOf('--name') + 1]!, { image, networks: new Set(), ports }), 'cid');
      }
      if (cmd === 'rm') return (containers.delete(args.at(-1)!), '');
      return '';
    };
    return { calls, containers, run, set80: (v: boolean) => (busy80 = v) };
  }

  it('serves a domain through tubd\'s own Caddy: no Cloudflare, no DNS records, reload on each change', async () => {
    const dk = docker();
    const edge = new Edge(path.join(dir, 'direct'), { docker: dk.run, caddyImage: 'caddy:test', hostAddress: '192.168.1.10' });
    await edge.init();
    assert.equal(edge.enabled, false);
    await edge.addProxy({ domain: 'example.com', kind: 'direct', email: 'me@example.com' });
    assert.equal(edge.enabled, true);
    assert.equal(edge.tunnelled, false);
    assert.deepEqual(edge.domains, ['example.com']);
    const caddy = `tubd-${edge.instanceId}-caddy`;
    const run = dk.calls.find((c) => c[0] === 'run')!;
    assert.ok(run.includes('80:80') && run.includes('443:443') && run.includes(edge.network), 'on the edge network, ports 80 and 443');
    assert.equal(edge.hostname('notes'), 'notes.example.com', 'the main domain');
    await edge.checkFree('notes', 'notes.example.com');
    await edge.addRecord('notes', 'notes.example.com');
    assert.equal(edge.domainOf('notes.example.com'), 'example.com');

    dk.calls.length = 0;
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000, hostPort: 20001 }]);
    assert.deepEqual(dk.calls.at(-1), ['exec', caddy, 'caddy', 'reload', '--config', '/etc/tubd-caddy/caddy.json']);
    const conf = JSON.parse(await readFile(path.join(dir, 'direct', 'caddy', 'etc', 'caddy.json'), 'utf8')) as { apps: { http: { servers: { tubs: { routes: { handle: { routes: { handle: { upstreams: { dial: string }[] }[] }[] }[] }[] } } } } };
    assert.equal(conf.apps.http.servers.tubs.routes[0]!.handle[0]!.routes[0]!.handle[0]!.upstreams[0]!.dial, 'tub-notes:3000', 'over the edge network');
    // The same routes again: Caddy is left alone.
    dk.calls.length = 0;
    await edge.setRoutes([{ tub: 'notes', hostname: 'notes.example.com', port: 3000, hostPort: 20001 }]);
    assert.equal(dk.calls.length, 0);

    // Saved, and back after a restart.
    const again = new Edge(path.join(dir, 'direct'), { docker: dk.run, caddyImage: 'caddy:test' });
    await again.init();
    assert.deepEqual(again.domains, ['example.com']);
    assert.equal((await again.status()).proxies?.[0]?.connector, 'running');

    await again.disable('example.com');
    assert.equal(again.enabled, false);
    assert.equal(dk.containers.has(caddy), false, 'Caddy goes with the last direct domain');
  });

  it('says so when ports 80 and 443 are taken', async () => {
    const dk = docker();
    dk.set80(true);
    const edge = new Edge(path.join(dir, 'busy'), { docker: dk.run, caddyImage: 'caddy:test' });
    await edge.init();
    await rejectsWith(edge.addProxy({ domain: 'example.com', kind: 'direct' }), 409, /already taken/);
    assert.deepEqual(await edge.proxySummaries(), [], 'a Caddy that could not start leaves the domain unconnected');
    const reread = new Edge(path.join(dir, 'busy'), { docker: dk.run, caddyImage: 'caddy:test' });
    await reread.init();
    assert.deepEqual(await reread.proxySummaries(), [], 'and not saved');
    dk.set80(false);
    await edge.addProxy({ domain: 'example.com', kind: 'direct' });
    assert.equal((await edge.proxySummaries())[0]?.connector, 'running', 'once the ports are free, trying again works');
  });

  it('gives the owner\'s Nginx Proxy Manager routes through the host\'s ports, or over the network once joined', async () => {
    const dk = docker();
    const seen: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      seen.push({ method: init?.method ?? 'GET', path: u.pathname, ...(body ? { body } : {}) });
      if (u.pathname === '/api/tokens') return json(200, { token: 'tok' });
      if (u.pathname === '/api/nginx/proxy-hosts' && (init?.method ?? 'GET') === 'GET') return json(200, []);
      return json(201, { id: 5 });
    }) as typeof fetch;
    const edge = new Edge(path.join(dir, 'npm'), { docker: dk.run, fetch: f, hostAddress: '192.168.1.10', dashboardHostPort: 7070 });
    await edge.init();
    await edge.addProxy({ domain: 'home.example', kind: 'npm', url: 'http://192.168.1.10:81', user: 'admin@example.com', password: 'secret', email: 'me@example.com' });
    const route = { tub: 'notes', hostname: 'notes.home.example', port: 3000, hostPort: 20001, paths: [{ path: '/_shebang/', service: 'http://tubd-dashboard:7070' }] };
    await edge.setRoutes([route]);
    const made = seen.find((s) => s.method === 'POST' && s.path === '/api/nginx/proxy-hosts')!.body!;
    assert.equal(made.forward_host, '192.168.1.10');
    assert.equal(made.forward_port, 20001, 'the port the tub publishes');
    assert.deepEqual((made.locations as { forward_port: number }[]).map((l) => l.forward_port), [7070], 'analytics to tubd\'s own port');
    const st = await edge.status();
    assert.equal(st.proxies?.[0]?.password, true, 'the password is never shown');
    assert.equal(JSON.stringify(st).includes('secret'), false);
    assert.ok(st.proxies?.[0]?.appliedAt);

    // Network reach: the container joins the edge network and the tub's alias is used.
    seen.length = 0;
    await edge.addProxy({ domain: 'home.example', kind: 'npm', url: 'http://npm:81', user: 'admin@example.com', email: 'me@example.com', reach: 'network', container: 'npm' }, true);
    assert.ok(dk.containers.get('npm')!.networks.has(edge.network), 'joined');
    await edge.setRoutes([route]);
    assert.equal(seen.find((s) => s.path === '/api/tokens')!.body!.secret, 'secret', 'the password stayed');
    await assert.rejects(edge.addProxy({ domain: 'home.example', kind: 'direct' }), /already connected/);
    await rejectsWith(edge.addProxy({ domain: 'other.example', kind: 'traefik', reach: 'network', container: 'missing' }), 400, /no container named missing/);

    // A broken proxy is reported, and does not stop the routes from being given again once it works.
    const broken = new Edge(path.join(dir, 'npm'), { docker: dk.run, fetch: (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch });
    await broken.init();
    await rejectsWith(broken.setRoutes([route]), 502, /did not answer/);
    assert.match((await broken.status()).proxies?.[0]?.error ?? '', /did not answer/);
  });

  it('writes Traefik\'s file, and a manual proxy is left alone', async () => {
    const dk = docker();
    const edge = new Edge(path.join(dir, 'traefik'), { docker: dk.run, hostAddress: '10.0.0.2' });
    await edge.init();
    await edge.addProxy({ domain: 't.example', kind: 'traefik', certResolver: 'le' });
    await edge.addProxy({ domain: 'm.example', kind: 'caddy', manual: true });
    await edge.setRoutes([
      { tub: 'notes', hostname: 'notes.t.example', port: 3000, hostPort: 20001 },
      { tub: 'blog', hostname: 'blog.m.example', port: 80, hostPort: 20002 },
    ]);
    const text = await readFile(edge.traefikFile({ domain: 't.example' }), 'utf8');
    assert.match(text, /"url": "http:\/\/10\.0\.0\.2:20001"/);
    assert.doesNotMatch(text, /blog/, 'only its own domain');
    assert.equal(edge.proxySnippet('m.example', [{ tub: 'blog', hostname: 'blog.m.example', port: 80, hostPort: 20002 }]).text, 'blog.m.example {\n\treverse_proxy 10.0.0.2:20002\n}');
    await edge.disable('t.example');
    await assert.rejects(stat(edge.traefikFile({ domain: 't.example' })), 'the file goes with the domain');
  });
});
