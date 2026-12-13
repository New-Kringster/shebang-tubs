import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTranscript } from './transcript.ts';

const line = (o: unknown) => JSON.stringify(o);

test('reads the address, cost, turns and failed commands', () => {
  const t = readTranscript(
    [
      line({ type: 'system', subtype: 'init' }),
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'npx -y shebang-tubs@latest login https://x --no-wait' } }] } }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'npm error 404 Not Found' }] } }),
      line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'ls' } }] } }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }] } }),
      'not json',
      line({ type: 'result', result: 'Done.\nPUBLIC_URL: https://guestbook.ocrelo.com/.', total_cost_usd: 1.25, num_turns: 31 }),
    ].join('\n'),
  );
  assert.equal(t.publicUrl, 'https://guestbook.ocrelo.com/');
  assert.equal(t.blocked, undefined);
  assert.equal(t.costUsd, 1.25);
  assert.equal(t.turns, 31);
  assert.equal(t.frictions.length, 1);
  assert.match(t.frictions[0].output, /404/);
});

test('reads what blocked the agent', () => {
  const t = readTranscript(line({ type: 'result', result: 'I could not install the tool.\nBLOCKED: publish shebang-tubs to npm' }));
  assert.equal(t.publicUrl, undefined);
  assert.equal(t.blocked, 'publish shebang-tubs to npm');
});
