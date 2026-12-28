// One sign-in and every linked machine is fully there: its dashboard, apps,
// files, settings and terminals, at home or away. Nothing to add, sign in to
// or switch on. Real portal, owner checks, links and renderer.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { runtime } from '../tools/runtime.mjs';
import { fleetFixture } from '../../../shebang-services/test/fleet-fixture.mjs';
import { approval } from '../src/connect.mjs';
import { windowShot } from './window-shot.mjs';

const f = await fleetFixture();
const out = resolve('.shots/connected');
await mkdir(out, { recursive: true });
const errors = [];
let app, page, win;
async function launch(profile) {
  await app?.close();
  const args = ['--user-data-dir=' + join(f.root, profile), '--disable-background-networking', '--disable-dev-shm-usage',
    '--disable-gpu', '--hide-scrollbars', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
  if (process.platform === 'linux') args.push('--ozone-platform=x11', '--password-store=basic');
  if (process.platform === 'darwin') args.push('--use-mock-keychain');
  app = await _electron.launch({ executablePath: runtime(), chromiumSandbox: true, args: [...args, resolve('test/harness.mjs')],
    env: { ...process.env, TEST_ORIGIN: f.origin, TEST_PORTAL: f.portal, TEST_NODE: '1', TEST_KEYCHAIN: 'plain', DOCKER_HOST: 'unix://' + join(f.root, 'no-engine.sock'), DOCKER_CONTEXT: '' } });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.stack));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text() + ' ' + m.location().url); });
  win = await app.browserWindow(page);
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
}
const click = (key, id) => page.locator('[data-key="' + key + '"]' + (id === undefined ? '' : '[data-id="' + id + '"]') + ':visible').first().click();
const title = name => page.getByRole('heading', { name, exact: true }).first().waitFor();
const read = async () => page.evaluate(async () => (await window.desktop.read()).state);
const row = async name => (await read()).machines.find(m => m.name === name);
async function until(test, label) {
  for (let i = 0; i < 200; i++) { if (await test()) return; await delay(75); }
  assert.fail(label);
}
async function shot(name) {
  for (const [width, height, suffix] of [[390, 844, '-phone'], [760, 1024, '-window'], [1120, 790, '']]) {
    await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
    await page.waitForFunction(w => innerWidth === w, width);
    await page.evaluate(() => document.fonts.ready);
    await delay(400);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name + ' overflows at ' + width);
    await page.screenshot({ path: join(out, name + suffix + '.png'), fullPage: true });
  }
}
// Electron never settles a script whose page navigates under it, so each look is limited.
const embedded = () => app.windows().length && Promise.race([delay(1500), app.evaluate(async ({ webContents }) => {
  const wc = webContents.getAllWebContents().find(w => /^http:\/\/127\.0\.0\.1:\d+\/(?:#|$)/.test(w.getURL()));
  return wc && { url: wc.getURL(), text: await wc.executeJavaScript('document.body.innerText'), cookie: await wc.executeJavaScript('document.cookie') };
})]);
async function pick(name) {
  await page.locator('#machine-switcher').click();
  await page.locator('#switch-menu:popover-open').waitFor();
  await page.locator('#switch-menu [role=menuitemradio]').filter({ hasText: name }).click();
}

try {
  const gb = 1e9, made = {};
  const extra = [];
  const list = (names, more = []) => ({ async list() { return [...names, ...more].map(([name, state, color, icon]) => ({ name, color, icon, createdAt: new Date(Date.now() - 9e8).toISOString(),
    services: ['web', 'db'].map(service => ({ service, state: state === 'running' ? 'running' : 'exited', exitCode: 0 })) })); },
    async start() {}, async stop() {} });
  const machine = async (name, look, workloads, numbers, full = true) => {
    const m = made[name] = await f.machine(name, true, { coordinated: true, live: true, full, look, workloads, numbers });
    const { permission } = await approval({ accessToken: 'test-one', subject: 'one' }, f.portal, 'manage', null, true, 'leader', true);
    await m.remote.connect(permission);
    await until(() => m.remote.status().online, name + ' reaches Connect');
  };
  await machine('studio', { icon: 'monitor', color: '#4d9de0' }, list([['photos', 'running', '#3ddc97', 'image'], ['jellyfin', 'running', '#9b7bff', 'clapperboard']]),
    { cpus: 10, load: [1.4, 1.2, 1], memory: { totalBytes: 32 * gb, availableBytes: 17 * gb }, disk: { totalBytes: 500 * gb, freeBytes: 310 * gb } });
  await machine('nas', { icon: 'hard-drive', color: '#ff9f1c' }, list([['notes', 'running', '#f5d547', 'notebook-pen'], ['backups', 'running', '#4d9de0', 'archive']], extra),
    { cpus: 4, load: [2.2, 2.1, 2], memory: { totalBytes: 16 * gb, availableBytes: 5 * gb }, disk: { totalBytes: 8000 * gb, freeBytes: 1100 * gb } });
  // The person is away from this one from the start.
  made.nas.away = true;
  await launch('home');
  await title('How will you use Tubs?');
  await page.getByRole('button', { name: 'Continue' }).click();
  await title('Remote control');
  await click('signIn');
  await until(async () => (await read()).machines.length === 2, 'Both machines are listed');
  await shot('after-sign-in');
  if (await page.locator('[data-key=setup-fleet]:visible').count()) await click('setup-fleet');
  await until(async () => (await read()).machines.every(m => m.direct && m.gateway), 'Both open by themselves');
  await until(async () => (await row('studio')).via === 'direct', 'studio is reached at its own address');
  assert.equal((await row('nas')).via, 'connect');
  await pick('Fleet');
  await page.locator('.overview[data-scope=fleet]').waitFor();
  await page.waitForFunction(() => /\d/.test(document.querySelector('#score')?.textContent) && document.querySelectorAll('.quick-tub').length === 4);
  await shot('fleet');
  console.log('One sign-in opened both machines, one at home and one away.');

  await click('go-settings');
  await title('Settings');
  await page.locator('[data-part=disks]').first().waitFor();
  assert.equal(await page.locator('.setting-missing').count(), 0, 'Every machine shows its settings');
  const disks = page.locator('[data-part=disks] .setting-main [data-key=setting]').first();
  await disks.click();
  await until(() => !made.studio.shared.disks && !made.nas.shared.disks, 'One switch changes both');
  await shot('settings');
  await click('fleet').catch(() => page.locator('[data-key=go-machines]').click());
  await title('Machines');
  await shot('machines');
  for (const word of ['Add an address', 'Needs sign-in', 'live view', '127.0.0.1']) assert(!(await page.locator('main').innerText()).includes(word), word);

  // The dashboard of the machine that is away.
  const nas = await row('nas');
  await page.locator(`[data-machine="${nas.id}"] [data-key=details]`).click();
  await page.locator(`[data-machine="${nas.id}"] [data-key=dashboard]`).click();
  await until(async () => (await embedded())?.text.length > 200, 'The dashboard opens');
  const shown = await embedded();
  assert(!shown.text.includes('Sign in'), 'It is signed in');
  assert.equal(shown.cookie, '', 'The key is not readable by the page');
  await delay(900);
  await windowShot(win, join(out, 'dashboard.png'));
  assert(made.nas.routes.length && made.nas.routes.every(r => r.startsWith('connect ')));

  // Home again. The same page keeps working on the shorter way.
  made.nas.away = false;
  await until(async () => (await row('nas')).via === 'direct', 'It moves to its own address');
  assert.equal((await embedded()).url.split('/#')[0], shown.url.split('/#')[0]);
  console.log('The whole dashboard works through Connect and moved home without a reload.');

  // From one tub straight into a shell in it, and back to the same page.
  await pick('Fleet');
  await click('go-overview');
  await page.locator('.quick-tub[title="notes on nas"]').click();
  await title('notes');
  await page.locator('[data-key=app-terminal]').first().waitFor();
  await shot('app');
  await page.locator('[data-key=app-terminal]').first().click();
  await until(async () => /Connected to web/.test((await embedded())?.text), 'A shell opens in the service');
  await delay(500);
  await windowShot(win, join(out, 'app-terminal.png'));
  await page.getByRole('button', { name: 'Back to notes' }).click();
  await title('notes');

  // Terminals and deploying.
  await click('go-terminal').catch(() => page.locator('[data-key=terminal]:visible').first().click());
  await title('Terminal');
  await shot('terminal');
  assert(!(await page.locator('main').innerText()).includes('direct dashboard'));

  // A project from this computer to the machine that is away. The review says
  // it is new, and it stays that way or nothing is sent.
  const project = join(f.root, 'tides'), sent = [];
  await mkdir(project);
  await writeFile(join(project, 'index.html'), '<h1>Tides</h1>');
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ filePaths: [folder] }); }, project);
  made.nas.extra = async (req, res, url) => {
    if (req.method !== 'PUT' || url.pathname !== '/v1/tubs/tides') return false;
    let size = 0;
    for await (const part of req) size += part.length;
    if (req.headers['if-none-match'] === '*') { res.writeHead(412).end('{}'); return true; }
    sent.push([size, req.headers['if-none-match']]);
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    return true;
  };
  await pick('nas');
  await click('dev');
  await click('open-folder');
  await title('tides');
  assert.equal(await page.inputValue('#target'), nas.id, 'The machine being looked at');
  await click('review');
  await title('Review deployment');
  assert.match(await page.locator('main').innerText(), /adds a new tub to nas/);
  await shot('review');
  await click('deploy');
  // The name is taken by a folder that is no tub: another name, not an update.
  await page.locator('#notice.error').filter({ hasText: 'isn’t a tub. Nothing was changed' }).waitFor();
  assert.equal(await page.locator('[data-key=deploy]').count(), 0);
  await shot('review-folder');
  await click('review');
  await title('Review deployment');
  extra.push(['tides', 'running', '#4d9de0', 'waves']);
  await click('deploy');
  await page.locator('.deploy-taken').filter({ hasText: 'Nothing was changed' }).waitFor();
  assert.match(await page.locator('main').innerText(), /updates and restarts tides on nas/);
  await page.getByRole('button', { name: 'Update and restart tides' }).waitFor();
  assert.equal(sent.length, 0);
  await shot('review-taken');
  await click('deploy');
  await title('tides');
  assert.equal(await page.locator('#notice.error').count(), 0);
  assert.match(await page.locator('#machine-switcher').innerText(), /nas/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1], undefined, 'An update, as the button said');
  console.log('A project was deployed to the machine that is away, once and as reviewed.');

  // Off on the machine: gone here within moments, and says so. What it told
  // before is gone from the switcher too, on any page.
  await pick('Fleet');
  await click('go-overview');
  await page.locator('.quick-tub[title="photos on studio"]').waitFor();
  await click('fleet').catch(() => page.locator('[data-key=go-machines]').click());
  await title('Machines');
  const scores = async () => {
    await page.locator('#machine-switcher').click();
    await page.locator('#switch-menu:popover-open').waitFor();
    const found = await page.locator('#switch-menu [role=menuitemradio]').evaluateAll(rows => Object.fromEntries(rows.map(r => [r.querySelector('b').textContent, r.querySelector('em').textContent])));
    await page.keyboard.press('Escape');
    return found;
  };
  assert.match((await scores()).studio, /%/);

  // The list of shells in Terminal goes with it. An SSH address someone is
  // typing there stays, also when the machine comes back.
  const again = async name => {
    const { permission } = await approval({ accessToken: 'test-one', subject: 'one' }, f.portal, 'manage', (await made[name].remote.connection()).id, true, 'leader', true);
    await made[name].remote.connect(permission);
    await until(async () => (await page.evaluate(() => window.desktop.refresh()), (await row(name))?.direct), name + ' is back');
  };
  await pick('studio');
  await click('go-terminal').catch(() => page.locator('[data-key=terminal]:visible').first().click());
  await page.locator('.service-list').filter({ hasText: 'jellyfin' }).waitFor();
  await made.studio.remote.connect({ scope: 'revoke' });
  await page.locator('.service-list').waitFor({ state: 'detached' });
  assert(!(await page.locator('main').innerText()).includes('jellyfin'));
  await page.locator('#service-lock').filter({ hasText: 'Remote control is off' }).waitFor();
  await shot('terminal-off');
  await page.locator('#sshStart [name=host]').fill('server.local');
  await again('studio');
  await page.locator('[data-key=tubs]:not([disabled])').waitFor();
  assert.equal(await page.inputValue('#sshStart [name=host]'), 'server.local');
  await click('tubs');
  await page.locator('.service-list').filter({ hasText: 'jellyfin' }).waitFor();
  // Untouched, the page brings the services back by itself.
  await made.studio.remote.connect({ scope: 'revoke' });
  await page.locator('.service-list').waitFor({ state: 'detached' });
  await again('studio');
  await page.locator('.service-list').filter({ hasText: 'jellyfin' }).waitFor();
  const machines = async () => {
    await click('fleet').catch(() => page.locator('[data-key=go-machines]').click());
    await title('Machines');
  };
  const off = () => made.studio.remote.connect({ scope: 'revoke' });

  // An open search drops what went, and Enter opens nothing in its place.
  await machines();
  await page.keyboard.press('Control+k');
  await page.locator('#palette input').fill('jellyfin');
  await page.locator('#palette [data-found]').filter({ hasText: 'studio' }).waitFor();
  await off();
  await page.locator('#palette [data-found]').waitFor({ state: 'detached' });
  await page.keyboard.press('Enter');
  assert(await page.locator('#palette').evaluate(d => d.open));
  await page.locator('#palette').evaluate(d => d.close());
  await title('Machines');
  await again('studio');

  // So does the picture of its dashboard behind the open switcher.
  const { id: studioId } = await row('studio');
  await page.locator(`[data-machine="${studioId}"] [data-key=details]`).click();
  await page.locator(`[data-machine="${studioId}"] [data-key=dashboard]`).click();
  await until(async () => (await embedded())?.text.length > 200, 'The dashboard opens');
  await page.locator('#machine-switcher').click();
  await page.locator('#still').waitFor();
  assert(await page.locator('#still').evaluate(c => c.width > 100));
  await off();
  await page.waitForFunction(() => document.querySelector('#still').width === 0);
  await page.keyboard.press('Escape');
  await again('studio');

  await machines();
  // A question about it, its access page and a review for it end with it.
  await page.locator(`[data-machine="${studioId}"] [data-key=details]`).click().catch(() => {});
  await page.locator(`[data-machine="${studioId}"] [data-key=access]`).click();
  await title('Remote control');
  await click('revoke-access');
  await page.locator('#disconnect-fleet[open]').waitFor();
  await off();
  await page.locator('#disconnect-fleet').waitFor({ state: 'hidden' });
  await title('Remote control is off');
  // Turned back on elsewhere, the page follows.
  await again('studio');
  await title('Remote control');
  await page.locator('[data-key=revoke-access]').waitFor();
  await pick('studio');
  await click('dev');
  await title('tides');
  await page.selectOption('#target', studioId);
  await click('review');
  await title('Review deployment');
  await off();
  await title('tides');
  assert.match(await page.locator('#target option:checked').innerText(), /studio · Unavailable/);
  assert.equal((await read()).review, null);
  await shot('review-gone');
  await again('studio');
  // A message that is still open holds nothing back, and stays.
  await page.locator('#target option:checked:not([disabled])').waitFor({ state: 'attached' });
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ filePaths: ['/nowhere/at-all'] }); });
  await click('open-folder');
  await page.locator('#notice.error').waitFor();
  const said = await page.locator('#notice.error').innerText();
  await off();
  await page.locator('#target option:checked[disabled]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#notice.error').innerText(), said);
  await again('studio');
  await pick('Fleet').catch(() => {});
  await machines();
  await until(async () => /%/.test((await scores()).studio), 'studio reports again');
  await made.studio.remote.connect({ scope: 'revoke' });
  await until(async () => (await row('studio'))?.status === 'Disabled', 'Desktop is locked out');
  await page.locator('main').filter({ hasText: /Remote control (is )?off/ }).first().waitFor();
  const left = await scores();
  assert.equal(left.studio, '');
  assert.equal(left.Fleet, left.nas);
  await shot('off');

  // Off from here, over the very link it closes.
  await page.locator(`[data-machine="${nas.id}"] [data-key=details]`).click();
  await page.locator(`[data-machine="${nas.id}"] [data-key=access]`).click();
  await title('Remote control');
  await shot('access');
  await click('revoke-access');
  await page.locator('#disconnect-fleet[open]').waitFor();
  await delay(300);
  await page.screenshot({ path: join(out, 'access-confirm.png') });
  await page.locator('#disconnect-fleet [data-answer=end]').click();
  await until(async () => (await row('nas'))?.status === 'Disabled', 'Turned off from away');
  await page.getByRole('heading', { name: 'Remote control is off' }).waitFor();
  await shot('access-off');

  // Away from Fleet altogether, also when it is the last one.
  await again('nas');
  await again('studio');
  await click('fleet').catch(() => page.locator('[data-key=go-machines]').click());
  await title('Machines');
  for (const [name, left] of [['nas', 1], ['studio', 0]]) {
    const { id } = await row(name);
    await page.locator(`[data-machine="${id}"] [data-key=details]`).click();
    if (left) await shot('details');
    await page.locator(`[data-machine="${id}"] [data-key=leave-fleet]`).click();
    await page.locator('#disconnect-fleet[open]').waitFor();
    if (left) { await delay(300); await page.screenshot({ path: join(out, 'remove-confirm.png') }); }
    await page.locator('#disconnect-fleet [data-answer=end]').click();
    await page.locator('#notice').filter({ hasText: name + ' was removed from Fleet.' }).waitFor();
    await title('Machines');
    assert.equal((await read()).machines.length, left);
    if (left) await shot('removed');
  }
  await shot('removed-last');
  assert.equal((await read()).newControl, false, 'The sign-in page has said it');
  console.log('Terminals, turning it off from either end and removing machines work.');

  // Someone who signed in with an older Desktop is told once.
  await again('studio');
  const file = join(f.root, 'home', 'fleet.json');
  await app.close();
  app = undefined;
  const kept = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(kept.knowsControl, true);
  delete kept.knowsControl;
  await writeFile(file, JSON.stringify(kept));
  await launch('home');
  await page.locator('[data-part=new-control]').waitFor();
  await shot('told-once');
  await click('know-control');
  await page.locator('[data-part=new-control]').waitFor({ state: 'detached' });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).knowsControl, true);
  console.log('An earlier sign-in is told once what Desktop can do now.');

  // The sign-in ends between asking a machine to leave and hearing that it
  // did. An empty list then says nothing about the machine.
  const { id } = await row('studio');
  await until(async () => (await row('studio')).direct, 'studio opens');
  await click('fleet').catch(() => page.locator('[data-key=go-machines]').click());
  await title('Machines');
  let asked = false;
  made.studio.extra = async (req, res, url) => {
    if (req.method === 'POST' && url.pathname === '/v1/connect') { asked = true; f.expire(true); }
    return false;
  };
  await page.locator(`[data-machine="${id}"] [data-key=details]`).click();
  await page.locator(`[data-machine="${id}"] [data-key=leave-fleet]`).click();
  await page.locator('#disconnect-fleet [data-answer=end]').click();
  await page.locator('#notice.error').filter({ hasText: 'Couldn’t confirm the change' }).waitFor();
  assert(asked);
  assert(!(await page.locator('body').innerText()).includes('was removed'));
  await page.locator('main .hero [data-key=signIn]').waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Add a machine' }).count(), 0);
  await shot('expired');
  console.log('A sign-in that ends halfway never counts as a confirmation.');
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(error);
  console.error(errors.join('\n'));
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => {});
  await f.close();
}
