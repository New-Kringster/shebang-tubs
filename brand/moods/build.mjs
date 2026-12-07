// Tubbie's moods: one SVG per expression or pose, for empty states, errors,
// not-found pages and the like around the dashboard. Every mood is Tubbie in
// his clawfoot tub (as in the sign-in aquarium), built from the logo's own
// head, belly dots, sailor's top and cap, so they all match the icon.
//
//   node brand/moods/build.mjs          writes brand/moods/*.svg and sheet.html
//   node brand/moods/build.mjs --png    also renders sheet.png (needs tubd's playwright-core and Chrome)
//
// Each mood comes in the release colours (red Tubbie, blue ribbons) and the
// beta colours (blue Tubbie, red ribbons) as <name>-beta.svg.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const INK = '#1f1b1a';
const CREAM = '#f4f1ec';
const SHADE = '#e0d8cb';
const NAVY = '#203a7c';
const WATER = '#9fd3e4';
const GOLD = '#ffcf3a';

const CHANNELS = {
  release: { body: '#ff4632', belly: '#ff7865', ribbon: '#3a86ff' },
  beta: { body: '#3a86ff', belly: '#7cb0ff', ribbon: '#ff4632' },
};

// The logo's drawing, in its 64-unit space (brand/tubbie.svg).
const HEAD =
  'M0 64C0.6 50 3.6 36 9.6 26.5C15.2 18 22.6 11.5 31.6 9.4C39.6 7.6 46.6 9.6 50.2 14.6C51.2 16 51.8 17.4 53.4 17.4C55.8 17.1 58.4 16 60.4 15.8C62.4 15.6 63.4 17.2 62.9 18.6C62.6 19.4 62.2 19.9 61.6 20.2C62.8 20.8 63 22.4 61.8 23.3C59.2 25.2 54.8 26.6 50.6 28.4C45.4 30.8 41.6 34.6 39.6 40C38.2 44 38 49 38.4 53.6C38.8 57.6 39.6 61 40.4 64Z';
const NECK = 'M-2 28.6C12 30.4 28 33.6 42 37.4';
const TOP_FRONT = `${NECK}C42.8 40 42.6 44 42.4 48.4C42.2 52.6 42.8 56.6 43.6 60L44 80L-6 80Z`;
const COLLAR = `${NECK}L41.8 40.8C33.6 40 25.6 41 18.4 41.4L16.8 50L-2 51.6Z`;
const STRIPES = ['M39.6 39.4C31.8 38.8 24.8 39.8 16.6 39.8L15.2 48.2L-2 49.8', 'M38.8 38C30.8 37.4 24 38.2 15 37.8L13.6 46.2L-2 47.8'];
const TAILS = ['M39.8 42.8L36.6 51.2L39.8 50.8L41.4 43.8Z', 'M41.4 43L45.4 50L42.4 51.2L40.2 43.8Z'];
const RIBBONS = ['M-10.8 -3.2C-15 -5.6 -17.6 -1.6 -21 -2.6C-23.4 -3.3 -24.6 -5.4 -27.4 -4.8', 'M-10.4 -0.6C-14.2 1.2 -16.6 4.4 -20 3.6C-22.4 3 -23.6 1.4 -26.2 2.4'];
const BELLY_MASK = 'M44.2 21.6C45.2 22.6 46.6 23 48.4 22.7C52.6 21.9 57.4 21 61.4 20.3L66 19.6V-2H44.2Z';
// The belly's halftone dots, lifted from the icon so they stay the same.
const DOTS = readFileSync(join(here, '..', 'tubbie.svg'), 'utf8').match(/<g mask="url\(#m\)" fill="#ff7865">(.*?)<\/g>/)?.[1];
if (!DOTS) throw new Error('belly dots not found in brand/tubbie.svg');

const line = (d, w = 1.1, color = INK, extra = '') =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}"${extra.includes('stroke-linecap') ? '' : ' stroke-linecap="round"'} stroke-linejoin="round"${extra}/>`;
const shape = (d, fill, extra = '') => `<path d="${d}" fill="${fill}" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"${extra}/>`;
/** A stroke with a dark outline, the way the cap's ribbons are drawn. */
const inked = (d, color, w = 2.2) => line(d, w + 1.4) + line(d, w, color);

// ---------------------------------------------------------------- the face

