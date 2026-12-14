// A disk per tub that grows as it is used. The tub always sees the same
// data/; underneath it is one of:
//
// - btrfs, where the tubs folder is on btrfs: data/ is a subvolume. It has no
//   size of its own, and snapshots of it are instant and need no copy.
// - sparse, anywhere else (ext4, xfs, ...): one sparse file of ext4,
//   <state>/disks/<tub>.ext4, mounted at data/ with `discard`, so only what
//   is written takes space and deleting gives it back. Its maximum is large
//   and can be raised while the tub runs.
// - folder: data/ is a plain folder, as before (the owner switched disks off,
//   or the machine can't).
//
// Docker resolves a tub's bind mounts on the host, so the sparse disk is
// mounted there: a systemd mount unit on the host, ordered before Docker, so
// after a reboot every disk is back before any container starts. The empty
// data/ under the mount is made immutable, so if a disk ever fails to mount,
// a tub's writes fail instead of starting over on an empty folder. tubd sees
// the mount through its own bind mount of the tubs folder, which needs
// `propagation: rslave` (compose.yaml).
//
// tubd runs in a container, so the host-side work goes through short-lived
// helper containers: `nsenter` into the host's mount namespace for the
// sparse disk (the host's own mkfs.ext4, resize2fs, systemctl), and a small
// image with btrfs-progs for subvolumes.
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import { run, type RunOptions } from './run.ts';

export type DiskKind = 'btrfs' | 'sparse';

/** A tub's disk, as its record keeps it. */
export interface TubDisk {
  kind: DiskKind;
  /** sparse: the image file. */
  image?: string;
  /** Maximum image size or btrfs referenced-byte limit. */
  maxBytes?: number;
  /** sparse: the host's mount unit. */
  unit?: string;
}

export interface DiskStatus {
  kind: DiskKind | 'folder';
  /** Bytes in use inside the disk (or folder). */
  usedBytes: number | null;
  /** sparse: what the image takes on the host's disk. */
  allocatedBytes?: number;
  /** sparse: the most it can hold now (its filesystem's size). */
  sizeBytes?: number;
  maxBytes?: number;
  /** sparse: mounted and visible to tubd. */
  mounted?: boolean;
}

export interface MachineDisks {
  /** What a new disk would be here, or why there are none. */
  kind: DiskKind | 'folder';
  reason?: string;
}

const BTRFS_MAGIC = 0x9123683e;
export const BTRFS_HELPER = 'tubd-btrfs-helper:1';
/** The default maximum for a sparse disk: the size of the filesystem that holds it (it never takes more than what is written). */
const MIN_MAX = 1024 ** 3;

export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<string>;

export class DiskControl {
  private readonly runner: Runner;
  private readonly stateDir: string;
  private readonly tubsDir: string;
  private readonly hostImage: string;
  private machine?: Promise<MachineDisks>;
  private helperBuilt?: Promise<void>;

  constructor(opts: { stateDir: string; tubsDir: string; runner?: Runner; hostImage?: string }) {
    this.stateDir = opts.stateDir;
    this.tubsDir = opts.tubsDir;
    this.runner = opts.runner ?? run;
    this.hostImage = opts.hostImage ?? 'alpine:3';
  }

  get disksDir(): string {
    return path.join(this.stateDir, 'disks');
  }

  /** A command on the host, in its mount namespace (its own binaries, its mounts). */
  host(args: string[], input?: string): Promise<string> {
    return this.runner('docker', ['run', '--rm', ...(input !== undefined ? ['-i'] : []), '--privileged', '--pid=host', '--net=none', this.hostImage, 'nsenter', '-t', '1', '-m', '--', ...args], input !== undefined ? { input } : {});
  }

  /** A btrfs command, in the helper image, with the tubs and state folders at their own paths. */
  private async btrfs(args: string[]): Promise<string> {
    this.helperBuilt ??= this.runner('docker', ['image', 'inspect', BTRFS_HELPER]).then(
      () => undefined,
      () => this.runner('docker', ['build', '-q', '-t', BTRFS_HELPER, '-'], { input: 'FROM alpine:3\nRUN apk add --no-cache btrfs-progs coreutils\n' }).then(() => undefined),
    );
    await this.helperBuilt;
    const vols = [...new Set([this.tubsDir, this.stateDir])].flatMap((d) => ['-v', `${d}:${d}`]);
    return this.runner('docker', ['run', '--rm', '--privileged', '--net=none', ...vols, BTRFS_HELPER, ...args]);
  }

