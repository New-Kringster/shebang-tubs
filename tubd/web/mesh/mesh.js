// shebang mesh: the owner's controller for their mesh hub. Pages: the map
// (Topology), Machines, Rules, Traffic, Assist and Settings. Everything goes
// through /v1/hub, the same API agents use.
import { createMap } from './map.js';
import { endpointPicker, rackColor, validColor, vlanColors, vlanInk } from './vlan.js';
import { ago, api, bytes, clear, confirmAction, copyable, dialog, deviceLabel, failed, field, glyph, h, machineIcon, ms, osName, ownHead, hosted, pathOf, pathSentence, portsLabel, rate, RELAY_WHY, s, selectorLabel, statusDot, toast, until, whenSignedOut } from './ui.js';

const PAGES = [
  { id: 'topology', path: '/mesh/', label: 'Network center', icon: 'M4 6h5v4H4zM15 6h5v4h-5zM9.5 15h5v4h-5zM6.5 10v2.5h11V10M12 12.5V15' },
  { id: 'devices', path: '/mesh/devices', label: 'Machines', icon: 'M4 5h16v10H4zM9 19h6M12 15v4' },
  { id: 'rules', path: '/mesh/rules', label: 'Rules', icon: 'M5 7h9M5 12h14M5 17h6M17 5l2 2-2 2M15 15l2 2-2 2' },
  { id: 'traffic', path: '/mesh/traffic', label: 'Traffic', icon: 'M4 17l4-5 4 3 4-7 4 4' },
  { id: 'assist', path: '/mesh/assist', label: 'Assist', icon: 'M12 4a5 5 0 015 5c0 3-3 4-3 6M12 20h.01M7 9a5 5 0 011.5-3.6' },
  { id: 'settings', path: '/mesh/settings', label: 'Settings', icon: 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4' },
].filter(p => !ownHead || !['assist', 'settings'].includes(p.id));

const state = {
  me: null,
  hub: null,
  traffic: null,
  showTraffic: true,
  selection: null,
  trail: [],
  page: 'topology',
};

let map = null;
let pollTimer = null;
let trafficTimer = null;
const app = document.getElementById('app');

// --- start -----------------------------------------------------------------------------------

whenSignedOut(() => {
  if (ownHead) return window.parent.location.replace('/#/settings/mesh');
  if (state.me?.signedIn) {
    state.me = { signedIn: false };
    renderSignedOut();
  }
});

async function start() {
  if (ownHead) {
    // Original bookmarks now open the corresponding tab inside the dashboard.
    if (window === window.parent && !document.documentElement.hasAttribute('data-wording')) {
      const path = PAGES.find(p => '#' + p.path === location.hash)?.path ?? '/mesh/';
      return location.replace('/#' + path.replace(/\/$/, ''));
    }
    const session = await api('/v1/session').catch(() => null);
    if (!session) return window.parent.location.replace('/#/settings/mesh');
    state.me = { signedIn: true, email: session.username };
    const { choice } = await api('/v1/mesh/head');
    if (hosted !== (choice.kind === 'shebang' && choice.via === 'hub')) return window.parent.location.replace('/#/settings/mesh');
    if (choice.kind === 'join') state.remote = choice.headName || new URL(choice.server).hostname;
  } else state.me = await fetch('/mesh/auth/me', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({ signedIn: false }));
  if (!state.me.signedIn) return renderSignedOut();
  renderShell();
  // Joined heads only expose local sidecars. Match names from the project
  // when a head omits metadata, without adding any machines to its map.
  const membership = project && api('/v1/projects/' + encodeURIComponent(project))
    .then(p => p.parts.forEach(part => { if (part.machine) projectMachines.add(part.machine); }))
    .catch(() => {});
  await Promise.all([refresh(), membership]);
  if (ownHead && !state.hub) {
    clear(app).append(h('div', { class: 'booting' }, hosted ? 'Could not reach Shebang MESH. Check your account in ' : 'This instance’s mesh head is unavailable. ', h('a', { href: '/#/settings/mesh', target: '_parent' }, 'Mesh settings')));
    return;
  }
  route();
  pollTimer = setInterval(() => void refresh(), 5000);
  trafficTimer = setInterval(() => void refreshTraffic(), 3000);
  window.addEventListener('popstate', route);
}

function renderSignedOut() {
  clearInterval(pollTimer);
  clearInterval(trafficTimer);
  clear(app).append(
    h('main', { class: 'signin' },
      h('div', { class: 'signin-card' },
        wordmark(),
        h('h1', {}, 'Your machines, on networks you control'),
        h('p', {}, 'Group machines into networks, wire up what may reach what, and watch the traffic the hub lets through and the attempts it stops.'),
        h('a', { class: 'btn primary big', href: '/mesh/auth/start' }, 'Sign in with shebang'),
      ),
    ),
  );
}

/** Signed in, but the account is not in the beta yet: the access code, or a word to Braven. */
function wordmark() {
  return h('div', { class: 'wordmark' }, h('span', { class: 'app-name' }, 'shebang', h('span', { class: 'suffix' }, '!')), h('span', { class: 'brand-sub' }, 'mesh'));
}

function icon(d) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}

function renderShell() {
  const page = h('div', { class: 'page', id: 'page' });
  const panel = h('aside', { class: 'panel', id: 'panel', 'aria-label': 'Details', tabindex: -1 });
  if (ownHead) {
    clear(app).append(page, panel);
    return;
  }
  const nav = h('nav', { class: 'rail', 'aria-label': 'Pages' },
    h('a', { class: 'rail-logo', href: '/mesh/', 'aria-label': 'shebang mesh', onclick: go('/mesh/') }, h('img', { src: '/mesh/favicon.svg', alt: '', width: 28, height: 28 })),
    PAGES.map((p) => h('a', { href: p.path, class: 'rail-link', dataset: { page: p.id }, title: p.label, onclick: go(p.path) }, icon(p.icon), h('span', { class: 'rail-label' }, p.label))),
  );
  const top = h('header', { class: 'topbar' },
    wordmark(),
    h('div', { class: 'top-status', id: 'top-status' }),
    h('div', { class: 'top-account' },
      h('span', { class: 'top-email' }, state.me.email ?? ''),
      h('button', { class: 'btn ghost small', onclick: signOut }, 'Sign out'),
    ),
  );
  clear(app).append(nav, h('div', { class: 'main' }, top, page), panel);
}

function go(path) {
  return (ev) => {
    ev.preventDefault();
    if (currentPage() !== path) history.pushState(null, '', ownHead ? '#' + path : path);
    route();
  };
}

const currentPage = () => ownHead ? location.hash.slice(1) : location.pathname;

function route() {
  const p = PAGES.find((x) => x.path === currentPage().replace(/\/$/, '') || (x.id === 'topology' && /^\/mesh\/?$/.test(currentPage()))) ?? PAGES[0];
  state.page = state.remote ? 'topology' : p.id;
  document.querySelectorAll('.rail-link').forEach((a) => a.classList.toggle('active', a.dataset.page === p.id));
  document.title = `${p.label} | shebang mesh`;
  map?.destroy();
  map = null;
  select(null, false);
  renderPage();
}

async function signOut() {
  await api('/mesh/auth/logout', 'POST').catch(() => undefined);
  location.href = '/mesh/';
}

// --- data ------------------------------------------------------------------------------------

async function refresh() {
  try {
    if (state.remote) {
      // A joined instance can see only its own sidecars, never the owner's rules.
      const snapshot = await api('/v1/mesh');
      const nodes = snapshot.nodes.map(n => ({ ...n, kind: 'device', deviceType: 'tub',
        address: n.addresses?.[0] ?? '', network: n.network || 'tubs' }));
      const networks = [...new Set(nodes.map(n => n.network))].map(name => ({
        name, color: snapshot.networks?.find(n => n.name === name)?.color, address: nodes.find(n => n.network === name && n.address)?.address,
      }));
      state.hub = { nodes, networks, rules: [], ready: true };
    } else state.hub = await api('/v1/hub');
  } catch (e) {
    if (e.status === 501) state.hub = { unavailable: true, networks: [], nodes: [], rules: [] };
    else return;
  }
  renderStatus();
  if (map?.busy() || document.querySelector('dialog[open]')) return;
  updatePage();
}

async function refreshTraffic() {
  if (state.remote || !state.hub || state.hub.unavailable || document.hidden) return;
  if (state.page !== 'topology' && state.page !== 'devices') return;
  try {
    state.traffic = await api('/v1/hub/traffic');
    gauges?.set(state.traffic.totals);
    // The Live switch only decides whether the map draws traffic moving; the gauges always show it.
    if (state.showTraffic && !map?.busy()) map?.render();
    if (state.page === 'devices') updatePage();
    if (state.selection?.type === 'node') renderPanel();
  } catch {
    /* the next refresh tries again */
  }
}

function renderStatus() {
  const el = document.getElementById('top-status');
  if (!el || !state.hub) return;
  const d = state.hub;
  const name = ownHead && !hosted ? state.remote || 'This machine' : 'Shebang MESH';
  const label = h('span', { class: 'head-name', title: name }, name);
  clear(el).append(hosted || !ownHead
    ? h('img', { src: hosted ? '/brands/shebang.svg' : '/mesh/shebang.svg', alt: '', width: 24, height: 24 })
    : glyph('hub', 21), label);
  if ((!ownHead || hosted) && Number.isFinite(d.limits?.machines)) {
    // The hub counts registered devices, including offline ones, but not assist guests.
    const used = d.nodes.filter(n => n.kind === 'device').length;
    const left = Math.max(0, d.limits.machines - used);
    el.append(h('span', { class: 'head-capacity', title: used + ' of ' + d.limits.machines + ' devices enrolled' }, left ? left + (left === 1 ? ' slot left' : ' slots left') : 'Device limit reached'));
  }
  if ((!ownHead || hosted) && d.limits?.machines === null) {
    el.append(h('span', { class: 'head-capacity', title: 'Direct connections are uncapped' },
      d.limits.rateKbps ? `${d.limits.rateKbps / 1000} Mbps shared relay` : 'Uncapped relay'));
  }
  if (!d.ready) el.append(h('span', { class: 'pill warn' }, 'Offline'));
}

// A page's own redraw of just its list, for refreshes while someone types in its search box.
let repaintBody = null;

/** Re-renders the current page with fresh data, keeping what the person is doing. */
function updatePage() {
  if (state.page === 'topology') {
    map?.render();
    renderPanel();
  } else if (state.page !== 'assist' && state.page !== 'settings' && state.page !== 'traffic') {
    const typing = document.activeElement;
    if (repaintBody && isTextEntry(typing) && document.getElementById('page')?.contains(typing)) repaintBody();
    else renderPage();
    renderPanel();
  }
  else if (state.selection) renderPanel();
}

function renderPage() {
  const page = document.getElementById('page');
  if (!page || !state.hub) return;
  // A refresh redraws the page in place: keep where it was scrolled to.
  const same = page.dataset.showing === state.page;
  const scroll = same ? page.scrollTop : 0;
  page.dataset.showing = state.page;
  redrawKeeping(page, () => paintPage(page, scroll), { force: !same });
}

function paintPage(page, scroll) {
  repaintBody = null;
  clear(page);
  requestAnimationFrame(() => (page.scrollTop = scroll));
  if (state.hub.unavailable) {
    page.append(h('div', { class: 'empty' }, h('h2', {}, 'The mesh hub is not set up on this server'), h('p', {}, 'Ask the operator to set HUB_ENDPOINT and run the hub.')));
    return;
  }
  ({ topology: pageTopology, devices: pageDevices, rules: pageRules, traffic: pageTraffic, assist: pageAssist, settings: pageSettings })[state.page](page);
}

// --- selection and the details panel -------------------------------------------------------------

// Where focus was before the panel opened, to go back to when it closes.
let returnFocus = null;

/**
 * Shows something in the panel, or closes it. What was showing before goes on a trail the
 * panel's back button walks, unless this is that walk back.
 */
function select(sel, render = true, { back = false } = {}) {
  const prev = state.selection;
  const changed = JSON.stringify(prev ?? null) !== JSON.stringify(sel ?? null);
  if (!sel) state.trail = [];
  else if (prev && changed && !back) state.trail = [...(state.trail ?? []), prev].slice(-10);
  if (!prev && sel) returnFocus = { el: document.activeElement, key: document.activeElement?.closest?.('[data-key]')?.dataset.key };
  state.selection = sel;
  if (!sel && state.tubEditor) return state.tubEditor.close();
  document.body.classList.toggle('panel-open', !!sel);
  if (!render) return;
  map?.render();
  renderPanel();
  if (changed && (state.page === 'devices' || state.page === 'rules')) renderPage();
  if (sel && changed) document.getElementById('panel')?.focus({ preventScroll: true });
  if (!sel && prev) {
    // Back to what opened the panel; a refresh may have redrawn it, so look it up by its key.
    const back = returnFocus?.el?.isConnected ? returnFocus.el : returnFocus?.key ? document.querySelector(`[data-key="${CSS.escape(returnFocus.key)}"]`) : null;
    if (back) back.focus({ preventScroll: true });
    else if (document.getElementById('panel')?.contains(document.activeElement)) document.activeElement.blur();
  }
}

// Escape closes the panel, unless something in it used the key (a name being edited).
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || ev.defaultPrevented || !state.selection || document.querySelector('dialog[open]')) return;
  select(null);
});

const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';
const isTextEntry = (el) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && /^(text|search|number|email|)$/.test(el.type)));

/**
 * Redraws a part of the page with fresh data without getting in the way: not while someone
 * types in it or has text in it selected, and with keyboard focus put back where it was.
 */
function redrawKeeping(container, redraw, { force = false } = {}) {
  const active = document.activeElement;
  const inside = active && active !== container && container.contains(active);
  if (!force) {
    if ((inside && isTextEntry(active)) || container.querySelector('.endpoint-menu:popover-open')) return;
    const pick = window.getSelection();
    if (pick && !pick.isCollapsed && container.contains(pick.anchorNode)) return;
  }
  const at = inside ? [...container.querySelectorAll(FOCUSABLE)].indexOf(active) : -1;
  redraw();
  if (at >= 0) container.querySelectorAll(FOCUSABLE)[at]?.focus({ preventScroll: true });
}

/** Enter or Space on something that acts like a button. */
const pressKeys = (run) => (ev) => {
  if (ev.target !== ev.currentTarget || (ev.key !== 'Enter' && ev.key !== ' ')) return;
  ev.preventDefault();
  run();
};

const nodeByName = (name) => state.hub.nodes.find((n) => n.name === name);
const networkByName = (name) => state.hub.networks.find((n) => n.name === name);

function renderPanel() {
  const panel = document.getElementById('panel');
  if (!panel) return;
  const sel = state.selection;
  const same = panel.dataset.showing === JSON.stringify(sel);
  // Keep the inline port form intact across background hub refreshes.
  if (same && panel.querySelector('.cable-editor:not([hidden])')) return;
  const scroll = same ? panel.scrollTop : 0;
  redrawKeeping(panel, () => paintPanel(panel, sel, scroll), { force: !same });
}

