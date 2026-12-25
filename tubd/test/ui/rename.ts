// Run with node test/ui/rename.ts. Renaming the instance: the popup is only the
// address, with the name editable in it. Every write is answered here.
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
    const sent: unknown[] = [];
    let refuse = false;
    await page.route('**/v1/instance', (r) => {
      if (r.request().method() !== 'PUT') return r.fallback();
      sent.push(r.request().postDataJSON());
      return refuse ? r.fulfill({ status: 409, json: { error: 'taken.ocrelo.com is taken.' } }) : r.fulfill({ json: {} });
    });
    await page.goto(mock.url + '/#/settings/public');
    const open = async () => {
      await page.getByRole('button', { name: 'Rename' }).click();
      return page.locator('.rename-dialog input');
    };
    const popup = page.locator('.rename-dialog');
    const gone = () => popup.waitFor({ state: 'detached' });

    // Ready to type at the end of the name, with the domain beside it.
    let input = await open();
    assert.equal(await input.inputValue(), 'tub');
    assert.equal(await popup.innerText(), '.ocrelo.com\nSave');
    await page.keyboard.type(' Two');
    assert.equal(await input.inputValue(), 'tub-two');

    // Escape, or a press outside, changes nothing. So does Enter on the same name.
    await page.keyboard.press('Escape');
    await gone();
    await open();
    await page.mouse.click(8, 8);
    await gone();
    await open();
    await page.keyboard.press('Enter');
    await gone();
    assert.deepEqual(sent, []);

    // A drag that starts in the field and ends outside keeps it open.
    input = await open();
    const box = (await input.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(8, 8);
    await page.mouse.up();
    assert.equal(await popup.count(), 1);

    // A refused name says why and stays to be changed.
    refuse = true;
    await input.fill('taken');
    await page.keyboard.press('Enter');
    await popup.getByText('taken.ocrelo.com is taken.').waitFor();
    assert.equal(await input.inputValue(), 'taken');
    await input.fill('a-much-longer-name-than-most-people-would-ever-choose-to-type');
    const field = (await popup.locator('.rename-field').boundingBox())!;
    assert.ok(field.x >= 0 && field.x + field.width <= width, `the field fits ${width}`);
    refuse = false;
    await input.fill('harbour');
    await page.keyboard.press('Enter');
    await gone();
    assert.deepEqual(sent, [{ name: 'taken' }, { name: 'harbour' }]);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS ${width} Rename`);
  }
} finally {
  await browser.close();
  await mock.close();
}
