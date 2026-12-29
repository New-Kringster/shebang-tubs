import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Agent, Machine } from '../web/agents-map.js';
import { fleetGraph, type Known } from '../web/fleet-map.js';

const machine = (id: string, name: string, more: Partial<Machine> = {}): Machine =>
  ({ id, name, user: 'braven', os: 'linux', kind: 'server', root: false, docker: false, sshd: true, waiting: false, ...more });
const agent = (id: string, on: string | undefined, access: Agent['access'] = {}, state: Agent['state'] = 'on'): Agent => ({ id, name: `${id}@x`, machine: on, state, access });
const here = { kind: 'here' as const, name: 'studio' };
const graph = (k: Partial<Known>) => {
  const g = fleetGraph({ here, places: [], machines: [machine('h', 'studio', { instance: 'here' })], agents: [], ...k });
  return { ...g, lines: g.links.map((l) => `${l.from} ${l.tone}${l.live ? '' : ' off'} ${l.to}`), node: (id: string) => g.nodes.find((n) => n.id === id) as any };
};
const two = [machine('h', 'studio', { instance: 'here' }), machine('m', 'macbook')];
const yes = { ssh: true, sudo: false }, no = { ssh: false, sudo: false };

it('draws one line between two machines, for the most it lets through, from who may open whom', () => {
  assert.deepEqual(graph({ machines: two, agents: [agent('a', 'm', { h: yes })] }).lines, ['m ssh h']);
  assert.deepEqual(graph({ machines: two, agents: [agent('a', 'm', { h: yes }), agent('b', 'h', { m: { ssh: true, sudo: true } })] }).lines, ['h sudo m']);
  // Root is sudo by another name.
  assert.deepEqual(graph({ machines: [two[0]!, machine('m', 'vault', { root: true })], agents: [agent('b', 'h', { m: yes })] }).lines, ['h sudo m']);
});

it('links a machine whose agent uses this Tubs with no SSH open, and leaves the rest unlinked', () => {
  assert.deepEqual(graph({ machines: two, agents: [agent('a', 'm', { h: no })] }).lines, ['h tubs m']);
  assert.deepEqual(graph({ machines: two }).lines, []);
  // An agent that is not on yet opens nothing, whatever its switches say.
  assert.equal(graph({ machines: two, agents: [agent('a', 'm', { h: yes }, 'waiting')] }).node('h').opens.ssh.length, 0);
});

it('puts this machine at the head, or the leader it follows', () => {
  assert.equal(graph({}).node('h').role, 'host');
  assert.equal(graph({ leader: { role: 'leader', source: 'local', active: 'studio', direct: { joined: false } } }).node('h').role, 'leader');
  const follows = { role: 'node', source: 'direct', active: 'MacBook', direct: { joined: true } };
  const g = graph({ machines: two, leader: follows });
  assert.deepEqual([g.node('m').role, g.node('m').col, g.node('h').role], ['leader', 'mid', 'host']);
  assert.deepEqual(g.lines, ['h tubs m']);
  // A leader nobody has seen an agent on still has a card. So does one whose name two machines have.
  assert.equal(graph({ leader: follows }).node('leader').machine.name, 'MacBook');
  assert.equal(graph({ machines: [...two, machine('n', 'macbook')], leader: follows }).node('leader').role, 'leader');
  // Its own name, from a fleet it has joined, is another machine's.
  assert.equal(graph({ leader: { ...follows, active: 'studio' } }).node('leader').role, 'leader');
});

it('says when a worker does not answer', () => {
  const places = [{ kind: 'worker' as const, id: 'w', name: 'office', online: false }];
  assert.deepEqual(graph({ places }).lines, ['h tubs off tubs-worker-0']);
});

it('groups sites by how they get out, the longest domain first', () => {
  const tub = (name: string, ...addresses: string[]) => ({ name, publics: [{ addresses }], services: [{ state: 'running' }] });
  const g = graph({
    tubs: [tub('a', 'a.example.com', 'b.home.example.com'), tub('c', 'c.tubs.dev', 'notexample.com'), { name: 'd', external: [{ url: 'https://d.ts.net:81/', via: 'Tailscale' }], services: [] }],
    tunnel: { tunnels: [{ domain: 'example.com', via: 'login' }, { domain: 'tubs.dev', via: 'relay' }], proxies: [{ domain: 'home.example.com', kind: 'caddy' }] },
  });
  assert.deepEqual(Object.fromEntries(g.nodes.flatMap((n) => n.kind === 'sites' ? [[n.id, n.sites.map((s) => s.host)]] : [])), {
    'out-cloudflare': ['a.example.com'], 'out-caddy': ['b.home.example.com'], 'out-relay': ['c.tubs.dev'], 'out-web': ['notexample.com'], 'out-via:Tailscale': ['d.ts.net:81'] });
  assert.ok(g.lines.includes('h web off out-via:Tailscale'), 'nothing there answers');
});

it('shows a paused address as off, and a worker’s site as coming from the worker', () => {
  const g = graph({
    places: [{ kind: 'worker', id: 'w', name: 'office', online: true }], workers: [{ id: 'w', tubs: [{ name: 'print', publicUrl: 'https://print.example', services: [{ state: 'running' }] }] }],
    tubs: [{ name: 'a', publics: [{ addresses: ['a.example.com', 'b.example.com'] }], paused: ['b.example.com'], services: [{ state: 'running' }] }], tunnel: { domain: 'example.com', via: 'login' },
  });
  assert.deepEqual(g.node('out-cloudflare').sites.map((s: any) => s.live), [true, false]);
  assert.ok(g.lines.includes('tubs-worker-0 web out-on:tubs-worker-0'));
});

it('brings friends in, and sends out through a friend whose relay this uses', () => {
  const g = graph({ relay: { directory: { shares: [
    { id: '1', name: 'Riley', access: 'custom', rules: { web: {}, turn: 60 }, connected: 1, online: true },
    { id: '2', access: 'both' }] } } });
  assert.deepEqual(g.lines, ['share-1 friend h', 'share-2 friend off h']);
  assert.deepEqual([g.node('share-1').uses, g.node('share-2').uses, g.node('share-2').state], [['web', 'turn'], ['mqtt', 'turn'], 'waiting']);
  const guest = graph({ relay: { directory: { shared: { name: 'Studio', access: 'mqtt' } } }, tunnel: { sharedProxy: { domain: 'example.com', name: 'Studio' } },
    tubs: [{ name: 'a', publics: [{ addresses: ['a.example.com'] }], services: [{ state: 'running' }] }] });
  assert.deepEqual(guest.lines, ['h web out-friend']);
  assert.equal(guest.node('out-friend').sites.length, 1);
});

it('draws the private network once, with the machines on it joined by name', () => {
  const net = { on: true, kind: 'own' as const, tunnels: [{ id: 't', name: 'Studio link', online: true }], nodes: [
    { name: 'macbook', deviceType: 'external', online: true }, { name: 'phone', deviceType: 'external' }, { name: 'notes-tub', deviceType: 'tub', localTub: 'notes' }] };
  const g = graph({ machines: two, net });
  assert.deepEqual(g.lines, ['h net network', 'm net network', 'tunnel-t friend network']);
  assert.deepEqual(g.node('network').devices.map((d: any) => d.name), ['phone']);
  assert.equal(graph({ net: { ...net, on: false } }).node('network'), undefined);
});
