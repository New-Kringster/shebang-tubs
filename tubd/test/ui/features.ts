// Turning CDN & Functions off and on in the real dashboard: what it asks, what leaves the sidebar, and its page meanwhile.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];
try {
  const open = async (hash: string, mode = '') => {
    const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 860 } });
    if (mode) await context.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(mock.url + '/' + hash);
    return page;
  };
  const inRail = (p: Awaited<ReturnType<typeof open>>) => p.locator('.rail [data-nav=cdn]').isVisible();
  const searched = async (p: Awaited<ReturnType<typeof open>>) => {
    await p.click('#goto');
    await p.fill('.goto input', 'functions');
    const labels = await p.locator('.goto-label').allTextContents();
    await p.locator('dialog.goto').evaluate((d) => (d as HTMLDialogElement).close());
    return labels.includes('CDN & Functions');
  };

  const page = await open('#/settings/features');
  const sw = page.locator('.features .switch');
  await sw.waitFor();
  assert.ok(await inRail(page) && await searched(page));

  // It asks, and closing the question leaves everything as it was.
  await sw.click();
  assert.match(await page.locator('.confirm-dialog').innerText(), /CDN & Functions[\s\S]*6 links will stop working/);
  await page.keyboard.press('Escape');
  await page.locator('.confirm-dialog').waitFor({ state: 'detached' });
  assert.ok(await sw.isChecked());
  assert.ok(await inRail(page));

  await sw.click();
  await page.locator('.confirm-dialog .btn-danger').click();
  await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('.features .switch')?.checked);
  assert.equal(await inRail(page), false, 'its page leaves the sidebar');
  assert.equal(await searched(page), false, 'and the search');

  // Its old address says it is off, and offers to turn it on.
  await page.evaluate(() => { location.hash = '#/cdn'; });
  await page.locator('.cdn-off h1:text("is off")').waitFor();
  await page.locator('.cdn-off .btn').click();
  await page.locator('.cdn-item').first().waitFor();
  assert.ok(await inRail(page) && await searched(page));

  // After a reload the sidebar is right from the first draw.
  const off = await open('#/tubs', 'cdn-off');
  await off.locator('.rail [data-nav=tubs]').waitFor();
  assert.equal(await inRail(off), false);

  // It should be on and isn't: the row and the page say why, and it stays in the sidebar.
  const failed = await open('#/settings/features', 'cdn-failed');
  await failed.locator('.features :text("Port 7072 is already in use.")').waitFor();
  await failed.locator('.features .btn:has-text("Try again")').click();
  await failed.locator('.features .btn:has-text("Try again"):not([disabled])').waitFor();
  assert.ok(await inRail(failed));
  await failed.click('.rail [data-nav=cdn]');
  await failed.locator('.cdn-off h1:text("isn’t running")').waitFor();
  await failed.locator('.cdn-off .btn:has-text("Try again")').click();
  await failed.locator('.cdn-off .form-error:has-text("didn’t start")').waitFor();
  assert.ok(await failed.locator('.cdn-off .btn').isEnabled());

  // Turned off and on in another window: this one follows, on whichever page it is.
  const [here, there, library] = await Promise.all([open('#/tubs', 'cdn-shared'), open('#/settings/features', 'cdn-shared'), open('#/cdn', 'cdn-shared')]);
  await library.locator('.cdn-item').first().waitFor();
  await here.locator('.rail [data-nav=cdn]').waitFor();
  const elsewhere = (on: boolean) => there.evaluate((on) => fetch('/v1/modules/cdn', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' }, body: JSON.stringify({ on }) }).then((r) => r.status), on);
  await there.locator('.features .switch').waitFor();
  assert.equal(await elsewhere(false), 200);
  await Promise.all([
    here.locator('.rail [data-nav=cdn]').waitFor({ state: 'hidden' }),
    there.waitForFunction(() => !document.querySelector<HTMLInputElement>('.features .switch')?.checked),
    library.locator('.cdn-off h1:text("is off")').waitFor(),
  ]);
  await elsewhere(true);
  await Promise.all([
    here.locator('.rail [data-nav=cdn]').waitFor(),
    there.waitForFunction(() => document.querySelector<HTMLInputElement>('.features .switch')?.checked),
    library.locator('.cdn-item').first().waitFor(),
  ]);

  // An answer that comes late leaves the page the reader moved on to alone.
  const late = await open('#/tubs', 'cdn-off-late');
  await late.locator('.rail [data-nav=tubs]').waitFor();
  const asked = late.waitForRequest((r) => r.url().endsWith('/v1/modules'));
  await late.evaluate(() => { location.hash = '#/cdn'; });
  await asked;
  await late.evaluate(() => { location.hash = '#/settings/general'; });
  await late.waitForTimeout(1600);
  assert.equal(await late.locator('.cdn-off').count(), 0);

  // A choice that can't be saved says so, and the switch goes back.
  const full = await open('#/settings/features', 'cdn-unsaved');
  await full.locator('.features .switch').click();
  await full.locator('.confirm-dialog .btn-danger').click();
  await full.locator('.confirm-dialog :text("No space left")').waitFor();
  await full.keyboard.press('Escape');
  assert.ok(await full.locator('.features .switch').isChecked());
  const fullOff = await open('#/settings/features', 'cdn-off-unsaved');
  await fullOff.locator('.features .switch').click();
  await fullOff.locator('.toast:has-text("No space left")').waitFor();
  assert.equal(await fullOff.locator('.features .switch').isChecked(), false);
  assert.deepEqual(errors, []);
  console.log('Features turn off and on, and their pages follow');
} finally {
  await browser.close();
  await mock.close();
}
