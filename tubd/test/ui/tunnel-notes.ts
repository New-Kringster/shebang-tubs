import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';
import assert from 'node:assert/strict';
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const mode of ['mesh-private', 'mesh-hosted']) {
    const page = await browser.newPage({ viewport: { width: 1460, height: 980 } });
    page.setDefaultTimeout(6000);
    await page.context().addCookies([{ name: 'mock', value: mode, url: mock.url }]);
    const saved: string[] = [];
    await page.route(
      '**/v1/mesh/' + (mode === 'mesh-private' ? 'head' : 'hosted') + '/tunnels/t-studio/instructions',
      async (route) => {
        assert.equal(route.request().method(), 'PUT');
        saved.push(route.request().postDataJSON().markdown);
        await route.fulfill({ json: { id: 't-studio' } });
      },
    );
    await page.goto(mock.url + '/#/fleet/network');
    const frame = page.frameLocator('iframe.mesh-editor');
    await frame.locator('.tunnel-body').click();
    await frame.getByText('View instructions').click();
    assert.match(await frame.locator('pre.tunnel-note').innerText(), /SSH/);
    const file = frame.locator('input[type=file]');
    await file.setInputFiles({ name: 'big.md', mimeType: 'text/markdown', buffer: Buffer.alloc(16385) });
    await frame.getByText(/Choose a .md/).waitFor();
    await file.setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Example') });
    const area = frame.locator('textarea');
    await frame.getByText('9 / 16,384 bytes').waitFor();
    assert.equal(await area.inputValue(), '# Example');
    await area.fill('# Edited');
    await frame.getByLabel('Tunnel instructions').getByRole('button', { name: 'Save' }).click();
    await area.waitFor({ state: 'detached' });
    assert.deepEqual(saved, ['# Edited']);
    await page.close();
  }
  console.log('Private and hosted Markdown upload, size limits, edits and save passed.');
} finally {
  await browser.close();
  await mock.close();
}
