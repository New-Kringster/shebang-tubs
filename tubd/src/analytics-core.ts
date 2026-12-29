// Web analytics for tubs: the tag's script, and the store that counts what it
// sends. analytics.ts puts them on each tub's addresses.
//
// A page loads /_shebang/analytics.js (see trackerScript) and sends small
// JSON beacons: a pageview on each page (history.pushState too), a ping each
// minute while the tab is visible, and any event the app names with
// shebang.track(name, props). No cookies and nothing kept on the device.
//
// Visitors are counted without identifying anyone: a visitor is a hash of
// the day's random salt, the site, the visitor's address and user agent.
// Salts older than yesterday are deleted, so after that the hashes can't be
// tied back to an address even by whoever holds the database. It also means
// a visitor who comes back on another day counts again on that day.
//
// "Live" is anyone whose page sent something in the last five minutes (the
// minute pings keep a reader who stays on one page counted).
import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const LIVE_MS = 5 * 60_000;
/** How often an open, visible page pings. */
export const PING_MS = 60_000;
export const RANGES = { '24h': 24 * 3600_000, '7d': 7 * 86400_000, '30d': 30 * 86400_000, '90d': 90 * 86400_000 } as const;
export type Range = keyof typeof RANGES;
/** Most a beacon may be, in bytes. */
export const BEACON_MAX = 4096;
const TOP = 20;

export type Kind = 'pageview' | 'ping' | 'event';
export type PropValue = string | number | boolean;

export interface Beacon {
  kind: Kind;
  /** The page's path, without query or fragment. */
  path: string;
  /** The page's hostname, as the browser saw it. */
  hostname: string | null;
  /** The referring site's hostname, for pageviews from another site. */
  referrer: string | null;
  /** An event's name. */
  name: string | null;
  props: Record<string, PropValue> | null;
}

/** Who sent a beacon, from the request: never stored as such. */
export interface Visit {
  ip: string;
  userAgent: string;
  /** Cloudflare's two-letter country (CF-IPCountry), when there is one. */
  country?: string | null;
}

const HOST = /^[a-z0-9.-]{1,253}$/;
const PROP_KEY = /^[A-Za-z0-9_. :-]{1,40}$/;

