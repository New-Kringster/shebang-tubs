// Usage over time: the machine and each tub, every 30 seconds, kept for 7
// days in SQLite (.tubd/metrics.db), so the dashboard and agents can see
// what happened last night as well as now, and alerts can tell a spike from
// pressure that lasts. Replaces the two hours the dashboard kept in memory.
//
// One row per tub (and one for the machine, tub '') per sample. A range is
// read back in buckets, so a week is about 170 points and five minutes is
// ten. Readings come from a function, so tests can give their own.
import { DatabaseSync } from 'node:sqlite';
import { TubError } from './errors.ts';

export const RANGES = { '5m': 5 * 60_000, '10m': 10 * 60_000, '30m': 30 * 60_000, '1h': 3600_000, '2h': 2 * 3600_000, '12h': 12 * 3600_000, '24h': 24 * 3600_000, '7d': 7 * 24 * 3600_000 } as const;
export type Range = keyof typeof RANGES;
export const RANGE_NAMES = Object.keys(RANGES) as Range[];
/** The bucket for each range: every sample up to two hours, then about 150 points. */
const STEPS: Record<Range, number> = { '5m': 30_000, '10m': 30_000, '30m': 30_000, '1h': 30_000, '2h': 30_000, '12h': 5 * 60_000, '24h': 10 * 60_000, '7d': 3600_000 };

export interface TubReading {
  /** Every container's CPU added up: 100 is one core. */
  cpuPercent: number;
  memoryBytes: number;
  /** How close the tub is to the memory it may use, 0-100; null when nothing limits it. */
  memoryPressure: number | null;
  /** Bytes in and out since the containers started (Docker's counters). */
  rxBytes: number;
  txBytes: number;
}

export interface Reading {
  machine: { cpuPercent: number | null; memoryBytes: number; memoryTotalBytes: number; load: number; diskPercent: number | null };
  tubs: Record<string, TubReading>;
}

export interface Series {
  range: Range;
  /** The width of each point, in ms. */
  step: number;
  at: number[];
  cpuPercent: number[];
  memoryBytes: number[];
  /** The tub's: how close to its memory limit; the machine's: the share of memory in use. */
  memoryPercent: (number | null)[];
  /** Per tub: bytes a second in and out. */
  rxPerSecond?: number[];
  txPerSecond?: number[];
  /** The machine's. */
  load?: number[];
  diskPercent?: (number | null)[];
  memoryTotalBytes?: number;
}

export function isRange(r: string): r is Range {
  return Object.hasOwn(RANGES, r);
}

export class Metrics {
  private readonly db: DatabaseSync;
  private readonly read: () => Promise<Reading>;
  private readonly now: () => number;
  private readonly everyMs: number;
  private readonly keepMs: number;
  private last?: { at: number; tubs: Record<string, { rx: number; tx: number }> };
  private timer?: NodeJS.Timeout;
  private prunedAt = 0;
  private busy = false;

