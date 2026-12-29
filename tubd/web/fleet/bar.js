import { validLook } from './devices.js';
import { machineMark } from './marks.js';
import { looks } from './readings.js';
import { morph } from './morph.js';
import { switcher } from './switcher.js';
import { reach } from './words.js';

// The bar over a machine's own page when it is one of several, the same as over
// Fleet: which machine this is, the menu to another one, search and the
// account. A remote session's time is in the menu, and beside it at the end.
// It only knows names and states, and leads to the others. What opens there is
// for that page to decide. Its styles are in bar.css.
const minute = 60_000, soon = 5;
const shapes = {
  'chevron-down': '<path d="m6 9 6 6 6-6"/>', check: '<path d="M20 6 9 17l-5-5"/>', plus: '<path d="M5 12h14M12 5v14"/>',
  'log-out': '<path d="m16 17 5-5-5-5M21 12H9M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

/** @typedef {{ id: string, name: string, status: 'Online' | 'Offline' | 'Disabled', says?: string, profile?: { icon: string, color: string } }} Near `says` takes the place of a state that isn't known. */
/** @typedef {{ id: string, machines: Near[], until?: number }} Shown `until` is when a remote session ends. */
/** `go` gets the id of another machine, `fleet` or `add`, and says false when this page stays.
 * `mark` draws a picture that Fleet's own faces don't have.
 * @param {{ go(id: string): boolean | void, end?(): Promise<unknown>, mark?(m: Near): Element | undefined }} o */
export function machineBar({ go, end, mark: picture }) {
  /** @type {Shown} */
  let shown = { id: '', machines: [] };
  const make = (tag, props = {}) => Object.assign(document.createElement(tag), props);
  const bar = make('div', { id: 'controls' }), mark = make('div', { className: 'here' }), tools = make('div', { className: 'tools' });
  const time = make('div', { className: 'time-left', hidden: true }), left = make('span'), stop = make('button', { type: 'button', textContent: 'End' });
  const menu = make('div', { id: 'switch-menu', popover: 'auto' });
  time.setAttribute('role', 'group');
  time.setAttribute('aria-label', 'Remote session');
  left.setAttribute('role', 'status');
  stop.setAttribute('aria-label', 'End remote session');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Switch machine');
  time.append(left, stop);
  // The dashboard's own buttons, with all they do, in the place Fleet has them.
  for (const own of document.querySelectorAll('#goto, .nav [data-nav=account]')) {
    own.classList.add('tool');
    tools.append(own);
  }
  bar.append(mark, time, tools);
  document.body.prepend(bar);
  document.body.append(menu);
  document.body.classList.add('with-machine');

  const minutes = () => Math.max(0, Math.ceil((shown.until - Date.now()) / minute));
  const words = () => minutes() + ' min left';
  const faces = () => looks(shown.machines);
  // A picture of its own is put in once the menu is drawn: a page's policy
  // allows no styles in what is drawn as text.
  const pictures = new WeakMap(), own = m => picture && m.profile && !validLook(m.profile);
  function fill(root) {
    for (const place of root.querySelectorAll('[data-face]')) {
      const m = shown.machines.find(m => m.id === place.dataset.face), now = JSON.stringify(m?.profile);
      if (pictures.get(place) === now) continue;
      const made = m && own(m) && picture(m);
      if (made) place.replaceChildren(made);
      else place.outerHTML = machineMark(faces().get(place.dataset.face));
      pictures.set(place, now);
    }
  }
  const switching = switcher({
    esc, icon, api: { peek: async () => undefined }, getState: () => shown, viewing: () => shown.id, embedded: () => undefined,
    live: { faces, machines: () => shown.machines.map(m => ({ m, look: faces().get(m.id), ...m.says ? { text: m.says } : reach(m) })) },
    face: (m, look) => own(m) ? `<span class="device-look own" data-keep data-face="${esc(m.id)}" aria-hidden="true"></span>` : machineMark(look),
    more: () => !shown.until || !end ? '' : `<hr data-part="session"><button type="button" role="menuitem" tabindex="-1" class="plain" data-key="end" data-part="end-session">${icon('log-out')}<span>End remote session</span><small>${words()}</small></button>`,
  });
  function draw() {
    if (!shown.machines.length) return void [mark, menu].forEach(e => e.replaceChildren());
    morph(mark, switching.picker());
    fill(mark);
    time.hidden = !end || !shown.until || minutes() > soon;
    // A phone only has room for the time.
    if (!time.hidden && left.textContent !== words()) left.replaceChildren(minutes() + ' min', make('i', { textContent: ' left' }));
    switching.refresh();
    fill(menu);
  }
  async function finish() {
    stop.disabled = true;
    try { await end(); } finally { stop.disabled = false; }
  }
  bar.addEventListener('click', event => {
    const { target } = event;
    if (target instanceof Element && target.closest('#machine-switcher')) {
      void switching.open();
      fill(menu);
    }
  });
  stop.addEventListener('click', () => void finish());
  menu.addEventListener('click', event => {
    const chosen = event.target instanceof Element && event.target.closest('button');
    if (!chosen) return;
    switching.settle();
    const { key, id } = chosen.dataset;
    if (key === 'end') return void finish();
    if (key === 'scope' && id === shown.id) return;
    if (go(key === 'scope' ? id : key) === false) return;
    document.body.classList.add('turning');
    // Unsaved edits can keep a person here after all.
    setTimeout(stay, 6000);
  });
  const stay = () => document.body.classList.remove('turning');
  // Coming back to this page from the next one.
  addEventListener('pageshow', stay);
  setInterval(draw, 3000);
  return {
    /** @param {Shown} next */
    show(next) { shown = next; draw(); },
    /** @param {boolean} on */
    visible(on) {
      bar.hidden = !on;
      document.body.classList.toggle('with-machine', on);
      if (!on && menu.matches(':popover-open')) menu.hidePopover();
    },
  };
}
