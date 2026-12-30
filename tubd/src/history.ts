// A tub's code history: one git repository per tub under .tubd/history,
// with the tub's folder as its work tree. Every deploy, saved file and icon
// change is a commit, so any earlier version can be put back. The tub's data
// (data/, restore/), its secrets (.env) and its images are never committed:
// data goes in snapshots, and secrets stay on this machine.
//
// The same repository holds what tubd fetches from GitHub for a tub that
// follows a repo (refs/remotes/github/*), so a GitHub commit and the tub's own
// history share objects and a publish needs no second copy.
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TubError } from './errors.ts';
import { run, RunError } from './run.ts';

/** Never committed, whatever the tub says. git refuses .git spelled in any letter case, so those are left out too. */
export const NOT_COMMITTED = ['/data/', '/restore/', '/.env', '/images/', '/deployment.yaml', '.[gG][iI][tT]'];

/** Who tubd says made its commits. Readers see the actor in the message's trailer. */
const IDENTITY = { GIT_AUTHOR_NAME: 'tubd', GIT_AUTHOR_EMAIL: 'tubd@localhost', GIT_COMMITTER_NAME: 'tubd', GIT_COMMITTER_EMAIL: 'tubd@localhost' };

/** For git when it is given a tub's folder: only the settings of tubd's own repository count. */
const OWN_SETTINGS = { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };

/** A path as git writes it with core.quotePath, without the quotes: what two of them have in common stays comparable. */
const unquoted = (line: string) => line.slice(line.indexOf('\t') + 1).replace(/^"(.*)"$/, '$1');
const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };
/** The bytes of such a path. A file's name need not be text. */
const bytesOf = (p: string) => Buffer.from(p.replace(/\\([0-7]{3}|.)/g, (_, e: string) => (e.length === 3 ? String.fromCharCode(parseInt(e, 8)) : (ESCAPES[e] ?? e))), 'latin1');

/** The index of the repository in a folder: in its .git, or in the folder a .git file names. */
async function indexIn(repo: string): Promise<string | undefined> {
  let git = path.join(repo, '.git');
  const at = await stat(git).catch(() => undefined);
  if (at?.isFile() && at.size < 5000) git = path.resolve(repo, /^gitdir: (.*)/.exec(await readFile(git, 'utf8'))?.[1] ?? '');
  const index = path.join(git, 'index');
  return (await stat(index).catch(() => undefined))?.isFile() ? index : undefined;
}

/** What `git add` says of a file it goes on without. */
const NOT_TAKEN = /^error: unable to (?:add|index file) '(.*)'/m;

/** The mode git records a repository inside a folder with: a link to its commit, without its files. */
const LINK = /^160000 \S+ \d\t/;
const NO_OBJECT = '0'.repeat(40);
const EMPTY_FILE = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';
/** Repositories inside each other in a tub's folder, at most. */
const MAX_NESTED = 20;

/** Files of the tub's folder a version is made without. A folder ends in a slash. */
export interface LeftOut {
  /** git couldn't take these, and the version has nothing of them. */
  missing: string[];
  /** git couldn't take these, and the version has them as they were before. */
  old: string[];
  /** The .env files of repositories in the folder. */
  keys: string[];
}

/** The first few of a list, for a message. */
const someOf = (names: string[]): string => (names.length > 5 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', '));

/** What to tell the tub's owner of them. */
export function leftOutNotes({ missing, old, keys }: LeftOut): string[] {
  return [
    ...(missing.length ? [`the tub's history has this version without ${someOf(missing)}, which could not be read or recorded`] : []),
    ...(old.length ? [`the tub's history has this version with an earlier copy of ${someOf(old)}, which could not be read or recorded`] : []),
    ...(keys.length ? [`the tub's history has this version without ${someOf(keys)}, which may hold keys. Keep a copy: going back to this version removes ${keys.length > 1 ? 'them' : 'it'}`] : []),
  ];
}

export interface Version {
  sha: string;
  short: string;
  at: string;
  /** What happened: "Deployed (upload)", "Edited compose.yaml", "Reverted to 1a2b3c4". */
  message: string;
  /** owner, agent, github or tubd. */
  by?: string;
  /** Files this version changed, at most 50. */
  files: string[];
  /** More files changed than are listed. */
  moreFiles?: number;
  /** The GitHub commit it was deployed from. */
  github?: string;
}

export class History {
  readonly dir: string;

