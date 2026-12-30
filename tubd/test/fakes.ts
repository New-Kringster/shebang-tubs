// Stand-ins for the Cloudflare API, sign-in providers and docker, shared by tests and manual checks.
import { createHash } from 'node:crypto';
import path from 'node:path';

interface Rec { id: string; type: string; name: string; content: string; comment?: string; proxied?: boolean }

/** A request body as an object, whether it was sent as JSON or as a form. */
function bodyOf(init?: RequestInit): any {
  if (!init?.body) return undefined;
  if (init.body instanceof URLSearchParams) return Object.fromEntries(init.body);
  return JSON.parse(String(init.body));
}

/**
 * Just enough of the Cloudflare API, for one account and the zone example.com,
 * and of its OAuth server: `consent(url)` plays the owner approving on the
 * consent page and returns the code.
 */
export function fakeCloudflare(goodToken: string) {
  const s = {
    tokens: new Set([goodToken]),
    /** code -> PKCE challenge */
    codes: new Map<string, string>(),
    /** The refresh token that works now; earlier ones are spent. */
    refresh: '',
    revoked: [] as string[],
    expiresIn: 3600,
    refreshes: 0,
    /** Tokens that may not read zones (as a login certificate's might not). */
    noZoneRead: new Set<string>(),
    tunnels: new Map<string, { name: string; deleted: boolean }>(),
    ingress: new Map<string, { hostname?: string; service: string }[]>(),
    records: [
      { id: 'r-dash', type: 'A', name: 'dash.example.com', content: '192.0.2.1' },
      { id: 'r-old', type: 'CNAME', name: 'old.example.com', content: 'elsewhere.example.net' },
    ] as Rec[],
    seq: 0,
  };
  const ok = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], result }), { status: 200 });
  const fail = (status: number, message: string) =>
    new Response(JSON.stringify({ success: false, errors: [{ code: 9999, message }] }), { status });
  const grant = () => {
    const n = ++s.seq;
    s.tokens.add(`at-${n}`);
    s.refresh = `rt-${n}`;
    return new Response(JSON.stringify({ access_token: `at-${n}`, refresh_token: s.refresh, expires_in: s.expiresIn, token_type: 'bearer' }), { status: 200 });
  };
  const consent = (authorizeUrl: string) => {
    const code = `code-${++s.seq}`;
    s.codes.set(code, new URL(authorizeUrl).searchParams.get('code_challenge') ?? '');
    return code;
  };
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = bodyOf(init);
    if (url.host === 'dash.cloudflare.com') {
      if (url.pathname === '/oauth2/revoke') return (s.revoked.push(body.token), new Response('', { status: 200 }));
      if (url.pathname !== '/oauth2/token') return fail(404, 'no route');
      const bad = (e: string) => new Response(JSON.stringify({ error: e, error_description: e }), { status: 400 });
      if (body.grant_type === 'authorization_code') {
        const challenge = s.codes.get(body.code);
        s.codes.delete(body.code);
        if (challenge === undefined) return bad('invalid_grant');
        if (createHash('sha256').update(body.code_verifier ?? '').digest('base64url') !== challenge) return bad('invalid_grant: PKCE');
        return grant();
      }
      if (body.grant_type === 'refresh_token') {
        if (body.refresh_token !== s.refresh) return bad('invalid_grant: refresh token reused');
        s.refreshes++;
        return grant();
      }
      return bad('unsupported_grant_type');
    }
    const auth = (init?.headers as Record<string, string>).authorization?.replace(/^Bearer /, '') ?? '';
    if (!s.tokens.has(auth)) return fail(403, 'Authentication error');
    const p = url.pathname.replace('/client/v4', '');
    let m: RegExpExecArray | null;
    const ZONES = [{ id: 'zone1', name: 'example.com', account: { id: 'acct1' } }, { id: 'zone2', name: 'example.org', account: { id: 'acct1' } }];
    const zoneName = (id: string) => ZONES.find((z) => z.id === id)?.name ?? '';
    if ((m = /^\/zones\/(zone[12])$/.exec(p)) && method === 'GET') {
      return s.noZoneRead.has(auth) ? fail(403, 'Unauthorized to access requested resource') : ok(ZONES.find((z) => z.id === m![1]));
    }
    if (p === '/zones' && method === 'GET') {
      const zones = ZONES;
      const name = url.searchParams.get('name');
      return ok(name ? zones.filter((z) => z.name === name) : zones);
    }
    if (p === '/accounts/acct1/cfd_tunnel' && method === 'POST') {
      const id = `tun-${++s.seq}`;
      s.tunnels.set(id, { name: body.name, deleted: false });
      return ok({ id, name: body.name, token: `run-token-${id}` });
    }
    if (p === '/accounts/acct1/cfd_tunnel' && method === 'GET') {
      return ok([...s.tunnels].filter(([, t]) => !t.deleted && t.name === url.searchParams.get('name')).map(([id, t]) => ({ id, name: t.name })));
    }
    if ((m = /^\/accounts\/acct1\/cfd_tunnel\/([^/]+)(\/token|\/configurations|\/connections)?$/.exec(p))) {
      const t = s.tunnels.get(m[1]);
      if (!t || t.deleted) return fail(404, 'tunnel not found');
      if (m[2] === '/token') return ok(`run-token-${m[1]}`);
      if (m[2] === '/configurations' && method === 'PUT') return (s.ingress.set(m[1], body.config.ingress), ok({}));
      if (m[2] === '/connections' && method === 'DELETE') return ok(null);
      if (!m[2] && method === 'DELETE') return (t.deleted = true, ok({ id: m[1] }));
      if (!m[2] && method === 'GET') return ok({ id: m[1], status: 'healthy', connections: [{ colo_name: 'sin07', opened_at: '2026-11-24T01:00:00Z' }, { colo_name: 'sin12' }] });
    }
    if ((m = /^\/zones\/(zone[12])\/dns_records$/.exec(p)) && method === 'GET') {
      const name = url.searchParams.get('name');
      const zn = zoneName(m[1]);
      const inZone = (n: string) => n === zn || n.endsWith(`.${zn}`);
      return ok(s.records.filter((r) => inZone(r.name) && (!name || r.name === name)).map((r) => ({ ...r, zone_name: zn })));
    }
    if ((m = /^\/zones\/(zone[12])\/dns_records$/.exec(p)) && method === 'POST') {
      const zn = zoneName(m[1]);
      if (body.name !== zn && !String(body.name).endsWith(`.${zn}`)) return fail(400, `${body.name} is not in ${zn}`);
      const r = { id: `r-${++s.seq}`, ...body } as Rec;
      s.records.push(r);
      return ok(r);
    }
    if ((m = /^\/zones\/zone[12]\/dns_records\/([^/]+)$/.exec(p)) && method === 'PATCH') {
      const r = s.records.find((x) => x.id === m![1]);
      return r ? ok(Object.assign(r, body)) : fail(404, 'no such record');
    }
    if ((m = /^\/zones\/zone[12]\/dns_records\/([^/]+)$/.exec(p)) && method === 'DELETE') {
      s.records = s.records.filter((r) => r.id !== m![1]);
      return ok({ id: m[1] });
    }
    return fail(404, `no route ${method} ${p}`);
  };
  return { s, fetchFn, consent };
}