/** A beacon from its JSON (`{k, u, h?, r?, n?, p?}`), or what is wrong with it. */
export function parseBeacon(raw: unknown): Beacon | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'a beacon is a JSON object';
  const b = raw as Record<string, unknown>;
  const kind = b.k;
  if (kind !== 'pageview' && kind !== 'ping' && kind !== 'event') return 'k must be pageview, ping or event';
  if (typeof b.u !== 'string' || !b.u.startsWith('/')) return 'u must be the page path';
  const path = b.u.split(/[?#]/)[0]!.slice(0, 300);
  const hostname = typeof b.h === 'string' && HOST.test(b.h.toLowerCase()) ? b.h.toLowerCase() : null;
  let referrer: string | null = null;
  if (kind === 'pageview' && typeof b.r === 'string' && b.r) {
    try {
      const r = new URL(b.r);
      if ((r.protocol === 'https:' || r.protocol === 'http:') && r.hostname !== hostname) referrer = r.hostname.replace(/^www\./, '').slice(0, 253);
    } catch {
      // Not a URL (android-app://... and the like): no referrer.
    }
  }
  let name: string | null = null;
  let props: Record<string, PropValue> | null = null;
  if (kind === 'event') {
    if (typeof b.n !== 'string' || !b.n.trim() || b.n.length > 60) return 'an event needs a name (n) of up to 60 characters';
    name = b.n.trim();
    if (b.p !== undefined && b.p !== null) {
      if (typeof b.p !== 'object' || Array.isArray(b.p)) return 'p must be an object of up to 10 properties';
      const entries = Object.entries(b.p as Record<string, unknown>);
      if (entries.length > 10) return 'an event may have up to 10 properties';
      props = {};
      for (const [k, v] of entries) {
        if (!PROP_KEY.test(k)) return `property ${k.slice(0, 40)}: names are up to 40 letters, digits and _ . : -`;
        if (typeof v === 'string') props[k] = v.slice(0, 100);
        else if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') props[k] = v;
        else return `property ${k}: values are strings, numbers or true/false`;
      }
      if (!entries.length) props = null;
    }
  }
  return { kind, path, hostname, referrer, name, props };
}

const BOT = /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|curl\/|wget|python-|python\/|go-http|node-fetch|undici|axios|java\/|okhttp|libwww|httpclient|monitor|uptime|pingdom|statuscake|shebang-uptime/i;

/** Robots, scripts and monitors: not visitors. */
export const isBot = (ua: string): boolean => !ua || ua.length < 12 || BOT.test(ua);

/** Device class, browser and operating system, roughly, from a user agent. */
export function client(ua: string): { device: 'desktop' | 'mobile' | 'tablet'; browser: string; os: string } {
  const device = /iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua) ? 'tablet' : /Mobi|iPhone|iPod|Android/i.test(ua) ? 'mobile' : 'desktop';
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /SamsungBrowser/.test(ua)
        ? 'Samsung Internet'
        : /Firefox|FxiOS/.test(ua)
          ? 'Firefox'
          : /CriOS|Chrome|Chromium/.test(ua)
            ? 'Chrome'
            : /Safari/.test(ua)
              ? 'Safari'
              : 'Other';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Android/.test(ua)
        ? 'Android'
        : /CrOS/.test(ua)
          ? 'ChromeOS'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'macOS'
            : /Linux/.test(ua)
              ? 'Linux'
              : 'Other';
  return { device, browser, os };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS an_events (
  site TEXT NOT NULL, t INTEGER NOT NULL, visitor TEXT NOT NULL,
  kind TEXT NOT NULL, path TEXT NOT NULL, name TEXT, props TEXT,
  referrer TEXT, country TEXT, device TEXT, browser TEXT, os TEXT
);
CREATE INDEX IF NOT EXISTS an_events_site_t ON an_events(site, t);
CREATE TABLE IF NOT EXISTS an_live (
  site TEXT NOT NULL, visitor TEXT NOT NULL, path TEXT NOT NULL, t INTEGER NOT NULL,
  PRIMARY KEY (site, visitor)
);
CREATE TABLE IF NOT EXISTS an_salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL);
`;

const utcDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

export type Recorded = 'ok' | 'bot' | 'capped';

/** One tub's figures for a period, as the dashboard shows them. */
export interface Report {
  range: Range;
  from: string;
  to: string;
  /** The minutes the buckets were shifted by, so days start at the owner's midnight. */
  tzOffset: number;
  totals: { visitors: number; pageviews: number; events: number; viewsPerVisitor: number | null };
  /** The period before, the same length, for comparison. */
  previous: { visitors: number; pageviews: number };
  /** Hourly for 24h, daily otherwise, oldest first. */
  series: { t: string; visitors: number; pageviews: number }[];
  pages: { path: string; pageviews: number; visitors: number }[];
  referrers: { source: string; visitors: number }[];
  countries: { country: string; visitors: number }[];
  devices: { name: string; visitors: number }[];
  browsers: { name: string; visitors: number }[];
  systems: { name: string; visitors: number }[];
  events: { name: string; count: number; visitors: number; props: { key: string; values: { value: string; count: number }[] }[] }[];
  live: Live;
}

export interface Live {
  visitors: number;
  pages: { path: string; visitors: number }[];
}

export class AnalyticsStore {
  private readonly db: DatabaseSync;
  /** Events counted today per site, for the daily cap: `${site} ${day}` -> n. */
  private readonly today = new Map<string, number>();
  private salt?: { day: string; salt: string };

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
  }

  private saltFor(now: number): string {
    const day = utcDay(now);
    if (this.salt?.day === day) return this.salt.salt;
    let row = this.db.prepare('SELECT salt FROM an_salts WHERE day = ?').get(day) as { salt: string } | undefined;
    if (!row) {
      this.db.prepare('INSERT OR IGNORE INTO an_salts (day, salt) VALUES (?, ?)').run(day, randomBytes(16).toString('hex'));
      row = this.db.prepare('SELECT salt FROM an_salts WHERE day = ?').get(day) as { salt: string };
    }
    this.salt = { day, salt: row.salt };
    return row.salt;
  }

  /** The day's anonymous id for a visitor to a site. */
  visitor(site: string, v: Visit, now: number): string {
    return createHash('sha256').update(`${this.saltFor(now)}\n${site}\n${v.ip}\n${v.userAgent}`).digest('hex').slice(0, 16);
  }

  private countToday(site: string, now: number): number {
    const day = utcDay(now);
    const k = `${site} ${day}`;
    let n = this.today.get(k);
    if (n === undefined) {
      if (this.today.size > 10_000) this.today.clear();
      const start = Date.parse(day + 'T00:00:00Z');
      n = (this.db.prepare('SELECT COUNT(*) n FROM an_events WHERE site = ? AND t >= ?').get(site, start) as { n: number }).n;
    }
    return n;
  }

  /**
   * Keeps one beacon. Pings only keep a visitor live; pageviews and events are
   * stored too, up to `dailyCap` of them per site per UTC day.
   */
  record(site: string, b: Beacon, v: Visit, opts: { now?: number; dailyCap?: number } = {}): Recorded {
    if (isBot(v.userAgent)) return 'bot';
    const now = opts.now ?? Date.now();
    const visitor = this.visitor(site, v, now);
    this.db
      .prepare('INSERT INTO an_live (site, visitor, path, t) VALUES (?, ?, ?, ?) ON CONFLICT (site, visitor) DO UPDATE SET path = excluded.path, t = excluded.t')
      .run(site, visitor, b.path, now);
    if (b.kind === 'ping') return 'ok';
    const n = this.countToday(site, now);
    if (opts.dailyCap !== undefined && n >= opts.dailyCap) return 'capped';
    const c = client(v.userAgent);
    const country = v.country && /^[A-Z]{2}$/.test(v.country) && v.country !== 'XX' && v.country !== 'T1' ? v.country : null;
    this.db
      .prepare('INSERT INTO an_events (site, t, visitor, kind, path, name, props, referrer, country, device, browser, os) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(site, now, visitor, b.kind, b.path, b.name, b.props ? JSON.stringify(b.props) : null, b.referrer, country, c.device, c.browser, c.os);
    this.today.set(`${site} ${utcDay(now)}`, n + 1);
    return 'ok';
  }

  live(site: string, now = Date.now()): Live {
    const since = now - LIVE_MS;
    const total = this.db.prepare('SELECT COUNT(*) n FROM an_live WHERE site = ? AND t > ?').get(site, since) as { n: number };
    const pages = this.db
      .prepare('SELECT path, COUNT(*) visitors FROM an_live WHERE site = ? AND t > ? GROUP BY path ORDER BY visitors DESC, path LIMIT 10')
      .all(site, since) as { path: string; visitors: number }[];
    return { visitors: total.n, pages: pages.map((p) => ({ path: p.path, visitors: p.visitors })) };
  }

  /** The figures for one site over a range ending now. `tzOffset` is minutes east of UTC. */
  report(site: string, range: Range, opts: { now?: number; tzOffset?: number } = {}): Report {
    const now = opts.now ?? Date.now();
    const tz = Math.max(-14 * 60, Math.min(14 * 60, Math.round(opts.tzOffset ?? 0)));
    const shift = tz * 60_000;
    const hourly = range === '24h';
    const step = hourly ? 3600_000 : 86400_000;
    const buckets = hourly ? 24 : RANGES[range] / 86400_000;
    // Whole buckets, the last one being the current hour or (the owner's) day.
    const end = Math.floor((now + shift) / step) * step + step - shift;
    const from = end - buckets * step;
    const db = this.db;
    const one = <T>(sql: string, ...args: (string | number)[]) => db.prepare(sql).get(...args) as T;
    const all = <T>(sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as T[];
    const W = 'site = ? AND t >= ? AND t < ?';
    const w = [site, from, end] as const;

    const tot = one<{ visitors: number; pageviews: number; events: number }>(
      `SELECT COUNT(DISTINCT visitor) visitors, SUM(kind = 'pageview') pageviews, SUM(kind = 'event') events FROM an_events WHERE ${W}`,
      ...w,
    );
    const prev = one<{ visitors: number; pageviews: number }>(
      `SELECT COUNT(DISTINCT visitor) visitors, SUM(kind = 'pageview') pageviews FROM an_events WHERE ${W}`,
      site,
      from - (end - from),
      from,
    );
    const rows = all<{ b: number; visitors: number; pageviews: number }>(
      `SELECT CAST((t - ?) / ? AS INTEGER) b, COUNT(DISTINCT visitor) visitors, SUM(kind = 'pageview') pageviews FROM an_events WHERE ${W} GROUP BY b`,
      from,
      step,
      ...w,
    );
    const byBucket = new Map(rows.map((r) => [r.b, r]));
    const series = Array.from({ length: buckets }, (_, i) => {
      const r = byBucket.get(i);
      return { t: new Date(from + i * step).toISOString(), visitors: r?.visitors ?? 0, pageviews: r?.pageviews ?? 0 };
    });
    const pages = all<{ path: string; pageviews: number; visitors: number }>(
      `SELECT path, COUNT(*) pageviews, COUNT(DISTINCT visitor) visitors FROM an_events WHERE ${W} AND kind = 'pageview' GROUP BY path ORDER BY pageviews DESC, path LIMIT ${TOP}`,
      ...w,
    ).map((p) => ({ path: p.path, pageviews: p.pageviews, visitors: p.visitors }));
    // Grouped under the alias g: an_events has a name column of its own, which GROUP BY would prefer.
    const by = (col: string) =>
      all<{ g: string; visitors: number }>(
        `SELECT COALESCE(${col}, '') g, COUNT(DISTINCT visitor) visitors FROM an_events WHERE ${W} AND kind = 'pageview' GROUP BY g ORDER BY visitors DESC, g LIMIT ${TOP}`,
        ...w,
      );
    const named = (col: string) => by(col).map((r) => ({ name: r.g || 'Unknown', visitors: r.visitors }));
    const events = all<{ name: string; count: number; visitors: number }>(
      `SELECT name, COUNT(*) count, COUNT(DISTINCT visitor) visitors FROM an_events WHERE ${W} AND kind = 'event' GROUP BY name ORDER BY count DESC, name LIMIT ${TOP}`,
      ...w,
    ).map((e) => {
      const values = all<{ key: string; value: string; count: number }>(
        `SELECT j.key key, CAST(j.value AS TEXT) value, COUNT(*) count FROM an_events, json_each(an_events.props) j
         WHERE ${W} AND kind = 'event' AND name = ? AND props IS NOT NULL GROUP BY j.key, value ORDER BY count DESC`,
        ...w,
        e.name,
      );
      const keys = new Map<string, { value: string; count: number }[]>();
      for (const v of values) {
        const list = keys.get(v.key) ?? [];
        if (list.length < 10) list.push({ value: v.value, count: v.count });
        keys.set(v.key, list);
      }
      return { name: e.name, count: e.count, visitors: e.visitors, props: [...keys].map(([key, vals]) => ({ key, values: vals })) };
    });
    const visitors = tot.visitors ?? 0;
    const pageviews = tot.pageviews ?? 0;
    return {
      range,
      from: new Date(from).toISOString(),
      to: new Date(end).toISOString(),
      tzOffset: tz,
      totals: { visitors, pageviews, events: tot.events ?? 0, viewsPerVisitor: visitors ? Math.round((pageviews / visitors) * 100) / 100 : null },
      previous: { visitors: prev.visitors ?? 0, pageviews: prev.pageviews ?? 0 },
      series,
      pages,
      referrers: by('referrer').map((r) => ({ source: r.g || 'Direct', visitors: r.visitors })),
      countries: by('country').map((r) => ({ country: r.g || 'Unknown', visitors: r.visitors })),
      devices: named('device'),
      browsers: named('browser'),
      systems: named('os'),
      events,
      live: this.live(site, now),
    };
  }

  liveViews(site: string, now = Date.now()): number {
    return Number(this.db.prepare("SELECT COUNT(*) n FROM an_events WHERE site=? AND kind='pageview' AND t>?").get(site, now - LIVE_MS)?.n);
  }

  /** Visitors and pageviews in the last 24 hours, and live now: for a list of tubs. */
  glance(site: string, now = Date.now()): { visitors24h: number; pageviews24h: number; live: number } {
    const r = this.db
      .prepare(`SELECT COUNT(DISTINCT visitor) visitors, SUM(kind = 'pageview') pageviews FROM an_events WHERE site = ? AND t >= ?`)
      .get(site, now - 86400_000) as { visitors: number; pageviews: number | null };
    const live = this.db.prepare('SELECT COUNT(*) n FROM an_live WHERE site = ? AND t > ?').get(site, now - LIVE_MS) as { n: number };
    return { visitors24h: r.visitors, pageviews24h: r.pageviews ?? 0, live: live.n };
  }

  /** Each site's days after `day` (all of them without one). */
  siteDays(day = ''): { site: string; day: string; visitors: number; pageviews: number }[] {
    return this.db
      .prepare("SELECT site, date(t / 1000, 'unixepoch') day, COUNT(DISTINCT visitor) visitors, SUM(kind = 'pageview') pageviews FROM an_events WHERE t >= ? GROUP BY 1, 2")
      .all(day ? Date.parse(day + 'T00:00:00Z') + 86400_000 : 0) as { site: string; day: string; visitors: number; pageviews: number }[];
  }

  /** Deletes everything kept about a site. */
  forget(site: string): number {
    let n = 0;
    for (const t of ['an_events', 'an_live']) n += Number(this.db.prepare(`DELETE FROM ${t} WHERE site = ?`).run(site).changes);
    for (const k of this.today.keys()) if (k.startsWith(site + ' ')) this.today.delete(k);
    return n;
  }

  /** The sites with anything kept. */
  sites(): string[] {
    return (this.db.prepare('SELECT DISTINCT site FROM an_events UNION SELECT DISTINCT site FROM an_live').all() as { site: string }[]).map((r) => r.site);
  }

  /** Drops events older than each site's keep, stale live rows and old salts. */
  sweep(keepDays: (site: string) => number, now = Date.now()): void {
    for (const site of this.sites()) {
      this.db.prepare('DELETE FROM an_events WHERE site = ? AND t < ?').run(site, now - keepDays(site) * 86400_000);
    }
    this.db.prepare('DELETE FROM an_live WHERE t < ?').run(now - LIVE_MS);
    // Yesterday's salt stays for visits that straddle midnight; older ones go, so old hashes can't be recomputed.
    this.db.prepare('DELETE FROM an_salts WHERE day < ?').run(utcDay(now - 86400_000));
  }

  /** Totals across every site, for fleet figures that identify no one. */
  fleet(now = Date.now()): { sites: number; sitesActive24h: number; pageviews24h: number; events24h: number; liveVisitors: number } {
    const day = this.db
      .prepare(`SELECT COUNT(DISTINCT site) active, SUM(kind = 'pageview') pageviews, SUM(kind = 'event') events FROM an_events WHERE t >= ?`)
      .get(now - 86400_000) as { active: number; pageviews: number | null; events: number | null };
    const live = this.db.prepare('SELECT COUNT(*) n FROM an_live WHERE t > ?').get(now - LIVE_MS) as { n: number };
    return { sites: this.sites().length, sitesActive24h: day.active, pageviews24h: day.pageviews ?? 0, events24h: day.events ?? 0, liveVisitors: live.n };
  }
}

/** What a page's analytics.js does, from where it was served. */
export interface TrackerConfig {
  /** Where beacons go: an absolute URL, or a path on the page's own origin. Absent: analytics are off. */
  endpoint?: string;
}

/**
 * The script tub pages load. With no endpoint it only defines
 * shebang.track, so an app's calls keep working while analytics are off.
 * Calls made before it loads can be queued: window.shebang = window.shebang
 * || {q: []}; shebang.q.push(['signup', {plan: 'pro'}]).
 */
export function trackerScript(cfg: TrackerConfig): string {
  if (!cfg.endpoint) {
    return `/* shebang analytics: off */(function(w){w.shebang={track:function(){},off:true};})(window);\n`;
  }
  const c = JSON.stringify({ e: cfg.endpoint });
  return `/* shebang analytics: no cookies, nothing kept in the browser. */
