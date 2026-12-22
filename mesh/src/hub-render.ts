// mesh hub: what the hub agent applies, worked out from what services knows.
// Pure functions, so the part that keeps accounts apart can be tested
// without a kernel. src/hub.ts holds the state; src/hub-agent.ts applies this.
//
// Addresses. The hub's pool (default 100.80.0.0/12, clear of the Headscale
// mesh's 100.64.0.0/12) is cut into blocks (default /20). Block 0 is the hub's
// own (100.80.0.1); every account gets one block of its own on first use. A
// block is cut into 16 subnets (default /24, 254 machines each): each of the
// account's networks has one, like a VLAN's subnet, and the last is for assist
// guests. A machine's address comes from its network's subnet, so moving it to
// another network gives it a new address. WireGuard on the hub
// accepts a packet from a machine only if its source is that machine's own
// address (each peer's AllowedIPs is its /32), so a source address names its
// machine, and a machine can't pretend to be another.
//
// Rules. All traffic between machines passes the hub's forward chain, and the
// default is drop. Each account has a chain of its own, entered only by
// source block, whose first rule drops anything addressed outside the
// account's block. Its sets hold only that account's machines, built from
// that account's own networks and rules. A rule can't name another account's
// machine because names are looked up within the account.
import type { HubData, HubNode, HubRule } from './hub.ts';

export const HUB_INTERFACE = 'shm0';

export function ipToInt(ip: string): number {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) throw new Error(`not an IPv4 address: ${ip}`);
  return ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0;
}

export const intToIp = (n: number): string => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export interface Pool {
  base: number;
  bits: number;
  blockBits: number;
}

export function parsePool(prefix: string, blockBits: number): Pool {
  const [ip, len] = prefix.split('/');
  const bits = Number(len);
  if (!Number.isInteger(bits) || bits < 8 || bits > 24) throw new Error(`HUB_PREFIX must be an IPv4 prefix between /8 and /24: ${prefix}`);
  if (!Number.isInteger(blockBits) || blockBits <= bits || blockBits > 24) throw new Error(`blocks (/${blockBits}) must be smaller than the pool (/${bits}) and at least /24`);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return { base: (ipToInt(ip!) & mask) >>> 0, bits, blockBits };
}

export const blockCount = (pool: Pool): number => 2 ** (pool.blockBits - pool.bits);
const blockSize = (pool: Pool): number => 2 ** (32 - pool.blockBits);
export const blockBase = (pool: Pool, block: number): number => (pool.base + block * blockSize(pool)) >>> 0;
export const blockCidr = (pool: Pool, block: number): string => `${intToIp(blockBase(pool, block))}/${pool.blockBits}`;
export const poolCidr = (pool: Pool): string => `${intToIp(pool.base)}/${pool.bits}`;
/** The hub's own address, first of block 0. */
export const hubAddress = (pool: Pool): string => intToIp(pool.base + 1);

/** Each account block is cut into this many subnets: one per network, the last for assist guests. */
export const SUBNETS = 16;
export const ASSIST_SUBNET = SUBNETS - 1;
export const subnetBits = (pool: Pool): number => pool.blockBits + Math.log2(SUBNETS);
const subnetSize = (pool: Pool): number => 2 ** (32 - subnetBits(pool));
export const subnetBase = (pool: Pool, block: number, subnet: number): number => (blockBase(pool, block) + subnet * subnetSize(pool)) >>> 0;
export const subnetCidr = (pool: Pool, block: number, subnet: number): string => `${intToIp(subnetBase(pool, block, subnet))}/${subnetBits(pool)}`;

/** Whether an address is inside a subnet of a block. */
export function inSubnet(pool: Pool, block: number, subnet: number, ip: string): boolean {
  const v = ipToInt(ip);
  const base = subnetBase(pool, block, subnet);
  return v >= base && v < base + subnetSize(pool);
}

