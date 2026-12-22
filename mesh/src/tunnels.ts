import { hashKey, randomId, type HubHost } from './host.ts';
import { HttpError } from './http.ts';
import type { HubData } from './hub.ts';
import { parsePort, type Allowance } from './hub-render.ts';

export type Link = { node: string } | { network: string; created: string };
export type Published = { name: string; type: string; devices: { name: string; address: string; ref?: string }[] };
export type Bridge = { publicKey: string; endpoint?: string; items: Published[]; until: number };
export type Side = { sub: string; instructions?: string; bridge?: Bridge; photo?: string; links: Link[]; inbound: string[] };
export type Tunnel = { id: string; name: string; owner: Side; friend?: Side; hash?: string; expires?: number };
const active = (h: HubHost, sub: string) => !!h.connected?.(sub) && !h.suspended(sub);
const key = (l: Link) => ('node' in l ? 'node:' + l.node : 'net:' + l.network);
export function endpoints(d: HubData, side: Side) {
  if (side.bridge) return side.bridge.until > Date.now() ? side.bridge.items.map((item) => ({ ...item, key: '' })) : [];
  const nets = d.networks.filter((n) => n.sub === side.sub && !n.isolated);
  const nodes = Object.values(d.nodes).filter(
    (n) => n.sub === side.sub && n.kind === 'device' && !n.disabled && nets.some((v) => v.name === n.network),
  );
  return side.links.flatMap((l) => {
    const net = 'network' in l && nets.find((n) => n.name === l.network && n.createdAt === l.created);
    const matches = nodes.filter((n) => ('node' in l ? n.id === l.node : net && n.network === net.name));
    if (!net && !matches.length) return [];
    return [
      {
        key: key(l),
        name: net ? net.name : matches[0]!.name,
        type: net ? 'Network' : 'Device',
        devices: matches.map(({ name, address }) => ({ name, address })),
      },
    ];
  });
}
export function tunnelsFor(d: HubData, h: HubHost, sub: string) {
  if (!active(h, sub)) return [];
  return (d.tunnels ?? []).flatMap((t) => {
    const [me, peer] = t.owner.sub === sub ? [t.owner, t.friend] : [t.friend, t.owner];
    if (me?.sub !== sub || (!peer && t.expires! <= Date.now())) return [];
    const online = !!peer && active(h, peer.sub) && (!peer.bridge || peer.bridge.until > Date.now());
    return [
      {
        id: t.id,
        name: t.name,
        photo: peer?.photo,
        pending: !peer,
        online,
        expires: t.expires,
        links: me.links.map((l) => ({
          key: key(l),
          name: 'node' in l ? (d.nodes[l.node]?.name ?? 'Removed device') : l.network,
        })),
        instructions: me.instructions,
        peerInstructions: online ? peer!.instructions : undefined,
        inbound: me.inbound,
        remote: online
          ? endpoints(d, peer!).map(({ name, type, devices }) => ({
              name,
              type,
              devices: devices.map(({ name, address }) => ({ name, address })),
            }))
          : [],
        outbound: online ? peer!.inbound : [],
      },
    ];
  });
}
export function sharedRules(d: HubData, h: HubHost, sub: string): Allowance[] {
  const rules: Allowance[] = [];
  for (const { owner: a, friend: b } of d.tunnels ?? []) {
    if (!b || (a.sub !== sub && b.sub !== sub) || !active(h, a.sub) || !active(h, b.sub)) continue;
    const ips = (s: Side) => [...new Set(endpoints(d, s).flatMap((e) => e.devices.map((n) => n.address)))];
    const x = ips(a),
      y = ips(b);
    if (!x.length || !y.length) continue;
    if (a.inbound.length) rules.push({ kind: 'rule', from: y, to: x, specs: a.inbound.map(parsePort) });
    if (b.inbound.length) rules.push({ kind: 'rule', from: x, to: y, specs: b.inbound.map(parsePort) });
  }
  return rules;
}
export function routesFor(rules: Allowance[], address: string) {
  return [...new Set(rules.flatMap((r) => (r.from.includes(address) ? r.to : r.to.includes(address) ? r.from : [])))];
}
export function editTunnel(d: HubData, h: HubHost, sub: string, b: Record<string, unknown>, photo?: string) {
  const now = Date.now();
  if (!active(h, sub)) throw new HttpError(403, 'Turn on Shebang Connect for this account first.');
  const list = (d.tunnels = (d.tunnels ?? []).filter((t) => !!t.friend || t.expires! > now));
  const side = (): Side => ({ sub, photo, links: [], inbound: [] });
  if (b.op === 'create' || b.op === 'join') {
    if (list.filter((t) => t.owner.sub === sub || t.friend?.sub === sub).length >= 32)
      throw new HttpError(409, 'Remove a tunnel first.');
    if (b.op === 'create') {
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 48)
        throw new HttpError(400, 'Give the tunnel a name (up to 48 characters).');
      const code = randomId('', 26),
        id = randomId('t-');
      list.push({ id, name: b.name.trim(), owner: side(), hash: hashKey(code), expires: now + 900000 });
      return { id, code };
    }
    const hash = hashKey(String(b.code).toLowerCase().replace(/[-\s]/g, ''));
    const t = list.find((t) => !t.friend && t.hash === hash && t.owner.sub !== sub && active(h, t.owner.sub));
    if (!t) throw new HttpError(400, 'Code unavailable. Ask your friend for a new code.');
    t.friend = side();
    delete t.hash;
    delete t.expires;
    return { id: t.id };
  }
  const t = list.find((t) => t.id === b.id && (t.owner.sub === sub || t.friend?.sub === sub));
  if (!t) throw new HttpError(404, 'Tunnel not found.');
  const me = t.owner.sub === sub ? t.owner : t.friend!;
  if (b.op === 'remove') list.splice(list.indexOf(t), 1);
  else if (b.op === 'instructions') {
    if (typeof b.markdown !== 'string' || Buffer.byteLength(b.markdown) > 16384 || b.markdown.includes('\0'))
      throw new HttpError(400, 'Use a Markdown file up to 16 KiB.');
    if (b.markdown.trim()) me.instructions = b.markdown;
    else delete me.instructions;
  } else if (b.op === 'detach') me.links = me.links.filter((l) => key(l) !== b.target);
  else if (b.op === 'attach') {
    const net = d.networks.find((n) => n.sub === sub && 'net:' + n.name === b.target);
    const link = net ? { network: net.name, created: net.createdAt } : { node: String(b.target).slice(5) };
    if (!t.friend || key(link) !== b.target || !endpoints(d, { ...me, links: [link] }).length)
      throw new HttpError(400, 'Choose an enabled device or a non-isolated network after your friend joins.');
    me.links = [...me.links.filter((l) => key(l) !== b.target), link];
  } else if (b.op === 'rules') {
    if (!Array.isArray(b.ports) || b.ports.length > 16) throw new HttpError(400, 'Use up to 16 port rules.');
    me.inbound = b.ports.map((port) => {
      try {
        if (typeof port !== 'string' || port.length > 32) throw Error();
        parsePort(port);
        return port.trim().toLowerCase();
      } catch {
        throw new HttpError(400, 'Use ports like 443/tcp, 53/udp, icmp or any.');
      }
    });
  } else throw new HttpError(400, 'Unknown tunnel operation.');
  return { id: t.id };
}
