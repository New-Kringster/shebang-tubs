// Agents putting a card or a flow in front of the owner: what they may ask
// for, what is refused because they can do it, and what comes back.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { registry } from '../src/actions/catalog/index.ts';
import { AgentKeys } from '../src/agents.ts';
import { createHandler, type HandlerDeps, type Store } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { TubError } from '../src/errors.ts';
import { InstanceSettings } from '../src/instance.ts';
import { CARDS } from '../src/summon-cards.ts';
import { readSteps, Summons } from '../src/summon.ts';
import { WebAssets } from '../src/web.ts';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const steps = (raw: unknown) => readSteps(raw, (card) => card);
const claude = { id: 'a1', name: 'claude' };
const one = { title: 'GitHub', why: 'to deploy', steps: steps([{ type: 'card', card: 'github' }]) };

describe('steps', () => {
  it('reads each kind and keeps only what it knows', () => {
    assert.deepEqual(steps([{ type: 'choice', title: 'Which one?', options: ['Blue', { id: 'r', label: 'Red', about: 'like the scarf' }] }]), [
      { type: 'choice', title: 'Which one?', options: [{ id: 'Blue', label: 'Blue' }, { id: 'r', label: 'Red', about: 'like the scarf' }] },
    ]);
    assert.deepEqual(steps([{ type: 'secret', key: 'STRIPE_KEY', url: 'https://dashboard.stripe.com/apikeys' }]), [{ type: 'secret', key: 'STRIPE_KEY', title: 'STRIPE_KEY', url: 'https://dashboard.stripe.com/apikeys' }]);
    // Line breaks and characters that turn text around are gone.
    assert.equal(steps([{ type: 'todo', title: 'Plug\nit \u202ein' }])[0]!.title, 'Plug it in');
  });

  it('refuses what it does not know', () => {
    const bad: [unknown, RegExp][] = [
      [[], /at least one/], ['github', /list/], [Array(9).fill({ type: 'todo', title: 'x' }), /at most 8/],
      [[{ type: 'html', title: 'x' }], /must be card, choice/], [[null], /must be an object/],
      [[{ type: 'todo', title: 'x', html: '<b>' }], /no field html/], [[{ type: 'todo' }], /title is required/],
      [[{ type: 'todo', title: 'x'.repeat(81) }], /at most 80/],
      [[{ type: 'choice', title: 'x', options: ['a'] }], /2 to 8/], [[{ type: 'choice', title: 'x', options: ['a', 'a'] }], /differ/],
      [[{ type: 'secret', key: 'not a key' }], /variable name/],
      [[{ type: 'todo', title: 'x', url: 'http://example.com' }], /https/], [[{ type: 'todo', title: 'x', url: 'javascript:alert(1)' }], /https/],
      [[{ type: 'todo', title: 'x', url: 'https://github.com@evil.example/' }], /https/],
    ];
    for (const [raw, why] of bad) assert.throws(() => steps(raw), why, JSON.stringify(raw));
  });

  it('a text step never asks for a password, a code or a key', () => {
    for (const title of ['Your Tubs password', 'Enter the 2FA code', 'Card number', 'The verification code', 'Your API key', 'PIN']) assert.throws(() => steps([{ type: 'text', title }]), /secret step/, title);
    for (const title of ['What should the site be called?', 'Your postcode', 'Which keyboard do you use?']) assert.ok(steps([{ type: 'text', title }]), title);
  });
});

