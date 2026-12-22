// mesh hub: the ruleset that keeps accounts apart, and the API owners, machines,
// guests and the hub agent use, on a stand-in host (accounts with a key each,
// the hub's routes, errors as JSON), as services and tubd mount them. The
// real kernel side is in shebang services' test/hub-lab.ts.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { JsonHubHost } from '../src/host.ts';
import { bearer, HttpError, send } from '../src/http.ts';
import { Hub, HUB_DEFAULTS, type HubData, type HubNode } from '../src/hub.ts';
import { ClientBuilds, hubOwnerRoutes, hubPublicRoutes } from '../src/hub-routes.ts';
import { allowances, inboundFor, mayTalk, parseConntrack, parsePool, parsePort, renderAgentState } from '../src/hub-render.ts';

const WG = (n: number) => Buffer.alloc(32, n).toString('base64');
const SSH_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEhKb5Yl8m2QPXhJgk1Z9OeZ0iHkq2Y1PH8z3m5t2vQx helper@laptop';
const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIM4oB0bV6mQj2l3T0dXy5nCwLxS7r9A1pQ2s3t4u5v6w';

async function listen(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

type Person = { email?: string; suspended?: boolean; approved?: boolean };

/** Whatever runs the hub: its accounts, each with a key "key:<sub>", and the hub's routes. */
function people() {
  const all = new Map<string, Person>();
  const host = new JsonHubHost(undefined, {
    suspended: (sub) => !!all.get(sub)?.suspended,
    uncapped: (sub) => !!all.get(sub)?.approved,
    ownerName: (sub) => all.get(sub)?.email,
  });
  const handler = (hub: Hub | undefined, builds: ClientBuilds): http.RequestListener => async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://hub.test');
    const method = req.method ?? 'GET';
    try {
      if (await hubPublicRoutes(hub, builds, req, res, url, method)) return;
      if (url.pathname === '/v1/hub' || url.pathname.startsWith('/v1/hub/')) {
        const sub = bearer(req)?.replace(/^key:/, '');
        if (!sub || !all.has(sub)) throw new HttpError(401, 'unknown key');
        return await hubOwnerRoutes(hub, { sub }, req, res, url, method);
      }
      throw new HttpError(404, 'not found');
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...err.extra });
      send(res, 500, { error: (err as Error).message });
    }
  };
  return {
    host,
    handler,
    keyFor: async (sub: string) => {
      if (!all.has(sub)) all.set(sub, { email: `${sub}@example.com` });
      return `key:${sub}`;
    },
    setAccount: async (hub: Hub, sub: string, p: Person) => {
      all.set(sub, { ...all.get(sub), ...p });
      if (p.suspended !== undefined) await hub.setAccountSuspended(sub, p.suspended);
    },
  };
}

