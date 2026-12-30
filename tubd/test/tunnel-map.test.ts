import assert from 'node:assert/strict';
import { it } from 'node:test';
import { level, openers, stops, tunnelGraph, wayOut, whatChanges, type Known, type Tub } from '../web/tunnel-map.js';

const tub = (name: string, addresses: string[], more: Partial<Tub> = {}): Tub =>
  ({ name, publics: [{ service: 'web', addresses }], services: [{ service: 'web', state: 'running' }], ...more });
const cloud = (domain: string, more = {}) => ({ domain, via: 'login', status: 'healthy', tunnelName: 'tubd-1', ...more });
const graph = (k: Partial<Known>) => tunnelGraph({ tunnel: { tunnels: [cloud('ocrelo.com')] }, tubs: [], ...k });
const rows = (k: Partial<Known>) => graph(k).domains.map((d) => [d.domain, d.state, ...d.rows.map((r) => `${r.host} > ${r.tub} ${r.state}`)]);

it('puts each address under the domain that carries it, and leads it to its tub', () => {
  const tunnel = { tunnels: [cloud('ocrelo.com'), cloud('lab.ocrelo.com')], proxies: [{ domain: 'braven.dev', kind: 'direct', connector: 'running' }] };
  const tubs = [tub('films', ['films.ocrelo.com', 'films.lab.ocrelo.com']), tub('notes', ['ocrelo.com', 'notes.braven.dev'])];
  assert.deepEqual(rows({ tunnel, tubs }), [
    ['ocrelo.com', 'on', 'films.ocrelo.com > films on', 'ocrelo.com > notes on'],
    ['lab.ocrelo.com', 'on', 'films.lab.ocrelo.com > films on'],
    ['braven.dev', 'on', 'notes.braven.dev > notes on'],
  ]);
  // A tub has one place, however many addresses lead to it.
  assert.deepEqual(graph({ tunnel, tubs }).tubs.map((t) => t.name), ['films', 'notes']);
});

it('leaves out what none of the domains carries: a friend’s domain, another proxy, a name that only ends the same', () => {
  const tubs = [tub('films', ['films.friend.example', 'filmsocrelo.com']), tub('empty', [])];
  assert.deepEqual(rows({ tubs }), [['ocrelo.com', 'on']]);
  assert.deepEqual(graph({ tubs }).tubs, []);
});

it('gives an address to a friend’s longer domain over the owner’s shorter one', () => {
  const tunnel = { tunnels: [cloud('ocrelo.com')], sharedProxy: { domain: 'guest.ocrelo.com' } };
  assert.deepEqual(rows({ tunnel, tubs: [tub('films', ['films.guest.ocrelo.com'])] }), [['ocrelo.com', 'on']]);
});

it('says why nothing moves on a line: the domain is off, the address is paused, or nothing answers', () => {
  const tubs = [
    tub('films', ['films.ocrelo.com', 'old.ocrelo.com'], { paused: ['old.ocrelo.com'] }),
    tub('blog', ['blog.ocrelo.com'], { services: [{ service: 'web', state: 'exited' }] }),
    tub('page', ['page.ocrelo.com'], { site: {}, services: [] }),
  ];
  assert.deepEqual(rows({ tubs })[0]!.slice(2), ['films.ocrelo.com > films on', 'old.ocrelo.com > films paused', 'blog.ocrelo.com > blog stopped', 'page.ocrelo.com > page on']);
  // Off comes before everything else: switching the domain on is the first thing to do.
  assert.deepEqual(rows({ tubs, tunnel: { tunnels: [cloud('ocrelo.com', { paused: true, status: undefined })] } })[0]!.slice(1),
    ['off', 'films.ocrelo.com > films off', 'old.ocrelo.com > films off', 'blog.ocrelo.com > blog off', 'page.ocrelo.com > page off']);
});

it('asks the service an address leads to, not any service of the tub', () => {
  const two = tub('films', [], { publics: [{ service: 'web', addresses: ['a.ocrelo.com'] }, { service: 'api', addresses: ['b.ocrelo.com'] }], services: [{ service: 'web', state: 'running' }, { service: 'api', state: 'exited' }] });
  assert.deepEqual(rows({ tubs: [two] })[0]!.slice(2), ['a.ocrelo.com > films on', 'b.ocrelo.com > films stopped']);
});

it('tells a tunnel that is coming up from one that is down', () => {
  const state = (more: object, rising?: Set<string>) => graph({ tunnel: { tunnels: [cloud('ocrelo.com', more)] }, rising }).domains[0]!.state;
  assert.equal(state({}), 'on');
  assert.equal(state({ status: 'idle' }), 'on');
  assert.equal(state({ status: 'degraded' }), 'on');
  assert.equal(state({ status: 'inactive' }), 'down');
  assert.equal(state({ status: undefined, error: 'no answer from Cloudflare' }), 'on', 'not knowing is no reason to draw it as down');
  assert.equal(state({ status: 'inactive' }, new Set(['ocrelo.com'])), 'waiting');
  assert.equal(state({ status: 'healthy' }, new Set(['ocrelo.com'])), 'on');
  const proxy = (more: object) => graph({ tunnel: { proxies: [{ domain: 'braven.dev', kind: 'direct', connector: 'running', ...more }] } }).domains[0]!.state;
  assert.equal(proxy({}), 'on');
  assert.equal(proxy({ connector: 'exited' }), 'down');
  assert.equal(proxy({ error: 'ports 80 and 443 are taken' }), 'down');
});

