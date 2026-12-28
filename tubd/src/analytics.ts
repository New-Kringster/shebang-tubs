// Web analytics for tubs: who visits a tub's public address, live and over
// time, its most popular pages, and events the app counts itself. What is
// counted, and how visitors stay anonymous, is in analytics-core.ts (the
// same file shebang services uses).
//
// Every public address of a tub sends /_shebang/ to tubd (edge.ts
// SHEBANG_PATH), so a page needs one tag, the same whoever collects:
//
//   <script defer src="/_shebang/analytics.js"></script>
//   shebang.track('signup', {plan: 'pro'})   // custom events, any time after
//
// The owner chooses who collects, for each tub on its own page (the API can
// also set it for every tub at once):
//
//   local    beacons come back through the tunnel to this tubd and are kept
//            in .tubd/analytics.db. Nothing leaves the machine, but every
//            visitor's pageviews and minute pings are requests to it.
//   shebang  beacons go straight from visitors' browsers to shebang
//            services, so the machine serves only the script. It is a Shebang
//            service: it needs the agreement and a connected account in the
//            beta, and until then pages get the script that does nothing.
//   off      the script only defines shebang.track, which does nothing.
//
// and can turn any tub off. Leaving shebang (another mode, or the tub
// switched off) deletes what shebang services collected; disconnecting the
// account does too, on their side. What this machine collected stays until
// its tub is deleted.
// Beside the tag, traffic analytics (src/traffic.ts) counts every request
// tubd's Caddy passes to a tub, from its access log: Coolify's way, which
// needs nothing in the tub's pages. A tub's report is built on the tag where
// its pages carry it (it has pageviews) and on the requests where they don't;
// either way it has the requests, bandwidth, errors, response times and bots
// only the log sees. The owner can turn traffic analytics off; the tubs'
// addresses then go to them straight, without Caddy (edge.ts).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore, BEACON_MAX, parseBeacon, RANGES, trackerScript, type Range } from './analytics-core.ts';
import { LogTail, parseAccessLine, TrafficStore, type Hit, type TrafficReport } from './traffic.ts';
import { TubError } from './errors.ts';
import type { AnalyticsApi, AnalyticsSite } from './shebang-services.ts';

export const MODES = ['local', 'shebang', 'off'] as const;
export type AnalyticsMode = (typeof MODES)[number];
export const SCRIPT_PATH = '/_shebang/analytics.js';
export const COLLECT_PATH = '/_shebang/analytics/e';
/** Most events this machine keeps for one tub in a day, and for how long. */
const LOCAL_CAP = 200_000;
const LOCAL_KEEP_DAYS = 90;
/** Browsers keep the script this long, so a mode change reaches every visitor within it. */
const SCRIPT_MAX_AGE = 300;
const SITE_TTL = 10 * 60_000;
const TUBS_TTL = 30_000;

interface Saved {
  /** Who collects for a tub that has no choice of its own. */
  mode: AnalyticsMode;
  /** Who collects for the tubs that have one. */
  tubs: Record<string, 'local' | 'shebang'>;
  /** Tubs the owner turned off. */
  off: string[];
  /** Traffic analytics: Caddy in front of every address, its log counted. */
  traffic: boolean;
}

export interface AnalyticsDeps {
  stateDir: string;
  /** Each tub, with the hostnames of its public addresses. */
  tubs: () => Promise<{ name: string; hostnames: string[] }[]>;
  /** shebang services' analytics, while the account is connected; `ready` says whether it may be used now (agreed, in the beta). */
  shebang?: () => { api: AnalyticsApi; ready: boolean; reason?: string } | undefined;
  /** The visitor's address: CF-Connecting-IP when the request came through a connector. */
  clientAddress: (req: IncomingMessage) => Promise<string>;
  /** A database in memory, for tests. */
  memory?: boolean;
  /** Caddy's access log (src/traffic.ts); without one there are no traffic figures. */
  trafficLog?: string;
  /** Called after traffic analytics is turned on or off: the addresses change course. */
  onTraffic?: () => Promise<void>;
}

