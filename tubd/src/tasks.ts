// Scheduled tasks: commands a tub's tub.yaml asks tubd to run in one of its
// services on a schedule (a nightly clean-up, a mail digest), the way cron
// would inside a container. Schedules are cron expressions in the instance's
// time zone. Each run's exit code and the end of its output are kept.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface TaskDecl {
  /** Unique in the tub: letters, digits, - and _. */
  name: string;
  service: string;
  /** A shell command line (sh -c), or a program and its arguments. */
  command: string | string[];
  /** Five-field cron, or @hourly, @daily, @weekly, @monthly, @yearly. */
  schedule: string;
  /** Seconds before it is stopped; default 600, at most a day. */
  timeout?: number;
}

export interface TaskRun {
  task: string;
  at: string;
  /** schedule, owner or agent. */
  by: string;
  ok: boolean;
  exitCode?: number;
  timedOut?: boolean;
  ms: number;
  /** The end of what it printed (stdout, then stderr), at most 4 KB. */
  output: string;
  error?: string;
}

const MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};
const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of the month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
  { name: 'day of the week', min: 0, max: 7, names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
] as const;

export interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  /** Day of month and day of week both restricted: either may match, as in cron. */
  either: boolean;
}

/** Parses a cron expression; throws with what is wrong. */
export function parseCron(expr: string): Cron {
  const text = MACROS[expr.trim().toLowerCase()] ?? expr.trim();
  const parts = text.split(/\s+/);
  if (parts.length !== 5) throw new Error(`${expr} is not a schedule: five fields (minute hour day month weekday) or @hourly, @daily, @weekly, @monthly`);
  const sets = parts.map((p, i) => field(p, FIELDS[i]!));
  const [minute, hour, dom, month, dow] = sets as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  if (dow.has(7)) dow.add(0);
  dow.delete(7);
  return { minute, hour, dom, month, dow, either: parts[2] !== '*' && parts[4] !== '*' };
}

function field(text: string, f: (typeof FIELDS)[number]): Set<number> {
  const out = new Set<number>();
  const num = (v: string): number => {
    const named = 'names' in f ? (f.names as readonly string[]).indexOf(v.toLowerCase()) : -1;
    const n = named >= 0 ? named + (f.name === 'month' ? 1 : 0) : /^\d+$/.test(v) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < f.min || n > f.max) throw new Error(`${v} is not a ${f.name} (${f.min}-${f.max})`);
    return n;
  };
  for (const item of text.split(',')) {
    const [range, stepText] = item.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`${item}: the step after / must be a whole number from 1`);
    let lo: number;
    let hi: number;
    if (range === '*') [lo, hi] = [f.min, f.max];
    else if (range!.includes('-')) [lo, hi] = range!.split('-').map(num) as [number, number];
    else [lo, hi] = [num(range!), stepText === undefined ? num(range!) : f.max];
    if (lo > hi) throw new Error(`${item}: the range runs backwards`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Whether the schedule fires in the minute holding `d` (local time of tubd: its TZ). */
export function cronMatches(c: Cron, d: Date): boolean {
  if (!c.minute.has(d.getMinutes()) || !c.hour.has(d.getHours()) || !c.month.has(d.getMonth() + 1)) return false;
  const dom = c.dom.has(d.getDate());
  const dow = c.dow.has(d.getDay());
  return c.either ? dom || dow : dom && dow;
}

/** The next minute after `from` the schedule fires, within a year and a day; undefined if never. */
export function nextRun(c: Cron, from: Date): Date | undefined {
  const d = new Date(from);
  d.setSeconds(0, 0);
  for (let i = 0; i < 366 * 24 * 60 + 1440; i++) {
    d.setMinutes(d.getMinutes() + 1);
    if (cronMatches(c, d)) return new Date(d);
  }
  return undefined;
}

export const TASK_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** Checks tub.yaml's tasks: entry; throws a message for tub.yaml. */
export function parseTasks(raw: unknown): TaskDecl[] {
  if (!Array.isArray(raw)) throw new Error('tub.yaml tasks must be a list of {name, service, command, schedule}');
  const out: TaskDecl[] = [];
  for (const t of raw) {
    if (!t || typeof t !== 'object') throw new Error('each of tub.yaml tasks is {name, service, command, schedule, timeout?}');
    const r = t as Record<string, unknown>;
    const name = String(r.name ?? '');
    if (!TASK_NAME.test(name)) throw new Error(`tub.yaml task name ${name || '(none)'}: letters, digits, - and _, at most 40`);
    if (out.some((x) => x.name === name)) throw new Error(`tub.yaml has two tasks named ${name}`);
    if (typeof r.service !== 'string' || !r.service) throw new Error(`tub.yaml task ${name} needs service: the service it runs in`);
    const command = r.command;
    if (!(typeof command === 'string' && command.trim()) && !(Array.isArray(command) && command.length && command.every((x) => typeof x === 'string'))) {
      throw new Error(`tub.yaml task ${name} needs command: a shell command line, or a list of the program and its arguments`);
    }
    if (typeof r.schedule !== 'string') throw new Error(`tub.yaml task ${name} needs schedule: cron, such as "0 3 * * *", or @daily`);
    try {
      parseCron(r.schedule);
    } catch (err) {
      throw new Error(`tub.yaml task ${name}: ${(err as Error).message}`);
    }
    let timeout: number | undefined;
    if (r.timeout !== undefined) {
      timeout = Number(r.timeout);
      if (!Number.isInteger(timeout) || timeout < 1 || timeout > 86_400) throw new Error(`tub.yaml task ${name}: timeout is seconds, 1 to 86400`);
    }
    out.push({ name, service: r.service, command: command as string | string[], schedule: r.schedule, ...(timeout ? { timeout } : {}) });
  }
  return out;
}

/** The last runs of each tub's tasks, in <stateDir>/tasks/<tub>.json: the newest 20 per task. */
export class TaskRuns {
  private readonly dir: string;
  private readonly cache = new Map<string, TaskRun[]>();
  private chain: Promise<unknown> = Promise.resolve();
  constructor(stateDir: string) {
    this.dir = path.join(stateDir, 'tasks');
  }
  async list(tub: string): Promise<TaskRun[]> {
    let runs = this.cache.get(tub);
    if (!runs) {
      runs = JSON.parse(await readFile(path.join(this.dir, `${tub}.json`), 'utf8').catch(() => '[]')) as TaskRun[];
      this.cache.set(tub, runs);
    }
    return runs;
  }
  /** One at a time: tasks that end together would write over each other. */
  add(tub: string, run: TaskRun): Promise<void> {
    const next = this.chain.then(() => this.write(tub, run));
    this.chain = next.catch(() => undefined);
    return next;
  }
  private async write(tub: string, run: TaskRun): Promise<void> {
    const runs = [run, ...(await this.list(tub))];
    const seen = new Map<string, number>();
    const kept = runs.filter((r) => {
      const n = (seen.get(r.task) ?? 0) + 1;
      seen.set(r.task, n);
      return n <= 20;
    });
    this.cache.set(tub, kept);
    await mkdir(this.dir, { recursive: true });
    const file = path.join(this.dir, `${tub}.json`);
    await writeFile(`${file}.tmp`, JSON.stringify(kept, null, 1) + '\n');
    await rename(`${file}.tmp`, file);
  }
  async remove(tub: string): Promise<void> {
    this.cache.delete(tub);
    await rm(path.join(this.dir, `${tub}.json`), { force: true });
  }
}
