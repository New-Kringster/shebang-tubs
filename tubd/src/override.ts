// The compose file tubd layers on top of a tub's own compose.yaml. It never
// edits the tub's file. It does two things:
// - gives every service the tub builds an image name unique to this tub, so
//   two copies of one tub can't overwrite each other's images;
// - replaces the public service's port mapping with the port tubd assigned;
// - when the tub has a public address, puts the public service on the
//   instance's edge network, where cloudflared reaches it as tub-<name>.
import type { TubMeta } from './meta.ts';

export interface EdgeAttach {
  /** The edge network's Docker name. */
  network: string;
  alias: string;
  /**
   * True when the tub's compose.yaml gives the public service no networks:
   * it is then on `default` implicitly, and listing networks here would drop
   * that unless `default` is listed too.
   */
  keepDefault: boolean;
}

export function builtImageName(tub: string, service: string): string {
  return `tub-${tub}-${service}`.toLowerCase();
}

export function buildOverride(
  tub: string,
  meta: TubMeta,
  hostPort: number | undefined,
  buildServices: readonly string[],
  edge?: EdgeAttach,
): string {
  const services = new Map<string, string[]>();
  const add = (svc: string, line: string) => services.set(svc, [...(services.get(svc) ?? []), line]);
  for (const svc of buildServices) add(svc, `    image: ${builtImageName(tub, svc)}`);
  if (meta.public && hostPort !== undefined) {
    // `!override` (Compose 2.24.4+) replaces the base file's list instead of merging.
    add(meta.public.service, `    ports: !override\n      - "${hostPort}:${meta.public.port}"`);
  }
  if (meta.public && edge) {
    const nets = ['    networks:'];
    if (edge.keepDefault) nets.push('      default: {}');
    nets.push('      tubd-edge:', `        aliases: [${JSON.stringify(edge.alias)}]`);
    add(meta.public.service, nets.join('\n'));
  }
  if (services.size === 0) return 'services: {}\n';
  const lines = ['# Written by tubd. Not part of the tub; regenerated when it changes.', 'services:'];
  for (const [svc, body] of services) lines.push(`  ${JSON.stringify(svc)}:`, ...body);
  if (meta.public && edge) lines.push('networks:', '  tubd-edge:', `    name: ${JSON.stringify(edge.network)}`, '    external: true');
  return lines.join('\n') + '\n';
}
