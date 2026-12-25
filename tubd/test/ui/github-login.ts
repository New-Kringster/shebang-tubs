// Run with node test/ui/github-login.ts [chromium|firefox|webkit]. Connecting
// GitHub: the code shows for three seconds, GitHub then opens by itself, and
// the popup closes once GitHub says yes; blocked windows, refusals and reloads.
import assert from 'node:assert/strict';
import { chromium, firefox, webkit, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const engine = process.argv[2] ?? 'chromium';
const mock = await startMock();
const browser = engine === 'firefox' ? await firefox.launch() : engine === 'webkit' ? await webkit.launch()
  : await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });

const CODE = 'WDJB-MJHT';
const pending = { userCode: CODE, verificationUri: 'https://github.com/login/device', expiresAt: new Date(Date.now() + 900_000).toISOString() };

/** A page whose GitHub answers are `state`, and a stand-in github.com. */
async function open(width: number, state: Record<string, unknown>, delay = 0) {
  const ctx = await browser.newContext({ viewport: { width, height: 850 } });
  const calls: string[] = [];
  await ctx.addCookies([{ name: 'mock', value: 'all', url: mock.url }]);
  await ctx.route('https://github.com/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>GitHub</title><script>document.title = String(window.opener)</script>' }));
  await ctx.route(/\/v1\/github(\/connect)?$/, async (r) => {
    const method = r.request().method();
    const at = new URL(r.request().url()).pathname;
    if (method !== 'GET') calls.push(`${method} ${at}`);
    if (method === 'POST') { await new Promise((ok) => setTimeout(ok, delay)); state.pending = pending; delete state.error; }
    if (method === 'DELETE') delete state.pending;
    await r.fulfill({ json: state });
  });
  // Timed inside the page: when the code first shows, and when GitHub is opened.
  await ctx.addInitScript(() => {
    const w = window as unknown as { shown?: number; opened?: number };
    const real = window.open.bind(window);
    window.open = (...args) => { w.opened ??= performance.now(); return real(...args); };
    new MutationObserver(() => { if (document.querySelector('.github-dialog .device-code')) w.shown ??= performance.now(); }).observe(document, { childList: true, subtree: true });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(mock.url + '/#/settings/github');
  return { ctx, page, calls, errors, popup: page.locator('dialog.github-dialog') };
}
const connect = (page: Page, name = 'Connect GitHub') => page.getByRole('button', { name, exact: true }).click();
const block = (page: Page) => page.evaluate(() => { window.open = () => null; });

try {
  for (const width of [320, 390, 1440]) {
    // The code, three seconds, then GitHub by itself, then done.
    const state: Record<string, unknown> = { connected: false, device: true };
    const a = await open(width, state, 400);
    await connect(a.page);
    await a.popup.getByText(CODE).waitFor();
    await a.popup.getByText('Opening GitHub in').waitFor();
    assert.equal(a.ctx.pages().length, 1, 'GitHub is not open yet');
    assert.ok(await a.popup.evaluate((el) => el.scrollWidth <= el.clientWidth), `nothing runs off the side at ${width}`);
    if (engine === 'webkit') {
      // Safari only opens windows right after a press: the button takes over.
      await a.popup.locator('.waiting, .gh-blocked').waitFor();
      if (await a.popup.locator('.gh-blocked').count()) await a.popup.getByRole('button', { name: 'Open GitHub', exact: true }).click();
    }
    await a.popup.getByText('Waiting for your approval').waitFor();
    const took = await a.page.evaluate(() => { const w = window as unknown as { shown: number; opened: number }; return w.opened - w.shown; });
    assert.ok(took >= 2950 && took < 3600, `the code shows for three seconds, not ${took} ms`);
    const github = a.ctx.pages()[1]!;
    await github.waitForURL('https://github.com/login/device');
    assert.equal(await github.title(), 'null', 'GitHub gets no hold on the dashboard');
    Object.assign(state, { connected: true, login: 'braven', via: 'device', at: '2026-12-25T00:00:00Z', pending: undefined });
    await a.popup.waitFor({ state: 'detached' });
    await a.page.locator('details[open] .linked').getByText('braven', { exact: true }).first().waitFor();
    assert.deepEqual(a.calls, ['POST /v1/github/connect']);
    assert.deepEqual(a.errors, []);
    await a.ctx.close();
    console.log('PASS', engine, width, 'code, GitHub, connected');
  }

  // A blocked window: a button opens it.
  const s: Record<string, unknown> = { connected: false, device: true };
  const b = await open(390, s);
  await block(b.page);
  await connect(b.page);
  await b.popup.locator('.gh-blocked').waitFor();
  assert.equal(await b.popup.getByText(CODE).count(), 1, 'the code stays in view');
  await b.page.evaluate(() => { window.open = () => ({}) as Window; });
  await b.popup.getByRole('button', { name: 'Open GitHub', exact: true }).click();
  await b.popup.getByText('Waiting for your approval').waitFor();
  // Cancelled on GitHub: it says so, and can start again.
  delete s.pending;
  s.error = 'you cancelled on GitHub';
  await b.popup.getByText('you cancelled on GitHub').waitFor();
  await b.popup.getByRole('button', { name: 'Try again' }).click();
  await b.popup.getByText('Opening GitHub in').waitFor();

  // Closed before the three seconds: GitHub never opens, and the page keeps the code, with Cancel.
  await b.page.evaluate(() => { window.open = () => { document.title = 'opened'; return null; }; });
  await b.page.keyboard.press('Escape');
  await b.popup.waitFor({ state: 'detached' });
  await b.page.locator('details[open] .github-code').getByText(CODE).waitFor();
  await b.page.waitForTimeout(3300);
  assert.notEqual(await b.page.title(), 'opened');
  await b.page.reload();
  await b.page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await b.page.getByRole('button', { name: 'Connect GitHub', exact: true }).waitFor();
  assert.equal(b.calls.at(-1), 'DELETE /v1/github/connect');
  assert.deepEqual(b.errors, []);
  await b.ctx.close();
  console.log('PASS', engine, 'blocked, cancelled, closed early, reloaded');

  // An account GitHub stopped accepting: connected before and after, so the popup waits for the new sign-in.
  const r: Record<string, unknown> = { connected: true, login: 'braven', via: 'device', at: 'old', refused: true, device: true };
  const c = await open(1440, r);
  await c.page.getByText('braven was signed out').waitFor();
  await c.page.evaluate(() => { window.open = () => ({}) as Window; });
  await connect(c.page, 'Connect again');
  await c.popup.getByText('Waiting for your approval').waitFor();
  await c.page.waitForTimeout(2500);
  assert.equal(await c.popup.count(), 1, 'the old connection does not count as approval');
  delete r.pending;
  delete r.refused;
  r.at = 'new';
  await c.popup.waitFor({ state: 'detached' });
  await c.page.getByRole('button', { name: 'Disconnect' }).waitFor();
  assert.deepEqual(c.errors, []);
  await c.ctx.close();
  console.log('PASS', engine, 'connect again');

  // The row fits a small phone, and a token connects from a popup of its own; a wrong one says so there.
  const u: Record<string, unknown> = { connected: false, device: true };
  const e = await open(320, u);
  await e.ctx.route('**/v1/github/token', (q) => {
    if (q.request().postDataJSON().token !== 'ghp_good') return q.fulfill({ status: 424, json: { error: 'GitHub refused the token' } });
    Object.assign(u, { connected: true, login: 'braven', via: 'token', at: 'now' });
    return q.fulfill({ json: u });
  });
  const row = e.page.locator('.github-row');
  await row.waitFor();
  assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth), 'nothing runs off the row');
  await row.getByRole('button', { name: 'Use a token' }).click();
  const form = e.page.locator('dialog[open]');
  await form.locator('input').fill('ghp_bad');
  await form.getByRole('button', { name: 'Connect', exact: true }).click();
  await form.getByText('GitHub refused the token').waitFor();
  await form.locator('input').fill('ghp_good');
  await form.getByRole('button', { name: 'Connect', exact: true }).click();
  await form.waitFor({ state: 'detached' });
  await row.getByText('braven').waitFor();
  assert.deepEqual(e.errors, []);
  await e.ctx.close();
  console.log('PASS', engine, 'token');
} finally {
  await browser.close();
  await mock.close();
}
