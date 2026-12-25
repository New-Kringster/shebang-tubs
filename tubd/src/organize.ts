// How the owner arranges tubs on the tubs page: tags, folders (called groups
// in tub.yaml and the API) and their colors, which folders are kept open as
// sections, and the order of the tiles. Kept in its own file (.tubd/organize.json), apart from state.json, so arranging never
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

/** The order of the tiles, per place, the folders kept open as sections, and the folders' colors. */
export interface PageOrder {
  /**
   * Tile names in order. `main` holds tubs and folders (`folder:<name>`);
   * `hidden`, `core` and each `folder:<name>` hold tubs.
   */
  order: Record<string, string[]>;
  open: string[];
  /** By folder name; one without a color is yellow. */
  colors?: Record<string, string>;
}

interface Saved extends Partial<PageOrder> {
  tubs: Record<string, Arrangement>;
}

/** A folder's own key, in `order` and among the tiles of `main`. A tub's name has no colon. */
const FOLDER = 'folder:';
const MAIN = 'main';
const ORDER_MAX = 5000;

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
    if (!text) return;
    const saved = JSON.parse(text) as Partial<Saved>;
    this.saved = { tubs: saved.tubs ?? {}, order: saved.order ?? {}, open: saved.open ?? [], ...(saved.colors ? { colors: saved.colors } : {}) };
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
      if (g !== cur.group) this.moved(name, cur.group, g);
      if (t?.length || g) this.saved.tubs[name] = { ...(t?.length ? { tags: t } : {}), ...(g ? { group: g } : {}) };
      else delete this.saved.tubs[name];
    }).then(() => this.of(name));
  }

  /** Every group, with its tubs, by name; `open` when it is kept open as a section. */
  groups(known: readonly string[]): { name: string; tubs: string[]; open?: true; color?: string }[] {
    const by = new Map<string, string[]>();
    for (const t of known) {
      const g = this.saved.tubs[t]?.group;
      if (g) by.set(g, [...(by.get(g) ?? []), t]);
    }
    return [...by].map(([name, tubs]) => ({ name, tubs, ...(this.saved.open?.includes(name) ? { open: true as const } : {}), ...(this.color(name) ? { color: this.color(name)! } : {}) })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The order of the tiles, the folders kept open and their colors. */
  page(): PageOrder {
    const colors = this.saved.colors ?? {};
    return { order: this.saved.order ?? {}, open: this.saved.open ?? [], ...(Object.keys(colors).length ? { colors } : {}) };
  }

  /** Paints a folder, or without a color gives it back the standard yellow. */
  async paint(group: string, color?: string): Promise<{ name: string; color: string | null }> {
    if (!this.members(group).length) throw new TubError(404, `no folder named ${group}`);
    if (color && !/^#[0-9a-f]{6}$/i.test(color)) throw new TubError(400, 'Write the color as six hex digits, like #4d9de0.');
    const hex = color?.toLowerCase();
    await this.change(() => {
      const rest = Object.entries(this.saved.colors ?? {}).filter(([k]) => k !== group);
      this.saved.colors = Object.fromEntries(hex ? [...rest, [group, hex]] : rest);
    });
    return { name: group, color: hex || null };
  }

  private color(group: string): string | undefined {
    const colors = this.saved.colors ?? {};
    return Object.hasOwn(colors, group) ? colors[group] : undefined;
  }

  /** Saves the order of one place: `main`, `hidden`, `core` or `folder:<name>`; `open` orders the folders kept open. */
  async setOrder(scope: string, list: unknown): Promise<PageOrder> {
    if (![MAIN, 'hidden', 'core', 'open'].includes(scope) && !(scope.startsWith(FOLDER) && this.members(scope.slice(FOLDER.length)).length)) throw new TubError(404, `no folder named ${scope.slice(FOLDER.length)}`);
    if (!Array.isArray(list) || list.length > ORDER_MAX || list.some((x) => typeof x !== 'string' || x.length > 80)) throw new TubError(400, 'order is a list of tub names, such as ["notes", "folder:Media"]');
    const names = [...new Set(list as string[])];
    await this.change(() => {
      const open = this.saved.open ?? [];
      if (scope === 'open') this.saved.open = [...names.filter((x) => open.includes(x)), ...open.filter((x) => !names.includes(x))];
      else this.saved.order = { ...this.saved.order, [scope]: names };
    });
    return this.page();
  }

  /** Keeps a folder open on the page as a section, or shows it as a tile again. */
  async keepOpen(group: string, on: boolean): Promise<{ name: string; open: boolean }> {
    if (!this.members(group).length) throw new TubError(404, `no folder named ${group}`);
    await this.change(() => {
      const rest = (this.saved.open ?? []).filter((x) => x !== group);
      this.saved.open = on ? [...rest, group] : rest;
    });
    return { name: group, open: on };
  }

  /** Puts tubs in a new folder, where the first of them was. A name in use gets a number. */
  async makeGroup(tubs: readonly string[], name: unknown): Promise<{ name: string; tubs: string[] }> {
    let wanted: string;
    try {
      wanted = groupName(name) ?? 'New folder';
    } catch (err) {
      throw new TubError(400, (err as MetaError).message);
    }
    let made = wanted;
    await this.change(() => {
      const used = new Set(Object.values(this.saved.tubs).map((a) => a.group));
      for (let n = 2; used.has(made); n++) made = `${wanted.slice(0, 28)} ${n}`;
      const main = this.saved.order?.[MAIN];
      const at = main?.indexOf(tubs[0] ?? '') ?? -1;
      if (main && at >= 0) main.splice(at, 0, FOLDER + made);
      for (const t of tubs) {
        const cur = this.saved.tubs[t] ?? {};
        this.moved(t, cur.group, made);
        this.saved.tubs[t] = { ...cur, group: made };
      }
    });
    return { name: made, tubs: [...tubs] };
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
    const members = this.members(from);
    if (!members.length) throw new TubError(404, `no group named ${from}`);
    return this.change(() => {
      const merges = from !== name && this.members(name!).length > 0;
      for (const [, a] of members) a.group = name;
      if (from === name) return;
      // The folder keeps its place, its order, its color and whether it is open.
      const color = this.color(from);
      if (color && !merges) this.saved.colors = Object.fromEntries([...Object.entries(this.saved.colors ?? {}), [name!, color]]);
      const order = (this.saved.order ??= {});
      const moved = order[FOLDER + from];
      if (moved) order[FOLDER + name] = [...(order[FOLDER + name] ?? []), ...moved];
      const key = (x: string): string => (x === FOLDER + from ? FOLDER + name : x);
      if (order[MAIN] && !merges) order[MAIN] = order[MAIN].map(key);
      if (!merges) this.saved.open = (this.saved.open ?? []).map((x) => (x === from ? name! : x));
    }).then(() => ({ name: name! }));
  }

  /** Breaks a group up: its tubs stay, out of any group. */
  async ungroup(group: string): Promise<{ deleted: string }> {
    const members = this.members(group);
    if (!members.length) throw new TubError(404, `no group named ${group}`);
    return this.change(() => {
      // Its tubs take the folder's place, in the order they had inside.
      const rank = this.saved.order?.[FOLDER + group] ?? [];
      const place = (n: string): number => (rank.includes(n) ? rank.indexOf(n) : rank.length);
      const names = members.map(([t]) => t).sort((a, b) => place(a) - place(b) || a.localeCompare(b));
      const main = this.saved.order?.[MAIN];
      const at = main?.indexOf(FOLDER + group) ?? -1;
      if (main && at >= 0) main.splice(at, 1, ...names);
      for (const [t, a] of members) {
        delete a.group;
        if (!a.tags?.length) delete this.saved.tubs[t];
      }
    }).then(() => ({ deleted: group }));
  }

  /** A deleted tub's arrangement goes with it. */
  forget(name: string): Promise<void> {
    if (!this.saved.tubs[name] && !Object.values(this.saved.order ?? {}).some((x) => x.includes(name))) return Promise.resolve();
    return this.change(() => {
      delete this.saved.tubs[name];
      for (const [k, list] of Object.entries(this.saved.order ?? {})) this.saved.order![k] = list.filter((x) => x !== name);
    });
  }

  private members(group: string): [string, Arrangement][] {
    return Object.entries(this.saved.tubs).filter(([, a]) => a.group === group);
  }

  /** A tub changes folder: it leaves the order it was in, and one taken out lands beside its old folder. */
  private moved(name: string, from: string | undefined, to: string | undefined): void {
    const order = this.saved.order;
    if (!order) return;
    for (const k of [MAIN, ...(from ? [FOLDER + from] : [])]) if (order[k]) order[k] = order[k].filter((x) => x !== name);
    const at = from && !to ? (order[MAIN]?.indexOf(FOLDER + from) ?? -1) : -1;
    if (at >= 0) order[MAIN]!.splice(at + 1, 0, name);
  }

  /** A folder with no tubs left is gone, and so is what was saved about it. */
  private tidy(): void {
    const live = new Set(Object.values(this.saved.tubs).map((a) => a.group));
    const gone = (key: string): boolean => key.startsWith(FOLDER) && !live.has(key.slice(FOLDER.length));
    const order = this.saved.order ?? {};
    for (const k of Object.keys(order)) if (gone(k)) delete order[k];
    if (order[MAIN]) order[MAIN] = [...new Set(order[MAIN].filter((x) => !gone(x)))];
    if (this.saved.open) this.saved.open = this.saved.open.filter((x) => live.has(x));
    if (this.saved.colors) this.saved.colors = Object.fromEntries(Object.entries(this.saved.colors).filter(([k]) => live.has(k)));
  }

  private change(fn: () => void): Promise<void> {
    const next = this.queue.then(async () => {
      fn();
      this.tidy();
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(this.saved, null, 2) + '\n');
      await rename(tmp, this.file);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
}
