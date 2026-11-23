import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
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

  it('creates a private API key on first start, and forgets an old setup code', async () => {
    await writeFile(path.join(dir, 'setup-code'), 'ABCD-EFGH-JKLM\n');
    const auth = new Auth(dir);
    const init = await auth.init();
    assert.match(init.createdKey ?? '', /^tubd_/);
    assert.equal((await stat(path.join(dir, 'api-key'))).mode & 0o777, 0o600);
    assert.equal(auth.checkKey(init.createdKey ?? ''), true);
    assert.equal(auth.checkKey('tubd_wrong'), false);
    assert.equal(auth.needsSetup, true);
    await assert.rejects(readFile(path.join(dir, 'setup-code')), { code: 'ENOENT' });
    assert.equal((await new Auth(dir).init()).createdKey, undefined, 'a restart keeps the key');
  });

  it('sets up the owner once, with no code', async () => {
    const auth = new Auth(dir);
    await auth.init();
    await rejects(auth.setup('braven', 'short'), 400);
    await rejects(auth.setup('bad name!', PW), 400);
    const session = await auth.setup('braven', PW);
    assert.equal(auth.checkSession(session), true);
    assert.equal(auth.needsSetup, false);
    assert.deepEqual(auth.methods, { password: true, sherlock: false });
    await rejects(auth.setup('other', PW), 409);
    await rejects(auth.setupShebang({ sub: 'u-1' }), 409);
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

  it('a shebang account can be linked, signs in alone, and others are refused', async () => {
    const auth = new Auth(dir);
    await auth.init();
    await rejects(auth.loginShebang('c4', { sub: 'u-1', email: 'b@example.com' }), 403);
    await rejects(auth.unlinkShebang(), 409);
    await auth.linkShebang({ sub: 'u-1', email: 'b@example.com' });
    assert.deepEqual(auth.methods, { password: true, sherlock: true });
    assert.equal(auth.shebangEmail, 'b@example.com');
    assert.ok(auth.checkSession(await auth.loginShebang('c4', { sub: 'u-1', email: 'b@example.com' })));
    await rejects(auth.loginShebang('c4', { sub: 'u-2', email: 'eve@example.com' }), 403);
    await auth.unlinkShebang();
    await rejects(auth.loginShebang('c4', { sub: 'u-1' }), 403);
  });

  it('an owner made from a shebang account has no password until they set one', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-shebang-'));
    const auth = new Auth(d);
    await auth.init();
    const s = await auth.setupShebang({ sub: 'u-9', email: 'owner@example.com' });
    assert.equal(auth.username, 'owner@example.com');
    assert.deepEqual(auth.methods, { password: false, sherlock: true });
    await rejects(auth.login('c5', 'owner@example.com', ''), 401);
    await rejects(auth.unlinkShebang(), 409);
    await auth.changePassword('', 'first password 1', s);
    assert.ok(await auth.login('c5', 'owner@example.com', 'first password 1'));
    await rm(d, { recursive: true, force: true });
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
