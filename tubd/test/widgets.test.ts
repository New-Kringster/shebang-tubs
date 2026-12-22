// Widgets tubs offer in tub.yaml, the data tubd fetches for them, and the owner's grid layouts.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { MetaError, parseMeta } from '../src/meta.ts';
import { layoutOf, shape, Widgets } from '../src/widgets.ts';

const BASE = 'name: queue\npublic: { service: web, port: 3000 }\n';

describe('tub.yaml widgets and pages', () => {
  it('reads widgets with their defaults', () => {
    const m = parseMeta(`${BASE}widgets:\n  - { id: jobs, title: Jobs waiting, kind: number, from: web/tubs/jobs.json }\n  - { id: worker, title: Worker, kind: status, from: "worker:8080/health", every: 1m, size: 4x1, show: [overview, glance] }\n  - { id: help, title: Help, kind: links, data: [{ title: Docs, url: "https://example.com" }] }\npages:\n  - { id: stats, title: Stats, widgets: [jobs, worker] }\n`);
    assert.deepEqual(m.widgets?.[0], { id: 'jobs', title: 'Jobs waiting', kind: 'number', from: { service: 'web', port: 3000, path: '/tubs/jobs.json' }, every: 30, size: { w: 3, h: 2 }, show: ['glance'] });
    assert.deepEqual(m.widgets?.[1]?.from, { service: 'worker', port: 8080, path: '/health' });
    assert.equal(m.widgets?.[1]?.every, 60);
    assert.deepEqual(m.widgets?.[1]?.size, { w: 4, h: 1 });
    assert.deepEqual(m.widgets?.[1]?.show, ['overview', 'glance']);
    assert.equal(m.widgets?.[2]?.from, undefined);
    assert.deepEqual(m.pages, [{ id: 'stats', title: 'Stats', widgets: ['jobs', 'worker'] }]);
  });

  it('refuses what it cannot use, saying why', () => {
    const bad = (y: string, why: RegExp) => assert.throws(() => parseMeta(BASE + y), (e: unknown) => e instanceof MetaError && why.test(e.message));
    bad('widgets:\n  - { id: Jobs, title: J, kind: number, from: web/x }\n', /lowercase/);
    bad('widgets:\n  - { id: j, title: J, kind: pie, from: web/x }\n', /kind is one of/);
    bad('widgets:\n  - { id: j, title: J, kind: number }\n', /needs from/);
    bad('widgets:\n  - { id: j, title: J, kind: number, from: db/x }\n', /db is not public, so from needs its port/);
    bad('widgets:\n  - { id: j, title: J, kind: number, from: "web:3000" }\n', /service:port\/path/);
    bad('widgets:\n  - { id: j, title: J, kind: number, from: web/x, every: 1 }\n', /5 seconds or more/);
    bad('widgets:\n  - { id: j, title: J, kind: number, from: web/x, size: 13x2 }\n', /1-12 by 1-8/);
    bad('widgets:\n  - { id: j, title: J, kind: number, from: web/x, show: [sidebar] }\n', /glance and overview/);
    bad('widgets:\n  - { id: j, title: J, kind: number, from: web/x }\n  - { id: j, title: K, kind: text, data: hi }\n', /twice/);
    bad('pages:\n  - { id: p, title: P, widgets: [nope] }\n', /does not declare/);
  });
});

describe('widget data', () => {
  it('keeps only the shape each kind draws', () => {
    assert.deepEqual(shape('number', { value: 42, unit: 'jobs', tone: 'warn', extra: '<script>' }), { kind: 'number', value: 42, unit: 'jobs', tone: 'warn' });
    assert.deepEqual(shape('number', { value: '12', tone: 'purple' }), { kind: 'number', value: 12 });
    assert.deepEqual(shape('meter', { value: 3, max: 4 }), { kind: 'meter', value: 3, max: 4 });
    assert.throws(() => shape('meter', { value: 3, max: 0 }), /max above 0/);
    assert.deepEqual(shape('status', { state: 'Syncing' }), { kind: 'status', state: 'Syncing', tone: 'off' });
    assert.deepEqual(shape('chart', { points: [1, '2', { v: 3 }, 'x'] }).kind === 'chart' && shape('chart', { points: [1, '2', { v: 3 }, 'x'] }), { kind: 'chart', points: [1, 2, 3] });
    assert.deepEqual(shape('text', 'Hello\r\nthere\u0007'), { kind: 'text', text: 'Hello\nthere' });
  });

  it('lets only http and https links through', () => {
    const l = shape('links', [{ title: 'Docs', url: 'https://example.com/a' }, { title: 'Bad', url: 'javascript:alert(1)' }, { title: 'Data', url: 'data:text/html,x' }]);
    assert.deepEqual(l, { kind: 'links', links: [{ title: 'Docs', url: 'https://example.com/a' }] });
    const list = shape('list', { items: [{ title: 'A', url: 'file:///etc/passwd' }, { title: 'B', url: 'http://x.test/' }, { nope: 1 }] });
    assert.deepEqual(list, { kind: 'list', items: [{ title: 'A' }, { title: 'B', url: 'http://x.test/' }] });
  });

  it('cuts long text and lists', () => {
    const v = shape('list', { items: Array.from({ length: 25 }, (_, i) => ({ title: 'x'.repeat(200) + i })) });
    assert.ok(v.kind === 'list' && v.items.length === 20 && v.more === 5 && v.items[0]!.title.length === 80 && v.items[0]!.title.endsWith('…'));
  });
});

