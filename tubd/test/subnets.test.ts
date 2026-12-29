// Small tub networks: the range tubd picks, the blocks it hands out, the
// networks of a compose file it covers, and what the override says.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from 'yaml';
import { explainNetworkError } from '../src/compose.ts';
import { buildOverride } from '../src/override.ts';
import { RunError } from '../src/run.ts';
import { TubStore } from '../src/store.ts';
import { parseMeta } from '../src/meta.ts';
import { planNetworks, CANDIDATE_RANGES, formatCidr, overlaps, parseCidr, parseRoutes, SubnetError, Subnets, tubNetworks } from '../src/subnets.ts';

const dirs: string[] = [];
after(async () => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
async function stateDir(): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-subnets-'));
  dirs.push(d);
  return d;
}

/** A Docker that knows these networks (name -> subnet). */
function docker(nets: Record<string, string>) {
  return async (args: string[]): Promise<string> => {
    if (args[0] === 'network' && args[1] === 'ls') return Object.keys(nets).join('\n');
    if (args[0] === 'network' && args[1] === 'inspect') return args.slice(4).map((n) => `${n} ${nets[n] ?? ''}`).join('\n');
    throw new Error(`unexpected docker ${args.join(' ')}`);
  };
}

describe('subnets', () => {
  it('read and write ranges, and tell overlaps', () => {
    assert.equal(formatCidr(parseCidr('10.123.4.77/26')), '10.123.4.64/26');
    assert.ok(overlaps(parseCidr('10.0.0.0/8'), parseCidr('10.123.0.0/26')));
    assert.ok(!overlaps(parseCidr('10.123.0.0/26'), parseCidr('10.123.0.64/26')));
    assert.throws(() => parseCidr('10.300.0.0/16'));
  });

  it('read the host routes from /proc/net/route, leaving out the default route', () => {
    const text = [
      'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
      'enp2s0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0',
      'docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
      'enp2s0\t0001A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0',
      'wg0\t00007B0A\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0',
    ].join('\n');
    assert.deepEqual(parseRoutes(text), ['172.17.0.0/16', '192.168.1.0/24', '10.123.0.0/16']);
  });

  it('list networks again when one goes away in between, and report any other failure', async () => {
    let gone = 2;
    const base = docker({ here: '10.123.0.0/26' });
    const s = new Subnets({ stateDir: await stateDir(), docker: async (args) => {
      if (args[1] === 'inspect' && gone-- > 0) throw new RunError('docker network', 1, 'Error response from daemon: network df7ff2830527 not found\n');
      return base(args);
    } });
    assert.deepEqual(await s.dockerNetworks(), [{ name: 'here', subnet: '10.123.0.0/26' }]);
    let asked = 0;
    const down = new Subnets({ stateDir: await stateDir(), docker: async (args) => {
      if (args[1] === 'inspect') { asked++; throw new RunError('docker network', 1, 'permission denied'); }
      return base(args);
    } });
    await assert.rejects(down.dockerNetworks(), /permission denied/);
    assert.equal(asked, 1);
  });

  it('pick the first range the host does not route, and keep it', async () => {
    const dir = await stateDir();
    const s = new Subnets({ stateDir: dir, docker: docker({}), hostRoutes: async () => ['192.168.1.0/24', '10.123.0.0/16'] });
    assert.equal(formatCidr(await s.range()), CANDIDATE_RANGES[1]);
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'subnets.json'), 'utf8')), { range: CANDIDATE_RANGES[1] });
    // Kept: a later route there doesn't move it.
    const again = new Subnets({ stateDir: dir, docker: docker({}), hostRoutes: async () => [CANDIDATE_RANGES[1]!] });
    assert.equal(formatCidr(await again.range()), CANDIDATE_RANGES[1]);
    const none = new Subnets({ stateDir: await stateDir(), docker: docker({}), hostRoutes: async () => ['10.0.0.0/8'] });
    await assert.rejects(none.range(), SubnetError);
    const set = new Subnets({ stateDir: await stateDir(), docker: docker({}), range: '10.150.0.0/24', hostRoutes: async () => ['10.0.0.0/8'] });
    assert.equal(formatCidr(await set.range()), '10.150.0.0/24', 'TUBD_SUBNETS is taken as it is');
  });

  it('hand out /26 blocks clear of Docker networks, recorded blocks and each other', async () => {
    const nets = { 'tub-a_default': '10.123.0.0/26', bridge: '172.17.0.0/16', 'other_default': '10.123.0.128/25' };
    const s = new Subnets({ stateDir: await stateDir(), docker: docker(nets), range: '10.123.0.0/23', hostRoutes: async () => ['172.17.0.0/16', '192.168.1.0/24'] });
    assert.equal(await s.allocate([]), '10.123.0.64/26');
    assert.equal(await s.allocate([]), '10.123.1.0/26', 'not the one just handed out, nor the /25 another network holds');
    assert.equal(await s.allocate(['10.123.1.64/26']), '10.123.1.128/26', 'a block a stopped tub keeps is not handed out');
    s.settle('10.123.0.64/26');
    assert.equal(await s.allocate(['10.123.1.64/26', '10.123.1.128/26', '10.123.1.0/26']), '10.123.0.64/26', 'settled: free again unless recorded');
    await assert.rejects(s.allocate(['10.123.1.64/26', '10.123.1.192/26']), /no free tub network left in 10\.123\.0\.0\/23/);
    const u = await s.usage(['10.123.1.192/26']);
    assert.deepEqual(u, { range: '10.123.0.0/23', total: 8, used: 4, free: 4 });
  });

  it('cover default and the bridge networks a compose file declares, not external or addressed ones', () => {
    assert.deepEqual(tubNetworks({ services: { app: {}, db: {} } }), ['default']);
    assert.deepEqual(tubNetworks({
      services: { app: { networks: ['front', 'back'] }, worker: { networks: { back: {} } }, host: { network_mode: 'host' }, side: { networks: ['ext', 'fixed', 'mac'] } },
      networks: { front: null, back: {}, ext: { external: true }, fixed: { ipam: { config: [{ subnet: '10.9.0.0/24' }] } }, mac: { driver: 'macvlan' } },
    }), ['back', 'front']);
    assert.deepEqual(tubNetworks({ services: { a: { network_mode: 'host' } } }), [], 'nothing on a network: nothing to give');
  });

  it('write each network\'s subnet into the override, beside the external ones', () => {
    const text = buildOverride('notes', new Map(), [], undefined, undefined, undefined, [], undefined, { default: '10.123.0.0/26', back: '10.123.0.64/26' });
    const o = parse(text);
    assert.deepEqual(o.networks, {
      back: { ipam: { config: [{ subnet: '10.123.0.64/26' }] } },
      default: { ipam: { config: [{ subnet: '10.123.0.0/26' }] } },
    });
    assert.equal(buildOverride('notes', new Map(), []), 'services: {}\n', 'no subnets: as before');
  });

  it('say what to do when Docker cannot make a network', () => {
    const full = explainNetworkError(new RunError('docker compose', 1, 'failed to create network x_default: Error response from daemon: all predefined address pools have been fully subnetted'));
    assert.ok(full instanceof RunError, 'still the command\'s error, with its output');
    assert.match((full as Error).message, /compose\.override\.yaml.*\(Docker: failed to create network/);
    assert.match((explainNetworkError(new RunError('docker compose', 1, 'Pool overlaps with other one on this address space')) as Error).message, /start or deploy it again/);
    const other = new RunError('docker compose', 1, 'no such image');
    assert.equal(explainNetworkError(other), other);
  });

  it('keep a tub\'s subnets when a caller holds a copy of its record from before they were given', async () => {
    const dir = await stateDir();
    await mkdir(path.join(dir, 'tubs', 'a'), { recursive: true });
    await writeFile(path.join(dir, 'tubs', 'a', 'compose.yaml'), 'services:\n  web: { image: nginx }\n');
    await mkdir(path.join(dir, '.tubd'), { recursive: true });
    const tubs = { a: { fixedPorts: [], createdAt: '2026-12-11T00:00:00Z', subnets: { default: '10.123.0.64/26' } }, b: { fixedPorts: [], createdAt: '2026-12-11T00:00:00Z', subnets: { default: '10.123.0.0/26' } } };
    await writeFile(path.join(dir, '.tubd', 'state.json'), JSON.stringify({ tubs }));
    const subnets = new Subnets({ stateDir: path.join(dir, '.tubd'), docker: docker({ 'tub-a_default': '10.123.0.64/26' }), range: '10.123.0.0/24', hostRoutes: async () => [] });
    const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], subnets });
    const plan = planNetworks({ services: { web: {} } });
    const stale = { fixedPorts: [], createdAt: '2026-12-11T00:00:00Z' };
    const got = await (store as unknown as { tubSubnets(n: string, d: string, r: object, plan: ReturnType<typeof planNetworks>): Promise<Record<string, string>> }).tubSubnets('a', path.join(dir, 'tubs', 'a'), stale, plan);
    assert.deepEqual(got, { default: '10.123.0.64/26' }, 'the one it has, not a new one');
    // A new tub gets one clear of both.
    await mkdir(path.join(dir, 'tubs', 'c'), { recursive: true });
    await writeFile(path.join(dir, 'tubs', 'c', 'compose.yaml'), 'services:\n  web: { image: nginx }\n');
    const fresh = await (store as unknown as { tubSubnets(n: string, d: string, r: object, plan: ReturnType<typeof planNetworks>): Promise<Record<string, string>> }).tubSubnets('c', path.join(dir, 'tubs', 'c'), {}, plan);
    assert.deepEqual(fresh, { default: '10.123.0.128/26' });
    // A network of its own that already has a block from the range, with no record of it: kept.
    await mkdir(path.join(dir, 'tubs', 'd'), { recursive: true });
    await writeFile(path.join(dir, 'tubs', 'd', 'compose.yaml'), 'services:\n  web: { image: nginx }\n');
    const adopting = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], subnets: new Subnets({ stateDir: path.join(dir, '.tubd'), docker: docker({ 'tub-d_default': '10.123.0.192/26' }), range: '10.123.0.0/24', hostRoutes: async () => [] }) });
    assert.deepEqual(await (adopting as unknown as { tubSubnets(n: string, d: string, r: object, plan: ReturnType<typeof planNetworks>): Promise<Record<string, string>> }).tubSubnets('d', path.join(dir, 'tubs', 'd'), {}, plan), { default: '10.123.0.192/26' });
  });
});

