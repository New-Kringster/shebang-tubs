// Nobody is asked what a machine does in its fleet: Tubs picks it when the
// machine joins, and Shebang Connect elects the leader among them.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { FleetLeader } from '../src/fleet-leader.ts';
import { InstanceSettings, type FleetRole } from '../src/instance.ts';
import { RemoteDashboard } from '../src/remote-dashboard.ts';

async function machine(t: TestContext, steady = true) {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-role-'));
  const settings = new InstanceSettings(dir);
  await settings.init();
  const fleet = new FleetLeader({ dir, settings, steady: () => steady, store: {
    dashboardAddress: () => ({}), setFleetSource() {}, waitForFleet() {}, async followMesh() {}, meshOn: false, usesFleetMesh: false,
  } } as unknown as ConstructorParameters<typeof FleetLeader>[0]);
  await fleet.init();
  t.after(async () => { fleet.close(); await rm(dir, { recursive: true, force: true }); });
  return { dir, settings, fleet };
}

test('a machine that stays on can lead, a laptop follows, and an earlier role is kept', async t => {
  assert.equal((await machine(t)).fleet.pickRole(), 'leader');
  assert.equal((await machine(t, false)).fleet.pickRole(), 'node');
  const { settings, fleet } = await machine(t);
  await settings.setRole('node');
  assert.equal(fleet.pickRole(), 'node');
});

test('tubs already on an account’s Mesh are never moved by a role nobody chose', async t => {
  const { settings, fleet } = await machine(t);
  await settings.set({ mesh: true });
  assert.equal(fleet.pickRole(), undefined);
  await settings.setMeshHead({ kind: 'own', host: 'mesh.example.com', port: 51820, publicUrl: 'https://tub.example.com' });
  assert.equal(fleet.pickRole(), 'leader', 'its own head stays as chosen');
});

test('inviting a device makes this machine the leader', async t => {
  const { settings, fleet } = await machine(t);
  const { invitation } = await fleet.change({ action: 'invite', address: 'https://studio.example.com' }) as { invitation: string };
  assert.match(invitation, /^https:\/\/studio\.example\.com\/#tub-leader=/);
  assert.equal(settings.role, 'leader');
});

test('the role goes along with the approval, and a machine already in a fleet keeps its own', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-approve-'));
  const asked: { role?: string }[] = [];
  const connect = createServer(async (req, res) => {
    let text = '';
    for await (const part of req) text += part;
    const body = JSON.parse(text || '{}');
    if (req.url === '/v1/fleet/approvals') { asked.push(body); return void res.end(JSON.stringify({ sub: 'one', code: 'c'.repeat(43) })); }
    if (req.url === '/device/join') assert.equal(body.role, asked.at(-1)!.role);
    res.end(JSON.stringify({ id: 'i_' + 'a'.repeat(20) }));
  });
  connect.listen(0, '127.0.0.1');
  await once(connect, 'listening');
  let owner: string | undefined, consent = false, role: FleetRole | undefined, pick: FleetRole = 'leader';
  const remote = new RemoteDashboard({ dir, owner: () => owner, consent: () => consent, name: () => 'studio',
    localPort: (connect.address() as AddressInfo).port, async bind(sub) { owner = sub; }, async agree() { consent = true; },
    async setRole(r) { role = r; }, pickRole: () => pick,
    store: { async list() { return []; }, async start() {}, async stop() {} } });
  t.after(async () => { remote.close(); connect.close(); connect.closeAllConnections(); await rm(dir, { recursive: true, force: true }); });
  await remote.approve({ scope: 'manage', agree: true }, 'one', 'token');
  assert.equal(role, 'leader');
  assert.deepEqual([(await remote.connection()).enabled, (await remote.connection()).role], [true, 'leader']);
  pick = 'node';
  await remote.approve({ scope: 'manage', agree: false }, 'one', 'token');
  assert.deepEqual(asked.map(a => a.role), ['leader', undefined]);
  assert.equal((await remote.connection()).role, 'leader');
});
