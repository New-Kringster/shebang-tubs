// The sign-in screens' background: an aquarium on a dot matrix, like an LED
// board. The scene is drawn small (one pixel per dot) and shown as round
// dots, so shapes keep their outline at any size and edges fade dot by dot.
// Phones get finer dots (3 px, not 5) for the same scene, so it keeps its detail.
// The centrepiece is a sunken clawfoot tub, still running: its faucet drips,
// its water ripples, a rubber duck rides in it, bubbles rise from it, and
// Tubbie soaks in it in his sailor's cap and top, eyes closed, smiling. Around it,
// schools of fish keep formation and scatter from the pointer; a click in
// open water drops food they come to eat. One still frame for people who ask
// for less motion. The art is drawn for shebang tubs.

/** A look: [r, g, b, alpha]. */
const STYLES = {
  sand: [236, 230, 224, 0.22],
  weed: [128, 214, 172, 0.34],
  far: [236, 230, 224, 0.2],
  mid: [236, 230, 224, 0.36],
  near: [236, 230, 224, 0.56],
  bubble: [190, 222, 236, 0.5],
  surface: [190, 222, 236, 0.32],
  food: [255, 214, 120, 0.9],
  tub: [236, 230, 224, 0.7],
  tubFill: [236, 230, 224, 0.07],
  duck: [255, 214, 120, 0.92],
  beak: [255, 150, 70, 0.92],
  water: [190, 222, 236, 0.45],
  steam: [236, 230, 224, 0.16],
  tubbie: [255, 70, 50, 0.95],
  belly: [255, 120, 101, 0.95],
  cap: [244, 241, 236, 0.95],
  capShade: [217, 210, 200, 0.95],
  ribbon: [58, 134, 255, 0.95],
  collar: [44, 78, 160, 0.95],
};
/** @typedef {keyof typeof STYLES} Style */
/** @param {Style} s @param {number} [k] */
const color = (s, k = 1) => {
  const [r, g, b, a] = STYLES[s];
  return `rgba(${r}, ${g}, ${b}, ${a * k})`;
};

/** Fish sizes, in the simulation's character cells (a school's spacing comes from these). */
const FISH = [
  { len: 3, h: 2.6 },
  { len: 6, h: 3.8 },
  { len: 9, h: 5.2 },
];

// Tubbie, from the logo (its 64-unit drawing): his head, the line of his
// mouth, and the sailor's cap in its own units, placed on his head as on the icon.
const HEAD = new Path2D(
  'M0 64C0.6 50 3.6 36 9.6 26.5C15.2 18 22.6 11.5 31.6 9.4C39.6 7.6 46.6 9.6 50.2 14.6C51.2 16 51.8 17.4 53.4 17.4C55.8 17.1 58.4 16 60.4 15.8C62.4 15.6 63.4 17.2 62.9 18.6C62.6 19.4 62.2 19.9 61.6 20.2C62.8 20.8 63 22.4 61.8 23.3C59.2 25.2 54.8 26.6 50.6 28.4C45.4 30.8 41.6 34.6 39.6 40C38.2 44 38 49 38.4 53.6C38.8 57.6 39.6 61 40.4 64Z',
);
const BELLY = new Path2D('M44 21.6C46 23.4 49 23.4 52 22.8L61 21.2C58 24.6 52 27 47.6 29.6C43.2 32.4 40.2 36.4 39 41.6L38.2 64H24C28 50 34 36 44 21.6Z');
const MOUTH = new Path2D('M61.4 20.3C57.4 21 52.6 21.9 48.4 22.7C46.6 23 45.2 22.6 44.2 21.6');
// His sailor's top, as on the icon: a white front, the navy collar with a
// white stripe, and the neckerchief knotted under the collar's point. Only
// what clears the bathwater shows: collar, a strip of front, the knot.
const NECK = 'M-2 28.6C12 30.4 28 33.6 42 37.4';
const TOP = {
  front: new Path2D(`${NECK}C42.8 40 42.6 44 42.4 48.4C42.2 52.6 42.8 56.6 43.6 60L44 80L-6 80Z`),
  collar: new Path2D(`${NECK}L41.8 40.8C33.6 40 25.6 41 18.4 41.4L16.8 50L-2 51.6Z`),
  neck: new Path2D(NECK),
  stripe: new Path2D('M39 39.2C31.6 38.6 24.8 39.4 16 39.2'),
  knot: { x: 40.8, y: 41.6, turn: (14 * Math.PI) / 180 },
  tails: new Path2D('M39.8 42.8L36.6 51.2L39.8 50.8L41.4 43.8Z M41.4 43L45.4 50L42.4 51.2L40.2 43.8Z'),
};
const CAP = {
  at: { x: 39.4, y: 11.2, turn: (8 * Math.PI) / 180 },
  ribbons: [new Path2D('M-10.8 -3.2C-15 -5.6 -17.6 -1.6 -21 -2.6C-23.4 -3.3 -24.6 -5.4 -27.4 -4.8'), new Path2D('M-10.4 -0.6C-14.2 1.2 -16.6 4.4 -20 3.6C-22.4 3 -23.6 1.4 -26.2 2.4')],
  back: new Path2D('M-13.6 -6.8Q0 -12.6 13.6 -6.8Q0 -9.6 -13.6 -6.8Z'),
  crown: new Path2D('M-6.6 -8.6C-6.8 -12.2 -3.4 -13 0 -13C3.4 -13 6.8 -12.2 6.6 -8.6Z'),
  brim: new Path2D('M-10.2 0.9Q0 -2.6 10.2 0.9L13.6 -6.8Q0 -9.8 -13.6 -6.8Z'),
};

