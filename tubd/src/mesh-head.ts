// The instance as its own mesh head (0.40, Braven 2026-12-10: "let the users
// host their own"). The same hub shebang services runs (mesh/, kept in this
// repository), for one owner: tubd keeps its state, answers machines on its
// own port, and runs the hub's agent beside it.
//
//   state     .tubd/mesh-head/hub.json (networks, machines, rules, codes),
//             flows.db, and the agent's secret; the agent's WireGuard key in
//             .tubd/mesh-head/agent (its volume)
//   agent     tubd-<id>-hub: WireGuard and nftables in its own namespace
//             (NET_ADMIN), UDP <port> on the host to its 51820, built here from
//             /opt/mesh/agent.Dockerfile. It reaches tubd on a network of their
//             own, tubd-<id>-head, where tubd answers as tubd-head-control:7174.
//   machines  /hub/v1/*, /j/<code>, /a/<code>, /assist/*, /hub/dl/* on tubd's
//             port and its public address; nothing else is open without a key.
//   own tubs  their sidecars join tubd-<id>-head too, and reach tubd's API
//             (tubd-head-control:7070) and the agent (tubd-<id>-hub:51820)
//             there: not through the host (tubd binds 127.0.0.1 by default) and
//             not round the router (which may not turn back to its own address).
//
// Off keeps the state (machines come back when it is on again) and removes the
// agent, so nothing listens on UDP.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { HttpError } from '../../mesh/src/http.ts';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { ClientBuilds, createHubAgentHandler, hubOwnerRoutes, hubPublicRoutes } from '../../mesh/src/hub-routes.ts';
import { run as defaultRun } from './run.ts';
import type { HubJoin, HubMeshApi, MeshList } from './shebang-services.ts';
import { connectNetwork } from './docker-net.ts';

/** The only account on an instance's own head. */
export const OWNER = { sub: 'owner' };
/** Not shebang's pool (100.80.0.0/12), so a laptop on both meshes gets no clashing routes. */
export const HEAD_PREFIX = '100.96.0.0/12';
export const DEFAULT_HEAD_PORT = 51820;
const AGENT_PORT = 7174;
const CONTROL_ALIAS = 'tubd-head-control';
/** Where the head's own tubs reach its API, on the head's network: what their records say they joined. */
export const OWN_HEAD_SERVER = `http://${CONTROL_ALIAS}:7070`;
/** Where the image keeps mesh/ (beside /opt/tubd, as in the repository). */
export const MESH_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../mesh');

export interface HeadSettings {
  /** Where machines send WireGuard, as they reach this host: a public address or name, and the port. */
  endpoint: string;
  /** The UDP port on this host. */
  port: number;
  /** Where machines reach the head's API (join, config, downloads): this instance's public address. */
  publicUrl: string;
}

export interface HeadStatus {
  on: boolean;
  /** The agent has checked in: machines can join. */
  ready: boolean;
  settings?: HeadSettings;
  agent?: string;
  machines: number;
  error?: string;
}

export interface HeadDeps {
  stateDir: string;
  /** The instance's id (the edge's), for container and network names. */
  id: () => string;
  /** tubd's own container, to put on the head's network; absent outside Docker (then there is no head). */
  self?: string;
  ownerName: () => string;
  /** A small subnet for the head's network when tubd makes it (src/subnets.ts); absent, Docker picks one. */
  subnet?: () => Promise<string>;
  meshRoot?: string;
  run?: typeof defaultRun;
  /** The agent's listener inside tubd (default 7174; 0 picks one, for tests). */
  agentPort?: number;
}

export class MeshHead {
  private readonly deps: HeadDeps;
  private readonly run: typeof defaultRun;
  private readonly root: string;
  readonly builds: ClientBuilds;
  private host?: JsonHubHost;
  private db?: DatabaseSync;
  private hubObj?: Hub;
  private listener?: Server;
  private sweeper?: NodeJS.Timeout;
  private settings?: HeadSettings;
  private lastError?: string;

  constructor(deps: HeadDeps) {
    this.deps = deps;
    this.run = deps.run ?? defaultRun;
    this.root = deps.meshRoot ?? MESH_ROOT;
    this.builds = new ClientBuilds(path.join(this.root, 'dist'));
  }

  private get dir(): string {
    return path.join(this.deps.stateDir, 'mesh-head');
  }

  private get container(): string {
    return `tubd-${this.deps.id()}-hub`;
  }