describe('layouts', () => {
  it('checks a layout before keeping it', () => {
    assert.deepEqual(layoutOf({ items: [{ id: 'tubs', w: 6, h: 2 }, { id: 'queue/jobs', w: 3, h: 1 }], seen: ['queue/jobs', 7] }), { items: [{ id: 'tubs', w: 6, h: 2 }, { id: 'queue/jobs', w: 3, h: 1 }], seen: ['queue/jobs'] });
    assert.throws(() => layoutOf({ items: [{ id: 'tubs', w: 13, h: 2 }] }), /1-12 columns/);
    assert.throws(() => layoutOf({ items: [{ id: 'tubs', w: 6, h: 9 }] }), /1-8 rows/);
    assert.throws(() => layoutOf({ items: [{ id: '../x', w: 1, h: 1 }] }), /not a widget id/);
    assert.throws(() => layoutOf({ items: [{ id: 'tubs', w: 1, h: 1 }, { id: 'tubs', w: 2, h: 1 }] }), /twice/);
    assert.throws(() => layoutOf([]), /a layout is/);
  });
});

describe('Widgets', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-widgets-'));
  after(() => rm(dir, { recursive: true, force: true }));
  const tubs = path.join(dir, 'tubs');
  await mkdir(path.join(tubs, 'queue'), { recursive: true });
  await mkdir(path.join(tubs, 'plain'), { recursive: true });
  await mkdir(path.join(dir, '.tubd'), { recursive: true });
  const yaml = path.join(tubs, 'queue', 'tub.yaml');
  await writeFile(yaml, `${BASE}widgets:\n  - { id: jobs, title: Jobs, kind: number, from: web/tubs/jobs.json, every: 10 }\n  - { id: note, title: Note, kind: text, data: { text: Hello } }\n`);
  await writeFile(path.join(tubs, 'plain', 'tub.yaml'), 'name: plain\n');

  const calls: string[] = [];
  /** A Docker with one tub: queue's web on its own network, and tubd's container. */
  const docker = async (args: string[]): Promise<string> => {
    calls.push(args.join(' '));
    if (args[0] === 'ps') return args.some((a) => a.endsWith('service=web')) && args.some((a) => a.endsWith('project=tub-queue')) ? 'c0ffee\n' : '';
    if (args[0] === 'inspect' && args[2] === '{{.HostConfig.NetworkMode}}') return 'tub-queue_default\n';
    if (args[0] === 'inspect' && args.at(-1) === 'c0ffee') return JSON.stringify({ 'tub-queue_default': { IPAddress: '172.30.0.5' } });
    if (args[0] === 'inspect' && args.at(-1) === 'tubd') return JSON.stringify({ bridge: { IPAddress: '172.17.0.2' } });
    if (args[0] === 'network') return '';
    throw new Error(`unexpected docker ${args.join(' ')}`);
  };
  let answer: () => Response = () => Response.json({ value: 7, unit: 'jobs' });
  const fetched: string[] = [];
  const fetchFake = (async (url: string | URL) => {
    fetched.push(String(url));
    return answer();
  }) as typeof fetch;
  const w = new Widgets({ stateDir: path.join(dir, '.tubd'), tubsDir: tubs, docker, self: 'tubd', fetch: fetchFake });

  it('lists what tubs offer, without where their data comes from', async () => {
    const all = await w.all();
    assert.deepEqual(all.map((x) => x.tub), ['queue']);
    assert.equal('from' in all[0]!.widgets[0]!, false);
    await assert.rejects(w.offered('nosuch'), /no tub named nosuch/);
  });

  it("fetches inside the tub's network, joining it once, and keeps the answer for its every", async () => {
    const a = await w.answer('queue', 'jobs');
    assert.deepEqual(a.value, { kind: 'number', value: 7, unit: 'jobs' });
    assert.deepEqual(fetched, ['http://172.30.0.5:3000/tubs/jobs.json']);
    assert.ok(calls.includes('network connect --gw-priority=-1 tub-queue_default tubd'), 'tubd joins the tub\'s network without moving its default route');
    await w.answer('queue', 'jobs');
    assert.equal(fetched.length, 1, 'the second ask within every uses the first answer');
  });

  it('prefers the published IPv4 bridge over a service’s IPv6-only private bridge', async () => {
    const mixed = new Widgets({ stateDir: path.join(dir, '.tubd'), tubsDir: tubs, self: 'tubd',
      docker: async args => args.at(-1) === 'c0ffee' && args[2]?.includes('NetworkSettings')
        ? JSON.stringify({ 'tub-queue_default': { GlobalIPv6Address: 'fd00::7' }, 'tub-queue_tubd-v4-web': { IPAddress: '10.123.0.2' } }) : docker(args),
      fetch: (async (url: string | URL) => {
        assert.equal(String(url), 'http://10.123.0.2:3000/tubs/jobs.json');
        return Response.json({ value: 8, unit: 'jobs' });
      }) as typeof fetch });
    assert.equal((await mixed.answer('queue', 'jobs')).value?.kind, 'number');
  });

  it('brackets an IPv6-only widget address', async () => {
    const v6 = new Widgets({ stateDir: path.join(dir, '.tubd'), tubsDir: tubs, self: 'tubd',
      docker: async args => args.at(-1) === 'c0ffee' && args[2]?.includes('NetworkSettings')
        ? JSON.stringify({ 'tub-queue_default': { IPAddress: '', GlobalIPv6Address: 'fd00::7' } }) : docker(args),
      fetch: (async (url: string | URL) => {
        assert.equal(String(url), 'http://[fd00::7]:3000/tubs/jobs.json');
        return Response.json({ value: 8, unit: 'jobs' });
      }) as typeof fetch });
    assert.equal((await v6.answer('queue', 'jobs')).value?.kind, 'number');
  });

  it('serves fixed data without asking the tub', async () => {
    const before = fetched.length;
    assert.deepEqual((await w.answer('queue', 'note')).value, { kind: 'text', text: 'Hello' });
    assert.equal(fetched.length, before);
  });

  it('says why when there is no data', async () => {
    const fresh = () => new Widgets({ stateDir: path.join(dir, '.tubd'), tubsDir: tubs, docker, self: 'tubd', fetch: fetchFake });
    answer = () => new Response('nope', { status: 500 });
    assert.match((await fresh().answer('queue', 'jobs')).error ?? '', /HTTP 500/);
    answer = () => new Response('<html>', { status: 200 });
    assert.match((await fresh().answer('queue', 'jobs')).error ?? '', /not JSON/);
    answer = () => new Response('x'.repeat(70 * 1024), { status: 200 });
    assert.match((await fresh().answer('queue', 'jobs')).error ?? '', /larger than 64 KB/);
    answer = () => Response.json({ value: 1 });
    // A tub.yaml changed since: read again.
    await writeFile(yaml, `${BASE}widgets:\n  - { id: jobs, title: Jobs, kind: meter, from: "db:5432/x" }\n`);
    const t = new Date(Date.now() + 5000);
    await utimes(yaml, t, t);
    assert.match((await w.answer('queue', 'jobs')).error ?? '', /db is not running/);
    await assert.rejects(w.answer('queue', 'note'), /queue has no widget note/);
  });

  it('keeps the owner’s layouts, and forgets one on reset', async () => {
    assert.equal(await w.layout('overview'), null);
    const r = await w.route('PUT', '/v1/layouts/overview', async () => ({ items: [{ id: 'tubs', w: 8, h: 2 }], seen: ['queue/jobs'] }));
    assert.deepEqual(r, { status: 200, body: { items: [{ id: 'tubs', w: 8, h: 2 }], seen: ['queue/jobs'] } });
    await w.setLayout('tub/queue/x-stats', { items: [{ id: 'queue/jobs', w: 4, h: 2 }] });
    const again = new Widgets({ stateDir: path.join(dir, '.tubd'), tubsDir: tubs, docker, fetch: fetchFake });
    assert.deepEqual((await again.layout('overview'))?.items, [{ id: 'tubs', w: 8, h: 2 }]);
    assert.ok(JSON.parse(await readFile(path.join(dir, '.tubd', 'layouts.json'), 'utf8'))['tub/queue/x-stats']);
    await again.route('DELETE', '/v1/layouts/overview', async () => ({}));
    assert.equal(await again.layout('overview'), null);
    await assert.rejects(again.layout('tub/queue/console'), /no place called/);
    assert.equal(await again.route('GET', '/v1/elsewhere', async () => ({})), undefined);
  });
});
