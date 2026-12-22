// Exercises the real Electron shell and its normal sign-in, focus timer,
// account store and renderer. The identity and the Fleet service are local.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { runtime } from '../tools/runtime.mjs';

const profile = await mkdtemp(join(tmpdir(), 'tubs-fleet-'));
const out = resolve('.shots/fleet-session');
await mkdir(out, { recursive: true });
let logins = 0,
  rotations = 0,
  lists = 0,
  issued = 0,
  revoke = false,
  offline = false;
const problems = [];
const fixture = createServer(async (req, res) => {
  const send = (data, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  let body = '';
  for await (const part of req) body += part;
  const p = req.url;
  if (p === '/.well-known/openid-configuration')
    return send({
      issuer: origin,
      authorization_endpoint: origin + '/authorize',
      token_endpoint: origin + '/token',
      userinfo_endpoint: origin + '/me',
    });
  if (p === '/oauth/clients/register') {
    if (!JSON.parse(body).grant_types.includes('refresh_token')) problems.push('Missing refresh grant');
    return send({ client_id: 'desktop' });
  }
  if (p === '/token') {
    const q = new URLSearchParams(body);
    if (q.get('client_id') !== 'desktop') problems.push('Wrong issuer client');
    if (q.get('grant_type') === 'refresh_token') {
      if (q.get('refresh_token') !== 'fixture-renew-' + issued) problems.push('Stale refresh');
      if (offline) return send({}, 503);
      if (revoke) return send({ error: 'invalid_grant' }, 400);
      rotations++;
    } else logins++;
    issued++;
    return send({ access_token: 'fixture-access-' + issued, refresh_token: 'fixture-renew-' + issued, expires_in: 3600 });
  }
  if (req.headers.authorization !== 'Bearer fixture-access-' + issued) return send({}, 401);
  if (p === '/me') return send({ sub: 'owner', email: 'owner@example.test' });
  if (p === '/v1/fleet') {
    lists++;
    return send({ instances: [{ id: 'i_' + 'a'.repeat(20), name: 'testtub', status: 'disabled' }] });
  }
  return send({}, 404);
});
fixture.listen(0, '127.0.0.1');
await once(fixture, 'listening');
const origin = 'http://127.0.0.1:' + fixture.address().port;
const args = [
  '--hide-scrollbars',
  '--disable-background-networking',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--user-data-dir=' + profile,
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
];
if (process.platform === 'linux') args.push('--ozone-platform=x11', '--password-store=basic');
if (process.platform === 'darwin') args.push('--use-mock-keychain');
let app, page, win;
async function launch(keychain = '') {
  app = await _electron.launch({
    chromiumSandbox: true,
    executablePath: runtime(),
    args: [...args, resolve('test/harness.mjs')],
    env: { ...process.env, TEST_ORIGIN: origin, TEST_KEYCHAIN: keychain },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  page.on('pageerror', e => problems.push(e.message));
  win = await app.browserWindow(page);
  await page.getByRole('heading', { name: 'Machines', exact: true }).waitFor();
}
async function capture(name) {
  for (const [width, height] of [
    [1080, 1920],
    [1120, 790],
  ]) {
    await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
    await page.waitForFunction(w => innerWidth === w, width);
    await page.evaluate(() => document.fonts.ready);
    await delay(250);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    assert(await page.evaluate(() => Array.from(document.images).every(i => i.complete && i.naturalWidth > 0)));
    if (name !== 'visible') {
      const label = name.startsWith('keychain') ? 'Retry Keychain access' : name === 'hidden' ? 'Show machines here' : 'Sign in with Shebang';
      const action = page.getByRole('button', { name: label, exact: true });
      assert.equal(await action.count(), 1);
      assert(
        await action.evaluate(button => {
          const { left, top, width, height, right, bottom } = button.getBoundingClientRect();
          return (
            left >= 0 &&
            top >= 0 &&
            right <= innerWidth &&
            bottom <= innerHeight &&
            button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
          );
        }),
        label + ' must be visible and reachable without scrolling',
      );
    }
    await page.screenshot({ path: join(out, name + (width === 1080 ? '-portrait' : '') + '.png') });
  }
}
async function tick() {
  await app.evaluate(() => {
    const clock = Date.now;
    Date.now = () => clock() + 3_660_000;
  });
  await page.evaluate(() => window.desktop.refresh());
}
const click = key =>
  page
    .locator('[data-key="' + key + '"]:visible')
    .first()
    .click();
const text = title => page.getByText(title, { exact: true }).waitFor();
async function waitFor(test) {
  for (let i = 0; i < 140; i++) {
    if (await test()) return;
    await delay(60);
  }
  assert.fail('Timed out checking a Fleet response');
}
async function read() {
  const { state } = await page.evaluate(() => window.desktop.read());
  assert(!/fixture-(access|renew)|refreshToken|accessToken|clientId/.test(JSON.stringify(state)));
  return state;
}
try {
  await launch();
  await text('Signed out of Shebang');
  await capture('signed-out');
  await click('signIn');
  await text('testtub');
  await text('Remote control off');
  assert.equal((await read()).machines.length, 1);
  assert.equal(await page.locator('[data-key=list]').count(), 0);
  assert.equal(await page.locator('.fleet-connection').count(), 0);
  await capture('visible');
  console.log('Sign-in from Fleet returns to one visible-only testtub. No management permission.');
  await tick();
  await waitFor(() => rotations === 1 && lists >= 2);
  await text('testtub');
  assert.equal(logins, 1);
  await click('account');
  await click('disconnect');
  await click('fleet');
  await text('Connected machines are hidden');
  assert.equal((await read()).machines.length, 0);
  await capture('hidden');
  const pausedLists = lists;
  await tick();
  await waitFor(() => rotations === 2);
  assert.equal(lists, pausedLists);
  assert.equal(logins, 1);
  assert.equal((await read()).machines.length, 0);
  console.log('Renewed with discovery paused. No directory query or machine controls returned.');
  const saved = (await read()).remembered;
  if (saved) {
    const bytes = await readFile(join(profile, 'connect.bin'));
    assert(!bytes.includes('fixture-access-') && !bytes.includes('fixture-renew-'));
    await app.close();
    await launch('denied');
    await text('Your saved sign-in is locked.');
    await capture('keychain-fleet');
    await page.evaluate(() => window.desktop.refresh());
    await click('account');
    await text('Your saved sign-in is locked.');
    await capture('keychain-connect');
    assert.equal((await read()).keychainPaused, true);
    assert.deepEqual(await readFile(join(profile, 'connect.bin')), bytes);
    await click('retryKeychain');
    await text('Signed in on this computer.');
    await click('fleet');
    await text('Connected machines are hidden');
    assert.equal(logins, 1);
    assert.equal((await read()).keychainPaused, false);
    assert((await read()).remembered);
    console.log('Restored the login and hidden Fleet preference from the protected test profile.');
  }
  await click('discover');
  await text('testtub');
  const before = lists;
  offline = true;
  await tick();
  if (saved) { await tick(); await tick(); } // fresh process clock on restart
  await text('Can’t reach Shebang Connect. Tubs will keep trying.');
  assert((await read()).account);
  offline = false;
  await click('discover');
  await waitFor(() => lists > before && rotations >= 3);
  await text('testtub');
  assert.equal(logins, 1);
  console.log('Crossed three session lifetimes, including an offline renewal. No extra login needed.');
  revoke = true;
  await tick();
  await text('Session expired');
  assert.equal((await read()).machines.length, 0);
  assert.equal((await read()).account, undefined);
  await capture('expired');
  await click('account');
  await text('Session expired. Sign in again to see your machines.');
  await capture('connect-expired');
  await click('fleet');
  revoke = false;
  await click('signIn');
  await text('testtub');
  assert.equal(logins, 2);
  await click('account');
  await click('signOut');
  await click('fleet');
  await text('Signed out of Shebang');
  await assert.rejects(readFile(join(profile, 'connect.bin')));
  assert.equal((await read()).machines.length, 0);
  assert.deepEqual(problems, []);
  console.log('Revoked login, recovery in Fleet, and explicit sign-out passed.');
} finally {
  await app?.close().catch(() => {});
  fixture.close();
  fixture.closeAllConnections();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