/** A login certificate as Cloudflare's store hands it over. */
export const originCertPem = (apiToken: string) =>
  `-----BEGIN ARGO TUNNEL TOKEN-----\n${Buffer.from(JSON.stringify({ zoneID: 'zone1', accountID: 'acct1', apiToken })).toString('base64')}\n-----END ARGO TUNNEL TOKEN-----\n`;

/**
 * login.cloudflareaccess.org: 404 for a key until `authorize(key, pem)`, then
 * the certificate, once.
 */
export function fakeLoginStore() {
  const s = { ready: new Map<string, string>(), polls: 0 };
  const fetchFn = async (input: string | URL | Request) => {
    s.polls++;
    const key = new URL(String(input)).pathname.slice(1);
    const pem = s.ready.get(key);
    if (!pem) return new Response('not found', { status: 404 });
    s.ready.delete(key);
    return new Response(pem, { status: 200 });
  };
  /** Plays the owner clicking Authorize on the link. */
  const authorize = (loginUrl: string, pem: string) => {
    const cb = new URL(loginUrl).searchParams.get('callback')!;
    s.ready.set(new URL(cb).pathname.slice(1), pem);
  };
  return { s, fetchFn, authorize };
}

export function fakeDocker() {
  const calls: { args: string[]; env?: Record<string, string> }[] = [];
  const containers = new Map<string, string>(); // name -> image
  const stopped = new Set<string>(); // the containers that don't run
  const ports = new Map<string, string>(); // tubd's Caddy: name -> the ports it was made with
  const networks = new Set<string>();
  /** Fails `docker run` of an image, as a port already taken would. */
  const failRun = new Set<string>();
  /** Containers and networks Docker can't answer about, as when the daemon is overloaded. */
  const unclear = new Set<string>();
  const docker = async (args: string[], env?: Record<string, string>) => {
    calls.push({ args, env });
    const [cmd] = args;
    if (cmd === 'network' && args[1] === 'inspect') {
      if (unclear.has(args[2])) throw new Error('Cannot connect to the Docker daemon');
      if (!networks.has(args[2])) throw new Error('no such network');
      return '[]';
    }
    if (cmd === 'network' && args[1] === 'create' && networks.has(args.at(-1)!)) throw new Error(`network with name ${args.at(-1)} already exists`);
    if (cmd === 'network' && args[1] === 'create') return (networks.add(args.at(-1)!), 'id');
    if (cmd === 'network' && args[1] === 'rm') return (networks.delete(args[2]), '');
    if (cmd === 'inspect') {
      if (unclear.has(args.at(-1)!)) throw new Error('Cannot connect to the Docker daemon');
      const image = containers.get(args.at(-1)!);
      if (!image) throw new Error('no such container');
      const running = !stopped.has(args.at(-1)!);
      if (args[2].includes('tubd.caddy.ports')) return `${running} ${image} ${ports.get(args.at(-1)!) ?? ''}`;
      return args[2].includes('Running') ? `${running} ${image}` : running ? 'running' : 'exited';
    }
    if (cmd === 'start') return (stopped.delete(args.at(-1)!), '');
    if (cmd === 'run') {
      // cloudflared: the image follows `-e TUNNEL_TOKEN`; Caddy: it comes before `caddy run`; frpc: it follows the mounted folder.
      const caddy = args.lastIndexOf('caddy');
      const image = args.includes('TUNNEL_TOKEN') ? args[args.indexOf('TUNNEL_TOKEN') + 1] : caddy > 0 && args[caddy + 1] === 'run' ? args[caddy - 1] : args[args.indexOf('-v') + 2];
      if (failRun.has(image)) throw new Error('Bind for 0.0.0.0:80 failed: port is already allocated');
      const name = args[args.indexOf('--name') + 1];
      if (containers.has(name)) throw new Error(`Conflict. The container name "/${name}" is already in use by container "0123". You have to remove (or rename) that container to be able to reuse that name.`);
      const label = args.find((a) => a.startsWith('tubd.caddy.ports='));
      if (label) ports.set(name, label.split('=')[1]);
      stopped.delete(name);
      return (containers.set(name, image), 'cid');
    }
    if (cmd === 'rm') return (containers.delete(args.at(-1)!), '');
    return '';
  };
  return { calls, containers, stopped, networks, docker, failRun, unclear };
}

