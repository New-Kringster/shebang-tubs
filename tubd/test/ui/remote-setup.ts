// Run with node test/ui/remote-setup.ts [folder for a video]. A new setup
// starts with remote control on and asks Shebang once on the way out. Tubs
// picks the fleet role, so neither setup nor Connect mentions one.
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { startMock } from './mock.ts';

const out = process.argv[2];
const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];
type Write = { path: string; data: Record<string, unknown> | null };
async function open(mode: string, hash: string, o: { film?: boolean; fail?: boolean; width?: number } = {}) {
  const size = { width: o.width ?? 1440, height: 900 };
  const ctx = await browser.newContext({ viewport: size, ...(o.film && out ? { recordVideo: { dir: out, size } } : { reducedMotion: 'reduce' }) });
  await ctx.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
  const writes: Write[] = [];
  await ctx.route(/\/v1\/(connect|onboarding|leader)/, async r => {
    const q = r.request();
    if (q.method() !== 'GET') writes.push({ path: new URL(q.url()).pathname, data: q.postDataJSON() });
    if (o.fail && q.url().endsWith('/sign-in')) return r.fulfill({ status: 502, json: { error: 'could not reach Shebang' } });
    // The fixture would keep the machine linked for the next page.
    if (q.url().endsWith('/sign-in')) return r.fulfill({ json: { url: '/?mock-connected=1' + q.postDataJSON().back } });
    return r.continue();
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(mock.url + '/' + hash);
  return { ctx, p, writes };
}
const main = (p: Page) => p.locator('.wizard-nav .btn-primary');
const choice = (p: Page) => p.getByRole('switch', { name: 'Allow remote control' });
const rest = (p: Page, film?: boolean) => p.waitForTimeout(film && out ? 1400 : 0);
try {
  // On from the start: the button says what comes next, and the terms are beside it.
  {
    const { ctx, p, writes } = await open('fresh', '#/welcome/1', { film: true });
    await choice(p).waitFor();
    await rest(p, true);
    assert.equal(await choice(p).isChecked(), true);
    assert.equal(await main(p).innerText(), 'Approve with Shebang');
    await p.locator('.setup-remote').getByRole('button', { name: 'Shebang services terms' }).waitFor();
    assert.doesNotMatch(await p.locator('main').innerText(), /leader|node|role/i);
    await choice(p).click();
    assert.equal(await main(p).innerText(), 'Open dashboard');
    await rest(p, true);
    await choice(p).click();
    await rest(p, true);
    await main(p).click();
    await p.waitForURL('**/?mock-connected=1#/');
    const signIn = writes.find(w => w.path.endsWith('/sign-in'))!.data!;
    assert.deepEqual([signIn.scope, signIn.back, signIn.agree, typeof signIn.terms, signIn.role], ['manage', '#/', true, 'string', undefined]);
    assert.ok(writes.some(w => w.path === '/v1/onboarding'), 'setup is finished before leaving for Shebang');
    await rest(p, true);
    const video = p.video();
    await ctx.close();
    if (out) await video?.saveAs(`${out}/setup.webm`);
  }
  // Off: straight to the dashboard, nothing asked.
  {
    const { ctx, p, writes } = await open('fresh', '#/welcome/1', { width: 390 });
    await choice(p).click();
    const done = p.waitForResponse(r => r.url().endsWith('/v1/onboarding'));
    await main(p).click();
    await done;
    assert.ok(!writes.some(w => w.path.startsWith('/v1/connect')));
    await ctx.close();
  }
  // On to the optional steps: approved first, then the next step.
  {
    const { ctx, p, writes } = await open('fresh', '#/welcome/1');
    await choice(p).waitFor();
    await p.getByRole('button', { name: 'Optional setup' }).click();
    await p.waitForURL('**/?mock-connected=1#/welcome/2');
    assert.equal(writes.find(w => w.path.endsWith('/sign-in'))!.data!.back, '#/welcome/2');
    assert.ok(!writes.some(w => w.path === '/v1/onboarding'));
    await ctx.close();
  }
  // Shebang out of reach: said once, switched off, and never in the way of finishing.
  {
    const { ctx, p, writes } = await open('fresh', '#/welcome/1', { fail: true });
    await choice(p).waitFor();
    await main(p).click();
    await p.getByText('could not reach Shebang').first().waitFor();
    assert.equal(await choice(p).isChecked(), false);
    assert.ok(!writes.some(w => w.path === '/v1/onboarding'));
    const done = p.waitForResponse(r => r.url().endsWith('/v1/onboarding'));
    await main(p).click();
    await done;
    await ctx.close();
  }
  // An existing machine that opens the step again is never offered it switched on.
  {
    const { ctx, p } = await open('connect-off', '#/welcome/1');
    await main(p).waitFor();
    assert.equal(await p.locator('.setup-remote').count(), 0);
    assert.equal(await main(p).innerText(), 'Open dashboard');
    await ctx.close();
  }
  // Connect: the switch and one closed fold. Off stays off until pressed.
  for (const [mode, on] of [['connect-off', false], ['connect-manage', true]] as const) {
    const { ctx, p } = await open(mode, '#/fleet/connect', { film: mode === 'connect-manage' });
    await choice(p).waitFor();
    if (out) await p.locator('.connect-body').scrollIntoViewIfNeeded();
    await rest(p, true);
    assert.equal(await choice(p).isChecked(), on);
    const card = p.locator('.connect-body');
    assert.doesNotMatch(await card.innerText(), /leader|node|role|mesh/i);
    await p.locator('.connect-rows .set-more summary').click();
    await card.getByText('Invite a device').waitFor();
    assert.equal(await card.getByRole('button', { name: 'Join', exact: true }).count(), on ? 0 : 1, 'in a fleet already');
    await rest(p, true);
    const video = p.video();
    await ctx.close();
    if (out && on) await video?.saveAs(`${out}/connect.webm`);
  }
  assert.deepEqual(errors, []);
  console.log('Remote control starts on in a new setup, asks once, and nobody picks a role.');
} finally {
  await browser.close();
  await mock.close();
}
