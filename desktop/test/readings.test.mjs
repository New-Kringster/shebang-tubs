import test from 'node:test';
import assert from 'node:assert/strict';
import { calendar, looks, opens, shared, together } from '../../tubd/web/fleet/readings.js';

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

test('a machine opens its own dashboard whenever that can be reached or signed in to', () => {
  const at = over => ({ id: 'x', origin: 'http://127.0.0.1:4000', access: 'full', status: 'Online', direct: true, ...over });
  assert(opens(at()));
  // Not looked at yet. Opening it is the quickest way to find out.
  assert(opens(at({ status: 'Unchecked', direct: undefined })));
  assert(opens(at({ status: 'Sign in', access: 'signin', direct: undefined })), 'its sign-in page is part of it');
  // Desktop's own page says what is wrong, and shows what Connect still tells.
  assert(!opens(at({ status: 'Offline', direct: undefined })));
  assert(!opens(at({ direct: false })), 'only readings arrive, through Connect');
  assert(!opens(at({ status: 'Sign in', direct: undefined })), 'readings arrive without that sign-in');
  assert(!opens(at({ origin: undefined, access: 'basic' })));
  assert(!opens(at({ origin: undefined, access: 'off', status: 'Disabled' })));
  assert(!opens(undefined));
  // This computer signs in and starts from here, without its page.
  const own = at({ owned: true });
  assert(opens(own, { stage: 'running' }));
  for (const stage of ['checking', 'starting', 'stopped', 'error']) assert(!opens(own, { stage }));
  assert(!opens(own));
  assert(!opens({ ...own, status: 'Sign in', access: 'signin' }, { stage: 'running' }));
});

test('a tub its owner put away counts and shows only when it needs attention', () => {
  const m = { id: 'one', name: 'one', access: 'full' };
  const app = (name, state, more) => ({ name, state, parts: [state === 'running' ? 1 : 0, state === 'problem' ? 1 : 0, 1], ...more });
  const all = together([{ m, status: 'live', view: { apps: [app('notes', 'running'), app('proxy', 'running', { aside: true }), app('mail', 'problem', { aside: true })] } }]);
  assert.deepEqual(all.tubs.map(a => a.name), ['mail', 'notes']);
  assert.equal(all.running, 1);
  assert.equal(all.apps.length, 3, 'it still counts for what the machine uses');
  assert.equal(all.parts.total, 3);
});
