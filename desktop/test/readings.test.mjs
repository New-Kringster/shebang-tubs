import test from 'node:test';
import assert from 'node:assert/strict';
import { calendar, looks, shared, together } from '../ui/readings.js';

const GB = 2 ** 30;
const row = (id, h, apps = [], over = {}) => ({ m: { id, name: id }, view: h && { machine: h, apps, activity: [], ...over }, status: 'live' });

test('the busiest machine sets the score, and a full disk is never averaged away', () => {
  const all = together([
    row('calm', { cpus: 8, load: .8, memory: { used: 4 * GB, total: 32 * GB }, disk: { used: 100, total: 1000 } }),
    // 80% memory reads higher, but only this disk is close to trouble.
    row('full', { cpus: 2, load: .1, memory: { used: GB, total: 4 * GB }, disk: { used: 96, total: 100 } }),
    row('hot', { cpus: 4, load: 3.2, memory: { used: GB, total: 4 * GB } }),
  ]);
  assert.deepEqual([all.busiest.id, all.peak.name, all.peak.tone, Math.round(all.peak.value * 100)], ['full', 'Disk', 'bad', 96]);
  // Capacity adds up. The big machine counts for more than the small one.
  assert.deepEqual([all.cpu.total, Math.round(all.cpu.used * 10)], [14, 41]);
  assert.equal(all.memory.used / all.memory.total, 6 / 40);
});

test('a machine out of reach keeps its apps listed but adds nothing to the readings', () => {
  const gone = { ...row('away', { cpus: 64, load: 64 }, [{ name: 'shop', state: 'running', parts: [2, 0, 2] }]), status: 'offline' };
  const all = together([row('home', { cpu: 20, cpus: 4 }, [{ name: 'notes', state: 'running', parts: [1, 1, 3] }, { name: 'old', state: 'stopped' }]), gone]);
  assert.equal(all.busiest.id, 'home');
  assert.equal(all.cpu.total, 4);
  assert.deepEqual(all.apps.map(a => [a.name, a.current]), [['notes', true], ['shop', false], ['old', true]]);
  assert.deepEqual(all.parts, { up: 1, bad: 1, total: 4 });
  assert.equal(all.running, 1);
  assert.equal(together([{ m: { id: 'x' }, status: undefined }]).peak, undefined);
});

test('a machine with remote control off adds nothing it told before', () => {
  const off = row('nas', { cpus: 2, load: 1.9 }, [{ name: 'notes', state: 'running' }], { activity: [{ at: 1, summary: 'x' }] });
  off.m = { ...off.m, access: 'off', glance: { cpu: 99, cpus: 2 }, tubs: [{ name: 'notes', state: 'running' }] };
  const all = together([row('home', { cpus: 4, load: .4 }), off]);
  assert.deepEqual([all.busiest.id, all.cpu.total, all.apps.length, all.events.length, all.reporting], ['home', 4, 0, 0, 1]);
  assert.equal(all.machines[1].view, undefined);
  assert(!together([off]).peak);
  // The same without a sign-in. A machine that is merely away keeps its apps.
  off.m.access = 'signin';
  assert.equal(together([off]).apps.length, 0);
  off.m.access = 'offline';
  assert.equal(together([{ ...off, status: 'offline' }]).apps.length, 1);
});

test('machines without a look get a steady one of their own', () => {
  const rows = [{ id: 'b' }, { id: 'a', here: true }, { id: 'c', profile: { icon: 'rocket', color: '#ff4d3d' } }];
  const found = looks(rows);
  assert.equal(new Set([...found.values()].map(l => l.color)).size, 3);
  assert.equal(found.get('a').icon, 'laptop');
  assert.equal(found.get('c').icon, 'rocket');
  assert.deepEqual([...looks([...rows].reverse())].sort(), [...found].sort());
});

test('a week of changes from every machine lands on local hours', () => {
  const now = new Date(2026, 11, 22, 14, 30).getTime(), at = new Date(2026, 11, 22, 14).getTime();
  const days = calendar([{ hours: { at, counts: [1, 0, 2] } }, { hours: { at, counts: [6] } }, undefined], now);
  const last = 6 * 24 + 14;
  assert.deepEqual([days[last].n, days[last].level, days[last - 2].level, days[last - 3].level, days[last + 1].level], [8, 4, 1, 'unknown', 'future']);
  assert.equal(calendar([{}]), undefined);
});

test('a shared switch is in between until every machine agrees', () => {
  const item = (key, on) => ({ key, on, text: key });
  const list = shared([{ id: 'a', items: [item('disks', true), item('alert:x', false)] }, { id: 'b', items: [item('disks', false), item('alert:x', false)] }, { id: 'c', state: 'away' }]);
  assert.deepEqual(list.map(s => [s.key, s.state, s.on, s.off]), [['disks', 'mixed', ['a'], ['b']], ['alert:x', false, [], ['a', 'b']]]);
});

test('a machine that stopped answering is not counted as reporting', () => {
  const all = together([row('home', { cpus: 2 }), { ...row('away', { cpus: 2 }), status: 'offline' }]);
  assert.deepEqual([all.reporting, all.machines.length], [1, 2]);
});
