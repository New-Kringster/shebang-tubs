// Exercise all three setup choices without modifying a real network.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors: Error[] = [];
  page.on('pageerror', e => errors.push(e));
  await page.context().addCookies([{ name: 'mock', value: 'mesh-off', url: mock.url }]);
  await page.goto(mock.url + '/#/settings/mesh');
  const setup = async (name: string) => {
    // Set up once already, its row opens the popup that changes where it runs.
    await page.locator(':is(.mesh-setup-open, .mesh-current)').waitFor();
    if (await page.locator('.mesh-setup-open').count()) await page.locator('.mesh-setup-open').click();
    else {
      await page.locator('.mesh-current .svc-name').click();
      await page.locator('.mesh-configure').click();
    }
    await page.locator('.mesh-heads .kind').filter({ hasText: name }).click();
  };
  const disable = async () => {
    await page.locator('.mesh-settings .switch').click();
    await page.getByRole('button', { name: 'Turn off', exact: true }).click();
    await page.locator('.mesh-current .switch:not(:checked):enabled').waitFor();
  };
  // The limit is in the popup the row opens, with where the mesh runs.
  const details = async (n: string) => {
    await page.locator('.mesh-current .svc-name').click();
    await page.locator('.mesh-capacity', { hasText: n }).waitFor();
  };
  const save = page.locator('.mesh-head-form button[type=submit]');
  const limit = page.getByLabel('Maximum devices');
  await setup('This machine');
  await page.locator('.mesh-heads [data-kind=shebang] .picture').waitFor();
  for (const width of [390, 561, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    // Read both boxes in one frame, even while the dialog is animating.
    assert.ok(await limit.evaluate(field => {
      const a = document.querySelector('.mesh-heads')!.getBoundingClientRect();
      const b = field.closest('.field')!.getBoundingClientRect();
      // The fields are a column in the middle of the pictures.
      return b.x >= a.x && Math.abs(a.x + a.width / 2 - b.x - b.width / 2) < 1;
    }));
  }
  await page.getByLabel('Head address').fill('mesh.example.net');
  await limit.fill('12');
  await save.click();
  await page.getByText('Hosts your private network').waitFor();
  await details('12');
  await page.locator('.mesh-configure').click();
  await limit.fill('10');
  await save.click();
  await details('10');
  await page.keyboard.press('Escape');
  assert.doesNotMatch(await page.locator('.mesh-settings').innerText(), /Join codes|Your tubs on the mesh|Rules|Networks/);
  await page.goto(mock.url + '/#/tubs');
  await page.locator('.core-group .group-open').click();
  await page.getByText('Tubs Mesh', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.goto(mock.url + '/#/settings/mesh');
  await disable();
  await setup('Another Tubs');
  await page.locator('.mesh-head-form summary').click();
  await page.getByLabel('Head address').fill('https://remote.example.net');
  await page.getByLabel('Join code').fill('XXXX-XXXX-XXXX');
  await save.click();
  await page.locator('.mesh-current', { hasText: 'remote.example.net' }).waitFor();
  await disable();
  await setup('Shebang');
  await save.click();
  await page.locator('.mesh-current', { hasText: 'Shebang MESH' }).waitFor();
  await page.locator('.mesh-current img[src="/brands/shebang.svg"]').waitFor();
  await page.locator('.mesh-settings a[href="#/mesh"]').click();
  const editor = page.frameLocator('.mesh-editor');
  await editor.getByText('4 slots left').waitFor();
  await page.locator('a[href="#/mesh/devices"]').click();
  await editor.getByRole('radio', { name: 'Tubs', exact: true }).click();
  await editor.getByText('notes-tub', { exact: true }).first().click();
  await editor.locator('a[href="/#/tub/notes"]').waitFor();
  assert.equal(await editor.locator('tr[data-key="node:laptop"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS mesh setup, capacity, Core, disable, remote and managed heads');
} finally {
  await browser.close();
  await mock.close();
}
