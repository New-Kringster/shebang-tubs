// What tubd checks every minute besides each service's health (store.watch):
// memory pressure that lasts, scheduled snapshots that stopped, public
// addresses that went down, keys about to expire, and a disk filling with
// old images. Each problem alerts once when it starts and says so when it is
// over. With alerts off there is nobody to tell, and only the clean-up goes on.
// The sources are functions, so tests can give their own and a clock.
import type { AlertDesk, AlertLimits } from './alert-desk.ts';

export interface WatchedTub {
  name: string;
  createdAt: string;
  /** It has a data folder, so scheduled snapshots apply. */
  hasData: boolean;
  /** Its snapshot schedule; 0: none. */
  everyHours: number;
  /** When its newest snapshot was taken. */
  newestSnapshot?: string;
}

export interface WatchSources {
  alerts: Pick<AlertDesk, 'emit' | 'resolve' | 'isOpen' | 'limits'>;
  now?: () => number;
  tubs: () => Promise<WatchedTub[]>;
  /** Metrics: whether a tub stayed at or above percent for the last minutes, and its latest pressure. */
  pressed: (tub: string, percent: number, minutes: number) => { since: number; percent: number } | undefined;
  latestPressure: (tub: string) => number | null | undefined;
  /** Each public address's connector (running, exited, missing...) and Cloudflare's status of its tunnel. */
  tunnels: () => Promise<{ domain: string; connector?: string; status?: string }[]>;
  /** Things that stop working at a time: agent keys, the GitHub token. */
  expiries: () => Promise<{ key: string; what: string; expiresAt: string; fix: string }[]>;
  /** The share of the disk in use, 0-100. */
  diskUsed: () => Promise<number | undefined>;
  /** Old images are removed above this share of it; 0 or undefined: never. */
  cleanAbove: () => number | undefined;
  /** Removes the images tubd may clean up. */
  prune: () => Promise<{ removed: string[]; bytes: number }>;
}

/** A tunnel must look down this many minutes in a row: a connector restarting is not an outage. */
const DOWN_TICKS = 2;
/** Clean images up at most this often. */
const PRUNE_EVERY_MS = 3600_000;

export class Watcher {
  private readonly src: WatchSources;
  private readonly now: () => number;
  private readonly downTicks = new Map<string, number>();
  private prunedAt = 0;

  constructor(src: WatchSources) {
    this.src = src;
    this.now = src.now ?? Date.now;
  }

  /** One round of every check; one failing doesn't stop the others. */
  async tick(): Promise<void> {
    const failed = (e: Error) => console.error(`watch: ${e.message}`);
    const limits = await this.src.alerts.limits().catch(failed);
    if (limits) for (const check of [this.memory, this.snapshots, this.tunnelsDown, this.expiry]) await check.call(this, limits).catch(failed);
    await this.diskCleanup().catch(failed);
  }

  private async memory(s: AlertLimits): Promise<void> {
    const { alerts } = this.src;
    for (const t of await this.src.tubs()) {
      const key = `tub.memory:${t.name}`;
      const hit = this.src.pressed(t.name, s.memoryPercent, s.memoryMinutes);
      if (hit) {
        if (!alerts.isOpen(key)) {
          await alerts.emit('tub.memory', {
            tub: t.name, level: 'warning', key,
            title: `${t.name} has used ${Math.round(hit.percent)} % of its memory limit for ${s.memoryMinutes} minutes`,
            detail: `Past its limit, the kernel kills a process. See GET /v1/tubs/${t.name}/metrics?range=1h, and give it more (PUT /v1/tubs/${t.name}/limits) or find what grows.`,
          });
        }
      } else if (alerts.isOpen(key)) {
        const now = this.src.latestPressure(t.name);
        if (now === undefined || now === null || now < s.memoryPercent) await alerts.resolve(key, { tub: t.name, title: `${t.name}'s memory is back under ${s.memoryPercent} % of its limit` });
      }
    }
  }

