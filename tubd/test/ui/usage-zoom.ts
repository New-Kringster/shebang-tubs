// Run with node test/ui/usage-zoom.ts. Picking another range zooms the chart
// that is on screen, ends exactly on the range asked for last, and does not
// move for people who ask for less motion.
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];
async function open(mode: string, hash: string, reducedMotion: 'reduce' | 'no-preference' = 'no-preference') {
  const page = await browser.newPage({ reducedMotion, viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.context().addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  await page.goto(mock.url + '/' + hash);
  return page;
}
/** Every start the first chart's axis shows from here on, and whether its band was seen. */
const watch = (page: Page, chart: string) => page.locator(chart).first().evaluate((el) => {
  const w = window as unknown as { seen: string[]; band: boolean; chart: Element };
  Object.assign(w, { seen: [], band: false, chart: el });
  new MutationObserver(() => {
    const text = el.querySelector('.sys-x span')?.textContent ?? '';
    if (w.seen.at(-1) !== text) w.seen.push(text);
    w.band ||= !!el.querySelector('.sys-part.on');
  }).observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
});
const seen = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { seen: string[]; band: boolean; chart: Element };
  return { seen: w.seen, band: w.band, kept: w.chart.isConnected, moving: !!w.chart.querySelector('.sys-part.on') };
});
const start = (page: Page, chart: string, text: string) => page.waitForFunction(([c, t]) =>
  document.querySelector(c!)?.querySelector('.sys-x span')?.textContent === t && !document.querySelector(c! + ' .sys-part.on'), [chart, text]);

async function dialogZooms() {
  const page = await open('infra', ''), chart = 'dialog .sys-graph';
  await page.click('[data-open="History"]');
  await page.waitForSelector(chart + ' .sys-line');
  await watch(page, chart);
  await page.locator('.history-ranges').getByText('7d', { exact: true }).click();
  await start(page, chart, '7 days ago');
  const out = await seen(page);
  assert.ok(out.kept, 'the same chart is kept');
  assert.ok(out.band, 'the band showed the two hours in the week');
  // How many steps are seen depends on how busy the computer is.
  assert.ok(out.seen.some((t) => t !== '2 h ago' && t !== '7 days ago'), 'the axis counted there: ' + out.seen.join(', '));
  // Pressed again halfway, it turns around from where it is.
  await page.locator('.history-ranges').getByText('30m', { exact: true }).click();
  await page.waitForTimeout(300);
  await page.locator('.history-ranges').getByText('24h', { exact: true }).click();
  await start(page, chart, '24 h ago');
  // Another resource is another chart, with nothing to zoom from.
  await page.locator('.history-tabs').getByText('Disk').click();
  await page.waitForSelector('dialog .sys-line.sys-disk');
  assert.equal((await seen(page)).kept, false);
}

async function lastPickWins() {
  const page = await open('all', '#/metrics'), chart = '.mx-grid .sys-graph';
  await page.waitForSelector(chart + ' .sys-line');
  await start(page, chart, '1 h ago');
  // The week answers after the half hour that was picked after it.
  await page.route('**/v1/metrics?range=7d', async (route) => { await new Promise((r) => setTimeout(r, 900)); await route.continue(); });
  await watch(page, chart);
  const week = page.waitForResponse('**/v1/metrics?range=7d');
  await page.locator('.mx-ranges .seg-opt', { hasText: '7 days' }).click();
  assert.equal(await page.locator('.mx-grid').getAttribute('aria-busy'), 'true');
  await page.locator('.mx-ranges .seg-opt', { hasText: '30 min' }).click();
  await start(page, chart, '30 min ago');
  await week;
  await page.waitForTimeout(200);
  const out = await seen(page);
  assert.equal(out.seen.at(-1), '30 min ago');
  assert.ok(!out.moving && !out.seen.some((t) => /days/.test(t)), 'the late week is left out: ' + out.seen.join(', '));
  assert.equal(await page.locator('.mx-grid').getAttribute('aria-busy'), null);
}

async function calmJumps() {
  const page = await open('all', '#/metrics', 'reduce'), chart = '.mx-grid .sys-graph';
  await page.waitForSelector(chart + ' .sys-line');
  await start(page, chart, '1 h ago');
  await watch(page, chart);
  await page.locator('.mx-ranges .seg-opt', { hasText: '7 days' }).click();
  await start(page, chart, '7 days ago');
  assert.deepEqual(await seen(page), { seen: ['7 days ago'], band: false, kept: true, moving: false });
}

try {
  await Promise.all([dialogZooms(), lastPickWins(), calmJumps()]);
  assert.deepEqual(errors, []);
  console.log('usage zoom: ok');
} finally {
  await browser.close();
  mock.close();
}
