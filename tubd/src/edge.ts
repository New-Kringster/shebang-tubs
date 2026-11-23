// Public addresses through Cloudflare Tunnel.
//
// The owner connects Cloudflare once: either "Connect Cloudflare" (an OAuth
// sign-in, then picking one of their domains) or a domain and an API token
// they made by hand. tubd then
// creates one tunnel for the instance and runs cloudflared in a container on
// a Docker network of its own (tubd-<id>-edge). A tub that gets a public
// address joins that network under the alias tub-<name>, gains one tunnel
// route (https://<label>.<domain> -> http://tub-<name>:<port>) and one proxied
// CNAME to the tunnel. No port forward, reverse proxy or fixed IP is needed.
//
// tubd only touches DNS records it created: each one carries the comment
// shebang-tub:<tub> and points at this instance's tunnel. A name that already
// has any other record is refused.
import { randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Cloudflare, CloudflareError, type IngressRule, type Zone } from './cloudflare.ts';
import type { CloudflareConnect, Grant } from './cloudflare-connect.ts';
import { CloudflareLogin, type OriginCert } from './cloudflare-login.ts';
import { TubError } from './errors.ts';
import { run } from './run.ts';

export const CLOUDFLARED_IMAGE = 'cloudflare/cloudflared:2026.11.0';
/** One DNS label: what goes before the domain. */
export const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Labels refused on every instance; TUBD_RESERVED_NAMES replaces this list. */
export const DEFAULT_RESERVED = ['www', 'mail', 'api', 'auth', 'dash', 'docs', 'admin', 'status'];

export const recordComment = (tub: string) => `shebang-tub:${tub}`;
export const tubAlias = (tub: string) => `tub-${tub}`;

export interface Route {
  tub: string;
  hostname: string;
  /** The container port of the tub's public service. */
  port: number;
  /** Where the tunnel sends it, when not the tub's alias (the dashboard). */
  service?: string;
}

/** The dashboard's alias on the edge network, and the tub name its DNS record carries (no tub can have it). */
export const DASHBOARD_ALIAS = 'tubd-dashboard';
export const DASHBOARD_TUB = '_dashboard';

/** The tunnel's routes, in a stable order, ending with the catch-all Cloudflare requires. */
export function ingressRules(routes: readonly Route[]): IngressRule[] {
  return [
    ...[...routes]
      .sort((a, b) => a.hostname.localeCompare(b.hostname))
      .map((r) => ({ hostname: r.hostname, service: r.service ?? `http://${tubAlias(r.tub)}:${r.port}` })),
    { service: 'http_status:404' },
  ];
}

interface TunnelConfig {
  /** An API token the owner made by hand, or */
  token?: string;
  /** the grant from an OAuth sign-in, refreshed as it expires; */
  grant?: Grant;
  /** true when `token` came from Connect Cloudflare (Cloudflare made it at the owner's login). */
  login?: boolean;
  zone: Zone;
  tunnelId: string;
  tunnelName: string;
  tunnelToken: string;
}

export interface TunnelStatus {
  enabled: boolean;
  /** Whether this instance offers Connect Cloudflare (an OAuth client is configured). */
  connect: boolean;
  /** How it was connected: Connect Cloudflare, an OAuth sign-in, or a hand-made API token. */
  via?: 'login' | 'sign-in' | 'token';
  /** Connect Cloudflare in progress: the link to open, or why it failed. */
  login?: LoginState;
  /** Domains from a finished Cloudflare sign-in, waiting for the owner to pick one. */
  zones?: string[];
  domain?: string;
  tunnelName?: string;
  /** Cloudflare's view of the tunnel: healthy, degraded, down or inactive. */
  status?: string;
  connections?: number;
  /** The cloudflared container: running, exited, missing, ... */
  connector?: string;
  /** Why the status could not be read, if it couldn't. */
  error?: string;
}

export interface LoginState {
  /** waiting for the owner to authorize; setting up the tunnel; failed. */
  state: 'waiting' | 'setting-up' | 'failed';
  url?: string;
  error?: string;
}

/** How long a Connect Cloudflare link stays good. */
const LOGIN_MS = 15 * 60_000;

export type Docker = (args: string[], env?: Record<string, string>) => Promise<string>;

