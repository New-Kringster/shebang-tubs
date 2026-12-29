// Sharing as a module: off, friends are cut off at once and nothing is forgotten; on again, it goes on where it was.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, it } from 'node:test';
import type { CallCtx } from '../src/actions/registry.ts';
import { registry } from '../src/actions/catalog/index.ts';
import type { HandlerDeps } from '../src/api.ts';
import type { TubError } from '../src/errors.ts';
import { ModuleHost } from '../src/modules/host.ts';
import sharing from '../src/modules/sharing/module.ts';
import { guestKey } from '../src/relay/client.ts';
import { RelaySettings } from '../src/relay/dashboard.ts';
import { outbound } from '../src/relay/forward.ts';
import { startRelay } from '../src/relay/server.ts';
import { webPort } from '../src/relay/share-policy.ts';
import { run } from '../src/run.ts';

let root: string, made = 0;
before(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'tubd-sharing-module-')); });
after(() => rm(root, { recursive: true, force: true }));
const owner = { by: 'owner', caller: { kind: 'owner', session: 's' } } as unknown as CallCtx;
const status = (n: number, match?: RegExp) => (e: TubError) => e.status === n && (!match || match.test(e.message));
const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
  for (let i = 0; i < 300; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail(`waited in vain: ${what}`);
};

const RILEY = 'guest-abcdefghijklmnopqrst', ME = 'guest-tsrqponmlkjihgfedcba';
const HOST = 'relay.example.com', KEY = 'k'.repeat(43);
const riley = { id: RILEY, access: 'mqtt', rules: { mqtt: 5, web: { domain: 'example.com', labels: ['notes'], max: 3, limit: 20 } } };
const HEAD = { 'config.json': { owner: { name: 'head', host: HOST, routes: [] }, members: [], signingKey: 's'.repeat(43) }, 'head.json': { sharing: 4 },
  'shared-ports.json': ['domain:example.com', 'web:notes.example.com'], 'switches.json': { mqtt: true, turn: true, ports: false }, 'configured.json': ['mqtt', 'turn'] };
const FRIEND = { 'node.json': { name: ME, host: HOST, key: KEY, transport: KEY, routes: [] },
  'forward.json': { 'web:music.example.org': { hostname: 'music.example.org', peer: ME, tub: 'radio', port: 80, publicPort: 0, udp: false } } };

/** A Tubs with a relay of its own, or one that joined a friend's, and the directory it asks. */
async function tubs(files: Record<string, unknown>, { dir = path.join(root, `s${made++}`), off = false } = {}) {
  await mkdir(path.join(dir, 'relay', 'data'), { recursive: true });
  for (const [f, v] of Object.entries(files)) await writeFile(path.join(dir, 'relay', f), JSON.stringify(v));
  if (off) await writeFile(path.join(dir, 'modules.json'), JSON.stringify({ sharing: false }));
  const heard = { answers: [] as unknown[], asked: [] as unknown[], commands: [] as string[][], news: {} as Record<string, unknown>, slow: undefined as Promise<void> | undefined, connect: true,
    shared: undefined as unknown, open: new Set<string>(), hosts: [] as string[] };
  const directory = {
    nextPair: async () => { await heard.slow; return heard.news; },
    sync: async () => ({ connect: heard.connect, heads: [], meshHeads: [], asked: [], shares: [riley], shared: heard.shared }),
    addressResult: async (_host: string, task: { id: string }, accepted: boolean) => void heard.answers.push([task.id, accepted]),
    address: async (...a: unknown[]) => void heard.asked.push(a),
    change: async (b: Record<string, unknown>, _host: string, add: (name: string, guest?: string) => Promise<object>) => {
      if (b.kind === 'auto') heard.asked.push(await add('tubs-x', b.peer === 'r_friend' ? RILEY : undefined));
      else heard.asked.push(b.kind);
      return b.kind === 'invite' ? 'abcdefghijklmnopqrstuvwxyz' : undefined;
    },
  };
  const edge = { relayName: undefined, portTargets: () => [], reloadRelay: async () => {}, shareDomains: ['example.com'], friendProvider: undefined as object | undefined,
    shareTargets: () => [{ tub: 'radio', port: 80 }], friendTargets: () => [], friendAssignments: () => ({}), refreshFriend: async () => {},
    setSharedHosts: async (hosts: string[]) => { heard.hosts = hosts; } };
  const relay = new RelaySettings(dir, edge as never, () => undefined, async (args) => {
    heard.commands.push(args);
    if (args[0] !== 'add') return;
    const cfg = JSON.parse(await readFile(path.join(dir, 'relay', 'config.json'), 'utf8'));
    cfg.members.push({ name: args[1], host: HOST, key: KEY, transport: KEY, routes: [] });
    await writeFile(path.join(dir, 'relay', 'config.json'), JSON.stringify(cfg));
  }, directory as never);
  relay.pipe = (_member, channel, target) => {
    const name = `${channel} ${target.tub}:${target.port}`;
    heard.open.add(name);
    return () => void heard.open.delete(name);
  };
  const modules = new ModuleHost({ stateDir: dir, registry, services: { relay } });
  await modules.init([sharing]);
  const act = (id: string, input: object = {}) => registry.get(id)!.run(input as never, owner, { modules, relaySettings: relay } as unknown as HandlerDeps) as Promise<any>;
  const file = async (f: string) => JSON.parse(await readFile(path.join(dir, 'relay', f), 'utf8'));
  const guests = path.join(dir, 'relay', 'data', 'guests.json');
  return { dir, relay, edge, heard, modules, act, file, letIn: () => existsSync(guests), guests, row: () => modules.list()[0]! };
}

