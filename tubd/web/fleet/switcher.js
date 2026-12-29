import { morph } from './morph.js';
import { defaultIcon } from './devices.js';
import { fleetMark, machineMark } from './marks.js';
import { readable } from './readings.js';

// The mark at the top left says which machine is on screen. The same mark
// opens this menu to change it, or to look at every machine at once. `more` is
// what an app adds at its end, and `face` how it draws a machine.
export function switcher({ api, esc, icon, live, getState, viewing, embedded, more = () => '', face = (m, look) => machineMark(look) }) {
  const menu = /** @type {HTMLElement} */ (document.querySelector('#switch-menu'));
  const still = /** @type {HTMLCanvasElement} */ (document.querySelector('#still'));
  let shown = false, dismissed = false, choosing = false, holding, held = false, turn = 0;
  const percent = peak => peak ? Math.round(peak.value * 100) + '%' : '';

  function picker() {
    const state = getState(), id = viewing(), m = state.machines.find(m => m.id === id);
    const away = embedded()?.away && embedded().origin;
    const [mark, name, detail] = away ? [machineMark(live.faces().get(id)), '', away] :
      m ? [face(m, live.faces().get(id)), m.name, m.here ? 'This computer' : ''] :
      [state.machines.length ? fleetMark(live.faces()) : machineMark({ ...defaultIcon, icon: 'server' }), 'Fleet', state.machines.length ? state.machines.length + (state.machines.length === 1 ? ' machine' : ' machines') : ''];
    const label = 'Viewing ' + (away || name) + '. Switch machine';
    return `<button id="machine-switcher" data-key="switch" class="picker" type="button" aria-haspopup="menu" aria-controls="switch-menu" aria-expanded="${shown}"
        title="Switch machine" aria-label="${esc(label)}">${mark}
      <span class="instance-info" data-instance="${esc(id)}">${name ? `<b>${esc(name)}</b>` : ''}${detail ? `<small${away ? ' class="provider"' : ''}>${esc(detail)}</small>` : ''}</span>${icon('chevron-down')}</button>`;
  }

  function draw() {
    const { machines, hints, pairing } = getState(), rows = live.machines(), now = viewing();
    const busiest = rows.filter(r => r.peak).sort((a, b) => b.peak.value - a.peak.value)[0];
    const item = (id, mark, name, small, tone, score) => `<button type="button" role="menuitemradio" tabindex="-1" aria-checked="${id === now}" data-key="scope" data-id="${esc(id)}" data-part="${esc(id)}">
      ${mark}<span><b>${esc(name)}</b><small${tone ? ` data-tone="${tone}"` : ''}>${tone ? '<i></i>' : ''}${esc(small)}</small></span><em>${score}</em>${id === now ? icon('check') : ''}</button>`;
    return `${machines.length > 1 ? item('fleet', fleetMark(live.faces()), 'Fleet', 'All ' + machines.length + ' machines together', '', percent(busiest?.peak)) + '<hr data-part="line">' : ''}
      ${rows.map(r => item(r.m.id, face(r.m, r.look), r.m.name, (r.m.here ? 'This computer · ' : '') + r.text, r.tone, percent(r.peak))).join('')}
      ${machines.length ? '<hr data-part="end">' : ''}
      <button type="button" role="menuitem" tabindex="-1" class="plain" data-key="add" data-part="add">${icon('plus')}<span>Add machine</span></button>
      ${hints?.length && !pairing ? `<button type="button" role="menuitem" tabindex="-1" class="plain" data-key="nearby" data-part="nearby">${icon('radio')}<span>${hints.length} nearby</span></button>` : ''}${more()}`;
  }

  // The page of an open machine is a separate view that would cover a menu.
  // Its picture takes its place for as long as the menu is open.
  async function backdrop() {
    const mine = ++turn, picture = (await api.peek(true).catch(() => undefined))?.result;
    if (!picture || mine !== turn) return;
    const { width, height, pixels } = picture, colors = new Uint8ClampedArray(pixels);
    for (let i = 0; i < colors.length; i += 4) [colors[i], colors[i + 2]] = [colors[i + 2], colors[i]];
    Object.assign(still, { width, height });
    still.getContext('2d').putImageData(new ImageData(colors, width, height), 0, 0);
    still.hidden = false;
  }
  // Leaves no picture behind, also not in a canvas nobody sees.
  function wipe() {
    turn++;
    if (!still) return;
    still.hidden = true;
    still.width = still.height = 0;
  }
  // The machine in the picture may no longer be seen.
  function withdraw(all) {
    if (!holding || !all && readable(getState().machines.find(m => m.id === holding)) && (embedded()?.id === holding || embedded()?.loading)) return;
    wipe();
    if (!shown) holding = undefined;
  }
  async function open() {
    // Pressing the mark again has already closed the menu.
    if (shown || dismissed) return void (dismissed = false);
    shown = true;
    choosing = false;
    if (embedded()) {
      holding = embedded().id;
      held = true;
      await backdrop();
    }
    menu.innerHTML = draw();
    menu.showPopover();
    document.querySelector('#machine-switcher')?.setAttribute('aria-expanded', 'true');
    /** @type {HTMLElement} */ (menu.querySelector('[aria-checked=true]') ?? menu.querySelector('button')).focus({ preventScroll: true });
  }
  // Called once a choice has been acted on, or when nothing was chosen.
  function settle() {
    // Also after moving on, or the next page would stay hidden behind it.
    if (held) void api.peek(false);
    held = false;
    // The picture stays until the page of the next machine has drawn.
    if (holding && embedded()?.loading) return;
    wipe();
    holding = undefined;
  }
  document.addEventListener('pointerdown', (/** @type {any} */ event) => { dismissed = shown && !!event.target.closest?.('#machine-switcher'); }, true);
  menu.addEventListener('toggle', (/** @type {any} */ event) => {
    if (event.newState !== 'closed') return;
    shown = false;
    document.querySelector('#machine-switcher')?.setAttribute('aria-expanded', 'false');
    if (!choosing) settle();
  });
  menu.addEventListener('click', (/** @type {any} */ event) => {
    if (!event.target.closest('button')) return;
    choosing = true;
    menu.hidePopover();
  });
  menu.addEventListener('keydown', (/** @type {any} */ event) => {
    const items = [...menu.querySelectorAll('button')], at = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (event.key === 'Tab') menu.hidePopover();
    if (next === undefined) return;
    event.preventDefault();
    items.at(next % items.length).focus();
  });
  return { picker, open, settle, withdraw, refresh: () => { if (shown && menu.matches(':popover-open')) morph(menu, draw()); } };
}
