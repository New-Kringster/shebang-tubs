// Fair and Capped put every service of a tub (its mesh
// sidecar too) in one cgroup, a systemd slice of its own, so a limit
// covers the whole tub however many containers it has:
//
// - Container: Docker sets each cap separately on each service, without a slice.
// - Off: no slice, no limits; Docker's defaults, as before limits existed.
// - Fair: caps nothing. The slice's cpu.weight and io.weight only, so an idle
//   machine is all the tub's, and under contention each tub gets its share
//   (low, normal or high), however many containers it runs.
// - Capped: a box of a fixed size. cpu.max (cores), memory.max (a hard
//   ceiling: the kernel reclaims, then kills), memory.high (a soft one: the
//   tub is slowed, not killed), memory.low (memory kept for it under
//   pressure) and pids.max.
//
// Changing container limits recreates the services. Slice limits can change live. tubd runs in a container, and the
// slice belongs to the host's systemd, so tubd sets the properties through a
// short-lived helper container that runs `systemctl set-property --runtime`
// on the host (tubd's Docker socket already allows this; nothing else is
// granted). Runtime properties end with a reboot: tubd applies them again
// whenever a tub starts and when it starts itself.
import { TubError } from './errors.ts';
import { run } from './run.ts';

export type LimitMode = 'off' | 'fair' | 'capped' | 'container';
export type Priority = 'low' | 'normal' | 'high';

export interface Limits {
  mode: LimitMode;
  /** Fair: the tub's share under contention. */
  priority?: Priority;
  /** Capped: cores, such as 1.5. */
  cpus?: number;
  /** Capped: the hard memory ceiling, bytes. */
  memory?: number;
  /** Capped: the soft ceiling, bytes: above it the tub is slowed and reclaimed, not killed. */
  memoryHigh?: number;
  /** Capped: memory kept for the tub under pressure, bytes. */
  memoryLow?: number;
  /** Capped: the most processes and threads. */
  pids?: number;
}

/** cpu.weight and io.weight for each priority (systemd's default is 100). */
export const WEIGHTS: Record<Priority, number> = { low: 50, normal: 100, high: 200 };
const MIN_MEMORY = 32 * 1024 ** 2;

/** "512m", "1.5G", "256MiB", 1073741824 -> bytes. Undefined for empty; throws on nonsense. */
export function parseSize(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.round(v);
  const m = typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*([kmgt])?(i?b)?\s*$/i.exec(v) : null;
  if (!m) throw new TubError(400, `${field} is a size, such as 512M or 2G`);
  const pow = { '': 0, k: 1, m: 2, g: 3, t: 4 }[(m[2] ?? '').toLowerCase()]!;
  return Math.round(Number(m[1]) * 1024 ** pow);
}

/** Checks and normalises what an owner or agent asked for. */
export function parseLimits(input: unknown, hostCpus: number): Limits {
  const b = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const mode = b.mode;
  if (mode !== 'off' && mode !== 'fair' && mode !== 'capped' && mode !== 'container') throw new TubError(400, 'mode is off, fair, capped or container');
  if (mode === 'off') return { mode };
  if (mode === 'fair') {
    const priority = b.priority ?? 'normal';
    if (priority !== 'low' && priority !== 'normal' && priority !== 'high') throw new TubError(400, 'priority is low, normal or high');
    return { mode, priority };
  }
  const out: Limits = { mode };
  if (b.cpus !== undefined && b.cpus !== null && b.cpus !== '') {
    const c = Number(b.cpus);
    if (!Number.isFinite(c) || c < 0.05 || c > hostCpus) throw new TubError(400, `cpus is a number of cores from 0.05 to ${hostCpus} (this machine has ${hostCpus})`);
    out.cpus = Math.round(c * 100) / 100;
  }
  const memory = parseSize(b.memory, 'memory');
  const memoryHigh = parseSize(b.memoryHigh, 'memoryHigh');
  if (mode === 'container' && memoryHigh !== undefined) throw new TubError(400, 'memoryHigh needs a systemd slice');
  const memoryLow = parseSize(b.memoryLow, 'memoryLow');
  for (const [k, v] of [['memory', memory], ['memoryHigh', memoryHigh], ['memoryLow', memoryLow]] as const) {
    if (v !== undefined && v < MIN_MEMORY && k !== 'memoryLow') throw new TubError(400, `${k} is at least 32M: less and most apps can't start`);
  }
  if (memory !== undefined && memoryHigh !== undefined && memoryHigh > memory) throw new TubError(400, 'memoryHigh (the soft ceiling) must not be above memory (the hard one)');
  if (memory !== undefined && memoryLow !== undefined && memoryLow > memory) throw new TubError(400, 'memoryLow (the reservation) must not be above memory');
  if (memory !== undefined) out.memory = memory;
  if (memoryHigh !== undefined) out.memoryHigh = memoryHigh;
  if (memoryLow !== undefined) out.memoryLow = memoryLow;
  if (b.pids !== undefined && b.pids !== null && b.pids !== '') {
    const p = Number(b.pids);
    if (!Number.isInteger(p) || p < 16 || p > 1_000_000) throw new TubError(400, 'pids is a whole number from 16 to 1000000');
    out.pids = p;
  }
  if (out.cpus === undefined && out.memory === undefined && out.memoryHigh === undefined && out.pids === undefined) {
    throw new TubError(400, 'capped needs at least one cap: cpus, memory, memoryHigh or pids');
  }
  return out;
}

