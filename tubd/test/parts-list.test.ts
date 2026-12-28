// The signed list of parts (src/parts/list.ts): what is refused before anything is downloaded because of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { differing, ListExpired, openList, readList, unmet } from '../src/parts/list.ts';
import { aList, DOWNLOAD, KEYS, SECRETS, sha, signed } from './parts-kit.ts';

const NOW = Date.parse('2026-12-28T00:00:00Z');
const open = (text: string, channel: 'stable' | 'nightly' = 'stable', keys = KEYS, now = NOW) => openList(text, channel, keys, now);
/** A nightly list, signed with either key. */
const night = () => Object.assign(aList(), { channel: 'nightly', version: '0.70.0-nightly.20261228020000' });

test('a list signed for its channel opens', () => {
  assert.deepEqual(open(signed(aList())), aList());
  assert.deepEqual(open(signed(night(), SECRETS.nightly), 'nightly'), night());
});

test('the signature covers every byte, and only its own channel', () => {
  const good = signed(aList());
  assert.throws(() => open(good.replace('0.70.0', '0.71.0')), /signature/);
  const { body, sig } = JSON.parse(good);
  assert.throws(() => open(JSON.stringify({ body: body + ' ', sig })), /signature/, 'the same list, one byte longer');
  assert.throws(() => open(signed(aList(), SECRETS.nightly)), /signature/, 'the nightly key on a stable list');
  assert.throws(() => open(good, 'nightly'), /signature/, 'a stable list as a nightly one');
  assert.throws(() => open(signed(aList(), SECRETS.nightly), 'nightly'), /channel/, 'a stable list signed with the nightly key');
  assert.throws(() => open(signed(night()), 'stable'), /channel/);
  assert.throws(() => open(good, 'stable', { ...KEYS, stable: '' }), /no stable key/);
  // Not even looked at before its signature is.
  assert.throws(() => open(signed('{', SECRETS.nightly)), /signature/);
  for (const bad of ['', '{}', '[]', 'null', '{"body":1,"sig":2}', JSON.stringify({ body, sig: '' }), JSON.stringify({ body, sig: [sig] })]) assert.throws(() => open(bad), bad);
});

test('it holds until it expires, to the millisecond', () => {
  const at = Date.parse(aList().expires);
  open(signed(aList()), 'stable', KEYS, at);
  assert.throws(() => open(signed(aList()), 'stable', KEYS, at + 1), ListExpired);
  // One that is wrong as well is refused for that.
  assert.throws(() => open(signed({ ...aList(), format: 2 }), 'stable', KEYS, at + 1), (e: unknown) => !(e instanceof ListExpired));
  assert.deepEqual(readList(aList()), aList(), 'what is installed has no expiry');
});

