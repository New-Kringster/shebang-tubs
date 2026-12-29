// The menu at the top left of a machine's own page, when Tubs knows of more
// machines: it leads to them and does nothing else with them.
//   node test/ui/nearby.ts [folder for pictures]
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];
const cabin = 'i_' + 'c'.repeat(20);

/** The dashboard of a mock machine. `before` runs in the page before anything of the dashboard does. */
async function open(mode: string, hash = '#/', { before, viewport = { width: 1280, height: 800 } }: { before?: () => void; viewport?: { width: number; height: number } } = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport });
  await context.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  // Where another machine would be. Nothing here goes on the internet.
  await context.route((url) => url.origin !== mock.url, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Elsewhere</h1>' }));
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(mock.url + '/' + hash);
  await page.locator('#main > :not(.loading)').first().waitFor();
  return page;
}
const shot = async (page: Page, name: string) => { if (out) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(out, name + '.png') }); } };
const picker = '#machine-switcher', menu = '#switch-menu';
const row = (page: Page, name: string) => page.locator(menu).getByRole('menuitemradio', { name });

const names: [string, () => Promise<void>][] = [
  ['a machine that is the only one has no bar, and nothing of it is loaded', async () => {
    const context = await browser.newContext(), page = await context.newPage(), asked: string[] = [];
    await context.addCookies([{ name: 'mock', value: 'mesh-own', url: mock.url }]);
    page.on('request', (r) => asked.push(new URL(r.url()).pathname));
    const known = page.waitForResponse((r) => r.url().includes('/v1/fleet?'));
    await page.goto(mock.url + '/#/tubs');
    await known;
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#controls').count(), 0);
    assert(await page.locator('.nav #goto').isVisible());
    assert.deepEqual(asked.filter((p) => p.startsWith('/fleet/')), []);
    await context.close();
  }],
  ['one of several says which it is, and lists the others with what is known of them', async () => {
    const page = await open('fleet-all');
    await page.locator(picker).getByText('braven-agents').waitFor();
    await shot(page, 'overview');
    await page.click(picker);
    const rows = await page.locator(menu + ' [role=menuitemradio]').evaluateAll((all) => all.map((b) => [b.querySelector('b')!.textContent, b.querySelector('small')!.textContent, b.getAttribute('aria-checked')]));
    assert.deepEqual(rows, [['Fleet', 'All 5 machines together', 'false'], ['braven-agents', 'Online', 'true'], ['office', 'Online', 'false'],
      ['workshop', 'workshop.example.com', 'false'], ['kitchen', 'View in Fleet', 'false'], ['cabin', 'Via Shebang Connect', 'false']]);
    // The pictures are the ones chosen in Personalize, any icon included.
    assert.equal(await row(page, 'office').locator('.instance-mark').count(), 1);
    await shot(page, 'menu');
  }],
  ['each opens at its own address, at the section this page was left at', async () => {
    for (const [hash, name, to] of [['#/tubs', 'office', 'https://office.example.com/#/tubs'], ['#/', 'workshop', 'https://workshop.example.com/#/'],
      ['#/settings/general', 'cabin', `https://dash.tubs.dev/#/m/${cabin}/settings`]] as const) {
      const page = await open('fleet-all', hash);
      await page.click(picker);
      await row(page, name).click();
      await page.waitForURL(to);
      await page.context().close();
    }
  }],
  ['Fleet, a machine without an address and Add machine stay on this page', async () => {
    const page = await open('fleet-all', '#/tubs');
    for (const [name, hash] of [['Fleet', '#/fleet'], ['kitchen', '#/fleet/machines'], ['Add machine', '#/fleet/connect']] as const) {
      await page.click(picker);
      await page.locator(menu).getByText(name, { exact: true }).click();
      await page.waitForFunction((h) => location.hash === h, hash);
      assert.equal(await page.evaluate(() => document.body.classList.contains('turning')), false, 'this page is not left');
    }
  }],
  ['after the first time the bar is there at once, and names nobody before the owner is known', async () => {
    const page = await open('fleet-all');
    await page.locator(picker).getByText('braven-agents').waitFor();
    const kept = await page.evaluate(() => JSON.stringify(localStorage));
    for (const name of ['office', 'cabin', 'workshop', 'kitchen']) assert(!kept.includes(name), name);
    // Every place the page's content was at, from the first time it was drawn.
    await page.addInitScript(() => {
      const at = new Set<number>(), look = () => {
        const rail = document.querySelector<HTMLElement>('.rail');
        if (rail?.offsetParent) at.add(rail.getBoundingClientRect().top);
        requestAnimationFrame(look);
      };
      (window as any).tops = at;
      requestAnimationFrame(look);
    });
    let list!: () => void;
    const held = new Promise<void>((done) => { list = done; });
    await page.route('**/v1/fleet?*', async (route) => { await held; await route.continue(); });
    await page.reload();
    await page.locator(picker).getByText('braven-agents').waitFor();
    await page.click(picker);
    assert.deepEqual(await page.locator(menu + ' b').allTextContents(), ['braven-agents'], 'the rest is not known yet');
    list();
    await row(page, 'office').waitFor();
    assert.equal(await page.evaluate(() => (window as any).tops.size), 1, 'the page moved');
  }],
  ['signing out takes the names away', async () => {
    const page = await open('fleet-all');
    await page.locator(picker).getByText('braven-agents').waitFor();
    await page.click('#controls [data-nav=account]');
    await page.locator('#signout').click();
    await page.locator('.auth').waitFor();
    assert.equal(await page.locator('#controls').isVisible(), false);
    const text = await page.evaluate(() => document.querySelector('#controls .here')!.textContent + document.querySelector('#switch-menu')!.textContent);
    assert.equal(text, '');
  }],
  ['the first setup has no bar', async () => {
    const page = await open('fleet-all', '#/welcome', { before: () => localStorage.setItem('tubs.several', String(Date.now())) });
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#controls').isVisible(), false);
    assert.equal(await page.evaluate(() => document.body.classList.contains('with-machine')), false);
  }],
  ['a bar that is slow to load, or a browser that keeps nothing, holds nothing up', async () => {
    const context = await browser.newContext(), page = await context.newPage();
    await context.addCookies([{ name: 'mock', value: 'fleet-all', url: mock.url }]);
    await context.addInitScript(() => localStorage.setItem('tubs.several', String(Date.now())));
    let go = () => {};
    const held = new Promise<void>((done) => { go = done; });
    await page.route('**/fleet/bar.css', async (route) => { await held; await route.continue(); });
    await page.goto(mock.url + '/#/tubs');
    await page.locator('#main h1, #main .tubs-head').first().waitFor({ timeout: 5000 });
    go();
    await page.locator(picker).getByText('braven-agents').waitFor();
    await context.close();
    const full = await open('fleet-all', '#/', { before: () => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; } });
    await full.locator(picker).getByText('braven-agents').waitFor();
    await full.context().close();
  }],
  ['an answer that comes after a newer one changes nothing', async () => {
    const context = await browser.newContext(), page = await context.newPage();
    await context.addCookies([{ name: 'mock', value: 'fleet-all', url: mock.url }]);
    await page.clock.install();
    let go = () => {}, asked = 0;
    const held = new Promise<void>((done) => { go = done; });
    await page.route('**/v1/fleet?*', async (route) => {
      if (asked++) return route.continue();
      await held;
      await route.fulfill({ json: { workers: [], instances: [] } });
    });
    await page.goto(mock.url + '/#/settings');
    while (asked < 2) await page.clock.runFor(31_000);
    await page.locator(picker).getByText('braven-agents').waitFor();
    const late = page.waitForResponse((r) => r.url().includes('/v1/fleet?'));
    go();
    await late;
    await page.clock.runFor(1000);
    await page.click(picker);
    await row(page, 'office').waitFor();
    await context.close();
  }],
  ['Desktop and dash.tubs.dev have a bar of their own', async () => {
    const page = await open('fleet-all', '#/', { before: () => { new MutationObserver((_, o) => { if (document.documentElement) { document.documentElement.dataset.tubsDesktop = 'true'; o.disconnect(); } }).observe(document, { childList: true }); } });
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#controls').count(), 0);
    const remote = await open('fleet-all', '#/', { before: () => addEventListener('DOMContentLoaded', () => { document.body.prepend(Object.assign(document.createElement('div'), { id: 'controls' })); }) });
    await remote.waitForTimeout(700);
    assert.equal(await remote.locator('#controls').count(), 1);
    assert.equal(await remote.locator(picker).count(), 0);
  }],
  ['a new name or picture shows in the bar at once', async () => {
    const page = await open('fleet-all', '#/settings/general');
    await page.locator(picker).getByText('braven-agents').waitFor();
    const before = await page.locator(picker + ' .device-look').innerHTML();
    await page.route('**/v1/instance', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...await answer.json(), name: 'studio', profile: { icon: 'trees', color: '#c5a0ff' } } });
    });
    await page.evaluate(() => { location.hash = '#/tubs'; });
    await page.waitForFunction(() => location.hash === '#/tubs');
    await page.evaluate(() => { location.hash = '#/settings/general'; });
    await page.locator(picker).getByText('studio').waitFor();
    assert.notEqual(await page.locator(picker + ' .device-look').innerHTML(), before);
  }],
  ['it fits a phone', async () => {
    const page = await open('fleet-all', '#/', { viewport: { width: 390, height: 800 } });
    await page.locator(picker).getByText('braven-agents').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await shot(page, 'phone');
    await page.click(picker);
    await shot(page, 'phone-menu');
  }],
];
let failed = 0;
await Promise.all(names.map(async ([name, run]) => {
  try { await run(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String((e as Error).message).split('\n').slice(0, 9).join('\n     ')); }
}));
await browser.close();
mock.close();
assert.deepEqual(errors, []);
process.exit(failed ? 1 : 0);
