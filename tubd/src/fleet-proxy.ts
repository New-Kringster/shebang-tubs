import { createHash } from 'node:crypto';
import { connect } from 'node:net';
import { join } from 'node:path';
import { tubAlias, type Edge } from './edge.ts';
import type { TubStore } from './store.ts';
import { TUB_NAME } from './meta.ts';
import { origin, read, save, requireFleet } from './fleet-data.ts';
import { FleetHost, publish, type Link } from './fleet-tunnel.ts';
import type { Routes } from './fleet-routing.ts';

type Publication = { name: string; createdAt: string; domain: string; fleet: string };
type Target = NonNullable<Routes['proxy']>;
type Options = {
  dir: string;
  store: Pick<TubStore, 'fleetApps' | 'fleetAddress'>;
  edge: Pick<Edge, 'fleetDomain' | 'fleetRoutes' | 'attachDashboard'>;
  address(): string | undefined;
  membership(): { member: string; group: string } | undefined;
  authorized(member: string): Promise<boolean>;
  authorize(target: Target, name: string): Promise<string>;
  failed(target: Target): void;
};
type Connection = { link: Link; next: number; since: number };

export class FleetProxy {
  private opts: Options;
  readonly host: FleetHost;
  private file: string;
  private saved: Publication[] = [];
  private links = new Map<string, Connection>();
  private target?: Target;
  private ticking = false;
  private watching = false;
  private failures = 0;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private lock: Promise<unknown> = Promise.resolve();
  constructor(opts: Options) {
    this.opts = opts;
    this.file = join(opts.dir, 'fleet-published.json');
    this.host = new FleetHost({
      dir: opts.dir, endpoint: () => this.endpoint(), authorized: opts.authorized,
      apply: routes => opts.edge.fleetRoutes(routes),
    });
  }
  private async endpoint() {
    const address = this.opts.address();
    if (!address || this.stopped) return;
    const domain = await this.opts.edge.fleetDomain();
    if (domain) return { domain, server: origin(address) };
  }
  async offer() { return (await this.endpoint())?.server; }
  private fleet() {
    const current = this.opts.membership();
    if (!current) return;
    return createHash('sha256').update(JSON.stringify(current)).digest('hex');
  }
  async init() {
    const saved = await read<Publication[]>(this.file) ?? [];
    requireFleet(Array.isArray(saved) && saved.length <= 32 && saved.every(p =>
      p && TUB_NAME.test(p.name) && typeof p.domain === 'string' &&
      typeof p.createdAt === 'string' && /^[0-9a-f]{64}$/.test(p.fleet)));
    this.saved = saved;
    this.opts.store.fleetAddress = (name, created, domain) => {
      if (!this.saved.some(p => p.name === name && p.createdAt === created && p.domain === domain && p.fleet === this.fleet())) return;
      return this.links.get(name)?.link.url;
    };
    this.timer = setInterval(() => {
      // Revocation and WebSocket pings cannot queue behind outbound TLS
      // checks or a slow enrollment on an unrelated service.
      if (!this.watching) {
        this.watching = true;
        void this.host.tick().catch(() => {}).finally(() => { this.watching = false; });
      }
      void this.tick();
    }, 8000).unref();
  }
  async close() {
    this.stopped = true;
    clearInterval(this.timer);
    this.stopLinks();
    this.opts.store.fleetAddress = undefined;
    await this.host.close();
  }
  private stopLinks() {
    for (const { link } of this.links.values()) link.close();
    this.links.clear();
  }
  follow(target?: Target) {
    if (target?.id !== this.target?.id || target?.server !== this.target?.server) {
      this.stopLinks();
      this.failures = 0;
      this.target = target;
      void this.tick();
    }
  }
  async status() {
    const domain = await this.endpoint().then(e => e?.domain, () => undefined);
    const fleet = this.fleet();
    const approved = this.saved.filter(p => p.fleet === fleet);
    if (!fleet || (!this.target && !approved.length)) return { domain, apps: [] };
    const apps = await this.opts.store.fleetApps();
    const result = apps.map(({ name, createdAt, domain }) => {
      const saved = approved.find(p => p.name === name && p.createdAt === createdAt && p.domain === domain);
      return { name, enabled: !!saved, available: !!this.target, url: this.opts.store.fleetAddress?.(name, createdAt, domain) };
    });
    for (const p of approved) if (!result.some(app => app.name === p.name))
      result.push({ name: p.name, enabled: true, available: false, url: undefined });
    return { domain, apps: result };
  }
  change(name: unknown, on: unknown) {
    const task = this.lock.then(async () => {
      requireFleet(typeof name === 'string' && TUB_NAME.test(name) && typeof on === 'boolean');
      const next = this.saved.filter(row => row.name !== name);
      if (on) {
        const [app] = await this.opts.store.fleetApps(name);
        const fleet = this.fleet();
        requireFleet(app && this.target && fleet && next.length < 32,
          'Choose an active public web app and check your leader.', 409);
        next.push({ name, domain: app.domain, createdAt: app.createdAt, fleet });
      }
      await save(this.file, next);
      this.saved = next;
      this.links.get(name)?.link.close();
      if (on) void this.tick();
    });
    this.lock = task.catch(() => {});
    return task;
  }
  private async eligible(pub: Publication, target: Target) {
    const [app] = await this.opts.store.fleetApps(pub.name);
    if (!this.stopped && this.target === target && this.saved.includes(pub) &&
        pub.fleet === this.fleet() && app?.domain === pub.domain && pub.createdAt === app.createdAt) return app;
  }
  private async start(pub: Publication, target: Target) {
    const name = pub.name;
    const member = this.opts.membership()?.member;
    if (!member || !await this.opts.edge.attachDashboard()) return;
    const ticket = await this.opts.authorize(target, name);
    if (!await this.eligible(pub, target)) return;
    const link = publish({ member, name, server: target.server, ticket,
      open: async () => {
        // Every new request is pinned to this approved public service.
        const app = await this.eligible(pub, target);
        if (app && this.links.get(name)?.link === link) return connect(app.port, tubAlias(name));
      },
      ended: () => {
        if (this.links.get(name)?.link === link) {
          this.links.delete(name);
          if (this.target === target && this.saved.includes(pub) && !this.stopped) this.failed(target);
        }
      },
    });
    this.links.set(name, { link, since: Date.now(), next: 0 });
  }
  private failed(target: Target) {
    if (this.target === target && ++this.failures >= 3) this.opts.failed(target);
  }
  async tick() {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const target = this.target;
      if (!target) return;
      for (const p of this.saved) {
        if (this.stopped || this.target !== target) return;
        const current = this.links.get(p.name);
        if (p.fleet !== this.fleet() || !await this.eligible(p, target)) { current?.link.close(); continue; }
        if (!current) {
          await this.start(p, target).catch(() => this.failed(target));
        } else if (Date.now() >= current.next) {
          current.next = Date.now() + 20000;
          if (await current.link.healthy()) this.failures = 0;
          else if (Date.now() - current.since > 45000) this.failed(target);
        }
      }
    } catch { /* Leave normal addresses alone and recheck on the next tick. */ }
    finally { this.ticking = false; }
  }
}
