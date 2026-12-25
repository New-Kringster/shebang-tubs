// A folder's tubs come out of its card when it opens and go back in when it closes.
import { chromium, type Page } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const mock = await startMock();
const name = '.folder-tile[data-folder="Media"] .folder-card-name';
/** Holds every animation at its start until `play`. */
const hold = (page: Page): Promise<void> => page.evaluate(() => {
  const w = window as unknown as { real?: typeof Element.prototype.animate; flights: Animation[] };
  w.real ??= Element.prototype.animate;
  w.flights = [];
  Element.prototype.animate = function (...x) { const a = w.real!.apply(this, x); a.pause(); a.currentTime = 0; w.flights.push(a); return a; };
});
const play = (page: Page): Promise<number> => page.evaluate(() => {
  const w = window as unknown as { real: typeof Element.prototype.animate; flights: Animation[] };
  Element.prototype.animate = w.real;
  for (const a of w.flights) a.play();
  return w.flights.length;
});
const center = (page: Page, css: string) => page.locator(css).first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
const near = (a: { x: number; y: number }, b: { x: number; y: number }): void => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 9, JSON.stringify([a, b]));
const settled = (page: Page) => page.waitForFunction(() => !document.querySelector('.dealing') && document.querySelector('dialog.folder-dialog[open]'));
const gone = (page: Page) => page.waitForFunction(() => !document.querySelector('dialog, .dealing-back, .dealt'));
try {
  for (const [w, height] of [[1440, 900], [390, 700]] as const) {
    const page = await browser.newPage({ viewport: { width: w, height } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(6000);
    await page.goto(mock.url);
    // A folder with more than its card shows and, on a phone, more than fits.
    await page.route((u) => u.pathname === '/v1/tubs', async (r) => {
      const list = await (await r.fetch()).json() as { name: string; group?: string }[];
      const one = list.find((t) => t.name === 'jellyfin')!;
      const kept = list.filter((t) => t.group !== 'Media');
      await r.fulfill({ json: [...kept, ...Array.from({ length: 14 }, (_, i) => ({ ...one, name: `app-${String(i).padStart(2, '0')}`, group: 'Media' }))] });
    });
    await page.goto(mock.url + '/#/tubs');
    await page.waitForSelector(name);
    await page.waitForTimeout(900);

    await page.locator(name).scrollIntoViewIfNeeded();
    const sheet = await center(page, '.folder-tile[data-folder="Media"] .folder-sheets .mark > :first-child');
    await hold(page);
    await page.locator(name).click();
    await page.waitForSelector('dialog.dealing');
    near(await center(page, '.folder-tiles .mark > :first-child'), sheet);
    await page.waitForTimeout(500); // the fresh reading arrives and must not cut them off
    const out = await page.evaluate(() => ({ tiles: document.querySelectorAll('.folder-tiles > .tile').length, hidden: [...document.querySelectorAll<HTMLElement>('.folder-tiles > .tile')].filter((x) => x.style.visibility).length }));
    assert.equal(out.tiles, 14);
    assert.equal(await play(page), 14 - out.hidden, 'only the tiles in view fly');
    assert.ok(out.hidden > 0, 'the rest wait below');
    await settled(page);
    assert.deepEqual(await page.evaluate(() => { const g = document.querySelector<HTMLElement>('.folder-tiles')!; return [g.style.paddingInlineEnd, getComputedStyle(g).overflowY, [...g.children].filter((x) => (x as HTMLElement).style.visibility || (x as HTMLElement).style.zIndex).length]; }), ['', 'auto', 0]);

    // Back in, over a page that already answers.
    await hold(page);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dealing-back');
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await page.locator(name).click({ trial: true });
    assert.ok(await play(page) > 3);
    await gone(page);

    // Closed on the way out, and opened again at once.
    await page.locator(name).click();
    await page.waitForSelector('dialog.dealing');
    await page.keyboard.press('Escape');
    await gone(page);
    await page.locator(name).click();
    await settled(page);

    // Following a tub leaves the page: nothing flies back.
    await page.locator('.folder-tiles .tile-name').first().click();
    await page.waitForFunction(() => location.hash.startsWith('#/tub/') && !document.querySelector('dialog'));
    assert.equal(await page.locator('.dealing-back').count(), 0);
    await page.getByText('No tub named app-00').waitFor(); // only the list was made up

    // With reduced motion the folder simply opens and closes.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(mock.url + '/#/tubs');
    await page.locator(name).click();
    await page.waitForSelector('.folder-tiles .tile');
    assert.equal(await page.locator('.dealing, .dealt').count(), 0);
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog', { state: 'detached' });
    assert.equal(await page.locator('.dealing-back').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS', w, 'folder shuffle: out of the card, back in, cut short, reduced motion');
    await page.close();
  }
} finally { await browser.close(); await mock.close(); }
