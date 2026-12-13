// Shared volumes (0.51, Plan F): a named volume that every part of a project
// sees, on whichever instance each part runs. tub.yaml says which:
//
//   project: notes
//   shared:
//     uploads: {}
//
// The files live in one S3 bucket on the project's home instance, in a store
// tub tubd writes and runs there: `<project>-s3`, single-node Garage, its data
// on a disk of its own like any tub's, a part of the project on the mesh. Each
// volume is a folder in the bucket, named after the volume.
//
// Parts get the files two ways:
// - mounted: tubd's compose override turns the named volume into one of the
//   rclone Docker volume plugin's, which mounts the bucket's folder (S3, a
//   full local cache). The plugin runs on the host's network, which is not on
//   the mesh, so it reaches the store at a port on 127.0.0.1: the store's own
//   on the home, and elsewhere a gateway tub's, `<project>-s3gw`, which
//   forwards it over the mesh to the store;
// - as S3: S3_ENDPOINT (http://<project>-s3:3900, by part name over the
//   mesh), S3_BUCKET, the key, and the same as AWS_*.
//
// The mesh head settles which instance is home: the first store to claim the
// project's share holds it (PUT /hub/v1/node/share), and the project's
// machines read the key from there with their own tokens. Nothing here is kept
// apart from state.json: a system tub's record holds its port and the key.
import { randomBytes } from 'node:crypto';
import { TubError } from './errors.ts';

export const STORE_IMAGE = 'dxflrs/garage:v2.6.0';
export const GATEWAY_IMAGE = 'alpine/socat:1.8.0.3';
/** Garage's S3 port, inside the store and the gateway. */
export const S3_PORT = 3900;
export const S3_REGION = 'garage';
/** The rclone volume plugin, by the machine's architecture, and the name Docker knows it by. */
export const PLUGIN_VERSION = '1.76.1';
export const PLUGIN_ALIAS = 'rclone';
/**
 * Flags the plugin takes for every volume: it refuses them per volume. From
 * the F0 lab: 2000 small files over a 20 ms link took 21 minutes with rclone's
 * defaults, 9.5 s with these and the per-volume options below.
 */
export const PLUGIN_ARGS = '-v --transfers=32 --checkers=32 --use-server-modtime';
/** Where the plugin keeps its config and cache on the host; it won't enable without them. */
export const PLUGIN_DIRS = ['/var/lib/docker-plugins/rclone/config', '/var/lib/docker-plugins/rclone/cache'];
/** The longest project with shared volumes: its gateway's name, <project>-s3gw, is a tub name (32). */
export const SHARE_PROJECT_MAX = 27;

export const storeName = (project: string): string => `${project}-s3`;
export const gatewayName = (project: string): string => `${project}-s3gw`;

