// Electron plus real owners, Fleet approvals and leader storage. Only the
// local Docker command runner and browser approval are replaced in harness.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import dns from 'node:dns';
import { once } from 'node:events';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { runtime } from '../tools/runtime.mjs';
import { fleetFixture } from '../../../shebang-services/test/fleet-fixture.mjs';
import { createHandler } from '../../tubd/src/api.ts';

const f = await fleetFixture();
const originalLookup = dns.lookup, originalCA = getCACertificates('default');
const output = resolve('.shots/leader');
await mkdir(output, { recursive: true });
let app, api;
const errors = [];
const look = { icon: 'rocket', color: '#9b7bff' };
const read = page => page.evaluate(async () => (await window.desktop.read()).state);
async function until(fn, label) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await delay(75);
  }
  assert.fail(label);
}

async function prepare(name) {
  if (app) { await app.close(); app = undefined; }
  const machine = await f.machine(name, true, { coordinated: true });
  await machine.deps.settings.setProfile(look);
  const profile = join(f.root, 'profile-' + name);
  const args = ['--user-data-dir=' + profile, '--disable-background-networking', '--disable-dev-shm-usage',
    '--disable-gpu', '--hide-scrollbars', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
  if (process.platform === 'linux') args.push('--ozone-platform=x11', '--password-store=basic');
  if (process.platform === 'darwin') args.push('--use-mock-keychain');
  app = await _electron.launch({
    executablePath: runtime(), args: [...args, resolve('test/harness.mjs')], chromiumSandbox: true,
    env: { ...process.env, TEST_ORIGIN: f.origin, TEST_PORTAL: f.portal, TEST_NODE: '1',
      TEST_CONTROLLER: machine.url, TEST_OWNER: machine.cookie.split('=')[1],
      DOCKER_HOST: 'unix://' + join(f.root, 'no-engine.sock'), DOCKER_CONTEXT: '' },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(9500);
  page.on('pageerror', e => errors.push(e.message));
  const win = await app.browserWindow(page);
  const action = key => page.locator('[data-key="' + key + '"]:visible').first().click();
  async function shot(label) {
    for (const [width, height, suffix] of [[1080, 1920, '-portrait'], [1120, 790, '']]) {
      await win.evaluate((win, size) => win.setContentSize(...size), [width, height]);
      await page.waitForFunction(w => innerWidth === w, width);
      await page.evaluate(() => document.fonts.ready);
      await delay(160);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        document.documentElement.scrollHeight <= innerHeight && !document.querySelector('button.primary:disabled')), label);
      await page.screenshot({ path: join(output, label + suffix + '.png') });
    }
  }
  await page.check('[name=mode][value=full]');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await action('setup-custom');
  await page.fill('#device-profile input[name=name]', name);
  await page.getByRole('radio', { name: 'Rocket' }).check();
  await page.getByRole('radio', { name: 'Violet' }).check();
  await page.locator('#device-profile button.primary').click();
  await page.locator('[data-key=setup-connect]').waitFor();
  if (name === 'studio') await shot('ready');
  await action('setup-connect');
  if (name === 'studio') await shot('connection');
  return { machine, profile, page, action, shot };
}
async function finish(desktop, expected, source, sync = false) {
  const { machine, page, profile } = desktop;
  const checked = page.locator('#setup-create input[name=role]:checked, #setup-create input[name=role][type=hidden]');
  assert.equal(await checked.inputValue(), expected);
  if (sync) await page.locator('#setup-create input[name=syncDefaults]').check();
  await page.locator('#setup-create button.primary').click();
  await until(async () => {
    const state = await read(page);
    assert.notEqual(state.computer?.stage, 'error', state.computer?.title);
    assert.equal(state.computer?.linkError, undefined);
    return state.computer?.stage === 'running' && await page.locator('.live h1').count() > 0;
  }, 'Opening the machine for ' + expected);
  const state = await read(page);
  assert.equal(state.desktopMode, 'full');
  assert.equal(state.machines.filter(m => m.owned).length, 1);
  const row = state.machines.find(m => m.owned);
  assert.equal(row.name, machine.deps.settings.name);
  assert.deepEqual(row.profile, look);
  assert.equal(row.role, expected);
  const status = await machine.deps.fleetLeader.status();
  assert.equal(status.source, source);
  assert.equal(status.role, expected);
  if (sync) assert(state.syncing);
  const file = await readFile(join(profile, 'fleet.json'), 'utf8');
  assert(!/tub-leader=|test-one|tubd_session/.test(file));
  assert(!file.includes(machine.cookie.split('=')[1]));
  assert.deepEqual(errors, []);
  console.log('Checked ' + source + ' setup of ' + row.name + ' as ' + expected + (sync ? ' with sync' : ''));
}

try {
  const first = await prepare('studio');
  await first.action('signIn');
  await first.page.locator('#setup-create').waitFor();
  await first.shot('first-leader');
  await finish(first, 'leader', 'connect', true);
  const leader = first.machine.deps.fleetLeader;
  await until(() => leader.connect.connected, 'No Connect leader channel');
  const second = await prepare('workshop');
  await second.action('signIn');
  await second.page.locator('#setup-create').waitFor();
  await second.shot('another-node');
  await finish(second, 'node', 'connect');
  const members = async () => (await leader.connect.backup())?.members;
  await until(async () => (await members())?.length === 2, 'Missing directory replica');
  for (const row of await members()) assert.deepEqual(row.profile, look);
  assert.deepEqual((await members()).map(m => m.name).sort(), ['studio', 'workshop']);
  assert.equal((await second.machine.remote.connection()).enabled, false);
  // An independent direct fleet with its own one-use invitation. Its TLS
  // certificate and DNS override exist only for the life of this test.
  const privateHost = await f.machine('greenhouse', true, { coordinated: true });
  const host = privateHost.deps.fleetLeader;
  await host.change({ action: 'role', role: 'leader' });
  const key = join(f.root, 'key.pem'), cert = join(f.root, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=leader.example.test', '-addext', 'subjectAltName=DNS:leader.example.test',
    '-out', cert, '-keyout', key], { stdio: 'pipe' });
  const pem = await readFile(cert, 'utf8');
  setDefaultCACertificates([...originalCA, pem]);
  dns.lookup = (name, ...args) => originalLookup(name === 'leader.example.test' ? '127.0.0.1' : name, ...args);
  api = createServer({ key: await readFile(key), cert: pem }, createHandler(privateHost.deps));
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');
  const address = 'https://leader.example.test:' + api.address().port;
  for (const standby of [false, true]) {
    const { invitation } = await host.change({ action: 'invite', address, standby });
    const d = await prepare(standby ? 'office' : 'desk');
    await d.action('setup-direct');
    const field = d.page.locator('#join-leader input');
    if (!standby) await d.shot('private-link');
    await field.fill(invitation);
    await d.page.locator('#join-leader button.primary').click();
    await d.page.locator('#setup-create').waitFor();
    assert.equal(await d.page.locator('input[value=leader]').count(), standby ? 1 : 0);
    assert((await d.page.locator('.leader-preview').innerText()).includes('leader.example.test'));
    if (standby) await d.page.locator('input[value=leader]').check();
    await d.shot(standby ? 'backup' : 'direct-node');
    await finish(d, standby ? 'leader' : 'node', 'direct', !standby);
    assert.equal((await d.machine.remote.connection()).connected, false);
    assert.equal((await d.machine.deps.fleetLeader.status()).active, 'greenhouse');
    assert.equal((await members()).length, 2);
    for (const name of (await readdir(d.profile)).filter(n => n.endsWith('.json')))
      assert(!(await readFile(join(d.profile, name), 'utf8')).includes(invitation.split('=')[1]));
  }
  assert.equal((await host.status()).direct.members.length, 2);
  console.log('Connect and direct membership remained separate, and invitations stayed out of saved Desktop state.');
} finally {
  if (app) await app.close();
  if (api) { api.close(); api.closeAllConnections(); }
  dns.lookup = originalLookup;
  setDefaultCACertificates(originalCA);
  await f.close();
}
