// The HTTP layer with a stub store: who may call what, the CSRF header,
// cookies, dashboard files and one-time downloads. tubd's real store is
// covered by test/e2e.sh.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHandler, type Store } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { TubError } from '../src/store.ts';
import { WebAssets } from '../src/web.ts';

const PW = 'owner password 1';
const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

describe('api', () => {
  let dir: string;
  let base: string;
  let server: http.Server;
  let auth: Auth;
  let cookie = '';
  const calls: string[] = [];

  const store: Store = {
    list: async () => [{ name: 'notes', port: 20000, createdAt: '2026-11-13T00:00:00Z', services: [] }],
    get: async (name) => {
      if (name !== 'notes') throw new TubError(404, `no tub named ${name}`);
      return { name, createdAt: '', services: [] };
    },
    deploy: async (name) => (calls.push(`deploy ${name}`), { name, created: true, warnings: [], built: [] }),
    export: async (name) => {
      const f = path.join(dir, `${name}-${Date.now()}.zip`);
      await writeFile(f, 'PK fake zip');
      return f;
    },
    start: async (name) => void calls.push(`start ${name}`),
    stop: async (name) => void calls.push(`stop ${name}`),
    logs: async () => 'log line\n',
    remove: async (name) => void calls.push(`remove ${name}`),
    setDomain: async (name, label) => (calls.push(`domain ${name} ${label ?? '-'}`), { name, createdAt: '', services: [], domain: `${label ?? name}.example.com` }),
    clearDomain: async (name) => (calls.push(`private ${name}`), { name, createdAt: '', services: [] }),
    tunnelStatus: async () => ({ enabled: false, connect: true }),
    enableTunnel: async (domain, token) => (calls.push(`tunnel on ${domain} ${token ?? 'sign-in'}`), { enabled: true, connect: true, domain }),
    disableTunnel: async () => (calls.push('tunnel off'), { enabled: false, connect: true }),
    tunnelLogin: async () => (calls.push('login'), { enabled: false, connect: false, login: { state: 'waiting', url: 'https://dash.cloudflare.com/argotunnel?x' } }),
    tunnelConnect: (returnTo) => (calls.push(`connect ${returnTo}`), { url: 'https://dash.cloudflare.com/oauth2/auth?x' }),
    tunnelConnectFinish: async (code, state) => (calls.push(`finish ${code} ${state}`), { zones: ['example.com'] }),
    auth0Connect: async () => (calls.push('auth0 connect'), { state: 'waiting', url: 'https://auth0.auth0.com/activate?user_code=A', code: 'A' }),
    auth0ConnectStatus: () => ({ state: 'waiting' }),
    clerkClaim: async (name) => (calls.push(`claim ${name}`), { claimed: false, claimUrl: 'https://dashboard.clerk.com/apps/claim?token=t' }),
    authProviders: async () => ({ default: 'sherlock', providers: [], usedBy: {} }),
    updateAuthProviders: async (u) => (calls.push(`providers ${u.enabled?.join(',')} default ${u.default} clerk ${u.clerk?.secretKey ?? '-'}`), { default: 'sherlock', providers: [], usedBy: {} }),
  };
  let onboarded = false;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-api-'));
    auth = new Auth(dir);
    await auth.init();
    const handler = createHandler({
      store,
      auth,
      web: await WebAssets.load(webDir),
      downloads: new Downloads(),
      instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
      onboarding: { get done() { return onboarded; }, finish: async () => void (onboarded = true) },
    });
    server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const req = (method: string, p: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) =>
    fetch(base + p, {
      method,
      headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  const key = () => ({ authorization: `Bearer ${auth.apiKey}` });
  const owner = (csrf = true) => ({ cookie, ...(csrf ? { 'x-tubd-csrf': '1' } : {}) });

  it('serves the dashboard with a strict content security policy', async () => {
    const r = await req('GET', '/');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /text\/html/);
    assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(await r.text(), /<script type="module" src="\/app.js">/);
    assert.equal((await req('GET', '/app.js')).status, 200);
    assert.equal((await req('GET', '/tsconfig.json')).status, 401, 'only dashboard file types are served');
  });

  it('every form pattern compiles the way browsers compile it (v flag)', async () => {
    const src = await readFile(path.join(webDir, 'app.js'), 'utf8');
    const patterns = [...src.matchAll(/pattern: '((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\\\/g, '\\'));
    assert.ok(patterns.length >= 3);
    for (const p of patterns) assert.doesNotThrow(() => new RegExp(`^(?:${p})$`, 'v'), p);
  });

  it('refuses anonymous and wrong-key calls', async () => {
    assert.equal((await req('GET', '/v1/tubs')).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: { authorization: 'Bearer tubd_wrong' } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: key() })).status, 200);
  });

  it('agents need no CSRF header, but cannot use owner-only routes', async () => {
    assert.equal((await req('POST', '/v1/tubs/notes/start', { headers: key() })).status, 200);
    assert.deepEqual(calls.splice(0), ['start notes']);
    assert.equal((await req('GET', '/v1/api-key', { headers: key() })).status, 403);
    assert.equal((await req('POST', '/v1/api-key/rotate', { headers: key() })).status, 403);
  });

  it('setup needs the CSRF header, then signs the owner in', async () => {
    assert.deepEqual(await (await req('GET', '/v1/setup')).json(), { needed: true, methods: { password: false, sherlock: false }, shebang: false });
    const body = { username: 'braven', password: PW };
    assert.equal((await req('POST', '/v1/setup', { body })).status, 403, 'no CSRF header');
    const r = await req('POST', '/v1/setup', { body, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(r.status, 200);
    const set = r.headers.get('set-cookie') ?? '';
    assert.match(set, /^tubd_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    cookie = set.split(';')[0];
    assert.deepEqual(await (await req('GET', '/v1/setup')).json(), { needed: false, methods: { password: true, sherlock: false }, shebang: false });
    assert.equal((await req('POST', '/v1/setup', { body, headers: { 'x-tubd-csrf': '1' } })).status, 409);
  });

  it('the owner session works, and changes need the CSRF header', async () => {
    assert.deepEqual(await (await req('GET', '/v1/session', { headers: owner(false) })).json(), { kind: 'owner', username: 'braven', methods: { password: true, sherlock: false } });
    assert.equal((await req('GET', '/v1/tubs', { headers: owner(false) })).status, 200, 'reads need no header');
    assert.equal((await req('POST', '/v1/tubs/notes/stop', { headers: owner(false) })).status, 403);
    assert.equal((await req('DELETE', '/v1/tubs/notes?confirm=notes', { headers: owner(false) })).status, 403);
    assert.deepEqual(calls, []);
    assert.equal((await req('POST', '/v1/tubs/notes/stop', { headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['stop notes']);
  });

  it('the owner can read and rotate the API key', async () => {
    const { key: k1 } = await (await req('GET', '/v1/api-key', { headers: owner() })).json();
    assert.equal(k1, auth.apiKey);
    const { key: k2 } = await (await req('POST', '/v1/api-key/rotate', { headers: owner() })).json();
    assert.notEqual(k2, k1);
    assert.equal((await req('GET', '/v1/tubs', { headers: { authorization: `Bearer ${k1}` } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: { authorization: `Bearer ${k2}` } })).status, 200);
  });

  it('export with download gives a one-time link that needs no auth', async () => {
    const r = await req('POST', '/v1/tubs/notes/export', { body: { download: true }, headers: owner() });
    const { url, filename } = await r.json();
    assert.equal(filename, 'notes.tub.zip');
    assert.match(url, /^\/v1\/downloads\/[A-Za-z0-9_-]+$/);
    const d = await req('GET', url);
    assert.equal(d.status, 200);
    assert.match(d.headers.get('content-disposition') ?? '', /attachment; filename="notes.tub.zip"/);
    assert.equal(await d.text(), 'PK fake zip');
    assert.equal((await req('GET', url)).status, 404, 'a link works once');
  });

  it('a one-time download file is deleted after it is fetched', async () => {
    const downloads = new Downloads();
    const f = path.join(dir, 'x.zip');
    await writeFile(f, 'x');
    const token = downloads.add(f, 'x.zip');
    assert.equal(downloads.take(token)?.file, f);
    assert.equal(downloads.take(token), undefined);
    await stat(f); // the caller deletes it, not take()
  });

  it('expired download links delete their file', async () => {
    const downloads = new Downloads(20);
    const f = path.join(dir, 'y.zip');
    await writeFile(f, 'y');
    const token = downloads.add(f, 'y.zip');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(downloads.take(token), undefined);
    await assert.rejects(stat(f), { code: 'ENOENT' });
  });

  it('wrong passwords are refused and signing out ends the session', async () => {
    const bad = await req('POST', '/v1/session', { body: { username: 'braven', password: 'nope nope nope' }, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(bad.status, 401);
    const ok = await req('POST', '/v1/session', { body: { username: 'braven', password: PW }, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(ok.status, 200);
    const second = (ok.headers.get('set-cookie') ?? '').split(';')[0];
    const out = await req('DELETE', '/v1/session', { headers: { cookie: second, 'x-tubd-csrf': '1' } });
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal((await req('GET', '/v1/tubs', { headers: { cookie: second } })).status, 401);
    assert.equal((await req('GET', '/v1/tubs', { headers: { cookie } })).status, 200, 'the first session is unaffected');
  });

  it('agents can publish tubs, but only the owner can set up the tunnel', async () => {
    assert.deepEqual(await (await req('GET', '/v1/tunnel', { headers: key() })).json(), { enabled: false, connect: true });
    const r = await req('PUT', '/v1/tubs/notes/domain', { body: { label: 'my-notes' }, headers: key() });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).domain, 'my-notes.example.com');
    assert.equal((await req('DELETE', '/v1/tubs/notes/domain', { headers: key() })).status, 200);
    const body = { domain: 'example.com', token: 'cf-token' };
    assert.equal((await req('PUT', '/v1/tunnel', { body, headers: key() })).status, 403);
    assert.equal((await req('DELETE', '/v1/tunnel', { headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/tunnel', { body, headers: owner(false) })).status, 403, 'no CSRF header');
    assert.equal((await req('PUT', '/v1/tunnel', { body, headers: owner() })).status, 200);
    assert.equal((await req('DELETE', '/v1/tunnel', { headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0), ['domain notes my-notes', 'private notes', 'tunnel on example.com cf-token', 'tunnel off']);
  });

  it('only the owner signs in to Cloudflare and Auth0, or claims a Clerk app', async () => {
    const routes: [string, string, unknown?][] = [
      ['POST', '/v1/tunnel/login'],
      ['POST', '/v1/tunnel/connect', { returnTo: 'http://192.168.1.5:7070' }],
      ['POST', '/v1/tunnel/connect/finish', { code: 'c', state: 's' }],
      ['POST', '/v1/auth-providers/auth0/connect'],
      ['GET', '/v1/auth-providers/auth0/connect'],
      ['POST', '/v1/tubs/notes/clerk-claim'],
    ];
    for (const [method, p, body] of routes) {
      assert.equal((await req(method, p, { body, headers: key() })).status, 403, `${method} ${p} with the API key`);
      if (method !== 'GET') assert.equal((await req(method, p, { body, headers: owner(false) })).status, 403, `${method} ${p} without CSRF`);
    }
    assert.equal(calls.length, 0);
    const res = await Promise.all(routes.map(([method, p, body]) => req(method, p, { body, headers: owner() }).then((r) => r.json())));
    assert.equal(res[0].login.url, 'https://dash.cloudflare.com/argotunnel?x');
    assert.deepEqual(res[2], { zones: ['example.com'] });
    assert.equal(res[5].claimUrl, 'https://dashboard.clerk.com/apps/claim?token=t');
    assert.equal((await req('PUT', '/v1/tunnel', { body: { domain: 'example.com' }, headers: owner() })).status, 200);
    assert.deepEqual(calls.splice(0).sort(), ['auth0 connect', 'claim notes', 'connect http://192.168.1.5:7070', 'finish c s', 'login', 'tunnel on example.com sign-in']);
  });

  it('agents read sign-in providers; only the owner connects them and finishes onboarding', async () => {
    assert.equal((await req('GET', '/v1/auth-providers', { headers: key() })).status, 200);
    const body = { enabled: ['sherlock', 'clerk'], default: 'clerk', clerk: { publishableKey: 'pk', secretKey: 'sk_test_x' } };
    assert.equal((await req('PUT', '/v1/auth-providers', { body, headers: key() })).status, 403);
    assert.equal((await req('POST', '/v1/onboarding', { headers: key() })).status, 403);
    assert.equal((await req('PUT', '/v1/auth-providers', { body, headers: owner(false) })).status, 403, 'no CSRF header');
    assert.equal((await (await req('GET', '/v1/instance', { headers: owner() })).json()).onboarded, false);
    assert.equal((await req('PUT', '/v1/auth-providers', { body, headers: owner() })).status, 200);
    assert.equal((await req('POST', '/v1/onboarding', { headers: owner() })).status, 200);
    assert.equal((await (await req('GET', '/v1/instance', { headers: owner() })).json()).onboarded, true);
    assert.deepEqual(calls.splice(0), ['providers sherlock,clerk default clerk clerk sk_test_x']);
  });

  it('counts sign-in failures per visitor behind cloudflared, and only trusts its header from cloudflared', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-proxy-'));
    const a = new Auth(d);
    await a.init();
    await a.setup('owner', PW);
    let proxy = '127.0.0.1';
    const srv = http.createServer(
      createHandler({
        store,
        auth: a,
        web: await WebAssets.load(webDir),
        downloads: new Downloads(),
        instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
        onboarding: { done: true, finish: async () => undefined },
        trustedProxy: async () => proxy,
      }),
    );
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/session`;
    const login = (from: string, password = 'wrong password') =>
      fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1', 'cf-connecting-ip': from },
        body: JSON.stringify({ username: 'owner', password }),
      }).then((r) => r.status);
    try {
      for (let i = 0; i < 10; i++) assert.equal(await login('203.0.113.7'), 401);
      assert.equal(await login('203.0.113.7'), 429, 'the attacker is locked out');
      assert.equal(await login('198.51.100.2', PW), 200, 'the owner, elsewhere, is not');
      proxy = '10.9.9.9'; // requests no longer come from the trusted proxy: the header means nothing
      assert.equal(await login('198.51.100.3'), 401);
      for (let i = 0; i < 10; i++) await login(`198.51.100.${10 + i}`);
      assert.equal(await login('198.51.100.99', PW), 429, 'spoofed addresses all count as the one real sender');
    } finally {
      srv.close();
      await rm(d, { recursive: true, force: true });
    }
  });

  it('tub errors keep their status', async () => {
    const r = await req('GET', '/v1/tubs/missing', { headers: key() });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'no tub named missing' });
  });
});