it('knows what stops with a domain: its addresses, the dashboard when it opens there, and public ports', () => {
  const tubs = [tub('films', ['films.ocrelo.com', 'old.ocrelo.com'], { paused: ['old.ocrelo.com'] })];
  const dash = { host: 'tub.ocrelo.com', public: true, state: 'reserved' };
  const t = { tunnels: [cloud('ocrelo.com'), cloud('tubs.dev', { via: 'relay' })], dashboardAddress: dash };
  // An address that is paused already is no loss.
  assert.deepEqual(stops('ocrelo.com', { tunnel: t, tubs }), { addresses: 1, dashboard: 'tub.ocrelo.com', ports: false });
  assert.deepEqual(stops('ocrelo.com', { tunnel: { ...t, dashboardAddress: { ...dash, public: false } }, tubs, lent: new Map([['ocrelo.com', 2]]) }), { addresses: 3, dashboard: undefined, ports: false });
  assert.deepEqual(stops('tubs.dev', { tunnel: t, tubs, ports: 2 }), { addresses: 0, dashboard: undefined, ports: true });
  assert.deepEqual(stops('ocrelo.com', { tunnel: t, tubs, ports: 2 }).ports, false);
});

it('finds the way back in for someone who came through the tunnel', () => {
  const ways = [{ kind: 'connect', url: 'https://dash.tubs.dev/#/m/i_1/' }, { kind: 'mobile', url: 'https://tub.tubs.dev' }];
  assert.deepEqual(wayOut('ocrelo.com', undefined), { here: false });
  assert.deepEqual(wayOut('ocrelo.com', { domain: 'shebang.pro', ways }), { here: false });
  assert.deepEqual(wayOut('ocrelo.com', { domain: 'ocrelo.com', ways }), { here: true, to: { url: 'https://dash.tubs.dev/#/m/i_1/', host: 'dash.tubs.dev' } });
  assert.deepEqual(wayOut('ocrelo.com', { domain: 'ocrelo.com', ways: [] }), { here: true, to: undefined });
});

it('stands each tub level with its addresses, in order and never over another', () => {
  const box = (want: number, size = 50) => ({ want, size });
  assert.deepEqual(level([box(20), box(200)], 10, 0), [20, 200]);
  // Two that want the same place share it: one a little above, one a little below.
  assert.deepEqual(level([box(100), box(100)], 10, 0), [70, 130]);
  assert.deepEqual(level([box(-40), box(300)], 10, 0), [0, 300]);
  const many = level([box(10), box(12, 80), box(14), box(400)], 10, 0);
  many.forEach((y, i) => assert(i === 0 || y >= many[i - 1]! + [50, 80, 50, 50][i - 1]! + 10));
  assert.deepEqual(level([], 10, 0), []);
});

const shop = { ...tub('shop', []), publics: [{ service: 'web', addresses: ['shop.ocrelo.com'] }, { service: 'api', addresses: [] }] };

it('an address can open any app with a public service, each service on its own, and no preview', () => {
  const tubs = [tub('photos', []), shop, tub('notes', ['notes.ocrelo.com']), { ...tub('worker', []), publics: undefined }, tub('notes-pr3', ['pr3.ocrelo.com'], { previewOf: 'notes' })];
  assert.deepEqual(openers('notes.ocrelo.com', tubs), [
    { tub: 'notes', service: 'web', name: 'notes', now: true },
    { tub: 'photos', service: 'web', name: 'photos', now: false },
    { tub: 'shop', service: 'web', name: 'shop web', now: false },
    { tub: 'shop', service: 'api', name: 'shop api', now: false },
  ]);
  // The address of a preview goes when its pull request closes.
  assert.deepEqual(openers('pr3.ocrelo.com', tubs), []);
  assert.deepEqual(openers('gone.ocrelo.com', tubs), []);
});

it('says what else changes with it', () => {
  const change = (host: string, to: string, ...tubs: Tub[]) => {
    const all = openers(host, tubs);
    return whatChanges(host, all.find((x) => x.name === to)!, tubs);
  };
  const same = { first: false, last: false, open: false, paused: false };
  const notes = tub('notes', ['notes.ocrelo.com', 'n2.ocrelo.com']), photos = tub('photos', ['photos.ocrelo.com']);
  assert.deepEqual(change('n2.ocrelo.com', 'photos', notes, photos), same);
  assert.deepEqual(change('n2.ocrelo.com', 'photos', notes, tub('photos', [])), { ...same, first: true });
  assert.deepEqual(change('notes.ocrelo.com', 'photos', tub('notes', ['notes.ocrelo.com']), photos), { ...same, last: true });
  // A password belongs to the app, not to the address.
  const gate = { user: 'guest', since: '' };
  assert.deepEqual(change('n2.ocrelo.com', 'photos', { ...notes, gate }, photos), { ...same, open: true });
  assert.deepEqual(change('n2.ocrelo.com', 'photos', { ...notes, gate }, { ...photos, gate }), same);
  // While it is paused nobody gets in, so there is only that to say.
  assert.deepEqual(change('n2.ocrelo.com', 'photos', { ...notes, gate, paused: ['n2.ocrelo.com'] }, tub('photos', [])), { ...same, paused: true });
  assert.deepEqual(change('shop.ocrelo.com', 'shop api', shop), same, 'the same app');
});
