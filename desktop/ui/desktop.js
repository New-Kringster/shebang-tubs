import { onboarding, setupPages, lookClass } from './onboarding.js';
import { serviceTerms, termsVersion } from './assets/services-terms.js';
import { desktopTools } from './assets/desktop-tools.js';
import * as hostTerminal from './host.js';
import { liveScreens, bytes } from './live.js';
import { palette } from './palette.js';
import { readable } from './readings.js';
import { machineMark } from './marks.js';
import { settingsScreen } from './settings.js';
import { switcher } from './switcher.js';
const $ = (s) => document.querySelector(s);
const api = window.desktop;
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (name) => `<img class="icon" src="assets/${name}.svg" alt="">`;
const button = (key, label, img, style = '', id = '', context = '') => {
  const name = esc(context ? label + ' · ' + context : label);
  return `<button type="button" title="${name}" aria-label="${name}" class="btn ${style === 'icon' ? '' : style} ${style ? 'btn-' + style : ''}" data-key="${key}" data-id="${esc(id)}">${img ? icon(img) : ''}<span>${esc(label)}</span></button>`;
};
const primary = (key, label, img, id) => button(key, label, img, 'primary', id);
const submit = (label, disabled = false) => `<button class="btn btn-primary primary" ${disabled ? 'disabled' : ''}>${esc(label)}</button>`;
const choice = (key, title, text, img, style = '') => `<button class="choice${style ? ' ' + style : ''}" data-key="${key}">
  <span class="badge">${icon(img)}</span><span><b>${title}</b><small>${text}</small></span>${icon('chevron-right')}</button>`;
const heading = (title, actions = '') => `<header><h1>${title}</h1><div class="actions">${actions}</div></header>`;
const scene = `<div class="sea" aria-hidden="true"><div class="waves"></div><div class="sailor"></div><div class="water"></div><div class="kelp"></div><div class="bubbles"></div><div class="fan"></div></div>`;
let state,
  page = 'fleet',
  source = 'desktop',
  mode = 'local',
  target,
  targetFolder,
  deployment,
  linking,
  terminalId,
  terminalMode = 'host',
  services,
  loadingServices,
  terminalShown,
  withdrawn = false,
  accountMoved = false,
  destination,
  ready,
  timer,
  busy,
  pendingRedraw = false,
  signInFrom,
  resumeInputs,
  beforePair,
  openHere = true,
  resumeView, signingIn, openedFrom, cameFrom,
  accessId, access, accessFrom, accessTimer,
  sshDraft,
  defaultsDraft,
  projectDraft = '',
  commandCopied = false;
const machineDetails = new Set();
// The account's label when it has neither a name nor an email. In a sentence it reads better as "your shebang account".
const UNNAMED = 'Shebang account';
const accountWords = (unnamed, before = '') => !state.account || state.account === UNNAMED ? unnamed : before + esc(state.account);
const tabs = desktopTools.map(({ key, label, icon }) => [key, label, key === 'account' ? 'connect' : icon]);
let said;
function notice(text, error = false, key, id) {
  said = text && error ? [text, true, key, id] : undefined;
  const box = $('#notice');
  clearTimeout(timer);
  const invalid = document.querySelector('[aria-invalid][aria-describedby="notice"]');
  invalid?.removeAttribute('aria-invalid');
  invalid?.removeAttribute('aria-describedby');
  box.replaceChildren();
  box.className = error ? 'error' : '';
  box.hidden = !text;
  box.setAttribute('role', error ? 'alert' : 'status');
  document.body.append(box);
  if (!text) return;
  if (!error) {
    box.textContent = text;
    timer = setTimeout(() => (box.hidden = true), 3500);
    return;
  }
  const form = document.getElementById(key === 'save' ? 'defaults' : key);
  const machineId = page === 'fleet' && id ? id.split('/')[0] : '';
  const machine = machineId && [...document.querySelectorAll('[data-machine]')].find(m => m.dataset.machine === machineId);
  const source = actionButton(key, id) ?? (key === 'deploy' ? actionButton('review') : undefined);
  const region = machineId ? machine || $('main')
    : form?.matches('form') ? form : source?.closest('section.panel') || $('main .panel') || $('main');
  if (machineId && !machine) region.prepend(box);
  else region.append(box);
  box.innerHTML = `${icon('circle-alert')}<span>${esc(text)}</span><button type="button" aria-label="Dismiss message">${icon('x')}</button>`;
  const field = form?.querySelector('input:not([type=checkbox])');
  if (field && ['code', 'address', 'attach', 'device-profile', 'join-leader'].includes(key)) {
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', 'notice');
    field.focus();
    field.select();
  }
  box.querySelector('button').onclick = () => {
    notice('');
    (field || source || $('main')).focus();
    flushBackground();
  };
  box.scrollIntoView({ block: 'nearest' });
}

function actionButton(key, id = '') {
  return [...document.querySelectorAll('button[data-key]')].find(b =>
    b.dataset.key === key && (b.dataset.id || '') === id);
}

function confirmChange(dialog) {
  dialog.returnValue = 'stay';
  dialog.onclick = (e) => {
    if (e.target.dataset.answer) dialog.close(e.target.dataset.answer);
  };
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'end'), { once: true });
    dialog.showModal();
  });
}

const toggle = (key, checked, label) =>
  `<button type="button" class="switch" role="switch" aria-label="${esc(label)}" aria-checked="${!!checked}" data-key="${key}"><span></span></button>`;
const terms = `<button type="button" data-key="terms" class="terms-link">Shebang services terms</button>`;
function showTerms() {
  const dialog = $('#service-terms');
  dialog.querySelector('.terms-body').innerHTML = serviceTerms.map(([title, body, lead]) =>
    `<section><h3>${esc(title)}</h3>${lead ? '<p>' + esc(lead) + '</p>' : ''}
    ${Array.isArray(body) ? '<ul>' + body.map(t => '<li>' + esc(t) + '</li>').join('') + '</ul>' : '<p>' + esc(body) + '</p>'}</section>`
  ).join('');
  dialog.showModal();
  dialog.querySelector('.terms-body').scrollTop = 0;
}
function shareRoute(m, linked, broken = false) {
  const name = m?.here ? 'This computer' : m?.name;
  return `<div class="share-route">
    <span>${m ? machineMark(live.faces().get(m.id), 'big') : `<i>${icon('server')}</i>`}${esc(name)}</span>
    <div class="share-line ${broken ? 'broken' : linked ? 'linked' : ''}">${icon(broken || (linked ? 'cloud-check' : 'cloud'))}</div>
    <span><i>${icon('monitor')}</i>Fleet</span></div>`;
}
function confirmDisconnect(scope) {
  const m = state.machines.find(m => m.id === accessId);
  const hide = scope === 'hide';
  const dialog = $('#disconnect-fleet');
  $('#disconnect-title').textContent = hide ? 'Remove ' + m.name + ' from Fleet?' : 'Turn off remote control on ' + m.name + '?';
  $('#disconnect-route').innerHTML = shareRoute(m, false, hide ? 'unplug' : 'lock-keyhole');
  $('#disconnect-description').textContent = hide
    ? m.name + ' will leave your Shebang account and lose its shared connections. Its tubs will keep running.'
    : 'Remote sessions will close immediately. ' + m.name + ' will stay in Fleet and its tubs will keep running.';
  if (m?.gateway) $('#disconnect-description').textContent += ' You can ' + (hide ? 'link it again' : 'turn remote control back on') + ' only from ' + m.name + ' itself.';
  dialog.querySelector('[data-answer=end]').textContent = hide ? 'Remove from Fleet' : 'Turn off';
  return confirmChange(dialog);
}

const logo = '<span class="wordmark"><span class="logo">tub<i>s</i></span><span>Desktop</span></span>';
let setup = {};
const setupScreen = () => onboarding({ icon, esc, button, primary, submit, logo, scene, terms, choice, state, setup })[page]();
const deviceBadge = (profile, fallback) => lookClass(profile)
  ? '<span aria-hidden="true" class="badge device-look ' + lookClass(profile) + '"></span>'
  : '<span class="badge">' + icon(fallback) + '</span>';
const machineBadge = m => machineMark(live.faces().get(m.id), 'badge');

const live = liveScreens({ api, esc, icon, button, primary, getState: () => state, act: (...args) => act(...args), controlNote: () => controlNote(), connectionNote: () => connectionNote() });
const nativePages = new Set(['overview', 'tubs', 'app', 'settings']);
const settings = settingsScreen({ api, esc, icon, button, live, getState: () => state, accept: next => accept(next, true), isShown: () => page === 'settings' });
// The page of a machine's own dashboard, only while it is on screen.
const embedded = () => page === 'dashboard' ? state.dashboard : undefined;
// What the switcher names: the machine whose page or terminal is on screen,
// and otherwise the one a person picked.
const viewing = () => page === 'dashboard' && state.dashboard?.id || ['terminal', 'host'].includes(page) && terminalId || live.scope;
const switching = switcher({ api, esc, icon, live, getState: () => state, viewing, embedded });
const findAnything = palette({ esc, icon, getState: () => state, faces: () => live.faces(), tools: desktopTools, choose: (key, id) => void act(key, id) });

// Machine sections and Desktop tools live in the same rail. Labels,
// icons and actions are local, including when viewing a remote machine.
const sections = [
  ['overview', 'Overview', 'compass'],
  ['tubs', 'Tubs', 'layout-grid'],
  ['cdn', 'CDN', 'globe', 'CDN & Functions'],
  ['mesh', 'Network', 'network', 'Network center'],
  ['settings', 'Settings', 'settings'],
];
const primaryKeys = ['overview', 'tubs', 'fleet', 'settings'];
const narrow = matchMedia('(max-width: 760px)');
let expanded = false;
function expandRail(value) {
  if (expanded === value) return;
  expanded = value;
  // The shell never accepts bounds supplied by the machine.
  void api.expandRail(value);
  drawFrame();
}
narrow.addEventListener('change', () => {
  expandRail(false);
  drawFrame();
});

function navigation() {
  const id = viewing(), machine = state.machines.find(m => m.id === id);
  const active = page === 'dashboard' ? embedded()?.navigation?.current : page === 'app' ? 'tubs' :
    page === 'host' ? 'terminal' : ['overview', 'tubs', 'settings', 'terminal', 'dev', 'defaults', 'account'].includes(page) ? page : 'fleet';
  const extra = key => !primaryKeys.includes(key);
  const item = ([key, title, img, label = title]) => {
    const native = ['overview', 'tubs', 'settings'].includes(key), own = ['cdn', 'mesh'].includes(key);
    return `<button type="button" class="nav-item${key === 'account' && state.account ? ' signed-in' : ''}${extra(key) ? ' secondary' : ''}"
      data-key="${native ? 'go-' + key : own ? 'section' : key}" data-id="${own ? esc(id + '/' + key) : ''}" data-nav="${key}" aria-label="${label}" title="${label}"
      ${key === active ? 'aria-current="page"' : ''}>${icon(img)}<span>${title}</span></button>`;
  };
  // A machine's network and CDN are pages of its own dashboard.
  const known = state.dashboard?.id === id ? state.dashboard.navigation?.keys ?? [] : [];
  const available = sections.filter(([key]) => !['cdn', 'mesh'].includes(key) || machine?.origin && (known.includes(key) || machine.direct && key === 'mesh'));
  const selected = [...available, ...tabs].find(([key]) => key === active && extra(key));
  const more = `<button type="button" class="nav-item more-tools" data-key="more-tools"
      aria-label="${expanded ? 'Show fewer tools' : selected ? selected[1] + ' · More tools' : 'More tools'}" aria-expanded="${expanded}"
      ${selected && narrow.matches && !expanded ? 'aria-current="page"' : ''}>
      ${icon(expanded ? 'chevron-down' : selected?.[2] || 'ellipsis')}<span>${expanded ? 'Less' : selected?.[1] || 'More'}</span>
      ${selected && !expanded ? icon('chevron-up') : ''}</button>`;
  return `<div class="rail combined${expanded ? ' expanded' : ''}">
      ${available.map(item).join('')}<span class="rail-break"></span>
      ${tabs.slice(0, 3).map(item).join('')}
      <span class="nav-spacer"></span>${tabs.slice(3).map(item).join('')}${more}
    </div>`;
}

function controls() {
  const shown = embedded(), { id, navigation: nav, failed, loading } = shown ?? {};
  const machine = state.machines.find(m => m.id === id);
  const signIn = machine?.owned && state.computer?.desktop && machine.status === 'Sign in' && !nav;
  const badge = nav?.unread ? `<span class="unread${nav.failed ? ' alert' : ''}">${nav.unread}</span>` : '';
  const tool = (key, title, img) => nav?.keys.includes(key) ?
    `<button class="tool" type="button" data-key="machine-${key}" title="${title}"
      aria-label="${title}${key === 'activity' && nav.unread ? ', ' + nav.unread + ' new' : ''}"
      ${key === 'owner' ? 'aria-haspopup="menu"' : 'aria-haspopup="dialog"'}
      ${key === 'search' ? 'aria-keyshortcuts="Control+K Meta+K"' : ''}${key === nav.current ? ' aria-current="page"' : ''}>
      ${icon(img)}${key === 'activity' ? badge : ''}</button>` : '';
  const find = `<button class="tool" type="button" data-key="find" title="Search" aria-label="Search" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">${icon('search')}</button>`;
  return `${switching.picker()}
    <div class="tools">
      ${!state.pairing && page !== 'nearby' ? nearbySlot() : ''}
      ${shown && machine?.owned && ['stopped', 'error'].includes(state.computer?.stage) ? button('fleet', 'Offline', 'cloud-off', 'small') : ''}
      ${signIn ? primary('resumeHere', 'Sign in', 'key-round') : ''}
      ${shown && cameFrom?.id === id ? button('back-app', 'Back to ' + cameFrom.name, 'arrow-left', 'small') : ''}
      ${shown && !loading && !failed && !nav && !signIn ? button('dashboard', 'Home', 'house', 'icon', id) : ''}
      ${shown ? tool('search', 'Search', 'search') + tool('activity', 'Activity', 'clock-3') + tool('owner', 'Account', 'user') : page === 'host' ? '' : find}
    </div>`;
}

