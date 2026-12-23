// The network center. Each draggable rack has a VLAN router and its attached
// machines. Colored patch cables show membership. Arrowed wires show rules.
// Drag a socket to draw a rule, a machine to move it, or the background to pan.
import { rackColor, vlanInk } from './vlan.js';
import { h, s, clear, selectorLabel, portsLabel, rate, mapGlyph, glyph, machineIcon, deviceLabel, pathOf, pathSentence } from './ui.js';

// Everything sits on a 12px grid, so boxes line up and links run in even channels.
const G = 12;
const BOX_W = 312;
const HEAD = 84;
const ROW = 60;
const ROW_H = 48;
const INSET = 72;
const groupH = (n) => HEAD + 24 + ROW * Math.max(1, n);
const rowY = (y, i) => y + HEAD + ROW * (i + 1);
// Boxes keep at least this far apart, so there's always a channel for links between them.
const SPACE = 48;
// What auto arrange leaves between columns and rows.
const GAP_X = 132;
const GAP_Y = 96;
// The pill in the middle of a link that goes through the hub.
const PILL_H = 20;
const PILL_W = 128;
const PILL_ICON_W = 26;

const snap = (v) => Math.round(v / G) * G;

export function createMap(host, ctx) {
  // ctx: { data(), traffic(), showTraffic(), select(sel), selection(), wire(from, to), move(node, network), addMachine(network), saveLayout(positions) }
  const svg = s('svg', { class: 'map-svg', role: 'application', 'aria-label': 'Network map' });
  const marker = (id, cls) => s('marker', { id, viewBox: '0 0 10 10', refX: 15, refY: 5, markerWidth: 14, markerHeight: 14, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, s('path', { d: 'M0 1 L10 5 L0 9 z', class: cls }));
  const defs = s('defs', {},
    marker('arrow', 'arrow'), marker('arrow-live', 'arrow-live'), marker('arrow-hot', 'arrow-hot'),
    s('pattern', { id: 'grid', width: 24, height: 24, patternUnits: 'userSpaceOnUse' }, s('circle', { cx: 1, cy: 1, r: 1, class: 'grid-dot' })),
  );
  const bg = s('rect', { class: 'map-bg', x: -50000, y: -50000, width: 100000, height: 100000, fill: 'url(#grid)' });
  const world = s('g', { class: 'world' });
  const layers = { wires: s('g', { class: 'layer-wires' }), boxes: s('g', { class: 'layer-boxes' }), pills: s('g', { class: 'layer-pills' }), drag: s('g', { class: 'layer-drag' }) };
  world.append(bg, layers.wires, layers.boxes, layers.pills, layers.drag);
  svg.append(defs, world);
  // Rules from every machine to every machine aren't a line anywhere: a note in the corner says so.
  const note = h('button', { class: 'map-note', hidden: true });
  // A second tap can finish the cable after panning or zooming.
  function locate(key) {
    const tile = key.startsWith('node:') ? geo.tiles.get(key.slice(5)) : null;
    const box = tile?.rect ?? geo.boxes.get(key);
    if (!box) return;
    const r = svg.getBoundingClientRect();
    const k = Math.max(0.1, Math.min(1.25, (r.width - 48) / box.w));
    view = { k, x: r.width / 2 - (box.x + box.w / 2) * k,
      y: tile ? r.height / 2 - tile.cy * k : (narrow() ? 20 : 136) - box.y * k };
    steered = true;
    applyView();
    const at = tile ? `[data-node="${CSS.escape(tile.node.name)}"]` : `[data-box="${CSS.escape(key)}"] .router`;
    svg.querySelector(at)?.focus({ preventScroll: true });
  }
  host.append(svg, note);
  function connect(from, to) {
    if(from && to?.startsWith("tunnel:")) return ctx.attachTunnel(to.slice(7),from);
    if (from && to && from !== to && endsOf(from) && endsOf(to)) ctx.wire(from, to);
  }
  function cancelWire(ev) {
    if (ev.key !== 'Escape' || document.querySelector('dialog[open]') || !gesture) return;
    ev.preventDefault();
    if (gesture) {
      gesture = null;
      svg.classList.remove('wiring');
      clear(layers.drag);
      draw();
    }
  }
  document.addEventListener('keydown', cancelWire, true);
  const phone = window.matchMedia('(max-width: 760px)');
  const narrow = () => !ctx.preview && phone.matches;
  const autoLayout = (groups, d) => arrange(groups, boxEdges(d, groups), narrow());

  let view = { x: 0, y: 0, k: 1 };
  let fitted = false;
  // Until the person pans or zooms, the map refits whenever its shape changes.
  let steered = false;
  let shape = '';
  // Where things were put in this tab; wins over the saved layout until the page reloads.
  let local = null;
  // Preserve the last positions when rules change, until the user rearranges.
  let previous = null;
  let geo = { boxes: new Map(), tiles: new Map() };
  let routes = { key: '', paths: new Map(), pills: new Map() };
  let gesture = null;

  const applyView = () => world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
  const toWorld = (ev) => {
    const r = svg.getBoundingClientRect();
    return { x: (ev.clientX - r.left - view.x) / view.k, y: (ev.clientY - r.top - view.y) / view.k };
  };

  // --- what to draw ---------------------------------------------------------------------------

  /** The networks as boxes (and assist guests, while there are any), with their machines. */
  function groupsOf(d) {
    const list = d.networks.map((n) => ({ key: `net:${n.name}`, network: n, members: d.nodes.filter((x) => x.kind === 'device' && x.network === n.name) }));
    const guests = d.nodes.filter((x) => x.kind === 'assist');
    if (guests.length) list.push({ key: 'assist', network: { name: 'Assist guests', subnet: d.assistSubnet, assist: true }, members: guests });
    for(const tunnel of d.tunnels??[]) list.push({key:"tunnel:"+tunnel.id,network:{name:tunnel.name},tunnel,members:[]});
    return list.map((g) => ({ ...g, w: BOX_W, h: g.tunnel?HEAD:groupH(g.members.length) }));
  }

  /**
   * Rules as links: one per pair of ends, whichever way they point. `ab` holds the rules
   * from a to b, `ba` those back. Rules to or from every machine go to `every`, by end.
   */
  function linksOf(d) {
    const links = new Map();
    const every = new Map();
    let all = null;
    for (const r of d.rules) {
      if (r.from === '*' && r.to === '*') {
        (all ??= []).push(r);
        continue;
      }
      if (r.from === '*' || r.to === '*') {
        const end = r.from === '*' ? r.to : r.from;
        const e = every.get(end) ?? { out: [], in: [] };
        (r.from === '*' ? e.in : e.out).push(r);
        every.set(end, e);
        continue;
      }
      const [a, b] = r.from <= r.to ? [r.from, r.to] : [r.to, r.from];
      const id = `${a}\u0000${b}`;
      const l = links.get(id) ?? { id, a, b, ab: [], ba: [], bpsAB: 0, bpsBA: 0, carries: false };
      (r.from === a ? l.ab : l.ba).push(r);
      links.set(id, l);
    }
    return { links: [...links.values()], every, all };
  }

  /** The box a selector's end sits in. */
  const boxKeyOf = (sel) => (sel.startsWith('node:') ? geo.tiles.get(sel.slice(5))?.group : `net:${sel}`);

  // --- placement ----------------------------------------------------------------------------

  const overlaps = (a, b, pad = 0) => a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;
  const inside = (p, r) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;

  /** The nearest spot to `want` where a box of this size touches nothing else. */
  function freeSpot(want, others) {
    const fits = (r) => !others.some((o) => overlaps(r, o, SPACE - 1));
    if (fits(want)) return want;
    for (let ring = 1; ring < 150; ring++) {
      let best = null;
      for (let i = -ring; i <= ring; i++) {
        for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]]) {
          const r = { ...want, x: want.x + dx * G, y: want.y + dy * G };
          if (!fits(r)) continue;
          const dist = Math.hypot(dx, dy);
          if (!best || dist < best.dist) best = { r, dist };
        }
      }
      if (best) return best.r;
    }
    return want;
  }

  /** Network to network: how many links join each pair of boxes, for arranging them. */
  function boxEdges(d, groups) {
    const keyOf = (sel) => {
      if (sel.startsWith('node:')) {
        const name = sel.slice(5);
        const g = groups.find((x) => x.members.some((m) => m.name === name));
        return g?.key;
      }
      return `net:${sel}`;
    };
    const edges = new Map();
    for (const l of linksOf(d).links) {
      const a = keyOf(l.a);
      const b = keyOf(l.b);
      if (!a || !b || a === b) continue;
      const id = a < b ? `${a}|${b}` : `${b}|${a}`;
      edges.set(id, (edges.get(id) ?? 0) + 1);
    }
    return [...edges].map(([id, w]) => ({ a: id.split('|')[0], b: id.split('|')[1], w }));
  }

  /**
   * Where every box goes: where it was put; for one never placed, next to a box it links
   * to, else in the next free spot. With nothing placed at all, auto arrange decides.
   * A network that grows into the one below pushes it down.
   */
  function layout() {
    const d = ctx.data();
    const saved = local ?? { ...previous, ...d.layout };
    const groups = groupsOf(d);
    const placed = [];
    const later = [];
    for (const g of groups) {
      const p = saved[g.key];
      if (p) placed.push(Object.assign(g, { x: snap(p.x), y: snap(p.y) }));
      else later.push(g);
    }
    if (later.length) {
      if (!placed.length) {
        const pos = autoLayout(groups, d);
        for (const g of later) placed.push(Object.assign(g, pos[g.key]));
      } else {
        const edges = boxEdges(d, groups);
        for (const g of later) {
          const friend = edges.map((e) => (e.a === g.key ? e.b : e.b === g.key ? e.a : null)).map((k) => placed.find((p) => p.key === k)).find(Boolean);
          const right = Math.max(...placed.map((p) => p.x + p.w));
          const want = narrow() ? { x: placed[0].x, y: snap(Math.max(...placed.map(p => p.y + p.h)) + GAP_Y) } : friend ? { x: friend.x + friend.w + GAP_X, y: friend.y } : { x: snap(right + GAP_X), y: Math.min(...placed.map((p) => p.y)) };
          placed.push(Object.assign(g, freeSpot({ ...want, w: g.w, h: g.h }, placed)));
        }
      }
    }
    // Manual positions are authoritative. Only newly discovered racks need a free spot.
    placed.sort((a, b) => a.y - b.y || a.x - b.x);
    const boxes = new Map(placed.map((b) => [b.key, b]));
    const tiles = new Map();
    for (const b of placed) {
      b.members.forEach((m, i) => {
        const key = 'node:' + m.id;
        const pin = saved[key];
        const x = pin ? snap(pin.x) : b.x + INSET;
        const y = pin ? snap(pin.y) : rowY(b.y, i) - ROW_H / 2;
        tiles.set(m.name, { node: m, group: b.key, key, pinned: !!pin, rect: { x, y, w: b.w - INSET, h: ROW_H }, cy: y + ROW_H / 2 });
      });
    }
    geo = { boxes, tiles };
    previous = positions();
  }

  // Keep automatic rows relative to their router until a user places them independently.
  function positions() {
    const out = Object.fromEntries([...geo.boxes.values()].map(b => [b.key, { x: b.x, y: b.y }]));
    for (const t of geo.tiles.values()) if (t.pinned) out[t.key] = { x: t.rect.x, y: t.rect.y };
    return out;
  }
  const obstacles = () => [
    ...[...geo.boxes.values()].map(b => ({ ...b, h: HEAD })),
    ...[...geo.tiles.values()].map(t => t.rect),
  ];

  // --- links --------------------------------------------------------------------------------

  /**
   * Where a link may leave or enter for a selector: the box it belongs to and the points
   * on its edges. Each side has a jack for the router and each machine.
   */
  function endsOf(sel) {
    const side = (b, y) => [{ x: b.x, y, dx: -1, dy: 0 }, { x: b.x + b.w, y, dx: 1, dy: 0 }];
    if (sel.startsWith('node:')) {
      const t = geo.tiles.get(sel.slice(5));
      if (!t) return null;
      return { box: t.rect, ports: [side(t.rect, t.cy + G)[0], side(t.rect, t.cy)[1]] };
    }
    const b = geo.boxes.get(sel.startsWith("tunnel:") ? sel : `net:${sel}`);
    if (!b) return null;
    return { box: b, ports: side(b, b.y + 36) };
  }

  function handlesOf(sel) {
    return endsOf(sel).ports.map(p => ({ x: p.x, y: p.y }));
  }

  /**
   * Routes every link, or hands back the last routes when nothing they depend on moved.
   * Links go one at a time, each avoiding the ones before, so the order matters: it tries
   * shortest first and longest first and keeps whichever crosses less.
   */
  function routeAll(links) {
    const key = narrow() + ':' + [...geo.boxes.values()].map((b) => `${b.key}@${b.x},${b.y},${b.h}`).join('|') + '#' + [...geo.tiles].map(([n, t]) => `${n}@${t.group}.${t.rect.x},${t.rect.y}`).join('|') + '#' + links.map((l) => l.id).join('|');
    if (routes.key === key) return routes;
    const boxes = obstacles();
    const order = links.map((l) => ({ l, a: endsOf(l.a), b: endsOf(l.b) })).filter((x) => x.a && x.b);
    const dist = (x) => Math.abs(x.a.box.x - x.b.box.x) + Math.abs(x.a.box.y - x.b.box.y);
    const attempt = (list) => {
      const grid = list.length ? makeGrid(boxes) : null;
      const paths = new Map();
      for (const { l, a, b } of list) {
        // Should the grid have no way through, a plain dog-leg still shows the link exists.
        const p = a.ports[1] ?? a.ports[0];
        const q = b.ports[0];
        const mx = snap((p.x + q.x) / 2);
        const pts = grid.route(a.ports, b.ports) ?? [p, { x: mx, y: p.y }, { x: mx, y: q.y }, q];
        paths.set(l.id, pts);
      }
      return paths;
    };
    const short = attempt([...order].sort((x, y) => dist(x) - dist(y)));
    const crossed = crossings(short);
    const long = crossed && order.length > 2 ? attempt([...order].sort((x, y) => dist(y) - dist(x))) : short;
    const paths = long !== short && crossings(long) < crossed ? long : short;
    // The pills, longest links first so they get the best spots.
    const pills = new Map();
    const taken = [];
    const byLength = [...paths].sort((x, y) => pathLength(y[1]) - pathLength(x[1]));
    for (const [id, pts] of byLength) pills.set(id, placePill(pts, boxes, taken, [...paths].filter(([o]) => o !== id).map(([, q]) => q), ctx.preview || narrow()));
    routes = { key, paths, pills };
    return routes;
  }

  // --- drawing ------------------------------------------------------------------------------

  const fit = (text, n) => (text.length > n ? text.slice(0, n - 1) + '…' : text);
  const handle = (p, target) => s('g', { class: 'jack', dataset: { handle: target, x: p.x, y: p.y } },
    s('title', {}, `Click to choose a destination or drag from ${selectorLabel(target)}`),
    s('circle', { cx: p.x, cy: p.y, r: 13, fill: 'transparent' }),
    s('circle', { cx: p.x, cy: p.y, r: 7, class: 'handle' }),
    s('path', { d: `M${p.x - 3} ${p.y}h6m-3 -3v6`, class: 'jack-plus' }),
  );

  // Eight front-panel sockets. On larger networks the last cable branches
  // down the rack. A socket is a visual aid, never a limit on membership.
  function cablePath(px, py, x, y) {
    const slack = Math.min(120, Math.hypot(x - px, y - py) * 0.4 + 20);
    return `M${px} ${py} C${px} ${py + slack} ${x - slack} ${y} ${x} ${y}`;
  }

  function patchPanel(b) {
    const count = Math.min(8, b.members.length);
    const x = b.x, y = b.y + 67;
    const sockets = Array.from({ length: 8 }, (_, i) => {
      const px = x + 24 + i * 21;
      const m = b.members[count - 1 - i];
      return s('g', { class: ['socket', m && !m.disabled && 'occupied'],
        dataset: m && !m.disabled && !ctx.readOnly && m.kind === 'device' ? { socket: m.name } : {} },
        m ? s('title', {}, m.disabled ? 'Disconnected' : 'Drag to unplug ' + m.name) : null,
        s('rect', { x: px - 8, y: y - 6, width: 16, height: 12, rx: 2 }),
        s('path', { d: `M${px - 4} ${y - 2}v4m4 -4v4m4 -4v4` }),
      );
    });
    const leads = b.members.map((m, i) => {
      const k = Math.max(0, count - 1 - i);
      const px = x + 24 + k * 21, lane = x + 10 + k * 7;
      const tile = geo.tiles.get(m.name);
      const cy = tile.cy - G;
      const end = tile.rect.x;
      const bend = b.y + 89 + k * 3;
      const d = tile.pinned ? cablePath(px, y + 5, end, cy)
        : roundPath([{ x: px, y: y + 5 }, { x: px, y: bend }, { x: lane, y: bend }, { x: lane, y: cy }, { x: end, y: cy }]);
      const proxied = b.network.enforce && !m.disabled;
      const label = m.disabled ? `Reconnect ${m.name}` : `Unplug ${m.name}`;
      const route = proxied ? ' · Proxied over the hub' : '';
      return s('g', { class: ['lead', !m.online && 'idle', m.disabled && 'unplugged'],
        dataset: { lead: m.name, px, py: y + 5 }, ...(m.kind === 'device' && !ctx.readOnly ? { role: 'button', tabindex: 0, 'aria-label': label + route } : {}) },
        s('title', {}, ctx.readOnly ? m.name + route : label + route + ' · Drag the plug to a router or click to ' + (m.disabled ? 'reconnect' : 'unplug')),
        m.disabled ? null : s('path', { d, class: 'lead-line' }),
        m.kind === 'device' && !m.disabled ? s('path', { d, class: 'lead-hit' }) : null,
        s('rect', { x: end - 12, y: cy - 5, width: 13, height: 10, rx: 3 }),
        // Anchor the proxy mark to the plug so it follows a freely placed device.
        proxied ? s('g', { class: 'lead-proxy' },
          s('circle', { cx: end - 17, cy, r: 10 }),
          mapGlyph('hub', end - 24, cy - 7, 14)) : null,
        s('circle', { cx: end - 7, cy, r: 12, fill: 'transparent' }),
      );
    });
    const up = b.members.filter(m => m.online && !m.disabled).length;
    return s('g', { class: 'patch' }, sockets, leads,
      s('text', { class: 'port-count', x: x + b.w - 18, y: y + 4, 'text-anchor': 'end' }, `${up} / ${b.members.length} online`),
    );
  }

  /** A small round button on a box: an icon or two, a tooltip, and maybe a link to show. */
  function badge(x, y, icons, cls, title, data) {
    const w = 8 + icons.length * 13;
    return s('g', { class: ['badge', cls], ...(data ?? {}) },
      s('title', {}, title),
      s('rect', { x: x - w, y: y - 10, width: w, height: 20, rx: 10 }),
      icons.map((name, i) => mapGlyph(name, x - w + 4 + i * 13, y - 6.5, 13)),
    );
  }

  /** The globes on a network or machine for rules that cover every machine, right to left from x. */
  function everyBadges(sel, every, x, y, sel2) {
    const e = every.get(sel);
    if (!e) return [];
    const out = [];
    if (e.out.length) {
      const ports = portsLabel([...new Set(e.out.flatMap((r) => r.ports))]);
      out.push(badge(x, y, ['globe', 'out'], ['every', sel2?.type === 'wire' && sel2.from === sel && sel2.to === '*' && 'selected'], `Reaches every machine: ${ports}`, { dataset: { wireFrom: sel, wireTo: '*' } }));
      x -= 40;
    }
    if (e.in.length) {
      const ports = portsLabel([...new Set(e.in.flatMap((r) => r.ports))]);
      out.push(badge(x, y, ['globe', 'in'], ['every', sel2?.type === 'wire' && sel2.from === '*' && sel2.to === sel && 'selected'], `Every machine reaches this: ${ports}`, { dataset: { wireFrom: '*', wireTo: sel } }));
    }
    return out;
  }

  /** A network-wide self rule has just one endpoint. */
  function innerBadges(list, x, y, sel2) {
    return (list ?? []).map((l) => {
      const ways = [l.ab.length && `${selectorLabel(l.a)} to ${selectorLabel(l.b)}: ${portsLabel([...new Set(l.ab.flatMap((r) => r.ports))])}`, l.ba.length && `${selectorLabel(l.b)} to ${selectorLabel(l.a)}: ${portsLabel([...new Set(l.ba.flatMap((r) => r.ports))])}`].filter(Boolean);
      const [from, to] = l.ab.length ? [l.a, l.b] : [l.b, l.a];
      const isSel = sel2?.type === 'wire' && ((sel2.from === l.a && sel2.to === l.b) || (sel2.from === l.b && sel2.to === l.a));
      const b = badge(x, y, ['link', l.ab.length && l.ba.length ? 'twoWay' : 'oneWay'], ['every', 'inner', l.carries && 'live', isSel && 'selected'], `Inside this network\n${ways.join('\n')}`, { dataset: { wireFrom: from, wireTo: to } });
      x -= 40;
      return b;
    });
  }

  function draw() {
    const active = svg.contains(document.activeElement) ? document.activeElement.dataset : null;
    const focused = active?.lead ? `[data-lead="${CSS.escape(active.lead)}"]` : active?.target ? `[data-target="${CSS.escape(active.target)}"]`
      : active?.node ? `[data-node="${CSS.escape(active.node)}"]`
      : active?.add ? `[data-add="${CSS.escape(active.add)}"]` : null;
    layout();
    const d = ctx.data();
    const sel = ctx.selection();
    const t = ctx.showTraffic() ? ctx.traffic() : null;
    for (const l of Object.values(layers)) if (l !== layers.drag) clear(l);
    const { links, every, all } = linksOf(d);
    // A rule from a network to itself stays on its faceplate.
    const inner = new Map();
    const outer = [];
    for (const l of links) {
      if (l.a !== l.b) {
        outer.push(l);
        continue;
      }
      inner.set(l.a, [l]);
    }
    const innerWidth = (list) => (list?.length ?? 0) * 40;
    // How many letters of a name fit before the first badge.
    const room = (marks, start, end, perChar) => Math.max(6, Math.floor((Math.min(end, ...marks.map((m) => +m.querySelector('rect').getAttribute('x'))) - start - 8) / perChar));

    // Traffic per machine, and what the hub stopped, per machine it was headed for.
    const live = new Map((t?.nodes ?? []).map((x) => [x.id, (x.inBps ?? x.txBps) + (x.outBps ?? x.rxBps)]));
    const blocked = new Map();
    for (const x of t?.denied ?? []) {
      if (!x.to.node) continue;
      const b = blocked.get(x.to.node) ?? { attempts: 0, from: new Set() };
      b.attempts += x.attempts;
      b.from.add(x.from.node ?? x.from.address);
      blocked.set(x.to.node, b);
    }
    // Which link each flow travels: the most specific rule that lets it through.
    if (t) {
      const directed = links.flatMap((l) => [
        l.ab.length && { from: l.a, to: l.b, ports: [...new Set(l.ab.flatMap((r) => r.ports))], link: l, forward: true },
        l.ba.length && { from: l.b, to: l.a, ports: [...new Set(l.ba.flatMap((r) => r.ports))], link: l, forward: false },
      ]).filter(Boolean);
      for (const f of t.links) {
        const w = wireFor(directed, d, f);
        if (!w) continue;
        w.link.carries = true;
        if (w.forward) w.link.bpsAB += f.bps.out + f.bps.in;
        else w.link.bpsBA += f.bps.out + f.bps.in;
      }
    }

    for (const b of geo.boxes.values()) {
      if(b.tunnel) {
        const u=b.tunnel;
        const router=s('g',{class:'router',dataset:{target:b.key},role:'button',tabindex:0,'aria-label':'Tunnel '+u.name},
          s('title',{},u.name),s('rect',{x:b.x,y:b.y,width:b.w,height:HEAD,rx:24,class:'tunnel-body'}),
          s('circle',{cx:b.x+45,cy:b.y+42,r:25,fill:'#344858'}),
          s('text',{x:b.x+45,y:b.y+49,'text-anchor':'middle',class:'tunnel-name'},u.pending?'…':u.name[0].toUpperCase()),
          u.photo?s('image',{href:u.photo,x:b.x+20,y:b.y+17,width:50,height:50,preserveAspectRatio:'xMidYMid slice',class:'tunnel-photo',onerror:e=>e.target.remove()}):null,
          s('text',{x:b.x+86,y:b.y+48,class:'tunnel-name'},fit(u.name,22)));
        layers.boxes.append(s('g',{class:'net tunnel',dataset:{box:b.key}},router));
        for(const link of u.links){
          const a=endsOf(link.key.startsWith('node:')?'node:'+link.name:link.name);
          if(!a) continue;
          const right=a.box.x<b.x, start=a.ports[right?1:0], x=b.x+(right?0:b.w), y=b.y+42;
          const dx=(right?1:-1)*Math.max(60,Math.abs(start.x-x)/2);
          layers.wires.append(s('path',{class:'tunnel-cable',dataset:{attachment:link.key.startsWith('node:')?'node:'+link.name:link.name,tunnel:b.key},d:`M${start.x} ${start.y} C${start.x+dx} ${start.y} ${x-dx} ${y} ${x} ${y}`}));
        }
        continue;
      }
      const isAssist = !!b.network.assist;
      const selected = sel?.type === 'network' && sel.name === b.network.name;
      const net = b.network.name;
      // The heading's right-hand end: isolated, then the every-machine globes.
      let right = b.x + b.w - 12;
      const marks = [];
      if (b.network.isolated) {
        marks.push(badge(right, b.y + 27, ['lock'], 'iso', 'Isolated: cut off from every other network; its machines reach only each other'));
        right -= 30;
      }
      if (b.network.enforce) {
        marks.push(badge(right, b.y + 27, ['hub'], 'enforced', 'Proxied over the hub · Rules enforced for all devices on this VLAN'));
        right -= 30;
      }
      if (!isAssist) {
        marks.push(...innerBadges(inner.get(net), right, b.y + 27, sel));
        right -= innerWidth(inner.get(net));
        marks.push(...everyBadges(net, every, right, b.y + 27, sel));
      }
      const g = s('g', { class: ['net', isAssist && 'assist', b.network.isolated && 'isolated', selected && 'selected'], dataset: { box: b.key } });
      g.style.setProperty('--cable', rackColor(b.network));
      g.style.setProperty('--cable-ink', vlanInk(rackColor(b.network)));
      const router = s('g', { class: 'router', dataset: isAssist ? {} : { target: net },
        ...(isAssist ? {} : { tabindex: 0, role: 'button', 'aria-label': `VLAN router ${net}, ${b.network.subnet}${b.network.enforce ? ", proxied over the hub" : ""}` }) },
        s('title', {}, isAssist ? net : `VLAN router · ${net} · ${b.network.subnet}`),
        s('rect', { class: 'net-body', x: b.x, y: b.y, width: b.w, height: HEAD, rx: 10 }),
        s('path', { class: 'net-rule', d: `M${b.x + 1} ${b.y + 51}h${b.w - 2}` }),
        mapGlyph(isAssist ? 'help' : 'router', b.x + 18, b.y + 13, 24, 'net-icon'),
        s('text', { x: b.x + 54, y: b.y + 22, class: 'net-name' }, fit(net, room(marks, b.x + 54, b.x + b.w - 12, ctx.preview ? 15 : 8.6))),
        s('text', { x: b.x + 54, y: b.y + 39, class: 'net-subnet' }, (isAssist ? '' : 'VLAN  ·  ') + (b.network.subnet ?? '')),
        marks,
        isAssist || ctx.readOnly ? null : handlesOf(net).map((p) => handle(p, net)),
      );
      g.append(router, patchPanel(b));
      if (!b.members.length && !isAssist && !ctx.readOnly) {
        const cy = rowY(b.y, 0);
        g.append(
          s('g', { class: 'net-empty', dataset: { add: net }, role: 'button', tabindex: 0, 'aria-label': `Add device to ${net}` },
            s('rect', { x: b.x + 10, y: cy - ROW_H / 2, width: b.w - 20, height: ROW_H, rx: 8 }),
            mapGlyph('plus', b.x + b.w / 2 - 52, cy - 7, 14),
            s('text', { x: b.x + b.w / 2 - 32, y: cy + 4.5 }, 'Add a device'),
          ),
        );
      }
      for (const m of b.members) {
        const tile = geo.tiles.get(m.name);
        const r = tile.rect;
        const state = m.disabled ? 'off' : m.online ? 'on' : 'down';
        const busy = !!live.get(m.id);
        const stop = blocked.get(m.name);
        const isSel = sel?.type === 'node' && sel.name === m.name;
        const about = [deviceLabel(m), m.address, m.disabled ? 'switched off' : m.online ? 'online' : 'offline', busy ? rate(live.get(m.id)) : null].filter(Boolean).join(', ');
        const sel2 = `node:${m.name}`;
        let rx = r.x + r.w - 14;
        const rowMarks = [];
        if (stop) {
          rowMarks.push(badge(rx, tile.cy, ['blocked'], 'stopped', `The hub blocked ${stop.attempts} attempt${stop.attempts === 1 ? '' : 's'} to reach it, from ${[...stop.from].join(', ')}`));
          rx -= 30;
        }
        if (m.kind === 'device') {
          rowMarks.push(...everyBadges(sel2, every, rx, tile.cy, sel));
        }
        g.append(
          s('g', { class: ['tile', state, busy && 'busy', isSel && 'selected', ctx.projectMember?.(m) && 'project-focus', m.kind === 'assist' && 'guest'], dataset: { node: m.name, target: m.kind === 'device' ? sel2 : '' }, tabindex: 0, role: 'button', 'aria-label': `${m.name}, ${about}` },
            s('title', {}, `${m.name}: ${about}`),
            s('rect', { x: r.x, y: r.y, width: r.w, height: r.h, rx: 8 }),
            mapGlyph(machineIcon(m), r.x + 17, tile.cy - 10, 20, 'tile-icon'),
            s('circle', { cx: r.x + 36, cy: tile.cy + 8, r: 4.5, class: 'tile-dot' }),
            s('text', { x: r.x + 49, y: tile.cy - 2, class: 'tile-name' }, fit(m.name, room(rowMarks, r.x + 49, r.x + r.w - 12, ctx.preview ? 12 : 7.6))),
            s('text', { x: r.x + 49, y: tile.cy + 14, class: 'tile-detail' }, `${deviceLabel(m)}  ·  ${m.address}`),
            rowMarks,
            m.kind === 'device' && !ctx.readOnly ? handlesOf(sel2).map((p) => handle(p, sel2)) : null,
          ),
        );
      }
      layers.boxes.append(g);
    }

    if (focused) svg.querySelector(focused)?.focus({ preventScroll: true });

    // Links.
    const { paths, pills } = routeAll(outer);
    for (const l of outer) {
      const pts = paths.get(l.id);
      if (!pts) continue;
      const path = roundPath(pts);
      const isSel = sel?.type === 'wire' && ((sel.from === l.a && sel.to === l.b) || (sel.from === l.b && sel.to === l.a));
      const both = l.ab.length && l.ba.length;
      // Thin where the machines talk straight; thick with the pill where the hub carries it.
      const travel = pathOf(d, l.a, l.b);
      const proxied = travel.kind === 'hub' || travel.kind === 'partly' || !!travel.relays?.size;
      const cut = travel.kind === 'cut';
      // Selecting picks the way rules mostly point, so the panel opens on them first.
      const [from, to] = l.ab.length ? [l.a, l.b] : [l.b, l.a];
      const data = { dataset: { wireFrom: from, wireTo: to, ends: `${boxKeyOf(l.a)} ${boxKeyOf(l.b)}` } };
      const arrow = `url(#${isSel ? 'arrow-hot' : l.carries ? 'arrow-live' : 'arrow'})`;
      const ways = [l.ab.length && `${selectorLabel(l.a)} to ${selectorLabel(l.b)}: ${portsLabel([...new Set(l.ab.flatMap((r) => r.ports))])}`, l.ba.length && `${selectorLabel(l.b)} to ${selectorLabel(l.a)}: ${portsLabel([...new Set(l.ba.flatMap((r) => r.ports))])}`].filter(Boolean);
      const bps = l.bpsAB + l.bpsBA;
      const g = s('g', { class: ['wire', proxied && 'proxied', cut && 'cut', !proxied && !cut && 'direct', both && 'two-way', l.carries && 'live', isSel && 'selected'], ...data },
        s('title', {}, `${ways.join('\n')}\n${pathSentence(travel)}${bps ? `\n${rate(bps)} now` : ''}`),
        s('path', { d: path, class: 'wire-hit' }),
        s('path', { d: path, class: 'wire-line', 'marker-end': l.ab.length ? arrow : undefined, 'marker-start': l.ba.length ? arrow : undefined }),
      );
      if (l.carries) {
        const flow = s('path', { d: path, class: ['flow', l.bpsBA > l.bpsAB && 'back'] });
        // Faster with more traffic, but never quick: a slow drift you notice, not a buzz.
        flow.style.setProperty('--speed', `${Math.max(2.4, 6 - Math.log10(1 + bps / 1000))}s`);
        g.append(flow);
      }
      layers.wires.append(g);
      const pill = proxied || cut ? pills.get(l.id) : null;
      if (pill) {
        const words = cut ? 'paused: isolated' : travel.relays?.size ? 'peer relay' : travel.kind === 'partly' ? 'partly over hub' : 'proxied over hub';
        layers.pills.append(
          s('g', { class: ['proxy-pill', cut && 'cut', isSel && 'selected', l.carries && 'live'], ...data },
            s('title', {}, pathSentence(travel)),
            s('rect', { x: pill.x, y: pill.y, width: pill.w, height: PILL_H, rx: PILL_H / 2 }),
            mapGlyph(cut ? 'lock' : 'hub', pill.x + 6, pill.y + 3, 14),
            pill.w > PILL_ICON_W ? s('text', { x: pill.x + 24, y: pill.y + 14 }, words) : null,
          ),
        );
      }
    }

    // Every machine to every machine has no end to draw at.
    if (all && !ctx.preview) {
      note.hidden = false;
      note.replaceChildren(glyph('globe', 14), `Every machine reaches every machine: ${portsLabel([...new Set(all.flatMap((r) => r.ports))])}`);
      note.onclick = () => ctx.select({ type: 'wire', from: '*', to: '*' });
    } else note.hidden = true;

    const nextShape = [...geo.boxes.values()].map((b) => `${b.key}@${b.x},${b.y},${b.h}`).join('|');
    if (ctx.preview || !fitted || (nextShape !== shape && !steered && !gesture)) fitView();
    shape = nextShape;
  }

  function bounds(all) {
    // Start with the project's racks in view. Fit all still includes every cable.
    const focused = !all && ctx.projectMember
      ? [...geo.boxes.values()].filter(b => b.members.some(ctx.projectMember)) : [];
    const rects = focused.length ? focused : obstacles();
    if (focused.length) {
      for (const t of geo.tiles.values()) if (t.pinned && ctx.projectMember(t.node)) rects.push(t.rect);
    } else for (const l of [layers.wires, layers.pills]) {
      const b = l.childNodes.length ? l.getBBox() : null;
      if (b?.width) rects.push({ x: b.x, y: b.y, w: b.width, h: b.height });
    }
    return {
      minX: Math.min(...rects.map((r) => r.x)),
      minY: Math.min(...rects.map((r) => r.y)),
      maxX: Math.max(...rects.map((r) => r.x + r.w)),
      maxY: Math.max(...rects.map((r) => r.y + r.h)),
    };
  }

  function fitView(all = false) {
    const r = svg.getBoundingClientRect();
    if (!r.width || !geo.boxes.size) return;
    const b = bounds(all);
    const w = b.maxX - b.minX;
    const hgt = b.maxY - b.minY;
    // Clear of the gauges at the top left, the zoom buttons on the right.
    const pad = ctx.preview ? { left: 10, right: 10, top: 10, bottom: 10 } : narrow() ? { left: 18, right: 18, top: note.hidden ? 12 : 56, bottom: 12 } : { left: 40, right: 72, top: 128, bottom: 24 };
    const aw = Math.max(1, r.width - pad.left - pad.right);
    const ah = Math.max(1, r.height - pad.top - pad.bottom);
    // When a docked inspector takes space, keep the routers in view.
    // User-controlled zoom is preserved by the resize observer.
    const docked = !narrow() && document.body.classList.contains('panel-open');
    const floor = ctx.preview || ctx.projectMember || all || docked ? 0.02 : Math.min(0.86, aw / (narrow() && w < BOX_W * 2 ? w : BOX_W));
    const k = Math.max(floor, Math.min(1.15, aw / w, ah / hgt));
    view = { k, x: pad.left + Math.max(0, (aw - w * k) / 2) - b.minX * k, y: pad.top + Math.max(0, (ah - hgt * k) / 2) - b.minY * k };
    applyView();
    fitted = true;
    steered = false;
  }

  function zoom(by, at) {
    const r = svg.getBoundingClientRect();
    const px = at ? at.x - r.left : r.width / 2;
    const py = at ? at.y - r.top : r.height / 2;
    steered = true;
    const k = Math.min(2.5, Math.max(0.02, view.k * by));
    view = { k, x: px - ((px - view.x) / view.k) * k, y: py - ((py - view.y) / view.k) * k };
    applyView();
  }

  // --- gestures -----------------------------------------------------------------------------

  /** Only the router accepts a move. Dropping onto another machine never moves it. */
  const networkAt = (ev) => {
    const p = toWorld(ev);
    for (const b of geo.boxes.values()) if (!b.network.assist && inside(p, { ...b, h: HEAD })) return b;
    return null;
  };

  const targetAt = (ev) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-target]')?.dataset.target || null;
  const clearDrop = () => svg.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));

  svg.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || gesture) return;
    const el = ev.target;
    const at = toWorld(ev);
    const handleEl = el.closest('[data-handle]');
    const socket = el.closest('[data-socket]');
    const lead = socket ? svg.querySelector(`[data-lead="${CSS.escape(socket.dataset.socket)}"]`) : el.closest('[data-lead]');
    const wire = el.closest('[data-wire-from]');
    const tileEl = el.closest('[data-node]');
    const boxEl = el.closest('[data-box]');
    if (handleEl) {
      gesture = { type: 'wire', from: handleEl.dataset.handle, origin: { x: +handleEl.dataset.x, y: +handleEl.dataset.y }, start: at, moved: false };
      svg.classList.add('wiring');
    } else if (lead && !ctx.readOnly && geo.tiles.get(lead.dataset.lead)?.node.kind === 'device') {
      gesture = { type: 'plug', name: lead.dataset.lead, el: lead, start: at, moved: false };
    } else if (wire?.classList.contains('wire') || wire?.classList.contains('proxy-pill')) {
      gesture = { type: 'unlink', el: wire, start: at, moved: false };
    } else if (el.closest('[data-wire-from]')) {
      const w = el.closest('[data-wire-from]');
      ctx.select({ type: 'wire', from: w.dataset.wireFrom, to: w.dataset.wireTo });
      return;
    } else if (el.closest('[data-add]')) {
      ctx.addMachine(el.closest('[data-add]').dataset.add);
      return;
    } else if (tileEl) {
      const tile = geo.tiles.get(tileEl.dataset.node);
      gesture = { type: 'tile', el: tileEl, name: tileEl.dataset.node, start: at, kind: tile.node.kind, moved: false };
    } else if (boxEl) {
      const b = geo.boxes.get(boxEl.dataset.box);
      gesture = { type: 'box', key: b.key, el: boxEl, start: at, origin: { x: b.x, y: b.y }, moved: false };
    } else {
      gesture = { type: 'pan', start: { x: ev.clientX, y: ev.clientY }, origin: { ...view }, moved: false };
    }
    gesture.pointerId = ev.pointerId;
    svg.setPointerCapture(ev.pointerId);
  });

  // Use a flexible curve while moving. Recompute the full routes once on release.
  function stretchLinks(g, dx, dy) {
    if (!g.links) {
      g.links = [];
      const moves = sel => {
        const tile = sel.startsWith('node:') && geo.tiles.get(sel.slice(5));
        if (g.type === 'tile') return sel === 'node:' + g.name;
        return tile ? !tile.pinned && tile.group === g.key : 'net:' + sel === g.key;
      };
      for (const wire of layers.wires.children) {
        if(wire.dataset.tunnel){
          g.links.push({paths:[wire],p:wire.getPointAtLength(0),q:wire.getPointAtLength(wire.getTotalLength()),start:moves(wire.dataset.attachment),end:g.type==='box' && g.key===wire.dataset.tunnel});
          continue;
        }
        const a = wire.dataset.wireFrom, b = wire.dataset.wireTo;
        const start = moves(a <= b ? a : b), end = moves(a <= b ? b : a);
        if (!start && !end) continue;
        const path = wire.querySelector('.wire-line');
        const p = path.getPointAtLength(0), q = path.getPointAtLength(path.getTotalLength());
        g.links.push({ paths: wire.querySelectorAll('path'), p, q, start, end });
      }
      for (const pill of layers.pills.children) {
        if (moves(pill.dataset.wireFrom) || moves(pill.dataset.wireTo)) pill.classList.add('stale');
      }
    }
    for (const { paths, p, q, start, end } of g.links) {
      const x = p.x + (start ? dx : 0), y = p.y + (start ? dy : 0);
      const u = q.x + (end ? dx : 0), v = q.y + (end ? dy : 0);
      const mid = (x + u) / 2;
      for (const path of paths) path.setAttribute('d', `M${x} ${y} C${mid} ${y} ${mid} ${v} ${u} ${v}`);
    }
  }

  svg.addEventListener('pointermove', (ev) => {
    if (!gesture || gesture.pointerId !== ev.pointerId) return;
    const at = toWorld(ev);
    const dist = gesture.type === 'pan' ? Math.hypot(ev.clientX - gesture.start.x, ev.clientY - gesture.start.y) : Math.hypot(at.x - gesture.start.x, at.y - gesture.start.y) * view.k;
    if (dist > 4) gesture.moved = true;
    if (!gesture.moved) return;
    if (gesture.type === 'pan') {
      steered = true;
      view = { ...view, x: gesture.origin.x + ev.clientX - gesture.start.x, y: gesture.origin.y + ev.clientY - gesture.start.y };
      applyView();
    } else if (gesture.type === 'box') {
      const dx = at.x - gesture.start.x;
      const dy = at.y - gesture.start.y;
      gesture.el.setAttribute('transform', `translate(${dx} ${dy})`);
      gesture.el.classList.add('lifted');
      for (const el of gesture.el.querySelectorAll('[data-node], [data-lead]')) {
        const t = geo.tiles.get(el.dataset.node ?? el.dataset.lead);
        if (!t?.pinned) continue;
        el.setAttribute('transform', `translate(${-dx} ${-dy})`);
        el.querySelector('.lead-line')?.setAttribute('d', cablePath(+el.dataset.px + dx, +el.dataset.py + dy, t.rect.x, t.cy - G));
      }
      stretchLinks(gesture, dx, dy);
    } else if (gesture.type === 'wire') {
      const p = gesture.origin;
      const over = targetAt(ev);
      const ok = over && over !== gesture.from;
      const tip = ok ? handlesOf(over).sort((a, b) => Math.abs(a.x - at.x) - Math.abs(b.x - at.x))[0] : at;
      const mid = (p.x + tip.x) / 2;
      const d = `M${p.x} ${p.y} C${mid} ${p.y} ${mid} ${tip.y} ${tip.x} ${tip.y}`;
      clear(layers.drag).append(s('path', { d, class: ['drawing', ok && 'snapped'], 'marker-end': 'url(#arrow-hot)' }));
      clearDrop();
      if (ok) svg.querySelector(`[data-target="${CSS.escape(over)}"]`)?.classList.add('drop-target');
    } else if (gesture.type === 'unlink') {
      gesture.el.classList.add('stale');
      clear(layers.drag).append(s('path', { class: 'drawing', d: `M${gesture.start.x} ${gesture.start.y} L${at.x} ${at.y}` }),
        s('text', { x: at.x + 12, y: at.y - 12, class: 'drag-ghost-text' }, 'Unplug link'));
    } else if (gesture.type === 'plug' || gesture.type === 'tile') {
      const t = geo.tiles.get(gesture.name);
      const dx = at.x - gesture.start.x, dy = at.y - gesture.start.y;
      const lead = svg.querySelector(`[data-lead="${CSS.escape(gesture.name)}"]`);
      if (gesture.type === 'plug') {
        lead.classList.add('lifting');
        const over = networkAt(ev);
        clear(layers.drag).append(s('path', { class: 'drawing', d: cablePath(at.x, at.y, t.rect.x, t.cy - G) }),
          s('text', { x: at.x + 12, y: at.y - 12, class: 'drag-ghost-text' }, over ? 'Plug into ' + over.network.name : t.node.disabled ? 'Choose a router' : 'Unplug'));
        if (over) layers.drag.lastElementChild.style.fill = vlanInk(rackColor(over.network));
      } else {
        gesture.el.setAttribute('transform', `translate(${dx} ${dy})`);
        gesture.el.classList.add('lifted');
        lead.setAttribute('transform', `translate(${dx} ${dy})`);
        lead.querySelector('.lead-line')?.setAttribute('d', cablePath(+lead.dataset.px - dx, +lead.dataset.py - dy, t.rect.x, t.cy - G));
        stretchLinks(gesture, dx, dy);
      }
      clearDrop();
      const over = networkAt(ev);
      if (!ctx.readOnly && over && (t.node.disabled || t.group !== over.key)) svg.querySelector(`[data-box="${CSS.escape(over.key)}"]`)?.classList.add('drop-target');
    }
  });

  const end = (ev) => {
    if (!gesture || gesture.pointerId !== ev.pointerId) return;
    const g = gesture;
    gesture = null;
    svg.classList.remove('wiring');
    clear(layers.drag);
    clearDrop();
    if (ev.type !== 'pointerup') return draw();
    if (g.type === 'pan') {
      if (!g.moved) ctx.select(null);
    } else if (g.type === 'box') {
      const b = geo.boxes.get(g.key);
      if (!g.moved) {
        if(b.tunnel) return ctx.tunnelDetails(b.tunnel.id);
        if (!b.network.assist) ctx.select({ type: 'network', name: b.network.name });
        return;
      }
      const at = toWorld(ev);
      local = { ...positions(), [g.key]: { x: snap(g.origin.x + at.x - g.start.x), y: snap(g.origin.y + at.y - g.start.y) } };
      steered = true;
      draw();
      ctx.saveLayout(local);
    } else if (g.type === 'wire') {
      const to = targetAt(ev);
      draw();
      if (g.moved) connect(g.from, to);
      else ctx.chooseDestination(g.from);
    } else if (g.type === 'unlink') {
      const { wireFrom: from, wireTo: to } = g.el.dataset;
      draw();
      if (!g.moved) ctx.select({ type: 'wire', from, to });
      else if (!targetAt(ev)) ctx.unplug(from, to);
    } else if (g.type === 'plug') {
      const t = geo.tiles.get(g.name);
      const over = networkAt(ev);
      draw();
      if (!g.moved) ctx.plug(t.node);
      else if(over?.tunnel) ctx.attachTunnel(over.tunnel.id,"node:"+t.node.name);
      else if (over) ctx.plug(t.node, over.network.name);
      else if (!t.node.disabled && !targetAt(ev)) ctx.plug(t.node);
    } else if (g.type === 'tile') {
      if (!g.moved) return ctx.select({ type: 'node', name: g.name });
      const t = geo.tiles.get(g.name);
      const over = networkAt(ev);
      if(over?.tunnel) { draw(); return ctx.attachTunnel(over.tunnel.id,"node:"+g.name); }
      if (over && g.kind === 'device' && !ctx.readOnly) {
        draw();
        if (t.node.disabled) ctx.plug(t.node, over.network.name);
        else if (t.group !== over.key) ctx.move(g.name, over.network.name);
        return;
      }
      const at = toWorld(ev);
      local = { ...positions(), [t.key]: { x: snap(t.rect.x + at.x - g.start.x), y: snap(t.rect.y + at.y - g.start.y) } };
      steered = true;
      draw();
      ctx.saveLayout(local);
    }
  };
  // A touch can synthesize a click on the dialog opened under the finger by pointerup.
  svg.addEventListener('touchstart', ev => {
    if (ev.target.closest('[data-handle]') && ev.cancelable) ev.preventDefault();
  }, { passive: false });
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('lostpointercapture', end);
  svg.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    // The wheel moves around; pinch or ctrl and the wheel zooms.
    if (ev.ctrlKey) return zoom(Math.exp(-ev.deltaY * 0.01), { x: ev.clientX, y: ev.clientY });
    steered = true;
    view = { ...view, x: view.x - ev.deltaX, y: view.y - ev.deltaY };
    applyView();
  }, { passive: false });
  svg.addEventListener('keydown', (ev) => {
    const add = ev.target.closest?.('[data-add]');
    if (add && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      ctx.addMachine(add.dataset.add);
      return;
    }
    const target = ev.target.closest?.('[data-target]')?.dataset.target;
    if(target?.startsWith('tunnel:') && ['Enter',' '].includes(ev.key)){ev.preventDefault();return ctx.tunnelDetails(target.slice(7));}
    if (target && ev.key === ' ' && !ctx.readOnly) {
      ev.preventDefault();
      ctx.chooseDestination(target);
      return;
    }
    const router = ev.target.closest?.('.router[data-target]');
    if (router && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      ctx.select({ type: 'network', name: router.dataset.target });
    }
    const plug = ev.target.closest?.('[data-lead]');
    if (plug && !ctx.readOnly && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      ctx.plug(geo.tiles.get(plug.dataset.lead).node);
      return;
    }
    const tile = ev.target.closest?.('[data-node]');
    if (tile && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      ctx.select({ type: 'node', name: tile.dataset.node });
    }
  });
  const ro = new ResizeObserver(() => {
    if (!fitted || !steered) fitView();
  });
  ro.observe(host);
  const reflow = () => {
    if (!local && !steered) previous = null;
    if (!gesture) draw();
  };
  phone.addEventListener('change', reflow);

  return {
    render() {
      if (!gesture) draw();
    },
    /** Whether a gesture is under way: data refreshes wait until it ends. */
    busy: () => !!gesture,
    fit: () => fitView(true),
    locate,
    zoomIn: () => zoom(1.25),
    zoomOut: () => zoom(0.8),
    /** Lay the networks out afresh, linked ones side by side, and keep it. */
    arrange() {
      const d = ctx.data();
      const groups = groupsOf(d);
      local = autoLayout(groups, d);
      steered = false;
      draw();
      fitView();
      local = positions();
      ctx.saveLayout(local);
    },
    destroy() {
      ro.disconnect();
      phone.removeEventListener('change', reflow);
      svg.remove();
      note.remove();
      document.removeEventListener('keydown', cancelWire, true);
    },
  };
}

