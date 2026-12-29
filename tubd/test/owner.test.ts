// The owner account through HTTP: Sign in with shebang (against a stand-in
// for sherlock) and the receipts every change leaves.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Activity } from '../src/activity.ts';
import { createHandler, type Store } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { OwnerShebang, shebangOriginAllowed } from '../src/owner-shebang.ts';
import { TubError } from '../src/store.ts';
import { WebAssets } from '../src/web.ts';
import { fakeSherlockOidc } from './fakes.ts';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const OWNER = { sub: 'user-braven', email: 'braven@example.com' };

describe('owner sign-in with shebang, and receipts', () => {
  let dir: string;
  let base: string;
  let server: http.Server;
  let auth: Auth;
  let activity: Activity;
  const sherlock = fakeSherlockOidc();
  const store = {
    stop: async (name: string) => {
      if (name !== 'notes') throw new TubError(404, `no tub named ${name}`);
    },
  } as unknown as Store;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-owner-'));
    auth = new Auth(dir);
    await auth.init();
    activity = new Activity(dir);
    await activity.init();
    server = http.createServer(
      createHandler({
        store,
        auth,
        web: await WebAssets.load(webDir),
        downloads: new Downloads(),
        instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
        onboarding: { done: false, finish: async () => undefined },
        activity,
        shebang: new OwnerShebang(dir, { issuer: 'https://auth.shebang.pro/auth/v1', fetch: sherlock.fetchFn as typeof fetch }),
      }),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const get = (p: string, headers: Record<string, string> = {}) => fetch(base + p, { redirect: 'manual', headers });
  const cookieOf = (r: Response, name: string) =>
    r.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1);
  /** Starts a flow, approves it as `who`, and follows sherlock's redirect back. */
  const signIn = async (mode: string, who: { sub: string; email?: string; name?: string | null }, headers: Record<string, string> = {}) => {
    const start = await get(`/v1/owner/shebang/start?mode=${mode}&origin=${encodeURIComponent(base)}`, headers);
    assert.equal(start.status, 302, await start.clone().text());
    const browser = cookieOf(start, 'tubd_shebang')!;
    const back = sherlock.consent(start.headers.get('location')!, who);
    return { back: await get(new URL(back).pathname + new URL(back).search, { cookie: browser }), back_url: back, browser };
  };

  it('only sherlock-accepted addresses can use it', () => {
    assert.equal(shebangOriginAllowed('https://braven-agents.example.ts.net:7070'), true);
    assert.equal(shebangOriginAllowed('http://localhost:7070'), true);
    assert.equal(shebangOriginAllowed('http://192.168.1.5:7070'), false);
  });

  it('refuses to send people back anywhere but the address they came to', async () => {
    const r = await get(`/v1/owner/shebang/start?mode=setup&origin=${encodeURIComponent('https://evil.example')}`);
    assert.equal(r.status, 400);
  });

  it('creates the owner from a shebang account and signs them in', async () => {
    assert.equal((await (await get('/v1/setup')).json()).shebang, true);
    const { back } = await signIn('setup', OWNER);
    assert.equal(back.status, 302);
    assert.equal(back.headers.get('location'), '/#/');
    const session = cookieOf(back, 'tubd_session')!;
    assert.ok(session);
    const me = await (await get('/v1/session', { cookie: session })).json();
    assert.deepEqual(me, { kind: 'owner', username: OWNER.email, methods: { password: false, sherlock: true }, shebangEmail: OWNER.email,
      shebangAvatar: 'https://auth.shebang.pro/storage/v1/object/public/avatars/user-braven/photo.png',
      shebangAccount: { sub: OWNER.sub, clientId: sherlock.s.clients.at(-1)?.client_id }, access: 'scoped' });
    assert.equal(sherlock.s.clients.at(-1)?.token_endpoint_auth_method, 'none', 'a public client: no secret to keep');
    assert.deepEqual(sherlock.s.clients.at(-1)?.redirect_uris, [`${base}/v1/owner/shebang/callback`]);
    assert.equal((sherlock.s.clients.at(-1) as { logo_uri?: string } | undefined)?.logo_uri, `${base}/app-icon.png`, 'the client carries the dashboard\'s app icon');
  });

  it('a callback works once, only in the browser that started it', async () => {
    const start = await get(`/v1/owner/shebang/start?mode=login&origin=${encodeURIComponent(base)}`);
    const back = new URL(sherlock.consent(start.headers.get('location')!, OWNER));
    const elsewhere = await get(back.pathname + back.search, { cookie: 'tubd_shebang=someone-else' });
    assert.match(decodeURIComponent(elsewhere.headers.get('location') ?? ''), /\?error=.*another browser/);
    assert.equal(cookieOf(elsewhere, 'tubd_session'), undefined);
  });

  it('the embedded sign-in: the same flow through sherlock\'s frame, with the theme passed on and errors as a page', async () => {
    assert.equal((await (await get('/v1/setup')).json()).embed, 'https://auth.shebang.pro');
    const start = await get(`/v1/owner/shebang/embed?purpose=login&origin=${encodeURIComponent(base)}&mode=dark&layout=plain&accent=%23f7f3f1&evil=1`);
    assert.equal(start.status, 302);
    const to = new URL(start.headers.get('location')!);
    assert.equal(`${to.origin}${to.pathname}`, 'https://auth.shebang.pro/embed/signin');
    assert.deepEqual([to.searchParams.get('layout'), to.searchParams.get('mode'), to.searchParams.get('accent'), to.searchParams.get('evil'), to.searchParams.get('code_challenge_method')], ['plain', 'dark', '#f7f3f1', null, 'S256']);
    const browser = cookieOf(start, 'tubd_shebang')!;
    const back = new URL(sherlock.consent(to.toString(), OWNER));
    const done = await get(back.pathname + back.search, { cookie: browser });
    assert.ok(cookieOf(done, 'tubd_session'), 'the frame\'s code signs the owner in like the redirect\'s');
    const bad = await get(`/v1/owner/shebang/embed?purpose=login&origin=${encodeURIComponent('https://evil.example')}`);
    assert.deepEqual([bad.status, bad.headers.get('x-tubd-status'), bad.headers.get('content-type')], [200, '400', 'text/plain; charset=utf-8']);
    assert.match(await bad.text(), /origin must be the dashboard address/);
  });

  it('signs the owner in again, and refuses every other shebang account', async () => {
    const ok = await signIn('login', OWNER);
    assert.ok(cookieOf(ok.back, 'tubd_session'));
    assert.equal(sherlock.s.clients.length, 1, 'the same address reuses its client');
    const eve = await signIn('login', { sub: 'user-eve', email: 'eve@example.com' });
    assert.equal(cookieOf(eve.back, 'tubd_session'), undefined);
    assert.match(decodeURIComponent(eve.back.headers.get('location') ?? ''), /this shebang account \(eve@example\.com\)\. Sign in with the linked account/);
    const again = await get(`/v1/owner/shebang/start?mode=setup&origin=${encodeURIComponent(base)}`);
    assert.match(decodeURIComponent(again.headers.get('location') ?? ''), /already has an owner/);
  });

  it('accepts only this account’s photo, supports older providers and survives photo outages', async () => {
    const photo = 'https://avatars.githubusercontent.com/u/42';
    const who = { ...OWNER, picture: photo };
    for (const mode of ['legacy', 'mismatch', 'down', 'removed']) {
      const login = new OwnerShebang(dir, {
        issuer: 'https://auth.shebang.pro/auth/v1',
        fetch: async (input, init) => {
          const path = new URL(String(input)).pathname;
          if (path === '/account/v1/avatar') {
            if (mode === 'legacy') return new Response(null, { status: 405 });
            if (mode === 'down') throw new Error('unavailable');
            if (mode === 'removed') return Response.json({ id: OWNER.sub, avatar_url: null });
            return Response.json({ id: 'other', avatar_url: 'https://avatars.githubusercontent.com/u/7' });
          }
          if (path === '/account/v1/me') return Response.json({ id: OWNER.sub, avatar_url: photo + '?old' });
          return sherlock.fetchFn(input, init);
        },
      });
      const start = await login.start(base, 'login');
      const back = new URL(sherlock.consent(start.url, who)).searchParams;
      const result = await login.finish(back.get('code')!, back.get('state')!, start.browser);
      assert.equal(result.who.avatar, mode === 'legacy' ? photo + '?old' : mode === 'removed' ? null : photo, mode);
    }
  });

  it('leaves a receipt for every change, by the owner or an agent, failed ones included', async () => {
    const key = { authorization: `Bearer ${auth.apiKey}` };
    assert.equal((await fetch(`${base}/v1/tubs/notes/stop`, { method: 'POST', headers: key })).status, 200);
    assert.equal((await fetch(`${base}/v1/tubs/ghost/stop`, { method: 'POST', headers: key })).status, 404);
    assert.equal((await fetch(`${base}/v1/access`, { method: 'PUT', headers: { ...key, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'full' }) })).status, 403);
    const list = await (await fetch(`${base}/v1/activity`, { headers: key })).json();
    assert.deepEqual(
      list.map((r: { actor: string; summary: string; ok: boolean; error?: string }) => [r.actor, r.summary, r.ok, r.error]),
      [
        ['agent', 'Gave agents access', false, "only the owner, or an agent while agents have full access, can change the owner's own account"],
        ['agent', 'Stopped ghost', false, 'no tub named ghost'],
        ['agent', 'Stopped notes', true, undefined],
        ['owner', `Created the first owner from a shebang account (${OWNER.email})`, true, undefined],
      ],
    );
    const newest = list[0].id;
    assert.deepEqual(await (await fetch(`${base}/v1/activity?after=${newest}`, { headers: key })).json(), []);
    const restarted = new Activity(dir);
    await restarted.init();
    assert.equal(restarted.since().length, 4, 'receipts survive a restart');
    // By day: what worked, without tubd's own schedule, before and after a restart.
    await activity.add({ actor: 'tubd', summary: 'Took the scheduled snapshot of notes', tub: 'notes', ok: true, ms: 1 });
    const count = (days: Record<string, number>) => Object.values(days).reduce((a, b) => a + b, 0);
    const { days } = await (await fetch(`${base}/v1/activity/days?zone=Asia/Singapore`, { headers: key })).json();
    assert.equal(count(days), 2);
    assert.match(Object.keys(days)[0]!, /^\d{4}-\d\d-\d\d$/);
    assert.deepEqual(restarted.days('Asia/Singapore'), days);
    assert.equal((await fetch(`${base}/v1/activity/days?zone=Mars/Base`, { headers: key })).status, 400);
  });
});

