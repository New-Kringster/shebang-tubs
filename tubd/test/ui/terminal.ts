// A terminal whose files didn't arrive the first time, as over a connection
// that drops, against the stand-in tubd: the next one opens.
//   node test/ui/terminal.ts
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const lost of ['xterm.css', 'xterm.mjs']) {
    const p = await (await browser.newContext()).newPage();
    p.setDefaultTimeout(8000);
    await p.goto(mock.url + '/#/tub/notes');
    const dialog = p.locator('.term-dialog');
    const open = async () => {
      await p.locator('.glance-svcs li').first().hover();
      await p.locator('.glance-svcs li').first().getByRole('button', { name: /terminal/i }).click();
      await dialog.waitFor();
    };
    const gone = p.waitForEvent('requestfailed', (r) => r.url().endsWith(lost));
    await p.route('**/' + lost, (r) => r.abort());
    await open();
    await gone;
    assert.equal(await dialog.locator('.xterm').count(), 0, lost + ' is missing');
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'detached' });
    await p.unroute('**/' + lost);
    await open();
    await dialog.getByText('Connected to').waitFor();
    assert.equal(await dialog.locator('.xterm-helper-textarea').evaluate((e) => getComputedStyle(e).position), 'absolute', 'it has its styles');
    console.log('ok   a terminal opens after ' + lost + ' was lost once');
    await p.context().close();
  }
} finally {
  await browser.close();
  mock.close();
}
