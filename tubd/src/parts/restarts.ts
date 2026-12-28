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

export interface Part {
  /** Who it affects, or undefined when it is up to date. Writes and starts nothing. */
  look(): Promise<Reach | undefined>;
  /** Moves it, once approved. Throws unless all of it moved. */
  finish(): Promise<void>;
}

/** The order they are finished in. */
const ORDER: readonly HeldPart[] = ['addresses', 'sites', 'head', 'gateway', 'networks', 'relay'];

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

  constructor(holds: Holds, parts: Record<HeldPart, Part>) {
    this.holds = holds;
    this.parts = parts;
  }

  async waiting(): Promise<WaitingRestart[]> {
    const found = await Promise.all(ORDER.map(async (part) => ({ part, reach: await this.look(part) })));
    return found.flatMap(({ part, reach }) => (reach && (reach.tubs.length || reach.elsewhere || this.failed.has(part)) ? [{ part, ...reach }] : []));
  }

  /** Everything that waits, one part after another. The first failure stops it. */
  finish(): Promise<void> {
    return this.once(async () => {
      const found = new Map<HeldPart, Reach | undefined>();
      await Promise.all(ORDER.map(async (part) => found.set(part, await this.look(part))));
      const due = ORDER.filter((part) => found.get(part) || this.holds.isApproved(part));
      // All of them first, so the next start goes on with the rest if this one is cut short.
      for (const part of due) await this.holds.approve(part);
      for (const part of due) await this.replace(part, found.get(part));
    });
  }

  /** At start: what was approved and cut short, and what affects nobody. */
  start(): Promise<void> {
    return this.once(async () => {
      for (const part of ORDER) {
        const reach = await this.look(part);
        try {
          if (this.holds.isApproved(part)) await this.replace(part, reach);
          else if (reach && !reach.tubs.length && !reach.elsewhere) {
            await this.holds.unused(part, () => this.parts[part].finish()).catch((err: Error) => {
              throw new RestartError(part, err);
            });
          }
        } catch (err) {
          console.error(`not restarted: ${(err as Error).message}`);
        }
      }
    });
  }

  private async look(part: HeldPart): Promise<Reach | undefined> {
    const reach = await this.parts[part].look().catch((err: Error): Reach => {
      console.error(`${part}: can't tell what a restart affects, so it waits: ${err.message}`);
      return { tubs: [], elsewhere: true };
    });
    return reach ?? this.failed.get(part);
  }

  private async replace(part: HeldPart, reach: Reach = { tubs: [] }): Promise<void> {
    try {
      await this.parts[part].finish();
    } catch (err) {
      this.failed.set(part, reach);
      throw new RestartError(part, err as Error);
    }
    this.failed.delete(part);
    await this.holds.done(part);
  }

  private async once(fn: () => Promise<void>): Promise<void> {
    if (this.running) throw new TubError(409, 'waiting restarts are being finished already');
    this.running = true;
    try {
      await fn();
    } finally {
      this.running = false;
    }
  }
}
