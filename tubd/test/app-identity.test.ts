// A tub's new sign-in client joins the old one's app, so its users keep their IDs.
// Providers and the store's syncAuth against the stand-in for the shebang account.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { TubError } from '../src/errors.ts';
import { parseEnv } from '../src/env.ts';
import { Providers } from '../src/providers.ts';
import { keepFile, TubStore } from '../src/store.ts';
import { ShebangServices } from '../src/shebang-services.ts';
import { fakeAuthApis, fakeShebangServices } from './fakes.ts';

// The reasons a join failed are logged; the tests that look at them install their own spy.
mock.method(console, 'error', () => {});
const cb = (host: string) => [`https://${host}/auth/callback`];
const SECRET_GONE = "The old sign-in secret for notes is missing from its .env, so notes got a new app at the shebang account. Its users couldn't be moved over. They may get new IDs when they sign in again. If they do, notes will see them as new people.";
const rejectsWith = (p: Promise<unknown>, status: number, match: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TubError && e.status === status && match.test(e.message));
const STOP = /^Couldn't keep notes's users at its new address\. Nothing changed\. Try the deploy again\.$/;
/** What stops a tub whose client the account server no longer knows: trying again never helps. */
const GONE = /^The shebang account no longer knows the sign-in for notes, so nobody can sign in\. Remove auth from tub\.yaml and deploy, then put it back and deploy again\. People may then get new IDs in notes\.$/;

describe('joining a new client to the old one\'s app', () => {
  const setup = async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-app-identity-'));
    const api = fakeAuthApis();
    const p = new Providers(dir, { fetch: api.fetchFn });
    await p.init();
    const first = await p.provision('sherlock', 'notes', cb('a.example.com'), []);
    const old = { id: first.env.SHEBANG_AUTH_CLIENT_ID, secret: first.env.SHEBANG_AUTH_CLIENT_SECRET };
    return { dir, api, p, first, old, done: () => rm(dir, { recursive: true, force: true }) };
  };

  it('registers, then joins as the old client, and returns the new credentials', async () => {
    const t = await setup();
    const fresh = await t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], t.old);
    assert.equal(fresh?.client, 'sh-2');
    assert.deepEqual(t.api.s.joins, [{ old: 'sh-1', added: 'sh-2' }]);
    await t.done();
  });

  it('sends each half of the old credentials percent-encoded', async () => {
    const t = await setup();
    t.api.s.sherlockClients[0].client_secret = 'a:b c%d+é';
    await t.p.readdress('sherlock', 'notes', 'sh-1', cb('b.example.com'), [], { id: 'sh-1', secret: 'a:b c%d+é' });
    assert.equal(t.api.s.joins.length, 1);
    await t.done();
  });

  it('a 409, a 500, an unreachable server or an unknown client stops an address change, with nothing secret in the message', async () => {
    const t = await setup();
    for (const join of [409, 403, 500, 'unreachable'] as const) {
      t.api.s.join = join;
      await rejectsWith(t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], t.old), 502, STOP);
    }
    t.api.s.join = 'ok';
    await rejectsWith(t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], { ...t.old, secret: 'wrong' }), 502, GONE);
    await t.done();
  });

  it('a server without the call carries on, and with no old credentials none is tried', async () => {
    const t = await setup();
    t.api.s.join = 'unsupported';
    assert.ok(await t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], t.old));
    let calls = 0;
    t.api.s.onJoin = () => void calls++;
    t.api.s.join = 'ok';
    assert.ok(await t.p.readdress('sherlock', 'notes', undefined, cb('c.example.com'), []));
    assert.ok(await t.p.provision('sherlock', 'notes', cb('d.example.com'), []));
    assert.equal(calls, 0);
    await t.done();
  });

  it('a client the server does not know carries on as a new app only where the caller allows it', async () => {
    const t = await setup();
    const dead = { id: 'dead', secret: 'dead-secret' };
    await rejectsWith(t.p.provision('sherlock', 'notes', cb('b.example.com'), [], dead), 502, GONE);
    assert.ok(await t.p.provision('sherlock', 'notes', cb('b.example.com'), [], { ...dead, unknownOk: true }));
    assert.equal(t.api.s.joins.length, 0);
    // Anything else still stops it.
    t.api.s.join = 409;
    await rejectsWith(t.p.provision('sherlock', 'notes', cb('b.example.com'), [], { ...dead, unknownOk: true }), 502, STOP);
    await t.done();
  });

  it('does not follow a redirect: a 302 is no join, and a 307 sends nothing to the other server', async () => {
    const t = await setup();
    for (const redirect of [302, 307] as const) {
      t.api.s.join = { redirect };
      await rejectsWith(t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], t.old), 502, STOP);
    }
    assert.deepEqual(t.api.s.leaked, [], 'the other server received nothing');
    await t.done();
  });

  it('counts a 200 as joined only when it lists the added client', async () => {
    const t = await setup();
    t.api.s.join = 'no-id';
    await rejectsWith(t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], t.old), 502, STOP);
    await t.done();
  });

  it('the server checks the added client\'s own secret', async () => {
    const t = await setup();
    const added = await t.p.provision('sherlock', 'notes', cb('b.example.com'), []);
    assert.equal(await t.p.joinSherlock(t.old, { id: added.env.SHEBANG_AUTH_CLIENT_ID, secret: 'wrong' }), 'unknown');
    await t.done();
  });

  it('says why a join failed beside the message, with no secret and nothing the server said', async () => {
    const t = await setup();
    const log = mock.method(console, 'error', () => {});
    try {
      t.api.s.join = 409;
      await t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], t.old).catch(() => {});
      t.api.s.join = 'unreachable';
      await t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], t.old).catch(() => {});
      const lines = log.mock.calls.map((c) => String(c.arguments[0]));
      assert.equal(lines.length, 2);
      assert.match(lines[0], /^notes: .*409/);
      assert.match(lines[1], /^notes: .*could not reach/);
      assert.ok(lines.every((l) => !l.includes(t.old.secret) && !l.includes('ids_differ')));
    } finally {
      log.mock.restore();
    }
    await t.done();
  });

  it('uses old credentials only for this instance\'s issuer, or none', async () => {
    const t = await setup();
    const env = (issuer?: string) => parseEnv(`SHEBANG_AUTH_CLIENT_ID=x\nSHEBANG_AUTH_CLIENT_SECRET=y\n${issuer ? `SHEBANG_AUTH_ISSUER=${issuer}\n` : ''}`);
    assert.deepEqual(t.p.oldSherlockClient(env()), { id: 'x', secret: 'y' });
    assert.deepEqual(t.p.oldSherlockClient(env('https://auth.shebang.pro/auth/v1/')), { id: 'x', secret: 'y' });
    assert.equal(t.p.oldSherlockClient(env('https://auth.elsewhere.example/auth/v1')), undefined);
    assert.equal(t.p.oldSherlockClient(parseEnv('SHEBANG_AUTH_CLIENT_ID=x\n')), undefined);
    await t.done();
  });
});

