// mesh hub: shebang's own WireGuard network, run through a hub that enforces
// every rule and sees every flow. The head of the network is services: it
// alone decides which machines exist, which network each is on and what may
// reach what. A machine can't change any of that from its own side, because
// the hub applies it (src/hub-agent.ts) and WireGuard on the hub only accepts
// a machine's own address from it (src/hub-render.ts).
//
//   network   a named group of an account's machines, like a VLAN. Machines
//             on the same network reach each other unless it is isolated;
//             between networks only rules allow traffic.
//   rule      from -> to, ports: an allowance for new connections; replies
//             follow. Selectors: a network name, node:<name>, or * (every
//             device of the account).
//   node      a machine on the hub, with one address from its account's block.
//             kind device: joined with a code and kept until removed.
//             kind assist: a guest for one assist session, gone when it ends.
//   code      a join code (XXXX-XXXX-XXXX): one command or one typed code
//             puts a machine on a network. Single use by default; agents can
//             have one with several uses for the machines they deploy.
//   assist    a temporary link for helping someone: a one-time page with the
//             command to run, the session's live state and an E-Stop. The
//             guest's machine joins with no admin rights and no install; only
//             the helpers named in the session reach its built-in SSH server.
//
// State is kept by the host (src/host.ts: services.json in services,
// .tubd/mesh-head in tubd), flows in the host's SQLite (hub_flows).
// Secrets are kept only as SHA-256 hashes: codes, node tokens, page tokens.
import { randomBytes, randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './http.ts';
import { allowances, ASSIST_SUBNET, blockCidr, blockCount, freeAddress, hubAddress, inboundFor, inSubnet, mayTalk, parsePool, parsePort, renderAgentState, subnetCidr, type AgentState, type Allowance, type Pool } from './hub-render.ts';
import { hashKey, randomId, type Account, type HubHost } from './host.ts';

export interface HubAccount {
  sub: string;
  /** Which block of the pool the account's machines take addresses from. */
  block: number;
  /** SSH public keys helpers use by default in assist sessions. */
  sshKeys: string[];
  /** Where the owner put things on the web UI's map: "hub", "assist" and "net:<name>" to a point ("node:<id>" is still accepted). */
  layout?: Record<string, { x: number; y: number }>;
}

export interface HubNetwork {
  sub: string;
  name: string;
  /** Cut off from every other network: its machines reach only each other, whatever the rules say. */
  isolated: boolean;
  /**
   * Enforce rules at the hub: its machines' traffic always goes through the
   * hub, which checks every packet. Otherwise they connect directly where
   * they can, and each checks what comes in over a direct path itself.
   */
  enforce?: boolean;
  /** Which of the account block's subnets its machines take addresses from (0 to 14; 15 is for assist guests). */
  subnet: number;
  description?: string;
  createdAt: string;
}

export interface HubNode {
  id: string;
  sub: string;
  name: string;
  kind: 'device' | 'assist';
  /** The network a device is on; empty for an assist guest. */
  network: string;
  address: string;
  /** WireGuard public key, base64. The private key never leaves the machine. */
  publicKey: string;
  tokenHash: string;
  hostname?: string;
  os?: string;
  /** Cut off by the owner: kept, but the hub drops it. */
  disabled: boolean;
  /** For an assist guest: its session, and the host key of its built-in SSH server. */
  sessionId?: string;
  hostKey?: string;
  /**
   * The project this machine is a part of, as the tubs instance that runs it
   * says (tub.yaml `project:`). The project's other parts reach it by `part`
   * alone, wherever each runs; `place` is the instance it runs on.
   */
  project?: HubProject;
  createdAt: string;
}

export interface HubProject {
  name: string;
  part: string;
  place?: string;
  /**
   * A gateway: tubs' way into the project's shared files from an instance
   * that doesn't hold them. It reads the project's share but is no part of
   * it: no name for its siblings, never a clash, not listed.
   */
  role?: 'gateway';
}

/**
 * A project's shared files (tub.yaml shared:): one S3 bucket on the store
 * that holds them, a machine in the project, on its home instance. The
 * project's machines read it with their own tokens, key and all.
 */
export interface HubShare {
  sub: string;
  project: string;
  /** The store's machine (its id). */
  machine: string;
  /** The instance it runs on, as tubs names it. */
  home?: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  createdAt: string;
}

export interface HubRule {
  id: string;
  sub: string;
  from: string;
  to: string;
  ports: string[];
  description?: string;
  createdAt: string;
}

export interface HubCode {
  id: string;
  sub: string;
  hash: string;
  kind: 'device' | 'assist';
  network?: string;
  name?: string;
  usesLeft: number;
  expiresAt: string;
  sessionId?: string;
  createdAt: string;
}

export interface AssistEvent {
  at: string;
  type: 'created' | 'opened' | 'connected' | 'ssh-open' | 'ssh-close' | 'ended';
  detail?: string;
}

export interface AssistSession {
  id: string;
  sub: string;
  label?: string;
  /** Who the guest is told is connecting. */
  ownerName: string;
  pageHash: string;
  /** The browser that opened the page first; only it is shown the command. */
  claimHash?: string;
  codeId: string;
  nodeId?: string;
  state: 'waiting' | 'connected' | 'ended';
  endedReason?: 'stopped' | 'ended' | 'expired' | 'left' | 'lost' | 'suspended';
  /** Selectors of the account's machines that may reach the guest's SSH. */
  from: string[];
  sshKeys: string[];
  /** Ports on the guest's own machine (127.0.0.1) helpers may forward to through SSH. */
  forwards: { port: number; name: string }[];
  expiresAt: string;
  createdAt: string;
  endedAt?: string;
  events: AssistEvent[];
}

export interface HubData {
  accounts: Record<string, HubAccount>;
  networks: HubNetwork[];
  nodes: Record<string, HubNode>;
  rules: HubRule[];
  codes: Record<string, HubCode>;
  sessions: Record<string, AssistSession>;
  /** Projects' shared files, by `<sub> <project>`. */
  shares?: Record<string, HubShare>;
  /** The hub's WireGuard public key, as its agent reported it. */
  hubKey?: string;
}

export interface HubConfig {
  /** services' public address, for links and commands. */
  publicUrl: string;
  /** Where machines send WireGuard: host:port. */
  endpoint: string;
  prefix: string;
  blockBits: number;
  listenPort: number;
  maxNodes: number;
  maxSessions: number;
  /** Per machine, for accounts that aren't approved; 0 for none. */
  rateKbps: number;
  flowDays: number;
}

export const HUB_DEFAULTS = {
  prefix: '100.80.0.0/12',
  blockBits: 20,
  listenPort: 51820,
  maxNodes: 100,
  maxSessions: 5,
  rateKbps: 20_000,
  flowDays: 7,
};

export const NODE_TOKEN_PREFIX = 'shebang_node_';
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A project's name, as tub.yaml gives it. */
const PROJECT = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;
/** A part's name: one DNS label, which is what its siblings look up. */
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** An S3 bucket's name (lowercase, no dots: path-style and plain). */
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const shareKey = (sub: string, project: string) => `${sub} ${project}`;
/**
 * The names machines answer each other's addresses under: <machine>.mesh.internal,
 * answered by each machine's own shebang-mesh. tubs.internal too, so tubs that
 * came from the tubs mesh (Tailscale) keep the names they had there.
 */
export const MESH_DOMAIN = 'mesh.internal';
const MESH_DOMAIN_ALSO = ['tubs.internal'];
const RESERVED_NETWORKS = new Set(['assist', 'all', 'any', 'none', 'hub']);
const SSH_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,3}( [^\n\r]{0,200})?$/;
const WG_KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
/** A guest that hasn't checked in for this long is gone: its session ends. */
const ASSIST_LOST_MS = 90_000;
/** A machine is online while its last WireGuard handshake is this recent. */
const ONLINE_MS = 180_000;

export function newCode(): string {
  const c = Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}

/** Codes are typed by people: case, spaces and dashes don't matter. */
export const normalizeCode = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashCode = (code: string): string => hashKey('code:' + normalizeCode(code));

export function sanitizeName(s: string | undefined): string {
  const n = (s ?? '').toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  return NAME.test(n) ? n : 'machine';
}

/** Wakes long polls: the agent's (key "agent") and each machine's (its id). */
class Waiters {
  private readonly m = new Map<string, Set<() => void>>();
  wait(key: string, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const set = this.m.get(key) ?? new Set();
      this.m.set(key, set);
      const done = () => {
        clearTimeout(t);
        set.delete(done);
        if (!set.size) this.m.delete(key);
        resolve();
      };
      const t = setTimeout(done, ms);
      set.add(done);
    });
  }
  wake(key: string): void {
    for (const f of [...(this.m.get(key) ?? [])]) f();
  }
}

export interface PeerStats {
  endpoint?: string;
  lastHandshake: number;
  rx: number;
  tx: number;
  /** Round-trip time from the hub, in milliseconds, and when it was measured. */
  rttMs?: number;
  rttAt?: number;
  /** Bytes per second through the machine's tunnel, from the counters' change since the last report. */
  rxBps?: number;
  txBps?: number;
  at?: number;
}

/** Bytes between two machines since the agent's last report, from conntrack's counters. */
export interface TrafficReport {
  src: string;
  dst: string;
  proto?: string;
  dport?: number;
  bytesOut: number;
  bytesIn: number;
  packetsOut: number;
  packetsIn: number;
}

/** How long live traffic is kept for the map, and the stretch its rates are worked out over. */
const TRAFFIC_WINDOW_MS = 60_000;
const TRAFFIC_RATE_MS = 7_000;

/** A round-trip time is shown for this long after it was measured. */
const RTT_FRESH_MS = 30_000;