async function setup(opts: { ready?: boolean; rateKbps?: number } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mesh-hub-'));
  const db = new DatabaseSync(':memory:');
  const p = people();
  const hub = new Hub(p.host, db, { ...HUB_DEFAULTS, publicUrl: 'https://services.test', endpoint: 'hub.test:51820', rateKbps: opts.rateKbps ?? 20_000, maxSessions: 2 });
  if (opts.ready !== false) await hub.agentHello(WG(200));
  const dist = path.join(dir, 'dist');
  await mkdir(dist);
  for (const f of ['shebang-mesh-linux-amd64', 'shebang-mesh-darwin-arm64', 'shebang-mesh-windows-amd64.exe']) await writeFile(path.join(dist, f), `build of ${f}`);
  const pub = await listen(p.handler(hub, new ClientBuilds(dist)));
  const services = { setAccount: (sub: string, x: Person) => p.setAccount(hub, sub, x) };
  const store = p.host;
  const call = async (pth: string, key?: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(pub.url + pth, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };
  /** A machine joins with a code, as shebang-mesh would. */
  const join = async (code: string, n: number, extra: Record<string, unknown> = {}) => call('/hub/v1/join', undefined, 'POST', { code, publicKey: WG(n), hostname: `host-${n}`, os: 'Linux', ...extra });
  return { store, services, hub, pub, keyFor: p.keyFor, call, join, db };
}

// --- the ruleset ------------------------------------------------------------------------

function data(): HubData {
  const now = new Date().toISOString();
  const node = (id: string, sub: string, name: string, network: string, address: string, kind: 'device' | 'assist' = 'device'): HubNode => ({ id, sub, name, kind, network, address, publicKey: WG(id.charCodeAt(1)), tokenHash: '', disabled: false, createdAt: now });
  return {
    accounts: { A: { sub: 'A', block: 1, sshKeys: [] }, B: { sub: 'B', block: 2, sshKeys: [] } },
    networks: [
      { sub: 'A', name: 'default', isolated: false, subnet: 0, createdAt: now },
      { sub: 'A', name: 'db', isolated: false, subnet: 1, createdAt: now },
      { sub: 'B', name: 'default', isolated: false, subnet: 0, createdAt: now },
      // B has a network with the same name as A's: names are per account.
      { sub: 'B', name: 'db', isolated: false, subnet: 1, createdAt: now },
    ],
    nodes: {
      na: node('na', 'A', 'laptop', 'default', '100.80.4.1'),
      ne: node('ne', 'A', 'phone', 'default', '100.80.4.3'),
      nb: node('nb', 'A', 'pg', 'db', '100.80.4.2'),
      nf: node('nf', 'A', 'pg2', 'db', '100.80.4.4'),
      nc: node('nc', 'B', 'pc', 'default', '100.80.8.1'),
      nd: node('nd', 'B', 'pg', 'db', '100.80.8.2'),
    },
    rules: [
      { id: 'r1', sub: 'A', from: 'default', to: 'db', ports: ['5432/tcp'], createdAt: now },
      { id: 'r2', sub: 'B', from: '*', to: 'node:pg', ports: ['any'], createdAt: now },
    ],
    codes: {},
    sessions: {},
  };
}

const render = (d: HubData, suspended: string[] = [], cap = 0) => renderAgentState({ pool: parsePool('100.80.0.0/12', 22), data: d, suspended: new Set(suspended), capKbps: () => cap, listenPort: 51820 });

function chainOf(nft: string, name: string): string {
  const i = nft.indexOf(`chain ${name} {`);
  assert.ok(i >= 0, `chain ${name} exists`);
  return nft.slice(i, nft.indexOf('\n\t}', i));
}

function setElements(nft: string, name: string): string[] {
  const m = new RegExp(`set ${name} \\{[^}]*elements = \\{ ([^}]*) \\}`).exec(nft);
  return m ? m[1]!.split(', ') : [];
}

/** An account chain's accept lines, with their sets spelled out: "4.1,4.3 > 4.2,4.4 ct protocol tcp ...". */
function accepts(nft: string, chain: string): string[] {
  return [...chainOf(nft, chain).matchAll(/ct original ip saddr @(\S+) ct original ip daddr @(\S+) (.*?)accept/g)].map(
    (m) => `${setElements(nft, m[1]!).map((x) => x.replace('100.80.', '')).join(',')} > ${setElements(nft, m[2]!).map((x) => x.replace('100.80.', '')).join(',')}${m[3] ? ' ' + m[3].trim() : ''}`,
  );
}

test('ruleset: each account has a chain entered only from its own block, and its sets hold only its own machines', () => {
  const st = render(data());
  assert.equal(st.address, '100.80.0.1/12');
  assert.deepEqual(st.peers.map((p) => p.allowedIps[0]), ['100.80.4.1/32', '100.80.4.2/32', '100.80.4.3/32', '100.80.4.4/32', '100.80.8.1/32', '100.80.8.2/32']);
  assert.match(st.nft, /ip saddr vmap \{ 100\.80\.4\.0\/22 : jump acct_1, 100\.80\.8\.0\/22 : jump acct_2 \}/);
  assert.match(st.nft, /chain forward \{\n\t\ttype filter hook forward priority filter; policy drop;/);
  const a = chainOf(st.nft, 'acct_1');
  const b = chainOf(st.nft, 'acct_2');
  // The first rule of each chain denies anything addressed outside the account.
  assert.match(a, /^chain acct_1 \{\n\t\tip daddr != 100\.80\.4\.0\/22 goto denied/);
  assert.match(b, /^chain acct_2 \{\n\t\tip daddr != 100\.80\.8\.0\/22 goto denied/);
  // Every set a chain uses holds only that account's addresses.
  for (const [chain, prefix] of [[a, '100.80.4.'], [b, '100.80.8.']] as const) {
    for (const s of chain.matchAll(/@(a\d+_s\d+)/g)) for (const ip of setElements(st.nft, s[1]!)) assert.ok(ip.startsWith(prefix), `${s[1]} holds ${ip}`);
  }
  // Each network's machines reach each other; A's rule allows 5432/tcp from default to db, and
  // ping follows access. An "any" rule needs no ping line.
  assert.deepEqual(accepts(st.nft, 'acct_1'), [
    '4.1,4.3 > 4.1,4.3',
    '4.2,4.4 > 4.2,4.4',
    '4.1,4.3 > 4.2,4.4 ct protocol tcp ct original proto-dst { 5432 }',
    '4.1,4.3 > 4.2,4.4 ct protocol icmp',
  ]);
  // B's "pg" is B's machine, not A's.
  assert.deepEqual(accepts(st.nft, 'acct_2'), ['8.1,8.2 > 8.2']);
  // Whatever no rule allows is denied if it starts a connection (counted, then dropped), and dropped if it is what is left of one.
  assert.match(a, /\n\t\tct state new goto denied\n\t\tdrop$/);
  assert.match(chainOf(st.nft, 'denied'), /update @denied_ports \{ ip saddr \. ip daddr \. meta l4proto \. th dport \}\n.*\n\t\tdrop$/);
});

test('ruleset: every packet is checked by who opened its connection, so a change cuts open connections too', () => {
  const st = render(data());
  // Nothing is let through just for being established...
  for (const chain of ['mesh', 'acct_1', 'acct_2']) assert.ok(!chainOf(st.nft, chain).includes('established'), `no blanket accept for established connections in ${chain}`);
  // ...and every accept names the connection's original direction, which a reply shares,
  // or for TCP its reply direction, never on a SYN (a connection that came back from a direct path the far end first).
  for (const chain of ['acct_1', 'acct_2'])
    for (const line of chainOf(st.nft, chain).split('\n').filter((l) => l.includes('accept')))
      assert.match(line, /^\t\tct original ip saddr @\S+ ct original ip daddr @\S+ |^\t\tct reply ip saddr @\S+ ct reply ip daddr @\S+ ct protocol tcp .*tcp flags & syn == 0 accept$/);
  assert.match(chainOf(st.nft, 'acct_1'), /ct reply ip saddr @\S+ ct reply ip daddr @\S+ ct protocol tcp ct reply proto-dst \{ 5432 \} tcp flags & syn == 0 accept/);
  assert.match(chainOf(st.nft, 'acct_2'), /ct reply ip saddr @\S+ ct reply ip daddr @\S+ ct protocol tcp tcp flags & syn == 0 accept/);
  // So once the rule is gone, its connections stop at the next packet, replies included.
  const d = data();
  d.rules = d.rules.filter((r) => r.id !== 'r1');
  assert.deepEqual(accepts(render(d).nft, 'acct_1'), ['4.1,4.3 > 4.1,4.3', '4.2,4.4 > 4.2,4.4']);
});

test('ruleset: an isolated network is cut off from every other network, whatever the rules say; its machines still reach each other', () => {
  const d = data();
  d.networks.find((n) => n.sub === 'A' && n.name === 'db')!.isolated = true;
  d.rules.push({ id: 'r3', sub: 'A', from: '*', to: 'node:laptop', ports: ['22/tcp'], createdAt: '' });
  d.rules.push({ id: 'r4', sub: 'A', from: 'node:pg', to: 'node:pg2', ports: ['80/tcp'], createdAt: '' });
  // r1 (default to db) waits; "*" to laptop leaves db's machines out; db's own machines still reach each other.
  assert.deepEqual(accepts(render(d).nft, 'acct_1'), [
    '4.1,4.3 > 4.1,4.3',
    '4.2,4.4 > 4.2,4.4',
    '4.1,4.3 > 4.1 ct protocol tcp ct original proto-dst { 22 }',
    '4.1,4.3 > 4.1 ct protocol icmp',
  ]);
  const allow = allowances('A', d, Object.values(d.nodes));
  assert.ok(!mayTalk(allow, '100.80.4.1', '100.80.4.2'));
  assert.ok(mayTalk(allow, '100.80.4.2', '100.80.4.4'));
  // B's network of the same name isn't touched.
  assert.deepEqual(accepts(render(d).nft, 'acct_2'), ['8.1,8.2 > 8.2']);
});

test('ruleset: suspended accounts are left out, switched-off machines keep their peer but are dropped first; caps apply only to capped accounts', () => {
  const d = data();
  d.nodes.nb!.disabled = true;
  let st = render(d, ['B']);
  // The switched-off machine keeps its WireGuard peer, so switching it back on needs no new handshake...
  assert.deepEqual(st.peers.map((p) => p.allowedIps[0]), ['100.80.4.1/32', '100.80.4.2/32', '100.80.4.3/32', '100.80.4.4/32']);
  assert.ok(!st.nft.includes('acct_2'));
  // ...and the mesh chain drops its traffic both ways before anything else.
  assert.deepEqual(setElements(st.nft, 'disabled'), ['100.80.4.2']);
  const mesh = chainOf(st.nft, 'mesh');
  assert.ok(mesh.indexOf('ip saddr @disabled drop') >= 0 && mesh.indexOf('ip saddr @disabled drop') < mesh.indexOf('vmap'));
  assert.ok(mesh.includes('ip daddr @disabled drop'));
  // Nor is it in any rule's set.
  for (const m of chainOf(st.nft, 'acct_1').matchAll(/@(a1_s\d+)/g)) assert.ok(!setElements(st.nft, m[1]!).includes('100.80.4.2'));
  assert.ok(!st.nft.includes('limit rate over'));
  assert.ok(!chainOf(render(data()).nft, 'mesh').includes('@disabled'));
  st = render(data(), [], 8000);
  assert.equal(st.nft.match(/limit rate over 1000000 bytes\/second/g)?.length, 2);
  assert.ok(st.nft.includes('100.80.4.0/22 : jump rate_0'));
  assert.ok(st.nft.includes('100.80.4.0/22 : jump receive_0'));
  assert.ok(st.nft.includes('ip saddr != { 100.80.4.0/22 } goto rate_0'));
  assert.ok(st.nft.includes('100.80.8.0/22 : jump rate_1'));
  assert.ok(st.nft.includes('priority filter + 1'));
});

test('ruleset: an assist guest is reachable on 22/tcp from its session\'s helpers only while connected, and not from an isolated network', () => {
  const d = data();
  d.nodes.ng = { id: 'ng', sub: 'A', name: 'guest-abc', kind: 'assist', network: '', address: '100.80.4.9', publicKey: WG(9), tokenHash: '', disabled: false, createdAt: '' };
  d.sessions.s1 = { id: 's1', sub: 'A', ownerName: 'x', pageHash: '', codeId: 'c', nodeId: 'ng', state: 'connected', from: ['node:laptop', 'db'], sshKeys: [], forwards: [], expiresAt: '', createdAt: '', events: [] };
  const lines = accepts(render(d).nft, 'acct_1');
  assert.ok(lines.includes('4.1 > 4.9 ct protocol tcp ct original proto-dst { 22 }'));
  assert.ok(lines.includes('4.2,4.4 > 4.9 ct protocol tcp ct original proto-dst { 22 }'));
  // "*" never includes guests, so one guest can't reach another, and guests start nothing.
  assert.ok(!lines.some((l) => l.startsWith('4.9') || /,4\.9|4\.9,/.test(l)));
  // An isolated network is cut off from guests too.
  d.networks.find((n) => n.sub === 'A' && n.name === 'db')!.isolated = true;
  assert.ok(!accepts(render(d).nft, 'acct_1').some((l) => l.startsWith('4.2,4.4 > 4.9')));
  d.sessions.s1!.state = 'ended';
  assert.ok(!accepts(render(d).nft, 'acct_1').some((l) => l.includes('{ 22 }')));
});

test('a machine\'s own filter: what may come in to it, from the same allowances as the hub\'s', () => {
  const d = data();
  const allow = allowances('A', d, Object.values(d.nodes));
  assert.deepEqual(inboundFor('100.80.4.2', allow), [
    { from: ['100.80.4.4'], ports: [{ proto: 'any' }] },
    { from: ['100.80.4.1', '100.80.4.3'], ports: [{ proto: 'tcp', from: 5432, to: 5432 }, { proto: 'icmp' }] },
  ]);
  // Rules are one way: db may not start anything at laptop beyond what laptop's network-mate allows.
  assert.deepEqual(inboundFor('100.80.4.1', allow), [{ from: ['100.80.4.3'], ports: [{ proto: 'any' }] }]);
});

test('ports: the forms owners write, and readable refusals', () => {
  assert.deepEqual(parsePort('any'), { proto: 'any' });
  assert.deepEqual(parsePort('icmp'), { proto: 'icmp' });
  assert.deepEqual(parsePort('22'), { proto: 'tcpudp', from: 22, to: 22 });
  assert.deepEqual(parsePort('53/udp'), { proto: 'udp', from: 53, to: 53 });
  assert.deepEqual(parsePort('8000-8100/tcp'), { proto: 'tcp', from: 8000, to: 8100 });
  for (const bad of ['0', '70000', '22/sctp', '100-50', 'ssh', '22,23']) assert.throws(() => parsePort(bad), /is not a port/);
});

test('conntrack: lines become flows, with the entry id (not icmp\'s own id) and both directions\' counters', () => {
  const n = parseConntrack('    [NEW] tcp      6 120 SYN_SENT src=100.80.4.1 dst=100.80.4.2 sport=40000 dport=5432 [UNREPLIED] src=100.80.4.2 dst=100.80.4.1 sport=5432 dport=40000 id=3001', 1);
  assert.deepEqual(n, { ctid: 3001, event: 'new', at: 1, proto: 'tcp', src: '100.80.4.1', dst: '100.80.4.2', dport: 5432 });
  const d = parseConntrack(' [DESTROY] tcp      6 src=100.80.4.1 dst=100.80.4.2 sport=40000 dport=5432 packets=7 bytes=420 src=100.80.4.2 dst=100.80.4.1 sport=5432 dport=40000 packets=5 bytes=9000 [ASSURED] id=3001', 2);
  assert.equal(d?.event, 'destroy');
  assert.deepEqual([d?.packetsOut, d?.bytesOut, d?.packetsIn, d?.bytesIn], [7, 420, 5, 9000]);
  const icmp = parseConntrack('    [NEW] icmp     1 30 src=100.80.4.1 dst=100.80.4.2 type=8 code=0 id=17 [UNREPLIED] src=100.80.4.2 dst=100.80.4.1 type=0 code=0 id=17 id=4242');
  assert.equal(icmp?.ctid, 4242);
  assert.equal(parseConntrack('conntrack v1.4.9: 2 flow events have been shown.'), undefined);
});

// --- the API ----------------------------------------------------------------------------

test('without HUB_ENDPOINT the hub answers 501, and until the agent checks in machines are told to wait', async () => {
  const p = people();
  const pub = await listen(p.handler(undefined, new ClientBuilds()));
  try {
    const key = await p.keyFor('u');
    assert.equal((await fetch(`${pub.url}/v1/hub`, { headers: { authorization: `Bearer ${key}` } })).status, 501);
    assert.equal((await fetch(`${pub.url}/hub/v1/join`, { method: 'POST', body: '{}' })).status, 501);
  } finally {
    await pub.close();
  }
  const t = await setup({ ready: false });
  try {
    const key = await t.keyFor('u');
    const code = (await t.call('/v1/hub/codes', key, 'POST', {})).body.code;
    const r = await t.join(code, 1);
    assert.equal(r.status, 503);
    assert.equal((await t.call('/v1/hub', key)).body.ready, false);
  } finally {
    await t.pub.close();
  }
});

test('VLAN colors survive unrelated edits and can be reset without changing policy', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('owner');
    const put = (body: object) => t.call('/v1/hub/networks/studio', key, 'PUT', body);
    const made = await put({ color: '#AABbF0', isolated: true, enforce: true });
    assert.equal(made.body.color, '#aabbf0');
    for (const color of ['red', '#000', '#ffaa00;display:none', 10, false]) {
      assert.equal((await put({ color })).status, 400);
    }
    const edited = (await put({ description: 'Studio' })).body;
    assert.equal(edited.color, '#aabbf0');
    const reset = (await put({ color: null })).body;
    assert.equal(reset.color, undefined);
    assert.deepEqual({ ...reset, color: edited.color }, edited);
  } finally {
    await t.pub.close();
  }
});

test('join codes: one command or a typed code puts a machine on a network; single use unless asked; private key never sent', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('owner');
    assert.equal((await t.call('/v1/hub/networks/servers', key, 'PUT', { description: 'home servers' })).status, 201);
    const c = await t.call('/v1/hub/codes', key, 'POST', { network: 'servers', name: 'nas' });
    assert.equal(c.status, 201);
    assert.match(c.body.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(c.body.commands.unix, `curl -fsSL https://services.test/j/${c.body.code} | sudo sh`);
    assert.ok(!JSON.stringify(t.store.view.hub.codes).includes(c.body.code), 'codes are kept hashed');

    // Typed loosely: lower case, spaces.
    const j = await t.join(c.body.code.toLowerCase().replace(/-/g, ' '), 1);
    assert.equal(j.status, 201);
    assert.match(j.body.token, /^shebang_node_/);
    assert.deepEqual(j.body.node, { id: j.body.node.id, name: 'nas', kind: 'device', network: 'servers', address: '100.80.17.1', disabled: false });
    assert.deepEqual(j.body.hub, { publicKey: WG(200), endpoint: 'hub.test:51820', address: '100.80.0.1', allowedIps: ['100.80.16.0/20', '100.80.0.1/32'] });
    assert.equal((await t.join(c.body.code, 2)).status, 404, 'used up');

    // A code for several machines (an agent deploying a fleet); names come from hostnames, kept unique.
    const many = await t.call('/v1/hub/codes', key, 'POST', { uses: 2, ttlMinutes: 600 });
    assert.equal((await t.call('/v1/hub/codes', key, 'POST', { uses: 2, name: 'x' })).status, 400);
    const a = await t.join(many.body.code, 3, { hostname: 'web.local' });
    const b = await t.join(many.body.code, 4, { hostname: 'web' });
    assert.deepEqual([a.body.node.name, b.body.node.name, a.body.node.network], ['web', 'web-2', 'default']);
    assert.equal((await t.join(many.body.code, 5)).status, 404);
    assert.equal((await t.call('/v1/hub/codes', key)).body.codes.length, 0);
    // The same key can't join twice.
    const again = await t.call('/v1/hub/codes', key, 'POST', {});
    assert.equal((await t.join(again.body.code, 3)).status, 409);

    // The machine's own view, and leaving.
    const cfg = await t.call('/hub/v1/node', j.body.token);
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.node.name, 'nas');
    assert.ok(cfg.body.etag);
    assert.equal((await t.call('/hub/v1/node', 'shebang_node_nope')).status, 410);
    assert.equal((await t.call('/hub/v1/node', j.body.token, 'DELETE')).status, 200);
    assert.equal((await t.call('/hub/v1/node', j.body.token)).status, 410);
  } finally {
    await t.pub.close();
  }
});