// --- auto arrange -------------------------------------------------------------------------------

/**
 * Puts the boxes in the cells of a grid so linked boxes sit side by side and straight lines
 * between linked boxes cross as little as possible and don't pass over other boxes. It
 * tries swaps for a while (simulated annealing, seeded so the same network arranges the
 * same way each time), then turns cells into positions with room for links in between.
 */
export function arrange(items, edges, stack = false) {
  const n = items.length;
  if (!n) return {};
  const cols = stack ? 1 : Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n * 1.6))));
  const rows = Math.max(1, Math.ceil(n / cols) + (n > 4 ? 1 : 0));
  const cells = cols * rows;
  const keys = items.map((x) => x.key);
  const index = new Map(keys.map((k, i) => [k, i]));
  const E = edges.map((e) => ({ a: index.get(e.a), b: index.get(e.b), w: e.w })).filter((e) => e.a !== undefined && e.b !== undefined);
  const degree = keys.map((_, i) => E.reduce((s, e) => s + (e.a === i || e.b === i ? e.w : 0), 0));

  // Cells from the middle outwards, so the busiest boxes start in the middle.
  const mid = { c: (cols - 1) / 2, r: (rows - 1) / 2 };
  const order = Array.from({ length: cells }, (_, i) => i).sort((x, y) => {
    const dx = Math.hypot((x % cols) - mid.c, Math.floor(x / cols) - mid.r);
    const dy = Math.hypot((y % cols) - mid.c, Math.floor(y / cols) - mid.r);
    return dx - dy;
  });
  const byDegree = keys.map((_, i) => i).sort((x, y) => degree[y] - degree[x]);
  const cellOf = new Int32Array(n);
  const at = new Int32Array(cells).fill(-1);
  byDegree.forEach((item, i) => {
    cellOf[item] = order[i];
    at[order[i]] = item;
  });

  // Columns are wider than rows are tall, so a step across counts for a bit more.
  const pos = (cell) => ({ x: (cell % cols) * 1.4, y: Math.floor(cell / cols) });
  const cross = (p1, p2, p3, p4) => {
    const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const d1 = d(p3, p4, p1);
    const d2 = d(p3, p4, p2);
    const d3 = d(p1, p2, p3);
    const d4 = d(p1, p2, p4);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  };
  const nearSegment = (p, a, b) => {
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy || 1)));
    return Math.hypot(a.x + vx * t - p.x, a.y + vy * t - p.y);
  };
  function cost() {
    let c = 0;
    const P = Array.from(cellOf, (cell) => pos(cell));
    for (const e of E) {
      const a = P[e.a];
      const b = P[e.b];
      const dc = Math.abs(cellOf[e.a] % cols - cellOf[e.b] % cols);
      const dr = Math.abs(Math.floor(cellOf[e.a] / cols) - Math.floor(cellOf[e.b] / cols));
      c += e.w * ((dc + dr) * 10 + (dc && dr ? 4 : 0));
      // A box sitting on the straight line between two linked boxes is in the way.
      for (let i = 0; i < n; i++) if (i !== e.a && i !== e.b && nearSegment(P[i], a, b) < 0.4) c += 18 * e.w;
    }
    for (let i = 0; i < E.length; i++) {
      for (let j = i + 1; j < E.length; j++) {
        const x = E[i];
        const y = E[j];
        if (x.a === y.a || x.a === y.b || x.b === y.a || x.b === y.b) continue;
        if (cross(P[x.a], P[x.b], P[y.a], P[y.b])) c += 30;
      }
    }
    // Boxes without links drift to the edge, out of the way.
    for (let i = 0; i < n; i++) if (!degree[i]) c += 2 * (rows - Math.abs(Math.floor(cellOf[i] / cols) - mid.r));
    return c;
  }

  let seed = 0x9e3779b9 ^ (n * 7919 + E.length);
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let now = cost();
  let best = now;
  let bestCells = Int32Array.from(cellOf);
  const steps = n < 3 ? 0 : 6000;
  for (let i = 0; i < steps; i++) {
    const temp = 30 * (1 - i / steps) + 0.05;
    const x = Math.floor(rand() * cells);
    const y = Math.floor(rand() * cells);
    if (x === y || (at[x] < 0 && at[y] < 0)) continue;
    const swap = () => {
      const ix = at[x];
      const iy = at[y];
      at[x] = iy;
      at[y] = ix;
      if (ix >= 0) cellOf[ix] = y;
      if (iy >= 0) cellOf[iy] = x;
    };
    swap();
    const next = cost();
    if (next <= now || rand() < Math.exp((now - next) / temp)) {
      now = next;
      if (now < best) {
        best = now;
        bestCells = Int32Array.from(cellOf);
      }
    } else swap();
  }

  // Cells to positions, leaving out rows and columns nobody ended up in.
  const usedCols = [...new Set(Array.from(bestCells, (c) => c % cols))].sort((a, b) => a - b);
  const usedRows = [...new Set(Array.from(bestCells, (c) => Math.floor(c / cols)))].sort((a, b) => a - b);
  const rowH = usedRows.map((r) => Math.max(...items.filter((_, i) => Math.floor(bestCells[i] / cols) === r).map((x) => x.h)));
  const rowTop = [];
  let y = 0;
  for (const hgt of rowH) {
    rowTop.push(y);
    y = snap(y + hgt + GAP_Y);
  }
  const out = {};
  items.forEach((it, i) => {
    const c = usedCols.indexOf(bestCells[i] % cols);
    const r = usedRows.indexOf(Math.floor(bestCells[i] / cols));
    out[it.key] = { x: c * (BOX_W + GAP_X), y: rowTop[r] };
  });
  return out;
}

