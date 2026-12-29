// The aquarium's switch in Settings: off until someone turns it on. On shows it
// on the pages that have it and on the sign-in screen, and this browser
// remembers. Off, it doesn't draw.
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

    /** Whether the sign-in screen shows it, for someone signed out in this browser. */
    const atDoor = async () => {
      const door = await ctx.newPage();
      await door.route('**/v1/session', (r) => r.fulfill({ status: 401, json: { error: 'Sign in' } }));
      await door.goto(mock.url + '/');
      await door.waitForSelector('body.at-door');
      const shown = await door.locator('#sea').isVisible();
      await door.close();
      return shown;
    };

    assert.equal(await atDoor(), false, 'off on the sign-in screen until someone turns it on');
    await p.goto(mock.url + '/#/settings/general');
    await sw.waitFor();
    assert.equal(await sw.isChecked(), false, 'off until someone turns it on');
    assert.equal(await sea.isVisible(), false);
    assert.equal(await p.evaluate(LOOK), false, 'not drawn while it is off');

    await sw.click();
    assert.equal(await sea.isVisible(), true, 'there at once');
    assert.equal(await p.evaluate(LOOK), true, 'moving while it shows');

    await p.reload();
    await sw.waitFor();
    assert.equal(await sw.isChecked(), true, 'remembered');
    assert.equal(await p.evaluate(LOOK), true, 'moving after a reload');
    await p.goto(mock.url + '/#/tubs');
    await p.waitForSelector('.tile');
    assert.equal(await sea.isVisible(), true, 'on other pages too');
    assert.equal(await atDoor(), true, 'on the sign-in screen too');

    await p.goto(mock.url + '/#/settings/general');
    await sw.click();
    assert.equal(await sea.isVisible(), false, 'gone at once');
    assert.equal(await p.evaluate(LOOK), false, 'stops drawing');
    await p.reload();
    await sw.waitFor();
    assert.equal(await sw.isChecked(), false);
    assert.equal(await sea.isVisible(), false);
    console.log('PASS', width, 'Aquarium switch');
    await ctx.close();
  }));
} finally { await browser.close(); await mock.close(); }
