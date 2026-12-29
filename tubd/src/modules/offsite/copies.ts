// Which snapshots go off-site and when: each one once it is taken, one after another. What still waits is kept in a file,
// so a copy cut short by a stop or a restart goes out at the next start.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { TubError, type AlertDesk, type Snapshot, type SnapshotShelf } from 'tubd/module';
import type { Offsite, OffsiteCopy } from './offsite.ts';

export interface CopiesOptions {
  storage: Offsite;
  shelf: SnapshotShelf;
  alerts: Pick<AlertDesk, 'emit' | 'resolve'>;
  /** The file with what still waits. */
  waiting: string;
  log: (message: string) => void;
  /** How long a stop waits for the copy under way. */
  closeMs?: number;
}

export class Copies {
  readonly storage: Offsite;
  private readonly opts: CopiesOptions;
  /** tub/id, in the order they go. */
  private readonly waiting: string[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private saving: Promise<unknown> = Promise.resolve();
  private closing = false;

  constructor(opts: CopiesOptions) {
    this.opts = opts;
    this.storage = opts.storage;
  }

  /** Goes on with what an earlier run left. */
  async start(): Promise<void> {
    let left: unknown = [];
    try { left = JSON.parse(await readFile(this.opts.waiting, 'utf8')); } catch { /* none, or cut short: Copy all finds what is missing */ }
    for (const key of Array.isArray(left) ? left : []) if (typeof key === 'string' && key.includes('/')) this.queue(key);
  }

  /** Lets the copy under way go out, for a few seconds at most. What still waits goes at the next start. */
  async close(): Promise<void> {
    this.closing = true;
    const late = setTimeout(() => this.storage.stop(), this.opts.closeMs ?? 5000);
    await this.chain;
    clearTimeout(late);
    this.storage.stop();
    await this.saving;
  }

  /** A snapshot was taken. */
  take(tub: string, id: string): void {
    if (this.storage.active) this.queue(`${tub}/${id}`);
  }

  /** Waits until the copies asked for so far are through. */
  async idle(): Promise<void> {
    await this.chain;
    await this.saving;
  }

  private queue(key: string): void {
    if (this.waiting.includes(key)) return;
    this.waiting.push(key);
    this.save();
    this.chain = this.chain.then(() => this.copy(key)).catch((err: Error) => this.opts.log(err.message));
  }

  private async copy(key: string): Promise<void> {
    if (this.closing) return;
    const { shelf, storage, alerts, log } = this.opts, [tub, id] = key.split('/') as [string, string];
    // Turned off or deleted before its turn came: there is nothing to copy.
    if (storage.active && (await shelf.list(tub)).some((s) => s.id === id)) {
      try {
        await storage.upload(tub, id, await shelf.file(tub, id));
        await shelf.copied(tub, id, new Date().toISOString()).catch(() => undefined);
        void alerts.resolve('offsite.failed', { title: 'Snapshots are being copied off-site again' });
      } catch (err) {
        if (storage.stopped) return;
        log(`snapshot ${id} of ${tub} not copied: ${(err as Error).message}`);
        void alerts.emit('offsite.failed', { tub, title: `A snapshot of ${tub} could not be copied off-site`, detail: (err as Error).message, key: 'offsite.failed' });
      }
    }
    this.waiting.splice(this.waiting.indexOf(key), 1);
    this.save();
  }

  /** Written whole and one after another. */
  private save(): void {
    const text = JSON.stringify(this.waiting), tmp = this.opts.waiting + '.tmp';
    this.saving = this.saving.then(() => writeFile(tmp, text)).then(() => rename(tmp, this.opts.waiting)).catch((err: Error) => this.opts.log(err.message));
  }

  /**
   * Copies each tub's snapshots that are not off-site yet (after switching it on, or after the storage was away), newest
   * first, and waits. Only the newest `keep` per tub count: the bucket keeps no more than that.
   */
  async sync(): Promise<{ copied: string[] }> {
    const { shelf, storage } = this.opts;
    if (!storage.active) throw new TubError(409, 'switch off-site copies on first (offsite.set)');
    // What is on its way already isn't counted twice.
    await this.idle();
    const { keep } = await storage.get(), copied: string[] = [];
    for (const tub of await shelf.tubs()) {
      for (const s of (await shelf.list(tub)).slice(0, keep)) if (!s.offsite) copied.push(`${tub}/${s.id}`);
    }
    for (const key of copied) this.queue(key);
    await this.idle();
    let left = 0;
    for (const key of copied) {
      const [tub, id] = key.split('/') as [string, string];
      if ((await shelf.list(tub)).some((s) => s.id === id && !s.offsite)) left++;
    }
    if (left) throw new TubError(502, `${left} of ${copied.length} were not copied: see offsite.get for the last error`);
    return { copied };
  }

  list(tub?: string): Promise<OffsiteCopy[]> {
    return this.storage.list(tub);
  }

  /** Fetches a copy back as one of the tub's snapshots, to restore as usual. */
  pull(tub: string, id: string, by?: string): Promise<Snapshot> {
    return this.opts.shelf.takeIn(tub, id, (zip) => this.storage.download(tub, id, zip), by);
  }
}
