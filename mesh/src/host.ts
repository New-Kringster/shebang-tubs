// What the hub needs from whatever runs it: shebang services (many accounts,
// state in services.json) or tubd (one owner, state in .tubd/mesh-head).
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { HubData } from './hub.ts';

/** Whoever the owner routes act for. Services: a shebang account. tubd: its owner. */
export interface Account {
  sub: string;
}

/**
 * The hub's state, kept by the host. `update` runs changes one at a time and
 * saves them before it resolves; the hub never writes anywhere else.
 */
export interface HubHost {
  connected?(sub:string):boolean;
  /** Private Connect heads share the owning account's hosted relay allowance. */
  relayOwner?(sub: string): string;
  deferAllocation?(sub: string): boolean;
  readonly view: { hub: HubData };
  update<T>(fn: (d: { hub: HubData }) => T): Promise<T>;
  /** An account cut off from the hub: its machines are dropped and it can't join or change anything. */
  suspended(sub: string): boolean;
  /** Traffic through the hub isn't held to the hub's rate (services: approved accounts; tubd: always). */
  uncapped(sub: string): boolean;
  /** How an assist guest's page names the person helping, when they gave no name. */
  ownerName(sub: string): string | undefined;
}

export const emptyHub = (): HubData => ({ accounts: {}, networks: [], nodes: {}, rules: [], codes: {}, sessions: {} });

export const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex');

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function randomId(prefix: string, length = 12): string {
  const bytes = randomBytes(length);
  return prefix + Array.from(bytes, (b) => B32[b & 31]).join('');
}

/**
 * A host that keeps the hub's state in one JSON file (or only in memory, with
 * no file): tubd's own head, and the package's tests. Changes are applied to
 * a copy and saved before they take effect, one at a time, as services does.
 */
export class JsonHubHost implements HubHost {
  private readonly file?: string;
  private readonly people: { suspended?: (sub: string) => boolean; uncapped?: (sub: string) => boolean; ownerName?: (sub: string) => string | undefined };
  private data: { hub: HubData } = { hub: emptyHub() };
  private chain: Promise<unknown> = Promise.resolve();

  constructor(file?: string, people: JsonHubHost['people'] = {}) {
    this.file = file;
    this.people = people;
  }

  /** Reads the file, if there is one; a missing file is an empty hub. */
  async init(): Promise<this> {
    if (!this.file) return this;
    const text = await readFile(this.file, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return '';
      throw err;
    });
    if (text) this.data = { hub: { ...emptyHub(), ...(JSON.parse(text) as Partial<HubData>) } };
    return this;
  }

  get view(): { hub: HubData } {
    return this.data;
  }

  update<T>(fn: (d: { hub: HubData }) => T): Promise<T> {
    const run = this.chain.then(async () => {
      const draft = structuredClone(this.data);
      const out = fn(draft);
      if (this.file) {
        await mkdir(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(draft.hub, null, 2) + '\n', { mode: 0o600 });
        await rename(tmp, this.file);
      }
      this.data = draft;
      return out;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  suspended(sub: string): boolean {
    return this.people.suspended?.(sub) ?? false;
  }

  uncapped(sub: string): boolean {
    return this.people.uncapped?.(sub) ?? false;
  }

  ownerName(sub: string): string | undefined {
    return this.people.ownerName?.(sub);
  }
}
