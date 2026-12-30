// Today's dashboard on a machine that still runs Tubs 0.67.0, the oldest version that can be opened from Tubs Desktop
// and dash.tubs.dev: nothing reads as broken, and what needs a newer Tubs says so.
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock(0, { mode: 'older' });
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const problems: string[] = [];
const UPDATE = 'Update Tubs on this machine to use this feature.';
try {
  const open = async (hash: string, width = 1280) => {
    const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width, height: 860 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => problems.push(`${hash}: ${e.message}`));
    await page.goto(mock.url + '/' + hash);
    await page.locator('.rail').waitFor();
    return page;
  };
  /** Once everything the page asked for has answered. */
  const settled = async (page: Page) => {
    await page.waitForLoadState('networkidle');
    // Placeholders on screen that never end read as broken too.
    const waiting = () => [...document.querySelectorAll('main [aria-busy=true]')].filter((e) => e.checkVisibility()).map((e) => e.closest('[data-title]')?.getAttribute('data-title') ?? e.className);
    for (let i = 0; i < 12 && (await page.evaluate(waiting)).length; i++) await page.waitForTimeout(250);
    return page.evaluate(waiting);
  };

  const pages = ['#/', '#/tubs', '#/cdn', '#/metrics', '#/templates', '#/fleet', '#/fleet/machines', '#/fleet/network', '#/fleet/sharing',
    '#/settings', '#/settings/account', '#/settings/apps', '#/settings/network', '#/settings/storage', '#/tub/notes', '#/tub/notes/settings', '#/project/notes'];
  await Promise.all([0, 1, 2].map(async (n) => {
    for (const hash of pages.filter((_, i) => i % 3 === n)) {
      const page = await open(hash);
      const waiting = await settled(page);
      if (waiting.length) problems.push(`${hash} keeps loading ${waiting.join(', ')}`);
      const text = await page.locator('main').innerText();
      if (/not_found|method_not_allowed|request failed/.test(text)) problems.push(`${hash} shows an answer meant for programs`);
      const errors = await page.locator('main .form-error:visible').allTextContents();
      if (errors.length) problems.push(`${hash} shows ${errors.join(', ')}`);
      await page.context().close();
    }
  }));
  assert.deepEqual(problems, []);

  // Its machines can't be read there: the card says what to do, and the map draws the rest.
  const fleet = await open('#/fleet/machines');
  await fleet.locator('.agents-box').getByText('Update Tubs here to see each agent’s machine and SSH access.').waitFor();
  assert.ok(await fleet.locator('.agents-box .mc-agents button, .agents-box .mc-agent').count(), 'the agents are still there');
  const map = await open('#/fleet');
  await map.locator('.fm-card').first().waitFor();
  assert.equal(await map.getByText('couldn’t load your fleet').count(), 0);

  // No features to turn off there, so no card and nothing to search for.
  const settings = await open('#/settings');
  await settings.locator('.fold[data-title="Updates"], .up-card, .updates').first().waitFor();
  await settled(settings);
  assert.equal(await settings.locator('.features:visible').count(), 0);

  // A change it can't make, whether the path is unknown there or only known for something else.
  for (const [method, path] of [['PUT', '/v1/tubs-order'], ['POST', '/v1/cdn/folders']]) {
    const said = await settings.evaluate(async ([m, p]) => (await fetch(p!, { method: m, headers: { 'content-type': 'application/json' }, body: '{}' })).status, [method, path]);
    assert.ok(said === 404 || said === 405, `${path} answers ${said}`);
  }
  const cdn = await open('#/cdn');
  await cdn.getByRole('button', { name: 'New folder' }).first().click();
  await cdn.locator('dialog[open] input').first().fill('Photos');
  await cdn.keyboard.press('Enter');
  await cdn.getByText(UPDATE).first().waitFor();
  assert.deepEqual(problems, []);
  console.log('PASS');
} finally {
  await browser.close();
  await mock.close();
}
