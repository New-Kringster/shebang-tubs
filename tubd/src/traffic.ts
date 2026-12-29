// Traffic analytics: what tubd's Caddy saw, for tubs whose pages don't carry
// the analytics tag (an API, a game server, an app you didn't write), and
// for what the tag can't see on any tub (requests, bandwidth, errors,
// response times, bots and AI agents).
//
// Every public address goes through tubd's Caddy (proxies.ts
// edgeCaddyConfig), which writes one JSON line per request to
// .tubd/caddy/logs/access.log. tubd reads the new lines every few seconds
// (LogTail), adds them up by tub and hour (TrafficStore) in
// .tubd/traffic.db, and keeps them 90 days, like the tag's events. Each
// finished day's totals, for every tub together, are kept for good (tr_days).
//
// Like the tag, it keeps no addresses: a visitor is a hash of the day's
// random salt, the tub, the address and the user agent, and old salts are
// deleted. Countries come from Cloudflare (CF-IPCountry), so tubs.dev and
// direct addresses have none.
import { createHash, randomBytes } from 'node:crypto';
import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { client, isBot, LIVE_MS, RANGES, type Range } from './analytics-core.ts';

/** One request, from a line of Caddy's access log. */
export interface Hit {
  t: number;
  host: string;
  method: string;
  /** Without the query. */
  path: string;
  status: number;
  bytesIn: number;
  bytesOut: number;
  ms: number;
  /** The visitor's address (Caddy's client_ip: CF-Connecting-IP or X-Forwarded-For through a connector). */
  ip: string;
  userAgent: string;
  /** The page it came from, when that was another site: its hostname, without www. */
  referrer: string | null;
  country: string | null;
  /** A page (HTML), rather than a script, an image or an API call. */
  html: boolean;
}

/** Response times are kept as counts in these buckets (ms, upper bounds), so percentiles add up across hours. */
export const LATENCY_EDGES = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, Infinity];
/** Most different values kept per tub, hour and kind (paths, statuses, bots); the rest add up under (other). */
const TOP_PER_HOUR = 100;
/** Most visitors kept per tub per day: past it, requests are still counted. */
const VISITORS_PER_DAY = 50_000;
const TOP = 20;
const HOUR = 3600_000;
const DAY = 86_400_000;

const header = (h: Record<string, unknown> | undefined, name: string): string => {
  const v = h?.[name];
  return Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '';
};