// --- routing ------------------------------------------------------------------------------------

/**
 * Links run along a grid of points 12px apart, around the boxes. Each is the cheapest path
 * from one of its start's edge points to one of its end's: length, plus a charge for each
 * turn, for hugging a box, and for crossing another link, and a heavy one for running
 * along a stretch another link already uses. Links are routed shortest first, so short
 * ones take the direct channels and longer ones go round them.
 */
function makeGrid(boxes) {
  const PAD = 20 * G;
  const minX = Math.floor((Math.min(...boxes.map((b) => b.x)) - PAD) / G) * G;
  const minY = Math.floor((Math.min(...boxes.map((b) => b.y)) - PAD) / G) * G;
  const maxX = Math.ceil((Math.max(...boxes.map((b) => b.x + b.w)) + PAD) / G) * G;
  const maxY = Math.ceil((Math.max(...boxes.map((b) => b.y + b.h)) + PAD) / G) * G;
  const cols = (maxX - minX) / G + 1;
  const rows = (maxY - minY) / G + 1;
  const n = cols * rows;
  if (n > 1_000_000) return { route: () => null };
  const blocked = new Uint8Array(n);
  const near = new Uint8Array(n);
  const mark = (arr, b, pad) => {
    const i0 = Math.max(0, Math.ceil((b.x - pad - minX) / G));
    const i1 = Math.min(cols - 1, Math.floor((b.x + b.w + pad - minX) / G));
    const j0 = Math.max(0, Math.ceil((b.y - pad - minY) / G));
    const j1 = Math.min(rows - 1, Math.floor((b.y + b.h + pad - minY) / G));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) arr[j * cols + i] = 1;
  };
  for (const b of boxes) {
    mark(blocked, b, 6);
    mark(near, b, 18);
  }
  // How many links already run through each point, across (H) and down (V).
  const useH = new Uint8Array(n);
  const useV = new Uint8Array(n);
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const TURN = 4;
  const ALONG = 40;
  const CROSS = 40;
  // Running in the lane right beside another link: two thick lines 12px apart read as one.
  const BESIDE = 14;
  // Leaving or arriving where another link already does: their ends would merge into one stub.
  const SHARE = 90;
  // A lane above or below a machine's line is for when the line itself is taken.
  const OFF = 14;
  const usedPorts = new Set();
  const portKey = (p) => `${p.x},${p.y},${p.dx},${p.dy}`;
  const HUG = 1;
  const idx = (x, y) => {
    const i = Math.round((x - minX) / G);
    const j = Math.round((y - minY) / G);
    return i >= 0 && j >= 0 && i < cols && j < rows ? j * cols + i : -1;
  };
  const dirOf = (dx, dy) => (dx === 1 ? 0 : dx === -1 ? 1 : dy === 1 ? 2 : 3);
  const stepCost = (p, d) => 1 + (near[p] ? HUG : 0) + (d < 2
    ? (useH[p] ? ALONG : 0) + (useV[p] ? CROSS : 0) + (useH[p - cols] || useH[p + cols] ? BESIDE : 0)
    : (useV[p] ? ALONG : 0) + (useH[p] ? CROSS : 0) + (useV[p - 1] || useV[p + 1] ? BESIDE : 0));

  const g = new Float64Array(n * 4);
  const prev = new Int32Array(n * 4);

  function route(fromPorts, toPorts) {
    g.fill(Infinity);
    const goals = new Map();
    for (const p of toPorts) {
      const q = idx(p.x + p.dx * G, p.y + p.dy * G);
      const extra = (usedPorts.has(portKey(p)) ? SHARE : 0) + (p.off ? OFF : 0);
      if (q >= 0 && !blocked[q] && !(goals.get(q)?.extra <= extra)) goals.set(q, { port: p, need: dirOf(-p.dx, -p.dy), extra });
    }
    if (!goals.size) return null;
    const goalPts = [...goals.keys()].map((q) => [q % cols, Math.floor(q / cols)]);
    const est = (p) => {
      const x = p % cols;
      const y = (p - x) / cols;
      let best = Infinity;
      for (const [gx, gy] of goalPts) best = Math.min(best, Math.abs(gx - x) + Math.abs(gy - y));
      return best;
    };
    const heap = new Heap();
    const starts = new Map();
    for (const p of fromPorts) {
      const q = idx(p.x + p.dx * G, p.y + p.dy * G);
      if (q < 0 || blocked[q]) continue;
      const st = q * 4 + dirOf(p.dx, p.dy);
      const cost = stepCost(q, dirOf(p.dx, p.dy)) + (usedPorts.has(portKey(p)) ? SHARE : 0) + (p.off ? OFF : 0);
      if (cost < g[st]) {
        g[st] = cost;
        prev[st] = -1;
        starts.set(st, p);
        heap.push(cost + est(q), st);
      }
    }
    let best = Infinity;
    let bestState = -1;
    let pops = 0;
    while (heap.size && pops++ < 400000) {
      const [f, st] = heap.pop();
      if (f >= best) break;
      const cost = g[st];
      const p = st >> 2;
      if (f > cost + est(p) + 1e-9) continue;
      const d = st & 3;
      const goal = goals.get(p);
      if (goal && !starts.has(st)) {
        // Arriving from the side means a turn, and the last step in runs across this point
        // on the edge's axis, which another link may already use.
        const across = goal.need < 2 ? useH[p] : useV[p];
        const total = cost + goal.extra + (d === goal.need ? 0 : TURN + (across ? ALONG : 0));
        if (total < best) {
          best = total;
          bestState = st;
        }
      }
      const x = p % cols;
      const y = (p - x) / cols;
      for (let nd = 0; nd < 4; nd++) {
        // No turning straight back.
        if ((nd ^ 1) === d) continue;
        const nx = x + DIRS[nd][0];
        const ny = y + DIRS[nd][1];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const q = ny * cols + nx;
        if (blocked[q]) continue;
        const c = cost + stepCost(q, nd) + (nd === d ? 0 : TURN);
        const ns = q * 4 + nd;
        if (c < g[ns]) {
          g[ns] = c;
          prev[ns] = st;
          heap.push(c + est(q), ns);
        }
      }
    }
    if (bestState < 0) return null;

    // Back from the end to the start, then mark the points this link now uses.
    const states = [];
    for (let st = bestState; st >= 0; st = prev[st]) states.push(st);
    states.reverse();
    const pts = states.map((st) => ({ x: minX + ((st >> 2) % cols) * G, y: minY + Math.floor((st >> 2) / cols) * G }));
    for (const st of states) {
      if ((st & 3) < 2) useH[st >> 2]++;
      else useV[st >> 2]++;
    }
    // A corner counts on both axes, so no other link runs straight through it.
    for (let i = 1; i < states.length; i++) {
      if ((states[i] & 3) !== (states[i - 1] & 3)) {
        const p = states[i - 1] >> 2;
        useH[p]++;
        useV[p]++;
      }
    }
    const start = starts.get(states[0]);
    const end = goals.get(bestState >> 2);
    usedPorts.add(portKey(start));
    usedPorts.add(portKey(end.port));
    if ((bestState & 3) !== end.need) {
      if (end.need < 2) useH[bestState >> 2]++;
      else useV[bestState >> 2]++;
    }
    return simplify([{ x: start.x, y: start.y }, ...pts, { x: end.port.x, y: end.port.y }]);
  }

  return { route };
}

