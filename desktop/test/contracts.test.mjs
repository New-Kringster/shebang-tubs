import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { dashboardOrigin, NameTaken } from '../src/common.mjs';
import { defaults, DefaultsSync, Sync } from '../src/connect.mjs';
import { Fleet } from '../src/fleet.mjs';
import { createSite, Development, inspect } from '../src/project.mjs';
import { createPreferencesClient } from '../../../shebang-services/src/tubs-preferences-client.mjs';
import { preferencesRoute } from '../../../shebang-services/src/tubs-preferences.ts';

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tubs-dev-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('offline defaults, explicit sync, revision checks and verified subject', async (t) => {
  const local = { version: 1, advanced: true, overview: 'advanced', view: 'cards', webChoice: 'none' };
  for (const invalid of [
    { version: 2 },
    { version: 1, advanced: 'false' },
    { version: 1, view: 'grid' },
    { version: 1, password: 'no' },
    { version: 1, rules: [] },
  ]) {
    assert.throws(() => defaults(invalid));
  }
  const view = { accounts: { alice: {}, bob: {} } };
  const services = { store: { view, update: async (f) => f(view) } };
  const sherlock = { instanceOwner: async (key) => (key === 'alice-token' ? 'alice' : 'bob') };
  let calls = 0;
  const service = await listen(t, async (req, res) => {
    calls++;
    try {
      await preferencesRoute(
        services,
        sherlock,
        async () => 'desktop',
        req,
        res,
        new URL(req.url, service.origin),
        req.headers.authorization.slice(7),
      );
    } catch (err) {
      res.writeHead(err.status || 500).end();
    }
  });
  const create = (subject = 'alice') =>
    new Sync({ subject, accessToken: 'alice-token' }, createPreferencesClient, service.origin);
  const sync = create(),
    stale = create();
  await assert.rejects(sync.run('put', local));
  assert.equal(calls, 0);
  await sync.run('get', local);
  await stale.run('get', local);
  await sync.run('put', local);
  assert.deepEqual(sync.snapshot, { revision: 1, preferences: local });
  await assert.rejects(stale.run('put', local), /changed/);
  await assert.rejects(create('bob').run('get', local));
  assert.deepEqual(view.accounts.bob, {});
  await sync.run('delete', local);
  assert.deepEqual(sync.snapshot, { revision: 2, preferences: null });
  await service.close();
  await assert.rejects(sync.run('get', local));
  assert.deepEqual(defaults(local), local);
});

test('one fleet, authenticated direct first, no fallback on denial or uncertain write', async (t) => {
  const directoryId = 'i_aaaaaaaaaaaaaaaaaaaa';
  const remote = [];
  let revoked = false;
  const portal = await listen(t, async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer fixture');
    assert(!req.headers.cookie);
    if (revoked) return res.writeHead(403).end('{}');
    if (req.url === '/v1/fleet')
      return res.end(
        JSON.stringify({
          instances: [
            { id: directoryId, name: 'studio', status: 'online' },
            { id: 'i_bbbbbbbbbbbbbbbbbbbb', name: 'studio', status: 'disabled' },
          ],
        }),
      );
    assert.equal(req.url, '/v1/fleet/' + directoryId + '/actions');
    let body = '';
    for await (const part of req) body += part;
    remote.push(JSON.parse(body));
    res.end(JSON.stringify({ tubs: [{ name: 'notes', state: 'stopped', private: 'hidden' }] }));
  });
  let denied = false,
    writes = 0;
  const direct = await listen(t, (req, res) => {
    assert.equal(req.headers.cookie, 'tubd_session=fixture');
    assert(!req.headers.authorization);
    if (denied) return res.writeHead(403).end('{}');
    if (req.url === '/v1/instance') return res.end(JSON.stringify({ name: 'studio', directoryId }));
    if (req.url === '/v1/tubs') return res.end(JSON.stringify([{ name: 'notes', services: [{ state: 'running' }] }]));
    assert.equal(req.url, '/v1/tubs/notes/stop');
    writes++;
    req.socket.destroy();
  });
  const fleet = new Fleet(
    [],
    () => {},
    async () => 'tubd_session=fixture',
    portal.origin,
  );
  const id = fleet.attach(direct.origin);
  const list = () => fleet.action({ id, op: 'list' });
  await list();
  await fleet.discover({ accessToken: 'fixture' });
  assert.equal(fleet.view().length, 2);
  assert(fleet.row(id).direct);
  await assert.rejects(fleet.action({ id, op: 'stop', name: 'notes' }), /confirm/);
  assert.equal(writes, 1);
  denied = true;
  await assert.rejects(list(), /denied/);
  assert.deepEqual(remote, []);
  denied = false;
  await list();
  await direct.close();
  await list();
  assert.equal(fleet.row(id).path, 'Remote Dashboard');
  await assert.rejects(fleet.action({ id, op: 'delete', name: 'notes' }));
  await assert.rejects(fleet.action({ id, op: 'start', name: '../../session' }));
  await assert.rejects(fleet.upload(id, 'notes', Buffer.alloc(0)));
  await fleet.action({ id, op: 'start', name: 'notes' });
  assert.deepEqual(remote, [{ op: 'list' }, { op: 'start', name: 'notes' }]);
  assert(!JSON.stringify(fleet.view()).includes('hidden'));
  revoked = true;
  await assert.rejects(list(), /Remote access/);
  assert.equal(fleet.view().length, 2);
  assert.equal(fleet.row(id).remoteStatus, 'disabled');
  await assert.rejects(fleet.discover({ accessToken: 'fixture' }), /Remote access/);
  assert.equal(fleet.view().length, 1);
  assert.equal(fleet.row(id).tubs, undefined);
});

