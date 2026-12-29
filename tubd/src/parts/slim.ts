// A core without the other parts inside (the Dockerfile's `slim` target). It
// installs the site runtime and the mesh's images and clients from the signed
// list of its own version, or its channel's current one. Until they are here
// tubd runs without them, and tries again every five minutes. A part that goes
// missing later comes from the installed list, or once its files are gone for
// good (a nightly's are removed after a while), from those two again.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { download } from './download.mjs';
import { isGone, NEEDED, type PartStore } from './install.ts';
import { KEYS, RELEASES } from './keys.ts';
import { channelOf, isVersion, older, openList, unmet, Unusable, type Channel, type UpdateList } from './list.ts';
import { NotHere, type Failed, type Wanted, type WantedPart } from './wanted.ts';

const RETRY_MS = 5 * 60_000;
/** Far more than a list of seven parts takes. */
const LIST_LIMIT = 1 << 20;
const PARTS = Object.keys(NEEDED) as WantedPart[];

/** The list is good, but its parts need a newer tubd than this one. */
class NeedsNewer extends Unusable {}

export interface Build { version: string; channel: Channel }

/** What build.json in tubd's own folder says. Only a slim image has one: undefined is a core with everything inside, which downloads nothing. */
export async function readBuild(root: string): Promise<Build | undefined> {
  const file = path.join(root, 'build.json');
  if (!existsSync(file)) return undefined;
  const { version, channel } = await readFile(file, 'utf8').then((text) => JSON.parse(text) as Partial<Build>).catch((): Partial<Build> => ({}));
  if (isVersion(version) && channel === channelOf(version)) return { version, channel };
  console.error(`${file} names no version and its channel, so this counts as a tubd with everything inside`);
  return undefined;
}

export class SlimParts implements Wanted {
  private readonly build: Build;
  private readonly store: PartStore;
  private readonly deps: { fetch?: typeof fetch; keys: Record<Channel, string>; retryMs: number };
  private list?: UpdateList;
  /** Everything was here when last looked at. */
  private complete = false;
  private failed?: Failed;
  private trying?: Promise<void>;
  private retry?: NodeJS.Timeout;
  /** `start` has stopped waiting. */
  private late = false;
  private onArrival?: () => void;
  private unheard = false;

  /** `deps` is for tests: tubd gives none. */
  constructor(build: Build, store: PartStore, deps: { fetch?: typeof fetch; keys?: Record<Channel, string>; retryMs?: number } = {}) {
    this.build = build;
    this.store = store;
    this.deps = { keys: KEYS, retryMs: RETRY_MS, ...deps };
  }

  get ready(): boolean {
    return this.complete;
  }

  /** Installs what is missing. Waits for it this long at most, then leaves it to go on by itself. Never throws. */
  async start(waitMs: number): Promise<void> {
    const waited = new AbortController();
    await Promise.race([this.try(), delay(waitMs, undefined, { signal: waited.signal }).catch(() => undefined)]);
    waited.abort();
    this.late = true;
  }

  /** Calls `fn` each time parts arrive after `start` stopped waiting for them, also for one before this call. */
  arrived(fn: () => void): void {
    this.onArrival = fn;
    if (this.unheard) fn();
    this.unheard = false;
  }

  async image(part: WantedPart): Promise<string> {
    const image = this.list && await this.store.image(part, this.list.parts[part]);
    return image ?? this.missing(part);
  }

  clients(): string {
    const folder = this.list && this.store.folder('gateway', this.list.parts.gateway);
    return folder && existsSync(folder) ? folder : this.missing('gateway');
  }

  /** One that was here can be gone again (docker image prune): it is fetched anew. */
  private missing(part: WantedPart): never {
    if (!this.retry) void this.try();
    throw new NotHere(part, this.failed);
  }

