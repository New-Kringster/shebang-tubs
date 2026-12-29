// The dashboard's dot matrix: pictures and readings made of square dots of one
// size. What is on is solid. What is off, past or still on the way breaks up
// into dots, through the same 8 by 8 pattern Tubbie is shaded with.

// How early each dot of the pattern fills in, 0 to 1.
const ORDER = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
].map((v) => (v + 0.5) / 64);
/** @param {number} x @param {number} y */
export const threshold = (x, y) => /** @type {number} */ (ORDER[(y & 7) * 8 + (x & 7)]);
/** @param {number} v @param {number} [lo] @param {number} [hi] */
export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
/** The same numbers every time, so a sky keeps its stars. @param {number} n */
export const seeded = (n) => () => (n = (n * 16807) % 2147483647) / 2147483647;

/** A color as one pixel. @param {string} hex */
export const color = (hex) => (0xff000000 | (parseInt(hex.slice(5, 7), 16) << 16) | (parseInt(hex.slice(3, 5), 16) << 8) | parseInt(hex.slice(1, 3), 16)) >>> 0;
/** @param {string} list */
export const colors = (list) => list.split(' ').map(color);

export const SEA = colors('#8ff0ff #38bdf5 #0f86d6 #0b5796 #08365f #051d36 #030d18');
export const NIGHT_SEA = colors('#9fffe4 #36c9d8 #2486cf #1f4f9c #1a2f68 #0e1939 #060a18');
export const TANK = colors('#dfe5ec #9aa3ae #59616b #2f343b #1b1e22 #131518');
export const MINT = color('#7df5d0');
export const FOAM = color('#e6fdff');
const AURORA = colors('#7a5cff #4f7dff #2fd6d0 #66ffb4 #d2ffe2');
const EMPTY = color('#8c97a8');

/** A step of a palette, with dots mixing each step into the next. @param {number[]} steps @param {number} t @param {number} x @param {number} y */
export function shade(steps, t, x, y) {
  const last = steps.length - 1, v = clamp(t) * last, i = Math.floor(v);
  return /** @type {number} */ (steps[Math.min(last, i + (v - i > threshold(x, y) ? 1 : 0))]);
}

export class Dots {
  /** @param {number} width CSS pixels @param {number} height @param {number} [size] of a dot, before it is made whole screen pixels */
  constructor(width, height, size = 2) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'dots';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.pen = /** @type {CanvasRenderingContext2D} */ (this.canvas.getContext('2d'));
    this.size = size;
    this.dot = size;
    this.w = this.h = 1;
    this.image = this.pen.createImageData(1, 1);
    this.ink = new Uint32Array(this.image.data.buffer);
    this.resize(width, height);
  }
  /** @param {number} width @param {number} height */
  resize(width, height) {
    const ratio = globalThis.devicePixelRatio || 1;
    this.dot = Math.max(1, Math.round(this.size * ratio)) / ratio;
    this.w = this.canvas.width = Math.max(1, Math.ceil(width / this.dot));
    this.h = this.canvas.height = Math.max(1, Math.ceil(height / this.dot));
    this.canvas.style.width = this.w * this.dot + 'px';
    this.canvas.style.height = this.h * this.dot + 'px';
    this.image = this.pen.createImageData(this.w, this.h);
    this.ink = new Uint32Array(this.image.data.buffer);
  }
  clear() {
    this.ink.fill(0);
  }
  /** @param {number} x @param {number} y @param {number} c @param {number} [a] */
  set(x, y, c, a = 1) {
    x = Math.floor(x);
    y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = y * this.w + x;
    if (a < 1) {
      const under = /** @type {number} */ (this.ink[i]), below = (under >>> 24) / 255, all = a + below * (1 - a);
      let out = Math.round(all * 255) << 24;
      for (const k of [0, 8, 16]) out |= Math.round((((c >>> k) & 255) * a + ((under >>> k) & 255) * below * (1 - a)) / all) << k;
      c = out >>> 0;
    }
    this.ink[i] = c;
  }
  /** A dot, if `v` reaches this place in the pattern. @param {number} x @param {number} y @param {number} c @param {number} v @param {number} [a] */
  dither(x, y, c, v, a = 1) {
    if (v > threshold(Math.floor(x), Math.floor(y))) this.set(x, y, c, a);
  }
  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {number} c @param {number} [v] */
  rect(x, y, w, h, c, v = 1) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.dither(x + i, y + j, c, v);
  }
  /** @param {number} cx @param {number} cy @param {number} r @param {number} c @param {number} [v] */
  disc(cx, cy, r, c, v = 1) {
    for (let y = Math.floor(cy - r); y <= cy + r; y++)
      for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) this.dither(x, y, c, v);
  }
  /** Thins the top left corner out, so words can be read there. @param {number} wide @param {number} tall in dots @param {number} [soft] how far it melts */
  hush(wide, tall, soft = Math.max(6, wide * 0.3)) {
    for (let y = 0; y < Math.min(this.h, tall + soft); y++)
      for (let x = 0; x < Math.min(this.w, wide + soft); x++) {
        const out = Math.hypot(Math.max(0, x - wide), Math.max(0, y - tall)) / soft;
        if (out < 1 && threshold(x, y) >= out * out) this.ink[y * this.w + x] = 0;
      }
  }
  show() {
    this.pen.putImageData(this.image, 0, 0);
    return this.canvas;
  }
}