/** The first free machine address in a subnet: .1 up to the one before the last. */
export function freeAddress(pool: Pool, block: number, subnet: number, taken: Set<string>): string | undefined {
  const base = subnetBase(pool, block, subnet);
  for (let i = 1; i < subnetSize(pool) - 1; i++) {
    const ip = intToIp(base + i);
    if (!taken.has(ip)) return ip;
  }
  return undefined;
}

/** What one port entry of a rule allows. */
export interface PortSpec {
  proto: 'tcp' | 'udp' | 'tcpudp' | 'icmp' | 'any';
  from?: number;
  to?: number;
}

/**
 * "any", "icmp", "22" (tcp and udp), "22/tcp", "53/udp", "8000-8100/tcp".
 * Throws a readable message for anything else.
 */
export function parsePort(s: string): PortSpec {
  const t = s.trim().toLowerCase();
  if (t === 'any' || t === '*') return { proto: 'any' };
  if (t === 'icmp' || t === 'ping') return { proto: 'icmp' };
  const m = /^(\d{1,5})(?:-(\d{1,5}))?(?:\/(tcp|udp))?$/.exec(t);
  if (!m) throw new Error(`"${s}" is not a port: use any, icmp, 22, 22/tcp, 53/udp or 8000-8100/tcp`);
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  if (from < 1 || to > 65535 || to < from) throw new Error(`"${s}" is not a port range between 1 and 65535`);
  return { proto: (m[3] as 'tcp' | 'udp' | undefined) ?? 'tcpudp', from, to };
}

export interface RenderInput {
  bridges?: {sub:string;remoteOwner?:string;remote:string[];local:Map<string,string>}[];
  shared?:(sub:string)=>Allowance[];
  pool: Pool;
  data: HubData;
  /** Accounts whose machines are cut off (suspended): their peers and rules are left out. */
  suspended: Set<string>;
  /** Accounts whose machines are capped (the free tier), with one cap across both directions; 0 or absent means none. */
  capKbps: (sub: string) => number;
  listenPort: number;
}

export interface AgentState {
  interface: string;
  listenPort: number;
  /** The hub's own address with the pool's length, given to the interface: 100.80.0.1/12. */
  address: string;
  peers: { publicKey: string; allowedIps: string[]; endpoint?:string; node: string }[];
  /** The whole nftables ruleset for `nft -f`, replacing the previous one in one step. */
  nft: string;
}

/**
 * Machines that keep a WireGuard peer on the hub: every machine of an account
 * that isn't suspended. A switched-off machine keeps its peer, and so its
 * WireGuard session, and the ruleset drops its traffic instead: switching it
 * back on then works at once, with no handshake to wait for.
 */
export function peerNodes(input: RenderInput): HubNode[] {
  return Object.values(input.data.nodes)
    .filter((n) => !input.suspended.has(n.sub) && input.data.accounts[n.sub])
    .sort((a, b) => ipToInt(a.address) - ipToInt(b.address));
}

/** Machines whose traffic passes: peers that aren't switched off. */
export function activeNodes(input: RenderInput): HubNode[] {
  return peerNodes(input).filter((n) => !n.disabled);
}

/**
 * The addresses a selector stands for, within one account: a network name,
 * "node:<name>", or "*" for every device (assist machines never included).
 */
export function resolveSelector(sel: string, nodes: HubNode[]): string[] {
  if (sel === '*') return nodes.filter((n) => n.kind === 'device').map((n) => n.address);
  if (sel.startsWith('node:')) {
    const name = sel.slice(5);
    return nodes.filter((n) => n.name === name).map((n) => n.address);
  }
  return nodes.filter((n) => n.kind === 'device' && n.network === sel).map((n) => n.address);
}

/**
 * nftables matches for a rule's ports, written against the connection's
 * original direction (who opened it, and to which port), so one match holds
 * for the connection's packets both ways. That is what lets a change take
 * effect on connections already open: nothing is let through just for being
 * established. An "any" makes the rest moot.
 */
