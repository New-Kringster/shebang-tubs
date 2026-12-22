import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { run } from './run.ts';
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
export async function gatewayAttachment(
  root: string,
  name: string,
  server: string,
  subnets: Subnets,
  recorded: string[],
  head?: { network: string; endpoint: string },
) {
  return exclusive(root, () => ensure(root, name, server, subnets, recorded, head));
}
async function ensure(
  root: string,
  name: string,
  server: string,
  subnets: Subnets,
  recorded: string[],
  head?: { network: string; endpoint: string },
) {
  await mkdir(root, { recursive: true });
  const image = await gatewayImage();
  if (!(await docker('image', 'inspect', '-f', '{{.Id}}', image).catch(() => '')))
    await docker('build', '-q', '-t', image, '-f', path.join(MESH_ROOT, 'gateway.Dockerfile'), MESH_ROOT);
  const gateway = id(root),
    network = link(root, name);
  const transit = process.env.TUBD_MESH_TRANSIT === '0' ? '0' : '1';
  const dual = process.env.TUBD_MESH_IPV6 === '1';
  const want = createHash('sha256')
    .update(JSON.stringify([image, server, head, transit, dual]))
    .digest('hex');
  const current = await docker('inspect', '-f', '{{index .Config.Labels "tubd.gateway"}} {{.State.Status}}', gateway).catch(() => '');
  if (current !== want + ' running') {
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
      'tubd.gateway=' + want,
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
async function connect(network: string, gateway: string) {
  const net = await inspect(network);
  if (!net?.Internal || net.Labels['tubd.gateway'] !== gateway) throw Error('unexpected mesh link ' + network);
  const { base } = parseCidr(net.IPAM.Config[0].Subnet);
  const ip = (offset: number) => formatCidr({ base: base + offset, bits: 32 }).split('/')[0]!;
  if (!Object.values(net.Containers ?? {}).some((c: any) => c.Name === gateway)) await docker('network', 'connect', '--ip', ip(2), network, gateway);
  return { network, router: ip(2), via: ip(3) };
}
export async function removeGatewayLink(root: string, name: string) {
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
    if (!(await docker('network', 'ls', '-q', '--filter', 'label=tubd.gateway=' + gateway))) await docker('rm', '-f', gateway).catch(() => {});
  });
}