/** Straight stretches of a path, each with its two ends. */
const stretches = (pts) => pts.slice(1).map((b, i) => ({ a: pts[i], b }));

/** How many times the links cross one another. */
function crossings(paths) {
  const all = [...paths.values()].map(stretches);
  let n = 0;
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      for (const s of all[i]) {
        for (const t of all[j]) {
          const [hz, vt] = s.a.y === s.b.y ? [s, t] : [t, s];
          if (hz.a.y !== hz.b.y || vt.a.x !== vt.b.x || hz === vt) continue;
          const x = vt.a.x;
          const y = hz.a.y;
          if (x > Math.min(hz.a.x, hz.b.x) && x < Math.max(hz.a.x, hz.b.x) && y > Math.min(vt.a.y, vt.b.y) && y < Math.max(vt.a.y, vt.b.y)) n++;
        }
      }
    }
  }
  return n;
}

const pathLength = (pts) => pts.slice(1).reduce((s, p, i) => s + Math.abs(p.x - pts[i].x) + Math.abs(p.y - pts[i].y), 0);

/**
 * Where a link's pill goes: centred on its longest straight stretch that has room, clear of
 * the boxes, the other pills and the other links; just the hub icon where there's no room
 * for the words. A link too crowded for even the icon goes without; it's still drawn thick.
 */
