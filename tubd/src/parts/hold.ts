// Helper containers (connectors, Caddy, the shared sites, the mesh head and so
// on) keep the image they run when a newer tubd wants another one, because
// replacing them drops tubs' traffic. The difference waits here until the owner
// agrees to it.
//
// Only approvals are saved (.tubd/holds.json), each with what the owner was
// shown then: the tubs, and the versions to move to. So an approved restart that
// is cut short finishes at the next start, unless that tubd wants yet another
// version. What waits follows from what runs, and is worked out again each time
// a container is looked at.
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type HeldPart = 'addresses' | 'sites' | 'gateway' | 'head' | 'relay' | 'networks';

export interface Held {
  part: HeldPart;
  container: string;
  /** The image it runs. */
  from: string;
  /** What this tubd wants it to run: the image or, for a container compared by a hash, that hash. */
  to: string;
}

/** What the owner agreed to: the tubs found then, and what the part's containers were to move to. */
interface Approval { tubs: readonly string[]; to: readonly string[] }
const names = (value: unknown): value is string[] => Array.isArray(value) && value.every((name) => typeof name === 'string');

/** An image's name without its tag or digest. A registry's port is part of the name. */
const repository = (image: string) => image.replace(/@.*$/, '').replace(/:[^:/]*$/, '');

export class Holds {
  private readonly file: string;
  private approved = new Map<HeldPart, Approval>();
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
      const { approved } = JSON.parse(await readFile(this.file, 'utf8')) as { approved: Record<HeldPart, Approval> };
      const saved = Object.entries(approved) as [HeldPart, Approval][];
      if (Array.isArray(approved) || !saved.every(([, a]) => names(a.tubs) && names(a.to))) throw new Error('it does not say what was agreed to');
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
   * another reason. With `hash`, that decides whether what runs is the wanted
   * version, whatever the images are called.
   */
  pick(part: HeldPart, container: string, found: { running: boolean; image: string; hash?: string } | undefined, wanted: string, hash?: string): string {
    const to = hash ?? wanted;
    const same = !!found?.running && (hash ? found.hash === hash : found.image === wanted);
    // Another repository is another program, which can't stand in for the wanted one.
    if (same || !found?.running || repository(found.image) !== repository(wanted) || this.approved.get(part)?.to.includes(to) || this.free.has(part)) {
      this.held.delete(container);
      return same ? found!.image : wanted;
    }
    this.held.set(container, { part, container, from: found.image, to });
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
    return this.approved.get(part)?.tubs ?? [];
  }

  /** Whether that approval was given for these versions, and for the ones the part's containers wait for. */
  covers(part: HeldPart, to: readonly string[] = []): boolean {
    const approved = this.approved.get(part);
    return !!approved && [...this.waitsFor(part), ...to].every((x) => approved.to.includes(x));
  }

  /** What the part's containers may move to now. */
  allowed(part: HeldPart): readonly string[] {
    return this.free.has(part) ? this.waitsFor(part) : this.approved.get(part)?.to ?? [];
  }

  private waitsFor(part: HeldPart): string[] {
    return this.list().filter((h) => h.part === part).map((h) => h.to);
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

  /**
   * Lets a part's containers move to what they wait for now, and these tubs restart for it. Saved before anything
   * restarts. `also`: other versions it is for, which no container was found to wait for. An earlier approval that isn't
   * finished yet stays part of it: what it let move no longer waits.
   */
  approve(part: HeldPart, tubs: readonly string[], also: readonly string[] = []): Promise<void> {
    const to = [...this.waitsFor(part), ...also];
    return this.save((approved) => approved.set(part, { tubs, to: [...new Set([...approved.get(part)?.to ?? [], ...to])] }));
  }

  /** The part's containers are replaced: the next new image asks again. */
  done(part: HeldPart): Promise<void> {
    return this.save((approved) => approved.delete(part));
  }

  private save(change: (approved: Map<HeldPart, Approval>) => void): Promise<void> {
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