test('names: each machine gets its account\'s machines by name, kept current; other accounts are left out', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('owner');
    const code = async (name: string) => (await t.call('/v1/hub/codes', key, 'POST', { name })).body.code;
    const nas = await t.join(await code('nas'), 1);
    const web = await t.join(await code('web'), 2);
    const other = await t.join((await t.call('/v1/hub/codes', await t.keyFor('someone-else'), 'POST', { name: 'theirs' })).body.code, 3);
    const cfg = (await t.call('/hub/v1/node', nas.body.token)).body;
    assert.deepEqual(cfg.dns, {
      domain: 'mesh.internal',
      also: ['tubs.internal'],
      records: [
        { name: 'nas', address: nas.body.node.address },
        { name: 'web', address: web.body.node.address },
      ],
    });
    assert.deepEqual((await t.call('/hub/v1/node', other.body.token)).body.dns.records.map((r: { name: string }) => r.name), ['theirs']);
    const view = (await t.call('/v1/hub', key)).body;
    assert.deepEqual(view.dns, { domain: 'mesh.internal', also: ['tubs.internal'] });
    assert.equal(view.nodes.find((n: { name: string }) => n.name === 'web').dnsName, 'web.mesh.internal');
    // A rename reaches the other machines' configs (a new etag, so their long poll returns).
    assert.equal((await t.call('/v1/hub/nodes/web', key, 'PATCH', { name: 'www' })).status, 200);
    const after = (await t.call('/hub/v1/node', nas.body.token)).body;
    assert.notEqual(after.etag, cfg.etag);
    assert.deepEqual(after.dns.records.map((r: { name: string }) => r.name), ['nas', 'www']);
  } finally {
    await t.pub.close();
  }
});

