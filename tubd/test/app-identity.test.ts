// A tub's new sign-in client joins the old one's app, so its users keep their IDs.
// Providers and the store's syncAuth against the stand-in for the shebang account.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { TubError } from '../src/errors.ts';
import { parseEnv } from '../src/env.ts';
import { Providers } from '../src/providers.ts';
import { TubStore } from '../src/store.ts';
import * as storeMod from '../src/store.ts';
import { fakeAuthApis } from './fakes.ts';

// The reasons a join failed are logged; the tests that look at them install their own spy.
mock.method(console, 'error', () => {});
const cb = (host: string) => [`https://${host}/auth/callback`];
const rejectsWith = (p: Promise<unknown>, status: number, match: RegExp) =>
  assert.rejects(p, (e: unknown) => e instanceof TubError && e.status === status && match.test(e.message));
const STOP = /^Couldn't keep notes's users at its new address\. Nothing changed\. Try the deploy again\.$/;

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
    await rejectsWith(t.p.readdress('sherlock', 'notes', t.old.id, cb('b.example.com'), [], { ...t.old, secret: 'wrong' }), 502, STOP);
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
    await rejectsWith(t.p.provision('sherlock', 'notes', cb('b.example.com'), [], dead), 502, STOP);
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
    const sync = (r: Rec) => (store as unknown as { syncAuth(n: string, d: string, m: unknown, r: Rec): Promise<unknown> }).syncAuth('notes', dir, meta, r);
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

  it('says so when the record names a client whose secret is gone, and starts a new app', async () => {
    const t = await withClient();
    await writeFile(path.join(t.dir, '.env'), (await readFile(path.join(t.dir, '.env'), 'utf8')).replace(/^SHEBANG_AUTH_CLIENT_SECRET=.*\n/m, ''));
    const log = mock.method(console, 'error', () => {});
    try {
      t.rec.domain = 'b.example.com';
      await t.sync(t.rec);
      const lines = log.mock.calls.map((c) => String(c.arguments[0]));
      assert.equal(lines.length, 1);
      assert.match(lines[0], /^notes: .*new app because its old sign-in secret is gone/);
    } finally {
      log.mock.restore();
    }
    assert.equal(t.api.s.joins.length, 0);
    assert.equal((await t.envNow()).SHEBANG_AUTH_CLIENT_ID, 'sh-2');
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

  it('puts the sign-in values back after a failed address change, with no call and every other line as it was', async () => {
    const t = await withClient();
    const file = path.join(t.dir, '.env');
    await writeFile(file, `# mine\nA=1\n${await readFile(file, 'utf8')}Z=last\n`);
    const before = await readFile(file, 'utf8');
    const saved = await storeMod.snapshotEnv(file, storeMod.AUTH_ENV_KEYS);
    t.rec.domain = 'b.example.com';
    await t.sync(t.rec);
    assert.notEqual(await readFile(file, 'utf8'), before);
    const calls = t.api.s.joins.length + t.api.s.sherlockClients.length;
    await storeMod.restoreEnv(file, saved);
    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal(t.api.s.joins.length + t.api.s.sherlockClients.length, calls, 'restoring called no server');
    // A key the tub did not have is taken out again.
    await writeFile(file, '# mine\nA=1\n');
    const bare = await storeMod.snapshotEnv(file, storeMod.AUTH_ENV_KEYS);
    await t.sync({ port: 20001, domain: 'c.example.com' });
    await storeMod.restoreEnv(file, bare);
    assert.equal(await readFile(file, 'utf8'), '# mine\nA=1\n');
    await t.done();
  });

  it('a tub whose record names the client in .env stops when the server does not know it', async () => {
    const t = await withClient();
    t.api.s.sherlockClients.splice(0, 1);
    t.rec.domain = 'b.example.com';
    await rejectsWith(t.sync(t.rec), 502, STOP);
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
