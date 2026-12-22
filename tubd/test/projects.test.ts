// Projects across instances (src/projects.ts): two instances' tubs in one
// project on one mesh head, a real Hub in process. The sidecars are folders
// holding the state.json the real one keeps; the WireGuard side is the lab
// (scripts/projects-lab.sh).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { TubError } from '../src/errors.ts';
import { parseMeta } from '../src/meta.ts';
import { Projects, stateOf, type HeadCall, type HeadProject, type LocalPart } from '../src/projects.ts';

const WG = (n: number) => Buffer.alloc(32, n).toString('base64');
const OWNER = { sub: 'owner' };
const HEAD = 'https://head.test';

async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'projects-'));
  const hub = new Hub(await new JsonHubHost(undefined, { uncapped: () => true }).init(), new DatabaseSync(':memory:'), { ...HUB_DEFAULTS, publicUrl: HEAD, endpoint: 'head.test:51820' });
  await hub.init();
  await hub.agentHello(WG(200));
  let n = 0;
  /** A tub's sidecar joins the head as <tub>-<place>, and keeps its token where tubd reads it. */
  const join = async (tub: string, place: string) => {
    const { code } = await hub.createCode(OWNER, { name: `${tub}-${place}` });
    const j = await hub.join({ code, publicKey: WG(++n), hostname: `${tub}-${place}` }, '192.0.2.1');
    const side = path.join(dir, place, tub);
    await mkdir(side, { recursive: true });
    await writeFile(path.join(side, 'state.json'), JSON.stringify({ server: HEAD, token: j.token }));
    return { side, token: j.token as string, node: j.node };
  };
  const calls: string[] = [];
  const call: HeadCall = async (server, token, method, body) => {
    assert.equal(server, HEAD);
    calls.push(method);
    const node = hub.nodeByToken(token);
    return (method === 'GET' ? hub.projectOf(node) : await hub.setProject(node, body as Record<string, unknown>)) as HeadProject;
  };
  /** An instance: its tubs, as the store would give them. */
  const instance = (place: string, local: LocalPart[], c: HeadCall = call) => new Projects({ local: async () => local, place: () => place, call: c });
  return { dir, hub, join, call, calls, instance };
}

const up = [{ state: 'running' }];

test('tub.yaml project: a name like a tub\'s, optional', () => {
  assert.equal(parseMeta('name: notes-web\nproject: notes\n').project, 'notes');
  assert.equal(parseMeta('name: notes-web\n').project, undefined);
  assert.equal(parseMeta('name: notes-web\nproject: ""\n').project, undefined);
  assert.throws(() => parseMeta('name: notes-web\nproject: Notes App\n'), /project must be a project name/);
  assert.throws(() => parseMeta('name: notes-web\nproject: [notes]\n'), /project must be a project name/);
});

test('state of a part: running, partial or stopped', () => {
  assert.equal(stateOf([{ state: 'running' }, { state: 'running' }]), 'running');
  assert.equal(stateOf([{ state: 'running' }, { state: 'exited' }]), 'partial');
  assert.equal(stateOf([{ state: 'exited' }]), 'stopped');
  assert.equal(stateOf([]), 'stopped');
});

test('two instances: each tells the head its parts, each sees the whole project, and the parts reach each other by tub name', async () => {
  const t = await setup();
  const web = await t.join('web', 'home');
  const db = await t.join('db', 'office');
  const other = await t.join('blog', 'home');
  const home = t.instance('home', [
    { tub: 'web', project: 'notes', head: { server: HEAD, dir: web.side }, services: up },
    { tub: 'blog', head: { server: HEAD, dir: other.side }, services: up },
  ]);
  const office = t.instance('office', [{ tub: 'db', project: 'notes', head: { server: HEAD, dir: db.side }, services: [{ state: 'running' }, { state: 'exited' }] }]);

  assert.equal(await home.sync(), 0);
  assert.equal(await office.sync(), 0);
  // Told once: a second pass changes nothing at the head and calls nothing.
  const before = t.calls.length;
  assert.equal(await home.sync(), 0);
  assert.equal(t.calls.length, before);

  const fromHome = await home.list();
  assert.equal(fromHome.length, 1);
  assert.equal(fromHome[0]!.name, 'notes');
  assert.deepEqual(
    fromHome[0]!.parts.map((p) => [p.part, p.place, p.here, p.state ?? null, p.machine]),
    [
      ['web', 'home', true, 'running', 'web-home'],
      ['db', 'office', false, null, 'db-office'],
    ],
  );
  assert.equal(fromHome[0]!.parts[1]!.address, db.node.address);
  const fromOffice = await office.get('notes');
  assert.deepEqual(fromOffice.parts.map((p) => [p.part, p.here, p.state ?? null]), [['db', true, 'partial'], ['web', false, null]]);

  // Over the mesh: web looks up db by its tub name; blog, outside the project, doesn't get it.
  const names = (token: string) => (t.hub.nodeConfig(t.hub.nodeByToken(token)) as { dns: { records: { name: string; address: string }[] } }).dns.records;
  assert.equal(names(web.token).find((r) => r.name === 'db')?.address, db.node.address);
  assert.equal(names(db.token).find((r) => r.name === 'web')?.address, web.node.address);
  assert.equal(names(other.token).find((r) => r.name === 'db'), undefined);

  await assert.rejects(home.get('nope'), (e: TubError) => e.status === 404);
});

