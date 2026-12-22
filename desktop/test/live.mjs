// The app as a person first meets it: automatic setup, native screens, and
// live data that moves to Shebang Connect when the direct route is gone.
// Real owner, portal, outbound channel and renderer. Only Docker is replaced.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { runtime } from '../tools/runtime.mjs';
import { fleetFixture } from '../../../shebang-services/test/fleet-fixture.mjs';

const f = await fleetFixture();
const out = resolve('.shots/live');
await mkdir(out, { recursive: true });
const errors = [];
let app, page, win;
const stopped = new Set(['old-blog']);
let studio;
const workloads = {
  async list() {
    const rows = await (await fetch(studio.url + '/v1/tubs', { headers: { 'user-agent': 'Chrome/1', 'x-fixture': 'store' } })).json();
    return rows.map(t => stopped.has(t.name) ? { ...t, services: t.services.map(s => ({ ...s, state: 'exited', exitCode: 0 })) } : t);
  },
  async start(name) { await delay(500); stopped.delete(name); },
  async stop(name) { await delay(500); stopped.add(name); },
};
async function launch(profile, controller, again = false) {
  await app?.close();
  const args = ['--user-data-dir=' + join(f.root, profile), '--disable-background-networking', '--disable-dev-shm-usage',
    '--disable-gpu', '--hide-scrollbars', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
  if (process.platform === 'linux') args.push('--ozone-platform=x11', '--password-store=basic');
  if (process.platform === 'darwin') args.push('--use-mock-keychain');
  app = await _electron.launch({ executablePath: runtime(), chromiumSandbox: true, args: [...args, resolve('test/harness.mjs')],
    env: { ...process.env, TEST_ORIGIN: f.origin, TEST_PORTAL: f.portal, TEST_NODE: '1',
      ...(controller ? { TEST_CONTROLLER: controller.url, TEST_OWNER: controller.cookie.split('=')[1], TEST_PROVISIONED: again ? 'studio' : '' } : {}),
      DOCKER_HOST: 'unix://' + join(f.root, 'no-engine.sock'), DOCKER_CONTEXT: '' } });
  page = await app.firstWindow();
  page.setDefaultTimeout(9000);
  page.on('pageerror', e => errors.push(e.message));
  win = await app.browserWindow(page);
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
}
const click = key => page.locator('[data-key="' + key + '"]:visible').first().click();
const title = name => page.getByRole('heading', { name, exact: true }).first().waitFor();
const read = () => page.evaluate(async () => (await window.desktop.read()).state);
async function until(test, label) {
  for (let i = 0; i < 200; i++) {
    if (await test()) return;
    await delay(75);
  }
  assert.fail(label);
}
async function shot(name) {
  for (const [width, height, suffix] of [[390, 844, '-phone'], [760, 1024, '-window'], [1120, 790, '']]) {
    await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
    await page.waitForFunction(w => innerWidth === w, width);
    await page.evaluate(() => document.fonts.ready);
    await delay(300);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name + ' overflows at ' + width);
    assert.deepEqual(await page.evaluate(() => [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => i.src)), []);
    await page.screenshot({ path: join(out, name + suffix + '.png'), fullPage: true });
  }
}
const route = name => page.locator('.live[data-route=' + name + ']').waitFor({ timeout: 15000 });

