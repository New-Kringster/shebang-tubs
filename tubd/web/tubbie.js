// Tubbie on the Stress-o-meter, drawn in square dots of one size. Shapes are
// solid. Dots only do the shading: down the back, under the hat and along the
// jaw, and in the trail that streams off behind. The shapes use a 106 by 100
// space and face right; tide.css turns the picture around.
// `npm run tubbie` saves the calm pose as brands/sailor.png for the pages that show a still picture.

const TAU = Math.PI * 2;
/** @param {string} d */
const path = (d) => new Path2D(d);
/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

const HEAD = path(
  'M8 100 Q10 67 24 44 C33 29 45 21 60 22 Q79 23 84 42 Q85 45 89 44 L98 42 C105 41 106 48 100 51 Q101 55 95 58 C76 66 72 68 69 77 L68 100Z',
);
const JAW = path('M61 52 C71 57 81 55 100 50 Q102 54 94 58 C76 66 71 69 68 81 L44 80 Q46 63 61 52');
// The mouth opens on a hinge at its corner: the head down to the smile, and the lower jaw as its own piece.
const UPPER = path(
  'M8 100 Q10 67 24 44 C33 29 45 21 60 22 Q79 23 84 42 Q85 45 89 44 L98 42 C105 41 106 48 100 50 L80 54.6 Q67 57.6 61 52 L58 70 L69 78 L68 100Z',
);
const LOWER = path('M58 50 Q66 58 80 55 L98 50.6 Q103 53 95 58 C80 64.4 72 69 68 80 L44 82 Q44 62 58 50Z');
const HINGE = { x: 62, y: 53 };
const SMILE = path('M61 51 Q65 58 80 55 L101 50');
const LIP = path('M57 60.5 Q58.4 56.4 63 55.4 Q70 57 80 54.6 L100 50');
const LOWER_LIP = path('M63.4 54.6 Q69 57.4 80 55 L97 51');
const SHINE = path('M33 44 Q36 39 42 36');
const BROW = path('M53.5 33.4 Q58.6 30.4 64.6 29.6');
const SWEAT = path('M47 31 C46 34 41 39 41 42 A5 5 0 0 0 51 42 C51 39 49 35 47 31Z');
const SHIRT = path('M15 58 L70 71 Q68 86 72 100 H5 Q6 75 15 58Z');
const COLLAR = path('M16 56 Q48 60 71 71 L70 76 Q56 76 41 80 L32 88 Q18 86 7 80 Q9 68 16 56Z');
const STRIPES = path('M14 61 Q42 65 65 73 M9 76 Q18 81 30 82 L36 77');
const SCARF = path('M65 75 L57 90 L65 88 L68 79 L74 88 L79 87 L71 74Z');
const CROWN = path('M33 18 C33 -3 71 -3 71 18Z');
const BRIM = path('M28 14 Q52 8 76 14 L71 29 Q54 24 33 29Z');
const BAND = path('M32 24 Q51 19 72 24');
/** @type {[number, number][][]} */
const RIBBONS = [
  [[36, 22], [29, 20.4], [23, 16.6], [17, 15.4], [10, 17]],
  [[36, 21], [29, 23], [23, 27.4], [18, 29], [13, 28]],
];

/** Each color in shadow, in light, and where it shines. */
const COLORS = {
  body: ['#1957be', '#388aff', '#79bbff'],
  jaw: ['#7fb4ea', '#b3dcff', '#d9efff'],
  shine: ['#cfedff', '#cfedff', '#cfedff'],
  cheek: ['#80c1ff', '#80c1ff', '#80c1ff'],
  white: ['#8f9cb4', '#fff8ea', '#ffffff'],
  hat: ['#9aa3b5', '#fffbed', '#ffffff'],
  navy: ['#0f2658', '#193d86', '#2c59b4'],
  stripe: ['#6fa3dc', '#add9ff', '#dcefff'],
  red: ['#b52f24', '#ff694d', '#ff9a84'],
  knot: ['#a5281e', '#da392c', '#ff694d'],
  band: ['#2c4c98', '#426ed2', '#426ed2'],
  badge: ['#c07a1c', '#ffb340', '#ffd48a'],
  sweat: ['#3d9cc8', '#8ce6ff', '#d8f7ff'],
  mouth: ['#6e1a22', '#6e1a22', '#6e1a22'],
  tongue: ['#ff7581', '#ff7581', '#ff7581'],
  line: ['#0d1730', '#0d1730', '#0d1730'],
};
/** @typedef {keyof typeof COLORS} Color */
/** @typedef {(x: CanvasRenderingContext2D) => void} Shape */
/** @typedef {{ shade?: number, from?: [number, number], seam?: boolean, clip?: Uint8Array }} Paint */

