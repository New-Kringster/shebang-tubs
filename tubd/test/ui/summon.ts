// Run with node test/ui/summon.ts. What an agent brings to the owner: a card
// or a few steps in a popup that opens by itself, waits while the owner is
// busy, and tells tubd how it went.
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const ID = 'a5c0ffee1234';

interface Ask { id: string; agent: string; title: string; why: string; steps: Record<string, unknown>[]; results: unknown[]; settled: boolean[]; state: string; quiet?: boolean }
const ask = (steps: Record<string, unknown>[], more: Partial<Ask> = {}): Ask => ({ id: ID, agent: 'claude@laptop', title: String(steps[0]!.title), why: 'Notes can’t deploy.', steps, results: steps.map(() => null), settled: steps.map(() => false), state: 'waiting', ...more });
const GITHUB = { type: 'card', card: 'github', title: 'GitHub' };
const STRIPE = { type: 'secret', key: 'STRIPE_SECRET_KEY', title: 'Your Stripe key', url: 'https://dashboard.stripe.com/apikeys' };
const MAIL = { type: 'secret', key: 'SMTP_PASSWORD', title: 'Your mail password' };
/** A card tubd can't tell is done: the owner says. */
const PLAIN = { type: 'card', card: 'keys', title: 'Shared keys' };
const FLOW = [STRIPE, MAIL, PLAIN];

