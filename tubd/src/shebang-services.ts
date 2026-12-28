// Shebang services: MQTT, TURN and email that Braven hosts for tubs, tied to the
// owner's shebang account (services.shebang.pro).
//
// The owner connects once in Settings: an OAuth-shaped sign-in with PKCE,
// after which tubd holds an account key. A tub then asks in tub.yaml:
//
//   services: [mqtt, turn, email]
//
// and on deploy tubd gives it an app of its own on the account (named
// <tub>@<instance id>), writing the app's key and MQTT login into its .env.
// The app makes more MQTT logins and TURN credentials itself with its key.
//
// Public accounts get hosted MESH. App services and tubs.dev relays require
// beta access.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

export const SERVICES = ['mqtt', 'turn', 'email'] as const;
export type ServiceId = (typeof SERVICES)[number];
export const isService = (v: unknown): v is ServiceId => SERVICES.includes(v as ServiceId);

export const SERVICES_URL = 'https://services.shebang.pro';
/** What tubd says when the account is not in the beta. */
export const BETA_NEEDED = 'Shebang services are in beta: enter your access code in Settings > Shebang services (or ask Braven to let your shebang account in)';
export const SERVICES_CALLBACK = '/v1/services/callback';
const PENDING_MS = 10 * 60_000;

/** What tubd writes into a tub's .env. */
export const SERVICES_ENV: Record<'app' | ServiceId, readonly string[]> = {
  app: ['SHEBANG_SERVICES_URL', 'SHEBANG_APP_ID', 'SHEBANG_APP_KEY'],
  mqtt: ['MQTT_URL', 'MQTT_WS_URL', 'MQTT_USERNAME', 'MQTT_PASSWORD', 'MQTT_TOPIC_PREFIX'],
  turn: ['SHEBANG_TURN_URL'],
  email: ['SHEBANG_EMAIL_URL'],
};

export const SERVICES_GUIDE: Record<ServiceId, string> = {
  mqtt:
    'An MQTT broker for the tub. Connect to MQTT_URL (mqtts://, TLS on 8883) from servers and devices, or MQTT_WS_URL ' +
    '(wss://) from browsers, with MQTT_USERNAME and MQTT_PASSWORD. The app can use only topics under MQTT_TOPIC_PREFIX ' +
    '(apps/<app id>/); everything else is refused. Never send MQTT_PASSWORD to a browser: for a browser or a device, ' +
    'POST {SHEBANG_SERVICES_URL}/v1/mqtt/logins with Authorization: Bearer SHEBANG_APP_KEY and a JSON body ' +
    '{label?, ttl? (seconds), topics? (filters relative to the prefix, such as "rooms/42/#"), access? ("read" or "readwrite")} ' +
    'to get {username, password, wsUrl, topicPrefix}; DELETE /v1/mqtt/logins/<username> removes one. No traffic limit.',
  turn:
    'A TURN server for WebRTC. When a client is about to connect, the server side POSTs SHEBANG_TURN_URL with ' +
    'Authorization: Bearer SHEBANG_APP_KEY and {ttl? (seconds, default 3600)} and passes the answer\'s iceServers to ' +
    'new RTCPeerConnection({iceServers}). Never give SHEBANG_APP_KEY to a browser. Free accounts get 3 relayed sessions ' +
    'per app at once at 500 kbit/s each; approved accounts have no limit.',
  email:
    'Sending mail. The server side POSTs SHEBANG_EMAIL_URL with Authorization: Bearer SHEBANG_APP_KEY and ' +
    '{to (an address or a list), subject, text and/or html, replyTo?, fromName?} and gets {id, sent, remainingToday}. ' +
    'It goes out from shebang\'s address as "<fromName or the tub\'s name> via shebang"; replyTo takes the replies. ' +
    'Free accounts send to 100 recipients a day (10 per message), approved 2000; past that, 429 with retryAfter seconds. ' +
    '501 or 404 means shebang has not turned email on yet: use the owner\'s own mail provider then (a shared key, see keys).',
};

/** public: the shebang account only. beta: the services too. */
export type ServicesAccess = 'public' | 'beta';

interface Saved {
  key: string;
  email?: string;
  tier?: string;
  /** As shebang services last said; absent from services before the beta gate, which let everyone in. */
  access?: ServicesAccess;
  connectedAt: string;
}

