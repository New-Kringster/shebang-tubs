// A tub's code history, snapshots of its data, and the GitHub connection,
// on temp folders with a stand-in for GitHub. Deploys from GitHub against
// real Docker: test/github-docker.ts.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GitHub } from '../src/modules/github/github.ts';
import { History } from '../src/history.ts';
import { Snapshots } from '../src/snapshots.ts';
import { sourceDir } from '../src/store.ts';
import { at, fakeGitHub } from './fakes.ts';

let root: string;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tubd-versions-'));
});
after(() => rm(root, { recursive: true, force: true }));

async function tub(name: string): Promise<string> {
  const dir = path.join(root, name);
  await mkdir(path.join(dir, 'data'), { recursive: true });
  await writeFile(path.join(dir, 'tub.yaml'), `name: ${name}\n`);
  await writeFile(path.join(dir, 'compose.yaml'), 'services: {}\n');
  await writeFile(path.join(dir, '.env'), 'SECRET=one\n');
  await writeFile(path.join(dir, 'data', 'notes.db'), 'rows: 1\n');
  return dir;
}

describe('history', () => {
  it('commits the code only: never data, restore, .env or images', async () => {
    const dir = await tub('h1');
    await mkdir(path.join(dir, 'images'));
    await writeFile(path.join(dir, 'images', 'web.tar'), 'image');
    const h = new History(path.join(root, 'state1'));
    const first = await h.commit('h1', dir, 'Deployed an upload', { by: 'agent' });
    assert.match(first ?? '', /^[0-9a-f]{40}$/);
    const [v] = await h.list('h1');
    assert.deepEqual(v!.files.sort(), ['compose.yaml', 'tub.yaml']);
    assert.equal(v!.by, 'agent');
    assert.equal(v!.message, 'Deployed an upload');
  });

  it('skips a commit when nothing changed, and lists the newest first with what each changed', async () => {
    const dir = await tub('h2');
    const h = new History(path.join(root, 'state2'));
    await h.commit('h2', dir, 'first');
    assert.equal(await h.commit('h2', dir, 'nothing'), undefined);
    await writeFile(path.join(dir, 'data', 'notes.db'), 'rows: 2\n');
    assert.equal(await h.commit('h2', dir, 'data only'), undefined, 'data changes are not versions');
    await writeFile(path.join(dir, 'compose.yaml'), 'services: { web: { image: nginx } }\n');
    await h.commit('h2', dir, 'Edited compose.yaml', { by: 'owner', github: 'braven/notes@abc' });
    const list = await h.list('h2');
    assert.deepEqual(list.map((v) => v.message), ['Edited compose.yaml', 'first']);
    assert.deepEqual(list[0]!.files, ['compose.yaml']);
    assert.equal(list[0]!.github, 'braven/notes@abc');
  });

  it('keeps whose code each version is, also when only that changed', async () => {
    const dir = await tub('h4');
    const h = new History(path.join(root, 'state4'));
    const old = (await h.commit('h4', dir, 'from before'))!;
    assert.equal(await h.outside('h4', old), undefined);
    assert.equal(await h.commit('h4', dir, 'the same', { outside: false }), undefined, 'one from before stays as it is');
    await writeFile(path.join(dir, 'compose.yaml'), 'services: { web: { image: nginx } }\n');
    const theirs = (await h.commit('h4', dir, 'theirs', { outside: true }))!;
    assert.equal(await h.commit('h4', dir, 'theirs again', { outside: true }), undefined);
    assert.equal(await h.commit('h4', dir, 'nobody can tell', { outside: 'unknown' }), undefined);
    const mine = (await h.commit('h4', dir, 'the owner\'s copy', { outside: false }))!;
    assert.deepEqual([await h.outside('h4', theirs), await h.outside('h4', mine)], [true, false]);
    assert.deepEqual((await h.list('h4')).map((v) => v.files.length), [0, 1, 2]);
    // What was fetched from GitHub sits in the same repository, and may claim anything.
    const claims = (await h.git('h4', ['commit-tree', `${theirs}^{tree}`, '-p', theirs, '-m', 'Update', '-m', 'Tubd-Outside: false'])).trim();
    await h.git('h4', ['update-ref', 'refs/remotes/github/main', claims]);
    await assert.rejects(h.resolve('h4', claims), /no version/);
    assert.equal(await h.resolve('h4', theirs.slice(0, 10)), theirs);
  });

  it('writes out an earlier version, and leaves the tub\'s own export excludes out', async () => {
    const dir = await tub('h3');
    await mkdir(path.join(dir, 'cache'));
    await writeFile(path.join(dir, 'cache', 'big.bin'), 'x');
    const h = new History(path.join(root, 'state3'));
    const v1 = (await h.commit('h3', dir, 'v1', { exclude: ['cache'] }))!;
    await writeFile(path.join(dir, 'tub.yaml'), 'name: h3\n# changed\n');
    await h.commit('h3', dir, 'v2', { exclude: ['cache'] });
    const out = path.join(root, 'h3-out');
    await mkdir(out);
    await h.extract('h3', v1, out);
    assert.deepEqual((await readdir(out)).sort(), ['compose.yaml', 'tub.yaml']);
    assert.equal(await readFile(path.join(out, 'tub.yaml'), 'utf8'), 'name: h3\n');
    assert.equal(await h.resolve('h3', v1.slice(0, 7)), v1);
    await assert.rejects(h.resolve('h3', 'deadbeef'), /no version deadbeef/);
    await assert.rejects(h.resolve('h3', 'HEAD~1'), /a version is a commit id/);
  });
});

