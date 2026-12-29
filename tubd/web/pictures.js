// Small pictures that stand where a card or an empty page would have had an
// icon. Each says one thing about the sea and one about Tubs: a bottle for a
// copy sent away, a goldfish bowl for an agent kept to its own work. What is
// on is whole. What is off, or not chosen, is only dots.
import { clamp, color, colors, Dots, FOAM, MINT, NIGHT_SEA, play, SEA, seeded, shade, stars, still, threshold } from './dots.js';

/** @typedef {{ w: number, h: number, x: number, y: number, ink: Uint32Array }} Stamp */
/** One shape: its shades from the lit corner to the dark one, its outline, and where an outline drawn elsewhere goes: scale, x and y. @typedef {[string, string, [number, number, number]?]} Part */

const DEEP = colors('#0b5796 #083f70 #062a4e #04182e #030d18');
const SAND = '#ffe9b8 #f0c981 #c99755 #7d5a38 #3b2b22';
const ABYSS = colors('#0a3a5c #06263f #041627 #020a12');

// ---- Shapes --------------------------------------------------------------------
// Each stands on the point 0,0 and is one unit to a dot at scale 1.

/** @type {Record<string, Part[]>} */
const SHAPES = {
  lighthouse: [
    ['#8b97a8 #566274 #2c3442 #171c26', 'M-17 5 Q-15 -2 -8 -3 L-6 -6 L6 -6 L10 -3 Q16 -2 19 5Z'],
    ['#ffffff #f4f1ea #c9cedb #8791a6', 'M-6.5 -5 L-4.4 -28 L4.4 -28 L6.5 -5Z'],
    ['#ff7a5c #f0432f #a3231f', 'M-6 -10 L-5.4 -16 L5.4 -16 L6 -10Z'],
    ['#ff7a5c #f0432f #a3231f', 'M-4.9 -22 L-4.4 -28 L4.4 -28 L4.9 -22Z'],
    ['#2b3446 #141a26', 'M-6.5 -30 H6.5 V-28 H-6.5Z'],
    ['#fffbe0 #ffe27a', 'M-3.6 -35 H3.6 V-30 H-3.6Z'],
    ['#ff7a5c #f0432f #a3231f', 'M-5.6 -35 L0 -41 L5.6 -35Z'],
    ['#33405a', 'M-1.5 -5 V-9 H1.5 V-5Z'],
  ],
  cabin: [
    [SAND, 'M-30 5 Q-16 -7 2 -6 Q22 -5 33 5Z'],
    ['#8a5a36 #5c3a26', 'M7 -29 H11 V-20 H7Z'],
    ['#e8a867 #b87242 #77452b', 'M-12 -5 V-19 H12 V-5Z'],
    ['#ff8a63 #e0503a #9c2c2a', 'M-16 -18 L-1 -30 L16 -18Z'],
    ['#fff6c2 #ffd35c', 'M-8.5 -15.5 H-1.5 V-9.5 H-8.5Z'],
    ['#5b3423', 'M3 -5 V-14.5 H8.5 V-5Z'],
    ['#b98552 #6d4a2e', 'M21 -3 Q26 -13 23 -25 L25.4 -25 Q29 -13 24.5 -3Z'],
    ['#8ff0a4 #35b866 #146b45', 'M24 -25 Q17 -33 10 -25 Q18 -28 24 -25 Q31 -34 38 -25 Q30 -28 24 -25 Q18 -23 15 -15 Q19 -21 24 -25 Q32 -23 34 -14 Q29 -21 24 -25 Q22 -32 26 -36 Q28 -30 24 -25'],
  ],
  fish: [
    ['#ffb35c #f0702f #b8401f', 'M-7 0 Q-13 -8 -15 -6 Q-12 0 -15 6 Q-13 8 -7 0Z'],
    ['#ffb35c #f0702f', 'M-3 -4 Q1 -10 6 -5Z'],
    ['#ffd98a #ff9d42 #f26a2c #b8401f', 'M-9 0 Q-2 -8 7 -3.5 Q11 -1 10 1 Q4 8 -9 0Z'],
    ['#fff3dd', 'M4.6 -2 a1.9 1.9 0 1 0 3.8 0 a1.9 1.9 0 1 0 -3.8 0'],
    ['#10131c', 'M6 -2 a1 1 0 1 0 2 0 a1 1 0 1 0 -2 0'],
    ['#ffe3b0', 'M-2 1 Q1 5 3 1.6Z'],
  ],
  chest: [
    ['#a86a3c #6f4028 #3f2319', 'M-19 -15 L-16 -29 Q0 -37 16 -29 L19 -15Z'],
    ['#4b2a1c #2a160f', 'M-15.5 -16 L-13 -26 Q0 -32 13 -26 L15.5 -16Z'],
    ['#fff6c2 #ffdb6b #ffb23e #c97a1e', 'M-16 -12 Q-14 -18 -9 -17 Q-5 -23 0 -20 Q6 -23 9 -18 Q14 -18 16 -12Z'],
    ['#d08a4e #95592f #5c331f', 'M-19 -13 H19 L17 0 H-17Z'],
    ['#ffe9a8 #e0a23c', 'M-19 -14 H19 V-11.5 H-19Z M-13 -12 H-10 L-9.6 0 H-12.4Z M13 -12 H10 L9.6 0 H12.4Z'],
    ['#fff6d2 #ffc94d', 'M-3 -14 H3 V-7 H-3Z'],
    ['#3f2319', 'M-1 -11 H1 V-8.5 H-1Z'],
  ],
  bottle: [
    ['#b6834f #7a5230', 'M18 -3 H23 V3 H18Z'],
    ['#d8fff4 #7fe0cb #3aa596 #1a6a6c', 'M-17 -8 Q-20 -8 -20 -4 V4 Q-20 8 -17 8 H4 Q9 8 12 3 H19 V-3 H12 Q9 -8 4 -8Z'],
    ['#fffdf2 #f3e3b8 #cda86a', 'M-14 -4 H3 V5 H-14Z'],
    ['#b58d52', 'M-11 -1.5 H0 V-0.5 H-11Z M-11 1.5 H-3 V2.5 H-11Z'],
    ['#f05340', 'M-0.5 1 H2.5 V4 H-0.5Z'],
    ['#ffffff', 'M-16 -6.6 H3 V-5.6 H-16Z'],
  ],
  buoy: [
    ['#7f8da6 #4a566e', 'M-6 -8 L-2.6 -23 H-1 L-3.8 -8Z M6 -8 L2.6 -23 H1 L3.8 -8Z M-4.6 -14.6 H4.6 V-13 H-4.6Z M-3.6 -19.4 H3.6 V-18 H-3.6Z'],
    ['#ffe08a #f5b32e #b5761c', 'M-4.6 -25 H4.6 V-22.4 H-4.6Z'],
    ['#ffe9a8 #ffc23d #e8932a #9c5a18', 'M-13 -7 Q-13 -10 -10 -10 H10 Q13 -10 13 -7 Q12 4 0 4 Q-12 4 -13 -7Z'],
    ['#ffffff #dfe7f2 #8f9db5', 'M-12.6 -5 H12.6 L11.4 -1.4 H-11.4Z'],
  ],
  ship: [
    ['#cfd8e6 #7a88a0', 'M-0.7 -37 H0.7 V-22 H-0.7Z M-5 -31 H5 V-30 H-5Z'],
    ['#ff8a63 #f0432f #a3231f', 'M6 -24 H12 V-15 H6Z'],
    ['#1a2436', 'M6 -24 H12 V-22 H6Z'],
    ['#ffffff #e8edf6 #a4b0c6', 'M-9 -23 H5 V-16 H13 V-8 H-12 V-16 H-9Z'],
    ['#38bdf5 #0f86d6', 'M-7 -21 H-3 V-18 H-7Z M-1 -21 H3 V-18 H-1Z'],
    ['#33405a', 'M-9 -13.6 h2.4 v2.4 h-2.4z M-3 -13.6 h2.4 v2.4 h-2.4z M3 -13.6 h2.4 v2.4 h-2.4z M8.6 -13.6 h2.4 v2.4 h-2.4z'],
    ['#3f7df0 #1f4fc0 #132e7a', 'M-24 -9 H22 L17 4 H-17Z'],
    ['#ffffff', 'M-23.6 -8 H21.6 L21 -6.4 H-22.6Z'],
  ],
  duck: [
    ['#fff0a8 #ffd15b #f0ac3c #c97a2a', 'M-13 -11 Q-8 -7 0 -9 C-7 -21 11 -25 12 -15 Q13.5 -9 8.5 -8 Q13 1 2 3 Q-12 4 -13 -11'],
    ['#ffb060 #f2752c', 'M10 -15 Q16.5 -16 17 -13 Q15 -10.6 10 -11.4Z'],
    ['#24252a', 'M5.4 -16 a1.4 1.4 0 1 0 2.8 0 a1.4 1.4 0 1 0 -2.8 0'],
    ['#e09a38', 'M-8 -6 Q-2 -10 2 -5 Q-3 -1 -8 -6'],
  ],
  periscope: [
    ['#dff5ea #7fb8a4 #3c6d66 #1d3a3d', 'M-4 5 V-22 Q-4 -31 5 -31 H12 V-22 H6 Q4 -22 4 -20 V5Z'],
    ['#10212a', 'M11 -32 H14 V-21 H11Z'],
    ['#eafff6 #7df5d0', 'M12.4 -30 H14 V-23 H12.4Z'],
    ['#ffb84d #c97a1e', 'M-5 -12 H5 V-9 H-5Z'],
  ],
  submarine: [
    ['#9aa6ba #566274', 'M3 -30 H5 V-22 H3Z M3 -31 H9 V-29 H3Z'],
    ['#ffe08a #f5b32e #b5761c', 'M-7 -14 L-5 -24 H8 L10 -14Z'],
    ['#e2952a #8f5716', 'M-27 -1 L-34 -9 V7Z'],
    ['#fff0a8 #ffd04a #f0a42a #9c5f18', 'M-28 -1 Q-26 -15 -4 -15 H8 Q28 -14 29 -1 Q27 11 8 11 H-4 Q-26 11 -28 -1Z'],
    ['#7a4a16', 'M-22 4 Q0 8 24 4 Q18 11 8 11 H-4 Q-17 11 -22 4Z'],
    ['#33405a', 'M-15.5 -3 a4.5 4.5 0 1 0 9 0 a4.5 4.5 0 1 0 -9 0 M-1.5 -3 a4.5 4.5 0 1 0 9 0 a4.5 4.5 0 1 0 -9 0 M12.5 -3 a4.5 4.5 0 1 0 9 0 a4.5 4.5 0 1 0 -9 0'],
    ['#eaffff #8ff0ff #38bdf5', 'M-14 -3 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 M0 -3 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 M14 -3 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0'],
  ],
  cloud: [
    ['#ffffff #ffffff #cfe6ff #86b4ea #4a78bd', 'M-24 0 Q-34 -1 -33 -9 Q-31 -17 -22 -16 Q-20 -28 -7 -28 Q3 -28 7 -20 Q18 -25 24 -15 Q34 -14 34 -6 Q33 0 24 0Z'],
  ],
  plane: [
    ['#ffffff #dbe8fa', 'M10 -6 L-10 0 L-3 2Z'],
    ['#9fb4d6 #6d86b0', 'M10 -6 L-3 2 L-2 7Z'],
    ['#ffffff #c4d5ee', 'M10 -6 L0 3 L6 6Z'],
  ],
  shell: [
    ['#ffd9c8 #f7a08c #c8635f', 'M-7 -2 H7 L5 2 H-5Z'],
    ['#fff4ea #ffcdb8 #f59483 #b8555c', 'M0 0 Q-20 -6 -19 -17 Q-17 -20 -14 -19 Q-13 -25 -8 -24 Q-5 -28 0 -26 Q5 -28 8 -24 Q13 -25 14 -19 Q17 -20 19 -17 Q20 -6 0 0Z'],
    ['#d0686a', 'M-0.5 -1 L-0.5 -23 H0.5 L0.5 -1Z M-1 -1 L-8 -21 L-7 -21.4Z M1 -1 L8 -21 L7 -21.4Z M-2 -2 L-15 -16 L-14 -16.8Z M2 -2 L15 -16 L14 -16.8Z'],
  ],
  clock: [
    ['#c9d3e4 #6d7a92', 'M-12 -3 L-15 3 H-12 L-8 -2Z M12 -3 L15 3 H12 L8 -2Z'],
    ['#fff0a8 #ffc94d #b5761c', 'M-17 -29 Q-17 -36 -10 -37 Q-6 -37 -4 -34 L-15 -26Z M17 -29 Q17 -36 10 -37 Q6 -37 4 -34 L15 -26Z'],
    ['#c9d3e4 #6d7a92', 'M-1.5 -39 H1.5 V-32 H-1.5Z M-4 -40 H4 V-38 H-4Z'],
    ['#ff9a7a #f0432f #a3231f #6d1518', 'M-17 -17 a17 17 0 1 0 34 0 a17 17 0 1 0 -34 0'],
    ['#ffffff #fbf4e2 #d9ccb0', 'M-12.6 -17 a12.6 12.6 0 1 0 25.2 0 a12.6 12.6 0 1 0 -25.2 0'],
    ['#8c8273', 'M-0.8 -28 H0.8 V-26 H-0.8Z M-0.8 -8 H0.8 V-6 H-0.8Z M-11 -17.8 H-9 V-16.2 H-11Z M9 -17.8 H11 V-16.2 H9Z'],
  ],
  boat: [
    ['#ffffff #e4eefc #a9bfe0', 'M-9 -8 L0 -27 L9 -8Z'],
    ['#8fa8d0 #6f8ab8', 'M0 -27 L9 -8 H2Z'],
    ['#ffffff #dce8f8 #93acd4 #5f7cab', 'M-22 -13 L-9 -8 H9 L22 -13 L13 3 H-13Z'],
    ['#7f99c4', 'M-9 -8 H9 L0 -4Z'],
  ],
  satellite: [
    ['#c9d3e4 #6d7a92', 'M-10 -1 H10 V1 H-10Z'],
    ['#a8d8ff #4f95ee #2a55b4 #16306f', 'M-29 -6 H-10 V6 H-29Z M10 -6 H29 V6 H10Z'],
    ['#d5ecff', 'M-20 -6 H-19 V6 H-20Z M19 -6 H20 V6 H19Z M-29 -0.5 H-10 V0.5 H-29Z M10 -0.5 H29 V0.5 H10Z'],
    ['#fff3c4 #ffc94d #b5761c #6e4314', 'M-6 -9 H6 V6 H-6Z'],
    ['#ffffff #dbe4f2 #8796b3', 'M-8 7 Q0 4 8 7 Q5 13 0 13 Q-5 13 -8 7Z'],
    ['#ff7a5c #f0432f', 'M-1.5 13 H1.5 V16 H-1.5Z'],
  ],
  mast: [
    [SAND, 'M-31 5 Q-18 -7 -2 -6 Q18 -6 31 5Z'],
    ['#ffffff #d5deeb #8fa0bb', 'M4 -5 L9 -35 H11 L16 -5 H13.6 L10 -29 L6.4 -5Z'],
    ['#ff7a5c #f0432f #a3231f', 'M6.4 -13 H13.6 V-11 H6.4Z M7.6 -20 H12.4 V-18 H7.6Z M8.6 -27 H11.4 V-25 H8.6Z'],
    ['#fffbe0 #ffd35c', 'M7.6 -37 a2.4 2.4 0 1 0 4.8 0 a2.4 2.4 0 1 0 -4.8 0'],
    ['#eaf0fa #a9b8d0 #5d6d8c', 'M-20 -22 H-5 V-4 H-20Z'],
    ['#2b3446 #141a26', 'M-18 -20 H-7 V-16 H-18Z M-18 -14.5 H-7 V-10.5 H-18Z M-18 -9 H-7 V-5.5 H-18Z'],
  ],
  tug: [
    ['#ffe08a #e8a62f #9a6416', 'M-11 -24 H-6 V-9 H-11Z'],
    ['#33405a', 'M-11.6 -24 H-5.4 V-21 H-11.6Z'],
    ['#ffffff #eef3fb #a9bfe0', 'M-4 -20 H9 L11 -8 H-4Z M-5 -22 H10 V-20 H-5Z'],
    ['#8ad8ff #3a8fd6', 'M-1.6 -17.6 H2.6 V-13.4 H-1.6Z M4.6 -17.6 H8 L8.6 -13.4 H4.6Z'],
    ['#ff8a63 #e8503a #9c2c2a #5c1a1c', 'M-17 -9 H15 L20 -12 L15 4 H-13Z'],
    ['#fff4e6', 'M-16.4 -6.6 H16.6 L16 -4.8 H-15.6Z'],
  ],
  // A tub, with somebody's bath still in it.
  tub: [
    ['#ffffff #dff4ff #a8d4f0', 'M-9 -9 a3.6 3.6 0 1 1 5 -3 a4.2 4.2 0 1 1 7 -0.6 a3.4 3.4 0 1 1 5 3.6Z'],
    ['#ffffff #eef3fb #b3c4de #6f86ab', 'M-12 -9 H12 Q11.6 4 5 4 H-5 Q-11.6 4 -12 -9Z'],
    ['#ffffff #cfdcf0', 'M-14 -10.5 H14 V-7.8 H-14Z'],
  ],
  // GitHub's own mark, as brands/github.svg has it.
  github: [['#ffffff #f4f8ff #cfe0f7 #8fb0dc', 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12', [1.5, -18, -41]]],
};

/** @type {Map<string, Stamp>} */
const stamps = new Map();
/** A shape in dots, with a dark line around it. @param {string} name @param {number} [k] scale @param {number} [turn] radians @param {boolean} [flip] */
function stamp(name, k = 1, turn = 0, flip = false) {
  k = Math.round(k * 20) / 20;
  turn = Math.round(turn * 25) / 25;
  const id = `${name} ${k} ${turn} ${flip}`, kept = stamps.get(id);
  if (kept) return kept;
  const r = Math.ceil(46 * k), w = r * 2, h = r * 2;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const pen = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  const ink = new Uint32Array(w * h);
  for (const [shades, d, place] of /** @type {Part[]} */ (SHAPES[name])) {
    const steps = colors(shades);
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, w, h);
    pen.translate(r, r);
    pen.rotate(turn);
    pen.scale(flip ? -k : k, k);
    if (place) {
      pen.translate(place[1], place[2]);
      pen.scale(place[0], place[0]);
    }
    pen.fill(new Path2D(d));
    const seen = new Uint32Array(pen.getImageData(0, 0, w, h).data.buffer);
    let [x0, x1, y0, y1] = [w, 0, h, 0];
    for (let i = 0; i < seen.length; i++) {
      if (/** @type {number} */ (seen[i]) >>> 24 < 118) continue;
      const x = i % w, y = (i - x) / w;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    const wide = Math.max(1, x1 - x0), tall = Math.max(1, y1 - y0);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) if (/** @type {number} */ (seen[y * w + x]) >>> 24 >= 118) ink[y * w + x] = steps.length > 1 ? shade(steps, ((x - x0) / wide) * 0.42 + ((y - y0) / tall) * 0.62 - 0.04, x, y) : /** @type {number} */ (steps[0]);
  }
  const line = color('#071426'), edged = ink.slice();
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!ink[i] && (ink[i - 1] || ink[i + 1] || ink[i - w] || ink[i + w])) edged[i] = line;
    }
  // Riding on a swell makes a few turns of each, never many.
  if (stamps.size > 160) stamps.clear();
  const made = { w, h, x: r, y: r, ink: edged };
  stamps.set(id, made);
  return made;
}