export interface ShareKey {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** A tub tubd runs for a project's shared files, as its record keeps it. */
export interface SystemTub {
  kind: 'store' | 'gateway';
  project: string;
  /** The port on 127.0.0.1 the rclone plugin reaches the store through. */
  port: number;
  /** The bucket's key: the store's own, or what the head gave the gateway. */
  key?: ShareKey;
  /** The instance the files live on. */
  home?: string;
}

/** What the mesh head says about a project's share (GET /hub/v1/node/share). */
export interface HeadShare extends ShareKey {
  project: string;
  home?: string;
  machine: string | null;
  address?: string;
  online: boolean;
  stale: boolean;
}

/** An answer from the head that isn't 200: its status, and {reason, home} when it says. */
export class ShareHeadError extends Error {
  readonly status: number;
  readonly reason?: string;
  readonly home?: string;
  constructor(status: number, message: string, extra: { reason?: string; home?: string } = {}) {
    super(message);
    this.status = status;
    this.reason = extra.reason;
    this.home = extra.home;
  }
}

/** A new key for a project's bucket, in Garage's shapes (GK and 24 hex digits; 64 for the secret). */
export function newKey(project: string): ShareKey {
  return { bucket: project, region: S3_REGION, accessKeyId: `GK${randomBytes(12).toString('hex')}`, secretAccessKey: randomBytes(32).toString('hex') };
}

/** The store tub's files: Garage with one node, its data under data/ (the tub's disk). */
export function storeFiles(project: string, rpcSecret = randomBytes(32).toString('hex')): Record<string, string> {
  return {
    'compose.yaml': `# Written by tubd: ${project}'s shared files (tub.yaml shared:), one S3 bucket.
services:
  garage:
    image: ${STORE_IMAGE}
    restart: unless-stopped
    volumes:
      - ./garage.toml:/etc/garage.toml:ro
      - ./data/meta:/var/lib/garage/meta
      - ./data/data:/var/lib/garage/data
`,
    'tub.yaml': `name: ${storeName(project)}
description: The files ${project}'s parts share, as one S3 bucket. tubd runs it; delete it with shares delete.
icon: database
project: ${project}
`,
    'garage.toml': `# Written by tubd. One node; S3 on ${S3_PORT}, reached over the mesh and, for the volume plugin, on 127.0.0.1.
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "[::]:3901"
rpc_public_addr = "127.0.0.1:3901"
rpc_secret = "${rpcSecret}"

[s3_api]
s3_region = "${S3_REGION}"
api_bind_addr = "[::]:${S3_PORT}"
`,
  };
}

/** The gateway tub's files: S3 on this instance's 127.0.0.1, forwarded over the mesh to the store by its part name. */
export function gatewayFiles(project: string): Record<string, string> {
  return {
    'compose.yaml': `# Written by tubd: the way to ${project}'s shared files from this instance (they live on another).
services:
  gateway:
    image: ${GATEWAY_IMAGE}
    restart: unless-stopped
    command: ["TCP-LISTEN:${S3_PORT},fork,reuseaddr", "TCP:${storeName(project)}:${S3_PORT}"]
`,
    'tub.yaml': `name: ${gatewayName(project)}
description: Forwards ${project}'s shared files from the instance that holds them. tubd runs it.
icon: link
project: ${project}
`,
  };
}

export type GarageCli = (args: string[]) => Promise<{ code: number | null; out: string }>;

/**
 * Brings a new store to one node with a role, the project's bucket, and its
 * key allowed on it. Each step is safe to repeat: a bucket or key already
 * there is fine.
 */
export async function garageInit(cli: GarageCli, key: ShareKey): Promise<void> {
  const must = async (args: string[], ok: RegExp = /$^/) => {
    const r = await cli(args);
    if (r.code !== 0 && !ok.test(r.out)) throw new TubError(502, `the store refused garage ${args[0]} ${args[1] ?? ''}: ${r.out.trim().split('\n').slice(-1)[0]}`);
    return r.out;
  };
  const id = (await must(['node', 'id', '-q'])).trim().split('\n').pop()!.split('@')[0]!;
  if (!/^[0-9a-f]{16,64}$/.test(id)) throw new TubError(502, 'the store did not say its node id');
  const layout = await must(['layout', 'show']);
  if (/No nodes currently have a role/.test(layout)) {
    const version = Number(/Current cluster layout version: (\d+)/.exec(layout)?.[1] ?? '0');
    await must(['layout', 'assign', '-z', 'home', '-c', '1T', id]);
    await must(['layout', 'apply', '--version', String(version + 1)]);
  }
  await must(['bucket', 'create', key.bucket], /BucketAlreadyExists/);
  await must(['key', 'import', '--yes', '-n', key.bucket, key.accessKeyId, key.secretAccessKey], /KeyAlreadyExists/);
  await must(['bucket', 'allow', '--read', '--write', '--owner', key.bucket, '--key', key.accessKeyId]);
}

/**
 * The rclone plugin's options for one volume: the bucket's folder named after
 * the volume, a full local cache, and the F0 lab's settings.
 */
export function volumeOptions(port: number, key: ShareKey, volume: string): Record<string, string> {
  return {
    type: 's3',
    's3-provider': 'Other',
    's3-endpoint': `http://127.0.0.1:${port}`,
    's3-region': key.region,
    's3-access-key-id': key.accessKeyId,
    's3-secret-access-key': key.secretAccessKey,
    's3-no-head': 'true',
    's3-no-check-bucket': 'true',
    path: `${key.bucket}/${volume}`,
    'allow-other': 'true',
    'vfs-cache-mode': 'full',
    'vfs-write-back': '1s',
    'dir-cache-time': '30s',
    'no-modtime': 'true',
    'vfs-fast-fingerprint': 'true',
  };
}

/** The S3 settings a part gets, under both names apps look for. */
export function shareEnv(project: string, key: ShareKey): Record<string, string> {
  const endpoint = `http://${storeName(project)}:${S3_PORT}`;
  return {
    S3_ENDPOINT: endpoint,
    S3_REGION: key.region,
    S3_BUCKET: key.bucket,
    S3_ACCESS_KEY_ID: key.accessKeyId,
    S3_SECRET_ACCESS_KEY: key.secretAccessKey,
    S3_FORCE_PATH_STYLE: 'true',
    AWS_ENDPOINT_URL: endpoint,
    AWS_ENDPOINT_URL_S3: endpoint,
    AWS_REGION: key.region,
    AWS_DEFAULT_REGION: key.region,
    AWS_ACCESS_KEY_ID: key.accessKeyId,
    AWS_SECRET_ACCESS_KEY: key.secretAccessKey,
    AWS_S3_FORCE_PATH_STYLE: 'true',
  };
}

/** The volume plugin Docker reports for a volume made by it (`docker volume inspect`). */
export const isPluginDriver = (driver: string): boolean => driver === PLUGIN_ALIAS || driver === `${PLUGIN_ALIAS}:latest`;

// --- deciding the home -------------------------------------------------------

export interface ShareDeps {
  /** This instance's system tubs for the project, from state.json. */
  local(project: string): Promise<{ store?: { tub: string; sys: SystemTub }; gateway?: { tub: string; sys: SystemTub } }>;
  /** A machine token of a tub here in the project (any part, a store or a gateway), if one has joined. */
  token(project: string, prefer?: string): Promise<string | undefined>;
  /**
   * Writes and deploys a system tub, puts it on the mesh and waits for its
   * machine to join (its token), telling the head its project, gateway or not.
   */
  deploy(name: string, files: Record<string, string>, sys: SystemTub, log: (m: string) => void): Promise<void>;
  /** Keeps a system tub's record (the key it holds, its home). */
  record(name: string, sys: SystemTub): Promise<void>;
  remove(name: string): Promise<void>;
  /** Runs the garage command in the store. */
  garage(name: string): GarageCli;
  /** The head, as a machine: read, claim or forget the project's share. */
  head(token: string, method: 'GET' | 'PUT' | 'DELETE', body?: ShareKey): Promise<{ share: HeadShare | null } | { deleted: boolean }>;
  /** This instance's name, which the others show as where the files live. */
  place(): string;
  /** Installs and enables the volume plugin, if it isn't. */
  plugin(): Promise<void>;
}

/** What a part's override needs: the port on 127.0.0.1 and the key. */
export interface ShareConn {
  project: string;
  role: 'home' | 'remote';
  port: number;
  key: ShareKey;
  home?: string;
}

/**
 * Decides where a project's files live and readies this instance to reach
 * them, before a part that shares a volume starts:
 *
 * - a store here: this is the home; it claims the share (again) at the head;
 * - else the head is asked, with any machine of the project here; with none,
 *   a gateway is made first (it reads the share and is needed anyway unless
 *   this turns out to be the home);
 * - the head knows a home: a gateway here forwards to it; refused while the
 *   head doesn't hear from the store;
 * - it knows none: this instance becomes the home (a store, Garage set up, the
 *   claim). Another instance claiming first wins: the store made here goes.
 *
 * One project at a time on this instance.
 */
export class Shares {
  private readonly deps: ShareDeps;
  private queue = new Map<string, Promise<unknown>>();

