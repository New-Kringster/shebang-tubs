// The rules by which the parts lab excuses an answer that failed. The lab itself needs Docker: parts-docker.mjs.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { Outages, Visitors } from './parts-docker/visitors.mjs';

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
