// This computer, its cable, and every private network it can be plugged into.
// A network is a socket. Pull the plug to another one, or press it. The line
// is solid and moves while the tunnel is up, and is dots while it is not.
import { vlanInk } from './assets/vlan.js';

const words = { connected: 'Connected', connecting: 'Connecting…', off: 'Off', none: 'Not plugged in', disabled: 'Turned off in Fleet' };
const NS = 'http://www.w3.org/2000/svg';
const same = (a, b) => !!a && !!b && a.place === b.place && a.network === b.network;

/** `act` runs one of this page's own keys, `ask` opens a popup, and `badge` is this computer's icon. */
export function tunnelScreen({ api, esc, icon, button, primary, badge, act, ask }) {
  let view, drawn, timer, pulling, heading, reading = 0;
  const root = () => document.getElementById('tunnel');
  const joined = () => !!view?.at;
  const placeOf = key => view.places.find(p => p.key === key);

  function draw() {
    drawn = undefined;
    return '<header><h1>Tunnel</h1><div class="actions"></div></header><section id="tunnel" class="tunnel" aria-label="Tunnel"></section>';
  }

  const device = n => n === 1 ? '1 device' : n + ' devices';
  function sockets(place) {
    return place.networks.map(n => {
      const here = same(view.at, { place: place.key, network: n.name });
      return `<li><button type="button" class="tunnel-socket" data-place="${esc(place.key)}" data-network="${esc(n.name)}" data-color="${esc(n.color)}" aria-pressed="${here}"${view.state === 'locked' ? ' disabled' : ''}>
        <i class="tunnel-ring"></i><b>${esc(n.name)}</b>${n.devices === undefined ? '' : `<small>${device(n.devices)}</small>`}</button></li>`;
    }).join('');
  }
  function status() {
    if (heading) return view.asking ? 'Enter your password in the system window.' : 'Plugging in…';
    return words[view.state] ?? '';
  }
  function body() {
    if (view.state === 'unsupported') return `<div class="tunnel-empty">${icon('cable')}<p>The tunnel isn’t available on Windows yet.</p></div>`;
    if (!view.places.length && !joined() && view.state !== 'locked') return view.loading ? '' :
      `<div class="tunnel-empty">${icon('network')}<h2>No private networks</h2><p>Turn one on in Fleet.</p>${primary('tunnel-fleet', 'Open Fleet', 'ship')}</div>`;
    const on = !['off', 'none'].includes(view.state);
    return `<svg class="tunnel-lines" aria-hidden="true"></svg>
      <div class="tunnel-here">${badge()}
        <div><h2>${esc(view.name || 'This computer')}</h2>${view.address ? `<small>${esc(view.address)}</small>` : ''}</div>
        ${view.state === 'locked' ? `<p>Tubs needs permission to switch this tunnel.</p>${button('tunnel-allow', 'Allow', 'lock-keyhole')}` :
          `<div class="tunnel-state">${joined() ? `<button type="button" class="switch" role="switch" aria-label="Tunnel" aria-checked="${on}" data-key="tunnel-switch"></button>` : ''}
          <span role="status">${esc(status())}</span></div>${joined() || heading ? '' : '<p>Drag the cable to a network or click a socket.</p>'}`}
      </div>
      <div class="tunnel-places">${view.places.map(p => `<section class="tunnel-place" aria-label="${esc(p.name)}">
        <h3>${icon(p.kind === 'hosted' ? 'connect' : p.kind === 'away' ? 'globe' : 'server')}${esc(p.name)}</h3><ul>${sockets(p)}</ul></section>`).join('')}</div>
      ${view.state === 'locked' ? '' : '<span class="tunnel-plug" aria-hidden="true"></span>'}`;
  }

  // Redrawn only when something on it changed, and never under a hand that pulls.
  function show() {
    const el = root();
    if (!el || !view || pulling) return;
    const next = body() + JSON.stringify([view.at, heading]);
    if (next === drawn) return lay();
    drawn = next;
    const focus = el.contains(document.activeElement) && document.activeElement;
    const { key, place, network } = focus ? focus.dataset : {};
    el.innerHTML = body();
    for (const socket of el.querySelectorAll('[data-color]')) socket.style.setProperty('--wire', vlanInk(socket.dataset.color));
    el.dataset.state = heading ? 'moving' : view.state;
    document.querySelector('main > header .actions').innerHTML = joined() ? button('tunnel-remove', 'Remove from network', 'unplug', 'quiet') : '';
    if (key) el.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
    else if (place) socketOf({ place, network })?.focus({ preventScroll: true });
    lay();
  }
  const socketOf = at => at && [...root()?.querySelectorAll('.tunnel-socket') ?? []].find(s => s.dataset.place === at.place && s.dataset.network === at.network);

  /** Draws the cable from where everything stands to `end`, or to its socket. */
  function lay(end) {
    const el = root(), lines = el?.querySelector('.tunnel-lines'), plug = el?.querySelector('.tunnel-plug');
    if (!plug) return;
    // Everything is placed from inside its border.
    const outer = el.getBoundingClientRect(), left = outer.left + el.clientLeft, top = outer.top + el.clientTop;
    const at = x => { const r = x.getBoundingClientRect(); return { l: r.left - left, t: r.top - top, w: r.width, h: r.height }; };
    const here = at(el.querySelector('.tunnel-here')), socket = end?.socket ?? (end ? undefined : socketOf(heading ?? view.at));
    const stacked = getComputedStyle(el).getPropertyValue('--stacked').trim() === '1';
    const [x0, y0] = stacked ? [here.l + 34, here.t + here.h] : [here.l + here.w, here.t + here.h / 2];
    const ring = socket && at(socket.querySelector('.tunnel-ring'));
    const [x, y] = ring ? [ring.l + ring.w / 2, ring.t + ring.h / 2] : end ? [end.x - left, end.y - top] : stacked ? [x0 + 58, y0 + 24] : [x0 + 74, y0 + 58];
    // It leaves the computer straight and hangs a little.
    const reach = Math.max(34, Math.abs(x - x0) * .5), sag = Math.min(46, Math.abs(x - x0) * .16);
    const path = stacked ? `M${x0} ${y0}C${x0} ${y0 + 30} ${x0} ${y} ${x - 10} ${y}` : `M${x0} ${y0}C${x0 + reach} ${y0 + sag} ${x - reach} ${y + (ring || end ? sag : 0)} ${x - 10} ${y}`;
    const color = socket ? socket.style.getPropertyValue('--wire') : '';
    for (const part of [lines, plug]) if (color) part.style.setProperty('--wire', color); else part.style.removeProperty('--wire');
    lines.setAttribute('viewBox', `0 0 ${el.clientWidth} ${el.clientHeight}`);
    lines.replaceChildren(...['jacket', 'flow'].map(name => {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', path);
      p.setAttribute('class', name);
      return p;
    }));
    plug.style.left = x + 'px';
    plug.style.top = y + 'px';
    plug.classList.toggle('in', !!socket);
  }

  async function choose(to) {
    if (heading || !view) return;
    if (same(view.at, to)) return view.state === 'off' ? act('tunnel-switch') : undefined;
    const place = placeOf(to.place), from = placeOf(view.at?.place);
    if (!place || place.kind === 'away') return;
    // Its own machine moves it at once. Anywhere else is asked, and needs a password.
    heading = to;
    show();
    const password = ' You’ll need this computer’s password.';
    if (place !== from && !await ask(from
      ? { title: 'Move to ' + place.name + '?', text: 'This computer will leave ' + from.name + '.' + password, label: 'Move' }
      : { title: 'Plug in to ' + place.name + '?', text: 'Devices on ' + to.network + ' can reach this computer.' + password, label: 'Plug in' })) {
      heading = undefined;
      return show();
    }
    await act('tunnel-plug');
    // Something else was still going on.
    if (heading) { heading = undefined; show(); }
  }

  function pull(event) {
    const el = root(), plug = event.target.closest?.('#tunnel .tunnel-plug');
    if (!plug || event.button || !event.isPrimary || heading) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY };
    let over;
    const move = e => {
      if (e.pointerId !== event.pointerId) return;
      if (!pulling && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
      pulling = true;
      el.classList.add('pulling');
      over = [...el.querySelectorAll('.tunnel-socket')].find(s => {
        const r = s.getBoundingClientRect();
        return e.clientX > r.left - 40 && e.clientX < r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      });
      for (const s of el.querySelectorAll('.tunnel-socket')) s.classList.toggle('over', s === over);
      lay({ x: e.clientX, y: e.clientY, socket: over });
    };
    const stop = e => {
      if (e.pointerId !== undefined && e.pointerId !== event.pointerId || e.type === 'keydown' && e.key !== 'Escape') return;
      for (const type of ['pointermove', 'pointerup', 'pointercancel', 'keydown', 'blur']) removeEventListener(type, type === 'pointermove' ? move : stop, true);
      el.classList.remove('pulling');
      over?.classList.remove('over');
      const dropped = pulling && e.type === 'pointerup' && over;
      pulling = false;
      if (dropped) void choose({ place: dropped.dataset.place, network: dropped.dataset.network });
      show();
    };
    addEventListener('pointermove', move, true);
    for (const type of ['pointerup', 'pointercancel', 'keydown', 'blur']) addEventListener(type, stop, true);
  }
  document.addEventListener('pointerdown', pull);
  document.addEventListener('click', e => {
    const socket = e.target.closest?.('#tunnel .tunnel-socket');
    if (socket) void choose({ place: socket.dataset.place, network: socket.dataset.network });
  });
  addEventListener('resize', () => { if (root() && view && !pulling) lay(); });

  async function read() {
    clearTimeout(timer);
    const turn = ++reading;
    const reply = document.hidden ? undefined : await api.tunnelView().catch(() => undefined);
    if (turn !== reading || !root()) return;
    if (reply?.result) {
      view = reply.result;
      show();
    }
    timer = setTimeout(read, heading || view?.loading || view?.state === 'connecting' ? 500 : 1500);
  }

  return {
    draw,
    /** The page is on screen. */
    open() {
      show();
      void read();
    },
    /** What its buttons do. `send` is the window's own way to the main process. */
    async handle(key, send) {
      const op = key.slice(7);
      if (op === 'switch') {
        const on = view.state === 'off';
        // The switch moves at once. If it didn't work, the next look puts it back.
        view = { ...view, state: on ? 'connecting' : 'off' };
        show();
        try { await send('tunnel', { op, on }); } finally { void read(); }
      } else if (op === 'plug') {
        void read();
        try { await send('tunnel', { op, ...heading }); } finally {
          heading = undefined;
          await read();
        }
      } else if (op === 'allow') {
        try { await send('tunnel', { op }); } finally { void read(); }
      } else if (op === 'remove') {
        const from = placeOf(view.at.place);
        if (await ask({ title: 'Remove this computer?', text: 'This computer will leave ' + from.name + '. You can plug it in again later.', label: 'Remove', danger: true }))
          try { await send('tunnel', { op }); } finally { void read(); }
      }
    },
  };
}