export interface FlowReport {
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

export interface DeniedReport {
  src: string;
  dst: string;
  proto: string;
  dport?: number;
  packets: number;
  bytes: number;
}

/** Why a machine's traffic goes through the hub rather than straight to other machines. */
export type RelayReason = 'guest' | 'off' | 'enforced' | 'client';

/** One of a machine's direct peers, as the machine reports it. */
interface DirectPeer {
  state: 'direct' | 'trying' | 'failed';
  endpoint?: string;
  lastHandshake: number;
  rx: number;
  tx: number;
  rxBps: number;
  txBps: number;
}

/** What a machine says about itself every few seconds (POST /hub/v1/node/report). */
interface NodeReport {
  at: number;
  listenPort?: number;
  lan: string[];
  /** By the peer's node id. */
  peers: Map<string, DirectPeer>;
}

/** A machine's report counts for this long; after that its direct peers are unknown. */
const REPORT_FRESH_MS = 15_000;
/** Direct peers keep each other alive this often (seconds), so a path that breaks is noticed within seconds. */
const DIRECT_KEEPALIVE = 5;
/**
 * What a direct peer sends just to stay a direct peer, in bytes a second on the wire: every
 * 2 s a probe (64 bytes once WireGuard wraps it) and the rejection of the other side's probe
 * (96), and the odd keepalive. It's taken off what a machine reports, so an idle pair moves
 * nothing on the map.
 */
const DIRECT_IDLE_BPS = 100;
/** Protocols a denied attempt can name (or a protocol number); anything else is logged as "other". */
const DENIED_PROTOS = new Set(['tcp', 'udp', 'icmp', 'icmpv6', 'sctp', 'gre', 'esp', 'ah', 'other']);
/** Reports closer together than this are ignored. */
const REPORT_MIN_MS = 2_000;

const hostOf = (endpoint: string | undefined): string | undefined => endpoint?.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
/** An IPv4 address and port: direct paths are IPv4 only, so a machine the hub sees over IPv6 stays on the hub. */
const V4_ENDPOINT = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{1,5}$/;
const PRIVATE_V4 = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;

const FLOW_SCHEMA = `
CREATE TABLE IF NOT EXISTS hub_flows (
  id INTEGER PRIMARY KEY,
  sub TEXT NOT NULL,
  verdict TEXT NOT NULL,
  ct_id INTEGER,
  open INTEGER NOT NULL DEFAULT 0,
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  src_node TEXT,
  dst_node TEXT,
  proto TEXT NOT NULL,
  dport INTEGER,
  started INTEGER NOT NULL,
  ended INTEGER,
  packets_out INTEGER NOT NULL DEFAULT 0,
  bytes_out INTEGER NOT NULL DEFAULT 0,
  packets_in INTEGER NOT NULL DEFAULT 0,
  bytes_in INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS hub_flows_sub ON hub_flows (sub, started);
CREATE INDEX IF NOT EXISTS hub_flows_open ON hub_flows (ct_id) WHERE open = 1;
`;

interface FlowRow {
  id: number;
  verdict: string;
  open: number;
  src: string;
  dst: string;
  src_node: string | null;
  dst_node: string | null;
  proto: string;
  dport: number | null;
  started: number;
  ended: number | null;
  packets_out: number;
  bytes_out: number;
  packets_in: number;
  bytes_in: number;
}

export class Hub {
  readonly host: HubHost;
  readonly cfg: HubConfig;
  readonly pool: Pool;
  private readonly db: DatabaseSync;
  private readonly waiters = new Waiters();
  /** Bumped on every change the hub agent must apply; starts fresh each run so the agent always resyncs. */
  private version = Date.now();
  private stats = new Map<string, PeerStats>();
  private seen = new Map<string, number>();
  private failures = new Map<string, { n: number; at: number }>();
  /** Recent traffic between machines and recent denied attempts, for the live map. */
  private traffic: { at: number; src: string; dst: string; proto?: string; dport?: number; bo: number; bi: number }[] = [];
  private deniedRecent: { at: number; src: string; dst: string; proto: string; dport?: number; packets: number }[] = [];
  /** What each machine's shebang-mesh can do ("direct": hold direct peers and filter what comes in over them). */
  private caps = new Map<string, Set<string>>();
  /** Each machine's own last report: where it listens, its LAN addresses, its direct peers. */
  private reports = new Map<string, NodeReport>();
  /** What each machine's direct peers were last worked out from, to wake the account's machines when it changes. */
  private directSig = new Map<string, string>();
  /** Bytes machines sent each other directly, from their own reports: the hub never sees them. */
  private directTraffic: { at: number; src: string; dst: string; bytes: number }[] = [];

  constructor(host: HubHost, db: DatabaseSync, cfg: HubConfig) {
    this.host = host;
    this.db = db;
    this.cfg = cfg;
    this.pool = parsePool(cfg.prefix, cfg.blockBits);
    db.exec(FLOW_SCHEMA);
    // Guests get a grace period after a restart before they count as lost.
    const now = Date.now();
    for (const n of Object.values(this.data.nodes)) this.seen.set(n.id, now);
  }

  private get data(): HubData {
    return this.host.view.hub;
  }

  // --- helpers -----------------------------------------------------------------

  private live(account: Account): void {
    if (this.host.suspended(account.sub)) throw new HttpError(403, 'this shebang account is suspended from shebang services');
  }

  /** Address blocks taken by accounts, of those there are (block 0 is the hub's). */
  addressBlocks(): { used: number; size: number } {
    return { used: Object.keys(this.data.accounts).length, size: blockCount(this.pool) - 1 };
  }

  /** The account's hub record, made (with a block and the default network) on first use. */
  private ensure(d: HubData, sub: string): HubAccount {
    const have = d.accounts[sub];
    if (have) return have;
    const used = new Set(Object.values(d.accounts).map((a) => a.block));
    let block = 1;
    while (used.has(block)) block++;
    if (block >= blockCount(this.pool)) throw new HttpError(503, 'the mesh hub has no address blocks left');
    const a: HubAccount = { sub, block, sshKeys: [] };
    d.accounts[sub] = a;
    d.networks.push({ sub, name: 'default', isolated: false, subnet: 0, createdAt: new Date().toISOString() });
    return a;
  }

  /** The lowest subnet no network of the account has. */
  private freeSubnet(d: HubData, sub: string): number | undefined {
    const used = new Set(d.networks.filter((n) => n.sub === sub).map((n) => n.subnet));
    for (let i = 0; i < ASSIST_SUBNET; i++) if (!used.has(i)) return i;
    return undefined;
  }

  /** The subnet a machine's address must be in: its network's, or the assist subnet for a guest. */
  private subnetOf(d: HubData, n: Pick<HubNode, 'sub' | 'kind' | 'network'>): number {
    if (n.kind === 'assist') return ASSIST_SUBNET;
    const net = d.networks.find((x) => x.sub === n.sub && x.name === n.network);
    if (!net) throw new HttpError(400, `no network named ${n.network} on this account`);
    return net.subnet;
  }

  /** A free address for a machine in its subnet. */
  private addressFor(d: HubData, n: Pick<HubNode, 'sub' | 'kind' | 'network'>): string {
    const a = d.accounts[n.sub]!;
    const taken = new Set(Object.values(d.nodes).map((x) => x.address));
    const address = freeAddress(this.pool, a.block, this.subnetOf(d, n), taken);
    if (!address) throw new HttpError(409, n.kind === 'assist' ? 'this account has too many assist guests' : `network ${n.network} is full`, { reason: 'limit' });
    return address;
  }

  /**
   * Brings saved data up to date: networks from before subnets get one, and
   * machines outside their network's subnet get a new address in it (each
   * machine picks its new address up at its next poll).
   */
  async init(): Promise<void> {
    const stale = (d: HubData) =>
      d.networks.some((n) => typeof n.subnet !== 'number') ||
      Object.values(d.nodes).some((n) => {
        const a = d.accounts[n.sub];
        const net = n.kind === 'assist' ? { subnet: ASSIST_SUBNET } : d.networks.find((x) => x.sub === n.sub && x.name === n.network);
        return !a || !net || typeof net.subnet !== 'number' || !inSubnet(this.pool, a.block, net.subnet, n.address);
      });
    if (!stale(this.data)) return;
    await this.host.update((d) => {
      for (const net of d.hub.networks) {
        if (typeof net.subnet === 'number') continue;
        const free = this.freeSubnet(d.hub, net.sub);
        if (free === undefined) throw new Error(`account ${net.sub} has more networks than subnets`);
        net.subnet = free;
      }
      for (const n of Object.values(d.hub.nodes)) {
        const a = d.hub.accounts[n.sub];
        if (!a) continue;
        if (inSubnet(this.pool, a.block, this.subnetOf(d.hub, n), n.address)) continue;
        n.address = this.addressFor(d.hub, n);
      }
    });
    this.changed();
  }

  /** Machines dropped inside an update, to wake once it is saved (they are no longer in the data then). */
  private dropped = new Set<string>();

  /** Records a change the agent and the account's machines must see. Call after the update is saved. */
  private changed(sub?: string): void {
    this.version++;
    this.waiters.wake('agent');
    for (const n of Object.values(this.data.nodes)) if (!sub || n.sub === sub) this.waiters.wake(n.id);
    for (const id of this.dropped) this.waiters.wake(id);
    this.dropped.clear();
  }

  private nodesOf(sub: string, d: HubData = this.data): HubNode[] {
    return Object.values(d.nodes).filter((n) => n.sub === sub);
  }

  private nodeNamed(sub: string, idOrName: string, d: HubData = this.data): HubNode {
    const n = d.nodes[idOrName]?.sub === sub ? d.nodes[idOrName] : this.nodesOf(sub, d).find((x) => x.name === idOrName);
    if (!n) throw new HttpError(404, 'no such machine on this account');
    return n;
  }

  private uniqueName(d: HubData, sub: string, want: string, except?: string): string {
    const taken = new Set(this.nodesOf(sub, d).filter((n) => n.id !== except).map((n) => n.name));
    if (!taken.has(want)) return want;
    for (let i = 2; ; i++) {
      const n = `${want.slice(0, 28)}-${i}`;
      if (!taken.has(n)) return n;
    }
  }

  private checkSelector(d: HubData, sub: string, sel: string, field: string): void {
    if (typeof sel !== 'string' || !sel) throw new HttpError(400, `${field} is required`);
    if (sel === '*') return;
    if (sel.startsWith('node:')) {
      if (!this.nodesOf(sub, d).some((n) => n.name === sel.slice(5) && n.kind === 'device')) throw new HttpError(400, `${field}: no machine named ${sel.slice(5)} on this account`);
      return;
    }
    if (!d.networks.some((n) => n.sub === sub && n.name === sel)) throw new HttpError(400, `${field}: no network named ${sel} on this account (use a network name, node:<name> or *)`);
  }

  private cleanRule(d: HubData, sub: string, r: Record<string, unknown>, i?: number): Omit<HubRule, 'id' | 'sub' | 'createdAt'> {
    const at = i === undefined ? '' : `rules[${i}].`;
    if (typeof r !== 'object' || r === null) throw new HttpError(400, `${at || 'rule '}must be an object`);
    const from = r.from as string;
    const to = r.to as string;
    this.checkSelector(d, sub, from, `${at}from`);
    this.checkSelector(d, sub, to, `${at}to`);
    if (from === to && from.startsWith('node:')) throw new HttpError(400, `${at}from and to are the same machine, which always reaches itself`);
    const ports = r.ports === undefined ? ['any'] : r.ports;
    if (!Array.isArray(ports) || !ports.length || ports.length > 32) throw new HttpError(400, `${at}ports must be a list of 1 to 32 ports`);
    for (const p of ports) {
      if (typeof p !== 'string') throw new HttpError(400, `${at}ports must be strings`);
      try {
        parsePort(p);
      } catch (e) {
        throw new HttpError(400, `${at}ports: ${(e as Error).message}`);
      }
    }
    if (r.description !== undefined && (typeof r.description !== 'string' || r.description.length > 200)) throw new HttpError(400, `${at}description must be text up to 200 characters`);
    return { from, to, ports: ports as string[], ...(r.description ? { description: r.description as string } : {}) };
  }

  private checkSshKeys(keys: unknown, field: string): string[] {
    if (!Array.isArray(keys) || keys.length > 20) throw new HttpError(400, `${field} must be a list of up to 20 SSH public keys`);
    return keys.map((k, i) => {
      const t = typeof k === 'string' ? k.trim() : '';
      if (!SSH_KEY.test(t) || t.length > 4000) throw new HttpError(400, `${field}[${i}] is not an SSH public key (ssh-ed25519 AAAA... comment)`);
      return t;
    });
  }

  private rateLimit(ip: string, ok: boolean): void {
    const now = Date.now();
    const f = this.failures.get(ip);
    if (f && now - f.at > 10 * 60_000) this.failures.delete(ip);
    if (ok) return;
    const cur = this.failures.get(ip) ?? { n: 0, at: now };
    cur.n++;
    this.failures.set(ip, cur);
  }