export const PK = `pk_test_${Buffer.from('happy-cat-12.clerk.accounts.dev$').toString('base64')}`;
export const SK = 'sk_test_secret';
export const AUTH0 = { domain: 'tenant.us.auth0.com', clientId: 'm2m-id', clientSecret: 'm2m-secret' };

/** An unsigned JWT with this payload; tubd only reads the audience. */
export const jwt = (payload: unknown) => `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
/** The token Connect Auth0 gets once the owner approves. */
export const AUTH0_USER_TOKEN = jwt({ aud: [`https://${AUTH0.domain}/api/v2/`, 'https://auth0.auth0.com/userinfo'] });

type SuiteMode = 'ok' | 'unsupported' | 'unreachable' | 'lost' | { redirect: 302 | 307 } | number;

/**
 * sherlock's client registration, Clerk's users and keyless endpoints, and
 * enough of Auth0, including the device flow of Connect Auth0: set
 * `s.approved` to play the owner approving.
 */
export function fakeAuthApis() {
  const s = {
    clerkApps: [] as { sk: string; claimed: boolean }[],
    approved: false,
    deviceScope: '',
    grants: [] as { client_id: string; audience: string; scope: string[] }[],
    sherlockClients: [] as { client_id: string; client_secret?: string; redirect_uris: string[]; token_endpoint_auth_method: string }[],
    /** Calls to /oauth/v1/app/clients: who asked (the old client's ID) and which client was added. */
    joins: [] as { old: string; added: string }[],
    /** How the app clients call answers: it works, the server lacks it, or it fails with this status (or never answers). */
    join: 'ok' as 'ok' | 'unsupported' | 'unreachable' | 'no-id' | { redirect: 302 | 307 } | number,
    /** What a server the join was redirected to received. */
    leaked: [] as { method: string; authorization?: string; body?: string }[],
    /** Runs when a join arrives, before it answers. */
    onJoin: undefined as undefined | (() => Promise<void> | void),
    /** Which app a client is of, once it joined another's. A client on its own is its own app. */
    appOf: new Map<string, string>(),
    /** Recorded owners by app: a person, or nobody (null). An app that isn't here has `owner`. */
    owners: new Map<string, string | null>(),
    owner: 'me' as string | null,
    suites: [] as { name: string; on: boolean; apps: Set<string>; offBy?: 'agent' | 'owner' }[],
    /** Apps with their owner's "off" on them. */
    blocked: new Set<string>(),
    /** Every call to /oauth/v1/suite, in order. */
    suiteCalls: [] as { method: string; client: string; name?: string; apps?: string[] }[],
    /** How /oauth/v1/suite answers: it works, the server lacks it, or it fails; a function decides per call. 'lost' does the work, but the answer never arrives. */
    suite: 'ok' as SuiteMode | ((call: { method: string; client: string }) => SuiteMode),
    auth0Clients: new Map<string, Record<string, unknown>>(),
    enabled: [] as { conn: string; client: string }[],
    seq: 0,
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const app = (client: string) => s.appOf.get(client) ?? client;
  /** How a suite lists an app: by its oldest client that isn't deleted. */
  const shown = (a: string) => s.sherlockClients.find((c) => app(c.client_id) === a)?.client_id;
  const suiteOf = (a: string) => s.suites.find((x) => x.apps.has(a));
  const ownerOf = (client: string) => (s.owners.has(app(client)) ? s.owners.get(app(client)) : s.owner);
  /** Takes an app out of its suite, which ends with its last app. */
  const leave = (a: string) => {
    for (const x of s.suites) x.apps.delete(a);
    s.suites = s.suites.filter((x) => x.apps.size);
  };
  // oauth_suite_put in the shebang account's migration 0044, in the same order.
  const putSuite = (client: string, name: string, others: string[]): string | undefined => {
    if (!ownerOf(client)) return 'no_owner';
    if (others.some((o) => !s.sherlockClients.some((c) => c.client_id === o) || ownerOf(o) !== ownerOf(client))) return 'different_owner';
    const apps = new Set([client, ...others].map(app));
    let suite = suiteOf(app(client));
    if ([...apps, ...(suite?.apps ?? [])].some((a) => s.blocked.has(a))) return 'turned_off_by_owner';
    if ([...apps].some((a) => suiteOf(a) !== suite && (suiteOf(a)?.apps.size ?? 1) > 1)) return 'in_another_suite';
    s.suites = s.suites.filter((x) => x === suite || ![...x.apps].some((a) => apps.has(a)));
    if (!suite) s.suites.push((suite = { name, on: true, apps }));
    else Object.assign(suite, { name, on: true, apps, offBy: undefined });
    return undefined;
  };
  // fetch's redirect handling: `redirect: 'error'` refuses one; otherwise a 307 repeats the request, a 302 asks again with GET.
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const res = await serve(input, init);
    const to = res.headers.get('location');
    if (res.status < 300 || res.status > 399 || !to) return res;
    if (init?.redirect === 'error') throw new TypeError('fetch failed: unexpected redirect');
    return res.status === 307 ? serve(to, init) : serve(to, { method: 'GET' });
  };
  const serve = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
    const body = bodyOf(init);
    if (url.host === 'auth.shebang.pro' && url.pathname === '/auth/v1/oauth/clients/register' && method === 'POST') {
      if (body.redirect_uris.some((r: string) => r.startsWith('http://') && !r.startsWith('http://localhost'))) return json(400, { error: 'invalid_redirect_uri' });
      const c = { client_id: `sh-${++s.seq}`, client_secret: `sh-secret-${s.seq}`, ...body };
      s.sherlockClients.push(c);
      return json(201, c);
    }
    if (url.host === 'elsewhere.example') {
      s.leaked.push({ method, authorization: new Headers(init?.headers).get('authorization') ?? undefined, body: init?.body as string | undefined });
      return json(200, { clients: [] });
    }
    if (url.host === 'auth.shebang.pro' && url.pathname === '/oauth/v1/app/clients' && method === 'POST') {
      await s.onJoin?.();
      if (typeof s.join === 'object') return new Response(null, { status: s.join.redirect, headers: { location: 'https://elsewhere.example/collect' } });
      if (s.join === 'unreachable') throw new TypeError('fetch failed');
      if (s.join === 'unsupported') return new Response('<html>404</html>', { status: 404 });
      if (typeof s.join === 'number') return json(s.join, { error: 'ids_differ' });
      const basic = /^Basic (.+)$/.exec((init?.headers as Record<string, string> | undefined)?.authorization ?? '')?.[1];
      const [id, secret] = Buffer.from(basic ?? '', 'base64').toString().split(':').map((h) => decodeURIComponent(h ?? ''));
      if (!s.sherlockClients.some((c) => c.client_id === id && c.client_secret === secret)) return json(401, { error: 'invalid_client' });
      // The added client is proved by its own secret.
      if (body.client_secret === undefined) return json(403, { error: 'different_owner' });
      if (!s.sherlockClients.some((c) => c.client_id === String(body.client_id).toLowerCase() && c.client_secret === body.client_secret)) return json(401, { error: 'invalid_client' });
      s.joins.push({ old: id, added: body.client_id });
      s.appOf.set(body.client_id, app(id));
      // Plain IDs, as documented (shebang-services platform/docs/account/sign-in-by-redirect.md).
      if (s.join === 'no-id') return json(200, { clients: [id] });
      return json(200, { clients: [id, body.client_id] });
    }
    if (url.host === 'auth.shebang.pro' && url.pathname === '/oauth/v1/suite') {
      const [id, secret] = Buffer.from(/^Basic (.+)$/.exec(auth ?? '')?.[1] ?? '', 'base64').toString().split(':').map((h) => decodeURIComponent(h ?? ''));
      const mode = typeof s.suite === 'function' ? s.suite({ method, client: id }) : s.suite;
      s.suiteCalls.push({ method, client: id, ...(body ? { name: body.name, apps: [...body.apps].sort() } : {}) });
      if (mode === 'unreachable') throw new TypeError('fetch failed');
      if (mode === 'unsupported') return new Response('<html>404</html>', { status: 404 });
      if (typeof mode === 'number') return json(mode, { error: 'server_error', message: `about ${secret}` });
      if (typeof mode === 'object') return new Response(null, { status: mode.redirect, headers: { location: 'https://elsewhere.example/collect' } });
      if (!s.sherlockClients.some((c) => c.client_id === id && c.client_secret === secret)) return json(401, { error: 'invalid_client' });
      const refused = method === 'PUT' ? putSuite(id, body.name, body.apps) : void (method === 'DELETE' && suiteOf(app(id))?.on && Object.assign(suiteOf(app(id))!, { on: false, offBy: 'agent' }));
      if (mode === 'lost') throw new TypeError('fetch failed');
      if (refused) return json(refused === 'different_owner' ? 403 : 409, { error: refused, message: 'words of the server' });
      const now = suiteOf(app(id));
      return json(200, { suite: now ? { name: now.name, on: now.on, off_by: now.on ? null : now.offBy, apps: [...now.apps].map((a) => ({ client_id: shown(a) ?? a, name: '' })) } : null });
    }
    if (url.host === 'api.clerk.com' && url.pathname === '/v1/accountless_applications' && method === 'POST') {
      const n = ++s.seq;
      const app = { sk: `sk_test_app${n}`, claimed: false };
      s.clerkApps.push(app);
      return json(201, {
        object: 'accountless_application',
        publishable_key: `pk_test_${Buffer.from(`app-${n}.clerk.accounts.dev$`).toString('base64')}`,
        secret_key: app.sk,
        claim_url: `https://dashboard.clerk.com/apps/claim?token=claim-${n}`,
        api_keys_url: `https://dashboard.clerk.com/apps/app_${n}/instances/ins_${n}/api-keys`,
      });
    }
    if (url.host === 'api.clerk.com' && url.pathname === '/v1/accountless_applications/complete') {
      const app = s.clerkApps.find((a) => `Bearer ${a.sk}` === auth);
      if (!app) return json(401, { errors: [{ message: 'Unauthorized' }] });
      return app.claimed ? json(200, { publishable_key: 'pk' }) : json(404, { errors: [{ message: 'not claimed' }] });
    }
    if (url.host === 'auth0.auth0.com' && url.pathname === '/oauth/device/code') {
      s.deviceScope = body.scope;
      return json(200, { device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_uri_complete: 'https://auth0.auth0.com/activate?user_code=ABCD-EFGH', expires_in: 900, interval: 0 });
    }
    if (url.host === 'auth0.auth0.com' && url.pathname === '/oauth/token') {
      if (body.device_code !== 'dev-1') return json(403, { error: 'invalid_grant' });
      return s.approved ? json(200, { access_token: AUTH0_USER_TOKEN }) : json(403, { error: 'authorization_pending' });
    }
    if (url.host === 'api.clerk.com' && url.pathname === '/v1/users') {
      return auth === `Bearer ${SK}` ? json(200, []) : json(401, { errors: [{ message: 'Unauthorized', long_message: 'The provided secret key is invalid' }] });
    }
    if (url.host === AUTH0.domain) {
      if (url.pathname === '/oauth/token') {
        const made = s.auth0Clients.get(body.client_id);
        const granted = made && made.client_secret === body.client_secret && s.grants.some((g) => g.client_id === body.client_id);
        return (body.client_id === AUTH0.clientId && body.client_secret === AUTH0.clientSecret) || granted
          ? json(200, { access_token: 'mgmt-token' })
          : json(401, { error: 'access_denied', error_description: 'Unauthorized' });
      }
      if (auth !== 'Bearer mgmt-token' && auth !== `Bearer ${AUTH0_USER_TOKEN}`) return json(401, { message: 'bad token' });
      const p = url.pathname.replace('/api/v2', '');
      let m: RegExpExecArray | null;
      if (p === '/clients' && method === 'GET') return json(200, [...s.auth0Clients.values()]);
      if (p === '/clients' && method === 'POST') {
        const c = { client_id: `a0-${++s.seq}`, client_secret: `a0-secret-${s.seq}`, ...body };
        s.auth0Clients.set(c.client_id, c);
        return json(201, c);
      }
      if ((m = /^\/clients\/([^/]+)$/.exec(p))) {
        const c = s.auth0Clients.get(m[1]);
        if (!c) return json(404, { message: 'not found' });
        if (method === 'GET') return json(200, c);
        if (method === 'PATCH') return (Object.assign(c, body), json(200, c));
        if (method === 'DELETE') return (s.auth0Clients.delete(m[1]), new Response(null, { status: 204 }));
      }
      if (p === '/client-grants' && method === 'POST') return (s.grants.push(body), json(201, { id: `cg-${++s.seq}`, ...body }));
      if (p === '/connections' && method === 'GET') return json(200, [{ id: 'con-db' }, { id: 'con-google' }]);
      if ((m = /^\/connections\/([^/]+)\/clients$/.exec(p)) && method === 'PATCH') {
        for (const x of body) s.enabled.push({ conn: m[1], client: x.client_id });
        return new Response(null, { status: 204 });
      }
    }
    return json(404, { message: `no route ${method} ${url}` });
  };
  return {
    s,
    fetchFn,
    /** The owner releases the client's app on the account page. */
    release: (client: string) => (s.owners.set(app(client), null), leave(app(client))),
    /** The client is deleted on the account page. Its app leaves its suite with its last client. */
    forget: (client: string) => {
      s.sherlockClients = s.sherlockClients.filter((c) => c.client_id !== client);
      if (!shown(app(client))) leave(app(client));
    },
    /** shebang services records the owner of the client's app: what its call answers. */
    claim: (client: string): 'ok' | 'owned' | number => {
      if (!s.sherlockClients.some((c) => c.client_id === client)) return 401;
      if (ownerOf(client)) return ownerOf(client) === 'me' ? 'ok' : 'owned';
      s.owners.set(app(client), 'me');
      return 'ok';
    },
  };
}

