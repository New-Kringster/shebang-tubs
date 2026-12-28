// What an app asks its owner on first launch: how tub.yaml says it, what is
// still open, who may answer, and whose keys it may have. The first start
// itself is in setup-docker.ts.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentKeys } from '../src/agents.ts';
import { createHandler, type HandlerDeps } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { parseEnv } from '../src/env.ts';
import { InstanceSettings } from '../src/instance.ts';
import { SharedKeys } from '../src/keys.ts';
import { parseMeta } from '../src/meta.ts';
import { buildsWith, openSteps, readAnswer, setupOf, type SetupStep } from '../src/setup.ts';
import { TubStore, type DeployResult } from '../src/store.ts';
import { WebAssets } from '../src/web.ts';

const SHOP = `name: shop
public: { service: app, port: 80 }
setup:
  - { type: choice, key: PLAN, title: How should people pay?, options: [{ value: once, label: Once }, { value: monthly, label: Every month }], required: true }
  - { type: text, key: SHOP_NAME, title: What is it called? }
  - { type: secret, key: STRIPE_SECRET_KEY, title: Your Stripe key, url: "https://dashboard.stripe.com/apikeys", required: true }
  - { type: todo, title: Turn on payouts }
  - { type: card, card: tub-addresses }
needs: [STRIPE_SECRET_KEY, SMTP_HOST, { key: SMTP_PASSWORD, about: from your mail provider }]
`;
const steps = (yaml: string) => setupOf(parseMeta(`name: app\npublic: { service: app, port: 80 }\n${yaml}`));
/** A to-do is named by its words; here it is just 'todo'. */
const TODO = setupOf(parseMeta(SHOP)).find((s) => s.type === 'todo')!.id;
const brief = (id: string) => (id === TODO ? 'todo' : id);
const open = (env: string, seen: string[] = [], card = false) => openSteps(setupOf(parseMeta(SHOP)), parseEnv(env), seen.map((s) => (s === 'todo' ? TODO : s)), () => card).map((s) => brief(s.id));

