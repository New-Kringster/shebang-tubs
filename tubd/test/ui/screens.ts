// Every screen and state of the dashboard worth looking at, against the
// stand-in tubd in mock.ts: which state it is in, where it opens, and what to
// do once it is up. shots.ts photographs them; the wording tub
// (wording/server.ts) replays them in a browser so the words can be edited.
//
// A screen's `then` also runs in the browser, through wording/editor.js's
// small stand-in for Playwright's Page: use locator(), click(), frameLocator(), getByRole(),
// waitForSelector(), waitForTimeout(), waitForFunction(), mouse, keyboard,
// route() and viewportSize(), and to plain JavaScript inside it (no helper
// but openSection, no imports).
import type { Page } from 'playwright-core';

/** Shows a tub's tab, or the card of its Settings: on a phone the tabs open from their button first. */
export async function openSection(p: Page, id: string): Promise<void> {
  const page = ({ general: 'general', away: 'general', services: 'addresses', mesh: 'addresses', visits: 'addresses', env: 'environment', limits: 'limits', disk: 'limits', tasks: 'automation', previews: 'automation', logs: 'logs', files: 'files', snapshots: 'snapshots', schedule: 'snapshots' } as Record<string, string>)[id];
  const tab = page ? 'settings' : id === 'resources' || id === 'analytics' ? 'usage' : id;
  const toggle = p.locator('.secnav-toggle');
  if (await toggle.isVisible()) await toggle.click();
  await p.locator(`.secnav-item[data-section="${tab}"]`).click();
  if (page) await p.locator(`.set-link[data-page="${page}"]`).click();
}

/** Opens a tub's private network popup, from its place in the Addresses drawing. */
export async function openMesh(p: Page): Promise<void> {
  await openSection(p, 'mesh');
  await p.locator('.net-private .net-name').click();
  await p.waitForSelector('dialog.mesh-dialog');
}

/** Puts the bar over the page that a machine has when it is one of several, as dash.tubs.dev does. What is chosen in it goes to `window.chosen`. */
export async function showBar(p: Page, shown: { id: string; machines: object[]; minutes?: number }): Promise<void> {
  await p.evaluate(async ({ minutes, ...shown }) => {
    const w = window as any, link = document.createElement('link'), from = '/fleet/bar.js';
    link.rel = 'stylesheet';
    link.href = '/fleet/bar.css';
    document.head.append(link);
    await new Promise((resolve, reject) => { link.onload = resolve; link.onerror = () => reject(Error('No ' + link.href)); });
    w.chosen = [];
    w.bar = (await import(from)).machineBar({ go: (id: string) => w.chosen.push(id), end: async () => { w.chosen.push('end'); } });
    w.bar.show({ ...shown, ...(minutes ? { until: Date.now() + minutes * 60_000 } : {}) });
  }, shown);
}
const NEAR = [{ id: 'a', name: 'studio', status: 'Online', profile: { icon: 'monitor', color: '#4d9de0' } }, { id: 'b', name: 'nas', status: 'Online', profile: { icon: 'hard-drive', color: '#ff9f1c' } }, { id: 'c', name: 'attic', status: 'Offline' }];

/** A tub's deploy graph, drawn. */
async function openGraph(p: Page): Promise<void> {
  await openSection(p, 'deploys');
  await p.waitForSelector('.dg-row .dg-time');
  await p.waitForSelector('.dg-waiting:not([hidden]), .dg-rows:not(:has([data-row=m8]))', { state: 'attached' });
}

/** Opens what a deploy's button asks. A phone has the button in the deploy's log. */
async function askFrom(p: Page, title: string, button: string): Promise<void> {
  const row = p.locator('.dg-row', { hasText: title });
  if (await p.evaluate(() => matchMedia('(hover: none)').matches)) {
    await row.locator('.dg-open').click();
    await p.locator(`dialog.log-dialog ${button}`).click();
  } else {
    await row.locator(button).focus();
    await p.keyboard.press('Enter');
  }
  await p.waitForSelector('dialog[open].confirm-dialog');
}

export interface Screen {
  name: string;
  /** Which state the stand-in tubd is in (see mock.ts). */
  mode?: string;
  hash: string;
  /** What to do once the page is up: open a section, a file, a drawer. */
  then?: (page: Page) => Promise<void>;
  editorThen?: (page: Pick<Page, 'locator' | 'getByRole' | 'waitForSelector'>) => Promise<void>;
  /** What the page shows when it is ready. */
  ready: string;
  /** Capture only the screen, not the whole page: a full-page capture scrolls, which closes a hover note. */
  screenOnly?: boolean;
  /** This fixture exists only on the loopback test server. */
  loopbackOnly?: boolean;
}

/** Opens what Review in Settings › Updates asks. */
async function askRestarts(p: Page): Promise<void> {
  await p.locator('.restarts .btn').click();
  await p.waitForSelector('.confirm-dialog');
}

/** Makes the page look opened at the dashboard's own address: GET /v1/tunnel says the dashboard is at the page's host. */
async function openedAtDashboard(p: Page): Promise<void> {
  await p.route('**/v1/tunnel', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    body.dashboardAddress = { ...body.dashboardAddress, host: new URL(p.url()).hostname, public: true, state: 'reserved' };
    await route.fulfill({ response: res, json: body });
  });
  await p.reload();
  await p.waitForSelector('.tunnel-row:not(.loading-row)');
}

/** Past the moment in which a request's popup ignores presses. */
const pressable = (p: Page) => p.waitForSelector('dialog.summon:not([data-hold])');

/** Flashdeck's setup, as far as the nth of its steps. */
async function setupStep(p: Page, n: number): Promise<void> {
  const d = p.locator('dialog.summon');
  const go = async (then: string) => { await d.locator('.btn-primary').click(); await d.getByText(then).waitFor(); };
  await pressable(p);
  await d.locator('.head-choice').first().click();
  await go('2 of 5');
  if (n > 1) { await d.locator('input').fill('Flashdeck'); await go('3 of 5'); }
  if (n > 2) { await d.locator('.head-choice').first().click(); await go('4 of 5'); }
  if (n > 3) await go('5 of 5');
}

