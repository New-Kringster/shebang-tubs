// Draws web/land.js: which country each square degree of land belongs to, and
// the middle of each country, for the globe and map in a tub's Visitors.
//
//   npm pack world-atlas@2 i18n-iso-countries@7      (and unpack both)
//   node scripts/land.ts <world-atlas>/countries-50m.json <i18n-iso-countries>/codes.json
//
// The shapes are Natural Earth's (public domain). Codes follow what Cloudflare
// reports: French Guiana, Svalbard and the like have their own, and Crimea is
// Ukraine's.
import { readFileSync, writeFileSync } from 'node:fs';

type Point = [number, number];
interface Shape { type: 'Polygon' | 'MultiPolygon'; id?: string; arcs: never; properties: { name: string } }
const [atlas, codes] = process.argv.slice(2);
if (!atlas || !codes) throw new Error('usage: node scripts/land.ts countries-50m.json codes.json');
const topo = JSON.parse(readFileSync(atlas, 'utf8')) as { transform: { scale: Point; translate: Point }; arcs: Point[][]; objects: { countries: { geometries: Shape[] } } };
const alpha2 = new Map((JSON.parse(readFileSync(codes, 'utf8')) as [string, string, string][]).map(([two, , n]) => [n.padStart(3, '0'), two]));
const unnumbered: Record<string, string> = { Kosovo: 'XK', 'N. Cyprus': 'CY', Somaliland: 'SO' };

const arcs = topo.arcs.map((arc) => {
  let x = 0, y = 0;
  return arc.map(([dx, dy]): Point => [(x += dx) * topo.transform.scale[0] + topo.transform.translate[0], (y += dy) * topo.transform.scale[1] + topo.transform.translate[1]]);
});
/** A closed line. One that crosses the 180th meridian (Fiji) runs on past it. */
const ring = (ids: number[]) => {
  const all = ids.flatMap((i, n) => { const a = i < 0 ? [...arcs[~i]!].reverse() : arcs[i]!; return n ? a.slice(1) : a; });
  let turn = 0;
  return all.map(([x, y], i): Point => {
    const was = i ? all[i - 1]![0] : x;
    if (x - was > 180) turn -= 360;
    if (x - was < -180) turn += 360;
    return [x + turn, y];
  });
};

/** Twice the area, and the middle. */
function middle(r: Point[]) {
  let a = 0, x = 0, y = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [x1, y1] = r[j]!, [x2, y2] = r[i]!, k = x1 * y2 - x2 * y1;
    a += k; x += (x1 + x2) * k; y += (y1 + y2) * k;
  }
  return { size: Math.abs(a), at: (a ? [x / (3 * a), y / (3 * a)] : r[0]!) as Point };
}
/** A part of a country that Cloudflare names apart from it. */
function part(code: string | undefined, [lon, lat]: Point) {
  if (code === 'FR' && lon < -50 && lat < 10) return 'GF';
  if (code === 'FR' && lon < -60) return lat > 15.5 ? 'GP' : 'MQ';
  if (code === 'FR' && lat < 0) return lon > 50 ? 'RE' : 'YT';
  if (code === 'NO' && lat > 74) return 'SJ';
  if (code === 'NL' && lon < -60) return 'BQ';
  return code;
}

const TOP = 84, ROWS = 144, COLS = 360;
const cells: (string | undefined)[] = new Array(ROWS * COLS);
const best = new Map<string, { size: number; at: Point }>();
for (const g of topo.objects.countries.geometries) {
  const whole = (g.id && alpha2.get(g.id)) || unnumbered[g.properties.name];
  for (const poly of (g.type === 'Polygon' ? [g.arcs] : g.arcs) as unknown as number[][][]) {
    const rings = poly.map(ring), mid = middle(rings[0]!), code = part(whole, mid.at);
    if (code && mid.size > (best.get(code)?.size ?? -1)) best.set(code, mid);
    for (let row = 0; row < ROWS; row++) {
      const lat = TOP - row - 0.5, cross: number[] = [];
      for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [x1, y1] = r[j]!, [x2, y2] = r[i]!;
        if (y1 > lat !== y2 > lat) cross.push(x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1));
      }
      cross.sort((a, b) => a - b);
      for (let k = 0; k + 1 < cross.length; k += 2)
        for (let col = Math.ceil(cross[k]! + 179.5); col - 179.5 < cross[k + 1]!; col++) {
          const lon = col - 179.5;
          cells[row * COLS + ((col + COLS) % COLS)] = code === 'RU' && lon > 32 && lon < 36.6 && lat > 44 && lat < 46 ? 'UA' : code ?? 'ZZ';
        }
    }
  }
}
// Too small for Natural Earth, or counted with another country there.
for (const [code, lat, lon] of [['GI', 36.1, -5.4], ['TK', -9.2, -171.8], ['CX', -10.5, 105.6], ['CC', -12.2, 96.8], ['TV', -8.5, 179.2], ['BQ', 12.2, -68.3], ['GP', 16.2, -61.6], ['MQ', 14.6, -61], ['RE', -21.1, 55.5], ['YT', -12.8, 45.2], ['UM', 19.3, 166.6]] as [string, number, number][])
  if (!best.has(code)) best.set(code, { size: 0, at: [lon, lat] });
// Most of Malaysia lives on the peninsula, not in its larger half.
best.set('MY', { size: 0, at: [102, 4] });
// Every country has at least the one square it stands on.
const seen = new Set(cells);
for (const [code, { at: [lon, lat] }] of best) {
  const row = Math.floor(TOP - lat), col = Math.floor(lon + 180) % COLS;
  if (!seen.has(code) && row >= 0 && row < ROWS) cells[row * COLS + col] = code;
}

let runs = '';
for (let i = 0; i < cells.length;) {
  let n = 1;
  while (i + n < cells.length && cells[i + n] === cells[i]) n++;
  runs += (cells[i] ?? '-') + n;
  i += n;
}
const places = [...best].filter(([c]) => c !== 'AQ').sort(([a], [b]) => (a < b ? -1 : 1)).map(([c, { at }]) => `${c}${Math.round(at[1])},${Math.round(at[0])}`).join(' ');
writeFileSync(new URL('../web/land.js', import.meta.url), `// The world in squares of one degree. Made by scripts/land.ts from Natural Earth's
// shapes, which are in the public domain: don't edit it by hand.

/** Runs of squares from 180° W and ${TOP}° N, eastward and then south: a country's code, or - for the sea, and how many. */
export const RUNS = '${runs}';
/** The middle of each country: its code, latitude, longitude. */
export const PLACES = '${places}';
`);
console.log(`${best.size} countries, ${runs.length} characters`);
