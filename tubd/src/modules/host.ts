// Runs the modules: starts, stops and replaces each while the others go on, and keeps the owner's choice of which are on.
import { mkdirSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { Action, Registry } from '../actions/registry.ts';
import { need } from '../actions/util.ts';
import { TubError } from '../errors.ts';
import type { Module, ModuleContext } from '../module.ts';

/** The host never looks inside what a module's start returned. */
export type AnyModule = Module<any>;
export type ModuleState = 'off' | 'starting' | 'on' | 'stopping' | 'failed';

export interface ModuleView {
  id: string;
  title: string;
  about: string;
  /** Turned on and off elsewhere: only of interest here while it isn't running. */
  ownSwitch?: true;
  /** What the owner chose. */
  on: boolean;
  state: ModuleState;
  /** Why it failed. */
  reason?: string;
  /** What turning it off touches, and what happens to that. */
  losing?: string;
  without?: string;
}

/** How long work under way gets to finish before a module stops. */
const DRAIN_MS = 5000;
/** How long a start, or undoing one thing, may take. */
const STEP_MS = 30_000;

/** A module's actions as the registry has them: each goes through the host, so it answers only while its module is on. */
export function moduleActions(m: AnyModule): Action[] {
  return m.actions.map((a) => ({
    ...a, module: m.id,
    run: (input, ctx, deps) => need(deps.modules, `${m.title} unavailable`).call(m, (self) => a.run(input, ctx, self)),
  }));
}

/** A reason as a sentence of its own, after another one. */
const sentence = (reason = ''): string => reason.charAt(0).toUpperCase() + reason.slice(1);

const within = async <T>(ms: number, what: string, work: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`${what} took longer than ${ms / 1000} seconds`)), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
};

/** One run of a module, from its start to its stop: what it added, and the work going on in it. */
class Life {
  private undos: (() => unknown)[] = [];
  private busy = 0;
  private idle?: () => void;
  /** No new work: it is stopping. */
  closing = false;
  private over = false;

  /** Throws once it has stopped, so a start that outlived its time can't leave anything behind. */
  check(): void {
    if (this.over) throw new Error('it has stopped');
  }

  add(undo: () => unknown): void {
    this.check();
    this.undos.push(undo);
  }

  /** Counts something under way. The returned function says it is through. */
  enter(): () => void {
    this.busy++;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      if (!--this.busy) this.idle?.();
    };
  }

  /** Waits for what is under way, this long at most. */
  async drain(ms: number): Promise<void> {
    this.closing = true;
    if (!this.busy) return;
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((ok) => { this.idle = ok; timer = setTimeout(ok, ms); });
    clearTimeout(timer);
  }

  /** Takes over what an earlier run could not undo. It goes last at the stop. */
  inherit(from: Life): void {
    this.undos.unshift(...from.undos);
    from.undos = [];
  }

  /** Undoes everything, last first. What fails stays, for another try, and its reasons are returned. */
  async undo(): Promise<string[]> {
    this.closing = this.over = true;
    const failed: string[] = [], again: (() => unknown)[] = [];
    for (const undo of this.undos.toReversed()) {
      try {
        await within(STEP_MS, 'Stopping', Promise.resolve().then(undo));
      } catch (err) {
        failed.push((err as Error).message);
        again.unshift(undo);
      }
    }
    this.undos = again;
    return failed;
  }
}

interface Entry {
  module: AnyModule;
  on: boolean;
  state: ModuleState;
  reason?: string;
  self?: object;
  life?: Life;
  /** The last change asked for: the next one waits for it. */
  queue: Promise<unknown>;
}

export interface HostOptions {
  stateDir: string;
  /** What the core offers modules, by name. */
  services: Record<string, unknown>;
  registry: Pick<Registry, 'replace' | 'check'>;
  drainMs?: number;
}

export class ModuleHost {
  private readonly entries = new Map<string, Entry>();
  private readonly file: string;
  private readonly opts: HostOptions;
  private damaged = false;
  private saving: Promise<unknown> = Promise.resolve();

  constructor(opts: HostOptions) {
    this.opts = opts;
    this.file = path.join(opts.stateDir, 'modules.json');
  }

  /** Starts every module the owner hasn't turned off. One that fails says why and holds nothing up. */
  async init(modules: readonly AnyModule[]): Promise<void> {
    const chosen = await this.read();
    for (const module of modules) {
      this.entries.set(module.id, { module, on: chosen ? chosen[module.id] !== false : false, state: 'off', queue: Promise.resolve() });
    }
    await Promise.all([...this.entries.values()].map((e) => {
      if (this.damaged) return this.fail(e, 'Tubs couldn’t read which features are on (.tubd/modules.json). Turn on the ones you use.');
      return e.on ? this.turn(e, () => this.start(e)).catch(() => undefined) : undefined;
    }));
    // Not waited for: Tubs starts whether or not Docker answers.
    for (const e of this.entries.values()) if (!e.on) void this.turn(e, () => this.clear(e));
  }