const EYES = {
  open: `<circle cx="40" cy="19.6" r="2" fill="${INK}"/>`,
  bright: `<circle cx="40" cy="19.6" r="2.1" fill="${INK}"/><circle cx="40.8" cy="18.7" r="0.7" fill="#fff"/>`,
  up: `<circle cx="40.3" cy="19.2" r="2.1" fill="${INK}"/><circle cx="41" cy="18.1" r="0.75" fill="#fff"/>`,
  wide: `<circle cx="40" cy="19.4" r="2.9" fill="#fff" stroke="${INK}" stroke-width="1.1"/><circle cx="40.6" cy="19.2" r="1.5" fill="${INK}"/>`,
  happy: line('M37.7 20.6Q40 17.2 42.3 20.6', 1.5),
  shut: line('M37.7 19.2Q40 21.8 42.3 19.2', 1.5),
  // Half-lidded and heavy: the lower half of the eye under a lid that sags toward his snout.
  droopy: `<path d="M37.9 20.3L42.1 18.9A2.2 2.2 0 0 1 37.9 20.3Z" fill="${INK}"/>${line('M37.3 20.5L42.7 18.7', 1.3)}`,
  squint: line('M37.8 19.8L42.2 19.8', 1.5),
};

const BROWS = {
  none: '',
  worried: line('M37.4 16.2Q39.8 15.6 42.4 14.2', 1.2),
  sad: line('M37.2 15.4Q39.6 15.6 42.4 13.6', 1.2),
  firm: line('M37.4 14.6Q40 15.2 42.6 16.4', 1.2),
  raised: line('M37.2 15.2Q39.8 12.8 42.8 14.2', 1.2),
  puzzled: line('M37.4 15.8Q40 14.2 42.6 13.2', 1.2),
};

/** Mouths run back along his beak from its tip to the corner, like the logo's smile. */
const MOUTHS = {
  smile: line('M61.4 20.3C57.4 21 52.6 21.9 48.4 22.7C46.6 23 45.2 22.6 44.2 21.6', 1.4),
  grin: line('M61.4 20.3C57.4 21 52.6 22 48.4 22.9C46.2 23.3 44.6 22.6 43.4 20.8', 1.5),
  flat: line('M61.4 20.3C57.4 21 52.6 21.9 48.4 22.6C46.8 22.8 45.6 22.8 44.6 22.6', 1.4),
  frown: line('M61.4 20.3C57.4 21 52.6 21.9 48.4 22.7C46.6 23 45.2 23.4 44.4 24.4', 1.4),
  wobbly: line('M61.4 20.3C58.4 20.8 56 21.8 53.8 21.6C51.8 21.4 50.2 22.8 48.2 22.8C46.6 22.8 45.4 23.4 44.6 24.2', 1.4),
  open: `<path d="M59.8 20.6C55.6 21.3 50.8 22.2 46.6 22.7C48.2 26.4 55.2 25.6 59.8 20.6Z" fill="#5a1a14" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/><path d="M49 24.2C51.4 25.2 54.2 24.6 56 23.2" fill="none" stroke="#ff8a9a" stroke-width="1.2" stroke-linecap="round"/>`,
  oh: `<ellipse cx="48.6" cy="23.6" rx="1.7" ry="1.4" fill="#5a1a14" stroke="${INK}" stroke-width="1.1"/>${line('M61.4 20.3C57.4 21 53.6 21.8 50.6 22.6', 1.4)}`,
};

const BLUSH = `<ellipse cx="45.6" cy="26.2" rx="2.6" ry="1.4" fill="#ffb4a8" opacity="0.8"/>`;

/** Where the cap sits: [x, y, turn] for its centre, as on the logo by default. */
const CAPS = {
  on: [39.4, 11.2, 8],
  jaunty: [38.4, 10.4, -4],
  slipped: [41.2, 13.4, 21],
  eyes: [41.2, 16.4, 17],
  popped: [37.4, 0.8, -16],
};

/** @param {keyof typeof CAPS} at @param {string} ribbon */
function cap(at, ribbon) {
  const [x, y, turn] = CAPS[at];
  return `<g transform="translate(${x} ${y}) rotate(${turn})">
${RIBBONS.map((r) => line(r, 3.6, INK, ' stroke-linecap="butt"') + line(r, 2.2, ribbon, ' stroke-linecap="butt"')).join('')}
<path d="M-13.6 -6.8Q0 -12.6 13.6 -6.8Q0 -9.6 -13.6 -6.8Z" fill="#d9d2c8" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"/>
<path d="M-6.6 -8.6C-6.8 -12.2 -3.4 -13 0 -13C3.4 -13 6.8 -12.2 6.6 -8.6Z" fill="${CREAM}" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"/>
<path d="M-10.2 0.9Q0 -2.6 10.2 0.9L13.6 -6.8Q0 -9.8 -13.6 -6.8Z" fill="${CREAM}" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"/>
${line('M-11.6 -3.4Q0 -6.6 11.6 -3.4', 0.9, '#d9d2c8')}
</g>`;
}