describe('syncAuth keeps users across address changes', () => {
  const meta = { auth: { provider: 'sherlock', callbacks: ['/auth/callback'] } };
  type Rec = { port: number; domain?: string; auth?: { provider: string; client?: string; redirects: string[] } };
  const setup = async (env: string, rec: Rec) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-app-identity-store-'));
    const api = fakeAuthApis();
    const providers = new Providers(path.join(root, 'p'), { fetch: api.fetchFn });
    await (await import('node:fs/promises')).mkdir(path.join(root, 'p'));
    await providers.init();
    const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [20000, 20999], providers });
    const dir = path.join(root, 'notes');
    await (await import('node:fs/promises')).mkdir(dir);
    await writeFile(path.join(dir, '.env'), env);
    const envNow = async () => Object.fromEntries(parseEnv(await readFile(path.join(dir, '.env'), 'utf8')));
    const sync = (r: Rec, m: unknown = meta, warn?: (message: string) => void) =>
      (store as unknown as { syncAuth(n: string, d: string, m: unknown, r: Rec, warn?: (message: string) => void): Promise<unknown> }).syncAuth('notes', dir, m, r, warn);
    return { root, api, providers, dir, rec, envNow, sync, done: () => rm(root, { recursive: true, force: true }) };
  };
  /** A tub with its first public address, signed in through client sh-1. */
  const withClient = async () => {
    const t = await setup('', { port: 20001, domain: 'a.example.com' });
    await t.sync(t.rec);
    return t;
  };

  it('three address changes in a row each join the client before them', async () => {
    const t = await withClient();
    for (const host of ['b.example.com', 'a.example.com', 'c.example.com']) {
      t.rec.domain = host;
      await t.sync(t.rec);
    }
    assert.deepEqual(t.api.s.joins, [
      { old: 'sh-1', added: 'sh-2' },
      { old: 'sh-2', added: 'sh-3' },
      { old: 'sh-3', added: 'sh-4' },
    ]);
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, 'sh-4');
    await t.done();
  });

  it('registers and joins before .env is written', async () => {
    const t = await withClient();
    let seen: string | undefined;
    t.api.s.onJoin = async () => void (seen = (await t.envNow()).SHEBANG_AUTH_CLIENT_ID);
    t.rec.domain = 'b.example.com';
    await t.sync(t.rec);
    assert.equal(seen, 'sh-1', '.env still held the old client when the join arrived');
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, 'sh-2');
    await t.done();
  });

  it('a failed join leaves .env and the record as they were, so the next deploy tries again', async () => {
    const t = await withClient();
    const before = await readFile(path.join(t.dir, '.env'), 'utf8');
    const redirects = [...t.rec.auth!.redirects];
    t.rec.domain = 'b.example.com';
    for (const join of [409, 500, 'unreachable'] as const) {
      t.api.s.join = join;
      await rejectsWith(t.sync(t.rec), 502, STOP);
    }
    assert.equal(await readFile(path.join(t.dir, '.env'), 'utf8'), before);
    assert.deepEqual(t.rec.auth!.redirects, redirects);
    assert.equal(t.rec.auth!.client, 'sh-1');
    t.api.s.join = 'ok';
    await t.sync(t.rec);
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, t.api.s.sherlockClients.at(-1)!.client_id);
    assert.equal(t.api.s.joins.at(-1)!.old, 'sh-1', 'the retry joins the client the tub still has');
    await t.done();
  });


  it('a failure holds no secret, and the record keeps its redirects so the next deploy sees a difference', async () => {
    const t = await withClient();
    const secret = (await t.envNow()).SHEBANG_AUTH_CLIENT_SECRET;
    const redirects = [...t.rec.auth!.redirects];
    t.rec.domain = 'b.example.com';
    t.api.s.join = 500;
    const err = await t.sync(t.rec).then(() => undefined, (e: Error) => e);
    assert.ok(err && !err.message.includes(secret));
    assert.deepEqual(t.rec.auth!.redirects, redirects);
    await t.done();
  });

  it('a tub with no record and working credentials against a server without the call carries on', async () => {
    const t = await setup('', { port: 20001, domain: 'a.example.com' });
    await t.sync(t.rec);
    const env = await readFile(path.join(t.dir, '.env'), 'utf8');
    const there = await setup(env, { port: 20001, domain: 'x.example.net' });
    there.api.s.sherlockClients.push(...t.api.s.sherlockClients);
    there.api.s.seq = 1;
    there.api.s.join = 'unsupported';
    await there.sync(there.rec);
    assert.equal((await there.envNow()).SHEBANG_AUTH_CLIENT_ID, 'sh-2');
    await t.done();
    await there.done();
  });

  it('says so in the log and to the caller when the record names a client whose secret is gone, and starts a new app', async () => {
    const t = await withClient();
    await writeFile(path.join(t.dir, '.env'), (await readFile(path.join(t.dir, '.env'), 'utf8')).replace(/^SHEBANG_AUTH_CLIENT_SECRET=.*\n/m, ''));
    const log = mock.method(console, 'error', () => {});
    try {
      t.rec.domain = 'b.example.com';
      const warnings: string[] = [];
      await t.sync(t.rec, meta, (w) => warnings.push(w));
      assert.deepEqual(log.mock.calls.map((c) => c.arguments[0]), ["notes: starting as a new app because the old sign-in secret is gone and users can't be moved over"]);
      assert.deepEqual(warnings, [SECRET_GONE]);
    } finally {
      log.mock.restore();
    }
    assert.equal(t.api.s.joins.length, 0);
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, 'sh-2');
    await t.done();
  });

  it('a tub that comes from its own Clerk application never had an old secret, so nothing says it is gone', async () => {
    const t = await setup('CLERK_SECRET_KEY=sk\n', { port: 20001, domain: 'a.example.com', auth: { provider: 'clerk', client: 'app_1', redirects: [] } });
    const log = mock.method(console, 'error', () => {});
    const warnings: string[] = [];
    try {
      await t.sync(t.rec, meta, (w) => warnings.push(w));
      assert.deepEqual([warnings, log.mock.callCount()], [[], 0]);
    } finally {
      log.mock.restore();
    }
    assert.equal(t.rec.auth!.client, 'sh-1');
    await t.done();
  });

  it('changes the record only after .env is written', async () => {
    const t = await withClient();
    const before = structuredClone(t.rec.auth);
    await chmod(t.dir, 0o500);
    t.rec.domain = 'b.example.com';
    try {
      await assert.rejects(t.sync(t.rec));
    } finally {
      await chmod(t.dir, 0o700);
    }
    assert.deepEqual(t.rec.auth, before);
    await t.done();
  });

  it('only a missing .env counts as empty: any other read error stops', async () => {
    const t = await setup('', { port: 20001, domain: 'a.example.com' });
    await rm(path.join(t.dir, '.env'));
    await t.sync(t.rec); // missing: a new tub, no old client
    assert.equal(t.api.s.sherlockClients.length, 1);
    await rm(path.join(t.dir, '.env'));
    await mkdir(path.join(t.dir, '.env'));
    t.rec.domain = 'b.example.com';
    await assert.rejects(t.sync(t.rec), /EISDIR/);
    assert.equal(t.api.s.sherlockClients.length, 1, 'nothing was registered');
    await t.done();
  });

  it('a tub whose client was deleted says how to get out of it, at the address change and at every deploy after, and that way works', async () => {
    const t = await withClient();
    const before = await readFile(path.join(t.dir, '.env'), 'utf8');
    t.api.s.sherlockClients.splice(0, 1);
    t.rec.domain = 'b.example.com';
    for (let i = 0; i < 3; i++) await rejectsWith(t.sync(t.rec), 502, GONE);
    assert.equal(await readFile(path.join(t.dir, '.env'), 'utf8'), before);
    assert.equal(t.rec.auth!.client, 'sh-1');
    // Out of tub.yaml, a deploy, back in, a deploy.
    await t.sync(t.rec, {});
    await t.sync(t.rec);
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, t.rec.auth!.client);
    assert.notEqual(t.rec.auth!.client, 'sh-1');
    t.rec.domain = 'c.example.com';
    await t.sync(t.rec);
    assert.equal(t.api.s.joins.length, 1, 'and from then on an address change keeps its users');
    await t.done();
  });

  it('a tub with no client in its record tries the join, and a template\'s dead credentials carry on as a new app', async () => {
    const t = await setup('SHEBANG_AUTH_CLIENT_ID=dead\nSHEBANG_AUTH_CLIENT_SECRET=dead-secret\n', { port: 20001, domain: 'a.example.com' });
    await t.sync(t.rec);
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, 'sh-1');
    assert.equal(t.api.s.joins.length, 0);
    await t.done();
  });

  it('an import with working credentials in .env and no record joins them, and stops if the join fails', async () => {
    const t = await setup('', { port: 20001, domain: 'a.example.com' });
    await t.sync(t.rec); // the tub's old home
    const env = await readFile(path.join(t.dir, '.env'), 'utf8');
    const there = await setup(env, { port: 20001, domain: 'x.example.net' });
    there.api.s.sherlockClients.push(...t.api.s.sherlockClients);
    there.api.s.seq = 1;
    there.api.s.join = 409;
    await rejectsWith(there.sync(there.rec), 502, STOP);
    assert.equal(await readFile(path.join(there.dir, '.env'), 'utf8'), env);
    there.api.s.join = 'ok';
    await there.sync(there.rec);
    assert.deepEqual(there.api.s.joins, [{ old: 'sh-1', added: 'sh-3' }], 'the failed try left sh-2 unused');
    await t.done();
    await there.done();
  });

  it('never sends a secret to a server it was not made by', async () => {
    const t = await setup('SHEBANG_AUTH_ISSUER=https://auth.elsewhere.example/auth/v1\nSHEBANG_AUTH_CLIENT_ID=x\nSHEBANG_AUTH_CLIENT_SECRET=y\n', { port: 20001, domain: 'a.example.com' });
    t.api.s.join = 500;
    await t.sync(t.rec);
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, 'sh-1');
    await t.done();
  });
});