  list(): ModuleView[] {
    return [...this.entries.values()].map((e) => this.view(e));
  }

  /** Turns a module on or off, and answers once it is. Asking for what a failed one should be tries again. */
  async set(id: string, on: boolean, by: { owner: boolean } = { owner: true }): Promise<ModuleView> {
    const e = this.entry(id);
    return this.turn(e, async () => {
      if (on && !e.on && e.module.ownerOnly && !by.owner) throw new TubError(403, this.off(id) ?? `Only the owner can turn on ${e.module.title}.`);
      if (e.on !== on || this.damaged) {
        const was = e.on;
        e.on = on;
        try { await this.save(); } catch (err) { e.on = was; throw err; }
      }
      if (on && e.state !== 'on') await this.start(e);
      if (!on && e.state !== 'off') await this.stop(e);
      return this.view(e);
    });
  }

  /**
   * Puts another copy of a module in place of the one here. The old one goes on until the new one's actions are known to
   * fit, and comes back if the new one doesn't start.
   */
  async replace(id: string, next: AnyModule): Promise<ModuleView> {
    const e = this.entry(id);
    return this.turn(e, async () => {
      if (next.id !== id) throw new TubError(400, `That is ${next.id}, not ${id}.`);
      this.opts.registry.check(id, moduleActions(next));
      const before = e.module, wasOn = e.state === 'on';
      const use = (module: AnyModule) => {
        e.module = module;
        this.opts.registry.replace(id, moduleActions(module));
      };
      try {
        if (wasOn) await this.stop(e);
        use(next);
        if (e.on) await this.start(e);
      } catch (err) {
        use(before);
        if (wasOn) await this.start(e);
        throw err;
      }
      return this.view(e);
    });
  }

  /** Why a module's actions don't answer now, or undefined when they do. */
  off(id: string): string | undefined {
    const e = this.entries.get(id);
    if (!e) return 'This feature is not part of this Tubs.';
    const { title, ownerOnly } = e.module;
    switch (e.state) {
      case 'on': return undefined;
      case 'starting': return `${title} is starting. Try again in a moment.`;
      case 'stopping': return `${title} is turning off.`;
      case 'failed': return `${title} isn’t running. ${sentence(e.reason)}`;
      case 'off': return `${title} is off. ${ownerOnly ? 'Only the owner can turn it on, in Settings.' : 'Turn it on in Settings or with module.set.'}`;
    }
  }

  /** Runs `fn` with a module that is on, and keeps it on until `fn` is through. */
  async call<T>(m: AnyModule, fn: (self: never) => Promise<T> | T): Promise<T> {
    const why = this.off(m.id), e = this.entries.get(m.id);
    if (why || !e?.life) throw new TubError(409, why ?? 'This feature is off.');
    // Another copy took over while the request was still coming in: this one's code doesn't know what that one started.
    if (e.module !== m) throw new TubError(409, `${m.title} was just updated. Try again.`);
    const done = e.life.enter();
    try { return await fn(e.self as never); } finally { done(); }
  }

  /** Stops every module, last first, without changing what the owner chose. */
  async close(): Promise<void> {
    for (const e of [...this.entries.values()].toReversed()) await this.turn(e, () => this.stop(e)).catch(() => undefined);
  }

  private entry(id: string): Entry {
    const e = this.entries.get(id);
    if (!e) throw new TubError(404, `No feature called ${id}.`);
    return e;
  }

  private view(e: Entry): ModuleView {
    const { id, title, about, ownSwitch, without = 'will stop working.' } = e.module;
    let losing: string | undefined;
    if (e.state === 'on') {
      try { losing = e.module.losing?.(e.self as object); } catch { /* only a hint */ }
    }
    return { id, title, about, ...(ownSwitch ? { ownSwitch } : {}), on: e.on, state: e.state, ...(e.state === 'failed' ? { reason: e.reason } : {}), ...(losing ? { losing, without } : {}) };
  }

  private turn<T>(e: Entry, change: () => Promise<T>): Promise<T> {
    const next = e.queue.then(change);
    e.queue = next.catch(() => undefined);
    return next;
  }

  private fail(e: Entry, reason: string): void {
    e.state = 'failed';
    e.reason = reason;
    e.self = undefined;
  }

