// How the owner's devices connect: friends on the left, the devices in the
// middle, what goes out to the internet on the right. It stops at devices: no
// tubs, sites or agents. It only shows; each card opens where that is changed.
import { oneEach } from './machines.js';

/**
 * @typedef {import('./machines.js').Shown} Shown
 * @typedef {import('./machines.js').Agent} Agent
 * @typedef {{ leaderUrl?: string, publics?: { addresses: string[] }[], external?: { url: string, via?: string }[] }} Tub
 * @typedef {{ domain?: string, via?: string, paused?: boolean }} Way
 * @typedef {{ enabled?: boolean, domain?: string, via?: string, tunnels?: Way[], proxies?: { domain: string, kind: string }[], sharedProxy?: { domain: string, name: string, avatar?: string }, relay?: { domain: string } }} Tunnel
 * @typedef {{ id: string, name?: string, avatar?: string, online?: boolean, connected?: number }} Share
 * @typedef {{ sharing?: boolean, directory?: { shares?: Share[], shared?: { name: string, avatar?: string, rules?: { web?: { domain: string } } } } }} Relay
 * @typedef {{ id: string, name: string, photo?: string, online?: boolean, pending?: boolean }} FriendTunnel
 * @typedef {{ name: string, kind?: string, deviceType?: string, online?: boolean, disabled?: boolean, os?: string, tub?: string, localTub?: string, tubInstance?: string }} NetNode
 * @typedef {{ on: boolean, kind: 'own' | 'join' | 'shebang', nodes: NetNode[], tunnels: FriendTunnel[] }} Net
 * @typedef {{ role?: string, source: string, active?: string, direct: { joined: boolean } }} Leader
 * @typedef {{ here: import('./machines.js').Place, places: import('./machines.js').Place[], machines: import('./machines.js').Machine[], agents: Agent[], leader?: Leader | null, tubs?: Tub[] | null, tunnel?: Tunnel | null, relay?: Relay | null, net?: Net | null }} Known
 *
 * @typedef {'on' | 'off' | 'waiting' | 'none'} State none: known, and not linked
 * @typedef {{ id: string, name: string, state: State, how: ('net' | 'ssh' | 'tubs')[], machine?: Shown, os?: string, here?: boolean, leader?: boolean }} Device
 * @typedef {{ id: string, name?: string, avatar?: string, state: State, net?: boolean, lends?: boolean, stopped?: boolean }} Friend
 * @typedef {{ id: string, way: string, name?: string, domains: string[], state: State }} Outside
 */

