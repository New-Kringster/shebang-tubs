// Public addresses without Cloudflare: a domain whose traffic comes in through
// a reverse proxy instead of a tunnel. Four kinds:
//
//   direct   tubd runs Caddy itself on the machine's ports 80 and 443, with
//            Let's Encrypt certificates. The owner points the domain's DNS
//            at the machine.
//   npm      the owner's Nginx Proxy Manager: tubd adds a proxy host per
//            address through its API, and asks it for the certificate.
//   caddy    the owner's Caddy: tubd puts its routes first in one of its
//            servers through the admin API.
//   traefik  the owner's Traefik: tubd writes a dynamic configuration file
//            that Traefik's file provider watches.
//
// Each reaches the tubs one of two ways: over the edge network (the proxy is
// a container on this machine; tubd joins it to the network, and it uses the
// tubs' aliases there, as the tunnels do) or through the host's ports (the
// proxy is anywhere that reaches this machine; it uses the port each public
// service publishes).
//
// tubd only touches what it made: proxy hosts whose advanced config carries
// its marker, Caddy routes whose @id starts with its prefix, its own file.
// With `manual` set it touches nothing and shows the configuration to paste.
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

export const PROXY_KINDS = ['direct', 'npm', 'caddy', 'traefik'] as const;
export type ProxyKind = (typeof PROXY_KINDS)[number];
export const PROXY_NAMES: Record<ProxyKind, string> = { direct: 'Direct (Caddy on this machine)', npm: 'Nginx Proxy Manager', caddy: 'Caddy', traefik: 'Traefik' };
/** Caddy for direct addresses. */
export const CADDY_IMAGE = 'caddy:2.10-alpine';

export interface ProxyConfig {
  /** The domain it serves: addresses are <label>.<domain>. */
  domain: string;
  kind: ProxyKind;
  /** How the proxy reaches tubs: over the edge network, or through the host's ports. Direct is always network. */
  reach: 'network' | 'host';
  /** Host reach: the address the proxy reaches this machine at (default: the instance's host address). */
  host?: string;
  /** Network reach for npm, caddy and traefik: the proxy's container, which tubd joins to the edge network. */
  container?: string;
  /** Let's Encrypt's contact (direct, npm). */
  email?: string;
  /** npm: the API's address (http://npm:81); caddy: the admin API's (http://caddy:2019). */
  url?: string;
  /** npm: the account tubd signs in with. */
  user?: string;
  password?: string;
  /** npm: ask Let's Encrypt for a certificate per address (default true). */
  ssl?: boolean;
  /** caddy: the server to add routes to (default: the one listening on :443). */
  server?: string;
  /** traefik: the entry point (default websecure) and certificate resolver (none: Traefik's default). */
  entryPoint?: string;
  certResolver?: string;
  /** tubd changes nothing in the proxy: the owner pastes the configuration it shows. */
  manual?: boolean;
  /** How the last change went. */
  appliedAt?: string;
  error?: string;
}

/** What a proxy sends where: one address. Upstreams are http://host:port. */
export interface ProxyRoute {
  /** First URL segment on a shared public host, including the leading slash. */
  mount?: string;
  tub: string;
  hostname: string;
  upstream: string;
  paths: { path: string; upstream: string }[];
  /** Active, local fleet sockets only. Never supplied by a dashboard or peer. */
  fleetProof?: string;
  /** What tubd's own Caddy does first (other proxies never get rules: tubd refuses them there). */
  rules?: FrontRules;
}

/** What tubd's Caddy does before a request reaches a tub. */
export interface FrontRules {
  redirect?: string;
  /** The tub is down for maintenance: every request gets a 503 page instead. */
  maintenance?: { tub: string; message?: string };
  /** A password in front of the whole tub (HTTP basic auth); `hash` is bcrypt, as `caddy hash-password` writes it. */
  gate?: { user: string; hash: string };
}

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page a tub in maintenance shows: plain, readable, no outside files. */
export function maintenancePage(tub: string, message?: string): string {
  const say = message?.trim() || 'It is being worked on and will be back shortly.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(tub)}: back soon</title>` +
    '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:17px/1.5 system-ui,sans-serif;background:#f6f5f4;color:#1a1817}@media(prefers-color-scheme:dark){body{background:#1a1817;color:#f5f3f2}}main{max-width:32rem;padding:2rem}h1{font-size:1.6rem;margin:0 0 .5rem}p{margin:0;opacity:.8}</style>' +
    `</head><body><main><h1>${esc(tub)} is down for maintenance</h1><p>${esc(say)}</p></main></body></html>`;
}