// Marks are never saved, shared across machines or included in a fleet read.
const marks = new Map();
function drawMark(kind, pixels) {
  const slot = kind === 'owner' && $('#controls [data-key=machine-owner]');
  if (!slot) return;
  slot.querySelector('canvas')?.remove();
  if (!pixels) return;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = canvas.height = 64;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels), 64, 64), 0, 0);
  slot.append(canvas);
}
api.onMark(({ id, kind, pixels }) => {
  if (state?.dashboard?.id !== id || !state.dashboard.navigation) return;
  if (pixels) marks.set(kind, pixels);
  else marks.delete(kind);
  drawMark(kind, pixels);
});
let lastRail, lastBar, markId;
function drawFrame() {
  if (!state) return;
  const id = state.dashboard?.navigation && state.dashboard.id;
  if (id !== markId) marks.clear();
  markId = id;
  const inSetup = document.body.classList.contains('onboarding');
  const rail = navigation(), bar = inSetup ? '' : controls();
  const focus = document.activeElement;
  const restore = focus?.closest('#controls, nav.nav') && focus.dataset.key;
  document.body.classList.toggle('with-machine', !!bar);
  if (rail !== lastRail) {
    $('nav').innerHTML = rail;
    lastRail = rail;
  }
  if (bar !== lastBar) {
    $('#controls').hidden = !bar;
    $('#controls').innerHTML = bar;
    for (const [kind, pixels] of marks) drawMark(kind, pixels);
    lastBar = bar;
  }
  switching.refresh();
  if (restore && !focus.isConnected)
    document.querySelector(`:is(#controls, nav.nav) [data-key="${restore}"]`)?.focus({ preventScroll: true });
}
function nearbySlot() {
  return `<span id="nearby" aria-live="polite">${nearbyButton()}</span>`;
}

function dashboard() {
  const { id, failed, loading } = state.dashboard;
  if (failed)
    return `<section class="wizard panel"><h1>Can’t open dashboard</h1>
    <p>${state.machines.find(m => m.id === id)?.gateway ? 'Tubs can’t reach this machine right now. It keeps trying in the background.' : 'Check the address and connection. If you use SSH forwarding, keep it running.'}</p>
    <div class="actions">${primary('dashboard', 'Try again', 'refresh-cw', id)}${button('fleet', 'View machines', 'server')}</div></section>`;
  return loading ? '<p class="opening" role="status">Opening dashboard…</p>' : '';
}

function nearbyButton() {
  const count = state.hints?.length || 0;
  return count ? button('nearby', count + ' nearby', 'radio', 'nearby') : '';
}
function nearbyScreen() {
  const rows = state.hints.map(h => `<button class="choice" data-key="pair-hint" data-id="${esc(h.key)}">
    <span class="badge">${icon('server')}</span><span><b>${esc(h.address)}</b><small>Ready to pair</small></span>${icon('chevron-right')}</button>`).join('');
  return wizard('Nearby machines', rows
    ? `<p>Choose the address shown on your server.</p><div class="choices">${rows}</div>`
    : `<p role="status">No installers nearby. Leave the installer running to see it here.</p>`, 'return-pair');
}
function computerCard(hero = false) {
  const pc = state.computer;
  if (!pc || pc.stage === 'running' || state.machines.some(m => m.here && !m.owned)) return '';
  const existing = pc.existing && 'Open existing Tubs';
  const running = pc.stage === 'checking' || pc.stage === 'starting';
  const retry = pc.stage === 'error';
  const stopped = pc.stage === 'stopped';
  const title = running ? pc.title || 'Checking this computer…' : stopped ? state.machines.find(m => m.owned)?.name || 'This computer' :
    retry ? pc.title || 'Run Tubs here' : existing ? 'Tubs is already here' : pc.stage === 'incomplete' ? pc.title : hero ? 'Run Tubs on this computer' : 'This computer';
  const text = pc.description || (running ? 'Looking for a local Docker engine.' :
    existing ? 'Open your local dashboard with its existing settings and sign-in.' :
    stopped ? 'Dashboard stopped. Your tubs keep running.' :
    'Tubs uses your local Docker engine to run apps. They keep running when you close Desktop.');
  const start = primary('startHere', stopped ? 'Start dashboard' : pc.repair ? 'Restore dashboard' : pc.stage === 'incomplete' ? 'Continue' : 'Start Tubs', 'play');
  const actions = running ? `<span class="making" role="status">${icon('refresh-cw')}In progress</span>` : pc.restoreEngine ?
    primary('restore-engine', 'Set up Docker', 'download') : retry ? button('checkHere', 'Check again', 'refresh-cw') : existing ?
    primary('useExisting', existing, 'arrow-right') : start;
  const body = `<h2>${esc(title)}</h2><p>${esc(text)}</p>
    <div class="actions">${actions}${hero ? button('add', 'Add machine', 'plus', running ? 'quiet' : actions ? '' : 'primary') : ''}</div>
    ${existing ? `<details class="separate"><summary>Run a separate instance</summary>
      <small>Use Docker to run a new private dashboard. Your existing one stays running.</small>${start}</details>` : ''}`;
  return hero
    ? `<section class="panel hero computer" aria-live="polite"><div>${logo}${body}</div>${scene}</section>`
    : `<section class="panel computer inline-computer" aria-live="polite"><span class="badge">${icon('laptop')}</span><div>${body}</div></section>`;
}
const offlineMessage = 'Can’t reach Shebang Connect. Tubs will keep trying.';
const retryDashboard = () => button(state.account ? 'discover' : 'refresh', 'Retry now', 'refresh-cw', 'small');
const restoreMessage = 'Couldn’t check your sign-in. Tubs will retry automatically.';
const retryKeychain = () => button('retryKeychain', 'Retry Keychain access', 'key-round', 'small');
function fleetConnection() {
  if (state.keychainPaused && !state.account) return `<div class="dashboard-status">${icon('lock-keyhole')}
    <span role="status">Your saved sign-in is locked.</span>${retryKeychain()}</div>`;
  if (state.unavailable) return `<div class="dashboard-status">${icon('cloud-off')}<span role="status">${state.restoring ? restoreMessage : offlineMessage}</span>${retryDashboard()}</div>`;
  if (state.restoring) return `<div class="dashboard-status">${icon('connect')}<span role="status">Checking Shebang Connect…</span></div>`;
  if (state.remote) return '';
  const hidden = !!state.account;
  const title = hidden ? 'Connected machines are hidden' : state.expired ? 'Session expired' : 'Signed out of Shebang';
  const detail = hidden ? 'Your account is still signed in.' : state.expired ? 'Sign in again to see your machines.' : 'Your connected machines are hidden.';
  const action = hidden ? button('discover', 'Show machines here', 'connect') : button('signIn', 'Sign in with Shebang', 'arrow-up-right');
  return `<section class="panel fleet-connection" aria-label="Shebang Connect">
    <span class="badge">${icon(state.expired ? 'clock-3' : 'connect')}</span>
    <div role="status"><b>${title}</b><small>${detail}</small></div>${action}
  </section>`;
}
// Above the fleet, only what stands in the way of seeing a machine. Working
// without an account is a choice and needs no reminder.
function controlNote() {
  if (!state.newControl || !state.machines.some(m => m.gateway)) return '';
  return `<section class="panel live-note" data-part="new-control" role="status">${icon('monitor')}
    <div><b>Your existing sign-in now includes files and terminals</b>
      <small>This applies to linked machines with remote control on. To turn it off, go to Machines → ⋯ → Remote control. You can turn it back on only from that machine. Shebang Connect can read traffic it relays.</small></div>
    ${button('know-control', 'Got it', '', 'small')}</section>`;
}
const connectionNote = () => state.keychainPaused && !state.account || state.unavailable || state.expired || state.restoring || state.account && !state.remote ? fleetConnection() : '';
function fleet() {
  const add = primary('add', 'Add machine', 'plus');
  if (!state.machines.length && !state.computer && connectionNote()) {
    const locked = state.keychainPaused && !state.account;
    const title = locked ? 'Your saved sign-in is locked.' : state.unavailable ? 'Waiting for Shebang Connect' :
      state.restoring ? 'Checking Shebang Connect…' : state.expired ? 'Session expired' : 'Connected machines are hidden';
    const detail = locked ? 'Unlock your keychain to see your machines.' : state.unavailable ? (state.restoring ? restoreMessage : offlineMessage) :
      state.restoring ? '' : state.expired ? 'Sign in again to see your machines.' : 'You’re still signed in. Show your machines on this computer when you’re ready.';
    const action = locked ? retryKeychain() : state.unavailable ? retryDashboard() : state.restoring ? '' :
      state.expired ? primary('signIn', 'Sign in with Shebang', 'arrow-up-right') : primary('discover', 'Show machines here', 'connect');
    return heading('Machines', button('add', 'Add machine', 'plus')) + `<section class="panel hero"><div>${logo}
      <div role="status"><h2>${title}</h2>${detail ? `<p>${detail}</p>` : ''}</div>
      <div class="actions">${action}${state.desktopMode === 'remote' ? button('dev', 'Start developing', 'code-xml', 'quiet') : ''}</div></div>${scene}</section>`;
  }
  const header = heading('Machines', state.machines.length ? add : '') + fleetConnection() + controlNote();
  const machines = state.machines.filter(m => !m.owned || state.computer?.stage === 'running');
  if (state.computer && !state.machines.length) return header + computerCard(true);
  if (!state.machines.length)
    return (
      header +
      `<section class="panel hero">
    <div>${logo}
      <h2>Add a machine</h2><p>Install Tubs on a new server or open an existing dashboard.</p>
      <div class="actions">${add}${button('existing', 'Add existing', 'server')}</div>
      ${state.desktopMode === 'remote' ? button('dev', 'Start developing', 'code-xml', 'quiet') : ''}</div>${scene}</section>`
    );
  return header + `<div class="machines">${computerCard()}${machines.map(machine).join('')}</div>
    ${state.desktopMode === 'remote' && !state.hasController ? `<button type="button" class="more-link" data-key="run-here">${icon('laptop')}Run apps on this computer too${icon('chevron-right')}</button>` : ''}`;
}