export interface ServicesStatus {
  avatar?: string;
  /** The connected account is the one the owner asking signs in with. Absent when it isn't, or services didn't say whose picture it sent. */
  sameAccount?: true;
  connected: boolean;
  url: string;
  email?: string;
  tier?: string;
  /** Whether the connected account is in the beta; public accounts need an access code first. */
  access?: ServicesAccess;
  limits?: unknown;
  services: { id: ServiceId; env: readonly string[]; guide: string }[];
  appEnv: readonly string[];
}

/** Whether a name can be the instance's on tubs.dev, as shebang services sees it. */
export interface RelayCheck {
  name: string;
  hostname: string;
  available: boolean;
  /** invalid, reserved, offensive, taken, limit */
  reason?: string;
  message?: string;
}

/**
 * A relay as connected. Since shebang services 0.2.0 it runs on frp: tubd's
 * frpc logs in to frps with this user and token (derived, so asking again
 * gives the same one). The whole frpc configuration comes from
 * `frpcConfig`; tubd never builds it.
 */
interface PortMapping {
  name: string; protocol: 'tcp' | 'udp'; tub: string; service: string;
  address?: string; remotePort?: number; online?: boolean;
}

export interface RelayConnection {
  name: string;
  domain: string;
  hostname: string;
  frp: { serverAddr: string; serverPort: number; user: string; token: string };
}

export interface RelayRoute {
  hostname: string;
  service: string;
  tub: string;
  /** Prefixes under the hostname that go elsewhere: /_shebang/ to tubd, for web analytics. */
  paths?: { path: string; service: string }[];
}

/** A tub's analytics site on shebang services: beacons for it go to `collect` with the site id. */
export interface AnalyticsSite {
  site: string;
  hostnames: string[];
  collect: string;
}

/** Web analytics collected by shebang services, for this instance's tubs. */
export interface AnalyticsApi {
  /** Turns it on for a tub, or updates its hostnames; the site id stays. */
  register(tub: string, hostnames: string[]): Promise<AnalyticsSite>;
  /** The tub's report (`query`: range=24h|7d|30d|90d&tz=minutes east of UTC). */
  report(tub: string, query: string): Promise<unknown>;
  /** Each registered tub with its last 24 hours and live visitors. */
  summary(): Promise<{ sites: { tub: string; site: string; visitors24h: number; pageviews24h: number; live: number }[] }>;
  /** Turns it off for a tub and deletes what was collected. */
  forget(tub: string): Promise<void>;
  /** The same for every tub of the instance. */
  forgetAll(): Promise<void>;
}

/** The relay as frps sees it: healthy (some proxy online), inactive (none), or unknown (with error). */
export interface RelayHealth {
  status?: string;
  connections?: number;
  edges?: { colo: string; since?: string }[];
  routes?: (RelayRoute & { online?: boolean })[];
  suspended?: boolean;
  error?: string;
}

/** The tubs.dev relay calls, for the Edge. */
export interface RelayApi {
  check(name: string, instance: string): Promise<RelayCheck>;
  create(name: string, instance: string): Promise<RelayConnection>;
  health(name: string): Promise<RelayHealth>;
  hostname(name: string, hostname: string): Promise<{ hostname: string; available: boolean; reason?: string; message?: string }>;
  setRoutes(name: string, routes: RelayRoute[]): Promise<void>;
  /** The relay's whole frpc.toml, token, routes and ports included. Fetch it again after any change. */
  frpcConfig(name: string): Promise<string>;
  remove(name: string): Promise<void>;
}

/** A one-time key for a machine to join the account's tubs mesh (Headscale): single-use, valid for an hour. */
export interface MeshKey {
  loginServer: string;
  authKey: string;
  expiresAt: string;
  ephemeral: boolean;
}

/** A machine on the account's mesh. `hostname` is what the machine reported (TS_HOSTNAME); `name` gets a suffix on a clash. */
export interface MeshNode {
  controlStale?: boolean;
  network?: string;
  project?: { name: string; part: string; place?: string };
  disabled?: boolean;
  id: string;
  name: string;
  hostname: string;
  addresses: string[];
  online: boolean;
  lastSeen?: string;
  createdAt?: string;
  /** What the owner's other machines call it, such as notes-sunny.mesh.internal. */
  dnsName?: string;
}

