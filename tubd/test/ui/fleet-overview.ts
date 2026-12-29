// Fleet's Overview: how the devices connect, against the stand-in tubd.
// Friends, devices and what goes out stand in that order, each with its line,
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
  await p.locator('.fm-outside :is(.fm-card, .fm-none)').first().waitFor();
  await p.waitForFunction(() => !document.querySelector('.fm .skel-rows'));
  return p;
};
try {
  const p = await open('fleet-all', true);
  const rest = (n = 1) => p.waitForTimeout(out ? 1300 * n : 0);
  const card = (name: string) => p.locator('.fm-card', { has: p.getByText(name, { exact: true }) });
  await rest(2);
  assert.equal(await p.locator('.set-link[aria-current=page]').innerText(), 'Overview');
  assert.deepEqual(await p.locator('.fm-col > h3').allInnerTexts(), ['Friends', 'Your devices', 'External services']);
  const left = (of: string) => p.locator(of).evaluate((e) => e.getBoundingClientRect().left);
  assert.ok(await left('.fm-friends') < await left('.fm-devices') && await left('.fm-devices') < await left('.fm-outside'));
  assert.equal(await card('braven-agents').locator('small').innerText(), 'Fleet leader · Hosts this dashboard');
  assert.equal(await p.locator('.fm-card.leader').count(), 1, 'one head');
  assert.equal(await card('macbook').locator('small').innerText(), 'Private network · SSH');
  // Devices only: no tub, agent or site.
  for (const word of ['claude', 'jellyfin-tub', 'chiambucket-v1.ocrelo.com']) assert.equal(await p.locator('.fm').getByText(word, { exact: true }).count(), 0, word);
  assert.equal(await p.locator('.fm-outside').getByText('Cloudflare', { exact: true }).count(), 1);
  // A line for each card but this machine's own.
  assert.equal(await p.locator('.fm-line').count(), await p.locator('.fm-card:not(.big, .none)').count());
  await rest(2);

  // Each card opens where it is changed.
  for (const [name, at] of [['workshop', '#/fleet/machines'], ['laptop', '#/fleet/network'], ['Riley’s studio', '#/fleet/sharing'], ['Studio link', '#/fleet/network'], ['Cloudflare', '#/settings/public']])
    assert.equal(await card(name!).getAttribute('href'), at);
  await card('workshop').hover();
  await rest();
  await card('workshop').click();
  await p.locator('.mc-row').first().waitFor();
  assert.equal(new URL(p.url()).hash, '#/fleet/machines');
  await rest(2);
  await p.goBack();
  await p.locator('.fm').waitFor();
  await rest();
  const video = p.video();
  await p.context().close();
  await video?.saveAs(`${out}/overview.webm`);

  const follows = await open('fleet-joined');
  assert.equal(await follows.locator('.fm-card.leader strong').innerText(), 'studio');
  await follows.context().close();
  const none = await open('fleet-none');
  assert.equal(await none.locator('.fm-none').count(), 2, 'a way to bring in a friend or go out');
  await none.context().close();

  // A part that fails says so, and the rest still shows.
  const ctx = await browser.newContext({ viewport: size });
  await ctx.addCookies([{ name: 'mock', value: 'fleet-all', url: mock.url }]);
  const lost = await ctx.newPage();
  await lost.route('**/v1/relay/settings', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no"}' }));
  await lost.goto(mock.url + '/#/fleet');
  await lost.locator('.fm-friends .fm-lost').waitFor();
  assert.ok(await lost.locator('.fm-devices .fm-card').count() > 3);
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
