import { webPort } from './relay/share-policy.ts';
// Public addresses through Cloudflare Tunnel.
//
// The owner connects Cloudflare: either "Connect Cloudflare" (an OAuth
// sign-in, then picking one of their domains) or a domain and an API token
// they made by hand. tubd then creates a tunnel for that domain and runs
// cloudflared in a container on the instance's Docker network
// (tubd-<id>-edge). More domains can be connected, each with a tunnel and
// connector of its own on the same network; the first is the main one. A tub that gets a public
// address joins that network under the alias tub-<name>, gains one tunnel
// route (https://<label>.<domain> -> http://tub-<name>:<port>) and one proxied
// CNAME to the tunnel. No port forward, reverse proxy or fixed IP is needed.
//
// With traffic analytics on (src/modules/analytics/), the routes go to tubd's own
// Caddy (tubd-<id>-caddy, on the same network) instead, which passes them to
// the tubs and logs every request. If Caddy can't start, they go to the tubs
// straight, as before.
//
// tubd only touches DNS records it created: each one carries the comment
// shebang-tub:<tub> and points at this instance's tunnel. A name that already
// has any other record is refused.
import type { Holds } from './parts/hold.ts';
import { relaySwitches, withoutPorts } from './relay/switches.ts';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Cloudflare, CloudflareError, type DnsRecord, type IngressRule, type Zone } from './cloudflare.ts';
import type { CloudflareConnect, Grant } from './cloudflare-connect.ts';
import { CloudflareLogin, type OriginCert } from './cloudflare-login.ts';
import { TubError } from './errors.ts';
import { run, unlessMissing } from './run.ts';
import { applyCaddy, applyNpm, applyTraefik, CADDY_IMAGE, checkProxy, edgeCaddyConfig, FRONT_PORT, proxyTag, publicConfig, snippet, type Fetch, type FrontRules, type ProxyConfig, type ProxyInput, type ProxyRoute } from './proxies.ts';
import type { RelayApi } from './shebang-services.ts';
import { connectNetwork } from './docker-net.ts';

export const CLOUDFLARED_IMAGE = 'cloudflare/cloudflared:2026.11.0';
/** tubs.dev's connector since shebang services 0.2.0: frpc, logged in to frps on shebang-sg1. */
export const FRPC_IMAGE = 'fatedier/frpc:v0.72.0';
/** One DNS label: what goes before the domain. */
export const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Labels refused on every instance; TUBD_RESERVED_NAMES replaces this list. */
export const DEFAULT_RESERVED = ['www', 'mail', 'api', 'auth', 'dash', 'docs', 'admin', 'status'];
/** The domain shebang services lends to instances without one of their own. */
export const RELAY_DOMAIN = 'tubs.dev';
/** The key (and container suffix) of the tubs.dev tunnel. */
const RELAY_KEY = 'tubsdev';

export const recordComment = (tub: string) => `shebang-tub:${tub}`;
export const tubAlias = (tub: string) => `tub-${tub}`;

export interface Route {
  tub: string;
  hostname: string;
  /** The container port of the tub's public service. */
  port: number;
  /** Where the tunnel sends it, when not the tub's alias (the dashboard). */
  service?: string;
  /** Path prefixes under the hostname that go elsewhere (/_shebang/ to tubd). */
  paths?: { path: string; service: string }[];
  /** The host port the service publishes: what a reverse proxy reaching through the host's ports uses. */
  hostPort?: number;
  /** A password or a maintenance page: the route then goes through tubd's Caddy, analytics or not. */
  rules?: FrontRules;
}

/** What every tub address sends to tubd itself: web analytics' script and beacons (src/visits.ts). */
export const SHEBANG_PATH = '/_shebang/';

const serviceOf = (r: Route): string => r.service ?? `http://${tubAlias(r.tub)}:${r.port}`;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The dashboard's alias on the edge network, and the tub name its DNS record carries (no tub can have it). */
export const DASHBOARD_ALIAS = 'tubd-dashboard';
export const DASHBOARD_TUB = '_dashboard';

/** The tunnel's routes, in a stable order, ending with the catch-all Cloudflare requires. A hostname's paths come before it. */
export function ingressRules(routes: readonly Route[]): IngressRule[] {
  return [
    ...[...routes]
      .sort((a, b) => a.hostname.localeCompare(b.hostname))
      .flatMap((r) => [
        ...(r.paths ?? []).map((x) => ({ hostname: r.hostname, path: `^${escapeRe(x.path)}`, service: x.service })),
        { hostname: r.hostname, service: serviceOf(r) },
      ]),
    { service: 'http_status:404' },
  ];
}

/** Docker gave no clear answer about a container, so it was left as it is. */
class LeftAlone extends TubError {
  /** It hasn't got the configuration it was looked at for. */
  readonly behind: boolean;
  constructor(name: string, cause: Error, behind: boolean) {
    super(502, `${name} was left as it is: ${cause.message}`);
    this.behind = behind;
  }
}

interface TunnelConfig {
  /** Which of the instance's tunnels: '' for the first (tubd-<id>), four hex digits for each one added after. */
  key?: string;
  /** An API token the owner made by hand, or */
  token?: string;
  /** the grant from an OAuth sign-in, refreshed as it expires; */
  grant?: Grant;
  /** true when `token` came from Connect Cloudflare (Cloudflare made it at the owner's login). */
  login?: boolean;
  /**
   * tubs.dev, through shebang services: the relay's name is the instance's,
   * the dashboard is <name>.tubs.dev and tubs are <label>-<name>.tubs.dev.
   * Its names and routes go through shebang services, and its connector is
   * frpc with the configuration services hands out (tunnelId is then only a
   * key, `relay-<name>`, and tunnelToken is empty).
   */
  relay?: { name: string };
  /** Switched off by the owner: its connector doesn't run, and nothing but the owner starts it again. */
  paused?: true;
  zone: Zone;
  tunnelId: string;
  tunnelName: string;
  tunnelToken: string;
}

/** One connected domain's tunnel, as the dashboard shows it. */
export interface TunnelSummary {
  domain: string;
  /** How it was connected: Connect Cloudflare, an OAuth sign-in, a hand-made API token, or Shebang services (tubs.dev). */
  via: 'login' | 'sign-in' | 'token' | 'relay';
  tunnelName: string;
  /** Switched off: nobody gets in through it, and it keeps its addresses. It has no status then. */
  paused?: true;
  /** Cloudflare's view of the tunnel: healthy, degraded, down or inactive. */
  status?: string;
  connections?: number;
  /** Where each connection goes: a Cloudflare data centre code such as sin07, and since when. */
  edges?: { colo: string; since?: string }[];
  /** The cloudflared container: running, exited, missing, ... */
  connector?: string;
  /** Why the status could not be read, if it couldn't. */
  error?: string;
}

/**
 * The instance's public addresses. The top-level fields describe the first
 * (main) tunnel, as they did when there could be only one; `tunnels` lists
 * every connected domain, main first.
 */
type FriendProxy={domain:string;peer:string;labels:string[];max:number;name:string;avatar?:string};
export interface TunnelStatus extends Partial<Omit<TunnelSummary, 'domain'>> {
  sharedProxy?:FriendProxy;
  enabled: boolean;
  /** Whether this instance offers Connect Cloudflare (an OAuth client is configured). */
  connect: boolean;
  /** Connect Cloudflare in progress: the link to open, or why it failed. */
  login?: LoginState;
  /** Domains from a finished Cloudflare sign-in, waiting for the owner to pick one. */
  zones?: string[];
  domain?: string;
  tunnels?: TunnelSummary[];
  /** Domains served through a reverse proxy instead of a tunnel (src/proxies.ts). */
  proxies?: ProxySummary[];
  /** The dashboard's own public address, set aside for it on the main domain. */
  dashboard?: string;
  /** tubd's Caddy in front of the tunnels' addresses, for traffic analytics (running, exited, missing, ...); absent when it is off. */
  front?: string;
}

/** A domain served through a reverse proxy, as the dashboard shows it: never its password. */
export type ProxySummary = ReturnType<typeof publicConfig> & {
  /** Direct: tubd's Caddy container (running, exited, missing, ...). */
  connector?: string;
};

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
  /** frpc's image, for the tubs.dev connector. */
  frpcImage?: string;
  /** The tubs.dev relay, while Shebang services are agreed to and the account connected. */
  relay?: () => RelayApi | undefined;
  /** Keep tubd on the edge network when the dashboard's own address goes (Mobile connect still needs it). */
  keepDashboard?: () => boolean;
  /**
   * Send /_shebang/ on every tub address to tubd (web analytics). tubd joins
   * the edge network for it while any tub is public; it needs `dashboard`.
   */
  shebangPaths?: () => boolean;
  /** Whether tubd's Caddy goes in front of the tunnels' addresses and logs their requests (traffic analytics). */
  front?: () => boolean;
  /** How long tubd's Caddy still serves an address that went back to its tub: the connectors learn of it a moment later. */
  leaveMs?: number;
  /** The machine's address as reverse proxies reach it through its ports (TUBD_HOST_ADDRESS). */
  hostAddress?: string;
  /** The host port tubd's own API is published on, for /_shebang/ through a proxy that reaches the host. */
  dashboardHostPort?: number;
  /** A small subnet for the edge network when tubd makes it (src/subnets.ts); absent, Docker picks one. */
  subnet?: () => Promise<string>;
  /** Caddy's image, for direct addresses. */
  caddyImage?: string;
  /** Keeps running connectors and Caddy on their image until the owner agrees to a newer one; without it they are replaced at once. */
  holds?: Holds;
  /** For the owner's proxies' APIs. */
  fetch?: Fetch;
  /** The CDN's address, on one of the owner's connected domains (TUBD_CDN_HOST); without it, cdn-<name> on the main one. */
  cdnHost?: string;
}

