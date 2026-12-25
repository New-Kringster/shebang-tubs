// @ts-check
// Draws a tub's deploy graph: a dot for each deploy, coloured by branch, with
// rounded lines where branches leave and join the followed one. What the lines
// are comes from tubd (src/deploy-graph.ts); this only places and paints them.

/**
 * @typedef {{ key: string, name?: string, main?: true, lane: number, color: number, state: 'main' | 'open' | 'merged' | 'closed' | 'stopped', pr?: number, url?: string, tub?: string, openUrl?: string, byHand?: true, fork?: true, split?: string | null, merge?: string }} GraphBranch
 * @typedef {{ id: string, tub: string, branch: string, at: string, ms?: number, state: 'ok' | 'failed' | 'running', title: string, did?: 'reverted' | 'redeployed' | 'restored' | 'published', by?: string, error?: string, version?: string, sha?: string, live?: true, can?: 'revert' | 'publish', from?: { branch: string, sha: string, pr?: number, url?: string } }} GraphDeploy
 * @typedef {{ followed?: string, repo?: string, live?: { id: string, version?: string }, branches: GraphBranch[], deploys: GraphDeploy[], keepsData: boolean, previews?: { on: boolean, seed?: { service: string, command: string, timeout?: number } } }} DeployGraph
 * @typedef {{ id: string, at: string, reason: string, by?: string, code?: string }} GraphSnapshot
 * @typedef {{ deploy?: GraphDeploy, snap?: GraphSnapshot, y: number, h: number, fade: number }} GraphRow
 * @typedef {{ rows: GraphRow[], shown: GraphRow[], height: number, folded: boolean }} Placed
 */

/** How strong each build is while the graph is folded; the rest wait behind Show all. */
const FADE = [1, 1, 1, 0.5, 0.24, 0.08];

/** How long ago, at any age. @param {string} iso @param {number} [now] */
export function longAgo(iso, now = Date.now()) {
  const s = Math.floor((now - Date.parse(iso)) / 1000);
  if (!(s >= 45)) return 'just now';
  const min = Math.max(1, Math.floor(s / 60));
  const days = Math.floor(s / 86_400);
  const [n, unit] = min < 60 ? [min, 'min'] : days < 1 ? [Math.floor(s / 3600), 'hour'] : days < 30 ? [days, 'day'] : days < 365 ? [Math.min(11, Math.floor(days / 30)), 'month'] : [Math.floor(days / 365), 'year'];
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

/**
 * Where each row goes, newest first. A snapshot sits between the builds
 * around it and fades with the one above. One taken by a deploy of the tub
 * itself (`main`) holds what was there before it, so it goes below that deploy.
 * @param {GraphDeploy[]} deploys @param {GraphSnapshot[]} snaps @param {{ open?: boolean, phone?: boolean, main?: string }} [opts]
 * @returns {Placed}
 */
export function placeRows(deploys, snaps, { open = false, phone = false, main } = {}) {
  const folded = !open && deploys.length > 3;
  const build = phone ? 78 : 66;
  const camera = phone ? 56 : 46;
  /** @param {GraphSnapshot} s */
  const when = (s) => {
    const t = Date.parse(s.at);
    const by = deploys.find((d) => d.branch === main && Date.parse(d.at) <= t && (d.state === 'running' || t <= Date.parse(d.at) + (d.ms ?? 0)));
    return by ? Date.parse(by.at) - 1 : t;
  };
  const left = snaps.map((s) => ({ s, t: when(s) })).sort((a, b) => b.t - a.t);
  /** @type {GraphRow[]} */
  const rows = [];
  let y = 0;
  /** @param {Partial<GraphRow>} row @param {number} h @param {number} i */
  const add = (row, h, i) => {
    rows.push({ ...row, y, h, fade: folded ? (FADE[i] ?? 0) : 1 });
    y += h;
  };
  deploys.forEach((d, i) => {
    while (left[0] && left[0].t > Date.parse(d.at)) add({ snap: left.shift()?.s }, camera, Math.max(0, i - 1));
    add({ deploy: d }, build, i);
  });
  for (const { s } of left) add({ snap: s }, camera, deploys.length - 1);
  const shown = rows.filter((r) => r.fade > 0);
  return { rows, shown, height: shown.reduce((n, r) => n + r.h, 0), folded };
}

/**
 * The line of each branch, as an SVG path. A branch turns off just above the
 * deploy it began at, and turns in just below the one that brought it in.
 * @param {DeployGraph} graph @param {Placed} placed @param {(lane: number) => number} x @param {number} r the corners' radius
 * @returns {{ key: string, d: string }[]}
 */
export function wires(graph, placed, x, r) {
  /** @type {Map<string, GraphRow>} */
  const at = new Map();
  for (const row of placed.rows) if (row.deploy) at.set(row.deploy.id, row);
  const mid = (/** @type {GraphRow} */ row) => row.y + row.h / 2;
  const end = placed.rows.reduce((n, row) => Math.max(n, row.y + row.h), 0);
  return graph.branches.flatMap((b) => {
    const own = placed.rows.filter((row) => (row.snap ? b.main : row.deploy?.branch === b.key)).map(mid);
    if (!own.length) return [];
    const [top, low] = [Math.min(...own), Math.max(...own)];
    const [x0, x1] = [x(0), x(b.lane)];
    let d = top === low ? '' : `M${x1} ${top}V${low}`;
    /** @param {number} fromX @param {number} fromY @param {number} toX @param {number} toY @param {number} turn */
    const bend = (fromX, fromY, toX, toY, turn) => {
      const s = Math.sign(toX - fromX);
      d += `M${fromX} ${fromY}V${turn + r}Q${fromX} ${turn} ${fromX + s * r} ${turn}H${toX - s * r}Q${toX} ${turn} ${toX} ${turn - r}V${toY}`;
    };
    const split = b.split ? at.get(b.split) : undefined;
    const merge = b.merge ? at.get(b.merge) : undefined;
    if (split) bend(x0, mid(split), x1, low, split.y);
    else if (!b.main) d += `M${x1} ${low}V${end}`;
    if (merge) bend(x1, top, x0, mid(merge), merge.y + merge.h);
    return d ? [{ key: b.key, d }] : [];
  });
}

const NS = 'http://www.w3.org/2000/svg';
let drawings = 0;

/** @param {string} tag @param {Record<string, string | number>} [attrs] @param {(Node | null)[]} kids */
function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids.filter((k) => k !== null));
  return el;
}

