import { FleetProxy } from './fleet-proxy.ts';
import type { Edge } from './edge.ts';
import type { FleetRole, InstanceSettings } from './instance.ts';
import type { RemoteDashboard } from './remote-dashboard.ts';
import type { MeshHead } from './mesh-head.ts';
import type { TubStore } from './store.ts';
import { FleetConnect } from './fleet-connect.ts';
import { DirectFleet } from './fleet-direct.ts';
import { FleetRouting, healthyEnrollment } from './fleet-routing.ts';
import { uuid, origin, isRole, requireFleet, type Candidate, type Offer } from './fleet-data.ts';

type Options = {
  dir: string;
  store: Pick<TubStore, 'dashboardAddress' | 'followMesh' | 'fleetLinkUsable' | 'usesFleetMesh' | 'waitForFleet' | 'setFleetSource' | 'meshOn' | 'fleetApps' | 'fleetAddress'>;
  settings: InstanceSettings;
  remote?: Pick<RemoteDashboard, 'fleetCredentials'>;
  mesh?: Pick<MeshHead, 'status' | 'fleetCode'>;
  edge?: Edge;
  privateAddress?: string;
  // Whether this machine is expected to stay on. A laptop is not.
  steady?(): boolean;
};

export class FleetLeader {
  private opts: Options;
  readonly direct: DirectFleet;
  readonly connect: FleetConnect;
  readonly proxy?: FleetProxy;
  private routing: FleetRouting;
  private fallback?: NodeJS.Timeout;
  private cached?: { until: number; value: Offer };
  private role?: string;
  private active = false;

