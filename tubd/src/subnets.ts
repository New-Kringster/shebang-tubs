// Small networks for tubs. Left to itself, Docker gives each new network a
// whole /16 or /20 from its default pools, which hold 31 networks in all:
// on a machine with a few other Compose projects, tubs ran out at about a
// dozen. tubd instead gives each tub network a /26 (62 addresses) from a
// range of its own (a /16 holds 1024), written into the tub's override, so
// Docker's pools are never touched.
//
// The range is TUBD_SUBNETS, or the first of a few 10.x /16s that overlaps
// none of the host's routes (its LAN, a VPN, Tailscale) and no Docker network
// that isn't a tub's, chosen once and kept in .tubd/subnets.json. Each block
// handed out is checked against every Docker network on the host, so two
// instances on one machine share the range without colliding.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

/** The size of each tub network: 62 usable addresses. */
export const BLOCK_BITS = 26;

/** Ranges tried in turn when TUBD_SUBNETS is unset: 10.x, away from 10.0-10.10 where LANs and VPNs sit. */
export const CANDIDATE_RANGES = ['10.123.0.0/16', '10.213.0.0/16', '10.87.0.0/16', '10.177.0.0/16', '10.61.0.0/16'];

export interface Cidr {
  base: number;
  bits: number;
}

export function parseCidr(s: string): Cidr {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(s.trim());
  if (!m || m.slice(1, 5).some((x) => Number(x) > 255) || Number(m[5]) > 32) throw new Error(`${s} is not an IPv4 range such as 10.123.0.0/16`);
  const bits = Number(m[5]);
  const ip = m.slice(1, 5).reduce((a, x) => a * 256 + Number(x), 0);
  return { base: bits === 0 ? 0 : ip - (ip % 2 ** (32 - bits)), bits };
}

export function formatCidr(c: Cidr): string {
  const b = c.base;
  return `${Math.floor(b / 2 ** 24)}.${Math.floor(b / 2 ** 16) % 256}.${Math.floor(b / 256) % 256}.${b % 256}/${c.bits}`;
}

const size = (c: Cidr) => 2 ** (32 - c.bits);
export function overlaps(a: Cidr, b: Cidr): boolean {
  return a.base < b.base + size(b) && b.base < a.base + size(a);
}

/**
 * IPv4 routes from /proc/net/route text (little-endian hex), as CIDRs: the
 * default route and Docker's own bridges' routes are left out by the caller.
 */
export function parseRoutes(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8) continue;
    const le = (hex: string) => {
      const n = parseInt(hex, 16) >>> 0;
      return ((n & 0xff) * 2 ** 24) + (((n >>> 8) & 0xff) << 16) + (((n >>> 16) & 0xff) << 8) + ((n >>> 24) & 0xff);
    };
    const dest = le(f[1]!);
    const mask = le(f[7]!);
    let bits = 0;
    for (let m = mask; m > 0; m = (m * 2) % 2 ** 32) bits++;
    if (bits === 0) continue; // the default route
    out.push(formatCidr({ base: dest, bits }));
  }
  return [...new Set(out)];
}

export type Docker = (args: string[]) => Promise<string>;

export class SubnetError extends Error {}

export interface SubnetsOptions {
  /** Where subnets.json goes (.tubd). */
  stateDir: string;
  docker: Docker;
  /** TUBD_SUBNETS, if set. */
  range?: string;
  /** The host's routes, as CIDRs (tests). Default: read in a container on the host's network. */
  hostRoutes?: () => Promise<string[]>;
  /** The image that reads the host's routes. */
  helperImage?: string;
}

export class Subnets {
  private readonly opts: SubnetsOptions;
  private chosen?: Cidr;
  /** Handed out in this process but maybe not yet a Docker network, so two deploys at once don't get the same one. */
  private readonly pending = new Set<string>();
  private routes?: { at: number; list: string[] };

  constructor(opts: SubnetsOptions) {
    this.opts = opts;
  }

  /** Every IPv4 subnet of every Docker network on the host, with each network's name. */
  async dockerNetworks(): Promise<{ name: string; subnet: string }[]> {
    let out = '';
    for (let left = 4; ; left--) {
      const ids = (await this.opts.docker(['network', 'ls', '-q'])).split(/\s+/).filter(Boolean);
      if (!ids.length) return [];
      try {
        out = await this.opts.docker(['network', 'inspect', '--format', '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}', ...ids]);
        break;
      } catch (err) {
        // Anything on this machine may remove a network after it was listed: list again.
        if (!left || !/network \S+ not found/i.test((err as Error).message)) throw err;
      }
    }
    const nets: { name: string; subnet: string }[] = [];
    for (const line of out.split('\n')) {
      const [name, ...subnets] = line.trim().split(/\s+/);
      for (const s of subnets) if (name && /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(s)) nets.push({ name, subnet: s });
    }
    return nets;
  }

