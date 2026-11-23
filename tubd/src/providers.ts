// Sign-in providers for tubs. The owner connects each provider once (during
// onboarding or in Settings); after that, an agent names a provider in
// tub.yaml and tubd gives the tub its own credentials, written into the tub's
// .env, with no further input from anyone.
//
//   sherlock  shebang accounts. Nothing to connect: tubd registers an OAuth
//             client per tub through sherlock's open client registration.
//   clerk     nothing to connect either: tubd gives each tub its own Clerk
//             application through Clerk's keyless (accountless) API, and the
//             owner claims it into their Clerk account from the tub's page
//             when they want to keep it. Or the owner connects one Clerk
//             application of their own, which every tub then shares.
//   auth0     the owner clicks "Connect Auth0" and approves in Auth0 (the
//             device flow, as `auth0 login` does); tubd then makes itself a
//             machine-to-machine application with only the access it needs.
//             Or the owner enters such an application's keys by hand. tubd
//             creates one Auth0 application per tub and keeps its callback
//             URLs current.
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

export const PROVIDERS = ['sherlock', 'clerk', 'auth0'] as const;
export type ProviderId = (typeof PROVIDERS)[number];
export const isProvider = (v: unknown): v is ProviderId => PROVIDERS.includes(v as ProviderId);

export const SHERLOCK_ISSUER = 'https://auth.shebang.pro/auth/v1';

/** What tubd writes into a tub's .env for each provider, besides TUB_AUTH_PROVIDER. */
export const PROVIDER_ENV: Record<ProviderId, readonly string[]> = {
  sherlock: ['SHEBANG_AUTH_ISSUER', 'SHEBANG_AUTH_CLIENT_ID', 'SHEBANG_AUTH_CLIENT_SECRET'],
  clerk: ['CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY'],
  auth0: ['AUTH0_DOMAIN', 'AUTH0_ISSUER_BASE_URL', 'AUTH0_CLIENT_ID', 'AUTH0_CLIENT_SECRET'],
};

/** How an agent wires each provider. Served to agents by GET /v1/auth-providers. */
export const PROVIDER_GUIDE: Record<ProviderId, string> = {
  sherlock:
    'OpenID Connect against SHEBANG_AUTH_ISSUER (discovery at <issuer>/.well-known/openid-configuration). ' +
    'Authorization code flow with PKCE (S256), scope "openid email profile"; the client is confidential and ' +
    'authenticates with client_secret_post. Users sign in with a shebang account. Any OIDC library works ' +
    '(openid-client for Node). Redirect URIs are TUB_PUBLIC_URL plus each tub.yaml auth callback path; ' +
    'sherlock accepts https addresses and http://localhost only, so sign-in works once the tub is public, ' +
    'or from the host itself.',
  clerk:
    'Clerk SDKs read CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY (frameworks that expose keys to the browser ' +
    'want them renamed, for example NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: map them in compose.yaml). Unless the ' +
    'owner connected a Clerk application of their own (then every tub shares it and its users), each tub gets ' +
    'its own Clerk development application, which works on any address; the owner claims it from the tub\'s ' +
    'page to manage it in Clerk. Clerk handles callbacks itself; tub.yaml callbacks are ignored. Do not use ' +
    'Clerk\'s keyless mode in the app itself: the keys are already there.',
  auth0:
    'OpenID Connect against AUTH0_ISSUER_BASE_URL, or the Auth0 SDKs (express-openid-connect, @auth0/nextjs-auth0) ' +
    'with AUTH0_DOMAIN, AUTH0_CLIENT_ID and AUTH0_CLIENT_SECRET. Each tub has its own Auth0 application; tubd ' +
    'sets its callback URLs to TUB_PUBLIC_URL and the LAN address plus each tub.yaml auth callback path, and ' +
    'updates them when the tub gets or loses a public address. Sign-in methods are those of the Auth0 tenant.',
};

interface ClerkConfig {
  publishableKey: string;
  secretKey: string;
}
interface Auth0Config {
  domain: string;
  clientId: string;
  clientSecret: string;
}
interface Saved {
  default: ProviderId;
  /** Providers the owner turned on. sherlock needs no credentials, nor does Clerk with an app per tub. */
  enabled: ProviderId[];
  /** The owner's own Clerk application, shared by every tub. Without it each tub gets its own. */
  clerk?: ClerkConfig;
  auth0?: Auth0Config;
}

