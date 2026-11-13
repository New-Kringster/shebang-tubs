// The HTTP layer with a stub store: who may call what, the CSRF header,
// cookies, dashboard files and one-time downloads. tubd's real store is
// covered by test/e2e.sh.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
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
  let setupCode: string;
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
  };

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-api-'));
    auth = new Auth(dir);
    setupCode = (await auth.init()).setupCode ?? '';
    const handler = createHandler({
      store,
      auth,
      web: await WebAssets.load(webDir),
      downloads: new Downloads(),
      instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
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

  it('setup needs the CSRF header and the right code, then signs the owner in', async () => {
    assert.deepEqual(await (await req('GET', '/v1/setup')).json(), { needed: true });
    const body = { code: setupCode, username: 'braven', password: PW };
    assert.equal((await req('POST', '/v1/setup', { body })).status, 403, 'no CSRF header');
    assert.equal((await req('POST', '/v1/setup', { body: { ...body, code: 'AAAA-AAAA-AAAA' }, headers: { 'x-tubd-csrf': '1' } })).status, 403);
    const r = await req('POST', '/v1/setup', { body, headers: { 'x-tubd-csrf': '1' } });
    assert.equal(r.status, 200);
    const set = r.headers.get('set-cookie') ?? '';
    assert.match(set, /^tubd_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    cookie = set.split(';')[0];
    assert.deepEqual(await (await req('GET', '/v1/setup')).json(), { needed: false });
    assert.equal((await req('POST', '/v1/setup', { body, headers: { 'x-tubd-csrf': '1' } })).status, 409);
  });

  it('the owner session works, and changes need the CSRF header', async () => {
    assert.deepEqual(await (await req('GET', '/v1/session', { headers: owner(false) })).json(), { kind: 'owner', username: 'braven' });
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

  it('tub errors keep their status', async () => {
    const r = await req('GET', '/v1/tubs/missing', { headers: key() });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'no tub named missing' });
  });
});