/** tubd's side of it, shared by every window: what waits, and what the dashboard answered. */
async function open(first: Ask | undefined, { width = 1440, mode = 'all', hash = '#/' } = {}) {
  const tubd = { asks: first ? [first] : [] as Ask[], answers: [] as { state: string; results?: unknown[] }[], keys: [] as { path: string; body: unknown }[], /** Answers of this kind get lost on the way. */ deaf: '', /** How long a key takes to save. */ slow: 0 };
  const ctx = await browser.newContext({ viewport: { width, height: 850 } });
  await ctx.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  await ctx.route('**/v1/ui/requests', (r) => r.fulfill({ json: tubd.asks }));
  await ctx.route('**/v1/ui/requests/*/answer', async (r) => {
    const body = r.request().postDataJSON() as { state: string; results?: unknown[] };
    tubd.answers.push(body);
    if (tubd.deaf === body.state) return r.abort();
    const a = tubd.asks.find((x) => r.request().url().includes(x.id));
    if (!a) return r.fulfill({ status: 409, json: { error: 'that request is over' } });
    a.results = a.results.map((x, i) => x ?? body.results?.[i] ?? null);
    a.state = body.state === 'open' && !a.results.includes(null) ? 'done' : body.state;
    if (a.state !== 'open') tubd.asks = tubd.asks.filter((x) => x !== a);
    await r.fulfill({ json: { state: a.state } });
  });
  await ctx.route('**/v1/keys/*', async (r) => { await new Promise((ok) => setTimeout(ok, tubd.slow)); tubd.keys.push({ path: new URL(r.request().url()).pathname, body: r.request().postDataJSON() }); return r.fulfill({ json: {} }); });
  const errors: string[] = [];
  const window = async (at = hash) => {
    const page = await ctx.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${mock.url}/${at}`);
    return page;
  };
  return { ctx, tubd, errors, window, page: await window() };
}
const popup = (p: Page) => p.locator('dialog.summon[open]');
/** Past the moment in which a stray press is ignored. */
const settle = (p: Page) => p.waitForTimeout(900);
const none = async (p: Page, ms: number) => { await p.waitForTimeout(ms); assert.equal(await popup(p).count(), 0, 'no popup'); };
const button = (p: Page, name: string) => popup(p).getByRole('button', { name, exact: true });

const checks: Record<string, () => Promise<void>> = {
  async 'opens by itself, ignores a stray press, and Escape says no'() {
    const { ctx, tubd, page, errors } = await open(ask([GITHUB]));
    await popup(page).waitFor();
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
    assert.equal(await popup(page).count(), 1, 'a press as it opens does nothing');
    await popup(page).getByText('claude@laptop needs you').waitFor();
    await popup(page).getByText('Notes can’t deploy.').waitFor();
    await settle(page);
    await page.keyboard.press('Escape');
    await popup(page).waitFor({ state: 'detached' });
    await page.getByText('Request closed.').waitFor();
    assert.deepEqual(tubd.answers.map((a) => a.state), ['open', 'closed']);
    await none(page, 5500);
    assert.deepEqual(errors, []);
    await ctx.close();
  },
  async 'a press meant for the page under it, just as it opens, chooses nothing'() {
    const { ctx, tubd, page } = await open(ask([PLAIN]));
    await button(page, 'Done').waitFor();
    // Not Playwright's click(), which waits for the popup to stop moving.
    for (const press of [() => page.evaluate(() => { const b = [...document.querySelectorAll('dialog.summon button')].find((x) => x.textContent === 'Done') as HTMLElement; b.focus(); b.click(); }), () => page.keyboard.press('Enter')]) {
      await press();
      assert.equal(await popup(page).count(), 1);
    }
    assert.deepEqual(tubd.answers.map((a) => a.state), ['open']);
    await settle(page);
    await button(page, 'Done').click();
    await popup(page).waitFor({ state: 'detached' });
    await ctx.close();
  },
  async 'finishes by itself once GitHub is connected'() {
    const { ctx, tubd, page } = await open(ask([GITHUB]), { mode: 'no-github' });
    await button(page, 'Connect GitHub').waitFor();
    await settle(page);
    await button(page, 'Connect GitHub').click();
    await popup(page).getByText('WDJB-MJHT').waitFor();
    tubd.asks[0]!.settled = [true];
    await popup(page).waitFor({ state: 'detached' });
    await page.getByText('Done. claude@laptop can carry on.').waitFor();
    assert.deepEqual(tubd.answers.at(-1), { state: 'done', results: [{ state: 'done' }] });
    await ctx.close();
  },
  async 'a card that was set up already waits for the owner'() {
    const { ctx, tubd, page } = await open(ask([{ type: 'card', card: 'public', title: 'Web addresses' }], { settled: [true] }));
    await popup(page).locator('.lone-card .address-row').first().waitFor();
    await page.waitForTimeout(4500);
    assert.equal(await popup(page).count(), 1);
    await button(page, 'Done').click();
    await popup(page).waitFor({ state: 'detached' });
    assert.equal(tubd.answers.at(-1)!.state, 'done');
    await ctx.close();
  },
  async 'waits in the bar while the owner types or has a popup open'() {
    const { ctx, tubd, page } = await open(undefined, { hash: '#/tubs' });
    await page.evaluate(() => { const i = document.createElement('input'); i.id = 'typing'; document.body.append(i); i.focus(); });
    await page.keyboard.type('half a sen');
    tubd.asks = [ask([GITHUB])];
    const bar = page.locator('.agent-bar:not([hidden])');
    await bar.getByText('needs you: GitHub').waitFor();
    assert.equal(await popup(page).count(), 0);
    await page.evaluate(() => { document.getElementById('typing')!.remove(); const d = document.createElement('dialog'); d.id = 'other'; document.body.append(d); d.showModal(); });
    await none(page, 5500);
    await page.evaluate(() => document.getElementById('other')!.remove());
    await popup(page).waitFor();
    await ctx.close();
  },
  async 'a quiet one waits for a press, and its link opens it'() {
    const { ctx, page } = await open(ask([GITHUB], { quiet: true }));
    const bar = page.locator('.agent-bar:not([hidden])');
    await bar.waitFor();
    await none(page, 5500);
    await bar.getByText('Open', { exact: true }).click();
    await popup(page).waitFor();
    assert.doesNotMatch(page.url(), /ask/, 'the address goes back to where the owner was');
    await ctx.close();
    const b = await open(ask([GITHUB], { quiet: true }), { hash: `#/ask/${ID}` });
    await popup(b.page).waitFor();
    await b.ctx.close();
    const c = await open(undefined, { hash: `#/ask/${ID}` });
    await c.page.getByText('This request is no longer available.').waitFor();
    await c.ctx.close();
  },
  async 'steps: a secret for Shared keys only, skip, and a reload in the middle'() {
    const { ctx, tubd, page } = await open(ask(FLOW));
    await popup(page).getByText('1 of 3').waitFor();
    assert.ok(await button(page, 'Save').isDisabled(), 'nothing typed yet');
    assert.equal(await popup(page).locator('.summon-link').textContent(), 'Open dashboard.stripe.com');
    await popup(page).locator('input[type=password]').fill('sk_live_hidden');
    await settle(page);
    await page.keyboard.press('Enter');
    await popup(page).getByText('2 of 3').waitFor();
    await page.reload();
    await popup(page).getByText('2 of 3').waitFor();
    await settle(page);
    await button(page, 'Skip').click();
    await popup(page).getByText('3 of 3').waitFor();
    await button(page, 'Done').click();
    await popup(page).waitFor({ state: 'detached' });
    assert.deepEqual(tubd.keys, [{ path: '/v1/keys/STRIPE_SECRET_KEY', body: { value: 'sk_live_hidden', about: 'Your Stripe key', create: true } }]);
    assert.doesNotMatch(JSON.stringify(tubd.answers), /sk_live/, 'the agent never gets the key');
    assert.deepEqual(tubd.answers.at(-1), { state: 'done', results: [{ state: 'done' }, { state: 'skipped' }, { state: 'done' }] });
    await ctx.close();
  },
  async 'answered in one window, it closes in the other'() {
    const { ctx, tubd, page, window } = await open(ask([PLAIN]));
    await popup(page).waitFor();
    const second = await window();
    await popup(second).waitFor();
    await settle(second);
    await button(second, 'Done').click();
    await page.bringToFront();
    await popup(page).waitFor({ state: 'detached' });
    assert.deepEqual(tubd.answers.filter((a) => a.state !== 'open').map((a) => a.state), ['done'], 'the first window says nothing more');
    await ctx.close();
  },
  async 'a step answered in one window is answered in the other'() {
    const { ctx, tubd, page, window } = await open(ask(FLOW));
    await popup(page).getByText('1 of 3').waitFor();
    const second = await window();
    await popup(second).locator('input').fill('sk');
    await settle(second);
    await button(second, 'Save').click();
    await popup(second).getByText('2 of 3').waitFor();
    await button(second, 'Skip').click();
    await page.bringToFront();
    await popup(page).getByText('3 of 3').waitFor();
    assert.deepEqual(tubd.asks[0]!.results, [{ state: 'done' }, { state: 'skipped' }, null]);
    await ctx.close();
  },
  async 'Skip can’t overtake a key being saved'() {
    const { ctx, tubd, page } = await open(ask([STRIPE, MAIL]));
    tubd.slow = 1200;
    await popup(page).locator('input[type=password]').fill('sk_live_hidden');
    await button(page, 'Save').click();
    assert.ok(await button(page, 'Skip').isDisabled());
    await popup(page).getByText('2 of 2').waitFor();
    assert.deepEqual(tubd.asks[0]!.results, [{ state: 'done' }, null], 'the next step is still the owner’s');
    await ctx.close();
  },
  async 'closing that tubd did not hear comes back in the bar'() {
    const { ctx, tubd, page } = await open(ask([GITHUB]));
    await popup(page).waitFor();
    await settle(page);
    tubd.deaf = 'closed';
    await page.keyboard.press('Escape');
    await page.locator('.agent-bar:not([hidden])').getByText('needs you: GitHub').waitFor();
    await none(page, 5500);
    await ctx.close();
  },
  async 'the one that was asked for opens over another, and keeps working'() {
    const other = ask([MAIL]);
    const { ctx, tubd, page } = await open(other, { mode: 'no-github' });
    await popup(page).getByText('Your mail password').waitFor();
    tubd.asks.push(ask([GITHUB], { id: 'b5c0ffee1234', quiet: true }));
    await page.evaluate(() => { location.hash = '#/ask/b5c0ffee1234'; });
    await popup(page).locator('.gh-ask').waitFor();
    assert.equal(await popup(page).count(), 1);
    tubd.asks[1]!.settled = [true];
    await popup(page).waitFor({ state: 'detached' });
    assert.deepEqual(tubd.asks.map((a) => a.id), [other.id], 'the other still waits');
    await ctx.close();
  },
  async 'the restarts that wait are reviewed and begun in the popup'() {
    const { ctx, page, errors } = await open(ask([{ type: 'card', card: 'updates', title: 'Updates' }]), { mode: 'restarts-waiting' });
    let said: Record<string, unknown> = {};
    const sent: unknown[] = [];
    await ctx.route((url) => url.pathname === '/v1/updates', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), ...said } });
    });
    await ctx.route('**/v1/updates/finish', (route) => {
      sent.push(route.request().postDataJSON());
      said = { waiting: undefined, restarts: { running: true, tub: 'jellyfin' } };
      return route.fulfill({ json: { started: true } });
    });
    const row = popup(page).locator('.restarts');
    await row.getByText('6 tubs need a restart to finish updating').waitFor();
    await settle(page);
    await row.getByRole('button', { name: 'Review' }).click();
    const asked = page.locator('.confirm-dialog');
    await asked.getByText('Restart these 6 tubs now?').waitFor();
    await asked.getByRole('button', { name: 'Restart' }).click();
    await row.getByText('Restarting jellyfin…').waitFor();
    assert.deepEqual(sent, [{ tubs: ['beadreader', 'flashdeck', 'jellyfin', 'notes', 'radarr', 'sonarr'] }]);
    said = { waiting: [], restarts: { running: false } };
    await row.getByText('Update complete').waitFor();
    assert.equal(await popup(page).count(), 1, 'the popup is still there');
    assert.deepEqual(errors, []);
    await ctx.close();
  },
  async 'GitHub, connected already, can be disconnected'() {
    const { ctx, page } = await open(ask([GITHUB], { settled: [true] }));
    await button(page, 'Disconnect').waitFor();
    await button(page, 'Done').waitFor();
    await ctx.close();
  },
  async 'what an agent writes is text'() {
    const { ctx, page, errors } = await open(ask([{ type: 'secret', key: 'K', title: '<img src=x onerror=alert(1)>' }], { agent: '<b>x</b>', why: '<script>alert(1)</script>' }));
    await popup(page).waitFor();
    assert.equal(await popup(page).locator('img, script, b').count(), 0);
    await popup(page).getByText('<script>alert(1)</script>').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  },
  async 'fits every width'() {
    for (const width of [320, 390]) for (const step of [GITHUB, STRIPE, { type: 'card', card: 'services', title: 'Shebang services' }, { type: 'card', card: 'tub-limits', tub: 'flashdeck', title: 'Limits' }]) {
      const { ctx, page } = await open(ask([step]), { width, mode: 'no-github' });
      await popup(page).locator(step === GITHUB ? '.gh-ask' : step.type === 'card' ? '.lone-card' : 'input').waitFor();
      await page.waitForTimeout(300);
      assert.ok(await popup(page).evaluate((d) => d.scrollWidth <= d.clientWidth), `${String(step.title)} runs off the side at ${width}`);
      await ctx.close();
    }
  },
};

const only = process.argv[2];
const todo = Object.entries(checks).filter(([name]) => !only || name.includes(only));
let bad = 0;
try {
  // Two at a time: a few windows, not a machine full of them.
  await Promise.all([0, 1].map(async () => {
    for (let c; (c = todo.shift()); ) {
      try { await c[1](); console.log(`ok   ${c[0]}`); } catch (e) { bad++; console.log(`FAIL ${c[0]}\n     ${(e as Error).message.split('\n').slice(0, 6).join('\n     ')}`); }
    }
  }));
} finally {
  await browser.close();
  await mock.close();
}
if (bad) process.exit(1);
