// The mesh hub's agent: the only thing on the hub machine that changes its
// network. It runs in a network namespace of its own (a container with
// NET_ADMIN), holds the hub's WireGuard key, and does what services says:
//
//   1. hello: reports the hub's public key (made on first start, kept in HUB_STATE_DIR)
//   2. long-polls services for the state (peers and the nftables ruleset) and
//      applies it: `nft -f` replaces the ruleset in one step, `wg syncconf`
//      adds and removes peers
//   3. every few seconds reports peer counters (`wg show dump`), flows that
//      opened and closed (`conntrack -E`, with byte counts), the bytes each
//      pair of machines moved since the last report (`conntrack -L`'s
//      counters, for the live map), denied attempts (the ruleset's denied_*
//      sets and their counters) and each connected machine's round-trip time
//      from the hub (`fping`)
//
// It never decides anything: with services unreachable it keeps the last
// state it applied, so the network carries on and only changes wait.
//
// Environment:
//   HUB_CONTROL_URL    services' agent listener (default http://services:7174)
//   HUB_AGENT_SECRET   shared with services (required)
//   HUB_STATE_DIR      where the hub's private key lives (default /var/lib/shebang-hub)
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseConntrack, parseConntrackEntry, type AgentState, type ConntrackEntry, type ConntrackFlow } from './hub-render.ts';

