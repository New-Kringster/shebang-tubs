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
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JsonHubHost } from '../../mesh/src/host.ts';
import { HttpError } from '../../mesh/src/http.ts';
import { Hub, HUB_DEFAULTS } from '../../mesh/src/hub.ts';
import { ClientBuilds, createHubAgentHandler, hubOwnerRoutes, hubPublicRoutes } from '../../mesh/src/hub-routes.ts';
import type { Holds } from './parts/hold.ts';
import { NotHere, orRunning, type Wanted } from './parts/wanted.ts';
import { run as defaultRun, unlessMissing } from './run.ts';
import { meshTopology, type HubJoin, type HubMeshApi, type MeshList } from './shebang-services.ts';
import { connectNetwork } from './docker-net.ts';

/** The only account on an instance's own head. */
export const OWNER = { sub: 'owner' };
/** Not shebang's pool (100.80.0.0/12), so a laptop on both meshes gets no clashing routes. */
export const HEAD_PREFIX = '100.96.0.0/12';
export const DEFAULT_HEAD_PORT = 51820;
export const DEFAULT_HEAD_DEVICES = 250;
// A /20 per owner, fifteen device /24s and one reserved for Assist.
export const MAX_HEAD_DEVICES = 15 * 254;
const AGENT_PORT = 7174;
const CONTROL_ALIAS = 'tubd-head-control';
/** Where the head's own tubs reach its API, on the head's network: what their records say they joined. */
export const OWN_HEAD_SERVER = `http://${CONTROL_ALIAS}:7070`;
/** Where the image keeps mesh/ (beside /opt/tubd, as in the repository). */
export const MESH_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../mesh');

export interface HeadSettings {
  maxDevices?: number;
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
  /** Keeps a running agent on its image until the owner agrees to a newer one; without it the agent is replaced at once. */
  holds?: Holds;
  meshRoot?: string;
  /** The installed parts, for a tubd that carries neither the agent's image nor the clients (src/parts/slim.ts). */
  parts?: Wanted;
  run?: typeof defaultRun;
  /** The agent's listener inside tubd (default 7174; 0 picks one, for tests). */
  agentPort?: number;
}

export class MeshHead {
  private readonly deps: HeadDeps;
  private readonly run: typeof defaultRun;
  private readonly root: string;
  private clientBuilds?: { dir: string; builds: ClientBuilds };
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

  /** The client builds, which the head hands out and its own tubs' sidecars are built from. Throws while they are still on their way. */
  get clientDir(): string {
    return this.deps.parts ? this.deps.parts.clients() : path.join(this.root, 'dist');
  }

  /** What is in clientDir; nothing while that is still on its way. */
  get builds(): ClientBuilds {
    let dir;
    try {
      dir = this.clientDir;
    } catch (err) {
      if (err instanceof NotHere) return new ClientBuilds();
      throw err;
    }
    if (this.clientBuilds?.dir !== dir) this.clientBuilds = { dir, builds: new ClientBuilds(dir) };
    return this.clientBuilds!.builds;
  }

  /** The hub, while the head is on. */
  get hub(): Hub | undefined {
    return this.settings ? this.hubObj : undefined;
  }

  private followsDashboard = false;

  get on(): boolean {
    return !!this.settings;
  }

