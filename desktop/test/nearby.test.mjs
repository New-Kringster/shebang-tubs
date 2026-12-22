import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { watchNearby } from '../../setup/desktop.mjs';
import { Nearby } from '../src/nearby.mjs';

test('only a private website announcement becomes a pairing hint, never an invitation or a network request', () => {
  const hints = [];
  const udp = Object.assign(new EventEmitter(), {
    addMembership() {}, bind(_port, cb) { cb(); }, unref() {}, close() { this.closed = true; },
  });
  const stop = watchNearby(h => hints.push(h), { adapters: () => ['127.0.0.1'], socket: () => udp });
  const send = (value, address = '192.168.1.22') => udp.emit('message', Buffer.from(value), { address });
  const id = 'a'.repeat(64);
  const valid = 'w' + id + ':12345';
  for (const packet of [id + ':12345', valid + ':', valid + '\n', 'w' + id + ':0', 'w' + id + ':65536', 'w' + id + ':12!', 'hello']) send(packet);
  send(valid, '8.8.8.8');
  send(valid, '0.0.0.0');
  assert.deepEqual(hints, []);
  send(valid);
  stop();
  send(valid);
  assert.equal(udp.closed, true);
  assert.deepEqual(hints, [{ expected: id, address: '192.168.1.22:12345' }]);
});

test('offers are bounded, deduplicated and expire. Dismissal keeps a manual way back', () => {
  let n = 0, time = 0;
  const list = new Nearby(() => n++, () => time);
  const first = { expected: 'a'.repeat(64), address: '127.0.0.1:8080' };
  list.offer(first);
  const [{ key }] = list.view();
  assert(!JSON.stringify(list.view()).includes(first.expected));
  time = 8000;
  list.offer(first);
  list.offer({ ...first, address: '192.168.12.8:5678' });
  time = 10000;
  list.expire();
  assert.equal(n, 1);
  assert.deepEqual(list.candidate(key), first);
  list.mute([key]);
  assert.equal(list.view(true).length, 0);
  assert.equal(list.view().length, 1);
  time = 18000;
  assert.throws(() => list.candidate(key), /stopped/);
  list.expire();
  assert.deepEqual(list.view(), []);
  list.offer(first);
  assert.equal(list.view(true).length, 0);
  for (let i = 0; i < 1000; i++) list.offer({ ...first, expected: String(i).padStart(64, '0') });
  assert.equal(list.view().length, 12);
  list.clear();
  assert.equal(list.view().length, 0);
});
