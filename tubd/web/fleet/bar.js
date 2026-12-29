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

/** @typedef {{ id: string, name: string, status: 'Online' | 'Offline' | 'Disabled', profile?: { icon: string, color: string } }} Near */
/** @typedef {{ id: string, machines: Near[], until?: number }} Shown `until` is when a remote session ends. */
/** `go` gets the id of another machine, `fleet` or `add`.
 * @param {{ go(id: string): void, end?(): Promise<unknown> }} o */
export function machineBar({ go, end }) {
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
  const switching = switcher({
    esc, icon, api: { peek: async () => undefined }, getState: () => shown, viewing: () => shown.id, embedded: () => undefined,
    live: { faces, machines: () => shown.machines.map(m => ({ m, look: faces().get(m.id), ...reach(m) })) },
    more: () => !shown.until || !end ? '' : `<hr data-part="session"><button type="button" role="menuitem" tabindex="-1" class="plain" data-key="end" data-part="end-session">${icon('log-out')}<span>End remote session</span><small>${words()}</small></button>`,
  });
  function draw() {
    if (!shown.machines.length) return;
    morph(mark, switching.picker());
    time.hidden = !end || !shown.until || minutes() > soon;
    // A phone only has room for the time.
    if (!time.hidden && left.textContent !== words()) left.replaceChildren(minutes() + ' min', make('i', { textContent: ' left' }));
    switching.refresh();
  }
  async function finish() {
    stop.disabled = true;
    try { await end(); } finally { stop.disabled = false; }
  }
  bar.addEventListener('click', event => {
    const { target } = event;
    if (target instanceof Element && target.closest('#machine-switcher')) void switching.open();
  });
  stop.addEventListener('click', () => void finish());
  menu.addEventListener('click', event => {
    const chosen = event.target instanceof Element && event.target.closest('button');
    if (!chosen) return;
    switching.settle();
    const { key, id } = chosen.dataset;
    if (key === 'end') return void finish();
    if (key === 'scope' && id === shown.id) return;
    document.body.classList.add('turning');
    go(key === 'scope' ? id : key);
  });
  // Coming back to this page from the next one.
  addEventListener('pageshow', () => document.body.classList.remove('turning'));
  setInterval(draw, 3000);
  return { /** @param {Shown} next */ show(next) { shown = next; draw(); } };
}