it('friends are let in while it is on, and cut off at once when it is turned off', async () => {
  const t = await tubs(HEAD);
  t.heard.news = { guests: [riley] };
  await until(async () => { await t.relay.pollConnect(); return t.letIn(); }, 'the friend to be let in');
  assert.deepEqual((await t.file('data/guests.json')).guests, [riley]);
  assert.equal(t.row().losing, '1 share');

  await t.modules.set('sharing', false);
  assert.equal(t.letIn(), false, 'the relay lets nobody in from here on');
  await t.relay.pollConnect();
  assert.equal(t.letIn(), false, 'nor does the next look at the directory');
  await assert.rejects(t.act('relay.sharing', { kind: 'invite', rules: { mqtt: 1 } }), status(409, /^Sharing is off\. Turn it on/));
  assert.deepEqual(await t.file('shared-ports.json'), HEAD['shared-ports.json'], 'the names lent out stay taken');
  const kept = await t.act('relay.settings');
  assert.deepEqual([kept.sharing, kept.directory.shares], [false, [riley]], 'the pages can still show what is saved');

  await t.modules.set('sharing', true);
  await until(async () => { await t.relay.pollConnect(); return t.letIn(); }, 'the friend to be let in again');
  assert.equal((await t.act('relay.settings')).sharing, true);
});

it('a look at the directory that was under way lets nobody in after it', async () => {
  const t = await tubs(HEAD);
  await until(async () => { await t.relay.pollConnect(); return !t.letIn(); }, 'the first look');
  let go!: () => void;
  t.heard.slow = new Promise((ok) => { go = ok; });
  t.heard.news = { guests: [riley] };
  const look = t.relay.pollConnect();
  await t.modules.set('sharing', false);
  go();
  await look;
  assert.equal(t.letIn(), false);
});

it('one that was killed lets nobody in when it starts with sharing off', async () => {
  const t = await tubs({ ...HEAD, 'data/guests.json': { until: Date.now() + 45_000, guests: [riley] } }, { off: true });
  await until(() => !t.letIn(), 'the list it left to go');
});

it('while it is off a friend gets no new name or key, and the owner’s own machines still join', async () => {
  const t = await tubs(HEAD, { off: true });
  t.heard.news = { address: { id: 'a_1', peer: RILEY, domain: 'example.com', label: 'photos' } };
  await t.relay.pollConnect();
  assert.deepEqual(t.heard.answers, [['a_1', false]], 'told no at once, instead of waiting for an answer');
  t.heard.news = { work: 'r_friend' };
  await assert.rejects(t.relay.pollConnect(), status(409, /Sharing is off/));
  assert.deepEqual(t.heard.asked, []);
  t.heard.news = { work: 'r_mine' };
  await t.relay.pollConnect();
  assert.equal((t.heard.asked[0] as { name: string }).name, 'tubs-x');

  await t.modules.set('sharing', true);
  t.heard.news = { address: { id: 'a_2', peer: RILEY, domain: 'example.com', label: 'photos' } };
  await until(async () => { await t.relay.pollConnect(); return t.heard.answers.length > 1; }, 'an answer');
  assert.deepEqual(t.heard.answers[1], ['a_2', true]);
  assert.deepEqual(t.heard.hosts, ['notes.example.com', 'photos.example.com']);
});

it('apps at a friend’s address go offline with it and come back, and stay saved meanwhile', async () => {
  const t = await tubs(FRIEND);
  await until(async () => { await t.relay.pollConnect(); return t.heard.open.size === 1; }, 'the channel to the friend');
  assert.deepEqual([...t.heard.open], ['web radio:80']);
  assert.ok(t.edge.friendProvider, 'the friend’s domain is offered for new addresses');
  assert.equal(t.row().losing, '1 share');

  await t.modules.set('sharing', false);
  assert.equal(t.heard.open.size, 0);
  assert.equal(t.edge.friendProvider, undefined);
  await t.relay.pollConnect();
  assert.equal(t.heard.open.size, 0);
  assert.deepEqual(await t.file('forward.json'), FRIEND['forward.json']);

  await t.modules.set('sharing', true);
  await until(async () => { await t.relay.pollConnect(); return t.heard.open.size === 1; }, 'the channel to be back');
});