/**
 * The drawing beside the rows, and how much room it needs.
 * @param {DeployGraph} graph @param {Placed} placed @param {{ phone?: boolean }} [opts]
 */
export function drawGraph(graph, placed, { phone = false } = {}) {
  const id = `dg${++drawings}`;
  const lanes = Math.max(...graph.branches.map((b) => b.lane), 0);
  const step = Math.min(phone ? 17 : 26, (phone ? 100 : 200) / Math.max(1, lanes));
  const x = (/** @type {number} */ lane) => 14 + lane * step;
  const width = Math.max(x(lanes) + (phone ? 16 : 24), phone ? 46 : 54);
  const tall = placed.height;
  const branch = new Map(graph.branches.map((b) => [b.key, b]));
  const ended = (/** @type {GraphBranch} */ b) => b.state !== 'main' && b.state !== 'open';
  const mid = (/** @type {GraphRow} */ row) => row.y + row.h / 2;
  const third = placed.shown.filter((row) => row.deploy)[2];
  const solid = placed.folded && third ? mid(third) / tall : 1;
  // Lines fade over the whole drawing, so what is hidden below ends in nothing.
  const fade = (/** @type {string} */ name) => s('linearGradient', { id: id + name, gradientUnits: 'userSpaceOnUse', x1: 0, y1: 0, x2: 0, y2: tall },
    s('stop', { offset: solid, class: `dg-${name}` }), s('stop', { offset: 1, class: `dg-${name}`, 'stop-opacity': placed.folded ? 0 : 1 }));
  // Lines stop short of every dot: cut away, never covered, so nothing shows behind them.
  const holes = placed.shown.flatMap((row) => {
    const cx = x(row.deploy ? (branch.get(row.deploy.branch)?.lane ?? 0) : 0);
    return [
      s('circle', { cx, cy: mid(row), r: row.snap ? 13 : row.deploy?.live ? 9 : 11, fill: '#000' }),
      row.deploy?.live ? s('circle', { cx: cx + 4, cy: mid(row) - 12, r: 10, fill: '#000' }) : null,
    ];
  });
  const lines = wires(graph, placed, x, phone ? 8 : 12)
    .map((w) => ({ ...w, b: /** @type {GraphBranch} */ (branch.get(w.key)) }))
    // Shadows lie behind everything, and main on top.
    .sort((a, b) => Number(ended(b.b)) - Number(ended(a.b)) || Number(!!a.b.main) - Number(!!b.b.main))
    .map(({ d, b }) => ended(b)
      ? s('g', { class: 'dg-line', 'data-b': b.key }, s('path', { d, class: 'dg-shade', stroke: `url(#${id}shade)`, transform: 'translate(1.5 2.5)' }), s('path', { d, class: 'dg-ghost', stroke: `url(#${id}ghost)` }))
      : s('g', { class: 'dg-line', 'data-b': b.key }, s('path', { d, class: b.main ? 'dg-main' : 'dg-wire', stroke: `url(#${id}ink)` })));
  const dots = placed.shown.map((row) => {
    if (row.snap) {
      return s('g', { class: 'dg-node', 'data-b': graph.branches[0]?.key ?? '' },
        s('g', { class: 'dg-camera', opacity: row.fade * 0.8, transform: `translate(${x(0) - 8.5} ${mid(row) - 8.5}) scale(.71)` },
          s('path', { d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z' }), s('circle', { cx: 12, cy: 13, r: 3 })));
    }
    const d = /** @type {GraphDeploy} */ (row.deploy);
    const b = /** @type {GraphBranch} */ (branch.get(d.branch));
    const at = { cx: x(b.lane), cy: mid(row) };
    /** @type {(Node | null)[]} */
    let marks;
    if (ended(b)) {
      marks = [s('circle', { cx: at.cx + 1.5, cy: at.cy + 2.5, r: 10, class: 'dg-dot-shade' }), s('circle', { ...at, r: 9, class: 'dg-dot-ghost' }), s('circle', { ...at, r: 8.5, class: 'dg-dot dg-own' })];
    } else if (d.state === 'failed') {
      marks = [s('circle', { ...at, r: 8, class: 'dg-dot dg-hollow' }), s('path', { d: `M${at.cx - 3} ${at.cy - 3}l6 6m0-6l-6 6`, class: 'dg-cross' })];
    } else if (d.state === 'running') {
      marks = [s('circle', { ...at, r: 8, class: 'dg-dot dg-hollow dg-running' })];
    } else if (d.live) {
      marks = [
        s('radialGradient', { id: `${id}aura`, class: 'dg-aura-ink' }, s('stop', { offset: 0, 'stop-opacity': 0.85 }), s('stop', { offset: 0.35, 'stop-opacity': 0.32 }), s('stop', { offset: 1, 'stop-opacity': 0 })),
        s('circle', { ...at, r: 38, class: 'dg-aura', fill: `url(#${id}aura)` }),
        s('circle', { ...at, r: 10, class: 'dg-dot dg-live' }),
        s('circle', { ...at, r: 5, class: 'dg-core' }),
        s('g', { class: 'dg-crown', transform: `translate(${at.cx + 6} ${at.cy - 12}) rotate(24)` }, s('path', { d: 'M-8 5.5-9-3.5-4 .3 0-6.5 4 .3 9-3.5 8 5.5z' })),
      ];
    } else marks = [s('circle', { ...at, r: 8.5, class: 'dg-dot' })];
    return s('g', { class: 'dg-node', 'data-b': b.key, 'data-row': d.id, 'data-c': b.color }, s('g', { opacity: row.fade * (b.main || ended(b) ? 1 : 0.65) }, ...marks));
  });
  const box = { x: -40, y: -40, width: width + 80, height: tall + 80 };
  const el = s('svg', { width, height: tall, class: 'dg-tree', 'aria-hidden': 'true' },
    s('defs', {}, fade('ink'), fade('shade'), fade('ghost'), s('mask', { id: `${id}holes`, maskUnits: 'userSpaceOnUse', ...box }, s('rect', { ...box, fill: '#fff' }), ...holes)),
    s('g', { mask: `url(#${id}holes)` }, ...lines),
    ...dots);
  return { el, width };
}
