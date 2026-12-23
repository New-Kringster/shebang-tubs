// The wording editor: a panel over the dashboard for changing its words by
// hand. Pick a screen (every one in screens.ts, in the state it shows there),
// switch on Edit text, and click any words, button or field: a small editor
// opens on them. Option-click (Alt-click) uses the page as usual meanwhile.
//
// A change is a pair, the words as the dashboard has them and the words they
// should be, so it shows everywhere those words appear, on every screen, the
// way changing the string in app.js would. The list is saved to the tub
// (/wording/edits) and kept in this browser too.
import { SCREENS } from './screens.js';

const ATTRS = { tip: 'data-tip', label: 'aria-label', placeholder: 'placeholder', title: 'title' };
const KIND_WORDS = { text: 'Words', tip: 'Button name', label: 'Name for screen readers', placeholder: 'Placeholder', title: 'Tooltip' };
const LOCAL = 'wording-edits';
const PENDING = 'wording-pending';
const SCREEN = 'wording-screen';
const PREFS = 'wording-prefs';

/**
 * @typedef {'text' | 'tip' | 'label' | 'placeholder' | 'title'} Kind
 * @typedef {{ kind: Kind, from: string, to: string, note?: string, screens: string[], near?: string, where?: string, at: string }} Edit
 * @typedef {{ kind: Kind, from: string, label: string, node?: Text, el?: Element, where?: string }} Field
 */

// ---- Small helpers --------------------------------------------------------------

/** @param {string} tag @param {Record<string, any>} [props] @param {...any} kids */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...kids.flat().filter((c) => c != null && c !== false));
  return el;
}
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const squash = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();
const keyOf = (/** @type {string} */ kind, /** @type {string} */ from) => `${kind}\u0000${from}`;
/** @param {Node | null} n */
const inHost = (n) => !!(n && (n.nodeType === 1 ? /** @type {Element} */ (n) : n.parentElement)?.closest('#wd-host'));
const prefs = (() => {
  try {
    return JSON.parse(localStorage.getItem(PREFS) ?? '{}');
  } catch {
    return {};
  }
})();
const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify(prefs));

// ---- The changes, and showing them on the page -----------------------------------

/** @type {Edit[]} */
let edits = [];
/** @type {Map<string, Edit>} */
let byKey = new Map();
const reindex = () => (byKey = new Map(edits.map((e) => [keyOf(e.kind, e.from), e])));
let current = sessionStorage.getItem(SCREEN) ?? '';
let editing = prefs.editing ?? true;
let running = false;

/** Text nodes and elements showing a change, with what they said before, so a change can be taken back. */
const shown = new Set();
/** @type {WeakMap<Text, string>} */
const textWas = new WeakMap();
/** @type {WeakMap<Element, Record<string, string>>} */
const attrWas = new WeakMap();

/** @param {Text} node */
function showText(node) {
  if (inHost(node)) return;
  const raw = node.data;
  const t = raw.trim();
  if (!t) return;
  const e = byKey.get(keyOf('text', t));
  if (!e || e.to === e.from) return;
  textWas.set(node, t);
  shown.add(new WeakRef(node));
  node.data = raw.replace(t, e.to);
}
/** @param {Element} el */
function showAttrs(el) {
  if (inHost(el)) return;
  for (const [kind, attr] of Object.entries(ATTRS)) {
    const v = el.getAttribute(attr)?.trim();
    if (!v) continue;
    const e = byKey.get(keyOf(kind, v));
    if (!e || e.to === e.from) continue;
    const was = attrWas.get(el) ?? {};
    was[attr] = v;
    attrWas.set(el, was);
    shown.add(new WeakRef(el));
    el.setAttribute(attr, e.to);
  }
}
/** @param {Node} root */
function sweep(root) {
  if (root.nodeType === Node.TEXT_NODE) return showText(/** @type {Text} */ (root));
  if (root.nodeType === Node.ELEMENT_NODE) {
    if (inHost(root)) return;
    showAttrs(/** @type {Element} */ (root));
  } else if (root.nodeType !== Node.DOCUMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 && /** @type {Element} */ (n).id === 'wd-host' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walk.nextNode(); n; n = walk.nextNode()) n.nodeType === 3 ? showText(/** @type {Text} */ (n)) : showAttrs(/** @type {Element} */ (n));
}
/** Puts the dashboard's own words back where a change showed. @param {Edit} e */
function unshow(e) {
  for (const ref of shown) {
    const n = ref.deref();
    if (!n || !n.isConnected) {
      shown.delete(ref);
      continue;
    }
    if (e.kind === 'text' && n.nodeType === 3) {
      if (textWas.get(n) === e.from && n.data.trim() === e.to) (n.data = n.data.replace(e.to, e.from), textWas.delete(n));
    } else if (e.kind !== 'text' && n.nodeType === 1) {
      const attr = ATTRS[e.kind];
      const was = attrWas.get(n);
      if (was?.[attr] === e.from && n.getAttribute(attr) === e.to) (n.setAttribute(attr, e.from), delete was[attr]);
    }
  }
}