it('visitors reach a friend’s app through the relay, until either of the two turns sharing off', { timeout: 30_000 }, async (t) => {
  // The port follows from the name: one of this run's own, below those the system hands out.
  let n = process.pid;
  while (webPort(`n${n}.example.com`) >= 32768) n++;
  const ip = '127.0.0.1', cert = path.join(root, 'cert.pem'), key = path.join(root, 'key.pem'), hostname = `n${n}.example.com`;
  const visitor = { ...riley, rules: { ...riley.rules, web: { ...riley.rules.web, labels: [`n${n}`] } } };
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', `subjectAltName=IP:${ip}`, '-keyout', key, '-out', cert]);
  const mine = await tubs(HEAD);
  // The relay in its container, which reads what Tubs leaves for it (src/relay/server.ts).
  const tls = { cert: readFileSync(cert), key: readFileSync(key) }, { signingKey } = HEAD['config.json'];
  const relay = await startRelay({ host: HOST, signingKey, secret: KEY, bindings: HEAD['shared-ports.json'], nodes: [{ name: 'home', host: HOST, key: KEY }] }, new DatabaseSync(':memory:'), tls, 0, 0, ip, () => {
    const lease = JSON.parse(readFileSync(mine.guests, 'utf8'));
    return lease.until > Date.now() ? lease.guests : [];
  });
  t.after(() => relay.close());
  await once(relay.api, 'listening');
  const app = http.createServer((_req, res) => res.end('hello from Riley'));
  t.after(() => app.close());
  app.listen(0, ip);
  await once(app, 'listening');

  const theirs = await tubs({ 'node.json': { name: RILEY, host: ip, key: guestKey(signingKey, RILEY), transport: KEY, routes: [] },
    'forward.json': { [`web:${hostname}`]: { hostname, peer: RILEY, tub: 'radio', port: 80, publicPort: 0, udp: false } } });
  theirs.relay.pipe = (member, channel, target) => outbound(member, channel, { ...target, host: ip, port: (app.address() as AddressInfo).port }, { ca: tls.cert, port: (relay.api.address() as AddressInfo).port });
  t.after(() => theirs.modules.set('sharing', false));
  const visit = () => new Promise<string>((ok) => {
    http.get({ host: ip, port: webPort(hostname), headers: { host: hostname }, agent: false }, (res) => { let text = ''; res.on('data', (d) => { text += d; }).on('end', () => ok(text)); }).on('error', () => ok('no answer'));
  });
  const known = () => until(async () => { await mine.relay.pollConnect(); return RILEY in relay.usage(); }, 'the relay to know the friend');
  /** A channel that was refused is tried again after five seconds. */
  const reached = async (what: string) => {
    for (const from = Date.now(); Date.now() - from < 9000; await new Promise((r) => setTimeout(r, 50))) {
      await theirs.relay.pollConnect();
      if (await visit() === 'hello from Riley') return;
    }
    assert.fail(`waited in vain: ${what}`);
  };
  mine.heard.news = { guests: [visitor] };
  await known();
  await reached('a visitor to get through');

  for (const [who, side] of [['the friend', theirs], ['the owner', mine]] as const) {
    await side.modules.set('sharing', false);
    await until(async () => await visit() === 'no answer', `${who} to have cut it off`);
    await mine.relay.pollConnect();
    await theirs.relay.pollConnect();
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(await visit(), 'no answer', `${who} turned it off, and it stays off`);
    await side.modules.set('sharing', true);
    await known();
    await reached(`a visitor to get through again once ${who} turned it on`);
  }
});

it('turning Connect off ends every share, also while sharing is off', async () => {
  const t = await tubs({ ...HEAD, 'forward.json': FRIEND['forward.json'] }, { off: true });
  t.heard.hosts = ['notes.example.com'];
  await t.act('relay.configure', { kind: 'connect', enabled: false });
  assert.deepEqual(await t.file('shared-ports.json'), []);
  assert.deepEqual(t.heard.hosts, []);
  assert.equal(existsSync(path.join(t.dir, 'relay', 'forward.json')), false);
});

it('a share is made, and one that asks for too much changes nothing', async () => {
  const t = await tubs(HEAD);
  const { code } = await t.act('relay.sharing', { kind: 'invite', rules: { web: { domain: 'example.com', max: 2 }, mqtt: 3 } });
  assert.equal(code, 'abcdefghijklmnopqrstuvwxyz');
  await assert.rejects(t.act('relay.sharing', { kind: 'invite', rules: { web: { domain: 'other.com', max: 2 } } }), status(400, /connected domain/));
  await assert.rejects(t.act('relay.sharing', { kind: 'own' }), status(400));
  assert.deepEqual(t.heard.asked, ['invite']);
});

it('has nothing to do on a machine without a relay', async () => {
  const dir = path.join(root, `s${made++}`);
  await mkdir(dir, { recursive: true });
  const modules = new ModuleHost({ stateDir: dir, registry, services: { relay: undefined } });
  await modules.init([sharing]);
  assert.deepEqual([modules.list()[0]!.state, modules.list()[0]!.losing], ['on', undefined]);
  await assert.rejects(registry.get('relay.sharing')!.run({ kind: 'leave' } as never, owner, { modules } as unknown as HandlerDeps) as Promise<unknown>, status(409, /needs Docker/));
});