const NAMES = /** @type {Color[]} */ (Object.keys(COLORS));
const LINE = NAMES.indexOf('line');
// Every dot's red, green, blue and alpha, three tones to a color. Color 0 is clear.
const RGBA = new Uint8ClampedArray((NAMES.length + 1) * 12);
NAMES.forEach((name, c) =>
  COLORS[name].forEach((hex, tone) => RGBA.set([...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), 255], (c + 1) * 12 + tone * 4)),
);

// An ordered 8 by 8 pattern: how much shade each dot needs before it lights.
const PATTERN = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9,
  41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
].map((v) => (v + 0.5) / 64);
/** @param {number} x @param {number} y */
const threshold = (x, y) => /** @type {number} */ (PATTERN[(y & 7) * 8 + (x & 7)]);

/** @type {CanvasRenderingContext2D | undefined} */
let scratch;

/** A sheet of dots. `ink` is a color's place in NAMES plus one, 0 where nothing is drawn; `tone` is 0 to 2. */
class Sheet {
  /** @param {number} w @param {number} h @param {Shape} place @param {number} [behind] columns at the left that no shape reaches */
  constructor(w, h, place, behind = 0) {
    this.behind = behind;
    /** @type {WeakMap<object, { left: number, right: number, top: number, bottom: number }>} */
    this.boxes = new WeakMap();
    this.w = w;
    this.h = h;
    this.ink = new Uint8Array(w * h);
    this.tone = new Uint8Array(w * h);
    this.place = place;
  }
  /** Which dots a shape covers. @param {Shape} shape */
  mask(shape) {
    const { w, h } = this;
    scratch ??= /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d', { willReadFrequently: true }));
    const x = scratch;
    if (x.canvas.width !== w || x.canvas.height !== h) {
      x.canvas.width = w;
      x.canvas.height = h;
    }
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, w, h);
    x.save();
    x.fillStyle = x.strokeStyle = '#fff';
    x.lineCap = x.lineJoin = 'round';
    this.place(x);
    shape(x);
    x.restore();
    // Reading back is the slow part, so leave out the columns only the trail reaches.
    const { behind } = this, wide = w - behind;
    const data = x.getImageData(behind, 0, wide, h).data;
    const out = new Uint8Array(w * h);
    const box = { left: w, right: -1, top: h, bottom: -1 };
    for (let y = 0, from = 3; y < h; y++)
      for (let x = behind; x < w; x++, from += 4) {
        if (/** @type {number} */ (data[from]) <= 120) continue;
        out[y * w + x] = 1;
        if (x < box.left) box.left = x;
        if (x > box.right) box.right = x;
        if (y < box.top) box.top = y;
        box.bottom = y;
      }
    this.boxes.set(out, box);
    return out;
  }
  /** Where a mask or its blur has anything, and `room` dots around it. @param {Uint8Array | Float32Array} on @param {number} room */
  around(on, room) {
    const { left, right, top, bottom } = this.boxes.get(on) ?? { left: 0, right: this.w, top: 0, bottom: this.h };
    return {
      left: Math.max(0, left - room),
      right: Math.min(this.w - 1, right + room),
      top: Math.max(0, top - room),
      bottom: Math.min(this.h - 1, bottom + room),
    };
  }
  /** @param {Uint8Array | Float32Array} from @param {number} radius */
  blur(from, radius) {
    const { w, h } = this;
    const box = this.around(from, radius), { left, right, top, bottom } = box;
    let a = from;
    for (const down of [false, true]) {
      const out = new Float32Array(w * h);
      const length = down ? h : w, step = down ? w : 1, next = down ? 1 : w;
      const [first, end, start, stop] = down ? [left, right, top, bottom] : [top, bottom, left, right];
      for (let q = first; q <= end; q++) {
        // The bottom edge is where the water cuts the picture off, so shade does not gather there.
        const at = (/** @type {number} */ j) =>
          j < 0 || (j >= length && !down) ? 0 : /** @type {number} */ (a[q * next + Math.min(j, length - 1) * step]);
        let sum = 0;
        for (let j = start - radius; j <= start + radius; j++) sum += at(j);
        for (let j = start; j <= stop; j++) {
          out[q * next + j * step] = sum / (2 * radius + 1);
          sum += at(j + radius + 1) - at(j - radius);
        }
      }
      a = out;
    }
    this.boxes.set(a, box);
    return a;
  }
  /** A solid shape. Dots shade the side at `from`, `shade` wide, and a thin line parts it from what it covers.
   * @param {Color} color @param {Shape} shape @param {Paint} [options] */
  add(color, shape, { shade = 0, from = [-0.85, 0.5], seam = true, clip } = {}) {
    const { w, h, ink, tone } = this;
    const covered = this.mask(shape), name = NAMES.indexOf(color) + 1;
    if (clip) for (let i = 0; i < covered.length; i++) if (!clip[i]) covered[i] = 0;
    const radius = Math.max(1, Math.round(shade / 3));
    const soft = shade ? this.blur(this.blur(covered, radius), radius) : null;
    const { left, right, top, bottom } = this.around(covered, 1);
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        const i = y * w + x;
        if (covered[i]) {
          let light = 1;
          if (soft) {
            const sx = Math.round(x + from[0] * shade), sy = Math.min(h - 1, Math.round(y + from[1] * shade));
            const near = sx < 0 || sy < 0 || sx >= w ? 0 : /** @type {number} */ (soft[sy * w + sx]);
            if ((0.62 - near) * 1.7 > threshold(x, y)) light = 0;
          }
          ink[i] = name;
          tone[i] = light;
        } else if (
          seam && ink[i] && (!clip || clip[i]) &&
          ((x && covered[i - 1]) || (x < w - 1 && covered[i + 1]) || covered[i - w] || covered[i + w])
        )
          ink[i] = LINE + 1;
      }
    return covered;
  }
  /** Dark lines, only inside the drawing. @param {Shape} shape */
  line(shape) {
    this.mask(shape).forEach((on, i) => {
      if (on && this.ink[i]) this.ink[i] = LINE + 1;
    });
  }
  /** Recolor the dots of `on` where `amount` passes the pattern. @param {ArrayLike<number>} on @param {Color} color @param {number} tone @param {(i: number) => number} amount */
  sprinkle(on, color, tone, amount) {
    for (let i = 0; i < on.length; i++)
      if (on[i] && amount(i) > threshold(i % this.w, Math.floor(i / this.w))) {
        this.ink[i] = NAMES.indexOf(color) + 1;
        this.tone[i] = tone;
      }
  }
}