new MutationObserver((list) => {
  let moved = false;
  for (const m of list) {
    if (inHost(m.target)) continue;
    if (m.type === 'characterData') showText(/** @type {Text} */ (m.target));
    else if (m.type === 'attributes') {
      if (m.attributeName === 'open') moved = true;
      else showAttrs(/** @type {Element} */ (m.target));
    } else {
      for (const n of m.addedNodes) sweep(n);
      if (m.removedNodes.length) moved = true;
    }
  }
  if (moved) rehome();
}).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...Object.values(ATTRS), 'open'] });

// ---- Saving ------------------------------------------------------------------------

let saveTimer = 0;
let saveState = '';
function save() {
  localStorage.setItem(LOCAL, JSON.stringify(edits));
  clearTimeout(saveTimer);
  setStatus('Saving…');
  saveTimer = window.setTimeout(async () => {
    try {
      const res = await realFetch('/wording/edits', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(edits) });
      if (!res.ok) throw new Error(`the tub answered ${res.status}`);
      saveState = 'Saved to the tub';
    } catch (err) {
      saveState = `Kept in this browser only: ${/** @type {Error} */ (err).message}`;
    }
    setStatus(saveState);
  }, 300);
}
async function load() {
  try {
    const res = await realFetch('/wording/edits', { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    edits = await res.json();
    saveState = edits.length ? 'Saved to the tub' : '';
  } catch {
    try {
      edits = JSON.parse(localStorage.getItem(LOCAL) ?? '[]');
    } catch {
      edits = [];
    }
    saveState = 'The tub did not answer: changes stay in this browser';
  }
  reindex();
}

// ---- A stand-in for Playwright's Page, to set each screen's state up --------------
// Enough of it for screens.ts: finding elements, clicking, typing, hovering,
// waiting, and holding a request so a "working on it" state stays.

const realFetch = window.fetch.bind(window);
/** @type {{ re: RegExp, handler: (route: any) => Promise<void> }[]} */
const routes = [];
window.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href).href;
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  for (const r of routes) {
    if (!r.re.test(url)) continue;
    /** @type {Promise<Response> | undefined} */
    let out;
    const began = Date.now();
    const route = {
      request: () => ({ method: () => method, url: () => url }),
      // A screen that holds a request does so to show its waiting state: keep it waiting while words are edited.
      continue: async () => void (out = Date.now() - began > 4000 ? new Promise(() => {}) : realFetch(input, init)),
      fulfill: async (/** @type {any} */ o = {}) => void (out = Promise.resolve(new Response(o.json !== undefined ? JSON.stringify(o.json) : (o.body ?? ''), { status: o.status ?? 200, headers: { 'content-type': o.contentType ?? (o.json !== undefined ? 'application/json' : 'text/plain') } }))),
      fallback: async () => {},
      abort: async () => void (out = Promise.reject(new TypeError('aborted'))),
    };
    await r.handler(route);
    if (out) return out;
  }
  return realFetch(input, init);
};
/** @param {string} glob */
const globRe = (glob) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`);

/** @param {Element} el */
function visible(el) {
  if (inHost(el)) return false;
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return false;
  return el.checkVisibility({ visibilityProperty: true });
}
/** @param {Element} el */
const nameOf = (el) => squash(el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('title') ?? '');
/** @param {Element[]} els @param {{ hasText?: string }} [o] */
const withText = (els, o) => (o?.hasText ? els.filter((el) => squash(el.textContent ?? '').toLowerCase().includes(o.hasText.toLowerCase())) : els);
/** @param {ParentNode} root @param {string} sel @param {{ hasText?: string }} [o] */
const css = (root, sel, o) => withText([...root.querySelectorAll(sel)].filter((el) => !inHost(el)), o);
const ROLES = { button: 'button, [role="button"], input[type="button"], input[type="submit"]', link: 'a[href], [role="link"]', checkbox: 'input[type="checkbox"], [role="checkbox"]', tab: '[role="tab"]', option: '[role="option"]', dialog: 'dialog, [role="dialog"]' };
/** @param {ParentNode} root @param {string} role @param {{ name?: string, exact?: boolean }} [o] */
function byRole(root, role, o = {}) {
  const els = css(root, ROLES[role] ?? `[role="${role}"]`).filter(visible);
  if (!o.name) return els;
  const want = o.name.toLowerCase();
  return els.filter((el) => (o.exact ? nameOf(el) === o.name : nameOf(el).toLowerCase().includes(want)));
}

/** Where the pretend pointer is, and what it is over. */
const mouse = { x: 1, y: 1, /** @type {Element | null} */ over: null, down: false };
/** @param {Element} el @param {string} type @param {number} x @param {number} y @param {string} [pointerType] */
function fire(el, type, x, y, pointerType = 'mouse') {
  const bubbles = !type.endsWith('enter') && !type.endsWith('leave');
  const init = { bubbles, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, buttons: mouse.down || type.endsWith('down') ? 1 : 0, view: window };
  if (type.startsWith('pointer')) el.dispatchEvent(new PointerEvent(type, { ...init, pointerId: pointerType === 'mouse' ? 1 : 2, pointerType, isPrimary: true }));
  else el.dispatchEvent(new MouseEvent(type, init));
}
/** Moves the pointer onto whatever is at x, y, with the over, enter, leave and move events a real one makes. */
function pointTo(/** @type {number} */ x, /** @type {number} */ y) {
  mouse.x = x;
  mouse.y = y;
  const el = document.elementFromPoint(x, y);
  const old = mouse.over;
  if (el !== old) {
    const chain = (/** @type {Element | null} */ e) => {
      const out = [];
      for (let n = e; n; n = n.parentElement) out.push(n);
      return out;
    };
    const was = chain(old);
    const now = chain(el);
    if (old) for (const t of ['pointerout', 'mouseout']) fire(old, t, x, y);
    for (const n of was.filter((n) => !now.includes(n))) for (const t of ['pointerleave', 'mouseleave']) fire(n, t, x, y);
    if (el) for (const t of ['pointerover', 'mouseover']) fire(el, t, x, y);
    for (const n of now.filter((n) => !was.includes(n)).reverse()) for (const t of ['pointerenter', 'mouseenter']) fire(n, t, x, y);
    mouse.over = el;
  }
  if (el) for (const t of ['pointermove', 'mousemove']) fire(el, t, x, y);
}

class Locator {
  /** @param {() => Element[]} find */
  constructor(find) {
    this.find = find;
  }
  /** @param {string} sel @param {{ hasText?: string }} [o] */
  locator(sel, o) {
    return new Locator(() => this.find().flatMap((el) => css(el, sel, o)));
  }
  /** @param {string} role @param {{ name?: string, exact?: boolean }} [o] */
  getByRole(role, o) {
    return new Locator(() => this.find().flatMap((el) => byRole(el, role, o)));
  }
  first() {
    return this.nth(0);
  }
  last() {
    return new Locator(() => this.find().slice(-1));
  }
  /** @param {number} i */
  nth(i) {
    return new Locator(() => this.find().slice(i, i + 1));
  }
  /** The first one showing, once there is one. */
  async el(timeout = 10_000) {
    const end = Date.now() + timeout;
    for (;;) {
      const el = this.find().find(visible);
      if (el) return el;
      if (Date.now() > end) throw new Error('nothing to act on showed up');
      await sleep(60);
    }
  }
  async waitFor() {
    await this.el();
  }
  /** @param {string} key */
  async press(key) {
    const el = /** @type {HTMLElement | SVGElement} */ (await this.el());
    el.focus();
    await page.keyboard.press(key === 'Space' ? ' ' : key);
  }
  async isVisible() {
    return this.find().some(visible);
  }
  async scrollIntoViewIfNeeded() {
    (await this.el()).scrollIntoView({ block: 'nearest' });
  }
  async boundingBox() {
    const el = this.find().find(visible);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }
  async click() {
    const el = await this.el();
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    await sleep(20);
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    for (const t of ['pointerdown', 'mousedown']) fire(el, t, x, y);
    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
    for (const t of ['pointerup', 'mouseup']) fire(el, t, x, y);
    /** @type {HTMLElement} */ (el).click();
    await sleep(60);
  }
  async tap() {
    const el = await this.el();
    el.scrollIntoView({ block: 'nearest' });
    // A scroll closes a note: let it settle before the tap opens one.
    await sleep(150);
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    fire(el, 'pointerdown', x, y, 'touch');
    fire(el, 'pointerup', x, y, 'touch');
    /** @type {HTMLElement} */ (el).click();
    await sleep(60);
  }
  /** @param {{ position?: { x: number, y: number } }} [o] */
  async hover(o = {}) {
    const el = await this.el();
    el.scrollIntoView({ block: 'nearest' });
    // Like Playwright, wait until the element is what the pointer would land on (a page transition covers it for a moment).
    const end = Date.now() + 3000;
    for (;;) {
      const r = el.getBoundingClientRect();
      const x = r.left + (o.position?.x ?? r.width / 2);
      const y = r.top + (o.position?.y ?? r.height / 2);
      const hit = document.elementFromPoint(x, y);
      if ((hit && el.contains(hit)) || Date.now() > end) {
        pointTo(x, y);
        break;
      }
      await sleep(60);
    }
    await sleep(60);
  }
  /** @param {string} value */
  async selectOption(value) {
    await this.fill(value);
  }
  /** @param {string} value */
  async fill(value) {
    const el = /** @type {HTMLInputElement} */ (await this.el());
    el.focus();
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    set ? set.call(el, value) : (el.value = value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(60);
  }
}

const page = {
  /** @param {string} sel */
  click: (sel) => new Locator(() => css(document, sel)).click(),
  /** @param {string} sel @param {string} value */
  fill: (sel, value) => new Locator(() => css(document, sel)).fill(value),
  /** @param {string} selector */
  frameLocator: (selector) => ({
    /** @param {string} sel */
    locator: (sel) => new Locator(() => {
      const frame = /** @type {HTMLIFrameElement | null} */ (document.querySelector(selector));
      return frame?.contentDocument ? css(frame.contentDocument, sel) : [];
    }),
  }),
  /** @param {string} sel @param {{ hasText?: string }} [o] */
  locator: (sel, o) => new Locator(() => css(document, sel, o)),
  /** @param {string} role @param {{ name?: string, exact?: boolean }} [o] */
  getByRole: (role, o) => new Locator(() => byRole(document, role, o)),
  /** @param {string} sel @param {{ timeout?: number, state?: 'attached' | 'visible' }} [o] */
  async waitForSelector(sel, o = {}) {
    const end = Date.now() + (o.timeout ?? 10_000);
    for (;;) {
      const found = css(document, sel);
      const el = o.state === 'attached' ? found[0] : found.find(visible);
      if (el) return el;
      if (Date.now() > end) throw new Error(`${sel} did not show`);
      await sleep(60);
    }
  },
  waitForTimeout: sleep,
  /** @param {() => unknown} fn */
  async waitForFunction(fn) {
    const end = Date.now() + 10_000;
    while (!fn()) {
      if (Date.now() > end) throw new Error('the page never got there');
      await sleep(60);
    }
  },
  /** @param {(arg: any) => any} fn @param {any} [arg] */
  evaluate: async (fn, arg) => fn(arg),
  viewportSize: () => ({ width: innerWidth, height: innerHeight }),
  /** @param {string} glob @param {(route: any) => Promise<void>} handler */
  route: async (glob, handler) => void routes.push({ re: globRe(glob), handler }),
  mouse: {
    /** @param {number} x @param {number} y @param {{ steps?: number }} [o] */
    async move(x, y, o = {}) {
      const steps = Math.max(1, o.steps ?? 1);
      const fromX = mouse.x;
      const fromY = mouse.y;
      for (let i = 1; i <= steps; i++) {
        pointTo(fromX + ((x - fromX) * i) / steps, fromY + ((y - fromY) * i) / steps);
        await sleep(16);
      }
    },
    async down() {
      mouse.down = true;
      const el = document.elementFromPoint(mouse.x, mouse.y);
      if (el) for (const t of ['pointerdown', 'mousedown']) fire(el, t, mouse.x, mouse.y);
    },
    async up() {
      mouse.down = false;
      const el = document.elementFromPoint(mouse.x, mouse.y);
      if (el) for (const t of ['pointerup', 'mouseup', 'click']) fire(el, t, mouse.x, mouse.y);
    },
  },
  keyboard: {
    /** @param {string} text */
    async type(text) {
      for (const ch of text) {
        const el = document.activeElement ?? document.body;
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keypress', { key: ch, charCode: ch.charCodeAt(0), bubbles: true }));
        el.dispatchEvent(new InputEvent('input', { data: ch, inputType: 'insertText', bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
        await sleep(10);
      }
    },
    /** @param {string} key */
    async press(key) {
      const el = document.activeElement ?? document.body;
      const keyCode = key === 'Enter' ? 13 : key === 'Escape' ? 27 : 0;
      el.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key, keyCode, bubbles: true }));
    },
  },
};

/** Opens a screen: its state in the stand-in tubd, its address, then (after the reload) its steps. @param {typeof SCREENS[number]} s */
function go(s) {
  sessionStorage.setItem(PENDING, s.name);
  sessionStorage.setItem(SCREEN, s.name);
  document.cookie = `mock=${s.mode}; path=/; SameSite=Lax`;
  history.replaceState(null, '', `/${s.hash}`);
  location.reload();
}
/** Runs a screen's steps on the freshly loaded page. @param {typeof SCREENS[number]} s */
async function setUp(s) {
  running = true;
  host.classList.add('wd-busy');
  setStatus(`Opening ${s.name}…`);
  try {
    await page.waitForSelector(s.ready, { timeout: 20_000 });
    if (s.then) await s.then(page);
    await sleep(300);
    setStatus(saveState || 'Ready');
  } catch (err) {
    setStatus(`This state didn't set itself up (${/** @type {Error} */ (err).message}). What shows can still be edited; Option-click to get there by hand.`, true);
  } finally {
    running = false;
    host.classList.remove('wd-busy');
    rehome();
  }
}

