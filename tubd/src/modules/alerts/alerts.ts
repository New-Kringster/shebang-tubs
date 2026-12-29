// Alerts: tubd tells the owner (and their agents) when something needs a look,
// without anyone watching the dashboard. Each alert goes to every channel that
// wants its event:
//
//   phone    the shebang tubs app's alert feed (GET /mobile/v1/alerts)
//   webhook  any URL, as JSON signed with the channel's secret, or in ntfy's
//            or Slack's format (ntfy.sh pushes to a phone with no setup)
//
// An alert that keeps happening is sent once, then again only after the quiet
// period, and once more when it recovers. Which events alert, the quiet
// period and the disk threshold are settings an agent can change.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ALERT_EVENTS, TubError, type Alert, type AlertEvent, type AlertInput, type AlertLimits, type AlertReceiver } from 'tubd/module';

export type { Alert };

export const FORMATS = ['json', 'ntfy', 'slack', 'discord', 'telegram', 'pushover', 'email'] as const;
export type Format = (typeof FORMATS)[number];

export interface Channel {
  id: string;
  kind: 'webhook';
  url: string;
  format: Format;
  target?: string;
  from?: string;
  /** Signs JSON deliveries (x-tubs-signature). Secret. */
  secret: string;
  /** Only these events; absent: every event that is on. */
  events?: AlertEvent[];
  name?: string;
  /** How the last delivery went. */
  last?: { at: string; ok: boolean; status?: number; error?: string };
}

export interface AlertSettings {
  /** Per event, on or off; absent: its default. */
  events: Partial<Record<AlertEvent, boolean>>;
  /** Minutes before an alert that keeps happening is sent again. */
  quietMinutes: number;
  /** disk.full above this share of the disk used, in percent. */
  diskPercent: number;
  /** tub.memory: at or above this share of the tub's memory limit... */
  memoryPercent: number;
  /** ...for this many minutes. */
  memoryMinutes: number;
  /** Above this share of the disk used, tubd removes images it can clean up (old builds, gone tubs'); 0: never. */
  pruneAbovePercent: number;
  /** expiry.soon this many days before. */
  expiryDays: number;
  channels: Channel[];
}

/** The number settings: their default and range. */
export const NUMBERS = {
  quietMinutes: { def: 60, min: 1, max: 7 * 24 * 60 },
  diskPercent: { def: 90, min: 50, max: 99 },
  memoryPercent: { def: 90, min: 50, max: 100 },
  memoryMinutes: { def: 5, min: 1, max: 60 },
  pruneAbovePercent: { def: 85, min: 0, max: 99 },
  expiryDays: { def: 7, min: 1, max: 60 },
} as const;
export type NumberSetting = keyof typeof NUMBERS;

const defaults = (): AlertSettings => ({ events: {}, ...(Object.fromEntries(Object.entries(NUMBERS).map(([k, v]) => [k, v.def])) as Record<NumberSetting, number>), channels: [] });
const KEEP = 200;

export interface AlertsOptions {
  fetch?: typeof fetch;
  /** Told the share of the disk above which old images are removed, whenever it is set. */
  cleanAbove?: (percent: number) => Promise<unknown>;
  /** How long a stop waits for what is being sent. */
  closeMs?: number;
}

export class Alerts implements AlertReceiver {
  private settings?: AlertSettings;
  private feed?: Alert[];
  /** Open problems: key -> when last sent. */
  private readonly open = new Map<string, number>();
  private readonly file: string;
  private readonly logFile: string;
  private readonly opts: AlertsOptions;
  private chain: Promise<unknown> = Promise.resolve();
  private saving: Promise<unknown> = Promise.resolve();
  /** Cuts off what is still being sent when the stop has waited long enough. */
  private readonly cut = new AbortController();
  private closed = false;

  constructor(stateDir: string, opts: AlertsOptions = {}) {
    this.file = path.join(stateDir, 'alerts.json');
    this.logFile = path.join(stateDir, 'alerts-log.json');
    this.opts = opts;
  }

  /** Reads the settings, and passes on the limit for the image clean-up. */
  async start(): Promise<void> {
    await this.opts.cleanAbove?.((await this.load()).pruneAbovePercent);
  }

