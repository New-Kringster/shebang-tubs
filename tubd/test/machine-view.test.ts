import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import { createHash } from 'node:crypto';
import { buildView, cleanView, LOG_BYTES, viewQuery } from '../src/machine-view.mjs';
import { RemoteDashboard } from '../src/remote-dashboard.ts';

const tub = (over = {}) => ({ name: 'notes', createdAt: '2026-12-01T00:00:00Z', publicUrl: 'https://notes.example.com', url: 'http://192.0.2.4:20001',
  services: [{ service: 'app', state: 'running', health: 'healthy', exitCode: 0 }, { service: 'db', state: 'running', health: '', exitCode: 0 }], ...over });

test('a view query names one of three views and nothing else', () => {
  assert.deepEqual(viewQuery({ view: 'machine' }), { view: 'machine', range: '1h' });
  assert.deepEqual(viewQuery({ view: 'logs', name: 'notes', service: 'app' }), { view: 'logs', name: 'notes', service: 'app' });
  for (const bad of [null, [], {}, { view: 'env', name: 'notes' }, { view: 'app' }, { view: 'app', name: '../x' }, { view: 'machine', name: 'notes' },
    { view: 'machine', range: '30d' }, { view: 'logs', name: 'notes', service: 'a&follow=1' }, { view: 'app', name: 'notes', path: 'env' }])
    assert.equal(viewQuery(bad), undefined, JSON.stringify(bad));
});

test('a machine view survives missing readings and never carries unknown fields', async () => {
  const query = viewQuery({ view: 'machine' })!;
  const read = async (p: string) => {
    if (p === 'tubs') return [tub({ env: 'SECRET', color: '#2EC4B6' }), tub({ name: 'old', services: [{ service: 'app', state: 'exited', health: '', exitCode: 137 }] }),
      tub({ name: 'sick', publicUrl: 'javascript:alert(1)', url: undefined, services: [{ service: 'app', state: 'running', health: 'unhealthy', exitCode: 0 }] })];
    if (p === 'activity') return [{ at: '2026-12-01T00:00:00Z', summary: 'Deployed‮ notes', actor: 'owner', tub: 'notes', ok: true, error: 'SECRET' }];
    throw new Error('Too old');
  };
  const v = await buildView(query, read) as any;
  assert.deepEqual(v.apps.map((a: any) => [a.name, a.state, a.url]), [['notes', 'running', 'https://notes.example.com/'], ['old', 'stopped', 'https://notes.example.com/'], ['sick', 'problem', undefined]]);
  assert(!JSON.stringify(v).includes('SECRET') && !JSON.stringify(v).includes('‮'));
  // Connect checks what a machine sent with the same rules: a second pass changes nothing.
  assert.deepEqual(cleanView(query, v), v);
  await assert.rejects(buildView(query, async () => { throw new Error('down'); }));
});

test('a machine view carries load, drawings, service counts and hours', async () => {
  const query = viewQuery({ view: 'machine' })!;
  const ago = (hours: number) => ({ at: new Date(Date.now() - hours * 3600000).toISOString(), summary: 'Changed', ok: true });
  const ask = (rows: unknown[], over = {}) => buildView(query, async p => p === 'tubs'
    ? [tub({ icon: 'notebook', services: [{ service: 'app', state: 'running' }, { service: 'db', state: 'running', health: 'unhealthy' }, { service: 'job', state: 'exited', exitCode: 0 }], ...over })]
    : p === 'activity' ? rows : p === 'stats' ? { machine: { cpus: 4, load: [9, 2, 1], cpuPercent: 12 } } : Promise.reject(new Error('Too old'))) as any;
  const v = await ask([ago(0), ago(0), ago(3), ago(24 * 30)]);
  assert.equal(v.machine.load, 2);
  assert.deepEqual([v.apps[0].icon, v.apps[0].parts], ['notebook', [1, 1, 3]]);
  assert.equal(v.hours.counts.length, 168);
  assert.deepEqual([v.hours.counts.at(-1), v.hours.counts.at(-4), v.hours.counts.reduce((a: number, b: number) => a + b)], [2, 1, 3]);
  assert.deepEqual(cleanView(query, v), v);
  // A busy log reaches back only a few hours. The rest is unknown, not quiet.
  assert.equal((await ask(Array.from({ length: 500 }, (_, i) => ago(i / 100)))).hours.counts.length <= 6, true);
  assert.equal((await ask([], { icon: '../secret.svg' })).apps[0].icon, undefined);
});

test('a machine view says which logo an app has, where it answers and whether its owner put it away', async () => {
  const query = viewQuery({ view: 'machine' })!;
  const [notes, home, core, odd] = (await buildView(query, async p => p === 'tubs' ? [tub({ app: 'jellyfin', tags: ['starred'] }),
    tub({ name: 'home', publicUrl: undefined, tags: ['hidden'] }), tub({ name: 'base', external: [{ url: 'https://base.example.com' }], publicUrl: undefined, tags: ['core'] }),
    tub({ name: 'odd', app: '../../secret', tags: 'hidden' })] : Promise.reject(new Error('Too old'))) as any).apps;
  assert.deepEqual([notes.logo, notes.lan, notes.aside], ['jellyfin', undefined, undefined]);
  assert.deepEqual([home.url, home.lan, home.aside], ['http://192.0.2.4:20001/', true, true], 'Only on its own network');
  assert.deepEqual([core.lan, core.aside], [undefined, true]);
  assert.deepEqual([odd.logo, odd.aside], [undefined, undefined]);
});

