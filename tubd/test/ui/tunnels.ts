// The drawing on Settings › Network, and the switch of each tunnel.
//   node test/ui/tunnels.ts [folder for pictures]
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];

async function open(mode = '', viewport = { width: 1280, height: 900 }) {
  // One of its own, so what a check switches is not seen by the ones beside it.
  const mock = await startMock();
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport });
  if (mode) await context.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  /** What the page asked tubd to switch. */
  const sent: unknown[] = [];
  page.on('request', (r) => { if (r.url().endsWith('/v1/tunnel/pause')) sent.push(r.postDataJSON()); });
  await page.goto(mock.url + '/#/settings/network');
  await page.locator('.tn-box').first().waitFor();
  return { page, sent };
}
const shot = async (page: Page, name: string) => { if (out) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(out, name + '.png'), fullPage: true }); } };
const toggle = (page: Page, name: string) => page.getByRole('switch', { name, exact: true });
const box = (page: Page, domain: string) => page.locator(`.tn-box[data-domain="${domain}"]`);
const state = (page: Page, domain: string) => box(page, domain).getAttribute('data-state');
const lines = (page: Page) => page.locator('.tn-map > .net-lines').evaluate((svg) => ({ live: svg.querySelectorAll('.net-line.live').length, off: svg.querySelectorAll('.net-line.off').length }));
const popup = (page: Page) => page.locator('dialog[open]');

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
  ['when tubd can’t, the popup says why and the tunnel stays on', async () => {
    const { page } = await open();
    await page.route('**/v1/tunnel/pause', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Docker did not answer"}' }));
    await toggle(page, 'ocrelo.com').click();
    await popup(page).getByRole('button', { name: 'Turn off' }).click();
    await popup(page).getByText('Docker did not answer').waitFor();
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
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
const queue = names.map(([name, run], i) => ({ name, run, i }));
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
console.log(said.join('\n'));
await browser.close();
if (errors.length) console.error('page errors:', [...new Set(errors)]);
process.exit(failed || errors.length ? 1 : 0);
