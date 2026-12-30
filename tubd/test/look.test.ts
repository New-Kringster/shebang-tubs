// A tub's icon and colour (kept in its tub.yaml) and pausing an address,
// against a real TubStore on a temp folder with a stub tunnel.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Edge, Route } from '../src/edge.ts';
import { listDir, readText, writeText } from '../src/files.ts';
import { IconLibrary } from '../src/icons.ts';
import { MetaError, parseMeta } from '../src/meta.ts';
import { TubStore } from '../src/store.ts';

describe('tub.yaml icon and color', () => {
  it('reads a library icon, an image file and a colour', () => {
    assert.equal(parseMeta('name: notes\nicon: rocket\ncolor: "#FF5A36"').icon, 'rocket');
    assert.equal(parseMeta('name: notes\nicon: rocket\ncolor: "#FF5A36"').color, '#ff5a36');
    assert.equal(parseMeta('name: notes\nicon: ./art/logo.png').icon, 'art/logo.png');
    assert.equal(parseMeta('name: notes').icon, undefined);
  });
  it('refuses a file outside the tub, a bad name and a bad colour', () => {
    assert.throws(() => parseMeta('name: notes\nicon: ../../etc/logo.png'), MetaError);
    assert.throws(() => parseMeta('name: notes\nicon: Not An Icon'), MetaError);
    assert.throws(() => parseMeta('name: notes\ncolor: red'), MetaError);
  });
});