  /** Lets what is being sent go out, for a few seconds at most. Nothing is saved after. */
  async close(): Promise<void> {
    const late = setTimeout(() => this.cut.abort(), this.opts.closeMs ?? 5000);
    await this.chain;
    await this.saving;
    this.closed = true;
    clearTimeout(late);
    this.cut.abort();
  }

  private async load(): Promise<AlertSettings> {
    if (this.settings) return this.settings;
    try {
      const text = await readFile(this.file, 'utf8');
      this.settings ??= { ...defaults(), ...(JSON.parse(text) as Partial<AlertSettings>) };
    } catch (err) {
      // Never taken for none: the next change would be written over the channels.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new TubError(500, 'The alert settings can’t be read (.tubd/alerts.json).');
      this.settings ??= defaults();
    }
    return this.settings;
  }
  private async log(): Promise<Alert[]> {
    if (this.feed) return this.feed;
    let kept: Alert[] = [];
    try { kept = JSON.parse(await readFile(this.logFile, 'utf8')) as Alert[]; } catch { /* none yet, or cut short: it is only the history */ }
    return this.feed ??= kept;
  }
  /** Written whole and one after another, so two changes at once can't mix. */
  private write(file: string, text: string, mode?: number): Promise<void> {
    const next = this.saving.then(async () => {
      if (this.closed) return;
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(`${file}.tmp`, text, { mode });
      await rename(`${file}.tmp`, file);
    });
    this.saving = next.catch(() => undefined);
    return next;
  }
  private save(): Promise<void> {
    return this.write(this.file, JSON.stringify(this.settings, null, 2) + '\n', 0o600);
  }
  private saveLog(): Promise<void> {
    return this.write(this.logFile, JSON.stringify(this.feed) + '\n');
  }

  /** How many channels there are, once the settings were read. */
  get channels(): number {
    return this.settings?.channels.length ?? 0;
  }

  async limits(): Promise<AlertLimits> {
    const { diskPercent, memoryPercent, memoryMinutes, expiryDays } = await this.load();
    return { diskPercent, memoryPercent, memoryMinutes, expiryDays };
  }

  async recent(limit: number): Promise<Alert[]> {
    return (await this.log()).slice(0, limit);
  }

  /** Settings with each channel's secret left out, unless asked for. */
  async get(opts: { secrets?: boolean; limit?: number } = {}): Promise<{ settings: AlertSettings; events: Record<AlertEvent, { on: boolean; words: string }>; recent: Alert[] }> {
    const s = await this.load();
    return {
      settings: { ...s, channels: s.channels.map((c) => (opts.secrets ? c : publicChannel(c))) },
      events: Object.fromEntries(Object.entries(ALERT_EVENTS).map(([e, d]) => [e, { on: this.wants(s, e as AlertEvent), words: d.words }])) as Record<AlertEvent, { on: boolean; words: string }>,
      recent: await this.recent(opts.limit ?? 50),
    };
  }

  async set(want: { events?: Partial<Record<string, boolean>> } & Partial<Record<NumberSetting, number>>): Promise<AlertSettings> {
    const s = await this.load();
    for (const [e, on] of Object.entries(want.events ?? {})) {
      if (!(e in ALERT_EVENTS)) throw new TubError(400, `there is no event ${e}: ${Object.keys(ALERT_EVENTS).join(', ')}`);
      if (typeof on === 'boolean') s.events[e as AlertEvent] = on;
    }
    for (const [k, r] of Object.entries(NUMBERS) as [NumberSetting, (typeof NUMBERS)[NumberSetting]][]) {
      const v = want[k];
      if (v === undefined) continue;
      if (!Number.isInteger(v) || v < r.min || v > r.max) throw new TubError(400, `${k} is ${r.min} to ${r.max}`);
      if (k === 'pruneAbovePercent' && v > 0 && v < 50) throw new TubError(400, 'pruneAbovePercent is 0 (never) or 50 to 99');
      s[k] = v;
    }
    await this.save();
    if (want.pruneAbovePercent !== undefined) await this.opts.cleanAbove?.(s.pruneAbovePercent);
    return { ...s, channels: s.channels.map(publicChannel) };
  }