  private limited(ip: string): boolean {
    const f = this.failures.get(ip);
    return !!f && Date.now() - f.at <= 10 * 60_000 && f.n >= 20;
  }

  private online(n: HubNode): boolean {
    const s = this.stats.get(n.publicKey);
    return !!s && s.lastHandshake > 0 && Date.now() - s.lastHandshake * 1000 < ONLINE_MS;
  }

  // --- views -------------------------------------------------------------------

  nodeView(n: HubNode) {
    const s = this.stats.get(n.publicKey);
    return {
      id: n.id,
      name: n.name,
      kind: n.kind,
      network: n.network || undefined,
      address: n.address,
      // What the account's other machines call it (assist guests have no name there).
      dnsName: n.kind === 'device' ? `${n.name}.${MESH_DOMAIN}` : undefined,
      hostname: n.hostname,
      os: n.os,
      ...(n.project ? { project: n.project } : {}),
      disabled: n.disabled,
      online: !n.disabled && this.online(n),
      lastHandshakeAt: s?.lastHandshake ? new Date(s.lastHandshake * 1000).toISOString() : undefined,
      endpoint: s?.endpoint,
      // Hub to machine and back; machine to machine through the hub is about the sum of the two machines' times.
      latencyMs: s?.rttMs !== undefined && Date.now() - (s.rttAt ?? 0) < RTT_FRESH_MS ? s.rttMs : undefined,
      rxBytes: s?.rx ?? 0,
      txBytes: s?.tx ?? 0,
      rxBps: s?.rxBps ?? 0,
      txBps: s?.txBps ?? 0,
      // The machine's own view, through the hub and direct together.
      ...this.rates(n),
      direct: this.directView(n),
      session: n.sessionId,
      createdAt: n.createdAt,
    };
  }

  private codeView(c: HubCode) {
    return { id: c.id, kind: c.kind, network: c.network, name: c.name, usesLeft: c.usesLeft, expiresAt: c.expiresAt, createdAt: c.createdAt };
  }

  sessionView(s: AssistSession) {
    const node = s.nodeId ? this.data.nodes[s.nodeId] : undefined;
    return {
      id: s.id,
      label: s.label,
      ownerName: s.ownerName,
      // "joining" until the hub has seen the guest's handshake: before that, SSH to it can't get through yet.
      state: s.state === 'connected' && node && !this.online(node) ? 'joining' : s.state,
      endedReason: s.endedReason,
      opened: !!s.claimHash,
      from: s.from,
      forwards: s.forwards,
      sshKeys: s.sshKeys.length,
      expiresAt: s.expiresAt,
      createdAt: s.createdAt,
      endedAt: s.endedAt,
      guest: node
        ? {
            node: node.id,
            address: node.address,
            os: node.os,
            hostname: node.hostname,
            online: this.online(node),
            hostKey: node.hostKey,
            knownHosts: node.hostKey ? `${node.address} ${node.hostKey}` : undefined,
            ssh: `ssh -o StrictHostKeyChecking=yes guest@${node.address}`,
          }
        : undefined,
      events: s.events,
    };
  }

  /** Everything about the account's hub network, for its owner. */
  /**
   * The account's view for GET /v1/hub, setting the account up the first time it looks
   * (its block and the default network), so a new owner sees their addresses and a
   * network to add machines to rather than an empty page.
   */
  async open(account: Account) {
    if (!this.data.accounts[account.sub] && !this.host.suspended(account.sub)) {
      await this.host.update((d) => void this.ensure(d.hub, account.sub));
    }
    return this.view(account);
  }

  view(account: Account) {
    const a = this.data.accounts[account.sub];
    const nodes = this.nodesOf(account.sub);
    return {
      endpoint: this.cfg.endpoint,
      ready: !!this.data.hubKey,
      block: a ? blockCidr(this.pool, a.block) : undefined,
      limits: { machines: this.cfg.maxNodes, assistSessions: this.cfg.maxSessions, rateKbps: this.host.uncapped(account.sub) ? 0 : this.cfg.rateKbps },
      networks: this.data.networks.filter((n) => n.sub === account.sub).map((n) => this.networkView(n, a, nodes)),
      assistSubnet: a ? subnetCidr(this.pool, a.block, ASSIST_SUBNET) : undefined,
      nodes: nodes.map((n) => this.nodeView(n)),
      rules: this.data.rules.filter((r) => r.sub === account.sub).map(({ sub: _s, ...r }) => r),
      sshKeys: a?.sshKeys ?? [],
      layout: a?.layout ?? {},
      dns: { domain: MESH_DOMAIN, also: MESH_DOMAIN_ALSO },
    };
  }

  private networkView(n: HubNetwork, a: HubAccount | undefined, nodes: HubNode[]) {
    return {
      name: n.name,
      subnet: a ? subnetCidr(this.pool, a.block, n.subnet) : undefined,
      isolated: n.isolated,
      enforce: !!n.enforce,
      description: n.description,
      machines: nodes.filter((x) => x.kind === 'device' && x.network === n.name).length,
    };
  }

  // --- owner: networks, machines, rules, keys -------------------------------------

  async putNetwork(account: Account, name: string, body: { isolated?: unknown; enforce?: unknown; description?: unknown }) {
    this.live(account);
    if (!NAME.test(name) || RESERVED_NETWORKS.has(name)) throw new HttpError(400, 'a network name is 1 to 32 lowercase letters, digits and dashes (not assist, all, any, none or hub)');
    if (body.isolated !== undefined && typeof body.isolated !== 'boolean') throw new HttpError(400, 'isolated must be true or false');
    if (body.enforce !== undefined && typeof body.enforce !== 'boolean') throw new HttpError(400, 'enforce must be true or false');
    if (body.description !== undefined && body.description !== null && (typeof body.description !== 'string' || body.description.length > 200)) throw new HttpError(400, 'description must be text up to 200 characters');
    const out = await this.host.update((d) => {
      this.ensure(d.hub, account.sub);
      let net = d.hub.networks.find((n) => n.sub === account.sub && n.name === name);
      const created = !net;
      if (!net) {
        const subnet = this.freeSubnet(d.hub, account.sub);
        if (subnet === undefined) throw new HttpError(409, `an account can have ${ASSIST_SUBNET} networks, one per subnet`, { reason: 'limit' });
        net = { sub: account.sub, name, isolated: false, subnet, createdAt: new Date().toISOString() };
        d.hub.networks.push(net);
      }
      if (typeof body.isolated === 'boolean') net.isolated = body.isolated;
      if (body.enforce === true) net.enforce = true;
      else if (body.enforce === false) delete net.enforce;
      if (body.description === null) delete net.description;
      else if (typeof body.description === 'string') net.description = body.description;
      return { created, network: this.networkView(net, d.hub.accounts[account.sub], this.nodesOf(account.sub, d.hub)) };
    });
    this.changed(account.sub);
    return out;
  }

  async deleteNetwork(account: Account, name: string): Promise<void> {
    this.live(account);
    if (name === 'default') throw new HttpError(409, 'the default network stays', { reason: 'default' });
    await this.host.update((d) => {
      const i = d.hub.networks.findIndex((n) => n.sub === account.sub && n.name === name);
      if (i < 0) throw new HttpError(404, 'no such network');
      const on = this.nodesOf(account.sub, d.hub).filter((n) => n.network === name);
      if (on.length) throw new HttpError(409, `${on.length} machine${on.length === 1 ? ' is' : 's are'} on ${name}; move ${on.length === 1 ? 'it' : 'them'} first`, { reason: 'in-use' });
      const rules = d.hub.rules.filter((r) => r.sub === account.sub && (r.from === name || r.to === name));
      if (rules.length) throw new HttpError(409, `rules use ${name} (${rules.map((r) => r.id).join(', ')}); change them first`, { reason: 'in-use' });
      const sessions = Object.values(d.hub.sessions).filter((s) => s.sub === account.sub && s.state !== 'ended' && s.from.includes(name));
      if (sessions.length) throw new HttpError(409, `assist sessions let ${name} in; end them first`, { reason: 'in-use' });
      d.hub.networks.splice(i, 1);
      for (const c of Object.values(d.hub.codes)) if (c.sub === account.sub && c.network === name) delete d.hub.codes[c.id];
    });
    this.changed(account.sub);
  }

  async patchNode(account: Account, id: string, body: { name?: unknown; network?: unknown; disabled?: unknown }) {
    this.live(account);
    const out = await this.host.update((d) => {
      const n = this.nodeNamed(account.sub, id, d.hub);
      if (n.kind !== 'device' && (body.name !== undefined || body.network !== undefined)) throw new HttpError(409, 'an assist guest belongs to its session; end the session instead', { reason: 'assist' });
      if (body.name !== undefined) {
        if (typeof body.name !== 'string' || !NAME.test(body.name)) throw new HttpError(400, 'a machine name is 1 to 32 lowercase letters, digits and dashes');
        if (this.nodesOf(account.sub, d.hub).some((x) => x.name === body.name && x.id !== n.id)) throw new HttpError(409, `another machine is named ${body.name}`, { reason: 'taken' });
        const before = `node:${n.name}`;
        n.name = body.name;
        // Rules follow the machine, not the old name.
        for (const r of d.hub.rules) if (r.sub === account.sub) {
          if (r.from === before) r.from = `node:${n.name}`;
          if (r.to === before) r.to = `node:${n.name}`;
        }
        for (const s of Object.values(d.hub.sessions)) if (s.sub === account.sub) s.from = s.from.map((f) => (f === before ? `node:${n.name}` : f));
      }
      if (body.network !== undefined && body.network !== n.network) {
        if (typeof body.network !== 'string' || !d.hub.networks.some((x) => x.sub === account.sub && x.name === body.network)) throw new HttpError(400, 'no such network on this account');
        // A new network is a new subnet: the machine takes an address there, and picks it up at its next poll.
        const address = this.addressFor(d.hub, { sub: n.sub, kind: n.kind, network: body.network });
        n.network = body.network;
        n.address = address;
      }
      if (body.disabled !== undefined) {
        if (typeof body.disabled !== 'boolean') throw new HttpError(400, 'disabled must be true or false');
        n.disabled = body.disabled;
      }
      return n;
    });
    this.changed(account.sub);
    return this.nodeView(out);
  }

  async removeNode(account: Account, id: string): Promise<void> {
    await this.host.update((d) => {
      const n = this.nodeNamed(account.sub, id, d.hub);
      this.dropNode(d.hub, n);
      if (n.sessionId) this.endIn(d.hub, n.sessionId, 'ended');
    });
    this.changed(account.sub);
  }

  /** Removes a machine and every rule that names it, so a later machine with the same name gets none of its access. */
  private dropNode(d: HubData, n: HubNode): void {
    delete d.nodes[n.id];
    const sel = `node:${n.name}`;
    d.rules = d.rules.filter((r) => !(r.sub === n.sub && (r.from === sel || r.to === sel)));
    for (const s of Object.values(d.sessions)) if (s.sub === n.sub) s.from = s.from.filter((f) => f !== sel);
    this.dropped.add(n.id);
  }