function placePill(pts, boxes, taken, others, compact) {
  const segs = stretches(pts).map((x) => ({ ...x, len: Math.abs(x.b.x - x.a.x) + Math.abs(x.b.y - x.a.y) })).sort((x, y) => y.len - x.len);
  const hits = (r, x, pad) => r.x < x.x + x.w + pad && r.x + r.w > x.x - pad && r.y < x.y + x.h + pad && r.y + r.h > x.y - pad;
  const lines = others.flatMap(stretches).map(({ a, b }) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }));
  const clear = (r) => !boxes.some((x) => hits(r, x, 4)) && !taken.some((x) => hits(r, x, 6)) && !lines.some((x) => hits(r, x, 3));
  for (const w of compact ? [PILL_ICON_W] : [PILL_W, PILL_ICON_W]) {
    for (const s of segs) {
      const across = s.a.y === s.b.y;
      // The words need the stretch well clear of them; going up or down, a stub either side.
      if (s.len < (across ? w + 28 : w > PILL_ICON_W ? 84 : PILL_H + 28)) continue;
      for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const cx = s.a.x + (s.b.x - s.a.x) * f;
        const cy = s.a.y + (s.b.y - s.a.y) * f;
        const r = { x: cx - w / 2, y: cy - PILL_H / 2, w, h: PILL_H };
        if (!clear(r)) continue;
        // Within the stretch, with the stretch's ends free for its corners.
        if (across && (Math.min(s.a.x, s.b.x) > r.x - 12 || Math.max(s.a.x, s.b.x) < r.x + w + 12)) continue;
        if (!across && (Math.min(s.a.y, s.b.y) > r.y - 12 || Math.max(s.a.y, s.b.y) < r.y + PILL_H + 12)) continue;
        taken.push(r);
        return r;
      }
    }
  }
  return null;
}

