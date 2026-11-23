// tubd's HTTP API and dashboard. Two kinds of caller:
//
//   agents   Authorization: Bearer <instance API key>
//   owner    the dashboard's session cookie, after signing in
//
// A request with a cookie (or none) that changes anything must carry
// `x-tubd-csrf: 1`. Browsers won't add a custom header cross-origin without a
// CORS preflight, which tubd never grants, so a page on another origin (a tub
// on a sibling subdomain counts as same-site, so SameSite alone is not enough)
// can't act as the owner.
//
// Open:
//   GET    /health
//   GET    /, /app.js, ...                dashboard files
//   GET    /v1/setup                      {needed, methods, shebang}: whether an owner exists, how they sign in
//   POST   /v1/setup                      {username, password} creates the owner, signs in (no owner yet only)
//   POST   /v1/session                    {username, password} signs in
//   GET    /v1/owner/shebang/start        ?mode=setup|login|link&origin= -> 302 to sherlock (link: owner only)
//   GET    /v1/owner/shebang/callback     sherlock's answer -> 302 back to the dashboard, signed in
//   GET    /v1/downloads/:token           one-time export download
//   GET    /v1/services/callback          shebang services' answer to Connect -> 302 back to Settings
// Agents or owner:
//   GET    /v1/session                    who is calling
//   GET    /v1/instance                   version, host address, port range
//   GET    /v1/tubs                       list tubs with service states
//   GET    /v1/tubs/:name                 one tub
//   PUT    /v1/tubs/:name                 deploy a tub zip (body); header x-tub-passphrase if encrypted
//   POST   /v1/tubs/:name/start|stop
//   POST   /v1/tubs/:name/export          JSON {offline?, passphrase?, download?} -> the zip, or {url} with download
//   GET    /v1/tubs/:name/logs?service=&tail=
//   DELETE /v1/tubs/:name?confirm=:name   deletes the tub and its data
//   PUT    /v1/tubs/:name/domain          {label?} public address https://<label>.<domain>
//   DELETE /v1/tubs/:name/domain          takes the public address down
//   GET    /v1/tunnel                     public address setup (Cloudflare Tunnel) and its health
//   GET    /v1/auth-providers             sign-in providers tubs can use, the default, how to wire each
//   GET    /v1/activity?after=            receipts: every change, by the owner or an agent, newest first
//   GET    /v1/services                   shebang services (MQTT, TURN): connected?, the account's tier, how tubs use them
// Owner only:
//   DELETE /v1/session                    signs out
//   POST   /v1/owner/password             {current, next}; signs out other sessions (no current when there is no password yet)
//   POST   /v1/owner/shebang/unlink       stops the shebang account signing in (needs a password)
//   GET    /v1/api-key                    {key}
//   POST   /v1/api-key/rotate             {key}; the old key stops working
//   POST   /v1/tunnel/login               Connect Cloudflare: -> status with login.url to open; turns on by itself
//   POST   /v1/tunnel/connect             {returnTo} -> {url}: OAuth sign-in (only with a registered client)
//   POST   /v1/tunnel/connect/finish      {code, state} from Cloudflare -> {zones} to pick from
//   PUT    /v1/tunnel                     {domain, token?} turns public addresses on (no token: the Cloudflare sign-in)
//   DELETE /v1/tunnel                     takes every public address down and deletes the tunnel
//   PUT    /v1/auth-providers             {enabled, default, clerk?, auth0?} connects sign-in providers
//   POST   /v1/auth-providers/auth0/connect  starts Connect Auth0 -> {state, url, code}
//   GET    /v1/auth-providers/auth0/connect  {state: waiting|connected|failed, error?}
//   POST   /v1/tubs/:name/clerk-claim     {claimed, claimUrl?}: takes the tub's Clerk app into the owner's account
//   POST   /v1/onboarding                 marks the first-run steps done
//   POST   /v1/services/connect           {origin} -> {url}: connect shebang services with the owner's shebang account
//   DELETE /v1/services                   disconnects (tubs' apps keep working)
import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassphraseError, tempDir } from './archive.ts';
import { describe, type Activity } from './activity.ts';
import { AuthError, SESSION_DAYS, type Auth } from './auth.ts';
import { CloudflareError } from './cloudflare.ts';
import type { Downloads } from './downloads.ts';
import type { Onboarding } from './onboarding.ts';
import { CALLBACK_PATH, shebangOriginAllowed, type OwnerShebang, type ShebangMode } from './owner-shebang.ts';
import { SERVICES_CALLBACK, type ShebangServices } from './shebang-services.ts';
import { TubError, type TubStore } from './store.ts';
import type { WebAssets } from './web.ts';

