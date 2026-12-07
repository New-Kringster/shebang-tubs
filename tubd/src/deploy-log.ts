// A log for every deploy: what tubd did, step by step, with the build's and
// docker compose's own output, kept per tub (the last KEEP). The dashboard
// and agents read it to see why a deploy failed without asking anyone.
//
// <state>/deploys/<tub>/<id>.log holds the text; <id>.json what it was and
// how it ended. A deploy still running has no `finishedAt`.
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

export const KEEP_DEPLOYS = 20;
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
}

/** One deploy's log, open while it runs. */
export interface DeployWriter {
  readonly id: string;
  /** A step, in tubd's words. */
  step(text: string): void;
  /** Output from a command, as it arrives. */
  output(chunk: string): void;
  finish(result: { ok: true; version?: string; built?: string[] } | { ok: false; error: string }): Promise<DeployRecord>;
}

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

  /** Starts a deploy's log. Writing never fails the deploy: a log that can't be written is lost, nothing else. */
  async start(tub: string, message: string, by?: string): Promise<DeployWriter> {
    // Milliseconds, never repeated: ids sort in the order deploys started, even two in one second.
    lastStart = Math.max(Date.now(), lastStart + 1);
    const id = `${new Date(lastStart).toISOString().replace(/[-:.]/g, '')}-${randomBytes(2).toString('hex')}`;
    const dir = this.tubDir(tub);
    const rec: DeployRecord = { id, tub, message, ...(by ? { by } : {}), startedAt: new Date().toISOString() };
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
    };
  }

  /** A tub's deploys, newest first. */
  async list(tub: string, limit = KEEP_DEPLOYS): Promise<DeployRecord[]> {
    const files = (await readdir(this.tubDir(tub)).catch(() => [] as string[])).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, limit);
    const out: DeployRecord[] = [];
    for (const f of files) {
      try {
        out.push(JSON.parse(await readFile(path.join(this.tubDir(tub), f), 'utf8')) as DeployRecord);
      } catch {
        // half written: skip it
      }
    }
    return out;
  }

  /** One deploy and its log; `latest` for the newest. */
  async get(tub: string, id: string): Promise<DeployRecord & { log: string }> {
    const want = id === 'latest' ? (await this.list(tub, 1))[0]?.id : id;
    if (!want || !/^[0-9TZ]+-[0-9a-f]{4}$/.test(want)) throw new TubError(404, `${tub} has no deploy ${id}`);
    const rec = await readFile(path.join(this.tubDir(tub), `${want}.json`), 'utf8').catch(() => {
      throw new TubError(404, `${tub} has no deploy ${id}`);
    });
    const log = await readFile(path.join(this.tubDir(tub), `${want}.log`), 'utf8').catch(() => '');
    return { ...(JSON.parse(rec) as DeployRecord), log };
  }

  /** Forgets a deleted tub's deploys. */
  async remove(tub: string): Promise<void> {
    await rm(this.tubDir(tub), { recursive: true, force: true });
  }

  private async prune(tub: string): Promise<void> {
    const ids = (await readdir(this.tubDir(tub))).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort().reverse();
    for (const id of ids.slice(KEEP_DEPLOYS)) {
      await rm(path.join(this.tubDir(tub), `${id}.json`), { force: true });
      await rm(path.join(this.tubDir(tub), `${id}.log`), { force: true });
    }
  }
}
