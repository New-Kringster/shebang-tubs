import { checkDashboard } from './dashboard.mjs';
import { _electron } from 'playwright-core';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { startMachine, parseInvitation } from '../../setup/machine.mjs';
import { Auth } from '../../tubd/src/auth.ts';
import { createHandler } from '../../tubd/src/api.ts';
import { runtime } from '../tools/runtime.mjs';

const dir = await mkdtemp(join(tmpdir(), 'tubs-desktop-'));
const uploads = [],
  errors = [];
const auth = new Auth(dir);
await auth.init();
let cookie;
let fleetOffline = true;
let workshopOnline = false;
let workshopWriteStatus = 503;
let cloudDefaults = { revision: 0, preferences: null }, syncCalls = 0;
let syncOffline = false, syncDenied = 0;
const api = createHandler({
  auth,
  instance: { version: 'test' },
  settings: { name: 'studio', async sawOwnerAt() {} },
  onboarding: { done: true },
  remoteDashboard: { directoryId: async () => 'i_aaaaaaaaaaaaaaaaaaaa' },
  web: { serve: () => false },
  store: {
    servicesConsent: () => ({ agreed: false }),
    machineStats: async () => ({ machine: {} }),
    meshHeadView: async () => ({ choice: { kind: 'shebang' }, own: { on: false } }),
    logs: async () => '',
    get: async name => ({ name, services: [{ service: 'web', state: 'running' }] }),
    list: async () => [{ name: 'notes', services: [{ state: 'running' }] }],
    async deploy(name, zip, _password, by) {
      assert.equal(by, 'owner');
      assert.equal(name, 'garden');
      uploads.push(unzipSync(await readFile(zip)));
      return { name };
    },
    settle: async (_name, result) => result,
  },
});
const fixture = createServer(async (req, res) => {
  const reply = (data) => res.end(JSON.stringify(data));
  if (req.url === '/v1/setup') {
    res.setHeader('Set-Cookie', 'tubd_session=' + cookie + '; Path=/; HttpOnly; SameSite=Strict');
    res.setHeader('Content-Type', 'application/json');
    return reply({ needed: false });
  }
  if (req.url === '/.well-known/openid-configuration')
    return reply({
      issuer: origin,
      authorization_endpoint: origin + '/authorize',
      token_endpoint: origin + '/token',
      userinfo_endpoint: origin + '/me',
    });
  if (req.url === '/oauth/clients/register') return reply({ client_id: 'fixture' });
  if (req.url === '/token') return reply({ access_token: 'test-credential' });
  if (req.headers.authorization === 'Bearer test-credential') {
    if (req.url === '/me') return reply({ sub: 'sample', email: 'owner@example.invalid' });
    if (req.url === '/v1/tubs/preferences') {
      syncCalls++;
      if (syncOffline || syncDenied) { res.statusCode = syncDenied || 503; return reply({}); }
      if (req.method !== 'GET') {
        let text = '';
        for await (const chunk of req) text += chunk;
        const { revision, preferences } = JSON.parse(text);
        if (revision !== cloudDefaults.revision) { res.statusCode = 409; return reply({}); }
        cloudDefaults = { revision: revision + 1, preferences: req.method === 'DELETE' ? null : preferences };
      }
      return reply(cloudDefaults);
    }
    if (req.url === '/v1/fleet/i_bbbbbbbbbbbbbbbbbbbb/actions') {
      let text = '';
      for await (const chunk of req) text += chunk;
      if (JSON.parse(text).op === 'list') return reply({ tubs: [{ name: 'garden', state: 'running' }] });
      res.statusCode = workshopWriteStatus;
      return reply({ error: 'Not confirmed' });
    }
    if (req.url === '/v1/fleet' && fleetOffline)
      return res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><!-- shebang-relay-offline -->');
    if (req.url === '/v1/fleet')
      return reply({
        instances: [
          { id: 'i_aaaaaaaaaaaaaaaaaaaa', name: 'studio', status: 'online' },
          { id: 'i_bbbbbbbbbbbbbbbbbbbb', name: 'workshop', status: workshopOnline ? 'online' : 'disabled' },
          { id: 'i_cccccccccccccccccccc', name: 'home-lab', status: 'offline' },
        ],
      });
  }
  return api(req, res);
});
fixture.listen(0, '127.0.0.1');
await once(fixture, 'listening');
const origin = 'http://127.0.0.1:' + fixture.address().port;
const args = [
  '--hide-scrollbars',
  '--disable-background-networking',
  '--disable-gpu',
  '--password-store=basic',
  '--disable-dev-shm-usage',
];
if (process.platform === 'linux') args.push('--ozone-platform=x11');
if (process.platform === 'darwin') args.push('--use-mock-keychain');
let electron, machine, page;
try {
  await mkdir('.shots', { recursive: true });
  await checkDashboard(dir, args, process.argv[2]);
  if (process.argv[2]) {
    electron = await _electron.launch({
      chromiumSandbox: true,
      executablePath: resolve(process.argv[2]),
      args: [...args, '--user-data-dir=' + join(dir, 'packaged')],
    });
    const main = await electron.firstWindow();
    await main.locator('h1').waitFor({ timeout: 6000 });
    await main.getByRole('heading', { name: 'How will you use Tubs?' }).waitFor({ timeout: 6000 });
    assert.equal((await main.evaluate(() => window.desktop.read())).state.computer, undefined);
    assert((await main.evaluate(() => window.desktop.read())).state.available);
    assert(await electron.evaluate(({ app }) => app.isPackaged));
    if (process.platform === 'darwin') {
      const expected = JSON.parse(await readFile('package.json', 'utf8'));
      const info = await electron.evaluate(({ app }) => [app.name, app.getVersion(), process.arch]);
      assert.deepEqual(info, [expected.productName, expected.version, process.arch]);
    }
    const resources = await electron.evaluate(() => process.resourcesPath);
    const version = await readFile(join(resources, 'server/version'), 'utf8');
    assert.match(version, /^[a-f0-9]{64}$/);
    assert.equal(version, await readFile('.runtime/server/version', 'utf8'));
    await assert.rejects(readFile(join(resources, '../server/version')), { code: 'ENOENT' });
    if (process.platform === 'darwin') {
      // A quit from the OS must finish on its first request, even when the
      // window has to run asynchronous cleanup before Electron closes it.
      const child = electron.process();
      const exit = once(child, 'exit', { signal: AbortSignal.timeout(8000) });
      child.kill('SIGTERM');
      assert.deepEqual(await exit, [0, null]);
      electron = undefined;
    } else await electron.close();
    console.log('Packaged application booted');
  }
  electron = await _electron.launch({
    chromiumSandbox: true,
    executablePath: runtime(),
    args: [...args, '--user-data-dir=' + join(dir, 'profile'), resolve('test/harness.mjs')],
    env: { ...process.env, TEST_ORIGIN: origin, TEST_NODE: '1', DOCKER_HOST: 'unix://' + join(dir, 'no-engine.sock'), DOCKER_CONTEXT: '' },
  });
  page = await electron.firstWindow();
  // A Mac build may be running in someone's active desktop session. Keep
  // the fixture's temporary setup command and password off their pasteboard.
  if (process.platform === 'darwin') {
    await electron.evaluate(({ clipboard }) => {
      let text = '';
      clipboard.writeText = value => { text = value; };
      clipboard.readText = () => text;
      clipboard.clear = () => { text = ''; };
    });
  }
  page.setDefaultTimeout(6500);
  page.on('pageerror', (e) => errors.push(e.message));
  await electron.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ filePaths: [dir] });
    dialog.showMessageBox = async () => ({ response: 1 });
  }, dir);
  const click = (key) =>
    page
      .locator('[data-key="' + key + '"]')
      .first()
      .click();
  const title = (text) => page.getByRole('heading', { name: text, exact: true }).waitFor();
  await mkdir('.shots', { recursive: true });
  async function shot(name, mask = []) {
    await page.locator('body:not(.busy), body:has(#leave-setup[open])').waitFor();
    await page.evaluate(() => {
      const toast = document.querySelector('#notice:not(.error)');
      if (toast) toast.hidden = true;
    });
    for (const [width, height] of [
      [390, 844],
      [1120, 790],
    ]) {
      await (await electron.browserWindow(page)).evaluate((win, size) => win.setContentSize(...size), [width, height]);
      await page.waitForFunction((w) => innerWidth === w, width);
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        name + ' overflows',
      );
      assert(
        await page.evaluate(() => [...document.images].every((img) => !img.complete || img.naturalWidth)),
        name + ' has a broken icon',
      );
      if (width === 390)
        assert(
          await page.evaluate(
            () => {
              const rail = document.querySelector('nav').getBoundingClientRect();
              if (rail.height === 0) {
                const finish = document.querySelector('#finish .primary');
                if (!finish || !document.querySelector('[data-key="cancel"]')) return false;
                finish.scrollIntoView({ block: 'nearest', behavior: 'instant' });
                const rect = finish.getBoundingClientRect();
                return rect.top >= 0 && rect.bottom <= innerHeight &&
                  finish.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 4));
              }
              return rail.top >= document.querySelector('main').getBoundingClientRect().bottom -
                (document.documentElement.scrollHeight - innerHeight - window.scrollY);
            },
          ),
          name + ' has obscured controls',
        );
      // Put the fixed rail at the foot of a full-page capture, just as it sits at the foot of the window.
      if (width === 390)
        await page.evaluate(() => {
          const rail = document.querySelector('nav');
          rail.style.position = 'absolute';
          rail.style.bottom = innerHeight - document.documentElement.scrollHeight + 8 + 'px';
        });
      await page.screenshot({
        path: '.shots/' + name + (width === 390 ? '-phone' : '') + '.png',
        fullPage: true,
        mask,
        maskColor: '#414345',
      });
      if (width === 390) await page.evaluate(() => document.querySelector('nav').removeAttribute('style'));
    }
    console.log('Checked', name);
  }
  await title('How will you use Tubs?');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await click('setup-later');
  await title('Machines');
  assert.equal((await page.evaluate(() => window.desktop.read())).state.desktopMode, 'remote');
  await shot('fleet');
  await click('terminal');
  await shot('no-terminal');
  await click('fleet');
  await click('defaults');
  await page.check('input[name=view][value=table]');
  await page.check('input[name=webChoice][value=own]');
  await page.getByRole('button', { name: 'Save defaults' }).click();
  await shot('defaults');
  await click('fleet');
  await click('add');
  await shot('add');
  await click('website');
  await click('begin');
  await title('Confirm installation');
  await shot('website');
  await page.fill('#code input', '01234567');
  assert(await page.locator('#code button').isDisabled(), 'local discovery is still pending');
  await click('fleet');
  await page.waitForSelector('#leave-setup[open]');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.answer), 'stay');
  await shot('keep-setup');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#code input'), '0123 4567');
  await click('local-help');
  await shot('local-setup');
  await click('resume');
  assert.equal(await page.inputValue('#code input'), '0123 4567');
  await page.fill('#code input', '00000000');
  machine = await startMachine({
    invite: { source: 'website', code: '01234567', until: Date.now() + 30000 },
    print() {},
    lan: ['127.0.0.1'],
    label: 'garage',
    bootstrap: async () => ({ pending: true, allowed: true }),
  });
  await page.getByText('Machine found', { exact: true }).waitFor();
  assert.equal(await page.inputValue('#code input'), '0000 0000');
  assert(await page.locator('#code button').isEnabled());
  await shot('found');
  await page.locator('#code button').click();
  await page.locator('#code #notice.error').waitFor();
  assert(await page.locator('#code input:focus[aria-invalid=true]').count());
  await shot('wrong-code');
  await title('Confirm installation');
  await page.fill('#code input', '01234567');
  await page.locator('#code button').click();
  await title('Personalize');
  await click('cancel');
  await page.click('[data-answer=end]');
  await page.waitForSelector('body:not(.busy)');
  machine.close();
  await click('desktop');
  await shot('connection');
  await click('edit-defaults');
  await shot('new-defaults');
  await click('connection');
  await click('connect');
  await shot('connect');
  await click('local-mode');
  await click('begin');
  await title('Install Tubs');
  assert.equal(await page.locator('#code').count(), 0);
  await shot('command');
  await page.locator('#command-preview summary').click();
  assert(await page.locator('#command-preview code').isVisible());
  // Preserve the wrapping of the full command without capturing an invitation.
  const commandSample = page.locator('#command-preview code');
  const original = await commandSample.textContent();
  await commandSample.evaluate(el => {
    el.textContent = el.textContent.replace(/'([A-Za-z0-9_-]{32,})'/, (_, s) =>
      "'" + 'EXAMPLE_ONLY_'.repeat(Math.ceil(s.length / 13)).slice(0, s.length) + "'");
  });
  assert.notEqual(await commandSample.textContent(), original);
  await shot('inspect-command');
  await commandSample.evaluate((el, text) => el.textContent = text, original);
  await click('command');
  const command = await electron.evaluate(({ clipboard }) => clipboard.readText());
  assert.equal(command, await page.locator('code').textContent());
  machine = await startMachine({
    invite: parseInvitation(command.split("'")[3]),
    label: 'studio',
    print() {},
    lan: ['127.0.0.1'],
    bootstrap: async (op, b) => {
      if (op !== 'finish') return { pending: true };
      cookie = await auth.setup(b.username, b.password);
      return { ready: true, name: b.name };
    },
  });
  await title('Personalize');
  assert.equal(await page.locator('select[name=domain]').inputValue(), 'own');
  await shot('personalize');
  assert(await page.locator('#finish .primary').isDisabled());
  await page.fill('input[name=name]', 'studio-two');
  await page.locator('#personal-defaults summary').click();
  await click('password');
  await page.waitForSelector('body:not(.busy)');
  assert(await page.locator('#personal-defaults[open]').count());
  assert.equal(await page.inputValue('input[name=name]'), 'studio-two');
  assert(await page.locator('[data-key=password]:focus').count());
  await page.locator('#personal-defaults summary').click();
  assert(await page.locator('#finish .primary').isDisabled());
  await page.fill('input[name=name]', 'studio');
  await page.check('input[name=confirmed]');
  assert(await page.locator('#finish .primary').isEnabled());
  await shot('saved-password');
  await page.locator('#finish button.primary').click();
  await title('Ready');
  assert.equal(await page.locator('#code').count(), 0);
  await shot('ready');
  await click('fleet');
  await shot('paired');
  await click('link');
  await title('Sign in to studio');
  await shot('existing');
  await page.fill('#forward input[name=host]', 'studio.local');
  await page.fill('#forward input[name=user]', 'demo');
  await page.click('#forward button');
  await page.waitForSelector('body:not(.busy)');
  assert.equal(await electron.evaluate(({ clipboard }) => clipboard.readText()), 'ssh -N -L 127.0.0.1:7070:127.0.0.1:7070 demo@studio.local');
  assert((await page.evaluate(() => window.desktop.copyForward({host: 'studio.local;echo', user: 'demo', port: '22'}))).error);
  await page.fill('input[name=origin]', origin);

  await page.locator('#attach button').click();
  await page.locator('body.direct:not(.busy) #controls #machine-switcher').waitFor();
  // A nearby installer can leave its floating view ahead of the dashboard.
  // Wait for navigation and follow the same dashboard through park and resume.
  await page.locator('main .opening').waitFor({ state: 'hidden' });
  const dashboardView = await electron.evaluateHandle(({ BrowserWindow }, url) => {
    const [win] = BrowserWindow.getAllWindows();
    return win.contentView.children.find(view => view.webContents.getURL() === url);
  }, origin + '/');
  assert(await dashboardView.evaluate(view => view?.getVisible()), 'Dashboard fixture is visible');
  const dash = await dashboardView.evaluateHandle(view => view.webContents);
  assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  assert.deepEqual(
    await dash.evaluate((wc) =>
      wc.executeJavaScript(`[
      document.querySelector('script[type=module]').getAttribute('src'), localStorage.getItem('tubs.view'),
      localStorage.getItem('tubs.webChoice'), typeof window.desktop, typeof require
    ]`),
    ),
    ['/app.js', 'table', 'own', 'undefined', 'undefined'],
  );
  await click('fleet');
  await title('Machines');
  assert.equal(await dash.evaluate(wc => wc.isDestroyed()), false);
  assert.equal(await dashboardView.evaluate(view => view.getVisible()), false);
  await page.locator('.machine [data-key=details]').first().click();
  await page.locator('.machine [data-key=dashboard]').first().click();
  await page.locator('body.direct:not(.busy)').waitFor();
  await page.locator('main .opening').waitFor({ state: 'hidden' });
  assert.equal(await electron.evaluate(async ({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.getVisible());
    return view?.webContents.executeJavaScript("document.querySelector('script[type=module]').getAttribute('src')");
  }), '/app.js');
  await click('fleet');
  await title('Machines');
  await page.locator('.app-chip', { hasText: 'notes' }).waitFor();
  await shot('direct');
  await page.locator('.machine [data-key=details]').click();
  await shot('machine-details');
  await click('details');
  await page.locator('.machine [data-key=terminal]').first().click();
  await page.getByText('No services are running.').waitFor();
  assert.equal(await page.locator('[data-key=tubs]').getAttribute('aria-pressed'), 'true');
  await click('ssh');
  await click('fleet');
  await click('terminal');
  await page.fill('#sshStart [name=host]', 'server.invalid');
  await page.fill('#sshStart [name=user]', 'owner');
  await page.check('#sshStart [name=remember]');
  await shot('ssh-connect');
  await page.click('#sshStart button');
  await page.getByText('Connected to test host').waitFor();
  await page.keyboard.type('whoami');
  await page.getByText(/owner@studio:~. whoami/).waitFor();
  await shot('ssh-session');
  await click('sshStop');
  await page.waitForSelector('#sshStart');
  assert.equal(await page.inputValue('#sshStart [name=host]'), 'server.invalid');
  await click('tubs');
  await page.getByText('No services are running.').waitFor();
  await shot('no-services');
  await click('account');
  await shot('account');
  await click('signIn');
  await title('owner@example.invalid');
  const offline = page.getByText('Can’t reach Shebang Connect. Tubs will keep trying.', { exact: true });
  await offline.waitFor();
  assert.equal(await page.locator('[data-key=portal]').count(), 0);
  assert.equal(await page.locator('[data-key=signOut]').count(), 1);
  await shot('account-offline');
  await click('discover');
  await page.getByText('Still unavailable. Tubs will keep trying.').waitFor();
  await title('owner@example.invalid');
  await click('fleet');
  await offline.waitFor();
  await shot('fleet-offline');
  await click('account');
  fleetOffline = false;
  await click('discover');
  await page.getByText('Your machines appear in Fleet automatically.').waitFor();
  await title('owner@example.invalid');
  await shot('account-restored');
  await click('fleet');
  await page.getByText('workshop', { exact: true }).waitFor();
  assert.equal(await page.locator('.machine').count(), 3);
  await shot('machines');
  await page.locator('.machine').nth(1).locator('[data-key=details]').click();
  await page.locator('.machine').nth(1).locator('[data-key=terminal]').click();
  assert(await page.locator('[data-key=tubs]').isDisabled());
  assert(await page.locator('#sshStart').isVisible());
  await shot('remote-terminal');
  workshopOnline = true;
  await click('fleet');
  const workshop = page.locator('.machine').nth(1);
  // An older approval covers names, start and stop. The app opens anyway.
  await workshop.locator('.app-chip', { hasText: 'garden' }).click();
  await title('garden');
  assert.equal(await page.locator('[data-key=live-restart]').count(), 0, 'an older machine only starts and stops');
  await page.locator('[data-key=live-stop]:enabled').click();
  await page.locator('.live-error').waitFor();
  assert.match(await page.locator('.live-error').innerText(), /garden stopped on workshop.*Check its status/);
  await shot('workshop-warning');
  await click('live-dismiss');
  assert.equal(await page.locator('.live-error').count(), 0);
  workshopWriteStatus = 403;
  workshopOnline = false;
  await page.locator('[data-key=live-stop]:enabled').click();
  await page.locator('.live-error').waitFor();
  await click('fleet');
  assert.equal(await page.locator('.machine').count(), 3);
  assert.equal(await workshop.locator('.app-chip').count(), 0);
  assert.equal(await page.locator('.machine').first().locator('.app-chip').count(), 1);
  await shot('fleet-warning');
  await click('defaults');
  assert.equal(syncCalls, 0, 'sign-in alone does not turn on defaults sync');
  await click('get');
  const synced = () => page.getByRole('heading', { name: 'In sync' }).waitFor();
  await synced();
  assert.equal(cloudDefaults.preferences.view, 'table');
  assert.equal(cloudDefaults.preferences.webChoice, 'own');
  assert.equal(cloudDefaults.revision, 1);
  await shot('sync');
  await page.check('#defaults [name=overview][value=advanced]');
  await page.getByRole('button', { name: 'Save defaults' }).click();
  await synced();
  assert.equal(cloudDefaults.revision, 2);
  assert.equal(cloudDefaults.preferences.overview, 'advanced');
  syncOffline = true;
  await page.check('#defaults [name=view][value=cards]');
  await page.getByRole('button', { name: 'Save defaults' }).click();
  await page.getByRole('heading', { name: 'Saved here' }).waitFor();
  await shot('sync-offline');
  cloudDefaults = { revision: 3, preferences: { ...cloudDefaults.preferences, webChoice: 'none' } };
  syncOffline = false;
  await click('get');
  await page.getByRole('heading', { name: 'Choose your defaults' }).waitFor();
  await shot('sync-conflict');
  await click('pull');
  await synced();
  assert(await page.isChecked('#defaults [name=webChoice][value=none]'));
  assert(await page.isChecked('#defaults [name=view][value=table]'));
  assert.equal(cloudDefaults.revision, 3, 'choosing the cloud copy sends no write');
  syncDenied = 403;
  await page.check('#defaults [name=view][value=cards]');
  await page.getByRole('button', { name: 'Save defaults' }).click();
  await page.getByRole('heading', { name: 'Sync paused' }).waitFor();
  assert((await page.evaluate(() => window.desktop.read())).state.remote, 'preferences denial keeps Fleet');
  await shot('sync-paused');
  await click('account');
  await click('disconnect');
  await click('defaults');
  syncDenied = 401;
  await click('get');
  await page.getByRole('heading', { name: 'Sign in to resume sync' }).waitFor();
  assert(await page.isChecked('#defaults [name=view][value=cards]'));
  await shot('sync-expired');
  syncDenied = 0;
  await click('signIn');
  await synced();
  assert(!(await page.evaluate(() => window.desktop.read())).state.remote, 'reauthorization preserves hidden Fleet');
  assert.equal(cloudDefaults.revision, 4);
  assert.equal(cloudDefaults.preferences.view, 'cards');
  cloudDefaults = { revision: 5, preferences: null };
  await page.check('#defaults [name=advanced][value=false]');
  await page.getByRole('button', { name: 'Save defaults' }).click();
  await page.getByRole('heading', { name: 'Cloud copy removed' }).waitFor();
  assert.equal(cloudDefaults.revision, 5);
  await shot('sync-removed');
  await click('put');
  await synced();
  assert.equal(cloudDefaults.revision, 6);
  await page.locator('#sync-options summary').click();
  await click('off');
  await page.getByRole('button', { name: 'Enable sync' }).waitFor();
  await click('dev');
  await shot('develop');
  await page.fill('input[name=name]', 'garden');
  await page.locator('#create button').click();
  const previewWindow = electron.waitForEvent('window', async w => {
    try {
      await w.waitForURL('https://preview.invalid/**', { timeout: 3000 });
      return true;
    } catch { return false; }
  });
  await click('preview');
  const preview = await previewWindow;
  await preview.locator('h1').waitFor();
  assert.equal(await preview.locator('h1').textContent(), 'garden');
  assert.equal(await preview.evaluate(() => typeof window.desktop), 'undefined');
  await preview.screenshot({ path: '.shots/preview.png' });
  await preview.close();
  const suggested = await page.inputValue('#target');
  assert(suggested, 'sole direct target selected automatically');
  const remote = (await page.evaluate(() => window.desktop.read())).state;
  assert.equal(remote.computer, undefined);
  assert(remote.machines.some(m => m.id === suggested && !m.here && m.direct));
  await page.locator('[data-key=agentBrief]').waitFor();
  await shot('project');
  await page.selectOption('#target', '');
  await click('fleet');
  await click('dev');
  assert.equal(await page.inputValue('#target'), '', 'refresh respects the cleared target');
  assert(await page.isDisabled('[data-key="review"]'));
  await page.selectOption('#target', suggested);
  await click('review');
  await shot('review');
  assert.equal(uploads.length, 0);
  await click('deploy');
  // Straight to the tub on the machine it went to, and nothing went wrong.
  await page.getByRole('heading', { name: 'garden', exact: true }).waitFor();
  const target = remote.machines.find(m => m.id === suggested);
  assert.match(await page.locator('#machine-switcher').innerText(), new RegExp(target.name));
  assert.equal(await page.locator('#notice.error').count(), 0);
  await shot('deployed');
  assert.equal(uploads.length, 1);
  assert(uploads[0]['public/index.html']);
  for (const value of [
    JSON.stringify(await page.evaluate(() => window.desktop.read())),
    await readFile(join(dir, 'profile', 'fleet.json'), 'utf8'),
  ]) {
    assert(!value.includes('test-credential') && !value.includes(cookie));
  }
  assert.deepEqual(errors, []);
  console.log('Electron fixture passed with one reviewed upload');
} catch (error) {
  if (page && !page.isClosed())
    console.error('At', await page.locator('h1').allTextContents(), await page.locator('#notice').textContent(), errors);
  throw error;
} finally {
  machine?.close();
  await electron?.close();
  fixture.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