describe('setup in tub.yaml', () => {
  it('reads each kind, and asks for the rest of needs last', () => {
    const all = setupOf(parseMeta(SHOP));
    assert.deepEqual(all.map((s) => [brief(s.id), s.type, !!s.required]), [
      ['PLAN', 'choice', true], ['SHOP_NAME', 'text', false], ['STRIPE_SECRET_KEY', 'secret', true], ['todo', 'todo', false], ['card-tub-addresses', 'card', false], ['values', 'values', false],
    ]);
    assert.deepEqual((all[5] as Extract<SetupStep, { type: 'values' }>).fields, [{ key: 'SMTP_HOST' }, { key: 'SMTP_PASSWORD', about: 'from your mail provider', hidden: true }]);
  });

  it('takes an app with only needs, and one with nothing to ask', () => {
    const [only] = steps('needs: [{ key: API_KEY, required: true }]');
    assert.deepEqual(only, { id: 'values', type: 'values', title: 'Settings', fields: [{ key: 'API_KEY', required: true, hidden: true }], required: true });
    assert.deepEqual(steps(''), []);
    assert.deepEqual(steps('setup: []'), []);
  });

  it('reads yaml\'s own true and 25 as the values they look like', () => {
    const [s] = steps('setup: [{ type: choice, key: SIGNUPS, title: Let people join?, options: [{ value: true, label: "Yes" }, { value: false, label: "No" }] }, { type: choice, key: SIZE, title: How many?, options: [25, 50] }]');
    assert.deepEqual((s as Extract<SetupStep, { type: 'choice' }>).options.map((o) => o.id), ['true', 'false']);
  });

  it('refuses a mistake at deploy, by name', () => {
    const bad: [string, RegExp][] = [
      ['setup: hello', /tub\.yaml setup must be a list/],
      ['setup: [{ type: html, title: x }]', /must be choice, text, secret, todo or card/],
      ['setup: [{ type: text, key: API_KEY, title: x }]', /Use secret instead of text/],
      ['setup: [{ type: text, key: A, title: x }, { type: secret, key: A }]', /asks for A twice/],
      ['setup: [{ type: card, card: account }]', /must be one of github, services, tub-addresses/],
      ['setup: [{ type: secret, key: K, url: "http://example.com" }]', /https/],
      ['setup: [{ type: todo, title: x, html: y }]', /no field html/],
      ['setup: [{ type: todo, title: x, required: maybe }]', /true or false/],
      [`setup: [${Array(13).fill('{ type: todo, title: x }').join(', ')}]`, /at most 12/],
      ['setup: [{ type: choice, key: A, title: x, many: true, options: ["a,b", c] }]', /comma/],
    ];
    for (const [yaml, why] of bad) assert.throws(() => steps(yaml), why, yaml);
    assert.throws(() => parseMeta('name: app\nsetup: [{ type: card, card: tub-addresses }]'), /no public service/);
  });

  it('asks only for what is missing', () => {
    assert.deepEqual(open(''), ['PLAN', 'SHOP_NAME', 'STRIPE_SECRET_KEY', 'todo', 'card-tub-addresses', 'values']);
    assert.deepEqual(open('PLAN=once\nSTRIPE_SECRET_KEY=\nSMTP_HOST=mail\n', ['SHOP_NAME', 'todo'], true), ['STRIPE_SECRET_KEY', 'values']);
    assert.deepEqual(open('PLAN=once\nSTRIPE_SECRET_KEY=sk\n', ['SHOP_NAME', 'todo', 'values'], true), []);
  });

  it('takes "required" from either place, and seen only for what may be missing', () => {
    const both = steps('setup: [{ type: secret, key: API_KEY }]\nneeds: [{ key: API_KEY, required: true }]');
    assert.deepEqual(both.map((s) => [s.id, s.required]), [['API_KEY', true]]);
    // Answered, then its value went: it is asked again.
    assert.deepEqual(openSteps(both, parseEnv(''), ['API_KEY'], () => false).map((s) => s.id), ['API_KEY']);
    assert.deepEqual(open('', ['SHOP_NAME']).includes('SHOP_NAME'), false);
    // Another version's to-do is another to-do.
    const [a, b] = ['Turn on payouts', 'Verify your bank'].map((t) => steps(`setup: [{ type: todo, title: ${t}, required: true }]`));
    assert.equal(openSteps(a!, parseEnv(''), [a![0]!.id], () => false).length, 0);
    assert.equal(openSteps(b!, parseEnv(''), [a![0]!.id], () => false).length, 1);
  });

  it('knows which answers go into an image', () => {
    const file = (build: unknown) => [{ services: { app: { build, environment: { NAME: '${NAME}' } }, db: null } }];
    assert.equal(buildsWith(file({ context: '.', args: { WHO: '${WHO:?}' } }), ['NAME', 'WHO']), true);
    assert.equal(buildsWith(file({ context: '.', args: ['WHO'] }), ['WHO']), true, 'Compose fills one that has no value');
    assert.equal(buildsWith(file({ context: '.', args: { WHO: null } }), ['WHO']), true);
    assert.equal(buildsWith([null, ...file('./$DIR')], ['DIR']), true);
    assert.equal(buildsWith(file({ context: '.', args: ['WHOLE', 'A=${WHOLE}'] }), ['WHO', 'NAME']), false);
  });

  it('types a connection string out of sight, and an address in the open', () => {
    for (const k of ['DATABASE_URL', 'REDIS_URL', 'SESSION', 'MONGO_URI']) assert.throws(() => steps(`setup: [{ type: text, key: ${k}, title: x }]`), /looks like a secret/, k);
    for (const k of ['SITE_URL', 'ADMIN_EMAIL', 'SMTP_HOST', 'TIMEZONE']) assert.equal(steps(`setup: [{ type: text, key: ${k}, title: x }]`).length, 1, k);
  });

  it('takes only answers to what was asked', () => {
    const [plan, name, , , , values] = setupOf(parseMeta(SHOP));
    assert.deepEqual(readAnswer(plan!, 'monthly'), { PLAN: 'monthly' });
    assert.throws(() => readAnswer(plan!, 'free'), /from the options/);
    assert.throws(() => readAnswer(name!, ' '), /empty/);
    assert.throws(() => readAnswer(name!, 'a\nSTRIPE_SECRET_KEY=x'), /line break/);
    assert.deepEqual(readAnswer(values!, { SMTP_HOST: 'mail', SMTP_PASSWORD: '' }), { SMTP_HOST: 'mail' });
    assert.throws(() => readAnswer(values!, { PATH: '/tmp' }), /doesn't ask for PATH/);
  });
});

describe('answering, over HTTP', () => {
  let dir: string, base: string, cookie = '', store: TubStore, agents: AgentKeys, server: http.Server;
  let seen: string[] = [];
  const tub = (t: string) => path.join(dir, 'tubs', t);
  const env = async (t: string) => Object.fromEntries(parseEnv(await readFile(path.join(tub(t), '.env'), 'utf8')));
  const call = async (who: Record<string, string>, method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, { method, headers: { ...who, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  const owner = () => ({ cookie, 'x-tubd-csrf': '1' });
  const answer = (body: object, who = owner(), t = 'shop') => call(who, 'PUT', `/v1/tubs/${t}/setup`, body);
  const list = async () => (await call(owner(), 'GET', '/v1/ui/requests')).body as { id: string; tub?: string; steps: { id: string; fields?: unknown[] }[]; saved: string[]; quiet?: boolean; later?: boolean }[];

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-setup-'));
    const keys = new SharedKeys(path.join(dir, '.tubd'));
    store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], keys });
    await store.init();
    await keys.set('STRIPE_SECRET_KEY', 'sk-the-owners');
    const auth = new Auth(dir);
    await auth.init();
    agents = new AgentKeys(dir);
    const settings = new InstanceSettings(dir);
    await settings.init();
    server = http.createServer(createHandler({
      activity: { add: async (r: { summary: string }) => { seen.push(r.summary); return r; }, since: () => [] },
      store, auth, agents, settings, web: await WebAssets.load(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web')), downloads: new Downloads(),
      instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] }, onboarding: { done: true, finish: async () => undefined },
    } as unknown as HandlerDeps));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tubd-csrf': '1' }, body: JSON.stringify({ username: 'sam', password: 'owner password 1' }) });
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  });
  after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  beforeEach(async () => {
    seen = [];
    const state: Record<string, unknown> = {};
    for (const [t, rec] of Object.entries({ shop: { outside: true, setup: { hold: true, seen: [], at: '2026-12-28T00:00:00Z' } }, mine: {}, theirs: { outside: true } })) {
      await mkdir(tub(t), { recursive: true });
      await writeFile(path.join(tub(t), 'tub.yaml'), t === 'shop' ? SHOP : `name: ${t}\nneeds: [STRIPE_SECRET_KEY, NEW_KEY]\n`);
      await writeFile(path.join(tub(t), 'compose.yaml'), 'services:\n  app:\n    image: busybox\n');
      await writeFile(path.join(tub(t), '.env'), '');
      state[t] = { fixedPorts: [], createdAt: '2026-12-28T00:00:00Z', ...rec };
    }
    await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify({ tubs: state }));
  });

  it('is in the dashboard\'s list, and each answer is saved as it is given', async () => {
    const [r] = await list();
    assert.equal(r!.id, 'setup-shop');
    assert.deepEqual(r!.saved, ['STRIPE_SECRET_KEY'], 'it says the owner has one, not what it is');
    assert.ok(!JSON.stringify(r).includes('sk-the-owners'));
    assert.deepEqual((await answer({ step: 'PLAN', state: 'done', answer: 'monthly' })).body, { state: 'open' });
    assert.deepEqual(await env('shop'), { PLAN: 'monthly' });
    assert.ok(!(await list())[0]!.steps.some((s) => s.id === 'PLAN'));
    // Another window that never saw it: the first answer stays.
    assert.equal((await answer({ step: 'PLAN', state: 'done', answer: 'once' })).status, 200);
    assert.equal((await env('shop')).PLAN, 'monthly');
    assert.deepEqual(seen, [], 'setting one app up is one line in the activity, once it is done');
  });

  it('a shared key goes to somebody else\'s app only when the owner says so', async () => {
    assert.equal((await answer({ step: 'STRIPE_SECRET_KEY', state: 'done', saved: ['STRIPE_SECRET_KEY'] })).status, 200);
    assert.equal((await env('shop')).STRIPE_SECRET_KEY, 'sk-the-owners');
    // Kept later, a key goes to the owner's own apps and not to the others.
    await store.setSharedKey('NEW_KEY', 'v');
    assert.equal((await env('mine')).NEW_KEY, 'v');
    assert.equal((await env('theirs')).NEW_KEY, undefined);
    await store.removeSharedKey('NEW_KEY');
    assert.deepEqual((await store.sharedKeys()).wanted.map((w) => w.tubs), [], 'nor is the owner told to add one for them');
  });

  it('refuses a skip of what the app needs, a wrong answer and a step it does not have', async () => {
    assert.match((await answer({ step: 'PLAN', state: 'skipped' })).body.error, /required/);
    assert.equal((await answer({ step: 'PLAN', state: 'done', answer: 'free' })).status, 400);
    assert.equal((await answer({ step: 'values', state: 'done', answer: { PATH: 'x' } })).status, 400);
    assert.equal((await answer({ step: 'STRIPE_SECRET_KEY', state: 'done', saved: ['OTHER'] })).status, 400);
    assert.deepEqual(await env('shop'), {});
    assert.equal((await answer({ step: 'nope', state: 'done', answer: 'x' })).body.state, 'open');
  });

  it('is the owner\'s to answer, and an agent reads what is left', async () => {
    const { code } = await agents.connectCode();
    const who = { authorization: `Bearer ${(await agents.signIn(code, 'claude', { groups: ['apps'], secrets: true }))!.key}` };
    assert.equal((await answer({ step: 'PLAN', state: 'done', answer: 'once' }, who as never)).status, 403);
    const left = (await call(who, 'GET', '/v1/tubs/shop/setup')).body;
    assert.equal(left.hold, true);
    assert.match(left.link, /#\/ask\/setup-shop$/);
    assert.deepEqual(left.steps[0], { type: 'choice', title: 'How should people pay?', keys: ['PLAN'], required: true });
    assert.match((await call(who, 'POST', '/v1/tubs/shop/start')).body.error, /needs these before it can start: PLAN, STRIPE_SECRET_KEY/);
    await store.setEnvKeys('shop', { PLAN: 'once' }, { by: 'agent' });
    assert.deepEqual((await call(who, 'GET', '/v1/tubs/shop/setup')).body.steps[0].keys, ['SHOP_NAME']);
  });

  it('waiting for its owner is not a failure to revert', async () => {
    const r = await store.settle('shop', { name: 'shop', created: false } as DeployResult, { wait: true, onFailure: 'revert' });
    assert.equal(r.health?.state, 'setup');
    assert.equal(r.reverted, undefined);
  });

  it('writes an answer so Compose reads what was typed, and only once', async () => {
    await writeFile(path.join(tub('shop'), '.env'), 'SHOP_NAME=\nA=1\nSHOP_NAME=\n');
    assert.equal((await answer({ step: 'SHOP_NAME', state: 'done', answer: 'North #2 $HOME' })).status, 200);
    assert.deepEqual(await env('shop'), { SHOP_NAME: 'North #2 $HOME', A: '1' });
  });

  it('a new shared key replaces the old one only where the owner gave it', async () => {
    await writeFile(path.join(tub('theirs'), '.env'), 'STRIPE_SECRET_KEY=sk-the-owners\n');
    await answer({ step: 'STRIPE_SECRET_KEY', state: 'done', saved: ['STRIPE_SECRET_KEY'] });
    await store.setSharedKey('STRIPE_SECRET_KEY', 'sk-new');
    assert.equal((await env('shop')).STRIPE_SECRET_KEY, 'sk-new');
    assert.equal((await env('theirs')).STRIPE_SECRET_KEY, 'sk-the-owners', 'it had the same value, but nobody said it may follow');
    await store.setSharedKey('STRIPE_SECRET_KEY', 'sk-the-owners');
  });

  it('stays off while its tub.yaml can\'t be read', async () => {
    await writeFile(path.join(tub('shop'), 'tub.yaml'), 'name: [broken');
    await assert.rejects(store.start('shop'), /tub\.yaml can't be read/);
    await store.setEnvKeys('shop', { A: 'b' }, { apply: true });
    assert.deepEqual(await list(), []);
    assert.equal(JSON.parse(await readFile(path.join(store.stateDir, 'state.json'), 'utf8')).tubs.shop.setup.hold, true);
  });

  it('what a restart cut off after the last answer is carried on, once', async () => {
    const file = path.join(store.stateDir, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    state.tubs.mine.setup = { seen: ['values'], at: '2026-12-28T00:00:00Z', go: 'start' };
    await writeFile(file, JSON.stringify(state));
    assert.equal((await store.get('mine')).setup, undefined, 'nothing is left to ask');
    let starts = 0;
    const inside = store as unknown as { launch(name: string): Promise<void> };
    const real = inside.launch;
    inside.launch = async () => {
      starts++;
      const now = JSON.parse(await readFile(file, 'utf8'));
      delete now.tubs.mine.setup;
      await writeFile(file, JSON.stringify(now));
    };
    try {
      await Promise.all([store.settleSetups(), store.settleSetups()]);
      for (let i = 0; i < 100 && JSON.parse(await readFile(file, 'utf8')).tubs.mine.setup; i++) await new Promise((r) => setTimeout(r, 20));
    } finally {
      inside.launch = real;
    }
    assert.equal(starts, 1);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).tubs.mine.setup, undefined);
  });

  it('says why it did not start, tries again when asked to, and not by itself', async () => {
    const file = path.join(store.stateDir, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    state.tubs.shop.setup = { seen: [], at: '2026-12-28T00:00:00Z', hold: true, go: 'start', failed: 'the build failed' };
    await writeFile(file, JSON.stringify(state));
    assert.deepEqual((await store.get('shop')).setup, { hold: true, failed: 'the build failed' });
    assert.deepEqual(await list(), [], 'there is nothing left to ask');
    const waited = await store.waitHealthy('shop', { timeoutMs: 1000 });
    assert.deepEqual([waited.state, /the build failed/.test(waited.reason ?? '')], ['failed', true]);
    let starts = 0;
    const inside = store as unknown as { launch(name: string): Promise<void> };
    const real = inside.launch;
    inside.launch = async () => { starts++; };
    try {
      await store.settleSetups();
      assert.equal(starts, 0);
      await writeFile(path.join(tub('shop'), '.env'), 'PLAN=once\nSTRIPE_SECRET_KEY=k\n');
      await store.start('shop');
      assert.equal(starts, 1);
      await store.setEnvKeys('shop', { PLAN: 'monthly' }, { apply: true, by: 'agent' });
      for (let i = 0; i < 100 && starts < 2; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(starts, 2, 'a value that was put right starts it too');
    } finally {
      inside.launch = real;
    }
  });

  it('an update by somebody else asks for the shared key the owner\'s version had', async () => {
    const file = path.join(store.stateDir, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    state.tubs.mine.setup = { seen: [], at: '2026-12-28T00:00:00Z', update: steps('needs: [{ key: STRIPE_SECRET_KEY, required: true }]'), withheld: ['STRIPE_SECRET_KEY'] };
    await writeFile(file, JSON.stringify(state));
    await writeFile(path.join(tub('mine'), '.env'), 'STRIPE_SECRET_KEY=sk-the-owners\n');
    assert.deepEqual(await store.settleSetups(), [], 'having it is not the owner saying so');
    // Its new value, or an agent passing it on, is not that either.
    await store.setSharedKey('STRIPE_SECRET_KEY', 'sk-next', { by: 'owner' });
    await store.setEnvKeys('mine', { STRIPE_SECRET_KEY: 'sk-next' }, { by: 'agent' });
    await store.setSharedKey('STRIPE_SECRET_KEY', 'sk-the-owners', { by: 'owner' });
    assert.deepEqual(await store.settleSetups(), []);
    assert.deepEqual((await list()).find((r) => r.tub === 'mine')!.saved, ['STRIPE_SECRET_KEY']);
    assert.equal((await answer({ step: 'values', state: 'done', answer: {}, saved: ['STRIPE_SECRET_KEY'] }, owner(), 'mine')).body.state, 'done');
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).tubs.mine.granted, ['STRIPE_SECRET_KEY']);
  });

  it('an app from before tubd kept whose it is gets no new shared key, and keeps those it has', async () => {
    const file = path.join(store.stateDir, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    state.tubs.mine.source = { repo: 'braven/mine', url: 'x', branch: 'main', dir: '' };
    state.tubs.theirs = { ...state.tubs.theirs, outside: undefined, preview: { of: 'mine', pr: 3, sha: 'a', title: 't', url: 'u', fork: true } };
    await writeFile(file, JSON.stringify(state));
    for (const t of ['mine', 'theirs']) await writeFile(path.join(tub(t), '.env'), 'STRIPE_SECRET_KEY=sk-the-owners\n');
    await store.setSharedKey('NEW_KEY', 'v');
    for (const t of ['mine', 'theirs']) assert.equal((await env(t)).NEW_KEY, undefined, t);
    await store.settleTrust();
    const after = JSON.parse(await readFile(file, 'utf8')).tubs;
    assert.deepEqual([after.theirs.outside, after.theirs.granted], [true, ['STRIPE_SECRET_KEY']]);
    assert.equal(after.mine.outside, undefined, 'GitHub is not connected: it is asked later');
    await store.clearSource('mine');
    const mine = JSON.parse(await readFile(file, 'utf8')).tubs.mine;
    assert.equal(mine.outside, true, 'what said whose it is goes, so it is settled first');
    assert.deepEqual(mine.guessed, ['STRIPE_SECRET_KEY'], 'which is not the owner giving it the key');
    await store.removeSharedKey('NEW_KEY');
  });

  it('put aside it stays, and stops opening by itself', async () => {
    assert.equal((await answer({ state: 'later' })).status, 200);
    assert.equal((await list())[0]!.later, true);
    assert.equal((await store.get('shop')).setup?.hold, true);
  });

  it('ends by itself, once, when what it asked for was done elsewhere', async () => {
    const file = path.join(store.stateDir, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(path.join(tub('mine'), 'tub.yaml'), 'name: mine\npublic: { service: app, port: 80 }\nsetup: [{ type: card, card: tub-addresses, required: true }]\n');
    await writeFile(path.join(tub('theirs'), 'tub.yaml'), 'name: [broken');
    for (const t of ['mine', 'theirs']) state.tubs[t].setup = { seen: [], at: '2026-12-28T00:00:00Z' };
    await writeFile(file, JSON.stringify(state));
    assert.deepEqual(await store.settleSetups(), [], 'one waits for its address, the other can\'t be read');
    state.tubs.mine.domain = 'mine.example.com';
    await writeFile(file, JSON.stringify(state));
    assert.deepEqual((await Promise.all([store.settleSetups(), store.settleSetups()])).flat(), ['mine']);
    assert.equal((await store.get('mine')).setup, undefined);
    assert.ok(JSON.parse(await readFile(file, 'utf8')).tubs.theirs.setup);
  });

  it('for an update, the last answer ends it and is one line in the activity', async () => {
    const file = path.join(store.stateDir, 'state.json');
    const state = JSON.parse(await readFile(file, 'utf8'));
    state.tubs.mine.setup = { seen: [], at: '2026-12-28T00:00:00Z', update: steps('needs: [{ key: API_KEY, required: true }]') };
    await writeFile(file, JSON.stringify(state));
    assert.equal((await list()).find((r) => r.tub === 'mine')!.steps.length, 1);
    assert.deepEqual((await answer({ step: 'values', state: 'done', answer: { API_KEY: 'k' } }, owner(), 'mine')).body, { state: 'done', starts: false, updates: false });
    assert.equal((await env('mine')).API_KEY, 'k');
    assert.deepEqual(seen, ['Set up mine']);
    assert.equal((await store.get('mine')).setup, undefined);
  });
});