// ---------------------------------------------------------------- the tub

// The tub's opening is an ellipse: rim at y 47, his chest at the waterline.
const TUB = { cx: 26, y: 47, rx: 38, ry: 5, inner: 35.4, innerRy: 3.6, bottom: 64 };
const L = TUB.cx - TUB.rx;
const R = TUB.cx + TUB.rx;
const IL = TUB.cx - TUB.inner;
const IR = TUB.cx + TUB.inner;

const tubBack = () =>
  `<ellipse cx="${TUB.cx}" cy="${TUB.y}" rx="${TUB.rx}" ry="${TUB.ry}" fill="${CREAM}" stroke="${INK}" stroke-width="1.1"/>` +
  `<ellipse cx="${TUB.cx}" cy="${TUB.y}" rx="${TUB.inner}" ry="${TUB.innerRy}" fill="${WATER}" stroke="${INK}" stroke-width="0.9"/>`;

/** Water in front of him, so he sits in it rather than on it. */
const waterFront = () =>
  `<path d="M${IL} ${TUB.y}A${TUB.inner} ${TUB.innerRy} 0 0 0 ${IR} ${TUB.y}Z" fill="${WATER}"/>` +
  line(`M${IL + 4} ${TUB.y + 0.4}H${IR - 4}`, 0.7, '#d4eef6', ' opacity="0.9"');

function tubFront() {
  const body = `M${L} ${TUB.y}H${IL}A${TUB.inner} ${TUB.innerRy} 0 0 0 ${IR} ${TUB.y}H${R}C${R} ${TUB.y + 12} ${R - 8} ${TUB.bottom} ${R - 20} ${TUB.bottom}H${L + 20}C${L + 8} ${TUB.bottom} ${L} ${TUB.y + 12} ${L} ${TUB.y}Z`;
  const foot = (x, flip) =>
    `<path transform="translate(${x} ${TUB.bottom - 1}) scale(${flip} 1)" d="M-3.4 0C-3.6 2.4 -2.8 4.2 -1.2 5.2C-0.2 5.8 1.4 5.8 2.4 5.2L4 5.2C4.4 4.4 3.8 3.8 3 3.8C1.8 3.6 1.4 2 1.6 0Z" fill="${GOLD}" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"/>`;
  return (
    foot(L + 13, -1) +
    foot(R - 13, 1) +
    shape(body, CREAM) +
    line(`M${L + 0.8} ${TUB.y + 0.6}A${TUB.rx - 0.8} ${TUB.ry - 0.2} 0 0 0 ${R - 0.8} ${TUB.y + 0.6}`, 0.9, SHADE) +
    // The enamel's shading along the bottom.
    `<path d="M${L + 3} ${TUB.y + 13}C${L + 7} ${TUB.bottom - 2.6} ${L + 14} ${TUB.bottom - 1.2} ${L + 22} ${TUB.bottom - 1.2}H${R - 22}C${R - 14} ${TUB.bottom - 1.2} ${R - 7} ${TUB.bottom - 2.6} ${R - 3} ${TUB.y + 13}" fill="none" stroke="${SHADE}" stroke-width="2" stroke-linecap="round"/>`
  );
}

// ---------------------------------------------------------------- his arms

/**
 * An arm out of the water: his sailor's sleeve from `base` through `elbow`
 * to a navy cuff, then his flipper at `turn` degrees. `hold` is drawn at the
 * flipper's tip, in the flipper's own units (x along it).
 */
function arm({ base, elbow, cuff, turn, hold = '' }, c) {
  const [bx, by] = base;
  const [ex, ey] = elbow;
  const [cx, cy] = cuff;
  const len = Math.hypot(cx - ex, cy - ey);
  const ux = (cx - ex) / len;
  const uy = (cy - ey) / len;
  const sleeve = `M${bx} ${by}Q${ex} ${ey} ${cx} ${cy}`;
  const band = `M${cx - ux * 1.4} ${cy - uy * 1.4}L${cx + ux * 1.4} ${cy + uy * 1.4}`;
  const tip = [cx + ux * 1.5, cy + uy * 1.5];
  return `<g>
${line(sleeve, 8.4)}${line(sleeve, 6.2, CREAM)}
${line(band, 9.4, INK, ' stroke-linecap="butt"')}${line(band, 7.2, NAVY, ' stroke-linecap="butt"')}
<g transform="translate(${tip[0].toFixed(2)} ${tip[1].toFixed(2)}) rotate(${turn}) scale(1.3)">
${shape('M0 -2.6C3.8 -3.6 8.4 -3.2 11.8 -1C12.8 -0.2 12.6 1.2 11.4 1.3C7.8 1.7 3.8 2.1 0 2.8Z', c.body)}
${hold}
</g></g>`;
}

