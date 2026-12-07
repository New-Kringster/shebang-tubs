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
// The owner chooses who collects, for the whole instance:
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
// and can turn a single tub off. Leaving shebang (another mode, or the tub
// switched off) deletes what shebang services collected; disconnecting the
// account does too, on their side. What this machine collected stays until
// its tub is deleted.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AnalyticsStore, BEACON_MAX, parseBeacon, RANGES, trackerScript, type Range } from './analytics-core.ts';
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
  mode: AnalyticsMode;
  /** Tubs the owner turned off. */
  off: string[];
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
}

export interface AnalyticsSettings {
  mode: AnalyticsMode;
  /** Whether shebang can collect now, and why not. */
  shebang: { available: boolean; reason?: string };
  /** The tag a tub's pages carry. */
  tag: string;
  tubs: { name: string; hostnames: string[]; off: boolean; visitors24h?: number; pageviews24h?: number; live?: number }[];
}

export class TubAnalytics {
  private readonly deps: AnalyticsDeps;
  private readonly file: string;
  private saved: Saved = { mode: 'local', off: [] };
  private db?: DatabaseSync;
  private core?: AnalyticsStore;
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
      this.saved = { mode: MODES.includes(s.mode as AnalyticsMode) ? (s.mode as AnalyticsMode) : 'local', off: Array.isArray(s.off) ? s.off.filter((x) => typeof x === 'string') : [] };
    } catch {
      // Nothing saved yet: collect locally.
    }
  }

  get mode(): AnalyticsMode {
    return this.saved.mode;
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

  async settings(): Promise<AnalyticsSettings> {
    const { list } = await this.tubs(true);
    const sb = this.shebangNow();
    let glance = new Map<string, { visitors24h: number; pageviews24h: number; live: number }>();
    if (this.mode === 'local') glance = new Map(list.map((t) => [t.name, this.local().glance(t.name)]));
    else if (this.mode === 'shebang' && sb.api) {
      const sum = await sb.api.summary().catch(() => undefined);
      glance = new Map((sum?.sites ?? []).map((s) => [s.tub, s]));
    }
    return {
      mode: this.mode,
      shebang: { available: !!sb.api, ...(sb.reason ? { reason: sb.reason } : {}) },
      tag: `<script defer src="${SCRIPT_PATH}"></script>`,
      tubs: list.map((t) => {
        const g = glance.get(t.name);
        return { name: t.name, hostnames: t.hostnames, off: this.saved.off.includes(t.name), ...(g ? { visitors24h: g.visitors24h, pageviews24h: g.pageviews24h, live: g.live } : {}) };
      }),
    };
  }

  /** Changes who collects. Leaving shebang deletes what shebang services collected. */
  async setMode(mode: unknown): Promise<AnalyticsSettings> {
    if (!MODES.includes(mode as AnalyticsMode)) throw new TubError(400, `mode must be one of ${MODES.join(', ')}`);
    const next = mode as AnalyticsMode;
    if (next === 'shebang') {
      const sb = this.shebangNow();
      if (!sb.api) throw new TubError(409, `analytics by shebang: ${sb.reason}`);
    }
    if (this.mode === 'shebang' && next !== 'shebang') {
      const sb = this.deps.shebang?.();
      if (sb) await sb.api.forgetAll();
      this.sites.clear();
    }
    await this.save({ ...this.saved, mode: next });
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
    } else set.delete(tub);
    await this.save({ ...this.saved, off: [...set].sort() });
    return { name: tub, off };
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
    const base = { tub, mode: this.mode, off: this.saved.off.includes(tub), hostnames: t.hostnames, tag: `<script defer src="${SCRIPT_PATH}"></script>` };
    if (this.mode === 'local') return { ...base, source: 'local', ...this.local().report(tub, range, { tzOffset: tz }) };
    if (this.mode === 'shebang' && !base.off) {
      const sb = this.shebangNow();
      if (!sb.api) return { ...base, source: null, unavailable: sb.reason };
      // Registering first means a tub nobody has visited yet shows zeros rather than an error.
      if (t.hostnames.length) await this.site(sb.api, tub, t.hostnames);
      else return { ...base, source: null, unavailable: 'the tub has no public address' };
      const r = (await sb.api.report(tub, new URLSearchParams({ range, tz: String(tz) }).toString())) as Record<string, unknown>;
      return { ...base, ...r, source: 'shebang' };
    }
    return { ...base, source: null };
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

  private async script(tub: string): Promise<string> {
    if (this.saved.off.includes(tub) || this.mode === 'off') return trackerScript({});
    if (this.mode === 'local') return trackerScript({ endpoint: COLLECT_PATH });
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
    const off = this.saved.off.filter((t) => names.has(t));
    if (off.length !== this.saved.off.length) await this.save({ ...this.saved, off });
    const sb = this.shebangNow();
    if (sb.api) {
      const sum = await sb.api.summary().catch(() => undefined);
      for (const s of sum?.sites ?? []) {
        if (!names.has(s.tub) || this.mode !== 'shebang') {
          await sb.api.forget(s.tub).catch(() => undefined);
          this.sites.delete(s.tub);
        }
      }
    }
  }

  close(): void {
    this.db?.close();
  }
}

function reply(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}
