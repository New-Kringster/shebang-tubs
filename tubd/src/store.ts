// TubStore: every operation tubd performs on tubs. One operation at a time,
// so ports and folders never race.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse, parseDocument } from 'yaml';
import { extractTubZip, RUN_GUIDE, tempDir, writeTubZip } from './archive.ts';
import { TubCompose, type ServiceStatus } from './compose.ts';
import { dockerExec, dockerRun, SHELL, type ExecOptions, type ExecResult, type ExecSession } from './terminal.ts';
import { CgroupControl, parseLimits, parseSize, sliceName, type Limits as TubLimits, type SliceUsage } from './limits.ts';
import { DiskControl, type DiskStatus, type MachineDisks, type TubDisk } from './disks.ts';
import type { MobileConnect, MobileStatus } from './mobile.ts';
import { adoptCompose, fixedContainerNames, namedVolumes } from './compose-import.ts';
import { RELAY_DOMAIN, tubAlias, type Edge, type Route, type TunnelStatus } from './edge.ts';
import { normalName } from './names.ts';
import { PROVIDER_ENV, sherlockRedirects, tubAuthUrls, type ProviderId, type Providers, type ProvidersStatus, type ProvidersUpdate, type TestLogin } from './providers.ts';
import { runGuide } from './guide.ts';
import { ICON_COLOR, ICON_MAX_BYTES, ICON_NAME, ICON_TYPES, isIconFile, UPLOADED_ICON, type IconLibrary } from './icons.ts';
import { TubError } from './errors.ts';
import { listDir, readText as readTubFile, writeText as writeTubFile, type FileListing, type FileText } from './files.ts';
import { fixedHostPorts, lintTub, type LintIssue } from './lint.ts';
import { accountRequired, readMeta, TUB_NAME, type TubMeta } from './meta.ts';
import { Organizer, type Arrangement } from './organize.ts';
import { BLOCK_BITS, overlaps, parseCidr, SubnetError, Subnets, tubNetworks } from './subnets.ts';
import { builtImageName, buildOverride, type OverrideExtras, MESH_DOCKERFILE, MESH_DOCKERFILE_LOCAL, MESH_LAN_NETWORK, MESH_SERVICE, meshImage, PROJECT_PREFIX, type EdgeAttach, type MeshAttach } from './override.ts';
import { run } from './run.ts';
import { lookup } from 'node:dns/promises';
import type { ProxyInput } from './proxies.ts';
import { DeployLogs, type DeployWriter } from './deploy-log.ts';
import { addressesOf, allocatePort, hostnamesOf, StateFile, takenPorts, type Address, type External, type InstanceState, type Source, type TubRecord } from './state.ts';
import { BETA_NEEDED, SERVICES_ENV, type HubMeshApi, type RelayCheck, type ShebangServices } from './shebang-services.ts';
import { Projects, type HeadProject, type LocalPart } from './projects.ts';
import { gatewayName, isPluginDriver, PLUGIN_ALIAS, PLUGIN_ARGS, PLUGIN_DIRS, PLUGIN_VERSION, S3_PORT, servicesMounting, ShareHeadError, Shares, shareEnv, storeName, volumeOptions, type HeadShare, type ShareKey, type SystemTub } from './shares.ts';
import { DEFAULT_HEAD_PORT, joinedHead, OWN_HEAD_SERVER, type HeadStatus, type MeshHead } from './mesh-head.ts';
import type { MeshHeadChoice } from './instance.ts';
import type { ServicesConsent } from './consent.ts';
import type { Activity } from './activity.ts';
import { checkRepoName, type GitHub, type Pull } from './github.ts';
import { editEnv, envView, parseEnv, type EnvView } from './env.ts';
import type { SharedKeys, SharedKeyView } from './keys.ts';
import type { Offsite, OffsiteCopy } from './offsite.ts';
import { cronMatches, nextRun, parseCron, TaskRuns, type TaskDecl, type TaskRun } from './tasks.ts';
import { checkPreviewSettings, overlayEnv, previewLabel, previewName, wanted, type PreviewInput, type PreviewOf, type PreviewSettings } from './previews.ts';
import { applyPack, usesFrontend, type BuildChoice } from './buildpacks.ts';
import { ensureSiteImages, protectSiteFiles, siteImagesIn } from './sites.ts';
import { runsShared, SharedSites, SiteCompose, SITE_COMPOSE_MARK } from './shared-sites.ts';
import { Builders } from './builder.ts';
import type { Templates } from './templates.ts';
import type { Alerts } from './alerts.ts';
import { statfs } from 'node:fs/promises';
import { History, type Version } from './history.ts';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AgentKeys } from './agents.ts';
import { Watcher } from './watch.ts';
import { dockerBytes, isRange, Metrics, parseDockerStat, RANGES, type Reading, type Series, type TubReading } from './metrics.ts';
export { dockerBytes };
import { Snapshots, type Limits, type Snapshot, type SnapshotReason } from './snapshots.ts';
import type { InstanceSettings } from './instance.ts';
import { DEPLOYMENT_FILE, DEPLOYMENT_MOUNT, deploymentEnv, nextDeployment, placeHash, readDeployment, renderDeployment, writeDeployment, type Deployment } from './deployment.ts';

export interface StoreConfig {
  /** Root folder; must be the same path inside and outside tubd's container. */
  dir: string;
  /** workerd and esbuild for sites (src/sites.ts): /opt/sites in tubd's image. */
  sitesBin?: string;
  /** Tests: a stand-in for the shared sites process. */
  sharedSites?: SharedSites;
  /** The app templates catalogue. */
  templates?: Templates;
  /** Off-site copies of snapshots, to S3-compatible storage. */
  offsite?: Offsite;
  /** Where alerts go: the phone's feed and the owner's webhooks. */
  alerts?: Pick<Alerts, 'emit' | 'resolve' | 'isOpen' | 'get'>;
  /** The BuildKit builder for Railpack plans (default one named <prefix>builder, made when first needed). */
  builders?: Pick<Builders, 'forFrontends'>;
  /** Host name or address used in tub URLs until a tub has a domain. */
  hostAddress: string;
  portRange: readonly [number, number];
  /** Public addresses through Cloudflare Tunnel; without it tubs are LAN-only. */
  edge?: Edge;
  /** Sign-in providers tubs can ask for in tub.yaml. */
  providers?: Providers;
  /** Shebang services (MQTT, TURN) tubs can ask for in tub.yaml. */
  shebang?: ShebangServices;
  /** Shared keys: values kept once for every tub whose tub.yaml needs them. */
  keys?: SharedKeys;
  /** The public icon library tubs pick their icon from. */
  icons?: IconLibrary;
  /** Whether the owner agreed to Shebang services (Sherlock, MQTT, TURN). */
  consent?: ServicesConsent;
  /** The owner's GitHub account, for tubs that follow a repository. */
  github?: GitHub;
  /** Agent keys: their expiry dates, for expiry.soon. */
  agents?: Pick<AgentKeys, 'list'>;
  /** Receipts for what tubd does by itself: deploys GitHub set off, scheduled snapshots. */
  activity?: Pick<Activity, 'add'>;
  /** The instance's name (the dashboard's address) and whether the dashboard is open to the internet. */
  instance?: InstanceSettings;
  /** tubd's version, for each tub's deployment.yaml. */
  version?: string;
  /** Sets limits on the host (tubs' slices); without it limits are unavailable. */
  cgroups?: CgroupControl;
  /** Gives tubs disks of their own; without it data/ is always a plain folder. */
  disks?: DiskControl;
  /** Small subnets for tub networks; absent (tests), Docker picks them from its pools. */
  subnets?: Subnets;
  /** Mobile connect: the dashboard through the owner's shebang account. */
  mobile?: MobileConnect;
  /** Tubs join shebang's mesh hub (TUBD_MESH=hub) rather than the tubs mesh (Headscale); tubs on the other move over. */
  meshHub?: boolean;
  /** This instance as its own mesh head (src/mesh-head.ts), when the owner chose it. */
  meshHead?: MeshHead;
}

/** Where the instance's tubs go on a mesh: a hub (shebang's, its own or another), or shebang's tubs mesh (Tailscale). */
type MeshTarget =
  | { kind: 'tubs'; api: import('./shebang-services.ts').MeshApi }
  | { kind: 'shebang' | 'own' | 'join'; api: HubMeshApi; server: string };

/** An http(s) address with no path, query or fragment, without its trailing slash; a 400 with `why` otherwise. */
function httpUrl(v: string | undefined, why: string): string {
  try {
    const u = new URL((v ?? '').trim());
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) throw new Error();
    return u.origin;
  } catch {
    throw new TubError(400, why);
  }
}

/** The network on the owner's mesh hub that tubs join: tubs on one network reach each other, as on the tubs mesh. */
export const HUB_NETWORK = 'tubs';

/** The dashboard's public address, as Web addresses shows it. */
/** tubs.dev, the Shebang service for instances without a domain of their own. */
export interface RelayStatus {
  domain: string;
  /** The instance's name there (its current name, until connected). */
  name: string;
  connected: boolean;
  /** Whether the owner agreed to Shebang services, and connected their shebang account. */
  agreed: boolean;
  account: boolean;
  /** Whether that account is in the Shebang services beta (tubs.dev needs it; public accounts enter an access code first). */
  beta: boolean;
  /** Mobile connect is on (the dashboard at m-<uuid>.tubs.dev, through the owner's shebang account). */
  mobile: boolean;
}

export interface DashboardAddress {
  /** The instance's name: the address is <name>.<main domain>. */
  name: string;
  /** <name>.<main domain>, once a domain is connected and this tubd can publish the dashboard. */
  host?: string;
  /** Mobile connect's address (m-<uuid>.tubs.dev), when it is on: the dashboard there too, under the same rules. */
  also?: string;
  /** Whether the dashboard itself opens from the internet. The address serves GitHub and agents either way. */
  public: boolean;
  /** reserved: its DNS record and route are in place; taken: someone else's record has that name; waiting: no domain yet; unavailable: this tubd can't publish it. */
  state: 'reserved' | 'taken' | 'waiting' | 'unavailable';
  error?: string;
}

/** How often a tub that follows GitHub asks for new commits: every minute, or every 15 when GitHub reports pushes by webhook. */
export const POLL_MS = 60_000;
export const HOOKED_POLL_MS = 15 * 60_000;
/** Where GitHub sends pushes, on the dashboard's public address. */
export const GITHUB_HOOK_PATH = '/v1/github/webhook';

/** One deploy from a folder that holds the new version. */
interface StagedDeploy {
  /** What the history says happened. */
  message: string;
  /** owner, agent, github or tubd. */
  by?: string;
  /** The GitHub commit, as owner/name@sha, when it came from there. */
  github?: string;
  /** The repository the tub follows from now on. */
  source?: Source;
  /** Push the new code to the tub's repository (an upload to a tub that follows GitHub). */
  push?: boolean;
  /** false: no snapshot of the data first (a restore that took one already). */
  snapshot?: boolean;
  /** Why the snapshot before it is taken. */
  reason?: SnapshotReason;
  /** How to build it when the folder has no compose file. */
  build?: BuildChoice;
  /** A pull request's preview: .env.preview is laid over .env, and the tub remembers the pull request. */
  preview?: PreviewOf;
  /** Images kept from an earlier deploy of the same code (a revert): service -> image, used instead of building. */
  images?: Map<string, string>;
  /** A tub tubd runs for a project's shared files (its port is given here when 0). */
  system?: SystemTub;
}

/** How many of a tub's latest versions keep their built images, so going back to one needs no build. */
const KEEP_IMAGE_VERSIONS = 5;

/** .env keys tubd writes itself: a restored .env keeps today's values, so sign-in and services keep working. */
const MANAGED_ENV = new Set<string>(['TUB_AUTH_PROVIDER', ...PROVIDER_ENV.sherlock, ...PROVIDER_ENV.clerk, ...Object.values(SERVICES_ENV).flat()]);

export { TubError };

export interface DeployResult {
  name: string;
  created: boolean;
  port?: number;
  url?: string;
  publicUrl?: string;
  warnings: LintIssue[];
  built: string[];
  /** The tub's version in its history after the deploy. */
  version?: string;
  /** The snapshot of the data taken before it. */
  snapshot?: string;
  /** The commit pushed to the tub's GitHub repository. */
  pushed?: string;
  /** Its log: GET /v1/tubs/<name>/deploys/<deploy>. */
  deploy?: string;
  /** What to do next, when there is something: a tub with a web service but no public address yet. */
  next?: string;
}

/** The repository a tub follows, as the dashboard shows it. */
export interface SourceInfo extends Source {
  htmlUrl: string;
  /** GitHub reports pushes at once (a webhook); otherwise tubd asks every minute. */
  webhook: boolean;
}

export interface TubInfo {
  name: string;
  port?: number;
  /** On the LAN, through the port tubd assigned. */
  url?: string;
  domain?: string;
  /** https://<domain>, when the tub has a public address. */
  publicUrl?: string;
  /** Each public service, main first: its LAN address and its public addresses. */
  publics?: { service: string; port: number; hostPort?: number; url?: string; addresses: string[] }[];
  /** Addresses that are paused: kept, but offline until resumed. */
  paused?: string[];
  /** Ways in that were set up outside tubd (a reverse proxy, a port forward), each with the service it reaches. */
  external?: { url: string; via?: string; service: string }[];
  /** The tub's icon from the public library (GET /v1/icons/<name>.svg). */
  icon?: string;
  /** The tub's own icon image, when it has one. */
  iconUrl?: string;
  /** The icon's colour, #rrggbb. */
  color?: string;
  /** The sign-in provider tubd gave the tub credentials for. */
  authProvider?: ProviderId;
  /** The tub has a Clerk application of its own that the owner can claim into their Clerk account. */
  authClaimable?: boolean;
  /** The tub's app on shebang services (MQTT, TURN), by id. */
  shebangApp?: string;
  /** On the owner's tubs mesh: the hostname its sidecar reports (it answers at <hostname>.tubs.internal). */
  mesh?: string;
  /** The owner kept it off the mesh while the mesh is on for every tub. */
  meshOff?: boolean;
  /** Fair or Capped, with its settings; absent for Off. */
  limits?: TubLimits;
  /** Its own disk under data/: btrfs or sparse; absent: a plain folder. */
  disk?: 'btrfs' | 'sparse';
  /** Labels the owner gave it. `core` and `hidden` keep it out of the main list. */
  tags?: string[];
  /** The group it sits in on the tubs page. */
  group?: string;
  /** The project it is a part of (tub.yaml project:). */
  project?: string;
  /** Named volumes it shares with the project's other parts (tub.yaml shared:). */
  shared?: string[];
  /** tubd runs it for a project's shared files: the store that holds them, or this instance's gateway to it. */
  system?: 'store' | 'gateway';
  createdAt: string;
  services: ServiceStatus[];
  /** What tubd is doing to the tub right now, if anything (deploying, exporting, ...). */
  activity?: string;
  /** The version in the tub's history its folder holds. */
  version?: string;
  /** The GitHub repository it follows. */
  source?: SourceInfo;
}

/** Whether a file is a zip (PK\x03\x04, or an empty zip's PK\x05\x06). */
async function isZip(file: string): Promise<boolean> {
  const { open } = await import('node:fs/promises');
  const fh = await open(file, 'r');
  try {
    const b = Buffer.alloc(4);
    await fh.read(b, 0, 4, 0);
    return b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5);
  } finally {
    await fh.close();
  }
}

/** A tub's limits as the dashboard and agents see them. */
export type LimitsInfo = TubLimits & {
  supported: boolean;
  reason?: string;
  /** Its containers run in its slice (so the limits apply to them). */
  inSlice: boolean;
  machine: { cpus: number; memoryBytes: number };
  usage?: SliceUsage | { cpuPercent: number; memoryBytes: number };
};

/** A project's shared volumes, as this instance sees them (GET /v1/shares). */
export interface ShareInfo {
  project: string;
  /** The named volumes its parts here share. */
  volumes: string[];
  /** The parts here that mount them. */
  parts: string[];
  /** The instance the files live on. */
  home?: string;
  /** They live here, in `store`. */
  here?: boolean;
  /** The store tub here, on the home. */
  store?: string;
  /** The gateway tub here, elsewhere. */
  gateway?: string;
  /** The port on 127.0.0.1 the volume plugin reaches the files through. */
  port?: number;
  /** Whether the head hears from the store; stale: its store has left the head. */
  online?: boolean;
  stale?: boolean;
  note?: string;
}

/**
 * The service a tub's mesh sidecar shares its network with: the main public
 * one, or for a part of a project with none (a database) its first service.
 */
async function meshService(dir: string, meta: TubMeta): Promise<string | undefined> {
  return meta.public?.service ?? (meta.project ? (await serviceNames(dir))[0] : undefined);
}

/** Every service compose.yaml in `dir` names. */
async function serviceNames(dir: string): Promise<string[]> {
  try {
    const doc = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as { services?: Record<string, unknown> } | null;
    return Object.keys(doc?.services ?? {});
  } catch {
    return [];
  }
}

/** What deploy --wait answers. */
export interface HealthWait {
  state: 'healthy' | 'failed' | 'timeout';
  /** The service that failed. */
  service?: string;
  reason?: string;
  services: { service: string; state: string; health: string; exitCode: number }[];
  /** The failed service's last lines. */
  logs?: string;
  ms: number;
}

export interface TubStats {
  name: string;
  containers: number;
  /** Of one CPU: 250 is two and a half cores busy. */
  cpuPercent: number;
  memoryBytes: number;
  /** The tub folder on disk: code, data, snapshots excluded. */
  diskBytes: number | null;
}

export interface MachineStats {
  cpus: number;
  /** Of the whole machine, 0-100, over a short sample. */
  cpuPercent: number | null;
  load: number[];
  memory: { totalBytes: number; availableBytes: number } | null;
  /** The filesystem that holds the tubs. */
  disk: { totalBytes: number; freeBytes: number } | null;
  uptimeSeconds: number | null;
}

/** The machine over the last two hours: a point every 30 seconds, oldest first. */
export interface MachineHistory {
  /** When each point was taken, in ms since the epoch. */
  at: number[];
  /** Of the whole machine, 0-100, over the half minute before each point. */
  cpuPercent: number[];
  /** Memory in use, 0-100. */
  memoryPercent: number[];
}

export interface Stats {
  machine: MachineStats;
  /** Only in the machine-wide answer. */
  history?: MachineHistory;
  tubs: TubStats[];
  /** What Docker keeps on disk: images, containers, volumes, build cache. */
  docker?: { type: string; bytes: number; reclaimableBytes: number }[];
}

export interface ImageCleanup {
  images: { id: string; tags?: string[]; bytes: number; created: string; why: string }[];
  bytes: number;
}

const round = (n: number) => Math.round(n * 10) / 10;

async function containerStats(): Promise<{ project: string; cpu: number; mem: number; memLimit: number; rx: number; tx: number }[]> {
  const projects = new Map(
    (await run('docker', ['ps', '--format', '{{.ID}}\t{{.Label "com.docker.compose.project"}}']).catch(() => ''))
      .trim().split('\n').filter(Boolean).map((l) => l.split('\t') as [string, string]),
  );
  if (!projects.size) return [];
  // Every running container at once: naming them all (dozens) makes some Docker versions fail with "EOF".
  const out = await run('docker', ['stats', '--no-stream', '--format', '{{json .}}']).catch(() => '');
  return out.trim().split('\n').filter(Boolean).map((l) => {
    const r = JSON.parse(l) as { ID: string; CPUPerc: string; MemUsage: string; NetIO: string };
    const id = [...projects.keys()].find((k) => r.ID.startsWith(k) || k.startsWith(r.ID)) ?? r.ID;
    return { project: projects.get(id) ?? '', ...parseDockerStat({ CPUPerc: r.CPUPerc, MemUsage: r.MemUsage, NetIO: r.NetIO ?? '' }) };
  });
}

/**
 * How close a tub is to the memory it may use, 0-100: against its Capped
 * limit, else against the tightest limit one of its containers has of its
 * own (compose's mem_limit). Null when nothing limits it: then only the
 * machine's memory does, and that is the machine's alert.
 */
export function memoryPressure(containers: { mem: number; memLimit: number }[], cap: number | undefined, machineBytes: number): number | null {
  if (cap) return round((100 * containers.reduce((x, c) => x + c.mem, 0)) / cap);
  // A container without a limit of its own reports the machine's memory (or close to it) as its limit.
  const own = containers.filter((c) => c.memLimit > 0 && (!machineBytes || c.memLimit < machineBytes * 0.95));
  return own.length ? round(Math.max(...own.map((c) => (100 * c.mem) / c.memLimit))) : null;
}

async function machineStats(dir: string): Promise<MachineStats> {
  const os = await import('node:os');
  const { statfs } = await import('node:fs/promises');
  const cpuTimes = async () => {
    const line = (await readFile('/proc/stat', 'utf8').catch(() => '')).split('\n')[0] ?? '';
    const n = line.trim().split(/\s+/).slice(1).map(Number);
    return n.length >= 4 ? { idle: n[3]! + (n[4] ?? 0), total: n.reduce((a, b) => a + b, 0) } : undefined;
  };
  const a = await cpuTimes();
  await new Promise((r) => setTimeout(r, 250));
  const b = await cpuTimes();
  const mem = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(mem)?.[1] ?? NaN) * 1024;
  const fs = await statfs(dir).catch(() => undefined);
  const up = Number((await readFile('/proc/uptime', 'utf8').catch(() => '')).split(' ')[0]);
  return {
    cpus: os.availableParallelism(),
    cpuPercent: a && b && b.total > a.total ? round(100 * (1 - (b.idle - a.idle) / (b.total - a.total))) : null,
    load: os.loadavg().map(round),
    memory: Number.isFinite(kb('MemTotal')) ? { totalBytes: kb('MemTotal'), availableBytes: kb('MemAvailable') } : null,
    disk: fs ? { totalBytes: fs.blocks * fs.bsize, freeBytes: fs.bavail * fs.bsize } : null,
    uptimeSeconds: Number.isFinite(up) ? Math.round(up) : null,
  };
}

/** A folder's size on disk (du), or null when it can't be measured in time. */
async function folderBytes(dir: string): Promise<number | null> {
  const out = await Promise.race([run('du', ['-sk', dir]).catch(() => ''), new Promise<string>((r) => setTimeout(() => r(''), 10_000))]);
  const k = Number(out.split('\t')[0]);
  return out && Number.isFinite(k) ? k * 1024 : null;
}

async function dockerDisk(): Promise<{ type: string; bytes: number; reclaimableBytes: number }[]> {
  const out = await run('docker', ['system', 'df', '--format', '{{json .}}']).catch(() => '');
  return out.trim().split('\n').filter(Boolean).map((l) => {
    const r = JSON.parse(l) as { Type: string; Size: string; Reclaimable: string };
    return { type: r.Type, bytes: dockerBytes(r.Size), reclaimableBytes: dockerBytes(r.Reclaimable) };
  });
}

/** One line of a tub's boot log. */
export interface BootLine {
  at: string;
  service: string;
  text: string;
}

/** A tub's boot log: its services' starts and every line since the first. */
export interface BootLog {
  /** When the tub last started: the earliest start among its containers now. */
  since?: string;
  services: (ServiceStatus & { startedAt?: string; restarts: number })[];
  lines: BootLine[];
  /** More lines were printed than are shown. */
  truncated: boolean;
}

/** How far bringing every tub in line with the instance's mesh switch has got. */
export interface MeshSync {
  running: boolean;
  done: number;
  total: number;
  /** The tub joining or leaving now. */
  current?: string;
  /** Tubs that could not join or leave, and why. */
  errors: Record<string, string>;
  /** Why nothing could happen at all. */
  error?: string;
}

/** One of tubd's own containers. */
export interface CoreContainer {
  /** Its Docker name. */
  id: string;
  kind: 'tubd' | 'cloudflared' | 'frpc' | 'other';
  /** What it does, in a few words. */
  label: string;
  image: string;
  /** running, exited, restarting, ... */
  state: string;
  /** Docker's own words: "Up 3 hours", "Exited (1) 2 minutes ago". */
  status: string;
  createdAt?: string;
}

function coreView(r: Record<string, unknown>, self: string | undefined): CoreContainer {
  const id = String(r.Names ?? r.ID ?? '');
  const image = String(r.Image ?? '');
  const kind: CoreContainer['kind'] = self && String(r.ID ?? '').startsWith(self) ? 'tubd' : /cloudflared/.test(image) ? 'cloudflared' : /frpc/.test(image) ? 'frpc' : 'other';
  const label = { tubd: 'The tubs daemon: dashboard, API and every tub', cloudflared: 'Cloudflare Tunnel connector: your own domain', frpc: 'tubs.dev relay connector', other: 'Started by tubd' }[kind];
  return { id, kind, label, image, state: String(r.State ?? ''), status: String(r.Status ?? ''), ...(r.CreatedAt ? { createdAt: String(r.CreatedAt) } : {}) };
}

/** Kept in place when a deploy replaces a tub's code. */
const KEEP_ON_UPDATE = new Set(['data', 'restore', '.env']);
/** What a template export leaves out: everything but the code. */
const TEMPLATE_LEAVES_OUT = ['data', 'restore', '.env', DEPLOYMENT_FILE];

export class TubStore {
  readonly tubsDir: string;
  readonly stateDir: string;
  private readonly cfg: StoreConfig;
  /** Files-only sites, served together by one workerd (src/shared-sites.ts). */
  readonly sites: SharedSites;
  private readonly state: StateFile;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly activity = new Map<string, string>();
  readonly history: History;
  readonly snapshots: Snapshots;
  /** Every deploy's steps and output. */
  readonly deploys: DeployLogs;
  /** Each tub's scheduled task runs. */
  readonly taskRuns: TaskRuns;
  /** Tasks running now, as tub/task: one run of a task at a time. */
  private readonly tasksRunning = new Set<string>();
  /** The last minute the schedule was checked for, so a late tick runs what it missed once. */
  private tasksTick?: number;
  /** Off-site copies, one after another. */
  private offsiteQueue: Promise<void> = Promise.resolve();
  private readonly builders: Pick<Builders, 'forFrontends'>;
  /** Tags and groups, apart from state.json. */
  private readonly organizer: Organizer;
  /** Projects across instances: told to the mesh head, listed for the project view. */
  readonly projects: Projects;
  /** Projects' shared volumes: where the files live, and the store or gateway tub here. */
  readonly shares: Shares;
  /** Bringing every tub in line with the instance's mesh switch. */
  private meshSync: MeshSync = { running: false, done: 0, total: 0, errors: {} };
  private meshSyncing?: Promise<void>;
  private meshAgain = false;
  /** Sizes on disk change slowly and cost a du each: kept a minute, so the dashboard can poll the machine's figures. */
  private readonly sizes = new Map<string, { at: number; bytes: Promise<number | null> }>();
  /** Usage over time, the machine's and each tub's: opened by init(), sampling once start() is called. */
  metrics?: Metrics;
  private cpuTimes?: { idle: number; total: number };
  /** Memory, snapshots, tunnels, expiry and disk clean-up, each minute with the health checks. */
  private watcher?: Watcher;
  /** docker events, for out-of-memory kills. */
  private events?: import('node:child_process').ChildProcess;
  private eventsStopped = false;

  constructor(cfg: StoreConfig) {
    this.cfg = cfg;
    this.tubsDir = path.join(cfg.dir, 'tubs');
    this.stateDir = path.join(cfg.dir, '.tubd');
    this.state = new StateFile(this.stateDir);
    this.history = new History(this.stateDir);
    this.snapshots = new Snapshots(this.stateDir);
    this.deploys = new DeployLogs(this.stateDir);
    this.taskRuns = new TaskRuns(this.stateDir);
    this.builders = cfg.builders ?? new Builders(`${PROJECT_PREFIX}builder`);
    this.organizer = new Organizer(this.stateDir);
    this.projects = new Projects({
      local: () => this.projectParts(),
      place: () => this.dashboardAddress().name,
      call: (server, token, method, body) => this.headProjectCall(server, token, method, body),
      log: (m) => console.error(m),
    });
    this.shares = new Shares({
      local: (project) => this.systemTubs(project),
      token: (project, prefer) => this.projectToken(project, prefer),
      deploy: (name, files, sys, log) => this.deploySystem(name, files, sys, log),
      record: (name, sys) => this.recordSystem(name, sys),
      // Inside the deploy that needs the files, which holds the lock: never busy() again.
      remove: (name) => this.removeOneNow(name),
      garage: (name) => async (args) => {
        const r = await this.exec(name, 'garage', ['/garage', ...args], { timeoutMs: 30_000 });
        return { code: r.exitCode, out: `${r.stdout}\n${r.stderr}` };
      },
      head: (token, method, body) => this.headShareCall(token, method, body),
      place: () => this.dashboardAddress().name,
      plugin: () => this.ensurePlugin(),
    });
    this.sites = cfg.sharedSites ?? new SharedSites({ stateDir: this.stateDir, binDir: cfg.sitesBin, container: () => `tubd-${cfg.edge?.instanceId || 'local'}-sites` });
    if (cfg.disks) this.snapshots.removeSubvolume = (dir) => cfg.disks!.deleteSnapshot(dir);
  }

  async init(): Promise<void> {
    for (const d of [this.tubsDir, this.stateDir, path.join(this.stateDir, 'overrides'), path.join(this.stateDir, 'staging')]) {
      await mkdir(d, { recursive: true });
    }
    await this.snapshots.init();
    await this.organizer.init();
    this.metrics ??= new Metrics(path.join(this.stateDir, 'metrics.db'), { read: () => this.reading() });
  }

