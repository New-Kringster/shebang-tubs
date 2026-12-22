import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FleetConnect } from '../src/fleet-connect.ts';

// Connect answers 502 for a few seconds while it restarts. Node raises
// another error when close() is called on a failing handshake, so a handler
// that closes the socket again takes the whole controller down.
test('a refused handshake while Connect restarts never ends the controller', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-connect-'));
  let tries = 0;
  const server = createServer();
  server.on('upgrade', (_req, socket) => { tries++; socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const failures: Error[] = [];
  const caught = (e: Error) => { failures.push(e); };
  process.on('uncaughtException', caught);
  const link = new FleetConnect({
    dir, credentials: async () => ({ sub: 'one', id: 'i_' + 'a'.repeat(20), role: 'node', grant: 'g', key: 'k', base }),
    offer: async () => ({}), route() {}, enroll: async () => '',
  } as ConstructorParameters<typeof FleetConnect>[0]);
  try {
    link.start();
    for (let i = 0; i < 100 && tries < 2; i++) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(failures.map(e => e.message), []);
    assert(tries >= 2, 'it keeps trying to reconnect');
    assert.equal(link.connected, false);
  } finally {
    link.close();
    process.off('uncaughtException', caught);
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
