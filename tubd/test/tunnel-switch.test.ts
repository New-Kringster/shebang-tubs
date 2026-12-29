// Switching a tunnel off from a page that came through it: only while another
// way in works right now, and the answer says which.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { registry } from '../src/actions/catalog/index.ts';
import { TubError } from '../src/errors.ts';

const ID = 'i_' + 'a'.repeat(20);

function machine(o: { connect?: object; mobile?: string; public?: boolean } = {}) {
  const calls: string[] = [];
  const status = () => ({ enabled: true, connect: true, domain: 'example.com', tunnels: [{ domain: 'example.com', via: 'login', tunnelName: 't' }, { domain: 'example.org', via: 'login', tunnelName: 'u' }],
    dashboardAddress: { name: 'tub', host: 'tub.example.com', also: 'tub.tubs.dev', public: o.public ?? true, state: 'reserved' } });
  const deps = {
    store: {
      tunnelStatus: async () => status(),
      pauseTunnel: async (domain: string, paused: boolean) => (calls.push(`${paused ? 'off' : 'on'} ${domain}`), status()),
      mobileStatus: async () => ({ on: !!o.mobile, state: o.mobile ?? 'off', host: 'tub.tubs.dev' }),
    },
    remoteDashboard: { connection: async () => ({ connected: true, id: ID, online: true, full: true, ...o.connect }) },
  };
  const call = (id: string, input: object, from: { host?: string; viaProxy?: boolean } = {}): Promise<any> => {
    const a = registry.actions.find((x) => x.id === id)!;
    return Promise.resolve(a.run(input as never, { host: '192.168.1.5:7070', viaProxy: false, ...from } as never, deps as never));
  };
  return { calls, call };
}
const through = { host: 'tub.example.com', viaProxy: true };

describe('switching a tunnel off', () => {
  it('is the owner\'s to do, as every setting of the machine', () => {
    const a = registry.actions.find((x) => x.id === 'tunnel.pause')!;
    assert.deepEqual([a.method, a.path, a.group], ['PUT', '/v1/tunnel/pause', 'settings']);
  });

  it('says nothing of the way in at home', async () => {
    const { calls, call } = machine();
    assert.equal((await call('tunnel.get', {})).through, undefined);
    // The address of a tunnel, reached without it.
    assert.equal((await call('tunnel.get', {}, { host: 'tub.example.com' })).through, undefined);
    await call('tunnel.pause', { domain: 'example.com', paused: true });
    assert.deepEqual(calls, ['off example.com']);
  });

  it('names the ways that work, and refuses without one', async () => {
    const connect = { kind: 'connect', url: `https://dash.tubs.dev/#/m/${ID}/` };
    assert.deepEqual((await machine().call('tunnel.get', {}, through)).through, { domain: 'example.com', ways: [connect] });
    const mobile = machine({ connect: { online: false }, mobile: 'healthy' });
    assert.deepEqual((await mobile.call('tunnel.get', {}, through)).through.ways, [{ kind: 'mobile', url: 'https://tub.tubs.dev' }]);
    // Connected but offline, for readings only, or a dashboard that is private: no way in for its owner.
    for (const o of [{ connect: { online: false } }, { connect: { full: false } }, { connect: { id: undefined } }, { connect: { online: false }, mobile: 'connecting' }, { connect: { online: false }, mobile: 'healthy', public: false }]) {
      const { calls, call } = machine(o);
      assert.deepEqual((await call('tunnel.get', {}, through)).through, { domain: 'example.com', ways: [] });
      await assert.rejects(call('tunnel.pause', { domain: 'example.com', paused: true }, through), (e: unknown) => e instanceof TubError && e.status === 409);
      assert.deepEqual(calls, []);
      // Another domain's tunnel, and switching one on, cut nobody off.
      await call('tunnel.pause', { domain: 'example.org', paused: true }, through);
      await call('tunnel.pause', { domain: 'example.com', paused: false }, through);
      assert.deepEqual(calls, ['off example.org', 'on example.com']);
    }
    const { calls, call } = machine();
    await call('tunnel.pause', { domain: 'example.com', paused: true }, through);
    assert.deepEqual(calls, ['off example.com']);
  });
});