test('projects: a machine says its project by its own token; its siblings reach it by part name, and clashes are left out', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('owner');
    const code = async (name: string) => (await t.call('/v1/hub/codes', key, 'POST', { name })).body.code;
    const db = await t.join(await code('db-home'), 1);
    const web = await t.join(await code('web-office'), 2);
    const lone = await t.join(await code('lone-home'), 3);
    const other = await t.join((await t.call('/v1/hub/codes', await t.keyFor('someone-else'), 'POST', { name: 'db-theirs' })).body.code, 4);
    const tok = { db: db.body.token, web: web.body.token, lone: lone.body.token, other: other.body.token };
    const names = async (token: string) => (await t.call('/hub/v1/node', token)).body.dns.records.map((r: { name: string }) => r.name);

    // No project yet: machine names only.
    assert.deepEqual((await t.call('/hub/v1/node/project', tok.db)).body, { project: null, parts: [], clashes: [] });
    const before = (await t.call('/hub/v1/node', tok.web)).body.etag;

    // Bad input is refused, readable.
    assert.equal((await t.call('/hub/v1/node/project', tok.db, 'PUT', { name: 'Notes!', part: 'db' })).status, 400);
    assert.equal((await t.call('/hub/v1/node/project', tok.db, 'PUT', { name: 'notes', part: 'db.x' })).status, 400);
    assert.equal((await t.call('/hub/v1/node/project', undefined, 'PUT', { name: 'notes', part: 'db' })).status, 401);

    // Two parts of notes, on two instances; the other account's db says notes too.
    const set = await t.call('/hub/v1/node/project', tok.db, 'PUT', { name: 'notes', part: 'db', place: 'home' });
    assert.equal(set.status, 200);
    assert.equal(set.body.project, 'notes');
    await t.call('/hub/v1/node/project', tok.web, 'PUT', { name: 'notes', part: 'web', place: 'office' });
    await t.call('/hub/v1/node/project', tok.other, 'PUT', { name: 'notes', part: 'db', place: 'theirs' });

    // Each part reaches the other by part name; a machine outside the project doesn't get the aliases.
    assert.deepEqual(await names(tok.web), ['db', 'db-home', 'lone-home', 'web', 'web-office']);
    assert.deepEqual(await names(tok.db), ['db', 'db-home', 'lone-home', 'web', 'web-office']);
    assert.deepEqual(await names(tok.lone), ['db-home', 'lone-home', 'web-office']);
    assert.deepEqual(await names(tok.other), ['db', 'db-theirs']);
    assert.notEqual((await t.call('/hub/v1/node', tok.web)).body.etag, before, 'siblings see the change at their next poll');
    const dbAddr = db.body.node.address;
    assert.equal((await t.call('/hub/v1/node', tok.web)).body.dns.records.find((r: { name: string }) => r.name === 'db').address, dbAddr);

    // The project's parts, wherever they run; only the account's own.
    const view = (await t.call('/hub/v1/node/project', tok.web)).body;
    assert.equal(view.project, 'notes');
    assert.deepEqual(view.parts.map((p: { part: string; place: string; machine: string; self: boolean }) => [p.part, p.place, p.machine, p.self]), [
      ['db', 'home', 'db-home', false],
      ['web', 'office', 'web-office', true],
    ]);
    assert.deepEqual(view.clashes, []);
    assert.equal((await t.call('/v1/hub', key)).body.nodes.find((n: { name: string }) => n.name === 'db-home').project.part, 'db');

    // A second machine claiming part db: neither gets the alias, and the clash is named.
    await t.call('/hub/v1/node/project', tok.lone, 'PUT', { name: 'notes', part: 'db', place: 'home' });
    assert.deepEqual(await names(tok.web), ['db-home', 'lone-home', 'web', 'web-office']);
    assert.deepEqual((await t.call('/hub/v1/node/project', tok.web)).body.clashes, ['db']);

    // A part named like a machine is left to the machine.
    await t.call('/hub/v1/node/project', tok.lone, 'PUT', { name: 'notes', part: 'web-office' });
    assert.equal((await t.call('/hub/v1/node', tok.db)).body.dns.records.filter((r: { name: string }) => r.name === 'web-office').length, 1);

    // Leaving the project takes the aliases away; leaving the hub does too.
    await t.call('/hub/v1/node/project', tok.lone, 'PUT', { name: null });
    assert.equal((await t.call('/hub/v1/node/project', tok.lone)).body.project, null);
    assert.deepEqual(await names(tok.web), ['db', 'db-home', 'lone-home', 'web', 'web-office']);
    assert.equal((await t.call('/hub/v1/node', tok.db, 'DELETE')).status, 200);
    assert.deepEqual(await names(tok.web), ['lone-home', 'web', 'web-office']);
  } finally {
    await t.pub.close();
  }
});

test('wrong codes are limited per address', async () => {
  const t = await setup();
  try {
    for (let i = 0; i < 20; i++) assert.equal((await t.join('AAAA-AAAA-AAAA', 1)).status, 404);
    assert.equal((await t.join('AAAA-AAAA-AAAA', 1)).status, 429);
  } finally {
    await t.pub.close();
  }
});