export interface AnalyticsSettings {
  mode: AnalyticsMode;
  /** Whether shebang can collect now, and why not. */
  shebang: { available: boolean; reason?: string };
  /** The tag a tub's pages carry. */
  tag: string;
  /** Whether traffic analytics (tubd's Caddy in front, its log counted) is on. */
  traffic: boolean;
  tubs: { name: string; hostnames: string[]; off: boolean; mode: AnalyticsMode; visitors24h?: number; pageviews24h?: number; live?: number; requests24h?: number; trafficVisitors24h?: number }[];
}

export class TubAnalytics {
  private readonly deps: AnalyticsDeps;
  private readonly file: string;
  private saved: Saved = { mode: 'local', tubs: {}, off: [], traffic: true };
  private db?: DatabaseSync;
  private core?: AnalyticsStore;
  private trafficDb?: DatabaseSync;
  private trafficCore?: TrafficStore;
  private reading = false;
  /** Sites registered with shebang services: tub -> site and when it was checked. */
  private sites = new Map<string, { site: AnalyticsSite; key: string; at: number }>();
  private tubCache?: { at: number; byHost: Map<string, string>; list: { name: string; hostnames: string[] }[] };

  constructor(deps: AnalyticsDeps) {
    this.deps = deps;
    this.file = path.join(deps.stateDir, 'analytics.json');
  }

  async init(): Promise<void> {
    try {
      const s = JSON.parse(await readFile(this.file, 'utf8')) as Partial<Saved>;
      this.saved = {
        mode: MODES.includes(s.mode as AnalyticsMode) ? (s.mode as AnalyticsMode) : 'local',
        tubs: Object.fromEntries(Object.entries(s.tubs ?? {}).filter(([, m]) => m === 'local' || m === 'shebang')),
        off: Array.isArray(s.off) ? s.off.filter((x) => typeof x === 'string') : [],
        traffic: s.traffic !== false,
      };
    } catch {
      // Nothing saved yet: collect locally.
    }
  }

  get mode(): AnalyticsMode {
    return this.saved.mode;
  }

  /** Who collects for one tub. */
  private modeOf(tub: string): AnalyticsMode {
    return (Object.hasOwn(this.saved.tubs, tub) ? this.saved.tubs[tub] : undefined) ?? this.saved.mode;
  }

  /** Whether traffic analytics is on: edge.ts then puts Caddy in front of every address. */
  get traffic(): boolean {
    return this.saved.traffic;
  }

  /** The local database, opened on first use. */
  private local(): AnalyticsStore {
    if (!this.core) {
      this.db = new DatabaseSync(this.deps.memory ? ':memory:' : path.join(this.deps.stateDir, 'analytics.db'));
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
      this.core = new AnalyticsStore(this.db);
    }
    return this.core;
  }

  /** The traffic database, opened on first use. */
  private trafficStore(): TrafficStore {
    if (!this.trafficCore) {
      this.trafficDb = new DatabaseSync(this.deps.memory ? ':memory:' : path.join(this.deps.stateDir, 'traffic.db'));
      this.trafficDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
      this.trafficCore = new TrafficStore(this.trafficDb);
    }
    return this.trafficCore;
  }