  private get network(): string {
    return `tubd-${this.deps.id()}-head`;
  }

  /** The client builds in tubd's image, which the head hands out and its own tubs' sidecars are built from. */
  get clientDir(): string {
    return path.join(this.root, 'dist');
  }

  /** The hub, while the head is on. */
  get hub(): Hub | undefined {
    return this.settings ? this.hubObj : undefined;
  }

  get on(): boolean {
    return !!this.settings;
  }

  /**
   * Turns the head on with these settings, or brings it in line with new ones:
   * the hub's state is read once and kept, the agent is (re)made when its port
   * or image changed. Safe to call again at every start.
   */
  async start(s: HeadSettings): Promise<void> {
    if (!this.deps.self) throw new HttpError(501, 'a mesh head needs tubd to run in Docker');
    const cfg = { ...HUB_DEFAULTS, prefix: HEAD_PREFIX, publicUrl: s.publicUrl.replace(/\/$/, ''), endpoint: s.endpoint, rateKbps: 0, maxNodes: 250 };
    await mkdir(this.dir, { recursive: true });
    if (!this.host) this.host = await new JsonHubHost(path.join(this.dir, 'hub.json'), { uncapped: () => true, ownerName: () => this.deps.ownerName() }).init();
    if (!this.db) this.db = new DatabaseSync(path.join(this.dir, 'flows.db'));
    // The hub reads its config once: a new endpoint or address means a new Hub on the same state.
    if (!this.hubObj || this.hubObj.cfg.endpoint !== cfg.endpoint || this.hubObj.cfg.publicUrl !== cfg.publicUrl) {
      this.hubObj = new Hub(this.host, this.db, cfg);
      await this.hubObj.init();
    }
    const secret = await this.secret();
    if (!this.listener) {
      // One handler per Hub: a new endpoint makes a new Hub on the same state.
      const handlers = new WeakMap<Hub, ReturnType<typeof createHubAgentHandler>>();
      this.listener = createServer((req, res) => {
        const hub = this.hubObj;
        if (!hub) return void res.writeHead(503).end();
        let h = handlers.get(hub);
        if (!h) handlers.set(hub, (h = createHubAgentHandler(hub, secret)));
        void h(req, res);
      });
      await new Promise<void>((ok, fail) => this.listener!.once('error', fail).listen(this.deps.agentPort ?? AGENT_PORT, '0.0.0.0', ok));
    }
    if (!this.sweeper) {
      this.sweeper = setInterval(() => void this.hubObj?.sweep().catch((e: Error) => console.error(`mesh head: ${e.message}`)), 5_000);
      this.sweeper.unref();
    }
    this.settings = { ...s, publicUrl: cfg.publicUrl };
    try {
      await this.ensureAgent(s.port, secret);
      this.lastError = undefined;
    } catch (err) {
      this.lastError = (err as Error).message;
      throw err;
    }
  }

  /** Off: the agent goes (nothing listens on UDP); the state stays for when it is on again. */
  async stop(): Promise<void> {
    this.settings = undefined;
    await this.run('docker', ['rm', '-f', this.container]).catch(() => undefined);
    if (this.listener) await new Promise<void>((r) => this.listener!.close(() => r()));
    this.listener = undefined;
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = undefined;
  }

  async close(): Promise<void> {
    if (this.listener) await new Promise<void>((r) => this.listener!.close(() => r()));
    this.listener = undefined;
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = undefined;
    this.db?.close();
    this.db = undefined;
  }