// ---- The panel ---------------------------------------------------------------------

const host = h('div', { id: 'wd-host' });
const panel = h('section', { class: 'wd-panel', popover: 'manual', 'aria-label': 'Wording editor' });
const editor = h('form', { class: 'wd-editor', popover: 'manual', 'aria-label': 'Edit these words' });
const mark = h('div', { class: 'wd-mark', popover: 'manual', 'aria-hidden': 'true' });
host.append(panel, editor, mark);
// Keys typed in the editor stay in the editor: the dashboard's own shortcuts and dialogs don't see them.
for (const t of ['keydown', 'keyup', 'keypress']) host.addEventListener(t, (e) => e.stopPropagation());

const status = h('p', { class: 'wd-status', role: 'status' });
/** @param {string} words @param {boolean} [bad] */
function setStatus(words, bad = false) {
  status.textContent = words;
  status.classList.toggle('wd-bad', bad);
}

const editSwitch = h('input', {
  type: 'checkbox',
  class: 'wd-switch',
  role: 'switch',
  'aria-label': 'Edit text',
  onchange: () => {
    editing = editSwitch.checked;
    prefs.editing = editing;
    savePrefs();
    document.documentElement.classList.toggle('wd-editing', editing);
    if (!editing) (closeEditor(), (mark.hidden = true));
  },
});
const foldBtn = h('button', { type: 'button', class: 'wd-icon', 'aria-label': 'Fold the panel', onclick: () => fold(!panel.classList.contains('wd-folded')) });
const screenName = h('strong', { class: 'wd-screen-name' });
const screenNote = h('p', { class: 'wd-screen-note' });
const screenCount = h('span', { class: 'wd-count' });
const prevBtn = h('button', { type: 'button', class: 'wd-icon', 'aria-label': 'Previous screen', onclick: () => step(-1) }, '‹');
const nextBtn = h('button', { type: 'button', class: 'wd-icon', 'aria-label': 'Next screen', onclick: () => step(1) }, '›');
const find = h('input', { type: 'search', class: 'wd-find', placeholder: 'Find a screen', 'aria-label': 'Find a screen', oninput: () => drawScreens() });
const screenList = h('ul', { class: 'wd-screens' });
const screensFold = h('details', { class: 'wd-fold' }, h('summary', {}, 'All screens'), find, screenList);
const changeCount = h('span', { class: 'wd-count' });
const changeList = h('ol', { class: 'wd-changes' });
const copyBtn = h('button', { type: 'button', class: 'wd-btn', onclick: copyAll }, 'Copy for Claude');
const foldedLabel = h('button', { type: 'button', class: 'wd-pill', onclick: () => fold(false) });