// ---------------------------------------------------------------- props

const sparkle = (x, y, s, fill = GOLD) =>
  `<path transform="translate(${x} ${y})" d="M0 ${-s}C${s * 0.18} ${-s * 0.18} ${s * 0.18} ${-s * 0.18} ${s} 0C${s * 0.18} ${s * 0.18} ${s * 0.18} ${s * 0.18} 0 ${s}C${-s * 0.18} ${s * 0.18} ${-s * 0.18} ${s * 0.18} ${-s} 0C${-s * 0.18} ${-s * 0.18} ${-s * 0.18} ${-s * 0.18} 0 ${-s}Z" fill="${fill}" stroke="${INK}" stroke-width="1" stroke-linejoin="round"/>`;

const question = (x, y, k = 1, turn = 0) =>
  `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${k})">${inked('M-2.6 -3.4C-2.6 -6.6 2.8 -6.8 2.8 -3.4C2.8 -1 0 -0.6 0 1.8', CREAM, 2.2)}<circle cx="0" cy="5" r="1.5" fill="${CREAM}" stroke="${INK}" stroke-width="0.8"/></g>`;

const zee = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})">${inked('M-2.4 -2.4H2.4L-2.4 2.4H2.4', CREAM, 1.5)}</g>`;

const drop = (x, y, k = 1, turn = 0, fill = WATER) =>
  `<path transform="translate(${x} ${y}) rotate(${turn}) scale(${k})" d="M0 -3.6C1.4 -1.6 2.4 -0.2 2.4 1.2C2.4 2.6 1.3 3.6 0 3.6C-1.3 3.6 -2.4 2.6 -2.4 1.2C-2.4 -0.2 -1.4 -1.6 0 -3.6Z" fill="${fill}" stroke="${INK}" stroke-width="0.9" stroke-linejoin="round"/>`;

const bubble = (x, y, r) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${WATER}" fill-opacity="0.35" stroke="${WATER}" stroke-width="${Math.max(0.8, r * 0.18)}"/><path d="M${x - r * 0.5} ${y - r * 0.15}A${r * 0.55} ${r * 0.55} 0 0 1 ${x - r * 0.1} ${y - r * 0.55}" fill="none" stroke="#fff" stroke-width="${Math.max(0.6, r * 0.14)}" stroke-linecap="round"/>`;

const swoosh = (d) => line(d, 1.2, CREAM, ' opacity="0.75"');

/** A sigh, puffed out past his beak. */
const sigh = (x, y) => `<path transform="translate(${x} ${y})" d="M-3 0C-3 -2.4 0 -3.2 1 -1.6C2 -3.6 5.4 -3 5.4 -0.6C7.4 -0.4 7.4 2.6 5.2 2.8H-1.4C-3 2.8 -3.6 1.4 -3 0Z" fill="${CREAM}" fill-opacity="0.85" stroke="${INK}" stroke-width="0.9" stroke-linejoin="round"/>`;

function cloud(x, y) {
  const puff = 'M-8 3C-11 3 -11.6 -1.4 -8.4 -2C-8.2 -5.6 -3.6 -6.6 -2 -3.8C-0.6 -7.8 6 -7.2 6 -2.6C9.4 -3 10.4 2.6 7 3Z';
  const rain = [-7, -1.4, 4.2].map((dx, i) => drop(x + dx, y + 10 + (i % 2) * 3.4, 0.8, 18, '#7cb0ff')).join('');
  return `${rain}<path transform="translate(${x} ${y}) scale(1.35)" d="${puff}" fill="#8e97a6" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"/>${line(`M${x - 8} ${y + 1}C${x - 4} ${y + 2.2} ${x + 3} ${y + 2.2} ${x + 7} ${y + 0.6}`, 0.9, '#a9b1bd')}`;
}

function confetti() {
  const bits = [
    [16, -8, 30, '#3a86ff'], [26, -14, -20, GOLD], [52, -10, 50, '#ff4632'], [66, -2, 10, '#80d6ac'],
    [-12, 4, -40, '#80d6ac'], [72, 14, -30, GOLD], [44, -15, 15, '#f4f1ec'], [-16, 22, 20, '#ff4632'],
    [-4, -12, 60, GOLD], [62, -13, -50, '#3a86ff'], [76, 28, 35, '#ff4632'], [-18, -6, 10, '#3a86ff'],
  ];
  return bits.map(([x, y, t, f]) => `<rect x="-2.2" y="-1.2" width="4.4" height="2.4" rx="0.5" transform="translate(${x} ${y}) rotate(${t})" fill="${f}" stroke="${INK}" stroke-width="0.6"/>`).join('');
}