const same = (/** @type {string | undefined} */ a, /** @type {string | undefined} */ b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** What stands first when some of a group are off. @type {State[]} */
const ORDER = ['on', 'waiting', 'off', 'none'];
const byState = (/** @type {{ state: State }} */ a, /** @type {{ state: State }} */ b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state);

/**
 * Who connects to whom, from what tubd and the dashboard already know. The
 * first devices are the leader, when it is another machine, and this one.
 * @param {Known} k @returns {{ friends: Friend[], devices: Device[], outside: Outside[] }}
 */
export function fleetGraph(k) {
  const shown = oneEach(k.machines, [k.here, ...k.places.filter((p) => p.kind !== 'here')]);
  // tubd says which machine is this one. Should two carry it, the first is drawn as it.
  const here = shown.find((m) => m.tubs?.kind === 'here');
  const { leader } = k;
  const away = leader?.active && leader.source !== 'local' && (leader.direct.joined || !same(leader.active, k.here.name)) ? leader.active : undefined;
  const named = away ? shown.filter((m) => m !== here && same(m.name, away)) : [];
  /** @type {Shown | undefined} */
  const head = !away ? undefined : named.length === 1 ? named[0] : { id: 'leader', name: away, only: true };
  if (head && !shown.includes(head)) shown.push(head);

  const net = k.net?.on ? k.net : undefined;
  // A tub has its own place on the network. The machine it runs on is the device.
  const nodes = (net?.nodes ?? []).flatMap((n) => {
    if (n.kind === 'assist' || n.tub || n.localTub) return [];
    const tub = n.deviceType === 'tub' || net?.kind === 'join' && !n.deviceType;
    const name = tub ? n.tubInstance : n.name;
    return name ? [{ name, os: tub ? undefined : n.os, on: !!n.online && !n.disabled }] : [];
  });

  /** @type {Device[]} */
  const devices = shown.map((m) => {
    if (m === here) return { id: m.id, name: m.name, state: 'on', how: [], machine: m, here: true, leader: !away && leader?.role === 'leader' };
    const at = shown.filter((x) => same(x.name, m.name)).length === 1 ? nodes.filter((n) => same(n.name, m.name)) : [];
    const ssh = k.agents.some((a) => a.state === 'on' && (a.machine === m.id ? Object.values(a.access).some((x) => x.ssh) : a.access[m.id]?.ssh));
    // An agent signed in to this Tubs, or a Tubs in the same fleet, is a link with no SSH open.
    const tubs = !!m.tubs || m === head || k.agents.some((a) => a.machine === m.id && a.state !== 'off');
    /** @type {Device['how']} */
    const how = [...at.length ? /** @type {const} */ (['net']) : [], ...ssh ? /** @type {const} */ (['ssh']) : []];
    if (!how.length && tubs) how.push('tubs');
    // The network knows best whether the device itself is there. Its Tubs may be the part that doesn't answer.
    const down = at.length ? !at.some((n) => n.on) : m.tubs?.kind === 'worker' && !m.tubs.online;
    return { id: m.id, name: m.name, state: m.waiting ? 'waiting' : !how.length ? 'none' : down ? 'off' : 'on', how, machine: m, leader: m === head };
  });
  for (const n of nodes) {
    // With two machines of that name it could be either, so it is one more. Only this machine is never on its own list.
    if (shown.filter((m) => same(m.name, n.name)).length === 1) continue;
    const known = devices.find((d) => d.id === `net-${n.name.toLowerCase()}`);
    if (!known) devices.push({ id: `net-${n.name.toLowerCase()}`, name: n.name, state: n.on ? 'on' : 'off', how: ['net'], os: n.os });
    else if (n.on) known.state = 'on';
  }
  const first = (/** @type {Device} */ d) => d.here ? 1 : d.leader ? 0 : 2;
  devices.sort((a, b) => first(a) - first(b) || byState(a, b));

  const tunnel = k.tunnel ?? {};
  const lent = k.relay?.directory?.shared ?? tunnel.sharedProxy;
  // Sharing was turned off here, so no friend gets through either way.
  const stopped = k.relay?.sharing === false;
  /** @param {State} state @returns {Pick<Friend, 'state' | 'stopped'>} */
  const now = (state) => stopped ? { state: 'off', stopped } : { state };
  /** @type {Friend[]} */
  const friends = [
    ...(k.relay?.directory?.shares ?? []).map((s) => /** @type {Friend} */ ({ id: `share-${s.id}`, name: s.name, avatar: s.avatar, ...now(!s.connected ? 'waiting' : s.online ? 'on' : 'off') })),
    ...(net?.tunnels ?? []).map((t) => /** @type {Friend} */ ({ id: `tunnel-${t.id}`, name: t.name, avatar: t.photo, state: t.pending ? 'waiting' : t.online ? 'on' : 'off', net: true })),
    ...(lent ? [/** @type {Friend} */ ({ id: 'lent', name: lent.name, avatar: lent.avatar, ...now('on'), lends: true })] : []),
  ].sort(byState);

  /** @type {Map<string, Outside>} */
  const outside = new Map();
  /** @param {string} way @param {string} [domain] @param {string} [name] */
  const out = (way, domain, name) => {
    // Every domain that comes in this way can be switched off.
    const its = (tunnel.tunnels ?? []).filter((x) => (x.via === 'relay' ? 'relay' : 'cloudflare') === way);
    const off = its.length ? its.every((x) => x.paused) : tunnel.enabled === false && (way === 'cloudflare' || way === 'relay');
    const it = outside.get(way) ?? { id: `out-${way}`, way, name, domains: [], state: off ? 'off' : 'on' };
    if (domain && !it.domains.includes(domain)) it.domains.push(domain);
    outside.set(way, it);
  };
  /** @type {[string | undefined, string][]} */
  const ways = [
    ...(tunnel.tunnels ?? [tunnel]).map((x) => /** @type {[string | undefined, string]} */ ([x.domain, x.via === 'relay' ? 'relay' : 'cloudflare'])),
    ...(tunnel.proxies ?? []).map((p) => /** @type {[string, string]} */ ([p.domain, p.kind])),
  ];
  for (const [domain, way] of ways) if (domain) out(way, way === 'relay' ? undefined : domain);
  // Ways out that only a tub's address shows. The longest domain that holds it says which.
  ways.push([tunnel.relay?.domain, 'relay'], [tunnel.sharedProxy?.domain ?? k.relay?.directory?.shared?.rules?.web?.domain, 'friend']);
  for (const t of k.tubs ?? []) {
    for (const host of (t.publics ?? []).flatMap((p) => p.addresses)) {
      const way = ways.filter(([d]) => d && (host === d || host.endsWith('.' + d))).sort((a, b) => (b[0]?.length ?? 0) - (a[0]?.length ?? 0))[0]?.[1] ?? 'web';
      if (way !== 'friend' && !outside.has(way)) out(way);
    }
    for (const e of t.external ?? []) out(Object.keys(WAYS).find((way) => same(WAYS[way]?.name, e.via)) ?? (e.via ? `via:${e.via}` : 'proxy'), undefined, e.via);
  }
  return { friends, devices, outside: [...outside.values()].sort(byState) };
}

const SVG = 'http://www.w3.org/2000/svg';
/** Narrower than this, the groups stack and the lines run down their left. */
const STACK = 900;
const RAIL = 11;

/** @type {Record<string, { logo?: string, icon?: string, name: string }>} */
const WAYS = {
  cloudflare: { logo: 'cloudflare', name: 'Cloudflare' }, relay: { logo: 'tubsdev', name: 'tubs.dev' }, npm: { logo: 'nginxproxymanager', name: 'Nginx Proxy Manager' },
  caddy: { logo: 'caddy', name: 'Caddy' }, traefik: { logo: 'traefikproxy', name: 'Traefik' }, direct: { icon: 'globe', name: 'Direct' }, web: { icon: 'globe', name: 'Web' }, proxy: { icon: 'route', name: 'Your proxy' },
};
const HOW = { net: 'Private network', ssh: 'SSH', tubs: 'Tubs only' };

/**
 * @param {{
 *   h: any, icon: (name: string, size?: number) => Node,
 *   look: (machine: Shown) => Node | null,
 *   person: (url?: string) => Node,
 *   wait: () => Node,
 * }} ui
 */
export function fleetMap(ui) {
  const { h, icon } = ui;
  const lines = document.createElementNS(SVG, 'svg');
  lines.setAttribute('class', 'fm-lines');
  lines.setAttribute('aria-hidden', 'true');
  const cols = { friends: h('section', { class: 'fm-col fm-friends' }), devices: h('section', { class: 'fm-col fm-devices' }), outside: h('section', { class: 'fm-col fm-outside' }) };
  const el = h('div', { class: 'fm' }, lines, cols.friends, cols.devices, cols.outside);
  /** What stands on each side, and whether its line moves. @type {{ side: 'friends' | 'devices' | 'outside', state: State, card: HTMLElement }[]} */
  let ends = [];
  /** @type {HTMLElement | undefined} */
  let home;
  /** @type {HTMLElement | undefined} the leader, when it is another machine */
  let head;
  let drawn = '';

  /** @param {string} name @param {string} words @param {Node} face @param {string} href @param {string} cls */
  const card = (name, words, face, href, cls) => h('a', { class: `fm-card ${cls}`, href },
    h('span', { class: 'fm-ic' }, face), h('span', { class: 'fm-words' }, h('strong', {}, name), words ? h('small', {}, words) : null));

  /** @param {Device} d */
  const device = (d) => card(d.name,
    [d.leader ? 'Fleet leader' : null, d.here ? 'Hosts this dashboard' : null, d.here || d.leader ? null
      : d.state === 'waiting' ? 'Awaiting approval' : d.state === 'off' ? 'Offline' : d.state === 'none' ? 'Not connected' : d.how.map((x) => HOW[x]).join(' · ')].filter(Boolean).join(' · '),
    (d.machine ? ui.look(d.machine) : null) ?? icon(d.machine?.kind === 'laptop' || /darwin|mac|windows/i.test(d.os ?? '') ? 'laptop' : /ios|android/i.test(d.os ?? '') ? 'phone' : 'server', d.here || d.leader ? 24 : 20),
    d.machine ? '#/fleet/machines' : '#/fleet/network', `${d.state}${d.here || d.leader ? ' big' : ''}${d.leader ? ' leader' : ''}`);
  /** @param {Friend} f */
  const friend = (f) => card(f.name || 'Invited friend', f.stopped ? 'Sharing is off' : f.state === 'waiting' ? 'Invite pending' : f.state === 'off' ? 'Offline' : f.lends ? 'Shares a web address' : 'Connected',
    ui.person(f.avatar), f.net ? '#/fleet/network' : '#/fleet/sharing', f.state);
  /** @param {Outside} o */
  const outside = (o) => {
    const way = WAYS[o.way] ?? { icon: 'route', name: o.name ?? 'Your proxy' }, more = o.domains.length - 2;
    return card(way.name, o.state === 'off' ? 'Offline' : [...o.domains.slice(0, 2), ...more > 0 ? [`+${more}`] : []].join(', '),
      way.logo ? h('img', { src: `/brands/${way.logo}.svg`, alt: '', width: 20, height: 20 }) : icon(way.icon ?? 'globe', 20), '#/settings/public', o.state);
  };

  /** @param {Known} k undefined parts are loading, null ones could not be read */
  function show(k) {
    const graph = fleetGraph(k);
    const next = JSON.stringify([graph, [k.relay, k.tunnel, k.tubs, k.net].map((x) => x === undefined ? 0 : x === null ? 1 : 2)]);
    if (next === drawn) return;
    drawn = next;
    const held = /** @type {HTMLElement[]} */ ([...el.querySelectorAll('a')]).indexOf(/** @type {HTMLElement} */ (document.activeElement));
    ends = [];
    home = head = undefined;
    /** @template {{ state: State }} T @param {'friends' | 'devices' | 'outside'} side @param {T[]} these @param {(x: T) => HTMLElement} make */
    const cards = (side, these, make) => these.map((x) => {
      const c = make(x);
      ends.push({ side, state: x.state, card: c });
      return c;
    });
    /** @param {string} title @param {HTMLElement[]} these @param {unknown[]} from @param {[string, string]} empty */
    const group = (title, these, from, [href, words]) => [h('h3', {}, title), ...these,
      from.includes(undefined) ? ui.wait() : from.includes(null) ? h('p', { class: 'fm-lost' }, icon('alert', 15), 'Couldn’t load')
        : these.length ? null : h('a', { class: 'fm-none', href }, icon('plus', 16), words)].filter(Boolean);
    const lead = graph.devices.filter((d) => d.here || d.leader).map((d) => {
      const c = device(d);
      if (d.here) home = c; else head = c;
      return c;
    });
    const rest = cards('devices', graph.devices.filter((d) => !d.here && !d.leader), device);
    const [title, ...body] = group('Your devices', rest, [], ['#/fleet/machines', 'Add a device']);
    cols.devices.replaceChildren(title, ...lead, ...body);
    cols.friends.replaceChildren(...group('Friends', cards('friends', graph.friends, friend), [k.relay, k.net], ['#/fleet/sharing', 'Share with a friend']));
    cols.outside.replaceChildren(...group('External services', cards('outside', graph.outside, outside), [k.tubs, k.tunnel], ['#/settings/public', 'Add a web address']));
    lay();
    if (held >= 0) el.querySelectorAll('a')[held]?.focus({ preventScroll: true });
  }

  /** Draws the lines from where the cards stand. Each starts at this machine, so those that share a stretch move as one. */
  function lay() {
    const width = el.clientWidth;
    if (!width || !home) return;
    const stacked = width < STACK;
    el.classList.toggle('stacked', stacked);
    const base = el.getBoundingClientRect();
    /** @param {HTMLElement} c */
    const box = (c) => {
      const r = c.getBoundingClientRect(), l = r.left - base.left - el.clientLeft, t = r.top - base.top - el.clientTop;
      return { l, t, r: l + r.width, b: t + r.height, x: l + r.width / 2, y: t + r.height / 2 };
    };
    lines.setAttribute('viewBox', `0 0 ${width} ${el.clientHeight}`);
    lines.replaceChildren();
    const at = box(home), mid = box(cols.devices), over = head && box(head);
    if (over) line('devices', 'on', `M${at.x} ${at.t}V${over.b}`);
    // What is off first, so a line that moves is never under it.
    // On a phone they share one line: a friend's blue shows where it leaves it.
    for (const { side, state, card: c } of [...ends].sort((a, b) => byState(b, a) || Number(b.side === 'friends') - Number(a.side === 'friends'))) {
      if (state === 'none') continue;
      const to = box(c);
      if (stacked) { line(side, state, `M${at.l} ${at.y}H${RAIL}${turn(RAIL, at.y, to.l, to.y)}`); continue; }
      if (side === 'devices') { line(side, state, `M${at.x} ${at.b}${turn(at.x, at.b, to.x < at.x ? to.r : to.l, to.y)}`); continue; }
      const [from, near, x] = side === 'friends' ? [at.l, to.r, (to.r + mid.l) / 2] : [at.r, to.l, (mid.r + to.l) / 2];
      line(side, state, Math.abs(to.y - at.y) < 3 ? `M${from} ${at.y}H${near}` : `M${from} ${at.y}H${x}${turn(x, at.y, near, to.y)}`);
    }
  }

  /** Up or down, then across, with the corner rounded. @param {number} x @param {number} y @param {number} toX @param {number} toY */
  function turn(x, y, toX, toY) {
    const r = Math.min(12, Math.abs(toY - y), Math.abs(toX - x));
    return `V${toY - Math.sign(toY - y) * r}Q${x} ${toY} ${x + Math.sign(toX - x) * r} ${toY}H${toX}`;
  }

  /** @param {string} side @param {State} state @param {string} d */
  function line(side, state, d) {
    const g = document.createElementNS(SVG, 'g');
    g.setAttribute('class', `fm-line ${side} ${state}`);
    for (const name of state === 'on' ? ['wire', 'flow'] : ['wire']) {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('class', name);
      p.setAttribute('d', d);
      g.append(p);
    }
    lines.append(g);
  }

  const sizes = new ResizeObserver(lay);
  for (const x of [el, cols.friends, cols.devices, cols.outside]) sizes.observe(x);
  return { el, show };
}
