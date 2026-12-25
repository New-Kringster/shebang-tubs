import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { spring, stretch, swing } from '../web/bin.js';

const run = (seconds: number, step: (dt: number) => void) => { for (let t = 0; t < seconds; t += 1 / 240) step(1 / 240); };

describe('the elastic a deleted thing hangs on', () => {
  it('gives way at first, then less and less, and never past its limit', () => {
    assert.ok(Math.abs(stretch(5, 200) - 5) < 0.1);
    assert.ok(stretch(200, 200) < 130 && stretch(200, 200) > stretch(100, 200));
    assert.ok(stretch(100_000, 200) <= 200);
    assert.equal(stretch(-40, 200), -stretch(40, 200));
  });

  it('springs past its place when loose, not when tight, and settles there', () => {
    for (const [z, passes] of [[0.2, true], [1, false]] as const) {
      const s = { x: 0, v: 0 };
      let most = 0;
      run(4, (dt) => { spring(s, 100, dt, 15, z); most = Math.max(most, s.x); });
      assert.equal(most > 101, passes);
      assert.ok(Math.abs(s.x - 100) < 0.5);
    }
  });

  it('swings behind a hand that sets off, then comes to hang straight', () => {
    const s = { x: 0, v: 0 };
    run(0.15, (dt) => swing(s, 46, 3000, 0, dt));
    assert.ok(s.x > 0.2, 'moving right leaves it behind on the left');
    let other = 0;
    run(6, (dt) => { swing(s, 46, 0, 0, dt); other = Math.min(other, s.x); });
    assert.ok(other < -0.1, 'it swings through to the other side');
    assert.ok(Math.abs(s.x) < 0.01);
  });
});