/** Whether pictures should hold still. */
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Draws `draw(seconds)` about `fps` times a second while `el` can be seen, and
 * once for people who ask for less motion. Returns what stops it.
 * @param {Element} el @param {(time: number) => void} draw @param {number} [fps]
 */
export function play(el, draw, fps = 8) {
  // A picture that holds still shows a moment with something in it.
  const REST = 10.1;
  const held = still();
  let frame = 0, last = -1, clock = 0, seen = 0, placed = false;
  // It is drawn before it has a size, and again whenever that changes, seen or not.
  /** @type {Element | null} */
  let host = null;
  const size = new ResizeObserver(() => {
    if (host !== el.parentElement && (host = el.parentElement)) size.observe(host);
    if (held || !seen) draw(held ? REST : clock / 1000);
  });
  size.observe(el);
  if (held) {
    draw(REST);
    return () => size.disconnect();
  }
  const step = (/** @type {number} */ now) => {
    if (placed && !el.isConnected) return stop();
    placed ||= el.isConnected;
    frame = requestAnimationFrame(step);
    if (last >= 0 && now - last < 1000 / fps - 4) return;
    // The time away, in another tab or further down the page, does not count.
    clock += last < 0 ? 0 : Math.min(now - last, 250);
    last = now;
    draw(clock / 1000);
  };
  const watch = new IntersectionObserver((entries) => {
    const on = !!entries.at(-1)?.isIntersecting;
    if (on === !!seen) return;
    seen = on ? 1 : 0;
    cancelAnimationFrame(frame);
    last = -1;
    if (on) frame = requestAnimationFrame(step);
  });
  watch.observe(el);
  function stop() {
    cancelAnimationFrame(frame);
    watch.disconnect();
    size.disconnect();
  }
  draw(0);
  return stop;
}

// ---- Readings ------------------------------------------------------------------

/** A share of a ring: solid at the reading, thinner toward where it began. @param {Dots} g @param {number} x @param {number} y its corner @param {number} size in dots @param {number | null} v @param {number} c */
export function ring(g, x, y, size, v, c) {
  const mid = size / 2 - 0.5, outer = size / 2 - 1, inner = outer * 0.68;
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const far = Math.hypot(i - mid, j - mid);
      if (far > outer || far < inner) continue;
      const turn = (Math.atan2(i - mid, mid - j) / (Math.PI * 2) + 1) % 1;
      if (v !== null && turn < v) g.dither(x + i, y + j, c, clamp(0.35 + (turn / v) * 0.9));
      else g.dither(x + i, y + j, EMPTY, 0.13);
    }
}

