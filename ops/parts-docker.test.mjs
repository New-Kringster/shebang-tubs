// The rules by which the parts lab excuses an answer that failed, and the key it builds with. The lab itself needs Docker:
// parts-docker.mjs.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { beforeEach, mock, test } from 'node:test';
import { sh } from './parts-docker/run.mjs';
import { withLabKey } from './parts-docker/updates.mjs';
import { Outages, Visitors } from './parts-docker/visitors.mjs';
import { KEYS, scratch } from './update-kit.mjs';

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 29) });
});

/** Two tubs, of which `peer` is asked through a gateway that the core teaches. Times are seconds before the check. */
function lab() {
  const at = (ago) => Date.UTC(2026, 11, 29) + (100 - ago) * 1000;
  const outages = new Outages(), visitors = new Visitors(outages);
  visitors.add('tub', { port: 1, body: 'tub', needs: ['main-tub-app-1'] });
  visitors.add('peer', { port: 1, body: 'peer', needs: ['main-tub-app-1', 'gateway'], taught: ['gateway'], by: 'core' });
  visitors.allow(['tub', 'peer']);
  return {
    check: () => visitors.check(),
    event: (ago, name, Action, signal) => outages.note({ Action, Actor: { Attributes: { name, signal } }, timeNano: at(ago) * 1e6 }),
    answer: (ago, who, bad) => visitors.all.get(who).answers.push({ from: at(ago), to: at(ago) + 5, step: 'a test', bad }),
  };
}

test('a restart excuses what failed from its signal until three seconds after its start', () => {
  const { check, event, answer } = lab();
  event(60, 'main-tub-app-1', 'kill', '15');
  event(55, 'main-tub-app-1', 'kill', '9');
  event(55, 'main-tub-app-1', 'die');
  event(50, 'main-tub-app-1', 'start');
  for (const ago of [59, 52, 48]) answer(ago, 'tub', 'ECONNREFUSED');
  check();
  answer(46, 'tub', 'ECONNREFUSED');
  assert.throws(check, /1 requests failed/);
});

test('Docker may note a signal a moment after it was sent', () => {
  const { check, event, answer } = lab();
  event(60, 'main-tub-app-1', 'kill', '15');
  event(59, 'main-tub-app-1', 'die');
  event(58, 'main-tub-app-1', 'start');
  answer(60.015, 'tub', 'ECONNRESET');
  check();
  answer(60.1, 'tub', 'ECONNRESET');
  assert.throws(check, /1 requests failed/);
});

test('a signal that ends nothing does not backdate a restart', () => {
  const { check, event, answer } = lab();
  event(60, 'main-tub-app-1', 'kill', '1');
  event(50, 'main-tub-app-1', 'die');
  event(49, 'main-tub-app-1', 'start');
  answer(55, 'tub', 'ECONNREFUSED');
  assert.throws(check, /1 requests failed/);
});

test('a one-off container of the same tub that ended excuses nothing', () => {
  const { check, event, answer } = lab();
  event(60, 'main-tub-app-run-1', 'die');
  check();
  answer(30, 'tub', 'ECONNREFUSED');
  assert.throws(check, /1 requests failed/);
});

test('a container that did not come back fails the check, though it excuses what failed', () => {
  const { check, event, answer } = lab();
  event(60, 'main-tub-app-1', 'die');
  answer(30, 'tub', 'ECONNREFUSED');
  assert.throws(check, /these are still down[^]*main-tub-app-1/);
});

/** The gateway is replaced, and two seconds later the core is down for ten. */
function gatewayThenCore() {
  const the = lab();
  the.event(61, 'gateway', 'die');
  the.event(60, 'gateway', 'start');
  the.event(58, 'core', 'die');
  the.event(48, 'core', 'start');
  the.answer(52, 'peer', 'no answer in 2000 ms');
  return the;
}

test('a new gateway that the core could not teach is excused until the core is back', () => {
  const { check, answer } = gatewayThenCore();
  check();
  answer(40, 'peer', 'no answer in 2000 ms');
  assert.throws(check, /1 requests failed/);
});

test('a new gateway that worked before the core went down has to go on working', () => {
  const { check, answer } = gatewayThenCore();
  answer(59, 'peer');
  assert.throws(check, /1 requests failed/);
});

test('the lab builds with its own key alone, whatever keys the source has', async () => {
  const source = await readFile(new URL('../tubd/src/parts/keys.ts', import.meta.url), 'utf8'), own = KEYS.nightly;
  const load = (text) => import(`data:text/javascript,${encodeURIComponent(text)}`).then((module) => ({ ...module }));
  const { RELEASES } = await load(source), other = KEYS.stable, line = JSON.stringify(other);
  const written = [
    ...['', other].flatMap((stable) => ['', other].map((nightly) => `{ stable: ${JSON.stringify(stable)}, nightly: ${JSON.stringify(nightly)} }`)),
    `{\n  // Made in 2027.\n  stable: ${line},\n  nightly: \`${other}\`,\n}`,
  ];
  for (const keys of written) {
    const text = source.replace(/KEYS = [^}]*\}/, () => `KEYS = ${keys}`);
    assert.ok(text.includes(keys));
    assert.deepEqual(await load(withLabKey(text, own)), { KEYS: { stable: '', nightly: own }, RELEASES }, keys);
  }
  assert.throws(() => withLabKey(source.replace('KEYS', 'OTHERS'), own), /keys.ts is not what the lab changes/);
});

test('a command whose tests fail says which, and why', async (t) => {
  const file = `${await scratch(t)}/some.test.mjs`;
  await writeFile(file, `import assert from 'node:assert/strict';
    import { describe, it, test } from 'node:test';
    test('one that passes', () => {});
    test('lists: the tubs', () => assert.deepEqual(['notes'], ['blog']));
    describe('a group', () => { it('inside it', () => { throw Error('the port is\\nalready taken'); }); });
    console.error('as npm says it');
  `);
  // Without the variable this test runs with, node would skip the tests of another.
  await assert.rejects(sh('env', ['-u', 'NODE_TEST_CONTEXT', process.execPath, '--test', file]), ({ message }) => {
    assert.match(message, /FAILED lists: the tubs: Expected values to be strictly deep-equal:/);
    assert.match(message, /\+ +'notes'\n +- +'blog'/);
    assert.match(message, /FAILED inside it: the port is\n +already taken$/);
    assert.doesNotMatch(message, /FAILED (a group|one that passes)/);
    return true;
  });
  await assert.rejects(sh('sh', ['-c', 'echo not today >&2; exit 1']), { message: 'sh -c echo not today >&2; exit 1: not today' });
});
