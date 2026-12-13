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
import { CANDIDATE_RANGES, formatCidr, overlaps, parseCidr, parseRoutes, SubnetError, Subnets, tubNetworks } from '../src/subnets.ts';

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
    const stale = { fixedPorts: [], createdAt: '2026-12-11T00:00:00Z' };
    const got = await (store as unknown as { tubSubnets(n: string, d: string, r: object): Promise<Record<string, string>> }).tubSubnets('a', path.join(dir, 'tubs', 'a'), stale);
    assert.deepEqual(got, { default: '10.123.0.64/26' }, 'the one it has, not a new one');
    // A new tub gets one clear of both.
    await mkdir(path.join(dir, 'tubs', 'c'), { recursive: true });
    await writeFile(path.join(dir, 'tubs', 'c', 'compose.yaml'), 'services:\n  web: { image: nginx }\n');
    const fresh = await (store as unknown as { tubSubnets(n: string, d: string, r: object): Promise<Record<string, string>> }).tubSubnets('c', path.join(dir, 'tubs', 'c'), {});
    assert.deepEqual(fresh, { default: '10.123.0.128/26' });
    // A network of its own that already has a block from the range, with no record of it: kept.
    await mkdir(path.join(dir, 'tubs', 'd'), { recursive: true });
    await writeFile(path.join(dir, 'tubs', 'd', 'compose.yaml'), 'services:\n  web: { image: nginx }\n');
    const adopting = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], subnets: new Subnets({ stateDir: path.join(dir, '.tubd'), docker: docker({ 'tub-d_default': '10.123.0.192/26' }), range: '10.123.0.0/24', hostRoutes: async () => [] }) });
    assert.deepEqual(await (adopting as unknown as { tubSubnets(n: string, d: string, r: object): Promise<Record<string, string>> }).tubSubnets('d', path.join(dir, 'tubs', 'd'), {}), { default: '10.123.0.192/26' });
  });
});