  private async start(e: Entry): Promise<void> {
    const life = new Life(), { module } = e;
    e.state = 'starting';
    if (e.life) {
      // What an earlier stop left behind goes first. What still can't go waits for the next stop, and holds nothing up.
      for (const why of await e.life.undo()) console.error(`${module.id}: still not undone: ${why}`);
      life.inherit(e.life);
    }
    e.life = life;
    try {
      e.self = await within(STEP_MS, 'Starting', Promise.resolve().then(() => module.start(this.context(module, life))));
      e.state = 'on';
    } catch (err) {
      const { message } = err as Error;
      console.error(`${module.id}: did not start: ${message}`);
      const left = await life.undo();
      if (!left.length) e.life = undefined;
      this.fail(e, message);
      throw err instanceof TubError ? err : new TubError(500, `${module.title} didn’t start. ${sentence(message)}`);
    }
  }

  private async stop(e: Entry): Promise<void> {
    if (e.life) {
      e.state = 'stopping';
      await e.life.drain(this.opts.drainMs ?? DRAIN_MS);
      const left = await e.life.undo();
      if (left.length) {
        this.fail(e, left.join(' '));
        throw new TubError(500, `${e.module.title} didn’t stop completely. ${sentence(left.join(' '))}`);
      }
    }
    e.life = e.self = undefined;
    e.state = 'off';
  }

  /** Removes what a run that was cut short left behind, for a module that isn't started. Turning it off again retries. */
  private async clear(e: Entry): Promise<void> {
    const { module } = e, life = new Life();
    if (!module.clear) return;
    life.add(() => module.clear!(this.context(module, life)));
    const left = (await life.undo()).join(' ');
    if (!left) return;
    console.error(`${module.id}: not cleared: ${left}`);
    e.life = life;
    if (e.state === 'off') this.fail(e, left);
  }

  private context(m: AnyModule, life: Life): ModuleContext {
    const log = (message: string) => console.error(`${m.id}: ${message}`);
    return {
      log,
      use: <T>(name: string): T => {
        if (!Object.hasOwn(this.opts.services, name)) throw new Error(`Tubs offers nothing called ${name}`);
        return this.opts.services[name] as T;
      },
      path: (name) => {
        if (m.older?.includes(name)) return path.join(this.opts.stateDir, name);
        const own = path.join(this.opts.stateDir, 'modules', m.id);
        mkdirSync(own, { recursive: true, mode: 0o700 });
        return path.join(own, name);
      },
      onStop: (undo) => life.add(undo),
      every: (ms, fn) => {
        life.check();
        const timer = setInterval(() => void Promise.resolve().then(fn).catch((err: Error) => log(err.message)), ms).unref();
        life.add(() => clearInterval(timer));
      },
      listen: async ({ port, host }, handler) => {
        const server = http.createServer({ requestTimeout: 15_000 }, (req, res) => {
          if (life.closing) {
            res.writeHead(503, { connection: 'close' });
            return void res.end();
          }
          // An answer counts as under way until all of it is sent: closing the server alone would cut a download short.
          res.once('close', life.enter());
          void Promise.resolve().then(() => handler(req, res)).catch((err: Error) => {
            log(err.message);
            res.destroy();
          });
        });
        await new Promise<void>((ok, no) => {
          server.once('error', (err: NodeJS.ErrnoException) => no(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use.`) : err));
          server.listen(port, host, () => {
            server.removeAllListeners('error');
            server.on('error', (err) => log(err.message));
            ok();
          });
        });
        const close = () => new Promise<void>((ok) => {
          server.close(() => ok());
          server.closeAllConnections();
        });
        try { life.add(close); } catch (err) { await close(); throw err; }
      },
    };
  }

  /** The owner's choices, or undefined when they can't be read. */
  private async read(): Promise<Record<string, boolean> | undefined> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      this.damaged = true;
      return undefined;
    }
    try {
      const { on } = JSON.parse(text) as { on: Record<string, boolean> };
      if (typeof on !== 'object' || on === null) throw new Error();
      return on;
    } catch {
      // Not guessed at: a feature the owner turned off must not come back by itself.
      this.damaged = true;
      return undefined;
    }
  }

  private save(): Promise<void> {
    const next = this.saving.then(async () => {
      if (this.damaged) await rename(this.file, this.file + '.damaged').catch(() => undefined);
      const on = Object.fromEntries([...this.entries.values()].map((e) => [e.module.id, e.on]));
      await writeFile(this.file + '.tmp', JSON.stringify({ on }, null, 2) + '\n', { mode: 0o600 });
      await rename(this.file + '.tmp', this.file);
      this.damaged = false;
    });
    this.saving = next.catch(() => undefined);
    return next;
  }
}