test('every field it returns is checked', () => {
  const cases: [string, (list: any) => void][] = [
    ['another target', (l) => { l.target = 'tubd'; }],
    ['another format', (l) => { l.format = 2; }],
    ['a version that is none', (l) => { l.version = '0.70'; }],
    ['a nightly version on stable', (l) => { l.version = '0.70.0-nightly.1'; }],
    ['no revision', (l) => { delete l.revision; }],
    ['an expiry that is no date', (l) => { l.expires = 'later'; }],
    ['an expiry on a day there is not', (l) => { l.expires = '2027-13-01T00:00:00Z'; }],
    ['a missing part', (l) => { delete l.parts.relay; }],
    ['a part that is null', (l) => { l.parts.relay = null; }],
    ['parts as a list', (l) => { l.parts = Object.values(l.parts); }],
    ['a short hash', (l) => { l.parts.sites.hash = 'abc'; }],
    ['a hash that is a path', (l) => { l.parts.sites.hash = '../'.repeat(21) + 'x'; }],
    ['a need for a part there is not', (l) => { l.parts.sites.needs = { forwarder: '1.0.0' }; }],
    ['a need that is no version', (l) => { l.parts.sites.needs = { core: 'new' }; }],
    ['no needs', (l) => { delete l.parts.sites.needs; }],
    ['no artifacts', (l) => { delete l.parts.sites.artifacts; }],
    ['an unknown kind', (l) => { l.parts.sites.artifacts[0].kind = 'script'; }],
    ['an unknown arch', (l) => { l.parts.sites.artifacts[0].arch = 'riscv64'; }],
    ['an image without arch', (l) => { delete l.parts.sites.artifacts[0].arch; }],
    ['two images for one arch', (l) => { l.parts.sites.artifacts[1].arch = 'amd64'; }],
    ['two files archives for one machine', (l) => { l.parts.gateway.artifacts.push({ ...l.parts.gateway.artifacts[2], arch: 'amd64' }); }],
    ['an image without id', (l) => { delete l.parts.sites.artifacts[0].id; }],
    ['an id that is no digest', (l) => { l.parts.sites.artifacts[0].id = sha('x'); }],
    ['a short sha256', (l) => { l.parts.sites.artifacts[0].sha256 = 'ab'; }],
    ['no bytes', (l) => { l.parts.sites.artifacts[0].bytes = 0; }],
    ['half a byte', (l) => { l.parts.sites.artifacts[0].bytes = 1.5; }],
    ['bytes as text', (l) => { l.parts.sites.artifacts[0].bytes = '1000'; }],
    ['more bytes than a number holds', (l) => { l.parts.sites.artifacts[0].bytes = 2 ** 60; }],
    ['an image without tag', (l) => { delete l.parts.sites.artifacts[0].tag; }],
    ['another part\'s repository', (l) => { l.parts.sites.artifacts[0].tag = 'shebang-tubs/gateway:1'; }],
    ['a repository that only starts alike', (l) => { l.parts.sites.artifacts[0].tag = 'shebang-tubs/sites/x:1'; }],
    ['a tag on a registry', (l) => { l.parts.sites.artifacts[0].tag = 'evil.example/shebang-tubs/sites:1'; }],
    ['a tag that is an option', (l) => { l.parts.sites.artifacts[0].tag = '--privileged'; }],
    ['an image for the dashboard', (l) => { l.parts.dashboard.artifacts = [{ ...l.parts.sites.artifacts[0] }]; }],
    ['images that are no names', (l) => { l.parts.addresses.images = { caddy: '--rm' }; }],
    ['images as a list', (l) => { l.parts.addresses.images = ['caddy:2']; }],
  ];
  for (const url of ['https://example.com/a/b', 'http://github.com/New-Kringster/shebang-tubs/releases/download/v1/x', DOWNLOAD.replace('shebang-tubs', 'other') + 'v1/x',
    DOWNLOAD + '../../../other/releases/download/v1/x', DOWNLOAD + 'v1/%2e%2e/x', DOWNLOAD + 'v1/x?y', DOWNLOAD + 'v1/', DOWNLOAD, DOWNLOAD.slice(0, -1) + '@example.com/v1/x', 7]) {
    cases.push([`the address ${url}`, (l) => { l.parts.sites.artifacts[0].url = url; }]);
  }
  for (const [what, change] of cases) {
    const list = aList();
    change(list);
    assert.throws(() => open(signed(list)), (e: unknown) => e instanceof Error && !(e instanceof ListExpired) && !(e instanceof TypeError), what);
    assert.throws(() => readList(list), what + ', installed');
  }
});

test('what a later version adds is left out', () => {
  const list = aList();
  Object.assign(list, { notes: 'x' });
  list.parts.forwarder = { anything: true };
  list.parts.sites.size = 1;
  list.parts.sites.artifacts[0].mirror = 'https://example.com';
  assert.deepEqual(open(signed(list)), aList());
});

test('parts differ by their hash alone', () => {
  const next = aList();
  next.version = '0.71.0';
  next.parts.sites.version = '0.71.0';
  assert.deepEqual(differing(aList(), next), []);
  next.parts.sites.hash = sha('new');
  next.parts.dashboard.hash = sha('new too');
  assert.deepEqual(differing(aList(), next), ['dashboard', 'sites']);
  assert.deepEqual(differing(undefined, next), ['dashboard', 'core', 'addresses', 'sites', 'gateway', 'head', 'relay']);
});

test('needs compare with the versions that will be there', () => {
  const next = aList();
  next.parts.sites.needs = { core: '0.70.0', gateway: '0.9.0' };
  const will = { core: '0.70.0', gateway: '0.10.0' };
  assert.deepEqual(unmet(next, will), []);
  assert.deepEqual(unmet(next, { ...will, core: '0.69.9' }), [{ part: 'dashboard', needs: 'core', version: '0.70.0' }, { part: 'sites', needs: 'core', version: '0.70.0' }]);
  assert.deepEqual(unmet(next, { core: '0.70.0' }), [{ part: 'sites', needs: 'gateway', version: '0.9.0' }], 'one that will not be there');
  // A nightly comes before the version it leads to, and after an older nightly.
  const core = (needs: string, has: string) => {
    const list = aList();
    list.parts.dashboard.needs = { core: needs };
    return unmet(list, { core: has }).length === 0;
  };
  assert.equal(core('0.70.0', '0.70.0-nightly.20261228020000'), false);
  assert.equal(core('0.70.0-nightly.20261228020000', '0.70.0'), true);
  assert.equal(core('0.70.0-nightly.20261228020000', '0.70.0-nightly.20261227020000'), false);
  assert.equal(core('0.70.0-nightly.20261228020000', '0.70.0-nightly.20261228020000'), true);
});