  constructor(stateDir: string) {
    this.dir = path.join(stateDir, 'history');
  }

  gitDir(name: string): string {
    return path.join(this.dir, `${name}.git`);
  }

  has(name: string): boolean {
    return existsSync(path.join(this.gitDir(name), 'HEAD'));
  }

  /** Runs git on the tub's repository. It never gets the tub's folder: only stage() reads that. */
  git(name: string, args: string[], opts: { env?: Record<string, string>; input?: string } = {}): Promise<string> {
    return run('git', ['--git-dir', this.gitDir(name), ...args], { env: { ...IDENTITY, GIT_TERMINAL_PROMPT: '0', ...opts.env }, input: opts.input });
  }

  /**
   * Makes the index what the tub's folder holds now, file by file. A git
   * repository in there (a vendored library, an upload, one the app made) is
   * recorded as the folder of files it is, without its .git, and only the
   * settings of tubd's own repository apply.
   *
   * git by itself keeps such a repository as a link, without its files. So no
   * link is in the index when git gets the folder.
   *
   * Returns what is not in it, or not as it is in the folder, such as a file
   * git may not read.
   */
  private async stage(name: string, tubDir: string): Promise<LeftOut> {
    const inFolder = (args: string[], mergeStderr = false) => run('git', ['--git-dir', this.gitDir(name), '--work-tree', tubDir, '-c', 'core.quotePath=true', '-c', `core.excludesFile=${os.devNull}`, '-c', `core.attributesFile=${os.devNull}`, ...args], { env: { ...OWN_SETTINGS, LC_ALL: 'C' }, mergeStderr });
    for (let round = 0; round <= MAX_NESTED; round++) {
      await this.dropLinks(name);
      // Files not in the index yet, one a line. Only a repository is listed as a folder, and what is in it is not.
      const found = (await inFolder(['ls-files', '--others', '--exclude-standard'])).split('\n').filter((line) => /\/"?$/.test(line));
      if (!found.length) {
        const said = await inFolder(['add', '-A', '--ignore-errors', '--', '.'], true).catch((err: unknown) => {
          // Exit 1: all but the files it names.
          if (err instanceof RunError && err.code === 1 && NOT_TAKEN.test(err.stderr)) return err.stderr;
          throw err;
        });
        // The app may have made one in the meantime.
        if ((await this.links(name)).length) continue;
        const keys = await this.dropKeys(name, tubDir);
        return { ...(await this.notTaken(name, said, keys)), keys };
      }
      // git takes a folder with a file in the index for an ordinary one. This file doesn't exist, so `add` drops it again.
      await this.editIndex(name, found.map((dir) => `100644 ${EMPTY_FILE} 0\t${dir.replace(/\/("?)$/, '/.tubd$1')}`));
    }
    await this.dropLinks(name);
    throw new TubError(422, 'the tub\'s folder has too many git repositories inside each other');
  }

  /** The files and folders `git add` said it could not take, by whether the index has something of them from before. */
  private async notTaken(name: string, said: string, but: string[]): Promise<{ missing: string[]; old: string[] }> {
    // It passes over a folder it can't open with a warning, and over what the index has in there with a line of its own.
    const folders = [...said.matchAll(/^warning: could not open directory '(.*\/)': /gm)].map((m) => m[1]!);
    const files = [...said.matchAll(new RegExp(NOT_TAKEN, 'gm')), ...said.matchAll(/^(?!(?:error|warning|fatal): )(.*): Permission denied$/gm)].map((m) => m[1]!);
    const all = [...new Set([...folders, ...files])].filter((f) => !but.includes(f) && !folders.some((dir) => f !== dir && f.startsWith(dir)));
    const held = all.length ? (await this.entries(name)).map((line) => bytesOf(unquoted(line)).toString()) : [];
    const has = new Set(held);
    const old = all.filter((f) => has.has(f) || (f.endsWith('/') && held.some((h) => h.startsWith(f))));
    return { missing: all.filter((f) => !old.includes(f)).sort(), old: old.sort() };
  }

  /**
   * Takes the .env files of the repositories in the tub's folder out of the
   * index: they hold keys, and a publish to GitHub would carry them. One that
   * its repository tracks is meant to be shared, and stays. Returns the others.
   */
  private async dropKeys(name: string, tubDir: string): Promise<string[]> {
    const tracked = new Map<string, Set<string>>();
    const drop: string[] = [];
    for (const line of await this.entries(name, ['--', '*/.env'])) {
      const file = unquoted(line);
      let repo = path.posix.dirname(file);
      while (repo !== '.' && !(await lstat(Buffer.concat([Buffer.from(`${tubDir}/`), bytesOf(repo), Buffer.from('/.git')])).then(() => true, () => false))) repo = path.posix.dirname(repo);
      if (repo === '.') continue;
      if (!tracked.has(repo)) tracked.set(repo, await this.tracked(name, path.join(tubDir, bytesOf(repo).toString())));
      if (!tracked.get(repo)!.has(file.slice(repo.length + 1))) drop.push(line);
    }
    await this.dropEntries(name, drop);
    return drop.map((line) => bytesOf(unquoted(line)).toString());
  }

  /** The .env files a repository in the tub's folder tracks: none when that can't be told. Only its index is read, not its settings. */
  private async tracked(name: string, repo: string): Promise<Set<string>> {
    const index = await indexIn(repo);
    return new Set(index ? (await this.entries(name, ['--', '*.env'], { ...OWN_SETTINGS, GIT_INDEX_FILE: index }).catch(() => [])).map(unquoted) : []);
  }

  /** The links to other repositories in the index. */
  private async links(name: string): Promise<string[]> {
    return (await this.entries(name)).filter((line) => LINK.test(line));
  }

  private async dropLinks(name: string): Promise<void> {
    await this.dropEntries(name, await this.links(name));
  }

  /** Takes a folder out of an index (`env` says which). */
  async forget(name: string, dir: string, env: Record<string, string>): Promise<void> {
    await this.dropEntries(name, await this.entries(name, ['--', dir], env), env);
  }

  /** What an index holds, one `<mode> <object> <stage>\t<path>` a line. git quotes the paths, so any name stays exact on the way back. */
  private async entries(name: string, only: string[] = [], env?: Record<string, string>): Promise<string[]> {
    return (await this.git(name, ['-c', 'core.quotePath=true', 'ls-files', '-s', ...only], { env })).split('\n').filter(Boolean);
  }

  private async dropEntries(name: string, entries: string[], env?: Record<string, string>): Promise<void> {
    if (entries.length) await this.editIndex(name, entries.map((line) => `0 ${NO_OBJECT}${line.slice(line.indexOf('\t'))}`), env);
  }

  /** Adds or removes (mode 0) entries by hand, without looking at any folder. */
  private async editIndex(name: string, lines: string[], env?: Record<string, string>): Promise<void> {
    await this.git(name, ['update-index', '--index-info'], { env, input: lines.join('\n') + '\n' });
  }

  /** Makes the tub's repository if it has none, and sets what is never committed. */
  async ensure(name: string, exclude: string[] = []): Promise<void> {
    const gd = this.gitDir(name);
    if (!this.has(name)) {
      await mkdir(this.dir, { recursive: true });
      await run('git', ['init', '-q', '--bare', '--initial-branch=main', gd]);
      // Line endings and file modes exactly as they are in the tub.
      await run('git', ['--git-dir', gd, 'config', 'core.autocrlf', 'false']);
      await run('git', ['--git-dir', gd, 'config', 'gc.auto', '256']);
    }
    // Rewritten every time: the tub's own export excludes can change with a deploy.
    const extra = exclude.map((p) => '/' + p.replace(/^\.?\/+/, '').replace(/\/+$/, ''));
    await mkdir(path.join(gd, 'info'), { recursive: true });
    await writeFile(path.join(gd, 'info', 'exclude'), [...NOT_COMMITTED, ...extra].join('\n') + '\n');
  }

  /**
   * Commits the tub's folder as it is now. Returns the new version, or
   * undefined when nothing changed since the last one. The same files, now
   * somebody else's or no longer, are a version of their own.
   */
  async commit(name: string, tubDir: string, message: string, opts: { by?: string; exclude?: string[]; github?: string; /** Whether it is somebody else's code. */ outside?: boolean | 'unknown'; /** Told of files the version is made without. */ leftOut?: (left: LeftOut) => void } = {}): Promise<string | undefined> {
    await this.ensure(name, opts.exclude ?? []);
    const leftOut = await this.stage(name, tubDir);
    if (Object.values(leftOut).some((files) => files.length)) opts.leftOut?.(leftOut);
    // From here on it is the index that counts: git needs no folder to make the version.
    const tree = (await this.git(name, ['write-tree'])).trim();
    const head = await this.head(name);
    if (head && tree === (await this.git(name, ['rev-parse', `${head}^{tree}`])).trim()) {
      if (typeof opts.outside !== 'boolean') return undefined;
      const was = await this.outside(name, head);
      if (was === opts.outside || (was === undefined && !opts.outside)) return undefined;
    }
    const trailers = [`Tubd-By: ${opts.by ?? 'tubd'}`, ...(opts.github ? [`Tubd-GitHub: ${opts.github}`] : []), ...(opts.outside !== undefined ? [`Tubd-Outside: ${opts.outside}`] : [])];
    const sha = (await this.git(name, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-F', '-'], { input: `${message.trim()}\n\n${trailers.join('\n')}\n` })).trim();
    await this.git(name, ['update-ref', 'refs/heads/main', sha, head ?? NO_OBJECT]);
    // As `git commit` does: packs the repository in the background once enough has been added (gc.auto).
    await this.git(name, ['gc', '--auto', '--quiet']).catch(() => undefined);
    return sha;
  }

  /** Whether one of the tub's own versions was somebody else's code; undefined when it is from before that was kept. */
  async outside(name: string, sha: string): Promise<boolean | 'unknown' | undefined> {
    const said = (await this.git(name, ['log', '-1', '--format=%(trailers:key=Tubd-Outside,valueonly)', sha])).trim();
    return said === 'true' ? true : said === 'false' ? false : said === 'unknown' ? said : undefined;
  }

  async head(name: string): Promise<string | undefined> {
    if (!this.has(name)) return undefined;
    return this.git(name, ['rev-parse', '-q', '--verify', 'refs/heads/main^{commit}']).then((s) => s.trim() || undefined, () => undefined);
  }

  /** The newest versions first. */
  async list(name: string, limit = 50): Promise<Version[]> {
    if (!(await this.head(name))) return [];
    const out = await this.git(name, [
      'log', 'refs/heads/main', `-n${Math.max(1, Math.min(limit, 500))}`, '--name-only', '-z',
      '--format=%x1e%H%x1f%h%x1f%aI%x1f%s%x1f%(trailers:key=Tubd-By,valueonly,separator=)%x1f%(trailers:key=Tubd-GitHub,valueonly,separator=)%x1f',
    ]);
    return out.split('\x1e').filter((r) => r.trim()).map((rec) => {
      const [sha, short, at, message, by, github, rest = ''] = rec.split('\x1f');
      const files = rest.split('\0').map((f) => f.trim()).filter(Boolean);
      return {
        sha: sha!, short: short!, at: at!, message: message!,
        ...(by?.trim() ? { by: by.trim() } : {}),
        ...(github?.trim() ? { github: github.trim() } : {}),
        files: files.slice(0, 50),
        ...(files.length > 50 ? { moreFiles: files.length - 50 } : {}),
      };
    });
  }

  /**
   * The full id of the version `ref` (a sha or a prefix of one), or a 404. A
   * commit fetched from GitHub is none: what it says of itself is its author's.
   */
  async resolve(name: string, ref: string): Promise<string> {
    if (!/^[0-9a-f]{4,40}$/i.test(ref)) throw new TubError(400, 'a version is a commit id from GET /v1/tubs/<name>/history');
    const sha = await this.git(name, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).then((s) => s.trim(), () => '');
    const own = sha && (await this.git(name, ['merge-base', '--is-ancestor', sha, 'refs/heads/main']).then(() => true, () => false));
    if (!own) throw new TubError(404, `no version ${ref} in ${name}'s history`);
    return sha;
  }

  /** Writes the files of a commit (or `tree` inside it) into `dest`, which must exist. */
  async extract(name: string, treeish: string, dest: string): Promise<void> {
    const tar = path.join(dest, '..', `${path.basename(dest)}.tar`);
    try {
      await this.git(name, ['archive', '--format=tar', '-o', tar, treeish]);
      await run('tar', ['-xf', tar, '-C', dest]);
    } finally {
      await rm(tar, { force: true });
    }
  }

  async remove(name: string): Promise<void> {
    await rm(this.gitDir(name), { recursive: true, force: true });
  }

  /** Tubs with a history, for cleanup. */
  async names(): Promise<string[]> {
    const entries = await readdir(this.dir).catch(() => [] as string[]);
    return entries.filter((e) => e.endsWith('.git')).map((e) => e.slice(0, -4));
  }
}