/** The public client of the Auth0 CLI, whose device flow lets a user grant Management API access to one of their tenants. */
export const AUTH0_CLI_CLIENT_ID = '2iZo3Uczt5LFHacKdM0zzgUO2eG2uDjT';
const AUTH0_LOGIN = 'https://auth0.auth0.com';
/** What Connect Auth0 asks for: enough to make tubd its own machine-to-machine application, and to replace an earlier one. */
const AUTH0_CONNECT_SCOPES = ['openid', 'read:clients', 'create:clients', 'delete:clients', 'create:client_grants'];
/** What tubd's own application may do: manage per-tub applications and turn sign-in methods on for them. */
export const AUTH0_TUBD_SCOPES = ['read:clients', 'create:clients', 'update:clients', 'delete:clients', 'read:connections', 'update:connections'];

export interface Auth0Connect {
  state: 'idle' | 'waiting' | 'connected' | 'failed';
  /** Where the owner approves, with the code filled in. */
  url?: string;
  code?: string;
  error?: string;
}

export interface ProviderStatus {
  id: ProviderId;
  enabled: boolean;
  /** Safe to show: the Clerk frontend API host, the Auth0 tenant domain, sherlock's issuer. */
  detail?: string;
  /** Clerk: whether every tub shares the owner's application (otherwise each tub gets its own). */
  shared?: boolean;
  env: readonly string[];
  guide: string;
}

export interface ProvidersStatus {
  default: ProviderId;
  providers: ProviderStatus[];
}

/** Credentials and settings a tub got; the client id is what tubd later updates or deletes. */
export interface Provisioned {
  env: Record<string, string>;
  client?: string;
  /** Clerk app per tub: where the owner takes the application into their Clerk account. */
  claimUrl?: string;
}

export interface ProvidersUpdate {
  default?: string;
  enabled?: string[];
  /** Keys of the owner's own Clerk application; `shared: false` goes back to an app per tub. */
  clerk?: { publishableKey?: string; secretKey?: string; shared?: boolean };
  auth0?: { domain?: string; clientId?: string; clientSecret?: string };
}

type Fetch = typeof fetch;

export class Providers {
  private readonly file: string;
  private readonly fetch: Fetch;
  private readonly sherlockIssuer: string;
  private readonly instanceId: () => string;
  /** A new instance: the two providers that need no setup. */
  private saved: Saved = { default: 'sherlock', enabled: ['sherlock', 'clerk'] };
  private login: Auth0Connect & { deviceCode?: string } = { state: 'idle' };

  constructor(stateDir: string, opts: { fetch?: Fetch; sherlockIssuer?: string; instanceId?: () => string } = {}) {
    this.file = path.join(stateDir, 'auth-providers.json');
    this.fetch = opts.fetch ?? fetch;
    this.sherlockIssuer = (opts.sherlockIssuer ?? SHERLOCK_ISSUER).replace(/\/$/, '');
    this.instanceId = opts.instanceId ?? (() => 'tubd');
  }

  async init(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    if (text) this.saved = JSON.parse(text) as Saved;
  }

  get default(): ProviderId {
    return this.saved.default;
  }
  enabled(id: ProviderId): boolean {
    return this.saved.enabled.includes(id);
  }

  status(): ProvidersStatus {
    const detail: Record<ProviderId, string | undefined> = {
      sherlock: this.sherlockIssuer,
      clerk: this.saved.clerk ? clerkFrontendApi(this.saved.clerk.publishableKey) : 'a new Clerk application for each tub',
      auth0: this.saved.auth0?.domain,
    };
    return {
      default: this.saved.default,
      providers: PROVIDERS.map((id) => ({
        id,
        enabled: this.enabled(id),
        detail: this.enabled(id) ? detail[id] : undefined,
        ...(id === 'clerk' ? { shared: this.saved.clerk !== undefined } : {}),
        env: ['TUB_AUTH_PROVIDER', ...PROVIDER_ENV[id]],
        guide: PROVIDER_GUIDE[id],
      })),
    };
  }