export class Edge {
  private readonly file: string;
  private readonly idFile: string;
  private readonly explicitWww: boolean;
  private readonly reserved: Set<string>;
  private readonly cloudflare: (token: string) => Cloudflare;
  private readonly connect?: CloudflareConnect;
  private readonly cfLogin: CloudflareLogin;
  private dashboard?: { label: string; container: string; port: number };
  private connectorIps = new Map<string, string>();
  private loginState?: LoginState;
  private readonly docker: Docker;
  private readonly image: string;
  private readonly frpcImage: string;
  /** Where frpc's configuration is written; frpc's container mounts this folder (a mounted file would keep its old contents after a rename). */
  private readonly frpcDir: string;
  private readonly relayApiOf: () => RelayApi | undefined;
  private readonly keepDashboard: () => boolean;
  private readonly shebangPaths: () => boolean;
  private readonly front: () => boolean;
  private readonly leaveMs: number;
  /** The routes last set, for changes to tubd's Caddy between them. */
  private lastRoutes: Route[] = [];
  /** The routes have been set since tubd started. */
  private routed = false;
  private fleet: ProxyRoute[] = [];
  private caddyWork: Promise<unknown> = Promise.resolve();
  /** Whether tubd's Caddy may be running: it is made, or was found at start. */
  private caddyUp = false;
  /** Whether the tunnels were last sent through tubd's Caddy. Undefined: not known since tubd started. */
  private through?: boolean;
  /** The tunnels (their connectors) that send addresses through it, or may. */
  private readonly fronted = new Set<string>();
  /** The addresses they send through it, or did until a moment ago: it serves them until those have moved. */
  private readonly atCaddy = new Set<string>();
  private leaving?: NodeJS.Timeout;
  /** Some tunnels were left on earlier routes, because Caddy couldn't be told of the new ones. */
  private routesDue = false;
  /** Containers Docker gave no clear answer about when last looked at. They count as in use (heldTraffic). */
  private readonly unclear = new Set<string>();
  /** The configuration and ports tubd's Caddy was last brought up with: the same again changes nothing. */
  private caddyApplied?: string;
  /** Every connected domain's tunnel; the first is the main one. */
  private cfgs: TunnelConfig[] = [];
  /** Domains served through reverse proxies. */
  private proxies: ProxyConfig[] = [];
  /** What each proxy was last given, so an unchanged one is not asked again (and a broken one does not block the others). */
  private proxyApplied = new Map<string, string>();
  private readonly hostAddress: string;
  private readonly dashboardHostPort?: number;
  private readonly subnet?: () => Promise<string>;
  private readonly caddyImage: string;
  private readonly holds?: Holds;
  private readonly caddyDir: string;
  private readonly traefikDir: string;
  private readonly fetchFn: Fetch;
  private readonly cdnChoice?: string;
  private readonly cdnFile: string;
  private id = '';
  /** A finished Cloudflare sign-in waiting for the owner to pick a domain. */
  private signedIn?: { grant: Grant; zones: string[] };
  private refreshing = new Map<string, Promise<void>>();

  constructor(stateDir: string, opts: EdgeOptions = {}) {
    this.file = path.join(stateDir, 'tunnel.json');
    this.idFile = path.join(stateDir, 'instance-id');
    this.cdnChoice = opts.cdnHost;
    this.cdnFile = path.join(stateDir, 'cdn-host');
    this.explicitWww = !opts.reserved || opts.reserved === DEFAULT_RESERVED;
    this.reserved = new Set(opts.reserved ?? DEFAULT_RESERVED);
    this.cloudflare = opts.cloudflare ?? ((t) => new Cloudflare(t));
    this.connect = opts.connect;
    this.cfLogin = opts.login ?? new CloudflareLogin();
    this.dashboard = opts.dashboard;
    if (this.dashboard) this.reserved.add(this.dashboard.label);
    this.docker = opts.docker ?? ((args, env) => run('docker', args, { env }));
    this.image = opts.image ?? CLOUDFLARED_IMAGE;
    this.frpcImage = opts.frpcImage ?? FRPC_IMAGE;
    this.frpcDir = path.join(stateDir, 'frpc');
    this.relayApiOf = opts.relay ?? (() => undefined);
    this.keepDashboard = opts.keepDashboard ?? (() => false);
    this.shebangPaths = opts.shebangPaths ?? (() => false);
    this.front = opts.front ?? (() => false);
    this.leaveMs = opts.leaveMs ?? 10_000;
    this.hostAddress = opts.hostAddress ?? 'localhost';
    this.dashboardHostPort = opts.dashboardHostPort;
    this.subnet = opts.subnet;
    this.caddyImage = opts.caddyImage ?? CADDY_IMAGE;
    this.holds = opts.holds;
    this.caddyDir = path.join(stateDir, 'caddy');
    this.traefikDir = path.join(stateDir, 'traefik');
    this.fetchFn = opts.fetch ?? fetch;
  }

  /** Loads the saved tunnels, if any, and makes sure their connectors run. */
  async init(): Promise<void> {
    this.id = (await readFile(this.idFile, 'utf8').catch(() => '')).trim();
    if (!/^[a-f0-9]{6}$/.test(this.id)) {
      this.id = randomBytes(3).toString('hex');
      await writeFile(this.idFile, this.id + '\n');
    }
    this.heldCdn = (await readFile(this.cdnFile, 'utf8').catch(() => '')).trim() || undefined;
    this.friendRecords=JSON.parse(await readFile(this.friendFile,'utf8').catch(()=>'{}'));
    const text = await readFile(this.file, 'utf8').catch(() => '');
    const saved = text ? (JSON.parse(text) as TunnelConfig | { tunnels: TunnelConfig[]; proxies?: ProxyConfig[] }) : undefined;
    // Before 0.20 the file held the one tunnel itself.
    this.cfgs = !saved ? [] : 'tunnels' in saved ? saved.tunnels : [{ ...saved, key: '' }];
    this.proxies = saved && 'tunnels' in saved ? (saved.proxies ?? []) : [];
    const bindings:string[]=JSON.parse(await readFile(path.join(path.dirname(this.file),'relay','shared-ports.json'),'utf8').catch(()=>'[]'));
    this.sharedHosts=bindings.filter(x=>x.startsWith('web:')).map(x=>x.slice(4)).sort();
    // tubd's Caddy as it was: the routes, set next, bring its configuration up to date.
    if (this.proxies.some((p) => p.kind === 'direct') || this.fronts()) {
      const [found, image] = await this.inspect(this.caddyName, '{{.State.Running}} {{.Config.Image}}').catch((err: Error) => {
        console.error(`tubd's Caddy: ${err.message}`);
        return ['unclear'];
      });
      if (found) this.caddyUp = true;
      else this.through = false;
      // Started on an older image, it would have to be held: the routes, set next, replace it instead.
      if (found === 'false' && (!this.holds || image === this.caddyImage)) await this.docker(['start', this.caddyName]).catch((err: Error) => console.error(`tubd's Caddy did not start: ${err.message}`));
      else if (!found && this.proxies.some((p) => p.kind === 'direct')) await this.startCaddy([]).catch((err: Error) => console.error(`direct addresses: Caddy did not start: ${err.message}`));
    }
    for (const cfg of this.cfgs) {
      await this.ensureConnector(cfg).catch((err: Error) => console.error(`tunnel connector for ${cfg.zone.name} did not start: ${err.message}`));
    }
  }

  /** This instance's id: six hex digits, in container, network and tunnel names. */
  get instanceId(): string {
    return this.id;
  }
  // Keep the binding to the original guest even if another head later
  // offers the same domain. Paused routes stay reserved, but have no pipe.
  private friendRecords:Record<string,{tub:string;peer:string}>={};
  private get friendFile(){return path.join(path.dirname(this.file),'friend-routes.json');}
  private async saveFriendRecords(next:typeof this.friendRecords){
    await writeFile(this.friendFile+'.tmp',JSON.stringify(next),{mode:0o600});
    await rename(this.friendFile+'.tmp',this.friendFile);
    this.friendRecords=next;
  }
  friendProvider?:{
    read:()=>Promise<FriendProxy|undefined>;
    change:(peer:string,domain:string,label:string,remove:boolean)=>Promise<void>;
    update:()=>Promise<void>;
  };
  private friend?:FriendProxy;
  async refreshFriend(){
    const provider=this.friendProvider;
    if(!provider){this.friend=undefined;return;}
    const proxy=await provider.read();
    // Sharing may have been turned off while the friend's side was asked.
    if(provider!==this.friendProvider)return;
    this.friend=proxy&&!this.domains.some(d=>d===proxy.domain||d.endsWith('.'+proxy.domain)||proxy.domain.endsWith('.'+d))?proxy:undefined;
  }
  private onFriend(host:string){return !!this.friend && host.slice(host.indexOf('.')+1)===this.friend.domain;}
  friendAssignments(){return this.friendRecords;}
  friendTargets(){
    return this.localRoutes.flatMap(r=>{
      const record=this.friendRecords[r.hostname];
      if(!record||record.tub!==r.tub||r.rules)return [];
      const url=new URL(serviceOf(r));
      if(url.protocol!=='http:'||!(/^tub-[a-z0-9-]+$/.test(url.hostname)||url.hostname==='tubd-'+this.id+'-sites'))return [];
      return [{hostname:r.hostname,peer:record.peer,tub:r.tub,host:url.hostname,port:Number(url.port||80)}];
    });
  }
  get enabled(): boolean {
    return this.cfgs.length > 0 || this.proxies.length > 0 || !!this.friend || Object.keys(this.friendRecords).length>0;
  }
  /** Whether a Cloudflare or tubs.dev tunnel is connected (the dashboard's own address needs one). */
  get tunnelled(): boolean {
    return this.cfgs.length > 0;
  }
  /** The main domain: the first tunnel's, else the first proxy's. */
  get domain(): string | undefined {
    return this.cfgs[0]?.zone.name ?? this.proxies[0]?.domain;
  }
  /** Every connected domain, tunnels first, the main one first. */
  get domains(): string[] {
    return [...this.cfgs.map((c) => c.zone.name), ...this.proxies.map((p) => p.domain)];
  }
  /** The instance's name on tubs.dev, when the relay is connected. */
  get relayName(): string | undefined {
    return this.cfgs.find((c) => c.relay)?.relay?.name;
  }

  /** Whether the relay can be used now (Shebang services agreed to and the account connected). */
  get relayOffered(): boolean {
    return this.relayApiOf() !== undefined;
  }
  // A shared address always terminates on this instance. Only owner-managed
  // zones with a path to the local Docker network can serve these routes.
  private sharedHosts:string[]=[];
  private localRoutes:Route[]=[];
  private routeQueue=Promise.resolve();
  get shareDomains(){
    return [...this.cfgs.filter(c=>!c.relay).map(c=>c.zone.name),
      ...this.proxies.filter(p=>p.reach==='network'&&!p.manual).map(p=>p.domain)];
  }
  private validateShared(host:string) {
    const domain=this.domainOf(host), label=host.split('.')[0]!;
    if(!domain||!this.shareDomains.includes(domain)||!LABEL.test(label)||this.reserved.has(label)||
       this.hostname(label,domain)!==host||this.cdnHost===host||host===this.dashboardHost||
       this.localRoutes.some(r=>r.hostname===host))
      throw new TubError(409,'Choose a free subdomain on a connected domain: '+host);
  }
  async setSharedHosts(hosts:string[]){
    const next=[...hosts].sort();
    if(JSON.stringify(next)===JSON.stringify(this.sharedHosts))return;
    for(const host of next)this.validateShared(host);
    const previous=this.sharedHosts;
    const added=next.filter(h=>!previous.includes(h));
    for(const host of added)await this.checkFree('_share',host);
    if(next.length)await this.ensureNetwork();
    this.sharedHosts=next;
    try {
      for(const host of added)await this.addRecord('_share',host);
      if(this.enabled)await this.enqueueRoutes();
      for(const host of previous)if(!next.includes(host))await this.removeRecord('_share',host);
    } catch(err){
      this.sharedHosts=previous;
      if(this.enabled)await this.enqueueRoutes().catch(()=>{});
      for(const host of added)await this.removeRecord('_share',host).catch(()=>{});
      throw err;
    }
  }
  shareTargets() {
    return this.lastRoutes.filter(r=>r.tub!==DASHBOARD_TUB && !r.service && !r.rules)
      .map(r=>({tub:r.tub,port:r.port}));
  }
  portTargets() {
    return [...new Set(this.lastRoutes.filter(r => r.tub !== DASHBOARD_TUB && !r.service && !r.rules).map(r => r.tub))];
  }

