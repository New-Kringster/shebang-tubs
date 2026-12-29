// Web analytics for tubs: who visits a tub's public address, live and over
// time, its most popular pages, and events the app counts itself. What is
// counted, and how visitors stay anonymous, is in core.ts.
//
// Every public address of a tub sends /_shebang/ to tubd (edge.ts
// SHEBANG_PATH), so a page needs one tag:
//
//   <script defer src="/_shebang/analytics.js"></script>
//   shebang.track('signup', {plan: 'pro'})   // custom events, any time after
//
// Beacons come back to this tubd and are kept in .tubd/analytics.db until the
// tub is deleted: nothing leaves the machine. The owner can turn any tub off,
// on its own page; the API can also turn the tag off for every tub (mode).
// While off, the script only defines shebang.track, which does nothing.
//
// Beside the tag, traffic analytics (traffic.ts) counts every request
// tubd's Caddy passes to a tub, from its access log: Coolify's way, which
// needs nothing in the tub's pages. A tub's report is built on the tag where
// its pages carry it (it has pageviews) and on the requests where they don't;
// either way it has the requests, bandwidth, errors, response times and bots
// only the log sees. The owner can turn traffic analytics off; the tubs'
// addresses then go to them straight, without Caddy (edge.ts).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore, BEACON_MAX, parseBeacon, RANGES, trackerScript, type Range } from './core.ts';
import { LogTail, parseAccessLine, TrafficStore, utcDay, type DayTotal, type Hit, type TrafficReport } from './traffic.ts';
import { COLLECT_PATH, SCRIPT_MAX_AGE, SCRIPT_PATH, TubError, type VisitCounter, type VisitTotals } from 'tubd/module';

export const MODES = ['local', 'off'] as const;
export type AnalyticsMode = (typeof MODES)[number];
/** Most events this machine keeps for one tub in a day, and for how long. */
const LOCAL_CAP = 200_000;
const LOCAL_KEEP_DAYS = 90;
/** How many of the last days come with the totals. */
const TOTAL_DAYS = 30;
const TUBS_TTL = 30_000;

/** Everything this instance has served since it began counting, the tubs since deleted too. */
export interface Totals {
  /** The first day with anything counted (UTC). */
  since: string | null;
  /** null: nothing counts it, and nothing ever did. */
  bytesOut: number | null;
  visitors: number | null;
  /** The last 30 days, oldest first, without those that had nothing. */
  days: DayTotal[];
}

interface Saved {
  /** Whether the tag counts on this machine, or not at all. */
  mode: AnalyticsMode;
  /** Tubs the owner turned off. */
  off: string[];
  /** Traffic analytics: Caddy in front of every address, its log counted. */
  traffic: boolean;
}

export interface AnalyticsDeps {
  /** Where each of its files is. */
  path: (name: string) => string;
  /** Each tub, with the hostnames of its public addresses. */
  tubs: () => Promise<{ name: string; hostnames: string[] }[]>;
  /** The visitor's address: CF-Connecting-IP when the request came through a connector. */
  clientAddress: (req: IncomingMessage) => Promise<string>;
  /** A database in memory, for tests. */
  memory?: boolean;
  /** Caddy's access log (traffic.ts); without one there are no traffic figures. */
  trafficLog?: string;
  /** Called after traffic analytics is turned on or off: the addresses change course. */
  onTraffic?: () => Promise<void>;
}

export interface AnalyticsSettings {
  mode: AnalyticsMode;
  /** The tag a tub's pages carry. */
  tag: string;
  /** Whether traffic analytics (tubd's Caddy in front, its log counted) is on. */
  traffic: boolean;
  tubs: { name: string; hostnames: string[]; off: boolean; visitors24h?: number; pageviews24h?: number; live?: number; requests24h?: number; trafficVisitors24h?: number }[];
}

