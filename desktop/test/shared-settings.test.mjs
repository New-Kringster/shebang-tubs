import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Fleet } from '../src/fleet.mjs';
import { changeShared, readShared } from '../src/shared-settings.mjs';

const words = { crash: 'A tub crashes' };
async function machine(t, name) {
  const m = { name, disks: true, alerts: { crash: true }, on: ['ask'], own: ['Keep it tidy'], writes: [], session: true };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const path = req.url.slice(4), reply = value => res.end(JSON.stringify(value));
    if (!req.headers.cookie) return res.writeHead(401).end();
    if (req.method === 'PUT') {
      const change = JSON.parse(body);
      m.writes.push([path, change]);
      if (m.refuse) return res.writeHead(500).end();
      if (path === 'instance') m.disks = change.disks;
      if (path === 'alerts') Object.assign(m.alerts, change.events);
      if (path === 'rules') Object.assign(m, change);
      return reply({});
    }
    if (path === 'instance') return reply({ name });
    if (path === 'disks') return reply({ on: m.disks });
    if (path === 'modules') return reply([{ id: 'cdn', state: 'on' }, { id: 'alerts', state: m.alertsOff ? 'off' : 'on' }]);
    if (path === 'alerts' && m.alertsOff) return res.writeHead(409).end('{"error":"Alerts is off."}');
    if (path === 'alerts' && m.broken) return res.writeHead(500).end();
    if (path === 'alerts') return reply({ events: { ...Object.fromEntries(Object.entries(m.alerts).map(([k, on]) => [k, { on, words: words[k] }])), test: { on: true, words: 'Test' } }, secret: 'never' });
    if (path === 'rules') return reply({ on: m.on, own: m.own, common: [{ id: 'ask', text: 'Ask first' }, { id: 'quiet', text: 'Work at night' }] });
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  m.row = { id: name, name, origin: 'http://127.0.0.1:' + server.address().port };
  return m;
}
async function fleetOf(...machines) {
  const by = row => machines.find(m => m.row.id === row.id);
  return new Fleet(machines.map(m => m.row), () => {}, async row => by(row)?.session ? 'tubd_session=ok' : undefined, 'http://127.0.0.1:9');
}
const value = (read, key) => read.items.find(i => i.key === key)?.on;

test('shared settings are read from each machine, with only what the switches need', async t => {
  const a = await machine(t, 'cloud'), b = await machine(t, 'nas');
  b.disks = false;
  const read = await readShared(await fleetOf(a, b), 'fleet');
  assert.deepEqual(read.map(r => [r.id, r.state, value(r, 'disks'), value(r, 'alert:crash'), value(r, 'rule:ask'), value(r, 'rule:quiet')]),
    [['cloud', 'ok', true, true, true, false], ['nas', 'ok', false, true, true, false]]);
  assert(!JSON.stringify(read).includes('never'));
  assert(!read[0].items.some(i => i.key === 'alert:test'));
});

test('a machine with alerts turned off just has none to show, and one that can’t answer says so', async t => {
  const a = await machine(t, 'cloud'), b = await machine(t, 'nas');
  a.alertsOff = b.broken = true;
  const [off, broken] = await readShared(await fleetOf(a, b), 'fleet');
  assert.deepEqual([off.partial, value(off, 'alert:crash'), value(off, 'disks')], [undefined, undefined, true]);
  assert.equal(broken.partial, true);
});

test('one change reaches every machine, and one that refuses is named and keeps its own', async t => {
  const a = await machine(t, 'cloud'), b = await machine(t, 'nas');
  const fleet = await fleetOf(a, b);
  b.refuse = true;
  const { failed, machines } = await changeShared(fleet, { ids: ['cloud', 'nas'], key: 'disks', on: false });
  assert.deepEqual(failed, [{ id: 'nas', reason: 'The change wasn’t saved. Try again.' }]);
  assert.deepEqual(machines.map(m => value(m, 'disks')), [false, true], 'shown as the machines report it');
  assert.equal(a.writes.length, 1);
  assert.equal(b.writes.length, 1, 'never sent twice');
});

test('a house rule changes alone and leaves a machine’s own lines as they are', async t => {
  const a = await machine(t, 'cloud'), fleet = await fleetOf(a);
  await changeShared(fleet, { ids: ['cloud'], key: 'rule:quiet', on: true });
  assert.deepEqual(a.writes, [['rules', { on: ['ask', 'quiet'], own: ['Keep it tidy'] }]]);
  await changeShared(fleet, { ids: ['cloud'], key: 'rule:ask', on: false });
  assert.deepEqual(a.on, ['quiet']);
  assert.deepEqual(a.own, ['Keep it tidy']);
});

test('a machine without a sign-in is reported and never changed', async t => {
  const a = await machine(t, 'cloud'), b = await machine(t, 'nas');
  b.session = false;
  const fleet = await fleetOf(a, b);
  fleet.rows.push({ id: 'far', name: 'far', remoteId: 'i_' + 'b'.repeat(20) });
  assert.deepEqual((await readShared(fleet, 'fleet')).map(r => [r.id, r.state]), [['cloud', 'ok'], ['nas', 'signin'], ['far', 'signin']]);
  const { failed } = await changeShared(fleet, { ids: ['cloud', 'nas'], key: 'alert:crash', on: false });
  assert.deepEqual(failed, [{ id: 'nas', reason: 'Sign in to change this.' }]);
  assert.equal(a.alerts.crash, false);
  assert.deepEqual(b.writes, []);
  await assert.rejects(changeShared(fleet, { ids: ['far'], key: 'disks', on: true }), /can’t be changed from here/);
  for (const bad of [{ ids: ['cloud'], key: 'password', on: true }, { ids: ['cloud'], key: 'disks', on: 'yes' }, { ids: ['cloud', 'cloud'], key: 'disks', on: true }, { ids: [], key: 'disks', on: true }])
    await assert.rejects(changeShared(fleet, bad));
});

test('switches flipped quickly on one machine never undo each other', async t => {
  const a = await machine(t, 'cloud'), fleet = await fleetOf(a);
  await Promise.all([changeShared(fleet, { ids: ['cloud'], key: 'rule:quiet', on: true }), changeShared(fleet, { ids: ['cloud'], key: 'rule:ask', on: false })]);
  assert.deepEqual(a.on, ['quiet']);
});

test('a linked machine is one row reached through its gateway, and says plainly when it is off', () => {
  const id = 'i_' + 'c'.repeat(20);
  let way = 'http://127.0.0.1:40123', via = 'connect';
  const fleet = new Fleet([{ id: 'nas', name: 'nas', remoteId: id, origin: 'http://192.0.2.9:7070' }], () => {}, async () => {}, 'http://127.0.0.1:9',
    { origin: want => want === id ? way : undefined, via: () => via, sync() {} });
  const seen = status => { fleet.remote.set(id, { remoteStatus: status }); const { origin, access, path } = fleet.view()[0]; return { origin, access, path }; };
  assert.deepEqual(seen('online'), { origin: way, access: 'full', path: 'Shebang Connect' });
  via = 'direct';
  assert.equal(seen('online').path, 'Direct / Mesh');
  way = undefined;
  fleet.rows[0] = { id: 'nas', name: 'nas', remoteId: id };
  assert.deepEqual(['online', 'disabled', 'offline', undefined].map(s => seen(s).access), ['basic', 'off', 'offline', 'signin']);
});
