// Run the real, unmodified dashboard with tubd's headers and UI fixture.
// This also exercises the packaged entry (including restoration on restart).
import { _electron } from 'playwright-core';
import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { startMock } from '../../tubd/test/ui/mock.ts';
import { runtime } from '../tools/runtime.mjs';

const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');

export async function checkDashboard(dir, flags, binary) {
  let replaced = false;
  const remoteUI = [];
  const first = await startMock(0, {
    async extra(req, res, url) {
      if (url.pathname === '/v1/owner/shebang/callback') {
        res.writeHead(302, { location: '/#/tubs', 'set-cookie': 'returned=yes; HttpOnly; Path=/' }).end();
        return true;
      }
      if (url.pathname === '/v1/desktop-test') {
        let body = '';
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ body, csrf: req.headers['x-tubd-csrf'] }));
        return true;
      }
      if (url.pathname === '/v1/remote-dashboard' || (!url.pathname.startsWith('/v1/') && !url.pathname.startsWith('/embed/'))) {
        remoteUI.push(url.pathname);
        res.writeHead(404).end();
        return true;
      }
      if (!replaced || url.pathname !== '/v1/tubs' || req.headers['user-agent']?.includes('Chrome/')) return false;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ name: 'orchard', services: [{ service: 'app', state: 'running' }] }]));
      return true;
    },
  });
  const second = await startMock();
  const profile = join(dir, 'dashboard');
  // This fixture asserts that precisely one native dashboard is open.
  // Other setup tests advertise on loopback. Their separate floating view
  // is exercised with actual installers by test/fleet-workflows.mjs.
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, 'fleet.json'), JSON.stringify({
    machines: [], defaults: { version: 1 }, ignoreNearby: true, desktopMode: 'remote',
  }));
  let app, page, win;
  const launch = async () => {
    app = await _electron.launch({
      chromiumSandbox: true,
      executablePath: binary ? resolve(binary) : runtime(),
      args: [
        ...flags,
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--user-data-dir=' + profile,
        ...(binary ? [] : [resolve('.')]),
      ],
    });
    await app.firstWindow();
    await wait(() => app.windows().some((w) => w.url().startsWith('file:')));
    page = app.windows().find((w) => w.url().startsWith('file:'));
    page.setDefaultTimeout(7000);
    win = await app.browserWindow(page);
    await app.evaluate(({ shell, dialog }) => {
      globalThis.links = [];
      shell.openExternal = async (value) => globalThis.links.push(value);
      dialog.showMessageBox = async () => ({ response: 1 });
    });
  };
  const click = (key) =>
    page
      .locator('[data-key="' + key + '"]')
      .first()
      .click();
  const add = async (origin) => {
    await click('add');
    await click('existing');
    assert.equal(await page.inputValue('#attach input'), 'http://127.0.0.1:7070');
    await page.fill('#attach input', origin);
    await page.click('#attach button');
    await page.waitForSelector('body.direct #controls [data-instance]');
  };
  const child = () => win.evaluateHandle((w) => w.contentView.children[0].webContents);
  const run = async (code) => (await child()).evaluate((wc, source) => wc.executeJavaScript(source), code);
  const wait = async (condition) => {
    for (let i = 0; i < 100; i++) {
      if (await condition()) return;
      await pause(80);
    }
    throw Error('Timed out waiting for ' + condition.toString());
  };
  const ready = async (selector) => {
    // The machine selector stays mounted across native tabs. Wait for the
    // new document instead of querying a view that is being destroyed.
    await page.locator('body.direct:not(.busy, .turning)').waitFor();
    await wait(() => win.evaluate(w => {
      const v = w.contentView.children[0];
      return v?.getVisible() && v.webContents.getURL() && !v.webContents.isLoadingMainFrame();
    }));
    // A question asked as the page reloads is never answered. Ask again.
    await wait(() => Promise.race([run('!!document.querySelector(' + JSON.stringify(selector) + ')'), pause(1500)]));
    assert.equal(await run('typeof window.desktop'), 'undefined');
    assert.equal(await win.evaluate((w) => w.contentView.children.length), 1);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  };
  // A machine's own pages open from its details, where they were left.
  const own = async id => {
    await click('fleet');
    const card = page.locator('[data-machine="' + id + '"]');
    if (!await card.locator('[data-key=dashboard]').isVisible()) await card.locator('[data-key=details]').click();
    await card.locator('[data-key=dashboard]').click();
    await page.locator('body.direct:not(.busy, .turning)').waitFor();
  };
  const pick = async id => {
    await page.locator('#machine-switcher').click();
    await page.locator('#switch-menu [data-key=scope][data-id="' + id + '"]').click();
    await page.locator('#switch-menu').waitFor({ state: 'hidden' });
  };
  async function shoot(name) {
    for (const [width, height] of [
      [390, 844],
      ...(name === 'dashboard' ? [[920, 1250]] : []),
      [1120, 790],
    ]) {
      await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
      await page.waitForFunction((w) => innerWidth === w, width);
      await pause(550);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert(await run('document.documentElement.scrollWidth <= innerWidth'));
      const rect = await win.evaluate((w) => w.contentView.children[0].getBounds());
      assert.deepEqual(rect, width === 390
        ? { x: 0, y: 56, width, height: height - 138 }
        : { x: 80, y: 56, width: width - 80, height: height - 56 });
      assert.equal(await run("document.querySelector('.workspace > .nav')?.getBoundingClientRect().height"), 0);
      assert.equal(await page.locator('nav.nav:visible').count(), 1);
      if (name === 'network')
        assert(await run('document.querySelector("iframe.mesh-editor").offsetHeight') > rect.height / 2,
          'The network map should take most of the window');
      if (name === 'account-menu')
        assert(await run('document.querySelector("#account-actions").getBoundingClientRect().right >= innerWidth - 12'));
      assert(await page.evaluate(bounds => [...document.querySelectorAll('nav.nav button, #controls button')].every(button => {
        const r = button.getBoundingClientRect();
        return !r.width || (r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
          (r.bottom <= bounds.y || r.right <= bounds.x || r.top >= bounds.y + bounds.height));
      }), rect), 'Trusted controls must be reachable outside the machine on ' + name);
      // Window bounds are in points. Both PNGs use backing pixels, including
      // when the window opens on a 2x Retina display.
      const scale = await page.evaluate(() => window.devicePixelRatio);
      const pixels = value => Math.round(value * scale);
      const chrome = PNG.sync.read(await page.screenshot());
      const body = PNG.sync.read(
        Buffer.from(
          await (await child()).evaluate(async (wc, scaleFactor) =>
            (await wc.capturePage()).toPNG({ scaleFactor }).toString('base64'), scale),
          'base64',
        ),
      );
      assert.equal(chrome.width, pixels(width));
      assert.equal(body.width, pixels(rect.width));
      assert.equal(body.height, pixels(rect.height));
      PNG.bitblt(body, chrome, 0, 0, body.width, body.height, pixels(rect.x), pixels(rect.y));
      await writeFile('.shots/' + name + (width === 390 ? '-phone' : width === 920 ? '-tall' : '') + '.png', PNG.sync.write(chrome));
    }
    console.log('Checked', name);
  }
  try {
    await launch();
    await add(first.url);
    await ready('.stress-word');
    const id = await page.getAttribute('#controls [data-instance]', 'data-instance');
    const one = await child();
    assert.deepEqual(await run(`fetch('/v1/desktop-test', {
      method: 'POST', headers: { 'x-tubd-csrf': '1' }, body: 'from desktop'
    }).then(r => r.json())`), { csrf: '1', body: 'from desktop' });
    await run("location.assign('/v1/owner/shebang/callback')");
    await ready('.folder-tile');
    assert(await one.evaluate(async wc => (await wc.session.cookies.get({ name: 'returned' })).length === 1));
    await run("location.assign('/v1/remote-dashboard')");
    await ready('#approval');
    await run("document.querySelector('a.back').click()");
    await ready('.connect-body');
    await run("location.hash = '#/'");
    await ready('.stress-word');
    await shoot('dashboard');
    const file = join(dir, 'export.log');
    await one.evaluate((wc, file) => {
      wc.session.once('will-download', (_event, item) => item.setSavePath(file));
    }, file);
    await run(`const a=document.createElement('a');
      a.download='export.log'; a.href=URL.createObjectURL(new Blob(['Tubs log'])); a.click();`);
    await wait(async () => (await readFile(file, 'utf8').catch(() => '')) === 'Tubs log');
    console.log('Checked dashboard export');
    const dashboardPage = app.windows().find((w) => w.url().startsWith(first.url + '/'));
    dashboardPage.setDefaultTimeout(7000);
    // A busy or hidden window can drop a page's cross-fade. The page still changes.
    const dropped = [], drop = e => dropped.push(e.message);
    dashboardPage.on('pageerror', drop);
    await run(`document.startViewTransition = go => { go(); return { ready: Promise.reject(new DOMException('Too slow', 'TimeoutError')) }; };
      location.hash = '#/cdn'`);
    await wait(() => run("!document.querySelector('.stress-word')"));
    await run("delete document.startViewTransition; location.hash = '#/'");
    await ready('.stress-word');
    dashboardPage.off('pageerror', drop);
    assert.deepEqual(dropped, []);
    const search = dashboardPage.getByRole('combobox', { name: 'Go to' });
    await click('machine-search');
    await search.fill('desktop');
    const fleetResult = dashboardPage.locator('dialog.goto [data-desktop-tool=fleet]');
    await fleetResult.waitFor();
    assert.equal(await dashboardPage.locator('[data-desktop-tool]').count(), 5);
    await shoot('workspace-search');
    // A server-generated synthetic click cannot switch the trusted UI.
    await fleetResult.evaluate(el => el.click());
    await search.waitFor({ state: 'hidden' });
    await ready('.stress-word');
    await click('machine-search');
    await search.fill('defaults');
    await search.press('Enter');
    await page.check('#defaults [name=view][value=table]');
    const find = async text => {
      await page.keyboard.press('ControlOrMeta+k');
      await page.locator('#palette[open]').waitFor();
      await page.keyboard.type(text);
    };
    await find('notes');
    await page.keyboard.press('Escape');
    assert(await page.isChecked('#defaults [name=view][value=table]'));
    await find('machines');
    await page.keyboard.press('Enter');
    await page.locator('.machines').waitFor();
    await own(id);
    await ready('.stress-word');
    await click('defaults');
    assert(await page.isChecked('#defaults [name=view][value=table]'));
    assert.equal((await page.evaluate(() => window.desktop.read())).state.preferences.view, undefined);
    await click('discard-defaults');
    assert(await page.isChecked('#defaults [name=view][value=cards]'));
    await own(id);
    await ready('.stress-word');
    await click('machine-search');
    await search.fill('fleet');
    await click('go-settings');
    await ready('details.fold');
    await search.waitFor({ state: 'detached' });
    await click('machine-activity');
    await ready('dialog[open]');
    await shoot('activity-log');
    await run("document.querySelector('dialog[open]').close()");
    await click('machine-owner');
    await ready('#account-actions:popover-open');
    await shoot('account-menu');
    await dashboardPage.keyboard.press('Escape');
    await wait(() => run("!document.querySelector('#account-actions:popover-open')"));
    await run("location.hash = '#/'");
    await ready('.stress-word');
    console.log('Shared search, native keyboard shortcut, activity and trusted tool selection passed');
    await run(`document.cookie='mock=shebang-owner; path=/'; location.reload()`);
    await ready('[data-nav=account] .account-photo');
    await page.locator('[data-key=machine-owner] canvas').waitFor();
    const photo = await page.locator('[data-key=machine-owner] canvas').evaluate(c => c.toDataURL());
    assert.equal(await page.evaluate(() => document.querySelector('#controls').innerHTML.includes('mock-avatar')), false);
    await run("document.cookie='mock=normal; path=/'; location.reload()");
    await ready('.stress-word');
    // Without a photo the bar draws Tubs' default picture, never the last owner's.
    await page.waitForFunction(photo => {
      const mark = document.querySelector('[data-key=machine-owner] canvas');
      return mark && mark.toDataURL() !== photo;
    }, photo);
    console.log('The owner’s photo stays local to its session');
    await run("location.hash = '#/tubs'");
    await ready('.folder-tile');
    await shoot('apps');
    // Exercise tubd's actual file input. Never submit the form.
    await run("document.querySelector('.page-head [data-tip=Deploy]').click()");
    await ready('dialog .drop-input');
    await dashboardPage.locator('dialog .drop-input').setInputFiles({
      name: 'fixture.yaml',
      mimeType: 'application/yaml',
      buffer: Buffer.from('services: {}'),
    });
    await ready('.drop.picked');
    await shoot('upload');
    await run("document.querySelector('dialog[open]').close()");
    await run("location.hash = '#/settings'");
    await ready('details.fold');
    await shoot('settings');
    // A machine's tunnels, drawn and switched from here.
    await run("location.hash = '#/settings/network'");
    await ready('.tn-row');
    await shoot('tunnels');
    await run(`document.querySelector('.tn-box[data-domain="ocrelo.com"] [role=switch]').click()`);
    await ready('dialog.confirm-dialog[open] .btn-primary');
    await run("document.querySelector('dialog.confirm-dialog .btn-primary').click()");
    await ready('.tn-box[data-domain="ocrelo.com"][data-state=off]');
    await run(`document.querySelector('.tn-box[data-domain="ocrelo.com"] [role=switch]').click()`);
    await ready('.tn-box[data-domain="ocrelo.com"][data-state=on]');
    // And where an address goes is changed by pulling its line into another tub.
    await run(`(() => {
      const at = x => { const r = x.getBoundingClientRect(); return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; };
      const plug = document.querySelector('[aria-label="Change app, flashdeck.ocrelo.com"]');
      const to = at([...document.querySelectorAll('.tn-tub')].find(x => x.textContent === 'jellyfin'));
      const send = (el, type, where) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, ...where }));
      send(plug, 'pointerdown', at(plug));
      send(document.body, 'pointermove', { clientX: to.clientX + 80, clientY: to.clientY });
      send(document.body, 'pointermove', to);
      send(document.body, 'pointerup', to);
    })()`);
    await ready('dialog.confirm-dialog[open] .btn-primary');
    await shoot('address-move');
    await run("document.querySelector('dialog.confirm-dialog .btn-primary').click()");
    await wait(() => run(`!document.querySelector('dialog[open], .tn-pull') && [...document.querySelectorAll('.tn-tub')].every(x => x.textContent !== 'flashdeck')`));
    await run("location.hash = '#/tub/notes/console'");
    await ready('.boot-log .boot-line');
    await shoot('console');
    await run("location.hash = '#/tub/notes/glance'");
    await ready('.svc-acts [aria-label^="Terminal in"]:not(:disabled)');
    await run(`document.querySelector('.svc-acts [aria-label^="Terminal in"]').click()`);
    await ready('.term-status .state[data-tone=ok]');
    await shoot('terminal');
    await run("document.querySelector('dialog[open]').close()");
    await run("document.cookie='mock=mesh-own; path=/'; location.reload()");
    await page.locator('nav [data-nav=mesh]').click();
    await ready('.fm-card');
    await run("location.hash = '#/fleet/network'");
    await ready('iframe.mesh-editor');
    await wait(() => run("!!document.querySelector('iframe.mesh-editor').contentDocument?.querySelector('.router')"));
    await shoot('network');
    assert.deepEqual(remoteUI, [], 'Only data should reach the machine');
    await run("localStorage.setItem('marker', 'first'); document.cookie='marker=first; path=/'");
    await click('fleet');
    await add(second.url);
    await ready('.stress-word');
    assert(await one.evaluate((wc) => wc.isDestroyed()));
    assert.equal(await run("localStorage.getItem('marker')"), null);
    assert.equal(await run("document.cookie.includes('marker=first')"), false);
    await page.waitForSelector('#controls #machine-switcher');
    const other = await page.getAttribute('#controls [data-instance]', 'data-instance');
    await run("document.querySelector('.helm').click()");
    await pause(300);
    assert.equal(await page.locator('#switch-menu').isVisible(), false, 'a page cannot open the switcher');
    // The menu lies over the page, which is only a picture until it closes.
    await page.locator('#machine-switcher').press('Enter');
    await page.locator('#switch-menu').waitFor();
    await wait(async () => !await win.evaluate(w => w.contentView.children[0].getVisible()));
    assert.deepEqual(await page.locator('#switch-menu [data-key=scope]').evaluateAll(rows =>
      rows.map(r => [r.dataset.id, r.getAttribute('aria-checked') ?? r.getAttribute('aria-current')])).then(rows =>
      rows.map(([id, on]) => [id, on === 'true'])), [['fleet', false], [id, false], [other, true]]);
    await page.keyboard.press('Escape');
    await wait(() => win.evaluate(w => w.contentView.children[0].getVisible()));
    await run("document.cookie='mock=signin; path=/'; location.reload()");
    await ready('.sherlock-embed iframe');
    await shoot('sign-in');
    await pick(id);
    // The menu closes at once. The bar follows when Desktop has switched.
    await page.locator('#controls [data-instance="' + id + '"]').waitFor();
    await wait(() =>
      win.evaluate((w, origin) => w.contentView.children[0]?.webContents.getURL().startsWith(origin + '/'), first.url),
    );
    await ready('.stress-word');
    assert.equal(await run("localStorage.getItem('marker')"), 'first');
    assert.equal(await run("document.cookie.includes('marker=first')"), true);
    await run(
      "window.open('file:///invalid'); window.open('custom:invalid'); window.open('https://example.invalid/docs', '_blank', 'noopener'); void 0",
    );
    await wait(() => app.evaluate(() => globalThis.links.length === 1));
    await run(
      "const tab=window.open('about:blank'); tab.opener=null; tab.location.href='https://example.invalid/provider'; void 0",
    );
    await wait(() => app.evaluate(() => globalThis.links.length === 2));
    assert.deepEqual(await app.evaluate(() => globalThis.links), [
      'https://example.invalid/docs',
      'https://example.invalid/provider',
    ]);
    console.log('Checked browser handoffs');
    // Moving within a workspace should keep unsaved edits without a prompt.
    // Switching the actual machine still honors the beforeunload decision.
    await app.evaluate(({ dialog }) => {
      globalThis.discards = 0;
      dialog.showMessageBoxSync = () => { globalThis.discards++; return 0; };
    });
    await (
      await child()
    ).evaluate((wc) =>
      wc.executeJavaScript("window.addEventListener('beforeunload', e => e.preventDefault(), {once:true})", true),
    );
    await run("document.querySelector('#main').dataset.draft='unfinished'");
    await click('terminal');
    await page.waitForSelector('.terminal-picker');
    await click('fleet');
    assert.equal(await app.evaluate(() => globalThis.discards), 0);
    // Another machine would end this page, so that asks first. Staying
    // leaves everything as it was, here and in the switcher.
    await pick(other);
    await wait(() => app.evaluate(() => globalThis.discards === 1));
    await page.waitForSelector('body:not(.busy) .machines');
    assert.notEqual(await page.getAttribute('#controls [data-instance]', 'data-instance'), other);
    await own(id);
    assert.equal(await page.getAttribute('#controls [data-instance]', 'data-instance'), id);
    await ready('.stress-word');
    assert.equal(await run("document.querySelector('#main').dataset.draft"), 'unfinished');
    console.log('Desktop tools preserved the document and a cancelled switch kept the machine');
    await click('terminal');
    const picker = page.locator('#terminal-instance');
    const alternate = other;
    await picker.selectOption(alternate);
    await click('ssh');
    await page.fill('#sshStart [name=user]', 'studio-owner');
    await click('find');
    await page.locator('#palette[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#sshStart').waitFor();
    assert.equal(await picker.inputValue(), alternate);
    assert.equal(await page.inputValue('#sshStart [name=user]'), 'studio-owner');
    console.log('Dismissing search kept a different terminal target and the unsubmitted username');
    console.log('Checking restart');
    await app.close();
    await launch();
    // It returns to the machine it was closed on, also to sign in again.
    await ready('.stress-word');
    assert.equal(await page.getAttribute('#controls [data-instance]', 'data-instance'), id);
    // Only the mock dashboard supplies the session. No portal credentials.
    await (
      await child()
    ).evaluate(
      (wc, url) => wc.session.cookies.set({ url, name: 'tubd_session', value: 'fixture', httpOnly: true, path: '/' }),
      first.url,
    );
    await click('terminal');
    await page.waitForSelector('.service-list .row');
    await page.fill('#filter-services', 'no such service');
    await page.getByText('No matching tubs or services.').waitFor();
    await page.fill('#filter-services', 'notes');
    for (const [width, height] of [
      [390, 844],
      [1120, 790],
    ]) {
      await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
      await page.waitForFunction((w) => innerWidth === w, width);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: '.shots/services' + (width === 390 ? '-phone' : '') + '.png', fullPage: true });
    }
    await page
      .getByRole('button', { name: 'Open terminal · notes / db', exact: true })
      .click();
    await page.waitForSelector('#controls [data-instance]');
    await ready('.term-status .state[data-tone=ok]');
    await wait(() => run("document.querySelector('.xterm-rows').textContent.includes('root@db')"));
    await shoot('selected-service');
    await click('fleet');
    // Warm A's cache, then change its workloads while it is open. A native
    // switch to B must invalidate A even though Fleet was never visited.
    const primary = page.locator('[data-machine="' + id + '"]');
    await primary.locator('.app-chip', { hasText: 'notes' }).waitFor();
    await own(id);
    await ready('.term-status .state[data-tone=ok]');
    assert(await run("document.querySelector('.xterm-rows').textContent.includes('root@db')"));
    await run("document.querySelector('dialog[open]').close()");
    await click('fleet');
    // The same tub continues where it was. Another one opens from its start.
    await primary.locator('.app-chip', { hasText: 'notes' }).click();
    await ready('.secnav');
    assert.equal(await run('location.hash'), '#/tub/notes/console');
    await page.locator('[data-nav=tubs][aria-current]').waitFor();
    await click('fleet');
    await primary.locator('.app-chip', { hasText: 'jellyfin' }).click();
    await wait(() => run("location.hash === '#/tub/jellyfin'"));
    console.log('Fleet opened tubs on their own machine and preserved the terminal when changing tools');
    replaced = true;
    await own(other);
    await wait(() => win.evaluate((w, origin) =>
      w.contentView.children[0]?.webContents.getURL().startsWith(origin + '/'), second.url));
    await click('fleet');
    await primary.locator('.app-chip', { hasText: 'orchard' }).waitFor({ state: 'attached' });
    console.log('Native dashboard switch invalidated the previous machine’s list');
    await own(id);
    await ready('.stress-word');
    await click('fleet');
    if (!await primary.locator('[data-key=remove]').isVisible()) await primary.locator('[data-key=details]').click();
    await primary.locator('[data-key=remove]').click();
    await wait(async () => (await page.locator('.machine').count()) === 1);
    assert.equal(JSON.parse(await readFile(join(profile, 'fleet.json'))).selectedId, undefined);
    assert.equal(
      await app.evaluate(
        async ({ session }, id) => (await session.fromPartition('persist:machine-' + id).cookies.get({})).length,
        id,
      ),
      0,
    );
    await first.close();
    await add(first.url);
    await page.getByRole('heading', { name: 'Can’t open dashboard' }).waitFor();
    await page.screenshot({ path: '.shots/unreachable.png' });
    await win.evaluate((w) => w.setContentSize(390, 844));
    await page.waitForFunction(() => innerWidth === 390);
    await page.screenshot({ path: '.shots/unreachable-phone.png' });
    await click('fleet');
    await page.waitForSelector('.machine');
    console.log('Dashboard switching, links, isolation, restart, removal and offline state passed');
  } catch (error) {
    if (page && !page.isClosed())
      console.log(
        'Dashboard state',
        await page.locator('body').innerText(),
        await run('document.body.innerText.slice(0,180)').catch(() => 'No dashboard'),
      );
    throw error;
  } finally {
    await app?.close();
    await Promise.all([first.close(), second.close()]);
  }
}
