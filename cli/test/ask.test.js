// `ask`: puts a card or a few steps in front of the owner, and waits for them.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { KEY, run } from './helpers.js';

const ID = 'a5c0ffee1234';

/** tubd's request routes, where the owner finishes after a few looks. @param {string[]} states */
async function tubd(states) {
  /** @type {{ method: string, path: string, body: any }[]} */
  const seen = [];
  const server = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    seen.push({ method: req.method ?? '', path: req.url ?? '', body: text ? JSON.parse(text) : null });
    const send = (/** @type {number} */ code, /** @type {unknown} */ body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/v1/ui/cards') return send(200, [{ card: 'github', show: true }]);
    if (req.method === 'POST' && JSON.parse(text).card === 'profile') return send(409, { error: 'Name and icon was not shown: you can do this yourself: use instance.set' });
    if (req.method === 'POST') return send(200, { id: ID, state: 'waiting', steps: [], link: `http://tub/#/ask/${ID}` });
    send(200, { id: ID, state: states.shift() ?? 'done', steps: [] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const env = { SHEBANG_TUBS_URL: `http://127.0.0.1:${port}`, SHEBANG_TUBS_KEY: KEY };
  return { seen, ask: (/** @type {string[]} */ ...args) => run(['ask', ...args], { env }), close: () => new Promise((r) => server.close(r)) };
}

test('ask alone lists the cards', async () => {
  const t = await tubd([]);
  const r = await t.ask();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout)[0].card, 'github');
  await t.close();
});

test('ask shows a card and, with --wait, stays until the owner is done', async () => {
  const t = await tubd(['waiting', 'open', 'done']);
  const now = await t.ask('github', '--why', 'It signed out');
  assert.equal(now.code, 0, now.stderr);
  assert.equal(JSON.parse(now.stdout).state, 'waiting');
  assert.deepEqual(t.seen[0], { method: 'POST', path: '/v1/ui/requests', body: { card: 'github', why: 'It signed out' } });
  const r = await t.ask('tub-environment', '--tub', 'notes', '--why', 'Missing settings', '--wait');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(t.seen[1]?.body, { card: 'tub-environment', tub: 'notes', why: 'Missing settings' });
  assert.equal(JSON.parse(r.stdout).state, 'done');
  assert.match(r.stderr, new RegExp(`Waiting for the owner: http://tub/#/ask/${ID}`));
  assert.equal(t.seen.filter((s) => s.path === `/v1/ui/requests/${ID}?wait=50`).length, 3);
  await t.close();
});

test('ask exits 1 when the owner says no', async () => {
  const t = await tubd(['closed']);
  const r = await t.ask('github', '--why', 'x', '--wait');
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stdout).state, 'closed');
  await t.close();
});

test('ask takes steps, as a list or a whole request', async () => {
  const t = await tubd([]);
  const steps = [{ type: 'secret', key: 'STRIPE_KEY', title: 'Your Stripe key' }];
  assert.equal((await t.ask('--input', JSON.stringify(steps), '--why', 'x')).code, 0);
  assert.deepEqual(t.seen[0]?.body, { steps, why: 'x' });
  assert.equal((await t.ask('--input', JSON.stringify({ title: 'Names', why: 'y', steps }))).code, 0);
  assert.deepEqual(t.seen[1]?.body, { title: 'Names', why: 'y', steps });
  assert.equal((await t.ask('--input', 'not json')).code, 2);
  assert.equal((await t.ask('github', '--input', '[]')).code, 2);
  await t.close();
});

test('ask passes on what the agent should do itself', async () => {
  const t = await tubd([]);
  const r = await t.ask('profile', '--why', 'x');
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /use instance\.set/);
  await t.close();
});