test('project snapshot, exclusions, target change and one-use deployment', async (t) => {
  const dir = await temp(t);
  const folder = await createSite(dir, 'my-site');
  await assert.rejects(createSite(dir, '../escape'));
  await assert.rejects(createSite(dir, 'my-site'));
  await mkdir(join(folder, 'data'));
  for (const name of ['data/state', '.env', 'secret.key', 'private.txt']) await writeFile(join(folder, name), 'secret');
  await writeFile(join(folder, '.tubignore'), 'private.txt\n');
  if (process.platform !== 'win32') await symlink(join(folder, '.env'), join(folder, 'public', 'secret.html'));
  const dev = new Development(),
    uploads = [];
  const fleet = {
    row: (id) => ({ name: id, origin: 'https://' + id + '.invalid', direct: true, status: 'Online' }),
    upload: (...args) => uploads.push(args),
  };
  await dev.load(folder);
  const opened = dev.project;
  await assert.rejects(dev.load('/nowhere/at-all'));
  assert.equal(dev.project, opened, 'a folder that can’t be opened leaves the open project alone');
  const snapshot = dev.project;
  assert.deepEqual(snapshot.summary.files, ['public/index.html', 'tub.yaml', 'wrangler.json']);
  assert.equal(snapshot.respond('https://preview.invalid/secret.html').status, 404);
  assert.equal(snapshot.respond('https://other.invalid/').status, 404);
  const original = await snapshot.respond('https://preview.invalid/').text();
  dev.prepare(fleet, 'one');
  const stale = dev.review.nonce;
  dev.prepare(fleet, 'two');
  await assert.rejects(dev.deploy(fleet, stale));
  assert.equal(uploads.length, 0);
  dev.prepare(fleet, 'one');
  await writeFile(join(folder, 'public', 'index.html'), 'changed');
  const nonce = dev.review.nonce;
  await dev.deploy(fleet, nonce);
  await assert.rejects(dev.deploy(fleet, nonce));
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0][0], 'one');
  assert.equal(Buffer.from(unzipSync(uploads[0][2])['public/index.html']).toString(), original);
  // What was reviewed as new never replaces a tub that appeared meanwhile.
  let taken = false;
  const linked = { row: id => ({ name: id, origin: 'http://127.0.0.1:1', gateway: true, direct: true, status: 'Online', tubs: [{ name: 'other' }] }),
    hasTub: async () => taken, async upload(...args) { if (args[3] && taken !== false) throw new NameTaken('taken'); uploads.push(args); } };
  dev.prepare(linked, 'one');
  assert.equal(dev.review.replaces, false);
  taken = true;
  assert.equal(await dev.deploy(linked, dev.review.nonce), false);
  assert.equal(uploads.length, 1);
  assert.deepEqual([dev.review.replaces, dev.review.taken], [true, true], 'The person decides again, now about an update');
  await dev.deploy(linked, dev.review.nonce);
  assert.deepEqual([uploads.length, uploads[1][3]], [2, false]);
  // A folder without a tub has the name as well. That is never an update.
  for (const [there, says] of [[false, /isn’t a tub. Nothing was changed. Give this project another name/], [undefined, /already in use on one. Nothing was changed/]]) {
    taken = true;
    dev.prepare(linked, 'one');
    linked.hasTub = async () => there;
    await assert.rejects(dev.deploy(linked, dev.review.nonce), says);
    assert.deepEqual([dev.review, uploads.length], [null, 2]);
  }
  // An older machine can't promise that, so the review doesn't either.
  dev.prepare({ row: id => ({ ...linked.row(id), gateway: undefined }) }, 'one');
  assert.equal(dev.review.replaces, undefined);
  await writeFile(join(folder, 'compose.yaml'), 'services: {}');
  await assert.rejects(inspect(folder), /Compose/);
  await writeFile(join(folder, 'compose.yaml'), 'services:\n  web:\n    image: example\n');
  assert.equal((await inspect(folder)).summary.kind, 'Compose');
});

