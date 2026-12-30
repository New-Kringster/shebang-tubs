// Disposable WireGuard heads on Docker's bridge, for the Docker checks of the
// mesh. No published ports and no public DNS.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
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
    hub.cfg.endpoint = await docker('inspect', '--format', '{{.NetworkSettings.IPAddress}}', agent) + ':51820';
    for (let i = 0; i < 80 && !hub.view(account).ready; i++) await delay(250);
    assert(hub.view(account).ready, 'agent registered');
    return made;
  }

  async close() {
    for (const { agent } of this.heads) await docker('rm', '-f', '-v', agent).catch(() => {});
    for (const s of this.listeners) { s.close(); s.closeAllConnections(); }
    for (const db of this.databases) db.close();
    await docker('image', 'rm', this.image).catch(() => {});
  }
}
