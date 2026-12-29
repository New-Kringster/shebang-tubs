// Alerts as a module: off sends and lists nothing and keeps its channels, what was being sent still arrives, and the
// image clean-up it sets the limit for goes on without it.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import type { CallCtx } from '../src/actions/registry.ts';
import { registry } from '../src/actions/catalog/index.ts';
import { AlertDesk } from '../src/alert-desk.ts';
import type { HandlerDeps } from '../src/api.ts';
import { InstanceSettings } from '../src/instance.ts';
import { Alerts } from '../src/modules/alerts/alerts.ts';
import alertsModule from '../src/modules/alerts/module.ts';
import { ModuleHost } from '../src/modules/host.ts';
import { TubStore } from '../src/store.ts';

let dir: string, made = 0;
const got: string[] = [];
/** What the webhook does before it answers. */
let slow: () => Promise<unknown> = async () => undefined;
const hook = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  await slow();
  got.push(JSON.parse(body).title);
  res.end();
});
const opened: ModuleHost[] = [];
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-alerts-module-'));
  await once(hook.listen(0, '127.0.0.1'), 'listening');
});
after(async () => {
  await Promise.all(opened.map((m) => m.close().catch(() => undefined)));
  hook.closeAllConnections();
  hook.close();
  await rm(dir, { recursive: true, force: true });
});

async function tubs(state = path.join(dir, String(++made))) {
  await mkdir(state, { recursive: true });
  got.length = 0;
  slow = async () => undefined;
  const desk = new AlertDesk(), instance = new InstanceSettings(state);
  await instance.init();
  const modules = new ModuleHost({ stateDir: state, registry, services: {
    'alert-desk': desk, 'image-cleanup': { above: (percent: number) => instance.cleanAbove(percent) },
  } });
  opened.push(modules);
  await modules.init([alertsModule]);
  const act = (id: string, input: object = {}) => Promise.resolve(registry.get(id)!.run(input as never, { by: 'owner' } as unknown as CallCtx, { modules } as HandlerDeps)) as Promise<any>;
  const url = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/`;
  return { desk, instance, modules, act, state, url };
}

it('off sends and lists nothing and keeps the channels, and on sends again', async () => {
  const t = await tubs();
  assert.equal(t.modules.list()[0]!.losing, undefined, 'with no channel it doesn’t ask');
  await t.act('alerts.channel.add', { url: t.url });
  assert.equal(t.modules.list()[0]!.losing, '1 channel');
  await t.act('alerts.channel.add', { url: t.url, events: ['disk.full'] });
  assert.equal(t.modules.list()[0]!.losing, '2 channels');
  await t.desk.emit('deploy.failed', { tub: 'notes', title: 'one' });
  assert.deepEqual([got, (await t.desk.recent(50)).map((a) => a.title)], [['one'], ['one']]);
  assert.ok(t.desk.isOpen('deploy.failed:notes'));

  assert.equal((await t.modules.set('alerts', false)).state, 'off');
  await t.desk.emit('deploy.failed', { tub: 'blog', title: 'two' });
  await t.desk.resolve('deploy.failed:notes', { title: 'notes is back' });
  assert.deepEqual([got, await t.desk.recent(50), await t.desk.limits(), t.desk.isOpen('deploy.failed:notes')], [['one'], [], undefined, false]);
  await assert.rejects(t.act('alerts.get'), /Alerts is off/);

  await t.modules.set('alerts', true);
  await t.desk.emit('deploy.failed', { tub: 'blog', title: 'three' });
  assert.deepEqual([got, (await t.act('alerts.get')).recent.map((a: { title: string }) => a.title)], [['one', 'three'], ['three', 'one']]);
  assert.equal((await t.desk.limits())!.diskPercent, 90);
});

it('a message being sent when it is turned off still arrives', { timeout: 10_000 }, async () => {
  const t = await tubs();
  await t.act('alerts.channel.add', { url: t.url });
  let arrived!: () => void;
  const asked = new Promise<void>((ok) => { arrived = ok; });
  slow = () => { arrived(); return new Promise((r) => setTimeout(r, 200)); };
  void t.desk.emit('deploy.failed', { title: 'on its way' });
  await asked;
  await t.modules.set('alerts', false);
  assert.deepEqual(got, ['on its way']);
  assert.equal(JSON.parse(await readFile(path.join(t.state, 'alerts.json'), 'utf8')).channels[0].last.ok, true);
});

it('a channel that never answers doesn’t hold up the stop', { timeout: 10_000 }, async () => {
  const state = path.join(dir, 'stuck');
  await mkdir(state);
  const never = (_url: string, { signal }: RequestInit) => new Promise<never>((_, no) => {
    signal!.throwIfAborted();
    signal!.addEventListener('abort', () => no(new Error('gone')));
  });
  const alerts = new Alerts(state, { closeMs: 50, fetch: never as typeof fetch });
  await alerts.addChannel({ url: 'https://hooks.example.com/stuck' });
  const sent = [alerts.emit('deploy.failed', { tub: 'a', title: 'a' }), alerts.emit('deploy.failed', { tub: 'b', title: 'b' })];
  const began = Date.now();
  await alerts.close();
  assert.ok(Date.now() - began < 2000);
  await Promise.all(sent);
  assert.deepEqual((await alerts.recent(50)).map((a) => a.title), ['b', 'a'], 'both stay in the list');
});

it('image clean-up keeps the limit that was set, on or off', async () => {
  const t = await tubs();
  assert.equal(t.instance.cleaningAbove, 85);
  await t.act('alerts.set', { pruneAbovePercent: 0 });
  assert.equal(t.instance.cleaningAbove, 0);
  await t.modules.set('alerts', false);
  const later = new InstanceSettings(t.state);
  await later.init();
  assert.equal(later.cleaningAbove, 0, 'never stays never');
});

it('with settings it can’t read it says so, and nothing is written over them', async () => {
  const state = path.join(dir, 'damaged');
  await mkdir(state);
  await writeFile(path.join(state, 'alerts.json'), '{"channels": [');
  const t = await tubs(state);
  const [m] = t.modules.list();
  assert.deepEqual([m!.state, m!.reason], ['failed', 'The alert settings can’t be read (.tubd/alerts.json).']);
  await t.desk.emit('deploy.failed', { title: 'x' });
  assert.equal(await readFile(path.join(state, 'alerts.json'), 'utf8'), '{"channels": [');
  assert.equal(t.instance.cleaningAbove, undefined, 'and no image is cleaned up on a guess');
});

it('a list of recent alerts that was cut short starts anew', async () => {
  const state = path.join(dir, 'log');
  await mkdir(state);
  await writeFile(path.join(state, 'alerts-log.json'), '[{"id":');
  const t = await tubs(state);
  await t.desk.emit('deploy.failed', { title: 'x' });
  assert.deepEqual((await t.desk.recent(5)).map((a) => a.title), ['x']);
});

it('the minute check goes on cleaning up with nobody to tell', async () => {
  const root = path.join(dir, 'store');
  const instance = new InstanceSettings(path.join(root, '.tubd'));
  const store = new TubStore({ dir: root, hostAddress: 'localhost', portRange: [21000, 21009], alerts: new AlertDesk(), instance });
  await store.init();
  await instance.init();
  let cleaned = 0;
  store.pruneImages = async () => { cleaned++; return { removed: [], bytes: 0 } as never; };
  await store.watch();
  assert.equal(cleaned, 0, 'not before there is a limit');
  await instance.cleanAbove(1);
  await store.watch();
  assert.equal(cleaned, 1);
});