test('rules: checked against the account\'s own networks and machines; they follow renames and go with removed machines', async () => {
  const t = await setup();
  try {
    const a = await t.keyFor('a');
    const b = await t.keyFor('b');
    await t.call('/v1/hub/networks/db', a, 'PUT', {});
    const code = (await t.call('/v1/hub/codes', a, 'POST', { network: 'db', name: 'pg' })).body.code;
    const pg = (await t.join(code, 1)).body;
    await t.call('/v1/hub/networks/db', b, 'PUT', {});

    let r = await t.call('/v1/hub/rules', a, 'POST', { from: 'default', to: 'node:pg', ports: ['5432/tcp'] });
    assert.equal(r.status, 201);
    // B can't name A's machine: names are looked up in B's account.
    r = await t.call('/v1/hub/rules', b, 'POST', { from: 'default', to: 'node:pg' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /no machine named pg/);
    for (const bad of [{ from: 'nope', to: 'db' }, { from: 'db', to: 'db', ports: ['ssh'] }, { from: 'db' }, { from: 'node:pg', to: 'node:pg' }]) assert.equal((await t.call('/v1/hub/rules', a, 'POST', bad)).status, 400);
    // A whole list is checked before anything changes.
    r = await t.call('/v1/hub/rules', a, 'PUT', { rules: [{ from: 'db', to: 'default' }, { from: 'db', to: 'missing' }] });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /rules\[1\]\.to/);
    assert.equal((await t.call('/v1/hub/rules', a)).body.rules.length, 1);

    // B sees nothing of A's, and can't change it.
    const bv = (await t.call('/v1/hub', b)).body;
    assert.deepEqual(bv.nodes, []);
    assert.equal(bv.block, '100.80.32.0/20');
    assert.equal((await t.call(`/v1/hub/nodes/${pg.node.id}`, b, 'PATCH', { disabled: true })).status, 404);
    assert.equal((await t.call(`/v1/hub/nodes/${pg.node.id}`, b, 'DELETE')).status, 404);

    // Renaming carries the rule along; removing the machine removes it.
    assert.equal((await t.call('/v1/hub/nodes/pg', a, 'PATCH', { name: 'postgres' })).status, 200);
    assert.equal((await t.call('/v1/hub/rules', a)).body.rules[0].to, 'node:postgres');
    assert.equal((await t.call('/v1/hub/networks/db', a, 'DELETE')).status, 409, 'a machine is on it');
    assert.equal((await t.call('/v1/hub/nodes/postgres', a, 'DELETE')).status, 200);
    assert.deepEqual((await t.call('/v1/hub/rules', a)).body.rules, []);
    assert.equal((await t.call('/v1/hub/networks/db', a, 'DELETE')).status, 200);
    assert.equal((await t.call('/v1/hub/networks/default', a, 'DELETE')).status, 409);
    assert.equal((await t.call('/v1/hub/networks/assist', a, 'PUT', {})).status, 400);
  } finally {
    await t.pub.close();
  }
});

test('the agent\'s long poll returns as soon as something changes, and its state drops switched-off machines', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('a');
    const first = await t.hub.pollAgent(undefined, 0);
    const waiting = t.hub.pollAgent(first.version, 10_000);
    const started = Date.now();
    const code = (await t.call('/v1/hub/codes', key, 'POST', {})).body.code;
    const j = await t.join(code, 1);
    const next = await waiting;
    assert.ok(Date.now() - started < 2000);
    assert.notEqual(next.version, first.version);
    assert.equal(next.state.peers.length, 1);
    await t.call(`/v1/hub/nodes/${j.body.node.id}`, key, 'PATCH', { disabled: true });
    const off = (await t.hub.pollAgent(undefined, 0)).state;
    assert.equal(off.peers.length, 1, 'the peer stays');
    assert.deepEqual(setElements(off.nft, 'disabled'), [j.body.node.address]);
    // The agent's round-trip times show on the machine, and are kept while a report has none.
    const now = Math.floor(Date.now() / 1000);
    t.hub.agentReport({ peers: [{ publicKey: WG(1), lastHandshake: now, rx: 1, tx: 1, rttMs: 4.237 }] });
    t.hub.agentReport({ peers: [{ publicKey: WG(1), lastHandshake: now, rx: 2, tx: 2 }] });
    const nodes = (await t.call('/v1/hub/nodes', key)).body.nodes;
    assert.equal(nodes[0].latencyMs, 4.24);
    assert.equal((await t.call('/hub/v1/node', j.body.token)).body.node.disabled, true);
  } finally {
    await t.pub.close();
  }
});

test('an IPv6 peer gets the head address only for internally enrolled local tubs', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('a');
    t.hub.cfg.endpoint = '[2001:db8::1]:51820';
    const local = await t.hub.createCode({ sub: 'a' }, { name: 'local', deviceType: 'tub' }, true);
    await t.join(local.code, 1);
    const remote = await t.join((await t.call('/v1/hub/codes', key, 'POST', {})).body.code, 2);
    // Owner-supplied labels and extra request fields cannot claim host placement.
    await t.join((await t.call('/v1/hub/codes', key, 'POST', { name: 'other', deviceType: 'tub', onHead: true })).body.code, 3);
    for (const n of Object.values(t.store.view.hub.nodes)) await t.hub.pollConfig(n, undefined, 0, 'direct,direct-ipv6');
    t.hub.agentReport({ peers: ['10.1.0.4:41001', '[2001:db8::2]:41002', '10.1.0.5:41003'].map((endpoint, i) =>
      ({ endpoint, publicKey: WG(i + 1), lastHandshake: Math.floor(Date.now() / 1000), rx: 1, tx: 1 })) });
    const peers = (await t.call('/hub/v1/node?caps=direct,direct-ipv6', remote.body.token)).body.direct.peers;
    assert.deepEqual(peers.find((p: { name: string }) => p.name === 'local').endpoints, ['[2001:db8::1]:41001', '10.1.0.4:41001']);
    assert.deepEqual(peers.find((p: { name: string }) => p.name === 'other').endpoints, ['10.1.0.5:41003']);
  } finally {
    await t.pub.close();
  }
});