function paintPanel(panel, sel, scroll) {
  clear(panel);
  panel.dataset.showing = JSON.stringify(sel);
  if (!sel || !state.hub) return;
  const close = h('button', { class: 'panel-close btn ghost icon-btn', onclick: () => select(null), 'aria-label': 'Close details', title: 'Close' }, glyph('close', 18));
  let body = null;
  if (state.remote) {
    const n = sel.type === 'node' ? nodeByName(sel.name) : networkByName(sel.name);
    if (!n) return select(null);
    body = h('div', { class: 'panel-body' }, h('h2', {}, n.network ? n.name : vlanName(n.name)),
      h('p', {}, n.network ? [n.address && n.address + ' · ', vlanName(n.network), n.online ? ' · Online' : ' · Offline'] : 'VLAN'),
      h('p', { class: 'muted' }, 'Managed by ' + state.remote));
  } else if (sel.type === 'node') {
    const n = nodeByName(sel.name);
    if (!n) return select(null);
    body = nodePanel(n);
  } else if (sel.type === 'network') {
    const net = networkByName(sel.name);
    if (!net) return select(null);
    body = networkPanel(net);
  } else if (sel.type === 'wire') {
    const rules = state.hub.rules.filter((r) => (r.from === sel.from && r.to === sel.to) || (r.from === sel.to && r.to === sel.from));
    if (!rules.length) return select(null);
    body = wirePanel(sel, rules);
  }
  const prev = state.trail?.at(-1);
  const back = prev
    ? h('button', { class: 'panel-back btn ghost icon-btn flip', title: `Back to ${prev.type === 'wire' ? `${selectorLabel(prev.from)} and ${selectorLabel(prev.to)}` : prev.name}`, 'aria-label': 'Back', onclick: () => select(state.trail.pop(), true, { back: true }) }, glyph('chevron', 18))
    : null;
  panel.append(back ?? '', close, body);
  panel.scrollTop = scroll;
}

// --- building blocks the panels and pages share ------------------------------------------------------

/** The icon for one end of a rule: every machine, a machine, or a network. */
const endIcon = (sel) => (sel === '*' ? 'globe' : sel.startsWith('node:') ? machineIcon(nodeByName(sel.slice(5))) : 'router');

// Only color actual VLAN references. Device names and status icons keep their own meaning.
function vlanAccent(el, name, net = networkByName(name)) {
  if (net) {
    el.classList.add('vlan-accent');
    el.style.setProperty('--vlan', rackColor(net));
    el.style.setProperty('--vlan-ink', vlanInk(rackColor(net)));
  }
  return el;
}

function vlanName(name) {
  return vlanAccent(h('span', {}, selectorLabel(name)), name);
}

function vlanTag(node) {
  const tub = deviceLabel(node) === 'Tub';
  const tag = h('span', { class: 'vlan-tag', title: deviceLabel(node) + ' · ' + node.network },
    tub ? null : deviceLabel(node) + ' · ', glyph('router', 13), h('span', {}, node.network));
  return vlanAccent(tag, node.network);
}

function endAbout(sel) {
  if (sel === '*') return 'Every machine on the mesh';
  if (sel.startsWith('node:')) {
    const n = nodeByName(sel.slice(5));
    return n ? [vlanTag(n), ' · ', n.address] : 'Machine';
  }
  const net = networkByName(sel);
  return net ? `VLAN · ${net.subnet}` : 'network';
}

/** A rule's end as a chip: its icon and name, and a click shows it. */
function endChip(sel, { big = false } = {}) {
  const go = sel === '*' ? null : sel.startsWith('node:') ? { type: 'node', name: sel.slice(5) } : { type: 'network', name: sel };
  return vlanAccent(h(go ? 'button' : 'span', {
    type: go ? 'button' : undefined,
    class: ['end-chip', big && 'big', sel === '*' && 'every'],
    title: go ? `Show ${selectorLabel(sel)}` : undefined,
    onclick: go ? (ev) => (ev.stopPropagation(), select(go)) : undefined,
  }, glyph(endIcon(sel), big ? 18 : 14), h('span', { class: 'end-name' }, selectorLabel(sel)), big ? h('span', { class: 'end-about' }, endAbout(sel)) : null), sel);
}

/** The ports a rule allows, one chip each. */
function portChips(ports) {
  const list = !ports?.length || ports.includes('any') ? ['Everything'] : ports.map((p) => (p === 'icmp' ? 'ping' : p));
  return h('span', { class: 'ports' }, list.map((t) => h('span', { class: ['port', t === 'Everything' && 'all'] }, t)));
}

/** The top of a panel: what kind of thing it is, its name, and how it is right now. */
function paneHead({ icon, kind, title, status, tone }) {
  return h('header', { class: 'pane-head' },
    h('span', { class: ['pane-icon', tone] }, glyph(icon, 20)),
    h('div', { class: 'pane-titles' }, h('p', { class: 'pane-kind' }, kind), title),
    status ? h('p', { class: ['pane-status', tone] }, status) : null,
  );
}

/** A name that turns into a text box when its pencil is pressed. Enter saves, Escape doesn't. */
function editableTitle(value, label, save) {
  const text = h('h2', { class: 'pane-title' }, value);
  const pencil = h('button', { class: 'btn ghost icon-btn small', title: label, 'aria-label': label }, glyph('pencil', 14));
  const wrap = h('div', { class: 'pane-title-row' }, text, pencil);
  pencil.onclick = () => {
    const input = h('input', { value, maxlength: 32, class: 'title-input', 'aria-label': label });
    let done = false;
    const finish = async (keep) => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      wrap.replaceChildren(text, pencil);
      pencil.focus();
      if (keep && next && next !== value) {
        try {
          await save(next);
        } catch (e) {
          failed(e);
        }
        // The panel was redrawn with the new name: back to its pencil.
        document.querySelector('#panel .pane-title-row button')?.focus();
      }
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') (ev.preventDefault(), finish(true));
      if (ev.key === 'Escape') (ev.preventDefault(), finish(false));
    });
    input.addEventListener('blur', () => finish(true));
    wrap.replaceChildren(input);
    input.focus();
    input.select();
  };
  return wrap;
}

/** A row of the numbers that matter most, large. */
function readout(items) {
  return h('div', { class: 'readout' }, items.filter(Boolean).map(([label, value, tone]) =>
    h('div', { class: ['readout-item', tone] }, h('span', { class: 'readout-value' }, value), h('span', { class: 'readout-label' }, label))));
}

function section(title, body, extra) {
  return h('section', { class: 'pane-section' }, h('div', { class: 'pane-section-head' }, h('h3', {}, title), extra ?? null), body);
}

function facts(rows) {
  return h('dl', { class: 'facts' }, rows.filter(Boolean).map(([k, v]) => h('div', { class: 'fact' }, h('dt', {}, k), h('dd', {}, v ?? ''))));
}

/** A setting: what it is and what it does on the left, the control on the right. */
function settingRow(title, desc, control) {
  return h('div', { class: 'setting-row' }, h('div', { class: 'setting-text' }, h('p', { class: 'setting-title' }, title), h('p', { class: 'setting-desc' }, desc)), control);
}

function toggle(checked, label, onchange) {
  return h('label', { class: 'switch', title: label }, h('input', { type: 'checkbox', checked, 'aria-label': label, onchange: (ev) => onchange(ev.target.checked, ev.target) }));
}

/** A clickable line in a list: icon, name, what it is, and something on the right. */
function listRow({ icon, tone, title, sub, trail, onclick }) {
  return h(onclick ? 'button' : 'div', { type: onclick ? 'button' : undefined, class: ['list-row', tone, onclick && 'clickable'], onclick },
    h('span', { class: 'list-icon' }, icon instanceof Node ? icon : glyph(icon, 15)),
    h('span', { class: 'list-main' }, h('span', { class: 'list-title' }, title), sub ? h('span', { class: 'list-sub' }, sub) : null),
    trail ?? null,
    onclick ? h('span', { class: 'list-chevron' }, glyph('chevron', 14)) : null,
  );
}

const emptyLine = (text) => h('p', { class: 'list-empty' }, text);

function copyButton(text, label) {
  const b = h('button', { class: 'btn ghost icon-btn small', title: label, 'aria-label': label, onclick: async () => {
    try {
      await navigator.clipboard.writeText(text);
      b.replaceChildren(glyph('check', 14));
      setTimeout(() => b.replaceChildren(glyph('copy', 14)), 1400);
    } catch {
      toast('Copying was blocked by the browser; select the text instead.', 'error');
    }
  } }, glyph('copy', 14));
  return b;
}

/**
 * Where something can go and what can reach it, from the rules: for a machine, the rules
 * that name it, its network or every machine. Each other end once, with all its ports and
 * what the rule went through when it wasn't the thing itself, and the isolated network
 * that has it paused, if one does.
 */
function reachOf(self, network) {
  const covers = (x) => x === '*' || x === self || (network && x === network);
  const netOf = (end) => (end.startsWith('node:') ? nodeByName(end.slice(5))?.network : end === '*' ? null : end);
  const isolated = (net) => (net && networkByName(net)?.isolated ? net : null);
  const mine = isolated(network ?? netOf(self));
  const gather = (side, other) => {
    const out = new Map();
    for (const r of state.hub.rules) {
      if (!covers(r[side])) continue;
      const via = r[side] === self ? null : r[side];
      const key = `${r[other]}\u0000${via ?? ''}`;
      const e = out.get(key) ?? { end: r[other], via, ports: new Set(), rule: r, pausedBy: mine ?? isolated(netOf(r[other])) };
      r.ports.forEach((p) => e.ports.add(p));
      out.set(key, e);
    }
    return [...out.values()];
  };
  return { out: gather('from', 'to'), in: gather('to', 'from') };
}

function reachList(items, dir) {
  if (!items.length) return emptyLine(dir === 'out' ? 'Nothing outside its network, so far.' : 'Nothing from outside its network, so far.');
  return h('div', { class: 'list' }, items.map((e) => listRow({
    icon: vlanAccent(glyph(endIcon(e.end), 15), e.end),
    title: vlanName(e.end),
    sub: e.pausedBy ? ['paused while ', vlanName(e.pausedBy), ' is isolated'] :
      e.via ? ['through ', e.via === '*' ? 'every machine' : vlanName(e.via), networkByName(e.via) ? "'s rule" : ''] : null,
    trail: portChips([...e.ports]),
    onclick: () => select({ type: 'wire', from: e.rule.from, to: e.rule.to }),
  })));
}

const VERDICT = {
  denied: { icon: 'blocked', label: 'Blocked', tone: 'bad' },
  open: { icon: 'activity', label: 'Open', tone: 'live' },
  closed: { icon: 'check', label: 'Allowed', tone: '' },
};
const verdictOf = (f) => (f.verdict === 'denied' ? VERDICT.denied : f.open ? VERDICT.open : VERDICT.closed);
const portOf = (f) => (f.port ? `${f.port}/${f.proto}` : f.proto);

// Recent flows per machine, kept a few seconds so a panel redrawn by a refresh doesn't flicker.
const flowCache = new Map();

function flowList(name) {
  const host = h('div', { class: 'list' });
  const paint = (flows) => clear(host).append(flows.length
    ? flows.map((f) => {
        const out = f.from.node === name;
        const other = out ? f.to : f.from;
        const v = verdictOf(f);
        return listRow({ icon: v.icon, tone: v.tone, title: `${out ? 'To' : 'From'} ${other.node ?? other.address}`, sub: `${portOf(f)}${f.verdict === 'denied' ? ', blocked by the hub' : ''}`, trail: h('span', { class: 'list-meta' }, ago(f.startedAt)) });
      })
    : emptyLine('No connections yet.'));
  const cached = flowCache.get(name);
  if (cached) paint(cached.flows);
  else host.append(emptyLine('Loading'));
  if (!cached || Date.now() - cached.at > 5000) {
    api(`/v1/hub/flows?node=${encodeURIComponent(name)}&limit=8`).then((r) => {
      flowCache.set(name, { at: Date.now(), flows: r.flows });
      paint(r.flows);
    }).catch(() => (cached ? null : clear(host)));
  }
  return host;
}

// A machine's own rates (through the hub and direct together); older services only had the hub's side.
const inOf = (live) => (live ? (live.inBps ?? live.txBps) : 0);
const outOf = (live) => (live ? (live.outBps ?? live.rxBps) : 0);

const DIRECT_STATE = {
  direct: { icon: 'direct', text: (p) => `Direct${p.endpoint ? `, at ${p.endpoint}` : ''}`, tone: 'live' },
  trying: { icon: 'refresh', text: () => 'Finding a direct way; through the hub meanwhile', tone: '' },
  failed: { icon: 'hub', text: () => 'Through the hub: their routers won\'t let them through to each other', tone: '' },
};

/** The machines this one may reach straight, and whether it does. */
function directList(n) {
  if (n.kind !== 'device') return h('p', { class: 'pane-note' }, glyph('hub', 14), 'Through the hub: assist guests always are, so the hub can end the session at once.');
  const relay = n.direct?.relay;
  if (relay && relay !== 'off') return h('p', { class: 'pane-note' }, glyph('hub', 14), `Everything goes through the hub: ${RELAY_WHY[relay]}.`);
  const peers = (n.direct?.peers ?? []).map((p) => ({ ...p, node: state.hub.nodes.find((x) => x.id === p.id) })).filter((p) => p.node);
  if (!peers.length) return emptyLine(n.online ? 'No other machine it may reach is online, so nothing to go direct to.' : 'Offline.');
  return h('div', { class: 'list' }, peers.map((p) => {
    const st = DIRECT_STATE[p.state] ?? DIRECT_STATE.failed;
    const path = p.state === 'failed' ? 'Through the head' : p.local ? 'Local to this instance' : p.via ? 'Via ' + p.via : st.text(p);
    const detail = [path, p.rttMs != null && ms(p.rttMs), p.loss > 0 && 'Probe loss', p.switches > 0 && `${p.switches} path changes`].filter(Boolean).join(' · ');
    return listRow({ icon: st.icon, tone: st.tone, title: p.node.name, sub: detail, onclick: () => select({ type: 'node', name: p.node.name }) });
  }));
}

function nodeStatus(n) {
  if (n.disabled) return { text: 'Switched off: the hub drops its traffic', tone: 'off' };
  if (n.online) return { text: `Online, last handshake ${ago(n.lastHandshakeAt)}`, tone: 'on' };
  if (n.lastHandshakeAt) return { text: `Offline since ${ago(n.lastHandshakeAt)}`, tone: 'down' };
  return { text: 'Never connected', tone: 'down' };
}