  async putRules(account: Account, rules: unknown) {
    this.live(account);
    if (!Array.isArray(rules) || rules.length > 500) throw new HttpError(400, 'rules must be a list of up to 500 rules');
    const out = await this.host.update((d) => {
      this.ensure(d.hub, account.sub);
      const clean = rules.map((r, i) => this.cleanRule(d.hub, account.sub, r as Record<string, unknown>, i));
      const now = new Date().toISOString();
      d.hub.rules = [...d.hub.rules.filter((r) => r.sub !== account.sub), ...clean.map((r) => ({ id: randomId('r'), sub: account.sub, ...r, createdAt: now }))];
      return d.hub.rules.filter((r) => r.sub === account.sub).map(({ sub: _s, ...r }) => r);
    });
    this.changed(account.sub);
    return out;
  }

  async addRule(account: Account, body: Record<string, unknown>) {
    this.live(account);
    const out = await this.host.update((d) => {
      this.ensure(d.hub, account.sub);
      if (d.hub.rules.filter((r) => r.sub === account.sub).length >= 500) throw new HttpError(409, 'an account can have 500 rules', { reason: 'limit' });
      const r: HubRule = { id: randomId('r'), sub: account.sub, ...this.cleanRule(d.hub, account.sub, body), createdAt: new Date().toISOString() };
      d.hub.rules.push(r);
      const { sub: _s, ...view } = r;
      return view;
    });
    this.changed(account.sub);
    return out;
  }

  async deleteRule(account: Account, id: string): Promise<void> {
    await this.host.update((d) => {
      const before = d.hub.rules.length;
      d.hub.rules = d.hub.rules.filter((r) => !(r.sub === account.sub && r.id === id));
      if (d.hub.rules.length === before) throw new HttpError(404, 'no such rule');
    });
    this.changed(account.sub);
  }

  /** Where things sit on the web UI's map. Replaces the whole layout; entries for things that are gone are dropped. */
  async putLayout(account: Account, positions: unknown): Promise<Record<string, { x: number; y: number }>> {
    this.live(account);
    if (typeof positions !== 'object' || positions === null || Array.isArray(positions)) throw new HttpError(400, 'positions must be an object of "net:<name>" or "node:<id>" to {x, y}');
    const entries = Object.entries(positions as Record<string, unknown>);
    if (entries.length > 300) throw new HttpError(400, 'positions can hold 300 entries');
    const clean: Record<string, { x: number; y: number }> = {};
    for (const [k, v] of entries) {
      const p = v as { x?: unknown; y?: unknown };
      if (!/^(?:hub|assist|(?:net|node):[a-z0-9-]{1,40})$/.test(k)) throw new HttpError(400, `positions: "${k}" is not hub, assist, net:<name> or node:<id>`);
      if (typeof p?.x !== 'number' || typeof p?.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 1e5 || Math.abs(p.y) > 1e5) throw new HttpError(400, `positions["${k}"] must be {x, y} numbers`);
      clean[k] = { x: Math.round(p.x), y: Math.round(p.y) };
    }
    return this.host.update((d) => {
      const a = this.ensure(d.hub, account.sub);
      const nets = new Set(d.hub.networks.filter((n) => n.sub === account.sub).map((n) => `net:${n.name}`));
      const nodes = new Set(this.nodesOf(account.sub, d.hub).map((n) => `node:${n.id}`));
      a.layout = Object.fromEntries(Object.entries(clean).filter(([k]) => k === 'hub' || k === 'assist' || nets.has(k) || nodes.has(k)));
      return a.layout;
    });
  }

  async putSshKeys(account: Account, keys: unknown): Promise<string[]> {
    this.live(account);
    const clean = this.checkSshKeys(keys, 'keys');
    return this.host.update((d) => {
      const a = this.ensure(d.hub, account.sub);
      a.sshKeys = clean;
      return clean;
    });
  }

  // --- owner: join codes ------------------------------------------------------------

  commands(code: string) {
    const u = this.cfg.publicUrl;
    return {
      unix: `curl -fsSL ${u}/j/${code} | sudo sh`,
      join: `shebang-mesh join ${code} --server ${u}`,
      container: `shebang-mesh up --code ${code} --server ${u} --state /var/lib/shebang-mesh`,
    };
  }

  async createCode(account: Account, body: { network?: unknown; name?: unknown; uses?: unknown; ttlMinutes?: unknown }) {
    this.live(account);
    const network = body.network === undefined ? 'default' : body.network;
    if (typeof network !== 'string') throw new HttpError(400, 'network must be a network name');
    if (body.name !== undefined && (typeof body.name !== 'string' || !NAME.test(body.name))) throw new HttpError(400, 'a machine name is 1 to 32 lowercase letters, digits and dashes');
    const uses = body.uses === undefined ? 1 : body.uses;
    if (!Number.isInteger(uses) || (uses as number) < 1 || (uses as number) > 1000) throw new HttpError(400, 'uses must be a whole number from 1 to 1000');
    if (body.name !== undefined && uses !== 1) throw new HttpError(400, 'a code that names its machine can be used once');
    const ttl = body.ttlMinutes === undefined ? 60 : body.ttlMinutes;
    if (!Number.isInteger(ttl) || (ttl as number) < 1 || (ttl as number) > 30 * 24 * 60) throw new HttpError(400, 'ttlMinutes must be a whole number from 1 to 43200 (30 days)');
    const code = newCode();
    const c = await this.host.update((d) => {
      this.ensure(d.hub, account.sub);
      if (!d.hub.networks.some((n) => n.sub === account.sub && n.name === network)) throw new HttpError(400, `no network named ${network} on this account`);
      const live = Object.values(d.hub.codes).filter((x) => x.sub === account.sub && x.kind === 'device').length;
      if (live >= 100) throw new HttpError(409, 'an account can have 100 join codes waiting; delete some first', { reason: 'limit' });
      const c: HubCode = {
        id: randomId('c'),
        sub: account.sub,
        hash: hashCode(code),
        kind: 'device',
        network,
        ...(body.name ? { name: body.name as string } : {}),
        usesLeft: uses as number,
        expiresAt: new Date(Date.now() + (ttl as number) * 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      };
      d.hub.codes[c.id] = c;
      return c;
    });
    return { ...this.codeView(c), code, commands: this.commands(code) };
  }

  codes(account: Account) {
    return Object.values(this.data.codes).filter((c) => c.sub === account.sub && c.kind === 'device').map((c) => this.codeView(c));
  }

  async deleteCode(account: Account, id: string): Promise<void> {
    await this.host.update((d) => {
      const c = d.hub.codes[id];
      if (!c || c.sub !== account.sub || c.kind !== 'device') throw new HttpError(404, 'no such code');
      delete d.hub.codes[id];
    });
  }

  // --- owner: assist sessions -----------------------------------------------------

  async createSession(account: Account, body: Record<string, unknown>) {
    this.live(account);
    if (body.label !== undefined && (typeof body.label !== 'string' || body.label.length > 80)) throw new HttpError(400, 'label must be text up to 80 characters');
    if (body.ownerName !== undefined && (typeof body.ownerName !== 'string' || !body.ownerName.trim() || body.ownerName.length > 60)) throw new HttpError(400, 'ownerName must be text up to 60 characters');
    const ttl = body.ttlMinutes === undefined ? 120 : body.ttlMinutes;
    if (!Number.isInteger(ttl) || (ttl as number) < 5 || (ttl as number) > 1440) throw new HttpError(400, 'ttlMinutes must be a whole number from 5 to 1440 (a day)');
    const from = body.from === undefined ? ['*'] : body.from;
    if (!Array.isArray(from) || !from.length || from.length > 20) throw new HttpError(400, 'from must be a list of 1 to 20 selectors: network names, node:<name> or *');
    const forwards = body.forwards === undefined ? [] : body.forwards;
    if (!Array.isArray(forwards) || forwards.length > 10) throw new HttpError(400, 'forwards must be a list of up to 10 {port, name}');
    const cleanForwards = forwards.map((f, i) => {
      const port = (f as { port?: unknown })?.port;
      const name = (f as { name?: unknown })?.name ?? `port ${port}`;
      if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) throw new HttpError(400, `forwards[${i}].port must be a port from 1 to 65535`);
      if (typeof name !== 'string' || name.length > 40) throw new HttpError(400, `forwards[${i}].name must be text up to 40 characters`);
      return { port: port as number, name };
    });
    const pageToken = randomBytes(24).toString('base64url');
    const code = newCode();
    const s = await this.host.update((d) => {
      const a = this.ensure(d.hub, account.sub);
      for (const [i, sel] of (from as unknown[]).entries()) this.checkSelector(d.hub, account.sub, sel as string, `from[${i}]`);
      const keys = body.sshKeys === undefined ? a.sshKeys : this.checkSshKeys(body.sshKeys, 'sshKeys');
      if (!keys.length) throw new HttpError(400, 'give sshKeys (the public keys helpers connect with), or set the account\'s default keys with PUT /v1/hub/ssh-keys');
      const open = Object.values(d.hub.sessions).filter((x) => x.sub === account.sub && x.state !== 'ended').length;
      if (open >= this.cfg.maxSessions) throw new HttpError(409, `an account can have ${this.cfg.maxSessions} assist sessions open at once; end one first`, { reason: 'limit' });
      const now = new Date();
      const expiresAt = new Date(now.getTime() + (ttl as number) * 60_000).toISOString();
      const id = randomId('s');
      const c: HubCode = { id: randomId('c'), sub: account.sub, hash: hashCode(code), kind: 'assist', usesLeft: 1, expiresAt, sessionId: id, createdAt: now.toISOString() };
      d.hub.codes[c.id] = c;
      const s: AssistSession = {
        id,
        sub: account.sub,
        ...(body.label ? { label: body.label as string } : {}),
        ownerName: ((body.ownerName as string | undefined) ?? this.host.ownerName(account.sub) ?? 'a shebang user').trim(),
        pageHash: hashKey('page:' + pageToken),
        codeId: c.id,
        state: 'waiting',
        from: from as string[],
        sshKeys: keys,
        forwards: cleanForwards,
        expiresAt,
        createdAt: now.toISOString(),
        events: [{ at: now.toISOString(), type: 'created' }],
      };
      d.hub.sessions[id] = s;
      return s;
    });
    return { session: this.sessionView(s), link: `${this.cfg.publicUrl}/assist/${pageToken}` };
  }

  sessions(account: Account) {
    return Object.values(this.data.sessions).filter((s) => s.sub === account.sub).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((s) => this.sessionView(s));
  }

  session(account: Account, id: string) {
    const s = this.data.sessions[id];
    if (!s || s.sub !== account.sub) throw new HttpError(404, 'no such assist session');
    return this.sessionView(s);
  }

  async endSession(account: Account, id: string) {
    await this.host.update((d) => {
      const s = d.hub.sessions[id];
      if (!s || s.sub !== account.sub) throw new HttpError(404, 'no such assist session');
      this.endIn(d.hub, id, 'ended');
    });
    this.changed(account.sub);
    return this.session(account, id);
  }

  /** Ends a session inside an update: its code and guest machine go at once. */
  private endIn(d: HubData, id: string, reason: NonNullable<AssistSession['endedReason']>): void {
    const s = d.sessions[id];
    if (!s || s.state === 'ended') return;
    s.state = 'ended';
    s.endedReason = reason;
    s.endedAt = new Date().toISOString();
    s.events.push({ at: s.endedAt, type: 'ended', detail: reason });
    delete d.codes[s.codeId];
    if (s.nodeId && d.nodes[s.nodeId]) this.dropNode(d, d.nodes[s.nodeId]!);
  }

