import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';
import assert from 'node:assert/strict';
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1024 }, reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.context().addCookies([{ name: 'mock', value: 'mesh-hosted', url: mock.url }]);
  await page.goto(mock.url + '/#/mesh');
  const frame = page.frameLocator('iframe.mesh-editor');
  const end = frame.locator('.tunnel-body');
  await end.waitFor();
  for (const name of ['default', 'node:laptop']) {
    const start = frame.locator('[data-handle="' + name + '"]').last();
    const a = await start.boundingBox(),
      b = await end.boundingBox();
    assert(a && b);
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 });
    await page.mouse.up();
    assert.deepEqual(errors, []);
    await frame.getByText('Connect to Studio link').waitFor();
    await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await end.click();
  await frame.getByText('workstation', { exact: true }).waitFor();
  await frame.getByRole('button', { name: 'Close', exact: true }).click();
  await frame.getByRole('button', { name: 'Tunnel', exact: true }).click();
  await frame.getByText('I have a code').click();
  await frame.getByLabel('Connect code').fill('TEST');
  assert.deepEqual(errors, []);
  console.log('VLAN and device cables, tunnel inspector and code entry passed');
} finally {
  await browser.close();
  await mock.close();
}