  async reloadRelay() {
    const cfg = this.cfgs.find(c => c.relay);
    if (!cfg) throw new TubError(409, 'The tubs.dev relay disconnected.');
    await this.ensureFrpc(cfg, true);
  }

  private relayApi(): RelayApi {
    const api = this.relayApiOf();
    if (!api) throw new TubError(409, `${RELAY_DOMAIN} addresses are a Shebang service: agree to Shebang services and connect your shebang account first`);
    return api;
  }

  /** The Docker network every connector and every public tub share. */
  get network(): string {
    return `tubd-${this.id}-edge`;
  }
  private container(cfg: TunnelConfig): string {
    return cfg.key ? `tubd-${this.id}-tunnel-${cfg.key}` : `tubd-${this.id}-tunnel`;
  }
  private target(cfg: TunnelConfig): string {
    return `${cfg.tunnelId}.cfargotunnel.com`;
  }

  private main(): TunnelConfig {
    const cfg = this.cfgs[0];
    if (!cfg) throw new TubError(409, 'public addresses are off: set up Cloudflare Tunnel in Settings first');
    return cfg;
  }

  /** The tunnel a domain is connected with. */
  private byDomain(domain: string): TunnelConfig {
    const cfg = this.cfgs.find((c) => c.zone.name === domain);
    if (!cfg) {
      if (!this.cfgs.length) this.main();
      throw new TubError(400, `${domain} is not connected; connected: ${this.domains.join(', ')}`);
    }
    return cfg;
  }

  /** The tunnel that serves a hostname: the connected domain it ends in (the longest, when domains nest). */
  owner(hostname: string): TunnelConfig | undefined {
    return [...this.cfgs].sort((a, b) => b.zone.name.length - a.zone.name.length).find((c) => hostname === c.zone.name || hostname.endsWith(`.${c.zone.name}`));
  }
  private ownerOf(hostname: string): TunnelConfig {
    const cfg = this.owner(hostname);
    if (!cfg) {
      this.main();
      throw new TubError(409, `${hostname} is on none of the connected domains (${this.domains.join(', ')})`);
    }
    return cfg;
  }
  /** The connected domain a hostname is on, if any. */
  domainOf(hostname: string): string | undefined {
    const cfg = this.owner(hostname);
    const proxy = this.proxyFor(hostname);
    if (cfg && proxy) return proxy.domain.length > cfg.zone.name.length ? proxy.domain : cfg.zone.name;
    return cfg?.zone.name ?? proxy?.domain;
  }

  /** The reverse proxy that serves a hostname (the longest domain it ends in), when no tunnel's domain is longer. */
  proxyFor(hostname: string): ProxyConfig | undefined {
    const p = [...this.proxies].sort((a, b) => b.domain.length - a.domain.length).find((x) => hostname === x.domain || hostname.endsWith(`.${x.domain}`));
    const cfg = this.owner(hostname);
    return p && (!cfg || p.domain.length > cfg.zone.name.length) ? p : undefined;
  }

  /** `<label>.<domain>`, after checking the label is allowed. `domain` defaults to the main one. */
  hostname(label: string, domain?: string): string {
    const want = domain?.trim().toLowerCase() ?? (this.cfgs.length ? undefined : this.proxies[0]?.domain);
    if(this.friend&&(want===this.friend.domain||!want&&!this.cfgs.length&&!this.proxies.length)){
      if(!LABEL.test(label))throw new TubError(400,'Choose a valid subdomain.');
      return label+'.'+this.friend.domain;
    }
    const proxy = want ? this.proxies.find((p) => p.domain === want) : undefined;
    if (proxy) {
      if (!LABEL.test(label)) throw new TubError(400, `an address must be lowercase letters, digits and dashes (${LABEL})`);
      if (this.reserved.has(label)) throw new TubError(409, `${label}.${proxy.domain} is reserved`);
      return `${label}.${proxy.domain}`;
    }
    const cfg = want ? this.byDomain(want) : this.main();
    // Only an explicitly selected owner zone can publish its root or override the default www reservation.
    if (want && !cfg.relay && label === '@') return cfg.zone.name;
    if (want && !cfg.relay && label === 'www' && this.explicitWww && this.dashboard?.label !== 'www') return 'www.' + cfg.zone.name;
    if (!LABEL.test(label)) throw new TubError(400, `an address must be lowercase letters, digits and dashes (${LABEL})`);
    if (this.reserved.has(label)) throw new TubError(409, `${label}.${cfg.zone.name} is reserved`);
    const asked = (cfg.relay ? label + '-' + cfg.relay.name : label) + '.' + cfg.zone.name;
    if (asked === this.publishedCdn) throw new TubError(409, 'This address serves the CDN.');
    if (asked === this.heldCdn && asked === this.cdnHost) throw new TubError(409, 'This address is reserved for the CDN.');
    if (cfg.relay) {
      // tubs.dev is one level deep: <label>-<instance name>.tubs.dev.
      const full = `${label}-${cfg.relay.name}`;
      if (!LABEL.test(full)) throw new TubError(400, `${full}.${cfg.zone.name} is longer than 63 characters before the domain: choose a shorter label`);
      return `${full}.${cfg.zone.name}`;
    }
    return `${label}.${cfg.zone.name}`;
  }

  async status(): Promise<TunnelStatus> {
    const connect = this.connect !== undefined;
    const pending = { zones: this.signedIn?.zones, login: this.loginState && { ...this.loginState } };
    await this.refreshFriend().catch(()=>{});
    const proxies={...(this.proxies.length?{proxies:await this.proxySummaries()}:{}),...(this.friend?{sharedProxy:this.friend}:{})};
    if (!this.cfgs.length) return { enabled:this.enabled,connect,...(this.proxies.length||this.friend?{domain:this.proxies[0]?.domain??this.friend?.domain}:{}), ...proxies, ...pending };
    const tunnels = await Promise.all(this.cfgs.map((c) => this.summary(c)));
    const [first] = tunnels as [TunnelSummary];
    const front = this.front() ? { front: (await this.docker(['inspect', '-f', '{{.State.Status}}', this.caddyName]).catch(() => 'missing')).trim() } : {};
    return { enabled: true, connect, ...first, tunnels, ...proxies, ...front, ...(this.dashboardHost ? { dashboard: this.dashboardHost } : {}), ...(pending.zones ? { zones: pending.zones } : {}), ...(pending.login ? { login: pending.login } : {}) };
  }

  private async summary(cfg: TunnelConfig): Promise<TunnelSummary> {
    const via = cfg.relay ? 'relay' : cfg.grant ? 'sign-in' : cfg.login ? 'login' : 'token';
    const out: TunnelSummary = { domain: cfg.zone.name, via, tunnelName: cfg.tunnelName, ...(cfg.paused ? { paused: true } : {}) };
    if (cfg.paused) return out;
    out.connector = await this.docker(['inspect', '-f', '{{.State.Status}}', this.container(cfg)])
      .then((s) => s.trim())
      .catch(() => 'missing');
    if (cfg.relay) {
      const api = this.relayApiOf();
      const h = api ? await api.health(cfg.relay.name) : { error: 'Shebang services are not connected, so its health can\'t be read' };
      // frps counts proxies, not logins: frpc running with no addresses yet is ready, not down.
      const status = h.status === 'inactive' && out.connector === 'running' && h.routes?.length === 0 ? 'idle' : h.suspended ? 'suspended' : h.status;
      return { ...out, ...(status ? { status } : {}), connections: h.connections, edges: h.edges, ...(h.error ? { error: h.error } : {}) };
    }
    try {
      const t = await (await this.client(cfg)).tunnel(cfg.zone.accountId, cfg.tunnelId);
      out.status = t.status;
      out.connections = t.connections;
      out.edges = t.edges;
    } catch (err) {
      out.error = (err as Error).message;
    }
    return out;
  }

  /** Refuses a domain that is already connected. */
  private notYet(domain: string): void {
    if (this.cfgs.some((c) => c.zone.name === domain)) throw new TubError(409, `${domain} is already connected`);
  }

  /** The Cloudflare consent URL for Connect Cloudflare. */
  connectUrl(returnTo: string): string {
    if (!this.connect) throw new TubError(409, 'Connect Cloudflare is not set up on this instance; use an API token');
    return this.connect.start(returnTo);
  }

  /** Finishes the Cloudflare sign-in and lists the domains it can use (those not connected yet). */
  async connectFinish(code: string, state: string): Promise<{ zones: string[] }> {
    if (!this.connect) throw new TubError(409, 'Connect Cloudflare is not set up on this instance');
    const grant = await this.connect.finish(code, state);
    const zones = (await this.cloudflare(grant.accessToken).zones()).filter((z) => !this.domains.includes(z));
    if (this.signedIn) await this.connect.revoke(this.signedIn.grant.refreshToken);
    this.signedIn = { grant, zones };
    return { zones };
  }