export class TubAnalytics implements VisitCounter {
  private readonly deps: AnalyticsDeps;
  private readonly file: string;
  private saved: Saved = { mode: 'local', off: [], traffic: true };
  private db?: DatabaseSync;
  private core?: AnalyticsStore;
  private trafficDb?: DatabaseSync;
  private trafficCore?: TrafficStore;
  private reading = false;
  /** Counting and adding up that is under way. */
  private readonly work = new Set<Promise<unknown>>();
  private tubCache?: { at: number; byHost: Map<string, string>; list: { name: string; hostnames: string[] }[] };

  constructor(deps: AnalyticsDeps) {
    this.deps = deps;
    this.file = deps.path('analytics.json');
  }

  async init(): Promise<void> {
    // Not guessed at: a tub the owner turned off must not be counted again.
    const damaged = () => new TubError(500, 'The analytics settings can’t be read (.tubd/analytics.json).');
    let text: string, s: Partial<Saved>;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (err) {
      // Nothing saved yet: collect locally.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw damaged();
    }
    try { s = JSON.parse(text) as Partial<Saved>; } catch { throw damaged(); }
    if (typeof s !== 'object' || s === null) throw damaged();
    this.saved = {
      // A file from when Shebang could count says so: those tubs are counted here now.
      mode: s.mode === 'off' ? 'off' : 'local',
      off: Array.isArray(s.off) ? s.off.filter((x) => typeof x === 'string') : [],
      traffic: s.traffic !== false,
    };
  }

  /** How many tubs with an address are counted, as last looked. */
  get counted(): number {
    if (this.mode === 'off' && !this.traffic) return 0;
    return this.tubCache?.list.filter((t) => t.hostnames.length && !this.saved.off.includes(t.name)).length ?? 0;
  }

  /** Looks up the tubs and their addresses, for `counted`. */
  async look(): Promise<void> {
    await this.tubs(true);
  }

  get mode(): AnalyticsMode {
    return this.saved.mode;
  }

  /** Whether traffic analytics is on: edge.ts then puts Caddy in front of every address. */
  get traffic(): boolean {
    return this.saved.traffic;
  }

  /** The local database, opened on first use. */
  private local(): AnalyticsStore {
    if (!this.core) {
      this.db = new DatabaseSync(this.deps.memory ? ':memory:' : this.deps.path('analytics.db'));
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
      this.core = new AnalyticsStore(this.db);
    }
    return this.core;
  }

  /** The traffic database, opened on first use. */
  private trafficStore(): TrafficStore {
    if (!this.trafficCore) {
      this.trafficDb = new DatabaseSync(this.deps.memory ? ':memory:' : this.deps.path('traffic.db'));
      this.trafficDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
      this.trafficCore = new TrafficStore(this.trafficDb);
    }
    return this.trafficCore;
  }