  // --- the assist page --------------------------------------------------------------

  private sessionByPage(token: string): AssistSession {
    const h = hashKey('page:' + token);
    const s = Object.values(this.data.sessions).find((x) => x.pageHash === h);
    if (!s) throw new HttpError(404, 'this assist link is unknown');
    return s;
  }

  /**
   * What the guest's page shows. The first browser to open it claims it
   * (claimNew is the cookie to set) and only that browser is shown the code;
   * anyone with the link can still see the state and press E-Stop.
   */
  async openPage(token: string, claim: string | undefined) {
    let s = this.sessionByPage(token);
    let claimNew: string | undefined;
    if (!s.claimHash && s.state !== 'ended') {
      claimNew = randomBytes(24).toString('base64url');
      const h = hashKey('claim:' + claimNew);
      s = await this.host.update((d) => {
        const x = d.hub.sessions[s.id]!;
        if (!x.claimHash) {
          x.claimHash = h;
          x.events.push({ at: new Date().toISOString(), type: 'opened' });
        }
        return x;
      });
      if (s.claimHash !== h) claimNew = undefined;
    }
    const mine = !!claimNew || (!!claim && !!s.claimHash && hashKey('claim:' + claim) === s.claimHash);
    return { session: s, mine, claimNew };
  }

  /** The command's code, which only the claiming browser sees: kept by the page in memory, never stored in plain. */
  pageStatus(token: string) {
    const s = this.sessionByPage(token);
    const node = s.nodeId ? this.data.nodes[s.nodeId] : undefined;
    return {
      state: s.state,
      endedReason: s.endedReason,
      expiresAt: s.expiresAt,
      online: node ? this.online(node) : false,
      events: s.events.filter((e) => e.type !== 'created').slice(-20),
    };
  }

  /** E-Stop: ends the session at the hub, whatever the guest's machine does. */
  async stopByPage(token: string): Promise<void> {
    const s = this.sessionByPage(token);
    await this.host.update((d) => this.endIn(d.hub, s.id, 'stopped'));
    this.changed(s.sub);
  }

  /**
   * The code the page shows its claiming browser. Codes are stored hashed, so
   * the page's code is made again on each claimed view while the session waits:
   * a new code replaces the old one, which stops working.
   */
  async pageCode(token: string): Promise<string | undefined> {
    const s = this.sessionByPage(token);
    if (s.state !== 'waiting') return undefined;
    const code = newCode();
    await this.host.update((d) => {
      const c = d.hub.codes[s.codeId];
      if (c) c.hash = hashCode(code);
    });
    return code;
  }

  // --- machines: join, config, leave --------------------------------------------------

  /** Whether a code can still be used, for the scripts behind the commands. Wrong codes count towards the address's limit. */
  codeUsable(code: string, kind: HubCode['kind'], ip: string): boolean {
    if (this.limited(ip)) return false;
    const h = hashCode(code);
    const c = Object.values(this.data.codes).find((x) => x.hash === h && x.kind === kind && x.usesLeft > 0 && Date.parse(x.expiresAt) > Date.now());
    this.rateLimit(ip, !!c);
    return !!c && !this.host.suspended(c.sub);
  }

  async join(body: Record<string, unknown>, ip: string) {
    if (this.limited(ip)) throw new HttpError(429, 'too many wrong codes from this address; wait ten minutes');
    if (!this.data.hubKey) throw new HttpError(503, 'the mesh hub is starting; try again in a minute');
    const code = typeof body.code === 'string' ? normalizeCode(body.code) : '';
    const publicKey = body.publicKey;
    if (typeof publicKey !== 'string' || !WG_KEY.test(publicKey)) throw new HttpError(400, 'publicKey must be a WireGuard public key');
    const hostname = typeof body.hostname === 'string' ? body.hostname.slice(0, 64) : undefined;
    const os = typeof body.os === 'string' ? body.os.slice(0, 32) : undefined;
    const hostKey = typeof body.hostKey === 'string' ? body.hostKey.trim() : undefined;
    const h = hashCode(code);
    const found = Object.values(this.data.codes).find((c) => c.hash === h && Date.parse(c.expiresAt) > Date.now() && c.usesLeft > 0);
    this.rateLimit(ip, !!found);
    if (!found) throw new HttpError(404, 'this code is unknown, used up or expired');
    if (this.host.suspended(found.sub)) throw new HttpError(403, 'this shebang account is suspended from shebang services');
    if (found.kind === 'assist' && (!hostKey || !SSH_KEY.test(hostKey))) throw new HttpError(400, 'an assist guest must send the host key of its SSH server');
    const token = NODE_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const node = await this.host.update((d) => {
      const c = d.hub.codes[found.id];
      if (!c || c.hash !== h || c.usesLeft < 1) throw new HttpError(404, 'this code is unknown, used up or expired');
      if (Object.values(d.hub.nodes).some((n) => n.publicKey === publicKey)) throw new HttpError(409, 'a machine with this key is already on the hub', { reason: 'key' });
      this.ensure(d.hub, c.sub);
      const mine = this.nodesOf(c.sub, d.hub);
      if (c.kind === 'device' && mine.filter((n) => n.kind === 'device').length >= this.cfg.maxNodes) throw new HttpError(409, `an account can have ${this.cfg.maxNodes} machines on the hub`, { reason: 'limit' });
      const address = this.addressFor(d.hub, { sub: c.sub, kind: c.kind, network: c.kind === 'device' ? (c.network ?? 'default') : '' });
      const s = c.sessionId ? d.hub.sessions[c.sessionId] : undefined;
      if (c.kind === 'assist' && (!s || s.state !== 'waiting')) throw new HttpError(410, 'this assist session has ended');
      const now = new Date().toISOString();
      const n: HubNode = {
        id: randomId('n'),
        sub: c.sub,
        name: c.kind === 'assist' ? this.uniqueName(d.hub, c.sub, `guest-${s!.id.slice(1, 7)}`) : this.uniqueName(d.hub, c.sub, c.name ?? sanitizeName(hostname)),
        kind: c.kind,
        network: c.kind === 'device' ? (c.network ?? 'default') : '',
        address,
        publicKey,
        tokenHash: hashKey(token),
        ...(hostname ? { hostname } : {}),
        ...(os ? { os } : {}),
        disabled: false,
        ...(s ? { sessionId: s.id, hostKey } : {}),
        createdAt: now,
      };
      d.hub.nodes[n.id] = n;
      c.usesLeft--;
      if (c.usesLeft <= 0) delete d.hub.codes[c.id];
      if (s) {
        s.nodeId = n.id;
        s.state = 'connected';
        s.events.push({ at: now, type: 'connected', detail: [os, hostname].filter(Boolean).join(', ') || undefined });
      }
      return n;
    });
    this.seen.set(node.id, Date.now());
    this.changed(node.sub);
    return { token, ...this.nodeConfig(node) };
  }

  nodeByToken(token: string | undefined): HubNode {
    if (!token?.startsWith(NODE_TOKEN_PREFIX)) throw new HttpError(401, 'send Authorization: Bearer <machine token>');
    const h = hashKey(token);
    const n = Object.values(this.data.nodes).find((x) => x.tokenHash === h);
    if (!n) throw new HttpError(410, 'this machine is no longer on the mesh hub', { reason: 'removed' });
    return n;
  }

  /** What a machine needs to bring its tunnel up, and (for a guest) its session. */
  nodeConfig(n: HubNode) {
    const a = this.data.accounts[n.sub]!;
    const s = n.sessionId ? this.data.sessions[n.sessionId] : undefined;
    const suspended = this.host.suspended(n.sub);
    return {
      node: { id: n.id, name: n.name, kind: n.kind, network: n.network || undefined, address: n.address, disabled: n.disabled || suspended },
      hub: { publicKey: this.data.hubKey, endpoint: this.cfg.endpoint, address: hubAddress(this.pool), allowedIps: [blockCidr(this.pool, a.block), `${hubAddress(this.pool)}/32`] },
      mtu: 1420,
      keepalive: 25,
      pollSeconds: n.kind === 'assist' ? 2 : 30,
      ...(n.kind === 'device' ? { ...this.directConfig(n), dns: this.dnsConfig(n.sub, n) } : {}),
      ...(s
        ? {
            assist: {
              session: s.id,
              state: s.state,
              ownerName: s.ownerName,
              label: s.label,
              sshKeys: s.sshKeys,
              forwards: s.forwards,
              expiresAt: s.expiresAt,
            },
          }
        : {}),
    };
  }

  /**
   * The account's machines by name, for each machine to answer itself, and for
   * a machine in a project its siblings by part name too (`db` as well as
   * `db-home`). A part name that is also a machine's name, or that two
   * machines in the project share, is left out: it would point at the wrong
   * one. Assist guests have no name here.
   */
  private dnsConfig(sub: string, n?: HubNode) {
    const devices = this.nodesOf(sub).filter((x) => x.kind === 'device');
    const records = devices.map((x) => ({ name: x.name, address: x.address }));
    if (n?.project) {
      const machines = new Set(devices.map((x) => x.name));
      for (const [part, ms] of this.partsOf(devices, n.project.name)) {
        if (ms.length === 1 && !machines.has(part)) records.push({ name: part, address: ms[0]!.address });
      }
    }
    records.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { domain: MESH_DOMAIN, also: MESH_DOMAIN_ALSO, records };
  }

  /** A project's machines among `nodes`, by part name. */
  private partsOf(nodes: HubNode[], project: string): Map<string, HubNode[]> {
    const parts = new Map<string, HubNode[]>();
    for (const x of nodes) {
      if (x.kind !== 'device' || x.project?.name !== project || x.project.role === 'gateway') continue;
      parts.set(x.project.part, [...(parts.get(x.project.part) ?? []), x]);
    }
    return parts;
  }

  /**
   * A machine says which project it is a part of, by its own token: {name,
   * part, place?}, or {name: null} for none. Its siblings reach it by part name
   * from their next config.
   */
  async setProject(n: HubNode, body: Record<string, unknown>) {
    if (n.kind !== 'device') throw new HttpError(409, 'only a machine joined for good is part of a project');
    let next: HubProject | undefined;
    if (body.name !== null && body.name !== undefined && body.name !== '') {
      const { name, part, place, role } = body;
      if (typeof name !== 'string' || !PROJECT.test(name)) throw new HttpError(400, 'name: a project name, lowercase letters, digits and -, up to 32 characters');
      if (typeof part !== 'string' || !LABEL.test(part)) throw new HttpError(400, 'part: the name its siblings use, one DNS label (lowercase letters, digits and -)');
      if (place !== undefined && (typeof place !== 'string' || place.length > 63 || /[\u0000-\u001f]/.test(place))) throw new HttpError(400, 'place: where it runs, up to 63 characters');
      if (role !== undefined && role !== null && role !== 'gateway') throw new HttpError(400, 'role: gateway, or none for a part');
      next = { name, part, ...(place ? { place } : {}), ...(role === 'gateway' ? { role } : {}) };
    }
    const same = JSON.stringify(n.project ?? null) === JSON.stringify(next ?? null);
    if (!same) {
      await this.host.update((d) => {
        const cur = d.hub.nodes[n.id];
        if (!cur) throw new HttpError(410, 'this machine is no longer on the mesh hub', { reason: 'removed' });
        if (next) cur.project = next;
        else delete cur.project;
      });
      this.changed(n.sub);
    }
    return this.projectOf(this.data.nodes[n.id] ?? n);
  }