/** The sheet, and which of its dots belong to the thing itself. */
class Card extends Dots {
  constructor() {
    super(1, 1);
    this.thing = new Uint8Array(1);
  }
  /** @param {number} width @param {number} height */
  resize(width, height) {
    super.resize(width, height);
    this.thing = new Uint8Array(this.w * this.h);
  }
  clear() {
    super.clear();
    this.thing.fill(0);
  }
  /** @param {Stamp} s @param {number} x @param {number} y where it stands @param {number} [floor] nothing is drawn from here down */
  put(s, x, y, floor = this.h) {
    x = Math.round(x) - s.x;
    y = Math.round(y) - s.y;
    for (let j = Math.max(0, -y); j < s.h && y + j < Math.min(floor, this.h); j++)
      for (let i = Math.max(0, -x); i < s.w && x + i < this.w; i++) {
        const c = /** @type {number} */ (s.ink[j * s.w + i]);
        if (!c) continue;
        this.ink[(y + j) * this.w + x + i] = c;
        this.thing[(y + j) * this.w + x + i] = 1;
      }
  }
  /** A dot of the thing itself. @param {number} x @param {number} y @param {number} c @param {number} [v] */
  mark(x, y, c, v = 1) {
    x = Math.floor(x);
    y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || v <= threshold(x, y)) return;
    this.ink[y * this.w + x] = c;
    this.thing[y * this.w + x] = 1;
  }
  /** @param {number} cx @param {number} cy @param {number} rx @param {number} ry @param {number} c @param {number} v at its middle */
  glow(cx, cy, rx, ry, c, v) {
    for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(this.h, cy + ry); y++)
      for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(this.w, cx + rx); x++) this.dither(x, y, c, v * (1 - Math.hypot((x - cx) / rx, (y - cy) / ry)));
  }
  /** Water from `top` to the foot. @param {(x: number) => number} top @param {number[]} steps */
  water(top, steps) {
    for (let x = 0; x < this.w; x++) {
      const y1 = top(x);
      for (let y = Math.max(0, Math.floor(y1)); y < this.h; y++) {
        this.set(x, y, shade(steps, 0.1 + ((y - y1) / Math.max(18, this.h - y1)) * 0.68, x, y));
        this.thing[y * this.w + x] = 0;
      }
      this.set(x, y1, FOAM);
    }
  }
  /** Bubbles rising from a place. @param {number} x @param {number} y @param {number} rise @param {number} time @param {number} count @param {number} [spread] */
  bubbles(x, y, rise, time, count, spread = 8) {
    const next = seeded(17), pale = color('#bfeeff');
    for (let k = 0; k < count; k++) {
      const p = (time * (0.12 + next() * 0.1) + next()) % 1, r = next() > 0.6 ? 2 : 1;
      const bx = x + (next() - 0.5) * spread + Math.sin(p * 9 + k) * 2, by = y - p * rise;
      if (r === 1) this.set(bx, by, pale, 1 - p);
      else for (const [i, j] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) this.set(bx + /** @type {number} */ (i), by + /** @type {number} */ (j), pale, 1 - p);
    }
  }
}

