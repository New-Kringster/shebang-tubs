import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DirectFleet } from '../src/fleet-direct.ts';
import { TubError } from '../src/errors.ts';
import { origin, defaults as checkDefaults, type Candidate } from '../src/fleet-data.ts';
import type { FleetRole } from '../src/instance.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'direct-tubs-'));
  const machines = new Map<string, DirectFleet>();
  let now = Date.now();
  const down = new Set<string>();
  const captured: { at: string; input: Record<string, unknown> }[] = [];
  t.after(async () => {
    for (const m of machines.values()) m.close();
    await rm(root, { recursive: true, force: true });
  });
  // All protocol data goes through a JSON boundary. The TLS transport is
  // replaced with an explicit map so no test relies on external addresses.
  const request: typeof fetch = async (url, options) => {
    const target = new URL(String(url));
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.credentials, 'omit');
    assert.equal(target.pathname, '/fleet/v1');
    assert.equal(target.search + target.hash, '');
    const t = machines.get(target.origin);
    if (!t || down.has(target.origin)) throw Error('offline');
    const header = new Headers(options.headers).get('authorization');
    const packet = JSON.parse(String(options.body));
    captured.push({ at: target.origin, input: packet });
    try {
      return Response.json(await t.receive(packet, header?.slice(7)));
    } catch (e) {
      if (e instanceof TubError) return Response.json({}, { status: e.status });
      throw e;
    }
  };
  async function make(name: string, role: FleetRole = 'node') {
    const dir = join(root, name);
    await mkdir(dir);
    const settings = { uuid: randomUUID(), name, role, profile: { icon: 'rocket', color: '#9b7bff' },
      setRole: async (r: FleetRole) => { settings.role = r; } };
    const address = 'https://' + name + '.example.test';
    const routes: Candidate[][] = [];
    const options = { dir, settings, request, now: () => now, address: () => address,
      offer: async () => ({ mesh: address }), route: (c: Candidate[]) => routes.push(c),
      proxy: async (member: string, name: string, server: string) => {
        assert.equal(name, 'water');
        assert.equal(server, address);
        return 'b'.repeat(43);
      },
      enroll: async (host: string, mesh: string) => {
        assert.equal(mesh, address);
        assert.equal(host, 'water');
        return 'AAAA-BBBB-CCCC';
      } };
    async function create() {
      const f = new DirectFleet(options);
      await f.init();
      machines.set(address, f);
      return f;
    }
    const link = await create();
    return { id: settings.uuid, name, address, settings, link, create, routes, path: join(dir, 'fleet-direct.json') };
  }
  const main = await make('studio', 'leader');
  return { main, make, down, captured, advance: (time: number) => { now += time; } };
}

test('direct invitations expire, have a fixed role limit and register one public key only', async t => {
  const { main, make, advance, captured } = await fixture(t);
  const node = await make('boathouse');
  const extra = await make('other');
  const invitation = (await main.link.invite()).invitation;
  await assert.rejects(node.link.join(invitation, 'leader'));
  assert.equal(captured.length, 0);
  await node.link.join(invitation, 'node');
  await assert.rejects(extra.link.join(invitation, 'node'), /new invitation/);
  const old = (await main.link.invite()).invitation;
  advance(1800001);
  await assert.rejects(extra.link.join(old, 'node'), /new invitation/);
  await node.link.tick();
  assert.equal(node.link.status().active?.name, 'studio');
  assert.equal(main.link.status().members.length, 1);
  assert.equal(main.link.status().members[0].profile?.icon, 'rocket');
  const stored = await readFile(main.path, 'utf8');
  assert.equal((await stat(main.path)).mode & 0o777, 0o600);
  assert(!stored.includes('privateKey') && !stored.includes(invitation.split('=')[1]));
  const signed = captured.at(-1)!.input;
  await assert.rejects(main.link.receive(signed), /no longer/);
  await assert.rejects(main.link.receive({ ...signed, body: '{"op":"defaults"}' }), /no longer/);
  await assert.rejects(node.link.invite());
  assert.equal(await node.link.enroll(main.id, main.address, 'water'), 'AAAA-BBBB-CCCC');
  assert.equal(await node.link.proxy(main.id, main.address, 'water'), 'b'.repeat(43));
  assert(main.link.authorized(node.id));
  node.link.close();
  const restarted = await node.create();
  await restarted.tick();
  assert.equal(restarted.status().active?.id, main.id);
  await main.link.remove(node.id);
  assert(!main.link.authorized(node.id));
  await assert.rejects(restarted.proxy(main.id, main.address, 'water'));
  await restarted.tick();
  assert.equal(restarted.joined, false);
  assert.equal(main.link.status().members.length, 0);
});