function nodePanel(n) {
  const live = state.traffic?.nodes.find((x) => x.id === n.id);
  const isDevice = n.kind === 'device';
  const st = nodeStatus(n);
  const sel = `node:${n.name}`;
  const title = isDevice
    ? editableTitle(n.name, 'Rename this machine', async (name) => {
        await api(`/v1/hub/nodes/${n.id}`, 'PATCH', { name });
        toast(`Renamed to ${name}`);
        state.selection = { type: 'node', name };
        await refresh();
        renderPanel();
      })
    : h('h2', { class: 'pane-title' }, n.name);
  const move = isDevice
    ? endpointField('Move to network', n.network, { scope: 'vlan', requestMove: value => moveNode(n.name, value) }).el
    : null;
  const reach = isDevice ? reachOf(sel, n.network) : null;
  return h('div', { class: 'panel-body' },
    paneHead({ icon: machineIcon(n), kind: isDevice ? vlanTag(n) : 'Assist guest', title, status: h('span', { class: 'with-dot' }, statusDot(n), st.text), tone: st.tone }),
    readout([
      ['Receiving', rate(inOf(live)), inOf(live) ? 'live' : ''],
      ['Sending', rate(outOf(live)), outOf(live) ? 'live' : ''],
      ['To the hub', n.latencyMs !== undefined && n.online ? ms(n.latencyMs) : 'none'],
    ]),
    isDevice
      ? h('div', { class: 'pane-actions' },
          h('button', { class: 'btn', onclick: () => ruleDialog({ from: sel }) }, glyph('link', 15), 'Allow traffic'),
          h('button', { class: 'btn', onclick: () => ruleDialog({ to: sel }) }, glyph('in', 15), 'Let others reach it'),
        )
      : null,
    section('Details', facts([
      ownHead && n.localTub ? ['Tub', h('a', { href: '/#/tub/' + encodeURIComponent(n.localTub), target: '_parent', class: 'btn small' }, glyph('tub', 15), n.localTub, glyph('chevron', 13))] : null,
      n.tubInstance && !n.localTub ? ['Tubs instance', n.tubInstance] : null,
      isDevice ? ['Network', move] : ['Session', n.session],
      ['Address', h('span', { class: 'with-copy' }, h('span', { class: 'mono' }, n.address), copyButton(n.address, 'Copy the address'))],
      n.dnsName ? ['Name', h('span', { class: 'with-copy' }, h('span', { class: 'mono' }, n.dnsName), copyButton(n.dnsName, 'Copy the name'))] : null,
      n.hostname && n.hostname !== n.name ? ['Hostname', n.hostname] : null,
      isDevice ? ['Display as', h('select', { class: 'quiet-select', 'aria-label': 'Display as', onchange: async (ev) => {
        const input = ev.target;
        input.disabled = true;
        try {
          await api(`/v1/hub/nodes/${n.id}`, 'PATCH', { deviceType: input.value || null });
          input.blur();
          await refresh();
        } catch (e) {
          input.disabled = false;
          input.value = n.deviceType ?? '';
          failed(e);
        }
      } }, [['', n.project ? 'Auto (tub)' : 'Machine'], ['tub', 'Tub'], ['external', 'External device']].map(([value, text]) =>
        h('option', { value, selected: value === (n.deviceType ?? '') }, text)))] : null,
      n.project ? ['Project', [n.project.name, n.project.part, n.project.place].filter(Boolean).join(' · ')] : null,
      isDevice ? ['System', osName(n.os)] : null,
      n.endpoint ? ['Connects from', h('span', { class: 'mono' }, n.endpoint)] : null,
      ['Transferred', `${bytes(n.rxBytes)} in, ${bytes(n.txBytes)} out`],
      ['Joined', ago(n.createdAt)],
    ])),
    reach ? section('Can reach', reachList(reach.out, 'out')) : null,
    reach ? section('Reached by', reachList(reach.in, 'in')) : null,
    section(n.direct?.gateway ? 'Gateway paths' : 'Direct paths', directList(n)),
    section('Recent connections through the hub', flowList(n.name)),
    isDevice
      ? section('Settings', settingRow('Switched on', n.disabled ? 'Off: the hub drops everything it sends and everything sent to it.' : 'On: it reaches what the rules allow.', toggle(!n.disabled, 'Switched on', (on, box) => setDisabled(n, !on, box))))
      : null,
    isDevice
      ? h('div', { class: 'danger-zone' },
          h('div', {}, h('p', { class: 'setting-title' }, 'Remove from the mesh'), h('p', { class: 'setting-desc' }, 'It leaves at once and the rules that name it are deleted. Coming back takes a new join code.')),
          h('button', { class: 'btn danger', onclick: () => removeNode(n) }, glyph('trash', 14), 'Remove'),
        )
      : null,
  );
}

// A draft stays inside the dialog until Save or Create succeeds.
function vlanColorPicker(net) {
  const automatic = net ? rackColor({ ...net, color: undefined }) : null;
  const auto = h('button', { type: 'button', class: 'color-auto', onclick: () => choose(null) },
    glyph('check', 14), 'Automatic');
  const swatches = Object.entries(vlanColors).map(([label, color]) => {
    const button = h('button', { type: 'button', class: 'color-swatch', title: label,
      'aria-label': label, value: color, onclick: () => choose(color) }, glyph('check', 16));
    button.style.setProperty('--swatch', color);
    return button;
  });
  const custom = h('input', { type: 'color', 'aria-label': 'Custom VLAN color', title: 'Custom color' });
  const hex = h('input', { class: 'mono', 'aria-label': 'Hex color', placeholder: '#RRGGBB', maxlength: 7,
    autocomplete: 'off', spellcheck: 'false' });
  const value = () => hex.value.trim().replace(/^#?([a-f0-9]{6})$/i, '#$1').toLowerCase() || null;
  function choose(color, typing = false) {
    if (!typing) hex.value = color?.toUpperCase() || '';
    auto.setAttribute('aria-pressed', String(!color));
    for (const button of swatches) button.setAttribute('aria-pressed', String(button.value === color));
    if (!color || validColor(color)) custom.value = color || automatic || vlanColors.Blue;
  }
  custom.oninput = () => choose(custom.value);
  hex.oninput = () => choose(value(), true);
  choose(net?.color || null);
  return {
    el: h('div', { class: 'vlan-picker', role: 'group', 'aria-label': 'VLAN color' },
      h('div', { class: 'color-heading' }, h('strong', {}, 'Color'), auto),
      h('div', { class: 'color-presets' }, swatches),
      h('div', { class: 'color-custom' }, custom, hex)),
    read() {
      const color = value();
      if (color && !validColor(color)) {
        hex.focus();
        throw new Error('Enter a six-digit color like #71BCFF.');
      }
      return color;
    },
  };
}

function vlanColorDialog(net) {
  const picker = vlanColorPicker(net);
  const { el } = dialog(['Color for ', vlanName(net.name)], () => picker.el, [
    { label: 'Cancel' },
    { label: 'Save color', kind: 'primary', submit: true, run: async close => {
      const color = picker.read();
      await api('/v1/hub/networks/' + encodeURIComponent(net.name), 'PUT', { color });
      close();
      await refresh();
      return false;
    } },
  ]);
  el.classList.add('color-dialog');
}

function networkPanel(net) {
  const members = state.hub.nodes.filter((n) => n.kind === 'device' && n.network === net.name);
  const online = members.filter((m) => m.online && !m.disabled).length;
  const reach = reachOf(net.name, null);
  const named = state.hub.rules.filter((r) => r.from === net.name || r.to === net.name).length;
  const blockers = [
    members.length ? `move its ${members.length === 1 ? 'machine' : `${members.length} machines`} to another network` : null,
    named ? `delete the ${named === 1 ? 'rule' : `${named} rules`} that name it` : null,
  ].filter(Boolean);
  const desc = h('p', { class: ['pane-desc', !net.description && 'placeholder'] }, net.description || 'Add a note on what runs here');
  const editDesc = h('button', { class: 'btn ghost icon-btn small', title: 'Change the note', 'aria-label': 'Change the note' }, glyph('pencil', 13));
  const descRow = h('div', { class: 'pane-desc-row' }, desc, editDesc);
  editDesc.onclick = () => {
    const input = h('input', { value: net.description ?? '', maxlength: 200, placeholder: 'What runs here', 'aria-label': 'Note', class: 'desc-input' });
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      descRow.replaceChildren(desc, editDesc);
      if (keep && input.value !== (net.description ?? '')) api(`/v1/hub/networks/${net.name}`, 'PUT', { description: input.value || null }).then(refresh, failed);
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') (ev.preventDefault(), finish(true));
      if (ev.key === 'Escape') (ev.preventDefault(), finish(false));
    });
    input.addEventListener('blur', () => finish(true));
    descRow.replaceChildren(input);
    input.focus();
  };
  return h('div', { class: 'panel-body' },
    vlanAccent(paneHead({ icon: 'router', kind: 'VLAN router', title: h('h2', { class: 'pane-title' }, net.name), status:
      h('span', { class: 'vlan-meta' }, h('span', { class: 'mono' }, net.subnet),
        h('button', { type: 'button', class: 'color-trigger', 'aria-label': 'Change VLAN color',
          onclick: () => vlanColorDialog(net) }, 'Color', glyph('pencil', 12))) }), net.name),
    descRow,
    readout([
      ['Online', `${online} of ${members.length}`, online ? 'live' : ''],
      ['Reaches', `${reach.out.length}`],
      ['Reached by', `${reach.in.length}`],
    ]),
    h('div', { class: 'pane-actions' },
      h('button', { class: 'btn', onclick: () => addMachineDialog(net.name) }, glyph('plus', 15), 'Add device'),
      h('button', { class: 'btn', onclick: () => ruleDialog({ from: net.name }) }, glyph('link', 15), 'Allow traffic'),
    ),
    section(`Machines`, members.length
      ? h('div', { class: 'list' }, members.map((m) => listRow({
          icon: h('span', { class: 'icon-with-dot' }, glyph(machineIcon(m), 15), statusDot(m)),
          title: m.name,
          sub: h('span', { class: 'mono' }, m.address),
          trail: h('span', { class: 'list-meta' }, m.disabled ? 'off' : m.online ? ms(m.latencyMs) : 'offline'),
          onclick: () => select({ type: 'node', name: m.name }),
        })))
      : emptyLine('No machines yet. Add one with a join code.')),
    section('Reaches', reachList(reach.out, 'out')),
    section('Reached by', reachList(reach.in, 'in')),
    section('Settings', h('div', { class: 'settings-stack' },
      settingRow('Isolate', net.isolated ? 'Cut off from every other network: its machines reach only each other, and its rules wait. Open connections were cut.' : 'Rules decide what it reaches and what reaches it. Turning this on cuts it off at once, open connections too.',
        toggle(!!net.isolated, 'Isolate', (on, box) => api(`/v1/hub/networks/${net.name}`, 'PUT', { isolated: on }).then(() => (toast(h('span', {}, vlanName(net.name), on ? ' is cut off from the other networks' : ' follows its rules again')), refresh()), (e) => ((box.checked = !on), failed(e))))),
      settingRow([glyph('hub', 16), 'Enforced'], net.enforce ? 'Everything to and from its machines goes through the hub, which checks every packet. Slower, and it counts against the hub\'s cap.' : 'Its machines talk straight to other machines where they can, and each checks what comes in against the rules.',
        toggle(!!net.enforce, 'Enforce rules at the hub', (on, box) => api(`/v1/hub/networks/${net.name}`, 'PUT', { enforce: on }).then(() => (toast(h('span', {}, vlanName(net.name), on ? ' routes all traffic through the hub' : ' allows direct connections again')), refresh()), (e) => ((box.checked = !on), failed(e))))),
    )),
    net.name !== 'default'
      ? h('div', { class: 'danger-zone' },
          h('div', {}, h('p', { class: 'setting-title' }, 'Delete this network'), h('p', { class: 'setting-desc' }, blockers.length ? `First ${blockers.join(' and ')}.` : `Its subnet ${net.subnet} becomes free for the next network.`)),
          h('button', { class: 'btn danger', disabled: blockers.length > 0, onclick: () => deleteNetwork(net) }, glyph('trash', 14), 'Delete'),
        )
      : null,
  );
}

function portName(port) {
  const value = port.trim().toLowerCase();
  if (value === 'any' || value === '*') return 'All ports';
  if (value === 'icmp' || value === 'ping') return 'Ping';
  const [number, proto] = value.split('/');
  return number + ' ' + (proto?.toUpperCase() || 'TCP + UDP');
}

function readPortNumber(input) {
  const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(input.value.trim());
  if (!match || +match[1] < 1 || +(match[2] ?? match[1]) > 65535 || (match[2] && +match[2] < +match[1])) {
    input.focus();
    throw new Error('enter a port from 1 to 65535 or a range like 8000-8100');
  }
  return input.value.trim();
}

function endpointNetwork(end) {
  return end.startsWith('node:') ? nodeByName(end.slice(5))?.network : end;
}

function enforcedVlan(a, b) {
  return [a, b].map(endpointNetwork).find(name => networkByName(name)?.enforce);
}