  /**
   * Turns providers on or off and stores their credentials, after checking
   * them against the provider. Blank secrets keep the stored ones.
   * `inUse` names tubs per provider; a provider tubs use can't be turned off.
   */
  async update(u: ProvidersUpdate, inUse: Partial<Record<ProviderId, string[]>> = {}): Promise<ProvidersStatus> {
    const next: Saved = structuredClone(this.saved);
    if (u.enabled) {
      const bad = u.enabled.filter((p) => !isProvider(p));
      if (bad.length) throw new TubError(400, `unknown sign-in provider ${bad.join(', ')} (use ${PROVIDERS.join(', ')})`);
      next.enabled = PROVIDERS.filter((p) => u.enabled!.includes(p));
    }
    for (const p of PROVIDERS) {
      if (!next.enabled.includes(p) && inUse[p]?.length) {
        throw new TubError(409, `${p} is used by ${inUse[p]!.join(', ')}; move those tubs to another provider first`);
      }
    }

    if (!next.enabled.includes('clerk') || u.clerk?.shared === false) {
      delete next.clerk;
    } else if (u.clerk?.publishableKey?.trim() || u.clerk?.secretKey?.trim()) {
      const pk = u.clerk.publishableKey?.trim() || next.clerk?.publishableKey || '';
      const sk = u.clerk.secretKey?.trim() || next.clerk?.secretKey || '';
      if (!pk || !sk) throw new TubError(400, 'Clerk needs the publishable key and the secret key of a Clerk application');
      await this.checkClerk(pk, sk);
      next.clerk = { publishableKey: pk, secretKey: sk };
    } else if (u.clerk?.shared === true && !next.clerk) {
      throw new TubError(400, 'enter the publishable key and the secret key of your Clerk application');
    }

    if (next.enabled.includes('auth0')) {
      const domain = normalizeAuth0Domain(u.auth0?.domain || next.auth0?.domain || '');
      const clientId = u.auth0?.clientId?.trim() || next.auth0?.clientId || '';
      const clientSecret = u.auth0?.clientSecret?.trim() || next.auth0?.clientSecret || '';
      if (!domain || !clientId || !clientSecret) {
        throw new TubError(400, 'connect Auth0, or enter the tenant domain and the client ID and secret of a machine-to-machine application');
      }
      const cfg = { domain, clientId, clientSecret };
      const changed = !next.auth0 || JSON.stringify(cfg) !== JSON.stringify(next.auth0);
      if (changed) await this.checkAuth0(cfg);
      next.auth0 = cfg;
    } else {
      delete next.auth0;
    }

    const def = u.default ?? next.default;
    if (!isProvider(def)) throw new TubError(400, `unknown sign-in provider ${def}`);
    next.default = next.enabled.includes(def) ? def : (next.enabled[0] ?? 'sherlock');
    if (!next.enabled.length) throw new TubError(400, 'keep at least one sign-in provider on');
    await this.commit(next);
    return this.status();
  }

