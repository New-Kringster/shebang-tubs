// Where the core reports what needs a look: a failed deploy, a full disk, an address that went down. The alerts module
// (src/modules/alerts/) takes the reports from here and sends them on. While it is off nobody does, and nothing is kept.

export const ALERT_EVENTS = {
  'deploy.failed': { on: true, words: 'A deploy failed' },
  'deploy.done': { on: false, words: 'A deploy finished' },
  'tub.unhealthy': { on: true, words: 'A service is down, restarting or unhealthy' },
  'tub.recovered': { on: true, words: 'A service that was down is back' },
  'snapshot.failed': { on: true, words: 'A scheduled snapshot failed' },
  'source.failed': { on: true, words: 'GitHub could not be reached, or its branch is gone' },
  'preview.failed': { on: true, words: 'A pull request\'s preview would not deploy' },
  'disk.full': { on: true, words: 'The disk is nearly full' },
  'task.failed': { on: true, words: 'A scheduled task failed' },
  'offsite.failed': { on: true, words: 'A snapshot could not be copied off-site' },
  'tub.oom': { on: true, words: 'A container ran out of memory and was killed' },
  'tub.memory': { on: true, words: 'A tub stayed close to its memory limit' },
  'snapshot.missing': { on: true, words: 'A tub\'s scheduled snapshots stopped happening' },
  'tunnel.down': { on: true, words: 'A public address went down: its connector stopped, or Cloudflare reports the tunnel down' },
  'expiry.soon': { on: true, words: 'An agent key or the GitHub token expires soon' },
  'networks.low': { on: true, words: 'Few tub networks are left: new tubs would not get one' },
  'images.pruned': { on: false, words: 'Old images were removed to free disk space' },
  test: { on: true, words: 'A test from Settings' },
} as const;
export type AlertEvent = keyof typeof ALERT_EVENTS;

export interface Alert {
  id: string;
  event: AlertEvent;
  level: 'error' | 'warning' | 'info';
  title: string;
  detail?: string;
  tub?: string;
  at: string;
  /** Sent to these channels (phone is the feed itself). */
  sent: string[];
}

export interface AlertInput {
  tub?: string;
  title: string;
  detail?: string;
  level?: Alert['level'];
  /** What makes two alerts the same problem (default: the event and tub). */
  key?: string;
}

/** From when on something is a problem. */
export interface AlertLimits {
  /** disk.full above this share of the disk used, in percent. */
  diskPercent: number;
  /** tub.memory: at or above this share of the tub's memory limit... */
  memoryPercent: number;
  /** ...for this many minutes. */
  memoryMinutes: number;
  /** expiry.soon this many days before. */
  expiryDays: number;
}

/** Whoever sends the reports on. */
export interface AlertReceiver {
  /** Something happened. Never throws; resolves once it is through. */
  emit(event: AlertEvent, a: AlertInput): Promise<Alert | undefined>;
  /** A problem is over: its next occurrence alerts at once. With `recovered`, says so. */
  resolve(key: string, recovered?: AlertInput): Promise<Alert | undefined>;
  /** Whether a problem was sent and isn't over. */
  isOpen(key: string): boolean;
  limits(): Promise<AlertLimits>;
  /** The newest ones first, for the phone app's feed. */
  recent(limit: number): Promise<Alert[]>;
}

export class AlertDesk {
  private to?: AlertReceiver;

  /** Hands everything to `to` from now on. The returned function ends that. */
  attach(to: AlertReceiver): () => void {
    this.to = to;
    return () => { if (this.to === to) this.to = undefined; };
  }

  async emit(event: AlertEvent, a: AlertInput): Promise<Alert | undefined> { return this.to?.emit(event, a); }
  async resolve(key: string, recovered?: AlertInput): Promise<Alert | undefined> { return this.to?.resolve(key, recovered); }
  isOpen(key: string): boolean { return this.to?.isOpen(key) ?? false; }
  /** Undefined while nobody listens: then there is nothing to look for. */
  async limits(): Promise<AlertLimits | undefined> { return this.to?.limits(); }
  async recent(limit: number): Promise<Alert[]> { return this.to?.recent(limit) ?? []; }
}