/** The handlers a route's rules put before the proxy, or the one that replaces it. */
function ruleHandlers(rules: FrontRules | undefined): { before: object[]; instead?: object } {
  if (rules?.maintenance) {
    return {
      before: [],
      instead: {
        handler: 'static_response', status_code: 503,
        headers: { 'Content-Type': ['text/html; charset=utf-8'], 'Retry-After': ['300'], 'Cache-Control': ['no-store'] },
        body: maintenancePage(rules.maintenance.tub, rules.maintenance.message),
      },
    };
  }
  if (rules?.redirect) {
    return { before: [], instead: {
      handler: 'static_response', status_code: 308,
      headers: { Location: ['https://' + rules.redirect + '{http.request.uri}'] },
    } };
  }
  if (rules?.gate) {
    return { before: [{ handler: 'authentication', providers: { http_basic: { accounts: [{ username: rules.gate.user, password: rules.gate.hash }], realm: 'restricted' } } }] };
  }
  return { before: [] };
}

export type Fetch = typeof fetch;

/** What the dashboard and agents see: never the password. */
export function publicConfig(c: ProxyConfig): Omit<ProxyConfig, 'password'> & { password?: true } {
  const { password, ...rest } = c;
  return { ...rest, ...(password ? { password: true as const } : {}) };
}

const DOMAIN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

/** Checks a proxy's settings as given, filling defaults. Throws a 400 saying what is wrong. */
/** Settings as given: any kind (checked), any field. */
export type ProxyInput = Omit<Partial<ProxyConfig>, 'kind'> & { domain: string; kind: string };

export function checkProxy(input: ProxyInput): ProxyConfig {
  const domain = input.domain.trim().toLowerCase().replace(/\.$/, '');
  if (!DOMAIN.test(domain)) throw new TubError(400, `${input.domain} is not a domain name such as example.com`);
  if (!(PROXY_KINDS as readonly string[]).includes(input.kind)) throw new TubError(400, `kind is one of ${PROXY_KINDS.join(', ')}`);
  const kind = input.kind as ProxyKind;
  const reach = kind === 'direct' ? 'network' : (input.reach ?? (input.container ? 'network' : 'host'));
  if (reach !== 'network' && reach !== 'host') throw new TubError(400, 'reach is network or host');
  const c: ProxyConfig = { domain, kind, reach };
  if (input.manual) c.manual = true;
  if (reach === 'network' && kind !== 'direct') {
    if (!input.container || !NAME.test(input.container)) throw new TubError(400, 'network reach needs container: the name of the proxy\'s container on this machine');
    c.container = input.container;
  }
  if (reach === 'host' && input.host) {
    if (!/^[a-zA-Z0-9.:[\]-]{1,253}$/.test(input.host)) throw new TubError(400, 'host is an address or name, such as 192.168.1.10');
    c.host = input.host;
  }
  if (input.email) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new TubError(400, 'email is an email address');
    c.email = input.email;
  }
  if (kind === 'npm' || kind === 'caddy') {
    if (!input.manual) {
      if (!input.url) throw new TubError(400, kind === 'npm' ? 'url is Nginx Proxy Manager\'s address, such as http://192.168.1.10:81' : 'url is Caddy\'s admin API, such as http://caddy:2019');
      checkUrl(input.url);
    }
    if (input.url) c.url = input.url.replace(/\/+$/, '');
  }
  if (kind === 'npm') {
    if (!input.manual && (!input.user || !input.password)) throw new TubError(400, 'Nginx Proxy Manager needs user and password: an account tubd signs in with');
    if (input.user) c.user = input.user;
    if (input.password) c.password = input.password;
    c.ssl = input.ssl ?? true;
    if (c.ssl && !c.email && !input.manual) throw new TubError(400, 'email is needed for Let\'s Encrypt certificates (or ssl: false)');
  }
  if (kind === 'caddy' && input.server) {
    if (!NAME.test(input.server)) throw new TubError(400, 'server is the name of one of Caddy\'s servers, such as srv0');
    c.server = input.server;
  }
  if (kind === 'traefik') {
    c.entryPoint = input.entryPoint ?? 'websecure';
    if (!NAME.test(c.entryPoint)) throw new TubError(400, 'entryPoint is the name of one of Traefik\'s entry points');
    if (input.certResolver) {
      if (!NAME.test(input.certResolver)) throw new TubError(400, 'certResolver is the name of one of Traefik\'s certificate resolvers');
      c.certResolver = input.certResolver;
    }
  }
  return c;
}