// ---- The pictures ----------------------------------------------------------------

/**
 * Where a picture puts its thing: `x` across, on water at `y`, `k` times its size.
 * @typedef {{ x: number, y: number, k: number, time: number, swell: (x: number) => number }} Place
 */
const NIGHT = color('#2a3f9c'), DUSK = colors('#ffd58a #ff9a5c #e8587a #7a3f9c'), DAY = color('#1c7fd0');

/** A sky warm at the horizon. @param {Card} g @param {Place} at @param {number} [by] */
function sunset(g, at, by = 1) {
  const reach = Math.min(g.w * 0.62, 150), tall = Math.max(at.y * 1.05, 30);
  for (let y = 0; y < at.y + 3; y++)
    for (let x = Math.max(0, Math.floor(at.x - reach)); x < Math.min(g.w, at.x + reach); x++) {
      const far = Math.hypot((x - at.x) / reach, (y - at.y) / tall);
      if ((1 - far) * by > threshold(x, y)) g.set(x, y, shade(DUSK, far * 1.15, x + 3, y + 5));
    }
}
/** The sea bed. @param {Card} g @param {number} level */
function seabed(g, level) {
  const steps = colors('#d9b573 #a67c4a #5d4630 #2b2320');
  for (let x = 0; x < g.w; x++) {
    const y1 = level + Math.sin(x * 0.05) * 2 + Math.sin(x * 0.13 + 1) * 1;
    for (let y = Math.floor(y1); y < g.h; y++) g.set(x, y, shade(steps, 0.05 + ((y - y1) / Math.max(10, g.h - level)) * 0.9, x, y));
  }
}
/** Weed on the bed, swaying. @param {Card} g @param {number} x @param {number} y @param {number} tall @param {number} time */
function weed(g, x, y, tall, time) {
  const steps = colors('#7df5a8 #2f9e63 #14553f');
  for (let i = 0; i < tall; i++) {
    const sway = Math.sin(i * 0.28 + time * 1.3 + x) * (i / tall) * 3;
    for (let j = 0; j < (i > tall * 0.7 ? 1 : 2); j++) g.set(x + sway + j, y - i, shade(steps, 1 - i / tall, Math.floor(x + j), i));
  }
}
/** Blue all over, lit from above. @param {Card} g @param {Place} at @param {number[]} steps @param {number} [by] */
function under(g, at, steps, by = 1) {
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++) {
      const beam = 0.13 * Math.sin((x + y * 0.55) * 0.075 + at.time * 0.25) + 0.08 * Math.sin((x + y * 0.55) * 0.19 - at.time * 0.2);
      const v = by * (1.25 - Math.hypot((x - at.x) / (g.w * 0.62), (y - g.h * 0.35) / (g.h * 1.1)));
      if (v > threshold(x, y)) g.set(x, y, shade(steps, (y / g.h) * 0.85 - beam + 0.1, x + 3, y + 5));
    }
}
/** @param {Card} g @param {number} x0 @param {number} y0 @param {number} x1 @param {number} y1 @param {number} c */
function line(g, x0, y0, x1, y1, c) {
  const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)));
  for (let i = 0; i <= n; i++) g.mark(x0 + ((x1 - x0) * i) / (n || 1), y0 + ((y1 - y0) * i) / (n || 1), c);
}
/** A light swinging round, seen from the side. @param {Card} g @param {number} x @param {number} y @param {number} turn @param {number} reach @param {number} c */
function beam(g, x, y, turn, reach, c) {
  const long = Math.cos(turn) * reach, side = Math.sign(long), far = Math.abs(long);
  for (let i = 5; i < far; i++) {
    const half = 1 + i * 0.13;
    for (let j = -half; j <= half; j++) g.dither(x + side * i, y + j - i * 0.04, c, 0.85 * (1 - i / far) * (1 - Math.abs(j) / (half * 1.6)));
  }
}
/** @param {Card} g @param {string} name @param {Place} at @param {number} [sink] @param {number} [x] */
function afloat(g, name, at, sink = 0, x = at.x) {
  const tilt = (at.swell(x + 7) - at.swell(x - 7)) / 14;
  g.put(stamp(name, at.k, tilt * 0.8), x, at.swell(x) + sink * at.k);
}

