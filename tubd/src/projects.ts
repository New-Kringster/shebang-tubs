// Projects across instances (0.50): tubs that name the same project in
// tub.yaml, on this instance or on another one on the same mesh head. tubd
// tells the head each tub's project with the machine token the tub's sidecar
// keeps; the head then gives every part its siblings by tub name (`db` as well
// as `db-home`), and lists them all for the project view. Nothing here is
// stored: at start tubd tells the head again, which changes nothing it knew.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

/** One of this instance's tubs, as projects need it. */
export interface LocalPart {
  tub: string;
  project?: string;
  /** A gateway to the project's shared files: it reads the share but is no part (no name for its siblings). */
  role?: 'gateway';
  /** tubd runs it for the project's shared files. */
  system?: 'store' | 'gateway';
  /** Volumes it shares with the project's other parts. */
  shared?: string[];
  /** Its machine on a mesh head: the head's address, the sidecar's folder (its token is in state.json there). */
  head?: { server: string; dir: string };
  services: { state: string }[];
}

/** What a mesh head says about a machine's project (GET /hub/v1/node/project). */
export interface HeadProject {
  project: string | null;
  parts: { part: string; place?: string; machine: string; address: string; online: boolean; lastHandshakeAt?: string; self: boolean }[];
  clashes: string[];
  /** The project's shared files: where they live, whether the head hears from the store. */
  share?: { home?: string; machine: string | null; online: boolean; stale: boolean };
}

/** Calls the head as a machine, with that machine's token. A head that doesn't know projects answers 501. */
export type HeadCall = (server: string, token: string, method: 'GET' | 'PUT', body?: unknown) => Promise<HeadProject>;

export interface ProjectPart {
  /** The tub's name, which is how the other parts reach it. */
  part: string;
  /** The instance it runs on. */
  place?: string;
  /** It runs on this instance. */
  here: boolean;
  /** Here: running, partly running or stopped. */
  state?: 'running' | 'partial' | 'stopped';
  /** tubd runs it for the project's shared files: the store that holds them, or the gateway here to it. */
  system?: 'store' | 'gateway';
  /** Volumes it shares with the project's other parts. */
  shared?: string[];
  /** Its machine on the mesh, its address there, and whether the head hears from it. */
  machine?: string;
  address?: string;
  online?: boolean;
  lastHandshakeAt?: string;
}

export interface ProjectInfo {
  name: string;
  /** Here first, then the other instances', by place and name. */
  parts: ProjectPart[];
  /** Part names two machines share: neither is reachable by that name until one tub is renamed. */
  clashes: string[];
  /** The project's shared files: the instance they live on, whether the head hears from their store (stale: it left). */
  share?: { home?: string; online: boolean; stale: boolean };
  /** Why parts on other instances aren't shown, when they can't be. */
  note?: string;
}

export interface ProjectDeps {
  local: () => Promise<LocalPart[]>;
  /** This instance's name, which the other instances show as where a part runs. */
  place: () => string;
  call: HeadCall;
  log?: (m: string) => void;
}

const RETRY_MS = 15_000;
const RETRIES = 20;
const CACHE_MS = 10_000;
/** How long a head that doesn't know projects is left alone. */
const UNSUPPORTED_MS = 60 * 60_000;

export function stateOf(services: { state: string }[]): 'running' | 'partial' | 'stopped' {
  const up = services.filter((s) => s.state === 'running').length;
  return up === 0 ? 'stopped' : up === services.length ? 'running' : 'partial';
}

export class Projects {
  /** What each tub's machine was last told, as a hash of token, head and project: a new machine is told again. */
  private told = new Map<string, string>();
  private unsupported = new Map<string, number>();
  private cache = new Map<string, { at: number; v: HeadProject }>();
  private retry?: ReturnType<typeof setTimeout>;
  private running?: Promise<number>;

  private readonly deps: ProjectDeps;

  constructor(deps: ProjectDeps) {
    this.deps = deps;
  }

  private async token(dir: string): Promise<string | undefined> {
    const s = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8').catch(() => '{}')) as { token?: unknown };
    return typeof s.token === 'string' && s.token ? s.token : undefined;
  }