  /**
   * The parts of a machine's project, wherever each runs: {project, parts:
   * [{part, place, machine, address, online, lastHandshakeAt}], clashes}, where
   * clashes lists part names two machines share (neither is reachable by it).
   */
  projectOf(n: HubNode) {
    if (!n.project) return { project: null, parts: [], clashes: [] };
    const parts = this.partsOf(this.nodesOf(n.sub), n.project.name);
    const out = [...parts.values()].flat().map((x) => {
      const s = this.stats.get(x.publicKey);
      return {
        part: x.project!.part,
        ...(x.project!.place ? { place: x.project!.place } : {}),
        machine: x.name,
        address: x.address,
        online: !x.disabled && this.online(x),
        ...(s?.lastHandshake ? { lastHandshakeAt: new Date(s.lastHandshake * 1000).toISOString() } : {}),
        self: x.id === n.id,
      };
    });
    out.sort((a, b) => (a.part < b.part ? -1 : a.part > b.part ? 1 : a.machine < b.machine ? -1 : 1));
    const sh = this.data.shares?.[shareKey(n.sub, n.project.name)];
    const share = sh ? (({ home, machine, online, stale }) => ({ ...(home ? { home } : {}), machine, online, stale }))(this.shareView(sh)) : undefined;
    return { project: n.project.name, parts: out, clashes: [...parts].filter(([, ms]) => ms.length > 1).map(([p]) => p).sort(), ...(share ? { share } : {}) };
  }

  /** A share as the project's machines see it: its store's machine by name, whether the head hears from it, gone (stale). */
  private shareView(sh: HubShare) {
    const m = this.data.nodes[sh.machine];
    return {
      project: sh.project,
      ...(sh.home ? { home: sh.home } : {}),
      machine: m?.name ?? null,
      ...(m ? { address: m.address } : {}),
      online: !!m && !m.disabled && this.online(m),
      stale: !m,
      bucket: sh.bucket,
      region: sh.region,
      accessKeyId: sh.accessKeyId,
      secretAccessKey: sh.secretAccessKey,
      createdAt: sh.createdAt,
    };
  }

  private inProject(n: HubNode): HubProject {
    if (n.kind !== 'device' || !n.project) throw new HttpError(409, 'only a machine in a project reads its shared files: say its project first (PUT /hub/v1/node/project)', { reason: 'no-project' });
    return n.project;
  }

  /** The share of a machine's project, key and all, or null: only for machines in the project. */
  shareOf(n: HubNode) {
    const p = this.inProject(n);
    const sh = this.data.shares?.[shareKey(n.sub, p.name)];
    return { share: sh ? this.shareView(sh) : null };
  }

  /**
   * A machine in a project claims its share: {bucket, region, accessKeyId,
   * secretAccessKey}. It becomes the store the project's files live on. The
   * first claim wins; the same machine may claim again (a new key). A share
   * whose store has left the head is taken over only from the same home (its
   * store joined again); another instance gets 409 until it is deleted.
   */
  async claimShare(n: HubNode, body: Record<string, unknown>) {
    const p = this.inProject(n);
    if (p.role === 'gateway') throw new HttpError(409, 'a gateway can\'t hold a project\'s files');
    const { bucket, region, accessKeyId, secretAccessKey } = body;
    if (typeof bucket !== 'string' || !BUCKET.test(bucket)) throw new HttpError(400, 'bucket: an S3 bucket name, lowercase letters, digits and -');
    if (typeof region !== 'string' || !/^[a-z0-9-]{1,32}$/.test(region)) throw new HttpError(400, 'region: lowercase letters, digits and -');
    if (typeof accessKeyId !== 'string' || !/^[A-Za-z0-9]{8,64}$/.test(accessKeyId)) throw new HttpError(400, 'accessKeyId: 8 to 64 letters and digits');
    if (typeof secretAccessKey !== 'string' || !/^[A-Za-z0-9/+=]{16,128}$/.test(secretAccessKey)) throw new HttpError(400, 'secretAccessKey: 16 to 128 characters of base64 or hex');
    const key = shareKey(n.sub, p.name);
    await this.host.update((d) => {
      if (!d.hub.nodes[n.id]) throw new HttpError(410, 'this machine is no longer on the mesh hub', { reason: 'removed' });
      const have = d.hub.shares?.[key];
      if (have && have.machine !== n.id) {
        const holder = d.hub.nodes[have.machine];
        if (holder || (have.home ?? '') !== (p.place ?? '')) {
          throw new HttpError(409, holder ? `${p.name}'s files already live on ${have.home ?? holder.name}` : `${p.name}'s files were kept on ${have.home ?? 'another instance'}, whose store has left the mesh: delete the share to start over here`, {
            reason: holder ? 'taken' : 'stale',
            ...(have.home ? { home: have.home } : {}),
          });
        }
      }
      d.hub.shares ??= {};
      d.hub.shares[key] = { sub: n.sub, project: p.name, machine: n.id, ...(p.place ? { home: p.place } : {}), bucket, region, accessKeyId, secretAccessKey, createdAt: have?.createdAt ?? new Date().toISOString() };
    });
    this.changed(n.sub);
    return this.shareOf(this.data.nodes[n.id] ?? n);
  }

  /** Forgets the share: by its store, or by any part once the store has left the head. The files stay on the store. */
  async dropShare(n: HubNode) {
    const p = this.inProject(n);
    const key = shareKey(n.sub, p.name);
    const sh = this.data.shares?.[key];
    if (!sh) return { deleted: false };
    if (sh.machine !== n.id && (p.role === 'gateway' || this.data.nodes[sh.machine])) throw new HttpError(409, `only ${p.name}'s store forgets its share while it is on the mesh`, { reason: 'not-store' });
    await this.host.update((d) => {
      delete d.hub.shares?.[key];
    });
    this.changed(n.sub);
    return { deleted: true };
  }

  /** A machine's config, waiting up to `waitMs` for it to change from `etag`. */
  async pollConfig(n: HubNode, etag: string | undefined, waitMs: number, caps?: string) {
    this.seen.set(n.id, Date.now());
    if (caps !== undefined) this.setCaps(n, caps);
    const tag = () => hashKey(JSON.stringify(this.nodeConfig(n))).slice(0, 16);
    if (etag && etag === tag() && waitMs > 0) {
      await this.waiters.wait(n.id, waitMs);
      this.seen.set(n.id, Date.now());
    }
    const cur = this.data.nodes[n.id];
    if (!cur) throw new HttpError(410, 'this machine is no longer on the mesh hub', { reason: 'removed' });
    return { etag: tag(), ...this.nodeConfig(cur) };
  }

  /** The machine leaves on its own (shebang-mesh leave, or a guest pressing Ctrl+C). */
  async leave(n: HubNode): Promise<void> {
    await this.host.update((d) => {
      const cur = d.hub.nodes[n.id];
      if (!cur) return;
      if (cur.sessionId) this.endIn(d.hub, cur.sessionId, 'left');
      else this.dropNode(d.hub, cur);
    });
    this.changed(n.sub);
  }

  /** A guest tells its session who connected to its SSH server, so the page can show it. */
  async guestEvent(n: HubNode, body: Record<string, unknown>): Promise<void> {
    if (!n.sessionId) throw new HttpError(409, 'only an assist guest reports events');
    const type = body.type;
    if (type !== 'ssh-open' && type !== 'ssh-close') throw new HttpError(400, 'type must be ssh-open or ssh-close');
    const detail = typeof body.detail === 'string' ? body.detail.slice(0, 200) : undefined;
    await this.host.update((d) => {
      const s = d.hub.sessions[n.sessionId!];
      if (!s || s.state === 'ended') return;
      s.events.push({ at: new Date().toISOString(), type, ...(detail ? { detail } : {}) });
      if (s.events.length > 200) s.events.splice(1, s.events.length - 200);
    });
  }

  // --- direct paths -------------------------------------------------------------------
  //
  // Machines connect straight to each other where they can, and the hub carries
  // only what can't go direct. A pair goes direct when both machines' shebang-mesh
  // can (it holds direct peers and filters what comes in over them), neither is a
  // guest or switched off, neither's network enforces rules at the hub, and the
  // rules let either reach the other. Services hands each machine its direct peers
  // with where to find them: the address the hub sees it at, and its LAN
  // addresses when the two share a public address. The machines punch through
  // their NATs, and each falls back to the hub on its own while a direct path
  // doesn't work. Over a direct path the receiving machine enforces the rules,
  // with the same allowances the hub uses.

  private setCaps(n: HubNode, caps: string): void {
    const next = new Set(caps.split(',').map((c) => c.trim()).filter((c) => /^[a-z-]{1,20}$/.test(c)).slice(0, 10));
    const prev = this.caps.get(n.id);
    if (prev && prev.size === next.size && [...next].every((c) => prev.has(c))) return;
    this.caps.set(n.id, next);
    this.refreshDirect(n.sub);
  }

  /** Why a machine's traffic goes through the hub, or undefined when it may go direct. */
  private relayReason(n: HubNode, d: HubData = this.data): RelayReason | undefined {
    if (n.kind !== 'device') return 'guest';
    if (n.disabled || this.host.suspended(n.sub)) return 'off';
    if (d.networks.find((x) => x.sub === n.sub && x.name === n.network)?.enforce) return 'enforced';
    if (!this.caps.get(n.id)?.has('direct')) return 'client';
    return undefined;
  }

  private allowancesOf(sub: string, d: HubData = this.data): Allowance[] {
    return allowances(sub, d, this.nodesOf(sub, d).filter((n) => !n.disabled));
  }

  /** The machine's fresh report, if it sent one lately. */
  private reportOf(id: string): NodeReport | undefined {
    const r = this.reports.get(id);
    return r && Date.now() - r.at < REPORT_FRESH_MS ? r : undefined;
  }

  /** What a device needs for direct paths: its own filter, and the peers it may reach directly. */
  private directConfig(n: HubNode) {
    const allow = this.allowancesOf(n.sub);
    const filter = { address: n.address, hub: hubAddress(this.pool), inbound: n.disabled ? [] : inboundFor(n.address, allow) };
    const reason = this.relayReason(n);
    if (reason) return { filter, direct: { reason, peers: [] } };
    const mine = hostOf(this.stats.get(n.publicKey)?.endpoint);
    const peers = this.nodesOf(n.sub)
      .filter((m) => m.id !== n.id && !this.relayReason(m) && this.online(m) && V4_ENDPOINT.test(this.stats.get(m.publicKey)?.endpoint ?? '') && mayTalk(allow, n.address, m.address))
      .sort((a, b) => a.address.localeCompare(b.address))
      .map((m) => {
        const endpoint = this.stats.get(m.publicKey)!.endpoint!;
        const r = this.reportOf(m.id);
        // Behind the same public address, the LAN is the way: many routers won't send a machine's packets back in to its neighbour.
        const lan = mine && hostOf(endpoint) === mine && r?.listenPort ? r.lan.slice(0, 3).map((ip) => `${ip}:${r.listenPort}`) : [];
        return { id: m.id, name: m.name, publicKey: m.publicKey, address: m.address, endpoints: [...lan, endpoint] };
      });
    return { filter, direct: { keepalive: DIRECT_KEEPALIVE, peers } };
  }