export const SCREENS: Screen[] = [
  { name: 'remote-off', mode: 'remote-off', hash: 'v1/remote-dashboard', ready: 'form input' },
  { name: 'remote-error', mode: 'remote-off', loopbackOnly: true, hash: 'v1/remote-dashboard', ready: 'form input', then: async (p) => {
    await p.locator('form input').fill('incomplete');
    await p.locator('form button').click();
    await p.waitForSelector('#error:not(:empty)');
  } },
  { name: 'remote-waiting', mode: 'remote-waiting', hash: 'v1/remote-dashboard', ready: 'form button' },
  { name: 'remote-online', mode: 'remote-online', hash: 'v1/remote-dashboard', ready: 'form button' },
  { name: 'remote-disconnect', mode: 'remote-online', loopbackOnly: true, hash: 'v1/remote-dashboard', ready: 'form button', screenOnly: true, then: async p => {
    await p.locator('form button').click();
    await p.waitForSelector('dialog[open] .link-break');
  } },
  { name: 'setup-installer', mode: 'installer', loopbackOnly: true, hash: '_setup', ready: '#code' },
  { name: 'setup', mode: 'setup', hash: '', ready: '.sherlock-embed:not(.loading) iframe' },
  { name: 'setup-local', mode: 'setup', hash: '', ready: '.auth-body > .switch', then: async p => {
    await p.locator('.auth-body > .switch').click();
    await p.waitForSelector('input[name=again]');
  } },
  { name: 'setup-info', mode: 'setup', hash: '', ready: '.setup-admin', then: (p) => p.locator('.auth-head button').click() },
  { name: 'signin-desktop', mode: 'signin-desktop', hash: '', ready: '.auth-body .identity-card' },
  { name: 'signin', mode: 'signin', hash: '', ready: '.sherlock-embed:not(.loading) iframe' },
  // The embedded sign-in can't start: why, and the old button.
  { name: 'signin-embed-down', mode: 'signin-embed-down', hash: '', ready: '.sherlock-fallback:not([hidden]) .btn' },
  // Settings › Shebang services › Your account: linking shebang in a dialog, with the embedded sign-in.
  { name: 'settings-link-shebang', hash: '#/settings/account', ready: '[data-section=account] .linked .btn', screenOnly: true, then: async (p) => {
    const link = p.locator('[data-section=account] .linked .btn', { hasText: 'Link account' });
    await link.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await link.click();
    await p.waitForSelector('dialog.link-dialog .sherlock-embed:not(.loading) iframe');
  } },
  // A beta build: blue-ribboned cap and a Beta tag on the wordmark, blue Tubbie in the tab.
  { name: 'signin-beta', mode: 'signin-beta', hash: '', ready: '.auth .brand-beta' },
  { name: 'tubs-beta', mode: 'beta', hash: '#/tubs', ready: '.tile' },
  // Forgot password: `recover` in tubd's container prints a code, then the code sets up a local account.
  { name: 'signin-forgot', mode: 'signin', hash: '', ready: '.auth-forgot', then: async (p) => {
    await p.locator('.auth-forgot').click();
    await p.waitForSelector('.recovery-where');
  } },
  { name: 'signin-desktop-recover', mode: 'signin-desktop', hash: '', ready: '.auth-forgot', then: async p => {
    await p.locator('.auth-forgot').click();
    await p.waitForSelector('.recovery-where');
  } },
  { name: 'signin-desktop-logs', mode: 'signin-desktop-password', hash: '', ready: '.auth-forgot', then: async p => {
    await p.locator('.auth-forgot').click();
    await p.locator('.recovery .btn-primary').click();
    await p.waitForSelector('.recovery-sent');
  } },
  { name: 'signin-recovery', mode: 'signin', hash: '', ready: '.auth-forgot', then: async (p) => {
    await p.locator('.auth-forgot').click();
    await p.locator('.recovery .btn-primary').click();
    await p.waitForSelector('.recovery-code');
  } },
  // No shell: tubd prints the code in its logs instead, and says until when it works.
  { name: 'signin-recovery-logs', mode: 'signin', hash: '', ready: '.auth-forgot', then: async (p) => {
    await p.locator('.auth-forgot').click();
    await p.locator('.recovery-logs .linkish').click();
    await p.waitForSelector('.recovery-sent');
  } },
  { name: 'onboarding-name-open', mode: 'fresh', hash: '#/welcome/1', ready: '.personal-icons[inert]', then: async p => {
    await p.click('.personal-icons + .choice-toggle[aria-expanded=false]');
    await p.waitForSelector('.personal-icons:not([inert]) + .choice-toggle[aria-expanded=true]');
    await p.mouse.move(0, 0);
  } },
  { name: 'onboarding-name-custom', mode: 'fresh', hash: '#/welcome/1', ready: '.personal-icons', then: async p => {
    await p.waitForFunction(() => document.querySelector('link[rel="icon"]')?.getAttribute('href')?.startsWith('data:image/png'));
    await p.locator('.name-card input[type=text]').fill('mission-control');
    await p.click('.personal-icons + .choice-toggle[aria-expanded=false]');
    await p.locator('.personal-icons [value="rocket"]').click();
    await p.click('.swatches + .choice-toggle[aria-expanded=false]');
    await p.locator('.personal-options [value="#9b7bff"]').click();
    await p.waitForFunction(() => document.title === 'mission-control · Set up');
    await p.waitForFunction(async () => {
      const image = new Image();
      image.src = document.querySelector('link[rel="icon"]')?.getAttribute('href') ?? '';
      await image.decode();
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      // The lower half must show the selected purple rocket, including its exhaust.
      return ctx.getImageData(0, 32, 64, 32).data.some((v, i, pixels) =>
        i % 4 === 0 && v === 155 && pixels[i + 1] === 123 && pixels[i + 2] === 255);
    });
  } },
  { name: 'onboarding-name-folded', mode: 'fresh', hash: '#/welcome/1', ready: '.personal-icons', then: async p => {
    await p.click('.personal-icons + .choice-toggle[aria-expanded=false]');
    await p.click('.personal-icons [value="rocket"]');
    await p.click('.swatches + .choice-toggle[aria-expanded=false]');
    await p.locator('.personal-custom input').fill('#f0a040');
    await p.click('.swatches + .choice-toggle[aria-expanded=true]');
    await p.click('.personal-icons + .choice-toggle[aria-expanded=true]');
    await p.waitForSelector('.personal-icons[inert] [value="rocket"][aria-pressed=true]');
    await p.waitForSelector('.swatches[inert] .custom-chip');
    await p.mouse.move(0, 0);
  } },
  { name: 'onboarding-name-browse', mode: 'fresh', hash: '#/welcome/1', ready: '.personal-browse', then: async p => {
    await p.locator('.personal-browse').click();
    await p.waitForSelector('.icon-dialog .icon-pick');
  } },
  { name: 'onboarding-name-scroll', mode: 'fresh', hash: '#/welcome/1', ready: '.personal-browse', screenOnly: true, then: async p => {
    await p.click('.personal-browse');
    await p.waitForSelector('.pick-grid .icon-pick');
    if (await p.evaluate(() => document.querySelectorAll('.pick-grid .icon-pick').length >= 120)) throw new Error('Expected a partial icon list');
    for (const index of [61, 121]) {
      await p.evaluate(() => {
        const grid = document.querySelector('.pick-grid')!;
        grid.scrollTop = grid.scrollHeight;
      });
      await p.waitForSelector(`.pick-grid .icon-pick:nth-child(${index})`);
    }
    await p.click('.pick-grid .icon-pick:nth-child(121)');
    await p.waitForSelector('.pick-grid .icon-pick:nth-child(121)[aria-selected=true]');
  } },
  { name: 'onboarding-name', mode: 'fresh', hash: '#/welcome/1', ready: '.name-address img[src="/brands/instance-hat.svg"]' },
  // Remote control starts on in a new setup. Off, the step just opens the dashboard.
  { name: 'onboarding-name-remote-off', mode: 'fresh', hash: '#/welcome/1', ready: '.setup-remote .switch:checked', then: async p => {
    await p.locator('.setup-remote .switch').click();
    await p.getByRole('button', { name: 'Open dashboard' }).waitFor();
  } },
  { name: 'onboarding-name-shuffle', mode: 'fresh', hash: '#/welcome/1', ready: '.personal-icons [aria-pressed=true] img', then: async p => {
    await p.locator('.name-row input').fill('before-shuffle');
    await p.click('.name-row button');
    await p.waitForSelector('.personal-icons [aria-pressed=true] i');
    await p.waitForSelector('.personal-options .swatch[aria-pressed=true]');
    await p.waitForFunction(() => {
      const name = document.querySelector<HTMLInputElement>('.name-row input')?.value;
      return name && name !== 'before-shuffle' && document.querySelector('.name-preview')?.textContent?.startsWith(name + '.');
    });
  } },
  // tubs.dev refused the name: the web step sends the owner back here.
  { name: 'onboarding-name-taken', mode: 'web-taken', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').nth(1).click();
    await p.click('.claim-address');
    await p.click('.free-address .form-error .linkish');
    await p.waitForSelector('.wizard .name-card .form-error');
  } },
  { name: 'onboarding-services', mode: 'fresh', hash: '#/welcome/2', ready: '.wizard .svc-agree.off' },
  { name: 'onboarding-services-agree', mode: 'fresh', hash: '#/welcome/2', ready: '.wizard .svc-agree', screenOnly: true, then: async (p) => {
    await p.locator('.svc-switch').click();
    await p.waitForSelector('dialog.terms-dialog[open]');
  } },
  { name: 'onboarding-services-privacy', mode: 'fresh', hash: '#/welcome/2', ready: '.wizard .svc-agree', screenOnly: true, then: async p => {
    await p.click('.svc-switch');
    await p.waitForSelector('.terms-dialog[open] .terms section:nth-child(5) a[href="https://shebang.pro/privacy"][target="_blank"]');
    await p.evaluate(() => document.querySelector('.terms section:nth-child(5)')?.scrollIntoView({ block: 'start' }));
  } },
  { name: 'onboarding-services-records', mode: 'fresh', hash: '#/welcome/2', ready: '.wizard .svc-agree', screenOnly: true, then: async p => {
    await p.click('.svc-switch');
    await p.waitForSelector('.terms-dialog[open] .terms section:nth-child(8) li');
    await p.evaluate(() => document.querySelector('.terms section:nth-child(7)')?.scrollIntoView({ block: 'start' }));
  } },
  { name: 'onboarding-services-telemetry', mode: 'web-extra', hash: '#/welcome/2', ready: '.wizard .usage-choice input:checked:enabled', then: async p => {
    await p.click('.usage-choice .linkish');
    await p.waitForSelector('.telemetry-dialog[open]');
  } },
  { name: 'onboarding-services-optional', mode: 'fresh', hash: '#/welcome/2', ready: '.wizard .usage-choice input:checked:enabled', then: async p => {
    await p.locator('.usage-choice input').click();
    await p.waitForSelector('.usage-choice input:not(:checked):enabled');
  } },
  { name: 'onboarding-services-connected', mode: 'web-extra', hash: '#/welcome/2', ready: '.wizard .svc-connected' },
  { name: 'onboarding-services-disconnect', mode: 'web-extra', hash: '#/welcome/2', ready: '.wizard .svc-connected', screenOnly: true, then: async (p) => {
    await p.locator('.svc-account .btn').click();
    await p.waitForSelector('dialog[open]');
  } },
  { name: 'onboarding-services-agreed', mode: 'web-account', hash: '#/welcome/2', ready: '.wizard .svc-account .btn' },
  // Onboarding shows what everyone gets: SbIS. Nothing from the beta.
  { name: 'onboarding-services-sbis', mode: 'web-extra', hash: '#/welcome/2', ready: '.wizard .svc-connected', then: async (p) => {
    await p.waitForSelector('.wizard .svc-inc:nth-child(2)');
    const items = await p.locator('.wizard .svc-inc').count();
    if (items !== 2) throw new Error(`Expected SbIS and MESH, got ${items} services`);
    if (await p.locator('.wizard .tag-beta, .wizard .beta-code').count()) throw new Error('onboarding shows the beta');
  } },
  { name: 'settings-services-limits', hash: '#/settings/services', ready: '.svc-name', screenOnly: true, then: async (p) => {
    await p.getByRole('button', { name: 'Show apps using TURN by shebang' }).click();
    await p.waitForSelector('.relay-dialog .service-limits');
    await p.waitForSelector('.relay-dialog .grant-row, .relay-dialog .grant-list .muted');
  } },
  { name: 'settings-services-email-limits', hash: '#/settings/services', ready: '.svc-name', screenOnly: true, then: async (p) => {
    await p.getByRole('button', { name: 'Show apps using Email by shebang' }).click();
    await p.waitForSelector('.relay-dialog .service-limits');
    await p.waitForSelector('.relay-dialog .grant-row, .relay-dialog .grant-list .muted');
  } },
  // Outside the beta, onboarding never asks for the access code: that is in Settings.
  { name: 'onboarding-services-public', mode: 'web-public', hash: '#/welcome/2', ready: '.wizard .svc-connected', then: async (p) => {
    await p.waitForSelector('.wizard .svc-inc:nth-child(2)');
    if (await p.locator('.wizard .beta-code').count()) throw new Error('onboarding asks for the access code');
  } },
  { name: 'onboarding-web', mode: 'fresh', hash: '#/welcome/3', ready: '.wizard .web-choices' },
  { name: 'onboarding-web-cloudflare', mode: 'fresh', hash: '#/welcome/3', ready: '.setup-option', then: async p => {
    await p.locator('.setup-option > summary').first().click();
    await p.waitForSelector('.btn-cloudflare');
  } },
  { name: 'onboarding-web-token', mode: 'fresh', hash: '#/welcome/3', ready: '.setup-option', then: async p => {
    await p.locator('.setup-option > summary').first().click();
    await p.locator('.setup-option .alt > summary').first().click();
    await p.waitForSelector('.setup-option input[type=password]');
  } },
  { name: 'onboarding-web-proxy', mode: 'fresh', hash: '#/welcome/3', ready: '.setup-option', then: async p => {
    await p.waitForSelector('.web-step .setup-option:not([inert]) > summary');
    if (await p.locator('.web-step .stack-toggle').count()) throw new Error('Web address choices must be directly available');
    await p.locator('.setup-option > summary').nth(1).click();
    await p.locator('.prov-proxies > button').click();
    await p.waitForSelector('.prov-proxies form');
  } },
  { name: 'onboarding-web-dashboard', mode: 'fresh', hash: '#/welcome/3', ready: '.setup-option', then: async p => {
    await p.waitForSelector('.web-step .setup-option:not([inert]) > summary');
    await p.locator('.setup-option > summary').last().click();
    await p.waitForSelector('.dash-label');
  } },
  { name: 'onboarding-web-still-connected', mode: 'public', hash: '#/welcome/3', ready: '.web-step .tunnel-row', then: async p => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.web-step > [role=status]');
    await p.waitForSelector('.web-step .tunnel-row');
    if (await p.locator('.lan-only').count()) throw new Error('Connected domain reported as local only');
  } },
  // Outside the beta, no free address: without a domain the tubs stay on the network.
  { name: 'onboarding-web-public', mode: 'web-public', hash: '#/welcome/3', ready: '.setup-option', then: async p => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.lan-only');
    if (await p.locator('.free-address, .claim-address').count()) throw new Error('Free address offered outside the beta');
  } },
  { name: 'onboarding-web-zones', mode: 'web-zones', hash: '#/welcome/3', ready: '.zone-picker select', then: async p => {
    await p.locator('.zone-picker select').selectOption('example.org');
    await p.waitForFunction(() => document.querySelector('.zone-preview code')?.textContent === 'notes.example.org');
  } },
  { name: 'onboarding-web-zones-open', mode: 'web-zones', hash: '#/welcome/3', ready: '.zone-picker select', then: async p => {
    await p.click('.zone-picker select');
  } },
  { name: 'onboarding-web-details', mode: 'web-extra', hash: '#/welcome/3', ready: '.web-step .tunnel-row', then: async p => {
    await p.click('.web-step .tunnel-row summary');
    await p.waitForSelector('.web-step .tunnel-row dl');
  } },
  { name: 'onboarding-web-access', mode: 'web-extra', hash: '#/welcome/3', ready: '.web-step .tunnel-row', then: async p => {
    await p.waitForSelector('.web-step .setup-option:not([inert]) > summary');
    await p.locator('.setup-option > summary').last().click();
    await p.waitForSelector('.web-step .dash-row .switch');
  } },
  { name: 'onboarding-web-own', mode: 'web-extra', hash: '#/welcome/3', ready: '.web-step .tunnel-row', then: async p => {
    if (await p.locator('.free-address, .claim-address, .relay-extra').count()) throw new Error('Free address offered alongside a configured domain');
  } },
  { name: 'onboarding-web-own-on', mode: 'web-extra-on', hash: '#/welcome/3', ready: '.prov.relay .tunnel-row' },
  { name: 'onboarding-web-connecting', mode: 'web-zones', hash: '#/welcome/3', ready: '.web-choice', then: async p => {
    await p.locator('.web-choice').nth(1).click();
    await p.route('**/v1/tunnel/relay', async (route) => {
      if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.click('.claim-address');
    await p.waitForSelector('.relay-slot .skeleton');
  } },
  { name:'settings-menu', hash:'#/settings', ready:'.set-nav', screenOnly:true },
  { name:'settings-general', hash:'#/settings/general', ready:'.update-panel' },
  { name:'settings-general-aquarium-on', hash:'#/settings/general', ready:'.update-panel', then: async p => {
    await p.getByRole('switch', { name: 'Show aquarium' }).click();
  } },
  { name:'settings-apps', hash:'#/settings/apps', ready:'.signin-row' },
  { name:'settings-network-public', mode:'network-public', hash:'#/fleet/network', ready:'.mesh-current .svc-reading' },
  { name:'settings-network', hash:'#/settings/network', ready:'.tunnel-row:not(.loading-row)' },
  { name:'settings-network-off', mode:'tunnel-off', hash:'#/settings/network', ready:'.tn-box[data-state=off]' },
  { name:'settings-network-turn-off', hash:'#/settings/network', ready:'.tn-row', screenOnly:true, then:async p => {
    await p.getByRole('switch', { name:'ocrelo.com', exact:true }).click();
    await p.waitForSelector('dialog.confirm-dialog');
  } },
  { name:'settings-network-move', hash:'#/settings/network', ready:'.tn-row', screenOnly:true, then:async p => {
    const plug = p.getByRole('button', { name:'Change app, flashdeck.ocrelo.com' });
    // On a phone it is in the menu of the tub beside the address.
    if (await plug.isVisible()) await plug.click();
    else { await p.getByRole('button', { name:'flashdeck, flashdeck.ocrelo.com' }).click(); await p.getByRole('menuitem', { name:'Change app' }).click(); }
    await p.locator('dialog .app-pick', { hasText:'jellyfin' }).click();
  } },
  { name:'settings-network-pull', hash:'#/settings/network', ready:'.tn-row', screenOnly:true, then:async p => {
    if (!await p.locator('.tn-tub').first().isVisible()) return; // a phone has no lines to the tubs
    const at = async (x:import('playwright-core').Locator) => { const r = (await x.boundingBox())!; return [r.x + r.width / 2, r.y + r.height / 2] as const; };
    await p.mouse.move(...await at(p.getByRole('button', { name:'Change app, flashdeck.ocrelo.com' })));
    await p.mouse.down();
    await p.mouse.move(...await at(p.locator('.tn-tub', { hasText:'jellyfin' })), { steps:4 });
  } },
  { name:'settings-network-here', mode:'tunnel-here', hash:'#/settings/network', ready:'.tn-row', screenOnly:true, then:async p => {
    await p.getByRole('switch', { name:'ocrelo.com', exact:true }).click();
    await p.waitForSelector('dialog.confirm-dialog');
  } },
  { name:'settings-network-stuck', mode:'tunnel-stuck', hash:'#/settings/network', ready:'.tn-row', screenOnly:true, then:async p => {
    await p.getByRole('switch', { name:'ocrelo.com', exact:true }).click();
    await p.waitForSelector('dialog[open] a[href="#/fleet/connect"]');
  } },
  { name:'settings-network-went', mode:'tunnel-here', hash:'#/settings/network', ready:'.tn-row', screenOnly:true, then:async p => {
    await p.getByRole('switch', { name:'ocrelo.com', exact:true }).click();
    await p.locator('dialog.confirm-dialog .btn-primary').click();
    await p.waitForSelector('.auth-body.moved');
  } },
  { name:'settings-storage', hash:'#/settings/storage', ready:'.snapshot-facts' },
  { name:'settings-reserved', hash:'#/settings/public', ready:'.dash-home .switch', then:async p => {
    if (await p.locator('.mobile-switch').count()) throw new Error('Mobile connect is still visible');
  } },
  { name:'tubs-lift', hash:'#/tubs', ready:'.fleet .tile[data-tub]', screenOnly:true, then:async p => {
    const card = p.locator('.fleet .tile[data-tub]').first();
    const name = card.locator('.tile-name');
    await name.hover();
    const box = (await name.boundingBox())!;
    await p.mouse.down();
    await p.waitForSelector('.floating-tub');
    await p.mouse.move(box.x+box.width/2+17,box.y+box.height/2-31,{steps:5});
  } },
  { name:'tubs-reorder', hash:'#/tubs', ready:'.fleet .tile[data-tub]', screenOnly:true, then:async p => {
    const card = p.locator('.fleet .tile[data-tub]').first();
    await card.locator('.tile-name').click({delay:550});
    await p.waitForSelector('.fleet .picked');
  } },
  // Switching options must leave an existing address intact.
  { name: 'onboarding-web-switch', mode: 'web-relay', hash: '#/welcome/3', ready: '.web-step .tunnel-row', then: async (p) => {
    await p.locator('.web-choice').first().click();
    await p.waitForSelector('.prov.relay .tunnel-row');
    if (await p.locator('.claim-address').count()) throw new Error('Second offer on an existing address');
  } },
  { name: 'onboarding-web-lan', mode: 'web-lan', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.lan-only');
  } },
  // An account is needed before offering an address.
  { name: 'onboarding-web-account', mode: 'web-account', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.lan-only');
    if (await p.locator('.web-step :text("tubs.dev")').count()) throw new Error('Unexpected tubs.dev offer');
  } },
  { name: 'onboarding-web-relay', mode: 'web-relay', hash: '#/welcome/3', ready: '.web-step .tunnel-row' },
  { name: 'onboarding-signin', mode: 'fresh', hash: '#/welcome/4', ready: '.wizard .signin-row' },
  { name: 'onboarding-github', mode: 'fresh', hash: '#/welcome/5', ready: '.wizard .gh-start .btn-github' },
  { name: 'onboarding-github-token', mode: 'fresh', hash: '#/welcome/5', ready: '.wizard .gh-start', then: (p) => p.locator('.gh-alt > summary').click() },
  { name: 'onboarding-github-wait', mode: 'github-wait', hash: '#/welcome/5', ready: '.wizard .device-code' },
  { name: 'onboarding-github-done', hash: '#/welcome/5', ready: '.wizard .gh-done' },
  { name: 'onboarding-rules', mode: 'fresh', hash: '#/welcome/6', ready: '.wizard .rules.folded .rule' },
  // A click on the faded rules opens the whole list.
  { name: 'onboarding-rules-open', mode: 'fresh', hash: '#/welcome/6', ready: '.wizard .rules.folded .rule', then: async (p) => {
    await p.waitForTimeout(1200); // the step's view transition covers the page until it ends
    await p.locator('.wizard .rules .rule').nth(2).click({ force: true });
    await p.waitForSelector('.wizard .rules:not(.folded) ~ .rule-add:not(.stack-hidden)');
  } },
  { name: 'onboarding-agents', mode: 'fresh', hash: '#/welcome/7', ready: '.wizard .agent-preview' },
  { name: 'onboarding-agents-preview', mode: 'fresh', hash: '#/welcome/7', ready: '.wizard .agent-preview', then: async p => {
    await p.locator('.agent-preview[aria-expanded=false]').press('Enter');
    await p.waitForSelector('.agent-preview[aria-expanded=true]');
    await p.waitForSelector('.agent-prompt:visible');
  } },
  // Fixed overview, including existing bookmarks to the old grid.
  { name: 'overview', hash: '#/', ready: '.stress-word' },
  { name: 'overview-history', hash: '#/standard', ready: '.stress-word', then: async p => {
    await p.click('[data-open="History"]');
    await p.waitForSelector('dialog .sys-line');
  } },
  { name: 'overview-help', hash: '#/', ready: '.stress-word', then: async p => { await p.click('[data-open="Server"]'); await p.click('.instance-more:last-of-type summary'); } },
  { name: 'overview-details', hash: '#/', ready: '.stress-word', then: async p => { await p.click('[data-open="Server"]'); } },
  { name: 'overview-memory', hash: '#/', ready: '.stress-word', then: async p => { await p.locator('.resource').nth(1).click(); } },
  { name: 'overview-idle', mode: 'empty', hash: '#/', ready: '.quick-tubs .btn' },
  { name: 'overview-nightly', mode: 'nightly', hash: '#/', ready: '.deck.nightly .stress-word' },
  { name: 'overview-healthy', mode: 'healthy', hash: '#/', ready: '.stress-word' },
  { name: 'overview-sweating', mode: 'sweating', hash: '#/', ready: '.stress-word' },
  { name: 'overview-critical', mode: 'critical', hash: '#/', ready: '.stress-word' },
  { name: 'overview-unavailable', mode: 'no-stats', hash: '#/', ready: '.stress-word' },
  // The network center on this instance's mesh head, including external machines and a paused link.
  // Fleet: machines and their agents, the private network with its map, and what friends share.
  { name: 'fleet', mode: 'fleet-all', hash: '#/fleet', ready: '.fm-outside .fm-card' },
  { name: 'fleet-overview-follows', mode: 'fleet-joined', hash: '#/fleet', ready: '.fm-outside .fm-card' },
  { name: 'fleet-overview-guest', mode: 'sharing-guest', hash: '#/fleet', ready: '.fm-outside .fm-card' },
  { name: 'fleet-overview-many', mode: 'agents-many', hash: '#/fleet', ready: '.fm-outside .fm-card' },
  { name: 'fleet-overview-empty', mode: 'fleet-none', hash: '#/fleet', ready: '.fm-outside .fm-none' },
  { name: 'fleet-machines', mode: 'connect-manage', hash: '#/fleet/machines', ready: '.mc-open' },
  { name: 'fleet-machines-ssh-off', mode: 'ssh-off', hash: '#/fleet/machines', ready: '.mc-open' },
  { name: 'fleet-machines-ssh-failed', mode: 'ssh-failed', hash: '#/fleet/machines', ready: '.mc-open' },
  { name: 'fleet-network', mode: 'mesh-own', hash: '#/fleet/network', ready: '.mesh-live .svc-reading', screenOnly: true, then: async p => {
    await p.frameLocator('iframe.mesh-editor').locator('.router').first().waitFor();
  } },
  { name: 'fleet-devices', mode: 'mesh-own', hash: '#/fleet/network/devices', ready: '.mesh-live .svc-reading', screenOnly: true, then: async p => {
    await p.frameLocator('iframe.mesh-editor').locator('.machines').first().waitFor();
  } },
  { name: 'fleet-network-joined', mode: 'mesh-join', hash: '#/fleet/network', ready: '.mesh-current' },
  { name: 'fleet-network-off', mode: 'mesh-off', hash: '#/fleet/network', ready: '.mesh-setup-open' },
  { name: 'fleet-sharing', mode: 'relay-connect', hash: '#/fleet/sharing', ready: '.sharing-grid .identity-card' },
  { name: 'account-actions', mode: 'mesh-own', hash: '#/', ready: '.stress-word', screenOnly: true, then: async p => {
    await p.click('[data-nav=account]');
    await p.waitForSelector('#account-actions:popover-open');
  } },
  { name: 'bar-menu', mode: 'mesh-own', hash: '#/', ready: '.stress-word', screenOnly: true, then: async p => {
    await showBar(p, { id: 'a', machines: NEAR, minutes: 58 });
    await p.click('#machine-switcher');
    await p.waitForSelector('#switch-menu:popover-open');
  } },
  // A machine's own page, when Tubs knows of others.
  { name: 'machine-menu', mode: 'fleet-all', hash: '#/', ready: '#machine-switcher b', screenOnly: true, then: async p => {
    await p.click('#machine-switcher');
    await p.waitForSelector('#switch-menu:popover-open');
  } },
  { name: 'bar-ending', mode: 'mesh-own', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async p => {
    await showBar(p, { id: 'a', machines: NEAR, minutes: 4 });
    await p.waitForSelector('.time-left:not([hidden])');
  } },
  { name:'network-tunnel', mode:'mesh-hosted', hash:'mesh/index.html', ready:'.tunnel-body', editorThen:async p=>{await p.getByRole('button',{name:'Tunnel',exact:true}).click();await p.getByRole('button',{name:'Studio link',exact:true}).click();await p.locator('dialog h3').last().waitFor();}},
  { name:'network-instructions', mode:'mesh-private', hash:'mesh/index.html', ready:'.tunnel-body', editorThen:async p=>{await p.getByRole('button',{name:'Tunnel',exact:true}).click();await p.getByRole('button',{name:'Studio link',exact:true}).click();await p.getByRole('button',{name:'View instructions'}).click();await p.waitForSelector('textarea');}},
  {name:'network-destination',mode:'mesh-private',hash:'mesh/index.html',ready:'.router',editorThen:async p=>{
    await p.locator('[data-handle="default"]').last().click();
    await p.waitForSelector('.destinations');
  }},
  {name:'network-destination-create',mode:'mesh-private',hash:'mesh/index.html',ready:'.router',editorThen:async p=>{
    await p.locator('[data-handle="node:laptop"]').last().click();
    await p.getByRole('button',{name:'Create tunnel',exact:true}).click();
    await p.waitForSelector('dialog input');
  }},
  {name:'network-private',mode:'mesh-private',hash:'mesh/index.html',ready:'.tunnel-body'},
  {name:'network-tunnel-setup',mode:'mesh-own',hash:'mesh/index.html',ready:'.router',editorThen:async p=>{await p.getByRole('button',{name:'Tunnel',exact:true}).click();await p.waitForSelector('dialog');}},
  {name:'network-tunnel-join',mode:'mesh-hosted',hash:'mesh/index.html',ready:'.router',editorThen:async p=>{await p.getByRole('button',{name:'Tunnel',exact:true}).click();await p.getByRole('button',{name:'Join with code'}).click();await p.waitForSelector('dialog input');}},
  { name:'network-code', mode:'mesh-hosted', hash:'mesh/index.html', ready:'.tunnel-body', editorThen:async p=>{await p.getByRole('button',{name:'Tunnel',exact:true}).click();await p.locator('dialog input').waitFor();}},
  { name: 'network-hosted', mode: 'mesh-hosted', hash: 'mesh/index.html', ready: '.head-capacity' },
  { name: 'network-hosted-tubs', mode: 'mesh-hosted', hash: 'mesh/index.html#/mesh/devices', ready: '.machines', editorThen: async p => {
    await p.locator('.filters .seg-btn').nth(1).click();
  } },
  { name: 'network-center', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router' },
  { name: 'network-enforced', mode: 'mesh-enforced', hash: 'mesh/index.html', ready: '.lead-proxy' },
  { name: 'network-joined', mode: 'mesh-join', hash: 'mesh/index.html', ready: '.router' },
  { name: 'network-placed', mode: 'mesh-placed', hash: 'mesh/index.html', ready: '.lead.unplugged' },
  { name: 'network-unplug', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.locator('[data-lead="notes-tub"] rect').click({ timeout: 4000 });
    await p.waitForSelector('dialog[open]');
  } },
  { name: 'network-vlan-cable', mode: 'mesh-own', hash: 'mesh/index.html#/mesh/rules', ready: '.link-row', editorThen: async p => {
    await p.locator('.link-row', { hasText: 'default' }).first().click();
    await p.waitForSelector('.end-chip.big.vlan-accent');
  } },
  { name: 'network-vlan-color', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.locator('.router[data-target="tubs"]').press('Enter');
    await p.locator('.color-trigger').click();
    await p.getByRole('button', { name: 'Purple', exact: true }).click();
  } },
  { name: 'network-vlan-create', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.getByRole('button', { name: 'New VLAN', exact: true }).click();
  } },
  { name: 'network-vlan-panel', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.locator('.router[data-target="tubs"]').press('Enter');
    await p.waitForSelector('.pane-head.vlan-accent');
  } },
  { name: 'network-cable', mode: 'mesh-own', hash: 'mesh/index.html#/mesh/rules', ready: '.link-row', editorThen: async p => {
    await p.locator('.link-row', { hasText: 'notes-tub' }).first().click();
    await p.waitForSelector('.cable-lanes');
  } },
  { name: 'network-cable-matching', mode: 'mesh-matching', hash: 'mesh/index.html#/mesh/rules', ready: '.link-row', editorThen: async p => {
    await p.locator('.link-row', { hasText: 'notes-tub' }).first().click();
    await p.waitForSelector('.cable-lane + .cable-lane');
  } },
  { name: 'network-cable-hub', mode: 'mesh-routed', hash: 'mesh/index.html#/mesh/rules', ready: '.link-row', editorThen: async p => {
    await p.locator('.link-row', { hasText: 'notes-tub' }).first().click();
    await p.waitForSelector('.cable-lanes');
  } },
  { name: 'network-cable-editor', mode: 'mesh-own', hash: 'mesh/index.html#/mesh/rules', ready: '.link-row', editorThen: async p => {
    await p.locator('.link-row', { hasText: 'notes-tub' }).first().click();
    await p.locator('.cable-add').last().click();
  } },
  { name: 'network-cable-edit-existing', mode: 'mesh-matching', hash: 'mesh/index.html#/mesh/rules', ready: '.link-row', editorThen: async p => {
    await p.locator('.link-row', { hasText: 'notes-tub' }).first().click();
    await p.locator('.cable-port').first().click();
  } },
  { name: 'network-details', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.tile[data-node]', editorThen: async p => {
    await p.locator('.tile[data-node="notes-tub"]').click({ timeout: 4000 });
    await p.waitForSelector('.panel-open .pane-head');
  } },
  ...['devices', 'rules', 'traffic'].map(page => ({
    name: 'network-' + page, mode: 'mesh-own', hash: 'mesh/index.html#/mesh/' + page, ready: '#page[data-showing="' + page + '"] .filters',
  })),
  { name: 'network-tunnel-account', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.getByRole('button', { name: 'Tunnel', exact: true }).click();
    await p.getByRole('link', { name: 'Account', exact: true }).waitFor();
  } },
  { name: 'network-device', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.getByRole('button', { name: 'Add device', exact: true }).click();
  } },
  { name: 'network-vlan-join', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.getByRole('button', { name: 'Add device', exact: true }).click();
    await p.locator('dialog .endpoint-trigger').click();
    await p.waitForSelector('.endpoint-menu:popover-open');
  } },
  { name: 'network-vlan-move', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.tile[data-node]', editorThen: async p => {
    await p.locator('.tile[data-node="notes-tub"]').click({ timeout: 4000 });
    await p.locator('.fact .endpoint-trigger').click();
    await p.waitForSelector('.endpoint-menu:popover-open');
  } },
  { name: 'network-vlan-move-ask', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.tile[data-node]', screenOnly: true, editorThen: async p => {
    await p.locator('.tile[data-node="notes-tub"]').click({ timeout: 4000 });
    await p.locator('.fact .endpoint-trigger').click();
    await p.locator('.endpoint-menu:popover-open button:not([aria-selected=true], [aria-current], :disabled)').last().click();
    await p.waitForSelector('dialog[open] .ask-key');
  } },
  { name: 'network-direct-enforced', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.locator('.tile[data-node="notes-tub"]').press("Space");
    await p.locator('.destination', { hasText: 'laptop' }).click();
    await p.getByRole('checkbox', { name: 'Enforced' }).click();
    await p.waitForSelector('.link-enforcement input:checked');
  } },
  { name: 'network-direct-inherited', mode: 'mesh-enforced', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.locator('.tile[data-node="notes-tub"]').press("Space");
    await p.locator('.destination', { hasText: 'laptop' }).click();
    await p.waitForSelector('.link-enforcement input:disabled');
  } },
  { name: 'network-link', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.getByRole('button', { name: 'Allow traffic', exact: true }).click();
    await p.locator('.endpoint-trigger').first().click();
    await p.locator('.endpoint-list button', { hasText: 'notes-tub' }).first().click();
    await p.locator('.endpoint-trigger').last().click();
    await p.locator('.endpoint-list button', { hasText: 'homepage-tub' }).last().click();
  } },
  { name: 'network-ports', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.getByRole('button', { name: 'Allow traffic', exact: true }).click();
    await p.getByRole('radio', { name: 'Specific ports', exact: true }).click();
    await p.getByRole('button', { name: 'Web', exact: true }).click();
    await p.locator('.rule-notes summary').click();
  } },
  { name: 'network-picker', mode: 'mesh-own', hash: 'mesh/index.html', ready: '.router', editorThen: async p => {
    await p.getByRole('button', { name: 'Allow traffic', exact: true }).click();
    await p.locator('.endpoint-trigger').first().click();
    await p.locator('.endpoint-list button', { hasText: 'notes-tub' }).first().click();
    await p.locator('.endpoint-trigger').last().click();
    await p.locator('.endpoint-list button', { hasText: 'homepage-tub' }).last().click();
    await p.locator('.endpoint-trigger').last().click();
  } },
  { name: 'overview-mesh-map', mode: 'mesh-own', hash: '#/', ready: '.mesh-preview', then: async p => {
    await p.locator('.mesh-preview').scrollIntoViewIfNeeded();
    await p.frameLocator('.mesh-preview iframe').locator('.router').first().waitFor();
  } },
  { name: 'overview-infra', mode: 'infra', hash: '#/advanced', ready: '.mesh-preview', then: async p => {
    await p.locator('.resource').first().click();
  } },
  { name: 'overview-advanced', hash: '#/advanced', ready: '.usage-num' },
  { name: 'overview-machine', hash: '#/widgets', ready: '.top-list a' },
  { name: 'overview-loading', mode: 'slow', hash: '#/advanced', ready: '.overview .skel' },
  { name: 'overview-no-services', mode: 'no-services', hash: '#/advanced', ready: '.ov-empty' },
  { name: 'overview-public', mode: 'public', hash: '#/advanced', ready: '.ov-services .ov-empty' },
  // Outside the beta, Settings is where the access code goes, with SbIS and hosted MESH.
  { name: 'settings-services-unlinked', mode:'services-unlinked', hash:'#/settings/services', ready:'.needs-account .svc-account button', screenOnly:true, then: async p => {
    await p.waitForSelector('.needs-account > summary input:checked:enabled');
    await p.waitForSelector('.usage-choice input:checked:enabled');
  } },
  { name: 'settings-services-public', mode: 'public', hash: '#/settings/services', ready: '.beta-open', then: async (p) => {
    await p.waitForSelector('[data-section=services] .fold-body > .svc-footer:last-child .identity-card');
    await p.waitForSelector('.svc-inc [data-hosted=mesh]');
    if (await p.locator('.svc-inc').count() !== 2) throw new Error('Settings lists beta services outside the beta');
    if (await p.locator('h3.group-head:has-text("MQTT and TURN")').count()) throw new Error('MQTT and TURN show outside the beta');
  } },
  // Beta services and the account comparison.
  { name: 'settings-services-beta', hash: '#/settings/services', ready: '[data-section=services] > summary .tag-beta', then: async (p) => {
    await p.waitForSelector('[data-section=services] .fold-body > .svc-footer:last-child .identity-card');
    if (await p.locator('.beta-code').count()) throw new Error('an account in the beta is asked for the code');
  } },
  // Outside the beta, Shebang's hub is not offered as a head, and this instance comes first.
  { name:'settings-hosted-cap',mode:'mesh-hosted',hash:'#/fleet/mesh',ready:'.mesh-capacity strong:text-is("10 Mbps")',screenOnly:true },
  { name: 'settings-mesh-public', mode: 'public', hash: '#/fleet/mesh', ready: '.mesh-setup-open', screenOnly: true, then: async (p) => {
    await p.click('.mesh-setup-open');
    const kinds = await p.locator('.mesh-heads input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    if (!kinds.includes('shebang')) throw new Error('Public accounts need Shebang MESH');
  } },
  // No offer alongside an existing domain in Settings.
  { name: 'settings-web-public', mode: 'public', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)', then: async (p) => {
    await p.waitForTimeout(300);
    await p.getByRole('button', { name: 'Add domain' }).click();
    if (await p.locator('.address-way', { hasText: 'tubs.dev' }).count()) throw new Error('Free address offered outside the beta');
    if (await p.locator('.mobile-switch').count()) throw new Error('Mobile connect shows outside the beta');
  } },
  // Tubs: a Media group (a folder of three), tubs core (tubd's containers and homepage), old-blog under Hidden.
  { name: 'cdn-library', hash: '#/cdn', ready: '.cdn-item' },
  { name: 'cdn-off', mode: 'cdn-off', hash: '#/cdn', ready: '.cdn-off' },
  { name: 'cdn-failed', mode: 'cdn-failed', hash: '#/cdn', ready: '.cdn-off' },
  { name: 'cdn-empty', mode: 'empty', hash: '#/cdn', ready: '.cdn-empty' },
  { name: 'cdn-upload', hash: '#/cdn', ready: '.cdn-item', screenOnly: true, then: async p => { await p.click('.cdn-upload'); } },
  { name:'cdn-expiry', hash:'#/cdn', ready:'.cdn-item', screenOnly:true, then:async p => { await p.click('.cdn-upload'); await p.click('.expiry-presets button:last-child'); await p.locator('.expiry-time').scrollIntoViewIfNeeded(); } },
  { name:'overview-available', hash:'#/', ready:'#update-label:text("Update Now")' },
  { name:'overview-offline-release', mode:'updates-offline', hash:'#/', ready:'#update-label:text("View release")', then:async p => { await p.click('[data-open="Updates"]'); } },
  { name:'overview-current', mode:'healthy', hash:'#/', ready:'#update-label:text("Up to date")' },
  { name:'overview-release', hash:'#/', ready:'#update-label:text("Update Now")', then:async p => { await p.click('[data-open="Server"]'); await p.click('.instance-more:first-of-type summary'); } },
  { name: 'cdn-function', hash: '#/cdn', ready: '.cdn-item', screenOnly: true, then: async p => { await p.click('.cdn-create'); } },
  { name: 'cdn-delete', hash: '#/cdn/guide/images', ready: '.cdn-item', screenOnly: true, then: async p => { await p.click('[aria-label="More for guide/images/cover.webp"]'); await p.click('.menu.open .danger'); await p.waitForTimeout(1500); } },
  { name: 'cdn-folder', hash: '#/cdn/guide', ready: '.cdn-crumbs strong' },
  { name: 'cdn-folder-nested', hash: '#/cdn/press/2026', ready: '.cdn-crumbs strong' },
  { name: 'cdn-folder-empty', hash: '#/cdn/press/drafts', ready: '.cdn-empty' },
  { name: 'cdn-folder-menu', hash: '#/cdn', ready: '.cdn-item', screenOnly: true, then: async p => { await p.click('[aria-label="More for folder guide"]'); } },
  { name: 'cdn-folder-new', hash: '#/cdn/guide', ready: '.cdn-crumbs strong', screenOnly: true, then: async p => { await p.click('.cdn-new-folder'); } },
  { name: 'cdn-folder-color', hash: '#/cdn', ready: '.cdn-item', screenOnly: true, then: async p => { await p.click('[aria-label="More for folder press"]'); } },
  { name: 'cdn-folder-delete', hash: '#/cdn', ready: '.cdn-item', screenOnly: true, then: async p => { await p.click('[aria-label="More for folder guide"]'); await p.click('.menu.open .danger'); await p.waitForTimeout(1500); } },
  { name: 'cdn-move', hash: '#/cdn/guide', ready: '.cdn-crumbs strong', screenOnly: true, then: async p => { await p.click('[aria-label="More for guide/layout.css"]'); await p.click('.menu.open :text-is("Move")'); await p.click('.cdn-tree [data-path="press/2026"]'); } },
  { name: 'cdn-select', hash: '#/cdn/guide', ready: '.cdn-crumbs strong', then: async p => { await p.click('[aria-label="More for guide/layout.css"]'); await p.click('.menu.open :text-is("Select")'); await p.click('[aria-label="Select api/greeting"]'); } },
  { name: 'cdn-search', hash: '#/cdn', ready: '.cdn-item', then: async p => { await p.fill('.cdn-tools input', 'press'); } },
  { name: 'cdn-nothing', hash: '#/cdn', ready: '.cdn-item', then: async p => { await p.fill('.cdn-tools input', 'zzzz'); await p.waitForSelector('.picture[data-picture=submarine]'); } },
  { name: 'overview-updates', hash: '#/', ready: '#update-label:text("Update Now")', then: async p => { await p.click('[data-open="Updates"]'); } },
  { name: 'settings-starred', mode: 'starred', hash: '#/settings/source', ready: '.starred' },
  { name: 'settings-instance-key', hash: '#/settings/key', ready: 'details[open][data-section=key] .btn' },
  { name: 'tubs', hash: '#/tubs', ready: '.folder-tile' },
  { name: 'tubs-loading', mode: 'slow', hash: '#/tubs', ready: '.tile-skel' },
  { name: 'tubs-empty', mode: 'empty', hash: '#/tubs', ready: '.first-tub' },
  { name: 'tubs-core-only', mode: 'core-only', hash: '#/tubs', ready: '.first-tub', then: async p => {
    await p.locator('.core-group .group-open').waitFor();
    if (await p.locator('.fleet-head .view-switch').isVisible()) throw Error('Showing table controls for an empty machine');
    if (await p.locator('.fleet-head .btn:visible').count() !== 1) throw Error('Repeated deploy actions');
  } },
  { name: 'tubs-hidden', hash: '#/tubs', ready: '.hidden-tubs', then: async (p) => {
    await p.locator('.hidden-tubs > summary').click();
    await p.waitForSelector('.hidden-tubs[open] .tile');
  } },
  { name: 'tubs-menu', hash: '#/tubs', ready: '.tile[data-tub="flashdeck"]', screenOnly: true, then: async p => {
    await p.locator('.tile[data-tub="flashdeck"] .menu .btn').click();
    await p.waitForSelector('.menu.open .menu-item:visible');
  } },
  // Three folders: one yellow, one that needs attention, one with everything stopped.
  { name: 'tubs-folders', mode: 'folders', hash: '#/tubs', ready: '.folder-tile' },
  { name: 'tubs-folder', hash: '#/tubs', ready: '.folder-tile', screenOnly: true, then: async (p) => {
    await p.locator('.folder-tile .folder-card-name').click();
    await p.waitForSelector('dialog.folder-dialog .tile:not(.tile-skel)');
  } },
  { name: 'tubs-folder-name', hash: '#/tubs', ready: '.folder-tile', screenOnly: true, then: async (p) => {
    await p.locator('.folder-tile .folder-card-name').click();
    await p.locator('.folder-name').click();
    await p.waitForSelector('dialog.folder-dialog .tile:not(.tile-skel)');
  } },
  { name: 'tubs-folder-menu', hash: '#/tubs', ready: '.folder-tile', screenOnly: true, then: async (p) => {
    await p.locator('.folder-tile .menu .btn').click();
    await p.waitForSelector('.menu.open .menu-item:visible');
  } },
  { name: 'tubs-folder-open', mode: 'folder-open', hash: '#/tubs', ready: '.folder-section .tile' },
  // A tub held over a folder: it lights up, and letting go puts the tub in.
  { name: 'tubs-folder-drop', hash: '#/tubs', ready: '.folder-tile', screenOnly: true, then: async (p) => {
    const [tub, folder] = [p.locator('.fleet .tile[data-tub]').first(), p.locator('.folder-tile')];
    await tub.locator('.tile-name').hover();
    await p.waitForTimeout(500); // the tiles have arrived
    const [a, b] = [(await tub.boundingBox())!, (await folder.boundingBox())!];
    await p.mouse.move(a.x + 90, a.y + 40);
    await p.mouse.down();
    await p.waitForSelector('.floating-tub');
    await p.mouse.move(a.x + 90 + b.x - a.x + 24, a.y + 40 + b.y - a.y + 14, { steps: 6 });
    await p.waitForSelector('.folder-tile.joining');
  } },
  { name: 'tubs-move', hash: '#/tubs', ready: '.tile[data-tub="flashdeck"]', screenOnly: true, then: async (p) => {
    await p.locator('.tile[data-tub="flashdeck"] .menu .btn').click();
    await p.locator('.menu.open .menu-item', { hasText: 'Move to folder' }).click();
    await p.waitForSelector('dialog[open] .folder-choice');
  } },
  { name: 'tubs-move-many', mode: 'folders', hash: '#/tub/jellyfin/general', ready: '.gen-folder .folder-card', screenOnly: true, then: async (p) => {
    await p.locator('.gen-folder .menu .btn').click();
    await p.locator('.menu.open .menu-item', { hasText: 'Move to another folder' }).click();
    await p.waitForSelector('.folder-picker .folder-here');
  } },
  { name: 'tubs-core', mode: 'mesh-own', hash: '#/tubs', ready: '.core-group .group-open', screenOnly: true, then: async (p) => {
    await p.locator('.core-group .group-open').click();
    await p.waitForSelector('dialog.folder-dialog .core-tile');
  } },
  { name: 'tubs-tags', hash: '#/tubs', ready: '.tile[data-tub="flashdeck"]', screenOnly: true, then: async (p) => {
    await p.locator('.tile[data-tub="flashdeck"] .menu .btn').click();
    await p.locator('.menu.open .menu-item', { hasText: 'Tags' }).click();
    await p.waitForSelector('dialog[open] .tag-input');
  } },
  // Start pressed: the tile says Starting… until the tub runs, never Stopped first.
  { name: 'tubs-starting', hash: '#/tubs', ready: '.tile[data-tub="beadreader"]', then: async (p) => {
    await p.route('**/v1/tubs/*/start', async (route) => {
      await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.tile[data-tub="beadreader"] .tile-actions > .btn').last().click();
    await p.waitForSelector('.tile[data-tub="beadreader"] .pending');
  } },
  { name: 'deploy-compose', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.locator('.page-head .btn', { hasText: 'Deploy' }).click();
    await p.locator('dialog[open] .paste-fold > summary').click();
    await p.locator('dialog[open] .paste').fill('services:\n  web:\n    image: ghcr.io/gethomepage/homepage\n    ports: ["3000:3000"]\n    volumes: [config:/app/config]\nvolumes:\n  config:\n');
    await p.locator('dialog[open] input[pattern]').fill('homepage');
  } },
  // Paused: frozen with its memory; Resume carries on. Pause pressed: Pausing… until it is.
  { name: 'tub-paused', hash: '#/tub/minecraft', ready: '.hero .state[data-tone="paused"]' },
  { name: 'tub-pausing', hash: '#/tub/notes', ready: '.hero-actions .btn', then: async (p) => {
    await p.route('**/v1/tubs/*/power/pause', async (route) => {
      await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.hero-actions [aria-haspopup="menu"]').click();
    await p.locator('.hero-actions .menu-item', { hasText: 'Pause' }).click();
    await p.waitForSelector('.hero .pending');
  } },
  // Limits: capped (near its memory cap, slowed at the soft ceiling), fair, and a host that can't.
  // Analytics: a tub's visitors, live and over a range, and who collects them.
  { name: 'tub-analytics', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-chart');
  } },
  { name: 'tub-analytics-24h', hash: '#/tub/chiambucket-archive', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-chart');
    await p.locator('.an-range .seg-opt', { hasText: '24 hours' }).click();
    await p.waitForFunction(() => document.querySelector('.an-chart')?.querySelectorAll('.an-col').length === 24);
  } },
  { name: 'tub-analytics-empty', mode: 'analytics-empty', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty[data-picture=periscope]');
  } },
  // notes answers only through someone else's proxy: no address of tubd's to count on.
  { name: 'tub-analytics-no-address', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty[data-picture=periscope]');
  } },
  { name: 'tub-analytics-tub-off', hash: '#/tub/old-blog', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty[data-picture=periscope]');
  } },
  { name: 'tub-analytics-feature-off', mode: 'visits-off', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-body .btn');
  } },
  { name: 'tub-analytics-instance-off', mode: 'analytics-off', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty[data-picture=periscope]');
  } },
  // jellyfin's pages don't carry the tag: its visitors come from the requests tubd's Caddy saw.
  { name: 'tub-analytics-traffic', hash: '#/tub/jellyfin', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-traffic .an-chart');
  } },
  // Where they are, as a globe and as a map, with the country under the pointer named.
  { name: 'tub-countries', hash: '#/tub/jellyfin/usage', ready: '.an-world', screenOnly: true, then: async (p) => {
    await p.locator('.an-world').scrollIntoViewIfNeeded();
    await p.waitForTimeout(1500);
    const lit = p.locator('.an-bars li[data-lit]');
    const box = (await p.locator('.world').boundingBox())!;
    for (let r = 0; r < 12 && !(await lit.count()); r++) for (const [x, y] of [[r, 0], [0, r], [-r, 0], [0, -r]]) { await p.mouse.move(box.x + box.width / 2 + x! * 4, box.y + box.height / 2 + y! * 4); if (await lit.count()) break; }
    await p.waitForSelector('.an-spot:not([hidden])');
  } },
  { name: 'tub-countries-map', hash: '#/tub/jellyfin/usage', ready: '.an-world', screenOnly: true, then: async (p) => {
    await p.locator('.an-world .seg-opt', { hasText: 'Map' }).click();
    await p.locator('.an-bars li[data-code=US]').hover();
    await p.waitForTimeout(900);
  } },
  // A tub's own Settings: whether its visits are counted.
  { name: 'tub-visits', hash: '#/tub/flashdeck/visits', ready: '[data-section=visits] .switch' },
  { name: 'tub-visits-off', mode: 'analytics-off', hash: '#/tub/flashdeck/visits', ready: '[data-section=visits] .switch:not(:checked):enabled', then: async (p) => {
    await p.locator('[data-section=visits] .switch').click();
    await p.waitForSelector('[data-section=visits] .switch:checked');
  } },
  // Settings › Mesh: where the mesh lives. On shebang's hub; this instance as its own head, with its codes,
  // networks and rules; choosing to run one (the form); a join code made, shown once; and another instance's head.
  { name: 'settings-mesh-prompt', mode: 'public', hash: '#/settings/relay', ready: '[data-section=relay] .set-more', then: async p => {
    await p.click('[data-section=relay] .set-more > summary');
    await p.getByText('See the prompt', { exact: true }).click();
    await p.locator('details[open] .agent-prompt').filter({ hasText: 'guide/relay.md' }).waitFor();
  } },
  { name: 'settings-mesh', hash: '#/fleet/mesh', ready: '.mesh-current' },
  { name: 'settings-mesh-off', mode: 'mesh-off', hash: '#/fleet/mesh', ready: '.mesh-setup-open' },
  { name: 'settings-mesh-setup', mode: 'mesh-off', hash: '#/fleet/mesh', ready: '.mesh-setup-open', screenOnly: true, then: async p => {
    await p.click('.mesh-setup-open');
  } },
  { name: 'settings-mesh-remote', mode: 'mesh-off', hash: '#/fleet/mesh', ready: '.mesh-setup-open', screenOnly: true, then: async p => {
    await p.click('.mesh-setup-open');
    await p.locator('.mesh-heads .kind').last().click();
    await p.waitForSelector('.mesh-head-form .field:visible');
  } },
  { name: 'settings-mesh-fleet', mode: 'mesh-fleet', hash: '#/fleet/mesh', ready: '.mesh-current' },
  { name: 'settings-mesh-automatic', mode: 'mesh-fleet', hash: '#/fleet/mesh', ready: '.mesh-current', screenOnly: true, then: async p => {
    await p.click('.mesh-current .svc-name');
    await p.click('.mesh-configure');
    await p.locator('.mesh-setup .mesh-heads').waitFor();
  } },
  { name: 'settings-mesh-own', mode: 'mesh-own', hash: '#/fleet/mesh', ready: '.mesh-current .svc-reading' },
  { name: 'settings-mesh-details', mode: 'mesh-own', hash: '#/fleet/mesh', ready: '.mesh-current', screenOnly: true, then: async p => {
    await p.click('.mesh-current .svc-name');
    await p.waitForSelector('.relay-dialog .grant-row');
  } },
  { name: 'settings-mesh-own-choose', mode: 'mesh-own', hash: '#/fleet/mesh', ready: '.mesh-current', screenOnly: true, then: async p => {
    await p.click('.mesh-current .svc-name');
    await p.click('.mesh-configure');
    await p.waitForSelector('.mesh-head-form .field:visible');
  } },
  { name: 'settings-mesh-disable', mode: 'mesh-own', hash: '#/fleet/mesh', ready: '.mesh-current', screenOnly: true, then: async p => {
    await p.click('.mesh-settings .switch');
    await p.waitForSelector('dialog.confirm-dialog');
  } },
  { name: 'settings-mesh-join', mode: 'mesh-join', hash: '#/fleet/mesh', ready: '.mesh-current' },
  { name: 'tub-resources', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'resources');
    await p.waitForSelector('.mx-grid .sys-line');
  } },
  { name: 'tub-resources-week', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'resources');
    await p.waitForSelector('.mx-grid .sys-line');
    await p.locator('.mx-ranges .seg-opt', { hasText: '7 days' }).click();
    await p.waitForTimeout(1800); // the zoom, and the band it leaves
  } },
  { name: 'metrics', hash: '#/metrics', ready: '.mx-grid .sys-line' },
  { name: 'tub-limits', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'limits');
    await p.waitForSelector('.lim-disk .lim-now b');
  } },
  { name: 'tub-limits-fair', hash: '#/tub/jellyfin', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'limits');
    await p.waitForSelector('.lim-disk .lim-now b');
  } },
  { name: 'tub-limits-unsupported', mode: 'no-limits', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'limits');
    await p.waitForSelector('.limits-fold .notice');
  } },
  // Disks: notes on a sparse disk of its own; beadreader in a plain folder, offered one; the move in progress; btrfs.
  { name: 'tub-disk', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.waitForSelector('.lim-disk .disk-grow');
  } },
  { name: 'tub-disk-folder', hash: '#/tub/beadreader', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.waitForSelector('.lim-kinds input:checked');
  } },
  { name: 'tub-disk-moving', hash: '#/tub/beadreader', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.route('**/v1/tubs/*/disk', async (route) => {
      if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.lim-kinds .seg-opt', { hasText: 'Own disk' }).click();
    await p.locator('dialog[open] .btn-primary').click();
    await p.waitForSelector('.lim-disk .pending');
  } },
  { name: 'tub-disk-btrfs', mode: 'btrfs', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.waitForSelector('.lim-kinds input:checked');
  } },
  { name: 'settings-features', hash: '#/settings/features', ready: '.features .switch' },
  { name: 'settings-features-off', mode: 'cdn-off', hash: '#/settings/features', ready: '.features .switch' },
  { name: 'settings-features-ask', hash: '#/settings/features', ready: '.features .switch', screenOnly: true, then: async p => { await p.click('.features .switch[aria-label^=CDN]'); await p.waitForSelector('.confirm-dialog'); } },
  { name: 'settings-features-alerts', hash: '#/settings/features', ready: '.features .switch', screenOnly: true, then: async p => { await p.click('.features .switch[aria-label=Alerts]'); await p.waitForSelector('.confirm-dialog'); } },
  { name: 'settings-features-logins', hash: '#/settings/features', ready: '.features .switch', screenOnly: true, then: async p => { await p.click('.features .switch[aria-label^=Private]'); await p.waitForSelector('.confirm-dialog'); } },
  { name: 'settings-features-changing', mode: 'cdn-off-slow', hash: '#/settings/features', ready: '.features .switch', screenOnly: true, then: async p => { await p.click('.features .switch[aria-label^=CDN]'); await p.waitForSelector('.features .pending'); } },
  { name: 'settings-features-offsite', mode: 'offsite-failed', hash: '#/settings/features', ready: '.features .switch' },
  { name: 'settings-offsite-off', mode: 'offsite-off', hash: '#/settings/offsite', ready: '.fold[data-title="Off-site copies"] .set-none' },
  { name: 'settings-offsite-failed', mode: 'offsite-failed', hash: '#/settings/offsite', ready: '.fold[data-title="Off-site copies"] .set-none' },
  { name: 'settings-features-failed', mode: 'cdn-failed', hash: '#/settings/features', ready: '.features .switch' },
  { name: 'settings-disks', hash: '#/settings/disks', ready: '.disks-body .switch' },
  { name: 'settings-keys', hash: '#/settings/keys', ready: '.key-row' },
  // Add the waiting key's name filled in, the value next.
  { name: 'settings-keys-give', hash: '#/settings/keys', ready: '.key-row.wanted', then: async (p) => {
    await p.locator('.key-row.wanted .btn').click();
    await p.waitForFunction(() => (document.querySelector('dialog .keys-form input') as HTMLInputElement | null)?.value === 'STRIPE_SECRET_KEY');
  } },
  { name: 'settings-disks-unavailable', mode: 'no-disks', hash: '#/settings/disks', ready: '.disks-body .switch' },
  // All a tub printed since it started, and a terminal on a service.
  { name: 'tub-logs', hash: '#/tub/notes/logs', ready: '.logs' },
  { name: 'tub-logs-boot', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'logs');
    await p.locator('.logs-head .seg-opt', { hasText: 'Since start' }).click();
    await p.waitForSelector('.boot-log .boot-line');
  } },
  { name: 'tub-terminal', hash: '#/tub/notes', ready: '.glance-svcs li', screenOnly: true, then: async (p) => {
    await p.locator('.glance-svcs li', { hasText: 'web' }).first().getByRole('button', { name: 'Terminal' }).click();
    await p.waitForSelector('.term-status .state[data-tone="ok"]', { timeout: 15_000 });
    await p.keyboard.type('ls -la');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(400);
  } },
  // Pressed, not yet connected: it says what it is doing, not a blank box.
  { name: 'tub-terminal-connecting', hash: '#/tub/notes', ready: '.glance-svcs li', screenOnly: true, then: async (p) => {
    await p.route('**/vendor/xterm/xterm.mjs', async (route) => {
      await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.glance-svcs li', { hasText: 'web' }).first().getByRole('button', { name: 'Terminal' }).click();
    await p.waitForSelector('.term-veil .pending');
  } },
  { name: 'tub-terminal-refused', mode: 'term-fail', hash: '#/tub/notes', ready: '.glance-svcs li', screenOnly: true, then: async (p) => {
    await p.locator('.glance-svcs li', { hasText: 'web' }).first().getByRole('button', { name: 'Terminal' }).click();
    await p.waitForSelector('.term-fail');
  } },
  // One of tubd's own containers, from tubs core.
  { name: 'core', hash: '#/core/tubd-edge-cb17af', ready: '.logs' },
  { name: 'tub', hash: '#/tub/flashdeck', ready: '.glance-svcs li' },
  { name: 'tub-uncapped', hash: '#/tub/jellyfin', ready: '.uses .dots' },
  // Stopped, so nothing is in use; and one with more services and addresses than fit a card.
  { name: 'tub-stopped', hash: '#/tub/beadreader', ready: '.resting .open-main' },
  { name: 'tub-many-services', hash: '#/tub/chiambucket-archive', ready: '.many .glance-svcs li' },
  // A service's logs, from its row.
  { name: 'tub-service-logs', hash: '#/tub/notes', ready: '.glance-svcs li', screenOnly: true, then: async (p) => {
    await p.locator('.glance-svcs li', { hasText: 'db' }).getByRole('button', { name: 'Logs' }).click();
    await p.waitForFunction(() => location.hash === '#/tub/notes/logs' && (document.querySelector('.logs-head select[aria-label=Service]') as HTMLSelectElement | null)?.value === 'db');
  } },
  // Its Settings: the menu on a phone, and each page.
  { name: 'tub-settings', hash: '#/tub/notes/settings', ready: '.set-link[data-page=general]' },
  { name: 'tub-settings-general', hash: '#/tub/notes/general', ready: '.no-folder' },
  { name: 'tub-settings-general-folder', hash: '#/tub/jellyfin/general', ready: '.gen-folder .folder-card' },
  { name: 'tub-settings-automation', hash: '#/tub/notes/previews', ready: '[data-section=previews] .switch' },
  { name: 'tub-settings-unconnected', hash: '#/tub/flashdeck/previews', ready: '[data-section=previews] .repo-card .btn-primary', screenOnly: true },
  { name: 'tub-visits', hash: '#/tub/notes/visits', ready: '[data-section=visits] .switch', screenOnly: true },
  // A tub's own widgets: on its Overview, and a page it made.
  { name: 'tub-widgets', hash: '#/tub/notes', ready: '.glance-own .wg-list' },
  { name: 'tub-page', hash: '#/tub/notes/x-writing', ready: '.wg-chart' },
  // A long press on a widget starts editing and lifts it; dragging it makes the others move aside.
  { name: 'tub-page-hold', hash: '#/tub/notes/x-writing', ready: '.wg-chart', then: async (p) => {
    await p.waitForTimeout(900); // the page's own transition ends first
    const cell = p.locator('.sec:not([hidden]) .wcell').first();
    // The fixed phone navigation can cover a card that is technically in view.
    await cell.evaluate((card) => card.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const box = await cell.boundingBox();
    if (!box) throw new Error('no widget cell');
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    await p.waitForSelector('.wcell.lifted', { timeout: 3000 });
    await p.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 - 150, { steps: 8 });
    await p.waitForTimeout(450);
  } },
  { name: 'tub-page-customize', hash: '#/tub/notes/x-writing', ready: '.wg-chart', then: async (p) => {
    await p.locator('.sec:not([hidden]) .glance-own-head').getByRole('button', { name: 'Customize' }).click();
    await p.waitForSelector('.wgrid.editing .wcell-del');
  } },
  { name: 'tub-icon-search', hash: '#/tub/notes/general', ready: '.gen-icon', screenOnly: true, then: async p => {
    await p.click('.gen-icon');
    await p.locator('.icon-dialog input[type=search]').fill('arrow');
    await p.waitForSelector('.pick-grid .icon-pick');
  } },
  { name: 'tub-services', hash: '#/tub/chiambucket-archive/services', ready: '.net-svc' },
  { name: 'tub-address-add', hash: '#/tub/flashdeck/services', ready: '.net-web .net-empty', screenOnly: true, then: async p => {
    await p.click('.net-web .net-empty');
    await p.waitForSelector('dialog.add-address .add-host');
  } },
  { name: 'tub-address-proxy', hash: '#/tub/flashdeck/services', ready: '.net-web .net-empty', screenOnly: true, then: async p => {
    await p.click('.net-web .net-empty');
    await p.locator('dialog.add-address .linkish').click();
    await p.getByText('Proxy (optional)').waitFor();
  } },
  {
    name: 'tub-files',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'files');
      await p.locator('.tree-row', { hasText: 'compose.yaml' }).click();
      await p.waitForSelector('.file-edit');
    },
  },
  { name: 'tub-version-history', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-other > summary').click();
    await p.waitForSelector('.dg-version');
  } },
  { name: 'tub-source-failed', hash: '#/tub/beadreader', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'deploys');
    await p.waitForSelector('.source-error');
  } },
  {
    name: 'tub-connect-repo',
    hash: '#/tub/flashdeck',
    ready: '.sec-stage',
    screenOnly: true,
    then: async (p) => {
      await openSection(p, 'deploys');
      await p.locator('.source-card .btn', { hasText: 'Connect a repository' }).click();
      await p.waitForSelector('dialog[open] select');
    },
  },
  // How a repository without a compose.yaml is built.
  { name: 'tub-build-settings', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'previews');
    await p.getByRole('button', { name: 'More for the repository' }).click();
    await p.getByRole('menuitem', { name: 'Build settings' }).click();
    await p.waitForSelector('dialog[open] .build-form');
  } },
  // Previews on, and how each new one is filled with data.
  { name: 'tub-previews-fill', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'previews');
    await p.getByRole('button', { name: 'More for the repository' }).click();
    await p.getByRole('menuitem', { name: 'Test data for previews' }).click();
    await p.waitForSelector('dialog[open] .seed-fields');
  } },
  { name: 'settings-offsite', hash: '#/settings/offsite', ready: '.offsite-open' },
  // Templates: the catalogue, narrowed by a search, and one opened to deploy.
  { name: 'templates', hash: '#/templates', ready: '.tpl-card' },
  { name: 'templates-search', hash: '#/templates', ready: '.tpl-card', screenOnly: true, then: async (p) => {
    await p.fill('.tpl-tools input', 'rss');
  } },
  { name: 'templates-nothing', hash: '#/templates', ready: '.tpl-card', screenOnly: true, then: async (p) => {
    await p.fill('.tpl-tools input', 'zzzz');
    await p.waitForSelector('.picture[data-picture=submarine]');
  } },
  { name: 'template-dialog-needs', hash: '#/templates', ready: '.tpl-card', screenOnly: true, then: async (p) => {
    await p.fill('.tpl-tools input', 'celld');
    await p.locator('.tpl-card').first().click();
    await p.waitForSelector('dialog .tpl-files', { state: 'attached' });
  } },
  { name: 'template-dialog', hash: '#/templates', ready: '.tpl-card', then: async (p) => {
    await p.fill('.tpl-tools input', 'miniflux');
    await p.locator('.tpl-card').first().click();
    await p.waitForSelector('dialog .tpl-files', { state: 'attached' });
    await p.locator('dialog details.paste-fold summary').click();
    await p.waitForSelector('dialog .tpl-file');
  } },
  // Account and setup dialogs in Settings.
  { name: 'settings-convert', mode: 'shebang-owner', hash: '#/settings/account', ready: '[data-section=account] button:has-text("Unlink")', screenOnly: true, then: async p => {
    await p.locator('[data-section=account] button:has-text("Unlink")').click();
    await p.waitForSelector('dialog input[name=username]');
  } },
  { name: 'settings-password', hash: '#/settings/account', ready: '[data-section=account] .btn:has-text("Change password")', screenOnly: true, then: async p => {
    await p.locator('[data-section=account] .btn:has-text("Change password")').click();
    await p.waitForSelector('dialog input[autocomplete=current-password]');
  } },
  { name: 'settings-beta-code', mode: 'public', hash: '#/settings/services', ready: '.beta-open', screenOnly: true, then: async p => {
    await p.locator('.beta-open').click();
    await p.waitForSelector('dialog .beta-code');
  } },
  { name: 'settings-agents-setup', hash: '#/fleet/agents', ready: '.agent-setup', screenOnly: true, then: async p => {
    await p.locator('.agent-setup').click();
    await p.waitForSelector('dialog .access-panel .kind');
  } },
  { name: 'settings-offsite-setup', mode: 'offsite-empty', hash: '#/settings/offsite', ready: '.offsite-open', screenOnly: true, then: async p => {
    await p.locator('.offsite-open').click();
    await p.waitForSelector('dialog .offsite-form');
  } },
  { name: 'settings-keys-add', hash: '#/settings/keys', ready: '.key-add', screenOnly: true, then: async p => {
    await p.locator('.key-add').click();
    await p.waitForSelector('dialog .keys-form');
  } },
  { name: 'settings-keys-replace', hash: '#/settings/keys', ready: '[aria-label="Replace OPENAI_API_KEY"]', screenOnly: true, then: async p => {
    await p.locator('[aria-label="Replace OPENAI_API_KEY"]').click();
    await p.waitForSelector('dialog .keys-form');
  } },
  { name:'nightly-selected', hash:'#/settings/updates',ready:'.release-options',screenOnly:true,then:async p=>{
    await p.getByLabel('Nightly Beta',{exact:true}).check();
    await p.locator('.update-panel > .btn-primary').evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  }},
  { name:'relay-off', mode:'no-services',hash:'#/settings/relay',ready:'[data-section=relay] .svc-inc',screenOnly:true,then:async p=>{
    await p.locator('[data-section=relay]').evaluate(el=>el.scrollIntoView({block:'center'}));
  }},
  { name: 'settings-updates', hash: '#/settings/updates', ready: '.update-panel' },
  { name: 'settings-restarts-waiting', mode: 'restarts-waiting', hash: '#/settings/updates', ready: '.restarts .btn' },
  { name: 'settings-restarts-ask', mode: 'restarts-waiting', hash: '#/settings/updates', ready: '.restarts .btn', screenOnly: true, then: askRestarts },
  { name: 'settings-restarts-ask-one', mode: 'restarts-one', hash: '#/settings/updates', ready: '.restarts .btn', screenOnly: true, then: askRestarts },
  { name: 'settings-restarts-ask-long', mode: 'restarts-long', hash: '#/settings/updates', ready: '.restarts .btn', screenOnly: true, then: askRestarts },
  { name: 'settings-restarts-ask-elsewhere', mode: 'restarts-elsewhere', hash: '#/settings/updates', ready: '.restarts .btn', screenOnly: true, then: askRestarts },
  { name: 'settings-restarts-ask-unknown', mode: 'restarts-unknown', hash: '#/settings/updates', ready: '.restarts .btn', screenOnly: true, then: askRestarts },
  // What the card says while it is closed: in its page's tip, from another page of Settings.
  { name: 'settings-restarts-closed', mode: 'restarts-waiting', hash: '#/settings', ready: '.set-nav', screenOnly: true, then: async p => {
    await p.waitForSelector('[data-section=updates][data-status="Some tubs need restarting"]', { state: 'attached' });
    await p.locator('.set-link[data-tip*="Some tubs need restarting"]').hover();
  } },
  // tubd or a gateway restarts under the page: one row says what goes on, with no bar beside it.
  { name: 'settings-restarts-cut', mode: 'restarts-running', hash: '#/settings/updates', ready: '.restarts .pending', screenOnly: true, then: async p => {
    await p.route('**/v1/**', route => route.abort());
    await p.waitForTimeout(4000);
  } },
  { name: 'settings-restarts-running', mode: 'restarts-running', hash: '#/settings/updates', ready: '.restarts .pending' },
  { name: 'settings-restarts-done', mode: 'restarts-running', hash: '#/settings/updates', ready: '.restarts .pending', then: async p => {
    // It would go away after five seconds, which can be before the picture is taken.
    await p.evaluate(() => {
      const later = window.setTimeout;
      Object.assign(window, { setTimeout: (fn: () => void, ms?: number) => ms === 5000 ? -1 : later(fn, ms) });
    });
    await p.route(url => url.pathname === '/v1/updates', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), waiting: [], restarts: { running: false } } });
    });
    await p.getByText('Update complete').waitFor();
  } },
  { name: 'settings-restarts-failed', mode: 'restarts-failed', hash: '#/settings/updates', ready: '.restarts .btn' },
  { name: 'settings-updates-hours', hash: '#/settings/updates', ready: '.release-options', screenOnly: true, then: async p => {
    await p.getByRole('button',{name:'Change automatic updates'}).click();
    await p.getByRole('slider',{name:'End time'}).press('PageUp');
  } },
  { name: 'settings-updates-hours-off', hash: '#/settings/updates', ready: '.release-options', screenOnly: true, then: async p => {
    await p.getByRole('button',{name:'Change automatic updates'}).click();
    await p.getByLabel('Update automatically').uncheck();
  } },
  { name: 'settings-updates-offline', mode:'updates-offline', hash: '#/settings/updates', ready: '.update-panel' },
  { name: 'settings-updates-queued', mode:'updates-queued', hash: '#/settings/updates', ready: '.update-panel' },
  { name: 'settings-updates-history', hash: '#/settings/updates', ready: '.update-panel', then: async p => {
    await p.locator('.update-panel .set-more summary').click();
    await p.getByText('Go back to').waitFor();
  } },
  { name: 'settings-rules-full', hash: '#/fleet/rules', ready: '.rules-card .set-more', then: async p => {
    await p.locator('.rules-card .set-more summary').click();
    await p.waitForSelector('.rules-full li');
  } },
  { name: 'settings-updates-confirm', hash: '#/settings/updates', ready: '.update-panel', then: async p => {
    await p.getByRole('button',{name:'Update now'}).click();
    await p.waitForSelector('.confirm-dialog');
  } },
  { name: 'settings-about', hash: '#/settings/about', ready: '.scene-words .title' },
  { name: 'settings-about-nightly', mode: 'nightly', hash: '#/settings/about', ready: '.release-choice[data-channel=nightly] :checked' },
  // A machine with no readings yet: nothing reads as zero.
  { name: 'settings-about-unread', mode: 'no-stats', hash: '#/settings/about', ready: '.scene-words .title' },
  { name: 'settings-about-share', hash: '#/settings/about', ready: '.scene-words .title', then: async p => {
    await p.getByRole('button', { name: 'Share', exact: true }).click();
    await p.waitForSelector('.share-frame canvas');
    await p.waitForSelector('.share-dialog .btn-primary:not([disabled])');
  } },
  { name: 'settings-about-custom', mode: 'instance-image', hash: '#/settings/about', ready: '.instance-edit img[src="/favicon.svg"]' },
  { name: 'settings-about-icon', hash: '#/settings/about', ready: '.instance-edit', screenOnly: true, then: async p => {
    await p.click('.instance-edit');
    await p.click('.icon-dialog [role=option][aria-label=rocket]');
    await p.click('.icon-dialog [aria-label="Colour #3ddc97"]');
  } },
  { name: 'settings-keys-empty', mode: 'keys-empty', hash: '#/settings/keys', ready: '.key-add' },
  { name: 'settings-offsite-empty', mode: 'offsite-empty', hash: '#/settings/offsite', ready: '.offsite-open' },
  { name: 'settings-shebang-manage', mode: 'shebang-owner', hash: '#/settings/account', ready: '.account-photo', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Manage account' }).click();
    await p.frameLocator('.account-panel iframe').getByText('Delete account').waitFor();
  } },
  { name: 'settings-shebang-fallback', mode: 'shebang-owner-fallback', hash: '#/settings/account', ready: '.account-portrait', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Manage account' }).click();
    await p.getByText('Delete Shebang account').waitFor();
  } },
  { name: 'settings-shebang-owner', mode: 'shebang-owner', hash: '#/settings/account', ready: 'details[open] .linked' },
  // The owner's shebang account by what it gives Tubs: a name and an email, a name, or neither. Its ID is never shown.
  ...['email', 'email-other', 'name', 'name-other', 'bare', 'bare-other', 'older'].map((gives): Screen => ({
    name: `account-gives-${gives}`, mode: `owner-${gives}`, hash: '#/settings/account', ready: '[data-section=services] .svc-footer .account-photo', then: async p => {
      await p.waitForSelector('[data-section=account] .account-portrait'); // It counts as linked.
      if (await p.evaluate(() => /[0-9a-f]{8}-[0-9a-f]{4}-/.test(document.body.innerText))) throw new Error('the account ID is on the page');
    } })),
  ...['email', 'name', 'bare'].map((gives): Screen => ({
    name: `account-gives-${gives}-menu`, mode: `owner-${gives}`, hash: '#/', ready: '[data-nav=account] .account-photo', screenOnly: true, then: async p => {
      await p.click('[data-nav=account]');
      await p.waitForSelector('#account-actions:popover-open');
    } })),
  // Disks, with the old images looked for.
  { name: 'settings-disks-images', hash: '#/settings/disks', ready: '.old-images .btn', screenOnly: true, then: async (p) => {
    await p.locator('.old-images .btn').click();
    await p.waitForSelector('.old-image-list');
  } },
  // A tub's snapshots: which are off-site, and the copies in the bucket.
  { name: 'tub-snapshots-offsite', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'snapshots');
    await p.waitForSelector('.snap');
    await p.locator('.off-fold summary').click();
    await p.waitForSelector('.off-copy');
  } },
  // A deploy under way, shown in the top bar wherever you are.
  { name: 'busy-chip', mode: 'busy', hash: '#/settings/about', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await p.waitForSelector('#busy:not([hidden])', { state: 'attached' });
  } },
  // Go to: Ctrl+K, empty, then narrowed to one tub's sections.
  { name: 'goto', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.keyboard.press('Control+k');
    await p.waitForSelector('dialog.goto li[role="option"]');
  } },
  // Desktop search shares the machine's search box and only lists tools after typing.
  { name: 'goto-desktop', mode: 'workspace', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.locator('#goto').click();
    await p.locator('dialog.goto input').fill('desktop');
    await p.waitForSelector('dialog.goto [data-desktop-tool="fleet"]');
  } },
  { name: 'goto-typed', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.keyboard.press('Control+k');
    await p.waitForSelector('dialog.goto li[role="option"]');
    await p.keyboard.type('notes env');
    await p.waitForSelector('dialog.goto li:has-text("notes · Environment")');
    await p.keyboard.press('ArrowDown');
  } },
  // Typing a verb offers it for the tubs it fits: restart for running ones.
  { name: 'goto-run', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.keyboard.press('Control+k');
    await p.waitForSelector('dialog.goto li[role="option"]');
    await p.keyboard.type('restart no');
    await p.waitForSelector('dialog.goto li:has-text("Restart notes")');
  } },
  // Enter goes there: the tub's Environment section.
  { name: 'goto-enter', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.keyboard.press('Control+k');
    await p.waitForSelector('dialog.goto li[role="option"]');
    await p.keyboard.type('notes env');
    await p.waitForSelector('dialog.goto li:has-text("notes · Environment")');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => location.hash === '#/tub/notes/env' && !document.querySelector('dialog.goto'));
    await p.waitForSelector('.env-row, .env-list, .sec-stage');
  } },
  // The one confirmation dialog, here before an agent's key stops working.
  { name: 'confirm-dialog', hash: '#/fleet/agents', ready: '.mc-open', screenOnly: true, then: async (p) => {
    await p.locator('.mc-open').first().click();
    await p.locator('.mc-dialog').getByText('Revoke').click();
    await p.waitForSelector('dialog[open] .agent-meta');
  } },
  // Environment: values hidden, a needed key empty and marked.
  { name: 'tub-env', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'env');
    await p.waitForSelector('.env-row');
  } },
  // Leaving with changes not saved: asked first, it stays on Escape and goes on Leave.
  { name: 'leave-unsaved', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'env');
    await p.locator('[data-key=SMTP_HOST] input').fill('smtp.fastmail.com');
    await p.waitForSelector('.savebar:not([hidden])');
    await p.evaluate(() => (location.hash = '#/settings'));
    await p.waitForSelector('dialog.confirm-dialog');
    if (await p.evaluate(() => location.hash) !== '#/tub/notes/env') throw new Error(`asking, it should stay: ${await p.evaluate(() => location.hash)}`);
    await p.keyboard.press('Escape');
    await p.waitForSelector('dialog.confirm-dialog', { state: 'detached' });
    if (!(await p.locator('.savebar:not([hidden])').count())) throw new Error('Escape lost the edit');
    await p.evaluate(() => (location.hash = '#/settings'));
    await p.waitForSelector('dialog.confirm-dialog');
  } },
  { name: 'leave-unsaved-go', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'env');
    await p.locator('[data-key=SMTP_HOST] input').fill('smtp.fastmail.com');
    await p.waitForSelector('.savebar:not([hidden])');
    await p.evaluate(() => (location.hash = '#/settings'));
    await p.locator('dialog.confirm-dialog button', { hasText: 'Leave' }).click();
    await p.waitForFunction(() => location.hash === '#/settings' && !!document.querySelector('.set-nav'));
  } },
  { name: 'tub-env-add', hash: '#/tub/notes/env', ready: '.env-row', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Add a value' }).click();
    await p.waitForSelector('.env-new');
  } },
  // One changed, one removed, one shown and one added: the unsaved bar.
  { name: 'tub-env-edit', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'env');
    await p.locator('[data-key=SMTP_HOST] input').fill('smtp.fastmail.com');
    await p.getByRole('button', { name: 'Change TZ' }).last().click();
    await p.getByRole('button', { name: 'Remove TZ' }).click();
    await p.getByRole('button', { name: 'Show SECRET_KEY' }).click();
    await p.getByRole('button', { name: 'Add a value' }).click();
    await p.locator('.env-new input').first().fill('MAX_UPLOAD_MB=50');
    await p.locator('.env-new button[type=submit]').click();
    await p.waitForSelector('.savebar:not([hidden])');
  } },
  { name: 'tub-tasks', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'tasks');
    await p.waitForSelector('.task');
  } },
  // One run of a task, and what it printed.
  { name: 'tub-task-run', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'tasks');
    await p.locator('.task-why').click();
    await p.waitForSelector('dialog[open] .task-output');
  } },
  { name: 'tub-tasks-empty', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'tasks');
    await p.waitForSelector('.tasks-empty');
  } },
  // The deploy graph: folded, whole, looked at, asked about, with snapshots, and in each state.
  { name: 'tub-deploys', hash: '#/tub/notes', ready: '.sec-stage', then: openGraph },
  { name: 'tub-deploys-all', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-body + .dg-more').click();
    await p.locator('.dg-waiting .dg-more').click();
  } },
  { name: 'tub-deploys-hover-revert', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-row', { hasText: 'Add search' }).hover();
  } },
  { name: 'tub-deploys-hover-publish', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-row', { hasText: 'Tag filters' }).hover();
  } },
  { name: 'tub-deploys-hover-ended', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-row', { hasText: 'Handle expired' }).hover();
  } },
  { name: 'tub-deploys-ask-revert', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await askFrom(p, 'Add search', '.dg-revert');
  } },
  { name: 'tub-deploys-ask-publish', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await askFrom(p, 'Tag filters', '.dg-publish');
  } },
  { name: 'tub-deploys-snapshots', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-switch').click();
    await p.waitForSelector('.dg-snap');
  } },
  { name: 'tub-deploys-ask-snapshot', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-switch').click();
    await p.locator('.dg-snap .dg-revert').first().focus();
    await p.keyboard.press('Enter');
    await p.waitForSelector('dialog[open].confirm-dialog');
  } },
  { name: 'tub-deploys-failed', mode: 'deploys-failed', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: openGraph },
  { name: 'tub-deploys-running', mode: 'deploys-running', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: openGraph },
  { name: 'tub-deploys-published', mode: 'deploys-published', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: openGraph },
  { name: 'tub-deploys-offline', mode: 'deploys-offline', hash: '#/tub/notes', ready: '.sec-stage', then: openGraph },
  { name: 'tub-deploys-none', mode: 'deploys-none', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'deploys');
    await p.waitForSelector('.dg-none');
  } },
  { name: 'tub-deploys-one', hash: '#/tub/flashdeck', ready: '.sec-stage', screenOnly: true, then: openGraph },
  { name: 'tub-deploys-menu', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await p.locator('.dg-settings > button').click();
    await p.waitForSelector('.menu.open .menu-item');
  } },
  { name: 'tub-deploy-log', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openGraph(p);
    await p.locator('button.dg-open', { hasText: 'Add search' }).click();
    await p.waitForSelector('dialog.log-dialog .log-view:not(:empty)');
  } },
  {
    name: 'tub-snapshots',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'snapshots');
      await p.waitForSelector('.snap');
    },
  },
  // tubs mesh: notes is on it; beadreader switching on shows the join in progress.
  { name: 'tub-mesh-addresses', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', then: async p => {
    await openSection(p, 'mesh');
    await p.waitForSelector('.net-peer');
  } },
  { name: 'tub-mesh-settings', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openMesh(p);
    await p.waitForSelector('.tub-peer');
  } },
  { name: 'tub-mesh-vlan', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openMesh(p);
    await p.waitForSelector('.tub-peer');
    await p.click('.tub-network .endpoint-trigger');
  } },
  { name: 'tub-mesh-connection', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openMesh(p);
    await p.waitForSelector('.tub-peer');
    await p.click('.tub-peer');
    await p.frameLocator('.tub-connection-dialog iframe').locator('.cable-pair').waitFor();
  } },
  { name: 'tub-mesh-unplug-link', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openMesh(p);
    await p.click('.tub-peer');
    const frame = p.frameLocator('.tub-connection-dialog iframe');
    await frame.locator('.cable-unplug').click();
    await frame.locator('dialog[open] .link-break').waitFor();
  } },
  { name: 'tub-mesh-unplug-device', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openMesh(p);
    await p.click('.tub-net-head .btn');
    await p.waitForSelector('.confirm-dialog .link-break');
  } },
  { name: 'tub-mesh-connect', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openMesh(p);
    await p.waitForSelector('.tub-peer');
    await p.click('.tub-connect');
    await p.frameLocator('.tub-connection-dialog iframe').locator('.direction-row').waitFor();
  } },
  {
    name: 'tub-mesh',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    screenOnly: true,
    then: async (p) => {
      await openMesh(p);
      await p.waitForSelector('.mesh-at');
    },
  },
  {
    name: 'tub-mesh-joining',
    hash: '#/tub/beadreader',
    ready: '.sec-stage',
    screenOnly: true,
    then: async (p) => {
      await openMesh(p);
      await p.waitForSelector('.mesh-switch .switch');
      await p.route('**/v1/tubs/*/mesh', async (route) => {
        if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 30_000));
        await route.continue().catch(() => undefined);
      });
      await p.locator('.mesh-switch .switch').click();
      await p.waitForSelector('.mesh-wait');
    },
  },
  {
    name: 'tub-snapshot-restore',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    screenOnly: true,
    then: async (p) => {
      await openSection(p, 'snapshots');
      await p.locator('.snap .menu .btn').nth(2).click();
      await p.locator('.menu.open .menu-item', { hasText: 'Restore data and code' }).click();
      await p.waitForSelector('dialog[open]');
    },
  },
  {
    name: 'tub-snapshot-limits',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    screenOnly: true,
    then: async (p) => {
      await openSection(p, 'schedule');
      await p.locator('[data-section=schedule] .btn', { hasText: 'Change' }).click();
      await p.waitForSelector('dialog[open] input');
    },
  },
  {
    name: 'tubs-from-github',
    hash: '#/tubs',
    ready: '.tile',
    screenOnly: true,
    then: async (p) => {
      await p.locator('.page-head .btn', { hasText: 'From GitHub' }).click();
      await p.waitForSelector('dialog[open] select');
    },
  },
  { name: 'activity', hash: '#/settings/general', ready: '.scene-days', then: async p => { await p.click('.scene-days'); } },
  // The mesh off for the instance: a tub's Mesh says where to switch it on.
  { name: 'tub-mesh-off', mode: 'mesh-off', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openMesh(p);
    await p.waitForSelector('dialog.mesh-dialog a');
  } },
  // Just joined, not yet seen online: Connecting…, not Offline.
  { name: 'tub-mesh-connecting', mode: 'mesh-sync', hash: '#/tub/flashdeck', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openMesh(p);
    await p.waitForSelector('.mesh-wait .pending');
  } },
  { name: 'settings-mesh-sync', mode: 'mesh-sync', hash: '#/fleet/mesh', ready: '.mesh-sync .pending' },
  { name: 'tub-delete', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'general');
    await p.locator('.gen-delete').click();
    await p.waitForSelector('dialog[open] input');
    await p.waitForTimeout(1500);
  } },
  { name: 'tub-delete-pull', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'general');
    await p.locator('.gen-delete').click();
    await p.fill('dialog[open] input', 'notes');
    await p.waitForTimeout(2800); // hanging nearly still, so the press finds it
    const b = (await p.locator('.bin-piece').boundingBox())!;
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.down();
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 240, { steps: 10 });
    await p.waitForSelector('.bin-layer.armed');
    await p.waitForTimeout(500);
  } },
  { name: 'tubs-folder-delete', hash: '#/tubs', ready: '.folder-tile', screenOnly: true, then: async (p) => {
    await p.locator('.folder-tile .menu > .btn').first().click();
    await p.click('.menu.open .danger');
    await p.waitForTimeout(1500);
  } },
  {
    name: 'tub-export',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'general');
      await p.locator('.gen-act', { hasText: 'Export' }).click();
      await p.waitForSelector('dialog[open] .kinds');
    },
  },
  {
    name: 'tub-export-template',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'general');
      await p.locator('.gen-act', { hasText: 'Export' }).click();
      await p.locator('dialog[open] .kind', { hasText: 'Template' }).click();
    },
  },
  { name: 'settings', hash: '#/settings', ready: '.set-nav' },
  { name: 'settings-web', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)' },
  { name: 'settings-web-connecting', mode: 'connecting', hash: '#/settings/public', ready: '.skeleton:not(.loading-row)' },
  { name: 'settings-web-proxy-error', mode: 'proxy-error', hash: '#/settings/public', ready: '.address-problem' },
  {
    name: 'settings-web-proxy-add',
    hash: '#/settings/public',
    ready: '.address-row',
    then: async (p) => {
      await p.getByRole('button', { name: 'Add domain' }).click();
      await p.locator('.address-way', { hasText: 'Reverse proxy' }).click();
      await p.locator('.kind', { hasText: 'Caddy' }).first().click();
      await p.waitForSelector('dialog[open] .address-add form');
    },
  },
  {
    name: 'settings-web-proxy-check',
    hash: '#/settings/public',
    ready: '.address-row',
    then: async (p) => {
      await p.locator('.address-row', { hasText: 'home.lan.example' }).locator('summary').click();
      await p.getByRole('button', { name: 'Check addresses' }).first().click();
      await p.waitForSelector('.proxy-checks');
      await p.locator('.proxy-checks').first().scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'settings-web-proxy-config',
    hash: '#/settings/public',
    ready: '.address-row',
    then: async (p) => {
      const row = p.locator('.tunnel-row', { hasText: 'home.lan.example' });
      await row.locator('summary').click();
      await row.getByRole('button', { name: 'View configuration' }).click();
      await p.waitForSelector('dialog[open] .code-block');
    },
  },
  { name: 'settings-web-private', mode: 'dash-private', hash: '#/settings/public', ready: '.dash-home .switch:not(:checked)' },
  // Making the dashboard private from the address the page came through asks first, since it locks the owner out of that page.
  { name: 'settings-web-private-confirm', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)', screenOnly: true, then: async (p) => {
    await p.route('**/v1/tunnel', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.dashboardAddress = { ...body.dashboardAddress, host: new URL(p.url()).hostname, public: true, state: 'reserved' };
      await route.fulfill({ response: res, json: body });
    });
    await p.reload();
    await p.waitForSelector('.dash-home .switch:checked');
    await p.locator('.dash-home .switch').click();
    await p.waitForSelector('dialog[open]:has-text("Make private")');
  } },
  // Disconnecting the domain the page came through warns first, names where the dashboard goes, then says so with a button to go there.
  { name: 'settings-web-disconnect-here', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)', screenOnly: true, then: async (p) => {
    await openedAtDashboard(p);
    const row = p.locator('.tunnel-row', { hasText: 'ocrelo.com' }).first();
    await row.locator('summary').click();
    await row.getByRole('button', { name: 'Disconnect ocrelo.com' }).click();
    await p.waitForSelector('dialog[open] .notice-bad');
  } },
  { name: 'settings-web-moved', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)', screenOnly: true, then: async (p) => {
    await openedAtDashboard(p);
    const row = p.locator('.tunnel-row', { hasText: 'ocrelo.com' }).first();
    await row.locator('summary').click();
    await row.getByRole('button', { name: 'Disconnect ocrelo.com' }).click();
    await p.getByRole('button', { name: 'Disconnect and move' }).click();
    await p.waitForSelector('.moved a.btn:has-text("Go to tub.shebang.pro")');
  } },
  // Another domain of the owner's own can become the main one, from its Details.
  { name: 'settings-web-make-main', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)', screenOnly: true, then: async (p) => {
    const row = p.locator('.tunnel-row', { hasText: 'shebang.pro' }).first();
    await row.locator('summary').click();
    await row.getByRole('button', { name: 'Make primary' }).click();
    await p.waitForSelector('dialog[open]:has-text("Make primary")');
  } },
  { name: 'settings-web-taken', mode: 'dash-taken', hash: '#/settings/public', ready: '.dash-taken' },
  // Adding a domain happens in a popup: the ways first, then the steps of one.
  { name: 'settings-web-add', mode: 'public', hash: '#/settings/public', ready: '.address-row', then: async (p) => {
    await p.getByRole('button', { name: 'Add domain' }).click();
    await p.waitForSelector('.address-way');
  } },
  { name: 'settings-web-add-cloudflare', hash: '#/settings/public', ready: '.address-row', then: async (p) => {
    await p.getByRole('button', { name: 'Add domain' }).click();
    // tubs.dev is connected already, so it is not offered again.
    if (await p.locator('.address-way').count() !== 2) throw new Error('tubs.dev is offered twice');
    await p.locator('.address-way', { hasText: 'Cloudflare' }).click();
    await p.waitForSelector('.address-add .btn-cloudflare');
  } },
  { name: 'settings-web-none', mode: 'no-domain', hash: '#/settings/public', ready: '.address-none' },
  { name: 'settings-web-none-free', mode: 'no-domain', hash: '#/settings/public', ready: '.address-none', then: async (p) => {
    await p.getByRole('button', { name: 'Add domain' }).click();
    if (await p.locator('.address-way').count() !== 3) throw new Error('A way to add a domain is missing');
    await p.locator('.address-way', { hasText: 'tubs.dev' }).click();
    await p.waitForSelector('.address-add .relay-slot', { state: 'attached' });
  } },
  { name: 'settings-web-zones', mode: 'no-domain-zones', hash: '#/settings/public', ready: '.address-pending' },
  { name: 'settings-web-zones-pick', mode: 'no-domain-zones', hash: '#/settings/public', ready: '.address-pending', then: async (p) => {
    await p.locator('.address-pending button').click();
    await p.waitForSelector('dialog[open] .zone-picker');
  } },
  { name: 'settings-web-details', hash: '#/settings/public', ready: '.address-row', then: async (p) => {
    await p.locator('.address-row').first().locator('summary').click();
    // Checking again draws the list anew; the open row stays open.
    await p.getByRole('button', { name: 'Check again' }).click();
    await p.waitForTimeout(400);
    if (await p.locator('.address-row[open]').count() !== 1) throw new Error('Checking again closed the row');
  } },
  {
    name: 'settings-rename',
    mode: 'dash-taken',
    hash: '#/settings/public',
    ready: '.dash-taken',
    then: async (p) => {
      await p.locator('.dash-taken .linkish').click();
      await p.waitForSelector('dialog[open] input');
    },
  },
  { name: 'settings-rename-refused', hash: '#/settings/public', ready: '.dash-box', then: async (p) => {
    await p.route('**/v1/instance', (r) => r.request().method() === 'PUT' ? r.fulfill({ status: 409, json: { error: 'harbour.ocrelo.com is taken. Choose another name.' } }) : r.fallback());
    await p.getByRole('button', { name: 'Rename' }).click();
    await p.keyboard.press('ControlOrMeta+a');
    await p.keyboard.type('harbour');
    await p.keyboard.press('Enter');
    await p.waitForSelector('.rename-error:not(:empty)');
  } },
  { name: 'settings-rules', hash: '#/fleet/rules', ready: '.rules-card .rules-own .rule' },
  // Each machine with the agents on it. An agent's switches are in its popup.
  { name: 'settings-agents', hash: '#/fleet/agents', ready: '.mc-open' },
  { name: 'settings-agents-access', hash: '#/fleet/agents', ready: '.mc-open', screenOnly: true, then: async (p) => {
    await p.locator('.mc-open').first().click();
    await p.waitForSelector('.mc-dialog tbody tr');
  } },
  // Pictures from Personalize: this instance's, a fleet worker's, and one matched by name.
  { name: 'settings-agents-looks', mode: 'agents-looks', hash: '#/fleet/agents', ready: '.mc-row:nth-child(4) .instance-mark' },
  { name: 'settings-agents-new', mode: 'agents-new', hash: '#/fleet/agents', ready: '.mc-agent > .btn' },
  { name: 'settings-agents-allow', mode: 'agents-new', hash: '#/fleet/agents', ready: '.mc-agent > .btn', screenOnly: true, then: async (p) => {
    await p.locator('.mc-agent > .btn').first().click();
    await p.waitForSelector('dialog[open]');
  } },
  { name: 'settings-agents-sudo', hash: '#/fleet/agents', ready: '.mc-open', screenOnly: true, then: async (p) => {
    await p.locator('.mc-open').first().click();
    await p.getByRole('switch', { name: /^Sudo .* on macbook$/ }).click();
    await p.waitForSelector('.confirm-dialog[open]');
  } },
  { name: 'settings-agents-many', mode: 'agents-many', hash: '#/fleet/agents', ready: '.mc-open' },
  { name: 'settings-agents-ask', mode: 'agent-ask', hash: '#/fleet/agents', ready: '.agent-list .agent-row.waiting' },
  { name: 'settings-agents-full', mode: 'access-full', hash: '#/fleet/agents', ready: '.mc-open', screenOnly: true, then: async (p) => {
    await p.locator('.mc-open').first().click();
    await p.waitForSelector('.mc-dialog .mc-grant');
  } },
  {
    name: 'settings-agents-change',
    hash: '#/fleet/agents',
    ready: '.mc-open',
    then: async (p) => {
      await p.locator('.mc-open').first().click();
      await p.locator('.mc-dialog').getByRole('button', { name: 'Change' }).click();
      await p.waitForSelector('dialog[open] .grant-picker');
    },
  },
  { name: 'agent-approve', mode: 'agent-wait', hash: '#/approve/KTRW-7XQM', ready: '.approve-card .device-code' },
  { name: 'agent-approve-expired', hash: '#/approve/ABCD-EFGH', ready: '.approve-card' },
  { name: 'agent-waiting-bar', mode: 'agent-wait', hash: '#/', ready: '.agent-bar:not([hidden])' },
  // An agent brought something to the owner.
  { name: 'ask-github', mode: 'ask-github', hash: '#/', ready: 'dialog.summon .gh-ask .btn', screenOnly: true },
  { name: 'ask-github-code', mode: 'ask-github', hash: '#/', ready: 'dialog.summon .gh-ask .btn', screenOnly: true, then: async (p) => {
    await pressable(p);
    await p.locator('dialog.summon .gh-ask .btn').first().click();
    await p.waitForSelector('dialog.summon .device-code');
  } },
  { name: 'ask-settings', mode: 'ask-settings', hash: '#/', ready: 'dialog.summon .lone-card', screenOnly: true },
  { name: 'ask-restarts', mode: 'restarts-asked', hash: '#/', ready: 'dialog.summon .restarts .btn', screenOnly: true },
  { name: 'ask-tub', mode: 'ask-tub', hash: '#/', ready: 'dialog.summon .lone-card', screenOnly: true },
  { name: 'ask-secret', mode: 'ask-flow', hash: '#/', ready: 'dialog.summon input[type=password]', screenOnly: true },
  { name: 'ask-bar', mode: 'ask-quiet', hash: '#/', ready: '.agent-bar:not([hidden])' },
  // An app asks for what it needs before it first starts.
  { name: 'setup-choice', mode: 'setup-app', hash: '#/', ready: 'dialog.summon .head-choice', screenOnly: true, then: async (p) => {
    await pressable(p);
    await p.locator('dialog.summon .head-choice').first().click();
  } },
  { name: 'setup-text', mode: 'setup-app', hash: '#/', ready: 'dialog.summon .head-choice', screenOnly: true, then: (p) => setupStep(p, 1) },
  { name: 'setup-saved-key', mode: 'setup-app', hash: '#/', ready: 'dialog.summon .head-choice', screenOnly: true, then: (p) => setupStep(p, 2) },
  { name: 'setup-other-key', mode: 'setup-app', hash: '#/', ready: 'dialog.summon .head-choice', screenOnly: true, then: async (p) => {
    await setupStep(p, 2);
    await p.locator('dialog.summon .head-choice').nth(1).click();
    await p.waitForSelector('dialog.summon input[type=password]');
  } },
  { name: 'setup-todo', mode: 'setup-app', hash: '#/', ready: 'dialog.summon .head-choice', screenOnly: true, then: (p) => setupStep(p, 3) },
  { name: 'setup-more', mode: 'setup-app', hash: '#/', ready: 'dialog.summon .head-choice', screenOnly: true, then: (p) => setupStep(p, 4) },
  { name: 'setup-values', mode: 'setup-values', hash: '#/', ready: 'dialog.summon .summon-value', screenOnly: true },
  { name: 'setup-update', mode: 'setup-update', hash: '#/', ready: 'dialog.summon .summon-value', screenOnly: true },
  { name: 'setup-tub', mode: 'setup-later', hash: '#/tub/flashdeck', ready: '.hero-actions', screenOnly: true },
  { name: 'setup-failed', mode: 'setup-failed', hash: '#/tub/flashdeck', ready: '.tub-warning[data-kind=start]', screenOnly: true },
  { name: 'setup-tubs', mode: 'setup-later', hash: '#/tubs', ready: '.tile', screenOnly: true },
  { name: 'settings-signin', hash: '#/settings/signin', ready: '.signin-row' },
  { name: 'settings-signin-no-services', mode: 'no-services', hash: '#/settings/signin', ready: '.signin-row:not(:has(details))' },
  // Clerk opened, about to share one app of the owner's.
  { name: 'settings-signin-clerk', hash: '#/settings/signin', ready: '.signin-row', then: async (p) => {
    await p.locator('[data-provider=clerk] summary').click();
    await p.getByLabel('Share one of your Clerk apps').check();
    await p.locator('.clerk-options button[type=submit]').waitFor();
  } },
  // Turning off an option an app still uses.
  { name: 'settings-signin-in-use', hash: '#/settings/signin', ready: '.signin-row', then: async (p) => {
    await p.getByLabel('Custom on').click();
    await p.locator('[data-provider=custom] .signin-note:not(:empty)').waitFor();
  } },
  { name: 'settings-services', hash: '#/settings/services', ready: '.svc-reading' },
  // The owner agreed to older terms: asked once, then a notice until they answer.
  { name: 'terms-changed', mode: 'terms-changed', hash: '#/', ready: '.terms-dialog[open] .terms-changes li', screenOnly: true },
  { name: 'terms-changed-later', mode: 'terms-changed', hash: '#/', ready: '.terms-dialog[open]', then: async p => {
    await p.getByRole('button', { name: 'Not now' }).click();
    await p.waitForSelector('.terms-dialog', { state: 'detached' });
    await p.reload();
    await p.waitForSelector('.overview .terms-notice');
    await p.waitForSelector('.stress-word');
    if (await p.locator('.terms-dialog').count()) throw new Error('the terms opened again by themselves');
  } },
  { name: 'terms-changed-settings', mode: 'terms-changed', hash: '#/settings/services', ready: '.terms-dialog[open]', then: async p => {
    await p.keyboard.press('Escape');
    await p.waitForSelector('.svc-agree .terms-notice');
  } },
  { name: 'terms-changed-agreed', mode: 'terms-changed', hash: '#/settings/services', ready: '.terms-dialog[open]', then: async p => {
    await p.getByRole('button', { name: 'I agree' }).click();
    await p.waitForSelector('.toast');
    await p.waitForSelector('.svc-agree .terms-notice', { state: 'detached' });
    await p.goto(new URL('#/', p.url()).href);
    await p.waitForSelector('.stress-word');
    if (await p.locator('.terms-dialog, .terms-notice').count()) throw new Error('asked again after agreeing');
  } },
  { name: 'settings-desktop', mode: 'desktop-owner', hash: '#/settings/account', ready: 'details[open] .identity-card' },
  { name: 'settings-desktop-password', mode: 'desktop-owner', hash: '#/settings/account', ready: 'details[open] .identity-card', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Switch to a password' }).click();
    await p.waitForSelector('dialog[open] .setup-fields');
  } },
  { name: 'settings-services-connected', mode: 'connect-show', hash: '#/settings/services', ready: '[data-section=services] > summary input', then: async p => {
    await p.locator('[data-section=services] > summary input').click();
    await p.locator('a.review-connect').waitFor();
  } },
  // In Desktop, the selected machine shares Fleet's access controls.
  { name: 'settings-workspace', mode: 'workspace', hash: '#/fleet/connect', ready: '.connect-rows [data-open-connect]' },
  { name: 'settings-workspace-linked', mode: 'workspace-linked', hash: '#/fleet/connect', ready: '.connect-rows [data-open-connect]' },
  { name: 'settings-connect', mode: 'connect-off', hash: '#/fleet/connect', ready: '.connect-rows .switch' },
  { name: 'settings-connect-other', mode: 'connect-off', hash: '#/fleet/connect', ready: '.connect-rows .set-more', then: async p => {
    await p.locator('.connect-rows .set-more summary').click();
  } },
  { name: 'settings-connect-join', mode: 'connect-off', hash: '#/fleet/connect', ready: '.connect-rows .set-more', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .set-more summary').click();
    await p.getByRole('button', { name: 'Join', exact: true }).click();
    await p.locator('.setup-dialog input').first().waitFor();
  } },
  { name: 'settings-connect-leader', mode: 'fleet-host', hash: '#/fleet/connect', ready: '.connect-rows .set-more', then: async p => {
    await p.getByRole('button', { name: 'More for kitchen' }).waitFor();
  } },
  { name: 'settings-connect-invite', mode: 'fleet-host', hash: '#/fleet/connect', ready: '.connect-rows .set-more', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .set-more summary').click();
    await p.getByRole('button', { name: 'Invite', exact: true }).click();
    await p.locator('.setup-dialog input').first().waitFor();
  } },
  { name: 'settings-connect-invitation', mode: 'fleet-host', hash: '#/fleet/connect', ready: '.connect-rows .set-more', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .set-more summary').click();
    await p.getByRole('button', { name: 'Invite', exact: true }).click();
    await p.getByRole('button', { name: 'Create', exact: true }).click();
    await p.getByRole('button', { name: 'Copy', exact: true }).waitFor();
  } },
  // A second public address through another machine is a matter for Network, once one offers it.
  { name: 'fleet-network-addresses', mode: 'fleet-proxy', hash: '#/fleet/network', ready: '.fleet-addresses .set-more', then: async p => {
    await p.locator('.fleet-addresses summary').click();
  } },
  { name: 'fleet-network-share', mode: 'fleet-proxy', hash: '#/fleet/network', ready: '.fleet-addresses .set-more', screenOnly: true, then: async p => {
    await p.locator('.fleet-addresses summary').click();
    await p.getByRole('button', { name: 'Share garden' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-remove', mode: 'fleet-host', hash: '#/fleet/connect', ready: '.connect-rows .set-more', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'More for kitchen' }).click();
    await p.getByRole('menuitem', { name: 'Disconnect' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-node', mode: 'fleet-joined', hash: '#/fleet/connect', ready: '.direct-fleet' },
  { name: 'settings-connect-backup', mode: 'fleet-backup', hash: '#/fleet/connect', ready: '.direct-fleet' },
  { name: 'settings-connect-conflict', mode: 'fleet-conflict', hash: '#/fleet/connect', ready: '.direct-fleet' },
  { name: 'settings-connect-leave', mode: 'fleet-joined', hash: '#/fleet/connect', ready: '.direct-fleet', screenOnly: true, then: async p => {
    await p.locator('.direct-fleet').getByRole('button', { name: 'Leave' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-terms', mode: 'connect-off', hash: '#/fleet/connect', ready: '.connect-rows .linkish', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .linkish').click();
    await p.waitForSelector('dialog[open] .terms');
  } },
  { name: 'settings-connect-show', mode: 'connect-show', hash: '#/fleet/connect', ready: '.connect-rows .switch' },
  { name: 'settings-connect-manage', mode: 'connect-manage', hash: '#/fleet/connect', ready: '.connect-rows .switch:checked' },
  { name: 'settings-connect-starting', mode: 'connect-starting', hash: '#/fleet/connect', ready: '.connect-rows .switch:checked' },
  { name: 'settings-connect-older', mode: 'connect-older', hash: '#/fleet/connect', ready: '[data-section=connect] .identity-card' },
  { name: 'settings-connect-retiring', mode: 'connect-retiring', hash: '#/fleet/connect', ready: '.connect-rows .identity-card' },
  { name: 'settings-connect-hide', mode: 'connect-manage', hash: '#/fleet/connect', ready: '.connect-rows .switch', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .switch').click();
    await p.waitForSelector('dialog[open] .link-break');
  } },
  // In Fleet from before, or from Desktop, without control: nothing is widened until the switch is pressed.
  { name: 'settings-connect-leave-fleet', mode: 'connect-show', hash: '#/fleet/connect', ready: '.connect-rows .switch:not(:checked)', screenOnly: true, then: async p => {
    await p.locator('.connect-rows > .minor .btn').click();
    await p.waitForSelector('dialog[open] .link-break');
  } },
  { name: 'settings-account', hash: '#/settings/account', ready: 'details[open] .linked' },
  // Deploy with a name already taken: the dialog says it replaces that tub's code.
  { name: 'deploy-existing-name', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.locator('.page-head .btn', { hasText: 'Deploy' }).click();
    await p.locator('dialog[open] input[pattern]').fill('notes');
    await p.waitForSelector('dialog[open] .deploy-replaces:not([hidden])');
  } },
  { name: 'tub-limits-adjusted', hash: '#/tub/flashdeck/limits', ready: '.limits-form .tide-slider', then: async (p) => {
    await p.locator('.limits-form input[name="memory"]').fill('1.5G');
  } },
  // Unsaved limits: Save shows, and what is wrong is said by it.
  { name: 'tub-limits-unsaved', hash: '#/tub/flashdeck/limits', ready: '.limits-form .seg', then: async (p) => {
    await p.locator('.limits-form input[name="cpus"]').fill('abc');
    await p.locator('.limits-form button[type="submit"]').click();
    await p.waitForSelector('.limits-form .form-error');
  } },
  // A phone's section list, opened.
  { name: 'tub-sections-open', hash: '#/tub/flashdeck', ready: '.glance-svcs li', screenOnly: true, then: async (p) => {
    const toggle = p.locator('.secnav-toggle');
    if (!(await toggle.isVisible())) return;
    await toggle.click();
    await p.waitForSelector('.secnav.open .secnav-item');
  } },
  // Tubs as a table, Coolify's other view: each on a line with what it uses.
  { name:'relay-details', mode:'relay-host', hash:'#/settings/relay', ready:'[data-service=turn] .svc-name', screenOnly:true, then:async p=>{
    await p.click('[data-service=turn] .svc-name');
    await p.waitForSelector('.relay-dialog .grant-row');
    await p.click('.relay-dialog summary');
  } },
  {name:'account-usage',hash:'#/settings/services',ready:'.limits-disclosure',screenOnly:true,then:async p=>{
    await p.click('.limits-disclosure');
    await p.waitForSelector('.account-meters .account-stat');
    await p.locator('.settings-page .account-usage').evaluate(el=>el.scrollIntoView({block:'center'}));
  }},
  {name:'account-limits',mode:'relay-hosted',hash:'#/settings/services',ready:'.limits-disclosure',screenOnly:true,then:async p=>{
    await p.click('.limits-disclosure');
    await p.locator('.limits-panel').evaluate(async el=>{await Promise.all(el.getAnimations().map(a=>a.finished));});
    await p.locator('.access-table').evaluate(el=>el.scrollIntoView({block:'center'}));
  }},
  {name:'email-users',mode:'relay-hosted',hash:'#/settings/relay',ready:'[data-service=email] .svc-name',screenOnly:true,then:async p=>{
    await p.click('[data-service=email] .svc-name');
    await p.waitForSelector('.relay-dialog .grant-row');
  }},
  {name:'connect-logo',mode:'relay-connect',hash:'#/settings/services',ready:'.connect-card .switch',screenOnly:true,then:async p=>{
    await p.locator('.connect-card').evaluate(el=>el.scrollIntoView({block:'center'}));
  }},
  {name:'relay-email',mode:'relay-hosted',hash:'#/settings/relay',ready:'[data-service=email] .svc-name',screenOnly:true,then:async p=>{
    await p.locator('[data-section=relay]').evaluate(el=>el.scrollIntoView({block:'center'}));
  }},
  {name:'relay-hosted',mode:'relay-hosted',hash:'#/settings/relay',ready:'[data-service=ports] .svc-name'},
  {name:'sharing-proxy',mode:'sharing-guest',hash:'#/settings/public',ready:'.shared-proxy',screenOnly:true,then:async p=>{
    await p.locator('.shared-proxy').first().scrollIntoViewIfNeeded();
  }},
  {name:'sharing-fallback',mode:'sharing-guest',hash:'#/settings/public',ready:'.shared-proxy',screenOnly:true,then:async p=>{
    const row=p.locator('.shared-proxy').first();
    await row.locator('.account-photo').dispatchEvent('error');
    await row.locator('.account-default').waitFor({state:'visible'});
    await row.scrollIntoViewIfNeeded();
  }},
  {name:'sharing-tub',mode:'sharing-guest',hash:'#/tub/chiambucket-archive/services',ready:'.net-web .net-empty',screenOnly:true,then:async p=>{
    await p.click('.net-web .net-empty');
    await p.locator('.add-address').getByLabel('Service',{exact:true}).selectOption('v4');
    await p.locator('.add-address').getByLabel('Domain',{exact:true}).selectOption('example.com');
  }},
  {name:'sharing-owner',mode:'sharing-owner',hash:'#/fleet/sharing',ready:'.share-row'},
  {name:'sharing-guest',mode:'sharing-guest',hash:'#/fleet/sharing',ready:'.share-panel'},
  // The Sharing feature off (Settings > Features): its page, the domain lent to a friend, and the map.
  {name:'sharing-off',mode:'sharing-off',hash:'#/fleet/sharing',ready:'.set-none'},
  {name:'sharing-off-domain',mode:'sharing-off',hash:'#/settings/public',ready:'.shared-proxy',screenOnly:true,then:async p=>{
    await p.locator('.shared-proxy').first().scrollIntoViewIfNeeded();
  }},
  // A machine on Tubs 0.67.0, opened from Tubs Desktop or dash.tubs.dev.
  {name:'older-fleet',mode:'older',hash:'#/fleet',ready:'.fm-card'},
  {name:'older-machines',mode:'older',hash:'#/fleet/machines',ready:'.agents-box .mc-row'},
  {name:'older-settings',mode:'older',hash:'#/settings/updates',ready:'.fold[data-title="Updates"]'},
  {name:'sharing-off-fleet',mode:'sharing-off-guest',hash:'#/fleet',ready:'.fm-friends .fm-card'},
  {name:'sharing-turn-off',mode:'sharing-owner',hash:'#/settings/features',ready:'.features .switch[aria-label="Sharing"]',screenOnly:true,then:async p=>{
    await p.locator('.features .switch[aria-label="Sharing"]').click();
    await p.waitForSelector('.confirm-dialog .btn-danger');
  }},
  {name:'sharing-new',mode:'sharing-owner',hash:'#/fleet/sharing',ready:'.share-row',screenOnly:true,then:async p=>{
    await p.getByRole('button',{name:'New share'}).click();
    await p.locator('dialog [role=switch][aria-label="Web address"]').click();
    await p.locator('dialog [role=switch][aria-label="MQTT"]').click();
  }},
  {name:'sharing-local',mode:'relay-empty',hash:'#/settings/relay',ready:'[data-section=relay] .svc-inc',screenOnly:true,then:async p=>{
    await p.click('[data-service=mqtt] .service-setup');
    await p.click('.places [data-kind=own]');
    await p.getByRole('button',{name:'Copy setup prompt'}).last().waitFor();
  }},
  {name:'sharing-heads',mode:'relay-empty',hash:'#/settings/relay',ready:'[data-section=relay] .svc-inc',screenOnly:true,then:async p=>{
    await p.click('[data-service=mqtt] .service-setup');
    await p.click('.places [data-kind=join]');
    await p.getByText('Use SSH',{exact:true}).waitFor();
  }},
  {name:'sharing-code',mode:'network-public',hash:'#/fleet/sharing',ready:'.sharing-grid .identity-card',screenOnly:true,then:async p=>{
    await p.getByRole('button',{name:'Enter code'}).click();
  }},
  {name:'sharing-create',mode:'sharing-owner',hash:'#/fleet/sharing',ready:'.share-row',screenOnly:true,then:async p=>{
    await p.getByRole('button',{name:'New share'}).click();
    await p.locator('dialog [role=switch][aria-label="MQTT"]').click();
    await p.getByRole('button',{name:'Create',exact:true}).click();await p.waitForSelector('.connect-secret');
  }},
  {name:'sharing-revoke',mode:'sharing-owner',hash:'#/fleet/sharing',ready:'.share-row',screenOnly:true,then:async p=>{
    await p.getByRole('button',{name:'Revoke'}).click();await p.waitForSelector('.confirm-dialog');
  }},
  {name:'relay-prompt',mode:'relay-unregistered',hash:'#/settings/services',ready:'.connect-card .switch',screenOnly:true,then:async p=>{
    await p.click('.connect-card .switch'); await p.waitForSelector('.confirm-dialog');
  }},
  {name:'relay-register',mode:'relay-unregistered',hash:'#/settings/services',ready:'.connect-card .switch',screenOnly:true,then:async p=>{
    await p.locator('.connect-card').evaluate(el=>el.scrollIntoView({block:'center'}));
  }},
  {name:'relay-connect',mode:'relay-connect',hash:'#/settings/services',ready:'.connect-card .switch',screenOnly:true,then:async p=>{
    await p.locator('.connect-card').evaluate(el=>el.scrollIntoView({block:'center'}));
  }},
  {name:'relay-direct',mode:'relay-connect',hash:'#/settings/relay',ready:'[data-section=relay] .svc-inc',screenOnly:true,then:async p=>{
    await p.click('[data-service=mqtt] .service-setup');
    await p.click('.places [data-kind=join]');
    await p.click('.head-choice');
  }},
  {name:'relay-enable',mode:'relay-directory',hash:'#/settings/services',ready:'.connect-card .switch',screenOnly:true,then:async p=>{
    await p.click('.connect-card .switch');await p.waitForSelector('.confirm-dialog');
  }},
  ...['ports','turn','mesh'].map(service=>({
    name:'relay-apps-'+service,mode:'relay-host',hash:service==='mesh'?'#/fleet/mesh':'#/settings/relay',ready:'[data-service='+service+'] .svc-name',screenOnly:true,
    then:async(p:import('playwright-core').Page)=>{
      await p.click('[data-service='+service+'] .svc-name');
      await p.waitForSelector('.grant-row');
    }
  })),
  {name:'relay-apps',mode:'relay-host',hash:'#/settings/relay',ready:'[data-section=relay] .svc-inc',screenOnly:true,then:async p=>{
    await p.click('[data-service=mqtt] .svc-name');await p.waitForSelector('.grant-row');
  }},
  ...['relay-host','relay-directory','relay-wait','relay-join','relay-beta','relay-local'].map(mode=>({
    name:mode,mode,hash:'#/settings/relay',ready:'[data-section=relay] .svc-inc',screenOnly:true,
    then:async (p:import('playwright-core').Page)=>{
      if(mode==='relay-host'||mode==='relay-beta')await p.click('[data-service=ports] .svc-name');
      await p.click(mode==='relay-host'||mode==='relay-beta'?'.relay-dialog .service-setup':'[data-service=mqtt] .service-setup');
      if(mode==='relay-beta'){await p.click('.places [data-kind=shebang]');await p.waitForSelector('.relay-dialog select');}
      if(mode==='relay-directory'){await p.click('.places [data-kind=join]');await p.locator('.head-choice').first().click();}
    }
  })),
  { name:'github-rejected', mode:'github-rejected', hash:'#/tubs', ready:'.tile', screenOnly:true, then:async p=>{
    await p.locator('.page-head .btn',{hasText:'From GitHub'}).click();
    await p.waitForSelector('.github-rejected');
  } },
  { name:'view-loading', mode:'view-loading', hash:'#/tubs', ready:'.tile[data-tub]', screenOnly:true, then:async p=>{
    await p.click('.view-opt[data-view=table]');
    await p.waitForSelector('.view-loading');
  } },
  { name:'template-icons', hash:'#/templates', ready:'.tpl-card img', screenOnly:true },
  { name: 'tubs-table', hash: '#/tubs', ready: '.tile', then: async (p) => {
    await p.locator('.view-opt[data-view="table"]').click();
    await p.waitForSelector('.tub-table tbody tr');
  } },
  // One local image and two remote icon profiles, including an offline tub.
  { name: 'project', mode: 'project-profiles', hash: '#/project/notes', ready: '.pmap-host:last-child .instance-mark > i', then: async (p) => {
    await p.waitForFunction(() => document.querySelectorAll('.project-parts tbody tr').length === 4 &&
      document.querySelectorAll('.pmap-host').length === 3 &&
      document.querySelectorAll('.pmap-host:nth-child(2) .pmap-part').length === 2 &&
      !!document.querySelector('.pmap-host img[src="/brands/nightly.svg"]') &&
      document.querySelectorAll('.project-parts .instance-mark').length === 4 &&
      !!document.querySelector('.pmap-host:last-child .part-state')?.textContent?.includes('Last heard'));
  } },
  // Open the project in the mesh, alongside other devices on the same networks.
  { name: 'project-mesh', mode: 'project-profiles', hash: '#/project/notes/mesh', ready: '.mesh-editor', then: async (p) => {
    await p.waitForFunction(() => document.querySelector<HTMLIFrameElement>('iframe.mesh-editor')?.contentDocument?.querySelectorAll('.tile.project-focus').length === 4);
  } },
  { name: 'tubs-projects', mode: 'project-profiles', hash: '#/tubs', ready: '.projects .project-tile .project-actions', screenOnly: true },
  { name: 'settings-github', hash: '#/settings/github', ready: 'details[open] .linked' },
  { name: 'settings-github-feature-off', mode: 'github-off', hash: '#/settings/github', ready: '.github-row .btn' },
  { name: 'tub-deploys-github-off', mode: 'github-off', hash: '#/tub/notes/deploys', ready: '.source-card .btn:has-text("Turn on")' },
  { name: 'tub-settings-github-off', mode: 'github-off', hash: '#/tub/notes/previews', ready: '.repo-bad' },
  { name: 'tubs-from-github-off', mode: 'github-off', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.locator('.page-head .btn', { hasText: 'From GitHub' }).click();
    await p.waitForSelector('dialog[open] .actions .btn');
  } },
  { name: 'settings-github-off', mode: 'no-github', hash: '#/settings/github', ready: '.btn-github' },
  // Pressing Connect: the code first, then GitHub opens and it waits, or a button when the browser blocks the window.
  { name: 'settings-github-code', mode: 'no-github', hash: '#/settings/github', ready: '.btn-github', screenOnly: true, then: async (p) => {
    await p.locator('.btn-github').click();
    await p.locator('.github-dialog .gh-count').waitFor();
  } },
  { name: 'settings-github-approve', mode: 'no-github', hash: '#/settings/github', ready: '.btn-github', screenOnly: true, then: async (p) => {
    await p.evaluate(() => { window.open = () => ({}) as Window; });
    await p.locator('.btn-github').click();
    await p.locator('.github-dialog .waiting').waitFor();
  } },
  { name: 'settings-github-blocked', mode: 'no-github', hash: '#/settings/github', ready: '.btn-github', screenOnly: true, then: async (p) => {
    await p.evaluate(() => { window.open = () => null; });
    await p.locator('.btn-github').click();
    await p.locator('.github-dialog .gh-blocked').waitFor();
  } },
  { name: 'settings-github-refused', mode: 'github-rejected', hash: '#/settings/github', ready: '.github-row' },
  { name: 'settings-github-wait', mode: 'github-wait', hash: '#/settings/github', ready: '.github-code' },
  { name: 'settings-github-token', mode: 'no-github', hash: '#/settings/github', ready: '.btn-github', screenOnly: true, then: async (p) => {
    await p.locator('.github-row .btn', { hasText: 'Use a token' }).click();
    await p.locator('dialog[open] input[type=password]').waitFor();
  } },
  { name: 'settings-snapshot-limits', hash: '#/settings/snapshots', ready: 'details[open] .snapshot-facts', then: async (p) => {
    await p.locator('[data-section=snapshots] .btn', { hasText: 'Change' }).click();
    await p.waitForSelector('dialog[open] .snapshot-sliders');
  } },
  { name: 'settings-snapshots', hash: '#/settings/snapshots', ready: 'details[open] .snapshot-facts' },
];