/** One limit on the owner's shebang services account, and how much of it is used. */
export interface UsageItem {
  id: string;
  /** What it counts: "Mesh machines", "tubs.dev addresses". */
  label: string;
  /** How much is used, when anyone counts it. */
  used?: number;
  /** The most allowed; null: no limit. */
  limit?: number | null;
  /** A word on what the numbers mean, or the limit when it is a rate rather than a count. */
  note?: string;
  /** Counted only on this instance (the owner's other instances use the same allowance). */
  local?: boolean;
}

export interface ServicesUsage {
  tier?: string;
  /** Approved accounts have no limits beyond safety caps. */
  unlimited: boolean;
  items: UsageItem[];
  /** shebang services counts it all itself (GET /v1/account/usage); otherwise tubd counted what it can see. */
  source: 'services' | 'tubd';
}

interface MeshTopology {
  networks?: { name: string; color?: string; isolated: boolean; subnet?: string; defaultDeny?: boolean; enforce?: boolean }[];
  rules?: { from: string; to: string; ports: string[]; strict?: boolean }[];
}

export interface MeshList extends MeshTopology {
  loginServer: string;
  /** A safety cap on machines per account, the same on every tier (waiting keys count). */
  limit: number | null;
  /** Shebang's relay: traffic that can't go direct is capped per account; direct connections are unlimited. */
  relay?: { capKbps: number };
  nodes: MeshNode[];
  /** The domain machines answer to: tubs.internal on the tubs mesh, mesh.internal on the mesh hub. */
  domain?: string;
}

/**
 * Joining shebang's mesh hub: a one-time code for one machine, and the
 * shebang-mesh build to run (its address and SHA-256, from services itself).
 */
export interface HubJoin {
  headName?: string;
  server: string;
  code: string;
  /** The client build: an https address, or local:<file> for one in this tubd's image (its own head). */
  client: { url: string; sha256: string };
  /** On this instance's own head: the head's network, which the sidecar joins, and the agent's address there. */
  head?: { network: string; endpoint: string };
}

/** The mesh hub (shebang's own WireGuard network, services 0.7): machines join with codes and are named by them. */
export interface HubMeshApi {
  /** Puts the network `network` in place and makes a single-use code for a machine named `name` on it. */
  join(name: string, network: string, tubInstance?: string): Promise<HubJoin>;
  list(): Promise<MeshList>;
  remove(id: string): Promise<void>;
}

interface HubView extends MeshTopology {
  limits: { machines: number | null; rateKbps?: number };
  dns?: { domain: string };
  nodes: { id: string; name: string; kind: string; address: string; hostname?: string; online: boolean; controlStale?: boolean; lastHandshakeAt?: string; dnsName?: string; network?: string; project?: MeshNode['project']; disabled?: boolean }[];
}

/** Keep the membership and access rules for the network map. Exclude hub management data. */
export function meshTopology(v: HubView): Pick<MeshList, 'nodes' | 'networks' | 'rules'> {
  return {
    ...(v.networks && { networks: v.networks.map(({ name, color, isolated, subnet, defaultDeny, enforce }) => ({ name, ...(color && { color }), isolated, ...(subnet && { subnet }), ...(defaultDeny && { defaultDeny }), ...(enforce && { enforce }) })) }),
    ...(v.rules && { rules: v.rules.map(({ from, to, ports, strict }) => ({ from, to, ports, ...(strict && { strict }) })) }),
    nodes: v.nodes.filter(n => n.kind === 'device').map(n => ({
      id: n.id, name: n.name, hostname: n.hostname ?? n.name,
      addresses: [n.address], online: n.online,
      ...(n.controlStale && { controlStale: true }),
      ...(n.disabled && { disabled: true }),
      ...(n.network && { network: n.network }),
      ...(n.project && { project: n.project }),
      ...(n.lastHandshakeAt && { lastSeen: n.lastHandshakeAt }),
      dnsName: n.dnsName ?? `${n.name}.${v.dns?.domain ?? 'mesh.internal'}`,
    })),
  };
}