/** How many squares across suits `n` cores, and how large each can be, in dots. @param {number} n @param {number} w @param {number} h */
export function coreGrid(n, w, h) {
  let best = { across: n, cell: 0, gap: 1 };
  for (let across = 1; across <= n; across++) {
    const down = Math.ceil(n / across);
    const pitch = Math.min(Math.floor((w + 2) / across), Math.floor((h + 2) / down), 9);
    const gap = pitch > 4 ? 2 : 1;
    if (pitch - gap > best.cell || (pitch - gap === best.cell && Math.abs(across / down - 8 / 3) < Math.abs(best.across / Math.ceil(n / best.across) - 8 / 3)))
      best = { across, cell: pitch - gap, gap };
  }
  return best;
}

// Nothing, then four steps of green, like a year of commits.
const BUSY = [color('#8fb4cf'), color('#0f6b46'), color('#16a566'), color('#1fdc86'), color('#a4ffce')];
/** Which step a core is on. @param {number} v 0-1 */
export const busyStep = (v) => (v < 0.02 ? 0 : v < 0.25 ? 1 : v < 0.5 ? 2 : v < 0.75 ? 3 : 4);

/** One solid square for each core, greener as it works. @param {Dots} g @param {number} x @param {number} y @param {number} w @param {number} h in dots @param {number[]} load each 0-1 */
export function cores(g, x, y, w, h, load) {
  const { across, cell, gap } = coreGrid(load.length, w, h);
  const round = cell > 4;
  load.forEach((v, i) => {
    const left = x + (i % across) * (cell + gap), top = y + Math.floor(i / across) * (cell + gap);
    const step = busyStep(v), last = cell - 1;
    for (let j = 0; j < cell; j++) for (let k = 0; k < cell; k++)
      if (!round || (j && j < last) || (k && k < last)) g.set(left + k, top + j, /** @type {number} */ (BUSY[step]), step ? 1 : 0.2);
  });
}

/** How large a day is and how many weeks fit, at most half a year. @param {number} w @param {number} h in dots */
export function dayGrid(w, h) {
  const pitch = Math.max(2, Math.min(5, Math.floor((h + 1) / 7)));
  return { pitch, weeks: Math.max(1, Math.min(26, Math.floor((w + 1) / pitch))) };
}
/** One solid square for each day, a column for each week, greener the more changed. @param {Dots} g @param {number} x @param {number} y in dots @param {number} pitch @param {{ step: number }[]} days */
export function daySquares(g, x, y, pitch, days) {
  days.forEach(({ step }, i) => {
    const left = x + Math.floor(i / 7) * pitch, top = y + (i % 7) * pitch;
    for (let j = 0; j < pitch - 1; j++) for (let k = 0; k < pitch - 1; k++) g.set(left + k, top + j, /** @type {number} */ (BUSY[step]), step ? 1 : 0.2);
  });
}

/** How far apart the days of a total stand and how many fit, at most 30. @param {number} w in dots */
export function barGrid(w) {
  const pitch = w >= 100 ? 4 : w >= 50 ? 3 : 2;
  return { pitch, count: Math.max(1, Math.min(30, Math.floor((w + 1) / pitch))) };
}
/** One solid bar for each day, because so narrow a bar breaks up into noise. A day with nothing is a line, a missing one a dot. @param {Dots} g @param {number} x @param {number} y @param {number} h in dots @param {number} pitch @param {{ share: number | null }[]} days @param {number} c */
export function dayColumns(g, x, y, h, pitch, days, c) {
  days.forEach(({ share }, i) => {
    const left = x + i * pitch, wide = pitch - 1;
    if (!share) {
      for (let k = 0; k < (share === null ? 1 : wide); k++) g.set(left + k, y + h - 1, share === null ? EMPTY : c, share === null ? 0.6 : 0.5);
      return;
    }
    const tall = Math.max(2, Math.round(clamp(share) * h));
    for (let j = 0; j < tall; j++) for (let k = 0; k < wide; k++) g.set(left + k, y + h - tall + j, c);
  });
}