/** @param {number} x0 @param {number} y0 @param {number} a @param {number} [b] @returns {Shape} */
const oval = (x0, y0, a, b = a) => (x) => {
  x.beginPath();
  x.ellipse(x0, y0, a, b, 0, 0, TAU);
  x.fill();
};
/** @param {Path2D} p @returns {Shape} */
const fill = (p) => (x) => x.fill(p);

/** What a picture shows. `under` runs from 0, calm, to 1, head tipped back and mouth open.
 * @typedef {{ time: number, lid: number, under: number, sweating: boolean, hat: boolean }} Pose */

/** @param {Sheet} a @param {number} s dots per unit @param {Pose} pose */
function drawTubbie(a, s, pose) {
  const open = pose.under * 0.56;
  /** A line is never thinner than one dot. @param {Path2D} p @param {number} width @returns {Shape} */
  const stroke = (p, width) => (x) => {
    x.lineWidth = Math.max(width, 1.02 / s);
    x.stroke(p);
  };
  /** @param {Shape} shape @returns {Shape} */
  const hinged = (shape) => (x) => {
    x.translate(HINGE.x, HINGE.y);
    x.rotate(open);
    x.translate(-HINGE.x, -HINGE.y);
    shape(x);
  };
  // The pale jaw keeps its shape, and its inner edge fades into the cheek.
  const pale = (/** @type {Uint8Array} */ on, /** @type {Uint8Array} */ jaw, /** @type {Shape} */ inner, /** @type {Shape} */ lit) => {
    const fades = a.mask(inner), above = a.mask(lit);
    const soft = a.blur(a.blur(jaw, Math.round(3 * s)), Math.round(2 * s));
    a.sprinkle(on, 'jaw', 1, (i) => /** @type {number} */ (fades[i] ? /** @type {number} */ (soft[i]) * 1.15 : jaw[i]));
    const name = NAMES.indexOf('jaw') + 1;
    a.sprinkle(a.ink.map((v, i) => (v === name && !above[i] ? 1 : 0)), 'jaw', 0, () => 0.6);
  };

  const head = a.add('body', fill(open ? UPPER : HEAD), { shade: 15 * s });
  if (!open)
    pale(head, a.mask(fill(JAW)), (x) => x.fillRect(30, 54, 37, 40), (x) => {
      x.translate(-1.5, -4.2);
      x.fill(HEAD);
    });
  else {
    const tip = { x: HINGE.x + 32 * Math.cos(open), y: HINGE.y + 32 * Math.sin(open) };
    const inside = a.add('mouth', (x) => {
      x.beginPath();
      x.moveTo(60, 51);
      x.quadraticCurveTo(70, 58, 80, 54);
      x.lineTo(93, 50);
      x.quadraticCurveTo(84, 58, tip.x - 3, tip.y);
      x.lineTo(70, 64);
      x.fill();
    }, { seam: false });
    a.add('tongue', hinged(oval(78, 51.6, 9.5, 4.6)), { seam: false, clip: inside });
    const jaw = a.add('body', hinged(fill(LOWER)), { seam: false });
    pale(jaw, jaw, hinged((x) => x.fillRect(30, 48, 32, 40)), hinged((x) => {
      x.translate(-1.2, -4);
      x.fill(LOWER);
      x.fillRect(30, 40, 36, 60);
    }));
    a.line(hinged(stroke(LOWER_LIP, 1.5)));
    a.line(stroke(LIP, 1.7));
  }
  a.add('shine', stroke(SHINE, 3), { seam: false, clip: head });
  a.sprinkle(a.mask(oval(52, 53, 6, 3)), 'cheek', 1, () => 0.8);
  if (!open) a.line(stroke(SMILE, 2.6));
  a.line(oval(63, 41, 5.4, Math.max(0.8, 6 * pose.lid)));
  if (pose.lid > 0.6) a.add('hat', oval(65, 39, 1.8), { seam: false });
  if (pose.under > 0.5) a.line(stroke(BROW, 2.6));
  if (pose.sweating) {
    a.add('sweat', fill(SWEAT), { shade: 3 * s, from: [-0.7, 0.7] });
    a.add('hat', oval(44.4, 42.6, 1.2), { seam: false });
  }
  // Tipped back, everything from the shoulders down is under water.
  if (pose.under > 0.5) return;
  a.add('white', fill(SHIRT), { shade: 9 * s });
  const collar = a.add('navy', fill(COLLAR), { shade: 10 * s });
  a.add('stripe', stroke(STRIPES, 2.2), { seam: false, clip: collar });
  a.add('red', fill(SCARF), { shade: 3 * s });
  a.add('knot', oval(68, 75, 5));
  if (pose.hat) drawHat(a, s, pose.time);
}

