// A core without the other parts inside (src/parts/slim.ts): which list it installs from, what
// sites and the mesh answer until then, and that it needs no restart afterwards.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PartStore } from '../src/parts/install.ts';
import { RELEASES } from '../src/parts/keys.ts';
import { readBuild, SlimParts } from '../src/parts/slim.ts';
import { aList, anImage, imageDocker, KEYS, releases, SECRETS, sha, signed, tgz } from './parts-kit.ts';

const OWN = `${RELEASES}download/v0.70.0/tubs.signed.json`;
const LATEST = `${RELEASES}latest/download/tubs.signed.json`;
const MESH = 'Tubs is still setting up the mesh. Try again shortly.';
const SITES = 'Tubs is still setting up sites. Try again shortly.';
const FAILED = 'The download failed. Tubs will try again automatically every five minutes.';
const TOO_OLD = 'The download needs a newer version of Tubs. Update Tubs to continue.';

async function setup(t: TestContext, o: { version?: string; channel?: 'stable' | 'nightly'; retryMs?: number } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-slim-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const logged = t.mock.method(console, 'error', () => {});
  const docker = imageDocker(), server = await releases(t);
  /** A list whose files the server has. */
  const publish = (version = '0.70.0', change: (list: any) => void = () => {}) => {
    const list = JSON.parse(JSON.stringify(aList()).replaceAll('0.70.0', version));
    for (const part of ['sites', 'gateway', 'head']) for (const a of list.parts[part].artifacts) {
      const image = a.kind === 'image' && anImage(a.tag, `${part} ${version} ${a.arch}`);
      const archive = image ? image.archive : tgz([{ name: 'shebang-mesh-linux-amd64', data: `client ${version}` }]);
      Object.assign(a, { sha256: sha(archive), bytes: archive.length }, image ? { id: image.id } : {});
      server.files[server.path(a.url)] = archive;
    }
    change(list);
    return list;
  };
  const put = (url: string, list: any, key = SECRETS.stable) => { server.files[server.path(url)] = signed(list, key); };
  const make = (version = o.version ?? '0.70.0') => new SlimParts({ version, channel: o.channel ?? 'stable' }, new PartStore(dir, { docker: docker.docker, fetch: server.fetch, arch: 'amd64' }),
    { fetch: server.fetch, keys: KEYS, retryMs: o.retryMs ?? 1e6 });
  const lists = () => server.asked.filter((p) => p.endsWith('.json')).map((p) => p.replace('/github.com/New-Kringster/shebang-tubs/releases/', '').replace('/tubs.signed.json', ''));
  return { dir, docker, server, publish, put, make, lists, logged };
}

test('only a slim image has a build.json', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await readBuild(dir), undefined);
  assert.equal(await readBuild(path.join(import.meta.dirname, '..')), undefined, 'a checkout has everything');
  const logged = t.mock.method(console, 'error', () => {});
  const write = (value: unknown) => writeFile(path.join(dir, 'build.json'), typeof value === 'string' ? value : JSON.stringify(value));
  await write({ version: '0.70.0', channel: 'stable' });
  assert.deepEqual(await readBuild(dir), { version: '0.70.0', channel: 'stable' });
  for (const wrong of ['{', {}, { version: '0.70.0', channel: 'nightly' }, { version: '../x', channel: 'stable' }]) {
    await write(wrong);
    assert.equal(await readBuild(dir), undefined);
    assert.match(String(logged.mock.calls.at(-1)!.arguments[0]), /build\.json/);
  }
});

test('it installs the list of its own version, and then has it at every start', async (t) => {
  const { publish, put, make, lists, docker, server } = await setup(t);
  put(OWN, publish());
  put(LATEST, publish('0.71.0'));
  const parts = make();
  await parts.start(10_000);
  assert.equal(parts.ready, true);
  assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.70.0');
  assert.equal(await parts.image('gateway'), 'shebang-tubs/gateway:0.70.0');
  assert.equal(await parts.image('head'), 'shebang-tubs/mesh-hub:0.70.0');
  assert.deepEqual(await readdir(parts.clients()), ['shebang-mesh-linux-amd64']);
  assert.deepEqual(lists(), ['download/v0.70.0']);
  // The other arch, the dashboard and the core were left where they are.
  assert.equal(server.asked.length, 5);
  assert.equal(docker.loads(), 3);
  const next = make();
  await next.start(10_000);
  assert.equal(await next.image('sites'), 'shebang-tubs/sites:0.70.0');
  assert.equal(server.asked.length, 5, 'nothing is asked again');
});