function machine(m) {
  // Its account gives the way in, so there is nothing to add or remove here.
  const local = !m.gateway && !!(m.preferences || m.origin);
  const remote = m.path === 'Remote Dashboard';
  const route = m.access === 'off' || m.gateway && !m.via ? '' : m.here ? 'This computer' : remote || m.path === 'Shebang Connect' ? 'Shebang Connect' : m.origin ? (m.path === 'Loopback' ? 'Local' : 'Direct') : 'Paired';
  const host = m.origin && !m.gateway && new URL(m.origin).host;
  const address = host && !m.here && host !== m.name ? ' · ' + host : '';
  const linked = m.remoteId && ['online', 'offline', 'disabled'].includes(m.remoteStatus);
  const [glyph, status, tone = ''] = ({
    Online: ['circle-check', 'Online', 'ok'],
    Offline: ['cloud-off', 'Offline', 'warn'],
    Disabled: ['lock-keyhole', 'Remote control off'],
    'Sign in': ['key-round', 'Needs sign-in'],
    Unchecked: ['circle-dashed', 'Not checked'],
  })[m.status];
  const action = (key, label, image, style = '') => button(key, label, image, style, m.id, m.name);
  const contact = m.status === 'Online' ? 'Now' : m.lastContact ? new Date(m.lastContact).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'No contact yet';
  const reachable = m.status === 'Online' || m.remoteStatus === 'online';
  const running = m.tubs?.filter(t => t.state !== 'stopped').length;
  const current = live.scope === m.id;
  const open = m.owned && state.computer?.desktop && m.status === 'Sign in'
    ? action('resumeHere', 'Sign in', 'key-round', 'primary')
    : m.origin && m.status === 'Sign in' && m.remoteStatus !== 'online' ? action('dashboard', 'Sign in', 'key-round', 'primary')
    : m.origin || m.remoteStatus === 'online' ? action('scope', 'View', 'arrow-right', 'primary')
    : local ? action('link', 'Sign in', 'key-round', 'primary') : '';
  const details = machineDetails.has(m.id);
  const hint = m.status === 'Disabled' ? 'Turn it on in Settings → Connect on ' + m.name + '.'
    : m.status === 'Offline' ? 'Check the machine’s connection.'
    : m.expectLeader && m.direct && m.role !== 'leader' ? 'This machine isn’t a leader. Check Settings → Connect.'
    : m.access === 'basic' ? 'Update Tubs on this machine for full access.'
    : m.glance?.cpu !== undefined && reachable ? 'CPU ' + Math.round(m.glance.cpu) + '%' + (m.glance.memory ? ' · ' + bytes(m.glance.memory.used).replace(' ', '\u00a0') + '\u00a0RAM' : '') : '';
  return `<section class="panel machine"${current ? ' data-current' : ''} data-machine="${esc(m.id)}" aria-labelledby="name-${esc(m.id)}">
    <div class="machine-top">
      <div class="row identity">${machineBadge(m)}<div>
        <h2 id="name-${esc(m.id)}">${esc(m.name)}</h2>
        ${route ? `<small>${route}</small>` : ''}${m.leads && !['off', 'offline'].includes(m.access) ? `<small class="leads">${icon('crown')}Tub leader</small>` : ''}
      </div></div>
      <div class="health"><span class="status ${tone}">${icon(glyph)}${status}</span>${hint ? `<small>${esc(hint)}</small>` : ''}</div>
      <div class="actions">
        ${open}
        ${m.origin ? action('terminal', 'Terminal', 'terminal', 'icon') : ''}
        <button type="button" class="btn btn-icon" title="Machine details" aria-label="Machine details · ${esc(m.name)}"
          aria-controls="details-${esc(m.id)}" aria-expanded="${details}" data-key="details" data-id="${esc(m.id)}">${icon('ellipsis')}</button>
      </div>
    </div>
    <div class="machine-details" id="details-${esc(m.id)}" ${details ? '' : 'hidden'}>
      <div class="meta">
        <div>Connection<b>${esc(m.here ? 'On this computer' : m.path === 'Loopback' ? 'Private address' : route || m.path)}${esc(address)}</b></div><div>Last contact<b>${esc(contact)}</b></div>
        ${m.origin ? `<div>Remote control<b>${esc(m.remoteStatus === 'online' ? 'On' : m.remoteStatus === 'offline' ? 'Offline' : m.remoteStatus === 'disabled' ? 'Off' : 'Not checked')}</b></div>` : ''}
      </div>
      ${m.leader?.members.length ? `<div class="direct-peers"><b>In this fleet</b>
        ${m.leader.members.map(peer => `<span>${deviceBadge(peer.profile, 'server')}${esc(peer.name)}${peer.role === 'leader' ? icon('crown') : ''}</span>`).join('')}</div>` : ''}
      <div class="actions">
        ${m.origin && open && !open.includes('data-key="dashboard"') ? action('dashboard', 'Open dashboard', 'arrow-right') : ''}
        ${m.origin?.startsWith('http:') ? action('access', 'Remote control', 'connect') : ''}
        ${!local && !m.gateway && m.status !== 'Disabled' ? action('portal', 'Open in browser', 'arrow-up-right') : ''}
        ${remote && !m.origin ? action('terminal', 'Host SSH', 'terminal') : ''}
        ${m.owned && state.computer?.update ? action('updateHere', 'Update dashboard', 'refresh-cw') : ''}
        ${linked && m.origin?.startsWith('http:') && m.remoteStatus !== 'offline' ? action('leave-fleet', 'Remove from Fleet…', 'unplug', 'quiet') : ''}
        ${m.owned ? action('stopHere', 'Stop dashboard', 'power', 'quiet') : local ? action('remove', linked ? 'Forget saved address' : 'Remove', 'trash-2', 'quiet') : ''}
      </div>
    </div>
    ${m.tubs?.length ? `<div class="app-chips" aria-label="Apps on ${esc(m.name)}, ${running} of ${m.tubs.length} running">
      ${m.tubs.toSorted((a, b) => (a.state === 'stopped') - (b.state === 'stopped')).slice(0, 8).map(t => `<button type="button" class="app-chip" data-key="open" data-id="${esc(m.id + '/' + t.name)}">
        <span class="app-state" data-state="${['running', 'problem', 'partial', 'busy'].includes(t.state) ? t.state : 'stopped'}"><i aria-hidden="true"></i></span>${esc(t.name)}${t.state === 'stopped' ? '<small>Stopped</small>' : ''}</button>`).join('')}
      ${m.tubs.length > 8 ? `<button type="button" class="app-chip" data-key="scope" data-id="${esc(m.id)}">${m.tubs.length - 8} more</button>` : ''}</div>` : ''}
  </section>`;
}

function progress(step) {
  const steps = [
    ['network', 'Connect'],
    [source === 'website' ? 'key-round' : 'terminal', source === 'website' ? 'Confirm' : 'Install'],
    ['user', 'Personalize'],
    ['circle-check', 'Ready'],
  ];
  return `<ol class="progress" aria-label="Setup progress">${steps.map(([image, label], i) =>
    `<li class="${i < step - 1 ? 'done' : ''}" ${i === step - 1 ? 'aria-current="step"' : ''}>
      <span>${icon(i < step - 1 ? 'check' : image)}</span>${label}</li>`).join('')}</ol>`;
}

function wizard(title, body, back = 'back', label = 'Back', step = 0) {
  return `<div class="wizard">${back ? button(back, label, 'arrow-left', 'quiet') : ''}<section class="panel">
    ${step ? progress(step) : ''}<h1>${title}</h1>${body}</section></div>`;
}

function add() {
  return wizard(
    'Add machine',
    `<div class="choices">
    ${choice('desktop', 'Install on a new server', 'Copy one command. Desktop pairs automatically.', 'server-plus')}
    ${choice('website', 'Installed from website', 'Use the eight digits on your server.', 'key-round')}
    </div>
    <div class="choices"><h2>Already running Tubs?</h2>
    ${choice('existing', 'Add existing', 'Sign in with a dashboard address.', 'server')}
    ${state.account ? '' : choice('account', 'Sign in to Shebang Connect', 'See the machines linked to your account.', 'connect')}
    </div>`,
    'fleet',
  );
}

const summary = (p) =>
  [
    p.view === 'table' ? 'Table' : 'Cards',
    (p.overview === 'advanced' ? 'Advanced' : 'Standard') + ' overview',
    p.advanced ? 'Advanced settings' : 'Basic settings',
    p.webChoice === 'own' ? 'Has a domain' : p.webChoice === 'none' ? 'No domain' : 'Ask about domain',
  ].join(' · ');

function connection() {
  const online = mode === 'connect';
  return wizard(
    source === 'website' ? 'Installed from website' : 'Install on a new server',
    `
    <div class="segments">${['local', 'connect'].map((k, i) => `<button data-key="${i ? k : 'local-mode'}" aria-pressed="${mode === k}">${icon(i ? 'connect' : 'wifi')}${i ? 'Shebang Connect' : 'Local only'}</button>`).join('')}</div>
    <p>${online ? 'Pair across networks. Remote control stays off.' : 'Pair on the same network without a Shebang account.'}</p>
    ${online && state.account ? `<div class="row">${icon('cloud-check')}${esc(state.account)}</div>` : ''}
    <div class="row inset"><div><b>New machine defaults</b><small id="setup-defaults">${summary(state.preferences)}</small></div>${button('edit-defaults', 'Edit', 'settings-2', 'small')}</div>
    ${!state.available ? '<p class="warn">Setup is unavailable in this build. Use the private link printed by the installer.</p>' : ''}
    <div class="actions">${
      !state.available
        ? primary('local-help', 'Open local setup')
        : online && !state.account
          ? primary('signIn', 'Sign in with Shebang', 'arrow-up-right')
          : primary('begin', source === 'desktop' ? 'Get install command' : 'Find machine', 'arrow-right')
    }${source === 'website' && state.available ? button('local-help', 'Set up in browser', 'arrow-up-right', 'quiet') : ''}</div>`,
    'add',
    'Back',
    1,
  );
}

