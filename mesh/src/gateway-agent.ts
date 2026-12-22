// One agent per Tubs instance and head. Its only inputs are the enrollment
// records created by tubd, private point-to-point links and the head's plan.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chownSync, existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { transitIP, transitPort, wgPort, type Link, type Plan } from './gateway.ts';
import { device, firewall, type Attachment } from './gateway-linux.ts';

const counter = (dev: string, dir: string) => Number(readFileSync('/sys/class/net/' + dev + '/statistics/' + dir + '_bytes', 'utf8'));
const root = process.env.GATEWAY_DIR || '/state';
const server = process.env.GATEWAY_SERVER!;
const cmd = (bin: string, args: string[], input?: string) =>
  execFileSync(bin, args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 8 << 20 }).trim();
const ip = (...args: string[]) => cmd('ip', args);
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const save = (file: string, data: unknown, owner?: { uid: number; gid: number }) => {
  writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
  if (owner && owner.uid !== process.getuid?.()) chownSync(file + '.tmp', owner.uid, owner.gid);
  renameSync(file + '.tmp', file);
};
const secret = root + '/.gateway-key';
if (!existsSync(secret)) writeFileSync(secret, cmd('wg', ['genkey']) + '\n', { mode: 0o600, flag: 'wx' });
const priv = readFileSync(secret, 'utf8').trim();
const key = cmd('wg', ['pubkey'], priv + '\n');
const proof = createHash('sha256')
  .update('tubs-gateway:' + priv)
  .digest('hex');
const links: Record<string, Link> = {};
let routes = new Set<string>();
let network = '',
  lastConf = '',
  policy = '',
  lastOK = 0;