  async status(): Promise<HeadStatus> {
    if (!this.settings || !this.hubObj) return { on: false, ready: false, machines: 0 };
    const agent = await this.run('docker', ['inspect', '--format', '{{.State.Status}}', this.container]).then((o) => o.trim(), () => 'missing');
    const v = this.hubObj.view(OWNER);
    return {
      on: true,
      ready: v.ready,
      settings: this.settings,
      agent,
      machines: v.nodes.filter((n) => n.kind === 'device').length,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  /** The secret the agent shows tubd, made once. */
  private async secret(): Promise<string> {
    const f = path.join(this.dir, 'agent-secret');
    const have = (await readFile(f, 'utf8').catch(() => '')).trim();
    if (have.length >= 32) return have;
    const made = randomBytes(32).toString('base64url');
    await writeFile(f, made + '\n', { mode: 0o600 });
    return made;
  }

  /** The agent's image: built from mesh/agent.Dockerfile, one tag per recipe. */
  private async agentImage(): Promise<string> {
    const { createHash } = await import('node:crypto');
    const h = createHash('sha256');
    for (const f of ['agent.Dockerfile', 'package.json', 'src/hub-agent.ts', 'src/hub-render.ts']) h.update(await readFile(path.join(this.root, f)));
    const tag = `shebang-tubs/mesh-hub:${h.digest('hex').slice(0, 12)}`;
    const have = await this.run('docker', ['image', 'inspect', '--format', '{{.Id}}', tag]).then(() => true, () => false);
    if (!have) await this.run('docker', ['build', '-q', '-t', tag, '-f', path.join(this.root, 'agent.Dockerfile'), this.root]);
    return tag;
  }

  /** The head's network (made if missing), with tubd on it, and the agent on it with the right port and image. */
  private async ensureAgent(port: number, secret: string): Promise<void> {
    const net = this.network;
    const exists = await this.run('docker', ['network', 'inspect', '--format', '{{.Id}}', net]).then(() => true, () => false);
    if (!exists) {
      const subnet = await this.deps.subnet?.().catch(() => undefined);
      await this.run('docker', ['network', 'create', '--label', `tubd.mesh-head=${this.deps.id()}`, ...(subnet ? ['--subnet', subnet] : []), net]).catch(() => undefined);
    }
    const on = await this.run('docker', ['inspect', '--format', `{{if index .NetworkSettings.Networks "${net}"}}yes{{end}}`, this.deps.self!]).then((o) => o.trim() === 'yes', () => false);
    if (!on) await connectNetwork((args) => this.run('docker', args), net, this.deps.self!, { alias: CONTROL_ALIAS });
    const image = await this.agentImage();
    const want = `${image} ${port}`;
    const have = await this.run('docker', ['inspect', '--format', '{{index .Config.Labels "tubd.mesh-head.want"}} {{.State.Status}}', this.container]).then((o) => o.trim(), () => '');
    if (have === `${want} running`) return;
    await this.run('docker', ['rm', '-f', this.container]).catch(() => undefined);
    await this.run('docker', [
      'run', '-d', '--name', this.container, '--restart', 'unless-stopped',
      '--label', `tubd.mesh-head=${this.deps.id()}`, '--label', `tubd.mesh-head.want=${want}`,
      '--network', net,
      '-p', `${port}:${HUB_DEFAULTS.listenPort}/udp`,
      '--cap-add', 'NET_ADMIN',
      '--sysctl', 'net.ipv4.ip_forward=1', '--sysctl', 'net.ipv4.conf.all.send_redirects=0', '--sysctl', 'net.netfilter.nf_conntrack_acct=1',
      '-e', `HUB_CONTROL_URL=http://${CONTROL_ALIAS}:${(this.listener?.address() as AddressInfo | null)?.port ?? AGENT_PORT}`,
      '-e', `HUB_AGENT_SECRET=${secret}`,
      '-e', 'NODE_NO_WARNINGS=1',
      '-v', `${path.join(this.dir, 'agent')}:/var/lib/shebang-hub`,
      image,
    ]);
  }

  /** The owner's routes (/v1/hub/*), for the action layer. */
  owner(req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<void> {
    return hubOwnerRoutes(this.hub, OWNER, req, res, url, method);
  }

  /** Machines' routes; false for any other path, or while the head is off. */
  async machines(req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<boolean> {
    if (!this.hub) return false;
    return hubPublicRoutes(this.hub, this.builds, req, res, url, method);
  }

  /**
   * How this instance's own tubs join it: codes made here, the client build in
   * the image, and tubd and the agent reached on the head's own network.
   */
  readonly api: HubMeshApi = {
    join: async (name, network): Promise<HubJoin> => {
      const hub = this.need();
      await hub.putNetwork(OWNER, network, { description: 'Tubs on this instance: each tub with a web app is a machine here' });
      const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
      const file = `shebang-mesh-linux-${arch}`;
      const sha256 = (await this.builds.get())[file];
      if (!sha256) throw new HttpError(501, `this tubd has no ${file} to run (it was built without mesh/client)`);
      const c = await hub.createCode(OWNER, { network, name, uses: 1, ttlMinutes: 60 });
      return { server: OWN_HEAD_SERVER, code: c.code, client: { url: `local:${file}`, sha256 }, head: { network: this.network, endpoint: `${this.container}:${HUB_DEFAULTS.listenPort}` } };
    },
    list: async (): Promise<MeshList> => {
      const hub = this.need();
      const v = hub.view(OWNER);
      return {
        loginServer: this.settings!.publicUrl,
        limit: v.limits.machines,
        domain: v.dns.domain,
        nodes: v.nodes
          .filter((n) => n.kind === 'device')
          .map((n) => ({
            id: n.id,
            name: n.name,
            hostname: n.hostname ?? n.name,
            addresses: [n.address],
            online: n.online,
            ...(n.lastHandshakeAt ? { lastSeen: n.lastHandshakeAt } : {}),
            dnsName: `${n.name}.${v.dns.domain}`,
          })),
      };
    },
    remove: async (id) => {
      await this.need().removeNode(OWNER, id).catch((e: HttpError) => {
        if (e.status !== 404) throw e;
      });
    },
  };

  private need(): Hub {
    if (!this.hub) throw new HttpError(409, 'this instance\'s mesh head is off: turn it on in Settings > Mesh');
    return this.hub;
  }
}

/** A tub's machine as its sidecar keeps it (shebang-mesh's state.json and status.json). */
interface SidecarState {
  server?: string;
  token?: string;
  config?: { node?: { id?: string; name?: string; address?: string } };
}

/**
 * Another head the owner joined (another tubs instance's, or any hub) with a
 * join code that has several uses: each tub joins with it, under its own
 * hostname. With no key to that head, tubd knows its machines from what their
 * sidecars keep, and takes one off with that machine's own token.
 */
export function joinedHead(server: string, code: string, sidecars: () => Promise<{ dir: string; hostname: string }[]>, fetchFn: typeof fetch = fetch): HubMeshApi {
  const base = server.replace(/\/$/, '');
  const read = async (dir: string) => {
    const state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8').catch(() => '{}')) as SidecarState;
    const status = JSON.parse(await readFile(path.join(dir, 'status.json'), 'utf8').catch(() => '{}')) as { lastHandshake?: number };
    return { state, status };
  };
  const mine = async () => {
    const out: { state: SidecarState; hostname: string; lastHandshake?: number }[] = [];
    for (const { dir, hostname } of await sidecars()) {
      const { state, status } = await read(dir);
      if (state.server?.replace(/\/$/, '') === base && state.token && state.config?.node?.id) out.push({ state, hostname, lastHandshake: status.lastHandshake });
    }
    return out;
  };
  return {
    join: async () => {
      const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
      const file = `shebang-mesh-linux-${arch}`;
      const r = await fetchFn(`${base}/hub/dl/SHA256SUMS`, { signal: AbortSignal.timeout(15_000) }).catch((e: Error) => {
        throw new HttpError(502, `can't reach the mesh head at ${base}: ${e.message}`);
      });
      if (!r.ok) throw new HttpError(502, `the mesh head at ${base} answered ${r.status} for its client builds`);
      const sha256 = (await r.text()).split('\n').map((l) => l.trim().split(/\s+/)).find((f) => f[1] === file)?.[0];
      if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) throw new HttpError(502, `the mesh head at ${base} has no ${file} to run`);
      return { server: base, code, client: { url: `${base}/hub/dl/${file}`, sha256 } };
    },
    list: async () => ({
      loginServer: base,
      limit: 0,
      domain: 'mesh.internal',
      nodes: (await mine()).map(({ state, hostname, lastHandshake }) => {
        const n = state.config!.node!;
        const seen = lastHandshake ? lastHandshake * 1000 : 0;
        return {
          id: n.id!,
          name: n.name ?? n.id!,
          hostname,
          addresses: n.address ? [n.address] : [],
          online: seen > Date.now() - 3 * 60_000,
          ...(seen ? { lastSeen: new Date(seen).toISOString() } : {}),
          dnsName: `${n.name}.mesh.internal`,
        };
      }),
    }),
    remove: async (id) => {
      const m = (await mine()).find((x) => x.state.config!.node!.id === id);
      if (!m) throw new HttpError(404, 'no machine of this instance\'s tubs with that id on the joined head');
      const r = await fetchFn(`${base}/hub/v1/node`, { method: 'DELETE', headers: { authorization: `Bearer ${m.state.token}` }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok && r.status !== 404 && r.status !== 410) throw new HttpError(502, `the mesh head at ${base} answered ${r.status}`);
    },
  };
}