describe('recording who owns a tub\'s sign-in app', () => {
  const KEY = 'shebang_acct_test';
  const connected = async (connect = true, url = 'https://services.test') => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-app-owner-'));
    const fake = fakeShebangServices();
    if (connect) {
      fake.state.keys.add(KEY);
      await writeFile(path.join(dir, 'shebang-services.json'), JSON.stringify({ key: KEY, connectedAt: new Date().toISOString() }));
    }
    const services = new ShebangServices(dir, { url, fetch: fake.fetchFn as typeof fetch });
    await services.init();
    return { dir, fake, services, done: () => rm(dir, { recursive: true, force: true }) };
  };
  const client = { id: 'sh-1', secret: 'sh-secret-1' };

  it('says recorded, and sends the account key with the client and its secret, refusing redirects', async () => {
    const t = await connected();
    assert.equal(await t.services.recordAppOwner(client), 'recorded');
    assert.deepEqual(t.fake.state.ownerCalls, [{ authorization: `Bearer ${KEY}`, body: { client_id: 'sh-1', client_secret: 'sh-secret-1' }, redirect: 'error' }]);
    await t.done();
  });

  it('says owned for a 409 that says owned, and off for a server without the call or without it set up', async () => {
    const t = await connected();
    t.fake.state.owner = 'owned';
    assert.equal(await t.services.recordAppOwner(client), 'owned');
    for (const status of [404, 501]) {
      t.fake.state.owner = status;
      assert.equal(await t.services.recordAppOwner(client), 'off');
    }
    await t.done();
  });

  it('makes no request when no account is connected', async () => {
    const t = await connected(false);
    assert.equal(await t.services.recordAppOwner(client), 'off');
    assert.equal(t.fake.state.ownerCalls.length, 0);
    await t.done();
  });

  it('never sends the secret over plain http to another machine', async () => {
    for (const url of ['http://services.test', 'http://127.0.0.1.services.test', 'http://192.168.1.5:3000']) {
      const t = await connected(true, url);
      await assert.rejects(t.services.recordAppOwner(client), (e: Error) => e instanceof TubError && !e.message.includes(client.secret));
      assert.equal(t.fake.state.ownerCalls.length, 0);
      await t.done();
    }
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
      const t = await connected(true, url);
      assert.equal(await t.services.recordAppOwner(client), 'recorded', url);
      await t.done();
    }
  });

  it('throws for any other answer, a redirect or no answer, with no secret and no server words in the message', async () => {
    const t = await connected();
    for (const owner of [400, 403, 409, 500, 503, { redirect: 302 }, { redirect: 307 }, 'unreachable'] as const) {
      t.fake.state.owner = owner;
      const err = await t.services.recordAppOwner(client).then(() => undefined, (e: unknown) => e);
      assert.ok(err instanceof TubError, String(JSON.stringify(owner)));
      assert.ok(!err.message.includes(client.secret) && !err.message.includes(KEY) && !err.message.includes('words from the server'), err.message);
      if (typeof owner === 'number') assert.equal(err.status, owner);
    }
    await t.done();
  });
});

