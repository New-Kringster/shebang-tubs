// "Sign in with shebang" for the owner: OpenID Connect against sherlock,
// authorization code with PKCE as a public client (no secret to keep).
//
// tubd registers its client through sherlock's open client registration the
// first time a dashboard address needs one, and again when a new address
// appears (sherlock clients can't be edited), keeping every address it has
// seen. sherlock only sends people back to https addresses or
// http://localhost, so this works on the Tailscale https address, a public
// address through the tunnel, or on the host itself.
//
// The flow's state is held in tubd and tied to the browser that started it
// by a short-lived cookie, so a callback link can't be replayed elsewhere.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { identityFrom, type ShebangIdentity } from './auth.ts';
import { TubError } from './errors.ts';

export type ShebangMode = 'setup' | 'login' | 'link' | 'fleet';
type FleetChoice = { role?: 'leader' | 'node'; scope: 'show' | 'manage'; agree: boolean; terms?: string; session: string; view?: boolean; back?: string };
export const CALLBACK_PATH = '/v1/owner/shebang/callback';
const PENDING_MS = 10 * 60_000;

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  registration_endpoint?: string;
}

interface Saved {
  clientId: string;
  redirects: string[];
  /** The icon the client was registered with, shown on sherlock's consent screen. */
  logo?: string;
}

/** Where sherlock's embedded sign-in lives (the frame on the sign-in page). */
export const SHERLOCK_EMBED = 'https://auth.shebang.pro';
/** Where the frames lived before auth.shebang.pro. Still allowed to frame until shebang's phase 2 retires it. */
export const SHERLOCK_EMBED_OLD = 'https://dash.shebang.pro';

/**
 * Theme tokens the embedded sign-in takes; anything else is dropped. sherlock
 * checks the values itself (an invalid one falls back to its default).
 */
export const EMBED_TOKENS = ['buttonText', 'layout', 'size', 'mode', 'font', 'controls', 'radius', 'fieldRadius', 'shadow', 'border', 'align', 'heading', 'social', 'code', 'links', 'accent', 'accentText', 'bg', 'surface', 'field', 'text', 'muted', 'label', 'danger'] as const;

/** The dashboard's app icon, served from the dashboard itself. */
export const APP_ICON_PATH = '/app-icon.png';

type Fetch = typeof fetch;

/** sherlock takes https redirect URIs, and http only for localhost. */
export function shebangOriginAllowed(origin: string): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
  } catch {
    return false;
  }
}

export class OwnerShebang {
  private readonly file: string;
  private readonly issuer: string;
  private readonly fetch: Fetch;
  private discovery?: Discovery;
  private pending = new Map<string, { verifier: string; mode: ShebangMode; origin: string; browser: string; ownerSession?: string; fleet?: FleetChoice; at: number }>();
  /** The origin of sherlock's embedded sign-in. */
  readonly embedOrigin: string;

  constructor(stateDir: string, opts: { issuer: string; fetch?: Fetch; embed?: string }) {
    this.file = path.join(stateDir, 'shebang-client.json');
    this.issuer = opts.issuer.replace(/\/$/, '');
    this.fetch = opts.fetch ?? fetch;
    this.embedOrigin = new URL(opts.embed ?? SHERLOCK_EMBED).origin;
  }