/** @type {Record<string, (g: Card, at: Place) => void>} */
const PICTURES = {
  // Your own domain: people find it from far away.
  lighthouse(g, at) {
    g.glow(at.x, at.y - 30 * at.k, g.w * 0.55, g.h * 0.95, NIGHT, 0.55);
    stars(g, Math.round(g.w / 6), at.time, 0, 0.7);
    beam(g, at.x, at.y - 33 * at.k, at.time * 0.7, g.w * 0.62, color('#ffe9a0'));
    beam(g, at.x, at.y - 33 * at.k, at.time * 0.7 + Math.PI, g.w * 0.62, color('#ffe9a0'));
    g.put(stamp('lighthouse', at.k), at.x, at.y);
    g.glow(at.x, at.y - 33 * at.k, 11 * at.k, 9 * at.k, color('#fff3c0'), 0.6);
    g.water(at.swell, NIGHT_SEA);
  },
  // No domain: the lights are on, for whoever lives here.
  cabin(g, at) {
    sunset(g, at, 0.85);
    g.put(stamp('cabin', at.k), at.x, at.y);
    const next = seeded(5), smoke = color('#e6dcef');
    for (let k = 0; k < 6; k++) {
      const p = (at.time * 0.16 + k / 6) % 1, r = (1 + p * 3) * at.k;
      g.disc(at.x + 9 * at.k + Math.sin(p * 5 + next()) * 3 + p * 7, at.y - (31 + p * 18) * at.k, r, smoke, 0.75 * (1 - p));
    }
    g.water(at.swell, SEA);
  },
  // An agent that may do anything has the whole sea.
  ocean(g, at) {
    under(g, at, SEA.slice(1), 1.15);
    const floor = g.h * 0.93;
    for (const [x, tall] of [[0.42, 15], [0.45, 10], [0.9, 18], [0.94, 11]]) weed(g, g.w * /** @type {number} */ (x), floor + 3, /** @type {number} */ (tall) * at.k, at.time);
    seabed(g, floor);
    // It crosses at its own pace, with a school behind it.
    // On a small card it turns back before the check mark in the corner.
    if (g.w < 150) at = { ...at, x: g.w * 0.52 };
    const swim = Math.min(g.w * 0.18, g.w - at.x - 23 * at.k), there = Math.sin(at.time * 0.32), way = Math.cos(at.time * 0.32) >= 0;
    const next = seeded(23);
    for (let k = 0; k < 7; k++) {
      const x = at.x + there * swim - (way ? 1 : -1) * (24 + next() * 20) * at.k, y = at.y - 14 * at.k + (next() - 0.5) * 24 * at.k + Math.sin(at.time * 1.4 + k) * 1.5;
      for (let i = -3; i < 4; i++) for (let j = -1; j < 2; j++) if (Math.abs(j) * 2 + Math.abs(i) < 4 || (i === -3 && j)) g.mark(x + (way ? i : -i), y + j, i > 1 ? 0xffffffff : color('#a8ecff'));
    }
    g.put(stamp('fish', at.k * 1.3, there * 0.05, !way), at.x + there * swim, at.y - 14 * at.k + Math.sin(at.time * 1.1) * 3);
    g.bubbles(at.x + there * swim + (way ? 14 : -14) * at.k, at.y - 16 * at.k, 26 * at.k, at.time, 6);
  },
  // An agent with limits: the same fish, in its bowl.
  bowl(g, at) {
    g.glow(at.x, at.y - 14 * at.k, g.w * 0.5, g.h * 0.85, color('#1f8f8c'), 0.5);
    const r = 20 * at.k, cy = at.y - r * 0.86, level = cy - r * 0.42, steps = colors('#b8fff0 #5fdcd6 #2596ad #155a7c');
    const foot = Math.round(cy + r * 0.9), glass = color('#dffcff');
    for (let x = Math.round(at.x - g.w * 0.32); x < at.x + g.w * 0.32; x++) for (let j = 0; j < 9; j++) g.dither(x, foot + j, color(j ? '#5a7f94' : '#a9d5e6'), (j ? 0.6 - j * 0.07 : 1) * (1 - Math.abs(x - at.x) / (g.w * 0.32)));
    for (let y = Math.floor(cy - r * 0.86); y <= foot; y++)
      for (let x = Math.floor(at.x - r - 1); x <= at.x + r + 1; x++) {
        const far = Math.hypot(x - at.x, y - cy);
        if (far > r) continue;
        const top = level + Math.sin(x * 0.35 + at.time * 1.5) * 0.8;
        if (far > r - 1.3) g.mark(x, y, glass);
        else if (y > cy + r * 0.62 + Math.sin(x) * 0.6) g.mark(x, y, shade(colors(SAND), (y - cy) / r - 0.5, x, y));
        else if (y >= top) g.mark(x, y, y < top + 1 ? 0xffffffff : shade(steps, (y - top) / (r * 1.5), x, y), 1);
      }
    line(g, at.x - r * 0.66, cy - r * 0.86, at.x + r * 0.66, cy - r * 0.86, glass);
    weed(g, at.x + r * 0.5, cy + r * 0.62, 13 * at.k, at.time);
    const there = Math.sin(at.time * 0.6);
    g.put(stamp('fish', at.k * 0.8, 0, Math.cos(at.time * 0.6) < 0), at.x + there * r * 0.26, cy + r * 0.12 + Math.sin(at.time * 1.1) * 1.4);
    g.bubbles(at.x + there * 6 + 4, cy, r * 0.42, at.time, 3, 5);
    for (let i = 0; i < 9 * at.k; i++) g.mark(at.x - r * 0.74 + i * 0.16, cy - r * 0.1 - i, 0xffffffff, 0.9);
  },
  // Snapshots: what is worth keeping, put away.
  chest(g, at) {
    under(g, at, DEEP, 0.95);
    const gold = color('#ffd56b'), floor = g.h * 0.86;
    for (const [x, tall] of [[-0.34, 15], [-0.31, 22], [0.3, 19], [0.34, 12]]) weed(g, at.x + Math.min(g.w, 190) * /** @type {number} */ (x), floor + 3, /** @type {number} */ (tall) * at.k, at.time);
    seabed(g, floor);
    for (let i = 0; i < 38 * at.k; i++) {
      const half = (12 + i * 0.45) * at.k, y = floor - 15 * at.k - i;
      for (let x = -half; x <= half; x++) g.dither(at.x + x, y, gold, (0.5 + 0.12 * Math.sin(at.time * 1.6 + x * 0.35)) * (1 - i / (38 * at.k)) * (1 - Math.abs(x) / (half * 1.25)));
    }
    g.put(stamp('chest', at.k), at.x, floor + 3);
    const next = seeded(31);
    for (let k = 0; k < 5; k++) {
      const light = Math.max(0, Math.sin(at.time * 1.8 + k * 2.2)), x = at.x + (next() - 0.5) * 26 * at.k, y = floor - (13 + next() * 5) * at.k;
      if (light > 0.6) for (const [i, j] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) g.mark(x + /** @type {number} */ (i), y + /** @type {number} */ (j), 0xffffffff, light);
    }
    g.bubbles(at.x + 10 * at.k, floor - 20 * at.k, 30 * at.k, at.time, 5, 14);
  },
  // Off-site copies: a note, on its way somewhere else.
  bottle(g, at) {
    sunset(g, at);
    const x0 = Math.round(at.x + Math.min(42, g.w * 0.2)), r = 12 * at.k;
    for (let y = -r; y <= 2; y++) for (let x = -r; x <= r; x++) if (Math.hypot(x, y) <= r) g.set(x0 + x, at.y + y, shade(colors('#fffbe0 #ffe08a #ffab4d'), (y + r) / r - 0.2, Math.floor(x0 + x), Math.floor(at.y + y)));
    g.water(at.swell, colors('#ffd0a0 #c9709c #6a4aa8 #33307a #161a44'));
    for (let y = 1; y < g.h - at.y; y += 2) for (let x = -r * 0.8; x < r * 0.8; x++) g.dither(x0 + x + Math.sin(y * 1.7 + at.time * 2) * 3, at.y + y + 2, color('#ffe9a8'), 0.62 * (1 - y / (g.h - at.y)));
    const bob = at.swell(at.x) + Math.sin(at.time * 1.1) * 1.2;
    g.put(stamp('bottle', at.k, -0.42 + Math.sin(at.time * 0.9) * 0.08), at.x, bob - 3 * at.k, bob + 6 * at.k);
    for (let i = -20; i < 20; i++) if (Math.abs(i) > 12) g.dither(at.x + i * at.k, bob + 6 * at.k, FOAM, 0.7);
  },
  // The mesh: things apart on the water that can reach each other.
  buoys(g, at) {
    g.glow(at.x, at.y, g.w * 0.6, g.h * 0.9, color('#0c6d73'), 0.62);
    const n = clamp(Math.round(g.w / 110), 3, 5), mid = Math.abs(at.x / g.w - 0.5) < 0.01, right = g.w - 18 * at.k;
    const first = mid ? at.x - 52 * at.k * ((n - 1) / 2) : Math.min(at.x - 40 * at.k, right - (n - 1) * 34 * at.k), gap = mid ? 52 * at.k : (right - first) / (n - 1);
    const spots = Array.from({ length: n }, (_, i) => ({ x: first + i * gap, y: at.swell(first + i * gap) - 27 * at.k }));
    spots.slice(1).forEach((b, i) => {
      const a = /** @type {{ x: number, y: number }} */ (spots[i]), pulse = (at.time * 0.45 + i * 0.37) % 1.4;
      for (let x = a.x; x <= b.x; x++) {
        const p = (x - a.x) / (b.x - a.x), y = a.y + (b.y - a.y) * p - Math.sin(p * Math.PI) * 13 * at.k, near = Math.exp(-(((p - pulse) / 0.07) ** 2));
        for (const j of near > 0.4 ? [-1, 0, 1] : [0]) g.mark(x, y + j, near > 0.4 ? FOAM : MINT, near > 0.4 ? near : (Math.floor(x) & 3) < 2 ? 1 : 0);
      }
    });
    for (const [i, s] of spots.entries()) {
      const on = Math.sin(at.time * 1.9 + i * 1.7) > -0.2;
      afloat(g, 'buoy', at, 0, s.x);
      if (on) g.glow(s.x, s.y, 9 * at.k, 9 * at.k, MINT, 0.75);
      for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) g.mark(s.x + j, s.y + k, on ? 0xffffffff : color('#2f7d72'));
    }
    g.water(at.swell, colors('#9fffe4 #36c9c8 #13858f #0c5563 #08323f #041a22'));
  },
  // Connect: reached from the shore.
  ship(g, at) {
    g.glow(at.x, at.y - 34 * at.k, g.w * 0.5, g.h, DAY, 0.62);
    stars(g, Math.round(g.w / 12), at.time, 0, 0.5);
    const cx = at.x, cy = at.swell(at.x) - 36 * at.k;
    for (let k = 0; k < 3; k++) {
      const r = ((at.time * 0.42 + k / 3) % 1) * 34 * at.k + 3, fade = 1 - r / (38 * at.k);
      for (let a = 0; a < 6.283; a += 0.7 / r) if (Math.abs(Math.sin(a)) < 0.62) g.dither(cx + Math.cos(a) * r, cy + Math.sin(a) * r, MINT, fade * 1.2);
    }
    afloat(g, 'ship', at);
    g.water((x) => at.swell(x) + 0.5, SEA);
  },
  // Sharing: two of them, and something between.
  ducks(g, at) {
    g.glow(at.x, at.y - 10, g.w * 0.5, g.h, DAY, 0.7);
    const apart = 24 * at.k, k = at.k * 1.15;
    for (const side of [-1, 1]) {
      const x = at.x + side * apart, tilt = (at.swell(x + 7) - at.swell(x - 7)) / 14;
      g.put(stamp('duck', k, tilt, side > 0), x, at.swell(x) + 1);
    }
    for (let k = 0; k < 9; k++) {
      const p = (at.time * 0.22 + k / 9) % 1, x = at.x + (p * 2 - 1) * apart * 0.86, y = at.y - (22 + Math.sin(p * Math.PI) * 13) * at.k;
      const c = shade(colors('#ffe08a #7df5d0 #8ff0ff'), p, k, k);
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) g.mark(x + i, y + j, c, Math.sin(p * Math.PI) * 1.6);
    }
    g.water(at.swell, SEA);
  },
  // No visitors: still looking.
  periscope(g, at) {
    g.glow(at.x, at.y - 16 * at.k, g.w * 0.5, g.h * 0.95, color('#176a5c'), 0.6);
    stars(g, Math.round(g.w / 10), at.time, 0, 0.5);
    const right = Math.sin(at.time * 0.42) >= 0, open = clamp(Math.abs(Math.sin(at.time * 0.42)) * 3), side = right ? 1 : -1;
    for (let i = 0; i < Math.min(90, g.w * 0.42) * open; i++) {
      const half = 2 + i * 0.2;
      for (let j = -half; j <= half; j++) g.dither(at.x + side * (15 * at.k + i), at.y - 24 * at.k + j + i * 0.12, MINT, 0.6 * (1 - i / Math.min(90, g.w * 0.42)) * (1 - Math.abs(j) / (half * 1.4)));
    }
    g.put(stamp('periscope', at.k, 0, !right), at.x, at.swell(at.x) + 2);
    g.water(at.swell, colors('#b8ffe9 #45d0b4 #17877f #0c5358 #082f38 #041a20'));
    for (let k = 1; k < 4; k++) for (let i = -8 * k; i <= 8 * k; i++) if (Math.abs(i) > 5) g.dither(at.x + i, at.y + 1 + k * 2, FOAM, 0.85 - k * 0.22);
  },
  // Not found: down there with a lamp.
  submarine(g, at) {
    under(g, at, ABYSS, 0.95);
    at = { ...at, k: at.k * 0.84 };
    const drift = Math.sin(at.time * 0.35) * 5, y = at.y - 15 * at.k + Math.sin(at.time * 0.8) * 1.6, x = at.x - 12 * at.k + drift;
    const nose = x + 28 * at.k, long = Math.min(g.w - nose, 78 * at.k), swing = Math.sin(at.time * 0.5) * 0.16 + 0.12;
    for (let i = 0; i < long; i++) {
      const half = 2 + i * 0.27;
      for (let j = -half; j <= half; j++) g.dither(nose + i, y - 1 + j + i * swing, color('#fff0a8'), 0.72 * (1 - i / long) * (1 - Math.abs(j) / (half * 1.5)));
    }
    g.put(stamp('submarine', at.k), x, y);
    for (let j = -5; j <= 5; j++) if (Math.abs(j) < Math.abs(Math.sin(at.time * 7)) * 5 + 1) g.mark(x - 35 * at.k, y - 1 * at.k + j * at.k, color('#c9d3e4'));
    g.bubbles(x - 38 * at.k, y, 30 * at.k, at.time * 1.6, 7, 10);
    seabed(g, g.h * 0.93);
  },
  // Files for the web: off they go.
  cloud(g, at) {
    g.glow(at.x, at.y - 16 * at.k, g.w * 0.55, g.h * 0.95, DAY, 0.85);
    const y = at.y - 10 * at.k + Math.sin(at.time * 0.6) * 1.5;
    /** @type {[number, number, number, boolean][]} */
    const flights = [[0, 1, 0.9, false], [0.36, 0.55, 0.7, true], [0.7, 1.35, 0.75, false]];
    for (const [start, climb, size, left] of flights) {
      const p = (at.time * 0.09 + start) % 1, way = left ? -1 : 1, far = Math.min(g.w * 0.48, 120);
      const go = (/** @type {number} */ q) => ({ x: at.x + way * (14 + q * far), y: y - 14 * at.k - Math.sin(q * 2.3) * 13 * climb * at.k + Math.sin(q * 11) * 2 });
      for (let i = 1; i < 26; i++) {
        const q = p - i * 0.012, d = go(q);
        if (q > 0 && i & 1) g.mark(d.x, d.y, color('#bfe4ff'), 1 - i / 26);
      }
      const now = go(p);
      if (p < 0.96) g.put(stamp('plane', at.k * size, 0, left), now.x, now.y);
    }
    g.put(stamp('cloud', at.k * 0.95), at.x, y);
  },
  // An empty folder: nobody home.
  shell(g, at) {
    g.glow(at.x, at.y - 8, g.w * 0.5, g.h * 0.9, color('#7a3f6c'), 0.6);
    const sand = colors(SAND);
    for (let x = 0; x < g.w; x++) {
      const y1 = at.y - 2 + Math.sin(x * 0.045) * 2;
      for (let y = Math.floor(y1); y < g.h; y++) g.set(x, y, shade(sand, 0.08 + ((y - y1) / (g.h - at.y + 4)) * 0.8, x, y));
    }
    g.put(stamp('shell', at.k), at.x, at.y + 2);
    // The tide comes up to it and goes back.
    const come = g.h - (0.5 + 0.5 * Math.sin(at.time * 0.55)) * (g.h - at.y) * 0.62;
    for (let x = 0; x < g.w; x++) {
      const y1 = come + Math.sin(x * 0.08 + at.time) * 1.5 + Math.sin(x * 0.19) * 1;
      for (let y = Math.floor(y1); y < g.h; y++) g.dither(x, y, y < y1 + 2 ? FOAM : /** @type {number} */ (SEA[2]), y < y1 + 2 ? 0.95 : 0.72);
    }
  },
  // Tasks run by the clock. It shows the time here.
  clock(g, at) {
    sunset(g, at, 0.8);
    const sand = colors(SAND);
    for (let x = 0; x < g.w; x++) for (let y = Math.floor(at.y + 1 + Math.sin(x * 0.05) * 1.5); y < g.h; y++) g.set(x, y, shade(sand, 0.2 + ((y - at.y) / (g.h - at.y)) * 0.75, x, y));
    g.put(stamp('clock', at.k), at.x, at.y);
    const now = new Date(), cy = at.y - 17 * at.k, ink = color('#1c2030');
    const hand = (/** @type {number} */ turn, /** @type {number} */ long, /** @type {number} */ c) => line(g, at.x, cy, at.x + Math.sin(turn * 6.2832) * long * at.k, cy - Math.cos(turn * 6.2832) * long * at.k, c);
    hand((now.getHours() % 12) / 12 + now.getMinutes() / 720, 5.5, ink);
    hand(now.getMinutes() / 60, 9, ink);
    hand(now.getSeconds() / 60, 9.5, color('#f0432f'));
  },
  // Nothing sent out yet.
  boat(g, at) {
    g.glow(at.x, at.y - 12 * at.k, g.w * 0.5, g.h * 0.95, DAY, 0.7);
    stars(g, Math.round(g.w / 12), at.time, 0, 0.5);
    afloat(g, 'boat', at);
    g.water((x) => at.swell(x) + 0.5, SEA);
  },
  // Shebang runs it: it is up there already, and answers from there.
  satellite(g, at) {
    g.glow(at.x, at.y - 30 * at.k, g.w * 0.55, g.h, NIGHT, 0.7);
    stars(g, Math.round(g.w / 7), at.time, 0, 0.7);
    // Its panels are wide, so it keeps clear of the edge, and of words beside it.
    if (g.w > 150) at = { ...at, k: Math.min(at.k, 1) };
    const x = Math.min(at.x + 24, g.w - 35 * at.k) + Math.sin(at.time * 0.3) * 2, y = at.y - 29 * at.k + Math.sin(at.time * 0.7) * 1.2, foot = y + 16 * at.k;
    for (let j = foot; j < at.y + 1; j++) {
      const p = (j - foot) / Math.max(1, at.y - foot), half = 2 + p * 15 * at.k, wave = 0.42 + 0.4 * Math.sin((p * 2.2 - at.time * 0.9) * 6.283);
      for (let i = -half; i <= half; i++) g.dither(x + i, j, MINT, wave * (1 - Math.abs(i) / (half * 1.4)));
    }
    g.put(stamp('satellite', at.k, -0.16 + Math.sin(at.time * 0.4) * 0.04), x, y);
    g.water(at.swell, NIGHT_SEA);
  },
  // This machine runs it: a mast of its own, on its own island.
  mast(g, at) {
    sunset(g, at, 0.85);
    const x = at.x + 10 * at.k, y = at.y - 37 * at.k;
    for (let k = 0; k < 3; k++) {
      const r = ((at.time * 0.36 + k / 3) % 1) * 26 * at.k + 4, fade = 1 - r / (31 * at.k);
      for (let a = 0; a < 6.283; a += 0.6 / r) if (Math.abs(Math.sin(a)) < 0.66) g.dither(x + Math.cos(a) * r, y + Math.sin(a) * r, color('#fff3c0'), fade * 1.3);
    }
    g.put(stamp('mast', at.k), at.x, at.y);
    for (let k = 0; k < 3; k++) if (Math.sin(at.time * (2.1 + k) + k * 2) > -0.3) for (let i = 0; i < 2; i++) g.mark(at.x - (16 - i) * at.k, at.y - (18 - k * 5.4) * at.k, MINT);
    g.water(at.swell, SEA);
  },
  // Another Tubs runs it: this one is towed.
  tug(g, at) {
    g.glow(at.x, at.y - 14 * at.k, g.w * 0.55, g.h, DAY, 0.75);
    const boat = Math.min(at.x + 10 * at.k, g.w - (g.w > 150 ? 36 : 22) * at.k), tub = boat - 46 * at.k, smoke = color('#dfe9f7'), next = seeded(9);
    for (let k = 0; k < 6; k++) {
      const p = (at.time * 0.2 + k / 6) % 1;
      g.disc(boat - 8.5 * at.k - p * 17 * at.k + next() * 2, at.y - (26 + p * 13) * at.k, (1 + p * 3) * at.k, smoke, 0.8 * (1 - p));
    }
    const from = { x: tub + 13 * at.k, y: at.swell(tub) - 8 * at.k }, to = { x: boat - 16 * at.k, y: at.swell(boat) - 7 * at.k };
    for (let x = from.x; x <= to.x; x++) {
      const p = (x - from.x) / (to.x - from.x);
      g.mark(x, from.y + (to.y - from.y) * p + Math.sin(p * Math.PI) * (3 + Math.sin(at.time * 1.1)) * at.k, color('#ffe3b0'));
    }
    afloat(g, 'tub', at, 0, tub);
    afloat(g, 'tug', at, 0, boat);
    g.water((x) => at.swell(x) + 0.5, SEA);
  },
  // Code from GitHub: its mark is the moon, and the tide follows it.
  github(g, at) {
    // A repository's name can be as wide as a phone, so there the moon is small and low, clear of it.
    if (g.w < 240) at = { ...at, k: Math.min(at.k, 1, g.w / 165), x: g.w - 26 };
    g.glow(at.x, at.y - 23 * at.k, g.w * 0.5, g.h * 1.05, NIGHT, 0.8);
    stars(g, Math.round(g.w / 9), at.time, 0, 0.75, { x0: g.w * 0.45 });
    g.put(stamp('github', at.k), at.x, at.y);
    g.water(at.swell, NIGHT_SEA);
    const light = colors('#ffffff #bfe0ff #5fa8e8');
    for (let y = Math.ceil(at.y + 2); y < g.h; y++) {
      const deep = (y - at.y) / Math.max(1, g.h - at.y), wide = (15 - deep * 5) * at.k * (0.75 + 0.25 * Math.sin(y * 1.7 + at.time * 2.2));
      const drift = Math.sin(y * 0.9 - at.time * 1.6) * 2;
      for (let x = Math.floor(at.x - wide); x <= at.x + wide; x++) g.dither(x + drift, y, shade(light, deep, x, y), (0.95 - deep * 0.6) * (1 - Math.abs(x - at.x) / (wide * 1.3)));
    }
  },
};

