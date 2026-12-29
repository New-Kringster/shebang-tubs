// A log for every deploy: what tubd did, step by step, with the build's and
// docker compose's own output, kept per tub (the last KEEP). The dashboard
// and agents read it to see why a deploy failed without asking anyone.
//
// <state>/deploys/<tub>/<id>.log holds the text; <id>.json what it was and
// how it ended. A deploy still running has no `finishedAt`. A preview that is
// gone keeps its deploys under the tub it previewed, in <tub>/ended/.
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

export const KEEP_DEPLOYS = 20;
/** How many previews that are gone a tub remembers. */
export const KEEP_ENDED = 10;
/** The most one log keeps; output past it is cut from the middle. */
const MAX_LOG = 2 * 1024 * 1024;

export interface DeployRecord {
  id: string;
  tub: string;
  /** What the history says happened ("Deployed an upload", "Deployed abc1234 from GitHub"). */
  message: string;
  by?: string;
  startedAt: string;
  finishedAt?: string;
  ok?: boolean;
  /** Why it failed. */
  error?: string;
  /** The version it put in place. */
  version?: string;
  /** Services built. */
  built?: string[];
  /** The commit it ran, when it came from GitHub. */
  git?: { branch: string; sha: string; at?: string; subject?: string };
  /** A preview: the commit where its branch left the followed one. */
  base?: { sha: string; at: string };
  /** Code that ran before (a revert, a redeploy, a branch's build): the version put back, and when that code first ran. */
  code?: { version?: string; at: string; title?: string };
  /** Published from a branch: whose build it was. */
  from?: { branch: string; sha: string; pr?: number; url?: string };
}

/** Where a deploy's code came from. */
export type DeployFacts = Pick<DeployRecord, 'git' | 'base' | 'code' | 'from'>;

/** A branch whose preview is gone, and how it ended. */
export interface EndedBranch {
  /** The preview tub it ran as. */
  tub: string;
  branch: string;
  how: 'merged' | 'closed' | 'stopped';
  at: string;
  /** The deploy of the followed branch that holds it, when that was already known. */
  into?: string;
  pr?: number;
  url?: string;
  fork?: boolean;
  title?: string;
}

/** One deploy's log, open while it runs. */
export interface DeployWriter {
  readonly id: string;
  /** A step, in tubd's words. */
  step(text: string): void;
  /** Output from a command, as it arrives. */
  output(chunk: string): void;
  finish(result: { ok: true; version?: string; built?: string[] } | { ok: false; error: string }): Promise<DeployRecord>;
  /** Forgets it: a deploy that is tried again later, and didn't fail. */
  drop(): Promise<void>;
}

/** A deploy's record, among a tub's files. */
const DEPLOY_FILE = /^[0-9TZ]+-[0-9a-f]{4}\.json$/;

/** When the last deploy started here, so the next id is always later. */
let lastStart = 0;

export class DeployLogs {
  private readonly dir: string;

  constructor(stateDir: string) {
    this.dir = path.join(stateDir, 'deploys');
  }

  private tubDir(tub: string): string {
    return path.join(this.dir, tub);
  }

  /** Closes what was running when tubd stopped: nothing is deploying as it starts. */
  async init(): Promise<void> {
    for (const tub of await readdir(this.dir).catch(() => [] as string[])) {
      for (const r of await this.list(tub)) {
        if (r.finishedAt) continue;
        const file = path.join(this.tubDir(tub), r.id);
        const last = await stat(`${file}.log`).then((s) => s.mtime.toISOString(), () => r.startedAt);
        const error = 'The Tubs server restarted during this deploy';
        await appendFile(`${file}.log`, `\nFailed: ${error}\n`).catch(() => undefined);
        await writeFile(`${file}.json`, JSON.stringify({ ...r, finishedAt: last, ok: false, error }) + '\n').catch(() => undefined);
      }
    }
  }

  /** Starts a deploy's log. Writing never fails the deploy: a log that can't be written is lost, nothing else. */
  async start(tub: string, message: string, by?: string, facts: DeployFacts = {}): Promise<DeployWriter> {
    // Milliseconds, never repeated: ids sort in the order deploys started, even two in one second.
    lastStart = Math.max(Date.now(), lastStart + 1);
    const id = `${new Date(lastStart).toISOString().replace(/[-:.]/g, '')}-${randomBytes(2).toString('hex')}`;
    const dir = this.tubDir(tub);
    const rec: DeployRecord = { id, tub, message, ...(by ? { by } : {}), startedAt: new Date().toISOString(), ...facts };
    await mkdir(dir, { recursive: true }).catch(() => undefined);
    await writeFile(path.join(dir, `${id}.json`), JSON.stringify(rec) + '\n').catch(() => undefined);
    const logFile = path.join(dir, `${id}.log`);
    let size = 0;
    let cut = false;
    // Appends one after another, in order.
    let chain = writeFile(logFile, '').catch(() => undefined);
    const write = (text: string) => {
      if (size > MAX_LOG) {
        if (!cut) {
          cut = true;
          chain = chain.then(() => appendFile(logFile, '\n[the rest of the output is too long to keep]\n')).catch(() => undefined);
        }
        return;
      }
      size += text.length;
      chain = chain.then(() => appendFile(logFile, text)).catch(() => undefined);
    };
    const time = () => new Date().toISOString().slice(11, 19);
    return {
      id,
      step: (text) => write(`\n${time()}  ${text}\n`),
      output: (chunk) => write(chunk),
      finish: async (result) => {
        write(result.ok ? `\n${time()}  Done\n` : `\n${time()}  Failed: ${result.error}\n`);
        await chain;
        const done: DeployRecord = {
          ...rec,
          finishedAt: new Date().toISOString(),
          ok: result.ok,
          ...(result.ok ? { ...(result.version ? { version: result.version } : {}), ...(result.built?.length ? { built: result.built } : {}) } : { error: result.error }),
        };
        await writeFile(path.join(dir, `${id}.json`), JSON.stringify(done) + '\n').catch(() => undefined);
        await this.prune(tub).catch(() => undefined);
        return done;
      },
      drop: async () => {
        await chain;
        for (const file of [logFile, path.join(dir, `${id}.json`)]) await rm(file, { force: true }).catch(() => undefined);
      },
    };
  }

