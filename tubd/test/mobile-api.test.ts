// The mobile API end to end over HTTP: a phone (P-256 keys made here, as
// CryptoKit makes them) gets on with the password or a sherlock token, signs
// its calls, and approves or denies an agent's sign-in with its Face ID key.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHandler, type Store } from '../src/api.ts';
import { AgentKeys } from '../src/agents.ts';
import { Auth } from '../src/auth.ts';
import { approvalMessage, Devices, keysNonce, requestMessage, SherlockTokens } from '../src/devices.ts';
import { Downloads } from '../src/downloads.ts';
import { InstanceSettings } from '../src/instance.ts';
import { stateOf } from '../src/mobile-api.ts';
import { WebAssets } from '../src/web.ts';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const PW = 'owner password 1';
const ISSUER = 'https://sherlock.test/auth/v1';
const CLIENT = 'tubs-ios';

/** A phone: two keys, as the app keeps them in the Secure Enclave. */
function phone() {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const approve = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { access: access.privateKey, approve: approve.privateKey, keys: { access: raw(access.publicKey), approve: raw(approve.publicKey) } };
}

/** CryptoKit's x963Representation: 04 || X || Y. */
function raw(k: KeyObject): string {
  const j = k.export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(j.x!, 'base64url'), Buffer.from(j.y!, 'base64url')]).toString('base64url');
}