try {
  studio = await f.machine('studio', true, { coordinated: true, live: true, workloads });
  await launch('home', studio);
  await title('How will you use Tubs?');
  await page.locator('[name=mode][value=full]').check();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await title('Full Tubs');
  await shot('full');
  await click('signIn');
  await page.locator('#start-full').waitFor();
  assert(await page.isChecked('#start-full [name=remote]'), 'the choice to allow remote control is visible');
  await shot('full-signed-in');
  await page.getByRole('button', { name: 'Set up Tubs' }).click();
  await until(async () => await page.locator('.live h1').count(), 'Automatic setup did not reach the native screen');
  const state = await read();
  assert.equal(state.dashboard, undefined, 'no embedded dashboard after setup');
  assert.equal(state.desktopMode, 'full');
  const own = state.machines.find(m => m.owned);
  assert.equal(own.role, 'leader');
  assert.equal(own.setupStep, undefined);
  assert.equal(studio.deps.onboarding.finished, true);
  assert(state.syncing, 'defaults sync follows the account');
  const access = await studio.remote.connection();
  assert(access.enabled && access.view, 'the visible choice allowed remote control and live views');
  await route('direct');
  await page.locator('.overview[data-scope=machine] .quick-tub').first().waitFor();
  await page.locator('.glance .line').first().waitFor({ state: 'attached' });
  await shot('machine');
  console.log('One choice and one sign-in led to the native dashboard. No dashboard was embedded.');

  await page.locator('.quick-tub[title=notes]').click();
  await title('notes');
  await page.waitForFunction(() => document.querySelector('#log').textContent.length > 40);
  await shot('app');
  await page.locator('#chart-cpu').hover();
  assert(await page.locator('#chart-cpu .tip').isVisible());
  await page.evaluate(() => { globalThis.marker = document.querySelector('#log'); globalThis.marker.scrollTop = 0; });
  await page.locator('[data-key=live-follow]').waitFor();
  await page.locator('[data-key=live-range][data-id="24h"]').focus();
  await delay(4000);
  assert(await page.evaluate(() => globalThis.marker.isConnected && globalThis.marker.scrollTop === 0 &&
    document.activeElement.dataset.id === '24h'), 'updates keep the log position and the focus');
  await click('live-stop');
  await page.getByText('Stopping…').waitFor();
  await page.locator('[data-key=live-start]').waitFor();
  assert(studio.writes.includes('stop notes'));
  await click('live-start');
  await page.locator('[data-key=live-restart]:enabled').waitFor();
  await click('live-restart');
  await until(() => studio.writes.filter(w => w === 'start notes').length === 2, 'Restart');
  await page.locator('[data-key=live-restart]:enabled').waitFor();
  console.log('Charts, logs and controls work in place.');

  // The address stops answering. The same screen carries on over Connect.
  studio.away = true;
  await route('connect');
  await page.waitForFunction(() => document.querySelector('#log').textContent.length > 40);
  await click('live-stop');
  await page.locator('[data-key=live-start]:enabled').waitFor();
  await click('live-start');
  await page.locator('[data-key=live-stop]:enabled').waitFor();
  await shot('app-away');
  studio.away = false;
  console.log('Lost the direct route and continued through Connect without a prompt.');

  await launch('home', studio, true);
  await title('notes');
  await route('direct');
  assert.equal((await read()).dashboard, undefined);
  await click('fleet');
  await title('Machines');
  await page.locator('.app-chip').first().waitFor();
  await shot('fleet');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#palette[open]').waitFor();
  await page.keyboard.type('note');
  await shot('palette');
  await page.keyboard.press('Enter');
  await title('notes');
  await launch('home', studio, true);
  await title('notes');
  console.log('Restart returned to the last app. Search reached it from Fleet.');

  // Another computer, signed in to the same account, with no direct route.
  await launch('away');
  await title('How will you use Tubs?');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await click('signIn');
  await page.locator('.overview .quick-tub').first().waitFor();
  assert.equal(await page.locator('#machine-switcher .instance-info b').innerText(), 'studio');
  await route('connect');
  await page.locator('.glance .line').first().waitFor({ state: 'attached' });
  assert.equal((await read()).desktopMode, 'remote');
  await shot('machine-away');
  await page.locator('.quick-tub[title=notes]').click();
  await page.waitForFunction(() => document.querySelector('#log')?.textContent.length > 40);
  await studio.remote.connect({ scope: 'revoke' });
  // The update prompt for an older machine is already visible before revocation.
  await page.locator('.live-note').filter({ hasText: 'Remote control is off on studio' }).waitFor({ timeout: 25000 });
  assert.equal(await page.locator('#log, [data-key=live-restart], [data-key=live-stop]').count(), 0);
  await shot('revoked');
  console.log('A second computer opened the machine through Connect, until access was turned off.');

  await launch('alone');
  await title('How will you use Tubs?');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await click('setup-later');
  await title('Machines');
  await click('add');
  await title('Add machine');
  for (const profile of ['home', 'away'])
    assert(!/test-one|tubd_session/.test(await readFile(join(f.root, profile, 'fleet.json'), 'utf8')));
  assert.deepEqual(errors, []);
  console.log('Setup without an account passed.');
} catch (error) {
  console.log(await page?.locator('body').innerText().catch(() => ''), errors, JSON.stringify((await read().catch(() => ({}))).computer));
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  await f.close();
}
