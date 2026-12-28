// Deleting by hand: what hangs over the bin is the thing from the page, only
// letting go inside the bin deletes it, and a tub's bin stays shut until its
// name is typed. Run: node test/ui/bin.ts
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];

async function open(hash: string, o: { still?: boolean; phone?: boolean } = {}) {
  const ctx = await browser.newContext({ reducedMotion: o.still ? 'reduce' : 'no-preference', viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: 'mock', value: 'all', url: mock.url }]);
  const p = await ctx.newPage();
  p.setDefaultTimeout(9000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/status of 50\d/.test(m.text())) errors.push(m.text()); });
  const gone: string[] = [];
  let fails = false;
  let slow = 0;
  await p.route('**/v1/**', async (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback();
    gone.push(decodeURIComponent(new URL(r.request().url()).pathname));
    if (slow) await new Promise((done) => setTimeout(done, slow));
    return fails ? r.fulfill({ status: 500, json: { error: 'The disk is busy' } }) : r.fallback();
  });
  await p.goto(mock.url + '/' + hash);
  return { p, gone, fail: (on: boolean) => { fails = on; }, slow: (ms: number) => { slow = ms; } };
}
const piece = (p: Page) => p.locator('.bin-piece');
const middle = async (p: Page) => { const b = (await piece(p).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const popup = (p: Page) => p.locator('dialog[open]');
/** Takes hold of it and pulls it down. */
async function pull(p: Page, by: number, o: { steps?: number; wait?: number } = {}) {
  const at = await middle(p);
  await p.mouse.move(at.x, at.y);
  await p.mouse.down();
  await p.mouse.move(at.x, at.y + by, { steps: o.steps ?? 12 });
  if (o.wait !== 0) await p.waitForTimeout(o.wait ?? 600);
}
const settled = (p: Page) => p.waitForTimeout(1300);

try {
  for (const phone of [false, true]) {
    const { p, gone, fail } = await open('#/cdn', { phone });
    const card = p.locator('.folder-card[data-path="guide"]');
    await card.waitFor();
    const words = (await card.innerText()).replace(/\s+/g, ' ');
    await p.click('[aria-label="More for folder guide"]');
    await p.locator('.menu.open .danger').click();
    // The folder itself hangs there: same name, count, color and contents, and its place on the page is empty.
    await piece(p).waitFor();
    const was = (await card.boundingBox())!;
    assert.equal((await piece(p).innerText()).replace(/\s+/g, ' '), words);
    assert.equal(await piece(p).locator('.folder-sheets > *').count(), await card.locator('.folder-sheets > *').count());
    const paint = (sel: string) => p.locator(sel).evaluate((el) => getComputedStyle(el).backgroundImage);
    assert.equal(await paint('.bin-piece .folder-card-front'), await paint('.folder-card[data-path="guide"] .folder-card-front'));
    assert.equal(await card.evaluate((el) => getComputedStyle(el).visibility), 'hidden');
    await settled(p);
    const bin = (await p.locator('.bin-front').boundingBox())!;
    const hung = await middle(p);
    assert.ok(hung.y < bin.y && Math.abs(hung.x - bin.x - bin.width / 2) < 40, 'it hangs above the bin');

    // Pulled part of the way, or flicked, it springs back.
    await pull(p, 60);
    assert.equal(await p.locator('.bin-layer.armed').count(), 0);
    await p.mouse.up();
    await settled(p);
    await pull(p, 400, { steps: 1, wait: 0 });
    await p.mouse.up();
    await settled(p);
    // Over the bin and up again.
    await pull(p, 260);
    assert.equal(await p.locator('.bin-layer.armed').count(), 1);
    assert.ok((await middle(p)).y - hung.y < 200, 'the elastic holds it back');
    await p.mouse.move(hung.x, hung.y, { steps: 8 });
    await p.waitForTimeout(400);
    assert.equal(await p.locator('.bin-layer.armed').count(), 0);
    await p.mouse.up();
    await settled(p);
    // Off to the side of it, or let go somewhere else in one jump, before another frame is drawn.
    for (const far of [{ x: hung.x + 160, y: hung.y + 260 }, { x: hung.x, y: hung.y }]) {
      await pull(p, 260);
      await piece(p).evaluate((el, to) => {
        for (const type of ['pointermove', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, clientX: to.x, clientY: to.y }));
      }, far);
      await p.mouse.up();
      await settled(p);
    }
    assert.deepEqual(gone, []);

    // Closed, it goes back to its place.
    await p.keyboard.press('Escape');
    await p.locator('.bin-layer').waitFor({ state: 'detached' });
    assert.equal(await card.evaluate((el) => getComputedStyle(el).visibility), 'visible');
    assert.deepEqual(await card.boundingBox(), was);

    // It could not be deleted: it comes out again, and the popup says why.
    await p.click('[aria-label="More for folder guide"]');
    await p.locator('.menu.open .danger').click();
    await settled(p);
    fail(true);
    await pull(p, 260);
    await p.mouse.up();
    await popup(p).getByText('The disk is busy').waitFor();
    await settled(p);
    assert.ok((await middle(p)).y < bin.y + 10, 'it hangs there again');
    // Let go in the bin, it is deleted once.
    fail(false);
    gone.length = 0;
    await pull(p, 260);
    await p.mouse.up();
    await popup(p).waitFor({ state: 'detached' });
    await p.locator('.bin-layer').waitFor({ state: 'detached' });
    assert.deepEqual(gone, ['/v1/cdn/folders']);
    await p.context().close();
  }

  {
    // A tub: its own icon with its badge, and a lid that stays shut until the name is typed.
    const { p, gone } = await open('#/tub/notes');
    await p.locator('.sec-stage').first().waitFor();
    const mark = await p.locator('.hero .mark-btn > .mark').evaluate((el) => [el.querySelectorAll('*').length, getComputedStyle(el).backgroundImage]);
    await p.evaluate(() => { location.hash = location.hash.replace(/(#\/tub\/[^/]+).*/, '$1/away'); });
    await p.locator('[data-section=away] .btn', { hasText: 'Delete' }).click();
    await settled(p);
    assert.deepEqual(await piece(p).locator(':scope > .mark').evaluate((el) => [el.querySelectorAll('*').length, getComputedStyle(el).backgroundImage]), mark);
    const lid = (await p.locator('.bin-lid').boundingBox())!;
    await pull(p, 300);
    assert.ok((await middle(p)).y < lid.y + 12, 'the lid stops it');
    await p.mouse.up();
    assert.equal(await popup(p).locator('input').evaluate((el) => el === document.activeElement), true);
    assert.deepEqual(gone, []);
    await popup(p).locator('input').fill('notes');
    await settled(p);
    await pull(p, 260);
    await p.mouse.up();
    await p.waitForFunction(() => location.hash === '#/tubs');
    assert.deepEqual(gone, ['/v1/tubs/notes']);
    await p.context().close();
  }

  for (const leave of [false, true]) {
    // Closed while it is being deleted: that goes on, once, and the page of the tub is left if it is still open.
    const { p, gone, slow } = await open('#/tub/notes');
    await p.locator('.sec-stage').first().waitFor();
    await p.evaluate(() => { location.hash = location.hash.replace(/(#\/tub\/[^/]+).*/, '$1/away'); });
    await p.locator('[data-section=away] .btn', { hasText: 'Delete' }).click();
    const box = p.getByRole('dialog', { name: 'Delete notes' });
    assert.match(await box.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? ''), /permanently deletes/);
    assert.equal(await box.locator('input').evaluate((el) => el === document.activeElement), true);
    await box.locator('input').fill('notes');
    slow(1500);
    await box.locator('input').press('Enter');
    assert.equal(await box.locator('input').getAttribute('readonly'), '');
    await box.locator('input').press('Enter');
    await p.waitForTimeout(150);
    await p.keyboard.press('Escape');
    await popup(p).waitFor({ state: 'detached' });
    await p.locator('.bin-layer').waitFor({ state: 'detached' });
    if (leave) await p.evaluate(() => { location.hash = '#/cdn'; });
    await p.waitForTimeout(2200);
    assert.deepEqual(gone, ['/v1/tubs/notes']);
    assert.equal(await p.evaluate(() => location.hash), leave ? '#/cdn' : '#/tubs');
    await p.context().close();
  }

  {
    // Deleted, but the list could not be read again: said, not offered a second time.
    const { p, gone } = await open('#/cdn');
    await p.locator('.cdn-item .menu > .btn').first().click();
    await p.locator('.menu.open .danger').click();
    await settled(p);
    await p.route('**/v1/cdn', (r) => r.fulfill({ status: 500, json: { error: 'No answer' } }));
    await popup(p).getByRole('button', { name: 'Delete', exact: true }).click();
    await popup(p).waitFor({ state: 'detached' });
    assert.equal(gone.length, 1);
    await p.context().close();
  }

  {
    // The button does the same, for a file, and with less motion nothing flies or swings.
    const { p, gone } = await open('#/cdn', { still: true });
    await p.locator('.cdn-item .menu > .btn').first().click();
    await p.locator('.menu.open .danger').click();
    await p.waitForTimeout(900); // the popup's own entrance, and slow first frames
    const at = await middle(p);
    await p.waitForTimeout(500);
    assert.deepEqual(await middle(p), at);
    await popup(p).getByRole('button', { name: 'Delete', exact: true }).click();
    await popup(p).waitFor({ state: 'detached' });
    assert.equal(gone.length, 1);
    await p.context().close();
  }

  {
    // A folder on the tubs page.
    const { p, gone } = await open('#/tubs');
    const tile = p.locator('.folder-tile[data-folder="Media"]');
    await tile.locator('.menu > .btn').click();
    await p.locator('.menu.open .danger').click();
    await settled(p);
    assert.match(await piece(p).innerText(), /^Media/);
    assert.match(await popup(p).innerText(), /Its tubs stay\./);
    await pull(p, 260);
    await p.mouse.up();
    await popup(p).waitFor({ state: 'detached' });
    assert.deepEqual(gone, ['/v1/groups/Media']);
    await p.context().close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS bin: the thing itself, elastic, let go to delete, shut lid, failure, button, less motion');
} finally { await browser.close(); await mock.close(); }
process.exit(0);
