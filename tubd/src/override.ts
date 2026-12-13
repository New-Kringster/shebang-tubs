// The compose file tubd layers on top of a tub's own compose.yaml. It never
// edits the tub's file. It does two things:
// - gives every service the tub builds an image name unique to this tub, so
//   two copies of one tub can't overwrite each other's images;
// - replaces each public service's port mapping with the port tubd assigned;
// - puts each public service that has a public address on the instance's
//   edge network, where cloudflared reaches it as tub-<name> (the main
//   service) or tub-<name>-<service>;
// - mounts the tub's deployment.yaml read-only into the services it builds
//   and its public ones, labelled with a hash of where the tub runs, so they
//   are recreated when it moves;
// - when the tub is on the owner's mesh, adds a sidecar (tubd-mesh: Tailscale
//   on the tubs mesh, shebang-mesh on the mesh hub) and runs the main service
//   in its network namespace: the sidecar takes over the main service's
//   networks (answering to its name there), its port and its edge aliases,
//   so nothing else notices, and the main service reaches other mesh
//   machines by name (<machine>.tubs.internal, or <machine>.mesh.internal on
//   the hub). On the hub the sidecar also joins tubd-mesh, shared by every
//   sidecar on the host and closed to all but WireGuard, so tubs on one
//   machine go direct to each other instead of through the hub;
// - with limits on (Fair or Capped), puts every service, the mesh sidecar
//   too, in the tub's own systemd slice (cgroup_parent), so one limit
//   covers the whole tub;
// - keeps the named volumes compose.yaml declares in the tub folder
//   (data/volumes/<name>, a local volume bound there), so a plain compose
//   project's data travels with the tub like everything else;
// - gives each of the tub's own networks a small subnet tubd picked
//   (src/subnets.ts), instead of a /16 from Docker's pools;
// - makes each shared volume (tub.yaml shared:) one of the rclone plugin's,
//   mounting its folder of the project's bucket, and gives the services that
//   mount one the bucket's S3 settings (src/shares.ts);
// - publishes a store or gateway tub's S3 port on 127.0.0.1 only, where the
//   volume plugin reaches it.

import { createHash } from 'node:crypto';

export interface EdgeAttach {
  /** The edge network's Docker name. */
  network: string;
  /** Per public service on the edge network: its aliases there, and whether to keep it on `default`. */
  services: Map<string, { aliases: string[]; keepDefault: boolean }>;
}

/**
 * What this instance puts before a tub's name in Docker: its compose project
 * and the images it builds. Two instances on one machine need different
 * prefixes, or a tub on one would take over the other's tub of the same name.
 */
export let PROJECT_PREFIX = 'tub-';

export function setProjectPrefix(prefix: string): void {
  if (!/^[a-z0-9][a-z0-9_-]{0,30}-$/.test(prefix)) throw new Error('TUBD_PROJECT_PREFIX must be lowercase letters, digits, - or _, ending in -, such as testtub-');
  PROJECT_PREFIX = prefix;
}

/** The mesh sidecar's service name in a tub's project, and its image. */
export const MESH_SERVICE = 'tubd-mesh';
export const MESH_IMAGE = 'tailscale/tailscale:stable';

export interface MeshAttach {
  /** The main service, which runs in the sidecar's network namespace. */
  service: string;
  /** What the sidecar reports to the mesh: <tub>-<instance>. */
  hostname: string;
  loginServer: string;
  /** Where the sidecar keeps its Tailscale or shebang-mesh state (a host path), so it stays joined. */
  stateDir: string;
  /** The networks the main service lists in compose.yaml, or none: then it is on `default`. */
  networks: string[];
  /**
   * On shebang's mesh hub rather than the tubs mesh (Tailscale): shebang-mesh in an image tubd
   * built (meshImage), and the host's shared sidecar network (MESH_LAN_NETWORK) with its subnet.
   */
  hub?: { image: string; lan?: { network: string; subnet: string }; head?: { network: string; endpoint: string } };
}

/**
 * The network every shebang-mesh sidecar on this host joins, whichever instance it belongs to.
 * Each tub's own network is closed to the others (Docker drops traffic between bridges), so
 * without it two tubs on one machine could only meet through the hub. On it, they find each
 * other's address among the LAN addresses they report and go direct, over the bridge.
 */
