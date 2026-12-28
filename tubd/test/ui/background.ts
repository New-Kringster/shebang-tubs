// The aquarium's switch in Settings: off hides it on every page and on the
// sign-in screen, stops it drawing, and is remembered by this browser.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
/** Two looks at the canvas, far enough apart for several frames. */
const LOOK = `(async () => {
  const c = document.getElementById('sea');
  const look = () => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.join();
  const a = look();
  await new Promise((r) => setTimeout(r, 600));
  return a !== look();
})()`;
try {
  await Promise.all([390, 1440].map(async (width) => {
    const ctx = await browser.newContext({ viewport: { width, height: 700 } });
    const p = await ctx.newPage();
    p.setDefaultTimeout(10_000);
    const sea = p.locator('#sea');
    const sw = p.getByRole('switch', { name: 'Show aquarium' });

    await p.goto(mock.url + '/#/settings/general');
    await sw.waitFor();
    assert.equal(await sw.isChecked(), true, 'on until someone turns it off');
    assert.equal(await sea.isVisible(), true);
    assert.equal(await p.evaluate(LOOK), true, 'moving while it shows');

    await sw.click();
    assert.equal(await sea.isVisible(), false, 'gone at once');
    assert.equal(await p.evaluate(LOOK), false, 'not drawn while it is off');

    await p.reload();
    await sw.waitFor();
    assert.equal(await sw.isChecked(), false, 'remembered');
    assert.equal(await sea.isVisible(), false);
    await p.goto(mock.url + '/#/tubs');
    await p.waitForSelector('.tile');
    assert.equal(await sea.isVisible(), false, 'off on other pages');

    const door = await ctx.newPage();
    await door.route('**/v1/session', (r) => r.fulfill({ status: 401, json: { error: 'Sign in' } }));
    await door.goto(mock.url + '/');
    await door.waitForSelector('body.at-door');
    assert.equal(await door.locator('#sea').isVisible(), false, 'off on the sign-in screen');
    await door.close();

    await p.goto(mock.url + '/#/settings/general');
    await sw.click();
    assert.equal(await sea.isVisible(), true, 'back at once');
    assert.equal(await p.evaluate(LOOK), true, 'moving again');
    await p.reload();
    await sw.waitFor();
    assert.equal(await sw.isChecked(), true);
    console.log('PASS', width, 'Aquarium switch');
    await ctx.close();
  }));
} finally { await browser.close(); await mock.close(); }