const active = new Map<string, string>();
const failures = new Map<string, number>();
const attempts = new Map<string, number>();
const reset = () => {
  // Also cut same-instance forwarding when the policy lease expires.
  writeFileSync(
    root + '/.closed.nft',
    'table ip tubs_gateway {}\ndelete table ip tubs_gateway\ntable ip tubs_gateway {\n chain forward { type filter hook forward priority filter; policy drop; }\n}\n',
  );
  cmd('nft', ['-f', root + '/.closed.nft']);
  try {
    ip('link', 'del', device);
  } catch {}
  try {
    ip('rule', 'del', 'pref', '817', 'fwmark', '817', 'table', '817');
  } catch {}
  network = lastConf = policy = '';
  active.clear();
  for (const k of Object.keys(links)) delete links[k];
};
reset();
function apply(plan: Plan, ports: Attachment[]) {
  const nft = firewall(plan, ports);
  const own = transitIP(plan.self.slot);
  const remote=(plan.remote??[]).map(ip=>ip+'/32');
  const net = JSON.stringify([own, plan.block, plan.head.address,remote]);
  if (net !== network) {
    reset();
    ip('link', 'add', device, 'type', 'wireguard');
    ip('addr', 'add', own + '/32', 'dev', device);
    ip('link', 'set', device, 'mtu', '1320', 'up');
    ip('route', 'replace', '169.254.128.0/17', 'dev', device, 'src', own);
    for (const dst of remote) ip('route','replace',dst,'dev',device);
    ip('route', 'replace', plan.block, 'dev', device);
    ip('route', 'replace', plan.head.address + '/32', 'dev', device);
    ip('route', 'replace', plan.block, 'dev', device, 'table', '817');
    ip('rule', 'add', 'pref', '817', 'fwmark', '817', 'table', '817');

    network = net;
  }
  if (policy !== nft) {
    writeFileSync(root + '/.gateway.nft', nft, { mode: 0o600 });
    cmd('nft', ['-f', root + '/.gateway.nft']);
    policy = nft;
    // A newly attached tub must not restart the other peers' sessions.
    const wanted = new Set(ports.map((p) => p.address));
    for (const old of routes)
      if (!wanted.has(old)) {
        try {
          ip('route', 'del', old + '/32');
        } catch {}
      }
    for (const p of ports) ip('route', 'replace', p.address + '/32', 'via', p.via, 'dev', p.dev);
    routes = wanted;
  }
  const conf = ['[Interface]', 'PrivateKey = ' + priv, 'ListenPort = ' + wgPort];
  function peer(pub: string, endpoint: string, allowed: string[], keepalive: number) {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(pub) || !/^[a-zA-Z0-9.:\[\]-]+$/.test(endpoint)) throw Error('invalid WireGuard peer');
    conf.push('[Peer]', 'PublicKey = ' + pub, 'Endpoint = ' + endpoint, 'AllowedIPs = ' + allowed.join(', '), 'PersistentKeepalive = ' + keepalive);
  }
  peer(plan.head.key, process.env.GATEWAY_ENDPOINT || plan.head.endpoint, [plan.block, plan.head.address + '/32', ...remote], 15);
  const next = new Map<string, string>();
  for (const p of plan.peers) {
    const l = links[p.key];
    const via = plan.peers.find((r) => r.slot === p.via && !r.via && links[r.key] && !links[r.key]!.relay && links[r.key]!.loss < 0.5);
    const misses = failures.get(p.key) ?? 0;
    // Probe the original route together periodically. The head remains
    // available until the new endpoint has returned an authenticated echo.
    const retry = Math.floor(Date.now() / 1000) % 60 < 4;
    const relay = via && !retry && (!l || l.relay || misses >= 2) ? via : undefined;
    const dest = relay ? transitIP(relay.slot) + ':' + transitPort(p.slot) : p.endpoints[(attempts.get(p.key) ?? 0) % p.endpoints.length]!;
    const usable = l && l.loss < 0.5 && active.get(p.key) === dest;
    if (active.get(p.key) !== dest) {
      if (l) {
        l.switches++;
        l.loss = 1;
      }
      failures.set(p.key, 0);
    }
    next.set(p.key, dest);
    peer(p.key, dest, [transitIP(p.slot) + '/32', ...(usable ? p.addresses.map((a) => a + '/32') : [])], 5);
  }
  const text = conf.join('\n') + '\n';
  if (text !== lastConf) {
    writeFileSync(root + '/.gateway.conf', text, { mode: 0o600 });
    cmd('wg', ['syncconf', device, root + '/.gateway.conf']);
    lastConf = text;
  }
  active.clear();
  for (const [k, v] of next) active.set(k, v);
  for (const k of Object.keys(links)) if (!active.has(k)) delete links[k];
}
// Probe independently of controller polling. On a missed echo and retry
// immediately withdraw the peer /32s. TCP can retransmit through the head
// while both gateways coordinate a new path.
function probe(plan: Plan) {
  if (!plan.peers.length) return;
  let out = '';
  try {
    out = cmd('fping', ['-4', '-i', '1', '-t', '200', '-r', '1', '-e', ...plan.peers.map((p) => transitIP(p.slot))]);
  } catch (e) {
    out = String((e as { stdout?: string }).stdout ?? '');
  }
  const samples = new Map([...out.matchAll(/(\d+\.\d+\.\d+\.\d+) is alive \(([\d.]+) ms\)/g)].map((m) => [m[1], Number(m[2])]));
  const actual = new Map(
    cmd('wg', ['show', device, 'endpoints'])
      .split('\n')
      .map((line) => line.split('\t') as [string, string]),
  );
  for (const p of plan.peers) {
    const sample = samples.get(transitIP(p.slot)),
      previous = links[p.key];
    const relay = plan.peers.find((r) => actual.get(p.key) === transitIP(r.slot) + ':' + transitPort(p.slot));
    const misses = sample === undefined ? (failures.get(p.key) ?? 0) + 1 : 0;
    failures.set(p.key, misses);
    if (misses && misses % 8 === 0) attempts.set(p.key, (attempts.get(p.key) ?? 0) + 1);
    links[p.key] = {
      rtt:
        sample === undefined
          ? (previous?.rtt ?? 0)
          : previous && previous.loss < 0.5
            ? Math.round((previous.rtt * 0.7 + sample * 0.3) * 100) / 100
            : sample,
      loss: misses ? 1 : 0,
      relay: relay?.key,
      switches: previous?.switches ?? 0,
    };
  }
  save(root + '/.gateway-status', { at: Date.now(), links });
}
interface Member {
  name: string;
  network: string;
  id: string;
  address: string;
  disabled: boolean;
  dns: unknown;
}
async function tick() {
  const members = new Map<string, { dir: string; token: string; via: string; dev: string }>();
  const interfaces = networkInterfaces();
  for (const name of readdirSync(root).sort()) {
    const dir = root + '/' + name;
    if (!existsSync(dir + '/uplink.json') || !existsSync(dir + '/state.json')) continue;
    const st = read(dir + '/state.json'),
      { via, router, heartbeat } = read(dir + '/uplink.json');
    if (heartbeat && Date.now() - statSync(dir + '/uplink.json').mtimeMs > 15000) continue;
    if (st.server !== server || st.removed || !isIPv4(via) || !isIPv4(router)) continue;
    const dev = Object.entries(interfaces).find(([, ips]) => ips?.some((x) => x.address === router))?.[0];
    if (!dev || !/^[a-zA-Z0-9_.-]+$/.test(dev)) continue;
    members.set(st.config.node.id, { dir, token: st.token, via, dev });
  }
  if (!members.size) {
    if (network) reset();
    return;
  }
  const counters = Object.fromEntries([...members].map(([id, m]) => [id, { rx: counter(m.dev, 'rx'), tx: counter(m.dev, 'tx') }]));
  const lan = Object.entries(interfaces)
    .filter(([dev]) => ![...members.values()].some((m) => m.dev === dev))
    .map(([, ips]) => ips)
    .flatMap((ips) => ips?.filter((x) => x.family === 'IPv4' && !x.internal).map((x) => x.address) ?? []);
  const res = await fetch(server + '/hub/v1/gateway', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(3500),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      key,
      proof,
      tokens: [...members.values()].map((m) => m.token),
      links,
      counters,
      lan,
      transit: process.env.GATEWAY_TRANSIT === '1',
    }),
  });
  if (!res.ok) {
    if (res.status < 500 && res.status !== 429) reset();
    if (res.status === 410)
      for (const m of members.values()) {
        const check = await fetch(server + '/hub/v1/node', {
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
          headers: { authorization: 'Bearer ' + m.token },
        });
        if (check.status === 410) save(m.dir + '/state.json', { removed: true });
      }
    throw Error('head returned ' + res.status);
  }
  const { plan, nodes, lastHandshake } = (await res.json()) as { plan: Plan; nodes: Member[]; lastHandshake: number };
  const ports: Attachment[] = [];
  for (const node of nodes) {
    if (!isIPv4(node.address)) throw Error('invalid member address');
    const m = members.get(node.id)!;
    if (!node.disabled) ports.push({ dev: m.dev, via: m.via, address: node.address });
    const file = m.dir + '/downlink.json',
      data = { ...node, block: plan.block, head: plan.head.address };
    if (!existsSync(file) || JSON.stringify(read(file)) !== JSON.stringify(data)) save(file, data);
  }
  try {
    apply(plan, ports);
  } catch (e) {
    reset();
    throw e;
  }
  lastOK = Date.now();
  // Joined heads have no account API. tubd reads the same heartbeat as
  // the standalone client, with current membership after a VLAN move.
  for (const { id, name, network, address, disabled } of nodes) {
    const dir = members.get(id)!.dir;
    const status = { lastHandshake, updatedAt: Math.floor(lastOK / 1000), node: { id, name, network, address, disabled } };
    save(dir + '/status.json', status, statSync(dir + '/state.json'));
  }
  for (let i = 0; i < 3; i++) {
    const started = Date.now();
    const before = plan.peers.map((p) => links[p.key]?.loss);
    probe(plan);
    if (plan.peers.some((p, index) => before[index] !== links[p.key]?.loss)) apply(plan, ports);
    if (i < 2) await sleep(Math.max(0, 500 - (Date.now() - started)));
  }
}
for (;;) {
  try {
    await tick();
  } catch (err) {
    console.error('gateway:', (err as Error).message);
  }
  if (network && Date.now() - lastOK > 85000) reset();
  await sleep(network ? 400 : 1500);
}