function es256(key: KeyObject, message: string): string {
  return sign('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

// A stand-in sherlock: one ES256 signing key, published as a JWKS.
const sherlock = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const sherlockFetch = (async (url: string | URL) => {
  const u = String(url);
  if (u.endsWith('/.well-known/openid-configuration')) return Response.json({ jwks_uri: `${ISSUER}/.well-known/jwks.json` });
  if (u.endsWith('/.well-known/jwks.json')) return Response.json({ keys: [{ ...sherlock.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig' }] });
  return new Response('nope', { status: 404 });
}) as typeof fetch;

function idToken(claims: Record<string, unknown>, key = sherlock.privateKey): string {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${enc({ alg: 'ES256', kid: 'k1', typ: 'JWT' })}.${enc({ iss: ISSUER, aud: CLIENT, sub: 'owner-sub', iat: now, exp: now + 3600, ...claims })}`;
  return `${body}.${es256(key, body)}`;
}

describe('mobile api', () => {
  let dir: string;
  let base: string;
  let server: http.Server;
  let auth: Auth;
  let agents: AgentKeys;
  let devices: Devices;
  let settings: InstanceSettings;
  let cookie = '';
  let dashPublic = true;
  const store = {
    list: async () => [
      { name: 'notes', createdAt: '', publicUrl: 'https://notes.example.com', icon: 'note', services: [{ service: 'app', state: 'running', health: 'healthy', exitCode: 0 }, { service: 'migrate', state: 'exited', health: '', exitCode: 0 }] },
      { name: 'shop', createdAt: '', services: [] },
      { name: 'secret', createdAt: '', tags: ['hidden'], services: [] },
    ],
    // The dashboard's own address is this test server's, so the private switch applies to it.
    dashboardAddress: () => ({ name: 'tub', host: '127.0.0.1', public: dashPublic, state: 'reserved' as const }),
  } as unknown as Store;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-mobile-'));
    auth = new Auth(dir);
    await auth.init();
    agents = new AgentKeys(dir);
    await agents.init();
    devices = new Devices(dir);
    await devices.init();
    settings = new InstanceSettings(dir);
    await settings.init();
    server = http.createServer(createHandler({
      store, auth, agents, settings, devices,
      sherlockTokens: new SherlockTokens({ issuer: ISSUER, clientId: CLIENT, fetch: sherlockFetch }),
      web: await WebAssets.load(webDir),
      downloads: new Downloads(),
      instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
      onboarding: { done: true, finish: async () => undefined },
    }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' }, body: JSON.stringify({ username: 'braven', password: PW }) });
    cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  /** A call signed by the phone, as the app makes it. */
  const signed = (ph: ReturnType<typeof phone>, device: string, method: string, p: string, body?: unknown, extra: (time: string) => Record<string, string> = () => ({}), time = String(Date.now())) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    const sig = es256(ph.access, requestMessage(settings.uuid, method, p, time, Buffer.from(text)));
    return fetch(base + p, { method, headers: { 'tubs-device': device, 'tubs-time': time, 'tubs-signature': sig, ...(text ? { 'content-type': 'application/json' } : {}), ...extra(time) }, body: text || undefined });
  };
  const enroll = async (ph = phone()) => {
    const r = await post('/mobile/v1/devices', { name: 'iPhone', keys: ph.keys, proof: { password: { username: 'braven', password: PW } } });
    assert.equal(r.status, 201);
    return { ph, id: ((await r.json()) as { device: { id: string } }).device.id };
  };

  it('says how the owner signs in, before anything is signed', async () => {
    const r = await fetch(`${base}/mobile/v1/hello`);
    assert.equal(r.status, 200);
    const b = (await r.json()) as { api: number; instance: { uuid: string }; owner: boolean; signIn: { password: boolean; shebang: unknown } };
    assert.equal(b.api, 1);
    assert.equal(b.instance.uuid, settings.uuid);
    assert.equal(b.owner, true);
    // No shebang account linked yet: the password is the only way.
    assert.deepEqual(b.signIn, { password: true, shebang: null });
  });

  it('adds a phone with the owner password, and refuses a wrong one', async () => {
    const ph = phone();
    const bad = await post('/mobile/v1/devices', { name: 'iPhone', keys: ph.keys, proof: { password: { username: 'braven', password: 'wrong password' } } });
    assert.equal(bad.status, 401);
    const { id } = await enroll(ph);
    const list = (await (await fetch(`${base}/v1/devices`, { headers: { cookie } })).json()) as { id: string; via: string }[];
    assert.ok(list.some((d) => d.id === id && d.via === 'password'));
    // Its record holds no private key, and the API never shows the public ones.
    assert.equal(JSON.stringify(list).includes(ph.keys.access), false);
  });

  it('answers signed calls only, once each, and only with the right body and path', async () => {
    const { ph, id } = await enroll();
    assert.equal((await fetch(`${base}/mobile/v1/overview`)).status, 401);
    const time = String(Date.now());
    const ok = await signed(ph, id, 'GET', '/mobile/v1/overview', undefined, undefined, time);
    assert.equal(ok.status, 200);
    const b = (await ok.json()) as { tubs: { name: string; state: string; url?: string }[]; pending: number };
    assert.deepEqual(b.tubs.map((t) => [t.name, t.state]), [['notes', 'running'], ['shop', 'stopped']]);
    assert.equal(b.tubs[0]!.url, 'https://notes.example.com');
    // The same request again is a replay, whether it carries the same signature or a fresh one.
    assert.equal((await signed(ph, id, 'GET', '/mobile/v1/overview', undefined, undefined, time)).status, 401);
    const t2 = String(Date.now() + 1);
    const sig1 = Buffer.from(es256(ph.access, requestMessage(settings.uuid, 'GET', '/mobile/v1/overview', t2, Buffer.alloc(0))), 'base64url');
    const h = { 'tubs-device': id, 'tubs-time': t2, 'tubs-signature': sig1.toString('base64url') };
    assert.equal((await fetch(`${base}/mobile/v1/overview`, { headers: h })).status, 200);
    assert.equal((await fetch(`${base}/mobile/v1/overview`, { headers: h })).status, 401);
    // The same signature with s flipped to n - s (still valid ECDSA) is the same request.
    const n = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
    const flipped = Buffer.concat([sig1.subarray(0, 32), Buffer.from((n - BigInt('0x' + sig1.subarray(32).toString('hex'))).toString(16).padStart(64, '0'), 'hex')]);
    assert.equal((await fetch(`${base}/mobile/v1/overview`, { headers: { ...h, 'tubs-signature': flipped.toString('base64url') } })).status, 401);
    // Signed for another path.
    const sig = es256(ph.access, requestMessage(settings.uuid, 'GET', '/mobile/v1/overview', time, Buffer.alloc(0)));
    assert.equal((await fetch(`${base}/mobile/v1/requests`, { headers: { 'tubs-device': id, 'tubs-time': time, 'tubs-signature': sig } })).status, 401);
    // An old clock.
    assert.equal((await signed(ph, id, 'GET', '/mobile/v1/overview', undefined, undefined, String(Date.now() - 10 * 60_000))).status, 401);
    // Another phone's key.
    assert.equal((await signed(phone(), id, 'GET', '/mobile/v1/overview')).status, 401);
  });

  it('approves an agent only with the Face ID key, and the agent then gets its key', async () => {
    const { ph, id } = await enroll();
    const start = (await (await post('/v1/agent-login/device', { name: 'claude on mac', url: base })).json()) as { device_code: string; user_code: string };
    const list = (await (await signed(ph, id, 'GET', '/mobile/v1/requests')).json()) as { requests: { id: string; kind: string; detail: { name: string } }[] };
    const want = list.requests.find((r) => r.id === `agent.${start.user_code}`);
    assert.equal(want?.kind, 'agent-sign-in');
    assert.equal(want?.detail.name, 'claude on mac');
    const p = `/mobile/v1/requests/${want!.id}`;
    // No approval signature, then one made with the access key instead of the Face ID key.
    assert.equal((await signed(ph, id, 'POST', p, { decision: 'approve' })).status, 403);
    assert.equal((await signed(ph, id, 'POST', p, { decision: 'approve' }, (t) => ({ 'tubs-approval': es256(ph.access, approvalMessage(settings.uuid, want!.id, 'approve', t)) }))).status, 403);
    // Signed to deny, sent as approve.
    assert.equal((await signed(ph, id, 'POST', p, { decision: 'approve' }, (t) => ({ 'tubs-approval': es256(ph.approve, approvalMessage(settings.uuid, want!.id, 'deny', t)) }))).status, 403);
    const ok = await signed(ph, id, 'POST', p, { decision: 'approve' }, (t) => ({ 'tubs-approval': es256(ph.approve, approvalMessage(settings.uuid, want!.id, 'approve', t)) }));
    assert.equal(ok.status, 200);
    const tok = (await (await post('/v1/agent-login/token', { device_code: start.device_code })).json()) as { access_token?: string };
    assert.match(tok.access_token ?? '', /^tubs_/);
    // Answered: it is gone.
    assert.equal((await signed(ph, id, 'POST', p, { decision: 'approve' }, (t) => ({ 'tubs-approval': es256(ph.approve, approvalMessage(settings.uuid, want!.id, 'approve', t)) }))).status, 404);
  });

  it('lets a scoped agent ask for more from the phone', async () => {
    const { ph, id } = await enroll();
    await settings.setAccess('scoped');
    const start = (await (await post('/v1/agent-login/device', { name: 'needs terminal', url: base })).json()) as { device_code: string; user_code: string };
    await agents.approve(start.user_code, undefined, { groups: ['apps'], secrets: false });
    const tok = (await (await post('/v1/agent-login/token', { device_code: start.device_code })).json()) as { access_token: string };
    const key = { authorization: `Bearer ${tok.access_token}`, 'content-type': 'application/json' };
    const ask = await fetch(`${base}/v1/agents/self/requests`, { method: 'POST', headers: key, body: JSON.stringify({ groups: ['terminal'], why: 'to read a crash' }) });
    assert.equal(ask.status, 200);
    const list = (await (await signed(ph, id, 'GET', '/mobile/v1/requests')).json()) as { requests: { id: string; kind: string; title: string; detail: Record<string, string> }[] };
    const want = list.requests.find((r) => r.kind === 'agent-grant' && r.detail.name === 'needs terminal');
    assert.ok(want, 'the phone lists the request');
    assert.equal(want.detail.why, 'to read a crash');
    assert.match(want.title, /terminal/);
    const ok = await signed(ph, id, 'POST', `/mobile/v1/requests/${want.id}`, { decision: 'approve' }, (t) => ({ 'tubs-approval': es256(ph.approve, approvalMessage(settings.uuid, want.id, 'approve', t)) }));
    assert.equal(ok.status, 200);
    const k = agents.list().find((x) => x.name === 'needs terminal')!;
    assert.deepEqual(k.grant, { groups: ['apps', 'terminal'], secrets: false });
    assert.equal(k.asked, undefined);
    // Full access: nothing to ask, so nothing on the phone.
    await fetch(`${base}/v1/agents/self/requests`, { method: 'POST', headers: key, body: JSON.stringify({ groups: ['settings'] }) });
    await settings.setAccess('full');
    const after = (await (await signed(ph, id, 'GET', '/mobile/v1/requests')).json()) as { requests: { kind: string }[] };
    assert.equal(after.requests.some((r) => r.kind === 'agent-grant'), false);
    await settings.setAccess('scoped');
  });

  it('denies an agent', async () => {
    const { ph, id } = await enroll();
    const start = (await (await post('/v1/agent-login/device', { name: 'stranger', url: base })).json()) as { device_code: string; user_code: string };
    const rid = `agent.${start.user_code}`;
    const r = await signed(ph, id, 'POST', `/mobile/v1/requests/${rid}`, { decision: 'deny' }, (t) => ({ 'tubs-approval': es256(ph.approve, approvalMessage(settings.uuid, rid, 'deny', t)) }));
    assert.equal(r.status, 200);
    const tok = (await (await post('/v1/agent-login/token', { device_code: start.device_code })).json()) as { error?: string };
    assert.equal(tok.error, 'access_denied');
  });

  it('takes no password from outside while the dashboard is private, but still answers phones', async () => {
    const { ph, id } = await enroll();
    dashPublic = false;
    try {
      const r = await post('/mobile/v1/devices', { name: 'iPhone', keys: phone().keys, proof: { password: { username: 'braven', password: PW } } });
      assert.equal(r.status, 403);
      assert.equal((await fetch(`${base}/mobile/v1/hello`)).status, 200);
      assert.equal((await signed(ph, id, 'GET', '/mobile/v1/overview')).status, 200);
      // The dashboard itself stays private there.
      assert.equal((await fetch(`${base}/v1/tubs`)).status, 403);
    } finally {
      dashPublic = true;
    }
  });

  it('adds a phone with a sherlock token for the owner, bound to its keys', async () => {
    await auth.linkShebang({ sub: 'owner-sub', email: 'owner@example.com' });
    const hello = (await (await fetch(`${base}/mobile/v1/hello`)).json()) as { signIn: { shebang: unknown } };
    assert.deepEqual(hello.signIn.shebang, { issuer: ISSUER, clientId: CLIENT });
    const ph = phone();
    const nonce = keysNonce(ph.keys.access, ph.keys.approve);
    const tryToken = (t: string, keys = ph.keys) => post('/mobile/v1/devices', { name: 'iPhone', keys, proof: { shebang: { idToken: t } } });
    assert.equal((await tryToken(idToken({ nonce: 'other keys' }))).status, 401);
    assert.equal((await tryToken(idToken({ nonce, aud: 'another-app' }))).status, 401);
    assert.equal((await tryToken(idToken({ nonce, iat: Math.floor(Date.now() / 1000) - 3600 }))).status, 401);
    assert.equal((await tryToken(idToken({ nonce }, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey))).status, 401);
    assert.equal((await tryToken(idToken({ nonce, sub: 'someone-else' }))).status, 403);
    // A good token, but for keys the caller swapped in.
    assert.equal((await tryToken(idToken({ nonce }), phone().keys)).status, 401);
    const ok = await tryToken(idToken({ nonce }));
    assert.equal(ok.status, 201);
    const { device } = (await ok.json()) as { device: { id: string; via: string } };
    assert.equal(device.via, 'shebang');
    // An ID token with a name and no email: the name is learned, the saved email stays.
    const other = phone();
    assert.equal((await tryToken(idToken({ nonce: keysNonce(other.keys.access, other.keys.approve), name: 'Sam Rivers' }), other.keys)).status, 201);
    const { shebangName, shebangEmail } = auth.profile();
    assert.deepEqual([shebangName, shebangEmail], ['Sam Rivers', 'owner@example.com']);
    assert.equal((await signed(ph, device.id, 'GET', '/mobile/v1/devices/self')).status, 200);
  });

  it('signs a phone out, by itself or from the dashboard', async () => {
    const a = await enroll();
    assert.equal((await signed(a.ph, a.id, 'DELETE', '/mobile/v1/devices/self')).status, 200);
    assert.equal((await signed(a.ph, a.id, 'GET', '/mobile/v1/overview')).status, 401);
    const b = await enroll();
    const r = await fetch(`${base}/v1/devices/${b.id}`, { method: 'DELETE', headers: { cookie, 'x-tubd-csrf': '1' } });
    assert.equal(r.status, 200);
    assert.equal((await signed(b.ph, b.id, 'GET', '/mobile/v1/overview')).status, 401);
  });

  it('signs every phone out when the owner account is recovered', async () => {
    const a = await enroll();
    const { code } = auth.startRecovery();
    const r = await fetch(`${base}/v1/recovery/finish`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' }, body: JSON.stringify({ code, username: 'braven', password: PW }) });
    assert.equal(r.status, 200);
    assert.equal((await signed(a.ph, a.id, 'GET', '/mobile/v1/overview')).status, 401);
  });
});

describe('a tub at a glance', () => {
  const s = (state: string, health = '', exitCode = 0) => ({ service: 'x', state, health, exitCode });
  it('reads its services', () => {
    assert.equal(stateOf({ services: [] }), 'stopped');
    assert.equal(stateOf({ services: [s('running'), s('exited', '', 0)] }), 'running');
    assert.equal(stateOf({ services: [s('running'), s('exited', '', 1)] }), 'partial');
    assert.equal(stateOf({ services: [s('running', 'unhealthy')] }), 'unhealthy');
    assert.equal(stateOf({ services: [s('running')], activity: 'deploying' }), 'busy');
  });
});

