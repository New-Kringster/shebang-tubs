// Git repositories inside a tub's folder: from an upload, a vendored library,
// or made there by the app itself. Their files are part of the tub's versions
// like any other. Each one here has settings no git can read, so a version
// can only be made by leaving them alone.
import assert from 'node:assert/strict';
import { appendFile, chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { TubCompose } from '../src/compose.ts';
import { History, leftOutNotes, type LeftOut } from '../src/history.ts';
import { run } from '../src/run.ts';

const WHO = { GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@example.com' };

let root: string;
let n = 0;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tubd-nested-'));
});
after(() => rm(root, { recursive: true, force: true }));

/** A tub's folder and its history. */
async function tub() {
  const name = `t${++n}`;
  const dir = path.join(root, name);
  await mkdir(dir);
  await writeFile(path.join(dir, 'compose.yaml'), 'services: {}\n');
  const h = new History(path.join(root, `state-${name}`));
  const save = async (message: string) => {
    await writeFile(path.join(dir, 'note'), message);
    return (await h.commit(name, dir, message))!;
  };
  const files = async (sha = 'refs/heads/main') => (await h.git(name, ['ls-tree', '-r', '--name-only', sha])).trim().split('\n').filter((f) => !['compose.yaml', 'note'].includes(f));
  const spoil = (at: string) => appendFile(path.join(dir, at, '.git', 'config'), '[broken\n');
  /** Makes a folder of the tub a repository with a file in it. */
  const repo = async (at: string, opts: { empty?: boolean; sound?: boolean } = {}) => {
    const to = path.join(dir, at);
    await mkdir(to, { recursive: true });
    await writeFile(path.join(to, 'lib.js'), 'one\n');
    await run('git', ['init', '-q', to]);
    if (!opts.empty) {
      await run('git', ['-C', to, 'add', 'lib.js']);
      await run('git', ['-C', to, 'commit', '-q', '-m', 'lib'], { env: WHO });
    }
    if (!opts.sound) await spoil(at);
  };
  return { name, dir, h, save, files, repo, spoil };
}

