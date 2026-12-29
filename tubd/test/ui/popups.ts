// Run with node test/ui/popups.ts. How every popup closes: Escape, a press
// outside, a warning before typed words are lost, and one-time words held open.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const width of [320, 390, 1440]) {
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width, height: 850 } });
    page.setDefaultTimeout(9000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(mock.url + '/#/settings/keys');
    const popup = page.locator('dialog.popup');
    const gone = () => popup.waitFor({ state: 'detached' });
    const outside = () => page.mouse.click(6, 6);
    const open = async () => {
      await page.locator('.key-add').click();
      await popup.locator('.keys-form').waitFor();
    };

    // No X or Cancel to see, and the first field is ready to type in.
    await open();
    assert.equal(await popup.getByRole('button', { name: 'Cancel' }).count(), 0);
    assert.equal(await popup.locator('.popup-close').evaluate((el) => getComputedStyle(el).opacity), '0');
    assert.ok(await popup.locator('input').first().evaluate((el) => el === document.activeElement));
    const box = (await popup.boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= width, `the popup fits ${width}`);
    assert.ok(await popup.evaluate((el) => el.scrollWidth <= el.clientWidth), `nothing runs off the side at ${width}`);

    // The keyboard still finds a close button.
    await page.keyboard.press('Shift+Tab');
    const close = popup.locator('.popup-close');
    assert.ok(await close.evaluate((el) => el === document.activeElement && getComputedStyle(el).opacity === '1'));
    await page.keyboard.press('Enter');
    await gone();

    // Nothing typed: one press outside closes it, and so does Escape.
    await open();
    await outside();
    await gone();
    await open();
    await page.keyboard.press('Escape');
    await gone();

    // Something typed: the first press says so, the second closes.
    await open();
    await page.keyboard.type('OPENAI');
    await outside();
    await popup.getByText('Press again to discard').waitFor();
    await page.keyboard.type('_KEY');
    assert.equal(await popup.locator('.popup-note').innerText(), '');
    await outside();
    await outside();
    await gone();

    // A press that starts inside and ends outside does not close it.
    await open();
    const input = (await popup.locator('input').first().boundingBox())!;
    await page.mouse.move(input.x + 20, input.y + 20);
    await page.mouse.down();
    await page.mouse.move(6, 6);
    await page.mouse.up();
    assert.equal(await popup.count(), 1);

    // Held open, as a one-time secret is.
    await popup.evaluate((el) => { el.dataset.hold = 'Press Done to close.'; });
    await outside();
    await outside();
    await popup.getByText('Press Done to close.').waitFor();
    await page.keyboard.press('Escape');
    await gone();

    // The network editor's popups follow the same rules.
    await page.goto(mock.url + '/#/fleet/network');
    const frame = page.frameLocator('iframe.mesh-editor');
    const inner = frame.locator('dialog.dialog');
    // Measured at each press: on a phone the page scrolls to show the popup whole.
    const beside = async () => {
      const area = (await page.locator('iframe.mesh-editor').boundingBox())!;
      await page.mouse.click(area.x + area.width / 2, area.y + 8);
    };
    await frame.getByRole('button', { name: 'New VLAN', exact: true }).click();
    await inner.getByLabel('Name').fill('lab');
    await beside();
    await inner.getByText('Press again to discard').waitFor();
    await beside();
    await inner.waitFor({ state: 'detached' });

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('PASS popups close by Escape or a press outside, warn before losing words, and hold one-time words');
} finally {
  await browser.close();
  await mock.close();
}