/** @param {Sheet} a @param {number} s @param {number} time */
function drawHat(a, s, time) {
  /** @param {Shape} shape @returns {Shape} */
  const worn = (shape) => (x) => {
    x.translate(59, 21);
    x.rotate(Math.PI / 60);
    x.translate(-52, -21);
    shape(x);
  };
  RIBBONS.forEach((points, n) =>
    a.add('red', worn((x) => {
      const p = points.map(([px, py]) => ({ x: px, y: py + Math.sin(time + px * 0.25 + n * 0.8) * 1.2 * clamp((34 - px) / 20, 0, 1) }));
      x.lineWidth = 4.3;
      x.beginPath();
      p.forEach((to, i) => {
        const from = p[i - 1];
        if (!from) return x.moveTo(to.x, to.y);
        const before = p[i - 2] ?? from, after = p[i + 1] ?? to;
        x.bezierCurveTo(
          from.x + (to.x - before.x) / 6, from.y + (to.y - before.y) / 6,
          to.x - (after.x - from.x) / 6, to.y - (after.y - from.y) / 6, to.x, to.y,
        );
      });
      x.stroke();
    })),
  );
  a.add('hat', worn(fill(CROWN)), { shade: 9 * s });
  const brim = a.add('hat', worn(fill(BRIM)), { shade: 8 * s });
  a.add('band', worn((x) => {
    x.lineWidth = 3;
    x.stroke(BAND);
  }), { seam: false, clip: brim });
  a.add('badge', worn(oval(52, 17, 2.6)));
}