describe('a repository inside a tub\'s folder', () => {
  it('is recorded file by file, at any depth', async () => {
    const t = await tub();
    await t.repo('vendor/lib');
    await t.repo('vendor/lib/deps/inner');
    await t.save('deploy');
    const all = ['vendor/lib/deps/inner/lib.js', 'vendor/lib/lib.js'];
    assert.deepEqual(await t.files(), all);
    await writeFile(path.join(t.dir, 'vendor', 'lib', 'lib.js'), 'two\n');
    await writeFile(path.join(t.dir, 'vendor', 'lib', 'new.js'), 'new\n');
    const second = await t.save('edit');
    assert.deepEqual(await t.files(), [...all, 'vendor/lib/new.js']);
    await rm(path.join(t.dir, 'vendor', 'lib', 'lib.js'));
    await t.save('edit again');
    assert.deepEqual(await t.files(), [all[0], 'vendor/lib/new.js']);
    // Going back brings its files, without its .git.
    const out = path.join(root, `${t.name}-out`);
    await mkdir(out);
    await t.h.extract(t.name, second, out);
    assert.equal(await readFile(path.join(out, 'vendor', 'lib', 'lib.js'), 'utf8'), 'two\n');
    assert.deepEqual((await readdir(path.join(out, 'vendor', 'lib'))).sort(), ['deps', 'lib.js', 'new.js']);
  });

  it('is found when it appears after the tub was deployed', async () => {
    const t = await tub();
    await mkdir(path.join(t.dir, 'config'));
    await writeFile(path.join(t.dir, 'config', 'app.conf'), 'x\n');
    await t.save('deploy');
    await t.repo('config');
    await t.repo('config/made/later');
    // The tub's folder itself, too.
    await t.repo('.');
    await t.save('edit');
    await t.save('edit again');
    assert.deepEqual(await t.files(), ['config/app.conf', 'config/lib.js', 'config/made/later/lib.js', 'lib.js']);
  });

  it('may have no commit yet, or a name git writes in its own way', async () => {
    const t = await tub();
    await t.repo('fresh', { empty: true });
    await t.repo('two\nlines "é"');
    // A name that is not UTF-8, as an app can make one.
    await t.repo('raw');
    await run('sh', ['-c', 'mv raw "$(printf \'caf\\351\')"'], { cwd: t.dir });
    await t.save('deploy');
    await t.save('edit');
    assert.deepEqual(await t.files(), ['"caf\\351/lib.js"', 'fresh/lib.js', '"two\\nlines \\"\\303\\251\\"/lib.js"']);
  });

  it('may keep its .git somewhere else: a file that names it, or a link', async () => {
    const t = await tub();
    for (const [at, how] of [['named', 'file'], ['linked', 'link']] as const) {
      const dir = path.join(t.dir, at);
      await t.repo(at);
      const store = path.join(root, `${t.name}-${at}-store`);
      await rename(path.join(dir, '.git'), store);
      if (how === 'file') await writeFile(path.join(dir, '.git'), `gitdir: ${store}\n`);
      else await symlink(store, path.join(dir, '.git'));
    }
    await t.save('deploy');
    await t.save('edit');
    await t.save('edit again');
    assert.deepEqual(await t.files(), ['linked/lib.js', 'named/lib.js']);
  });

  it('is left out in any letter case, and does not keep the rest from being recorded', async () => {
    const t = await tub();
    for (const spelling of ['.GIT', '.Git']) {
      const dir = path.join(t.dir, spelling.slice(1));
      await t.repo(spelling.slice(1));
      await rename(path.join(dir, '.git'), path.join(dir, spelling));
    }
    await t.repo('top');
    await rename(path.join(t.dir, 'top', '.git'), path.join(t.dir, '.GIT'));
    await t.save('deploy');
    await t.save('edit');
    assert.deepEqual(await t.files(), ['GIT/lib.js', 'Git/lib.js', 'top/lib.js']);
  });

  it('from before its files were recorded gets them in the next version', async () => {
    const t = await tub();
    const first = await t.save('deploy');
    // As versions were made then: git records a link to the repository, not its files.
    await t.repo('vendor/lib', { sound: true });
    const gd = ['--git-dir', t.h.gitDir(t.name)];
    await run('git', [...gd, '--work-tree', t.dir, 'add', '-A', '--', '.']);
    const tree = (await run('git', [...gd, 'write-tree'])).trim();
    const old = (await run('git', [...gd, 'commit-tree', tree, '-p', first, '-m', 'from before'], { env: WHO })).trim();
    await run('git', [...gd, 'update-ref', 'refs/heads/main', old]);
    assert.match(await t.h.git(t.name, ['ls-files', '-s']), /^160000 /m);
    await t.spoil('vendor/lib');
    // Fetching from GitHub reads the same index.
    const remote = path.join(root, `${t.name}-remote.git`);
    await run('git', ['init', '-q', '--bare', remote]);
    await t.h.git(t.name, ['push', '-q', '--', remote, `${old}:refs/heads/main`]);
    await t.h.git(t.name, ['fetch', '-q', '--', remote, '+refs/heads/main:refs/remotes/github/main']);

    await t.save('edit');
    assert.deepEqual(await t.files(), ['vendor/lib/lib.js']);
    await t.save('edit again');
    assert.doesNotMatch(await t.h.git(t.name, ['ls-files', '-s']), /^160000 /m);
    assert.deepEqual((await t.h.list(t.name)).map((v) => v.message), ['edit again', 'edit', 'from before', 'deploy']);
  });

  it('keeps its own ignored files out, and the tub\'s ignored folders stay out whole', async () => {
    const t = await tub();
    await t.repo('vendor/lib');
    await writeFile(path.join(t.dir, 'vendor', 'lib', '.gitignore'), 'secret.txt\n');
    await writeFile(path.join(t.dir, 'vendor', 'lib', 'secret.txt'), 'x\n');
    await t.repo('node_modules/dep');
    await writeFile(path.join(t.dir, '.gitignore'), 'node_modules/\n');
    await t.repo('data/work');
    await t.save('deploy');
    await t.save('edit');
    assert.deepEqual(await t.files(), ['.gitignore', 'vendor/lib/.gitignore', 'vendor/lib/lib.js']);
  });

  it('has its .env files left out, but for those it tracks itself', async () => {
    const t = await tub();
    const put = async (at: string) => {
      await mkdir(path.join(t.dir, path.dirname(at)), { recursive: true });
      await writeFile(path.join(t.dir, at), 'KEY=x\n');
    };
    // A folder that is no repository, beside one: its .env is the tub's to record, as before.
    await put('plain/.env');
    await t.repo('lib', { sound: true });
    for (const f of ['lib/.env', 'lib/config/.env', 'lib/sample/.env', 'lib/sample/app.env', 'lib/deep "é"/.env', 'lib/deep "é"/more/.env']) await put(f);
    await run('git', ['-C', path.join(t.dir, 'lib'), 'add', 'sample/.env', 'deep "é"/.env']);
    await t.spoil('lib');
    // One inside it answers for itself.
    await t.repo('lib/inner', { sound: true });
    await put('lib/inner/.env');
    await put('lib/inner/a/.env');
    await run('git', ['-C', path.join(t.dir, 'lib', 'inner'), 'add', 'a/.env']);
    await t.spoil('lib/inner');
    const kept = ['lib/deep "é"/.env', 'lib/inner/a/.env', 'lib/inner/lib.js', 'lib/lib.js', 'lib/sample/.env', 'lib/sample/app.env', 'plain/.env'];
    const names = async () => (await t.h.git(t.name, ['ls-tree', '-r', '-z', '--name-only', 'refs/heads/main'])).split('\0').filter((f) => f && !['compose.yaml', 'note'].includes(f));
    await t.save('deploy');
    assert.deepEqual(await names(), kept);
    // The next version knows its files already.
    await put('lib/late/.env');
    await t.save('edit');
    assert.deepEqual(await names(), kept);
  });

  it('has its .env files left out when nothing tells what it tracks', async () => {
    const t = await tub();
    for (const [at, how] of [['none', 'gone'], ['odd', 'unreadable'], ['moved', 'elsewhere']] as const) {
      await t.repo(at, { sound: true });
      const dir = path.join(t.dir, at);
      await writeFile(path.join(dir, '.env'), 'KEY=x\n');
      await run('git', ['-C', dir, 'add', '.env']);
      if (how === 'gone') await rm(path.join(dir, '.git', 'index'));
      if (how === 'unreadable') await writeFile(path.join(dir, '.git', 'index'), 'not an index');
      if (how === 'elsewhere') {
        await rename(path.join(dir, '.git'), path.join(root, `${t.name}-store`));
        await writeFile(path.join(dir, '.git'), `gitdir: ../../${t.name}-store\n`);
      }
    }
    await t.save('deploy');
    // A .git file names the folder that tells.
    assert.deepEqual(await t.files(), ['moved/.env', 'moved/lib.js', 'none/lib.js', 'odd/lib.js']);
  });
});