panel.append(
  foldedLabel,
  h('header', { class: 'wd-head' }, h('h2', {}, 'Wording'), h('label', { class: 'wd-toggle' }, editSwitch, h('span', {}, 'Edit text')), foldBtn),
  h('div', { class: 'wd-body' },
    h('div', { class: 'wd-nav' }, prevBtn, h('div', { class: 'wd-where' }, screenName, screenCount), nextBtn),
    screenNote,
    screensFold,
    h('div', { class: 'wd-changes-head' }, h('h3', {}, 'Changes ', changeCount), copyBtn),
    changeList,
    status,
    h('p', { class: 'wd-hint' }, 'Click words to change them. Option-click (Alt-click) uses the page.'),
  ),
);

/** @param {boolean} folded */
function fold(folded) {
  panel.classList.toggle('wd-folded', folded);
  prefs.folded = folded;
  savePrefs();
  foldedLabel.textContent = `Wording · ${edits.length} change${edits.length === 1 ? '' : 's'}`;
}
/** @param {number} by */
function step(by) {
  const i = SCREENS.findIndex((s) => s.name === current);
  const next = SCREENS[(i + by + SCREENS.length) % SCREENS.length] ?? SCREENS[0];
  go(next);
}
function drawWhere() {
  const i = SCREENS.findIndex((s) => s.name === current);
  const s = SCREENS[i];
  screenName.textContent = s ? s.name : 'Pick a screen';
  screenCount.textContent = s ? `${i + 1} of ${SCREENS.length}` : `${SCREENS.length} screens`;
  screenNote.textContent = s?.note ?? (s ? '' : 'Each screen opens the dashboard in one state: a page, a dialog, an empty or a waiting state.');
}
function drawScreens() {
  const q = find.value.trim().toLowerCase();
  const list = SCREENS.filter((s) => !q || s.name.includes(q) || (s.note ?? '').toLowerCase().includes(q));
  screenList.replaceChildren(
    ...list.map((s) =>
      h('li', {}, h('button', { type: 'button', class: `wd-screen${s.name === current ? ' wd-on' : ''}`, onclick: () => go(s) }, h('b', {}, s.name), s.note ? h('span', {}, s.note) : null)),
    ),
  );
}
function drawChanges() {
  changeCount.textContent = String(edits.length);
  copyBtn.disabled = !edits.length;
  foldedLabel.textContent = `Wording · ${edits.length} change${edits.length === 1 ? '' : 's'}`;
  if (!edits.length) return changeList.replaceChildren(h('li', { class: 'wd-empty' }, 'Nothing changed yet.'));
  changeList.replaceChildren(
    ...edits
      .slice()
      .reverse()
      .map((e) =>
        h(
          'li',
          { class: 'wd-change' },
          h(
            'button',
            { type: 'button', class: 'wd-change-open', onclick: (/** @type {MouseEvent} */ ev) => openEditor([{ kind: e.kind, from: e.from, label: label(e.kind, e.where) }], /** @type {Element} */ (ev.currentTarget).getBoundingClientRect(), e.near) },
            e.kind !== 'text' || e.where ? h('span', { class: 'wd-kind' }, label(e.kind, e.where)) : null,
            h('s', {}, e.from),
            e.to !== e.from ? h('span', { class: 'wd-to' }, e.to) : null,
            e.note ? h('span', { class: 'wd-note' }, e.note) : null,
          ),
          h('button', { type: 'button', class: 'wd-icon wd-remove', 'aria-label': `Take back: ${e.from}`, onclick: () => remove(e) }, '×'),
        ),
      ),
  );
}
/** @param {Kind} kind @param {string} [where] */
const label = (kind, where) => (where === 'note' ? 'Hover note' : KIND_WORDS[kind]);

