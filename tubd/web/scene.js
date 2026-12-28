// The scenes in Settings, General: this instance at sea, the two release
// channels as day and night, and the star for the project. The sea is a
// chart: its surface is the machine's CPU over the last seven days, from edge
// to edge, and Tubbie rides it.
import {
  aurora, clamp, color, colors, dayGrid, daySquares, Dots, FOAM, inStar, MINT, moon, NIGHT_SEA, play, ring, SEA, seeded, shade, stars, still, sun, threshold,
} from './dots.js';
import { dreams, glitter, lidAt, plankton, TURN, wishes } from './night.js';
import { floatMascot } from './tubbie.js';
import { calendar, layout, scaleTop, WEEK, weekLevels } from './week.js';

/**
 * @typedef {{ name: string, version: string, uptime: string, nightly: boolean, cpu: number | null, cpus: number, days: Record<string, number> | null,
 *   memory: { share: number, of: string } | null, disk: { share: number, of: string } | null,
 *   week: { at: number[], cpu: number[], step: number }, tubs: number | null, marks: HTMLElement[] }} Setup
 * @typedef {{ x: number, y: number, text: string, size: number, weight?: number, color?: string, spacing?: number, right?: boolean, kind?: string }} Word
 */

const SKY = color('#0d4f8d'), LILAC = color('#c9b6ff'), ICE = color('#8ff0ff');

/** @typedef {import('./week.js').Layout} Layout */

/** Rounds hourly readings into swells without lowering a peak much. @param {Float32Array} level @param {number} by */
function soften(level, by) {
  for (let k = 0; k < by; k++) for (let x = 1; x < level.length - 1; x++) level[x] = (/** @type {number} */ (level[x - 1]) + 2 * /** @type {number} */ (level[x]) + /** @type {number} */ (level[x + 1])) / 4;
  return level;
}

