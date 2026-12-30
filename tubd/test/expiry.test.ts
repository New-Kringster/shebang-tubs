// Things that stop working at a time: agent keys with an expiry, and the
// GitHub token (GitHub says when, on every answer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentKeys } from '../src/agents.ts';
import { GitHub, tokenExpiry } from '../src/modules/github/github.ts';
import { at } from './fakes.ts';

const DAY = 86_400_000;

async function signIn(agents: AgentKeys, name: string, days?: number) {
  const login = agents.start(name, 'http://localhost');
  const k = await agents.approve(login.userCode, name, undefined, days);
  const t = await agents.token(login.deviceCode);
  assert.ok(t.ok);
  return { id: k.id, key: t.key, k };
}

test('an agent key with an expiry stops working at it; without one it never does', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-expiry-'));
  try {
    const agents = new AgentKeys(dir);
    await agents.init();
    const forever = await signIn(agents, 'forever');
    const month = await signIn(agents, 'month', 30);
    assert.equal(forever.k.expiresAt, undefined);
    const left = Date.parse(month.k.expiresAt!) - Date.now();
    assert.ok(left > 29.9 * DAY && left <= 30 * DAY, `${left / DAY} days`);
    assert.ok(agents.check(month.key));

    // Expired: the key is refused, as if it never existed.
    const was = Date.now;
    Date.now = () => was() + 31 * DAY;
    try {
      assert.equal(agents.check(month.key), undefined);
      assert.ok(agents.check(forever.key));
    } finally {
      Date.now = was;
    }

    // Changed, and taken away; both saved.
    const k = await agents.setExpiry(forever.id, 2);
    assert.ok(Date.parse(k.expiresAt!) - Date.now() <= 2 * DAY);
    await agents.setExpiry(month.id, null);
    const again = new AgentKeys(dir);
    await again.init();
    assert.deepEqual(again.list().map((x) => [x.name, !!x.expiresAt]).sort(), [['forever', true], ['month', false]]);
    await assert.rejects(agents.setExpiry(forever.id, 0), /days is 1 to 365/);
    await assert.rejects(agents.setExpiry(forever.id, 400), /days is 1 to 365/);
    await assert.rejects(agents.setExpiry('nope', 3), /no agent key nope/);
    await assert.rejects(signIn(agents, 'bad', 1.5), /days is 1 to 365/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('GitHub\'s expiry header, in UTC or with an offset', () => {
  assert.equal(tokenExpiry('2026-12-31 00:00:00 UTC'), '2026-12-31T00:00:00.000Z');
  assert.equal(tokenExpiry('2027-01-10 10:00:00 -0700'), '2027-01-10T17:00:00.000Z');
  assert.equal(tokenExpiry('2027-01-10 10:00:00 +0530'), '2027-01-10T04:30:00.000Z');
  assert.equal(tokenExpiry(null), undefined);
  assert.equal(tokenExpiry('soon'), undefined);
});

test('a GitHub token\'s expiry is kept from the first answer and follows later ones', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-gh-expiry-'));
  try {
    let expiry: string | undefined = '2027-01-10 10:00:00 UTC';
    const fetchFn = (async (url: string) => {
      const headers: Record<string, string> = { 'content-type': 'application/json', ...(expiry ? { 'github-authentication-token-expiration': expiry } : {}) };
      if (String(url).endsWith('/user')) return new Response(JSON.stringify({ login: 'octo', id: 1 }), { headers });
      return new Response('[]', { headers });
    }) as typeof fetch;
    const gh = new GitHub(at(dir), { api: 'https://api.github.test', fetch: fetchFn });
    await gh.init();
    await gh.useToken('ghp_' + 'a'.repeat(36));
    assert.equal(gh.status().expiresAt, '2027-01-10T10:00:00.000Z');
    expiry = '2027-03-01 00:00:00 UTC';
    await gh.repos();
    assert.equal(gh.status().expiresAt, '2027-03-01T00:00:00.000Z');
    const saved = JSON.parse(await readFile(path.join(dir, 'github.json'), 'utf8')) as { expiresAt?: string };
    assert.equal(saved.expiresAt, '2027-03-01T00:00:00.000Z');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