test('a tub leaving the project, a new machine, a sidecar still joining', async () => {
  const t = await setup();
  const web = await t.join('web', 'home');
  const local: LocalPart[] = [{ tub: 'web', project: 'notes', head: { server: HEAD, dir: web.side }, services: up }];
  const home = t.instance('home', local);
  await home.sync();
  assert.equal(t.hub.projectOf(t.hub.nodeByToken(web.token)).project, 'notes');

  // project: taken out of tub.yaml and redeployed: the head forgets it.
  delete local[0]!.project;
  await home.sync();
  assert.equal(t.hub.projectOf(t.hub.nodeByToken(web.token)).project, null);

  // The sidecar joined again (a new machine, a new token): it is told again.
  local[0]!.project = 'notes';
  await home.sync();
  const again = await t.join('web', 'home');
  await home.sync();
  assert.equal(t.hub.projectOf(t.hub.nodeByToken(again.token)).project, 'notes');

  // A tub whose sidecar hasn't joined yet waits, and its project says why parts elsewhere are missing.
  const fresh = path.join(t.dir, 'home', 'fresh');
  await mkdir(fresh, { recursive: true });
  const waiting = t.instance('home', [{ tub: 'fresh', project: 'later', head: { server: HEAD, dir: fresh }, services: up }]);
  assert.equal(await waiting.sync(), 1);
  assert.match((await waiting.get('later')).note ?? '', /show in a moment|hasn't joined/);
});

test('without a mesh head, or with one from before projects, the project shows this instance\'s parts and says why', async () => {
  const t = await setup();
  const off = t.instance('home', [{ tub: 'web', project: 'notes', services: up }]);
  const p = await off.get('notes');
  assert.deepEqual(p.parts.map((x) => x.part), ['web']);
  assert.match(p.note ?? '', /Switch the mesh on/);
  assert.match(p.note ?? '', /mesh web on/);

  const web = await t.join('web', 'home');
  let tries = 0;
  const old: HeadCall = async () => {
    tries++;
    throw new TubError(501, `the mesh head at ${HEAD} doesn't know projects yet`);
  };
  const legacy = t.instance('home', [{ tub: 'web', project: 'notes', head: { server: HEAD, dir: web.side }, services: up }], old);
  assert.equal(await legacy.sync(), 0, 'not waiting: the head will not learn it by trying again');
  await legacy.sync();
  assert.equal(tries, 1, 'left alone after the first 501');
  assert.match((await legacy.get('notes')).note ?? '', /doesn't know projects yet/);
});

test('calls out stale project DNS even when a WireGuard handshake is recent', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'project-stale-'));
  try {
    await writeFile(path.join(dir, 'state.json'), JSON.stringify({ token: 'local' }));
    const p = new Projects({
      local: async () => [{ tub: 'web', project: 'notes', head: { server: HEAD, dir }, services: up }],
      place: () => 'home',
      call: async () => ({ project: 'notes', clashes: [], parts: [
        { part: 'web', machine: 'web-home', self: true, online: true, address: '100.96.16.1', controlStale: true },
      ] }),
    });
    const project = await p.get('notes');
    assert.equal(project.parts[0]?.controlStale, true);
    assert.match(project.note ?? '', /web-home.*DNS/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('two machines claiming one part name: the project names the clash', async () => {
  const t = await setup();
  const a = await t.join('web', 'home');
  const b = await t.join('web', 'office');
  await t.instance('home', [{ tub: 'web', project: 'notes', head: { server: HEAD, dir: a.side }, services: up }]).sync();
  const office = t.instance('office', [{ tub: 'web', project: 'notes', head: { server: HEAD, dir: b.side }, services: up }]);
  await office.sync();
  const p = await office.get('notes');
  assert.deepEqual(p.clashes, ['web']);
  assert.deepEqual(p.parts.map((x) => [x.part, x.place, x.here]), [['web', 'office', true], ['web', 'home', false]]);
});