/** The card's picture, on one sheet of dots. */
class Sea {
  /** @param {Layout} at */
  constructor(at) {
    this.g = new Dots(at.width, at.height);
    this.other = new Dots(1, 1);
    /** @type {Uint32Array | undefined} */
    this.glow = undefined;
    this.at = at;
    /** @type {Setup | undefined} */
    this.setup = undefined;
    /** The surface at rest, in dots, and which columns were read. */
    this.line = new Float32Array(1);
    this.read = new Uint8Array(1);
    /** The level Tubbie rides at, in dots. */
    this.ride = 0;
    /** @type {{ x: number, y: number, value: number, ride: number } | null} */
    this.peak = null;
    /** The calendar of changes: where it starts, how large its days are, and what each holds. In dots. */
    this.days = { x: 0, y: 0, pitch: 4, weeks: 1, ...calendar({}, 1) };
    /** What a sleeper dreams. @type {((g: Dots) => void) | undefined} */
    this.zs = undefined;
    this.place(at);
  }
  /** @param {Layout} at */
  place(at) {
    this.at = at;
    this.g.resize(at.width, at.height);
    this.other.resize(at.width, at.height);
    this.glow = undefined;
    if (this.setup) this.set(this.setup);
  }
  /** @param {Setup} setup */
  set(setup) {
    this.setup = setup;
    const { g, at } = this, columns = Math.floor(at.now / g.dot);
    const top = scaleTop(setup.week.cpu, setup.cpu), box = spots(at).days, grid = dayGrid(Math.round(box.w / g.dot), Math.round(box.h / g.dot));
    this.days = { x: Math.round(box.x / g.dot), y: Math.round(box.y / g.dot), ...grid, ...calendar(setup.days ?? {}, grid.weeks) };
    const now = setup.cpu ?? (setup.week.cpu.at(-1) ?? 0) / 100;
    const { level, read } = weekLevels(setup.week, columns, Date.now(), top);
    soften(level, at.phone ? 2 : 4);
    const rest = (now * 100) / top;
    this.read = new Uint8Array(g.w).fill(1);
    this.read.set(read);
    this.line = new Float32Array(g.w);
    const lead = Math.round(12 / g.dot);
    for (let x = 0; x < g.w; x++) {
      const v = x >= columns ? rest : /** @type {number} */ (level[x]);
      // The last hour ends at the reading now.
      const t = clamp((x - columns + lead) / lead), blend = v + (rest - v) * t * t * (3 - 2 * t);
      this.line[x] = (at.low - (at.low - at.high) * clamp(blend)) / g.dot;
    }
    // Tubbie sits on the swell below, a little high in it, so a short spike only laps at the shirt.
    const under = [...this.line.slice(Math.round((at.left + at.size * 0.2) / g.dot), Math.round((at.left + at.size * 0.85) / g.dot))].sort((a, b) => a - b);
    this.ride = under[Math.floor(under.length * 0.3)] ?? at.low / g.dot;
    let best = -1;
    for (let x = 0; x < columns; x++) if (read[x] && (best < 0 || /** @type {number} */ (this.line[x]) < /** @type {number} */ (this.line[best]))) best = x;
    this.peak = best < 0 ? null : { x: best * g.dot, y: /** @type {number} */ (this.line[best]) * g.dot, value: Math.round(Math.max(...setup.week.cpu, now * 100)), ride: this.ride * g.dot };
  }
  /** The surface at a column, in dots. @param {number} x @param {number} time */
  surface(x, time) {
    const { line, g } = this, i = clamp(Math.floor(x), 0, g.w - 1);
    return /** @type {number} */ (line[i]) + Math.sin(x * 0.09 + time * 1.6) * 1.1;
  }
  /** @param {Dots} g @param {number} time @param {boolean} night */
  sky(g, time, night) {
    const { at } = this, dots = 2 / g.dot;
    if (night) {
      aurora(g, time + 4, { x0: g.w * 0.3, base: at.phone ? 0.27 : 0.29, amount: 0.95 });
      stars(g, at.phone ? 50 : 120, time, 0, 0.42);
      g.hush(Math.round((at.phone ? 112 : 140) / g.dot), Math.round((at.phone ? 120 : 184) / g.dot));
      moon(g, Math.round(g.w * (at.phone ? 0.52 : 0.56)), Math.round((at.phone ? 92 : 44) * dots), Math.round((at.phone ? 11 : 19) * dots));
      return;
    }
    if (!this.glow) {
      const cx = (at.left + at.size / 2) / g.dot, cy = g.h * 0.3;
      g.clear();
      for (let y = 0; y < g.h * 0.62; y++) for (let x = 0; x < g.w; x++) g.dither(x, y, SKY, 0.42 * (1 - Math.hypot((x - cx) / (g.w * 0.34), (y - cy) / (g.h * 0.36))), 0.8);
      this.glow = g.ink.slice();
    }
    g.ink.set(this.glow);
  }
  /** @param {Dots} g @param {number} time @param {boolean} night */
  scene(g, time, night) {
    const { at, read, setup } = this;
    if (!setup) return;
    const steps = night ? NIGHT_SEA : SEA, u = time % TURN;
    g.clear();
    this.sky(g, time, night);
    if (night) wishes(g, u);
    const bed = g.h - at.low / g.dot + 30;
    for (let x = 0; x < g.w; x++) {
      const top = this.surface(x, time), known = read[x], sway = Math.sin(x * 0.045 + time * 0.5) * 2.6;
      for (let y = Math.max(0, Math.floor(top)); y < g.h; y++) {
        const deep = (y - top) / bed;
        // Hours without a reading are only dots, thickening into the deep.
        if (!known && 0.1 + deep * 1.9 < threshold(x, y)) continue;
        g.set(x, y, shade(steps, 0.13 + deep * 1.18 + Math.sin((y - top) * 0.5 - sway) * 0.06 * (1 - deep), x, y));
      }
      if (known || x % 3 === 0) {
        g.set(x, top, FOAM);
        g.set(x, top + 1, /** @type {number} */ (steps[0]));
      }
    }
    if (night) {
      plankton(g, at.phone ? 40 : 90, time, (x) => this.surface(x, time));
      const mx = Math.round(g.w * (at.phone ? 0.52 : 0.56));
      glitter(g, mx, this.surface(mx, time), 22, time);
    }
    this.readings(g);
  }
  /** @param {Dots} g */
  readings(g) {
    const { at, setup } = this;
    if (!setup) return;
    const to = (/** @type {number} */ v) => Math.round(v / g.dot);
    const s = spots(at);
    daySquares(g, this.days.x, this.days.y, this.days.pitch, this.days.cells);
    ring(g, to(s.memory.x), to(s.memory.y), to(s.ring), setup.memory?.share ?? null, LILAC);
    ring(g, to(s.disk.x), to(s.disk.y), to(s.ring), setup.disk?.share ?? null, ICE);
  }
  /** Draws the card, `dark` of the way from day to night. @param {number} time @param {number} dark */
  draw(time, dark) {
    const { g, other } = this;
    this.scene(g, time, dark >= 1);
    if (dark > 0 && dark < 1) {
      this.scene(other, time, true);
      for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (dark * 1.7 - (x / g.w) * 0.7 > threshold(x, y)) g.ink[y * g.w + x] = /** @type {number} */ (other.ink[y * g.w + x]);
    }
    if (dark >= 0.5 && this.zs) this.zs(g);
    return g.show();
  }
}

