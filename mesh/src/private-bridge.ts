import { hashKey, type HubHost } from './host.ts';
import type { HubData } from './hub.ts';
import { parsePort, type Allowance } from './hub-render.ts';
import { endpoints, type Link, tunnelsFor } from './tunnels.ts';
import { HttpError } from './http.ts';

export type BrokerView = ReturnType<typeof tunnelsFor>[number] & {
  aliases: { ref: string; address: string }[];
  peer?: { publicKey: string; endpoint: string };
};
export type BrokerReply = { id?: string; code?: string; tunnels: BrokerView[] };
export type Connection = {
  remoteOwner?: string;
  key: string;
  endpoint?: string;
  remote: string[];
  local: Map<string, string>;
  sub: string;
  rules: Allowance[];
};

function selected(d: HubData, id: string, links: Link[] = d.privateLinks?.[id] ?? []) {
  return endpoints(d, { sub: 'owner', links, inbound: [] });
}
export function publication(d: HubData) {
  const ids = new Map(Object.values(d.nodes).map((n) => [n.address, hashKey(n.id)]));
  return Object.fromEntries(
    Object.keys(d.privateLinks ?? {}).map((id) => [
      id,
      selected(d, id).map(({ name, type, devices }) => ({
        name,
        type,
        devices: devices.map((n) => ({ name: n.name, ref: ids.get(n.address) })),
      })),
    ]),
  );
}

export function updateLinks(d: HubData, id: string, op: string, target: unknown) {
  const all = (d.privateLinks ??= {});
  const links = (all[id] ?? []).filter((l) => ('node' in l ? 'node:' + l.node : 'net:' + l.network) !== target);
  if (op === 'attach') {
    const net = d.networks.find((n) => n.sub === 'owner' && 'net:' + n.name === target);
    const node = Object.values(d.nodes).find((n) => n.sub === 'owner' && 'node:' + n.id === target);
    const link = net ? { network: net.name, created: net.createdAt } : node ? { node: node.id } : undefined;
    if (!link || !selected(d, id, [link]).length) throw new HttpError(400, 'Choose an enabled device or non-isolated network.');
    links.push(link);
  }
  all[id] = links;
}
export function localView(d: HubData, rows: BrokerView[]) {
  return rows.map(({ peer, aliases, ...view }) => ({
    ...view,
    links: (d.privateLinks?.[view.id] ?? []).map((l) =>
      'node' in l
        ? { key: 'node:' + l.node, name: d.nodes[l.node]?.name ?? 'Removed device' }
        : { key: 'net:' + l.network, name: l.network },
    ),
  }));
}
export function privateConnections(d: HubData, rows: BrokerView[]): Connection[] {
  const ids = new Map(Object.values(d.nodes).map((n) => [n.address, hashKey(n.id)]));
  const out: Connection[] = [];
  for (const row of rows) {
    if (!row.online || !row.peer) continue;
    const aliases = new Map(row.aliases.map((a) => [a.ref, a.address]));
    const local = new Map<string, string>();
    for (const item of selected(d, row.id))
      for (const n of item.devices) {
        const alias = aliases.get(ids.get(n.address)!);
        if (alias) local.set(n.address, alias);
      }
    const from = [...local.keys()],
      remote = [...new Set(row.remote.flatMap((item) => item.devices.map((n) => n.address)))];
    if (!from.length || !remote.length) continue;
    const rules: Allowance[] = [];
    if (row.inbound.length) rules.push({ kind: 'rule', from: remote, to: from, specs: row.inbound.map(parsePort) });
    if (row.outbound.length) rules.push({ kind: 'rule', from, to: remote, specs: row.outbound.map(parsePort) });
    if (rules.length) out.push({ key: row.peer.publicKey, endpoint: row.peer.endpoint, local, remote, rules, sub: 'owner' });
  }
  return out;
}

// Hosted accounts already have distinct addresses. Only the private side translates.
export function hostedConnections(d: HubData, h: HubHost): Connection[] {
  const out: Connection[] = [];
  for (const t of d.tunnels ?? []) {
    if (!t.friend) continue;
    const [host, head] = t.owner.bridge ? [t.friend, t.owner] : [t.owner, t.friend];
    if (
      host.bridge ||
      !head.bridge ||
      head.bridge.until <= Date.now() ||
      !h.connected?.(head.sub) ||
      !h.connected(host.sub) ||
      h.suspended(host.sub)
    )
      continue;
    const remote = [...new Set(head.bridge.items.flatMap((item) => item.devices.map((n) => n.address)))];
    if (remote.length) out.push({ sub: host.sub, remoteOwner: h.relayOwner?.(head.sub), key: head.bridge.publicKey, local: new Map(), remote, rules: [] });
  }
  return out;
}