test('leaving removes only the signed member and allows a new invitation to that device', async t => {
  const { main, make, down } = await fixture(t);
  const desk = await make('desk');
  const other = await make('other');
  await desk.link.join((await main.link.invite()).invitation, 'node');
  await other.link.join((await main.link.invite()).invitation, 'node');
  await desk.link.clear();
  assert.equal(desk.link.joined, false);
  assert.equal(main.link.authorized(desk.id), false);
  assert(main.link.authorized(other.id));
  await desk.link.join((await main.link.invite()).invitation, 'node');
  assert(main.link.authorized(desk.id));
  down.add(main.address);
  await desk.link.clear();
  assert.equal(desk.link.joined, false);
  assert.equal(desk.link.status().members.length, 0);
});

test('direct standby takes over, serves a new revision and hands back on recovery', async t => {
  const { main, make, down } = await fixture(t);
  const second = await make('backup');
  const worker = await make('garden');
  await second.link.join((await main.link.invite(undefined, true)).invitation, 'leader');
  await worker.link.join((await main.link.invite()).invitation, 'node');
  await second.link.tick();
  await worker.link.tick();
  const change = { revision: 0, preferences: { version: 1, view: 'table' } };
  assert.equal((await worker.link.update(change)).revision, 1);
  await assert.rejects(worker.link.update(change), /preferences/);
  await second.link.tick();
  assert.deepEqual(second.link.preferences(), { ...change, revision: 1 });
  assert.deepEqual(worker.routes.at(-1)?.map(c => c.name), ['studio', 'backup']);
  // Where each one's dashboard is, for as far as this machine was told.
  const known = (m: typeof main) => Object.fromEntries(m.link.status().members.map(({ name, address }) => [name, address]));
  assert.deepEqual(known(worker), { studio: main.address, backup: second.address });
  assert.deepEqual(known(second), { studio: main.address, garden: undefined });
  assert.deepEqual(known(main), { backup: second.address, garden: undefined });
  down.add(main.address);
  await second.link.tick();
  await worker.link.tick();
  assert.equal(worker.link.status().active?.name, 'backup');
  assert.equal(await worker.link.enroll(second.id, second.address, 'water'), 'AAAA-BBBB-CCCC');
  assert.equal((await worker.link.update({ revision: 1, preferences: null })).revision, 2);
  assert(second.link.status().pending);
  down.delete(main.address);
  await second.link.tick();
  await worker.link.tick();
  assert(!second.link.status().pending);
  assert.equal(worker.link.status().active?.name, 'studio');
  assert.deepEqual(main.link.preferences(), { revision: 2, preferences: null });
  assert(!JSON.stringify(worker.link.status()).includes('Key'));
  assert(!JSON.stringify(second.link.status()).includes('Key'));
  down.add(main.address);
  await second.link.tick();
  await second.link.update({ revision: 2, preferences: { version: 1, advanced: true } });
  await main.link.update({ revision: 2, preferences: { version: 1, advanced: false } });
  down.delete(main.address);
  await second.link.tick();
  assert(second.link.status().conflict);
  assert.equal(main.link.preferences().preferences?.advanced, false);
  await second.link.resolveConflict(true);
  await second.link.tick();
  assert.equal(main.link.preferences().preferences?.advanced, true);
  assert.equal(main.link.preferences().revision, 4);
});

async function trio(t: TestContext) {
  const f = await fixture(t);
  const { main, make, advance } = f;
  const second = await make('backup'), worker = await make('garden');
  await second.link.join((await main.link.invite(undefined, true)).invitation, 'leader');
  await worker.link.join((await main.link.invite()).invitation, 'node');
  // Time passes in steps no longer than a real heartbeat.
  const pass = async (ms: number, ...on: { link: DirectFleet }[]) => {
    for (let left = ms; left > 0; left -= 12000) {
      advance(12000);
      for (const m of on) await m.link.tick();
    }
  };
  await pass(36000, main, second, worker);
  return { ...f, second, worker, pass };
}