/** Colors stream off the back edge and thin out into single dots.
 * @param {Sheet} a @param {number} until the last column that leaves a trail */
function drawTrail(a, until) {
  const { w, h, ink, tone } = a;
  const strength = new Float32Array(w * h), color = new Uint8Array(w * h);
  const pale = NAMES.indexOf('hat') + 1, white = NAMES.indexOf('white') + 1, jaw = NAMES.indexOf('jaw') + 1, body = NAMES.indexOf('body') + 1;
  for (let i = 0; i < ink.length; i++) {
    const c = ink[i];
    if (!c || c === LINE + 1 || i % w >= until) continue;
    strength[i] = c === pale || c === white ? 0.45 : 1;
    color[i] = c === jaw ? body : c;
  }
  const solid = ink.slice();
  for (let x = w - 2; x >= 0; x--)
    for (let y = 0; y < h; y++) {
      const i = y * w + x;
      if (solid[i]) continue;
      const at = (/** @type {number} */ v) => /** @type {number} */ (strength[clamp(v, 0, h - 1) * w + x + 1]);
      const v = (strength[i] = (at(y) * 0.84 + (at(y - 1) + at(y + 1)) * 0.08) * 0.94);
      const c = (color[i] = color[i + 1] || color[clamp(y - 1, 0, h - 1) * w + x + 1] || color[clamp(y + 1, 0, h - 1) * w + x + 1] || 0);
      if (!c || v < 0.01) continue;
      const streak = 0.6 + 0.4 * Math.sin((y + x * 0.12) * 0.55) * Math.cos(y * 0.21);
      const amount = 0.55 * v * streak * clamp(x / (w * 0.2), 0, 1);
      if (amount <= threshold(x, y)) continue;
      ink[i] = c;
      tone[i] = amount > 0.3 ? 1 : 0;
    }
}

/** @param {HTMLCanvasElement} canvas @param {Sheet} a */
function print(canvas, a) {
  if (canvas.width !== a.w || canvas.height !== a.h) {
    canvas.width = a.w;
    canvas.height = a.h;
  }
  const x = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const image = x.createImageData(a.w, a.h);
  for (let i = 0; i < a.ink.length; i++) {
    const from = /** @type {number} */ (a.ink[i]) * 12 + /** @type {number} */ (a.tone[i]) * 4;
    for (let k = 0; k < 4; k++) image.data[i * 4 + k] = /** @type {number} */ (RGBA[from + k]);
  }
  x.putImageData(image, 0, 0);
}

