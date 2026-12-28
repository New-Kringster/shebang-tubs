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
  await page.context().addCookies([{ name: 'mock', value: 'infra', url: mock.url }]);
  await page.goto(mock.url);
  await page.waitForSelector('.service-strip');
  // Tubs Desktop presses this from its own bar. A browser never shows it.
  assert.equal(await page.locator('nav #receipts').isVisible(), false);
  await page.locator('nav #receipts').evaluate(b => (b as HTMLElement).click());
  await page.waitForSelector('dialog.drawer[open]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#instance-online:text("Online for 10d 10h")');
  assert.equal(await page.locator('#release').textContent(),'v0.68.0');
  let queued = false;
  await page.route('**/v1/updates/request', async route => {
    assert.deepEqual(route.request().postDataJSON(),{command:'update'});
    queued = true;
    return route.fulfill({json:{}});
  });
  await page.route('**/v1/updates', async route => {
    const r = await route.fetch();
    return route.fulfill({json:{...await r.json(), pending:queued ? {command:'update'} : undefined}});
  });
  await page.click('[data-open="Updates"]');
  await page.keyboard.press('Escape');
  assert.equal(queued,false);
  await page.click('[data-open="Updates"]');
  await page.click('.confirm-dialog .btn-primary');
  await page.waitForSelector('#update-label:text("Update queued")');
  assert.equal(queued,true);
  assert.ok(await page.locator('[data-open="Updates"]').isDisabled());
  assert.equal(await page.locator('#score').textContent(), '70%');
  const first = page.locator('.quick-tub').first();
  assert.match((await first.getAttribute('aria-label')) ?? '', /restarting/i);
  assert.equal(await first.getAttribute('href'), '#/tub/flashdeck');
  assert.equal(await first.locator('.tub-name').innerText(), 'flashdeck');
  assert.equal(await page.locator('.quick-tub[data-tub="old-blog"]').count(), 0);
  assert.equal(await page.locator('.wgrid, .overview-trends').count(), 0);
  assert.equal(await page.locator('.resource').count(), 3);
  const map = page.frameLocator('.mesh-preview iframe');
  await map.locator('.router').first().waitFor();
  assert.equal(await page.locator('.ov-mesh h2').innerText(), 'Mesh');
  // The current hub fixture includes an empty cameras VLAN and six named
  // devices. Only the NAS is offline.
  assert.deepEqual(await map.locator('.router').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-target')).sort()),
    ['cameras', 'default', 'tubs']);
  assert.deepEqual(await map.locator('.tile').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-node')).sort()),
    ['homepage-tub', 'jellyfin-tub', 'laptop', 'nas', 'notes-tub', 'photos-friend']);
  assert.equal(await map.locator('.tile.down').getAttribute('data-node'), 'nas');
  assert.ok(await map.locator('[data-wire-from]').count());
  assert.equal(await page.locator('.signal span').count(), 168);
  const links = page.locator('.app-links a');
  assert.deepEqual(await links.locator('strong').allTextContents(), ['chiambucket-archive', 'flashdeck', 'homepage', 'jellyfin', 'notes', 'sonarr']);
  assert.equal(await links.locator('.mark').count(), 6);
  assert.equal(await links.nth(1).getAttribute('href'), 'https://flashdeck.ocrelo.com');
  assert.equal(await links.nth(3).getAttribute('href'), 'https://media.example.net');
  assert.match(await links.last().getAttribute('href') ?? '', /:20021/);
  assert.equal(await links.last().getAttribute('target'), '_blank');
  await page.click('[data-open="History"]');
  await page.locator('dialog .sys-area').first().hover();
  await page.waitForSelector('dialog .sys-tip:not([hidden])');
  assert.ok(await page.locator('dialog .sys-area').evaluate(el => el.clientWidth > 900 && el.clientHeight > 300));
  await page.locator('.history-ranges').getByText('7d').click();
  await page.locator('.history-tabs').getByText('Disk').click();
  await page.waitForSelector('dialog .sys-line.sys-disk');
  await page.keyboard.press('Escape');
  await page.click('[data-open="Server"]');
  await page.waitForSelector('dialog .stress-causes a');
  assert.match(await page.locator('dialog .stress-causes').innerText(), /Largest tub folders/);
  await page.keyboard.press('Escape');
  unavailable = true;
  await page.waitForSelector('#condition:text("Unavailable")');
  assert.ok(await first.isVisible());
  assert.equal(await page.locator('#score').textContent(), '–');
  unavailable = false;
  await page.waitForSelector('#condition:text("Comfortable")');
  // The visible bottom row depends on the mode and whether there is an alert.
  async function checkViewport(width: number, height: number) {
    await page.setViewportSize({ width, height });
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const deck = rect('.deck');
      const side = rect('.tide-side');
      const nav = rect('.nav');
      const last = [...document.querySelectorAll('.overview > :not([hidden])')].at(-1)!.getBoundingClientRect();
      const gutter = nav.left;
      return {
        fillsWidth: gutter <= 16 && Math.abs(innerWidth - side.right - gutter) < 1,
        fillsHeight: Math.abs(innerHeight - last.bottom - gutter) < 1 && Math.abs(last.bottom - nav.bottom) < 1,
        aligned: deck.height > 500 && Math.abs(deck.bottom - side.bottom) < 1,
        clear: rect('.status').bottom < rect('.help').top,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.deepEqual(layout, { fillsWidth: true, fillsHeight: true, aligned: true, clear: true, overflow: false }, width + 'x' + height);
  }
  for (const [width, height] of [[1280, 720], [1920, 720], [1440, 900], [1920, 1080], [2560, 1440]]) {
    await checkViewport(width, height);
  }
  await page.getByRole('link', { name: 'Advanced', exact: true }).click();
  await page.waitForSelector('.top-list a');
  await page.waitForSelector('.usage-num');
  await checkViewport(1920, 1080);
  await checkViewport(2560, 1680);
  assert.equal(await page.locator('.disk-breakdown .disk-row:visible').count(), 4);
  assert.equal(await page.locator('.resource[aria-expanded=false] > .trend:visible').count(), 2);
  await page.locator('.resource').first().click();
  const plot = page.locator('.resource[aria-expanded=true] .sys-area');
  assert.ok(await plot.evaluate(el => el.clientHeight > 200));
  await plot.hover();
  await page.waitForSelector('.resource .sys-tip:not([hidden])');
  assert.equal(await page.locator('.top-list .mark i').first().evaluate(el => getComputedStyle(el).position), 'static');
  assert.ok(await page.locator('.quick-tub .mark > i:not(.dot)').first().evaluate(el => el.clientWidth > 40));
  assert.ok(await page.locator('.quick-tub img').evaluateAll(els => els.length > 0 && els.every(el => getComputedStyle(el).objectFit === 'contain')));
  async function checkMarks() {
    assert.ok(await page.locator('.overview .mark').evaluateAll(marks => marks.every(el =>
      el.clientWidth > 0 && Math.abs(el.clientWidth - el.clientHeight) <= 1)));
  }
  await checkMarks();
  // Short windows must leave advanced details reachable by scrolling.
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.ok(await page.locator('.deck').evaluate((deck) => deck.clientHeight > 500));
  await page.locator('.tide-details').scrollIntoViewIfNeeded();
  await page.setViewportSize({ width: 1440, height: 900 });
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
  for (const width of [320, 390, 760, 800, 1024, 1200, 1280, 1320, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const adjacent = await page.evaluate(() => {
      const deck = document.querySelector('.deck')!.getBoundingClientRect();
      return document.querySelector('.tide-side')!.getBoundingClientRect().left > deck.right;
    });
    assert.equal(adjacent, width >= 1280);
    await checkMarks();
  }
  await page.click('[data-open="Activity"]');
  await page.waitForSelector('dialog.drawer');
  await page.keyboard.press('Escape');
  await first.click();
  await page.waitForSelector('.glance-grid');
  await page.click('.secnav-item[data-section=settings]');
  await page.click('.set-link[data-page=addresses]');
  await page.waitForSelector('[data-section=services][open] .net-svc');
  await page.click('[data-nav=account]');
  await page.click('#account-actions a[href="#/settings/account"]');
  await page.waitForSelector('.set-page:not([hidden]) [data-section=account]');
  await page.click('[data-nav=settings]');
  await page.waitForSelector('.set-page:not([hidden]) [data-section=about]');
  for (const [mode, count] of [['mesh-placed', 6], ['mesh-join', 2]] as const) {
    await page.context().addCookies([{ name: 'mock', value: mode, url: mock.url }]);
    await page.goto(mock.url + '/#/');
    await page.reload();
    await map.locator('.router').first().waitFor();
    assert.equal(await map.locator('.tile').count(), count);
    await page.locator('.mesh-preview').click();
    await page.frameLocator('.mesh-editor').locator('.router').first().waitFor();
  }
  assert.deepEqual(errors, []);
  console.log('PASS square portraits, live apps, mesh map, resource charts, outage recovery, history, advanced ranking, resizing and navigation');
} finally {
  await browser.close();
  await mock.close();
}
