// Run with node test/ui/setup.ts. An app's setup on first launch: its popup
// opens by itself, saves each answer as it is given, and can be put aside and
// finished from the app's own page.
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });

type Step = Record<string, unknown> & { id: string; title: string };
interface Setup { steps: Step[]; saved?: string[]; hold?: boolean; update?: boolean; later?: boolean; quiet?: boolean }
interface Answer { step?: string; state: string; answer?: unknown; saved?: string[] }

const PLAN: Step = { id: 'PLAN', type: 'choice', key: 'PLAN', title: 'How should people pay?', required: true, options: [{ id: 'once', label: 'Once' }, { id: 'monthly', label: 'Every month' }] };
const NAME: Step = { id: 'SHOP_NAME', type: 'text', key: 'SHOP_NAME', title: 'What is it called?' };
const STRIPE: Step = { id: 'STRIPE_SECRET_KEY', type: 'secret', key: 'STRIPE_SECRET_KEY', title: 'Your Stripe key', url: 'https://dashboard.stripe.com/apikeys', required: true };
const PAYOUTS: Step = { id: 'todo-1', type: 'todo', title: 'Turn on payouts' };
const ADDRESS: Step = { id: 'card-tub-addresses', type: 'card', card: 'tub-addresses', title: 'Addresses', required: true };
const VALUES: Step = { id: 'values', type: 'values', title: 'Settings', required: true, fields: [{ key: 'OPENAI_API_KEY', hidden: true, required: true }, { key: 'SMTP_HOST', about: 'Your mail server' }] };

