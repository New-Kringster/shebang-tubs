import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Demux } from '../src/terminal.ts';

const frame = (kind: 1 | 2, text: string) => {
  const b = Buffer.from(text);
  const h = Buffer.alloc(8);
  h[0] = kind;
  h.writeUInt32BE(b.length, 4);
  return Buffer.concat([h, b]);
};

describe('a command run without a terminal', () => {
  it('splits Docker\'s stream into stdout and stderr, whatever the chunks', () => {
    const all = Buffer.concat([frame(1, 'one\n'), frame(2, 'oops\n'), frame(1, 'two\n')]);
    // Every split point, including inside a header.
    for (let i = 0; i <= all.length; i++) {
      const d = new Demux(1024);
      d.push(all.subarray(0, i));
      d.push(all.subarray(i));
      assert.deepEqual(d.result(), { stdout: 'one\ntwo\n', stderr: 'oops\n', truncated: false });
    }
  });

  it('keeps the end of long output', () => {
    const d = new Demux(5);
    d.push(frame(1, 'abc'));
    d.push(frame(1, 'defgh'));
    d.push(frame(2, 'xy'));
    assert.deepEqual(d.result(), { stdout: 'defgh', stderr: 'xy', truncated: true });
  });
});