  /**
   * One reading for the metrics: the machine (CPU busy since the last
   * reading) and each tub's containers added up.
   */
  private async reading(): Promise<Reading> {
    const [state, containers] = await Promise.all([this.state.read(), containerStats()]);
    const line = (await readFile('/proc/stat', 'utf8').catch(() => '')).split('\n')[0] ?? '';
    const n = line.trim().split(/\s+/).slice(1).map(Number);
    const times = n.length >= 4 ? { idle: n[3]! + (n[4] ?? 0), total: n.reduce((a, b) => a + b, 0) } : undefined;
    const before = this.cpuTimes;
    this.cpuTimes = times;
    const mem = await readFile('/proc/meminfo', 'utf8').catch(() => '');
    const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(mem)?.[1] ?? NaN) * 1024;
    const total = kb('MemTotal'), free = kb('MemAvailable');
    const fs = await statfs(this.tubsDir).catch(() => undefined);
    const os = await import('node:os');
    const tubs: Record<string, TubReading> = {};
    for (const [name, rec] of Object.entries(state.tubs)) {
      const mine = containers.filter((c) => c.project === `${PROJECT_PREFIX}${name}`);
      if (!mine.length) continue;
      tubs[name] = {
        cpuPercent: mine.reduce((x, c) => x + c.cpu, 0),
        memoryBytes: mine.reduce((x, c) => x + c.mem, 0),
        memoryPressure: memoryPressure(mine, rec.limits?.mode === 'capped' ? rec.limits.memory : undefined, Number.isFinite(total) ? total : 0),
        rxBytes: mine.reduce((x, c) => x + c.rx, 0),
        txBytes: mine.reduce((x, c) => x + c.tx, 0),
      };
    }
    return {
      machine: {
        // The first reading after a start has nothing to compare with: no CPU figure rather than 0.
        cpuPercent: times && before && times.total > before.total ? 100 * (1 - (times.idle - before.idle) / (times.total - before.total)) : null,
        memoryBytes: Number.isFinite(total) && Number.isFinite(free) ? total - free : 0,
        memoryTotalBytes: Number.isFinite(total) ? total : 0,
        load: os.loadavg()[0] ?? 0,
        diskPercent: fs && fs.blocks > 0 ? 100 * (1 - fs.bavail / fs.blocks) : null,
      },
      tubs,
    };
  }

  /**
   * Runs changes one at a time. Reads (list, get, logs) skip the queue so the
   * dashboard stays live during a long deploy or export.
   */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** `exclusive`, recording what is happening to the tub until it finishes. */
  private busy<T>(name: string, what: string, fn: () => Promise<T>): Promise<T> {
    this.activity.set(name, what);
    return this.exclusive(fn).finally(() => {
      if (this.activity.get(name) === what) this.activity.delete(name);
    });
  }

  private tubDir(name: string): string {
    return path.join(this.tubsDir, name);
  }
  private overrideFile(name: string): string {
    return path.join(this.stateDir, 'overrides', `${name}.yaml`);
  }
  private url(port: number | undefined): string | undefined {
    return port === undefined ? undefined : `http://${this.cfg.hostAddress}:${port}`;
  }
  /** What the tub sees as TUB_PUBLIC_URL: its public address, else an external route to it, else its LAN address. */
  private publicUrl(rec: Pick<TubRecord, 'port' | 'domain'> & Partial<Pick<TubRecord, 'external'>> | undefined): string | undefined {
    if (rec?.domain) return `https://${rec.domain}`;
    const ext = rec?.external?.find((e) => !e.service)?.url;
    return ext ?? this.url(rec?.port);
  }
  /** The latest deployment.yaml of each tub, for its TUB_* variables. */
  private readonly deployments = new Map<string, Deployment>();

  private compose(name: string, dir: string, rec: Pick<TubRecord, 'port' | 'ports' | 'domain' | 'addresses'> & Partial<Pick<TubRecord, 'external' | 'mesh'>> | undefined, extra: Record<string, string> = {}): TubCompose {
    const d = this.deployments.get(name);
    const env: Record<string, string> = { ...(d ? deploymentEnv(d) : {}), ...extra };
    const url = this.publicUrl(rec);
    if (url) {
      env.TUB_PUBLIC_URL = url;
      env.TUB_PUBLIC_HOST = new URL(url).host;
    }
    // Every address, and each other public service's own, for compose.yaml to pass on.
    const all = hostnamesOf(rec).map((h) => `https://${h}`);
    if (all.length) env.TUB_PUBLIC_URLS = all.join(',');
    for (const [svc, port] of Object.entries(rec?.ports ?? {})) {
      const host = rec?.addresses?.find((a) => a.service === svc)?.host;
      env[`TUB_PUBLIC_URL_${envName(svc)}`] = host ? `https://${host}` : this.url(port)!;
      env[`TUB_PUBLIC_HOST_${envName(svc)}`] = host ?? `${this.cfg.hostAddress}:${port}`;
    }
    const file = path.join(dir, 'compose.yaml');
    const opts = { beforeUp: () => ensureSiteImages(file, this.cfg.sitesBin, name) };
    // The site pack's own compose file: a files-only site runs in the shared workerd instead.
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      // No compose file yet (a tub being made): plain compose.
    }
    if (text.startsWith(SITE_COMPOSE_MARK) || this.sites.has(name)) {
      return new SiteCompose({ name, dir, port: rec?.port, own: !!rec?.mesh || !text.startsWith(SITE_COMPOSE_MARK), shared: this.sites }, name, dir, this.overrideFile(name), env, opts);
    }
    return new TubCompose(name, dir, this.overrideFile(name), env, opts);
  }

  /** Starts the shared sites process if any files-only site should be open; forgets sites whose tubs are gone. */
  async startSites(): Promise<void> {
    const state = await this.state.read();
    await this.sites.init((name) => name in state.tubs);
  }

  /** Host and container port of each public service. */
  private hostPorts(meta: TubMeta, rec: Partial<Pick<TubRecord, 'port' | 'ports'>>): Map<string, { hostPort: number; port: number }> {
    const out = new Map<string, { hostPort: number; port: number }>();
    for (const [i, p] of meta.publics.entries()) {
      const hostPort = i === 0 ? rec.port : rec.ports?.[p.service];
      if (hostPort !== undefined) out.set(p.service, { hostPort, port: p.port });
    }
    return out;
  }

  /** Where the tub runs now, from its record: everything deployment.yaml holds but its history. */
  private placeNow(name: string, meta: TubMeta, rec: Partial<TubRecord>): Omit<Deployment, 'changed_at' | 'previous'> {
    const main = meta.public?.service;
    const services: Deployment['services'] = {};
    for (const [i, p] of meta.publics.entries()) {
      const hostPort = i === 0 ? rec.port : rec.ports?.[p.service];
      const lan = this.url(hostPort);
      const pubs = [
        ...(main ? addressesOf(rec, main) : []).filter((a) => a.service === p.service).map((a) => `https://${a.host}`),
        ...(rec.external ?? []).filter((e) => (e.service ?? main) === p.service).map((e) => e.url),
      ];
      services[p.service] = { port: p.port, ...(hostPort !== undefined ? { host_port: hostPort } : {}), ...(lan ? { lan_url: lan } : {}), ...(pubs[0] ?? lan ? { url: pubs[0] ?? lan } : {}), public_urls: pubs };
    }
    const dash = this.dashboardAddress();
    const all = [...hostnamesOf(rec).map((h) => `https://${h}`), ...(rec.external ?? []).map((e) => e.url)];
    return {
      tub: name,
      instance: {
        name: dash.name,
        ...(this.cfg.edge?.instanceId ? { id: this.cfg.edge.instanceId } : {}),
        ...(this.cfg.version ? { version: this.cfg.version } : {}),
        ...(dash.host && dash.state === 'reserved' ? { dashboard: `https://${dash.host}` } : {}),
      },
      public_url: this.publicUrl(rec),
      lan_url: this.url(rec.port),
      public_urls: all,
      services,
      ...(rec.auth ? { auth: { provider: rec.auth.provider, callbacks: rec.auth.redirects, ...(meta.account && this.publicUrl(rec) ? { account: new URL(meta.account, this.publicUrl(rec)).href } : {}) } } : {}),
      ...(meta.shebang?.length ? { shebang: meta.shebang } : {}),
      timezone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    };
  }

  /**
   * Writes the tub's deployment.yaml into `dir`. For a new version of a tub
   * that exists, where it ran before is the live folder's file; for a new
   * tub, the file it arrived with (an export from another instance).
   */
  private async writeDeploymentFile(name: string, dir: string, meta: TubMeta, rec: Partial<TubRecord>): Promise<Deployment> {
    const live = this.tubDir(name);
    const old = (dir !== live ? await readDeployment(live) : undefined) ?? (await readDeployment(dir));
    const d = nextDeployment(this.placeNow(name, meta, rec), old);
    await writeDeployment(dir, renderDeployment(d));
    this.deployments.set(name, d);
    return d;
  }

  /** The tub's deployment.yaml, as JSON: where it runs now. */
  async deployment(name: string): Promise<Deployment> {
    const state = await this.known(name);
    const dir = this.tubDir(name);
    const found = await readDeployment(dir);
    if (found?.tub) return found as Deployment;
    return nextDeployment(this.placeNow(name, await readMeta(dir), state.tubs[name]!), undefined);
  }

  /** Writes tubd's compose override for the tub in `dir`, and its deployment.yaml. */
  private async writeOverride(name: string, dir: string, meta: TubMeta, rec: Partial<TubRecord>): Promise<void> {
    const d = await this.writeDeploymentFile(name, dir, meta, rec);
    const readers = [...new Set([...(await buildServicesOf(dir)), ...meta.publics.map((p) => p.service)])];
    let edge: EdgeAttach | undefined;
    const main = meta.public?.service;
    // Only public services with an address join the edge network.
    const reached = new Set(main ? addressesOf(rec, main).map((a) => a.service) : []);
    if (reached.size) {
      const e = this.requireEdge();
      await e.ensureNetwork();
      const services = new Map<string, { aliases: string[]; keepDefault: boolean }>();
      for (const p of meta.publics) {
        if (!reached.has(p.service)) continue;
        services.set(p.service, { aliases: [serviceAlias(name, p.service, main!)], keepDefault: !(await declaresNetworks(dir, p.service)) });
      }
      edge = { network: e.network, services };
    }
    let mesh: MeshAttach | undefined;
    const meshMain = rec.mesh ? await meshService(dir, meta) : undefined;
    if (rec.mesh && meshMain) {
      const nets = await serviceNetworks(dir, meshMain);
      if (nets === 'mode') console.error(`${name}: ${meshMain} sets its own network_mode, so it can't go on the mesh`);
      else {
        mesh = { service: meshMain, hostname: rec.mesh.hostname, loginServer: rec.mesh.loginServer, stateDir: this.meshDir(name), networks: nets };
        if (rec.mesh.hub) {
          const lan = await this.meshLan();
          mesh.hub = { image: await this.meshImage(rec.mesh.hub.client), ...(lan ? { lan } : {}), ...(rec.mesh.hub.head ? { head: rec.mesh.hub.head } : {}) };
        }
      }
    }
    const sharedNames = meta.project && meta.shared?.length ? meta.shared : [];
    const volumes = (await this.volumeNames(dir)).filter((v) => !sharedNames.includes(v)).map((v) => ({ name: v, device: path.join(this.tubDir(name), 'data', 'volumes', v) }));
    if (dir === this.tubDir(name)) await this.volumeDirs(name, dir);
    const extras: OverrideExtras = {};
    if (sharedNames.length) {
      const conn = await this.shareConn(meta.project!);
      if (conn) {
        let doc: unknown;
        try {
          doc = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8'));
        } catch {
          doc = undefined;
        }
        const users = new Set(servicesMounting(doc, sharedNames));
        if (mesh) users.add(mesh.service);
        extras.shared = {
          volumes: sharedNames.map((v) => ({ name: v, driver: PLUGIN_ALIAS, options: volumeOptions(conn.port, conn.key, v) })),
          env: { services: [...users], vars: shareEnv(meta.project!, conn.key) },
        };
      }
    }
    if (rec.system?.port) {
      const svc = await meshService(dir, meta);
      if (svc) extras.loopback = { service: svc, hostPort: rec.system.port, port: S3_PORT };
    }
    const cgroup = rec.limits && rec.limits.mode !== 'off' && (await this.cfg.cgroups?.supported())?.ok ? { slice: sliceName(PROJECT_PREFIX, name), services: await serviceNames(dir) } : undefined;
    const subnets = await this.tubSubnets(name, dir, rec);
    await writeFile(this.overrideFile(name), buildOverride(name, this.hostPorts(meta, rec), await buildServicesOf(dir), edge, { services: readers, mount: DEPLOYMENT_MOUNT, hash: placeHash(d) }, mesh, volumes, cgroup, subnets, extras));
  }

  /**
   * The subnet of each of the tub's own networks: the ones it has, else new /26s, kept in the
   * tub's record. One another network took meanwhile (another instance here) is replaced.
   */
  private async tubSubnets(name: string, dir: string, rec: Partial<TubRecord>): Promise<Record<string, string>> {
    const sn = this.cfg.subnets;
    if (!sn || (await runsShared(dir))) return {};
    let nets: string[] = [];
    try {
      const text = await readFile(path.join(dir, 'compose.yaml'), 'utf8').catch(() => '');
      nets = text ? tubNetworks(parse(text)) : [];
    } catch {
      return rec.subnets ?? {};
    }
    // What the state file holds wins: a caller may hold a copy of the record read before another
    // writeOverride gave it subnets, and would otherwise hand out new ones (and recreate the network).
    const saved = { ...(rec.subnets ?? {}), ...((await this.state.read()).tubs[name]?.subnets ?? {}) };
    const have: Record<string, string> = {};
    for (const n of nets) if (saved[n]) have[n] = saved[n]!;
    if (Object.keys(have).length) {
      const mine = `${PROJECT_PREFIX}${name}_`;
      const others = (await sn.dockerNetworks()).filter((x) => !x.name.startsWith(mine));
      for (const [n, s] of Object.entries(have)) if (others.some((o) => overlaps(parseCidr(o.subnet), parseCidr(s)))) delete have[n];
    }
    let missing = nets.filter((n) => !have[n]);
    if (missing.length) {
      // A network of the tub's own that already has a block from the range (a record lost, say): keep it.
      const range = await sn.range();
      const own = await sn.dockerNetworks();
      for (const n of missing) {
        const found = own.find((x) => x.name === `${PROJECT_PREFIX}${name}_${n}`);
        if (found && parseCidr(found.subnet).bits === BLOCK_BITS && overlaps(range, parseCidr(found.subnet))) have[n] = found.subnet;
      }
      missing = nets.filter((n) => !have[n]);
    }
    if (missing.length) {
      const state = await this.state.read();
      const recorded = Object.entries(state.tubs).filter(([n]) => n !== name).flatMap(([, r]) => Object.values(r.subnets ?? {}));
      try {
        for (const n of missing) have[n] = await sn.allocate([...recorded, ...Object.values(have)]);
      } catch (err) {
        if (err instanceof SubnetError) throw new TubError(507, err.message);
        throw err;
      }
    }
    const same = JSON.stringify(have) === JSON.stringify(rec.subnets ?? {});
    if (!same) {
      if (Object.keys(have).length) rec.subnets = have;
      else delete rec.subnets;
      // Kept at once: the caller may not write the state, and a block not kept would be handed out again.
      const state = await this.state.read();
      if (state.tubs[name]) {
        if (rec.subnets) state.tubs[name].subnets = rec.subnets;
        else delete state.tubs[name].subnets;
        await this.state.write(state);
      }
    }
    for (const s of Object.values(have)) sn.settle(s);
    return have;
  }

  /**
   * Moves every tub still on a network Docker sized onto a small one of tubd's, one at a time, so
   * Docker's pools fill up no more. A running tub is brought up again (Compose recreates its
   * network: a few seconds); a stopped one moves when it next starts; a paused one is left alone.
   */
  async moveNetworks(): Promise<void> {
    if (!this.cfg.subnets) return;
    const state = await this.state.read();
    for (const [name, rec] of Object.entries(state.tubs)) {
      await this.busy(name, 'moving to a smaller network', async () => {
        const dir = this.tubDir(name);
        if (await runsShared(dir)) return;
        const meta = await readMeta(dir).catch(() => undefined);
        if (!meta) return;
        const before = JSON.stringify(rec.subnets ?? {});
        const compose = this.compose(name, dir, rec);
        const services = await compose.ps().catch(() => []);
        if (services.some((s) => s.state === 'paused')) return;
        await this.writeOverride(name, dir, meta, rec);
        if (JSON.stringify(rec.subnets ?? {}) === before) return;
        if (services.some((s) => s.state === 'running')) {
          await this.compose(name, dir, rec).up();
          console.error(`${name}: moved to ${Object.entries(rec.subnets ?? {}).map(([n, s]) => `${n} ${s}`).join(', ')}`);
        }
      }).catch((e: Error) => console.error(`${name}: network not moved: ${e.message}`));
    }
    await this.networkUsage().catch(() => undefined);
  }

  private lastNetworks?: { range: string; total: number; used: number; free: number; at: string };
  /** How tubd's tub network range is used: networks free and in use. */
  async networkUsage(): Promise<{ range: string; total: number; used: number; free: number } | undefined> {
    if (!this.cfg.subnets) return undefined;
    const state = await this.state.read();
    const u = await this.cfg.subnets.usage(Object.values(state.tubs).flatMap((r) => Object.values(r.subnets ?? {})));
    this.lastNetworks = { ...u, at: new Date().toISOString() };
    return u;
  }
  /** The last count of tub networks (the alert check refreshes it every 15 minutes). */
  get networks(): { range: string; total: number; used: number; free: number; at: string } | undefined {
    return this.lastNetworks;
  }

  /** The named volumes compose.yaml in `dir` declares that tubd keeps in the tub folder. */
  private async volumeNames(dir: string): Promise<string[]> {
    const text = await readFile(path.join(dir, 'compose.yaml'), 'utf8').catch(() => '');
    try {
      return text ? namedVolumes(parse(text)) : [];
    } catch {
      return [];
    }
  }

  /** Makes the folders that hold the tub's named volumes (a bound local volume needs its folder to exist). */
  private async volumeDirs(name: string, dir: string): Promise<void> {
    for (const v of await this.volumeNames(dir)) await mkdir(path.join(this.tubDir(name), 'data', 'volumes', v), { recursive: true });
  }

  /** The shebang-mesh sidecar's image for a client build, built here the first time (docker build reads no folder). */
  private async meshImage(client: { url: string; sha256: string }): Promise<string> {
    const local = client.url.startsWith('local:') ? client.url.slice('local:'.length) : undefined;
    const tag = meshImage(client.sha256, !!local);
    const have = await run('docker', ['image', 'inspect', '--format', '{{.Id}}', tag]).then(() => true, () => false);
    if (have) return tag;
    // The instance's own head: the build in tubd's image, sent as the build's only file.
    if (local) {
      if (!this.cfg.meshHead || !/^shebang-mesh-linux-[a-z0-9]+$/.test(local)) throw new TubError(501, `no ${local} in this tubd`);
      await run('docker', ['build', '-q', '-t', tag, '--build-arg', `FILE=${local}`, '--build-arg', `SUM=${client.sha256}`, '-f', '-', path.join(this.cfg.meshHead.clientDir)], { input: MESH_DOCKERFILE_LOCAL });
    } else {
      await run('docker', ['build', '-q', '-t', tag, '--build-arg', `URL=${client.url}`, '--build-arg', `SUM=${client.sha256}`, '-'], { input: MESH_DOCKERFILE });
    }
    return tag;
  }

  /**
   * The host's shared sidecar network (MESH_LAN_NETWORK), made the first time, and its subnet,
   * which the sidecar closes to all but WireGuard. Left in place once made: other instances on
   * the host may use it. Without it the tubs still reach each other, through the hub.
   */
  private async meshLan(): Promise<{ network: string; subnet: string } | undefined> {
    const subnet = () => run('docker', ['network', 'inspect', '--format', '{{range .IPAM.Config}}{{.Subnet}} {{end}}', MESH_LAN_NETWORK]).then((out) => out.split(/\s+/).find((x) => /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(x)));
    try {
      // gw_priority (which keeps the default route off it) needs Docker 28, API 1.48.
      const api = (await run('docker', ['version', '--format', '{{.Server.APIVersion}}'])).trim().split('.').map(Number);
      if (!(api[0]! > 1 || (api[0] === 1 && api[1]! >= 48))) return undefined;
      let found = await subnet().catch(() => undefined);
      if (!found) {
        await run('docker', ['network', 'create', '--label', 'tubd.mesh-lan=1', MESH_LAN_NETWORK]).catch(() => undefined); // another instance may have just made it
        found = await subnet();
      }
      return found ? { network: MESH_LAN_NETWORK, subnet: found } : undefined;
    } catch (err) {
      console.error(`mesh: no ${MESH_LAN_NETWORK} network (${(err as Error).message}); tubs on this host meet through the hub`);
      return undefined;
    }
  }

  /** Where a tub's mesh sidecar keeps its Tailscale state: under the state folder, which has the same path on the host. */
  private meshDir(name: string): string {
    return path.join(this.stateDir, 'mesh', name);
  }

  /** What a tub reports to the mesh: <tub>-<instance>, one DNS label. */
  private meshHostname(name: string): string {
    const inst = this.dashboardAddress().name;
    return `${name}-${inst}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63).replace(/-+$/, '');
  }

  /** Shebang services, ready for the mesh: agreed to, connected and in the beta. */
  private meshServices() {
    const svc = this.cfg.shebang;
    if (!svc) throw new TubError(501, 'this tubd was started without shebang services');
    if (!this.cfg.consent?.agreed || !svc.connected) throw new TubError(409, 'tubs mesh is a Shebang service: agree to Shebang services and connect your shebang account first');
    if (!svc.beta) throw new TubError(403, BETA_NEEDED);
    return svc;
  }

  /**
   * Where this instance puts tubs (Settings > Mesh): its own head, another head
   * it joined with a code, or shebang's (the hub with TUBD_MESH=hub, else the
   * tubs mesh). Shebang's need the services agreed to and connected; a 409 says so.
   */
  private meshTarget(): MeshTarget {
    const c = this.cfg.instance?.meshHead;
    if (c?.kind === 'own') {
      const head = this.cfg.meshHead;
      if (!head?.on) throw new TubError(409, 'this instance\'s own mesh head is off: turn it on in Settings > Mesh');
      return { kind: 'own', api: head.api, server: OWN_HEAD_SERVER };
    }
    if (c?.kind === 'join') return { kind: 'join', api: this.joinedApi(c.server, c.code), server: c.server.replace(/\/$/, '') };
    const svc = this.meshServices();
    return this.cfg.meshHub ? { kind: 'shebang', api: svc.hub, server: svc.address } : { kind: 'tubs', api: svc.mesh };
  }

  /** The mesh calls for this instance's tubs on a head joined with a code (their sidecars hold their tokens). */
  private joinedApi(server: string, code: string): HubMeshApi {
    return joinedHead(server, code, async () => {
      const state = await this.state.read();
      return Object.entries(state.tubs).filter(([, r]) => r.mesh?.hub).map(([n, r]) => ({ dir: this.meshDir(n), hostname: r.mesh!.hostname }));
    });
  }

  /** The mesh calls for wherever a tub's machine is now (it may be a head the owner since left), if tubd can reach it. */
  private meshApiFor(mesh: { hub?: unknown; loginServer: string }): HubMeshApi | import('./shebang-services.ts').MeshApi | undefined {
    const svc = this.cfg.shebang;
    const shebang = !!(svc && this.cfg.consent?.agreed && svc.connected);
    if (!mesh.hub) return shebang ? svc!.mesh : undefined;
    if (mesh.loginServer === OWN_HEAD_SERVER) return this.cfg.meshHead?.on ? this.cfg.meshHead.api : undefined;
    const server = mesh.loginServer.replace(/\/$/, '');
    if (svc && server === svc.address.replace(/\/$/, '')) return shebang ? svc.hub : undefined;
    // Any other head: what its sidecar keeps is enough to take it off (no code needed).
    return this.joinedApi(server, '');
  }

  /** The mesh this instance puts tubs on. */
  private meshApi() {
    return this.meshTarget().api;
  }

  /** Whether a tub's machine is where this instance wants it (not left on another mesh or head). */
  private onWantedMesh(rec: TubRecord, target?: MeshTarget): boolean {
    if (!rec.mesh) return false;
    let t = target;
    if (!t) {
      try {
        t = this.meshTarget();
      } catch {
        return true; // nowhere to move it to: leave it be
      }
    }
    if (t.kind === 'tubs') return !rec.mesh.hub;
    return !!rec.mesh.hub && rec.mesh.loginServer.replace(/\/$/, '') === t.server;
  }

  /**
   * Puts the tub on the owner's tubs mesh, or takes it off. On: shebang
   * services hands out a one-time key, and the tub's main service gets a
   * Tailscale sidecar that joins with it (no sign-in: the shebang account is
   * enough) and keeps its state, so it stays joined across redeploys. Off:
   * its machine leaves the mesh and the sidecar goes.
   */
  setMesh(name: string, on: boolean, opts: { auto?: boolean } = {}): Promise<TubInfo> {
    if (on && !opts.auto && !this.meshOn) return Promise.reject(new TubError(409, 'tubs mesh is off for this instance: switch it on in Settings > Mesh, and every tub joins'));
    return this.busy(name, on ? 'joining the mesh' : 'leaving the mesh', () => this.setMeshNow(name, on, opts));
  }

  /** setMesh, under the lock its caller already holds. */
  private async setMeshNow(name: string, on: boolean, opts: { auto?: boolean } = {}): Promise<TubInfo> {
    const state = await this.known(name);
    const rec = state.tubs[name];
    const dir = this.tubDir(name);
    const meta = await readMeta(dir);
    // The owner's own choice for this tub (not the instance switch): remembered while the mesh is on.
    let chose = false;
    if (!opts.auto) {
      if (on && rec.meshOff) {
        delete rec.meshOff;
        chose = true;
      } else if (!on && this.meshOn && !rec.meshOff) {
        rec.meshOff = true;
        chose = true;
      }
    }
    if (on ? this.onWantedMesh(rec) : !rec.mesh) {
      if (chose) await this.state.write(state);
      return this.info(name, state);
    }
    if (on) {
      const target = this.meshTarget();
      const main = await meshService(dir, meta);
      if (!main) throw new TubError(400, 'this tub has no public service (public in tub.yaml) to put on the mesh, and is in no project');
      if (await runsShared(dir)) throw new TubError(409, `${name} is a files-only site, served by the shared sites process: it doesn't go on the mesh`);
      if ((await serviceNetworks(dir, main)) === 'mode') throw new TubError(409, `${main} sets its own network_mode in compose.yaml, so it can't share a mesh sidecar`);
      // On the other mesh (the instance moved between them): off that one first, under the same name.
      if (rec.mesh) {
        const old = rec.mesh;
        delete rec.mesh;
        await this.state.write(state);
        await this.leaveMesh(name, old);
      }
      const hostname = this.meshHostname(name);
      let env: Record<string, string>;
      if (target.kind !== 'tubs') {
        // A machine left from an earlier try would take the name: the tub's own machine keeps it.
        // (On a head joined with a code tubd sees only machines whose sidecars are still here.)
        if (target.kind !== 'join') for (const n of (await target.api.list()).nodes.filter((x) => x.hostname === hostname)) await target.api.remove(n.id);
        const j = await target.api.join(hostname, HUB_NETWORK);
        rec.mesh = { hostname, loginServer: j.server, hub: { client: j.client, ...(j.head ? { head: j.head } : {}) } };
        env = { TUBD_MESH_CODE: j.code };
      } else {
        const key = await target.api.key();
        rec.mesh = { hostname, loginServer: key.loginServer };
        env = { TUBD_MESH_AUTHKEY: key.authKey };
      }
      try {
        await mkdir(this.meshDir(name), { recursive: true });
        await this.writeOverride(name, dir, meta, rec);
        await this.compose(name, dir, rec, env).up();
      } catch (err) {
        delete rec.mesh;
        await this.writeOverride(name, dir, meta, rec).catch(() => undefined);
        await this.compose(name, dir, rec).up().catch(() => undefined);
        throw err;
      }
    } else {
      const old = rec.mesh!;
      delete rec.mesh;
      await this.writeOverride(name, dir, meta, rec);
      await this.compose(name, dir, rec).up();
      await this.leaveMesh(name, old);
    }
    await this.state.write(state);
    this.projects.kick();
    return this.info(name, state);
  }

  /** This instance's tubs as projects need them: their project, their machine on a mesh head, their services. */
  private async projectParts(): Promise<LocalPart[]> {
    const state = await this.state.read();
    return Promise.all(
      Object.entries(state.tubs).map(async ([tub, rec]) => {
        const dir = this.tubDir(tub);
        const meta = await readMeta(dir).catch(() => undefined);
        const services = meta?.project ? await this.compose(tub, dir, rec).ps().catch(() => []) : [];
        return {
          tub,
          ...(meta?.project ? { project: meta.project } : {}),
          ...(rec.system?.kind === 'gateway' ? { role: 'gateway' as const } : {}),
          ...(rec.system ? { system: rec.system.kind } : {}),
          ...(meta?.shared?.length ? { shared: meta.shared } : {}),
          ...(rec.mesh?.hub ? { head: { server: rec.mesh.loginServer.replace(/\/$/, ''), dir: this.meshDir(tub) } } : {}),
          services,
        };
      }),
    );
  }

  /**
   * Asks a mesh head about a machine's project, or tells it, as that machine
   * (its own token). This instance's own head answers in process; any other
   * over HTTP, and one from before projects answers 501.
   */
  private async headProjectCall(server: string, token: string, method: 'GET' | 'PUT', body?: unknown): Promise<HeadProject> {
    if (server === OWN_HEAD_SERVER) {
      const hub = this.cfg.meshHead?.hub;
      if (!hub) throw new TubError(409, 'this instance\'s own mesh head is off');
      const node = hub.nodeByToken(token);
      return (method === 'GET' ? hub.projectOf(node) : await hub.setProject(node, (body ?? {}) as Record<string, unknown>)) as HeadProject;
    }
    const r = await fetch(`${server}/hub/v1/node/project`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    }).catch((e: Error) => {
      throw new TubError(502, `can't reach the mesh head at ${server}: ${e.message}`);
    });
    if (r.status === 404 || r.status === 405) throw new TubError(501, `the mesh head at ${server} doesn't know projects yet`);
    if (!r.ok) throw new TubError(502, `the mesh head at ${server} answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return (await r.json()) as HeadProject;
  }

  // --- shared volumes (src/shares.ts) -----------------------------------------

  /** Shared volumes travel over a mesh head: refused, readably, when this instance isn't on one. */
  private shareReady(): void {
    if (!this.meshOn) throw new TubError(409, 'shared volumes reach the project\'s other instances over the mesh: switch it on in Settings > Mesh (run this instance\'s own head, or join one)');
    if (this.meshTarget().kind === 'tubs') throw new TubError(409, 'shared volumes need a mesh head (this instance\'s own, another instance\'s, or shebang\'s hub), not the Tailscale tubs mesh');
  }

  /** This instance's store and gateway for a project. */
  private async systemTubs(project: string): Promise<{ store?: { tub: string; sys: SystemTub }; gateway?: { tub: string; sys: SystemTub } }> {
    const out: { store?: { tub: string; sys: SystemTub }; gateway?: { tub: string; sys: SystemTub } } = {};
    for (const [tub, rec] of Object.entries((await this.state.read()).tubs)) {
      if (rec.system?.project === project) out[rec.system.kind] = { tub, sys: rec.system };
    }
    return out;
  }

  /** How a part here reaches its project's files: the store's or gateway's port on 127.0.0.1, and the key. */
  private async shareConn(project: string): Promise<{ port: number; key: ShareKey } | undefined> {
    const { store, gateway } = await this.systemTubs(project);
    const t = store?.sys.key ? store : gateway?.sys.key ? gateway : undefined;
    return t ? { port: t.sys.port, key: t.sys.key! } : undefined;
  }

  /** A machine token of a tub here in the project, `prefer` first, then its store, its gateway, its parts. The head is told their projects first. */
  private async projectToken(project: string, prefer?: string): Promise<string | undefined> {
    await this.projects.sync().catch(() => undefined);
    const state = await this.state.read();
    const parts = await Promise.all(Object.keys(state.tubs).map(async (t) => ((await readMeta(this.tubDir(t)).catch(() => undefined))?.project === project ? t : undefined)));
    const order = [...new Set([prefer, storeName(project), gatewayName(project), ...parts].filter((t): t is string => !!t && !!state.tubs[t]?.mesh?.hub))];
    for (const t of order) {
      const s = JSON.parse(await readFile(path.join(this.meshDir(t), 'state.json'), 'utf8').catch(() => '{}')) as { token?: unknown };
      if (typeof s.token === 'string' && s.token) return s.token;
    }
    return undefined;
  }

  /** Writes and deploys a store or gateway tub (unless it is here), puts it on the mesh, and waits for its machine to join. */
  private async deploySystem(name: string, files: Record<string, string>, sys: SystemTub, log: (m: string) => void): Promise<void> {
    const have = (await this.state.read()).tubs[name];
    if (have && !have.system) throw new TubError(409, `a tub named ${name} is already here, and it isn't tubd's: rename it, since ${sys.project}'s shared files need that name`);
    if (!have) {
      // The deploy that needs the files holds the lock already.
      const staging = this.stagingDir(name);
      await mkdir(staging, { recursive: true });
      try {
        for (const [f, text] of Object.entries(files)) await writeFile(path.join(staging, f), text, f.endsWith('.toml') ? { mode: 0o600 } : {});
        await this.deployStaged(name, staging, { message: `tubd made ${name} for ${sys.project}'s shared files`, by: 'tubd', system: sys });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    } else if (sys.key && JSON.stringify(have.system?.key) !== JSON.stringify(sys.key)) {
      await this.recordSystem(name, { ...have.system!, ...sys, port: have.system!.port });
    }
    await this.setMeshNow(name, true, { auto: true });
    const until = Date.now() + 120_000;
    for (;;) {
      if (await this.projectToken(sys.project, name).then((t) => !!t && this.tokenOf(name).then((own) => own === t))) break;
      if (Date.now() > until) throw new TubError(504, `${name} didn't join the mesh head within 2 minutes: its logs say why (GET /v1/tubs/${name}/logs?service=${MESH_SERVICE})`);
      await new Promise((r) => setTimeout(r, 1000));
    }
    log(`${name} is on the mesh`);
  }

  private async tokenOf(tub: string): Promise<string | undefined> {
    const s = JSON.parse(await readFile(path.join(this.meshDir(tub), 'state.json'), 'utf8').catch(() => '{}')) as { token?: unknown };
    return typeof s.token === 'string' && s.token ? s.token : undefined;
  }

  /** Keeps a system tub's record. Called inside the deploy that needs the files, which holds the lock. */
  private async recordSystem(name: string, sys: SystemTub): Promise<void> {
    const state = await this.state.read();
    if (!state.tubs[name]) throw new TubError(404, `${name} is gone`);
    state.tubs[name].system = sys;
    await this.state.write(state);
  }

  /** The mesh head's share calls, as a machine of the project (its own token); this instance's own head answers in process. */
  private async headShareCall(token: string, method: 'GET' | 'PUT' | 'DELETE', body?: ShareKey): Promise<{ share: HeadShare | null } | { deleted: boolean }> {
    const target = this.meshTarget();
    if (target.kind === 'tubs') throw new TubError(409, 'shared volumes need a mesh head, not the Tailscale tubs mesh');
    if (target.server === OWN_HEAD_SERVER) {
      const hub = this.cfg.meshHead?.hub;
      if (!hub) throw new TubError(409, 'this instance\'s own mesh head is off');
      try {
        const node = hub.nodeByToken(token);
        return (method === 'GET' ? hub.shareOf(node) : method === 'PUT' ? await hub.claimShare(node, { ...body }) : await hub.dropShare(node)) as { share: HeadShare | null } | { deleted: boolean };
      } catch (err) {
        const e = err as { status?: number; extra?: Record<string, string>; message: string };
        if (typeof e.status === 'number') throw new ShareHeadError(e.status, e.message, e.extra ?? {});
        throw err;
      }
    }
    const server = target.server.replace(/\/$/, '');
    const r = await fetch(`${server}/hub/v1/node/share`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    }).catch((e: Error) => {
      throw new TubError(502, `can't reach the mesh head at ${server}: ${e.message}`);
    });
    if (r.status === 404 || r.status === 405) throw new ShareHeadError(501, `the mesh head at ${server} doesn't know shared volumes yet`);
    const j = (await r.json().catch(() => ({}))) as { error?: string; reason?: string; home?: string };
    if (!r.ok) throw new ShareHeadError(r.status, j.error ?? `the mesh head at ${server} answered ${r.status}`, { ...(j.reason ? { reason: j.reason } : {}), ...(j.home ? { home: j.home } : {}) });
    return j as { share: HeadShare | null } | { deleted: boolean };
  }

  private pluginReady?: Promise<void>;
  /**
   * The rclone volume plugin, installed and enabled the first time a part
   * shares a volume. On the host first: its folders, and on Ubuntu with
   * AppArmor, fusermount3 allowed dac_override (its profile denies it, and the
   * plugin's mounts fail with "bad mount point: Permission denied").
   */
  private ensurePlugin(): Promise<void> {
    this.pluginReady ??= this.installPlugin().catch((err) => {
      this.pluginReady = undefined;
      throw err;
    });
    return this.pluginReady;
  }

  private async installPlugin(): Promise<void> {
    const have = (await run('docker', ['plugin', 'inspect', '-f', '{{.Enabled}}', PLUGIN_ALIAS]).catch(() => '')).trim();
    if (have === 'true') return;
    const host = `set -e
mkdir -p ${PLUGIN_DIRS.join(' ')}
[ -e /dev/fuse ] || { echo 'this machine has no /dev/fuse, which the volume plugin mounts with' >&2; exit 3; }
if [ -f /etc/apparmor.d/fusermount3 ] && command -v apparmor_parser >/dev/null 2>&1 && ! grep -qs 'capability dac_override' /etc/apparmor.d/local/fusermount3; then
  mkdir -p /etc/apparmor.d/local
  printf '  capability dac_override,\n' >> /etc/apparmor.d/local/fusermount3
  apparmor_parser -r /etc/apparmor.d/fusermount3
  echo 'allowed fusermount3 dac_override (AppArmor), which the volume plugin needs'
fi`;
    try {
      const said = await run('docker', ['run', '--rm', '--privileged', '--pid=host', '--net=none', 'alpine:3', 'nsenter', '-t', '1', '-m', '--', 'sh', '-c', host]);
      if (said.trim()) console.error(`shares: ${said.trim()}`);
    } catch (err) {
      throw new TubError(501, `the host isn't ready for shared volumes: ${(err as Error).message.split('\n').slice(-2).join(' ')}`);
    }
    if (have === 'false') {
      await run('docker', ['plugin', 'set', PLUGIN_ALIAS, `args=${PLUGIN_ARGS}`]).catch(() => undefined);
      await run('docker', ['plugin', 'enable', PLUGIN_ALIAS]);
      return;
    }
    const arch = (await run('docker', ['info', '-f', '{{.Architecture}}'])).trim();
    const tag = arch === 'aarch64' || arch === 'arm64' ? 'arm64' : arch === 'x86_64' || arch === 'amd64' ? 'amd64' : '';
    if (!tag) throw new TubError(501, `the rclone volume plugin isn't made for ${arch}`);
    console.error(`shares: installing the rclone volume plugin (${tag}-${PLUGIN_VERSION})`);
    await run('docker', ['plugin', 'install', '--alias', PLUGIN_ALIAS, '--grant-all-permissions', `rclone/docker-volume-rclone:${tag}-${PLUGIN_VERSION}`, `args=${PLUGIN_ARGS}`]);
  }

  /**
   * Before a part with shared volumes starts: a volume Docker already has with
   * other settings (a local one from before, an older key or port) is taken
   * down and made again by the plugin. Its files are in the bucket, or for a
   * local one in data/volumes, so none are lost.
   */
  private async readySharedVolumes(name: string, meta: TubMeta, compose: ReturnType<TubStore['compose']>, running: boolean, log: DeployWriter): Promise<void> {
    const conn = await this.shareConn(meta.project!);
    if (!conn) throw new TubError(500, `${meta.project}'s shared files aren't set up here`);
    let down = false;
    for (const v of meta.shared ?? []) {
      const vol = `${PROJECT_PREFIX}${name}_${v}`;
      const seen = (await run('docker', ['volume', 'inspect', '-f', '{{.Driver}} {{json .Options}}', vol]).catch(() => '')).trim();
      if (!seen) continue;
      const sp = seen.indexOf(' ');
      const [driver, opts] = [seen.slice(0, sp), seen.slice(sp + 1)];
      const want = volumeOptions(conn.port, conn.key, v);
      const has = JSON.parse(opts || '{}') as Record<string, string> | null;
      const same = isPluginDriver(driver) && JSON.stringify(Object.entries(has ?? {}).sort()) === JSON.stringify(Object.entries(want).sort());
      if (same) continue;
      if (running && !down) {
        log.step('Stopping it to make its shared volumes again');
        await compose.down();
        down = true;
      }
      await run('docker', ['volume', 'rm', vol]);
      log.step(`${v} is now ${meta.project}'s shared ${v} (it was ${isPluginDriver(driver) ? 'set up for an older key or port' : `a ${driver} volume; its files stay in data/volumes/${v}`})`);
    }
  }

  /**
   * Projects' shared volumes as this instance sees them: where the files live,
   * the store or gateway here, and the parts here that mount them. No keys.
   */
  async sharesList(): Promise<ShareInfo[]> {
    const state = await this.state.read();
    const byProject = new Map<string, ShareInfo>();
    const get = (p: string) => byProject.get(p) ?? (byProject.set(p, { project: p, volumes: [], parts: [] }), byProject.get(p)!);
    for (const [tub, rec] of Object.entries(state.tubs)) {
      if (rec.system) {
        const i = get(rec.system.project);
        i[rec.system.kind] = tub;
        if (rec.system.home) i.home = rec.system.home;
        i.here = rec.system.kind === 'store';
        i.port = rec.system.port;
        continue;
      }
      const meta = await readMeta(this.tubDir(tub)).catch(() => undefined);
      if (!meta?.project || !meta.shared?.length) continue;
      const i = get(meta.project);
      i.parts.push(tub);
      i.volumes = [...new Set([...i.volumes, ...meta.shared])].sort();
    }
    for (const i of byProject.values()) {
      i.parts.sort();
      const token = await this.projectToken(i.project).catch(() => undefined);
      if (!token) continue;
      try {
        const r = (await this.headShareCall(token, 'GET')) as { share: HeadShare | null };
        if (r.share) Object.assign(i, { home: r.share.home ?? i.home, online: r.share.online, stale: r.share.stale });
        else i.note = 'the mesh head knows no home for these files yet';
      } catch (err) {
        i.note = `couldn't ask the mesh head: ${(err as Error).message}`;
      }
    }
    return [...byProject.values()].sort((a, b) => a.project.localeCompare(b.project));
  }

  /**
   * Deletes a project's shared files here: on the home the store and every
   * file in it, and the head forgets the share; elsewhere only the gateway
   * (the files stay on the home). Refused while a part here mounts them, or
   * on the home while a part elsewhere is in the project.
   */
  async deleteShare(project: string): Promise<{ deleted: string[]; forgotten: boolean }> {
    const info = (await this.sharesList()).find((i) => i.project === project);
    if (!info || (!info.store && !info.gateway)) throw new TubError(404, `no tub here keeps ${project}'s shared files`);
    if (info.parts.length) throw new TubError(409, `${info.parts.join(', ')} still ${info.parts.length === 1 ? 'mounts' : 'mount'} ${project}'s shared files: take shared: out of ${info.parts.length === 1 ? 'its' : 'their'} tub.yaml and deploy, or delete ${info.parts.length === 1 ? 'it' : 'them'}, first`);
    let forgotten = false;
    if (info.store) {
      const elsewhere = (await this.projects.get(project).catch(() => undefined))?.parts.filter((p) => !p.here && p.part !== info.store) ?? [];
      if (elsewhere.length) throw new TubError(409, `${elsewhere.map((p) => `${p.part}${p.place ? ` on ${p.place}` : ''}`).join(', ')} ${elsewhere.length === 1 ? 'is' : 'are'} still in ${project}, and may use its shared files: take ${elsewhere.length === 1 ? 'it' : 'them'} out of the project first`);
      const token = await this.projectToken(project, info.store);
      if (token) {
        forgotten = ((await this.headShareCall(token, 'DELETE').catch(() => ({ deleted: false }))) as { deleted: boolean }).deleted;
      }
    }
    const deleted: string[] = [];
    for (const t of [info.gateway, info.store]) {
      if (!t) continue;
      await this.remove(t, { system: true });
      deleted.push(t);
    }
    return { deleted, forgotten };
  }

  /** Which head the tubs join, and this instance's own head (whether it runs one or not). */
  async meshHeadView(): Promise<{ choice: { kind: 'shebang'; via: 'hub' | 'tubs mesh' } | { kind: 'join'; server: string } | Extract<MeshHeadChoice, { kind: 'own' }>; own: HeadStatus & { available: boolean }; defaults: { port: number; publicUrl?: string } }> {
    const c = this.cfg.instance?.meshHead;
    const choice = !c || c.kind === 'shebang' ? { kind: 'shebang' as const, via: this.cfg.meshHub ? ('hub' as const) : ('tubs mesh' as const) } : c.kind === 'join' ? { kind: 'join' as const, server: c.server } : c;
    const head = this.cfg.meshHead;
    const own = head ? { ...(await head.status()), available: true } : { on: false, ready: false, machines: 0, available: false, error: 'a mesh head needs tubd to run in Docker' };
    const dash = this.dashboardAddress();
    return { choice, own, defaults: { port: DEFAULT_HEAD_PORT, ...(dash.host && dash.state === 'reserved' ? { publicUrl: `https://${dash.host}` } : {}) } };
  }

  /**
   * Chooses the head the tubs join: shebang's, this instance's own (started
   * here: the agent and its UDP port), or another head with a join code. With
   * the mesh on, the tubs move over in the background (meshStatus); leaving
   * the instance's own head stops it once they have.
   */
  async setMeshHead(i: { kind: string; host?: string; port?: number; publicUrl?: string; server?: string; code?: string }): Promise<{ choice: unknown; sync: MeshSync }> {
    const inst = this.cfg.instance;
    if (!inst) throw new TubError(501, 'this tubd has no instance settings');
    let next: MeshHeadChoice;
    if (i.kind === 'shebang') next = { kind: 'shebang' };
    else if (i.kind === 'own') {
      const head = this.cfg.meshHead;
      if (!head) throw new TubError(501, 'a mesh head needs tubd to run in Docker');
      const host = (i.host ?? '').trim().toLowerCase();
      if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) throw new TubError(400, 'host is the address or name machines reach this host at, such as mesh.example.com or 203.0.113.7');
      const port = i.port ?? DEFAULT_HEAD_PORT;
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TubError(400, 'port is a UDP port from 1 to 65535');
      const publicUrl = httpUrl(i.publicUrl, 'publicUrl is where machines reach this instance, such as https://tub.example.com');
      await head.start({ endpoint: `${host}:${port}`, port, publicUrl });
      next = { kind: 'own', host, port, publicUrl };
    } else if (i.kind === 'join') {
      const server = httpUrl(i.server, 'server is the mesh head\'s address, such as https://tub.example.com');
      const code = (i.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length !== 12) throw new TubError(400, 'code is the join code from that head: XXXX-XXXX-XXXX, with several uses');
      next = { kind: 'join', server, code: `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}` };
      // Reachable, and hands out the client tubs need: checked now rather than at the first join.
      await joinedHead(server, next.code, async () => []).join('', HUB_NETWORK);
    } else throw new TubError(400, 'kind is shebang, own or join');
    const was = inst.meshHead;
    await inst.setMeshHead(next);
    this.meshSync = { running: true, done: 0, total: 0, errors: {} };
    void this.syncMesh()
      .then(async () => {
        if (was?.kind === 'own' && next.kind !== 'own') await this.cfg.meshHead?.stop();
      })
      .catch((e: Error) => console.error(`mesh: ${e.message}`));
    return { choice: (await this.meshHeadView()).choice, sync: this.meshStatus().sync };
  }

  /** Whether the owner switched the mesh on for this instance (every tub joins unless kept off). */
  get meshOn(): boolean {
    return this.cfg.instance?.mesh ?? false;
  }

  /** The instance's mesh switch, and how far bringing every tub in line with it has got. */
  meshStatus(): { on: boolean; sync: MeshSync } {
    return { on: this.meshOn, sync: { ...this.meshSync, errors: { ...this.meshSync.errors } } };
  }

  /**
   * Switches the mesh on or off for the whole instance. On: every tub with a
   * web service joins (each gets its own machine), and so does every new
   * one, unless the owner keeps it off. Off: every tub leaves. The tubs
   * change in the background; meshStatus() reports the progress.
   */
  async setInstanceMesh(on: boolean): Promise<{ on: boolean; sync: MeshSync }> {
    if (on) this.meshTarget(); // a head that is on, or shebang's agreed to and connected; else a 409 that says so
    await this.cfg.instance?.set({ mesh: on });
    // Tubs the owner kept off stay off: their choice outlives the switch.
    this.meshSync = { running: true, done: 0, total: 0, errors: {} };
    void this.syncMesh().catch((e: Error) => console.error(`mesh: ${e.message}`));
    return this.meshStatus();
  }

  /**
   * Brings every tub in line with the instance's mesh switch, one at a time.
   * Called when the switch changes, at start, and after a deploy (a new tub
   * joins). A call while one runs makes it go round once more.
   */
  syncMesh(): Promise<void> {
    if (this.meshSyncing) {
      this.meshAgain = true;
      return this.meshSyncing;
    }
    this.meshSyncing = (async () => {
      do {
        this.meshAgain = false;
        const want = this.meshOn;
        const state = await this.state.read();
        const todo: { name: string; on: boolean }[] = [];
        for (const [name, rec] of Object.entries(state.tubs)) {
          const should = want && !rec.meshOff && (await this.meshable(name));
          if (should ? !this.onWantedMesh(rec) : !!rec.mesh) todo.push({ name, on: should });
        }
        const errors: Record<string, string> = {};
        if (want && todo.some((t) => t.on)) {
          try {
            this.meshTarget();
          } catch (err) {
            const shebang = !this.cfg.instance?.meshHead || this.cfg.instance.meshHead.kind === 'shebang';
            const why = shebang && !(this.cfg.consent?.agreed && this.cfg.shebang?.connected) ? 'Shebang services are not connected, so no tub can join: connect your shebang account in Settings' : (err as Error).message;
            this.meshSync = { running: false, done: 0, total: todo.length, errors, error: why };
            continue;
          }
        }
        this.meshSync = { running: todo.length > 0, done: 0, total: todo.length, errors };
        for (const t of todo) {
          this.meshSync.current = t.name;
          try {
            await this.setMesh(t.name, t.on, { auto: true });
          } catch (err) {
            errors[t.name] = (err as Error).message;
          }
          this.meshSync.done++;
        }
        this.meshSync = { running: false, done: this.meshSync.done, total: todo.length, errors };
      } while (this.meshAgain);
    })().finally(() => {
      this.meshSyncing = undefined;
    });
    return this.meshSyncing;
  }

  /**
   * At start: an instance from before the switch (tubs put on one by one)
   * has the mesh on, with the tubs that weren't on kept off. Then every tub
   * is brought in line.
   */
  async startMesh(): Promise<void> {
    const inst = this.cfg.instance;
    // This instance's own head first: its tubs join it.
    const c = inst?.meshHead;
    if (c?.kind === 'own' && this.cfg.meshHead) await this.cfg.meshHead.start({ endpoint: `${c.host}:${c.port}`, port: c.port, publicUrl: c.publicUrl }).catch((e: Error) => console.error(`mesh head: ${e.message}`));
    if (inst && inst.meshChosen === false) {
      await this.exclusive(async () => {
        const state = await this.state.read();
        const any = Object.values(state.tubs).some((r) => r.mesh);
        if (!any) return;
        for (const rec of Object.values(state.tubs)) if (!rec.mesh) rec.meshOff = true;
        await this.state.write(state);
        await inst.set({ mesh: true });
      });
    }
    await this.syncMesh();
    await this.refreshHubSidecars();
    this.projects.kick();
  }

  /**
   * Brings the sidecar of every tub already on the hub up to date with this tubd (a new
   * image, tubd-mesh), recreating it only where its override changed and the tub runs.
   */
  private async refreshHubSidecars(): Promise<void> {
    const state = await this.state.read();
    for (const [name, rec] of Object.entries(state.tubs)) {
      if (!rec.mesh?.hub) continue;
      await this.busy(name, 'updating', async () => {
        const before = await readFile(this.overrideFile(name), 'utf8').catch(() => '');
        const dir = this.tubDir(name);
        const meta = await readMeta(dir).catch(() => undefined);
        if (!meta) return;
        await this.writeOverride(name, dir, meta, rec);
        if ((await readFile(this.overrideFile(name), 'utf8').catch(() => '')) === before) return;
        const compose = this.compose(name, dir, rec);
        if ((await compose.ps().catch(() => [])).some((s) => s.state === 'running')) await compose.up();
      }).catch((e: Error) => console.error(`${name}: mesh sidecar not refreshed: ${e.message}`));
    }
  }

  /** Whether a tub can have a mesh machine: a web service that doesn't set its own network_mode. */
  private async meshable(name: string): Promise<boolean> {
    const dir = this.tubDir(name);
    const meta = await readMeta(dir).catch(() => undefined);
    const main = meta ? await meshService(dir, meta) : undefined;
    if (!main) return false;
    // A files-only site is a port on the shared sites process: nothing for the mesh to reach, and no container for a sidecar.
    if (await runsShared(dir)) return false;
    return (await serviceNetworks(dir, main).catch(() => 'mode' as const)) !== 'mode';
  }

  /** The owner's Shebang services allowance and what this instance uses of it, for the overview. */
  async servicesUsage(): Promise<import('./shebang-services.ts').ServicesUsage> {
    const svc = this.cfg.shebang;
    if (!svc) throw new TubError(501, 'this tubd was started without shebang services');
    if (!this.cfg.consent?.agreed || !svc.connected) throw new TubError(409, 'agree to Shebang services and connect your shebang account first');
    if (!svc.beta) throw new TubError(403, BETA_NEEDED);
    const state = await this.state.read();
    const relay = Object.values(state.tubs).flatMap((r) => hostnamesOf(r)).filter((h) => h.endsWith(`.${RELAY_DOMAIN}`)).length;
    const dash = this.dashboardAddress();
    const dashOnRelay = [dash.host, dash.also].filter((h) => h?.endsWith(`.${RELAY_DOMAIN}`)).length;
    return svc.usage(relay + dashOnRelay, { meshHub: this.cfg.meshHub });
  }

  /**
   * A terminal on one of the tub's services: a shell (bash if the image has
   * one, else sh) through `docker exec` with a TTY. The service must be
   * running. Owner only; the API checks that.
   */
  async openTerminal(name: string, service: string, size: { cols: number; rows: number }): Promise<ExecSession> {
    return dockerExec(await this.terminalContainer(name, service), SHELL, size);
  }

  /**
   * Runs one command in a running service and waits for it, without a
   * terminal: a string goes through /bin/sh -c, a list runs as it is.
   */
  async exec(name: string, service: string, command: string | string[], opts: ExecOptions = {}): Promise<ExecResult> {
    const cmd = typeof command === 'string' ? ['/bin/sh', '-c', command] : command;
    if (!cmd.length) throw new TubError(400, 'give a command to run');
    return dockerRun(await this.terminalContainer(name, service), cmd, opts);
  }

  /**
   * Whether a terminal can open on the service, before the page tries: it
   * runs, and its image has a shell. The expected noes (stopped, no shell)
   * are an answer, not an error; an unknown tub or service is a 404.
   */
  async terminalCheck(name: string, service: string): Promise<{ ok: boolean; reason?: string }> {
    let id: string;
    try {
      id = await this.terminalContainer(name, service);
    } catch (err) {
      if (err instanceof TubError && err.status === 409) return { ok: false, reason: err.message };
      throw err;
    }
    const shell = await run('docker', ['exec', id, '/bin/sh', '-c', 'exit 0']).then(() => true, () => false);
    return shell ? { ok: true } : { ok: false, reason: `There is no shell (/bin/sh) in ${service}'s image, so it can't open a terminal. Its output is in the boot log and Logs.` };
  }

  /** The container a terminal opens in: the service's, which must be running. */
  private async terminalContainer(name: string, service: string): Promise<string> {
    const state = await this.known(name);
    const compose = this.compose(name, this.tubDir(name), state.tubs[name]);
    const services = await compose.ps().catch(() => []);
    if (service === MESH_SERVICE || !services.some((s) => s.service === service)) throw new TubError(404, `${name} has no service named ${service}`);
    const id = await compose.containerId(service);
    if (!id || services.find((s) => s.service === service)?.state !== 'running') throw new TubError(409, `${service} is not running: start the tub first`);
    return id;
  }

  /**
   * The tub's boot log: every service's output since the tub last started
   * (the earliest start among its containers now), in time order, like a
   * VM's serial console. At most `tail` lines, the latest kept.
   */
  async bootLog(name: string, tail = 2000): Promise<BootLog> {
    const state = await this.known(name);
    const compose = this.compose(name, this.tubDir(name), state.tubs[name]);
    const services = (await compose.ps().catch(() => [])).filter((s) => s.service !== MESH_SERVICE);
    const ids = (await Promise.all(services.map(async (s) => [s.service, await compose.containerId(s.service)] as const))).filter((x): x is readonly [string, string] => !!x[1]);
    const starts: Record<string, { startedAt?: string; restarts: number }> = {};
    if (ids.length) {
      const out = await run('docker', ['inspect', '-f', '{{.State.StartedAt}} {{.RestartCount}}', ...ids.map((x) => x[1])]).catch(() => '');
      out.trim().split('\n').forEach((line, i) => {
        const [at, n] = line.split(' ');
        const svc = ids[i]?.[0];
        if (svc) starts[svc] = { ...(at && !at.startsWith('0001') ? { startedAt: at } : {}), restarts: Number(n) || 0 };
      });
    }
    const times = Object.values(starts).map((x) => x.startedAt).filter((x): x is string => !!x).sort();
    const since = times[0];
    const n = Math.max(1, Math.min(tail, 5000));
    const lines: BootLine[] = [];
    if (since) {
      // A few seconds before the first start, so its first lines are not lost to clock rounding.
      const from = new Date(Date.parse(since) - 2000).toISOString();
      const text = await compose.logsSince(from, n).catch(() => '');
      for (const raw of text.split('\n')) {
        const m = /^(\S+?)(?:-\d+)?\s+\|\s(\S+)\s?(.*)$/.exec(raw);
        if (!m || !/^\d{4}-\d\d-\d\dT/.test(m[2]!)) continue;
        const service = services.find((s) => m[1] === s.service || m[1]!.endsWith(`-${s.service}`))?.service ?? m[1]!.replace(/^.*?-(?=[^-]+$)/, '');
        lines.push({ at: m[2]!, service, text: m[3]!.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') });
      }
      lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    }
    return {
      ...(since ? { since } : {}),
      services: services.map((s) => ({ ...s, ...starts[s.service], restarts: starts[s.service]?.restarts ?? 0 })),
      lines: lines.slice(-n),
      truncated: lines.length >= n,
    };
  }

  /**
   * The tub's limits: its mode and settings, whether this host can do them,
   * and its usage (from its slice when it is in one, else from docker stats).
   */
  async limitsInfo(name: string): Promise<LimitsInfo> {
    const state = await this.known(name);
    const rec = state.tubs[name]!;
    const support = (await this.cfg.cgroups?.supported()) ?? { ok: false, reason: 'this tubd was started without limits' };
    const slice = sliceName(PROJECT_PREFIX, name);
    const inSlice = support.ok ? await this.inSlice(name, rec, slice) : false;
    const os = await import('node:os');
    let usage: SliceUsage | { cpuPercent: number; memoryBytes: number } | undefined = inSlice ? await this.cfg.cgroups!.read(slice) : undefined;
    if (!usage) {
      const t = (await this.stats(name).catch(() => undefined))?.tubs[0];
      if (t) usage = { cpuPercent: t.cpuPercent, memoryBytes: t.memoryBytes };
    }
    return {
      ...(rec.limits ?? { mode: 'off' }),
      supported: support.ok,
      ...(support.reason ? { reason: support.reason } : {}),
      inSlice,
      machine: { cpus: os.availableParallelism(), memoryBytes: os.totalmem() },
      ...(usage ? { usage } : {}),
    };
  }

  /**
   * Sets the tub's limits. Fair and Capped change at once, while it runs; the
   * first time a tub gets limits its containers move into its slice, which
   * restarts them once. Off takes every limit away at once; the containers
   * leave the slice at their next restart.
   */
  setLimits(name: string, input: unknown): Promise<LimitsInfo & { restarted: boolean }> {
    return this.busy(name, 'changing limits', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name]!;
      const os = await import('node:os');
      const limits = parseLimits(input, os.availableParallelism());
      const control = this.cfg.cgroups;
      const support = (await control?.supported()) ?? { ok: false, reason: 'this tubd was started without limits' };
      if (!support.ok && limits.mode !== 'off') throw new TubError(409, support.reason ?? 'limits are not available on this host');
      const slice = sliceName(PROJECT_PREFIX, name);
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      let restarted = false;
      if (limits.mode === 'off') {
        delete rec.limits;
        if (support.ok) {
          await control!.apply(slice, limits);
          await control!.revert(slice);
        }
        await this.writeOverride(name, dir, meta, rec);
      } else {
        rec.limits = limits;
        await control!.apply(slice, limits);
        await this.writeOverride(name, dir, meta, rec);
        const services = await this.compose(name, dir, rec).ps().catch(() => []);
        if (services.some((s) => s.state === 'running' || s.state === 'paused') && !(await this.inSlice(name, rec, slice))) {
          await this.compose(name, dir, rec).up();
          restarted = true;
        }
      }
      await this.state.write(state);
      return { ...(await this.limitsInfo(name)), restarted };
    });
  }

  /** Whether every container of the tub runs in its slice now. */
  private async inSlice(name: string, rec: TubRecord, slice: string): Promise<boolean> {
    const compose = this.compose(name, this.tubDir(name), rec);
    const ids = (await Promise.all((await compose.ps().catch(() => [])).filter((s) => s.state === 'running' || s.state === 'paused').map((s) => compose.containerId(s.service)))).filter((x): x is string => !!x);
    if (!ids.length) return false;
    const out = await run('docker', ['inspect', '-f', '{{.HostConfig.CgroupParent}}', ...ids]).catch(() => '');
    return out.trim().split('\n').every((l) => l === slice);
  }

  /** Sets a tub's limits on the host again (after a start, a deploy, a reboot). */
  private async reapplyLimits(name: string, rec: TubRecord): Promise<void> {
    if (!rec.limits || rec.limits.mode === 'off' || !this.cfg.cgroups || !(await this.cfg.cgroups.supported()).ok) return;
    await this.cfg.cgroups.apply(sliceName(PROJECT_PREFIX, name), rec.limits);
  }

  /** At start: every tub's limits on the host again (systemd forgets runtime properties at a reboot). */
  async startLimits(): Promise<void> {
    const state = await this.state.read();
    for (const [name, rec] of Object.entries(state.tubs)) {
      await this.reapplyLimits(name, rec).catch((e: Error) => console.error(`${name}: limits not applied: ${e.message}`));
    }
  }

  /** Whether a new tub gets a disk of its own: the owner hasn't switched them off, and this machine can. */
  private async disksWanted(): Promise<boolean> {
    if (!this.cfg.disks || this.cfg.instance?.disks === false) return false;
    return (await this.cfg.disks.detect()).kind !== 'folder';
  }

  /** How snapshots reach the tub's disk: instant subvolume snapshots on btrfs; nothing special otherwise. */
  private snapshotDisk(rec: TubRecord): { disk?: { snapshot: (d: string, dest: string) => Promise<void>; restore: (src: string, d: string) => Promise<void> } } {
    const disks = this.cfg.disks;
    if (!disks || !disks.instant(rec.disk)) return {};
    return { disk: { snapshot: (d, dest) => disks.snapshot(d, dest), restore: (src, d) => disks.restoreSnapshot(src, d) } };
  }

  /** The machine's disks: whether new tubs get one, of what kind, or why not. */
  async machineDisks(): Promise<MachineDisks & { on: boolean }> {
    const m = (await this.cfg.disks?.detect()) ?? { kind: 'folder' as const, reason: 'this tubd was started without disks' };
    return { ...m, on: this.cfg.instance?.disks !== false };
  }

  /** Switches disks for new tubs on or off (tubs that have one keep it). */
  async setMachineDisks(on: boolean): Promise<MachineDisks & { on: boolean }> {
    await this.cfg.instance?.set({ disks: on });
    return this.machineDisks();
  }

  /** The tub's disk: its kind, what it holds and takes, and the machine's. */
  async diskInfo(name: string): Promise<DiskStatus & { machine: MachineDisks & { on: boolean } }> {
    const state = await this.known(name);
    const rec = state.tubs[name]!;
    const machine = await this.machineDisks();
    const st = this.cfg.disks ? await this.cfg.disks.status(rec.disk, path.join(this.tubDir(name), 'data'), folderBytes) : { kind: 'folder' as const, usedBytes: await folderBytes(path.join(this.tubDir(name), 'data')) };
    return { ...st, machine };
  }

  /**
   * Gives the tub a disk of its own, takes it back to a plain folder, or
   * raises its disk's maximum. Moving between the two copies the data with
   * the tub stopped (it starts again after); raising the maximum happens
   * while it runs.
   */
  setDisk(name: string, o: { disk?: unknown; maxBytes?: unknown }): Promise<DiskStatus & { machine: MachineDisks & { on: boolean } }> {
    return this.busy(name, 'moving its data', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name]!;
      const disks = this.cfg.disks;
      if (!disks) throw new TubError(501, 'this tubd was started without disks');
      const dataDir = path.join(this.tubDir(name), 'data');
      const want = o.disk === undefined ? undefined : o.disk === true;
      if (o.disk !== undefined && typeof o.disk !== 'boolean') throw new TubError(400, 'disk is true (a disk of its own) or false (a plain folder)');
      const max = parseSize(o.maxBytes, 'maxBytes');
      if (want === undefined && max !== undefined) {
        if (!rec.disk) throw new TubError(409, 'this tub keeps its data in a plain folder: give it a disk first');
        rec.disk = await disks.grow(rec.disk, dataDir, max);
      } else if (want !== undefined && want !== !!rec.disk) {
        const compose = this.compose(name, this.tubDir(name), rec);
        const wasUp = (await compose.ps().catch(() => [])).some((s) => s.state === 'running' || s.state === 'paused');
        if (wasUp) await compose.stop();
        try {
          if (want) rec.disk = await disks.create(name, dataDir, max !== undefined ? { maxBytes: max } : {});
          else {
            await disks.toFolder(rec.disk!, dataDir);
            delete rec.disk;
          }
        } finally {
          await this.state.write(state);
          if (wasUp) await compose.up();
        }
      }
      await this.state.write(state);
      return this.diskInfo(name);
    });
  }

  /** At start: every sparse disk mounted before its tub is used (systemd normally saw to it at boot). */
  async startDisks(): Promise<void> {
    if (!this.cfg.disks) return;
    const state = await this.state.read();
    for (const [name, rec] of Object.entries(state.tubs)) {
      if (rec.disk && !(await this.cfg.disks.ensureMounted(rec.disk, path.join(this.tubDir(name), 'data')).catch(() => false))) console.error(`${name}: its disk is not mounted; its data/ refuses writes until it is`);
    }
  }

  /** Tags and group for the tubs page. */
  async organize(name: string, o: { tags?: unknown; group?: unknown }): Promise<TubInfo> {
    const state = await this.known(name);
    await this.organizer.set(name, o);
    return this.info(name, state);
  }

  /** Every group on the tubs page, with its tubs. */
  async groups(): Promise<{ name: string; tubs: string[] }[]> {
    return this.organizer.groups(Object.keys((await this.state.read()).tubs));
  }

  renameGroup(from: string, to: unknown): Promise<{ name: string }> {
    return this.organizer.renameGroup(from, to);
  }

  ungroup(group: string): Promise<{ deleted: string }> {
    return this.organizer.ungroup(group);
  }

  /**
   * tubd's own containers, the core of the instance: tubd itself and each
   * tunnel's connector (cloudflared, or frpc for tubs.dev). The dashboard
   * lists them in the tubs core group.
   */
  async core(): Promise<CoreContainer[]> {
    const id = this.cfg.edge?.instanceId;
    const rows: Record<string, unknown>[] = [];
    const parse = (out: string) => out.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    if (id) rows.push(...parse(await run('docker', ['ps', '-a', '--filter', `label=tubd.instance=${id}`, '--format', '{{json .}}']).catch(() => '')));
    const self = process.env.HOSTNAME;
    if (self && existsSync('/.dockerenv')) {
      const mine = parse(await run('docker', ['ps', '-a', '--filter', `id=${self}`, '--format', '{{json .}}']).catch(() => ''));
      rows.unshift(...mine.filter((m) => !rows.some((r) => r.ID === m.ID)));
    }
    return rows.map((r) => coreView(r, self));
  }

  /** The last lines a core container printed. */
  async coreLogs(id: string, tail = 300): Promise<string> {
    const found = (await this.core()).find((c) => c.id === id);
    if (!found) throw new TubError(404, `no core container named ${id}`);
    const out = await run('docker', ['logs', '--tail', String(Math.max(1, Math.min(tail, 2000))), id], { mergeStderr: true }).catch((e: Error) => e.message);
    // frpc and others colour their lines for a terminal: plain text for the page.
    return out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  }

  /** Restarts a core container (not tubd itself: that would end this request). */
  async coreRestart(id: string): Promise<CoreContainer> {
    const found = (await this.core()).find((c) => c.id === id);
    if (!found) throw new TubError(404, `no core container named ${id}`);
    if (found.kind === 'tubd') throw new TubError(409, 'tubd restarts itself with its container: docker restart it on the host');
    await run('docker', ['restart', id]);
    return (await this.core()).find((c) => c.id === id) ?? found;
  }

  /** Removes a tub's machine from its mesh (matched by the hostname it reported) and forgets its state. */
  private async leaveMesh(name: string, was: { hostname: string; loginServer: string; hub?: unknown }): Promise<void> {
    const mesh = this.meshApiFor(was);
    if (mesh) {
      const nodes = (await mesh.list()).nodes.filter((n) => n.hostname === was.hostname);
      for (const n of nodes) await mesh.remove(n.id);
    }
    // The sidecar wrote it as root: remove it from a throwaway container if tubd can't.
    await rm(this.meshDir(name), { recursive: true, force: true }).catch(() =>
      run('docker', ['run', '--rm', '-v', `${path.dirname(this.meshDir(name))}:/m`, 'alpine:3', 'rm', '-rf', `/m/${name}`]).catch(() => undefined),
    );
  }

  /** The tub's machine on the mesh, as the mesh sees it: its name there, addresses and whether it is online. */
  async meshInfo(name: string): Promise<{ on: boolean; hostname?: string; address?: string; addresses?: string[]; online?: boolean; lastSeen?: string; error?: string }> {
    const rec = (await this.known(name)).tubs[name];
    if (!rec.mesh) return { on: false };
    const domain = rec.mesh.hub ? 'mesh.internal' : 'tubs.internal';
    const out = { on: true, hostname: rec.mesh.hostname, address: `${rec.mesh.hostname}.${domain}` };
    try {
      const api = this.meshApiFor(rec.mesh);
      if (!api) return { ...out, error: 'tubd can\'t reach the mesh this tub is on' };
      const list = await api.list();
      const node = list.nodes.find((n) => n.hostname === rec.mesh!.hostname);
      if (!node) return { ...out, online: false, error: 'not on the mesh yet: its sidecar has not joined' };
      return { ...out, address: node.dnsName ?? `${node.name}.${list.domain ?? domain}`, addresses: node.addresses, online: node.online, ...(node.lastSeen ? { lastSeen: node.lastSeen } : {}) };
    } catch (err) {
      return { ...out, error: (err as Error).message };
    }
  }

  /** Every machine on the owner's mesh, with the tub each of this instance's is. */
  async meshList(): Promise<{ loginServer: string; limit: number; relay?: { capKbps: number }; nodes: (import('./shebang-services.ts').MeshNode & { tub?: string })[] }> {
    const list = await this.meshApi().list();
    const state = await this.state.read();
    const mine = new Map(Object.entries(state.tubs).filter(([, r]) => this.onWantedMesh(r)).map(([n, r]) => [r.mesh!.hostname, n]));
    return { ...list, nodes: list.nodes.map((n) => (mine.has(n.hostname) ? { ...n, tub: mine.get(n.hostname) } : n)) };
  }

  /** Removes a machine from the mesh; one of this instance's tubs is taken off it properly instead. */
  async meshRemove(id: string): Promise<{ deleted: string }> {
    const list = await this.meshList();
    const node = list.nodes.find((n) => n.id === id);
    if (node?.tub) {
      await this.setMesh(node.tub, false);
      return { deleted: id };
    }
    await this.meshApi().remove(id);
    return { deleted: id };
  }

  private edge(): Edge {
    if (!this.cfg.edge) throw new TubError(501, 'this tubd was started without tunnel support');
    return this.cfg.edge;
  }

  private requireEdge(): Edge {
    const e = this.cfg.edge;
    if (!e?.enabled) throw new TubError(409, 'public addresses are off: connect a domain in Settings first (Cloudflare, tubs.dev, or a reverse proxy of your own)');
    return e;
  }

  /**
   * Makes the tub's sign-in credentials match its tub.yaml and its current
   * addresses, writing new values into <dir>/.env. Updates `rec` in memory.
   * Returns the client it newly created, so a failed deploy can delete it.
   */
  private async syncAuth(name: string, dir: string, meta: TubMeta, rec: TubRecord): Promise<{ provider: ProviderId; client?: string } | undefined> {
    const providers = this.cfg.providers;
    const have = rec.auth;
    if (!meta.auth) {
      if (have) {
        await providers?.release(have.provider, name, have.client).catch((e: Error) => console.error(`could not delete ${name}'s ${have.provider} client: ${e.message}`));
        delete rec.auth;
      }
      return undefined;
    }
    if (!providers) throw new TubError(501, 'this tubd was started without sign-in providers');
    const want = meta.auth.provider === 'default' ? providers.default : meta.auth.provider;
    const bases = [...hostnamesOf(rec).map((h) => `https://${h}`), this.url(rec.port)].filter((b): b is string => !!b);
    const { redirects, origins } = tubAuthUrls(bases, meta.auth.callbacks);
    if (have?.provider === want && have.redirects.join() === redirects.join()) return undefined;

    if (want === 'sherlock' && !sherlockRedirects(redirects).length) {
      // Nowhere sherlock will send users back to yet (it takes https, or
      // http://localhost). Credentials come when the tub gets a public address.
      await setEnv(path.join(dir, '.env'), { TUB_AUTH_PROVIDER: want });
      if (have && have.provider !== want) await providers.release(have.provider, name, have.client).catch(() => undefined);
      rec.auth = { provider: want, redirects };
      return undefined;
    }

    if (have?.provider === want) {
      const fresh = await providers.readdress(want, name, have.client, redirects, origins);
      rec.auth = { ...have, provider: want, client: fresh?.client ?? have.client, redirects };
      if (fresh) await setEnv(path.join(dir, '.env'), fresh.env);
      return fresh?.client ? { provider: want, client: fresh.client } : undefined;
    }
    const fresh = await providers.provision(want, name, redirects, origins);
    // A tub that arrives with a secret of its own (an import, say) keeps it, so its sessions stay valid.
    if (want === 'custom' && /^TUB_AUTH_SECRET=\S+/m.test(await readText(path.join(dir, '.env')))) delete fresh.env.TUB_AUTH_SECRET;
    await setEnv(path.join(dir, '.env'), fresh.env);
    if (have) {
      await providers.release(have.provider, name, have.client).catch((e: Error) => console.error(`could not delete ${name}'s ${have.provider} client: ${e.message}`));
    }
    rec.auth = { provider: want, client: fresh.client, redirects, ...(fresh.claimUrl ? { claimUrl: fresh.claimUrl } : {}) };
    return { provider: want, client: fresh.client };
  }

  /**
   * Gives the tub its app on the owner's shebang services account when
   * tub.yaml asks for services, writing the credentials into <dir>/.env, and
   * deletes the app when it no longer does. Updates `rec` in memory. Returns
   * the tub name when it made a new app, so a failed deploy can delete it.
   */
  private async syncShebang(name: string, dir: string, meta: TubMeta, rec: TubRecord): Promise<string | undefined> {
    const svc = this.cfg.shebang;
    if (!meta.shebang?.length) {
      if (rec.shebang) {
        await svc?.release(name).catch((e: Error) => console.error(`could not delete ${name}'s shebang services app: ${e.message}`));
        delete rec.shebang;
      }
      return undefined;
    }
    if (!svc) throw new TubError(501, 'this tubd was started without shebang services');
    const env = await readText(path.join(dir, '.env'));
    const app = svc.appName(name);
    const haveSecrets = rec.shebang?.app === app && /^SHEBANG_APP_KEY=./m.test(env) && (!meta.shebang.includes('mqtt') || /^MQTT_PASSWORD=./m.test(env));
    const got = await svc.provision(name, meta.shebang, haveSecrets);
    await setEnv(path.join(dir, '.env'), got.env);
    rec.shebang = { app, id: got.id };
    return got.created ? name : undefined;
  }

  private async sharedValues(): Promise<Map<string, string>> {
    return (await this.cfg.keys?.values().catch(() => undefined)) ?? new Map();
  }

  /** Writes the shared keys tub.yaml needs into <dir>/.env where it has no value of its own. */
  private async fillSharedKeys(dir: string, meta: TubMeta): Promise<string[]> {
    if (!meta.needs?.length || !this.cfg.keys) return [];
    const shared = await this.sharedValues();
    const env = parseEnv(await readText(path.join(dir, '.env')));
    const fill: Record<string, string> = {};
    for (const { key } of meta.needs) {
      const v = shared.get(key);
      if (v !== undefined && !env.get(key)) fill[key] = v;
    }
    if (Object.keys(fill).length) await setEnv(path.join(dir, '.env'), fill);
    return Object.keys(fill);
  }

  /** The shared keys, without values, each with the tubs that use it and the tubs that need it but have no value. */
  async sharedKeys(): Promise<{ keys: (SharedKeyView & { tubs: string[] })[]; wanted: { key: string; tubs: string[]; about?: string }[] }> {
    const keys = this.cfg.keys;
    if (!keys) throw new TubError(501, 'this tubd was started without shared keys');
    const list = await keys.list();
    const shared = await keys.values();
    const using = new Map<string, string[]>();
    const wanted = new Map<string, { tubs: string[]; about?: string }>();
    const state = await this.state.read();
    for (const tub of Object.keys(state.tubs).sort()) {
      const dir = this.tubDir(tub);
      const meta = await readMeta(dir).catch(() => undefined);
      const env = parseEnv(await readText(path.join(dir, '.env')).catch(() => ''));
      for (const [k, v] of env) if (v !== '' && shared.get(k) === v) using.set(k, [...(using.get(k) ?? []), tub]);
      for (const n of meta?.needs ?? []) {
        if (env.get(n.key) || shared.has(n.key)) continue;
        const w = wanted.get(n.key) ?? { tubs: [], ...(n.about ? { about: n.about } : {}) };
        w.tubs.push(tub);
        wanted.set(n.key, w);
      }
    }
    return { keys: list.map((k) => ({ ...k, tubs: using.get(k.key) ?? [] })), wanted: [...wanted].map(([key, w]) => ({ key, ...w })) };
  }

  /**
   * Keeps a shared key and hands it to the tubs: each tub whose tub.yaml
   * needs it and that has no value, or still has the key's old value, gets
   * the new one, and its running services are recreated to read it.
   */
  async setSharedKey(key: string, value: string, o: { about?: string | null; by?: string } = {}): Promise<SharedKeyView & { replaced: boolean; tubs: { name: string; applied?: boolean; error?: string }[] }> {
    const keys = this.cfg.keys;
    if (!keys) throw new TubError(501, 'this tubd was started without shared keys');
    const before = (await keys.values()).get(key);
    const saved = await keys.set(key, value, o);
    const tubs: { name: string; applied?: boolean; error?: string }[] = [];
    const state = await this.state.read();
    for (const tub of Object.keys(state.tubs).sort()) {
      const dir = this.tubDir(tub);
      const meta = await readMeta(dir).catch(() => undefined);
      const have = parseEnv(await readText(path.join(dir, '.env')).catch(() => '')).get(key) ?? '';
      const needs = !!meta?.needs?.some((n) => n.key === key);
      // A tub that took the old value from here gets the new one, needed or not; one with a value of its own keeps it.
      if (!(have !== '' && have === before) && !(needs && have === '')) continue;
      if (have === value) continue;
      try {
        const r = await this.setEnvKeys(tub, { [key]: value }, { apply: true, ...(o.by ? { by: o.by } : {}) });
        tubs.push({ name: tub, applied: r.applied });
      } catch (e) {
        tubs.push({ name: tub, error: (e as Error).message });
      }
    }
    return { ...saved, tubs };
  }

  /** Forgets a shared key. Tubs keep the value they have in their .env. */
  async removeSharedKey(key: string): Promise<{ removed: string; keptBy: string[] }> {
    const keys = this.cfg.keys;
    if (!keys) throw new TubError(501, 'this tubd was started without shared keys');
    const { keys: list } = await this.sharedKeys();
    const keptBy = list.find((k) => k.key === key)?.tubs ?? [];
    await keys.remove(key);
    return { removed: key, keptBy };
  }

  /** The tunnel route of every tub with a public address. */
  private async routes(state: InstanceState): Promise<Route[]> {
    const out: Route[] = [];
    let sharedRouted = false;
    for (const [tub, rec] of Object.entries(state.tubs)) {
      if (!hostnamesOf(rec).length) continue;
      const meta = await readMeta(this.tubDir(tub)).catch(() => undefined);
      const main = meta?.public?.service;
      if (!meta || !main) continue;
      for (const a of addressesOf(rec, main)) {
        if (rec.paused?.includes(a.host)) continue; // kept, but offline
        const p = meta.publics.find((x) => x.service === a.service);
        if (!p) continue; // the service stopped being public; deploy refuses that while it has addresses
        const hostPort = a.service === main ? rec.port : rec.ports?.[a.service];
        // A files-only site is a port on the shared sites process, which joins the edge network for it.
        const shared = a.service === main ? this.sites.service(tub) : undefined;
        if (shared) sharedRouted = true;
        out.push({ tub, hostname: a.host, port: p.port, ...(hostPort ? { hostPort } : {}), ...(shared ? { service: shared } : a.service === main ? {} : { service: `http://${serviceAlias(tub, a.service, main)}:${p.port}` }) });
      }
    }
    // The shared sites' twin on the edge network runs while one of them has an address there.
    if (this.cfg.edge) {
      const net = this.cfg.edge.network;
      await (sharedRouted ? this.sites.attach(net) : this.sites.detach(net)).catch((e: Error) => console.error(`shared sites: edge network: ${e.message}`));
    }
    return out;
  }

  private async known(name: string): Promise<InstanceState> {
    if (!TUB_NAME.test(name)) throw new TubError(400, `tub names must match ${TUB_NAME}`);
    const state = await this.state.read();
    if (!state.tubs[name]) throw new TubError(404, `no tub named ${name}`);
    return state;
  }

  /** Every tub with the hostnames it is public on (paused ones left out), from the state alone: cheap enough per request. */
  async publicHostnames(): Promise<{ name: string; hostnames: string[] }[]> {
    const state = await this.state.read();
    return Object.entries(state.tubs)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, rec]) => ({ name, hostnames: hostnamesOf(rec).filter((h) => !rec.paused?.includes(h)) }));
  }

  async list(): Promise<TubInfo[]> {
    const state = await this.state.read();
    return Promise.all(Object.keys(state.tubs).sort().map((n) => this.info(n, state)));
  }

  async get(name: string): Promise<TubInfo> {
    return this.info(name, await this.known(name));
  }

  private async info(name: string, state: InstanceState): Promise<TubInfo> {
    const rec = state.tubs[name];
    let services: ServiceStatus[] = [];
    try {
      services = await this.compose(name, this.tubDir(name), rec).ps();
    } catch {
      /* folder or compose problem: report no services */
    }
    const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
    const main = meta?.public?.service;
    const addresses = main ? addressesOf(rec, main) : [];
    const publics = (meta?.publics ?? []).map((p, i) => {
      const hostPort = i === 0 ? rec.port : rec.ports?.[p.service];
      return { service: p.service, port: p.port, hostPort, url: this.url(hostPort), addresses: addresses.filter((a) => a.service === p.service).map((a) => a.host) };
    });
    return {
      name,
      port: rec.port,
      url: this.url(rec.port),
      domain: rec.domain,
      publicUrl: rec.domain ? `https://${rec.domain}` : undefined,
      ...(publics.length ? { publics } : {}),
      ...(rec.paused?.length ? { paused: rec.paused } : {}),
      ...(rec.external?.length ? { external: rec.external.map((e) => ({ url: e.url, ...(e.via ? { via: e.via } : {}), service: e.service ?? main ?? services[0]?.service ?? name })) } : {}),
      ...(await this.look(name, meta)),
      shebangApp: rec.shebang?.id,
      ...(rec.mesh ? { mesh: rec.mesh.hostname } : {}),
      ...(rec.meshOff ? { meshOff: true } : {}),
      ...(rec.limits ? { limits: rec.limits } : {}),
      ...(rec.disk ? { disk: rec.disk.kind } : {}),
      ...this.organizer.of(name),
      ...(meta?.project ? { project: meta.project } : {}),
      ...(meta?.shared?.length ? { shared: meta.shared } : {}),
      ...(rec.system ? { system: rec.system.kind } : {}),
      authProvider: rec.auth?.provider,
      authClaimable: rec.auth?.claimUrl ? true : undefined,
      createdAt: rec.createdAt,
      services,
      activity: this.activity.get(name),
      ...(rec.version ? { version: rec.version } : {}),
      ...(rec.source ? { source: this.sourceInfo(rec.source) } : {}),
    };
  }

  private sourceInfo(src: Source): SourceInfo {
    const web = this.cfg.github?.webUrl ?? 'https://github.com';
    const tree = src.dir ? `/tree/${src.branch}/${src.dir}` : src.branch ? `/tree/${src.branch}` : '';
    return { ...src, htmlUrl: `${web}/${src.repo}${tree}`, webhook: !!src.hook };
  }

  /**
   * Deploy a tub zip. A new name imports it, data and all. An existing name
   * replaces its code and images but keeps its data/, restore/ and .env
   * (new keys in the zip's .env are added). A tub that follows a GitHub
   * repository gets the new code pushed there too.
   */
  deploy(name: string, zip: string, passphrase?: string, by?: string, build?: BuildChoice): Promise<DeployResult> {
    return this.busy(name, 'deploying', async () => {
      if (!TUB_NAME.test(name)) throw new TubError(400, `tub names must match ${TUB_NAME}`);
      const staging = this.stagingDir(name);
      try {
        // A tub zip, or one plain compose file (then the tub is just that file, and tubd writes its tub.yaml).
        if (await isZip(zip)) {
          await extractTubZip(zip, staging, passphrase);
          await rm(path.join(staging, RUN_GUIDE), { force: true });
        } else {
          const text = await readFile(zip, 'utf8');
          let doc: unknown;
          try {
            doc = parse(text);
          } catch (err) {
            throw new TubError(400, `that is neither a tub zip nor a compose file: ${(err as Error).message.split('\n')[0]}`);
          }
          if (!doc || typeof doc !== 'object' || !('services' in doc)) throw new TubError(400, 'that is neither a tub zip nor a compose file (a compose file has services:)');
          await mkdir(staging, { recursive: true });
          await writeFile(path.join(staging, 'compose.yaml'), text);
        }
        return await this.deployStaged(name, staging, { message: 'Deployed an upload', by, push: true, ...(build ? { build } : {}) });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
  }

  private stagingDir(name: string): string {
    return path.join(this.stateDir, 'staging', `${name}-${randomBytes(4).toString('hex')}`);
  }

  /**
   * The deploy itself, from a folder holding the new version: an unpacked
   * zip, a version from the tub's history or a commit from GitHub. The
   * caller deletes the folder afterwards. Runs inside busy().
   */
  private async deployStaged(name: string, staging: string, opts: StagedDeploy): Promise<DeployResult> {
    const log = await this.deploys.start(name, opts.message, opts.by);
    try {
      const r = await this.deployStagedNow(name, staging, opts, log);
      for (const w of r.warnings) log.step(`Warning${w.service ? ` (${w.service})` : ''}: ${w.message}`);
      await log.finish({ ok: true, ...(r.version ? { version: r.version } : {}), built: r.built });
      const failedKey = `${opts.preview ? 'preview' : 'deploy'}.failed:${name}`;
      void this.cfg.alerts?.resolve(failedKey);
      void this.cfg.alerts?.emit('deploy.done', { tub: name, level: 'info', title: `Deployed ${name}`, detail: opts.message, key: `deploy.done:${name}:${log.id}` });
      this.projects.kick();
      return { ...r, deploy: log.id };
    } catch (err) {
      for (const i of err instanceof TubError ? (err.issues ?? []) : []) log.step(`${i.level === 'error' ? 'Error' : 'Warning'}${i.service ? ` (${i.service})` : ''}: ${i.message}`);
      await log.finish({ ok: false, error: (err as Error).message });
      const ev = opts.preview ? 'preview.failed' : 'deploy.failed';
      void this.cfg.alerts?.emit(ev, {
        tub: opts.preview?.of ?? name,
        title: opts.preview ? `The preview of #${opts.preview.pr} for ${opts.preview.of} would not deploy` : `${name} would not deploy`,
        detail: `${(err as Error).message}\nIts log: GET /v1/tubs/${name}/deploys/${log.id}`,
        key: `${ev}:${name}`,
      });
      throw err;
    }
  }

  private async deployStagedNow(name: string, staging: string, opts: StagedDeploy, log: DeployWriter): Promise<DeployResult> {
    log.step(opts.message);
    const state = await this.state.read();
    const live = this.tubDir(name);
    const existing = state.tubs[name] !== undefined && existsSync(live);
    let newClient: { provider: ProviderId; client?: string } | undefined;
    let newApp: string | undefined;
    try {
      await rm(path.join(staging, '.git'), { recursive: true, force: true });
      // No compose file at all: a build pack writes one (and what it builds from) into the tub.
      const packed = await applyPack(staging, name, opts.build ?? {}, { onOutput: log.output });
      if (packed) {
        for (const n of packed.notes) log.step(n);
        log.step(`Wrote ${packed.wrote.join(', ')}`);
      }
      // A plain compose project (no tub.yaml): tubd writes one.
      const adopted = await adoptCompose(staging, name);
      if (!existsSync(path.join(staging, 'compose.yaml'))) throw new TubError(400, 'there is no compose.yaml (or docker-compose.yml) in it');
      let meta: TubMeta;
      try {
        meta = await readMeta(staging);
      } catch (err) {
        throw new TubError(400, (err as Error).message);
      }
      if (existing) await this.keepLook(live, staging, meta);
      log.step(`Checking ${name}: ${meta.publics.length ? `public on ${meta.publics.map((p) => `${p.service}:${p.port}`).join(', ')}` : 'private'}`);
      const loaded = await loadImages(path.join(staging, 'images'));
      const kept = new Set<string>();
      for (const [svc, ref] of opts.images ?? []) {
        if (!loaded.has(svc)) {
          loaded.set(svc, ref);
          kept.add(svc);
        }
      }
      await rm(path.join(staging, 'images'), { recursive: true, force: true });

      if (existing) {
        const merged = mergeEnv(await readText(path.join(live, '.env')), await readText(path.join(staging, '.env')));
        await rm(path.join(staging, '.env'), { force: true }); // so the 0600 mode applies
        await writeFile(path.join(staging, '.env'), merged, { mode: 0o600 });
      } else if (!existsSync(path.join(staging, '.env')) && meta.init?.length) {
        await run(meta.init[0], meta.init.slice(1), { cwd: staging });
      }
      if (opts.preview && existsSync(path.join(staging, '.env.preview'))) {
        const laid = overlayEnv(await readText(path.join(staging, '.env')), await readText(path.join(staging, '.env.preview')));
        await rm(path.join(staging, '.env'), { force: true });
        await writeFile(path.join(staging, '.env'), laid, { mode: 0o600 });
        log.step('Laid .env.preview over .env');
      }

      const buildServices = await buildServicesOf(staging);
      const prevRec = state.tubs[name];
      const domain = prevRec?.domain;
      const addresses = prevRec?.addresses;
      const hosts = hostnamesOf(prevRec);
      if (hosts.length && !meta.public) {
        throw new TubError(409, `this version has no public service, but the tub is public at ${hosts.join(', ')}: make it private first`);
      }
      for (const a of addresses ?? []) {
        if (a.service && !meta.publics.some((p) => p.service === a.service)) {
          throw new TubError(409, `this version no longer publishes ${a.service}, which is public at ${a.host}: take that address down first`);
        }
      }
      // Shared volumes: where the project's files live decided, and reachable from here, before the override names them
      // and before ports are handed out (it may make a store or gateway, which take one).
      if (meta.shared?.length && !opts.system && !prevRec?.system) {
        const declared = new Set(namedVolumes(parse(await readFile(path.join(staging, 'compose.yaml'), 'utf8')) as unknown));
        const undeclared = meta.shared.filter((v) => !declared.has(v));
        if (undeclared.length) throw new TubError(422, 'the tub did not pass checks', undeclared.map((v) => ({ level: 'error' as const, message: `tub.yaml shared lists ${v}, which compose.yaml doesn't declare as a named volume (volumes: { ${v}: {} })` })));
        this.shareReady();
        await this.shares.ensure(meta.project!, (m) => log.step(m));
        // The store or gateway it made are in state.json now: this deploy writes the state again below.
        state.tubs = (await this.state.read()).tubs;
      }
      // A LAN port for every public service: kept across deploys, new ones allocated.
      const port = meta.public ? (prevRec?.port ?? allocatePort(state, this.cfg.portRange)) : undefined;
      const ports: Record<string, number> = {};
      const claimed = new Set<number>(port === undefined ? [] : [port]);
      for (const p of meta.publics.slice(1)) {
        const kept = prevRec?.ports?.[p.service];
        ports[p.service] = kept ?? allocatePort(state, this.cfg.portRange, claimed);
        claimed.add(ports[p.service]!);
      }
      const recPorts = Object.keys(ports).length ? { ports } : {};
      // A store or gateway tub keeps its port on 127.0.0.1, where the volume plugin reaches it.
      let system: SystemTub | undefined = opts.system || prevRec?.system ? { ...prevRec?.system, ...opts.system } as SystemTub : undefined;
      if (system && !system.port) system = { ...system, port: prevRec?.system?.port || allocatePort(state, this.cfg.portRange, claimed) };
      // A tub on the mesh stays on it: its sidecar keeps its state, so no new key.
      // The subnets it gets here go into the record below, or the next override would hand out new ones.
      const overRec: Partial<TubRecord> = { port, ...recPorts, domain, addresses, ...(prevRec?.mesh ? { mesh: prevRec.mesh } : {}), ...(prevRec?.subnets ? { subnets: prevRec.subnets } : {}), ...(system ? { system } : {}) };
      await this.writeOverride(name, staging, meta, overRec);

      const config = await this.compose(name, staging, { port, ...recPorts, domain, addresses }).config();
      const raw = parse(await readFile(path.join(staging, 'compose.yaml'), 'utf8')) as unknown;
      const issues = lintTub({ tubDir: staging, config, meta, takenPorts: takenPorts(state, name), keptVolumes: new Set(namedVolumes(raw)) });
      if (adopted.renamed) issues.push({ level: 'warning', message: `${adopted.renamed} was renamed compose.yaml, the name shebang tubs reads; docker compose finds it either way` });
      if (adopted.wroteMeta) {
        issues.push({
          level: 'warning',
          message: adopted.publics.length
            ? `no tub.yaml, so one was written: ${adopted.publics.map((p) => `${p.service} on port ${p.port}`).join(', ')} ${adopted.publics.length > 1 ? 'are the web apps' : 'is the web app'} (from its ports:). Change public in tub.yaml if that's wrong`
            : 'no tub.yaml, and no service publishes a web port, so the tub is private. Add public: {service, port} to tub.yaml to give it an address',
        });
      }
      for (const c of fixedContainerNames(raw)) issues.push({ level: 'warning', service: c.service, message: `container_name ${c.name} is fixed, so a second copy of this tub on the same machine would collide` });
      const localVolumes = namedVolumes(raw).filter((v) => !meta.shared?.includes(v));
      if (localVolumes.length) issues.push({ level: 'warning', message: `named volumes (${localVolumes.join(', ')}) are kept in data/volumes, so they travel with the tub` });
      const noAccount = accountRequired(meta, this.cfg.providers?.default);
      if (noAccount) issues.push({ level: 'error', message: noAccount });
      const errors = issues.filter((i) => i.level === 'error');
      if (errors.length) throw new TubError(422, 'the tub did not pass checks', errors);
      if (meta.auth) issues.push(...(await authWarnings(staging, meta, this.cfg.providers)));
      issues.push(...(await this.iconWarnings(staging, meta)));

      const source = opts.source ?? prevRec?.source;
      const draft: TubRecord = {
        port,
        ...recPorts,
        fixedPorts: fixedHostPorts(config, meta),
        createdAt: prevRec?.createdAt ?? new Date().toISOString(),
        ...(domain ? { domain } : {}),
        ...(addresses?.length ? { addresses } : {}),
        ...(prevRec?.paused?.length ? { paused: prevRec.paused } : {}),
        ...(prevRec?.external?.length ? { external: prevRec.external } : {}),
        ...(prevRec?.auth ? { auth: prevRec.auth } : {}),
        ...(prevRec?.shebang ? { shebang: prevRec.shebang } : {}),
        ...(prevRec?.mesh ? { mesh: prevRec.mesh } : {}),
        ...(prevRec?.meshOff ? { meshOff: true as const } : {}),
        ...(prevRec?.limits ? { limits: prevRec.limits } : {}),
        ...(prevRec?.disk ? { disk: prevRec.disk } : {}),
        ...(overRec.subnets ? { subnets: overRec.subnets } : {}),
        ...(prevRec?.version ? { version: prevRec.version } : {}),
        ...(prevRec?.tasksOff?.length ? { tasksOff: prevRec.tasksOff } : {}),
        ...(system ? { system } : {}),
        ...(source ? { source } : {}),
        ...(opts.preview ? { preview: { ...opts.preview, ...(prevRec?.preview?.seeded ? { seeded: prevRec.preview.seeded } : {}) } } : prevRec?.preview ? { preview: prevRec.preview } : {}),
      };
      newClient = await this.syncAuth(name, staging, meta, draft);
      newApp = await this.syncShebang(name, staging, meta, draft);
      await this.fillSharedKeys(staging, meta);
      if (meta.shebang) issues.push(...(await shebangWarnings(staging, meta)));
      for (const t of meta.tasks ?? []) {
        if (!config.services?.[t.service]) issues.push({ level: 'warning', message: `task ${t.name} runs in ${t.service}, which compose.yaml has no service named` });
      }
      if (meta.needs) {
        const { missing } = envView(await readText(path.join(staging, '.env')), { needs: meta.needs });
        if (missing.length) issues.push({ level: 'warning', message: `.env has no value for ${missing.join(', ')}, which tub.yaml needs: set ${missing.length === 1 ? 'it' : 'them'} with tub.env.set, or with keys.set to keep ${missing.length === 1 ? 'it' : 'them'} for every tub that needs ${missing.length === 1 ? 'it' : 'them'}` });
      }
      if (draft.auth?.provider === 'sherlock' && !draft.auth.client) {
        issues.push({ level: 'warning', message: 'sign-in with the shebang account starts working once the tub has a public address (it only sends people back to https addresses or http://localhost)' });
      }

      // Built before anything changes, from the new version's own folder: a
      // build that fails leaves the tub, its folder and its history as they were.
      // Images that arrived in the zip become this tub's images; the rest are built.
      const fromZip = new Set<string>();
      for (const svc of buildServices) {
        const ref = loaded.get(svc);
        if (ref) {
          await run('docker', ['tag', ref, builtImageName(name, svc)]);
          fromZip.add(svc);
        }
      }
      const toBuild = buildServices.filter((s) => !fromZip.has(s));
      // A site's runtime image, made before anything changes, like a build; and
      // its secrets and data kept from being served, whoever wrote its compose file.
      const composeText = await readText(path.join(staging, 'compose.yaml'));
      if (siteImagesIn(composeText).length) {
        await ensureSiteImages(path.join(staging, 'compose.yaml'), this.cfg.sitesBin, name);
        if (await protectSiteFiles(staging)) log.step('Its files are the whole folder: .assetsignore keeps .env, data/ and tubd\'s files from being served');
      }
      const zipped = [...fromZip].filter((s) => !kept.has(s));
      if (zipped.length) log.step(`Using the images in the upload for ${zipped.join(', ')}`);
      if (kept.size) log.step(`Using the images kept from when this code last ran, for ${[...kept].join(', ')}: no build`);
      if (toBuild.length) {
        log.step(`Building ${toBuild.join(', ')}`);
        try {
          const services = (raw as { services?: Record<string, unknown> } | null)?.services ?? {};
          const builder = toBuild.some((s) => usesFrontend(services[s])) ? await this.builders.forFrontends() : undefined;
          if (builder) log.step(`Building with the BuildKit builder ${builder}: Docker here has no containerd image store`);
          await this.compose(name, staging, { port, ...recPorts, domain, addresses }).build(toBuild, log.output, builder);
        } catch (err) {
          throw new TubError(422, `the build failed, so nothing changed: ${(err as Error).message}`);
        }
      }

      // Before anything changes: the version that is there now (a tub from
      // before history was kept gets its first one), and a snapshot of the data.
      let snapshot: string | undefined;
      if (existing) {
        if (!(await this.history.head(name))) {
          const old = await readMeta(live).catch(() => undefined);
          await this.history.commit(name, live, 'The version before history was kept', { exclude: old?.export.exclude }).catch((e: Error) => console.error(`${name}: first version not recorded: ${e.message}`));
        }
        if (opts.snapshot !== false && Snapshots.hasData(live)) {
          try {
            log.step('Taking a snapshot of the data');
            snapshot = (await this.takeSnapshot(name, prevRec!, { reason: opts.reason ?? 'deploy', by: opts.by, note: opts.message })).id;
          } catch (err) {
            issues.push({ level: 'warning', message: `no snapshot of the data was taken before this deploy: ${(err as Error).message}` });
          }
        }
      }

      if (existing) {
        for (const entry of await readdir(live)) {
          if (!KEEP_ON_UPDATE.has(entry)) await rm(path.join(live, entry), { recursive: true, force: true });
        }
        for (const entry of await readdir(staging)) {
          if (!KEEP_ON_UPDATE.has(entry) || entry === '.env') {
            await rm(path.join(live, entry), { recursive: true, force: true });
            await rename(path.join(staging, entry), path.join(live, entry));
          }
        }
        await mkdir(path.join(live, 'restore'), { recursive: true });
      } else {
        await mkdir(path.join(staging, 'restore'), { recursive: true });
        await rename(staging, live);
        // A new tub gets a disk of its own, its data (an import's) moved onto it, before anything runs.
        if (await this.disksWanted()) {
          try {
            draft.disk = await this.cfg.disks!.create(name, path.join(live, 'data'));
          } catch (err) {
            issues.push({ level: 'warning', message: `it keeps its data in a plain folder: no disk of its own was made (${(err as Error).message})` });
          }
        }
      }

      // The new version in the history, before it is built: the history matches the folder even if the build fails.
      try {
        draft.version = (await this.history.commit(name, live, opts.message, { by: opts.by, exclude: meta.export.exclude, github: opts.github })) ?? (await this.history.head(name));
      } catch (err) {
        issues.push({ level: 'warning', message: `this version was not added to the tub's history: ${(err as Error).message}` });
      }

      state.tubs[name] = draft;
      await this.state.write(state);
      if (!prevRec) await this.organizer.adopt(name, meta).catch(() => undefined);
      newClient = undefined; // recorded: from here on it is the tub's
      newApp = undefined;

      await this.volumeDirs(name, live);
      const compose = this.compose(name, live, { port, ...recPorts, domain, addresses });
      if (meta.shared?.length && meta.project) await this.readySharedVolumes(name, meta, compose, !!existing, log);
      log.step(existing ? 'Starting the new version' : 'Starting it');
      await compose.up({ recreate: !!existing, onOutput: log.output });
      // A volume Docker made some other way would leave the files on this machine alone: refused, not left to look shared.
      for (const v of meta.project ? (meta.shared ?? []) : []) {
        const driver = (await run('docker', ['volume', 'inspect', '-f', '{{.Driver}}', `${PROJECT_PREFIX}${name}_${v}`]).catch(() => '')).trim();
        if (!isPluginDriver(driver)) throw new TubError(500, `${v} is not a shared volume: Docker made it ${driver ? `with the ${driver} driver` : 'not at all'}, not the rclone plugin`);
      }
      if (draft.version && buildServices.length) await this.keepImages(name, draft.version, buildServices).catch((e: Error) => log.step(`The images were not kept for going back later: ${e.message}`));
      await this.reapplyLimits(name, draft).catch((e: Error) => issues.push({ level: 'warning', message: `its limits were not applied again: ${e.message}` }));
      // The public service's port may have changed.
      if (hosts.length) await this.requireEdge().setRoutes(await this.routes(state));

      // A tub that follows GitHub: new code that did not come from there goes there.
      let pushed: string | undefined;
      if (opts.push && draft.source && this.cfg.github?.connected) {
        try {
          pushed = await this.publish(name, draft.source, `${opts.message} in shebang tubs`, draft.source.sha ?? null);
          draft.source.sha = pushed;
          delete draft.source.failed;
          await this.state.write(state);
        } catch (err) {
          issues.push({ level: 'warning', message: `not pushed to ${draft.source.repo}: ${(err as Error).message}` });
        }
      }
      // With the mesh on for every tub, a new tub (or one that just gained a web service) joins once this deploy is done.
      if (this.meshOn && !draft.mesh && !draft.meshOff && (meta.public || meta.project)) setTimeout(() => void this.syncMesh().catch(() => undefined), 0);

      return {
        name,
        created: !existing,
        port,
        url: this.url(port),
        publicUrl: domain ? `https://${domain}` : undefined,
        // Agents asked for "online" kept hunting for how; the answer comes with the deploy.
        ...(!domain && meta.public ? { next: `Only on the owner's network so far. To put it online: shebang-tubs domain ${name}` } : {}),
        warnings: issues.filter((i) => i.level === 'warning'),
        built: toBuild,
        ...(draft.version ? { version: draft.version } : {}),
        ...(snapshot ? { snapshot } : {}),
        ...(pushed ? { pushed } : {}),
      };
    } catch (err) {
      if (newClient) await this.cfg.providers?.release(newClient.provider, name, newClient.client).catch(() => undefined);
      if (newApp) await this.cfg.shebang?.release(newApp).catch(() => undefined);
      throw err;
    }
  }

  // --- history --------------------------------------------------------------

  /** The tub's versions, newest first, and the one its folder holds. */
  async versions(name: string, limit = 50): Promise<{ versions: Version[]; version?: string }> {
    const state = await this.known(name);
    const versions = await this.history.list(name, limit);
    const version = state.tubs[name].version ?? versions[0]?.sha;
    return { versions, ...(version ? { version } : {}) };
  }

  /**
   * After a deploy: with `wait`, waits until the tub is up or has failed; with
   * onFailure revert, a tub that fails goes back to the version before (its
   * data stays as it is now). Each deploy can choose; the default is to keep
   * the new version and not wait.
   */
  async settle<R extends DeployResult>(name: string, result: R, opts: { wait?: boolean; onFailure?: 'keep' | 'revert'; timeoutMs?: number; by?: string }): Promise<R & { health?: HealthWait; reverted?: DeployResult & { from: string } }> {
    if (!opts.wait && opts.onFailure !== 'revert') return result;
    const health = await this.waitHealthy(name, { timeoutMs: opts.timeoutMs ?? 300_000 });
    if (health.state === 'healthy' || opts.onFailure !== 'revert' || result.created) return { ...result, health };
    const before = (await this.versions(name, 5)).versions.find((v) => v.sha !== result.version);
    if (!before) return { ...result, health };
    const reverted = await this.revert(name, before.sha, opts.by);
    void this.cfg.alerts?.emit('deploy.failed', {
      tub: name,
      title: `${name} failed after its deploy, so it went back to ${before.short}`,
      detail: `${health.service ? `${health.service}: ` : ''}${health.reason ?? health.state}`,
      key: `deploy.reverted:${name}:${result.version ?? ''}`,
    });
    return { ...result, health, reverted: { ...reverted, from: result.version ?? '' } };
  }

  /**
   * Puts an earlier version of the tub's code back, through a deploy: the
   * data stays as it is (a snapshot of it is taken first), and the revert is
   * itself a new version, so it can be undone the same way.
   */
  revert(name: string, ref: string, by?: string): Promise<DeployResult> {
    return this.busy(name, 'reverting', async () => {
      await this.known(name);
      const sha = await this.history.resolve(name, ref);
      return this.deployVersion(name, sha, { by, reason: 'revert' });
    });
  }

  private async deployVersion(name: string, sha: string, opts: { by?: string; reason?: SnapshotReason; snapshot?: boolean; message?: string }): Promise<DeployResult> {
    const subject = (await this.history.git(name, ['log', '-1', '--format=%s', sha])).trim();
    const staging = this.stagingDir(name);
    await mkdir(staging, { recursive: true });
    try {
      await this.history.extract(name, sha, staging);
      const images = await this.keptImages(name, sha, await buildServicesOf(staging).catch(() => []));
      return await this.deployStaged(name, staging, {
        ...(images.size ? { images } : {}),
        message: opts.message ?? `Reverted to ${sha.slice(0, 7)} (${subject.replace(/^Reverted to \w+ \((.*)\)$/, '$1')})`,
        by: opts.by,
        reason: opts.reason,
        snapshot: opts.snapshot,
      });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** A version's code, as the key its kept images go by: the same code reverted to later has the same tree. */
  private async treeOf(name: string, sha: string): Promise<string> {
    return (await this.history.git(name, ['rev-parse', `${sha}^{tree}`])).trim().slice(0, 16);
  }

  /**
   * Tags the images a deploy built with its code's tree, and lets go of
   * those of versions older than the last KEEP_IMAGE_VERSIONS, so a revert
   * to a recent version starts at once.
   */
  private async keepImages(name: string, version: string, services: string[]): Promise<void> {
    const tree = await this.treeOf(name, version);
    for (const svc of services) await run('docker', ['tag', builtImageName(name, svc), `${builtImageName(name, svc)}:tree-${tree}`]);
    const recent = await this.history.list(name, KEEP_IMAGE_VERSIONS);
    const keep = new Set([tree, ...(await Promise.all(recent.map((v) => this.treeOf(name, v.sha).catch(() => ''))))]);
    for (const svc of services) {
      const repo = builtImageName(name, svc);
      const tags = (await run('docker', ['image', 'ls', '--format', '{{.Tag}}', repo])).split('\n').map((t) => t.trim()).filter((t) => t.startsWith('tree-'));
      for (const t of tags) if (!keep.has(t.slice(5))) await run('docker', ['image', 'rm', `${repo}:${t}`]).catch(() => undefined);
    }
  }

  /** The images kept for a version's code, service -> image, for those that still exist. */
  private async keptImages(name: string, sha: string, services: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!services.length) return out;
    const tree = await this.treeOf(name, sha).catch(() => '');
    if (!tree) return out;
    for (const svc of services) {
      const ref = `${builtImageName(name, svc)}:tree-${tree}`;
      if (await run('docker', ['image', 'inspect', '--format', '{{.Id}}', ref]).then(() => true, () => false)) out.set(svc, ref);
    }
    return out;
  }

  /** Commits the tub's folder after a change made in place (a saved file, an icon). Never fails the change. */
  private async record(name: string, message: string, by?: string): Promise<void> {
    try {
      const dir = this.tubDir(name);
      const meta = await readMeta(dir).catch(() => undefined);
      const sha = await this.history.commit(name, dir, message, { by, exclude: meta?.export.exclude });
      if (!sha) return;
      const state = await this.state.read();
      if (!state.tubs[name]) return;
      state.tubs[name].version = sha;
      await this.state.write(state);
    } catch (err) {
      console.error(`${name}: not recorded in its history: ${(err as Error).message}`);
    }
  }

  /** A tub from before history was kept gets its current folder as a first version, before it changes. */
  private async baseline(name: string): Promise<void> {
    if (!(await this.history.head(name))) await this.record(name, 'The version before history was kept');
  }

  // --- snapshots ------------------------------------------------------------

  /** The tub's snapshots, newest first, the limits it keeps them to and the space they take. */
  async snapshotList(name: string): Promise<{ snapshots: Snapshot[]; limits: Limits & { own: (keyof Limits)[] }; bytes: number; hasData: boolean }> {
    await this.known(name);
    const snapshots = await this.snapshots.list(name);
    return { snapshots, limits: this.snapshots.limits(name), bytes: snapshots.reduce((n, s) => n + s.bytes, 0), hasData: Snapshots.hasData(this.tubDir(name)) };
  }

  /** Takes a snapshot of the tub's data now. */
  snapshot(name: string, opts: { by?: string; note?: string } = {}): Promise<Snapshot> {
    return this.busy(name, 'snapshotting', async () => {
      const state = await this.known(name);
      return this.takeSnapshot(name, state.tubs[name], { reason: 'manual', by: opts.by, note: opts.note });
    });
  }

  /**
   * Quiesces the tub the way an export does (stops its quiesce services and
   * runs its export hook, so restore/ holds fresh dumps), then zips its
   * data. Runs inside busy().
   */
  private async takeSnapshot(name: string, rec: TubRecord, opts: { reason: SnapshotReason; by?: string; note?: string; prune?: boolean }): Promise<Snapshot> {
    const dir = this.tubDir(name);
    const meta = await readMeta(dir);
    const compose = this.compose(name, dir, rec);
    const hasExport = 'export' in (await compose.config(['tub-export'])).services;
    const running = new Set((await compose.ps()).filter((s) => s.state === 'running').map((s) => s.service));
    const paused = meta.export.quiesce.filter((s) => running.has(s));
    try {
      if (paused.length) await compose.stop(paused);
      if (hasExport) {
        await mkdir(path.join(dir, 'restore'), { recursive: true });
        await compose.runOnce('tub-export', 'export');
      }
      const code = rec.version ?? (await this.history.head(name));
      const { snapshot } = await this.snapshots.take(name, dir, { ...opts, ...(code ? { code } : {}), exclude: meta.export.exclude, ...this.snapshotDisk(rec) });
      this.copyOffsite(name, snapshot.id);
      return snapshot;
    } finally {
      if (paused.length) await compose.start(paused);
    }
  }

  /** Copies a snapshot off-site in the background, one at a time; a failure alerts. */
  private copyOffsite(name: string, id: string): void {
    const off = this.cfg.offsite;
    if (!off) return;
    this.offsiteQueue = this.offsiteQueue.then(async () => {
      if (!(await off.on())) return;
      try {
        await off.upload(name, id, await this.snapshots.downloadOf(name, id));
        await this.snapshots.mark(name, id, { offsite: new Date().toISOString() }).catch(() => undefined);
        void this.cfg.alerts?.resolve('offsite.failed', { title: 'Snapshots are being copied off-site again' });
      } catch (err) {
        console.error(`${name}: snapshot ${id} not copied off-site: ${(err as Error).message}`);
        void this.cfg.alerts?.emit('offsite.failed', { tub: name, title: `A snapshot of ${name} could not be copied off-site`, detail: (err as Error).message, key: 'offsite.failed' });
      }
    });
  }

  /** Waits until the off-site copies started so far are done (for tests and offsite.sync). */
  offsiteIdle(): Promise<void> {
    return this.offsiteQueue;
  }

  /**
   * Copies each tub's snapshots that are not off-site yet (after switching
   * it on, or after the storage was away), newest first, and waits. Only the
   * newest `keep` per tub count: the bucket keeps no more than that.
   */
  async offsiteSync(): Promise<{ copied: string[] }> {
    if (!this.cfg.offsite || !(await this.cfg.offsite.on())) throw new TubError(409, 'switch off-site copies on first (offsite.set)');
    const state = await this.state.read();
    // Only the newest `keep` per tub: an older one would be let go as soon as it arrived.
    const { keep } = await this.cfg.offsite.get();
    const copied: string[] = [];
    for (const name of Object.keys(state.tubs)) {
      for (const s of (await this.snapshots.list(name)).slice(0, keep)) {
        if (s.offsite) continue;
        this.copyOffsite(name, s.id);
        copied.push(`${name}/${s.id}`);
      }
    }
    await this.offsiteIdle();
    const left = [];
    for (const c of copied) {
      const [n, id] = c.split('/') as [string, string];
      if (!(await this.snapshots.get(n, id).catch(() => undefined))?.offsite) left.push(c);
    }
    if (left.length) throw new TubError(502, `${left.length} of ${copied.length} were not copied: see offsite.get for the last error`);
    return { copied };
  }

  /** The off-site copies of a tub's snapshots (or every tub's), newest first. */
  async offsiteList(name?: string): Promise<OffsiteCopy[]> {
    if (!this.cfg.offsite) throw new TubError(501, 'this tubd has no off-site storage');
    return this.cfg.offsite.list(name);
  }

  /** Fetches an off-site copy back as one of the tub's snapshots, to restore as usual. */
  offsitePull(name: string, id: string, by?: string): Promise<Snapshot> {
    const off = this.cfg.offsite;
    if (!off) return Promise.reject(new TubError(501, 'this tubd has no off-site storage'));
    return this.busy(name, 'fetching a snapshot', async () => {
      await this.known(name);
      const have = await this.snapshots.get(name, id).catch(() => undefined);
      if (have) return have;
      const tmp = path.join(this.stateDir, 'staging', `pull-${name}-${id}.zip`);
      try {
        await off.download(name, id, tmp);
        const at = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z/.exec(id);
        return await this.snapshots.adopt(name, id, tmp, {
          at: at ? `${at[1]}-${at[2]}-${at[3]}T${at[4]}:${at[5]}:${at[6]}.${at[7]}Z` : new Date().toISOString(),
          reason: 'manual',
          ...(by ? { by } : {}),
          note: 'Fetched back from off-site storage',
          offsite: new Date().toISOString(),
        });
      } finally {
        await rm(tmp, { force: true });
      }
    });
  }

  /**
   * Puts a snapshot's data back (data/, restore/ and .env); with `code`, the
   * code the tub ran when it was taken too. A snapshot of the data as it is
   * now comes first, so a restore can be undone.
   */
  restoreSnapshot(name: string, id: string, opts: { code?: boolean; by?: string } = {}): Promise<{ restored: string; safety?: string; deploy?: DeployResult; info: TubInfo }> {
    return this.busy(name, 'restoring', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      const snap = await this.snapshots.get(name, id);
      if (opts.code && !snap.code) throw new TubError(409, 'this snapshot is older than the tub\'s history, so it records no code version: restore its data only');
      const dir = this.tubDir(name);
      const safety = Snapshots.hasData(dir)
        ? (await this.takeSnapshot(name, rec, { reason: 'restore', by: opts.by, note: `Before restoring ${snap.at.slice(0, 16).replace('T', ' ')}`, prune: false })).id
        : undefined;
      const compose = this.compose(name, dir, rec);
      const env = await readText(path.join(dir, '.env'));
      const managed = Object.fromEntries(
        env.split('\n').flatMap((l) => {
          const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l);
          return m && MANAGED_ENV.has(m[1]!) ? [[m[1]!, m[2]!]] : [];
        }),
      );
      await compose.stop();
      await this.snapshots.restore(name, id, dir, this.snapshotDisk(rec));
      if (Object.keys(managed).length) await setEnv(path.join(dir, '.env'), managed);
      let deploy: DeployResult | undefined;
      if (opts.code && snap.code !== (rec.version ?? (await this.history.head(name)))) {
        const sha = await this.history.resolve(name, snap.code!);
        deploy = await this.deployVersion(name, sha, { by: opts.by, snapshot: false, message: `Restored the code and data of ${snap.at.slice(0, 16).replace('T', ' ')} (${sha.slice(0, 7)})` });
      } else {
        await compose.up();
      }
      await this.snapshots.prune(name);
      return { restored: id, ...(safety ? { safety } : {}), ...(deploy ? { deploy } : {}), info: await this.info(name, await this.state.read()) };
    });
  }

  deleteSnapshot(name: string, id: string): Promise<void> {
    return this.busy(name, 'updating', async () => {
      await this.known(name);
      await this.snapshots.get(name, id);
      await this.snapshots.delete(name, id);
    });
  }

  /** A snapshot's zip, to download. */
  async snapshotFile(name: string, id: string): Promise<{ file: string; filename: string }> {
    await this.known(name);
    const s = await this.snapshots.get(name, id);
    return { file: await this.snapshots.downloadOf(name, s.id), filename: `${name}-${s.id}.snapshot.zip` };
  }

  /** The tub's own limits (null for a key goes back to the instance's). Prunes at once. */
  setSnapshotLimits(name: string, l: { maxCount?: number | null; maxBytes?: number | null; everyHours?: number | null }): Promise<Limits & { own: (keyof Limits)[] }> {
    return this.busy(name, 'updating', async () => {
      await this.known(name);
      const limits = await this.snapshots.setLimits(name, l);
      await this.snapshots.prune(name);
      return limits;
    });
  }

  snapshotDefaults(): Limits {
    return this.snapshots.defaults;
  }

  /** The limits every tub keeps unless it sets its own. Prunes every tub at once. */
  setSnapshotDefaults(l: Partial<Limits>): Promise<Limits> {
    return this.exclusive(async () => {
      const out = await this.snapshots.setDefaults(l);
      for (const name of Object.keys((await this.state.read()).tubs)) await this.snapshots.prune(name).catch(() => undefined);
      return out;
    });
  }

  /** Takes the snapshots that are due. Run every few minutes. */
  async scheduledSnapshots(now = Date.now()): Promise<string[]> {
    const taken: string[] = [];
    const state = await this.state.read();
    for (const name of Object.keys(state.tubs)) {
      if (this.activity.has(name) || !Snapshots.hasData(this.tubDir(name))) continue;
      if (!(await this.snapshots.due(name, now))) continue;
      try {
        const began = Date.now();
        await this.busy(name, 'snapshotting', async () => {
          const s = await this.state.read();
          if (s.tubs[name]) await this.takeSnapshot(name, s.tubs[name], { reason: 'schedule', by: 'tubd' });
        });
        taken.push(name);
        void this.cfg.alerts?.resolve(`snapshot.failed:${name}`);
        await this.cfg.activity?.add({ actor: 'tubd', summary: `Took the scheduled snapshot of ${name}`, tub: name, ok: true, ms: Date.now() - began });
      } catch (err) {
        console.error(`${name}: scheduled snapshot failed: ${(err as Error).message}`);
        void this.cfg.alerts?.emit('snapshot.failed', { tub: name, title: `The scheduled snapshot of ${name} failed`, detail: (err as Error).message });
        await this.cfg.activity?.add({ actor: 'tubd', summary: `Took the scheduled snapshot of ${name}`, tub: name, ok: false, error: (err as Error).message, ms: 0 });
      }
    }
    return taken;
  }

  // --- scheduled tasks -------------------------------------------------------

  /** The tub's tasks from its tub.yaml: each with whether it is on, its next run and its last; and the recent runs. */
  async tasks(name: string): Promise<{ tasks: (TaskDecl & { on: boolean; next?: string; last?: TaskRun; running: boolean })[]; runs: TaskRun[] }> {
    const state = await this.known(name);
    const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
    const runs = await this.taskRuns.list(name);
    const off = new Set(state.tubs[name]!.tasksOff ?? []);
    const now = new Date();
    return {
      tasks: (meta?.tasks ?? []).map((t) => {
        const next = off.has(t.name) ? undefined : nextRun(parseCron(t.schedule), now);
        const last = runs.find((r) => r.task === t.name);
        return { ...t, on: !off.has(t.name), ...(next ? { next: next.toISOString() } : {}), ...(last ? { last } : {}), running: this.tasksRunning.has(`${name}/${t.name}`) };
      }),
      runs: runs.slice(0, 50),
    };
  }

  /** Switches a task's schedule off or back on; it still runs when asked. */
  setTask(name: string, task: string, on: boolean): Promise<{ task: string; on: boolean }> {
    return this.exclusive(async () => {
      const state = await this.known(name);
      const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
      if (!meta?.tasks?.some((t) => t.name === task)) throw new TubError(404, `${name} has no task named ${task} in its tub.yaml`);
      const rec = state.tubs[name]!;
      const off = new Set(rec.tasksOff ?? []);
      if (on) off.delete(task);
      else off.add(task);
      if (off.size) rec.tasksOff = [...off].sort();
      else delete rec.tasksOff;
      await this.state.write(state);
      return { task, on };
    });
  }

  /**
   * Runs one of the tub's tasks now and waits for it. A run that fails
   * (exits with an error, times out, or its service is not running) is kept
   * with its output, and alerts when the schedule ran it.
   */
  async runTask(name: string, task: string, by = 'tubd'): Promise<TaskRun> {
    // Marked running before anything is awaited, so a run the schedule just
    // started reads as running and two can't slip in at once; and until its
    // result is kept, so "not running" means its run is in the list.
    const key = `${name}/${task}`;
    if (this.tasksRunning.has(key)) throw new TubError(409, `${task} is running already`);
    this.tasksRunning.add(key);
    try {
      return await this.runTaskNow(name, task, by);
    } finally {
      this.tasksRunning.delete(key);
    }
  }

  private async runTaskNow(name: string, task: string, by: string): Promise<TaskRun> {
    await this.known(name);
    const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
    const t = meta?.tasks?.find((x) => x.name === task);
    if (!t) throw new TubError(404, `${name} has no task named ${task} in its tub.yaml`);
    const at = new Date().toISOString();
    const began = Date.now();
    let run: TaskRun;
    try {
      const r = await this.exec(name, t.service, t.command, { timeoutMs: (t.timeout ?? 600) * 1000 });
      const output = `${r.stdout}${r.stderr ? `${r.stdout && !r.stdout.endsWith('\n') ? '\n' : ''}${r.stderr}` : ''}`.slice(-4096);
      run = { task, at, by, ok: r.exitCode === 0 && !r.timedOut, ...(r.exitCode !== null ? { exitCode: r.exitCode } : {}), ...(r.timedOut ? { timedOut: true } : {}), ms: r.ms, output };
    } catch (err) {
      run = { task, at, by, ok: false, ms: Date.now() - began, output: '', error: (err as Error).message };
    }
    await this.taskRuns.add(name, run);
    const alertKey = `task.failed:${name}:${task}`;
    if (!run.ok && by === 'schedule') {
      void this.cfg.alerts?.emit('task.failed', {
        tub: name,
        title: `${name}'s task ${task} failed`,
        detail: run.error ?? (run.timedOut ? `stopped after ${t.timeout ?? 600} s` : `exit code ${run.exitCode}: ${run.output.slice(-500)}`),
        key: alertKey,
      });
    } else if (run.ok && this.cfg.alerts?.isOpen(alertKey)) {
      void this.cfg.alerts.resolve(alertKey, { tub: name, title: `${name}'s task ${task} ran again` });
    }
    return run;
  }

  /**
   * Starts the tasks due since the last check (tubd calls it every minute):
   * each at most once per minute it is due, never two runs of one task at a
   * time, and none in a tub being deployed or changed. Answers what it started.
   */
  async scheduledTasks(now = Date.now()): Promise<string[]> {
    const minute = Math.floor(now / 60_000);
    const from = this.tasksTick === undefined ? minute : Math.max(this.tasksTick + 1, minute - 60);
    this.tasksTick = minute;
    if (from > minute) return [];
    const state = await this.state.read();
    const started: string[] = [];
    for (const name of Object.keys(state.tubs)) {
      if (this.activity.has(name)) continue;
      const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
      const off = new Set(state.tubs[name]!.tasksOff ?? []);
      for (const t of meta?.tasks ?? []) {
        if (off.has(t.name) || this.tasksRunning.has(`${name}/${t.name}`)) continue;
        let cron;
        try {
          cron = parseCron(t.schedule);
        } catch {
          continue;
        }
        let due = false;
        for (let m = from; m <= minute && !due; m++) due = cronMatches(cron, new Date(m * 60_000));
        if (!due) continue;
        started.push(`${name}/${t.name}`);
        void this.runTask(name, t.name, 'schedule').catch((e: Error) => console.error(`${name}: task ${t.name}: ${e.message}`));
      }
    }
    return started;
  }

  // --- GitHub ---------------------------------------------------------------

  private github(): GitHub {
    const gh = this.cfg.github;
    if (!gh) throw new TubError(501, 'this tubd was started without GitHub support');
    if (!gh.connected) throw new TubError(409, 'connect GitHub first (Settings > GitHub)');
    return gh;
  }

  /** The commit at the tip of the branch, or undefined when the branch does not exist (an empty repository). */
  private async remoteSha(url: string, branch: string): Promise<string | undefined> {
    const out = await run('git', ['ls-remote', '--heads', '--', url, `refs/heads/${branch}`], { env: { GIT_TERMINAL_PROMPT: '0', ...this.github().gitEnv() } });
    return out.split('\n').map((l) => l.split('\t')).find(([, ref]) => ref === `refs/heads/${branch}`)?.[0];
  }

  /** Fetches the branch's tip into the tub's history repository. */
  private async fetchSource(name: string, src: Source): Promise<string> {
    await this.history.ensure(name);
    await this.history.git(name, ['fetch', '-q', '--depth=1', '--no-tags', '--', src.url, `+refs/heads/${src.branch}:refs/remotes/github/${src.branch}`], { env: this.github().gitEnv() });
    return (await this.history.git(name, ['rev-parse', `refs/remotes/github/${src.branch}^{commit}`])).trim();
  }

  /**
   * Follows a GitHub repository: the folder `dir` on `branch` holds the
   * tub, and every new commit there is deployed. A tub that does not exist
   * yet is deployed from it. An existing tub whose branch is empty (a new
   * repository), or with `publish`, has its code pushed there first.
   */
  setSource(name: string, want: { repo: string; branch?: string; dir?: string; publish?: boolean; build?: BuildChoice | null; autoDeploy?: boolean }, by?: string): Promise<{ info: TubInfo; deploy?: DeployResult; published?: string }> {
    return this.busy(name, 'connecting', async () => {
      if (!TUB_NAME.test(name)) throw new TubError(400, `tub names must match ${TUB_NAME}`);
      const gh = this.github();
      checkRepoName(want.repo);
      const repo = await gh.repo(want.repo);
      const branch = (want.branch ?? '').trim() || repo.defaultBranch;
      checkBranch(branch);
      const dir = sourceDir(want.dir ?? '');
      const state = await this.state.read();
      const rec = state.tubs[name];
      for (const [n, r] of Object.entries(state.tubs)) {
        if (n !== name && r.source && r.source.repo.toLowerCase() === repo.fullName.toLowerCase() && r.source.branch === branch && r.source.dir === dir) {
          throw new TubError(409, `tub ${n} already follows ${repo.fullName}/${dir} on ${branch}`);
        }
      }
      const prev = rec?.source;
      const src: Source = {
        repo: repo.fullName,
        url: repo.cloneUrl,
        branch,
        dir,
        ...(prev?.hook ? { hook: prev.hook } : {}),
        ...(prev && prev.repo === repo.fullName && prev.branch === branch && prev.dir === dir && prev.sha ? { sha: prev.sha } : {}),
      };
      // null forgets the build settings; leaving it out keeps them.
      const build = want.build === null ? undefined : (want.build ?? prev?.build);
      if (build && Object.keys(build).length) src.build = build;
      const auto = want.autoDeploy ?? prev?.autoDeploy;
      if (auto === false) src.autoDeploy = false;
      if (prev?.previews) src.previews = prev.previews;
      const remote = await this.remoteSha(src.url, branch);
      let out: { deploy?: DeployResult; published?: string } = {};
      if (rec && (want.publish || !remote)) {
        await this.baseline(name);
        src.sha = await this.publish(name, src, `${name}: published from shebang tubs`, undefined);
        src.checkedAt = new Date().toISOString();
        rec.source = src;
        await this.state.write(state);
        out = { published: src.sha };
      } else if (rec) {
        if (prev?.hook && prev.repo !== src.repo) delete src.hook;
        rec.source = src;
        await this.state.write(state);
        out = { deploy: await this.deploySource(name, src, by) };
      } else {
        if (!remote) throw new TubError(409, `${repo.fullName} has no branch ${branch} yet: deploy the tub first and connect it, and tubd pushes its code there`);
        out = { deploy: await this.deploySource(name, src, by) };
      }
      if (prev?.hook && prev.repo !== src.repo) await this.dropHook(prev, await this.state.read());
      await this.syncHook(name);
      return { ...out, info: await this.info(name, await this.state.read()) };
    });
  }

  /**
   * Changes how the tub follows its repository without deploying: automatic
   * deploys on or off, and the build pack settings (used from the next deploy).
   */
  setSourceSettings(name: string, want: { autoDeploy?: boolean; build?: BuildChoice | null; onFailure?: 'keep' | 'revert' }): Promise<TubInfo> {
    return this.busy(name, 'updating', async () => {
      const state = await this.known(name);
      const src = state.tubs[name].source;
      if (!src) throw new TubError(409, `${name} does not follow a GitHub repository`);
      if (want.autoDeploy === true) {
        delete src.autoDeploy;
        delete src.pending;
      } else if (want.autoDeploy === false) src.autoDeploy = false;
      if (want.build === null) delete src.build;
      else if (want.build) src.build = want.build;
      if (want.onFailure === 'revert') src.onFailure = 'revert';
      else if (want.onFailure === 'keep') delete src.onFailure;
      await this.state.write(state);
      return this.info(name, state);
    });
  }

  /** Stops following GitHub. The tub keeps the code it runs; the webhook goes. */
  clearSource(name: string): Promise<TubInfo> {
    return this.busy(name, 'updating', async () => {
      const state = await this.known(name);
      const src = state.tubs[name].source;
      if (!src) return this.info(name, state);
      delete state.tubs[name].source;
      await this.state.write(state);
      if (src.hook) await this.dropHook(src, state);
      return this.info(name, state);
    });
  }

  /**
   * Asks GitHub for the branch's tip and deploys it when it is new. With
   * `force`, deploys the tip even when the tub runs it or it failed before.
   */
  async checkSource(name: string, opts: { force?: boolean; by?: string } = {}): Promise<{ deployed: boolean; sha?: string; deploy?: DeployResult & { health?: HealthWait; reverted?: DeployResult }; skipped?: string; info: TubInfo }> {
    const r = await this.checkSourceNow(name, opts);
    const onFailure = (await this.state.read()).tubs[name]?.source?.onFailure;
    if (!r.deploy || onFailure !== 'revert') return r;
    const deploy = await this.settle(name, r.deploy, { onFailure, timeoutMs: 180_000, by: opts.by ?? 'tubd' });
    return { ...r, deploy, info: await this.info(name, await this.state.read()) };
  }

  private checkSourceNow(name: string, opts: { force?: boolean; by?: string }): Promise<{ deployed: boolean; sha?: string; deploy?: DeployResult; skipped?: string; info: TubInfo }> {
    return this.busy(name, 'checking', async () => {
      const state = await this.known(name);
      const src = state.tubs[name].source;
      if (!src) throw new TubError(409, `${name} does not follow a GitHub repository`);
      src.checkedAt = new Date().toISOString();
      let sha: string | undefined;
      try {
        sha = await this.remoteSha(src.url, src.branch);
      } catch (err) {
        src.error = `could not reach ${src.repo}: ${(err as Error).message.split('\n').slice(-1)[0]}`;
        await this.state.write(state);
        void this.cfg.alerts?.emit('source.failed', { tub: name, level: 'warning', title: `${name} can't reach ${src.repo}`, detail: src.error });
        throw new TubError(502, src.error);
      }
      if (!sha) {
        src.error = `${src.repo} has no branch ${src.branch}`;
        void this.cfg.alerts?.emit('source.failed', { tub: name, level: 'warning', title: `${src.repo} has no branch ${src.branch}`, detail: `${name} follows it and can't deploy until it is back, or the tub follows another branch` });
      } else {
        delete src.error;
        void this.cfg.alerts?.resolve(`source.failed:${name}`);
      }
      await this.state.write(state);
      const skip = !sha || (!opts.force && (sha === src.sha || sha === src.failed?.sha || sha === src.skipped?.sha));
      if (skip) return { deployed: false, ...(sha ? { sha } : {}), info: await this.info(name, state) };
      if (!opts.force) {
        // Off: the commit waits for someone to deploy it.
        if (src.autoDeploy === false) {
          if (src.pending?.sha !== sha) {
            src.pending = { sha: sha!, at: new Date().toISOString() };
            await this.state.write(state);
          }
          return { deployed: false, sha, skipped: 'automatic deploys are off: deploy it with force', info: await this.info(name, state) };
        }
        const why = await this.skipReason(name, src, sha!);
        if (why) {
          const s2 = await this.state.read();
          const src2 = s2.tubs[name]!.source!;
          src2.skipped = { sha: sha!, why, at: new Date().toISOString() };
          // Its folder is what the tub runs already: the tub runs this commit too.
          if (why.startsWith('the folder')) src2.sha = sha;
          await this.state.write(s2);
          return { deployed: false, sha, skipped: why, info: await this.info(name, s2) };
        }
      }
      this.activity.set(name, 'deploying');
      const began = Date.now();
      const receipt = (ok: boolean, error?: string) =>
        // Asked for through the API, the API writes the receipt; by itself (a poll, a push), tubd does.
        opts.by ? undefined : this.cfg.activity?.add({ actor: 'github', summary: `Deployed ${name} from ${src.repo}@${sha!.slice(0, 7)}`, tub: name, ok, ...(error ? { error } : {}), ms: Date.now() - began });
      try {
        const deploy = await this.deploySource(name, src, opts.by);
        await receipt(true);
        return { deployed: true, sha, deploy, info: await this.info(name, await this.state.read()) };
      } catch (err) {
        await receipt(false, (err as Error).message);
        throw err;
      } finally {
        this.activity.set(name, 'checking');
      }
    });
  }

  /**
   * Why a new commit needs no deploy: [skip cd] (or [skip tubs]) in its
   * message, or the tub's folder the same as in the commit the tub runs.
   */
  private async skipReason(name: string, src: Source, sha: string): Promise<string | undefined> {
    const fetched = await this.fetchSource(name, src);
    if (fetched !== sha) return undefined;
    const message = await this.history.git(name, ['log', '-1', '--format=%B', sha]).catch(() => '');
    const tag = /\[(skip cd|cd skip|skip tubs|tubs skip)\]/i.exec(message);
    if (tag) return `its message says ${tag[0]}`;
    if (!src.sha) return undefined;
    const tree = (c: string) => this.history.git(name, ['rev-parse', `${c}:${src.dir}`]).then((t) => t.trim(), () => undefined);
    const [now, before] = await Promise.all([tree(sha), tree(src.sha)]);
    if (now && before && now === before) return `the folder ${src.dir || '/'} is the same as in ${src.sha.slice(0, 7)}`;
    return undefined;
  }

  /** Fetches the branch and deploys the tub's folder in it. Runs inside busy(). */
  private async deploySource(name: string, src: Source, by?: string): Promise<DeployResult> {
    let sha: string | undefined;
    try {
      sha = await this.fetchSource(name, src);
      const tree = `${sha}:${src.dir}`;
      const kind = (await this.history.git(name, ['cat-file', '-t', tree]).catch(() => '')).trim();
      if (kind !== 'tree') throw new TubError(422, `${src.repo} has no folder ${src.dir || '/'} on ${src.branch}`);
      const subject = (await this.history.git(name, ['log', '-1', '--format=%s', sha])).trim();
      const staging = this.stagingDir(name);
      await mkdir(staging, { recursive: true });
      try {
        await this.history.extract(name, tree, staging);
        const now = new Date().toISOString();
        const { failed: _f, error: _e, pending: _p, ...rest } = src;
        return await this.deployStaged(name, staging, {
          message: `Deployed ${src.repo}@${sha.slice(0, 7)}: ${subject}`,
          by: by ?? 'github',
          github: `${src.repo}@${sha}`,
          source: { ...rest, sha, checkedAt: now },
          ...(src.build ? { build: src.build } : {}),
        });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    } catch (err) {
      // Remembered, so the next check does not try the same commit again.
      const state = await this.state.read();
      const s = state.tubs[name]?.source;
      if (s && sha) {
        s.failed = { sha, error: (err as Error).message.slice(0, 1000), at: new Date().toISOString() };
        await this.state.write(state);
      }
      throw err;
    }
  }

  /**
   * Pushes the tub's current version to its repository: one commit on the
   * branch, with the tub at `dir` and the rest of the branch as it was.
   * `expect` is the commit tubd last saw there: when GitHub has moved on
   * since, nothing is pushed, so nobody's push is overwritten (undefined:
   * replace the folder whatever is there). Returns the branch's new tip.
   */
  private async publish(name: string, src: Source, message: string, expect: string | null | undefined): Promise<string> {
    const head = await this.history.head(name);
    if (!head) throw new TubError(409, `${name} has no version to publish yet`);
    const gh = this.github();
    const remote = await this.remoteSha(src.url, src.branch);
    if (expect !== undefined && (remote ?? null) !== expect) {
      throw new TubError(409, `${src.repo} has commits on ${src.branch} that tubd has not deployed yet; deploy those first (Deploy now) so they are not overwritten`);
    }
    const parent = remote ? await this.fetchSource(name, src) : undefined;
    const tubTree = (await this.history.git(name, ['rev-parse', `${head}^{tree}`])).trim();
    let tree = tubTree;
    if (src.dir) {
      const tmp = await tempDir('tubd-publish-');
      try {
        const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
        const work = path.join(tmp, 'work');
        await mkdir(work);
        await this.history.git(name, parent ? ['read-tree', parent] : ['read-tree', '--empty'], { env, tubDir: work });
        const inDir = await this.history.git(name, ['ls-files', '-z', '--', src.dir], { env, tubDir: work });
        if (inDir) await this.history.git(name, ['update-index', '-z', '--force-remove', '--stdin'], { env, tubDir: work, input: inDir });
        await this.history.git(name, ['read-tree', `--prefix=${src.dir}/`, tubTree], { env, tubDir: work });
        tree = (await this.history.git(name, ['write-tree'], { env, tubDir: work })).trim();
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }
    if (parent && (await this.history.git(name, ['rev-parse', `${parent}^{tree}`])).trim() === tree) return parent;
    const commit = (await this.history.git(name, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], { env: gh.identity(), input: `${message}\n` })).trim();
    await this.history.git(name, ['push', '-q', '--', src.url, `${commit}:refs/heads/${src.branch}`], { env: gh.gitEnv() });
    await this.history.git(name, ['update-ref', `refs/remotes/github/${src.branch}`, commit]);
    return commit;
  }

  /** Checks the tubs that follow GitHub and are due a look. Run every few seconds; each tub is asked at most every minute. */
  async pollSources(now = Date.now()): Promise<void> {
    if (!this.cfg.github?.connected) return;
    const state = await this.state.read();
    for (const [name, rec] of Object.entries(state.tubs)) {
      const src = rec.source;
      if (!src || this.activity.has(name)) continue;
      const every = src.hook ? HOOKED_POLL_MS : POLL_MS;
      if (src.checkedAt && now - Date.parse(src.checkedAt) < every - 2_000) continue;
      await this.checkSource(name).catch((e: Error) => console.error(`${name}: ${e.message}`));
      const has = Object.values(state.tubs).some((r) => r.preview?.of === name);
      if (src.previews?.on || has) await this.syncPreviews(name).catch((e: Error) => console.error(`${name} previews: ${e.message}`));
    }
  }

  // --- alerts -----------------------------------------------------------------

  private networksCheckedAt = 0;
  /** Every 15 minutes: an alert when under a tenth of the tub network range (or under 10 networks) is left. */
  private async watchNetworks(alerts: NonNullable<StoreConfig['alerts']>): Promise<void> {
    if (Date.now() - this.networksCheckedAt < 15 * 60_000) return;
    this.networksCheckedAt = Date.now();
    const u = await this.networkUsage();
    if (!u) return;
    const low = u.free < Math.max(10, u.total / 10);
    if (low && !alerts.isOpen('networks.low')) {
      await alerts.emit('networks.low', { title: `Only ${u.free} of ${u.total} tub networks are left`, detail: `Tub networks come from ${u.range}. Set TUBD_SUBNETS to a larger private range (such as a /15), or delete tubs nothing uses.`, key: 'networks.low' });
    } else if (!low && alerts.isOpen('networks.low')) {
      await alerts.resolve('networks.low', { title: `${u.free} of ${u.total} tub networks are free again`, key: 'networks.low' });
    }
  }

  /**
   * Looks at every tub and the disk, for alerts: a service restarting,
   * unhealthy, or stopped with an error while the rest of its tub runs; and
   * the disk above the alert threshold. Run every minute. A tub tubd is busy
   * with, or that is stopped altogether, is left alone.
   */
  async watch(): Promise<void> {
    const alerts = this.cfg.alerts;
    if (!alerts) return;
    const state = await this.state.read();
    for (const [name, rec] of Object.entries(state.tubs)) {
      if (this.activity.has(name)) continue;
      let ps: Awaited<ReturnType<TubCompose['ps']>>;
      try {
        ps = await this.compose(name, this.tubDir(name), rec).ps();
      } catch {
        continue;
      }
      const running = ps.some((p) => p.state === 'running');
      for (const p of ps) {
        const key = `tub.unhealthy:${name}:${p.service}`;
        const why = p.state === 'restarting' ? 'keeps restarting' : p.health === 'unhealthy' ? 'is unhealthy' : running && p.state === 'exited' && p.exitCode !== 0 ? `stopped with exit code ${p.exitCode}${p.exitCode === 137 ? ' (killed: out of memory, or stopped by force)' : ''}` : undefined;
        if (why) {
          if (!alerts.isOpen(key)) await alerts.emit('tub.unhealthy', { tub: name, title: `${name}: ${p.service} ${why}`, detail: `Its logs: GET /v1/tubs/${name}/logs?service=${p.service}`, key });
        } else if (alerts.isOpen(key) && p.state === 'running') {
          await alerts.resolve(key, { tub: name, title: `${name}: ${p.service} is running again` });
        }
      }
    }
    try {
      const fs = await statfs(this.tubsDir);
      const used = Math.round(100 * (1 - fs.bavail / fs.blocks));
      const limit = (await alerts.get({ limit: 0 })).settings.diskPercent;
      if (used >= limit) await alerts.emit('disk.full', { title: `The disk is ${used} % full`, detail: `Tubs live in ${this.tubsDir}. Free space: delete old snapshots, prune images (POST /v1/images/prune), or move data.`, key: 'disk.full' });
      else if (alerts.isOpen('disk.full') && used < limit - 2) await alerts.resolve('disk.full', { title: `The disk is back under ${limit} % (${used} %)`, key: 'disk.full' });
    } catch {
      // statfs unsupported: no disk alerts
    }
    await this.watchNetworks(alerts).catch((e: Error) => console.error(`tub networks: ${e.message}`));
    this.watcher ??= new Watcher({
      alerts,
      tubs: async () => {
        const st = await this.state.read();
        return Promise.all(Object.entries(st.tubs).filter(([n]) => !this.activity.has(n)).map(async ([name, rec]) => ({
          name,
          createdAt: rec.createdAt,
          hasData: Snapshots.hasData(this.tubDir(name)),
          everyHours: this.snapshots.limits(name).everyHours,
          newestSnapshot: (await this.snapshots.list(name))[0]?.at,
        })));
      },
      pressed: (tub, percent, minutes) => this.metrics?.pressed(tub, percent, minutes),
      latestPressure: (tub) => this.metrics?.series(tub, '5m').memoryPercent.at(-1),
      tunnels: async () => {
        const st = await this.cfg.edge?.status();
        return [...(st?.tunnels ?? []), ...(st?.proxies ?? []).filter((p) => p.connector !== undefined)].map((t) => ({ domain: t.domain, connector: t.connector, status: 'status' in t ? t.status : undefined }));
      },
      shares: () => this.sharesList(),
      expiries: async () => {
        const out: { key: string; what: string; expiresAt: string; fix: string }[] = [];
        for (const k of this.cfg.agents?.list() ?? []) {
          if (k.expiresAt) out.push({ key: `agent:${k.id}`, what: `${k.name}'s agent key`, expiresAt: k.expiresAt, fix: `Give it more time (PUT /v1/agents/${k.id}/expiry), or let it sign in again when it stops working.` });
        }
        const gh = this.cfg.github?.status();
        if (gh?.expiresAt) out.push({ key: 'github', what: `The GitHub token (${gh.login ?? 'GitHub'})`, expiresAt: gh.expiresAt, fix: 'Make a new token on GitHub and connect it in Settings > GitHub; tubs that follow GitHub stop updating when it expires.' });
        return out;
      },
      diskUsed: async () => {
        const fs = await statfs(this.tubsDir).catch(() => undefined);
        return fs && fs.blocks > 0 ? 100 * (1 - fs.bavail / fs.blocks) : undefined;
      },
      prune: () => this.pruneImages(),
    });
    await this.watcher.tick();
  }

  /**
   * Listens to Docker for containers killed for running out of memory, and
   * alerts (tub.oom) for this instance's tubs. Started once; docker events
   * starts again if it stops.
   */
  startEvents(): void {
    if (this.events || !this.cfg.alerts || this.eventsStopped) return;
    const child = spawn('docker', ['events', '--filter', 'type=container', '--filter', 'event=oom', '--format', '{{json .}}'], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.events = child;
    child.on('error', () => undefined);
    createInterface({ input: child.stdout! }).on('line', (line) => void this.oom(line).catch((e: Error) => console.error(`oom: ${e.message}`)));
    child.on('close', () => {
      this.events = undefined;
      setTimeout(() => this.startEvents(), 10_000).unref();
    });
  }

  /** Stops listening (tests; tubd listens until it exits). */
  stopEvents(): void {
    this.eventsStopped = true;
    this.events?.kill();
  }

  /** One oom event from docker events. */
  async oom(line: string): Promise<void> {
    const ev = JSON.parse(line) as { Actor?: { Attributes?: Record<string, string> } };
    const a = ev.Actor?.Attributes ?? {};
    const project = a['com.docker.compose.project'] ?? '';
    if (!project.startsWith(PROJECT_PREFIX)) return;
    const tub = project.slice(PROJECT_PREFIX.length);
    const rec = (await this.state.read()).tubs[tub];
    if (!rec) return;
    const service = a['com.docker.compose.service'] ?? a.name ?? 'a container';
    const cap = rec.limits?.mode === 'capped' && rec.limits.memory ? ` Its limit is ${Math.round(rec.limits.memory / 1024 ** 2)} MiB for the whole tub.` : '';
    await this.cfg.alerts?.emit('tub.oom', {
      tub, key: `tub.oom:${tub}:${service}`,
      title: `${tub}: ${service} ran out of memory and was killed`,
      detail: `${cap ? cap.trim() + ' ' : ''}Its memory over time: GET /v1/tubs/${tub}/metrics?range=1h. Give it more (PUT /v1/tubs/${tub}/limits) or find what grows.`,
    });
  }

  // --- templates ---------------------------------------------------------------

  /** The template catalogue, filtered by words. */
  templateList(q = ''): ReturnType<Templates['list']> {
    if (!this.cfg.templates) throw new TubError(501, 'this tubd has no templates');
    return this.cfg.templates.list(q);
  }

  /** One template with its files. */
  template(slug: string): ReturnType<Templates['get']> {
    if (!this.cfg.templates) throw new TubError(501, 'this tubd has no templates');
    return this.cfg.templates.get(slug);
  }

  /**
   * Deploys an app template as a new tub: its files, .env with fresh secrets
   * and the values given. The template is marked tested once the tub comes
   * up healthy; `wait` waits for that and says how it went.
   */
  async deployTemplate(slug: string, opts: { name?: string; env?: Record<string, string>; by?: string; wait?: boolean } = {}): Promise<DeployResult & { template: string; health?: HealthWait }> {
    const templates = this.cfg.templates;
    if (!templates) throw new TubError(501, 'this tubd has no templates');
    const t = await templates.get(slug);
    let name = opts.name ?? slug.slice(0, 32).replace(/-+$/, '');
    if (name.length < 3) name = `${name}-app`;
    if (!TUB_NAME.test(name)) throw new TubError(400, `tub names must match ${TUB_NAME}: give one with name`);
    const result = await this.busy(name, 'deploying', async () => {
      if ((await this.state.read()).tubs[name]) throw new TubError(409, `a tub named ${name} already exists: give another name`);
      const staging = this.stagingDir(name);
      await mkdir(staging, { recursive: true });
      try {
        await templates.write(slug, staging, name, opts.env ?? {});
        return await this.deployStaged(name, staging, { message: `Deployed the ${t.title} template${t.tested ? '' : ' (untested)'}`, by: opts.by });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
    const check = this.waitHealthy(name, { timeoutMs: 300_000 }).then(async (h) => {
      if (h.state === 'healthy') await templates.markTested(slug, name);
      return h;
    });
    if (!opts.wait) {
      void check.catch(() => undefined);
      return { ...result, template: slug };
    }
    return { ...result, template: slug, health: await check };
  }

  // --- pull-request previews -------------------------------------------------

  /** A tub's preview settings, its previews and the pull requests that would not deploy. */
  async previews(name: string): Promise<{ settings: PreviewSettings; previews: (PreviewOf & { name: string; port?: number; localUrl?: string; publicUrl?: string })[]; failed: Record<string, { sha: string; error: string; at: string }> }> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    return {
      settings: src?.previews ?? { on: false },
      previews: Object.entries(state.tubs)
        .filter(([, r]) => r.preview?.of === name)
        .map(([n, r]) => ({ name: n, ...r.preview!, ...(r.port ? { port: r.port, localUrl: this.url(r.port) } : {}), ...(r.domain ? { publicUrl: `https://${r.domain}` } : {}) }))
        .sort((a, b) => b.pr - a.pr),
      failed: src?.previewFailed ?? {},
    };
  }

  /** Turns previews on or off for a tub that follows GitHub, or changes how they work. Off removes them on the next sync. */
  async setPreviews(name: string, want: PreviewInput): Promise<PreviewSettings> {
    const settings = await this.exclusive(async () => {
      const state = await this.known(name);
      const src = state.tubs[name].source;
      if (!src) throw new TubError(409, `${name} does not follow a GitHub repository: connect one first`);
      if (state.tubs[name].preview) throw new TubError(409, `${name} is itself a preview`);
      src.previews = checkPreviewSettings(want, src.previews);
      await this.state.write(state);
      // Hooks from before previews report pushes only.
      if (src.previews.on && src.hook) await this.github().updateHook(src.repo, src.hook.id).catch((e: Error) => console.error(`${name}: webhook not told about pull requests: ${e.message}`));
      return src.previews;
    });
    return settings;
  }

  /**
   * Brings the tub's previews in line with its open pull requests: a new or
   * updated pull request is deployed, a closed one (or one previews no
   * longer cover) is removed. A commit that failed is not tried again.
   */
  async syncPreviews(name: string, opts: { force?: boolean; by?: string } = {}): Promise<{ deployed: string[]; removed: string[]; failed: Record<string, string> }> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    if (!src) throw new TubError(409, `${name} does not follow a GitHub repository`);
    const settings = src.previews;
    const mine = Object.entries(state.tubs).filter(([, r]) => r.preview?.of === name);
    const open = settings?.on || mine.length ? await this.github().pulls(src.repo, src.branch) : [];
    const pulls = settings?.on ? wanted(open, settings) : [];
    // Previews deployed by hand stay while their pull request is open.
    for (const [, r] of mine) {
      const p = r.preview?.manual ? open.find((x) => x.number === r.preview!.pr) : undefined;
      if (p && !pulls.includes(p)) pulls.push(p);
    }
    const keep = new Map(pulls.map((p) => [previewName(name, p.number), p]));
    const out = { deployed: [] as string[], removed: [] as string[], failed: {} as Record<string, string> };
    for (const [n, r] of Object.entries(state.tubs)) {
      if (r.preview?.of !== name || keep.has(n)) continue;
      await this.removeOne(n).then(
        () => out.removed.push(n),
        (e: Error) => (out.failed[n] = e.message),
      );
    }
    for (const [n, p] of keep) {
      const rec = state.tubs[n];
      if (rec && !rec.preview) {
        out.failed[n] = `a tub named ${n} already exists and is not a preview`;
        continue;
      }
      const failed = src.previewFailed?.[String(p.number)];
      if (!opts.force && (rec?.preview?.sha === p.sha || failed?.sha === p.sha)) continue;
      try {
        await this.deployPreview(name, p, opts.by);
        out.deployed.push(n);
      } catch (err) {
        out.failed[n] = (err as Error).message;
      }
    }
    // Failures of pull requests that are gone are forgotten.
    const now = await this.state.read();
    const s2 = now.tubs[name]?.source;
    if (s2?.previewFailed) {
      for (const k of Object.keys(s2.previewFailed)) if (!open.some((p) => String(p.number) === k)) delete s2.previewFailed[k];
      if (!Object.keys(s2.previewFailed).length) delete s2.previewFailed;
      await this.state.write(now);
    }
    return out;
  }

  /**
   * Deploys one pull request's preview now, whatever the settings say (an
   * agent can preview a fork's pull request it has read). A new preview gets
   * an address beside the tub's and runs the seed command.
   */
  async previewPull(name: string, pr: number, by?: string): Promise<{ name: string; deploy: DeployResult; seeded?: PreviewOf['seeded']; address?: string; warnings: string[] }> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    if (!src) throw new TubError(409, `${name} does not follow a GitHub repository`);
    const pull = (await this.github().pulls(src.repo, src.branch)).find((p) => p.number === pr);
    if (!pull) throw new TubError(404, `${src.repo} has no open pull request #${pr} into ${src.branch}`);
    return this.deployPreview(name, pull, by, true);
  }

  private async deployPreview(parent: string, pull: Pull, by?: string, manual?: boolean): Promise<{ name: string; deploy: DeployResult; seeded?: PreviewOf['seeded']; address?: string; warnings: string[] }> {
    const n = previewName(parent, pull.number);
    const warnings: string[] = [];
    let sha: string | undefined;
    let deploy: DeployResult;
    try {
      deploy = await this.busy(n, 'deploying', async () => {
        const state = await this.state.read();
        const src = state.tubs[parent]?.source;
        if (!src) throw new TubError(409, `${parent} no longer follows GitHub`);
        const other = state.tubs[n];
        if (other && other.preview?.of !== parent) throw new TubError(409, `a tub named ${n} already exists and is not ${parent}'s preview`);
        await this.history.ensure(n);
        const ref = `refs/remotes/github/pr-${pull.number}`;
        await this.history.git(n, ['fetch', '-q', '--depth=1', '--no-tags', '--', src.url, `+refs/pull/${pull.number}/head:${ref}`], { env: this.github().gitEnv() });
        sha = (await this.history.git(n, ['rev-parse', `${ref}^{commit}`])).trim();
        const tree = `${sha}:${src.dir}`;
        if ((await this.history.git(n, ['cat-file', '-t', tree]).catch(() => '')).trim() !== 'tree') throw new TubError(422, `pull request #${pull.number} has no folder ${src.dir || '/'}`);
        const staging = this.stagingDir(n);
        await mkdir(staging, { recursive: true });
        try {
          await this.history.extract(n, tree, staging);
          return await this.deployStaged(n, staging, {
            message: `Preview of #${pull.number}: ${pull.title} (${sha.slice(0, 7)})`,
            by: by ?? 'github',
            github: `${src.repo}@${sha}`,
            snapshot: false,
            ...(src.build ? { build: src.build } : {}),
            preview: { of: parent, pr: pull.number, sha, title: pull.title, url: pull.url, author: pull.author, branch: pull.branch, ...(manual || other?.preview?.manual ? { manual: true } : {}) },
          });
        } finally {
          await rm(staging, { recursive: true, force: true });
        }
      });
    } catch (err) {
      const state = await this.state.read();
      const src = state.tubs[parent]?.source;
      if (src) {
        src.previewFailed = { ...src.previewFailed, [String(pull.number)]: { sha: sha ?? pull.sha, error: (err as Error).message.slice(0, 1000), at: new Date().toISOString() } };
        await this.state.write(state);
      }
      throw err;
    }
    {
      const state = await this.state.read();
      const f = state.tubs[parent]?.source?.previewFailed;
      if (f?.[String(pull.number)]) {
        delete f[String(pull.number)];
        await this.state.write(state);
      }
    }
    const state = await this.state.read();
    const settings = state.tubs[parent]?.source?.previews;
    const parentHost = state.tubs[parent]?.domain;
    let address: string | undefined;
    if (deploy.created && settings?.address !== false && parentHost && this.cfg.edge?.enabled) {
      const { label, domain } = previewLabel(parentHost, pull.number);
      try {
        address = (await this.setDomain(n, label, domain || undefined)).domain;
      } catch (err) {
        warnings.push(`no public address: ${(err as Error).message}`);
      }
    }
    let seeded: PreviewOf['seeded'];
    const seed = settings?.seed;
    if (deploy.created && seed) {
      try {
        const r = await this.exec(n, seed.service, seed.command, { timeoutMs: (seed.timeout ?? 300) * 1000 });
        const output = `${r.stdout}${r.stderr}`.slice(-4000);
        seeded = { ok: r.exitCode === 0 && !r.timedOut, at: new Date().toISOString(), ...(output ? { output } : {}) };
      } catch (err) {
        seeded = { ok: false, at: new Date().toISOString(), output: (err as Error).message };
      }
      if (!seeded.ok) warnings.push(`the seed command failed: ${seeded.output ?? ''}`.trim());
      const st = await this.state.read();
      const rec = st.tubs[n];
      if (rec?.preview) {
        rec.preview.seeded = seeded;
        await this.state.write(st);
      }
    }
    return { name: n, deploy, ...(seeded ? { seeded } : {}), ...(address ? { address } : {}), warnings };
  }

  /** GitHub reported a pull request opening, changing or closing: syncs the previews of the tubs that follow its base branch. */
  async githubPull(repo: string, base: string): Promise<string[]> {
    const state = await this.state.read();
    const names = Object.entries(state.tubs)
      .filter(([n, r]) => r.source && r.source.repo.toLowerCase() === repo.toLowerCase() && r.source.branch === base && (r.source.previews?.on || Object.values(state.tubs).some((x) => x.preview?.of === n)))
      .map(([n]) => n);
    for (const n of names) void this.syncPreviews(n).catch((e: Error) => console.error(`${n} previews: ${e.message}`));
    return names;
  }

  /** GitHub reported a push: checks the tubs that follow that branch at once. */
  async githubPushed(repo: string, branch: string): Promise<string[]> {
    const state = await this.state.read();
    const names = Object.entries(state.tubs)
      .filter(([, r]) => r.source && r.source.repo.toLowerCase() === repo.toLowerCase() && r.source.branch === branch)
      .map(([n]) => n);
    for (const n of names) void this.checkSource(n).catch((e: Error) => console.error(`${n}: ${e.message}`));
    return names;
  }

  /** The webhook address, when the dashboard is on the internet for GitHub to reach. */
  private hookUrl(): string | undefined {
    const edge = this.cfg.edge;
    return edge?.enabled && edge.dashboardHost ? `https://${edge.dashboardHost}${GITHUB_HOOK_PATH}` : undefined;
  }

  /** Adds, moves or removes the tub's webhook to match the dashboard's public address. One per repository, shared by its tubs. */
  private async syncHook(name: string): Promise<void> {
    const gh = this.cfg.github;
    if (!gh?.connected) return;
    const state = await this.state.read();
    const src = state.tubs[name]?.source;
    if (!src) return;
    const want = this.hookUrl();
    if (src.hook && src.hook.url !== want) {
      await this.dropHook(src, state, name);
      delete src.hook;
    }
    if (want && !src.hook) {
      const shared = Object.values(state.tubs).find((r) => r.source?.hook?.url === want && r.source.repo.toLowerCase() === src.repo.toLowerCase())?.source?.hook;
      try {
        src.hook = shared ?? { id: await gh.addHook(src.repo, want), url: want };
      } catch (err) {
        console.error(`${name}: no webhook on ${src.repo}, so tubd asks every minute instead: ${(err as Error).message}`);
      }
    }
    await this.state.write(state);
  }

  /** Deletes a webhook on GitHub unless another tub (other than `except`) still uses it. */
  private async dropHook(src: Source, state: InstanceState, except?: string): Promise<void> {
    const hook = src.hook;
    if (!hook || !this.cfg.github?.connected) return;
    const users = Object.entries(state.tubs).filter(([n, r]) => n !== except && r.source !== src && r.source?.hook?.id === hook.id);
    if (users.length) return;
    await this.cfg.github.removeHook(src.repo, hook.id).catch((e: Error) => console.error(`webhook ${hook.id} on ${src.repo} not removed: ${e.message}`));
  }

  /** Brings every tub's webhook in line with the dashboard's public address. Run after the tunnel changes, and at start. */
  syncHooks(): Promise<void> {
    return this.exclusive(async () => {
      const state = await this.state.read();
      for (const [name, rec] of Object.entries(state.tubs)) {
        if (rec.source) await this.syncHook(name).catch((e: Error) => console.error(`${name}: webhook: ${e.message}`));
      }
    });
  }

  /**
   * Export a tub to a zip under .tubd/exports. The caller deletes it when done.
   * A template is the code only: no data, secrets or deployment.yaml, so it
   * can be shared and deployed as a fresh tub; nothing is paused for it.
   */
  export(name: string, opts: { offline?: boolean; passphrase?: string; template?: boolean } = {}): Promise<string> {
    return this.busy(name, 'exporting', async () => {
      const state = await this.known(name);
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      const compose = this.compose(name, dir, state.tubs[name]);
      const template = opts.template === true;
      const hasExport = !template && 'export' in (await compose.config(['tub-export'])).services;

      const running = new Set((await compose.ps()).filter((s) => s.state === 'running').map((s) => s.service));
      const paused = meta.export.quiesce.filter((s) => running.has(s));
      const extras = await tempDir('tubd-export-');
      try {
        if (hasExport) {
          if (paused.length) await compose.stop(paused);
          await mkdir(path.join(dir, 'restore'), { recursive: true });
          await compose.runOnce('tub-export', 'export');
        }
        await mkdir(path.join(extras, 'images'));
        await saveImages(name, dir, meta, path.join(extras, 'images'), opts.offline ?? false, compose);
        await writeFile(
          path.join(extras, RUN_GUIDE),
          runGuide(meta, { encrypted: !!opts.passphrase, offline: !!opts.offline, hasExport, template }),
        );
        const exportsDir = path.join(this.stateDir, 'exports');
        await mkdir(exportsDir, { recursive: true });
        const out = path.join(exportsDir, `${name}-${Date.now()}${template ? '-template' : ''}.tub.zip`);
        const exclude = template ? [...new Set([...meta.export.exclude, ...TEMPLATE_LEAVES_OUT])] : [...meta.export.exclude, 'data/lost+found'];
        await writeTubZip({ tubDir: dir, out, exclude, extrasDir: extras, passphrase: opts.passphrase });
        return out;
      } finally {
        if (paused.length) await compose.start(paused);
        await rm(extras, { recursive: true, force: true });
      }
    });
  }

  start(name: string): Promise<void> {
    return this.busy(name, 'starting', async () => {
      const state = await this.known(name);
      const dir = this.tubDir(name);
      // Brings deployment.yaml (and the override) up to date first: the tub may have moved while it was stopped.
      const meta = await readMeta(dir).catch(() => undefined);
      if (meta) await this.writeOverride(name, dir, meta, state.tubs[name]!).catch((e: Error) => console.error(`${name}: override not rewritten: ${e.message}`));
      await this.compose(name, dir, state.tubs[name]).up();
      await this.reapplyLimits(name, state.tubs[name]!);
    });
  }

  stop(name: string): Promise<void> {
    return this.busy(name, 'stopping', async () => {
      const state = await this.known(name);
      await this.compose(name, this.tubDir(name), state.tubs[name]).stop();
    });
  }

  async logs(name: string, service: string | undefined, tail: number): Promise<string> {
    const state = await this.known(name);
    return this.compose(name, this.tubDir(name), state.tubs[name]).logs(service, tail);
  }

  /** The tub's logs as they are printed, from the last `tail` lines on, until stop() (or the tub's containers go). */
  async followLogs(name: string, service: string | undefined, tail: number): Promise<{ stream: NodeJS.ReadableStream; stop: () => void }> {
    const state = await this.known(name);
    if (service && !(await this.compose(name, this.tubDir(name), state.tubs[name]).ps().catch(() => [])).some((s) => s.service === service)) throw new TubError(404, `${name} has no service named ${service}`);
    const child = this.compose(name, this.tubDir(name), state.tubs[name]).followLogs(service, tail);
    return { stream: child.stdout!, stop: () => child.kill('SIGTERM') };
  }

  /**
   * Pauses a running tub (every process frozen with its memory: `docker
   * pause`) or resumes a paused one, which carries on at once. A paused tub
   * keeps its port and addresses but answers nothing until it resumes.
   */
  power(name: string, want: 'paused' | 'running'): Promise<TubInfo> {
    return this.busy(name, want === 'paused' ? 'pausing' : 'resuming', async () => {
      const state = await this.known(name);
      const compose = this.compose(name, this.tubDir(name), state.tubs[name]);
      const services = await compose.ps().catch(() => []);
      if (want === 'paused') {
        if (!services.some((s) => s.state === 'running')) throw new TubError(409, services.some((s) => s.state === 'paused') ? `${name} is paused already` : `${name} is not running: there is nothing to pause`);
        await compose.pause();
      } else {
        if (!services.some((s) => s.state === 'paused')) throw new TubError(409, `${name} is not paused`);
        await compose.unpause();
      }
      return this.info(name, state);
    });
  }

  /**
   * Waits until the tub is up or has failed, for deploy --wait. Up: every
   * service running (and healthy, where it has a health check) or a one-shot
   * that finished with 0, and staying so for `settle` ms. Failed: a service
   * unhealthy, restarting, restarted during the wait, or exited with an error.
   * The failed service's last lines come with the answer.
   */
  async waitHealthy(name: string, o: { timeoutMs?: number; settleMs?: number; everyMs?: number } = {}): Promise<HealthWait> {
    const state = await this.known(name);
    const compose = this.compose(name, this.tubDir(name), state.tubs[name]);
    const began = Date.now();
    const timeout = Math.max(1000, Math.min(o.timeoutMs ?? 300_000, 30 * 60_000));
    const settle = o.settleMs ?? 5000;
    const restarts = async () => {
      const ids = (await Promise.all((await compose.ps().catch(() => [])).filter((s) => s.service !== MESH_SERVICE).map(async (s) => [s.service, await compose.containerId(s.service)] as const))).filter((x): x is readonly [string, string] => !!x[1]);
      if (!ids.length) return new Map<string, number>();
      const out = await run('docker', ['inspect', '-f', '{{.RestartCount}}', ...ids.map((x) => x[1])]).catch(() => '');
      return new Map(out.trim().split('\n').map((n, i) => [ids[i]![0], Number(n) || 0] as const));
    };
    const first = await restarts();
    let okSince: number | undefined;
    for (;;) {
      // A deploy or start still under way: wait for it to finish first.
      const busyWith = this.activity.get(name);
      const services = (await compose.ps().catch(() => [])).filter((s) => s.service !== MESH_SERVICE);
      const now = await restarts();
      const failed = busyWith ? undefined : services.find((s) =>
        s.health === 'unhealthy' || s.state === 'restarting' || (s.state === 'exited' && s.exitCode !== 0) || (now.get(s.service) ?? 0) > (first.get(s.service) ?? 0));
      const view = services.map((s) => ({ service: s.service, state: s.state, health: s.health, exitCode: s.exitCode }));
      if (failed) {
        const why = failed.health === 'unhealthy' ? 'fails its health check' : failed.state === 'restarting' || (now.get(failed.service) ?? 0) > (first.get(failed.service) ?? 0) ? 'keeps restarting' : `exited with code ${failed.exitCode}`;
        const logs = await compose.logs(failed.service, 30).catch(() => '');
        return { state: 'failed', service: failed.service, reason: `${failed.service} ${why}`, services: view, logs, ms: Date.now() - began };
      }
      const ok = !busyWith && services.length > 0 && services.every((s) => (s.state === 'running' && s.health !== 'starting' && s.health !== 'unhealthy') || (s.state === 'exited' && s.exitCode === 0)) && services.some((s) => s.state === 'running');
      if (ok) {
        okSince ??= Date.now();
        if (Date.now() - okSince >= settle) return { state: 'healthy', services: view, ms: Date.now() - began };
      } else {
        okSince = undefined;
      }
      if (Date.now() - began > timeout) {
        const waiting = services.filter((s) => s.state !== 'running' || s.health === 'starting').map((s) => s.service);
        return { state: 'timeout', reason: busyWith ? `still ${busyWith}` : services.length ? `still waiting for ${waiting.join(', ') || 'it to settle'}` : 'no services are running', services: view, ms: Date.now() - began };
      }
      await new Promise((r) => setTimeout(r, o.everyMs ?? 1000));
    }
  }

  /**
   * The machine and each tub: CPU, memory and disk. The machine's figures
   * are the host's (tubd reads /proc and the tubs folder's filesystem); each
   * tub's are the sum over its containers (`docker stats`) and its folder's
   * size on disk.
   */
  async stats(only?: string): Promise<Stats> {
    const state = await this.state.read();
    if (only && !state.tubs[only]) throw new TubError(404, `no tub named ${only}`);
    const names = only ? [only] : Object.keys(state.tubs).sort();
    const [machine, perContainer] = await Promise.all([machineStats(this.tubsDir), containerStats()]);
    const tubs: TubStats[] = [];
    for (const n of names) {
      const mine = perContainer.filter((c) => c.project === `${PROJECT_PREFIX}${n}`);
      tubs.push({
        name: n,
        containers: mine.length,
        cpuPercent: round(mine.reduce((x, c) => x + c.cpu, 0)),
        memoryBytes: mine.reduce((x, c) => x + c.mem, 0),
        diskBytes: await this.sized(`tub:${n}`, () => folderBytes(this.tubDir(n))),
      });
    }
    const h = this.metrics?.series(null, '2h');
    const history: MachineHistory | undefined = h && { at: h.at, cpuPercent: h.cpuPercent, memoryPercent: h.memoryPercent.map((m) => m ?? 0) };
    return only ? { machine, tubs } : { machine, ...(history ? { history } : {}), tubs, docker: await this.sized('docker', dockerDisk) };
  }

  /** Usage over a range: the machine's with no tub, else the tub's. */
  async usage(name: string | null, range = '1h'): Promise<Series> {
    if (name && !(await this.state.read()).tubs[name]) throw new TubError(404, `no tub named ${name}`);
    if (!isRange(range)) throw new TubError(400, `range is one of ${Object.keys(RANGES).join(', ')}`);
    if (!this.metrics) throw new TubError(503, 'usage history is not available yet');
    return this.metrics.series(name, range);
  }

  /** A size worked out at most once a minute; a failed one is tried again next time. */
  private sized<T>(key: string, work: () => Promise<T>): Promise<T> {
    const hit = this.sizes.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.bytes as Promise<T>;
    const bytes = work();
    this.sizes.set(key, { at: Date.now(), bytes: bytes as Promise<never> });
    bytes.catch(() => this.sizes.delete(key));
    return bytes;
  }

  /**
   * Images tubd can clean up: old builds of this instance's tubs that no tag
   * points to any more (each deploy that rebuilds leaves one), and images it
   * built for tubs that are gone. Never a pulled image, an image a container
   * uses, or another instance's (they carry another prefix).
   */
  async images(): Promise<ImageCleanup> {
    const state = await this.state.read();
    const out: ImageCleanup['images'] = [];
    const ids = (await run('docker', ['images', '-q', '--no-trunc', '--filter', 'dangling=true']).catch(() => '')).trim().split('\n').filter(Boolean);
    const used = new Set((await run('docker', ['ps', '-a', '--format', '{{.ImageID}}', '--no-trunc']).catch(() => '')).trim().split('\n').filter(Boolean));
    const inspect = async (list: string[]) =>
      list.length ? (JSON.parse(await run('docker', ['image', 'inspect', ...list]).catch(() => '[]')) as { Id: string; RepoTags?: string[]; Size: number; Created: string; Config?: { Labels?: Record<string, string> | null } }[]) : [];
    for (const img of await inspect(ids)) {
      const project = img.Config?.Labels?.['com.docker.compose.project'] ?? '';
      if (!project.startsWith(PROJECT_PREFIX) || used.has(img.Id)) continue;
      out.push({ id: img.Id.replace(/^sha256:/, '').slice(0, 12), bytes: img.Size, created: img.Created, why: `an old build of ${project.slice(PROJECT_PREFIX.length)}` });
    }
    const tagged = (await run('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', `reference=${PROJECT_PREFIX}*`]).catch(() => '')).trim().split('\n').filter(Boolean);
    const orphans = tagged.filter((ref) => {
      const repo = ref.replace(/:[^:/]*$/, '');
      return !Object.keys(state.tubs).some((t) => repo.startsWith(`${PROJECT_PREFIX}${t}-`));
    });
    for (const img of await inspect(orphans)) {
      if (used.has(img.Id)) continue;
      out.push({ id: img.Id.replace(/^sha256:/, '').slice(0, 12), tags: img.RepoTags, bytes: img.Size, created: img.Created, why: 'built for a tub that no longer exists' });
    }
    return { images: out, bytes: out.reduce((x, i) => x + i.bytes, 0) };
  }

  /** Removes what images() lists. */
  pruneImages(): Promise<{ removed: string[]; bytes: number; failed: { id: string; error: string }[] }> {
    return this.exclusive(async () => {
      const { images } = await this.images();
      // What Docker keeps on disk is about to change: the next stats measure it again.
      this.sizes.delete('docker');
      const removed: string[] = [];
      const failed: { id: string; error: string }[] = [];
      let bytes = 0;
      for (const img of images) {
        try {
          await run('docker', ['image', 'rm', ...(img.tags?.length ? img.tags : [img.id])]);
          removed.push(img.tags?.[0] ?? img.id);
          bytes += img.bytes;
        } catch (err) {
          failed.push({ id: img.tags?.[0] ?? img.id, error: (err as Error).message.split('\n').pop() ?? 'refused' });
        }
      }
      return { removed, bytes, failed };
    });
  }

  /** Stops the tub and deletes its folder and data. Not reversible. */
  async remove(name: string, opts: { system?: boolean } = {}): Promise<void> {
    const sys = (await this.state.read()).tubs[name]?.system;
    if (sys && !opts.system) {
      throw new TubError(409, sys.kind === 'store'
        ? `${name} holds ${sys.project}'s shared files: shares delete ${sys.project} deletes it, once no part uses them`
        : `${name} is how ${sys.project}'s parts here reach its shared files: shares delete ${sys.project} removes it, once no part here uses them`);
    }
    const previews = Object.entries((await this.state.read()).tubs).filter(([, r]) => r.preview?.of === name).map(([n]) => n);
    await this.removeOne(name);
    // A tub's pull-request previews go with it.
    for (const p of previews) await this.removeOne(p).catch((e: Error) => console.error(`${p}: not removed with ${name}: ${e.message}`));
  }

  private removeOne(name: string): Promise<void> {
    return this.busy(name, 'deleting', () => this.removeOneNow(name));
  }

  /** removeOne, under the lock its caller already holds. */
  private async removeOneNow(name: string): Promise<void> {
    const state = await this.known(name);
    if (hostnamesOf(state.tubs[name]).length) {
      // Take the addresses down first, so they never point at nothing.
      await this.unpublish(name, state);
      await this.state.write(state);
    }
    await this.compose(name, this.tubDir(name), state.tubs[name]).down({ volumes: true }).catch(() => undefined);
    if (state.tubs[name].limits) await this.cfg.cgroups?.revert(sliceName(PROJECT_PREFIX, name));
    const meshed = state.tubs[name].mesh;
    if (meshed) await this.leaveMesh(name, meshed).catch((e: Error) => console.error(`could not take ${name} off the mesh: ${e.message}`));
    const auth = state.tubs[name].auth;
    if (auth) await this.cfg.providers?.release(auth.provider, name, auth.client).catch((e: Error) => console.error(`could not delete ${name}'s ${auth.provider} client: ${e.message}`));
    if (state.tubs[name].shebang) await this.cfg.shebang?.release(name).catch((e: Error) => console.error(`could not delete ${name}'s shebang services app: ${e.message}`));
    const built = await buildServicesOf(this.tubDir(name)).catch(() => []);
    for (const svc of built) {
      const repo = builtImageName(name, svc);
      const tags = (await run('docker', ['image', 'ls', '--format', '{{.Tag}}', repo]).catch(() => '')).split('\n').map((t) => t.trim()).filter((t) => t.startsWith('tree-'));
      for (const t of tags) await run('docker', ['image', 'rm', `${repo}:${t}`]).catch(() => undefined);
      await run('docker', ['image', 'rm', repo]).catch(() => undefined);
    }
    const src = state.tubs[name].source;
    const disk = state.tubs[name].disk;
    if (disk) await this.cfg.disks?.remove(disk, path.join(this.tubDir(name), 'data')).catch((e: Error) => console.error(`${name}: its disk was not removed: ${e.message}`));
    await rm(this.tubDir(name), { recursive: true, force: true });
    await rm(this.overrideFile(name), { force: true });
    delete state.tubs[name];
    await this.state.write(state);
    if (src?.hook) await this.dropHook(src, state);
    await this.history.remove(name);
    this.metrics?.forget(name);
    await this.snapshots.removeAll(name);
    await this.deploys.remove(name).catch(() => undefined);
    await this.taskRuns.remove(name).catch(() => undefined);
    await this.organizer.forget(name);
  }
  /**
   * Gives the tub a public address, https://<label>.<domain>, through the
   * instance's tunnel. The label defaults to the tub's name. Setting a new
   * label moves the address; the old record is deleted.
   */
  setDomain(name: string, label?: string, domain?: string): Promise<TubInfo> {
    return this.busy(name, 'publishing', async () => {
      const state = await this.known(name);
      const edge = this.requireEdge();
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      if (!meta.public) throw new TubError(400, 'this tub has no public service (public in tub.yaml)');
      const hostname = edge.hostname(label || name, domain);
      const rec = state.tubs[name];
      const prev = rec.domain;
      if (prev === hostname) return this.info(name, state);
      this.checkUnclaimed(state, name, hostname);
      await edge.checkFree(name, hostname);

      rec.domain = hostname;
      const prevAuth = rec.auth;
      try {
        await this.syncAuth(name, dir, meta, rec);
        await this.writeOverride(name, dir, meta, rec);
        await this.compose(name, dir, rec).up();
        await edge.setRoutes(await this.routes(state));
        await edge.addRecord(name, hostname);
      } catch (err) {
        // Put the tub back the way it was; a failure here leaves at worst an
        // unused route, which the next change rewrites.
        if (prev) rec.domain = prev;
        else delete rec.domain;
        await this.syncAuth(name, dir, meta, rec).catch(() => undefined);
        if (!rec.auth && prevAuth) rec.auth = prevAuth;
        await this.writeOverride(name, dir, meta, rec).catch(() => undefined);
        await this.compose(name, dir, rec).up().catch(() => undefined);
        await edge.setRoutes(await this.routes(state)).catch(() => undefined);
        throw err;
      }
      await this.state.write(state);
      if (prev) await edge.removeRecord(name, prev).catch((e: Error) => console.error(`could not delete the record for ${prev}: ${e.message}`));
      return this.info(name, state);
    });
  }

  /** Takes the tub's public address down. It stays reachable on the LAN. */
  clearDomain(name: string): Promise<TubInfo> {
    return this.busy(name, 'unpublishing', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      if (!hostnamesOf(rec).length) return this.info(name, state);
      await this.unpublish(name, state);
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      await this.syncAuth(name, dir, meta, rec).catch((e: Error) => console.error(`${name}: sign-in callbacks not updated: ${e.message}`));
      await this.state.write(state);
      await this.writeOverride(name, dir, meta, rec);
      await this.compose(name, dir, rec).up();
      return this.info(name, state);
    });
  }

  /** Deletes the records of every address, then the routes. Updates `state` in memory only. */
  private async unpublish(name: string, state: InstanceState): Promise<void> {
    const rec = state.tubs[name];
    const hosts = hostnamesOf(rec);
    if (!hosts.length) return;
    const edge = this.cfg.edge;
    if (edge?.enabled) for (const h of hosts) await edge.removeRecord(name, h); // else the tunnel is already gone
    delete rec.domain;
    delete rec.addresses;
    delete rec.paused;
    if (edge?.enabled) await edge.setRoutes(await this.routes(state));
  }

  /** Refuses a hostname another tub has, or this tub already has as another address. */
  private checkUnclaimed(state: InstanceState, name: string, hostname: string): void {
    for (const [n, r] of Object.entries(state.tubs)) {
      if (!hostnamesOf(r).includes(hostname)) continue;
      throw new TubError(409, n === name ? `${hostname} is already an address of ${name}` : `${hostname} belongs to tub ${n}`);
    }
  }

  /**
   * Gives one of the tub's public services one more public address,
   * https://<label>.<domain>. `service` defaults to the main public service;
   * its first address becomes the tub's main address (TUB_PUBLIC_URL). Each
   * other public service sees its first address as TUB_PUBLIC_URL_<SERVICE>,
   * and TUB_PUBLIC_URLS lists them all.
   */
  async addAddress(name: string, label: string, service?: string, domain?: string): Promise<TubInfo> {
    const meta0 = await readMeta(this.tubDir(name));
    const main = meta0.public?.service;
    if (!main) throw new TubError(400, 'this tub has no public service (public in tub.yaml)');
    const svc = service || main;
    if (!meta0.publics.some((p) => p.service === svc)) {
      throw new TubError(400, `${svc} is not a public service of ${name} (public in tub.yaml lists ${meta0.publics.map((p) => p.service).join(', ')})`);
    }
    if (svc === main && !(await this.known(name)).tubs[name].domain) return this.setDomain(name, label, domain);
    return this.busy(name, 'publishing', async () => {
      const state = await this.known(name);
      const edge = this.requireEdge();
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      const hostname = edge.hostname(label, domain);
      this.checkUnclaimed(state, name, hostname);
      await edge.checkFree(name, hostname);
      const rec = state.tubs[name];
      const before = rec.addresses;
      const added: Address = svc === main ? { host: hostname } : { host: hostname, service: svc };
      rec.addresses = [...(rec.addresses ?? []), added];
      try {
        // On the edge network before the route and record point at it.
        await this.writeOverride(name, dir, meta, rec);
        await this.compose(name, dir, rec).up();
        await edge.setRoutes(await this.routes(state));
        await edge.addRecord(name, hostname);
        await this.syncAuth(name, dir, meta, rec);
      } catch (err) {
        if (before?.length) rec.addresses = before;
        else delete rec.addresses;
        await edge.removeRecord(name, hostname).catch(() => undefined);
        await edge.setRoutes(await this.routes(state)).catch(() => undefined);
        await this.writeOverride(name, dir, meta, rec).catch(() => undefined);
        await this.compose(name, dir, rec).up().catch(() => undefined);
        throw err;
      }
      await this.state.write(state);
      return this.info(name, state);
    });
  }

  /**
   * Takes one address down (by hostname or label). Removing the main address
   * makes the main service's next address the main one. A service left with
   * no address leaves the edge network; the last address makes the tub private.
   */
  async removeAddress(name: string, label: string): Promise<TubInfo> {
    const hosts = hostnamesOf((await this.known(name)).tubs[name]);
    const hostname = hosts.find((h) => h === label || h.split('.')[0] === label);
    if (!hostname) throw new TubError(404, `${name} has no address ${label}`);
    if (hosts.length === 1) return this.clearDomain(name);
    return this.busy(name, 'unpublishing', async () => {
      const state = await this.known(name);
      const edge = this.requireEdge();
      const rec = state.tubs[name];
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      await edge.removeRecord(name, hostname);
      if (rec.domain === hostname) {
        // The main service's next address (one that names no service) takes over.
        const next = rec.addresses?.find((a) => !a.service);
        if (next) rec.domain = next.host;
        else delete rec.domain;
        rec.addresses = rec.addresses?.filter((a) => a !== next);
      } else {
        rec.addresses = rec.addresses?.filter((a) => a.host !== hostname);
      }
      if (!rec.addresses?.length) delete rec.addresses;
      rec.paused = rec.paused?.filter((h) => h !== hostname);
      if (!rec.paused?.length) delete rec.paused;
      await edge.setRoutes(await this.routes(state));
      await this.syncAuth(name, dir, meta, rec).catch((e: Error) => console.error(`${name}: sign-in callbacks not updated: ${e.message}`));
      await this.state.write(state);
      await this.writeOverride(name, dir, meta, rec);
      await this.compose(name, dir, rec).up();
      return this.info(name, state);
    });
  }

  /**
   * Pauses one address (by hostname or label), or resumes it. A paused
   * address keeps its DNS record and its place in the tub, but the tunnel
   * stops routing it, so visitors get an error until it is resumed.
   */
  pauseAddress(name: string, label: string, paused: boolean): Promise<TubInfo> {
    return this.busy(name, paused ? 'pausing' : 'resuming', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      const hostname = hostnamesOf(rec).find((h) => h === label || h.split('.')[0] === label);
      if (!hostname) throw new TubError(404, `${name} has no address ${label}`);
      const was = rec.paused?.includes(hostname) ?? false;
      if (was === paused) return this.info(name, state);
      const edge = this.requireEdge();
      const before = rec.paused;
      rec.paused = paused ? [...(rec.paused ?? []), hostname] : rec.paused?.filter((h) => h !== hostname);
      if (!rec.paused?.length) delete rec.paused;
      try {
        await edge.setRoutes(await this.routes(state));
      } catch (err) {
        if (before) rec.paused = before;
        else delete rec.paused;
        throw err;
      }
      await this.state.write(state);
      return this.info(name, state);
    });
  }

  /**
   * Pauses the tub on the web: every address it has goes offline at once (or
   * comes back). It keeps running and stays reachable on the LAN.
   */
  pauseTub(name: string, paused: boolean): Promise<TubInfo> {
    return this.busy(name, paused ? 'pausing' : 'resuming', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      const hosts = hostnamesOf(rec);
      if (!hosts.length) throw new TubError(409, `${name} has no web address to ${paused ? 'pause' : 'resume'}`);
      const edge = this.requireEdge();
      const before = rec.paused;
      if (paused) rec.paused = hosts;
      else delete rec.paused;
      try {
        await edge.setRoutes(await this.routes(state));
      } catch (err) {
        if (before) rec.paused = before;
        else delete rec.paused;
        throw err;
      }
      await this.state.write(state);
      return this.info(name, state);
    });
  }

  /**
   * Records a way in that was set up outside tubd: a reverse proxy, a port
   * forward, another tunnel. tubd routes nothing for it; the dashboard shows
   * the service as routed externally instead of private. The same URL again
   * updates its entry.
   */
  setExternal(name: string, ext: External): Promise<TubInfo> {
    return this.busy(name, 'updating', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      let url: URL;
      try {
        url = new URL(ext.url);
      } catch {
        throw new TubError(400, 'url must be a full address such as https://notes.example.com');
      }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TubError(400, 'url must start with https:// or http://');
      if (url.username || url.password) throw new TubError(400, 'url must not hold a username or password');
      const clean = url.href.replace(/\/$/, '');
      if (clean.length > 300) throw new TubError(400, 'url is too long');
      const via = ext.via?.trim().replace(/\s+/g, ' ');
      if (via && via.length > 40) throw new TubError(400, 'via can be at most 40 characters, such as "Nginx Proxy Manager"');
      if (hostnamesOf(rec).includes(url.hostname)) throw new TubError(409, `${url.hostname} is already one of ${name}'s web addresses through tubd`);
      const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
      const main = meta?.public?.service;
      let service = ext.service?.trim() || undefined;
      if (service) {
        const known = new Set((meta?.publics ?? []).map((p) => p.service));
        if (!known.has(service)) {
          for (const s of await this.compose(name, this.tubDir(name), rec).ps().catch(() => [])) known.add(s.service);
        }
        if (!known.has(service)) throw new TubError(400, `${name} has no service named ${service}`);
        if (service === main) service = undefined;
      }
      const entry: External = { url: clean, ...(via ? { via } : {}), ...(service ? { service } : {}) };
      const rest = (rec.external ?? []).filter((e) => e.url !== clean);
      if (rest.length >= 20) throw new TubError(400, 'a tub can record at most 20 external addresses');
      rec.external = [...rest, entry];
      await this.state.write(state);
      await this.moved(name, rec).catch((e: Error) => console.error(`${name}: deployment.yaml not refreshed: ${e.message}`));
      return this.info(name, state);
    });
  }

  /**
   * After the way people reach a tub changed outside tubd's own addresses:
   * rewrites its deployment.yaml and override, and recreates what reads
   * them if it runs.
   */
  private async moved(name: string, rec: TubRecord): Promise<void> {
    const dir = this.tubDir(name);
    const meta = await readMeta(dir).catch(() => undefined);
    if (!meta) return;
    await this.writeOverride(name, dir, meta, rec);
    const compose = this.compose(name, dir, rec);
    if ((await compose.ps().catch(() => [])).some((s) => s.state === 'running')) await compose.up();
  }

  /** Forgets an external address, by its URL or its hostname. */
  clearExternal(name: string, which: string): Promise<TubInfo> {
    return this.busy(name, 'updating', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      const want = which.trim().replace(/\/$/, '');
      const hostOf = (u: string) => {
        try {
          return new URL(u).host;
        } catch {
          return u;
        }
      };
      const rest = (rec.external ?? []).filter((e) => e.url !== want && hostOf(e.url) !== want);
      if (rest.length === (rec.external ?? []).length) throw new TubError(404, `${name} has no external address ${which}`);
      if (rest.length) rec.external = rest;
      else delete rec.external;
      await this.state.write(state);
      await this.moved(name, rec).catch((e: Error) => console.error(`${name}: deployment.yaml not refreshed: ${e.message}`));
      return this.info(name, state);
    });
  }

  /** One folder of the tub's files. */
  async files(name: string, rel: string): Promise<FileListing> {
    await this.known(name);
    return listDir(this.tubDir(name), rel);
  }

  /** One of the tub's files, with its text when it is a text file small enough to show. */
  async file(name: string, rel: string): Promise<FileText> {
    await this.known(name);
    return readTubFile(this.tubDir(name), rel);
  }

  /**
   * The tub's .env one key at a time: values only with `reveal`. Keys
   * tub.yaml needs are listed even when .env lacks them, and `missing` names
   * the ones with no value.
   */
  async env(name: string, reveal = false): Promise<EnvView> {
    await this.known(name);
    const dir = this.tubDir(name);
    const meta = await readMeta(dir).catch(() => undefined);
    return envView(await readText(path.join(dir, '.env')), { ...(meta?.needs ? { needs: meta.needs } : {}), managed: MANAGED_ENV, shared: await this.sharedValues(), reveal });
  }

  /**
   * Sets keys in the tub's .env (null removes one), keeping every other line
   * as it is. With `apply`, services whose settings changed are recreated so
   * they read the new values; otherwise the next start or deploy does.
   */
  setEnvKeys(name: string, change: Record<string, string | null>, opts: { apply?: boolean; by?: string } = {}): Promise<EnvView & { applied: boolean; changed: string[] }> {
    return this.busy(name, 'saving', async () => {
      const state = await this.known(name);
      const dir = this.tubDir(name);
      const file = path.join(dir, '.env');
      const before = await readText(file);
      const after = editEnv(before, change);
      const was = parseEnv(before);
      const now = parseEnv(after);
      const changed = Object.keys(change).filter((k) => was.get(k) !== now.get(k));
      if (after !== before) {
        await rm(file, { force: true });
        await writeFile(file, after, { mode: 0o600 });
      }
      let applied = false;
      // A stopped tub stays stopped: it reads the values when it starts.
      const compose = this.compose(name, dir, state.tubs[name]);
      if (opts.apply && changed.length && (await compose.ps().catch(() => [])).some((x) => x.state === 'running' || x.state === 'restarting')) {
        await compose.up();
        await this.reapplyLimits(name, state.tubs[name]!);
        applied = true;
      }
      const meta = await readMeta(dir).catch(() => undefined);
      return { ...envView(after, { ...(meta?.needs ? { needs: meta.needs } : {}), managed: MANAGED_ENV, shared: await this.sharedValues() }), applied, changed };
    });
  }

  /** Saves a config file in the tub. It takes effect when the service that reads it restarts. */
  saveFile(name: string, rel: string, text: string, mtime?: string, by?: string): Promise<FileText> {
    return this.busy(name, 'saving', async () => {
      await this.known(name);
      await this.baseline(name);
      const saved = await writeTubFile(this.tubDir(name), rel, text, mtime);
      await this.record(name, `Edited ${saved.path}`, by);
      return saved;
    });
  }

  /** What the dashboard draws for the tub: a library icon or its own image, and a colour. */
  private async look(name: string, meta: TubMeta | undefined): Promise<Pick<TubInfo, 'icon' | 'iconUrl' | 'color'>> {
    const out: Pick<TubInfo, 'icon' | 'iconUrl' | 'color'> = {};
    if (meta?.color) out.color = meta.color;
    if (!meta?.icon) return out;
    if (isIconFile(meta.icon)) {
      const st = await stat(path.join(this.tubDir(name), meta.icon)).catch(() => undefined);
      if (st?.isFile() && st.size <= ICON_MAX_BYTES) out.iconUrl = `/v1/tubs/${name}/icon?v=${Math.round(st.mtimeMs)}`;
    } else if (this.cfg.icons?.has(meta.icon)) {
      out.icon = meta.icon;
    }
    return out;
  }

  /** The tub's own icon image. */
  async iconFile(name: string): Promise<{ file: string; type: string }> {
    await this.known(name);
    const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
    if (!meta?.icon || !isIconFile(meta.icon)) throw new TubError(404, `${name} has no icon image`);
    const file = path.join(this.tubDir(name), meta.icon);
    const st = await stat(file).catch(() => undefined);
    if (!st?.isFile() || st.size > ICON_MAX_BYTES) throw new TubError(404, `${name} has no icon image`);
    return { file, type: ICON_TYPES[path.extname(file).toLowerCase()]! };
  }

  /**
   * Sets the tub's icon and colour by rewriting those two keys of its
   * tub.yaml, so they travel with the tub. `icon` is a library name, `image`
   * an uploaded picture (saved in the tub as tub-icon.<ext>); null clears.
   */
  setLook(name: string, look: { icon?: string | null; color?: string | null; image?: { data: Buffer; type: string } }, by?: string): Promise<TubInfo> {
    return this.busy(name, 'updating', async () => {
      const state = await this.known(name);
      const dir = this.tubDir(name);
      await this.baseline(name);
      const set: { icon?: string | null; color?: string | null } = {};
      if (look.image) {
        const ext = Object.entries(ICON_TYPES).find(([, t]) => t === look.image!.type)?.[0];
        if (!ext) throw new TubError(415, `an icon image must be one of ${[...new Set(Object.values(ICON_TYPES))].join(', ')}`);
        if (look.image.data.length > ICON_MAX_BYTES) throw new TubError(413, `an icon image can be at most ${ICON_MAX_BYTES / 1024} KB`);
        if (!look.image.data.length) throw new TubError(400, 'the image is empty');
        for (const e of Object.keys(ICON_TYPES)) await rm(path.join(dir, UPLOADED_ICON + e), { force: true });
        await writeFile(path.join(dir, UPLOADED_ICON + ext), look.image.data);
        set.icon = UPLOADED_ICON + ext;
      } else if (look.icon !== undefined) {
        if (look.icon !== null) {
          if (!ICON_NAME.test(look.icon) || !this.cfg.icons?.has(look.icon)) {
            const near = this.cfg.icons?.suggest(look.icon) ?? [];
            throw new TubError(400, `no icon named ${look.icon} in the library${near.length ? `; close ones: ${near.join(', ')}` : ''} (GET /v1/icons lists them)`);
          }
        }
        set.icon = look.icon;
      }
      if (look.color !== undefined) {
        if (look.color !== null && !ICON_COLOR.test(look.color)) throw new TubError(400, 'color must be a hex colour such as #ff5a36');
        set.color = look.color === null ? null : look.color.toLowerCase();
      }
      await editLook(dir, set);
      await this.record(name, look.image ? 'Changed the icon to an image' : set.icon === null && set.color === null ? 'Went back to the default icon' : `Changed the icon${set.icon ? ` to ${set.icon}` : ''}${set.color ? `${set.icon ? ',' : ''} colour ${set.color}` : ''}`, by);
      return this.info(name, await this.state.read());
    });
  }

  /** An update whose tub.yaml names no icon or colour keeps the ones the tub had (set in the dashboard, say). */
  private async keepLook(live: string, staging: string, meta: TubMeta): Promise<void> {
    const old = await readMeta(live).catch(() => undefined);
    const set: { icon?: string; color?: string } = {};
    if (old?.icon && !meta.icon) {
      if (isIconFile(old.icon)) {
        const from = path.join(live, old.icon);
        const to = path.join(staging, old.icon);
        if (existsSync(from) && !existsSync(to)) {
          await mkdir(path.dirname(to), { recursive: true });
          await copyFile(from, to);
        }
        if (existsSync(to)) set.icon = old.icon;
      } else {
        set.icon = old.icon;
      }
    }
    if (old?.color && !meta.color) set.color = old.color;
    if (!set.icon && !set.color) return;
    await editLook(staging, set);
    Object.assign(meta, set);
  }

  private async iconWarnings(dir: string, meta: TubMeta): Promise<LintIssue[]> {
    if (!meta.icon) return [];
    if (isIconFile(meta.icon)) {
      const st = await stat(path.join(dir, meta.icon)).catch(() => undefined);
      if (!st?.isFile()) return [{ level: 'warning', message: `tub.yaml icon ${meta.icon} is not in the tub; the default icon is shown` }];
      if (st.size > ICON_MAX_BYTES) return [{ level: 'warning', message: `tub.yaml icon ${meta.icon} is over ${ICON_MAX_BYTES / 1024} KB; the default icon is shown` }];
      return [];
    }
    const lib = this.cfg.icons;
    if (!lib || lib.has(meta.icon)) return [];
    const near = lib.suggest(meta.icon);
    return [{ level: 'warning', message: `tub.yaml icon "${meta.icon}" is not in the icon library${near.length ? ` (close ones: ${near.join(', ')})` : ''}; the default icon is shown. GET /v1/icons lists them` }];
  }

  /** Sign-in providers, and which tubs use each. Never includes secrets. */
  async authProviders(): Promise<ProvidersStatus & { usedBy: Partial<Record<ProviderId, string[]>> }> {
    if (!this.cfg.providers) throw new TubError(501, 'this tubd was started without sign-in providers');
    return { ...this.cfg.providers.status(), usedBy: usedBy(await this.state.read()) };
  }

  updateAuthProviders(u: ProvidersUpdate): Promise<ProvidersStatus & { usedBy: Partial<Record<ProviderId, string[]>> }> {
    return this.exclusive(async () => {
      if (!this.cfg.providers) throw new TubError(501, 'this tubd was started without sign-in providers');
      const using = usedBy(await this.state.read());
      return { ...(await this.cfg.providers.update(u, using)), usedBy: using };
    });
  }

  /**
   * The link that takes a tub's own Clerk application into the owner's Clerk
   * account, or `claimed: true` once they have used it (then tubd forgets it).
   */
  clerkClaim(name: string): Promise<{ claimed: boolean; claimUrl?: string }> {
    return this.exclusive(async () => {
      const state = await this.known(name);
      const auth = state.tubs[name].auth;
      if (auth?.provider !== 'clerk' || !auth.claimUrl) throw new TubError(409, `${name} has no Clerk application waiting to be claimed`);
      const env = await readText(path.join(this.tubDir(name), '.env'));
      const sk = /^CLERK_SECRET_KEY=(.*)$/m.exec(env)?.[1]?.trim();
      if (sk && (await this.cfg.providers!.clerkClaimed(sk))) {
        delete auth.claimUrl;
        await this.state.write(state);
        return { claimed: true };
      }
      return { claimed: false, claimUrl: auth.claimUrl };
    });
  }

  /**
   * A link that signs a browser in to the tub as a test user, for an agent
   * to check sign-in and the signed-in pages itself. Only tubs that sign in
   * with the shebang account (sherlock), once they have an https address.
   */
  async testLogin(name: string, o: { start?: string; fresh?: boolean } = {}): Promise<TestLogin> {
    const state = await this.known(name);
    const rec = state.tubs[name];
    const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
    if (!rec.auth || !meta?.auth) throw new TubError(409, `${name} has no sign-in: tub.yaml has no auth`);
    if (rec.auth.provider !== 'sherlock') {
      throw new TubError(409, `${name} signs users in with ${rec.auth.provider === 'custom' ? 'its own accounts: make one in the app' : rec.auth.provider}; test users are for the shebang account (auth: shebang)`);
    }
    const host = hostnamesOf(rec)[0];
    if (!host) throw new TubError(409, `${name} has no https address yet, and the shebang account only signs in there: shebang-tubs domain ${name}`);
    const env = await readText(path.join(this.tubDir(name), '.env'));
    const id = /^SHEBANG_AUTH_CLIENT_ID=(.*)$/m.exec(env)?.[1]?.trim();
    const secret = /^SHEBANG_AUTH_CLIENT_SECRET=(.*)$/m.exec(env)?.[1]?.trim();
    if (!id || !secret) throw new TubError(409, `${name} has no shebang account credentials yet: deploy it again`);
    const path_ = o.start ?? meta.auth.login ?? '/';
    if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/?#-]*$/.test(path_) || path_.startsWith('//')) throw new TubError(400, 'start must be a path on the tub, starting with /');
    return this.providers().sherlockTestLogin({ id, secret }, `https://${host}${path_}`, { fresh: o.fresh });
  }

  /**
   * Where a browser check opens the tub (src/check.ts): its https address when it has one, as a
   * visitor would, else its main public service on the tub's own network; and a network of the
   * tub's for the browser to join.
   */
  async checkTarget(name: string): Promise<{ base: string; network: string }> {
    const state = await this.known(name);
    const rec = state.tubs[name];
    const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
    const host = rec.domain ?? hostnamesOf(rec)[0];
    const docker = (args: string[]) => run('docker', args);
    const ids = (await docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${PROJECT_PREFIX}${name}`]).catch(() => '')).trim().split('\n').filter(Boolean);
    // Each container's networks, following a service in the mesh sidecar's namespace to the sidecar.
    const nets: { service: string; networks: Record<string, { IPAddress?: string }> }[] = [];
    for (const id of ids) {
      const [service = '', mode = ''] = (await docker(['inspect', '-f', '{{index .Config.Labels "com.docker.compose.service"}} {{.HostConfig.NetworkMode}}', id]).catch(() => '')).trim().split(' ');
      const from = mode.startsWith('container:') ? mode.slice('container:'.length) : id;
      const networks = JSON.parse((await docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', from]).catch(() => '{}')).trim() || '{}') as Record<string, { IPAddress?: string }>;
      nets.push({ service, networks });
    }
    const own = (n: Record<string, unknown>) => Object.keys(n).find((k) => k.startsWith(`${PROJECT_PREFIX}${name}_`));
    if (host) {
      const network = nets.map((x) => own(x.networks)).find(Boolean) ?? 'bridge';
      return { base: `https://${host}`, network };
    }
    const pub = meta?.public;
    if (!pub) throw new TubError(409, `${name} has no page to open: no https address and no public service in tub.yaml`);
    const svc = nets.find((x) => x.service === pub.service);
    if (!svc) throw new TubError(409, `${name}'s ${pub.service} is not running: start it, or give it an https address (shebang-tubs domain ${name})`);
    const network = own(svc.networks) ?? Object.keys(svc.networks).find((k) => svc.networks[k]?.IPAddress);
    const ip = network ? svc.networks[network]?.IPAddress : undefined;
    if (!network || !ip) throw new TubError(409, `${name}'s ${pub.service} is on no network a browser can join`);
    return { base: `http://${ip}:${pub.port}`, network };
  }

  private providers(): Providers {
    if (!this.cfg.providers) throw new TubError(501, 'this tubd was started without sign-in providers');
    return this.cfg.providers;
  }

  /** The owner's answer on Shebang services: true, false, or undefined while not asked yet. */
  servicesConsent(): { agreed?: boolean; at?: string } {
    const c = this.cfg.consent;
    return c?.choice === undefined ? {} : { agreed: c.choice, ...(c.when ? { at: c.when } : {}) };
  }

  /**
   * Agrees to Shebang services, or withdraws. Withdrawing is refused while
   * they are in use: Shebang services connected (MQTT, TURN), or a tub signing
   * in with Sherlock. Say how to stop using them first.
   */
  setServicesConsent(agreed: boolean): Promise<{ agreed?: boolean; at?: string }> {
    return this.exclusive(async () => {
      const c = this.cfg.consent;
      if (!c) throw new TubError(501, 'this tubd was started without Shebang services consent');
      if (!agreed) {
        if (this.cfg.shebang && (await this.cfg.shebang.status()).connected) {
          throw new TubError(409, 'Shebang services are connected: disconnect them first (tubs keep their MQTT and TURN apps until you do)');
        }
        const sherlock = usedBy(await this.state.read()).sherlock ?? [];
        if (sherlock.length) throw new TubError(409, `${sherlock.join(', ')} sign${sherlock.length === 1 ? 's' : ''} people in with the shebang account: move ${sherlock.length === 1 ? 'it' : 'them'} to Clerk or custom first`);
      }
      await c.set(agreed);
      return this.servicesConsent();
    });
  }

  async tunnelStatus(): Promise<TunnelStatus & { dashboardAddress: DashboardAddress; relay?: RelayStatus }> {
    const edge = this.cfg.edge;
    const st = await (edge?.status() ?? Promise.resolve<TunnelStatus>({ enabled: false, connect: false }));
    const relay: RelayStatus | undefined = edge && this.cfg.shebang
      ? {
          domain: RELAY_DOMAIN,
          name: edge.relayName ?? this.cfg.instance?.name ?? 'tub',
          connected: edge.relayName !== undefined,
          agreed: this.cfg.consent?.agreed ?? false,
          account: this.cfg.shebang.connected,
          beta: this.cfg.shebang.beta,
          mobile: this.cfg.instance?.mobileConnect ?? false,
        }
      : undefined;
    return { ...st, dashboardAddress: this.dashboardAddress(), ...(relay ? { relay } : {}) };
  }

  /** Whether shebang services would give this instance its name on tubs.dev. */
  async relayCheck(): Promise<RelayCheck> {
    const name = this.cfg.instance?.name ?? 'tub';
    const edge = this.requireEdge();
    if (edge.relayName === name) return { name, hostname: `${name}.${RELAY_DOMAIN}`, available: true };
    return edge.checkRelay(name);
  }

  /**
   * Connects tubs.dev under the instance's name. With no domain of the
   * owner's own it is the main domain, so the dashboard and new addresses go
   * there; otherwise it is an extra one.
   */
  async enableRelay(): Promise<TunnelStatus> {
    const name = this.cfg.instance?.name ?? 'tub';
    const edge = this.requireEdge();
    await this.exclusive(() => edge.enableRelay(name));
    if (edge.dashboardHost) await this.syncDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));
    else await this.exclusive(async () => edge.setRoutes(await this.routes(await this.state.read())));
    await this.syncHooks();
    return this.tunnelStatus();
  }

  /** Why the dashboard's address could not be reserved, from the last try. */
  private dashboardError?: string;

  dashboardAddress(): DashboardAddress {
    const edge = this.cfg.edge;
    const inst = this.cfg.instance;
    const name = edge?.dashboardLabel ?? inst?.name ?? 'tub';
    const pub = inst?.dashboardPublic ?? true;
    if (!edge?.dashboardLabel) return { name, public: pub, state: 'unavailable', error: 'tubd publishes its dashboard only when it runs in Docker' };
    const host = edge.dashboardHost;
    if (!host) return { name, public: pub, state: 'waiting' };
    const also = this.cfg.instance?.mobileConnect && this.cfg.mobile ? this.cfg.mobile.host : undefined;
    if (this.dashboardError) return { name, host, ...(also ? { also } : {}), public: pub, state: 'taken', error: this.dashboardError };
    return { name, host, ...(also ? { also } : {}), public: pub, state: 'reserved' };
  }

  /**
   * Names the instance: the dashboard moves to <name>.<main domain>. Refused
   * when a tub has that address or someone else's DNS record does.
   */
  renameInstance(name: string): Promise<DashboardAddress> {
    return this.exclusive(async () => {
      const label = normalName(name);
      const edge = this.cfg.edge;
      if (edge?.relayName && edge.relayName !== label) {
        throw new TubError(409, `this instance's ${RELAY_DOMAIN} addresses carry its name: disconnect ${RELAY_DOMAIN} in Web addresses to rename it, then connect it again`);
      }
      edge?.checkDashboardLabel(label);
      if (!edge?.dashboardLabel) {
        if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) throw new TubError(400, 'a name is lowercase letters, digits and dashes');
      }
      const domain = edge?.domain;
      if (domain) {
        const host = `${label}.${domain}`;
        const state = await this.state.read();
        const tub = Object.entries(state.tubs).find(([, rec]) => hostnamesOf(rec).includes(host))?.[0];
        if (tub) throw new TubError(409, `${host} is ${tub}'s address; choose another name`);
      }
      const was = edge?.dashboardLabel;
      if (edge?.dashboardLabel && edge.enabled && (label !== was || this.dashboardError)) {
        if (label === was) {
          await edge.publishDashboard().catch((e: Error) => {
            throw new TubError(409, e.message);
          });
        } else {
          await edge.renameDashboard(label);
        }
        this.dashboardError = undefined;
        await edge.setRoutes(await this.routes(await this.state.read()));
      } else if (edge?.dashboardLabel) {
        await edge.renameDashboard(label);
      }
      await this.cfg.instance?.set({ name: label });
      return this.dashboardAddress();
    }).then(async (r) => {
      // GitHub's webhooks point at the dashboard's address.
      await this.syncHooks().catch((e: Error) => console.error(`webhooks not updated: ${e.message}`));
      return r;
    });
  }

  /**
   * Makes a connected domain of the owner's own the main one; the dashboard
   * moves to <name>.<domain>. Refused when a tub has that address.
   */
  setMainDomain(domain: string): Promise<TunnelStatus & { dashboardAddress: DashboardAddress }> {
    return this.exclusive(async () => {
      const edge = this.requireEdge();
      if (!edge.domains.includes(domain)) throw new TubError(404, `${domain} is not connected`);
      if (edge.dashboardLabel) {
        const host = `${edge.dashboardLabel}.${domain}`;
        const state = await this.state.read();
        const tub = Object.entries(state.tubs).find(([, rec]) => hostnamesOf(rec).includes(host))?.[0];
        if (tub) throw new TubError(409, `${host} is ${tub}'s address, and the dashboard would move there: rename this instance first`);
      }
      await edge.setMain(domain);
      this.dashboardError = undefined;
      await edge.setRoutes(await this.routes(await this.state.read()));
    })
      .then(async () => {
        // GitHub's webhooks point at the dashboard's address.
        await this.syncHooks().catch((e: Error) => console.error(`webhooks not updated: ${e.message}`));
        return this.tunnelStatus();
      });
  }

  /** Whether the dashboard opens from the internet. Its address stays reserved, for GitHub and agents. */
  async setDashboardPublic(on: boolean): Promise<DashboardAddress> {
    await this.cfg.instance?.set({ dashboardPublic: on });
    return this.dashboardAddress();
  }

  /**
   * Opens the dashboard at <name>.tubs.dev too, or stops: a second address,
   * beside a domain of the owner's own, that follows the same public setting.
   */
  setMobileConnect(on: boolean): Promise<MobileStatus> {
    return this.exclusive(async () => {
      const mobile = this.cfg.mobile;
      if (!mobile) throw new TubError(501, 'this tubd was started without Mobile connect');
      if (on) {
        if (!this.cfg.consent?.agreed || !this.cfg.shebang?.connected) throw new TubError(409, 'Mobile connect is a Shebang service: agree to Shebang services and connect your shebang account first');
        if (!this.cfg.shebang.beta) throw new TubError(403, BETA_NEEDED);
        await mobile.ensure();
        await this.cfg.instance?.set({ mobileConnect: true });
      } else {
        await mobile.remove();
        await this.cfg.instance?.set({ mobileConnect: false });
      }
      return mobile.status(on);
    });
  }

  /** Mobile connect's state: on or off, its address, and whether shebang services reaches the dashboard through it. */
  async mobileStatus(): Promise<MobileStatus> {
    if (!this.cfg.mobile) return { on: false, state: 'unavailable', error: 'this tubd was started without Mobile connect' };
    return this.cfg.mobile.status(this.cfg.instance?.mobileConnect ?? false);
  }

  /** At start: Mobile connect brought back when it is on (its connector, its route, a fresh configuration). */
  async startMobile(): Promise<void> {
    if (!this.cfg.mobile || !this.cfg.instance?.mobileConnect) return;
    if (!this.cfg.consent?.agreed || !this.cfg.shebang?.beta) return;
    await this.cfg.mobile.ensure();
  }

  /**
   * Publishes the dashboard through the tunnel when it is configured and the
   * tunnel is on, and brings the routes up to date. Run at start and after
   * the tunnel turns on.
   */
  /** Sets every tunnel's routes again from the state (at start, so a new tubd's routing reaches existing addresses). */
  syncRoutes(): Promise<void> {
    return this.exclusive(async () => {
      const edge = this.cfg.edge;
      if (edge?.enabled) await edge.setRoutes(await this.routes(await this.state.read()));
    });
  }

  syncDashboard(): Promise<void> {
    return this.exclusive(async () => {
      const edge = this.cfg.edge;
      if (!edge?.dashboardHost) return;
      try {
        await edge.publishDashboard();
        this.dashboardError = undefined;
      } catch (err) {
        if (!(err instanceof TubError && err.status === 409)) throw err;
        this.dashboardError = `${edge.dashboardHost} is taken: it already has a DNS record that tubd did not make. Choose another name.`;
        await edge.setRoutes(await this.routes(await this.state.read()));
        throw err;
      }
      await edge.setRoutes(await this.routes(await this.state.read()));
      console.log(`dashboard published at https://${edge.dashboardHost}`);
    });
  }

  /**
   * Connect Cloudflare: returns at once with the link for the owner; once
   * they authorize, public addresses turn on by themselves (GET /v1/tunnel
   * shows progress).
   */
  async tunnelLogin(): Promise<TunnelStatus> {
    const edge = this.edge();
    const { done } = edge.login();
    done
      .then(async (cert) => {
        if (!cert) return;
        await this.exclusive(() => edge.enableLogin(cert));
        await this.syncDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));
        await this.syncHooks();
      })
      .catch((err: Error) => {
        edge.loginFailed(err);
        console.error(`Connect Cloudflare failed: ${err.message}`);
      });
    return edge.status();
  }

  /** The Cloudflare consent URL; Cloudflare's answer comes back through the dashboard at `returnTo`. */
  tunnelConnect(returnTo: string): { url: string } {
    return { url: this.edge().connectUrl(returnTo) };
  }

  /** Finishes Connect Cloudflare; the owner then picks one of the domains. */
  tunnelConnectFinish(code: string, state: string): Promise<{ zones: string[] }> {
    return this.edge().connectFinish(code, state);
  }

  /** Turns public addresses on with an API token, or with the finished Cloudflare sign-in if there is none. */
  async enableTunnel(domain: string, token?: string): Promise<TunnelStatus> {
    const st = await this.exclusive(() => {
      if (!this.cfg.edge) throw new TubError(501, 'this tubd was started without tunnel support');
      return this.cfg.edge.enable(domain, token);
    });
    await this.syncDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));
    await this.syncHooks();
    return st;
  }

  /**
   * Serves a domain through a reverse proxy: tubd's own Caddy (direct) or
   * one the owner runs (Nginx Proxy Manager, Caddy, Traefik). Its addresses
   * are then <label>.<domain>, as with a tunnel; the owner's DNS points them
   * at the proxy.
   */
  async addProxy(input: ProxyInput): Promise<TunnelStatus> {
    return this.exclusive(async () => {
      if (!this.cfg.edge) throw new TubError(501, 'this tubd was started without public address support');
      const edge = this.cfg.edge;
      await edge.addProxy(input);
      const state = await this.state.read();
      await edge.setRoutes(await this.routes(state)).catch((e: Error) => console.error(`routes not updated: ${e.message}`));
      return edge.status();
    });
  }

  /** Changes a proxy's settings (a password left out stays) and gives it the routes again. */
  async updateProxy(domain: string, input: Omit<ProxyInput, 'domain'>): Promise<TunnelStatus> {
    return this.exclusive(async () => {
      const edge = this.requireEdge();
      await edge.addProxy({ ...input, domain }, true);
      await edge.setRoutes(await this.routes(await this.state.read()));
      return edge.status();
    });
  }

  /** Stops serving a domain through its proxy: its addresses go down, as when a tunnel is disconnected. */
  async removeProxy(domain: string): Promise<TunnelStatus> {
    const edge = this.requireEdge();
    if (!(await edge.proxySummaries()).some((p) => p.domain === domain)) throw new TubError(404, `${domain} is not served through a proxy`);
    return this.disableTunnel(domain);
  }

  /** The configuration the proxy gets for its addresses: to paste into a manual one, or to see what tubd sends. */
  async proxyConfig(domain: string): Promise<{ domain: string; format: string; text: string; file?: string }> {
    const edge = this.requireEdge();
    const out = edge.proxySnippet(domain, await this.routes(await this.state.read()));
    const p = (await edge.proxySummaries()).find((x) => x.domain === domain)!;
    return { domain, ...out, ...(p.kind === 'traefik' ? { file: edge.traefikFile(p) } : {}) };
  }

  /**
   * Whether a proxy's addresses work from outside: each hostname's DNS and an
   * HTTPS request to it, with the proxy's last error. Gives the routes again first.
   */
  async checkProxy(domain: string): Promise<{ domain: string; error?: string; addresses: { tub: string; hostname: string; dns?: string[]; status?: number; problem?: string }[] }> {
    const edge = this.requireEdge();
    if (!(await edge.proxySummaries()).some((p) => p.domain === domain)) throw new TubError(404, `${domain} is not served through a proxy`);
    const state = await this.state.read();
    let error: string | undefined;
    await edge.setRoutes(await this.routes(state)).catch((e: Error) => (error = e.message));
    const mine = (await this.routes(state)).filter((r) => edge.domainOf(r.hostname) === domain);
    const addresses = await Promise.all(
      mine.map(async (r) => {
        const dns = await lookup(r.hostname, { all: true }).then((a) => a.map((x) => x.address), () => undefined);
        if (!dns) return { tub: r.tub, hostname: r.hostname, problem: `${r.hostname} has no DNS record yet: point it (or *.${domain}) at the proxy` };
        try {
          const res = await fetch(`https://${r.hostname}/`, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000) });
          await res.body?.cancel();
          return { tub: r.tub, hostname: r.hostname, dns, status: res.status, ...(res.status === 502 || res.status === 504 ? { problem: 'the proxy answers but cannot reach the tub' } : {}) };
        } catch (err) {
          const why = (err as Error & { cause?: { code?: string; message?: string } }).cause;
          return { tub: r.tub, hostname: r.hostname, dns, problem: `no HTTPS answer: ${why?.code ?? why?.message ?? (err as Error).message}` };
        }
      }),
    );
    const now = (await edge.proxySummaries()).find((p) => p.domain === domain);
    return { domain, ...(error ?? now?.error ? { error: error ?? now?.error } : {}), addresses };
  }

  /**
   * Disconnects one domain: its addresses go down (a tub's main address moves
   * to its next one), then its tunnel is deleted. Without a domain, or for the
   * last one, every public address goes down and every tunnel with it.
   */
  async disableTunnel(domain?: string): Promise<TunnelStatus> {
    const st = await this.disableTunnelNow(domain);
    await this.syncHooks();
    return st;
  }

  private disableTunnelNow(domain?: string): Promise<TunnelStatus> {
    return this.exclusive(async () => {
      const edge = this.requireEdge();
      if (domain && !edge.domains.includes(domain)) throw new TubError(404, `${domain} is not connected`);
      const all = !domain || edge.domains.length === 1;
      const going = (h: string) => all || edge.domainOf(h) === domain;
      const state = await this.state.read();
      const touched = Object.keys(state.tubs).filter((n) => hostnamesOf(state.tubs[n]).some(going));
      // The dashboard lives on the main domain: take it down if that domain goes, and put it back on the next.
      const movesDashboard = all || edge.domain === domain;
      if (movesDashboard) await edge.unpublishDashboard().catch((e: Error) => console.error(`dashboard record not removed: ${e.message}`));
      // Records first: they are what points the world at this instance. The routes go with the tunnel.
      for (const name of touched) {
        const rec = state.tubs[name];
        for (const h of hostnamesOf(rec).filter(going)) await edge.removeRecord(name, h);
        const keep = (rec.addresses ?? []).filter((a) => !going(a.host));
        if (rec.domain && going(rec.domain)) {
          // The main service's next address that stays takes over as the main one.
          const next = keep.find((a) => !a.service);
          if (next) rec.domain = next.host;
          else delete rec.domain;
          rec.addresses = keep.filter((a) => a !== next);
        } else {
          rec.addresses = keep;
        }
        if (!rec.addresses?.length) delete rec.addresses;
        rec.paused = rec.paused?.filter((h) => !going(h));
        if (!rec.paused?.length) delete rec.paused;
        await this.state.write(state);
      }
      await edge.disable(all ? undefined : domain);
      if (edge.enabled) await edge.setRoutes(await this.routes(state)).catch((e: Error) => console.error(`routes not updated: ${e.message}`));
      for (const name of touched) {
        const dir = this.tubDir(name);
        try {
          const meta = await readMeta(dir);
          await this.syncAuth(name, dir, meta, state.tubs[name]).catch((e: Error) => console.error(`${name}: sign-in callbacks not updated: ${e.message}`));
          await this.state.write(state);
          await this.writeOverride(name, dir, meta, state.tubs[name]);
          await this.compose(name, dir, state.tubs[name]).up();
        } catch (err) {
          console.error(`could not take tub ${name} off the edge network: ${(err as Error).message}`);
        }
      }
      if (!edge.enabled) {
        await this.sites.detach(edge.network);
        await edge.removeNetwork();
      } else if (movesDashboard && edge.dashboardHost) {
        await edge.publishDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));
        await edge.setRoutes(await this.routes(await this.state.read())).catch(() => undefined);
      }
      return edge.status();
    });
  }
}

