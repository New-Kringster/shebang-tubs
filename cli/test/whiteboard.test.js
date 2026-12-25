import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { workspace } from '../../starters/whiteboard/collab.mjs';

test('board grants expire, rotate and cannot mint keys or impersonate owners', async t => {
  const owner = 'a'.repeat(64);
  let clock = 0;
  const server = workspace({ owner, files: {}, read: () => [], apply: (_, actor) => [200, actor], now: () => clock });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const call = (key, path = '/state', method = 'GET', body) => fetch('http://127.0.0.1:' + server.address().port + path, {
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, method, body,
  });
  const invite = async () => (await (await call(owner, '/agent', 'POST')).json()).token;
  assert.equal((await call('bad')).status, 401);
  const first = await invite();
  assert.equal((await call(first, '/agent', 'POST')).status, 403);
  assert.equal((await call(first, '/agent', 'DELETE')).status, 403);
  assert.equal(await (await call(first, '/actions', 'POST', '{"actor":"owner"}')).json(), 'agent');
  assert.equal((await call(first, '/actions', 'POST', 'a'.repeat(4097))).status, 413);
  const second = await invite();
  assert.equal((await call(first)).status, 401);
  clock += 3600000;
  assert.equal((await call(second)).status, 401);
  const last = await invite();
  await call(owner, '/agent', 'DELETE');
  assert.equal((await call(last)).status, 401);
});
