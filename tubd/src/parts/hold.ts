// Helper containers (connectors, Caddy, the shared sites, the mesh head and so
// on) keep the image they run when a newer tubd wants another one, because
// replacing them drops tubs' traffic. The difference waits here until the owner
// agrees to it.
//
// Only approvals are saved (.tubd/holds.json), each with the tubs it was given
// for, so an approved restart that is cut short finishes at the next start. What waits follows from what runs, and
// is worked out again each time a container is looked at.
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type HeldPart = 'addresses' | 'sites' | 'gateway' | 'head' | 'relay' | 'networks';

export interface Held {
  part: HeldPart;
  container: string;
  /** The image it runs. */
  from: string;
  /** The image this tubd wants it to run. */
  to: string;
}

/** An image's name without its tag or digest. A registry's port is part of the name. */
const repository = (image: string) => image.replace(/@.*$/, '').replace(/:[^:/]*$/, '');

export class Holds {
  private readonly file: string;
  /** What the owner agreed to, and the tubs that were found then. */
  private approved = new Map<HeldPart, readonly string[]>();
  private readonly held = new Map<string, Held>();
  /** Parts that may move now without an approval, while nobody uses them. */
  private readonly free = new Set<HeldPart>();
  /** One save at a time: they share a temporary file, and each builds on the one before. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'holds.json');
  }

  async init(): Promise<void> {
    try {
      const { approved } = JSON.parse(await readFile(this.file, 'utf8')) as { approved: Record<HeldPart, string[]> };
      const saved = Object.entries(approved) as [HeldPart, string[]][];
      if (Array.isArray(approved) || !saved.every(([, tubs]) => Array.isArray(tubs) && tubs.every((tub) => typeof tub === 'string'))) throw new Error('it does not name tubs');
      this.approved = new Map(saved);
    } catch (err) {
      // Without approvals nothing restarts and the owner is asked again, so tubd can start.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`${this.file} is unreadable, so no approval counts: ${(err as Error).message}`);
    }
  }

  /**
   * The image `container` should run now: the one it runs, while that is an
   * older version the owner hasn't agreed to replace, else `wanted`. Leave
   * `found` out when the container is missing, or has to be replaced for
   * another reason.
   */
  pick(part: HeldPart, container: string, found: { running: boolean; image: string } | undefined, wanted: string): string {
    // Another repository is another program, which can't stand in for the wanted one.
    if (!found?.running || found.image === wanted || repository(found.image) !== repository(wanted) || this.approved.has(part) || this.free.has(part)) {
      this.held.delete(container);
      return wanted;
    }
    this.held.set(container, { part, container, from: found.image, to: wanted });
    return found.image;
  }

  /** The containers that wait for the owner. */
  list(): Held[] {
    return [...this.held.values()];
  }

  /** Whether the owner agreed to a part's restart that isn't finished yet. */
  isApproved(part: HeldPart): boolean {
    return this.approved.has(part);
  }

  /** The tubs that approval covers: another one that needs a restart since waits for the next. */
  agreed(part: HeldPart): readonly string[] {
    return this.approved.get(part) ?? [];
  }

  /**
   * Lets the containers of a part nobody uses move while `fn` runs. That is
   * no approval, so nothing is saved: a tubd that fails here or is killed
   * looks again at who uses the part. If `fn` fails, what waited waits again.
   */
  async unused(part: HeldPart, fn: () => Promise<void>): Promise<void> {
    const waited = this.list().filter((h) => h.part === part);
    this.free.add(part);
    try {
      await fn();
    } catch (err) {
      for (const h of waited) this.held.set(h.container, h);
      throw err;
    } finally {
      this.free.delete(part);
    }
  }

  /** Lets a part's containers move to their new images, and these tubs restart for it. Saved before anything restarts. */
  approve(part: HeldPart, tubs: readonly string[]): Promise<void> {
    return this.save((approved) => approved.set(part, tubs));
  }

  /** The part's containers are replaced: the next new image asks again. */
  done(part: HeldPart): Promise<void> {
    return this.save((approved) => approved.delete(part));
  }

  private save(change: (approved: Map<HeldPart, readonly string[]>) => void): Promise<void> {
    const next = this.queue.then(async () => {
      const approved = new Map(this.approved);
      change(approved);
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify({ approved: Object.fromEntries(approved) }) + '\n', { mode: 0o600 });
      await rename(tmp, this.file);
      this.approved = approved;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
