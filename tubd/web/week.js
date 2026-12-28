// Where the parts of this instance's scene stand, and its week of CPU as a sea level.
import { clamp } from './dots.js';

export const WEEK = 7 * 24 * 3600_000;

/** Where everything stands on a card this size, in CSS pixels. @param {number} width @param {number} [height] */
export function layout(width, height) {
  const phone = width < 560, wide = width >= 860;
  const tall = height ?? (phone ? 650 : wide ? 600 : 650);
  const size = phone ? 158 : wide ? 250 : 210;
  // The surface at 0% and at the top of the scale.
  const [low, high] = phone ? [352, 262] : [tall * 0.575, tall * 0.4];
  const left = width - size - (phone ? 18 : wide ? 96 : 40);
  // The week runs the whole width, so the present is the right edge.
  return { width, height: tall, phone, wide, pad: phone ? 20 : 32, size, left, low, high, now: width };
}
/** @typedef {ReturnType<typeof layout>} Layout */

/** The top of the scale: at least 30%, so a quiet machine has a calm sea. @param {number[]} cpu @param {number | null} now */
export function scaleTop(cpu, now) {
  const most = Math.max(30, ...cpu, (now ?? 0) * 100);
  return [30, 50, 75, 100].find((v) => v >= most) ?? 100;
}

/**
 * The week as one level for each of `columns`, 0-1 of the scale, and whether
 * it was read. Between readings too far apart the level only leads from one
 * to the next, and the water there is drawn as dots.
 * @param {{ at: number[], cpu: number[], step: number }} week @param {number} columns @param {number} end ms @param {number} top
 */
export function weekLevels(week, columns, end, top) {
  const gap = Math.max(2 * 3600_000, week.step * 3), from = end - WEEK;
  const points = week.at.map((at, i) => ({ at: at + week.step / 2, v: /** @type {number} */ (week.cpu[i]) / top })).filter((p) => p.at >= from);
  const level = new Float32Array(columns), read = new Uint8Array(columns);
  const first = points[0], last = points.at(-1);
  if (!first || !last) return { level, read };
  let i = 0;
  for (let x = 0; x < columns; x++) {
    const at = from + ((x + 0.5) / columns) * WEEK;
    while (i < points.length - 2 && /** @type {{ at: number }} */ (points[i + 1]).at < at) i++;
    const a = points[i] ?? first, b = points[i + 1] ?? last;
    const t = b.at > a.at ? clamp((at - a.at) / (b.at - a.at)) : 0;
    level[x] = a.v + (b.v - a.v) * t;
    read[x] = Number(at >= first.at - week.step && at <= last.at + gap && b.at - a.at <= gap);
  }
  return { level, read };
}
