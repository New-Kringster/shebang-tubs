// The bar over a machine's own page when it is one of several: which machine
// this is, the menu to another one, and a remote session's time. dash.tubs.dev
// puts it there.
//   node test/ui/bar.ts [folder for pictures]
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';
import { showBar } from './screens.ts';

const out = process.argv[2];
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];
const studio = { id: 'a', name: 'studio', status: 'Online', profile: { icon: 'monitor', color: '#4d9de0' } };
const fleet = [studio, { id: 'b', name: 'nas <b>', status: 'Offline' }, { id: 'c', name: 'a-machine-with-quite-a-long-name', status: 'Disabled' }];
type Shown = { id: string; machines: object[]; minutes?: number };

/** The dashboard with the bar over it. What is chosen in the bar is kept in `window.chosen`. */
async function open(hash: string, shown: Shown, viewport = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport });
  await context.addCookies([{ name: 'mock', value: 'mesh-own', url: mock.url }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(mock.url + '/' + hash);
  await showBar(page, shown);
  await page.locator('#main > :not(.loading)').first().waitFor();
  return page;
}
const chosen = (page: Page) => page.evaluate(() => (window as any).chosen as string[]);
const show = (page: Page, shown: Shown) => page.evaluate(({ minutes, ...s }) => (window as any).bar.show({ ...s, ...(minutes ? { until: Date.now() + minutes * 60_000 } : {}) }), shown);
const shot = async (page: Page, name: string) => { if (out) { await page.waitForTimeout(700); await page.screenshot({ path: path.join(out, name + '.png') }); } };
const picker = '#machine-switcher', menu = '#switch-menu';
const box = async (page: Page, what: string) => (await page.locator(what).first().boundingBox())!;

const names: [string, () => Promise<void>][] = [
  ['the bar says which machine this is, and its menu lists the others with their state', async () => {
    const page = await open('#/', { id: 'a', machines: fleet, minutes: 58 });
    assert.equal((await page.locator(picker).innerText()).trim(), 'studio');
    assert.equal(await page.locator('.helm').isVisible(), false, 'one mark at the top left, not two');
    const top = await box(page, '#controls');
    assert.deepEqual([top.x, top.y, top.width, top.height], [0, 0, 1280, 56]);
    await shot(page, 'overview');
    await page.click(picker);
    const items = await page.locator(menu + ' [role=menuitemradio]').evaluateAll((all) => all.map((b) => [b.querySelector('b')!.textContent, b.querySelector('small')!.textContent, b.getAttribute('aria-checked')]));
    assert.deepEqual(items, [['Fleet', 'All 3 machines together', 'false'], ['studio', 'Online', 'true'], ['nas <b>', 'Offline', 'false'], ['a-machine-with-quite-a-long-name', 'Remote control off', 'false']]);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-id')), 'a');
    // Every mark is really drawn: its picture is a file the dashboard has.
    const drawn = await page.locator(menu + ' .device-look').evaluateAll((all) => Promise.all(all.map(async (e) => {
      const url = /url\("([^"]+)"\)/.exec(getComputedStyle(e, '::before').maskImage)?.[1];
      return !!url && (await fetch(url)).headers.get('content-type');
    })));
    assert.deepEqual(drawn, ['image/svg+xml', 'image/svg+xml', 'image/svg+xml']);
    await shot(page, 'menu');
    await page.locator(menu).getByText('nas <b>').click();
    assert.deepEqual(await chosen(page), ['b']);
    // Something happens at once, though the next page takes a moment.
    assert(await page.evaluate(() => document.body.classList.contains('turning')));
    await page.click(picker);
    await page.locator(menu).getByText('studio').click();
    assert.deepEqual(await chosen(page), ['b'], 'this machine is here already');
    for (const [name, id] of [['Fleet', 'fleet'], ['Add machine', 'add']]) {
      await page.click(picker);
      await page.locator(menu).getByText(name!, { exact: true }).click();
      assert.equal((await chosen(page)).at(-1), id);
    }
  }],
  ['the button says its menu is open for as long as it is', async () => {
    const page = await open('#/', { id: 'a', machines: fleet });
    await page.click(picker);
    await show(page, { id: 'a', machines: fleet.slice(0, 2) });
    assert.equal(await page.locator(menu + ' b').count(), 3);
    assert.equal(await page.getAttribute(picker, 'aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.getAttribute(picker, 'aria-expanded'), 'false');
    await show(page, { id: 'a', machines: fleet });
    assert.equal(await page.getAttribute(picker, 'aria-expanded'), 'false');
  }],
  ['alone, there is nothing to switch to', async () => {
    const page = await open('#/tubs', { id: 'a', machines: [studio], minutes: 58 });
    await page.click(picker);
    assert.deepEqual(await page.locator(menu + ' b').allTextContents(), ['studio']);
  }],
  ['Search and Account stand in the bar and still work', async () => {
    const page = await open('#/tubs', { id: 'a', machines: fleet });
    assert.deepEqual(await page.locator('.rail .nav-item').evaluateAll((all) => all.filter((e) => (e as HTMLElement).offsetParent).map((e) => (e as HTMLElement).dataset.nav)), ['overview', 'tubs', 'cdn', 'fleet', 'settings']);
    assert.equal(await page.locator('.rail [aria-current=page]').getAttribute('data-nav'), 'tubs');
    await page.click('#controls #goto');
    await page.locator('dialog.goto input').waitFor();
    await page.keyboard.press('Escape');
    await page.click('#controls [data-nav=account]');
    await page.locator('#account-actions:popover-open').waitFor();
    const button = await box(page, '#controls [data-nav=account]'), list = await box(page, '#account-actions');
    assert(list.y >= button.y + button.height && list.y < 80 && list.x + list.width <= 1280, 'under its button');
    await shot(page, 'account');
    await page.locator('#account-actions').getByText('Account settings').click();
    await page.waitForFunction(() => document.querySelector('#controls [data-nav=account]')?.getAttribute('aria-current') === 'page');
  }],
  ['the time left is in the menu, and shows by itself for the last five minutes', async () => {
    const page = await open('#/tubs', { id: 'a', machines: fleet, minutes: 58 });
    const left = page.locator('#controls .time-left');
    assert.equal(await left.isVisible(), false);
    await page.click(picker);
    assert.match(await page.locator(menu + ' [data-key=end]').innerText(), /^End remote session\s+58 min left$/);
    await page.keyboard.press('Escape');
    await show(page, { id: 'a', machines: fleet, minutes: 4.5 });
    assert.match(await left.innerText(), /^5 min left\s+End$/);
    await shot(page, 'last-minutes');
    await left.getByRole('button', { name: 'End remote session' }).click();
    assert.deepEqual(await chosen(page), ['end']);
    await page.click(picker);
    await page.locator(menu + ' [data-key=end]').click();
    assert.deepEqual(await chosen(page), ['end', 'end']);
    // A machine's own page has no session to end.
    await show(page, { id: 'a', machines: fleet });
    assert.equal(await left.isVisible(), false);
    await page.click(picker);
    assert.equal(await page.locator(menu + ' [data-key=end]').count(), 0);
  }],
  ['what follows the page stays below the bar, and the menu at the side fits', async () => {
    for (const [hash, what] of [['#/settings', '.set-nav'], ['#/tub/notes', '.secnav']] as const) {
      const page = await open(hash, { id: 'a', machines: fleet });
      await page.locator(what).first().waitFor();
      await page.evaluate(() => { document.body.style.setProperty('min-height', '4000px'); document.querySelector<HTMLElement>('#main')!.style.setProperty('min-height', '3800px'); scrollTo(0, 260); });
      const at = await box(page, what), rail = await box(page, '.rail'), bar = await box(page, '#controls');
      assert.equal(bar.y, 0, 'the bar stays');
      assert(at.y >= 56, what + ' is at ' + at.y);
      assert(rail.y >= 56 && rail.y + rail.height <= 800, 'the rail fits');
      await page.context().close();
    }
  }],
  ['it fits a phone', async () => {
    for (const width of [390, 320]) {
      const page = await open('#/', { id: 'c', machines: fleet, minutes: 3 }, { width, height: 800 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      const parts = await page.locator('#controls :is(.picker, .time-left, .tool)').evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.right, r.height]));
      assert.equal(parts.length, 4);
      assert((await box(page, picker + ' b')).width > 30, 'some of the name is left at ' + width);
      parts.forEach(([left, right, height], i) => assert(left! >= (parts[i - 1]?.[1] ?? 0) && right! <= width && height! >= 36, width + ': ' + JSON.stringify(parts)));
      // The machine's mark is in the bar, so Overview keeps its own.
      assert.equal(await page.locator('.rail [data-nav=overview] > .icon').isVisible(), true);
      assert.equal(await page.locator('.rail .instance-mark').isVisible(), false);
      await shot(page, 'phone-' + width);
      await page.click(picker);
      const list = await box(page, menu);
      assert(list.x >= 0 && list.x + list.width <= width);
      const [name, tick] = [await box(page, menu + ' [data-id=c] b'), await box(page, menu + ' [data-id=c] > .icon')];
      assert(name.x + name.width <= tick.x && tick.x + tick.width < list.x + list.width, 'a long name leaves room for the tick');
      await shot(page, 'phone-menu-' + width);
      await page.context().close();
    }
  }],
];
try {
  const done = await Promise.allSettled(names.map(([, run]) => run()));
  done.forEach((r, i) => console.log((r.status === 'fulfilled' ? 'ok    ' : 'FAILED ') + names[i]![0] + (r.status === 'rejected' ? '\n       ' + String(r.reason?.message ?? r.reason).split('\n').slice(0, 9).join('\n       ') : '')));
  assert(done.every((r) => r.status === 'fulfilled'), 'Something failed');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await mock.close();
}
