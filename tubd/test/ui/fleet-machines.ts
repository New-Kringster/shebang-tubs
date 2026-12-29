// Fleet's list of machines, against the stand-in tubd: each machine once, what
// the fleet knows of it, taking one out, and room for it all at any width.
//   node test/ui/fleet-machines.ts [folder for a video]
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const size = { width: 1440, height: 900 };
const errors: string[] = [];
const open = async (mode: string, video = false) => {
  const ctx = await browser.newContext({ viewport: size, ...(video && out ? { recordVideo: { dir: out, size } } : {}) });
  await ctx.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(mock.url + '/#/fleet/machines');
  await p.locator('.mc-open').first().waitFor();
  return p;
};
try {
  const p = await open('fleet-host', true);
  const card = (name: string) => p.locator('.mc-row', { has: p.getByText(name, { exact: true }) });
  const rest = () => p.waitForTimeout(out ? 1300 : 0);
  await card('kitchen').waitFor();
  assert.deepEqual((await p.locator('.mc-row header strong').allTextContents()).sort(), ['braven-agents', 'cabin', 'kitchen', 'macbook', 'office', 'vault', 'workshop']);
  await rest(); await rest();

  // An agent's machine that is also in the fleet has both on its row.
  await card('workshop').getByText('Backup leader').waitFor();
  assert.equal(await card('workshop').locator('.mc-open').count(), 1);
  assert.equal(await card('kitchen').locator('.mc-open').count(), 0, 'no agent was seen there');
  await card('office').getByText('2 tubs').waitFor();
  assert.equal(await p.locator('.connect-body').getByText('kitchen').count(), 0, 'no second list');

  // Out of the fleet: the machine only the fleet knew is gone.
  await card('kitchen').getByRole('button', { name: 'More for kitchen' }).click();
  await rest();
  await p.getByRole('menuitem', { name: 'Disconnect' }).click();
  await p.locator('dialog[open] .btn-danger').waitFor();
  await rest();
  await p.keyboard.press('Escape');
  await p.locator('dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await card('kitchen').count(), 1, 'Escape keeps it');
  await card('kitchen').getByRole('button', { name: 'More for kitchen' }).click();
  await p.getByRole('menuitem', { name: 'Disconnect' }).click();
  await p.locator('dialog[open] .btn-danger').click();
  await card('kitchen').waitFor({ state: 'detached' });
  await rest();

  const video = p.video();
  await p.context().close();
  await video?.saveAs(`${out}/machines.webm`);

  // SSH for agents turned off: the machines and the agents are still here, an agent can be revoked, and it can be turned on.
  const off = await open('ssh-off'), agents = off.getByRole('region', { name: 'Agents', exact: true });
  await agents.getByText('SSH for agents is off').waitFor();
  assert.equal(await agents.locator('.mc-open').count(), 4);
  assert.equal(await off.locator('.form-error').count(), 0);
  assert.equal(await off.locator('.mc-row').getByText('No agents').count(), 0, 'they are listed below');
  await agents.getByRole('button', { name: 'Access for claude@braven-agents' }).click();
  await off.locator('dialog[open]').getByRole('button', { name: 'Revoke' }).waitFor();
  assert.equal(await off.locator('dialog[open] .switch').count(), 0);
  await off.keyboard.press('Escape');
  await off.goto(mock.url + '/#/fleet');
  await off.locator('.fm-card').first().waitFor();
  assert.equal(await off.locator('.form-error').count(), 0, 'the overview draws without it');
  await off.goto(mock.url + '/#/fleet/machines');
  await agents.getByRole('button', { name: 'Turn on' }).click();
  await off.locator('.mc-row', { has: off.getByText('macbook', { exact: true }) }).locator('.mc-open').first().waitFor();
  assert.equal(await agents.count(), 0);
  await off.context().close();
  const broken = await open('ssh-failed');
  await broken.getByRole('region', { name: 'Agents', exact: true }).getByText('The SSH permissions can’t be read').waitFor();
  await broken.getByRole('button', { name: 'Try again' }).waitFor();
  await broken.context().close();

  for (const mode of ['fleet-host', 'agents-new', 'agents-many', 'ssh-off']) {
    const q = await open(mode);
    for (const width of [1920, 1440, 1280, 1100, 900, 861, 820, 390, 320]) {
      await q.setViewportSize({ width, height: 900 });
      await q.waitForTimeout(150);
      assert.equal(await q.evaluate(() => {
        return document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.mc *')].some((e) => !e.closest('.mc-ic, .sr-only, .menu') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline');
      }), false, `${mode} at ${width}px`);
    }
    await q.context().close();
  }
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  await browser.close();
  await mock.close();
}