test('an app that crashed needs attention, and one that was stopped does not', async () => {
  const state = async (exitCode: number) => ((await buildView(viewQuery({ view: 'machine' })!, async p => {
    if (p !== 'tubs') throw new Error('Too old');
    return [tub({ services: [{ service: 'app', state: 'exited', health: '', exitCode }] })];
  })) as any).apps[0].state;
  assert.deepEqual(await Promise.all([0, 130, 137, 143, 1, 127].map(state)), ['stopped', 'stopped', 'stopped', 'stopped', 'problem', 'problem']);
  // Docker could not even remove this one.
  const dead = await buildView(viewQuery({ view: 'machine' })!, async p => {
    if (p !== 'tubs') throw new Error('Too old');
    return [tub({ services: [{ service: 'app', state: 'dead', health: '', exitCode: 137 }] })];
  }) as any;
  assert.equal(dead.apps[0].state, 'problem');
});

test('app and log views are bounded and belong to the app asked for', async () => {
  const at = Array.from({ length: 400 }, (_, i) => i * 1000);
  const query = viewQuery({ view: 'app', name: 'notes' })!;
  const v = await buildView(query, async p => p.endsWith('/stats') ? { tubs: [{ name: 'notes', cpuPercent: 3.5, memoryBytes: 1e8, diskBytes: null }] }
    : p.includes('/metrics') ? { at, cpuPercent: at.map(() => 5), memoryBytes: at.map(() => 9) } : p.startsWith('activity') ? [] : tub()) as any;
  assert(v.series.at.length <= 90 && v.series.cpu.length === v.series.at.length);
  assert.deepEqual(v.app.addresses, ['https://notes.example.com/', 'http://192.0.2.4:20001/']);
  assert.deepEqual(cleanView(query, v), v);
  assert.throws(() => cleanView(viewQuery({ view: 'app', name: 'other' })!, v));
  const logs = cleanView(viewQuery({ view: 'logs', name: 'notes' })!, { view: 'logs', text: 'x'.repeat(LOG_BYTES) + '\u001b[31mred\u001b[0m\n' }) as any;
  assert(logs.text.endsWith('red\n') && logs.text.length <= LOG_BYTES);
});

test('Desktop and Connect ship the same definition', async t => {
  const ours = await readFile(new URL('../src/machine-view.mjs', import.meta.url), 'utf8');
  for (const copy of ['../../desktop/src/machine-view.mjs', '../../../shebang-services/src/dashboard/machine-view.mjs']) {
    const url = new URL(copy, import.meta.url);
    if (!existsSync(url)) { t.diagnostic('Skipped ' + copy); continue; }
    assert.equal(await readFile(url, 'utf8'), ours, copy + ' differs. Copy tubd/src/machine-view.mjs over it.');
  }
});

for (const older of [false, true]) test('remote control includes live views' + (older ? ', also when it was approved before they existed' : ''), async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'remote-view-'));
  const key = 'tub_' + 'k'.repeat(43), id = 'i_' + 'b'.repeat(20), sub = 'one';
  await writeFile(path.join(dir, 'directory.json'), JSON.stringify({ sub, key, id, connect: true }));
  await writeFile(path.join(dir, 'remote-dashboard.json'), JSON.stringify({ sub, id, hash: createHash('sha256').update(key).digest('hex'), grant: 'g'.repeat(43), ...(!older && { view: true }) }));
  const server = createServer((_q, r) => { r.end(JSON.stringify({ id })); });
  const wss = new WebSocketServer({ server, path: '/device' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const done: string[] = [];
  const connected = once(wss, 'connection');
  const remote = new RemoteDashboard({ dir, owner: () => sub, consent: () => true, name: () => 'Studio', localPort: (server.address() as AddressInfo).port,
    view: async q => ({ view: q.view, text: 'hello' }),
    store: { list: async () => [{ name: 'notes', services: [{ state: 'running' }] }], start: async n => { done.push('start ' + n); }, stop: async n => { done.push('stop ' + n); } } });
  t.after(async () => { remote.close(); wss.close(); server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); });
  await remote.init();
  const [ws] = await connected;
  const hello = JSON.parse(String((await once(ws, 'message'))[0]));
  assert.equal(hello.view, true);
  assert.equal(hello.full, undefined, 'Nothing here can serve a dashboard');
  ws.send(JSON.stringify({ ready: true, id, sub }));
  const ask = async (request: string, body: object) => {
    ws.send(JSON.stringify({ request: request.repeat(43), ...body, id, sub, expires: Date.now() + 5000 }));
    return Promise.race([once(ws, 'message').then(([d]) => JSON.parse(String(d))), once(ws, 'close').then(() => 'closed')]);
  };
  assert.equal((await ask('a', { op: 'view', query: { view: 'logs', name: 'notes' } })).view.text, 'hello');
  assert.deepEqual((await ask('b', { op: 'restart', name: 'notes' })).tubs, [{ name: 'notes', state: 'running' }]);
  assert.deepEqual(done, ['stop notes', 'start notes']);
  assert.equal(await ask('c', older ? { op: 'tunnel', ticket: 't'.repeat(43) } : { op: 'view', query: { view: 'env', name: 'notes' } }), 'closed');
});
