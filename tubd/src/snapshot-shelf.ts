// The core's snapshots for whoever keeps copies of them elsewhere (src/modules/offsite/). TubStore has the real one.
import type { Snapshot } from './snapshots.ts';

export interface SnapshotShelf {
  /** Tells `fn` about each snapshot once it is taken. The returned function ends that. */
  onTaken(fn: (tub: string, id: string) => void): () => void;
  /** The names of the tubs there are. */
  tubs(): Promise<string[]>;
  /** A tub's snapshots, newest first. */
  list(tub: string): Promise<Pick<Snapshot, 'id' | 'offsite'>[]>;
  /** Its zip, to read. */
  file(tub: string, id: string): Promise<string>;
  /** Notes that a copy of it is kept elsewhere since `at`. */
  copied(tub: string, id: string, at: string): Promise<void>;
  /** Makes a copy one of the tub's snapshots again, while nothing else happens to the tub. `fetch` writes its zip. */
  takeIn(tub: string, id: string, fetch: (zip: string) => Promise<void>, by?: string): Promise<Snapshot>;
}
