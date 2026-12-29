import assert from 'node:assert/strict';
import { it } from 'node:test';
import { nearby } from '../web/nearby.js';
import type { Place } from '../web/machines.js';

const here: Place = { kind: 'here', name: 'studio', profile: { icon: 'monitor', color: '#4d9de0' } };
const id = 'i_' + 'a'.repeat(20);
/** What the menu says about each other machine, and where it leads from a page at `host`. */
const from = (host: string, ...places: Place[]) => nearby([here, ...places], host).slice(1).map((m) => [m.name, m.says ?? m.status, m.to]);

it('starts with this machine, which leads nowhere', () => {
  assert.deepEqual(nearby([{ kind: 'other', name: 'cabin', account: id }, here], 'studio.example.com')[0],
    { id: 'here', name: 'studio', status: 'Online', profile: here.profile, says: undefined, to: undefined });
});

it('opens a machine at its own address', () => {
  assert.deepEqual(from('studio.example.com', { kind: 'worker', id: 'w', name: 'office', online: true, url: 'https://office.example.com' },
    { kind: 'member', member: 'm', name: 'workshop', address: 'https://workshop.example.com:8443' }),
  [['office', 'Online', 'https://office.example.com/#/'], ['workshop', 'workshop.example.com:8443', 'https://workshop.example.com:8443/#/']]);
});

it('opens one that only the account knows at dash.tubs.dev', () => {
  assert.deepEqual(from('studio.example.com', { kind: 'other', name: 'cabin', account: id }), [['cabin', 'Via Shebang Connect', `https://dash.tubs.dev/#/m/${id}/`]]);
});

it('prefers dash.tubs.dev to a private address that this page is not on', () => {
  const office: Place[] = [{ kind: 'worker', id: 'w', name: 'office', online: true, url: 'http://100.96.0.2:7070' }, { kind: 'other', name: 'Office', account: id }];
  const own = [['office', 'Online', 'http://100.96.0.2:7070/#/']], portal = [['office', 'Via Shebang Connect', `https://dash.tubs.dev/#/m/${id}/`]];
  for (const host of ['studio.example.com', '192.168.1.4', 'studio.local', 'localhost']) assert.deepEqual(from(host, ...office), portal, host);
  assert.deepEqual(from('100.96.0.1', ...office), own);
  // Nothing better is known, and a phone can be on the network too.
  assert.deepEqual(from('studio.example.com', office[0]!), own);
});

it('knows a private IPv6 address from a public one', () => {
  const at = (url: string): Place[] => [{ kind: 'worker', id: 'w', name: 'office', online: true, url }, { kind: 'other', name: 'office', account: id }];
  const portal = `https://dash.tubs.dev/#/m/${id}/`;
  for (const url of ['http://[2001:db8::7]:7070', 'http://[2606:4700::1111]:7070']) assert.equal(from('studio.example.com', ...at(url))[0]![2], url + '/#/');
  for (const url of ['http://[fd12:3456::7]:7070', 'http://[fe80::1]:7070', 'http://[::1]:7070', 'http://[fd7a:115c:a1e0::9]:7070']) assert.equal(from('studio.example.com', ...at(url))[0]![2], portal, url);
  assert.equal(from('[fd12:3456::1]', ...at('http://[fd12:3456::7]:7070'))[0]![2], 'http://[fd12:3456::7]:7070/#/');
  // The mesh is a network of its own, over either protocol.
  assert.equal(from('100.96.0.1', ...at('http://[fd7a:115c:a1e0::9]:7070'))[0]![2], 'http://[fd7a:115c:a1e0::9]:7070/#/');
});

it('leads nowhere when a machine is off or has no address', () => {
  assert.deepEqual(from('studio.example.com', { kind: 'worker', id: 'w', name: 'office', online: false, url: 'https://office.example.com' },
    { kind: 'member', member: 'm', name: 'kitchen' }), [['office', 'Offline', undefined], ['kitchen', 'View in Fleet', undefined]]);
  // Its account may still reach one that the network can't.
  assert.deepEqual(from('studio.example.com', { kind: 'worker', id: 'w', name: 'office', online: false, url: 'https://office.example.com' }, { kind: 'other', name: 'office', account: id }),
    [['office', 'Via Shebang Connect', `https://dash.tubs.dev/#/m/${id}/`]]);
});

it('takes an address or an id only when it is one', () => {
  for (const address of ['javascript:alert(1)', 'data:text/html,x', 'nonsense', '//evil.example']) assert.deepEqual(from('studio.example.com', { kind: 'member', member: 'm', name: 'x', address }), [['x', 'View in Fleet', undefined]], address);
  for (const account of ['../x', 'i_short', '']) assert.deepEqual(from('studio.example.com', { kind: 'other', name: 'x', account }), [['x', 'View in Fleet', undefined]], account);
  // Nothing of an address but where it is.
  assert.deepEqual(from('studio.example.com', { kind: 'member', member: 'm', name: 'x', address: 'https://user:pw@x.example/a?b#c' })[0]![2], 'https://x.example/#/');
});

it('tells machines with one name apart, and keeps each one’s id over a refresh', () => {
  const other = 'i_' + 'b'.repeat(20);
  const list = (accounts: string[]) => nearby([here, ...accounts.map((account): Place => ({ kind: 'other', name: 'studio', account }))], 'x.example');
  assert.deepEqual(list([id, other]).map((m) => m.name), ['studio', 'studio', 'studio']);
  assert.equal(new Set(list([id, other]).map((m) => m.id)).size, 3);
  assert.equal(list([id, other])[2]!.id, list([other])[1]!.id);
});