  /** One attempt at a time. */
  private try(): Promise<void> {
    clearTimeout(this.retry);
    this.retry = undefined;
    return (this.trying ??= this.install().then(() => {
      this.complete = true;
      this.failed = undefined;
      if (!this.late) return;
      if (this.onArrival) this.onArrival();
      else this.unheard = true;
    }, (err: Error) => {
      this.complete = false;
      this.failed = err instanceof NeedsNewer ? 'old' : 'failed';
      console.error(`sites and the mesh wait for their parts, next attempt in five minutes: ${err.message}`);
      this.retry = setTimeout(() => void this.try(), this.deps.retryMs).unref();
    }).finally(() => {
      this.trying = undefined;
    }));
  }

  private async install(): Promise<void> {
    if (!this.list && (this.list = await this.store.installed())) {
      for (const need of this.needs(this.list)) console.error(`the installed ${need}, and this tubd is ${this.build.version}`);
    }
    const { version, channel } = this.build;
    const failures: string[] = [];
    let last: Error | undefined;
    // The installed one first. An old nightly's own list can be gone or expired, or name files that are gone. Whatever may
    // pass by itself, such as a full disk or a network that is down, doesn't bring the newer parts of the feed: the next
    // attempt starts here again.
    for (const at of [...(this.list ? [undefined] : []), `download/v${version}`, channel === 'stable' ? 'latest/download' : 'download/nightly']) {
      try {
        const list = at ? this.open(await this.fetchList(`${RELEASES}${at}/tubs.signed.json`)) : this.list!;
        await this.fetchParts(list);
        if (at) await this.store.adopt(list);
        this.list = list;
        return;
      } catch (err) {
        last = err as Error;
        failures.push(`${at ?? 'installed'}: ${last.message}`);
        if (!(last instanceof Unusable)) break;
      }
    }
    throw new (last instanceof NeedsNewer ? NeedsNewer : Error)(failures.join('; '));
  }

  /** Each of them, also after one failed: sites don't need the mesh's. */
  private async fetchParts(list: UpdateList): Promise<void> {
    const failures: Error[] = [];
    for (const part of PARTS) await this.store.fetchPart(part, list.parts[part]).catch((err: Error) => failures.push(err));
    if (failures.length) throw new (failures.some((err) => err instanceof Unusable) ? Unusable : Error)(failures.map((err) => err.message).join('; '));
  }

  /** The list, if this core can use its parts. */
  private open(signed: string): UpdateList {
    const { version, channel } = this.build;
    let list;
    try {
      list = openList(signed, channel, this.deps.keys);
    } catch (err) {
      throw new Unusable((err as Error).message);
    }
    // What this core needs is in its own list, and parts only get newer after that.
    if (older(list.version, version)) throw new Unusable(`the list for ${list.version} is older than this tubd, ${version}`);
    // Nor do they go back from what is installed.
    if (this.list && older(list.version, this.list.version)) throw new Unusable(`the list for ${list.version} is older than the installed one, ${this.list.version}`);
    const [need] = this.needs(list);
    if (need) throw new NeedsNewer(`${need}, in the list for ${list.version}`);
    return list;
  }

  /** What the list's parts need that this core, with what else is in its image, isn't. */
  private needs(list: UpdateList): string[] {
    const { version } = this.build;
    const will = { dashboard: version, core: version, addresses: version, relay: version, sites: list.parts.sites.version, gateway: list.parts.gateway.version, head: list.parts.head.version };
    return unmet(list, will).filter((u) => (PARTS as string[]).includes(u.part))
      .map((u) => `${u.part} ${list.parts[u.part].version} needs ${u.needs} ${u.version}`);
  }

  private async fetchList(url: string): Promise<string> {
    const response = await download(url, 15_000, this.deps.fetch).catch((err: Error) => {
      throw isGone(err) ? new Unusable(err.message) : err;
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      if ((size += chunk.length) > LIST_LIMIT) throw new Unusable('the list of parts is too long');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString();
  }
}
