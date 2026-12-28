// Restarts a newer tubd needs. It never does them by itself when it starts: what
// waits is worked out from what runs, and one call from the owner finishes it.
// Only parts that no running tub and nobody else uses are replaced at start,
// besides a restart the owner approved that was cut short.
//
// What a part is, who uses it and how it moves come from the store (store.ts).
import { TubError } from '../errors.ts';
import type { HeldPart, Holds } from './hold.ts';

/** Who a part's restart affects now. */
export interface Reach {
  /** Running tubs here. */
  tubs: string[];
  /** Machines, guests or tubs elsewhere use it too, or it can't be told. */
  elsewhere?: boolean;
}

export interface WaitingRestart extends Reach {
  part: HeldPart;
}

/** How finishing them goes. */
export interface RestartProgress {
  running: boolean;
  /** The tub being restarted now, while it is one. */
  tub?: string;
  /** Why the last attempt stopped, and at which tub if it was one tub's. The next attempt clears it. */
  failed?: { error: string; tub?: string };
}

export interface RestartsView {
  /** Left out when it can't be worked out. */
  waiting?: WaitingRestart[];
  restarts: RestartProgress;
}

/** Runs one tub's restart, so that the tub can be named meanwhile. */
export type OneTub = <T>(tub: string, restart: () => Promise<T>) => Promise<T>;
/** For restarts nobody follows. */
export const unnamed: OneTub = (_tub, restart) => restart();

export interface Part {
  /** Who it affects, or undefined when it is up to date. Writes and starts nothing. */
  look(): Promise<Reach | undefined>;
  /** Moves it, once approved. Throws unless all of it moved. What restarts a tub goes through `one`. */
  finish(one: OneTub): Promise<void>;
}

/** The order they are finished in. */
const ORDER: readonly HeldPart[] = ['addresses', 'sites', 'head', 'gateway', 'networks', 'relay'];

/** How long an answer to `view` is kept: open dashboards ask every minute, and a look runs Docker for each tub. */
const KEEP_MS = 2 * 60_000;

/** A part that could not be finished. Its approval stays, and so do those of the parts after it. */
export class RestartError extends TubError {
  readonly part: HeldPart;
  constructor(part: HeldPart, cause: Error) {
    super(cause instanceof TubError ? cause.status : 502, `${part}: ${cause.message}`);
    this.part = part;
  }
}

export class Restarts {
  private readonly holds: Holds;
  private readonly parts: Record<HeldPart, Part>;
  private running = false;
  /** Parts that failed half way: their containers may be gone, so looking doesn't find them. */
  private readonly failed = new Map<HeldPart, Reach>();
  /** What the owner agreed to is being done, or what stopped it last. */
  private active = false;
  private tub?: string;
  private failure?: RestartProgress['failed'];
  private kept?: { at: number; list: Promise<WaitingRestart[]> };

  constructor(holds: Holds, parts: Record<HeldPart, Part>) {
    this.holds = holds;
    this.parts = parts;
  }

  async waiting(): Promise<WaitingRestart[]> {
    return this.affecting(await this.lookAll());
  }

  /** What waits and how finishing it goes, for those who ask often. While it is finished, that is what waited before. */
  async view(): Promise<RestartsView> {
    if (!this.kept || (!this.active && Date.now() - this.kept.at >= KEEP_MS)) this.keep(this.waiting());
    const waiting = await this.kept!.list.catch((err: Error) => {
      console.error(`can't tell which restarts wait: ${err.message}`);
      return undefined;
    });
    return { ...(waiting ? { waiting } : {}), restarts: this.progress() };
  }

  /** Everything that waits, one part after another. The first failure stops it. */
  finish(): Promise<void> {
    return this.once(async () => {
      this.active = true;
      this.failure = undefined;
      try {
        const looked = this.lookAll();
        this.keep(looked.then((found) => this.affecting(found)));
        const found = await looked;
        const due = ORDER.filter((part) => found.get(part) || this.holds.isApproved(part));
        // All of them first, so the next start goes on with the rest if this one is cut short.
        for (const part of due) await this.holds.approve(part);
        for (const part of due) await this.replace(part, found.get(part));
      } catch (err) {
        this.failure ??= { error: (err as Error).message };
        throw err;
      }
    });
  }

  /** Starts `finish` and leaves it to `view` to say how it goes. Throws if one runs already. */
  begin(): void {
    this.refuseTwice();
    void this.finish().catch((err: Error) => console.error(`waiting restarts: ${err.message}`));
  }

  /** At start: what was approved and cut short, and what affects nobody. */
  start(): Promise<void> {
    return this.once(async () => {
      for (const part of ORDER) {
        const reach = await this.look(part);
        try {
          if (this.holds.isApproved(part)) await this.replace(part, reach);
          else if (reach && !reach.tubs.length && !reach.elsewhere) {
            await this.holds.unused(part, () => this.parts[part].finish(this.one)).catch((err: Error) => {
              throw new RestartError(part, err);
            });
          }
        } catch (err) {
          console.error(`not restarted: ${(err as Error).message}`);
        }
      }
    });
  }

  private progress(): RestartProgress {
    if (this.active) return { running: true, ...(this.tub ? { tub: this.tub } : {}) };
    return { running: false, ...(this.failure ? { failed: this.failure } : {}) };
  }

  private keep(list: Promise<WaitingRestart[]>): void {
    const kept = (this.kept = { at: Date.now(), list });
    list.catch(() => {
      if (this.kept === kept) this.kept = undefined;
    });
  }

  private readonly one: OneTub = async (tub, restart) => {
    this.tub = tub;
    const out = await restart();
    // Not after a failure: that is this tub's.
    this.tub = undefined;
    return out;
  };

  private async lookAll(): Promise<Map<HeldPart, Reach | undefined>> {
    return new Map(await Promise.all(ORDER.map(async (part) => [part, await this.look(part)] as const)));
  }

  /** Of these, the ones that affect someone, or that failed half way. */
  private affecting(found: Map<HeldPart, Reach | undefined>): WaitingRestart[] {
    return [...found].flatMap(([part, reach]) => (reach && (reach.tubs.length || reach.elsewhere || this.failed.has(part)) ? [{ part, ...reach }] : []));
  }

  private async look(part: HeldPart): Promise<Reach | undefined> {
    const reach = await this.parts[part].look().catch((err: Error): Reach => {
      console.error(`${part}: can't tell what a restart affects, so it waits: ${err.message}`);
      return { tubs: [], elsewhere: true };
    });
    return reach ?? this.failed.get(part);
  }

  private async replace(part: HeldPart, reach: Reach = { tubs: [] }): Promise<void> {
    this.active = true;
    try {
      await this.parts[part].finish(this.one);
    } catch (err) {
      this.failed.set(part, reach);
      const failed = new RestartError(part, err as Error);
      this.failure = { error: failed.message, ...(this.tub ? { tub: this.tub } : {}) };
      throw failed;
    }
    this.failed.delete(part);
    await this.holds.done(part);
  }

  private refuseTwice(): void {
    if (this.running) throw new TubError(409, 'waiting restarts are being finished already');
  }

  private async once(fn: () => Promise<void>): Promise<void> {
    this.refuseTwice();
    this.running = true;
    try {
      await fn();
    } finally {
      this.running = this.active = false;
      this.tub = this.kept = undefined;
    }
  }
}
