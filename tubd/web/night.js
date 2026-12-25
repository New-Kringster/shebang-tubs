// The overview's sky on Nightly: an aurora, stars and a moon behind Tubbie,
// and what glows in the water. Tubbie dozes off until a shooting star passes.
import { aurora, clamp, color, colors, Dots, moon, play, seeded, shootingStar, stars, threshold } from './dots.js';
import { waterlines } from './tide.js';
import { floatMascot } from './tubbie.js';

/** One turn of the scene, in seconds, and when Tubbie sleeps in it. */
const TURN = 24;
const DOZE = { from: 8, to: 16.4 };
const STAR = { from: 16, to: 17.8 };
const [GLOW, VIOLET] = /** @type {[number, number]} */ (colors('#7dffe0 #b7a4ff'));
const MOONLIGHT = color('#ffedbd'), DREAM = color('#cfe0ff');

/** How open the eye is. @param {number} u seconds into the turn */
export function lidAt(u) {
  if (u > DOZE.from + 0.5 && u < DOZE.to) return 0.1;
  if ((u > DOZE.from && u <= DOZE.from + 0.5) || (u >= DOZE.to && u < DOZE.to + 0.15) || (u > 3 && u < 3.15) || (u > 20.4 && u < 20.55)) return 0.45;
  return 1;
}

/** A letter Z that floats up out of a dream. @param {Dots} g @param {number} x @param {number} y @param {number} size @param {number} a */
function dream(g, x, y, size, a) {
  for (let i = 0; i < size; i++) {
    g.set(x + i, y, DREAM, a);
    g.set(x + i, y + size - 1, DREAM, a);
    g.set(x + size - 1 - i, y + i, DREAM, a);
  }
}
/** The Zs over a sleeper's head at (x, y), `wide` dots across. @param {Dots} g @param {number} u @param {number} x @param {number} y @param {number} wide */
export function dreams(g, u, x, y, wide) {
  const slept = u - DOZE.from - 0.8;
  if (slept < 0 || u > DOZE.to + 0.6) return;
  for (let k = 0; k < 3; k++) {
    const run = slept * 0.42 + k / 3;
    if (run < 1 && k) continue;
    const p = run % 1;
    dream(g, Math.round(x - p * wide * 0.2 + Math.sin(p * 7 + k) * 2), Math.round(y - p * wide * 0.26), 3 + Math.round((p * wide) / 22), clamp((1 - p) * 1.1));
  }
}
/** What crosses the sky in one turn. @param {Dots} g @param {number} u */
export function wishes(g, u) {
  shootingStar(g, (u - STAR.from) / (STAR.to - STAR.from), g.w * 0.93, g.h * 0.06, 46);
  shootingStar(g, u - 5.2, g.w * 0.6, g.h * 0.03, 22);
}
export { TURN };

/** Moonlight broken up on the water. @param {Dots} g @param {number} x @param {number} top @param {number} rows @param {number} time */
export function glitter(g, x, top, rows, time) {
  for (let k = 0; k < rows; k++) {
    const y = top + 3 + k * 2, wide = 2 + k * 0.55 + Math.sin(time * 1.7 + k * 1.3) * 2.2, off = Math.sin(time * 0.9 + k * 0.8) * 2.5;
    for (let i = -wide; i < wide; i++) if (0.8 - (k / rows) * 0.72 > threshold(Math.floor(x + i + off), Math.floor(y))) g.set(x + i + off, y, MOONLIGHT, 0.85 - (k / rows) * 0.62);
  }
}

/** Specks that glow in the water below a waterline. @param {Dots} g @param {number} count @param {number} time @param {(x: number) => number} top @param {number} [bottom] */
export function plankton(g, count, time, top, bottom = g.h * 0.93) {
  const next = seeded(21);
  for (let i = 0; i < count; i++) {
    const [a, deep, phase, kind] = [next(), next(), next() * 6.28, next()];
    const x = a * g.w + Math.sin(time * 0.35 + phase) * 4, above = top(clamp(x, 0, g.w - 1));
    const y = above + 6 + deep * deep * (bottom - above), light = Math.sin(time * (0.7 + kind * 0.9) + phase);
    if (light <= 0.25) continue;
    const c = kind > 0.7 ? VIOLET : GLOW;
    g.set(x, y, c, light);
    if (kind > 0.45 && light > 0.6) for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) g.set(x + /** @type {number} */ (i), y + /** @type {number} */ (j), c, (light - 0.55) * 0.8);
  }
}

/** Starts the night over an overview. Returns what ends it. @param {HTMLElement} deck */
export function nightfall(deck) {
  const sea = /** @type {HTMLElement} */ (deck.querySelector('.tide-sea')), swimmers = /** @type {HTMLElement} */ (deck.querySelector('.swimmers'));
  const sky = new Dots(1, 1), water = new Dots(1, 1);
  sky.canvas.classList.add('night-sky');
  water.canvas.classList.add('night-water');
  swimmers.append(sky.canvas);
  sea.append(water.canvas);
  let wide = 0, tall = 0, ratio = 0;
  const stop = play(sea, (time) => {
    const line = waterlines.get(deck);
    if (!line) return;
    if (wide !== line.width || tall !== line.height || ratio !== devicePixelRatio) {
      ({ width: wide, height: tall } = line);
      ratio = devicePixelRatio;
      sky.resize(wide, tall);
      water.resize(wide, tall);
    }
    const phone = wide < 500, u = time % TURN;
    const at = (/** @type {number} */ x) => line.at(x * water.dot) / water.dot;
    const mx = Math.floor(sky.w * (phone ? 0.62 : 0.56)), dots = 2 / sky.dot;
    sky.clear();
    aurora(sky, time * 1.15 + 3, { x0: sky.w * (phone ? 0.36 : 0.26), base: phone ? 0.36 : 0.4 });
    stars(sky, phone ? 46 : 110, time * 1.3, 0, 0.75);
    // The reading stands over the left of the sky.
    sky.hush(Math.round((phone ? 120 : 176) / sky.dot), Math.round((phone ? 150 : 250) / sky.dot));
    moon(sky, mx, Math.round((phone ? 26 : 38) * dots), Math.round((phone ? 11 : 18) * dots));
    wishes(sky, u);
    const host = /** @type {HTMLElement} */ (deck.querySelector('#tubbie'));
    if (floatMascot(deck, line.size, time / 5, lidAt(u))) {
      const size = line.size / sky.dot;
      dreams(sky, u, (parseFloat(host.style.left) / sky.dot) - size * 0.26, parseFloat(host.style.top) / sky.dot + size * 0.16, size);
    }
    sky.show();
    water.clear();
    plankton(water, phone ? 46 : 110, time, at);
    glitter(water, mx, at(mx), 26, time);
    water.show();
  });
  return () => {
    stop();
    sky.canvas.remove();
    water.canvas.remove();
  };
}