  private async snapshots(): Promise<void> {
    const { alerts } = this.src;
    const now = this.now();
    for (const t of await this.src.tubs()) {
      const key = `snapshot.missing:${t.name}`;
      const late = t.hasData && t.everyHours > 0 && snapshotOverdue(t.newestSnapshot ?? t.createdAt, t.everyHours, now);
      if (late) {
        if (!alerts.isOpen(key)) {
          const since = t.newestSnapshot ? `the last was ${hoursAgo(t.newestSnapshot, now)} ago` : 'it has none yet';
          await alerts.emit('snapshot.missing', {
            tub: t.name, level: 'warning', key,
            title: `${t.name} has had no snapshot for longer than its schedule allows`,
            detail: `It should get one every ${t.everyHours} h; ${since}. Take one now (POST /v1/tubs/${t.name}/snapshots) and check tubd's log.`,
          });
        }
      } else if (alerts.isOpen(key)) {
        await alerts.resolve(key, { tub: t.name, title: `${t.name} has a recent snapshot again` });
      }
    }
  }

  private async tunnelsDown(): Promise<void> {
    const { alerts } = this.src;
    for (const t of await this.src.tunnels()) {
      const key = `tunnel.down:${t.domain}`;
      const why = t.connector && t.connector !== 'running' ? `its connector is ${t.connector}` : t.status === 'down' ? 'Cloudflare reports its tunnel down' : undefined;
      if (why) {
        const n = (this.downTicks.get(key) ?? 0) + 1;
        this.downTicks.set(key, n);
        if (n >= DOWN_TICKS && !alerts.isOpen(key)) {
          await alerts.emit('tunnel.down', { key, title: `${t.domain} is down: ${why}`, detail: `Public addresses on ${t.domain} don't answer. See GET /v1/tunnel; restarting tubd starts its connectors again.` });
        }
      } else {
        this.downTicks.delete(key);
        if (alerts.isOpen(key)) await alerts.resolve(key, { title: `${t.domain} is up again` });
      }
    }
  }

  private async expiry(s: AlertLimits): Promise<void> {
    const { alerts } = this.src;
    const now = this.now();
    for (const e of await this.src.expiries()) {
      const key = `expiry.soon:${e.key}`;
      const left = Date.parse(e.expiresAt) - now;
      if (left <= s.expiryDays * 86_400_000) {
        if (!alerts.isOpen(key)) {
          await alerts.emit('expiry.soon', {
            level: 'warning', key,
            title: left <= 0 ? `${e.what} has expired` : `${e.what} expires in ${daysWords(left)}`,
            detail: e.fix,
          });
        }
      } else if (alerts.isOpen(key)) {
        // Renewed: nothing to say, but alert again if it nears its new date.
        await alerts.resolve(key);
      }
    }
  }

  private async diskCleanup(): Promise<void> {
    const above = this.src.cleanAbove();
    if (!above) return;
    const used = await this.src.diskUsed();
    if (used === undefined || used < above) return;
    const now = this.now();
    if (now - this.prunedAt < PRUNE_EVERY_MS) return;
    this.prunedAt = now;
    const r = await this.src.prune();
    if (r.removed.length) {
      await this.src.alerts.emit('images.pruned', {
        level: 'info', key: `images.pruned:${now}`,
        title: `Removed ${r.removed.length} old image${r.removed.length === 1 ? '' : 's'} (${gb(r.bytes)}): the disk was ${Math.round(used)} % full`,
        detail: `Old builds and images of tubs that are gone. This happens by itself above ${above} % (alerts.set pruneAbovePercent; 0 turns it off).`,
      });
    }
  }
}

/** Snapshots every `everyHours` are late when the last (or the tub's start) is twice that and an hour old. */
export function snapshotOverdue(lastAt: string, everyHours: number, now: number): boolean {
  return now - Date.parse(lastAt) > (2 * everyHours + 1) * 3_600_000;
}

function hoursAgo(at: string, now: number): string {
  const h = Math.round((now - Date.parse(at)) / 3_600_000);
  return h >= 48 ? `${Math.round(h / 24)} days` : `${h} h`;
}

function daysWords(ms: number): string {
  const d = Math.ceil(ms / 86_400_000);
  return d <= 1 ? 'less than a day' : `${d} days`;
}

function gb(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}