function checkUrl(u: string): void {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    throw new TubError(400, `${u} is not an address such as http://192.168.1.10:81`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TubError(400, 'url starts with http:// or https://');
  if (url.username || url.password) throw new TubError(400, 'url must not hold a username or password');
}

/** A tag that is this instance's and this domain's, safe in ids and comments. */
export function proxyTag(instance: string, domain: string): string {
  return `tubd-${instance}-${domain.replace(/[^a-z0-9]/g, '-')}`;
}

// --- Caddy (direct and the owner's) ------------------------------------------------

/** host:port for Caddy, the port always given (URL drops a default one, and Caddy would dial port 0). */
const dial = (upstream: string): string => {
  if (/^unix\/\/etc\/tubd-caddy\/fleet-[a-f0-9]{24}\.sock$/.test(upstream)) return upstream;
  const u = new URL(upstream);
  return `${u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`;
};

/** Caddy routes for these addresses: one per hostname, its paths first. `tag` makes their @ids. */
export function caddyRoutes(routes: readonly ProxyRoute[], tag?: string, client?: string): object[] {
  // tubd's own Caddy says who the visitor is in CF-Connecting-IP, as a tunnel's connector does, replacing what the request claimed.
  const proxy = (upstream: string) => ({ handler: 'reverse_proxy', upstreams: [{ dial: dial(upstream) }], ...(client ? { headers: { request: { set: { 'Cf-Connecting-Ip': [client] } } } } : {}) });
  return [...routes]
    .sort((a, b) => a.hostname.localeCompare(b.hostname))
    .map((r) => {
      const { before, instead } = ruleHandlers(r.rules);
      return {
        ...(tag ? { '@id': `${tag}-${r.hostname.replace(/[^a-z0-9]/g, '-')}` } : {}),
        match: [{ host: [r.hostname], ...(r.mount ? { path: [r.mount, r.mount + '/*'] } : {}) }],
        handle: instead
          ? [instead]
          : [
              ...before,
              {
                handler: 'subroute',
                routes: [
                  ...(r.fleetProof ? [{ match: [{ path: ['/.well-known/tubs-fleet'] }],
                    handle: [{ handler: 'static_response', status_code: 204, headers: {
                      'Cache-Control': ['no-store'], 'X-Tubs-Fleet': [r.fleetProof],
                    } }], terminal: true }] : []),
                  ...r.paths.map((p) => ({ match: [{ path: [`${p.path}*`] }], handle: [proxy(p.upstream)] })),
                  { handle: [proxy(r.upstream)] },
                ],
              },
            ],
        terminal: true,
      };
    });
}

/** The whole configuration of tubd's own Caddy: HTTPS on 443 (and the redirect from 80) for every direct address. */
export function directCaddyConfig(routes: readonly ProxyRoute[], email?: string): object {
  return edgeCaddyConfig({ direct: routes, email });
}

/** Where tubd's Caddy writes its access log, inside its container (.tubd/caddy/logs on the host). */
export const CADDY_LOG_DIR = '/var/log/tubd-caddy';
/** The port tubd's Caddy listens on, on the edge network only, for the tunnels' and tubs.dev's connectors. */
export const FRONT_PORT = 8080;
/** Where requests come to the front from: the connectors, on Docker's private networks. */
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', 'fc00::/7', '::1/128'];

/**
 * tubd's Caddy in front of every public address (src/traffic.ts):
 *
 *   front   plain HTTP on :8080, on the edge network. The tunnels' and
 *           tubs.dev's connectors send every tub address here instead of to
 *           the tub. It trusts their X-Forwarded-* headers and takes the
 *           visitor's address from CF-Connecting-IP or X-Forwarded-For.
 *   direct  HTTPS on :443 (and Caddy's own redirect from :80) for direct
 *           addresses, with Let's Encrypt certificates.
 *
 * With `log`, both write one JSON line per request to access.log, which tubd
 * reads for traffic analytics. Rolled files stay uncompressed, so tubd can
 * finish one it was halfway through.
 */
export function edgeCaddyConfig(o: { front?: readonly ProxyRoute[]; direct?: readonly ProxyRoute[]; email?: string; log?: boolean }): object {
  const servers: Record<string, object> = {};
  const logs = (name: string) => (o.log ? { logs: { default_logger_name: name } } : {});
  if (o.front) {
    servers.front = {
      listen: [`:${FRONT_PORT}`],
      routes: [...caddyRoutes(o.front, undefined, '{http.vars.client_ip}'), { handle: [{ handler: 'static_response', status_code: 404, body: 'no tub at this address' }] }],
      // Plain HTTP: the connectors already did TLS. No certificates and no redirects for these names.
      automatic_https: { disable: true },
      trusted_proxies: { source: 'static', ranges: PRIVATE },
      client_ip_headers: ['Cf-Connecting-Ip', 'X-Forwarded-For'],
      ...logs('front'),
    };
  }
  // Only :443: Caddy then adds its own :80 server that answers Let's Encrypt's challenges and redirects everything else to HTTPS.
  if (o.direct) servers.tubs = { listen: [':443'], routes: caddyRoutes(o.direct, undefined, '{http.request.remote.host}'), ...logs('direct') };
  const access = ['http.log.access.front', 'http.log.access.direct'];
  return {
    admin: { listen: 'localhost:2019' },
    logging: {
      logs: {
        default: { level: 'WARN', ...(o.log ? { exclude: access } : {}) },
        ...(o.log
          ? {
              access: {
                writer: { output: 'file', filename: `${CADDY_LOG_DIR}/access.log`, roll_size_mb: 20, roll_keep: 3, roll_keep_days: 3, roll_gzip: false },
                encoder: { format: 'json' },
                level: 'INFO',
                include: access,
              },
            }
          : {}),
      },
    },
    apps: {
      http: { servers },
      ...(o.direct ? { tls: { automation: { policies: [{ issuers: [{ module: 'acme', ...(o.email ? { email: o.email } : {}) }] }] } } } : {}),
    },
  };
}

/** The same routes as a Caddyfile, for pasting. */
export function caddyfile(routes: readonly ProxyRoute[]): string {
  return [...routes]
    .sort((a, b) => a.hostname.localeCompare(b.hostname))
    .map((r) => {
      const lines = [`${r.hostname} {`];
      for (const p of r.paths) lines.push(`\thandle ${p.path}* {`, `\t\treverse_proxy ${dial(p.upstream)}`, '\t}');
      lines.push(r.paths.length ? '\thandle {' : '', `${r.paths.length ? '\t\t' : '\t'}reverse_proxy ${dial(r.upstream)}`, r.paths.length ? '\t}' : '', '}');
      return lines.filter((l) => l !== '').join('\n');
    })
    .join('\n\n');
}

interface CaddyServer {
  listen?: string[];
  routes?: { '@id'?: string }[];
}

/** Puts tubd's routes first in one of the owner's Caddy servers, replacing the ones it put there before. */
export async function applyCaddy(c: ProxyConfig, routes: readonly ProxyRoute[], tag: string, f: Fetch = fetch): Promise<void> {
  const base = c.url!;
  const servers = await caddyCall<Record<string, CaddyServer> | null>(f, 'GET', `${base}/config/apps/http/servers`);
  const name = c.server ?? Object.entries(servers ?? {}).find(([, s]) => (s.listen ?? []).some((l) => /:443$/.test(l)))?.[0] ?? Object.keys(servers ?? {})[0];
  if (!name || !servers?.[name]) throw new TubError(409, c.server ? `Caddy has no server named ${c.server}` : 'Caddy has no HTTP server to add routes to: give it a site first, or name server');
  const others = (servers[name].routes ?? []).filter((r) => !r['@id']?.startsWith(`${tag}-`));
  // PATCH replaces the list: tubd's routes first (they only match their own hostnames), then the owner's, as they were.
  await caddyCall(f, servers[name].routes ? 'PATCH' : 'PUT', `${base}/config/apps/http/servers/${encodeURIComponent(name)}/routes`, [...caddyRoutes(routes, tag), ...others]);
}

async function caddyCall<T>(f: Fetch, method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await f(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    throw new TubError(502, `Caddy's admin API at ${new URL(url).origin} did not answer (${(err as Error).message}); it listens on localhost only unless its config says admin 0.0.0.0:2019`);
  }
  const text = await res.text();
  if (!res.ok) throw new TubError(502, `Caddy refused: ${caddyError(text) ?? res.status}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

function caddyError(text: string): string | undefined {
  try {
    return (JSON.parse(text) as { error?: string }).error;
  } catch {
    return text.trim() || undefined;
  }
}

// --- Traefik ---------------------------------------------------------------------

/** Traefik's dynamic configuration for these addresses (JSON, which its YAML reader takes as it is). */
export function traefikConfig(c: Pick<ProxyConfig, 'entryPoint' | 'certResolver'>, routes: readonly ProxyRoute[], tag: string): object {
  const routers: Record<string, object> = {};
  const services: Record<string, object> = {};
  const tls = c.certResolver ? { certResolver: c.certResolver } : {};
  for (const r of [...routes].sort((a, b) => a.hostname.localeCompare(b.hostname))) {
    const id = `${tag}-${r.hostname.replace(/[^a-z0-9]/g, '-')}`;
    routers[id] = { rule: `Host(\`${r.hostname}\`)`, entryPoints: [c.entryPoint ?? 'websecure'], service: id, tls };
    services[id] = { loadBalancer: { servers: [{ url: r.upstream }] } };
    r.paths.forEach((p, i) => {
      const pid = `${id}-p${i}`;
      routers[pid] = { rule: `Host(\`${r.hostname}\`) && PathPrefix(\`${p.path}\`)`, entryPoints: [c.entryPoint ?? 'websecure'], service: pid, tls, priority: 1000 + i };
      services[pid] = { loadBalancer: { servers: [{ url: p.upstream }] } };
    });
  }
  return { http: { routers, services } };
}

/** Writes Traefik's file (removing it when no address is left), atomically, so Traefik never reads half of it. */
export async function applyTraefik(file: string, c: ProxyConfig, routes: readonly ProxyRoute[], tag: string): Promise<void> {
  if (!routes.length) return void (await rm(file, { force: true }));
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `# Written by shebang tubs (tubd) for ${c.domain}: it is replaced on every change.\n${JSON.stringify(traefikConfig(c, routes, tag), null, 2)}\n`);
  await rename(tmp, file);
}

