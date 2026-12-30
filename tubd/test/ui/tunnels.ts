// The drawing on Settings › Network, the switch of each tunnel, and moving an address to another tub.
//   node test/ui/tunnels.ts [folder for pictures]     ONLY=<words> runs the checks with those in their name
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Page, type Route } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];

async function open(mode = '', viewport = { width: 1280, height: 900 }, first?: (page: Page) => Promise<unknown>) {
  // One of its own, so what a check switches is not seen by the ones beside it.
  const mock = await startMock();
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport });
  if (mode) await context.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await first?.(page);
  /** What the page asked tubd to switch. */
  const sent: unknown[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/v1/tunnel/pause')) sent.push(r.postDataJSON());
    const move = /\/v1\/tubs\/(.+)\/move$/.exec(r.url());
    if (move) sent.push([move[1], r.postDataJSON()]);
  });
  // Containers that start or stop on this machine meanwhile cut off what Chrome is loading. That says nothing about the page.
  let cut = false;
  page.on('requestfailed', (r) => { cut ||= r.failure()?.errorText === 'net::ERR_NETWORK_CHANGED'; });
  await page.goto(mock.url + '/#/settings/network');
  await page.locator('.tn-box').first().waitFor().catch(async (err) => {
    if (!cut) throw err;
    await page.reload();
    await page.locator('.tn-box').first().waitFor();
  });
  // Everything stands where it stays once the font is in and the tubs have found their places.
  await page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => setTimeout(r, 200)); });
  return { page, sent };
}
const shot = async (page: Page, name: string) => { if (out) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(out, name + '.png'), fullPage: true }); } };
const toggle = (page: Page, name: string) => page.getByRole('switch', { name, exact: true });
const box = (page: Page, domain: string) => page.locator(`.tn-box[data-domain="${domain}"]`);
const state = (page: Page, domain: string) => box(page, domain).getAttribute('data-state');
const lines = (page: Page) => page.locator('.tn-map > .net-lines').evaluate((svg) => ({ live: svg.querySelectorAll('.net-line.live').length, off: svg.querySelectorAll('.net-line.off').length }));
const popup = (page: Page) => page.locator('dialog[open]');
const plug = (page: Page, host: string) => page.getByRole('button', { name: `Change app, ${host}`, exact: true });
/** The app that each address leads to, by where its line ends. */
const leads = (page: Page, host: string) => page.locator('.tn-map').evaluate((map, h) => {
  const line = map.querySelector<SVGElement>(`.net-line[data-host="${h}"]`), end = line?.querySelector('rect')?.getBoundingClientRect();
  if (!end) return undefined;
  return [...map.querySelectorAll('.tn-tub')].find((x) => { const r = x.getBoundingClientRect(); return end.top > r.top && end.bottom < r.bottom; })?.textContent;
}, host);
const centre = async (page: Page, what: ReturnType<Page['locator']>) => {
  // None while the page puts a new one in its place.
  let r = await what.boundingBox();
  for (let i = 0; !r && i < 20; i++) { await page.waitForTimeout(50); r = await what.boundingBox(); }
  assert(r, 'it is on the page');
  return [r.x + r.width / 2, r.y + r.height / 2] as const;
};
/** Pulls an address's line out and holds it over something. */
async function pull(page: Page, host: string, to: readonly [number, number]) {
  await page.mouse.move(...await centre(page, plug(page, host)));
  await page.mouse.down();
  await page.mouse.move(to[0] + 60, to[1] + 10, { steps: 4 });
  await page.mouse.move(...to, { steps: 3 });
}
const tubNode = (page: Page, name: string) => page.locator('.tn-tub', { hasText: name });
const pick = (page: Page, name: string) => popup(page).getByRole('radio', { name });

