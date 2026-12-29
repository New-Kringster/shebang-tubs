import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Agent, Machine } from '../web/machines.js';
import { fleetGraph, type Known } from '../web/fleet-map.js';

const machine = (id: string, name: string, more: Partial<Machine> = {}): Machine =>
  ({ id, name, user: 'braven', os: 'linux', kind: 'server', root: false, docker: false, sshd: true, waiting: false, ...more });
const agent = (id: string, on: string | undefined, access: Agent['access'] = {}, state: Agent['state'] = 'on'): Agent => ({ id, name: `${id}@x`, machine: on, state, access });
const here = { kind: 'here' as const, name: 'studio' };
const one = [machine('h', 'studio', { instance: 'here' })], two = [...one, machine('m', 'macbook')];
const graph = (k: Partial<Known>) => fleetGraph({ here, places: [], machines: one, agents: [], ...k });
const devices = (k: Partial<Known>) => graph(k).devices.map((d) => `${d.name} ${d.state}${d.leader ? ' leader' : ''}${d.how.length ? ' ' + d.how.join('+') : ''}`);
const yes = { ssh: true, sudo: false }, no = { ssh: false, sudo: false };

it('shows a way out as off once every domain on it is switched off', () => {
  const one = (domain: string, paused?: boolean, via = 'login') => ({ domain, via, paused });
  const out = (tunnels: object[]) => graph({ tunnel: { enabled: true, tunnels } }).outside.map((o) => [o.way, o.state, ...o.domains]);
  assert.deepEqual(out([one('ocrelo.com', true), one('shebang.pro')]), [['cloudflare', 'on', 'ocrelo.com', 'shebang.pro']]);
  assert.deepEqual(out([one('ocrelo.com', true), one('shebang.pro', true), one('tubs.dev', undefined, 'relay')]), [['relay', 'on'], ['cloudflare', 'off', 'ocrelo.com', 'shebang.pro']]);
  assert.deepEqual(out([one('tubs.dev', true, 'relay')]), [['relay', 'off']]);
});

it('says how each device connects: SSH either way, or only Tubs', () => {
  assert.deepEqual(devices({ machines: two, agents: [agent('a', 'm', { h: yes })] }), ['studio on', 'macbook on ssh']);
  assert.deepEqual(devices({ machines: two, agents: [agent('a', 'h', { m: yes })] }), ['studio on', 'macbook on ssh']);
  assert.deepEqual(devices({ machines: two, agents: [agent('a', 'm', { h: no })] }), ['studio on', 'macbook on tubs']);
  assert.deepEqual(devices({ machines: two }), ['studio on', 'macbook none']);
  // An agent that is not on yet opens nothing, whatever its switches say.
  assert.deepEqual(devices({ machines: [one[0]!, machine('m', 'macbook', { waiting: true })], agents: [agent('a', 'm', { h: yes }, 'waiting')] }), ['studio on', 'macbook waiting tubs']);
});

it('puts the leader first, then this machine', () => {
  assert.deepEqual(devices({ leader: { role: 'leader', source: 'local', active: 'studio', direct: { joined: false } } }), ['studio on leader']);
  const follows = { role: 'node', source: 'direct', active: 'MacBook', direct: { joined: true } };
  assert.deepEqual(devices({ machines: two, leader: follows }), ['macbook on leader tubs', 'studio on']);
  // A leader nobody has seen an agent on still has a card. So does one whose name two machines have.
  assert.deepEqual(devices({ leader: follows }), ['MacBook on leader tubs', 'studio on']);
  assert.equal(devices({ machines: [...two, machine('n', 'macbook')], leader: follows }).length, 4);
  // Its own name, from a fleet it has joined, is another machine's.
  assert.deepEqual(devices({ leader: { ...follows, active: 'studio' } }), ['studio on leader tubs', 'studio on']);
});

it('says when a worker does not answer, after the ones that do', () => {
  const places = [{ kind: 'worker' as const, id: 'w', name: 'office', online: false }, { kind: 'worker' as const, id: 'v', name: 'shed', online: true }];
  assert.deepEqual(devices({ places }), ['studio on', 'shed on tubs', 'office off tubs']);
});

