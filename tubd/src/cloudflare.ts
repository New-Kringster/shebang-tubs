// The few Cloudflare API calls tubd makes: find the zone, run one tunnel,
// and create or delete the DNS records that point tub hostnames at it.
// The token needs Account > Cloudflare Tunnel > Edit, Zone > DNS > Edit and
// Zone > Zone > Read, scoped to one account and one zone.

export const API_BASE = 'https://api.cloudflare.com/client/v4';

export class CloudflareError extends Error {
  /** The HTTP status Cloudflare answered with (0 if the request never got an answer). */
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Zone {
  id: string;
  name: string;
  accountId: string;
}

export interface DnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  comment?: string;
}

export interface TunnelState {
  /** inactive (never connected), healthy, degraded or down. */
  status: string;
  connections: number;
  /** Each connection the connector holds: the Cloudflare data centre it goes to, and since when. */
  edges: { colo: string; since?: string }[];
}

export interface IngressRule {
  hostname?: string;
  /** A regular expression the request's path must match; rules are tried in order. */
  path?: string;
  service: string;
}

type Fetch = typeof fetch;

export class Cloudflare {
  private readonly token: string;
  private readonly fetch: Fetch;
  private readonly base: string;

  constructor(token: string, fetchFn: Fetch = fetch, base = API_BASE) {
    this.token = token;
    this.fetch = fetchFn;
    this.base = base;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(this.base + path, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new CloudflareError(0, `could not reach Cloudflare: ${(err as Error).message}`);
    }
    let json: { success?: boolean; errors?: { code?: number; message?: string }[]; result?: unknown };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new CloudflareError(res.status, `Cloudflare answered ${res.status} without JSON`);
    }
    if (!res.ok || json.success === false) {
      const detail = (json.errors ?? []).map((e) => `${e.message ?? 'error'}${e.code ? ` (${e.code})` : ''}`).join('; ');
      throw new CloudflareError(res.status, `Cloudflare ${method} ${path.split('?')[0]} failed: ${detail || res.status}`);
    }
    return json.result as T;
  }

  /** The zone with exactly this name, or a 404 CloudflareError if the token can't see it. */
  async zone(name: string): Promise<Zone> {
    const zones = await this.call<{ id: string; name: string; account: { id: string } }[]>(
      'GET',
      `/zones?name=${encodeURIComponent(name)}`,
    );
    const z = zones.find((x) => x.name === name);
    if (!z) throw new CloudflareError(404, `the token can't see a zone named ${name}`);
    return { id: z.id, name: z.name, accountId: z.account.id };
  }

  /**
   * The name of the zone with this id. Tries the zone itself, then its DNS
   * records, whose zone_name says it, for a token that can't read zones.
   */
  async zoneName(id: string): Promise<string> {
    try {
      return (await this.call<{ name: string }>('GET', `/zones/${id}`)).name;
    } catch (err) {
      if (!(err instanceof CloudflareError && (err.status === 403 || err.status === 401))) throw err;
      const recs = await this.call<{ zone_name?: string; name: string }[]>('GET', `/zones/${id}/dns_records?per_page=5`);
      const name = recs.find((r) => r.zone_name)?.zone_name;
      if (!name) throw new CloudflareError(403, 'the token cannot read the name of its zone');
      return name;
    }
  }

  /** Every zone the token can see, by name (the first 50, which covers any home setup). */
  async zones(): Promise<string[]> {
    const zones = await this.call<{ name: string; status?: string }[]>('GET', '/zones?per_page=50&order=name');
    return zones.map((z) => z.name);
  }

  /** Creates a remotely-managed tunnel; returns its id and the token cloudflared runs with. */
  async createTunnel(accountId: string, name: string): Promise<{ id: string; token: string }> {
    const t = await this.call<{ id: string; token?: string }>('POST', `/accounts/${accountId}/cfd_tunnel`, {
      name,
      config_src: 'cloudflare',
    });
    const token = t.token ?? (await this.call<string>('GET', `/accounts/${accountId}/cfd_tunnel/${t.id}/token`));
    return { id: t.id, token };
  }

  /** The live (not deleted) tunnel with this name, if there is one. */
  async findTunnel(accountId: string, name: string): Promise<{ id: string; token: string } | undefined> {
    const list = await this.call<{ id: string; name: string }[]>(
      'GET',
      `/accounts/${accountId}/cfd_tunnel?name=${encodeURIComponent(name)}&is_deleted=false`,
    );
    const t = list.find((x) => x.name === name);
    if (!t) return undefined;
    return { id: t.id, token: await this.call<string>('GET', `/accounts/${accountId}/cfd_tunnel/${t.id}/token`) };
  }

  async tunnel(accountId: string, id: string): Promise<TunnelState> {
    const t = await this.call<{ status?: string; connections?: { colo_name?: string; opened_at?: string }[] }>('GET', `/accounts/${accountId}/cfd_tunnel/${id}`);
    const edges = (t.connections ?? []).map((c) => ({ colo: typeof c.colo_name === 'string' ? c.colo_name.slice(0, 12) : 'unknown', ...(typeof c.opened_at === 'string' ? { since: c.opened_at } : {}) }));
    return { status: t.status ?? 'unknown', connections: edges.length, edges };
  }

  /** Replaces the tunnel's routes. The last rule must be a catch-all (no hostname). */
  async setIngress(accountId: string, id: string, ingress: IngressRule[]): Promise<void> {
    await this.call('PUT', `/accounts/${accountId}/cfd_tunnel/${id}/configurations`, { config: { ingress } });
  }

  async deleteTunnel(accountId: string, id: string): Promise<void> {
    await this.call('DELETE', `/accounts/${accountId}/cfd_tunnel/${id}/connections`).catch(() => undefined);
    await this.call('DELETE', `/accounts/${accountId}/cfd_tunnel/${id}`);
  }

  /** Every record with this exact name, of any type. */
  records(zoneId: string, name: string): Promise<DnsRecord[]> {
    return this.call<DnsRecord[]>('GET', `/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}&per_page=100`);
  }

  createRecord(zoneId: string, rec: { type: string; name: string; content: string; proxied: boolean; comment: string }): Promise<DnsRecord> {
    return this.call<DnsRecord>('POST', `/zones/${zoneId}/dns_records`, { ...rec, ttl: 1 });
  }

  /** Changes a record's comment and nothing else, so what it points at never stops resolving. */
  async commentRecord(zoneId: string, id: string, comment: string): Promise<void> {
    await this.call('PATCH', `/zones/${zoneId}/dns_records/${id}`, { comment });
  }

  async deleteRecord(zoneId: string, id: string): Promise<void> {
    await this.call('DELETE', `/zones/${zoneId}/dns_records/${id}`);
  }
}