// --- Nginx Proxy Manager ---------------------------------------------------------

interface NpmHost {
  id: number;
  domain_names: string[];
  forward_scheme: string;
  forward_host: string;
  forward_port: number;
  advanced_config?: string;
  certificate_id?: number | string;
  locations?: { path: string; forward_scheme: string; forward_host: string; forward_port: number }[];
}

/** The marker tubd leaves in a proxy host's advanced config (an nginx comment). */
export const npmMarker = (tag: string): string => `# managed by shebang tubs: ${tag}`;

/** The proxy host tubd wants for one address. */
export function npmHost(c: ProxyConfig, r: ProxyRoute, tag: string): Record<string, unknown> {
  const up = new URL(r.upstream);
  const ssl = c.ssl !== false;
  return {
    domain_names: [r.hostname],
    forward_scheme: 'http',
    forward_host: up.hostname,
    forward_port: Number(up.port || 80),
    access_list_id: 0,
    caching_enabled: false,
    block_exploits: true,
    allow_websocket_upgrade: true,
    http2_support: ssl,
    ssl_forced: ssl,
    hsts_enabled: false,
    hsts_subdomains: false,
    advanced_config: npmMarker(tag),
    meta: ssl ? { letsencrypt_agree: true, letsencrypt_email: c.email ?? '', dns_challenge: false } : {},
    locations: r.paths.map((p) => {
      const u = new URL(p.upstream);
      return { path: p.path, forward_scheme: 'http', forward_host: u.hostname, forward_port: Number(u.port || 80), advanced_config: '' };
    }),
  };
}