/** @param {Edit} e */
function remove(e) {
  unshow(e);
  edits = edits.filter((x) => x !== e);
  reindex();
  drawChanges();
  save();
}

/** The list as text to paste back to Claude. */
function asText() {
  const lines = [`Wording changes from the wording tub (${edits.length}):`, ''];
  edits.forEach((e, i) => {
    const kind = e.kind !== 'text' || e.where ? `[${label(e.kind, e.where).toLowerCase()}] ` : '';
    lines.push(e.to === e.from ? `${i + 1}. ${kind}"${e.from}" (no new words)` : `${i + 1}. ${kind}"${e.from}" → "${e.to}"`);
    const seen = [e.screens.length ? `seen on ${e.screens.join(', ')}` : '', e.near ? `near "${e.near}"` : ''].filter(Boolean).join(' · ');
    if (seen) lines.push(`   ${seen}`);
    if (e.note) lines.push(`   Note: ${e.note}`);
  });
  return lines.join('\n');
}
async function copyAll() {
  const text = asText();
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Over plain http the clipboard API is off: copy through a selection instead.
    const area = h('textarea', { class: 'wd-scratch', 'aria-hidden': 'true' });
    area.value = text;
    host.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  setStatus(`Copied ${edits.length} change${edits.length === 1 ? '' : 's'}. They are saved in the tub as well.`);
}