test('dashboard bindings are exact HTTPS or forwarded origins only', () => {
  for (const url of [
    'file:///etc/',
    'javascript:alert(1)',
    'http://lan.invalid',
    'https://owner:secret@local.invalid',
    'https://test.invalid/v1',
    'https://one.invalid/#part',
  ]) {
    assert.throws(() => dashboardOrigin(url));
  }
  assert.equal(dashboardOrigin('http://127.0.0.1:7070/'), 'http://127.0.0.1:7070');
});

test('opted-in computers use the last common defaults and never silently replace two edits or undo a deletion', async t => {
  const view = { accounts: { alex: {} } };
  const services = { store: { view, update: async fn => fn(view) } };
  const sherlock = { instanceOwner: async () => 'alex' };
  let writes = 0, offline = false;
  const service = await listen(t, async (req, res) => {
    if (offline) return res.writeHead(503).end();
    if (req.method !== 'GET') writes++;
    try {
      await preferencesRoute(services, sherlock, async () => 'desktop', req, res, new URL(req.url, service.origin), req.headers.authorization.slice(7));
    } catch (err) { res.writeHead(err.status || 500).end(); }
  });
  const machine = (initial, saved) => {
    const m = { local: initial, active: true };
    m.sync = new DefaultsSync({ subject: 'alex', accessToken: 'token' }, createPreferencesClient, service.origin, {
      current: () => m.active,
      read: () => m.local,
      apply: p => m.local = p,
      checkpoint: state => m.saved = state,
    }, saved);
    return m;
  };
  const first = { version: 1, view: 'table', overview: 'advanced' };
  const laptop = machine(first), studio = machine({ version: 1 });
  await studio.sync.update();
  assert.equal(writes, 0, 'an empty local profile never creates a cloud copy');
  await laptop.sync.update();
  await studio.sync.update();
  assert.equal(writes, 1);
  assert.equal(studio.sync.phase, 'synced');
  assert.deepEqual(studio.local, first);
  const changed = { ...first, webChoice: 'none' };
  laptop.local = changed;
  await laptop.sync.update();
  const restarted = machine(studio.local, studio.saved);
  await restarted.sync.update();
  assert.deepEqual(restarted.local, changed);
  assert.equal(writes, 2);

  offline = true;
  restarted.local = { ...changed, overview: 'standard' };
  await restarted.sync.update();
  assert.equal(restarted.sync.phase, 'offline');
  offline = false;
  laptop.local = { ...changed, view: 'cards' };
  await laptop.sync.update();
  await restarted.sync.update();
  assert.equal(restarted.sync.phase, 'conflict');
  assert.equal(restarted.local.overview, 'standard');
  assert.equal(writes, 3);
  const newer = { ...changed, advanced: true };
  laptop.local = newer;
  await laptop.sync.update();
  await restarted.sync.update('put', 3);
  assert.equal(restarted.sync.phase, 'conflict', 'a late confirmation cannot overwrite a new revision');
  assert.equal(writes, 4);
  assert.deepEqual(restarted.sync.snapshot.preferences, newer);
  await restarted.sync.update('pull', 4);
  assert.deepEqual(restarted.local, newer);

  const third = machine(first);
  await third.sync.update();
  assert.equal(third.sync.phase, 'conflict', 'different non-empty copies require an initial choice');
  await third.sync.update('put', 4);
  assert.equal(writes, 5);
  await third.sync.update('delete', 5);
  await restarted.sync.update();
  await laptop.sync.update();
  assert.equal(laptop.sync.phase, 'removed');
  assert.equal(restarted.sync.phase, 'removed');
  assert.deepEqual(laptop.local, newer);
  assert.equal(writes, 6);
  await laptop.sync.update('put', 6);
  assert.equal(writes, 7);
});