describe('icon and pause on a store', () => {
  let dir: string;
  let store: TubStore;
  let routes: Route[] = [];
  let failRoutes = false;
  /** The routes last asked for, whether or not that worked. */
  let asked: Route[] = [];
  const ownProxy = new Set<string>();
  const tub = () => path.join(dir, 'tubs', 'notes');
  const yaml = () => readFile(path.join(tub(), 'tub.yaml'), 'utf8');

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-look-'));
    const edge = {
      enabled: true,
      setRoutes: async (r: Route[]) => {
        asked = r;
        if (failRoutes) throw new Error('tunnel down');
        routes = r;
      },
      rulesRefusal: (h: string) => (ownProxy.has(h) ? `${h} is served by your own npm` : undefined),
    } as unknown as Edge;
    store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], edge, icons: await IconLibrary.load(), hashPassword: async (p) => `hashed:${p}` });
    await store.init();
    await mkdir(tub(), { recursive: true });
    await writeFile(path.join(tub(), 'tub.yaml'), '# my notes app\nname: notes\npublic: { service: app, port: 3000 } # the web app\n');
    await writeFile(path.join(tub(), 'compose.yaml'), 'services:\n  app:\n    image: nginx\n');
    await writeFile(
      path.join(store.stateDir, 'state.json'),
      JSON.stringify({ tubs: { notes: { port: 20000, fixedPorts: [], createdAt: '2026-11-24T00:00:00Z', domain: 'notes.example.com', addresses: [{ host: 'n2.example.com' }] } } }),
    );
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('sets a library icon and a colour in tub.yaml, keeping the rest as written', async () => {
    const info = await store.setLook('notes', { icon: 'rocket', color: '#FF5A36' });
    assert.equal(info.icon, 'rocket');
    assert.equal(info.color, '#ff5a36');
    const text = await yaml();
    assert.match(text, /^# my notes app\n/);
    assert.match(text, /# the web app/);
    assert.equal(parseMeta(text).icon, 'rocket');
  });

  it('refuses an icon that is not in the library, naming close ones', async () => {
    await assert.rejects(store.setLook('notes', { icon: 'rockett' }), /no icon named rockett/);
    await assert.rejects(store.setLook('notes', { icon: 'rocket-x' }), /close ones: .*rocket/);
    await assert.rejects(store.setLook('notes', { color: 'red' }), /hex colour/);
  });

  it('takes an uploaded image as the icon and serves it', async () => {
    const info = await store.setLook('notes', { image: { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/svg+xml' } });
    assert.equal(info.icon, undefined);
    assert.match(info.iconUrl ?? '', /^\/v1\/tubs\/notes\/icon\?v=\d+$/);
    assert.equal(info.color, '#ff5a36', 'the colour stays');
    const f = await store.iconFile('notes');
    assert.equal(f.type, 'image/svg+xml');
    assert.equal(path.basename(f.file), 'tub-icon.svg');
    // Only a file of the tub's own.
    await rename(f.file, path.join(dir, 'icon.svg'));
    await symlink('../../icon.svg', f.file);
    await assert.rejects(store.iconFile('notes'), /no icon image/);
    await assert.rejects(store.setLook('notes', { image: { data: Buffer.from('x'), type: 'image/gif' } }), /must be one of/);
  });

  it('takes the icon along to a new version only from and to the tub\'s folder', async () => {
    const { keepLook } = store as unknown as { keepLook(live: string, staging: string, meta: { icon?: string }): Promise<void> };
    const at = async (name: string, art: string | { link: string }) => {
      const to = path.join(dir, name);
      await mkdir(to);
      await writeFile(path.join(to, 'tub.yaml'), 'name: notes\nicon: art/logo.svg\n');
      if (typeof art !== 'string') await symlink(art.link, path.join(to, 'art'));
      else await mkdir(path.join(to, 'art')).then(() => writeFile(path.join(to, 'art', 'logo.svg'), art));
      return to;
    };
    const elsewhere = path.join(dir, 'elsewhere');
    await mkdir(elsewhere);
    const keep = async (live: string, staging: string) => {
      const meta: { icon?: string } = {};
      await keepLook.call(store, live, staging, meta);
      return meta.icon;
    };
    const live = await at('look-live', '<svg/>');
    const next = path.join(dir, 'look-next');
    await mkdir(next);
    await writeFile(path.join(next, 'tub.yaml'), 'name: notes\n');
    assert.equal(await keep(live, next), 'art/logo.svg');
    assert.equal(await readFile(path.join(next, 'art', 'logo.svg'), 'utf8'), '<svg/>');
    assert.equal(await keep(live, await at('look-linked', { link: '../elsewhere' })), undefined);
    await assert.rejects(stat(path.join(elsewhere, 'logo.svg')));
    await writeFile(path.join(elsewhere, 'logo.svg'), '<svg/>');
    await rm(path.join(next, 'art'), { recursive: true });
    assert.equal(await keep(path.join(dir, 'look-linked'), next), undefined);
    await assert.rejects(stat(path.join(next, 'art')));
  });

  it('clears back to the default', async () => {
    const info = await store.setLook('notes', { icon: null, color: null });
    assert.equal(info.icon ?? info.iconUrl ?? info.color, undefined);
    assert.doesNotMatch(await yaml(), /icon|color/);
    await assert.rejects(store.iconFile('notes'), /no icon image/);
  });

  it('pausing an address drops only its route and keeps the address; resuming restores it', async () => {
    const paused = await store.pauseAddress('notes', 'n2', true);
    assert.deepEqual(paused.paused, ['n2.example.com']);
    assert.deepEqual(paused.publics?.[0]?.addresses, ['notes.example.com', 'n2.example.com'], 'still one of its addresses');
    assert.deepEqual(routes.map((r) => r.hostname), ['notes.example.com']);
    const again = await store.pauseAddress('notes', 'n2.example.com', false);
    assert.equal(again.paused, undefined);
    assert.deepEqual(routes.map((r) => r.hostname).sort(), ['n2.example.com', 'notes.example.com']);
    await assert.rejects(store.pauseAddress('notes', 'nope', true), /no address nope/);
  });

  it('pausing the tub takes every address offline at once; resuming brings them all back', async () => {
    const paused = await store.pauseTub('notes', true);
    assert.deepEqual(paused.paused, ['notes.example.com', 'n2.example.com']);
    assert.deepEqual(routes, []);
    assert.equal(paused.domain, 'notes.example.com', 'its addresses are kept');
    const back = await store.pauseTub('notes', false);
    assert.equal(back.paused, undefined);
    assert.equal(routes.length, 2);
  });

  it('a pause the edge refuses is not applied later: the edge is given the routes from before again', async () => {
    const both = ['n2.example.com', 'notes.example.com'], hosts = () => asked.map((r) => r.hostname).sort();
    failRoutes = true;
    await assert.rejects(store.pauseAddress('notes', 'n2', true), /tunnel down/);
    assert.deepEqual(hosts(), both);
    await assert.rejects(store.pauseTub('notes', true), /tunnel down/);
    assert.deepEqual(hosts(), both);
    failRoutes = false;
    await store.pauseTub('notes', true);
    failRoutes = true;
    await assert.rejects(store.pauseTub('notes', false), /tunnel down/);
    assert.deepEqual(hosts(), [], 'nor is a refused resume');
    failRoutes = false;
    await store.pauseTub('notes', false);
    assert.equal(routes.length, 2);
  });

  it('puts a password in front of every address, keeping only its hash, and makes one when none is given', async () => {
    const made = await store.setGate('notes');
    assert.match(made.password ?? '', /^[A-Za-z0-9_-]{16}$/, 'a made password is returned once');
    assert.equal(made.gate?.user, 'guest');
    assert.deepEqual(routes.map((r) => r.rules?.gate?.hash), [`hashed:${made.password}`, `hashed:${made.password}`]);
    const chosen = await store.setGate('notes', { user: 'ana', password: 'correct horse' });
    assert.equal(chosen.password, undefined, 'a chosen password is not echoed');
    assert.deepEqual(chosen.gate && Object.keys(chosen.gate).sort(), ['since', 'user'], 'never the hash');
    assert.deepEqual(routes[0]!.rules, { gate: { user: 'ana', hash: 'hashed:correct horse' } });
    const state = JSON.parse(await readFile(path.join(store.stateDir, 'state.json'), 'utf8')) as { tubs: { notes: { gate: { hash: string } } } };
    assert.equal(state.tubs.notes.gate.hash, 'hashed:correct horse');
    await assert.rejects(store.setGate('notes', { password: 'short' }), /at least 8/);
    await assert.rejects(store.setGate('notes', { user: 'a b' }), /user is/);
  });

  it('maintenance takes the place of the tub (and of its password) until it is off; a failed route change keeps things as they were', async () => {
    const on = await store.setMaintenance('notes', true, 'Back at 5');
    assert.equal(on.maintenance?.message, 'Back at 5');
    assert.deepEqual(routes[0]!.rules, { maintenance: { tub: 'notes', message: 'Back at 5' } });
    failRoutes = true;
    await assert.rejects(store.setMaintenance('notes', false), /tunnel down/);
    failRoutes = false;
    assert.equal((await store.get('notes')).maintenance?.message, 'Back at 5', 'still in maintenance');
    assert.deepEqual(asked[0]!.rules, { maintenance: { tub: 'notes', message: 'Back at 5' } }, 'and the edge is told so: it applies what it was last given');
    const off = await store.setMaintenance('notes', false);
    assert.equal(off.maintenance, undefined);
    assert.deepEqual(routes[0]!.rules, { gate: { user: 'ana', hash: 'hashed:correct horse' } }, 'the password is back in front');
    assert.equal((await store.clearGate('notes')).gate, undefined);
    assert.equal(routes[0]!.rules, undefined);
  });

  it('refuses a password where the owner\'s own proxy serves an address', async () => {
    ownProxy.add('n2.example.com');
    await assert.rejects(store.setGate('notes', { password: 'correct horse' }), /served by your own npm/);
    assert.equal((await store.get('notes')).gate, undefined, 'nothing was kept');
    ownProxy.clear();
  });

  it('records an external address for a service, updates it, and forgets it', async () => {
    const one = await store.setExternal('notes', { url: 'https://notes.example.org/', via: '  Nginx  Proxy Manager ' });
    assert.deepEqual(one.external, [{ url: 'https://notes.example.org', via: 'Nginx Proxy Manager', service: 'app' }]);
    const two = await store.setExternal('notes', { url: 'https://notes.example.org', via: 'Caddy', service: 'app' });
    assert.deepEqual(two.external, [{ url: 'https://notes.example.org', via: 'Caddy', service: 'app' }], 'the same URL again updates it');
    await assert.rejects(store.setExternal('notes', { url: 'notes.example.org' }), /full address/);
    await assert.rejects(store.setExternal('notes', { url: 'ftp://notes.example.org' }), /https/);
    await assert.rejects(store.setExternal('notes', { url: 'https://notes.example.com' }), /already one of/);
    await assert.rejects(store.setExternal('notes', { url: 'https://x.example.org', service: 'nope' }), /no service named nope/);
    await assert.rejects(store.clearExternal('notes', 'other.example.org'), /no external address/);
    assert.equal((await store.clearExternal('notes', 'notes.example.org')).external, undefined);
  });
});

describe("a tub's files", () => {
  let root: string;
  let outside: string;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'tubd-files-'));
    outside = await mkdtemp(path.join(os.tmpdir(), 'tubd-outside-'));
    await mkdir(path.join(root, 'config'), { recursive: true });
    await mkdir(path.join(root, 'data'), { recursive: true });
    await writeFile(path.join(root, 'tub.yaml'), 'name: notes\n');
    await writeFile(path.join(root, 'compose.yaml'), 'services: {}\n');
    await writeFile(path.join(root, '.env'), 'KEY=1\n');
    await writeFile(path.join(root, 'server.js'), 'console.log(1)\n');
    await writeFile(path.join(root, 'config', 'app.json'), '{"a":1}\n');
    await writeFile(path.join(root, 'data', 'blob.bin'), Buffer.from([1, 0, 2]));
    await writeFile(path.join(outside, 'secret.yaml'), 'token: x\n');
    await symlink(path.join(outside, 'secret.yaml'), path.join(root, 'config', 'leak.yaml'));
    await symlink(outside, path.join(root, 'out'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('lists a folder, folders first, marking the config files it can save', async () => {
    const top = await listDir(root, '');
    assert.deepEqual(top.entries.map((e) => `${e.kind} ${e.name}${e.editable ? ' *' : ''}`), ['dir config', 'dir data', 'file .env *', 'file compose.yaml *', 'link out', 'file server.js', 'file tub.yaml']);
    assert.equal((await listDir(root, 'config/')).path, 'config');
    await assert.rejects(listDir(root, 'nope'), /no file at nope/);
  });

  it('reads text, and says why other files are not shown or edited', async () => {
    const env = await readText(root, '.env');
    assert.deepEqual([env.text, env.editable, env.lasts], ['KEY=1\n', true, 'kept']);
    const js = await readText(root, 'server.js');
    assert.deepEqual([js.text, js.editable, js.lasts], ['console.log(1)\n', false, 'update']);
    assert.match((await readText(root, 'tub.yaml')).reason ?? '', /update the tub/);
    const bin = await readText(root, 'data/blob.bin');
    assert.equal(bin.text, undefined);
    assert.match(bin.reason ?? '', /Not a text file/);
  });

  it('never leaves the tub: not by .., an absolute path, or a link', async () => {
    await assert.rejects(readText(root, '../etc/passwd'), /stay inside/);
    await assert.rejects(readText(root, '/etc/passwd'), /stay inside/);
    await assert.rejects(readText(root, 'config/leak.yaml'), /links outside/);
    await assert.rejects(listDir(root, 'out'), /links outside/);
    await assert.rejects(writeText(root, 'config/leak.yaml', 'token: y\n'), /links outside/);
    assert.equal(await readFile(path.join(outside, 'secret.yaml'), 'utf8'), 'token: x\n');
  });

  it('saves a config file in place, checks its syntax, and refuses a stale or locked one', async () => {
    const before = await readText(root, 'config/app.json');
    const ino = (await stat(path.join(root, 'config', 'app.json'))).ino;
    await assert.rejects(writeText(root, 'config/app.json', '{"a":', before.mtime), /not valid/);
    const saved = await writeText(root, 'config/app.json', '{"a":2}\n', before.mtime);
    assert.equal(saved.text, '{"a":2}\n');
    assert.equal((await stat(path.join(root, 'config', 'app.json'))).ino, ino, 'the same file, so a container that mounts it sees the change');
    await assert.rejects(writeText(root, 'config/app.json', '{}', '2001-01-01T00:00:00.000Z'), /changed since/);
    await assert.rejects(writeText(root, 'compose.yaml', 'services: [', undefined), /not valid/);
    await assert.rejects(writeText(root, 'server.js', 'x'), /Only config files/);
    await assert.rejects(writeText(root, 'tub.yaml', 'name: x\n'), /update the tub/);
    await assert.rejects(writeText(root, 'config/new.yaml', 'a: 1\n'), /no file at/);
  });
});

describe('tags, groups and the mesh switch on a store', () => {
  let dir: string;
  let store: TubStore;
  const rec = { fixedPorts: [], createdAt: '2026-11-24T00:00:00Z' };

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-organize-'));
    store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999] });
    await store.init();
    for (const n of ['notes', 'films', 'radio']) {
      await mkdir(path.join(dir, 'tubs', n), { recursive: true });
      await writeFile(path.join(dir, 'tubs', n, 'tub.yaml'), `name: ${n}\n`);
      await writeFile(path.join(dir, 'tubs', n, 'compose.yaml'), 'services:\n  app:\n    image: nginx\n');
    }
    await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify({ tubs: { notes: rec, films: rec, radio: rec } }));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('tags and groups tubs, apart from state.json, and survives a restart', async () => {
    assert.deepEqual((await store.organize('notes', { tags: ['Core'] })).tags, ['core']);
    await store.organize('films', { group: 'Media' });
    await store.organize('radio', { group: 'Media', tags: ['hidden'] });
    assert.deepEqual(await store.groups(), [{ name: 'Media', tubs: ['films', 'radio'] }]);
    await assert.rejects(store.organize('notes', { tags: ['not ok'] }), /lowercase/);
    await assert.rejects(store.organize('notes', { group: 'tubs core' }), /tag the tub core/);
    assert.doesNotMatch(await readFile(path.join(store.stateDir, 'state.json'), 'utf8'), /Media/);
    const again = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999] });
    await again.init();
    assert.deepEqual((await again.get('radio')).tags, ['hidden']);
    assert.equal((await again.get('radio')).group, 'Media');
  });

  it('renames, merges and breaks up groups; a tub leaves its group with group: null', async () => {
    await store.renameGroup('Media', 'Watch');
    assert.equal((await store.get('films')).group, 'Watch');
    await store.organize('films', { group: null });
    assert.equal((await store.get('films')).group, undefined);
    await store.ungroup('Watch');
    assert.equal((await store.get('radio')).group, undefined);
    assert.deepEqual((await store.get('radio')).tags, ['hidden'], 'tags stay');
    await assert.rejects(store.ungroup('Watch'), /no group named/);
  });

  it('a single tub can\'t join while the mesh is off for the instance', async () => {
    assert.equal(store.meshOn, false);
    await assert.rejects(store.setMesh('notes', true), /switch it on in Fleet/);
    assert.deepEqual(store.meshStatus(), { on: false, sync: { running: false, done: 0, total: 0, errors: {} } });
  });
});

it('does not infer mesh membership from a deployment', async () => {
  const { meshRequested } = await import('../src/store.ts');
  const mesh = { hostname: 'notes', loginServer: 'https://mesh' };
  assert.equal(meshRequested({}), false);
  assert.equal(meshRequested({ meshWanted: true }), true);
  assert.equal(meshRequested({ mesh }), true);
  assert.equal(meshRequested({ mesh, meshOff: true }), false);
});