function wirePanel(sel, rules) {
  const { from: a, to: b } = sel;
  const there = rules.filter(r => r.from === a && r.to === b);
  const back = a === b ? [] : rules.filter(r => r.from === b && r.to === a);
  const travel = pathOf(state.hub, a, b);
  const viaHub = rules.some(r => r.viaHub);
  function routeToggle(routed, active) {
    const vlan = enforcedVlan(a, b);
    if (vlan) return h('button', { type: 'button', class: 'route-hub routed', disabled: true,
      title: 'Proxied over the hub by VLAN ' + vlan }, glyph('hub', 15), 'Enforced');
    const label = routed ? 'Enforced' : active ? 'Direct' : 'Direct preferred';
    const button = h('button', {
      type: 'button', class: ['route-hub', routed && 'routed'],
      title: routed ? 'Prefer direct connections' : 'Route this connection through the hub',
      'aria-label': routed ? 'Switch to direct' : 'Switch to hub',
      onclick: async () => {
        button.disabled = true;
        try {
          await api('/v1/hub/rules/' + rules[0].id + '/route', 'PUT', { viaHub: !routed });
          await refresh();
          // The panel stays mounted while someone is editing ports.
          if (button.isConnected) button.replaceWith(routeToggle(!routed, pathOf(state.hub, a, b).kind === 'direct'));
          toast(routed ? 'Direct connections preferred' : 'Routing this connection through the hub');
        } catch (e) {
          button.disabled = false;
          failed(e);
        }
      },
    }, glyph(routed ? 'hub' : 'direct', 15), label, glyph('refresh', 12));
    return button;
  }
  const editor = h('div', { class: 'cable-editor', hidden: true });
  function edit(name, side, trigger) {
    const option = ([value, label]) => h('option', { value }, label);
    const selected = side === 'up' ? back : there;
    const opposite = side === 'up' ? there : back;
    const both = h('input', { type: 'checkbox' });
    const target = list => list.find(r => r.ports.some(p => portName(p) === (name || 'All ports')));
    const scope = h('label', { class: 'cable-scope', hidden: a === b || (name && !target(opposite)) },
      both, 'Apply both ways');
    const type = h('select', { 'aria-label': 'Protocol' },
      [['tcp', 'TCP'], ['udp', 'UDP'], ['both', 'TCP + UDP'], ['any', 'All ports'], ['icmp', 'Ping']].map(option));
    const input = h('input', { 'aria-label': 'Port or range', placeholder: 'Port or range', autocomplete: 'off' });
    if (name) {
      if (name === 'All ports' || name === 'Ping') type.value = name === 'Ping' ? 'icmp' : 'any';
      else {
        const [number, protocol] = name.split(/ (.+)/);
        input.value = number;
        type.value = protocol === 'TCP + UDP' ? 'both' : protocol.toLowerCase();
      }
    }
    const hint = h('small', {}, 'Replaces All ports');
    const error = h('p', { class: 'dialog-error', role: 'alert', hidden: true });
    const groups = () => both.checked ? [selected, opposite] : [selected];
    function sync() {
      input.hidden = ['any', 'icmp'].includes(type.value);
      hint.hidden = !!name || type.value === 'any' || !groups().every(target);
      error.hidden = true;
    }
    type.onchange = both.onchange = sync;
    editor.dataset.side = side;
    sync();
    const close = () => {
      editor.hidden = true;
      trigger.focus({ preventScroll: true });
      renderPanel();
    };
    const cancel = h('button', { type: 'button', 'aria-label': 'Cancel edit', onclick: close }, glyph('close', 17));
    const save = h('button', { type: 'submit', 'aria-label': 'Save port' }, glyph('check', 18));
    const remove = name && h('button', { type: 'button', class: 'cable-remove', 'aria-label': 'Remove port',
      onclick: () => submit(true) }, glyph('trash', 16));
    async function submit(removing) {
      if (save.disabled) return;
      let lists = groups();
      // If just one side already allows everything, only add to the other.
      // Narrowing existing access requires selecting that direction explicitly.
      if (!name && lists.length === 2 && !lists.every(target)) lists = lists.filter(list => !target(list));
      const up = selected === back;
      if (removing && !await confirmAction('Remove ' + name + '?',
        (lists.length === 2 ? 'Both ways' : selectorLabel(up ? b : a) + ' → ' + selectorLabel(up ? a : b)) +
        '. Other rules and shared VLAN access still apply.', 'Remove')) return;
      try {
        const value = removing ? null : input.hidden ? type.value :
          readPortNumber(input) + (type.value === 'both' ? '' : '/' + type.value);
        if (!name) {
          lists = lists.filter(list => !list.some(r => r.ports.some(p => portName(p) === portName(value))));
          if (!lists.length) throw new Error('Already allowed. Choose another port or direction.');
        }
        const [rule, reverse] = lists.map(target);
        save.disabled = cancel.disabled = true;
        if (remove) remove.disabled = true;
        if (rule) {
          const changed = r => {
            const i = r.ports.findIndex(p => portName(p) === (name || 'All ports'));
            return [...new Set(r.ports.flatMap((p, j) => j !== i ? [p] : removing ? [] : [value]))];
          };
          await api('/v1/hub/rules/' + rule.id, 'PUT', {
            ports: changed(rule), previousPorts: rule.ports, previousDescription: rule.description,
            ...(reverse && { reverseId: reverse.id, previousReversePorts: reverse.ports, reversePorts: changed(reverse) }),
            ...(removing && { removeLast: true }),
          });
        } else {
          const upwards = lists[0] === back;
          await api('/v1/hub/rules', 'POST', { from: upwards ? b : a, to: upwards ? a : b, ports: [value], bothWays: lists.length === 2 });
        }
        editor.hidden = true;
        await refresh();
        toast(removing ? 'Port removed' : 'Port saved');
      } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
        save.disabled = cancel.disabled = false;
        if (remove) remove.disabled = false;
      }
    }
    editor.replaceChildren(h('form', {
      onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); if (!save.disabled) close(); } },
      onsubmit: e => { e.preventDefault(); submit(false); },
    }, scope, hint, h('div', { class: 'cable-entry' }, input, type, remove, cancel, save), error));
    editor.hidden = false;
    editor.scrollIntoView({ block: 'nearest' });
    (input.hidden ? type : input).focus({ preventScroll: true });
  }

  function port(name, side) {
    return h('button', { class: 'cable-port', type: 'button', title: 'Edit ' + name, onclick: e => edit(name, side, e.currentTarget) }, name);
  }
  function lane(from, to, list, side) {
    const direction = selectorLabel(from) + ' → ' + selectorLabel(to);
    return h('div', { class: ['cable-lane', !list.length && 'empty'], dataset: { side }, role: 'group', 'aria-label': direction },
      h('span', { class: 'cable-arrow', title: direction }, glyph(side === 'down' ? 'arrowDown' : 'arrowUp', 17)),
      !list.length ? h('small', { class: 'cable-empty' }, 'No rule') : null,
      list.map(rule => h('div', { class: 'cable-rule' }, rule.ports.map(p => port(portName(p), side)),
        rule.description ? h('small', {}, rule.description) : null)),
      h('button', { type: 'button', class: 'cable-add', 'aria-label': 'Add port · ' + direction, title: 'Add port · ' + direction,
        onclick: e => edit(null, side, e.currentTarget) }, glyph('plus', 16)));
  }
  const net = networkByName(endpointNetwork(a));
  const shared = net && net.name === endpointNetwork(b) && !net.defaultDeny;
  return h('div', { class: 'panel-body' },
    paneHead({ icon: there.length && back.length ? 'twoWay' : 'oneWay', kind: 'Connection',
      title: h('h2', { class: 'pane-title' }, there.length && back.length ? 'Both ways' : 'One way') }),
    h('div', { class: 'route' },
      endChip(a, { big: true }),
      h('div', { class: ['cable-path', travel.kind] },
        h('div', { class: 'cable-tools' },
          routeToggle(viaHub, travel.kind === 'direct'),
          h('button', { class: 'cable-unplug', 'aria-label': 'Unplug link', onclick: () => unplug(a, b) }, glyph('link', 14), 'Unplug')),
        h('div', { class: 'cable-lanes' },
          h('div', { class: 'cable-pair' }, lane(a, b, there, 'down'), a === b ? null : lane(b, a, back, 'up')), editor)),
      endChip(b, { big: true })),
    !viaHub && (travel.relays?.size || ['hub', 'partly'].includes(travel.kind))
      ? h('p', { class: 'pane-note' }, glyph('hub', 14), pathSentence(travel)) : null,
    !viaHub && travel.kind === 'idle' ? h('p', { class: 'pane-note' }, glyph('clock', 14), 'Waiting for the devices to come online.') : null,
    shared ? h('p', { class: 'pane-note' }, glyph('info', 14), h('span', {}, 'Shared VLAN access on ', vlanName(net.name), ' still applies if you remove this link.')) : null,
    travel.kind === 'cut' || travel.cut ? h('p', { class: 'pane-note warn' }, glyph('lock', 14),
      travel.kind === 'cut' ? pathSentence(travel) : 'Isolated VLANs still block some connections.') : null);
}

// --- actions ---------------------------------------------------------------------------------------

// Show the exact selectors whose link is about to change. Reuse the map's
// device portraits, including a network's router and the all-machines globe.
function unplugPreview(a, b) {
  const end = sel => vlanAccent(h('span', { class: 'link-end' },
    h('span', { 'aria-hidden': 'true' }, glyph(endIcon(sel), 27)), selectorLabel(sel)), sel);
  const name = sel => {
    const device = sel.startsWith('node:') && nodeByName(sel.slice(5));
    const type = device ? deviceLabel(device) === 'Tub' ? 'Tub' : 'Device' : 'Network';
    return sel === '*' ? selectorLabel(sel) : type + ' ' + selectorLabel(sel);
  };
  return h('div', { class: 'link-break', role: 'img',
    'aria-label': 'Disconnect ' + name(a) + ' from ' + name(b) },
    end(a), h('span', { class: 'link-cut', 'aria-hidden': 'true' }, h('i')), end(b));
}

// A patch lead controls the machine's existing enabled flag. A policy cable
// controls only the exact pair of selectors printed on the wire.
async function plug(n, network) {
  if (network && !n.disabled) return moveNode(n.name, network);
  const to = network ?? n.network;
  const reconnect = n.disabled;
  const text = reconnect
    ? ['Restore access on ', vlanName(to), ' under the current rules.', to !== n.network ? ' The machine gets a new address.' : '']
    : 'Mesh traffic stops. The address and rules stay saved.';
  if (!await confirmAction(reconnect ? `Reconnect ${n.name}?` : 'Unplug from this network?', text,
    reconnect ? 'Reconnect' : 'Unplug', reconnect ? 'primary' : 'danger',
    reconnect ? null : unplugPreview('node:' + n.name, to))) return;
  try {
    await api('/v1/hub/nodes/' + n.id, 'PATCH', { disabled: !reconnect, ...(to !== n.network ? { network: to } : {}) });
    toast(reconnect ? h('span', {}, n.name, ' connected to ', vlanName(to)) : `${n.name} unplugged`);
    await refresh();
  } catch (e) { failed(e); }
}

async function unplug(a, b) {
  const matches = state.hub.rules.filter(r => (r.from === a && r.to === b) || (r.from === b && r.to === a));
  if (!matches.length) return;
  const count = matches.length === 1 ? '1 rule' : matches.length + ' rules';
  const net = networkByName(endpointNetwork(a));
  const shared = net && net.name === endpointNetwork(b) && !net.defaultDeny;
  const info = `Removes ${count}. ${shared ? 'Shared VLAN access and other rules stay in place.' : 'Other access is unchanged.'}`;
  if (!await confirmAction('Unplug this link?', info, 'Unplug', 'danger', unplugPreview(a, b))) return;
  try {
    // Never replace the whole rule set from a potentially stale snapshot.
    for (const r of matches) await api('/v1/hub/rules/' + r.id, 'DELETE');
    select(null);
    toast('Link unplugged');
  } catch (e) { failed(e); }
  await refresh();
}

async function moveNode(name, network) {
  const n = nodeByName(name);
  const net = networkByName(network);
  if (!n || !net || n.network === network) return;
  const ok = await confirmAction([`Move ${name} to `, vlanName(network), '?'], `It gets a new address in ${net.subnet} and picks it up within a few seconds. Its open connections drop; rules that name the machine itself go with it.`, 'Move it', 'primary');
  if (!ok) return;
  try {
    const moved = await api(`/v1/hub/nodes/${n.id}`, 'PATCH', { network });
    toast(h('span', {}, name, ' is on ', vlanName(network), ' as ', moved.address));
    await refresh();
  } catch (e) {
    failed(e);
  }
}

async function setDisabled(n, disabled, box) {
  try {
    await api(`/v1/hub/nodes/${n.id}`, 'PATCH', { disabled });
    toast(disabled ? `${n.name} is switched off: the hub drops its traffic` : `${n.name} is switched back on`);
    await refresh();
  } catch (e) {
    box.checked = !disabled;
    failed(e);
  }
}

async function removeNode(n) {
  if (!(await confirmAction(`Remove ${n.name}?`, 'It leaves the mesh at once, and rules that name it are deleted. To bring it back it needs a new join code.', 'Remove'))) return;
  try {
    await api(`/v1/hub/nodes/${n.id}`, 'DELETE');
    toast(`${n.name} removed`);
    select(null);
    await refresh();
  } catch (e) {
    failed(e);
  }
}

async function deleteNetwork(net) {
  if (!(await confirmAction(['Delete ', vlanName(net.name), '?'], `Its subnet ${net.subnet} becomes free for the next network.`, 'Delete'))) return;
  try {
    await api(`/v1/hub/networks/${net.name}`, 'DELETE');
    toast(h('span', {}, vlanName(net.name), ' deleted'));
    select(null);
    await refresh();
  } catch (e) {
    failed(e);
  }
}

// Keep drawn cables scoped to their original endpoint type. A VLAN picker
// must never offer individual devices or the whole mesh.
function endpointField(label, initial, { scope = 'all', changed, requestMove } = {}) {
  const devices = state.hub.nodes.filter(n => n.kind === 'device').map(n => 'node:' + n.name);
  const networks = state.hub.networks.map(n => n.name);
  const choices = scope === 'vlan' ? networks : scope === 'device' ? devices : [...devices, ...networks, '*'];
  function identity(value) {
    const net = networkByName(value);
    if (net) {
      const icon = vlanAccent(glyph('router', 19), value);
      const name = vlanAccent(h('strong', {}, net.name), value);
      return [icon, h('span', { class: 'endpoint-copy' }, name, h('small', {}, net.subnet))];
    }
    return [glyph(endIcon(value), 18), h('span', { class: 'endpoint-copy' },
      h('strong', {}, selectorLabel(value)), h('small', {}, endAbout(value)))];
  }
  return endpointPicker({
    label, initial, glyph, identity, changed, requestMove, text: selectorLabel, vlanOnly: scope === 'vlan',
    choices: state.tubEditor ? choices.filter(v => v !== state.tubSource) : choices,
    keywords(v) {
      const node = v.startsWith('node:') && nodeByName(v.slice(5));
      const details = node ? [deviceLabel(node), node.network, node.address] : [endAbout(v)];
      return [selectorLabel(v), ...details].join(' ');
    },
  });
}

const PORT_SERVICES = [
  ['Web', 'globe', ['80/tcp', '443/tcp']],
  ['SSH', 'terminal', ['22/tcp']],
  ['DNS', 'network', ['53']],
];