// The panel lives in the top layer. A dialog opened by the dashboard makes the
// rest of the page inert, so the panel moves into the open dialog (still drawn
// in the top layer, out of the dialog's way) and back out when it closes.
function rehome() {
  if (running) return;
  const modal = [...document.querySelectorAll('dialog')].filter((d) => d.matches(':modal')).at(-1);
  const home = modal ?? document.body;
  if (host.parentElement !== home) home.append(host);
  if (!panel.matches(':popover-open')) panel.showPopover();
  if (!mark.matches(':popover-open')) mark.showPopover();
}

// ---- Editing ------------------------------------------------------------------------

/** The text right under a point, if the point is on it. @param {number} x @param {number} y @returns {Text | null} */
function textAt(x, y) {
  /** @param {Node | null | undefined} node */
  const under = (node) => {
    if (!node || node.nodeType !== Node.TEXT_NODE || !(/** @type {Text} */ (node).data.trim()) || inHost(node)) return false;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) return true;
    return false;
  };
  const pos = document.caretPositionFromPoint?.(x, y);
  const node = pos?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer;
  if (under(node)) return /** @type {Text} */ (node);
  // Something see-through on top (a tile's whole-tile link) hides the words from the caret: look through the stack.
  for (const el of document.elementsFromPoint(x, y)) {
    for (const child of el.childNodes) if (under(child)) return /** @type {Text} */ (child);
  }
  return null;
}
/** A few words saying where something is: the dialog, card or section it sits in. @param {Element | null} el */
function nearOf(el) {
  const box = el?.closest('dialog, .wcell, .tile, .sec, section, details, .card, main');
  const head = box?.querySelector('h1, h2, h3, summary, .tile-name');
  const words = squash(head?.textContent ?? '');
  return words ? words.slice(0, 60) : undefined;
}
/** What can be changed at a point: the words there, the control's names, and its hover note. @param {number} x @param {number} y @param {Element | null} target */
async function fieldsAt(x, y, target) {
  /** @type {Field[]} */
  const fields = [];
  const text = textAt(x, y);
  if (text) fields.push({ kind: 'text', from: textWas.get(text) ?? text.data.trim(), label: 'Words', node: text });
  const shownWords = text ? squash(text.data) : '';
  for (const [kind, attr] of Object.entries(ATTRS)) {
    const holder = target?.closest(attr === 'placeholder' ? 'input, textarea' : `[${attr}]`);
    const v = holder?.getAttribute(attr)?.trim();
    if (!holder || !v || inHost(holder)) continue;
    const from = attrWas.get(holder)?.[attr] ?? v;
    // A button named by its own words: one field is enough.
    if (squash(from) === shownWords || fields.some((f) => f.from === from)) continue;
    fields.push({ kind: /** @type {Kind} */ (kind), from, label: KIND_WORDS[kind], el: holder });
  }
  // The hover note: open it if it isn't, then offer each of its lines.
  const noted = target?.closest('.has-note');
  const pop = document.getElementById('pop');
  if (noted && pop) {
    if (!pop.matches(':popover-open')) {
      noted.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse', clientX: x, clientY: y }));
      await new Promise((r) => requestAnimationFrame(r));
    }
    if (pop.matches(':popover-open')) {
      const walk = document.createTreeWalker(pop, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const t = /** @type {Text} */ (n);
        if (t.data.trim()) fields.push({ kind: 'text', from: textWas.get(t) ?? t.data.trim(), label: 'Hover note', node: t, where: 'note' });
      }
    }
  }
  return fields;
}