export const MESH_LAN_NETWORK = 'tubd-mesh';

/**
 * How the sidecar starts: it shuts tubd-mesh to everything but WireGuard, then runs the client.
 * The tub's main service shares the sidecar's network, so without this a tub could reach another
 * tub's services around the mesh (its rules, isolation and logs). WireGuard is told by its first
 * four bytes (message types 1 to 4, then three zero bytes); the client picks its own port.
 */
export const MESH_ENTRY = `#!/bin/sh
set -e
if [ -n "$TUBD_MESH_LAN" ]; then
  dev=$(ip -4 route show "$TUBD_MESH_LAN" | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}')
  if [ -n "$dev" ]; then
    nft -f - <<EOF
table inet tubd_lan
delete table inet tubd_lan
table inet tubd_lan {
\tchain in {
\t\ttype filter hook input priority -300; policy accept;
\t\tiifname "$dev" meta l4proto udp @th,64,32 { 0x01000000, 0x02000000, 0x03000000, 0x04000000 } accept
\t\tiifname "$dev" drop
\t}
\tchain on {
\t\ttype filter hook forward priority -300; policy accept;
\t\tiifname "$dev" drop
\t}
}
EOF
    echo "tubd-mesh on $dev carries WireGuard only"
  else
    echo "tubd-mesh ($TUBD_MESH_LAN) isn't attached here: other tubs on this host are reached through the hub"
  fi
fi
exec shebang-mesh up --state /var/lib/shebang-mesh
`;

/** How that image is built: Alpine with nftables (direct paths need it), and the client checked against its SHA-256. */
export const MESH_DOCKERFILE = `FROM alpine:3.22
RUN apk add --no-cache nftables iproute2 ca-certificates
RUN echo ${Buffer.from(MESH_ENTRY).toString('base64')} | base64 -d > /usr/local/bin/tubd-mesh-entry && chmod 755 /usr/local/bin/tubd-mesh-entry
ARG URL
ARG SUM
RUN wget -qO /usr/local/bin/shebang-mesh "$URL" && echo "$SUM  /usr/local/bin/shebang-mesh" | sha256sum -c - && chmod 755 /usr/local/bin/shebang-mesh
ENTRYPOINT ["tubd-mesh-entry"]
`;

/** The same, from a build in tubd's own image (its own mesh head): the build is the only file sent. */
export const MESH_DOCKERFILE_LOCAL = `FROM alpine:3.22
RUN apk add --no-cache nftables iproute2 ca-certificates
RUN echo ${Buffer.from(MESH_ENTRY).toString('base64')} | base64 -d > /usr/local/bin/tubd-mesh-entry && chmod 755 /usr/local/bin/tubd-mesh-entry
ARG FILE
ARG SUM
COPY \${FILE} /usr/local/bin/shebang-mesh
RUN echo "$SUM  /usr/local/bin/shebang-mesh" | sha256sum -c - && chmod 755 /usr/local/bin/shebang-mesh
ENTRYPOINT ["tubd-mesh-entry"]
`;

/** The image tubd builds for a shebang-mesh sidecar: one per client build and recipe, so changing either makes a new one. */
export function meshImage(sha256: string, local = false): string {
  return `shebang-tubs/mesh:${sha256.slice(0, 12)}-${createHash('sha256').update(local ? MESH_DOCKERFILE_LOCAL : MESH_DOCKERFILE).digest('hex').slice(0, 6)}`;
}

export function builtImageName(tub: string, service: string): string {
  return `${PROJECT_PREFIX}${tub}-${service}`.toLowerCase();
}

/** Shared volumes and the S3 settings that go with them; a system tub's port on 127.0.0.1. */
export interface OverrideExtras {
  shared?: { volumes: readonly { name: string; driver: string; options: Readonly<Record<string, string>> }[]; env: { services: readonly string[]; vars: Readonly<Record<string, string>> } };
  loopback?: { service: string; hostPort: number; port: number };
}