test('without a usable list of its own it takes its channel\'s current one', async (t) => {
  for (const [what, own] of [
    ['gone', undefined],
    ['expired', (list: any) => { list.expires = '2026-01-01T00:00:00.000Z'; }],
    ['naming files that are gone', (list: any) => { list.parts.head.artifacts[0].url = `${RELEASES}download/v0.60.0/gone.tar.gz`; }],
  ] as const) {
    const { publish, put, make, lists } = await setup(t);
    if (own) put(OWN, publish('0.70.0', own));
    put(LATEST, publish('0.71.0'));
    const parts = make();
    await parts.start(10_000);
    assert.equal(await parts.image('head'), 'shebang-tubs/mesh-hub:0.71.0', what);
    assert.deepEqual(lists(), ['download/v0.70.0', 'latest/download'], what);
  }
});

test('what may pass by itself doesn\'t bring the feed\'s newer parts', async (t) => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  const sites = (s: Setup, list: any) => s.server.path(list.parts.sites.artifacts[0].url);
  const cases: [string, RegExp, (s: Setup, list: any) => () => void][] = [
    ['a full disk', /disk/, (s, list) => { const was = list.parts.sites.artifacts[0].bytes; list.parts.sites.artifacts[0].bytes = Number.MAX_SAFE_INTEGER; s.put(OWN, list); return () => { list.parts.sites.artifacts[0].bytes = was; s.put(OWN, list); }; }],
    ['a Docker that doesn\'t answer', /Cannot connect/, (s) => { s.docker.fail('Cannot connect to the Docker daemon'); return () => s.docker.fail(''); }],
    ['a file that stops halfway', /sites was not downloaded/, (s, list) => { const at = sites(s, list), was = s.server.files[at]!; s.server.files[at] = (_q, r) => { r.writeHead(200); r.write('x', () => r.destroy()); }; return () => { s.server.files[at] = was; }; }],
    ['a file GitHub can\'t give now', /sites was not downloaded/, (s, list) => { const at = sites(s, list), was = s.server.files[at]!; s.server.files[at] = (_q, r) => void r.writeHead(503).end(); return () => { s.server.files[at] = was; }; }],
    ['a list GitHub can\'t give now', /download failed/, (s) => { const at = s.server.path(OWN), was = s.server.files[at]!; s.server.files[at] = (_q, r) => void r.writeHead(429).end(); return () => { s.server.files[at] = was; }; }],
    ['a list that stops halfway', /./, (s) => { const at = s.server.path(OWN), was = s.server.files[at]!; s.server.files[at] = (_q, r) => { r.writeHead(200); r.write('{', () => r.destroy()); }; return () => { s.server.files[at] = was; }; }],
  ];
  for (const [what, why, fail] of cases) {
    const s = await setup(t, { retryMs: 50 });
    const list = s.publish();
    s.put(OWN, list);
    s.put(LATEST, s.publish('0.71.0'));
    const mend = fail(s, list);
    const parts = s.make();
    await parts.start(10_000);
    assert.equal(parts.ready, false, what);
    assert.match(String(s.logged.mock.calls.at(-1)!.arguments[0]), why, what);
    assert.ok(!s.lists().includes('latest/download'), what);
    mend();
    while (!parts.ready) await delay(10);
    assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.70.0', what);
  }
});

test('a list this machine can never install from gives way to the feed', async (t) => {
  const other = 'shebang-tubs/sites:0.70.0';
  const cases: [string, (s: Awaited<ReturnType<typeof setup>>, list: any) => void][] = [
    ['an archive that is refused', (s, list) => { const a = list.parts.head.artifacts[0], bad = tgz([{ name: 'x', data: 'x' }]); Object.assign(a, { sha256: sha(bad), bytes: bad.length }); s.server.files[s.server.path(a.url)] = bad; }],
    ['nothing for this machine', (_s, list) => { list.parts.head.artifacts = list.parts.head.artifacts.filter((a: any) => a.arch !== 'amd64'); }],
    ['a name that is taken', (s) => { s.docker.images.add('sha256:mine'); s.docker.tags.set(other, 'sha256:mine'); }],
  ];
  for (const [what, change] of cases) {
    const s = await setup(t), list = s.publish();
    change(s, list);
    s.put(OWN, list);
    s.put(LATEST, s.publish('0.71.0'));
    const parts = s.make();
    await parts.start(10_000);
    assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.71.0', what);
  }
});