/** Where the four readings stand. @param {Layout} at */
function spots(at) {
  const { width, height, pad, phone, wide } = at;
  if (wide) {
    const y = height - 160, col = (width - 2 * pad) / 4;
    return {
      ring: 92, days: { x: pad, y: y + 60, w: col - 24, h: 68 }, memory: { x: pad + col, y: y + 18 }, disk: { x: pad + col * 2, y: y + 18 },
      words: { days: { x: pad, y }, memory: { x: pad + col + 108, y: y + 28 }, disk: { x: pad + col * 2 + 108, y: y + 28 }, tubs: { x: pad + col * 3 + 10, y } },
      marks: { x: pad + col * 3 + 10, y: y + 62, size: 36, room: col - 10 },
    };
  }
  const y = height - (phone ? 208 : 226), half = width / 2 + 6, r = phone ? 62 : 78;
  return {
    ring: r, days: { x: pad, y: y + 54, w: half - pad - 20, h: 54 }, memory: { x: pad, y: y + 124 }, disk: { x: half, y: y + 124 },
    words: { days: { x: pad, y }, memory: { x: pad + r + 12, y: y + 126 }, disk: { x: half + r + 12, y: y + 126 }, tubs: { x: half, y } },
    marks: { x: half, y: y + 54, size: phone ? 32 : 36, room: width - half - pad },
  };
}

const percent = (/** @type {number | null | undefined} */ v) => (v === null || v === undefined ? '–' : Math.round(v * 100) + '%');

/** Every word on the card. The page and the shared picture both set them from this. @param {Layout} at @param {Setup} setup @param {Sea} sea @returns {Word[]} */
function words(at, setup, sea) {
  const { phone, pad } = at, { peak, days } = sea, s = spots(at), big = phone ? 22 : 27, soft = '#cfe6f7';
  // A long name gets smaller letters rather than a second line.
  const room = at.width - 2 * pad, title = Math.min(phone ? 46 : at.wide ? 74 : 62, room / Math.max(1, setup.name.length * 0.56));
  const top = phone ? 24 : 30;
  /** @type {Word[]} */
  const out = [
    { x: pad, y: top - 3, text: 'tubs', size: 23, weight: 800, spacing: -0.06, kind: 'logo' },
    { x: pad + 65, y: top + 4, text: setup.version, size: 14.5, weight: 600, color: '#d2d3d4', kind: 'version' },
    { x: pad, y: top + (phone ? 38 : 44), text: setup.name, size: title, weight: 780, spacing: -0.045, kind: 'title' },
  ];
  if (setup.uptime) out.push({ x: pad, y: top + (phone ? 38 : 44) + title + (phone ? 10 : 16), text: setup.uptime, size: 15, weight: 600, color: '#d2d3d4' });
  out.push(
    { x: pad, y: at.low + (phone ? 22 : 34), text: (setup.cpus ? setup.cpus + '-core ' : '') + 'CPU, last 7 days', size: 12.5, weight: 650, color: '#e6fbff', kind: 'on-water' },
    { x: at.now - pad, y: at.low + (phone ? 22 : 34), text: setup.cpu === null ? 'Now' : 'Now ' + percent(setup.cpu), size: 12.5, weight: 650, color: '#e6fbff', right: true, kind: 'on-water' },
  );
  if (peak && peak.value > 0) {
    const text = 'Peak ' + peak.value + '%', half = text.length * 3.5;
    // A peak just short of Tubbie has its label beside the snout.
    const x = clamp(peak.x - half, pad, (peak.x < at.left + 6 ? at.left - 2 : at.now - pad) - half * 2);
    // Under Tubbie it goes in the water, or it would be written across the shirt.
    const behind = x + half * 2 > at.left && x < at.left + at.size;
    out.push({ x, y: behind ? Math.max(peak.y, peak.ride) + (phone ? 6 : 12) : peak.y - 24, text, size: 12.5, weight: 650, color: '#e6fbff', kind: 'on-water' });
  }
  /** @param {{ x: number, y: number }} p @param {string} name @param {string} value @param {string} [sub] */
  const reading = (p, name, value, sub) => {
    out.push({ ...p, text: name, size: 13, weight: 550, color: soft }, { x: p.x, y: p.y + 18, text: value, size: big, weight: 760, spacing: -0.03 });
    if (sub) out.push({ x: p.x, y: p.y + 22 + big, text: sub, size: 12.5, weight: 550, color: soft });
  };
  reading(s.words.days, `Changes, ${s.days.w < 140 ? '' : 'last '}${days.weeks} weeks`, setup.days ? days.total.toLocaleString() : '–');
  reading(s.words.memory, 'Memory', percent(setup.memory?.share), setup.memory?.of);
  reading(s.words.disk, 'Disk', percent(setup.disk?.share), setup.disk?.of);
  if (setup.tubs !== null) reading(s.words.tubs, setup.tubs === 1 ? 'Tub' : 'Tubs', String(setup.tubs));
  return out;
}

/** How many app icons fit in the row. @param {Layout} at */
const markRoom = (at) => {
  const { size, room } = spots(at).marks;
  return Math.max(0, Math.min(6, Math.floor((room + 8) / (size + 8))));
};

function mascot() {
  const root = document.createElement('div');
  root.className = 'scene-mascot';
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = '<div id="tubbie"><canvas></canvas></div><div id="cap"><canvas></canvas></div>';
  return root;
}
/** How far Tubbie sits above the water: the picture is 100 of 106 as tall as it is wide. */
const AFLOAT = 0.76;