/** @param {number} a @param {number} b */
const rand = (a, b) => a + Math.random() * (b - a);
/** @template T @param {T[]} list @returns {T} */
const pick = (list) => /** @type {T} */ (list[Math.floor(Math.random() * list.length)]);
/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/**
 * Fills `canvas` (fixed, behind the page) with the aquarium until it leaves the document.
 * It rests while the canvas is `hidden`.
 * While `quiet()` says so it is only open water: no tub, no jellyfish, nothing to feed.
 * Returns a function that redraws it at once (after `quiet` changes, say).
 * @param {HTMLCanvasElement} canvas @param {() => boolean} [quiet]
 * @returns {() => void}
 */
export function aquarium(canvas, quiet = () => false) {
  // A beta build's Tubbie is blue with red ribbons, like its icon.
  if (document.documentElement.dataset.channel === 'beta') {
    STYLES.tubbie = [58, 134, 255, 0.95];
    STYLES.belly = [124, 176, 255, 0.95];
    STYLES.ribbon = [255, 70, 50, 0.95];
  }
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** The scene's unit, in CSS pixels: it is laid out and drawn in dots this size. */
  const DOT = 5;
  /** The board's own dots, in CSS pixels: finer on a phone, so the same scene shows more detail. */
  let dot = DOT;
  // The fish swim on a coarse grid of character-sized cells (their schooling
  // was tuned on it); everything is drawn on the dot grid.
  const CW = 8;
  const LINE = 16;
  /** The water's surface, in cells; air above it. */
  const SURFACE = 4;
  /** Cells to dots, across and down. */
  const DX = CW / DOT;
  const DY = LINE / DOT;

  const lo = document.createElement('canvas');
  const lx = /** @type {CanvasRenderingContext2D} */ (lo.getContext('2d', { willReadFrequently: true }));
  const glow = document.createElement('canvas');
  const gx = /** @type {CanvasRenderingContext2D} */ (glow.getContext('2d'));
  /** Each dot's own size, a touch bigger or smaller than its neighbours, fixed per layout. */
  let grain = new Float32Array(0);
  let dpr = 1;
  let cols = 0;
  let rows = 0;
  /** The scene's size, in DOT units. */
  let gw = 0;
  let gh = 0;
  /** The board's size, in its own dots. */
  let bw = 0;
  let bh = 0;
  /** @type {Float32Array} */
  let sand = new Float32Array(0);

  /** @typedef {{ x: number, y: number, vx: number, vy: number, ox: number, oy: number, phase: number }} Fish */
  /** A school swims in loose rows around a point that cruises across; each fish keeps its place, and regroups after a scare. */
  /** @type {{ x: number, y: number, dir: number, depth: number, cruise: number, kind: { len: number, h: number }, fish: Fish[] }[]} */
  let schools = [];
  /** @type {{ x: number, y: number, vy: number, age: number }[]} */
  let bubbles = [];
  /** @type {{ x: number, y: number, vx: number, rest: number }[]} */
  let food = [];
  /** @type {{ x: number, h: number, phase: number }[]} */
  let weeds = [];
  /** Drips from the faucet, in dots below its spout. @type {{ y: number, vy: number }[]} */
  let drips = [];
  /** The tub, in dots: its left edge, its rim and its scale (100 dots wide at 1). */
  const tub = { x: 0, rim: 0, k: 1 };
  const jelly = { x: 0, y: 0, phase: rand(0, 6) };
  /** @type {{ x: number, y: number, at: number } | undefined} */
  let pointer;
  let t = 0;

  /** The viewport without its scrollbar. */
  const viewW = () => document.documentElement.clientWidth || window.innerWidth;
  const viewH = () => document.documentElement.clientHeight || window.innerHeight;
  const top = () => SURFACE + 2; // where fish may swim from, in cells
  const floor = () => rows - 2; // above the sand, in cells
  /** Where the sand starts, in dots. */
  const bed = () => (floor() + 1) * DY;
  /** A point on the tub (its own units) in dots. @param {number} x @param {number} y */
  const onTub = (x, y) => ({ x: tub.x + x * tub.k, y: tub.rim + y * tub.k });

  function layout() {
    dpr = Math.max(1, Math.round(Math.min(window.devicePixelRatio || 1, 2)));
    canvas.width = Math.round(viewW() * dpr);
    canvas.height = Math.round(viewH() * dpr);
    cols = Math.ceil(viewW() / CW) + 1;
    rows = Math.floor(viewH() / LINE);
    gw = Math.ceil(viewW() / DOT);
    gh = Math.ceil(viewH() / DOT);
    dot = viewW() < 720 ? 3 : DOT;
    bw = Math.ceil(viewW() / dot);
    bh = Math.ceil(viewH() / dot);
    lo.width = bw;
    lo.height = bh;
    grain = Float32Array.from({ length: bw * bh }, () => rand(0.82, 1.18));
    sand = Float32Array.from({ length: gw * 3 }, (_, i) => (Math.random() < (i < gw ? 0.35 : 0.6) ? rand(0.4, 1) : 0));

    tub.k = clamp((gw * 0.82) / 100, 0.55, 1.15);
    tub.x = Math.round((gw - 100 * tub.k) / 2);
    tub.rim = bed() - 27 * tub.k;
    const tubFrom = tub.x / DX;
    const tubTo = (tub.x + 100 * tub.k) / DX;
    weeds = [];
    for (let x = Math.round(rand(2, 8)); x < cols - 2; x += Math.round(rand(8, 22))) {
      if (x > tubFrom - 3 && x < tubTo + 1) continue;
      weeds.push({ x, h: Math.round(rand(3, Math.min(9, rows / 6))), phase: rand(0, 6) });
    }
    // Two strands growing up beside the tub.
    weeds.push({ x: tubFrom - 2, h: 6, phase: 1 }, { x: tubTo + 1, h: 4, phase: 2.4 });
    const want = Math.max(2, Math.min(6, Math.round((cols * rows) / 1500)));
    while (schools.length < want) schools.push(newSchool(true));
    schools.length = want;
    jelly.x = Math.round(cols * 0.16);
    jelly.y = Math.round(rows * 0.45);
  }

  /** @param {boolean} anywhere start somewhere in the water instead of off an edge */
  function newSchool(anywhere) {
    const dir = Math.random() < 0.5 ? 1 : -1;
    const depth = Math.floor(rand(0, 3));
    const kind = pick(FISH);
    const big = kind.len > 6;
    const y = Math.round(rand(top() + 2, floor() - 9));
    const x = anywhere ? rand(0, cols) : dir > 0 ? -rand(14, 30) : cols + rand(14, 30);
    const n = big ? Math.round(rand(3, 5)) : Math.round(rand(4, 10));
    const gap = kind.len + 3;
    const fish = Array.from({ length: n }, (_, i) => {
      const row = i % 3;
      const rank = Math.floor(i / 3);
      const ox = -dir * (rank * gap + (row === 1 ? gap / 2 : 0)) + rand(-0.6, 0.6) + (dir * (Math.ceil(n / 3) * gap)) / 2;
      const oy = (row - 1) * 2;
      return { x: x + ox, y: y + oy, vx: dir * 4, vy: 0, ox, oy, phase: rand(0, 6) };
    });
    return { x, y, dir, depth, cruise: rand(3.5, 6) * (depth === 0 ? 0.7 : 1), kind, fish };
  }

  /** @param {number} dt */
  function step(dt) {
    t += dt;
    const pointerOn = pointer && performance.now() - pointer.at < 4000 ? pointer : undefined;

    for (let si = 0; si < schools.length; si++) {
      const sc = /** @type {(typeof schools)[number]} */ (schools[si]);
      const len = sc.kind.len;
      const slow = sc.depth === 0 ? 0.75 : 1;
      sc.x += sc.dir * sc.cruise * slow * dt;
      for (const f of sc.fish) {
        const tx = sc.x + f.ox;
        // Fish hold their depth: each keeps to its own row, and only a scare or food moves it off.
        const ty = sc.y + f.oy;
        let ax = (tx - f.x) * 2.2 - (f.vx - sc.dir * sc.cruise * slow) * 1.6;
        let ay = (ty - f.y) * 2.6 - f.vy * 2.2;
        for (const g of sc.fish) {
          if (g === f || Math.abs(f.y - g.y) > 1) continue;
          const dx = f.x - g.x;
          if (Math.abs(dx) < len + 1) ax += Math.sign(dx || 1) * (len + 1 - Math.abs(dx)) * 3;
        }
        /** @param {{ x: number, y: number }} p @param {number} r @param {number} k */
        const flee = (p, r, k) => {
          const dx = f.x - p.x;
          const dy = (f.y - p.y) * 2;
          const dist = Math.hypot(dx, dy) || 0.01;
          if (dist > r) return;
          ax += (dx / dist) * (r - dist) * k;
          ay += (dy / dist) * (r - dist) * k * 0.6;
        };
        if (pointerOn) flee(pointerOn, 10, 4);
        let best;
        let bestD = 24;
        for (const fd of food) {
          const dist = Math.hypot(fd.x - f.x, (fd.y - f.y) * 2);
          if (dist < bestD) {
            bestD = dist;
            best = fd;
          }
        }
        if (best) {
          ax += ((best.x - f.x) / bestD) * 26;
          ay += ((best.y - f.y) / bestD) * 14;
          if (bestD < 1.4) {
            food.splice(food.indexOf(best), 1);
            bubbles.push({ x: f.x, y: f.y - 1, vy: -rand(2, 3), age: 0 });
          }
        }
        if (f.y < top()) ay += (top() - f.y) * 6;
        if (f.y > floor() - 2) ay -= (f.y - floor() + 2) * 6;
        f.vx += ax * dt;
        f.vy += ay * dt;
        const max = best || pointerOn ? 16 : 12;
        const sp = Math.hypot(f.vx, f.vy);
        if (sp > max) {
          f.vx *= max / sp;
          f.vy *= max / sp;
        }
        f.x += f.vx * dt;
        f.y += f.vy * dt;
      }
      if (sc.fish.every((f) => f.x < -12 || f.x > cols + 12) && (sc.x < -20 || sc.x > cols + 20)) schools[si] = newSchool(false);
      if (Math.random() < dt * 0.22) {
        const f = pick(sc.fish);
        bubbles.push({ x: f.x + (f.vx > 0 ? len : 0), y: f.y, vy: -rand(1.6, 2.6), age: 0 });
      }
    }

    // The tub: its faucet drips, and the water lets off bubbles.
    const calm = quiet();
    const spout = onTub(24, -5.4);
    const fall = tub.rim + 2 * tub.k - spout.y;
    if (!calm && Math.random() < dt * 0.7) drips.push({ y: 0, vy: 0 });
    for (const dr of drips) {
      dr.vy += 60 * dt;
      dr.y += dr.vy * dt;
    }
    if (drips.some((dr) => dr.y > fall)) bubbles.push({ x: spout.x / DX + rand(-0.5, 0.5), y: tub.rim / DY - 0.5, vy: -rand(1.6, 2.4), age: 0 });
    drips = drips.filter((dr) => dr.y <= fall);
    // The centrepiece breathes: a steady stream of bubbles from the bath.
    if (!calm && Math.random() < dt * 1.6) bubbles.push({ x: (tub.x + rand(8, 92) * tub.k) / DX, y: tub.rim / DY - 0.5, vy: -rand(1.4, 2.6), age: 0 });
    if (!calm && Math.random() < dt * 0.35) bubbles.push({ x: jelly.x + 4, y: jelly.y - 1, vy: -rand(1.2, 2), age: 0 });
    for (const b of bubbles) {
      b.y += b.vy * dt;
      b.x += Math.sin(t * 2 + b.y) * 0.5 * dt;
      b.age += dt;
    }
    bubbles = bubbles.filter((b) => b.y > SURFACE + 0.5).slice(-180);

    for (const fd of food) {
      if (fd.y < floor() - 0.5) {
        fd.y += 1.6 * dt;
        fd.x += (Math.sin(t * 1.7 + fd.vx * 9) * 0.6 + fd.vx) * dt;
      } else fd.rest += dt;
    }
    food = food.filter((fd) => fd.rest < 5);

    jelly.y = clamp(jelly.y + Math.sin(t * 0.35 + jelly.phase) * 0.5 * dt, top() + 2, floor() - 10);
    jelly.x += Math.cos(t * 0.2 + jelly.phase) * 0.35 * dt;
  }

  // ---- drawing, one pixel per dot ----
  /** Clears a shape, so what is drawn there hides what swims behind. @param {() => void} shape */
  function hide(shape) {
    lx.save();
    lx.globalCompositeOperation = 'destination-out';
    lx.fillStyle = '#000';
    lx.strokeStyle = '#000';
    shape();
    lx.restore();
  }

  function scenery() {
    // Behind the dashboard's pages: open water only, so nothing crosses a heading or the page's own sea bed.
    if (quiet()) return;
    const sy = SURFACE * DY;
    lx.strokeStyle = color('surface');
    lx.lineWidth = 1;
    lx.beginPath();
    for (let x = 0; x <= gw; x += 1) {
      const y = sy + Math.sin(x * 0.12 + t * 1.2) * 0.9 + 0.6 * Math.sin(x * 0.045 - t * 0.7);
      if (x === 0) lx.moveTo(x, y);
      else lx.lineTo(x, y);
    }
    lx.stroke();
    lx.strokeStyle = color('weed');
    lx.lineWidth = 1.2;
    lx.lineCap = 'round';
    for (const w of weeds) {
      const h = w.h * DY;
      const x0 = w.x * DX;
      lx.beginPath();
      lx.moveTo(x0, bed());
      for (let i = 1; i <= h; i++) lx.lineTo(x0 + Math.sin(t * 0.9 + w.phase + i * 0.16) * 1.6 * (i / h) + Math.sin(i * 0.5) * 0.6, bed() - i);
      lx.stroke();
    }
    const by = Math.floor(bed());
    for (let r = 0; r < 3; r++) {
      for (let x = 0; x < gw; x++) {
        const v = sand[r * gw + x] ?? 0;
        if (!v) continue;
        lx.fillStyle = color('sand', v);
        lx.fillRect(x, by + r, 1, 1);
      }
    }
  }

  /** A fish, nose first in its direction. @param {Fish} f @param {{ len: number, h: number }} kind @param {Style} style */
  function drawFish(f, kind, style) {
    const dir = f.vx >= 0 ? 1 : -1;
    const len = kind.len * DX;
    const cx = (f.x + kind.len / 2) * DX;
    const cy = (f.y + 0.5) * DY;
    const rx = len * 0.36;
    const ry = kind.h / 2;
    const wag = Math.sin(t * 9 + f.phase) * ry * 0.35;
    const back = cx - dir * rx * 0.85;
    lx.fillStyle = color(style);
    lx.beginPath();
    lx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    lx.moveTo(back, cy);
    lx.lineTo(back - dir * len * 0.3, cy - ry * 0.95 + wag);
    lx.lineTo(back - dir * len * 0.3, cy + ry * 0.95 + wag);
    lx.closePath();
    lx.fill();
    if (kind.len > 3) hide(() => lx.fillRect(Math.round(cx + dir * rx * 0.5), Math.round(cy - ry * 0.35), 1, 1));
  }

  function drawJelly() {
    const cx = (jelly.x + 4) * DX;
    const cy = jelly.y * DY + 4;
    const pulse = 1 + Math.sin(t * 2.2 + jelly.phase) * 0.08;
    const rx = 6.5 * pulse;
    const ry = 5 / pulse;
    const dome = () => {
      lx.beginPath();
      lx.ellipse(cx, cy, rx, ry, 0, Math.PI, 0);
      lx.closePath();
    };
    hide(() => (dome(), lx.fill()));
    lx.fillStyle = color('mid', 0.55);
    dome();
    lx.fill();
    lx.strokeStyle = color('mid');
    lx.lineWidth = 1;
    lx.stroke();
    lx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const x0 = cx - rx * 0.6 + i * ((rx * 1.2) / 3);
      lx.beginPath();
      lx.moveTo(x0, cy + 0.5);
      for (let j = 1; j <= 11; j++) lx.lineTo(x0 + Math.sin(t * 2 + i + j * 0.55 + jelly.phase) * 1.1, cy + 0.5 + j);
      lx.stroke();
    }
  }

  /** Tubbie, up to his chin in the bath: cap on, eyes shut, smiling. Clipped at the rim, which he sits behind. */
  function drawTubbie() {
    const s = 0.64;
    // His head's own units: the rim cuts across his chest (y 47 on the logo), so his collar clears the water.
    const at = onTub(31, 0);
    const bob = Math.sin(t * 0.9) * 0.4;
    lx.save();
    lx.beginPath();
    lx.rect(0, 0, gw, tub.rim - 1.5 * tub.k);
    lx.clip();
    lx.translate(at.x, at.y + bob - 47 * s * tub.k);
    lx.scale(s * tub.k, s * tub.k);
    // Leaning back against the tub, snout up, the way you sink into a bath.
    lx.translate(30, 46);
    lx.rotate(-0.3 + Math.sin(t * 0.5) * 0.02);
    lx.translate(-30, -46);
    hide(() => lx.fill(HEAD));
    lx.fillStyle = color('tubbie');
    lx.fill(HEAD);
    lx.fillStyle = color('belly');
    lx.save();
    lx.clip(HEAD);
    lx.fill(BELLY);
    lx.restore();
    drawTop();
    // Eyes shut, content: a soft downturned lid instead of the eye; and the smile along his beak.
    hide(() => {
      lx.lineCap = 'round';
      lx.lineWidth = 2.8;
      lx.beginPath();
      lx.arc(37.8, 16.2, 2.8, 0.12 * Math.PI, 0.88 * Math.PI);
      lx.stroke();
      lx.lineWidth = 2.4;
      lx.stroke(MOUTH);
    });
    // The cap, tipped toward his snout, ribbons trailing back.
    lx.translate(CAP.at.x, CAP.at.y);
    lx.rotate(CAP.at.turn);
    lx.lineCap = 'butt';
    lx.lineWidth = 3;
    lx.strokeStyle = color('ribbon');
    for (const r of CAP.ribbons) lx.stroke(r);
    lx.fillStyle = color('capShade');
    lx.fill(CAP.back);
    hide(() => lx.fill(CAP.crown));
    lx.fillStyle = color('cap');
    lx.fill(CAP.crown);
    hide(() => {
      lx.fill(CAP.brim);
      lx.lineWidth = 2.2;
      lx.stroke(CAP.brim);
    });
    lx.fillStyle = color('cap');
    lx.fill(CAP.brim);
    lx.restore();
  }

  /** Tubbie's sailor's top, in his head's units (drawTubbie has them set up). */
  function drawTop() {
    // The top keeps to his outline (his back shows here, unlike on the icon); only the neckerchief sits proud of it.
    lx.save();
    lx.clip(HEAD);
    hide(() => lx.fill(TOP.front));
    lx.fillStyle = color('cap');
    lx.fill(TOP.front);
    lx.restore();
    // The neckerchief in his ribbons' colour: its tails hanging to the water, the knot over them, the collar's point over that.
    hide(() => {
      lx.lineWidth = 2;
      lx.lineJoin = 'round';
      lx.fill(TOP.tails);
      lx.stroke(TOP.tails);
    });
    lx.fillStyle = color('ribbon');
    lx.fill(TOP.tails);
    lx.save();
    lx.translate(TOP.knot.x, TOP.knot.y);
    lx.rotate(TOP.knot.turn);
    hide(() => lx.fillRect(-3.4, -2.8, 6.8, 5.6));
    lx.fillStyle = color('ribbon');
    lx.fillRect(-2.4, -1.8, 4.8, 3.8);
    lx.restore();
    // A dark seam where his neck meets the collar, then the collar and its stripe.
    lx.save();
    lx.clip(HEAD);
    hide(() => {
      lx.fill(TOP.collar);
      lx.lineWidth = 2;
      lx.stroke(TOP.neck);
      lx.stroke(TOP.collar);
    });
    lx.fillStyle = color('collar');
    lx.fill(TOP.collar);
    lx.lineCap = 'round';
    lx.lineWidth = 1.6;
    lx.strokeStyle = color('cap');
    lx.stroke(TOP.stripe);
    lx.restore();
  }

  /** The duck, riding the water at the far end, facing Tubbie. */
  function drawDuck() {
    const bob = Math.sin(t * 1.6) > 0.4 ? -1 : 0;
    const k = tub.k;
    const b = onTub(82, -4 + bob / k);
    const duck = () => {
      lx.beginPath();
      lx.ellipse(b.x, b.y, 6 * k, 3 * k, 0, 0, Math.PI * 2);
      lx.moveTo(b.x - 2 * k + 2.6 * k, b.y - 5 * k);
      lx.arc(b.x - 2 * k, b.y - 5 * k, 2.6 * k, 0, Math.PI * 2);
    };
    hide(() => (duck(), lx.fill()));
    lx.fillStyle = color('duck');
    duck();
    lx.fill();
    // Its tail, up behind.
    lx.beginPath();
    lx.moveTo(b.x + 5 * k, b.y - 1 * k);
    lx.lineTo(b.x + 8 * k, b.y - 4 * k);
    lx.lineTo(b.x + 6.5 * k, b.y + 0.5 * k);
    lx.fill();
    lx.fillStyle = color('beak');
    lx.beginPath();
    lx.moveTo(b.x - 4.4 * k, b.y - 5.6 * k);
    lx.lineTo(b.x - 7.6 * k, b.y - 4.6 * k);
    lx.lineTo(b.x - 4.4 * k, b.y - 3.8 * k);
    lx.fill();
    hide(() => lx.fillRect(Math.round(b.x - 2.6 * k), Math.round(b.y - 6 * k), 1, 1));
  }

  /** The tub, solid, so fish pass behind it. */
  function drawTub() {
    const k = tub.k;
    lx.save();
    lx.translate(tub.x, tub.rim);
    lx.scale(k, k);
    const bowl = new Path2D('M5 1C5.5 13 13 21.5 25 21.5L75 21.5C87 21.5 94.5 13 95 1Z');
    const rim = new Path2D('M2.5 -1.6H97.5A1.6 1.6 0 0 1 97.5 1.6H2.5A1.6 1.6 0 0 1 2.5 -1.6Z');
    const foot = (/** @type {number} */ x, /** @type {number} */ d) => {
      const p = new Path2D();
      p.moveTo(x - 2.5 * d, 19);
      p.quadraticCurveTo(x - 1 * d, 24, x - 3.5 * d, 25.5);
      p.lineTo(x + 2.5 * d, 25.5);
      p.quadraticCurveTo(x + 2.5 * d, 22, x + 3 * d, 19.5);
      p.closePath();
      return p;
    };
    const feet = [foot(22, 1), foot(78, -1)];
    hide(() => {
      lx.fill(bowl);
      lx.fill(rim);
      for (const f of feet) lx.fill(f);
    });
    lx.fillStyle = color('tubFill');
    lx.fill(bowl);
    lx.strokeStyle = color('tub');
    lx.lineWidth = 1.3 / k;
    lx.stroke(bowl);
    lx.fillStyle = color('tub');
    for (const f of feet) lx.fill(f);
    // The water inside, rippling under the rim.
    lx.strokeStyle = color('water');
    lx.lineWidth = 1 / k;
    lx.beginPath();
    for (let x = 8; x <= 92; x += 1) {
      const y = 4.5 + Math.sin(x * 0.45 + t * 2.4) * 0.8;
      if (x === 8) lx.moveTo(x, y);
      else lx.lineTo(x, y);
    }
    lx.stroke();
    // The faucet: a short, stout gooseneck up from the rim at the near end,
    // with a cross handle on its riser and a flared spout the drips fall from.
    const pipe = new Path2D('M11 -1V-8Q11 -13.5 16.5 -13.5H18.5Q24 -13.5 24 -8.5V-7.5');
    const spoutEnd = new Path2D('M21.2 -8.6H26.8L27.6 -5.6H20.4Z');
    const handle = new Path2D('M6 -6.2H16V-3.8H6Z M5.2 -7.4A1.6 1.6 0 1 1 5.2 -4.2A1.6 1.6 0 1 1 5.2 -7.4Z M16.8 -7.4A1.6 1.6 0 1 1 16.8 -4.2A1.6 1.6 0 1 1 16.8 -7.4Z');
    const base = new Path2D('M8 -1.4H14V0H8Z');
    hide(() => {
      lx.lineWidth = 6;
      lx.stroke(pipe);
      lx.fill(spoutEnd);
      lx.fill(handle);
    });
    lx.strokeStyle = color('tub');
    lx.lineWidth = 3.8;
    lx.lineCap = 'butt';
    lx.stroke(pipe);
    lx.fillStyle = color('tub');
    lx.fill(spoutEnd);
    lx.fill(handle);
    lx.fill(base);
    lx.restore();
    drawTubbie();
    // The rim over him, then the duck, then the drips.
    lx.save();
    lx.translate(tub.x, tub.rim);
    lx.scale(k, k);
    lx.fillStyle = color('tub');
    lx.fill(rim);
    lx.restore();
    drawDuck();
    const spout = onTub(24, -5.4);
    lx.fillStyle = color('water');
    for (const dr of drips) lx.fillRect(Math.round(spout.x), Math.round(spout.y + dr.y), 1, 1);
  }

  function paint() {
    if (!gw) return;
    // The scene is drawn in DOT units onto the board's finer grid, when it has one.
    lx.setTransform(1, 0, 0, 1, 0, 0);
    lx.clearRect(0, 0, bw, bh);
    lx.setTransform(DOT / dot, 0, 0, DOT / dot, 0, 0);
    scenery();
    /** @param {number} depth */
    const fishAt = (depth) => {
      const style = depth === 0 ? 'far' : depth === 1 ? 'mid' : 'near';
      for (const sc of schools) {
        if (sc.depth !== depth) continue;
        for (const f of sc.fish) drawFish(f, sc.kind, style);
      }
    };
    fishAt(0);
    for (const b of bubbles) {
      const x = b.x * DX;
      const y = b.y * DY;
      if (b.age < 0.9) {
        lx.fillStyle = color('bubble');
        lx.fillRect(Math.round(x), Math.round(y), 1, 1);
      } else {
        lx.strokeStyle = color('bubble');
        lx.lineWidth = 0.8;
        lx.beginPath();
        lx.arc(x, y, 1.4, 0, Math.PI * 2);
        lx.stroke();
      }
    }
    fishAt(1);
    if (!quiet()) drawJelly();
    fishAt(2);
    if (!quiet()) drawTub();
    lx.fillStyle = color('food');
    for (const fd of food) lx.fillRect(Math.round(fd.x * DX), Math.round(fd.y * DY), 1, 1);

    // Onto the board: each pixel becomes one round dot, bigger the brighter
    // it is (faint water and fading edges in small dots, Tubbie and the tub in
    // big ones), each with a little size of its own. Dots of one colour and
    // brightness go in one path, so a frame is a few dozen fills.
    const px = lx.getImageData(0, 0, bw, bh).data;
    /** @type {Map<number, Path2D>} */
    const groups = new Map();
    for (let i = 0, n = bw * bh; i < n; i++) {
      const a = px[i * 4 + 3] ?? 0;
      if (a < 10) continue;
      const level = Math.min(7, a >> 5);
      const key = (((px[i * 4] ?? 0) >> 4) << 15) | (((px[i * 4 + 1] ?? 0) >> 4) << 11) | (((px[i * 4 + 2] ?? 0) >> 4) << 7) | level;
      let path = groups.get(key);
      if (!path) groups.set(key, (path = new Path2D()));
      const r = dot * (0.17 + 0.27 * Math.sqrt((level + 1) / 8)) * (grain[i] ?? 1);
      const cx = (i % bw) * dot + dot / 2;
      const cy = Math.floor(i / bw) * dot + dot / 2;
      path.moveTo(cx + r, cy);
      path.arc(cx, cy, r, 0, Math.PI * 2);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, bw * dot, bh * dot);
    for (const [key, path] of groups) {
      const level = key & 7;
      ctx.fillStyle = `rgba(${((key >> 15) & 15) * 17}, ${((key >> 11) & 15) * 17}, ${((key >> 7) & 15) * 17}, ${Math.min(1, ((level + 1) / 8) * 1.15)})`;
      ctx.fill(path);
    }
    // Bloom: the same small drawing, shrunk and stretched back over the board. The
    // stretch is what blurs it, so a frame costs two copies rather than a filter.
    glow.width = Math.ceil(bw / 3);
    glow.height = Math.ceil(bh / 3);
    gx.drawImage(lo, 0, 0, glow.width, glow.height);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.5;
    ctx.drawImage(glow, 0, 0, bw * dot, bh * dot);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  layout();
  // Let the scene settle before the first frame, so it starts mid-swim.
  for (let i = 0; i < 40; i++) step(0.05);
  paint();

  const onResize = () => {
    layout();
    paint();
  };
  /** @param {PointerEvent} e */
  const onMove = (e) => {
    pointer = { x: e.clientX / CW, y: e.clientY / LINE, at: performance.now() };
  };
  /** Food, dropped where someone clicks open water (not the form). @param {PointerEvent} e */
  const onDown = (e) => {
    if (canvas.hidden || quiet()) return;
    if (e.target instanceof Element && e.target.closest('button, a, input, label, select, textarea, dialog, .auth')) return;
    const x = e.clientX / CW;
    const y = e.clientY / LINE;
    if (y < top() || y > floor()) return;
    for (let i = 0; i < 5; i++) food.push({ x: x + rand(-2, 2), y: y + rand(-0.5, 0.5), vx: rand(-0.4, 0.4), rest: 0 });
    food = food.slice(-40);
  };
  addEventListener('resize', onResize);
  if (still) {
    new MutationObserver((_, obs) => {
      if (canvas.isConnected) return;
      removeEventListener('resize', onResize);
      obs.disconnect();
    }).observe(document.body, { childList: true, subtree: true });
    return paint;
  }
  addEventListener('pointermove', onMove, { passive: true });
  addEventListener('pointerdown', onDown, { passive: true });

  let last = performance.now();
  let drawn = 0;
  const frame = (/** @type {number} */ now) => {
    if (!canvas.isConnected) {
      removeEventListener('resize', onResize);
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerdown', onDown);
      return;
    }
    requestAnimationFrame(frame);
    const passed = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (canvas.hidden) return; // switched off in Settings
    step(passed);
    // An LED board's pace: the dots redraw fifteen times a second.
    if (now - drawn > 1000 / 15) {
      drawn = now;
      paint();
    }
  };
  requestAnimationFrame(frame);
  return paint;
}
