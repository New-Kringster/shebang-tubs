// Mobile connect: a second way to the dashboard, through the owner's shebang
// account, for the shebang mobile app and for when the dashboard's own
// address is down or blocked. tubd makes a relay of its own on tubs.dev,
// named by the instance's id (m-<uuid>), quietly: nobody picks a name and it
// is not one of the instance's web addresses. Its own frpc connector carries
// only the dashboard, apart from the tubs.dev relay a person may use for
// their tubs, so either can go without the other. The address is the same
// dashboard: the same sign-in, the same private or public setting.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import { DASHBOARD_TUB, FRPC_IMAGE, RELAY_DOMAIN } from './edge.ts';
import type { RelayApi } from './shebang-services.ts';
import { run } from './run.ts';

export interface MobileStatus {
  on: boolean;
  /** m-<uuid>.tubs.dev, once it is set up. */
  host?: string;
  /** healthy: the relay reaches the dashboard; connecting: set up, not yet seen; off; failed: see error. */
  state: 'healthy' | 'connecting' | 'off' | 'failed' | 'unavailable';
  error?: string;
}

type Docker = (args: string[]) => Promise<string>;

export class MobileConnect {
  private readonly dir: string;
  private readonly docker: Docker;
  private readonly relay: () => RelayApi | undefined;
  private readonly instanceId: () => string;
  private readonly uuid: () => string;
  private readonly attach: () => Promise<string | undefined>;
  private readonly network: () => string;
  private readonly image: string;
  private lastError?: string;

  constructor(opts: {
    stateDir: string;
    relay: () => RelayApi | undefined;
    instanceId: () => string;
    /** The instance's own UUID, kept in its settings. */
    uuid: () => string;
    /** Puts tubd on the edge network; returns the service the relay reaches (http://tubd-dashboard:<port>). */
    attach: () => Promise<string | undefined>;
    network: () => string;
    docker?: Docker;
    image?: string;
  }) {
    this.dir = path.join(opts.stateDir, 'mobile-frpc');
    this.relay = opts.relay;
    this.instanceId = opts.instanceId;
    this.uuid = opts.uuid;
    this.attach = opts.attach;
    this.network = opts.network;
    this.docker = opts.docker ?? ((a) => run('docker', a));
    this.image = opts.image ?? FRPC_IMAGE;
  }

  /** The relay's name: m and the instance's UUID without dashes (34 characters; tubs.dev allows 40). */
  get name(): string {
    return `m-${this.uuid().replace(/-/g, '').toLowerCase()}`;
  }
  get host(): string {
    return `${this.name}.${RELAY_DOMAIN}`;
  }
  /** Its connector, beside the instance's tunnels. */
  get container(): string {
    return `tubd-${this.instanceId()}-mobile`;
  }

  private api(): RelayApi {
    const api = this.relay();
    if (!api) throw new TubError(409, 'Mobile connect is a Shebang service: agree to Shebang services and connect your shebang account first');
    return api;
  }

  /** Sets it up, or brings it back: the relay, its one route to the dashboard, and the connector running with the latest configuration. */
  async ensure(): Promise<void> {
    const api = this.api();
    const service = await this.attach();
    if (!service) throw new TubError(501, 'Mobile connect needs tubd to run in Docker');
    try {
      await api.create(this.name, this.instanceId());
      await api.setRoutes(this.name, [{ hostname: this.host, service, tub: DASHBOARD_TUB }]);
      const text = await api.frpcConfig(this.name);
      const file = path.join(this.dir, 'frpc.toml');
      const changed = (await readFile(file, 'utf8').catch(() => '')) !== text;
      if (changed) {
        await mkdir(this.dir, { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, text, { mode: 0o600 });
        await rename(tmp, file);
      }
      const found = await this.docker(['inspect', '-f', '{{.State.Running}}', this.container]).catch(() => '');
      if (!found) {
        await this.docker([
          'run', '-d', '--name', this.container, '--restart', 'unless-stopped',
          '--network', this.network(), '--label', `tubd.instance=${this.instanceId()}`,
          '-v', `${this.dir}:/etc/frp:ro`, this.image, '-c', '/etc/frp/frpc.toml',
        ]);
      } else if (found.trim() !== 'true') await this.docker(['start', this.container]);
      else if (changed) await this.docker(['restart', this.container]);
      this.lastError = undefined;
    } catch (err) {
      this.lastError = (err as Error).message;
      throw err;
    }
  }

  /** Takes it down: the connector, the relay and its name, and the configuration (its token in it). */
  async remove(): Promise<void> {
    await this.docker(['rm', '-f', this.container]).catch(() => undefined);
    await this.relay()?.remove(this.name).catch(() => undefined);
    await rm(this.dir, { recursive: true, force: true });
    this.lastError = undefined;
  }

  /** What shebang services says about it. */
  async status(on: boolean): Promise<MobileStatus> {
    if (!on) return { on, state: 'off' };
    if (this.lastError) return { on, host: this.host, state: 'failed', error: this.lastError };
    const api = this.relay();
    if (!api) return { on, host: this.host, state: 'unavailable', error: 'Shebang services are not connected' };
    const h = (await api.health(this.name)) as { status?: string; error?: string };
    if (h.error) return { on, host: this.host, state: 'failed', error: h.error };
    return { on, host: this.host, state: h.status === 'healthy' ? 'healthy' : 'connecting' };
  }

  /** The connector's address on the edge network: requests from it carry the visitor's address. */
  async address(): Promise<string | undefined> {
    const ip = (await this.docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${this.network()}").IPAddress}}`, this.container]).catch(() => '')).trim();
    return ip || undefined;
  }
}
