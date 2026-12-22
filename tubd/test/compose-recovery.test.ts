import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interruptedReplacements } from '../src/compose.ts';

test('an interrupted Compose replacement is scoped to the old container, name, project and Created state', () => {
  const old = 'a'.repeat(64);
  const next = 'b'.repeat(64);
  const original = `${old} tub-demo-store-1 running `;
  const temp = `${next} ${old.slice(0, 12)}_tub-demo-store-1 created store-1`;
  const pair = `${original}\n${temp}\n`;
  assert.deepEqual(interruptedReplacements('tub-demo', pair), [next]);
  for (const listing of ['', original, temp, pair.replace('created', 'running'), pair.replace('created', 'exited'),
    pair.replace('created store-1', 'created other-1'), pair.replace('_tub-demo', '_other-demo'), pair.replace('aaaa_', 'bbbb_')]) {
    assert.deepEqual(interruptedReplacements('tub-demo', listing), []);
  }
  assert.deepEqual(interruptedReplacements('tub-other', pair), []);
});
