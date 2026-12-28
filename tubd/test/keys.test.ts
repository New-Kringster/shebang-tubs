// Shared keys: kept once on the instance, handed to every tub whose tub.yaml
// needs them, replaced everywhere at once, never shown again.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parseEnv } from '../src/env.ts';
import { SharedKeys } from '../src/keys.ts';
import { parseMeta } from '../src/meta.ts';
import { TubStore } from '../src/store.ts';

const KEY = 'sk-test-0123456789';

describe('shared keys file', () => {
  let dir: string;
  before(async () => void (dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-keys-'))));
  after(() => rm(dir, { recursive: true, force: true }));

  it('keeps keys privately and lists them without values', async () => {
    const keys = new SharedKeys(dir);
    const r = await keys.set('OPENAI_API_KEY', KEY, { about: 'OpenAI', by: 'agent' });
    assert.equal(r.replaced, false);
    assert.equal((await stat(path.join(dir, 'keys.json'))).mode & 0o777, 0o600);
    const list = await new SharedKeys(dir).list();
    assert.equal(list.length, 1);
    assert.deepEqual({ ...list[0], setAt: 'x' }, { key: 'OPENAI_API_KEY', about: 'OpenAI', length: KEY.length, setAt: 'x', setBy: 'agent' });
    assert.ok(!JSON.stringify(list).includes(KEY));
    assert.equal((await keys.set('OPENAI_API_KEY', 'sk-other')).replaced, true);
    await assert.rejects(keys.set('OPENAI_API_KEY', 'sk-third', { create: true }), /already/);
    assert.equal((await keys.values()).get('OPENAI_API_KEY'), 'sk-other', 'left as it was');
    assert.equal((await keys.list())[0]!.about, 'OpenAI', 'about stays when left out');
    assert.equal((await keys.set('OPENAI_API_KEY', 'sk-other', { about: null })).about, undefined);
  });

  it('refuses a bad name, an empty value or one with a line break, and an unknown key', async () => {
    const keys = new SharedKeys(dir);
    await assert.rejects(keys.set('1BAD', 'x'), /not a variable name/);
    await assert.rejects(keys.set('GOOD', ''), /not empty/);
    await assert.rejects(keys.set('GOOD', 'a\nB=c'), /line break/);
    await assert.rejects(keys.remove('NOPE'), /no shared key/);
  });
});

describe('shared keys on a store', () => {
  let dir: string;
  let store: TubStore;
  const tubDir = (t: string) => path.join(dir, 'tubs', t);
  const envOf = async (t: string) => parseEnv(await readFile(path.join(tubDir(t), '.env'), 'utf8').catch(() => ''));

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-keys-store-'));
    store = new TubStore({ dir, hostAddress: 'localhost', portRange: [20000, 20999], keys: new SharedKeys(path.join(dir, '.tubd')) });
    await store.init();
    const tubs: Record<string, [string, string]> = {
      // needs the key, has no value
      notes: ['needs: [OPENAI_API_KEY, {key: STRIPE_KEY, about: Stripe secret key}]', 'OTHER=1\n'],
      // needs it, has its own
      own: ['needs: [OPENAI_API_KEY]', 'OPENAI_API_KEY=sk-own\n'],
      // does not need it
      plain: ['', 'A=1\n'],
    };
    const state: Record<string, unknown> = {};
    for (const [t, [needs, env]] of Object.entries(tubs)) {
      await mkdir(tubDir(t), { recursive: true });
      await writeFile(path.join(tubDir(t), 'tub.yaml'), `name: ${t}\n${needs}\n`);
      await writeFile(path.join(tubDir(t), 'compose.yaml'), 'services:\n  app:\n    image: nginx\n');
      await writeFile(path.join(tubDir(t), '.env'), env);
      state[t] = { fixedPorts: [], createdAt: '2026-12-12T00:00:00Z' };
    }
    await writeFile(path.join(store.stateDir, 'state.json'), JSON.stringify({ tubs: state }));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('names the keys tubs need that nobody has', async () => {
    const r = await store.sharedKeys();
    assert.deepEqual(r.keys, []);
    assert.deepEqual(r.wanted, [{ key: 'OPENAI_API_KEY', tubs: ['notes'] }, { key: 'STRIPE_KEY', tubs: ['notes'], about: 'Stripe secret key' }]);
  });

  it('hands a new key to the tubs that need it and have none, and no others', async () => {
    const r = await store.setSharedKey('OPENAI_API_KEY', KEY, { about: 'OpenAI' });
    assert.deepEqual(r.tubs, [{ name: 'notes', applied: false }]);
    assert.ok(!JSON.stringify(r).includes(KEY));
    assert.equal((await envOf('notes')).get('OPENAI_API_KEY'), KEY);
    assert.equal((await envOf('notes')).get('OTHER'), '1');
    assert.equal((await envOf('own')).get('OPENAI_API_KEY'), 'sk-own');
    assert.equal((await envOf('plain')).has('OPENAI_API_KEY'), false);
    const view = await store.env('notes');
    assert.equal(view.vars.find((v) => v.key === 'OPENAI_API_KEY')!.shared, true);
    assert.equal((await store.env('own')).vars.find((v) => v.key === 'OPENAI_API_KEY')!.shared, undefined);
    const all = await store.sharedKeys();
    assert.deepEqual(all.keys.map((k) => [k.key, k.tubs]), [['OPENAI_API_KEY', ['notes']]]);
    assert.deepEqual(all.wanted.map((w) => w.key), ['STRIPE_KEY']);
  });

  it('replaces it where the old value is, leaving a tub\'s own value alone', async () => {
    const r = await store.setSharedKey('OPENAI_API_KEY', 'sk-new');
    assert.deepEqual(r.tubs.map((t) => t.name), ['notes']);
    assert.equal(r.replaced, true);
    assert.equal((await envOf('notes')).get('OPENAI_API_KEY'), 'sk-new');
    assert.equal((await envOf('own')).get('OPENAI_API_KEY'), 'sk-own');
  });

  it('fills a deploying tub\'s .env from the shared keys', async () => {
    const staging = path.join(dir, 'staging');
    await mkdir(staging, { recursive: true });
    await writeFile(path.join(staging, '.env'), 'X=1\n');
    const fill = (rec: { outside?: true }) => (store as unknown as { fillSharedKeys(d: string, m: ReturnType<typeof parseMeta>, r: object): Promise<string[]> }).fillSharedKeys(staging, parseMeta('name: fresh\nneeds: [OPENAI_API_KEY, STRIPE_KEY]'), rec);
    assert.deepEqual(await fill({ outside: true }), [], 'somebody else\'s app only names it');
    assert.equal(parseEnv(await readFile(path.join(staging, '.env'), 'utf8')).get('OPENAI_API_KEY'), undefined);
    assert.deepEqual(await fill({}), ['OPENAI_API_KEY']);
    const env = parseEnv(await readFile(path.join(staging, '.env'), 'utf8'));
    assert.equal(env.get('OPENAI_API_KEY'), 'sk-new');
    assert.equal(env.get('X'), '1');
  });

  it('forgets a key, saying which tubs keep their copy', async () => {
    assert.deepEqual(await store.removeSharedKey('OPENAI_API_KEY'), { removed: 'OPENAI_API_KEY', keptBy: ['notes'] });
    assert.equal((await envOf('notes')).get('OPENAI_API_KEY'), 'sk-new');
    assert.deepEqual((await store.sharedKeys()).keys, []);
  });
});
