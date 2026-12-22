// Real Desktop shell with a disposable profile. The test launcher skips the
// personal browser and pasteboard and makes the local Docker socket unusable.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { runtime } from '../tools/runtime.mjs';

const root = await mkdtemp(join(tmpdir(), 'tubs-mode-'));
const out = resolve('.shots/onboarding');
await mkdir(out, { recursive: true });
const errors = [];
let logins = 0;
const auth = createServer((req, res) => {
  const reply = value => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  if (req.url === '/.well-known/openid-configuration')
    return reply({
      issuer: origin,
      authorization_endpoint: origin + '/authorize',
      token_endpoint: origin + '/token',
      userinfo_endpoint: origin + '/me',
    });
  if (req.url === '/oauth/clients/register') return reply({ client_id: 'test-desktop' });
  if (req.url === '/token') {
    logins++;
    return reply({ access_token: 'test-account', refresh_token: 'test-rotation', expires_in: 3600 });
  }
  if (req.headers.authorization === 'Bearer test-account') {
    if (req.url === '/me') return reply({ sub: 'listener', email: 'alex@example.test' });
    if (req.url === '/v1/fleet')
      return reply({ instances: [{ id: 'i_' + 'a'.repeat(20), name: 'studio', status: 'disabled' }] });
  }
  return res.writeHead(404).end();
});
auth.listen(0, '127.0.0.1');
await once(auth, 'listening');
const origin = 'http://127.0.0.1:' + auth.address().port;
let app, page, win, profile;
async function launch(which) {
  if (app) await app.close();
  profile = join(root, which);
  const args = [
    '--user-data-dir=' + profile,
    '--disable-background-networking',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--hide-scrollbars',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ];
  if (process.platform === 'linux') args.push('--ozone-platform=x11', '--password-store=basic');
  if (process.platform === 'darwin') args.push('--use-mock-keychain');
  app = await _electron.launch({
    executablePath: runtime(),
    chromiumSandbox: true,
    args: [...args, resolve('test/harness.mjs')],
    env: {
      ...process.env,
      DOCKER_HOST: 'unix://' + join(root, 'no-engine.sock'),
      DOCKER_CONTEXT: '',
      TEST_ORIGIN: origin,
      TEST_NODE: '1',
      TEST_ENGINE: '1',
    },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
  win = await app.browserWindow(page);
  await app.evaluate(({ clipboard, dialog }, dir) => {
    let text = '';
    clipboard.writeText = v => {
      text = v;
    };
    clipboard.readText = () => text;
    dialog.showOpenDialog = async () => ({ filePaths: [dir] });
  }, root);
  await page.locator('h1').waitFor();
}
const click = key =>
  page
    .locator('[data-key="' + key + '"]:visible')
    .first()
    .click();
const choose = async mode => {
  await page.check('[name=mode][value=' + mode + ']');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
};
const title = name => page.getByRole('heading', { name, exact: true }).first().waitFor();
const read = () => page.evaluate(async () => (await window.desktop.read()).state);
async function capture(name, fit = false) {
  for (const [width, height] of [
    [760, 1024],
    [1080, 1920],
    [1120, 790],
  ]) {
    await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
    await page.waitForFunction(w => innerWidth === w, width);
    await page.evaluate(() => document.fonts.ready);
    await delay(130);
    const layout = await page.evaluate(() => {
      const de = document.documentElement;
      const title = document.querySelector('.welcome-art h1');
      const mascot = document.querySelector('.welcome-art .sailor');
      if (title && mascot) {
        const text = document.createRange();
        text.selectNodeContents(title);
        if (text.getBoundingClientRect().right >= mascot.getBoundingClientRect().left) {
          throw new Error('Title overlaps the illustration');
        }
      }
      return {
        horizontal: de.scrollWidth - de.clientWidth,
        vertical: de.scrollHeight - de.clientHeight,
        missing: [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => i.src),
      };
    });
    await page.screenshot({
      path: join(out, name + (width === 1080 ? '-portrait' : width === 760 ? '-window' : '') + '.png'),
      fullPage: true,
    });
    assert.equal(layout.horizontal, 0, name + ' overflow at ' + width);
    if (fit) assert(layout.vertical <= 1, name + ' action below fold at ' + width + ' by ' + layout.vertical + 'px');
    assert.deepEqual(layout.missing, []);
  }
}
try {
  await launch('development');
  await title('How will you use Tubs?');
  assert(await page.isChecked('[name=mode][value=remote]'), 'Remote control is ready to go');
  assert(!(await page.locator('nav').isVisible()));
  await capture('welcome', true);
  await choose('full');
  await title('Full Tubs');
  await capture('full', true);
  await click('setup-back');
  await title('How will you use Tubs?');
  assert(await page.isChecked('[name=mode][value=full]'), 'going back keeps the choice');
  await choose('full');
  await click('setup-custom');
  await title('Make it yours');
  await capture('device', true);
  await page.fill('#device-profile input[name=name]', 'Studio Desk');
  await page.getByRole('radio', { name: 'Rocket' }).check();
  const violet = page.getByRole('radio', { name: 'Violet' });
  const violetFill = () => violet.evaluate(el => getComputedStyle(el.nextElementSibling).backgroundColor);
  await violet.hover();
  assert.equal(await violetFill(), 'rgb(155, 123, 255)', 'hover preserves the color before selecting');
  await violet.check();
  await violet.hover();
  assert.equal(await violetFill(), 'rgb(155, 123, 255)', 'the check mark still sits on the selected color');
  await page.getByRole('radio', { name: 'Rocket' }).hover();
  assert.equal(await violetFill(), 'rgb(155, 123, 255)');
  await capture('device-edited', true);
  await page.locator('#device-profile button.primary').click();
  await page.getByRole('button', { name: 'Set up Docker' }).waitFor();
  assert.deepEqual((await read()).device, { name: 'studio-desk', color: '#9b7bff', icon: 'rocket' });
  await click('setup-back');
  assert.equal(await page.locator('#device-profile input[name=name]').inputValue(), 'studio-desk');
  await page.locator('#device-profile button.primary').click();
  await page.getByRole('button', { name: 'Set up Docker' }).waitFor();
  await capture('offline', true);
  assert.equal(await page.locator('[data-key=docker-download],[data-key=docker-start]').count(), 0);
  await click('docker-install');
  await title('Downloading Docker');
  assert.equal(await page.getByRole('progressbar').getAttribute('value'), '42');
  await capture('download', true);
  await click('setup-back');
  await title('Make it yours');
  await page.locator('#device-profile button.primary').click();
  await page.getByRole('button', { name: 'Set up Docker' }).waitFor();
  await click('docker-install');
  await title('Docker needs another try');
  await capture('retry', true);
  await click('docker-install');
  await title('Starting Docker');
  await capture('starting', true);
  await title('Ready for Full Tubs');
  await capture('ready', true);
  assert.equal((await read()).desktopMode, null);
  await click('setup-connect');
  await title('Connect your fleet');
  await click('setup-back');
  await click('setup-back');
  await click('setup-back');
  await title('Full Tubs');
  await click('setup-back');
  await choose('remote');
  await title('Remote control');
  const connect = page.locator('.connect-choice');
  await connect.getByText('Find the machines linked to your account', { exact: true }).waitFor();
  await page.getByText('Enter your leader’s dashboard address', { exact: true }).waitFor();
  assert.equal(await connect.locator('.badge img').getAttribute('src'), 'assets/connect.svg');
  assert.equal(await page.getByRole('button', { name: /Open Fleet|Start developing/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Setup later' }).count(), 1);
  assert((await connect.boundingBox()).height > (await page.locator('[data-key=setup-direct]').boundingBox()).height);
  await capture('remote', true);
  await click('setup-direct');
  await capture('direct');
  await click('setup-back');
  await click('setup-later');
  await title('Machines');
  assert.equal(logins, 0);
  await page.getByRole('button', { name: 'Start developing' }).click();
  await title('Develop');
  assert.equal((await read()).computer, undefined);
  assert.equal((await read()).desktopMode, 'remote');
  await capture('develop');
  await page.fill('#create input', 'ocean-site');
  await page.locator('#create button').click();
  await title('ocean-site');
  const opened = app.waitForEvent('window', { timeout: 8000 });
  await click('preview');
  const preview = await opened;
  await preview.waitForURL('https://preview.invalid/**', { timeout: 8000 });
  assert.equal(await preview.locator('h1').textContent(), 'ocean-site');
  assert.equal(await preview.evaluate(() => typeof window.desktop), 'undefined');
  await preview.close();
  await click('agentBrief');
  const brief = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert(brief.includes('ocean-site') && brief.includes('deployment to me') && !brief.includes('test-account'));
  assert.equal(await page.locator('#target').count(), 0);
  await capture('project');
  await click('defaults');
  await capture('mode');
  await click('change-mode');
  await capture('change');
  await click('setup-cancel');
  await title('Defaults');
  assert.equal((await read()).desktopMode, 'remote');
  assert.equal(logins, 0);
  await assert.rejects(stat(join(profile, 'this-computer.json')), { code: 'ENOENT' });
  await launch('development');
  await title('Machines');
  assert.equal((await read()).computer, undefined);
  assert.equal(await page.locator('[data-key=startHere], [data-key=checkHere]').count(), 0);
  await capture('fleet');
  const saved = JSON.parse(await readFile(join(profile, 'fleet.json')));
  assert.equal(saved.desktopMode, 'remote');
  assert(!JSON.stringify(saved.defaults).includes('remote'));
  console.log('Remote development, local project handoff, switch cancellation and restart passed.');
  await launch('account');
  await choose('remote');
  await click('signIn');
  await page.locator('.overview[data-scope=machine]').waitFor();
  assert.equal(await page.locator('#machine-switcher .instance-info b').innerText(), 'studio');
  await capture('landed');
  assert.equal(logins, 1);
  assert.equal((await read()).machines.length, 1);
  assert.equal((await read()).desktopMode, 'remote');
  await click('defaults');
  await click('change-mode');
  // Already signed in, so there is nothing more to ask.
  await choose('remote');
  await page.locator('.overview').waitFor();
  assert.equal(logins, 1);
  await launch('address');
  await choose('remote');
  await click('setup-later');
  await title('Machines');
  await click('add');
  await title('Add machine');
  await click('existing');
  await title('Add existing');
  assert.equal(logins, 1);
  assert.deepEqual(errors, []);
  // One choice installs Docker too. Cancel, a failed download and trying
  // again all stay on the same path without asking anything new.
  await launch('auto');
  await choose('full');
  await click('start-local');
  await page.getByRole('heading', { name: /^Setting up / }).waitFor();
  await page.getByRole('progressbar').waitFor();
  assert.equal(await page.locator('.engine-progress b').innerText(), '42%');
  await capture('auto-download', true);
  await click('setup-back');
  await title('Full Tubs');
  await click('start-local');
  await title('Docker needs another try');
  await page.getByText('Check your internet connection and try again.').waitFor();
  await capture('auto-failed', true);
  await click('docker-install');
  await page.getByText('The first start can take a few minutes.').waitFor({ timeout: 12000 });
  await capture('auto-start', true);
  // The fixture has no real engine to run the controller on.
  await page.locator('[data-key=checkHere]').waitFor({ timeout: 15000 });
  await capture('auto-error', true);
  assert.equal((await read()).desktopMode, 'full');
  console.log('Connected discovery and manual address routes passed. No local owner created.');
} catch (error) {
  console.log(
    'Screen', (await read().catch(() => ({}))).computer?.stage,
    await page
      ?.locator('body')
      .innerText()
      .catch(() => ''),
    errors,
  );
  throw error;
} finally {
  await app?.close().catch(() => {});
  auth.close();
  auth.closeAllConnections();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
}