  /**
   * Connects a domain: checks access to its zone, creates a tunnel for it (or
   * adopts the one an earlier setup left), and starts its connector. Uses
   * `token` if given, otherwise the pending Cloudflare sign-in. The first
   * domain connected is the main one.
   */
  async enable(domain: string, token?: string): Promise<TunnelStatus> {
    domain = domain.trim().toLowerCase().replace(/\.$/, '');
    token = token?.trim();
    if (!DOMAIN.test(domain)) throw new TubError(400, 'enter a domain such as example.com');
    this.notYet(domain);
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

  /** Connects the domain Connect Cloudflare collected. */
  async enableLogin(cert: OriginCert): Promise<TunnelStatus> {
    try {
      const cf = this.cloudflare(cert.apiToken);
      const name = await cf.zoneName(cert.zoneId);
      this.notYet(name);
      await this.setUp(cf, { id: cert.zoneId, name, accountId: cert.accountId }, { token: cert.apiToken, login: true });
      this.loginState = undefined;
      return this.status();
    } catch (err) {
      const why = err instanceof CloudflareError ? `${err.message} (the access Cloudflare's login gave tubd is not enough; use an API token instead)` : (err as Error).message;
      this.loginState = { state: 'failed', error: why };
      throw err;
    }
  }

  /** Whether shebang services would give this instance <name>.tubs.dev. */
  checkRelay(name: string) {
    return this.relayApi().check(name, this.id);
  }

  /**
   * Connects tubs.dev under the instance's name: shebang services makes (or
   * hands back) a tunnel for it, and its connector starts here. It comes
   * after the owner's own domains, so it is the main domain only when there
   * is no other. The caller sets the routes.
   */
  async enableRelay(name: string): Promise<TunnelStatus> {
    const api = this.relayApi();
    const have = this.cfgs.find((c) => c.relay);
    if (have && have.relay!.name !== name) throw new TubError(409, `${RELAY_DOMAIN} is already connected as ${have.relay!.name}`);
    if (!have) this.notYet(RELAY_DOMAIN);
    const r = await api.create(name, this.id);
    const cfg: TunnelConfig = { key: RELAY_KEY, relay: { name: r.name }, ...(have?.paused ? { paused: true } : {}), zone: { id: '', name: r.domain, accountId: '' }, tunnelId: `relay-${r.name}`, tunnelName: `tubsdev-${r.name}`, tunnelToken: '' };
    await this.save([...this.cfgs.filter((c) => !c.relay), cfg]);
    await this.ensureConnector(cfg);
    return this.status();
  }

  /** Marks Connect Cloudflare failed, for errors outside enableLogin. */
  loginFailed(err: Error): void {
    if (this.loginState?.state !== 'failed') this.loginState = { state: 'failed', error: err.message };
  }

  /**
   * Creates the domain's tunnel (or adopts the one an interrupted setup
   * left) in the zone's account, proves DNS access, and starts the connector.
   */
  private async setUp(cf: Cloudflare, zone: Zone, cred: Pick<TunnelConfig, 'token' | 'grant' | 'login'>): Promise<TunnelStatus> {
    this.notYet(zone.name);
    // The first tunnel keeps the name it always had; each one added after gets a key of its own.
    let key = '';
    if (this.cfgs.some((c) => !c.relay)) {
      do key = randomBytes(2).toString('hex');
      while (this.cfgs.some((c) => c.key === key));
    }
    const tunnelName = key ? `tubd-${this.id}-${key}` : `tubd-${this.id}`;
    await cf.records(zone.id, zone.name); // proves DNS access before anything is created
    const tunnel = (await cf.findTunnel(zone.accountId, tunnelName)) ?? (await cf.createTunnel(zone.accountId, tunnelName));
    await cf.setIngress(zone.accountId, tunnel.id, ingressRules([]));
    const cfg: TunnelConfig = { key, ...cred, zone, tunnelId: tunnel.id, tunnelName, tunnelToken: tunnel.token };
    // A domain of the owner's own comes before tubs.dev: it becomes the main one.
    await this.save([...this.cfgs.filter((c) => !c.relay), cfg, ...this.cfgs.filter((c) => c.relay)]);
    await this.ensureConnector(cfg);
    return this.status();
  }

  /**
   * Disconnects one domain (or, without one, every domain): stops its
   * connector, deletes its tunnel and forgets its credential. The caller
   * removes the routes and records of its addresses first.
   */
  async disable(domain?: string): Promise<void> {
    if(this.sharedHosts.some(h=>!domain||this.domainOf(h)===domain))throw new TubError(409,'Remove shared web addresses before disconnecting the domain.');
    const proxy = domain ? this.proxies.find((p) => p.domain === domain) : undefined;
    if (proxy || !domain) {
      for (const p of proxy ? [proxy] : [...this.proxies]) await this.dropProxy(p);
      if (proxy) return;
    }
    const gone = domain ? [this.byDomain(domain)] : [...this.cfgs];
    if (!gone.length) {
      if (!domain && !this.cfgs.length) return;
      this.main();
    }
    for (const cfg of gone) {
      await this.docker(['rm', '-f', this.container(cfg)]).catch(() => undefined);
      this.connectorIps.delete(this.container(cfg));
      this.imageFor(this.container(cfg), undefined, this.image);
      if (cfg.relay) {
        // Shebang services frees its names and ports; frpc's configuration (its token in it) goes too.
        await this.relayApi().remove(cfg.relay.name);
        await rm(this.frpcDir, { recursive: true, force: true });
        await this.save(this.cfgs.filter((c) => c !== cfg));
        continue;
      }
      try {
        await (await this.client(cfg)).deleteTunnel(cfg.zone.accountId, cfg.tunnelId);
      } catch (err) {
        // Already deleted in Cloudflare's dashboard: nothing left to do there.
        if (!(err instanceof CloudflareError && err.status === 404)) throw err;
      }
      if (cfg.grant) await this.connect?.revoke(cfg.grant.refreshToken);
      await this.save(this.cfgs.filter((c) => c !== cfg));
    }
    if (!this.cfgs.length && !this.proxies.some((p) => p.kind === 'direct')) {
      await this.removeCaddy();
      this.caddyApplied = undefined;
    }
  }

  /**
   * Switches a domain's tunnel off, or on again. Off, its connector is gone
   * and nobody gets in; the tunnel, its DNS records and every address stay,
   * and their routes are kept up to date. It is saved with the domain, so a
   * restart, an update or a changed address doesn't start it again.
   */
  async pause(domain: string, paused: boolean): Promise<void> {
    if (this.proxies.some((p) => p.domain === domain)) throw new TubError(409, `${domain} has no tunnel: a reverse proxy serves it. Pause its addresses instead.`);
    await this.refreshing.get(this.byDomain(domain).tunnelId)?.catch(() => undefined);
    // Changed in place: a sign-in being refreshed finds its tunnel by this very object.
    const cfg = this.byDomain(domain);
    if (!!cfg.paused === paused) return;
    if (paused) {
      cfg.paused = true;
      try {
        await this.save(this.cfgs);
        await this.removeConnector(cfg);
      } catch (err) {
        delete cfg.paused;
        await this.save(this.cfgs);
        throw err;
      }
      return;
    }
    delete cfg.paused;
    try {
      // On tubs.dev its configuration comes first: without one, the name may no longer be this machine's.
      if (cfg.relay) await this.ensureNetwork().then(() => this.ensureFrpc(cfg, true));
      else await this.ensureConnector(cfg);
      await this.save(this.cfgs);
    } catch (err) {
      cfg.paused = true;
      await this.removeConnector(cfg).catch(() => undefined);
      throw err;
    }
  }

  /** A stopped container could be started again by Docker or by hand, so none is left. */
  private async removeConnector(cfg: TunnelConfig): Promise<void> {
    const name = this.container(cfg);
    const [found] = await this.inspect(name, '{{.State.Running}}');
    if (found) await this.docker(['rm', '-f', name]);
    this.connectorIps.delete(name);
    this.imageFor(name, undefined, cfg.relay ? this.frpcImage : this.image);
  }

  /** Removes the edge network once no tub uses it. */
  async removeNetwork(): Promise<void> {
    await this.docker(['network', 'rm', this.network]).catch(() => undefined);
  }

  async ensureNetwork(): Promise<void> {
    try {
      await this.docker(['network', 'inspect', this.network]);
    } catch {
      const subnet = await this.subnet?.().catch(() => undefined);
      await this.docker(['network', 'create', '--label', `tubd.instance=${this.id}`, ...(subnet ? ['--subnet', subnet] : []), this.network]);
    }
  }

  /** The image a connector or Caddy should run: the one it runs, while a newer one waits for the owner. */
  private imageFor(name: string, found: { running: boolean; image: string } | undefined, wanted: string): string {
    return this.holds?.pick('addresses', name, found, wanted) ?? wanted;
  }

  /** A container's `format`, in words; [''] when there is none. Without a clear answer it throws LeftAlone. */
  private async inspect(name: string, format: string, behind = false): Promise<string[]> {
    const out = await this.docker(['inspect', '-f', format, name]).catch(unlessMissing).catch((err: Error) => {
      this.unclear.add(name);
      throw new LeftAlone(name, err, behind);
    });
    this.unclear.delete(name);
    return out.trim().split(' ');
  }

  /** Starts a tunnel's connector (the main one's, by default), replacing a container that runs another image (unless it is held). One that is switched off has none. */
  async ensureConnector(cfg: TunnelConfig = this.main()): Promise<void> {
    if (cfg.paused) return this.removeConnector(cfg);
    const name = this.container(cfg);
    await this.ensureNetwork().catch((err: Error) => {
      this.unclear.add(name); // not looked at
      throw err;
    });
    if (cfg.relay) return this.ensureFrpc(cfg);
    const [running, image = ''] = await this.inspect(name, '{{.State.Running}} {{.Config.Image}}');
    if (running && image === this.imageFor(name, { running: running === 'true', image }, this.image)) {
      if (running !== 'true') await this.docker(['start', name]);
      return;
    }
    if (running) await this.docker(['rm', '-f', name]);
    this.connectorIps.delete(this.container(cfg));
    // The token goes in through the environment, not argv.
    await this.docker(
      [
        'run', '-d', '--name', name, '--restart', 'unless-stopped',
        '--network', this.network, '--label', `tubd.instance=${this.id}`,
        '-e', 'TUNNEL_TOKEN', this.image, 'tunnel', '--no-autoupdate', 'run',
      ],
      { TUNNEL_TOKEN: cfg.tunnelToken },
    );
  }

  /**
   * tubs.dev's connector: frpc, on the edge network beside the tubs, reading
   * the configuration shebang services hands out (fetched afresh, so a token
   * or route change since last time is picked up). Without Shebang services
   * connected it starts with the configuration it last had.
   */
  private async ensureFrpc(cfg: TunnelConfig, strict = false): Promise<void> {
    if (cfg.paused) return;
    const config = await this.newFrpcConfig(cfg).catch((err: Error) => {
      if (strict) throw err;
      console.error(`tubs.dev: frpc's configuration not fetched, using the last one: ${err.message}`);
      return undefined;
    });
    const changed = config !== undefined;
    const name = this.container(cfg);
    // Before the file is written: once it is, the change no longer shows, and frpc would never restart for it.
    const [running, image = ''] = await this.inspect(name, '{{.State.Running}} {{.Config.Image}}', changed);
    if (changed) await this.writeFrpcConfig(config);
    if (running && image === this.imageFor(name, { running: running === 'true', image }, this.frpcImage)) {
      if (running !== 'true') await this.docker(['start', name]);
      else if (changed) await this.docker(['restart', name]);
      return;
    }
    // Before shebang services 0.2.0 this was cloudflared: replace it.
    if (running) await this.docker(['rm', '-f', name]);
    this.connectorIps.delete(name);
    await readFile(path.join(this.frpcDir, 'frpc.toml'), 'utf8').catch(() => {
      throw new TubError(502, 'tubs.dev: frpc has no configuration yet; connect Shebang services and try again');
    });
    // tubd's state folder is mounted at the same path on the host, so this path works for the Docker daemon too.
    await this.docker([
      'run', '-d', '--name', name, '--restart', 'unless-stopped',
      '--network', this.network, '--label', `tubd.instance=${this.id}`,
      '-v', `${this.frpcDir}:/etc/frp:ro`,
      this.frpcImage, '-c', '/etc/frp/frpc.toml',
    ]);
  }

  /** Fetches frpc.toml from shebang services. Undefined when it is the one frpc has. */
  private async newFrpcConfig(cfg: TunnelConfig): Promise<string | undefined> {
    const config = await this.relayApi().frpcConfig(cfg.relay!.name);
    const text = relaySwitches(path.join(this.frpcDir,'..','relay')).ports ? config : withoutPorts(config);
    return (await readFile(path.join(this.frpcDir, 'frpc.toml'), 'utf8').catch(() => '')) === text ? undefined : text;
  }

  /** Writes frpc.toml, owner-only: it holds the token. */
  private async writeFrpcConfig(text: string): Promise<void> {
    const file = path.join(this.frpcDir, 'frpc.toml');
    await mkdir(this.frpcDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, file);
  }

  /**
   * Replaces every tunnel's routes: each gets the routes for hostnames on its
   * domain (the main one also the dashboard's, if it is published). A route on
   * no connected domain is dropped.
   */
  async setRoutes(routes: readonly Route[]): Promise<void> {
    if(routes.some(r=>this.sharedHosts.includes(r.hostname)))throw new TubError(409,'This address is shared with a friend.');
    this.localRoutes=[...routes];
    await this.enqueueRoutes();
  }
  private enqueueRoutes(){
    const run=this.routeQueue.then(()=>this.applyRoutes(this.localRoutes));
    this.routeQueue=run.catch(()=>{});
    return run;
  }
  private async applyRoutes(routes: readonly Route[]) {
    if (!this.enabled) this.main();
    if(routes.some(r=>this.friendRecords[r.hostname]||this.onFriend(r.hostname)))await this.attachDashboard();
    const extra = this.relayDashboardHost;
    // Analytics: tubd answers /_shebang/ on every tub address, over the edge network.
    const tubd = this.dashboard && routes.length && this.shebangPaths() ? await this.attachDashboard() : undefined;
    const tubs = tubd ? routes.map((r) => ({ ...r, paths: [{ path: SHEBANG_PATH, service: tubd }] })) : routes;
    const all = [...tubs, ...(this.dashboardHost ? [this.dashboardRoute(this.dashboardHost)] : []), ...(extra ? [this.dashboardRoute(extra)] : [])];
    if (this.publishedCdn && this.publishedCdn === this.cdnHost && !all.some(r => r.hostname === this.publishedCdn)) {
      all.push({ tub: DASHBOARD_TUB, hostname: this.publishedCdn, port: 7072, service: 'http://' + DASHBOARD_ALIAS + ':7072' });
    }
    for(const hostname of this.sharedHosts){
      this.validateShared(hostname);
      const port=webPort(hostname);
      all.push({tub:'_share',hostname,port,service:'http://tubd-share-proxy:'+port});
    }
    this.lastRoutes = all;
    this.routed = true;
    clearTimeout(this.leaving);
    // tubd's Caddy first, so it knows every address before the connectors send them there.
    const { fronted, error, behind } = await this.syncCaddy(all);
    if (!fronted) this.through = false;
    let missed: Error | undefined;
    let due = false;
    for (const cfg of this.cfgs) {
      const name = this.container(cfg);
      const fronts = fronted && all.some((r) => this.owner(r.hostname) === cfg && this.frontedRoute(r));
      // Caddy still serves what it did, so a tunnel that needs it, or did, stays as it is.
      if (behind && (fronts || this.fronted.has(name))) {
        due = true;
        this.fronted.add(name);
        continue;
      }
      // The dashboard goes to tubd straight: its sign-in and console don't need counting.
      // A route with rules never goes to its tub straight: while Caddy is down it is left out (fail closed, not open).
      const mine = all
        .filter((r) => this.owner(r.hostname) === cfg)
        .flatMap((r) => (fronted && this.frontedRoute(r) ? [{ ...r, service: this.frontService, paths: undefined, rules: undefined }] : r.rules ? [] : [r]));
      if (cfg.relay) {
        // Shebang services sets the routes and keeps a DNS record for each.
        const sorted = [...mine].sort((a, b) => a.hostname.localeCompare(b.hostname));
        await this.relayApi().setRoutes(cfg.relay.name, sorted.map((r) => ({ hostname: r.hostname, service: serviceOf(r), tub: r.tub, ...(r.paths?.length ? { paths: r.paths } : {}) })));
        // frpc only learns of routes from its configuration: fetch it again and restart frpc if it changed.
        await this.ensureFrpc(cfg).catch((err: Error) => {
          if (!(err instanceof LeftAlone)) throw err;
          // The other domains get their routes all the same.
          console.error(`tubs.dev: ${err.message}`);
          if (err.behind) missed = err;
        });
      } else await (await this.client(cfg)).setIngress(cfg.zone.accountId, cfg.tunnelId, ingressRules(mine));
      if (fronts) this.fronted.add(name);
      else this.fronted.delete(name);
      if (fronts) for (const r of mine) if (r.service === this.frontService) this.atCaddy.add(r.hostname);
    }
    const left = behind ? [] : [...this.atCaddy].filter((h) => !fronted || !all.some((r) => r.hostname === h && this.frontedRoute(r)));
    if (left.length) this.leaving = setTimeout(() => {
      for (const h of left) this.atCaddy.delete(h);
      this.syncCaddy(this.lastRoutes).catch((e: Error) => console.error(`tubd's Caddy: ${e.message}`));
    }, this.leaveMs).unref();
    this.routesDue = due;
    if (!behind) this.through = fronted;
    await this.applyProxies(all);
    if(Object.keys(this.friendRecords).length)await this.friendProvider?.update();
    if (missed) throw missed;
    if (error && behind) throw new TubError(502, error);
    if (error && behind === undefined && this.proxies.some((p) => p.kind === 'direct')) throw new TubError(502, `direct: ${error}`);
  }

  /** The dashboard's label (the instance's name), when this tubd can publish it. */
  get dashboardLabel(): string | undefined {
    return this.dashboard?.label;
  }

  /** Whether a label is free for the dashboard: not a reserved word, not taken by a tub (the caller checks tubs). */
  checkDashboardLabel(label: string): void {
    if (!LABEL.test(label)) throw new TubError(400, `a name is lowercase letters, digits and dashes (${LABEL})`);
    if (label !== this.dashboard?.label && this.reserved.has(label)) throw new TubError(409, `${label} is reserved; choose another name`);
  }

  /**
   * Gives the dashboard another label: <label>.<main domain>. With a tunnel
   * on, the new DNS record is made first (a record tubd did not make there
   * refuses the name), then the old one goes. The caller sets the routes.
   */
  async renameDashboard(label: string): Promise<void> {
    if (!this.dashboard || label === this.dashboard.label) return;
    this.checkDashboardLabel(label);
    const before = this.dashboardHost;
    const domain = this.cfgs[0]?.zone.name;
    if (before && domain) {
      const next = `${label}.${domain}`;
      try {
        await this.addRecord(DASHBOARD_TUB, next);
      } catch (err) {
        if (err instanceof TubError && err.status === 409) throw new TubError(409, `${next} is taken: it already has a DNS record that tubd did not make. Choose another name.`);
        throw err;
      }
      await this.removeRecord(DASHBOARD_TUB, before).catch((e: Error) => console.error(`old dashboard record not deleted: ${e.message}`));
    }
    this.reserved.delete(this.dashboard.label);
    this.dashboard = { ...this.dashboard, label };
    this.reserved.add(label);
  }

  /**
   * Makes a domain of the owner's own the main one: tubs put online without
   * a domain chosen get their addresses there, and the dashboard moves to
   * <label>.<domain>. The new DNS record is made first (a record tubd did not
   * make there refuses the move), then the old one goes. tubs.dev stays
   * after the owner's own domains. The caller sets the routes.
   */
  async setMain(domain: string): Promise<void> {
    const cfg = this.byDomain(domain);
    if (cfg === this.cfgs[0]) return;
    if (cfg.relay) throw new TubError(409, `${RELAY_DOMAIN} is the main domain only while no domain of your own is connected`);
    if (cfg.paused) throw new TubError(409, `Turn ${domain} on first: the dashboard moves to the main domain.`);
    const before = this.dashboardHost;
    if (before && this.dashboard) {
      const next = `${this.dashboard.label}.${domain}`;
      try {
        await this.addRecord(DASHBOARD_TUB, next);
      } catch (err) {
        if (err instanceof TubError && err.status === 409) throw new TubError(409, `${next} is taken: it already has a DNS record that tubd did not make. Rename this instance first, or delete that record.`);
        throw err;
      }
    }
    await this.save([cfg, ...this.cfgs.filter((c) => c !== cfg)]);
    if (before) await this.removeRecord(DASHBOARD_TUB, before).catch((e: Error) => console.error(`old dashboard record not deleted: ${e.message}`));
  }

  /** https://<label>.<domain> for the dashboard, on the main domain, when it is published and a tunnel is on. */
  get dashboardHost(): string | undefined {
    return this.dashboard && this.cfgs[0] ? `${this.dashboard.label}.${this.cfgs[0].zone.name}` : undefined;
  }

  /**
   * <name>.tubs.dev, a second address for the dashboard: when tubs.dev is
   * connected beside a domain of the owner's own (the dashboard's main
   * address is there) and the owner turned it on. Shebang services keeps its
   * DNS record with the route.
   */
  get relayDashboardHost(): string | undefined {
    // Retired in 0.30: Mobile connect (src/mobile.ts) is the dashboard's second way in.
    return undefined;
  }

  private publishedCdn?: string;
  /** The address the CDN had last. Kept while it is off, also through a restart, so no tub takes it and its links work again. */
  private heldCdn?: string;
  get cdnHost() {
    if (this.dashboard && this.cdnChoice) {
      // While its domain is not connected the CDN has no address: falling back to another one would change every link.
      const own = this.owner(this.cdnChoice);
      return own && !own.relay && own.zone.name !== this.cdnChoice ? this.cdnChoice : undefined;
    }
    const cfg = this.cfgs[0];
    if (!this.dashboard || !cfg) return undefined;
    const label = cfg.relay ? 'cdn-' + cfg.relay.name : 'cdn-' + this.dashboard.label;
    return LABEL.test(label) ? label + '.' + cfg.zone.name : undefined;
  }
  get cdnReady() { return !!this.publishedCdn && this.publishedCdn === this.cdnHost; }
  async publishCdn(routes: Route[]) {
    const host = this.cdnHost;
    if (!host || this.cdnReady) return;
    if (routes.some(r => r.hostname === host)) throw new TubError(409, host + ' is already in use.');
    // Before Cloudflare is asked: a tub must not take the name while this fails and is tried again.
    if (this.heldCdn !== host) {
      await writeFile(this.cdnFile, host + '\n');
      this.heldCdn = host;
    }
    await this.attachDashboard();
    await this.addRecord('_cdn', host);
    this.publishedCdn = host;
    try { await this.setRoutes(routes); }
    catch (e) { this.publishedCdn = undefined; throw e; }
  }
  /** The CDN is off: its address leaves the routes. The name and its DNS record stay. */
  async withdrawCdn() {
    const host = this.publishedCdn;
    if (!host) return;
    this.publishedCdn = undefined;
    if (!this.enabled) return;
    // Still published when the routes can't be set, so asking again tries again.
    try { await this.enqueueRoutes(); } catch (e) { this.publishedCdn = host; throw e; }
  }
  /** The CDN is on and has nothing to serve: a tub may take the name. */
  async releaseCdn() {
    if (this.publishedCdn || !this.heldCdn) return;
    await rm(this.cdnFile, { force: true });
    this.heldCdn = undefined;
  }

  private dashboardRoute(hostname: string): Route {
    return { tub: DASHBOARD_TUB, hostname, port: this.dashboard!.port, service: `http://${DASHBOARD_ALIAS}:${this.dashboard!.port}` };
  }

  /** Puts tubd's own container on the edge network and gives the dashboard its DNS record. The caller sets the routes. */
  async publishDashboard(): Promise<void> {
    const host = this.dashboardHost;
    if (!host) return;
    await this.ensureNetwork();
    const on = await this.docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', this.dashboard!.container]).catch(() => '{}');
    if (!(this.network in (JSON.parse(on || '{}') as object))) {
      await connectNetwork(this.docker, this.network, this.dashboard!.container, { alias: DASHBOARD_ALIAS });
    }
    await this.addRecord(DASHBOARD_TUB, host);
  }

  /**
   * Puts tubd's own container on the edge network (as tubd-dashboard), for a
   * connector that carries only the dashboard (Mobile connect). Returns the
   * service it reaches, or undefined when tubd does not run in Docker.
   */
  async attachDashboard(): Promise<string | undefined> {
    if (!this.dashboard) return undefined;
    await this.ensureNetwork();
    const on = await this.docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', this.dashboard.container]).catch(() => '{}');
    if (!(this.network in (JSON.parse(on || '{}') as object))) {
      await connectNetwork(this.docker, this.network, this.dashboard.container, { alias: DASHBOARD_ALIAS });
    }
    return `http://${DASHBOARD_ALIAS}:${this.dashboard.port}`;
  }

  /** Deletes the dashboard's record and takes tubd off the edge network. */
  async unpublishDashboard(): Promise<void> {
    const host = this.dashboardHost;
    if (!host) return;
    await this.removeRecord(DASHBOARD_TUB, host);
    // Mobile connect's connector still reaches the dashboard over the edge network.
    if (!this.keepDashboard() && !this.shebangPaths()) await this.docker(['network', 'disconnect', this.network, this.dashboard!.container]).catch(() => undefined);
  }

  /**
   * The connectors' addresses on the edge network: requests from them carry
   * the visitor's address in CF-Connecting-IP. Nobody else's do.
   */
  async connectorAddresses(): Promise<string[]> {
    const out: string[] = [];
    // tubd's Caddy sets CF-Connecting-IP itself, to the visitor it saw.
    const caddy = this.proxies.some((p) => p.kind === 'direct') || this.fronts() || this.stillServes(this.lastRoutes) ? [this.caddyName] : [];
    for (const name of [...this.cfgs.filter((c) => !c.paused).map((c) => this.container(c)), ...caddy]) {
      let ip = this.connectorIps.get(name);
      if (!ip) {
        ip = (await this.docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${this.network}").IPAddress}}`, name]).catch(() => '')).trim();
        if (ip) this.connectorIps.set(name, ip);
      }
      if (ip) out.push(ip);
    }
    return out;
  }

  /** On tubs.dev: refuses a hostname shebang services won't give this instance. */
  private async relayFree(cfg: TunnelConfig, hostname: string): Promise<void> {
    const r = await this.relayApi().hostname(cfg.relay!.name, hostname);
    if (!r.available) throw new TubError(409, r.message ?? `${hostname} is not available`);
  }

  /** Refuses a hostname that has any DNS record tubd did not make for this tub. */
  async checkFree(tub: string, hostname: string): Promise<void> {
    if(this.onFriend(hostname)&&this.friend){
      const record=this.friendRecords[hostname];
      if(tub.startsWith('_')||record&&record.tub!==tub)throw new TubError(409,'That address is in use.');
      if(!this.friend.labels.includes(hostname.split('.')[0]!)&&this.friend.labels.length>=this.friend.max)
        throw new TubError(409,'Shared domain limit reached. Remove an address first.');
      return;
    }
    if(tub!=='_share'&&this.sharedHosts.includes(hostname))throw new TubError(409,'This address is shared with a friend.');
    if (this.proxyFor(hostname)) return; // the owner's DNS: tubd makes no record there
    const cfg = this.ownerOf(hostname);
    if (cfg.relay) return this.relayFree(cfg, hostname);
    const recs = await (await this.client(cfg)).records(cfg.zone.id, hostname);
    if (recs.some(r => this.conflicts(cfg, tub, hostname, r))) {
      throw new TubError(409, `${hostname} already has a DNS record that tubd did not create`);
    }
  }

  /** Points the hostname at its domain's tunnel. Does nothing if tubd already did. */
  async addRecord(tub: string, hostname: string): Promise<void> {
    if(this.onFriend(hostname)&&this.friend&&this.friendProvider){
      const {peer,domain,labels}=this.friend,label=hostname.split('.')[0]!;
      const route=this.localRoutes.find(r=>r.tub===tub&&r.hostname===hostname);
      if(!route||route.rules||tub.startsWith('_'))throw new TubError(409,'Choose a public service without an access gate.');
      const existing=labels.includes(label);
      if(!existing)await this.friendProvider.change(peer,domain,label,false);
      try{
        await this.saveFriendRecords({...this.friendRecords,[hostname]:{peer,tub}});
        if(!existing)labels.push(label);
        await this.friendProvider.update();
      }catch(e){
        if(!existing)await this.friendProvider.change(peer,domain,label,true).catch(()=>{});
        throw e;
      }
      return;
    }
    if(tub!=='_share'&&this.sharedHosts.includes(hostname))throw new TubError(409,'This address is shared with a friend.');
    if (this.proxyFor(hostname)) return;
    const cfg = this.ownerOf(hostname);
    if (cfg.relay) return this.relayFree(cfg, hostname); // the record comes with the route
    const cf = await this.client(cfg);
    const recs = await cf.records(cfg.zone.id, hostname);
    if (recs.some(r => this.conflicts(cfg, tub, hostname, r))) {
      throw new TubError(409, `${hostname} already has a DNS record that tubd did not create`);
    }
    if (recs.some((r) => this.ours(cfg, tub, r))) return;
    await cf.createRecord(cfg.zone.id, { type: 'CNAME', name: hostname, content: this.target(cfg), proxied: true, comment: recordComment(tub) });
  }

  /** Deletes the records tubd made for this tub at this hostname, and nothing else. A hostname on no connected domain has none. */
  async removeRecord(tub: string, hostname: string): Promise<void> {
    const record=this.friendRecords[hostname];
    if(record){
      if(record.tub!==tub)throw new TubError(409,'Address belongs to another tub.');
      const label=hostname.split('.')[0]!;
      await this.refreshFriend();
      if(this.friend?.peer===record.peer&&this.onFriend(hostname)&&this.friend.labels.includes(label)){
        await this.friendProvider?.change(record.peer,this.friend.domain,label,true);
        this.friend.labels=this.friend.labels.filter(l=>l!==label);
      }
      const next={...this.friendRecords};delete next[hostname];
      await this.saveFriendRecords(next);
      await this.friendProvider?.update();
      return;
    }
    const cfg = this.owner(hostname);
    if (!cfg || cfg.relay || this.proxyFor(hostname)) return; // on tubs.dev the record goes with the route
    const cf = await this.client(cfg);
    for (const r of await cf.records(cfg.zone.id, hostname)) {
      if (this.ours(cfg, tub, r)) await cf.deleteRecord(cfg.zone.id, r.id);
    }
  }

  /**
   * Makes the record at this hostname another tub's, in place: it points at
   * the same tunnel, so visitors notice nothing. One that is gone is made
   * again; one that isn't the first tub's is refused.
   */
  async handRecord(from: string, to: string, hostname: string): Promise<void> {
    const record = this.friendRecords[hostname];
    if (record) {
      if (record.tub === to) return;
      if (record.tub !== from) throw new TubError(409, 'Address belongs to another tub.');
      await this.saveFriendRecords({ ...this.friendRecords, [hostname]: { ...record, tub: to } });
      await this.friendProvider?.update();
      return;
    }
    const cfg = this.owner(hostname);
    if (!cfg || cfg.relay || this.proxyFor(hostname)) return; // on tubs.dev the route says whose it is
    const cf = await this.client(cfg);
    const mine = (await cf.records(cfg.zone.id, hostname)).find((r) => this.ours(cfg, from, r));
    if (mine) await cf.commentRecord(cfg.zone.id, mine.id, recordComment(to));
    else await this.addRecord(to, hostname);
  }

  /**
   * A Cloudflare client with a working credential for one tunnel. A sign-in's
   * access token is refreshed when it expires within a minute. Refresh tokens
   * rotate and Cloudflare treats a reused one as stolen, so one refresh (and
   * its save) runs at a time per tunnel and every caller waits for it.
   */
  private async client(cfg: TunnelConfig): Promise<Cloudflare> {
    if (!cfg.grant) return this.cloudflare(cfg.token ?? '');
    if (cfg.grant.expiresAt - Date.now() <= 60_000) {
      const k = cfg.tunnelId;
      if (!this.refreshing.has(k)) {
        this.refreshing.set(
          k,
          (async () => {
            const grant = await this.fresh(cfg.grant!);
            const i = this.cfgs.indexOf(cfg);
            if (i >= 0) {
              const next = { ...cfg, grant };
              await this.save(this.cfgs.map((c, j) => (j === i ? next : c)));
            }
          })().finally(() => this.refreshing.delete(k)),
        );
      }
      await this.refreshing.get(k);
    }
    const now = this.cfgs.find((c) => c.tunnelId === cfg.tunnelId) ?? cfg;
    return this.cloudflare(now.grant!.accessToken);
  }

  /** The grant, refreshed if it expires within a minute. */
  private async fresh(grant: Grant): Promise<Grant> {
    if (grant.expiresAt - Date.now() > 60_000) return grant;
    if (!this.connect) throw new TubError(409, 'this tunnel was connected with a Cloudflare sign-in, which this instance is no longer set up for');
    return this.connect.refresh(grant.refreshToken);
  }

  private async save(cfgs: TunnelConfig[], proxies: ProxyConfig[] = this.proxies): Promise<void> {
    if (!cfgs.length && !proxies.length) {
      await rm(this.file, { force: true });
      this.cfgs = [];
      this.proxies = [];
      return;
    }
    const tmp = `${this.file}.tmp`;
    // Owner-only: it holds tokens and proxy passwords.
    await writeFile(tmp, JSON.stringify({ tunnels: cfgs, ...(proxies.length ? { proxies } : {}) }, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.cfgs = cfgs;
    this.proxies = proxies;
  }

  // --- reverse proxies (src/proxies.ts) ----------------------------------------------

  /** Every proxy domain, as the dashboard shows it. */
  async proxySummaries(): Promise<ProxySummary[]> {
    const direct = this.proxies.some((p) => p.kind === 'direct') ? (await this.docker(['inspect', '-f', '{{.State.Status}}', this.caddyName]).catch(() => 'missing')).trim() : undefined;
    return this.proxies.map((p) => ({ ...publicConfig(p), ...(p.kind === 'direct' ? { connector: direct } : {}) }));
  }

  /**
   * Serves a domain through a reverse proxy. A domain already connected (by a
   * tunnel or a proxy) is refused; `replace` changes an existing proxy's
   * settings (a password left out is kept). The caller sets the routes.
   */
  async addProxy(input: ProxyInput, replace = false): Promise<ProxyConfig> {
    const domain = input.domain.trim().toLowerCase();
    const was = this.proxies.find((p) => p.domain === domain);
    if (replace && !was) throw new TubError(404, `${domain} is not served through a proxy`);
    if (!replace && (was || this.cfgs.some((c) => c.zone.name === domain))) throw new TubError(409, `${domain} is already connected`);
    const c = checkProxy({ ...(replace && was?.password && input.password === undefined ? { password: was.password } : {}), ...input });
    if (c.kind === 'direct') {
      const other = this.proxies.find((p) => p.kind === 'direct' && p.domain !== domain);
      // One Caddy serves every direct domain; the first email given is its contact.
      if (!c.email && other?.email) c.email = other.email;
    }
    if (c.reach === 'network' && c.container) await this.joinNetwork(c.container);
    const before = this.proxies;
    const next = was ? this.proxies.map((p) => (p === was ? c : p)) : [...this.proxies, c];
    await this.save(this.cfgs, next);
    this.proxyApplied.delete(domain);
    if (c.kind === 'direct') {
      try {
        await this.startCaddy(this.lastRoutes);
      } catch (err) {
        // A Caddy that could not start (ports 80 and 443 taken) serves nothing: leave the domain as it was, so trying again works.
        await this.save(this.cfgs, before);
        throw err;
      }
    }
    return c;
  }

  /** The configuration a proxy gets (to paste, for a manual one), for these routes. */
  proxySnippet(domain: string, routes: readonly Route[]): { format: string; text: string } {
    const p = this.proxies.find((x) => x.domain === domain);
    if (!p) throw new TubError(404, `${domain} is not served through a proxy`);
    return snippet(p, this.proxyRoutes(p, routes.filter((r) => this.proxyFor(r.hostname) === p)), proxyTag(this.id, p.domain));
  }

  private async dropProxy(p: ProxyConfig): Promise<void> {
    // Take tubd's routes out of the owner's proxy first (best effort: it may be gone already).
    if (!p.manual) await this.applyOne(p, []).catch((e: Error) => console.error(`${p.domain}: routes not removed from ${p.kind}: ${e.message}`));
    if (p.reach === 'network' && p.container && !this.proxies.some((x) => x !== p && x.container === p.container)) {
      await this.docker(['network', 'disconnect', this.network, p.container]).catch(() => undefined);
    }
    this.proxyApplied.delete(p.domain);
    await this.save(this.cfgs, this.proxies.filter((x) => x !== p));
    if (p.kind === 'direct' && !this.proxies.some((x) => x.kind === 'direct')) {
      // Still in front of the tunnels: without ports 80 and 443 now. Else gone.
      if (this.fronts() || this.stillServes(this.lastRoutes)) await this.startCaddy(this.lastRoutes).catch((e: Error) => console.error(`tubd's Caddy: ${e.message}`));
      else {
        await this.removeCaddy();
        this.caddyApplied = undefined;
      }
    }
  }

  /** One proxy's addresses, with upstreams it can reach. */
  private proxyRoutes(p: ProxyConfig, routes: readonly Route[]): ProxyRoute[] {
    // Only tubd's own Caddy (direct) applies rules; tubd refuses them on addresses another proxy serves.
    const rules = (r: Route) => (p.kind === 'direct' && r.rules ? { rules: r.rules } : {});
    if (p.reach === 'network') return routes.map((r) => ({ tub: r.tub, hostname: r.hostname, upstream: serviceOf(r), paths: (r.paths ?? []).map((x) => ({ path: x.path, upstream: x.service })), ...rules(r) }));
    const host = p.host ?? this.hostAddress;
    const base = (port: number) => `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
    return routes.flatMap((r) => {
      if (!r.hostPort) return []; // nothing published on the host for it
      const paths = (r.paths ?? []).flatMap((x) => (x.service.includes(DASHBOARD_ALIAS) && this.dashboardHostPort ? [{ path: x.path, upstream: base(this.dashboardHostPort) }] : []));
      return [{ tub: r.tub, hostname: r.hostname, upstream: base(r.hostPort), paths, ...rules(r) }];
    });
  }

  /** Gives every proxy its routes: the ones that changed since they were last given. Reports every failure together. */
  private async applyProxies(all: readonly Route[]): Promise<void> {
    if (!this.proxies.length) return;
    const errors: string[] = [];
    for (const p of this.proxies) {
      const mine = this.proxyRoutes(p, all.filter((r) => this.proxyFor(r.hostname) === p));
      const { appliedAt: _a, error: _e, ...settings } = p;
      const key = JSON.stringify([settings, mine]);
      if (this.proxyApplied.get(p.domain) === key) continue;
      // Direct addresses are tubd's Caddy's (syncCaddy); manual ones the owner's to paste.
      if (p.kind === 'direct' || p.manual) {
        this.proxyApplied.set(p.domain, key);
        continue;
      }
      try {
        await this.applyOne(p, mine);
        this.proxyApplied.set(p.domain, key);
        await this.note(p, undefined);
      } catch (err) {
        errors.push(`${p.domain}: ${(err as Error).message}`);
        await this.note(p, (err as Error).message);
      }
    }
    if (errors.length) throw new TubError(502, errors.join('; '));
  }

  private async applyOne(p: ProxyConfig, routes: ProxyRoute[]): Promise<void> {
    const tag = proxyTag(this.id, p.domain);
    if (p.reach === 'network' && p.container) await this.joinNetwork(p.container);
    switch (p.kind) {
      case 'npm':
        return applyNpm(p, routes, tag, this.fetchFn);
      case 'caddy':
        return applyCaddy(p, routes, tag, this.fetchFn);
      case 'traefik':
        return applyTraefik(this.traefikFile(p), p, routes, tag);
      case 'direct':
        return;
    }
  }

  /** Where Traefik's file for a domain is: in tubd's state folder, which has the same path on the host. */
  traefikFile(p: Pick<ProxyConfig, 'domain'>): string {
    return path.join(this.traefikDir, `${proxyTag(this.id, p.domain)}.yaml`);
  }
  get traefikFolder(): string {
    return this.traefikDir;
  }

  private async note(p: ProxyConfig, error: string | undefined): Promise<void> {
    const now = this.proxies.find((x) => x.domain === p.domain);
    if (!now || (error !== undefined && now.error === error)) return;
    const next = { ...now, ...(error ? { error } : { appliedAt: new Date().toISOString() }) };
    if (!error) delete next.error;
    await this.save(this.cfgs, this.proxies.map((x) => (x === now ? next : x)));
  }

  /** Puts a proxy's container on the edge network, so it reaches tubs by their aliases. */
  private async joinNetwork(container: string): Promise<void> {
    await this.ensureNetwork();
    const on = await this.docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', container]).catch(() => {
      throw new TubError(400, `there is no container named ${container} on this machine`);
    });
    if (!(this.network in (JSON.parse(on || '{}') as object))) await connectNetwork(this.docker, this.network, container);
  }

  /**
   * Whether tubd's Caddy stands in front of the tunnels' addresses: for every
   * one with traffic analytics on, else for the ones with rules.
   */
  private fronts(all: readonly Route[] | undefined = this.lastRoutes): boolean {
    return this.cfgs.length > 0 && (this.front() || !!all?.some((r) => r.rules && this.owner(r.hostname)));
  }

  /** Whether a route goes through tubd's Caddy on its way from a tunnel. */
  private frontedRoute(r: Route): boolean {
    return r.tub !== DASHBOARD_TUB && (this.front() || !!r.rules);
  }

  /** Whether some of the tunnels' addresses went through tubd's Caddy until a moment ago, so visitors still do. */
  private stillServes(all: readonly Route[]): boolean {
    return this.cfgs.length > 0 && all.some((r) => this.atCaddy.has(r.hostname) && this.owner(r.hostname));
  }

  /**
   * Why a password or a maintenance page can't be put on this address, if it
   * can't: the owner's own reverse proxy serves it, and only tubd's Caddy
   * applies the rules.
   */
  rulesRefusal(hostname: string): string | undefined {
    if(this.onFriend(hostname)||this.friendRecords[hostname])return 'shared proxies do not support local access rules';
    const p = this.proxyFor(hostname);
    if (p && p.kind !== 'direct') return `${hostname} is served by your own ${p.kind}, which tubd only gives routes to; set a password or maintenance page there, or move the address to a tunnel`;
    return undefined;
  }

  private get caddyName(): string {
    return `tubd-${this.id}-caddy`;
  }

  private get frontService(): string {
    return `http://${this.caddyName}:${FRONT_PORT}`;
  }

  /** Caddy's access log, on this machine (tubd's state folder has the same path on the host). */
  get trafficLog(): string {
    return path.join(this.caddyDir, 'logs', 'access.log');
  }

  /**
   * Brings tubd's Caddy in step with the routes. Returns whether it is in
   * front of the tunnels' addresses; when it can't start, they go to the
   * tubs straight and the direct addresses note why. `behind` comes with an
   * error that left Caddy as it is: whether it may still lack these routes.
   */
  private syncCaddy(all: readonly Route[]) {
    const next = this.caddyWork.then(() => this.updateCaddy(all));
    this.caddyWork = next.catch(() => {});
    return next;
  }

  // A leader can only use its own running Direct Caddy domain, never
  // someone else's reverse proxy, an account relay or new open ports.
  async fleetDomain() {
    if (!this.proxies.some(p => p.kind === 'direct')) return;
    return (await this.proxySummaries()).find(p => p.kind === 'direct' && p.connector === 'running' && !p.error)?.domain;
  }
  async fleetRoutes(routes: { hostname: string; socket: string; proof: string }[]) {
    const seen = new Set<string>();
    const fleet = routes.map(({ hostname, socket, proof }) => {
      if (!/^fleet-[a-f0-9]{24}\.sock$/.test(socket) || !/^[\w-]{43}$/.test(proof) ||
          this.proxyFor(hostname)?.kind !== 'direct' || this.lastRoutes.some(r => r.hostname === hostname) ||
          seen.has(hostname)) throw new TubError(409, 'This web address is unavailable.');
      seen.add(hostname);
      return { hostname, tub: '_fleet', paths: [], upstream: 'unix//etc/tubd-caddy/' + socket, fleetProof: proof };
    });
    this.fleet = fleet;
    const { error, behind } = await this.syncCaddy(this.lastRoutes);
    if (error && behind !== false) throw new TubError(503, 'Could not update the leader’s web proxy.');
  }

  private async updateCaddy(all: readonly Route[]): Promise<{ fronted: boolean; error?: string; behind?: boolean }> {
    const direct = this.proxies.filter((p) => p.kind === 'direct');
    const front = this.fronts(all);
    if (!front && !direct.length && !this.stillServes(all)) {
      // Traffic analytics turned off, or the last tunnel gone: Caddy has nothing left to do.
      if (this.caddyUp) await this.removeCaddy();
      this.caddyUp = false;
      this.caddyApplied = undefined;
      return { fronted: false };
    }
    try {
      const changed = await this.startCaddy(all);
      for (const p of direct) if (changed || p.error) await this.note(p, undefined);
      return { fronted: front };
    } catch (err) {
      const error = (err as Error).message;
      console.error(`tubd's Caddy: ${error}`);
      // It may well run: the tunnels stay the way they went.
      // One that failed or was removed before doesn't serve the file it left, even if that has these routes.
      if (err instanceof LeftAlone) return { fronted: front, error, behind: err.behind || (front && this.through === false) };
      for (const p of direct) await this.note(p, error);
      return { fronted: false, error };
    }
  }

  /**
   * What goes through the connectors and Caddy that wait for the owner: this
   * instance's tubs, and whether anything from elsewhere does. `direct`: they
   * include the Caddy of direct addresses, which a leader's nodes publish
   * through too, from whenever they connect. A container Docker gave no clear
   * answer about is looked at again, and counts while that fails (`unclear`:
   * the images they should run).
   */
  async heldTraffic(): Promise<{ tubs: string[]; elsewhere: boolean; direct: boolean; unclear?: string[] }> {
    const wanted = new Map(this.cfgs.filter((c) => !c.paused).map((c) => [this.container(c), c.relay ? this.frpcImage : this.image]));
    if (this.fronts() || this.proxies.some((p) => p.kind === 'direct')) wanted.set(this.caddyName, this.caddyImage);
    const unclear: string[] = [];
    for (const [name, want] of wanted) {
      if (!this.unclear.has(name)) continue;
      const found = await this.inspect(name, '{{.State.Running}} {{.Config.Image}}').catch(() => undefined);
      if (found) this.imageFor(name, found[1] ? { running: found[0] === 'true', image: found[1] } : undefined, want);
      else unclear.push(name);
    }
    const held = new Set([...unclear, ...(this.holds?.list() ?? []).filter((h) => h.part === 'addresses').map((h) => h.container)]);
    const caddy = held.has(this.caddyName);
    const direct = caddy && this.proxies.some((p) => p.kind === 'direct');
    // Until the routes are set there is no telling whose they are.
    let elsewhere = held.size > 0 && !this.routed || direct && this.fleet.length > 0;
    const tubs = new Set<string>();
    for (const r of this.lastRoutes) {
      if (r.tub === DASHBOARD_TUB) continue;
      const cfg = this.owner(r.hostname);
      const tunnel = cfg && (held.has(this.container(cfg)) || caddy && this.fronts() && this.frontedRoute(r));
      if (!tunnel && !(direct && this.proxyFor(r.hostname)?.kind === 'direct')) continue;
      // An address a friend's app answers on, through the relay here.
      if (r.tub === '_share') elsewhere = true;
      else tubs.add(r.tub);
    }
    // tubs.dev's frpc also carries public ports, which only its configuration names.
    if (this.cfgs.some((c) => c.relay && held.has(this.container(c)))) {
      const config = await readFile(path.join(this.frpcDir, 'frpc.toml'), 'utf8');
      for (const proxy of config.split(/(?=^\[\[proxies\]\])/m).filter((x) => /^type\s*=\s*"(tcp|udp)"/m.test(x))) {
        const tub = /"tub-([a-z0-9-]+)"/.exec(proxy)?.[1];
        if (tub) tubs.add(tub);
        else elsewhere = true;
      }
    }
    return { tubs: [...tubs], elsewhere, direct, ...(unclear.length && { unclear: unclear.map((name) => wanted.get(name)!) }) };
  }

  /** Moves the connectors and Caddy to their new images, once the owner agreed. Unlike init(), it says when that fails. */
  async finishHeld(): Promise<void> {
    for (const cfg of this.cfgs) await this.ensureConnector(cfg);
    const { error, behind } = await this.syncCaddy(this.lastRoutes);
    if (!error) {
      // They went past a Caddy that had failed, or missed a change: back in step, with the addresses only it may serve.
      if (this.routed && (this.routesDue || (this.fronts() && !this.through))) await this.enqueueRoutes();
      return;
    }
    // Without Caddy, the tunnels go to the tubs straight.
    if (behind === undefined) await this.enqueueRoutes().catch(() => undefined);
    throw new TubError(502, `tubd's Caddy: ${error}`);
  }

  private async removeCaddy(): Promise<void> {
    await this.docker(['rm', '-f', this.caddyName]).catch(() => undefined);
    this.imageFor(this.caddyName, undefined, this.caddyImage);
  }

  /**
   * tubd's own Caddy, on the edge network: in front of the tunnels'
   * addresses (with traffic analytics on), and on the machine's ports 80 and
   * 443 for direct addresses. Writes its configuration and starts it, has the
   * running one reload, or makes it again when the ports it needs changed.
   */
  private async startCaddy(all: readonly Route[]): Promise<boolean> {
    const direct = this.proxies.filter((p) => p.kind === 'direct');
    const front = this.fronts(all) || this.stillServes(all);
    if (!front && !direct.length) return false;
    this.caddyUp = true;
    const tubRoutes = all.filter(r => r.tub !== DASHBOARD_TUB && this.owner(r.hostname));
    const config = edgeCaddyConfig({
      front: front ? tubRoutes.filter(r => this.frontedRoute(r) || this.atCaddy.has(r.hostname)).map(r => ({ tub: r.tub, hostname: r.hostname, upstream: serviceOf(r),
        paths: (r.paths ?? []).map(x => ({ path: x.path, upstream: x.service })), rules: r.rules })) : undefined,
      direct: direct.length ? [
        ...direct.flatMap((p) => this.proxyRoutes(p, all.filter((r) => this.proxyFor(r.hostname) === p))),
        ...this.fleet.filter(r => this.proxyFor(r.hostname)?.kind === 'direct' && !all.some(other => r.hostname === other.hostname)),
      ] : undefined,
      email: direct.find((p) => p.email)?.email,
      log: this.front(),
    });
    const text = JSON.stringify(config, null, 2) + '\n';
    const ports = direct.length ? '80,443' : '';
    if (this.caddyApplied === ports + text) return false;
    this.caddyApplied = undefined;
    const etc = path.join(this.caddyDir, 'etc');
    const logs = path.join(this.caddyDir, 'logs');
    const file = path.join(etc, 'caddy.json');
    const same = (await readFile(file, 'utf8').catch(() => '')) === text;
    const name = this.caddyName;
    // Before the file is written: once it is, the change no longer shows, and Caddy would never reload for it.
    const [running, image = '', had = ''] = await this.inspect(name, '{{.State.Running}} {{.Config.Image}} {{index .Config.Labels "tubd.caddy.ports"}}', !same);
    await this.ensureNetwork().catch((err: Error) => {
      if (running !== 'true') throw err;
      this.unclear.add(name); // its image wasn't compared
      throw new LeftAlone(name, err, !same);
    });
    await mkdir(etc, { recursive: true });
    await mkdir(logs, { recursive: true });
    if (!same) {
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, text);
      await rename(tmp, file);
    }
    // Other ports need a new container anyway, so it takes the new image too.
    const want = this.imageFor(name, had === ports ? { running: running === 'true', image } : undefined, this.caddyImage);
    if (running && image === want && had === ports) {
      if (running !== 'true') await this.docker(['start', name]);
      else if (!same) await this.docker(['exec', name, 'caddy', 'reload', '--config', '/etc/tubd-caddy/caddy.json']);
      // While it is held, look again next time: the owner may have agreed.
      if (want === this.caddyImage) this.caddyApplied = ports + text;
      return !same || running !== 'true';
    }
    if (running) await this.docker(['rm', '-f', name]);
    this.connectorIps.delete(name);
    try {
      // tubd's state folder is mounted at the same path on the host, so these paths work for the Docker daemon too.
      await this.docker([
        'run', '-d', '--name', name, '--restart', 'unless-stopped',
        '--network', this.network, '--label', `tubd.instance=${this.id}`, '--label', `tubd.caddy.ports=${ports}`,
        ...(ports ? ['-p', '80:80', '-p', '443:443', '-p', '443:443/udp'] : []),
        '-v', `${etc}:/etc/tubd-caddy:ro`, '-v', `${logs}:/var/log/tubd-caddy`,
        '-v', `${path.join(this.caddyDir, 'data')}:/data`, '-v', `${path.join(this.caddyDir, 'config')}:/config`,
        this.caddyImage, 'caddy', 'run', '--config', '/etc/tubd-caddy/caddy.json',
      ]);
      this.caddyApplied = ports + text;
      return true;
    } catch (err) {
      // One that failed to start is left behind. When the name was taken, that container isn't this call's.
      if (!/container name .* is already in use/i.test((err as Error).message)) await this.docker(['rm', '-f', name]).catch(() => undefined);
      if (/port is already allocated|address already in use/i.test((err as Error).message)) {
        throw new TubError(409, 'ports 80 and 443 on this machine are already taken, by another web server or proxy: connect that one instead (Nginx Proxy Manager, Caddy or Traefik)');
      }
      throw err;
    }
  }

  private conflicts(cfg: TunnelConfig, tub: string, host: string, record: DnsRecord): boolean {
    if (host === cfg.zone.name && ['MX', 'TXT', 'CAA', 'NS', 'SOA'].includes(record.type)) return false;
    return !this.ours(cfg, tub, record);
  }

  private ours(cfg: TunnelConfig, tub: string, r: { type: string; content: string; comment?: string }): boolean {
    return r.type === 'CNAME' && r.content === this.target(cfg) && r.comment === recordComment(tub);
  }
}