export interface EdgeOptions {
  reserved?: readonly string[];
  cloudflare?: (token: string) => Cloudflare;
  /** OAuth sign-in (needs a registered client); without it, not offered. */
  connect?: CloudflareConnect;
  /** Connect Cloudflare, cloudflared's login. */
  login?: CloudflareLogin;
  /**
   * Also publish the dashboard at <label>.<domain>: tubd's own container
   * joins the edge network. Off unless set.
   */
  dashboard?: { label: string; container: string; port: number };
  docker?: Docker;
  image?: string;
}

export class Edge {
  private readonly file: string;
  private readonly idFile: string;
  private readonly reserved: Set<string>;
  private readonly cloudflare: (token: string) => Cloudflare;
  private readonly connect?: CloudflareConnect;
  private readonly cfLogin: CloudflareLogin;
  private readonly dashboard?: { label: string; container: string; port: number };
  private connectorIp?: string;
  private loginState?: LoginState;
  private readonly docker: Docker;
  private readonly image: string;
  private cfg?: TunnelConfig;
  private id = '';
  /** A finished Cloudflare sign-in waiting for the owner to pick a domain. */
  private signedIn?: { grant: Grant; zones: string[] };
  private refreshing?: Promise<void>;

  constructor(stateDir: string, opts: EdgeOptions = {}) {
    this.file = path.join(stateDir, 'tunnel.json');
    this.idFile = path.join(stateDir, 'instance-id');
    this.reserved = new Set(opts.reserved ?? DEFAULT_RESERVED);
    this.cloudflare = opts.cloudflare ?? ((t) => new Cloudflare(t));
    this.connect = opts.connect;
    this.cfLogin = opts.login ?? new CloudflareLogin();
    this.dashboard = opts.dashboard;
    if (this.dashboard) this.reserved.add(this.dashboard.label);
    this.docker = opts.docker ?? ((args, env) => run('docker', args, { env }));
    this.image = opts.image ?? CLOUDFLARED_IMAGE;
  }

  /** Loads the saved tunnel, if any, and makes sure its connector is running. */
  async init(): Promise<void> {
    this.id = (await readFile(this.idFile, 'utf8').catch(() => '')).trim();
    if (!/^[a-f0-9]{6}$/.test(this.id)) {
      this.id = randomBytes(3).toString('hex');
      await writeFile(this.idFile, this.id + '\n');
    }
    const text = await readFile(this.file, 'utf8').catch(() => '');
    this.cfg = text ? (JSON.parse(text) as TunnelConfig) : undefined;
    if (this.cfg) {
      await this.ensureConnector().catch((err: Error) => console.error(`tunnel connector did not start: ${err.message}`));
    }
  }

  /** This instance's id: six hex digits, in container, network and tunnel names. */
  get instanceId(): string {
    return this.id;
  }
  get enabled(): boolean {
    return this.cfg !== undefined;
  }
  get domain(): string | undefined {
    return this.cfg?.zone.name;
  }
  /** The Docker network the connector and every public tub share. */
  get network(): string {
    return `tubd-${this.id}-edge`;
  }
  private get container(): string {
    return `tubd-${this.id}-tunnel`;
  }
  private get target(): string {
    return `${this.config().tunnelId}.cfargotunnel.com`;
  }

  private config(): TunnelConfig {
    if (!this.cfg) throw new TubError(409, 'public addresses are off: set up Cloudflare Tunnel in Settings first');
    return this.cfg;
  }

  /** `<label>.<domain>`, after checking the label is allowed. */
  hostname(label: string): string {
    const cfg = this.config();
    if (!LABEL.test(label)) throw new TubError(400, `an address must be lowercase letters, digits and dashes (${LABEL})`);
    if (this.reserved.has(label)) throw new TubError(409, `${label}.${cfg.zone.name} is reserved`);
    return `${label}.${cfg.zone.name}`;
  }

  async status(): Promise<TunnelStatus> {
    const cfg = this.cfg;
    const connect = this.connect !== undefined;
    if (!cfg) return { enabled: false, connect, zones: this.signedIn?.zones, login: this.loginState && { ...this.loginState } };
    const via = cfg.grant ? 'sign-in' : cfg.login ? 'login' : 'token';
    const out: TunnelStatus = { enabled: true, connect, via, domain: cfg.zone.name, tunnelName: cfg.tunnelName };
    out.connector = await this.docker(['inspect', '-f', '{{.State.Status}}', this.container])
      .then((s) => s.trim())
      .catch(() => 'missing');
    try {
      const t = await (await this.client()).tunnel(cfg.zone.accountId, cfg.tunnelId);
      out.status = t.status;
      out.connections = t.connections;
    } catch (err) {
      out.error = (err as Error).message;
    }
    return out;
  }