(function(w,d,n){
  var c=${c},q=(w.shebang&&w.shebang.q)||[],last=null;
  if(n.webdriver)return void(w.shebang={track:function(){}});
  function send(k,name,props){
    var b={k:k,u:location.pathname,h:location.hostname};
    if(k==='pageview'&&d.referrer)b.r=d.referrer;
    if(name!==undefined){b.n=String(name);if(props&&typeof props==='object')b.p=props;}
    var body=JSON.stringify(b);
    try{if(n.sendBeacon&&n.sendBeacon(c.e,body))return;}catch(e){}
    try{fetch(c.e,{method:'POST',body:body,keepalive:true,credentials:'omit'});}catch(e){}
  }
  function page(){if(location.pathname===last)return;last=location.pathname;send('pageview');}
  var push=history.pushState;
  history.pushState=function(){var r=push.apply(this,arguments);page();return r;};
  w.addEventListener('popstate',page);
  setInterval(function(){if(d.visibilityState==='visible')send('ping');},${PING_MS});
  w.shebang={track:function(name,props){send('event',name,props);}};
  for(var i=0;i<q.length;i++)w.shebang.track(q[i][0],q[i][1]);
  if(d.visibilityState==='prerender')d.addEventListener('visibilitychange',function f(){if(d.visibilityState!=='prerender'){d.removeEventListener('visibilitychange',f);page();}});
  else page();
})(window,document,navigator);
`;
}
