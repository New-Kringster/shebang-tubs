// A tub's Automation page: a switch stays as it was pressed, goes back when the
// change is refused, and a run's popup steps through the ones around it.
//
//   node test/ui/automation.ts
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const width of [390, 1440]) {
    const p = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    p.setDefaultTimeout(7000);
    await p.goto(`${mock.url}/#/tub/notes/previews`);
    await p.waitForSelector('.task-why');
    for (const name of ['Deploy each push', 'Roll back failed deploys']) {
      const sw = p.getByRole('switch', { name });
      for (const on of [false, true, false, true]) {
        const saved = p.waitForResponse((r) => r.url().endsWith('/source/settings'));
        await sw.click();
        await saved;
        // Long enough for the page to have read the tub again and drawn it.
        await p.waitForTimeout(500);
        assert.equal(await sw.isChecked(), on, `${name} at ${width}`);
        assert.equal(await sw.isEnabled(), true);
        assert.equal(await sw.evaluate((e) => e === document.activeElement), true, 'the switch keeps the keyboard');
      }
    }
    await p.route('**/source/settings', (route) => route.fulfill({ status: 409, json: { error: 'notes is busy' } }));
    const push = p.getByRole('switch', { name: 'Deploy each push' });
    await push.click();
    await p.waitForTimeout(500);
    assert.equal(await push.isChecked(), true, 'a refused change goes back');

    await p.locator('.task-why').click();
    const said = p.locator('dialog[open] .task-run-how b');
    assert.equal(await said.innerText(), 'Failed with exit code 1');
    await p.getByRole('button', { name: 'Newer' }).click({ force: true });
    assert.equal(await said.innerText(), 'Failed with exit code 1', 'nothing is newer than the last run');
    await p.getByRole('button', { name: 'Older' }).click();
    assert.equal(await said.innerText(), 'Worked');
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    console.log('PASS', width, 'switches and runs');
    await p.close();
  }
} finally {
  await browser.close();
  await mock.close();
}
