// @ts-check
// Deleting by hand: the thing hangs over a dustbin by its edge, on an elastic
// cord, and pulling it down into the bin deletes it. This file moves and draws
// it; what deleting means, and the button that does the same, stay with the
// popup it is in. Everything is a spring, so a grab in mid-swing keeps its speed.

/** @typedef {{ x: number, v: number }} Moving a place and its speed */

/**
 * One step of a spring towards `to`: `w` is how fast it pulls, `z` how soon it
 * settles (1 never overshoots). Returns the push it gave.
 * @param {Moving} s @param {number} to @param {number} dt @param {number} w @param {number} z
 */
export function spring(s, to, dt, w, z) {
  const push = w * w * (to - s.x) - 2 * z * w * s.v;
  s.v += push * dt;
  s.x += s.v * dt;
  return push;
}

/** How far a thing on elastic goes when pulled by `d`: all of it at first, less and less after, never past `limit`. @param {number} d @param {number} limit */
export const stretch = (d, limit) => Math.sign(d) * limit * (1 - Math.exp(-Math.abs(d) / limit));

/** How hard it falls, in px/s² for a hanging thing 46 px long. */
const FALL = 2600;

/**
 * One step of the swing of something held at a point that is itself being
 * moved: it trails behind, then swings through. A positive angle is to the left.
 * @param {Moving} s @param {number} length @param {number} ax @param {number} ay how the point is speeding up @param {number} dt
 */
export function swing(s, length, ax, ay, dt) {
  const side = clamp(ax, -6000, 6000);
  const down = clamp(FALL - ay, 700, 5200);
  s.v += ((side * Math.cos(s.x) - down * Math.sin(s.x)) / length - 2.6 * s.v) * dt;
  s.x += s.v * dt;
}

/** @param {number} n @param {number} lo @param {number} hi */
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
/** @param {number} a @param {number} b @param {number} t */
const mix = (a, b, t) => a + (b - a) * t;
/** @param {number} t */
const ease = (t) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };

const NS = 'http://www.w3.org/2000/svg';
/** @param {string} tag @param {Record<string, string | number>} attrs @param {SVGElement[]} kids */
function draw(tag, attrs, ...kids) {
  const el = /** @type {SVGElement} */ (document.createElementNS(NS, tag));
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}
/** @param {string} cls */
const part = (cls) => { const el = document.createElement('div'); el.className = cls; return el; };

/**
 * The thing itself, copied as it looks where it is: its size, color, name and
 * what it holds. Styles that depend on its place on the page come along.
 * @param {HTMLElement} el
 */
function twin(el) {
  const copy = /** @type {HTMLElement} */ (el.cloneNode(true));
  const [from, to] = [[el, ...el.querySelectorAll('*')], [copy, ...copy.querySelectorAll('*')]];
  for (const [i, node] of from.entries()) {
    const css = getComputedStyle(node), out = /** @type {HTMLElement | SVGElement} */ (to[i]);
    for (const name of css) if (!/^(visibility|transition|animation|view-transition|will-change|cursor|pointer-events)/.test(name)) out.style.setProperty(name, css.getPropertyValue(name));
    // Whatever looks the thing up on the page must not find the copy.
    for (const name of ['id', 'data-id', 'data-path', 'data-folder', 'data-tub']) out.removeAttribute(name);
  }
  // On the page it stood on a panel. A see-through tile takes a bit of that panel with it.
  const back = getComputedStyle(el).backgroundColor;
  if (/^rgba\(.*, 0?\.\d+\)$/.test(back)) Object.assign(copy.style, { backgroundImage: `linear-gradient(${back}, ${back})`, backgroundColor: '#101112' });
  for (const side of ['margin', 'inset', 'translate', 'transform']) copy.style.setProperty(side, side === 'margin' ? '0' : side === 'inset' ? 'auto' : 'none');
  if (copy.style.position === 'absolute' || copy.style.position === 'fixed') copy.style.position = 'relative';
  return copy;
}