test('direct paths: machines that can, and may reach each other, get each other as peers; the rest go through the hub', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('a');
    await t.call('/v1/hub/networks/db', key, 'PUT', {});
    const codeFor = async (network: string, name: string) => (await t.call('/v1/hub/codes', key, 'POST', { network, name })).body.code;
    const laptop = await t.join(await codeFor('default', 'laptop'), 1);
    const desk = await t.join(await codeFor('default', 'desk'), 2);
    const pg = await t.join(await codeFor('db', 'pg'), 3);
    const cfg = async (m: { body: { token: string } }, caps = 'direct') => (await t.call(`/hub/v1/node?caps=${caps}`, m.body.token)).body;
    const now = Math.floor(Date.now() / 1000);
    const seen = (eps: Record<number, string>) => t.hub.agentReport({ peers: Object.entries(eps).map(([n, endpoint]) => ({ publicKey: WG(Number(n)), endpoint, lastHandshake: now, rx: 1, tx: 1 })) });

    // An old shebang-mesh (no caps) goes through the hub, and says why.
    let c = await cfg(laptop, '');
    assert.equal(c.direct.reason, 'client');
    assert.deepEqual(c.direct.peers, []);
    // Its own filter: its network-mate may reach it on anything.
    assert.deepEqual(c.filter, { address: laptop.body.node.address, hub: '100.80.0.1', inbound: [{ from: [desk.body.node.address], ports: [{ proto: 'any' }] }] });

    // Both can, both are online at the address the hub sees: each gets the other, with that address.
    await cfg(laptop);
    await cfg(desk);
    await cfg(pg);
    seen({ 1: '203.0.113.5:41000', 2: '[2001:db8::7]:51820', 3: '198.51.100.7:40001' });
    assert.deepEqual((await cfg(laptop)).direct.peers, [], 'IPv4-only clients stay on the hub');
    assert.deepEqual((await cfg(laptop, 'direct,direct-ipv6')).direct.peers[0].endpoints, ['[2001:db8::7]:51820']);
    seen({ 1: '203.0.113.5:41000', 2: '198.51.100.7:51820', 3: '198.51.100.7:40001' });
    c = await cfg(laptop);
    assert.equal(c.direct.keepalive, 5);
    assert.deepEqual(c.direct.peers, [{ id: desk.body.node.id, name: 'desk', publicKey: WG(2), address: desk.body.node.address, endpoints: ['198.51.100.7:51820'] }]);
    // pg is on another network with no rule: no direct peer, as there is nothing to carry.
    assert.ok(!c.direct.peers.some((p: { name: string }) => p.name === 'pg'));

    // A rule from default to db: laptop and pg may now talk, so they get each other.
    await t.call('/v1/hub/rules', key, 'POST', { from: 'default', to: 'db', ports: ['5432/tcp'] });
    assert.deepEqual((await cfg(pg)).filter.inbound, [{ from: [laptop.body.node.address, desk.body.node.address], ports: [{ proto: 'tcp', from: 5432, to: 5432 }, { proto: 'icmp' }] }]);
    // desk and pg share a public address: they are told each other's LAN addresses first.
    t.hub.nodeReport(t.hub.nodeByToken(pg.body.token), { listenPort: 40001, lan: ['192.168.1.20', '8.8.8.8'], peers: [] });
    const deskPeers = (await cfg(desk)).direct.peers;
    assert.deepEqual(deskPeers.find((p: { name: string }) => p.name === 'pg').endpoints, ['192.168.1.20:40001', '198.51.100.7:40001'], 'LAN first, and only private addresses');
    assert.deepEqual((await cfg(laptop)).direct.peers.find((p: { name: string }) => p.name === 'pg').endpoints, ['198.51.100.7:40001'], 'no LAN addresses across public addresses');

    // One cable, independently of the implicit same-VLAN grant and the link to db.
    const pair = { from: 'node:laptop', to: 'node:desk', ports: ['22/tcp'], bothWays: true };
    const link = (await t.call('/v1/hub/rules', key, 'POST', pair)).body;
    const route = '/v1/hub/rules/' + link.id + '/route';
    assert.equal((await t.call(route, key, 'PUT', { viaHub: 'no' })).status, 400);
    assert.equal((await t.call(route, await t.keyFor('other'), 'PUT', { viaHub: true })).status, 404);
    const old = await cfg(laptop);
    assert.equal((await t.call(route, key, 'PUT', { viaHub: true })).status, 200);
    assert.deepEqual((await cfg(laptop)).direct.peers.map((p: { name: string }) => p.name), ['pg']);
    assert.deepEqual((await cfg(desk)).direct.peers.map((p: { name: string }) => p.name), ['pg']);
    assert.deepEqual((await cfg(laptop)).filter, old.filter);
    await t.call('/v1/hub/rules', key, 'POST', { ...pair, ports: ['443/tcp'], bothWays: false });
    const routed = (await t.call('/v1/hub', key)).body.rules.filter((r: {viaHub?: boolean}) => r.viaHub);
    assert.equal(routed.length, 3);
    assert.equal((await t.call(route, key, 'PUT', { viaHub: false })).status, 200);
    assert.deepEqual((await cfg(laptop)).direct, old.direct);
    for (const rule of routed) await t.call('/v1/hub/rules/' + rule.id, key, 'DELETE');

    // Enforcing rules on db puts pg back through the hub, and its peers drop it at once.
    const before = (await cfg(laptop)).etag;
    const waiting = t.call(`/hub/v1/node?caps=direct&etag=${before}&wait=10`, laptop.body.token);
    const started = Date.now();
    assert.equal((await t.call('/v1/hub/networks/db', key, 'PUT', { enforce: true })).body.enforce, true);
    const woke = (await waiting).body;
    assert.ok(Date.now() - started < 2000, 'the waiting machine hears at once');
    assert.ok(!woke.direct.peers.some((p: { name: string }) => p.name === 'pg'));
    assert.equal((await cfg(pg)).direct.reason, 'enforced');
    const pgView = (await t.call('/v1/hub/nodes', key)).body.nodes.find((n: { name: string }) => n.name === 'pg');
    assert.equal(pgView.direct.relay, 'enforced');

    // A machine moving (a new address seen at the hub) wakes the machines that have it as a peer.
    const tag = (await cfg(laptop)).etag;
    const moved = t.call(`/hub/v1/node?caps=direct&etag=${tag}&wait=10`, laptop.body.token);
    const t0 = Date.now();
    seen({ 1: '203.0.113.5:41000', 2: '198.51.100.9:51820', 3: '198.51.100.7:40001' });
    assert.deepEqual((await moved).body.direct.peers[0].endpoints, ['198.51.100.9:51820']);
    assert.ok(Date.now() - t0 < 2000);

    // What machines send each other directly shows in the live traffic, counted once, and apart from the hub's.
    const report = (m: { body: { token: string } }, peer: number, tx: number, rx: number) =>
      t.call('/hub/v1/node/report', m.body.token, 'POST', { listenPort: 41000, lan: [], peers: [{ publicKey: WG(peer), state: 'direct', endpoint: '198.51.100.9:51820', lastHandshake: now, rx, tx }] });
    await report(laptop, 2, 1000, 500);
    await report(desk, 1, 500, 1000);
    // Machines report every 5 s; closer than 2 s apart, a report is ignored.
    await report(laptop, 2, 1000 + 5, 500 + 5);
    await new Promise((r) => setTimeout(r, 2100));
    await report(laptop, 2, 1000 + 700_000, 500 + 70_000);
    await report(desk, 1, 500 + 70_000, 1000 + 700_000);
    t.hub.agentReport({ traffic: [{ src: laptop.body.node.address, dst: pg.body.node.address, proto: 'tcp', dport: 5432, bytesOut: 7000, bytesIn: 0, packetsOut: 5, packetsIn: 0 }] });
    const live = (await t.call('/v1/hub/traffic', key)).body;
    const direct = live.links.find((l: { via: string }) => l.via === 'direct');
    assert.equal(direct.from.node, 'laptop');
    // Less what a pair sends just to stay direct (probes, their rejections and keepalives, 100 B/s).
    assert.ok(direct.bytes.out <= 700_000 && direct.bytes.out > 700_000 - 400, JSON.stringify(direct.bytes));
    assert.ok(direct.bytes.in <= 70_000 && direct.bytes.in > 70_000 - 400, JSON.stringify(direct.bytes));
    assert.equal(live.links.find((l: { via: string }) => l.via === 'hub').to.node, 'pg');
    assert.equal(live.totals.bps, live.totals.hubBps + live.totals.directBps);
    assert.equal(live.totals.directBps, Math.round((direct.bytes.out + direct.bytes.in) / 7));
    assert.equal(live.totals.hubBps, 1000);
    const laptopView = (await t.call('/v1/hub/nodes', key)).body.nodes.find((n: { name: string }) => n.name === 'laptop');
    assert.deepEqual(laptopView.direct.peers, [{ id: desk.body.node.id, state: 'direct', endpoint: '198.51.100.9:51820' }]);
    assert.ok(laptopView.outBps > laptopView.inBps && laptopView.outBps > 0);
    // An idle pair, sending only probes, moves nothing.
    await new Promise((r) => setTimeout(r, 2100));
    await report(laptop, 2, 1000 + 700_000 + 200, 500 + 70_000 + 200);
    const idle = (await t.call('/v1/hub/traffic', key)).body.links.find((l: { via: string }) => l.via === 'direct');
    assert.deepEqual(idle.bytes, direct.bytes);

    // A machine's own filter reports what it stopped, but only attempts at itself from its own account.
    await t.call('/hub/v1/node/report', pg.body.token, 'POST', { peers: [], denied: [
      { src: desk.body.node.address, dst: pg.body.node.address, proto: 'tcp', dport: 22, packets: 3, bytes: 180 },
      { src: '100.80.99.1', dst: pg.body.node.address, proto: 'tcp', dport: 22, packets: 1, bytes: 60 },
      { src: desk.body.node.address, dst: laptop.body.node.address, proto: 'tcp', dport: 22, packets: 1, bytes: 60 },
    ] });
    const denied = (await t.call('/v1/hub/flows?verdict=denied', key)).body.flows;
    assert.deepEqual(denied.map((f: { from: { node: string }; to: { node: string }; port: number }) => [f.from.node, f.to.node, f.port]), [['desk', 'pg', 22]]);
  } finally {
    await t.pub.close();
  }
});