describe('the store records the owner outside syncAuth', () => {
  const meta = { auth: { provider: 'sherlock', callbacks: ['/auth/callback'] } };
  type Auth = { provider: string; client?: string; redirects: string[]; owner?: string; ownerOf?: string };
  type Rec = { port: number; domain?: string; auth?: Auth };
  const setup = async (opts: { connect?: boolean } = {}) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-app-owner-store-'));
    const api = fakeAuthApis();
    await mkdir(path.join(root, 'p'));
    const providers = new Providers(path.join(root, 'p'), { fetch: api.fetchFn });
    await providers.init();
    const fake = fakeShebangServices();
    await mkdir(path.join(root, 's'));
    if (opts.connect !== false) {
      fake.state.keys.add('shebang_acct_test');
      await writeFile(path.join(root, 's', 'shebang-services.json'), JSON.stringify({ key: 'shebang_acct_test', connectedAt: new Date().toISOString() }));
    }
    const shebang = new ShebangServices(path.join(root, 's'), { url: 'https://services.test', fetch: fake.fetchFn as typeof fetch });
    await shebang.init();
    const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [20000, 20999], providers, shebang });
    const dir = path.join(root, 'notes');
    await mkdir(dir);
    await writeFile(path.join(dir, '.env'), '');
    const rec: Rec = { port: 20001, domain: 'a.example.com' };
    const priv = store as unknown as {
      syncAuth(n: string, d: string, m: unknown, r: Rec): Promise<unknown>;
      recordOwner(n: string, d: string, r: Rec): Promise<boolean>;
    };
    return {
      root, api, fake, dir, rec,
      envNow: async () => Object.fromEntries(parseEnv(await readFile(path.join(dir, '.env'), 'utf8'))),
      sync: () => priv.syncAuth('notes', dir, meta, rec),
      record: () => priv.recordOwner('notes', dir, rec),
      done: () => rm(root, { recursive: true, force: true }),
    };
  };

  it('records once after a new client, and a finished one is not asked again', async () => {
    const t = await setup();
    await t.sync();
    assert.equal(t.fake.state.ownerCalls.length, 0, 'syncAuth itself records nothing');
    assert.equal(await t.record(), true);
    assert.equal(t.rec.auth!.owner, 'recorded');
    assert.deepEqual(t.fake.state.ownerCalls.map((c) => c.body), [{ client_id: 'sh-1', client_secret: 'sh-secret-1' }]);
    assert.equal(await t.record(), false);
    assert.equal(t.fake.state.ownerCalls.length, 1);
    await t.done();
  });

  it('a tub that already has a client and no result gets one on a later deploy, with nothing else changed', async () => {
    const t = await setup();
    await t.sync();
    const before = structuredClone(t.rec.auth);
    await t.sync(); // an ordinary deploy: nothing changed
    await t.record();
    assert.deepEqual(t.rec.auth, { ...before, owner: 'recorded', ownerOf: 'sh-1' });
    await t.done();
  });

  it('a 409 is kept as owned', async () => {
    const t = await setup();
    await t.sync();
    t.fake.state.owner = 'owned';
    await t.record();
    assert.equal(t.rec.auth!.owner, 'owned');
    await t.done();
  });

  it('off or a failure stores nothing, never throws, and is tried again; the log holds the tub and status only', async () => {
    const t = await setup();
    await t.sync();
    const log = mock.method(console, 'error', () => {});
    try {
      for (const owner of [404, 501, 503, 'unreachable'] as const) {
        t.fake.state.owner = owner;
        assert.equal(await t.record(), false);
        assert.equal(t.rec.auth!.owner, undefined);
      }
      const lines = log.mock.calls.map((c) => String(c.arguments[0]));
      assert.equal(lines.length, 2, 'off is quiet; the two failures are logged');
      assert.match(lines[0], /^notes: .*503/);
      assert.match(lines[1], /^notes: /);
      assert.ok(lines.every((l) => !l.includes('sh-secret-1') && !l.includes('shebang_acct_test') && !l.includes('words from the server')));
    } finally {
      log.mock.restore();
    }
    t.fake.state.owner = 'ok';
    assert.equal(await t.record(), true);
    assert.equal(t.fake.state.ownerCalls.length, 5);
    await t.done();
  });

  it('asks only for a client the record names, with a secret and this instance\'s issuer, on an account that is connected', async () => {
    const t = await setup();
    await t.sync();
    const env = await readFile(path.join(t.dir, '.env'), 'utf8');
    // The .env holds another client than the record: nothing is sent.
    await writeFile(path.join(t.dir, '.env'), env.replace('SHEBANG_AUTH_CLIENT_ID=sh-1', 'SHEBANG_AUTH_CLIENT_ID=other'));
    assert.equal(await t.record(), false);
    // No secret.
    await writeFile(path.join(t.dir, '.env'), env.replace(/^SHEBANG_AUTH_CLIENT_SECRET=.*\n/m, ''));
    assert.equal(await t.record(), false);
    // Another issuer's client.
    await writeFile(path.join(t.dir, '.env'), env.replace(/^SHEBANG_AUTH_ISSUER=.*$/m, 'SHEBANG_AUTH_ISSUER=https://auth.elsewhere.example/auth/v1'));
    assert.equal(await t.record(), false);
    // No client in the record.
    await writeFile(path.join(t.dir, '.env'), env);
    delete t.rec.auth!.client;
    assert.equal(await t.record(), false);
    // Not the shebang account.
    t.rec.auth!.client = 'sh-1';
    t.rec.auth!.provider = 'custom';
    assert.equal(await t.record(), false);
    assert.equal(t.fake.state.ownerCalls.length, 0);
    await t.done();
    const off = await setup({ connect: false });
    await off.sync();
    assert.equal(await off.record(), false);
    assert.equal(off.fake.state.ownerCalls.length, 0);
    await off.done();
  });

  it('a new client joined to the old app keeps the result', async () => {
    const t = await setup();
    await t.sync();
    await t.record();
    t.rec.domain = 'b.example.com';
    await t.sync();
    assert.equal(t.api.s.joins.length, 1);
    assert.equal(t.rec.auth!.client, 'sh-2');
    assert.equal(t.rec.auth!.owner, 'recorded');
    assert.equal(await t.record(), false);
    assert.equal(t.fake.state.ownerCalls.length, 1);
    await t.done();
  });

  it('a new client that did not join starts again, so the next deploy records it', async () => {
    const t = await setup();
    await t.sync();
    await t.record();
    t.api.s.join = 'unsupported';
    t.rec.domain = 'b.example.com';
    await t.sync();
    assert.equal(t.rec.auth!.client, 'sh-2');
    assert.equal(t.rec.auth!.owner, undefined);
    assert.equal(await t.record(), true);
    assert.deepEqual(t.fake.state.ownerCalls.at(-1)!.body, { client_id: 'sh-2', client_secret: 'sh-secret-2' });
    await t.done();
  });

  it('a client the record did not name, or one with no old credentials, starts again', async () => {
    const t = await setup();
    await t.sync();
    await t.record();
    // The record names sh-1 but .env holds a secret for another client: the join is to that one's app.
    const file = path.join(t.dir, '.env');
    await writeFile(file, (await readFile(file, 'utf8')).replace('SHEBANG_AUTH_CLIENT_ID=sh-1', 'SHEBANG_AUTH_CLIENT_ID=sh-9').replace('sh-secret-1', 'sh-secret-9'));
    t.api.s.sherlockClients.push({ client_id: 'sh-9', client_secret: 'sh-secret-9', redirect_uris: [] } as never);
    t.rec.domain = 'b.example.com';
    await t.sync();
    assert.equal(t.api.s.joins.length, 1);
    assert.equal(t.rec.auth!.owner, undefined);
    await t.done();
  });

  it('a result for another client, or from before the client was saved with it, is asked for once more', async () => {
    // An older tubd copies the result along to a client that joined nothing; one from before has no client beside it.
    for (const ownerOf of ['sh-0', undefined]) {
      const t = await setup();
      await t.sync();
      t.rec.auth = { ...t.rec.auth!, owner: 'recorded', ...(ownerOf ? { ownerOf } : {}) };
      assert.equal(await t.record(), true, String(ownerOf));
      assert.deepEqual([t.rec.auth!.owner, t.rec.auth!.ownerOf], ['recorded', 'sh-1']);
      assert.equal(await t.record(), false);
      assert.equal(t.fake.state.ownerCalls.length, 1);
      await t.done();
    }
  });

  it('an address change does not make a result for another client count', async () => {
    const t = await setup();
    await t.sync();
    t.rec.auth = { ...t.rec.auth!, owner: 'recorded', ownerOf: 'sh-0' };
    t.rec.domain = 'b.example.com';
    await t.sync();
    assert.equal(t.api.s.joins.length, 1);
    assert.equal(await t.record(), true);
    await t.done();
  });

  it('a change of provider and back does not carry the result along', async () => {
    const t = await setup();
    await t.sync();
    await t.record();
    // Another provider, then the shebang account again: a fresh record.
    t.rec.auth = { provider: 'custom', redirects: [] };
    await t.sync();
    assert.equal(t.rec.auth!.provider, 'sherlock');
    assert.equal(t.rec.auth!.owner, undefined);
    await t.done();
  });
});