  private async save(s: Saved): Promise<void> {
    await mkdir(this.deps.stateDir, { recursive: true });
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

  private shebangNow(): { api?: AnalyticsApi; reason?: string } {
    const s = this.deps.shebang?.();
    if (!s) return { reason: 'connect your shebang account in Settings > Shebang services first' };
    if (!s.ready) return { reason: s.reason ?? 'Shebang services are not available' };
    return { api: s.api };
  }

  /** The tub's site on shebang services, registered (or its hostnames updated) when not checked lately. */
  private async site(api: AnalyticsApi, tub: string, hostnames: string[]): Promise<AnalyticsSite> {
    const key = [...hostnames].sort().join(' ');
    const have = this.sites.get(tub);
    if (have && have.key === key && Date.now() - have.at < SITE_TTL) return have.site;
    const site = await api.register(tub, hostnames);
    this.sites.set(tub, { site, key, at: Date.now() });
    return site;
  }

  // --- the owner -----------------------------------------------------------------------

  /** Use the same per-tub preference as the dashboard. Only totals leave this method. */
  async telemetry() {
    const { list } = await this.tubs(true);
    const traffic = this.traffic && this.deps.trafficLog ? this.trafficStore() : undefined;
    const counts = new Map(traffic?.glance(Date.now(), true).map(row => [row.tub, row]));
    const api = list.some((t) => this.modeOf(t.name) === 'shebang') ? this.shebangNow().api : undefined;
    const hosted = new Map((await api?.summary().catch(() => undefined))?.sites.map(row => [row.tub, row]));
    const total = { tubs: 0, pageviews5m: 0, liveVisitors: 0, pageviews24h: 0, visitors24h: 0, requests24h: 0 };
    for (const { name } of list) {
      if (this.saved.off.includes(name)) continue;
      total.tubs++;
      const mode = this.modeOf(name);
      const local = mode === 'local' ? this.local() : undefined;
      const tag = local?.glance(name) ?? (mode === 'shebang' ? hosted.get(name) : undefined);
      const tr = counts.get(name);
      total.requests24h += tr?.requests ?? 0;
      if (tag && (tag.pageviews24h || tag.live)) {
        total.pageviews24h += tag.pageviews24h;
        total.visitors24h += tag.visitors24h;
        total.liveVisitors += tag.live;
        total.pageviews5m += local?.liveViews(name) ?? traffic?.livePages(name).views ?? 0;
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
    const sb = this.shebangNow();
    const hosted = sb.api && list.some((t) => this.modeOf(t.name) === 'shebang') ? await sb.api.summary().catch(() => undefined) : undefined;
    const glance = new Map((hosted?.sites ?? []).filter((s) => this.modeOf(s.tub) === 'shebang').map((s) => [s.tub, s as { visitors24h: number; pageviews24h: number; live: number }]));
    for (const { name } of list) if (this.modeOf(name) === 'local') glance.set(name, this.local().glance(name));
    const traffic = new Map(this.deps.trafficLog ? this.trafficStore().glance().map((g) => [g.tub, g]) : []);
    return {
      mode: this.mode,
      shebang: { available: !!sb.api, ...(sb.reason ? { reason: sb.reason } : {}) },
      tag: `<script defer src="${SCRIPT_PATH}"></script>`,
      traffic: this.traffic,
      tubs: list.map((t) => {
        const g = glance.get(t.name);
        const tr = traffic.get(t.name);
        return {
          name: t.name,
          hostnames: t.hostnames,
          off: this.saved.off.includes(t.name),
          mode: this.modeOf(t.name),
          ...(g ? { visitors24h: g.visitors24h, pageviews24h: g.pageviews24h, live: g.live } : {}),
          ...(tr ? { requests24h: tr.requests, trafficVisitors24h: tr.visitors } : {}),
        };
      }),
    };
  }

  /** Changes who collects for every tub. Leaving shebang deletes what shebang services collected. */
  async setMode(mode: unknown): Promise<AnalyticsSettings> {
    if (!MODES.includes(mode as AnalyticsMode)) throw new TubError(400, `mode must be one of ${MODES.join(', ')}`);
    const next = mode as AnalyticsMode;
    if (next === 'shebang') {
      const sb = this.shebangNow();
      if (!sb.api) throw new TubError(409, `analytics by shebang: ${sb.reason}`);
    }
    if (next !== 'shebang' && [this.mode, ...Object.values(this.saved.tubs)].includes('shebang')) {
      const sb = this.deps.shebang?.();
      if (sb) await sb.api.forgetAll();
      this.sites.clear();
    }
    await this.save({ ...this.saved, mode: next, tubs: {} });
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

  /** Turns one tub's analytics off or on. Off deletes what shebang services collected for it. */
  async setTubOff(tub: string, off: boolean): Promise<{ name: string; off: boolean }> {
    const { list } = await this.tubs(true);
    if (!list.some((t) => t.name === tub)) throw new TubError(404, `no tub named ${tub}`);
    const set = new Set(this.saved.off);
    if (off) {
      set.add(tub);
      const sb = this.deps.shebang?.();
      if (sb) await sb.api.forget(tub).catch(() => undefined);
      this.sites.delete(tub);
    } else if (this.modeOf(tub) === 'off' && !this.traffic) {
      // Nothing is counted on this instance: start for this tub, and leave the others as they are.
      for (const t of list) if (this.modeOf(t.name) === 'off') set.add(t.name);
      set.delete(tub);
      await this.save({ ...this.saved, mode: 'local', traffic: true, off: [...set].sort() });
      await this.deps.onTraffic?.();
      return { name: tub, off };
    } else set.delete(tub);
    await this.save({ ...this.saved, off: [...set].sort() });
    return { name: tub, off };
  }

  /** Changes who collects for one tub. Leaving shebang deletes what shebang services collected for it. */
  async setTubMode(tub: string, mode: 'local' | 'shebang'): Promise<{ name: string; mode: AnalyticsMode }> {
    const { list } = await this.tubs(true);
    if (!list.some((t) => t.name === tub)) throw new TubError(404, `no tub named ${tub}`);
    if (mode !== 'local' && mode !== 'shebang') throw new TubError(400, 'mode must be local or shebang');
    if (mode === 'shebang') {
      const sb = this.shebangNow();
      if (!sb.api) throw new TubError(409, `analytics by shebang: ${sb.reason}`);
    } else if (this.modeOf(tub) === 'shebang') {
      await this.deps.shebang?.()?.api.forget(tub);
      this.sites.delete(tub);
    }
    await this.save({ ...this.saved, tubs: { ...this.saved.tubs, [tub]: mode } });
    return { name: tub, mode };
  }

  /** A tub's figures from whoever collects them now. */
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
    const script = await this.scriptReport(tub, t.hostnames, range, tz, off);
    // The tag where the tub's pages carry it; the requests where they don't.
    const tagged = (script.source === 'local' || script.source === 'shebang') && (Number((script.totals as { pageviews?: number } | undefined)?.pageviews) > 0 || Number((script.live as { visitors?: number } | undefined)?.visitors) > 0);
    const basis = tagged ? 'tag' : traffic ? 'traffic' : script.source ? 'tag' : null;
    const sb = this.shebangNow();
    return { tub, mode: this.modeOf(tub), shebang: { available: !!sb.api, ...(sb.reason ? { reason: sb.reason } : {}) }, trafficOn: !!this.deps.trafficLog && this.traffic, off, hostnames: t.hostnames, tag: `<script defer src="${SCRIPT_PATH}"></script>`, ...script, basis, traffic };
  }

  /** The tag's figures, from whoever collects them now. */
  private async scriptReport(tub: string, hostnames: string[], range: Range, tz: number, off: boolean): Promise<Record<string, unknown>> {
    const mode = this.modeOf(tub);
    if (mode === 'local') return { source: 'local', ...this.local().report(tub, range, { tzOffset: tz }) };
    if (mode === 'shebang' && !off) {
      const sb = this.shebangNow();
      if (!sb.api) return { source: null, unavailable: sb.reason };
      // Registering first means a tub nobody has visited yet shows zeros rather than an error.
      if (hostnames.length) await this.site(sb.api, tub, hostnames);
      else return { source: null, unavailable: 'the tub has no public address' };
      const r = (await sb.api.report(tub, new URLSearchParams({ range, tz: String(tz) }).toString())) as Record<string, unknown>;
      return { ...r, source: 'shebang' };
    }
    return { source: null };
  }

  // --- traffic (Caddy's access log) ---------------------------------------------------------

  /**
   * Counts the log's new lines. A line for an address no tub has, or a tub
   * that is off, is skipped; with traffic analytics off every line is.
   * Returns how many requests were counted.
   */
  async ingest(): Promise<number> {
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

  // --- visitors (the /_shebang/ path on every tub address) -----------------------------------

  /** Answers /_shebang/... ; false when the path is not one of these. */
  async route(req: IncomingMessage, res: ServerResponse, p: string, method: string): Promise<boolean> {
    if (p !== SCRIPT_PATH && p !== COLLECT_PATH) return false;
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    const { byHost } = await this.tubs();
    const tub = byHost.get(host);
    if (p === SCRIPT_PATH) {
      if (method !== 'GET' && method !== 'HEAD') return reply(res, 405, 'text/plain', 'method not allowed'), true;
      const body = tub ? await this.script(tub).catch((e: Error) => (console.error(`analytics for ${tub}: ${e.message}`), trackerScript({}))) : trackerScript({});
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': `public, max-age=${SCRIPT_MAX_AGE}`, 'x-content-type-options': 'nosniff' });
      res.end(method === 'HEAD' ? undefined : body);
      return true;
    }
    if (method !== 'POST') return reply(res, 405, 'text/plain', 'method not allowed'), true;
    if (!tub || this.modeOf(tub) !== 'local' || this.saved.off.includes(tub)) {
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

  private async script(tub: string): Promise<string> {
    const mode = this.modeOf(tub);
    if (this.saved.off.includes(tub) || mode === 'off') return trackerScript({});
    if (mode === 'local') return trackerScript({ endpoint: COLLECT_PATH });
    const sb = this.shebangNow();
    if (!sb.api) return trackerScript({});
    const { list } = await this.tubs();
    const t = list.find((x) => x.name === tub);
    if (!t?.hostnames.length) return trackerScript({});
    const site = await this.site(sb.api, tub, t.hostnames);
    return trackerScript({ endpoint: site.collect, site: site.site });
  }

  // --- every few minutes -------------------------------------------------------------------

  /** Forgets tubs that are gone, here and on shebang services, and old local events. */
  async tidy(): Promise<void> {
    const { list } = await this.tubs(true);
    const names = new Set(list.map((t) => t.name));
    if (this.core) {
      for (const site of this.core.sites()) if (!names.has(site)) this.core.forget(site);
      this.core.sweep(() => LOCAL_KEEP_DAYS);
    }
    if (this.trafficCore) {
      for (const tub of this.trafficCore.tubs()) if (!names.has(tub)) this.trafficCore.forget(tub);
      this.trafficCore.sweep(LOCAL_KEEP_DAYS);
    }
    const off = this.saved.off.filter((t) => names.has(t));
    const tubs = Object.fromEntries(Object.entries(this.saved.tubs).filter(([t]) => names.has(t)));
    if (off.length !== this.saved.off.length || Object.keys(tubs).length !== Object.keys(this.saved.tubs).length) await this.save({ ...this.saved, off, tubs });
    const sb = this.shebangNow();
    if (sb.api) {
      const sum = await sb.api.summary().catch(() => undefined);
      for (const s of sum?.sites ?? []) {
        if (!names.has(s.tub) || this.modeOf(s.tub) !== 'shebang') {
          await sb.api.forget(s.tub).catch(() => undefined);
          this.sites.delete(s.tub);
        }
      }
    }
  }

  close(): void {
    this.db?.close();
    this.trafficDb?.close();
  }
}

function reply(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}