  /** The Cloudflare consent URL for Connect Cloudflare. */
  connectUrl(returnTo: string): string {
    if (!this.connect) throw new TubError(409, 'Connect Cloudflare is not set up on this instance; use an API token');
    if (this.cfg) throw new TubError(409, `public addresses are already on for ${this.cfg.zone.name}; turn them off first`);
    return this.connect.start(returnTo);
  }

  /** Finishes the Cloudflare sign-in and lists the domains it can use. */
  async connectFinish(code: string, state: string): Promise<{ zones: string[] }> {
    if (!this.connect) throw new TubError(409, 'Connect Cloudflare is not set up on this instance');
    const grant = await this.connect.finish(code, state);
    const zones = await this.cloudflare(grant.accessToken).zones();
    if (this.signedIn) await this.connect.revoke(this.signedIn.grant.refreshToken);
    this.signedIn = { grant, zones };
    return { zones };
  }

  /**
   * Checks access to the domain's zone, creates the instance's tunnel (or
   * adopts the one an earlier setup left), and starts the connector. Uses
   * `token` if given, otherwise the pending Cloudflare sign-in.
   */
  async enable(domain: string, token?: string): Promise<TunnelStatus> {
    if (this.cfg) throw new TubError(409, `public addresses are already on for ${this.cfg.zone.name}; turn them off first`);
    domain = domain.trim().toLowerCase().replace(/\.$/, '');
    token = token?.trim();
    if (!DOMAIN.test(domain)) throw new TubError(400, 'enter a domain such as example.com');
    let grant: Grant | undefined;
    if (!token) {
      if (!this.signedIn) throw new TubError(400, 'enter a Cloudflare API token, or connect Cloudflare first');
      grant = await this.fresh(this.signedIn.grant);
      this.signedIn = undefined;
    }
    const cf = this.cloudflare(grant?.accessToken ?? token!);
    try {
      return await this.setUp(cf, await cf.zone(domain), grant ? { grant } : { token });
    } catch (err) {
      if (err instanceof CloudflareError && [400, 401, 403, 404].includes(err.status)) {
        if (grant) {
          await this.connect?.revoke(grant.refreshToken);
          throw new TubError(400, `${err.message}. Connect Cloudflare again and allow access to ${domain}.`);
        }
        throw new TubError(400, `${err.message}. The token needs Zone > Zone > Read and Zone > DNS > Edit on ${domain}, and Account > Cloudflare Tunnel > Edit.`);
      }
      throw err;
    }
  }

  /**
   * Starts Connect Cloudflare: the link the owner opens to pick a domain and
   * authorize, and a promise of what Cloudflare hands back (undefined if the
   * link expires or a newer one replaces it). Pass the result to
   * enableLogin().
   */
  login(): { url: string; done: Promise<OriginCert | undefined> } {
    if (this.cfg) throw new TubError(409, `public addresses are already on for ${this.cfg.zone.name}; turn them off first`);
    const { url, key } = this.cfLogin.start();
    const mine: LoginState = { state: 'waiting', url };
    this.loginState = mine;
    const done = this.cfLogin.collect(key, Date.now() + LOGIN_MS, () => this.loginState !== mine).then((cert) => {
      if (this.loginState !== mine) return undefined;
      if (!cert) this.loginState = { state: 'failed', error: 'the Cloudflare link expired; start again' };
      else mine.state = 'setting-up';
      return cert;
    });
    return { url, done };
  }

  /** Turns public addresses on with what Connect Cloudflare collected. */
  async enableLogin(cert: OriginCert): Promise<TunnelStatus> {
    try {
      if (this.cfg) throw new TubError(409, `public addresses are already on for ${this.cfg.zone.name}`);
      const cf = this.cloudflare(cert.apiToken);
      const name = await cf.zoneName(cert.zoneId);
      const st = await this.setUp(cf, { id: cert.zoneId, name, accountId: cert.accountId }, { token: cert.apiToken, login: true });
      this.loginState = undefined;
      return st;
    } catch (err) {
      const why = err instanceof CloudflareError ? `${err.message} (the access Cloudflare's login gave tubd is not enough; use an API token instead)` : (err as Error).message;
      this.loginState = { state: 'failed', error: why };
      throw err;
    }
  }