export function ctPortMatches(specs: PortSpec[]): string[] {
  if (specs.some((s) => s.proto === 'any')) return [''];
  const out: string[] = [];
  const range = (s: PortSpec) => (s.from === s.to ? String(s.from) : `${s.from}-${s.to}`);
  const tcp = specs.filter((s) => s.proto === 'tcp' || s.proto === 'tcpudp').map(range);
  const udp = specs.filter((s) => s.proto === 'udp' || s.proto === 'tcpudp').map(range);
  if (tcp.length) out.push(`ct protocol tcp ct original proto-dst { ${[...new Set(tcp)].join(', ')} }`);
  if (udp.length) out.push(`ct protocol udp ct original proto-dst { ${[...new Set(udp)].join(', ')} }`);
  if (specs.some((s) => s.proto === 'icmp')) out.push('ct protocol icmp');
  return out;
}

/**
 * The same for a TCP connection the hub first saw from its far end: one that began on a
 * direct path, then fell back to the hub with the server sending first. Its tuples are the
 * wrong way round, so it's matched on the reply direction instead. Never a SYN: a machine
 * can't open a connection this way, only carry on one the rules allowed.
 */
export function ctReverseTcp(specs: PortSpec[]): string | undefined {
  if (specs.some((s) => s.proto === 'any')) return 'ct protocol tcp';
  const range = (s: PortSpec) => (s.from === s.to ? String(s.from) : `${s.from}-${s.to}`);
  const tcp = specs.filter((s) => s.proto === 'tcp' || s.proto === 'tcpudp').map(range);
  return tcp.length ? `ct protocol tcp ct reply proto-dst { ${[...new Set(tcp)].join(', ')} }` : undefined;
}

type EffectiveRule = Pick<HubRule, 'from' | 'to' | 'ports' | 'strict'> & { kind: 'rule' | 'assist' };

/** The rules that apply to an account: its own, plus one per live assist session letting its helpers reach the guest's SSH. */
export function effectiveRules(sub: string, data: HubData): EffectiveRule[] {
  const own = data.rules.filter((r) => r.sub === sub).map((r) => ({ kind: 'rule' as const, from: r.from, to: r.to, ports: r.ports, ...(r.strict ? { strict: true } : {}) }));
  const assist = Object.values(data.sessions)
    .filter((s) => s.sub === sub && s.state === 'connected' && s.nodeId && data.nodes[s.nodeId])
    .flatMap((s) => s.from.map((from) => ({ kind: 'assist' as const, from, to: `node:${data.nodes[s.nodeId!]!.name}`, ports: ['22/tcp'] })));
  return [...own, ...assist];
}

/** Some of an account's machines may open connections to some others, on some ports; replies always follow. */
export interface Allowance {
  /** Why: they share a network, the owner's rule says so, or an assist session lets helpers in. */
  kind: 'network' | 'rule' | 'assist';
  from: string[];
  to: string[];
  specs: PortSpec[];
}

/**
 * Everything an account's machines may do to each other, with networks and
 * isolation worked in. Machines on one network reach each other unless defaultDeny is set. An isolated
 * network is cut off from every other network (and from assist guests): its
 * machines reach only each other, and rules to or from it wait until it is
 * no longer isolated. Unless strict, ping follows access: whoever may reach a machine on
 * some port may ping it, to see the path's latency. Both the hub's ruleset
 * and each machine's own filter for direct traffic are made from this.
 */
export function allowances(sub: string, data: HubData, nodes: HubNode[]): Allowance[] {
  const mine = nodes.filter((n) => n.sub === sub);
  const nets = data.networks.filter((n) => n.sub === sub);
  const isolated = new Set(nets.filter((n) => n.isolated).map((n) => n.name));
  const cutOff = new Set(mine.filter((n) => n.kind === 'device' && isolated.has(n.network)).map((n) => n.address));
  const out: Allowance[] = [];
  for (const net of nets) {
    const members = resolveSelector(net.name, mine);
    if (!net.defaultDeny && members.length > 1) out.push({ kind: 'network', from: members, to: members, specs: [{ proto: 'any' }] });
  }
  for (const rule of effectiveRules(sub, data)) {
    const from = resolveSelector(rule.from, mine).filter((a) => !cutOff.has(a));
    const to = resolveSelector(rule.to, mine).filter((a) => !cutOff.has(a));
    if (!from.length || !to.length) continue;
    const specs = rule.ports.map(parsePort);
    if (!rule.strict && !specs.some((p) => p.proto === 'icmp' || p.proto === 'any')) specs.push({ proto: 'icmp' });
    out.push({ kind: rule.kind, from, to, specs });
  }
  return out;
}