/** Makes Nginx Proxy Manager's hosts match: creates, updates and deletes only the ones carrying tubd's marker. */
export async function applyNpm(c: ProxyConfig, routes: readonly ProxyRoute[], tag: string, f: Fetch = fetch): Promise<void> {
  const base = c.url!;
  const token = await npmToken(c, f);
  const auth = { authorization: `Bearer ${token}` };
  const hosts = await npmCall<NpmHost[]>(f, 'GET', `${base}/api/nginx/proxy-hosts`, auth);
  const marker = npmMarker(tag);
  const ours = hosts.filter((h) => (h.advanced_config ?? '').includes(marker));
  const want = new Map(routes.map((r) => [r.hostname, r]));
  const errors: string[] = [];
  for (const h of ours) {
    if (!h.domain_names.some((d) => want.has(d))) await npmCall(f, 'DELETE', `${base}/api/nginx/proxy-hosts/${h.id}`, auth).catch((e: Error) => errors.push(e.message));
  }
  for (const r of want.values()) {
    const body = npmHost(c, r, tag);
    const mine = ours.find((h) => h.domain_names.includes(r.hostname));
    const theirs = hosts.find((h) => h !== mine && h.domain_names.includes(r.hostname) && !(h.advanced_config ?? '').includes(marker));
    if (theirs) {
      errors.push(`${r.hostname} already has a proxy host in Nginx Proxy Manager that tubd did not make (#${theirs.id})`);
      continue;
    }
    try {
      if (!mine) {
        await npmCall(f, 'POST', `${base}/api/nginx/proxy-hosts`, auth, { ...body, certificate_id: c.ssl !== false ? 'new' : 0 });
      } else if (mine.forward_host !== body.forward_host || mine.forward_port !== body.forward_port || JSON.stringify((mine.locations ?? []).map((l) => [l.path, l.forward_host, l.forward_port])) !== JSON.stringify(r.paths.map((p) => [p.path, new URL(p.upstream).hostname, Number(new URL(p.upstream).port || 80)]))) {
        // An existing host keeps its certificate.
        await npmCall(f, 'PUT', `${base}/api/nginx/proxy-hosts/${mine.id}`, auth, { ...body, certificate_id: mine.certificate_id ?? 0 });
      }
    } catch (err) {
      errors.push(`${r.hostname}: ${(err as Error).message}`);
    }
  }
  if (errors.length) throw new TubError(502, errors.join('; '));
}

