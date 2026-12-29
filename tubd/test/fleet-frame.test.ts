// The menu and the Machines page that Tubs Desktop and dash.tubs.dev share.
// Each app says what only it can do. The rest is drawn here, the same in both.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rail } from '../web/fleet/rail.js';
import { ending, machineList, shareRoute } from '../web/fleet/machines.js';
import { fleetUI } from '../scripts/fleet-ui.ts';

const icon = (name: string) => `<img src="${name}">`;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const button = (key: string, label: string, img: string, style = '', id = '', context = '') =>
  `<button class="${style}" data-key="${key}" data-id="${id}" title="${context ? label + ' · ' + context : label}">${img}</button>`;
const keys = (html: string) => [...html.matchAll(/data-nav="([a-z]+)"/g)].map(m => m[1]);

const machines = { key: 'fleet', label: 'Machines', icon: 'server' };
const terminal = { key: 'terminal', label: 'Terminal', icon: 'terminal' };
const account = { key: 'account', label: 'Connect', icon: 'cloud', foot: true, on: true };

test('the menu starts with what every machine has, then the tools of the app', () => {
  const html = rail({ icon, tools: [machines, terminal, account], current: 'tubs' });
  assert.deepEqual(keys(html), ['overview', 'tubs', 'settings', 'fleet', 'terminal', 'account']);
  assert(html.indexOf('data-nav="terminal"') < html.indexOf('nav-spacer') && html.indexOf('nav-spacer') < html.indexOf('data-nav="account"'));
  // A machine's own sections act on the machine in view, so their keys differ from the tools'.
  assert(html.includes('data-key="go-tubs"') && html.includes('data-key="fleet"'));
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(html, /data-nav="tubs"[^>]*aria-current="page"/);
  assert.match(html, /class="nav-item signed-in secondary"[^>]*data-nav="account"|class="nav-item[^"]*signed-in[^"]*"[^>]*data-nav="account"/);
});

test('CDN and the machine’s fleet are there only when that machine has them', () => {
  assert.deepEqual(keys(rail({ icon, tools: [machines], current: 'cdn', has: ['cdn', 'mesh', 'made-up'] })), ['overview', 'tubs', 'cdn', 'mesh', 'settings', 'fleet']);
});