/** Whether either of two machines may open a connection to the other. */
export function mayTalk(allow: Allowance[], a: string, b: string): boolean {
  return allow.some((x) => (x.from.includes(a) && x.to.includes(b)) || (x.from.includes(b) && x.to.includes(a)));
}

/** What may come in to one machine, for the filter it keeps itself on traffic that skips the hub. */
export interface Inbound {
  from: string[];
  ports: PortSpec[];
}

export function inboundFor(address: string, allow: Allowance[]): Inbound[] {
  return allow
    .filter((x) => x.to.includes(address))
    .map((x) => ({ from: x.from.filter((a) => a !== address), ports: x.specs }))
    .filter((x) => x.from.length > 0);
}

export function renderAgentState(input: RenderInput): AgentState {
  const { pool, data } = input;
  const nodes = activeNodes(input);
  const all = peerNodes(input);
  const peers = all.map((n) => ({ publicKey: n.publicKey, allowedIps: [`${n.address}/32`], node: n.id }));
  const disabled = all.filter((n) => n.disabled).map((n) => n.address);

  const subs = [...new Set(nodes.map((n) => n.sub))].sort((a, b) => data.accounts[a]!.block - data.accounts[b]!.block);
  const sets: string[] = [];
  const chains: string[] = [];
  const vmap: string[] = [];
  const inbound:string[]=[],pre=new Set<string>(),post=new Set<string>();
  const ranges = new Map<string, Set<string>>();
  function charge(sub: string, address: string) {
    if (!ranges.has(sub)) ranges.set(sub, new Set());
    ranges.get(sub)!.add(address);
  }
  for (const link of input.bridges ?? []) {
    if (link.remoteOwner) for (const ip of link.remote) charge(link.remoteOwner, ip);
  }

  for (const sub of subs) {
    const block = data.accounts[sub]!.block;
    const cidr = blockCidr(pool, block);
    const chain = `acct_${block}`;
    vmap.push(`${cidr} : jump ${chain}`);
    charge(sub, cidr);

    // Named sets per list of addresses, so each is written once.
    const setNames = new Map<string, string>();
    const setFor = (addrs: string[]): string => {
      const key = [...new Set(addrs)].sort((x, y) => ipToInt(x) - ipToInt(y)).join(', ');
      const have = setNames.get(key);
      if (have) return have;
      const name = `a${block}_s${setNames.size}`;
      setNames.set(key, name);
      sets.push(`\tset ${name} {\n\t\ttype ipv4_addr\n\t\telements = { ${key} }\n\t}`);
      return name;
    };

    const links=input.bridges?.filter(c=>c.sub===sub)??[];
    const remote=links.flatMap(c=>c.remote);
    if(remote.length){
      const sources=setFor(remote);
      inbound.push(`\t\tip saddr @${sources} ip daddr ${cidr} goto ${chain}`);
      for(const c of links)for(const [ip,alias] of c.local){
        pre.add(`iifname "${HUB_INTERFACE}" ip saddr @${sources} ip daddr ${alias} ip daddr set ${ip}`);
        post.add(`oifname "${HUB_INTERFACE}" ip saddr ${ip} ip daddr @${sources} ip saddr set ${alias}`);
      }
    }
    // Check explicit cross-account pairs before the account boundary, including replies.
    const lines:string[] = [];
    for(const a of input.shared?.(sub)??[]) {
      const from=setFor(a.from),to=setFor(a.to);
      for(const m of ctPortMatches(a.specs)) lines.push(`\t\tct original ip saddr @${from} ct original ip daddr @${to} ${m?m+' ':''}accept`);
    }
    lines.push(`\t\tip daddr != ${cidr} goto denied`);
    // Every packet is checked against who opened its connection and to which port, so a
    // change (a rule deleted, a network isolated) cuts connections already open too.
    for (const a of allowances(sub, data, nodes)) {
      const from = setFor(a.from);
      const to = setFor(a.to);
      for (const m of ctPortMatches(a.specs)) lines.push(`\t\tct original ip saddr @${from} ct original ip daddr @${to} ${m ? m + ' ' : ''}accept`);
      const back = ctReverseTcp(a.specs);
      if (back) lines.push(`\t\tct reply ip saddr @${from} ct reply ip daddr @${to} ${back} tcp flags & syn == 0 accept`);
    }
    // Only new connections count as attempts; what is left of one that was cut is just dropped.
    lines.push('\t\tct state new goto denied');
    lines.push('\t\tdrop');
    chains.push(`\tchain ${chain} {\n${lines.join('\n')}\n\t}`);
  }

  // Run after the forwarding policy. Denied packets cannot spend another
  // account's allowance. Both directions jump to the same bucket, once per
  // account, even when a packet never leaves its owner's address block.
  const outgoing: string[] = [], incoming: string[] = [];
  let index = 0;
  for (const [sub, addresses] of ranges) {
    const cap = input.capKbps(sub);
    if (!cap) continue;
    const id = index++;
    const bytes = Math.max(1, Math.floor(cap * 125));
    for (const address of addresses) {
      outgoing.push(`${address} : jump rate_${id}`);
      incoming.push(`${address} : jump receive_${id}`);
    }
    chains.push(`\tchain rate_${id} {
\t\tlimit rate over ${bytes} bytes/second burst 32768 bytes counter drop
\t}
\tchain receive_${id} {
\t\tip saddr != { ${[...addresses].join(', ')} } goto rate_${id}
\t}`);
  }
  if (outgoing.length) {
    chains.push(`\tchain relay_budget {
\t\ttype filter hook forward priority filter + 1; policy accept;
\t\tiifname "${HUB_INTERFACE}" oifname "${HUB_INTERFACE}" ip saddr vmap { ${outgoing.join(', ')} }
\t\tiifname "${HUB_INTERFACE}" oifname "${HUB_INTERFACE}" ip daddr vmap { ${incoming.join(', ')} }
\t}`);
  }

  const mesh = [
    // First, so switching a machine off cuts its open connections too.
    ...(disabled.length ? ['\t\tip saddr @disabled drop', '\t\tip daddr @disabled drop'] : []),
    '\t\tct state invalid drop',
    ...inbound,
    ...(vmap.length ? [`\t\tip saddr vmap { ${vmap.join(', ')} }`] : []),
    '\t\tdrop',
  ];

  const nft = `# mesh hub ruleset, made by shebang services (src/hub-render.ts). Replaced whole on every change.
table inet shebang_hub {}
delete table inet shebang_hub
table inet shebang_hub {
\tset disabled {
\t\ttype ipv4_addr${disabled.length ? `\n\t\telements = { ${disabled.join(', ')} }` : ''}
\t}
\tset denied_ports {
\t\ttype ipv4_addr . ipv4_addr . inet_proto . inet_service
\t\tflags dynamic, timeout
\t\ttimeout 10m
\t\tsize 65535
\t\tcounter
\t}
\tset denied_other {
\t\ttype ipv4_addr . ipv4_addr . inet_proto
\t\tflags dynamic, timeout
\t\ttimeout 10m
\t\tsize 65535
\t\tcounter
\t}
${sets.join('\n')}
${pre.size?`chain from_bridge {
 type filter hook prerouting priority raw; policy accept;
 ${[...pre].join('\n ')}
}
chain to_bridge {
 type filter hook postrouting priority 110; policy accept;
 ${[...post].join('\n ')}
}`:''}
\tchain input {
\t\ttype filter hook input priority filter; policy accept;
\t\tiifname "${HUB_INTERFACE}" ct state established,related accept
\t\tiifname "${HUB_INTERFACE}" icmp type echo-request limit rate 50/second accept
\t\tiifname "${HUB_INTERFACE}" drop
\t}
\tchain forward {
\t\ttype filter hook forward priority filter; policy drop;
\t\tiifname "${HUB_INTERFACE}" oifname "${HUB_INTERFACE}" meta nfproto ipv4 jump mesh
\t}
\tchain mesh {
${mesh.join('\n')}
\t}
\tchain denied {
\t\tmeta l4proto { tcp, udp } update @denied_ports { ip saddr . ip daddr . meta l4proto . th dport }
\t\tmeta l4proto != { tcp, udp } update @denied_other { ip saddr . ip daddr . meta l4proto }
\t\tdrop
\t}
${chains.join('\n')}
}
`;
  return { interface: HUB_INTERFACE, listenPort: input.listenPort, address: `${hubAddress(pool)}/${pool.bits}`, peers, nft };
}