  private async hostRoutes(): Promise<string[]> {
    if (this.opts.hostRoutes) return this.opts.hostRoutes();
    if (this.routes && Date.now() - this.routes.at < 60_000) return this.routes.list;
    const text = await this.opts.docker(['run', '--rm', '--network', 'host', this.opts.helperImage ?? 'alpine:3', 'cat', '/proc/net/route']);
    this.routes = { at: Date.now(), list: parseRoutes(text) };
    return this.routes.list;
  }

  /** What a new block must not overlap: the host's routes that aren't Docker's own bridges, and every Docker network. */
  private async taken(): Promise<{ routes: Cidr[]; networks: Cidr[] }> {
    const nets = await this.dockerNetworks();
    const netSet = new Set(nets.map((n) => n.subnet));
    // A bridge network shows up as a host route too; it counts once, as a network.
    const routes = (await this.hostRoutes()).filter((r) => !netSet.has(r)).map(parseCidr);
    return { routes, networks: nets.map((n) => parseCidr(n.subnet)) };
  }

  private get file(): string {
    return path.join(this.opts.stateDir, 'subnets.json');
  }

  /** TUBD_SUBNETS, else the range chosen before, if there is one. Chooses and saves nothing. */
  async knownRange(): Promise<Cidr | undefined> {
    if (this.chosen) return this.chosen;
    const range = this.opts.range ?? (await readFile(this.file, 'utf8').then((t) => (JSON.parse(t) as { range?: string }).range).catch(() => undefined));
    return range ? (this.chosen = parseCidr(range)) : undefined;
  }

  /** The instance's range: the known one, else the first candidate clear of the host's routes. */
  async range(): Promise<Cidr> {
    const known = await this.knownRange();
    if (known) return known;
    const { routes, networks } = await this.taken();
    // A range already partly used by tubs (another instance here) is fine; one the LAN or a VPN uses is not,
    // nor one where a Docker network bigger than a tub's sits.
    const pick = CANDIDATE_RANGES.map(parseCidr).find((c) => !routes.some((r) => overlaps(r, c)) && !networks.some((n) => n.bits < BLOCK_BITS && overlaps(n, c)));
    if (!pick) throw new SubnetError(`every range tubd tries (${CANDIDATE_RANGES.join(', ')}) is used on this machine: set TUBD_SUBNETS to a free private range, such as 10.150.0.0/16`);
    await mkdir(this.opts.stateDir, { recursive: true });
    await writeFile(this.file, JSON.stringify({ range: formatCidr(pick) }) + '\n');
    return (this.chosen = pick);
  }

  /**
   * A free block in the range for a tub network, overlapping no host route, no Docker network and
   * none of `recorded` (blocks the instance has handed out, whether or not their networks exist).
   */
  async allocate(recorded: Iterable<string>, bits: 26 | 29 = BLOCK_BITS): Promise<string> {
    const range = await this.range();
    const { routes, networks } = await this.taken();
    const busy = [...routes, ...networks, ...[...recorded, ...this.pending].map(parseCidr)];
    const step = 2 ** (32 - bits);
    for (let base = range.base; base + step <= range.base + size(range); base += step) {
      const c = { base, bits };
      if (busy.some((b) => overlaps(b, c))) continue;
      const s = formatCidr(c);
      this.pending.add(s);
      return s;
    }
    throw new SubnetError(`no free tub network left in ${formatCidr(range)} (${size(range) / step} in all): set TUBD_SUBNETS to a larger range, such as a /15`);
  }

  /** How the range is used: for the dashboard and the low-networks alert. */
  async usage(recorded: Iterable<string>): Promise<{ range: string; total: number; used: number; free: number }> {
    const range = await this.range();
    const step = 2 ** (32 - BLOCK_BITS);
    const total = size(range) / step;
    const { routes, networks } = await this.taken();
    const busy = [...routes, ...networks, ...[...recorded].map(parseCidr)];
    let used = 0;
    for (let base = range.base; base + step <= range.base + size(range); base += step) if (busy.some((b) => overlaps(b, { base, bits: BLOCK_BITS }))) used++;
    return { range: formatCidr(range), total, used, free: total - used };
  }

  /** Forget a block once its network exists or its tub is gone. */
  settle(subnet: string): void {
    this.pending.delete(subnet);
  }
}