  constructor(deps: ShareDeps) {
    this.deps = deps;
  }

  ensure(project: string, log: (m: string) => void = () => undefined): Promise<ShareConn> {
    const prev = this.queue.get(project) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(() => this.ensureNow(project, log));
    this.queue.set(project, next);
    void next.finally(() => {
      if (this.queue.get(project) === next) this.queue.delete(project);
    }).catch(() => undefined);
    return next;
  }

  private async ensureNow(project: string, log: (m: string) => void): Promise<ShareConn> {
    await this.deps.plugin();
    const d = this.deps;
    let { store, gateway } = await d.local(project);
    if (store) return this.home(project, store.tub, store.sys, log);

    let token = await d.token(project);
    if (!token) {
      log(`Making ${gatewayName(project)}, this instance's way to ${project}'s shared files`);
      await d.deploy(gatewayName(project), gatewayFiles(project), { kind: 'gateway', project, port: 0 }, log);
      ({ gateway } = await d.local(project));
      token = await d.token(project, gatewayName(project));
      if (!token) throw new TubError(504, `${gatewayName(project)} didn't join the mesh head in time: try again in a minute`);
    }
    const asked = (await d.head(token, 'GET')) as { share: HeadShare | null };
    if (asked.share) return this.remote(project, asked.share, gateway, log);

    // No home yet: this instance becomes it.
    log(`${project} keeps its shared files here: making ${storeName(project)}`);
    const key = newKey(project);
    await d.deploy(storeName(project), storeFiles(project), { kind: 'store', project, port: 0, key, home: d.place() }, log);
    ({ store } = await d.local(project));
    if (!store) throw new TubError(500, `${storeName(project)} was deployed but isn't recorded`);
    try {
      const conn = await this.home(project, store.tub, store.sys, log);
      if (gateway) await d.remove(gateway.tub).catch(() => undefined);
      return conn;
    } catch (err) {
      if (!(err instanceof ShareHeadError && err.status === 409 && err.reason === 'taken')) throw err;
      // Another instance claimed it first: its home wins, and the store made here goes.
      log(`${err.home ?? 'Another instance'} claimed ${project}'s shared files first: using its`);
      await d.remove(store.tub);
      const t = gateway ? await d.token(project, gateway.tub) : await d.token(project);
      if (!t) throw new TubError(504, `no machine of ${project} here is on the mesh head to read the share: try again in a minute`);
      const again = (await d.head(t, 'GET')) as { share: HeadShare | null };
      if (!again.share) throw new TubError(409, `${project}'s share was claimed and then forgotten: try again`);
      return this.remote(project, again.share, gateway, log);
    }
  }