test('an installed list that needs a newer core is used, and that is logged once', async (t) => {
  const { publish, put, make, docker, logged, server } = await setup(t);
  put(OWN, publish('0.70.0', (l) => { l.parts.dashboard.needs = { core: '0.70.0' }; l.parts.gateway.needs = { core: '0.70.0', head: '0.70.0' }; }));
  await make().start(10_000);
  assert.equal(logged.mock.callCount(), 0);
  const older = make('0.69.0');
  await older.start(10_000);
  assert.equal(older.ready, true);
  docker.tags.delete('shebang-tubs/sites:0.70.0');
  await assert.rejects(older.image('sites'), { status: 503 });
  while (!docker.tags.has('shebang-tubs/sites:0.70.0')) await delay(10);
  assert.equal(logged.mock.callCount(), 1);
  assert.match(String(logged.mock.calls[0]!.arguments[0]), /gateway 0\.70\.0 needs core 0\.70\.0.*0\.69\.0/);
  assert.ok(server.asked.length);
});

test('a nightly takes the nightly feed, with the nightly key', async (t) => {
  const version = '0.70.0-nightly.20261228020000';
  const { publish, put, make, lists } = await setup(t, { version, channel: 'nightly' });
  put(`${RELEASES}download/nightly/tubs.signed.json`, publish(version, (l) => { l.channel = 'nightly'; }), SECRETS.nightly);
  const parts = make();
  await parts.start(10_000);
  assert.equal(parts.ready, true);
  assert.deepEqual(lists(), [`download/v${version}`, 'download/nightly']);
});

test('a list this core can\'t use installs nothing', async (t) => {
  for (const [what, version, change, why, says] of [
    ['a need for a newer core', '0.71.0', (l: any) => { l.parts.gateway.needs = { core: '0.71.0' }; }, /gateway.*needs core 0\.71\.0/, TOO_OLD],
    ['one older than this core', '0.69.0', () => {}, /older/, FAILED],
    ['the wrong key', '0.71.0', undefined, /signature/, FAILED],
  ] as const) {
    const { dir, publish, put, make, logged, docker } = await setup(t);
    put(LATEST, publish(version, change), change ? SECRETS.stable : SECRETS.nightly);
    const parts = make();
    await parts.start(10_000);
    assert.equal(parts.ready, false, what);
    assert.match(String(logged.mock.calls.at(-1)!.arguments[0]), why, what);
    await assert.rejects(parts.image('gateway'), { status: 503, message: says }, what);
    assert.equal(docker.loads(), 0, what);
    assert.deepEqual(await readdir(path.join(dir, 'parts')), [], what);
  }
  // What only other parts need doesn't matter here.
  const { publish, put, make } = await setup(t);
  put(LATEST, publish('0.71.0', (l) => { l.parts.dashboard.needs = { core: '0.71.0' }; l.parts.gateway.needs = { head: '0.71.0', core: '0.70.0' }; }));
  const parts = make();
  await parts.start(10_000);
  assert.equal(parts.ready, true);
});

test('a list that is too long isn\'t read to its end', async (t) => {
  const { server, make, logged } = await setup(t);
  let sent = 0;
  server.files[server.path(OWN)] = (_q, r) => {
    const more = () => { while (!r.destroyed && sent < 64 << 20) { sent += 65536; if (!r.write(Buffer.alloc(65536, 32))) return void r.once('drain', more); } r.end(); };
    more();
  };
  await make().start(10_000);
  assert.match(String(logged.mock.calls.at(-1)!.arguments[0]), /too long/);
  assert.ok(sent < 32 << 20);
});