/** A flow as the hub agent reports it. */
export interface ConntrackFlow {
  ctid: number;
  event: 'new' | 'destroy';
  at: number;
  proto: string;
  src: string;
  dst: string;
  dport?: number;
  packetsOut?: number;
  bytesOut?: number;
  packetsIn?: number;
  bytesIn?: number;
}

/** One line of `conntrack -E -o id`: the original direction first, then the reply, then the entry's id. */
export function parseConntrack(line: string, now = Date.now()): ConntrackFlow | undefined {
  const ev = /^\s*\[(NEW|DESTROY)\]\s+(\S+)/.exec(line);
  if (!ev) return undefined;
  const pairs = [...line.matchAll(/(\w+)=(\S+)/g)].map((m) => [m[1]!, m[2]!] as const);
  const first = (k: string, n = 0) => pairs.filter(([x]) => x === k)[n]?.[1];
  const ids = pairs.filter(([k]) => k === 'id');
  const ctid = Number(ids[ids.length - 1]?.[1]);
  const src = first('src');
  const dst = first('dst');
  if (!src || !dst || !Number.isFinite(ctid)) return undefined;
  const num = (v?: string) => (v === undefined ? undefined : Number(v));
  return {
    ctid,
    event: ev[1] === 'NEW' ? 'new' : 'destroy',
    at: now,
    proto: ev[2]!,
    src,
    dst,
    dport: num(first('dport')),
    ...(ev[1] === 'DESTROY'
      ? { packetsOut: num(first('packets')) ?? 0, bytesOut: num(first('bytes')) ?? 0, packetsIn: num(first('packets', 1)) ?? 0, bytesIn: num(first('bytes', 1)) ?? 0 }
      : {}),
  };
}