  /**
   * Direct peers depend on things outside the stored data (who can go direct, who is
   * online, where each machine is): when any of them changes for a machine, its
   * account's machines are woken to fetch their config again.
   */
  private refreshDirect(only?: string): void {
    const subs = new Set<string>();
    const ids = new Set<string>();
    for (const n of Object.values(this.data.nodes)) {
      if (n.kind !== 'device') continue;
      ids.add(n.id);
      if (only && n.sub !== only) continue;
      const r = this.reportOf(n.id);
      const sig = [this.relayReason(n) ?? '', this.online(n) ? 1 : 0, this.stats.get(n.publicKey)?.endpoint ?? '', r?.listenPort ?? '', r?.lan.join(',') ?? ''].join('|');
      if (this.directSig.get(n.id) === sig) continue;
      this.directSig.set(n.id, sig);
      subs.add(n.sub);
    }
    for (const id of this.directSig.keys()) if (!ids.has(id)) this.directSig.delete(id);
    for (const id of this.reports.keys()) if (!ids.has(id)) this.reports.delete(id);
    for (const id of this.caps.keys()) if (!this.data.nodes[id]) this.caps.delete(id);
    for (const n of Object.values(this.data.nodes)) if (subs.has(n.sub)) this.waiters.wake(n.id);
  }

  /** A machine's report: where it listens, its LAN addresses, its direct peers and what its own filter stopped. */
  nodeReport(n: HubNode, body: Record<string, unknown>): { ok: true } {
    if (n.kind !== 'device') throw new HttpError(409, 'only a machine that joined for good reports');
    this.seen.set(n.id, Date.now());
    const at = Date.now();
    const prev = this.reports.get(n.id);
    // A machine reports every 5 s; anything much faster is ignored rather than allowed to wake its account over and over.
    if (prev && at - prev.at < REPORT_MIN_MS) return { ok: true };
    const listenPort = Number.isInteger(body.listenPort) && (body.listenPort as number) > 0 && (body.listenPort as number) < 65536 ? (body.listenPort as number) : undefined;
    const lan = Array.isArray(body.lan) ? [...new Set(body.lan.filter((x): x is string => typeof x === 'string' && PRIVATE_V4.test(x)))].slice(0, 8) : [];
    const byKey = new Map(this.nodesOf(n.sub).map((m) => [m.publicKey, m]));
    const dt = prev ? (at - prev.at) / 1000 : 0;
    const peers = new Map<string, DirectPeer>();
    for (const p of Array.isArray(body.peers) ? (body.peers as Record<string, unknown>[]).slice(0, 500) : []) {
      const m = typeof p?.publicKey === 'string' ? byKey.get(p.publicKey) : undefined;
      if (!m || m.id === n.id) continue;
      const state = p.state === 'direct' || p.state === 'trying' || p.state === 'failed' ? p.state : 'failed';
      const rx = Math.max(0, Math.trunc(Number(p.rx) || 0));
      const tx = Math.max(0, Math.trunc(Number(p.tx) || 0));
      const before = prev?.peers.get(m.id);
      const idle = Math.round(DIRECT_IDLE_BPS * dt);
      const sent = before && tx >= before.tx ? Math.max(0, tx - before.tx - idle) : 0;
      const got = before && rx >= before.rx ? Math.max(0, rx - before.rx - idle) : 0;
      // Each machine counts only what it sent, so a pair's traffic is counted once even though both report it.
      if (sent > 0) this.directTraffic.push({ at, src: n.address, dst: m.address, bytes: sent });
      peers.set(m.id, {
        state,
        ...(typeof p.endpoint === 'string' && p.endpoint.length < 64 ? { endpoint: p.endpoint } : {}),
        lastHandshake: Math.max(0, Math.trunc(Number(p.lastHandshake) || 0)),
        rx,
        tx,
        rxBps: dt > 0.5 ? Math.round(got / dt) : 0,
        txBps: dt > 0.5 ? Math.round(sent / dt) : 0,
      });
    }
    this.reports.set(n.id, { at, ...(listenPort ? { listenPort } : {}), lan, peers });
    this.directTraffic = this.directTraffic.filter((x) => at - x.at < TRAFFIC_WINDOW_MS).slice(-50_000);
    // What its own filter stopped: only attempts at this machine, from its own account's block.
    if (Array.isArray(body.denied)) {
      const ok = (x: DeniedReport) => typeof x?.src === 'string' && x.dst === n.address && this.subOfAddress(x.src) === n.sub;
      this.recordDenied((body.denied as DeniedReport[]).slice(0, 1000).filter(ok));
    }
    this.refreshDirect(n.sub);
    return { ok: true };
  }

  /** How a machine's traffic travels: whether it may go direct, and how each of its direct peers is doing. */
  private directView(n: HubNode) {
    const reason = this.relayReason(n);
    const r = this.reportOf(n.id);
    return {
      ...(reason ? { relay: reason } : {}),
      peers: r ? [...r.peers.entries()].filter(([id]) => this.data.nodes[id]).map(([id, p]) => ({ id, state: p.state, endpoint: p.endpoint })) : [],
    };
  }

  /** A machine's own receive and send rates, through the hub and direct together. */
  private rates(n: HubNode): { inBps: number; outBps: number } {
    const s = this.stats.get(n.publicKey);
    let inBps = s?.txBps ?? 0;
    let outBps = s?.rxBps ?? 0;
    for (const p of this.reportOf(n.id)?.peers.values() ?? []) {
      if (p.state !== 'direct') continue;
      inBps += p.rxBps;
      outBps += p.txBps;
    }
    return { inBps, outBps };
  }

  // --- the hub agent ----------------------------------------------------------------

  agentState(): AgentState {
    return renderAgentState({
      pool: this.pool,
      data: this.data,
      suspended: new Set(Object.keys(this.data.accounts).filter((sub) => this.host.suspended(sub))),
      capKbps: (sub) => (this.host.uncapped(sub) ? 0 : this.cfg.rateKbps),
      listenPort: this.cfg.listenPort,
    });
  }

  /** The agent's long poll: returns at once when its version is behind, otherwise when something changes. */
  async pollAgent(after: number | undefined, waitMs: number): Promise<{ version: number; state: AgentState }> {
    if (after === this.version && waitMs > 0) await this.waiters.wait('agent', waitMs);
    return { version: this.version, state: this.agentState() };
  }

  async agentHello(publicKey: unknown): Promise<void> {
    if (typeof publicKey !== 'string' || !WG_KEY.test(publicKey)) throw new HttpError(400, 'publicKey must be a WireGuard public key');
    if (this.data.hubKey === publicKey) return;
    await this.host.update((d) => {
      d.hub.hubKey = publicKey;
    });
    this.changed();
  }

  /** Peer counters and flows from the agent. */
  agentReport(body: { peers?: unknown; flows?: unknown; denied?: unknown; traffic?: unknown }): { flows: number; denied: number } {
    const at = Date.now();
    if (Array.isArray(body.peers)) {
      const next = new Map<string, PeerStats>();
      for (const p of body.peers as Record<string, unknown>[]) {
        if (typeof p?.publicKey !== 'string') continue;
        const prev = this.stats.get(p.publicKey);
        const rtt = typeof p.rttMs === 'number' && Number.isFinite(p.rttMs) && p.rttMs >= 0 ? p.rttMs : undefined;
        const rx = Number(p.rx) || 0;
        const tx = Number(p.tx) || 0;
        const dt = prev?.at ? (at - prev.at) / 1000 : 0;
        // WireGuard's counters are from the machine's side of the hub: rx is what the hub got from it.
        const rate = (cur: number, before: number | undefined) => (dt > 0.5 && before !== undefined && cur >= before ? Math.round((cur - before) / dt) : 0);
        next.set(p.publicKey, {
          endpoint: typeof p.endpoint === 'string' && p.endpoint !== '(none)' ? p.endpoint : undefined,
          lastHandshake: Number(p.lastHandshake) || 0,
          rx,
          tx,
          rxBps: rate(rx, prev?.rx),
          txBps: rate(tx, prev?.tx),
          at,
          ...(rtt !== undefined ? { rttMs: Math.round(rtt * 100) / 100, rttAt: at } : prev?.rttMs !== undefined ? { rttMs: prev.rttMs, rttAt: prev.rttAt } : {}),
        });
      }
      this.stats = next;
    }
    if (Array.isArray(body.traffic)) {
      for (const t of (body.traffic as TrafficReport[]).slice(0, 20_000)) {
        if (typeof t?.src !== 'string' || typeof t.dst !== 'string') continue;
        const bo = Math.max(0, Math.trunc(Number(t.bytesOut) || 0));
        const bi = Math.max(0, Math.trunc(Number(t.bytesIn) || 0));
        if (!bo && !bi) continue;
        this.traffic.push({ at, src: t.src, dst: t.dst, ...(typeof t.proto === 'string' ? { proto: t.proto } : {}), ...(Number.isInteger(t.dport) ? { dport: t.dport } : {}), bo, bi });
      }
    }
    this.traffic = this.traffic.filter((x) => at - x.at < TRAFFIC_WINDOW_MS).slice(-50_000);
    this.deniedRecent = this.deniedRecent.filter((x) => at - x.at < TRAFFIC_WINDOW_MS);
    const byAddr = new Map(Object.values(this.data.nodes).map((n) => [n.address, n]));
    const owner = (ip: string) => byAddr.get(ip)?.sub ?? this.subOfAddress(ip);
    // A flow belongs to the account it came from, and names only that account's machines:
    // an attempt at another account's address shows the address, never that machine's name.
    const name = (sub: string, ip: string) => (byAddr.get(ip)?.sub === sub ? byAddr.get(ip)!.name : null);
    let flows = 0;
    let denied = 0;
    const insert = this.db.prepare(
      'INSERT INTO hub_flows (sub, verdict, ct_id, open, src, dst, src_node, dst_node, proto, dport, started, ended, packets_out, bytes_out, packets_in, bytes_in) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    if (Array.isArray(body.flows)) {
      for (const f of body.flows as FlowReport[]) {
        const sub = typeof f?.src === 'string' ? owner(f.src) : undefined;
        if (!sub || typeof f.dst !== 'string' || !Number.isFinite(f.ctid)) continue;
        if (f.event === 'new') {
          insert.run(sub, 'allowed', f.ctid, 1, f.src, f.dst, name(sub, f.src), name(sub, f.dst), String(f.proto), f.dport ?? null, Math.trunc(f.at), null, 0, 0, 0, 0);
        } else if (f.event === 'destroy') {
          const open = this.db.prepare('SELECT id FROM hub_flows WHERE open = 1 AND ct_id = ? AND src = ? AND dst = ? ORDER BY id DESC LIMIT 1').get(f.ctid, f.src, f.dst) as { id: number } | undefined;
          const counts = [f.packetsOut ?? 0, f.bytesOut ?? 0, f.packetsIn ?? 0, f.bytesIn ?? 0].map((x) => Math.trunc(Number(x) || 0));
          if (open) this.db.prepare('UPDATE hub_flows SET open = 0, ended = ?, packets_out = ?, bytes_out = ?, packets_in = ?, bytes_in = ? WHERE id = ?').run(Math.trunc(f.at), ...counts, open.id);
          else insert.run(sub, 'allowed', f.ctid, 0, f.src, f.dst, name(sub, f.src), name(sub, f.dst), String(f.proto), f.dport ?? null, Math.trunc(f.at), Math.trunc(f.at), ...counts);
        } else continue;
        flows++;
      }
    }
    if (Array.isArray(body.denied)) denied = this.recordDenied(body.denied as DeniedReport[]);
    this.refreshDirect();
    return { flows, denied };
  }