describe('snapshots', () => {
  it('zips data, restore and .env, leaving out the tub\'s export excludes', async () => {
    const dir = await tub('s1');
    await mkdir(path.join(dir, 'data', 'pg'));
    await writeFile(path.join(dir, 'data', 'pg', 'base'), 'raw database files');
    const snaps = new Snapshots(path.join(root, 'snap1'));
    await snaps.init();
    const { snapshot } = await snaps.take('s1', dir, { reason: 'manual', by: 'owner', code: 'abc', exclude: ['data/pg'] });
    assert.equal(snapshot.reason, 'manual');
    assert.ok(snapshot.bytes > 0);
    await writeFile(path.join(dir, 'data', 'notes.db'), 'rows: 99\n');
    await writeFile(path.join(dir, '.env'), 'SECRET=two\n');
    await snaps.restore('s1', snapshot.id, dir);
    assert.equal(await readFile(path.join(dir, 'data', 'notes.db'), 'utf8'), 'rows: 1\n');
    assert.equal(await readFile(path.join(dir, '.env'), 'utf8'), 'SECRET=one\n');
    assert.deepEqual(await readdir(path.join(dir, 'data')), ['notes.db'], 'excluded live state is not in the snapshot');
  });

  it('knows which of the export excludes hold data it goes without', async () => {
    const dir = await tub('s4');
    await mkdir(path.join(dir, 'data', 'pg'));
    await mkdir(path.join(dir, 'cache'));
    await writeFile(path.join(dir, 'data', 'a.log'), '');
    const exclude = ['data/pg', 'data/*.log', 'data/none', 'cache', '.env'];
    assert.deepEqual(Snapshots.leftOut(dir, exclude), ['data/pg', 'data/*.log', '.env'], 'cache is code');
    const disk = { snapshot: async () => {}, restore: async () => {} };
    assert.deepEqual(Snapshots.leftOut(dir, exclude, { disk }), ['.env'], 'an instant one has all of data/');
  });

  it('replaces nothing when the data of an instant one is gone', async () => {
    const dir = await tub('lost');
    const snaps = new Snapshots(path.join(root, 'lost-state'));
    await snaps.init();
    const disk = { snapshot: (from: string, to: string) => cp(from, to, { recursive: true }), restore: async () => {} };
    const { snapshot } = await snaps.take('lost', dir, { reason: 'manual', disk });
    await rm(path.join(root, 'lost-state', 'snapshots', 'lost', `${snapshot.id}.data`), { recursive: true });
    await assert.rejects(snaps.restore('lost', snapshot.id, dir), /the data of snapshot \S+ is gone, so it can't be restored$/);
    assert.equal(await readFile(path.join(dir, 'data', 'notes.db'), 'utf8'), 'rows: 1\n');
  });

  it('expires by age even when the newest is old', async () => {
    const dir = await tub('age');
    const snaps = new Snapshots(path.join(root, 'age-state'));
    await snaps.init();
    await snaps.setLimits('age', { maxAgeDays: 2 });
    const first = await snaps.take('age', dir, { reason: 'deploy' });
    await snaps.take('age', dir, { reason: 'deploy' });
    assert.deepEqual(await snaps.prune('age', Date.now() + 3 * 86400000), [first.snapshot.id]);
    assert.equal((await snaps.list('age')).length, 1);
  });

  it('keeps at most maxCount, the newest first', async () => {
    const dir = await tub('s2');
    const snaps = new Snapshots(path.join(root, 'snap2'));
    await snaps.init();
    await snaps.setLimits('s2', { maxCount: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await snaps.take('s2', dir, { reason: 'deploy' })).snapshot.id);
    assert.deepEqual((await snaps.list('s2')).map((s) => s.id), [ids[3], ids[2]]);
    assert.equal((await readdir(path.join(root, 'snap2', 'snapshots', 's2'))).length, 4, 'a zip and its record each');
  });

  it('keeps at most maxBytes in all, but always the newest', async () => {
    const dir = await tub('s3');
    const snaps = new Snapshots(path.join(root, 'snap3'));
    await snaps.init();
    await writeFile(path.join(dir, 'data', 'blob'), randomBytes(700_000));
    await snaps.setLimits('s3', { maxBytes: 1024 ** 2 });
    await snaps.take('s3', dir, { reason: 'manual' });
    const { snapshot, pruned } = await snaps.take('s3', dir, { reason: 'manual' });
    assert.equal(pruned.length, 1);
    assert.deepEqual((await snaps.list('s3')).map((s) => s.id), [snapshot.id]);
    await writeFile(path.join(dir, 'data', 'blob'), randomBytes(1_500_000));
    const big = await snaps.take('s3', dir, { reason: 'manual' });
    assert.deepEqual((await snaps.list('s3')).map((s) => s.id), [big.snapshot.id], 'the newest stays even over the limit');
  });

  it('per-tub limits override the defaults, null goes back, and bad values are refused', async () => {
    const snaps = new Snapshots(path.join(root, 'snap4'));
    await snaps.init();
    await snaps.setDefaults({ maxCount: 5, everyHours: 6 });
    assert.deepEqual(await snaps.setLimits('x', { maxCount: 2 }), { maxCount: 2, maxBytes: 2 * 1024 ** 3, everyHours: 6, own: ['maxCount'] });
    assert.equal((await snaps.setLimits('x', { maxCount: null })).maxCount, 5);
    await assert.rejects(snaps.setLimits('x', { maxCount: 0 }), /maxCount/);
    await assert.rejects(snaps.setDefaults({ maxBytes: 10 }), /maxBytes/);
    const again = new Snapshots(path.join(root, 'snap4'));
    await again.init();
    assert.equal(again.defaults.maxCount, 5, 'settings are saved');
  });

  it('is due on the schedule, never with everyHours 0', async () => {
    const dir = await tub('s5');
    const snaps = new Snapshots(path.join(root, 'snap5'));
    await snaps.init();
    assert.equal(await snaps.due('s5'), true, 'never taken');
    await snaps.take('s5', dir, { reason: 'schedule' });
    assert.equal(await snaps.due('s5'), false);
    assert.equal(await snaps.due('s5', Date.now() + 25 * 3_600_000), true);
    await snaps.setLimits('s5', { everyHours: 0 });
    assert.equal(await snaps.due('s5', Date.now() + 999 * 3_600_000), false);
  });
});

describe('GitHub connection', () => {
  it('connects with the device flow once the owner approves the code, and keeps the token private', async () => {
    const fake = fakeGitHub(root);
    const dir = await mkdtemp(path.join(root, 'gh-'));
    const gh = new GitHub(at(dir), { clientId: 'Iv1.test', api: fake.api, web: fake.web, fetch: fake.fetchFn as typeof fetch });
    await gh.init();
    const st = await gh.startDevice();
    assert.equal(st.pending?.userCode, 'WDJB-MJHT');
    gh.cancel(); // no background timer in tests: poll by hand
    await gh.startDevice();
    assert.equal(await gh.pollOnce(), 'waiting');
    fake.s.approved = true;
    assert.equal(await gh.pollOnce(), 'done');
    gh.cancel();
    assert.equal(gh.status().login, 'braven');
    assert.equal(gh.status().pending, undefined);
    const saved = await import('node:fs/promises').then((f) => f.stat(path.join(dir, 'github.json')));
    assert.equal(saved.mode & 0o777, 0o600);
    assert.ok(!JSON.stringify(gh.status()).includes(fake.s.token), 'status never carries the token');
    const env = gh.gitEnv();
    assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.test/.extraheader');
    assert.equal(env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${Buffer.from(`x-access-token:${fake.s.token}`).toString('base64')}`);
    const again = new GitHub(at(dir), { clientId: 'Iv1.test', api: fake.api, web: fake.web, fetch: fake.fetchFn as typeof fetch });
    await again.init();
    assert.equal(again.connected, true);
  });

  it('reports a cancelled approval, and refuses the device flow without an OAuth app', async () => {
    const fake = fakeGitHub(root);
    const gh = new GitHub(at(await mkdtemp(path.join(root, 'gh-'))), { clientId: 'Iv1.test', api: fake.api, web: fake.web, fetch: fake.fetchFn as typeof fetch });
    await gh.init();
    await gh.startDevice();
    fake.s.denied = true;
    assert.equal(await gh.pollOnce(), 'failed');
    assert.equal(gh.status().error, 'you cancelled on GitHub');
    const none = new GitHub(at(await mkdtemp(path.join(root, 'gh-'))), { clientId: '', fetch: fake.fetchFn as typeof fetch });
    assert.equal(none.status().device, false);
    await assert.rejects(none.startDevice(), /connect with a token instead/);
  });

  it('keeps waiting for the approval when tubd restarts, and forgets the code once it is over', async () => {
    const fake = fakeGitHub(root);
    const dir = await mkdtemp(path.join(root, 'gh-'));
    const make = async () => {
      const g = new GitHub(at(dir), { clientId: 'Iv1.test', api: fake.api, web: fake.web, fetch: fake.fetchFn as typeof fetch });
      await g.init();
      return g;
    };
    const waiting = () => readdir(dir).then((l) => l.filter((f) => f !== 'github.json'));
    const first = await make();
    const { pending } = await first.startDevice();
    const [file] = await waiting();
    assert.equal((await stat(path.join(dir, file!))).mode & 0o777, 0o600);

    const second = await make(); // tubd was updated while the owner was on GitHub
    assert.deepEqual(second.status().pending, pending);
    assert.ok(!JSON.stringify(second.status()).includes('dev-1'), 'the device code stays here');
    assert.equal(await second.pollOnce(), 'waiting');
    fake.s.approved = true;
    assert.equal(await second.pollOnce(), 'done');
    assert.equal(second.status().login, 'braven');
    assert.deepEqual(await waiting(), []);

    await second.startDevice();
    second.cancel();
    await second.disconnect();
    assert.equal((await make()).status().pending, undefined, 'a cancelled login stays cancelled');

    // An expired or damaged one is dropped, and never stops tubd starting.
    for (const text of ['{"deviceCode":"dev-1","userCode":"WDJB-MJHT","verificationUri":"https://github.com/login/device","interval":5,"expiresAt":1}', '{', '{}']) {
      await writeFile(path.join(dir, file!), text);
      assert.equal((await make()).status().pending, undefined);
    }
  });

  it('says when GitHub stops accepting the account, and connecting again puts it right', async () => {
    const fake = fakeGitHub(root);
    const dir = await mkdtemp(path.join(root, 'gh-'));
    const opts = { clientId: 'Iv1.test', api: fake.api, web: fake.web, fetch: fake.fetchFn as typeof fetch };
    const gh = new GitHub(at(dir), opts);
    await gh.init();
    const old = fake.s.token;
    await gh.useToken(old);
    const secret = JSON.parse(await readFile(path.join(dir, 'github.json'), 'utf8')).hookSecret;
    assert.equal(gh.status().refused, undefined);

    fake.s.token = 'gho_theNewOneFromGitHub1234';
    await gh.check(0);
    assert.equal(gh.status().connected, true, 'the account is still known');
    assert.equal(gh.status().refused, true);

    // Cancelled on GitHub: the old account stays, still refused, and the reason shows.
    await gh.startDevice();
    fake.s.denied = true;
    assert.equal(await gh.pollOnce(), 'failed');
    assert.equal(gh.status().error, 'you cancelled on GitHub');
    assert.equal(gh.status().refused, true);

    fake.s.denied = false;
    fake.s.approved = true;
    await gh.startDevice();
    assert.equal(gh.status().error, undefined);
    assert.equal(await gh.pollOnce(), 'done');
    gh.cancel();
    assert.equal(gh.status().refused, undefined);
    assert.equal(gh.status().error, undefined);
    assert.equal(JSON.parse(await readFile(path.join(dir, 'github.json'), 'utf8')).hookSecret, secret, 'webhooks keep working');

    // One refusal that GitHub takes back does not stick, and being offline is not a refusal.
    fake.s.token = old;
    await assert.rejects(gh.repos(), /refused the token/);
    assert.equal(gh.status().refused, true);
    fake.s.token = 'gho_theNewOneFromGitHub1234';
    await gh.repos();
    assert.equal(gh.status().refused, undefined);
    fake.s.down = true;
    await gh.check(0);
    assert.equal(gh.status().refused, undefined);
  });

  it('asks GitHub about the account only now and then, and never waits long', async () => {
    const fake = fakeGitHub(root);
    let asked = 0;
    let hang = false;
    const gh = new GitHub(at(await mkdtemp(path.join(root, 'gh-'))), { api: fake.api, web: fake.web, fetch: (async (u: string, i: RequestInit) => {
      asked++;
      if (hang) return new Promise(() => undefined);
      return fake.fetchFn(u, i);
    }) as typeof fetch });
    await gh.init();
    await gh.check();
    assert.equal(asked, 0, 'nothing to ask about before an account is connected');
    await gh.useToken(fake.s.token);
    asked = 0;
    await gh.check();
    await gh.check();
    assert.equal(asked, 0, 'connecting just proved the token');
    await gh.check(0);
    assert.equal(asked, 1);
    hang = true;
    const t = Date.now();
    await gh.check(0, 50);
    assert.ok(Date.now() - t < 2000);
  });

  it('connects with a token, creates private repos, and checks webhook signatures', async () => {
    const fake = fakeGitHub(root);
    const gh = new GitHub(at(await mkdtemp(path.join(root, 'gh-'))), { api: fake.api, web: fake.web, fetch: fake.fetchFn as typeof fetch });
    await gh.init();
    await assert.rejects(gh.useToken('not a token!'), /does not look like/);
    await assert.rejects(gh.useToken('ghp_wrongwrongwrongwrong'), /refused the token/);
    await gh.useToken(fake.s.token);
    const repo = await gh.createRepo('notes-site');
    assert.deepEqual([repo.fullName, repo.private, repo.empty], ['braven/notes-site', true, true]);
    await assert.rejects(gh.createRepo('notes-site'), /already exists/);
    assert.deepEqual((await gh.repos('notes')).map((r) => r.fullName), ['braven/notes-site']);
    assert.deepEqual(await gh.branches('braven/notes-site'), ['main']);
    const id = await gh.addHook('braven/notes-site', 'https://tub.example.com/v1/github/webhook');
    const secret = fake.s.repos.get('braven/notes-site')!.hooks.get(id)!.secret;
    const body = Buffer.from('{"ref":"refs/heads/main"}');
    assert.equal(gh.verifyHook(body, `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`), true);
    assert.equal(gh.verifyHook(body, `sha256=${createHmac('sha256', 'other').update(body).digest('hex')}`), false);
    assert.equal(gh.verifyHook(body, undefined), false);
    await gh.removeHook('braven/notes-site', id);
    await gh.removeHook('braven/notes-site', id); // already gone: fine
    await gh.disconnect();
    assert.equal(gh.connected, false);
    await assert.rejects(gh.repos(), /connect GitHub first/);
  });
});

describe('a tub\'s folder in a repository', () => {
  it('is a plain relative path', () => {
    assert.equal(sourceDir(''), '');
    assert.equal(sourceDir('/apps/notes/'), 'apps/notes');
    assert.equal(sourceDir('./apps//notes'), 'apps/notes');
    assert.throws(() => sourceDir('../secrets'), /path inside the repository/);
    assert.throws(() => sourceDir('apps/.git'), /path inside the repository/);
    assert.throws(() => sourceDir('-x'), /path inside the repository/);
  });
});