  constructor(file: string, opts: { read: () => Promise<Reading>; now?: () => number; everyMs?: number; keepMs?: number }) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`CREATE TABLE IF NOT EXISTS samples (
      tub TEXT NOT NULL, at INTEGER NOT NULL,
      cpu REAL, mem REAL, pressure REAL, rx REAL, tx REAL,
      mem_total REAL, load REAL, disk REAL
    ); CREATE INDEX IF NOT EXISTS samples_tub_at ON samples (tub, at);`);
    this.read = opts.read;
    this.now = opts.now ?? Date.now;
    this.everyMs = opts.everyMs ?? 30_000;
    this.keepMs = opts.keepMs ?? RANGES['7d'];
  }

  /** Samples every 30 seconds; the timer never keeps tubd running. */
  start(): void {
    if (this.timer) return;
    setTimeout(() => void this.sample().catch((e: Error) => console.error(`metrics: ${e.message}`)), 5_000).unref();
    this.timer = setInterval(() => void this.sample().catch((e: Error) => console.error(`metrics: ${e.message}`)), this.everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.db.close();
  }

  /** Takes one sample now. Network counters become rates from the last sample (a restarted container starts again from zero). */
  async sample(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const r = await this.read();
      const at = this.now();
      const dt = this.last ? (at - this.last.at) / 1000 : 0;
      const insert = this.db.prepare('INSERT INTO samples (tub, at, cpu, mem, pressure, rx, tx, mem_total, load, disk) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const m = r.machine;
      this.db.exec('BEGIN');
      try {
        insert.run('', at, m.cpuPercent === null ? null : round(m.cpuPercent), m.memoryBytes, m.memoryTotalBytes > 0 ? round((100 * m.memoryBytes) / m.memoryTotalBytes) : null, null, null, m.memoryTotalBytes, round(m.load), m.diskPercent === null ? null : round(m.diskPercent));
        for (const [tub, t] of Object.entries(r.tubs)) {
          const before = this.last?.tubs[tub];
          const rate = (now: number, then: number | undefined) => (then === undefined || dt <= 0 ? null : Math.max(0, Math.round((now - then) / dt)));
          insert.run(tub, at, round(t.cpuPercent), t.memoryBytes, t.memoryPressure === null ? null : round(t.memoryPressure), rate(t.rxBytes, before?.rx), rate(t.txBytes, before?.tx), null, null, null);
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      this.last = { at, tubs: Object.fromEntries(Object.entries(r.tubs).map(([k, t]) => [k, { rx: t.rxBytes, tx: t.txBytes }])) };
      if (at - this.prunedAt > 3600_000) {
        this.db.prepare('DELETE FROM samples WHERE at < ?').run(at - this.keepMs);
        this.prunedAt = at;
      }
    } finally {
      this.busy = false;
    }
  }

  /** A tub's usage (or the machine's, with no tub) over a range, oldest first. */
  series(tub: string | null, range: Range = '1h'): Series {
    if (!isRange(range)) throw new TubError(400, `range is one of ${Object.keys(RANGES).join(', ')}`);
    const step = STEPS[range];
    const since = this.now() - RANGES[range];
    const rows = this.db
      .prepare(`SELECT (CAST(at AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER) AS b, avg(cpu) AS cpu, avg(mem) AS mem, avg(pressure) AS pressure, avg(rx) AS rx, avg(tx) AS tx, max(mem_total) AS total, avg(load) AS load, avg(disk) AS disk
        FROM samples WHERE tub = ? AND at >= ? GROUP BY b ORDER BY b`)
      .all(step, step, tub ?? '', since)
      // A bucket with only a first reading after a start has no CPU: leave it out.
      .filter((x) => (x as { cpu: number | null }).cpu !== null) as { b: number; cpu: number | null; mem: number | null; pressure: number | null; rx: number | null; tx: number | null; total: number | null; load: number | null; disk: number | null }[];
    const out: Series = {
      range,
      step,
      at: rows.map((x) => x.b),
      cpuPercent: rows.map((x) => round(x.cpu ?? 0)),
      memoryBytes: rows.map((x) => Math.round(x.mem ?? 0)),
      memoryPercent: rows.map((x) => (x.pressure === null ? null : round(x.pressure))),
    };
    if (tub) {
      out.rxPerSecond = rows.map((x) => Math.round(x.rx ?? 0));
      out.txPerSecond = rows.map((x) => Math.round(x.tx ?? 0));
    } else {
      out.load = rows.map((x) => round(x.load ?? 0));
      out.diskPercent = rows.map((x) => (x.disk === null ? null : round(x.disk)));
      const total = rows.at(-1)?.total;
      if (total) out.memoryTotalBytes = total;
    }
    return out;
  }

  /**
   * Whether a tub's memory pressure stayed at or above `percent` for the
   * last `minutes` (at least two samples, and none below). For tub.memory.
   */
  pressed(tub: string, percent: number, minutes: number): { since: number; percent: number } | undefined {
    const since = this.now() - minutes * 60_000;
    const rows = this.db.prepare('SELECT at, pressure FROM samples WHERE tub = ? AND at >= ? ORDER BY at').all(tub, since) as { at: number; pressure: number | null }[];
    if (rows.length < 2 || rows.some((r) => r.pressure === null || r.pressure < percent)) return undefined;
    // The samples must cover the whole window, not just its end.
    if (rows[0]!.at > since + Math.max(this.everyMs * 2, 60_000)) return undefined;
    return { since: rows[0]!.at, percent: round(Math.max(...rows.map((r) => r.pressure!))) };
  }

  /** Forgets a deleted tub's usage. */
  forget(tub: string): void {
    this.db.prepare('DELETE FROM samples WHERE tub = ?').run(tub);
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

/** "12.3MiB / 7.6GiB" (docker stats) -> bytes of the first figure. MiB counts in 1024s, kB (network) in 1000s. */
export function dockerBytes(text: string): number {
  const m = /^\s*([\d.]+)\s*([kKMGT]?i?B)?/.exec(text);
  if (!m) return 0;
  const unit = (m[2] ?? 'B').replace('i', '').toUpperCase();
  const pow = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4 }[unit] ?? 0;
  const base = (m[2] ?? '').includes('i') ? 1024 : 1000;
  return Math.round(Number(m[1]) * base ** pow);
}

/** One line of `docker stats --format '{{json .}}'`, as numbers. */
export function parseDockerStat(r: { CPUPerc: string; MemUsage: string; NetIO: string }): { cpu: number; mem: number; memLimit: number; rx: number; tx: number } {
  const [used = '', limit = ''] = r.MemUsage.split('/');
  const [rx = '', tx = ''] = r.NetIO.split('/');
  return { cpu: Number.parseFloat(r.CPUPerc) || 0, mem: dockerBytes(used), memLimit: dockerBytes(limit), rx: dockerBytes(rx), tx: dockerBytes(tx) };
}
