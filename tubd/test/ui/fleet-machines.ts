// One card for each machine on Fleet's first tab, against the stand-in tubd:
// what the fleet knows of it, remote control, taking it out, and no two cards
// touching at any width.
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
  await p.locator('.am-foot .agent-row').waitFor();
  return p;
};
try {
  const p = await open('fleet-host', true);
  const card = (name: string) => p.locator('.am-card', { has: p.getByText(name, { exact: true }) });
  const rest = () => p.waitForTimeout(out ? 1300 : 0);
  await card('kitchen').waitFor();
  assert.deepEqual((await p.locator('.am-card header strong').allTextContents()).sort(), ['braven-agents', 'cabin', 'kitchen', 'macbook', 'office', 'vault', 'workshop']);
  await rest(); await rest();

  // An agent's machine that is also in the fleet has both on its card.
  await card('workshop').getByText('Tubs · Backup leader').waitFor();
  assert.equal(await card('workshop').locator('.am-sw').count(), 2);
  assert.equal(await card('kitchen').locator('.am-sw').count(), 0, 'nothing to switch where no agent was seen');
  await card('office').getByText('Tubs 0.67.0 · 2 tubs').waitFor();
  assert.equal(await p.locator('.leader-controls').getByText('kitchen').count(), 0, 'no second list');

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

  // Remote control is switched in Connect, where it says what it allows.
  await card('braven-agents').getByRole('link', { name: 'Remote control off' }).click();
  await p.waitForFunction(() => location.hash === '#/fleet/connect');
  await p.waitForFunction(() => { const r = document.querySelector('.connect-rows .switch')!.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  await rest(); await rest();
  const video = p.video();
  await p.context().close();
  await video?.saveAs(`${out}/machines.webm`);

  const on = await open('connect-manage');
  await on.getByRole('link', { name: 'Remote control on' }).waitFor();
  await on.context().close();

  for (const mode of ['fleet-host', 'agents-new', 'agents-many']) {
    const q = await open(mode);
    for (const width of [1920, 1440, 1280, 1100, 900, 861, 820, 390, 320]) {
      await q.setViewportSize({ width, height: 900 });
      await q.waitForTimeout(150);
      assert.equal(await q.evaluate(() => {
        const at = [...document.querySelectorAll('.am-card')].map((c) => c.getBoundingClientRect());
        return document.documentElement.scrollWidth > innerWidth || at.some((a, i) => at.slice(i + 1).some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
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