test('it doesn\'t wait longer than it is told, says so meanwhile, and works once they are here', { timeout: 60_000 }, async (t) => {
  const { publish, put, make, server } = await setup(t);
  const list = publish();
  put(OWN, list);
  const slow = server.path(list.parts.sites.artifacts[0].url), archive = server.files[slow] as Buffer;
  let go: (() => void) | undefined;
  server.files[slow] = (_q, r) => { go = () => void r.end(archive); };
  const parts = make();
  let arrived = 0;
  parts.arrived(() => arrived++);
  // The archive comes only after `go`, so this ends because it stopped waiting.
  await parts.start(100);
  while (!go) await delay(10);
  assert.equal(parts.ready, false);
  await assert.rejects(parts.image('sites'), { status: 503, message: SITES });
  await assert.rejects(parts.image('gateway'), { status: 503, message: MESH });
  await assert.rejects(parts.image('head'), { status: 503, message: MESH });
  assert.throws(() => parts.clients(), { status: 503, message: MESH });
  assert.equal(server.asked.length, 2, 'asking starts no second attempt');
  go();
  while (!parts.ready) await delay(10);
  assert.equal(arrived, 1);
  parts.arrived(() => arrived++);
  assert.equal(arrived, 1, 'told once');
  assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.70.0');
  parts.clients();
});

test('parts that arrive before anyone listens are told of as soon as someone does', async (t) => {
  const { publish, put, make } = await setup(t);
  put(OWN, publish());
  const parts = make();
  await parts.start(0);
  while (!parts.ready) await delay(10);
  let arrived = 0;
  parts.arrived(() => arrived++);
  assert.equal(arrived, 1);
});

test('being asked doesn\'t bring the next attempt forward', async (t) => {
  const { make, lists } = await setup(t);
  const parts = make();
  await parts.start(10_000);
  for (let i = 0; i < 3; i++) await assert.rejects(parts.image('sites'), { status: 503, message: FAILED });
  assert.throws(() => parts.clients(), { status: 503, message: FAILED });
  assert.equal(lists().length, 2);
});

test('a failed download is tried again by itself', { timeout: 60_000 }, async (t) => {
  const { publish, put, make, lists } = await setup(t, { retryMs: 50 });
  const parts = make();
  let arrived = 0;
  parts.arrived(() => arrived++);
  await parts.start(10_000);
  while (lists().length < 4) await delay(10);
  put(OWN, publish());
  while (!parts.ready) await delay(10);
  assert.equal(arrived, 1);
  await parts.image('sites');
});

test('an image that is removed later comes back, and the others work meanwhile', { timeout: 60_000 }, async (t) => {
  const { publish, put, make, docker, server, lists } = await setup(t);
  put(OWN, publish());
  const parts = make();
  await parts.start(10_000);
  let arrived = 0;
  parts.arrived(() => arrived++);
  docker.tags.delete('shebang-tubs/gateway:0.70.0');
  await assert.rejects(parts.image('gateway'), { status: 503, message: MESH });
  assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.70.0');
  // All of that attempt, not only the image: the next start below uses the same folder.
  while (!arrived) await delay(10);
  assert.equal(await parts.image('gateway'), 'shebang-tubs/gateway:0.70.0');
  assert.equal(lists().length, 1);
  // Also at a start, after the list expired: what is installed stays so.
  docker.tags.delete('shebang-tubs/sites:0.70.0');
  await rm(parts.clients(), { recursive: true });
  const next = make();
  await next.start(10_000);
  assert.equal(await next.image('sites'), 'shebang-tubs/sites:0.70.0');
  next.clients();
  assert.equal(lists().length, 1);
  assert.equal(server.asked.length, 8);
});

/** A slim core whose installed list's files were removed from GitHub, as an old nightly's are, and that lost an image. */
async function deleted(t: TestContext, o: Parameters<typeof setup>[1] = {}) {
  const s = await setup(t, o), list = s.publish();
  s.put(OWN, list);
  await s.make().start(10_000);
  const kept = { ...s.server.files };
  for (const file of Object.keys(s.server.files)) delete s.server.files[file];
  s.docker.tags.delete('shebang-tubs/gateway:0.70.0');
  s.server.asked.length = 0;
  return { ...s, back: () => void Object.assign(s.server.files, kept) };
}