  /** What disks this machine can give tubs. */
  detect(): Promise<MachineDisks> {
    this.machine ??= (async (): Promise<MachineDisks> => {
      const fs = await statfs(this.tubsDir).catch(() => undefined);
      if (fs && fs.type === BTRFS_MAGIC) {
        const same = (await stat(this.tubsDir)).dev === (await stat(this.stateDir)).dev;
        return same ? { kind: 'btrfs' } : { kind: 'folder', reason: 'the tubs folder is on btrfs but tubd\'s state folder is not, so snapshots could not be instant' };
      }
      const tools = await this.host(['sh', '-c', 'command -v mkfs.ext4 >/dev/null && command -v resize2fs >/dev/null && command -v systemctl >/dev/null && command -v chattr >/dev/null && echo ok']).catch(() => '');
      if (!tools.includes('ok')) return { kind: 'folder', reason: 'the host has no systemd, mkfs.ext4, resize2fs or chattr to give tubs a disk of their own' };
      if (!(await sees(this.tubsDir))) return { kind: 'folder', reason: 'tubd can\'t see mounts the host makes under the tubs folder: its bind mount needs propagation: rslave (see compose.yaml)' };
      return { kind: 'sparse' };
    })();
    return this.machine;
  }

  /** The host unit name for a mount at `where` (systemd escapes paths its own way, so it is asked). */
  private async unitFor(where: string): Promise<string> {
    return (await this.host(['systemd-escape', '--path', '--suffix=mount', where])).trim();
  }

  /**
   * Gives the tub a disk at `dataDir`, moving what the folder holds onto it.
   * The tub must be stopped. Returns the record to keep.
   */
  async create(tub: string, dataDir: string, opts: { maxBytes?: number } = {}): Promise<TubDisk> {
    const m = await this.detect();
    if (m.kind === 'folder') throw new TubError(409, m.reason ?? 'this machine can\'t give tubs a disk of their own');
    await mkdir(dataDir, { recursive: true });
    if (m.kind === 'btrfs') {
      const fresh = `${dataDir}.subvol-${Date.now()}`;
      await this.btrfs(['btrfs', 'subvolume', 'create', fresh]);
      try {
        // Reflinks: nothing is copied, the blocks are shared until changed.
        await this.btrfs(['sh', '-c', 'cp -a --reflink=always "$1"/. "$2"/', 'sh', dataDir, fresh]);
        if (opts.maxBytes !== undefined) await this.quota(fresh, opts.maxBytes);
      } catch (err) {
        await this.btrfs(['btrfs', 'subvolume', 'delete', fresh]).catch(() => undefined);
        throw err;
      }
      const old = `${dataDir}.folder-${Date.now()}`;
      await rename(dataDir, old);
      await rename(fresh, dataDir);
      await rm(old, { recursive: true, force: true });
      return { kind: 'btrfs', ...opts };
    }
    // sparse: an ext4 image as large as the filesystem that holds it (it takes only what is written).
    await mkdir(this.disksDir, { recursive: true });
    const image = path.join(this.disksDir, `${tub}.ext4`);
    const fs = await statfs(this.disksDir);
    const maxBytes = Math.max(MIN_MAX, opts.maxBytes ?? roundGiB(fs.blocks * fs.bsize));
    const unit = await this.unitFor(dataDir);
    const staging = path.join(this.disksDir, `.mnt-${tub}`);
    let old: string | undefined;
    await this.host(['truncate', '-s', String(maxBytes), image]);
    try {
      await this.host(['mkfs.ext4', '-q', '-F', '-m', '0', '-L', `tub-${tub}`.slice(0, 16), '-E', 'lazy_itable_init=1,lazy_journal_init=1,nodiscard', image]);
      // What the folder holds goes onto the disk, owners and modes kept (a database's files are not root's).
      await mkdir(staging, { recursive: true });
      await this.host(['mount', '-o', 'loop,discard', image, staging]);
      try {
        await this.host(['sh', '-c', 'cp -a "$1"/. "$2"/', 'sh', dataDir, staging]);
      } finally {
        await this.host(['umount', staging]).catch(() => undefined);
      }
      await rm(staging, { recursive: true, force: true });
      // The folder becomes the empty, immutable place the disk is mounted on.
      old = `${dataDir}.folder-${Date.now()}`;
      await rename(dataDir, old);
      await mkdir(dataDir);
      await this.writeUnit(unit, image, dataDir, tub);
      await this.host(['chattr', '+i', dataDir]);
      await this.host(['systemctl', 'enable', '--now', unit]);
      if (!(await mountedHere(dataDir))) throw new TubError(502, `the disk was mounted on the host, but tubd can't see it at ${dataDir}`);
      await rm(old, { recursive: true, force: true });
      return { kind: 'sparse', image, maxBytes, unit };
    } catch (err) {
      // Back as it was: no unit, no image, the folder with its data.
      await this.unmount({ kind: 'sparse', image, unit }, dataDir).catch(() => undefined);
      await this.host(['umount', staging]).catch(() => undefined);
      await this.host(['rm', '-f', image]).catch(() => undefined);
      if (old && existsSync(old)) {
        await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
        await rename(old, dataDir).catch(() => undefined);
      }
      throw err;
    }
  }

