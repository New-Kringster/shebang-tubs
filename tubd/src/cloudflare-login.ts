// "Connect Cloudflare" in one click, the way `cloudflared tunnel login` does
// it: the owner opens a dash.cloudflare.com/argotunnel link, picks the domain
// and clicks Authorize. Cloudflare then creates an API token for that account
// and zone (shown in their profile as "Cloudflare Tunnel API Token") and
// hands it to login.cloudflareaccess.org under a key only tubd knows, where
// tubd collects it. No OAuth client to register and no redirect back to the
// dashboard, so it works for every instance at any address.
import { randomBytes } from 'node:crypto';
import { TubError } from './errors.ts';

export const LOGIN_URL = 'https://dash.cloudflare.com/argotunnel';
export const STORE_URL = 'https://login.cloudflareaccess.org/';

/** What the login hands over: cloudflared's "origin certificate". */
export interface OriginCert {
  zoneId: string;
  accountId: string;
  apiToken: string;
}

type Fetch = typeof fetch;

/** The PEM block `ARGO TUNNEL TOKEN` carrying {zoneID, accountID, apiToken}. */
export function decodeOriginCert(pem: string): OriginCert {
  const m = /-----BEGIN ARGO TUNNEL TOKEN-----([\s\S]*?)-----END ARGO TUNNEL TOKEN-----/.exec(pem);
  if (!m) throw new TubError(502, 'Cloudflare sent something that is not a tunnel login certificate');
  let j: { zoneID?: string; accountID?: string; apiToken?: string };
  try {
    j = JSON.parse(Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8'));
  } catch {
    throw new TubError(502, 'could not read the certificate Cloudflare sent');
  }
  if (!j.zoneID || !j.accountID || !j.apiToken) throw new TubError(502, 'the certificate Cloudflare sent has no token in it');
  return { zoneId: j.zoneID, accountId: j.accountID, apiToken: j.apiToken };
}

export class CloudflareLogin {
  private readonly fetch: Fetch;
  private readonly loginUrl: string;
  private readonly storeUrl: string;
  private readonly userAgent: string;

  constructor(opts: { fetch?: Fetch; loginUrl?: string; storeUrl?: string; userAgent?: string } = {}) {
    this.fetch = opts.fetch ?? fetch;
    this.loginUrl = opts.loginUrl ?? LOGIN_URL;
    this.storeUrl = opts.storeUrl ?? STORE_URL;
    this.userAgent = opts.userAgent ?? 'cloudflared/2026.11.0';
  }

  /** A fresh login: the link for the owner, and the key tubd collects with. */
  start(): { url: string; key: string } {
    // cloudflared uses a NaCl public key here; the store only needs an unguessable id.
    const key = randomBytes(32).toString('base64url') + '=';
    const q = new URLSearchParams({ callback: this.storeUrl + key, aud: '' });
    return { url: `${this.loginUrl}?${q}`, key };
  }

  /**
   * Long-polls the store until the owner authorizes (the store answers 404
   * until then, holding each request open for up to a minute). Returns
   * undefined once `until` passes or `stopped()` says so.
   */
  async collect(key: string, until: number, stopped: () => boolean = () => false): Promise<OriginCert | undefined> {
    while (Date.now() < until && !stopped()) {
      const began = Date.now();
      let res: Response;
      try {
        res = await this.fetch(this.storeUrl + key, {
          headers: { 'user-agent': this.userAgent },
          signal: AbortSignal.timeout(75_000),
        });
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
        continue; // a dropped long poll; try again
      }
      if (res.status === 200) return decodeOriginCert(await res.text());
      await res.body?.cancel();
      // A store that answers at once instead of holding the request: don't hammer it.
      const pause = res.status >= 500 ? 5000 : Math.max(0, 1000 - (Date.now() - began));
      if (pause) await new Promise((r) => setTimeout(r, pause));
    }
    return undefined;
  }
}
