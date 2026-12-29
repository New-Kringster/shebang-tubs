// The module host on its own: starting, stopping, replacing, and what is left when any of them goes wrong.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { actionsFor, defineModule, s, TubError, type ModuleContext } from '../src/module.ts';
import { Registry, type Action } from '../src/actions/registry.ts';
import { loadModule } from './load-module.ts';
import { ModuleHost, moduleActions, type AnyModule } from '../src/modules/host.ts';

let dir: string;
before(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-modules-')); });
after(() => rm(dir, { recursive: true, force: true }));

let made = 0;
/** A host with these modules, in a folder of its own unless one is given. */
async function host(modules: AnyModule[], opts: { state?: string; services?: Record<string, unknown>; drainMs?: number } = {}) {
  const state = opts.state ?? path.join(dir, String(++made));
  await mkdir(state, { recursive: true });
  const registry = new Registry([]);
  for (const m of modules) registry.replace(m.id, moduleActions(m));
  const h = new ModuleHost({ stateDir: state, services: opts.services ?? {}, registry, drainMs: opts.drainMs ?? 2000 });
  await h.init(modules);
  return { h, registry, state };
}
const plain = (id: string, start: (ctx: ModuleContext) => unknown): AnyModule => defineModule({ id, title: id, about: '', actions: [], start: async (ctx) => (await start(ctx)) as object ?? {} });
const freePort = async () => {
  const srv = http.createServer().listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const { port } = srv.address() as AddressInfo;
  await new Promise((r) => srv.close(r));
  return port;
};

describe('starting and stopping', () => {
  it('undoes everything in reverse, and starts again', async () => {
    const seen: string[] = [];
    const { h } = await host([plain('a', (ctx) => { seen.push('start'); ctx.onStop(() => { seen.push('first'); }); ctx.onStop(async () => { await delay(5); seen.push('second'); }); })]);
    assert.equal(h.list()[0]!.state, 'on');
    assert.equal((await h.set('a', false)).state, 'off');
    assert.deepEqual(seen, ['start', 'second', 'first']);
    assert.equal((await h.set('a', true)).state, 'on');
    assert.deepEqual(seen, ['start', 'second', 'first', 'start']);
  });

  it('a start that fails halfway is undone, says why, and takes nothing else down', async () => {
    const seen: string[] = [];
    let broken = true;
    const { h } = await host([
      plain('bad', (ctx) => { ctx.onStop(() => { seen.push('undone'); }); if (broken) throw new Error('no disk'); }),
      plain('good', () => {}),
    ]);
    assert.deepEqual(h.list().map((m) => [m.id, m.on, m.state, m.reason]), [['bad', true, 'failed', 'no disk'], ['good', true, 'on', undefined]]);
    assert.deepEqual(seen, ['undone']);
    await assert.rejects(h.set('bad', true), (e: TubError) => e.status === 500 && /no disk/i.test(e.message));
    broken = false;
    assert.equal((await h.set('bad', true)).state, 'on', 'asking again tries again');
  });

  it('what a stop could not undo is tried again, and only that', async () => {
    const seen: string[] = [];
    let stuck = true;
    const { h } = await host([plain('a', (ctx) => {
      ctx.onStop(() => { seen.push('fine'); });
      ctx.onStop(() => { if (stuck) throw new Error('container still there'); seen.push('stuck'); });
    })]);
    await assert.rejects(h.set('a', false), /container still there/i);
    assert.equal(h.list()[0]!.state, 'failed');
    assert.equal(h.list()[0]!.on, false);
    assert.deepEqual(seen, ['fine']);
    stuck = false;
    assert.equal((await h.set('a', false)).state, 'off');
    assert.deepEqual(seen, ['fine', 'stuck']);
  });

  it('starts again although something could not be undone, and undoes that at the next stop', async () => {
    const seen: string[] = [];
    let stuck = true, runs = 0;
    const { h } = await host([plain('a', (ctx) => {
      const run = ++runs;
      ctx.onStop(() => { if (stuck) throw new Error('Cloudflare is down'); seen.push(`undid ${run}`); });
    })]);
    await assert.rejects(h.set('a', false), /Cloudflare is down/);
    assert.equal((await h.set('a', true)).state, 'on');
    stuck = false;
    assert.equal((await h.set('a', false)).state, 'off');
    assert.deepEqual(seen, ['undid 2', 'undid 1']);
    await h.set('a', true);
    await h.set('a', false);
    assert.deepEqual(seen, ['undid 2', 'undid 1', 'undid 3'], 'each once');
  });

  it('changes to one module run one after another', async () => {
    let running = 0, most = 0;
    const step = async () => { most = Math.max(most, ++running); await delay(10); running--; };
    const { h } = await host([plain('a', async (ctx) => { await step(); ctx.onStop(step); })]);
    await Promise.all([h.set('a', false), h.set('a', true), h.set('a', false), h.set('a', true)]);
    assert.equal(most, 1);
    assert.equal(h.list()[0]!.state, 'on');
  });

  it('a timer ends with its module, and a failing one is only logged', async () => {
    let ticks = 0;
    const { h } = await host([plain('a', (ctx) => ctx.every(5, () => { ticks++; throw new Error('tick'); }))]);
    await delay(40);
    assert.ok(ticks > 1);
    await h.set('a', false);
    const then = ticks;
    await delay(30);
    assert.equal(ticks, then);
  });

  it('asks the core by name, and hears about a name it does not know', async () => {
    let got: unknown;
    const { h } = await host([plain('a', (ctx) => { got = ctx.use('clock'); }), plain('b', (ctx) => { ctx.use('nothing'); })], { services: { clock: 'tick' } });
    assert.equal(got, 'tick');
    assert.match(h.list()[1]!.reason!, /nothing/);
  });
});

describe('what a run that was cut short left behind', () => {
  const holds = (seen: string[], clear: () => void = () => { seen.push('cleared'); }): AnyModule => ({ ...plain('a', () => { seen.push('start'); }), clear });

  it('is cleared when Tubs starts with the module off, and only then', async () => {
    const seen: string[] = [], m = holds(seen);
    const { h, state } = await host([m]);
    assert.deepEqual(seen, ['start'], 'a module that starts sees to it itself');
    await h.set('a', false);
    const again = (await host([m], { state })).h;
    assert.equal((await again.set('a', false)).state, 'off');
    assert.deepEqual(seen, ['start', 'cleared']);
  });

  it('is said when it can not be cleared, and turning it off again tries again', async () => {
    const seen: string[] = [];
    let stuck = true;
    const m = holds(seen, () => { if (stuck) throw new Error('Docker does not answer'); seen.push('cleared'); });
    const { h, state } = await host([m]);
    await h.set('a', false);
    const again = (await host([m], { state })).h;
    await assert.rejects(again.set('a', false), /Docker does not answer/);
    assert.deepEqual([again.list()[0]!.on, again.list()[0]!.state], [false, 'failed']);
    stuck = false;
    assert.equal((await again.set('a', false)).state, 'off');
    assert.deepEqual(seen, ['start', 'cleared']);
  });

  it('does not hold the start up', async () => {
    const m = holds([], () => new Promise<void>(() => {}) as never);
    const { h, state } = await host([m]);
    await h.set('a', false);
    const began = Date.now();
    await host([m, plain('b', () => {})], { state });
    assert.ok(Date.now() - began < 1000);
  });
});

describe('the choice', () => {
  it('is kept over a restart', async () => {
    const m = plain('a', () => {});
    const { h, state } = await host([m]);
    await h.set('a', false);
    assert.equal((await host([m], { state })).h.list()[0]!.state, 'off');
  });

  it('a damaged file starts nothing, says so, and never turns the rest on', async () => {
    const state = path.join(dir, 'damaged');
    await mkdir(state, { recursive: true });
    await writeFile(path.join(state, 'modules.json'), '{"on":{"a":fal');
    const both = [plain('a', () => {}), plain('b', () => {})];
    const { h } = await host(both, { state });
    assert.deepEqual(h.list().map((m) => m.state), ['failed', 'failed']);
    assert.match(h.list()[0]!.reason!, /modules\.json/);
    await h.set('b', true);
    assert.deepEqual((await host(both, { state })).h.list().map((m) => m.state), ['off', 'on']);
    assert.match(await readFile(path.join(state, 'modules.json.damaged'), 'utf8'), /fal$/);
  });

  it('refuses a module there is none of', async () => {
    const { h } = await host([]);
    await assert.rejects(h.set('x', true), (e: TubError) => e.status === 404);
  });
});

describe('a port', () => {
  it('closes with its module, after what is under way has arrived whole', async () => {
    const port = await freePort();
    const big = Buffer.alloc(32 * 1024 * 1024, 7);
    const { h } = await host([plain('a', (ctx) => ctx.listen({ port, host: '127.0.0.1' }, (_req, res) => { res.end(big); }))], { drainMs: 10_000 });
    const res = await new Promise<http.IncomingMessage>((ok, no) => http.get(`http://127.0.0.1:${port}/`, ok).on('error', no));
    let size = 0;
    const got = (async () => { for await (const c of res) { size += (c as Buffer).length; if (size < 4e6) await delay(1); } })();
    await delay(5);
    const off = h.set('a', false);
    await got;
    assert.equal(size, big.length);
    await off;
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  });

  it('cuts off what is still going at the deadline', async () => {
    const port = await freePort();
    const { h } = await host([plain('a', (ctx) => ctx.listen({ port, host: '127.0.0.1' }, (_req, res) => { res.write('x'); }))], { drainMs: 60 });
    const res = await fetch(`http://127.0.0.1:${port}/`);
    const began = Date.now();
    await h.set('a', false);
    assert.ok(Date.now() - began < 1500);
    await assert.rejects(res.text());
  });

  it('in use elsewhere fails that module alone', async () => {
    const port = await freePort();
    const listen = (ctx: ModuleContext) => ctx.listen({ port, host: '127.0.0.1' }, (_q, r) => { r.end(); });
    const { h } = await host([plain('a', listen), plain('b', listen)]);
    assert.deepEqual(h.list().map((m) => m.state), ['on', 'failed']);
    await h.set('a', false);
  });
});

/** A module with one action that says which copy answered. */
const answers = (says: string, start: () => void = () => {}): AnyModule => {
  const action = actionsFor<{ says: string }>();
  return defineModule({
    id: 'echo', title: 'Echo', about: 'Says things back',
    actions: [action({ id: 'echo.say', method: 'GET', path: '/v1/echo', group: 'read', title: 'Say', doc: 'Says which copy this is.', input: { wait: s.opt(s.int('ms')) },
      run: async (i, _c, self) => { if (i.wait) await delay(i.wait); return self.says; } })],
    start: () => { start(); return { says }; },
  });
};
const say = (r: Registry, h: ModuleHost, wait?: number) => r.get('echo.say')!.run({ wait } as never, {} as never, { modules: h } as never);

describe('actions', () => {
  it('reach the module, and say how to turn it on while it is off', async () => {
    const { h, registry } = await host([answers('one')]);
    assert.equal(await say(registry, h), 'one');
    await h.set('echo', false);
    await assert.rejects(async () => say(registry, h), (e: TubError) => e.status === 409 && /Echo/.test(e.message));
    assert.match(h.off('echo')!, /Echo/);
    await h.set('echo', true);
    assert.equal(h.off('echo'), undefined);
  });

  it('one under way finishes before the module goes', async () => {
    const { h, registry } = await host([answers('one')]);
    const slow = say(registry, h, 50);
    await h.set('echo', false);
    assert.equal(await slow, 'one');
  });
});

describe('replacing', () => {
  it('swaps the running copy, and the same action answers from the new one', async () => {
    const { h, registry } = await host([answers('one')]);
    await h.replace('echo', answers('two'));
    assert.equal(await say(registry, h), 'two');
  });

  it('puts the old one back when the new one does not start', async () => {
    const { h, registry } = await host([answers('one')]);
    await assert.rejects(h.replace('echo', answers('two', () => { throw new Error('broken'); })), /broken/i);
    assert.equal(await say(registry, h), 'one');
    assert.equal(h.list()[0]!.state, 'on');
  });

  it('puts the old one back when it could not be stopped completely', async () => {
    let stuck = true;
    const old = answers('one'), start = old.start;
    const { h, registry } = await host([{ ...old, start: (ctx) => { ctx.onStop(() => { if (stuck) throw new Error('Cloudflare is down'); }); return start(ctx); } }]);
    await assert.rejects(h.replace('echo', answers('two')), /Cloudflare is down/);
    assert.equal(await say(registry, h), 'one');
    stuck = false;
    await h.replace('echo', answers('two'));
    assert.equal(await say(registry, h), 'two');
  });

  it('a request that came in for the old copy is still read, and asked to try again', async () => {
    const { h, registry } = await host([answers('one')]);
    const { action } = registry.match('GET', '/v1/echo') as { action: Action };
    await h.replace('echo', answers('two'));
    const input = registry.input(action, 'GET', { path: {}, query: new URLSearchParams('wait=1'), body: undefined } as never);
    assert.deepEqual(input, { wait: 1 });
    await assert.rejects(async () => action.run(input as never, {} as never, { modules: h } as never), (e: TubError) => e.status === 409 && /try again/i.test(e.message));
    assert.equal(await say(registry, h), 'two');
  });

  it('never stops the old one for a copy whose actions clash', async () => {
    let stops = 0;
    const old = answers('one'), start = old.start;
    const { h, registry } = await host([{ ...old, start: (ctx) => { ctx.onStop(() => { stops++; }); return start(ctx); } }]);
    registry.replace('other', [{ ...registry.get('echo.say')!, id: 'other.say', path: '/v1/other' }]);
    const clash = answers('two');
    await assert.rejects(h.replace('echo', { ...clash, actions: [{ ...clash.actions[0]!, path: '/v1/other' }] }), /answer GET/);
    assert.equal(stops, 0);
    assert.equal(await say(registry, h), 'one');
  });

  it('stays off when it was off', async () => {
    const { h, registry } = await host([answers('one')]);
    await h.set('echo', false);
    await h.replace('echo', answers('two'));
    assert.equal(h.list()[0]!.state, 'off');
    await h.set('echo', true);
    assert.equal(await say(registry, h), 'two');
  });

  it('a copy from outside the program shares the core\'s own errors', async () => {
    const folder = path.join(dir, 'copy');
    await mkdir(folder);
    await writeFile(path.join(folder, 'says.ts'), 'export const says: string = "outside";\n');
    await writeFile(path.join(folder, 'module.ts'), `
import { actionsFor, defineModule, TubError } from 'tubd/module';
import { says } from './says.ts';
export default defineModule({ id: 'echo', title: 'Echo', about: 'Says things back', actions: [actionsFor<{ says: string }>()({ id: 'echo.say', method: 'GET', path: '/v1/echo', group: 'read', title: 'Say', doc: 'Fails on purpose.', input: {},
  run: (_i, _c, self) => { throw new TubError(418, self.says); } })], start: () => ({ says }) });
`);
    const { h, registry } = await host([answers('one')]);
    await h.replace('echo', await loadModule(folder));
    await assert.rejects(async () => say(registry, h), (e: Error) => e instanceof TubError && e.status === 418 && e.message === 'outside');
  });

  it('refuses a folder that holds no module', async () => {
    const folder = path.join(dir, 'empty');
    await mkdir(folder);
    await writeFile(path.join(folder, 'module.ts'), 'export default {};\n');
    await assert.rejects(loadModule(folder), /not a module/);
  });
});
