// Fleet: its four tabs, the network map that stays loaded between its views,
// and the addresses its parts had before.
//   node test/ui/fleet.ts [folder for a video]
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const size = { width: 1440, height: 900 };
const ctx = await browser.newContext({ viewport: size, ...(out ? { recordVideo: { dir: out, size } } : {}) });
await ctx.addCookies([{ name: 'mock', value: 'mesh-own', url: mock.url }]);
const p = await ctx.newPage();
const errors: string[] = [];
p.on('pageerror', (e) => errors.push(e.message));
const rest = () => p.waitForTimeout(out ? 1500 : 0);
const hash = () => new URL(p.url()).hash;
const at = (want: string) => p.waitForFunction((h) => location.hash === h, want);
const open = () => p.locator('.set-sec[open]').evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.section));
const tab = (id: string) => p.locator(`.set-link[data-page=${id}]`);
const editor = p.frameLocator('iframe.mesh-editor');
try {
  await p.goto(mock.url + '/#/');
  await p.locator('.rail .nav-item').first().waitFor();
  await rest();
  assert.deepEqual(await p.locator('.rail a.nav-item').evaluateAll((all) => all.map((a) => (a as HTMLElement).dataset.nav)), ['overview', 'tubs', 'cdn', 'fleet', 'settings']);
  await p.click('[data-nav=fleet]');
  await p.locator('.fm-card').first().waitFor();
  assert.deepEqual(await open(), ['overview']);
  await rest();
  await tab('machines').click();
  await p.locator('.mc-row').first().waitFor();
  assert.equal(await p.locator('.nav-item[aria-current]').getAttribute('data-nav'), 'fleet');
  assert.deepEqual(await open(), ['agents', 'connect', 'rules', 'key'], 'only the tab showing is open');
  await rest();

  // The map stays loaded from one view to the next, and Back goes one view back.
  await tab('network').click();
  await editor.locator('.router').first().waitFor();
  assert.deepEqual(await open(), ['mesh']);
  await rest();
  await p.locator('iframe.mesh-editor').evaluate((el) => { ((el as HTMLIFrameElement).contentWindow as unknown as { kept: boolean }).kept = true; });
  for (const [view, sign] of [['devices', '.machines'], ['rules', '.link-row'], ['traffic', '#page[data-showing=traffic]']] as const) {
    await p.click(`.mesh-views [data-view=${view}]`);
    await at('#/fleet/network/' + view);
    await editor.locator(sign).first().waitFor();
    assert.equal(await p.locator('.mesh-views [aria-current]').getAttribute('data-view'), view);
    await rest();
  }
  await p.goBack();
  await at('#/fleet/network/rules');
  await editor.locator('.link-row').first().waitFor();
  assert.equal(await p.locator('iframe.mesh-editor').evaluate((el) => ((el as HTMLIFrameElement).contentWindow as unknown as { kept?: boolean }).kept), true, 'the map was not loaded again');
  await tab('sharing').click();
  await at('#/fleet/sharing');
  await p.locator('.set-page[data-page=sharing]:not([hidden])').waitFor();
  assert.deepEqual(await open(), ['sharing']);
  await rest();

  // Links people kept.
  for (const [old, now] of [['#/mesh', '#/fleet/network'], ['#/mesh/devices', '#/fleet/network/devices'], ['#/settings/mesh', '#/fleet/mesh'], ['#/settings/agents', '#/fleet/agents'],
    ['#/settings/rules', '#/fleet/rules'], ['#/settings/key', '#/fleet/key'], ['#/settings/connect', '#/fleet/connect'], ['#/settings/sharing', '#/fleet/sharing']] as const) {
    await p.goto('about:blank');
    await p.goto(mock.url + '/' + old);
    await at(now);
    await p.locator('.set-sec[open]').first().waitFor();
  }
  await p.goto(mock.url + '/#/settings/network');
  await p.locator('[data-section=public][open]').waitFor();
  assert.equal(hash(), '#/settings/network', 'Settings keeps its own Network page');

  // Tubs Desktop answers Connect's buttons only at this address.
  await p.goto(mock.url + '/#/fleet/machines');
  await p.locator('[data-section=connect] .fold-body :is(button, a, input, summary)').first().focus();
  assert.equal(hash(), '#/fleet/connect');

  // Every tab is on screen at every width, and nothing scrolls sideways.
  for (const width of [1440, 1050, 861, 860, 440, 390, 320]) {
    await p.setViewportSize({ width, height: 800 });
    for (const id of ['overview', 'machines', 'network', 'sharing']) {
      assert.equal(await p.locator('.set-link:visible').count(), 4, `tabs at ${width}px`);
      await tab(id).click();
      await p.locator(`.set-page[data-page=${id}]:not([hidden])`).waitFor();
      if (id === 'network') await editor.locator('.router').first().waitFor();
      // The map is laid out for a new width a moment after the window has it.
      await p.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, undefined, { timeout: 2000 }).catch(() => assert.fail(`${id} at ${width}px`));
    }
  }
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  await ctx.close();
  await browser.close();
  await mock.close();
}