describe('keeping a file to put it back', () => {
  const TEXT = "# mine\nA='a$b #c'\nB=\"it's $5\"\n\n  C = spaced  \nD=last without a newline";
  const setup = async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-keep-'));
    const [dir, via] = [path.join(root, 'tub'), path.join(root, 'staging')];
    for (const d of [dir, via]) await mkdir(d);
    return { dir, via, file: path.join(dir, '.env'), done: () => rm(root, { recursive: true, force: true }) };
  };

  it('puts it back byte for byte with its mode, and leaves no copy', async () => {
    const t = await setup();
    await writeFile(t.file, TEXT);
    await chmod(t.file, 0o640);
    const putBack = await keepFile(t.file, t.via);
    await rm(t.file);
    await writeFile(t.file, 'A=other\n', { mode: 0o600 });
    await putBack();
    assert.equal(await readFile(t.file, 'utf8'), TEXT);
    assert.equal((await stat(t.file)).mode & 0o777, 0o640);
    assert.deepEqual([await readdir(t.dir), await readdir(t.via)], [['.env'], []]);
    // One that not even its owner may write.
    await chmod(t.file, 0o400);
    const strict = await keepFile(t.file, t.via);
    await rm(t.file);
    await strict();
    assert.equal(await readFile(t.file, 'utf8'), TEXT);
    assert.equal((await stat(t.file)).mode & 0o777, 0o400);
    await t.done();
  });

  it('does not write one that is as it was', async () => {
    const t = await setup();
    await writeFile(t.file, TEXT);
    const { ino, mtimeMs } = await stat(t.file);
    await (await keepFile(t.file, t.via))();
    const now = await stat(t.file);
    assert.deepEqual([now.ino, now.mtimeMs], [ino, mtimeMs]);
    await t.done();
  });

  it('puts back one that was deleted, and takes away one that was not there', async () => {
    const t = await setup();
    const none = await keepFile(t.file, t.via);
    await none(); // still not there: nothing to do
    await writeFile(t.file, TEXT);
    const some = await keepFile(t.file, t.via);
    await rm(t.file);
    await some();
    assert.equal(await readFile(t.file, 'utf8'), TEXT);
    await none();
    assert.deepEqual(await readdir(t.dir), []);
    await t.done();
  });

  it('the file as it is now stays when it can\'t be put back', async () => {
    const t = await setup();
    await writeFile(t.file, TEXT);
    const putBack = await keepFile(t.file, t.via);
    await writeFile(t.file, 'A=new\n');
    await chmod(t.dir, 0o500);
    try {
      await assert.rejects(putBack());
    } finally {
      await chmod(t.dir, 0o700);
    }
    assert.equal(await readFile(t.file, 'utf8'), 'A=new\n');
    assert.deepEqual(await readdir(t.via), []);
    // The copy is only ever made in the other folder.
    await chmod(t.via, 0o500);
    try {
      await assert.rejects(putBack());
    } finally {
      await chmod(t.via, 0o700);
    }
    assert.equal(await readFile(t.file, 'utf8'), 'A=new\n');
    await t.done();
  });
});