describe('requests', () => {
  it('one at a time for an agent, and only its own to read', () => {
    const s = new Summons();
    const r = s.create(claude, one);
    assert.throws(() => s.create(claude, one), /still with the owner/);
    s.create({ id: 'b2', name: 'codex' }, one);
    assert.equal(s.pending().length, 2);
    assert.throws(() => s.get(r.id, 'b2'), /no request/);
    assert.throws(() => s.cancel(r.id, 'b2'), /no request/);
    s.cancel(r.id, 'a1');
    assert.equal(s.pending().length, 1);
  });

  it('keeps answers step by step, and finishes only when every step has one', () => {
    const s = new Summons();
    const r = s.create(claude, { title: 'Set up', why: 'x', steps: steps([{ type: 'choice', title: 'Color', options: ['Blue', 'Red'] }, { type: 'text', title: 'Name' }, { type: 'secret', key: 'K' }]) });
    s.answer(r.id, { state: 'open', results: [{ state: 'done', answer: 'Blue' }, null, null] });
    assert.equal(s.get(r.id, 'a1').state, 'open');
    assert.throws(() => s.answer(r.id, { state: 'done' }), /every step/);
    assert.throws(() => s.answer(r.id, { state: 'open', results: [{ state: 'done', answer: 'Green' }, null, null] }), /from the options/);
    assert.throws(() => s.answer(r.id, { state: 'open', results: [null] }), /each step/);
    s.answer(r.id, { state: 'done', results: [{ state: 'done', answer: 'Blue' }, { state: 'skipped' }, { state: 'done', answer: 'sk-live-secret' }] });
    assert.deepEqual(s.get(r.id, 'a1').results, [{ state: 'done', answer: 'Blue' }, { state: 'skipped' }, { state: 'done' }], 'a secret has no answer, even when one is sent');
    assert.throws(() => s.answer(r.id, { state: 'closed' }), /is over/);
  });

  it('two windows can\'t undo each other\'s answers, and the last one finishes it', () => {
    const s = new Summons();
    const r = s.create(claude, { title: 'Set up', why: 'x', steps: steps([{ type: 'text', title: 'Name' }, { type: 'text', title: 'Town' }]) });
    s.answer(r.id, { state: 'open', results: [{ state: 'done', answer: 'Notes' }, null] });
    // A window that never saw that answers the first step again, and the second.
    s.answer(r.id, { state: 'open', results: [null, { state: 'done', answer: 'Bath' }] });
    assert.equal(s.get(r.id, 'a1').state, 'done');
    assert.deepEqual(s.get(r.id, 'a1').results, [{ state: 'done', answer: 'Notes' }, { state: 'done', answer: 'Bath' }]);
  });

  it('waits quietly after the owner closed one, runs out, and is forgotten', () => {
    let now = Date.parse('2026-12-28T10:00:00Z');
    const s = new Summons(() => now);
    s.answer(s.create(claude, one).id, { state: 'closed' });
    const again = s.create(claude, one);
    assert.equal(again.quiet, true);
    now += 31 * 60_000;
    assert.equal(s.pending().length, 0);
    assert.equal(s.get(again.id, 'a1').state, 'expired');
    assert.equal(s.create(claude, one).quiet, undefined, 'ten minutes later it opens by itself again');
    now += 31 * 60_000;
    assert.throws(() => s.get(again.id, 'a1'), /no request/);
  });

  it('a wait ends when the owner finishes, or when its time is up', async () => {
    const s = new Summons();
    const r = s.create(claude, one);
    const waiting = s.wait(r.id, 'a1', 20);
    s.answer(r.id, { state: 'open' });
    s.answer(r.id, { state: 'done', results: [{ state: 'done' }] });
    assert.equal((await waiting).state, 'done');
    const other = s.create(claude, one);
    assert.equal((await s.wait(other.id, 'a1', 0.05)).state, 'waiting');
  });
});

