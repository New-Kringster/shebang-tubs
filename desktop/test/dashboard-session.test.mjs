import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { DashboardSessions } from '../src/dashboard-session.mjs';

const day = 86400;
const origin = 'https://studio.tubs.dev';
function fixture() {
  let active = true;
  const now = Math.floor(Date.now() / 1000);
  const call = Promise.withResolvers();
  const calls = [],
    changes = [];
  const sessions = new DashboardSessions(async (url, options) => {
    calls.push({ url, ...options });
    return call.promise;
  });
  const cookie = { value: 'demo', httpOnly: true, hostOnly: true, path: '/', secure: true, expirationDate: now + day };
  const jar = {
    async get({ url, name }) {
      assert.equal(url, origin + '/v1/session');
      assert.equal(name, '__Host-tubd_session');
      return [cookie];
    },
    async set(c) {
      changes.push(c);
    },
    async flushStore() {
      changes.push('flushed');
    },
  };
  return {
    calls,
    changes,
    cookie,
    now,
    read: () => sessions.read(jar, origin, () => active),
    park: () => {
      active = false;
    },
    respond: async (seconds = 30 * day) => {
      call.resolve({ ok: true, data: { seconds } });
      await tick();
    },
  };
}

test('a foreground dashboard renews once and preserves the host-only cookie and isolation', async () => {
  const f = fixture();
  assert.equal(await f.read(), '__Host-tubd_session=demo');
  await f.read();
  assert.deepEqual(f.calls, [
    {
      url: origin + '/v1/session/renew',
      method: 'POST',
      headers: { cookie: '__Host-tubd_session=demo', 'x-tubd-csrf': '1' },
    },
  ]);
  await f.respond();
  const [cookie, flushed] = f.changes;
  assert.equal(flushed, 'flushed');
  assert(cookie.expirationDate >= f.now + 30 * day - 60 && cookie.expirationDate <= f.now + 30 * day);
  assert.deepEqual(cookie, {
    url: origin,
    name: '__Host-tubd_session',
    value: 'demo',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    expirationDate: cookie.expirationDate,
  });
});

test('no extension from background polling, session-only cookies or untrusted cookies', async () => {
  const f = fixture();
  delete f.cookie.expirationDate;
  await f.read();
  f.cookie.expirationDate = f.now + 30 * day;
  await f.read();
  f.cookie.expirationDate = f.now + day;
  f.cookie.hostOnly = false;
  assert.equal(await f.read(), undefined);
  f.cookie.hostOnly = true;
  f.park();
  await f.read();
  assert.equal(f.calls.length, 0);
});

test('a response cannot replace a changed cookie, bypass sign-out or extend an invalid lifetime', async () => {
  for (const change of ['park', 'replace', 'remove', 'malformed', 'shorter']) {
    const f = fixture();
    await f.read();
    if (change === 'park') f.park();
    if (change === 'replace') f.cookie.value = 'different';
    if (change === 'remove') f.cookie.httpOnly = false;
    await f.respond(change === 'malformed' ? 31 * day : change === 'shorter' ? 3600 : 30 * day);
    assert.deepEqual(f.changes, [], change);
  }
});
