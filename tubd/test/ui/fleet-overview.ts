// Fleet's Overview: every link in one drawing, against the stand-in tubd. The
// head, agents, friends and sites are there, lines meet the cards they link,
// and nothing overlaps or runs off at any width.
//   node test/ui/fleet-overview.ts [folder for a video]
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
  await p.goto(mock.url + '/#/fleet');
  await p.locator('.fm-out :is(.fm-site, .fm-none)').first().waitFor();
  await p.waitForFunction(() => !document.querySelector('.fm .skel-rows'));
  return p;
};
try {
  const p = await open('fleet-all', true);
  const rest = (n = 1) => p.waitForTimeout(out ? 1300 * n : 0);
  const card = (name: string) => p.locator('.fm-card', { has: p.locator('.fm-name', { hasText: new RegExp(`^${name}$`) }) });
  await rest(2);
  assert.equal(await p.locator('.set-link[aria-current=page]').innerText(), 'Overview');
  await card('braven-agents').getByText('Leader', { exact: true }).waitFor();
  assert.equal(await p.locator('.fm-tag.leader').count(), 1, 'one head');
  assert.deepEqual(await card('macbook').locator('.fm-agent').allInnerTexts(), ['codex', 'claude']);
  assert.equal(await card('Riley’s studio').count(), 1);

  // Looking at a card lights what it is linked to.
  for (const name of ['workshop', 'Riley’s studio', 'office', 'Private network']) {
    await card(name).hover({ position: { x: 5, y: 5 } });
    assert.ok(await card(name).evaluate((c) => c.classList.contains('near')));
    assert.ok(await p.locator('.fm-line.near').count() > 0, name);
    await rest();
  }
  assert.equal(await card('office').evaluate((c) => c.classList.contains('near')), false);
  await p.mouse.move(3, 450);
  assert.equal(await p.locator('.fm.lit').count(), 0);

  await p.getByRole('button', { name: /^Show all/ }).click();
  await rest(2);
  assert.equal(await p.locator('.fm-more').count(), 0);
  assert.equal(await p.locator('.fm-site', { hasText: 'films.' }).getAttribute('target'), '_blank');

  // Each card opens where it is changed.
  for (const [name, at] of [['workshop', '#/fleet/machines'], ['Private network', '#/fleet/network'], ['Riley’s studio', '#/fleet/sharing'], ['Studio link', '#/fleet/network'], ['Cloudflare', '#/settings/public']])
    assert.equal(await card(name!).locator('.fm-name').getAttribute('href'), at);
  await card('workshop').click({ position: { x: 200, y: 20 } });
  await p.locator('.am-card').first().waitFor();
  assert.equal(new URL(p.url()).hash, '#/fleet/machines');
  await rest(2);
  await p.goBack();
  await p.locator('.fm').waitFor();
  await rest();
  const video = p.video();
  await p.context().close();
  await video?.saveAs(`${out}/overview.webm`);

  const follows = await open('fleet-joined');
  assert.equal(await follows.locator('.fm-card.leader .fm-name').innerText(), 'studio');
  await follows.context().close();
  const none = await open('fleet-none');
  assert.equal(await none.locator('.fm-none').count(), 3, 'a way to start each kind of link');
  await none.context().close();

  // A part that fails says so, and the rest still shows.
  const ctx = await browser.newContext({ viewport: size });
  await ctx.addCookies([{ name: 'mock', value: 'fleet-all', url: mock.url }]);
  const lost = await ctx.newPage();
  await lost.route('**/v1/relay/settings', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no"}' }));
  await lost.goto(mock.url + '/#/fleet');
  await lost.locator('.fm-in .fm-lost').waitFor();
  assert.ok(await lost.locator('.fm-in .fm-card').count() > 3);
  await ctx.close();

  await Promise.all(['fleet-all', 'fleet-joined', 'sharing-guest', 'agents-many', 'fleet-none'].map(async (mode) => {
    const q = await open(mode);
    for (const width of [1920, 1440, 1280, 1100, 1024, 900, 820, 390, 320]) {
      await q.setViewportSize({ width, height: 900 });
      await q.waitForTimeout(150);
      const wrong = await q.evaluate(() => {
        const bad: string[] = [];
        if (document.documentElement.scrollWidth > innerWidth) bad.push('sideways scrolling');
        const boxes = [...document.querySelectorAll('.fm-card')].map((c) => c.getBoundingClientRect());
        if (boxes.some((a, i) => boxes.slice(i + 1).some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom))) bad.push('cards overlap');
        for (const e of document.querySelectorAll('.fm-card, .fm-card *, .tabbed .set-link')) if (!e.closest('.fm-ic') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') bad.push(`clipped: ${e.className} ${e.textContent?.slice(0, 30)}`);
        const map = document.querySelector('.fm')!.getBoundingClientRect();
        for (const l of document.querySelectorAll<SVGPathElement>('.fm-line .wire')) {
          const r = l.getBoundingClientRect();
          if (r.left < map.left || r.right > map.right || r.bottom > map.bottom) bad.push('a line runs off');
        }
        return bad;
      });
      assert.deepEqual(wrong, [], `${mode} at ${width}px`);
    }
    await q.context().close();
  }));
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  await browser.close();
  await mock.close();
}