/** @typedef {keyof typeof PICTURES} PictureName */

/**
 * A picture that fills the element it is put in.
 *
 * `card`: words lie over its top left, and the thing stands to the right of
 * them. `band`: the head of a card, melting into it. `page`: on its own over
 * the words of an empty page, melting away on every side.
 * @param {string} name @param {{ as?: 'card' | 'band' | 'page', on?: boolean, words?: Element }} [o] words: what the picture keeps clear of
 */
export function picture(name, { as = 'card', on = true, words } = {}) {
  const g = new Card(), el = document.createElement('div'), paint = /** @type {(g: Card, at: Place) => void} */ (PICTURES[name]);
  el.className = 'picture';
  el.dataset.as = as;
  el.dataset.picture = name;
  el.setAttribute('aria-hidden', 'true');
  el.append(g.canvas);
  let lit = on ? 1 : 0, before = 0, look = false, fresh = true;
  const text = document.createRange();
  const draw = (/** @type {number} */ time) => {
    const wide = el.clientWidth, tall = el.clientHeight;
    if (wide < 60 || tall < 40) return;
    if (Math.ceil(wide / g.dot) !== g.w || Math.ceil(tall / g.dot) !== g.h) g.resize(wide, tall);
    const aim = on ? 1 : look ? 0.45 : 0, step = clamp(time - before, 0, 0.3) * 2;
    before = time;
    lit = still() ? aim : lit < aim ? Math.min(aim, lit + step) : Math.max(aim, lit - step);
    // The words, in dots from the picture's corner.
    let [across, down] = [0, 0];
    if (words?.isConnected) {
      text.selectNodeContents(words);
      const box = text.getBoundingClientRect(), from = el.getBoundingClientRect();
      if (box.width) [across, down] = [(box.right - from.left) / g.dot, (box.bottom - from.top) / g.dot];
    }
    // Beside them where there is room, below them where there is not.
    const below = as === 'card' && g.w - across < 58, y = g.h * (below ? 0.88 : as === 'page' ? 0.76 : 0.8);
    const at = {
      time, y,
      x: Math.round(as === 'page' ? g.w * 0.5 : below ? g.w * 0.72 : Math.max(across + 30, g.w * (g.w > 420 ? 0.66 : as === 'band' ? 0.58 : 0.72))),
      k: clamp((y - (below ? down + 1 : 4)) / 42, 0.55, 2) * (as === 'band' && g.w < 200 ? 0.86 : 1),
      swell: (/** @type {number} */ x) => y + Math.sin(x * 0.085 + time * 1.3) * 1.5 + Math.sin(x * 0.2 - time) * 0.7,
    };
    g.clear();
    paint(g, at);
    if (across) hushed(g, across, down);
    const mid = 0.16 + lit * 0.84, thing = 0.5 + lit * 0.5;
    for (let y = 0; y < g.h; y++)
      for (let x = 0; x < g.w; x++) {
        const i = y * g.w + x;
        let v = g.thing[i] ? thing : mid;
        if (as === 'band') v *= clamp((g.h - y) / (g.h * 0.3)) * 1.02;
        // It keeps to an oval, so an empty page has a picture and not a box.
        if (as === 'page') v *= clamp((1.02 - Math.hypot((x / g.w - 0.5) * 2, Math.abs(y / g.h - 0.52) * 1.8)) * 2.6);
        if (v < 1 && threshold(x, y) >= v) g.ink[i] = 0;
      }
    g.show();
  };
  play(el, draw);
  return {
    el,
    /** @param {boolean} now */
    set(now) {
      on = now;
      // It opens as it stands, and only a change is played.
      if (fresh) lit = on ? 1 : 0;
      fresh = false;
      if (still()) draw(10.1);
    },
    /** What it keeps clear of. @param {Element} el */
    words(el) {
      words = el;
    },
    /** Comes closer to whole while it is pointed at. @param {boolean} pointed */
    look(pointed) {
      look = pointed;
    },
  };
}

