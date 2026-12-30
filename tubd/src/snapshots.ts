// Snapshots of a tub's data: data/, restore/ and .env, as a zip under
// .tubd/snapshots/<tub>/. Taken before every deploy, on a schedule and on
// demand; the oldest go as new ones come in, so a tub keeps at most a number
// of them and at most a total size. The store quiesces the tub and runs its
// export hook first, the same way an export does.
import { randomBytes } from 'node:crypto';
import { existsSync, globSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import { leavesTub } from './lint.ts';
import { run } from './run.ts';

/** What a snapshot holds, relative to the tub. */
export const SNAPSHOT_PATHS = ['data', 'restore', '.env'];

export type SnapshotReason = 'manual' | 'deploy' | 'schedule' | 'restore' | 'revert';

export interface Snapshot {
  id: string;
  at: string;
  reason: SnapshotReason;
  /** owner, agent or tubd. */
  by?: string;
  bytes: number;
  /** The code version the tub ran when it was taken. */
  code?: string;
  /** A few words from whoever took it. */
  note?: string;
  /** data/ was kept as an instant subvolume snapshot (<id>.data) beside the zip, not in it. */
  instant?: true;
  /** When it was copied to off-site storage. */
  offsite?: string;
}

/** How snapshots reach a tub's own disk (btrfs: instant subvolume snapshots). */
export interface SnapshotDisk {
  /** A read-only snapshot of data/ at dest. */
  snapshot(dataDir: string, dest: string): Promise<void>;
  /** Puts it back as data/. */
  restore(src: string, dataDir: string): Promise<void>;
}

/** Never saved: the root folder ext4 makes on a tub's own disk. */
const NEVER = ['data/lost+found'];

export interface Limits {
  /** Keep at most this many; the oldest go first. */
  maxAgeDays?: number;
  maxCount: number;
  /** Keep at most this many bytes in all; the oldest go first. The newest is always kept. */
  maxBytes: number;
  /** Take one when the newest is this many hours old; 0 for never. */
  everyHours: number;
}

export const DEFAULT_LIMITS: Limits = { maxCount: 10, maxBytes: 2 * 1024 ** 3, everyHours: 24 };

interface Settings {
  defaults: Limits;
  /** Per-tub changes to the defaults. */
  tubs: Record<string, Partial<Limits>>;
}

export class Snapshots {
  readonly dir: string;
  private readonly file: string;
  private settings: Settings = { defaults: { ...DEFAULT_LIMITS }, tubs: {} };
  /** Deletes an instant snapshot's subvolume (set by the store when it has disks). */
  removeSubvolume: (dir: string) => Promise<void> = (dir) => rm(dir, { recursive: true, force: true });

  constructor(stateDir: string) {
    this.dir = path.join(stateDir, 'snapshots');
    this.file = path.join(stateDir, 'snapshots.json');
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8')) as Partial<Settings>;
      this.settings = { defaults: { ...DEFAULT_LIMITS, ...saved.defaults }, tubs: saved.tubs ?? {} };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  private async save(): Promise<void> {
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(this.settings, null, 2) + '\n');
    await rename(tmp, this.file);
  }

  get defaults(): Limits {
    return { ...this.settings.defaults };
  }

  /** The limits a tub runs with, and which of them it set itself. */
  limits(name: string): Limits & { own: (keyof Limits)[] } {
    const own = this.settings.tubs[name] ?? {};
    return { ...this.settings.defaults, ...own, own: Object.keys(own) as (keyof Limits)[] };
  }

  async setDefaults(l: Partial<Limits>): Promise<Limits> {
    this.settings.defaults = { ...this.settings.defaults, ...checkLimits(l) };
    await this.save();
    return this.defaults;
  }

  /** A tub's own limits; null for a key goes back to the default. */
  async setLimits(name: string, l: { [K in keyof Limits]?: number | null }): Promise<Limits & { own: (keyof Limits)[] }> {
    const own = { ...this.settings.tubs[name] };
    for (const key of ['maxAgeDays', 'maxCount', 'maxBytes', 'everyHours'] as const) {
      if (l[key] === null) delete own[key];
      else if (l[key] !== undefined) Object.assign(own, checkLimits({ [key]: l[key] }));
    }
    if (Object.keys(own).length) this.settings.tubs[name] = own;
    else delete this.settings.tubs[name];
    await this.save();
    return this.limits(name);
  }

  private tubDir(name: string): string {
    return path.join(this.dir, name);
  }

  /** Newest first. */
  async list(name: string): Promise<Snapshot[]> {
    const dir = this.tubDir(name);
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: Snapshot[] = [];
    for (const f of names.filter((n) => n.endsWith('.json'))) {
      try {
        const s = JSON.parse(await readFile(path.join(dir, f), 'utf8')) as Snapshot;
        if (existsSync(path.join(dir, `${s.id}.zip`))) out.push(s);
      } catch {
        /* half-written: ignored, and pruned with its zip */
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  }

  async get(name: string, id: string): Promise<Snapshot> {
    if (!/^[0-9A-Za-z-]{1,64}$/.test(id)) throw new TubError(400, 'bad snapshot id');
    const s = (await this.list(name)).find((x) => x.id === id);
    if (!s) throw new TubError(404, `no snapshot ${id} of ${name}`);
    return s;
  }

  /** Adds to a snapshot's record (that it was copied off-site). */
  async mark(name: string, id: string, patch: Pick<Snapshot, 'offsite'>): Promise<void> {
    const s = await this.get(name, id);
    await writeFile(path.join(this.tubDir(name), `${id}.json`), JSON.stringify({ ...s, ...patch }, null, 2) + '\n');
  }

  /** Takes in a snapshot's zip made elsewhere (an off-site copy pulled back): it lists and restores like the rest. */
  async adopt(name: string, id: string, zip: string, s: Omit<Snapshot, 'id' | 'bytes'>): Promise<Snapshot> {
    if (!/^[0-9A-Za-z-]{1,64}$/.test(id)) throw new TubError(400, 'bad snapshot id');
    const dir = this.tubDir(name);
    await mkdir(dir, { recursive: true });
    if (existsSync(path.join(dir, `${id}.json`))) throw new TubError(409, `${name} has snapshot ${id} already`);
    await rename(zip, path.join(dir, `${id}.zip`));
    const snap: Snapshot = { ...s, id, bytes: (await stat(path.join(dir, `${id}.zip`))).size };
    await writeFile(path.join(dir, `${id}.json`), JSON.stringify(snap, null, 2) + '\n');
    return snap;
  }

  /** Whether the tub has anything to snapshot. */
  static hasData(tubDir: string): boolean {
    return SNAPSHOT_PATHS.some((p) => existsSync(path.join(tubDir, p)));
  }

  /** The export excludes that hold some of the tub's data now, which a snapshot goes without. An instant one takes all of data/. */
  static leftOut(tubDir: string, exclude: string[], opts: { disk?: SnapshotDisk } = {}): string[] {
    const zipped = SNAPSHOT_PATHS.filter((p) => !(opts.disk && p === 'data'));
    return exclude.filter((e) => globSync(e, { cwd: tubDir }).some((f) => zipped.includes(f.split('/')[0]!)));
  }

  /**
   * Zips the tub's data as it is now. The caller has stopped what needs
   * stopping. `exclude` are the tub's export excludes (live state its export
   * hook dumps into restore/ instead). Prunes afterwards.
   */
  async take(name: string, tubDir: string, opts: { reason: SnapshotReason; by?: string; code?: string; note?: string; exclude?: string[]; prune?: boolean; disk?: SnapshotDisk }): Promise<{ snapshot: Snapshot; pruned: string[] }> {
    const dir = this.tubDir(name);
    await mkdir(dir, { recursive: true });
    const at = new Date();
    const id = `${at.toISOString().replace(/[-:.]/g, '')}-${randomBytes(2).toString('hex')}`;
    const zip = path.join(dir, `${id}.zip`);
    let present = SNAPSHOT_PATHS.filter((p) => existsSync(path.join(tubDir, p)));
    if (!present.length) throw new TubError(409, `${name} has no data to snapshot (no data/, restore/ or .env)`);
    // On a btrfs disk, data/ is snapshotted in place at once; the zip holds the rest.
    const instant = !!opts.disk && present.includes('data');
    if (instant) {
      await opts.disk!.snapshot(path.join(tubDir, 'data'), path.join(dir, `${id}.data`));
      present = present.filter((p) => p !== 'data');
    }
    const skip = [...(opts.exclude ?? []), ...NEVER].map((p) => `-x!${p.replace(/^\.?\/+/, '').replace(/\/+$/, '')}`);
    try {
      // -snl: links are stored as links, never followed out of the tub.
      if (present.length) await run('7z', ['a', '-tzip', '-bso0', '-bsp0', '-snl', zip, ...present, ...skip], { cwd: tubDir });
    } catch (err) {
      await rm(zip, { force: true });
      if (instant) await this.removeSubvolume(path.join(dir, `${id}.data`)).catch(() => undefined);
      throw err;
    }
    const snapshot: Snapshot = {
      id,
      at: at.toISOString(),
      reason: opts.reason,
      ...(opts.by ? { by: opts.by } : {}),
      bytes: present.length ? (await stat(zip)).size : 0,
      ...(instant ? { instant: true as const } : {}),
      ...(opts.code ? { code: opts.code } : {}),
      ...(opts.note ? { note: opts.note.slice(0, 200) } : {}),
    };
    await writeFile(path.join(dir, `${id}.json`), JSON.stringify(snapshot, null, 2) + '\n');
    const pruned = opts.prune === false ? [] : await this.prune(name);
    return { snapshot, pruned };
  }

  /** Deletes the oldest snapshots past the tub's count and size limits. The newest always stays. */
  async prune(name: string, now = Date.now()): Promise<string[]> {
    const { maxCount, maxBytes, maxAgeDays } = this.limits(name);
    const all = await this.list(name);
    const gone: string[] = [];
    let total = all.reduce((n, s) => n + s.bytes, 0);
    for (let i = all.length - 1; i >= 1; i--) {
      if (i + 1 <= maxCount && total <= maxBytes && (!maxAgeDays || now - Date.parse(all[i]!.at) <= maxAgeDays * 86400000)) break;
      total -= all[i]!.bytes;
      gone.push(all[i]!.id);
      await this.delete(name, all[i]!.id);
    }
    // Leftovers of a snapshot that never finished.
    const dir = this.tubDir(name);
    const keep = new Set((await this.list(name)).map((s) => s.id));
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const id = f.replace(/\.(zip|json|data|download\.zip)$/, '');
      if (keep.has(id) && !f.endsWith('.download.zip')) continue;
      if (f.endsWith('.data')) await this.removeSubvolume(path.join(dir, f)).catch(() => undefined);
      else if (f !== id) await rm(path.join(dir, f), { force: true });
    }
    return gone;
  }

  async delete(name: string, id: string): Promise<void> {
    if (!/^[0-9A-Za-z-]{1,64}$/.test(id)) throw new TubError(400, 'bad snapshot id');
    await rm(path.join(this.tubDir(name), `${id}.zip`), { force: true });
    await rm(path.join(this.tubDir(name), `${id}.download.zip`), { force: true });
    if (existsSync(path.join(this.tubDir(name), `${id}.data`))) await this.removeSubvolume(path.join(this.tubDir(name), `${id}.data`));
    await rm(path.join(this.tubDir(name), `${id}.json`), { force: true });
  }

  /** The snapshot's zip. */
  zipOf(name: string, id: string): string {
    return path.join(this.tubDir(name), `${id}.zip`);
  }

  /**
   * The .env in a snapshot, as text; empty when there is none. A link is
   * followed to the file it led to, if the snapshot has that. `tubDir`: the
   * folder of the tub now.
   */
  async envOf(name: string, id: string, tubDir: string): Promise<string> {
    const zip = this.zipOf(name, id);
    if (!existsSync(zip)) return '';
    const saved = path.join(this.tubDir(name), `${id}.data`);
    const out = (file: string) => run('7z', ['x', '-so', '-bsp0', '-spd', zip, file]);
    /** What a file is by its attributes in the zip, as in `-rw-r--r--`; undefined when it isn't there. */
    const kind = async (file: string) => {
      const said = (await run('7z', ['l', '-slt', '-ba', '-spd', zip, file])).trim();
      return said.startsWith(`Path = ${file}\n`) ? /^Attributes = .*?([-dl])[-rwxsStT]{9}$/m.exec(said)?.[1] ?? '-' : undefined;
    };
    let at = '.env';
    for (let links = 0; links < 40; links++) {
      if (existsSync(saved) && at.startsWith('data/')) {
        const file = path.join(saved, at.slice('data/'.length));
        if (!leavesTub(saved, file) && (await stat(file).catch(() => undefined))?.isFile()) return readFile(file, 'utf8');
        break;
      }
      const is = await kind(at);
      if (is === '-') return out(at);
      if (!is && at === '.env') return '';
      if (is !== 'l') break;
      const to = await out(at);
      at = path.isAbsolute(to) ? to : path.join(path.dirname(at), to);
      if (path.isAbsolute(at)) break;
    }
    const to = await out('.env');
    // The data comes with the link. That is all right when it leads to a file the tub has beside its data, and not through another folder.
    const file = path.resolve(tubDir, at);
    const has = !['', '..', ...SNAPSHOT_PATHS].includes(at.split('/')[0]!) && !leavesTub(tubDir, file) && (await stat(file).catch(() => undefined))?.isFile();
    throw new TubError(409, `.env was a symlink to ${to} when this snapshot was taken. ${to} is missing from the snapshot or can't be read from it. Nothing changed. ${has ? 'Restore only the data instead' : 'Download the snapshot as a zip file to get the data'}`);
  }

  /** The snapshot as one zip, for a download: an instant one gets its data/ added from its subvolume (made once, then kept). */
  async downloadOf(name: string, id: string): Promise<string> {
    const s = await this.get(name, id);
    if (!s.instant) return this.zipOf(name, id);
    const out = path.join(this.tubDir(name), `${id}.download.zip`);
    if (existsSync(out)) return out;
    const tmp = `${out}.${process.pid}.tmp`;
    await rm(tmp, { force: true });
    if (existsSync(this.zipOf(name, id))) await copyFile(this.zipOf(name, id), tmp);
    await run('7z', ['a', '-tzip', '-bso0', '-bsp0', '-snl', tmp, `${id}.data`, ...NEVER.map((p) => `-x!${id}.data/${p.slice('data/'.length)}`)], { cwd: this.tubDir(name) });
    await run('7z', ['rn', '-bso0', '-bsp0', tmp, `${id}.data`, 'data']);
    await rename(tmp, out);
    return out;
  }

  /**
   * Puts a snapshot's data back: data/, restore/ and .env are replaced by
   * the snapshot's. The caller has stopped the tub. `swapping` is called when
   * the snapshot has been read and the tub's data is about to go, with the
   * folder that holds what comes in its place: a failure up to the end of that
   * has touched nothing.
   */
  async restore(name: string, id: string, tubDir: string, opts: { disk?: SnapshotDisk; swapping?: (incoming: string) => Promise<void> } = {}): Promise<void> {
    const snap = await this.get(name, id);
    const saved = path.join(this.tubDir(name), `${id}.data`);
    if (snap.instant && !existsSync(saved)) throw new TubError(409, `the data of snapshot ${id} is gone, so it can't be restored`);
    const staging = path.join(path.dirname(tubDir), `.${name}-restore-${randomBytes(3).toString('hex')}`);
    await mkdir(staging, { recursive: true });
    try {
      if (existsSync(this.zipOf(name, id))) await run('7z', ['x', '-y', '-bso0', '-bsp0', '-snl', `-o${staging}`, this.zipOf(name, id)]);
      const incoming = path.join(staging, 'data');
      if (snap.instant && !opts.disk) await run('cp', ['-a', saved, incoming]);
      if (opts.swapping) {
        // On a disk that has instant snapshots, looking at one takes another of it.
        const lent = snap.instant && opts.disk;
        if (lent) await lent.snapshot(saved, incoming);
        try {
          await opts.swapping(staging);
        } finally {
          if (lent) await this.removeSubvolume(incoming);
        }
      }
      for (const p of SNAPSHOT_PATHS) {
        if (p === 'data') continue;
        await rm(path.join(tubDir, p), { recursive: true, force: true });
        if (existsSync(path.join(staging, p))) await rename(path.join(staging, p), path.join(tubDir, p));
      }
      // data/ may be a disk's mount point or a subvolume: it stays, and what it holds is replaced.
      const data = path.join(tubDir, 'data');
      if (snap.instant && opts.disk) await opts.disk.restore(saved, data);
      else await replaceContents(data, incoming);
      await mkdir(path.join(tubDir, 'restore'), { recursive: true });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** Total bytes the tub's snapshots take. */
  async usage(name: string): Promise<number> {
    return (await this.list(name)).reduce((n, s) => n + s.bytes, 0);
  }

  /** When the tub is due a scheduled snapshot. */
  async due(name: string, now = Date.now()): Promise<boolean> {
    const { everyHours } = this.limits(name);
    if (!everyHours) return false;
    const newest = (await this.list(name))[0];
    return !newest || now - Date.parse(newest.at) >= everyHours * 3_600_000;
  }

  async removeAll(name: string): Promise<void> {
    for (const f of await readdir(this.tubDir(name)).catch(() => [] as string[])) {
      if (f.endsWith('.data')) await this.removeSubvolume(path.join(this.tubDir(name), f)).catch(() => undefined);
    }
    await rm(this.tubDir(name), { recursive: true, force: true });
    if (this.settings.tubs[name]) {
      delete this.settings.tubs[name];
      await this.save();
    }
  }
}

function checkLimits(l: Partial<Limits>): Partial<Limits> {
  const out: Partial<Limits> = {};
  if (l.maxAgeDays !== undefined) {
    if (!Number.isSafeInteger(l.maxAgeDays) || l.maxAgeDays < 0) throw new TubError(400, 'maxAgeDays must be whole days, 0 disables expiry');
    out.maxAgeDays = l.maxAgeDays;
  }
  if (l.maxCount !== undefined) {
    if (!Number.isInteger(l.maxCount) || l.maxCount < 1 || l.maxCount > 1000) throw new TubError(400, 'maxCount is a whole number from 1 to 1000');
    out.maxCount = l.maxCount;
  }
  if (l.maxBytes !== undefined) {
    if (!Number.isFinite(l.maxBytes) || l.maxBytes < 1024 ** 2) throw new TubError(400, 'maxBytes is at least 1 MB (1048576)');
    out.maxBytes = Math.round(l.maxBytes);
  }
  if (l.everyHours !== undefined) {
    if (!Number.isFinite(l.everyHours) || l.everyHours < 0 || l.everyHours > 24 * 90) throw new TubError(400, 'everyHours is from 0 (never) to 2160');
    out.everyHours = l.everyHours;
  }
  return out;
}

/**
 * Makes `dir` hold what `src` holds (nothing, if that isn't there), keeping `dir`
 * itself: it may be a mount point or a subvolume, which can't be removed or
 * renamed over. Moves when it can, copies (owners and modes kept) across
 * filesystems.
 */
export async function replaceContents(dir: string, src: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const f of await readdir(dir)) {
    if (f === 'lost+found') continue;
    await rm(path.join(dir, f), { recursive: true, force: true });
  }
  if (!existsSync(src)) return;
  for (const f of await readdir(src)) {
    if (f === 'lost+found') continue;
    const from = path.join(src, f);
    const to = path.join(dir, f);
    try {
      await rename(from, to);
      continue;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    }
    await run('cp', ['-a', from, to]);
  }
}
