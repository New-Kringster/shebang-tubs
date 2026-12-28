// Which app calls the shebang account's suite API, and what is recorded, against
// a stand-in for that API. A deploy here is only its suite part: what comes
// before it (tub.yaml, the client, who owns the app) is in providers.test.ts.
import assert from 'node:assert/strict';
import os from 'node:os';
import { after, before, describe, it, mock } from 'node:test';
import { Providers } from '../src/providers.ts';
import { ownerKnown, syncSuites, type SuiteTub } from '../src/suites.ts';
import { fakeAuthApis } from './fakes.ts';

const OFF = 'Suite "Post" is off. Its owner turned it off at auth.shebang.pro/account.';
const DIFFERENT = 'All tubs in suite "Post" must have the same owner. If another shebang account owns one of their apps, that account must first release it at auth.shebang.pro/account. Then deploy each tub again with Shebang services connected in Settings.';
const ELSEWHERE = 'Suite "Post" can\'t take a tub whose app is in another suite. Take it out of that suite first.';
const UNKNOWN = (tub: string) => `The shebang account no longer knows the sign-in for ${tub}, so nobody can sign in. Remove auth from tub.yaml and deploy, then put it back and deploy again. People may then get new IDs in ${tub}.`;
const LEFT = (tub: string) => `Left "${tub}" in suite "By hand" because it was set up outside Tubs. Its owner can turn it off at auth.shebang.pro/account.`;
const FAILED = 'Couldn\'t update suite "Post". The next deploy will try again.';

const setup = () => {
  const api = fakeAuthApis();
  api.s.owner = null; // nobody owns an app until a deploy records it
  const account = new Providers(os.tmpdir(), { fetch: api.fetchFn });
  const tubs = new Map<string, SuiteTub & { client: { id: string; secret: string }; id: string }>();
  const appOf = (client: string) => api.s.appOf.get(client) ?? client;
  const rec = (name: string) => tubs.get(name)!.rec;
  const id = (name: string) => tubs.get(name)!.id;
  const register = () => {
    const n = ++api.s.seq;
    api.s.sherlockClients.push({ client_id: `sh-${n}`, client_secret: `secret-${n}`, redirect_uris: [], token_endpoint_auth_method: 'client_secret_post' });
    return { id: `sh-${n}`, secret: `secret-${n}` };
  };
  const sync = async (name: string, recordedNow = false) => {
    const from = api.s.suiteCalls.length;
    const some = [...tubs.values()].filter((t) => t.wants !== undefined || t.rec.suite).map((t) => ({ ...t }));
    const { notes } = await syncSuites(name, some, account, { connected: true, recordedNow });
    return { notes, calls: api.s.suiteCalls.slice(from).filter((c) => c.method !== 'GET') };
  };
  /** Deploys a tub that wants this suite. Its new client `joins` its app, or it starts a `new app`. A new tub can be a copy of another, with a client of the same app. */
  const deploy = async (name: string, wants?: string, fresh?: 'joins' | 'new app' | { copyOf: string }) => {
    let t = tubs.get(name);
    if (!t || fresh) {
      const client = register();
      if (t && fresh === 'joins') api.s.appOf.set(client.id, appOf(t.id));
      if (typeof fresh === 'object') api.s.appOf.set(client.id, appOf(id(fresh.copyOf)));
      const auth = { provider: 'sherlock' as const, redirects: [], client: client.id };
      const kept: SuiteTub['rec'] = t && fresh === 'joins' ? { ...t.rec, auth: { ...t.rec.auth!, client: client.id, ...(t.rec.auth!.owner ? { ownerOf: client.id } : {}) } } : { auth };
      tubs.set(name, (t = { name, rec: kept, client, id: client.id }));
    }
    t.wants = wants;
    // As TubStore.recordOwner does it.
    let recordedNow = false;
    if (!ownerKnown(t.rec.auth)) {
      const said = api.claim(t.id);
      if (typeof said === 'string') [t.rec.auth!.owner, t.rec.auth!.ownerOf, recordedNow] = [said === 'ok' ? 'recorded' : 'owned', t.id, true];
    }
    return sync(name, recordedNow);
  };
  const remove = (name: string) => (tubs.delete(name), sync(name));
  const changes = () => api.s.suiteCalls.filter((c) => c.method !== 'GET');
  /** The suites at the account server, by tub name. */
  const suites = () => {
    const tubOf = (app: string) => [...tubs.values()].filter((t) => appOf(t.id) === app).map((t) => t.name).join('+') || app;
    return Object.fromEntries(api.s.suites.map((x) => [x.name + (x.on ? '' : ' (off)'), [...x.apps].map(tubOf).sort()]));
  };
  return { api, tubs, appOf, rec, id, deploy, remove, sync, changes, suites };
};
/** Each of these deployed into Post. */
const withPost = async (...names: string[]) => {
  const t = setup();
  for (const n of names) await t.deploy(n, 'Post');
  t.api.s.suiteCalls.length = 0;
  return t;
};

