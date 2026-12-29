// The aquarium always shows on the sign-in screen. Behind the dashboard it is
// off until someone turns it on in Settings, and this browser remembers. Off,
// it doesn't draw.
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

    /** Whether the sign-in screen shows it moving, for someone signed out in this browser. */
    const atDoor = async () => {
      const door = await ctx.newPage();
      await door.route('**/v1/session', (r) => r.fulfill({ status: 401, json: { error: 'Sign in' } }));
      await door.goto(mock.url + '/');
      await door.waitForSelector('body.at-door');
      const shown = await door.locator('#sea').isVisible() && await door.evaluate(LOOK);
      await door.close();
      return shown;
    };

    assert.equal(await atDoor(), true, 'on the sign-in screen before anyone uses the switch');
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
    assert.equal(await atDoor(), true, 'on the sign-in screen with the switch on');

    await p.goto(mock.url + '/#/settings/general');
    await sw.click();
    assert.equal(await sea.isVisible(), false, 'gone at once');
    assert.equal(await p.evaluate(LOOK), false, 'stops drawing');
    await p.reload();
    await sw.waitFor();
    assert.equal(await sw.isChecked(), false);
    assert.equal(await sea.isVisible(), false);
    assert.equal(await atDoor(), true, 'on the sign-in screen with the switch off');

    // Signing in swaps the page without a reload: there at the door, gone behind it.
    let signedIn = false;
    await p.route('**/v1/session', (r) => {
      if (r.request().method() === 'POST') { signedIn = true; return r.fulfill({ json: {} }); }
      return signedIn ? r.fallback() : r.fulfill({ status: 401, json: { error: 'Sign in' } });
    });
    await p.reload();
    await p.waitForSelector('body.at-door');
    assert.equal(await sea.isVisible(), true);
    const local = p.getByRole('button', { name: 'Use a local account instead' });
    if (await local.count()) await local.click();
    await p.getByLabel('Username').fill('braven');
    await p.getByLabel('Password').fill('password');
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await sw.waitFor();
    assert.equal(await sea.isVisible(), false, 'gone after signing in');
    assert.equal(await p.evaluate(LOOK), false, 'stops drawing after signing in');
    console.log('PASS', width, 'Aquarium switch');
    await ctx.close();
  }));
} finally { await browser.close(); await mock.close(); }