/** A conntrack entry with its counters so far, from `conntrack -L -o id`. */
export interface ConntrackEntry {
  ctid: number;
  proto: string;
  src: string;
  dst: string;
  dport?: number;
  packetsOut: number;
  bytesOut: number;
  packetsIn: number;
  bytesIn: number;
}

/** One line of `conntrack -L -o id` (needs nf_conntrack_acct=1 for the counters). */
export function parseConntrackEntry(line: string): ConntrackEntry | undefined {
  const proto = /^\s*(tcp|udp|icmp|\w+)\s/.exec(line)?.[1];
  if (!proto) return undefined;
  const pairs = [...line.matchAll(/(\w+)=(\S+)/g)].map((m) => [m[1]!, m[2]!] as const);
  const first = (k: string, n = 0) => pairs.filter(([x]) => x === k)[n]?.[1];
  const ids = pairs.filter(([k]) => k === 'id');
  const ctid = Number(ids[ids.length - 1]?.[1]);
  const src = first('src');
  const dst = first('dst');
  if (!src || !dst || !Number.isFinite(ctid)) return undefined;
  const n = (v?: string) => Number(v ?? 0) || 0;
  const dport = first('dport');
  return {
    ctid,
    proto,
    src,
    dst,
    ...(dport ? { dport: Number(dport) } : {}),
    packetsOut: n(first('packets')),
    bytesOut: n(first('bytes')),
    packetsIn: n(first('packets', 1)),
    bytesIn: n(first('bytes', 1)),
  };
}
