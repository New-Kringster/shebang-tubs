// Run with node test/ui/add-domain.ts. The Add domain popup in Settings, through
// a Cloudflare sign-in and a proxy form. Every write is answered here.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width, height: 850 } });
    page.setDefaultTimeout(9000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const one = { domain: 'example.com', via: 'login', tunnelName: 'tubd-1', status: 'healthy', connections: 4, edges: [], connector: 'running' };
    const base = { enabled: false, connect: true, dashboardAddress: { name: 'tub', public: true, state: 'waiting' } };
    let state: Record<string, unknown> = base;
    await page.route('**/v1/tunnel', (r) => r.fulfill({ json: state }));
    await page.route('**/v1/tunnel/login', (r) => {
      state = { ...base, login: { state: 'waiting', url: mock.url + '/favicon.svg' } };
      return r.fulfill({ json: state });
    });
    await page.route('**/v1/proxies', (r) => r.fulfill({ status: 400, json: { error: 'no such proxy' } }));
    await page.goto(mock.url + '/#/settings/public');
    await page.locator('.address-none').waitFor();
    const popup = page.locator('.domain-dialog');
    const add = page.getByRole('button', { name: 'Add domain' });

    // Back returns to the choices; Escape closes.
    await add.click();
    await popup.getByRole('button', { name: /reverse proxy/ }).click();
    await popup.getByRole('button', { name: 'Back' }).click();
    assert.equal(await popup.locator('.address-way').count(), 2);
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'detached' });

    // A refused proxy says why and keeps what was typed.
    await add.click();
    await popup.getByRole('button', { name: /reverse proxy/ }).click();
    await popup.locator('.kind', { hasText: 'Caddy' }).click();
    await popup.getByLabel('Domain', { exact: false }).first().fill('home.example');
    await popup.getByRole('button', { name: 'Connect', exact: true }).click();
    await popup.getByText('no such proxy').waitFor();
    assert.equal(await popup.getByLabel('Domain', { exact: false }).first().inputValue(), 'home.example');
    await popup.getByRole('button', { name: 'Cancel' }).click();

    // Cloudflare: waits, keeps a half-typed token while the page polls, then closes once the domain is there.
    await add.click();
    await popup.getByRole('button', { name: /on Cloudflare/ }).click();
    const tab = page.waitForEvent('popup');
    await popup.getByRole('button', { name: 'Connect Cloudflare' }).click();
    await (await tab).close();
    await popup.getByText('Waiting for Cloudflare').waitFor();
    await popup.getByText('Use an API token instead').click();
    await popup.locator('input[type=password]').fill('half');
    await page.waitForResponse((r) => r.url().endsWith('/v1/tunnel'));
    await page.waitForTimeout(300);
    assert.equal(await popup.locator('input[type=password]').inputValue(), 'half');

    // Closed while waiting, the list says so and picks it up again.
    await popup.getByRole('button', { name: 'Close' }).click();
    await page.locator('.address-pending').getByRole('button', { name: 'Continue' }).click();
    await popup.getByRole('link', { name: 'Open Cloudflare' }).waitFor();
    state = { ...base, login: { state: 'setting-up' } };
    await popup.locator('.skeleton').waitFor();
    state = { ...base, ...one, enabled: true, tunnels: [one], dashboardAddress: { name: 'tub', host: 'tub.example.com', public: true, state: 'reserved' } };
    await popup.waitFor({ state: 'detached' });
    await page.locator('.address-row', { hasText: 'example.com' }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS ${width} Add domain popup`);
  }
} finally {
  await browser.close();
  await mock.close();
}
