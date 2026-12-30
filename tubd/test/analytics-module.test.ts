// Visitor analytics as a module: off, the script apps load still answers and does nothing, the addresses go straight to
// the tubs, and what was counted is kept.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import type { CallCtx } from '../src/actions/registry.ts';
import { registry } from '../src/actions/catalog/index.ts';
import type { HandlerDeps } from '../src/api.ts';
import type { TubError } from '../src/errors.ts';
import analytics from '../src/modules/analytics/module.ts';
import { ModuleHost } from '../src/modules/host.ts';
import { Visits } from '../src/visits.ts';

let root: string, made = 0;
const ends: (() => Promise<unknown>)[] = [];
before(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'tubd-analytics-module-')); });
after(async () => {
  for (const end of ends) await end().catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});
const owner = { by: 'owner', caller: { kind: 'owner', session: 's' } } as unknown as CallCtx;
/** How long the addresses wait before they follow: longer than an update takes, on a busy machine too. */
const SETTLE = 500;
const settled = () => new Promise((r) => setTimeout(r, SETTLE + 100));

async function tubs(state = path.join(root, `s${made++}`)) {
  await mkdir(state, { recursive: true });
  const moved: boolean[] = [];
  /** What finding the visitor's address waits for. */
  const gate = { wait: async (): Promise<unknown> => undefined };
  const visits = new Visits({
    tubs: async () => [{ name: 'notes', hostnames: ['notes.example.com'] }, { name: 'blog', hostnames: ['blog.example.com'] }, { name: 'home', hostnames: [] }],
    clientAddress: async () => { await gate.wait(); return '203.0.113.9'; },
    log: path.join(state, 'access.log'), reroute: async () => void moved.push(visits.fronted), settleMs: SETTLE,
  });
  const modules = new ModuleHost({ stateDir: state, registry, services: { visits } });
  assert.equal(visits.fronted, true, 'until the features have started nothing changes course');
  await modules.init([analytics]);
  visits.ready();
  const web = http.createServer((req, res) => void visits.route(req, res, new URL(req.url!, 'http://x').pathname, req.method!).then((ours) => ours || res.writeHead(418).end(), () => res.writeHead(500).end()));
  await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok));
  ends.push(async () => { web.closeAllConnections(); web.close(); await modules.close(); });
  const ask = (p: string, body?: object, host = 'notes.example.com') => new Promise<{ status: number; text: string }>((ok, no) => {
    const r = http.request({ port: (web.address() as AddressInfo).port, path: p, method: body ? 'POST' : 'GET', headers: { host, 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605' } }, async (res) => {
      let text = '';
      for await (const c of res) text += c;
      ok({ status: res.statusCode!, text });
    }).on('error', no);
    r.end(body && JSON.stringify(body));
  });
  const act = async (id: string, input: object = {}): Promise<any> => registry.get(id)!.run(input as never, owner, { modules } as HandlerDeps);
  const visit = () => ask('/_shebang/analytics/e', { k: 'pageview', u: '/', h: 'notes.example.com' });
  return { state, moved, gate, visits, modules, ask, act, visit };
}

it('off, pages still get a script that does nothing, and turned on the numbers are still there', async () => {
  const t = await tubs();
  assert.match((await t.ask('/_shebang/analytics.js')).text, /sendBeacon/);
  assert.equal((await t.visit()).status, 202);
  assert.equal(t.modules.list()[0]!.losing, '2 apps', 'one has no address to visit');
  assert.equal((await t.visits.telemetry()).pageviews24h, 1);

  await t.modules.set('analytics', false);
  const script = await t.ask('/_shebang/analytics.js');
  assert.equal(script.status, 200);
  const w: { shebang?: { track: (name: string) => void } } = {};
  new Function('window', script.text)(w);
  assert.doesNotThrow(() => w.shebang!.track('signup'), 'an app that counts its own events keeps working');
  assert.equal((await t.visit()).status, 404);
  assert.equal((await t.ask('/_shebang/else')).status, 418, 'not ours');
  assert.equal((await t.visits.telemetry()).pageviews24h, 0);
  await assert.rejects(t.act('tub.analytics', { name: 'notes' }), (e: TubError) => e.status === 409 && /^Visitor analytics is off/.test(e.message));

  await t.modules.set('analytics', true);
  assert.equal((await t.act('tub.analytics', { name: 'notes' })).totals.pageviews, 1);
});

it('the addresses follow it, once, and an update doesn’t move them', async () => {
  const t = await tubs();
  await settled();
  assert.deepEqual(t.moved, [], 'the start itself moves nothing: the addresses are set right after it');
  assert.equal(t.visits.fronted, true);
  await t.modules.replace('analytics', { ...analytics });
  await t.modules.replace('analytics', analytics);
  await settled();
  assert.deepEqual(t.moved, []);
  await t.modules.set('analytics', false);
  await settled();
  assert.deepEqual(t.moved, [false]);
  await t.modules.set('analytics', true);
  await settled();
  assert.deepEqual(t.moved, [false, true]);
  await t.act('analytics.set', { traffic: false });
  assert.deepEqual(t.moved, [false, true, false], 'at once when the owner asks for it');
  await t.modules.set('analytics', false);
  await settled();
  assert.equal(t.moved.length, 3, 'they were straight already');
});

it('a visit that is being counted at a stop is counted', { timeout: 10_000 }, async () => {
  const t = await tubs();
  let arrived!: () => void, go!: () => void;
  const asked = new Promise<void>((ok) => { arrived = ok; });
  t.gate.wait = () => { arrived(); return new Promise<void>((ok) => { go = ok; }); };
  const visit = t.visit();
  await asked;
  const off = t.modules.set('analytics', false);
  await settled();
  go();
  assert.equal((await visit).status, 202);
  await off;
  await t.modules.set('analytics', true);
  assert.equal((await t.act('tub.analytics', { name: 'notes' })).totals.pageviews, 1);
});

it('with settings it can’t read it counts nobody, and says so', async () => {
  const state = path.join(root, 'damaged');
  await mkdir(state);
  await writeFile(path.join(state, 'analytics.json'), '{"off":["no');
  const t = await tubs(state), [m] = t.modules.list();
  assert.deepEqual([m!.state, m!.reason], ['failed', 'The analytics settings can’t be read (.tubd/analytics.json).']);
  assert.equal((await t.visit()).status, 404);
  assert.equal(t.visits.fronted, false);
  assert.equal(await readFile(path.join(state, 'analytics.json'), 'utf8'), '{"off":["no');
});
