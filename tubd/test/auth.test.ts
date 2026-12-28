import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Auth, AuthError, hashPassword, verifyPassword, writeRecoveryCode } from '../src/auth.ts';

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

it('Desktop renews active sessions across restarts with a hard limit and cannot revive sign-outs', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-active-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const day = 86_400_000;
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const first = new Auth(dir);
  await first.init();
  const local = await first.setup('braven', PW);
  const idle = await first.login('another', 'braven', PW);
  await first.linkShebang({ sub: 'user' });
  const connected = await first.loginShebang('here', { sub: 'user' });
  const loggedOut = await first.login('leaving', 'braven', PW);
  t.mock.timers.setTime(start + day / 2);
  assert.equal(await first.renewSession(local), 29.5 * 86400);
  t.mock.timers.setTime(start + 25 * day);
  assert.equal(await first.renewSession(local), 30 * 86400);
  assert.equal(await first.renewSession(connected), 30 * 86400);
  await Promise.all([first.renewSession(loggedOut), first.logout(loggedOut)]);
  const next = new Auth(dir);
  await next.init();
  assert.equal(await next.renewSession(loggedOut), undefined);
  assert.equal(next.signedInWithShebang(local), false);
  assert.equal(next.signedInWithShebang(connected), true);
  t.mock.timers.setTime(start + 51 * day);
  assert.equal(await next.renewSession(idle), undefined);
  assert.equal(await next.renewSession(connected), 30 * 86400);
  t.mock.timers.setTime(start + 80 * day);
  assert.equal(await next.renewSession(connected), 10 * 86400);
  t.mock.timers.setTime(start + 90 * day);
  assert.equal(next.checkSession(connected), false);
  assert.equal(await next.renewSession(connected), undefined);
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
    const local = await auth.login('local', 'braven', PW);
    const shebang = await auth.loginShebang('c4', { sub: 'u-1', email: 'b@example.com', avatar: 'https://avatars.githubusercontent.com/u/1' });
    assert.ok(auth.checkSession(shebang));
    assert.equal(auth.signedInWithShebang(local), false);
    assert.equal(auth.signedInWithShebang(shebang), true);
    const again = new Auth(dir);
    await again.init();
    assert.equal(again.signedInWithShebang(shebang), true);
    assert.equal(again.shebangAvatar, 'https://avatars.githubusercontent.com/u/1');
    await rejects(auth.loginShebang('c4', { sub: 'u-2', email: 'eve@example.com' }), 403);
    // Apple's Hide My Email makes another shebang account: the refusal says how to join them.
    await assert.rejects(auth.loginShebang('c4', { sub: 'u-3', email: 'x7q@privaterelay.appleid.com' }), (e: unknown) => e instanceof AuthError && e.status === 403 && /connect Apple under Sign-in methods/.test(e.message));
    await assert.rejects(auth.loginShebang('c4', { sub: 'u-2', email: 'eve@example.com' }), (e: unknown) => e instanceof AuthError && !/Apple/.test(e.message));
    await auth.unlinkShebang();
    await rejects(auth.loginShebang('c4', { sub: 'u-1' }), 403);
  });

  it('a shebang account without an email links, signs in and shows its name, and keeps what it said before', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-name-'));
    try {
      const auth = new Auth(d);
      await auth.init();
      const session = await auth.setupShebang({ sub: 'u-10', name: 'Sam Rivers' });
      const shown = () => { const { username, shebangName, shebangEmail, methods } = auth.profile(session); return { username, shebangName, shebangEmail, linked: methods.sherlock }; };
      assert.deepEqual(shown(), { username: 'owner', shebangName: 'Sam Rivers', shebangEmail: undefined, linked: true }, 'no user name is made from a name');
      await auth.loginShebang('n1', { sub: 'u-10', name: 'Sam R', email: 'sam@example.com' });
      assert.deepEqual([shown().shebangName, shown().shebangEmail], ['Sam R', 'sam@example.com'], 'a new name replaces the old one');
      await auth.loginShebang('n1', { sub: 'u-10' });
      assert.deepEqual([shown().shebangName, shown().shebangEmail], ['Sam R', 'sam@example.com'], 'a sign-in that says neither keeps both');
      await auth.linkShebang({ sub: 'u-10', name: 'Sam Rivers' }, session);
      assert.deepEqual([shown().shebangName, shown().shebangEmail], ['Sam Rivers', 'sam@example.com'], 'linking the same account again keeps the email');
      const again = new Auth(d);
      await again.init();
      assert.equal(again.profile(session).shebangName, 'Sam Rivers', 'the name is saved');
      await auth.linkShebang({ sub: 'u-11' }, session);
      assert.deepEqual([shown().shebangName, shown().shebangEmail, shown().linked], [undefined, undefined, true], 'another account starts clean, and its ID is not shown');
      assert.equal(auth.shebangEmail, undefined);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('refuses the wrong shebang account in words that work without an email', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-wrong-'));
    try {
      const auth = new Auth(d);
      await auth.init();
      await auth.setupShebang({ sub: 'u-12', name: 'Sam Rivers' });
      const refusal = (who: { sub: string; name?: string; email?: string }) => auth.loginShebang('w-' + who.sub, who).then(() => assert.fail('let in'), (e: Error) => e.message);
      const named = await refusal({ sub: 'secret-id-1', name: 'Sam Rivers' });
      assert.match(named, /this shebang account \(Sam Rivers\)\. Sign in with the linked account\./);
      assert.match(named, /If you used Apple, .*connect Apple under Sign-in methods/, 'without an email, Apple cannot be ruled out');
      const bare = await refusal({ sub: 'secret-id-2' });
      assert.match(bare, /this shebang account\. Sign in with the linked account\. If you used Apple/);
      assert.doesNotMatch(named + bare, /secret-id|undefined/);
      assert.match(await refusal({ sub: 'u-13', name: 'Sam', email: 'x7q@privaterelay.appleid.com' }), /\(Sam\)\. Apple hid your email/);
      assert.doesNotMatch(await refusal({ sub: 'u-14', name: 'Eve', email: 'eve@example.com' }), /Apple/);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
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

  it('converts Shebang-only sign-in without a partially unlinked owner', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-local-'));
    try {
      const auth = new Auth(d);
      await auth.init();
      const who = { sub: 'u-8', email: 'owner@example.com' };
      const session = await auth.setupShebang(who);
      await rejects(auth.changePassword('', PW, session, 'bad name'), 400);
      await rejects(auth.changePassword('', 'short', session, 'alex'), 400);
      const other = await auth.loginShebang('client', who);
      await auth.changePassword('', PW, session, 'alex');
      assert.ok(auth.checkSession(session));
      assert.equal(auth.checkSession(other), false);
      await rejects(auth.changePassword('', PW, session, 'other'), 409);
      const saved = new Auth(d);
      await saved.init();
      assert.deepEqual(saved.methods, { password: true, sherlock: false });
      await rejects(saved.loginShebang('old', who), 403);
      assert.ok(await saved.login('new', 'alex', PW));
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('forgot password: a console code makes the owner a local account, unlinks shebang and signs everyone out', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-recover-'));
    const auth = new Auth(d);
    await auth.init();
    assert.throws(() => auth.startRecovery(), (e: unknown) => e instanceof AuthError && e.status === 409, 'no owner, nothing to recover');
    const old = await auth.setupShebang({ sub: 'u-7', email: 'owner@example.com' });
    const { code, expiresAt } = auth.startRecovery();
    assert.match(code, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    assert.ok(Date.parse(expiresAt) > Date.now());
    assert.throws(() => auth.startRecovery(), (e: unknown) => e instanceof AuthError && e.status === 429, 'not twice in a row');
    await rejects(auth.finishRecovery('c6', 'WRNG-CODE', 'braven', 'a new password 1'), 403);
    // Right code, bad password: refused, and the code still works.
    await rejects(auth.finishRecovery('c6', code, 'braven', 'short'), 400);
    const s = await auth.finishRecovery('c6', code.toLowerCase().replace('-', ' '), 'braven', 'a new password 1');
    assert.ok(auth.checkSession(s));
    assert.equal(auth.checkSession(old), false, 'every other session is signed out');
    assert.deepEqual(auth.methods, { password: true, sherlock: false });
    assert.equal(auth.username, 'braven');
    assert.ok(await auth.login('c6', 'braven', 'a new password 1'));
    await rejects(auth.loginShebang('c6', { sub: 'u-7' }), 403);
    await rejects(auth.finishRecovery('c6', code, 'eve', 'another password 1'), 410);
    // A restart keeps the new account.
    const again = new Auth(d);
    await again.init();
    assert.deepEqual(again.methods, { password: true, sherlock: false });
    await rm(d, { recursive: true, force: true });
  });

  it('forgot password: the recover command leaves a code for the running tubd, and the newest code wins', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-recover-'));
    await assert.rejects(writeRecoveryCode(d), (e: unknown) => e instanceof AuthError && e.status === 409, 'no owner, nothing to recover');
    const auth = new Auth(d);
    await auth.init();
    await auth.setup('braven', PW);
    // A code from the page, then one from the command: the command's is newer, so the page's stops working.
    const page = auth.startRecovery();
    await new Promise((r) => setTimeout(r, 5));
    const cmd = await writeRecoveryCode(d);
    assert.match(cmd.code, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    assert.ok(!(await readFile(path.join(d, 'recovery.json'), 'utf8')).includes(cmd.code.replace('-', '')), 'only the hash is kept');
    await rejects(auth.finishRecovery('c1', page.code, 'braven', 'a new password 1'), 403);
    await assert.rejects(readFile(path.join(d, 'recovery.json')), 'picked up and used up');
    await auth.finishRecovery('c1', cmd.code, 'braven', 'a new password 1');
    assert.ok(await auth.login('c1', 'braven', 'a new password 1'));
    await rejects(auth.finishRecovery('c1', cmd.code, 'braven', 'a new password 2'), 410);
    // A command's code older than one asked for on the page is void.
    const older = await writeRecoveryCode(d);
    await new Promise((r) => setTimeout(r, 5));
    (auth as unknown as { recoveryAsked: number }).recoveryAsked = 0; // the page's 30 s wait is not under test here
    const newer = auth.startRecovery();
    await rejects(auth.finishRecovery('c2', older.code, 'braven', 'a new password 3'), 403);
    await auth.finishRecovery('c2', newer.code, 'braven', 'a new password 3');
    await rm(d, { recursive: true, force: true });
  });

  it('forgot password: five wrong codes void it', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-auth-recover-'));
    const auth = new Auth(d);
    await auth.init();
    await auth.setup('braven', PW);
    const { code } = auth.startRecovery();
    for (let i = 0; i < 4; i++) await rejects(auth.finishRecovery(`c${i}`, 'ZZZZ-ZZZZ', 'braven', 'a new password 1'), 403);
    await rejects(auth.finishRecovery('c9', 'ZZZZ-ZZZZ', 'braven', 'a new password 1'), 403);
    await rejects(auth.finishRecovery('c9', code, 'braven', 'a new password 1'), 410);
    assert.ok(await auth.login('c9', 'braven', PW), 'the old password still works');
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

it('isolates the Desktop proof, the Fleet binding and the ordinary dashboard login', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubs-owner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const auth = new Auth(dir);
  await auth.init();
  const proof = 'p'.repeat(43);
  await auth.createDesktopOwner(proof);
  assert.equal(auth.needsSetup, false);
  assert.deepEqual(auth.methods, { password: false, sherlock: false, desktop: true });
  assert(!(await readFile(path.join(dir, 'owner.json'), 'utf8')).includes(proof));
  await rejects(auth.desktopSession('q'.repeat(43)), 403);
  await rejects(auth.createDesktopOwner(proof), 409);
  const keep = await auth.desktopSession(proof);
  const other = await auth.desktopSession(proof);
  assert(!auth.signedInWithShebang(keep));
  assert.equal(auth.shebangSub, undefined);
  await auth.bindFleet('first');
  assert.equal(auth.shebangSub, undefined);
  await rejects(auth.linkShebang({ sub: 'different' }), 409);
  await auth.linkShebang({ sub: 'first' });
  await auth.unlinkShebang();
  assert.equal(auth.shebangSub, undefined);
  assert.equal(auth.fleetSubject, 'first');
  await auth.linkShebang({ sub: 'first' });
  await rejects(auth.changePassword('', PW, keep), 400);
  await auth.changePassword('', PW, keep, 'alex');
  assert.deepEqual(auth.methods, { password: true, sherlock: false });
  await rejects(auth.desktopSession(proof), 403);
  assert(auth.checkSession(keep));
  assert(!auth.checkSession(other));
  const reload = new Auth(dir);
  await reload.init();
  assert.equal(reload.fleetSubject, 'first');
  assert.equal(reload.shebangSub, undefined);
  await reload.bindFleet(undefined);
  assert.equal(reload.fleetSubject, undefined);
});
it('switching to a password cannot create an unrequested Fleet binding', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubs-owner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const auth = new Auth(dir);
  await auth.init();
  const proof = 'p'.repeat(43);
  await auth.createDesktopOwner(proof);
  const session = await auth.desktopSession(proof);
  await auth.linkShebang({ sub: 'dashboard-only' });
  await auth.changePassword('', PW, session, 'owner');
  assert.equal(auth.fleetSubject, undefined);
});

it('equal owners keep independent sessions, identities and passwords across restart and removal', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'owners-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const auth = new Auth(dir);
  await auth.init();
  const first = await auth.setup('first', PW);
  await auth.addOwner('second', PW + '2', first);
  await rejects(auth.addOwner('SECOND', PW + '3'), 409);
  const second = await auth.login('b', 'second', PW + '2');
  await auth.linkShebang({ sub: 'b' }, second);
  await rejects(auth.linkShebang({ sub: 'b' }, first), 409);
  const other = await auth.loginShebang('b', { sub: 'b' });
  assert.equal(auth.profile(other).username, 'second');
  await auth.changePassword(PW + '2', PW + 'changed', second);
  assert.equal(auth.checkSession(first), true);
  assert.equal(auth.checkSession(other), false);
  const again = new Auth(dir);
  await again.init();
  assert.equal(again.profile(second).username, 'second');
  assert.equal(again.profile(first).methods.sherlock, false);
  let closed = false;
  const unwatch = again.watchSession(first, () => { closed = true; });
  await again.removeOwner('first');
  assert.equal(closed, true);
  unwatch();
  await rejects(again.removeOwner('second'), 409);
  assert.equal(again.checkSession(first), false);
  await again.addOwner('first', PW, second);
  assert.equal(again.checkSession(first), false);
  assert.equal(again.checkSession(second), true);
});

it('migrates a single owner with numeric session expiries without reassigning old cookies', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'legacy-owner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { createHash } = await import('node:crypto');
  const token = 'pre-upgrade-cookie';
  const hash = createHash('sha256').update(token).digest('hex');
  await writeFile(path.join(dir, 'owner.json'), JSON.stringify({ username: 'original', password: await hashPassword(PW), createdAt: '' }));
  await writeFile(path.join(dir, 'sessions.json'), JSON.stringify({ [hash]: Date.now() + 60000 }));
  const auth = new Auth(dir);
  await auth.init();
  assert.equal(auth.profile(token).username, 'original');
  await auth.addOwner('new', PW, token);
  await auth.removeOwner('original');
  assert.equal(auth.checkSession(token), false);
});

it('remote control stays with the owner and account it was approved for', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'owners-fleet-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const auth = new Auth(dir);
  await auth.init();
  auth.remoteControl = () => true;
  const first = await auth.setup('first', PW);
  await auth.addOwner('second', PW + '2', first);
  const second = await auth.login('b', 'second', PW + '2');
  // An account nobody linked needs to be told apart by who approved it.
  await rejects(auth.bindFleet('fleet-account'), 403);
  await auth.bindFleet('fleet-account', second);
  await rejects(auth.bindFleet('someone-else', first), 403);
  // Another owner linking their own account never inherits the approval.
  await auth.linkShebang({ sub: 'first-account' }, first);
  assert.equal(auth.shebangSub, 'first-account');
  assert.equal(auth.fleetSubject, 'fleet-account');
  await rejects(auth.openLinkSession('first-account'), 403);
  const { token } = await auth.openLinkSession('fleet-account');
  assert.equal(auth.profile(token).username, 'second');
  assert.equal(auth.signedInWithShebang(token), false);
  const again = new Auth(dir);
  await again.init();
  again.remoteControl = () => true;
  assert.equal(again.checkSession(token), true);
  // One owner's password change leaves the other owner's sessions alone.
  await again.changePassword(PW, PW + 'new', first);
  assert.equal(again.checkSession(token), true);
  let closed = false;
  again.watchSession(token, () => { closed = true; });
  await again.removeOwner('second');
  assert.equal(closed, true);
  assert.equal(again.checkSession(token), false);
  await rejects(again.openLinkSession('fleet-account'), 403);
});
it('keeps Desktop and account sessions written before there were several owners', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'owners-old-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { createHash } = await import('node:crypto');
  const id = (token: string) => createHash('sha256').update(token).digest('hex');
  const expires = Date.now() + 60_000;
  await writeFile(path.join(dir, 'owner.json'), JSON.stringify({ username: 'o', password: await hashPassword(PW), fleetSubject: 'me', sherlock: { sub: 'me' }, createdAt: '' }));
  await writeFile(path.join(dir, 'sessions.json'), JSON.stringify({
    [id('password')]: expires, [id('account')]: { expires, sub: 'me' }, [id('link')]: { expires, until: expires, sub: 'me', link: true } }));
  const auth = new Auth(dir);
  await auth.init();
  assert.equal(auth.checkSession('password'), true);
  assert.equal(auth.sessionAccount('password'), undefined);
  assert.equal(auth.sessionAccount('account'), 'me');
  assert.equal(auth.checkSession('link'), false);
  auth.remoteControl = () => true;
  assert.equal(auth.checkSession('link'), true);
  await auth.endLinkSessions();
  assert.equal(auth.checkSession('link'), false);
  assert.equal(auth.checkSession('account'), true);
});
