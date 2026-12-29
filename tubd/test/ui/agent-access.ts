// What an agent may open, against the stand-in tubd: its popup, SSH and sudo
// on and off, a new machine allowed, one removed, and an agent's permissions.
//   node test/ui/agent-access.ts [folder for a video]
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const size = { width: 1440, height: 900 };
const ctx = await browser.newContext({ viewport: size, ...(out ? { recordVideo: { dir: out, size } } : {}) });
await ctx.addCookies([{ name: 'mock', value: 'agents-new', url: mock.url }]);
const p = await ctx.newPage();
const errors: string[] = [];
p.on('pageerror', (e) => errors.push(e.message));
try {
  await p.goto(`${mock.url}/#/fleet/agents`);
  const row = (name: string) => p.locator('.mc-row', { has: p.getByText(name, { exact: true }) });
  const agent = (name: string, on: string) => p.getByRole('button', { name: `Access for ${name} on ${on}` });
  const sw = (kind: string, on: string) => p.getByRole('switch', { name: new RegExp(`^${kind} for .* on ${on}$`) });
  const popup = p.locator('.mc-dialog');
  const ok = p.locator('.confirm-dialog[open] :is(.btn-primary, .btn-danger)');
  const rest = () => p.waitForTimeout(out ? 900 : 0);
  await row('macbook').waitFor();
  await rest(); await rest();

  // The row says it in a few words; the switches are in the popup.
  assert.equal(await agent('codex', 'macbook').locator('small').innerText(), 'SSH to 2 machines');
  assert.equal(await p.getByRole('switch', { name: / on workshop$/ }).count(), 0);
  await agent('codex', 'macbook').click();
  assert.equal(await popup.locator('h2').innerText(), 'codex on macbook');
  assert.deepEqual((await popup.locator('tbody strong').allInnerTexts()).map((x) => x.trim()), ['braven-agents', 'vault', 'workshop'], 'not its own machine, nor one still to be allowed');
  assert.equal(await sw('SSH', 'braven-agents').isChecked(), true, 'SSH starts on');
  assert.equal(await sw('Sudo', 'braven-agents').isChecked(), false, 'sudo starts off');
  assert.equal(await sw('Root SSH', 'vault').isChecked(), false, 'a root account starts closed');
  await rest();

  // SSH off and on asks nothing, and the keyboard stays on the switch.
  await sw('SSH', 'workshop').click();
  await agent('codex', 'macbook').locator('small', { hasText: 'SSH to 1 machine' }).waitFor();
  assert.equal(await ok.count(), 0);
  assert.match(await p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''), /^SSH for codex on workshop$/);
  await rest();
  await sw('SSH', 'workshop').click();
  await agent('codex', 'macbook').locator('small', { hasText: 'SSH to 2 machines' }).waitFor();
  await rest();

  // The list is read again while a switch is being saved, still with the old
  // answer. What was saved counts.
  await p.route('**/v1/ssh/agents/*/machines/*', async (r) => {
    await p.waitForResponse((x) => x.url().endsWith('/v1/ssh') && x.request().method() === 'GET', { timeout: 20_000 });
    await r.continue();
  });
  const saved = p.waitForResponse((x) => /\/v1\/ssh\/agents\/.*\/machines\//.test(x.url()), { timeout: 25_000 });
  await sw('SSH', 'workshop').click();
  await saved;
  await p.waitForTimeout(150);
  assert.equal(await sw('SSH', 'workshop').isChecked(), false, 'the switch went back');
  await p.unroute('**/v1/ssh/agents/*/machines/*');
  await sw('SSH', 'workshop').click();
  await agent('codex', 'macbook').locator('small', { hasText: 'SSH to 2 machines' }).waitFor();

  // Sudo asks: Escape leaves it off, the button turns it on. The popup stays open under it.
  await sw('Sudo', 'workshop').click();
  await ok.waitFor();
  await p.keyboard.press('Escape');
  await ok.waitFor({ state: 'detached' });
  assert.equal(await sw('Sudo', 'workshop').isChecked(), false, 'Escape leaves sudo off');
  await sw('Sudo', 'workshop').click();
  await rest();
  await ok.click();
  await ok.waitFor({ state: 'detached' });
  await p.locator('.mc-dialog .switch.sudo:checked').waitFor();
  assert.equal(await sw('Sudo', 'workshop').isChecked(), true);
  await rest();
  // Every switch is saved, so one press outside closes it.
  await p.mouse.click(20, 450);
  await popup.waitFor({ state: 'detached' });
  assert.equal(await agent('codex', 'macbook').locator('small').innerText(), 'SSH to 2 machines, sudo on 1');
  await rest();

  // A new machine: allowed from its row.
  await row('thinkpad').getByText('Awaiting approval').waitFor();
  await row('thinkpad').getByRole('button', { name: 'Allow' }).click();
  await rest();
  await ok.click();
  await agent('claude', 'thinkpad').locator('small', { hasText: 'SSH to' }).waitFor();
  await agent('claude', 'thinkpad').click();
  assert.equal(await sw('SSH', 'macbook').isChecked(), true, 'SSH is on once allowed');
  assert.equal(await sw('Sudo', 'macbook').isChecked(), false, 'and sudo off');
  await rest();
  await p.keyboard.press('Escape');

  // Removing a machine takes its row away. Allow on its agent brings it back.
  await row('workshop').getByRole('button', { name: 'More for workshop' }).click();
  await p.getByRole('menuitem', { name: 'Remove machine' }).click();
  await rest();
  await ok.click();
  await row('workshop').waitFor({ state: 'detached' });
  await rest();
  await p.locator('.mc-agent', { hasText: 'hatch@workshop' }).getByRole('button', { name: 'Allow' }).click();
  await rest();
  await ok.click();
  await row('workshop').waitFor();
  await rest();

  // One whose machine is not known has its permissions and nothing to open.
  await p.getByRole('button', { name: 'Access for deploy-bot' }).click();
  await popup.getByText('Tubs permissions').waitFor();
  assert.equal(await popup.locator('table').count(), 0);
  await rest();
  // Revoked, its popup goes with it.
  await popup.getByRole('button', { name: 'Revoke' }).click();
  await p.locator('dialog[open] .agent-meta').waitFor();
  await p.locator('dialog[open]:has(.agent-meta)').getByRole('button', { name: 'Revoke' }).click();
  await p.locator('dialog[open]').last().waitFor({ state: 'detached' });
  await rest();
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  const video = p.video();
  await ctx.close();
  if (out) await video?.saveAs(`${out}/access.webm`);
  await browser.close();
  await mock.close();
}