const MAX_UPLOAD = 4 * 1024 ** 3;
const COOKIE = 'tubd_session';

export type Store = Pick<
  TubStore,
  | 'list' | 'get' | 'deploy' | 'export' | 'start' | 'stop' | 'logs' | 'remove'
  | 'setDomain' | 'clearDomain' | 'tunnelStatus' | 'enableTunnel' | 'disableTunnel'
  | 'authProviders' | 'updateAuthProviders' | 'tunnelConnect' | 'tunnelConnectFinish' | 'tunnelLogin'
  | 'auth0Connect' | 'auth0ConnectStatus' | 'clerkClaim'
>;

export interface Instance {
  version: string;
  hostAddress: string;
  portRange: readonly [number, number];
}

export interface HandlerDeps {
  store: Store;
  auth: Auth;
  web: WebAssets;
  downloads: Downloads;
  instance: Instance;
  onboarding: Pick<Onboarding, 'done' | 'finish'>;
  /**
   * The address of the proxy whose CF-Connecting-IP header names the real
   * client (cloudflared, when the dashboard is published). Sign-in lockouts
   * count per client, so without it every visitor would share one address.
   */
  trustedProxy?: () => Promise<string | undefined>;
  /** Receipts for every change. */
  activity?: Pick<Activity, 'add' | 'since'>;
  /** Sign in with shebang for the owner; without it, only a password. */
  shebang?: Pick<OwnerShebang, 'start' | 'finish'>;
  /** Shebang services (MQTT, TURN) for tubs; without it tubs can't ask for them. */
  services?: Pick<ShebangServices, 'status' | 'start' | 'finish' | 'disconnect'>;
}

type Caller = { kind: 'key' } | { kind: 'owner'; session: string };