// The bin, 132 by 124: its mouth is an ellipse centred on y 16.
const BIN = { w: 132, h: 124, mouth: 16 };
/** The height all of it is drawn for. A shorter stage draws everything smaller. */
const TALL = 306;

const inside = () => draw('svg', { viewBox: `0 0 ${BIN.w} ${BIN.h}` },
  draw('ellipse', { cx: 66, cy: 16, rx: 58, ry: 9, fill: '#070708', stroke: '#5b5e64', 'stroke-width': 4 }));
const front = () => draw('svg', { viewBox: `0 0 ${BIN.w} ${BIN.h}` },
  draw('path', { d: 'M10 18 A56 9 0 0 0 122 18 L111 112 Q110 121 100 121 L32 121 Q22 121 21 112 Z', fill: '#34363a' }),
  draw('path', { d: 'M10 18 A56 9 0 0 0 40 25.5 L47 121 L32 121 Q22 121 21 112 Z', fill: '#44474c' }),
  ...['M44 42 L49 106', 'M66 43 L66 107', 'M88 42 L83 106'].map((d) => draw('path', { d, stroke: '#1b1c1f', 'stroke-width': 5, 'stroke-linecap': 'round', fill: 'none' })),
  draw('path', { d: 'M8 16 A58 9 0 0 0 124 16', stroke: '#74787f', 'stroke-width': 5, 'stroke-linecap': 'round', fill: 'none' }));
const cover = () => draw('svg', { viewBox: `0 0 ${BIN.w} 34` },
  draw('path', { d: 'M52 9 Q52 2 59 2 L73 2 Q80 2 80 9', stroke: '#74787f', 'stroke-width': 4.5, fill: 'none', 'stroke-linecap': 'round' }),
  draw('path', { d: 'M4 26 Q8 9 40 8 L92 8 Q124 9 128 26 Q128 31 122 31 L10 31 Q4 31 4 26 Z', fill: '#5b5e64' }),
  draw('path', { d: 'M4 26 Q8 9 40 8 L48 8 Q20 13 18 31 L10 31 Q4 31 4 26 Z', fill: '#74787f' }));

/**
 * The bin and the thing above it, for a popup that deletes. Put `el` in the
 * popup, then call `open` with it. `from` finds the thing on the page: it is
 * lifted off the page as it is, and goes back when the popup is closed.
 * `piece` stands in when it is nowhere to be seen.
 * @param {{
 *   piece: HTMLElement, from?: () => Element | null | undefined,
 *   ready?: () => boolean, onDrop: () => void, onShut?: () => void,
 * }} o `ready` says whether the lid may open, `onDrop` that it was let go in the bin, `onShut` that it met a shut lid
 */