describe('recording a tub\'s folder', () => {
  it('records the rest when git can\'t take a file, and tells which', async () => {
    const t = await tub();
    await t.repo('lib');
    // A link where git wants a file of its own.
    await symlink('lib.js', path.join(t.dir, 'lib', '.gitmodules'));
    const refused = ['lib/.gitmodules'];
    // Root reads everything.
    if (process.getuid!()) {
      await writeFile(path.join(t.dir, 'lib', 'shut "é"'), 'x\n', { mode: 0 });
      refused.push('lib/shut "é"');
    }
    const told: LeftOut[] = [];
    const leftOut = (left: LeftOut) => void told.push(left);
    const sha = await t.h.commit(t.name, t.dir, 'deploy', { leftOut });
    assert.equal(sha, await t.h.head(t.name));
    assert.deepEqual(await t.files(), ['lib/lib.js']);
    assert.deepEqual(told, [{ missing: refused, old: [], keys: [] }]);
    // Nothing else changed, so there is no new version, but it is still told.
    assert.equal(await t.h.commit(t.name, t.dir, 'again', { leftOut }), undefined);
    assert.equal(told.length, 2);
    await rm(path.join(t.dir, 'lib', '.gitmodules'));
    await rm(path.join(t.dir, 'lib', 'shut "é"'), { force: true });
    await t.h.commit(t.name, t.dir, 'edit', { leftOut });
    assert.equal(told.length, 2);
  });

  it('tells of a folder it can\'t open, and of files it has only an earlier copy of', { skip: !process.getuid!() && 'root reads everything' }, async () => {
    const t = await tub();
    const at = (name: string) => path.join(t.dir, name);
    for (const dir of ['shut', 'new "é"', 'data', 'open']) await mkdir(at(dir));
    for (const name of ['known', 'shut/known', 'open/known', 'data/x']) await writeFile(at(name), 'one\n');
    await t.save('deploy');
    for (const name of ['known', 'shut/known', 'shut/late', 'new "é"/file', 'open/known', 'open/late']) await writeFile(at(name), 'two\n');
    // What is never recorded is not missed.
    const closed = ['known', 'shut', 'new "é"', 'data', 'open/late'];
    for (const name of closed) await chmod(at(name), 0);
    const told: LeftOut[] = [];
    const leftOut = (left: LeftOut) => void told.push(left);
    const sha = await t.h.commit(t.name, t.dir, 'edit', { leftOut });
    for (const name of closed) await chmod(at(name), 0o700);
    assert.deepEqual(told, [{ missing: ['new "é"/', 'open/late'], old: ['known', 'shut/'], keys: [] }]);
    assert.deepEqual(await t.files(), ['known', 'open/known', 'shut/known']);
    assert.deepEqual(await Promise.all(['known', 'open/known', 'shut/known'].map((f) => t.h.git(t.name, ['show', `${sha}:${f}`]))), ['one\n', 'two\n', 'one\n']);
    assert.ok(await t.h.commit(t.name, t.dir, 'readable again', { leftOut }));
    assert.equal(told.length, 1);
  });

  it('tells of the .env files it leaves out', async () => {
    const t = await tub();
    await t.repo('lib é');
    await writeFile(path.join(t.dir, 'lib é', '.env'), 'KEY=x\n');
    await writeFile(path.join(t.dir, '.env'), 'KEY=x\n');
    const told: LeftOut[] = [];
    await t.h.commit(t.name, t.dir, 'deploy', { leftOut: (left) => told.push(left) });
    assert.deepEqual(told, [{ missing: [], old: [], keys: ['lib é/.env'] }]);
  });

  it('says what became of each', () => {
    assert.deepEqual(leftOutNotes({ missing: ['a'], old: ['b', 'c/'], keys: ['d/.env'] }), [
      'the tub\'s history has this version without a, which could not be read or recorded',
      'the tub\'s history has this version with an earlier copy of b, c/, which could not be read or recorded',
      'the tub\'s history has this version without d/.env, which may hold keys. Keep a copy: going back to this version removes it',
    ]);
    assert.deepEqual(leftOutNotes({ missing: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], old: [], keys: [] }), ['the tub\'s history has this version without a, b, c, d, e and 2 more, which could not be read or recorded']);
    assert.match(leftOutNotes({ missing: [], old: [], keys: ['a/.env', 'b/.env'] })[0]!, /removes them$/);
  });

  it('stops at a folder made to nest repositories without end', async () => {
    const t = await tub();
    const deep = (levels: number) => Array.from({ length: levels }, () => 'a').join('/');
    await t.repo(deep(30));
    for (let i = 1; i < 30; i++) await writeFile(path.join(t.dir, deep(i), '.git'), `gitdir: ${path.join(t.dir, deep(30), '.git')}\n`);
    await assert.rejects(t.save('deploy'), /too many git repositories inside each other/);
    await rm(path.join(t.dir, 'a'), { recursive: true });
    await t.save('edit');
    assert.deepEqual(await t.files(), []);
  });

  it('doesn\'t depend on the git settings of whoever runs tubd', async () => {
    const t = await tub();
    const home = path.join(root, 'home');
    await mkdir(path.join(home, '.config', 'git'), { recursive: true });
    await writeFile(path.join(home, 'ignore'), '*.log\n');
    // Where git looks without being told to.
    await writeFile(path.join(home, '.config', 'git', 'ignore'), '*.txt\n');
    await writeFile(path.join(home, '.config', 'git', 'attributes'), '*.txt text\n');
    await writeFile(path.join(t.dir, 'app.txt'), 'kept\r\n');
    await writeFile(path.join(home, '.gitconfig'), `[filter "x"]\n\tclean = tr a-z A-Z\n[core]\n\texcludesFile = ${home}/ignore\n`);
    await writeFile(path.join(t.dir, '.gitattributes'), '* filter=x\n');
    await writeFile(path.join(t.dir, 'app.log'), 'kept\n');
    const was = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    process.env.HOME = home;
    delete process.env.XDG_CONFIG_HOME;
    try {
      await t.save('deploy');
      await t.save('edit');
    } finally {
      for (const [k, v] of Object.entries(was)) if (v !== undefined) process.env[k] = v;
    }
    assert.deepEqual(await t.files(), ['.gitattributes', 'app.log', 'app.txt']);
    assert.equal(await t.h.git(t.name, ['show', 'refs/heads/main:app.txt']), 'kept\r\n');
    assert.equal(await t.h.git(t.name, ['show', 'refs/heads/main:app.log']), 'kept\n');
  });
});

describe('building a tub\'s images', () => {
  it('takes the folder as it is, without git\'s view of it', async () => {
    const t = await tub();
    const bin = path.join(root, 'bin');
    await mkdir(bin);
    await writeFile(path.join(bin, 'docker'), '#!/bin/sh\necho "git info: $BUILDX_GIT_INFO, for $TUB_NAME"\n');
    await chmod(path.join(bin, 'docker'), 0o755);
    const was = process.env.PATH;
    process.env.PATH = `${bin}:${was}`;
    try {
      const c = new TubCompose(t.name, t.dir, path.join(root, 'override.yaml'), { TUB_NAME: t.name });
      assert.equal((await c.build(['app'])).trim(), `git info: 0, for ${t.name}`);
      assert.equal((await c.runOnce('restore', 'app')).trim().split('\n').at(-1), `git info: 0, for ${t.name}`);
    } finally {
      process.env.PATH = was;
    }
  });
});
