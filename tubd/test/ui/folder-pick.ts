// Choosing a folder: the one picked takes the tub in, then becomes that folder on the page.
import { chromium, type Page } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
type Box = { x: number; y: number; width: number; height: number };
const near = (a: Box, b: Box): void => assert.ok(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.width - b.width) + Math.abs(a.height - b.height) < 3, JSON.stringify([a, b]));
const box = (page: Page, css: string): Promise<Box> => page.locator(css).first().evaluate((el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; });
const choice = (page: Page, name: string) => page.locator('.folder-choice .folder-card-name', { hasText: name });
const fromMenu = async (page: Page, menu: string, item: string): Promise<void> => {
  await page.locator(menu).click();
  await page.locator('.menu.open .menu-item', { hasText: item }).click();
  await page.waitForSelector('.folder-choice');
};
/** Stops the next flight at one end, to measure it, and plays it on. */
const flight = (page: Page, end: 'start' | 'end') => page.waitForFunction((at) => {
  const a = document.querySelector('.landing > *')?.getAnimations()[0];
  if (!a) return false;
  a.pause();
  a.currentTime = at === 'start' ? 0 : 519.9;
  return true;
}, end, { polling: 'raf' });
const resume = (page: Page): Promise<void> => page.evaluate(() => document.querySelector('.landing > *')?.getAnimations()[0]?.play());
const landed = (page: Page) => page.waitForFunction(() => !document.querySelector('dialog, .landing'));

const run = async (w: number, height: number): Promise<void> => {
  const mock = await startMock();
  const context = await browser.newContext({ viewport: { width: w, height } });
  await context.addCookies([{ name: 'mock', value: 'folders', url: mock.url }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);

  // From a tub's page, where the outline of a folder becomes the one picked.
  await page.goto(mock.url + '/#/tub/notes/general');
  await page.locator('.no-folder').click();
  await page.waitForSelector('.folder-choice');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.folder-picker .actions').count(), 0, 'nothing to take it out of');
  // A name of two words is whole.
  assert.ok(await choice(page, 'Media').evaluate((el) => { el.textContent = 'Driftwood Coffee'; const fits = el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth; el.textContent = 'Media'; return fits; }));

  // Refused: the folder gives the tub back, and the choice stays open.
  await page.route('**/v1/tubs/notes/organize', (r) => r.fulfill({ status: 500, json: { error: 'No room' } }), { times: 1 });
  await choice(page, 'Media').click();
  await page.waitForFunction(() => /No room/.test(document.body.textContent ?? '') && !document.querySelector('.picked'));
  assert.match(await page.locator('.folder-choice', { hasText: 'Media' }).innerText(), /3 tubs/);

  const from = await box(page, '.folder-choice:has-text("Media") .folder-card');
  await choice(page, 'Media').click();
  await flight(page, 'start');
  near(await box(page, '.landing > *'), from);
  assert.equal(await page.locator('.landing .folder-sheets .mark').count(), 3);
  assert.match(await page.locator('.landing').innerText(), /4 tubs/);
  assert.equal(await page.locator('.gen-folder').evaluate((el) => getComputedStyle(el).visibility), 'hidden');
  await flight(page, 'end');
  near(await box(page, '.landing > *'), await box(page, '.gen-folder .folder-card'));
  await resume(page);
  await landed(page);
  assert.equal(await page.locator('.gen-folder').evaluate((el) => getComputedStyle(el).visibility), 'visible');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Media', 'the keyboard goes on from the folder');
  assert.equal(await page.locator('.tip:popover-open').count(), 0, 'no tip for what the popup uncovered');

  // The folder it is in is marked, and pressing it changes nothing.
  await fromMenu(page, '.gen-folder .menu > .btn', 'Move to another folder');
  assert.equal(await page.locator('.folder-choice [aria-current]').innerText(), 'Media');
  await choice(page, 'Media').click();
  await landed(page);
  await fromMenu(page, '.gen-folder .menu > .btn', 'Move to another folder');
  await page.locator('.folder-picker .btn', { hasText: 'Take out of folder' }).click();
  await page.waitForSelector('.no-folder');
  await landed(page);

  // The folder's own menu takes it out too.
  await page.locator('.no-folder').click();
  await choice(page, 'Media').click();
  await landed(page);
  await page.locator('.gen-folder .menu > .btn').click();
  await page.locator('.menu.open .menu-item', { hasText: 'Take out of folder' }).click();
  await page.waitForSelector('.no-folder');

  // From the tubs, onto a folder's card there.
  await page.goto(mock.url + '/#/tubs');
  await page.waitForSelector('.folder-tile');
  await page.waitForTimeout(600);
  await fromMenu(page, '.fleet .tile[data-tub="notes"] .menu > .btn', 'Move to folder');
  await choice(page, 'Play').click();
  await flight(page, 'end');
  near(await box(page, '.landing > *'), await box(page, '.folder-tile[data-folder="Play"]'));
  await resume(page);
  await landed(page);
  assert.match(await page.locator('.folder-tile[data-folder="Play"] .folder-sheets').evaluate((el) => String(el.childElementCount)), /3/);

  // Without motion it is simply there.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(mock.url + '/#/tub/notes/general');
  await page.waitForSelector('.gen-folder .folder-card');
  await fromMenu(page, '.gen-folder .menu > .btn', 'Move to another folder');
  await choice(page, 'Asleep').click();
  await page.waitForSelector('.gen-folder[data-in="Asleep"]');
  assert.equal(await page.locator('.landing').count(), 0);

  // Kept open, or with the tubs in a list, a folder is only its small icon: the card shrinks into that.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await context.addCookies([{ name: 'mock', value: 'folder-open', url: mock.url }]);
  for (const [view, row, glyph] of [
    ['cards', '.fleet .tile[data-tub="notes"]', '.folder-section[data-folder="Media"] .folder-glyph'],
    ['table', 'tr[data-tub="flashdeck"]', 'tr[data-tub="flashdeck"] .folder-glyph'],
  ] as const) {
    await page.evaluate((x) => localStorage.setItem('tubs.view', x), view);
    await page.goto(mock.url + '/#/tubs');
    await page.reload();
    await page.waitForSelector(row);
    await page.waitForTimeout(600);
    await fromMenu(page, `${row} .menu > .btn`, 'Move to folder');
    await choice(page, 'Media').click();
    await flight(page, 'end');
    near(await box(page, '.landing > *'), await box(page, glyph));
    await resume(page);
    await landed(page);
  }
  assert.deepEqual(errors, []);
  console.log('PASS', w, 'choosing a folder: refused, landed on a tub and among the tubs, current, out, kept open, in the list, without motion');
  await mock.close();
};
try {
  await Promise.all([run(1440, 900), run(390, 844)]);
} finally {
  await browser.close();
}