// Things he holds, in his flipper's units: the tip is near x 11, pointing along +x.
const HOLD = {
  wrench: `<g transform="translate(9.6 0) rotate(90) translate(0 -7.4)">${shape('M-1.3 -1L-1.3 10.6C-1.3 11.6 1.3 11.6 1.3 10.6L1.3 -1Z', '#c9d1db')}${shape('M-3.6 -1.6C-4.2 -5.4 -1.6 -7.8 1.4 -7.6L-0.4 -4.6L1.2 -2.6L4.2 -3.6C4.6 -0.6 2.2 1.6 -1 1.2C-2.4 1 -3.4 0 -3.6 -1.6Z', '#c9d1db')}</g>`,
  key: `<g transform="translate(10 -1) rotate(-40)"><circle cx="0" cy="-3" r="3.2" fill="${GOLD}" stroke="${INK}" stroke-width="1.1"/><circle cx="0" cy="-3.4" r="1.1" fill="${INK}"/>${shape('M-0.9 -0.2V9.4H0.9V7.6H2.8V6H0.9V4.6H2.4V3.2H0.9V-0.2Z', GOLD)}</g>`,
  plug: `<g transform="translate(10 0.4) rotate(70) scale(0.8)">${line('M0 6C0 12 6 14 9 20', 3.4)}${line('M0 6C0 12 6 14 9 20', 1.8, '#4a4441')}${shape('M-3.2 -2.6H3.2V3.6C3.2 5.2 2 6.2 0 6.2C-2 6.2 -3.2 5.2 -3.2 3.6Z', '#c9d1db')}${shape('M-2 -2.6V-6.2H-0.8V-2.6Z', GOLD)}${shape('M0.8 -2.6V-6.2H2V-2.6Z', GOLD)}</g>`,
};

function spyglass() {
  // Up to his eye and out past his beak, tipped up toward the horizon he is scanning.
  const seg = (x0, x1, r, fill) => shape(`M${x0} ${-r}H${x1}V${r}H${x0}Z`, fill);
  const ring = (x, r) => shape(`M${x - 0.9} ${-r}H${x + 0.9}V${r}H${x - 0.9}Z`, GOLD);
  return `<g transform="translate(41.6 18.4) rotate(-24) scale(1.3)">${seg(1, 8, 1.8, NAVY)}${seg(8, 15, 2.4, NAVY)}${seg(15, 23, 3.1, NAVY)}${ring(8, 2.6)}${ring(15, 3.2)}${ring(23, 3.8)}<ellipse cx="24" cy="0" rx="0.9" ry="3.1" fill="#bfe6f2" stroke="${INK}" stroke-width="0.9"/></g>`;
}

function map() {
  // A chart held up in front of him, three panels with folds, a dotted course that loops back on itself and a treasure X.
  return `<g transform="translate(58 33) rotate(-10)">
${shape('M-12 -9L-4 -7.6L4 -9.4L12 -7.8L12 8.6L4 7L-4 8.8L-12 7.2Z', CREAM)}
<path d="M-4 -7.6L4 -9.4L4 7L-4 8.8Z" fill="${SHADE}"/>
${line('M-4 -7.6V8.8M4 -9.4V7', 0.8)}
${shape('M-12 -9L-4 -7.6L4 -9.4L12 -7.8L12 8.6L4 7L-4 8.8L-12 7.2Z', 'none')}
<path d="M-9 4C-7 0 -3 3 -1 0C1 -3 -3 -5 0 -6C3 -7 6 -2 4 1C2 4 7 5 8 2" fill="none" stroke="#ff4632" stroke-width="1" stroke-dasharray="1.6 1.4" stroke-linecap="round"/>
${line('M7.6 -5.4L10.2 -2.8M10.2 -5.4L7.6 -2.8', 1.1, '#ff4632')}
</g>`;
}

