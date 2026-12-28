// Run with node test/ui/deploy-graph.ts. The Deploys graph: what hovering and
// the keyboard bring out, what each popup asks, and what a phone does instead.
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];

async function open(mode: string, phone = false): Promise<Page> {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 }, isMobile: phone, hasTouch: phone });
  await ctx.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(mock.url + '/#/tub/notes/deploys');
  await page.locator('.dg-row').first().waitFor();
  return page;
}
const row = (p: Page, title: string) => p.locator('.dg-rows .dg-row', { hasText: title });
const ask = (p: Page) => p.locator('dialog.confirm-dialog');
const opacity = (p: Page, title: string) => row(p, title).evaluate((el) => Number(getComputedStyle(el).opacity));
/** A popup says what it does to what, with that name standing out, then Cancel and the action, and nothing else. */
async function asks(p: Page, does: string, key: string, act: string): Promise<void> {
  await ask(p).waitFor();
  const title = `${does} ${key}`;
  assert.equal(await ask(p).getAttribute('aria-label'), title);
  const [small, large] = [ask(p).locator('.ask-act'), ask(p).locator('.ask-key')];
  assert.deepEqual([await small.innerText(), await large.innerText()], [does, key]);
  // Both at once: the popup may still be moving into place.
  const [a, b] = await ask(p).locator('h2').evaluate((h2) => [...h2.querySelectorAll('.ask-act, .ask-key')].map((el) => {
    const [css, box] = [getComputedStyle(el), el.getBoundingClientRect()];
    return { size: parseFloat(css.fontSize), color: css.color, top: box.top, bottom: box.bottom };
  }));
  assert.ok(b.size > a.size * 1.3 && b.top >= a.bottom && a.color !== b.color, `the name is larger, brighter and on its own line: ${JSON.stringify([a, b])}`);
  assert.deepEqual(await ask(p).locator('.actions button').allInnerTexts(), ['Cancel', act]);
  assert.equal((await ask(p).innerText()).replace(/\s+/g, ' ').trim(), `${title} Cancel ${act}`);
  assert.equal(await ask(p).locator('input').count(), 0);
}

