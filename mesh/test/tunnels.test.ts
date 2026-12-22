import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { JsonHubHost } from '../src/host.ts';
import { Hub, HUB_DEFAULTS } from '../src/hub.ts';

test('Connect tunnels disclose only attached endpoints and deliver directional, revocable hub routes', async () => {
  const users = new Set(['alice', 'bob', 'cat']);
  const host = Object.assign(new JsonHubHost(), { connected: (sub: string) => users.has(sub) });
  const hub = new Hub(host, new DatabaseSync(':memory:'), {
    ...HUB_DEFAULTS,
    publicUrl: 'https://example.test',
    endpoint: 'hub.example.test:51820',
  });
  const wg = (n: number) => Buffer.alloc(32, n).toString('base64');
  await hub.agentHello(wg(20));
  const a = { sub: 'alice' },
    b = { sub: 'bob' },
    c = { sub: 'cat' };
  async function add(sub: string, name: string, n: number) {
    await hub.open({ sub });
    const { code } = await hub.createCode({ sub }, { network: 'default', name });
    return (await hub.join({ code, publicKey: wg(n) }, 'test')).node;
  }
  const x = await add(a.sub, 'studio', 1),
    y = await add(b.sub, 'workstation', 2),
    z = await add(b.sub, 'private', 3);
  await assert.rejects(hub.tunnel({ sub: 'off' }, { op: 'create', name: 'no' }));
  const { code, id } = await hub.tunnel(a, { op: 'create', name: 'Friends' }, 'https://avatars.githubusercontent.com/u/1');
  assert.ok(code && !JSON.stringify(host.view).includes(code));
  await assert.rejects(hub.tunnel(a, { op: 'join', code }));
  const claims = await Promise.allSettled([hub.tunnel(b, { op: 'join', code }), hub.tunnel(c, { op: 'join', code })]);
  assert.deepEqual(
    claims.map((x) => x.status),
    ['fulfilled', 'rejected'],
  );
  await assert.rejects(hub.tunnel(c, { op: 'remove', id }));
  await assert.rejects(hub.tunnel(b, { op: 'attach', id, target: 'node:' + x.id }));
  await hub.tunnel(a, { op: 'attach', id, target: 'net:default' });
  await hub.tunnel(b, { op: 'attach', id, target: 'node:' + y.id });
  assert.equal(hub.view(b).tunnels![0]!.remote[0]!.devices[0]!.address, x.address);
  assert.ok(!JSON.stringify(hub.view(a)).includes(z.address));
  const routes = () => hub.nodeConfig(host.view.hub.nodes[x.id]!).hub.allowedIps;
  assert.ok(!routes().includes(y.address + '/32'));
  await assert.rejects(hub.tunnel(b, { op: 'rules', id, ports: ['99999/tcp'] }));
  await hub.tunnel(b, { op: 'rules', id, ports: ['443/tcp'] });
  assert.ok(routes().includes(y.address + '/32') && !routes().includes(z.address + '/32'));
  assert.deepEqual(hub.view(a).tunnels![0]!.outbound, ['443/tcp']);
  assert.equal(
    hub
      .agentState()
      .nft.split('\n')
      .filter((l) => l.includes('443')).length,
    2,
  );
  users.delete(b.sub);
  assert.ok(!routes().includes(y.address + '/32'));
  assert.deepEqual(hub.view(a).tunnels![0]!.remote, []);
  users.add(b.sub);
  await hub.putNetwork(b, 'default', { isolated: true });
  assert.ok(!routes().includes(y.address + '/32'));
  await hub.putNetwork(b, 'default', { isolated: false });
  await hub.tunnel(b, { op: 'remove', id });
  assert.ok(!routes().includes(y.address + '/32'));
  assert.deepEqual(hub.view(a).tunnels, []);
});
