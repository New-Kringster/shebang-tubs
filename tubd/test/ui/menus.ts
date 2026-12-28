// A "more" menu opens whole wherever its button is, follows it, and goes when the button does.
import { chromium, type Page } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
/** Every item can be pressed where it is drawn, inside the window and clear of the bottom navigation. */
const whole = (page: Page): Promise<string[]> => page.evaluate(() => {
  const list = document.querySelector<HTMLElement>('.menu.open .menu-list')!;
  list.getAnimations().forEach((a) => a.finish());
  if (list.scrollHeight > list.clientHeight + 1) list.scrollTop = 0;
  const box = list.getBoundingClientRect();
  const out = box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight ? ['outside the window'] : [];
  return out.concat([...list.querySelectorAll<HTMLElement>('.menu-item')].filter((x) => {
    const r = x.getBoundingClientRect();
    if (!r.width || r.bottom > box.bottom) return false; // hidden, or a scroll away in a long menu
    return ![0.05, 0.5, 0.95].every((at) => x.contains(document.elementFromPoint(r.left + r.width * at, r.top + r.height / 2)));
  }).map((x) => x.textContent ?? ''));
});
/** Whether the list is right by its button, above or below. */
const beside = (page: Page): Promise<boolean> => page.evaluate(() => {
  document.querySelector('.menu.open .menu-list')!.getAnimations().forEach((x) => x.finish());
  const list = document.querySelector('.menu.open .menu-list')!.getBoundingClientRect(), b = document.querySelector('.menu.open')!.getBoundingClientRect();
  return Math.abs((list.top > b.top ? list.top - b.bottom : b.top - list.bottom) - 6) < 1.1;
});
const run = async (w: number, height: number): Promise<void> => {
  const mock = await startMock();
  const page = await browser.newPage({ viewport: { width: w, height } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => localStorage.setItem('tubs.view', 'table'));
  await page.goto(mock.url + '/#/tubs');
  await page.waitForSelector('.tub-table tbody tr');
  await page.waitForTimeout(500);
  const rows = page.locator('.tub-table tbody tr .menu > .btn');
  const count = await rows.count();
  assert.ok(count > 3);
  // In a list that scrolls sideways, from the first row to the last.
  for (let i = 0; i < count; i++) {
    await rows.nth(i).click();
    await page.waitForSelector('.menu.open .menu-item:visible');
    assert.deepEqual(await whole(page), [], `row ${i} at ${w}`);
    assert.ok(await beside(page));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.menu.open, .menu-list:popover-open').count(), 0);
  }
  // It stays by its button as the page moves, and goes once the button has.
  await page.evaluate(() => { document.body.style.paddingBottom = '2000px'; scrollTo(0, 0); });
  await rows.first().click();
  await page.evaluate(() => scrollBy(0, 40));
  await page.waitForTimeout(150);
  assert.ok(await beside(page));
  await page.evaluate(() => scrollBy(0, 1500));
  await page.waitForFunction(() => !document.querySelector('.menu.open, .menu-list:popover-open'));
  if (w < 600) {
    await page.evaluate(() => scrollTo(0, 0));
    await rows.first().click();
    await page.locator('.tub-table-wrap').evaluate((el) => { el.scrollLeft = 0; });
    await page.waitForFunction(() => !document.querySelector('.menu.open'));
  }
  // Inside a popup, and by keyboard.
  await page.addInitScript(() => localStorage.setItem('tubs.view', 'cards'));
  await page.reload();
  await page.locator('.folder-tile .folder-card-name').first().click();
  await page.waitForFunction(() => document.querySelector('.folder-tiles .tile .menu') && !document.querySelector('.dealing'));
  const inside = page.locator('.folder-tiles .tile .menu > .btn').last();
  await inside.focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('.menu.open .menu-item:focus');
  assert.deepEqual(await whole(page), [], `in a popup at ${w}`);
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.menu.open .menu-item')].filter((x) => x.getClientRects().length).indexOf(document.activeElement!)), 1);
  assert.deepEqual(errors, []);
  console.log('PASS', w, 'menus: whole in a list and a popup, follow their button, close with it, keyboard');
  await mock.close();
};
try {
  await Promise.all([run(1440, 900), run(390, 844)]);
} finally {
  await browser.close();
}