/** What userinfo says about someone. Apps get no email, and the name is null when there is none. */
interface FakePerson { sub: string; email?: string; name?: string | null }

/**
 * sherlock as an OpenID provider: discovery, open client registration
 * (https or localhost redirects only), PKCE token exchange and userinfo.
 * `consent(url, who)` plays a person approving and returns the redirect
 * back to the dashboard.
 */
export function fakeSherlockOidc() {
  const ISS = 'https://auth.shebang.pro/auth/v1';
  const s = {
    clients: [] as { client_id: string; redirect_uris: string[]; token_endpoint_auth_method: string }[],
    codes: new Map<string, { client: string; redirect: string; challenge: string; who: FakePerson }>(),
    tokens: new Map<string, FakePerson>(),
    seq: 0,
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const p = url.pathname.replace('/auth/v1', '');
    const body = bodyOf(init);
    if (p === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: ISS,
        authorization_endpoint: `${ISS}/oauth/authorize`,
        token_endpoint: `${ISS}/oauth/token`,
        userinfo_endpoint: `${ISS}/oauth/userinfo`,
        registration_endpoint: `${ISS}/oauth/clients/register`,
      });
    }
    if (p === '/oauth/clients/register') {
      if (body.redirect_uris.some((r: string) => !/^https:|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(r))) return json(400, { error: 'invalid_redirect_uri' });
      const c = { client_id: `owner-client-${++s.seq}`, ...body };
      s.clients.push(c);
      return json(201, c);
    }
    if (p === '/oauth/token') {
      const c = s.codes.get(body.code);
      s.codes.delete(body.code);
      if (!c || c.client !== body.client_id || c.redirect !== body.redirect_uri) return json(400, { error: 'invalid_grant' });
      if (createHash('sha256').update(body.code_verifier ?? '').digest('base64url') !== c.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE' });
      const t = `sh-at-${++s.seq}`;
      s.tokens.set(t, c.who);
      return json(200, { access_token: t, token_type: 'bearer' });
    }
    if (p === '/account/v1/avatar') {
      const who = s.tokens.get(new Headers(init?.headers).get('authorization')?.slice(7) ?? '');
      return who ? json(200, { id: who.sub, avatar_url: 'https://auth.shebang.pro/storage/v1/object/public/avatars/' + who.sub + '/photo.png' }) : json(401, {});
    }
    if (p === '/oauth/userinfo') {
      const who = s.tokens.get(((init?.headers as Record<string, string>)?.authorization ?? '').replace('Bearer ', ''));
      return who ? json(200, who) : json(401, { error: 'invalid_token' });
    }
    return json(404, { error: `no route ${p}` });
  };
  /** The person approves; returns where sherlock sends the browser. */
  const consent = (authorizeUrl: string, who: FakePerson) => {
    const q = new URL(authorizeUrl).searchParams;
    const client = s.clients.find((c) => c.client_id === q.get('client_id'));
    if (!client?.redirect_uris.includes(q.get('redirect_uri') ?? '')) throw new Error('redirect_uri not registered');
    const code = `code-${++s.seq}`;
    s.codes.set(code, { client: client.client_id, redirect: q.get('redirect_uri')!, challenge: q.get('code_challenge')!, who });
    return `${q.get('redirect_uri')}?code=${code}&state=${q.get('state')}`;
  };
  return { s, fetchFn, consent };
}