export function buildOverride(
  tub: string,
  /** Each public service's host port. */
  hostPorts: ReadonlyMap<string, { hostPort: number; port: number }>,
  buildServices: readonly string[],
  edge?: EdgeAttach,
  deployment?: { services: readonly string[]; mount: string; hash: string },
  mesh?: MeshAttach,
  /** Named volumes to keep in the tub folder, each with the host folder that holds it. */
  volumes: readonly { name: string; device: string }[] = [],
  /** The tub's slice, and every service of the tub, when it has limits. */
  cgroup?: { slice: string; services: readonly string[] },
  /** Each of the tub's own networks and the subnet tubd gave it. */
  subnets: Readonly<Record<string, string>> = {},
  extras: OverrideExtras = {},
): string {
  const services = new Map<string, string[]>();
  const add = (svc: string, line: string) => services.set(svc, [...(services.get(svc) ?? []), line]);
  for (const svc of buildServices) add(svc, `    image: ${builtImageName(tub, svc)}`);
  for (const svc of deployment?.services ?? []) {
    add(svc, `    volumes:\n      - type: bind\n        source: ./deployment.yaml\n        target: ${deployment!.mount}\n        read_only: true`);
    add(svc, `    labels:\n      tub.deployment: ${JSON.stringify(deployment!.hash)}`);
  }
  for (const [svc, p] of hostPorts) {
    if (svc === mesh?.service) continue; // the sidecar publishes it
    // `!override` (Compose 2.24.4+) replaces the base file's list instead of merging.
    add(svc, `    ports: !override\n      - "${p.hostPort}:${p.port}"`);
  }
  const attached = edge && edge.services.size > 0;
  if (mesh) {
    const main = mesh.service;
    // In the sidecar's network namespace the main service may not expose or publish ports of its own (Docker refuses: "port exposing and the container type network mode").
    add(main, `    network_mode: "service:${MESH_SERVICE}"\n    networks: !reset {}\n    ports: !reset []\n    expose: !reset []`);
    const sidecar = mesh.hub ? [
      `    image: ${mesh.hub.image}`,
      '    restart: unless-stopped',
      // The machine's hostname at the hub, which is how tubd finds it there.
      `    hostname: ${JSON.stringify(mesh.hostname)}`,
      '    cap_add: ["NET_ADMIN", "NET_RAW"]',
      '    devices: ["/dev/net/tun:/dev/net/tun"]',
      '    environment:',
      // The single-use code comes from tubd's environment when it joins, and is never written here.
      '      SHEBANG_MESH_CODE: ${TUBD_MESH_CODE:-}',
      `      SHEBANG_MESH_SERVER: ${JSON.stringify(mesh.loginServer)}`,
      ...(mesh.hub.lan ? [`      TUBD_MESH_LAN: ${JSON.stringify(mesh.hub.lan.subnet)}`] : []),
      // On the instance's own head: the agent over the head's network, not round the router.
      ...(mesh.hub.head ? [`      SHEBANG_MESH_HUB_ENDPOINT: ${JSON.stringify(mesh.hub.head.endpoint)}`] : []),
      // shebang-mesh answers <machine>.mesh.internal itself and passes the rest to Docker's resolver, so sibling services still resolve.
      `    volumes:\n      - ${JSON.stringify(`${mesh.stateDir}:/var/lib/shebang-mesh`)}`,
    ] : [
      `    image: ${MESH_IMAGE}`,
      '    restart: unless-stopped',
      '    cap_add: ["NET_ADMIN", "NET_RAW"]',
      '    devices: ["/dev/net/tun:/dev/net/tun"]',
      '    environment:',
      // The one-time key comes from tubd's environment when it joins, and is never written here.
      '      TS_AUTHKEY: ${TUBD_MESH_AUTHKEY:-}',
      `      TS_EXTRA_ARGS: ${JSON.stringify(`--login-server=${mesh.loginServer}`)}`,
      `      TS_HOSTNAME: ${JSON.stringify(mesh.hostname)}`,
      '      TS_STATE_DIR: /var/lib/tailscale',
      '      TS_USERSPACE: "false"',
      // Tailscale's resolver answers mesh names and forwards the rest to Docker's, so sibling services still resolve.
      '      TS_ACCEPT_DNS: "true"',
      `    volumes:\n      - ${JSON.stringify(`${mesh.stateDir}:/var/lib/tailscale`)}`,
    ];
    const p = hostPorts.get(main);
    const published = [...(p ? [`"${p.hostPort}:${p.port}"`] : []), ...(extras.loopback?.service === main ? [`"127.0.0.1:${extras.loopback.hostPort}:${extras.loopback.port}"`] : [])];
    if (published.length) sidecar.push(`    ports:\n${published.map((x) => `      - ${x}`).join('\n')}`);
    // The main service's networks, where the sidecar answers to its name, and the edge network if it is public.
    const nets = ['    networks:'];
    for (const n of mesh.networks.length ? mesh.networks : ['default']) nets.push(`      ${JSON.stringify(n)}:`, `        aliases: ${JSON.stringify([main])}`);
    const onEdge = edge?.services.get(main);
    if (onEdge) nets.push('      tubd-edge:', `        aliases: ${JSON.stringify(onEdge.aliases)}`);
    // Never the sidecar's way out: its own networks keep the default route, whatever the names sort as.
    if (mesh.hub?.lan) nets.push('      tubd-mesh:', '        gw_priority: -1');
    if (mesh.hub?.head) nets.push(`      ${JSON.stringify(mesh.hub.head.network)}:`, ...(mesh.hub.lan ? ['        gw_priority: -1'] : []));
    sidecar.push(nets.join('\n'));
    for (const line of sidecar) add(MESH_SERVICE, line);
  }
  for (const [svc, a] of edge?.services ?? []) {
    if (svc === mesh?.service) continue; // the sidecar joins the edge network for it
    // keepDefault: the service lists no networks, so it is on `default`
    // implicitly, and listing networks here would drop that.
    const nets = ['    networks:'];
    if (a.keepDefault) nets.push('      default: {}');
    nets.push('      tubd-edge:', `        aliases: ${JSON.stringify(a.aliases)}`);
    add(svc, nets.join('\n'));
  }
  if (cgroup) for (const svc of [...cgroup.services, ...(mesh ? [MESH_SERVICE] : [])]) add(svc, `    cgroup_parent: ${JSON.stringify(cgroup.slice)}`);
  const lb = extras.loopback;
  if (lb && lb.service !== mesh?.service) add(lb.service, `    ports: !override\n      - "127.0.0.1:${lb.hostPort}:${lb.port}"`);
  const env = extras.shared?.env;
  if (env && Object.keys(env.vars).length) {
    const vars = Object.entries(env.vars).map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`);
    for (const svc of env.services) add(svc, ['    environment:', ...vars].join('\n'));
  }
  const shared = extras.shared?.volumes ?? [];
  const own = Object.entries(subnets).sort(([a], [b]) => a.localeCompare(b));
  if (services.size === 0 && !volumes.length && !own.length && !shared.length) return 'services: {}\n';
  const lines = ['# Written by tubd. Not part of the tub; regenerated when it changes.', 'services:'];
  if (services.size === 0) lines[1] = 'services: {}';
  for (const [svc, body] of services) lines.push(`  ${JSON.stringify(svc)}:`, ...body);
  const external: string[] = [];
  if (attached) external.push('  tubd-edge:', `    name: ${JSON.stringify(edge!.network)}`, '    external: true');
  if (mesh?.hub?.lan) external.push('  tubd-mesh:', `    name: ${JSON.stringify(mesh.hub.lan.network)}`, '    external: true');
  if (mesh?.hub?.head) external.push(`  ${JSON.stringify(mesh.hub.head.network)}:`, `    name: ${JSON.stringify(mesh.hub.head.network)}`, '    external: true');
  for (const [net, subnet] of own) external.push(`  ${JSON.stringify(net)}:`, '    ipam:', '      config:', `        - subnet: ${JSON.stringify(subnet)}`);
  if (external.length) lines.push('networks:', ...external);
  if (volumes.length || shared.length) {
    lines.push('volumes:');
    for (const v of volumes) {
      lines.push(`  ${JSON.stringify(v.name)}:`, '    driver: local', '    driver_opts:', '      type: none', '      o: bind', `      device: ${JSON.stringify(v.device)}`);
    }
    for (const v of shared) {
      lines.push(`  ${JSON.stringify(v.name)}:`, `    driver: ${JSON.stringify(v.driver)}`, '    driver_opts:', ...Object.entries(v.options).map(([k, x]) => `      ${JSON.stringify(k)}: ${JSON.stringify(x)}`));
    }
  }
  return lines.join('\n') + '\n';
}