  async addChannel(want: { url?: string; token?: string; target?: string; from?: string; format?: Format; events?: string[]; name?: string }): Promise<Channel> {
    const s = await this.load();
    const format = want.format ?? 'json';
    const provider = ['telegram', 'pushover', 'email'].includes(format);
    if (provider && (!want.token || !want.target)) throw new TubError(400, 'token and target required');
    if (format === 'email' && !want.from) throw new TubError(400, 'email requires a verified sender');
    if (format === 'telegram' && !/^\d+:[a-zA-Z0-9_-]+$/.test(want.token!)) throw new TubError(400, 'invalid bot token');
    let url: URL;
    try {
      url = new URL(format === 'telegram' ? 'https://api.telegram.org' :
        format === 'pushover' ? 'https://api.pushover.net/1/messages.json' :
        format === 'email' ? 'https://api.resend.com/emails' : want.url ?? '');
    } catch {
      throw new TubError(400, 'invalid channel URL');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TubError(400, 'a webhook URL starts with https:// or http://');
    if (!FORMATS.includes(format)) throw new TubError(400, `format is one of ${FORMATS.join(', ')}`);
    for (const e of want.events ?? []) if (!(e in ALERT_EVENTS)) throw new TubError(400, `there is no event ${e}`);
    if (s.channels.length >= 20) throw new TubError(409, 'at most 20 channels');
    const ch: Channel = {
      id: randomUUID().slice(0, 8),
      kind: 'webhook',
      url: url.toString(),
      format,
      ...(provider ? { target: want.target!, ...(want.from ? { from: want.from } : {}) } : {}),
      secret: provider ? want.token! : randomBytes(24).toString('base64url'),
      ...(want.events?.length ? { events: want.events as AlertEvent[] } : {}),
      ...(want.name ? { name: want.name } : {}),
    };
    s.channels.push(ch);
    await this.save();
    return format === 'json' ? ch : publicChannel(ch);
  }

  async removeChannel(id: string): Promise<void> {
    const s = await this.load();
    const before = s.channels.length;
    s.channels = s.channels.filter((c) => c.id !== id);
    if (s.channels.length === before) throw new TubError(404, `there is no channel ${id}`);
    await this.save();
  }

  /** Sends a test alert to one channel now and says how it went. */
  async test(id: string): Promise<Channel['last']> {
    const s = await this.load();
    const ch = s.channels.find((c) => c.id === id);
    if (!ch) throw new TubError(404, `there is no channel ${id}`);
    const alert: Alert = { id: randomUUID(), event: 'test', level: 'info', title: 'A test alert from shebang tubs', detail: 'If you can read this, alerts reach you here.', at: new Date().toISOString(), sent: [ch.id] };
    await this.deliver(ch, alert);
    await this.save();
    return ch.last;
  }

  private wants(s: AlertSettings, e: AlertEvent): boolean {
    return s.events[e] ?? ALERT_EVENTS[e].on;
  }

  /**
   * Something happened. Sent to the phone feed and every channel that wants
   * the event, unless the same problem was sent within the quiet period.
   * Never throws; resolves once delivered.
   */
  emit(event: AlertEvent, a: AlertInput): Promise<Alert | undefined> {
    const run = async () => {
      const s = await this.load();
      if (!this.wants(s, event)) return undefined;
      const key = a.key ?? `${event}:${a.tub ?? ''}`;
      const last = this.open.get(key);
      if (last !== undefined && Date.now() - last < s.quietMinutes * 60_000) return undefined;
      this.open.set(key, Date.now());
      const alert: Alert = { id: randomUUID(), event, level: a.level ?? 'error', title: a.title, ...(a.detail ? { detail: a.detail.slice(0, 2000) } : {}), ...(a.tub ? { tub: a.tub } : {}), at: new Date().toISOString(), sent: ['phone'] };
      const targets = s.channels.filter((c) => !c.events || c.events.includes(event));
      await Promise.all(targets.map((c) => this.deliver(c, alert).then(() => alert.sent.push(c.id))));
      const log = await this.log();
      log.unshift(alert);
      log.length = Math.min(log.length, KEEP);
      await this.saveLog().catch(() => undefined);
      if (targets.length) await this.save().catch(() => undefined);
      return alert;
    };
    const next = this.chain.then(run, run).catch((e: Error) => {
      console.error(`alert not sent: ${e.message}`);
      return undefined;
    });
    this.chain = next;
    return next;
  }

  /** A problem is over: its next occurrence alerts at once. With `recovered`, says so. */
  resolve(key: string, recovered?: AlertInput): Promise<Alert | undefined> {
    if (!this.open.delete(key)) return Promise.resolve(undefined);
    return recovered ? this.emit('tub.recovered', { level: 'info', ...recovered, key: `recovered:${key}:${Date.now()}` }) : Promise.resolve(undefined);
  }

  /** Whether a problem is open (sent and not resolved). */
  isOpen(key: string): boolean {
    return this.open.has(key);
  }

  private async deliver(ch: Channel, a: Alert): Promise<void> {
    const { body, headers } = render(ch, a);
    let last: Channel['last'];
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await delay(500 * 4 ** (attempt - 1), undefined, { signal: this.cut.signal }).catch(() => undefined);
      try {
        const res = await (this.opts.fetch ?? fetch)(ch.format === 'telegram' ? `https://api.telegram.org/bot${ch.secret}/sendMessage` : ch.url, { redirect: 'error', method: 'POST', headers, body, signal: AbortSignal.any([AbortSignal.timeout(10_000), this.cut.signal]) });
        last = { at: new Date().toISOString(), ok: res.ok, status: res.status };
        if (res.ok || res.status < 500) break;
      } catch (err) {
        last = { at: new Date().toISOString(), ok: false, error: 'delivery failed' };
      }
      if (this.cut.signal.aborted) break;
    }
    ch.last = last;
  }
}

