// Run the actual package with a throwaway profile. Only the unique resources
// created for that profile are removed. No live dashboard is ever opened.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, readFile, writeFile, realpath } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { windowShot } from './window-shot.mjs';
import { LocalNode } from '../src/local-node.mjs';
import { disposableEngine } from './engine-fixture.mjs';

const executablePath = resolve(process.argv[2] || 'dist/linux-x64/tubs-desktop');
const context = join(dirname(executablePath), process.platform === 'darwin' ? '../Resources/server' : 'resources/server');
const profile = await realpath(await mkdtemp(join(tmpdir(), 'tubs-actual-desktop-')));
let app, page, win;
const errors = [];
const withProject = process.argv.includes('--deploy');
const managed = process.argv.includes('--managed') && disposableEngine(profile);
const get = key => page.locator('[data-key="' + key + '"]:visible').first();
const click = key => get(key).click();
async function launch(env = {}) {
  // Exercise the same Docker lookup a Finder launch gets, without relying
  // on Homebrew or Docker symlinks in the test runner's interactive PATH.
  const finder = process.platform === 'darwin' ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } : {};
  app = await _electron.launch({
    chromiumSandbox: true, executablePath, env: { ...process.env, ...finder,
      ...(managed && process.platform === 'linux' ? { DOCKER_CONTEXT: '', DOCKER_HOST: 'unix://' + join(profile, 'no-engine.sock') } : {}),
      ...env },
    args: ['--user-data-dir=' + profile, '--disable-background-networking', '--disable-gpu', '--hide-scrollbars',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-dev-shm-usage', '--password-store=basic',
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : [])],
  });
  await app.firstWindow();
  assert(await app.evaluate(({ app }) => app.isPackaged));
  assert.equal(await realpath(await app.evaluate(({ app }) => app.getPath('userData'))), profile);
  page = app.windows().find(w => w.url().startsWith('file:')) || await app.firstWindow();
  page.setDefaultTimeout(8000);
  win = await app.browserWindow(page);
  app.context().on('weberror', error => errors.push(error.error().message));
}
async function dashboard() {
  await page.waitForFunction(() => !!document.querySelector('body.direct #controls [data-instance]') ||
    !!document.querySelector('[data-key=checkHere]'), null, { timeout: managed ? 900000 : 120000 });
  assert(await page.locator('body.direct #controls [data-instance]').count(), await page.locator('main').innerText());
  const info = new LocalNode({ profile, context });
  for (let i = 0; i < 100; i++) {
    const dashboard = app.windows().find(w => w.url().startsWith(info.origin + '/'));
    if (dashboard) {
      await dashboard.locator('[data-nav=tubs]').first().waitFor({ state: 'attached', timeout: 12000 });
      assert.equal(await dashboard.evaluate(() => typeof window.desktop), 'undefined');
      assert(!await dashboard.locator('[data-nav=fleet], [data-nav=dev]').count());
      return dashboard;
    }
    await delay(100);
  }
  throw Error('No local dashboard');
}
async function launchAgain() {
  await app.close();
  if (managed) await managed.stop();
  await launch();
}
// Desktop's own page for this computer. The dashboard stays closed until
// somebody asks for all settings.
async function native() {
  await page.waitForFunction(() => !!document.querySelector('body.native .live h1') || !!document.querySelector('[data-key=checkHere]'),
    null, { timeout: managed ? 900000 : 120000 });
  assert(await page.locator('body.native .live h1').count(), await page.locator('main').innerText());
}
async function allSettings() {
  await click('fleet');
  if (!await get('dashboard').isVisible()) await click('details');
  await click('dashboard');
  return dashboard();
}
const choose = async mode => {
  await page.check('[name=mode][value=' + mode + ']');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
};
// Exercise the packaged Develop → Fleet → Terminal path without a hosted
// identity, non-local Docker or an interactive file picker.
async function deployHere(node, id) {
  await node.connect();
  const { token } = await node.login();
  const request = (path, method, body) => fetch(node.origin + '/v1/' + path, {
    method, body, redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { cookie: 'tubd_session=' + token, 'x-tubd-csrf': '1', 'content-type': 'application/json' },
  });
  // This disposable app checks navigation, not host storage. Avoid creating
  // a host systemd mount and remove the tub through the owner API on failure.
  const setting = await request('instance', 'PUT', JSON.stringify({ disks: false }));
  assert(setting.ok);
  assert.equal((await setting.json()).on, false);
  try {
    await exerciseDeploy(node, id);
  } finally {
    const response = await request('tubs/garden?confirm=garden', 'DELETE');
    assert(response.ok || response.status === 404, 'clean up the test deployment');
  }
}
async function exerciseDeploy(node, id) {
  const folder = join(profile, 'garden');
  await mkdir(folder);
  const compose = join(folder, 'compose.yaml');
  const contents = [
    'services:',
    '  gardener:',
    '    image: alpine:3',
    '    command: ["sleep", "600"]',
    '    stop_grace_period: 1s',
    '',
  ].join('\n');
  await writeFile(compose, contents);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ filePaths: [folder] });
    dialog.showMessageBox = async () => { throw Error('The review is the confirmation'); };
  }, folder);
  await click('dev');
  await click('open-folder');
  await get('review').waitFor();
  assert.equal(await page.inputValue('#target'), id, 'the private local controller is selected');
  assert.match(await page.locator('#target option:checked').textContent(), /^This computer · /);
  await click('review');
  await get('deploy').waitFor();
  await page.getByText(node.origin, { exact: true }).waitFor();
  await writeFile(compose, 'services: {}\n');
  await win.evaluate(w => w.setContentSize(360, 550));
  await page.waitForFunction(() => innerWidth === 360);
  await click('deploy');
  // Deploying goes straight to the new tub's own page.
  await page.getByRole('heading', { name: 'garden', exact: true }).waitFor({ timeout: 35000 });
  await page.screenshot({ path: '.shots/computer-deployed-compact.png' });
  await shots('computer-deployed');
  await page.locator('[data-key=openTub]:visible, [data-key=app-open]:visible').first().click();
  await native();
  await page.locator('.quick-tub[title=garden] [data-state=running], .quick-tub[title=garden]').first().waitFor({ timeout: 30000 });
  await shots('computer-native-garden');
  await click('fleet');
  await page.locator('.app-chip').filter({ hasText: 'garden' }).waitFor();
  const project = 'desk-' + node.record.key.slice(0, 12) + '-garden';
  const cid = await node.run(['ps', '-q', '--filter', 'label=com.docker.compose.project=' + project]);
  assert.match(cid, /^[a-f0-9]{12}$/);
  await shots('computer-deployed-fleet');
  await click('terminal');
  await page.getByText('gardener', { exact: true }).waitFor();
  await click('fleet');
  console.log('Reviewed files deployed on this computer. Fleet and Terminal picked up the running tub automatically');
}
async function shots(name, native = false) {
  const portrait = process.platform === 'linux' ? [1080, 1920] : [800, 1000];
  for (const [width, height] of [portrait,[1120,790]]) {
    if (process.platform === 'linux' && process.env.TUBS_WINDOW_SHOTS)
      await win.evaluate(w => w.setPosition(20, 20));
    await win.evaluate((win, size) => win.setContentSize(...size), [width, height]);
    await page.waitForFunction(width => innerWidth === width, width);
    await delay(240);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    const path = '.shots/' + name + (width < 1120 ? '-portrait' : '') + '.png';
    if (native) {
      await windowShot(win, path);
      if (process.platform === 'linux' && process.env.TUBS_WINDOW_SHOTS) {
        const png = await readFile(path);
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [width, height]);
      }
    }
    else await page.screenshot({ path, fullPage: true });
  }
}
try {
  await mkdir('.shots', { recursive: true });
  if (process.argv.includes('--quick')) {
    // Two clicks from a new profile to the native page, with nothing else
    // to answer. With --managed that includes installing Docker.
    await launch();
    await choose('full');
    await click('start-local');
    if (managed) {
      await page.getByRole('progressbar').waitFor({ timeout: 60000 });
      await shots('quick-download');
    }
    await native();
    await page.locator('.live[data-route=direct]').waitFor({ timeout: 30000 });
    await page.getByText('No tubs yet.').waitFor();
    await shots('quick-ready');
    const saved = JSON.parse(await readFile(join(profile, 'fleet.json')));
    assert.equal(saved.desktopMode, 'full');
    assert.equal(saved.machines[0].role, 'leader');
    assert.equal(saved.machines[0].setupStep, undefined, 'no setup guide is left over');
    assert.equal((await page.evaluate(() => window.desktop.read())).state.dashboard, undefined);
    await launchAgain();
    await native();
    await page.locator('.live[data-route=direct]').waitFor({ timeout: 60000 });
    assert.deepEqual(errors, []);
    console.log('Two clicks set up this computer and a restart returned to its page');
  } else {
  await launch({ DOCKER_CONTEXT: '', DOCKER_HOST: 'unix://' + join(profile, 'no-engine.sock') });
  await choose('full');
  await click('setup-custom');
  await page.locator('#device-profile button.primary').click();
  await page.locator('[data-key=docker-install], [data-key=docker-start], [data-key=setup-full]').first().waitFor();
  if (managed) assert.equal(await get('docker-install').count(), 1);
  await shots('computer-offline');
  assert.equal(new LocalNode({ profile, context }).record, undefined);
  await app.close();
  await launch();
  await choose('full');
  await click('setup-custom');
  const input = page.locator('#device-profile input[name=name]');
  await input.fill('---');
  await input.press('Enter');
  await page.getByText(/Use letters, numbers and dashes/).waitFor();
  await shots('computer-invalid');
  assert.equal(new LocalNode({ profile, context }).record, undefined);
  await input.fill('Studio Desk');
  await page.getByText('Shown in Fleet as studio-desk').waitFor();
  assert.equal(await page.locator('#notice.error').count(), 0);
  await shots('computer-start');
  await page.getByRole('radio', { name: 'Rocket' }).check();
  await page.getByRole('radio', { name: 'Violet' }).check();
  await input.press('Enter');
  await page.locator('[data-key=docker-install], [data-key=setup-connect]').first().waitFor({ state: 'attached', timeout: 25000 });
  if (managed) {
    await click('docker-install');
    await page.getByRole('progressbar').waitFor({ timeout: 20000 });
    await shots('computer-download');
    await page.getByRole('heading', { name: /Starting Docker|another try/ }).waitFor({ timeout: 960000 });
    await shots('computer-boot');
    await page.locator('[data-key=setup-connect], [data-key=docker-install]').first().waitFor({ state: 'attached', timeout: 330000 });
    const local = new LocalNode({ profile, context });
    assert.equal(local.managed?.endpoint, managed.engine.endpoint);
    assert.equal(local.record, undefined);
    console.log('Installed a new isolated Docker engine through the packaged app');
  } else if (await get('docker-use').count()) await click('docker-use');
  await page.locator('[data-key=setup-connect]').waitFor({ state: 'attached', timeout: 25000 });
  if (await page.locator('#separate-setup').count()) {
    await shots('computer-existing');
    await page.locator('#separate-setup summary').click();
  }
  await shots('computer-ready');
  await click('setup-connect');
  await shots('computer-connect');
  await click('setup-direct');
  await shots('computer-invite');
  await click('setup-back');
  await click('setup-solo');
  await shots('computer-role');
  assert.equal(await page.locator('#setup-create [name=role]').inputValue(), 'leader');
  await page.locator('#setup-create button.primary').click();
  await page.locator('.making').waitFor();
  await shots('computer-starting');
  let first = await dashboard();
  const node = new LocalNode({ profile, context });
  const saved = JSON.parse(await readFile(join(profile, 'fleet.json')));
  assert.equal(saved.machines.length, 1);
  assert.equal(saved.desktopMode, 'full');
  assert.equal(saved.machines[0].name, 'studio-desk');
  assert.equal(saved.machines[0].role, 'leader');
  assert.equal((await page.evaluate(async () => (await window.desktop.read()).state)).machines[0].status, 'Online');
  assert.deepEqual(saved.machines[0].profile, { icon: 'rocket', color: '#9b7bff' });
  assert.equal(saved.machines[0].setupStep, 2, 'first boot already has a machine name');
  assert.equal(saved.machines[0].origin, node.origin);
  assert(!JSON.stringify(saved).includes(node.record.proof));
  assert(!JSON.stringify(await page.evaluate(() => window.desktop.read())).includes(node.record.proof));
  assert(!first.url().includes(':7070'));
  const welcome = async (step, heading, shot) => {
    await first.waitForURL('**/#/welcome/' + step, { timeout: 16000 });
    await first.getByRole('heading', { name: heading, exact: true }).first().waitFor();
    await shots('computer-' + shot, true);
    assert(await first.locator('.wizard-nav').evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth;
    }), 'Step actions stay visible on ' + heading);
  };
  const nextStep = () => first.locator('.wizard-nav .wizard-next').click();
  await welcome(2, 'Shebang services', 'services');
  await first.locator('.wizard .svc-agree.off').waitFor();
  await nextStep();
  await welcome(3, 'Web addresses', 'web');
  await first.locator('.web-choice').first().waitFor();
  await first.locator('.web-choice').last().click();
  await first.locator('.web-choice[aria-pressed=true]').filter({ hasText: /don't have a domain/ }).waitFor();
  await shots('computer-local', true);
  await click('fleet');
  assert.equal(await allSettings(), first, 'A visit to Fleet preserves the setup document');
  await app.close();
  if (managed) {
    await managed.stop();
    console.log('Stopped the managed VM to exercise automatic recovery on launch');
  }
  await launch();
  first = await dashboard();
  await first.waitForURL('**/#/welcome/3', { timeout: 16000 });
  await first.locator('.web-choice[aria-pressed=true]').filter({ hasText: /don't have a domain/ }).waitFor();
  assert.equal(new LocalNode({ profile, context }).record.key, node.record.key);
  console.log('Full Tubs kept the private machine, identity and Web addresses step after restart');
  await nextStep();
  await welcome(4, 'Sign-in for your apps', 'providers');
  await nextStep();
  await welcome(5, 'GitHub', 'github');
  await nextStep();
  await welcome(6, 'House rules', 'rules');
  await nextStep();
  await welcome(7, 'Connect an agent', 'agents');
  await first.locator('.wizard-nav').getByRole('button', { name: 'Done', exact: true }).click();
  await first.locator('.stress-word').first().waitFor({ timeout: 18000 });
  assert.equal(JSON.parse(await readFile(join(profile, 'fleet.json'))).machines[0].setupStep, undefined);
  await native();
  await shots('computer-native');
  assert.equal(await allSettings(), first);
  await shots('computer-home', true);
  if (process.platform === 'linux') {
    // Age only the disposable cookie. The controller checks the live
    // session and the app must persist an extension without a sign-in.
    const options = { origin: node.origin, id: saved.machines[0].id };
    await win.evaluate(w => w.focus());
    // A cold build can take longer than the two-minute idle threshold.
    // CDP clicks do not count as OS input. Wake only the test X server.
    if (process.env.TUBS_TEST_XVFB === '1' && process.env.XAUTHORITY?.includes('/xvfb-run.'))
      execFileSync('xdotool', ['mousemove', '24', '20']);
    await app.evaluate(async ({ session }, { origin, id }) => {
      const jar = session.fromPartition('persist:machine-' + id).cookies;
      const [c] = await jar.get({ url: origin, name: 'tubd_session' });
      await jar.set({ url: origin, name: c.name, value: c.value, path: '/', httpOnly: true,
        sameSite: 'strict', expirationDate: Date.now() / 1000 + 86400 });
    }, options);
    await page.evaluate(() => window.desktop.refresh());
    let renewed = false;
    for (let i = 0; i < 60 && !renewed; i++) {
      await delay(100);
      renewed = await app.evaluate(async ({ session }, { origin, id }) => {
        const [c] = await session.fromPartition('persist:machine-' + id).cookies.get({ url: origin, name: 'tubd_session' });
        return c?.expirationDate > Date.now() / 1000 + 29 * 86400 && c.hostOnly && c.httpOnly && c.sameSite === 'strict';
      }, options);
    }
    assert(renewed, 'active cookie renewed and kept its host-only, strict policy');
    console.log('An active Desktop dashboard silently renewed the private owner cookie.');
  }
  await first.evaluate(() => { location.hash = '#/tubs'; });
  await first.locator('.first-tub').waitFor();
  await first.locator('.core-group .group-open').waitFor();
  await shots('computer-empty', true);
  await first.getByRole('button', { name: 'Upload ZIP or Compose' }).click();
  await first.locator('dialog[open] .drop').waitFor();
  await first.keyboard.press('Escape');
  await first.getByRole('link', { name: 'Browse templates' }).click();
  await first.waitForURL('**/#/templates');
  console.log('Local dashboard opened without a manual sign-in');
  await click('machine-owner');
  await first.getByRole('button', { name: 'Sign out', exact: true }).click();
  await first.locator('.auth-body').waitFor();
  await get('resumeHere').waitFor();
  await first.getByText(/Choose Sign in at the top/).waitFor();
  await shots('computer-signout', true);
  await first.locator('.auth-forgot').click();
  const recovery = first.locator('.recovery-where');
  assert.match(await recovery.innerText(), new RegExp('docker logs ' + node.record.container.slice(0, 12)));
  assert(!/docker compose/.test(await first.locator('.recovery').innerText()));
  await shots('computer-recovery', true);
  await app.close();
  await launch();
  await native();
  await get('resumeHere').waitFor();
  assert.equal(await page.locator('.quick-tub').count(), 0);
  await shots('computer-native-signin');
  await click('resumeHere');
  await page.locator('.live[data-route=direct]').waitFor();
  await get('resumeHere').waitFor({ state: 'detached' });
  assert.equal((await page.evaluate(() => window.desktop.read())).state.dashboard, undefined);
  console.log('Explicit sign out persisted through restart and required Sign in on the native page');
  await click('fleet');
  await get('details').waitFor();
  await get('scope').waitFor();
  await shots('computer-fleet');
  await click('details');
  await shots('computer-details');
  await click('terminal');
  await page.getByText('No services are running.').waitFor();
  assert.equal(await page.locator('#sshStart').count(), 0);
  await shots('computer-terminal');
  await click('fleet');
  if (withProject) await deployHere(node, saved.machines[0].id);
  await click('defaults');
  await click('change-mode');
  await choose('remote');
  await page.getByText(/Your local tubs will keep running/).waitFor();
  await shots('computer-switch');
  await click('setup-later');
  // Leaving the active dashboard is asynchronous. Check the result when
  // the user actually arrives in Fleet, after the mode switch completes.
  await page.getByRole('heading', { name: 'Machines', exact: true }).waitFor();
  const switched = (await page.evaluate(() => window.desktop.read())).state;
  assert.equal(switched.desktopMode, 'remote');
  assert.equal(switched.computer, undefined);
  assert.equal(switched.machines.length, 0);
  await node.connect();
  assert(await node.running(), 'switching modes leaves the machine running');
  await app.close();
  await launch();
  await get('defaults').waitFor();
  assert.equal((await page.evaluate(() => window.desktop.read())).state.computer, undefined);
  await click('defaults');
  await click('change-mode');
  await choose('full');
  await get('setup-resume').waitFor({ timeout: 20000 });
  await shots('computer-resume');
  await click('setup-resume');
  await native();
  assert.equal(new LocalNode({ profile, context }).record.key, node.record.key);
  console.log('Full → Remote control → restart → Full restored the same machine without rerunning setup');
  await click('fleet');
  await allSettings();
  await app.close();
  node.record.version = '0'.repeat(64);
  node.save();
  await launch();
  await native();
  assert.equal((await page.evaluate(() => window.desktop.read())).state.machines.length, 1);
  await click('fleet');
  await click('details');
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
  await click('updateHere');
  // Wait for the UI to complete the update, including graceful shutdown
  // in the guest, before using the replaced controller's controls.
  await get('updateHere').waitFor({ state: 'hidden', timeout: 15000 });
  await get('details').waitFor({ timeout: 120000 });
  const refreshed = (await page.evaluate(() => window.desktop.read())).state;
  assert.equal(refreshed.computer.stage, 'running');
  assert.equal(refreshed.computer.update, false);
  assert(!new LocalNode({ profile, context }).updateAvailable);
  if ((await get('details').getAttribute('aria-expanded')) !== 'true') await click('details');
  await click('stopHere');
  await get('startHere').waitFor({ timeout: 28000 });
  await shots('computer-stopped');
  await click('startHere');
  await native();
  await click('fleet');
  const updated = new LocalNode({ profile, context });
  await updated.connect();
  await updated.run(['stop', updated.record.container], { timeout: 30000 });
  await page.evaluate(() => window.desktop.refresh());
  await get('startHere').waitFor({ timeout: 22000 });
  await updated.run(['start', updated.record.container]);
  await page.evaluate(() => window.desktop.refresh());
  await get('details').waitFor({ timeout: 26000 });
  const back = await allSettings();
  await back.locator('.stress-word').first().waitFor();
  console.log('External Docker stop and start detected without re-adding the machine');
  await click('machine-owner');
  await back.getByText('Account settings', { exact: true }).first().click();
  await back.getByRole('button', { name: 'Switch to a password' }).click();
  assert(await back.locator('dialog input[name=username]').inputValue());
  await back.locator('dialog input[name=username]').fill('local-owner');
  const password = 'fixture-password-123';
  for (const input of await back.locator('dialog input[type=password]').all()) await input.fill(password);
  await back.locator('dialog button[type=submit]').click();
  await back.getByRole('button', { name: 'Change password' }).waitFor({ timeout: 10000 });
  await click('machine-owner');
  await back.getByRole('button', { name: 'Sign out', exact: true }).click();
  await back.locator('.auth-body input[name=username]').waitFor();
  await get('resumeHere').waitFor({ state: 'hidden' });
  await back.locator('.auth-forgot').click();
  assert.match(await back.locator('.recovery-where').innerText(), new RegExp('docker logs ' + updated.record.container.slice(0, 12)));
  await back.getByRole('button', { name: 'Back to sign in' }).click();
  await back.locator('.auth-body input[name=username]').fill('local-owner');
  await back.locator('.auth-body input[name=password]').fill(password);
  await back.locator('.auth-body button[type=submit]').click();
  await back.evaluate(() => { location.hash = '#/'; });
  await back.locator('.stress-word').first().waitFor();
  assert.equal(await updated.login().then(() => true, () => false), false);
  console.log('Password conversion retired the profile sign-in and the normal password worked');
  assert.deepEqual(errors, []);
  console.log('Restored the same computer, stopped and restarted it from Fleet');
  }
} catch (e) {
  console.error('Test step failed', e.message?.split('\n')[0]);
  if (page && !page.isClosed()) {
    const shell = await page.evaluate(async () => (await window.desktop.read()).state).catch(() => undefined);
    console.error('Desktop status', shell?.desktopMode, shell?.computer?.stage, shell?.machines.map(m => [m.status, m.setupStep]));
    console.error('Page routes', app.windows().map(w => new URL(w.url()).hash.split('?')[0]));
  }
  if (page && !page.isClosed()) console.error((await page.locator('main').innerText()).slice(0, 360), errors);
  throw e;
} finally {
  await app?.close().catch(() => {});
  const node = new LocalNode({ profile, context });
  if (node.record && !managed) {
    await node.connect();
    if (withProject) {
      const project = 'desk-' + node.record.key.slice(0, 12) + '-garden';
      const filter = 'label=com.docker.compose.project=' + project;
      const containers = await node.run(['ps', '-aq', '--filter', filter]);
      if (containers) await node.run(['rm', '-f', ...containers.split('\n')]);
      const networks = await node.run(['network', 'ls', '-q', '--filter', filter]);
      if (networks) await node.run(['network', 'rm', ...networks.split('\n')]);
    }
    const c = await node.inspect('container', node.record.container || node.resource);
    if (c?.Config.Labels?.['pro.shebang.tubs.desktop'] === node.record.key) await node.run(['rm', '-f', c.Id]);
    const v = await node.inspect('volume', node.resource);
    if (v?.Labels?.['pro.shebang.tubs.desktop'] === node.record.key) await node.run(['volume', 'rm', node.resource]);
  }
  if (managed) await managed.remove();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