it('goes by the network when a device is on it, also when its Tubs does not answer', () => {
  const places = [{ kind: 'worker' as const, id: 'w', name: 'office', online: false }];
  const net = { on: true, kind: 'own' as const, tunnels: [], nodes: [{ name: 'office', online: true }] };
  assert.deepEqual(devices({ places, net }), ['studio on', 'office on net']);
  assert.deepEqual(devices({ places, net: { ...net, nodes: [{ name: 'office' }] } }), ['studio on', 'office off net']);
});

it('keeps a network’s device when its name says too little about which machine it is', () => {
  const net = { on: true, kind: 'own' as const, tunnels: [], nodes: [{ name: 'macbook', online: true }] };
  assert.deepEqual(devices({ machines: [...two, machine('n', 'macbook')], net }), ['studio on', 'macbook on net', 'macbook none', 'macbook none']);
});

it('counts a network’s devices, never the tubs on it', () => {
  const net = { on: true, kind: 'own' as const, tunnels: [{ id: 't', name: 'Studio link', online: true }], nodes: [
    { name: 'macbook', deviceType: 'external', online: true }, { name: 'phone', deviceType: 'external' }, { name: 'notes-tub', deviceType: 'tub', localTub: 'notes' },
    { name: 'photos-attic', deviceType: 'tub', tubInstance: 'attic' }, { name: 'films-attic', deviceType: 'tub', tubInstance: 'attic', online: true }, { name: 'lost-tub', deviceType: 'tub', online: true }] };
  assert.deepEqual(devices({ machines: two, net, agents: [agent('a', 'm', { h: yes })] }), ['studio on', 'macbook on net+ssh', 'attic on net', 'phone off net']);
  assert.deepEqual(graph({ net }).friends.map((f) => [f.name, f.state]), [['Studio link', 'on']]);
  assert.deepEqual(devices({ net: { ...net, on: false } }), ['studio on']);
  // On another machine's network this one is only told of tubs.
  assert.deepEqual(devices({ net: { on: true, kind: 'join', tunnels: [], nodes: [{ name: 'films', online: true }] } }), ['studio on']);
});

it('shows each way out once, and no site', () => {
  const g = graph({
    tubs: [{ publics: [{ addresses: ['a.example.com', 'b.home.example.com', 'c.tubs.dev'] }] }, { publics: [{ addresses: ['notexample.com'] }] }, { external: [{ url: 'https://d.ts.net:81/', via: 'Tailscale' }, { url: 'https://e.ts.net/', via: 'Tailscale' }] }],
    tunnel: { enabled: true, tunnels: [{ domain: 'example.com', via: 'login' }, { domain: 'example.org', via: 'login' }], relay: { domain: 'tubs.dev' }, proxies: [{ domain: 'home.example.com', kind: 'caddy' }] },
  });
  assert.deepEqual(g.outside.map((o) => [o.way, o.domains]), [['cloudflare', ['example.com', 'example.org']], ['caddy', ['home.example.com']], ['relay', []], ['web', []], ['via:Tailscale', []]]);
  assert.deepEqual(graph({ tunnel: { enabled: false, relay: { domain: 'tubs.dev' } }, tubs: [] }).outside, [], 'a way nothing uses is not one');
});

it('keeps friends together, the one who lends an address too', () => {
  const shares = [{ id: '2' }, { id: '1', name: 'Riley', connected: 1, online: true }, { id: '3', name: 'Sam', connected: 1 }];
  assert.deepEqual(graph({ relay: { directory: { shares } } }).friends.map((f) => [f.id, f.state]), [['share-1', 'on'], ['share-2', 'waiting'], ['share-3', 'off']]);
  // With sharing off nobody gets through, whatever the directory last heard. A friend's domain is still no way out of its own.
  const off = graph({ relay: { sharing: false, directory: { shares, shared: { name: 'Studio', rules: { web: { domain: 'example.com' } } } } }, tubs: [{ publics: [{ addresses: ['a.example.com'] }] }] });
  assert.deepEqual(off.friends.map((f) => [f.id, f.state, f.stopped]), [['share-2', 'off', true], ['share-1', 'off', true], ['share-3', 'off', true], ['lent', 'off', true]]);
  assert.deepEqual(off.outside, []);
  const guest = graph({ relay: { directory: { shared: { name: 'Studio' } } }, tunnel: { sharedProxy: { domain: 'example.com', name: 'Studio' } }, tubs: [{ publics: [{ addresses: ['a.example.com'] }] }] });
  assert.deepEqual([guest.friends.map((f) => [f.name, f.lends]), guest.outside], [[['Studio', true]], []]);
});
