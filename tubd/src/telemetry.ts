import { randomBytes } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import type { TubAnalytics } from './analytics.ts';

const base = 'https://telemetry.shebang.pro/v1/tubs';
type Feed = { latest: string | null; items: { id: string; published: number; title: string; body: string; version: string | null }[] };

type Options = { allowed: () => boolean; required: () => boolean; metrics: () => ReturnType<TubAnalytics['telemetry']>; fetch?: typeof fetch };

export class Telemetry {
  private file: string;
  private enabled = false;
  private session = randomBytes(16).toString('hex');
  private busy = false;
  private feed?: Feed;
  private received?: number;
  private sent?: number;
  private pending?: AbortController;

  private options: Options;

  constructor(dir: string, options: Options) {
    this.file = path.join(dir, 'telemetry.json');
    this.options = options;
  }

  async init() {
    try { this.enabled = JSON.parse(await readFile(this.file, 'utf8')).enabled === true; }
    catch { this.enabled = false; }
  }

  status() {
    const required = this.options.required();
    const enabled = required || this.enabled;
    return { required, enabled, reporting: enabled && this.options.allowed(), sent: this.sent, received: this.received, feed: this.feed };
  }

  async set(enabled: boolean) {
    // The services agreement overrides, but never overwrites, the standalone choice.
    if (this.options.required()) {
      if (!enabled) throw new TubError(409, 'Turn off Shebang services before turning off telemetry.');
      return this.status();
    }
    const tmp = this.file + '.' + randomBytes(8).toString('hex');
    await writeFile(tmp, JSON.stringify({ enabled }), { mode: 0o600 });
    await rename(tmp, this.file);
    this.enabled = enabled;
    if (!enabled) {
      this.pending?.abort();
      this.session = randomBytes(16).toString('hex');
    }
    return this.status();
  }

  async refresh() {
    const r = await (this.options.fetch ?? fetch)(base + '/feed', { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw Error('Feed unavailable');
    const feed = await r.json() as Feed;
    if (!Array.isArray(feed.items) || feed.items.length > 20 || feed.items.some(i =>
      typeof i.title !== 'string' || typeof i.body !== 'string' || typeof i.id !== 'string')) throw Error('Invalid feed');
    this.feed = feed;
    this.received = Date.now();
  }

  async report() {
    if (this.busy || !this.status().reporting) return;
    this.busy = true;
    try {
      const metrics = await this.options.metrics();
      if (!this.status().reporting) return;
      this.pending = new AbortController();
      const r = await (this.options.fetch ?? fetch)(base + '/report', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.any([this.pending.signal, AbortSignal.timeout(10000)]),
        body: JSON.stringify({ session: this.session, uptimeHours: Math.floor(process.uptime() / 3600), ...metrics }),
      });
      if (r.ok) this.sent = Date.now();
    } finally { this.busy = false; this.pending = undefined; }
  }

  start() {
    const poll = () => void this.refresh().catch(() => {});
    const report = () => void this.report().catch(() => {});
    poll();
    report();
    setInterval(poll, 15 * 60_000).unref();
    setInterval(report, 60_000).unref();
  }
}