  /** Marks Connect Cloudflare failed, for errors outside enableLogin. */
  loginFailed(err: Error): void {
    if (this.loginState?.state !== 'failed') this.loginState = { state: 'failed', error: err.message };
  }

  /**
   * Creates the instance's tunnel (or adopts the one an interrupted setup
   * left) in the zone's account, proves DNS access, and starts the connector.
   */
  private async setUp(cf: Cloudflare, zone: Zone, cred: Pick<TunnelConfig, 'token' | 'grant' | 'login'>): Promise<TunnelStatus> {
    const tunnelName = `tubd-${this.id}`;
    await cf.records(zone.id, zone.name); // proves DNS access before anything is created
    const tunnel = (await cf.findTunnel(zone.accountId, tunnelName)) ?? (await cf.createTunnel(zone.accountId, tunnelName));
    await cf.setIngress(zone.accountId, tunnel.id, ingressRules([]));
    await this.save({ ...cred, zone, tunnelId: tunnel.id, tunnelName, tunnelToken: tunnel.token });
    await this.ensureConnector();
    return this.status();
  }

  /**
   * Stops the connector, deletes the tunnel and forgets the token. The caller
   * removes every tub's route and record first.
   */
  async disable(): Promise<void> {
    const cfg = this.config();
    await this.docker(['rm', '-f', this.container]).catch(() => undefined);
    this.connectorIp = undefined;
    try {
      await (await this.client()).deleteTunnel(cfg.zone.accountId, cfg.tunnelId);
    } catch (err) {
      // Already deleted in Cloudflare's dashboard: nothing left to do there.
      if (!(err instanceof CloudflareError && err.status === 404)) throw err;
    }
    if (this.cfg?.grant) await this.connect?.revoke(this.cfg.grant.refreshToken);
    await rm(this.file, { force: true });
    this.cfg = undefined;
  }

  /** Removes the edge network once no tub uses it. */
  async removeNetwork(): Promise<void> {
    await this.docker(['network', 'rm', this.network]).catch(() => undefined);
  }

  async ensureNetwork(): Promise<void> {
    try {
      await this.docker(['network', 'inspect', this.network]);
    } catch {
      await this.docker(['network', 'create', '--label', `tubd.instance=${this.id}`, this.network]);
    }
  }

  /** Starts cloudflared, replacing a container that runs another image. */
  async ensureConnector(): Promise<void> {
    const cfg = this.config();
    await this.ensureNetwork();
    const found = await this.docker(['inspect', '-f', '{{.State.Running}} {{.Config.Image}}', this.container]).catch(() => '');
    const [running, image] = found.trim().split(' ');
    if (found && image === this.image) {
      if (running !== 'true') await this.docker(['start', this.container]);
      return;
    }
    if (found) await this.docker(['rm', '-f', this.container]);
    this.connectorIp = undefined;
    // The token goes in through the environment, not argv.
    await this.docker(
      [
        'run', '-d', '--name', this.container, '--restart', 'unless-stopped',
        '--network', this.network, '--label', `tubd.instance=${this.id}`,
        '-e', 'TUNNEL_TOKEN', this.image, 'tunnel', '--no-autoupdate', 'run',
      ],
      { TUNNEL_TOKEN: cfg.tunnelToken },
    );
  }

  /** Replaces the tunnel's routes with these (and the dashboard's, if it is published). */
  async setRoutes(routes: readonly Route[]): Promise<void> {
    const cfg = this.config();
    const all = this.dashboardHost ? [...routes, this.dashboardRoute()] : routes;
    await (await this.client()).setIngress(cfg.zone.accountId, cfg.tunnelId, ingressRules(all));
  }

  /** https://<label>.<domain> for the dashboard, when it is published and the tunnel is on. */
  get dashboardHost(): string | undefined {
    return this.dashboard && this.cfg ? `${this.dashboard.label}.${this.cfg.zone.name}` : undefined;
  }

  private dashboardRoute(): Route {
    return { tub: DASHBOARD_TUB, hostname: this.dashboardHost!, port: this.dashboard!.port, service: `http://${DASHBOARD_ALIAS}:${this.dashboard!.port}` };
  }