export function dustbin(o) {
  const el = part('bin-stage');
  el.setAttribute('aria-hidden', 'true');
  const layer = part('bin-layer');
  layer.setAttribute('popover', 'manual');
  layer.setAttribute('aria-hidden', 'true');
  const [back, lid, held, bin, clip] = [part('bin-back'), part('bin-lid'), part('bin-piece'), part('bin-front'), part('bin-clip')];
  back.append(inside());
  lid.append(cover());
  bin.append(front());
  const line = draw('path', { fill: 'none', 'stroke-linecap': 'round' });
  const cord = draw('svg', { class: 'bin-cord' }, line);
  layer.append(back, lid, held, bin, cord, clip);

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ready = () => o.ready?.() ?? true;
  /** Its own size, and the size it hangs at. */
  let own = { w: 84, h: 84 }, W = 84, H = 84;
  // Held near the end of its top edge, so it hangs at a tilt.
  const HOLD = 0.27;
  let tilt = 0;

  /** @typedef {{ x: Moving, y: Moving }} Point */
  /** @returns {Point} */
  const point = () => ({ x: { x: 0, v: 0 }, y: { x: 0, v: 0 } });
  // The hand eases to where it is going; the held edge follows the hand on elastic.
  const hand = point(), edge = point(), end = point();
  /** @type {Moving} */ const turn = { x: 0, v: 0 };
  /** 0 is the size it has on the page, 1 the size it has here. @type {Moving} */ const grown = { x: 0, v: 0 };
  /** @type {Moving} */ const open = { x: 0, v: 0 };
  /** @type {Moving} */ const squash = { x: 0, v: 0 };
  /** @type {Moving} */ const shake = { x: 0, v: 0 };
  /** @type {Moving} */ const rise = { x: 1, v: 0 };

  /** @type {'hang' | 'fall' | 'in' | 'home'} */
  let mode = 'hang';
  /** @type {{ id: number, x: number, y: number, px: number, py: number } | null} */
  let pull = null;
  let over = false, armed = false, loose = false, nudged = false, gone = false, closing = false;
  /** @type {DOMRect | undefined} */ let source;
  /** @type {HTMLElement | null} */ let hidden = null;
  /** @type {(() => void) | undefined} */ let landed;
  let frame = 0, last = 0, clock = 0, homeAt = 0;

  /** The thing on the page is hidden while it is here. The page may redraw it meanwhile. */
  const hide = () => {
    const now = /** @type {HTMLElement | null} */ (o.from?.() ?? null);
    if (now === hidden) return;
    if (hidden) hidden.style.visibility = '';
    hidden = now;
    if (hidden) hidden.style.visibility = 'hidden';
  };
  const show = () => { if (hidden) hidden.style.visibility = ''; hidden = null; };

  /** Where everything is, from the room the popup gives it. */
  let at = { u: 1, x: 0, top: 0, mouth: 0, rest: 0 };
  const measure = () => {
    if (!el.isConnected) return;
    const s = el.getBoundingClientRect();
    const u = s.height / TALL || 1;
    const top = s.top + 16 * u;
    at = { u, x: s.left + s.width / 2, top, mouth: s.bottom - (BIN.h - BIN.mouth) * u, rest: top + Math.hypot(HOLD * W, H / 2 - 3) * u };
  };
  /** Its size now, and where on it the clip holds, from its centre. */
  const shape = () => {
    const w = mix(source?.width ?? W * at.u, W * at.u, grown.x), h = mix(source?.height ?? H * at.u, H * at.u, grown.x);
    return { w, h, kx: HOLD * w, ky: -h / 2 + 3 * at.u };
  };
  /** Its middle, which hangs from the held edge. */
  const middle = () => {
    const { kx, ky } = shape();
    const r = turn.x - tilt;
    return { x: edge.x.x - kx * Math.cos(r) + ky * Math.sin(r), y: edge.y.x - kx * Math.sin(r) - ky * Math.cos(r) };
  };
  /** How far down it is pulled. A shut lid leaves less room. */
  const pulled = () => {
    const dy = pull ? pull.py - pull.y : 0;
    return dy > 0 ? stretch(dy, ready() ? (at.mouth - at.rest) * 1.62 : 74 * at.u) : stretch(dy, 60 * at.u);
  };
  /** Whether the hand is where letting go drops it in the bin. */
  const inMouth = () => !!pull && ready() && pulled() > (at.mouth - at.rest) * 0.88 && Math.abs(pull.px - pull.x) < 110 * at.u;
  /** @param {Point} p @param {number} x @param {number} y */
  const put = (p, x, y) => { p.x = { x, v: 0 }; p.y = { x: y, v: 0 }; };

  /** @param {number} dt */
  const step = (dt) => {
    const { u } = at;
    clock += dt;
    const drop = at.mouth - at.rest;
    const can = ready();
    if (mode === 'home') {
      const now = shape();
      const s = source ?? new DOMRect(at.x, -200, now.w, now.h);
      spring(hand.x, s.left + s.width / 2 + now.kx, dt, 15, 1);
      spring(hand.y, s.top + s.height / 2 + now.ky, dt, 15, 1);
      spring(edge.x, hand.x.x, dt, 24, 0.8);
      spring(edge.y, hand.y.x, dt, 24, 0.8);
      spring(turn, tilt, dt, 15, 0.7);
      spring(grown, 0, dt, 15, 1);
    } else if (mode === 'fall') {
      edge.y.v += 4300 * u * dt;
      edge.y.x += edge.y.v * dt;
      spring(edge.x, at.x + edge.x.x - middle().x, dt, 22, 0.9);
      spring(turn, tilt * 0.4, dt, 9, 0.5);
      if (middle().y > at.mouth + 58 * u) land();
    } else if (mode === 'hang') {
      spring(hand.x, at.x, dt, 9.5, 1);
      spring(hand.y, at.top, dt, 8.5, 1);
      spring(grown, 1, dt, 9, 0.72);
      let [x, y, w, z] = [hand.x.x, hand.y.x, 15, loose ? 0.2 : 0.62];
      if (pull) {
        const down = pulled();
        // The nearer the bin, the more it lines up with the mouth.
        x += stretch(pull.px - pull.x, 150 * u) * (1 - 0.85 * ease(down / drop));
        y += down;
        [w, z] = [30, 0.6];
      }
      const ax = spring(edge.x, x, dt, w, z), ay = spring(edge.y, y, dt, w, z);
      // Never quite still, like anything that hangs.
      swing(turn, 46, ax * 0.5 / u + (pull ? 0 : 75 * Math.sin(clock * 1.9)), ay / u, dt);
      // Straightens as it goes in, so it fits the mouth.
      if (pull && can) turn.v += (tilt * 0.75 - turn.x) * 260 * ease((middle().y - at.rest) / drop) * dt;
      turn.x = clamp(turn.x, -1.25, 1.25);
      if (!nudged && !pull && clock > 1.5) { nudged = true; loose = true; edge.y.v += 330 * u; }
    }
    const near = mode === 'hang' && pull ? clamp((middle().y - at.rest) / drop, 0, 1.2) : 0;
    const was = armed;
    armed = inMouth() && near > 0.9;
    if (armed && !was) navigator.vibrate?.(8);
    const wide = mode === 'fall' ? 108 : mode !== 'hang' || !can ? (can ? 0 : near * 5) : near > 0.08 ? 20 + 88 * ease(near * 1.5) : over ? 26 : 13;
    spring(open, wide, dt, mode === 'fall' ? 30 : 17, 0.5);
    if (open.x < 0) { open.x = 0; open.v *= -0.35; }
    spring(squash, 0, dt, 26, 0.24);
    spring(shake, 0, dt, 34, 0.16);
    spring(rise, 0, dt, 11, 0.72);
    if (loose && mode !== 'hang') { spring(end.x, at.x, dt, 10, 0.4); spring(end.y, -120, dt, 8, 1); }
    else { end.x.x = edge.x.x; end.y.x = edge.y.x; }
  };

  /** With less motion, everything is simply where it belongs. */
  const jump = () => {
    put(hand, at.x, at.top);
    const can = ready();
    const down = Math.max(0, pulled());
    put(edge, at.x, at.top + down);
    grown.x = 1; rise.x = 0; turn.x = 0;
    armed = inMouth();
    open.x = can && mode === 'hang' ? (down > 12 ? 100 : 13) : 0;
    end.x.x = edge.x.x; end.y.x = edge.y.x;
    if (mode === 'fall') land();
  };

  const paint = () => {
    const { u } = at;
    const { w, h, kx, ky } = shape();
    const mid = middle();
    const deep = mode === 'home' ? 0 : ease((mid.y - at.mouth + 70 * u) / (90 * u)) * grown.x;
    held.style.transform = `translate(${edge.x.x}px, ${edge.y.x}px) rotate(${turn.x - tilt}rad) scale(${(1 - 0.24 * deep) * w / own.w}) translate(${-(w / 2 + kx) * own.w / w}px, ${-(h / 2 + ky) * own.h / h}px)`;
    held.style.visibility = mode === 'in' ? 'hidden' : '';
    const left = at.x - (BIN.w / 2) * u + shake.x * u, top = at.mouth - BIN.mouth * u + rise.x * 70 * u;
    const box = `translate(${left}px, ${top}px) translate(${(BIN.w / 2) * u}px, ${BIN.h * u}px) scale(${1 + squash.x * 0.5}, ${1 - squash.x}) translate(${(-BIN.w / 2) * u}px, ${-BIN.h * u}px)`;
    for (const x of [back, bin]) { x.style.width = `${BIN.w * u}px`; x.style.transform = box; }
    lid.style.width = `${BIN.w * u}px`;
    lid.style.transformOrigin = `${126 * u}px ${29 * u}px`;
    lid.style.transform = `translate(${left}px, ${top - 15 * u + squash.x * BIN.h * u}px) rotate(${open.x}deg)`;
    const seen = clamp(1 - rise.x, 0, 1);
    for (const x of [back, bin, lid]) x.style.opacity = String(seen);
    layer.classList.toggle('armed', armed);
    layer.classList.toggle('falling', mode === 'fall' || mode === 'in');
    layer.classList.toggle('held', !!pull);
    // The cord comes down as the thing arrives, and thins as it is stretched.
    const near = mode === 'hang' ? 1 - ease((Math.hypot(hand.x.x - at.x, hand.y.x - at.top) - 6) / 120) : mode === 'home' ? 0 : 1 - ease((at.top - end.y.x) / (at.top + 60));
    const long = Math.max(0, end.y.x - at.top) / u;
    const bow = clamp((at.x - end.x.x) * 0.25 + turn.v * 3 * u, -40, 40) * Math.exp(-long / 50);
    line.setAttribute('d', `M${at.x} -20 Q${(at.x + end.x.x) / 2 + bow} ${end.y.x * 0.6} ${end.x.x} ${end.y.x - 7 * u}`);
    line.setAttribute('stroke-width', String(Math.max(1.1, 2.6 - long / 75) * u));
    cord.style.opacity = clip.style.opacity = String(near);
    const lean = Math.atan2(at.x - end.x.x, end.y.x + 20) * 0.9;
    clip.style.width = `${17 * u}px`;
    clip.style.height = `${21 * u}px`;
    clip.style.transform = `translate(${end.x.x - 8.5 * u}px, ${end.y.x - 11 * u}px) rotate(${lean + (turn.x * 0.35)}rad)`;
  };

  /** It is in: the lid shuts and the bin takes the weight. */
  const land = () => {
    mode = 'in';
    if (!still) { squash.v = 3.4; navigator.vibrate?.(16); }
    setTimeout(() => landed?.(), still ? 0 : 420);
  };

  /** @param {number} now */
  const tick = (now) => {
    let dt = clamp((now - last) / 1000, 0, 1 / 20);
    last = now;
    measure();
    if (!closing) hide();
    if (still) jump();
    else for (; dt > 0; dt -= 1 / 240) step(Math.min(dt, 1 / 240));
    paint();
    if (mode === 'home') {
      homeAt ||= now;
      const s = source;
      const there = s && Math.hypot(middle().x - s.left - s.width / 2, middle().y - s.top - s.height / 2) < 1.2 && Math.abs(turn.x - tilt) < 0.03;
      if (there || now - homeAt > 900) return leave();
    }
    frame = requestAnimationFrame(tick);
  };
  const leave = () => {
    cancelAnimationFrame(frame);
    show();
    layer.remove();
  };

  held.addEventListener('dragstart', (e) => e.preventDefault());
  held.addEventListener('pointerenter', () => { over = true; });
  held.addEventListener('pointerleave', () => { over = false; });
  held.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || mode !== 'hang' || pull) return;
    e.preventDefault();
    held.setPointerCapture(e.pointerId);
    nudged = true;
    pull = { id: e.pointerId, x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY };
  });
  held.addEventListener('pointermove', (e) => {
    if (pull?.id !== e.pointerId) return;
    pull.px = e.clientX;
    pull.py = e.clientY;
  });
  /** Let go: in the bin it falls, anywhere else it springs back. @param {PointerEvent} e */
  const release = (e) => {
    if (pull?.id !== e.pointerId) return;
    // Where the hand is now, not where it was in the last frame drawn.
    if (e.type === 'pointerup') { pull.px = e.clientX; pull.py = e.clientY; }
    const hard = pull.py - pull.y > 60 * at.u;
    const go = armed && inMouth() && e.type === 'pointerup';
    pull = null;
    armed = false;
    loose = true;
    if (go) o.onDrop();
    else if (hard && e.type === 'pointerup' && !ready()) {
      shake.v = 420;
      o.onShut?.();
    }
  };
  for (const type of /** @type {const} */ (['pointerup', 'pointercancel', 'lostpointercapture'])) held.addEventListener(type, release);

  return {
    el,
    /** Starts from where the thing is on the page. @param {HTMLDialogElement} d */
    open(d) {
      const found = o.from?.() ?? null;
      const box = found?.getBoundingClientRect();
      source = box && box.width > 0 ? box : undefined;
      const thing = found instanceof HTMLElement && source ? twin(found) : o.piece;
      thing.inert = true;
      held.replaceChildren(thing);
      d.append(layer);
      layer.showPopover();
      own = source ? { w: source.width, h: source.height } : { w: held.offsetWidth || 84, h: held.offsetHeight || 84 };
      const fit = Math.min(108 / own.w, 84 / own.h);
      [W, H] = [own.w * fit, own.h * fit];
      tilt = Math.atan2(HOLD * W, H / 2 - 3);
      measure();
      const { kx, ky } = shape();
      if (source) put(edge, source.left + source.width / 2 + kx, source.top + source.height / 2 + ky);
      else { grown.x = 1; put(edge, at.x, -120); }
      put(hand, edge.x.x, edge.y.x);
      turn.x = source ? tilt : 0;
      hide();
      last = performance.now();
      tick(last);
      // Runs after the popup has removed itself: the thing flies home, or the bin leaves with it.
      d.addEventListener('close', () => {
        pull = null;
        closing = true;
        // Closed on its way in: the deleting goes on, so nothing flies home, and whoever waits for the fall goes on too.
        const dropped = mode === 'fall' || mode === 'in';
        landed?.();
        const box = !gone && (hidden ?? o.from?.())?.getBoundingClientRect();
        if (gone || still || dropped || !box || !box.width) {
          layer.classList.add('leaving');
          if (gone && !still) { document.body.append(layer); layer.showPopover(); setTimeout(leave, 240); }
          else leave();
          return;
        }
        source = box;
        mode = 'home';
        put(hand, edge.x.x, edge.y.x);
        layer.classList.add('leaving');
        document.body.append(layer);
        layer.showPopover();
      });
    },
    /** Lets it fall in. Resolves once the lid is shut. @returns {Promise<void>} */
    drop() {
      if (mode === 'fall' || mode === 'in') return Promise.resolve();
      const done = /** @type {Promise<void>} */ (new Promise((resolve) => { landed = resolve; }));
      pull = null;
      loose = true;
      // From rest it lifts a little first, then falls.
      if (middle().y < at.mouth - 40 * at.u) edge.y.v = -330 * at.u;
      mode = 'fall';
      if (still) land();
      return done;
    },
    /** It could not be deleted: out of the bin again. */
    back() {
      if (mode !== 'in' && mode !== 'fall') return;
      mode = 'hang';
      loose = false;
      put(hand, edge.x.x, edge.y.x);
      edge.y.v = -900 * at.u;
      open.v = 1500;
    },
    /** It is deleted, so nothing goes back to the page. */
    done() { gone = true; },
  };
}
