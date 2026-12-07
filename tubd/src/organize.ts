// How the owner arranges tubs on the tubs page: tags and groups. Kept in its
// own file (.tubd/organize.json), apart from state.json, so arranging never
// waits for a deploy and a deploy never undoes it. Not part of the tub: a
// tub.yaml can suggest tags and a group for a new tub, nothing more.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { groupName, MetaError, tagList, type TubMeta } from './meta.ts';
import { TubError } from './errors.ts';

export interface Arrangement {
  tags?: string[];
  group?: string;
}

interface Saved {
  tubs: Record<string, Arrangement>;
}

export class Organizer {
  private readonly file: string;
  private saved: Saved = { tubs: {} };
  /** Writes one at a time, so two quick changes can't lose either. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'organize.json');
  }

  async init(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    if (text) this.saved = { tubs: (JSON.parse(text) as Partial<Saved>).tubs ?? {} };
  }

  /** The tub's tags and group, for TubInfo (empty fields left out). */
  of(name: string): Arrangement {
    const a = this.saved.tubs[name];
    return { ...(a?.tags?.length ? { tags: a.tags } : {}), ...(a?.group ? { group: a.group } : {}) };
  }

  /** A new tub takes the tags and group its tub.yaml suggests; one the owner arranged already keeps theirs. */
  adopt(name: string, meta: Pick<TubMeta, 'tags' | 'group'>): Promise<void> {
    if (this.saved.tubs[name] || (!meta.tags?.length && !meta.group)) return Promise.resolve();
    return this.change(() => {
      this.saved.tubs[name] = { ...(meta.tags?.length ? { tags: meta.tags } : {}), ...(meta.group ? { group: meta.group } : {}) };
    });
  }

  /** Sets the tub's tags, group or both; `group: null` (or '') takes it out of its group. */
  set(name: string, o: { tags?: unknown; group?: unknown }): Promise<Arrangement> {
    let tags: string[] | undefined;
    let group: string | undefined;
    try {
      if (o.tags !== undefined) tags = tagList(o.tags);
      if (o.group !== undefined) group = groupName(o.group);
    } catch (err) {
      if (err instanceof MetaError) return Promise.reject(new TubError(400, err.message));
      throw err;
    }
    return this.change(() => {
      // Merged with what is there when the write runs, so a quick second change keeps the first.
      const cur = this.saved.tubs[name] ?? {};
      const t = o.tags === undefined ? cur.tags : tags;
      const g = o.group === undefined ? cur.group : group;
      if (t?.length || g) this.saved.tubs[name] = { ...(t?.length ? { tags: t } : {}), ...(g ? { group: g } : {}) };
      else delete this.saved.tubs[name];
    }).then(() => this.of(name));
  }

  /** Every group, with its tubs, by name. */
  groups(known: readonly string[]): { name: string; tubs: string[] }[] {
    const by = new Map<string, string[]>();
    for (const t of known) {
      const g = this.saved.tubs[t]?.group;
      if (g) by.set(g, [...(by.get(g) ?? []), t]);
    }
    return [...by].map(([name, tubs]) => ({ name, tubs })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Renames a group (every tub in it moves along); to the name of another group, it merges into that one. */
  async renameGroup(from: string, to: unknown): Promise<{ name: string }> {
    let name: string | undefined;
    try {
      name = groupName(to);
    } catch (err) {
      throw new TubError(400, (err as MetaError).message);
    }
    if (!name) throw new TubError(400, 'give the group a name');
    const members = Object.entries(this.saved.tubs).filter(([, a]) => a.group === from);
    if (!members.length) throw new TubError(404, `no group named ${from}`);
    return this.change(() => {
      for (const [, a] of members) a.group = name;
    }).then(() => ({ name: name! }));
  }

  /** Breaks a group up: its tubs stay, out of any group. */
  async ungroup(group: string): Promise<{ deleted: string }> {
    const members = Object.entries(this.saved.tubs).filter(([, a]) => a.group === group);
    if (!members.length) throw new TubError(404, `no group named ${group}`);
    return this.change(() => {
      for (const [t, a] of members) {
        delete a.group;
        if (!a.tags?.length) delete this.saved.tubs[t];
      }
    }).then(() => ({ deleted: group }));
  }

  /** A deleted tub's arrangement goes with it. */
  forget(name: string): Promise<void> {
    if (!this.saved.tubs[name]) return Promise.resolve();
    return this.change(() => {
      delete this.saved.tubs[name];
    });
  }

  private change(fn: () => void): Promise<void> {
    const next = this.queue.then(async () => {
      fn();
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(this.saved, null, 2) + '\n');
      await rename(tmp, this.file);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