/** @type {Element | null} */
let notedOpen = null;
function closeEditor() {
  if (editor.matches(':popover-open')) editor.hidePopover();
  editor.replaceChildren();
  // A note opened for editing closes with the editor.
  if (notedOpen) notedOpen.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
  notedOpen = null;
}

/** @param {Field[]} fields @param {DOMRect} at @param {string} [near] */
function openEditor(fields, at, near) {
  closeEditor();
  rehome();
  const inputs = fields.map((f) => {
    const was = byKey.get(keyOf(f.kind, f.from));
    const value = was?.to ?? f.from;
    const area = h('textarea', { class: 'wd-field', rows: Math.min(6, Math.max(1, Math.ceil(value.length / 44))), spellcheck: 'true' });
    area.value = value;
    return { f, area, was };
  });
  const firstNote = inputs.map((i) => i.was?.note).find(Boolean) ?? '';
  const note = h('textarea', { class: 'wd-field wd-field-note', rows: 2, placeholder: 'Anything else, for Claude: what is wrong, or what it should say' });
  note.value = firstNote;
  editor.replaceChildren(
    ...inputs.map(({ f, area, was }) =>
      h('label', { class: 'wd-row' }, h('span', { class: 'wd-label' }, f.label, was && was.to !== was.from ? h('em', {}, ` · was “${f.from}”`) : null), area),
    ),
    h('label', { class: 'wd-row' }, h('span', { class: 'wd-label' }, 'Note'), note),
    h('div', { class: 'wd-actions' }, h('span', { class: 'wd-keys' }, 'Enter saves · Shift-Enter a new line · Esc'), h('button', { type: 'button', class: 'wd-btn wd-quiet', onclick: closeEditor }, 'Cancel'), h('button', { type: 'submit', class: 'wd-btn wd-primary' }, 'Save')),
  );
  editor.onsubmit = (ev) => {
    ev.preventDefault();
    const words = note.value.trim();
    let noted = false;
    for (const { f, area } of inputs) {
      const to = area.value.trim() || f.from;
      const changed = to !== f.from;
      // The note goes with the first change, or with the first words when nothing else changed.
      const give = !noted && words && (changed || inputs.every((i) => (i.area.value.trim() || i.f.from) === i.f.from)) ? words : '';
      if (give) noted = true;
      put(f, to, give, near);
    }
    reindex();
    sweep(document);
    drawChanges();
    save();
    closeEditor();
  };
  editor.onkeydown = (ev) => {
    if (ev.key === 'Escape') (ev.preventDefault(), closeEditor());
    else if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) (ev.preventDefault(), editor.requestSubmit());
  };
  editor.showPopover();
  // Under what was clicked, or over it when the window has no room below.
  const w = editor.offsetWidth;
  const ht = editor.offsetHeight;
  editor.style.left = `${Math.max(8, Math.min(at.left, innerWidth - w - 8))}px`;
  editor.style.top = `${at.bottom + 8 + ht <= innerHeight - 8 ? at.bottom + 8 : Math.max(8, at.top - ht - 8)}px`;
  const first = inputs[0]?.area ?? note;
  first.focus();
  first.select();
}
/** Records one field's words. @param {Field} f @param {string} to @param {string} note @param {string} [near] */
function put(f, to, note, near) {
  const k = keyOf(f.kind, f.from);
  const old = byKey.get(k);
  if (old) unshow(old);
  if (to === f.from && !note) {
    if (old) edits = edits.filter((e) => e !== old);
    return;
  }
  if (old) {
    old.to = to;
    if (note) old.note = note;
    else if (to === f.from) delete old.note;
    if (current && !old.screens.includes(current)) old.screens.push(current);
    old.at = new Date().toISOString();
  } else edits.push({ kind: f.kind, from: f.from, to, ...(note ? { note } : {}), screens: current ? [current] : [], ...(near ? { near } : {}), ...(f.where ? { where: f.where } : {}), at: new Date().toISOString() });
}