test('once the installed list\'s files are gone for good, the feed\'s parts are installed instead', async (t) => {
  const { dir, make, put, publish, lists } = await deleted(t);
  put(LATEST, publish('0.72.0'));
  const parts = make();
  await parts.start(10_000);
  assert.equal(parts.ready, true);
  for (const [part, repo] of [['sites', 'sites'], ['gateway', 'gateway'], ['head', 'mesh-hub']] as const) assert.equal(await parts.image(part), `shebang-tubs/${repo}:0.72.0`);
  assert.deepEqual(lists(), ['download/v0.70.0', 'latest/download']);
  assert.equal(JSON.parse(await readFile(path.join(dir, 'parts/installed.json'), 'utf8')).version, '0.72.0');
  const next = make();
  await next.start(10_000);
  assert.equal(await next.image('sites'), 'shebang-tubs/sites:0.72.0');
  assert.equal(lists().length, 2, 'it is the installed one now');
});

test('also in a tubd that runs: what is here is used until all of the new list is, and that is told once', async (t) => {
  const s = await setup(t), list = s.publish();
  s.put(OWN, list);
  const parts = s.make();
  await parts.start(10_000);
  let arrived = 0;
  parts.arrived(() => arrived++);
  delete s.server.files[s.server.path(list.parts.gateway.artifacts[0].url)];
  const newer = s.publish('0.72.0'), slow = s.server.path(newer.parts.head.artifacts[0].url), archive = s.server.files[slow] as Buffer;
  let go: (() => void) | undefined;
  s.server.files[slow] = (_q, r) => { go = () => void r.end(archive); };
  s.put(LATEST, newer);
  s.docker.tags.delete('shebang-tubs/gateway:0.70.0');
  await assert.rejects(parts.image('gateway'), { status: 503 });
  while (!go) await delay(10);
  assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.70.0');
  assert.equal(arrived, 0);
  go();
  while (!arrived) await delay(10);
  assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.72.0');
  assert.equal(await parts.image('gateway'), 'shebang-tubs/gateway:0.72.0');
  assert.equal(arrived, 1);
});

test('the installed list is kept while its files may come back', async (t) => {
  const cases: [string, (s: Awaited<ReturnType<typeof deleted>>) => void][] = [
    ['GitHub answers 503', (s) => { s.server.files[s.server.path(`${RELEASES}download/v0.70.0/gateway-amd64.tar.gz`)] = (_q, r) => void r.writeHead(503).end(); }],
    ['Docker does not answer', (s) => s.docker.fail('Cannot connect to the Docker daemon')],
  ];
  for (const [what, fail] of cases) {
    const s = await deleted(t, { retryMs: 50 });
    s.put(LATEST, s.publish('0.72.0'));
    fail(s);
    const parts = s.make();
    await parts.start(10_000);
    assert.equal(parts.ready, false, what);
    assert.deepEqual(s.lists(), [], `${what}: no other list is looked at`);
    s.back();
    s.docker.fail('');
    while (!parts.ready) await delay(10);
    assert.equal(await parts.image('gateway'), 'shebang-tubs/gateway:0.70.0', what);
  }
});

test('the feed\'s list passes the same checks, and is never older than the installed one', async (t) => {
  for (const [what, version, change, key, why, says] of [
    ['a need for a newer core', '0.72.0', (l: any) => { l.parts.sites.needs = { core: '0.71.0' }; }, SECRETS.stable, /sites.*needs core 0\.71\.0/, TOO_OLD],
    ['the wrong key', '0.72.0', () => {}, SECRETS.nightly, /signature/, FAILED],
    ['an expired one', '0.72.0', (l: any) => { l.expires = '2026-01-01T00:00:00.000Z'; }, SECRETS.stable, /expired/, FAILED],
    ['older than what is installed', '0.69.0', () => {}, SECRETS.stable, /older than the installed one, 0\.70\.0/, FAILED],
  ] as const) {
    const { dir, make, put, publish, logged, docker } = await deleted(t);
    put(LATEST, publish(version, change), key);
    const before = docker.loads(), parts = make('0.68.0');
    await parts.start(10_000);
    assert.equal(parts.ready, false, what);
    assert.match(String(logged.mock.calls.at(-1)!.arguments[0]), why, what);
    await assert.rejects(parts.image('gateway'), { status: 503, message: says }, what);
    assert.equal(await parts.image('sites'), 'shebang-tubs/sites:0.70.0', `${what}: what is here still works`);
    assert.equal(docker.loads(), before, what);
    assert.equal(JSON.parse(await readFile(path.join(dir, 'parts/installed.json'), 'utf8')).version, '0.70.0', what);
  }
});
