import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hub, HUB_DEFAULTS } from '../src/hub.ts';
import { JsonHubHost } from '../src/host.ts';
import { leaseMs } from '../src/gateway.ts';
import { firewall } from '../src/gateway-linux.ts';

const key = (n: number) => Buffer.alloc(32, n).toString('base64');
const owner = { sub: 'alice' };
async function setup() {
  const db = new DatabaseSync(':memory:');
  const hub = new Hub(new JsonHubHost(), db, { ...HUB_DEFAULTS, publicUrl: 'https://head.test', endpoint: 'hub.test:51820' });
  await hub.agentHello(key(200));
  async function join(i: number, sub = 'alice') {
    const { code } = await hub.createCode({ sub }, { name: 'node-' + i, deviceType: 'tub' });
    return hub.join({ code, publicKey: key(i) }, 'local');
  }
  const devices = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => join(i)));
  function register(i: number, links: Record<string, unknown> = {}, transit = true) {
    return hub.gateway({
      key: key(30 + i),
      proof: 'a'.repeat(64),
      tokens: (i === 0 ? devices.slice(0, 2) : [devices[i + 1]!]).map((n) => n.token),
      links,
      transit,
    });
  }
  for (let i = 0; i < 5; i++) register(i);
  hub.agentReport({
    peers: Array.from({ length: 5 }, (_, i) => ({
      publicKey: key(30 + i),
      endpoint: '[2001:db8::' + (i + 1) + ']:51821',
      lastHandshake: Math.floor(Date.now() / 1000),
    })),
  });
  return { hub, db, join, devices, register };
}
test('only authenticated devices on one account share a peer, and leases expire', async (t) => {
  const { hub, db, devices, join, register } = await setup();
  t.after(() => db.close());
  const bob = await join(15, 'bob');
  const a = devices[0]!;
  const claim = { key: key(30), proof: 'a'.repeat(64), tokens: [a.token] };
  assert.throws(() => hub.gateway({ ...claim, tokens: [a.token, bob.token] }), /one account/);
  assert.throws(() => hub.gateway({ ...claim, proof: 'c'.repeat(64) }), /in use/);
  assert.throws(() => hub.gateway({ ...claim, key: key(99) }), /in use/);
  assert.throws(() => hub.gateway({ ...claim, tokens: ['bad'] }), /revoked/);
  assert.deepEqual(
    hub.agentState().peers.find((p) => p.publicKey === key(30))?.allowedIps,
    devices.slice(0, 2).map((d) => d.node.address + '/32'),
  );
  assert.equal(register(0).plan.peers.length, 4);
  await hub.removeNode(owner, a.node.id);
  assert.throws(() => register(0), /revoked/);
  assert(!hub.agentState().peers.some((p) => p.allowedIps.includes(a.node.address + '/32')));
  await hub.sweep(Date.now() + leaseMs + 1);
  assert(hub.agentState().peers.every((p) => p.allowedIps.length === 1 && p.publicKey !== key(30)));
});
test('selection requires healthy direct legs in both directions, respects transit opt-out and cannot chain relays', async (t) => {
  const { register, db } = await setup();
  t.after(() => db.close());
  const link = (rtt: number, relay?: number) => ({ rtt, loss: 0, relay: relay === undefined ? undefined : key(30 + relay) });
  const legs = { [key(32)]: link(10), [key(33)]: link(2), [key(34)]: link(3) };
  register(0, legs);
  register(1, legs);
  const back = { [key(30)]: link(2), [key(31)]: link(2) };
  register(2, back);
  register(3, back, false);
  register(4, { ...back, [key(31)]: link(3, 2) });
  const selected = () => register(0, legs).plan.peers.find((p) => p.slot === 2)?.via;
  assert.equal(selected(), 3);
  register(3, back);
  assert.equal(selected(), 4);
  const p = register(3, back).plan;
  assert(p.forward.some(([a, b]) => a === 1 && b === 2));
  assert.match(firewall(p, []), /ct status dnat accept/);
  register(1, { ...legs, [key(30)]: link(1) });
  assert.equal(register(0, { ...legs, [key(31)]: link(1) }).plan.peers.find((p) => p.slot === 2)?.via, undefined);
});
test('forced head, isolation and live VLAN changes override direct and local shortcuts', async (t) => {
  const { hub, db, devices, register } = await setup();
  t.after(() => db.close());
  assert.equal(register(0).plan.local.length, 2);
  await hub.addRule(owner, { from: 'node:node-1', to: 'node:node-3', ports: ['22/tcp'], viaHub: true });
  assert(!register(0).plan.peers.some((p) => p.slot === 2));
  assert(!register(1).plan.peers.some((p) => p.slot === 1));
  await hub.putNetwork(owner, 'private', { isolated: true });
  await hub.patchNode(owner, devices[1]!.node.id, { network: 'private' });
  assert.deepEqual(register(0).plan.local, []);
  await hub.putNetwork(owner, 'default', { enforce: true });
  assert.deepEqual(register(0).plan.peers, []);
  await hub.patchNode(owner, devices[0]!.node.id, { disabled: true });
  assert(!register(0).plan.self.addresses.includes(devices[0]!.node.address));
});