// The canvas reaches past the 106 by 100 picture: room for the trail behind and the tipped-back head above.
const AREA = { x: -46, y: -34, w: 160, h: 144 };
const canvasOf = (/** @type {HTMLElement} */ host) => /** @type {HTMLCanvasElement} */ (host.querySelector('canvas'));

/** About 130 dots across Tubbie, each a whole number of screen pixels so the pattern stays even. @param {number} size */
function dotFor(size) {
  const ratio = devicePixelRatio || 1;
  return Math.max(1, Math.round((size / 130) * ratio)) / ratio;
}
/** @param {HTMLCanvasElement} canvas @param {number} size @param {number} dot */
function fit({ style }, size, dot) {
  const unit = size / 106;
  style.left = AREA.x * unit + 'px';
  style.top = AREA.y * unit + 'px';
  style.width = Math.round((AREA.w * unit) / dot) * dot + 'px';
  style.height = Math.round((AREA.h * unit) / dot) * dot + 'px';
}

/** One mood being shown. `start` is when it began, 0 until its first frame.
 * @typedef {{ state: number, was: number, start: number, frame: number, size: number, dot: number }} Mood */
/** @type {WeakMap<HTMLElement, Mood>} */
const moods = new WeakMap();

/** @param {HTMLElement} host @param {HTMLElement} cap @param {Mood} mood @param {number} [time] seconds into the mood; without it, the pose it rests in
 * @param {{ bob: number, lid: number, ripple: number }} [floating] where it is on the swell, when a scene keeps it moving */
function paint(host, cap, { state, was, size, dot }, time, floating) {
  const s = size / 106 / dot, still = time === undefined, t = time ?? 9;
  /** @param {Shape} move */
  const sheet = (move) =>
    new Sheet(Math.round(AREA.w * s), Math.round(AREA.h * s), (x) => {
      x.scale(s, s);
      x.translate(-AREA.x, -AREA.y);
      move(x);
    }, under ? 0 : Math.floor((-4 - AREA.x) * s));
  const to = state === 2 ? 1 : 0, from = was === 2 ? 1 : 0;
  const ease = clamp(t / 0.7, 0, 1);
  const under = from + (to - from) * ease * ease * (3 - 2 * ease);
  const bob = floating ? floating.bob : still ? 0 : 0.5 - 0.5 * Math.cos((t / 2.4) * TAU);
  const lid = floating ? floating.lid : !still && t > 2.2 && t < 2.45 ? 0.17 : 1;
  const ripple = floating ? floating.ripple : still ? 0.9 : 0.9 + t * 5;
  // The hat floats on its own while Tubbie is under water and until it is back overhead.
  const adrift = state === 2 || (was === 2 && t < 1.6);
  /** @type {Shape} */
  const sway = (x) => {
    x.translate(63 - 19 * under, 41 - 42 * under - bob * 1.7);
    x.rotate(-0.46 * under - bob * 0.035);
    x.translate(-63, -41);
  };
  const picture = sheet(sway);
  drawTubbie(picture, s, { time: ripple, lid, under, sweating: state === 1, hat: !adrift });
  if (!under) drawTrail(picture, Math.round((64 - AREA.x) * s));
  print(canvasOf(host), picture);
  const hat = sheet((x) => {
    if (state !== 2 && !under) return sway(x);
    x.translate(59 - 22 * under, 21 - 7 * under - bob * 1.5);
    x.rotate(-0.14 * under + bob * 0.09);
    x.translate(-59, -21);
  });
  if (adrift) drawHat(hat, s, ripple);
  print(canvasOf(cap), hat);
}

/**
 * Draws Tubbie and the hat into #tubbie and #cap, `size` pixels wide.
 * A new mood plays for a few seconds and then holds still. With less motion asked for, it only holds still.
 * @param {HTMLElement} root @param {number} state 0 calm, 1 sweating, 2 under water, 3 no reading @param {number} size
 */
