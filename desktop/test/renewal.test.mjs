import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AccountStore, credentials, SessionExpired } from '../src/account-store.mjs';
import { signIn, Sync } from '../src/connect.mjs';
import { Fleet } from '../src/fleet.mjs';

const id = 'i_' + 'a'.repeat(20);
const original = () => ({
  subject: 'owner',
  label: 'old',
  accessToken: 'initial-access',
  clientId: 'desktop',
  refreshToken: 'initial-refresh',
  refreshAt: 0,
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tubs-session-test-'));
  const state = { subject: 'owner', me: 200, grant: 200, fleet: 200, calls: [], lists: [], writes: 0 };
  const server = createServer(async (req, res) => {
    const reply = (code, body = {}) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    let data = '';
    for await (const chunk of req) data += chunk;
    if (req.url === '/.well-known/openid-configuration')
      return reply(200, {
        issuer: origin,
        authorization_endpoint: origin + '/authorize',
        userinfo_endpoint: origin + '/me',
        token_endpoint: state.endpoint ?? origin + '/token',
      });
    if (req.url === '/oauth/clients/register') {
      state.client = JSON.parse(data);
      return reply(200, { client_id: 'desktop' });
    }
    if (req.url === '/token') {
      const form = Object.fromEntries(new URLSearchParams(data));
      if (form.grant_type === 'authorization_code')
        return reply(200, {
          access_token: 'initial-access',
          refresh_token: 'initial-refresh',
          expires_in: 3600,
        });
      state.calls.push(form);
      if (state.wait) {
        state.received.resolve();
        await state.wait.promise;
      }
      if (state.grant !== 200) return reply(state.grant, { error: 'invalid_grant' });
      return reply(200, {
        access_token: 'new-access-' + state.calls.length,
        refresh_token: 'new-refresh-' + state.calls.length,
        expires_in: 3600,
      });
    }
    if (req.url === '/me') {
      state.userToken = req.headers.authorization;
      return reply(state.me, { sub: state.subject, ...(state.person ?? { email: 'me@example.test' }) });
    }
    if (req.url === '/v1/fleet') {
      state.lists.push(req.headers.authorization);
      if (state.rejectOld && req.headers.authorization === 'Bearer initial-access') return reply(401);
      return reply(state.fleet, { instances: [{ id, name: 'testtub', status: state.online ? 'online' : 'disabled' }] });
    }
    if (req.url === '/v1/fleet/' + id + '/actions') {
      if (JSON.parse(data).op === 'list') return reply(200, { tubs: [{ name: 'example', state: 'stopped' }] });
      state.writes++;
      return reply(401);
    }
    return reply(404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    state.wait?.resolve();
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });
  // In-memory stand-in for the OS keyring. The profile only sees an opaque handle.
  const memory = new Map();
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: value => {
      const handle = String(memory.size);
      memory.set(handle, value);
      return Buffer.from(handle);
    },
    decryptString: bytes => memory.get(bytes.toString()),
  };
  const store = () => new AccountStore(dir, storage, origin, 'darwin');
  const vault = store();
  const fleet = new Fleet(
    [],
    () => {},
    async () => undefined,
    origin,
  );
  return { state, origin, vault, store, fleet, signal: new AbortController().signal };
}

test('a locked keychain can recover without signing in or losing the last encrypted checkpoint', async t => {
  const { vault, store, signal } = await fixture(t);
  const account = original();
  assert(vault.save(account, false));
  const checkpoint = await readFile(vault.path);
  const next = store();
  const storage = vault.storage;
  const unlock = storage.decryptString;
  storage.isEncryptionAvailable = () => false;
  assert.equal(vault.save(account, false), false);
  assert.deepEqual(await readFile(vault.path), checkpoint);
  await assert.rejects(next.resume(signal), /keychain/);
  storage.isEncryptionAvailable = () => true;
  next.retryKeychain();
  storage.decryptString = () => { throw new Error('locked'); };
  await assert.rejects(next.resume(signal), /locked/);
  storage.decryptString = unlock;
  assert.equal(next.keychainPaused, true);
  await assert.rejects(next.resume(signal), /paused/);
  next.retryKeychain();
  assert.deepEqual(await readFile(vault.path), checkpoint);
  const saved = await next.resume(signal);
  assert.equal(saved.account.subject, account.subject);
  assert.notEqual(saved.account.refreshToken, account.refreshToken);
  assert.notDeepEqual(await readFile(vault.path), checkpoint);
  storage.isEncryptionAvailable = () => false;
  assert.equal(next.save(saved.account, true), false);
  await assert.rejects(stat(vault.path), { code: 'ENOENT' });
});

test('a failed account switch never resurrects the previous profile', async t => {
  const { vault, store, signal } = await fixture(t);
  assert(vault.save(original(), false));
  vault.storage.encryptString = () => { throw new Error('locked'); };
  assert.equal(vault.save({ ...original(), subject: 'different' }, false), false);
  assert.equal(await store().resume(signal), undefined);
});

test('public PKCE client requests renewable credentials and keeps the browser callback local', async t => {
  const { origin, state, signal } = await fixture(t);
  const account = await signIn(
    async url => {
      const login = new URL(url);
      assert.equal(login.origin, origin);
      const callback = new URL(login.searchParams.get('redirect_uri'));
      assert.equal(callback.hostname, '127.0.0.1');
      callback.search = new URLSearchParams({ state: login.searchParams.get('state'), code: 'approved' });
      assert.equal((await fetch(callback)).status, 200);
    },
    signal,
    origin,
  );
  assert.deepEqual(state.client.grant_types, ['authorization_code', 'refresh_token']);
  assert.equal(state.client.token_endpoint_auth_method, 'none');
  assert.equal(account.refreshToken, 'initial-refresh');
  assert.equal(account.clientId, 'desktop');
  assert(account.refreshAt > Date.now() + 3300_000 && account.refreshAt <= Date.now() + 3480_000);
  assert.deepEqual(credentials({ access_token: 'legacy' }, 'desktop'), { accessToken: 'legacy' });
});

test('the account is shown by its name, then its email, and never by its ID', async t => {
  const { origin, state, store, signal } = await fixture(t);
  const open = async url => {
    const login = new URL(url).searchParams;
    await fetch(login.get('redirect_uri') + '?' + new URLSearchParams({ state: login.get('state'), code: 'approved' }));
  };
  const cases = [
    [{ name: 'Sam Rivers', email: 'sam@example.test' }, 'Sam Rivers'],
    [{ name: 'Sam Rivers' }, 'Sam Rivers'],
    [{ name: null, email: 'sam@example.test' }, 'sam@example.test'],
    [{ name: ' ' }, 'Shebang account'],
    [{}, 'Shebang account'],
  ];
  for (const [person, label] of cases) {
    state.person = person;
    assert.equal((await signIn(open, signal, origin)).label, label);
    const account = { ...original(), label: undefined, refreshAt: undefined };
    await store().token(account, { signal, verify: true });
    assert.equal(account.label, label);
  }
  // A check that says neither keeps what was known.
  const known = { ...original(), label: 'Sam Rivers', refreshAt: undefined };
  await store().token(known, { signal, verify: true });
  assert.equal(known.label, 'Sam Rivers');
});

test('one renewal covers simultaneous Fleet and defaults reads, including waking after an hour', async t => {
  const { state, vault, fleet } = await fixture(t);
  const account = original();
  account.authorize = rejected => vault.token(account, { rejected });
  const reads = [];
  const sync = new Sync(account, ({ accessToken }) => ({
    get: async () => {
      reads.push(accessToken);
      return { status: 'ok', revision: 1, preferences: { version: 1 } };
    },
  }));
  await Promise.all([fleet.discover(account), sync.run('get', { version: 1 }), vault.token(account)]);
  assert.deepEqual(state.calls, [{ grant_type: 'refresh_token', client_id: 'desktop', refresh_token: 'initial-refresh' }]);
  assert.deepEqual(reads, ['new-access-1']);
  assert.deepEqual(state.lists, ['Bearer new-access-1']);
  assert.equal(fleet.view()[0].name, 'testtub');
  assert.equal(fleet.view()[0].status, 'Disabled');
  assert.equal(await account.authorize('initial-access'), 'new-access-1');
  account.refreshAt = 0;
  await Promise.all([fleet.discover(account), sync.run('get', { version: 1 })]);
  assert.equal(state.calls.length, 2);
  assert.equal(state.calls[1].refresh_token, 'new-refresh-1');
  assert.equal(reads.at(-1), 'new-access-2');
  assert.equal(fleet.view().length, 1);
});

test('resume preserves the hidden Fleet choice and sync checkpoint, including interruption after rotation', async t => {
  const { signal, vault, store, state } = await fixture(t);
  const defaultsSync = { enabled: true, base: { version: 1, view: 'table' } };
  assert(vault.save(original(), true, defaultsSync));
  state.me = 503;
  await assert.rejects(vault.resume(signal));
  assert.equal(state.calls.length, 1);
  assert.equal((await stat(vault.path)).mode & 0o777, 0o600);
  assert(!/access|refresh|owner/.test(await readFile(vault.path, 'utf8')));
  state.me = 200;
  const saved = await store().resume(signal);
  assert.equal(state.calls.length, 1);
  assert.equal(saved.account.accessToken, 'new-access-1');
  assert.equal(saved.account.refreshToken, 'new-refresh-1');
  assert.equal(saved.account.pending, undefined);
  assert.equal(saved.paused, true);
  assert.deepEqual(saved.defaultsSync, defaultsSync);
  assert.equal((await store().resume(signal)).account.refreshToken, 'new-refresh-1');
});

test('temporary failures keep the login, a revoked grant clears it, an account mismatch never reaches Fleet', async t => {
  const { signal, vault, state, fleet } = await fixture(t);
  assert(vault.save(original(), false));
  state.grant = 503;
  await assert.rejects(vault.resume(signal));
  assert.equal(vault.expired, undefined);
  await stat(vault.path);
  state.grant = 400;
  assert.equal(await vault.resume(signal), undefined);
  assert.deepEqual(vault.expired, { subject: 'owner', paused: false, saved: undefined });
  await assert.rejects(stat(vault.path));
  state.grant = 200;
  state.subject = 'somebody-else';
  const account = original();
  account.authorize = () => vault.token(account);
  await assert.rejects(fleet.discover(account), SessionExpired);
  assert.deepEqual(state.lists, []);
  assert.equal(account.accessToken, 'initial-access');
  assert(vault.save(original(), false));
  assert.equal(await vault.resume(signal), undefined);
  await assert.rejects(stat(vault.path));
});

test('an early 401 retries a directory read once and never replays a command', async t => {
  const { state, vault, fleet } = await fixture(t);
  const account = { ...original(), refreshAt: Date.now() + 500000 };
  account.authorize = rejected => vault.token(account, { rejected });
  state.rejectOld = state.online = true;
  await fleet.discover(account);
  assert.deepEqual(state.lists, ['Bearer initial-access', 'Bearer new-access-1']);
  await fleet.action({ id: 'portal-' + id, op: 'list' });
  await assert.rejects(fleet.action({ id: 'portal-' + id, op: 'start', name: 'example' }));
  assert.equal(state.writes, 1);
  assert.equal(state.calls.length, 2);
  assert.deepEqual(fleet.view(), []);
  await fleet.discover(account);
  assert.equal(fleet.view()[0].name, 'testtub');
  assert.equal(fleet.view()[0].tubs, undefined);
});

test('aborting an in-flight rotation cannot recreate a signed-out account', async t => {
  const { state, vault } = await fixture(t);
  const controller = new AbortController();
  state.received = Promise.withResolvers();
  state.wait = Promise.withResolvers();
  const account = original();
  const task = vault.token(account, { signal: controller.signal, save: () => vault.save(account, false) });
  await state.received.promise;
  controller.abort();
  vault.forget();
  state.wait.resolve();
  await assert.rejects(task);
  assert.equal(account.accessToken, 'initial-access');
  await assert.rejects(stat(vault.path));
});

test('a discovery document cannot send a refresh token to another origin', async t => {
  const { state, vault } = await fixture(t);
  state.endpoint = 'https://other.invalid/token';
  await assert.rejects(vault.token(original()));
  assert.equal(state.calls.length, 0);
});

test('a denied Mac prompt pauses background reads and writes until an explicit retry', async t => {
  const { vault, store, signal } = await fixture(t);
  const account = original();
  assert(vault.save(account, false));
  const next = store();
  const { encryptString, decryptString } = vault.storage;
  let reads = 0, writes = 0;
  vault.storage.decryptString = bytes => {
    if (++reads === 1) throw Error('denied');
    return decryptString(bytes);
  };
  await assert.rejects(next.resume(signal), /denied/);
  for (let n = 0; n < 5; n++) await assert.rejects(next.resume(signal), /paused/);
  assert.equal(reads, 1);
  next.retryKeychain();
  const result = await next.resume(signal);
  assert.equal(result.account.subject, 'owner');
  assert.equal(reads, 2);
  vault.storage.encryptString = data => {
    if (++writes === 1) throw Error('denied');
    return encryptString(data);
  };
  for (let n = 0; n < 5; n++) assert.equal(next.save(result.account, false), false);
  assert.equal(writes, 1);
  next.retryKeychain();
  assert(next.save(result.account, false));
  assert.equal(writes, 2);
});

test('offline restore retries only the network and rechecks a replaced encrypted login', async t => {
  const { vault, store, state, signal } = await fixture(t);
  assert(vault.save(original(), false));
  const next = store();
  const { decryptString } = vault.storage;
  let prompts = 0;
  vault.storage.decryptString = bytes => { prompts++; return decryptString(bytes); };
  state.me = 503;
  for (let n = 0; n < 3; n++) await assert.rejects(next.resume(signal));
  assert.equal(prompts, 1);
  assert.equal(state.calls.length, 1, 'rotated once');
  assert.equal(next.keychainPaused, false);
  state.me = 200;
  assert(vault.save({ ...original(), subject: 'other' }, true));
  assert.equal(await next.resume(signal), undefined);
  assert.equal(prompts, 2);
  assert.equal(next.expired.subject, 'other');
});