/**
 * The networks of a tub's compose file that tubd gives a subnet: `default`
 * when some service uses it, and every other bridge network it declares
 * without external, a driver or addresses of its own.
 */
export function tubNetworks(compose: unknown): string[] {
  const c = (compose ?? {}) as { services?: Record<string, { networks?: unknown; network_mode?: unknown } | null>; networks?: Record<string, Record<string, unknown> | null> };
  const declared = c.networks ?? {};
  const out = new Set<string>();
  for (const svc of Object.values(c.services ?? {})) {
    if (!svc || svc.network_mode !== undefined) continue;
    const nets = svc.networks;
    const names = Array.isArray(nets) ? nets.map(String) : nets && typeof nets === 'object' ? Object.keys(nets) : ['default'];
    for (const n of names) out.add(n);
  }
  return [...out].filter((n) => {
    const d = declared[n];
    if (!d) return n === 'default' || n in declared;
    return !d.external && (d.driver === undefined || d.driver === 'bridge') && !(d.ipam && typeof d.ipam === 'object' && 'config' in d.ipam);
  }).sort();
}

export type NetworkMode = 'auto' | 'ipv4' | 'ipv6' | 'dual';
export interface NetworkPlan {
  ipv4: string[];
  ipv6: Set<string>;
  /** A separate IPv4 bridge only for a service needing compatibility on an IPv6-only network. */
  compatibility: Map<string, { network: string; implicit: boolean }>;
}

/** Docker assigns families per bridge. Never change external, custom IPAM or non-bridge networks. */
export function planNetworks(compose: unknown, mode: NetworkMode = 'auto', published = new Set<string>()): NetworkPlan {
  type Service = { networks?: string[] | Record<string, unknown>; network_mode?: string; 'x-tubs'?: { network?: NetworkMode } };
  const c = (compose ?? {}) as { services?: Record<string, Service | null>; networks?: Record<string, Record<string, unknown> | null> };
  const declared = c.networks ?? {};
  const services = new Map<string, { mode: NetworkMode; nets: string[]; implicit: boolean }>();
  for (const [name, svc] of Object.entries(c.services ?? {})) {
    if (!svc || svc.network_mode !== undefined) continue;
    const choice = svc['x-tubs']?.network ?? mode;
    if (!['auto', 'ipv4', 'ipv6', 'dual'].includes(choice)) throw new SubnetError(`${name}: x-tubs.network must be auto, ipv4, ipv6 or dual`);
    const nets = !svc.networks ? ['default'] : Array.isArray(svc.networks) ? svc.networks : Object.keys(svc.networks);
    services.set(name, { mode: choice, nets, implicit: !svc.networks });
  }
  const ipv4: string[] = [];
  const ipv6 = new Set<string>();
  const compatibility: NetworkPlan['compatibility'] = new Map();
  for (const net of tubNetworks(compose)) {
    const d = declared[net];
    const choices = new Set([...services.values()].filter(s => s.nets.includes(net)).map(s => s.mode));
    const only = choices.has('ipv6') || (d?.enable_ipv4 === false && d.enable_ipv6 === true);
    const v6 = only || choices.has('dual');
    if ((v6 || d?.enable_ipv6 === true || d?.enable_ipv4 === false) && choices.has('ipv4')) throw new SubnetError(`${net}: ipv4 and IPv6 services need separate bridges. Use dual for a shared bridge.`);
    if (only && d?.enable_ipv4 !== false && choices.has('auto')) {
      throw new SubnetError(`${net}: services sharing an IPv6-only network must select ipv6 or dual. Use dual for services needing IPv4.`);
    }
    if (v6 && (d?.enable_ipv6 === false || (only && d?.enable_ipv4 === true))) {
      throw new SubnetError(`${net}: Compose address settings conflict with the requested Tubs network mode`);
    }
    if (v6) ipv6.add(net);
    if (!only && d?.enable_ipv4 !== false) ipv4.push(net);
  }
  for (const [name, service] of services) {
    if (!published.has(name) && service.mode !== 'dual') continue;
    if (!service.nets.length || !service.nets.every(n => ipv6.has(n) && !ipv4.includes(n))) continue;
    if (service.nets.every(n => declared[n]?.internal)) {
      throw new SubnetError(`${name}: IPv4 compatibility would bypass an internal-only network. Attach a non-internal bridge explicitly.`);
    }
    const network = 'tubd-v4-' + name;
    if (Object.hasOwn(declared, network)) throw new SubnetError(`${network} is reserved for IPv4 compatibility`);
    compatibility.set(name, { network, implicit: service.implicit });
    ipv4.push(network);
  }
  return { ipv4, ipv6, compatibility };
}