/** A systemd unit-name part: `-` means nesting there, so it is escaped as systemd-escape does. */
function escapePart(s: string): string {
  return s.replace(/[^a-zA-Z0-9_.]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

/** The tub's slice: tubs.slice / tubs-<instance>.slice / tubs-<instance>-<tub>.slice. */
export function sliceName(prefix: string, tub: string): string {
  return `tubs-${escapePart(prefix.replace(/-$/, ''))}-${escapePart(tub)}.slice`;
}

/** Where systemd puts that slice in the cgroup tree (each `-` a level). */
export function slicePath(slice: string): string {
  const parts = slice.replace(/\.slice$/, '').split('-');
  return parts.map((_, i) => `${parts.slice(0, i + 1).join('-')}.slice`).join('/');
}

/** The systemd properties for a mode: every one set, so switching modes never leaves an old cap behind. */
export function systemdProperties(l: Limits): string[] {
  const w = l.mode === 'fair' ? String(WEIGHTS[l.priority ?? 'normal']) : '';
  const capped = l.mode === 'capped';
  return [
    `CPUWeight=${w}`,
    `IOWeight=${w}`,
    `CPUQuota=${capped && l.cpus !== undefined ? `${Math.round(l.cpus * 100)}%` : ''}`,
    `MemoryMax=${capped && l.memory !== undefined ? l.memory : 'infinity'}`,
    `MemoryHigh=${capped && l.memoryHigh !== undefined ? l.memoryHigh : 'infinity'}`,
    `MemoryLow=${capped && l.memoryLow !== undefined ? l.memoryLow : 0}`,
    `TasksMax=${capped && l.pids !== undefined ? l.pids : 'infinity'}`,
  ];
}

/** What the slice reports: usage, and how often the limits bit. */
export interface SliceUsage {
  /** Of one CPU, over half a second. */
  cpuPercent: number;
  memoryBytes: number;
  pids: number;
  /** Times the tub went over memory.high and was slowed. */
  memoryHighEvents: number;
  /** Times it hit memory.max. */
  memoryMaxEvents: number;
  /** Processes the kernel killed for memory. */
  oomKills: number;
  /** How often the CPU cap held it back. */
  cpuThrottled: number;
}

export type Runner = (cmd: string, args: string[]) => Promise<string>;

/** Sets and reads tub slices on the host, through helper containers. */
export class CgroupControl {
  private readonly runner: Runner;
  private support?: Promise<{ ok: boolean; reason?: string }>;
  private readonly helper: string;

  constructor(opts: { runner?: Runner; helperImage?: string } = {}) {
    this.runner = opts.runner ?? ((c, a) => run(c, a));
    this.helper = opts.helperImage ?? 'alpine:3';
  }

  /** Whether this host can do it: systemd's cgroup driver on cgroup v2. */
  supported(): Promise<{ ok: boolean; reason?: string }> {
    this.support ??= this.runner('docker', ['info', '--format', '{{.CgroupDriver}} {{.CgroupVersion}}']).then(
      (out) => {
        const [driver, version] = out.trim().split(' ');
        if (version !== '2') return { ok: false, reason: `limits need cgroup v2; this host has v${version}` };
        if (driver !== 'systemd') return { ok: false, reason: `limits need Docker's systemd cgroup driver; this Docker uses ${driver} (on Docker Desktop, not yet supported)` };
        return { ok: true };
      },
      (e: Error) => ({ ok: false, reason: `could not ask Docker: ${e.message}` }),
    );
    return this.support;
  }

  /** Runs systemctl on the host, in its own mount namespace (PID 1's). */
  private systemctl(args: string[]): Promise<string> {
    return this.runner('docker', ['run', '--rm', '--privileged', '--pid=host', '--net=none', this.helper, 'nsenter', '-t', '1', '-m', '--', 'systemctl', ...args]);
  }

  /** Sets the slice to the mode's properties, at once, whether or not anything runs in it. */
  async apply(slice: string, l: Limits): Promise<void> {
    await this.systemctl(['set-property', '--runtime', slice, ...systemdProperties(l)]).catch((e: Error) => {
      throw new TubError(502, `the limits were not set: ${e.message}`);
    });
  }

  /** Forgets a slice's properties (a deleted tub, or one set to Off). */
  async revert(slice: string): Promise<void> {
    await this.systemctl(['revert', slice]).catch(() => undefined);
  }

  /** The slice's usage and how often its limits bit, read from the host's cgroup files. */
  async read(slice: string): Promise<SliceUsage | undefined> {
    const dir = `/sys/fs/cgroup/${slicePath(slice)}`;
    // Two reads of cpu.stat half a second apart give the CPU in use. The path is an argument, never part of the script.
    const script = 'cd "$1" 2>/dev/null || exit 3; a=$(grep usage_usec cpu.stat); sleep 0.5; echo "a $a"; echo "b $(grep usage_usec cpu.stat)"; echo "mem $(cat memory.current)"; echo "pids $(cat pids.current)"; sed "s/^/ev /" memory.events; grep nr_throttled cpu.stat | sed "s/^/cs /"';
    const out = await this.runner('docker', ['run', '--rm', '--cgroupns=host', '--net=none', '-v', '/sys/fs/cgroup:/sys/fs/cgroup:ro', this.helper, 'sh', '-c', script, 'sh', dir]).catch(() => '');
    if (!out) return undefined;
    const num = (re: RegExp) => Number(re.exec(out)?.[1] ?? 0);
    const a = num(/^a usage_usec (\d+)/m);
    const b = num(/^b usage_usec (\d+)/m);
    return {
      cpuPercent: Math.round(((b - a) / 500_000) * 1000) / 10,
      memoryBytes: num(/^mem (\d+)/m),
      pids: num(/^pids (\d+)/m),
      memoryHighEvents: num(/^ev high (\d+)/m),
      memoryMaxEvents: num(/^ev max (\d+)/m),
      oomKills: num(/^ev oom_kill (\d+)/m),
      cpuThrottled: num(/^cs nr_throttled (\d+)/m),
    };
  }
}