function portField(start) {
  const initial = start.map(p => p.trim().toLowerCase());
  const specific = initial.filter(p => !['any', '*', 'ping', 'icmp'].includes(p));
  let mode = initial.some(p => p === 'any' || p === '*') ? 'any' : specific.length ? 'specific' : 'icmp';
  const rows = h('div', { class: 'port-rows' });
  const shortcuts = h('div', { class: 'port-services', role: 'group', 'aria-label': 'Add a service' });
  const add = h('button', { type: 'button', class: 'port-add', onclick: () => addRow().focus() }, glyph('plus', 15), 'Add port');
  const editor = h('div', { class: 'port-editor', hidden: mode !== 'specific' }, shortcuts, rows, add);
  const modes = segmented([['any', 'All ports'], ['specific', 'Specific ports'], ['icmp', 'Ping only']], mode, value => {
    mode = value;
    editor.hidden = mode !== 'specific';
    if (!editor.hidden && !rows.childElementCount) addRow();
    changed();
  }, 'Ports');

  function changed() {
    add.disabled = rows.childElementCount >= 32;
    const existing = [...rows.children].map(readRow).filter(Boolean);
    for (const [i, button] of [...shortcuts.children].entries()) {
      const missing = PORT_SERVICES[i][2].filter(spec => !existing.includes(spec));
      button.disabled = !missing.length || existing.length + missing.length > 32;
    }
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function addRow(spec = '') {
    const [number, proto = 'both'] = spec.split('/');
    const input = h('input', { value: number, placeholder: 'Port or range', 'aria-label': 'Port or range', autocomplete: 'off', spellcheck: 'false' });
    const protocols = segmented([['tcp', 'TCP'], ['udp', 'UDP'], ['both', 'Both']], proto, value => {
      row.dataset.protocol = value;
      changed();
    }, 'Protocol');
    input.oninput = changed;
    const remove = h('button', { type: 'button', class: 'port-remove', 'aria-label': 'Remove port', title: 'Remove port',
      onclick: () => {
        row.remove();
        if (!rows.childElementCount) addRow().focus();
        changed();
      },
    }, glyph('close', 16));
    const row = h('div', { class: 'port-row', dataset: { protocol: proto } }, input, protocols, remove);
    rows.append(row);
    changed();
    return input;
  }
  function readRow(row) {
    const number = row.querySelector('input').value.trim();
    const proto = row.dataset.protocol;
    return number && proto !== 'both' ? number + '/' + proto : number;
  }
  for (const [label, icon, specs] of PORT_SERVICES) {
    shortcuts.append(h('button', { type: 'button', class: 'chip-btn', 'aria-label': label,
      onclick: () => {
        const existing = [...rows.children].map(readRow);
        const missing = specs.filter(p => !existing.includes(p));
        if (existing.filter(Boolean).length + missing.length > 32) return;
        for (const row of [...rows.children]) if (!readRow(row)) row.remove();
        for (const spec of missing) addRow(spec);
        changed();
      },
    }, glyph(icon, 14), label, h('span', {}, specs.map(s => s.split('/')[0]).join(', '))));
  }
  if (mode === 'specific') specific.forEach(addRow);
  function read() {
    if (mode !== 'specific') return [mode];
    const ports = [];
    for (const row of rows.children) {
      const input = row.querySelector('input');
      readPortNumber(input);
      ports.push(readRow(row));
    }
    // Keep explicit ping on strict rules that also list numbered ports.
    if (specific.length && initial.some(p => p === 'icmp' || p === 'ping')) ports.push('icmp');
    return [...new Set(ports)];
  }
  return { el: h('div', { class: 'field port-field' }, h('div', { class: 'port-title' }, 'Ports'), modes, editor), read };
}

/** Buttons where one is chosen at a time, like radio buttons. */
function segmented(options, value, onpick, label, iconsOnly = false) {
  const host = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  host.append(...options.map(([v, text, icon]) => h('button', {
    type: 'button', role: 'radio', title: iconsOnly ? text : undefined, 'aria-label': iconsOnly ? text : undefined,
    'aria-checked': String(v === value), class: ['seg-btn', v === value && 'on'],
    onclick: (ev) => {
      host.querySelectorAll('.seg-btn').forEach((b) => (b.classList.remove('on'), b.setAttribute('aria-checked', 'false')));
      ev.currentTarget.classList.add('on');
      ev.currentTarget.setAttribute('aria-checked', 'true');
      onpick(v);
    },
  }, icon ? glyph(icon, 15) : null, iconsOnly ? null : text)));
  return host;
}

/** Allow traffic from one end to the other: a new rule, or a change to one (replacing it). */
function linkScope(from, to) {
  if (state.tubEditor && !to) return 'Choose a device or VLAN.';
  if (!from || !to) return 'Choose two endpoints. A VLAN includes every machine that joins it later.';
  if ([from, to].includes('*')) return 'Every machine includes all VLANs. Isolation still takes priority.';
  const a = endpointNetwork(from), b = endpointNetwork(to);
  const count = [from, to].filter(end => end.startsWith('node:')).length;
  const scope = ['This connects all current and future machines on both VLANs.', 'One machine and all current and future members of the selected VLAN.', 'Connect these two nodes directly'][count];
  if (a === b) return h('span', {}, 'Devices on ', vlanName(a), ' already have full access to each other. This rule cannot restrict it.');
  if ([a, b].some(name => networkByName(name)?.isolated)) return `${scope} This link will stay paused while either VLAN is isolated.`;
  return scope;
}

function ruleDialog({ from, to, ports: given, cable = false }) {
  const scope = h('p', { class: 'link-scope', 'aria-live': 'polite' }, linkScope(from, to));
  let enforce = false;
  const control = toggle(false, 'Enforced', on => { enforce = on; });
  const checkbox = control.querySelector('input');
  const detail = h('span', { 'aria-live': 'polite' });
  const enforcement = settingRow([glyph('hub', 16), 'Enforced'], detail, control);
  enforcement.classList.add('link-enforcement');
  function updateScope() {
    const a = fromSel.value, b = toSel.value;
    scope.replaceChildren(linkScope(a, b));
    const vlan = enforcedVlan(a, b);
    const routed = state.hub.rules.some(r => r.viaHub &&
      ((r.from === a && r.to === b) || (r.from === b && r.to === a)));
    // Inherited routing is displayed but never copied into a permanent rule.
    checkbox.disabled = !!vlan || routed;
    checkbox.checked = checkbox.disabled || enforce;
    detail.replaceChildren(vlan ? h('span', {}, 'Proxied over the hub by VLAN ', vlanName(vlan), '.') :
      routed ? 'This connection is already proxied over the hub.' : 'Proxy this connection through the hub.');
  }
  const scopeFor = value => !cable ? 'all' : value.startsWith('node:') ? 'device' : 'vlan';
  const fromSel = endpointField('From', from, { scope: scopeFor(from), changed: updateScope });
  if (state.tubEditor) fromSel.trigger.disabled = true;
  const toSel = endpointField('To', to, { scope: scopeFor(to), changed: updateScope });
  updateScope();
  const portsField = portField(given ?? ['any']);
  const desc = h('input', { 'aria-label': 'Notes', maxlength: 200, placeholder: 'What is this connection for?', value: '' });
  let bothWays = true;
  const direction = segmented([[false, 'One way', 'oneWay'], [true, 'Both ways', 'twoWay']], bothWays,
    v => { bothWays = v; }, 'Connection direction', true);
  const title = cable ? (from.startsWith('node:') && to.startsWith('node:') ? 'Direct connection' :
    !from.startsWith('node:') && !to.startsWith('node:') ? 'Link two VLANs' : 'Link a machine and a VLAN') : 'Allow traffic';
  return dialog(state.tubEditor ? 'New connection' : title, () => [
    scope,
    h('div', { class: 'two direction-row' }, fromSel.el,
      h('div', { class: 'link-direction' }, direction), toSel.el),
    portsField.el,
    enforcement,
    h('details', { class: 'more rule-notes' }, h('summary', {}, 'Notes'), desc),
  ], [
    { label: 'Cancel' },
    {
      label: cable || state.tubEditor ? 'Connect' : 'Allow it',
      kind: 'primary',
      submit: true,
      run: async () => {
        const ports = portsField.read();
        if (!fromSel.value || !toSel.value) throw new Error('choose where the traffic comes from and where it goes');
        if (!ports.length) throw new Error('name at least one port');
        if (fromSel.value === toSel.value && fromSel.value.startsWith('node:')) throw new Error('pick two different machines: a machine always reaches itself');
        const body = { from: fromSel.value, to: toSel.value, ports, ...(enforce && !checkbox.disabled ? { viaHub: true } : {}), ...(desc.value ? { description: desc.value } : {}) };
        await api('/v1/hub/rules', 'POST', bothWays ? { ...body, bothWays: true } : body);
        toast(h('span', {}, 'Link saved · ', vlanName(body.from), bothWays ? ' ↔ ' : ' → ', vlanName(body.to), ' · ', portsLabel(ports)));
        await refresh();
        if (!state.tubEditor) select({ type: 'wire', from: body.from, to: body.to });
      },
    },
  ]);
}

function newNetworkDialog() {
  const picker = vlanColorPicker();
  const name = h('input', { required: true, maxlength: 32, pattern: '[a-z0-9][a-z0-9\\-]*', placeholder: 'databases' });
  let isolated = false;
  let enforce = false;
  dialog('New VLAN router', () => [
    field('Name', name, 'Lowercase letters, digits and dashes. It gets the next free subnet of your addresses.'),
    picker.el,
    settingRow('Isolate', 'Cut it off from every other network: its machines reach only each other, whatever the rules say.', toggle(false, 'Isolate', (on) => (isolated = on))),
    settingRow([glyph('hub', 16), 'Enforced'], 'Send everything to and from its machines through the hub, which checks every packet, rather than straight between machines.', toggle(false, 'Enforce rules at the hub', (on) => (enforce = on))),
  ], [
    { label: 'Cancel' },
    {
      label: 'Create network',
      kind: 'primary',
      submit: true,
      run: async () => {
        if (!name.reportValidity()) return false;
        if (networkByName(name.value.trim())) throw new Error('a VLAN with this name already exists');
        const r = await api(`/v1/hub/networks/${encodeURIComponent(name.value.trim())}`, 'PUT', { isolated, enforce, color: picker.read() });
        toast(h('span', {}, vlanAccent(h('span', {}, r.name), r.name, r), ' created with subnet ', r.subnet));
        await refresh();
        if (state.page === 'topology') {
          select({ type: 'network', name: r.name });
          map?.locate(`net:${r.name}`);
        }
      },
    },
  ]);
}

function addMachineDialog(network = 'default') {
  const net = endpointField('VLAN', networkByName(network)?.name ?? state.hub.networks[0]?.name, { scope: 'vlan' });
  const name = h('input', { maxlength: 32, pattern: '[a-z0-9][a-z0-9\\-]*', placeholder: 'Taken from its hostname' });
  const uses = h('input', { type: 'number', min: 1, max: 1000, value: 1 });
  const ttl = h('select', {}, [['60', 'An hour'], ['1440', 'A day'], ['10080', 'A week']].map(([v, l]) => h('option', { value: v }, l)));
  uses.oninput = () => { name.disabled = Number(uses.value) > 1; };
  net.trigger.id = 'join-vlan';
  dialog('Add an external device', () => [
    h('p', { class: 'dialog-lede' }, 'Run a join command on a computer or server. It will appear on the map with full access to machines on its VLAN. For access to just one tub, put the device on a separate VLAN and wire it to that tub.'),
    h('div', { class: 'two join-fields' },
      h('div', { class: 'field' }, h('label', { for: net.trigger.id }, 'VLAN'), net.el), field('Name', name)),
    h('details', { class: 'more' },
      h('summary', {}, 'More options'),
      h('div', { class: 'two' }, field('Machines', uses, 'More than one for a fleet an agent deploys.'), field('Code works for', ttl)),
    ),
  ], [
    { label: 'Cancel' },
    {
      label: 'Make a join code',
      kind: 'primary',
      submit: true,
      run: async () => {
        if (!uses.reportValidity() || !name.reportValidity()) return false;
        const n = Number(uses.value) || 1;
        const r = await api('/v1/hub/codes', 'POST', { deviceType: 'external', network: net.value, uses: n, ttlMinutes: Number(ttl.value), ...(name.value && n === 1 ? { name: name.value } : {}) });
        dialog('Run this on the machine', () => [
          h('ol', { class: 'steps' },
            h('li', {}, h('p', { class: 'step-title' }, 'Run this in a terminal on the machine'), h('p', { class: 'step-desc' }, 'Linux or macOS. It installs shebang-mesh, joins ', vlanName(net.value), ' and starts at boot.'), copyable(r.commands.unix, { wrap: true })),
            h('li', {}, h('p', { class: 'step-title' }, 'Already installed? Run this instead'), copyable(r.commands.join, { wrap: true }), h('details', { class: 'more' }, h('summary', {}, 'Show join code'), copyable(r.code, { big: true }))),
            h('li', {}, h('p', { class: 'step-title' }, 'Watch it appear'), h('p', { class: 'step-desc' }, 'It shows up on ', vlanName(net.value), ' within a few seconds of joining.')),
          ),
          h('p', { class: 'dialog-foot' }, glyph('clock', 14), `Works for ${n === 1 ? 'one machine' : `${n} machines`} until ${new Date(r.expiresAt).toLocaleString()}.`),
          h('details', { class: 'more' }, h('summary', {}, 'In a container'), copyable(r.commands.container, { wrap: true })),
        ], [{ label: 'Done', kind: 'primary', run: (close) => { close(); void refresh(); return false; } }]);
      },
    },
  ]);
}

/** Buttons that each switch on or off, for picking several things. */
function toggleChips(options, chosen) {
  const picked = new Set(chosen);
  const host = h('div', { class: 'chips', role: 'group' });
  host.append(...options.map((o) => {
    // A plain string starts a new group of chips, with it as the group's label.
    if (typeof o === 'string') return h('span', { class: 'chips-label' }, o);
    const [v, text, icon] = o;
    const b = h('button', {
      type: 'button', class: ['chip-btn', picked.has(v) && 'on'], 'aria-pressed': String(picked.has(v)),
      onclick: () => {
        if (picked.has(v)) picked.delete(v);
        else picked.add(v);
        b.classList.toggle('on', picked.has(v));
        b.setAttribute('aria-pressed', String(picked.has(v)));
      },
    }, icon ? glyph(icon, 14) : null, text);
    return vlanAccent(b, v);
  }));
  return { el: host, value: () => [...picked] };
}

function assistDialog() {
  const d = state.hub;
  const label = h('input', { maxlength: 80, placeholder: 'Mum\'s laptop' });
  const who = toggleChips([
    ['*', 'Every machine', 'globe'],
    'Networks',
    ...d.networks.map((n) => [n.name, n.name, 'router']),
    'Machines',
    ...d.nodes.filter((n) => n.kind === 'device').map((n) => [`node:${n.name}`, n.name, machineIcon(n)]),
  ], ['*']);
  let ttl = '120';
  const keys = h('textarea', { rows: 3, placeholder: 'ssh-ed25519 AAAA... you@laptop' });
  dialog('Help someone', () => [
    h('p', { class: 'dialog-lede' }, 'They get a one-time page with a command to run: no install, no admin rights. It removes itself when the session ends, and their page has a stop button.'),
    field('Who it is for', label),
    field('Who may connect to them', who.el, 'Their machine takes SSH only from these.'),
    field('Session lasts', segmented([['60', 'An hour'], ['120', 'Two hours'], ['480', 'Eight hours'], ['1440', 'A day']], ttl, (v) => (ttl = v), 'Session lasts')),
    h('details', { class: 'more', open: !d.sshKeys.length }, h('summary', {}, d.sshKeys.length ? `SSH keys: your ${d.sshKeys.length} saved key${d.sshKeys.length === 1 ? '' : 's'}` : 'SSH keys'),
      field('Keys for this session', keys, d.sshKeys.length ? 'Leave empty to use the keys saved in Settings.' : 'Paste the public keys helpers connect with, or save default keys in Settings.')),
  ], [
    { label: 'Cancel' },
    {
      label: 'Make the link',
      kind: 'primary',
      submit: true,
      run: async () => {
        const sel = who.value();
        const sshKeys = keys.value.split('\n').map((x) => x.trim()).filter(Boolean);
        if (!sshKeys.length && !d.sshKeys.length) throw new Error('add an SSH key, here or in Settings, so a helper can connect');
        const r = await api('/v1/hub/assist', 'POST', { ...(label.value ? { label: label.value } : {}), from: sel.length ? sel : ['*'], ttlMinutes: Number(ttl), ...(sshKeys.length ? { sshKeys } : {}) });
        dialog('Send them this link', () => [
          copyable(r.link, { wrap: true, big: true }),
          h('p', { class: 'dialog-foot' }, glyph('info', 14), 'It opens once: the first browser to open it is the one shown the command. The session shows on the Assist page.'),
        ], [{ label: 'Done', kind: 'primary', run: () => refresh() }]);
      },
    },
  ]);
}

// Serialize saves so an earlier, slower drag cannot overwrite a later one.
let layoutSave = Promise.resolve();
function saveLayout(positions) {
  layoutSave = layoutSave.then(() => persistLayout(positions));
  return layoutSave;
}

async function persistLayout(positions) {
  try {
    const r = await api('/v1/hub/layout', 'PUT', { positions });
    state.hub.layout = r.positions;
  } catch (e) {
    failed(e);
  }
}

// --- pages ---------------------------------------------------------------------------------------

/** A page's top: its name, a line on how things stand, and what you can do. */
function pageHead(title, summary, ...actions) {
  return h('div', { class: 'page-head' },
    h('div', { class: 'page-titles' }, h('h1', {}, title), summary ? h('p', { class: 'page-summary' }, summary) : null),
    h('div', { class: 'page-actions' }, actions),
  );
}

function searchBox(placeholder, oninput) {
  return h('label', { class: 'search' }, glyph('search', 15), h('input', { type: 'search', placeholder, 'aria-label': placeholder, oninput: (ev) => oninput(ev.target.value.trim().toLowerCase()) }));
}

// --- the map's gauges -----------------------------------------------------------------------------

let gauges = null;

/**
 * Two dials in the map's corner: all the traffic between your machines now, and the share of
 * it the hub carries. Total reads on a log scale from 100 B/s to 100 MB/s, a decade a tick, so
 * a trickle and a flood both show; the hub's dial is its share of the total.
 */
function trafficGauges() {
  const R = 34;
  const CX = 42;
  const CY = 40;
  const arc = `M ${CX - R} ${CY} A ${R} ${R} 0 0 1 ${CX + R} ${CY}`;
  const dial = (kind, label, ticks) => {
    const value = s('path', { d: arc, class: 'dial-value', pathLength: 100, 'stroke-dasharray': '0 100' });
    const marks = Array.from({ length: ticks + 1 }, (_, i) => {
      const t = Math.PI * (1 - i / ticks);
      const [c, sn] = [Math.cos(t), Math.sin(t)];
      return s('line', { class: 'dial-tick', x1: CX + c * (R + 5), y1: CY - sn * (R + 5), x2: CX + c * (R + 8), y2: CY - sn * (R + 8) });
    });
    const big = h('span', { class: 'gauge-value' }, '0 B/s');
    const sub = h('span', { class: 'gauge-sub' }, '');
    const el = h('div', { class: ['gauge', kind], role: 'img' },
      h('div', { class: 'gauge-dial' },
        s('svg', { class: 'dial', viewBox: '0 0 84 46', width: 84, height: 46, 'aria-hidden': 'true' }, marks, s('path', { d: arc, class: 'dial-track' }), value),
        big,
      ),
      h('span', { class: 'gauge-label' }, label),
      sub,
    );
    return {
      el,
      set(share, text, more, spoken) {
        value.setAttribute('stroke-dasharray', `${(Math.max(0, Math.min(1, share)) * 100).toFixed(1)} 100`);
        value.classList.toggle('zero', !(share > 0));
        big.textContent = text;
        sub.textContent = more;
        el.setAttribute('aria-label', spoken);
      },
    };
  };
  const total = dial('total', 'Total traffic', 6);
  const hub = dial('hub', 'Hub proxied', 4);
  const el = h('div', { class: 'map-gauges', title: 'Traffic between your machines over the last few seconds' }, total.el, hub.el);
  return {
    el,
    set(t) {
      const all = t?.bps ?? 0;
      const viaHub = t?.hubBps ?? 0;
      const share = all ? viaHub / all : 0;
      total.set(all > 0 ? (Math.log10(all) - 2) / 6 : 0, rate(all), all ? `${rate(t.directBps ?? 0)} direct` : 'quiet', `Total traffic ${rate(all)}`);
      hub.set(share, all ? `${Math.round(share * 100)}%` : '0%', rate(viaHub), `Hub proxied ${rate(viaHub)}, ${Math.round(share * 100)} percent of all traffic`);
    },
  };
}

function pageTopology(page) {
  const iconBtn = (name, label, run, cls) => h('button', { class: ['btn', 'icon-btn', cls], onclick: run, title: label, 'aria-label': label }, glyph(name, 16));
  const liveToggle = h('label', { class: 'switch compact', title: 'Show traffic moving along the links' },
    h('input', { type: 'checkbox', checked: state.showTraffic, onchange: (ev) => ((state.showTraffic = ev.target.checked), state.showTraffic ? refreshTraffic() : map?.render()) }),
    glyph('activity', 15),
    h('span', {}, 'Live'),
  );
  gauges = trafficGauges();
  gauges.set(state.traffic?.totals);
  const holder = h('div', { class: 'map' },
    state.remote ? null : gauges.el,
    h('div', { class: 'map-controls', role: 'toolbar', 'aria-label': 'Map view' },
      iconBtn('zoomIn', 'Zoom in', () => map?.zoomIn()),
      iconBtn('zoomOut', 'Zoom out', () => map?.zoomOut()),
      iconBtn('fit', 'Fit everything in view', () => map?.fit()),
      h('span', { class: 'map-controls-gap' }),
      iconBtn('arrange', 'Auto arrange: linked networks side by side, as few crossings as it can find', () => map?.arrange()),
    ),
  );
  page.append(
    h('div', { class: 'toolbar center-tools' },
      ownHead ? h('div', { class: 'top-status', id: 'top-status' }) : h('h1', {}, 'Network center'),
      state.remote ? null : [
      h('button', { class: 'btn primary', onclick: () => addMachineDialog() }, glyph('plus', 15), 'Add device'),
      h('button', { class: 'btn', onclick: newNetworkDialog }, glyph('router', 15), 'New VLAN'),
      h('button', { class: 'btn', onclick: () => ruleDialog({}) }, glyph('link', 15), 'Allow traffic'),
      h('button',{class:'btn',onclick:()=>newTunnel()},glyph('key',15),'Tunnel'),
      !ownHead ? h('button', { class: 'btn', onclick: assistDialog }, glyph('help', 15), 'Help someone') : null,
      h('span', { class: 'spacer' }),
      liveToggle],
    ),
    holder,
  );
  if (ownHead) renderStatus();
  if (state.remote && !state.hub.nodes.length) {
    holder.append(emptyState('network', 'No machines here', 'This instance has no tubs on the head yet.'));
  }
  if (project && !state.hub.nodes.some(inProject)) toast('No machines from ' + project + ' are visible on this mesh.');
  map = createMap(holder, {
    projectMember: project ? inProject : null,
    data: () => state.hub,
    traffic: () => state.traffic,
    showTraffic: () => state.showTraffic,
    selection: () => state.selection,
    select: (sel) => select(sel),
    wire: (from, to) => ruleDialog({ from, to, cable: true }),
    move: (name, network) => moveNode(name, network),
    chooseDestination, attachTunnel, tunnelDetails, plug, unplug, readOnly: !!state.remote,
    addMachine: (network) => addMachineDialog(network),
    saveLayout: state.remote ? () => {} : saveLayout,
  });
  map.render();
  void refreshTraffic();
}

// A tunnel never imports a friend's inventory into local network selectors.
async function changeTunnel(data) {
  const result=await api('/v1/hub/tunnels','POST',data);
  state.hub=await api('/v1/hub');
  map?.render();
  return result;
}

// Keep a device's stable ID across the invitation. A name can change while
// waiting for the other person, and a code must never grant access by itself.
function cableSource(from) {
  if (!from.startsWith('node:')) return { key: 'net:' + from, name: from, from };
  const node = nodeByName(from.slice(5));
  return node && { key: 'node:' + node.id, name: node.name, from };
}

function suggestedSource(t) {
  let key;
  try { key = sessionStorage.getItem('mesh-source:' + t.id); } catch {}
  if (!key || t.links.some(l => l.key === key)) return;
  if (key.startsWith('net:')) return networkByName(key.slice(4)) && cableSource(key.slice(4));
  const node = state.hub.nodes.find(n => n.kind === 'device' && 'node:' + n.id === key);
  return node && cableSource('node:' + node.name);
}

function chooseDestination(from) {
  const source = cableSource(from);
  if (!source) return;
  const search = h('input', { type: 'search', placeholder: 'Find a tunnel, VLAN or device', 'aria-label': 'Find a destination' });
  const list = h('div', { class: 'destinations' });
  const blocked = networkByName(endpointNetwork(from))?.isolated || (from.startsWith('node:') && nodeByName(source.name)?.disabled);
  dialog('Connect from ' + source.name, close => {
    function option(name, detail, icon, action) {
      return h('button', { type: 'button', class: 'destination', onclick: () => { close(); action(); } },
        h('span', { class: 'dest-icon' }, icon),
        h('span', { class: 'dest-text' }, h('strong', {}, name), h('small', {}, detail)), glyph('chevron', 14));
    }
    function draw() {
      const q = search.value.trim().toLowerCase();
      clear(list);
      function group(label, rows) {
        const matches = rows.filter(row => (label + ' ' + row.textContent).toLowerCase().includes(q));
        if (matches.length) list.append(h('section', {}, h('h3', {}, label), matches));
      }
      if (!blocked) group('Tunnels', (state.hub.tunnels ?? []).map(t => {
        const linked = t.links.some(l => l.key === source.key);
        const status = linked ? 'Connected · Manage' : t.pending ? 'Waiting for friend' : t.online ? 'Share with friend' : 'Offline';
        return option(t.name, status, t.photo ? h('img', { src: t.photo, alt: '', onerror: e => e.target.replaceWith(glyph('key')) }) : glyph('key'),
          () => linked || t.pending || !t.online ? tunnelDetails(t.id) : attachTunnel(t.id, from));
      }));
      group('VLANs', state.hub.networks.filter(n => n.name !== from).map(n =>
        option(n.name, n.subnet + (n.isolated ? ' · Isolated' : ''), vlanAccent(glyph('router', 19), n.name),
          () => ruleDialog({ from, to: n.name, cable: true }))));
      group('Devices', state.hub.nodes.filter(n => n.kind === 'device' && 'node:' + n.name !== from).map(n =>
        option(n.name, [n.network, n.address, n.disabled && 'Switched off'].filter(Boolean).join(' · '), glyph(machineIcon(n), 19),
          () => ruleDialog({ from, to: 'node:' + n.name, cable: true }))));
      if (!list.childElementCount) list.append(h('p', { class: 'hint' }, q ? 'No matching destinations.' : 'No other destinations yet.'));
    }
    search.addEventListener('input', draw);
    draw();
    return [h('div', { class: 'destination-tools' }, search,
      h('button', { type: 'button', class: 'btn', onclick: () => { close(); newTunnel(false, blocked ? null : source); } },
        glyph('plus', 15), 'Create tunnel')),
      blocked ? h('p', { class: 'hint' }, 'Only enabled devices and non-isolated VLANs can be shared through tunnels.') : null, list];
  }, [{ label: 'Cancel' }]);
}

function newTunnel(join=false, source=null) {
  if(!state.hub.connect) return dialog('Shebang Connect',()=>ownHead?[
    h('p',{},'To share a tunnel, link the same Shebang account to this dashboard and turn on Connect.'),
    h('div',{class:'row-actions'},
      h('a',{class:'btn',href:'/#/settings/account',target:'_parent'},'Your account'),
      h('a',{class:'btn',href:'/#/settings/connect',target:'_parent'},'Open Connect'))
  ]:h('p',{},'Turn on Shebang Connect to share a tunnel.'),[{label:'Close'}]);
  const input=h('input',{maxlength:join?64:48,autocomplete:'off',placeholder:join?'Paste your friend’s code':'Studio link'});
  dialog(join?'Join a tunnel':'New tunnel',close=>[
    source ? h('p',{},'From ',h('strong',{},source.name),'. Confirm sharing after your friend joins.') : null,
    !source && !join && state.hub.tunnels?.length ? h('div',{},h('h3',{},'Your tunnels'),state.hub.tunnels.map(t=>h('button',{type:'button',class:'btn small',onclick:()=>{
      close();map?.locate('tunnel:'+t.id);tunnelDetails(t.id);
    }},t.name))) : null,
    field(join?'Connect code':'Tunnel name',input,'Both sides see profile photos and shared attachments. Incoming traffic starts blocked. Private heads connect directly over WireGuard and exchange public endpoints.'),
    h('button',{class:'btn small',type:'button',onclick:()=>{close();newTunnel(!join,source);}},join?'Create a tunnel instead':'I have a code')
  ],[{label:'Cancel'},{label:join?'Join':'Create code',submit:true,kind:'primary',run:async()=>{
    const {id,code}=await changeTunnel(join?{op:'join',code:input.value}:{op:'create',name:input.value});
    if(source) try { sessionStorage.setItem('mesh-source:'+id,source.key); } catch {}
    map?.locate('tunnel:'+id);
    if(code) dialog('One-time Connect code',()=>[copyable(code),h('p',{class:'hint'},'Send it privately. Your friend has 15 minutes to join from Network center → Tunnel → I have a code.')],[{label:'Done'}]);
    else if(source) attachTunnel(id,source.from);
    else tunnelDetails(id);
  }}]);
}

function attachTunnel(id,target) {
  const t=state.hub.tunnels.find(t=>t.id===id);
  const node=target.startsWith('node:') && state.hub.nodes.find(n=>n.name===target.slice(5));
  if(!t || !target || target.startsWith('tunnel:')) return;
  const key=node?'node:'+node.id:'net:'+target;
  const what=node?'device '+node.name:'network '+target+' and all its current and future devices';
  dialog('Connect to '+t.name,()=>h('p',{},'Share the '+what+' with your friend? They will see names and mesh addresses. Incoming ports for this tunnel: '+(t.inbound.join(', ')||'blocked')+'.'),
    [{label:'Cancel'},{label:'Connect',kind:'primary',run:async()=>{await changeTunnel({op:'attach',id,target:key});try{sessionStorage.removeItem('mesh-source:'+id);}catch{}tunnelDetails(id);}}]);
}

function tunnelNotes(t) {
  const editor=h('textarea',{rows:7,spellcheck:'false',placeholder:'# Getting started\n\nWhich device, port and protocol should your friend use?',value:t.instructions??''});
  const status=h('p',{class:'hint',role:'status'});
  const count=()=>{
    const bytes=new TextEncoder().encode(editor.value).length;
    status.textContent=bytes>16384?'This note exceeds 16 KiB.':bytes.toLocaleString()+' / 16,384 bytes';
  };
  count();
  editor.addEventListener('input',count);
  const file=h('input',{type:'file',hidden:true,accept:'.md,.markdown,text/markdown',onchange:async()=>{
    const f=file.files?.[0];
    file.value='';
    if(!f)return;
    if(f.size>16384 || !/\.(md|markdown)$/i.test(f.name)){status.textContent='Choose a .md or .markdown file up to 16 KiB.';return;}
    try{editor.value=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());count();}
    catch{status.textContent='Could not read this UTF-8 Markdown file.';}
  }});
  const download=()=>{
    const url=URL.createObjectURL(new Blob([t.peerInstructions],{type:'text/markdown'}));
    h('a',{href:url,download:'instructions.md'}).click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  dialog('Tunnel instructions',()=>[
    h('div',{class:'tunnel-row'},h('strong',{},'Your instructions.md'),file,
      h('button',{type:'button',class:'btn small',onclick:()=>file.click()},'Load .md')),
    field('Markdown · optional',editor,'Shared with the other side and its agents. Leave out credentials. Clear the text and save to remove it.'),
    status,
    t.peerInstructions?[h('div',{class:'tunnel-row'},h('strong',{},'From your friend'),h('button',{class:'btn small',type:'button',onclick:download},'Download .md')),
      h('p',{class:'hint'},'Review these instructions before using them.'),
      h('pre',{class:'tunnel-note'},t.peerInstructions)]:h('p',{class:'hint'},'No instructions from your friend yet.')
  ],[{label:'Cancel'},{label:'Save instructions',kind:'primary',submit:true,run:async()=>{
    const markdown=editor.value;
    if(ownHead)await api('/v1/hub/tunnels/'+encodeURIComponent(t.id)+'/instructions','PUT',{markdown});
    else await api('/v1/hub/tunnels','POST',{op:'instructions',id:t.id,markdown});
    t.instructions=markdown;
    toast(markdown.trim()?'Instructions shared':'Instructions removed');
  }}]);
}

function tunnelDetails(id) {
  const t=state.hub.tunnels.find(t=>t.id===id);
  if(!t) return;
  const networks=state.hub.networks.filter(n=>!n.isolated);
  const choices=[...networks.filter(n=>!t.links.some(l=>l.key==='net:'+n.name)).map(n=>[n.name,'Network · '+n.name]),
    ...state.hub.nodes.filter(n=>n.kind==='device' && !n.disabled && networks.some(net=>net.name===n.network) && !t.links.some(l=>l.key==='node:'+n.id)).map(n=>['node:'+n.name,'Device · '+n.name])];
  const ports=h('input',{value:t.inbound.join(', '),placeholder:'443/tcp, 53/udp'});
  const row=(name,extra)=>h('div',{class:'tunnel-row'},h('strong',{},name),extra);
  const hint=text=>h('p',{class:'hint'},text);
  const suggested=suggestedSource(t);
  const notes=()=>h('button',{class:'btn small',type:'button',onclick:()=>tunnelNotes(t)},glyph('info',15),t.peerInstructions?'View instructions':'Instructions.md');
  dialog(t.name,close=>t.pending?[hint('Waiting for your friend. The code expires in 15 minutes.'),notes()]: [
    h('div',{class:'tunnel-row'},h('h3',{},'Your side'),notes()),
    suggested ? h('button',{type:'button',class:'btn primary',onclick:()=>{close();attachTunnel(id,suggested.from);}},'Connect '+suggested.name) : null,
    t.links.length?t.links.map(l=>row(l.name,h('button',{class:'btn small',type:'button',onclick:async()=>{
      try{await changeTunnel({op:'detach',id,target:l.key});close();tunnelDetails(id);}catch(e){failed(e);}
    }},'Disconnect'))):hint('Drag a cable from a device or VLAN to the tunnel on your map.'),
    choices.length? h('select',{'aria-label':'Connect a network or device',onchange:e=>{
      if(e.target.value){close();attachTunnel(t.id,e.target.value);}
    }},h('option',{value:''},'Connect a network or device…'),choices.map(([value,label])=>h('option',{value},label))):null,
    field('Allow incoming traffic',ports,'Applies to every attachment here. Separate ports with commas. Use icmp for ping, any for all traffic, or leave empty to block.'),
    h('h3',{},'Friend’s side'),
    !t.online?hint('Shebang Connect is offline. Traffic is paused.'): [
      t.remote.length?t.remote.map(r=>h('div',{},r.type==='Network'?h('strong',{},r.name):null,r.devices.map(n=>row(n.name,h('code',{},n.address))))):hint('No devices or networks shared yet.'),
      hint('They allow incoming traffic on '+(t.outbound.join(', ')||'no ports')+'.')]
  ],[{label:t.pending?'Cancel code':'Remove tunnel',kind:'danger',run:async()=>{
    if(!await confirmAction('Remove '+t.name+'?','This disconnects both sides and invalidates the code.','Remove')) return false;
    await changeTunnel({op:'remove',id});
  }},{label:'Close'},...t.pending?[]:[{label:'Save rules',kind:'primary',submit:true,run:async()=>{
    await changeTunnel({op:'rules',id,ports:ports.value.split(',').map(p=>p.trim()).filter(Boolean)});
  }}]]);
}

function emptyState(icon, title, text, action) {
  return h('div', { class: 'empty' }, h('span', { class: 'empty-icon' }, glyph(icon, 22)), h('h2', {}, title), h('p', {}, text), action ?? null);
}

/** A short bar for a share of the busiest machine's traffic (a style property: the page allows no inline styles). */
function rateBar(share) {
  const bar = h('span', { class: 'rate-bar' });
  bar.style.setProperty('--w', `${Math.max(4, Math.round(share * 100))}%`);
  return bar;
}

// What the Machines page is showing, kept across its refreshes.
const machinesView = { show: 'all', q: '' };

function pageDevices(page) {
  const d = state.hub;
  const online = d.nodes.filter((n) => n.online && !n.disabled).length;
  const off = d.nodes.filter((n) => n.disabled).length;
  const body = h('div', { class: 'page-body' });
  const paint = () => {
    const d = state.hub;
    const live = new Map((state.traffic?.nodes ?? []).map((x) => [x.id, x]));
    const peak = Math.max(1, ...d.nodes.map((n) => inOf(live.get(n.id)) + outOf(live.get(n.id))));
    const keep = (n) => (machinesView.show === 'all' || (machinesView.show === 'tubs' ? deviceLabel(n) === 'Tub' : machinesView.show === 'online' ? n.online && !n.disabled : machinesView.show === 'offline' ? !n.online && !n.disabled : n.disabled))
      && (!machinesView.q || [n.name, n.address, n.hostname, n.network, n.tubInstance, n.localTub, osName(n.os)].some((x) => x?.toLowerCase().includes(machinesView.q)));
    const groups = [
      ...d.networks.map((net) => ({ key: net.name, icon: 'router', title: net.name, sub: net.subnet, members: d.nodes.filter((n) => n.kind === 'device' && n.network === net.name), go: { type: 'network', name: net.name } })),
      { key: 'assist', icon: 'help', title: 'Assist guests', sub: d.assistSubnet ?? '', members: d.nodes.filter((n) => n.kind === 'assist') },
    ].map((g) => ({ ...g, shown: g.members.filter(keep) })).filter((g) => g.shown.length);
    if (!d.nodes.length) return clear(body).append(emptyState('server', 'No machines yet', 'Make a join code and run the command it gives on the machine.', h('button', { class: 'btn primary', onclick: () => addMachineDialog() }, glyph('plus', 15), 'Add device')));
    if (!groups.length) return clear(body).append(emptyState('search', 'Nothing matches', 'Try another word, or show all machines.'));
    clear(body).append(h('div', { class: 'table-wrap' }, h('table', { class: 'machines' },
      h('thead', {}, h('tr', {}, ['Machine', 'Address', 'Status', 'Now', 'Transferred', 'Connects from'].map((c, i) => h('th', { class: i === 3 || i === 4 ? 'num' : undefined }, c)))),
      groups.map((g) => h('tbody', {},
        h('tr', { class: 'group-row' }, h('td', { colspan: 6 },
          vlanAccent(h(g.go ? 'button' : 'span', { class: 'group-title', type: g.go ? 'button' : undefined, onclick: g.go ? () => select(g.go) : undefined }, glyph(g.icon, 14), g.title), g.go?.name),
          h('span', { class: 'group-sub mono' }, g.sub),
          h('span', { class: 'group-sub' }, `${g.members.filter((m) => m.online && !m.disabled).length} of ${g.members.length} online`),
        )),
        g.shown.map((n) => {
          const now = live.get(n.id);
          const bps = inOf(now) + outOf(now);
          const st = nodeStatus(n);
          return h('tr', { class: ['clickable', state.selection?.type === 'node' && state.selection.name === n.name && 'selected'], tabindex: 0, dataset: { key: `node:${n.name}` }, onclick: () => select({ type: 'node', name: n.name }), onkeydown: pressKeys(() => select({ type: 'node', name: n.name })) },
            h('td', {}, h('span', { class: 'name-cell' }, statusDot(n), glyph(machineIcon(n), 15), h('span', {}, h('span', { class: 'cell-title' }, n.name), n.localTub && ownHead ? h('span', { class: 'cell-sub' }, 'This instance') : n.tubInstance ? h('span', { class: 'cell-sub' }, n.tubInstance) : n.hostname && n.hostname !== n.name ? h('span', { class: 'cell-sub' }, n.hostname) : null))),
            h('td', { class: 'mono' }, n.address),
            h('td', { class: ['status-cell', st.tone] }, n.disabled ? 'Switched off' : n.online ? `Online, ${ms(n.latencyMs)}` : n.lastHandshakeAt ? `Offline ${ago(n.lastHandshakeAt).replace(' ago', '')}` : 'Never connected'),
            h('td', { class: 'num' }, bps ? h('span', { class: 'rate-cell' }, rateBar(bps / peak), rate(bps)) : h('span', { class: 'muted' }, 'idle')),
            h('td', { class: 'num muted' }, `${bytes(n.rxBytes)} in, ${bytes(n.txBytes)} out`),
            h('td', { class: 'mono muted' }, n.endpoint ?? ''),
          );
        }),
      )),
    )));
  };
  page.append(
    pageHead('Machines', `${d.nodes.length} machine${d.nodes.length === 1 ? '' : 's'} on ${d.networks.length} network${d.networks.length === 1 ? '' : 's'}; ${online} online${off ? `, ${off} switched off` : ''}.`,
      h('button', { class: 'btn primary', onclick: () => addMachineDialog() }, glyph('plus', 15), 'Add device')),
    h('div', { class: 'filters' },
      segmented([['all', `All ${d.nodes.length}`], ['tubs', 'Tubs', 'tub'], ['online', `Online ${online}`], ['offline', `Offline ${d.nodes.length - online - off}`], ['off', `Switched off ${off}`]], machinesView.show, (v) => ((machinesView.show = v), paint()), 'Show'),
      searchBox('Find a machine', (q) => ((machinesView.q = q), paint())),
    ),
    body,
  );
  const box = page.querySelector('.search input');
  box.value = machinesView.q;
  paint();
  repaintBody = paint;
}

/** Rules gathered into links, one per pair of ends, the way the map draws them. */
function linksOfRules(rules) {
  const links = new Map();
  for (const r of rules) {
    const key = [r.from, r.to].sort().join('\u0000');
    const l = links.get(key) ?? { a: r.from, b: r.to, ab: [], ba: [] };
    (r.from === l.a ? l.ab : l.ba).push(r);
    links.set(key, l);
  }
  return [...links.values()];
}

const rulesView = { q: '' };

function pageRules(page) {
  const d = state.hub;
  const links = linksOfRules(d.rules);
  const body = h('div', { class: 'page-body' });
  const paint = () => {
    const d = state.hub;
    const links = linksOfRules(d.rules);
    // A link drawn one way only reads left to right, so its ends go in the order it points.
    for (const l of links) if (!l.ab.length) [l.a, l.b, l.ab, l.ba] = [l.b, l.a, l.ba, l.ab];
    const q = rulesView.q;
    const shown = links.filter((l) => !q || [l.a, l.b, ...[...l.ab, ...l.ba].flatMap((r) => [...r.ports, portsLabel(r.ports), r.description ?? ''])].some((x) => selectorLabel(x).toLowerCase().includes(q)));
    if (!links.length) return clear(body).append(emptyState('link', 'No rules yet', 'Each network is on its own. Allow traffic between networks or machines, or draw a link on the map.', h('button', { class: 'btn primary', onclick: () => ruleDialog({}) }, glyph('plus', 15), 'Allow traffic')));
    if (!shown.length) return clear(body).append(emptyState('search', 'Nothing matches', 'Try another name or port.'));
    const dirCell = (from, to, list, both) => (list.length
      ? h('div', { class: 'link-dir' }, both ? h('span', { class: 'link-dir-label' }, glyph('oneWay', 13), h('span', {}, vlanName(from), ' to ', vlanName(to))) : null, portChips([...new Set(list.flatMap((r) => r.ports))]), list.some((r) => r.description) ? h('span', { class: 'link-note' }, list.map((r) => r.description).filter(Boolean).join('; ')) : null)
      : null);
    clear(body).append(h('div', { class: 'link-list' }, shown.map((l) => {
      const both = l.ab.length && l.ba.length;
      const isSel = state.selection?.type === 'wire' && [l.a, l.b].includes(state.selection.from) && [l.a, l.b].includes(state.selection.to);
      return h('div', { class: ['link-row', isSel && 'selected'], tabindex: 0, role: 'button', dataset: { key: `link:${l.a}\u0000${l.b}` }, onclick: () => select({ type: 'wire', from: l.ab.length ? l.a : l.b, to: l.ab.length ? l.b : l.a }), onkeydown: pressKeys(() => select({ type: 'wire', from: l.ab.length ? l.a : l.b, to: l.ab.length ? l.b : l.a })) },
        h('div', { class: 'link-ends' }, endChip(l.a), h('span', { class: ['link-arrow', both && 'both'], title: both ? 'Both ways' : 'One way' }, glyph(both ? 'twoWay' : 'oneWay', 16)), endChip(l.b)),
        h('div', { class: 'link-dirs' }, dirCell(l.a, l.b, l.ab, both), dirCell(l.b, l.a, l.ba, both)),
        h('span', { class: 'list-chevron' }, glyph('chevron', 15)),
      );
    })));
  };
  // A link drawn one way only reads left to right, so its ends go in the order it points.
  for (const l of links) if (!l.ab.length) [l.a, l.b, l.ab, l.ba] = [l.b, l.a, l.ba, l.ab];
  page.append(
    pageHead('Rules', `${d.rules.length} rule${d.rules.length === 1 ? '' : 's'} on ${links.length} link${links.length === 1 ? '' : 's'}.`,
      h('button', { class: 'btn primary', onclick: () => ruleDialog({}) }, glyph('plus', 15), 'Allow traffic')),
    h('div', { class: 'filters' },
      searchBox('Find a rule by name, port or note', (q) => ((rulesView.q = q), paint())),
      h('p', { class: 'filters-note' }, glyph('info', 14), 'Machines on one network always reach each other. Between networks nothing passes unless a rule allows it, and replies always come back. An isolated network is cut off from the rest, whatever the rules say.'),
    ),
    body,
  );
  page.querySelector('.search input').value = rulesView.q;
  paint();
  repaintBody = paint;
}

const trafficView = { verdict: '', node: '', group: true };

/** One end of a connection: a machine's name to click, or an address outside the mesh. */
function endOfFlow(e) {
  return e.node && nodeByName(e.node)
    ? h('button', { class: 'cell-link', title: `Show ${e.node}`, onclick: () => select({ type: 'node', name: e.node }) }, e.node)
    : h('span', { class: 'cell-title mono' }, e.node ?? e.address);
}

function pageTraffic(page) {
  const node = h('select', { class: 'quiet-select', 'aria-label': 'Machine', onchange: (ev) => ((trafficView.node = ev.target.value), load()) }, h('option', { value: '' }, 'Every machine'), state.hub.nodes.map((n) => h('option', { value: n.name, selected: n.name === trafficView.node }, n.name)));
  const summary = h('p', { class: 'page-summary' }, 'Loading');
  const body = h('div', { class: 'page-body' });
  const load = async () => {
    const q = new URLSearchParams({ limit: '300' });
    if (trafficView.verdict) q.set('verdict', trafficView.verdict);
    if (trafficView.node) q.set('node', trafficView.node);
    try {
      const r = await api(`/v1/hub/flows?${q}`);
      const blocked = r.flows.filter((f) => f.verdict === 'denied').length;
      summary.textContent = r.flows.length ? `The last ${r.flows.length} connection${r.flows.length === 1 ? '' : 's'} through the hub${trafficView.node ? ` of ${trafficView.node}` : ''}: ${r.flows.length - blocked} allowed, ${blocked} blocked. Direct connections between machines aren't listed; what their own filters block is.` : 'No connections yet. Only connections through the hub are listed, and what machines block themselves.';
      if (!r.flows.length) {
        return clear(body).append(trafficView.verdict || trafficView.node
          ? emptyState('search', 'Nothing matches', 'No recent connection fits these filters. Try All, or every machine.')
          : emptyState('activity', 'Nothing here yet', 'Connections between machines show up as they open and close, and so does anything the hub blocks.'));
      }
      // The same attempt again and again is one line with a count.
      const rows = [];
      const byKey = new Map();
      for (const f of r.flows) {
        const key = trafficView.group ? [f.verdict, f.open, f.from.node ?? f.from.address, f.to.node ?? f.to.address, portOf(f)].join('|') : rows.length;
        const row = byKey.get(key);
        if (row) {
          row.count++;
          row.out += f.bytes.out;
          row.in += f.bytes.in;
          row.first = f.startedAt;
        } else {
          const n = { f, count: 1, out: f.bytes.out, in: f.bytes.in, last: f.startedAt, first: f.startedAt };
          byKey.set(key, n);
          rows.push(n);
        }
      }
      clear(body).append(h('div', { class: 'table-wrap' }, h('table', { class: 'flows' },
        h('thead', {}, h('tr', {}, ['', 'Between', 'Port', trafficView.group ? 'Times' : 'Lasted', 'Sent', 'Received', 'Last', ''].map((c, i) => h('th', { class: i >= 3 && i <= 5 ? 'num' : undefined }, c)))),
        h('tbody', {}, rows.map(({ f, count, out, in: got, last }) => {
          const v = verdictOf(f);
          const lasted = f.endedAt ? `${Math.max(0, Math.round((Date.parse(f.endedAt) - Date.parse(f.startedAt)) / 1000))} s` : f.open ? 'open' : '';
          return h('tr', { class: [v.tone] },
            h('td', {}, h('span', { class: ['verdict', v.tone] }, glyph(v.icon, 13), v.label)),
            h('td', {}, h('span', { class: 'between' }, endOfFlow(f.from), glyph('oneWay', 13), endOfFlow(f.to))),
            h('td', { class: 'mono' }, portOf(f)),
            h('td', { class: 'num' }, trafficView.group ? (count > 1 ? `${count}x` : '1') : lasted),
            h('td', { class: 'num muted' }, bytes(out)),
            h('td', { class: 'num muted' }, bytes(got)),
            h('td', { class: 'muted', title: new Date(last).toLocaleString() }, ago(last)),
            h('td', { class: 'num' }, f.verdict === 'denied' && f.from.node && f.to.node && nodeByName(f.from.node)?.kind === 'device' && nodeByName(f.to.node)?.kind === 'device'
              ? h('button', { class: 'btn small', title: `Make a rule that lets ${f.from.node} reach ${f.to.node} on ${portOf(f)}`, onclick: () => ruleDialog({ from: `node:${f.from.node}`, to: `node:${f.to.node}`, ports: [f.port ? `${f.port}/${f.proto}` : f.proto === 'icmp' ? 'icmp' : 'any'] }) }, glyph('plus', 13), 'Allow this')
              : null),
          );
        })),
      )));
    } catch (e) {
      failed(e);
    }
  };
  page.append(
    h('div', { class: 'page-head' }, h('div', { class: 'page-titles' }, h('h1', {}, 'Traffic'), summary),
      h('div', { class: 'page-actions' }, h('button', { class: 'btn icon-btn', title: 'Refresh', 'aria-label': 'Refresh', onclick: load }, glyph('refresh', 16)))),
    h('div', { class: 'filters' },
      segmented([['', 'All'], ['allowed', 'Allowed', 'check'], ['denied', 'Blocked', 'blocked']], trafficView.verdict, (v) => ((trafficView.verdict = v), load()), 'Which connections'),
      node,
      h('label', { class: 'switch compact' }, h('input', { type: 'checkbox', checked: trafficView.group, onchange: (ev) => ((trafficView.group = ev.target.checked), load()) }), h('span', {}, 'Group repeats')),
    ),
    body,
  );
  void load();
  const t = setInterval(() => (state.page === 'traffic' && !document.hidden ? load() : state.page !== 'traffic' && clearInterval(t)), 5000);
}

function pageAssist(page) {
  const body = h('div', { class: 'page-body' });
  const summary = h('p', { class: 'page-summary' }, 'Help someone on their own computer: they open a link and run one command, and you connect over SSH.');
  const headBtn = h('button', { class: 'btn primary', onclick: assistDialog, hidden: true }, glyph('help', 15), 'Help someone');
  const SESSION = { waiting: ['Waiting for them', 'warn'], joining: ['Joining', 'warn'], connected: ['Connected', 'ok'] };
  const load = async () => {
    try {
      const r = await api('/v1/hub/assist');
      const live = r.sessions.filter((x) => x.state !== 'ended');
      const ended = r.sessions.filter((x) => x.state === 'ended');
      headBtn.hidden = !r.sessions.length;
      if (!r.sessions.length) {
        return clear(body).append(h('div', { class: 'empty how' },
          h('span', { class: 'empty-icon' }, glyph('help', 22)),
          h('h2', {}, 'No one to help right now'),
          h('ol', { class: 'steps across' },
            h('li', {}, h('p', { class: 'step-title' }, 'Make a link'), h('p', { class: 'step-desc' }, 'Say who may connect and for how long.')),
            h('li', {}, h('p', { class: 'step-title' }, 'They run one command'), h('p', { class: 'step-desc' }, 'No install and no admin rights; it removes itself afterwards.')),
            h('li', {}, h('p', { class: 'step-title' }, 'You connect over SSH'), h('p', { class: 'step-desc' }, 'Their machine shows here with the command to reach it.')),
          ),
          h('button', { class: 'btn primary', onclick: assistDialog }, glyph('help', 15), 'Help someone'),
        ));
      }
      const card = (x) => h('div', { class: ['session', x.state] },
        h('div', { class: 'session-head' },
          h('span', { class: 'pane-icon small' }, glyph('user', 16)),
          h('div', { class: 'session-titles' }, h('p', { class: 'cell-title' }, x.label ?? 'Unnamed'), h('p', { class: 'cell-sub' }, x.guest ? `${x.guest.hostname ?? 'their machine'}, ${x.guest.address}` : 'Their machine hasn\'t joined yet')),
          x.state === 'ended' ? h('span', { class: 'pill off' }, `Ended, ${x.endedReason}`) : h('span', { class: ['pill', SESSION[x.state]?.[1] ?? 'warn'] }, SESSION[x.state]?.[0] ?? x.state),
        ),
        x.guest && x.state !== 'ended' ? copyable(x.guest.ssh) : null,
        h('div', { class: 'session-foot' },
          h('span', { class: 'muted with-icon' }, glyph('clock', 13), x.state === 'ended' ? `Ended ${ago(x.endedAt)}` : `Ends ${until(x.expiresAt)}`),
          x.state !== 'ended' ? h('button', { class: 'btn small danger', onclick: async () => { if (await confirmAction('End this session?', 'Their machine is cut off at once and the program removes itself.', 'End session')) { await api(`/v1/hub/assist/${x.id}`, 'DELETE').catch(failed); load(); } } }, glyph('power', 13), 'End now') : null,
        ),
      );
      clear(body).append(
        live.length ? section('Now', h('div', { class: 'sessions' }, live.map(card))) : null,
        ended.length ? section('Ended', h('div', { class: 'sessions' }, ended.slice(0, 12).map(card))) : null,
      );
    } catch (e) {
      failed(e);
    }
  };
  page.append(pageHead('Assist', summary, headBtn), body);
  void load();
  const t = setInterval(() => (state.page === 'assist' ? load() : clearInterval(t)), 4000);
}

function pageSettings(page) {
  const d = state.hub;
  const keys = h('textarea', { rows: 4, placeholder: 'ssh-ed25519 AAAA... you@laptop' }, d.sshKeys.join('\n'));
  const codes = h('div', {});
  const meshKeys = h('div', {});
  const loadKeys = async () => {
    const r = await api('/v1/hub/keys').catch((e) => (failed(e), { keys: [] }));
    clear(meshKeys).append(r.keys.length
      ? h('div', { class: 'list boxed' }, r.keys.map((k) => listRow({
          icon: 'key',
          title: k.name,
          sub: `Made ${ago(k.createdAt)}, ${k.lastUsedAt ? `last used ${ago(k.lastUsedAt)}` : 'never used'}`,
          trail: h('button', { class: 'btn ghost icon-btn small danger', title: `Revoke ${k.name}`, 'aria-label': `Revoke ${k.name}`, onclick: async () => { if (await confirmAction(`Revoke ${k.name}?`, 'Whatever holds it is refused from now on. Machines it added stay on the mesh.', 'Revoke')) { await api(`/v1/hub/keys/${encodeURIComponent(k.id)}`, 'DELETE').then(() => toast(`${k.name} revoked`)).catch(failed); loadKeys(); } } }, glyph('trash', 14)),
        })))
      : emptyLine('No mesh keys yet.'));
  };
  const loadCodes = async () => {
    const r = await api('/v1/hub/codes').catch(() => ({ codes: [] }));
    clear(codes).append(r.codes.length
      ? h('div', { class: 'list boxed' }, r.codes.map((c) => listRow({
          icon: 'ticket',
          title: [c.name ?? 'Any name', ' on ', vlanName(c.network)],
          sub: `${c.usesLeft} use${c.usesLeft === 1 ? '' : 's'} left, expires ${until(c.expiresAt)}`,
          trail: h('button', { class: 'btn ghost icon-btn small danger', title: 'Delete this code', 'aria-label': 'Delete this code', onclick: async () => { await api(`/v1/hub/codes/${c.id}`, 'DELETE').catch(failed); loadCodes(); } }, glyph('trash', 14)),
        })))
      : emptyLine('No join codes waiting. Adding a machine makes one.'));
  };
  const group = (title, desc, ...content) => h('section', { class: 'settings-group' }, h('div', { class: 'settings-intro' }, h('h2', {}, title), h('p', {}, desc)), h('div', { class: 'settings-content' }, content));
  page.append(
    pageHead('Settings', 'Your part of the mesh, and how helpers and agents get in.'),
    h('div', { class: 'settings' },
      group('Your addresses', 'The block your networks take their subnets from, and the hub every machine connects to.', facts([
        ['Address block', h('span', { class: 'mono' }, d.block ?? 'Given with your first network or machine')],
        ['Hub', h('span', { class: 'mono' }, d.endpoint)],
        ['Assist guests', h('span', { class: 'mono' }, d.assistSubnet ?? '')],
        ['Machines', d.limits.machines ?? 'No account limit'],
        ['Assist sessions', d.limits.assistSessions ?? 'No account limit'],
        ['Direct connections', 'Uncapped'],
        ['Relay speed', d.limits.rateKbps ? `${d.limits.rateKbps / 1000} Mbps shared across all devices and both directions` : 'Uncapped'],

      ])),
      group('SSH keys', 'Helpers connect to the people they help with these, unless a session names its own. One public key per line.',
        keys,
        h('div', { class: 'settings-actions' }, h('button', { class: 'btn primary', onclick: async () => { try { await api('/v1/hub/ssh-keys', 'PUT', { keys: keys.value.split('\n').map((x) => x.trim()).filter(Boolean) }); toast('SSH keys saved'); await refresh(); } catch (e) { failed(e); } } }, 'Save keys')),
      ),
      group('Join codes', 'Codes made for new machines that haven\'t all been used. Delete one to stop it working.', codes),
      group('Keys for agents', 'A mesh key lets an agent do everything on these pages through the /v1/hub API, with no sign-in, and nothing outside the mesh. Give each agent its own, so you can revoke one without the others.',
        meshKeys,
        h('div', { class: 'settings-actions' }, h('button', { class: 'btn primary', onclick: () => newKeyDialog(loadKeys) }, glyph('key', 15), 'Make a key')),
        h('p', { class: 'setting-desc' }, 'For an agent that also uses other shebang services, a ', h('a', { href: 'https://auth.shebang.pro/account#keys', target: '_blank', rel: 'noopener' }, 'shebang master key'), ' works here too.'),
      ),
    ),
  );
  void loadCodes();
  void loadKeys();
}

function newKeyDialog(done) {
  const name = h('input', { required: true, maxlength: 60, placeholder: 'deploy agent on braven-agents' });
  dialog('Make a mesh key', () => [
    field('Name', name, 'Which agent holds it, so you know what to revoke later.'),
  ], [
    { label: 'Cancel' },
    {
      label: 'Make the key',
      kind: 'primary',
      submit: true,
      run: async () => {
        const r = await api('/v1/hub/keys', 'POST', { name: name.value.trim() });
        dialog('Copy the key now', () => [
          h('p', {}, `This is the only time it is shown. ${r.name} reaches this mesh and nothing else.`),
          copyable(r.key, { wrap: true }),
          h('p', {}, 'For example, a join code for five machines on default:'),
          copyable(`curl -H "Authorization: Bearer $SHEBANG_MESH_KEY" -d '{"network":"default","uses":5}' ${location.origin}/v1/hub/codes`, { wrap: true }),
        ], [{ label: 'Done', kind: 'primary', run: () => done() }]);
      },
    },
  ]);
}

// Reuse the connection editor in a tub's settings without mounting the map.
async function tubConnection(params, owner) {
  state.tubEditor = owner;
  document.documentElement.classList.add('tub-connection');
  try {
    state.hub = await api('/v1/hub');
    const node = state.hub.nodes.find(n => n.kind === 'device' && n.id === params.get('connection'));
    if (!node) throw new Error('This tub has left the mesh.');
    const from = 'node:' + node.name;
    const peer = params.get('peer');
    clear(app);
    if (peer) {
      app.append(h('section', { id: 'panel', tabindex: -1 }));
      select({ type: 'wire', from, to: peer });
    } else {
      state.tubSource = from;
      const form = ruleDialog({ from });
      form.el.addEventListener('close', () => owner.close());
      form.el.querySelector('.endpoint-trigger:not(:disabled)')?.focus();
    }
  } catch (e) {
    clear(app).append(h('p', {}, e.message), h('button', { class: 'btn', onclick: () => owner.close() }, 'Close'));
  }
}

const params = new URLSearchParams(location.search);
const project = ownHead && params.get('project');
const projectMachines = new Set();
function inProject(node) {
  return node.project ? node.project.name === project : projectMachines.has(node.name);
}
const editorOwner = ownHead && params.has('connection') && window.frameElement?.closest('dialog');
if (editorOwner) void tubConnection(params, editorOwner);
// Overview owns polling and supplies only the topology it may see.
else if (ownHead && window !== window.parent && location.search === '?overview') {
  clear(app);
  app.classList.add('map-preview');
  app.inert = true;
  const preview = createMap(app, {
    preview: true, readOnly: true, data: () => state.hub,
    selection: () => null, showTraffic: () => false,
  });
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== location.origin || event.data?.type !== 'mesh-preview') return;
    state.hub = event.data.topology;
    preview.render();
  });
} else void start();