/** tubd's side of it, shared by every window. */
async function open(first: Setup | undefined, { width = 1440, mode = 'setup-later', hash = '#/' } = {}) {
  const tubd = { setup: first, answers: [] as Answer[] };
  const ctx = await browser.newContext({ viewport: { width, height: 850 } });
  await ctx.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  await ctx.route('**/v1/ui/requests', (r) => {
    const s = tubd.setup;
    return r.fulfill({ json: s?.steps.length ? [{ id: 'setup-flashdeck', tub: 'flashdeck', agent: 'flashdeck', title: 'Set up', why: '', state: 'waiting', saved: [], ...s, results: s.steps.map(() => null), settled: s.steps.map(() => false) }] : [] });
  });
  await ctx.route('**/v1/tubs/flashdeck/setup', async (r) => {
    const a = r.request().postDataJSON() as Answer;
    tubd.answers.push(a);
    const s = tubd.setup;
    if (!s) return r.fulfill({ json: { state: 'done' } });
    if (a.state === 'later') { s.later = true; return r.fulfill({ json: { state: 'later' } }); }
    s.steps = s.steps.filter((x) => x.id !== a.step);
    if (s.steps.length) return r.fulfill({ json: { state: 'open' } });
    tubd.setup = undefined;
    return r.fulfill({ json: { state: 'done', starts: !!s.hold, updates: !!s.update } });
  });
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
const settle = (p: Page) => p.waitForTimeout(900);
const none = async (p: Page, ms: number) => { await p.waitForTimeout(ms); assert.equal(await popup(p).count(), 0, 'no popup'); };
const button = (p: Page, name: string) => popup(p).getByRole('button', { name, exact: true });
// Presses in a popup's first moment do nothing.
const ready = (p: Page) => p.locator('dialog.summon[open]:not([data-hold])');
const press = (p: Page, name: string) => ready(p).getByRole('button', { name, exact: true }).click();
const pick = (p: Page, label: string) => ready(p).locator('.head-choice', { hasText: label }).click();
const gone = (p: Page) => popup(p).waitFor({ state: 'detached' });

const checks: Record<string, () => Promise<void>> = {
  async 'opens by itself, saves every answer, and starts the app'() {
    const { ctx, tubd, page, errors } = await open({ hold: true, steps: [PLAN, NAME, STRIPE, PAYOUTS] });
    await popup(page).getByText('Set up flashdeck · 1 of 4').waitFor();
    assert.equal(await button(page, 'Skip').count(), 0, 'it can’t do without this one');
    assert.ok(await button(page, 'Next').isDisabled());
    await pick(page, 'Every month');
    await press(page, 'Next');
    await popup(page).getByText('2 of 4').waitFor();
    await press(page, 'Skip');
    await popup(page).getByText('3 of 4').waitFor();
    assert.equal(await popup(page).locator('.head-choice').count(), 0, 'no saved key to offer');
    await popup(page).getByText('Only flashdeck gets it.').waitFor();
    await popup(page).locator('input[type=password]').fill('sk_live_x');
    await page.keyboard.press('Enter');
    await popup(page).getByText('4 of 4').waitFor();
    await press(page, 'Start');
    await gone(page);
    await page.getByText('flashdeck is starting.').waitFor();
    assert.deepEqual(tubd.answers, [
      { step: 'PLAN', state: 'done', answer: 'monthly' }, { step: 'SHOP_NAME', state: 'skipped' },
      { step: 'STRIPE_SECRET_KEY', state: 'done', answer: 'sk_live_x' }, { step: 'todo-1', state: 'done' },
    ]);
    assert.deepEqual(errors, []);
    await ctx.close();
  },
  async 'a saved key is offered, and goes only when chosen'() {
    for (const [choice, sent] of [['Use my saved key', { saved: ['STRIPE_SECRET_KEY'] }], ['Use another key', { answer: 'sk_other' }]] as const) {
      const { ctx, tubd, page } = await open({ hold: true, saved: ['STRIPE_SECRET_KEY'], steps: [STRIPE] });
      await popup(page).locator('.head-choice').first().waitFor();
      assert.ok(await button(page, 'Start').isDisabled(), 'nothing is chosen for the owner');
      assert.equal(await popup(page).locator('input').isVisible(), false);
      await pick(page, choice);
      if ('answer' in sent) await popup(page).locator('input').fill(sent.answer);
      await press(page, 'Start');
      await gone(page);
      assert.deepEqual(tubd.answers, [{ step: 'STRIPE_SECRET_KEY', state: 'done', ...sent }]);
      await ctx.close();
    }
  },
  async 'an app with only needs asks for them together'() {
    const { ctx, tubd, page } = await open({ hold: true, saved: ['OPENAI_API_KEY'], steps: [VALUES] });
    const fields = popup(page).locator('.summon-value');
    await fields.first().waitFor();
    assert.deepEqual(await fields.locator('input').evaluateAll((all) => all.map((i) => (i as HTMLInputElement).type)), ['password', 'text']);
    await popup(page).getByText('Your mail server · Optional').waitFor();
    await fields.nth(1).locator('input').fill('mail.example.com');
    assert.ok(await button(page, 'Start').isDisabled(), 'the required one is still empty');
    await press(page, 'Use my saved key');
    await press(page, 'Start');
    await gone(page);
    assert.deepEqual(tubd.answers, [{ step: 'values', state: 'done', answer: { SMTP_HOST: 'mail.example.com' }, saved: ['OPENAI_API_KEY'] }]);
    await ctx.close();
  },
  async 'closed, it keeps what was answered and waits on the app’s page'() {
    const { ctx, tubd, page } = await open({ hold: true, steps: [PLAN, PAYOUTS] }, { hash: '#/tub/flashdeck' });
    await popup(page).waitFor();
    await settle(page);
    await pick(page, 'Once');
    await press(page, 'Next');
    await popup(page).getByText('Turn on payouts').waitFor();
    await page.keyboard.press('Escape');
    await gone(page);
    await page.getByText('Finish setup any time from flashdeck’s page.').waitFor();
    await none(page, 5500);
    assert.equal(await page.locator('.agent-bar:not([hidden])').count(), 0, 'nor in the bar');
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click();
    await popup(page).getByText('Turn on payouts').waitFor();
    await press(page, 'Start');
    await gone(page);
    assert.deepEqual(tubd.answers.map((a) => a.state), ['done', 'later', 'done']);
    await ctx.close();
  },
  async 'asks what another version added, and can be opened again after'() {
    const { ctx, tubd, page } = await open({ hold: true, steps: [PLAN] });
    await popup(page).waitFor();
    await pick(page, 'Once');
    // Redeployed as the owner answers: tubd has one more.
    tubd.setup!.steps.push(NAME);
    await press(page, 'Start');
    await popup(page).getByText('What is it called?').waitFor();
    await popup(page).getByText('2 of 2').waitFor();
    await popup(page).locator('input').fill('Shop');
    await press(page, 'Start');
    await page.getByText('flashdeck is starting.').waitFor();
    assert.deepEqual(tubd.answers.map((a) => a.step), ['PLAN', 'SHOP_NAME']);
    await ctx.close();
  },
  async 'a field another version adds shows up, and what was typed stays'() {
    const { ctx, tubd, page } = await open({ hold: true, saved: ['OPENAI_API_KEY'], steps: [structuredClone(VALUES)] });
    const field = (key: string) => popup(page).locator(`.summon-value input[name=${key}]`);
    await field('SMTP_HOST').waitFor();
    await press(page, 'Use my saved key');
    await field('SMTP_HOST').fill('mail.example.com');
    (tubd.setup!.steps[0]!.fields as object[]).push({ key: 'PORT', required: true });
    await field('PORT').waitFor();
    assert.equal(await field('SMTP_HOST').inputValue(), 'mail.example.com');
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement).name), 'SMTP_HOST', 'the cursor too');
    assert.ok(await button(page, 'Start').isDisabled());
    await field('PORT').fill('25');
    await press(page, 'Start');
    await gone(page);
    assert.deepEqual(tubd.answers, [{ step: 'values', state: 'done', answer: { SMTP_HOST: 'mail.example.com', PORT: '25' }, saved: ['OPENAI_API_KEY'] }]);
    await ctx.close();
  },
  async 'one that did not start says so, leads to why, and starts again'() {
    const { ctx, page } = await open(undefined, { mode: 'setup-failed', hash: '#/tub/flashdeck' });
    await page.getByText('Couldn’t start after setup').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Finish setup', exact: true }).count(), 0);
    assert.ok(await page.locator('.hero-actions').getByRole('button', { name: 'Start', exact: true }).isEnabled());
    await page.getByRole('link', { name: 'See why' }).click();
    await page.waitForURL(/#\/tub\/flashdeck\/deploys/);
    await ctx.close();
  },
  async 'an agent still filling it in is not interrupted'() {
    const { ctx, page } = await open({ hold: true, quiet: true, steps: [NAME] });
    await page.locator('.agent-bar:not([hidden])').getByText('Set up flashdeck').waitFor();
    await none(page, 5500);
    await ctx.close();
  },
  async 'answered in one window, it moves on and closes in the other'() {
    const { ctx, tubd, page, window } = await open({ hold: true, steps: [PLAN, NAME] });
    await popup(page).waitFor();
    const second = await window();
    await popup(second).waitFor();
    await pick(second, 'Once');
    await press(second, 'Next');
    await popup(second).locator('input').fill('Shop');
    await page.bringToFront();
    await popup(page).getByText('2 of 2').waitFor();
    await second.bringToFront();
    await press(second, 'Start');
    await page.bringToFront();
    await gone(page);
    assert.equal(tubd.answers.length, 2, 'the first window says nothing');
    await ctx.close();
  },
  async 'a card moves on when tubd sees it is done'() {
    const { ctx, tubd, page } = await open({ hold: true, steps: [ADDRESS, NAME] });
    await popup(page).locator('.lone-card').waitFor();
    assert.equal(await button(page, 'Next').count() + await button(page, 'Skip').count(), 0);
    tubd.setup!.steps = [NAME];
    await popup(page).getByText('What is it called?').waitFor();
    assert.deepEqual(tubd.answers, []);
    await ctx.close();
  },
  async 'an update says so, and goes out after the last answer'() {
    const { ctx, page } = await open({ update: true, steps: [VALUES] });
    await popup(page).getByText('flashdeck has an update').waitFor();
    await popup(page).locator('input[type=password]').fill('k');
    await press(page, 'Done');
    await page.getByText('Updating flashdeck.').waitFor();
    await ctx.close();
  },
  async 'a link to one that is finished says so'() {
    const { ctx, page } = await open(undefined, { hash: '#/ask/setup-flashdeck' });
    await page.getByText('Nothing left to set up.').waitFor();
    await ctx.close();
  },
  async 'what an app writes is text'() {
    const bad = '<img src=x onerror=alert(1)>';
    const { ctx, page, errors } = await open({ hold: true, steps: [{ ...PLAN, title: bad, about: '<b>x</b>', options: [{ id: 'a', label: bad, about: bad }, { id: 'b', label: 'b' }] }] });
    await popup(page).waitFor();
    assert.equal(await popup(page).locator('img, b').count(), 0);
    assert.equal(await popup(page).getByText(bad).count(), 3);
    assert.deepEqual(errors, []);
    await ctx.close();
  },
  async 'fits every width'() {
    const long = 'A_VERY_LONG_SETTING_NAME_THAT_SOMEBODY_ELSE_CHOSE_FOR_THEIR_OWN_APP_KEY';
    const steps: Step[] = [PLAN, { ...STRIPE, key: long, id: long }, { ...VALUES, fields: [{ key: long, hidden: true, about: 'x'.repeat(200) }] }, ADDRESS];
    for (const width of [320, 390]) for (const step of steps) {
      const { ctx, page } = await open({ hold: true, saved: [long], steps: [step] }, { width });
      await popup(page).locator('.head-choice, .summon-value, .lone-card').first().waitFor();
      await page.waitForTimeout(300);
      assert.ok(await popup(page).evaluate((d) => d.scrollWidth <= d.clientWidth), `${step.title} runs off the side at ${width}`);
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