/** Drops the points in the middle of straight runs, leaving the corners. */
function simplify(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) continue;
    out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** An SVG path through the points with each corner rounded off. */
function roundPath(pts) {
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const r = Math.min(10, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2);
    const ux = Math.sign(b.x - a.x);
    const uy = Math.sign(b.y - a.y);
    const vx = Math.sign(c.x - b.x);
    const vy = Math.sign(c.y - b.y);
    d += ` L${b.x - ux * r} ${b.y - uy * r} Q${b.x} ${b.y} ${b.x + vx * r} ${b.y + vy * r}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last.x} ${last.y}`;
}

/** A binary min-heap of [priority, value]. */
class Heap {
  constructor() {
    this.f = [];
    this.v = [];
  }
  get size() {
    return this.f.length;
  }
  push(f, v) {
    const a = this.f;
    const b = this.v;
    let i = a.length;
    a.push(f);
    b.push(v);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (a[up] <= f) break;
      a[i] = a[up];
      b[i] = b[up];
      i = up;
    }
    a[i] = f;
    b[i] = v;
  }
  pop() {
    const a = this.f;
    const b = this.v;
    const top = [a[0], b[0]];
    const f = a.pop();
    const v = b.pop();
    if (a.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1] < a[c]) c++;
        if (a[c] >= f) break;
        a[i] = a[c];
        b[i] = b[c];
        i = c;
      }
      a[i] = f;
      b[i] = v;
    }
    return top;
  }
}