function usedBy(state: InstanceState): Partial<Record<ProviderId, string[]>> {
  const out: Partial<Record<ProviderId, string[]>> = {};
  for (const [name, rec] of Object.entries(state.tubs)) {
    if (rec.auth) (out[rec.auth.provider] ??= []).push(name);
  }
  return out;
}

/** A public service's alias on the edge network: tub-<name> for the main one, tub-<name>-<service> for the others. */
export function serviceAlias(tub: string, service: string, main: string): string {
  return service === main ? tubAlias(tub) : `${tubAlias(tub)}-${service.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

/** A service name as it appears in an environment variable: TUB_PUBLIC_URL_<NAME>. */
function envName(service: string): string {
  return service.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

/** Sets these keys in a .env file, replacing earlier values; keeps it private. */
export async function setEnv(file: string, values: Record<string, string>): Promise<void> {
  const lines = (await readText(file)).split('\n').filter((l, i, all) => l !== '' || i < all.length - 1);
  const left = new Map(Object.entries(values));
  const out = lines.map((l) => {
    const k = /^\s*([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1];
    if (k && left.has(k)) {
      const v = left.get(k)!;
      left.delete(k);
      return `${k}=${v}`;
    }
    return l;
  });
  for (const [k, v] of left) out.push(`${k}=${v}`);
  await rm(file, { force: true });
  await writeFile(file, out.join('\n') + '\n', { mode: 0o600 });
}

/** Warns when compose.yaml never passes the provider's credentials to a service. */
async function authWarnings(dir: string, meta: TubMeta, providers: Providers | undefined): Promise<LintIssue[]> {
  if (!meta.auth || !providers) return [];
  const provider = meta.auth.provider === 'default' ? providers.default : meta.auth.provider;
  const text = await readText(path.join(dir, 'compose.yaml'));
  const out: LintIssue[] = [];
  if (!PROVIDER_ENV[provider].some((k) => text.includes(k))) {
    out.push({ level: 'warning', message: `tub.yaml asks for sign-in with ${provider === 'sherlock' ? 'the shebang account' : provider}, but compose.yaml never passes ${PROVIDER_ENV[provider].join(', ')} to a service` });
  }
  return out;
}

/** Warns when compose.yaml never passes a requested service's credentials to a service. */
async function shebangWarnings(dir: string, meta: TubMeta): Promise<LintIssue[]> {
  const text = await readText(path.join(dir, 'compose.yaml'));
  return (meta.shebang ?? [])
    .filter((s) => !SERVICES_ENV[s].some((k) => text.includes(k)))
    .map((s) => ({ level: 'warning' as const, message: `tub.yaml asks for shebang ${s}, but compose.yaml never passes ${SERVICES_ENV[s].join(', ')} to a service` }));
}

/** Whether the tub's own compose.yaml lists networks (or a network mode) for this service. */
/** The networks a service lists in the tub's compose.yaml ([] for none, so `default`), or 'mode' when it sets network_mode. */
async function serviceNetworks(dir: string, service: string): Promise<string[] | 'mode'> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as {
    services?: Record<string, { networks?: string[] | Record<string, unknown>; network_mode?: unknown }>;
  };
  const svc = raw.services?.[service];
  if (svc?.network_mode !== undefined) return 'mode';
  const n = svc?.networks;
  return Array.isArray(n) ? n.map(String) : n && typeof n === 'object' ? Object.keys(n) : [];
}

async function declaresNetworks(dir: string, service: string): Promise<boolean> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as {
    services?: Record<string, { networks?: unknown; network_mode?: unknown }>;
  };
  const svc = raw.services?.[service];
  return svc?.networks !== undefined || svc?.network_mode !== undefined;
}

/** Services in a tub's own compose.yaml that build an image from source. */
async function buildServicesOf(dir: string): Promise<string[]> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as { services?: Record<string, { build?: unknown }> };
  return Object.entries(raw.services ?? {})
    .filter(([, s]) => s && s.build !== undefined)
    .map(([n]) => n);
}

/** The name an image has in the tub's own compose.yaml, used outside tubd. */
async function baseImageName(dir: string, meta: TubMeta, service: string): Promise<string> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as {
    name?: string;
    services?: Record<string, { image?: string }>;
  };
  return raw.services?.[service]?.image ?? `${raw.name ?? meta.name}-${service}`;
}

/**
 * images/<service>.tar for every built service, tagged with the tub's own
 * compose name so `docker compose up` finds it outside tubd. Offline exports
 * also carry every public image as images/pulled-<n>.tar.
 */
async function saveImages(tub: string, dir: string, meta: TubMeta, out: string, offline: boolean, compose: TubCompose) {
  for (const svc of await buildServicesOf(dir)) {
    const base = await baseImageName(dir, meta, svc);
    await run('docker', ['tag', builtImageName(tub, svc), base]);
    await run('docker', ['save', '-o', path.join(out, `${svc}.tar`), base]);
  }
  if (offline) {
    const { pulled } = await compose.images();
    let i = 0;
    for (const img of pulled) await run('docker', ['save', '-o', path.join(out, `pulled-${i++}.tar`), img]);
  }
}

/** Loads images/*.tar; returns service name -> loaded image for <service>.tar files. */
async function loadImages(dir: string): Promise<Map<string, string>> {
  const loaded = new Map<string, string>();
  if (!existsSync(dir)) return loaded;
  for (const f of (await readdir(dir)).filter((f) => f.endsWith('.tar')).sort()) {
    const out = await run('docker', ['load', '-i', path.join(dir, f)]);
    const ref = /Loaded image(?: ID)?: (\S+)/.exec(out)?.[1];
    if (ref && !f.startsWith('pulled-')) loaded.set(f.slice(0, -4), ref);
  }
  return loaded;
}

async function readText(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return '';
  }
}

/** Live values win; keys only the incoming file has are appended. */
export function mergeEnv(live: string, incoming: string): string {
  const key = (l: string) => /^\s*([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1];
  const have = new Set(live.split('\n').map(key).filter(Boolean));
  const added = incoming.split('\n').filter((l) => {
    const k = key(l);
    return k !== undefined && !have.has(k);
  });
  const base = live.endsWith('\n') || live === '' ? live : live + '\n';
  return added.length ? base + added.join('\n') + '\n' : base;
}

/** Sets or clears `icon` and `color` in a tub's tub.yaml, leaving the rest (and its comments) as written. */
async function editLook(dir: string, set: { icon?: string | null; color?: string | null }): Promise<void> {
  const file = path.join(dir, 'tub.yaml');
  const doc = parseDocument(await readFile(file, 'utf8'));
  for (const key of ['icon', 'color'] as const) {
    const v = set[key];
    if (v === undefined) continue;
    if (v === null) doc.delete(key);
    else doc.set(key, v);
  }
  await writeFile(file, doc.toString());
}

/** A branch name git and GitHub both take. */
function checkBranch(branch: string): void {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(branch) || branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.lock') || branch.includes('..') || branch.includes('//')) {
    throw new TubError(400, `${branch} is not a branch name`);
  }
}

/** The tub's folder in a repository, without leading or trailing slashes; '' for the root. */
export function sourceDir(dir: string): string {
  const parts = dir.trim().split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..' || p.startsWith('-') || p === '.git' || /[\\:*?"<>|\0]/.test(p))) throw new TubError(400, 'the folder is a path inside the repository, such as apps/notes');
  return parts.join('/');
}