/** A history that is solid along its top and breaks up with depth. A missing reading leaves a gap. @param {Dots} g @param {(number | null)[]} data each 0-1, one for each column @param {number[]} steps @param {number} [top] */
export function area(g, data, steps, top = 0) {
  const tall = g.h - top;
  /** @type {number | null} */
  let before = null;
  for (let x = 0; x < g.w; x++) {
    const v = data[Math.min(data.length - 1, Math.floor((x / g.w) * data.length))];
    if (v === null || v === undefined) {
      before = null;
      continue;
    }
    const crest = Math.min(g.h - 1, Math.round(top + (1 - clamp(v)) * (tall - 1)));
    for (let y = crest; y < g.h; y++) {
      const deep = (y - crest) / tall;
      if (clamp(1 - deep * 1.05) ** 1.7 > threshold(x, y)) g.set(x, y, shade(steps, deep * 1.5, x, y + 3));
    }
    const from = before ?? crest;
    for (let y = Math.min(from, crest); y <= Math.max(from, crest); y++) g.set(x, y, /** @type {number} */ (steps[0]));
    before = crest;
  }
}

/** A column for each day: solid along its top, breaking up toward its foot. The last one, still going, is whole. @param {Dots} g @param {number[]} data each 0-1 @param {number[]} steps */
export function days(g, data, steps) {
  const pitch = g.w / data.length, gap = Math.max(2, Math.round(pitch * 0.12));
  data.forEach((v, i) => {
    const from = Math.round(i * pitch + gap / 2), to = Math.round((i + 1) * pitch - gap / 2);
    const tall = v > 0 ? Math.max(2, Math.round(clamp(v) * g.h)) : 1, last = i === data.length - 1;
    for (let y = g.h - tall; y < g.h; y++) {
      const deep = (y - (g.h - tall)) / g.h;
      for (let x = from; x < to; x++) if (last || y < g.h - tall + 2 || clamp(1 - deep) ** 1.5 > threshold(x, y)) g.set(x, y, shade(steps, last ? deep * 0.5 : deep * 1.2, x, y + 3), v > 0 ? 1 : 0.4);
    }
  });
}

/** Rings that spread from the middle and thin out before the edge. @param {Dots} g @param {number} time @param {number} c @param {boolean} on */
export function ripples(g, time, c, on) {
  const cx = g.w / 2, cy = g.h / 2, wide = Math.min(g.w * 0.5, g.h * 2.6), tall = g.h * 0.42;
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++) {
      const far = Math.hypot((x - cx) / wide, (y - cy) / tall);
      if (far > 1) continue;
      const ring = 0.5 + 0.5 * Math.sin(Math.hypot(x - cx, y - cy) * 0.24 - time * 1.6);
      g.dither(x, y, c, (1 - far) ** 1.5 * (on ? 0.12 + 0.75 * ring ** 3 : 0.16), on ? 0.85 : 0.5);
    }
}

/** A tank filled to `v`, its surface moving a little. @param {Dots} g @param {number} v @param {number} time @param {number[]} [steps] */
export function tank(g, v, time, steps = TANK) {
  const empty = g.h * (1 - clamp(v));
  for (let x = 0; x < g.w; x++) {
    const surface = Math.max(0, empty + Math.sin(x * 0.09 + time * 1.2) * 1.4 + Math.sin(x * 0.21 - time) * 0.7);
    for (let y = Math.floor(surface); y < g.h; y++) g.set(x, y, shade(steps, 0.16 + ((y - surface) / Math.max(1, g.h - empty)) * 1.05, x, y));
    g.set(x, surface, FOAM);
  }
}

// ---- Skies ---------------------------------------------------------------------