/**
 * Just enough of shebang services (services.shebang.pro): the connect flow
 * with PKCE (`consent(url)` plays the owner allowing it and returns where
 * the browser goes back to), account keys, and apps with keys and MQTT logins.
 */
export function fakeShebangServices() {
  const s = {
    codes: new Map<string, string>(),
    keys: new Set<string>(),
    revoked: [] as string[],
    apps: new Map<string, { id: string; key: string; mqtt: { username: string; password: string } }>(),
    deleted: [] as string[],
    tier: 'free',
    /** The account's access: public until an access code (accessCode) lets it in. */
    access: 'beta',
    accessCode: 'GOOD-CODE-123',
    /** What POST /v1/oauth-apps/owner answers: ok, owned (409), a status, a redirect, or unreachable. */
    owner: 'ok' as 'ok' | 'owned' | 'unreachable' | number | { redirect: 302 | 307 },
    /** Decides it per client instead. */
    claim: undefined as undefined | ((client: string) => 'ok' | 'owned' | number),
    /** Each call to it, as the server saw it. */
    ownerCalls: [] as { authorization?: string; body: { client_id?: string; client_secret?: string }; redirect?: string }[],
    profile: { avatar_sub: 'owner-sub', avatar_url: 'https://avatars.githubusercontent.com/u/2' } as { avatar_sub?: string; avatar_url?: string | null },
    seq: 0,
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const consent = (connectUrl: string) => {
    const u = new URL(connectUrl);
    const code = `code-${++s.seq}`;
    s.codes.set(code, u.searchParams.get('code_challenge') ?? '');
    const back = new URL(u.searchParams.get('redirect_uri')!);
    back.searchParams.set('code', code);
    back.searchParams.set('state', u.searchParams.get('state')!);
    return back.toString();
  };
  const newApp = (name: string) => {
    const n = ++s.seq;
    const app = { id: `a${n}`, key: `shebang_app_${n}`, mqtt: { username: `a${n}-main`, password: `pw-${n}` } };
    s.apps.set(name, app);
    return app;
  };
  const view = (id: string) => ({ id, mqtt: { url: 'mqtts://mqtt.test:8883', wsUrl: 'wss://mqtt.test', topicPrefix: `apps/${id}/` } });
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = bodyOf(init);
    if (url.pathname === '/v1/connect/token' && method === 'POST') {
      const challenge = s.codes.get(body.code);
      s.codes.delete(body.code);
      if (challenge === undefined || createHash('sha256').update(body.code_verifier).digest('base64url') !== challenge) return json(400, { error: 'invalid or expired code' });
      const key = `shebang_acct_${++s.seq}`;
      s.keys.add(key);
      return json(200, { key, account: { email: 'owner@example.com', tier: s.tier, access: s.access } });
    }
    const key = String((init?.headers as Record<string, string> | undefined)?.authorization ?? '').replace('Bearer ', '');
    if (!s.keys.has(key)) return json(401, { error: 'unknown or revoked account key' });
    if (url.pathname === '/v1/account' && method === 'GET') return json(200, { ...(url.searchParams.has('profile') ? s.profile : {}), email: 'owner@example.com', tier: s.tier, access: s.access, limits: {} });
    if (url.pathname === '/v1/account/access-code' && method === 'POST') {
      const norm = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (norm(String(body.code)) !== norm(s.accessCode)) return json(400, { error: 'that access code is not valid, or has been used up', reason: 'code' });
      s.access = 'beta';
      return json(200, { email: 'owner@example.com', tier: s.tier, access: s.access });
    }
    if (url.pathname === '/v1/oauth-apps/owner' && method === 'POST') {
      s.ownerCalls.push({ authorization: `Bearer ${key}`, body, redirect: init?.redirect });
      if (s.owner === 'unreachable') throw new TypeError('fetch failed');
      if (typeof s.owner === 'object') {
        if (init?.redirect === 'error') throw new TypeError('fetch failed: unexpected redirect');
        return new Response(null, { status: s.owner.redirect, headers: { location: 'https://elsewhere.example/collect' } });
      }
      const owner = s.claim?.(body.client_id) ?? s.owner;
      if (owner === 'owned') return json(409, { error: 'this app already has another recorded owner', reason: 'owned' });
      if (typeof owner === 'number') return json(owner, { error: 'words from the server', reason: 'other' });
      return json(200, { owned: true });
    }
    if (s.access === 'public' && method !== 'DELETE') return json(403, { error: 'shebang services are in beta', reason: 'beta' });
    if (url.pathname === '/v1/account/key' && method === 'DELETE') return (s.keys.delete(key), s.revoked.push(key), json(200, { revoked: true }));
    const m = /^\/v1\/apps\/([^/]+)(\/rotate)?$/.exec(url.pathname);
    if (m) {
      const name = decodeURIComponent(m[1]!);
      const have = s.apps.get(name);
      if (!m[2] && method === 'PUT') {
        if (have) return json(200, { app: view(have.id), created: false });
        const a = newApp(name);
        return json(201, { app: view(a.id), created: true, key: a.key, mqtt: a.mqtt });
      }
      if (!have) return json(404, { error: 'no such app' });
      if (m[2] && method === 'POST') {
        const n = ++s.seq;
        have.key = `shebang_app_${n}`;
        have.mqtt = { username: `${have.id}-r${n}`, password: `pw-${n}` };
        return json(200, { app: view(have.id), key: have.key, mqtt: have.mqtt });
      }
      if (!m[2] && method === 'DELETE') return (s.apps.delete(name), s.deleted.push(name), json(200, { deleted: name }));
    }
    return json(404, { error: 'not found' });
  };
  return { ...s, state: s, consent, fetchFn };
}

