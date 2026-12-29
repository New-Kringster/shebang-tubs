// Run with node test/ui/glance.ts. Exercise the live tub header and
// Overview rather than relying on a screenshot to check data and links.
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
  const counted = page.waitForResponse((r) => /\/v1\/tubs\/flashdeck\/analytics\?range=7d/.test(r.url()));
  await page.goto(url);
  // Who is there and who came, first and largest. The stand-in's numbers follow the day and the hour.
  type Counts = { live: { visitors: number }; totals: { visitors: number } };
  const report = await (await counted).json() as Counts & { basis?: string; traffic?: Counts };
  const seen = report.basis === 'traffic' && report.traffic ? report.traffic : report;
  await page.waitForSelector('.glance-visits .an-big');
  assert.ok(seen.totals.visitors > 0 && seen.totals.visitors < 1000);
  assert.match(await page.locator('.glance-visits').innerText(), new RegExp(`Live visitors\\s+${seen.live.visitors}\\s[\\s\\S]*Unique visitors\\s+${seen.totals.visitors}\\s`));
  const size = (sel: string) => page.locator(sel).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(await size('.glance-visits .an-big b') > 2 * await size('.use-now b'));
  // What it uses, with its limit under it: CPU as a share of the machine. Each has its last two hours as dots.
  await page.waitForSelector('.use-now b:text("905 MB")');
  assert.deepEqual(await order(), ['bad', 'warn']);
  assert.match(await alerts.first().innerText(), /db.*restarting/i);
  assert.equal(await page.locator('.glance-fold .tub-warning').count(), 0);
  assert.deepEqual((await page.locator('.use-now b').allTextContents()).slice(0, 2), ['2.5%', '905 MB']);
  assert.match(await page.locator('.use-now').nth(1).innerText(), /Limit 1.0 GB/);
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLCanvasElement>('.use-dots canvas')].every(c => c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some(Boolean)));
  // The main address is what Open opens; adding one is a page away.
  assert.equal(await page.locator('.open-main a').getAttribute('href'), await page.locator('.hero-actions a.btn-primary').getAttribute('href'));
  await page.getByRole('link', { name: 'Add an address' }).click();
  await page.waitForSelector('.set-page:not([hidden]) [data-section="services"] .net-svc');
  assert.equal(await page.locator('.secnav-item[aria-current]').innerText(), 'Settings');
  await page.goBack();
  // A service's own logs, from its row.
  await page.locator('.glance-svcs li', { hasText: 'db' }).getByRole('button', { name: 'Logs' }).click();
  await page.waitForSelector('.set-page:not([hidden]) [data-section="logs"][open] .logs');
  assert.equal(await page.getByRole('combobox', { name: 'Service', exact: true }).inputValue(), 'db');
  await page.setViewportSize({ width: 390, height: 844 });
  await alerts.first().getByRole('link', { name: 'Logs' }).click();
  await page.waitForSelector('.set-page:not([hidden]) [data-section="logs"][open] .logs');
  assert.deepEqual(await order(), ['bad', 'warn']);
  await alerts.last().getByRole('link', { name: 'Review limits' }).click();
  // Each limit is a tank: what is used now, and what the limit is.
  await page.waitForSelector('.lim-disk .lim-now b');
  assert.deepEqual(await page.locator('.lim-col .lim-now b').allTextContents(), ['2.5%', '905 MB', '1.8 GB']);
  assert.match(await page.locator('.lim-col.sys-cpu').innerText(), /Limit 6\.3%/);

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
  await page.waitForSelector('.use-now b:text("905 MB")');
  assert.deepEqual(await order(), ['bad', 'warn']);
  assert.match(await alerts.first().innerText(), /out of memory/i);
  await page.setViewportSize({ width: 320, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.goto(mock.url + '/#/tub/jellyfin');
  // No limit: only what it uses.
  await page.waitForSelector('.use-now b:text("5.8%")');
  assert.equal(await alerts.count(), 0);
  assert.equal(await page.locator('.use-now', { hasText: 'Limit' }).count(), 0);
  await page.route('**/v1/tubs/jellyfin/limits', r => r.fulfill({ status: 503, json: { error: 'unavailable' } }));
  await page.reload();
  await page.waitForSelector('.use-now:has-text("Unavailable")');
  // The last snapshot menu can extend past the end of the section. Hit-test
  // its last item without clicking Delete or letting Playwright auto-scroll.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(mock.url + '/#/tub/notes/snapshots');
    const last = page.locator('.snap:last-child > .menu > button');
    await last.click();
    const remove = page.locator('.snap .menu.open .menu-item.danger');
    await remove.waitFor();
    // With reduced motion it can take a frame to leave the place it was last opened at.
    await page.waitForFunction((item) => {
      const r = item!.getBoundingClientRect();
      return item!.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }, await remove.elementHandle(), { timeout: 1500 }).catch(() => assert.fail('Last snapshot action reachable at ' + width));
    await page.keyboard.press('Escape');
    assert.equal(await last.getAttribute('aria-expanded'), 'false');
  }
  assert.deepEqual(errors, []);
  console.log('PASS tub warnings, the Overview, uncapped and unavailable states');
} finally {
  await browser.close();
  await mock.close();
}
