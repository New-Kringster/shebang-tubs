import assert from 'node:assert/strict';
import { PassThrough, Duplex } from 'node:stream';
import { it } from 'node:test';
import { bridge, WebSocketConn } from '../src/terminal.ts';

it('only terminal input extends the idle deadline', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const socket = new Duplex({ read() {}, write(_chunk, _encoding, done) { done(); } });
  const ws = new WebSocketConn(socket);
  const stream = new PassThrough();
  bridge(ws, { stream, resize: async () => {}, exitCode: async () => 0 }, undefined, 1000);
  t.mock.timers.tick(900);
  ws.onMessage(Buffer.from('x'), false);
  t.mock.timers.tick(500);
  assert.equal(socket.writableEnded, false);
  ws.onMessage(Buffer.from('{"type":"resize"}'), true);
  t.mock.timers.tick(501);
  assert.equal(socket.writableEnded, true);
  stream.destroy();
});
