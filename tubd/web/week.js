// Where the parts of this instance's scene stand, its week of CPU as a sea
// level, and its weeks of changes as a calendar.
import { clamp } from './dots.js';

export const WEEK = 7 * 24 * 3600_000;

/** Where everything stands on a card this size, in CSS pixels. @param {number} width @param {number} [height] */
export function layout(width, height) {
  const phone = width < 560, wide = width >= 860;
  const tall = height ?? (phone ? 666 : wide ? 600 : 700);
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
 * The week as one level for each of `columns`, 0-1 of the scale. Where hours
 * are missing the level leads from one reading to the next.
 * @param {{ at: number[], cpu: number[], step: number }} week @param {number} columns @param {number} end ms @param {number} top
 */
export function weekLevels(week, columns, end, top) {
  const from = end - WEEK;
  const points = week.at.map((at, i) => ({ at: at + week.step / 2, v: /** @type {number} */ (week.cpu[i]) / top })).filter((p) => p.at >= from);
  const level = new Float32Array(columns);
  const first = points[0], last = points.at(-1);
  if (!first || !last) return level;
  let i = 0;
  for (let x = 0; x < columns; x++) {
    const at = from + ((x + 0.5) / columns) * WEEK;
    while (i < points.length - 2 && /** @type {{ at: number }} */ (points[i + 1]).at < at) i++;
    const a = points[i] ?? first, b = points[i + 1] ?? last;
    const t = b.at > a.at ? clamp((at - a.at) / (b.at - a.at)) : 0;
    level[x] = a.v + (b.v - a.v) * t;
  }
  return level;
}

/**
 * The last `count` days of a total, oldest first and ending today, each as a
 * share of the busiest. Days before counting began are missing, not empty.
 * They are UTC days, as tubd counts them.
 * @param {{ day: string, n: number }[]} days @param {string | null} since the first day counted @param {number} count @param {Date} [today]
 * @returns {{ date: Date, n: number | null, share: number | null }[]}
 */
export function dayBars(days, since, count, today = new Date()) {
  const of = new Map(days.map((d) => [d.day, d.n]));
  const bars = Array.from({ length: count }, (_, i) => {
    const date = new Date(today.getTime() - (count - 1 - i) * 86_400_000), key = date.toISOString().slice(0, 10);
    return { date, n: since && key >= since ? of.get(key) ?? 0 : null };
  });
  const most = Math.max(1, ...bars.map((b) => b.n ?? 0));
  return bars.map((b) => ({ ...b, share: b.n === null ? null : b.n / most }));
}

/**
 * The last `weeks` weeks of changes, day by day from a Sunday to today. The
 * steps of green follow this instance's own busy days, and one wild day does
 * not turn the others pale.
 * @param {Record<string, number>} days by local date @param {number} weeks @param {Date} [today]
 */
export function calendar(days, weeks, today = new Date()) {
  const count = (weeks - 1) * 7 + today.getDay() + 1;
  const cells = Array.from({ length: count }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - count + 1 + i);
    const key = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
    return { date, n: days[key] ?? 0, step: 0 };
  });
  const busy = cells.map((c) => c.n).filter(Boolean).sort((a, b) => a - b);
  const full = Math.max(4, busy[Math.floor(busy.length * 0.9)] ?? 0);
  for (const c of cells) c.step = Math.min(4, Math.ceil((c.n / full) * 4));
  return { cells, total: busy.reduce((sum, n) => sum + n, 0) };
}
