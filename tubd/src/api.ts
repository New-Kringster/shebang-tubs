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
//   GET    /v1/setup                      {needed}
//   POST   /v1/setup                      {code, username, password} creates the owner, signs in
//   POST   /v1/session                    {username, password} signs in
//   GET    /v1/downloads/:token           one-time export download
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
// Owner only:
//   DELETE /v1/session                    signs out
//   POST   /v1/owner/password             {current, next}; signs out other sessions
//   GET    /v1/api-key                    {key}
//   POST   /v1/api-key/rotate             {key}; the old key stops working
import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassphraseError, tempDir } from './archive.ts';
import { AuthError, SESSION_DAYS, type Auth } from './auth.ts';
import type { Downloads } from './downloads.ts';
import { TubError, type TubStore } from './store.ts';
import type { WebAssets } from './web.ts';

const MAX_UPLOAD = 4 * 1024 ** 3;
const COOKIE = 'tubd_session';

export type Store = Pick<TubStore, 'list' | 'get' | 'deploy' | 'export' | 'start' | 'stop' | 'logs' | 'remove'>;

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
}

type Caller = { kind: 'key' } | { kind: 'owner'; session: string };

export function createHandler({ store, auth, web, downloads, instance }: HandlerDeps) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://tubd');
    const p = url.pathname;
    const method = req.method ?? 'GET';
    try {
      if (p === '/health') return send(res, 200, { ok: true });
      if (method === 'GET' && !p.startsWith('/v1/') && web.serve(p, res)) return;

      const caller = identify(req, auth);
      if (caller === 'bad-key') return send(res, 401, { error: 'unauthorized' });
      if (method !== 'GET' && method !== 'HEAD' && caller?.kind !== 'key' && req.headers['x-tubd-csrf'] !== '1') {
        return send(res, 403, { error: 'missing x-tubd-csrf header' });
      }
      const client = req.socket.remoteAddress ?? 'unknown';

      // --- open routes -------------------------------------------------------
      if (p === '/v1/setup' && method === 'GET') return send(res, 200, { needed: auth.needsSetup });
      if (p === '/v1/setup' && method === 'POST') {
        const b = await readJson(req);
        const session = await auth.setup(client, str(b.code), str(b.username), str(b.password));
        setCookie(req, res, session, SESSION_DAYS * 86_400);
        return send(res, 200, { username: auth.username });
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
        return send(res, 200, caller.kind === 'owner' ? { kind: 'owner', username: auth.username } : { kind: 'key' });
      }
      if (p === '/v1/instance' && method === 'GET') return send(res, 200, instance);
      if (p === '/v1/tubs' && method === 'GET') return send(res, 200, await store.list());

      const m = /^\/v1\/tubs\/([^/]+)(?:\/(start|stop|export|logs))?$/.exec(p);
      if (m) return await tubRoute(req, res, url, method, m[1], m[2], store, downloads);

      // --- owner only --------------------------------------------------------
      const ownerRoute =
        (p === '/v1/session' && method === 'DELETE') ||
        (p === '/v1/owner/password' && method === 'POST') ||
        (p === '/v1/api-key' && method === 'GET') ||
        (p === '/v1/api-key/rotate' && method === 'POST');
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
      return send(res, 200, { key: await auth.rotateKey() });
    } catch (err) {
      if (res.headersSent) return res.destroy(err as Error);
      if (err instanceof TubError) return send(res, err.status, { error: err.message, issues: err.issues });
      if (err instanceof AuthError) {
        if (err.retryAfter) res.setHeader('retry-after', String(err.retryAfter));
        return send(res, err.status, { error: err.message });
      }
      if (err instanceof PassphraseError) return send(res, 400, { error: err.message });
      console.error(err);
      return send(res, 500, { error: (err as Error).message });
    }
  };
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

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

function setCookie(req: IncomingMessage, res: ServerResponse, value: string, maxAge: number): void {
  // Secure only over HTTPS (directly or through a proxy that says so): on a
  // LAN-only instance over plain HTTP a Secure cookie would never be sent.
  const https = req.headers['x-forwarded-proto'] === 'https' || 'encrypted' in req.socket;
  const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (https) parts.push('Secure');
  res.setHeader('set-cookie', parts.join('; '));
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v || undefined;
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