test('defaults sync discards late reads after sign-out, rechecks saved choices in flight and handles write conflicts', async () => {
  let release, current = true, local = { version: 1 }, writes = 0;
  const client = () => ({
    get: () => new Promise(done => { release = done; }),
    put: async () => { writes++; return { status: 'conflict' }; },
  });
  const session = new DefaultsSync({}, client, '', {
    current: () => current, read: () => local,
    apply: () => assert.fail('late read replaced a local choice'), checkpoint: () => assert.fail(),
  });
  const fetch = async (revision, preferences) => {
    for (let i = 0; i < 50 && !release; i++) await new Promise(done => setImmediate(done));
    assert(release, 'expected a pending read');
    const send = release;
    release = undefined;
    send({ status: 'ok', revision, preferences });
  };
  let work = session.update();
  current = false;
  await work;
  assert.equal(release, undefined);
  current = true;
  work = session.update();
  await new Promise(done => setImmediate(done));
  current = false;
  await fetch(1, { version: 1, view: 'table' });
  await work;
  current = true;
  work = session.update();
  await new Promise(done => setImmediate(done));
  local = { version: 1, view: 'cards' };
  await fetch(1, { version: 1, view: 'table' });
  await work;
  assert.equal(session.phase, 'conflict');
  work = session.update('put', 1);
  await fetch(1, { version: 1, view: 'table' });
  await fetch(2, { version: 1, advanced: true });
  await assert.rejects(work, /changed/);
  assert.equal(session.snapshot.revision, 2);
  assert.equal(writes, 1);
});

test('implicit defaults and explicitly saved equivalent choices never look like a conflict', async () => {
  const defaults = { version: 1, view: 'cards', advanced: false, overview: 'standard' };
  for (const [local, cloud] of [[defaults, { version: 1 }], [{ version: 1 }, defaults]]) {
    const session = new DefaultsSync({}, () => ({
      get: async () => ({ status: 'ok', revision: 1, preferences: cloud }),
      put: async () => assert.fail('unnecessary write'),
    }), '', { current: () => true, read: () => local, apply: () => assert.fail('unnecessary change'), checkpoint() {} });
    await session.update();
    assert.equal(session.phase, 'synced');
  }
});

test('a concurrent save of the same values clears the conflict without a second write', async () => {
  const choices = { version: 1, view: 'table' };
  for (const stale of [false, true]) {
    let revision = 4, writes = 0;
    const session = new DefaultsSync({}, () => ({
      get: async () => ({ status: 'ok', revision, preferences: revision > 4 ? choices : { version: 1, view: 'cards' } }),
      put: async () => { writes++; revision++; return { status: 'conflict' }; },
    }), '', { current: () => true, read: () => choices, apply: () => assert.fail(), checkpoint() {} });
    await session.update();
    assert.equal(session.phase, 'conflict');
    if (stale) revision++;
    await session.update('put', 4);
    assert.equal(session.phase, 'synced');
    assert.equal(writes, stale ? 0 : 1);
  }
});
