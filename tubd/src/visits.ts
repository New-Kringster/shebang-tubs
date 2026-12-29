// Where the visits of tubs' public addresses go. Every address sends /_shebang/ here (edge.ts), and visitor analytics
// (src/modules/analytics/) counts what comes while it is on. Without it a page that carries the tag still gets its
// script, which then does nothing: an app calls shebang.track() on it.
import type { IncomingMessage, ServerResponse } from 'node:http';

export const SCRIPT_PATH = '/_shebang/analytics.js';
export const COLLECT_PATH = '/_shebang/analytics/e';
/** Browsers keep the script this long, so a change reaches every visitor within it. */
export const SCRIPT_MAX_AGE = 300;
/** The script while nothing is counted. */
export const IDLE_SCRIPT = `/* shebang analytics: off */(function(w){w.shebang={track:function(){},off:true};})(window);\n`;

/** Only totals, for telemetry. */
export interface VisitTotals { tubs: number; pageviews5m: number; liveVisitors: number; pageviews24h: number; visitors24h: number; requests24h: number }

/** Counts the visits. */
export interface VisitCounter {
  /** Whether it counts requests from the access log: tubd's Caddy then goes in front of every address. */
  readonly traffic: boolean;
  /** Answers SCRIPT_PATH and COLLECT_PATH. */
  route(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<boolean>;
  telemetry(): Promise<VisitTotals>;
}

/** What the core offers whoever counts them. */
export interface VisitDesk {
  /** Sends the visits to `counter`. The returned function ends that, once those being counted are through. */
  attach(counter: VisitCounter): () => Promise<void>;
  /** Each tub, with the hostnames of its public addresses. */
  tubs(): Promise<{ name: string; hostnames: string[] }[]>;
  /** The visitor's address: CF-Connecting-IP when the request came through a connector. */
  clientAddress(req: IncomingMessage): Promise<string>;
  /** Caddy's access log. */
  readonly log?: string;
  /** Moves the addresses now that the counter's `traffic` is another. */
  rerouted(): Promise<void>;
}

export interface VisitsOptions extends Pick<VisitDesk, 'tubs' | 'clientAddress' | 'log'> {
  reroute: () => Promise<void>;
  /** How long the addresses stay as they are after counting stops: an update starts it again within that. */
  settleMs?: number;
}

export class Visits implements VisitDesk {
  readonly tubs: VisitDesk['tubs'];
  readonly clientAddress: VisitDesk['clientAddress'];
  readonly log?: string;
  private readonly opts: VisitsOptions;
  private counter?: VisitCounter;
  private readonly counting = new Set<Promise<unknown>>();
  /** What the addresses were last set for. Undefined until the features have started. */
  private applied?: boolean;
  private timer?: NodeJS.Timeout;

  constructor(opts: VisitsOptions) {
    this.opts = opts;
    this.tubs = opts.tubs;
    this.clientAddress = opts.clientAddress;
    this.log = opts.log;
  }

  /** Whether tubd's Caddy goes in front of every address. Until the features have started it does, as on most instances. */
  get fronted(): boolean {
    return this.counter ? this.counter.traffic : this.applied === undefined;
  }

  /** The features have started. The addresses are set right after this, and follow each change from then on. */
  ready(): void {
    this.applied = this.counter?.traffic ?? false;
  }

  attach(counter: VisitCounter): () => Promise<void> {
    this.counter = counter;
    this.settle();
    return async () => {
      if (this.counter === counter) this.counter = undefined;
      this.settle();
      await Promise.allSettled(this.counting);
    };
  }

  async rerouted(): Promise<void> {
    if (this.applied === undefined || this.applied === this.fronted) return;
    this.applied = this.fronted;
    await this.opts.reroute();
  }

  private settle(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.rerouted().catch((e: Error) => console.error(`addresses not moved: ${e.message}`)), this.opts.settleMs ?? 2000).unref();
  }

  async telemetry(): Promise<VisitTotals> {
    return await this.counter?.telemetry() ?? { tubs: 0, pageviews5m: 0, liveVisitors: 0, pageviews24h: 0, visitors24h: 0, requests24h: 0 };
  }

  /** Answers /_shebang/… on a tub's address; false when the path is not one of these. */
  async route(req: IncomingMessage, res: ServerResponse, path: string, method: string): Promise<boolean> {
    if (path !== SCRIPT_PATH && path !== COLLECT_PATH) return false;
    if (this.counter) {
      const one = this.counter.route(req, res, path, method);
      this.counting.add(one);
      try { return await one; } finally { this.counting.delete(one); }
    }
    req.resume();
    if (path === SCRIPT_PATH && (method === 'GET' || method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': `public, max-age=${SCRIPT_MAX_AGE}`, 'x-content-type-options': 'nosniff' });
      res.end(method === 'HEAD' ? undefined : IDLE_SCRIPT);
    } else {
      res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end('{"ok":false,"result":"dropped","reason":"not collecting here"}');
    }
    return true;
  }
}