export function createHandler(deps: HandlerDeps) {
  const { activity } = deps;
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://tubd');
    const p = url.pathname;
    const method = req.method ?? 'GET';
    const what = method !== 'GET' && method !== 'HEAD' ? describe(method, p) : undefined;
    const began = Date.now();
    const ctx: { actor?: 'owner' | 'agent'; error?: string } = {};
    try {
      await handle(req, res, url, p, method, deps, ctx);
    } finally {
      // A receipt for every change someone was allowed to attempt.
      if (what && activity && ctx.actor) {
        const ok = res.statusCode < 400;
        await activity.add({ actor: ctx.actor, ...what, ok, ...(ok ? {} : { error: ctx.error ?? `HTTP ${res.statusCode}` }), ms: Date.now() - began });
      }
    }
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  p: string,
  method: string,
  { store, auth, web, downloads, instance, onboarding, trustedProxy, activity, shebang, services }: HandlerDeps,
  ctx: { actor?: 'owner' | 'agent'; error?: string },
): Promise<void> {
    try {
      if (p === '/health') return send(res, 200, { ok: true });
      if (method === 'GET' && !p.startsWith('/v1/') && web.serve(p, res)) return;

      const caller = identify(req, auth);
      if (caller === 'bad-key') return send(res, 401, { error: 'unauthorized' });
      if (method !== 'GET' && method !== 'HEAD' && caller?.kind !== 'key' && req.headers['x-tubd-csrf'] !== '1') {
        return send(res, 403, { error: 'missing x-tubd-csrf header' });
      }
      const client = await clientAddress(req, trustedProxy);
      const viaProxy = client !== (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      if (caller) ctx.actor = caller.kind === 'key' ? 'agent' : 'owner';

      // --- open routes -------------------------------------------------------
      if (p === '/v1/setup' && method === 'GET') {
        return send(res, 200, { needed: auth.needsSetup, methods: auth.methods, shebang: !!shebang });
      }
      if (p === '/v1/setup' && method === 'POST') {
        // The tunnel only exists once there is an owner, but never let the internet claim an instance.
        if (viaProxy) return send(res, 403, { error: 'create the owner from your own network' });
        const b = await readJson(req);
        const session = await auth.setup(str(b.username), str(b.password));
        ctx.actor = 'owner';
        setCookie(req, res, session, SESSION_DAYS * 86_400);
        return send(res, 200, { username: auth.username });
      }
      if (p === '/v1/owner/shebang/start' && method === 'GET') {
        const mode = (url.searchParams.get('mode') ?? 'login') as ShebangMode;
        const origin = url.searchParams.get('origin') ?? '';
        if (!shebang) return send(res, 501, { error: 'Sign in with shebang is not set up on this instance' });
        if (!['setup', 'login', 'link'].includes(mode)) return send(res, 400, { error: 'mode is setup, login or link' });
        // Only send people back to the address they came from.
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          // checked below
        }
        if (!host || host !== req.headers.host) return send(res, 400, { error: 'origin must be the dashboard address this request came to' });
        if (mode === 'setup' && (!auth.needsSetup || viaProxy)) return backTo(res, '/', 'this instance already has an owner');
        if (mode === 'link' && caller?.kind !== 'owner') return send(res, 403, { error: 'sign in first' });
        try {
          const { url: to, browser } = await shebang.start(origin, mode);
          res.setHeader('set-cookie', shebangCookie(req, browser, 600));
          res.writeHead(302, { location: to, 'cache-control': 'no-store' });
          return void res.end();
        } catch (err) {
          return backTo(res, mode === 'link' ? '/#/settings' : '/', (err as Error).message);
        }
      }
      if (p === CALLBACK_PATH && method === 'GET') {
        if (!shebang) return send(res, 501, { error: 'Sign in with shebang is not set up on this instance' });
        res.setHeader('set-cookie', shebangCookie(req, '', 0));
        let mode: ShebangMode = 'login';
        try {
          if (url.searchParams.get('error')) {
            throw new TubError(400, url.searchParams.get('error_description') || (url.searchParams.get('error') === 'access_denied' ? 'you declined in sherlock' : url.searchParams.get('error')!));
          }
          const done = await shebang.finish(url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '', cookie(req, 'tubd_shebang'));
          mode = done.mode;
          const started = Date.now();
          if (mode === 'link') {
            await auth.linkShebang(done.who);
            await activity?.add({ actor: 'owner', summary: `Linked shebang account ${done.who.email ?? done.who.sub}`, ok: true, ms: Date.now() - started });
            return backTo(res, '/#/settings');
          }
          if (mode === 'setup' && viaProxy) throw new TubError(403, 'create the owner from your own network');
          const session = mode === 'setup' ? await auth.setupShebang(done.who) : await auth.loginShebang(client, done.who);
          if (mode === 'setup') await activity?.add({ actor: 'owner', summary: `Created the owner account (shebang: ${done.who.email ?? done.who.sub})`, ok: true, ms: Date.now() - started });
          res.setHeader('set-cookie', [shebangCookie(req, '', 0), sessionCookie(req, session, SESSION_DAYS * 86_400)]);
          return backTo(res, '/#/');
        } catch (err) {
          if (!(err instanceof TubError || err instanceof AuthError)) console.error(err);
          return backTo(res, mode === 'link' ? '/#/settings' : '/', (err as Error).message);
        }
      }
      if (p === SERVICES_CALLBACK && method === 'GET') {
        if (!services) return send(res, 501, { error: 'shebang services are not set up on this instance' });
        res.setHeader('set-cookie', servicesCookie(req, '', 0));
        try {
          if (url.searchParams.get('error')) throw new TubError(400, url.searchParams.get('error') === 'access_denied' ? 'you cancelled connecting shebang services' : url.searchParams.get('error')!);
          const started = Date.now();
          const done = await services.finish(url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '', cookie(req, 'tubd_services'));
          await activity?.add({ actor: 'owner', summary: `Connected shebang services (${done.email ?? 'shebang account'})`, ok: true, ms: Date.now() - started });
          return backTo(res, '/#/settings');
        } catch (err) {
          if (!(err instanceof TubError)) console.error(err);
          return backTo(res, '/#/settings', (err as Error).message);
        }
      }
      if (p === '/v1/session' && method === 'POST') {
        const b = await readJson(req);
        const session = await auth.login(client, str(b.username), str(b.password));
        setCookie(req, res, session, SESSION_DAYS * 86_400);
        return send(res, 200, { username: auth.username });
      }
      const dl = /^\/v1\/downloads\/([A-Za-z0-9_-]+)$/.exec(p);
      if (dl && method === 'GET') {
        const item = downloads.take(dl[1]);
        if (!item) return send(res, 404, { error: 'this download link has been used or has expired' });
        try {
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="${item.filename}"`,
            'cache-control': 'no-store',
          });
          await pipeline(createReadStream(item.file), res);
        } finally {
          await rm(item.file, { force: true });
        }
        return;
      }

      if (!caller) return send(res, 401, { error: 'unauthorized' });

      // --- agents or owner ---------------------------------------------------
      if (p === '/v1/session' && method === 'GET') {
        return send(
          res,
          200,
          caller.kind === 'owner' ? { kind: 'owner', username: auth.username, methods: auth.methods, shebangEmail: auth.shebangEmail } : { kind: 'key' },
        );
      }
      if (p === '/v1/activity' && method === 'GET') {
        return send(res, 200, activity?.since(Number(url.searchParams.get('after')) || 0) ?? []);
      }
      if (p === '/v1/instance' && method === 'GET') return send(res, 200, { ...instance, onboarded: onboarding.done });
      if (p === '/v1/auth-providers' && method === 'GET') return send(res, 200, await store.authProviders());
      if (p === '/v1/tubs' && method === 'GET') return send(res, 200, await store.list());
      if (p === '/v1/tunnel' && method === 'GET') return send(res, 200, await store.tunnelStatus());
      if (p === '/v1/services' && method === 'GET') {
        if (!services) return send(res, 501, { error: 'shebang services are not set up on this instance' });
        return send(res, 200, await services.status());
      }

      const m = /^\/v1\/tubs\/([^/]+)(?:\/(start|stop|export|logs|domain))?$/.exec(p);
      if (m) return await tubRoute(req, res, url, method, m[1], m[2], store, downloads);
      const claim = /^\/v1\/tubs\/([^/]+)\/clerk-claim$/.exec(p);

      // --- owner only --------------------------------------------------------
      const ownerRoute =
        (p === '/v1/session' && method === 'DELETE') ||
        (p === '/v1/owner/password' && method === 'POST') ||
        (p === '/v1/owner/shebang/unlink' && method === 'POST') ||
        (p === '/v1/api-key' && method === 'GET') ||
        (p === '/v1/api-key/rotate' && method === 'POST') ||
        (p === '/v1/tunnel' && (method === 'PUT' || method === 'DELETE')) ||
        ((p === '/v1/tunnel/connect' || p === '/v1/tunnel/connect/finish' || p === '/v1/tunnel/login') && method === 'POST') ||
        (p === '/v1/auth-providers' && method === 'PUT') ||
        (p === '/v1/auth-providers/auth0/connect' && (method === 'POST' || method === 'GET')) ||
        (claim !== null && method === 'POST') ||
        (p === '/v1/onboarding' && method === 'POST') ||
        (p === '/v1/services/connect' && method === 'POST') ||
        (p === '/v1/services' && method === 'DELETE');
      if (!ownerRoute) return send(res, 404, { error: 'not_found' });
      if (caller.kind !== 'owner') return send(res, 403, { error: 'only the signed-in owner can do this' });

      if (p === '/v1/session') {
        await auth.logout(caller.session);
        setCookie(req, res, '', 0);
        return send(res, 200, { signedOut: true });
      }
      if (p === '/v1/owner/password') {
        const b = await readJson(req);
        await auth.changePassword(str(b.current), str(b.next), caller.session);
        return send(res, 200, { changed: true });
      }
      if (p === '/v1/api-key') return send(res, 200, { key: auth.apiKey });
      if (p === '/v1/owner/shebang/unlink') return send(res, 200, (await auth.unlinkShebang(), { methods: auth.methods }));
      if (p === '/v1/tunnel' && method === 'PUT') {
        const b = await readJson(req);
        return send(res, 200, await store.enableTunnel(str(b.domain), str(b.token) || undefined));
      }
      if (p === '/v1/tunnel/login') return send(res, 200, await store.tunnelLogin());
      if (p === '/v1/tunnel/connect') return send(res, 200, store.tunnelConnect(str((await readJson(req)).returnTo)));
      if (p === '/v1/tunnel/connect/finish') {
        const b = await readJson(req);
        return send(res, 200, await store.tunnelConnectFinish(str(b.code), str(b.state)));
      }
      if (p === '/v1/auth-providers/auth0/connect') {
        return send(res, 200, method === 'POST' ? await store.auth0Connect() : store.auth0ConnectStatus());
      }
      if (claim) return send(res, 200, await store.clerkClaim(claim[1]));
      if (p === '/v1/tunnel') return send(res, 200, await store.disableTunnel());
      if (p === '/v1/auth-providers') {
        const b = await readJson(req);
        return send(res, 200, await store.updateAuthProviders({
          default: typeof b.default === 'string' ? b.default : undefined,
          enabled: Array.isArray(b.enabled) ? b.enabled.filter((x): x is string => typeof x === 'string') : undefined,
          clerk: isObj(b.clerk)
            ? { publishableKey: str(b.clerk.publishableKey), secretKey: str(b.clerk.secretKey), shared: typeof b.clerk.shared === 'boolean' ? b.clerk.shared : undefined }
            : undefined,
          auth0: isObj(b.auth0) ? { domain: str(b.auth0.domain), clientId: str(b.auth0.clientId), clientSecret: str(b.auth0.clientSecret) } : undefined,
        }));
      }
      if (p === '/v1/onboarding') return send(res, 200, (await onboarding.finish(), { onboarded: true }));
      if (p.startsWith('/v1/services')) {
        if (!services) return send(res, 501, { error: 'shebang services are not set up on this instance' });
        if (method === 'DELETE') return send(res, 200, (await services.disconnect(), { connected: false }));
        const origin = str((await readJson(req)).origin);
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          // checked below
        }
        if (!host || host !== req.headers.host) return send(res, 400, { error: 'origin must be the dashboard address this request came to' });
        if (!shebangOriginAllowed(origin)) {
          return send(res, 400, { error: `connecting needs the dashboard on https or http://localhost; ${origin} is neither. Use the Tailscale https address or the public address.` });
        }
        const { url: to, browser } = services.start(origin);
        res.setHeader('set-cookie', servicesCookie(req, browser, 600));
        return send(res, 200, { url: to });
      }
      return send(res, 200, { key: await auth.rotateKey() });
    } catch (err) {
      if (res.headersSent) return void res.destroy(err as Error);
      ctx.error = (err as Error).message;
      if (err instanceof TubError) return send(res, err.status, { error: err.message, issues: err.issues });
      if (err instanceof AuthError) {
        if (err.retryAfter) res.setHeader('retry-after', String(err.retryAfter));
        return send(res, err.status, { error: err.message });
      }
      if (err instanceof PassphraseError) return send(res, 400, { error: err.message });
      if (err instanceof CloudflareError) return send(res, 502, { error: err.message });
      console.error(err);
      return send(res, 500, { error: (err as Error).message });
    }
}

