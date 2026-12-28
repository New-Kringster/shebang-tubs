// A day as a circle: noon at the top under the sun, midnight at the foot under
// the moon. The hours picked are a band on its rim, pulled at either end or
// moved whole.
import { clamp, color, Dots, moon, NIGHT_SEA, play, shade, stars, still, sun, threshold } from './dots.js';

const DAY = 1440, SIZE = 288, MID = SIZE / 2, RIM = 124;
const BLUE = [color('#0b4a80'), color('#1177b8'), color('#2b9fe6')], DUSK = color('#ff9a5c');
const wrap = (/** @type {number} */ v, /** @type {number} */ by) => ((v % by) + by) % by;

/** Minutes after local midnight at a whole hour UTC. @param {number} hour @param {number} [offset] minutes ahead of UTC */
export const localMinutes = (hour, offset = -new Date().getTimezoneOffset()) => wrap(hour * 60 + offset, DAY);
/** "2 AM", "02:30", as the reader writes it. @param {number} minutes after midnight */
export const timeOfDay = (minutes) => new Date(2026, 0, 1, 0, minutes).toLocaleTimeString([], { hour: 'numeric', ...(minutes % 60 ? { minute: '2-digit' } : {}) });

/** The same without AM or PM, short enough for a handle: "2", "02", "5:30". @param {number} minutes */
export const bareTime = (minutes) => {
  const parts = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).formatToParts(new Date(2026, 0, 1, 0, minutes));
  const [hour, minute] = ['hour', 'minute'].map((type) => parts.find((p) => p.type === type)?.value ?? '');
  return minutes % 60 ? `${hour}:${minute}` : /** @type {string} */ (hour);
};

/** The hours between two ends, at least one and never the whole day. Moving one end leaves the other. @param {{ from: number, to: number }} hours @param {'from' | 'to' | 'both'} part @param {number} by */
export function pull({ from, to }, part, by) {
  if (part === 'both') return { from: from + by, to: to + by };
  if (part === 'from') return { from: clamp(from + by, to - 23, to - 1), to };
  return { from, to: clamp(to + by, from + 1, from + 23) };
}
/** As they are saved: a start of 0-23 and an end of 1-24. @param {{ from: number, to: number }} hours */
export const saved = ({ from, to }) => ({ start: wrap(from, 24), end: wrap(to - 1, 24) + 1 });

/** Where a moment stands on the circle. @param {number} minutes @param {number} r */
const spot = (minutes, r) => {
  const turn = (minutes / DAY + 0.5) * Math.PI * 2;
  return /** @type {[number, number]} */ ([MID + r * Math.sin(turn), MID - r * Math.cos(turn)]);
};

/** @param {string} tag @param {Record<string, string | number>} set @param {...Element} inside */
function svg(tag, set, ...inside) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(set)) el.setAttribute(k, String(v));
  el.append(...inside);
  return el;
}

/** The two halves of the day, in dots. Off, only a few are left. */
function sky() {
  const g = new Dots(200, 200);
  let on = true, density = 1, before = 0;
  const draw = (/** @type {number} */ time) => {
    const wide = g.canvas.parentElement?.clientWidth ?? 0;
    if (!wide) return;
    if (Math.ceil(wide / g.dot) !== g.w) g.resize(wide, wide);
    const aim = on ? 1 : 0.16, step = clamp(time - before, 0, 0.3) * 3;
    before = time;
    density = still() ? aim : density < aim ? Math.min(aim, density + step) : Math.max(aim, density - step);
    const mid = g.w / 2 - 0.5, r = g.w / 2;
    g.clear();
    for (let y = 0; y < g.h; y++)
      for (let x = 0; x < g.w; x++) {
        const down = (y - mid) / r;
        if (down < (threshold(x, y) - 0.5) * 0.12) g.set(x, y, shade(BLUE, 0.95 + down * 1.1, x, y));
        else g.set(x, y, shade(NIGHT_SEA, 0.66 + down * 0.3, x, y));
        // Sunrise at the left, sunset at the right.
        g.dither(x, y, DUSK, 0.75 * clamp(1 - Math.abs(down) / 0.2) * clamp((Math.abs(x - mid) / r - 0.3) * 1.2));
      }
    stars(g, 34, time, 0.62, 0.98, { seed: 11 });
    const dots = g.w / 100;
    sun(g, Math.round(mid), Math.round(g.h * 0.19), Math.round(8.5 * dots), time);
    moon(g, Math.round(mid), Math.round(g.h * 0.82), Math.round(8 * dots));
    for (let y = 0; y < g.h; y++)
      for (let x = 0; x < g.w; x++) {
        // The words stand in the middle.
        const out = Math.hypot((x - mid) / (r * 0.98), (y - mid) / (r * 0.42));
        if (Math.hypot(x - mid, y - mid) > r || threshold(x, y) > Math.min(density, (out - 0.72) * 2.6)) g.ink[y * g.w + x] = 0;
      }
    g.show();
  };
  play(g.canvas, draw);
  return { el: g.canvas, set: (/** @type {boolean} */ next) => { on = next; if (still()) draw(10.1); } };
}