function lifeRing(x, y) {
  const r = 8;
  const w = 3.6;
  const seg = (a0, a1, color) => {
    const p = (a, rr) => [x + rr * Math.cos((a * Math.PI) / 180), y + rr * Math.sin((a * Math.PI) / 180)].map((v) => v.toFixed(2)).join(' ');
    return `<path d="M${p(a0, r + w / 2)}A${r + w / 2} ${r + w / 2} 0 0 1 ${p(a1, r + w / 2)}L${p(a1, r - w / 2)}A${r - w / 2} ${r - w / 2} 0 0 0 ${p(a0, r - w / 2)}Z" fill="${color}"/>`;
  };
  return `${[0, 1, 2, 3].map((i) => seg(i * 90 - 20, i * 90 + 70, i % 2 ? '#ff4632' : CREAM)).join('')}
<circle cx="${x}" cy="${y}" r="${r + w / 2}" fill="none" stroke="${INK}" stroke-width="1.1"/><circle cx="${x}" cy="${y}" r="${r - w / 2}" fill="none" stroke="${INK}" stroke-width="1.1"/>`;
}

function padlock(x, y) {
  return `<g transform="translate(${x} ${y}) rotate(8)">${inked('M-3.2 -1V-4C-3.2 -8.4 3.2 -8.4 3.2 -4V-1', '#c9d1db', 1.6)}${shape('M-5 -1.4H5V7C5 7.8 4.4 8.4 3.6 8.4H-3.6C-4.4 8.4 -5 7.8 -5 7Z', GOLD)}<circle cx="0" cy="2.6" r="1.2" fill="${INK}"/>${line('M0 3V5.4', 1.2)}</g>`;
}

const duck = (x, y) =>
  `<g transform="translate(${x} ${y})">${shape('M-6.4 0C-6.8 -3 -4 -4.2 -1.4 -3.4C-1.8 -6.4 0.6 -8.6 3 -8C5.4 -7.4 5.8 -4.6 4.6 -3C6.4 -3.4 7.4 -2.6 7 -0.6C6.6 1.6 3.8 2.6 0 2.6C-3.6 2.6 -6.2 2 -6.4 0Z', GOLD)}${shape('M5 -6.4C6.6 -6.8 8 -6.2 8.4 -5.4C7.6 -4.6 6 -4.4 4.8 -4.8Z', '#ff8a3a')}<circle cx="3.4" cy="-6" r="0.75" fill="${INK}"/>${line('M-2.6 -1.4C-1 -0.2 1.4 -0.2 2.6 -1.4', 0.9, '#e3a91f')}</g>`;

// ---------------------------------------------------------------- the moods

/**
 * A mood: his face, cap, how he sits (a nudge and a lean about his waterline),
 * his arm if one is up, and what is around him behind (`back`) and in front
 * (`front`).
 * @typedef {{ title: string, use: string, eye: keyof typeof EYES, brow?: keyof typeof BROWS,
 *   mouth: keyof typeof MOUTHS, cap?: keyof typeof CAPS, blush?: boolean, lean?: number, dx?: number, dy?: number,
 *   arm?: (c: any) => string, back?: (c: any) => string, front?: (c: any) => string }} Mood
 */