/** tubs mesh calls: a private network across the owner's machines, joined with keys from the account. */
export interface MeshApi {
  key(): Promise<MeshKey>;
  list(): Promise<MeshList>;
  remove(id: string): Promise<void>;
}

export interface ProvisionedApp {
  id: string;
  env: Record<string, string>;
  /** Whether this call made the app (a failed deploy deletes it again). */
  created: boolean;
}

type Fetch = typeof fetch;

export class ShebangServices {
  private readonly file: string;
  private readonly url: string;
  private readonly fetch: Fetch;
  private readonly instanceId: () => string;
  private readonly clientName: string;
  private saved?: Saved;
  private portrait?: { sub: string; until: number; result: Promise<string | null | undefined> };
  private pending = new Map<string, { verifier: string; origin: string; back?: string; browser: string; at: number }>();

  constructor(stateDir: string, opts: { url?: string; fetch?: Fetch; instanceId?: () => string; clientName?: string } = {}) {
    this.file = path.join(stateDir, 'shebang-services.json');
    this.url = (opts.url ?? SERVICES_URL).replace(/\/$/, '');
    this.fetch = opts.fetch ?? fetch;
    this.instanceId = opts.instanceId ?? (() => 'tubd');
    this.clientName = opts.clientName ?? 'shebang tubs';
  }

  async init(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    if (text) this.saved = JSON.parse(text) as Saved;
  }

  get connected(): boolean {
    return !!this.saved;
  }

  /** Connected, and the account is in the beta, as far as tubd last heard. */
  get beta(): boolean {
    return !!this.saved && this.saved.access !== 'public';
  }

  /** shebang services' address (its hub's server, as tubs' records name it). */
  get address(): string {
    return this.url;
  }

  /** The app name a tub gets: unique across the owner's instances. */
  async relayAppUsage() {
    const data=await this.call<{apps:{id:string;emails24h?:number;inboxes?:number;mqtt?:{logins:number};limits?:'none'|{turnSessions:number;turnKbps:number}}[]}>('GET','/v1/apps?usage=1');
    return data.apps.map(({id,mqtt,limits,emails24h,inboxes})=>({id,logins:mqtt?.logins,emails24h,inboxes,
      ...(limits==='none'?{unlimited:true}:limits?{sessions:limits.turnSessions,kbps:limits.turnKbps}:{})}));
  }

  appName(tub: string): string {
    return `${tub}@${this.instanceId()}`;
  }