  private async writeUnit(unit: string, image: string, where: string, tub: string): Promise<void> {
    const text = [
      '# Written by shebang tubs (tubd): the disk of one tub. tubd removes it with the tub.',
      '[Unit]',
      `Description=shebang tubs: the disk of ${tub}`,
      // Before Docker, so after a reboot the disk is there before the tub's containers start.
      'Before=docker.service',
      '',
      '[Mount]',
      `What=${image}`,
      `Where=${where}`,
      'Type=ext4',
      'Options=loop,discard,nofail',
      '',
      '[Install]',
      'WantedBy=multi-user.target docker.service',
      '',
    ].join('\n');
    await this.host(['sh', '-c', 'cat > "/etc/systemd/system/$1" && systemctl daemon-reload', 'sh', unit], text);
  }

  /** Unmounts a sparse disk and forgets its unit (the image stays). */
  private async unmount(d: TubDisk, dataDir: string): Promise<void> {
    if (d.kind !== 'sparse' || !d.unit) return;
    await this.host(['systemctl', 'disable', '--now', d.unit]).catch(() => undefined);
    await this.host(['sh', '-c', 'rm -f "/etc/systemd/system/$1" && systemctl daemon-reload', 'sh', d.unit]).catch(() => undefined);
    await this.host(['chattr', '-i', dataDir]).catch(() => undefined);
  }

  /**
   * Back to a plain folder: what the disk holds is copied out and the disk
   * goes. The tub must be stopped.
   */
  async toFolder(d: TubDisk, dataDir: string): Promise<void> {
    if (d.kind === 'btrfs') {
      const plain = `${dataDir}.plain-${Date.now()}`;
      await mkdir(plain);
      await this.btrfs(['sh', '-c', 'cp -a --reflink=auto "$1"/. "$2"/', 'sh', dataDir, plain]);
      await this.btrfs(['btrfs', 'subvolume', 'delete', dataDir]);
      await rename(plain, dataDir);
      return;
    }
    const plain = `${dataDir}.plain-${Date.now()}`;
    await mkdir(plain);
    await this.host(['sh', '-c', 'cp -a "$1"/. "$2"/', 'sh', dataDir, plain]);
    await this.unmount(d, dataDir);
    await rm(dataDir, { recursive: true, force: true });
    await rename(plain, dataDir);
    if (d.image) await this.host(['rm', '-f', d.image]);
  }

  /** Deletes the disk with its tub. The tub is down. */
  async remove(d: TubDisk, dataDir: string): Promise<void> {
    if (d.kind === 'btrfs') {
      await this.btrfs(['btrfs', 'subvolume', 'delete', dataDir]).catch(() => undefined);
      return;
    }
    await this.unmount(d, dataDir);
    if (d.image) await this.host(['rm', '-f', d.image]).catch(() => undefined);
  }

  /** Raises a sparse disk's maximum, while the tub runs (ext4 grows online). */
  private async quota(dir: string, bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new TubError(400, 'invalid disk size');
    await this.btrfs(['btrfs', 'quota', 'enable', dir]);
    await this.btrfs(['btrfs', 'quota', 'rescan', '-W', dir]);
    await this.btrfs(['btrfs', 'qgroup', 'limit', String(bytes), dir]);
  }

  async grow(d: TubDisk, dataDir: string, maxBytes: number): Promise<TubDisk> {
    if (d.kind === 'btrfs') {
      await this.quota(dataDir, maxBytes);
      return { ...d, maxBytes };
    }
    if (d.kind !== 'sparse' || !d.image) throw new TubError(409, 'this tub has no disk of its own');
    if (maxBytes <= (d.maxBytes ?? 0)) throw new TubError(400, `the maximum only goes up: it is ${d.maxBytes} bytes now`);
    const dev = (await this.host(['findmnt', '-no', 'SOURCE', dataDir])).trim();
    if (!dev.startsWith('/dev/loop')) throw new TubError(409, 'the disk is not mounted: start the tub, then raise it');
    await this.host(['truncate', '-s', String(maxBytes), d.image]);
    await this.host(['losetup', '-c', dev]);
    await this.host(['resize2fs', dev]);
    return { ...d, maxBytes };
  }

