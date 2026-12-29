// Small helpers the mesh UI's pages share: building DOM without innerHTML (every
// name and address on the page came from someone's machine), the API, dialogs,
// toasts and number formatting.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  append(el, children);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  setAttrs(el, attrs);
  append(el, children);
  return el;
}

// Icons: 24px line drawings in the same hand as tubs' dashboard. A path string, or
// ['c', cx, cy, r] for a circle, or ['r', x, y, w, h, rx] for a rectangle.
export const ICONS = {
  plus: ['M12 5v14', 'M5 12h14'],
  close: ['M18 6 6 18', 'M6 6l12 12'],
  copy: [['r', 8, 8, 13, 13, 2], 'M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3'],
  check: ['M20 6 9 17l-5-5'],
  refresh: ['M21 12a9 9 0 0 1-15.5 6.2L3 16', 'M3 21v-5h5', 'M3 12a9 9 0 0 1 15.5-6.2L21 8', 'M21 3v5h-5'],
  search: [['c', 11, 11, 7.5], 'M21 21l-4.6-4.6'],
  chevron: ['M9 6l6 6-6 6'],
  arrowDown: ['M12 4v15', 'M6 13l6 6 6-6'],
  arrowUp: ['M12 20V5', 'M6 11l6-6 6 6'],
  info: [['c', 12, 12, 10], 'M12 16v-4', 'M12 8h.01'],
  power: ['M12 2v10', 'M18.4 6.6a9 9 0 1 1-12.8 0'],
  key: [['c', 7.5, 15.5, 5.5], 'M11.4 11.6 21 2', 'M16 7l3 3', 'M19 4l2 2'],
  terminal: ['M4 17l6-6-6-6', 'M12 19h8'],
  clock: [['c', 12, 12, 10], 'M12 6v6l4 2'],
  ticket: ['M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z', 'M13 5v2', 'M13 17v2', 'M13 11v2'],
  shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
  network: ['M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8z', 'M2 12.5l9.2 4.2a2 2 0 0 0 1.6 0L22 12.5', 'M2 17.5l9.2 4.2a2 2 0 0 0 1.6 0L22 17.5'],
  link: [['c', 6, 19, 3], 'M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15', ['c', 18, 5, 3]],
  help: [['c', 12, 12, 10], ['c', 12, 12, 4], 'M4.9 4.9l4.3 4.3', 'M14.8 14.8l4.3 4.3', 'M14.8 9.2l4.3-4.3', 'M4.9 19.1l4.3-4.3'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  zoomIn: [['c', 11, 11, 7.5], 'M21 21l-4.6-4.6', 'M11 8v6', 'M8 11h6'],
  zoomOut: [['c', 11, 11, 7.5], 'M21 21l-4.6-4.6', 'M8 11h6'],
  fit: ['M3 8V5a2 2 0 0 1 2-2h3', 'M16 3h3a2 2 0 0 1 2 2v3', 'M21 16v3a2 2 0 0 1-2 2h-3', 'M8 21H5a2 2 0 0 1-2-2v-3'],
  arrange: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M19 17l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z'],
  tub: ['M12 2 22 7.5v9L12 22 2 16.5v-9L12 2Z', 'm2 7.5 10 5.4 10-5.4M12 13v9M7 5l10 5.4'],
  router: [['r', 2, 9, 20, 10, 2], 'M6 14h.01M10 14h.01M14 14h4M5 9V3M19 9V3'],
  server: [['r', 3, 3, 18, 7.5, 2], ['r', 3, 13.5, 18, 7.5, 2], 'M7 6.75h.01', 'M7 17.25h.01'],
  laptop: ['M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9', 'M2.5 19.5 4 16h16l1.5 3.5a.6.6 0 0 1-.6.8H3.1a.6.6 0 0 1-.6-.8z'],
  monitor: [['r', 2, 3, 20, 14, 2], 'M8 21h8', 'M12 17v4'],
  chip: [['r', 4, 4, 16, 16, 2], ['r', 9, 9, 6, 6, 1], 'M9 2v2', 'M15 2v2', 'M9 20v2', 'M15 20v2', 'M2 9h2', 'M2 15h2', 'M20 9h2', 'M20 15h2'],
  user: [['c', 12, 8, 4], 'M4 21a8 8 0 0 1 16 0'],
  lock: [['r', 4, 11, 16, 10, 2], 'M8 11V7a4 4 0 0 1 8 0v4'],
  globe: [['c', 12, 12, 10], 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'],
  direct: [['c', 4.5, 12, 2.5], ['c', 19.5, 12, 2.5], 'M7 12h10'],
  hub: [['c', 12, 12, 3.2], ['c', 4.5, 5, 2], ['c', 19.5, 5, 2], ['c', 12, 20.5, 2], 'M9.6 10.1 6 6.4', 'M14.4 10.1 18 6.4', 'M12 15.2v3.3'],
  blocked: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M9.5 9.5l5 5', 'M14.5 9.5l-5 5'],
  oneWay: ['M4 12h15', 'M13 6l6 6-6 6'],
  twoWay: ['M3 12h18', 'M8 7l-5 5 5 5', 'M16 7l5 5-5 5'],
  out: ['M7 17 17 7', 'M8 7h9v9'],
  in: ['M17 7 7 17', 'M16 17H7V8'],
  pencil: ['M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5z', 'M15 5l4 4'],
  trash: ['M3 6h18', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'],
};

function iconParts(name) {
  return (ICONS[name] ?? []).map((part) => {
    if (typeof part === 'string') return s('path', { d: part });
    if (part[0] === 'c') return s('circle', { cx: part[1], cy: part[2], r: part[3] });
    return s('rect', { x: part[1], y: part[2], width: part[3], height: part[4], rx: part[5] });
  });
}

/** An icon for the page: an inline SVG that takes the text colour. */
export function glyph(name, size = 16) {
  if (typeof name === 'object') {
    const { icon, iconUrl, color } = name;
    const mark = iconUrl
      ? h('img', { src: iconUrl, alt: '', onerror: () => mark.replaceWith(glyph('tub', size)) })
      : h('i', { 'aria-hidden': 'true' });
    mark.className = 'icon tub-mark';
    mark.style.width = mark.style.height = size + 'px';
    if (!iconUrl) {
      mark.style.maskImage = `url("/v1/icons/${icon}.svg")`;
      mark.style.color = color || 'var(--ink)';
    }
    return mark;
  }
  return s('svg', { class: ['icon', `icon-${name}`], viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, iconParts(name));
}

/** An icon inside an SVG drawing, `size` across with its top left at x, y. */
export function mapGlyph(name, x, y, size, cls) {
  if (typeof name === 'object') {
    return s('foreignObject', { class: cls, x, y, width: size, height: size, 'pointer-events': 'none' }, glyph(name, size));
  }
  return s('g', { class: ['glyph', cls], transform: `translate(${x} ${y}) scale(${size / 24})`, 'aria-hidden': 'true' }, iconParts(name));
}

function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.setAttribute('class', Array.isArray(v) ? v.flat(Infinity).filter(Boolean).join(' ') : v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value' && 'value' in el) el.value = v;
    else if (k === 'checked' && 'checked' in el) el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

// --- the API --------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || body?.error || `the server answered ${status}`);
    this.status = status;
    this.body = body;
  }
}

let onSignedOut = () => {};
export const whenSignedOut = (f) => (onSignedOut = f);

// The same editor on an instance's own head uses the dashboard session
// and its permission-checked actions. No hub or account key goes to the UI.
export const ownHead = globalThis.document?.documentElement.hasAttribute('data-tubd');

// Pin requests to the head that opened this editor, including after a settings change.
export const hosted = ownHead && new URLSearchParams(location.search).has('hosted');

export async function api(path, method = 'GET', body) {
  if (ownHead) {
    const base = hosted ? '/v1/mesh/hosted/' : '/v1/mesh/head/';
    path = path === '/v1/hub' ? base + 'hub' : path.replace('/v1/hub/', base);
    if (method === 'PATCH') method = 'PUT';
  }
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { [ownHead ? 'x-tubd-csrf' : 'x-shebang-ui']: '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text.slice(0, 200) };
  }
  if (r.status === 401) onSignedOut();
  if (!r.ok) throw new ApiError(r.status, json);
  return json;
}

// --- formatting -----------------------------------------------------------------------

export function bytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log10(n) / 3));
  const v = n / 1000 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

export const rate = (bps) => `${bytes(bps)}/s`;

export function ago(iso) {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function until(iso) {
  const s = Math.round((Date.parse(iso) - Date.now()) / 1000);
  if (s <= 0) return 'now';
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / 86400)} d`;
}

/** Fleet's page scrolls around this frame: bring all of it into view for what just opened in it. */
export const showFrame = () => window.frameElement?.scrollIntoView({ block: 'nearest' });

export const ms = (v) => (v === undefined || v === null ? '' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);

/** How a rule's selector reads: a network, one machine, or every machine. */
export function selectorLabel(sel) {
  if (sel === '*') return 'Every machine';
  if (sel.startsWith('node:')) return sel.slice(5);
  return sel;
}

export function portsLabel(ports) {
  if (!ports?.length || ports.includes('any')) return 'Everything';
  return ports.map((p) => (p === 'icmp' ? 'ping' : p)).join(', ');
}

// --- toasts and dialogs ------------------------------------------------------------------

export function toast(message, kind = 'ok') {
  const host = document.getElementById('toasts');
  const el = h('div', { class: ['toast', kind], role: kind === 'error' ? 'alert' : 'status' }, message);
  host.append(el);
  setTimeout(() => el.classList.add('leaving'), kind === 'error' ? 6000 : 3200);
  setTimeout(() => el.remove(), kind === 'error' ? 6400 : 3600);
}

/** Shows an error from an API call where the person acted. */
export function failed(e) {
  toast(e instanceof ApiError ? e.message : `Something went wrong: ${e.message}`, 'error');
}

/**
 * A popup's title, as in the dashboard: words, or [what happens, what it
 * happens to]. The second is on a line of its own, large, with the first dim.
 */
function headline(title) {
  if (!Array.isArray(title)) return h('h2', {}, title);
  const name = title[1];
  const key = h('strong', { class: 'ask-key' }, typeof name === 'string' ? name.split(/(?<=[/.@_])/).flatMap((part, i) => (i ? [h('wbr'), part] : [part])) : name);
  if (key.textContent.length > 24 || key.textContent.split(/\s/).some((w) => w.length > 16)) key.classList.add('long');
  return h('h2', { class: 'ask' }, h('span', { class: 'ask-act' }, title[0]), ' ', key);
}

/** The words to notice in a popup's explanation. */
export const notable = (text) => h('b', { class: 'ask-word' }, text);

/**
 * A popup, as in the dashboard: a title, what it asks and what to press, on
 * the darkened page. `build(close)` returns the body; `actions` are buttons
 * [{label, kind, run}] where run returning false keeps it open. Escape or a
 * press outside closes it, so it draws no Cancel. The close button is for
 * keyboards and screen readers. A popup that only says Done shows something
 * once, so only Done closes it.
 */
export function dialog(title, build, actions = []) {
  const d = h('dialog', { class: 'dialog' });
  const close = () => {
    d.close();
    d.remove();
  };
  // What went wrong shows in the dialog, next to what to fix, not in a toast behind it.
  const error = h('p', { class: 'dialog-error', role: 'alert', hidden: true });
  let working = false;
  const busy = (on) => {
    working = on;
    d.querySelectorAll('.dialog-actions button').forEach((b) => (b.disabled = on));
  };
  const buttons = actions.map((a) =>
    h('button', {
      type: a.submit ? 'submit' : 'button',
      class: ['btn', a.kind],
      onclick: async (ev) => {
        ev.preventDefault();
        if (!a.run) return close();
        busy(true);
        error.hidden = true;
        try {
          const keep = await a.run(close);
          if (keep !== false) close();
        } catch (e) {
          error.textContent = e.message.charAt(0).toUpperCase() + e.message.slice(1);
          error.hidden = false;
        } finally {
          busy(false);
        }
      },
    }, a.label),
  );
  const form = h('form', { method: 'dialog', class: 'dialog-form', oninput: () => (error.hidden = true), onchange: () => (error.hidden = true) }, headline(title), h('div', { class: 'dialog-body' }, build(close)), error, buttons.length ? h('div', { class: 'dialog-actions' }, buttons) : null);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    buttons.find((b) => b.type === 'submit')?.click();
  });
  const note = h('p', { class: 'dialog-note', role: 'status' });
  d.append(h('button', { type: 'button', class: 'btn icon-btn dialog-close', 'aria-label': 'Close', onclick: close }, glyph('x', 16)), form, note);
  const once = actions.length === 1 && actions[0].label === 'Done';
  let outside = false, typed = false, warned = false;
  d.addEventListener('input', (ev) => {
    typed ||= ev.target.type !== 'search';
    warned = false;
    note.textContent = '';
  });
  d.addEventListener('pointerdown', (ev) => {
    const box = d.getBoundingClientRect();
    const onBar = ev.clientX > box.left + d.clientWidth && ev.clientX < box.right;
    outside = ev.target === d && !onBar;
  });
  d.addEventListener('mousedown', (ev) => { if (outside) ev.preventDefault(); }); // the field being typed in keeps the cursor
  d.addEventListener('click', (ev) => {
    if (!outside || ev.target !== d || working) return;
    if (once) return void (note.textContent = 'It won’t be shown again. Press Done to close.');
    if (typed && !warned) {
      warned = true;
      note.textContent = 'Press again to discard';
      return;
    }
    close();
  });
  const link = d.querySelector('.link-break');
  if (link) {
    const description = d.querySelector('.dialog-body p');
    description.id = 'unplug-effect';
    d.setAttribute('aria-describedby', description.id);
  }
  d.setAttribute('aria-label', d.querySelector('h2').textContent + (link ? ' ' + link.getAttribute('aria-label') : ''));
  d.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    close();
  });
  document.body.append(d);
  d.showModal();
  showFrame();
  d.querySelector('input, select, textarea')?.focus();
  return { close, el: d };
}

export function confirmAction(title, text, label, kind = 'danger', preview = null) {
  return new Promise((resolve) => {
    const { el } = dialog(title, () => [preview, h('p', {}, text)], [
      { label, kind, submit: true, run: () => resolve(true) },
    ]);
    el.addEventListener('close', () => resolve(false), { once: true });
  });
}

/** A field: label, control, and an optional hint under it. */
export function field(label, control, hint) {
  const id = control.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  control.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint ? h('p', { class: 'hint' }, hint) : null);
}

/** Text to copy, with a button that copies it. */
export function copyable(text, opts = {}) {
  const btn = h('button', {
    type: 'button',
    class: 'btn small',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied';
        setTimeout(() => (btn.textContent = 'Copy'), 1600);
      } catch {
        toast('Copying was blocked by the browser; select the text instead.', 'error');
      }
    },
  }, 'Copy');
  return h('div', { class: ['copyable', opts.wrap && 'wrap', opts.big && 'big'] }, h('code', {}, text), btn);
}

const OS_ICON = { linux: 'server', darwin: 'laptop', windows: 'monitor' };
/** The icon for a machine: its system, or a person for an assist guest. */
export const deviceLabel = (m) => m.kind === 'assist' ? 'Guest' : m.deviceType === 'external' ? 'External' : m.deviceType === 'tub' || m.project ? 'Tub' : 'Machine';
export function machineIcon(m) {
  if (m?.kind === 'assist') return 'user';
  if (!m || deviceLabel(m) !== 'Tub') return OS_ICON[(m?.os ?? '').toLowerCase()] ?? 'chip';
  return ownHead && (m.look?.icon || m.look?.iconUrl) ? m.look : 'tub';
}

export function statusDot(n) {
  const state = n.disabled ? 'off' : n.online ? 'on' : 'down';
  const label = n.disabled ? 'Switched off' : n.online ? 'Online' : 'Offline';
  return h('span', { class: ['dot', state], title: label, 'aria-label': label });
}

export function osName(os) {
  if (!os) return 'Machine';
  return { linux: 'Linux', darwin: 'macOS', windows: 'Windows' }[os.toLowerCase()] ?? os;
}

/** The machines a selector stands for: a network's, one machine, or every machine for "*". */
export function machinesOf(d, sel) {
  const devices = d.nodes.filter((n) => n.kind === 'device');
  if (sel === '*') return devices;
  if (sel.startsWith('node:')) return d.nodes.filter((n) => n.name === sel.slice(5));
  return devices.filter((n) => n.network === sel);
}

/** Why traffic goes through the hub rather than straight between two machines. */
export const RELAY_WHY = {
  routed: 'a connection is set to use the hub',
  enforced: 'its network enforces rules at the hub',
  client: 'its shebang-mesh can\'t go direct (an older version, or not Linux yet)',
  guest: 'assist guests always go through the hub',
  off: 'it is switched off',
  trying: 'they are still finding a direct way',
  nat: 'their routers won\'t let them through to each other',
};

/**
 * How traffic between two ends travels now, from what each machine reports:
 * "direct" when every pair of machines talks straight, "hub" when the hub carries
 * it all, "partly" for a mix, "cut" when an isolated network keeps them apart,
 * and "idle" when no pair is online to say. `why` holds the reasons for the hub.
 */
export function pathOf(d, a, b) {
  const nets = new Map(d.networks.map((n) => [n.name, n]));
  const out = { kind: 'idle', direct: 0, hub: 0, cut: 0, why: new Set() };
  // Even an empty VLAN has a policy. A link to it can already be paused.
  const network = sel => sel.startsWith('node:') ? d.nodes.find(n => n.name === sel.slice(5))?.network : sel;
  const left = network(a), right = network(b);
  if (a !== '*' && b !== '*' && left !== right && (nets.get(left)?.isolated || nets.get(right)?.isolated)) out.kind = 'cut';
  const routed = d.rules.filter(r => r.viaHub);
  const matches = (sel, n) => sel === '*' || sel === n.network || sel === 'node:' + n.name;
  for (const x of machinesOf(d, a)) {
    for (const y of machinesOf(d, b)) {
      if (x.id === y.id) continue;
      const apart = x.network !== y.network || x.kind !== 'device' || y.kind !== 'device';
      if (apart && (nets.get(x.network)?.isolated || nets.get(y.network)?.isolated)) {
        out.cut++;
        continue;
      }
      if (nets.get(x.network)?.enforce || nets.get(y.network)?.enforce) {
        out.hub++;
        out.why.add('enforced');
        continue;
      }
      if (routed.some(r => (matches(r.from, x) && matches(r.to, y)) || (matches(r.from, y) && matches(r.to, x)))) {
        out.hub++;
        out.why.add('routed');
        continue;
      }
      const relay = x.direct?.relay ?? y.direct?.relay;
      if (relay && relay !== 'off') {
        out.hub++;
        out.why.add(relay);
        continue;
      }
      if (relay === 'off' || !x.online || !y.online) continue;
      const peer = x.direct?.peers?.find((p) => p.id === y.id) ?? y.direct?.peers?.find((p) => p.id === x.id);
      const state = peer?.state;
      if (state === 'direct' && peer.via) (out.relays ??= new Set()).add(peer.via);
      if (state === 'direct') out.direct++;
      else {
        out.hub++;
        out.why.add(state === 'trying' ? 'trying' : 'nat');
      }
    }
  }
  out.kind = out.direct && out.hub ? 'partly' : out.direct ? 'direct' : out.hub ? 'hub' : out.cut ? 'cut' : out.kind;
  return out;
}

/** A sentence on how a path travels, for a tooltip or a panel. */
export function pathSentence(p) {
  if (p.relays?.size) return `Encrypted through ${[...p.relays].join(', ')}.${p.hub ? ' Some connections use the head.' : ''}`;
  const why = [...p.why].map((w) => RELAY_WHY[w]).filter(Boolean);
  switch (p.kind) {
    case 'direct':
      return 'Direct: the machines talk straight to each other, and each checks what comes in against these rules.';
    case 'hub':
      return `Proxied over the hub, which checks every packet: ${why.join('; ') || 'no direct way yet'}.`;
    case 'partly':
      return `Partly direct: ${p.direct} pair${p.direct === 1 ? '' : 's'} of machines talk straight, ${p.hub} through the hub (${why.join('; ')}).`;
    case 'cut':
      return 'Paused: an isolated network is cut off from the others, so these rules wait until it isn\'t.';
    default:
      return 'Direct where it can be once the machines are online; otherwise through the hub.';
  }
}