describe('address changes and deploys through the store, with stand-ins for Docker and the tunnel', () => {
  // Values Docker Compose reads differently without their quotes.
  const MINE = "# mine\nTUB_AUTH_SECRET='a$b #c'\nCLERK_SECRET_KEY=\"sk $1 # x\"\nOTHER='it is  $mine'\n";
  const TUB = 'name: notes\npublic: { service: web, port: 80 }\n';
  const AUTH = 'account: /account\nauth: shebang\n';
  const setup = async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-app-identity-e2e-'));
    const api = fakeAuthApis();
    await mkdir(path.join(root, 'p'));
    const providers = new Providers(path.join(root, 'p'), { fetch: api.fetchFn });
    await providers.init();
    /** What each start saw in .env. */
    const starts: (string | undefined)[] = [];
    const fail = { addRecord: false };
    const nothing = async () => {};
    const edge = {
      enabled: true, network: 'edge-test', domains: ['example.com'],
      hostname: (label: string) => `${label}.example.com`,
      refreshFriend: nothing, checkFree: nothing, ensureNetwork: nothing, setRoutes: nothing, removeRecord: nothing,
      addRecord: async () => { if (fail.addRecord) throw new TubError(502, 'no record'); },
    };
    const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [20000, 20999], providers, edge: edge as never });
    await store.init();
    const dir = path.join(store.tubsDir, 'notes');
    const file = path.join(dir, '.env');
    const env = () => readFile(file, 'utf8').catch(() => undefined);
    type Auth = { provider: string; client?: string; redirects: string[] };
    type Rec = { port: number; domain?: string; addresses?: { host: string }[]; auth?: Auth };
    const priv = store as unknown as {
      compose(): unknown;
      syncAuth(...a: unknown[]): Promise<unknown>;
      deployStaged(n: string, staging: string, o: unknown): Promise<{ warnings: { message: string }[] }>;
      state: { read(): Promise<{ tubs: Record<string, Rec> }> };
    };
    priv.compose = () => ({
      up: async () => void starts.push(await env()),
      ps: async () => [],
      config: async () => ({ services: { web: { image: 'nginx' } } }),
      exportConfig: async () => ({ services: { web: { image: 'nginx' } } }),
    });
    const folder = async (to: string, meta: string) => {
      await mkdir(to, { recursive: true });
      await writeFile(path.join(to, 'compose.yaml'), 'services:\n  web:\n    image: nginx\n    environment: [SHEBANG_AUTH_CLIENT_ID]\n');
      await writeFile(path.join(to, 'tub.yaml'), meta);
    };
    await folder(dir, TUB + AUTH);
    await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify({ tubs: { notes: { port: 20001, fixedPorts: [], createdAt: '2026-12-26T00:00:00Z' } } }));
    const rec = async () => (await priv.state.read()).tubs.notes;
    /** syncAuth does its work, then the change fails. */
    const failAfterAuth = () => {
      const real = priv.syncAuth.bind(store);
      priv.syncAuth = async (...a) => { await real(...a); throw new TubError(502, 'after the sign-in values'); };
      return () => void (priv.syncAuth = real);
    };
    const deploy = async () => {
      const staging = path.join(root, 'staging');
      await folder(staging, TUB + AUTH);
      try {
        return (await priv.deployStaged('notes', staging, { message: 'test' })).warnings.map((w) => w.message);
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    };
    return { store, api, file, env, rec, starts, fail, failAfterAuth, deploy, done: () => rm(root, { recursive: true, force: true }) };
  };

  it('an address change that fails after the sign-in values were written puts .env back byte for byte, before the tub starts again', async () => {
    const t = await setup();
    await writeFile(t.file, MINE, { mode: 0o640 });
    await chmod(t.file, 0o640);
    t.fail.addRecord = true;
    // The first address, then a change from one address to another.
    await rejectsWith(t.store.setDomain('notes', 'a'), 502, /^no record$/);
    assert.match(t.starts[0]!, /SHEBANG_AUTH_CLIENT_ID=sh-1/, 'the step that failed came after the values were written');
    assert.equal(await t.env(), MINE);
    assert.equal(t.starts.at(-1), MINE);
    assert.equal((await stat(t.file)).mode & 0o777, 0o640);
    t.fail.addRecord = false;
    await t.store.setDomain('notes', 'a');
    const [before, rec] = [await t.env(), await t.rec()];
    assert.ok(before!.startsWith(MINE));
    t.fail.addRecord = true;
    await rejectsWith(t.store.setDomain('notes', 'b'), 502, /^no record$/);
    assert.equal(await t.env(), before);
    assert.equal(t.starts.at(-1), before);
    assert.deepEqual(await t.rec(), rec);
    await t.done();
  });

  it('the copy that puts .env back is never in the tub\'s folder, where its history or a template would take it along', async () => {
    const t = await setup();
    await writeFile(t.file, MINE);
    t.fail.addRecord = true;
    const seen = new Set<string>();
    const watcher = watch(path.dirname(t.file), (_, name) => void seen.add(String(name)));
    try {
      await rejectsWith(t.store.setDomain('notes', 'a'), 502, /^no record$/);
      // Events come in order: once this one is here, so are those before it.
      await writeFile(path.join(path.dirname(t.file), 'last'), '');
      for (let i = 0; i < 100 && !seen.has('last'); i++) await new Promise((r) => setTimeout(r, 20));
    } finally {
      watcher.close();
    }
    assert.ok(seen.has('last') && seen.has('.env'));
    assert.deepEqual([...seen].filter((n) => /^\.env./.test(n)), []);
    assert.equal(await t.env(), MINE);
    assert.deepEqual(await readdir(path.join(t.store.stateDir, 'staging')), []);
    await t.done();
  });

  it('a tub that had no .env has none after the change fails', async () => {
    const t = await setup();
    t.fail.addRecord = true;
    await rejectsWith(t.store.setDomain('notes', 'a'), 502, /^no record$/);
    assert.match(t.starts[0]!, /SHEBANG_AUTH_CLIENT_ID=sh-1/);
    assert.equal(await t.env(), undefined);
    await t.done();
  });

  it('adding, removing or taking down addresses leaves .env as it was when the sign-in step fails', async () => {
    const t = await setup();
    await writeFile(t.file, MINE);
    await t.store.setDomain('notes', 'a');
    await t.store.addAddress('notes', 'b');
    const before = await t.env();
    const works = t.failAfterAuth();
    await rejectsWith(t.store.addAddress('notes', 'c'), 502, /^after the sign-in values$/);
    assert.equal(await t.env(), before, 'added');
    assert.equal(t.starts.at(-1), before);
    await t.store.removeAddress('notes', 'b');
    assert.equal(await t.env(), before, 'removed');
    assert.equal(t.starts.at(-1), before);
    await t.store.clearDomain('notes');
    assert.equal(await t.env(), before, 'taken down');
    works();
    await t.done();
  });

  it('after one of its addresses is removed, a tub whose client was deleted is refused a deploy with the way out of it', async () => {
    const t = await setup();
    await t.store.setDomain('notes', 'a');
    await t.store.addAddress('notes', 'b');
    t.api.s.sherlockClients.length = 0;
    await rejectsWith(t.store.setDomain('notes', 'c'), 502, GONE);
    await t.store.removeAddress('notes', 'b');
    for (let i = 0; i < 2; i++) await rejectsWith(t.deploy(), 502, GONE);
    await t.done();
  });

  it('a deploy says that a tub without its old secret starts as a new app', async () => {
    const t = await setup();
    await t.store.setDomain('notes', 'a');
    await t.store.addAddress('notes', 'b');
    assert.ok(!(await t.deploy()).includes(SECRET_GONE));
    // An address went while the account server was away, so the next deploy makes the new client.
    t.api.s.join = 'unreachable';
    await t.store.removeAddress('notes', 'b');
    t.api.s.join = 'ok';
    await writeFile(t.file, (await t.env())!.replace(/^SHEBANG_AUTH_CLIENT_SECRET=.*\n/m, ''));
    assert.ok((await t.deploy()).includes(SECRET_GONE));
    assert.ok(!(await t.deploy()).includes(SECRET_GONE));
    await t.done();
  });
});