/** Back to the dashboard, with an error for it to show if there is one. */
function backTo(res: ServerResponse, where: string, error?: string): void {
  const [pathPart, hash] = where.split('#');
  const loc = (pathPart || '/') + (error ? `?error=${encodeURIComponent(error)}` : '') + (hash ? `#${hash}` : '');
  res.writeHead(302, { location: loc, 'cache-control': 'no-store' });
  res.end();
}

/** Ties a Sign in with shebang flow to the browser that started it; Lax so it survives the redirect back. */
function servicesCookie(req: IncomingMessage, value: string, maxAge: number): string {
  const parts = [`tubd_services=${value}`, `Path=${SERVICES_CALLBACK}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function shebangCookie(req: IncomingMessage, value: string, maxAge: number): string {
  const parts = [`tubd_shebang=${value}`, 'Path=/v1/owner/shebang', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

async function tubRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  name: string,
  action: string | undefined,
  store: Store,
  downloads: Downloads,
): Promise<void> {
  if (!action && method === 'GET') return send(res, 200, await store.get(name));
  if (!action && method === 'PUT') {
    const dir = await tempDir('tubd-upload-');
    try {
      const zip = path.join(dir, 'upload.zip');
      await receive(req, zip);
      return send(res, 200, await store.deploy(name, zip, header(req, 'x-tub-passphrase')));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (!action && method === 'DELETE') {
    if (url.searchParams.get('confirm') !== name) {
      return send(res, 400, { error: 'confirm_required', message: `add ?confirm=${name} to delete this tub and all its data` });
    }
    await store.remove(name);
    return send(res, 200, { removed: name });
  }
  if (action === 'domain' && method === 'PUT') {
    const b = await readJson(req);
    return send(res, 200, await store.setDomain(name, str(b.label) || undefined));
  }
  if (action === 'domain' && method === 'DELETE') return send(res, 200, await store.clearDomain(name));
  if (action === 'start' && method === 'POST') return send(res, 200, (await store.start(name), { started: name }));
  if (action === 'stop' && method === 'POST') return send(res, 200, (await store.stop(name), { stopped: name }));
  if (action === 'logs' && method === 'GET') {
    const tail = Math.min(Number(url.searchParams.get('tail') ?? 200) || 200, 5000);
    const text = await store.logs(name, url.searchParams.get('service') || undefined, tail);
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return void res.end(text);
  }
  if (action === 'export' && method === 'POST') {
    const b = await readJson(req);
    const file = await store.export(name, { offline: b.offline === true, passphrase: str(b.passphrase) || undefined });
    const filename = `${name}.tub.zip`;
    if (b.download === true) {
      return send(res, 200, { url: `/v1/downloads/${downloads.add(file, filename)}`, filename });
    }
    try {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${filename}"` });
      await pipeline(createReadStream(file), res);
    } finally {
      await rm(file, { force: true });
    }
    return;
  }
  return send(res, 405, { error: 'method_not_allowed' });
}