/** The request a channel gets for an alert. JSON is signed: x-tubs-signature: t=<unix seconds>,sha256=<hex HMAC of "<t>.<body>">. */
export function render(ch: Pick<Channel, 'format' | 'secret' | 'target' | 'from'>, a: Alert): { body: string; headers: Record<string, string> } {
  const message = [a.title, a.detail].filter(Boolean).join('\n');
  const json = (payload: object, headers = {}) => ({ body: JSON.stringify(payload), headers: { 'content-type': 'application/json', ...headers } });
  if (ch.format === 'discord') return json({ content: message.slice(0, 2000), allowed_mentions: { parse: [] } });
  if (ch.format === 'telegram') return json({ chat_id: ch.target, text: message.slice(0, 4096) });
  if (ch.format === 'pushover') return json({ user: ch.target, token: ch.secret, message: message.slice(0, 1024) });
  if (ch.format === 'email') return json({ from: ch.from, to: [ch.target], subject: a.title.replace(/[\r\n]/g, ' '), text: message }, { authorization: 'Bearer ' + ch.secret });
  if (ch.format === 'ntfy') {
    return {
      body: a.detail ? `${a.detail}` : a.title,
      headers: { 'content-type': 'text/plain; charset=utf-8', title: asciiHeader(a.title), priority: a.level === 'error' ? 'high' : 'default', tags: a.level === 'error' ? 'warning' : a.level === 'info' ? 'white_check_mark' : 'information_source' },
    };
  }
  if (ch.format === 'slack') {
    return { body: JSON.stringify({ text: `*${a.title}*${a.detail ? `\n${a.detail}` : ''}` }), headers: { 'content-type': 'application/json' } };
  }
  const body = JSON.stringify({ id: a.id, event: a.event, level: a.level, title: a.title, detail: a.detail, tub: a.tub, at: a.at });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', ch.secret).update(`${t}.${body}`).digest('hex');
  return { body, headers: { 'content-type': 'application/json', 'x-tubs-event': a.event, 'x-tubs-delivery': a.id, 'x-tubs-signature': `t=${t},sha256=${sig}`, 'user-agent': 'shebang-tubs-alerts' } };
}

/** HTTP headers carry Latin-1: ntfy's title drops the rest. */
function asciiHeader(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, '').slice(0, 200);
}

/** Whether a signed delivery is genuine and recent (for a receiver, and the tests). */
export function verifySignature(secret: string, body: string, header: string, now = Date.now(), toleranceS = 300): boolean {
  const m = /^t=(\d+),sha256=([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  if (Math.abs(now / 1000 - Number(m[1])) > toleranceS) return false;
  return createHmac('sha256', secret).update(`${m[1]}.${body}`).digest('hex') === m[2];
}

function publicChannel(c: Channel): Channel {
  const { target, from, ...safe } = c;
  return { ...safe, url: new URL(c.url).origin, secret: '' };
}