const control = (process.env.HUB_CONTROL_URL ?? 'http://services:7174').replace(/\/$/, '');
const secret = process.env.HUB_AGENT_SECRET?.trim();
const stateDir = process.env.HUB_STATE_DIR ?? '/var/lib/shebang-hub';
if (!secret) {
  console.error('HUB_AGENT_SECRET must be set');
  process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function run(cmd: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(' ')}: ${stderr.trim() || err.message}`));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin!.end(input);
  });
}

async function call<T>(method: string, p: string, body?: unknown, timeoutMs = 10_000): Promise<T> {
  const r = await fetch(control + p, {
    method,
    headers: { authorization: `Bearer ${secret}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`services answered ${r.status} to ${method} ${p}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as T;
}

async function privateKey(): Promise<string> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const file = path.join(stateDir, 'private.key');
  const have = (await readFile(file, 'utf8').catch(() => '')).trim();
  if (have) return have;
  const made = (await run('wg', ['genkey'])).trim();
  await writeFile(file, made + '\n', { mode: 0o600, flag: 'wx' });
  return made;
}

const priv = await privateKey();
const pub = (await run('wg', ['pubkey'], priv + '\n')).trim();
let iface = 'shm0';
let pool: { base: number; mask: number; hub: string } | undefined;
let lastState: AgentState | undefined;

const ip2n = (ip: string) => ip.split('.').reduce((a, b) => a * 256 + Number(b), 0);
const inPool = (ip: string) => !!pool && ((ip2n(ip) & pool.mask) >>> 0) === pool.base;

async function apply(state: AgentState): Promise<void> {
  iface = state.interface;
  const [addr, bits] = state.address.split('/');
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  pool = { base: (ip2n(addr!) & mask) >>> 0, mask, hub: addr! };

  const links = await run('ip', ['-o', 'link', 'show']);
  if (!new RegExp(`^\\d+: ${iface}[:@]`, 'm').test(links)) await run('ip', ['link', 'add', iface, 'type', 'wireguard']);
  // Replacing the ruleset empties the denied sets: count what they hold first.
  if (pool) pendingDenied.push(...(await deniedSince()));
  // Rules first, so a new peer is never on the network before its rules are.
  await run('nft', ['-f', '-'], state.nft);
  lastDenied.clear();
  const conf = [`[Interface]`, `PrivateKey = ${priv}`, `ListenPort = ${state.listenPort}`, ''];
  for(const p of state.peers){
    conf.push('[Peer]',`PublicKey = ${p.publicKey}`,`AllowedIPs = ${p.allowedIps.join(', ')}`);
    if(p.endpoint){
      if(!/^[a-zA-Z0-9.:[\]-]+$/.test(p.endpoint))throw Error('Invalid bridge endpoint');
      conf.push('Endpoint = '+p.endpoint,'PersistentKeepalive = 15');
    }
    conf.push('');
  }
  const confFile = path.join(stateDir, 'wg.conf');
  await writeFile(confFile, conf.join('\n'), { mode: 0o600 });
  await run('wg', ['syncconf', iface, confFile]);
  await run('ip', ['address', 'replace', state.address, 'dev', iface]);
  await run('ip', ['link', 'set', iface, 'mtu', '1420', 'up']);
  // Only the private head's isolated namespace routes broker addresses.
  if(state.peers.some(p=>p.endpoint))await run('ip',['route','replace','100.80.0.0/12','dev',iface]);
  lastState = state;
  console.log(`applied: ${state.peers.length} peer${state.peers.length === 1 ? '' : 's'}`);
}

// --- flows ----------------------------------------------------------------------------

let flows: ConntrackFlow[] = [];

function watchConntrack(): void {
  const child = spawn('conntrack', ['-E', '-e', 'NEW,DESTROY', '-o', 'id', '-f', 'ipv4'], { stdio: ['ignore', 'pipe', 'pipe'] });
  createInterface({ input: child.stdout! }).on('line', (line) => {
    const f = parseConntrack(line);
    if (!f || !inPool(f.src) || !inPool(f.dst) || f.dst === pool?.hub || f.src === pool?.hub) return;
    if (flows.length < 50_000) flows.push(f);
    // A flow that closed between samples: count what it moved since the last one.
    if (f.event === 'destroy') {
      const prev = counters.get(f.ctid);
      counters.delete(f.ctid);
      if (prev) addTraffic({ ...prev, packetsOut: f.packetsOut ?? 0, bytesOut: f.bytesOut ?? 0, packetsIn: f.packetsIn ?? 0, bytesIn: f.bytesIn ?? 0 }, prev);
    }
  });
  child.stderr!.on('data', (d: Buffer) => console.error(`conntrack: ${d.toString().trim()}`));
  child.on('exit', (code) => {
    console.error(`conntrack exited (${code}); restarting in 2 s`);
    setTimeout(watchConntrack, 2000);
  });
}

// --- live traffic -------------------------------------------------------------------------

/** Each open flow's counters at the last sample, so the next one reports only what moved since. */
const counters = new Map<number, ConntrackEntry>();
/** Bytes per pair of machines (and port) since the last report. */
let traffic = new Map<string, { src: string; dst: string; proto: string; dport?: number; bytesOut: number; bytesIn: number; packetsOut: number; packetsIn: number }>();

function addTraffic(cur: ConntrackEntry, prev?: ConntrackEntry): void {
  const d = (a: number, b: number | undefined) => (b !== undefined && a >= b ? a - b : a);
  const bytesOut = d(cur.bytesOut, prev?.bytesOut);
  const bytesIn = d(cur.bytesIn, prev?.bytesIn);
  if (!bytesOut && !bytesIn) return;
  const key = `${cur.src}>${cur.dst}>${cur.proto}>${cur.dport ?? ''}`;
  const t = traffic.get(key) ?? { src: cur.src, dst: cur.dst, proto: cur.proto, ...(cur.dport ? { dport: cur.dport } : {}), bytesOut: 0, bytesIn: 0, packetsOut: 0, packetsIn: 0 };
  t.bytesOut += bytesOut;
  t.bytesIn += bytesIn;
  t.packetsOut += d(cur.packetsOut, prev?.packetsOut);
  t.packetsIn += d(cur.packetsIn, prev?.packetsIn);
  if (traffic.size < 20_000 || traffic.has(key)) traffic.set(key, t);
}

/** Reads every flow's counters (nf_conntrack_acct must be on) and adds what moved since the last sample. */
async function sampleTraffic(): Promise<void> {
  const out = await run('conntrack', ['-L', '-f', 'ipv4', '-o', 'id']).catch(() => '');
  const seen = new Set<number>();
  for (const line of out.split('\n')) {
    const e = parseConntrackEntry(line);
    if (!e || !inPool(e.src) || !inPool(e.dst) || e.src === pool?.hub || e.dst === pool?.hub) continue;
    seen.add(e.ctid);
    addTraffic(e, counters.get(e.ctid));
    counters.set(e.ctid, e);
  }
  for (const id of counters.keys()) if (!seen.has(id)) counters.delete(id);
}

// --- denied attempts ---------------------------------------------------------------------

const lastDenied = new Map<string, { packets: number; bytes: number }>();
let pendingDenied: Denied[] = [];
type Denied = { src: string; dst: string; proto: string; dport?: number; packets: number; bytes: number };

interface NftElem {
  elem?: { val?: unknown; counter?: { packets: number; bytes: number } };
}

async function deniedSince(): Promise<Denied[]> {
  const out: Denied[] = [];
  const seen = new Set<string>();
  for (const set of ['denied_ports', 'denied_other']) {
    let json: { nftables?: { set?: { elem?: NftElem[] } }[] };
    try {
      json = JSON.parse(await run('nft', ['-j', 'list', 'set', 'inet', 'shebang_hub', set]));
    } catch {
      continue;
    }
    const elems = json.nftables?.find((x) => x.set)?.set?.elem ?? [];
    for (const e of elems) {
      const val = (e.elem?.val as { concat?: (string | number)[] } | undefined)?.concat;
      const c = e.elem?.counter;
      if (!val || !c) continue;
      const [src, dst, proto, dport] = val;
      const key = val.join(' ');
      seen.add(key);
      const prev = lastDenied.get(key);
      const dp = prev && c.packets >= prev.packets ? c.packets - prev.packets : c.packets;
      const db = prev && c.bytes >= prev.bytes ? c.bytes - prev.bytes : c.bytes;
      lastDenied.set(key, { packets: c.packets, bytes: c.bytes });
      if (dp > 0) out.push({ src: String(src), dst: String(dst), proto: String(proto), ...(dport !== undefined ? { dport: Number(dport) } : {}), packets: dp, bytes: db });
    }
  }
  for (const k of lastDenied.keys()) if (!seen.has(k)) lastDenied.delete(k);
  return out;
}

async function peers() {
  const dump = await run('wg', ['show', iface, 'dump']).catch(() => '');
  return dump
    .trim()
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .map((l) => {
      const [publicKey, , endpoint, , lastHandshake, rx, tx] = l.split('\t');
      return { publicKey, endpoint, lastHandshake: Number(lastHandshake), rx: Number(rx), tx: Number(tx) };
    });
}

// --- latency ----------------------------------------------------------------------------

/**
 * Round-trip time from the hub to each address, in milliseconds: three echoes
 * 100 ms apart, the fastest kept, as queueing elsewhere only ever adds to it.
 * Machines that didn't answer are left out.
 */
function rtts(addrs: string[]): Promise<Record<string, number>> {
  if (!addrs.length) return Promise.resolve({});
  return new Promise((resolve) => {
    execFile('fping', ['-q', '-c', '3', '-p', '100', '-t', '1000', ...addrs], (_err, _stdout, stderr) => {
      // "100.80.4.2 : xmt/rcv/%loss = 3/3/0%, min/avg/max = 0.41/0.52/0.70"; fping exits non-zero when any is unreachable.
      const out: Record<string, number> = {};
      for (const m of stderr.matchAll(/^(\S+)\s*:.*min\/avg\/max = ([\d.]+)\//gm)) out[m[1]!] = Number(m[2]);
      resolve(out);
    });
  });
}

async function reportLoop(): Promise<never> {
  for (;;) {
    await sleep(3000);
    if (!pool) continue;
    const batch = flows;
    flows = [];
    const denied = pendingDenied;
    pendingDenied = [];
    await sampleTraffic();
    const moved = [...traffic.values()];
    traffic = new Map();
    try {
      const list = await peers();
      // Only machines with a live session: a ping to one without would only start a handshake.
      const now = Date.now() / 1000;
      const live = list.filter((p) => p.lastHandshake && now - p.lastHandshake < 180);
      const byKey = new Map(lastState?.peers.map((p) => [p.publicKey, p.allowedIps[0]!.split('/')[0]!]) ?? []);
      const rtt = await rtts(live.map((p) => byKey.get(p.publicKey!)).filter((a): a is string => !!a));
      const withRtt = list.map((p) => {
        const a = byKey.get(p.publicKey!);
        return a && rtt[a] !== undefined ? { ...p, rttMs: rtt[a] } : p;
      });
      await call('POST', '/agent/report', { peers: withRtt, flows: batch, denied: [...denied, ...(await deniedSince())], traffic: moved });
    } catch (e) {
      console.error(`report: ${(e as Error).message}`);
      flows = [...batch, ...flows].slice(-50_000);
      pendingDenied = [...denied, ...pendingDenied].slice(-10_000);
    }
  }
}

// --- main -------------------------------------------------------------------------------

const forward = (await readFile('/proc/sys/net/ipv4/ip_forward', 'utf8').catch(() => '0')).trim();
if (forward !== '1') console.error('net.ipv4.ip_forward is off in this namespace: machines will not reach each other');

for (let wait = 1000; ; wait = Math.min(wait * 2, 30_000)) {
  try {
    await call('POST', '/agent/hello', { publicKey: pub });
    console.log(`hub key ${pub}, services at ${control}`);
    break;
  } catch (e) {
    console.error(`hello: ${(e as Error).message}`);
    await sleep(wait);
  }
}
setInterval(() => void call('POST', '/agent/hello', { publicKey: pub }).catch(() => undefined), 60_000).unref();
watchConntrack();
void reportLoop();

let version: number | undefined;
for (;;) {
  try {
    const r = await call<{ version: number; state: AgentState }>('GET', `/agent/state?after=${version ?? ''}&wait=25`, undefined, 35_000);
    if (r.version !== version) {
      await apply(r.state);
      version = r.version;
    }
  } catch (e) {
    console.error(`state: ${(e as Error).message}`);
    await sleep(2000);
  }
}