  /** The store is here: its Garage set up, its share claimed at the head. */
  private async home(project: string, tub: string, sys: SystemTub, log: (m: string) => void): Promise<ShareConn> {
    const d = this.deps;
    const key = sys.key ?? newKey(project);
    await garageInit(d.garage(tub), key);
    const token = await d.token(project, tub);
    if (!token) throw new TubError(504, `${tub} hasn't joined the mesh head yet: try again in a minute`);
    await d.head(token, 'PUT', key);
    const home = d.place();
    if (!sys.key || sys.home !== home) await d.record(tub, { ...sys, key, home });
    log(`${project}'s shared files live here, in ${tub}`);
    return { project, role: 'home', port: sys.port, key, home };
  }

  /** The files live on another instance: a gateway here forwards to it. */
  private async remote(project: string, share: HeadShare, gateway: { tub: string; sys: SystemTub } | undefined, log: (m: string) => void): Promise<ShareConn> {
    const d = this.deps;
    const where = share.home ?? share.machine ?? 'another instance';
    if (share.stale) throw new TubError(409, `${project}'s shared files were kept on ${where}, whose store has left the mesh: bring it back, or delete the share there (shares delete ${project}) to start over`);
    if (!share.online) throw new TubError(409, `${project}'s shared files live on ${where}, which the mesh head can't reach right now: start it, then deploy again`);
    const key: ShareKey = { bucket: share.bucket, region: share.region, accessKeyId: share.accessKeyId, secretAccessKey: share.secretAccessKey };
    if (!gateway) {
      log(`${project}'s shared files live on ${where}: making ${gatewayName(project)} to reach them`);
      await d.deploy(gatewayName(project), gatewayFiles(project), { kind: 'gateway', project, port: 0, key, ...(share.home ? { home: share.home } : {}) }, log);
      gateway = (await d.local(project)).gateway;
      if (!gateway) throw new TubError(500, `${gatewayName(project)} was deployed but isn't recorded`);
    }
    if (JSON.stringify(gateway.sys.key) !== JSON.stringify(key) || gateway.sys.home !== share.home) {
      await d.record(gateway.tub, { ...gateway.sys, key, ...(share.home ? { home: share.home } : {}) });
    }
    log(`${project}'s shared files live on ${where}, reached through ${gateway.tub}`);
    return { project, role: 'remote', port: gateway.sys.port, key, ...(share.home ? { home: share.home } : {}) };
  }
}

/** The services in a compose document that mount any of `volumes` (short or long syntax). */
export function servicesMounting(compose: unknown, volumes: readonly string[]): string[] {
  const want = new Set(volumes);
  const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const services = rec(compose) && rec(compose.services) ? compose.services : {};
  return Object.entries(services)
    .filter(([, svc]) => {
      const vols = rec(svc) && Array.isArray(svc.volumes) ? svc.volumes : [];
      return vols.some((v) => (typeof v === 'string' ? want.has(v.split(':')[0]!) : rec(v) && (v.type === undefined || v.type === 'volume') && typeof v.source === 'string' && want.has(v.source)));
    })
    .map(([name]) => name);
}