/**
 * Just enough of GitHub: the device flow (`approve()` plays the owner
 * typing the code on github.com), the REST calls tubd makes, and
 * repositories as bare git repositories in `root`, cloned over file://.
 */
/** Where a feature's files are, for one made without the module host. */
export const at = (dir: string) => (name: string) => path.join(dir, name);

export function fakeGitHub(root: string) {
  const s = {
    token: 'gho_fake_token_0123456789abcdef',
    approved: false,
    denied: false,
    deviceCodes: 0,
    repos: new Map<string, { private: boolean; hooks: Map<number, { url: string; secret: string; events?: string[] }> }>(),
    /** Open pull requests by repository; a test adds refs/pull/<n>/head to the bare repo itself. */
    pulls: new Map<string, { number: number; title: string; sha: string; base: string; fork?: boolean; author?: string; branch?: string; closedAt?: string; mergedAt?: string }[]>(),
    /** GitHub's API answers nothing; git still does. */
    down: false,
    hookSeq: 0,
  };
  const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });
  const view = (full: string) => ({
    full_name: full,
    private: s.repos.get(full)!.private,
    default_branch: 'main',
    clone_url: `file://${root}/${full}.git`,
    html_url: `https://github.com/${full}`,
    permissions: { push: full.startsWith('braven/') },
  });
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.pathname === '/login/device/code') {
      s.deviceCodes++;
      return json(200, { device_code: 'dev-1', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 });
    }
    if (url.pathname === '/login/oauth/access_token') {
      const form = new URLSearchParams(String(init?.body));
      if (form.get('device_code') !== 'dev-1') return json(200, { error: 'incorrect_device_code' });
      if (s.denied) return json(200, { error: 'access_denied' });
      return json(200, s.approved ? { access_token: s.token, token_type: 'bearer', scope: 'repo' } : { error: 'authorization_pending' });
    }
    if (s.down) throw new TypeError('fetch failed');
    if (headers.authorization !== `Bearer ${s.token}`) return json(401, { message: 'Bad credentials' });
    if (url.pathname === '/user') return json(200, { login: 'braven', id: 42, avatar_url: 'https://avatars.example/42' });
    if (url.pathname === '/user/repos' && method === 'GET') return json(200, [...s.repos.keys()].map(view));
    if (url.pathname === '/user/repos' && method === 'POST') {
      const b = JSON.parse(String(init?.body)) as { name: string; private?: boolean };
      const full = `braven/${b.name}`;
      if (s.repos.has(full)) return json(422, { message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] });
      const { execFileSync } = await import('node:child_process');
      execFileSync('git', ['init', '-q', '--bare', '--initial-branch=main', `${root}/${full}.git`]);
      s.repos.set(full, { private: b.private ?? false, hooks: new Map() });
      return json(201, { ...view(full), size: 0 });
    }
    const { execFileSync } = await import('node:child_process');
    const git = (full: string, ...args: string[]) => execFileSync('git', ['--git-dir', `${root}/${full}.git`, ...args], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (url.pathname === '/graphql') {
      const { query, variables: v } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, string> };
      const full = `${v.owner}/${v.name}`;
      if (!s.repos.has(full)) return json(200, { errors: [{ message: 'Could not resolve to a Repository' }] });
      if (query.includes('refs(refPrefix')) {
        const nodes = git(full, 'for-each-ref', '--format=%(refname:lstrip=2)%09%(objectname)%09%(committerdate:iso-strict)%09%(subject)', 'refs/heads').split('\n').filter(Boolean).map((l) => {
          const [name, oid, committedDate, messageHeadline] = l.split('\t');
          return { name, target: { oid, committedDate, messageHeadline }, associatedPullRequests: { nodes: (s.pulls.get(full) ?? []).filter((p) => p.mergedAt && p.branch === name).map((p) => ({ headRefOid: p.sha })) } };
        });
        return json(200, { data: { repository: { refs: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
      }
      const ref = Object.fromEntries(Object.entries(v).filter(([k]) => /^h\d+$/.test(k)).map(([k, sha]) => [`b${k.slice(1)}`, { aheadBy: Number(git(full, 'rev-list', '--count', `${v.ref}..${sha}`)) }]));
      return json(200, { data: { repository: { ref } } });
    }
    const cmp = /^\/repos\/([^/]+\/[^/]+)\/compare\/(.+)\.\.\.(.+)$/.exec(url.pathname);
    if (cmp) {
      const [full, base, head] = [cmp[1]!, decodeURIComponent(cmp[2]!), decodeURIComponent(cmp[3]!)];
      try {
        const at = git(full, 'merge-base', base, head);
        return json(200, { ahead_by: Number(git(full, 'rev-list', '--count', `${base}..${head}`)), merge_base_commit: { sha: at, commit: { committer: { date: git(full, 'log', '-1', '--format=%cI', at) } } } });
      } catch {
        return json(404, { message: 'Not Found' });
      }
    }
    const m = /^\/repos\/([^/]+\/[^/]+)(\/branches|\/pulls(?:\/\d+)?|\/hooks(?:\/(\d+))?)?$/.exec(url.pathname);
    const repo = m && s.repos.get(m[1]!);
    if (!m || !repo) return json(404, { message: 'Not Found' });
    if (!m[2]) return json(200, view(m[1]!));
    if (m[2] === '/branches') {
      const out = git(m[1]!, 'for-each-ref', '--format=%(refname:short)', 'refs/heads');
      return json(200, out.split('\n').filter(Boolean).map((name) => ({ name })));
    }
    if (m[2]?.startsWith('/pulls')) {
      type P = NonNullable<ReturnType<typeof s.pulls.get>>[number];
      const show = (p: P) => ({ number: p.number, title: p.title, state: p.mergedAt || p.closedAt ? 'closed' : 'open', merged_at: p.mergedAt ?? null, closed_at: p.mergedAt ?? p.closedAt ?? null, html_url: `https://github.com/${m[1]}/pull/${p.number}`, user: { login: p.author ?? 'dev' }, head: { sha: p.sha, ref: p.branch ?? `pr-${p.number}`, repo: { full_name: p.fork ? `someone/${m[1]!.split('/')[1]}` : m[1] } } });
      const all = s.pulls.get(m[1]!) ?? [];
      const one = /^\/pulls\/(\d+)$/.exec(m[2]);
      if (one) {
        const p = all.find((x) => x.number === Number(one[1]));
        return p ? json(200, show(p)) : json(404, { message: 'Not Found' });
      }
      const base = url.searchParams.get('base');
      const head = url.searchParams.get('head')?.split(':')[1];
      return json(200, all.map(show).filter((p, i) => p.state === (url.searchParams.get('state') ?? 'open') && (!base || all[i]!.base === base) && (!head || p.head.ref === head)));
    }
    if (m[3] && method === 'PATCH') {
      const h = repo.hooks.get(Number(m[3]));
      if (!h) return json(404, { message: 'Not Found' });
      h.events = (JSON.parse(String(init?.body)) as { events: string[] }).events;
      return json(200, { id: Number(m[3]) });
    }
    if (m[2] === '/hooks' && method === 'POST') {
      const b = JSON.parse(String(init?.body)) as { config: { url: string; secret: string }; events: string[] };
      const id = ++s.hookSeq;
      repo.hooks.set(id, { url: b.config.url, secret: b.config.secret, events: b.events });
      return json(201, { id });
    }
    if (m[3] && method === 'DELETE') return repo.hooks.delete(Number(m[3])) ? json(204, null) : json(404, { message: 'Not Found' });
    return json(404, { message: 'Not Found' });
  };
  return { s, fetchFn, api: 'https://api.github.test', web: 'https://github.test' };
}