const STARS = { pale: color('#e8f2ff'), blue: color('#a9b8ff'), gold: color('#ffe7b0') };
/** Twinkling stars between two heights, each 0-1. @param {Dots} g @param {number} count @param {number} time @param {number} [top] @param {number} [bottom] @param {{ x0?: number, x1?: number, seed?: number }} [where] */
export function stars(g, count, time, top = 0, bottom = 1, { x0 = 0, x1 = g.w, seed = 7 } = {}) {
  const next = seeded(seed);
  for (let k = 0; k < count; k++) {
    const x = x0 + next() * (x1 - x0), y = (top + next() * (bottom - top)) * g.h, phase = next() * 6.28, kind = next();
    const light = 0.35 + 0.65 * Math.max(0, Math.sin(time * (0.5 + kind) + phase));
    const c = kind > 0.8 ? STARS.gold : kind > 0.55 ? STARS.blue : STARS.pale;
    g.set(x, y, c, light);
    if (kind < 0.9) continue;
    for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      g.set(x + /** @type {number} */ (i), y + /** @type {number} */ (j), c, light * 0.75);
      if (light > 0.9) g.set(x + 2 * /** @type {number} */ (i), y + 2 * /** @type {number} */ (j), c, 0.45);
    }
  }
}

const MOON = { lit: color('#fff0c4'), dusk: color('#e9c987'), crater: color('#d6b06f'), dark: color('#5a5684'), glow: color('#ffe9b0') };
const CRATERS = [[-0.35, -0.2, 0.2], [0.1, 0.42, 0.24], [-0.55, 0.32, 0.12], [-0.1, -0.62, 0.13]];
/** A crescent with craters. @param {Dots} g @param {number} cx @param {number} cy @param {number} r */
export function moon(g, cx, cy, r) {
  for (let y = -r * 3; y <= r * 3; y++)
    for (let x = -r * 3; x <= r * 3; x++) {
      const far = Math.hypot(x, y);
      if (far > r) {
        g.dither(cx + x, cy + y, MOON.glow, 0.3 * clamp(1 - (far - r) / (r * 2)) ** 2, 0.8);
        continue;
      }
      const cut = Math.hypot(x - r * 0.62, y + r * 0.34);
      if (cut < r * 0.86) {
        if (cut > r * 0.72) g.dither(cx + x, cy + y, MOON.dark, 0.35);
        continue;
      }
      const at = threshold(cx + x, cy + y);
      let c = 0.95 - (cut - r * 0.86) / (r * 0.4) > at ? MOON.dusk : MOON.lit;
      for (const [a, b, size] of /** @type {[number, number, number][]} */ (CRATERS)) if (Math.hypot(x - a * r, y - b * r) < size * r && at < 0.7) c = MOON.crater;
      g.set(cx + x, cy + y, c);
    }
}

const SUN = colors('#fff6d8 #ffe08a #ffb84d #ff8a4d');
/** A sun with a dotted corona. @param {Dots} g @param {number} cx @param {number} cy @param {number} r @param {number} time */
export function sun(g, cx, cy, r, time) {
  for (let y = -r * 3; y <= r * 3; y++)
    for (let x = -r * 3; x <= r * 3; x++) {
      const far = Math.hypot(x, y);
      if (far <= r) g.set(cx + x, cy + y, shade(SUN, (y + r) / (2 * r) - 0.1, cx + x, cy + y));
      else {
        const ray = 0.75 + 0.25 * Math.sin(Math.atan2(y, x) * 12 + time * 0.5);
        g.dither(cx + x, cy + y, /** @type {number} */ (SUN[1]), 0.42 * ray * clamp(1 - (far - r) / (r * 2)) ** 1.6);
      }
    }
}

