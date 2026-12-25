// Sign-in providers for tubs. The owner connects each provider once (during
// onboarding or in Settings); after that, an agent names a provider in
// tub.yaml and tubd gives the tub its own credentials, written into the tub's
// .env, with no further input from anyone.
//
//   sherlock  shebang accounts. Nothing to connect: tubd registers an OAuth
//             client per tub through sherlock's open client registration.
//             It is one of the Shebang services, so it is offered only once the
//             owner agreed to them (consent.ts).
//   clerk     nothing to connect either: tubd gives each tub its own Clerk
//             application through Clerk's keyless (accountless) API, and the
//             owner claims it into their Clerk account from the tub's page
//             when they want to keep it. Or the owner connects one Clerk
//             application of their own, which every tub then shares.
//   custom    tubd connects nothing: the agent builds sign-in into the tub
//             itself (its own users and sessions, in the tub's database).
//             tubd gives the tub a secret of its own to sign sessions with.
import { randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

export const PROVIDERS = ['sherlock', 'clerk', 'custom'] as const;
export type ProviderId = (typeof PROVIDERS)[number];
export const isProvider = (v: unknown): v is ProviderId => PROVIDERS.includes(v as ProviderId);

export const SHERLOCK_ISSUER = 'https://auth.shebang.pro/auth/v1';

/** What tubd writes into a tub's .env for each provider, besides TUB_AUTH_PROVIDER. */
export const PROVIDER_ENV: Record<ProviderId, readonly string[]> = {
  sherlock: ['SHEBANG_AUTH_ISSUER', 'SHEBANG_AUTH_CLIENT_ID', 'SHEBANG_AUTH_CLIENT_SECRET'],
  clerk: ['CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY'],
  custom: ['TUB_AUTH_SECRET'],
};

/** How an agent wires each provider. Served to agents by GET /v1/auth-providers. */
export const PROVIDER_GUIDE: Record<ProviderId, string> = {
  sherlock:
    'OpenID Connect against SHEBANG_AUTH_ISSUER (discovery at <issuer>/.well-known/openid-configuration). ' +
    'Authorization code flow with PKCE (S256), scope "openid profile"; the client is confidential and ' +
    'authenticates with client_secret_post. Users sign in with their shebang account; call it that in the app. An app gets a name, ' +
    'a picture and an ID (sub): key users by sub, and don\'t ask for or rely on the email. Any OIDC library works ' +
    '(openid-client for Node). Redirect URIs are TUB_PUBLIC_URL plus each tub.yaml auth callback path; ' +
    'sherlock accepts https addresses and http://localhost only, so sign-in works once the tub is public, ' +
    'or from the host itself. Required: an account page in the app with at least sign-out and account deletion ' +
    '(use the account frame at <issuer origin>/embed/account), named in tub.yaml as account: /settings/account; ' +
    'tubd refuses the deploy without it. To let several tubs recognise the same person, give them the same suite: ' +
    'auth: { provider: shebang, suite: my-suite }. shebang-tubs guide accounts has the details.',
  clerk:
    'Clerk SDKs read CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY (frameworks that expose keys to the browser ' +
    'want them renamed, for example NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: map them in compose.yaml). Unless the ' +
    'owner connected a Clerk application of their own (then every tub shares it and its users), each tub gets ' +
    'its own Clerk development application, which works on any address; the owner claims it from the tub\'s ' +
    'page to manage it in Clerk. Clerk handles callbacks itself; tub.yaml callbacks are ignored. Do not use ' +
    'Clerk\'s keyless mode in the app itself: the keys are already there.',
  custom:
    'tubd connects no identity service: build sign-in into the tub itself. Keep users and sessions in the ' +
    'tub\'s own database (your own tables, or a library such as Better Auth, Auth.js or Lucia), so they travel ' +
    'with the tub when it is exported. TUB_AUTH_SECRET is a random secret of this tub alone, kept across ' +
    'updates and exports: sign session cookies or tokens with it. Hash passwords with argon2id or scrypt, ' +
    'never store them plain, and set cookies HttpOnly, Secure and SameSite=Lax. Use TUB_PUBLIC_URL for links ' +
    'and redirects. tub.yaml callbacks are ignored. Say in the tub\'s README how the first user is made.',
};

interface ClerkConfig {
  publishableKey: string;
  secretKey: string;
}
interface Saved {
  default: ProviderId;
  /** Providers the owner turned on. sherlock needs no credentials, nor does Clerk with an app per tub. */
  enabled: ProviderId[];
  /** The owner's own Clerk application, shared by every tub. Without it each tub gets its own. */
  clerk?: ClerkConfig;
  /** 2 since Auth0 went and custom came. */
  version?: number;
}

interface TestUser { id: string; email: string; name: string | null; created_at: string; expires_at: string }

/** A link that signs a browser in to a tub as one of its test users. */
export interface TestLogin {
  /** Open it within five minutes: it starts at `start` and ends signed in to the app. */
  url: string;
  linkExpiresAt: string;
  user: { id: string; email: string; name: string | null; expiresAt: string };
  start: string;
}

export interface ProviderStatus {
  id: ProviderId;
  enabled: boolean;
  /** Safe to show: the Clerk frontend API host, sherlock's issuer. */
  detail?: string;
  /** Clerk: whether every tub shares the owner's application (otherwise each tub gets its own). */
  shared?: boolean;
  /** Sherlock: off because the owner has not agreed to Shebang services. */
  blocked?: boolean;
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
  /** A new sherlock client that joined the app of the one the tub had, so it is the same app. */
  joined?: true;
}

export interface ProvidersUpdate {
  default?: string;
  enabled?: string[];
  /** Keys of the owner's own Clerk application; `shared: false` goes back to an app per tub. */
  clerk?: { publishableKey?: string; secretKey?: string; shared?: boolean };
}

type Fetch = typeof fetch;

export class Providers {
  private readonly file: string;
  private readonly fetch: Fetch;
  private readonly sherlockIssuer: string;
  private readonly instanceId: () => string;
  /** Whether the owner agreed to Shebang services; Sherlock is one of them. */
  private readonly consent: () => boolean;
  /** A new instance: every provider, as none needs setting up. */
  private saved: Saved = { default: 'sherlock', enabled: ['sherlock', 'clerk', 'custom'], version: 2 };

  constructor(stateDir: string, opts: { fetch?: Fetch; sherlockIssuer?: string; instanceId?: () => string; consent?: () => boolean } = {}) {
    this.file = path.join(stateDir, 'auth-providers.json');
    this.fetch = opts.fetch ?? fetch;
    this.sherlockIssuer = (opts.sherlockIssuer ?? SHERLOCK_ISSUER).replace(/\/$/, '');
    this.instanceId = opts.instanceId ?? (() => 'tubd');
    this.consent = opts.consent ?? (() => true);
  }

  async init(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    if (!text) return;
    const saved = JSON.parse(text) as Saved & { auth0?: unknown; enabled: string[]; default: string };
    if (saved.version !== 2) {
      // From before 0.18: Auth0 is gone, and custom is on unless the owner turns it off.
      delete saved.auth0;
      saved.enabled = PROVIDERS.filter((p) => p === 'custom' || saved.enabled.includes(p));
      if (!isProvider(saved.default) || !saved.enabled.includes(saved.default)) saved.default = saved.enabled[0] ?? 'sherlock';
      saved.version = 2;
    }
    this.saved = saved as Saved;
  }

  /** The default for new tubs: the saved one, or the first that is on when that one is blocked. */
  get default(): ProviderId {
    if (this.enabled(this.saved.default)) return this.saved.default;
    return PROVIDERS.find((p) => this.enabled(p)) ?? this.saved.default;
  }
  /** Sherlock without the owner's agreement to Shebang services. */
  private blocked(id: ProviderId): boolean {
    return id === 'sherlock' && !this.consent();
  }
  enabled(id: ProviderId): boolean {
    return this.saved.enabled.includes(id) && !this.blocked(id);
  }

  status(): ProvidersStatus {
    const detail: Record<ProviderId, string | undefined> = {
      sherlock: this.sherlockIssuer,
      clerk: this.saved.clerk ? clerkFrontendApi(this.saved.clerk.publishableKey) : 'a new Clerk application for each tub',
      custom: 'built into each tub',
    };
    return {
      default: this.default,
      providers: PROVIDERS.map((id) => ({
        id,
        enabled: this.enabled(id),
        ...(this.blocked(id) ? { blocked: true } : {}),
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
      // Sherlock can't be turned on without the agreement; while blocked, an update leaves it as it was.
      const want = (p: ProviderId) => (this.blocked(p) ? this.saved.enabled.includes(p) : u.enabled!.includes(p));
      if (u.enabled.includes('sherlock') && this.blocked('sherlock') && !this.saved.enabled.includes('sherlock')) {
        throw new TubError(409, 'Sign-in with the shebang account is one of the Shebang services: agree to them first (Settings > Shebang services)');
      }
      next.enabled = PROVIDERS.filter(want);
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

    const def = u.default ?? next.default;
    if (!isProvider(def)) throw new TubError(400, `unknown sign-in provider ${def}`);
    next.default = next.enabled.includes(def) ? def : (next.enabled[0] ?? 'sherlock');
    if (!next.enabled.filter((p) => !this.blocked(p)).length) throw new TubError(400, 'keep at least one sign-in provider on');
    await this.commit(next);
    return this.status();
  }

  private async commit(next: Saved): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.saved = next;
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
  async provision(provider: ProviderId, tub: string, redirects: string[], origins: string[], old?: OldClient): Promise<Provisioned> {
    if (this.blocked(provider)) {
      throw new TubError(409, `tub.yaml asks for ${provider}, one of the Shebang services, which the owner has not agreed to on this instance; use clerk or custom, or ask the owner to agree in Settings > Shebang services`);
    }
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
      const joined = await this.keepUsers(tub, old, c);
      return {
        client: c.client_id,
        ...(joined ? { joined } : {}),
        env: { ...env, SHEBANG_AUTH_ISSUER: this.sherlockIssuer, SHEBANG_AUTH_CLIENT_ID: c.client_id, SHEBANG_AUTH_CLIENT_SECRET: c.client_secret },
      };
    }
    // custom: nothing to connect, only a secret of the tub's own.
    return { env: { ...env, TUB_AUTH_SECRET: randomBytes(32).toString('base64url') } };
  }

  /**
   * Points an existing client at new addresses. Returns new env values when
   * the provider can't edit a client (sherlock registers a new one), or
   * nothing when the env stays as it is. `old` is the client the tub signs
   * in with now: the new one joins its app, so users keep their IDs.
   */
  async readdress(provider: ProviderId, tub: string, client: string | undefined, redirects: string[], origins: string[], old?: OldClient): Promise<Provisioned | undefined> {
    if (provider === 'sherlock') return this.provision('sherlock', tub, redirects, origins, old);
    return undefined;
  }

  /**
   * The sign-in client a tub's .env holds, if it is one this instance's
   * shebang account can be asked about: never a secret for one server sent to
   * another.
   */
  oldSherlockClient(env: Map<string, string>): { id: string; secret: string } | undefined {
    const id = env.get('SHEBANG_AUTH_CLIENT_ID');
    const secret = env.get('SHEBANG_AUTH_CLIENT_SECRET');
    const issuer = env.get('SHEBANG_AUTH_ISSUER')?.replace(/\/$/, '');
    if (!id || !secret || (issuer && issuer !== this.sherlockIssuer)) return undefined;
    return { id, secret };
  }

  /**
   * Joins a newly registered client to the old one's app. Anything that can
   * lose users stops with one message that holds no detail from the answer.
   * Says whether the new client is now part of the old one's app.
   */
  private async keepUsers(tub: string, old: OldClient | undefined, added: { client_id: string; client_secret: string }): Promise<true | undefined> {
    if (!old) return undefined;
    const stop = () => new TubError(502, `Couldn't keep ${tub}'s users at its new address. Nothing changed. Try the deploy again.`);
    // Only the status or the network error is logged: no secret, nothing the server said.
    const why = (reason: string) => console.error(`${tub}: could not join the new sign-in client to the old one: ${reason}`);
    const result = await this.joinSherlock(old, { id: added.client_id, secret: added.client_secret }).catch((e: Error) => {
      why(e.message);
      throw stop();
    });
    if (result === 'unknown' && !old.unknownOk) {
      why('the account server does not know the old client');
      throw stop();
    }
    return result === 'joined' ? true : undefined;
  }

  /**
   * Adds a client to the app of `old`, so both share one set of user IDs
   * (sherlock's /oauth/v1/app/clients). 'unsupported' is a server without
   * the call; 'unknown' is one that doesn't know `old`.
   */
  async joinSherlock(old: { id: string; secret: string }, added: { id: string; secret: string }): Promise<'joined' | 'unsupported' | 'unknown'> {
    let res: Response;
    try {
      res = await this.fetch(`${new URL(this.sherlockIssuer).origin}/oauth/v1/app/clients`, {
        method: 'POST',
        headers: { authorization: basicAuth(old), 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: added.id, client_secret: added.secret }),
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new TubError(502, `could not reach the shebang account: ${(err as Error).message}`);
    }
    const text = await res.text().catch(() => '');
    if (res.status === 200) {
      // Joined only if the answer lists the added client.
      let listed: unknown[] = [];
      try {
        listed = (JSON.parse(text) as { clients?: { client_id?: unknown }[] }).clients?.map((c) => String(c?.client_id).toLowerCase()) ?? [];
      } catch {}
      if (listed.includes(added.id.toLowerCase())) return 'joined';
      throw new TubError(502, 'the shebang account answered 200 without the added client');
    }
    if (res.status === 404) return 'unsupported';
    if (res.status === 401) return 'unknown';
    throw new TubError(502, `the shebang account answered ${res.status} when asked to join two clients`);
  }

  /**
   * Makes the suite the client's app is in exactly that app and those of
   * `siblings` (client IDs), with this name, and turns it on; without a name,
   * turns it off (sherlock's /oauth/v1/suite). It changes the suite the
   * caller is in, so who calls matters: see syncSuites. Never throws.
   */
  async syncSuite(client: { id: string; secret: string }, suite: string | undefined, siblings: string[], signal: AbortSignal = AbortSignal.timeout(SUITE_TIMEOUT)): Promise<{ answer: SuiteAnswer; note?: string }> {
    const r = await this.suiteCall(suite === undefined ? 'DELETE' : 'PUT', client, signal, suite === undefined ? undefined : { name: suite, apps: siblings });
    // Done only if the answer says so: a suite that is on, or one that isn't.
    const answer = r.answer === 'ok' && (r.suite?.on === true) !== (suite !== undefined) ? 'failed' : r.answer;
    const note = suite === undefined ? undefined : suiteNote(answer, suite);
    return { answer, ...(note ? { note } : {}) };
  }

  /** The suite the client's app is in, on or off. `apps` names each app the same way to every client in the suite. Never throws. */
  async viewSuite(client: { id: string; secret: string }, signal: AbortSignal = AbortSignal.timeout(SUITE_TIMEOUT)): Promise<{ answer: SuiteAnswer; suite?: SuiteView }> {
    const { answer, suite } = await this.suiteCall('GET', client, signal);
    return { answer, ...(suite ? { suite } : {}) };
  }

  private async suiteCall(method: 'GET' | 'PUT' | 'DELETE', client: { id: string; secret: string }, signal: AbortSignal, body?: { name: string; apps: string[] }): Promise<{ answer: SuiteAnswer; suite?: SuiteView }> {
    // Only the status or the network error is logged: no secret, nothing the server said.
    const refuse = (answer: SuiteAnswer, why: string) => {
      console.error(`could not ${body ? `change the suite "${body.name}"` : method === 'GET' ? 'read a suite' : 'turn a suite off'}: ${why}`);
      return { answer };
    };
    let res: Response;
    try {
      res = await this.fetch(`${new URL(this.sherlockIssuer).origin}/oauth/v1/suite`, {
        method,
        headers: { authorization: basicAuth(client), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal,
      });
    } catch (err) {
      return refuse('failed', `could not reach the shebang account: ${(err as Error).message}`);
    }
    if (res.status === 404) return { answer: 'unsupported' };
    const said = (await res.json().catch(() => undefined)) as { suite?: { name?: unknown; on?: unknown; apps?: { client_id?: unknown }[] } | null; error?: unknown } | undefined;
    if (res.status === 200 && said?.suite === null) return { answer: 'ok' };
    if (res.status === 200 && said?.suite && Array.isArray(said.suite.apps)) {
      return { answer: 'ok', suite: { name: String(said.suite.name), on: said.suite.on === true, apps: said.suite.apps.map((a) => String(a?.client_id)).sort() } };
    }
    const refusal = SUITE_REFUSALS.find((r) => r === said?.error);
    if (res.status === 401) return refuse('unknown', 'the shebang account does not know the client');
    return refuse(refusal && (res.status === 403 || res.status === 409) ? refusal : 'failed', `the shebang account answered ${res.status}`);
  }

  /** Deletes a client tubd created for a tub, where the provider allows it. None of today's do. */
  async release(_provider: string, _tub: string, _client: string | undefined): Promise<void> {}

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

  /**
   * A sign-in link for a test user of a tub's sherlock app: an account that
   * signs in to this app alone, made and used with the app's own client
   * credentials (sherlock's /oauth/v1/test-users). Reuses the newest test
   * user with at least ten minutes left unless `fresh`; makes room by
   * deleting the oldest when the app already has its ten.
   */
  async sherlockTestLogin(client: { id: string; secret: string }, start: string, opts: { fresh?: boolean; now?: number } = {}): Promise<TestLogin> {
    const base = `${new URL(this.sherlockIssuer).origin}/oauth/v1/test-users`;
    const headers = { authorization: `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString('base64')}`, 'content-type': 'application/json' };
    const call = <T>(method: string, url: string, body?: unknown) =>
      this.json<T>('sherlock', url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }).catch((e: TubError) => {
        if (/answered 404: (Not Found|404)$/.test(e.message)) throw new TubError(501, 'sherlock does not offer test users yet (it needs the shebang account release with test users)');
        throw e;
      });
    const now = opts.now ?? Date.now();
    const { test_users: users = [], limit = 10 } = await call<{ test_users?: TestUser[]; limit?: number }>('GET', base);
    const live = users.filter((u) => Date.parse(u.expires_at) - now > 10 * 60_000).sort((a, b) => b.created_at.localeCompare(a.created_at));
    let user = opts.fresh ? undefined : live[0];
    if (!user) {
      if (users.length >= limit) {
        const oldest = [...users].sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
        await call('DELETE', `${base}/${encodeURIComponent(oldest.id)}`);
      }
      user = await call<TestUser>('POST', base, { name: 'Test user' });
    }
    const link = await call<{ url: string; expires_at: string }>('POST', `${base}/${encodeURIComponent(user.id)}/sign-in`, { start_url: start });
    return { url: link.url, linkExpiresAt: link.expires_at, user: { id: user.id, email: user.email, name: user.name, expiresAt: user.expires_at }, start };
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

const SUITE_REFUSALS = ['no_owner', 'different_owner', 'turned_off_by_owner', 'in_another_suite'] as const;
/** 'unsupported': a server without the calls. 'unknown': it doesn't know the client that called, which was deleted. */
export type SuiteAnswer = 'ok' | 'unsupported' | 'unknown' | 'failed' | (typeof SUITE_REFUSALS)[number];
export interface SuiteView { name: string; on: boolean; apps: string[] }
/** The most a deploy waits for all its suite calls together. */
export const SUITE_TIMEOUT = 20_000;

/** What a deploy says about a suite that is not as its tub.yaml asks. */
export function suiteNote(answer: SuiteAnswer, suite: string): string | undefined {
  switch (answer) {
    case 'turned_off_by_owner': return `Suite "${suite}" is off. Its owner turned it off at auth.shebang.pro/account.`;
    case 'no_owner': return `Suite "${suite}" needs Shebang services connected in Settings.`;
    case 'different_owner': return `Suite "${suite}" needs all its tubs to have the same owner. Deploy each one again with Shebang services connected in Settings.`;
    case 'in_another_suite': return `Suite "${suite}" can't take a tub whose app is in another suite. Take it out of that suite first.`;
    case 'unknown':
    case 'failed': return `Suite "${suite}" couldn't be updated. The next deploy tries again.`;
    default: return undefined;
  }
}

/** A client's credentials over HTTP Basic, each half percent-encoded as OAuth asks. */
const basicAuth = (c: { id: string; secret: string }): string => `Basic ${Buffer.from(`${encodeURIComponent(c.id)}:${encodeURIComponent(c.secret)}`).toString('base64')}`;

/** The client a tub signs in with now. `unknownOk`: the server not knowing it is no reason to stop. */
export interface OldClient {
  id: string;
  secret: string;
  unknownOk?: boolean;
}

/** The frontend API host a Clerk publishable key encodes, if it is one. */
export function clerkFrontendApi(pk: string): string | undefined {
  const m = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/.exec(pk.trim());
  if (!m) return undefined;
  const host = Buffer.from(m[1], 'base64').toString('utf8');
  return /^[a-z0-9.-]+\$$/.test(host) ? host.slice(0, -1) : undefined;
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