test('flows: the agent\'s reports become each account\'s own flow log', async () => {
  const t = await setup();
  try {
    const a = await t.keyFor('a');
    const b = await t.keyFor('b');
    const c1 = (await t.call('/v1/hub/codes', a, 'POST', { uses: 2 })).body.code;
    await t.join(c1, 1, { hostname: 'laptop' });
    await t.join(c1, 2, { hostname: 'pg' });
    const cb = (await t.call('/v1/hub/codes', b, 'POST', {})).body.code;
    await t.join(cb, 3, { hostname: 'pc' });
    const now = Date.now();
    const r = t.hub.agentReport({
      peers: [{ publicKey: WG(1), endpoint: '203.0.113.5:40000', lastHandshake: Math.floor(now / 1000), rx: 10, tx: 20 }],
      flows: [
        { ctid: 7, event: 'new', at: now, proto: 'tcp', src: '100.80.16.1', dst: '100.80.16.2', dport: 5432 },
        { ctid: 7, event: 'destroy', at: now + 1000, proto: 'tcp', src: '100.80.16.1', dst: '100.80.16.2', dport: 5432, packetsOut: 3, bytesOut: 300, packetsIn: 2, bytesIn: 5000 },
      ],
      denied: [{ src: '100.80.32.1', dst: '100.80.16.2', proto: 'tcp', dport: 22, packets: 4, bytes: 240 }],
    });
    assert.deepEqual(r, { flows: 2, denied: 1 });
    const fa = (await t.call('/v1/hub/flows', a)).body.flows;
    assert.equal(fa.length, 1);
    assert.deepEqual([fa[0].verdict, fa[0].from.node, fa[0].to.node, fa[0].port, fa[0].bytes.in, fa[0].open], ['allowed', 'laptop', 'pg', 5432, 5000, false]);
    // The denied attempt came from B's machine: it is B's to see.
    const fb = (await t.call('/v1/hub/flows?verdict=denied', b)).body.flows;
    assert.deepEqual([fb.length, fb[0].from.node, fb[0].to.address, fb[0].packets.out], [1, 'pc', '100.80.16.2', 4]);
    assert.equal(fb[0].to.node, undefined, 'B sees the address it tried, never the name of A\'s machine');
    const nodes = (await t.call('/v1/hub/nodes', a)).body.nodes;
    assert.equal(nodes.find((n: any) => n.name === 'laptop').online, true);
    assert.equal(nodes.find((n: any) => n.name === 'laptop').endpoint, '203.0.113.5:40000');
    assert.equal(nodes.find((n: any) => n.name === 'pg').online, false);
  } finally {
    await t.pub.close();
  }
});

/** Opens the assist page as a browser and returns its cookie and the command's code. */
async function openPage(t: Awaited<ReturnType<typeof setup>>, link: string, cookie?: string) {
  const u = new URL(link);
  const r = await fetch(t.pub.url + u.pathname, { headers: cookie ? { cookie } : {} });
  const html = await r.text();
  const code = /\/a\/([A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}) \| sh/.exec(html)?.[1];
  return { status: r.status, html, code, setCookie: r.headers.get('set-cookie') ?? undefined, csp: r.headers.get('content-security-policy') ?? '', token: u.pathname.split('/')[2]! };
}

test('assist: link, one-time page, scripts, a guest joining with no admin rights, helpers only, E-Stop', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('a');
    const other = await t.keyFor('b');
    // The helper's own machine, on its admin network.
    await t.call('/v1/hub/networks/admin', key, 'PUT', {});
    const helper = (await t.join((await t.call('/v1/hub/codes', key, 'POST', { network: 'admin', name: 'laptop' })).body.code, 1)).body;
    const bystander = (await t.join((await t.call('/v1/hub/codes', key, 'POST', { name: 'tv' })).body.code, 2)).body;

    assert.equal((await t.call('/v1/hub/assist', key, 'POST', { from: ['admin'] })).status, 400, 'no keys yet');
    assert.equal((await t.call('/v1/hub/ssh-keys', key, 'PUT', { keys: ['not a key'] })).status, 400);
    assert.equal((await t.call('/v1/hub/ssh-keys', key, 'PUT', { keys: [SSH_KEY] })).status, 200);
    const made = await t.call('/v1/hub/assist', key, 'POST', { from: ['admin'], ownerName: 'Braven', label: 'Fixing the printer', ttlMinutes: 60, forwards: [{ port: 5900, name: 'Screen sharing' }] });
    assert.equal(made.status, 201);
    assert.match(made.body.link, /^https:\/\/services\.test\/assist\/[A-Za-z0-9_-]{32}$/);
    assert.equal(made.body.session.state, 'waiting');

    // The first browser claims the page and sees the commands; another sees none, but can still stop it.
    const p1 = await openPage(t, made.body.link);
    assert.equal(p1.status, 200);
    assert.ok(p1.code);
    assert.match(p1.html, /Braven wants to help with this computer/);
    assert.match(p1.html, /Screen sharing \(port 5900\)/);
    assert.ok(p1.html.includes(`irm https://services.test/a/${p1.code}.ps1 | iex`));
    assert.match(p1.setCookie!, /sbs_assist=.*Path=\/assist\//);
    assert.match(p1.csp, /script-src 'nonce-/);
    const p2 = await openPage(t, made.body.link);
    assert.equal(p2.code, undefined);
    assert.match(p2.html, /opened on another device first/);
    // The claiming browser reloads: a new code, and the old one stops working.
    const p3 = await openPage(t, made.body.link, p1.setCookie!.split(';')[0]);
    assert.ok(p3.code && p3.code !== p1.code);

    // The scripts behind the commands carry the builds' checksums.
    const sh = await t.call(`/a/${p3.code}`);
    assert.match(sh.text, /"\$bin" assist "\$code" --server "\$server" --remove-dir "\$dir"/);
    assert.match(sh.text, /linux-amd64\) sum=[0-9a-f]{64} ;;/);
    assert.match((await t.call(`/a/${p3.code}.ps1`)).text, /amd64 = '[0-9a-f]{64}'/);
    assert.match((await t.call(`/a/${p1.code}`)).text, /has ended or was already used/);
    assert.match((await t.call('/hub/dl/SHA256SUMS')).text, /shebang-mesh-windows-amd64\.exe/);
    assert.equal((await t.call('/hub/dl/shebang-mesh-linux-amd64')).text, 'build of shebang-mesh-linux-amd64');

    // The guest joins: it must bring its SSH host key.
    assert.equal((await t.join(p3.code!, 9)).status, 400);
    const guest = await t.join(p3.code!, 9, { hostKey: HOST_KEY, os: 'macOS', hostname: 'friends-mac' });
    assert.equal(guest.status, 201);
    assert.equal(guest.body.node.kind, 'assist');
    assert.equal(guest.body.assist.ownerName, 'Braven');
    assert.deepEqual(guest.body.assist.sshKeys, [SSH_KEY]);
    assert.equal(guest.body.pollSeconds, 2);
    // Joined, but until the hub sees its handshake SSH can't reach it yet: the owner is told it is joining.
    assert.equal((await t.call(`/v1/hub/assist/${made.body.session.id}`, key)).body.state, 'joining');
    t.hub.agentReport({ peers: [{ publicKey: WG(9), lastHandshake: Math.floor(Date.now() / 1000), rx: 0, tx: 0 }] });
    const s = (await t.call(`/v1/hub/assist/${made.body.session.id}`, key)).body;
    assert.equal(s.state, 'connected');
    assert.match(guest.body.node.address, /^100\.80\.31\./, 'guests take addresses from the last subnet of the block');
    assert.equal(s.guest.knownHosts, `${guest.body.node.address} ${HOST_KEY}`);
    assert.equal(s.guest.ssh, `ssh -o StrictHostKeyChecking=yes guest@${guest.body.node.address}`);

    // Only the helper's network reaches the guest, and only on 22/tcp.
    const nft = (await t.hub.pollAgent(undefined, 0)).state.nft;
    const m = /ct original ip saddr @(a1_s\d+) ct original ip daddr @(a1_s\d+) ct protocol tcp ct original proto-dst \{ 22 \} accept/.exec(nft)!;
    assert.deepEqual(setElements(nft, m[1]!), [helper.node.address]);
    assert.deepEqual(setElements(nft, m[2]!), [guest.body.node.address]);
    assert.ok(!setElements(nft, m[1]!).includes(bystander.node.address));
    assert.equal((await t.call(`/v1/hub/assist/${made.body.session.id}`, other)).status, 404);

    // SSH activity shows on the page.
    assert.equal((await t.call('/hub/v1/node/events', guest.body.token, 'POST', { type: 'ssh-open', detail: 'helper@laptop' })).status, 200);
    let st = (await t.call(`/assist/${p1.token}/status`)).body;
    assert.deepEqual(st.events.map((e: any) => e.type), ['opened', 'connected', 'ssh-open']);

    // E-Stop: needs the page's header (no plain form posts), ends it at the hub, and the guest learns at once.
    assert.equal((await t.call(`/assist/${p1.token}/stop`, undefined, 'POST')).status, 400);
    const etag = (await t.call('/hub/v1/node', guest.body.token)).body.etag;
    const polling = t.call(`/hub/v1/node?etag=${etag}&wait=20`, guest.body.token);
    const started = Date.now();
    st = (await t.call(`/assist/${p1.token}/stop`, undefined, 'POST', undefined, { 'x-shebang-assist': '1' })).body;
    assert.deepEqual([st.state, st.endedReason], ['ended', 'stopped']);
    assert.equal((await polling).status, 410);
    assert.ok(Date.now() - started < 2000, 'the guest\'s long poll ends at once');
    assert.ok(!(await t.hub.pollAgent(undefined, 0)).state.peers.some((p) => p.publicKey === WG(9)));
    assert.ok(!/dport \{ 22 \}/.test((await t.hub.pollAgent(undefined, 0)).state.nft));
    const ended = await openPage(t, made.body.link, p1.setCookie!.split(';')[0]);
    assert.equal(ended.code, undefined);
  } finally {
    await t.pub.close();
  }
});