  /** At start: every sparse disk mounted (systemd normally has; this catches one that was not). */
  async ensureMounted(d: TubDisk, dataDir: string): Promise<boolean> {
    if (d.kind !== 'sparse' || !d.unit) return true;
    if (await mountedHere(dataDir)) return true;
    await this.host(['systemctl', 'start', d.unit]).catch(() => undefined);
    return mountedHere(dataDir);
  }

  /** What the disk holds and takes. */
  async status(d: TubDisk | undefined, dataDir: string, folderBytes: (dir: string) => Promise<number | null>): Promise<DiskStatus> {
    if (!d) return { kind: 'folder', usedBytes: await folderBytes(dataDir) };
    if (d.kind === 'btrfs') return { kind: 'btrfs', ...(d.maxBytes ? { maxBytes: d.maxBytes } : {}), usedBytes: await folderBytes(dataDir) };
    const mounted = await mountedHere(dataDir);
    const fs = mounted ? await statfs(dataDir).catch(() => undefined) : undefined;
    const img = d.image ? await stat(d.image).catch(() => undefined) : undefined;
    return {
      kind: 'sparse',
      usedBytes: fs ? (fs.blocks - fs.bfree) * fs.bsize : null,
      ...(img ? { allocatedBytes: img.blocks * 512 } : {}),
      ...(fs ? { sizeBytes: fs.blocks * fs.bsize } : {}),
      ...(d.maxBytes ? { maxBytes: d.maxBytes } : {}),
      mounted,
    };
  }

  // ---- snapshots (btrfs: instant) -------------------------------------------------

  /** Whether snapshots of this disk are instant subvolume snapshots. */
  instant(d: TubDisk | undefined): boolean {
    return d?.kind === 'btrfs';
  }

  /** A read-only snapshot of data/ at `dest`, at once, while the tub runs. */
  async snapshot(dataDir: string, dest: string): Promise<void> {
    await mkdir(path.dirname(dest), { recursive: true });
    await this.btrfs(['btrfs', 'subvolume', 'snapshot', '-r', dataDir, dest]);
  }

  /** Puts a snapshot back as data/: the old subvolume goes and a writable snapshot of the saved one takes its place, at once. */
  async restoreSnapshot(src: string, dataDir: string, maxBytes?: number): Promise<void> {
    const fresh = dataDir + '.restore-' + Date.now();
    await this.btrfs(['btrfs', 'subvolume', 'snapshot', src, fresh]);
    try {
      if (maxBytes) await this.quota(fresh, maxBytes);
      if (existsSync(dataDir)) await this.btrfs(['btrfs', 'subvolume', 'delete', dataDir]);
      await rename(fresh, dataDir);
    } catch (err) {
      if (existsSync(dataDir)) await this.deleteSnapshot(fresh);
      throw err;
    }
  }

  async deleteSnapshot(src: string): Promise<void> {
    if (existsSync(src)) await this.btrfs(['btrfs', 'subvolume', 'delete', src]).catch(() => undefined);
  }
}

function roundGiB(n: number): number {
  return Math.max(MIN_MAX, Math.floor(n / 1024 ** 3) * 1024 ** 3);
}

/** Whether something is mounted at `dir` as tubd sees it (another device than its parent). */
export async function mountedHere(dir: string): Promise<boolean> {
  const [a, b] = await Promise.all([stat(dir).catch(() => undefined), stat(path.dirname(dir)).catch(() => undefined)]);
  return !!a && !!b && a.dev !== b.dev;
}

/**
 * Whether mounts the host makes under `dir` reach tubd: outside a container
 * always; inside, when the bind mount that holds `dir` receives them
 * (propagation rslave or rshared: a "master:" or "shared:" tag).
 */
async function sees(dir: string): Promise<boolean> {
  if (!existsSync('/.dockerenv')) return true;
  const info = await readFile('/proc/self/mountinfo', 'utf8').catch(() => '');
  let best: { point: string; tags: string } | undefined;
  for (const line of info.split('\n')) {
    const f = line.split(' ');
    const point = f[4];
    if (!point) continue;
    const sep = f.indexOf('-');
    const tags = f.slice(6, sep).join(' ');
    if ((dir === point || dir.startsWith(point.endsWith('/') ? point : `${point}/`)) && (!best || point.length > best.point.length)) best = { point, tags };
  }
  return !!best && /master:|shared:/.test(best.tags);
}