/**
 * This instance at sea. `set` gives it readings, `night` turns the day.
 * @param {HTMLElement} act what stands in the top corner
 * @param {() => void} changes opens the list behind the calendar
 */
export function setupScene(act, changes) {
  const el = document.createElement('div');
  el.className = 'scene';
  const text = document.createElement('div'), row = document.createElement('div'), tip = document.createElement('div'), list = document.createElement('button');
  text.className = 'scene-words';
  row.className = 'scene-marks';
  tip.className = 'scene-tip';
  list.type = 'button';
  list.className = 'scene-days';
  list.setAttribute('aria-haspopup', 'dialog');
  list.addEventListener('click', changes);
  tip.hidden = true;
  let at = layout(900);
  const sea = new Sea(at), tubbie = mascot();
  sea.g.canvas.removeAttribute('aria-hidden');
  sea.g.canvas.setAttribute('role', 'img');
  el.append(sea.g.canvas, tubbie, text, row, list, tip, act);
  /** @type {Setup | undefined} */
  let setup;
  let dark = 0, aim = 0, time = 0, before = 0;
  /** @type {number | null} */
  let looking = null;

  const relabel = () => {
    if (!setup) return;
    text.replaceChildren(...words(at, setup, sea).map((w) => {
      const span = document.createElement('span');
      span.textContent = w.text;
      if (w.kind) span.className = w.kind;
      Object.assign(span.style, { [w.right ? 'right' : 'left']: (w.right ? at.width - w.x : w.x) + 'px', top: w.y + 'px', fontSize: w.size + 'px', fontWeight: String(w.weight ?? 500), color: w.color ?? '#fff', letterSpacing: (w.spacing ?? 0) + 'em' });
      return span;
    }));
    const { days } = sea, dot = sea.g.dot;
    Object.assign(list.style, { left: days.x * dot + 'px', top: days.y * dot + 'px', width: (days.weeks * days.pitch - 1) * dot + 'px', height: (7 * days.pitch - 1) * dot + 'px' });
    list.setAttribute('aria-label', 'View activity' + (setup.days ? `: ${days.total.toLocaleString()} changes in the last ${days.weeks} weeks` : ''));
    const { x, y, size } = spots(at).marks;
    Object.assign(row.style, { left: x + 'px', top: y + 'px' });
    row.style.setProperty('--size', size + 'px');
    row.replaceChildren(...setup.marks.slice(0, markRoom(at)));
    sea.g.canvas.setAttribute('aria-label', 'CPU over the last 7 days' + (sea.peak ? ', highest ' + sea.peak.value + '%' : '') + (setup.cpu === null ? '' : ', now ' + percent(setup.cpu)));
  };
  const draw = (/** @type {number} */ t) => {
    time = t;
    if (!setup) return;
    // Day turns to night in a little over a second.
    const step = clamp(t - before, 0, 0.3) / 1.3;
    before = t;
    dark = still() ? aim : dark < aim ? Math.min(aim, dark + step) : Math.max(aim, dark - step);
    const g = sea.g, level = sea.ride;
    const u = t % TURN, asleep = dark > 0.5;
    floatMascot(tubbie, at.size, t / 5, asleep ? lidAt(u) : u % 6 < 0.15 && u > 1 ? 0.17 : 1);
    sea.zs = asleep ? (sheet) => dreams(sheet, u, (at.left + at.size * 0.24) / g.dot, level - (at.size * 0.6) / g.dot, at.size / g.dot) : undefined;
    sea.draw(t, dark);
    if (looking !== null) {
      const x = Math.floor(looking / g.dot);
      const top = sea.surface(x, t);
      for (let y = Math.floor(top); y < g.h * 0.76; y += 2) g.set(x, y, FOAM, 0.75);
      for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) if (i * i + j * j < 10) g.set(x + i, top + j, 0xffffffff);
      g.show();
    }
    tubbie.style.clipPath = shoreline(at, sea, t, level * g.dot);
  };
  /** @param {Layout} place @param {Sea} from @param {number} t @param {number} level */
  function shoreline(place, from, t, level) {
    // The picture is mirrored, so its left is the card's right.
    const top = level - place.size * AFLOAT, dot = from.g.dot;
    let d = `${-place.size * 0.6}px -80px,${place.size * 1.5}px -80px`;
    for (let i = 0; i <= 24; i++) {
      const x = place.size * (1.5 - (i / 24) * 2.1);
      d += `,${x.toFixed(1)}px ${((Math.floor(from.surface((place.left + place.size - x) / dot, t)) + 1) * dot - top).toFixed(1)}px`;
    }
    tubbie.style.top = top + 'px';
    return `polygon(${d})`;
  }
  const resize = () => {
    const width = Math.round(el.clientWidth);
    // A page that is still opening passes through widths too small to draw in.
    if (width < 200 || (width === at.width && sea.at === at)) return;
    at = layout(width);
    el.style.height = at.height + 'px';
    el.dataset.size = at.phone ? 'phone' : at.wide ? 'wide' : 'mid';
    Object.assign(tubbie.style, { left: at.left + 'px', width: at.size + 'px' });
    sea.place(at);
    relabel();
    draw(time);
  };
  new ResizeObserver(resize).observe(el);
  play(el, draw);

  // Point at the water to read any hour of the week, or at a square to read its day.
  el.addEventListener('pointermove', (e) => {
    if (!setup) return;
    const box = el.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    const { days } = sea, dot = sea.g.dot, column = Math.floor((x / dot - days.x) / days.pitch), weekday = Math.floor((y / dot - days.y) / days.pitch);
    const day = column >= 0 && weekday >= 0 && weekday < 7 ? days.cells[column * 7 + weekday] : undefined;
    if (day && setup.days) {
      looking = null;
      tip.hidden = false;
      tip.textContent = `${day.n.toLocaleString()} ${day.n === 1 ? 'change' : 'changes'} · ${day.date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
      tip.style.left = clamp((days.x + (column + 0.5) * days.pitch) * dot, 88, at.width - 88) + 'px';
      tip.style.top = (days.y + weekday * days.pitch) * dot - 38 + 'px';
      if (still()) draw(time);
      return;
    }
    const moment = Date.now() - WEEK + (x / at.now) * WEEK, { week } = setup;
    let near = -1;
    week.at.forEach((t, i) => { if (Math.abs(t + week.step / 2 - moment) < Math.abs(/** @type {number} */ (week.at[near] ?? Infinity) + week.step / 2 - moment)) near = i; });
    const on = near >= 0 && x < at.now && y > at.high - 60 && y < at.height * 0.76 && Math.abs(/** @type {number} */ (week.at[near]) + week.step / 2 - moment) <= Math.max(week.step, 3600_000);
    looking = on ? x : null;
    tip.hidden = !on;
    if (on) {
      tip.textContent = Math.round(/** @type {number} */ (week.cpu[near])) + '% · ' + new Date(/** @type {number} */ (week.at[near])).toLocaleString([], { weekday: 'short', hour: 'numeric' });
      tip.style.left = clamp(x, 60, at.width - 70) + 'px';
      tip.style.top = sea.surface(x / sea.g.dot, time) * sea.g.dot - 46 + 'px';
    }
    if (still()) draw(time);
  });
  el.addEventListener('pointerleave', () => {
    looking = null;
    tip.hidden = true;
    if (still()) draw(time);
  });
  return {
    el,
    /** @param {Setup} next */
    set(next) {
      const first = !setup;
      setup = next;
      sea.set(next);
      if (first) dark = aim = next.nightly ? 1 : 0;
      relabel();
      draw(time);
    },
    /** @param {boolean} on */
    night(on) {
      aim = on ? 1 : 0;
      if (still()) draw(time);
    },
    /** @param {{ marks: boolean }} [show] */
    picture: (show = { marks: true }) => (setup ? picture({ ...setup, marks: show.marks ? setup.marks : [] }, aim === 1, el) : null),
  };
}

/** The card as one image, 16 by 9, for posting. @param {Setup} setup @param {boolean} night @param {HTMLElement} el the card on the page */
async function picture(setup, night, el) {
  const at = layout(1200, 675), sea = new Sea(at), scale = 2;
  await document.fonts.load('780 40px Archivo').catch(() => []);
  sea.set(setup);
  const time = 16.9;
  sea.draw(time, night ? 1 : 0);
  const canvas = document.createElement('canvas');
  canvas.width = at.width * scale;
  canvas.height = at.height * scale;
  const x = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  x.scale(scale, scale);
  x.fillStyle = '#030507';
  x.fillRect(0, 0, at.width, at.height);
  x.imageSmoothingEnabled = false;
  const dot = sea.g.dot, top = sea.ride * dot - at.size * AFLOAT;
  x.drawImage(sea.g.canvas, 0, 0, sea.g.w * dot, sea.g.h * dot);

  const root = mascot();
  floatMascot(root, at.size, 0.1);
  x.save();
  x.beginPath();
  x.moveTo(at.width, 0);
  x.lineTo(at.left - at.size, 0);
  for (let px = at.left - at.size; px <= at.width; px += dot) x.lineTo(px, (Math.floor(sea.surface(px / dot, time)) + 1) * dot);
  x.clip();
  x.translate(2 * at.left + at.size, top);
  x.scale(-1, 1);
  x.translate(at.left, 0);
  for (const c of root.querySelectorAll('canvas')) if (c.width) x.drawImage(c, parseFloat(c.style.left), parseFloat(c.style.top), parseFloat(c.style.width), parseFloat(c.style.height));
  x.restore();

  x.textBaseline = 'alphabetic';
  for (const w of words(at, setup, sea)) {
    x.font = `${w.weight ?? 500} ${w.size}px Archivo, system-ui, sans-serif`;
    x.letterSpacing = (w.spacing ?? 0) * w.size + 'px';
    x.fillStyle = w.color ?? '#fff';
    x.shadowColor = w.kind === 'on-water' ? '#002b4a' : '#000a';
    x.shadowBlur = w.kind === 'title' ? 60 : w.kind === 'on-water' ? 14 : 8;
    x.textAlign = w.right ? 'right' : 'left';
    x.fillText(w.text, w.x, w.y + w.size * 0.834);
    if (w.kind === 'version') {
      x.fillStyle = '#ffffff4a';
      x.fillRect(w.x - 11, w.y, 1, 15);
    }
  }
  x.shadowBlur = 0;
  x.textAlign = 'left';
  x.letterSpacing = '0px';
  const place = spots(at).marks;
  x.imageSmoothingEnabled = true;
  x.imageSmoothingQuality = 'high';
  // The icons take their look from the page, so a set of them stands there, out of sight, while they are copied.
  const row = document.createElement('div');
  row.className = 'scene-marks';
  row.style.left = '-9999px';
  row.style.setProperty('--size', place.size + 'px');
  row.append(...setup.marks.slice(0, markRoom(at)).map((mark) => mark.cloneNode(true)));
  el.append(row);
  for (const [i, mark] of [...row.children].entries()) await drawMark(x, /** @type {HTMLElement} */ (mark), place.x + i * (place.size + 8), place.y, place.size).catch(() => undefined);
  row.remove();
  return canvas;
}

/** @param {string} src */
async function load(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}
/** An app's icon, copied from the page onto the picture. @param {CanvasRenderingContext2D} x @param {HTMLElement} mark @param {number} left @param {number} top @param {number} size */
async function drawMark(x, mark, left, top, size) {
  const style = getComputedStyle(mark), inner = mark.firstElementChild;
  x.save();
  try {
    x.beginPath();
    x.roundRect(left, top, size, size, size * 0.27);
    x.fillStyle = style.backgroundColor === 'rgba(0, 0, 0, 0)' ? '#1c1f25' : style.backgroundColor;
    x.fill();
    const tones = style.backgroundImage.match(/(?:rgba?|oklab|oklch|color)\([^)]*\)/g) ?? [];
    if (tones.length > 1) {
      const wash = x.createLinearGradient(left, top, left + size * 0.34, top + size);
      for (const [i, tone] of tones.entries()) wash.addColorStop(i / (tones.length - 1), tone);
      x.fillStyle = wash;
      x.fill();
    }
    x.clip();
    const box = mark.getBoundingClientRect(), at = inner?.getBoundingClientRect();
    if (!inner || !at || !box.width) return;
    const k = size / box.width, [ix, iy, iw, ih] = [left + (at.left - box.left) * k, top + (at.top - box.top) * k, at.width * k, at.height * k];
    if (inner instanceof HTMLImageElement) {
      // The page may crop or contain it. An icon is square, so containing it reads the same.
      const image = await load(inner.currentSrc || inner.src), fit = Math.min(iw / image.naturalWidth, ih / image.naturalHeight) || 1;
      const [w, h] = [image.naturalWidth * fit || iw, image.naturalHeight * fit || ih];
      x.drawImage(image, ix + (iw - w) / 2, iy + (ih - h) / 2, w, h);
    } else if (inner instanceof SVGElement) {
      x.fillStyle = getComputedStyle(inner).color;
      x.font = `700 ${ih * 0.72}px Archivo, sans-serif`;
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.fillText(inner.textContent ?? '', ix + iw / 2, iy + ih * 0.54);
    } else {
      const src = /url\("?([^")]+)/.exec(getComputedStyle(inner).maskImage)?.[1];
      if (!src) return;
      const image = await load(src), sheet = document.createElement('canvas');
      sheet.width = sheet.height = 128;
      const pen = /** @type {CanvasRenderingContext2D} */ (sheet.getContext('2d'));
      pen.drawImage(image, 0, 0, 128, 128);
      pen.globalCompositeOperation = 'source-in';
      pen.fillStyle = getComputedStyle(inner).backgroundColor;
      pen.fillRect(0, 0, 128, 128);
      x.drawImage(sheet, ix, iy, iw, ih);
    }
  } finally {
    x.restore();
  }
}

// ---- The release channels --------------------------------------------------------

const DUCK = [
  ['#ffd15b', 'M-19 -16 Q-12 -11 0 -14 C-9 -30 15 -36 17 -22 Q19 -13 12 -12 Q19 1 3 3 Q-17 5 -19 -16'],
  ['#fe8e3e', 'M14 -21 Q23 -22 23 -19 Q20 -16 14 -17Z'],
  ['#24252a', 'M8 -23 a2 2 0 1 0 4 0 a2 2 0 1 0 -4 0'],
  ['#efa445', 'M-12 -10 Q-3 -15 3 -8 Q-4 -2 -12 -10'],
];
/** @type {{ w: number, h: number, ink: Uint32Array } | undefined} */
let duckling;
/** The duck from the sign-in bathtub, in dots. @param {Dots} g @param {number} cx @param {number} cy its waterline */
function duck(g, cx, cy) {
  if (!duckling) {
    const canvas = document.createElement('canvas'), k = 0.62;
    canvas.width = 34;
    canvas.height = 26;
    const x = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    x.translate(17, 23);
    x.scale(k, k);
    for (const [fill, d] of DUCK) {
      x.fillStyle = /** @type {string} */ (fill);
      x.fill(new Path2D(d));
    }
    duckling = { w: 34, h: 26, ink: new Uint32Array(x.getImageData(0, 0, 34, 26).data.buffer) };
  }
  for (let y = 0; y < duckling.h; y++)
    for (let x = 0; x < duckling.w; x++) {
      const c = /** @type {number} */ (duckling.ink[y * duckling.w + x]);
      if (c >>> 24 > 130) g.set(cx - 17 + x, cy - 22 + y, (c | 0xff000000) >>> 0);
    }
}

/**
 * Day or night on a small card. The channel in use is whole; the other is
 * only dots until it is picked.
 * @param {boolean} night
 */
export function channelScene(night) {
  const g = new Dots(300, 124), el = g.canvas;
  let on = false, fresh = true, density = 0.2, before = 0, look = false;
  const draw = (/** @type {number} */ time) => {
    const host = el.parentElement, wide = host?.clientWidth ?? 0, tall = host?.clientHeight ?? 0;
    if (wide && (Math.ceil(wide / g.dot) !== g.w || Math.ceil(tall / g.dot) !== g.h)) g.resize(wide, tall);
    const aim = on ? 1 : look ? 0.55 : 0.2, step = clamp(time - before, 0, 0.3) * 2;
    before = time;
    density = still() ? aim : density < aim ? Math.min(aim, density + step) : Math.max(aim, density - step);
    g.clear();
    // On a phone the words take the whole width, so the picture sits below them.
    const small = g.w < 130, level = g.h * (small ? 0.77 : 0.64), steps = night ? NIGHT_SEA : SEA;
    const x0 = Math.round(g.w * 0.74), y0 = Math.round(g.h * (small ? 0.54 : night ? 0.3 : 0.36)), swim = g.w * (small ? 0.32 : 0.46);
    if (night) {
      aurora(g, time + 2, { x0: g.w * 0.1, base: 0.6 });
      stars(g, 34, time, 0, 0.6);
    } else {
      for (let y = 0; y < level; y++) for (let x = 0; x < g.w; x++) g.dither(x, y, SKY, 0.6 * (1 - Math.hypot((x - x0) / (g.w * 0.6), (y - y0) / (g.h * 0.7))));
    }
    g.hush(small ? g.w : night ? 86 : 64, small ? 23 : 30, small ? undefined : 44);
    if (night) moon(g, x0, y0, small ? 8 : 10);
    else sun(g, x0, y0, small ? 8 : 11, time);
    const top = (/** @type {number} */ x) => level + Math.sin(x * 0.09 + time * 1.4) * 1.6 + Math.sin(x * 0.21 - time) * 0.8;
    if (!night) duck(g, Math.round(swim), Math.round(top(swim)) + 1);
    for (let x = 0; x < g.w; x++) {
      const y1 = top(x);
      for (let y = Math.floor(y1); y < g.h; y++) g.set(x, y, shade(steps, 0.1 + ((y - y1) / (g.h - level)) * 0.62, x, y));
      g.set(x, y1, FOAM);
    }
    if (night) {
      plankton(g, small ? 8 : 16, time, top);
      glitter(g, x0, top(x0), 12, time);
    }
    if (density < 1) for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (threshold(x, y) > density) g.ink[y * g.w + x] = 0;
    g.show();
  };
  play(el, draw);
  return {
    el,
    /** @param {boolean} chosen */
    set(chosen) {
      on = chosen;
      // It opens as it stands, and only a change is played.
      if (fresh) density = on ? 1 : 0.2;
      fresh = false;
      if (still()) draw(10.1);
    },
    /** @param {boolean} pointed */
    look(pointed) {
      look = pointed;
    },
  };
}

// ---- What an update still has to do ------------------------------------------------

// ---- The star for the project --------------------------------------------------------

const GOLD = colors('#fff3c4 #ffdb6b #ffb840 #e88a24');
/** A star in a night sky: dots until the reader has given one, then solid gold. */
export function starScene() {
  const g = new Dots(300, 120), el = g.canvas;
  let given = false, filled = 0, before = 0, look = 0, aim = 0;
  const draw = (/** @type {number} */ time) => {
    const host = el.parentElement, wide = host?.clientWidth ?? 0, tall = host?.clientHeight ?? 0;
    if (!wide) return;
    if (Math.ceil(wide / g.dot) !== g.w || Math.ceil(tall / g.dot) !== g.h) g.resize(wide, tall);
    const step = clamp(time - before, 0, 0.3);
    before = time;
    filled = still() ? Number(given) : clamp(filled + (given ? step / 0.9 : -step));
    look = clamp(look + (aim ? step * 3 : -step * 3));
    g.clear();
    stars(g, Math.round(g.w / 9), time, 0, 1, { x0: g.w * 0.3 });
    const r = Math.min(g.h * 0.4, 30), cx = g.w - r - Math.min(26, g.w * 0.05), cy = g.h * 0.52;
    for (let y = -r * 3; y <= r * 3; y++)
      for (let x = -r * 3; x <= r * 3; x++) {
        const px = Math.floor(cx + x), py = Math.floor(cy + y), far = Math.hypot(x, y);
        if (inStar(x, y, r)) {
          const wave = 0.22 + 0.12 * Math.sin(time * 1.6 - y * 0.12) + look * 0.4;
          // It fills from the bottom up.
          const v = filled >= 1 ? 1 : (r - y) / (2 * r) < filled * 1.15 ? 1 : wave;
          if (v > threshold(px, py)) g.set(px, py, shade(GOLD, (x * 0.4 + y + r * 0.7) / (2 * r), px, py));
        } else if (filled > 0) g.dither(px, py, /** @type {number} */ (GOLD[1]), 0.4 * filled * clamp(1 - (far - r * 0.5) / (r * 1.8)) ** 2 * (0.7 + 0.3 * Math.sin(Math.atan2(y, x) * 10 + time)));
      }
    if (filled > 0.95) {
      const next = seeded(9);
      for (let k = 0; k < 7; k++) {
        const p = (time * 0.35 + next()) % 1, turn = next() * 6.28;
        const x = cx + Math.cos(turn) * r * (0.9 + p), y = cy + Math.sin(turn) * r * (0.9 + p), light = Math.sin(p * Math.PI);
        for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) g.set(x + /** @type {number} */ (i), y + /** @type {number} */ (j), /** @type {number} */ (GOLD[0]), light);
      }
    }
    g.show();
  };
  play(el, draw);
  return {
    el,
    /** @param {boolean} on */
    set(on) {
      given = on;
      if (still()) draw(10.1);
    },
    /** @param {boolean} on */
    look(on) {
      aim = Number(on);
    },
  };
}

// ---- Nothing here yet ------------------------------------------------------------------

/** Tubbie alone on calm water, behind the first thing to do. */
export function calmScene() {
  const el = document.createElement('div'), g = new Dots(1, 1), tubbie = mascot();
  el.className = 'calm-scene';
  el.setAttribute('aria-hidden', 'true');
  el.append(g.canvas, tubbie);
  let size = 0;
  play(el, (time) => {
    const wide = el.clientWidth, tall = el.clientHeight;
    if (!wide) return;
    if (Math.ceil(wide / g.dot) !== g.w || Math.ceil(tall / g.dot) !== g.h) {
      g.resize(wide, tall);
      size = Math.min(wide < 640 ? 170 : 260, wide * 0.44, tall * 0.62);
    }
    const left = wide < 640 ? (wide - size) / 2 : wide - size - Math.min(90, wide * 0.07), level = tall * (wide < 640 ? 0.88 : 0.82);
    g.clear();
    const cx = (left + size / 2) / g.dot, cy = (level - size * 0.4) / g.dot, reach = size / g.dot;
    for (let y = 0; y < g.h; y++) for (let x = Math.max(0, Math.floor(cx - reach * 1.3)); x < cx + reach * 1.3; x++) g.dither(x, y, SKY, 0.5 * (1 - Math.hypot(x - cx, (y - cy) * 1.1) / (reach * 1.25)));
    const top = (/** @type {number} */ x) => level / g.dot + Math.sin(x * 0.045 + time) * 2.4 + Math.sin(x * 0.12 - time * 0.7) * 1.2;
    for (let x = 0; x < g.w; x++) {
      const y0 = top(x);
      for (let y = Math.floor(y0); y < g.h; y++) g.set(x, y, shade(SEA, 0.12 + ((y - y0) / (g.h - level / g.dot)) * 0.62, x, y));
      g.set(x, y0, FOAM);
    }
    g.show();
    floatMascot(tubbie, size, time / 5, time % 6 > 1 && time % 6 < 1.15 ? 0.17 : 1);
    const above = level - size * AFLOAT;
    Object.assign(tubbie.style, { left: left + 'px', top: above + 'px', width: size + 'px' });
    let d = `${-size}px -80px,${size * 2}px -80px`;
    for (let i = 0; i <= 16; i++) {
      const x = size * (2 - (i / 16) * 3);
      d += `,${x.toFixed(1)}px ${((Math.floor(top((left + size - x) / g.dot)) + 1) * g.dot - above).toFixed(1)}px`;
    }
    tubbie.style.clipPath = `polygon(${d})`;
  });
  return el;
}
