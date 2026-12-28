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
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import { run, RunError } from './run.ts';

/** Never committed, whatever the tub says. */
export const NOT_COMMITTED = ['/data/', '/restore/', '/.env', '/images/', '/deployment.yaml', '.git'];

/** Who tubd says made its commits. Readers see the actor in the message's trailer. */
const IDENTITY = { GIT_AUTHOR_NAME: 'tubd', GIT_AUTHOR_EMAIL: 'tubd@localhost', GIT_COMMITTER_NAME: 'tubd', GIT_COMMITTER_EMAIL: 'tubd@localhost' };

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

  /** Runs git on the tub's repository, with `tubDir` as the work tree when given. */
  git(name: string, args: string[], opts: { tubDir?: string; env?: Record<string, string>; input?: string } = {}): Promise<string> {
    const base = ['--git-dir', this.gitDir(name), ...(opts.tubDir ? ['--work-tree', opts.tubDir] : [])];
    return run('git', [...base, ...args], { env: { ...IDENTITY, GIT_TERMINAL_PROMPT: '0', ...opts.env }, input: opts.input });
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
  async commit(name: string, tubDir: string, message: string, opts: { by?: string; exclude?: string[]; github?: string; /** Whether it is somebody else's code. */ outside?: boolean | 'unknown' } = {}): Promise<string | undefined> {
    await this.ensure(name, opts.exclude ?? []);
    await this.git(name, ['add', '-A', '--', '.'], { tubDir });
    const head = await this.head(name);
    if (head) {
      const changed = await this.git(name, ['diff', '--cached', '--quiet', 'HEAD'], { tubDir }).then(() => false, (e: unknown) => {
        if (e instanceof RunError && e.code === 1) return true;
        throw e;
      });
      if (!changed) {
        if (typeof opts.outside !== 'boolean') return undefined;
        const was = await this.outside(name, head);
        if (was === opts.outside || (was === undefined && !opts.outside)) return undefined;
      }
    }
    const trailers = [`Tubd-By: ${opts.by ?? 'tubd'}`, ...(opts.github ? [`Tubd-GitHub: ${opts.github}`] : []), ...(opts.outside !== undefined ? [`Tubd-Outside: ${opts.outside}`] : [])];
    await this.git(name, ['commit', '-q', '--no-verify', '--allow-empty', '-F', '-'], { tubDir, input: `${message}\n\n${trailers.join('\n')}\n` });
    return this.head(name);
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
