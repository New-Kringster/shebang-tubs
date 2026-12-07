// "Connect Cloudflare": OAuth 2.0 authorization code with PKCE against
// Cloudflare's dashboard, so the owner signs in and picks a domain instead of
// making an API token by hand.
//
// Cloudflare only sends the browser back to redirect URIs registered on the
// OAuth client, and a tubd dashboard lives at whatever LAN address its host
// has. So the redirect URI is a small static relay page (relay/oauth.html,
// hosted once for every instance) that forwards the code to the dashboard
// address carried in `state`. The code is useless without the PKCE verifier,
// which never leaves tubd.
import { createHash, randomBytes } from 'node:crypto';
import { TubError } from './errors.ts';

export const CLOUDFLARE_OAUTH = {
  authorize: 'https://dash.cloudflare.com/oauth2/auth',
  token: 'https://dash.cloudflare.com/oauth2/token',
  revoke: 'https://dash.cloudflare.com/oauth2/revoke',
};

/**
 * shebang's OAuth client and relay page. Empty until the client is registered
 * in Cloudflare; until then instances set TUBD_CLOUDFLARE_CLIENT_ID, or use
 * an API token.
 */
export const DEFAULT_CLOUDFLARE_CLIENT = '';
export const DEFAULT_OAUTH_RELAY = 'https://p.shebang.pro/ndqya3tsex6b/'; // relay/oauth.html on sherpage

/** Scope ids from GET /client/v4/oauth/scopes: tunnel edit, zone read, DNS edit, and a refresh token. */
export const CLOUDFLARE_SCOPES = ['argotunnel.write', 'zone.read', 'dns.write', 'offline_access'];

/** An OAuth grant: the access token expires; the refresh token rotates on every use. */
export interface Grant {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

type Fetch = typeof fetch;

const PENDING_MS = 15 * 60_000;

export class CloudflareConnect {
  readonly clientId: string;
  readonly redirectUri: string;
  private readonly fetch: Fetch;
  private readonly pending = new Map<string, { verifier: string; at: number }>();

  constructor(clientId: string, redirectUri: string, fetchFn: Fetch = fetch) {
    this.clientId = clientId;
    this.redirectUri = redirectUri;
    this.fetch = fetchFn;
  }

  /**
   * The Cloudflare consent URL. `returnTo` is the dashboard's origin, which
   * the relay page sends the browser back to.
   */
  start(returnTo: string): string {
    let origin: string;
    try {
      const u = new URL(returnTo);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
      origin = u.origin;
    } catch {
      throw new TubError(400, 'returnTo must be the dashboard address, such as http://192.168.1.5:7070');
    }
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.at > PENDING_MS) this.pending.delete(k);
    const nonce = randomBytes(16).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    this.pending.set(nonce, { verifier, at: now });
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      scope: CLOUDFLARE_SCOPES.join(' '),
      state: `${nonce}.${Buffer.from(origin).toString('base64url')}`,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return `${CLOUDFLARE_OAUTH.authorize}?${q}`;
  }

  /** Exchanges the code the relay page handed the dashboard. Each state works once. */
  async finish(code: string, state: string): Promise<Grant> {
    const nonce = state.split('.')[0] ?? '';
    const p = this.pending.get(nonce);
    this.pending.delete(nonce);
    if (!p || Date.now() - p.at > PENDING_MS) {
      throw new TubError(400, 'this Cloudflare sign-in has expired or was already used; start again');
    }
    if (!code) throw new TubError(400, 'Cloudflare sent no authorization code');
    return this.token({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, code_verifier: p.verifier });
  }

  refresh(refreshToken: string): Promise<Grant> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** Revokes the refresh token, which also ends its access tokens. Best effort. */
  async revoke(refreshToken: string): Promise<void> {
    await this.fetch(CLOUDFLARE_OAUTH.revoke, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token', client_id: this.clientId }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined);
  }

  private async token(params: Record<string, string>): Promise<Grant> {
    let res: Response;
    try {
      res = await this.fetch(CLOUDFLARE_OAUTH.token, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...params, client_id: this.clientId }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new TubError(502, `could not reach Cloudflare: ${(err as Error).message}`);
    }
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !body.access_token) {
      const why = body.error_description ?? body.error ?? String(res.status);
      // A refused refresh means the owner revoked access in Cloudflare.
      throw new TubError(res.status >= 500 ? 502 : 400, `Cloudflare sign-in failed: ${why}`);
    }
    if (!body.refresh_token) throw new TubError(502, 'Cloudflare gave no refresh token (the client needs the offline_access scope)');
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    };
  }
}
