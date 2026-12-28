import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Holds } from './parts/hold.ts';
import { orRunning } from './parts/wanted.ts';
import { run, unlessMissing } from './run.ts';
import { MESH_ROOT } from './mesh-head.ts';
import { formatCidr, parseCidr, type Subnets } from './subnets.ts';

const docker = (...args: string[]) => run('docker', args).then((s) => s.trim());
const inspect = (name: string) =>
  docker('network', 'inspect', name).then(
    (s) => JSON.parse(s)[0],
    () => undefined,
  );
const id = (root: string) => 'tubd-' + createHash('sha256').update(root).digest('hex').slice(0, 12) + '-gateway';
const link = (root: string, name: string) => id(root) + '-' + name;
// Existing enrollments can migrate without a new join code. Do not switch
// a running installation back to individual tunnels during an API outage.
const supported = new Set<string>();
export async function gatewaySupported(server: string, existing: boolean) {
  if (process.env.TUBD_MESH_GATEWAY === '0') return false;
  if (existing || supported.has(server) || process.env.TUBD_MESH_GATEWAY === '1') return true;
  try {
    const r = await fetch(server + '/hub/v1/gateway', { redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (r.ok && ((await r.json()) as { version?: number }).version === 1) supported.add(server);
  } catch {
    return false;
  }
  return supported.has(server);
}
const serial = new Map<string, Promise<unknown>>();
// tubd's bundled sources and client are immutable during this process.
let built: string | undefined;
async function gatewayImage() {
  if (built) return built;
  const hash = createHash('sha256');
  for (const f of [
    'gateway.Dockerfile',
    'src/gateway-agent.ts',
    'src/gateway-linux.ts',
    'src/gateway.ts',
    'src/hub-render.ts',
    'dist/shebang-mesh-linux-' + (process.arch === 'x64' ? 'amd64' : process.arch),
  ])
    hash.update(await readFile(path.join(MESH_ROOT, f)));
  built = 'shebang-tubs/gateway:' + hash.digest('hex').slice(0, 12);
  return built;
}
async function exclusive<T>(root: string, fn: () => Promise<T>) {
  const prev = serial.get(root);
  const job = Promise.resolve(prev)
    .catch(() => {})
    .then(fn);
  serial.set(root, job);
  try {
    return await job;
  } finally {
    if (serial.get(root) === job) serial.delete(root);
  }
}
type Head = { network: string; endpoint: string };
export interface GatewayOptions {
  /** Keeps a running gateway on its image until the owner agrees to a newer one; without it the gateway is replaced at once. */
  holds?: Holds;
  /** The image a gateway should run, which Docker has, instead of the one built from tubd's bundled sources. */
  image?: () => Promise<string>;
}
const wantedImage = (root: string, opts: GatewayOptions) => orRunning((opts.image ?? gatewayImage)(), id(root), (args) => docker(...args));
export async function gatewayAttachment(
  root: string,
  name: string,
  server: string,
  subnets: Subnets,
  recorded: string[],
  head?: Head,
  opts: GatewayOptions = {},
) {
  return exclusive(root, () => ensure(root, name, server, subnets, recorded, head, opts));
}
/** Has the gateway run with these settings, without attaching a tub. Returns its image. */
export async function keepGateway(root: string, server: string, head?: Head, opts: GatewayOptions = {}) {
  return exclusive(root, () => ensureGateway(root, server, head, opts));
}
/** What gatewayAttachment would give a tub once nothing is held: no gateway when its link has to be made. Changes nothing. */
export async function gatewayPlan(root: string, name: string, opts: GatewayOptions = {}) {
  const wanted = await wantedImage(root, opts);
  // What waits here still does while its image is missing.
  const image = (wanted.missing && opts.holds?.list().find((h) => h.container === id(root))?.to) || wanted.image;
  const network = link(root, name);
  const net = await inspect(network);
  return net?.Labels?.['tubd.gateway'] === id(root) ? { image, gateway: addresses(net, network) } : { image };
}
async function ensure(
  root: string,
  name: string,
  server: string,
  subnets: Subnets,
  recorded: string[],
  head: Head | undefined,
  opts: GatewayOptions,
) {
  const image = await ensureGateway(root, server, head, opts);
  const gateway = id(root),
    network = link(root, name);
  if (!(await inspect(network))) {
    const subnet = await subnets.allocate(recorded, 29);
    try {
      await docker('network', 'create', '--internal', '--subnet', subnet, '--label', 'tubd.gateway=' + gateway, network);
    } finally {
      subnets.settle(subnet);
    }
  }
  return { image, gateway: await connect(network, gateway) };
}
async function ensureGateway(root: string, server: string, head: Head | undefined, opts: GatewayOptions) {
  await mkdir(root, { recursive: true });
  const gateway = id(root);
  const transit = process.env.TUBD_MESH_TRANSIT === '0' ? '0' : '1';
  const dual = process.env.TUBD_MESH_IPV6 === '1';
  const label = (image: string) =>
    createHash('sha256')
      .update(JSON.stringify([image, server, head, transit, dual]))
      .digest('hex');
  const wanted = await wantedImage(root, opts);
  const current = await docker('inspect', '-f', '{{index .Config.Labels "tubd.gateway"}} {{.State.Status}} {{.Config.Image}}', gateway).catch(unlessMissing);
  const [had, state, runs = ''] = current.split(' ');
  // Any other difference needs a new container anyway, so it takes the new image too.
  const same = state === 'running' && had === label(runs);
  const image = wanted.missing ? wanted.image : opts.holds?.pick('gateway', gateway, same ? { running: true, image: runs } : undefined, wanted.image) ?? wanted.image;
  if (!opts.image && image === wanted.image && !(await docker('image', 'inspect', '-f', '{{.Id}}', image).catch(() => '')))
    await docker('build', '-q', '-t', image, '-f', path.join(MESH_ROOT, 'gateway.Dockerfile'), MESH_ROOT);
  if (!same || runs !== image) {
    if (current && !/^[0-9a-f]{64} /.test(current)) throw Error('unexpected container ' + gateway);
    if (current) await docker('rm', '-f', gateway);
    if (dual && !head && !(await inspect('tubd-mesh-dual')))
      await docker('network', 'create', '--ipv6', '--label', 'tubd.mesh-lan=1', 'tubd-mesh-dual');
    await docker(
      'run',
      '-d',
      '--name',
      gateway,
      '--restart',
      'unless-stopped',
      '--label',
      'tubd.gateway=' + label(image),
      '--cap-add',
      'NET_ADMIN',
      '--sysctl',
      'net.ipv4.ip_forward=1',
      '--sysctl',
      'net.ipv4.conf.all.send_redirects=0',
      ...(head ? ['--network', head.network, '-e', 'GATEWAY_ENDPOINT=' + head.endpoint] : dual ? ['--network', 'tubd-mesh-dual'] : []),
      '-v',
      root + ':/state',
      '-e',
      'GATEWAY_SERVER=' + server,
      '-e',
      'GATEWAY_TRANSIT=' + transit,
      image,
    );
    // Reattach all links on upgrades, even if the corresponding tub is paused.
    const networks = await docker('network', 'ls', '--filter', 'label=tubd.gateway=' + gateway, '--format', '{{.Name}}');
    for (const net of networks.split('\n').filter(Boolean)) await connect(net, gateway);
  }
  return image;
}
async function connect(network: string, gateway: string) {
  const net = await inspect(network);
  if (!net?.Internal || net.Labels['tubd.gateway'] !== gateway) throw Error('unexpected mesh link ' + network);
  const at = addresses(net, network);
  if (!Object.values(net.Containers ?? {}).some((c: any) => c.Name === gateway)) await docker('network', 'connect', '--ip', at.router, network, gateway);
  return at;
}
/** The gateway's and the tub's address on a link. */
function addresses(net: { IPAM: { Config: { Subnet: string }[] } }, network: string) {
  const { base } = parseCidr(net.IPAM.Config[0]!.Subnet);
  const ip = (offset: number) => formatCidr({ base: base + offset, bits: 32 }).split('/')[0]!;
  return { network, router: ip(2), via: ip(3) };
}
export async function removeGatewayLink(root: string, name: string, holds?: Holds) {
  return exclusive(root, async () => {
    const gateway = id(root),
      network = link(root, name);
    const net = await inspect(network);
    if (net?.Labels?.['tubd.gateway'] !== gateway) return;
    await docker('network', 'disconnect', '-f', network, gateway).catch(() => {});
    // A head change can precede Compose recreating the namespace holder.
    for (const [container, c] of Object.entries(net.Containers ?? {})) {
      if ((c as { Name: string }).Name === gateway) continue;
      const service = await docker('inspect', '-f', '{{index .Config.Labels "com.docker.compose.service"}}', container).catch(() => '');
      if (service === 'tubd-mesh') await docker('network', 'disconnect', '-f', network, container);
    }
    await docker('network', 'rm', network);
    if (!(await docker('network', 'ls', '-q', '--filter', 'label=tubd.gateway=' + gateway))) {
      await docker('rm', '-f', gateway).catch(() => {});
      holds?.pick('gateway', gateway, undefined, '');
    }
  });
}
