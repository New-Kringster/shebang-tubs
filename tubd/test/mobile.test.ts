// Mobile connect against a stand-in relay API and Docker: a relay of its own
// named by the instance's UUID, one route (the dashboard), its own frpc
// connector with the configuration kept 0600, restarted only when that
// changes, and everything gone when it is switched off.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { MobileConnect } from '../src/mobile.ts';
import type { RelayApi, RelayRoute } from '../src/shebang-services.ts';

describe('Mobile connect', () => {
  let dir: string;
  const calls: string[] = [];
  const routes = new Map<string, RelayRoute[]>();
  let config = 'serverAddr = "frp.shebang.pro"\n';
  let running = false;
  const relay: RelayApi = {
    check: async () => ({ available: true }) as never,
    create: async (name, instance) => (calls.push(`create ${name} ${instance}`), { name, domain: 'tubs.dev', hostname: `${name}.tubs.dev`, frp: { serverAddr: 'frp.shebang.pro', serverPort: 7000, user: name, token: 't' } }),
    health: async (name) => ({ status: routes.has(name) ? 'healthy' : 'inactive' }),
    hostname: async (_n, hostname) => ({ hostname, available: true }),
    setRoutes: async (name, r) => void routes.set(name, r),
    frpcConfig: async () => config,
    remove: async (name) => void (calls.push(`remove ${name}`), routes.delete(name)),
  };
  const docker = async (args: string[]) => {
    calls.push(`docker ${args[0]}`);
    if (args[0] === 'inspect') {
      if (args.includes('{{.State.Running}}')) {
        if (!running) throw new Error('no such container');
        return 'true\n';
      }
      return '172.20.0.9\n';
    }
    if (args[0] === 'run') running = true;
    if (args[0] === 'rm') running = false;
    return '';
  };
  let m: MobileConnect;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-mobile-'));
    m = new MobileConnect({ stateDir: dir, relay: () => relay, instanceId: () => 'cb17af', uuid: () => '3F2A9C1E-0B4D-4E8A-9C7B-1234567890AB', attach: async () => 'http://tubd-dashboard:7070', network: () => 'tubd-cb17af-edge', docker });
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('names its relay by the instance\'s UUID and routes only the dashboard there', async () => {
    assert.equal(m.name, 'm-3f2a9c1e0b4d4e8a9c7b1234567890ab');
    assert.ok(m.name.length <= 40, 'within tubs.dev\'s 40 characters');
    await m.ensure();
    assert.ok(calls.includes('create m-3f2a9c1e0b4d4e8a9c7b1234567890ab cb17af'));
    assert.deepEqual(routes.get(m.name), [{ hostname: 'm-3f2a9c1e0b4d4e8a9c7b1234567890ab.tubs.dev', service: 'http://tubd-dashboard:7070', tub: '_dashboard' }]);
    assert.equal((await stat(path.join(dir, 'mobile-frpc', 'frpc.toml'))).mode & 0o777, 0o600);
    assert.ok(calls.includes('docker run'));
    assert.deepEqual(await m.status(true), { on: true, host: 'm-3f2a9c1e0b4d4e8a9c7b1234567890ab.tubs.dev', state: 'healthy' });
    assert.equal(await m.address(), '172.20.0.9');
  });

  it('restarts its connector only when the configuration changed', async () => {
    calls.length = 0;
    await m.ensure();
    assert.ok(!calls.includes('docker restart') && !calls.includes('docker run'));
    config += 'loginFailExit = false\n';
    await m.ensure();
    assert.ok(calls.includes('docker restart'));
    assert.match(await readFile(path.join(dir, 'mobile-frpc', 'frpc.toml'), 'utf8'), /loginFailExit/);
  });

  it('switched off: connector, relay and configuration go', async () => {
    calls.length = 0;
    await m.remove();
    assert.deepEqual(calls.filter((c) => c.startsWith('remove') || c === 'docker rm'), ['docker rm', 'remove m-3f2a9c1e0b4d4e8a9c7b1234567890ab']);
    await assert.rejects(stat(path.join(dir, 'mobile-frpc')), { code: 'ENOENT' });
    assert.deepEqual(await m.status(false), { on: false, state: 'off' });
  });
});