describe('app suites: who calls', () => {
  let log: ReturnType<typeof mock.method>;
  before(() => void (log = mock.method(console, 'error', () => {})));
  after(() => log.mock.restore());

  it('two tubs with one suite name: one PUT names both, and an unchanged suite makes no call', async () => {
    const t = setup();
    await t.deploy('app', 'Post');
    const { calls, notes } = await t.deploy('bee', 'Post');
    assert.deepEqual(calls, [{ method: 'PUT', client: t.id('app'), name: 'Post', apps: [t.id('bee')] }], 'as the one already in it');
    assert.deepEqual(notes, []);
    assert.deepEqual(t.suites(), { Post: ['app', 'bee'] });
    for (const n of ['app', 'bee', 'app']) assert.deepEqual(await t.deploy(n, 'Post'), { notes: [], calls: [] });
    const asked = t.api.s.suiteCalls.length;
    await t.deploy('app', 'Post');
    assert.equal(t.api.s.suiteCalls.length, asked, 'not even a look');
  });

  it('two tubs that name it before either call make it with one PUT', async () => {
    const t = setup();
    t.api.s.suite = 'unsupported'; // both were deployed before the account server had suites
    await t.deploy('app', 'Post');
    assert.deepEqual((await t.deploy('bee', 'Post')).notes, []);
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('app', 'Post')).calls.map((c) => [c.client, c.apps]), [[t.id('app'), [t.id('bee')]]]);
    assert.deepEqual((await t.deploy('bee', 'Post')).calls, []);
  });

  it('removing suite from one updates the list as one that stays; from the last, turns it off', async () => {
    const t = await withPost('app', 'bee', 'cat');
    assert.deepEqual((await t.deploy('app')).calls, [{ method: 'PUT', client: t.id('bee'), name: 'Post', apps: [t.id('cat')] }]);
    assert.deepEqual(t.suites(), { Post: ['bee', 'cat'] });
    assert.deepEqual((await t.deploy('bee')).calls, [{ method: 'PUT', client: t.id('cat'), name: 'Post', apps: [] }]);
    assert.deepEqual((await t.deploy('cat')).calls, [{ method: 'DELETE', client: t.id('cat') }]);
    assert.deepEqual(t.suites(), { 'Post (off)': ['cat'] });
    for (const n of ['app', 'bee', 'cat']) assert.deepEqual((await t.deploy(n)).calls, [], 'done, so nothing more');
    await t.deploy('cat', 'Post');
    assert.deepEqual(t.suites(), { Post: ['cat'] }, 'and it can come back');
  });

  it('moving to another suite: out of the old one first, then in, each as a tub that is already there', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('cat', 'Mail');
    await t.deploy('dog', 'Mail');
    const { calls, notes } = await t.deploy('app', 'Mail');
    assert.deepEqual(calls, [
      { method: 'PUT', client: t.id('bee'), name: 'Post', apps: [] },
      { method: 'PUT', client: t.id('cat'), name: 'Mail', apps: [t.id('app'), t.id('dog')].sort() },
    ]);
    assert.deepEqual(notes, []);
    assert.deepEqual(t.suites(), { Post: ['bee'], Mail: ['app', 'cat', 'dog'] });
    // The last one moves too: it is alone, so naming it is enough and Post ends.
    assert.equal((await t.deploy('bee', 'Mail')).calls.length, 1);
    assert.deepEqual(t.suites(), { Mail: ['app', 'bee', 'cat', 'dog'] });
  });

  it('when it can\'t be taken out of the old suite, it is not put in the new one, which still works for the others', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('cat', 'Mail');
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
    assert.deepEqual((await t.deploy('app', 'Mail')).notes, [FAILED]);
    t.api.s.suite = 'ok';
    const b = t.id('bee');
    t.api.s.suite = ({ client, method }) => (client === b && method === 'PUT' ? 500 : 'ok');
    await t.deploy('dog', 'Mail');
    assert.deepEqual(t.suites(), { Post: ['app', 'bee'], Mail: ['cat', 'dog'] });
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('app', 'Mail')).notes, []);
    assert.deepEqual(t.suites(), { Post: ['bee'], Mail: ['app', 'cat', 'dog'] });
  });

  it('a rename, one deploy at a time, ends with everyone in the new name', async () => {
    const t = await withPost('app', 'bee', 'cat');
    for (const n of ['bee', 'app', 'cat']) assert.deepEqual((await t.deploy(n, 'Mail')).notes, []);
    assert.deepEqual(t.suites(), { Mail: ['app', 'bee', 'cat'] });
    for (const n of ['app', 'bee', 'cat']) assert.deepEqual((await t.deploy(n, 'Mail')).calls, []);
    // A suite of one keeps its people: it is renamed in place, with one call.
    const u = await withPost('app');
    assert.deepEqual((await u.deploy('app', 'Mail')).calls, [{ method: 'PUT', client: u.id('app'), name: 'Mail', apps: [] }]);
    assert.deepEqual(u.suites(), { Mail: ['app'] });
    // So is that of a tub and its copy, which are one app.
    await u.deploy('app2', 'Mail', { copyOf: 'app' });
    const [mail] = u.api.s.suites;
    for (const n of ['app', 'app2']) await u.deploy(n, 'Third');
    assert.deepEqual(u.suites(), { Third: ['app+app2'] });
    assert.equal(u.api.s.suites[0], mail);
  });

  it('a rename that is refused or fails on the way ends right too, once it may', async () => {
    for (const fail of ['owner', 'server'] as const) {
      const t = await withPost('app', 'bee', 'cat');
      const apps = ['app', 'bee', 'cat'].map(t.id);
      if (fail === 'owner') for (const x of apps) t.api.s.blocked.add(x);
      else t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
      for (const n of ['app', 'bee', 'cat']) {
        // The last of them asks for the new name; the ones before it ask to leave the old one.
        const failed = n === 'cat' ? FAILED.replace('Post', 'Mail') : FAILED;
        assert.deepEqual((await t.deploy(n, 'Mail')).notes, [fail === 'owner' ? OFF : failed]);
      }
      assert.deepEqual(t.suites(), { Post: ['app', 'bee', 'cat'] });
      t.api.s.blocked.clear();
      t.api.s.suite = 'ok';
      assert.deepEqual((await t.deploy('bee', 'Mail')).notes, []);
      assert.deepEqual(t.suites(), { Mail: ['app', 'bee', 'cat'] }, fail);
      }
  });

  it('the owner\'s off is a note, tried again at the next deploy of a tub in it, and nothing is turned on that nobody changed', async () => {
    const t = await withPost('app', 'bee');
    const apps = [t.id('app'), t.id('bee')];
    for (const x of apps) t.api.s.blocked.add(x);
    t.api.s.suites[0].on = false;
    assert.deepEqual(await t.deploy('app', 'Post'), { notes: [], calls: [] }, 'nothing changed, so no call');
    assert.deepEqual((await t.deploy('cat', 'Post')).notes, [OFF]);
    assert.deepEqual((await t.deploy('app', 'Post')).notes, [OFF], 'a refused change is tried again');
    t.api.s.blocked.clear();
    assert.deepEqual(t.suites(), { 'Post (off)': ['app', 'bee'] });
    assert.deepEqual((await t.deploy('bee', 'Post')).notes, []);
    assert.deepEqual(t.suites(), { Post: ['app', 'bee', 'cat'] });
    // Off again, and allowed again, with nothing changed in a tub.yaml: it stays off.
    t.api.s.suites[0].on = false;
    for (const n of ['app', 'bee', 'cat']) assert.deepEqual((await t.deploy(n, 'Post')).calls, []);
  });

  it('a tub with another owner, or in a suite made elsewhere, is a note and changes nothing', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('cat');
    t.api.s.owners.set(t.id('cat'), 'someone');
    assert.deepEqual((await t.deploy('cat', 'Post')).notes, [DIFFERENT]);
    assert.deepEqual((await t.deploy('cat', 'Post')).notes, [DIFFERENT]);
    assert.equal(t.rec('cat').auth!.owner, 'owned', 'asked once more, and it is somebody else\'s');
    t.api.s.owners.set(t.id('cat'), 'me');
    t.api.s.suites.push({ name: 'By hand', on: true, apps: new Set([t.id('cat'), 'other']) });
    const { notes, calls } = await t.deploy('cat', 'Post');
    assert.deepEqual(notes, [ELSEWHERE]);
    assert.ok(calls.every((c) => c.client !== 'sh-3'), 'the newcomer never calls: that would change the suite it is in');
    assert.deepEqual(t.suites().Post, ['app', 'bee']);
  });

  it('a tub that somebody else owned is recorded again after a handover, and then joins', async () => {
    const t = await withPost('app');
    await t.deploy('bee');
    for (const joins of [false, true]) {
      const [name, now] = joins ? ['cat', DIFFERENT] : ['dog', 'Suite "Mail" is waiting for dog. Deploy dog again.'];
      const suite = joins ? 'Post' : 'Mail';
      await t.deploy(name);
      t.api.s.owners.set(t.id(name), 'someone');
      delete t.rec(name).auth!.owner;
      await t.deploy(name);
      assert.equal(t.rec(name).auth!.owner, 'owned');
      t.api.release(t.id(name));
      assert.deepEqual((await t.deploy(name, suite)).notes, [now]);
      assert.deepEqual((await t.deploy(name, suite)).notes, []);
    }
    assert.deepEqual(t.suites(), { Post: ['app', 'cat'], Mail: ['dog'] });
  });

  it('a saved owner that is about another client counts as none, so it explains a refusal and the others keep theirs', async () => {
    const t = await withPost('app');
    for (const n of ['bee', 'cat', 'dog']) await t.deploy(n);
    // An older tubd copied the result along to a client nobody owns.
    t.api.release(t.id('bee'));
    t.rec('bee').auth!.ownerOf = 'sh-0';
    for (const n of ['bee', 'cat']) t.tubs.get(n)!.wants = 'Post';
    assert.deepEqual((await t.deploy('dog', 'Post')).notes, [DIFFERENT]);
    assert.equal(t.rec('cat').auth!.owner, 'recorded');
    assert.deepEqual((await t.deploy('bee', 'Post')).notes, []);
    assert.deepEqual(t.suites(), { Post: ['app', 'bee', 'cat', 'dog'] });
  });

  it('a new suite never takes over one made elsewhere', async () => {
    const t = setup();
    await t.deploy('app');
    const hand = { name: 'By hand', on: true, apps: new Set([t.id('app'), 'other']) };
    t.api.s.suites.push(hand);
    assert.deepEqual(await t.deploy('app', 'Post'), { notes: [ELSEWHERE], calls: [] });
    assert.deepEqual(t.suites(), { 'By hand': ['app', 'other'] });
    // Nor can another tub's call take it out of there.
    assert.deepEqual((await t.deploy('bee', 'Post')).notes, [ELSEWHERE]);
    assert.deepEqual([...hand.apps], [t.id('app'), 'other']);
  });

  it('a record of one suite is no proof that another one is tubd\'s', async () => {
    const t = await withPost('app');
    t.api.s.suites = [{ name: 'By hand', on: true, apps: new Set([t.id('app'), 'other']) }];
    const { notes, calls } = await t.deploy('app', 'Mail');
    assert.deepEqual([notes, calls], [[ELSEWHERE.replace('Post', 'Mail')], []]);
    assert.deepEqual(t.suites(), { 'By hand': ['app', 'other'] });
  });

  it('a tub and its copy are one app, so they don\'t make a suite with another app in it tubd\'s', async () => {
    const t = setup();
    await t.deploy('app');
    await t.deploy('copy', undefined, { copyOf: 'app' });
    t.api.s.suites.push({ name: 'By hand', on: true, apps: new Set([t.id('app'), 'other']) });
    await t.deploy('app', 'Post');
    assert.deepEqual(await t.deploy('copy', 'Post'), { notes: [ELSEWHERE], calls: [] });
    assert.deepEqual(t.suites(), { 'By hand': ['app+copy', 'other'] });
  });

  it('a tub with a newer client than its suite lists can turn it off and still join another', async () => {
    const t = await withPost('app');
    await t.deploy('app', undefined, 'joins');
    assert.deepEqual((await t.deploy('app', 'Mail')).notes, []);
    assert.deepEqual(t.suites(), { Mail: ['app'] });
  });

  it('a tub that drops its suite leaves one made elsewhere alone, and says so once', async () => {
    const t = await withPost('app');
    t.api.s.suites = [{ name: 'By hand', on: true, apps: new Set([t.id('app'), 'other']) }];
    assert.deepEqual(await t.deploy('app'), { notes: [LEFT('app')], calls: [] });
    assert.deepEqual(t.suites(), { 'By hand': ['app', 'other'] });
    assert.deepEqual(await t.deploy('app'), { notes: [], calls: [] });
  });

  it('a tub that leaves a suite made elsewhere for another puts nobody out of it', async () => {
    const t = setup();
    await t.deploy('app');
    await t.deploy('bee');
    t.api.s.suites.push({ name: 'Post', on: true, apps: new Set([t.id('app'), t.id('bee'), 'other']) });
    await t.deploy('app', 'Post');
    for (const n of ['app', 'bee']) delete t.rec(n).suite; // made elsewhere: no record says otherwise
    await t.deploy('bee', 'Mail');
    assert.deepEqual(t.suites(), { Post: ['app', 'bee', 'other'] });
  });

  it('a lost answer is no proof either: only the suite it was about, by its old or new name, is tubd\'s', async () => {
    for (const wants of ['Mail', undefined]) {
      const t = await withPost('app');
      t.api.s.suite = ({ method }) => (method === 'GET' ? 'ok' : 500);
      assert.deepEqual((await t.deploy('app', 'Mail')).notes, [FAILED.replace('Post', 'Mail')]);
      t.api.s.suite = 'ok';
      t.api.s.suites = [{ name: 'By hand', on: true, apps: new Set([t.id('app'), 'other']) }];
      assert.deepEqual(await t.deploy('app', wants), { notes: [wants ? ELSEWHERE.replace('Post', 'Mail') : LEFT('app')], calls: [] });
      assert.deepEqual(t.suites(), { 'By hand': ['app', 'other'] });
      // Still in the one it was to rename, with an app no tub has any more: that is tubd's.
      const u = await withPost('app', 'bee');
      u.api.s.suite = ({ method }) => (method === 'GET' ? 'ok' : 500);
      u.tubs.get('bee')!.wants = 'Mail';
      await u.deploy('app', 'Mail');
      u.api.s.suite = 'ok';
      u.tubs.delete('bee');
      await u.deploy('app', wants);
      assert.deepEqual(u.suites(), { [wants ?? 'Post (off)']: ['app'] });
    }
  });

  it('a failed call doesn\'t make a suite of the same name that was made elsewhere tubd\'s', async () => {
    const t = setup();
    await t.deploy('app');
    t.api.s.suites.push({ name: 'Post', on: true, apps: new Set([t.id('app'), 'other']) });
    t.tubs.get('app')!.wants = 'Post';
    t.api.s.suite = ({ method }) => (method === 'GET' ? 'ok' : 500);
    assert.deepEqual((await t.deploy('bee', 'Post')).notes, [FAILED]);
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('app', 'Post')).notes, [ELSEWHERE]);
    assert.deepEqual(t.suites(), { Post: ['app', 'other'] });
  });

  it('a tub that drops its suite with no client left at all says so, and turns it off once it can', async () => {
    const t = await withPost('app');
    const { client, id } = t.tubs.get('app')!;
    delete (t.tubs.get('app') as SuiteTub).client;
    delete (t.tubs.get('app') as SuiteTub).id;
    assert.deepEqual(await t.sync('app').then(() => ((t.tubs.get('app')!.wants = undefined), t.sync('app'))), { notes: [FAILED], calls: [] });
    Object.assign(t.tubs.get('app')!, { client, id });
    assert.deepEqual((await t.sync('app')).calls.map((c) => c.method), ['DELETE']);
    assert.deepEqual(t.suites(), { 'Post (off)': ['app'] });
    // With others in it, one that stays takes it out.
    const u = await withPost('app', 'bee');
    const a = u.tubs.get('app') as SuiteTub;
    delete a.client;
    delete a.id;
    a.wants = undefined;
    assert.deepEqual((await u.sync('app')).notes, []);
    assert.deepEqual(u.api.s.suites.map((x) => [...x.apps]), [[u.id('bee')]]);
    assert.equal(u.rec('app').suite, undefined);
  });

  it('a tub that drops its suite without its secret says so, and turns it off once it can', async () => {
    const t = await withPost('app');
    const { client } = t.tubs.get('app')!;
    delete (t.tubs.get('app') as SuiteTub).client;
    assert.deepEqual(await t.deploy('app'), { notes: [FAILED], calls: [] });
    t.tubs.get('app')!.client = client;
    assert.deepEqual((await t.deploy('app')).calls.map((c) => c.method), ['DELETE']);
    assert.deepEqual(t.suites(), { 'Post (off)': ['app'] });
  });

  it('a call whose answer was lost may have worked, so going back asks again', async () => {
    const t = await withPost('app');
    const lost = ({ method }: { method: string }) => (method === 'GET' ? ('ok' as const) : ('lost' as const));
    await t.deploy('bee', 'Mail');
    // Moving: the server renames the suite, and the answer never arrives.
    t.api.s.suite = lost;
    assert.deepEqual((await t.deploy('app', 'Mail')).notes, [FAILED.replace('Post', 'Mail')]);
    assert.deepEqual(t.suites(), { Mail: ['app', 'bee'] });
    t.api.s.suite = 'ok';
    await t.deploy('app', 'Post');
    assert.deepEqual(t.suites(), { Mail: ['bee'], Post: ['app'] });
    // Turning it off, and wanting it again.
    t.api.s.suite = lost;
    await t.deploy('app');
    t.api.s.suite = 'ok';
    await t.deploy('app', 'Post');
    assert.deepEqual(t.suites(), { Mail: ['bee'], Post: ['app'] });
    // Making one, and dropping it.
    t.api.s.suite = lost;
    await t.deploy('cat', 'Third');
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('cat')).calls.map((c) => c.method), ['DELETE']);
    assert.deepEqual(t.suites()['Third (off)'], ['cat']);
  });

  it('a tub that was taken out at the account server does not call, and is named again', async () => {
    const t = await withPost('app', 'bee', 'cat');
    // Its owner released it and it was recorded again: it is in no suite now.
    t.api.s.suites[0].apps.delete(t.id('app'));
    const { notes, calls } = await t.deploy('dog', 'Post');
    assert.deepEqual([notes, calls.map((c) => c.client)], [[], [t.id('bee')]]);
    assert.deepEqual(t.suites(), { Post: ['app', 'bee', 'cat', 'dog'] });
  });

  it('a look that fails is a note, also when the tub itself was taken out', async () => {
    const t = await withPost('app', 'bee');
    t.api.release(t.id('app'));
    const b = t.id('bee');
    t.api.s.suite = ({ client }) => (client === b ? 500 : 'ok');
    assert.deepEqual(await t.deploy('app'), { notes: [FAILED], calls: [] });
    t.api.s.suite = 'ok';
    assert.deepEqual(await t.deploy('app'), { notes: [], calls: [] });
    assert.deepEqual(t.suites(), { Post: ['bee'] });
  });

  it('a server without the calls: no note, nothing saved, tried again', async () => {
    const t = setup();
    t.api.s.suite = 'unsupported';
    assert.deepEqual((await t.deploy('app', 'Post')).notes, []);
    assert.equal(t.rec('app').suite, undefined);
    t.api.s.suite = 'ok';
    assert.equal((await t.deploy('app', 'Post')).calls.length, 1);
  });

  it('two that both failed to leave: the last to give it up gets the other out, then turns it off', async () => {
    const t = await withPost('app', 'bee');
    const b = t.id('bee');
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
    await t.deploy('app');
    t.api.s.suite = 'ok';
    await t.deploy('bee');
    assert.deepEqual(t.suites(), { 'Post (off)': ['bee'] });
    assert.deepEqual(t.changes().slice(1).map((c) => [c.method, c.client]), [['PUT', b], ['DELETE', b]]);
    assert.deepEqual((await t.deploy('app')).calls, []);
    // Turning it off fails: tried again.
    const u = await withPost('app');
    u.api.s.suite = 'unreachable';
    assert.deepEqual((await u.deploy('app')).notes, [FAILED]);
    u.api.s.suite = 'ok';
    assert.deepEqual((await u.deploy('app')).calls.map((c) => c.method), ['DELETE']);
  });

  it('a new suite with the name of one that could not be left does not hide the old one', async () => {
    const t = await withPost('app');
    t.api.s.suite = 500;
    await t.deploy('app');
    t.api.s.suite = 'ok';
    await t.deploy('bee', 'Post');
    assert.equal(t.api.s.suites.length, 2);
    assert.deepEqual((await t.deploy('app')).calls, [{ method: 'DELETE', client: t.id('app') }]);
    assert.deepEqual(t.suites(), { 'Post (off)': ['app'], Post: ['bee'] });
    // Wanting it again, they become one.
    await t.deploy('app', 'Post');
    assert.deepEqual(t.suites(), { Post: ['app', 'bee'] });
  });

  it('a tub whose client was deleted keeps nobody in the suite, and nobody out', async () => {
    const t = await withPost('app', 'bee', 'cat');
    t.api.forget(t.id('app'));
    assert.deepEqual((await t.deploy('cat')).notes, []);
    assert.deepEqual(t.suites(), { Post: ['bee'] });
    assert.deepEqual((await t.deploy('dog', 'Post')).notes, []);
    assert.deepEqual(t.suites(), { Post: ['bee', 'dog'] });
    assert.deepEqual((await t.deploy('bee', 'Post')).calls, []);
    assert.deepEqual((await t.deploy('app', 'Post')).notes, [UNKNOWN('app')]);
    assert.deepEqual(t.suites(), { Post: ['bee', 'dog'] });
  });

  it('says so when the tub that leaves is the one the account server no longer knows', async () => {
    const t = await withPost('app', 'bee');
    t.api.forget(t.id('app'));
    assert.deepEqual((await t.deploy('app')).notes, [UNKNOWN('app')]);
    assert.deepEqual(t.suites(), { Post: ['bee'] });
    // A 401 that isn't about the client says nothing of the kind.
    t.api.s.suite = 401;
    assert.deepEqual((await t.deploy('cat', 'Post')).notes, [FAILED]);
  });

  // `import --name` makes a copy whose client joins the app of the tub it was copied from.
  it('a copy that leaves does not turn the suite off for the tub it was copied from, nor the other way round', async () => {
    for (const [leaves, stays] of [['app2', 'app'], ['app', 'app2']]) {
      const t = await withPost('app');
      await t.deploy('app2', 'Post', { copyOf: 'app' });
      assert.deepEqual((await t.deploy(leaves)).notes, []);
      assert.deepEqual(t.suites(), { Post: ['app+app2'] });
      assert.deepEqual((await t.deploy(leaves)).calls, []);
      assert.deepEqual((await t.deploy(stays, 'Post')).calls, []);
      // The last of the two turns it off.
      assert.deepEqual((await t.deploy(stays)).calls.map((c) => c.method), ['DELETE']);
      assert.deepEqual(t.suites(), { 'Post (off)': ['app+app2'] });
      for (const n of ['app', 'app2']) assert.deepEqual((await t.deploy(n)).calls, []);
    }
  });

  it('a tub that leaves, or is deleted, goes out of a suite with a tub and its copy in it', async () => {
    for (const how of ['leaves', 'deleted']) {
      const t = await withPost('app', 'bee');
      await t.deploy('app2', 'Post', { copyOf: 'app' });
      const { notes } = how === 'leaves' ? await t.deploy('bee') : await t.remove('bee');
      assert.deepEqual(notes, []);
      const [post] = t.api.s.suites;
      assert.deepEqual([t.api.s.suites.length, post.name, post.on, [...post.apps]], [1, 'Post', true, [t.id('app')]], how);
      for (const n of ['app', 'app2']) assert.deepEqual((await t.deploy(n, 'Post')).calls, [], how);
    }
  });

  it('a tub and its copy that both failed to leave: the suite is off once one gets through', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('app2', 'Post', { copyOf: 'app' });
    t.api.s.suite = 500;
    for (const n of ['app', 'app2']) await t.deploy(n);
    t.api.s.suite = 'ok';
    await t.deploy('app2');
    assert.deepEqual(t.suites(), { Post: ['bee'] });
    await t.deploy('bee');
    for (const n of ['app', 'app2']) assert.deepEqual(await t.deploy(n), { notes: [], calls: [] });
    assert.deepEqual(t.suites(), { 'Post (off)': ['bee'] });
  });

  it('a copy whose original names no suite joins, leaves and turns off like any tub', async () => {
    const t = await withPost('bee');
    await t.deploy('app');
    await t.deploy('app2', 'Post', { copyOf: 'app' });
    assert.deepEqual(t.suites(), { Post: ['app+app2', 'bee'] });
    assert.deepEqual(await t.deploy('app'), { notes: [], calls: [] });
    await t.deploy('app2');
    assert.deepEqual(t.suites(), { Post: ['bee'] });
    await t.deploy('app2', 'Mail');
    assert.deepEqual((await t.deploy('app2')).calls.map((c) => c.method), ['DELETE']);
    assert.deepEqual(t.suites(), { Post: ['bee'], 'Mail (off)': ['app+app2'] });
  });

  it('a tub and its copy that name two suites: the app stays where it is, with a note, and the others keep theirs', async () => {
    const t = await withPost('app', 'bee');
    await t.deploy('app2', 'Post', { copyOf: 'app' });
    for (const others of [['bee'], ['bee', 'cat']]) {
      if (others.includes('cat')) await t.deploy('cat', 'Mail');
      assert.deepEqual((await t.deploy('app2', 'Mail')).notes, [ELSEWHERE.replace('Post', 'Mail')]);
      assert.deepEqual(t.suites(), { Post: ['app+app2', 'bee'], ...(others.includes('cat') ? { Mail: ['cat'] } : {}) });
      assert.deepEqual((await t.deploy('app', 'Post')).calls, []);
    }
    await t.deploy('app', 'Mail');
    assert.deepEqual(t.suites(), { Post: ['bee'], Mail: ['app+app2', 'cat'] });
  });

  it('a tub that goes back to the suite its copy turned off turns it on again', async () => {
    const t = await withPost('app');
    await t.deploy('app2', 'Post', { copyOf: 'app' });
    await t.deploy('app2', 'Mail');
    assert.deepEqual(t.rec('app').suite, { name: 'Post', tubs: ['app'] });
    t.api.s.suite = 500;
    assert.equal((await t.deploy('app', 'Third')).notes.length, 1);
    t.api.s.suite = 'ok';
    await t.deploy('app2');
    assert.deepEqual(t.suites(), { 'Post (off)': ['app+app2'] });
    assert.deepEqual((await t.deploy('app', 'Post')).notes, []);
    assert.deepEqual(t.suites(), { Post: ['app+app2'] });
  });

  it('turning off never hits a suite the tub moved to with others in it', async () => {
    const t = await withPost('app');
    await t.deploy('cat', 'Mail');
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 'lost' : 'ok');
    await t.deploy('app', 'Mail');
    t.api.s.suite = ({ method }) => (method === 'PUT' ? 500 : 'ok');
    assert.equal((await t.deploy('app')).notes.length, 1);
    assert.deepEqual(t.suites(), { Mail: ['app', 'cat'] });
    t.api.s.suite = 'ok';
    assert.deepEqual((await t.deploy('app')).notes, []);
    assert.deepEqual(t.suites(), { Mail: ['cat'] });
  });

  for (const again of [false, true]) {
    it(`leaving after the owner released another tub${again ? ', which is recorded again already' : ''}: the leaver never stays in a suite that is on`, async () => {
      const t = await withPost('app', 'bee');
      t.api.release(t.id('bee'));
      if (again) t.api.claim(t.id('bee'));
      await t.deploy('app');
      await t.deploy('bee', 'Post');
      await t.deploy('bee', 'Post');
      assert.deepEqual(t.suites(), { 'Post (off)': ['app'], Post: ['bee'] });
      });
  }

  // Random deploys, deletions, new apps, failures and things done on the account page. Whatever happened, two
  // calm deploys of every tub put the suites right, and a third changes nothing.
  it('ends as the tub.yaml files say, whatever happened before', async () => {
    for (let run = 1; run <= 300; run++) {
      let seed = run * 7919;
      const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
      const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
      const t = setup();
      const names = ['app', 'bee', 'cat', 'dog', 'eel'];
      const want = new Map<string, string | undefined>();
      const lines: string[] = [];
      // Released and deleted apps: the owner's word, so they may be missing until their tub.yaml changes.
      const out = new Set<string>();
      // Apps of tubs that were removed or started a new app. Nobody turns off a suite with only those (point 4),
      // even while a copy that never named one still uses the app.
      const gone = new Set<string>();
      const deploy = async (name: string, client?: Parameters<typeof t.deploy>[2]) => {
        const r = await t.deploy(name, want.get(name), client);
        lines.push(`deploy ${name}: ${want.get(name)} ${client ? JSON.stringify(client) : ''} ${JSON.stringify(r)}`);
        return r;
      };
      const live = (name: string) => t.api.s.sherlockClients.some((c) => c.client_id === t.tubs.get(name)?.id);
      for (let step = 0; step < 16; step++) {
        const calm = random() < 0.5;
        t.api.s.suite = () => (calm || random() < 0.6 ? 'ok' : pick(['lost', 'lost', 500, 'unreachable'] as const));
        const name = pick(names);
        const event = random();
        const client = t.tubs.get(name)?.id;
        const known = live(name);
        if (event < 0.08 && want.has(name)) {
          want.delete(name);
          gone.add(t.appOf(client!));
          await t.remove(name);
          lines.push(`remove ${name}`);
        } else if (event < 0.3 && client && known) {
          const what = pick(['release', 'release and claim', 'forget', 'off', 'allow']);
          lines.push(`${what} ${name}`);
          const app = t.appOf(client);
          const suite = t.api.s.suites.find((s) => s.apps.has(app));
          if (what === 'forget') t.api.forget(client);
          if (what.startsWith('release')) t.api.release(client);
          if (what === 'release and claim') t.api.claim(client);
          if (what === 'forget' || what.startsWith('release')) out.add(app);
          if (what === 'off' && suite) {
            Object.assign(suite, { on: false, offBy: 'owner' });
            for (const a of suite.apps) t.api.s.blocked.add(a);
          }
          if (what === 'allow') t.api.s.blocked.clear();
        } else {
          want.set(name, pick(['One', 'Two', undefined]));
          const anew = random();
          if (client && anew < 0.08) gone.add(t.appOf(client));
          // A client can't join the app of one the server doesn't know: the deploy stops before it gets to suites.
          const from = pick(names);
          if (!client && random() < 0.4 && t.tubs.has(from) && live(from)) await deploy(name, { copyOf: from });
          else await deploy(name, anew < 0.08 ? 'new app' : anew < 0.2 && known ? 'joins' : undefined);
        }
      }
      t.api.s.suite = 'ok';
      t.api.s.blocked.clear();
      for (const _ of [1, 2]) for (const name of [...want.keys()].sort(() => random() - 0.5)) await deploy(name);
      const why = () => `run ${run}\n${lines.join('\n')}\n${JSON.stringify(t.api.s.suites.map((s) => ({ ...s, apps: [...s.apps] })))}`;
      // The suites an app's tubs name. A tub and its copy are one app, so when they name two it can only be in one.
      const wants = new Map<string, Set<string>>();
      const dead = new Set<string>();
      for (const name of want.keys()) {
        const app = t.appOf(t.id(name));
        if (!wants.has(app)) wants.set(app, new Set());
        // A client the server doesn't know can't ask for anything, though an older one may keep its app in the suite.
        if (!live(name)) dead.add(app), out.add(app);
        else if (want.get(name)) wants.get(app)!.add(want.get(name)!);
      }
      // One that only a copy is left in, with an app no tub can speak for and recorded by no tub, looks made elsewhere.
      // While a tub in it names a suite, that suite gets a note and no change.
      const recorded = (a: string) => [...t.tubs.values()].some((x) => t.appOf(x.id) === a && x.rec.suite);
      const elsewhere = t.api.s.suites.filter((s) => [...s.apps].some((a) => dead.has(a) || (gone.has(a) && !wants.get(a)?.size)) && ![...s.apps].some(recorded));
      const held = new Set(elsewhere.flatMap((s) => [...s.apps].flatMap((a) => [...(wants.get(a) ?? [])])));
      for (const suite of t.api.s.suites) {
        // Nor does one leave its old suite for a held one, or a held one.
        if (elsewhere.includes(suite) || held.has(suite.name) || [...suite.apps].every((a) => [...(wants.get(a) ?? [])].some((w) => held.has(w)))) continue;
        // Only apps of tubs that are gone or unknown in it, or off and wanted by nobody in it.
        if ([...suite.apps].every((a) => !wants.has(a) || ((out.has(a) || gone.has(a)) && !wants.get(a)!.size) || (!suite.on && !wants.get(a)!.has(suite.name)))) continue;
        assert.ok(suite.on || suite.offBy === 'owner', why());
        for (const a of suite.apps) assert.ok([...want].some(([name, w]) => w === suite.name && t.appOf(t.id(name)) === a), why());
      }
      for (const wanted of ['One', 'Two'].filter((w) => !held.has(w))) {
        const all = [...wants].filter(([a, w]) => w.size === 1 && w.has(wanted) && !out.has(a)).map(([a]) => a);
        const holds = t.api.s.suites.filter((s) => all.some((a) => s.apps.has(a)));
        if (all.length) assert.ok(holds.length === 1 && holds[0].name === wanted && all.every((a) => holds[0].apps.has(a)), why());
      }
      // One that was taken out joins again once another tub's deploy sees it is gone, and one whose copy names another suite asks each time.
      if (!held.size && ![...wants].some(([a, w]) => out.has(a) || w.size > 1)) for (const name of want.keys()) assert.deepEqual((await deploy(name)).calls, [], why());
    }
  });
});