  constructor(opts: Options) {
    this.opts = opts;
    const common = {
      dir: opts.dir,
      offer: () => this.offer(),
      proxy: async (member: string, name: string, server: string) => {
        requireFleet(this.proxy && opts.settings.role === 'leader', 'Check the leader’s web proxy.', 409);
        return this.proxy.host.issue(member, name, server);
      },
      enroll: async (name: string, server: string) => {
        requireFleet(opts.settings.role === 'leader' && opts.mesh && (await this.offer()).mesh === server,
          'This leader is not serving Mesh.', 409);
        return opts.mesh.fleetCode(name, server);
      },
    };
    this.direct = new DirectFleet({
      ...common, settings: opts.settings,
      address: () => {
        const dash = opts.store.dashboardAddress();
        return opts.privateAddress ?? (dash.state === 'reserved' && dash.host ? 'https://' + dash.host : undefined);
      },
      route: (leaders, self) => {
        if (!this.direct.joined) {
          opts.store.setFleetSource(this.role ? 'connect' : undefined);
          if (!this.role) void this.routing.reset();
        } else {
          opts.store.setFleetSource('direct');
          this.choose(leaders, self);
        }
      },
    });
    this.connect = new FleetConnect({
      ...common, auto: () => ({ steady: opts.steady?.() ?? true }), credentials: async () => this.direct.joined ? undefined : opts.remote?.fleetCredentials(),
      route: (leaders, self) => { if (!this.direct.joined) this.choose(leaders, self); },
    });
    if (opts.edge) this.proxy = new FleetProxy({
      dir: opts.dir, store: opts.store, edge: opts.edge,
      address: () => {
        if (opts.settings.role !== 'leader') return;
        const head = opts.settings.meshHead;
        return this.direct.status().address || (head?.kind === 'own' ? head.publicUrl : undefined);
      },
      membership: () => this.direct.joined
        ? { member: opts.settings.uuid, group: 'direct/' + this.direct.group }
        : this.connect.account && this.connect.id ? { member: this.connect.id, group: 'account/' + this.connect.account } : undefined,
      authorized: async id => uuid.test(id) ? this.direct.authorized(id) : this.connect.authorized(id),
      authorize: (route, name) => (this.direct.joined ? this.direct : this.connect).proxy(route.id, route.server, name),
      failed: target => this.routing.failed('proxy', target),
    });
    this.routing = new FleetRouting({
      enabled: service => service === 'mesh' ? !!opts.settings.role && !!opts.mesh : !!this.proxy,
      usable: target => opts.store.fleetLinkUsable(target.server),
      apply: async ({ mesh, proxy }) => {
        this.proxy?.follow(proxy);
        const source = this.direct.joined ? this.direct : this.connect;
        const failed = () => { if (mesh) this.routing.failed('mesh', mesh); };
        // A staged gateway handover can take a minute. Let the next health
        // check invalidate a withdrawn route while that handover is pending.
        void opts.store.followMesh(mesh ? { ...mesh, failed,
          code: name => healthyEnrollment(mesh, () => source.enroll(mesh.id, mesh.server, name), failed) } : undefined).catch(failed);
      },
    });
  }
  private choose(leaders: Candidate[], self?: string) {
    clearTimeout(this.fallback);
    void this.routing.update(leaders, self);
  }
  private async offer(): Promise<Offer> {
    const { settings, mesh } = this.opts;
    if (settings.role !== 'leader') return {};
    const result: Offer = {};
    if (settings.meshHead?.kind === 'own' && !settings.meshHead.paused && mesh) {
      const status = await mesh.status().catch(() => undefined);
      if (status?.ready && status.agent === 'running' && status.settings?.publicUrl && !status.error) {
        try { result.mesh = origin(status.settings.publicUrl); } catch { /* Local-only head. */ }
      }
    }
    if (this.proxy) result.proxy = await this.proxy.offer().catch(() => undefined);
    this.cached = { until: Date.now() + 5000, value: result };
    return result;
  }
  async health() {
    const current = this.opts.settings.role === 'leader' && this.cached && this.cached.until > Date.now()
      ? this.cached.value : await this.offer();
    return { version: 1, mesh: !!current.mesh, proxy: !!current.proxy };
  }
  async init() {
    await this.direct.init();
    await this.proxy?.init();
    const approval = await this.opts.remote?.fleetCredentials();
    this.role = approval?.role;
    this.opts.store.setFleetSource(this.direct.joined ? 'direct' : this.role ? 'connect' : undefined);
    if (this.direct.joined || approval) {
      this.opts.store.waitForFleet();
      this.fallback = setTimeout(() => void this.routing.refresh(), 15000).unref();
    }
    this.active = true;
    this.direct.start();
    this.connect.start();
    this.routing.start();
  }
  close() {
    this.active = false;
    clearTimeout(this.fallback);
    this.routing.stop();
    void this.proxy?.close().catch(() => {});
    this.direct.close();
    this.connect.close();
  }
  /** A machine that stays on can lead and host shared services. A laptop follows.
   * Shebang Connect elects one leader among them, so a second server is a backup. */
  pickRole(): FleetRole | undefined {
    const { settings, steady } = this.opts;
    if (settings.role) return settings.role;
    // A role lets Mesh follow the fleet's leaders. Never move tubs that are
    // already on an older account's Mesh, which would change their addresses.
    if (settings.mesh && (!settings.meshHead || settings.meshHead.kind === 'shebang')) return;
    return steady?.() ?? true ? 'leader' : 'node';
  }
  allowConnect(role?: string) {
    requireFleet(role !== 'node' || !this.direct.hasPeers, 'Disconnect devices from this leader first.', 409);
    requireFleet(!this.direct.joined, 'Disconnect the direct leader before joining another fleet.', 409);
  }
  async changed() {
    if (!this.active) return;
    this.cached = undefined;
    const approval = await this.opts.remote?.fleetCredentials();
    this.opts.store.setFleetSource(this.direct.joined ? 'direct' : approval?.role ? 'connect' : undefined);
    if (this.role && !approval?.role && !this.direct.joined) await this.routing.reset();
    this.role = approval?.role;
    await this.connect.tick();
    await this.proxy?.host.tick();
  }
  async status() {
    const own = await this.health();
    const direct = this.direct.status();
    const leader = this.direct.joined ? direct.active : this.connect.leaders[0];
    const { settings, store } = this.opts;
    const mesh = this.routing.routes.mesh;
    const source = direct.joined ? 'direct' : this.role ? 'connect' : 'local';
    const leading = source === 'connect' ? this.connect.leading : source === 'local' && settings.role === 'leader';
    return {
      role: settings.role, source, leading, offered: { mesh: own.mesh, proxy: own.proxy },
      online: source === 'direct' ? direct.online : source === 'connect' ? this.connect.connected : true,
      active: leader?.name ?? (settings.role === 'leader' && source === 'local' ? settings.name : undefined),
      mesh: store.meshOn && store.usesFleetMesh ? mesh?.name : undefined,
      proxy: this.routing.routes.proxy?.name, web: await this.proxy?.status(), direct,
    };
  }
  async preferences(input?: Record<string, unknown>) {
    const group = this.direct.group;
    requireFleet(group && (!this.role || this.direct.hasPeers), 'Choose a direct fleet first.', 409);
    if (!input) return { group, ...this.direct.preferences() };
    requireFleet(input.group === group, 'The fleet changed. Check the selected leader.', 409);
    return { group, ...await this.direct.update(input.defaults, group) };
  }
  async change(input: Record<string, unknown>) {
    const { action, role } = input;
    const { settings, remote } = this.opts;
    switch (action) {
      case 'publish':
        requireFleet(this.proxy && input.confirm === true, 'Confirm this public address.');
        await this.proxy.change(input.name, input.enabled);
        return this.status();
      case 'role':
        requireFleet(isRole(role), 'Choose Tub leader or Node.');
        requireFleet(!this.direct.joined && !await remote?.fleetCredentials(),
          'Approve the role on your connected fleet first.', 409);
        requireFleet(!this.direct.hasPeers || role === 'leader', 'Disconnect devices from this leader first.', 409);
        if (role === 'node') await this.direct.clear();
        await settings.setRole(role);
        break;
      case 'invite':
        // Inviting a device is what makes this machine its leader.
        if (settings.role !== 'leader' && !this.direct.joined && !await remote?.fleetCredentials()) await settings.setRole('leader');
        return this.direct.invite(input.address, input.standby === true);
      case 'join':
        requireFleet(!await remote?.fleetCredentials(), 'Disconnect from the existing fleet before joining a direct leader.', 409);
        await this.direct.join(input.invitation, role);
        this.opts.store.setFleetSource('direct');
        break;
      case 'leave':
        requireFleet(this.direct.joined && input.confirm === true, 'Confirm disconnection from your leader.');
        await this.direct.clear();
        await settings.setRole('node');
        break;
      case 'remove':
        requireFleet(input.confirm === true, 'Confirm removal from this leader.');
        await this.direct.remove(input.id);
        break;
      case 'standby':
        await this.direct.standbyAddress(input.address);
        await this.direct.tick();
        break;
      case 'defaults':
        requireFleet(!this.role && (this.direct.joined || settings.role === 'leader'), 'Use your linked account for synced preferences.');
        if (!Object.hasOwn(input, 'defaults')) return this.direct.preferences();
        return this.direct.update(input.defaults);
      case 'resolve':
        requireFleet(typeof input.keepLocal === 'boolean');
        await this.direct.resolveConflict(input.keepLocal);
        await this.direct.tick();
        break;
      default:
        requireFleet(false, 'Choose a fleet action.');
    }
    await this.changed();
    return this.status();
  }
}