describe('opt-in IP families', () => {
  const compose = { services: { web: {}, db: {} } };
  it('replans an overlapping network before the competing Docker create is visible', async () => {
    const dir = await stateDir();
    const app = path.join(dir, 'tubs', 'web');
    await mkdir(app, { recursive: true });
    await writeFile(path.join(app, 'compose.yaml'), 'services: {web: {image: nginx}}');
    const subnets = new Subnets({ stateDir: dir, docker: docker({}), range: '10.123.0.0/24', hostRoutes: async () => [] });
    const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20100], subnets });
    const plan = planNetworks({ services: { web: {} } }, 'ipv6', new Set(['web']));
    const record = { subnets: { 'tubd-v4-web': '10.123.0.0/29' } };
    const allocate = (store as unknown as { tubSubnets(n: string, d: string, r: object, p: typeof plan, conflict?: string): Promise<Record<string, string>> });
    assert.deepEqual(await allocate.tubSubnets('web', app, record, plan, '10.123.0.0/29'), { 'tubd-v4-web': '10.123.0.8/29' });
  });

  it('releases partial reservations when allocating another bridge fails', async () => {
    const dir = await stateDir();
    await writeFile(path.join(dir, 'compose.yaml'), 'services: {web: {image: nginx}}');
    const subnets = new Subnets({ stateDir: dir, docker: docker({}), range: '10.123.0.0/29', hostRoutes: async () => [] });
    const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20100], subnets });
    const plan = planNetworks({ services: { web: {}, worker: {} } }, 'ipv6', new Set(['web', 'worker']));
    const allocate = store as unknown as { tubSubnets(n: string, d: string, r: object, p: typeof plan): Promise<Record<string, string>> };
    await assert.rejects(allocate.tubSubnets('web', dir, {}, plan), /no free tub network/);
    assert.equal(await subnets.allocate([], 29), '10.123.0.0/29');
  });

  it('keeps the existing default and validates explicit choices', () => {
    assert.deepEqual(planNetworks(compose).ipv4, ['default']);
    assert.equal(planNetworks(compose).ipv6.size, 0);
    assert.equal(parseMeta('name: demo\nnetwork: ipv6').network, 'ipv6');
    assert.throws(() => parseMeta('name: demo\nnetwork: yes'), /network must/);
    assert.throws(() => planNetworks({ services: { web: { 'x-tubs': { network: 'oops' } } } }), /x-tubs.network/);
  });
  it('does not allocate IPv4 on managed IPv6-only or explicitly IPv4-disabled bridges', () => {
    const plan = planNetworks(compose, 'ipv6');
    assert.deepEqual(plan.ipv4, []);
    const override = parse(buildOverride('demo', new Map(), [], undefined, undefined, undefined, [], undefined, {}, plan));
    assert.deepEqual(override.networks.default, { enable_ipv4: false, enable_ipv6: true });
    assert.deepEqual(planNetworks({ ...compose, networks: { default: { enable_ipv4: false, enable_ipv6: true } } }).ipv4, []);
    assert.deepEqual(planNetworks(compose, 'dual').ipv4, ['default']);
  });
  it('gives a private IPv6 project sidecar a control route without publishing a port', async () => {
    const dir = await stateDir();
    const app = path.join(dir, 'tubs', 'private');
    await mkdir(app, { recursive: true });
    await mkdir(path.join(dir, '.tubd', 'overrides'), { recursive: true });
    const meta = parseMeta('name: private\nnetwork: ipv6\nproject: honey');
    await writeFile(path.join(app, 'compose.yaml'), 'services: {api: {image: node}, db: {image: postgres}}');
    const subnets = new Subnets({ stateDir: path.join(dir, '.tubd'), docker: docker({}), range: '10.123.0.0/24', hostRoutes: async () => [] });
    const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20100], subnets });
    const binder = store as unknown as {
      meshLan(): Promise<undefined>;
      meshImage(): Promise<string>;
      writeOverride(name: string, dir: string, meta: ReturnType<typeof parseMeta>, rec: object): Promise<string | undefined>;
    };
    binder.meshLan = async () => undefined;
    binder.meshImage = async () => 'shebang-tubs/mesh:test';
    const mesh = { hostname: 'private-host', loginServer: 'https://head.invalid', hub: { client: {} } };
    await binder.writeOverride('private', app, meta, { mesh });
    const read = async () => parse((await readFile(path.join(dir, '.tubd', 'overrides', 'private.yaml'), 'utf8')).replace(/!reset /g, ''));
    const on = await read();
    assert.equal(on.networks.default.enable_ipv4, false);
    assert.ok('tubd-v4-api' in on.services['tubd-mesh'].networks);
    assert.equal(on.services['tubd-mesh'].ports, undefined);
    assert.deepEqual(on.services.api.ports, []);
    assert.equal(on.networks['tubd-v4-db'], undefined);
    await binder.writeOverride('private', app, meta, {});
    const off = await read();
    assert.equal(off.services?.['tubd-mesh'], undefined);
    assert.equal(off.networks['tubd-v4-api'], undefined);
  });

  it('resumes a mesh upgrade with no services left running, unless paused or explicitly stopped', async () => {
    const dir = await stateDir();
    const app = path.join(dir, 'tubs', 'private');
    const meshDir = path.join(dir, '.tubd', 'mesh', 'private');
    const pending = path.join(meshDir, 'refresh-pending');
    await mkdir(app, { recursive: true });
    await mkdir(meshDir, { recursive: true });
    await mkdir(path.join(dir, '.tubd', 'overrides'), { recursive: true });
    await writeFile(path.join(app, 'tub.yaml'), 'name: private\nnetwork: ipv6');
    const record = { fixedPorts: [], createdAt: '', mesh: { hub: {}, hostname: 'private-host' } };
    await writeFile(path.join(dir, '.tubd', 'state.json'), JSON.stringify({ tubs: { private: record } }));
    const override = path.join(dir, '.tubd', 'overrides', 'private.yaml');
    await writeFile(override, 'new');
    const store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20100] });
    let state = 'exited';
    const attempts: boolean[] = [];
    const binder = store as unknown as {
      refreshHubSidecars(names?: string[]): Promise<void>;
      writeOverride(): Promise<string>;
      compose(): object;
    };
    binder.writeOverride = async () => 'mesh:new';
    binder.compose = () => ({
      ps: async () => [{ state }],
      containerId: async () => undefined,
      up: async (opts: { repair: boolean }) => { attempts.push(opts.repair); },
      stop: async () => { state = 'exited'; },
    });
    await binder.refreshHubSidecars(['private']);
    await writeFile(pending, '');
    state = 'paused';
    await binder.refreshHubSidecars(['private']);
    assert.deepEqual(attempts, []);
    state = 'created';
    await binder.refreshHubSidecars(['private']);
    await binder.refreshHubSidecars(['private']);
    assert.deepEqual(attempts, [true], 'resume once even when the override was already written');
    await assert.rejects(readFile(pending), { code: 'ENOENT' });
    state = 'running';
    await binder.refreshHubSidecars(['private']);
    assert.deepEqual(attempts, [true, true], 'replace an absent sidecar even with a current override');
    await writeFile(pending, '');
    await store.stop('private');
    await binder.refreshHubSidecars(['private']);
    assert.deepEqual(attempts, [true, true], 'do not restart after an explicit stop');
  });

  it('keeps compatibility per service and never attaches a private neighbor', () => {
    const plan = planNetworks({ services: { web: {}, db: {}, legacy: { 'x-tubs': { network: 'dual' } } } }, 'ipv6', new Set(['web']));
    const o = parse(buildOverride('demo', new Map(), [], undefined, undefined, undefined, [], undefined, {}, plan));
    assert.deepEqual(Object.keys(o.services.web.networks), ['default', 'tubd-v4-web']);
    assert.deepEqual(Object.keys(o.services.legacy.networks), ['default', 'tubd-v4-legacy']);
    assert.equal(o.services.db, undefined);
    assert.equal(o.networks.default.enable_ipv4, false);
    assert.throws(() => planNetworks({ ...compose, networks: { default: { internal: true } } }, 'ipv6', new Set(['web'])), /internal-only/);
  });
  it('preserves external and custom IPAM networks and rejects mixed assumptions', () => {
    const special = { services: { svc: { networks: ['ext', 'fixed'] } }, networks: { ext: { external: true }, fixed: { ipam: { config: [] } } } };
    assert.equal(planNetworks(special, 'ipv6').ipv6.size, 0);
    assert.throws(() => planNetworks({ services: { v4: {}, v6: { 'x-tubs': { network: 'ipv6' } } } }), /sharing/);
    assert.throws(() => planNetworks({ ...compose, networks: { default: { enable_ipv6: false } } }, 'dual'), /conflict/);
  });
});
