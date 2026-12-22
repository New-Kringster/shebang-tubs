import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createHandler, type HandlerDeps } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { browserLink } from '../src/bootstrap.ts';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

test('private setup embeds the shared Tubs panel with a fresh nonce and no application scripts', async t => {
  const server = createServer((_req, res) => browserLink(res)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); });
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/_setup';
  const response = await fetch(url);
  const policy = response.headers.get('content-security-policy')!;
  const nonce = policy.match(/script-src 'nonce-([a-f0-9]{32})';/)?.[1];
  assert.ok(nonce);
  assert.ok(policy.includes("style-src 'nonce-" + nonce + "';"));
  for (const rule of ["default-src 'none'", "connect-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'"])
    assert.ok(policy.split('; ').includes(rule));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const html = await response.text();
  assert.deepEqual(html.match(/<script\b[^>]*>/gi), ['<script nonce="' + nonce + '">']);
  assert.ok(html.includes('<style nonce="' + nonce + '">'));
  assert.ok(html.includes('id="tubbie"') && html.includes('id="cap"') && html.includes('data:font/woff2;'));
  const next = await fetch(url);
  assert.notEqual(next.headers.get('content-security-policy'), policy);
  await next.body?.cancel();
});

test('installer gates survive restart, rate limit across paths and refuse proxies, including Shebang callbacks', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tubs-first-run-'));
  const installer = secret(), proof = secret(), code = '00429812';
  const browser = hash(createHash('sha256').update(proof + code).digest('base64url'));
  const file = path.join(dir, 'installer.json');
  const save = (until: number) => writeFile(file, JSON.stringify({ installer: hash(installer), link: hash(proof), browser, until }));
  await save(Date.now() + 600000);
  const auth = new Auth(dir);
  await auth.init();
  const deps = {
    auth, store: {}, web: { serve: () => false }, trustedProxy: async () => '127.0.0.1',
    shebang: {
      start: () => { throw Error('should not redirect'); },
      finish: async () => ({ mode: 'setup', who: { sub: 'untrusted' } }),
    },
  } as unknown as HandlerDeps;
  const server = createServer(createHandler(deps));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const post = (p: string, data: object, headers = {}) => fetch(base + p, {
    method: 'POST', headers: { ...headers, 'x-tubd-csrf': '1' }, body: JSON.stringify(data),
  });
  const browserPath = '/v1/bootstrap/browser';
  const owner = { username: 'local', password: secret() };
  const proxy = { 'cf-connecting-ip': '203.0.113.7' };
  assert.equal((await post('/v1/setup', owner, { cookie: 'tubd_setup=' + proof })).status, 403);
  assert.equal((await post(browserPath, { proof, code }, proxy)).status, 401);
  assert.equal((await post('/v1/bootstrap', { proof: installer, op: 'check' }, proxy)).ok, false);
  assert.equal((await post(browserPath, { code, proof: installer })).status, 403);
  const login = await post(browserPath, { proof, code });
  assert.ok(login.ok);
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  assert.ok(!cookie.includes(proof));
  assert.equal((await post('/v1/setup', owner, { ...proxy, cookie })).status, 403);
  for (const [endpoint, mode] of [['start','mode'],['embed','purpose']]) {
    const r = await fetch(base + '/v1/owner/shebang/' + endpoint + '?' + mode + '=setup&origin=' + base, { redirect: 'manual' });
    assert.ok(r.headers.get('location')?.startsWith('/?error=') || r.headers.get('x-tubd-status') === '409');
  }
  for (const headers of [{ cookie: '' }, { ...proxy, cookie }]) {
    const r = await fetch(base + '/v1/owner/shebang/callback', { headers, redirect: 'manual' });
    assert.match(r.headers.get('location')!, /^\/\?error=/);
  }
  assert.ok(auth.needsSetup);
  for (let i = 0; i < 2; i++) assert.ok((await post('/v1/bootstrap', { proof: installer, op: 'attempt' })).ok);
  const restarted = new Auth(dir);
  await restarted.init();
  deps.auth = restarted;
  for (let i = 0; i < 2; i++) assert.equal((await post(browserPath, { proof, code: '11112222' })).status, 403);
  assert.equal((await post(browserPath, { proof, code })).status, 429);
  assert.equal((await post('/v1/bootstrap', { proof: installer, op: 'attempt' })).status, 429);
  await save(Date.now() - 1);
  assert.equal((await post('/v1/setup', owner, { cookie })).status, 403);
  assert.equal((await post('/v1/bootstrap', { proof: installer, op: 'finish', ...owner, name: 'one' })).status, 403);
  assert.ok(restarted.needsSetup);
  await save(Date.now() + 60000);
  assert.ok((await post('/v1/bootstrap', { proof: installer, op: 'cancel' })).ok);
  assert.equal((await post('/v1/setup', owner, { cookie })).status, 403);
  assert.equal((await post('/v1/bootstrap', { proof: installer, op: 'check' })).status, 403);
});

test('one durable winner for password, Desktop and Shebang, even from overlapping processes', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tubs-first-claim-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const a = new Auth(dir), b = new Auth(dir);
  await a.init();
  await b.init();
  const claims = await Promise.allSettled([a.setup('local', secret()), a.createPasswordOwner('desktop', secret()), b.setupShebang({ sub: 'alice' })]);
  assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1);
  for (const r of claims) if (r.status === 'rejected') assert.equal(r.reason.status, 409);
  const after = new Auth(dir);
  await after.init();
  assert.equal(after.username, JSON.parse(await readFile(path.join(dir, 'owner.json'), 'utf8')).username);
  await assert.rejects(after.setup('replacement', secret()), /already has an owner/);
});

test('an interruption after owner creation resumes by password without reopening first claim', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tubs-interrupted-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const auth = new Auth(dir);
  await auth.init();
  const { finishBootstrap } = await import('../src/bootstrap.ts');
  const password = secret();
  const deps = { auth, store: { renameInstance: async () => { throw Error('interrupted'); } } } as unknown as HandlerDeps;
  await assert.rejects(finishBootstrap(deps, { name: 'studio', username: 'admin', password }), /interrupted/);
  const restarted = new Auth(dir);
  await restarted.init();
  assert.equal(restarted.needsSetup, false);
  await assert.rejects(restarted.createPasswordOwner('intruder', secret()), /already has an owner/);
  assert.ok(await restarted.login('local', 'admin', password));
});