/** The caller, `undefined` if anonymous, or 'bad-key' for a wrong bearer token. */
function identify(req: IncomingMessage, auth: Auth): Caller | 'bad-key' | undefined {
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (bearer) return auth.checkKey(bearer[1]) ? { kind: 'key' } : 'bad-key';
  const session = cookie(req, COOKIE);
  if (session && auth.checkSession(session)) return { kind: 'owner', session };
  return undefined;
}

async function clientAddress(req: IncomingMessage, trustedProxy?: () => Promise<string | undefined>): Promise<string> {
  const remote = (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
  const forwarded = header(req, 'cf-connecting-ip');
  if (forwarded && trustedProxy && remote === (await trustedProxy().catch(() => undefined))) return forwarded;
  return remote;
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

function setCookie(req: IncomingMessage, res: ServerResponse, value: string, maxAge: number): void {
  res.setHeader('set-cookie', sessionCookie(req, value, maxAge));
}

function sessionCookie(req: IncomingMessage, value: string, maxAge: number): string {
  // Secure only over HTTPS (directly or through a proxy that says so): on a
  // LAN-only instance over plain HTTP a Secure cookie would never be sent.
  const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function isHttps(req: IncomingMessage): boolean {
  return req.headers['x-forwarded-proto'] === 'https' || 'encrypted' in req.socket;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v || undefined;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body) + '\n');
}

async function receive(req: IncomingMessage, file: string): Promise<void> {
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_UPLOAD) req.destroy(new TubError(413, 'upload too large'));
  });
  await pipeline(req, createWriteStream(file));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64 * 1024) throw new TubError(413, 'body too large');
  }
  if (!text.trim()) return {};
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new TubError(400, 'body must be JSON');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TubError(400, 'body must be a JSON object');
  return v as Record<string, unknown>;
}