async function npmToken(c: ProxyConfig, f: Fetch): Promise<string> {
  const r = await npmCall<{ token?: string }>(f, 'POST', `${c.url}/api/tokens`, {}, { identity: c.user, secret: c.password });
  if (!r.token) throw new TubError(502, 'Nginx Proxy Manager gave no token');
  return r.token;
}

async function npmCall<T>(f: Fetch, method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await f(url, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  } catch (err) {
    throw new TubError(502, `Nginx Proxy Manager at ${new URL(url).origin} did not answer (${(err as Error).message})`);
  }
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new TubError(502, 'Nginx Proxy Manager refused the sign-in: check user and password');
  if (!res.ok) throw new TubError(502, `Nginx Proxy Manager refused: ${npmError(text) ?? res.status}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

function npmError(text: string): string | undefined {
  try {
    const e = (JSON.parse(text) as { error?: { message?: string } | string }).error;
    return typeof e === 'string' ? e : e?.message;
  } catch {
    return text.trim().slice(0, 200) || undefined;
  }
}

// --- what to paste ---------------------------------------------------------------

/** The configuration for a manual proxy (or to see what tubd sends), in the proxy's own terms. */
export function snippet(c: ProxyConfig, routes: readonly ProxyRoute[], tag: string): { format: string; text: string } {
  switch (c.kind) {
    case 'direct':
    case 'caddy':
      return { format: 'Caddyfile', text: caddyfile(routes) };
    case 'traefik':
      return { format: 'Traefik dynamic configuration (YAML)', text: JSON.stringify(traefikConfig(c, routes, tag), null, 2) };
    case 'npm':
      return {
        format: 'Nginx Proxy Manager proxy hosts',
        text: routes
          .map((r) => {
            const u = new URL(r.upstream);
            const lines = [`${r.hostname} -> http ${u.hostname} port ${u.port || 80}, websockets on${c.ssl !== false ? ', SSL: request a new certificate, force SSL' : ''}`];
            for (const p of r.paths) lines.push(`  custom location ${p.path} -> http ${new URL(p.upstream).hostname} port ${new URL(p.upstream).port || 80}`);
            return lines.join('\n');
          })
          .join('\n'),
      };
  }
}
