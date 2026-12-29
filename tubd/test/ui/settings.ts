// Run with node test/ui/settings.ts. All writes use the stand-in server or local routes.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startMock } from './mock.ts';

const mock = await startMock();
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
try {
  const page = await browser.newPage({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US', viewport: { width: 1050, height: 850 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  const writes: { path: string, data: unknown }[] = [];
  let codes = 0;
  let instanceProfile: { iconUrl?: string; icon?: string; color?: string } | undefined;
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (new URL(req.url()).pathname === '/v1/agents/connect') codes++; });
  await page.route('**/v1/**', async route => {
    const req = route.request();
    if (req.url().endsWith('/v1/session') && writes.some(w => w.path === '/v1/owner/password')) {
      return route.fulfill({ json: { kind: 'owner', username: 'local-owner', methods: { password: true } } });
    }
    if (req.url().endsWith('/v1/instance/icon')) {
      if (req.method() === 'DELETE') instanceProfile = undefined;
      else if (req.headers()['content-type'].startsWith('image/')) {
        assert.equal(req.postData(), '<svg xmlns="http://www.w3.org/2000/svg"/>');
        instanceProfile = { iconUrl: '/favicon.svg' };
      } else instanceProfile = req.postDataJSON();
      return route.fulfill({ json: { saved: true } });
    }
    if (req.url().endsWith('/v1/instance') && req.method() === 'GET' && instanceProfile) {
      const response = await route.fetch();
      return route.fulfill({ response, json: { ...await response.json(), profile: instanceProfile } });
    }
    if (req.method() === 'GET') return route.continue();
    writes.push({ path: new URL(req.url()).pathname, data: req.postData() ? req.postDataJSON() : undefined });
    return route.fulfill({ json: { changed: true } });
  });
  const visit = async (id: string) => {
    await page.goto(mock.url + '/#/settings/' + id);
    await page.waitForSelector('details[open][data-section=' + id + ']');
  };
  // A quick jump to a tub can interrupt the animation into Settings.
  // Keep motion enabled here so an unhandled transition rejection fails the test.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(mock.url + '/#/tubs');
  await page.locator('.tile').first().waitFor();
  await page.evaluate(() => {
    location.hash = '#/settings/about';
    location.hash = '#/tub/notes/env';
  });
  await page.waitForSelector('details[open][data-section=env]');
  assert.equal(new URL(page.url()).hash, '#/tub/notes/env');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.context().addCookies([{ name: 'mock', value: 'shebang-owner', url: mock.url }]);
  await visit('account');
  // Five pages, whatever Advanced says, and every section on one of them.
  const pages = { general: ['about', 'profile', 'updates', 'features', 'source'], account: ['account', 'github', 'services'],
    apps: ['signin', 'keys'], network: ['public', 'relay'],
    storage: ['snapshots', 'offsite', 'disks'] };
  const current = () => page.locator('.set-link[aria-current]').getAttribute('data-page');
  const open = () => page.locator('.set-sec[open]').evaluateAll(all => all.map(el => (el as HTMLElement).dataset.section));
  assert.equal(await page.locator('.set-nav .adv-toggle').count(), 0);
  assert.deepEqual(await page.locator('.set-link:visible').evaluateAll(all => all.map(a => (a as HTMLElement).dataset.page)), Object.keys(pages));
  for (const [id, sections] of Object.entries(pages)) {
    await page.click('.set-link[data-page=' + id + ']');
    await page.waitForSelector('.set-page[data-page=' + id + ']:not([hidden])');
    assert.equal(await current(), id);
    // Only the page showing is open, so nothing else polls.
    assert.deepEqual(await open(), sections);
    assert.equal(await page.title().then(t => t.includes(' · Settings')), true);
  }
  // A section's own address opens its page with the section in view, though those above it load later.
  for (const [id, sections] of Object.entries(pages)) for (const section of sections) {
    await page.goto('about:blank');
    await visit(section);
    assert.equal(await current(), id);
    await page.waitForTimeout(500);
    const seen = await page.locator('details[data-section=' + section + '] > summary').evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    });
    assert(seen, section + ' is in view');
  }
  // Moving within the page: the address follows what is used.
  await page.goto('about:blank');
  await page.goto(mock.url + '/#/settings/network');
  await page.locator('[data-section=relay] .fold-body :is(button, a, input, summary)').first().focus();
  assert.equal(new URL(page.url()).hash, '#/settings/relay');
  await page.click('.set-link[data-page=network]');
  await page.waitForFunction(() => scrollY === 0 && location.hash === '#/settings/network');
  // No sideways scrolling at any width. A phone lists the pages first, and each has a way back.
  for (const width of [1440, 1050, 861, 860, 440, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const phone = width <= 860;
    await page.evaluate(() => { location.hash = '#/settings'; });
    await page.waitForSelector('.settings-page.at-menu');
    assert.equal(await page.locator('.set-link:visible').count(), 5);
    assert.equal(await page.locator('.set-stage').isVisible(), !phone);
    for (const id of Object.keys(pages)) {
      if (phone && await page.locator('.set-back:visible').count()) await page.locator('.set-back:visible').click();
      await page.click('.set-link[data-page=' + id + ']');
      await page.waitForSelector('.set-page[data-page=' + id + ']:not([hidden]) .set-title');
      assert.equal(await page.locator('.set-nav').isVisible(), !phone);
      assert.equal(await page.locator('.settings-head').isVisible(), !phone);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), id + ' at ' + width + 'px');
      // One row design: names start level with the heading or beside a mark, and an action never covers its heading.
      await page.waitForFunction(() => !document.querySelector('.set-page:not([hidden]) .skeleton'));
      const off = await page.evaluate(() => {
        const view = document.querySelector<HTMLElement>('.set-page:not([hidden])')!;
        const rows = '.identity-card, .svc-inc, .rule, .agent-row, .channel, .signin-row, .relay-box';
        const names = [...view.querySelectorAll<HTMLElement>('.identity-copy strong, .svc-copy > strong, .rule > span, .agent-main > strong, .channel-main b, .signin-text strong, .relay-box > .relay-heading > h3')];
        const wrong = names.filter(e => e.offsetParent && ![0, 40, 44, 46].includes(Math.round(e.getBoundingClientRect().left - e.closest(rows)!.getBoundingClientRect().left))).map(e => e.innerText);
        for (const act of view.querySelectorAll<HTMLElement>('.set-act, .addresses-head')) {
          const a = act.querySelector('.btn')!.getBoundingClientRect();
          const sec = act.closest('.set-sec')!;
          for (const e of sec.querySelectorAll<HTMLElement>(':scope > summary > *, :scope > .set-desc')) {
            const range = document.createRange();
            range.selectNodeContents(e);
            for (const b of range.getClientRects()) if (b.width && b.right > a.left && b.left < a.right && b.bottom > a.top + 4 && b.top < a.bottom - 4) wrong.push('covered: ' + e.innerText);
          }
        }
        return wrong;
      });
      assert.deepEqual(off, [], id + ' at ' + width + 'px');
    }
  }
  await page.setViewportSize({ width: 1050, height: 850 });
  await visit('account');

  assert.equal(await page.locator('[data-section=phones]').count(), 0);
  const account = page.locator('details[data-section=account]');
  assert.equal((await account.innerText()).match(/sam@example.com/g)?.length, 1);
  await account.locator('.account-portrait .account-photo').first().waitFor();
  await account.getByRole('button', { name: 'Manage account' }).click();
  const frame = page.locator('.account-panel iframe');
  const frameURL = new URL((await frame.getAttribute('src'))!);
  assert.equal(frameURL.searchParams.get('expect_sub'), 'sam');
  assert.equal(frameURL.searchParams.get('origin'), new URL(mock.url).origin);
  assert.equal(frameURL.searchParams.get('client_id'), 'test-client');
  await page.frameLocator('.account-panel iframe').getByText('Delete account').waitFor();
  assert.equal(frameURL.searchParams.get('share_avatar'), '1');
  const changePhoto = (sub: string, url: string | null) => page.frameLocator('.account-panel iframe').locator('body')
    .evaluate((_, data) => parent.postMessage({ source: 'shebang-account', type: 'avatar', ...data }, location.origin), { sub, avatar_url: url });
  await changePhoto('other', null);
  await account.locator('.account-photo').first().waitFor();
  await changePhoto('sam', null);
  await page.waitForSelector('.owner-portrait .account-photo', { state: 'detached' });
  for (const at of ['storage/v1/object/public/avatars/sam/1.png', 'oauth/avatar/key?v=1']) {
    const photo = 'https://auth.shebang.pro/' + at;
    await page.route(photo, r => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' }));
    await changePhoto('sam', photo);
    await account.locator(`.account-photo[src="${photo}"]`).first().waitFor();
    // A picture the policy blocks or that can't load is taken out again.
    await page.waitForFunction(src => [...document.querySelectorAll('.account-photo')].some(i => i instanceof HTMLImageElement && i.src === src && i.complete && i.naturalWidth), photo);
  }
  await changePhoto('sam', '/mock-avatar.svg?v=2');
  await account.locator('.account-photo[src$="?v=2"]').first().waitFor();
  await page.locator('[data-nav=account] .account-photo[src$="?v=2"]').waitFor();
  await page.evaluate(() => window.postMessage({ source: 'shebang-account', type: 'signed-out' }, location.origin));
  await page.keyboard.press('Escape');
  assert.ok(!writes.some(w => w.path === '/v1/session'));
  await account.getByRole('button', { name: 'Unlink' }).click();
  await page.fill('dialog input[name=username]', 'local-owner');
  const passwords = page.locator('dialog input[type=password]');
  await passwords.first().fill('stand-in password');
  await passwords.last().fill('wrong password');
  await page.click('dialog button[type=submit]');
  await page.getByText('The passwords do not match.').waitFor();
  assert.equal(writes.length, 0);
  await passwords.last().fill('stand-in password');
  await page.click('dialog button[type=submit]');
  await page.waitForSelector('dialog[open]', { state: 'hidden' });
  assert.deepEqual([...writes], [{ path: '/v1/owner/password', data: { localUsername: 'local-owner', next: 'stand-in password' } }]);
  await account.getByText('local-owner').waitFor();
  assert.equal(await page.getByText('Manage account').count(), 0);
  assert.equal(await account.getByText('Unlink').count(), 0);
  await visit('agents');
  // The switches show the saved rules, not the defaults: the mock has one of seven off.
  await page.locator('.rules .rule').first().waitFor({ state: 'attached' });
  assert.equal(await page.locator('.rules input[type=checkbox]').count(), 7);
  assert.equal(await page.locator('.rules input:checked').count(), 6);
  // The popup says what an agent may do and when it last did; the rest is asked for with Revoke.
  assert.equal(await page.locator('.agents-box .agent-meta').count(), 0);
  await page.locator('.mc-open').first().click();
  await page.locator('.mc-dialog').getByText('Revoke').click();
  const metadata = page.locator('dialog .agent-meta');
  await metadata.waitFor();
  assert.deepEqual(await metadata.locator('dt').allTextContents(), ['Signed in', 'Last used', 'Key']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.equal(codes, 0);
  await page.click('.agent-setup');
  await page.waitForSelector('dialog .agent-prompt', { state: 'attached' });
  assert.equal(codes, 1);
  await page.keyboard.press('Escape');
  await visit('offsite');
  assert.equal(await page.locator('.offsite-form').count(), 0);
  await page.click('.offsite-open');
  await page.waitForSelector('dialog .offsite-form');
  await page.keyboard.press('Escape');

  await visit('github');
  const profile = page.locator('.github-profile');
  assert.equal(await profile.getAttribute('href'), 'https://github.com/' + await profile.innerText());
  assert.equal(await profile.getAttribute('target'), '_blank');

  await visit('updates');
  const updates = page.locator('.update-panel');
  const saveUpdates=updates.getByText('Save settings');
  await updates.getByRole('radiogroup',{name:'Release channel'}).waitFor();
  assert.equal(await updates.locator('.release-choice canvas').count(),2);
  assert.equal(await updates.locator(':scope > button:last-child').innerText(),'Save settings');
  assert.equal(await saveUpdates.isVisible(),false);
  // The channel in use holds its version and the update button. The other one asks for a save once picked.
  const inUse=updates.locator('.release-choice[data-channel=stable] .release-foot');
  assert.equal(await inUse.locator('strong').innerText(),'Tubs Stable 0.67.0');
  assert.equal(await inUse.getByRole('button',{name:'Update now'}).isEnabled(),true);
  assert.equal(await updates.getByText('Save to switch').isVisible(),false);
  await updates.getByLabel('Nightly Beta',{exact:true}).check();
  assert.equal(await updates.getByText('Save to switch').isVisible(),true);
  assert.equal(await inUse.getByRole('button',{name:'Update now'}).isDisabled(),true);
  assert.equal(await saveUpdates.isVisible(),true);
  await updates.getByLabel('Stable Beta',{exact:true}).check();
  assert.equal(await saveUpdates.isVisible(),false);
  // The hours are behind a button, on a circle, and are saved on their own: a channel only picked stays picked.
  await updates.getByLabel('Nightly Beta',{exact:true}).check();
  const change=updates.getByRole('button',{name:'Change automatic updates'});
  await updates.getByText('Every day from 6 PM to 8 PM').waitFor();
  await change.click();
  const hours=page.locator('.hours-dialog'),words=hours.locator('.dial-words'),saveHours=hours.getByRole('button',{name:'Save'});
  assert.match(await words.innerText(),/^6 PM – 8 PM\s+2 hours$/);
  assert.equal(await saveHours.isDisabled(),true);
  await page.waitForTimeout(300);
  const ring=(await hours.locator('.dial > svg').boundingBox())!;
  const at=(hour:number)=>{const turn=(hour/24+.5)*2*Math.PI,r=ring.width*124/288;return [ring.x+ring.width/2+r*Math.sin(turn),ring.y+ring.height/2-r*Math.cos(turn)] as const;};
  /** Drags from one hour of the circle to another. */
  const drag=async(from:number,to:number)=>{
    await page.mouse.move(...at(from));
    await page.mouse.down();
    for(let i=1;i<=12;i++) await page.mouse.move(...at(from+(to-from)*i/12));
    await page.mouse.up();
  };
  const numbers=async()=>(await hours.locator('.dial-end text').allTextContents()).join(' ');
  assert.equal(await numbers(),'6 8');
  await drag(20,26);
  assert.equal(await numbers(),'6 2');
  assert.match(await words.innerText(),/^6 PM – 2 AM\s+8 hours$/);
  assert.equal(await saveHours.isEnabled(),true);
  await drag(22,25);
  assert.match(await words.innerText(),/^9 PM – 5 AM\s+8 hours$/);
  // An end stops an hour short of the other.
  await drag(29,19);
  assert.match(await words.innerText(),/^9 PM – 10 PM\s+1 hour$/);
  // A finger pulls it too, and the popup does not take the drag for a scroll.
  const touch=await page.context().newCDPSession(page);
  for(let i=0;i<=8;i++) await touch.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[{x:at(22+i/2)[0],y:at(22+i/2)[1]}]});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.match(await words.innerText(),/^9 PM – 2 AM\s+5 hours$/);
  await drag(26,22);
  const last=hours.getByRole('slider',{name:'End time'});
  await last.press('ArrowRight');
  assert.equal(await last.getAttribute('aria-valuetext'),'11 PM');
  await last.press('PageDown');
  assert.match(await words.innerText(),/^9 PM – 10 PM/);
  await hours.getByLabel('Update automatically').uncheck();
  assert.equal(await words.innerText(),'Off');
  // A press on the circle turns it back on, and moves nothing.
  await page.mouse.click(...at(12));
  assert.equal(await hours.getByLabel('Update automatically').isChecked(),true);
  assert.match(await words.innerText(),/^9 PM – 10 PM/);
  await saveHours.click();
  await hours.waitFor({state:'detached'});
  assert.deepEqual(writes.at(-1),{path:'/v1/updates',data:{channel:'stable',automatic:true,start:21,end:22,overrides:{}}});
  await updates.getByText('Every day from 9 PM to 10 PM').waitFor();
  assert.equal(await updates.getByLabel('Nightly Beta',{exact:true}).isChecked(),true);
  assert.equal(await saveUpdates.isVisible(),true);
  assert.equal(await updates.locator('.release-choice canvas').count(),2);
  await updates.locator('.set-more summary').click();
  await updates.getByLabel('notes updates').selectOption('manual');
  assert.equal(await updates.getByText('Update now').isDisabled(),true);
  await updates.getByText('Save settings').click();
  await page.waitForSelector('.update-panel button:not([disabled])');
  await page.waitForFunction(()=>!document.querySelector('.update-panel button[disabled]'));
  assert.deepEqual(writes.at(-1),{path:'/v1/updates',data:{channel:'nightly',automatic:true,start:21,end:22,overrides:{notes:'manual'}}});
  await updates.getByText('Update now').click();
  await page.keyboard.press('Escape');
  assert.equal(writes.filter(w=>w.path==='/v1/updates/request').length,0);
  await updates.getByText('Roll back').click();
  await page.locator('.confirm-dialog').getByRole('button',{name:'Roll back'}).click();
  await page.waitForTimeout(150);
  assert.deepEqual(writes.at(-1),{path:'/v1/updates/request',data:{command:'rollback'}});
  writes.length=0;

  // What a newer tubd left to restart: a row above the channels, which asks, then follows it to the end.
  type Look = { waiting?: object[], restarts?: object, pending?: object, report?: object } | 'cut' | 'hang';
  let look: Look = { waiting: [], restarts: { running: false } };
  // Every read, and those that also ask what waits: that makes tubd look at every tub.
  let looks = 0, asks = 0;
  /** While set, a read that asks gets no answer yet. */
  let slow: Promise<void> | undefined;
  const reads = (url: URL) => url.pathname === '/v1/updates';
  await page.route(reads, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    looks++;
    const asking = new URL(route.request().url()).searchParams.get('waiting') === 'true';
    if (asking) asks++;
    if (asking) await slow;
    const said = look;
    if (said === 'hang') return;
    if (said === 'cut') return route.abort();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), restarts: undefined, ...said, waiting: asking ? said.waiting : undefined } });
  });
  /** Waits for this many more reads. */
  const read = async (more: number) => {
    const from = looks;
    for (const until = Date.now() + 20_000; looks < from + more && Date.now() < until;) await page.waitForTimeout(50);
    assert.ok(looks >= from + more, 'it keeps looking');
  };
  const row = page.locator('[data-section=updates] .restarts'), asked = page.locator('.confirm-dialog');
  const focused = () => row.evaluate(el => el === document.activeElement);
  /** Whether something else in the card, that can be seen, has the focus. */
  const focusInCard = () => page.evaluate(() => {
    const at = document.activeElement;
    return !!at?.closest('[data-section=updates] .fold-body') && !at.closest('.restarts') && at.checkVisibility();
  });
  const openWith = async (next: Look) => {
    look = next;
    await page.goto('about:blank');
    await visit('updates');
    await updates.getByRole('radiogroup', { name: 'Release channel' }).waitFor();
  };
  const says = (words: string, timeout = 8000) => row.getByText(words, { exact: true }).waitFor({ timeout });
  const waiting = [{ part: 'addresses', tubs: ['sonarr', 'notes'], elsewhere: true }, { part: 'gateway', tubs: ['notes', 'jellyfin'] }];
  const card = page.locator('details[data-section=updates]');
  const closed = async (text: string) => {
    for (const until = Date.now() + 8000; await card.getAttribute('data-status') !== text && Date.now() < until;) await page.waitForTimeout(50);
    return [await card.getAttribute('data-status'), await card.getAttribute('data-status-tone')];
  };
  // What waits is asked once as Settings opens, and as the section does: not by the overview, or the card's own reads.
  await page.goto('about:blank');
  await page.goto(mock.url + '/#/');
  await read(1);
  assert.equal(asks, 0);
  // Fleet has the same frame, and none of this.
  await page.goto(mock.url + '/#/fleet');
  await page.locator('.fm-card').first().waitFor();
  await page.goto(mock.url + '/#/fleet/machines');
  await page.locator('[data-section=agents]').waitFor();
  await page.waitForTimeout(300);
  assert.equal(asks, 0);
  await visit('account');
  await page.waitForTimeout(300);
  assert.equal(asks, 1);
  asks = 0;
  await openWith({ waiting: [], restarts: { running: false }, pending: { command: 'update' } });
  await read(2);
  await page.waitForTimeout(300);
  assert.equal(asks, 1);
  assert.equal(await row.isVisible(), false);
  // The closed card says that restarts wait, unless an update is ready, requested or failed.
  const upToDate = { configured: true, channel: 'stable' }, needs = [{ part: 'gateway', tubs: ['notes'] }], idle = { running: false };
  const openClosed = async (next: Look) => {
    look = next;
    await page.goto('about:blank');
    await visit('account');
  };
  for (const [next, text, tone] of [
    [{ report: upToDate, waiting: [], restarts: idle }, 'Up to date', 'ok'],
    [{ report: upToDate, waiting: needs, restarts: idle }, 'Some tubs need restarting', 'warn'],
    [{ report: { configured: false }, waiting: needs, restarts: idle }, 'Some tubs need restarting', 'warn'],
    [{ report: upToDate, waiting: needs, restarts: { running: true, tub: 'notes' } }, 'Finishing update…', 'warn'],
    [{ report: upToDate, waiting: needs, restarts: { running: false, failed: { tub: 'notes', error: 'no space left' } } }, 'Some tubs need restarting', 'warn'],
    [{ report: upToDate, waiting: [{ part: 'head', tubs: [], elsewhere: true }], restarts: idle }, 'Finish updating connections to other machines', 'warn'],
    [{ report: { ...upToDate, available: '0.68.0' }, waiting: needs, restarts: idle }, '0.68.0 is ready', 'ok'],
    [{ report: { ...upToDate, message: 'The signature is wrong.' }, waiting: needs, restarts: idle }, 'No update ready', 'ok'],
  ] as const) {
    await openClosed(next as unknown as Look);
    assert.deepEqual(await closed(text), [text, tone]);
    await page.waitForTimeout(200);
    assert.deepEqual(await closed(text), [text, tone], 'also once both reads are in');
    assert.equal(await card.evaluate(el => (el as HTMLDetailsElement).open), false);
  }
  asks = 0;
  await openClosed({ report: upToDate, waiting: needs, restarts: idle, pending: { command: 'update' } });
  assert.deepEqual(await closed('Update requested'), ['Update requested', 'ok']);
  await read(2);
  assert.equal(asks, 1, 'the card reads on, and does not ask again');
  // An older tubd behind this dashboard (Tubs Desktop) says nothing about it.
  await openWith({});
  assert.equal(await row.isVisible(), false);

  await openWith({ waiting: [{ part: 'gateway', tubs: ['notes'] }, { part: 'networks', tubs: ['notes'] }], restarts: { running: false } });
  await says('notes needs a restart to finish updating');
  await row.getByRole('button', { name: 'Review' }).click();
  await asked.getByRole('heading', { name: 'Restart notes now?' }).waitFor();
  assert.equal(await asked.getByText('Tubs on other machines').count(), 0);
  await page.keyboard.press('Escape');
  await asked.waitFor({ state: 'detached' });
  assert.equal(await row.getByRole('button', { name: 'Review' }).evaluate(el => el === document.activeElement), true);
  assert.equal(writes.length, 0);

  await openWith({ waiting, restarts: { running: false } });
  await says('3 tubs need a restart to finish updating');
  assert.equal(await saveUpdates.isVisible(), false);
  // The page can be older than what waits: the question is about now.
  const four = [...waiting, { part: 'networks', tubs: ['radarr'] }];
  look = { waiting: four, restarts: { running: false } };
  asks = 0;
  let answer = () => {};
  slow = new Promise(resolve => (answer = resolve));
  const review = row.getByRole('button', { name: 'Review' });
  await review.click();
  await page.waitForTimeout(1800);
  assert.deepEqual([await review.getAttribute('aria-busy'), await review.isDisabled()], ['true', true], 'busy while it looks');
  slow = undefined;
  answer();
  await asked.getByRole('heading', { name: 'Restart these 4 tubs now?' }).waitFor();
  assert.equal(asks, 1);
  assert.deepEqual(await row.locator('.btn').evaluate(el => [el.getAttribute('aria-busy'), (el as HTMLButtonElement).disabled]), [null, false]);
  assert.deepEqual(await asked.locator('li').allInnerTexts(), ['jellyfin', 'notes', 'radarr', 'sonarr']);
  assert.equal(await asked.locator('li .mark').count(), 4);
  await asked.getByText('Tubs on other machines may briefly lose connection.').waitFor();
  // One more by the time it is pressed: tubd restarts none, and the question is asked again with that one in it.
  const five = [...four, { part: 'networks', tubs: ['flashdeck'] }], names = ['jellyfin', 'notes', 'radarr', 'sonarr'];
  look = { waiting: five, restarts: { running: false } };
  let refused: unknown;
  await page.route('**/v1/updates/finish', route => {
    refused = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { error: 'flashdeck needs a restart to finish updating' } });
  }, { times: 1 });
  await asked.getByRole('button', { name: 'Restart', exact: true }).click();
  await asked.getByRole('heading', { name: 'Restart these 5 tubs now?' }).waitFor();
  assert.deepEqual(refused, { tubs: names });
  assert.deepEqual(await asked.locator('li').allInnerTexts(), ['flashdeck', ...names]);
  assert.equal(await asked.count(), 1);
  assert.deepEqual(writes, []);
  const rowHeight = (await row.boundingBox())!.height;
  look = { waiting: five, restarts: { running: true } };
  asks = 0;
  await asked.getByRole('button', { name: 'Restart', exact: true }).click();
  await asked.waitFor({ state: 'detached' });
  assert.deepEqual(writes.splice(0), [{ path: '/v1/updates/finish', data: { tubs: ['flashdeck', ...names] } }]);
  await says('Finishing update…');
  // Its button is gone, so the row itself has the focus. One element says each step aloud, and stays.
  assert.equal(await focused(), true, 'the row has the focus');
  assert.equal(await row.locator('[aria-live], [role=status], [role=alert]').count(), 1);
  const live = (await row.locator('[aria-live=polite]').elementHandle())!;
  const aloud = () => live.evaluate(el => el.isConnected && el.textContent);
  assert.equal((await row.boundingBox())!.height, rowHeight, 'nothing below it moves');
  assert.equal(await row.getByRole('button').count(), 0);
  assert.equal(await saveUpdates.isVisible(), false);
  look = { waiting: four, restarts: { running: true, tub: 'notes' } };
  await says('Restarting notes…');
  // The connection drops: neither the row nor the card takes that for a failure, whatever reads.
  look = 'cut';
  await updates.getByLabel('Nightly Beta', { exact: true }).check();
  await saveUpdates.click();
  await read(3);
  assert.equal(await row.innerText(), 'Restarting notes…');
  // Nothing answers for longer: the row still says it, and nothing beside it does.
  await page.route('**/v1/session', route => route.abort());
  await page.waitForTimeout(4000);
  assert.equal(await row.innerText(), 'Restarting notes…');
  assert.equal(await page.locator('.away-bar').count(), 0);
  // On a page without the row, the bar does.
  await row.evaluate(el => { el.style.display = 'none'; });
  await page.locator('.away-bar:popover-open').waitFor();
  await row.evaluate(el => { el.style.display = ''; });
  await page.locator('.away-bar').waitFor({ state: 'detached' });
  // Nor does a row that is out of view say anything.
  await page.evaluate(() => scrollTo(0, 0));
  assert.ok((await row.boundingBox())!.y > 850);
  await page.locator('.away-bar:popover-open').waitFor();
  await row.scrollIntoViewIfNeeded();
  await page.locator('.away-bar').waitFor({ state: 'detached' });
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.away-bar').count(), 0);
  // No restart takes two minutes without an answer: tubd itself is gone, and both are said.
  const later = (ms: number) => page.evaluate((by) => { const now = Date.now; Date.now = () => now() + by; }, ms);
  await later(60_000);
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.away-bar').count(), 0);
  await later(60_000);
  await page.locator('.away-bar:popover-open').waitFor();
  assert.equal(await row.innerText(), 'Restarting notes…');
  await page.unroute('**/v1/session');
  await page.locator('.away-bar').waitFor({ state: 'detached' });
  assert.equal(await updates.getByRole('radiogroup', { name: 'Release channel' }).isVisible(), true);
  assert.notEqual(await page.locator('details[data-section=updates]').getAttribute('data-status'), 'Unavailable');
  // A read that never ends is given up on.
  const before = looks;
  look = 'hang';
  while (looks === before) await page.waitForTimeout(50);
  look = { waiting: four, restarts: { running: true, tub: 'sonarr' } };
  await says('Restarting sonarr…', 15_000);
  assert.equal(asks, 0, 'following it does not ask what waits');
  writes.length = 0;

  const left = [{ part: 'gateway', tubs: ['jellyfin', 'sonarr'] }];
  look = { waiting: left, restarts: { running: false, failed: { tub: 'sonarr', error: 'gateway: sonarr: no space left on device' } } };
  await says('Couldn’t restart sonarr');
  assert.equal(asks, 1, 'its end is looked at');
  assert.equal(await aloud(), 'Couldn’t restart sonarr');
  // Why is there for a mouse, the keyboard and a finger.
  const failed = row.getByText('Couldn’t restart sonarr'), why = page.getByText('gateway: sonarr: no space left on device');
  await failed.hover();
  await why.waitFor();
  await page.mouse.move(0, 0);
  await why.waitFor({ state: 'hidden' });
  await row.focus();
  await page.keyboard.press('Tab');
  await why.waitFor();
  assert.equal(await failed.evaluate(el => el === document.activeElement && !!document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent), true);
  await page.keyboard.press('Tab');
  assert.equal(await row.getByRole('button', { name: 'Try again' }).evaluate(el => el === document.activeElement), true);
  await why.waitFor({ state: 'hidden' });
  const box = (await failed.boundingBox())!;
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 20, y: box.y + box.height / 2 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await why.waitFor();
  asks = 0;
  await row.getByRole('button', { name: 'Try again' }).click();
  await asked.getByRole('heading', { name: 'Restart these 2 tubs now?' }).waitFor();
  assert.equal(asks, 1);
  // A refusal is said where it was asked, and the row stays as it was.
  await page.route('**/v1/updates/finish', route => route.fulfill({ status: 409, json: { error: 'notes is deploying: try again when that is done' } }), { times: 1 });
  await asked.getByRole('button', { name: 'Restart', exact: true }).click();
  await asked.getByText('notes is deploying: try again when that is done').waitFor();
  assert.equal(await row.innerText().then(t => t.includes('Couldn’t restart sonarr')), true);
  look = { waiting: left, restarts: { running: true, tub: 'sonarr' } };
  await asked.getByRole('button', { name: 'Restart', exact: true }).click();
  await says('Restarting sonarr…');
  assert.equal(await aloud(), 'Restarting sonarr…');
  // All of it done: said for a while, then the row goes and leaves the focus in the card.
  look = { waiting: [], restarts: { running: false } };
  await says('Update complete');
  const said = Date.now();
  assert.equal(await aloud(), 'Update complete');
  assert.equal(await row.getByRole('button').count(), 0);
  assert.equal(await focused(), true);
  await row.waitFor({ state: 'hidden' });
  assert.ok(Date.now() - said > 3500, 'long enough to read');
  assert.equal(await focusInCard(), true, 'the focus stays in the card');
  assert.equal(await aloud(), '');
  // What waits can't be told just then: the list from before is not brought back, and it isn't called complete.
  await openWith({ waiting: left, restarts: { running: false } });
  await row.getByRole('button', { name: 'Review' }).click();
  look = { waiting: left, restarts: { running: true } };
  await asked.getByRole('button', { name: 'Restart', exact: true }).click();
  await says('Finishing update…');
  look = { restarts: { running: false } };
  await row.waitFor({ state: 'hidden' });
  assert.equal(await focusInCard(), true);
  // A run started elsewhere, after which a tub still waits.
  await openWith({ waiting: left, restarts: { running: true } });
  await says('Finishing update…');
  look = { waiting: [{ part: 'networks', tubs: ['notes'] }], restarts: { running: false } };
  await row.filter({ hasNotText: 'Finishing' }).waitFor();
  assert.equal(await row.locator('strong').innerText(), 'notes needs a restart to finish updating');
  // Nothing waits any more by the time it is reviewed: there is no question, and no run to call complete.
  look = { waiting: [], restarts: { running: false } };
  await row.getByRole('button', { name: 'Review' }).click();
  await row.waitFor({ state: 'hidden' });
  assert.equal(await asked.count(), 0);
  assert.equal(await focusInCard(), true);
  // Leaving while it looks: the question doesn't follow to another page.
  await openWith({ waiting: left, restarts: { running: false } });
  slow = new Promise(resolve => (answer = resolve));
  await row.getByRole('button', { name: 'Review' }).click();
  await page.evaluate(() => { location.hash = '#/tubs'; });
  await page.locator('.tile').first().waitFor();
  slow = undefined;
  answer();
  await page.waitForTimeout(700);
  assert.equal(await asked.count(), 0);
  // Leaving meanwhile: nothing touches the page left behind, or takes the focus on the next.
  await openWith({ waiting: left, restarts: { running: true } });
  await says('Finishing update…');
  look = { waiting: [], restarts: { running: false } };
  await says('Update complete');
  const leftRow = (await row.elementHandle())!;
  await row.focus();
  await page.evaluate(() => { location.hash = '#/tubs'; });
  await page.locator('.tile').first().waitFor();
  const here = await page.evaluateHandle(() => document.activeElement);
  await page.waitForTimeout(5500);
  assert.equal(await leftRow.evaluate(el => el.isConnected), false);
  assert.equal(await leftRow.evaluate(el => el.querySelector('[aria-live]')?.textContent), 'Update complete');
  assert.equal(await here.evaluate(el => el === document.activeElement), true);
  writes.length = 0;

  // Nothing is known to be affected, so there is nothing to ask.
  await openWith({ waiting: [{ part: 'relay', tubs: [] }], restarts: { running: false } });
  await says('Couldn’t finish updating');
  await row.getByRole('button', { name: 'Try again' }).click();
  await says('Finishing update…');
  assert.equal(await asked.count(), 0);
  assert.deepEqual(writes.splice(0), [{ path: '/v1/updates/finish', data: { tubs: [] } }]);
  assert.equal(await focused(), true);
  look = { waiting: [], restarts: { running: false } };
  await says('Update complete');
  await updates.getByRole('button', { name: 'Change automatic updates' }).focus();
  await row.waitFor({ state: 'hidden' });
  assert.equal(await updates.getByRole('button', { name: 'Change automatic updates' }).evaluate(el => el === document.activeElement), true, 'a focus elsewhere is left there');

  await openWith({ waiting: [{ part: 'head', tubs: [], elsewhere: true }], restarts: { running: false } });
  await says('Finish updating connections to other machines');
  await row.getByRole('button', { name: 'Review' }).click();
  await asked.getByRole('heading', { name: 'Finish updating connections to other machines now?' }).waitFor();
  await asked.getByText('Tubs on other machines may briefly lose connection.').waitFor();
  await asked.getByRole('button', { name: 'Finish update', exact: true }).waitFor();
  await page.keyboard.press('Escape');

  // It can't be told what one of them affects, so the question doesn't name a few as if that were all.
  const anyTub = 'Any tub on this or another machine may briefly lose connection.';
  await openWith({ waiting: [{ part: 'gateway', tubs: ['notes'] }, { part: 'relay', tubs: [], elsewhere: true, unknown: true }], restarts: { running: false } });
  await row.getByRole('button', { name: 'Review' }).click();
  await asked.getByRole('heading', { name: 'Restart notes now?' }).waitFor();
  await asked.getByText(anyTub, { exact: true }).waitFor();
  assert.equal(await asked.getByText('Tubs on other machines').count(), 0);
  await page.keyboard.press('Escape');
  await openWith({ waiting: [{ part: 'relay', tubs: [], elsewhere: true, unknown: true }], restarts: { running: false } });
  await says('Finish updating');
  await row.getByRole('button', { name: 'Review' }).click();
  await asked.getByRole('heading', { name: 'Finish updating now?' }).waitFor();
  await asked.getByText(anyTub, { exact: true }).waitFor();
  // It begins, and its answer is lost with the connection: no failure is made of that.
  await page.route('**/v1/updates/finish', route => { look = { waiting: [], restarts: { running: true } }; return route.abort(); }, { times: 1 });
  await asked.getByRole('button', { name: 'Finish update', exact: true }).click();
  await asked.waitFor({ state: 'detached' });
  await says('Finishing update…');
  look = { waiting: [], restarts: { running: false } };
  await says('Update complete');
  await row.waitFor({ state: 'hidden' });
  // It never arrived: that is said where it was asked.
  await openWith({ waiting: needs, restarts: { running: false } });
  await row.getByRole('button', { name: 'Review' }).click();
  await page.route('**/v1/updates/finish', route => route.abort(), { times: 1 });
  await asked.getByRole('button', { name: 'Restart', exact: true }).click();
  await asked.getByText(/^No response from this instance/).waitFor();
  await page.keyboard.press('Escape');
  await asked.waitFor({ state: 'detached' });

  // The longest name a tub can have fits a small phone, in the row and in the question.
  await page.setViewportSize({ width: 320, height: 700 });
  await openWith({ waiting: [{ part: 'gateway', tubs: ['photographs-of-the-whole-family1'] }], restarts: { running: false } });
  await row.getByRole('button', { name: 'Review' }).click();
  await asked.waitFor();
  for (const el of [page.locator('html'), asked]) assert(await el.evaluate(e => e.scrollWidth <= e.clientWidth));
  await page.keyboard.press('Escape');
  await asked.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1050, height: 850 });
  await page.unroute(reads);
  writes.length = 0;
  await visit('about');
  await page.waitForSelector('.helm .sailor');
  await page.click('.instance-edit');
  await page.click('.icon-dialog [role=option][aria-label=rocket]');
  await page.click('.icon-dialog [aria-label="Colour #3ddc97"]');
  const saveIcon = page.getByRole('button', { name: 'Save', exact: true });
  await saveIcon.click();
  await page.waitForSelector('.helm .instance-mark > i');
  assert.deepEqual(instanceProfile, { icon: 'rocket', color: '#3ddc97' });
  await page.click('.instance-edit');
  await page.setInputFiles('.icon-dialog input[type=file]', {
    name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid'),
  });
  await page.getByText('Choose a valid SVG, PNG, JPEG or WebP image.').waitFor();
  await page.setInputFiles('.icon-dialog input[type=file]', {
    name: 'test.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  });
  await page.waitForSelector('.icon-dialog img[src^="data:"]');
  await saveIcon.click();
  await page.waitForSelector('.helm img[src="/favicon.svg"]');
  await page.reload();
  await page.waitForSelector('.instance-edit img[src="/favicon.svg"]');
  await page.click('.instance-edit');
  await page.getByRole('button', { name: 'Default', exact: true }).click();
  await page.waitForSelector('.helm .sailor');
  await page.waitForSelector('.instance-edit .sailor');

  // The calendar opens the list of changes, and a square says its day. Alerts is gone: its old address is General.
  await visit('about');
  const days = page.locator('.scene-days');
  await page.waitForFunction(() => /[1-9][\d,]* changes in the last \d+ weeks/.test(document.querySelector('.scene-days')?.getAttribute('aria-label') ?? ''));
  await days.hover({ position: { x: 3, y: 3 } });
  assert.match(await page.locator('.scene-tip').innerText(), /^[\d,]+ changes? · Sun/);
  await days.click();
  await page.locator('dialog.drawer .receipt').first().waitFor();
  await page.keyboard.press('Escape');
  await page.goto(mock.url + '/#/settings/alerts');
  await page.waitForSelector('.update-panel');
  assert.equal(await page.locator('.set-page:not([hidden]) .set-title').textContent(), 'General');
  assert.equal(await page.locator('[data-section=alerts]').count(), 0);

  // Being in Fleet and usable from it is one switch: on asks to manage, off leaves. A machine
  // in Fleet without control (linked before, or from Desktop) shows as off and is widened only by a press.
  writes.length = 0;
  for (const [mode, on] of [['connect-off', false], ['connect-show', false], ['connect-manage', true]] as const) {
    await page.context().addCookies([{ name: 'mock', value: mode, url: mock.url }]);
    await page.goto('about:blank');
    await visit('connect');
    const connect = page.locator('.connect-rows').getByRole('switch');
    await connect.waitFor();
    assert.equal(await connect.count(), 1, mode);
    assert.equal(await connect.isChecked(), on, mode);
    assert.equal(await page.locator('.connect-rows').getByText('Leave Fleet').count(), mode === 'connect-show' ? 1 : 0);
    assert.deepEqual(writes, [], mode);
    await connect.click();
    if (on) await page.locator('.confirm-dialog').getByRole('button', { name: 'Turn off' }).click();
    await page.waitForTimeout(200);
    assert.deepEqual([...writes as { path: string, data: { scope: string } }[]].map(w => [w.path, w.data.scope]), [on ? ['/v1/connect', 'hide'] : ['/v1/connect/sign-in', 'manage']], mode);
    writes.length = 0;
  }
  await page.context().addCookies([{ name: 'mock', value: 'shebang-owner', url: mock.url }]);
  await page.goto('about:blank');

  await visit('services');
  await page.locator('.svc-footer .account-portrait .account-photo').waitFor();
  const consent = page.locator('[data-section=services] > summary input');
  assert.equal(await consent.isChecked(), true);
  const consentSent = page.waitForRequest(r => r.url().endsWith('/v1/services/consent'));
  await consent.click();
  await consentSent;
  await page.waitForSelector('details[open][data-section=services]');
  assert.deepEqual(writes.at(-1), { path: '/v1/services/consent', data: { agreed: false } });
  writes.length = 0;
  await page.goto('about:blank');
  await visit('account');
  await account.getByRole('button', { name: 'Manage account' }).click();
  const signedOut = page.waitForRequest(req => req.method() === 'DELETE' && req.url().endsWith('/v1/session'));
  await page.frameLocator('.account-panel iframe').getByText('Sign out', { exact: true }).click();
  await signedOut;
  await page.waitForSelector('[data-nav=account] .account-portrait', { state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('PASS Settings navigation, instance icons, conversion, setup dialogs, the calendar of changes and service consent');
} finally {
  await browser.close();
  await mock.close();
}