test('most of a direct fleet moves to a backup leader, and the old leader rejoins behind it', async t => {
  const { main, make, down, second, worker, pass } = await trio(t);
  down.add(main.address);
  // A restart does not move the job.
  await pass(48000, second, worker);
  assert(second.link.joined);
  down.delete(main.address);
  await pass(24000, main, second, worker);
  assert.equal(worker.link.lead, main.id);

  down.add(main.address);
  await pass(120000, second, worker);
  assert.equal(second.link.joined, false);
  assert.equal(worker.link.lead, second.id);
  assert.equal(worker.link.group, main.id);
  assert.equal(second.link.group, main.id);
  assert.equal(worker.link.status().active?.name, 'backup');
  assert.equal((await worker.link.update({ revision: 0, preferences: { version: 1, view: 'table' } })).revision, 1);
  const late = await make('late');
  await late.link.join((await second.link.invite()).invitation, 'node');

  // It was off the whole time and still believes it leads.
  const restarted = await main.create();
  down.delete(main.address);
  await restarted.tick();
  assert.equal(restarted.lead, second.id);
  assert.equal(restarted.preferences().revision, 1);
  assert.equal(restarted.status().members.length, 3);
  await assert.rejects(restarted.invite(), /primary/);
  await pass(48000, second, worker, late, { link: restarted });
  assert.equal(second.link.joined, false, 'the job does not bounce back');

  // It is now a backup like any other and can step up again.
  down.add(second.address);
  await pass(120000, { link: restarted }, worker, late);
  assert.equal(restarted.joined, false);
  assert.equal(worker.link.lead, main.id);
  assert.equal(late.link.lead, main.id);
  // Addresses and preferences follow the fleet, not its leader.
  for (const m of [restarted, second.link, worker.link, late.link]) assert.equal(m.group, main.id);
});

test('a machine that slept through a change of leader is sent on, never turned away', async t => {
  const { main, make, down, second, worker, pass } = await trio(t);
  const asleep = await make('asleep'), other = await make('other');
  for (const m of [asleep, other]) await m.link.join((await main.link.invite()).invitation, 'node');
  await pass(36000, main, second, worker, other, asleep);
  down.add(main.address);
  await pass(120000, second, worker, other);
  assert.equal(worker.link.lead, second.id);
  down.delete(main.address);
  await main.link.tick();
  await asleep.link.tick();
  assert.equal(asleep.link.lead, second.id);
  assert.equal(asleep.link.status().active?.name, 'backup');
});

test('a backup leader without most of the fleet never takes over', async t => {
  const { main, make, down, second, worker, pass } = await trio(t);
  down.add(main.address);
  await pass(240000, second);
  assert(second.link.joined, 'alone');
  down.delete(main.address);
  await pass(24000, main, second, worker);
  assert.equal(second.link.lead, main.id);
  // The leader is the one cut off: it stops changing who belongs.
  down.add(second.address);
  await pass(48000, main);
  await assert.rejects(main.link.invite(), /out of reach/);
  await assert.rejects(main.link.remove(worker.id), /out of reach/);
  down.delete(second.address);
  await pass(24000, main, second, worker);
  await main.link.remove(worker.id);
  assert.equal((await make('spare')).link.joined, false);
  // Two machines can never tell a crash from a cut cable.
  await pass(24000, main, second);
  down.add(main.address);
  await pass(240000, second);
  assert(second.link.joined);
  assert.equal(second.link.status().active?.name, 'backup');
});

test('direct origins and defaults reject ambient authority, unknown keys and malformed data', () => {
  for (const url of ['https://127.0.0.1', 'https://[::1]', 'http://machine.test', 'https://169.254.169.254',
    'https://ok.test/#token', 'https://ok.test/path', 'https://user@ok.test', 'https://ok.test/?x=1', 'file:///tmp'])
    assert.throws(() => origin(url), TubError);
  for (const preferences of [{ version: 1, ssh: true }, { version: 1, token: 'secret' }, {}, { version: 2 }])
    assert.throws(() => checkDefaults({ revision: 0, preferences }), TubError);
});