describe('an owner whose shebang account gives no email', () => {
  const ID = '6f1d2c0e-94b7-4c35-8a1e-52d07be3f9a8';
  for (const { name, setup, linked } of [
    { name: 'Sam Rivers', setup: 'Created the first owner from a shebang account (Sam Rivers)', linked: 'Linked shebang account (Sam Rivers)' },
    { name: null, setup: 'Created the first owner from a shebang account', linked: 'Linked a shebang account' },
  ]) {
    it(`signs in, links and leaves receipts ${name ? 'with the name' : 'with no name either'}, never the ID`, async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-owner-name-'));
      const sherlock = fakeSherlockOidc();
      const auth = new Auth(dir);
      await auth.init();
      const activity = new Activity(dir);
      await activity.init();
      const server = http.createServer(createHandler({
        store: {} as Store, auth, web: await WebAssets.load(webDir), downloads: new Downloads(),
        instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
        onboarding: { done: false, finish: async () => undefined }, activity,
        shebang: new OwnerShebang(dir, { issuer: 'https://auth.shebang.pro/auth/v1', fetch: sherlock.fetchFn as typeof fetch }),
      }));
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const get = (p: string, cookie = '') => fetch(base + p, { redirect: 'manual', headers: { cookie } });
      const cookieOf = (r: Response, key: string) => r.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith(`${key}=`) && c.length > key.length + 1) ?? '';
      const go = async (mode: string, cookie = '') => {
        const start = await get(`/v1/owner/shebang/start?mode=${mode}&origin=${encodeURIComponent(base)}`, cookie);
        const back = new URL(sherlock.consent(start.headers.get('location')!, { sub: ID, name }));
        return get(back.pathname + back.search, [cookieOf(start, 'tubd_shebang'), cookie].filter(Boolean).join('; '));
      };
      try {
        const session = cookieOf(await go('setup'), 'tubd_session');
        const { shebangAccount, shebangAvatar: _, ...me } = await (await get('/v1/session', session)).json();
        assert.equal(shebangAccount.sub, ID, 'the account frame still needs it');
        assert.deepEqual(me, { kind: 'owner', username: 'owner', methods: { password: false, sherlock: true }, ...(name ? { shebangName: name } : {}), access: 'scoped' });
        assert.equal((await go('link', session)).headers.get('location'), '/#/settings');
        assert.ok(cookieOf(await go('login'), 'tubd_session'));
        const receipts = (await (await get('/v1/activity', session)).json()).map((r: { summary: string }) => r.summary);
        assert.deepEqual(receipts, [linked, setup]);
      } finally {
        server.close();
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it('turns Connect on from a public address, for the session and the address that asked', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-connect-'));
    const sherlock = fakeSherlockOidc();
    const auth = new Auth(dir);
    await auth.init();
    const approved: string[] = [];
    const server = http.createServer(createHandler({
      store: {} as Store, auth, web: await WebAssets.load(webDir), downloads: new Downloads(),
      instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] }, onboarding: { done: false, finish: async () => undefined },
      shebang: new OwnerShebang(dir, { issuer: 'https://auth.shebang.pro/auth/v1', fetch: sherlock.fetchFn as typeof fetch }),
      remoteDashboard: { approve: async (choice: { scope: string }, sub: string) => void approved.push(`${choice.scope} ${sub}`) },
    } as unknown as Parameters<typeof createHandler>[0]));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    // As a tunnel sends it on: the public name, HTTPS and the visitor's address.
    const send = (host: string, method: string, at: string, headers: Record<string, string>, body = '') => new Promise<http.IncomingMessage & { text: string }>((done, fail) => {
      const req = http.request({ port, method, path: at, headers: { host, 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.7', ...headers } }, (res) => {
        let text = '';
        res.on('data', (part) => { text += part; }).on('end', () => done(Object.assign(res, { text })));
      });
      req.on('error', fail).end(body);
    });
    const HOST = 'tub.example.com';
    const ask = async (cookie: string, returns?: string) => {
      const res = await send(HOST, 'POST', '/v1/connect/sign-in', { cookie, 'x-tubd-csrf': '1', origin: `https://${HOST}` }, JSON.stringify({ scope: 'manage', back: returns }));
      assert.equal(res.statusCode, 200, res.text);
      const back = new URL(sherlock.consent(JSON.parse(res.text).url, { sub: 'user-braven' }));
      assert.equal(back.origin, `https://${HOST}`);
      return { at: back.pathname + back.search, browser: res.headers['set-cookie']!.map((c) => c.split(';')[0]).find((c) => c!.startsWith('tubd_shebang='))! };
    };
    try {
      const session = await auth.setup('owner', 'fixture-password'), cookie = `tubd_session=${session}`;
      const first = await ask(cookie);
      const ok = await send(HOST, 'GET', first.at, { cookie: first.browser });
      assert.equal(ok.headers.location, '/#/fleet/connect');
      assert.deepEqual(approved, ['manage user-braven']);

      // First-run setup goes on where it was, approved or declined, and nowhere it did not ask for.
      const landed = async (back: string, declined = false) => {
        const a = await ask(cookie, back);
        const at = declined ? a.at.replace(/code=[^&]+/, 'error=access_denied') : a.at;
        return (await send(HOST, 'GET', at, { cookie: a.browser })).headers.location;
      };
      assert.equal(await landed('#/'), '/#/');
      assert.equal(await landed('#/welcome/2'), '/#/welcome/2');
      assert.equal(await landed('//evil.example'), '/#/fleet/connect');
      assert.equal(approved.splice(1).length, 3);
      assert.match(await landed('#/welcome/2', true) ?? '', /^\/\?error=Remote%20control%20is%20off.*#\/welcome\/2$/);

      const elsewhere = await ask(cookie);
      await send('other.example.com', 'GET', elsewhere.at, { cookie: elsewhere.browser });
      const stranger = await ask(cookie);
      await send(HOST, 'GET', stranger.at, {});
      const late = await ask(cookie);
      await auth.logout(session);
      await send(HOST, 'GET', late.at, { cookie: late.browser });
      assert.equal(approved.length, 1, 'not at another address, in another browser, or once signed out');
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
