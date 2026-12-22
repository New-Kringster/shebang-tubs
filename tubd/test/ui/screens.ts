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

/** Shows one of a page's sections: on a phone the section list opens from its button first. */
export async function openSection(p: Page, id: string): Promise<void> {
  const toggle = p.locator('.secnav-toggle');
  if (await toggle.isVisible()) await toggle.click();
  const item = p.locator(`.secnav-item[data-section="${id}"]`);
  // Off Advanced the menu lists only a few sections: switch it on, as a person would.
  if (!(await item.isVisible())) {
    const more = p.locator('.section-more');
    if (await more.isVisible()) await more.click();
    else await p.locator('.adv-toggle').click();
  }
  await item.click();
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

// Loopback-only screens can use helpers that the wording editor never loads.
async function showHostPanel(p: Page) {
  await p.locator('.agent-host').evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
}

async function reviewFullAccess(p: Page) {
  await p.locator('.host-ssh').click();
  await p.locator('.host-sudo').click();
  await p.locator('.host-review').click();
  await p.locator('.host-approve').click();
  await p.waitForSelector('.host-accept');
}

async function approveFullAccess(p: Page) {
  await reviewFullAccess(p);
  await p.locator('.host-accept').click();
  await p.locator('.host-confirm').click();
  await p.waitForSelector('.host-revoke');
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
  { name: 'setup-info', mode: 'setup', hash: '', ready: '.auth', then: (p) => p.locator('.auth-head button').click() },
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
  { name: 'onboarding-name', mode: 'fresh', hash: '#/welcome/1', ready: '.wizard .name-card' },
  // tubs.dev refused the name: the web step sends the owner back here.
  { name: 'onboarding-name-taken', mode: 'web-taken', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.wizard .name-card .form-error');
  } },
  { name: 'onboarding-services', mode: 'fresh', hash: '#/welcome/2', ready: '.wizard .svc-agree.off' },
  { name: 'onboarding-services-agree', mode: 'fresh', hash: '#/welcome/2', ready: '.wizard .svc-agree', screenOnly: true, then: async (p) => {
    await p.locator('.svc-switch').click();
    await p.waitForSelector('dialog.terms-dialog[open]');
  } },
  { name: 'onboarding-services-connected', mode: 'web-extra', hash: '#/welcome/2', ready: '.wizard .svc-connected' },
  { name: 'onboarding-services-disconnect', mode: 'web-extra', hash: '#/welcome/2', ready: '.wizard .svc-connected', screenOnly: true, then: async (p) => {
    await p.locator('.svc-account .btn').click();
    await p.waitForSelector('dialog[open]');
  } },
  { name: 'onboarding-services-agreed', mode: 'web-account', hash: '#/welcome/2', ready: '.wizard .svc-account .btn' },
  // Onboarding shows what everyone gets: SbIS. Nothing from the beta.
  { name: 'onboarding-services-sbis', mode: 'web-extra', hash: '#/welcome/2', ready: '.wizard .svc-connected', then: async (p) => {
    await p.waitForSelector('.wizard .svc-inc');
    const items = await p.locator('.wizard .svc-inc').count();
    if (items !== 1) throw new Error(`onboarding lists ${items} services, not SbIS alone`);
    if (await p.locator('.wizard .tag-beta, .wizard .beta-code').count()) throw new Error('onboarding shows the beta');
  } },
  {
    name: 'settings-services-limits',
    hash: '#/settings/services',
    // The account row comes a moment later and moves the list: wait for it before hovering.
    ready: '.svc-account .btn',
    screenOnly: true,
    then: async (p) => {
      await p.locator('.svc-included > summary').click();
      const tag = p.locator('.tag-limits').first();
      await tag.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if ((p.viewportSize()?.width ?? 1000) < 600) await tag.tap();
      else {
        // From outside it, so the pointer enters it, once the page has settled (fonts move the list).
        await p.waitForTimeout(600);
        await p.mouse.move(1, 1);
        await tag.hover({ position: { x: 20, y: 8 } });
      }
      await p.waitForSelector('#pop:popover-open');
    },
  },
  {
    name: 'settings-services-email-limits',
    hash: '#/settings/services',
    // The account row comes a moment later and moves the list: wait for it before hovering.
    ready: '.svc-account .btn',
    screenOnly: true,
    then: async (p) => {
      await p.locator('.svc-included > summary').click();
      const tag = p.locator('.tag-limits').nth(1);
      await tag.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if ((p.viewportSize()?.width ?? 1000) < 600) await tag.tap();
      else {
        // From outside it, so the pointer enters it, once the page has settled (fonts move the list).
        await p.waitForTimeout(600);
        await p.mouse.move(1, 1);
        await tag.hover({ position: { x: 20, y: 8 } });
      }
      await p.waitForSelector('#pop:popover-open');
    },
  },
  // Outside the beta, onboarding never asks for the access code: that is in Settings.
  { name: 'onboarding-services-public', mode: 'web-public', hash: '#/welcome/2', ready: '.wizard .svc-connected', then: async (p) => {
    await p.waitForSelector('.wizard .svc-inc');
    if (await p.locator('.wizard .beta-code').count()) throw new Error('onboarding asks for the access code');
  } },
  { name: 'onboarding-web', mode: 'fresh', hash: '#/welcome/3', ready: '.wizard .web-choices' },
  // Claiming a public hostname is opt-in.
  { name: 'onboarding-web-public', mode: 'web-public', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.web-step .prov.relay button.btn');
  } },
  { name: 'onboarding-web-own', mode: 'web-extra', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').first().click();
    await p.waitForSelector('.relay-extra');
  } },
  // Beside their own domain, tubs.dev switched on: it connects at once.
  { name: 'onboarding-web-own-on', mode: 'web-extra', hash: '#/welcome/3', ready: '.relay-extra', then: async (p) => {
    await p.locator('.relay-extra:not(.mobile-switch) .switch').click();
    await p.waitForSelector('.prov.relay .tunnel-row');
  } },
  // While tubs.dev connects: its row's skeleton, so the switch does not seem to do nothing.
  { name: 'onboarding-web-own-connecting', mode: 'web-extra', hash: '#/welcome/3', ready: '.relay-extra', then: async (p) => {
    await p.route('**/v1/tunnel/relay', async (route) => {
      if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.relay-extra:not(.mobile-switch) .switch').click();
    await p.waitForSelector('.relay-slot .skeleton');
  } },
  // Mobile connect: the dashboard through the owner's shebang account, quietly on a relay of its own. Switching on: connecting, then ready.
  { name: 'settings-mobile-connect', hash: '#/settings/public', ready: '.mobile-switch .switch', then: async (p) => {
    await p.locator('.mobile-switch .switch').click();
    await p.waitForSelector('.mobile-state .state[data-tone="ok"]', { timeout: 15_000 });
  } },
  { name: 'settings-mobile-connecting', hash: '#/settings/public', ready: '.mobile-switch .switch', then: async (p) => {
    await p.route('**/v1/instance', async (route) => {
      if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.mobile-switch .switch').click();
    await p.waitForSelector('.mobile-state .pending');
  } },
  // Had tubs.dev, then chose a domain of their own: tubs.dev goes, and can come back for tubs.
  { name: 'onboarding-web-switch', mode: 'web-relay', hash: '#/welcome/3', ready: '.web-step .tunnel-row', then: async (p) => {
    await p.locator('.web-choice').first().click();
    await p.waitForSelector('.relay-extra .switch:not(:checked)');
  } },
  { name: 'onboarding-web-lan', mode: 'web-lan', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.lan-only');
  } },
  // Agreed, but no account connected yet, so no beta: LAN only, with no word of tubs.dev.
  { name: 'onboarding-web-account', mode: 'web-account', hash: '#/welcome/3', ready: '.web-choice', then: async (p) => {
    await p.locator('.web-choice').nth(1).click();
    await p.waitForSelector('.lan-only');
    if (await p.locator('.web-step :text("tubs.dev")').count()) throw new Error('tubs.dev shows outside the beta');
  } },
  { name: 'onboarding-web-relay', mode: 'web-relay', hash: '#/welcome/3', ready: '.web-step .tunnel-row' },
  { name: 'onboarding-signin', mode: 'fresh', hash: '#/welcome/4', ready: '.wizard .auth-prov' },
  { name: 'onboarding-github', mode: 'fresh', hash: '#/welcome/5', ready: '.wizard .gh-start .btn-github' },
  { name: 'onboarding-github-token', mode: 'fresh', hash: '#/welcome/5', ready: '.wizard .gh-start', then: (p) => p.locator('.gh-alt > summary').click() },
  { name: 'onboarding-github-wait', mode: 'github-wait', hash: '#/welcome/5', ready: '.wizard .device-code' },
  { name: 'onboarding-github-done', hash: '#/welcome/5', ready: '.wizard .gh-done' },
  { name: 'onboarding-rules', mode: 'fresh', hash: '#/welcome/6', ready: '.wizard .rules .rule' },
  { name: 'onboarding-agents', mode: 'fresh', hash: '#/welcome/7', ready: '.wizard .agent-host' },
  { name: 'onboarding-agents-host', mode: 'agent-host', loopbackOnly: true, hash: '#/welcome/7', ready: '.host-review' },
  { name: 'onboarding-agents-host-review', mode: 'agent-host', loopbackOnly: true, hash: '#/welcome/7', ready: '.host-review', then: async p => {
    await p.locator('.host-ssh').click();
    await p.locator('.host-review').click();
    await p.waitForSelector('.host-approve');
  } },
  { name: 'onboarding-agents-host-full', mode: 'agent-host', loopbackOnly: true, hash: '#/welcome/7', ready: '.host-review', then: async p => {
    await reviewFullAccess(p);
  } },
  { name: 'settings-agents-host-ssh', mode: 'agent-host', loopbackOnly: true, hash: '#/settings/agents', ready: '.host-review', screenOnly: true, then: async p => {
    await p.locator('.host-ssh').click();
    await p.locator('.host-review').click();
    await p.locator('.host-approve').click();
    await p.waitForSelector('.host-revoke');
    await showHostPanel(p);
  } },
  { name: 'settings-agents-host', mode: 'agent-host', loopbackOnly: true, hash: '#/settings/agents', ready: '.host-review', screenOnly: true, then: async p => {
    await approveFullAccess(p);
    await showHostPanel(p);
  } },
  { name: 'settings-agents-host-downgraded', mode: 'agent-host', loopbackOnly: true, hash: '#/settings/agents', ready: '.host-review', screenOnly: true, then: async p => {
    await approveFullAccess(p);
    await p.locator('.host-sudo').click();
    await p.locator('.agent-host [role=status]', { hasText: 'SSH only' }).waitFor();
    await showHostPanel(p);
  } },
  { name: 'settings-agents-host-expired', mode: 'agent-host-expired', loopbackOnly: true, hash: '#/settings/agents', ready: '.host-review', screenOnly: true, then: showHostPanel },
  { name: 'settings-agents-host-revoked', mode: 'agent-host', loopbackOnly: true, hash: '#/settings/agents', ready: '.host-review', screenOnly: true, then: async p => {
    await approveFullAccess(p);
    await p.locator('.host-revoke').click();
    await p.waitForSelector('.host-revoked');
    await showHostPanel(p);
  } },
  // Fixed overview, including existing bookmarks to the old grid.
  { name: 'overview', hash: '#/', ready: '.stress-word' },
  { name: 'overview-history', hash: '#/standard', ready: '.stress-word', then: async p => {
    await p.click('[data-open="History"]');
    await p.waitForSelector('dialog .sys-line');
  } },
  { name: 'overview-help', hash: '#/', ready: '.stress-word', then: async p => { await p.click('[data-open="Stress-o-meter"]'); } },
  { name: 'overview-details', hash: '#/', ready: '.stress-word', then: async p => { await p.click('[data-open="Server"]'); } },
  { name: 'overview-memory', hash: '#/', ready: '.stress-word', then: async p => { await p.locator('.resource').nth(1).click(); } },
  { name: 'overview-idle', mode: 'empty', hash: '#/', ready: '.quick-tubs .btn' },
  { name: 'overview-healthy', mode: 'healthy', hash: '#/', ready: '.stress-word' },
  { name: 'overview-critical', mode: 'critical', hash: '#/', ready: '.stress-word' },
  { name: 'overview-unavailable', mode: 'no-stats', hash: '#/', ready: '.stress-word' },
  // The network center on this instance's mesh head, including external machines and a paused link.
  { name: 'network-nav', mode: 'mesh-own', hash: '#/', ready: '#network-center[href="#/mesh"]', screenOnly: true },
  { name: 'account-actions', mode: 'mesh-own', hash: '#/', ready: '.stress-word', screenOnly: true, then: async p => {
    await p.click('[data-nav=account]');
    await p.waitForSelector('#account-actions:popover-open');
  } },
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
    await p.getByRole('link', { name: 'Your account' }).waitFor();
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
  // Outside the beta, Settings is where the access code goes, with SbIS and nothing else from the beta.
  { name: 'settings-services-public', mode: 'public', hash: '#/settings/services', ready: '.beta-open', then: async (p) => {
    await p.waitForSelector('[data-section=services] .svc-footer .identity-card');
    await p.locator('.svc-included > summary').click();
    await p.waitForSelector('.svc-inc');
    if (await p.locator('.svc-inc').count() !== 2) throw new Error('Settings lists beta services outside the beta');
    if (await p.locator('h3.group-head', { hasText: 'MQTT and TURN' }).count()) throw new Error('MQTT and TURN show outside the beta');
  } },
  { name: 'settings-services-guide', hash: '#/settings/services', ready: '.svc-usage', then: async p => {
    await p.locator('.svc-usage > summary').click();
    await p.locator('.svc-usage .group-body').waitFor();
  } },
  { name: 'settings-services-beta', hash: '#/settings/services', ready: '.svc-footer .identity-card', then: async (p) => {
    await p.locator('.svc-included > summary').click();
    await p.waitForSelector('.svc-beta-head');
    if (await p.locator('.beta-code').count()) throw new Error('an account in the beta is asked for the code');
  } },
  // A public account can choose the hosted hub.
  { name: 'settings-mesh-public', mode: 'public', hash: '#/settings/mesh', ready: '.mesh-setup-open', screenOnly: true, then: async (p) => {
    await p.click('.mesh-setup-open');
    const kinds = await p.locator('.mesh-heads input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    if (!kinds.includes('shebang')) throw new Error('Public accounts need Shebang MESH');

  } },
  { name: 'settings-free-paths', mode: 'free-paths', hash: '#/settings/public', ready: '.prov.relay .tunnel-row' },
  { name: 'tub-free-paths', mode: 'free-paths', hash: '#/tub/notes/services', ready: '.svc', then: async p => {
    await p.locator('.svc-menu button').first().click();
    await p.locator('button.menu-item', { hasText: 'Put online' }).first().click();
    await p.waitForSelector('.chip-form:not([hidden])');
  } },
  // Web addresses outside the beta: free paths without Mobile connect.
  { name: 'settings-web-public', mode: 'public', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)', then: async (p) => {
    await p.waitForTimeout(300);
    await p.waitForSelector('.prov.relay');
    if (await p.locator('.mobile-switch').count()) throw new Error('Mobile connect shows outside the beta');
  } },
  // Analytics outside the beta: on this machine or off, no "By shebang".
  { name: 'settings-analytics-public', mode: 'public', hash: '#/settings/analytics', ready: '.an-modes', then: async (p) => {
    if (await p.locator('.an-modes input[value="shebang"]').count()) throw new Error('By shebang shows outside the beta');
  } },
  // Tubs: a Media group (a folder of three), tubs core (tubd's containers and homepage), old-blog under Hidden.
  { name: 'tubs', hash: '#/tubs', ready: '.group-tile' },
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
  { name: 'tubs-group', hash: '#/tubs', ready: '.group-tile', screenOnly: true, then: async (p) => {
    await p.locator('.group-tile', { hasText: 'Media' }).locator('.group-open').click();
    await p.waitForSelector('dialog.folder-dialog .tile:not(.tile-skel)');
  } },
  { name: 'tubs-core', mode: 'mesh-own', hash: '#/tubs', ready: '.core-group .group-open', screenOnly: true, then: async (p) => {
    await p.locator('.core-group .group-open').click();
    await p.waitForSelector('dialog.folder-dialog .core-tile');
  } },
  { name: 'tubs-organize', hash: '#/tubs', ready: '.tile[data-tub="flashdeck"]', screenOnly: true, then: async (p) => {
    await p.locator('.tile[data-tub="flashdeck"] .menu .btn').click();
    await p.locator('.menu.open .menu-item', { hasText: 'Tags and group' }).click();
    await p.waitForSelector('dialog[open] .seg');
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
    await p.waitForSelector('.an-empty-tag');
  } },
  // notes answers only through someone else's proxy: no address of tubd's to count on.
  { name: 'tub-analytics-no-address', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty-tag');
  } },
  { name: 'tub-analytics-tub-off', hash: '#/tub/old-blog', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty');
  } },
  { name: 'tub-analytics-instance-off', mode: 'analytics-off', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty');
  } },
  { name: 'tub-analytics-down', mode: 'analytics-down', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-empty');
  } },
  // jellyfin's pages don't carry the tag: its visitors come from the requests tubd's Caddy saw.
  { name: 'tub-analytics-traffic', hash: '#/tub/jellyfin', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'analytics');
    await p.waitForSelector('.an-traffic .an-chart');
  } },
  { name: 'settings-analytics', hash: '#/settings/analytics', ready: '.an-tubs' },
  { name: 'settings-analytics-traffic-off', mode: 'traffic-off', hash: '#/settings/analytics', ready: '.an-tubs' },
  { name: 'settings-analytics-shebang', mode: 'analytics-shebang', hash: '#/settings/analytics', ready: '.an-tubs' },
  // Settings › Mesh: where the mesh lives. On shebang's hub; this instance as its own head, with its codes,
  // networks and rules; choosing to run one (the form); a join code made, shown once; and another instance's head.
  { name: 'settings-mesh', hash: '#/settings/mesh', ready: '.mesh-current' },
  { name: 'settings-mesh-off', mode: 'mesh-off', hash: '#/settings/mesh', ready: '.mesh-setup-open' },
  { name: 'settings-mesh-setup', mode: 'mesh-off', hash: '#/settings/mesh', ready: '.mesh-setup-open', screenOnly: true, then: async p => {
    await p.click('.mesh-setup-open');
  } },
  { name: 'settings-mesh-remote', mode: 'mesh-off', hash: '#/settings/mesh', ready: '.mesh-setup-open', screenOnly: true, then: async p => {
    await p.click('.mesh-setup-open');
    await p.locator('.mesh-heads .seg-opt').last().click();
    await p.waitForSelector('.mesh-head-form .field');
  } },
  { name: 'settings-mesh-fleet', mode: 'mesh-fleet', hash: '#/settings/mesh', ready: '.mesh-current' },
  { name: 'settings-mesh-automatic', mode: 'mesh-fleet', hash: '#/settings/mesh', ready: '.mesh-configure', screenOnly: true, then: async p => {
    await p.click('.mesh-configure');
    await p.locator('.mesh-setup .mesh-heads').waitFor();
  } },
  { name: 'settings-mesh-own', mode: 'mesh-own', hash: '#/settings/mesh', ready: '.mesh-capacity' },
  { name: 'settings-mesh-own-choose', mode: 'mesh-own', hash: '#/settings/mesh', ready: '.mesh-configure', screenOnly: true, then: async p => {
    await p.click('.mesh-configure');
    await p.waitForSelector('.mesh-head-form .field');
  } },
  { name: 'settings-mesh-disable', mode: 'mesh-own', hash: '#/settings/mesh', ready: '.mesh-current', screenOnly: true, then: async p => {
    await p.click('.mesh-settings .switch');
    await p.waitForSelector('dialog.confirm-dialog');
  } },
  { name: 'settings-mesh-join', mode: 'mesh-join', hash: '#/settings/mesh', ready: '.mesh-current' },
  { name: 'settings-analytics-leave-shebang', mode: 'analytics-shebang', hash: '#/settings/analytics', ready: '.an-tubs', screenOnly: true, then: async (p) => {
    await p.locator('.an-modes .seg-opt', { hasText: 'On this machine' }).click();
    await p.waitForSelector('dialog[open]');
  } },
  { name: 'tub-metrics', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'metrics');
    await p.waitForSelector('.mx-grid .sys-line');
  } },
  { name: 'tub-metrics-week-unlimited', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'metrics');
    await p.waitForSelector('.mx-grid .sys-line');
    await p.locator('.mx-ranges .seg-opt', { hasText: '7 days' }).click();
    await p.waitForTimeout(400);
  } },
  { name: 'metrics', hash: '#/metrics', ready: '.mx-grid .sys-line' },
  { name: 'tub-limits', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'limits');
    await p.waitForSelector('.limit-meter');
  } },
  { name: 'tub-limits-fair', hash: '#/tub/jellyfin', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'limits');
    await p.waitForSelector('.limit-meter');
  } },
  { name: 'tub-limits-unsupported', mode: 'no-limits', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'limits');
    await p.waitForSelector('.limits-form .notice');
  } },
  // Disks: notes on a sparse disk of its own; beadreader in a plain folder, offered one; the move in progress; btrfs.
  { name: 'tub-disk', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.waitForSelector('.disk-kv');
  } },
  { name: 'tub-disk-folder', hash: '#/tub/beadreader', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.waitForSelector('.disk-actions');
  } },
  { name: 'tub-disk-moving', hash: '#/tub/beadreader', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.route('**/v1/tubs/*/disk', async (route) => {
      if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.disk-actions .btn').click();
    await p.locator('dialog[open] .btn-primary').click();
    await p.waitForSelector('.disk-body .pending');
  } },
  { name: 'tub-disk-btrfs', mode: 'btrfs', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'disk');
    await p.waitForSelector('.disk-kv');
  } },
  { name: 'settings-disks', hash: '#/settings/disks', ready: '.disks-body .switch' },
  { name: 'settings-keys', hash: '#/settings/keys', ready: '.key-row' },
  // Add the waiting key's name filled in, the value next.
  { name: 'settings-keys-give', hash: '#/settings/keys', ready: '.key-row.wanted', then: async (p) => {
    await p.locator('.key-row.wanted .btn').click();
    await p.waitForFunction(() => (document.querySelector('dialog .keys-form input') as HTMLInputElement | null)?.value === 'STRIPE_SECRET_KEY');
  } },
  { name: 'settings-disks-unavailable', mode: 'no-disks', hash: '#/settings/disks', ready: '.disks-body .switch' },
  // The console: the boot log since the tub started, and a terminal on a service.
  { name: 'tub-console', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'console');
    await p.waitForSelector('.boot-log .boot-line');
  } },
  { name: 'tub-terminal', hash: '#/tub/notes/services', ready: '.svc', screenOnly: true, then: async (p) => {
    await p.locator('.svc', { hasText: 'web' }).first().locator('.svc-term').click();
    await p.waitForSelector('.term-status .state[data-tone="ok"]', { timeout: 15_000 });
    await p.keyboard.type('ls -la');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(400);
  } },
  // Pressed, not yet connected: it says what it is doing, not a blank box.
  { name: 'tub-terminal-connecting', hash: '#/tub/notes/services', ready: '.svc', screenOnly: true, then: async (p) => {
    await p.route('**/vendor/xterm/xterm.mjs', async (route) => {
      await new Promise((r) => setTimeout(r, 30_000));
      await route.continue().catch(() => undefined);
    });
    await p.locator('.svc', { hasText: 'web' }).first().locator('.svc-term').click();
    await p.waitForSelector('.term-veil .pending');
  } },
  { name: 'tub-terminal-refused', mode: 'term-fail', hash: '#/tub/notes/services', ready: '.svc', screenOnly: true, then: async (p) => {
    await p.locator('.svc', { hasText: 'web' }).first().locator('.svc-term').click();
    await p.waitForSelector('.term-fail');
  } },
  // One of tubd's own containers, from tubs core.
  { name: 'core', hash: '#/core/tubd-edge-cb17af', ready: '.logs' },
  { name: 'tub', hash: '#/tub/flashdeck', ready: '.glance-svcs li' },
  { name: 'tub-traffic-point', hash: '#/tub/flashdeck', ready: '.traffic-point', then: async p => {
    await p.locator('.traffic-point').nth(2).focus();
    await p.waitForSelector('.traffic-point[data-selected]');
  } },
  { name: 'tub-uncapped', hash: '#/tub/jellyfin', ready: '.capacity-row' },
  { name: 'tub-traffic-unavailable', mode: 'analytics-down', hash: '#/tub/notes', ready: '.traffic-empty' },
  // A tub's own widgets: on its At a glance, and a page it made.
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
    await p.locator('.sec:not([hidden]) .tubpage-head').getByRole('button', { name: 'Customize' }).click();
    await p.waitForSelector('.wgrid.editing .wcell-del');
  } },
  { name: 'tub-services', hash: '#/tub/chiambucket-archive/services', ready: '.svc' },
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
  {
    name: 'tub-history',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'history');
      await p.waitForSelector('.version.current');
    },
  },
  {
    name: 'tub-history-failed',
    hash: '#/tub/beadreader',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'history');
      await p.waitForSelector('.source-error');
    },
  },
  {
    name: 'tub-revert',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    screenOnly: true,
    then: async (p) => {
      await openSection(p, 'history');
      await p.locator('.version:not(.current) .btn').first().click();
      await p.waitForSelector('dialog[open]');
    },
  },
  {
    name: 'tub-connect-repo',
    hash: '#/tub/flashdeck',
    ready: '.sec-stage',
    screenOnly: true,
    then: async (p) => {
      await openSection(p, 'history');
      await p.locator('.source-card .btn', { hasText: 'Connect a repository' }).click();
      await p.waitForSelector('dialog[open] select');
    },
  },
  // How a tub deploys from GitHub: by itself or by hand, going back on failure, the build pack.
  { name: 'tub-build-settings', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'history');
    await p.locator('.source-card .menu > button').click();
    await p.locator('.menu.open .menu-item', { hasText: 'How it deploys' }).click();
    await p.waitForSelector('dialog[open] .build-form');
  } },
  // Previews on, and how each new one is filled with data.
  { name: 'tub-previews-fill', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'deploys');
    await p.waitForSelector('.preview-list');
    await p.locator('.previews-head .btn', { hasText: 'Fill' }).click();
    await p.waitForSelector('dialog[open] .seed-fields');
  } },
  { name: 'settings-alerts', hash: '#/settings/alerts', ready: '.channel' },
  { name: 'settings-offsite', hash: '#/settings/offsite', ready: '.offsite-open' },
  // Templates: the catalogue, narrowed by a search, and one opened to deploy.
  { name: 'templates', hash: '#/templates', ready: '.tpl-card' },
  { name: 'templates-search', hash: '#/templates', ready: '.tpl-card', screenOnly: true, then: async (p) => {
    await p.fill('.tpl-tools input', 'rss');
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
  { name: 'settings-convert', mode: 'shebang-owner', hash: '#/settings/account', ready: '[data-section=account] .btn-danger', screenOnly: true, then: async p => {
    await p.locator('[data-section=account] .btn-danger').click();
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
  { name: 'settings-agents-setup', hash: '#/settings/agents', ready: '.agent-setup', screenOnly: true, then: async p => {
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
  { name: 'settings-alerts-webhook', hash: '#/settings/alerts', ready: '.add-channel', screenOnly: true, then: async p => {
    await p.locator('.add-channel').click();
    await p.waitForSelector('dialog .channel-add');
  } },
  { name: 'settings-alerts-options', hash: '#/settings/alerts', ready: '.event-group:first-child summary', screenOnly: true, then: async p => {
    await p.locator('.event-group:first-child summary').click();
    await p.waitForSelector('.event-group[open] label');
  } },
  { name: 'settings-alerts-detail', hash: '#/settings/alerts', ready: '.alert-feed details:first-of-type summary', screenOnly: true, then: async p => {
    await p.locator('.alert-feed details:first-of-type summary').click();
    await p.waitForSelector('.alert-feed details[open] p');
  } },
  { name: 'settings-about', hash: '#/settings/about', ready: '.instance-edit .sailor' },
  { name: 'settings-about-custom', mode: 'instance-image', hash: '#/settings/about', ready: '.instance-edit img[src="/favicon.svg"]' },
  { name: 'settings-about-icon', hash: '#/settings/about', ready: '.instance-edit', screenOnly: true, then: async p => {
    await p.click('.instance-edit');
    await p.click('.icon-dialog [role=option][aria-label=rocket]');
    await p.click('.icon-dialog [aria-label="Colour #3ddc97"]');
  } },
  { name: 'settings-design', hash: '#/settings/design', ready: '.design-card .btn' },
  { name: 'settings-keys-empty', mode: 'keys-empty', hash: '#/settings/keys', ready: '.key-add' },
  { name: 'settings-offsite-empty', mode: 'offsite-empty', hash: '#/settings/offsite', ready: '.offsite-open' },
  { name: 'settings-shebang-manage', mode: 'shebang-owner', hash: '#/settings/account', ready: '.account-photo', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Manage account' }).click();
    await p.frameLocator('.account-panel iframe').getByText('Delete account').waitFor();
  } },
  { name: 'settings-shebang-fallback', mode: 'shebang-owner-fallback', hash: '#/settings/account', ready: '.account-portrait', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Manage account' }).click();
    await p.getByText('Delete account on Shebang').waitFor();
  } },
  { name: 'settings-shebang-owner', mode: 'shebang-owner', hash: '#/settings/account', ready: 'details[open] .linked' },
  { name: 'settings-advanced', hash: '#/settings/signin', ready: '.auth-prov', screenOnly: true, then: async p => {
    await p.waitForTimeout(350);
    const menu = p.locator('.secnav-toggle');
    if (await menu.isVisible()) await menu.click();
    await p.locator('.secnav .adv-toggle').click();
    await p.waitForSelector('.secnav-item[data-section="about"]');
  } },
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
  // The one confirmation dialog, here before removing a webhook.
  { name: 'confirm-dialog', hash: '#/settings/alerts', ready: '.channel', screenOnly: true, then: async (p) => {
    await p.locator('.channel').first().locator('button').last().click();
    await p.waitForSelector('dialog.confirm-dialog');
  } },
  // Environment: values hidden, a needed key empty and marked.
  { name: 'tub-env', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'env');
    await p.waitForSelector('.env-row');
  } },
  // Values shown, one changed, one removed and one added: the unsaved bar.
  // Leaving with changes not saved: asked first, it stays on Cancel and goes on Leave.
  { name: 'leave-unsaved', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'env');
    await p.locator('.env-head .btn').click();
    await p.waitForSelector('.env-row input.env-value');
    await p.locator('.env-row input.env-value').nth(2).fill('smtp.fastmail.com');
    await p.waitForSelector('.savebar:not([hidden])');
    await p.evaluate(() => (location.hash = '#/settings'));
    await p.waitForSelector('dialog.confirm-dialog');
    if (await p.evaluate(() => location.hash) !== '#/tub/notes/env') throw new Error(`asking, it should stay: ${await p.evaluate(() => location.hash)}`);
    await p.locator('dialog.confirm-dialog button', { hasText: 'Cancel' }).click();
    await p.waitForSelector('dialog.confirm-dialog', { state: 'detached' });
    if (!(await p.locator('.savebar:not([hidden])').count())) throw new Error('Cancel lost the edit');
    await p.evaluate(() => (location.hash = '#/settings'));
    await p.waitForSelector('dialog.confirm-dialog');
  } },
  { name: 'leave-unsaved-go', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'env');
    await p.locator('.env-head .btn').click();
    await p.waitForSelector('.env-row input.env-value');
    await p.locator('.env-row input.env-value').nth(2).fill('smtp.fastmail.com');
    await p.waitForSelector('.savebar:not([hidden])');
    await p.evaluate(() => (location.hash = '#/settings'));
    await p.locator('dialog.confirm-dialog button', { hasText: 'Leave without saving' }).click();
    await p.waitForFunction(() => location.hash === '#/settings' && !!document.querySelector('.secnav'));
  } },
  { name: 'tub-env-edit', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'env');
    await p.locator('.env-head .btn').click();
    await p.waitForSelector('.env-row input.env-value');
    await p.locator('.env-row input.env-value').nth(2).fill('smtp.fastmail.com');
    await p.locator('.env-row').nth(3).locator('.env-actions button').last().click();
    await p.locator('.env-add input').first().fill('MAX_UPLOAD_MB');
    await p.locator('.env-add input').nth(1).fill('50');
    await p.locator('.env-add button').click();
    await p.waitForSelector('.savebar:not([hidden])');
  } },
  { name: 'tub-tasks', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'tasks');
    await p.waitForSelector('.task');
    await p.locator('.task-run-list summary').nth(1).click();
  } },
  { name: 'tub-tasks-empty', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'tasks');
    await p.waitForSelector('.tasks-empty');
  } },
  { name: 'tub-deploys', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'deploys');
    await p.waitForSelector('.deploy');
    await p.waitForSelector('.preview-list');
  } },
  { name: 'tub-deploy-log', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await openSection(p, 'deploys');
    await p.locator('.deploy-open').first().click();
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
  { name: 'tub-mesh-settings', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', then: async p => {
    await openSection(p, 'mesh');
    await p.waitForSelector('.tub-peer');
  } },
  { name: 'tub-mesh-vlan', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', then: async p => {
    await openSection(p, 'mesh');
    await p.waitForSelector('.tub-peer');
    await p.click('.tub-network .endpoint-trigger');
  } },
  { name: 'tub-mesh-connection', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openSection(p, 'mesh');
    await p.waitForSelector('.tub-peer');
    await p.click('.tub-peer');
    await p.frameLocator('.tub-connection-dialog iframe').locator('.cable-pair').waitFor();
  } },
  { name: 'tub-mesh-unplug-link', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openSection(p, 'mesh');
    await p.click('.tub-peer');
    const frame = p.frameLocator('.tub-connection-dialog iframe');
    await frame.locator('.cable-unplug').click();
    await frame.locator('dialog[open] .link-break').waitFor();
  } },
  { name: 'tub-mesh-unplug-device', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openSection(p, 'mesh');
    await p.click('.tub-net-head .btn');
    await p.waitForSelector('.confirm-dialog .link-break');
  } },
  { name: 'tub-tools', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await p.waitForTimeout(350); // Let the page entrance settle before clicking the navigation.
    const toggle = p.locator('.secnav-toggle');
    if (await toggle.isVisible()) await toggle.click();
    await p.locator('.secnav .adv-toggle').click();
    await p.waitForSelector('.section-tools .secnav-item[data-section=mesh]');
  } },
  { name: 'tub-mesh-connect', mode: 'mesh-own', hash: '#/tub/notes', ready: '.sec-stage', screenOnly: true, then: async p => {
    await openSection(p, 'mesh');
    await p.waitForSelector('.tub-peer');
    await p.click('.tub-connect');
    await p.frameLocator('.tub-connection-dialog iframe').locator('.direction-row').waitFor();
  } },
  {
    name: 'tub-mesh',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'mesh');
      await p.waitForSelector('.mesh-at');
    },
  },
  {
    name: 'tub-mesh-joining',
    hash: '#/tub/beadreader',
    ready: '.sec-stage',
    then: async (p) => {
      await openSection(p, 'mesh');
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
      await openSection(p, 'snapshots');
      await p.locator('.snap-head .btn', { hasText: 'Retention' }).click();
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
  // Activity is in the sidebar: on a phone, its sheet opens first.
  { name: 'activity', hash: '#/tubs', ready: '.tile', then: async (p) => {
    const open = p.locator('#side-open');
    if (await open.isVisible()) {
      await open.click();
      await p.waitForSelector('body.side-open #receipts');
    }
    await p.locator('#receipts').click();
  } },
  // The mesh off for the instance: a tub's Mesh says where to switch it on.
  { name: 'tub-mesh-off', mode: 'mesh-off', hash: '#/tub/notes', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'mesh');
    await p.waitForSelector('.mesh-fold .fold-body a');
  } },
  // Just joined, not yet seen online: Connecting…, not Offline.
  { name: 'tub-mesh-connecting', mode: 'mesh-sync', hash: '#/tub/flashdeck', ready: '.sec-stage', then: async (p) => {
    await openSection(p, 'mesh');
    await p.waitForSelector('.mesh-wait .pending');
  } },
  { name: 'settings-mesh-sync', mode: 'mesh-sync', hash: '#/settings/mesh', ready: '.mesh-sync .pending' },
  {
    name: 'tub-export',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await p.getByRole('button', { name: 'More' }).first().click();
      await p.locator('.menu.open .menu-item', { hasText: 'Export' }).click();
      await p.waitForSelector('dialog[open] .kinds');
    },
  },
  {
    name: 'tub-export-template',
    hash: '#/tub/notes',
    ready: '.sec-stage',
    then: async (p) => {
      await p.getByRole('button', { name: 'More' }).first().click();
      await p.locator('.menu.open .menu-item', { hasText: 'Export' }).click();
      await p.locator('dialog[open] .kind', { hasText: 'Template' }).click();
    },
  },
  { name: 'settings', hash: '#/settings', ready: 'details.fold' },
  { name: 'settings-web', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)' },
  { name: 'settings-web-connecting', mode: 'connecting', hash: '#/settings/public', ready: '.skeleton:not(.loading-row)' },
  { name: 'settings-web-proxy-error', mode: 'proxy-error', hash: '#/settings/public', ready: '.proxy-logo' },
  {
    name: 'settings-web-proxy-add',
    hash: '#/settings/public',
    ready: '.proxy-logo',
    then: async (p) => {
      await p.locator('.prov', { hasText: 'Reverse proxies' }).getByRole('button', { name: 'Add another domain' }).click();
      await p.locator('.kind', { hasText: 'Caddy' }).first().click();
      await p.locator('.prov', { hasText: 'Reverse proxies' }).locator('.tunnel-add form').scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'settings-web-proxy-check',
    hash: '#/settings/public',
    ready: '.proxy-logo',
    then: async (p) => {
      await p.getByRole('button', { name: 'Check its addresses' }).first().click();
      await p.waitForSelector('.proxy-checks');
      await p.locator('.proxy-checks').first().scrollIntoViewIfNeeded();
    },
  },
  {
    name: 'settings-web-proxy-config',
    hash: '#/settings/public',
    ready: '.proxy-logo',
    then: async (p) => {
      const row = p.locator('.tunnel-row', { hasText: 'home.lan.example' });
      await row.locator('summary').click();
      await row.getByRole('button', { name: 'See the configuration' }).click();
      await p.waitForSelector('dialog[open] .code-block');
    },
  },
  { name: 'settings-web-private', mode: 'dash-private', hash: '#/settings/public', ready: '.dash-row' },
  // Making the dashboard private from the address the page came through asks first, since it locks the owner out of that page.
  { name: 'settings-web-private-confirm', hash: '#/settings/public', ready: '.tunnel-row:not(.loading-row)', screenOnly: true, then: async (p) => {
    await p.route('**/v1/tunnel', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.dashboardAddress = { ...body.dashboardAddress, host: new URL(p.url()).hostname, public: true, state: 'reserved' };
      await route.fulfill({ response: res, json: body });
    });
    await p.reload();
    await p.waitForSelector('.dash-row .switch:checked');
    await p.locator('.dash-row .switch').click();
    await p.waitForSelector('dialog[open]:has-text("Close the address you are using?")');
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
    await row.getByRole('button', { name: 'Make main' }).click();
    await p.waitForSelector('dialog[open]:has-text("Make shebang.pro the main domain?")');
  } },
  { name: 'settings-web-taken', mode: 'dash-taken', hash: '#/settings/public', ready: '.dash-taken' },
  {
    name: 'settings-web-dash-note',
    hash: '#/settings/public',
    ready: '.dash-row',
    screenOnly: true,
    then: async (p) => {
      const label = p.locator('.dash-label');
      await label.scrollIntoViewIfNeeded();
      if ((p.viewportSize()?.width ?? 1000) < 600) await label.tap();
      else {
        // From outside it, so the pointer enters it.
        await p.mouse.move(1, 1);
        await label.hover({ position: { x: 20, y: 10 } });
      }
      await p.waitForSelector('#pop:popover-open');
    },
  },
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
  { name: 'settings-rules', hash: '#/settings/rules', ready: '.rules-card .rules-own .rule' },
  { name: 'settings-agents', hash: '#/settings/agents', ready: '.agent-list .agent-row' },
  { name: 'settings-agents-ask', mode: 'agent-ask', hash: '#/settings/agents', ready: '.agent-list .agent-row.waiting' },
  { name: 'settings-agents-full', mode: 'access-full', hash: '#/settings/agents', ready: '.agent-list .agent-row' },
  {
    name: 'settings-agents-change',
    hash: '#/settings/agents',
    ready: '.agent-list .agent-row',
    then: async (p) => {
      await p.locator('.agent-row', { hasText: 'claude@braven-agents' }).getByRole('button', { name: 'Change' }).click();
      await p.waitForSelector('dialog[open] .grant-picker');
    },
  },
  { name: 'agent-approve', mode: 'agent-wait', hash: '#/approve/KTRW-7XQM', ready: '.approve-card .device-code' },
  { name: 'agent-approve-expired', hash: '#/approve/ABCD-EFGH', ready: '.approve-card' },
  { name: 'agent-waiting-bar', mode: 'agent-wait', hash: '#/', ready: '.agent-bar:not([hidden])' },
  { name: 'settings-signin', hash: '#/settings/signin', ready: '.auth-prov' },
  { name: 'settings-signin-no-services', mode: 'no-services', hash: '#/settings/signin', ready: '.auth-prov.blocked' },
  {
    name: 'settings-signin-sherlock-note',
    hash: '#/settings/signin',
    ready: '.auth-prov',
    screenOnly: true,
    then: async (p) => {
      const name = p.locator('.auth-prov').first().locator('.prov-name');
      // Hover with a mouse; a phone taps.
      if ((p.viewportSize()?.width ?? 1000) < 600) await name.tap();
      else await name.hover();
      await p.waitForSelector('#pop:popover-open');
    },
  },
  { name: 'settings-services', hash: '#/settings/services', ready: 'h3.group-head:has-text("What your account allows")' },
  { name: 'settings-desktop', mode: 'desktop-owner', hash: '#/settings/account', ready: 'details[open] .identity-card' },
  { name: 'settings-desktop-password', mode: 'desktop-owner', hash: '#/settings/account', ready: 'details[open] .identity-card', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Switch to a password' }).click();
    await p.waitForSelector('dialog[open] .setup-fields');
  } },
  { name: 'settings-services-connected', mode: 'connect-show', hash: '#/settings/services', ready: '[data-section=services] .fold-title input', then: async p => {
    await p.locator('[data-section=services] .fold-title input').click();
    await p.locator('a.review-connect').waitFor();
  } },
  // In Desktop, the selected machine shares Fleet's access controls.
  { name: 'settings-workspace', mode: 'workspace', hash: '#/settings/connect', ready: '.connect-rows [data-open-connect]' },
  { name: 'settings-workspace-linked', mode: 'workspace-linked', hash: '#/settings/connect', ready: '.connect-rows [data-open-connect]' },
  { name: 'settings-connect', mode: 'connect-off', hash: '#/settings/connect', ready: '.connect-rows .btn-primary' },
  { name: 'settings-connect-role', mode: 'connect-off', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Choose role' }).click();
    await p.locator('.setup-dialog .fleet-roles').waitFor();
  } },
  { name: 'settings-connect-join', mode: 'connect-off', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Join a leader' }).click();
    await p.locator('.setup-dialog input').first().waitFor();
  } },
  { name: 'settings-connect-leader', mode: 'fleet-host', hash: '#/settings/connect', ready: '.leader-controls', then: async p => {
    await p.locator('.leader-controls summary').click();
    await p.locator('.leader-controls details .identity-card').first().waitFor();
  } },
  { name: 'settings-connect-invite', mode: 'fleet-host', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Invite a device' }).click();
    await p.locator('.setup-dialog input').first().waitFor();
  } },
  { name: 'settings-connect-invitation', mode: 'fleet-host', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Invite a device' }).click();
    await p.getByRole('button', { name: 'Create invitation' }).click();
    await p.getByRole('button', { name: 'Copy invitation' }).waitFor();
  } },
  { name: 'settings-connect-host-mesh', mode: 'fleet-capable', hash: '#/settings/connect', ready: '.leader-controls' },
  { name: 'settings-connect-start-head', mode: 'fleet-capable', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Host Mesh' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-use-mesh', mode: 'fleet-use', hash: '#/settings/connect', ready: '.leader-controls' },
  { name: 'settings-connect-mesh-confirm', mode: 'fleet-use', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Use Mesh' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-proxy', mode: 'fleet-proxy', hash: '#/settings/connect', ready: '.leader-apps', then: async p => {
    await p.locator('.leader-apps summary').click();
  } },
  { name: 'settings-connect-publish', mode: 'fleet-proxy', hash: '#/settings/connect', ready: '.leader-apps', screenOnly: true, then: async p => {
    await p.locator('.leader-apps summary').click();
    await p.getByRole('button', { name: 'Use leader · garden' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-remove', mode: 'fleet-host', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.locator('.leader-controls summary').click();
    await p.getByRole('button', { name: 'Disconnect kitchen' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-node', mode: 'fleet-joined', hash: '#/settings/connect', ready: '.leader-controls' },
  { name: 'settings-connect-backup', mode: 'fleet-backup', hash: '#/settings/connect', ready: '.leader-controls' },
  { name: 'settings-connect-conflict', mode: 'fleet-conflict', hash: '#/settings/connect', ready: '.leader-controls' },
  { name: 'settings-connect-leave', mode: 'fleet-joined', hash: '#/settings/connect', ready: '.leader-controls', screenOnly: true, then: async p => {
    await p.getByRole('button', { name: 'Leave direct fleet' }).click();
    await p.locator('dialog').waitFor();
  } },
  { name: 'settings-connect-terms', mode: 'connect-off', hash: '#/settings/connect', ready: '.connect-rows .linkish', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .linkish').click();
    await p.waitForSelector('dialog[open] .terms');
  } },
  { name: 'settings-connect-show', mode: 'connect-show', hash: '#/settings/connect', ready: '.connect-rows .switch' },
  { name: 'settings-connect-manage', mode: 'connect-manage', hash: '#/settings/connect', ready: '.connect-rows .switch:checked' },
  { name: 'settings-connect-starting', mode: 'connect-starting', hash: '#/settings/connect', ready: '.connect-rows .switch:checked' },
  { name: 'settings-connect-retiring', mode: 'connect-retiring', hash: '#/settings/connect', ready: '.connect-rows .identity-card' },
  { name: 'settings-connect-hide', mode: 'connect-manage', hash: '#/settings/connect', ready: '.connect-rows .switch', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .identity-card .btn').click();
    await p.waitForSelector('dialog[open] .link-break');
  } },
  { name: 'settings-connect-revoke', mode: 'connect-manage', hash: '#/settings/connect', ready: '.connect-rows .switch', screenOnly: true, then: async p => {
    await p.locator('.connect-rows .switch').click();
    await p.waitForSelector('dialog[open] .link-break');
  } },
  { name: 'settings-account', hash: '#/settings/account', ready: 'details[open] .linked' },
  // Deploy with a name already taken: the dialog says it replaces that tub's code.
  { name: 'deploy-existing-name', hash: '#/tubs', ready: '.tile', screenOnly: true, then: async (p) => {
    await p.locator('.page-head .btn', { hasText: 'Deploy' }).click();
    await p.locator('dialog[open] input[pattern]').fill('notes');
    await p.waitForSelector('dialog[open] .deploy-replaces:not([hidden])');
  } },
  { name: 'tub-limits-adjusted', hash: '#/tub/flashdeck/limits', ready: '.limit-caps .tide-slider', then: async (p) => {
    await p.locator('.limit-caps input[name="memory"]').fill('1.5G');
  } },
  // Unsaved limits: the sidebar says so, and Save becomes the primary action.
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
  { name: 'tubs-table', hash: '#/tubs', ready: '.tile', then: async (p) => {
    await p.locator('.view-opt[data-view="table"]').click();
    await p.waitForSelector('.tub-table tbody tr');
  } },
  { name: 'side-advanced', hash: '#/tub/flashdeck', ready: '.sec-stage', screenOnly: true, then: async (p) => {
    await p.waitForTimeout(350);
    const open = p.locator('.secnav-toggle');
    if (await open.isVisible()) await open.click();
    await p.locator('.secnav-list .adv-toggle').click();
    await p.waitForSelector('body.advanced .secnav-item[data-section="limits"]');
  } },
  // A project across instances: each instance a blob with its parts, joined by strands; the parts below with where each runs.
  { name: 'project', hash: '#/project/notes', ready: '.pmap-panel .pmap .pmap-part', then: async (p) => {
    if ((await p.locator('.project-parts tbody tr').count()) !== 4) throw new Error('four parts listed');
    if ((await p.locator('.pmap-panel .pmap-place').count()) !== 3) throw new Error('three instances drawn');
  } },
  // The Tubs page lists projects above the tubs.
  { name: 'tubs-projects', hash: '#/tubs', ready: '.projects .project-tile .pmap', screenOnly: true },
  // Off Advanced, a link into a section the menu leaves out still opens it, and the menu lists it while it shows.
  { name: 'tub-hidden-section', hash: '#/tub/flashdeck/limits', ready: '.sec[data-section="limits"]:not([hidden])', screenOnly: true, then: async (p) => {
    if (await p.locator('body.advanced').count()) throw new Error('Advanced is on by default');
    if (await p.locator('.secnav-item[data-section="mesh"]').isVisible()) throw new Error('Mesh is listed off Advanced');
  } },
  { name: 'settings-github', hash: '#/settings/github', ready: 'details[open] .linked' },
  { name: 'settings-github-off', mode: 'no-github', hash: '#/settings/github', ready: '.btn-github' },
  { name: 'settings-github-wait', mode: 'github-wait', hash: '#/settings/github', ready: '.device-code' },
  { name: 'settings-snapshot-limits', hash: '#/settings/snapshots', ready: 'details[open] .snapshot-facts', then: async (p) => {
    await p.locator('details[open] .btn', { hasText: 'Change' }).click();
    await p.waitForSelector('dialog[open] .snapshot-sliders');
  } },
  { name: 'settings-snapshots', hash: '#/settings/snapshots', ready: 'details[open] .snapshot-facts' },
];