// In edit mode a click edits instead of acting. Everything a click starts is
// held back (a press, a long press, a drag, a menu closing), except in the
// panel, and except with Option or Alt held.
for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
  addEventListener(
    type,
    async (e) => {
      if (!editing || running || !e.isTrusted || inHost(/** @type {Node} */ (e.target)) || /** @type {MouseEvent} */ (e).altKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type !== 'click') return;
      const me = /** @type {MouseEvent} */ (e);
      const target = /** @type {Element | null} */ (e.target instanceof Element ? e.target : null);
      const fields = await fieldsAt(me.clientX, me.clientY, target);
      if (!fields.length) return setStatus('No words there to change. Option-click uses the page.');
      const text = fields.find((f) => f.node && f.where !== 'note')?.node;
      let at = target?.getBoundingClientRect() ?? new DOMRect(me.clientX, me.clientY, 0, 0);
      if (text) {
        const r = document.createRange();
        r.selectNodeContents(text);
        at = r.getBoundingClientRect();
      }
      notedOpen = fields.some((f) => f.where === 'note') ? (target?.closest('.has-note') ?? null) : null;
      openEditor(fields, at, nearOf(target));
    },
    { capture: true },
  );
}
// What a click would edit is outlined as the pointer moves.
let markFrame = 0;
addEventListener(
  'pointermove',
  (e) => {
    if (!editing || running || e.pointerType === 'touch') return;
    cancelAnimationFrame(markFrame);
    markFrame = requestAnimationFrame(() => {
      const target = e.target instanceof Element ? e.target : null;
      if (inHost(target) || e.altKey) return void (mark.hidden = true);
      const text = textAt(e.clientX, e.clientY);
      /** @type {DOMRect | undefined} */
      let r;
      if (text) {
        const range = document.createRange();
        range.selectNodeContents(text);
        r = range.getBoundingClientRect();
      } else {
        const named = target?.closest('[data-tip], [aria-label], [placeholder], [title]');
        if (named && !inHost(named)) r = named.getBoundingClientRect();
      }
      if (!r) return void (mark.hidden = true);
      mark.hidden = false;
      Object.assign(mark.style, { left: `${r.left - 3}px`, top: `${r.top - 2}px`, width: `${r.width + 6}px`, height: `${r.height + 4}px` });
    });
  },
  { capture: true, passive: true },
);
addEventListener('scroll', () => (mark.hidden = true), { capture: true, passive: true });

// ---- Start --------------------------------------------------------------------------

await load();
document.body.append(host);
editSwitch.checked = editing;
document.documentElement.classList.toggle('wd-editing', editing);
mark.hidden = true;
fold(prefs.folded ?? innerWidth < 600);
drawWhere();
drawScreens();
drawChanges();
setStatus(saveState || 'Pick a screen, then click words to change them.');
rehome();
sweep(document);
const pending = sessionStorage.getItem(PENDING);
sessionStorage.removeItem(PENDING);
const s = SCREENS.find((x) => x.name === pending);
if (s) await setUp(s);
