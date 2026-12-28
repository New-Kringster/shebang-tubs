// Run with node test/ui/tub-mesh.ts. Exercise the dashboard and embedded
// connection editor together without changing any real head.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';
import { openSection } from './screens.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const hosted of [false, true]) {
    const base = hosted ? '/v1/mesh/hosted' : '/v1/mesh/head';
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors: Error[] = [];
    page.on('pageerror', e => errors.push(e));
    await page.context().addCookies([{ name: 'mock', value: hosted ? 'mesh-hosted' : 'mesh-own', url: mock.url }]);
    const writes: [string, unknown][] = [];
    const node: { network?: string; disabled?: boolean } = {};
    await page.route('**' + base + '/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() !== 'GET') {
        writes.push([path, req.postDataJSON()]);
        if (path.endsWith('/nodes/n3')) Object.assign(node, req.postDataJSON());
        return route.fulfill({ json: { ok: true } });
      }
      if (!path.endsWith('/hub')) return route.continue();
      const json = await (await route.fetch()).json();
      Object.assign(json.nodes.find((n: {id: string}) => n.id === 'n3'), node);
      await route.fulfill({ json });
    });
    await page.goto(mock.url + '/#/tub/notes');
    await openSection(page, 'mesh');
    await page.locator('.mesh-fold .mesh-membership [role=switch]:checked').waitFor();
    assert.equal(await page.locator('.peer-ports .incoming').evaluate(el => getComputedStyle(el).color), 'rgb(113, 188, 255)');
    await page.click('.tub-network .endpoint-trigger');
    await page.getByLabel('Search VLAN').fill('100.96.16');
    assert.equal(await page.locator('.tub-network .endpoint-list button').count(), 1);
    await page.locator('.tub-network .endpoint-list button').filter({ hasText: 'default' }).click();
    await page.click('.confirm-dialog .btn-primary');
    await page.waitForSelector('.tub-network .endpoint-trigger:has-text("default")');
    assert.deepEqual(writes.pop(), [base + '/nodes/n3', { network: 'default' }]);
    const unplug = page.getByRole('button', { name: 'Unplug', exact: true });
    await unplug.click();
    const confirm = page.getByRole('dialog', { name: /notes-tub.*default/ });
    await confirm.waitFor();
    assert.deepEqual(await confirm.locator('.link-end').allTextContents(), ['notes-tub', 'default']);
    assert(await confirm.getByRole('button', { name: 'Close' }).evaluate(el => el === document.activeElement));
    await page.keyboard.press('Escape');
    await confirm.waitFor({ state: 'detached' });
    assert.deepEqual(writes, []);
    await unplug.click();
    await confirm.getByRole('button', { name: 'Unplug', exact: true }).click();
    await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
    await page.waitForSelector('.tub-net-head button:has-text("Unplug")');
    assert.deepEqual(writes.splice(0), [
      [base + '/nodes/n3', { disabled: true }],
      [base + '/nodes/n3', { disabled: false }],
    ]);
    const frame = page.frameLocator('.tub-connection-dialog iframe');
    await page.click('.tub-peer');
    await frame.locator('.cable-add').first().click();
    await frame.getByLabel('Port or range').fill('8080');
    await frame.getByLabel('Save port').click();
    await frame.locator('.cable-editor').waitFor({ state: 'hidden' });
    assert.deepEqual(writes.pop(), [base + '/rules', { from: 'node:notes-tub', to: 'node:laptop', ports: ['8080/tcp'], bothWays: false }]);
    await frame.getByLabel('Close details').click();
    await page.click('.tub-connect');
    await frame.locator('.endpoint-trigger').last().click();
    await frame.locator('.endpoint-list button').filter({ hasText: 'nas' }).click();
    await frame.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.waitForSelector('.tub-connection-dialog', { state: 'detached' });
    assert.deepEqual(writes.pop(), [base + '/rules', { from: 'node:notes-tub', to: 'node:nas', ports: ['any'], bothWays: true }]);
    await page.click('.tub-connect');
    await frame.locator('dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForSelector('.tub-connection-dialog', { state: 'detached' });
    assert.deepEqual(writes, []);
    const toggle = page.getByRole('switch', { name: 'On the private network' });
    await toggle.click();
    await page.waitForSelector('.mesh-fold[open] .mesh-membership .switch:enabled:not(:checked)');
    await page.waitForSelector('.tub-network', { state: 'detached' });
    await page.waitForSelector('.mesh-fold[open] .mesh-membership .switch:enabled:not(:checked)');
    await toggle.click();
    await page.waitForSelector('.mesh-fold[open] .tub-network .endpoint-trigger');
    assert.ok(await toggle.isChecked());
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('PASS local and hosted tub VLAN, unplug, reconnect, edit ports, add and cancel');
} finally {
  await browser.close();
  await mock.close();
}
