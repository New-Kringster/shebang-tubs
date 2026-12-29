import assert from 'node:assert/strict';
import { it } from 'node:test';
import { oneEach, type Machine, type Place } from '../web/agents-map.js';

const machine = (id: string, name: string, more: Partial<Machine> = {}): Machine =>
  ({ id, name, user: 'braven', os: 'linux', kind: 'server', root: false, docker: false, sshd: true, waiting: false, ...more });
const seen = (machines: Machine[], places: Place[]) => oneEach(machines, places).map((m) => [m.name, m.tubs?.kind, !!m.only]);

it('joins this instance and workers to their machines by what tubd matched', () => {
  assert.deepEqual(seen([machine('1', 'braven-agents', { instance: 'here' }), machine('2', 'shed', { instance: 'w' })],
    [{ kind: 'here', name: 'My Tubs' }, { kind: 'worker', id: 'w', name: 'office', online: true }]),
  [['braven-agents', 'here', false], ['shed', 'worker', false]]);
});

it('joins the rest by a name only one of each has', () => {
  assert.deepEqual(seen([machine('1', 'Vault'), machine('2', 'nas'), machine('3', 'nas')],
    [{ kind: 'other', name: 'vault' }, { kind: 'other', name: 'nas' }]),
  [['Vault', 'other', false], ['nas', undefined, false], ['nas', undefined, false], ['nas', 'other', true]]);
  assert.deepEqual(seen([machine('1', 'nas')], [{ kind: 'other', name: 'nas' }, { kind: 'other', name: 'nas' }]),
    [['nas', undefined, false], ['nas', 'other', true], ['nas', 'other', true]]);
});

it('does not take a namesake for a machine tubd already matched', () => {
  assert.deepEqual(seen([machine('1', 'office', { instance: 'w1' })], [{ kind: 'worker', id: 'w1', name: 'shed' }, { kind: 'member', member: 'm', name: 'office' }]),
    [['office', 'worker', false], ['office', 'member', true]]);
});

it('shows a machine once when several lists have it', () => {
  const [only, ...rest] = oneEach([], [{ kind: 'worker', id: 'w', name: 'office', online: true, version: '0.67.0' },
    { kind: 'member', member: 'm', name: 'office', role: 'node' }, { kind: 'other', name: 'Office' }]);
  assert.equal(rest.length, 0);
  assert.deepEqual(only?.tubs, { kind: 'worker', id: 'w', name: 'office', online: true, version: '0.67.0', member: 'm', role: 'node' });
});

it('keeps a fleet member with this instance’s name apart, and this instance first', () => {
  assert.deepEqual(seen([machine('1', 'macbook')], [{ kind: 'here', name: 'studio' }, { kind: 'member', member: 'm', name: 'studio' }]),
    [['studio', 'here', true], ['macbook', undefined, false], ['studio', 'member', true]]);
});