/** A line of Caddy's JSON access log, or undefined when it is something else. */
export function parseAccessLine(line: string): Hit | undefined {
  let e: { ts?: number; msg?: string; request?: { client_ip?: string; remote_ip?: string; method?: string; host?: string; uri?: string; headers?: Record<string, unknown> }; bytes_read?: number; size?: number; duration?: number; status?: number; resp_headers?: Record<string, unknown> };
  try {
    e = JSON.parse(line);
  } catch {
    return undefined;
  }
  const r = e?.request;
  if (!r || typeof e.ts !== 'number' || typeof e.status !== 'number' || typeof r.host !== 'string') return undefined;
  const host = r.host.toLowerCase().replace(/:\d+$/, '');
  const uri = typeof r.uri === 'string' ? r.uri : '/';
  let referrer: string | null = null;
  const ref = header(r.headers, 'Referer');
  if (ref) {
    try {
      const u = new URL(ref);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && u.hostname !== host) referrer = u.hostname.replace(/^www\./, '').slice(0, 253);
    } catch {
      // Not a URL: no referrer.
    }
  }
  const country = header(r.headers, 'Cf-Ipcountry').toUpperCase();
  return {
    t: Math.round(e.ts * 1000),
    host,
    method: (r.method ?? 'GET').slice(0, 10),
    path: (uri.split(/[?#]/)[0] || '/').slice(0, 200),
    status: e.status,
    bytesIn: Math.max(0, e.bytes_read ?? 0),
    bytesOut: Math.max(0, e.size ?? 0),
    ms: Math.max(0, (e.duration ?? 0) * 1000),
    ip: r.client_ip || r.remote_ip || '',
    userAgent: header(r.headers, 'User-Agent').slice(0, 400),
    referrer,
    country: /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1' ? country : null,
    html: /^text\/html/i.test(header(e.resp_headers, 'Content-Type')),
  };
}

const BOTS: [RegExp, string][] = [
  [/GPTBot/i, 'GPTBot (OpenAI)'],
  [/ChatGPT-User/i, 'ChatGPT'],
  [/OAI-SearchBot/i, 'OpenAI search'],
  [/ClaudeBot|anthropic-ai/i, 'ClaudeBot (Anthropic)'],
  [/Claude-User/i, 'Claude'],
  [/Claude-SearchBot/i, 'Claude search'],
  [/PerplexityBot/i, 'PerplexityBot'],
  [/Perplexity-User/i, 'Perplexity'],
  [/Google-Extended|Google-CloudVertexBot/i, 'Google AI'],
  [/Googlebot|Google-InspectionTool|AdsBot-Google/i, 'Googlebot'],
  [/bingbot/i, 'Bingbot'],
  [/Applebot/i, 'Applebot'],
  [/Amazonbot/i, 'Amazonbot'],
  [/Bytespider/i, 'Bytespider (ByteDance)'],
  [/meta-externalagent|facebookexternalhit|meta-externalfetcher/i, 'Meta'],
  [/CCBot/i, 'Common Crawl'],
  [/DuckDuckBot|DuckAssistBot/i, 'DuckDuckGo'],
  [/YandexBot/i, 'Yandex'],
  [/Baiduspider/i, 'Baidu'],
  [/AhrefsBot/i, 'Ahrefs'],
  [/SemrushBot/i, 'Semrush'],
  [/MJ12bot|DotBot|PetalBot|SeznamBot|BLEXBot/i, 'Other crawlers'],
  [/UptimeRobot|Pingdom|StatusCake|shebang-uptime|monitor/i, 'Uptime monitors'],
  [/HeadlessChrome|Lighthouse|PageSpeed/i, 'Headless browsers'],
  [/curl\/|wget|python-|python\/|go-http|node-fetch|undici|axios|java\/|okhttp|libwww|httpclient/i, 'Scripts'],
];

/** Which robot, AI agent or script a user agent is (isBot says whether it is one). */
export function botName(ua: string): string {
  if (!ua) return 'No user agent';
  for (const [re, name] of BOTS) if (re.test(ua)) return name;
  return 'Other bots';
}

/** The AI companies' crawlers and agents, which the dashboard marks. */
export const isAiAgent = (name: string): boolean => /OpenAI|ChatGPT|Anthropic|Claude|Perplexity|Google AI|Bytespider|Common Crawl/.test(name);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tr_hours (
  tub TEXT NOT NULL, hour INTEGER NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, bots INTEGER NOT NULL DEFAULT 0,
  bytes_in INTEGER NOT NULL DEFAULT 0, bytes_out INTEGER NOT NULL DEFAULT 0,
  s2 INTEGER NOT NULL DEFAULT 0, s3 INTEGER NOT NULL DEFAULT 0, s4 INTEGER NOT NULL DEFAULT 0, s5 INTEGER NOT NULL DEFAULT 0,
  ms REAL NOT NULL DEFAULT 0, lat TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (tub, hour)
);
CREATE TABLE IF NOT EXISTS tr_top (
  tub TEXT NOT NULL, hour INTEGER NOT NULL, dim TEXT NOT NULL, value TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0,
  bytes_out INTEGER NOT NULL DEFAULT 0, ms REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (tub, hour, dim, value)
);
CREATE TABLE IF NOT EXISTS tr_visitors (
  tub TEXT NOT NULL, day TEXT NOT NULL, visitor TEXT NOT NULL,
  hours INTEGER NOT NULL, first INTEGER NOT NULL,
  referrer TEXT, country TEXT, device TEXT, browser TEXT, os TEXT,
  PRIMARY KEY (tub, day, visitor)
);
CREATE TABLE IF NOT EXISTS tr_salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tr_days (day TEXT PRIMARY KEY, bytes_out INTEGER NOT NULL DEFAULT 0, visitors INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS tr_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

export const utcDay = (t: number): string => new Date(t).toISOString().slice(0, 10);
const statusClass = (s: number): 's2' | 's3' | 's4' | 's5' | undefined => (s >= 200 && s < 300 ? 's2' : s >= 300 && s < 400 ? 's3' : s >= 400 && s < 500 ? 's4' : s >= 500 && s < 600 ? 's5' : undefined);
const bucketOf = (ms: number): number => LATENCY_EDGES.findIndex((e) => ms <= e);

/** The ms below which `p` (0-1) of requests finished, from bucket counts; null without any. */
export function percentile(counts: readonly number[], p: number): number | null {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const want = p * total;
  let seen = 0;
  for (let i = 0; i < counts.length; i++) {
    const n = counts[i] ?? 0;
    if (n && seen + n >= want) {
      const lo = i ? LATENCY_EDGES[i - 1]! : 0;
      const hi = LATENCY_EDGES[i]!;
      // The last bucket has no top: say where it starts.
      if (!Number.isFinite(hi)) return lo;
      return Math.round(lo + ((want - seen) / n) * (hi - lo));
    }
    seen += n;
  }
  return null;
}

/** One tub's traffic for a period, as the dashboard shows it. */
export interface TrafficReport {
  range: Range;
  from: string;
  to: string;
  tzOffset: number;
  totals: {
    requests: number;
    /** Pages served (HTML, to people): the nearest thing to pageviews without the tag. */
    views: number;
    visitors: number;
    bots: number;
    bytesIn: number;
    bytesOut: number;
    s2xx: number;
    s3xx: number;
    s4xx: number;
    s5xx: number;
    /** The share of requests that failed on the tub's side (5xx), in percent. */
    errorRate: number | null;
    /** Response times, ms. */
    p50: number | null;
    p95: number | null;
    p99: number | null;
  };
  previous: { requests: number; views: number; visitors: number };
  /** Hourly for 24h, daily otherwise, oldest first. */
  series: { t: string; requests: number; views: number; visitors: number; errors: number; bytesOut: number }[];
  paths: { path: string; requests: number; views: number; errors: number; bytesOut: number; avgMs: number }[];
  pages: { path: string; pageviews: number }[];
  statuses: { status: string; requests: number }[];
  bots: { name: string; requests: number; ai: boolean }[];
  referrers: { source: string; visitors: number }[];
  countries: { country: string; visitors: number }[];
  devices: { name: string; visitors: number }[];
  browsers: { name: string; visitors: number }[];
  systems: { name: string; visitors: number }[];
  /** The last five minutes. */
  live: { requests: number; visitors: number };
}

/** What `add` commits with the counts, in the same transaction: where the log was read up to. */
export interface LogPosition {
  ino: number;
  offset: number;
}

interface HourAgg {
  requests: number;
  views: number;
  bots: number;
  bytesIn: number;
  bytesOut: number;
  s2: number;
  s3: number;
  s4: number;
  s5: number;
  ms: number;
  lat: number[];
}
interface TopAgg {
  requests: number;
  views: number;
  errors: number;
  bytesOut: number;
  ms: number;
}

/** One UTC day of every tub together. */
export interface DayTotal {
  day: string;
  bytesOut: number;
  visitors: number;
}

export class TrafficStore {
  private readonly db: DatabaseSync;
  private salt?: { day: string; salt: string };
  /** Values already kept per tub, hour and kind, to cap them: `${tub} ${hour} ${dim}` -> values. */
  private readonly known = new Map<string, Set<string>>();
  /** Visitors kept per tub today, to cap them. */
  private readonly todayVisitors = new Map<string, number>();
  /** The last five minutes per tub, for "live": when, and who (people only). */
  private readonly recent = new Map<string, { t: number; v: string | null; view: boolean }[]>();

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('tr_visitors') WHERE name='page_hours'").get()) {
      db.exec('ALTER TABLE tr_visitors ADD COLUMN page_hours INTEGER NOT NULL DEFAULT 0');
    }
  }

  private saltFor(now: number): string {
    const day = utcDay(now);
    if (this.salt?.day === day) return this.salt.salt;
    let row = this.db.prepare('SELECT salt FROM tr_salts WHERE day = ?').get(day) as { salt: string } | undefined;
    if (!row) {
      this.db.prepare('INSERT OR IGNORE INTO tr_salts (day, salt) VALUES (?, ?)').run(day, randomBytes(16).toString('hex'));
      row = this.db.prepare('SELECT salt FROM tr_salts WHERE day = ?').get(day) as { salt: string };
    }
    this.salt = { day, salt: row.salt };
    return row.salt;
  }

  private visitor(tub: string, h: Hit): string {
    return createHash('sha256').update(`${this.saltFor(h.t)}\n${tub}\n${h.ip}\n${h.userAgent}`).digest('hex').slice(0, 16);
  }

  /** Where the log was read up to, as last committed. */
  position(): LogPosition | undefined {
    const row = this.db.prepare("SELECT v FROM tr_meta WHERE k = 'log'").get() as { v: string } | undefined;
    return row ? (JSON.parse(row.v) as LogPosition) : undefined;
  }

  /** Counts requests (each with its tub) and, in the same transaction, where the log was read up to. */
  add(hits: readonly { tub: string; hit: Hit }[], pos?: LogPosition): void {
    const hours = new Map<string, HourAgg>();
    const tops = new Map<string, TopAgg>();
    const visitors = new Map<string, { tub: string; day: string; visitor: string; hours: number; pageHours: number; first: number; referrer: string | null; country: string | null; device: string; browser: string; os: string }>();
    const top = (tub: string, hour: number, dim: string, value: string, f: (a: TopAgg) => void) => {
      const k = `${tub} ${hour} ${dim}`;
      let seen = this.known.get(k);
      if (!seen) {
        seen = new Set((this.db.prepare('SELECT value FROM tr_top WHERE tub = ? AND hour = ? AND dim = ?').all(tub, hour, dim) as { value: string }[]).map((r) => r.value));
        if (this.known.size > 5000) this.known.clear();
        this.known.set(k, seen);
      }
      if (!seen.has(value)) {
        if (seen.size >= TOP_PER_HOUR) value = '(other)';
        seen.add(value);
      }
      const key = JSON.stringify([tub, hour, dim, value]);
      const a = tops.get(key) ?? { requests: 0, views: 0, errors: 0, bytesOut: 0, ms: 0 };
      f(a);
      tops.set(key, a);
    };
    for (const { tub, hit: h } of hits) {
      const hour = Math.floor(h.t / HOUR) * HOUR;
      const hk = `${tub} ${hour}`;
      const a = hours.get(hk) ?? { requests: 0, views: 0, bots: 0, bytesIn: 0, bytesOut: 0, s2: 0, s3: 0, s4: 0, s5: 0, ms: 0, lat: LATENCY_EDGES.map(() => 0) };
      const bot = isBot(h.userAgent);
      const view = !bot && h.html && h.method === 'GET' && h.status >= 200 && h.status < 300;
      const cls = statusClass(h.status);
      a.requests++;
      if (view) a.views++;
      if (bot) a.bots++;
      a.bytesIn += h.bytesIn;
      a.bytesOut += h.bytesOut;
      if (cls) a[cls]++;
      a.ms += h.ms;
      a.lat[bucketOf(h.ms)]!++;
      hours.set(hk, a);
      const err = h.status >= 400 ? 1 : 0;
      top(tub, hour, 'path', h.path, (x) => {
        x.requests++;
        x.views += view ? 1 : 0;
        x.errors += err;
        x.bytesOut += h.bytesOut;
        x.ms += h.ms;
      });
      top(tub, hour, 'status', String(h.status), (x) => {
        x.requests++;
      });
      if (bot) {
        top(tub, hour, 'bot', botName(h.userAgent), (x) => {
          x.requests++;
          x.bytesOut += h.bytesOut;
        });
      }
      const v = bot ? null : this.visitor(tub, h);
      this.live(tub, h.t, v, view);
      if (!v) continue;
      const day = utcDay(h.t);
      const vk = `${tub} ${day} ${v}`;
      const was = visitors.get(vk);
      const bit = 2 ** new Date(h.t).getUTCHours();
      if (was) {
        was.hours |= bit;
        if (view) was.pageHours |= bit;
        was.first = Math.min(was.first, h.t);
        was.referrer ??= h.referrer;
        was.country ??= h.country;
      } else {
        const c = client(h.userAgent);
        visitors.set(vk, { tub, day, visitor: v, hours: bit, pageHours: view ? bit : 0, first: h.t, referrer: h.referrer, country: h.country, device: c.device, browser: c.browser, os: c.os });
      }
    }

    const db = this.db;
    db.exec('BEGIN');
    try {
      const hq = db.prepare(`INSERT INTO tr_hours (tub, hour, requests, views, bots, bytes_in, bytes_out, s2, s3, s4, s5, ms, lat) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (tub, hour) DO UPDATE SET requests = requests + excluded.requests, views = views + excluded.views, bots = bots + excluded.bots,
          bytes_in = bytes_in + excluded.bytes_in, bytes_out = bytes_out + excluded.bytes_out, s2 = s2 + excluded.s2, s3 = s3 + excluded.s3,
          s4 = s4 + excluded.s4, s5 = s5 + excluded.s5, ms = ms + excluded.ms, lat = ?`);
      const lat = db.prepare('SELECT lat FROM tr_hours WHERE tub = ? AND hour = ?');
      for (const [k, a] of hours) {
        const i = k.lastIndexOf(' ');
        const tub = k.slice(0, i);
        const hour = Number(k.slice(i + 1));
        const before = lat.get(tub, hour) as { lat: string } | undefined;
        const old = before ? (JSON.parse(before.lat) as number[]) : [];
        const merged = JSON.stringify(a.lat.map((n, j) => n + (old[j] ?? 0)));
        hq.run(tub, hour, a.requests, a.views, a.bots, a.bytesIn, a.bytesOut, a.s2, a.s3, a.s4, a.s5, a.ms, merged, merged);
      }
      const tq = db.prepare(`INSERT INTO tr_top (tub, hour, dim, value, requests, views, errors, bytes_out, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (tub, hour, dim, value) DO UPDATE SET requests = requests + excluded.requests, views = views + excluded.views,
          errors = errors + excluded.errors, bytes_out = bytes_out + excluded.bytes_out, ms = ms + excluded.ms`);
      for (const [k, a] of tops) {
        const [tub, hour, dim, value] = JSON.parse(k) as [string, number, string, string];
        tq.run(tub, hour, dim, value, a.requests, a.views, a.errors, a.bytesOut, a.ms);
      }
      const vq = db.prepare(`INSERT INTO tr_visitors (tub, day, visitor, hours, page_hours, first, referrer, country, device, browser, os) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (tub, day, visitor) DO UPDATE SET hours = hours | excluded.hours, page_hours = page_hours | excluded.page_hours, first = min(first, excluded.first),
          referrer = COALESCE(referrer, excluded.referrer), country = COALESCE(country, excluded.country)`);
      const has = db.prepare('SELECT 1 FROM tr_visitors WHERE tub = ? AND day = ? AND visitor = ?');
      for (const v of visitors.values()) {
        const ck = `${v.tub} ${v.day}`;
        let n = this.todayVisitors.get(ck);
        if (n === undefined) {
          if (this.todayVisitors.size > 1000) this.todayVisitors.clear();
          n = (db.prepare('SELECT COUNT(*) n FROM tr_visitors WHERE tub = ? AND day = ?').get(v.tub, v.day) as { n: number }).n;
        }
        const fresh = !has.get(v.tub, v.day, v.visitor);
        if (fresh && n >= VISITORS_PER_DAY) continue;
        vq.run(v.tub, v.day, v.visitor, v.hours, v.pageHours, v.first, v.referrer, v.country, v.device, v.browser, v.os);
        this.todayVisitors.set(ck, n + (fresh ? 1 : 0));
      }
      if (pos) db.prepare("INSERT INTO tr_meta (k, v) VALUES ('log', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(JSON.stringify(pos));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  private live(tub: string, t: number, v: string | null, view: boolean): void {
    const list = this.recent.get(tub) ?? [];
    list.push({ t, v, view });
    // Lines come in order, mostly: trim from the front once in a while.
    if (list.length > 2000 || (list[0] && list[0].t < t - LIVE_MS * 2)) {
      const keep = list.filter((x) => x.t >= t - LIVE_MS);
      this.recent.set(tub, keep.slice(-5000));
    } else this.recent.set(tub, list);
  }

  livePages(tub: string, now = Date.now()) {
    const pages = (this.recent.get(tub) ?? []).filter(x => x.view && x.t > now - LIVE_MS && x.t <= now + 60_000);
    return { views: pages.length, visitors: new Set(pages.map(x => x.v)).size };
  }

  /** Requests and visitors in the last five minutes. */
  liveNow(tub: string, now = Date.now()): { requests: number; visitors: number } {
    const list = (this.recent.get(tub) ?? []).filter((x) => x.t > now - LIVE_MS && x.t <= now + 60_000);
    return { requests: list.length, visitors: new Set(list.filter((x) => x.v).map((x) => x.v)).size };
  }

  /** The figures for one tub over a range ending now. `tzOffset` is minutes east of UTC. */
  report(tub: string, range: Range, opts: { now?: number; tzOffset?: number } = {}): TrafficReport {
    const now = opts.now ?? Date.now();
    const tz = Math.max(-14 * 60, Math.min(14 * 60, Math.round(opts.tzOffset ?? 0)));
    const shift = tz * 60_000;
    const hourly = range === '24h';
    const step = hourly ? HOUR : DAY;
    const buckets = hourly ? 24 : RANGES[range] / DAY;
    const end = Math.floor((now + shift) / step) * step + step - shift;
    const from = end - buckets * step;
    const db = this.db;
    const all = <T>(sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as T[];

    // Counts by hour.
    const hourRows = all<{ hour: number; requests: number; views: number; bots: number; bytes_in: number; bytes_out: number; s2: number; s3: number; s4: number; s5: number; ms: number; lat: string }>(
      'SELECT * FROM tr_hours WHERE tub = ? AND hour >= ? AND hour < ?',
      tub,
      from - (end - from),
      end,
    );
    const inRange = hourRows.filter((r) => r.hour >= from);
    const sum = (k: 'requests' | 'views' | 'bots' | 'bytes_in' | 'bytes_out' | 's2' | 's3' | 's4' | 's5', rows = inRange) => rows.reduce((a, r) => a + r[k], 0);
    const lat = LATENCY_EDGES.map(() => 0);
    for (const r of inRange) (JSON.parse(r.lat) as number[]).forEach((n, i) => (lat[i] = (lat[i] ?? 0) + n));
    const prevRows = hourRows.filter((r) => r.hour < from);
    const series = Array.from({ length: buckets }, (_, i) => ({ t: new Date(from + i * step).toISOString(), requests: 0, views: 0, visitors: 0, errors: 0, bytesOut: 0 }));
    for (const r of inRange) {
      const b = series[Math.floor((r.hour - from) / step)];
      if (!b) continue;
      b.requests += r.requests;
      b.views += r.views;
      b.errors += r.s5;
      b.bytesOut += r.bytes_out;
    }

    // Visitors: each one's day, the hours it was seen, and where it came from.
    const vrows = all<{ day: string; hours: number; first: number; referrer: string | null; country: string | null; device: string; browser: string; os: string }>(
      'SELECT day, hours, first, referrer, country, device, browser, os FROM tr_visitors WHERE tub = ? AND day >= ? AND day <= ?',
      tub,
      utcDay(from - (end - from) - DAY),
      utcDay(end),
    );
    let visitors = 0;
    let prevVisitors = 0;
    const counts = { referrer: new Map<string, number>(), country: new Map<string, number>(), device: new Map<string, number>(), browser: new Map<string, number>(), os: new Map<string, number>() };
    const inc = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
    for (const v of vrows) {
      const base = Date.parse(v.day + 'T00:00:00Z');
      const seen: number[] = [];
      for (let h = 0; h < 24; h++) if (v.hours & (2 ** h)) seen.push(base + h * HOUR);
      const here = seen.filter((t) => t >= from && t < end);
      if (!here.length) {
        if (seen.some((t) => t >= from - (end - from) && t < from)) prevVisitors++;
        continue;
      }
      visitors++;
      for (const b of new Set(here.map((t) => Math.floor((t - from) / step)))) if (series[b]) series[b].visitors++;
      inc(counts.referrer, v.referrer ?? '');
      inc(counts.country, v.country ?? '');
      inc(counts.device, v.device);
      inc(counts.browser, v.browser);
      inc(counts.os, v.os);
    }
    const ranked = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, TOP);

    const tops = (dim: string, order: string) =>
      all<{ value: string; requests: number; views: number; errors: number; bytes_out: number; ms: number }>(
        `SELECT value, SUM(requests) requests, SUM(views) views, SUM(errors) errors, SUM(bytes_out) bytes_out, SUM(ms) ms FROM tr_top
         WHERE tub = ? AND dim = ? AND hour >= ? AND hour < ? GROUP BY value ORDER BY ${order} DESC, value LIMIT ${TOP}`,
        tub,
        dim,
        from,
        end,
      );
    const requests = sum('requests');
    const s5 = sum('s5');
    return {
      range,
      from: new Date(from).toISOString(),
      to: new Date(end).toISOString(),
      tzOffset: tz,
      totals: {
        requests,
        views: sum('views'),
        visitors,
        bots: sum('bots'),
        bytesIn: sum('bytes_in'),
        bytesOut: sum('bytes_out'),
        s2xx: sum('s2'),
        s3xx: sum('s3'),
        s4xx: sum('s4'),
        s5xx: s5,
        errorRate: requests ? Math.round((1000 * s5) / requests) / 10 : null,
        p50: percentile(lat, 0.5),
        p95: percentile(lat, 0.95),
        p99: percentile(lat, 0.99),
      },
      previous: { requests: sum('requests', prevRows), views: sum('views', prevRows), visitors: prevVisitors },
      series,
      paths: tops('path', 'requests').map((p) => ({ path: p.value, requests: p.requests, views: p.views, errors: p.errors, bytesOut: p.bytes_out, avgMs: p.requests ? Math.round(p.ms / p.requests) : 0 })),
      pages: tops('path', 'views')
        .filter((p) => p.views > 0)
        .map((p) => ({ path: p.value, pageviews: p.views })),
      statuses: tops('status', 'requests').map((s) => ({ status: s.value, requests: s.requests })),
      bots: tops('bot', 'requests').map((b) => ({ name: b.value, requests: b.requests, ai: isAiAgent(b.value) })),
      referrers: ranked(counts.referrer).map(([k, n]) => ({ source: k || 'Direct', visitors: n })),
      countries: ranked(counts.country).map(([k, n]) => ({ country: k || 'Unknown', visitors: n })),
      devices: ranked(counts.device).map(([k, n]) => ({ name: k, visitors: n })),
      browsers: ranked(counts.browser).map(([k, n]) => ({ name: k, visitors: n })),
      systems: ranked(counts.os).map(([k, n]) => ({ name: k, visitors: n })),
      live: this.liveNow(tub, now),
    };
  }

  /** The last 24 hours of every tub with traffic, busiest first: for lists and the dashboard. */
  glance(now = Date.now(), pagesOnly = false): { views: number; tub: string; requests: number; visitors: number; bytesOut: number; s5xx: number; bots: number }[] {
    const since = Math.floor((now - DAY) / HOUR) * HOUR;
    const rows = this.db
      .prepare('SELECT tub, SUM(views) views, SUM(requests) requests, SUM(bytes_out) bytes_out, SUM(s5) s5, SUM(bots) bots FROM tr_hours WHERE hour >= ? GROUP BY tub ORDER BY requests DESC, tub')
      .all(since) as { views: number; tub: string; requests: number; bytes_out: number; s5: number; bots: number }[];
    const days = [utcDay(now - DAY), utcDay(now)];
    const vis = new Map<string, number>();
    for (const v of this.db.prepare(`SELECT tub, day, ${pagesOnly ? 'page_hours' : 'hours'} AS hours FROM tr_visitors WHERE day IN (?, ?)`).all(...days) as { tub: string; day: string; hours: number }[]) {
      const base = Date.parse(v.day + 'T00:00:00Z');
      let hit = false;
      for (let h = 0; h < 24 && !hit; h++) if (v.hours & (2 ** h) && base + h * HOUR >= since) hit = true;
      if (hit) vis.set(v.tub, (vis.get(v.tub) ?? 0) + 1);
    }
    return rows.map((r) => ({ views: r.views, tub: r.tub, requests: r.requests, visitors: vis.get(r.tub) ?? 0, bytesOut: r.bytes_out, s5xx: r.s5, bots: r.bots }));
  }

  /** Requests per hour for the last 24 hours, every tub together, oldest first. */
  fleetSeries(now = Date.now()): { t: string; requests: number; errors: number }[] {
    const end = Math.floor(now / HOUR) * HOUR + HOUR;
    const from = end - 24 * HOUR;
    const rows = new Map(
      (this.db.prepare('SELECT hour, SUM(requests) requests, SUM(s5) s5 FROM tr_hours WHERE hour >= ? GROUP BY hour').all(from) as { hour: number; requests: number; s5: number }[]).map((r) => [r.hour, r]),
    );
    return Array.from({ length: 24 }, (_, i) => {
      const r = rows.get(from + i * HOUR);
      return { t: new Date(from + i * HOUR).toISOString(), requests: r?.requests ?? 0, errors: r?.s5 ?? 0 };
    });
  }

  /** The tubs with anything kept. */
  tubs(): string[] {
    return (this.db.prepare('SELECT DISTINCT tub FROM tr_hours UNION SELECT DISTINCT tub FROM tr_visitors').all() as { tub: string }[]).map((r) => r.tub);
  }

  /** Each tub's days after `day` (all of them without one), from the detail. */
  tubDays(day = ''): (DayTotal & { tub: string })[] {
    const out = new Map<string, DayTotal & { tub: string }>();
    const at = (tub: string, d: string) => {
      const k = `${tub} ${d}`;
      let row = out.get(k);
      if (!row) out.set(k, (row = { tub, day: d, bytesOut: 0, visitors: 0 }));
      return row;
    };
    const from = day ? Date.parse(day + 'T00:00:00Z') + DAY : 0;
    for (const r of this.db.prepare("SELECT tub, date(hour / 1000, 'unixepoch') day, SUM(bytes_out) n FROM tr_hours WHERE hour >= ? GROUP BY 1, 2").all(from) as { tub: string; day: string; n: number }[]) at(r.tub, r.day).bytesOut = r.n;
    for (const r of this.db.prepare('SELECT tub, day, COUNT(*) n FROM tr_visitors WHERE day > ? GROUP BY tub, day').all(day) as { tub: string; day: string; n: number }[]) at(r.tub, r.day).visitors = r.n;
    return [...out.values()];
  }

  /** The totals kept for good, and the last day whose detail is all in them ('' before the first). */
  kept(): { through: string; days: DayTotal[] } {
    const row = this.db.prepare("SELECT v FROM tr_meta WHERE k = 'days'").get() as { v: string } | undefined;
    return { through: row?.v ?? '', days: this.db.prepare('SELECT day, bytes_out bytesOut, visitors FROM tr_days ORDER BY day').all() as unknown as DayTotal[] };
  }

  /** Adds days to the totals kept for good, and in the same transaction marks them as in there (`through`) or deletes the tub they came from. */
  keep(days: readonly DayTotal[], done: { through: string } | { forget: string }): void {
    this.db.exec('BEGIN');
    try {
      const q = this.db.prepare('INSERT INTO tr_days (day, bytes_out, visitors) VALUES (?, ?, ?) ON CONFLICT (day) DO UPDATE SET bytes_out = bytes_out + excluded.bytes_out, visitors = visitors + excluded.visitors');
      for (const d of days) q.run(d.day, d.bytesOut, d.visitors);
      if ('forget' in done) this.forget(done.forget);
      else this.db.prepare("INSERT INTO tr_meta (k, v) VALUES ('days', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(done.through);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Deletes everything kept about a tub. What it added to the totals names no tub, and stays. */
  forget(tub: string): void {
    for (const t of ['tr_hours', 'tr_top', 'tr_visitors']) this.db.prepare(`DELETE FROM ${t} WHERE tub = ?`).run(tub);
    this.recent.delete(tub);
    for (const k of this.known.keys()) if (k.startsWith(tub + ' ')) this.known.delete(k);
    for (const k of this.todayVisitors.keys()) if (k.startsWith(tub + ' ')) this.todayVisitors.delete(k);
  }

  /** Drops what is older than `keepDays`, and salts older than yesterday. */
  sweep(keepDays: number, now = Date.now()): void {
    const before = now - keepDays * DAY;
    this.db.prepare('DELETE FROM tr_hours WHERE hour < ?').run(before);
    this.db.prepare('DELETE FROM tr_top WHERE hour < ?').run(before);
    this.db.prepare('DELETE FROM tr_visitors WHERE day < ?').run(utcDay(before));
    this.db.prepare('DELETE FROM tr_salts WHERE day < ?').run(utcDay(now - DAY));
    this.known.clear();
  }
}

/**
 * Reads a log file's new lines from where the last read stopped. When Caddy
 * rolls the file (renames it and starts a new one), the rest of the old one
 * is read first, found by its inode in the same folder.
 */
export class LogTail {
  private readonly file: string;
  private readonly maxBytes: number;

  constructor(file: string, maxBytes = 8 * 1024 * 1024) {
    this.file = file;
    this.maxBytes = maxBytes;
  }

  /** Lines since `from` (none: the start of the file), and the position after them. Only whole lines. */
  async read(from: LogPosition | undefined): Promise<{ lines: string[]; pos: LogPosition } | undefined> {
    const now = await stat(this.file).catch(() => undefined);
    if (!now) return undefined;
    const lines: string[] = [];
    let offset = from && from.ino === now.ino && from.offset <= now.size ? from.offset : 0;
    if (from && from.ino !== now.ino) {
      // Rolled: finish the old file, if it is still there.
      const dir = path.dirname(this.file);
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        const p = path.join(dir, name);
        const s = await stat(p).catch(() => undefined);
        if (s?.ino === from.ino && s.size > from.offset) {
          lines.push(...(await this.chunk(p, from.offset, s.size)).lines);
          break;
        }
      }
    }
    const got = await this.chunk(this.file, offset, now.size);
    lines.push(...got.lines);
    offset += got.used;
    return { lines, pos: { ino: now.ino, offset } };
  }

  private async chunk(file: string, from: number, size: number): Promise<{ lines: string[]; used: number }> {
    const len = Math.min(size - from, this.maxBytes);
    if (len <= 0) return { lines: [], used: 0 };
    const fh = await open(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, from);
      const text = buf.subarray(0, bytesRead).toString('utf8');
      const end = text.lastIndexOf('\n');
      if (end < 0) return { lines: [], used: 0 };
      return { lines: text.slice(0, end).split('\n').filter(Boolean), used: Buffer.byteLength(text.slice(0, end + 1)) };
    } finally {
      await fh.close();
    }
  }
}