function pairScreen() {
  const p = state.pairing;
  const website = p.source === 'website';
  const address = [p.label, p.address === 'connect' ? 'Shebang Connect' : p.address].filter(Boolean).join(' · ');
  if (['expired', 'error', 'cancelled'].includes(p.state)) {
    return wizard(
      p.state === 'expired' ? 'Setup expired' : 'Setup stopped',
      `<p>The connection has closed. ${website ? 'Check the server for a fresh private link.' : 'Copy a fresh command. For an unfinished installation, change --invitation to --renew-invitation.'}</p>
      <div class="actions">${primary('retry', 'Start again', 'refresh-cw') + (website ? button('local-help', 'Set up in browser') : '')}</div>`,
      'cancel',
      'Close',
    );
  }
  if (p.state === 'paired') {
    const suggested = (p.label || 'home-tubs')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .slice(0, 63)
      .replace(/^-+|-+$/g, '');
    return wizard(
      'Personalize',
      `<div class="row ok verified">${icon('shield-check')}Verified · ${esc(address)}</div>
      <form id="finish"><div class="columns">
      <label>Machine name<input name="name" required maxlength="63" value="${esc(suggested)}"></label>
      <label>Owner username<input name="username" required maxlength="64" value="owner"></label></div>
      ${roleField()}
      <details class="optional" id="personal-defaults"><summary>Dashboard defaults</summary>
      <small>${summary(p.preferences).split(' · ').slice(0, 3).join(' · ')}</small>
      <label>Do you have a domain?<select name="domain"><option value="">Decide later</option><option value="own" ${p.preferences.webChoice === 'own' ? 'selected' : ''}>Yes</option><option value="none" ${p.preferences.webChoice === 'none' ? 'selected' : ''}>No</option></select>
      <small>This choice won’t publish anything.</small></label></details>
      ${state.account && state.remote ? `<div class="inset">
      <label class="tick"><input type="checkbox" name="enroll">Keep this machine in Fleet</label>
      <small>Share its name with ${accountWords('your shebang account')} and agree to the ${terms}.</small>
      <div id="pair-control" hidden><label class="tick"><input type="checkbox" name="manage" checked>Allow remote control</label>
        <small>Anyone signed in to Tubs Desktop with this account can use the dashboard, files and terminals. Shebang Connect can read traffic it relays.</small></div></div>` : ''}
      <details class="optional" id="direct-pair"><summary>Use a direct leader invitation</summary>
        <label>Private invitation<input name="invitation" type="password" autocomplete="off" spellcheck="false" maxlength="512" placeholder="Paste the link from Settings → Connect"></label>
      </details>
      <div class="inset"><div class="row"><b>New owner password</b>${button('password', p.saved ? 'Copy again' : 'Copy password', 'copy')}</div>
      <small role="status">${p.saved ? 'Copied. The clipboard clears after one minute.' : 'Save it in a password manager. The clipboard clears after one minute.'}</small>
      <label class="tick"><input type="checkbox" name="confirmed" required ${p.saved ? '' : 'disabled'}>I saved the password</label></div>
      ${submit('Finish setup', true)}</form>`,
      'cancel',
      'Cancel',
      3,
    );
  }
  const found = p.state === 'found';
  const expiry = p.expiresAt
    ? 'expires at ' + new Date(p.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : 'valid for 10 minutes';
  const installing = !website && !commandCopied;
  const allowCode = found || p.mode === 'connect';
  const location = p.mode === 'local' ? 'on this network' : 'through Shebang Connect';
  const status = found ? 'Machine found' : installing ? 'Ready to pair' : 'Waiting for the installer';
  const hint = website
    ? found ? esc(address) + ' · Confirm the code before continuing.' : allowCode ? 'Use your code to find this machine through Connect.' : 'Looking for a machine on this network.'
    : installing ? 'Desktop will pair automatically.' : 'Pairing automatically ' + location + '.';
  return wizard(
    website ? 'Confirm installation' : 'Install Tubs',
    `${website ? '' : `
      <p>Paste the command once in the server terminal${p.command?.startsWith('printf') ? ', from the Tubs checkout' : ''}.</p>
      <div class="command">
        <div class="row">${button('command', commandCopied ? 'Copy again' : 'Copy command', commandCopied ? 'check' : 'copy', commandCopied ? '' : 'primary')}
          <small>${icon('lock-keyhole')} Private · ${esc(expiry)}</small></div>
        <details id="command-preview"><summary>View command</summary><code>${esc(p.command)}</code></details>
      </div>`}
    <div class="row waiting ${found ? 'warn' : ''}" role="status">${icon(found ? 'shield-question' : 'radio')}
      <div><b>${status}</b><small>${hint}</small></div></div>
    ${website ? `<form id="code"><label>Eight-digit code from the server
      <input name="value" inputmode="numeric" autocomplete="one-time-code" placeholder="•••• ••••" maxlength="9" required></label>
      ${submit('Confirm machine', true)}</form>` : ''}
    ${p.pinned ? '' : `<details id="manual-address"><summary>Enter address</summary><form id="address"><label>Private address and port<input name="value" placeholder="192.168.1.8:48000" required></label>${submit('Find machine')}</form></details>`}
    ${website ? button('local-help', 'Set up in browser', 'arrow-up-right', 'quiet') : ''}`,
    'cancel',
    'Cancel',
    2,
  );
}

function forwarding(m) {
  // Only an SSH destination the owner provided can be reused. Never infer
  // a login from a Tubs account, dashboard URL or discovery advertisement.
  const saved = m?.ssh;
  return `<details id="forwarding" ${m ? 'open' : ''}><summary>Forward a private dashboard with SSH</summary>
    <form id="forward" data-port="${esc(saved?.port || '22')}">
      <div class="columns">
        <label>SSH host<input name="host" value="${esc(saved?.host)}" placeholder="server.local" required autocomplete="off"></label>
        <label>SSH username<input name="user" value="${esc(saved?.user)}" placeholder="Your server login" required autocomplete="off"></label>
      </div>
      <div class="forward-command"><code>ssh -N -L 127.0.0.1:7070:127.0.0.1:7070 user@server</code></div>
      <button class="btn" type="submit">${icon('copy')}Copy SSH command</button>
      <small>Run it on this computer. Keep SSH open while you use the dashboard.</small>
    </form></details>`;
}

function addressForm() {
  const machine = state.machines.find(m => m.id === linking);
  return wizard(
    machine ? 'Sign in to ' + esc(machine.name) : 'Add existing',
    `<p>Use an HTTPS dashboard address, or the local address below for a dashboard on this computer.</p>
    ${forwarding(machine)}
    <form id="attach"><label>Dashboard address<input name="origin" type="url" required value="http://127.0.0.1:7070"></label>
    <small>Check the address before signing in.</small>
    ${submit('Open dashboard')}</form>`,
    machine ? 'fleet' : 'add',
  );
}

function localHelp() {
  return wizard(
    'Set up in browser',
    `<ol class="instructions">
      <li>Run the installer’s SSH forwarding command on this computer. Keep it open.</li>
      <li>Copy the entire private link from the installer, including the part after #.</li>
      <li>Open the link and enter the eight digits from the server.</li>
    </ol>
    ${primary('local', 'Open link from clipboard', 'arrow-up-right')}
    <small>On the server itself, open the private link directly. You can add the machine to Fleet later.</small>`,
    state.pairing ? 'resume' : 'connection',
  );
}

function readyScreen() {
  const m = state.machines.find((m) => m.id === ready);
  if (m.remoteId) return wizard('Ready',
    `<div class="row ok verified">${icon('cloud-check')}${esc(m.name)} is in your Fleet.</div>
    <p>Your tubs run on the server. Choose View in Machines to manage them from here.</p>
    <div class="actions">${primary('fleet', 'View machines', 'server')}${beforePair ? button('return-pair', 'Go back', 'arrow-left') : ''}</div>`, null, '', 4);
  return wizard(
    'Ready',
    `<div class="row ok verified">${icon('circle-check')}${esc(m.name)} is set up.</div>
    <p>${m.connectIncomplete ? 'Setup finished locally. Open Settings → Shebang Connect on the machine to finish linking it.' : 'Your server runs on its own. Sign in now or come back through Fleet.'}</p>
    <div class="inset row"><span class="badge">${icon('key-round')}</span>
      <div><b>Use your saved owner password</b>
      <small>If the dashboard is private, the next screen helps you forward it with SSH.</small></div>
    </div>
    <div class="actions">${primary('link', 'Sign in', 'arrow-right', m.id)}${beforePair ? button('return-pair', 'Go back', 'arrow-left') : button('fleet', 'View machines')}</div>`,
    null,
    '',
    4,
  );
}

function serviceList() {
  if (!services) return '';
  if (!services.length) return '<small role="status">No services are running.</small>';
  const groups = Map.groupBy(services.map((s, index) => ({ ...s, index })), s => s.name);
  return `<div class="service-list">
    ${services.length > 6 ? '<input type="search" id="filter-services" aria-label="Find a tub or service" placeholder="Find a tub or service" autocomplete="off">' : ''}
    ${[...groups].map(([name, items]) =>
      `<section aria-label="${esc(name)}"><h2>${icon('boxes')}${esc(name)}</h2>
        ${items.map(s => `<button type="button" class="row" data-key="service" data-id="${s.index}"
          aria-label="Open terminal · ${esc(name)} / ${esc(s.service)}" title="Open terminal · ${esc(name)} / ${esc(s.service)}">
          ${icon('terminal')}<span>${esc(s.service)}</span>${icon('chevron-right')}</button>`).join('')}
      </section>`).join('')}
    <small role="status" hidden>No matching tubs or services.</small>
  </div>`;
}

function filterServices(value) {
  const query = value.trim().toLowerCase().split(/\s+/);
  const list = $('.service-list');
  for (const row of list.querySelectorAll('button[data-key=service]')) {
    const item = services[Number(row.dataset.id)];
    const text = (item.name + ' ' + item.service).toLowerCase();
    row.hidden = query.some(term => !text.includes(term));
  }
  for (const group of list.querySelectorAll('section')) group.hidden = !group.querySelector('button:not([hidden])');
  list.querySelector('[role=status]').hidden = !!list.querySelector('section:not([hidden])');
}

// Prefer an immediately usable service list for a direct dashboard.
// Remember a person's choice per machine for this window. Merely opening
// Terminal must never initiate an SSH session or a service shell.
const terminalChoices = new Map();
function terminalFor(id) {
  const machine = state.machines.find(m => m.id === id);
  if (!machine?.origin) return 'host';
  if (machine.here) return 'tubs';
  return terminalChoices.get(id) || (machine.ssh ? 'host' : 'tubs');
}

const terminalKey = () => {
  const m = state.machines.find(m => m.id === terminalId);
  return JSON.stringify([state.account, m?.access, m?.origin, !!m?.direct, state.machines.map(m => [m.id, m.name, m.profile])]);
};
const suggestTerminal = () => state.machines.find(m => m.id === terminalId)?.id ||
  state.machines.find(m => m.here)?.id || state.machines.find(m => m.origin)?.id || state.machines[0]?.id;
// A machine changed while its terminals are listed. An SSH form that someone
// is filling in stays as it is, and services come back with the machine.
function refreshTerminal() {
  if (terminalKey() === terminalShown) return;
  const form = $('#sshStart'), here = state.machines.some(m => m.id === terminalId);
  const typing = form && (form.contains(document.activeElement) || [...form.querySelectorAll('input')].some(e => e.value !== e.defaultValue || e.checked !== e.defaultChecked));
  if (!here) {
    terminalId = suggestTerminal();
    terminalMode = terminalFor(terminalId);
    services = sshDraft = loadingServices = undefined;
    return openTerminal();
  }
  terminalMode = typing ? 'host' : terminalFor(terminalId);
  const restore = rememberForm(), filter = $('#filter-services')?.value, picking = document.activeElement?.id === 'terminal-instance';
  openTerminal();
  if (picking) $('#terminal-instance').focus();
  if (typing) restore();
  else if (filter && $('#filter-services')) {
    $('#filter-services').value = filter;
    filterServices(filter);
  }
}
function openTerminal() {
  render('terminal');
  const machine = state.machines.find(m => m.id === terminalId);
  if (machine?.direct && terminalMode === 'tubs' && !services && !loadingServices) void loadServices();
}

function terminals() {
  terminalShown = terminalKey();
  const machine = state.machines.find((m) => m.id === terminalId);
  if (!machine)
    return (
      heading('Terminal') +
      `<section class="panel terminal-picker empty"><span class="badge">${icon('terminal')}</span>
      <h2>Choose a machine first</h2><p>Add a machine to open an SSH or tub terminal.</p>${primary('add', 'Add machine', 'plus')}</section>`
    );
  const saved = sshDraft || machine.ssh;
  const host = !machine.origin || (!machine.here && terminalMode === 'host');
  const options = state.machines.map(m =>
    `<option value="${esc(m.id)}" ${m.id === terminalId ? 'selected' : ''}>${m.here ? 'This computer · ' : ''}${esc(m.name)}${!m.here && !m.gateway && m.origin && new URL(m.origin).host !== m.name ? ' · ' + esc(m.origin) : ''}</option>`
  ).join('');
  const ssh = `<form id="sshStart">
    <div class="ssh-fields"><label>SSH host<input name="host" required value="${esc(saved?.host)}" placeholder="server.local" autocomplete="off"></label>
    <label>Port<input name="port" type="number" min="1" max="65535" required value="${esc(saved?.port || 22)}"></label></div>
    <label>Username<input name="user" required value="${esc(saved?.user)}" autocomplete="off"></label>
    <small>Verify the host in OpenSSH first. Use your SSH agent or default key.</small>
    ${!machine.id.startsWith('portal-') ? `<label class="tick"><input type="checkbox" name="remember" ${(sshDraft ? sshDraft.remember : saved) ? 'checked' : ''}>Remember this address and username</label>` : ''}
    ${submit('Connect with SSH')}</form>`;
  const tubs = `<div class="actions">${services?.length && !loadingServices ? '<b>Choose a service</b>' : ''}${loadingServices ? '<small role="status">Checking services…</small>' : button('services', services ? 'Refresh services' : 'Try again', 'refresh-cw', services ? 'icon' : '')}
    </div>
    ${services ? serviceList() : loadingServices ? '' : '<small>' + (machine.gateway ? 'Can’t reach this machine right now.' : 'Sign in to this dashboard to open a shell inside a running service.') + '</small>'}
    <div>${button('dashboard', 'Open dashboard', 'arrow-right', 'quiet', machine.id)}</div>`;
  return (
    heading('Terminal') +
    `<section class="panel terminal-picker">
    <label>Machine<span class="row machine-picker">${machineBadge(machine)}<select id="terminal-instance">${options}</select></span></label>
    ${machine.here ? '' : `<div class="segments"><button data-key="ssh" aria-pressed="${host}">${icon('terminal')}Host SSH</button>
      <button data-key="tubs" aria-pressed="${!host}" ${!machine.origin ? 'disabled aria-describedby="service-lock"' : ''}>
        ${icon(machine.origin ? 'boxes' : 'lock-keyhole')}Tub services</button></div>`}
    ${!machine.origin ? '<small class="row" id="service-lock">' + icon('lock-keyhole') + ({ off: 'Remote control is off. Turn it on from this machine to open its tubs.', basic: 'Update Tubs on this machine to open its tubs here.', offline: 'This machine is offline.' }[machine.access] ?? 'Sign in to this machine to open its tubs.') + '</small>' : ''}
    ${host ? ssh : tubs}</section>`
  );
}

function hostScreen() {
  return (
    heading('Host terminal', button('sshStop', 'Disconnect', 'log-out')) +
    `<section class="panel host-panel"><div><h2>${esc(destination)}</h2><small id="host-state" role="status">Waiting for confirmation…</small></div><div id="host-screen"></div></section>`
  );
}

function development() {
  const p = state.project,
    review = state.review;
  const open = button('open-folder', 'Open folder', 'folder-open');
  if (!p)
    return (
      heading('Develop') +
      `<div class="columns"><section class="panel"><span class="badge">${icon('folder-open')}</span>
    <h2>Open a local project</h2><p>${state.desktopMode === 'remote' ? 'Work with your agent here, then review and deploy to another machine.' : 'Preview a Tubs folder, Compose project or static site.'}</p>${primary('open-folder', 'Open folder', 'folder-open')}</section>
    <section class="panel"><span class="badge">${icon('folder-plus')}</span><h2>Create a site</h2><form id="create">
    <label>Project name<input required name="name" value="${esc(projectDraft)}" placeholder="my-site" maxlength="32"></label><button class="btn">Choose parent folder</button></form></section></div>`
    );
  const online = state.machines.filter((m) => m.direct);
  if (targetFolder !== p.folder) {
    targetFolder = p.folder;
    target = undefined;
  }
  // Suggest once per project. A refresh must never replace a selected
  // machine with a different destination or undo "Choose machine".
  // The machine being looked at comes first, also when it can't be reached
  // right now. Another one is only suggested while looking at all of them.
  const looking = state.machines.find(m => m.id === viewing());
  if (target === undefined && !review)
    target = looking ? looking.id : state.desktopMode === 'remote' ? suggestRemote(online) :
      online.find(m => m.here)?.id ?? (online.length === 1 ? online[0].id : undefined);
  const available = online.some(m => m.id === target);
  const previous = state.machines.find(m => m.id === target);
  const accepted = available && deployment?.id === target && deployment.origin === previous.origin &&
    deployment.name === previous.name && deployment.remoteId === previous.remoteId;
  const files = `<details id="project-files" ${review ? 'open' : ''}><summary>${p.files.length} ${p.files.length === 1 ? 'file' : 'files'} · ${Math.ceil(p.bytes / 1024)} KB</summary><pre>${p.files.map(esc).join('\n')}</pre></details>`;
  if (review)
    return wizard(
      'Review deployment',
      `
    <div class="inset deploy-to">${machineMark(live.faces().get(review.id))}<b>${esc(p.name)} → ${esc(review.name)}</b>${review.gateway ? '' : `<small>${esc(review.origin)}</small>`}</div>
    <p>${review.replaces ? 'This updates and restarts <b>' + esc(p.name) + '</b> on ' + esc(review.name) + '. Its data stays in place.' : review.replaces === false ? 'This adds a new tub to ' + esc(review.name) + '.' : 'If ' + esc(review.name) + ' already has a tub named <b>' + esc(p.name) + '</b>, this updates and restarts it. Its data stays in place.'} Check the files for secrets.</p>
    ${files}${review.taken ? `<p class="deploy-taken" role="alert">${icon('circle-alert')}<span><b>${esc(p.name)}</b> was added to ${esc(review.name)} after you reviewed this. Nothing was changed.</span></p>` : ''}
    ${primary('deploy', review.replaces ? 'Update and restart ' + p.name : 'Deploy to ' + review.name, 'upload')}`,
      'discard',
      'Back to project',
    );
  return (
    heading('Develop', open) +
    `<div class="columns"><section class="panel">
    <div class="row">${icon('folder-open')}<h2>${esc(p.name)}</h2></div><code>${esc(p.folder)}</code>
    <div class="row ok">${icon('check')}${esc(p.kind)} · Structure checked</div>
    ${files}<div class="actions">${button('folder', 'Show folder', 'folder-open') + button('reload', 'Reload files', 'refresh-cw')}</div>
    <small>Preview and review check your latest files automatically.</small>
    ${state.desktopMode === 'remote' ? `<div class="agent-handoff">${button('agentBrief', 'Copy agent instructions', 'copy', 'small')}
    <small>Paste into your agent’s chat. Includes this folder path and leaves deployment to you.</small></div>` : ''}</section>
    <div class="stack"><section class="panel"><h2 class="row">${icon('monitor')}Local preview</h2>
    <p>${p.preview ? 'Open the static files in an isolated window. Functions and containers stay off.' : 'Include index.html at the root or in public/ to preview a Compose project’s static files.'}</p>
    ${p.preview ? button('preview', 'Open preview', 'play') : ''}</section>
    <section class="panel"><h2 class="row">${icon('upload')}Deployment</h2>
    ${
      online.length || target
        ? `<label>Machine<select id="target"><option value="">Choose machine</option>${target && !available
            ? `<option value="${esc(target)}" selected disabled>${previous ? esc(previous.name) : 'Previous machine'} · Unavailable</option>`
            : ''}${online
            .map(
              (m) =>
                `<option value="${esc(m.id)}" ${m.gateway ? '' : `title="${esc(m.origin)}"`} ${target === m.id ? 'selected' : ''}>${m.owned ? 'This computer · ' + esc(m.name) : esc(m.name) + (m.gateway ? '' : ' · ' + esc(m.origin))}</option>`,
            )
            .join('')}</select></label>
      ${accepted
        ? `<div class="row ok" role="status">${icon('circle-check')}Deployment accepted</div>
          <div class="actions" id="deployment-result">${primary('open', 'View tub', 'arrow-right', target + '/' + p.name)}
          ${button('review', 'Review again', '', 'small')}</div>`
        : `<small>${target && !available ? 'Reconnect this machine or choose another target.' : 'Review the files and destination before sending anything.'}</small>
          <button class="btn btn-primary primary" data-key="review" ${available ? '' : 'disabled'}>Review deployment</button>`}
      ${!online.length ? button('fleet', 'View machines', 'server') : ''}`
        : `<p>No machine is ready to deploy to yet. Check its status in Machines.</p><div class="actions">${button('fleet', 'View machines', 'server')}
          ${state.desktopMode === 'remote' ? button('existing', 'Add existing', 'plus') : ''}</div>`
    }</section></div></div>`
  );
}

function suggestRemote(online) {
  const machines = online.filter(m => !m.here);
  return machines.find(m => m.id === state.dashboard?.id)?.id ?? (machines.length === 1 ? machines[0].id : undefined);
}

function preferences() {
  const draft = page === 'defaults' ? defaultsDraft : undefined;
  const p = draft?.choices ?? state.preferences;
  const field = (label, name, values) => {
    const value = p[name] ?? values[0][0];
    return `<fieldset class="preference"><legend>${label}</legend><div>
      ${values.map(([key, text, image]) => `<label><input type="radio" name="${name}" value="${key}" ${String(key) === String(value) ? 'checked' : ''}>
        <span>${image ? icon(image) : ''}${text}</span></label>`).join('')}
    </div></fieldset>`;
  };
  const local = `<form id="defaults" data-original="${esc(draft?.original ?? JSON.stringify(p))}" ${draft ? 'data-edited="true"' : ''}>
    ${field('Tub list', 'view', [
      ['cards', 'Cards', 'layout-grid'],
      ['table', 'Table', 'table-2'],
    ])}
    ${field('Overview', 'overview', [
      ['standard', 'Standard'],
      ['advanced', 'Advanced'],
    ])}
    ${field('Settings', 'advanced', [
      [false, 'Basic'],
      [true, 'Advanced'],
    ])}
    ${field('Do you have a domain?', 'webChoice', [
      ['', 'Ask each time'],
      ['own', 'Yes'],
      ['none', 'No'],
    ])}
    <small>You can change this during setup. Nothing is published.</small>
    ${submit('Save defaults')}
    ${page === 'defaults' ? button('discard-defaults', 'Discard changes', '', 'quiet') : ''}</form>`;

  if (page === 'edit-defaults') return wizard('New machine defaults', local, 'connection');
  const role = state.desktopMode === 'full' ? 'Full Tubs' : 'Remote control';
  return heading('Defaults') + `${state.desktopMode ? `<section class="panel row desktop-mode">
    ${deviceBadge(state.device, 'laptop')}
    <div><b>${esc(state.device?.name || 'This computer')}</b><small>${role}</small></div>
    ${!state.hasController ? button('edit-device', 'Edit device', 'palette', 'small') : ''}
    ${button('change-mode', 'Change mode', 'settings-2', 'small')}</section>` : ''}<div class="columns">
    <section class="panel"><h2>On this computer</h2>
      <p>New dashboards start with these choices.</p>${local}</section>
    <section class="panel" id="sync-panel" aria-live="polite">${syncPanel()}</section></div>`;
}

function syncPanel() {
  const { account, cloud, syncing, leaderSync } = state;
  const target = state.machines.find(m => m.id === leaderSync);
  const direct = new Map();
  for (const machine of state.machines) if (machine.direct && machine.leader?.group && !machine.id.startsWith('portal-') &&
      (!direct.has(machine.leader.group) || machine.owned)) direct.set(machine.leader.group, machine);
  const copy = leaderSync ? 'Fleet copy' : 'Cloud copy';
  const label = leaderSync ? target?.leader?.active ?? target?.name ?? 'Direct fleet' : account;
  if (syncing === 'expired') return `<div class="row">${icon('key-round')}<h2>Sign in to resume sync</h2></div>
    <p>Your defaults are saved on this computer.</p>
    ${primary('signIn', 'Sign in again', 'arrow-up-right')}
    ${button('off', 'Turn off sync', '', 'quiet')}`;
  if (!syncing && direct.size) return `<span class="badge">${icon('network')}</span><h2>Sync your defaults</h2>
    <p>Share these four choices with your fleet. Sign-ins and access stay private.</p>
    <div class="stack">${[...direct.values()].map(m => button('get', 'Sync with ' + (m.leader.active || m.name), 'server', '', m.id)).join('')}
    ${account ? button('get', 'Use Shebang Connect', 'connect', 'quiet') : ''}</div>`;
  if (!syncing) return `<span class="badge">${icon('connect')}</span><h2>Shebang Connect</h2>
    <p>Sync these four saved choices across computers. Credentials and permissions stay separate.</p>
    ${account ? `<small>${esc(account)}</small>${primary('get', 'Enable sync', 'cloud')}` :
      button('signIn', 'Sign in with Shebang', 'arrow-up-right')}`;

  const [glyph, title, message] = {
    synced: ['cloud-check', 'In sync', 'Saved changes sync automatically.'],
    checking: ['refresh-cw', 'Syncing…', 'You can keep working.'],
    offline: ['cloud-off', 'Saved here', 'Sync will retry automatically.'],
    blocked: ['lock-keyhole', 'Sync paused', 'Sync is unavailable for this account. Your choices are saved here.'],
    conflict: ['cloud', 'Choose your defaults', 'Only the differences are shown. Choose which to use on your computers.'],
    removed: ['cloud-off', copy + ' removed', 'Your choices are still saved here.'],
  }[syncing];
  const choose = syncing === 'conflict' && cloud?.preferences;
  const difference = (from, other) => {
    const compare = summary(other).split(' · ');
    return summary(from).split(' · ').filter((item, i) => item !== compare[i]).join(' · ');
  };
  const more = syncing !== 'conflict' && syncing !== 'removed';
  return `<div class="row${syncing === 'synced' ? ' ok' : ''}">${icon(glyph)}<h2>${title}</h2></div>
    <small>${esc(label)}</small><p>${message}</p>
    ${choose ? `<div class="inset"><b>This computer</b><small>${difference(state.preferences, cloud.preferences)}</small>
      ${button('put', 'Use this computer', 'monitor')}</div>
      <div class="inset"><b>${copy}</b><small>${difference(cloud.preferences, state.preferences)}</small>
      ${button('pull', 'Use ' + copy.toLowerCase(), leaderSync ? 'server' : 'cloud')}</div>` : ''}
    ${syncing === 'removed' ? button('put', 'Restore ' + copy.toLowerCase(), 'upload') : ''}
    ${syncing === 'offline' || syncing === 'blocked' ? button('get', 'Try again', 'refresh-cw') : ''}
    ${more ? '<details id="sync-options"><summary>Sync options</summary>' : ''}
    <div class="actions">${button('off', 'Turn off sync') + (syncing === 'synced' && cloud?.preferences ?
        button('delete', 'Delete ' + copy.toLowerCase(), 'trash-2', 'quiet') : '')}</div>
    ${more ? '</details>' : ''}`;
}

const suggestedRole = current => current || (state.machines.some(m => m.role === 'leader') ? 'node' : 'leader');
function roleField() {
  const first = !state.machines.some(m => m.role === 'leader'), value = suggestedRole();
  return `<label>Fleet role<select name="role">
    <option value="leader" ${value === 'leader' ? 'selected' : ''}>Tub leader${first ? ' · Recommended' : ''}</option>
    <option value="node" ${value === 'node' ? 'selected' : ''}>Node${first ? '' : ' · Recommended'}</option>
  </select><small>Leaders store synced preferences and device details. Nodes run your apps.</small></label>`;
}

function accessScreen() {
  if (access?.ended) return wizard('Remote control is off', `
    <p><b>${esc(access.name)}</b> is still in Fleet. Turning off remote control doesn’t stop its tubs. To turn remote control back on, open Settings → Connect on ${esc(access.name)} itself.</p>
    <div class="actions">${primary('fleet', 'View machines', 'server')}</div>`, 'fleet');
  const m = state.machines.find(m => m.id === accessId);
  const back = accessFrom === 'dashboard' && state.dashboard ? 'return-access' : accessFrom === 'account' ? 'account' : 'fleet';
  const header = shareRoute(m, access?.connected, access?.retiring && 'unplug');
  if (!access || !m) return wizard('Shebang Connect', header + `<p>Sign in on the private dashboard to check this machine’s settings.</p>
    <div class="actions">${button('dashboard', 'Open dashboard', 'arrow-right', 'primary', accessId)}${button('permissions', 'Manual approval', 'key-round', '', accessId)}</div>`, back);
  if (access.retiring) return wizard('Leaving Fleet', header + '<p>Remote control is already off. This machine leaves Fleet as soon as it can reach Connect.</p>', back);
  const signIn = access.otherAccount ? '<small>Sign in to Connect with the account linked to this machine.</small>' :
    !state.account ? primary('signIn', 'Sign in with Shebang', 'arrow-up-right') :
    state.remote ? '' : button('discover', 'Show Fleet on this computer', 'connect');
  if (!access.connected) return wizard('Shebang Connect', header + `
    <p>Show ${esc(m.name)} in Fleet on every computer signed in ${accountWords('with your shebang account', 'as ')}.</p>
    ${!signIn ? `<form id="enable-connect">
      ${access.capable ? `<input type="hidden" name="role" value="${suggestedRole(m.role)}">` : ''}
      <label class="tick"><input type="checkbox" name="manage" checked>Allow remote control</label>
      <small>Anyone signed in to Tubs Desktop with this account can use the dashboard, files and terminals. Shebang Connect can read traffic it relays.</small>
      ${!access.agreed ? `<small>By turning on Connect, you agree to the ${terms}.</small>` : ''}
      ${submit(access.agreed ? 'Turn on Connect' : 'Agree and connect')}</form>` : signIn}`, back);
  return wizard('Remote control', header + `
    <div class="inset remote-control"><div><b>Allow access from other devices</b>
      <small>${access.managed && !access.online ? 'Connecting…' : access.managed && !access.full ? 'You can view, start and stop apps. Update Tubs on this machine for full access.' : access.managed ? 'Anyone signed in to Tubs Desktop with this account can use the dashboard, files and terminals.' : 'Allow this account to use the dashboard, files and terminals from Tubs Desktop.'}</small></div>
      ${access.managed || !signIn ? toggle(access.managed ? 'revoke-access' : 'allow-access', access.managed, 'Remote control') : signIn}</div>
    <small>${access.linkedAs ? `Linked to ${access.linkedAs === UNNAMED ? 'your shebang account' : `<b>${esc(access.linkedAs)}</b>`}. ` : ''}Desktop connects directly when it can. Shebang Connect can read traffic it relays, including files and terminal text.</small>`, back);
}

function account() {
  const here = state.machines.find(m => m.here && m.origin && (!m.owned || state.computer?.stage === 'running'));
  return (
    heading('Connect') +
    `<div class="columns"><section class="panel"><span class="badge">${icon('connect')}</span>
    <h2>${esc(state.account || 'Shebang Connect')}</h2>
    <p>${state.account ? (state.remembered ? 'Signed in on this computer.' : 'Signed in for this session.') : state.keychainPaused ? 'Your saved sign-in is locked.' : state.expired ? 'Session expired. Sign in again to see your machines.' : state.restoring ? (state.unavailable ? restoreMessage : 'Checking your sign-in…') : 'Sign in to manage your linked machines, including files and terminals wherever remote control is on.'}</p>
    <div class="actions">${state.keychainPaused ? retryKeychain() : ''}
      ${state.account ? button('signOut', 'Sign out', 'log-out') : button('signIn', 'Sign in with Shebang', 'arrow-up-right', state.keychainPaused ? 'quiet' : 'primary')}</div></section>
    <section class="panel"><span class="badge">${icon(state.unavailable && !state.keychainPaused ? 'cloud-off' : 'server')}</span><h2>Your machines</h2>
    <p role="status">${state.unavailable && !state.restoring ? offlineMessage : state.remote ? 'Your machines appear in Fleet automatically.' : state.account ? 'Connected machines are hidden on this computer.' : 'Desktop connects directly when it can. Shebang Connect can read traffic it relays.'}</p>
    ${state.account ? `<div class="remote-control"><span>Show machines here</span>${toggle(state.remote ? 'disconnect' : 'discover', state.remote, 'Show remote machines here')}</div>` : ''}
    <div class="actions">${state.unavailable && !state.keychainPaused ? retryDashboard() : button('portal', 'Open in browser', 'arrow-up-right', 'small')}</div>
    ${here ? button('access', 'This computer', 'laptop', 'small', here.id) : '<small>To turn off remote control for a machine, go to Machines → ⋯ → Remote control.</small>'}</section></div>
    ${state.nearbyEnabled === undefined ? '' : `<section class="panel row discovery">
    <span class="badge">${icon('radio')}</span>
    <div><b>Nearby machines</b><small>Offer to pair when an installer is waiting on this network.</small></div>
    ${toggle('nearby-mode', state.nearbyEnabled, 'Nearby machines')}</section>`}`
  );
}

const pages = {
  ...Object.fromEntries([...setupPages].map(name => [name, setupScreen])),
  terminal: terminals,
  host: hostScreen,
  dashboard,
  overview: () => live.draw(),
  tubs: () => live.draw(),
  app: () => live.draw(),
  settings: () => settings.draw(),
  fleet,
  nearby: nearbyScreen,
  add,
  connection,
  pair: pairScreen,
  existing: addressForm,
  'local-help': localHelp,
  ready: readyScreen,
  defaults: preferences,
  'edit-defaults': preferences,
  account,
  access: accessScreen,
  dev: development,
  authorizing: () =>
    wizard(
      'Sign in with Shebang',
      '<p>Complete sign-in in your browser. Desktop will continue here.</p>',
      'cancel',
      'Cancel',
    ),
};

function updateForms() {
  const code = $('#code');
  if (code) {
    const canFind = state.pairing?.state === 'found' || state.pairing?.mode === 'connect';
    code.querySelector('button').disabled = !canFind || !/^\d{4} \d{4}$/.test(code.elements.value.value);
  }
  const finish = $('#finish');
  if (finish?.elements.enroll) {
    $('#pair-control').hidden = !finish.elements.enroll.checked;
    $('#direct-pair').hidden = finish.elements.enroll.checked;
    if (finish.elements.enroll.checked) finish.elements.invitation.value = '';
  }
  if (finish) finish.querySelector('.primary').disabled = !state.pairing?.saved || !finish.elements.confirmed.checked;
  const forward = $('#forward');
  if (forward) {
    const option = forward.dataset.port === '22' ? '' : '-p ' + forward.dataset.port + ' ';
    const { host, user } = forward.elements;
    forward.querySelector('code').textContent = 'ssh -N ' + option + '-L 127.0.0.1:7070:127.0.0.1:7070 ' +
      (user.value.trim() || 'user') + '@' + (host.value.trim() || 'server');
  }
}

// Only poll while the open machine is waiting for Connect. Ignore a late
// read after navigation, a new decision or a different machine selection.
function watchAccess(delay = 1800) {
  clearTimeout(accessTimer);
  if (page !== 'access' || !(access?.retiring || access?.managed && !access.online)) return;
  const selected = accessId, snapshot = access;
  const current = () => page === 'access' && accessId === selected && access === snapshot;
  accessTimer = setTimeout(async () => {
    if (!current()) return;
    if (busy || document.hidden || document.querySelector('dialog[open]')) return watchAccess(4000);
    const reply = await api.fleetAccess({ id: selected }).catch(() => null);
    if (!current()) return;
    if (busy || !reply?.result || JSON.stringify(reply.result) === JSON.stringify(snapshot))
      return watchAccess(4000);
    access = reply.result;
    render();
  }, delay);
}

function render(next = page) {
  const change = page !== next;
  if (defaultsDraft && defaultsDraft.account !== state.account) defaultsDraft = undefined;
  if (state.project) projectDraft = '';
  const previous = document.activeElement;
  const before = previous?.closest('button[data-key]');
  const canRestore = !change && before;
  if (change && page === 'dev') deployment = undefined;
  if (change && page === 'fleet') {
    machineDetails.clear();
  }
  // Keep the live region outside the part of the page being replaced.
  if ($('#notice').closest('main')) notice('');
  if (change && page === 'local-help' && next !== 'pair') resumeInputs = undefined;
  page = next;
  if (live.page && live.page !== page) live.close();
  document.body.classList.toggle('native', nativePages.has(page));
  const inSetup = setupPages.has(page) || page === 'authorizing' && setupPages.has(signInFrom);
  document.body.classList.toggle('desktop-setup', inSetup);
  document.body.classList.toggle('onboarding', inSetup);
  $('nav').hidden = inSetup;
  const direct = page === 'dashboard';
  document.body.classList.toggle('direct', direct);
  if (change || !state.dashboard?.navigation) expandRail(false);
  drawFrame();
  $('main').innerHTML = pages[page]();
  watchAccess();
  updateForms();
  if (live.page) live.settle();
  if (change) {
    window.scrollTo(0, 0);
    if (!direct || state.dashboard?.failed) $('main').focus({ preventScroll: true });
  } else if (canRestore) {
    const { key, id } = before.dataset;
    (actionButton(key, id) || $('main')).focus({ preventScroll: true });
  } else if (previous?.form?.id) {
    const form = document.getElementById(previous.form.id);
    form?.querySelector('button:not([type=button])')?.focus({ preventScroll: true });
  }
}

function rememberForm() {
  const inputs = [...document.querySelectorAll('input,select')].map((el) => ({
    name: el.name,
    form: el.form?.id,
    value: el.value,
    checked: el.checked,
    focus: el === document.activeElement,
  }));
  const details = [...document.querySelectorAll('details[id]')].map(d => [d.id, d.open]);
  const original = $('#defaults')?.dataset.edited && $('#defaults').dataset.original;
  return () => {
    if (original && $('#defaults')) Object.assign($('#defaults').dataset, { original, edited: 'true' });
    for (const [id, open] of details) {
      const current = document.getElementById(id);
      if (current) current.open = open;
    }
    for (const input of inputs) {
      const form = input.form && document.getElementById(input.form);
      if (!form) continue;
      const el = [...form.elements].find(e => e.name === input.name && (e.type !== 'radio' || e.value === input.value));
      if (!el) continue;
      if (el.type !== 'radio') el.value = input.value;
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = input.checked;
      if (input.focus) el.focus({ preventScroll: true });
    }
    updateForms();
  };
}

// Every change of state comes in here. What may no longer be seen is dropped
// first, before any page or menu can draw it.
function accept(next, whole) {
  const known = !state || !('account' in next) || next.account === state.account;
  const seen = state?.machines.filter(readable).map(m => m.id) ?? [];
  if (whole) state = next;
  else Object.assign(state, next);
  const machine = id => state.machines.find(m => m.id === id);
  const lost = seen.filter(id => !readable(machine(id)));
  live.withdraw(!known);
  settings.withdraw(!known);
  switching.withdraw(!known);
  findAnything.refresh();
  if (!known || !machine(terminalId)?.origin || !readable(machine(terminalId))) services = loadingServices = undefined;
  if (known && !lost.length) return;
  // What is on screen goes too, whatever would hold back an ordinary redraw.
  pendingRedraw = withdrawn = true;
  accountMoved ||= !known;
  const asking = $('#disconnect-fleet');
  if (asking.open && (!known || lost.includes(accessId))) asking.close('stay');
}
async function send(action, value) {
  const reply = await api[action](value);
  accept(reply.state, true);
  if (reply.error) throw new Error(reply.error);
  return reply.result;
}
// A finished setup opens the overview. Remaining first-run steps, chosen one
// by one, are still the dashboard's own guide.
async function openOwn(id) {
  if (!state.machines.find(m => m.id === id)?.setupStep) return show('overview', id);
  await send('dashboard', id);
  live.scope = id;
  render('dashboard');
}
async function enterRemote(next) {
  if (!await send('desktopSetup', { action: 'remote' })) return;
  targetFolder = target = undefined;
  render(next);
}
async function loadServices() {
  const id = terminalId;
  const token = loadingServices = Symbol();
  const filter = $('#filter-services')?.value;
  const here = () => loadingServices === token && terminalId === id && terminalMode === 'tubs' && page === 'terminal';
  render();
  try {
    const reply = await api.services(id);
    if (!here()) return;
    if (reply.error) throw new Error(reply.error);
    services = reply.result;
    loadingServices = undefined;
    render();
    if (filter && $('#filter-services')) {
      $('#filter-services').value = filter;
      filterServices(filter);
    }
  } catch (error) {
    if (!here()) return;
    services = loadingServices = undefined;
    render();
    notice(error.message, true, 'services');
  }
}
// Go to a native page, for the whole fleet or for one machine. An open
// dashboard keeps running behind it.
async function show(next, scope = live.scope, name) {
  if (state.dashboard && !state.dashboard.failed) await send('park', 'workspace');
  if (!state.machines.length) return render('fleet');
  if (scope !== 'fleet' && !state.machines.some(m => m.id === scope)) {
    // An app is only ever opened on the machine it was chosen on.
    if (name) {
      await show('tubs', 'fleet');
      return notice('This machine is no longer in your fleet.', true);
    }
    scope = 'fleet';
  }
  if (state.machines.length === 1) scope = state.machines[0].id;
  const same = page === next;
  if (next === 'settings') {
    live.scope = scope;
    void api.remember({ id: scope, page: next });
    void settings.load();
  } else live.open(next, scope, name);
  render(next);
  if (same) window.scrollTo(0, 0);
}
// End what only makes sense on the page being left. False when a person
// decides to stay.
async function leave() {
  if (['waiting', 'found', 'paired'].includes(state.pairing?.state) && !await confirmChange($('#leave-setup'))) return false;
  if (state.pairing || page === 'authorizing') await send('cancel');
  if (page === 'host') {
    if (!await send('sshStop')) return false;
    hostTerminal.dispose();
  }
  if (state.review) await send('review');
  beforePair = undefined;
  notice('');
  return true;
}
// After signing in, go straight to the dashboard.
async function settled() {
  const problem = await send('desktopSetup', { action: 'leaders' }).then(() => undefined, error => error);
  if (!await send('desktopSetup', { action: 'remote' })) return;
  targetFolder = target = undefined;
  await show('overview', 'fleet');
  if (problem && !connectionNote()) notice(problem.message, true);
}
async function act(key, id, form) {
  if (key.startsWith('live-') && live.handle(key, id)) return;
  if (key.startsWith('setting') && page === 'settings') return settings.handle(key, id);
  if (key === 'switch') return void switching.open();
  if (key === 'find') return void (busy || findAnything.open());
  if (busy && !(key === 'cancel' && page === 'authorizing')) return;
  if (key === 'more-tools') return expandRail(!expanded);
  expandRail(false);
  if (key !== 'startHere' && key !== 'checkHere') openHere = false;
  resumeView = undefined;
  if (key !== 'signIn') signingIn = undefined;
  const restore = rememberForm();
  const start = page;
  const current = (busy = Symbol());
  try {
    if (key === 'setup-custom') {
      setup = { ...setup, mode: 'full', custom: true };
      return render('device');
    }
    if (key === 'choose-mode') {
      setup = { mode: form.mode === 'full' ? 'full' : 'remote' };
      if (setup.mode === 'remote') {
        if (!state.account) return render('setup-remote');
        if (!state.remote) await send('discover').catch(() => {});
        return await settled();
      }
      if (state.hasController) key = 'setup-full';
      else return render('setup-here');
    }
    if (key === 'run-here') {
      await send('desktopSetup', { action: 'open' });
      setup = { mode: 'full', again: true };
      return render('setup-here');
    }
    if (key === 'start-local' || key === 'start-full' || key === 'setup-full' && start === 'setup-auto') {
      if (key !== 'setup-full') {
        setup.source = key === 'start-full' && state.account && state.remote ? 'connect' : 'local';
        setup.remote = form?.remote === 'on';
      }
      await send('desktopSetup', { action: 'quick', source: setup.source, remote: setup.remote });
      openHere = true;
      return render('setup-auto');
    }
    if (key === 'open-own') return await openOwn(id);
    if (key === 'resume-view') return await show(form.page, form.id, form.name);
    if (key === 'scope-signed-in') return await show('overview', id);
    if (['go-overview', 'go-tubs', 'go-settings'].includes(key)) {
      if (!await leave()) return;
      return await show(key.slice(3), viewing());
    }
    if (key === 'go-back') {
      if (openedFrom?.page === 'dev') return render('dev');
      return await show(openedFrom?.page ?? 'tubs', openedFrom?.scope ?? live.scope);
    }
    // From a tub's files, settings or terminal to the page it was opened from.
    if (key === 'back-app') return await show('app', cameFrom.id, cameFrom.name);
    if (key === 'scope') {
      if (page === 'dashboard' && id === viewing()) return;
      if (!await leave()) return;
      if (start === 'terminal' && id !== 'fleet') {
        terminalId = live.scope = id;
        services = sshDraft = loadingServices = undefined;
        terminalMode = terminalFor(id);
        render('terminal');
        if (terminalMode === 'tubs') void loadServices();
        return;
      }
      // The page stays the same and only the machine changes.
      const at = start === 'dashboard' ? state.dashboard?.navigation?.current : start;
      return await show(['overview', 'tubs', 'settings'].includes(at) ? at : 'overview', id);
    }
    if (key === 'machine-details') {
      if (!await leave()) return;
      render('fleet');
      machineDetails.add(id);
      render();
      return document.getElementById('details-' + id)?.closest('section').scrollIntoView({ block: 'nearest' });
    }
    if (key === 'section') {
      const slash = id.lastIndexOf('/'), machine = id.slice(0, slash);
      if (!await leave()) return;
      if (await send('section', { id: machine, key: id.slice(slash + 1) })) {
        live.scope = machine;
        render('dashboard');
      }
      return;
    }
    if (key === 'open') {
      if (!await leave()) return;
      const slash = id.lastIndexOf('/'), machine = slash < 0 ? id : id.slice(0, slash);
      const m = state.machines.find(m => m.id === machine);
      // The machine's own sign-in is the one page Desktop can't draw.
      if (m?.origin && !m.owned && m.status === 'Sign in' && m.remoteStatus !== 'online') { key = 'dashboard'; id = machine; }
      else {
        if (slash < 0) return await show('overview', machine);
        if (start !== 'app') openedFrom = nativePages.has(start) ? { page: start, scope: live.scope } : undefined;
        return await show('app', machine, id.slice(slash + 1));
      }
    }
    if (key === 'change-mode' || key === 'edit-device') {
      setup = { edit: key === 'edit-device' };
      await send('desktopSetup', { action: 'open' });
      return render(key === 'edit-device' ? 'device' : 'welcome');
    }
    if (key === 'device-profile') {
      await send('desktopSetup', { action: 'device', device: form });
      if (setup.edit) {
        await send('desktopSetup', { action: 'cancel' });
        return render('defaults');
      }
      await send('desktopSetup', { action: 'check' });
      return render('setup-full');
    }
    if (key === 'setup-back' || key === 'setup-cancel') {
      const connect = setup.mode === 'remote' ? 'setup-remote' : 'setup-connect';
      if (key === 'setup-back') {
        if (start === 'setup-role') return render(setup.source === 'direct' ? 'setup-direct' : connect);
        if (start === 'setup-direct') return render(connect);
        if (start === 'setup-connect') return render('setup-full');
        if (start === 'device') return render('setup-here');
        if (start === 'setup-here' && !setup.again || start === 'setup-remote') return render('welcome');
        if (start !== 'setup-here') {
          await send('desktopSetup', { action: 'back' });
          return render(setup.custom ? 'device' : state.hasController ? 'welcome' : 'setup-here');
        }
      }
      await send('desktopSetup', { action: 'cancel' });
      return render(start === 'setup-here' ? 'fleet' : 'defaults');
    }
    if (key === 'setup-full' || key === 'restore-engine') {
      if (key === 'restore-engine') await send('desktopSetup', { action: 'open' });
      setup = { ...setup, mode: 'full' };
      await send('desktopSetup', { action: 'check' });
      return render('setup-full');
    }
    if (['docker-guide', 'docker-install', 'docker-use', 'docker-start'].includes(key)) {
      await send('desktopSetup', { action: key.slice(7) });
      return;
    }
    if (key === 'setup-connect' || key === 'setup-direct') return render(key);
    if (key === 'setup-remote') {
      setup = { mode: 'remote' };
      return render(key);
    }
    if (key === 'setup-show') {
      await send('discover');
      return render();
    }
    if (key === 'join-leader') {
      if (setup.mode === 'remote') {
        const machine = await send('attach', { origin: form.address, leader: true });
        if (!await send('desktopSetup', { action: 'remote' })) return;
        if (await send('dashboard', machine)) {
          signingIn = live.scope = machine;
          return render('dashboard');
        }
        return render('fleet');
      }
      const invite = await send('desktopSetup', { action: 'invite', address: form.address.trim() });
      setup.host = invite.host;
      setup.standby = invite.standby;
      setup.source = 'direct';
      return render('setup-role');
    }
    if (key === 'setup-cloud' || key === 'setup-solo') {
      setup.source = key === 'setup-cloud' ? 'connect' : 'local';
      if (setup.source === 'connect') await send('desktopSetup', { action: 'leaders' });
      return render('setup-role');
    }
    if (key === 'setup-fleet') return await settled();
    if (key === 'setup-later') return await enterRemote('fleet');
    if (key === 'setup-existing') {
      if (await send('desktopSetup', { action: 'existing' })) render('dashboard');
      return;
    }
    if (key === 'retry-link') {
      await send('desktopSetup', { action: 'retry-link' });
      if (state.computer.linkError) return render(start);
      return await openOwn(state.computer.id);
    }
    if (key === 'setup-create' || key === 'setup-resume') {
      if (!await send('desktopSetup', { action: 'full', role: form?.role, source: setup.source, syncDefaults: !!form?.syncDefaults, separate: !!state.computer?.existing })) return;
      targetFolder = target = undefined;
      if (state.computer.stage === 'running') return await openOwn(state.computer.id);
      openHere = true;
      return render('setup-starting');
    }
    if (key === 'agentBrief') {
      await send('agentBrief');
      return notice('Agent instructions copied');
    }
    if (key === 'terms') return showTerms();
    if (key === 'return-access') {
      await send('park', false);
      return render(state.dashboard ? 'dashboard' : 'fleet');
    }
    if (key === 'access') {
      if (start === 'dashboard') {
        if (state.dashboard?.id !== id) return;
        await send('park', true);
      }
      accessId = id;
      accessFrom = start;
      access = await send('fleetAccess', { id }).catch(() => null);
      return render('access');
    }
    if (key === 'leave-fleet') {
      accessId = id;
      if (!(await confirmDisconnect('hide'))) return;
      notice('');
      document.body.classList.add('busy');
      const { name, retiring } = await send('fleetAccess', { id, scope: 'hide', confirmed: true });
      render('fleet');
      return notice(retiring ? name + ' leaves Fleet as soon as it can reach Connect.' : name + ' was removed from Fleet.');
    }
    if (key === 'know-control') {
      await send('knowControl');
      return render();
    }
    if (['enable-connect', 'allow-access', 'revoke-access'].includes(key)) {
      const scope = key === 'revoke-access' ? 'revoke' : key === 'allow-access' || form?.manage === 'on' ? 'manage' : 'show';
      const confirmed = scope === 'revoke';
      if (confirmed && !(await confirmDisconnect(scope))) return;
      notice('');
      document.body.classList.add('busy');
      access = await send('fleetAccess', { id: accessId, scope, confirmed, role: form?.role,
        agree: key === 'enable-connect' && !access.agreed, terms: termsVersion });
      // Someone else took it out of Fleet at the same moment.
      if (access.ended === 'hide') {
        render('fleet');
        return notice(access.name + ' was removed from Fleet.');
      }
      return render();
    }
    if (key === 'updateHere') {
      openHere = false;
      await send('updateHere');
      return render('fleet');
    }
    if (key === 'startHere' || key === 'checkHere' || key === 'stopHere') {
      openHere = key !== 'stopHere';
      notice('');
      await send(key, state.computer.name);
      return render('fleet');
    }
    if (key === 'resumeHere' || key === 'useExisting') {
      if (await send(key, start === 'dashboard') === 'native') return await show('overview', id || state.computer.id);
      return render('dashboard');
    }
    if (key === 'nearby-mode') {
      await send('nearbyMode', !state.nearbyEnabled);
      return render();
    }
    if (key === 'nearby' || key === 'pair-hint') {
      if (state.pairing || page === 'host' || state.review) return;
      notice('');
      if (key === 'nearby') await send('park', true);
      else await send('pairHint', id);
      if (start !== 'nearby') beforePair = { start, restore, scroll: window.scrollY };
      if (key === 'nearby') return render('nearby');
      source = 'website';
      mode = 'local';
      render('pair');
      $('#code input')?.focus();
      return;
    }
    if (key === 'details') {
      const seen = machineDetails;
      const trigger = actionButton(key, id);
      if (seen.has(id)) seen.delete(id);
      else seen.add(id);
      trigger.setAttribute('aria-expanded', String(seen.has(id)));
      document.getElementById(trigger.getAttribute('aria-controls')).hidden = !seen.has(id);
      return;
    }
    if (['waiting', 'found', 'paired'].includes(state.pairing?.state) &&
        (key.startsWith('machine-') || ['dashboard', 'cancel', 'fleet', 'defaults', 'dev', 'account', 'add', 'terminal'].includes(key)) &&
        !(await confirmChange($('#leave-setup')))) return;
    notice('');
    document.body.classList.add('busy');
    if (page === 'host') {
      if (!(await send('sshStop'))) return;
      hostTerminal.dispose();
      render('terminal');
      if (key === 'sshStop') return;
    }
    if (key.startsWith('machine-')) {
      if (state.pairing || start === 'authorizing') await send('cancel');
      if (state.review) await send('review');
      const nav = state.dashboard?.navigation;
      const section = key.slice(8);
      // Returning through the selected tab must preserve the current tub,
      // editor or dialog instead of routing back to its parent list.
      const action = start !== 'dashboard' && section === nav?.current ? 'resume' : section;
      await send('navigate', { id: state.dashboard?.id, key: action });
      beforePair = undefined;
      return render('dashboard');
    }
    if (key === 'terminal') {
      terminalId = id || (viewing() !== 'fleet' ? viewing() : '') || suggestTerminal();
      terminalMode = terminalFor(terminalId);
      sshDraft = undefined;
      services = undefined;
    }
    if (key === 'ssh' || key === 'tubs' || key === 'terminal-instance') {
      if (key === 'terminal-instance') {
        terminalId = live.scope = id;
        services = sshDraft = undefined;
        terminalMode = terminalFor(id);
      } else {
        const fields = $('#sshStart')?.elements;
        if (fields) sshDraft = { host: fields.host.value, port: fields.port.value, user: fields.user.value, remember: fields.remember?.checked };
        terminalMode = key === 'ssh' ? 'host' : 'tubs';
        terminalChoices.set(terminalId, terminalMode);
      }
      loadingServices = undefined;
      render('terminal');
      if (terminalMode === 'tubs') void loadServices();
      if (key === 'terminal-instance') $('#terminal-instance').focus();
      return;
    }
    if (key === 'services') return void loadServices();
    if (key === 'openTub') {
      const slash = id.lastIndexOf('/');
      if (await send('openTub', { id: id.slice(0, slash), name: id.slice(slash + 1) })) {
        live.scope = id.slice(0, slash);
        if (start === 'app') cameFrom = { id: id.slice(0, slash), name: id.slice(slash + 1) };
        render('dashboard');
      }
      return;
    }
    if (key === 'app-terminal') {
      const [machine, name, service] = id.split('/');
      if (await send('service', { id: machine, name, service })) {
        live.scope = machine;
        cameFrom = { id: machine, name };
        render('dashboard');
      }
      return;
    }
    if (key === 'service') {
      if (await send('service', { id: terminalId, ...services[Number(id)] })) {
        live.scope = terminalId;
        render('dashboard');
      }
      return;
    }
    if (key === 'sshStart') {
      destination = form.user + '@' + form.host + ' · ' + form.port;
      render('host');
      if (await hostTerminal.connect(() => send('sshStart', { ...form, id: terminalId, remember: form.remember === 'on' }))) {
        sshDraft = undefined;
        return;
      }
      hostTerminal.dispose();
      render('terminal');
      return restore();
    }
    if (key === 'dashboard' && state.pairing) await send('cancel');
    if (key === 'dashboard' && state.review) await send('review');
    if ((key === 'return-pair' || key === 'cancel') && beforePair) {
      if (state.pairing) await send('cancel');
      const back = beforePair;
      beforePair = resumeInputs = undefined;
      render(back.start === 'dashboard' && !state.dashboard ? 'fleet' : back.start);
      back.restore();
      window.scrollTo(0, back.scroll);
      if (state.dashboard) await send('park', back.start === 'dashboard' ? false : 'workspace');
      return;
    }
    if (key === 'cancel') {
      await send('cancel');
      render(start === 'authorizing' ? signInFrom : 'add');
      if (start === 'authorizing') resumeInputs?.();
      resumeInputs = undefined;
      return;
    }
    if (['fleet', 'defaults', 'dev', 'account', 'add', 'terminal'].includes(key)) {
      beforePair = undefined;
      if (state.pairing || start === 'authorizing') await send('cancel');
      if (state.dashboard) await send('park', 'workspace');
      if (state.review) await send('review');
      if (key === 'dev' || key === 'fleet') await send('refresh');
      render(key);
      if (key === 'terminal' && terminalMode === 'tubs') void loadServices();
      return;
    }
    if (key === 'desktop' || key === 'website') {
      source = key;
      mode = 'local';
      return render('connection');
    }
    if (key === 'connect' || key === 'local-mode') {
      mode = key === 'connect' ? 'connect' : 'local';
      return render();
    }
    if (key === 'local-help' && state.pairing) resumeInputs = restore;
    if (['connection', 'edit-defaults', 'local-help'].includes(key)) return render(key);
    if (key === 'existing' || key === 'link') {
      linking = id || undefined;
      return render('existing');
    }
    if (key === 'resume') {
      render('pair');
      resumeInputs?.();
      resumeInputs = undefined;
      return;
    }
    if (key === 'retry') {
      await send('cancel');
      beforePair = undefined;
      return render('connection');
    }
    if (key === 'signIn') {
      signInFrom = start;
      resumeInputs = restore;
      render('authorizing');
      await send('signIn');
      if (start === 'setup-connect' && busy === current && state.account) {
        resumeInputs = undefined;
        await send('desktopSetup', { action: 'leaders' });
        setup.source = 'connect';
        return render('setup-role');
      }
      if (start === 'setup-remote' && busy === current && state.account) {
        resumeInputs = undefined;
        return await settled();
      }
      if (start === 'access' && busy === current) access = await send('fleetAccess', { id: accessId }).catch(() => null);
      if (busy === current) {
        render(start);
        restore();
        resumeInputs = undefined;
      }
      return;
    }
    if (key === 'begin') {
      resumeInputs = undefined;
      commandCopied = false;
      await send('begin', { source, mode, preferences: state.preferences });
      return render('pair');
    }
    if (key === 'command' || key === 'password') {
      await send('copy', key);
      if (key === 'command') commandCopied = true;
      render();
      restore();
      if (key === 'command') notice('Command copied');
      return;
    }
    if (key === 'code' || key === 'address') {
      await send('match', { method: key, value: form.value.trim() });
      render('pair');
      if (key === 'address') restore();
      return;
    }
    if (key === 'forward') {
      await send('copyForward', { host: form.host.trim(), user: form.user.trim(), port: $('#forward').dataset.port });
      return notice('SSH command copied');
    }
    if (key === 'finish') {
      ready = await send('finish', { ...form, confirmed: form.confirmed === 'on',
        scope: form.enroll === 'on' ? form.manage === 'on' ? 'manage' : 'show' : undefined });
      if (state.dashboard) await send('park', 'workspace');
      beforePair = undefined;
      return render('ready');
    }
    if (key === 'attach') {
      const machine = await send('attach', { origin: form.origin.trim(), id: linking });
      const opened = await send('dashboard', machine);
      signingIn = machine;
      if (opened) live.scope = machine;
      beforePair = undefined;
      return render(opened ? 'dashboard' : 'fleet');
    }
    if (key === 'discard-defaults') {
      defaultsDraft = undefined;
      render();
      $('#defaults input:checked')?.focus({ preventScroll: true });
      return;
    }
    if (key === 'save') {
      await send('save', { original: JSON.parse($('#defaults').dataset.original), preferences: {
        version: 1,
        view: form.view,
        overview: form.overview,
        advanced: form.advanced === 'true',
        ...(form.webChoice ? { webChoice: form.webChoice } : {}),
      } });
      defaultsDraft = undefined;
      notice(state.syncing ? 'Defaults saved' : 'Defaults saved locally');
      return render(start === 'edit-defaults' ? 'connection' : 'defaults');
    }
    if (key === 'retryKeychain') {
      await send('retryKeychain');
      return render(start);
    }
    if (key === 'refresh') return await send('refresh');
    if (key === 'discover') {
      await send('discover');
      return render(start === 'access' || start === 'account' ? start : 'fleet');
    }
    if (['get', 'put', 'pull', 'delete', 'off'].includes(key)) {
      const editing = $('#defaults')?.dataset.edited;
      if (editing && key !== 'off') {
        notice('Save your changes before syncing.', true, 'save');
        return;
      }
      const before = summary(state.preferences);
      await send('sync', { action: key, revision: state.cloud?.revision, machine: id || undefined });
      render();
      if (state.syncing === 'synced' && before !== summary(state.preferences)) notice(state.leaderSync ? 'Using your fleet defaults' : 'Using your cloud defaults');
      if (editing) restore();
      return;
    } else if (['open-folder', 'reload', 'create'].includes(key)) {
      deployment = undefined;
      await send('project', { action: { create: 'new', 'open-folder': 'open' }[key] ?? key, name: form?.name });
    } else if (key === 'review' || key === 'discard') {
      deployment = undefined;
      await send('review', key === 'review' ? target : null);
    } else if (key === 'deploy') {
      const reviewed = state.review, { name } = state.project;
      if (await send('deploy', reviewed.nonce)) {
        // Straight to the tub, where its state and logs show how it goes.
        deployment = reviewed;
        openedFrom = { page: 'dev' };
        return await show('app', reviewed.id, name);
      }
      // The name was taken in the meantime. Ask again, as an update.
      render();
    } else if (
      [
        'signOut',
        'disconnect',
        'portal',
        'permissions',
        'dashboard',
        'remove',
        'local',
        'folder',
        'preview',
      ].includes(key)
    ) {
      const result = await send(key, id);
      if (key === 'dashboard' || key === 'permissions') {
        if (result) {
          beforePair = undefined;
          live.scope = id;
          if (state.machines.find(m => m.id === id)?.status === 'Sign in') signingIn = id;
          return render('dashboard');
        }
        return;
      }
      if (key === 'local') {
        notice('Finish setup in your browser, then add the existing machine.');
        return render('add');
      }
    }
    render();
  } catch (error) {
    if (busy !== current) return;
    if (page === 'host' && key === 'sshStart') {
      hostTerminal.dispose();
      render('terminal');
    } else render(page === 'authorizing' ? start : page);
    restore();
    // A blocking error would prevent the next background refresh from
    // clearing the inline status when the dashboard comes back.
    if (key === 'discover' && state.unavailable && (page === 'account' || page === 'fleet'))
      return notice('Still unavailable. Tubs will keep trying.');
    notice(error.message, true, key, id);
  } finally {
    if (busy === current) {
      busy = null;
      document.body.classList.remove('busy');
      flushBackground();
    }
  }
}

document.addEventListener('keydown', event => {
  if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && !event.altKey &&
      !event.shiftKey && !event.repeat && !document.querySelector('dialog[open]') &&
      !setupPages.has(page) && !['host', 'authorizing'].includes(page) && state && !state.pairing) {
    event.preventDefault();
    if (embedded()?.navigation?.keys.includes('search')) void act('machine-search');
    else void act('find');
  } else if (event.key === 'Escape' && expanded) {
    expandRail(false);
    $('.more-tools')?.focus();
  } else if (event.key === 'ArrowDown' && event.target.id === 'machine-switcher') {
    event.preventDefault();
    if (!event.repeat) act('switch');
  }
});
document.addEventListener('click', (event) => {
  const b = event.target.closest('button[data-key]');
  if (!b) return;
  const done = act(b.dataset.key, b.dataset.id);
  if (b.closest('#switch-menu')) void Promise.resolve(done).then(switching.settle);
});
document.addEventListener('submit', (event) => {
  if (event.target.method === 'dialog') return;
  event.preventDefault();
  const f = event.target;
  const fields = Object.fromEntries(new FormData(f));
  act(f.id === 'defaults' ? 'save' : f.id, '', fields);
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'terminal-instance') act('terminal-instance', event.target.value);
});
document.addEventListener('input', (event) => {
  const el = event.target;
  if (el.form?.id === 'device-profile' && el.name !== 'name') {
    $('#device-sample').className = 'device-look ' + lookClass(Object.fromEntries(new FormData(el.form)));
  }
  if (el.form?.id === 'device-profile' && el.name === 'name') {
    const hint = $('#machine-name');
    const normalized = el.value.trim().toLowerCase().replace(/\s+/g, '-');
    hint.hidden = !normalized || normalized === el.value || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(normalized);
    hint.textContent = hint.hidden ? '' : 'Shown in Fleet as ' + normalized;
  }
  if (el.id === 'filter-services') return filterServices(el.value);
  // Only the local site name and display choices follow a tab switch.
  // Never retain a code, credential or setup permission as a workspace draft.
  if (el.form?.id === 'create') projectDraft = el.value;
  if (el.form?.id === 'defaults') {
    el.form.dataset.edited = 'true';
    if (page === 'defaults') defaultsDraft = {
      account: state.account, original: el.form.dataset.original, choices: Object.fromEntries(new FormData(el.form)),
    };
  }
  if (el.form?.id === 'finish' && el.name === 'invitation' && el.value)
    el.form.elements.role.value = el.value.endsWith('&standby=1') ? 'leader' : 'node';
  if (el.form?.id === 'code')
    el.value = el.value
      .replace(/\D/g, '')
      .slice(0, 8)
      .replace(/^(\d{4})(\d+)/, '$1 $2');
  if (el.getAttribute('aria-invalid')) {
    el.removeAttribute('aria-invalid');
    el.removeAttribute('aria-describedby');
    notice('');
  }
  updateForms();
  if (el.id === 'target') {
    deployment = undefined;
    target = el.value;
    if ($('#deployment-result')) {
      render();
      $('#target')?.focus({ preventScroll: true });
    } else $('[data-key="review"]').disabled = !target;
  }
});
api.choose((key, id) => {
  if (!setupPages.has(page)) void act(key, id);
});
api.background((patch) => {
  if (!state) return;
  const snapshot = value => JSON.stringify(value, (k, v) => k === 'lastContact' || k === 'leaderChecked' ? undefined : v);
  const updated = Object.keys(patch).some(k => snapshot(patch[k]) !== snapshot(state[k]));
  // Changing download progress must not steal focus from Back or restart
  // the screen reader's status announcement on every percentage point.
  const download = ['setup-full', 'setup-auto'].includes(page) && $('main .engine-progress progress');
  if (download && patch.computer?.stage === 'installing' && Number.isInteger(patch.computer.percent) &&
      state.computer?.stage === 'installing' && patch.computer.title === state.computer.title) {
    accept(patch);
    download.value = patch.computer.percent;
    download.nextElementSibling.textContent = patch.computer.percent + '%';
    return;
  }
  const leaders = rows => rows?.map(row => row.leader && [row.id, row.name, row.leader.active, row.leader.group]).filter(Boolean);
  const choicesChanged = ('machines' in patch && snapshot(leaders(patch.machines)) !== snapshot(leaders(state.machines))) ||
    ['preferences', 'syncing', 'account', 'cloud', 'leaderSync'].some(k =>
    k in patch && snapshot(patch[k]) !== snapshot(state[k]));
  accept(patch);
  if (withdrawn && !['defaults', 'edit-defaults'].includes(page)) return flushBackground();
  if (!updated) return;
  if (choicesChanged && page === 'connection' && $('#setup-defaults'))
    $('#setup-defaults').textContent = summary(state.preferences);
  if (choicesChanged && !busy && (page === 'defaults' || page === 'edit-defaults')) {
    const restore = $('#defaults')?.dataset.edited && rememberForm();
    const open = $('#sync-options')?.open;
    render();
    if (restore) restore();
    if (open && $('#sync-options')) $('#sync-options').open = true;
    return;
  }
  // An advertisement must never re-create a form, move the caret or
  // replace an active console. Only update the nearby affordance.
  if (patch.hints) {
    const nearby = $('#nearby');
    if (state.dashboard) drawFrame();
    else if (nearby) nearby.innerHTML = nearbyButton();
    if (page === 'nearby' && !busy) render();
    return;
  }
  const accountChanged = ['setup-here', 'setup-connect', 'setup-remote'].includes(page) && (choicesChanged || 'restoring' in patch || 'keychainPaused' in patch || 'unavailable' in patch);
  if (setupPages.has(page) && !patch.computer && !accountChanged) return;
  pendingRedraw = true;
  flushBackground();
});
// The dashboard was only opened to sign in. Once Fleet can read the machine
// with that session, its own page takes over.
function refreshNative(force) {
  if (!state.machines.length) return render('fleet');
  if (page === 'settings') return settings.refresh();
  live.refresh(force);
}
// A machine's access details, a review for it and a chosen destination only
// hold while that machine does.
function refreshAccess() {
  const m = state.machines.find(m => m.id === accessId), moved = accountMoved || access?.ended;
  if (!m) return render('fleet');
  if (access?.ended && !readable(m)) return;
  if (m.access === 'off') access = { ended: 'revoke', name: m.name };
  else if (!readable(m)) access = null;
  else {
    if (moved) void api.fleetAccess({ id: m.id }).catch(() => null).then(reply => {
      if (page !== 'access' || accessId !== m.id || busy) return;
      access = reply?.result ?? null;
      render();
    });
    return;
  }
  render();
}
const signedIn = () => signingIn && state.dashboard?.id === signingIn && state.dashboard.navigation &&
  state.machines.find(m => m.id === signingIn)?.direct;