try {
  {
    const p = await open('all');
    assert.match(await p.locator('.dg-when').innerText(), /^\d+ mins ago$/);
    assert.match(await p.locator('.dg-now').innerText(), /Live\s+main\s+Merge the login fix/);

    // Hovering brings out the button and dims every other branch.
    const revert = row(p, 'Add search').locator('.dg-revert');
    assert.equal(await revert.evaluate((el) => getComputedStyle(el).opacity), '0');
    await row(p, 'Add search').hover();
    await p.waitForFunction(() => getComputedStyle(document.querySelector('[data-row=m5] .dg-revert')!).opacity === '1');
    assert.equal(await opacity(p, 'Add search'), 1);
    assert.equal(await opacity(p, 'Merge the login fix'), 1);
    assert.ok((await opacity(p, 'Tag filters')) < 0.3);
    await p.mouse.move(2, 2);
    await p.waitForFunction(() => !document.querySelector('.dg.is-looking'));

    // So does the keyboard.
    await row(p, 'Merge the login fix').locator('.dg-open').focus();
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => (document.activeElement as HTMLElement).dataset.k), 'act m5');
    assert.equal(await revert.evaluate((el) => getComputedStyle(el).opacity), '1');
    assert.ok((await opacity(p, 'Tag filters')) < 0.3);

    // Only what can be done is offered.
    assert.equal(await row(p, 'Merge the login fix').locator('.dg-act').count(), 0);
    assert.equal(await row(p, 'Handle expired').locator('button').count(), 1);

    await p.keyboard.press('Enter');
    await asks(p, 'Revert to', 'Add search', 'Revert');
    await ask(p).getByRole('button', { name: 'Cancel' }).click();
    await ask(p).waitFor({ state: 'detached' });

    // A click leaves nothing behind: cancelled with the mouse, the button goes when the mouse does.
    await p.mouse.click(2, 2);
    await row(p, 'Add search').hover();
    await revert.click();
    await ask(p).getByRole('button', { name: 'Cancel' }).click();
    await ask(p).waitFor({ state: 'detached' });
    await p.mouse.move(2, 2);
    await p.waitForFunction(() => getComputedStyle(document.querySelector('[data-row=m5] .dg-revert')!).opacity === '0');

    // The row opens its log, with the same button.
    await row(p, 'Tag filters').locator('.dg-open').click();
    const log = p.locator('dialog.log-dialog');
    await log.locator('.dg-publish').click();
    await log.waitFor({ state: 'detached' });
    await asks(p, 'Publish', 'Tag filters in the sidebar', 'Publish');
    const sent = p.waitForRequest((r) => r.url().endsWith('/v1/tubs/notes/publish'));
    await ask(p).getByRole('button', { name: 'Publish' }).click();
    const body = (await sent).postDataJSON() as { deploy: string; live: string };
    assert.equal(body.deploy, 'p3');
    assert.ok(body.live, 'says which version it was looking at');
    await ask(p).waitFor({ state: 'detached' });

    // Snapshots join in, and stay on through a reload.
    const cameras = p.getByRole('switch', { name: 'Snapshots' });
    assert.equal(await p.locator('.dg-snap').count(), 0);
    await cameras.click();
    await p.locator('.dg-snap').first().waitFor();
    await p.reload();
    await p.locator('.dg-snap').first().waitFor();
    assert.equal(await cameras.getAttribute('aria-checked'), 'true');
    assert.deepEqual(new Set(await p.locator('.dg-snap .dg-state').allInnerTexts()), new Set(['Automatic snapshot', 'You made this snapshot']));
    await p.locator('.dg-snap').first().hover();
    await p.locator('.dg-snap .dg-revert').first().click();
    await asks(p, 'Revert app, data and .env to', '5 mins ago', 'Revert');
    await p.keyboard.press('Escape');

    // Show all, and back.
    const before = await p.locator('.dg-rows .dg-row:not(.dg-snap)').count();
    await p.locator('.dg-body + .dg-more').click();
    assert.equal(await p.locator('.dg-rows .dg-row:not(.dg-snap)').count(), 9);
    await p.getByRole('button', { name: 'Show less' }).click();
    assert.equal(await p.locator('.dg-rows .dg-row:not(.dg-snap)').count(), before);

    // Versions no deploy has: a saved file, an icon change.
    await p.locator('.dg-other > summary').click();
    assert.match(await p.locator('.dg-version .dg-title').first().innerText(), /^Edited /);
    assert.equal(await p.locator('.dg-version', { hasText: 'Add search' }).count(), 0);
    await p.locator('.dg-version').first().hover();
    await p.locator('.dg-version .dg-revert').first().click();
    await asks(p, 'Revert to', 'Edited config/app.json', 'Revert');
    await p.keyboard.press('Escape');
    await ask(p).waitFor({ state: 'detached' });

    // A branch without a preview gets one.
    const start = p.waitForRequest((r) => r.url().endsWith('/branches/preview'));
    await p.getByRole('button', { name: 'Preview offline-mode' }).click();
    assert.deepEqual((await start).postDataJSON(), { branch: 'offline-mode' });
    await p.context().close();
  }
  {
    // Someone else deployed since: the popup stays and says so.
    const p = await open('deploys-stale');
    await row(p, 'Tag filters').hover();
    await row(p, 'Tag filters').locator('.dg-publish').click();
    await ask(p).getByRole('button', { name: 'Publish' }).click();
    await ask(p).getByText('The live version changed. Check it before publishing.').waitFor();
    assert.ok(await ask(p).getByRole('button', { name: 'Publish' }).isEnabled());
    await p.context().close();
  }
  {
    // Without GitHub the graph is still there.
    const p = await open('deploys-offline');
    await p.getByText("Couldn't load branches from GitHub").waitFor();
    assert.ok((await p.locator('.dg-rows .dg-row').count()) > 3);
    await p.context().close();
  }
  {
    // A phone has the button in the log, and nothing runs off the side.
    const p = await open('all', true);
    assert.equal(await row(p, 'Add search').locator('.dg-revert').isVisible(), false);
    await row(p, 'Add search').locator('.dg-open').tap();
    await p.locator('dialog.log-dialog .dg-revert').tap();
    await asks(p, 'Revert to', 'Add search', 'Revert');
    await ask(p).getByRole('button', { name: 'Cancel' }).tap();
    await ask(p).waitFor({ state: 'detached' });
    // What has no log shows its button there.
    await p.getByRole('switch', { name: 'Snapshots' }).tap();
    assert.equal(await p.locator('.dg-snap .dg-revert').first().evaluate((el) => getComputedStyle(el).opacity), '1');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.context().close();
  }
  {
    // Addresses of sections that moved go where they went.
    const p = await open('all');
    for (const [old, now, tab] of [['metrics', 'resources', 'usage'], ['history', 'deploys', 'deploys'], ['danger', 'general', 'settings'], ['away', 'general', 'settings'], ['mesh', 'addresses', 'settings'], ['disk', 'limits', 'settings']]) {
      await p.goto(`${mock.url}/#/tub/notes/${old}`);
      await p.waitForFunction(([id, tab]) => location.hash === `#/tub/notes/${id}` && document.querySelector<HTMLDetailsElement>('.sec:not([hidden])')?.dataset.section === tab, [now, tab]);
    }
    // And every section that became a card opens its tab, with the card on it.
    for (const [id, tab] of Object.entries({ resources: 'usage', analytics: 'usage', services: 'settings', env: 'settings', limits: 'settings', tasks: 'settings', logs: 'settings', files: 'settings', snapshots: 'settings', schedule: 'settings' })) {
      await p.goto(`${mock.url}/#/tub/notes/${id}`);
      await p.waitForFunction(([id, tab]) => document.querySelector<HTMLDetailsElement>('.sec:not([hidden])')?.dataset.section === tab && !!document.querySelector(`.set-page:not([hidden])${id === 'limits' ? '[data-page=limits]' : ` [data-section=${id}][open]`}`), [id, tab]);
    }
    // Tubs Desktop opens /console, then picks the service and presses the button.
    await p.goto(`${mock.url}/#/tub/notes/console`);
    await p.locator('.set-page:not([hidden]) [data-section="logs"] .boot-log .boot-line').first().waitFor();
    assert.equal(new URL(p.url()).hash, '#/tub/notes/console');
    await p.locator('.console-head select.term-pick').selectOption('db');
    await p.locator('.console-head button').click();
    await p.locator('dialog[open] .term-status .state[data-tone="ok"]').waitFor();
    assert.match(await p.locator('dialog[open] .term-status').innerText(), /Connected to db/);
    assert.equal(await p.locator('.secnav-item').count(), 5); // the tub's 4, and a page of its own
    await p.context().close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS the deploy graph: hover, keyboard, popups, snapshots, previews and a phone');
} finally {
  await browser.close();
  await mock.close();
}
