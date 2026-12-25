// Run with node test/ui/signin-options.ts. Settings > App sign-in: switches and
// the default save at once, Clerk's keys have a Save. Every write is answered here.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  for (const width of [320, 390, 1440]) {
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width, height: 900 } });
    page.setDefaultTimeout(9000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let sent: unknown[] = [];
    let refuse = '';
    const clerk = { id: 'clerk', enabled: true, shared: false, detail: '' };
    const st = {
      default: 'sherlock',
      providers: [{ id: 'sherlock', enabled: true }, clerk, { id: 'custom', enabled: true }],
      usedBy: { custom: ['notes', 'flashdeck'] } as Record<string, string[]>,
    };
    await page.route('**/v1/auth-providers', (r) => {
      if (r.request().method() === 'PUT') {
        const b = r.request().postDataJSON();
        sent.push(b);
        if (refuse) return r.fulfill({ status: 400, json: { error: refuse } });
        if (b.enabled) for (const p of st.providers) p.enabled = b.enabled.includes(p.id);
        if (b.default) st.default = b.default;
        if (b.clerk) Object.assign(clerk, { shared: b.clerk.shared, detail: 'mine.clerk.accounts.dev' });
        if (!clerk.enabled) clerk.shared = false;
      }
      return r.fulfill({ json: st });
    });
    await page.goto(mock.url + '/#/settings/signin');
    const row = (id: string) => page.locator(`.signin-row[data-provider=${id}]`);
    const flip = (id: string) => row(id).locator('.switch');
    const settled = (id: string, on: boolean) => page.locator(`.signin-row[data-provider=${id}][data-on=${on}]`).waitFor();
    const saved = (want: unknown) => {
      assert.deepEqual(sent, [want]);
      sent = [];
    };

    // An option apps use stays on, and says which apps.
    await flip('custom').click();
    await row('custom').getByText('Switch notes and flashdeck to another sign-in option first.').waitFor();
    assert.equal(await flip('custom').isChecked(), true);
    assert.deepEqual(sent, []);

    // A switch saves at once, from the keyboard too, and keeps the keyboard where it was.
    await flip('clerk').focus();
    await page.keyboard.press('Space');
    await settled('clerk', false);
    saved({ enabled: ['sherlock', 'custom'] });
    await page.waitForFunction(() => document.activeElement?.matches('[data-provider=clerk] > .switch'));
    await flip('clerk').click();
    await settled('clerk', true);
    saved({ enabled: ['sherlock', 'custom', 'clerk'] });

    // Another default: the row stays open and takes the tag.
    await row('custom').locator('summary').click();
    await row('custom').getByRole('button', { name: 'Set as default' }).click();
    await row('custom').getByText('Default', { exact: true }).waitFor();
    saved({ default: 'custom' });
    assert.equal(await row('custom').locator('details[open]').count(), 1);
    assert.equal(await page.locator('.signin-row .tag').count(), 1);

    // Clerk: nothing to save until something changes.
    await row('clerk').locator('summary').click();
    const save = row('clerk').getByRole('button', { name: 'Save' });
    assert.equal(await save.count(), 0);
    await page.getByLabel('Share one of your Clerk apps').check();
    await page.getByLabel('Publishable key').fill('pk_test_x');
    await page.getByLabel('Secret key').fill('sk_test_x');

    // Keys being typed outlive a change in another row, and are not saved by it.
    await flip('sherlock').click();
    await settled('sherlock', false);
    saved({ enabled: ['clerk', 'custom'] });
    assert.equal(await page.getByLabel('Publishable key').inputValue(), 'pk_test_x');

    // Refused keys say why and stay; then they save.
    refuse = 'Clerk did not accept these keys';
    await save.click();
    await row('clerk').getByText(refuse).waitFor();
    assert.equal(await page.getByLabel('Secret key').inputValue(), 'sk_test_x');
    refuse = '';
    sent = [];
    await save.click();
    await row('clerk').getByText('mine.clerk.accounts.dev').waitFor();
    saved({ clerk: { shared: true, publishableKey: 'pk_test_x', secretKey: 'sk_test_x' } });
    assert.equal(await page.getByLabel('Secret key').inputValue(), '');

    // Turning Clerk off forgets those keys, so it asks first.
    await flip('clerk').click();
    await page.getByRole('button', { name: 'Turn off and delete keys' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('[data-provider=clerk] > .switch')?.checked);
    assert.deepEqual(sent, []);
    await flip('clerk').click();
    await page.getByRole('button', { name: 'Turn off and delete keys' }).click();
    await settled('clerk', false);
    saved({ enabled: ['custom'] });

    // The last one stays on, and alone it needs no Default tag.
    st.usedBy = {};
    await page.reload();
    await flip('custom').click();
    await row('custom').getByText('Keep at least one sign-in option on.').waitFor();
    assert.equal(await page.locator('.signin-row .tag').count(), 0);

    // A refusal puts the switch back.
    refuse = 'tubd could not save this';
    await flip('sherlock').click();
    await row('sherlock').getByText(refuse).waitFor();
    assert.equal(await flip('sherlock').isChecked(), false);

    // Onboarding: Next saves Clerk's keys, and stays when they are refused.
    refuse = '';
    clerk.enabled = true;
    await page.context().addCookies([{ name: 'mock', value: 'fresh', url: mock.url }]);
    await page.goto(mock.url + '/#/welcome/4');
    await page.reload();
    await row('clerk').locator('summary').click();
    await page.getByLabel('Share one of your Clerk apps').check();
    refuse = 'Clerk needs both keys';
    sent = [];
    await page.getByRole('button', { name: 'Next' }).press('Enter');
    await row('clerk').getByText(refuse).waitFor();
    assert.equal(new URL(page.url()).hash, '#/welcome/4');
    refuse = '';
    await page.getByRole('button', { name: 'Next' }).press('Enter');
    await page.waitForURL('**/#/welcome/5');
    assert.equal(sent.length, 2);

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('sign-in options: ok');
} finally {
  await browser.close();
  await mock.close();
}
