// Run with node test/ui/overview.ts. Check interactions and polling against
// the same stand-in server as the screenshot suite.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  let unavailable = false;
  await page.route('**/v1/stats?machine=1', async (route) => {
    if (unavailable) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    return route.continue();
  });
  await page.goto(mock.url);
  await page.waitForSelector('.service-strip');
  assert.equal(await page.locator('#score').textContent(), '70%');
  const first = page.locator('.quick-tub').first();
  assert.match((await first.getAttribute('aria-label')) ?? '', /restarting/i);
  assert.equal(await first.getAttribute('href'), '#/tub/flashdeck');
  assert.equal(await first.locator('.tub-name').innerText(), 'flashdeck');
  assert.equal(await page.locator('.quick-tub[data-tub="old-blog"]').count(), 0);
  assert.equal(await page.locator('.wgrid, .overview-trends').count(), 0);
  assert.equal(await page.locator('.resource').count(), 3);
  await page.click('[data-open="History"]');
  await page.locator('dialog .sys-area').first().hover();
  await page.waitForSelector('dialog .sys-tip:not([hidden])');
  await page.keyboard.press('Escape');
  unavailable = true;
  await page.waitForSelector('#condition:text("Unavailable")');
  assert.ok(await first.isVisible());
  assert.equal(await page.locator('#score').textContent(), '–');
  unavailable = false;
  await page.waitForSelector('#condition:text("Sweating")');
  await page.getByRole('link', { name: 'Advanced', exact: true }).click();
  await page.waitForSelector('.top-list a');
  assert.equal(await page.locator('.wgrid, .overview-trends, .service-strip').count(), 0);
  assert.equal(await page.locator('.resource').count(), 3);
  await page.locator('.resource').nth(1).press('Enter');
  assert.match(await page.locator('.tide-summary h2').innerText(), /memory/);
  assert.equal(await page.locator('.resource[aria-expanded=true]').count(), 1);
  await page.click('[data-nav=tubs]');
  await page.waitForSelector('.tile');
  await page.click('[data-nav=overview]');
  await page.waitForSelector('.top-list a');
  await page.reload();
  await page.waitForSelector('.top-list a');
  await page.getByRole('link', { name: 'Standard', exact: true }).click();
  await page.waitForSelector('.service-strip');
  assert.deepEqual(
    requests.filter((path) => /\/(widgets|layouts)\b/.test(path)),
    [],
  );
  for (const width of [320, 390, 760, 800, 1024, 1280, 1320, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const adjacent = await page.evaluate(() => {
      const deck = document.querySelector('.deck')!.getBoundingClientRect();
      return document.querySelector('.tide-side')!.getBoundingClientRect().left > deck.right;
    });
    assert.equal(adjacent, width >= 1320);
  }
  await page.click('[data-open="Activity"]');
  await page.waitForSelector('dialog.drawer');
  await page.keyboard.press('Escape');
  await first.click();
  await page.waitForSelector('.glance-grid');
  await page.click('.secnav-item[data-section=services]');
  await page.waitForSelector('.sec[data-section=services] .svc');
  await page.click('[data-nav=account]');
  await page.waitForSelector('.sec[data-section=account]:not([hidden])');
  await page.click('[data-nav=settings]');
  await page.waitForSelector('.sec[data-section=public]:not([hidden])');
  assert.deepEqual(errors, []);
  console.log('PASS fixed overview, outage recovery, history, advanced ranking, resizing and navigation');
} finally {
  await browser.close();
  await mock.close();
}