test('assist: sessions end when the guest leaves, goes quiet, runs out of time, or the account is suspended; a limit on open sessions', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('a');
    await t.call('/v1/hub/ssh-keys', key, 'PUT', { keys: [SSH_KEY] });
    const start = async (n: number) => {
      const made = (await t.call('/v1/hub/assist', key, 'POST', {})).body;
      const page = await openPage(t, made.link);
      const g = (await t.join(page.code!, n, { hostKey: HOST_KEY })).body;
      return { id: made.session.id as string, token: g.token as string };
    };
    const one = await start(1);
    const two = await start(2);
    assert.equal((await t.call('/v1/hub/assist', key, 'POST', {})).status, 409);

    await t.call('/hub/v1/node', one.token, 'DELETE');
    assert.equal((await t.call(`/v1/hub/assist/${one.id}`, key)).body.endedReason, 'left');

    await t.hub.sweep(Date.now() + 100_000);
    assert.equal((await t.call(`/v1/hub/assist/${two.id}`, key)).body.endedReason, 'lost');

    const three = (await t.call('/v1/hub/assist', key, 'POST', { ttlMinutes: 5 })).body;
    await t.hub.sweep(Date.now() + 6 * 60_000);
    assert.equal((await t.call(`/v1/hub/assist/${three.session.id}`, key)).body.endedReason, 'expired');

    const four = await start(4);
    await t.services.setAccount('a', { suspended: true });
    assert.equal((await t.hub.pollAgent(undefined, 0)).state.peers.length, 0);
    assert.equal(t.store.view.hub.sessions[four.id]!.endedReason, 'suspended');
    assert.equal((await t.call('/v1/hub/codes', key, 'POST', {})).status, 403);
    assert.equal((await t.call(`/v1/hub/assist/${four.id}`, key, 'DELETE')).status, 200, 'ending is always allowed');
  } finally {
    await t.pub.close();
  }
});

test('scripts: the join script needs root and checks the build; unknown codes explain themselves', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('a');
    const code = (await t.call('/v1/hub/codes', key, 'POST', {})).body.code;
    const sh = await t.call(`/j/${code}`);
    assert.equal(sh.status, 200);
    assert.match(sh.headers.get('content-type')!, /shellscript/);
    assert.match(sh.text, /if \[ "\$\(id -u\)" != 0 \]/);
    assert.match(sh.text, /darwin-arm64\) sum=[0-9a-f]{64} ;;/);
    assert.match(sh.text, new RegExp(`shebang-mesh join "\\$code"`));
    assert.match((await t.call('/j/ZZZZ-ZZZZ-ZZZZ')).text, /unknown, used up or expired/);
    assert.match((await t.call(`/j/${code}.ps1`)).text, /not available yet/);
  } finally {
    await t.pub.close();
  }
});

test('network center keeps device labels separate from access and adds both directions atomically', async () => {
  const t = await setup();
  try {
    const key = await t.keyFor('owner');
    const post = (path: string, body: unknown) => t.call('/v1/hub/' + path, key, 'POST', body);
    await t.call('/v1/hub/networks/apps', key, 'PUT', {});
    assert.equal((await post('codes', { deviceType: 'assist' })).status, 400);
    for (const [i, deviceType, network] of [[1, 'tub', 'apps'], [2, 'external', 'default']] as const) {
      const c = await post('codes', { deviceType, network, ...(deviceType === 'tub' && { tubInstance: 'studio' }) });
      await t.join(c.body.code, i, { deviceType: 'untrusted' });
    }
    const view = () => t.hub.view({ sub: 'owner' });
    assert.equal(view().nodes.find(n => n.deviceType === 'tub')?.tubInstance, 'studio');
    assert.equal((await post('codes', { deviceType: 'external', tubInstance: 'studio' })).status, 400);
    assert.deepEqual(view().nodes.map(n => n.deviceType).sort(), ['external', 'tub']);
    const node = view().nodes.find(n => n.deviceType === 'external')!;
    const change = (deviceType: unknown) => t.call('/v1/hub/nodes/' + node.id, key, 'PATCH', { deviceType });
    assert.equal((await change('admin')).status, 400);
    assert.equal((await change(null)).body.deviceType, undefined);
    assert.equal((await change('external')).body.deviceType, 'external');
    const rule = { from: 'node:host-2', to: 'node:host-1', ports: ['443/tcp'] };
    assert.equal((await post('rules', { ...rule, bothWays: true })).status, 201);
    assert.deepEqual(view().rules.map(r => [r.from, r.to, r.ports]), [[rule.from, rule.to, rule.ports], [rule.to, rule.from, rule.ports]]);
    const [forward, reverse] = view().rules;
    const edit = { previousPorts: rule.ports, ports: ['53/udp'], description: 'DNS' };
    const path = '/v1/hub/rules/' + forward!.id;
    assert.equal((await t.call(path, key, 'PUT', { ...edit, ports: [] })).status, 400);
    assert.equal((await t.call(path, key, 'PUT', edit)).status, 200);
    assert.deepEqual(view().rules, [{ ...forward, ports: edit.ports, description: 'DNS' }, reverse]);
    assert.equal((await t.call(path, key, 'PUT', edit)).status, 409);
    assert.equal((await post('rules', { from: 'default', to: 'apps', bothWays: 'false' })).status, 400);
    assert.equal((await post('rules', { from: 'default', to: 'apps', bothWays: true })).status, 201);
    assert.equal(view().rules.length, 4);
    await t.hub.putRules({ sub: 'owner' }, Array(499).fill(rule));
    assert.equal((await post('rules', { from: 'default', to: 'apps', bothWays: true })).status, 409);
    assert.equal(view().rules.length, 499);
  } finally {
    await t.pub.close();
    t.db.close();
  }
});
