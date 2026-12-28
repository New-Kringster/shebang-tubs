// Where a tub's visitors are, as a globe to turn or a flat map. Countries they
// came from are solid, brighter for more of them; the rest of the land is dots.
import { clamp, color, colors, Dots, play, shade, still, threshold } from './dots.js';
import { PLACES, RUNS } from './land.js';

const COLS = 360, ROWS = 144, TOP = 84, RAD = Math.PI / 180;
const LAND = color('#9aa3ae'), RIM = color('#59616b'), HEAT = colors('#5e211a #a83c2e #ff745d #ffd0c6'), WHITE = color('#ffffff');

/** Each square's country, as its place in this list; 0 is the sea. */
const codes = ['-'];
const cells = new Uint8Array(COLS * ROWS);
/** @type {Map<string, { lat: number, lon: number, size: number }>} */
export const places = new Map();
{
  /** @type {Map<string, number>} */
  const index = new Map([['-', 0]]), size = new Map();
  let at = 0;
  for (const [, code = '-', n] of RUNS.matchAll(/([A-Z]{2}|-)(\d+)/g)) {
    if (!index.has(code)) index.set(code, codes.push(code) - 1);
    cells.fill(/** @type {number} */ (index.get(code)), at, (at += Number(n)));
    size.set(code, (size.get(code) ?? 0) + Number(n));
  }
  for (const [, code = '', lat, lon] of PLACES.matchAll(/([A-Z]{2})(-?\d+),(-?\d+)/g)) places.set(code, { lat: Number(lat), lon: Number(lon), size: size.get(code) ?? 0 });
}
const wrap = (/** @type {number} */ lon) => ((lon + 180) % 360 + 360) % 360 - 180;
const cell = (/** @type {number} */ lat, /** @type {number} */ lon) => {
  const row = Math.floor(TOP - lat);
  return row < 0 || row >= ROWS ? 0 : /** @type {number} */ (cells[row * COLS + Math.floor(wrap(lon) + 180) % COLS]);
};
/** The country at a point, or none at sea. @param {number} lat @param {number} lon */
export const countryAt = (lat, lon) => codes[cell(lat, lon)]?.replace('-', '') ?? '';

// Both pictures are one sheet. Rolled up (`roll` 1) it is a globe seen from
// afar; as `roll` goes to 0 it opens and flattens into the map. Distances are in
// radians of the sheet, x to the right and y down, with `view` in the middle.

/** What is under a point of the sheet. @param {number} x @param {number} y @param {{ lat: number, lon: number }} view @param {number} [roll] */
export function globePoint(x, y, view, roll = 1) {
  x *= roll;
  y *= roll;
  const z2 = 1 - x * x - y * y;
  if (z2 < 0) return null;
  const z = Math.sqrt(z2), s = Math.sin(view.lat * roll * RAD), c = Math.cos(view.lat * roll * RAD);
  const lat = Math.asin(clamp(z * s - y * c, -1, 1)) / RAD / roll, by = Math.atan2(x, z * c + y * s) / RAD / roll;
  return Math.abs(lat) > 90.001 || Math.abs(by) > 180.001 ? null : { lat, lon: wrap(view.lon + by), z };
}
/** Where a place stands on it; `z` is below 0 round the back. @param {number} lat @param {number} lon @param {{ lat: number, lon: number }} view @param {number} [roll] */
export function onGlobe(lat, lon, view, roll = 1) {
  const a = lat * roll * RAD, b = wrap(lon - view.lon) * roll * RAD, s = Math.sin(view.lat * roll * RAD), c = Math.cos(view.lat * roll * RAD);
  return { x: (Math.cos(a) * Math.sin(b)) / roll, y: -(Math.sin(a) * c - Math.cos(a) * s * Math.cos(b)) / roll, z: Math.sin(a) * s + Math.cos(a) * c * Math.cos(b) };
}

/**
 * The picture. `point` is called with the country under the pointer, and where in the picture.
 * @param {(code: string, x: number, y: number) => void} point
 */