export function drawMascot(root, state, size) {
  const host = /** @type {HTMLElement} */ (root.querySelector('#tubbie')), cap = /** @type {HTMLElement} */ (root.querySelector('#cap'));
  const dot = dotFor(size);
  const known = moods.get(host);
  const mood = known ?? { state, was: state, start: 0, frame: 0, size: 0, dot: 0 };
  moods.set(host, mood);
  const changed = !known || known.state !== state, resized = mood.size !== size || mood.dot !== dot;
  if (!changed && !resized) return;
  if (resized) {
    mood.size = size;
    mood.dot = dot;
    for (const canvas of [canvasOf(host), canvasOf(cap)]) fit(canvas, size, dot);
  }
  if (changed) {
    cancelAnimationFrame(mood.frame);
    mood.frame = mood.start = 0;
    mood.was = known ? mood.state : state;
    mood.state = state;
    if (state !== 3 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      let last = 0;
      const step = (/** @type {number} */ now) => {
        mood.start ||= now;
        const time = (now - mood.start) / 1000;
        mood.frame = host.isConnected && time < 4.8 ? requestAnimationFrame(step) : 0;
        if (!mood.frame) return paint(host, cap, mood);
        // Ten drawings a second is enough for dots this size, except while Tubbie goes under or comes up.
        if (time - last < (time < 0.7 && (mood.state === 2 || mood.was === 2) ? 0.05 : 0.1)) return;
        last = time;
        paint(host, cap, mood, time);
      };
      mood.frame = requestAnimationFrame(step);
    }
  }
  paint(host, cap, mood, mood.frame ? (mood.start ? (performance.now() - mood.start) / 1000 : 0) : undefined);
}

/** The drawings of one slow rise and fall, kept so a scene that never stops only copies them.
 * @type {WeakMap<HTMLElement, { size: number, dot: number, drawings: Map<string, HTMLCanvasElement> }>} */
const swells = new WeakMap();
const SWELL = 20;
/**
 * Tubbie afloat in a scene that keeps moving. `phase` 0 to 1 is one rise and
 * fall, and `lid` closes the eye. Says whether Tubbie was free to draw: not
 * while a mood is playing, and not in trouble.
 * @param {HTMLElement} root @param {number} size @param {number} phase @param {number} [lid]
 */
export function floatMascot(root, size, phase, lid = 1) {
  const host = /** @type {HTMLElement} */ (root.querySelector('#tubbie')), cap = /** @type {HTMLElement} */ (root.querySelector('#cap'));
  const known = moods.get(host);
  if (known && (known.frame || known.state !== 0)) return false;
  const dot = dotFor(size), canvas = canvasOf(host);
  let kept = swells.get(host);
  if (kept?.size !== size || kept.dot !== dot) {
    swells.set(host, (kept = { size, dot, drawings: new Map() }));
    for (const c of [canvas, canvasOf(cap)]) fit(c, size, dot);
  }
  const at = Math.floor((((phase % 1) + 1) % 1) * SWELL), key = at + '/' + lid;
  const before = kept.drawings.get(key);
  if (before) {
    const x = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    x.clearRect(0, 0, canvas.width, canvas.height);
    x.drawImage(before, 0, 0);
    return true;
  }
  const turn = (at / SWELL) * TAU;
  paint(host, cap, { state: 0, was: 0, start: 0, frame: 0, size, dot }, undefined, { bob: 0.5 - 0.5 * Math.cos(turn), lid, ripple: turn });
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.getContext('2d')?.drawImage(canvas, 0, 0);
  kept.drawings.set(key, copy);
  return true;
}

/** The calm pose for a still picture, `dots` wide. @param {HTMLCanvasElement} canvas @param {number} dots */
export function portrait(canvas, dots) {
  const s = dots / 106;
  const picture = new Sheet(dots, Math.round(100 * s), (x) => x.scale(s, s));
  drawTubbie(picture, s, { time: 0.9, lid: 1, under: 0, sweating: false, hat: true });
  print(canvas, picture);
}
