// A gateway owns only the /32s whose node tokens it proved to the head.
// Link addresses are internal to the transport. Tubs never route to them.
import { allowances, mayTalk, resolveSelector, type Allowance } from './hub-render.ts';
import type { HubData, HubNode } from './hub.ts';

export interface Link {
  rtt: number;
  loss: number;
  relay?: string;
  switches: number;
}
export interface Gateway {
  key: string;
  sub: string;
  proof: string;
  ids: string[];
  slot: number;
  at: number;
  links: Record<string, Link>;
  local?: [string, string][];
  counters: Record<string, { rx: number; tx: number; rxBps: number; txBps: number }>;
  transit: boolean;
  lan: string[];
}
export interface Site {
  key: string;
  slot: number;
  addresses: string[];
  name: string;
  endpoints: string[];
}
export interface Plan {
  remote?:string[];
  self: Site;
  peers: (Site & { via?: number })[];
  forward: [number, number][];
  local: [string, string][];
  rules: Allowance[];
  block: string;
  head: { key: string; endpoint: string; address: string };
}
export const transitIP = (slot: number) => `169.254.${128 + (slot >> 8)}.${slot & 255}`;
export const transitPort = (slot: number) => 30000 + slot;
export const wgPort = 51821;
export const leaseMs = 90_000;

export function gatewayPlan(
  data: HubData,
  gateways: Gateway[],
  self: Gateway,
  endpoint: (key: string) => string | undefined,
  head: Plan['head'],
  block: string,
): Plan {
  const nodes = Object.values(data.nodes).filter((n) => n.sub === self.sub && !n.disabled);
  const rules = allowances(self.sub, data, nodes);
  const forced = new Set(data.networks.filter((x) => x.sub === self.sub && x.enforce).map((x) => x.name));
  const pins = data.rules
    .filter((r) => r.sub === self.sub && r.viaHub)
    .map((r) => [resolveSelector(r.from, nodes), resolveSelector(r.to, nodes)] as const);
  function pinned(a: HubNode, b: HubNode) {
    return (
      forced.has(a.network) ||
      forced.has(b.network) ||
      pins.some(([x, y]) => (x.includes(a.address) && y.includes(b.address)) || (y.includes(a.address) && x.includes(b.address)))
    );
  }
  const groups = new Map<Gateway, HubNode[]>();
  const members = (g: Gateway) => {
    if (!groups.has(g)) {
      const ids = new Set(g.ids);
      groups.set(
        g,
        nodes.filter((n) => ids.has(n.id)),
      );
    }
    return groups.get(g)!;
  };
  const mine = members(self);
  const site = (g: Gateway): Site => {
    const group = members(g);
    const ep = endpoint(g.key);
    const sameNat = ep && ep.replace(/:\d+$/, '') === endpoint(self.key)?.replace(/:\d+$/, '');
    return {
      key: g.key,
      slot: g.slot,
      name: group[0]?.tubInstance || group[0]?.name || 'gateway',
      addresses: group.map((n) => n.address),
      endpoints: ep ? [...(sameNat ? g.lan.map((ip) => ip + ':' + wgPort) : []), ep] : [],
    };
  };
  // WireGuard selects a peer by destination. A forced-head pair takes
  // precedence over shortcuts for the entire pair of gateways.
  function eligible(a: Gateway, b: Gateway) {
    let connected = false;
    for (const x of members(a))
      for (const y of members(b)) {
        if (!mayTalk(rules, x.address, y.address)) continue;
        if (pinned(x, y)) return false;
        connected = true;
      }
    return connected;
  }
  const others = gateways.filter((g) => g.sub === self.sub && g !== self && endpoint(g.key) && eligible(self, g));
  const score = (a: Gateway, b: Gateway) => {
    const l = a.links[b.key];
    return l && !l.relay && l.loss < 0.5 && Date.now() - a.at < 12_000 ? l.rtt * (1 + 4 * l.loss) : Infinity;
  };
  const cost = (a: Gateway, b: Gateway) => Math.max(score(a, b), score(b, a));
  const peers = others.map((g) => {
    const path = site(g);
    if (Number.isFinite(cost(self, g))) return path;
    let via: number | undefined;
    let best = Infinity;
    for (const r of others) {
      if (r === g || !r.transit) continue;
      const current = self.links[g.key]?.relay === r.key && g.links[self.key]?.relay === r.key;
      // Keep a working path unless a competitor beats it by 20%.
      const c = (cost(self, r) + cost(r, g)) * (current ? 0.8 : 1);
      if (!Number.isFinite(c) || !eligible(r, g)) continue;
      if (c < best || (c === best && via && r.slot < via)) {
        best = c;
        via = r.slot;
      }
    }
    return { ...path, via };
  });
  const forward: [number, number][] = [];
  if (self.transit)
    for (const a of others)
      for (const b of others) {
        if (a.slot < b.slot && !Number.isFinite(cost(a, b)) && Number.isFinite(cost(self, a)) && Number.isFinite(cost(self, b)) && eligible(a, b))
          forward.push([a.slot, b.slot]);
      }
  const local: [string, string][] = [];
  for (const a of mine)
    for (const b of mine) if (a !== b && !pinned(a, b) && mayTalk(rules, a.address, b.address)) local.push([a.address, b.address]);
  // Return only allowances involving an endpoint on this gateway.
  const owns = (ip: string) => mine.some((n) => n.address === ip);
  return { self: site(self), peers, forward, local, head, block, rules: rules.filter((r) => r.from.some(owns) || r.to.some(owns)) };
}