/** Three curtains of light that wave and flicker. @param {Dots} g @param {number} time @param {{ x0?: number, x1?: number, amount?: number, base?: number }} [o] base: how far down they hang, 0-1 */
export function aurora(g, time, { x0 = 0, x1 = g.w, amount = 1, base = 0.5 } = {}) {
  for (let k = 0; k < 3; k++)
    for (let x = Math.floor(x0); x < x1; x++) {
      const u = x / g.w, edge = clamp((x - x0) / ((x1 - x0) * 0.6)) ** 1.3 * amount;
      const foot = g.h * (base - k * 0.13) + Math.sin(u * 5 + time * 0.35 + k * 1.9) * g.h * 0.07 + Math.sin(u * 11 - time * 0.22 + k) * g.h * 0.03;
      const ray = 0.5 + 0.28 * Math.sin(x * 0.21 + time * 0.9 + k * 2) + 0.22 * Math.sin(x * 0.057 - time * 0.5 + k);
      const tall = g.h * (0.2 + 0.16 * ray);
      for (let y = Math.max(0, Math.floor(foot - tall)); y < foot + 3; y++) {
        const up = (foot - y) / tall;
        const v = up < 0 ? 0.35 * edge : (1 - up) ** 1.6 * (0.35 + 0.65 * ray) * edge;
        if (v * 0.82 > threshold(x, y)) g.set(x, y, shade(AURORA, 1 - up * 1.25, x + 3, y + 5), 0.85 - k * 0.17);
      }
    }
}

/** A shooting star, `p` of the way along. @param {Dots} g @param {number} p @param {number} x @param {number} y where it starts @param {number} [tail] */
export function shootingStar(g, p, x, y, tail = 34) {
  if (p <= 0 || p >= 1) return;
  const left = x - p * g.w * 0.42, top = y + p * g.h * 0.3;
  for (let i = 0; i < tail; i++) {
    const v = (1 - i / tail) * Math.sin(p * Math.PI);
    if (v > threshold(i * 3, i)) g.set(left + i * 1.5, top - i * 0.72, i < 3 ? 0xffffffff : 0xffffd2b9, v);
  }
}

const SHOWER = 9;
/**
 * The shooting stars in the air `since` seconds after the star was given: a
 * shower, then one every few seconds. `x` is where each enters at the top, a
 * share of the width, and `p` how far along it is.
 * @param {number} since
 */
export function fallingStars(since) {
  /** @type {{ x: number, p: number, tail: number }[]} */
  const out = [];
  const add = (/** @type {number} */ seed, /** @type {number} */ start) => {
    const next = seeded(seed * 7919 + 13);
    next();
    const p = (since - start - next() * 0.25) / (0.95 + next() * 0.45);
    if (p > 0 && p < 1) out.push({ x: 0.5 + ((seed * 0.618) % 1) * 0.7, p, tail: 24 + next() * 22 });
  };
  for (let i = 0; i < SHOWER; i++) add(i + 1, 0.5 + i * 0.3);
  const turn = Math.floor((since - 6) / 4);
  if (turn >= 0) add(turn + 100, 6 + turn * 4 + 1);
  return out;
}

/** The first `size` dots of a five-pointed star. @param {number} x @param {number} y from its middle @param {number} r */
export function inStar(x, y, r) {
  const turn = ((Math.atan2(x, -y) / (Math.PI * 2)) * 5 + 5.5) % 1, slice = (Math.abs(turn - 0.5) * Math.PI * 2) / 5;
  const inner = r * 0.46, tip = Math.PI / 5;
  // The edge from a point to the dent beside it.
  const edge = (r * inner * Math.sin(tip)) / (r * Math.sin(slice) + inner * Math.sin(tip - slice));
  return Math.hypot(x, y) <= edge;
}

// ---- Things that are off -------------------------------------------------------

/** @type {Map<number, string>} */
const faded = new Map();
/** How much is left of a square that is off: whole at the lower left, and thinner from there. @param {number} x @param {number} y both 0-1 */
export const remains = (x, y) => 1.12 - (x * 0.75 + (1 - y) * 0.42);
/** A mask that leaves the lower left of a square whole and breaks the rest up into dots. @param {number} size CSS pixels */
export function dissolve(size) {
  let url = faded.get(size);
  if (url) return url;
  const g = new Dots(size, size);
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) g.dither(x, y, 0xff000000, remains(x / g.w, y / g.h));
  url = `url(${g.show().toDataURL()})`;
  faded.set(size, url);
  return url;
}