/**
 * Picks the hours between `start` and `end`, whole hours UTC, on the reader's
 * own clock. Every change sends an `input` event.
 * @param {number} start @param {number} end @param {{ from: string, to: string, off: string }} names
 * @param {() => void} wake asks for it to be on
 */
export function hoursDial(start, end, names, wake) {
  let hours = { from: start, to: end > start ? end : end + 24 }, seen = { ...hours }, on = true, frame = 0;
  const offset = -new Date().getTimezoneOffset(), day = sky();
  const time = (/** @type {number} */ hour) => timeOfDay(localMinutes(hour, offset));
  const band = svg('path', { class: 'dial-band' }), hit = svg('circle', { class: 'dial-hit', cx: MID, cy: MID, r: RIM });
  const ends = /** @type {const} */ (['from', 'to']).map((part) => svg('g', { class: 'dial-end', role: 'slider', tabindex: 0, 'aria-label': names[part], 'aria-valuemin': 0, 'aria-valuemax': 23, 'data-part': part }, svg('circle', { r: 15.5 }), svg('text', { y: 0.5, 'text-anchor': 'middle', 'dominant-baseline': 'central' })));
  const ticks = Array.from({ length: 24 }, (_, i) => {
    const [cx, cy] = spot(localMinutes(i, offset), RIM);
    return svg('circle', { class: 'dial-tick', cx, cy, r: 1.5 });
  });
  const rim = svg('svg', { viewBox: `0 0 ${SIZE} ${SIZE}` }, svg('circle', { class: 'dial-rim', cx: MID, cy: MID, r: RIM }), ...ticks, band, hit, ...ends);
  const el = document.createElement('div'), middle = document.createElement('div'), sight = document.createElement('div'), range = document.createElement('strong'), length = document.createElement('span');
  el.className = 'dial';
  middle.className = 'dial-words';
  sight.className = 'dial-sky';
  sight.append(day.el);
  middle.append(range, length);
  const marks = [720, 1080, 0, 360].map((minutes) => {
    const mark = document.createElement('span');
    mark.className = 'dial-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = timeOfDay(minutes);
    return mark;
  });
  el.append(sight, rim, middle, ...marks);

  const place = () => {
    const [a, b] = [seen.from, seen.to].map((v) => v * 60 + offset), [x0, y0] = spot(/** @type {number} */ (a), RIM), [x1, y1] = spot(/** @type {number} */ (b), RIM);
    band.setAttribute('d', `M${x0} ${y0}A${RIM} ${RIM} 0 ${seen.to - seen.from > 12 ? 1 : 0} 1 ${x1} ${y1}`);
    ends[0]?.setAttribute('transform', `translate(${x0} ${y0})`);
    ends[1]?.setAttribute('transform', `translate(${x1} ${y1})`);
  };
  // The band slides to the hour it was pulled to.
  const slide = () => {
    const a = hours.from - seen.from, b = hours.to - seen.to, there = still() || Math.abs(a) + Math.abs(b) < 0.02;
    seen = there ? { ...hours } : { from: seen.from + a * 0.38, to: seen.to + b * 0.38 };
    place();
    frame = there ? 0 : requestAnimationFrame(slide);
  };
  const say = () => {
    const long = hours.to - hours.from, text = `${time(hours.from)} – ${time(hours.to)}`;
    range.textContent = on ? text : names.off;
    range.classList.toggle('long', text.length > 13);
    length.textContent = on ? long + (long === 1 ? ' hour' : ' hours') : '';
    ends.forEach((end, i) => {
      const at = i ? hours.to : hours.from;
      end.setAttribute('aria-valuenow', String(Math.floor(localMinutes(at, offset) / 60)));
      end.setAttribute('aria-valuetext', time(at));
      const number = /** @type {Element} */ (end.lastElementChild), short = bareTime(localMinutes(at, offset));
      number.textContent = short;
      number.classList.toggle('long', short.length > 2);
      end.setAttribute('tabindex', on ? '0' : '-1');
      end.setAttribute('aria-disabled', String(!on));
    });
  };
  /** @param {{ from: number, to: number }} next */
  const move = (next) => {
    if (next.from === hours.from && next.to === hours.to) return;
    hours = next;
    say();
    if (!frame) slide();
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /** The hour under a pointer, UTC, and how far that is from the middle. @param {PointerEvent} e */
  const under = (e) => {
    const box = rim.getBoundingClientRect(), x = ((e.clientX - box.left) / box.width) * SIZE - MID, y = ((e.clientY - box.top) / box.height) * SIZE - MID;
    return wrap(((Math.atan2(x, -y) / (Math.PI * 2) - 0.5) * DAY - offset) / 60, 24);
  };
  /** The short way from one hour to another. @param {number} to @param {number} from */
  const way = (to, from) => wrap(to - from + 12, 24) - 12;
  /** @type {{ part: 'from' | 'to' | 'both', at: number, moved: number, first: { from: number, to: number } } | null} */
  let held = null;
  rim.addEventListener('pointerdown', (event) => {
    const e = /** @type {PointerEvent} */ (event);
    if (e.button || held) return;
    // Off, a press anywhere on the circle turns it on where it was.
    if (!on) return wake();
    const at = under(e), a = way(at, hours.from), b = way(at, hours.to), near = Math.abs(a) <= Math.abs(b) ? 'from' : 'to', miss = near === 'from' ? a : b;
    const inside = wrap(at - hours.from, 24) < hours.to - hours.from;
    e.preventDefault();
    rim.setPointerCapture(e.pointerId);
    // On an end it is pulled, on the band all of it moves, and a press elsewhere brings the nearer end there.
    const part = Math.abs(miss) < 0.75 || !inside ? near : 'both';
    held = { part, at, moved: Math.abs(miss) < 0.75 || part === 'both' ? 0 : miss, first: hours };
    el.dataset.held = part;
    if (part !== 'both') /** @type {SVGElement} */ (/** @type {unknown} */ (ends[part === 'from' ? 0 : 1])).focus({ preventScroll: true });
    if (held.moved) move(pull(held.first, part, Math.round(held.moved)));
  });
  rim.addEventListener('pointermove', (event) => {
    if (!held) return;
    const at = under(/** @type {PointerEvent} */ (event));
    held.moved += way(at, held.at);
    held.at = at;
    move(pull(held.first, held.part, Math.round(held.moved)));
  });
  for (const over of ['pointerup', 'pointercancel']) rim.addEventListener(over, () => {
    held = null;
    delete el.dataset.held;
  });
  rim.addEventListener('keydown', (event) => {
    const e = /** @type {KeyboardEvent} */ (event), part = /** @type {Element} */ (e.target).getAttribute('data-part');
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 3, PageDown: -3 }[e.key];
    if (!on || !by || (part !== 'from' && part !== 'to')) return;
    e.preventDefault();
    move(pull(hours, part, by));
  });
  say();
  place();
  return {
    el,
    value: () => saved(hours),
    /** @param {boolean} next */
    set(next) {
      on = next;
      el.classList.toggle('off', !on);
      day.set(on);
      say();
    },
  };
}