const names: [string, () => Promise<void>][] = [
  ['every domain, its addresses and the tubs they open are in one drawing', async () => {
    const { page } = await open();
    assert.deepEqual(await page.locator('.tn-box').evaluateAll((all) => all.map((b) => (b as HTMLElement).dataset.domain)), ['ocrelo.com', 'shebang.pro', 'tubs.dev', 'home.lan.example', 'braven.dev']);
    assert.deepEqual(await page.locator('.tn-tub').allInnerTexts(), ['flashdeck', 'chiambucket-archive', 'jellyfin']);
    // Five to the domains, then one for each address that shows and one for each tub behind "4 more".
    assert.deepEqual(await lines(page), { live: 5 + 6, off: 1 });
    // Behind a proxy of the owner's own there is no tunnel to switch.
    assert.equal(await box(page, 'braven.dev').getByRole('switch').count(), 0);
    await shot(page, 'wide');
    // No box covers another, and each tub is inside the drawing.
    const at = await page.locator('.tn-tub').evaluateAll((all) => all.map((x) => x.getBoundingClientRect()).map((r) => [r.top, r.bottom]));
    at.forEach(([top], i) => assert(i === 0 || top! >= at[i - 1]![1]!, 'tubs overlap'));
  }],
  ['the rest of a long list folds, and what had the focus keeps it', async () => {
    const { page } = await open();
    await page.getByRole('button', { name: '4 more, ocrelo.com' }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await box(page, 'ocrelo.com').locator('.tn-row').count(), 9);
    assert.deepEqual(await lines(page), { live: 5 + 8, off: 1 });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Show less, ocrelo.com');
    await page.keyboard.press('Enter');
    assert.equal(await box(page, 'ocrelo.com').locator('.tn-row').count(), 5);
  }],
  ['off says first what stops, and nothing changes until it is pressed', async () => {
    const { page, sent } = await open();
    await toggle(page, 'ocrelo.com').click();
    assert.match(await popup(page).innerText(), /Turn off\s+ocrelo\.com\s+8 addresses will be unavailable from the internet until you turn it back on\. Your tubs will still work at home\. You won’t be able to open Tubs at tub\.ocrelo\.com\./);
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    assert.equal(await toggle(page, 'ocrelo.com').isChecked(), true);
    assert.deepEqual(sent, []);
    await toggle(page, 'ocrelo.com').click();
    await popup(page).getByRole('button', { name: 'Turn off' }).click();
    await page.locator('.tn-box[data-domain="ocrelo.com"][data-state=off]').waitFor();
    assert.deepEqual(sent, [{ domain: 'ocrelo.com', paused: true }]);
    assert.equal(await toggle(page, 'ocrelo.com').isChecked(), false);
    assert.deepEqual(await lines(page), { live: 4, off: 1 + 5 + 2 });
    assert.match(await page.locator('.dash-home').innerText(), /This dashboard · ocrelo\.com is off/);
    assert.equal(await page.locator('.dash-home a').count(), 0);
    await page.locator('.tn-row').first().hover();
    await page.getByText('ocrelo.com is off.', { exact: true }).waitFor();
    await shot(page, 'off');
  }],
  ['on needs no question, says that it is connecting and then stands solid', async () => {
    const { page, sent } = await open('tunnel-off');
    assert.equal(await state(page, 'shebang.pro'), 'off');
    // Off on purpose is nothing to look at.
    assert.equal(await page.locator('.set-link[data-page=network]').getAttribute('data-tone'), 'off');
    await toggle(page, 'shebang.pro').focus();
    await page.keyboard.press('Space');
    await page.locator('.tn-box[data-domain="shebang.pro"][data-state=waiting]').getByText('Connecting').waitFor();
    await page.locator('.tn-box[data-domain="shebang.pro"][data-state=on]').waitFor();
    assert.deepEqual(sent, [{ domain: 'shebang.pro', paused: false }]);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'shebang.pro');
  }],
  ['a domain with nothing on it turns off without a question', async () => {
    const { page, sent } = await open();
    await toggle(page, 'shebang.pro').click();
    await page.locator('.tn-box[data-domain="shebang.pro"][data-state=off]').waitFor();
    assert.equal(await popup(page).count(), 0);
    assert.equal(sent.length, 1);
  }],
  ['asks first while it does not know yet whether public ports go through it', async () => {
    for (const known of ['late', 'never']) {
      const { page, sent } = await open('', undefined, (p) => p.route('**/v1/relay/ports', async (r) => {
        await new Promise((done) => setTimeout(done, 1200));
        return known === 'late' ? r.fulfill({ json: [{ name: 'game' }] }) : r.fulfill({ status: 502, json: { error: 'no answer' } });
      }));
      await toggle(page, 'tub.tubs.dev').click();
      await popup(page).getByText('Your public ports will stop working').waitFor();
      assert.deepEqual(sent, []);
    }
  }],
  ['asks first about public ports that were added after the page was opened', async () => {
    let ports: { name: string }[] = [];
    const { page, sent } = await open('', undefined, (p) => p.route('**/v1/relay/ports', (r) => r.fulfill({ json: ports })));
    await page.waitForTimeout(300);
    ports = [{ name: 'game' }];
    await toggle(page, 'tub.tubs.dev').click();
    await popup(page).getByText('Your public ports will stop working').waitFor();
    assert.deepEqual(sent, []);
  }],
  ['what a popup did shows, also when it was closed before that was done', async () => {
    const { page } = await open();
    const slow = async (r: Route) => { await new Promise((done) => setTimeout(done, 900)); await r.continue(); };
    await page.route('**/move', slow);
    await page.route('**/v1/tunnel/pause', slow);
    await plug(page, 'flashdeck.ocrelo.com').click();
    await popup(page).locator('.app-pick', { hasText: 'jellyfin' }).click();
    await popup(page).getByRole('button', { name: 'Change app' }).click();
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    assert.equal(await leads(page, 'flashdeck.ocrelo.com'), 'flashdeck', 'not yet');
    await page.waitForResponse('**/move');
    await page.waitForTimeout(400);
    assert.equal(await leads(page, 'flashdeck.ocrelo.com'), 'jellyfin');
    await toggle(page, 'ocrelo.com').click();
    await popup(page).getByRole('button', { name: 'Turn off' }).click();
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    await page.locator('.tn-box[data-domain="ocrelo.com"][data-state=off]').waitFor();
    // A line that was pulled stays where it was put until then.
    const other = (await open()).page;
    await other.route('**/move', slow);
    await pull(other, 'flashdeck.ocrelo.com', await centre(other, tubNode(other, 'jellyfin')));
    await other.mouse.up();
    await popup(other).getByRole('button', { name: 'Change app' }).click();
    await other.keyboard.press('Escape');
    await popup(other).waitFor({ state: 'detached' });
    assert.equal(await other.locator('.tn-pull').count(), 1);
    await other.locator('.tn-pull').waitFor({ state: 'detached' });
    assert.equal(await leads(other, 'flashdeck.ocrelo.com'), 'jellyfin');
  }],
  ['what failed after its popup was closed is still said, once', async () => {
    const { page } = await open();
    await page.route('**/v1/tunnel/pause', async (r) => { await new Promise((done) => setTimeout(done, 900)); await r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Docker did not answer"}' }); });
    await toggle(page, 'ocrelo.com').click();
    await popup(page).getByRole('button', { name: 'Turn off' }).click();
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    await page.locator('.toast').getByText('Docker did not answer').waitFor();
    assert.equal(await page.locator('.toast').getByText('Docker did not answer').count(), 1);
    assert.equal(await toggle(page, 'ocrelo.com').isChecked(), true);
    // It can have gone through all the same: the page shows how things are, whether the popup was closed before or after.
    for (const early of [true, false]) {
      const other = (await open()).page;
      await other.route('**/v1/tunnel/pause', async (r) => { await r.fetch(); await new Promise((done) => setTimeout(done, 900)); await r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"The answer was lost"}' }); });
      await toggle(other, 'ocrelo.com').click();
      await popup(other).getByRole('button', { name: 'Turn off' }).click();
      if (!early) await popup(other).getByText('The answer was lost').waitFor();
      await other.keyboard.press('Escape');
      await other.locator('.tn-box[data-domain="ocrelo.com"][data-state=off]').waitFor();
      assert.equal(await other.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'ocrelo.com', 'the switch keeps the focus');
    }
  }],
  ['a row that has the focus keeps it when the page draws itself again', async () => {
    const { page } = await open('tunnel-off');
    await toggle(page, 'shebang.pro').click();
    await page.locator('.tn-box[data-domain="shebang.pro"]:not([data-state=off])').waitFor();
    await box(page, 'ocrelo.com').locator('summary').focus();
    await page.waitForResponse('**/v1/tunnel');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => { const x = document.activeElement; return [x?.tagName, x?.closest<HTMLElement>('.tn-box')?.dataset.domain].join(); }), 'SUMMARY,ocrelo.com');
  }],
  ['when tubd can’t, the popup says why and the tunnel stays on', async () => {
    const { page } = await open();
    await page.route('**/v1/tunnel/pause', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Docker did not answer"}' }));
    await toggle(page, 'ocrelo.com').click();
    await popup(page).getByRole('button', { name: 'Turn off' }).click();
    await popup(page).getByText('Docker did not answer').waitFor();
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    assert.equal(await page.locator('.toast').getByText('Docker did not answer').count(), 0, 'the popup said so already');
    assert.equal(await toggle(page, 'ocrelo.com').isChecked(), true);
    // Without a popup it is a message, and the switch goes back.
    await toggle(page, 'shebang.pro').click();
    await page.locator('.toast, .slip').getByText('Docker did not answer').waitFor();
    assert.equal(await toggle(page, 'shebang.pro').isChecked(), true);
    assert.equal(await toggle(page, 'shebang.pro').isEnabled(), true);
  }],
  ['someone who came through the tunnel is told where to go on, also when the answer is lost with it', async () => {
    const { page } = await open('tunnel-here');
    await page.route('**/v1/tunnel/pause', (r) => r.abort());
    await toggle(page, 'ocrelo.com').click();
    assert.match(await popup(page).innerText(), /You’re using this domain now\. You can reopen Tubs at dash\.tubs\.dev\./);
    await popup(page).getByRole('button', { name: 'Turn off and continue' }).click();
    const go = page.getByRole('link', { name: 'Go to dash.tubs.dev' });
    await go.waitFor();
    assert.equal(await go.getAttribute('href'), 'https://dash.tubs.dev/#/m/i_' + 'a'.repeat(20) + '/');
    await page.getByRole('heading', { name: 'ocrelo.com is off' }).waitFor();
    // Any other tunnel is switched as always.
    const other = await open('tunnel-here');
    await toggle(other.page, 'shebang.pro').click();
    await other.page.locator('.tn-box[data-domain="shebang.pro"][data-state=off]').waitFor();
  }],
  ['with no other way in it stays on, and leads to the setting that gives one', async () => {
    const { page, sent } = await open('tunnel-stuck');
    await toggle(page, 'ocrelo.com').click();
    await popup(page).getByText('have no other way back in').waitFor();
    await popup(page).getByRole('link', { name: 'Allow remote control' }).click();
    await page.waitForURL('**/#/fleet/connect');
    assert.equal(await popup(page).count(), 0);
    assert.deepEqual(sent, []);
  }],
  ['a line pulled into another tub asks first, then leads there', async () => {
    const { page, sent } = await open();
    assert.equal(await leads(page, 'flashdeck.ocrelo.com'), 'flashdeck');
    const height = (await page.locator('.tn-map').boundingBox())!.height;
    await pull(page, 'flashdeck.ocrelo.com', await centre(page, tubNode(page, 'jellyfin')));
    assert.equal(await page.locator('.tn-tub.over').innerText(), 'jellyfin');
    assert.equal(await tubNode(page, 'flashdeck').evaluate((x) => x.classList.contains('can')), false, 'it is there already');
    assert.equal(await page.locator('.tn-pull').count(), 1);
    assert.equal(await leads(page, 'flashdeck.ocrelo.com'), undefined, 'the line left its place');
    assert.equal((await page.locator('.tn-map').boundingBox())!.height, height, 'nothing moves for it');
    await shot(page, 'pull');
    await page.mouse.up();
    assert.match(await popup(page).innerText(), /Change what opens at\s+flashdeck\.ocrelo\.com\s+This address will open jellyfin instead of flashdeck\. flashdeck will no longer have a web address\.\s+Change app/);
    assert.equal(await popup(page).getByRole('radio').count(), 0, 'which one is clear');
    assert.deepEqual(sent, []);
    await shot(page, 'pull-ask');
    await popup(page).getByRole('button', { name: 'Change app' }).click();
    await popup(page).waitFor({ state: 'detached' });
    assert.deepEqual(sent, [['flashdeck/addresses/flashdeck.ocrelo.com', { to: 'jellyfin', service: 'jellyfin' }]]);
    await page.locator('.tn-pull').waitFor({ state: 'detached' });
    assert.equal(await leads(page, 'flashdeck.ocrelo.com'), 'jellyfin');
    assert.equal(await box(page, 'ocrelo.com').locator('.tn-row .net-name').first().innerText(), 'flashdeck.ocrelo.com', 'the address stays where it was');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Change app, flashdeck.ocrelo.com', 'and keeps the focus');
  }],
  ['let go anywhere else, or given up, a line goes back', async () => {
    const { page, sent } = await open();
    const over = await centre(page, tubNode(page, 'jellyfin')), before = await lines(page);
    const back = async () => {
      assert.equal(await page.locator('.tn-pull, .tn-map.pulling, .tn-tub.can').count(), 0);
      assert.equal(await leads(page, 'flashdeck.ocrelo.com'), 'flashdeck');
      assert.deepEqual(await lines(page), before);
    };
    await pull(page, 'flashdeck.ocrelo.com', [over[0] + 200, over[1] + 150]);
    await page.mouse.up();
    await back();
    assert.equal(await popup(page).count(), 0);
    // The keyboard still works on it.
    await plug(page, 'flashdeck.ocrelo.com').press('Enter');
    await popup(page).waitFor();
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    await pull(page, 'flashdeck.ocrelo.com', over);
    await page.keyboard.press('Escape');
    await back();
    await page.mouse.up();
    assert.equal(await popup(page).count(), 0);
    await pull(page, 'flashdeck.ocrelo.com', over);
    await page.mouse.up();
    await popup(page).waitFor();
    assert.equal(await page.locator('.tn-pull').count(), 1, 'it stays there while the popup asks');
    // Also in a window that is made narrow meanwhile, and wide again.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.tn-map.stacked').waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await page.locator('.tn-pull').count(), 0);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('.tn-pull').waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    await page.locator('.tn-pull').waitFor({ state: 'detached' });
    await back();
    assert.deepEqual(sent, []);
  }],
  ['a page that draws itself again leaves the line in the hand', async () => {
    const { page } = await open('tunnel-off');
    await toggle(page, 'shebang.pro').click(); // it asks every two seconds while that comes up
    await page.locator('.tn-box[data-domain="shebang.pro"]:not([data-state=off])').waitFor();
    await pull(page, 'flashdeck.ocrelo.com', await centre(page, tubNode(page, 'jellyfin')));
    await page.waitForResponse('**/v1/tunnel');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.tn-pull').count(), 1);
    await page.mouse.up();
    await popup(page).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.tn-pull').waitFor({ state: 'detached' });
    assert.equal(await state(page, 'shebang.pro'), 'on', 'what it heard meanwhile shows now');
  }],
  ['pressed, the end of a line lists every app, also those without an address', async () => {
    const { page, sent } = await open();
    await plug(page, 'films.ocrelo.com').waitFor({ state: 'detached' }); // behind "4 more"
    await plug(page, 'chiambucket-v1.ocrelo.com').focus();
    await page.keyboard.press('Enter');
    const go = popup(page).getByRole('button', { name: 'Change app' });
    assert.equal(await go.isDisabled(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Search apps');
    assert.equal(await pick(page, 'chiambucket-archive v1').isDisabled(), true);
    assert.equal(await popup(page).locator('.app-pick', { hasText: 'Current' }).count(), 1);
    await shot(page, 'list');
    await popup(page).getByRole('searchbox', { name: 'Search apps' }).fill('zzz');
    await popup(page).getByText('No apps match your search.').waitFor();
    await popup(page).getByRole('searchbox').fill('son');
    assert.equal(await popup(page).locator('.app-pick:visible').count(), 1);
    const top = (await go.boundingBox())!.y;
    await popup(page).locator('.app-pick:visible').click();
    assert.match(await popup(page).locator('.lead').innerText(), /^This address will open sonarr instead of chiambucket-archive v1\. Anyone with this address will reach sonarr’s own page without entering a password\. sonarr will be reachable from the internet for the first time\.$/);
    await shot(page, 'pick');
    assert(Math.abs((await go.boundingBox())!.y - top) < 40, 'the button stays about where it was');
    await go.click();
    await popup(page).waitFor({ state: 'detached' });
    assert.deepEqual(sent, [['chiambucket-archive/addresses/chiambucket-v1.ocrelo.com', { to: 'sonarr', service: 'sonarr' }]]);
    await tubNode(page, 'sonarr').waitFor();
    assert.equal(await leads(page, 'chiambucket-v1.ocrelo.com'), 'sonarr');
  }],
  ['let go over All apps it lists them too, and over a tub with several services it asks which', async () => {
    const { page, sent } = await open();
    await pull(page, 'flashdeck.ocrelo.com', await centre(page, page.locator('.tn-rest')));
    await shot(page, 'all-apps');
    await page.mouse.up();
    assert(await popup(page).getByRole('radio').count() > 10);
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    await page.locator('.tn-pull').waitFor({ state: 'detached' });
    await pull(page, 'flashdeck.ocrelo.com', await centre(page, tubNode(page, 'chiambucket')));
    await page.mouse.up();
    assert.deepEqual(await popup(page).locator('.app-pick-name').allInnerTexts(), [1, 2, 3, 4, 5, 6, 7].map((n) => `chiambucket-archive v${n}`));
    await popup(page).locator('.app-pick').nth(3).click();
    await popup(page).getByRole('button', { name: 'Change app' }).click();
    await popup(page).waitFor({ state: 'detached' });
    assert.deepEqual(sent, [['flashdeck/addresses/flashdeck.ocrelo.com', { to: 'chiambucket-archive', service: 'v4' }]]);
  }],
  ['says why it could not, and that a paused address stays paused', async () => {
    const { page } = await open('move-fails');
    await pull(page, 'chiambucket-v2.ocrelo.com', await centre(page, tubNode(page, 'jellyfin')));
    await page.mouse.up();
    assert.match(await popup(page).locator('.lead').innerText(), /^This address will open jellyfin instead of chiambucket-archive v2\. This address will stay paused\.$/);
    await popup(page).getByRole('button', { name: 'Change app' }).click();
    await popup(page).getByText('jellyfin is paused. Resume it first.').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.tn-pull').waitFor({ state: 'detached' });
    assert.equal(await leads(page, 'chiambucket-v2.ocrelo.com'), 'chiambucket-archive');
  }],
  ['a machine with an older Tubs says what to do about it', async () => {
    const { page } = await open();
    await page.route('**/move', (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not_found"}' }));
    await pull(page, 'flashdeck.ocrelo.com', await centre(page, tubNode(page, 'jellyfin')));
    await page.mouse.up();
    await popup(page).getByRole('button', { name: 'Change app' }).click();
    await popup(page).getByText('Update Tubs on this machine to use this feature.').waitFor();
  }],
  ['on a phone the app beside an address leads to it, or changes it', async () => {
    const { page, sent } = await open('', { width: 390, height: 844 });
    await page.getByRole('button', { name: 'flashdeck, flashdeck.ocrelo.com' }).click();
    assert.equal(await page.getByRole('menuitem', { name: 'Go to flashdeck' }).getAttribute('href'), '#/tub/flashdeck/services');
    await shot(page, 'phone-menu');
    await page.getByRole('menuitem', { name: 'Change app' }).click();
    await popup(page).locator('.app-pick', { hasText: 'jellyfin' }).click();
    await shot(page, 'phone-pick');
    await popup(page).getByRole('button', { name: 'Change app' }).click();
    await page.getByRole('button', { name: 'jellyfin, flashdeck.ocrelo.com' }).waitFor();
    assert.equal(sent.length, 1);
  }],
  ['on a phone each address says which tub it opens, and nothing is wider than the page', async () => {
    const { page } = await open('', { width: 390, height: 844 });
    assert.equal(await page.locator('.tn-tub').first().isVisible(), false);
    assert.equal(await box(page, 'ocrelo.com').locator('.tn-to').first().innerText(), 'flashdeck');
    assert.deepEqual(await lines(page), { live: 5, off: 0 });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert(over <= 0, `${over}px too wide at ${width}`);
    }
    await shot(page, 'phone');
    // Back on a wide window the tubs have their place again.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('.tn-tub').first().waitFor();
    assert.equal((await lines(page)).live, 11);
  }],
];

let failed = 0;
// They run side by side, a few at a time.
const only = process.env.ONLY;
const queue = names.map(([name, run], i) => ({ name, run, i })).filter((x) => !only || x.name.includes(only));
const said: string[] = [];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    try {
      await next.run();
      said[next.i] = `ok ${next.name}`;
    } catch (err) {
      failed++;
      said[next.i] = `not ok ${next.name}\n${(err as Error).message}`;
    }
  }
}));
console.log(said.filter(Boolean).join('\n'));
await browser.close();
if (errors.length) console.error('page errors:', [...new Set(errors)]);
process.exit(failed || errors.length ? 1 : 0);
