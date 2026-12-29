// Presses everything on the Agents map against the stand-in tubd: pick an
// agent, turn SSH and sudo on and off, allow a new machine, remove one.
//   node test/ui/agents-map-flow.ts [folder for a video]
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const pause = out ? 900 : 0;
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const size = { width: 1440, height: 900 };
const ctx = await browser.newContext({ viewport: size, ...(out ? { recordVideo: { dir: out, size } } : {}) });
await ctx.addCookies([{ name: 'mock', value: 'agents-new', url: mock.url }]);
const p = await ctx.newPage();
const errors: string[] = [];
p.on('pageerror', (e) => errors.push(e.message));
try {
  await p.goto(`${mock.url}/#/settings/agents`);
  const card = (name: string) => p.locator('.am-card', { has: p.getByText(name, { exact: true }) });
  const sw = (name: string, kind: 'ssh' | 'sudo') => card(name).locator(`.am-sw.${kind} input`);
  const ok = () => p.locator('dialog[open] .btn-primary, dialog[open] .btn-danger').last();
  const rest = () => p.waitForTimeout(pause);
  await card('macbook').waitFor();
  await rest(); await rest();

  // Another agent: the map is about it now.
  await card('macbook').getByRole('button', { name: 'codex' }).click();
  await card('macbook').getByText('This machine').waitFor();
  assert.equal(await sw('braven-agents', 'ssh').isChecked(), true, 'SSH starts on');
  assert.equal(await sw('braven-agents', 'sudo').isChecked(), false, 'sudo starts off');
  assert.equal(await sw('vault', 'ssh').isChecked(), false, 'a root account starts closed');
  await rest();

  // SSH off and on asks nothing.
  await sw('workshop', 'ssh').click();
  await p.locator('.am-line.off').nth(1).waitFor({ state: 'attached' });
  assert.equal(await p.locator('dialog[open]').count(), 0);
  await rest();
  await sw('workshop', 'ssh').click();
  await p.waitForFunction(() => document.querySelectorAll('.am-line.off').length === 1);
  await rest();

  // Sudo asks: Escape leaves it off, the button turns it on.
  await sw('workshop', 'sudo').click();
  await ok().waitFor();
  await p.keyboard.press('Escape');
  await p.locator('dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await sw('workshop', 'sudo').isChecked(), false, 'Escape leaves sudo off');
  await sw('workshop', 'sudo').click();
  await ok().waitFor();
  await rest();
  await ok().click();
  await p.locator('.am-line.sudo').waitFor({ state: 'attached' });
  assert.equal(await sw('workshop', 'sudo').isChecked(), true);
  await rest();

  // A new machine: nothing on it can be switched until it is allowed.
  assert.equal(await card('thinkpad').locator('.am-sw').count(), 0);
  await card('thinkpad').getByRole('button', { name: 'Allow' }).click();
  await ok().waitFor();
  await rest();
  await ok().click();
  await card('thinkpad').getByText('This machine').waitFor();
  assert.equal(await sw('macbook', 'ssh').isChecked(), true, 'SSH is on once allowed');
  assert.equal(await sw('macbook', 'sudo').isChecked(), false, 'and sudo off');
  await rest(); await rest();

  // Removing a machine takes it off the map. Allow on its agent brings it back.
  await card('workshop').getByRole('button', { name: 'More for workshop' }).click();
  await p.getByRole('menuitem', { name: 'Remove machine' }).click();
  await ok().waitFor();
  await rest();
  await ok().click();
  await card('workshop').waitFor({ state: 'detached' });
  await rest();
  await p.locator('.am-agent', { hasText: 'hatch@workshop' }).getByRole('button', { name: 'Allow' }).click();
  await ok().waitFor();
  await rest();
  await ok().click();
  await card('workshop').waitFor();
  await rest(); await rest();
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  const video = p.video();
  await ctx.close();
  if (out) await video?.saveAs(`${out}/agents-after.webm`);
  await browser.close();
  await mock.close();
}