  /** Puts tubd's own container on the edge network and gives the dashboard its DNS record. The caller sets the routes. */
  async publishDashboard(): Promise<void> {
    const host = this.dashboardHost;
    if (!host) return;
    await this.ensureNetwork();
    const on = await this.docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', this.dashboard!.container]).catch(() => '{}');
    if (!(this.network in (JSON.parse(on || '{}') as object))) {
      await this.docker(['network', 'connect', '--alias', DASHBOARD_ALIAS, this.network, this.dashboard!.container]);
    }
    await this.addRecord(DASHBOARD_TUB, host);
  }

  /** Deletes the dashboard's record and takes tubd off the edge network. */
  async unpublishDashboard(): Promise<void> {
    const host = this.dashboardHost;
    if (!host) return;
    await this.removeRecord(DASHBOARD_TUB, host);
    await this.docker(['network', 'disconnect', this.network, this.dashboard!.container]).catch(() => undefined);
  }

  /**
   * The cloudflared container's address on the edge network: requests from
   * it carry the visitor's address in CF-Connecting-IP. Nobody else's do.
   */
  async connectorAddress(): Promise<string | undefined> {
    if (!this.cfg) return undefined;
    this.connectorIp ??= (
      await this.docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${this.network}").IPAddress}}`, this.container]).catch(() => '')
    ).trim() || undefined;
    return this.connectorIp;
  }

  /** Refuses a hostname that has any DNS record tubd did not make for this tub. */
  async checkFree(tub: string, hostname: string): Promise<void> {
    const cfg = this.config();
    const recs = await (await this.client()).records(cfg.zone.id, hostname);
    if (recs.some((r) => !this.ours(tub, r))) {
      throw new TubError(409, `${hostname} already has a DNS record that tubd did not create`);
    }
  }

  /** Points the hostname at the tunnel. Does nothing if tubd already did. */
  async addRecord(tub: string, hostname: string): Promise<void> {
    const cfg = this.config();
    const cf = await this.client();
    const recs = await cf.records(cfg.zone.id, hostname);
    if (recs.some((r) => !this.ours(tub, r))) {
      throw new TubError(409, `${hostname} already has a DNS record that tubd did not create`);
    }
    if (recs.length) return;
    await cf.createRecord(cfg.zone.id, { type: 'CNAME', name: hostname, content: this.target, proxied: true, comment: recordComment(tub) });
  }

  /** Deletes the records tubd made for this tub at this hostname, and nothing else. */
  async removeRecord(tub: string, hostname: string): Promise<void> {
    const cfg = this.config();
    const cf = await this.client();
    for (const r of await cf.records(cfg.zone.id, hostname)) {
      if (this.ours(tub, r)) await cf.deleteRecord(cfg.zone.id, r.id);
    }
  }

  /**
   * A Cloudflare client with a working credential. A sign-in's access token
   * is refreshed when it expires within a minute. Refresh tokens rotate and
   * Cloudflare treats a reused one as stolen, so one refresh (and its save)
   * runs at a time and every caller waits for it.
   */
  private async client(): Promise<Cloudflare> {
    const cfg = this.config();
    if (!cfg.grant) return this.cloudflare(cfg.token ?? '');
    if (cfg.grant.expiresAt - Date.now() <= 60_000) {
      this.refreshing ??= (async () => {
        const grant = await this.fresh(cfg.grant!);
        if (this.cfg === cfg) await this.save({ ...cfg, grant });
      })().finally(() => (this.refreshing = undefined));
      await this.refreshing;
    }
    return this.cloudflare(this.config().grant!.accessToken);
  }

  /** The grant, refreshed if it expires within a minute. */
  private async fresh(grant: Grant): Promise<Grant> {
    if (grant.expiresAt - Date.now() > 60_000) return grant;
    if (!this.connect) throw new TubError(409, 'this tunnel was connected with a Cloudflare sign-in, which this instance is no longer set up for');
    return this.connect.refresh(grant.refreshToken);
  }

  private async save(cfg: TunnelConfig): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.cfg = cfg;
  }

  private ours(tub: string, r: { type: string; content: string; comment?: string }): boolean {
    return r.type === 'CNAME' && r.content === this.target && r.comment === recordComment(tub);
  }
}
