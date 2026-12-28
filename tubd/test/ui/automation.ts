// A tub's Automation page: a switch stays as it was pressed, goes back when the
// change is refused, and a run's popup steps through the ones around it.
//
//   node test/ui/automation.ts
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const width of [390, 1440]) {
    const p = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    p.setDefaultTimeout(7000);
    await p.goto(`${mock.url}/#/tub/notes/previews`);
    await p.waitForSelector('.task-why');
    for (const name of ['Deploy each push', 'Roll back failed deploys']) {
      const sw = p.getByRole('switch', { name });
      for (const on of [false, true, false, true]) {
        const saved = p.waitForResponse((r) => r.url().endsWith('/source/settings'));
        await sw.click();
        await saved;
        // Long enough for the page to have read the tub again and drawn it.
        await p.waitForTimeout(500);
        assert.equal(await sw.isChecked(), on, `${name} at ${width}`);
        assert.equal(await sw.isEnabled(), true);
        assert.equal(await sw.evaluate((e) => e === document.activeElement), true, 'the switch keeps the keyboard');
      }
    }
    // The menu opens over the switches below it.
    await p.getByRole('button', { name: 'More for the repository' }).click();
    const last = p.getByRole('menuitem', { name: 'Stop following' });
    assert.equal(await last.evaluate((e) => {
      const b = e.getBoundingClientRect();
      return [0.1, 0.5, 0.95].every((x) => e.contains(document.elementFromPoint(b.left + b.width * x, b.top + b.height / 2)));
    }), true, 'nothing shows through the menu');
    await p.keyboard.press('Escape');
    await p.route('**/source/settings', (route) => route.fulfill({ status: 409, json: { error: 'notes is busy' } }));
    const push = p.getByRole('switch', { name: 'Deploy each push' });
    await push.click();
    await p.waitForTimeout(500);
    assert.equal(await push.isChecked(), true, 'a refused change goes back');

    // The ring is explained: by the button's tip, or under it where nothing hovers.
    const digest = p.locator('.task', { hasText: 'digest' }), off = p.locator('.task.off').first();
    assert.match(await digest.locator('.task-go').getAttribute('data-tip') ?? '', /^Run now\. Next run in \d+ h$/);
    assert.equal(await off.locator('.task-go').getAttribute('data-tip'), 'Run now');
    assert.equal(await digest.locator('.task-due').isVisible(), width < 600);
    assert.equal(await digest.locator('.task-until').isVisible(), width > 600);
    assert.match(await digest.locator(width < 600 ? '.task-due' : '.task-until').innerText(), /^Next in \d+ h$/);
    assert.equal(await off.locator(width < 600 ? '.task-due' : '.task-until').innerText(), 'Paused');

    await p.locator('.task-why').click();
    const said = p.locator('dialog[open] .task-run-how b');
    assert.equal(await said.innerText(), 'Failed with exit code 1');
    await p.getByRole('button', { name: 'Newer' }).click({ force: true });
    assert.equal(await said.innerText(), 'Failed with exit code 1', 'nothing is newer than the last run');
    await p.getByRole('button', { name: 'Older' }).click();
    assert.equal(await said.innerText(), 'Worked');
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await p.close();

    // A reader in another time zone is told which one the times are in.
    const far = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'Asia/Singapore', locale: 'en-US' });
    const q = await far.newPage();
    for (const [zone, said] of [['UTC', 'Every day at 8:00 AM UTC'], ['Asia/Singapore', 'Every day at 8:00 AM'], ['Odd/Zone', 'Every day at 8:00 AM Odd/Zone']] as const) {
      await q.route('**/v1/tubs/notes/tasks', async (route) => {
        const r = await route.fetch();
        await route.fulfill({ json: { ...(await r.json()), zone } });
      });
      await q.goto(`${mock.url}/?${zone}#/tub/notes/previews`);
      await q.waitForSelector('.task');
      assert.equal(await q.locator('.task-when').first().innerText(), said);
      await q.unroute('**/v1/tubs/notes/tasks');
    }
    await far.close();
    console.log('PASS', width, 'switches, runs and time zones');
  }
} finally {
  await browser.close();
  await mock.close();
}