  /**
   * Tells the head each tub's project it hasn't been told yet. Returns how
   * many tubs in a project are still waiting (a sidecar not joined yet, a head
   * out of reach).
   */
  sync(): Promise<number> {
    this.running ??= this.syncNow().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async syncNow(): Promise<number> {
    let waiting = 0;
    const place = this.deps.place();
    for (const p of await this.deps.local()) {
      if (!p.head) {
        this.told.delete(p.tub);
        continue;
      }
      const server = p.head.server;
      if ((this.unsupported.get(server) ?? 0) > Date.now()) continue;
      const token = await this.token(p.head.dir);
      if (!token) {
        if (p.project) waiting++;
        continue;
      }
      const want = p.project ? { name: p.project, part: p.tub, place, ...(p.role ? { role: p.role } : {}) } : { name: null };
      const key = createHash('sha256').update(`${token}\n${server}\n${JSON.stringify(want)}`).digest('hex');
      if (this.told.get(p.tub) === key) continue;
      try {
        await this.deps.call(server, token, 'PUT', want);
        this.told.set(p.tub, key);
        this.cache.clear();
      } catch (err) {
        if (err instanceof TubError && err.status === 501) {
          this.unsupported.set(server, Date.now() + UNSUPPORTED_MS);
          this.deps.log?.(`projects: ${err.message}`);
        } else {
          if (p.project) waiting++;
          this.deps.log?.(`projects: couldn't tell the mesh head ${p.tub}'s project: ${(err as Error).message}`);
        }
      }
    }
    return waiting;
  }

  /** Syncs now, and again every 15 s while a tub waits (a sidecar takes a moment to join), for up to 5 minutes. */
  kick(): void {
    clearTimeout(this.retry);
    let tries = 0;
    const run = () => {
      this.sync()
        .then((waiting) => {
          if (waiting && ++tries < RETRIES) {
            this.retry = setTimeout(run, RETRY_MS);
            this.retry.unref?.();
          }
        })
        .catch((e: Error) => this.deps.log?.(`projects: ${e.message}`));
    };
    run();
  }

  stop(): void {
    clearTimeout(this.retry);
  }

  /** Every project a tub here is part of, with all its parts. */
  async list(): Promise<ProjectInfo[]> {
    const local = await this.deps.local();
    const names = [...new Set(local.map((p) => p.project).filter((n): n is string => !!n))].sort();
    return Promise.all(names.map((n) => this.build(n, local)));
  }

  async get(name: string): Promise<ProjectInfo> {
    const local = await this.deps.local();
    if (!local.some((p) => p.project === name)) throw new TubError(404, `no tub here is part of a project named ${name} (tub.yaml project: ${name})`);
    return this.build(name, local);
  }

  private async ask(name: string, p: LocalPart): Promise<HeadProject> {
    const hit = this.cache.get(name);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.v;
    const token = await this.token(p.head!.dir);
    if (!token) throw new TubError(409, `${p.tub} hasn't joined the mesh head yet`);
    const v = await this.deps.call(p.head!.server, token, 'GET');
    this.cache.set(name, { at: Date.now(), v });
    return v;
  }

  private async build(name: string, local: LocalPart[]): Promise<ProjectInfo> {
    const place = this.deps.place();
    const mine = local.filter((p) => p.project === name);
    const parts: ProjectPart[] = mine.map((p) => ({ part: p.tub, place, here: true, state: stateOf(p.services), ...(p.system ? { system: p.system } : {}), ...(p.shared?.length ? { shared: p.shared } : {}) }));
    let note: string | undefined;
    let head: HeadProject | undefined;
    const asker = mine.find((p) => p.head);
    if (!asker) {
      note = 'No part here is on a mesh head, so parts on other instances can\'t be seen or reached. Switch the mesh on in Settings > Mesh.';
    } else {
      try {
        head = await this.ask(name, asker);
        if (head.project !== name) {
          head = undefined;
          note = 'The mesh head is being told about this project; parts on other instances show in a moment.';
          this.kick();
        }
      } catch (err) {
        note =
          err instanceof TubError && err.status === 501
            ? 'This mesh head doesn\'t know projects yet, so parts on other instances can\'t be seen or reached by name.'
            : `Couldn't ask the mesh head about parts on other instances: ${(err as Error).message}`;
      }
    }
    for (const hp of head?.parts ?? []) {
      const seen = { machine: hp.machine, address: hp.address, online: hp.online, ...(hp.lastHandshakeAt ? { lastHandshakeAt: hp.lastHandshakeAt } : {}) };
      const here = parts.find((x) => x.here && x.part === hp.part && (hp.self || hp.place === place));
      if (here && !here.machine) Object.assign(here, seen);
      else parts.push({ part: hp.part, ...(hp.place ? { place: hp.place } : {}), here: false, ...seen });
    }
    parts.sort((a, b) => Number(b.here) - Number(a.here) || (a.place ?? '').localeCompare(b.place ?? '') || a.part.localeCompare(b.part));
    const sh = head?.share;
    return { name, parts, clashes: head?.clashes ?? [], ...(sh ? { share: { ...(sh.home ? { home: sh.home } : {}), online: sh.online, stale: sh.stale } } : {}), ...(note ? { note } : {}) };
  }
}