describe('over HTTP', () => {
  let dir: string, base: string, cookie = '', agents: AgentKeys, settings: InstanceSettings;
  let server: http.Server;
  let github: { connected: boolean; refused?: boolean };
  let missing: string[];
  const deps = {} as HandlerDeps;
  let seen: { summary: string; ok: boolean }[] = [];
  const store = {
    get: async (name: string) => { if (name !== 'notes') throw new TubError(404, `no tub named ${name}`); return { name }; },
    env: async () => ({ vars: [], missing }),
    servicesConsent: () => ({}), tunnelStatus: async () => ({ enabled: false }),
    sharedKeys: async () => ({ keys: [{ key: 'OPENAI_API_KEY' }], wanted: [] }),
    dashboardAddress: () => ({ name: 'tub', public: true, state: 'waiting' as const }),
  } as unknown as Store;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-summon-'));
    const auth = new Auth(dir);
    await auth.init();
    agents = new AgentKeys(dir);
    settings = new InstanceSettings(dir);
    await settings.init();
    Object.assign(deps, {
      activity: { add: async (r: { summary: string; ok: boolean }) => { seen.push(r); return r; }, since: () => [] },
      store, auth, agents, settings, web: await WebAssets.load(webDir), downloads: new Downloads(),
      github: { check: async () => undefined, status: () => github },
      instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] }, onboarding: { done: true, finish: async () => undefined },
    });
    server = http.createServer(createHandler(deps));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' }, body: JSON.stringify({ username: 'braven', password: 'owner password 1' }) });
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  });
  after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  beforeEach(async () => {
    deps.summons = new Summons();
    github = { connected: false };
    missing = [];
    if (settings.access === 'full') await settings.setAccess('scoped');
  });

  const call = async (who: Record<string, string>, method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, { method, headers: { ...who, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  const owner = () => ({ cookie, 'x-tubd-csrf': '1' });
  const agent = async (groups: string[] = ['apps', 'builds', 'settings', 'terminal'], secrets = true) => {
    const { code } = await agents.connectCode();
    const k = (await agents.signIn(code, 'claude', { groups: groups as never, secrets }))!;
    return { id: k.id, who: { authorization: `Bearer ${k.key}` } };
  };

  it('every card names actions that exist', () => {
    for (const [id, c] of Object.entries(CARDS)) for (const a of c.does) assert.ok(registry.get(a), `${id}: no action ${a}`);
  });

  it('GitHub signed out: the card opens, the owner finishes, the agent hears', async () => {
    const { who } = await agent();
    github = { connected: true, refused: true };
    const made = await call(who, 'POST', '/v1/ui/requests', { card: 'github', why: 'pushes to notes stopped deploying' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.match(made.body.link, /#\/ask\/[0-9a-f]{12}$/);
    let list = (await call(owner(), 'GET', '/v1/ui/requests')).body;
    assert.equal(list[0].agent, 'claude');
    assert.deepEqual(list[0].settled, [false]);
    github = { connected: true };
    list = (await call(owner(), 'GET', '/v1/ui/requests')).body;
    assert.deepEqual(list[0].settled, [true], 'the popup can move on by itself');
    const waiting = call(who, 'GET', `/v1/ui/requests/${made.body.id}?wait=20`);
    assert.equal((await call(owner(), 'POST', `/v1/ui/requests/${made.body.id}/answer`, { state: 'done', results: [{ state: 'done' }] })).status, 200);
    assert.equal((await waiting).body.state, 'done');
    assert.deepEqual((await call(owner(), 'GET', '/v1/ui/requests')).body, []);
  });

  it('what the agent can do itself is refused, with the action to use', async () => {
    const { who } = await agent();
    const no = await call(who, 'POST', '/v1/ui/requests', { card: 'snapshots', why: 'x' });
    assert.equal(no.status, 409);
    assert.match(no.body.error, /do this yourself: use snapshots\.defaults\.set/);
    github = { connected: true };
    assert.match((await call(who, 'POST', '/v1/ui/requests', { card: 'github', why: 'x' })).body.error, /set up already/);
    // The same inside a flow: one step it could do refuses the lot.
    assert.equal((await call(who, 'POST', '/v1/ui/requests', { why: 'x', steps: [{ type: 'todo', title: 'Plug it in' }, { type: 'card', card: 'tub-limits', tub: 'notes' }] })).status, 409);
    assert.deepEqual((await call(owner(), 'GET', '/v1/ui/requests')).body, []);
  });

  it('what its access does not cover is allowed, and full access covers more', async () => {
    const narrow = await agent(['apps'], false);
    assert.equal((await call(narrow.who, 'POST', '/v1/ui/requests', { card: 'snapshots', why: 'x' })).status, 200);
    const usual = await agent();
    assert.equal((await call(usual.who, 'POST', '/v1/ui/requests', { card: 'rules', why: 'x' })).status, 200, 'house rules are the owner\'s');
    await settings.setAccess('full');
    const full = await agent();
    assert.equal((await call(full.who, 'POST', '/v1/ui/requests', { card: 'rules', why: 'x' })).status, 409);
    assert.equal((await call(full.who, 'POST', '/v1/ui/requests', { card: 'account', why: 'x' })).status, 200, 'signing in is always a person\'s');
  });

  it('a tub\'s environment opens only while a value is missing', async () => {
    const { who } = await agent();
    const ask = () => call(who, 'POST', '/v1/ui/requests', { card: 'tub-environment', tub: 'notes', why: 'x' });
    assert.equal((await ask()).status, 409);
    missing = ['STRIPE_KEY'];
    assert.equal((await ask()).status, 200);
    assert.equal((await call(who, 'POST', '/v1/ui/requests', { card: 'tub-environment', why: 'x' })).status, 400);
    assert.equal((await call(who, 'POST', '/v1/ui/requests', { card: 'tub-environment', tub: 'nope', why: 'x' })).status, 404);
  });

  it('a kept key is not asked for again unless it is being replaced', async () => {
    const { who } = await agent();
    const ask = (o: object) => call(who, 'POST', '/v1/ui/requests', { why: 'x', steps: [{ type: 'secret', key: 'OPENAI_API_KEY', ...o }] });
    assert.match((await ask({})).body.error, /has OPENAI_API_KEY already/);
    assert.equal((await ask({ replace: true })).status, 200);
  });

  it('a text step can\'t ask for a password through the words around it', async () => {
    const { who } = await agent();
    const ask = (o: object) => call(who, 'POST', '/v1/ui/requests', { why: 'Notes needs a name', steps: [{ type: 'text', title: 'Enter it here' }], ...o });
    assert.match((await ask({ why: 'I need your GitHub password' })).body.error, /asks for something private/);
    assert.match((await ask({ title: 'Your password' })).body.error, /asks for something private/);
    for (const title of ['Enter the code from your email', 'What code did they text to your phone?', 'Paste the message we sent with a code']) assert.equal((await ask({ steps: [{ type: 'text', title }] })).status, 400, title);
    assert.equal((await ask({ steps: [{ type: 'text', title: 'Which country code?' }] })).status, 200);
  });

  it('a card it can do part of is only for the part it can\'t', async () => {
    const { who } = await agent(['apps'], false);
    const ask = (o: object) => call(who, 'POST', '/v1/ui/requests', { card: 'tub-general', tub: 'notes', why: 'x', ...o });
    const no = await ask({});
    assert.equal(no.status, 409);
    assert.match(no.body.error, /use tub\.icon\.set, tub\.organize, tub\.delete.*needs: one of tub\.export/);
    assert.match((await ask({ needs: 'tub.icon.set' })).body.error, /do this yourself: use tub\.icon\.set/);
    assert.match((await ask({ needs: 'tub.stop' })).body.error, /doesn't do tub\.stop/);
    assert.equal((await ask({ needs: 'tub.export' })).status, 200, 'a full export shows secrets, which it may not see');
  });

  it('only the owner sees and answers requests, even when agents have full access', async () => {
    await settings.setAccess('full');
    const { who } = await agent();
    const made = await call(who, 'POST', '/v1/ui/requests', { card: 'github', why: 'x' });
    assert.equal((await call(who, 'GET', '/v1/ui/requests')).status, 403);
    assert.equal((await call(who, 'POST', `/v1/ui/requests/${made.body.id}/answer`, { state: 'done', results: [{ state: 'done' }] })).status, 403);
    assert.equal((await call(owner(), 'POST', '/v1/ui/requests', { card: 'github', why: 'x' })).status, 400);
  });

  it('the owner reads of a request that reached them, never of one that was refused', async () => {
    const { who } = await agent();
    seen = [];
    await call(who, 'POST', '/v1/ui/requests', { card: 'snapshots', why: 'x' });
    await call(who, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ui_show', arguments: { card: 'snapshots', why: 'x' } } });
    assert.equal(seen.length, 0);
    const made = await call(who, 'POST', '/v1/ui/requests', { card: 'github', why: 'x' });
    await call(owner(), 'POST', `/v1/ui/requests/${made.body.id}/answer`, { state: 'open' });
    assert.deepEqual(seen.map((r) => [r.summary, r.ok]), [['Asked the owner to finish something', true]]);
  });

  it('a revoked agent\'s request goes with it', async () => {
    const { who, id } = await agent();
    await call(who, 'POST', '/v1/ui/requests', { card: 'github', why: 'x' });
    assert.equal((await call(owner(), 'GET', '/v1/ui/requests')).body.length, 1);
    await agents.revoke(id);
    assert.deepEqual((await call(owner(), 'GET', '/v1/ui/requests')).body, []);
  });

  it('ui.cards says which to ask for and which to do; MCP has the same tools', async () => {
    const { who } = await agent();
    const cards = (await call(who, 'GET', '/v1/ui/cards')).body as { card: string; show?: boolean; use?: string[] }[];
    assert.equal(cards.find((c) => c.card === 'github')!.show, true);
    assert.deepEqual(cards.find((c) => c.card === 'snapshots')!.use, ['snapshots.defaults.set']);
    const r = await call(who, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ui_show', arguments: { card: 'github', why: 'x' } } });
    assert.equal(r.body.result.structuredContent.state, 'waiting');
  });
});