  /** A dashboard session can outlive its sign-in photo. A separate Services
   * connection is usable only when it proves it belongs to the same subject.
   * null means removed, undefined means keep the sign-in snapshot. */
  async ownerAvatar(sub: string): Promise<string | null | undefined> {
    const key = this.saved?.key;
    if (!key) return;
    if (this.portrait?.sub !== sub || this.portrait.until <= Date.now()) {
      const result = this.fetch(this.url + '/v1/account?profile=1', {
        headers: { authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(1500),
      }).then(async res => {
        if (!res.ok) return;
        const profile = await res.json();
        const url = profile.avatar_url;
        if (profile.avatar_sub === sub && (url === null || typeof url === 'string')) return url;
      }).catch(() => undefined);
      this.portrait = { sub, until: Date.now() + 60_000, result };
    }
    const url = await this.portrait.result;
    return this.saved?.key === key ? url : undefined;
  }

  /** With `isOwner`, which knows the ID of the account the owner signs in with, the picture and whose it is come too. */
  async status(isOwner?: (sub: string) => boolean): Promise<ServicesStatus> {
    const base = {
      url: this.url,
      services: SERVICES.map((id) => ({ id, env: SERVICES_ENV[id], guide: SERVICES_GUIDE[id] })),
      appEnv: SERVICES_ENV.app,
    };
    if (!this.saved) return { connected: false, ...base };
    // Refresh the tier and access (Braven may have approved the account or let it in); fall back to what we knew.
    const { key } = this.saved;
    const acct = await this.call<{ email?: string; tier?: string; access?: ServicesAccess; limits?: unknown; avatar_sub?: string; avatar_url?: string }>('GET', isOwner ? '/v1/account?profile=1' : '/v1/account').catch(() => undefined);
    if (this.saved?.key !== key) return this.status(isOwner); // connected to another account meanwhile, or to none
    if (acct) await this.remember(acct);
    return { connected: true, ...base, ...(isOwner && acct?.avatar_url ? { avatar: acct.avatar_url } : {}),
      ...(isOwner && acct?.avatar_sub && isOwner(acct.avatar_sub) ? { sameAccount: true as const } : {}), email: this.saved.email, tier: this.saved.tier, access: this.saved.access ?? 'beta', limits: acct?.limits };
  }

  /**
   * Lets the connected account into the beta with an access code from
   * Braven. A wrong code is 400, and too many wrong ones 429, as services says.
   */
  async redeem(code: string): Promise<ServicesStatus> {
    if (!this.saved) throw new TubError(409, 'connect your shebang account first');
    const acct = await this.call<{ email?: string; tier?: string; access?: ServicesAccess }>('POST', '/v1/account/access-code', { code });
    await this.remember(acct);
    return this.status();
  }

  /** Keeps what services said about the account, writing only when it changed. */
  private async remember(acct: { email?: string; tier?: string; access?: ServicesAccess }): Promise<void> {
    if (!this.saved) return;
    const next = { ...this.saved, ...(acct.email ? { email: acct.email } : {}), ...(acct.tier ? { tier: acct.tier } : {}), ...(acct.access ? { access: acct.access } : {}) };
    if (next.email !== this.saved.email || next.tier !== this.saved.tier || next.access !== this.saved.access) await this.save(next);
  }

  /**
   * Where to send the owner's browser to connect, and a value for the cookie
   * that binds the flow to it. `back` is the dashboard page to return to
   * (a #/ hash), Settings by default.
   */
  start(origin: string, back?: string): { url: string; browser: string } {
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.at > PENDING_MS) this.pending.delete(k);
    const state = randomBytes(18).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const browser = randomBytes(18).toString('base64url');
    this.pending.set(state, { verifier, origin, back: back && /^#\/[a-z0-9/-]*$/.test(back) ? back : undefined, browser, at: now });
    const q = new URLSearchParams({
      client_name: `${this.clientName} (${this.instanceId()})`,
      redirect_uri: origin + SERVICES_CALLBACK,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return { url: `${this.url}/v1/connect?${q}`, browser };
  }

  /** Exchanges the code for an account key and keeps it. Returns the dashboard address to go back to. */
  async finish(code: string, state: string, browser: string | undefined): Promise<{ origin: string; back?: string; email?: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || Date.now() - p.at > PENDING_MS || !browser || browser !== p.browser) {
      throw new TubError(400, 'this connection has expired or was started in another browser; start again');
    }
    const r = await this.call<{ key: string; account: { email?: string; tier?: string; access?: ServicesAccess } }>('POST', '/v1/connect/token', { code, code_verifier: p.verifier }, false);
    // A key from an earlier connection is replaced: revoke it so it can't linger.
    if (this.saved) await this.call('DELETE', '/v1/account/key').catch(() => undefined);
    await this.save({ key: r.key, email: r.account.email, tier: r.account.tier, ...(r.account.access ? { access: r.account.access } : {}), connectedAt: new Date().toISOString() });
    return { origin: p.origin, back: p.back, email: r.account.email };
  }

  /** Forgets the key and revokes it. Apps already made keep working. */
  async disconnect(): Promise<void> {
    if (!this.saved) return;
    await this.call('DELETE', '/v1/account/key').catch(() => undefined);
    this.portrait = undefined;
    this.saved = undefined;
    await rm(this.file, { force: true });
  }

  /**
   * Makes sure the tub has its app, and returns what goes in its .env. An
   * existing app's secrets are only sent when it is created, so when the
   * tub's .env lacks them (`haveSecrets` false) the app's key and login are
   * rotated to get fresh ones.
   */
  async provision(tub: string, uses: ServiceId[], haveSecrets: boolean): Promise<ProvisionedApp> {
    if (!this.saved) throw new TubError(409, 'tub.yaml asks for shebang services: connect shebang services in Settings first');
    const name = this.appName(tub);
    type AppBody = { app: { id: string; mqtt: { url: string; wsUrl: string; topicPrefix: string } }; created?: boolean; key?: string; mqtt?: { username: string; password: string } };
    let r = await this.call<AppBody>('PUT', `/v1/apps/${encodeURIComponent(name)}`);
    const created = !!r.created;
    if (!r.key && !haveSecrets) r = { ...r, ...(await this.call<AppBody>('POST', `/v1/apps/${encodeURIComponent(name)}/rotate`)) };
    const env: Record<string, string> = { SHEBANG_SERVICES_URL: this.url, SHEBANG_APP_ID: r.app.id };
    if (r.key) env.SHEBANG_APP_KEY = r.key;
    if (uses.includes('mqtt')) {
      Object.assign(env, { MQTT_URL: r.app.mqtt.url, MQTT_WS_URL: r.app.mqtt.wsUrl, MQTT_TOPIC_PREFIX: r.app.mqtt.topicPrefix });
      if (r.mqtt) Object.assign(env, { MQTT_USERNAME: r.mqtt.username, MQTT_PASSWORD: r.mqtt.password });
    }
    if (uses.includes('turn')) env.SHEBANG_TURN_URL = `${this.url}/v1/turn/credentials`;
    if (uses.includes('email')) env.SHEBANG_EMAIL_URL = `${this.url}/v1/email`;
    return { id: r.app.id, env, created };
  }

  /**
   * Tells shebang services which account owns the app a sign-in client belongs
   * to (POST /v1/oauth-apps/owner). `owned` is an app someone already owns.
   * `off` is no connected account, or a server without the call or not set up
   * for it. Anything else throws, saying only the status: the body holds the
   * secret, so redirects and plain http to another machine are refused, and
   * the server's words are not passed on.
   */
  async recordAppOwner(client: { id: string; secret: string }): Promise<'recorded' | 'owned' | 'off'> {
    if (!this.saved) return 'off';
    const { protocol, hostname } = new URL(this.url);
    if (protocol !== 'https:' && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname)) throw new TubError(400, 'a sign-in secret is only sent to shebang services over https');
    const res = await this.send('POST', '/v1/oauth-apps/owner', { client_id: client.id, client_secret: client.secret }, true, 'error');
    if (res.status === 200) return 'recorded';
    if (res.status === 404 || res.status === 501) return 'off';
    if (res.status === 409 && ((await res.json().catch(() => null)) as { reason?: unknown } | null)?.reason === 'owned') return 'owned';
    throw new TubError(res.status, `shebang services answered ${res.status} when asked to record the app's owner`);
  }

  async release(tub: string): Promise<void> {
    if (!this.saved) return;
    await this.call('DELETE', `/v1/apps/${encodeURIComponent(this.appName(tub))}`).catch((e: TubError) => {
      if (e.status !== 404) throw e;
    });
  }

  /** The tubs.dev relay, through the connected account. */
  async setAppServices(disabled: string[]) {
    await this.call('PUT', '/v1/tubs/services', { instance: this.instanceId(), disabled });
  }

  async relayPorts(name: string, ports?: PortMapping[]) {
    if (!this.beta) throw new TubError(403, BETA_NEEDED);
    const url = '/v1/relay/' + encodeURIComponent(name);
    return this.call<{ports:PortMapping[]}>(ports ? 'PUT' : 'GET', url + (ports ? '/ports' : ''),
      ports && { ports: ports.map(({name, protocol, tub, service}) => ({name, protocol, tub, service})) });
  }

  readonly relay: RelayApi = {
    check: (name, instance) => this.call<RelayCheck>('GET', `/v1/relay/names/${encodeURIComponent(name)}?instance=${encodeURIComponent(instance)}`),
    create: async (name, instance) => {
      try {
        return await this.call<RelayConnection>('PUT', `/v1/relay/${encodeURIComponent(name)}`, { instance });
      } catch (err) {
        throw err instanceof TubError && err.status === 409 ? new TubError(409, err.message.replace(/^shebang services: /, '')) : err;
      }
    },
    health: (name) => this.call<RelayHealth>('GET', `/v1/relay/${encodeURIComponent(name)}`).catch((e: Error) => ({ error: e.message })),
    hostname: (name, hostname) => this.call('GET', `/v1/relay/${encodeURIComponent(name)}/hostnames/${encodeURIComponent(hostname)}`),
    setRoutes: async (name, routes) => {
      try {
        await this.call('PUT', `/v1/relay/${encodeURIComponent(name)}/routes`, { routes });
      } catch (err) {
        throw err instanceof TubError && err.status === 409 ? new TubError(409, err.message.replace(/^shebang services: /, '')) : err;
      }
    },
    frpcConfig: (name) => this.call<string>('GET', `/v1/relay/${encodeURIComponent(name)}/frpc.toml`, undefined, true, 'text'),
    remove: async (name) => {
      await this.call('DELETE', `/v1/relay/${encodeURIComponent(name)}`).catch((e: TubError) => {
        if (e.status !== 404) throw e;
      });
    },
  };

  /** tubs mesh, through the connected account. */
  /**
   * What the account may use and has used. shebang services answers this
   * itself once it has GET /v1/account/usage; until then tubd puts it
   * together from the account, its apps and the mesh, and counts tubs.dev
   * addresses on this instance (`relayAddresses`).
   */
  async usage(relayAddresses: number, opts: { meshHub?: boolean } = {}): Promise<ServicesUsage> {
    const own = await this.call<{ tier?: string; items?: UsageItem[] }>('GET', '/v1/account/usage').catch(() => undefined);
    if (own?.items) return { tier: own.tier, unlimited: own.tier !== undefined && own.tier !== 'free', items: own.items, source: 'services' };
    if (!this.beta) return { tier: 'free', unlimited: false, source: 'tubd', items: [
      { id: 'relay-addresses', label: 'tubs.dev addresses', used: relayAddresses, limit: 1, local: true },
      { id: 'relay-speed', label: 'Relay speed', note: '10 Mbit/s shared by all paths' },
    ] };
    const [acct, apps, mesh] = await Promise.all([
      this.call<{ tier?: string; limits?: unknown }>('GET', '/v1/account').catch(() => undefined),
      this.call<{ apps: unknown[] }>('GET', '/v1/apps').catch(() => undefined),
      (opts.meshHub ? this.hub : this.mesh).list().catch(() => undefined),
    ]);
    const tier = acct?.tier ?? this.saved?.tier;
    const free = tier === undefined || tier === 'free';
    const items: UsageItem[] = [];
    if (mesh) items.push({ id: 'mesh', label: 'Mesh machines', used: mesh.nodes.length, limit: mesh.limit, note: mesh.limit === null ? 'No device quota' : 'Account device quota' });
    items.push({ id: 'relay-addresses', label: 'tubs.dev addresses', used: relayAddresses, limit: free ? 300 : null, local: true, note: free ? 'Across up to 10 instances' : undefined });
    items.push({ id: 'relay-ports', label: 'tubs.dev ports', limit: free ? 2 : null, local: true, note: 'TCP and UDP ports on edge.tubs.dev' });
    if (apps) items.push({ id: 'apps', label: 'Apps', used: apps.apps.length, limit: 50, note: 'Tubs using MQTT, TURN, email or webhooks' });
    items.push({ id: 'relay-speed', label: 'Relay speed', note: free ? '10 Mbit/s per tubs.dev address' : 'No cap' });
    if (mesh?.relay) items.push({ id: 'mesh-relay', label: 'Mesh relay speed', note: `${Math.round(mesh.relay.capKbps / 1000)} Mbps shared across relayed connections. Direct connections are uncapped.` });
    items.push({ id: 'turn', label: 'TURN', note: free ? '3 relayed sessions per app at once, 500 kbit/s each' : 'No limit' });
    items.push({ id: 'mqtt', label: 'MQTT', note: 'No traffic limit; 1,000 logins per app' });
    items.push({ id: 'email', label: 'Email', note: free ? '100 recipients a day, up to 10 per message' : '2,000 recipients a day, up to 50 per message' });
    return { tier, unlimited: !free, items, source: 'tubd' };
  }

  /** Web analytics collected by shebang, through the connected account. */
  readonly analytics: AnalyticsApi = {
    register: (tub, hostnames) => this.call<AnalyticsSite>('PUT', `/v1/analytics/${encodeURIComponent(this.instanceId())}/${encodeURIComponent(tub)}`, { hostnames }),
    report: (tub, query) => this.call('GET', `/v1/analytics/${encodeURIComponent(this.instanceId())}/${encodeURIComponent(tub)}?${query}`),
    summary: () => this.call('GET', `/v1/analytics/${encodeURIComponent(this.instanceId())}`),
    forget: async (tub) => {
      await this.call('DELETE', `/v1/analytics/${encodeURIComponent(this.instanceId())}/${encodeURIComponent(tub)}`);
    },
    forgetAll: async () => {
      await this.call('DELETE', `/v1/analytics/${encodeURIComponent(this.instanceId())}`);
    },
  };

  readonly mesh: MeshApi = {
    key: async () => {
      try {
        return await this.call<MeshKey>('POST', '/v1/mesh/keys', { ephemeral: false });
      } catch (err) {
        throw err instanceof TubError && err.status === 409 ? new TubError(409, err.message.replace(/^shebang services: /, '')) : err;
      }
    },
    list: () => this.call<MeshList>('GET', '/v1/mesh'),
    remove: async (id) => {
      await this.call('DELETE', `/v1/mesh/nodes/${encodeURIComponent(id)}`).catch((e: TubError) => {
        if (e.status !== 404) throw e;
      });
    },
  };

  /** The mesh hub, through the connected account. */
  manageHub(method: string, path: string, body?: unknown) {
    return this.call(method, '/v1/hub' + path, body);
  }

  readonly hub: HubMeshApi = {
    join: async (name, network, tubInstance) => {
      await this.call('PUT', `/v1/hub/networks/${encodeURIComponent(network)}`, { description: 'Tubs from shebang tubs: each tub with a web app is a machine here' });
      const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
      const file = `shebang-mesh-linux-${arch}`;
      const sums = await this.call<string>('GET', '/hub/dl/SHA256SUMS', undefined, false, 'text');
      const sha256 = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((f) => f[1] === file)?.[0];
      if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) throw new TubError(502, `shebang services has no ${file} to run`);
      const c = await this.call<{ code: string }>('POST', '/v1/hub/codes', { network, name, deviceType: 'tub', tubInstance, uses: 1, ttlMinutes: 60 });
      return { server: this.url, code: c.code, client: { url: `${this.url}/hub/dl/${file}`, sha256 } };
    },
    list: async () => {
      const v = await this.call<HubView>('GET', '/v1/hub');
      return {
        loginServer: this.url,
        limit: v.limits.machines,
        ...(v.limits.rateKbps ? { relay: { capKbps: v.limits.rateKbps } } : {}),
        domain: v.dns?.domain ?? 'mesh.internal',
        ...meshTopology(v),
      };
    },
    remove: async (id) => {
      await this.call('DELETE', `/v1/hub/nodes/${encodeURIComponent(id)}`).catch((e: TubError) => {
        if (e.status !== 404) throw e;
      });
    },
  };

  private async save(s: Saved): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    if (this.saved?.key !== s.key) this.portrait = undefined;
    this.saved = s;
  }

