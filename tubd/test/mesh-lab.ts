// Disposable WireGuard heads on Docker's bridge, and computers with systemd to
// join them, for the Docker checks of the mesh. No published ports and no
// public DNS.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { ClientBuilds, hubPublicRoutes, createHubAgentHandler } from '../../mesh/src/hub-routes.ts';
import { send, HttpError } from '../../mesh/src/http.ts';
import { MESH_ROOT } from '../src/mesh-head.ts';
import { run } from '../src/run.ts';

export const docker = (...args: string[]) => run('docker', args).then(out => out.trim());
export const account = { sub: 'owner' };

export class MeshLab {
  readonly prefix: string;
  readonly heads: { name: string; mesh: string; hub: Hub; agent: string }[] = [];
  private readonly image: string;
  private readonly listeners: Server[] = [];
  private readonly databases: DatabaseSync[] = [];
  private readonly computers: string[] = [];
  private computerImage?: Promise<string>;
  private ip = '';
  constructor(prefix: string) {
    this.prefix = prefix;
    this.image = 'shebang-tubs/test-head:' + prefix.replace(/-$/, '');
  }

  async init() {
    this.ip = await docker('network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}');
    await docker('build', '-q', '-t', this.image, '-f', join(MESH_ROOT, 'agent.Dockerfile'), MESH_ROOT);
  }

  private async listen(server: Server) {
    this.listeners.push(server);
    await new Promise<void>(r => server.listen(0, this.ip, r));
    const address = server.address();
    assert(address && typeof address === 'object');
    return 'http://' + this.ip + ':' + address.port;
  }

  async head(name: string) {
    const db = new DatabaseSync(':memory:');
    this.databases.push(db);
    const hub = new Hub(new JsonHubHost(), db, { ...HUB_DEFAULTS, publicUrl: 'http://' + this.ip, endpoint: this.ip + ':51820' });
    await hub.init();
    const mesh = await this.listen(createServer(async (req, res) => {
      try {
        const url = new URL(req.url!, 'http://local');
        if (!await hubPublicRoutes(hub, new ClientBuilds(), req, res, url, req.method!)) send(res, 404, {});
      } catch (error) {
        // As a real head: a machine only forgets one that says it was removed.
        if (error instanceof HttpError) send(res, error.status, { error: error.message, ...error.extra });
        else send(res, 500, { error: 'unavailable' });
      }
    }));
    const secret = randomBytes(32).toString('base64url');
    const admin = await this.listen(createServer(createHubAgentHandler(hub, secret)));
    const agent = this.prefix + name;
    const made = { name, mesh, hub, agent };
    this.heads.push(made);
    await docker('run', '-d', '--name', agent, '--cap-add', 'NET_ADMIN', '--sysctl', 'net.ipv4.ip_forward=1',
      '--sysctl', 'net.ipv4.conf.all.send_redirects=0', '--sysctl', 'net.netfilter.nf_conntrack_acct=1',
      '-e', 'HUB_CONTROL_URL=' + admin, '-e', 'HUB_AGENT_SECRET=' + secret, this.image);
    hub.cfg.publicUrl = mesh;
    hub.cfg.endpoint = await docker('inspect', '--format', '{{.NetworkSettings.IPAddress}}', agent) + ':51820';
    for (let i = 0; i < 80 && !hub.view(account).ready; i++) await delay(250);
    assert(hub.view(account).ready, 'agent registered');
    return made;
  }

  /** The picture its computers start from, with the client in it. Two people use it: braven (1000) and guest (1001). */
  computerWith(client: string) {
    return this.computerImage ??= (async () => {
      const image = 'shebang-tubs/test-computer:' + this.prefix.replace(/-$/, '');
      const root = await mkdtemp(join(tmpdir(), 'mesh-computer-'));
      try {
        await copyFile(client, join(root, 'shebang-mesh'));
        // Without udev, sysctl and the like: nothing here may reach the real computer.
        await writeFile(join(root, 'Dockerfile'), [
          'FROM debian:bookworm-slim',
          'RUN apt-get update -qq && apt-get install -yqq --no-install-recommends systemd iproute2 iputils-ping nftables curl procps >/dev/null \\',
          '  && systemctl mask systemd-sysctl systemd-modules-load systemd-udevd systemd-remount-fs systemd-logind getty.target dev-hugepages.mount sys-kernel-debug.mount sys-kernel-tracing.mount sys-fs-fuse-connections.mount \\',
          '  && useradd -u 1000 braven && useradd -u 1001 guest',
          'COPY shebang-mesh /usr/local/bin/shebang-mesh',
          'CMD ["/bin/sh", "-c", "mount -o remount,rw /sys/fs/cgroup && exec /lib/systemd/systemd"]',
        ].join('\n'));
        await docker('build', '-q', '-t', image, root);
        return image;
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    })();
  }

  /** A computer that has started, by its container's name. */
  async computer(name: string, client: string, ...options: string[]) {
    const image = await this.computerWith(client), made = this.prefix + name;
    this.computers.push(made);
    await docker('run', '-d', '--name', made, '--hostname', name, '--cap-add', 'NET_ADMIN', '--cap-add', 'SYS_ADMIN',
      '--security-opt', 'apparmor=unconfined', '--security-opt', 'seccomp=unconfined', '--device', '/dev/net/tun',
      '--cgroupns', 'private', '--tmpfs', '/run', '--tmpfs', '/run/lock', '-e', 'container=docker', ...options, image);
    for (let i = 0; i < 80; i++, await delay(250))
      if (/running|degraded/.test(await docker('exec', made, 'sh', '-c', 'systemctl is-system-running || true').catch(() => ''))) return made;
    throw Error(made + ' didn’t start');
  }

  /** Something else on a network, reachable by its address. */
  async device(name: string, client: string, head: { mesh: string }, code: string) {
    const image = await this.computerWith(client), made = this.prefix + name;
    this.computers.push(made);
    await docker('run', '-d', '--name', made, '--cap-add', 'NET_ADMIN', '--device', '/dev/net/tun', '--entrypoint', 'shebang-mesh',
      image, 'up', '--code', code, '--server', head.mesh, '--state', '/tmp/mesh');
    return made;
  }

  async close() {
    for (const name of [...this.computers, ...this.heads.map(h => h.agent)]) await docker('rm', '-f', '-v', name).catch(() => {});
    if (this.computerImage) await this.computerImage.then(image => docker('image', 'rm', image)).catch(() => {});
    for (const s of this.listeners) { s.close(); s.closeAllConnections(); }
    for (const db of this.databases) db.close();
    await docker('image', 'rm', this.image).catch(() => {});
  }
}