export function worldPicture(point) {
  const g = new Dots(300, 280);
  const el = document.createElement('div');
  el.className = 'world';
  el.append(g.canvas);
  /** @type {Map<string, number>} */
  let share = new Map();
  let heat = new Float32Array(codes.length), flat = false, open = 0, before = 0, picked = '', held = false, over = false;
  const view = { lat: 12, lon: 0 };
  /** Where it is turning to; it sways there until someone turns it by hand. @type {{ lat: number, lon: number } | null} */
  let home = null;
  let sway = true, rolling = 0;

  /** How the sheet lies now: its middle, how far it is rolled, and the dots to a radian of it. */
  const lie = () => {
    const e = open * open * (3 - 2 * open), roll = Math.max(1e-3, 1 - e), globe = Math.min(g.w, g.h) / 2 - 1, map = Math.min(g.w / COLS, g.h / ROWS) / RAD;
    // Half open it is at its widest, and still has to fit.
    const half = roll > 0.5 ? 1 / roll : Math.sin(Math.PI * roll) / roll;
    return { x: g.w / 2 - 0.5, y: g.h / 2 - 0.5, e, roll, r: Math.min(globe + (map - globe) * e, g.w / 2 / half), view: { lat: view.lat + (TOP - ROWS / 2 - view.lat) * e, lon: view.lon * (1 - e) } };
  };
  /** @param {number} x @param {number} y in dots @param {ReturnType<typeof lie>} m */
  const under = (x, y, m) => globePoint((x - m.x) / m.r, (y - m.y) / m.r, m.view, m.roll);
  /** @param {number} lat @param {number} lon @param {ReturnType<typeof lie>} m */
  const spot = (lat, lon, m) => {
    const p = onGlobe(lat, lon, m.view, m.roll);
    return { x: m.x + p.x * m.r, y: m.y + p.y * m.r, z: p.z };
  };
  /** Too few squares to be found on its own. @param {string} code */
  const small = (code) => (places.get(code)?.size ?? 0) < 14;

  const draw = (/** @type {number} */ time) => {
    const wide = el.clientWidth, tall = el.clientHeight;
    if (!wide || !tall) return;
    if (Math.ceil(wide / g.dot) !== g.w || Math.ceil(tall / g.dot) !== g.h) g.resize(wide, tall);
    const gone = clamp(time - before, 0, 0.3);
    before = time;
    if (home && !held && !over) {
      const by = still() ? 1 : 1 - Math.exp(-gone * 5), to = home.lon + (sway && !still() ? Math.sin(time * 0.22) * 14 : 0);
      view.lat += (home.lat - view.lat) * by;
      view.lon = wrap(view.lon + wrap(to - view.lon) * by);
    }
    const m = lie();
    g.clear();
    for (let y = 0; y < g.h; y++)
      for (let x = 0; x < g.w; x++) {
        const p = under(x, y, m);
        if (!p) continue;
        const what = cell(p.lat, p.lon), light = 1 - 0.65 * (1 - p.z) * (1 - m.e);
        if (!what) {
          g.dither(x, y, RIM, (0.03 + 0.5 * (1 - p.z) ** 3) * (1 - m.e));
          continue;
        }
        const hot = /** @type {number} */ (heat[what]), lit = picked && codes[what] === picked;
        if (hot) g.set(x, y, shade(HEAT, clamp(lit ? 1 : hot * light), x, y));
        else g.dither(x, y, LAND, lit ? 0.9 : 0.44 * light);
      }
    // A place as small as Singapore gets a ring, so it is not lost.
    for (const [code] of share) {
      const at = places.get(code);
      if (!at || !(small(code) || code === picked)) continue;
      const p = spot(at.lat, at.lon, m);
      if (p.z < 0.12) continue;
      const beat = still() ? 0.5 : (time * 0.5 + at.lon / 90 + 4) % 1, r = 2.5 + beat * 6;
      const c = shade(HEAT, code === picked ? 1 : 0.75, 0, 0);
      if (small(code)) {
        g.disc(p.x, p.y, 2.9, color('#000000'));
        g.disc(p.x, p.y, 1.9, code === picked ? WHITE : c);
      }
      for (let y = Math.floor(p.y - r - 1); y <= p.y + r + 1; y++)
        for (let x = Math.floor(p.x - r - 1); x <= p.x + r + 1; x++) if (Math.abs(Math.hypot(x - p.x, y - p.y) - r) < 0.6) g.dither(x, y, c, 1.05 - beat);
    }
    g.show();
  };
  play(el, draw, 15);

  /** Opens the globe into the map, or rolls it up again, from wherever it is. */
  const unroll = () => {
    cancelAnimationFrame(rolling);
    const aim = flat ? 1 : 0;
    if (still() || !el.isConnected) return void ((open = aim), draw(before));
    let last = performance.now();
    const step = (/** @type {number} */ now) => {
      open = clamp(open + (Math.sign(aim - open) * Math.max(0, now - last)) / 1100);
      last = now;
      draw(before);
      if (open !== aim && el.isConnected) rolling = requestAnimationFrame(step);
    };
    rolling = requestAnimationFrame(step);
  };

  /** @param {PointerEvent} e */
  const at = (e) => {
    const box = g.canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    return { x, y, code: near(x / g.dot, y / g.dot) };
  };
  /** The visitors' country nearest a point, if it is a small one, else whatever is there. @param {number} x @param {number} y in dots */
  const near = (x, y) => {
    const m = lie();
    for (const code of share.keys()) {
      const place = places.get(code);
      if (!place || !small(code)) continue;
      const p = spot(place.lat, place.lon, m);
      if (p.z > 0.12 && Math.hypot(p.x - x, p.y - y) < 6) return code;
    }
    const p = under(x, y, m);
    return p ? countryAt(p.lat, p.lon) : '';
  };
  /** @type {{ x: number, y: number } | null} */
  let grip = null;
  el.addEventListener('pointerdown', (e) => {
    const p = at(e);
    picked = p.code;
    point(p.code, p.x, p.y);
    if (flat || e.button) return;
    grip = { x: e.clientX, y: e.clientY };
    held = true;
    el.setPointerCapture(e.pointerId);
    el.dataset.held = '';
  });
  el.addEventListener('pointermove', (e) => {
    if (grip) {
      const turn = 1 / (lie().r * g.dot * RAD);
      view.lon = wrap(view.lon - (e.clientX - grip.x) * turn);
      view.lat = clamp(view.lat + (e.clientY - grip.y) * turn, -60, 75);
      if (Math.hypot(e.clientX - grip.x, e.clientY - grip.y) > 0) (home = null, picked = '', point('', 0, 0));
      grip = { x: e.clientX, y: e.clientY };
      draw(before);
      return;
    }
    const p = at(e);
    picked = p.code;
    // It holds still under a pointer that has found something.
    over = !!p.code;
    point(p.code, p.x, p.y);
    if (still()) draw(before);
  });
  const drop = () => {
    over = false;
    grip = null;
    held = false;
    delete el.dataset.held;
  };
  el.addEventListener('pointerup', drop);
  el.addEventListener('pointercancel', drop);
  el.addEventListener('pointerleave', () => {
    if (grip) return;
    over = false;
    picked = '';
    point('', 0, 0);
    if (still()) draw(before);
  });

  return {
    el,
    /** @param {{ country: string, visitors: number }[]} rows most first */
    show(rows) {
      const known = rows.filter((r) => places.has(r.country) && r.visitors > 0), most = known[0]?.visitors ?? 1, first = !share.size;
      share = new Map(known.map((r) => [r.country, r.visitors]));
      heat = new Float32Array(codes.map((code) => (share.has(code) ? 0.26 + 0.42 * Math.sqrt((share.get(code) ?? 0) / most) : 0)));
      const top = places.get(known[0]?.country ?? '');
      if (first && top) {
        home = { lat: clamp(top.lat, -35, 45), lon: top.lon };
        view.lat = home.lat;
        view.lon = home.lon - (still() ? 0 : 60);
      }
      draw(before);
    },
    /** @param {boolean} map */
    flat(map) {
      flat = map;
      el.toggleAttribute('data-flat', map);
      unroll();
    },
    /** Lights a country and turns the globe to it; none lets go of it. @param {string} code */
    pick(code) {
      picked = code;
      sway = !code;
      const to = places.get(code);
      if (to) home = { lat: clamp(to.lat, -50, 60), lon: to.lon };
      if (still()) draw(before);
    },
  };
}
