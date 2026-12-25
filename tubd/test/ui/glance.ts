// Run with node test/ui/glance.ts. Exercise the live tub header and chart
// rather than relying on a screenshot to check data or keyboard interaction.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', hasTouch: true, locale: 'en-US' });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = mock.url + '/#/tub/flashdeck';
  const alerts = page.locator('.tub-banner .tub-warning');
  const order = () => alerts.evaluateAll(rows => rows.map(r => r.getAttribute('data-tone')));
  // The mock varies traffic by weekday. Check keyboard and touch against
  // the same seven-day response that the dashboard received.
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/v1/tubs/flashdeck/analytics');
  await page.goto(url);
  const report = await (await response).json();
  assert.equal(report.series.length, 7);
  const pair = (p: {pageviews: number; visitors: number}) => [p.pageviews, p.visitors].map(n => n.toLocaleString('en-US'));
  await page.waitForSelector('.capacity-track');
  assert.deepEqual(await order(), ['bad', 'warn']);
  assert.match(await alerts.first().innerText(), /db.*restarting/i);
  assert.equal(await page.locator('.glance-fold .tub-warning').count(), 0);
  assert.deepEqual(await page.locator('.capacity-row b').allTextContents(), ['41%', '88%', '37%']);
  assert.match(await page.locator('.capacity-row').nth(1).getAttribute('aria-label') ?? '', /905 MB of 1.0 GB/);
  const points = page.locator('.traffic-point');
  const values = page.locator('.traffic-key b');
  await points.first().focus();
  assert.deepEqual(await values.allTextContents(), pair(report.series[0]));
  await page.keyboard.press('ArrowRight');
  assert.deepEqual(await values.allTextContents(), pair(report.series[1]));
  await page.keyboard.press('Tab');
  assert.deepEqual(await values.allTextContents(), pair(report.totals));
  await page.setViewportSize({ width: 390, height: 844 });
  await points.first().tap();
  assert.deepEqual(await values.allTextContents(), pair(report.series[0]));
  await alerts.first().getByRole('link', { name: 'Logs' }).click();
  await page.waitForSelector('.sec[data-section="logs"]:not([hidden])');
  assert.deepEqual(await order(), ['bad', 'warn']);
  await alerts.last().getByRole('link', { name: 'Review limits' }).click();
  await page.waitForSelector('.limit-caps .slider-field .limit-meter');
  for (const key of ['cpus', 'memory', 'pids']) {
    assert.equal(await page.locator('.slider-field:has([name="' + key + '"]) .limit-meter').count(), 1);
  }

  // A delayed memory failure must take priority over a service starting up.
  await page.route('**/v1/tubs/flashdeck', async route => {
    const response = await route.fetch();
    const tub = await response.json();
    tub.services[1] = { service: 'db', state: 'running', health: 'starting', exitCode: 0 };
    await route.fulfill({ response, json: tub });
  });
  await page.route('**/v1/tubs/flashdeck/limits', async route => {
    const response = await route.fetch();
    const info = await response.json();
    info.usage.oomKills = 1;
    await route.fulfill({ response, json: info });
  });
  await page.goto(url);
  await page.reload();
  await page.waitForSelector('.capacity-row');
  assert.deepEqual(await order(), ['bad', 'warn']);
  assert.match(await alerts.first().innerText(), /out of memory/i);
  await page.setViewportSize({ width: 320, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.goto(mock.url + '/#/tub/jellyfin');
  await page.waitForSelector('.glance-uses h3 small:text("Uncapped")');
  assert.equal(await alerts.count(), 0);
  assert.equal(await page.locator('.capacity-track').count(), 0);
  await page.route('**/v1/tubs/jellyfin/limits', r => r.fulfill({ status: 503, json: { error: 'unavailable' } }));
  await page.reload();
  await page.waitForSelector('.capacity-bars:has-text("Usage unavailable")');
  assert.equal(await page.locator('.capacity-row').count(), 0);
  // The last snapshot menu can extend past the end of the section. Hit-test
  // its last item without clicking Delete or letting Playwright auto-scroll.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(mock.url + '/#/tub/notes/snapshots');
    const last = page.locator('.snap:last-child > .menu > button');
    await last.click();
    const remove = page.locator('.snap .menu.open .menu-item.danger');
    await remove.waitFor();
    assert.ok(await remove.evaluate(item => {
      const r = item.getBoundingClientRect();
      return item.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'Last snapshot action reachable at ' + width);
    await page.keyboard.press('Escape');
    assert.equal(await last.getAttribute('aria-expanded'), 'false');
  }
  assert.deepEqual(errors, []);
  console.log('PASS tub warnings, usage, keyboard and touch traffic chart, uncapped and unavailable states');
} finally {
  await browser.close();
  await mock.close();
}
