// Everything this instance is linked to, in one drawing: its machines and the
// agents on them, who comes in from outside, the private network, and the
// sites on the internet. It only shows; each card opens where that is changed.
import { oneEach, shortName } from './agents-map.js';

/**
 * @typedef {import('./agents-map.js').Shown} Shown
 * @typedef {import('./agents-map.js').Agent} Agent
 * @typedef {{ icon?: string, iconUrl?: string, color?: string, app?: string, name?: string }} Look
 * @typedef {{ name: string, site?: unknown, publicUrl?: string, leaderUrl?: string, publics?: { addresses: string[] }[], paused?: string[], external?: { url: string, via?: string }[], services?: { state: string }[], mesh?: string, icon?: string, iconUrl?: string, color?: string, app?: string }} Tub
 * @typedef {{ domain?: string, via?: string }} Way
 * @typedef {{ enabled?: boolean, domain?: string, via?: string, tunnels?: Way[], proxies?: { domain: string, kind: string }[], sharedProxy?: { domain: string, name: string, avatar?: string }, relay?: { domain: string }, dashboard?: string, dashboardAddress?: { public: boolean } }} Tunnel
 * @typedef {{ web?: unknown, mqtt?: unknown, turn?: unknown, ports?: unknown }} Rules
 * @typedef {{ id: string, name?: string, avatar?: string, access: string, rules?: Rules, online?: boolean, connected?: number }} Share
 * @typedef {{ directory?: { shares?: Share[], shared?: { name: string, avatar?: string, access: string, rules?: Rules } }, privateKind?: string }} Relay
 * @typedef {{ id: string, name: string, photo?: string, online?: boolean, pending?: boolean }} FriendTunnel
 * @typedef {{ name: string, kind?: string, deviceType?: string, online?: boolean, disabled?: boolean, os?: string, tub?: string, localTub?: string, tubInstance?: string }} NetNode
 * @typedef {{ on: boolean, kind: 'own' | 'join' | 'shebang', at?: string, nodes: NetNode[], tunnels: FriendTunnel[] }} Net
 * @typedef {{ role?: string, source: string, active?: string, direct: { joined: boolean } }} Leader
 * @typedef {{ here: import('./agents-map.js').Place, places: import('./agents-map.js').Place[], machines: import('./agents-map.js').Machine[], agents: Agent[], workers?: { id: string, tubs?: Tub[] }[], leader?: Leader | null, tubs?: Tub[] | null, tunnel?: Tunnel | null, relay?: Relay | null, net?: Net | null }} Known
 *
 * @typedef {{ name: string, host: string, url: string, live: boolean, look?: Look }} Site
 * @typedef {'web' | 'mqtt' | 'turn' | 'ports' | 'net'} Use
 * @typedef {{ id: string, col: 'in' | 'mid' | 'out', kind: 'machine', machine: Shown, agents: Agent[], here: boolean, role?: 'leader' | 'backup' | 'host', opens: { ssh: string[], sudo: string[] }, net: boolean }} MachineNode
 * @typedef {{ id: string, col: 'in', kind: 'agents', agents: Agent[] }} AgentsNode
 * @typedef {{ id: string, col: 'in', kind: 'friend', name?: string, avatar?: string, state: 'on' | 'off' | 'waiting', uses: Use[] }} FriendNode
 * @typedef {{ id: string, col: 'mid', kind: 'network', at: 'here' | 'shebang' | 'other', name?: string, tubs: number, devices: NetNode[] }} NetworkNode
 * @typedef {{ id: string, col: 'out', kind: 'sites', way: string, name?: string, avatar?: string, on?: string, uses: Use[], sites: Site[] }} SitesNode
 * @typedef {MachineNode | AgentsNode | FriendNode | NetworkNode | SitesNode} GraphNode
 * @typedef {{ from: string, to: string, tone: 'ssh' | 'sudo' | 'tubs' | 'net' | 'friend' | 'web', live: boolean }} Link what goes along it goes from `from` to `to`
 */

