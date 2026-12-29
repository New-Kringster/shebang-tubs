// Going from one range of a chart to another, as a zoom over the same time:
// the shorter range keeps its place at the end of the longer one, and the
// readings of one turn into the readings of the other on the way.

/**
 * Readings over time, oldest first. `cut[i]`: nothing was read between the one before and this one.
 * @typedef {{ at: number[], vals: number[], cut: boolean[] }} Line
 * @typedef {{ from: number, to: number }} Span ms
 */

const num = (/** @type {number | undefined} */ v) => /** @type {number} */ (v);

/** @param {number[]} at @param {number[]} vals @param {number} gapMs more time than this between two readings is a gap @returns {Line} */
export const lineOf = (at, vals, gapMs) => ({ at, vals, cut: at.map((t, i) => i === 0 || t - num(at[i - 1]) > gapMs) });

/** The reading at a moment: null in a gap, undefined before the first and after the last. @param {Line} line @param {number} t @returns {number | null | undefined} */
export function read({ at, vals, cut }, t) {
  const n = at.length;
  if (!n || t < num(at[0]) || t > num(at[n - 1])) return undefined;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (num(at[mid]) < t) lo = mid + 1;
    else hi = mid;
  }
  if (at[lo] === t) return num(vals[lo]);
  if (cut[lo]) return null;
  const a = num(at[lo - 1]), from = num(vals[lo - 1]);
  return from + ((num(vals[lo]) - from) * (t - a)) / (num(at[lo]) - a);
}

/** The part of a line inside a span, ending exactly at its edges. @param {Line} line @param {Span} span @returns {Line} */
export function within(line, { from, to }) {
  /** @type {Line} */
  const out = { at: [], vals: [], cut: [] };
  const add = (/** @type {number} */ t, /** @type {number} */ v, /** @type {boolean} */ cut) => {
    out.at.push(t);
    out.vals.push(v);
    out.cut.push(cut || out.at.length === 1);
  };
  const edge = (/** @type {number} */ t) => {
    const v = read(line, t);
    // A reading of its own there may be the first after a gap.
    if (typeof v === 'number' && out.at.at(-1) !== t) add(t, v, line.cut[line.at.indexOf(t)] === true);
  };
  edge(from);
  line.at.forEach((t, i) => {
    if (t > from && t < to) add(t, num(line.vals[i]), line.cut[i] === true);
  });
  edge(to);
  return out;
}

/** One line on its way to another, by how far it is, 0 to 1. Where only one of them has readings, those are shown. @param {Line} a @param {Line} b @returns {(p: number) => Line} */
export function blend(a, b) {
  const times = [...new Set([...a.at, ...b.at])].sort((x, y) => x - y);
  const both = (/** @type {number} */ t) => /** @type {const} */ ([read(a, t), read(b, t)]);
  const here = times.map(both);
  const between = times.map((t, i) => (i ? both((t + num(times[i - 1])) / 2) : null));
  const mix = (/** @type {readonly [number | null | undefined, number | null | undefined]} */ [x, y], /** @type {number} */ p) => {
    if (x === undefined) return y;
    if (y === undefined) return x;
    if (x === null || y === null) return p < 0.5 ? x : y;
    return x + (y - x) * p;
  };
  return (p) => {
    /** @type {Line} */
    const out = { at: [], vals: [], cut: [] };
    let cut = true;
    times.forEach((t, i) => {
      const gap = between[i];
      // Where one range ends before the other begins, the line carries on.
      if (gap && mix(gap, p) === null) cut = true;
      const v = mix(/** @type {(typeof here)[number]} */ (here[i]), p);
      if (typeof v !== 'number') return void (cut = true);
      out.at.push(t);
      out.vals.push(v);
      out.cut.push(cut);
      cut = false;
    });
    return out;
  };
}

/** The span shown on the way from one to another. It scales evenly, so an hour to a week passes through a day, and one moment stays where it is. @param {Span} a @param {Span} b @returns {(p: number) => Span} */
export function zoom(a, b) {
  const wide = a.to - a.from, next = b.to - b.from;
  return (p) => {
    if (p <= 0) return a;
    if (p >= 1) return b;
    const span = wide * (next / wide) ** p;
    const to = a.to + (b.to - a.to) * (Math.abs(next - wide) < 1 ? p : (span - wide) / (next - wide));
    return { from: to - span, to };
  };
}

/** Slow at both ends. @param {number} p */
export const ease = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2);
