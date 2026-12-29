// Turning features off and on in the real dashboard: what each asks, what leaves the sidebar, and the CDN's page meanwhile.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const errors: string[] = [];
try {
  const open = async (hash: string, mode = '') => {
    const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 860 } });
    if (mode) await context.addCookies([{ name: 'mock', value: mode, url: mock.url }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(mock.url + '/' + hash);
    return page;
  };
  const inRail = (p: Awaited<ReturnType<typeof open>>) => p.locator('.rail [data-nav=cdn]').isVisible();
  const searched = async (p: Awaited<ReturnType<typeof open>>) => {
    await p.click('#goto');
    await p.fill('.goto input', 'functions');
    const labels = await p.locator('.goto-label').allTextContents();
    await p.locator('dialog.goto').evaluate((d) => (d as HTMLDialogElement).close());
    return labels.includes('CDN & Functions');
  };

  /** The CDN's switch. */
  const CDN = '.features .switch[aria-label="CDN & Functions"]';
  const page = await open('#/settings/features');
  const sw = page.locator(CDN);
  await sw.waitFor();
  assert.ok(await inRail(page) && await searched(page));

  // It asks, and closing the question leaves everything as it was.
  await sw.click();
  assert.match(await page.locator('.confirm-dialog').innerText(), /CDN & Functions[\s\S]*6 links will stop working/);
  await page.keyboard.press('Escape');
  await page.locator('.confirm-dialog').waitFor({ state: 'detached' });
  assert.ok(await sw.isChecked());
  assert.ok(await inRail(page));

  await sw.click();
  await page.locator('.confirm-dialog .btn-danger').click();
  await page.waitForFunction((at) => !document.querySelector<HTMLInputElement>(at)?.checked, CDN);
  assert.equal(await inRail(page), false, 'its page leaves the sidebar');
  assert.equal(await searched(page), false, 'and the search');

  // Its old address says it is off, and offers to turn it on.
  await page.evaluate(() => { location.hash = '#/cdn'; });
  await page.locator('.cdn-off h1:text("is off")').waitFor();
  await page.locator('.cdn-off .btn').click();
  await page.locator('.cdn-item').first().waitFor();
  assert.ok(await inRail(page) && await searched(page));

  // Every feature says in its own words what it is for and what turning it off does. This one has no page to hide.
  await page.evaluate(() => { location.hash = '#/settings/features'; });
  const logins = page.locator('.features .switch[aria-label="Private registry access"]');
  await logins.waitFor();
  assert.match(await page.locator('.features').innerText(), /Use saved logins to download private images for your apps/);
  await logins.click();
  assert.match(await page.locator('.confirm-dialog').innerText(), /Private registry access[\s\S]*2 logins will stay saved, but apps/);
  await page.locator('.confirm-dialog .btn-danger').click();
  await page.waitForFunction(() => !document.querySelector<HTMLInputElement>('.features .switch[aria-label="Private registry access"]')?.checked);
  assert.ok(await sw.isChecked() && await inRail(page));
  await logins.click();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.features .switch[aria-label="Private registry access"]:not(:disabled)')?.checked);

  // One with a switch of its own elsewhere is listed only while it isn't running.
  const names = (p: Awaited<ReturnType<typeof open>>) => p.locator('.features strong').allTextContents();
  assert.deepEqual(await names(page), ['CDN & Functions', 'GitHub', 'Visitor analytics', 'Alerts', 'Private registry access', 'Sharing', 'SSH for agents']);
  const away = await open('#/settings/features', 'offsite-off');
  const copies = away.locator('.features .switch[aria-label="Off-site copies"]');
  await copies.waitFor();
  assert.equal(await copies.isChecked(), false);
  await copies.click();
  await copies.waitFor({ state: 'detached' });
  const unread = await open('#/settings/features', 'offsite-failed');
  await unread.locator('.features :text("The off-site settings can’t be read")').waitFor();

  // Its own card says the same, and turns it on: no error, and nothing only an agent could use.
  const card = (p: Awaited<ReturnType<typeof open>>) => p.locator('.fold[data-title="Off-site copies"]');
  const own = await open('#/settings/offsite', 'offsite-off-card');
  await card(own).getByRole('button', { name: 'Turn on' }).waitFor();
  assert.equal(await card(own).locator('.fold-status').textContent(), 'Off');
  assert.equal(await card(own).locator('.form-error').count(), 0);
  assert.deepEqual((await names(own)).at(-1), 'Off-site copies');
  await card(own).getByRole('button', { name: 'Turn on' }).click();
  await card(own).getByRole('button', { name: 'Change' }).waitFor();
  await own.waitForFunction(() => ![...document.querySelectorAll('.features strong')].some((x) => x.textContent === 'Off-site copies'));
  const cut = await open('#/settings/offsite', 'offsite-failed');
  await card(cut).getByRole('button', { name: 'Try again' }).click();
  await card(cut).locator(':text("The off-site settings can’t be read")').waitFor();
  await card(cut).getByRole('button', { name: 'Try again', disabled: false }).waitFor();

  // Visitor analytics off: a tub's Usage says so and turns it on, and its Settings too.
  const visits = await open('#/tub/flashdeck/usage', 'visits-off');
  const people = visits.locator('.an-body');
  await people.getByText('Visitor analytics is off').waitFor();
  assert.equal(await visits.locator('.form-error').count(), 0);
  await people.getByRole('button', { name: 'Turn on' }).click();
  await people.locator('.an-figures').first().waitFor();

  // GitHub off: its card, an app that follows a repository and the repository picker say so, and each turns it on.
  const hub = await open('#/settings/github', 'github-off-card');
  const hubCard = hub.locator('.fold[data-title="GitHub"]');
  await hubCard.getByText('GitHub is off').waitFor();
  assert.equal(await hubCard.locator('.fold-status').textContent(), 'Off');
  await hubCard.getByRole('button', { name: 'Turn on' }).click();
  await hubCard.getByRole('button', { name: 'Disconnect' }).waitFor();
  assert.ok(await hub.locator('.features .switch[aria-label="GitHub"]').isChecked());
  const app = await open('#/tub/notes/deploys', 'github-off-app');
  await app.locator('.source-state', { hasText: 'GitHub is off' }).waitFor();
  assert.equal(await app.locator('.source-card').getByRole('button', { name: 'Deploy now' }).count(), 0);
  await app.locator('.source-card').getByRole('button', { name: 'Turn on' }).click();
  await app.locator('.source-card').getByRole('button', { name: 'Deploy now' }).waitFor();
  assert.doesNotMatch(await app.locator('.source-state').innerText(), /is off/);
  const pick = await open('#/tubs', 'github-off-pick');
  await pick.locator('.page-head .btn', { hasText: 'From GitHub' }).click();
  await pick.locator('dialog[open]').getByRole('button', { name: 'Turn on' }).click();
  await pick.locator('dialog[open] select').first().waitFor();

  // Sharing off: its page in Fleet says so and turns it on, and then shows the friends it kept.
  const friends = await open('#/fleet/sharing', 'sharing-off');
  const shareCard = friends.locator('.fold[data-title="Sharing"]');
  await shareCard.locator('.set-none').waitFor();
  assert.equal(await shareCard.locator('.fold-status').textContent(), 'Off');
  assert.equal(await shareCard.getByRole('button', { name: 'New share' }).count(), 0);
  await shareCard.getByRole('button', { name: 'Turn on' }).click();
  await shareCard.locator('.share-row').first().waitFor();
  assert.equal(await shareCard.locator('.fold-status').textContent(), '');
  await shareCard.getByRole('button', { name: 'New share' }).waitFor();

  // Turned on, but what it shows can't be read: the card says so, and tries again.
  const cutShare = await open('#/fleet/sharing', 'sharing-off-cut');
  const cutCard = cutShare.locator('.fold[data-title="Sharing"]');
  await cutCard.getByRole('button', { name: 'Turn on' }).waitFor();
  await cutShare.route('**/v1/relay/settings', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"No space left on the disk."}' }));
  await cutCard.getByRole('button', { name: 'Turn on' }).click();
  await cutCard.getByText('No space left on the disk.').waitFor();
  await cutShare.unroute('**/v1/relay/settings');
  await cutCard.getByRole('button', { name: 'Retry' }).click();
  await cutCard.locator('.share-row').first().waitFor();

  // The rows take the space that was kept for them.
  const slow = await open('#/settings/features', 'features-late');
  await slow.locator('.features [aria-busy]').waitFor();
  const tall = () => slow.locator('.features').evaluate((el) => el.getBoundingClientRect().height);
  const kept = await tall();
  await slow.locator(CDN).waitFor();
  assert.ok(Math.abs(await tall() - kept) <= 1, `${kept}px were kept, and the rows take ${await tall()}px`);

  // After a reload the sidebar is right from the first draw.
  const off = await open('#/tubs', 'cdn-off');
  await off.locator('.rail [data-nav=tubs]').waitFor();
  assert.equal(await inRail(off), false);

  // It should be on and isn't: the row and the page say why, and it stays in the sidebar.
  const failed = await open('#/settings/features', 'cdn-failed');
  await failed.locator('.features :text("Port 7072 is already in use.")').waitFor();
  await failed.locator('.features .btn:has-text("Try again")').click();
  await failed.locator('.features .btn:has-text("Try again"):not([disabled])').waitFor();
  assert.ok(await inRail(failed));
  await failed.click('.rail [data-nav=cdn]');
  await failed.locator('.cdn-off h1:text("isn’t running")').waitFor();
  await failed.locator('.cdn-off .btn:has-text("Try again")').click();
  await failed.locator('.cdn-off .form-error:has-text("didn’t start")').waitFor();
  assert.ok(await failed.locator('.cdn-off .btn').isEnabled());

  // Turned off and on in another window: this one follows, on whichever page it is.
  const [here, there, library] = await Promise.all([open('#/tubs', 'cdn-shared'), open('#/settings/features', 'cdn-shared'), open('#/cdn', 'cdn-shared')]);
  await library.locator('.cdn-item').first().waitFor();
  await here.locator('.rail [data-nav=cdn]').waitFor();
  const elsewhere = (on: boolean) => there.evaluate((on) => fetch('/v1/modules/cdn', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' }, body: JSON.stringify({ on }) }).then((r) => r.status), on);
  await there.locator(CDN).waitFor();
  assert.equal(await elsewhere(false), 200);
  await Promise.all([
    here.locator('.rail [data-nav=cdn]').waitFor({ state: 'hidden' }),
    there.waitForFunction((at) => !document.querySelector<HTMLInputElement>(at)?.checked, CDN),
    library.locator('.cdn-off h1:text("is off")').waitFor(),
  ]);
  await elsewhere(true);
  await Promise.all([
    here.locator('.rail [data-nav=cdn]').waitFor(),
    there.waitForFunction((at) => document.querySelector<HTMLInputElement>(at)?.checked, CDN),
    library.locator('.cdn-item').first().waitFor(),
  ]);

  // So does everything on screen that waits for the feature, also what turned it on here before.
  const [hubs, deploys, picker, counts] = await Promise.all([open('#/settings/github', 'github-off-shared'), open('#/tub/notes/deploys', 'github-off-shared'),
    open('#/tubs', 'github-off-shared'), open('#/tub/flashdeck/visits', 'visits-off-shared')]);
  await picker.locator('.page-head .btn', { hasText: 'From GitHub' }).click();
  await Promise.all([picker.locator('dialog[open]').getByRole('button', { name: 'Turn on' }).waitFor(), deploys.locator('.source-state', { hasText: 'GitHub is off' }).waitFor(),
    counts.locator('[data-section=visits]').getByText('Visitor analytics is off').waitFor()]);
  const turn = (p: Awaited<ReturnType<typeof open>>, id: string, on: boolean) => p.evaluate(([id, on]) => fetch('/v1/modules/' + id, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' }, body: JSON.stringify({ on }) }).then((r) => r.status), [id, on] as const);
  const github = hubs.locator('.fold[data-title="GitHub"]');
  await github.getByRole('button', { name: 'Turn on' }).click();
  await Promise.all([github.getByRole('button', { name: 'Disconnect' }).waitFor(), deploys.locator('.source-card').getByRole('button', { name: 'Deploy now' }).waitFor(), picker.locator('dialog[open] select').first().waitFor()]);
  assert.equal(await turn(deploys, 'github', false), 200);
  await Promise.all([github.getByText('GitHub is off').waitFor(), deploys.locator('.source-state', { hasText: 'GitHub is off' }).waitFor()]);
  await turn(counts, 'analytics', true);
  await counts.locator('[data-section=visits] .switch').waitFor();

  // A start that fails leaves its button to press again.
  const stuck = await open('#/tub/notes/deploys', 'github-off-unsaved');
  const again = stuck.locator('.source-card').getByRole('button', { name: 'Turn on' });
  await again.click();
  await stuck.locator('.toast:has-text("No space left")').waitFor();
  await stuck.waitForFunction(() => !document.querySelector('.source-card [aria-busy]'));
  assert.ok(await again.isEnabled());

  // An answer that comes late leaves the page the reader moved on to alone.
  const late = await open('#/tubs', 'cdn-off-late');
  await late.locator('.rail [data-nav=tubs]').waitFor();
  const asked = late.waitForRequest((r) => r.url().endsWith('/v1/modules'));
  await late.evaluate(() => { location.hash = '#/cdn'; });
  await asked;
  await late.evaluate(() => { location.hash = '#/settings/general'; });
  await late.waitForTimeout(1600);
  assert.equal(await late.locator('.cdn-off').count(), 0);

  // A choice that can't be saved says so, and the switch goes back.
  const full = await open('#/settings/features', 'cdn-unsaved');
  await full.locator(CDN).click();
  await full.locator('.confirm-dialog .btn-danger').click();
  await full.locator('.confirm-dialog :text("No space left")').waitFor();
  await full.keyboard.press('Escape');
  assert.ok(await full.locator(CDN).isChecked());
  const fullOff = await open('#/settings/features', 'cdn-off-unsaved');
  await fullOff.locator(CDN).click();
  await fullOff.locator('.toast:has-text("No space left")').waitFor();
  assert.equal(await fullOff.locator(CDN).isChecked(), false);
  assert.deepEqual(errors, []);
  console.log('Features turn off and on, and their pages follow');
} finally {
  await browser.close();
  await mock.close();
}
