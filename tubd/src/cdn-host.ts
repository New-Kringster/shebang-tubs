// The CDN's address is the core's to choose and keep, whether the CDN is on or off.
/** TUBD_CDN_HOST: one label on a domain. Compose passes '' when unset. */
export function cdnHostname(value?: string): string | undefined {
  const host = value?.trim().toLowerCase();
  if (!host) return undefined;
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 3 || !labels.every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)))
    throw new Error('TUBD_CDN_HOST must be a hostname such as cdn.example.com');
  return host;
}

/** The part of the edge that holds the CDN's address (src/edge.ts). */
interface CdnEdge { readonly cdnHost?: string; readonly cdnReady: boolean; withdrawCdn(): Promise<void>; releaseCdn(): Promise<void> }

/**
 * What the CDN asks of the core about its address (CdnAddress in src/modules/cdn/module.ts). One change at a time, so a
 * publish still waiting for Cloudflare can't put the address back once the CDN is off. `ready`: when Tubs has its other
 * addresses up. `fixed`: a proxy of the owner's own serves it (TUBD_CDN_ORIGIN). `local`: links without a domain.
 */
export function cdnAddress(o: { edge: CdnEdge; publish(): Promise<void>; ready: Promise<void>; local: string; fixed?: string }) {
  let last: Promise<void> = o.ready;
  const next = (change: () => Promise<void>): Promise<void> => {
    const run = last.then(change);
    last = run.catch(() => undefined);
    return run;
  };
  return {
    origin: () => o.fixed || (o.edge.cdnHost ? 'https://' + o.edge.cdnHost : o.local),
    publish: () => next(async () => { if (!o.fixed && !o.edge.cdnReady) await o.publish(); }),
    withdraw: () => next(() => o.edge.withdrawCdn()),
    release: () => next(() => o.edge.releaseCdn()),
    /** Resolves once every change asked for so far is through. */
    settled: () => last,
  };
}