  /**
   * Turns the head on with these settings, or brings it in line with new ones:
   * the hub's state is read once and kept, the agent is (re)made when its port
   * or image changed (a new image waits for the owner, with holds). Safe to call again at every start.
   * A running agent stays on its image while the wanted one is missing, unless this is to `finish` its restart.
   */
  async start(s: HeadSettings, dashboardUrl?: () => string, finish = false): Promise<void> {
    if (!this.deps.self) throw new HttpError(501, 'a mesh head needs tubd to run in Docker');
    const image = finish ? await this.agentImage() : undefined;
    const cfg = { ...HUB_DEFAULTS, prefix: HEAD_PREFIX, get publicUrl() { return dashboardUrl ? dashboardUrl() : s.publicUrl.replace(/\/$/, ''); }, endpoint: s.endpoint, rateKbps: 0, maxNodes: s.maxDevices ?? DEFAULT_HEAD_DEVICES };
    if (!Number.isInteger(cfg.maxNodes) || cfg.maxNodes < 1 || cfg.maxNodes > MAX_HEAD_DEVICES)
      throw new HttpError(400, 'Maximum devices must be between 1 and ' + MAX_HEAD_DEVICES);
    await mkdir(this.dir, { recursive: true });
    if (!this.host) this.host = await new JsonHubHost(path.join(this.dir, 'hub.json'), { uncapped: () => true, ownerName: () => this.deps.ownerName() }).init();
    if (!this.db) this.db = new DatabaseSync(path.join(this.dir, 'flows.db'));
    // Read the published URL at use time, including for previously issued install links.
    // A switch between a pinned address and dashboard tracking can have the same URL.
    if (!this.hubObj || this.hubObj.cfg.endpoint !== cfg.endpoint || this.hubObj.cfg.publicUrl !== cfg.publicUrl || this.followsDashboard !== !!dashboardUrl) {
      const hub = new Hub(this.host, this.db, cfg);
      await hub.init();
      const used = hub.view(OWNER).nodes.filter(n => n.kind === 'device').length;
      if (cfg.maxNodes < used) throw new HttpError(409, 'Remove devices first. This head has ' + used + ' enrolled devices.');
      this.followsDashboard = !!dashboardUrl;
      this.hubObj = hub;
    } else if (this.hubObj.cfg.maxNodes !== cfg.maxNodes) {
      const used = this.hubObj.view(OWNER).nodes.filter(n => n.kind === 'device').length;
      if (cfg.maxNodes < used) throw new HttpError(409, 'Remove devices first. This head has ' + used + ' enrolled devices.');
      this.hubObj.cfg.maxNodes = cfg.maxNodes;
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
    this.settings = { ...s, maxDevices: cfg.maxNodes, publicUrl: cfg.publicUrl };
    try {
      await this.ensureAgent(s.port, secret, image);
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
    this.deps.holds?.pick('head', this.container, undefined, '');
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
      settings: { ...this.settings, publicUrl: this.hubObj.cfg.publicUrl },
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

  /** The agent's image: the installed part's, or built from mesh/agent.Dockerfile, one tag per recipe. */
  private async agentImage(): Promise<string> {
    if (this.deps.parts) return this.deps.parts.image('head');
    const { createHash } = await import('node:crypto');
    const h = createHash('sha256');
    for (const f of ['agent.Dockerfile', 'package.json', 'src/hub-agent.ts', 'src/hub-render.ts']) h.update(await readFile(path.join(this.root, f)));
    const tag = `shebang-tubs/mesh-hub:${h.digest('hex').slice(0, 12)}`;
    const have = await this.run('docker', ['image', 'inspect', '--format', '{{.Id}}', tag]).then(() => true, () => false);
    if (!have) await this.run('docker', ['build', '-q', '-t', tag, '-f', path.join(this.root, 'agent.Dockerfile'), this.root]);
    return tag;
  }

  /** The head's network (made if missing), with tubd on it, and the agent on it with the right port and image. */
  private async ensureAgent(port: number, secret: string, given?: string): Promise<void> {
    const net = this.network;
    const exists = await this.run('docker', ['network', 'inspect', '--format', '{{.Id}}', net]).then(() => true, () => false);
    if (!exists) {
      const subnet = await this.deps.subnet?.().catch(() => undefined);
      await this.run('docker', ['network', 'create', ...(process.env.TUBD_MESH_IPV6 === '1' ? ['--ipv6'] : []), '--label', `tubd.mesh-head=${this.deps.id()}`, ...(subnet ? ['--subnet', subnet] : []), net]).catch(() => undefined);
    }
    const on = await this.run('docker', ['inspect', '--format', `{{if index .NetworkSettings.Networks "${net}"}}yes{{end}}`, this.deps.self!]).then((o) => o.trim() === 'yes', () => false);
    if (!on) await connectNetwork((args) => this.run('docker', args), net, this.deps.self!, { alias: CONTROL_ALIAS });
    const { image, missing } = given ? { image: given, missing: false } : await orRunning(this.agentImage(), this.container, (args) => this.run('docker', args));
    const want = `${image} ${port}`;
    const have = await this.run('docker', ['inspect', '--format', '{{index .Config.Labels "tubd.mesh-head.want"}} {{.State.Status}}', this.container]).then((o) => o.trim(), unlessMissing);
    const [runs = '', onPort, state] = have.split(' ');
    const running = state === 'running' && onPort === String(port);
    // Another port needs a new container anyway, so it takes the new image too.
    const keep = missing ? image : this.deps.holds?.pick('head', this.container, running ? { running, image: runs } : undefined, image) ?? image;
    if (running && runs === keep) return;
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

  /** Machine API requests stay distinct from dashboard requests even while starting. */
  async machines(req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<boolean> {
    if (!this.hub) {
      // Never let a polling machine fall through to dashboard authentication
      // during startup. Older clients interpret a 401 as permanent removal.
      if (url.pathname.startsWith('/hub/v1/')) throw new HttpError(503, 'Mesh head is unavailable. Retry shortly.');
      return false;
    }
    // A download or an install script without the clients would be a broken one.
    if (/^\/(hub\/dl|[ja])\//.test(url.pathname)) void this.clientDir;
    if (url.pathname === '/hub/dl/SHA256SUMS') res.setHeader('X-Tubs-Head', this.deps.ownerName());
    if (url.pathname.startsWith('/j/') && !this.hub.cfg.publicUrl) throw new HttpError(409, 'Publish the dashboard or set a custom mesh address first');
    return hubPublicRoutes(this.hub, this.builds, req, res, url, method);
  }

  /**
   * How this instance's own tubs join it: codes made here, the client build in
   * the image, and tubd and the agent reached on the head's own network.
   */
  async fleetCode(name: string, server: string) {
    const hub = this.need();
    const state = await this.status();
    if (state.agent !== 'running' || !state.ready || state.settings?.publicUrl.replace(/\/$/, '') !== server)
      throw new HttpError(503, 'The leader’s Mesh is unavailable.');
    await hub.putNetwork(OWNER, 'tubs', {});
    const alias = name.slice(0, 32).replace(/-+$/, '');
    const issued = await hub.createCode(OWNER, { network: 'tubs', name: alias, deviceType: 'tub', uses: 1, ttlMinutes: 2 });
    return issued.code;
  }

  async bundledClient() {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const file = 'shebang-mesh-linux-' + arch;
    void this.clientDir;
    const sha256 = (await this.builds.get())[file];
    if (!sha256) throw new HttpError(501, 'This Tubs build does not include the Mesh client.');
    return { url: 'local:' + file, sha256 };
  }

  readonly api: HubMeshApi = {
    join: async (name, network): Promise<HubJoin> => {
      const hub = this.need();
      await hub.putNetwork(OWNER, network, { description: 'Tubs on this instance: each tub with a web app is a machine here' });
      const client = await this.bundledClient();
      const c = await hub.createCode(OWNER, { network, name, deviceType: 'tub', uses: 1, ttlMinutes: 60 }, true);
      return { server: OWN_HEAD_SERVER, code: c.code, client, head: { network: this.network, endpoint: `${this.container}:${HUB_DEFAULTS.listenPort}` } };
    },
    list: async (): Promise<MeshList> => {
      const hub = this.need();
      const v = hub.view(OWNER);
      return {
        loginServer: hub.cfg.publicUrl,
        limit: v.limits.machines,
        domain: v.dns.domain,
        ...meshTopology(v),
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

const badCode = 'This join code is invalid, expired or used up. Ask the head owner for a new code.';

async function enrollmentRequest(url: string, body: object) {
  return fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => { throw new HttpError(502, 'Could not reach the mesh head. Check its address and try again.'); });
}

export async function checkJoinCode(server: string, code: string) {
  const r = await enrollmentRequest(server + '/hub/v1/join/check', { code });
  if (r.status === 404 || r.status === 405) {
    // Older heads have only the installer endpoint. Inspect its code assignment
    // without running the response or following redirects.
    const script = await fetch(server + '/j/' + encodeURIComponent(code), { redirect: 'error', signal: AbortSignal.timeout(15000) })
      .catch(() => { throw new HttpError(502, 'Could not verify the code on this head.'); });
    if (script.ok && (await script.text()).split('\n').includes("code='" + code + "'")) return;
  } else if (r.ok && ((await r.json().catch(() => null)) as { usable?: boolean } | null)?.usable === true) return;
  if (r.status >= 500 || r.status === 429) throw new HttpError(503, 'The mesh head cannot verify this code right now. Try again later.');
  throw new HttpError(400, badCode);
}

/** Register before starting Compose. Only the per-node state reaches Docker.
 * The client reads these same fields in mesh/client/state.go. */
export async function enrollSidecar(join: { server: string; code: string }, hostname: string, dir: string) {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const key = privateKey.export({ format: 'jwk' }).d!;
  const pub = publicKey.export({ format: 'jwk' }).x!;
  const r = await enrollmentRequest(join.server + '/hub/v1/join', {
    code: join.code, publicKey: Buffer.from(pub, 'base64url').toString('base64'), hostname, os: 'Linux',
  });
  if (!r.ok) {
    if (r.status === 404) throw new HttpError(400, badCode);
    const reason = (await r.json().catch(() => ({}))) as { reason?: string };
    if (r.status === 409 && reason.reason === 'limit') throw new HttpError(409, 'This mesh is full. Remove a device or raise the device limit.');
    throw new HttpError(r.status, 'The mesh head refused enrollment. Check the join code and device limit.');
  }
  const { token, ...config } = await r.json() as { token: string; node: { id: string } };
  if (!token || !config.node?.id) throw new HttpError(502, 'The mesh head returned incomplete enrollment data.');
  const tmp = path.join(dir, 'join-' + randomBytes(8).toString('hex'));
  const dest = path.join(dir, 'state.json');
  const revoke = async () => {
    await fetch(join.server + '/hub/v1/node', { method: 'DELETE', headers: { authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => undefined);
  };
  try {
    await writeFile(tmp, JSON.stringify({ server: join.server, token, privateKey: Buffer.from(key, 'base64url').toString('base64'), config }), { flag: 'wx', mode: 0o600 });
    await rm(path.join(dir, 'status.json'), { force: true });
    await rename(tmp, dest);
  } catch (err) {
    await revoke();
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  return async () => {
    await revoke();
    await rm(dest, { force: true }).catch(() => undefined);
  };
}

/** A tub's machine as its sidecar keeps it (shebang-mesh's state.json and status.json). */
interface SidecarState {
  server?: string;
  token?: string;
  config?: { node?: { id?: string; name?: string; address?: string; network?: string; disabled?: boolean } };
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
    const status = JSON.parse(await readFile(path.join(dir, 'status.json'), 'utf8').catch(() => '{}')) as { lastHandshake?: number; controlStale?: boolean; updatedAt?: number; node?: NonNullable<SidecarState['config']>['node'] };
    if (status.node?.id && state.config?.node?.id === status.node.id) state.config.node = status.node;
    return { state, status };
  };
  const mine = async () => {
    const out: { state: SidecarState; hostname: string; lastHandshake?: number; controlStale?: boolean; updatedAt?: number }[] = [];
    for (const { dir, hostname } of await sidecars()) {
      const { state, status } = await read(dir);
      if (state.server?.replace(/\/$/, '') === base && state.token && state.config?.node?.id) out.push({ state, hostname, lastHandshake: status.lastHandshake, controlStale: status.controlStale, updatedAt: status.updatedAt });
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
      const headName = r.headers.get('x-tubs-head');
      return { ...(headName && /^[a-z0-9-]{1,63}$/.test(headName) ? { headName } : {}), server: base, code, client: { url: `${base}/hub/dl/${file}`, sha256 } };
    },
    list: async () => ({
      loginServer: base,
      limit: 0,
      domain: 'mesh.internal',
      nodes: (await mine()).map(({ state, hostname, lastHandshake, controlStale, updatedAt }) => {
        const n = state.config!.node!;
        const seen = lastHandshake ? lastHandshake * 1000 : 0;
        return {
          id: n.id!,
          name: n.name ?? n.id!,
          hostname,
          ...(n.network && { network: n.network }),
          addresses: n.address ? [n.address] : [],
          online: !n.disabled && seen > Date.now() - 3 * 60_000 && (!updatedAt || updatedAt * 1000 > Date.now() - 15_000),
          ...(controlStale && { controlStale: true }),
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