  /** One request to shebang services; a failure to connect is a 502. */
  private async send(method: string, p: string, body?: unknown, withKey = true, redirect?: 'error'): Promise<Response> {
    try {
      return await this.fetch(this.url + p, {
        method,
        headers: { ...(withKey && this.saved ? { authorization: `Bearer ${this.saved.key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        ...(redirect ? { redirect } : {}),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new TubError(502, `could not reach shebang services: ${(err as Error).message}`);
    }
  }

  private async call<T>(method: string, p: string, body?: unknown, withKey = true, as: 'json' | 'text' = 'json'): Promise<T> {
    const res = await this.send(method, p, body, withKey);
    if (as === 'text' && res.ok) return (await res.text()) as T;
    const out = (await res.json().catch(() => ({}))) as T & { error?: string; reason?: string };
    if (res.status === 401 && withKey) throw new TubError(409, 'shebang services no longer accepts this instance\'s key: connect again in Settings');
    // Out of the beta (never in, or taken out): remember it, so the dashboard asks for an access code.
    if (res.status === 403 && out.reason === 'beta') {
      if (this.saved && this.saved.access !== 'public') await this.save({ ...this.saved, access: 'public' }).catch(() => undefined);
      throw new TubError(403, BETA_NEEDED);
    }
    if (!res.ok) throw new TubError(res.status >= 500 ? 502 : res.status, `shebang services: ${out.error ?? res.status}`);
    return out;
  }
}