  private async save(s: Saved): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.saved = s;
  }

  private async tubs(fresh = false) {
    if (!fresh && this.tubCache && Date.now() - this.tubCache.at < TUBS_TTL) return this.tubCache;
    const list = await this.deps.tubs();
    const byHost = new Map<string, string>();
    for (const t of list) for (const h of t.hostnames) byHost.set(h.toLowerCase(), t.name);
    this.tubCache = { at: Date.now(), byHost, list };
    return this.tubCache;
  }

  // --- the owner -----------------------------------------------------------------------

  /** Use the same per-tub preference as the dashboard. Only totals leave this method. */
  async telemetry(): Promise<VisitTotals> {
    const { list } = await this.tubs(true);
    const traffic = this.traffic && this.deps.trafficLog ? this.trafficStore() : undefined;
    const counts = new Map(traffic?.glance(Date.now(), true).map(row => [row.tub, row]));
    const local = this.mode === 'local' ? this.local() : undefined;
    const total = { tubs: 0, pageviews5m: 0, liveVisitors: 0, pageviews24h: 0, visitors24h: 0, requests24h: 0 };
    for (const { name } of list) {
      if (this.saved.off.includes(name)) continue;
      total.tubs++;
      const tag = local?.glance(name);
      const tr = counts.get(name);
      total.requests24h += tr?.requests ?? 0;
      if (tag && (tag.pageviews24h || tag.live)) {
        total.pageviews24h += tag.pageviews24h;
        total.visitors24h += tag.visitors24h;
        total.liveVisitors += tag.live;
        total.pageviews5m += local?.liveViews(name) ?? 0;
      } else if (tr && traffic) {
        total.pageviews24h += tr.views;
        total.visitors24h += tr.visitors;
        const live = traffic.livePages(name);
        total.liveVisitors += live.visitors;
        total.pageviews5m += live.views;
      }
    }
    return total;
  }

  async settings(): Promise<AnalyticsSettings> {
    const { list } = await this.tubs(true);
    const glance = new Map(this.mode === 'local' ? list.map((t) => [t.name, this.local().glance(t.name)]) : []);
    const traffic = new Map(this.deps.trafficLog ? this.trafficStore().glance().map((g) => [g.tub, g]) : []);
    return {
      mode: this.mode,
      tag: `<script defer src="${SCRIPT_PATH}"></script>`,
      traffic: this.traffic,
      tubs: list.map((t) => {
        const g = glance.get(t.name);
        const tr = traffic.get(t.name);
        return {
          name: t.name,
          hostnames: t.hostnames,
          off: this.saved.off.includes(t.name),
          ...(g ? { visitors24h: g.visitors24h, pageviews24h: g.pageviews24h, live: g.live } : {}),
          ...(tr ? { requests24h: tr.requests, trafficVisitors24h: tr.visitors } : {}),
        };
      }),
    };
  }

  /** Turns the tag's counting on or off for every tub. */
  async setMode(mode: unknown): Promise<AnalyticsSettings> {
    if (!MODES.includes(mode as AnalyticsMode)) throw new TubError(400, `mode must be ${MODES.join(' or ')}`);
    await this.save({ ...this.saved, mode: mode as AnalyticsMode });
    return this.settings();
  }

  /** Turns traffic analytics on or off: Caddy goes in front of every address, or comes out. */
  async setTraffic(on: unknown): Promise<AnalyticsSettings> {
    if (typeof on !== 'boolean') throw new TubError(400, 'traffic is true or false');
    if (on !== this.traffic) {
      await this.save({ ...this.saved, traffic: on });
      await this.deps.onTraffic?.();
    }
    return this.settings();
  }

  /** Turns one tub's analytics off or on. */
  async setTubOff(tub: string, off: boolean): Promise<{ name: string; off: boolean }> {
    const { list } = await this.tubs(true);
    if (!list.some((t) => t.name === tub)) throw new TubError(404, `no tub named ${tub}`);
    if (!off && this.mode === 'off' && !this.traffic) {
      // Nothing is counted on this instance: start for this tub alone.
      await this.save({ mode: 'local', traffic: true, off: list.map((t) => t.name).filter((n) => n !== tub).sort() });
      await this.deps.onTraffic?.();
      return { name: tub, off };
    }
    const set = new Set(this.saved.off);
    if (off) set.add(tub);
    else set.delete(tub);
    await this.save({ ...this.saved, off: [...set].sort() });
    return { name: tub, off };
  }

  /** A tub's figures. */
  async report(tub: string, q: URLSearchParams): Promise<Record<string, unknown>> {
    const { list } = await this.tubs();
    const t = list.find((x) => x.name === tub);
    if (!t) throw new TubError(404, `no tub named ${tub}`);
    const range = (q.get('range') ?? '7d') as Range;
    if (!(range in RANGES)) throw new TubError(400, `range must be one of ${Object.keys(RANGES).join(', ')}`);
    const tz = Number(q.get('tz') ?? 0);
    if (!Number.isFinite(tz)) throw new TubError(400, 'tz is minutes east of UTC');
    const off = this.saved.off.includes(tub);
    const traffic: TrafficReport | null = this.deps.trafficLog && this.traffic && !off ? this.trafficStore().report(tub, range, { tzOffset: tz }) : null;
    const script: Record<string, unknown> = this.mode === 'local' ? { source: 'local', ...this.local().report(tub, range, { tzOffset: tz }) } : { source: null };
    // The tag where the tub's pages carry it; the requests where they don't.
    const tagged = script.source === 'local' && (Number((script.totals as { pageviews?: number } | undefined)?.pageviews) > 0 || Number((script.live as { visitors?: number } | undefined)?.visitors) > 0);
    const basis = tagged ? 'tag' : traffic ? 'traffic' : script.source ? 'tag' : null;
    return { tub, mode: this.mode, trafficOn: !!this.deps.trafficLog && this.traffic, off, hostnames: t.hostnames, tag: `<script defer src="${SCRIPT_PATH}"></script>`, ...script, basis, traffic };
  }

  // --- traffic (Caddy's access log) ---------------------------------------------------------

  /**
   * Counts the log's new lines. A line for an address no tub has, or a tub
   * that is off, is skipped; with traffic analytics off every line is.
   * Returns how many requests were counted.
   */
  ingest(): Promise<number> {
    return this.busy(this.readLog());
  }

  private async readLog(): Promise<number> {
    if (!this.deps.trafficLog || this.reading) return 0;
    this.reading = true;
    try {
      const store = this.trafficStore();
      const got = await new LogTail(this.deps.trafficLog).read(store.position());
      if (!got) return 0;
      const hits: { tub: string; hit: Hit }[] = [];
      if (this.traffic && got.lines.length) {
        const { byHost } = await this.tubs();
        for (const line of got.lines) {
          const hit = parseAccessLine(line);
          const tub = hit && byHost.get(hit.host);
          if (hit && tub && !this.saved.off.includes(tub)) hits.push({ tub, hit });
        }
      }
      store.add(hits, got.pos);
      return hits.length;
    } finally {
      this.reading = false;
    }
  }

  /** Every tub's last 24 hours, busiest first, and the requests per hour: for the dashboard. */
  async fleetTraffic(): Promise<{ traffic: boolean; series: { t: string; requests: number; errors: number }[]; tubs: { tub: string; requests: number; visitors: number; bytesOut: number; s5xx: number; bots: number }[] }> {
    if (!this.deps.trafficLog) return { traffic: false, series: [], tubs: [] };
    const { list } = await this.tubs();
    const names = new Set(list.map((t) => t.name));
    const store = this.trafficStore();
    return { traffic: this.traffic, series: store.fleetSeries(), tubs: store.glance().filter((g) => names.has(g.tub)) };
  }

  /**
   * Each tub's days after `through`, from the detail. A day's visitors come
   * from the tag where the tub's pages carried it that day and from the
   * requests where they didn't, as in its report.
   */
  private tubDays(through: string): (DayTotal & { tub: string })[] {
    const days = new Map(this.trafficStore().tubDays(through).map((d) => [`${d.tub} ${d.day}`, d]));
    for (const t of this.local().siteDays(through)) {
      const k = `${t.site} ${t.day}`, d = days.get(k);
      if (!d) days.set(k, { tub: t.site, day: t.day, bytesOut: 0, visitors: t.visitors });
      else if (t.pageviews) d.visitors = t.visitors;
    }
    return [...days.values()];
  }

  /** What every tub served and how many came, since this instance began counting. */
  async totals(now = Date.now()): Promise<Totals> {
    const { through, days } = this.trafficStore().kept();
    const byDay = new Map(days.map((d) => [d.day, { ...d }]));
    for (const { day, bytesOut, visitors } of this.tubDays(through)) {
      const d = byDay.get(day);
      if (!d) byDay.set(day, { day, bytesOut, visitors });
      else {
        d.bytesOut += bytesOut;
        d.visitors += visitors;
      }
    }
    const all = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    const bytesOut = all.reduce((n, d) => n + d.bytesOut, 0), visitors = all.reduce((n, d) => n + d.visitors, 0);
    const traffic = this.traffic && !!this.deps.trafficLog, from = utcDay(now - (TOTAL_DAYS - 1) * 86400_000);
    return {
      since: all[0]?.day ?? null,
      bytesOut: bytesOut || traffic ? bytesOut : null,
      visitors: visitors || traffic || this.mode === 'local' ? visitors : null,
      days: all.filter((d) => d.day >= from),
    };
  }

  // --- visitors (the /_shebang/ path on every tub address) -----------------------------------

  /** Answers /_shebang/... ; false when the path is not one of these. */
  async route(req: IncomingMessage, res: ServerResponse, p: string, method: string): Promise<boolean> {
    if (p !== SCRIPT_PATH && p !== COLLECT_PATH) return false;
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    const { byHost } = await this.tubs();
    const tub = byHost.get(host);
    if (p === SCRIPT_PATH) {
      if (method !== 'GET' && method !== 'HEAD') return reply(res, 405, 'text/plain', 'method not allowed'), true;
      const body = trackerScript(tub && this.mode === 'local' && !this.saved.off.includes(tub) ? { endpoint: COLLECT_PATH } : {});
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': `public, max-age=${SCRIPT_MAX_AGE}`, 'x-content-type-options': 'nosniff' });
      res.end(method === 'HEAD' ? undefined : body);
      return true;
    }
    if (method !== 'POST') return reply(res, 405, 'text/plain', 'method not allowed'), true;
    if (!tub || this.mode !== 'local' || this.saved.off.includes(tub)) {
      req.resume();
      return reply(res, 404, 'application/json', '{"ok":false,"result":"dropped","reason":"not collecting here"}'), true;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > BEACON_MAX) return reply(res, 413, 'application/json', '{"ok":false,"result":"dropped","reason":"too large"}'), true;
      chunks.push(c as Buffer);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return reply(res, 400, 'application/json', '{"ok":false,"result":"dropped","reason":"not JSON"}'), true;
    }
    const b = parseBeacon(raw);
    if (typeof b === 'string') return reply(res, 400, 'application/json', JSON.stringify({ ok: false, result: 'dropped', reason: b })), true;
    const h = (k: string) => {
      const v = req.headers[k];
      return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
    };
    const result = this.local().record(tub, b, { ip: await this.deps.clientAddress(req), userAgent: h('user-agent') ?? '', country: h('cf-ipcountry') ?? null }, { dailyCap: LOCAL_CAP });
    return reply(res, result === 'capped' ? 429 : 202, 'application/json', JSON.stringify({ ok: result === 'ok', result })), true;
  }

  // --- every few minutes -------------------------------------------------------------------

  /** Adds up finished days, and forgets tubs that are gone and old events. */
  tidy(now = Date.now()): Promise<void> {
    return this.busy(this.addUp(now));
  }

  private async addUp(now: number): Promise<void> {
    const { list } = await this.tubs(true);
    const names = new Set(list.map((t) => t.name));
    const tag = this.local(), traffic = this.trafficStore();
    // Yesterday stays open for lines of the log that come late.
    const through = utcDay(now - 2 * 86400_000), before = traffic.kept().through;
    if (through > before) traffic.keep(this.tubDays(before).filter((d) => d.day <= through), { through });
    // A deleted tub's open days go into the totals before its detail goes.
    const gone = new Set([...tag.sites(), ...traffic.tubs()].filter((n) => !names.has(n)));
    if (gone.size) {
      const open = this.tubDays(traffic.kept().through);
      for (const tub of gone) {
        traffic.keep(open.filter((d) => d.tub === tub), { forget: tub });
        tag.forget(tub);
      }
    }
    tag.sweep(() => LOCAL_KEEP_DAYS, now);
    traffic.sweep(LOCAL_KEEP_DAYS, now);
    const off = this.saved.off.filter((t) => names.has(t));
    if (off.length !== this.saved.off.length) await this.save({ ...this.saved, off });
  }

  private busy<T>(work: Promise<T>): Promise<T> {
    this.work.add(work);
    const done = () => void this.work.delete(work);
    work.then(done, done);
    return work;
  }

  /** Closes the databases once what is under way is through. */
  async close(): Promise<void> {
    await Promise.allSettled(this.work);
    this.db?.close();
    this.trafficDb?.close();
  }
}

function reply(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}
