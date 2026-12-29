// The way a request reached the dashboard, and the ones left without it. A
// tunnel that the owner looks through right now is switched off only while
// another way in works.
import type { CallCtx } from './actions/registry.ts';
import type { HandlerDeps } from './api.ts';

export interface Through {
  /** The domain whose tunnel this request came through. */
  domain: string;
  /** Where the dashboard opens without it: Shebang Connect, or the address that Mobile connect gives it. */
  ways: { kind: 'connect' | 'mobile'; url: string }[];
}

type Status = Awaited<ReturnType<HandlerDeps['store']['tunnelStatus']>>;

/** Undefined for a request that came another way. */
export async function throughTunnel(st: Status, c: Pick<CallCtx, 'host' | 'viaProxy'>, d: Pick<HandlerDeps, 'store' | 'remoteDashboard'>): Promise<Through | undefined> {
  const dash = st.dashboardAddress;
  const host = c.host.toLowerCase().replace(/:\d+$/, '');
  if (!c.viaProxy || !dash.host || host !== dash.host) return undefined;
  const at = st.tunnels?.find((t) => host.endsWith('.' + t.domain));
  if (!at) return undefined;
  const [connect, mobile] = await Promise.all([
    d.remoteDashboard?.connection().catch(() => undefined),
    dash.also ? d.store.mobileStatus().catch(() => undefined) : undefined,
  ]);
  const ways: Through['ways'] = [];
  if (connect?.online && connect.full && connect.id) ways.push({ kind: 'connect', url: `https://dash.tubs.dev/#/m/${connect.id}/` });
  if (dash.public && mobile?.state === 'healthy' && mobile.host) ways.push({ kind: 'mobile', url: 'https://' + mobile.host });
  return { domain: at.domain, ways };
}
