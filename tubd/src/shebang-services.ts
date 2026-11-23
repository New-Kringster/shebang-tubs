// Shebang services: MQTT and TURN that Braven hosts for tubs, tied to the
// owner's shebang account (services.shebang.pro).
//
// The owner connects once in Settings: an OAuth-shaped sign-in with PKCE,
// after which tubd holds an account key. A tub then asks in tub.yaml:
//
//   services: [mqtt, turn]
//
// and on deploy tubd gives it an app of its own on the account (named
// <tub>@<instance id>), writing the app's key and MQTT login into its .env.
// The app makes more MQTT logins and TURN credentials itself with its key.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

export const SERVICES = ['mqtt', 'turn'] as const;
export type ServiceId = (typeof SERVICES)[number];
export const isService = (v: unknown): v is ServiceId => SERVICES.includes(v as ServiceId);

export const SERVICES_URL = 'https://services.shebang.pro';
export const SERVICES_CALLBACK = '/v1/services/callback';
const PENDING_MS = 10 * 60_000;

/** What tubd writes into a tub's .env. */
export const SERVICES_ENV: Record<'app' | ServiceId, readonly string[]> = {
  app: ['SHEBANG_SERVICES_URL', 'SHEBANG_APP_ID', 'SHEBANG_APP_KEY'],
  mqtt: ['MQTT_URL', 'MQTT_WS_URL', 'MQTT_USERNAME', 'MQTT_PASSWORD', 'MQTT_TOPIC_PREFIX'],
  turn: ['SHEBANG_TURN_URL'],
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
};

interface Saved {
  key: string;
  email?: string;
  tier?: string;
  connectedAt: string;
}

export interface ServicesStatus {
  connected: boolean;
  url: string;
  email?: string;
  tier?: string;
  limits?: unknown;
  services: { id: ServiceId; env: readonly string[]; guide: string }[];
  appEnv: readonly string[];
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
  private pending = new Map<string, { verifier: string; origin: string; browser: string; at: number }>();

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

  /** The app name a tub gets: unique across the owner's instances. */
  appName(tub: string): string {
    return `${tub}@${this.instanceId()}`;
  }

  async status(): Promise<ServicesStatus> {
    const base = {
      url: this.url,
      services: SERVICES.map((id) => ({ id, env: SERVICES_ENV[id], guide: SERVICES_GUIDE[id] })),
      appEnv: SERVICES_ENV.app,
    };
    if (!this.saved) return { connected: false, ...base };
    // Refresh the tier (Braven may have approved the account); fall back to what we knew.
    const acct = await this.call<{ email?: string; tier?: string; limits?: unknown }>('GET', '/v1/account').catch(() => undefined);
    return { connected: true, ...base, email: acct?.email ?? this.saved.email, tier: acct?.tier ?? this.saved.tier, limits: acct?.limits };
  }

  /** Where to send the owner's browser to connect, and a value for the cookie that binds the flow to it. */
  start(origin: string): { url: string; browser: string } {
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.at > PENDING_MS) this.pending.delete(k);
    const state = randomBytes(18).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const browser = randomBytes(18).toString('base64url');
    this.pending.set(state, { verifier, origin, browser, at: now });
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
  async finish(code: string, state: string, browser: string | undefined): Promise<{ origin: string; email?: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || Date.now() - p.at > PENDING_MS || !browser || browser !== p.browser) {
      throw new TubError(400, 'this connection has expired or was started in another browser; start again');
    }
    const r = await this.call<{ key: string; account: { email?: string; tier?: string } }>('POST', '/v1/connect/token', { code, code_verifier: p.verifier }, false);
    // A key from an earlier connection is replaced: revoke it so it can't linger.
    if (this.saved) await this.call('DELETE', '/v1/account/key').catch(() => undefined);
    await this.save({ key: r.key, email: r.account.email, tier: r.account.tier, connectedAt: new Date().toISOString() });
    return { origin: p.origin, email: r.account.email };
  }

  /** Forgets the key and revokes it. Apps already made keep working. */
  async disconnect(): Promise<void> {
    if (!this.saved) return;
    await this.call('DELETE', '/v1/account/key').catch(() => undefined);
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
    return { id: r.app.id, env, created };
  }

  async release(tub: string): Promise<void> {
    if (!this.saved) return;
    await this.call('DELETE', `/v1/apps/${encodeURIComponent(this.appName(tub))}`).catch((e: TubError) => {
      if (e.status !== 404) throw e;
    });
  }

  private async save(s: Saved): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.saved = s;
  }

  private async call<T>(method: string, p: string, body?: unknown, withKey = true): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(this.url + p, {
        method,
        headers: { ...(withKey && this.saved ? { authorization: `Bearer ${this.saved.key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new TubError(502, `could not reach shebang services: ${(err as Error).message}`);
    }
    const out = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (res.status === 401 && withKey) throw new TubError(409, 'shebang services no longer accepts this instance\'s key: connect again in Settings');
    if (!res.ok) throw new TubError(res.status >= 500 ? 502 : res.status, `shebang services: ${out.error ?? res.status}`);
    return out;
  }
}
