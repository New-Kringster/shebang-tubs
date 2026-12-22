import { origin, type Candidate, type Offer } from './fleet-data.ts';
import { TubError } from './errors.ts';

export type FleetMesh = { id: string; name: string; server: string; code(host: string): Promise<string>; failed(): void };
type Capability = keyof Offer;
type Route = { id: string; name: string; server: string };
export type Routes = Partial<Record<Capability, Route>>;
type Options = {
  enabled(service: Capability): boolean;
  apply(routes: Routes): Promise<void>;
  check?(service: Capability, endpoint: string): Promise<boolean>;
  usable?(target: Route): Promise<boolean>;
  now?: () => number;
};

export async function health(service: Capability, endpoint: string, request = fetch): Promise<boolean> {
  try {
    const res = await request(origin(endpoint) + '/fleet/v1/health', {
      redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(3500),
    });
    if (!res.ok || !res.body) { await res.body?.cancel(); return false; }
    const reader = res.body.getReader();
    let text = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (text.length + value.length > 1024) return false;
        text += Buffer.from(value).toString('utf8');
      }
    } finally { await reader.cancel(); }
    const result = JSON.parse(text);
    return result.version === 1 && result[service] === true;
  } catch { return false; }
}

// Elect each service independently. A leader that stores preferences may
// not have a reachable UDP endpoint, or may not have a web proxy. Ignore
// short glitches. A newly working preferred leader must pass twice before
// taking traffic back. A real failed enrollment puts that route on cooldown.
export class FleetRouting {
  private opts: Options;
  private available: Candidate[] = [];
  private self?: string;
  private failures = new Map<string, number>();
  private successes = new Map<string, number>();
  private blocked = new Map<string, number>();
  private active: Routes = {};
  private generation = 0;
  private checking?: Promise<void>;
  private again = false;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private settled = false;
  constructor(opts: Options) { this.opts = opts; }
  get routes() { return this.active; }
  private key(service: Capability, target: Route) { return service + ':' + target.id + ':' + target.server; }
  private now() { return this.opts.now?.() ?? Date.now(); }
  update(leaders: Candidate[], self?: string) {
    if (this.stopped) return;
    const next = leaders.filter(l => l.id !== self);
    if (this.self !== self || JSON.stringify(next) !== JSON.stringify(this.available)) {
      this.available = next;
      this.self = self;
      this.generation++;
    }
    return this.refresh();
  }
  start() {
    this.stopped = false;
    this.timer ??= setInterval(() => void this.refresh(), 15000).unref();
  }
  stop() {
    this.generation++;
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }
  failed(service: Capability, target: Route) {
    this.blocked.set(this.key(service, target), this.now() + 90000);
    this.generation++;
    void this.refresh();
  }
  private async select(service: Capability) {
    const old = this.active[service];
    if (!this.opts.enabled(service)) return;
    const current: Route[] = [];
    for (const { id, name, [service]: server } of this.available)
      if (server) current.push({ id, name, server });
    const check = this.opts.check ?? health;
    let choice: Route | undefined;
    for (const route of current) {
      const key = this.key(service, route);
      if ((this.blocked.get(key) ?? 0) > this.now()) continue;
      const was = old && this.key(service, old) === key;
      // Connect offers its own Mesh only while the configured hosted Hub is ready.
      // It has no tubd health endpoint. A declined enrollment uses the same cooldown.
      const alive = route.id === 'shebang' && service === 'mesh' || await check(service, route.server).catch(() => false);
      const reachable = alive && (!was || service !== 'mesh' || !this.opts.usable ||
        await this.opts.usable(route).catch(() => true));
      if (reachable) {
        this.failures.delete(key);
        const successes = (this.successes.get(key) ?? 0) + 1;
        this.successes.set(key, successes);
        if (was || !this.settled || successes >= 2) { choice = route; break; }
      } else {
        this.successes.delete(key);
        const misses = (this.failures.get(key) ?? 0) + 1;
        this.failures.set(key, misses);
        if (was && misses < 2) { choice = old; break; }
        if (was && alive && !reachable) this.blocked.set(key, this.now() + 90000);
      }
    }
    if (old && !current.some(r => this.key(service, r) === this.key(service, old))) {
      const key = this.key(service, old);
      this.successes.delete(key);
      // A live directory's withdrawal is authoritative. Transport outages
      // are debounced separately by the authenticated channel.
      this.failures.delete(key);
    }
    // A second healthy option can take over immediately on a confirmed
    // failure, including when it wasn't being polled as an idle standby.
    if (!choice && old) {
      return current.find(r => (this.successes.get(this.key(service, r)) ?? 0) > 0 &&
        (this.blocked.get(this.key(service, r)) ?? 0) <= this.now());
    }
    return choice;
  }
  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.checking) { this.again = true; return this.checking; }
    this.checking = (async () => {
      do {
        this.again = false;
        const generation = this.generation;
        for (const [k, until] of this.blocked) if (until <= this.now()) this.blocked.delete(k);
        const [mesh, proxy] = await Promise.all([this.select('mesh'), this.select('proxy')]);
        if (this.stopped || generation !== this.generation) continue;
        const next = { mesh, proxy };
        if (!this.settled || JSON.stringify(next) !== JSON.stringify(this.active)) {
          await this.opts.apply(next);
          if (this.stopped || generation !== this.generation) continue;
          this.active = next;
          this.settled = true;
        }
      } while (this.again && !this.stopped);
    })().catch(() => { /* Keep the previous selection and retry on the next health check. */ })
      .finally(() => { this.checking = undefined; });
    return this.checking;
  }
  // Sign-out, withdrawal and direct revocation are authoritative, even
  // if a former leader is still responding on its old endpoint.
  async reset() {
    this.available = [];
    this.generation++;
    this.successes.clear();
    this.failures.clear();
    this.blocked.clear();
    this.active = {};
    this.settled = false;
    const generation = this.generation;
    if (this.checking) await this.checking;
    if (!this.stopped && this.generation === generation) await this.opts.apply({});
  }
}

export async function healthyEnrollment(route: Route, issuer: () => Promise<string>, onFailure: () => void) {
  try { return await issuer(); }
  catch {
    onFailure();
    throw new TubError(503, 'Could not join the Mesh on ' + route.name + '. Tubs will check the next leader.');
  }
}
