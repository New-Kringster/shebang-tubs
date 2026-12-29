// Several machines in one window: the dashboard for all of them, the switcher
// that picks one, and settings that apply everywhere or say who differs.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import { runtime } from '../tools/runtime.mjs';
import { fleetFixture } from '../../../shebang-services/test/fleet-fixture.mjs';
import { windowShot } from './window-shot.mjs';

const f = await fleetFixture();
const out = resolve('.shots/fleet-view');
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
    env: { ...process.env, TEST_ORIGIN: f.origin, TEST_PORTAL: f.portal, TEST_NODE: '1', DOCKER_HOST: 'unix://' + join(f.root, 'no-engine.sock'), DOCKER_CONTEXT: '' } });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.stack));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  win = await app.browserWindow(page);
  await app.evaluate(({ dialog }) => { globalThis.asked = []; dialog.showMessageBox = async (_, q) => { globalThis.asked.push(q.message); return { response: 1 }; }; });
}
const click = (key, id) => page.locator('[data-key="' + key + '"]' + (id === undefined ? '' : '[data-id="' + id + '"]') + ':visible').first().click();
const title = name => page.getByRole('heading', { name, exact: true }).first().waitFor();
const read = async () => page.evaluate(async () => (await window.desktop.read()).state);
const viewing = () => page.locator('#machine-switcher .instance-info b').innerText();
async function until(test, label) {
  for (let i = 0; i < 200; i++) { if (await test()) return; await delay(75); }
  assert.fail(label);
}
// The page of the machine on screen, as its own document has it.
const dash = () => Promise.race([delay(1500), win.evaluate(async w => {
  const view = w.contentView.children.find(v => v.webContents?.getURL().startsWith('http')), wc = view?.webContents;
  if (!wc || !view.getVisible() || wc.isLoadingMainFrame()) return;
  return { url: wc.getURL(), text: await wc.executeJavaScript('document.querySelector("main")?.innerText') };
})]);
const opened = (m, path, label) => until(async () => { const now = await dash(); return now?.text?.length > 10 && now.url === m.url + path; }, label);
const sizes = [[390, 844, '-phone'], [760, 1024, '-window'], [1440, 900, '-wide'], [1120, 790, '']];
async function shot(name) {
  for (const [width, height, suffix] of sizes) {
    await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
    await page.waitForFunction(w => innerWidth === w, width);
    await page.evaluate(() => document.fonts.ready);
    await delay(400);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), name + ' overflows at ' + width);
    assert.deepEqual(await page.evaluate(() => [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => i.src)), []);
    await page.screenshot({ path: join(out, name + suffix + '.png'), fullPage: true });
  }
}
async function pick(name) {
  await page.locator('#machine-switcher').click();
  await page.locator('#switch-menu:popover-open').waitFor();
  await page.locator('#switch-menu [role=menuitemradio]').filter({ hasText: name }).click();
}

