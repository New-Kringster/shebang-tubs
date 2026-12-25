// Run with node test/ui/icons.ts. A tub without an icon of its own shows its
// app's logo, or its first letter on a colour that comes from its name.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const names = ['beadreader', 'trips', 'recipes', 'flashdeck', 'pagecheck', 'dotcheck', 'blog', 'shop', 'wiki', 'bot', 'api', 'lab'];
  const tub = (name: string, more = {}) => ({ name, port: 20100, url: 'http://192.168.1.5:20100', createdAt: '2026-11-25T10:00:00Z',
    publics: [{ service: 'app', port: 80, hostPort: 20100, url: 'http://192.168.1.5:20100', addresses: [] }],
    services: [{ service: 'app', state: 'running', health: '', exitCode: 0 }], ...more });
  await page.route((u: URL) => u.pathname === '/v1/tubs', route => route.fulfill({ json: [
    ...names.map(n => tub(n)),
    tub('films', { app: 'jellyfin' }),
    tub('gone', { app: 'no-such-app' }),
    tub('picked', { app: 'jellyfin', icon: 'rocket', color: '#ffd23f' }),
  ] }));
  const mark = (name: string) => page.locator(`.tile[data-tub="${name}"] > .mark`);

  await page.goto(mock.url + '/#/tubs');
  await page.waitForSelector('.tile[data-tub="lab"]');
  const colors = new Set<string>();
  for (const name of names) {
    assert.equal(await mark(name).locator('.letter').textContent(), name[0]!.toUpperCase());
    const color = await mark(name).evaluate(el => (el as HTMLElement).style.getPropertyValue('--c'));
    assert.match(color, /^#[0-9a-f]{6}$/, `${name} has a colour`);
    colors.add(color);
  }
  assert.ok(colors.size >= 5, 'names spread over the colours');
  assert.equal(await mark('lab').locator('text').evaluate(el => getComputedStyle(el).fontWeight), '700');
  assert.equal(await mark('films').locator('img').getAttribute('src'), '/template-icons/jellyfin.png');
  // A logo that doesn't load gives way to the letter; an icon someone picked wins over the logo.
  await mark('gone').locator('.letter').waitFor();
  assert.equal(await mark('gone').locator('img').count(), 0);
  assert.equal(await mark('picked').locator('img').count(), 0);
  assert.match(await mark('picked').getAttribute('class') ?? '', /solid pale/);

  // The overview uses the same marks, and its status dots keep their own colour.
  await page.goto(mock.url + '/#/overview');
  await page.waitForSelector('.quick-tub');
  assert.equal(await page.locator('.app-links a', { hasText: 'films' }).locator('img').getAttribute('src'), '/template-icons/jellyfin.png');
  const dots = await page.locator('.quick-tub .dot').evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
  assert.equal(new Set(dots).size, 1, 'running tubs share one dot colour, whatever their icon');
  assert.deepEqual(errors, []);
  console.log('Icons: logos, letters, colours and fallbacks passed.');
} finally {
  await browser.close();
  await mock.close();
}