/** @type {Record<string, Mood>} */
const MOODS = {
  hello: {
    title: 'Hello',
    use: 'Sign-in, first run, onboarding',
    eye: 'happy',
    mouth: 'grin',
    blush: true,
    lean: -3,
    arm: (c) => arm({ base: [34, 49], elbow: [52, 48], cuff: [61, 38], turn: -84 }, c),
    back: () => swoosh('M71 20Q75 25 73 31') + swoosh('M75 16Q81 24 78 33'),
  },
  happy: {
    title: 'Happy',
    use: 'Something worked; all healthy',
    eye: 'happy',
    mouth: 'smile',
    blush: true,
    cap: 'jaunty',
    lean: -4,
    back: () => sparkle(60, 4, 3.4) + sparkle(68, 12, 2.2) + sparkle(-4, 14, 2.6, CREAM),
  },
  celebrate: {
    title: 'Celebrate',
    use: 'First deploy, a big step done',
    eye: 'happy',
    mouth: 'open',
    blush: true,
    cap: 'popped',
    lean: -8,
    dy: -2,
    arm: (c) => arm({ base: [36, 49], elbow: [58, 50], cuff: [66, 36], turn: -78 }, c),
    back: () => confetti() + swoosh('M33 6Q37 5 40 7') + swoosh('M34 10Q37 9.4 39.4 10.6'),
  },
  disappointed: {
    title: 'Disappointed',
    use: 'An error; a deploy that failed',
    eye: 'droopy',
    mouth: 'frown',
    cap: 'slipped',
    lean: 10,
    dy: 2,
    back: () => cloud(24, -6),
    front: () => sigh(70, 30),
  },
  lost: {
    title: 'Lost',
    use: 'Not found (404); a missing tub or page',
    eye: 'bright',
    brow: 'puzzled',
    mouth: 'wobbly',
    lean: 6,
    arm: (c) => arm({ base: [33, 49], elbow: [46, 46], cuff: [48, 39], turn: -18 }, c),
    front: () => map(),
    back: () => question(18, -4, 1.2, -12) + question(6, 4, 0.8, 10),
  },
  searching: {
    title: 'Searching',
    use: 'A search with no results; looking for something',
    eye: 'squint',
    brow: 'firm',
    mouth: 'flat',
    lean: -2,
    arm: (c) => arm({ base: [33, 49], elbow: [48, 42], cuff: [50, 31], turn: -66 }, c),
    front: () => spyglass(),
  },
  empty: {
    title: 'Empty',
    use: 'Nothing here yet (no tubs, an empty list)',
    eye: 'bright',
    brow: 'raised',
    mouth: 'smile',
    dy: 24,
    lean: -2,
    front: () => duck(0, 46.6),
  },
  thinking: {
    title: 'Thinking',
    use: 'Loading, checking, waiting on something',
    eye: 'up',
    brow: 'raised',
    mouth: 'flat',
    lean: -6,
    arm: (c) => arm({ base: [33, 49], elbow: [44, 44], cuff: [45, 35], turn: -44 }, c),
    back: () => bubble(52, 4, 2) + bubble(58, -2, 2.8) + bubble(66, -9, 3.8),
  },
  sleeping: {
    title: 'Sleeping',
    use: 'A paused or stopped tub',
    eye: 'shut',
    mouth: 'smile',
    cap: 'eyes',
    lean: -16,
    dy: 3,
    back: () => zee(52, 6, 0.7) + zee(59, -1, 0.95) + zee(67, -9, 1.25),
  },
  working: {
    title: 'Working',
    use: 'Deploying, building, updating',
    eye: 'open',
    brow: 'firm',
    mouth: 'flat',
    arm: (c) => arm({ base: [34, 49], elbow: [50, 48], cuff: [56, 39], turn: -40, hold: HOLD.wrench }, c),
    back: () => drop(57, 6, 0.9, 24) + swoosh('M58 0Q62 -2 65 1') + swoosh('M74 18Q78 22 77 27'),
  },
  surprised: {
    title: 'Surprised',
    use: 'Something unexpected; are you sure?',
    eye: 'wide',
    brow: 'raised',
    mouth: 'oh',
    cap: 'popped',
    dy: -1,
    back: () => swoosh('M34 7V11') + swoosh('M39 6V10') + swoosh('M29 9V12.6') + drop(-2, 30, 0.8, -30) + drop(66, 32, 0.9, 30) + drop(70, 40, 0.6, 40),
  },
  offline: {
    title: 'Offline',
    use: 'Lost connection; a machine or tunnel is down',
    eye: 'open',
    brow: 'worried',
    mouth: 'wobbly',
    lean: 3,
    arm: (c) => arm({ base: [34, 49], elbow: [50, 48], cuff: [56, 39], turn: -34, hold: HOLD.plug }, c),
    back: () => drop(57, 6, 0.9, 24),
  },
  locked: {
    title: 'Locked',
    use: 'Sign in needed; not allowed',
    eye: 'open',
    brow: 'firm',
    mouth: 'flat',
    arm: (c) => arm({ base: [34, 49], elbow: [50, 48], cuff: [56, 39], turn: -40, hold: HOLD.key }, c),
    back: () => padlock(72, 8),
  },
  help: {
    title: 'Help',
    use: 'Guides, docs, getting help',
    eye: 'bright',
    mouth: 'smile',
    blush: true,
    lean: -2,
    arm: (c) => arm({ base: [34, 49], elbow: [52, 48], cuff: [60, 39], turn: -50 }, c),
    front: () => lifeRing(73, 29),
  },
};

const VIEW = '-22 -18 104 90';