  private async commit(next: Saved): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.saved = next;
  }

  // --- Connect Auth0 ---------------------------------------------------------

  /**
   * Starts Connect Auth0: the owner opens the returned link, signs in to Auth0,
   * picks a tenant and approves. tubd waits for that in the background, then
   * makes its own machine-to-machine application on the tenant and turns
   * Auth0 on. Poll auth0ConnectStatus() for the outcome.
   */
  async auth0Connect(): Promise<Auth0Connect> {
    const d = await this.json<{ device_code: string; user_code: string; verification_uri_complete: string; expires_in: number; interval?: number }>(
      'Auth0',
      `${AUTH0_LOGIN}/oauth/device/code`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: AUTH0_CLI_CLIENT_ID, scope: AUTH0_CONNECT_SCOPES.join(' '), audience: 'https://*.auth0.com/api/v2/' }),
      },
    );
    const login = { state: 'waiting' as const, url: d.verification_uri_complete, code: d.user_code, deviceCode: d.device_code };
    this.login = login;
    const deadline = Date.now() + d.expires_in * 1000;
    const wait = Math.max(d.interval ?? 5, 1) * 1000;
    const poll = async (): Promise<void> => {
      if (this.login !== login) return; // a newer attempt replaced this one
      if (Date.now() > deadline) return void (this.login = { state: 'failed', error: 'the Auth0 code expired; start again' });
      try {
        const token = await this.auth0DeviceToken(d.device_code);
        if (this.login !== login) return;
        if (!token) return void setTimeout(poll, wait).unref();
        await this.adoptAuth0(token);
        this.login = { state: 'connected' };
      } catch (err) {
        if (this.login === login) this.login = { state: 'failed', error: (err as Error).message };
      }
    };
    setTimeout(poll, wait).unref();
    return this.auth0ConnectStatus();
  }

  auth0ConnectStatus(): Auth0Connect {
    const { deviceCode: _, ...out } = this.login;
    return out;
  }

  /** The access token once the owner approved; undefined while they haven't yet. */
  private async auth0DeviceToken(deviceCode: string): Promise<string | undefined> {
    const res = await this.fetch(`${AUTH0_LOGIN}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: AUTH0_CLI_CLIENT_ID, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode }),
      signal: AbortSignal.timeout(20_000),
    });
    const b = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
    if (b.access_token) return b.access_token;
    if (b.error === 'authorization_pending' || b.error === 'slow_down') return undefined;
    if (b.error === 'access_denied') throw new TubError(400, 'the request was declined in Auth0');
    throw new TubError(502, `Auth0 answered ${res.status}: ${b.error_description ?? b.error ?? 'no token'}`);
  }

  /**
   * With the owner's short-lived token: makes tubd's own machine-to-machine
   * application on the tenant, grants it AUTH0_TUBD_SCOPES on the Management
   * API, deletes the one an earlier Connect made, and turns Auth0 on.
   */
  private async adoptAuth0(userToken: string): Promise<void> {
    const domain = auth0TenantDomain(userToken);
    const as = { domain, clientId: '', clientSecret: '' };
    const mark = this.instanceId();
    const earlier = (await this.auth0Call<{ client_id: string; client_metadata?: Record<string, string> }[]>(
      as, userToken, 'GET', '/clients?fields=client_id,client_metadata&per_page=100',
    )).filter((c) => c.client_metadata?.['shebang-tubd'] === mark);
    const app = await this.auth0Call<{ client_id: string; client_secret: string }>(as, userToken, 'POST', '/clients', {
      name: `shebang tubs (tubd-${mark})`,
      description: 'Creates an Auth0 application for each tub on a shebang tubs instance. Made by Connect Auth0.',
      app_type: 'non_interactive',
      grant_types: ['client_credentials'],
      token_endpoint_auth_method: 'client_secret_post',
      client_metadata: { 'shebang-tubd': mark },
    });
    try {
      await this.auth0Call(as, userToken, 'POST', '/client-grants', { client_id: app.client_id, audience: `https://${domain}/api/v2/`, scope: AUTH0_TUBD_SCOPES });
      const cfg = { domain, clientId: app.client_id, clientSecret: app.client_secret };
      // A new grant can take a moment to apply.
      for (let i = 0; ; i++) {
        try {
          await this.checkAuth0(cfg);
          break;
        } catch (err) {
          if (i >= 4) throw err;
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      const next: Saved = structuredClone(this.saved);
      next.auth0 = cfg;
      if (!next.enabled.includes('auth0')) next.enabled = PROVIDERS.filter((p) => p === 'auth0' || next.enabled.includes(p));
      await this.commit(next);
    } catch (err) {
      await this.auth0Call(as, userToken, 'DELETE', `/clients/${app.client_id}`).catch(() => undefined);
      throw err;
    }
    for (const c of earlier) await this.auth0Call(as, userToken, 'DELETE', `/clients/${c.client_id}`).catch(() => undefined);
  }

  // --- Clerk app per tub -----------------------------------------------------

  /** Whether the owner has claimed a tub's Clerk application into their Clerk account. */
  async clerkClaimed(secretKey: string): Promise<boolean> {
    const res = await this.fetch('https://api.clerk.com/v1/accountless_applications/complete', {
      method: 'POST',
      headers: { authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(20_000),
    }).catch((err: Error) => {
      throw new TubError(502, `could not reach Clerk: ${err.message}`);
    });
    if (res.status === 404) return false;
    if (res.ok) return true;
    throw new TubError(502, `Clerk answered ${res.status} when asked whether the application was claimed`);
  }

  /** New credentials for a tub. `redirects` are full callback URLs; `origins` the tub's addresses. */
  async provision(provider: ProviderId, tub: string, redirects: string[], origins: string[]): Promise<Provisioned> {
    if (!this.enabled(provider)) {
      throw new TubError(409, `tub.yaml asks for ${provider}, which is not connected on this instance (Settings > Sign-in providers)`);
    }
    const env: Record<string, string> = { TUB_AUTH_PROVIDER: provider };
    if (provider === 'clerk') {
      const c = this.saved.clerk;
      if (c) return { env: { ...env, CLERK_PUBLISHABLE_KEY: c.publishableKey, CLERK_SECRET_KEY: c.secretKey } };
      const app = await this.json<{ publishable_key: string; secret_key: string; claim_url: string; api_keys_url?: string }>(
        'Clerk',
        'https://api.clerk.com/v1/accountless_applications',
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ source: 'shebang-tubs' }),
        },
      );
      return {
        client: /\/apps\/(app_[A-Za-z0-9]+)/.exec(app.api_keys_url ?? '')?.[1],
        claimUrl: app.claim_url,
        env: { ...env, CLERK_PUBLISHABLE_KEY: app.publishable_key, CLERK_SECRET_KEY: app.secret_key },
      };
    }
    if (provider === 'sherlock') {
      const c = await this.registerSherlock(tub, sherlockRedirects(redirects));
      return {
        client: c.client_id,
        env: { ...env, SHEBANG_AUTH_ISSUER: this.sherlockIssuer, SHEBANG_AUTH_CLIENT_ID: c.client_id, SHEBANG_AUTH_CLIENT_SECRET: c.client_secret },
      };
    }
    const a = this.saved.auth0!;
    const token = await this.auth0Token(a);
    const c = await this.auth0Call<{ client_id: string; client_secret: string }>(a, token, 'POST', '/clients', {
      name: `tub ${tub}`,
      description: `shebang tub ${tub}, managed by tubd`,
      app_type: 'regular_web',
      oidc_conformant: true,
      token_endpoint_auth_method: 'client_secret_post',
      grant_types: ['authorization_code', 'refresh_token'],
      callbacks: redirects,
      allowed_logout_urls: origins,
      web_origins: origins,
      client_metadata: { 'shebang-tub': tub },
    });
    try {
      // New applications made through the API have no sign-in methods; give
      // them every connection the tenant has.
      const conns = await this.auth0Call<{ id: string }[]>(a, token, 'GET', '/connections?fields=id&per_page=100');
      for (const conn of conns) {
        await this.auth0Call(a, token, 'PATCH', `/connections/${conn.id}/clients`, [{ client_id: c.client_id, status: true }]);
      }
    } catch (err) {
      await this.auth0Call(a, token, 'DELETE', `/clients/${c.client_id}`).catch(() => undefined);
      throw err;
    }
    return {
      client: c.client_id,
      env: {
        ...env,
        AUTH0_DOMAIN: a.domain,
        AUTH0_ISSUER_BASE_URL: `https://${a.domain}`,
        AUTH0_CLIENT_ID: c.client_id,
        AUTH0_CLIENT_SECRET: c.client_secret,
      },
    };
  }

  /**
   * Points an existing client at new addresses. Returns new env values when
   * the provider can't edit a client (sherlock registers a new one), or
   * nothing when the env stays as it is.
   */
  async readdress(provider: ProviderId, tub: string, client: string | undefined, redirects: string[], origins: string[]): Promise<Provisioned | undefined> {
    if (provider === 'clerk') return undefined;
    if (provider === 'sherlock') return this.provision('sherlock', tub, redirects, origins);
    if (!client) return this.provision('auth0', tub, redirects, origins);
    const a = this.requireAuth0();
    const token = await this.auth0Token(a);
    await this.auth0Call(a, token, 'PATCH', `/clients/${client}`, { callbacks: redirects, allowed_logout_urls: origins, web_origins: origins });
    return undefined;
  }

  /** Deletes a client tubd created for a tub, where the provider allows it. */
  async release(provider: ProviderId, tub: string, client: string | undefined): Promise<void> {
    if (provider !== 'auth0' || !client || !this.saved.auth0) return;
    const a = this.saved.auth0;
    const token = await this.auth0Token(a);
    const c = await this.auth0Call<{ client_metadata?: Record<string, string> }>(a, token, 'GET', `/clients/${client}?fields=client_metadata`).catch(
      () => undefined,
    );
    // Only an application tubd made for this tub.
    if (c?.client_metadata?.['shebang-tub'] === tub) await this.auth0Call(a, token, 'DELETE', `/clients/${client}`);
  }

  // --- provider calls --------------------------------------------------------

  private async json<T>(what: string, url: string, init: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      throw new TubError(502, `could not reach ${what}: ${(err as Error).message}`);
    }
    const text = await res.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = text;
    }
    if (!res.ok) {
      const b = body as { message?: string; error_description?: string; error?: string; errors?: { message?: string; long_message?: string }[] } | undefined;
      const msg = b?.errors?.[0]?.long_message ?? b?.errors?.[0]?.message ?? b?.error_description ?? b?.message ?? b?.error ?? String(res.status);
      throw new TubError(res.status === 401 || res.status === 403 ? 400 : 502, `${what} answered ${res.status}: ${msg}`);
    }
    return body as T;
  }

  private async checkClerk(pk: string, sk: string): Promise<void> {
    const pkMode = /^pk_(test|live)_/.exec(pk)?.[1];
    const skMode = /^sk_(test|live)_/.exec(sk)?.[1];
    if (!pkMode || !clerkFrontendApi(pk)) throw new TubError(400, 'that is not a Clerk publishable key (pk_test_... or pk_live_...)');
    if (!skMode) throw new TubError(400, 'that is not a Clerk secret key (sk_test_... or sk_live_...)');
    if (pkMode !== skMode) throw new TubError(400, 'the publishable key and the secret key are from different Clerk instances (test and live)');
    await this.json('Clerk', 'https://api.clerk.com/v1/users?limit=1', { headers: { authorization: `Bearer ${sk}` } });
  }

  private async checkAuth0(a: Auth0Config): Promise<void> {
    const token = await this.auth0Token(a);
    // Proves the scopes tubd needs for reading; creating is proved by the first tub.
    await this.auth0Call(a, token, 'GET', '/clients?fields=client_id&per_page=1');
    await this.auth0Call(a, token, 'GET', '/connections?fields=id&per_page=1');
  }

  private requireAuth0(): Auth0Config {
    if (!this.saved.auth0) throw new TubError(409, 'Auth0 is not connected on this instance');
    return this.saved.auth0;
  }

  private async auth0Token(a: Auth0Config): Promise<string> {
    const r = await this.json<{ access_token: string }>('Auth0', `https://${a.domain}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', client_id: a.clientId, client_secret: a.clientSecret, audience: `https://${a.domain}/api/v2/` }),
    });
    return r.access_token;
  }

  private auth0Call<T>(a: Auth0Config, token: string, method: string, p: string, body?: unknown): Promise<T> {
    return this.json<T>('Auth0', `https://${a.domain}/api/v2${p}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private registerSherlock(tub: string, redirects: string[]): Promise<{ client_id: string; client_secret: string }> {
    if (!redirects.length) {
      throw new TubError(409, 'sherlock needs an https address or http://localhost to send users back to: make the tub public, or set TUBD_HOST_ADDRESS=localhost');
    }
    return this.json('sherlock', `${this.sherlockIssuer}/oauth/clients/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: tub,
        redirect_uris: redirects,
        token_endpoint_auth_method: 'client_secret_post',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
  }
}

