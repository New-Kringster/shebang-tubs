// Off-site copies as a module: each snapshot is copied once it is taken, a copy cut short by a stop goes out at the next
// start, and the settings are never taken for none.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import type { CallCtx } from '../src/actions/registry.ts';
import { registry } from '../src/actions/catalog/index.ts';
import { AlertDesk } from '../src/alert-desk.ts';
import type { HandlerDeps } from '../src/api.ts';
import { TubError } from '../src/errors.ts';
import { ModuleHost } from '../src/modules/host.ts';
import { Copies } from '../src/modules/offsite/copies.ts';
import offsite from '../src/modules/offsite/module.ts';
import { Offsite } from '../src/modules/offsite/offsite.ts';
import type { SnapshotShelf } from '../src/snapshot-shelf.ts';
import { CARDS } from '../src/summon-cards.ts';

let dir: string, made = 0;
/** The bucket, and what it does before it answers a copy. */
const bucket = new Map<string, Buffer>();
let slow: () => Promise<unknown>, status: number;
const s3 = http.createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x'), key = decodeURIComponent(url.pathname).replace(/^\/bkt\/?/, '');
  const chunks: Buffer[] = [];
  try { for await (const c of req) chunks.push(c as Buffer); } catch { return; }
  if (req.method === 'PUT') {
    await slow();
    if (status !== 200) return void res.writeHead(status).end('<Error><Message>go away</Message></Error>');
    bucket.set(key, Buffer.concat(chunks));
    return void res.end();
  }
  if (req.method === 'DELETE') return void (bucket.delete(key), res.writeHead(204).end());
  if (key) return void (bucket.has(key) ? res.end(bucket.get(key)) : res.writeHead(404).end());
  res.end([...bucket.keys()].filter((k) => k.startsWith(url.searchParams.get('prefix')!)).map((k) => `<Contents><Key>${k}</Key><Size>1</Size><LastModified>2026-12-30T00:00:00Z</LastModified></Contents>`).join(''));
});
const opened: ModuleHost[] = [];
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-offsite-module-'));
  await once(s3.listen(0, '127.0.0.1'), 'listening');
});
after(async () => {
  await Promise.all(opened.map((m) => m.close().catch(() => undefined)));
  s3.closeAllConnections();
  s3.close();
  await rm(dir, { recursive: true, force: true });
});
const settings = () => ({ endpoint: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`, bucket: 'bkt', accessKeyId: 'a', secretAccessKey: 'b', on: true });

/** The core's snapshots, as the module sees them. */
async function shelf(state: string) {
  const all = new Map<string, { id: string; offsite?: string }[]>(), takers = new Set<(tub: string, id: string) => void>();
  const file = (tub: string, id: string) => path.join(state, `${tub}-${id}.zip`);
  const it: SnapshotShelf = {
    onTaken: (fn) => { takers.add(fn); return () => takers.delete(fn); },
    tubs: async () => [...all.keys()],
    list: async (tub) => all.get(tub) ?? [],
    file: async (tub, id) => file(tub, id),
    copied: async (tub, id, at) => { all.get(tub)!.find((s) => s.id === id)!.offsite = at; },
    takeIn: async (tub, id, fetch) => { await fetch(file(tub, id)); all.set(tub, [{ id, offsite: 'x' }, ...(all.get(tub) ?? [])]); return { id, at: 'x', reason: 'manual', bytes: 1 }; },
  };
  const take = async (tub: string, id: string) => {
    await writeFile(file(tub, id), `${tub} ${id}`);
    all.set(tub, [{ id }, ...(all.get(tub) ?? [])]);
    for (const t of takers) t(tub, id);
  };
  return { it, all, take, file };
}

async function tubs(state = path.join(dir, String(++made))) {
  await mkdir(state, { recursive: true });
  bucket.clear();
  slow = async () => undefined;
  status = 200;
  const desk = new AlertDesk(), told: string[] = [], snapshots = await shelf(state);
  desk.attach({ emit: async (e: string) => void told.push(e), resolve: async (k: string) => void told.push(`over ${k}`), isOpen: () => false, limits: async () => { throw new Error(); }, recent: async () => [] } as never);
  const modules = new ModuleHost({ stateDir: state, registry, services: { 'alert-desk': desk, snapshots: snapshots.it } });
  opened.push(modules);
  await modules.init([offsite]);
  const deps = { modules } as HandlerDeps;
  const act = (id: string, input: object = {}) => Promise.resolve(registry.get(id)!.run(input as never, { by: 'owner' } as unknown as CallCtx, deps)) as Promise<any>;
  /** Until every copy that is waiting went out. */
  const through = () => act('offsite.sync');
  return { modules, act, through, told, state, deps, ...snapshots };
}

it('copies each snapshot once it is taken, while it is on', async () => {
  const t = await tubs();
  await t.take('notes', 's0');
  assert.deepEqual([...bucket.keys()], [], 'nothing before it is set up');
  await t.act('offsite.set', { ...settings(), keep: 2 });
  await t.take('notes', 's1');
  await t.take('notes', 's2');
  assert.deepEqual((await t.through()).copied, [], 'both went out by themselves, and s0 is past what is kept');
  assert.deepEqual([...bucket.keys()], ['tubs/notes/s1.zip', 'tubs/notes/s2.zip']);
  assert.ok(t.all.get('notes')!.slice(0, 2).every((s) => s.offsite));
  assert.ok(t.told.every((e) => e === 'over offsite.failed'));

  await t.modules.set('offsite', false);
  await t.take('notes', 's3');
  await assert.rejects(t.act('offsite.list'), (e: TubError) => e.status === 409 && /^Off-site copies is off/.test(e.message));
  await t.modules.set('offsite', true);
  assert.equal(bucket.size, 2);
  assert.deepEqual((await t.through()).copied, ['notes/s3'], 'what it missed goes with Copy all');
  assert.deepEqual((await t.act('offsite.list', { tub: 'notes' })).map((c: { id: string }) => c.id), ['s3', 's2']);
});

it('a copy under way at a stop is finished', { timeout: 15_000 }, async () => {
  const t = await tubs();
  await t.act('offsite.set', settings());
  let arrived!: () => void;
  const asked = new Promise<void>((ok) => { arrived = ok; });
  slow = () => { arrived(); return new Promise((r) => setTimeout(r, 200)); };
  await t.take('notes', 's1');
  await asked;
  await t.modules.set('offsite', false);
  assert.deepEqual([[...bucket.keys()], !!t.all.get('notes')![0]!.offsite], [['tubs/notes/s1.zip'], true]);
});

it('one that takes too long goes out at the next start, with those behind it and without an alert', { timeout: 15_000 }, async () => {
  const t = await tubs(), waiting = path.join(t.state, 'waiting.json');
  await t.modules.close();
  const open = async () => {
    const storage = new Offsite(t.state);
    await storage.start();
    const copies = new Copies({ storage, shelf: t.it, alerts: new AlertDesk(), waiting, closeMs: 50, log: () => undefined });
    await copies.start();
    return { storage, copies, stop: t.it.onTaken((tub, id) => copies.take(tub, id)) };
  };
  const one = await open();
  await one.storage.set(settings());
  let arrived!: () => void;
  const asked = new Promise<void>((ok) => { arrived = ok; });
  slow = () => { arrived(); return new Promise(() => undefined); };
  await t.take('notes', 's1');
  await t.take('notes', 's2');
  await t.take('blog', 's3');
  await asked;
  one.stop();
  await one.copies.close();
  assert.equal((await one.storage.get()).last, undefined, 'not a failed copy');
  assert.equal(bucket.size, 0);
  // Deleted before its turn came: there is nothing left to copy, and nothing to tell.
  t.all.delete('blog');
  slow = async () => undefined;
  const two = await open();
  two.stop();
  await two.copies.idle();
  assert.deepEqual([...bucket.keys()], ['tubs/notes/s1.zip', 'tubs/notes/s2.zip']);
  assert.deepEqual(JSON.parse(await readFile(waiting, 'utf8')), []);
  assert.equal((await two.storage.get()).last!.ok, true);
  await two.copies.close();
});

it('says when the storage refuses, and Copy all names how many are missing', async () => {
  const t = await tubs();
  await t.act('offsite.set', settings());
  status = 403;
  await t.take('notes', 's1');
  await assert.rejects(t.through(), /1 of 1 were not copied/);
  assert.ok(t.told.includes('offsite.failed'));
  assert.match((await t.act('offsite.get')).last.error, /403: go away/);
});

it('fetches a copy back, decrypted', async () => {
  const t = await tubs();
  await t.act('offsite.set', { ...settings(), passphrase: 'a long one' });
  await t.take('notes', 's1');
  await t.through();
  assert.equal(bucket.get('tubs/notes/s1.zip')!.subarray(0, 8).toString(), 'TUBSENC1');
  t.all.delete('notes');
  await rename(t.file('notes', 's1'), t.file('notes', 'gone'));
  assert.equal((await t.act('tub.offsite.pull', { name: 'notes', id: 's1' })).id, 's1');
  assert.equal(await readFile(t.file('notes', 's1'), 'utf8'), 'notes s1');
});

it('with settings it can’t read it says so, and nothing is written over them', async () => {
  const state = path.join(dir, 'damaged');
  await mkdir(state);
  await writeFile(path.join(state, 'offsite.json'), '{"on":tr');
  const t = await tubs(state);
  const [m] = t.modules.list();
  assert.deepEqual([m!.state, m!.reason, m!.ownSwitch], ['failed', 'The off-site settings can’t be read (.tubd/offsite.json).', true]);
  await t.take('notes', 's1');
  assert.equal(await readFile(path.join(state, 'offsite.json'), 'utf8'), '{"on":tr');
});

it('an agent’s card is settled once copies are set up, also while the module is off', async () => {
  const t = await tubs(), settled = async () => await CARDS.offsite!.settled!(t.deps, '');
  assert.equal(await settled(), false);
  await t.act('offsite.set', settings());
  assert.equal(await settled(), true);
  await t.modules.set('offsite', false);
  assert.equal(await settled(), false);
});
