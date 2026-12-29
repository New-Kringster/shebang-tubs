// The connection drops for a moment: what is on the page stays, and what was being read arrives.
import { chromium, type Page } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const mock = await startMock();
const bar = '.away-bar:popover-open';

const open = async (w: number, height: number): Promise<{ page: Page; errors: string[] }> => {
  const context = await browser.newContext({ viewport: { width: w, height } });
  await context.addCookies([{ name: 'mock', value: 'folders', url: mock.url }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto(mock.url + '/#/tubs');
  await page.waitForSelector('.fleet .tile[data-tub="notes"]');
  return { page, errors };
};
const go = (page: Page, hash: string): Promise<void> => page.evaluate((x) => { location.hash = x; }, hash);
const failed = (page: Page): Promise<number> => page.locator('main .form-error').count();
const cut = (page: Page) => page.route('**/v1/**', (r) => r.abort('internetdisconnected'));
const back = (page: Page) => page.unroute('**/v1/**');
const named = (page: Page, name: string) => page.locator('.hero h1', { hasText: name }).waitFor();

/** A tub opened while nothing answers waits in placeholders, says so, and then fills in. */
const opening = async (w: number, height: number): Promise<void> => {
  const { page, errors } = await open(w, height);
  await cut(page);
  await go(page, '#/tub/notes/general');
  await page.waitForSelector(bar);
  assert.match(await page.locator(bar).innerText(), /Reconnecting/);
  const b = (await page.locator(bar).boundingBox())!;
  assert.ok(b.x >= 0 && b.x + b.width <= w && Math.abs(b.x + b.width / 2 - w / 2) < 2, JSON.stringify(b));
  assert.equal(await failed(page), 0);
  await back(page);
  await named(page, 'notes');
  await page.waitForSelector('.gen-hero');
  assert.equal(await page.locator('.away-bar').count(), 0);
  assert.equal(await failed(page), 0);
  assert.deepEqual(errors, []);
};

/** One lost answer passes without a word. */
const blip = async (): Promise<void> => {
  const { page, errors } = await open(1440, 900);
  await page.evaluate(() => new MutationObserver(() => { if (document.querySelector('.away-bar')) document.body.dataset.said = 'yes'; }).observe(document.body, { childList: true }));
  let lost = 0;
  await page.route('**/v1/tubs/notes', (r) => (lost++, r.abort('failed')), { times: 1 });
  await go(page, '#/tub/notes');
  await named(page, 'notes');
  assert.equal(lost, 1);
  assert.equal(await page.evaluate(() => document.body.dataset.said), undefined);
  assert.deepEqual(errors, []);
};

/** A page left while it waited does not draw over the one opened after it. */
const leaving = async (): Promise<void> => {
  const { page, errors } = await open(1440, 900);
  await cut(page);
  await go(page, '#/tub/notes');
  await page.waitForSelector(bar);
  await go(page, '#/tub/jellyfin');
  await page.waitForTimeout(300);
  await back(page);
  await named(page, 'jellyfin');
  await page.waitForTimeout(1000);
  await named(page, 'jellyfin');
  assert.equal(await page.locator('main .hero').count(), 1);
  assert.deepEqual(errors, []);
};

/** A proxy answering for tubd counts as no answer; one that tubd refuses, or that can never be read, is said. */
const answers = async (): Promise<void> => {
  const { page, errors } = await open(1440, 900);
  await page.route('**/v1/**', (r) => r.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
  await go(page, '#/tub/notes');
  await page.waitForSelector(bar);
  await back(page);
  await named(page, 'notes');
  await go(page, '#/tubs');
  await page.waitForSelector('.fleet .tile[data-tub="notes"]');
  await page.route('**/v1/tubs/notes', (r) => r.fulfill({ status: 500, json: { error: 'Disk is full' } }));
  await go(page, '#/tub/notes');
  await page.waitForFunction(() => /Disk is full/.test(document.querySelector('main .form-error')?.textContent ?? ''));
  await go(page, '#/tubs');
  await page.waitForSelector('.fleet .tile[data-tub="notes"]');
  await page.unroute('**/v1/tubs/notes');
  let asked = 0;
  await page.route('**/v1/tubs/notes', (r) => (asked++, r.abort('failed')));
  await go(page, '#/tub/notes');
  await page.waitForFunction(() => /Can’t reach/.test(document.querySelector('main .form-error')?.textContent ?? ''));
  assert.ok(asked >= 4 && asked < 12, `asked ${asked} times`);
  assert.deepEqual(errors, []);
};

/** A change is sent once: its answer lost, it may still have gone through. */
const changing = async (): Promise<void> => {
  const { page, errors } = await open(1440, 900);
  await go(page, '#/tub/jellyfin/general');
  await page.waitForSelector('.gen-folder .folder-card');
  let sent = 0;
  await page.route('**/organize', (r) => (sent++, r.abort('failed')));
  await page.locator('.gen-folder .menu > .btn').click();
  await page.locator('.menu.open .menu-item', { hasText: 'Take out of folder' }).click();

  await page.waitForFunction(() => /No response/.test(document.querySelector('.toast[data-tone="bad"]')?.textContent ?? ''));
  await page.waitForTimeout(600);
  assert.equal(sent, 1);
  assert.equal(await page.locator('.gen-folder').count(), 1, 'the page stays');
  assert.deepEqual(errors, []);
};

try {
  await Promise.all([opening(1440, 900), opening(390, 844), blip(), leaving(), answers(), changing()]);
  console.log('PASS connection lost: opening a page, a blip, leaving, a proxy in between, a refusal, a change');
} finally {
  await browser.close();
  await mock.close();
}