function flushBackground() {
  const forced = withdrawn, error = $('#notice.error') && said;
  if (!pendingRedraw || busy && !(forced && nativePages.has(page)) || error && !forced) return;
  pendingRedraw = withdrawn = false;
  redraw(forced);
  accountMoved = false;
  // The message was not about what went, or explains it.
  if (error && !$('#notice.error')) notice(...error);
}
function redraw(forced) {
  if (nativePages.has(page)) {
    drawFrame();
    return refreshNative(forced);
  }
  if (state.computer?.stage === 'running' && !state.computer.linkError && !state.computer.finishing && openHere && !state.pairing &&
      (['setup-starting', 'setup-auto'].includes(page) || page === 'fleet' && !state.dashboard && !resumeView))
    return void act('open-own', state.computer.id);
  // Pick up where the window was closed, once that machine is known.
  if (page === 'fleet' && resumeView) {
    const { id, page: at, name } = resumeView, last = state.machines.find(m => m.id === id);
    if (id === 'fleet' ? state.machines.length : last && (!last.owned || state.computer?.stage === 'running') && last.status !== 'Unchecked') {
      if (last?.owned && last.setupStep) return void act('open-own', id);
      return void act('resume-view', '', { page: name ? 'app' : at === 'app' || !at ? 'overview' : at, id, name });
    }
  }
  if (page === 'dashboard' && signedIn()) return void act('scope-signed-in', signingIn);
  drawFrame();
  if (page === 'terminal') return refreshTerminal();
  // Also when another device turned it back on, or took it out of Fleet.
  if (page === 'access' && (forced || access?.ended)) return refreshAccess();
  if (page === 'dev' && state.review && forced) {
    const m = state.machines.find(m => m.id === state.review.id);
    if (accountMoved || !readable(m)) return void act('discard');
  }
  if (['setup-here', 'setup-auto', 'setup-full', 'setup-remote', 'setup-connect', 'setup-starting', 'fleet', 'account'].includes(page) ||
      (page === 'dev' && state.project && !state.review && (forced || document.activeElement?.id !== 'target'))) {
    const restore = rememberForm(), choosing = document.activeElement?.id === 'target';
    render();
    restore();
    if (choosing) $('#target')?.focus({ preventScroll: true });
  }
}
api.subscribe((next) => {
  const restore = rememberForm();
  accept(next, true);
  if (page === 'dashboard') {
    if (signedIn() && !busy) return void act('scope-signed-in', signingIn);
    if (signingIn && state.dashboard?.navigation) void api.refresh();
    return render(state.dashboard ? 'dashboard' : 'fleet');
  }
  drawFrame();
  if (withdrawn && !['pair', 'local-help'].includes(page)) return flushBackground();
  if (page === 'terminal' && !busy) return refreshTerminal();
  if (nativePages.has(page)) return refreshNative();
  if (page === 'pair' || (page === 'local-help' && state.pairing?.state === 'paired')) {
    const error = $('#notice.error');
    const message = error?.querySelector('span')?.textContent;
    const form = error?.closest('form')?.id;
    render('pair');
    restore();
    if (form && message && document.getElementById(form)) notice(message, true, form);
  }
});
await send('read');
// Return to where the window was closed. The first time, that is everything.
if (state.desktopMode !== null) resumeView = state.lastView?.page === 'fleet' ? undefined : state.lastView ?? { id: 'fleet', page: 'overview' };
if (state.lastView) openHere = false;
render(state.desktopMode === null ? 'welcome' : 'fleet');
flushBackground();