  /** A tub's deploys, newest first. */
  async list(tub: string, limit = KEEP_DEPLOYS + 1): Promise<DeployRecord[]> {
    return this.read(this.tubDir(tub), limit);
  }

  private async read(dir: string, limit = KEEP_DEPLOYS + 1): Promise<DeployRecord[]> {
    const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => DEPLOY_FILE.test(f)).sort().reverse().slice(0, limit);
    const out: DeployRecord[] = [];
    for (const f of files) {
      try {
        out.push(JSON.parse(await readFile(path.join(dir, f), 'utf8')) as DeployRecord);
      } catch {
        // half written: skip it
      }
    }
    return out;
  }

  /** One deploy and its log; `latest` for the newest. Also one of a preview that is gone. */
  async get(tub: string, id: string): Promise<DeployRecord & { log: string }> {
    const want = id === 'latest' ? (await this.list(tub, 1))[0]?.id : id;
    if (!want || !/^[0-9TZ]+-[0-9a-f]{4}$/.test(want)) throw new TubError(404, `${tub} has no deploy ${id}`);
    for (const dir of [this.tubDir(tub), ...(await this.endedDirs(tub))]) {
      const rec = await readFile(path.join(dir, `${want}.json`), 'utf8').catch(() => undefined);
      if (rec === undefined) continue;
      const log = await readFile(path.join(dir, `${want}.log`), 'utf8').catch(() => '');
      return { ...(JSON.parse(rec) as DeployRecord), log };
    }
    throw new TubError(404, `${tub} has no deploy ${id}`);
  }

  /** Forgets a deleted tub's deploys. */
  async remove(tub: string): Promise<void> {
    await rm(this.tubDir(tub), { recursive: true, force: true });
  }

  /** Moves a preview's deploys under the tub it previewed, with how its branch ended. */
  async archive(parent: string, end: EndedBranch): Promise<void> {
    if (!(await this.list(end.tub, 1)).length) return this.remove(end.tub);
    const root = path.join(this.tubDir(parent), 'ended');
    const dir = path.join(root, `${String(Date.now()).padStart(14, '0')}-${end.tub}`);
    await mkdir(root, { recursive: true });
    await rename(this.tubDir(end.tub), dir);
    await writeFile(path.join(dir, 'branch.json'), JSON.stringify(end) + '\n');
    for (const old of (await this.endedDirs(parent)).slice(KEEP_ENDED)) await rm(old, { recursive: true, force: true });
  }

  /** The branches whose previews are gone, the last to go first, each with its deploys. */
  async ended(parent: string): Promise<(EndedBranch & { records: DeployRecord[] })[]> {
    const out: (EndedBranch & { records: DeployRecord[] })[] = [];
    for (const dir of await this.endedDirs(parent)) {
      try {
        out.push({ ...(JSON.parse(await readFile(path.join(dir, 'branch.json'), 'utf8')) as EndedBranch), records: await this.read(dir) });
      } catch {
        // half written: skip it
      }
    }
    return out;
  }

  private async endedDirs(parent: string): Promise<string[]> {
    const root = path.join(this.tubDir(parent), 'ended');
    // Named by when they were kept.
    return (await readdir(root).catch(() => [] as string[])).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((d) => path.join(root, d));
  }

  private async prune(tub: string): Promise<void> {
    const ids = (await readdir(this.tubDir(tub))).filter((f) => DEPLOY_FILE.test(f)).map((f) => f.slice(0, -5)).sort().reverse();
    const old = ids.slice(KEEP_DEPLOYS);
    if (!old.length) return;
    // What runs now stays, however many have failed since.
    const good = (await this.read(this.tubDir(tub), ids.length)).find((r) => r.ok)?.id;
    for (const id of old) {
      if (id === good) continue;
      await rm(path.join(this.tubDir(tub), `${id}.json`), { force: true });
      await rm(path.join(this.tubDir(tub), `${id}.log`), { force: true });
    }
  }
}
