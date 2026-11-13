import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Auth, AuthError, hashPassword, verifyPassword } from '../src/auth.ts';

const PW = 'correct horse battery';

async function rejects(p: Promise<unknown>, status: number): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof AuthError && e.status === status);
}

describe('passwords', () => {
  it('verifies the right password and rejects others', async () => {
    const h = await hashPassword(PW);
    assert.equal(await verifyPassword(PW, h), true);
    assert.equal(await verifyPassword(PW + 'x', h), false);
    assert.equal(await verifyPassword(PW, 'garbage'), false);
  });
});

describe('Auth', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-'));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('creates a private API key and a setup code on first start', async () => {
    const auth = new Auth(dir);
    const init = await auth.init();
    assert.match(init.createdKey ?? '', /^tubd_/);
    assert.match(init.setupCode ?? '', /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal((await stat(path.join(dir, 'api-key'))).mode & 0o777, 0o600);
    assert.equal(auth.checkKey(init.createdKey ?? ''), true);
    assert.equal(auth.checkKey('tubd_wrong'), false);
    assert.equal(auth.needsSetup, true);

    // A restart keeps the key and the same setup code.
    const again = await new Auth(dir).init();
    assert.equal(again.createdKey, undefined);
    assert.equal(again.setupCode, init.setupCode);
  });

  it('sets up the owner once, with the right code only', async () => {
    const auth = new Auth(dir);
    const { setupCode } = await auth.init();
    await rejects(auth.setup('c1', 'WRONG-CODE-XXXX', 'braven', PW), 403);
    await rejects(auth.setup('c1', setupCode ?? '', 'braven', 'short'), 400);
    await rejects(auth.setup('c1', setupCode ?? '', 'bad name!', PW), 400);
    const session = await auth.setup('c1', (setupCode ?? '').toLowerCase(), 'braven', PW);
    assert.equal(auth.checkSession(session), true);
    assert.equal(auth.needsSetup, false);
    await rejects(auth.setup('c1', setupCode ?? '', 'other', PW), 409);
    await assert.rejects(readFile(path.join(dir, 'setup-code')), { code: 'ENOENT' });
    const owner = JSON.parse(await readFile(path.join(dir, 'owner.json'), 'utf8'));
    assert.equal(owner.username, 'braven');
    assert.ok(!JSON.stringify(owner).includes(PW), 'the password is stored hashed');
  });

  it('signs in, keeps sessions across restarts, and signs out', async () => {
    const auth = new Auth(dir);
    await auth.init();
    await rejects(auth.login('c2', 'braven', 'wrong password'), 401);
    await rejects(auth.login('c2', 'someone', PW), 401);
    const s = await auth.login('c2', 'braven', PW);
    const restarted = new Auth(dir);
    await restarted.init();
    assert.equal(restarted.checkSession(s), true);
    assert.equal(restarted.checkSession('made-up'), false);
    await restarted.logout(s);
    assert.equal(restarted.checkSession(s), false);
    const stored = await readFile(path.join(dir, 'sessions.json'), 'utf8');
    assert.ok(!stored.includes(s), 'session tokens are stored hashed');
  });

  it('a password change signs out every other session', async () => {
    const auth = new Auth(dir);
    await auth.init();
    const a = await auth.login('c3', 'braven', PW);
    const b = await auth.login('c3', 'braven', PW);
    await rejects(auth.changePassword('wrong password', 'new password 123', a), 403);
    await auth.changePassword(PW, 'new password 123', a);
    assert.equal(auth.checkSession(a), true);
    assert.equal(auth.checkSession(b), false);
    await rejects(auth.login('c3', 'braven', PW), 401);
    await auth.login('c3', 'braven', 'new password 123');
    await auth.changePassword('new password 123', PW, a);
  });

  it('locks a client out after 10 failures, without affecting others', async () => {
    const auth = new Auth(dir);
    await auth.init();
    for (let i = 0; i < 10; i++) await rejects(auth.login('attacker', 'braven', 'nope nope nope'), 401);
    await rejects(auth.login('attacker', 'braven', PW), 429);
    assert.ok(await auth.login('someone-else', 'braven', PW));
  });

  it('rotating the key stops the old one', async () => {
    const auth = new Auth(dir);
    await auth.init();
    const old = auth.apiKey;
    const next = await auth.rotateKey();
    assert.notEqual(next, old);
    assert.equal(auth.checkKey(old), false);
    assert.equal(auth.checkKey(next), true);
    assert.equal((await readFile(path.join(dir, 'api-key'), 'utf8')).trim(), next);
  });
});