/** @param {string} name @param {Mood} m @param {keyof typeof CHANNELS} channel */
function draw(name, m, channel) {
  const c = CHANNELS[channel];
  const id = `tubbie-${name}${channel === 'beta' ? '-beta' : ''}`;
  const pose = `translate(${m.dx ?? 0} ${m.dy ?? 0}) rotate(${m.lean ?? 0} 22 47)`;
  // Him from the waterline up: anything lower is under the tub's front anyway, and a low pose must not poke out below it.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${VIEW}" role="img" aria-label="Tubbie: ${m.title.toLowerCase()}">
<defs>
<clipPath id="${id}-head"><path d="${HEAD}"/></clipPath>
<clipPath id="${id}-above"><rect x="-40" y="-40" width="160" height="${40 + TUB.y + TUB.ry}"/></clipPath>
<mask id="${id}-belly" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><rect width="64" height="64" fill="#fff"/><path d="${BELLY_MASK}" fill="#000"/></mask>
</defs>
${m.back?.(c) ?? ''}
${tubBack()}
<g clip-path="url(#${id}-above)"><g transform="${pose}">
<path fill="${c.body}" d="${HEAD}" stroke="${INK}" stroke-width="1.1"/>
<g clip-path="url(#${id}-head)"><g mask="url(#${id}-belly)" fill="${c.belly}">${DOTS}</g>
<path d="${TOP_FRONT}" fill="${CREAM}"/></g>
${TAILS.map((d) => shape(d, c.ribbon)).join('')}
<rect x="-2.2" y="-1.8" width="4.4" height="3.6" rx="1.1" transform="translate(40.8 41.6) rotate(14)" fill="${c.ribbon}" stroke="${INK}" stroke-width="1.1" stroke-linejoin="round"/>
<g clip-path="url(#${id}-head)">${shape(COLLAR, NAVY)}${STRIPES.map((d) => line(d, 0.8, CREAM)).join('')}</g>
<g clip-path="url(#${id}-head)">${line(NECK, 1.6)}</g>
${m.blush ? BLUSH : ''}
${MOUTHS[m.mouth]}
${EYES[m.eye]}
${BROWS[m.brow ?? 'none']}
${cap(m.cap ?? 'on', c.ribbon)}
</g></g>
${m.arm?.(c) ?? ''}
${waterFront()}
${tubFront()}
${m.front?.(c) ?? ''}
</svg>
`;
}

for (const [name, m] of Object.entries(MOODS)) {
  writeFileSync(join(here, `${name}.svg`), draw(name, m, 'release'));
  writeFileSync(join(here, `${name}-beta.svg`), draw(name, m, 'beta'));
}

// A contact sheet: every mood with where it belongs, on the dashboard's dark ground.
const cards = (suffix) =>
  Object.entries(MOODS)
    .map(([name, m]) => `<figure><img src="${name}${suffix}.svg" alt="Tubbie: ${m.title}"><figcaption><b>${m.title}</b><span>${name}${suffix}.svg</span><em>${m.use}</em></figcaption></figure>`)
    .join('\n');
writeFileSync(
  join(here, 'sheet.html'),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tubbie's moods</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=Archivo:wght@400;600;700&display=swap');
body { margin: 0; padding: 48px; background: oklch(0.135 0.006 22); color: oklch(0.97 0.004 30); font: 15px/1.4 Archivo, system-ui, sans-serif; }
h1 { margin: 0 0 4px; font-size: 30px; } p.lede { margin: 0 0 32px; color: oklch(0.8 0.008 30); }
h2 { margin: 40px 0 16px; font-size: 18px; color: oklch(0.8 0.008 30); font-weight: 600; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; }
figure { margin: 0; padding: 18px 18px 16px; background: oklch(0.175 0.007 22); border: 1px solid oklch(1 0 0 / 0.09); border-radius: 16px; }
img { display: block; width: 100%; aspect-ratio: 104 / 90; }
figcaption { display: grid; gap: 2px; margin-top: 10px; } figcaption span { color: oklch(0.68 0.01 30); font-size: 12px; font-family: ui-monospace, monospace; }
figcaption em { font-style: normal; color: oklch(0.8 0.008 30); font-size: 13px; }
.sizes { display: flex; flex-wrap: wrap; gap: 24px; align-items: end; } .sizes img { width: auto; }
</style></head><body>
<h1>Tubbie's moods</h1>
<p class="lede">Tubbie in his tub, for the moments around the dashboard. Red for releases; each has a blue -beta twin.</p>
<div class="grid">${cards('')}</div>
<h2>Small sizes</h2>
<div class="sizes">${['disappointed', 'lost', 'empty', 'sleeping'].flatMap((n) => [160, 96, 64].map((s) => `<img src="${n}.svg" style="height:${s}px">`)).join('')}</div>
<h2>Beta</h2>
<div class="grid">${cards('-beta')}</div>
</body></html>
`,
);
console.log(`wrote ${Object.keys(MOODS).length * 2} moods and sheet.html to ${here}`);

if (process.argv.includes('--png')) {
  const require = createRequire(join(here, '..', '..', 'tubd', 'package.json'));
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  await page.goto(`file://${join(here, 'sheet.html')}`);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: join(here, 'sheet.png'), fullPage: true });
  await browser.close();
  console.log('wrote sheet.png');
}
