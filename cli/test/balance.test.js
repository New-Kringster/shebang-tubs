import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { balancer, meshTargets } from '../src/balance.js';

test('only healthy mesh HTTP endpoints enter rotation', () => {
  const inputs = ['http://100.80.1.2:20000', 'https://100.80.1.2', 'http://localhost:3333', 'http://100.128.1.2:20000'];
  assert.deepEqual(meshTargets([...inputs.map(upstream => ({ upstream, healthy: true })), { upstream: inputs[0], healthy: false }])
    .map(u => u.origin), [inputs[0]]);
});

test('round robin, safe retry, no replay of writes and no upstream when empty', async t => {
  const listen = async server => {
    await new Promise(ok => server.listen(0, '127.0.0.1', ok));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return new URL('http://127.0.0.1:' + server.address().port);
  };
  const first = createServer((req, res) => res.end('a'));
  const a = await listen(first);
  let posts = 0;
  const b = await listen(createServer((req, res) => {
    if (req.method === 'POST') posts++;
    res.end('b');
  }));
  let pool = [a, b];
  const url = await listen(balancer(async () => pool));
  assert.equal(await (await fetch(url)).text(), 'a');
  assert.equal(await (await fetch(url)).text(), 'b');
  first.closeAllConnections();
  await new Promise(ok => first.close(ok));
  assert.equal(await (await fetch(url)).text(), 'b');
  pool = [b, a];
  assert.equal((await fetch(url, { method: 'POST', body: 'once' })).status, 503);
  assert.equal(posts, 0);
  pool = [];
  assert.equal((await fetch(url)).status, 503);
});
