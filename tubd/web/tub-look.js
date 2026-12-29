// How a tub looks when it has no icon of its own, in one place for its
// machine's dashboard and Fleet's pages.
import { FULL, LIGHT } from './logos.js';

/** Colours for tubs that chose none. White reads on each. */
const TUB_COLORS = ['#e5484d', '#e8590c', '#b86e00', '#2f9e44', '#0c8599', '#1c7ed6', '#4c6ef5', '#7950f2', '#be4bdb', '#d6336c'];

/** A tub's own colour from its name, the same everywhere and every time. @param {string} name @returns {string} */
export function tubColor(name) {
  let n = 2166136261;
  for (const c of name) n = Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0;
  // The low bits of this hash alone fall together for names that differ by one letter.
  return /** @type {string} */ (TUB_COLORS[(((n >>> 16) ^ n) >>> 0) % TUB_COLORS.length]);
}

/** Whether a colour is too light for white on it. @param {string} hex */
export function paleColor(hex) {
  const full = hex.length === 4 ? hex.replace(/[^#]/g, '$&$&') : hex;
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) < 1.9;
}

/** The tile an app's logo needs: none, a dark one, or the white one it gets by itself. @param {string} app @returns {'full' | 'light' | ''} */
export const logoTile = (app) => FULL.has(app) ? 'full' : LIGHT.has(app) ? 'light' : '';