try {
  const gb = 1e9, made = {};
  const list = names => {
    const state = new Map(names.map(([name, now]) => [name, now]));
    return { async list() { return names.map(([name, , color, icon, { health, ...more } = {}]) => ({ name, color, icon, createdAt: new Date(Date.now() - 9e8).toISOString(), ...more,
      services: ['web', 'db'].map(service => ({ service, state: state.get(name) === 'running' ? 'running' : 'exited', exitCode: 0, ...(health && service === 'db' ? { health } : {}) })) })); },
    async start(name) { state.set(name, 'running'); }, async stop(name) { state.set(name, 'stopped'); } };
  };
  const machine = (name, look, workloads, numbers) => f.machine(name, true, { coordinated: true, live: true, look, workloads, numbers }).then(m => made[name] = m);
  await machine('studio', { icon: 'monitor', color: '#4d9de0' }, list([['notes', 'running', '#f5d547', 'notebook-pen', { publicUrl: 'https://notes.example.com' }], ['jellyfin', 'running', undefined, undefined, { app: 'jellyfin' }], ['old-blog', 'stopped', '#ff6fae', 'rss'], ['proxy', 'running', undefined, undefined, { tags: ['hidden'] }]]),
    { cpus: 10, load: [1.4, 1.2, 1], memory: { totalBytes: 32 * gb, availableBytes: 17 * gb }, disk: { totalBytes: 500 * gb, freeBytes: 310 * gb } });
  await machine('nas', { icon: 'hard-drive', color: '#ff9f1c' }, list([['photos', 'running', '#3ddc97', 'image'], ['backups', 'running', '#4d9de0', 'archive', { health: 'unhealthy' }]]),
    { cpus: 4, load: [2.2, 2.1, 2], memory: { totalBytes: 16 * gb, availableBytes: 5 * gb }, disk: { totalBytes: 8000 * gb, freeBytes: 1100 * gb } });
  await machine('cloud', { icon: 'server', color: '#ff6fae' }, list([['website', 'running', '#ff4d3d', 'globe'], ['api', 'running', '#2ec4b6', 'cable']]),
    { cpus: 2, load: [.3, .3, .2], memory: { totalBytes: 4 * gb, availableBytes: 2.6 * gb }, disk: { totalBytes: 80 * gb, freeBytes: 52 * gb } });
  await launch('home');
  await title('How will you use Tubs?');
  assert.equal(await page.locator('[name=mode]:checked').getAttribute('value'), 'remote', 'Remote control is the default');
  await shot('welcome');
  await page.getByRole('button', { name: 'Continue' }).click();
  await title('Remote control');
  await shot('remote');
  await click('setup-later');
  // A direct sign-in to each machine.
  for (const m of Object.values(made)) {
    await click('add');
    await title('Add machine');
    await click('existing');
    await page.locator('#attach [name=origin]').fill(m.url);
    await page.getByRole('button', { name: 'Open dashboard' }).click();
    await until(async () => (await read()).machines.find(r => r.origin === m.url)?.direct, 'Sign in to ' + m.url);
    await opened(m, '/', 'Its own dashboard is what opened');
    await click('fleet');
    await title('Machines');
  }
  await shot('machines');

  // Everything together.
  await pick('Fleet');
  await page.locator('.overview[data-scope=fleet]').waitFor();
  assert.equal(await viewing(), 'Fleet');
  await page.waitForFunction(() => /\d/.test(document.querySelector('#score')?.textContent) && document.querySelectorAll('.quick-tub').length === 7);
  await until(async () => await page.locator('.busiest').innerText() === 'nas', 'The busiest machine is named');
  await page.locator('#tubbie').waitFor();
  await shot('overview-fleet');
  assert(await page.evaluate(() => !document.querySelector('iframe')) && !(await read()).dashboard?.failed);

  // The menu, then one machine.
  await page.locator('#machine-switcher').click();
  await page.locator('#switch-menu:popover-open').waitFor();
  assert.equal(await page.locator('#switch-menu [role=menuitemradio]').count(), 4);
  assert(await page.evaluate(() => document.activeElement.getAttribute('aria-checked') === 'true'));
  await delay(400);
  await page.screenshot({ path: join(out, 'menu.png') });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  // One machine is its own dashboard, in this window and with this rail.
  await opened(made.studio, '/', 'studio opens on its own overview');
  assert.equal(await viewing(), 'studio');
  assert.equal(await page.locator('.live').count(), 0, 'nothing of it is drawn twice');
  await page.locator('nav [data-nav=overview][aria-current]').waitFor();
  await windowShot(win, join(out, 'overview-machine.png'));
  await click('go-tubs');
  await opened(made.studio, '/#/tubs', 'Tubs is its own page');
  await page.locator('nav [data-nav=tubs][aria-current]').waitFor();
  await windowShot(win, join(out, 'tubs-machine.png'));
  // Another machine opens on the same page.
  await pick('cloud');
  await opened(made.cloud, '/#/tubs', 'cloud opens on Tubs too');
  assert.equal(await viewing(), 'cloud');

  // Opening a tub from the fleet moves the switcher to its machine and back.
  await pick('Fleet');
  await title('Tubs');
  await click('go-overview');
  await page.locator('.overview[data-scope=fleet]').waitFor();
  await page.locator('.quick-tub[title="photos on nas"]').click();
  await opened(made.nas, '/#/tub/photos', 'the tub opens on the machine it runs on');
  assert.equal(await viewing(), 'nas');
  await windowShot(win, join(out, 'app.png'));
  await click('go-back');
  await page.locator('.overview[data-scope=fleet]').waitFor();
  assert.equal(await viewing(), 'Fleet');
  await click('go-tubs');
  await title('Tubs');
  assert.equal(await page.locator('.group').count(), 3);
  // Each tub looks as it does on its own machine's dashboard.
  const tile = name => page.locator('.tile').filter({ has: page.locator('.tile-name', { hasText: name }) });
  await tile('backups').and(page.locator('[data-tone=warn]')).filter({ hasText: 'Needs attention' }).waitFor();
  assert.match(await page.locator('.tally').innerText(), /1 needs attention\s+5 running\s+1 stopped/);
  assert.equal(await tile('notes').locator('.tile-where').innerText(), 'notes.example.com');
  assert.equal(await tile('photos').locator('.tile-where').innerText(), 'Private');
  assert.match(await tile('jellyfin').locator('.mark.app-logo img').getAttribute('src'), /template-icons\/jellyfin\.png$/);
  assert.equal(await tile('notes').locator('.mark.solid.pale').evaluate(el => getComputedStyle(el).getPropertyValue('--c').trim()), '#f5d547');
  assert.equal(await tile('proxy').isVisible(), false, 'What its owner hid stays folded');
  await page.locator('.hidden-tubs summary').click();
  await tile('proxy').waitFor();
  await delay(2500);
  assert(await tile('proxy').isVisible(), 'and stays open while readings come in');
  await page.locator('.hidden-tubs summary').click();
  await shot('tubs-fleet');
  // Nothing moves under the pointer when a tub stops.
  const places = () => page.locator('.tile-name:visible').allInnerTexts(), before = await places();
  await tile('jellyfin').hover();
  await tile('jellyfin').locator('[data-key=live-stop]').click();
  await tile('jellyfin').and(page.locator('[data-tone=off]')).filter({ hasText: 'Stopped' }).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.asked), [], 'stopping a tub asks nothing, as on its own dashboard');
  assert.deepEqual(await places(), before);
  await page.mouse.move(700, 5);
  await delay(300);
  await page.screenshot({ path: join(out, 'tubs-stopped.png') });
  await tile('jellyfin').hover();
  await tile('jellyfin').locator('[data-key=live-start]').click();
  await tile('jellyfin').and(page.locator('[data-tone=ok]')).waitFor();
  // The rail is the dashboard's: round, with icons alone.
  for (const box of await page.locator('nav .nav-item:visible').evaluateAll(all => all.map(el => { const { width, height } = el.getBoundingClientRect(); return { width, height, text: el.innerText, name: el.title }; }))) {
    assert(Math.abs(box.width - box.height) < 1 && !box.text && box.name, JSON.stringify(box));
  }
  await click('go-overview');
  await click('live-history');
  await page.locator('#closer[open] .plot .line').nth(5).waitFor({ state: 'attached' });
  await page.locator('#chart-all-cpu').hover();
  await page.screenshot({ path: join(out, 'history.png') });
  await page.keyboard.press('Escape');

  // Settings everywhere. A machine that differs leaves the switch in between.
  await click('go-settings');
  await title('Settings');
  const disks = page.locator('[data-part=disks] > .setting-main [data-key=setting], [data-part=disks] .setting-main [data-key=setting]').first();
  await until(async () => await disks.getAttribute('aria-checked') === 'true', 'All machines agree');
  assert(await disks.evaluate(el => getComputedStyle(el).backgroundColor === getComputedStyle(document.querySelector('.tally [data-tone=ok] .glyph') ?? Object.assign(document.body.appendChild(document.createElement('i')), { style: 'color: var(--ok)' })).color), 'The dashboard’s switch, in its green');
  await page.locator('[data-key=setting-open][data-id=disks]').click();
  await page.locator('.setting-machines [data-key=setting]').nth(1).click();
  await until(async () => await disks.getAttribute('aria-checked') === 'mixed' && !await page.locator('[data-busy]').count(), 'One machine differs');
  assert.deepEqual(Object.values(made).map(m => m.shared.disks).filter(on => !on).length, 1);
  await shot('settings-mixed');
  await page.locator('[data-key=setting-open][data-id=disks]').click();
  await click('setting-difference');
  assert.equal(await page.locator('[data-key=setting-open][data-id=disks]').getAttribute('aria-expanded'), 'true');
  assert.equal(await disks.getAttribute('aria-checked'), 'mixed');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'disks');
  await page.screenshot({ path: join(out, 'settings-switch.png') });
  await disks.click();
  await until(() => Object.values(made).every(m => m.shared.disks), 'In between turns on everywhere');
  await until(async () => await disks.getAttribute('aria-checked') === 'true' && !await page.locator('[data-busy]').count(), 'Settled');
  made.nas.refuse = 'This machine is updating.';
  await disks.click();
  await page.locator('.setting-problem').waitFor();
  assert.match(await page.locator('.setting-problem').innerText(), /^nas: /);
  assert.equal(await disks.getAttribute('aria-checked'), 'mixed');
  assert(made.nas.shared.disks && !made.cloud.shared.disks);
  await page.screenshot({ path: join(out, 'settings-refused.png'), fullPage: true });
  made.nas.refuse = undefined;

  // For one machine they are its own, with the menu over a still picture.
  await pick('cloud');
  await opened(made.cloud, '/#/settings', 'The settings of one machine are its own');
  assert.equal(await viewing(), 'cloud');
  await windowShot(win, join(out, 'section.png'));
  await page.locator('#machine-switcher').click();
  await page.locator('#switch-menu:popover-open').waitFor();
  assert(await page.locator('#still').isVisible());
  await windowShot(win, join(out, 'section-menu.png'));
  await page.keyboard.press('Escape');
  await page.locator('#still').waitFor({ state: 'hidden' });
  await pick('studio');
  await opened(made.studio, '/#/settings', 'The menu changes the machine');
  assert.equal(await viewing(), 'studio');

  // Signed in and linked, the fleet picks its own leader. A person can name
  // another, and one that goes offline is replaced without being asked.
  await click('account');
  await click('signIn');
  await until(async () => (await read()).account, 'Signed in');
  for (const m of Object.values(made)) {
    const { id } = (await read()).machines.find(r => r.origin === m.url);
    const reply = await page.evaluate(id => window.desktop.fleetAccess({ id, scope: 'manage', role: 'node', agree: true }), id);
    assert(!reply.error, reply.error);
  }
  await pick('Fleet');
  await click('go-settings');
  const leaderIs = async () => {
    await page.evaluate(() => window.desktop.refresh());
    return (await read()).machines.find(m => m.leads)?.name;
  };
  await until(leaderIs, 'A leader is chosen');
  await page.locator('.setting-leader').filter({ hasText: /Automatic · \w+ leads now/ }).waitFor();
  await shot('leader-row');
  await page.locator('.setting-leader .setting-open').click();
  const choices = page.locator('.leader-choices [role=radio]');
  await choices.first().waitFor();
  assert.equal(await choices.count(), 4);
  assert.equal(await choices.first().getAttribute('aria-checked'), 'true', 'Automatic to begin with');
  await page.getByRole('radio', { name: /^cloud/ }).click();
  await until(async () => await leaderIs() === 'cloud' && await page.getByRole('radio', { name: /^cloud/ }).getAttribute('aria-checked') === 'true', 'The named machine leads');
  await page.locator('.leader-choices').scrollIntoViewIfNeeded();
  await shot('leader');
  made.cloud.deps.fleetLeader.connect.close();
  await until(async () => { const now = await leaderIs(); return now && now !== 'cloud'; }, 'Another machine takes over');
  await choices.filter({ hasText: 'Takes over when it’s back' }).waitFor();
  made.cloud.deps.fleetLeader.connect.start();
  await until(async () => await leaderIs() === 'cloud', 'The named one returns');
  await choices.first().click();
  await until(async () => !(await read()).machines.some(m => m.chosenLeader) && await choices.first().getAttribute('aria-checked') === 'true', 'Automatic again');
  assert(await leaderIs());

  // One machine drops out. The rest of the fleet carries on.
  await pick('Fleet');
  await click('go-overview');
  await page.locator('.overview[data-scope=fleet]').waitFor();
  made.nas.away = true;
  await until(async () => (await read()).machines.find(m => m.name === 'nas').direct === false, 'The address stops answering');
  await delay(6000);
  assert.equal(await page.locator('.busiest').innerText(), 'nas', 'a linked machine carries on through Connect');
  made.nas.remote.close();
  await until(async () => /Offline|Slow/.test(await page.locator('.member').filter({ hasText: 'nas' }).innerText()), 'A lost machine says so');
  await until(async () => await page.locator('.busiest').innerText() !== 'nas', 'The score follows who is left');
  await shot('overview-offline');
  made.nas.away = false;
  await click('scope', (await read()).machines.find(m => m.name === 'cloud').id);
  await opened(made.cloud, '/', 'A machine in Fleet opens its dashboard');
  await click('go-mesh');
  await opened(made.cloud, '/#/fleet', 'Its network');
  await launch('home');
  await opened(made.cloud, '/#/fleet', 'the next start returns to the same page');
  assert.equal(await viewing(), 'cloud');
  assert.deepEqual(errors, []);
  console.log('One dashboard for every machine, one switcher and shared settings passed.');
} catch (error) {
  console.log((await page?.locator('body').innerText().catch(() => ''))?.slice(0, 1500), errors, JSON.stringify((await read().catch(() => ({}))).machines?.map(m => [m.name, m.status, m.direct])));
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  await f.close();
}