/** Clears the sky behind words, and leaves the thing itself alone. @param {Card} g @param {number} wide @param {number} tall */
function hushed(g, wide, tall) {
  const x1 = Math.min(g.w, wide * 1.9 + 14), y1 = Math.min(g.h, tall * 1.9 + 8);
  for (let y = 0; y < y1; y++)
    for (let x = 0; x < x1; x++) {
      const i = y * g.w + x;
      if (g.thing[i] && (x > wide + 2 || y > tall + 2)) continue;
      // Measured on another part of the pattern, or it would thin the sky in steps.
      const clear = clamp((Math.hypot(x / (wide + 4), y / (tall + 3)) - 1) / 0.85);
      if (threshold(y + 3, x + 6) >= clear) g.ink[i] = 0;
    }
}

/** A push on its way to the page: a paper boat between two shores. @param {() => boolean} arrived whether it is connected */
export function crossing(arrived) {
  const g = new Card(), el = document.createElement('div');
  el.className = 'picture crossing';
  el.setAttribute('aria-hidden', 'true');
  el.append(g.canvas);
  play(el, (time) => {
    const wide = el.clientWidth, tall = el.clientHeight;
    if (wide < 30) return;
    if (Math.ceil(wide / g.dot) !== g.w || Math.ceil(tall / g.dot) !== g.h) g.resize(wide, tall);
    g.clear();
    const y = g.h * 0.72, top = (/** @type {number} */ x) => y + Math.sin(x * 0.085 + time * 1.3) * 1.5 + Math.sin(x * 0.2 - time) * 0.7;
    const p = (time * 0.12 + 0.45) % 1, x = p * (g.w + 44) - 22, k = clamp(g.h / 46, 0.5, 1);
    g.glow(g.w / 2, y, g.w * 0.5, g.h * 0.8, DAY, 0.45);
    g.put(stamp('boat', k, (top(x + 7) - top(x - 7)) / 16), x, top(x));
    g.water(top, SEA);
    const on = arrived();
    for (let j = 0; j < g.h; j++)
      for (let i = 0; i < g.w; i++) {
        const edge = clamp(Math.min(i, g.w - i) / Math.min(26, g.w * 0.2)) * clamp((g.h - j) / 9);
        // The water behind the boat is solid, and the way ahead is still dots.
        const v = edge * (g.thing[j * g.w + i] ? 1.1 : on || i < x ? 1.02 : 0.4);
        if (v < 1 && threshold(i, j) >= v) g.ink[j * g.w + i] = 0;
      }
    g.show();
  });
  return el;
}

export const PICTURE_NAMES = Object.keys(PICTURES);