/** The tenant domain an Auth0 Management API token is for, from its audience. */
export function auth0TenantDomain(token: string): string {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { aud?: string | string[] };
    for (const aud of [payload.aud ?? []].flat()) {
      const u = new URL(aud);
      if (u.pathname === '/api/v2/' && /^[a-z0-9.-]+$/.test(u.hostname)) return u.hostname;
    }
  } catch {
    // fall through
  }
  throw new TubError(502, 'Auth0 returned a token for no tenant');
}

/** The frontend API host a Clerk publishable key encodes, if it is one. */
export function clerkFrontendApi(pk: string): string | undefined {
  const m = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(pk.trim());
  if (!m) return undefined;
  const host = Buffer.from(m[1], 'base64').toString('utf8');
  return /^[a-z0-9.-]+\$$/.test(host) ? host.slice(0, -1) : undefined;
}

function normalizeAuth0Domain(d: string): string {
  const host = d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (host && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) throw new TubError(400, 'enter the Auth0 domain, such as my-tenant.us.auth0.com');
  return host;
}

/** sherlock accepts https redirect URIs, and http only for localhost. */
export function sherlockRedirects(redirects: string[]): string[] {
  return redirects.filter((r) => {
    const u = new URL(r);
    return u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname);
  });
}

/** Full callback URLs and origins for a tub's addresses. */
export function tubAuthUrls(bases: string[], callbacks: string[]): { redirects: string[]; origins: string[] } {
  return { redirects: bases.flatMap((b) => callbacks.map((c) => b + c)), origins: bases };
}
