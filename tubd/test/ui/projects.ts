// Regression cases beyond the normal project and Tubs screenshots.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const name = 'extremely-long-backup-service';
  const image = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle r="20" fill="red"/></svg>').toString('base64');
  const parts = [
    { part: name, place: 'long-local-instance-name', here: true, state: 'partial', machine: 'local-db' },
    { part: name, place: 'office', here: false, machine: 'office-db', online: true },
    { part: 'remote', place: 'shared', here: false, machine: 'remote-db' },
    { part: 'other', place: 'unknown', here: false, machine: 'other-db' },
    { part: 'no-mesh', place: 'long-local-instance-name', here: true, state: 'stopped' },
  ];
  await page.route('**/v1/projects/notes', route => route.fulfill({ json: { name: 'notes', clashes: [name], parts } }));
  let calls = 0;
  await page.route('**/v1/fleet?profiles=true', route => {
    calls++;
    return route.fulfill({ json: {
      workers: [{ name: 'office', tubs: [{ name, mesh: 'wrong-machine' }], profile: { icon: 'rocket' } }],
      instances: [
        { name: 'office', profile: { iconUrl: image } },
        { name: 'shared', profile: { icon: 'rocket' } },
        { name: 'shared', profile: { icon: 'trees' } },
        { name: 'unknown', profile: { iconUrl: 'https://example.invalid/avatar', color: 'red;display:none' } },
      ],
    } });
  });
  await page.goto(mock.url + '/#/project/notes');
  await page.waitForSelector('.pmap-host:nth-child(2) img');
  assert.equal(await page.locator('.pmap-host:nth-child(2) img').getAttribute('src'), image);
  assert.equal(await page.locator('.pmap-host .host-initial').count(), 2);
  assert.equal(await page.locator('.project-parts .host-initial').count(), 2);
  assert.equal(await page.getByText('Not on the mesh', { exact: true }).count(), 1);
  await page.getByRole('button', { name: 'Copy office-db.mesh.internal' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'office-db.mesh.internal');
  for (const width of [320, 390, 701, 830, 1080, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(() => [
      document.documentElement, ...document.querySelectorAll('.pmap, .pmap-part, .pmap-place, .project-address, .project-page .tub-table-wrap'),
    ].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth - el.clientWidth]));
    assert.deepEqual(overflow, [], 'overflow at ' + width + 'px ' + JSON.stringify(overflow));
  }
  assert.equal(calls, 1);
  await page.unrouteAll({ behavior: 'wait' });
  await page.context().addCookies([{ name: 'mock', value: 'project-profiles', url: mock.url }]);
  await page.reload();
  await page.getByRole('link', { name: 'Mesh', exact: true }).click();
  const frame = page.frameLocator('.mesh-editor');
  await frame.locator('.tile.project-focus').first().waitFor();
  assert.equal(await frame.locator('.tile.project-focus').count(), 4);
  assert.equal(await frame.locator('.tile:not(.project-focus)').count(), 1);
  await frame.locator('[data-node="notes-db-office"]').click();
  await frame.locator('body.panel-open').waitFor();
  await page.locator('.project-return').click();
  await page.waitForSelector('.pmap-network');
  assert.deepEqual(errors, []);
  console.log('PASS project profiles, safe fallbacks, address copying, long names and widths from 320 to 1440px');
} finally {
  await browser.close();
  await mock.close();
}