  /** Attempts the rules stopped, at the hub or at a machine, into the account's log and the live map. */
  private recordDenied(list: DeniedReport[]): number {
    const now = Date.now();
    const byAddr = new Map(Object.values(this.data.nodes).map((n) => [n.address, n]));
    const name = (sub: string, ip: string) => (byAddr.get(ip)?.sub === sub ? byAddr.get(ip)!.name : null);
    const insert = this.db.prepare(
      'INSERT INTO hub_flows (sub, verdict, ct_id, open, src, dst, src_node, dst_node, proto, dport, started, ended, packets_out, bytes_out, packets_in, bytes_in) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    let n = 0;
    for (const x of list) {
      const sub = typeof x?.src === 'string' ? (byAddr.get(x.src)?.sub ?? this.subOfAddress(x.src)) : undefined;
      if (!sub || typeof x.dst !== 'string') continue;
      const dport = Number.isInteger(x.dport) && x.dport! > 0 && x.dport! < 65536 ? x.dport! : undefined;
      const proto = DENIED_PROTOS.has(String(x.proto)) || /^\d{1,3}$/.test(String(x.proto)) ? String(x.proto) : 'other';
      const count = (v: unknown) => Math.min(Math.max(Math.trunc(Number(v)) || 0, 0), 1e12);
      insert.run(sub, 'denied', null, 0, x.src, x.dst, name(sub, x.src), name(sub, x.dst), proto, dport ?? null, now, now, count(x.packets), count(x.bytes), 0, 0);
      if (this.deniedRecent.length < 20_000) this.deniedRecent.push({ at: now, src: x.src, dst: x.dst, proto, ...(dport !== undefined ? { dport } : {}), packets: count(x.packets) });
      n++;
    }
    return n;
  }

  private subOfAddress(ip: string): string | undefined {
    for (const a of Object.values(this.data.accounts)) {
      const [base, bits] = blockCidr(this.pool, a.block).split('/');
      const size = 2 ** (32 - Number(bits));
      const b = base!.split('.').reduce((x, y) => x * 256 + Number(y), 0);
      const v = ip.split('.').reduce((x, y) => x * 256 + Number(y), 0);
      if (v >= b && v < b + size) return a.sub;
    }
    return undefined;
  }

  /** The account's flows, newest first. */
  flows(account: Account, q: URLSearchParams) {
    const limit = Math.min(1000, Math.max(1, Number(q.get('limit') ?? 200) || 200));
    const sinceRaw = q.get('since');
    const since = sinceRaw ? (/^\d+$/.test(sinceRaw) ? Number(sinceRaw) : Date.parse(sinceRaw)) : 0;
    if (Number.isNaN(since)) throw new HttpError(400, 'since must be a time (ISO 8601) or milliseconds');
    const where = ['sub = ?', 'started >= ?'];
    const args: (string | number)[] = [account.sub, since];
    const verdict = q.get('verdict');
    if (verdict) {
      if (verdict !== 'allowed' && verdict !== 'denied') throw new HttpError(400, 'verdict must be allowed or denied');
      where.push('verdict = ?');
      args.push(verdict);
    }
    const node = q.get('node');
    if (node) {
      where.push('(src_node = ? OR dst_node = ?)');
      args.push(node, node);
    }
    const rows = this.db.prepare(`SELECT * FROM hub_flows WHERE ${where.join(' AND ')} ORDER BY started DESC, id DESC LIMIT ?`).all(...args, limit) as unknown as FlowRow[];
    return {
      flows: rows.map((r) => ({
        verdict: r.verdict,
        open: !!r.open,
        from: { address: r.src, node: r.src_node ?? undefined },
        to: { address: r.dst, node: r.dst_node ?? undefined },
        proto: r.proto,
        port: r.dport ?? undefined,
        startedAt: new Date(r.started).toISOString(),
        endedAt: r.ended ? new Date(r.ended).toISOString() : undefined,
        packets: { out: r.packets_out, in: r.packets_in },
        bytes: { out: r.bytes_out, in: r.bytes_in },
      })),
    };
  }

  /**
   * Live traffic for the map: what moves between the account's machines now
   * (bytes per second over the last few seconds) and over the last minute,
   * the attempts the rules stopped, and each machine's tunnel rate.
   */
  liveTraffic(account: Account) {
    const now = Date.now();
    const mine = this.nodesOf(account.sub);
    const byAddr = new Map(mine.map((n) => [n.address, n]));
    const who = (ip: string) => {
      const n = byAddr.get(ip);
      return n ? { node: n.name, id: n.id, address: ip } : { address: ip };
    };
    type Link = { via: 'hub' | 'direct'; from: string; to: string; minute: { out: number; in: number }; recent: { out: number; in: number }; ports: Map<string, number> };
    const links = new Map<string, Link>();
    for (const t of this.traffic) {
      if (now - t.at >= TRAFFIC_WINDOW_MS || !byAddr.has(t.src)) continue;
      const key = `${t.src}>${t.dst}`;
      const l = links.get(key) ?? { via: 'hub', from: t.src, to: t.dst, minute: { out: 0, in: 0 }, recent: { out: 0, in: 0 }, ports: new Map() };
      l.minute.out += t.bo;
      l.minute.in += t.bi;
      if (now - t.at < TRAFFIC_RATE_MS) {
        l.recent.out += t.bo;
        l.recent.in += t.bi;
      }
      const port = t.dport ? `${t.dport}/${t.proto ?? 'tcp'}` : (t.proto ?? 'ip');
      l.ports.set(port, (l.ports.get(port) ?? 0) + t.bo + t.bi);
      links.set(key, l);
    }
    // Direct traffic, one link per pair: "out" is what the first (lower address) sent the second.
    for (const t of this.directTraffic) {
      if (now - t.at >= TRAFFIC_WINDOW_MS || !byAddr.has(t.src) || !byAddr.has(t.dst)) continue;
      const fwd = t.src.localeCompare(t.dst, 'en', { numeric: true }) < 0;
      const [a, b] = fwd ? [t.src, t.dst] : [t.dst, t.src];
      const key = `direct:${a}>${b}`;
      const l = links.get(key) ?? { via: 'direct', from: a, to: b, minute: { out: 0, in: 0 }, recent: { out: 0, in: 0 }, ports: new Map() };
      l.minute[fwd ? 'out' : 'in'] += t.bytes;
      if (now - t.at < TRAFFIC_RATE_MS) l.recent[fwd ? 'out' : 'in'] += t.bytes;
      links.set(key, l);
    }
    const denied = new Map<string, { from: string; to: string; attempts: number; ports: Set<string>; lastAt: number }>();
    for (const x of this.deniedRecent) {
      if (now - x.at >= TRAFFIC_WINDOW_MS || !byAddr.has(x.src)) continue;
      const key = `${x.src}>${x.dst}`;
      const dd = denied.get(key) ?? { from: x.src, to: x.dst, attempts: 0, ports: new Set<string>(), lastAt: 0 };
      dd.attempts += x.packets;
      dd.ports.add(x.dport ? `${x.dport}/${x.proto}` : x.proto);
      dd.lastAt = Math.max(dd.lastAt, x.at);
      denied.set(key, dd);
    }
    const secs = TRAFFIC_RATE_MS / 1000;
    const bps = (l: Link) => Math.round((l.recent.out + l.recent.in) / secs);
    const all = [...links.values()];
    return {
      at: new Date(now).toISOString(),
      windowSeconds: TRAFFIC_WINDOW_MS / 1000,
      // Between the account's machines, now: all of it, and the part the hub carries.
      totals: {
        bps: all.reduce((x, l) => x + bps(l), 0),
        hubBps: all.filter((l) => l.via === 'hub').reduce((x, l) => x + bps(l), 0),
        directBps: all.filter((l) => l.via === 'direct').reduce((x, l) => x + bps(l), 0),
      },
      links: all.map((l) => ({
        via: l.via,
        from: who(l.from),
        to: who(l.to),
        bps: { out: Math.round(l.recent.out / secs), in: Math.round(l.recent.in / secs) },
        bytes: l.minute,
        ports: [...l.ports.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p]) => p),
      })),
      denied: [...denied.values()].map((x) => ({ from: who(x.from), to: who(x.to), attempts: x.attempts, ports: [...x.ports].slice(0, 5), lastAt: new Date(x.lastAt).toISOString() })),
      nodes: mine.map((n) => {
        const st = this.stats.get(n.publicKey);
        return { id: n.id, name: n.name, rxBps: st?.rxBps ?? 0, txBps: st?.txBps ?? 0, ...this.rates(n) };
      }),
    };
  }

  // --- upkeep -----------------------------------------------------------------------

  /** Account suspended or not: the hub drops or takes back its machines; its assist sessions end. */
  async setAccountSuspended(sub: string, suspended: boolean): Promise<void> {
    if (suspended) {
      await this.host.update((d) => {
        for (const s of Object.values(d.hub.sessions)) if (s.sub === sub) this.endIn(d.hub, s.id, 'suspended');
      });
    }
    this.changed(sub);
  }

  /** Expired codes and sessions go; guests that stopped checking in end their session. Every few seconds. */
  async sweep(now = Date.now()): Promise<void> {
    const d0 = this.data;
    const expiredCodes = Object.values(d0.codes).filter((c) => Date.parse(c.expiresAt) <= now && c.kind === 'device');
    const ending = Object.values(d0.sessions).filter((s) => s.state !== 'ended' && Date.parse(s.expiresAt) <= now);
    const lost = Object.values(d0.sessions).filter((s) => s.state === 'connected' && s.nodeId && now - (this.seen.get(s.nodeId) ?? 0) > ASSIST_LOST_MS);
    const old = Object.values(d0.sessions).filter((s) => s.state === 'ended' && s.endedAt && now - Date.parse(s.endedAt) > 30 * 86_400_000);
    if (expiredCodes.length || ending.length || lost.length || old.length) {
      const subs = new Set<string>();
      await this.host.update((d) => {
        for (const c of expiredCodes) delete d.hub.codes[c.id];
        for (const s of ending) (this.endIn(d.hub, s.id, 'expired'), subs.add(s.sub));
        for (const s of lost) if (!ending.includes(s)) (this.endIn(d.hub, s.id, 'lost'), subs.add(s.sub));
        for (const s of old) delete d.hub.sessions[s.id];
      });
      for (const sub of subs) this.changed(sub);
    }
    this.db.prepare('DELETE FROM hub_flows WHERE started < ?').run(now - this.cfg.flowDays * 86_400_000);
  }

  async health(): Promise<string> {
    if (!this.data.hubKey) throw new Error('the hub agent has not checked in');
    const nodes = Object.values(this.data.nodes);
    return `${nodes.filter((n) => this.online(n)).length} of ${nodes.length} machines online`;
  }
}