test('on a phone the rest is behind More, which is left out when there is no rest', () => {
  assert(!rail({ icon, tools: [machines], current: 'overview' }).includes('more-tools'));
  const closed = rail({ icon, tools: [machines, terminal], current: 'terminal', narrow: true });
  assert.match(closed, /more-tools"[^>]*aria-label="Terminal · More tools" aria-expanded="false"\s+aria-current="page"/);
  const open = rail({ icon, tools: [machines, terminal], current: 'terminal', narrow: true, expanded: true });
  assert.match(open, /^<div class="rail combined expanded">/);
  assert.match(open, /aria-label="Show fewer tools" aria-expanded="true"/);
});

const list = machineList({ icon, esc, button, faces: () => new Map([['a', { icon: 'house', color: '#4d9de0' }]]) });
const casa = { id: 'a', name: 'casa <b>', status: 'Online', remoteStatus: 'online', access: 'full', glance: { cpu: 12.4, memory: { used: 3 * 1024 ** 3, total: 8 * 1024 ** 3 } },
  tubs: [{ name: 'blog', state: 'stopped' }, { name: 'films', state: 'running' }, { name: 'notes', state: 'problem' }] };

test('a machine shows its own mark, whether it answers and what runs on it', () => {
  const html = list.row(casa, { route: 'Shebang Connect', open: button('scope', 'View', 'arrow-right', 'primary', 'a') });
  assert(html.includes('look-house tint-blue') && html.includes('casa &#60;b&#62;') && !html.includes('casa <b>'));
  assert(html.includes('<small>Shebang Connect</small>') && html.includes('status ok') && html.includes('Online'));
  assert(html.includes('CPU 12% · 3\u00a0GB\u00a0RAM'));
  assert.match(html, /2 of 3 running/);
  // What runs comes first, and each opens its own page.
  assert.deepEqual([...html.matchAll(/data-key="open" data-id="a\/([a-z]+)"/g)].map(m => m[1]), ['films', 'notes', 'blog']);
});

test('turning off remote control asks the same in both apps, and says what stays', () => {
  const off = ending(casa, false), leave = ending(casa, true);
  assert.deepEqual([off.title, off.act], ['Turn off remote control on casa <b>?', 'Turn off']);
  assert.match(off.text, /^Remote sessions will close immediately\. .* will stay in Fleet and its tubs will keep running\./);
  assert.deepEqual([leave.title, leave.act], ['Remove casa <b> from Fleet?', 'Remove from Fleet']);
  // A machine this app reaches through the account can only be turned on again over there.
  assert(!off.text.includes('only from'));
  assert(ending({ ...casa, gateway: true }, false).text.endsWith(' You can turn remote control back on only from casa <b> itself.'));
  const route = shareRoute({ icon, esc, face: { icon: 'house', color: '#4d9de0' }, name: 'casa <b>', broken: 'lock-keyhole' });
  assert(route.includes('look-house') && route.includes('casa &#60;b&#62;') && route.includes('share-line broken') && route.includes('lock-keyhole'));
});

test('a machine that can’t be used says why and what to do', () => {
  const says = (more: object, own = {}) => list.row({ ...casa, glance: undefined, tubs: undefined, ...more }, own);
  assert(says({ status: 'Offline' }).includes('Check the machine’s connection.'));
  assert(says({ status: 'Disabled', access: 'off' }).includes('Turn it on in Fleet → Connect on casa &#60;b&#62;.'));
  assert(says({ access: 'basic' }).includes('Update Tubs on this machine for full access.'));
  assert(says({}, { hint: 'This machine isn’t a leader.' }).includes('This machine isn’t a leader.'));
  // An app's own words never hide that the machine is away.
  assert(says({ status: 'Offline' }, { hint: 'This machine isn’t a leader.' }).includes('Check the machine’s connection.'));
});

test('less common things open in place, and stay open', () => {
  const own = { meta: [['Connection', 'Shebang Connect'], ['Remote control', 'On']] as [string, string][], actions: button('revoke', 'Turn off remote control', 'lock-keyhole', 'quiet', 'a') };
  assert.match(list.row(casa, own), /aria-expanded="false" data-key="details"[^]*class="machine-details" id="details-a" hidden/);
  list.details.add('a');
  const html = list.row(casa, own);
  assert.match(html, /aria-expanded="true" data-key="details"/);
  assert.match(html, /class="machine-details" id="details-a" >/);
  assert(html.includes('<div>Remote control<b>On</b></div>') && html.includes('data-key="revoke"'));
  list.details.delete('a');
});

test('more tubs than fit are counted and lead to the machine', () => {
  const html = list.row({ ...casa, tubs: Array.from({ length: 11 }, (_, i) => ({ name: 'tub-' + i, state: 'running' })) }, {});
  assert.equal(html.match(/data-key="open"/g)?.length, 8);
  assert.match(html, /data-key="scope" data-id="a">3 more</);
});

test('an app that serves its own copy has every icon these draw', () => {
  const asked = new Set<string>(), note = (name: string) => { asked.add(name); return ''; };
  for (const expanded of [true, false]) rail({ icon: note, tools: [machines], current: 'mesh', has: ['cdn', 'mesh'], expanded });
  const all = machineList({ icon: note, esc, button, faces: () => new Map() });
  for (const status of ['Online', 'Offline', 'Disabled', 'Sign in', 'Unchecked']) all.row({ ...casa, status, leads: true });
  const files = fleetUI();
  assert(asked.size > 10);
  assert.deepEqual([...asked].filter(name => !files.has(name + '.svg')), []);
});