/** Whether a rule's port list lets a flow's port through: 22/tcp, 53/udp, 8000-8100/tcp, icmp or any. */
function portAllows(rulePort, flowPort) {
  const r = rulePort.trim().toLowerCase();
  if (r === 'any' || r === '*') return true;
  const [num, proto = ''] = flowPort.split('/');
  if (r === 'icmp' || r === 'ping') return flowPort === 'icmp';
  const m = /^(\d{1,5})(?:-(\d{1,5}))?(?:\/(tcp|udp))?$/.exec(r);
  if (!m || !/^\d+$/.test(num)) return false;
  const port = Number(num);
  return port >= Number(m[1]) && port <= Number(m[2] ?? m[1]) && (!m[3] || m[3] === proto);
}

/**
 * The way through a link that lets a flow through, the most specific when several do
 * (a machine-to-machine rule before a network one).
 */
function wireFor(wires, d, link) {
  if (!link.from.node || !link.to.node) return null;
  const node = (name) => d.nodes.find((n) => n.name === name);
  const src = node(link.from.node);
  const dst = node(link.to.node);
  if (!src || !dst) return null;
  const score = (sel, n) => (sel === `node:${n.name}` ? 3 : sel === n.network ? 2 : 0);
  let best = null;
  for (const w of wires) {
    const a = score(w.from, src);
    const b = score(w.to, dst);
    if (!a || !b) continue;
    if (!link.ports.some((fp) => w.ports.some((rp) => portAllows(rp, fp)))) continue;
    if (!best || a + b > best.s) best = { w, s: a + b };
  }
  return best?.w ?? null;
}

export { selectorLabel };