const same = (/** @type {string | undefined} */ a, /** @type {string | undefined} */ b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const bare = (/** @type {string} */ url) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** What a share lets a friend use. @param {{ access: string, rules?: Rules }} share @returns {Use[]} */
function usesOf({ access, rules }) {
  if (!rules) return access === 'both' ? ['mqtt', 'turn'] : access === 'mqtt' || access === 'turn' ? [access] : [];
  return /** @type {const} */ (['web', 'mqtt', 'turn', 'ports']).filter((k) => rules[k]);
}

/** How an address gets out: the longest domain that holds it says. @param {string} host @param {Tunnel} t */
function wayOf(host, t) {
  /** @type {[string | undefined, string][]} */
  const ways = [
    [t.sharedProxy?.domain, 'friend'],
    ...(t.proxies ?? []).map((p) => /** @type {[string, string]} */ ([p.domain, p.kind])),
    ...(t.tunnels ?? [t]).map((x) => /** @type {[string | undefined, string]} */ ([x.domain, x.via === 'relay' ? 'relay' : 'cloudflare'])),
    [t.relay?.domain, 'relay'],
  ];
  const on = ways.filter(([d]) => d && (host === d || host.endsWith('.' + d))).sort((a, b) => (b[0]?.length ?? 0) - (a[0]?.length ?? 0));
  return on[0]?.[1] ?? 'web';
}

/**
 * Who is linked to whom, from what tubd and the dashboard already know. An
 * undefined or null part is not known, and leaves its cards out.
 * @param {Known} k @returns {{ nodes: GraphNode[], links: Link[], here: string }}
 */
export function fleetGraph(k) {
  /** @type {GraphNode[]} */
  const nodes = [];
  /** @type {Link[]} */
  const links = [];
  const shown = oneEach(k.machines, [k.here, ...k.places.filter((p) => p.kind !== 'here')]);
  // tubd says which machine is this one. Should two carry it, the first is drawn as it.
  const hereM = shown.find((m) => m.tubs?.kind === 'here');
  const here = hereM?.id ?? 'here';

  // The head is this machine, unless the fleet follows another.
  const { leader } = k;
  const away = leader?.active && leader.source !== 'local' && (leader.direct.joined || !same(leader.active, k.here.name)) ? leader.active : undefined;
  const named = away ? shown.filter((m) => m.id !== here && same(m.name, away)) : [];
  if (away && named.length !== 1) shown.push({ id: 'leader', name: away, only: true });
  const head = away ? named.length === 1 ? named[0]?.id ?? '' : 'leader' : here;

  const on = k.net?.on ? k.net : undefined;
  /** @param {Shown} m */
  const inNet = (m) => !!on && (m.id === here ? on.kind === 'own' || on.nodes.some((n) => n.tub || n.localTub) || !!k.tubs?.some((t) => t.mesh)
    : shown.filter((x) => same(x.name, m.name)).length === 1 && on.nodes.some((n) => !n.disabled && (same(n.tubInstance, m.name) || n.deviceType !== 'tub' && same(n.name, m.name))));

  for (const m of shown) {
    const from = k.agents.filter((a) => a.state === 'on' && a.machine !== m.id && a.access[m.id]?.ssh);
    nodes.push({ id: m.id, col: m.id === here || m.id === head ? 'mid' : 'in', kind: 'machine', machine: m, here: m.id === here,
      agents: k.agents.filter((a) => a.machine === m.id),
      role: m.id === head && (away || leader?.role === 'leader') ? 'leader' : m.id === here ? leader?.role === 'leader' ? 'backup' : 'host' : m.tubs?.role === 'leader' ? 'backup' : undefined,
      opens: { ssh: from.map((a) => a.name), sudo: from.filter((a) => m.root || a.access[m.id]?.sudo).map((a) => a.name) }, net: inNet(m) });
  }
  const lost = k.agents.filter((a) => !shown.some((m) => m.id === a.machine));
  if (lost.length) nodes.push({ id: 'agents', col: 'in', kind: 'agents', agents: lost });

  // One line between two machines, for the most it lets through.
  for (const [i, a] of shown.entries()) for (const b of shown.slice(i + 1)) {
    /** @param {Shown} x @param {Shown} y */
    const open = (x, y) => k.agents.filter((g) => g.state === 'on' && g.machine === x.id && g.access[y.id]?.ssh);
    const ab = open(a, b), ba = open(b, a);
    const sudo = ab.some((g) => b.root || g.access[b.id]?.sudo) || ba.some((g) => a.root || g.access[a.id]?.sudo);
    const other = a.id === here ? b : b.id === here ? a : undefined;
    const hub = a.id === head ? b : b.id === head ? a : undefined;
    // An agent signed in to this Tubs, or a Tubs in the same fleet, is a link with no SSH open.
    const tubs = !!other && (!!other.tubs || other.id === head || k.agents.some((g) => g.machine === other.id && g.state !== 'off')) || !!hub && !!hub.tubs?.role;
    if (!ab.length && !ba.length && !tubs) continue;
    const [from, to] = ab.length || !ba.length ? [a, b] : [b, a];
    const down = [a, b].some((m) => m.tubs?.kind === 'worker' && !m.tubs.online);
    links.push({ from: from.id, to: to.id, tone: sudo ? 'sudo' : ab.length || ba.length ? 'ssh' : 'tubs', live: !!ab.length || !!ba.length || !down });
  }
  if (lost.length) links.push({ from: 'agents', to: here, tone: 'tubs', live: lost.some((a) => a.state !== 'off') });

  for (const s of k.relay?.directory?.shares ?? []) {
    const id = `share-${s.id}`;
    nodes.push({ id, col: 'in', kind: 'friend', name: s.name, avatar: s.avatar, state: !s.connected ? 'waiting' : s.online ? 'on' : 'off', uses: usesOf(s) });
    links.push({ from: id, to: here, tone: 'friend', live: !!s.connected && !!s.online });
  }

  if (on) {
    const runs = on.kind === 'join' ? shown.find((m) => same(m.name, on.at)) : undefined;
    const known = shown.filter((m) => m.id !== here && inNet(m)).map((m) => m.name.toLowerCase());
    const devices = on.nodes.filter((n) => n.kind !== 'assist' && !n.tub && !n.localTub && !known.includes((n.deviceType === 'tub' ? n.tubInstance : n.name)?.toLowerCase() ?? ''));
    nodes.push({ id: 'network', col: 'mid', kind: 'network', at: on.kind === 'own' ? 'here' : on.kind === 'shebang' ? 'shebang' : 'other', name: runs?.name ?? on.at,
      tubs: k.tubs ? k.tubs.filter((t) => t.mesh).length : 0, devices });
    for (const m of shown) if (inNet(m) || m === runs) links.push({ from: m.id, to: 'network', tone: 'net', live: true });
    for (const t of on.tunnels) {
      const id = `tunnel-${t.id}`;
      nodes.push({ id, col: 'in', kind: 'friend', name: t.name, avatar: t.photo, state: t.pending ? 'waiting' : t.online ? 'on' : 'off', uses: ['net'] });
      links.push({ from: id, to: 'network', tone: 'friend', live: !t.pending && !!t.online });
    }
  }

  /** @type {Map<string, SitesNode>} */
  const ways = new Map();
  /** @param {string} way @param {string} from @param {Partial<SitesNode>} [more] */
  const out = (way, from, more = {}) => {
    const id = `out-${way}`;
    let node = ways.get(id);
    if (!node) {
      node = { id, col: 'out', kind: 'sites', way, uses: [], sites: [], ...more };
      ways.set(id, node);
      links.push({ from, to: id, tone: 'web', live: true });
    }
    return node.sites;
  };
  const tunnel = k.tunnel ?? {};
  const lent = k.relay?.directory?.shared ?? (tunnel.sharedProxy && { name: tunnel.sharedProxy.name, avatar: tunnel.sharedProxy.avatar, access: 'custom', rules: { web: true } });
  if (lent) out('friend', here, { name: lent.name, avatar: lent.avatar, uses: usesOf(lent) });
  for (const t of k.tubs ?? []) {
    const live = !!t.site || !!t.services?.some((s) => s.state === 'running');
    const look = { name: t.name, icon: t.icon, iconUrl: t.iconUrl, color: t.color, app: t.app };
    for (const host of new Set((t.publics ?? []).flatMap((p) => p.addresses))) out(wayOf(host, tunnel), here).push({ name: t.name, host, url: `https://${host}`, live: live && !t.paused?.includes(host), look });
    for (const e of t.external ?? []) out(e.via ? `via:${e.via}` : 'proxy', here, { name: e.via }).push({ name: t.name, host: bare(e.url), url: e.url, live, look });
    if (t.leaderUrl && away) out('leader', here, { name: away }).push({ name: t.name, host: bare(t.leaderUrl), url: t.leaderUrl, live, look });
  }
  if (tunnel.dashboard && tunnel.dashboardAddress?.public) out(wayOf(tunnel.dashboard, tunnel), here).push({ name: '', host: tunnel.dashboard, url: `https://${tunnel.dashboard}`, live: true });
  for (const m of shown) {
    const { tubs } = m;
    if (tubs?.kind !== 'worker') continue;
    for (const t of k.workers?.find((w) => w.id === tubs.id)?.tubs ?? []) if (t.publicUrl) {
      out(`on:${m.id}`, m.id, { name: m.name, on: m.id }).push({ name: t.name, host: bare(t.publicUrl), url: t.publicUrl, live: !!t.services?.some((s) => s.state === 'running') });
    }
  }
  // What this machine sends out first, so a line from another one can pass under it.
  nodes.push(...[...ways.values()].sort((a, b) => Number(!!a.on) - Number(!!b.on) || b.sites.length - a.sites.length));
  for (const l of links) { const s = ways.get(l.to); if (s) l.live = !s.sites.length || s.sites.some((x) => x.live); }
  return { nodes, links, here };
}

const SVG = 'http://www.w3.org/2000/svg';
/** Narrower than this, the columns stack and the lines run down their left. */
const STACK = 900;
const RAIL = 11;
/** Sites shown before the rest are asked for. */
const FEW = 5;

/** @type {Record<string, { logo?: string, icon?: string, name: string }>} how sites get out */
const WAYS = {
  cloudflare: { logo: 'cloudflare', name: 'Cloudflare' }, relay: { logo: 'tubsdev', name: 'tubs.dev' }, npm: { logo: 'nginxproxymanager', name: 'Nginx Proxy Manager' },
  caddy: { logo: 'caddy', name: 'Caddy' }, traefik: { logo: 'traefikproxy', name: 'Traefik' }, direct: { icon: 'globe', name: 'Direct' }, proxy: { icon: 'route', name: 'Your proxy' }, web: { icon: 'globe', name: 'Web' },
};
/** @type {Record<Use, { logo?: string, icon?: string, name: string }>} */
const USES = { web: { icon: 'globe', name: 'Web address' }, mqtt: { logo: 'mqtt', name: 'MQTT' }, turn: { logo: 'webrtc', name: 'TURN' }, ports: { logo: 'portrelay', name: 'Port relay' }, net: { icon: 'router', name: 'Private network' } };

/**
 * @param {{
 *   h: any, icon: (name: string, size?: number) => Node,
 *   look: (machine: Shown) => Node | null,
 *   marks: (agent: string, name: string) => Node[],
 *   mark: (look: Look) => Node,
 *   person: (url?: string) => Node,
 *   note: (el: HTMLElement, title: string, words: string) => HTMLElement,
 *   wait: () => Node,
 * }} ui
 */
export function fleetMap(ui) {
  const { h, icon } = ui;
  const lines = document.createElementNS(SVG, 'svg');
  lines.setAttribute('class', 'fm-lines');
  lines.setAttribute('aria-hidden', 'true');
  const cols = { in: h('div', { class: 'fm-col fm-in' }), mid: h('div', { class: 'fm-col fm-mid' }), out: h('div', { class: 'fm-col fm-out' }) };
  const el = h('div', { class: 'fm' }, lines, cols.in, cols.mid, cols.out);
  /** @type {ReturnType<typeof fleetGraph>} */
  let graph = { nodes: [], links: [], here: '' };
  /** @type {Map<string, HTMLElement>} */
  let cards = new Map();
  /** @type {Set<string>} */
  const open = new Set();
  let drawn = '';
  /** @type {() => void} */
  let again = () => {};

  /** @param {{ logo?: string, icon?: string }} of @param {number} size */
  const sign = (of, size) => of.logo ? h('img', { src: `/brands/${of.logo}.svg`, alt: '', width: size, height: size }) : icon(of.icon ?? 'globe', size);
  /** @param {string} ic @param {string} words @param {string} [tone] */
  const tag = (ic, words, tone = '') => h('span', { class: `fm-tag ${tone}` }, icon(ic, 14), words);
  /** @param {Use[]} uses */
  const useTags = (uses) => uses.map((u) => h('span', { class: 'fm-tag' }, sign(USES[u], 14), USES[u].name));
  /** @param {string[]} names */
  const list = (names) => new Intl.ListFormat('en').format([...new Set(names)]);

  /** The card is a link to where it is changed; what it holds is read with it.
   * @param {string} cls @param {string} href @param {string} label @param {Node | null} face @param {any[]} body */
  const card = (cls, href, label, face, ...body) => h('section', { class: `fm-card ${cls}`, 'aria-label': label },
    h('header', {}, face ? h('span', { class: 'fm-ic' }, face) : null, h('a', { class: 'fm-name', href }, label)), ...body);

  /** @param {GraphNode} n */
  function draw(n) {
    if (n.kind === 'machine') {
      const { machine: m, opens } = n;
      const agents = n.agents.map((a) => h('span', { class: `fm-agent${a.state === 'on' ? '' : ' off'}` }, ...ui.marks(a.id, a.name), shortName(a.name, m)));
      const by = opens.sudo.length ? ui.note(tag('shield', m.root ? 'Root SSH' : 'Sudo', 'sudo'), m.root ? 'Root SSH' : 'SSH with sudo', `${list(opens.sudo)} can connect over SSH ${m.root ? 'as root' : 'and use sudo'}.`)
        : opens.ssh.length ? ui.note(tag('terminal', 'SSH', 'ssh'), 'SSH', `${list(opens.ssh)} can connect over SSH.`) : null;
      const down = m.tubs?.kind === 'worker' && !m.tubs.online;
      const tags = [
        n.role === 'leader' ? tag('star', 'Leader', 'leader') : n.role === 'backup' ? tag('star', 'Backup leader') : n.role === 'host' ? tag('ship', 'Dashboard host') : null,
        n.role === 'leader' && n.here ? tag('ship', 'Dashboard host') : null,
        down ? tag('alert', 'Tubs isn’t responding', 'warn') : m.tubs && !n.role ? tag('ship', 'Tubs') : null, by, n.net ? tag('router', 'Private network') : null].filter(Boolean);
      return card(`${n.col === 'mid' ? 'big' : ''}${n.role === 'leader' ? ' leader' : ''}${m.waiting ? ' waiting' : ''}`, '#/fleet/machines', m.name, ui.look(m) ?? icon(m.kind === 'laptop' ? 'laptop' : 'server', n.col === 'mid' ? 26 : 20),
        agents.length ? h('div', { class: 'fm-agents' }, agents) : null, tags.length ? h('div', { class: 'fm-tags' }, tags) : null);
    }
    if (n.kind === 'agents') return card('waiting', '#/fleet/machines', 'Unknown machine', icon('bot', 20),
      h('div', { class: 'fm-agents' }, n.agents.map((a) => h('span', { class: 'fm-agent off' }, ...ui.marks(a.id, a.name), a.name))));
    if (n.kind === 'friend') return card(`person${n.state === 'on' ? '' : ' waiting'}`, n.uses[0] === 'net' ? '#/fleet/network' : '#/fleet/sharing', n.name || 'Invited friend', ui.person(n.avatar),
      h('div', { class: 'fm-tags' }, n.state === 'on' ? null : tag(n.state === 'off' ? 'x' : 'clock', n.state === 'off' ? 'Offline' : 'Invite pending'), useTags(n.uses)));
    if (n.kind === 'network') {
      const some = n.devices.slice(0, 6), more = n.devices.length - some.length;
      return card('net', '#/fleet/network', 'Private network', icon('router', 20),
        n.devices.length ? h('div', { class: 'fm-agents' }, some.map((d) => h('span', { class: `fm-agent${d.online && !d.disabled ? '' : ' off'}` }, icon(/ios|android/i.test(d.os ?? '') ? 'phone' : /darwin|mac|windows/i.test(d.os ?? '') ? 'laptop' : 'server', 15), d.name)),
          more ? h('span', { class: 'fm-agent' }, `${more} more`) : null) : null,
        h('div', { class: 'fm-tags' }, n.at === 'here' ? null : n.at === 'shebang' ? h('span', { class: 'fm-tag' }, sign({ logo: 'shebang' }, 14), 'Runs on Shebang') : tag('server', `Runs on ${n.name ?? 'another machine'}`),
          n.tubs ? tag('box', `${n.tubs} ${n.tubs === 1 ? 'tub' : 'tubs'}`) : null));
    }
    const way = WAYS[n.way] ?? (n.on ? { icon: 'globe', name: `On ${n.name}` } : { icon: 'route', name: n.name ?? 'Your proxy' });
    const all = open.has(n.id) || n.sites.length <= FEW + 1;
    const sites = [...n.sites].sort((a, b) => Number(b.live) - Number(a.live));
    return card(`sites${n.sites.length && !n.sites.some((s) => s.live) ? ' waiting' : ''}`, n.on ? '#/fleet/machines' : n.way === 'friend' ? '#/fleet/sharing' : '#/settings/public', n.way === 'friend' ? n.name || 'A friend' : way.name,
      n.way === 'friend' ? ui.person(n.avatar) : sign(way, 20),
      n.way === 'friend' && n.uses.length ? h('div', { class: 'fm-tags' }, useTags(n.uses)) : null,
      n.sites.length ? h('ul', {}, (all ? sites : sites.slice(0, FEW)).map((s) => h('li', {}, h('a', { class: `fm-site${s.live ? '' : ' off'}`, href: s.url, target: '_blank', rel: 'noopener noreferrer' },
        s.look ? ui.mark(s.look) : icon('ship', 16), h('span', {}, s.host.split(/(?<=\.)/).flatMap((part, i) => i ? [h('wbr'), part] : [part])), s.live ? null : h('small', {}, 'Off'))))) : null,
      all ? null : h('button', { type: 'button', class: 'fm-more', onclick: () => { open.add(n.id); again(); } }, `Show all ${n.sites.length}`));
  }

  /** @param {string} href @param {string} words */
  const none = (href, words) => h('a', { class: 'fm-none', href }, icon('plus', 16), words);

  /**
   * @param {Known} k undefined parts are loading, null ones could not be read
   */
  function show(k) {
    again = () => { drawn = ''; show(k); };
    graph = fleetGraph(k);
    const parts = [k.relay, k.tunnel, k.tubs, k.net].map((x) => x === undefined ? 0 : x === null ? 1 : 2);
    const next = JSON.stringify([graph, parts]);
    if (next === drawn) return;
    drawn = next;
    const held = el.contains(document.activeElement) ? document.activeElement?.getAttribute('href') : null;
    cards = new Map(graph.nodes.map((n) => [n.id, draw(n)]));
    /** @param {(n: GraphNode) => boolean} keep */
    const some = (keep) => graph.nodes.filter(keep).flatMap((n) => cards.get(n.id) ?? []);
    /** @param {string} title @param {HTMLElement[]} these @param {unknown[]} from @param {[string, string]} empty */
    const group = (title, these, from, empty) => h('div', { class: 'fm-group' }, h('h3', {}, title), ...these,
      from.includes(undefined) ? ui.wait() : from.includes(null) ? h('p', { class: 'fm-lost' }, icon('alert', 15), 'Couldn’t load') : these.length ? null : none(...empty));
    cols.in.replaceChildren(
      group('Machines', some((n) => n.col === 'in' && n.kind !== 'friend'), [], ['#/fleet/machines', 'Connect an agent']),
      group('Friends', some((n) => n.kind === 'friend'), [k.relay, k.net], ['#/fleet/sharing', 'Share with a friend']));
    // The head stands over this machine when it is another one.
    const mid = graph.nodes.filter((n) => n.col === 'mid').sort((a, b) => rank(a) - rank(b));
    cols.mid.replaceChildren(...mid.flatMap((n) => cards.get(n.id) ?? []));
    cols.out.replaceChildren(group('Internet', some((n) => n.col === 'out'), [k.tubs, k.tunnel], ['#/settings/public', 'Add a web address']));
    for (const [id, c] of cards) {
      c.addEventListener('pointerenter', (/** @type {PointerEvent} */ e) => { if (e.pointerType !== 'touch') light(id); });
      c.addEventListener('pointerleave', () => light());
      c.addEventListener('focusin', () => { if (c.querySelector(':focus-visible')) light(id); });
      c.addEventListener('focusout', () => light());
    }
    lay();
    if (held) /** @type {HTMLElement | null} */ (el.querySelector(`[href="${CSS.escape(held)}"]`))?.focus({ preventScroll: true });
  }
  /** @param {GraphNode} n */
  const rank = (n) => n.kind === 'network' ? 2 : n.kind === 'machine' && n.here ? 1 : 0;

  /** Lights what one card is linked to. @param {string} [id] */
  function light(id) {
    const near = new Set(id ? [id, ...graph.links.flatMap((l) => l.from === id ? [l.to] : l.to === id ? [l.from] : [])] : []);
    el.classList.toggle('lit', !!id && !el.classList.contains('stacked'));
    for (const [other, c] of cards) c.classList.toggle('near', near.has(other));
    for (const g of lines.querySelectorAll('.fm-line')) g.classList.toggle('near', g.getAttribute('data-from') === id || g.getAttribute('data-to') === id);
  }

  /** Draws the lines from where the cards stand. */
  function lay() {
    const width = el.clientWidth;
    if (!width) return;
    const stacked = width < STACK;
    el.classList.toggle('stacked', stacked);
    // Beside a long column the head stays at the top, where it is seen first.
    el.classList.toggle('tall', !stacked && cols.in.offsetHeight > Math.max(820, 1.5 * cols.mid.offsetHeight));
    const base = el.getBoundingClientRect();
    /** @param {string} id */
    const box = (id) => {
      const r = cards.get(id)?.getBoundingClientRect();
      return r && { l: r.left - base.left - el.clientLeft, r: r.right - base.left - el.clientLeft, t: r.top - base.top - el.clientTop, b: r.bottom - base.top - el.clientTop, x: r.left - base.left + r.width / 2, y: r.top - base.top - el.clientTop + r.height / 2 };
    };
    lines.setAttribute('viewBox', `0 0 ${width} ${el.clientHeight}`);
    lines.replaceChildren();
    const col = (/** @type {string} */ id) => graph.nodes.find((n) => n.id === id)?.col;
    if (stacked) {
      const home = box(graph.here);
      if (!home) return;
      let last = home.y, first = home.y;
      for (const n of graph.nodes) {
        const l = graph.links.find((x) => (x.from === n.id || x.to === n.id) && (x.from === graph.here || x.to === graph.here)) ?? graph.links.find((x) => x.from === n.id || x.to === n.id);
        const b = box(n.id);
        if (n.id === graph.here || !l || !b) continue;
        const y = Math.min(b.y, b.t + 34);
        last = Math.max(last, y);
        first = Math.min(first, y);
        line(l, `M${RAIL} ${y}H${b.l}`);
      }
      const y = home.y;
      if (last !== first) line({ from: '', to: '', tone: 'tubs', live: false }, `M${RAIL} ${first}V${last}M${RAIL} ${y}H${home.l}`, 'rail');
      return;
    }
    // Lines that end on one side of a card share it out, in the order they come in.
    /** @type {Map<string, { l: Link, other: number }[]>} */
    const ends = new Map();
    /** @param {string} id @param {Link} l @param {number} other */
    const end = (id, l, other) => ends.set(id, [...ends.get(id) ?? [], { l, other }]);
    /** @type {{ l: Link, a: string, b: string, how: 'side' | 'down' | 'arc' | 'under' }[]} */
    const plan = [];
    for (const l of graph.links) {
      const [from, to] = [col(l.from), col(l.to)], one = box(l.from), two = box(l.to);
      if (!one || !two) continue;
      const how = from === to ? from === 'mid' ? 'down' : 'arc' : from !== 'mid' && to !== 'mid' ? 'under' : 'side';
      // a: the one further left, or higher.
      const swap = how === 'side' ? one.l > two.l : one.t > two.t && how !== 'under';
      const [a, b] = swap ? [l.to, l.from] : [l.from, l.to];
      plan.push({ l, a, b, how });
      if (how !== 'side') continue;
      const [ba, bb] = swap ? [two, one] : [one, two];
      end(a + ' r', l, bb.y);
      end(b + ' l', l, ba.y);
    }
    /** @param {string} id @param {'l' | 'r'} side @param {Link} l */
    const at = (id, side, l) => {
      const b = box(id), all = [...ends.get(`${id} ${side}`) ?? []].sort((x, y) => x.other - y.other);
      if (!b) return 0;
      const gap = Math.min(22, (b.b - b.t - 36) / Math.max(1, all.length - 1));
      return b.y + (all.findIndex((x) => x.l === l) - (all.length - 1) / 2) * gap;
    };
    const under = Math.max(...graph.nodes.filter((n) => n.col === 'mid').map((n) => box(n.id)?.b ?? 0)) + 16;
    for (const { l, a, b, how } of plan) {
      const one = box(a), two = box(b);
      if (!one || !two) continue;
      const back = l.from !== a;
      if (how === 'down') { line(l, back ? `M${one.x} ${two.t}V${one.b}` : `M${one.x} ${one.b}V${two.t}`); continue; }
      if (how === 'arc') {
        const x = one.l - Math.min(44, 12 + (two.y - one.y) / 9);
        line(l, back ? `M${two.l} ${two.y}C${x} ${two.y} ${x} ${one.y} ${one.l} ${one.y}` : `M${one.l} ${one.y}C${x} ${one.y} ${x} ${two.y} ${two.l} ${two.y}`, 'quiet');
        continue;
      }
      if (how === 'under') {
        const m = box(graph.here);
        if (!m) continue;
        const p = (one.r + m.l) / 2, q = (m.r + two.l) / 2;
        line(l, `M${one.r} ${one.y}C${p} ${one.y} ${p} ${under} ${m.l} ${under}H${m.r}C${q} ${under} ${q} ${two.y} ${two.l} ${two.y}`);
        continue;
      }
      const y1 = at(a, 'r', l), y2 = at(b, 'l', l), x = (one.r + two.l) / 2;
      line(l, back ? `M${two.l} ${y2}C${x} ${y2} ${x} ${y1} ${one.r} ${y1}` : `M${one.r} ${y1}C${x} ${y1} ${x} ${y2} ${two.l} ${y2}`);
      // A line one way ends in a point.
      if (l.tone === 'friend' || l.tone === 'web') {
        const [px, py] = back ? [one.r, y1] : [two.l, y2], d = back ? 7 : -7;
        const p = document.createElementNS(SVG, 'path');
        p.setAttribute('class', 'tip');
        p.setAttribute('d', `M${px} ${py}l${d} -5v10z`);
        lines.lastElementChild?.append(p);
      }
    }
  }

  /** @param {Link} l @param {string} d @param {string} [cls] */
  function line(l, d, cls = '') {
    const g = document.createElementNS(SVG, 'g');
    g.setAttribute('class', `fm-line ${l.tone} ${l.live ? 'live' : 'off'} ${cls}`);
    g.setAttribute('data-from', l.from);
    g.setAttribute('data-to', l.to);
    for (const name of l.live && !cls && l.tone !== 'net' ? ['wire', 'flow'] : ['wire']) {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('class', name);
      p.setAttribute('d', d);
      g.append(p);
    }
    lines.append(g);
  }

  const sizes = new ResizeObserver(lay);
  for (const x of [el, cols.in, cols.mid, cols.out]) sizes.observe(x);
  return { el, show };
}