  /**
   * Where to send the browser to sign in. `origin` is the dashboard address
   * the owner is using; the callback comes back there. Returns the URL and a
   * value for the browser-binding cookie.
   */
  async start(origin: string, mode: ShebangMode, embed?: Record<string, string>, ownerSession?: string, fleet?: FleetChoice): Promise<{ url: string; browser: string }> {
    if (!shebangOriginAllowed(origin)) {
      throw new TubError(400, `Sign in with shebang needs the dashboard on https or http://localhost; ${origin} is neither. Use the Tailscale https address or the public address.`);
    }
    const d = await this.disco();
    const redirect = origin + CALLBACK_PATH;
    const client = await this.client(redirect);
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.at > PENDING_MS) this.pending.delete(k);
    const state = randomBytes(18).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const browser = randomBytes(18).toString('base64url');
    this.pending.set(state, { verifier, mode, origin, browser, ownerSession, fleet, at: now });
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: client,
      redirect_uri: redirect,
      scope: 'openid email profile',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    // Embedded: the same request to sherlock's frame, with the dashboard's look.
    if (embed) {
      for (const k of EMBED_TOKENS) if (embed[k] !== undefined) q.set(k, embed[k]!.slice(0, 64));
      return { url: `${this.embedOrigin}/embed/signin?${q}`, browser };
    }
    return { url: `${d.authorization_endpoint}?${q}`, browser };
  }

  /** What a sign-in still under way in this browser is for, also when Shebang sends it back declined. */
  flow(state: string, browser: string | undefined): { mode: ShebangMode; fleet?: FleetChoice } | undefined {
    const p = this.pending.get(state);
    return p && browser && browser === p.browser ? p : undefined;
  }

  /** Exchanges the code and asks sherlock who signed in. Each state works once, in the browser that started it. */
  async finish(code: string, state: string, browser: string | undefined,
    approve?: (choice: FleetChoice, sub: string, token: string, origin: string) => Promise<void>): Promise<{ register?: (fn:(token:string)=>void)=>void; who: ShebangIdentity; mode: ShebangMode; origin: string; ownerSession?: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || Date.now() - p.at > PENDING_MS || !browser || browser !== p.browser) {
      throw new TubError(400, 'this sign-in has expired or was started in another browser; start again');
    }
    if (!code) throw new TubError(400, 'sherlock sent no authorization code');
    const d = await this.disco();
    const saved = await this.saved();
    const tok = await this.json<{ access_token?: string }>(d.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: p.origin + CALLBACK_PATH,
        client_id: saved?.clientId ?? '',
        code_verifier: p.verifier,
      }),
    });
    if (!tok.access_token) throw new TubError(502, 'sherlock gave no access token');
    const info = await this.json<{ sub?: string; name?: unknown; email?: unknown; picture?: string; avatar_url?: string }>(d.userinfo_endpoint, { headers: { authorization: `Bearer ${tok.access_token}` } });
    if (!info.sub) throw new TubError(502, 'sherlock did not say who signed in');
    if (p.mode === 'fleet') {
      if (!approve || !p.fleet) throw new TubError(403, 'Open Connect from the local dashboard.');
      await approve(p.fleet, info.sub, tok.access_token, p.origin);
      return { who: { sub: info.sub }, mode: p.mode, origin: p.origin };
    }
    // The account photo can override the original provider's picture. Never
    // retain a token or make a successful login depend on the profile service.
    let avatar = info.picture ?? info.avatar_url;
    if (new URL(this.issuer).origin === SHERLOCK_EMBED) {
      try {
        const init = { headers: { authorization: 'Bearer ' + tok.access_token }, redirect: 'error' as const, signal: AbortSignal.timeout(2500) };
        let res = await this.fetch(SHERLOCK_EMBED + '/account/v1/avatar', init);
        // Older account servers only expose the photo as part of /me.
        if (res.status === 404 || res.status === 405) res = await this.fetch(SHERLOCK_EMBED + '/account/v1/me', init);
        if (res.ok) {
          const me = await res.json() as { id: string; avatar_url?: string | null };
          if (me.id === info.sub && (me.avatar_url === null || typeof me.avatar_url === 'string')) avatar = me.avatar_url ?? undefined;
        }
      } catch { /* use the OIDC picture */ }
    }
    return { register: fn => fn(tok.access_token!), who: { ...identityFrom({ ...info, sub: info.sub }), avatar: avatar ?? null }, mode: p.mode, origin: p.origin, ...(p.ownerSession ? { ownerSession: p.ownerSession } : {}) };
  }

  /** Only the client already registered for this dashboard can host account settings. */
  async accountClient(origin: string): Promise<string | undefined> {
    const saved = await this.saved();
    return saved?.redirects.includes(origin + CALLBACK_PATH) ? saved.clientId : undefined;
  }

  private async disco(): Promise<Discovery> {
    this.discovery ??= await this.json<Discovery>(`${this.issuer}/.well-known/openid-configuration`, {});
    return this.discovery;
  }

  private async saved(): Promise<Saved | undefined> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    return text ? (JSON.parse(text) as Saved) : undefined;
  }

  /** A client that accepts this redirect URI: the saved one, or a new one with every address so far. */
  private async client(redirect: string): Promise<string> {
    const saved = await this.saved();
    // The icon lives at the address the owner signs in from; sherlock's consent screen loads it in their browser.
    const logo = new URL(redirect).origin + APP_ICON_PATH;
    if (saved?.redirects.includes(redirect) && saved.logo) return saved.clientId;
    const d = await this.disco();
    const redirects = [...new Set([...(saved?.redirects ?? []), redirect])];
    const c = await this.json<{ client_id: string }>(d.registration_endpoint ?? `${this.issuer}/oauth/clients/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'shebang tubs dashboard',
        logo_uri: logo,
        redirect_uris: redirects,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
        response_types: ['code'],
      }),
    });
    const next: Saved = { clientId: c.client_id, redirects, logo };
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    return c.client_id;
  }

  private async json<T>(url: string, init: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      throw new TubError(502, `could not reach sherlock: ${(err as Error).message}`);
    }
    const body = (await res.json().catch(() => ({}))) as T & { error?: string; error_description?: string; msg?: string; message?: string };
    if (!res.ok) {
      const why = body.error_description ?? body.msg ?? body.message ?? body.error ?? String(res.status);
      throw new TubError(res.status >= 500 ? 502 : 400, `sherlock answered ${res.status}: ${why}`);
    }
    return body;
  }
}
