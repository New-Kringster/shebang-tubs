// TubStore: every operation tubd performs on tubs. One operation at a time,
// so ports and folders never race.
import { relaySwitches } from './relay/switches.ts';
import { isIPv6 } from 'node:net';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, copyFile, cp, lstat, mkdir, readdir, readFile, readlink, rename, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, parseDocument } from 'yaml';
import { extractTubZip, OUTSIDE_MARK, RUN_GUIDE, tempDir, writeTubZip } from './archive.ts';
import { TubCompose, type ServiceStatus } from './compose.ts';
import { checkOwnFiles, lintFiles, strayFiles } from './compose-files.ts';
import { ImageScans } from './scans.ts';
import { databaseTransfer } from './database.ts';
import { dockerExec, dockerRun, SHELL, type ExecOptions, type ExecResult, type ExecSession } from './terminal.ts';
import { CgroupControl, parseLimits, parseSize, sliceName, type Limits as TubLimits, type SliceUsage } from './limits.ts';
import { DiskControl, type DiskStatus, type MachineDisks, type TubDisk } from './disks.ts';
import type { MobileConnect, MobileStatus } from './mobile.ts';
import { adoptCompose, fixedContainerNames, namedVolumes } from './compose-import.ts';
import { RELAY_DOMAIN, tubAlias, type Edge, type Route, type TunnelStatus } from './edge.ts';
import { normalName } from './names.ts';
import { PROVIDER_ENV, type OldClient, sherlockRedirects, tubAuthUrls, type ProviderId, type Providers, type ProvidersStatus, type ProvidersUpdate, type TestLogin } from './providers.ts';
import { runGuide } from './guide.ts';
import { ICON_COLOR, ICON_MAX_BYTES, ICON_NAME, ICON_TYPES, isIconFile, UPLOADED_ICON, type IconLibrary } from './icons.ts';
import { TubError } from './errors.ts';
import { listDir, readText as readTubFile, writeText as writeTubFile, type FileListing, type FileText } from './files.ts';
import { checkOwn, fixedHostPorts, leavesTub, lintTub, refuse, type ComposeConfig, type LintIssue } from './lint.ts';
import { accountRequired, readMeta, TUB_NAME, type TubMeta } from './meta.ts';
import { Organizer, type Arrangement, type PageOrder } from './organize.ts';
import { BLOCK_BITS, type Cidr, overlaps, parseCidr, SubnetError, Subnets, planNetworks, type NetworkPlan } from './subnets.ts';
import { builtImageName, buildOverride, isMeshImage, MESH_DOCKERFILE, MESH_DOCKERFILE_LOCAL, MESH_LAN_NETWORK, MESH_SERVICE, meshImage, PROJECT_PREFIX, type EdgeAttach, type MeshAttach } from './override.ts';
import { run, unlessMissing } from './run.ts';
import { lookup } from 'node:dns/promises';
import { CADDY_IMAGE, type ProxyInput } from './proxies.ts';
import { buildGraph, pickColor, titleOf, type Graph, type OpenBranch } from './deploy-graph.ts';
import { DeployLogs, type DeployFacts, type DeployWriter, type EndedBranch } from './deploy-log.ts';
import { addressesOf, allocatePort, hostnamesOf, StateFile, takenPorts, type Address, type External, type InstanceState, type PreviewFailure, type Source, type TubRecord } from './state.ts';
import { ownerKnown, syncSuites, type SuiteTub } from './suites.ts';
import { usesHostedRelay } from './relay/dashboard.ts';
import { relayClient } from './relay/client.ts';
import { BETA_NEEDED, SERVICES_ENV, type HubMeshApi, type MeshList, type MeshNode, type RelayCheck, type ShebangServices } from './shebang-services.ts';
import { Projects, type HeadProject, type LocalPart } from './projects.ts';
import { Departures, handshake, prepareGateway, scopeFor, waitForHandshake } from './mesh-switch.ts';
import type { FleetMesh } from './fleet-routing.ts';
import { gatewayAttachment, gatewayPlan, gatewaySupported, keepGateway, removeGatewayLink } from './mesh-gateway.ts';
import { DEFAULT_HEAD_DEVICES, MAX_HEAD_DEVICES, DEFAULT_HEAD_PORT, checkJoinCode, enrollSidecar, joinedHead, OWN_HEAD_SERVER, OWNER, type HeadStatus, type MeshHead } from './mesh-head.ts';
import type { MeshHeadChoice } from './instance.ts';
import type { ServicesConsent } from './consent.ts';
import type { Activity } from './activity.ts';
import { checkRepoName, type CodeAccount, type Pull } from './code-host.ts';
import { editEnv, envView, parseEnv, type EnvView } from './env.ts';
import { AGENT_MS, askedKeys, buildsWith, missingKeys, openSteps, readAnswer, setupOf, wants, type SetupRecord, type SetupStep } from './setup.ts';
import type { SharedKeys, SharedKeyView } from './keys.ts';
import type { SnapshotShelf } from './snapshot-shelf.ts';
import { cronMatches, nextRun, parseCron, TaskRuns, type TaskDecl, type TaskRun } from './tasks.ts';
import { branchPreviewName, checkPreviewSettings, overlayEnv, previewLabel, previewName, wanted, type PreviewInput, type PreviewOf, type PreviewSettings } from './previews.ts';
import { applyPack, usesFrontend, type BuildChoice } from './buildpacks.ts';
import { siteResources, ensureSiteImages, isSiteImage, protectSiteFiles, repairSiteCompose, siteImagesIn, sitesImage, type SitesFrom } from './sites.ts';
import type { HeldPart, Holds } from './parts/hold.ts';
import { NotHere, type WantedPart } from './parts/wanted.ts';
import { Restarts, unnamed, type Reach, type RestartsView } from './parts/restarts.ts';
import { runsShared, SharedSites, SiteCompose, SITE_COMPOSE_MARK } from './shared-sites.ts';
import { Builders } from './builder.ts';
import type { Templates } from './templates.ts';
import type { AlertDesk, AlertLimits } from './alert-desk.ts';
import { statfs } from 'node:fs/promises';
import { History, leftOutNotes, type LeftOut, type Version } from './history.ts';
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
  /** Tests: a stand-in for bcrypt (`caddy hash-password` in Caddy's image). */
  hashPassword?: (password: string) => Promise<string>;
  /** What sites run on (src/sites.ts): the folder with workerd and esbuild, /opt/sites in tubd's image, or the installed parts. */
  sitesBin?: SitesFrom;
  /** Docker Desktop's host network ends at the VM. Publish site ports to the computer instead. */
  siteLoopback?: boolean;
  /** Tests: a stand-in for the shared sites process. */
  sharedSites?: SharedSites;
  /** The app templates catalogue. */
  templates?: Templates;
  /** Where it reports what needs a look (src/alert-desk.ts). */
  alerts?: Pick<AlertDesk, 'emit' | 'resolve' | 'isOpen' | 'limits'>;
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
  /** The owner's GitHub account, for tubs that follow a repository; none while the GitHub feature is off. */
  readonly github?: CodeAccount;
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
  /** Keeps helper containers on the image they run until the owner agrees to a newer one. */
  holds?: Holds;
  /** The mesh gateway's image, which Docker has: the installed part's. Absent, tubd builds one from its bundled sources (tests have none). */
  gatewayImage?: () => Promise<string>;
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
  | { kind: 'shebang' | 'own' | 'join' | 'fleet'; api: HubMeshApi; server: string };

/** An http(s) address with no path, query or fragment, without its trailing slash; a 400 with `why` otherwise. */
function meshEndpoint(host: string, port: number): string {
  return isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
}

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
/** CI asking for a deploy: POST here plus the tub's name, with the tub's hook token. */
export const DEPLOY_HOOK_PREFIX = '/v1/hooks/deploy/';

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
  /** false: no snapshot of the data first. */
  snapshot?: boolean;
  /** Why the snapshot before it is taken. */
  reason?: SnapshotReason;
  /** How to build it when the folder has no compose file. */
  build?: BuildChoice;
  /** A preview: .env.preview is laid over .env, and the tub remembers the pull request or branch. */
  preview?: PreviewOf;
  /** Where the code came from, for the deploy graph. */
  facts?: DeployFacts;
  /** Images kept from an earlier deploy of the same code (a revert): service -> image, used instead of building. */
  images?: Map<string, string>;
  /** Build without the layer cache, pulling base images again. */
  noCache?: boolean;
  /** Pull the images of services that aren't built (a newer :latest pushed by CI). */
  pull?: boolean;
  /** Written by someone else, or known not to be. Left out: as it was. */
  outside?: boolean;
  /** Ask everything in its setup before the first start, not only what it can't start without. */
  askFirst?: boolean;
  /** Data that comes with it (a restore): checked with that .env, and put in place only once nothing can refuse the version. */
  data?: RestoredData;
  /** Whoever asked for it raises the alert when it fails: there is more to say (settle). */
  quiet?: boolean;
  /** The template it comes from: marked tested once it is up. */
  template?: string;
  /** A part of tubd that is still being downloaded is no failure: it is deployed again once that is here (launch). */
  waits?: boolean;
}

/** A snapshot's data, on its way back into a tub. */
interface RestoredData {
  /** The .env the tub will have. */
  env: string;
  /**
   * Stops the tub and swaps its data for the snapshot's. Resolves to the snapshot of what was there, taken just before.
   * `check` gets a folder with the data that comes in, before anything goes: it may add the rest of the tub, and refuse.
   */
  put(check: (tree: string) => Promise<void>): Promise<string | undefined>;
  /** The deploy failed: puts the tub back as it was before put(). `started`: its version may have containers by now. Resolves to the error to give, which says so. */
  back(err: unknown, started: boolean): Promise<unknown>;
}

/** A tub before a restore, to go back to if that fails. */
interface Before {
  rec: TubRecord;
  head?: string;
  deployment?: Deployment;
  /** The images it built, by id: a build of another version takes over their names. */
  images: Map<string, string>;
  putOverrideBack(): Promise<void>;
  /** A folder for its code, while the snapshot's is tried. */
  code: string;
  /** The snapshot of its data. */
  safety?: string;
  /** What of its data that one goes without (export.exclude): once swapped, there is no way back to it. */
  leftOut?: string[];
  /** tubd began to restart it and was cut short (restartMark). It may be off by now, and still counts as running. */
  cutShort?: boolean;
  ran?: boolean;
  /** How far the restore got. */
  stopped?: boolean;
  dataGone?: boolean;
  codeGone?: boolean;
}

/** What to preview: a pull request, or a branch by name. */
interface PreviewTarget {
  branch: string;
  sha: string;
  pr?: number;
  title?: string;
  url?: string;
  author?: string;
  fork?: boolean;
  /** Only one that is still there: a preview stopped meanwhile stays stopped. */
  update?: boolean;
}
const targetOf = (p: Pull): PreviewTarget => ({ branch: p.branch, sha: p.sha, pr: p.number, title: p.title, url: p.url, author: p.author, fork: p.fork });

interface PreviewDeploy {
  name: string;
  deploy: DeployResult;
  seeded?: PreviewOf['seeded'];
  address?: string;
  warnings: string[];
}

/** How a branch's preview ended. `held`: what the tub runs already has its commits. */
type Ending = Pick<EndedBranch, 'how' | 'at'> & Partial<Pick<EndedBranch, 'pr' | 'url'>> & { held?: boolean };

/** A preview that never ran, as a branch that ended. */
const endedOf = (key: string, f: PreviewFailure): Omit<EndedBranch, 'how' | 'at'> =>
  ({ tub: f.tub!, branch: f.branch ?? `#${key}`, ...(f.pr ? { pr: f.pr } : {}), ...(f.url ? { url: f.url } : {}), ...(f.fork ? { fork: true } : {}) });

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
  /** What its owner still has to set up. hold: it starts after that. */
  setup?: { hold: boolean; steps: { type: SetupStep['type']; title: string; keys?: string[]; required?: true }[] };
}

/** The repository a tub follows, as the dashboard shows it. */
export interface SourceInfo extends Source {
  htmlUrl: string;
  /** GitHub reports pushes at once (a webhook); otherwise tubd asks every minute. */
  webhook: boolean;
}

export interface TubInfo {
  site?: Awaited<ReturnType<typeof siteResources>>;
  name: string;
  port?: number;
  /** On the LAN, through the port tubd assigned. */
  url?: string;
  /** The tub that this one is a preview of. */
  previewOf?: string;
  domain?: string;
  /** https://<domain>, when the tub has a public address. */
  publicUrl?: string;
  /** A verified additional web address served by a fleet leader. */
  leaderUrl?: string;
  /** Each public service, main first: its LAN address and its public addresses. */
  publics?: { service: string; port: number; hostPort?: number; url?: string; addresses: string[] }[];
  /** Addresses that are paused: kept, but offline until resumed. */
  paused?: string[];
  /** A deploy hook for CI is set (its token was shown once). */
  hook?: { since: string };
  /** A password in front of the public addresses: who signs in (never the password). */
  gate?: { user: string; since: string };
  /** Down for maintenance: the public addresses show a 503 page. */
  maintenance?: { message?: string; since: string };
  redirect?: { from: string; to: string };
  /** Ways in that were set up outside tubd (a reverse proxy, a port forward), each with the service it reaches. */
  external?: { url: string; via?: string; service: string }[];
  /** The tub's icon from the public library (GET /v1/icons/<name>.svg). */
  icon?: string;
  /** The tub's own icon image, when it has one. */
  iconUrl?: string;
  /** The icon's colour, #rrggbb. */
  color?: string;
  /** Without an icon of its own: the known app it runs, whose logo it shows (/template-icons/<app>.png). */
  app?: string;
  /** The sign-in provider tubd gave the tub credentials for. */
  authProvider?: ProviderId;
  /** The tub has a Clerk application of its own that the owner can claim into their Clerk account. */
  authClaimable?: boolean;
  /** Its owner has something to set up. hold: it starts after that. update: a new version waits for it. */
  setup?: { hold: boolean; update?: boolean; later?: boolean; /** Why it did not start after its last answer. */ failed?: string };
  /** The tub's app on shebang services (MQTT, TURN), by id. */
  shebangApp?: string;
  /** On the owner's tubs mesh: the hostname its sidecar reports (it answers at <hostname>.tubs.internal). */
  mesh?: string;
  /** The service that shares the mesh address, including private project parts. */
  meshService?: string;
  /** Requested membership, even when the instance switch is off. */
  meshWanted?: boolean;
  /** The owner kept it off the mesh. */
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
  /** Requested private network mode and the managed IPv4 allocations, including compatibility bridges. */
  network?: TubMeta['network'];
  subnets?: Record<string, string>;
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

/**
 * The service a tub's mesh sidecar shares its network with: the main public
 * one, or for a part of a project with none (a database) its first service.
 */
async function meshService(dir: string, meta: TubMeta): Promise<string | undefined> {
  return meta.public?.service ?? (meta.project ? (await serviceNames(dir))[0] : undefined);
}

// Older records cannot distinguish a manual join from an automatic one.
// Keep active connections, but never infer need from a port or project.
export function meshRequested(rec: Pick<TubRecord, 'meshWanted' | 'meshOff' | 'mesh'>): boolean {
  return !rec.meshOff && !!(rec.meshWanted || rec.mesh);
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
  /** setup: it waits for its owner to set it up, or to start it if it was stopped after that. */
  state: 'healthy' | 'failed' | 'timeout' | 'setup';
  /** The service that failed. */
  service?: string;
  reason?: string;
  services: { service: string; state: string; health: string; exitCode: number }[];
  /** The failed service's last lines. */
  logs?: string;
  ms: number;
}

export interface TubStats {
  rxBytes?: number;
  txBytes?: number;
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
  /** Each core over the same sample, 0-100; left out when it can't be read. */
  cores?: number[];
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

interface CpuTime { idle: number; total: number }
const busy = (a: CpuTime, b: CpuTime) => round(100 * (1 - (b.idle - a.idle) / (b.total - a.total)));

/** /proc/stat: the time spent since boot, for the whole machine and for each core by its number. */
export function cpuLines(stat: string): { all?: CpuTime; cores: Map<string, CpuTime> } {
  let all: CpuTime | undefined;
  const cores = new Map<string, CpuTime>();
  for (const line of stat.split('\n')) {
    const [name = '', ...rest] = line.trim().split(/\s+/);
    if (!/^cpu\d*$/.test(name) || rest.length < 4) continue;
    const n = rest.map(Number);
    const time = { idle: n[3]! + (n[4] ?? 0), total: n.reduce((x, y) => x + y, 0) };
    if (name === 'cpu') all = time;
    else cores.set(name, time);
  }
  return { all, cores };
}

/** How busy each core was between two readings. A core whose clock did not move was asleep. */
export function coresBusy(a: Map<string, CpuTime>, b: Map<string, CpuTime>): number[] | undefined {
  const out: number[] = [];
  for (const [name, now] of b) {
    const before = a.get(name);
    if (!before) continue;
    out.push(now.total > before.total ? Math.min(100, Math.max(0, busy(before, now))) : 0);
  }
  return out.length ? out : undefined;
}

async function machineStats(dir: string): Promise<MachineStats> {
  const os = await import('node:os');
  const { statfs } = await import('node:fs/promises');
  const cpuTimes = async () => cpuLines(await readFile('/proc/stat', 'utf8').catch(() => ''));
  const a = await cpuTimes();
  await new Promise((r) => setTimeout(r, 250));
  const b = await cpuTimes();
  const cores = coresBusy(a.cores, b.cores);
  const mem = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(mem)?.[1] ?? NaN) * 1024;
  const fs = await statfs(dir).catch(() => undefined);
  const up = Number((await readFile('/proc/uptime', 'utf8').catch(() => '')).split(' ')[0]);
  return {
    cpus: os.availableParallelism(),
    cpuPercent: a.all && b.all && b.all.total > a.all.total ? busy(a.all, b.all) : null,
    ...(cores ? { cores } : {}),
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
  kind: 'tubd' | 'cloudflared' | 'frpc' | 'mesh' | 'other';
  /** What it does, in a few words. */
  label: string;
  image: string;
  /** running, exited, restarting, ... */
  state: string;
  /** Docker's own words: "Up 3 hours", "Exited (1) 2 minutes ago". */
  status: string;
  createdAt?: string;
}

function coreView(r: Record<string, unknown>, self: string | undefined, mesh = false): CoreContainer {
  const id = String(r.Names ?? r.ID ?? '');
  const image = String(r.Image ?? '');
  const kind: CoreContainer['kind'] = mesh ? 'mesh' : self && String(r.ID ?? '').startsWith(self) ? 'tubd' : /cloudflared/.test(image) ? 'cloudflared' : /frpc/.test(image) ? 'frpc' : 'other';
  const label = { mesh: 'WireGuard agent for this mesh head', tubd: 'The tubs daemon: dashboard, API and every tub', cloudflared: 'Cloudflare Tunnel connector: your own domain', frpc: 'tubs.dev relay connector', other: 'Started by tubd' }[kind];
  return { id, kind, label, image, state: String(r.State ?? ''), status: String(r.Status ?? ''), ...(r.CreatedAt ? { createdAt: String(r.CreatedAt) } : {}) };
}

/** Kept in place when a deploy replaces a tub's code. */
const KEEP_ON_UPDATE = new Set(['data', 'restore', '.env']);
/** What a template export leaves out: everything but the code. */
const TEMPLATE_LEAVES_OUT = ['data', 'restore', '.env', DEPLOYMENT_FILE];

type HubRecord = NonNullable<NonNullable<TubRecord['mesh']>['hub']>;
type DockerNetworks = Awaited<ReturnType<Subnets['dockerNetworks']>>;
/** Where planOverride gets what a tub's override names: made for it, or only looked up. */
interface OverrideSources {
  deployment(): Promise<Deployment>;
  /** The edge network's name. */
  edge(): Promise<string>;
  hub(mesh: MeshAttach, hub: HubRecord): Promise<MeshAttach['hub']>;
  subnets(plan: NetworkPlan): Promise<Record<string, string>>;
}

export class TubStore {
  readonly tubsDir: string;
  readonly stateDir: string;
  private readonly scans: ImageScans;
  private readonly cfg: StoreConfig;
  /** Files-only sites, served together by one workerd (src/shared-sites.ts). */
  readonly sites: SharedSites;
  /** This instance's own relay (src/relay/dashboard.ts), whose restarts wait with the others. */
  relay?: { reach(): Promise<{ elsewhere: boolean; apps: boolean; ports: number[] }>; checkImages(): Promise<void>; update(): Promise<void> };
  private readonly restarts?: Restarts;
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
  /** Who is told about each new snapshot. */
  private readonly takers = new Set<(tub: string, id: string) => void>();
  private readonly builders: Pick<Builders, 'forFrontends'>;
  /** Tags and groups, apart from state.json. */
  private readonly organizer: Organizer;
  /** Projects across instances: told to the mesh head, listed for the project view. */
  readonly projects: Projects;
  /** Bringing every tub in line with the instance's mesh switch. */
  private meshSync: MeshSync = { running: false, done: 0, total: 0, errors: {} };
  private meshSyncing?: Promise<void>;
  private meshAgain = false;
  private fleetMesh?: FleetMesh;
  private managedFleet?: 'direct' | 'connect';
  private withdrawing = false;
  setFleetSource(source?: 'direct' | 'connect') {
    const old = this.managedFleet;
    this.managedFleet = source;
    if (!old || source || !this.usesFleetMesh) return;
    // Clearing a grant is different from a failed heartbeat. A former
    // fleet's sidecars must not be silently moved onto a legacy account.
    this.fleetMesh = undefined;
    this.withdrawing = true;
    void this.withdrawFleet().catch(() => { /* Recheck on restart. */ });
  }
  private async withdrawFleet() {
    try {
      const state = await this.state.read();
      if (this.managedFleet || !this.usesFleetMesh ||
          !Object.values(state.tubs).some(rec => rec.mesh?.fleet)) return;
      await this.cfg.instance?.set({ mesh: false });
      await this.syncMesh();
    } finally { this.withdrawing = false; }
  }
  fleetAddress?: (name: string, createdAt: string, domain?: string) => string | undefined;
  private departures: Departures;
  private discoveryPending = false;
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
    this.scans = new ImageScans(this.stateDir);
    this.departures = new Departures(this.stateDir);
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
    this.sites = cfg.sharedSites ?? new SharedSites({ stateDir: this.stateDir, binDir: cfg.sitesBin, loopback: cfg.siteLoopback, holds: cfg.holds, container: () => `tubd-${cfg.edge?.instanceId || 'local'}-sites` });
    if (cfg.disks) this.snapshots.removeSubvolume = (dir) => cfg.disks!.deleteSnapshot(dir);
    if (cfg.holds) this.restarts = this.restartParts(cfg.holds);
  }

  async init(): Promise<void> {
    for (const d of [this.tubsDir, this.stateDir, path.join(this.stateDir, 'overrides'), path.join(this.stateDir, 'staging')]) {
      await mkdir(d, { recursive: true });
    }
    await this.snapshots.init();
    await this.deploys.init();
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
  /** tubd's part of the tub's Compose files. A version being checked has its own: a refused one must not change what runs. */
  private overrideFile(name: string, dir = this.tubDir(name)): string {
    return path.join(this.stateDir, 'overrides', dir === this.tubDir(name) ? `${name}.yaml` : `${name}.next.yaml`);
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

  private compose(name: string, dir: string, rec: Partial<TubRecord> | undefined, extra: Record<string, string> = {}): TubCompose {
    const d = this.deployments.get(name);
    const env: Record<string, string> = { ...(d ? deploymentEnv(d) : {}), ...extra };
    const url = this.publicUrl(rec);
    if (url) {
      env.TUB_PUBLIC_URL = url;
      env.TUB_PUBLIC_HOST = new URL(url).host;
      env.TUB_PUBLIC_PATH = new URL(url).pathname;
    }
    // Every address, and each other public service's own, for compose.yaml to pass on.
    const all = hostnamesOf(rec).map((h) => `https://${h}`);
    if (all.length) env.TUB_PUBLIC_URLS = all.join(',');
    for (const [svc, port] of Object.entries(rec?.ports ?? {})) {
      const host = rec?.addresses?.find((a) => a.service === svc)?.host;
      env[`TUB_PUBLIC_URL_${envName(svc)}`] = host ? `https://${host}` : this.url(port)!;
      env[`TUB_PUBLIC_HOST_${envName(svc)}`] = host ? new URL('https://' + host).host : `${this.cfg.hostAddress}:${port}`;
      env[`TUB_PUBLIC_PATH_${envName(svc)}`] = host ? new URL('https://' + host).pathname : '/';
    }
    const file = path.join(dir, 'compose.yaml');
    const opts = {
      beforeUp: () => ensureSiteImages(file, this.cfg.sitesBin, name),
      replanSubnets: async (output: string) => {
        if (!this.cfg.subnets || !rec?.subnets || dir !== this.tubDir(name)) return false;
        // Docker reserves an IPAM block before its network is visible to inspect.
        // Exclude that block even if the competing create is still in flight.
        const failed = /failed to create network (\S+?):?\s.*(?:pool overlaps|overlaps with other one)/i.exec(output)?.[1];
        const entry = Object.entries(rec.subnets).find(([net]) => failed === `${PROJECT_PREFIX}${name}_${net}`);
        if (!entry) return false;
        const [net, conflict] = entry;
        await this.writeOverride(name, dir, await readMeta(dir), rec, conflict);
        return !!rec.subnets?.[net] && rec.subnets[net] !== conflict;
      },
    };
    // The site pack's own compose file: a files-only site runs in the shared workerd instead.
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      // No compose file yet (a tub being made): plain compose.
    }
    if (text.startsWith(SITE_COMPOSE_MARK) || this.sites.has(name)) {
      env.TUBD_SITE_USER = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
      const site = new SiteCompose({ name, dir, port: rec?.port, own: !!rec?.mesh || !text.startsWith(SITE_COMPOSE_MARK), shared: this.sites }, name, dir, this.overrideFile(name, dir), env, opts);
      site.held = !!rec?.setup?.hold;
      return site;
    }
    const compose = new TubCompose(name, dir, this.overrideFile(name, dir), env, opts);
    compose.held = !!rec?.setup?.hold;
    return compose;
  }

  /** Starts the shared sites process if any files-only site should be open; forgets sites whose tubs are gone or wait for their owner. */
  async startSites(): Promise<void> {
    const { tubs } = await this.state.read();
    await this.sites.init((name) => name in tubs && !tubs[name]!.setup?.hold);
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
      ...(meta.relay ? { relay: meta.relay } : {}),
      timezone: this.zone(),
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

  /** Writes tubd's compose override for the tub in `dir`, and its deployment.yaml. Returns the image of its sidecar on a hub. */
  private async writeOverride(name: string, dir: string, meta: TubMeta, rec: Partial<TubRecord>, conflict?: string, preflight = false): Promise<string | undefined> {
    const { text, image } = await this.planOverride(name, dir, meta, rec, {
      deployment: () => this.writeDeploymentFile(name, dir, meta, rec),
      edge: async () => {
        const e = this.requireEdge();
        await e.ensureNetwork();
        return e.network;
      },
      hub: (mesh, hub) => this.attachHub(name, mesh, hub, preflight),
      subnets: (plan) => this.tubSubnets(name, dir, rec, plan, conflict),
    });
    if (dir === this.tubDir(name)) await this.volumeDirs(name, dir);
    await writeFile(this.overrideFile(name, dir), text);
    return image;
  }

  /** The compose override for the tub in `dir`. Whether that makes what the override names is up to `from`. */
  private async planOverride(name: string, dir: string, meta: TubMeta, rec: Partial<TubRecord>, from: OverrideSources): Promise<{ text: string; image?: string }> {
    const d = await from.deployment();
    const readers = [...new Set([...(await buildServicesOf(dir)), ...meta.publics.map((p) => p.service)])];
    let edge: EdgeAttach | undefined;
    const main = meta.public?.service;
    // Only public services with an address join the edge network.
    const reached = new Set(main ? addressesOf(rec, main).map((a) => a.service) : []);
    if (reached.size) {
      const network = await from.edge();
      const services = new Map<string, { aliases: string[]; keepDefault: boolean }>();
      for (const p of meta.publics) {
        if (!reached.has(p.service)) continue;
        services.set(p.service, { aliases: [serviceAlias(name, p.service, main!)], keepDefault: !(await declaresNetworks(dir, p.service)) });
      }
      edge = { network, services };
    }
    let mesh: MeshAttach | undefined;
    const meshMain = rec.mesh ? await meshService(dir, meta) : undefined;
    if (rec.mesh && meshMain) {
      const nets = await serviceNetworks(dir, meshMain);
      if (nets === 'mode') console.error(`${name}: ${meshMain} sets its own network_mode, so it can't go on the mesh`);
      else {
        mesh = { service: meshMain, hostname: rec.mesh.hostname, loginServer: rec.mesh.loginServer, stateDir: this.meshDir(name, rec.mesh), networks: nets };
        if (rec.mesh.hub) mesh.hub = await from.hub(mesh, rec.mesh.hub);
      }
    }
    const volumes = (await this.volumeNames(dir)).map((v) => ({ name: v, device: path.join(this.tubDir(name), 'data', 'volumes', v) }));
    const cgroup = rec.limits?.mode === 'container' ? { limits: rec.limits, services: await serviceNames(dir) }
      : rec.limits && rec.limits.mode !== 'off' && (await this.cfg.cgroups?.supported())?.ok ? { slice: sliceName(PROJECT_PREFIX, name), services: await serviceNames(dir) } : undefined;
    const ports = this.hostPorts(meta, rec);
    const composeText = await readFile(path.join(dir, 'compose.yaml'), 'utf8');
    const published = new Set([...ports.keys()].filter(s => !edge?.services.has(s)));
    // A private project part still needs an outbound route to the head. The
    // shared mesh LAN is WireGuard-only and must never be its default route.
    if (mesh && !edge?.services.has(mesh.service)) published.add(mesh.service);
    let plan: NetworkPlan;
    try {
      plan = planNetworks(parse(composeText), meta.network, published);
    } catch (err) {
      if (err instanceof SubnetError) throw new TubError(400, err.message);
      throw err;
    }
    const subnets = await from.subnets(plan);
    const text = buildOverride(name, ports, await buildServicesOf(dir), edge, { services: readers, mount: DEPLOYMENT_MOUNT, hash: placeHash(d) }, mesh, volumes, cgroup, subnets, plan);
    return { text, image: mesh?.hub?.image };
  }

  private get gatewayOptions() {
    return { holds: this.cfg.holds, image: this.cfg.gatewayImage };
  }

  /** Puts a tub's sidecar on the hub: through the gateway where the head knows it, else on networks of its own. */
  private async attachHub(name: string, mesh: MeshAttach, hub: HubRecord, preflight: boolean): Promise<MeshAttach['hub']> {
    const root = path.dirname(mesh.stateDir), uplink = path.join(mesh.stateDir, 'uplink.json');
    if (this.cfg.subnets && await gatewaySupported(mesh.loginServer, existsSync(uplink))) {
      const recorded = Object.values((await this.state.read()).tubs).flatMap(r => Object.values(r.subnets ?? {}));
      const attached = await gatewayAttachment(root, name, mesh.loginServer, this.cfg.subnets, recorded, hub.head, this.gatewayOptions);
      if (preflight && attached.gateway) await prepareGateway(mesh.stateDir, attached.gateway);
      return attached;
    }
    if (existsSync(uplink)) {
      await rm(uplink, { force: true });
      await removeGatewayLink(root, name, this.cfg.holds);
    }
    const lan = await this.meshLan();
    return this.ownNetworks(hub, lan, await this.sidecarImage(name, this.meshImage(hub.client)));
  }

  /** attachHub's answer without making anything, as if nothing waited for the owner. */
  private async plannedHub(name: string, mesh: MeshAttach, hub: HubRecord): Promise<MeshAttach['hub']> {
    if (this.cfg.subnets && await gatewaySupported(mesh.loginServer, existsSync(path.join(mesh.stateDir, 'uplink.json')))) {
      return gatewayPlan(path.dirname(mesh.stateDir), name, this.gatewayOptions);
    }
    return this.ownNetworks(hub, await this.meshLan(false), await this.sidecarImage(name, this.meshBuild(hub.client).then((b) => b.tag)));
  }

  /** The wanted image for a sidecar without the gateway or, while the clients are missing, the one its container has. */
  private async sidecarImage(name: string, wanted: Promise<string>): Promise<string> {
    try {
      return await wanted;
    } catch (err) {
      if (!(err instanceof NotHere)) throw err;
      const image = (await run('docker', ['inspect', '--format', '{{.Config.Image}}', `${PROJECT_PREFIX}${name}-${MESH_SERVICE}-1`]).catch(unlessMissing)).trim();
      // The gateway's sidecars run another program.
      if (!isMeshImage(image)) throw err;
      return image;
    }
  }

  private async ownNetworks(hub: HubRecord, lan: Awaited<ReturnType<TubStore['meshLan']>>, image: string): Promise<MeshAttach['hub']> {
    const head = hub.head;
    const subnet = head && await this.bridgeSubnet(head.network);
    if (head && !subnet) throw new TubError(503, 'Cannot identify the local mesh head network. Check the head before starting this tub.');
    return { image, ...(lan ? { lan } : {}), ...(head && subnet ? { head: { ...head, subnet } } : {}) };
  }

  /**
   * The subnets the tub's own networks have, and the networks that still need one. A subnet
   * another network took meanwhile (another instance here) doesn't count. Writes nothing;
   * `range` is tubd's, when it is known.
   */
  private async knownSubnets(name: string, rec: Partial<TubRecord>, plan: NetworkPlan, range: () => Promise<Cidr | undefined>, networks: () => Promise<DockerNetworks>, conflict?: string) {
    const nets = plan.ipv4;
    const compatibility = new Set(Array.from(plan.compatibility.values(), c => c.network));
    const bits = (net: string): 26 | 29 => compatibility.has(net) ? 29 : BLOCK_BITS;
    // What the state file holds wins: a caller may hold a copy of the record read before another
    // writeOverride gave it subnets, and would otherwise hand out new ones (and recreate the network).
    const saved = { ...(rec.subnets ?? {}), ...((await this.state.read()).tubs[name]?.subnets ?? {}) };
    const have: Record<string, string> = {};
    for (const n of nets) if (saved[n] && saved[n] !== conflict && parseCidr(saved[n]!).bits === bits(n)) have[n] = saved[n]!;
    if (Object.keys(have).length) {
      const mine = `${PROJECT_PREFIX}${name}_`;
      const others = (await networks()).filter((x) => !x.name.startsWith(mine));
      for (const [n, s] of Object.entries(have)) if (others.some((o) => overlaps(parseCidr(o.subnet), parseCidr(s)))) delete have[n];
    }
    let missing = nets.filter((n) => !have[n]);
    if (missing.length) {
      // A network of the tub's own that already has a block from the range (a record lost, say): keep it.
      const from = await range();
      const own = await networks();
      for (const n of missing) {
        const found = own.find((x) => x.name === `${PROJECT_PREFIX}${name}_${n}`);
        if (from && found && found.subnet !== conflict && parseCidr(found.subnet).bits === bits(n) && overlaps(from, parseCidr(found.subnet))) have[n] = found.subnet;
      }
      missing = nets.filter((n) => !have[n]);
    }
    return { have, missing, bits };
  }

  /**
   * The subnet of each of the tub's own networks: the ones it has, else new /26s, kept in the
   * tub's record. One another network took meanwhile (another instance here) is replaced.
   */
  private async tubSubnets(name: string, dir: string, rec: Partial<TubRecord>, plan: NetworkPlan, conflict?: string): Promise<Record<string, string>> {
    const sn = this.cfg.subnets;
    if (!sn || (await runsShared(dir))) return {};
    const { have, missing, bits } = await this.knownSubnets(name, rec, plan, () => sn.range(), () => sn.dockerNetworks(), conflict);
    if (missing.length) {
      const state = await this.state.read();
      const recorded = Object.entries(state.tubs).filter(([n]) => n !== name).flatMap(([, r]) => Object.values(r.subnets ?? {}));
      if (conflict) recorded.push(conflict);
      try {
        for (const n of missing) have[n] = await sn.allocate([...recorded, ...Object.values(have)], bits(n));
      } catch (err) {
        // A later allocation may fail after one or more smaller blocks were reserved.
        for (const n of missing) if (have[n]) sn.settle(have[n]!);
        if (err instanceof SubnetError) throw new TubError(507, err.message);
        throw err;
      }
    }
    const same = JSON.stringify(have) === JSON.stringify(rec.subnets ?? {});
    if (!same) {
      this.lastNetworks = undefined;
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

  /** Whether a network of the tub's exists on another subnet than these: only a restart moves it. */
  private onOldNetwork(name: string, subnets: Record<string, string>, networks: DockerNetworks): boolean {
    return Object.entries(subnets).some(([n, subnet]) => {
      const own = networks.filter((x) => x.name === `${PROJECT_PREFIX}${name}_${n}`);
      return own.length > 0 && !own.some((x) => x.subnet === subnet);
    });
  }

  /**
   * Moves these tubs from networks Docker sized onto small ones of tubd's, one at a time, so
   * Docker's pools fill up no more. Only running tubs: each is brought up again (Compose recreates
   * its network: a few seconds). A stopped one moves when it next starts; a paused one is left alone.
   */
  private async moveNetworks(names: string[], one = unnamed): Promise<void> {
    const sn = this.cfg.subnets;
    if (!sn) return;
    for (const name of names) {
      if ((await this.state.read()).tubs[name]?.mesh?.hub) {
        // Its sidecar and its bridges change together.
        await this.refreshHubSidecars([name], one);
        continue;
      }
      await this.busy(name, 'moving to a smaller network', () => one(name, async () => {
        const rec = (await this.state.read()).tubs[name];
        const dir = this.tubDir(name);
        if (!rec || rec.setup?.hold || await runsShared(dir)) return;
        const mark = this.restartMark(name, rec);
        const resuming = existsSync(mark);
        const before = JSON.stringify(rec.subnets ?? {});
        const services = await this.compose(name, dir, rec).ps();
        if (services.some((s) => s.state === 'paused') || (!resuming && !services.some((s) => s.state === 'running'))) return;
        await this.writeOverride(name, dir, await readMeta(dir), rec);
        if (!resuming && JSON.stringify(rec.subnets ?? {}) === before && !this.onOldNetwork(name, rec.subnets ?? {}, await sn.dockerNetworks())) return;
        await writeFile(mark, '', { mode: 0o600 });
        await this.compose(name, dir, rec).up(resuming ? { repair: true } : {});
        await rm(mark, { force: true });
        console.error(`${name}: moved to ${Object.entries(rec.subnets ?? {}).map(([n, s]) => `${n} ${s}`).join(', ')}`);
      })).catch((err: Error) => {
        throw new TubError(502, `${name}: ${err.message}`);
      });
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

  /** The tag of the shebang-mesh sidecar's image for a client build. */
  private async meshBuild(client: { url: string; sha256: string }): Promise<{ tag: string; local?: string; sha256: string }> {
    const local = client.url.startsWith('local:') ? client.url.slice('local:'.length) : undefined;
    // A locally enrolled tub keeps its identity across upgrades. Rebuild from
    // this tubd's bundled client, even after the old Docker image is pruned.
    // Remote head downloads stay pinned to the checksum from enrollment.
    // Throws while they are missing: what it enrolled with can be older than what it runs.
    if (local) void this.cfg.meshHead?.clientDir;
    const sha256 = local && this.cfg.meshHead ? (await this.cfg.meshHead.builds.get())[local] ?? client.sha256 : client.sha256;
    return { tag: meshImage(sha256, !!local), local, sha256 };
  }

  /** The shebang-mesh sidecar's image for a client build, built here the first time (docker build reads no folder). */
  private async meshImage(client: { url: string; sha256: string }): Promise<string> {
    const { tag, local, sha256 } = await this.meshBuild(client);
    const have = await run('docker', ['image', 'inspect', '--format', '{{.Id}}', tag]).then(() => true, () => false);
    if (have) return tag;
    // The instance's own head: the build in tubd's image, sent as the build's only file.
    if (local) {
      if (!this.cfg.meshHead || !/^shebang-mesh-linux-[a-z0-9]+$/.test(local)) throw new TubError(501, `no ${local} in this tubd`);
      await run('docker', ['build', '-q', '-t', tag, '--build-arg', `FILE=${local}`, '--build-arg', `SUM=${sha256}`, '-f', '-', path.join(this.cfg.meshHead.clientDir)], { input: MESH_DOCKERFILE_LOCAL });
    } else {
      await run('docker', ['build', '-q', '-t', tag, '--build-arg', `URL=${client.url}`, '--build-arg', `SUM=${client.sha256}`, '-'], { input: MESH_DOCKERFILE });
    }
    return tag;
  }

  private bridgeSubnet(network: string): Promise<string | undefined> {
    return run('docker', ['network', 'inspect', '--format', '{{range .IPAM.Config}}{{.Subnet}} {{end}}', network]).then((out) => out.split(/\s+/).find((x) => /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(x)));
  }

  /**
   * The host's shared sidecar network (MESH_LAN_NETWORK), made the first time, and its subnet,
   * which the sidecar closes to all but WireGuard. Left in place once made: other instances on
   * the host may use it. Without it the tubs still reach each other, through the hub. Without
   * `make`, only its subnet if it is there.
   */
  private async meshLan(make = true): Promise<{ network: string; subnet: string } | undefined> {
    const subnet = () => this.bridgeSubnet(MESH_LAN_NETWORK);
    try {
      // gw_priority (which keeps the default route off it) needs Docker 28, API 1.48.
      const api = (await run('docker', ['version', '--format', '{{.Server.APIVersion}}'])).trim().split('.').map(Number);
      if (!(api[0]! > 1 || (api[0] === 1 && api[1]! >= 48))) return undefined;
      let found = await subnet().catch(() => undefined);
      if (!found && make) {
        await run('docker', ['network', 'create', ...(process.env.TUBD_MESH_IPV6 === '1' ? ['--ipv6'] : []), '--label', 'tubd.mesh-lan=1', MESH_LAN_NETWORK]).catch(() => undefined); // another instance may have just made it
        found = await subnet();
      }
      return found ? { network: MESH_LAN_NETWORK, subnet: found } : undefined;
    } catch (err) {
      console.error(`mesh: no ${MESH_LAN_NETWORK} network (${(err as Error).message}); tubs on this host meet through the hub`);
      return undefined;
    }
  }

  /** Where a tub's mesh sidecar keeps its Tailscale state: under the state folder, which has the same path on the host. */
  private meshDir(name: string, mesh?: { scope?: string }): string {
    const scope = mesh?.scope;
    if (scope && !/^[a-f0-9]{24}$/.test(scope)) throw new TubError(409, 'Check the local Mesh state.');
    return path.join(this.stateDir, scope ? 'mesh-' + scope : 'mesh', name);
  }

  private meshRefreshFile(name: string, mesh?: { scope?: string }): string {
    return path.join(this.meshDir(name, mesh), 'refresh-pending');
  }

  /** There while tubd itself restarts the tub: left behind, the restart was cut short and may be resumed. */
  private restartMark(name: string, rec: Partial<TubRecord> | undefined): string {
    return rec?.mesh?.hub ? this.meshRefreshFile(name, rec.mesh) : path.join(this.stateDir, 'overrides', `${name}.restart`);
  }

  /** What a tub reports to the mesh: <tub>-<instance>, one DNS label. */
  private meshHostname(name: string): string {
    const inst = this.dashboardAddress().name;
    return `${name}-${inst}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 63).replace(/-+$/, '');
  }

  /** Hosted MESH needs a connected account. Legacy mesh and app services also require beta access. */
  private meshServices(forMesh = true, hosted = forMesh && this.useHostedHub) {
    if (forMesh && this.cfg.consent?.disabled?.includes('mesh')) throw new TubError(409, 'Turn on Shebang MESH in Shebang services first.');
    const svc = this.cfg.shebang;
    if (!svc) throw new TubError(501, 'this tubd was started without shebang services');
    if (!this.cfg.consent?.agreed || !svc.connected) throw new TubError(409, 'tubs mesh is a Shebang service: agree to Shebang services and connect your shebang account first');
    if (!hosted && !svc.beta) throw new TubError(403, BETA_NEEDED);
    return svc;
  }

  /**
   * Where this instance puts tubs (Fleet > Network): its own head, another head
   * it joined with a code, or shebang's (the hub with TUBD_MESH=hub, else the
   * tubs mesh). Shebang's need the services agreed to and connected; a 409 says so.
   */
  // Only the automatically selected path may change. Never overwrite
  // the owner's explicit head or turn on a disabled Mesh.
  get usesFleetMesh() {
    const choice = this.cfg.instance?.meshHead;
    return (!choice || choice.kind === 'shebang') && !!this.cfg.instance?.role;
  }
  waitForFleet() { this.discoveryPending = true; }
  async fleetLinkUsable(server: string): Promise<boolean> {
    if (!this.meshOn || !this.usesFleetMesh || this.fleetMesh?.server !== server || this.meshSyncing) return true;
    let stale = false;
    for (const [name, rec] of Object.entries((await this.state.read()).tubs)) {
      if (!rec.mesh?.fleet || rec.mesh.loginServer !== server || rec.meshOff || this.activity.has(name)) continue;
      const status = await readFile(path.join(this.meshDir(name, rec.mesh), 'status.json'), 'utf8')
        .then(raw => handshake(JSON.parse(raw))).catch(() => 'unknown');
      if (status === 'live') return true;
      if (status === 'stale') stale = true;
    }
    return !stale;
  }
  async followMesh(target?: FleetMesh) {
    const changed = this.fleetMesh?.id !== target?.id || this.fleetMesh?.server !== target?.server;
    const pending = this.discoveryPending;
    this.discoveryPending = false;
    if (changed) this.fleetMesh = target;
    else if (target && this.fleetMesh) this.fleetMesh.name = target.name;
    if (this.meshOn && this.usesFleetMesh && (changed || pending)) await this.syncMesh();
  }
  private meshTarget(): MeshTarget {
    const c = this.cfg.instance?.meshHead;
    if (c?.kind === 'own') {
      const head = this.cfg.meshHead;
      if (!head?.on) throw new TubError(409, 'this instance\'s own mesh head is off: turn it on in Fleet > Network');
      return { kind: 'own', api: head.api, server: OWN_HEAD_SERVER };
    }
    if (c?.kind === 'join') return { kind: 'join', api: this.joinedApi(c.server, c.code), server: c.server.replace(/\/$/, '') };
    if (this.usesFleetMesh && this.fleetMesh) {
      const route = this.fleetMesh;
      const api = this.joinedApi(route.server, '');
      // The enrollment origin may be a user's appliance. Never fetch
      // executable code from a head selected in the background.
      api.join = async name => {
        if (!this.cfg.meshHead) throw new TubError(501, 'Tubs needs Docker for the Mesh client.');
        const client = await this.cfg.meshHead.bundledClient();
        const code = await route.code(name);
        return { server: route.server, code, client };
      };
      return { kind: 'fleet', api, server: route.server };
    }
    if (this.withdrawing && this.usesFleetMesh) throw new TubError(409, 'Disconnecting the previous fleet.');
    if (this.discoveryPending && this.usesFleetMesh) throw new TubError(503, 'Checking your Tub leaders.');
    if (this.usesFleetMesh && this.managedFleet)
      throw new TubError(503, this.managedFleet === 'direct' ? 'Waiting for a direct leader with Mesh.' : 'Waiting for your leaders or Shebang Mesh.');
    const svc = this.meshServices();
    return this.useHostedHub ? { kind: 'shebang', api: svc.hub, server: svc.address } : { kind: 'tubs', api: svc.mesh };
  }

  /** The mesh calls for this instance's tubs on a head joined with a code (their sidecars hold their tokens). */
  private joinedApi(server: string, code: string): HubMeshApi {
    return joinedHead(server, code, async () => {
      const state = await this.state.read();
      return Object.entries(state.tubs).filter(([, r]) => r.mesh?.hub).map(([n, r]) => ({ dir: this.meshDir(n, r.mesh), hostname: r.mesh!.hostname }));
    });
  }

  /** The mesh calls for wherever a tub's machine is now (it may be a head the owner since left), if tubd can reach it. */
  private meshApiFor(mesh: { hub?: unknown; loginServer: string; fleet?: boolean }, sidecar?: { dir: string; hostname: string }): HubMeshApi | import('./shebang-services.ts').MeshApi | undefined {
    const svc = this.cfg.shebang;
    const shebang = !!(svc && this.cfg.consent?.agreed && svc.connected);
    if (!mesh.hub) return shebang ? svc!.mesh : undefined;
    if (mesh.loginServer === OWN_HEAD_SERVER) return this.cfg.meshHead?.on ? this.cfg.meshHead.api : undefined;
    const server = mesh.loginServer.replace(/\/$/, '');
    if (!mesh.fleet && svc && server === svc.address.replace(/\/$/, '')) return shebang ? svc.hub : undefined;
    // Any other head: what its sidecar keeps is enough to take it off (no code needed).
    return sidecar ? joinedHead(server, '', async () => [sidecar]) : this.joinedApi(server, '');
  }

  // Existing Headscale enrollments stay put until the owner explicitly selects the hosted hub.
  private get useHostedHub() {
    const choice = this.cfg.instance?.meshHead;
    return !!this.cfg.meshHub || (choice?.kind === 'shebang' && choice.via === 'hub');
  }

  managedMesh(method: string, path: string, body?: unknown) {
    if (!this.meshOn || this.meshTarget().kind !== 'shebang')
      throw new TubError(409, 'Select Shebang MESH in Mesh settings first');
    return this.meshServices().manageHub(method, path, body);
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
    if (on && !opts.auto && !this.meshOn) return Promise.reject(new TubError(409, 'tubs mesh is off for this instance: switch it on in Fleet > Network first'));
    return this.busy(name, on ? 'joining the mesh' : 'leaving the mesh', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      // Recheck queued work against the current record. A manual choice can
      // change after the background sync calculated its work list.
      if (opts.auto && on !== (this.meshOn && meshRequested(rec) && await this.meshable(name))) return this.info(name, state);
      const chose = !opts.auto;
      if (chose && on) {
        rec.meshWanted = true;
        delete rec.meshOff;
      } else if (chose) {
        delete rec.meshWanted;
        rec.meshOff = true;
      } else if (rec.mesh && !rec.meshOff) {
        rec.meshWanted = true;
      }
      if (on ? this.onWantedMesh(rec) : !rec.mesh) {
        if (chose) await this.state.write(state);
        return this.info(name, state);
      }
      if (on) {
        const target = this.meshTarget();
        if (target.kind !== 'tubs') await this.meshHere();
        const main = await meshService(dir, meta);
        if (!main) throw new TubError(400, 'this tub has no public service (public in tub.yaml) to put on the mesh, and is in no project');
        if (await runsShared(dir)) throw new TubError(409, `${name} is a files-only site, served by the shared sites process: it doesn't go on the mesh`);
        if ((await serviceNetworks(dir, main)) === 'mode') throw new TubError(409, `${main} sets its own network_mode in compose.yaml, so it can't share a mesh sidecar`);
        if (target.kind === 'join') {
          const choice = this.cfg.instance?.meshHead;
          if (choice?.kind === 'join') await checkJoinCode(choice.server, choice.code);
        }
        const old = rec.mesh;
        const automatic = !!opts.auto && (target.kind === 'fleet' || !!old?.fleet);
        if (automatic) {
          const services = await this.compose(name, dir, rec).ps();
          if (!services.some(s => s.state === 'running') || services.some(s => s.state === 'paused'))
            return this.info(name, state);
        }
        const route = target.kind === 'fleet' ? this.fleetMesh : undefined;
        const hostname = this.meshHostname(name);
        let env: Record<string, string>;
        let enrollment: { code: string; server: string } | undefined;
        if (target.kind !== 'tubs') {
          const j = await target.api.join(hostname, HUB_NETWORK, target.kind === 'shebang' ? this.dashboardAddress().name || undefined : undefined);
          rec.mesh = { hostname, loginServer: j.server, hub: { client: j.client, ...(j.head ? { head: j.head } : {}) } };
          enrollment = j;
          env = {};
        } else {
          const key = await target.api.key();
          rec.mesh = { hostname, loginServer: key.loginServer };
          env = { TUBD_MESH_AUTHKEY: key.authKey };
        }
        if (old || route) rec.mesh.scope = scopeFor(rec.mesh.loginServer);
        if (route) rec.mesh.fleet = true;
        const next = this.meshDir(name, rec.mesh);
        if (old && next === this.meshDir(name, old)) throw new TubError(409, 'Check the current Mesh selection first.');
        let rollback: (() => Promise<void>) | undefined;
        let preparing = false;
        let started = false;
        try {
          await mkdir(next, { recursive: true });
          if (enrollment) rollback = await enrollSidecar(enrollment, hostname, next);
          if (route && route !== this.fleetMesh) throw new TubError(409, 'The active leader changed.');
          preparing = true;
          await this.writeOverride(name, dir, meta, rec, undefined, automatic && !!enrollment);
          if (route && route !== this.fleetMesh) throw new TubError(409, 'The active leader changed.');
          const since = Date.now();
          started = true;
          await this.compose(name, dir, rec, env).up();
          if (automatic && enrollment) {
            try { await waitForHandshake(next, since); }
            catch (error) {
              if (route && route === this.fleetMesh) route.failed();
              throw error;
            }
          }
          if (route && route !== this.fleetMesh) throw new TubError(409, 'The active leader changed.');
          // Commit the new state only after the replacement is operational.
          await this.state.write(state);
        } catch (err) {
          if (route && route === this.fleetMesh && !started) route.failed();
          if (rollback) await rollback().catch(() => undefined);
          if (old) rec.mesh = old;
          else delete rec.mesh;
          if (preparing) await this.writeOverride(name, dir, meta, rec).catch(() => undefined);
          if (started) await this.compose(name, dir, rec).up({ repair: true }).catch(() => undefined);
          if (enrollment && this.cfg.subnets) await removeGatewayLink(path.dirname(next), name, this.cfg.holds).catch(() => undefined);
          if (old) await rm(next, { recursive: true, force: true }).catch(() => undefined);
          throw err;
        }
        if (old) await this.leaveMesh(name, old, true).catch(() => console.error('Mesh: could not retire an old enrollment for ' + name));
      } else {
        const old = rec.mesh!;
        const services = old.fleet && opts.auto ? await this.compose(name, dir, rec).ps() : undefined;
        delete rec.mesh;
        await this.writeOverride(name, dir, meta, rec);
        if (!services || (services.some(s => s.state === 'running') && !services.some(s => s.state === 'paused')))
          await this.compose(name, dir, rec).up();
        await this.leaveMesh(name, old, !!old.fleet);
        await this.state.write(state);
      }
      this.projects.kick();
      return this.info(name, state);
    });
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
          ...(rec.mesh?.hub ? { head: { server: rec.mesh.loginServer.replace(/\/$/, ''), dir: this.meshDir(tub, rec.mesh) } } : {}),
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

  private meshDashboardUrl(): string {
    const dash = this.dashboardAddress();
    return dash.host && dash.state === 'reserved' ? 'https://' + dash.host : '';
  }

  /** Which head the tubs join, and this instance's own head (whether it runs one or not). */
  async meshHeadView(): Promise<{ choice: { kind: 'shebang'; via: 'hub' | 'tubs mesh' } | { kind: 'join'; server: string; headName?: string; automatic?: boolean } | Extract<MeshHeadChoice, { kind: 'own' }>; own: HeadStatus & { available: boolean }; defaults: { port: number; maxDevices: number; capacity: number; publicUrl?: string; fleet?: string } }> {
    const c = this.cfg.instance?.meshHead;
    const route = this.fleetMesh;
    // Keep the existing read-only network map for automatic followers.
    // Never surface an enrollment code or pretend the node administers it.
    const choice = route && this.usesFleetMesh
      ? { kind: 'join' as const, server: route.server, headName: route.name, automatic: true }
      : !c || c.kind === 'shebang' ? { kind: 'shebang' as const, via: this.useHostedHub ? ('hub' as const) : ('tubs mesh' as const) } : c.kind === 'join' ? { kind: 'join' as const, server: c.server, headName: c.headName } :
      c.followDashboard ? { ...c, publicUrl: this.meshDashboardUrl() } : c;
    const head = this.cfg.meshHead;
    const own = head ? { ...(await head.status()), available: true } : { on: false, ready: false, machines: 0, available: false, error: 'a mesh head needs tubd to run in Docker' };
    const dash = this.dashboardAddress();
    return { choice, own, defaults: { ...(route && { fleet: route.name }), port: DEFAULT_HEAD_PORT, maxDevices: DEFAULT_HEAD_DEVICES, capacity: MAX_HEAD_DEVICES, ...(dash.host && dash.state === 'reserved' ? { publicUrl: `https://${dash.host}` } : {}) } };
  }

  /**
   * Chooses the head the tubs join: shebang's, this instance's own (started
   * here: the agent and its UDP port), or another head with a join code. With
   * the mesh on, the tubs move over in the background (meshStatus); leaving
   * the instance's own head stops it once they have.
   */
  async setMeshHead(i: { kind: string; hosted?: boolean; enable?: boolean; maxDevices?: number; host?: string; port?: number; publicUrl?: string; server?: string; code?: string }): Promise<{ choice: unknown; sync: MeshSync }> {
    const inst = this.cfg.instance;
    if (!inst) throw new TubError(501, 'this tubd has no instance settings');
    let next: MeshHeadChoice;
    if (i.kind !== 'shebang' || i.hosted) await this.meshHere();
    if (i.maxDevices !== undefined && i.kind !== 'own') throw new TubError(400, 'Only the local head can set its device limit');
    if (i.kind === 'fleet') {
      if (!this.fleetMesh || !inst.role) throw new TubError(409, 'Wait for a fleet Mesh service.');
      next = { kind: 'shebang', via: 'hub' };
    }
    else if (i.kind === 'shebang') {
      // Verify account access before disconnecting the current head.
      if (i.hosted) await this.meshServices(true, true).hub.list();
      else if (i.enable) this.meshServices();
      next = { kind: 'shebang', ...(i.hosted && { via: 'hub' as const }) };
    }
    else if (i.kind === 'own') {
      const head = this.cfg.meshHead;
      if (!head) throw new TubError(501, 'a mesh head needs tubd to run in Docker');
      const rawHost = (i.host ?? '').trim().toLowerCase();
      const host = rawHost.startsWith('[') && rawHost.endsWith(']') && isIPv6(rawHost.slice(1, -1)) ? rawHost.slice(1, -1) : rawHost;
      if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host) && (!isIPv6(host) || host.includes('%'))) throw new TubError(400, 'host is the address or name machines reach this host at, such as mesh.example.com or 203.0.113.7');
      const port = i.port ?? DEFAULT_HEAD_PORT;
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TubError(400, 'port is a UDP port from 1 to 65535');
      const publicUrl = httpUrl(i.publicUrl, 'publicUrl is where machines reach this instance, such as https://tub.example.com');
      const followDashboard = publicUrl === this.meshDashboardUrl();
      const maxDevices = i.maxDevices ?? (inst.meshHead?.kind === 'own' ? inst.meshHead.maxDevices : undefined) ?? DEFAULT_HEAD_DEVICES;
      if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > MAX_HEAD_DEVICES) throw new TubError(400, 'Maximum devices must be between 1 and ' + MAX_HEAD_DEVICES);
      await head.start({ endpoint: meshEndpoint(host, port), port, publicUrl, maxDevices }, followDashboard ? () => this.meshDashboardUrl() : undefined);
      next = { kind: 'own', host, port, publicUrl, followDashboard, maxDevices };
    } else if (i.kind === 'join') {
      const server = httpUrl(i.server, 'server is the mesh head\'s address, such as https://tub.example.com');
      const code = (i.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length !== 12) throw new TubError(400, 'code is the join code from that head: XXXX-XXXX-XXXX, with several uses');
      next = { kind: 'join', server, code: `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}` };
      // Reachable, and hands out the client tubs need: checked now rather than at the first join.
      await checkJoinCode(server, next.code);
      const joined = await joinedHead(server, next.code, async () => []).join('', HUB_NETWORK);
      if (joined.headName) next.headName = joined.headName;
    } else throw new TubError(400, 'kind is shebang, own or join');
    const was = inst.meshHead;
    await inst.setMeshHead(next, i.enable ? true : undefined);
    this.meshSync = { running: true, done: 0, total: 0, errors: {} };
    void this.syncMesh()
      .then(async () => {
        if (was?.kind === 'own' && next.kind !== 'own') await this.cfg.meshHead?.stop();
      })
      .catch((e: Error) => console.error(`mesh: ${e.message}`));
    return { choice: (await this.meshHeadView()).choice, sync: this.meshStatus().sync };
  }

  /** Refuses a change of the mesh while its part is missing, before anything is done for it. Returns the gateway's image, when that is a part's. */
  private async meshHere(): Promise<string | undefined> {
    const image = await this.cfg.gatewayImage?.();
    if (image) void this.cfg.meshHead?.clientDir;
    return image;
  }

  /** Whether the owner switched the mesh on for this instance. */
  get meshOn(): boolean {
    return this.cfg.instance?.mesh ?? false;
  }

  /** The instance's mesh switch, and how far bringing every tub in line with it has got. */
  meshStatus(): { on: boolean; sync: MeshSync } {
    return { on: this.meshOn, sync: { ...this.meshSync, errors: { ...this.meshSync.errors } } };
  }

  /** The instance switch permits opted-in tubs to join. Off disconnects them without losing their choices. */
  async setInstanceMesh(on: boolean): Promise<{ on: boolean; sync: MeshSync }> {
    const inst = this.cfg.instance;
    const c = inst?.meshHead;
    if (on && c?.kind === 'own' && c.paused) {
      await this.setMeshHead({ ...c, publicUrl: c.followDashboard ? this.meshDashboardUrl() : c.publicUrl, enable: true });
      return this.meshStatus();
    }
    if (on && !this.meshOn && c?.kind === 'join') await checkJoinCode(c.server, c.code);
    if (on && this.meshTarget().kind !== 'tubs') await this.meshHere();
    // Explicit shutdown persists across restarts. Older standalone heads may
    // be hosting other devices even when no local tubs were enrolled.
    if (!on && c?.kind === 'own') await inst!.setMeshHead({ ...c, paused: true }, false);
    else await inst?.set({ mesh: on });
    this.meshSync = { running: true, done: 0, total: 0, errors: {} };
    void this.syncMesh().then(async () => {
      const current = inst?.meshHead;
      if (!on && current?.kind === 'own' && current.paused) await this.cfg.meshHead?.stop();
    }).catch((e: Error) => console.error(`mesh: ${e.message}`));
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
          const should = want && meshRequested(rec) && (await this.meshable(name));
          if (should ? !this.onWantedMesh(rec) : !!rec.mesh) todo.push({ name, on: should });
        }
        const errors: Record<string, string> = {};
        if (want && todo.some((t) => t.on)) {
          try {
            this.meshTarget();
          } catch (err) {
            const shebang = !this.cfg.instance?.meshHead || this.cfg.instance.meshHead.kind === 'shebang';
            const why = shebang && !this.managedFleet && !(this.cfg.consent?.agreed && this.cfg.shebang?.connected) ? 'Shebang services are not connected, so no tub can join: connect your shebang account in Settings' : (err as Error).message;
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
    void this.departures.sweep();
    const inst = this.cfg.instance;
    // This instance's own head first: its tubs join it.
    const c = inst?.meshHead;
    // Finish a shutdown interrupted before the agent container was removed.
    if (c?.kind === 'own' && c.paused) await this.cfg.meshHead?.stop();
    if (inst && c?.kind === 'own' && !c.paused) {
      // Upgrade matching legacy defaults, leaving other addresses under owner control.
      if (!c.followDashboard && this.cfg.meshHead && this.followsDashboard(c)) await inst.setMeshHead({ ...c, followDashboard: true });
      await this.startHead().catch((e: Error) => console.error(`mesh head: ${e.message}`));
    }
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
    if (!this.managedFleet && !this.fleetMesh && this.usesFleetMesh) await this.withdrawFleet();
    await this.syncMesh();
    if (this.cfg.holds) {
      await this.keepGateways().catch((e: Error) => console.error(`mesh gateway: ${e.message}`));
      await this.refreshHubSidecars();
    } else {
      // Nothing waits for an owner here: every sidecar follows this tubd at once.
      const { tubs } = await this.state.read();
      for (const name of Object.keys(tubs)) await this.refreshHubSidecars([name]).catch((e: Error) => console.error(e.message));
    }
    this.projects.kick();
  }

  private followsDashboard(c: { publicUrl: string; followDashboard?: boolean }): boolean {
    return c.followDashboard ?? (c.publicUrl === this.meshDashboardUrl());
  }

  /** Starts this instance's own head, if it has one and the owner didn't pause it. To `finish` its restart it needs the new image. */
  private async startHead(finish = false): Promise<void> {
    const c = this.cfg.instance?.meshHead;
    if (c?.kind !== 'own' || c.paused || !this.cfg.meshHead) return;
    await this.cfg.meshHead.start({ endpoint: meshEndpoint(c.host, c.port), port: c.port, publicUrl: c.publicUrl, maxDevices: c.maxDevices },
      this.followsDashboard(c) ? () => this.meshDashboardUrl() : undefined, finish);
  }

  /**
   * Brings the sidecar of these tubs on the hub up to date with this tubd (a new image or
   * networks), and stops at the first that fails. Without names, only finishes the updates that
   * were cut short, each on its own. Leaves paused and stopped tubs alone.
   */
  private async refreshHubSidecars(names?: string[], one = unnamed): Promise<void> {
    const state = await this.state.read();
    for (const [name, previous] of Object.entries(state.tubs)) {
      if (!previous.mesh?.hub || !(names ? names.includes(name) : existsSync(this.meshRefreshFile(name, previous.mesh)))) continue;
      try {
        await this.busy(name, 'updating', () => one(name, () => this.refreshHubSidecar(name)));
      } catch (err) {
        const message = `${name}: mesh sidecar not refreshed: ${(err as Error).message}`;
        if (names) throw new TubError(502, message);
        console.error(message);
      }
    }
  }

  private async refreshHubSidecar(name: string): Promise<void> {
    // A queued stop, unenrollment or redeploy may have changed this tub.
    const rec = (await this.state.read()).tubs[name];
    if (!rec?.mesh?.hub || rec.setup?.hold) return;
    const before = await readFile(this.overrideFile(name), 'utf8').catch(() => '');
    const dir = this.tubDir(name);
    const compose = this.compose(name, dir, rec);
    const services = await compose.ps().catch(() => undefined);
    if (services?.some(s => s.state === 'paused')) return;
    const meta = await readMeta(dir).catch((err: Error) => {
      // Only a tub that is due for a refresh fails for it.
      if (services && !services.some(s => s.state === 'running') && !existsSync(this.meshRefreshFile(name, rec.mesh))) return undefined;
      throw err;
    });
    if (!meta) return;
    const image = await this.writeOverride(name, dir, meta, rec);
    // Compose can stop the last service before an interruption. Only an
    // unfinished refresh of a running tub authorizes resuming it here.
    const pending = this.meshRefreshFile(name, rec.mesh);
    const resuming = existsSync(pending);
    const current = services ?? await compose.ps();
    if (current.some(s => s.state === 'paused') || (!resuming && !current.some(s => s.state === 'running'))) return;
    // The override can already contain the new image or subnets if the controller
    // stopped between writing it and replacing the running sidecar.
    if (!resuming && (await readFile(this.overrideFile(name), 'utf8')) === before &&
        !(this.cfg.subnets && this.onOldNetwork(name, rec.subnets ?? {}, await this.cfg.subnets.dockerNetworks()))) {
      if (!image) return;
      const id = await compose.containerId(MESH_SERVICE);
      if (id && (await run('docker', ['inspect', '--format', '{{.Config.Image}}', id])).trim() === image) return;
    }
    await writeFile(pending, '', { mode: 0o600 });
    await compose.up({ repair: true });
    await rm(pending, { force: true });
  }

  /** Has each mesh gateway here run, on the image it is held at or the new one, or on `image`. Restarts no tub. */
  private async keepGateways(image?: string): Promise<void> {
    if (!this.cfg.subnets) return;
    const gateways = new Map<string, { server: string; hub: HubRecord }>();
    for (const [name, { mesh }] of Object.entries((await this.state.read()).tubs)) {
      if (!mesh?.hub) continue;
      const dir = this.meshDir(name, mesh);
      if (existsSync(path.join(dir, 'uplink.json')) && await gatewaySupported(mesh.loginServer, true)) gateways.set(path.dirname(dir), { server: mesh.loginServer, hub: mesh.hub });
    }
    for (const [root, { server, hub }] of gateways) await keepGateway(root, server, hub.head, { ...this.gatewayOptions, ...(image ? { image: async () => image } : {}) });
  }

  /** How finishing the restarts a newer tubd needs goes. Only if asked for, also which wait and the running tubs each affects: working that out runs Docker for each tub. */
  async restartsView(o: { waiting?: boolean } = {}): Promise<RestartsView> {
    return (await this.restarts?.view(o.waiting)) ?? { ...(o.waiting ? { waiting: [] } : {}), restarts: { running: false } };
  }

  /**
   * Does them all, one part after another. The first that fails stops it, and is finished at the next start or call.
   * With `wait` off it only starts them: `restartsView` says how it goes.
   * With `shown` it refuses if a tub that isn't among these would restart.
   */
  async finishRestarts(o: { wait?: boolean; shown?: string[] } = {}): Promise<void> {
    for (const [name, what] of this.activity) throw new TubError(409, `${name} is ${what}: try again when that is done`);
    if (o.wait === false) await this.restarts?.begin(o.shown);
    else await this.restarts?.finish(o.shown);
  }

  /** At start: finishes what the owner agreed to before, and replaces what no running tub and nobody else uses. */
  async startRestarts(): Promise<void> {
    await this.restarts?.start();
  }

  /** What each part's restart affects here, and how it is done. */
  private restartParts(holds: Holds): Restarts {
    const held = (part: HeldPart) => holds.list().some((h) => h.part === part);
    /** Of these tubs, the ones that run. One whose containers can't be read counts, one that waits for its owner's answers doesn't. */
    const running = async (names: Iterable<string>): Promise<string[]> => {
      const { tubs } = await this.state.read();
      const up = await Promise.all([...new Set(names)].filter((n) => tubs[n] && !tubs[n].setup?.hold).map(async (n) => {
        const services = await this.compose(n, this.tubDir(n), tubs[n]).ps().catch(() => [{ state: 'running' }]);
        return services.some((s) => s.state === 'running') && !services.some((s) => s.state === 'paused') ? [n] : [];
      }));
      return up.flat().sort();
    };
    /** Of these tubs, the ones the owner agreed to, and those whose restart was begun and cut short. */
    const begunOr = async (agreed: readonly string[], names: string[]): Promise<string[]> => {
      const { tubs } = await this.state.read();
      return names.filter((n) => agreed.includes(n) || existsSync(this.restartMark(n, tubs[n])));
    };
    const reach = async (names: Iterable<string>, elsewhere: boolean): Promise<Reach> => ({ tubs: await running(names), ...(elsewhere ? { elsewhere } : {}) });
    return new Restarts(holds, {
      addresses: {
        look: async () => {
          const t = await this.cfg.edge?.heldTraffic();
          // One that may be on an older image waits too: finishing looks at it again.
          if (!t || (!held('addresses') && !t.unclear)) return undefined;
          // A leader's nodes publish through its Caddy too, also those that haven't connected yet.
          return { ...await reach(t.tubs, t.elsewhere || (t.direct && this.cfg.instance?.role === 'leader')), to: t.unclear };
        },
        finish: async () => {
          if (this.cfg.edge) await this.exclusive(() => this.edge().finishHeld());
        },
      },
      sites: {
        look: async () => (held('sites') ? reach(await this.sites.open(), false) : undefined),
        finish: () => this.sites.finishHeld(),
      },
      head: {
        look: async () => (held('head') ? this.headReach().then((r) => reach(r.tubs, r.elsewhere)) : undefined),
        finish: () => this.startHead(true),
      },
      gateway: {
        look: async () => {
          const { gateway, unread, images } = await this.outdatedTubs();
          return gateway.length || held('gateway') ? { tubs: gateway, unread: [...unread.keys()], to: [...new Set(images.values())] } : undefined;
        },
        finish: async (one, agreed) => {
          await this.keepGateways(await this.meshHere());
          const { gateway, unread, images } = await this.outdatedTubs();
          const to = holds.allowed('gateway');
          const covered = await begunOr(agreed.filter((name) => !images.has(name) || to.includes(images.get(name)!)), gateway);
          await this.refreshHubSidecars(covered, one);
          // Not restarted unread, so it isn't done.
          const [lost] = gateway.filter((name) => unread.has(name) && !covered.includes(name));
          if (lost) await one(lost, () => Promise.reject(new TubError(502, `${lost}: mesh sidecar not refreshed: ${unread.get(lost)!.message}`)));
        },
      },
      networks: {
        look: async () => {
          const { networks } = await this.outdatedTubs();
          return networks.length ? { tubs: networks } : undefined;
        },
        finish: async (one, agreed) => this.moveNetworks(await begunOr(agreed, (await this.outdatedTubs()).networks), one),
      },
      relay: {
        look: async () => {
          await this.relay?.checkImages();
          if (!held('relay') || !this.relay) return undefined;
          const { elsewhere, apps, ports } = await this.relay.reach();
          const names = new Set<string>(), unmatched = new Set(ports);
          for (const [name, rec] of Object.entries((await this.state.read()).tubs)) {
            for (const port of [rec.port, ...Object.values(rec.ports ?? {}), ...rec.fixedPorts]) if (port !== undefined && ports.includes(port)) {
              names.add(name);
              unmatched.delete(port);
            }
            const app = apps ? await this.relayGrant(name, rec) : undefined;
            if (app && !app.hosted && app.services.some((k) => k !== 'email')) names.add(name);
          }
          // A port that is no tub's leads to something else on this machine.
          return reach(names, elsewhere || unmatched.size > 0);
        },
        finish: async () => this.relay?.update(),
      },
    });
  }

  /** Who is on this instance's own head: its tubs here, and whether machines elsewhere are. */
  private async headReach(): Promise<{ tubs: string[]; elsewhere: boolean }> {
    const hub = this.cfg.meshHead?.hub;
    const own = [OWN_HEAD_SERVER, hub?.cfg.publicUrl?.replace(/\/$/, '')];
    const mine = Object.entries((await this.state.read()).tubs).filter(([, r]) => r.mesh?.hub && own.includes(r.mesh.loginServer.replace(/\/$/, '')));
    const ids = await Promise.all(mine.map(([n, r]) => this.sidecarId(n, r.mesh!.loginServer, r.mesh)));
    return { tubs: mine.map(([n]) => n), elsewhere: !hub || hub.view(OWNER).nodes.some((n) => n.kind === 'device' && !ids.includes(n.id)) };
  }

  private outdatedRun?: ReturnType<TubStore['outdatedTubs']>;
  /**
   * The running tubs that need a restart to follow this tubd: for their mesh sidecar, or only for their networks.
   * `images`: what those sidecars move to. `unread`: why some couldn't be read.
   */
  private outdatedTubs(): Promise<{ gateway: string[]; networks: string[]; images: Map<string, string>; unread: Map<string, Error> }> {
    // Two parts ask for it at once.
    return (this.outdatedRun ??= (async () => {
      const { tubs } = await this.state.read();
      let listed: Promise<DockerNetworks> | undefined;
      const networks = () => (listed ??= this.cfg.subnets!.dockerNetworks());
      const out = { gateway: [] as string[], networks: [] as string[], images: new Map<string, string>(), unread: new Map<string, Error>() };
      await Promise.all(Object.entries(tubs).map(async ([name, rec]) => {
        const why = await this.outdated(name, rec, networks, out.images).catch((err: Error) => {
          console.error(`${name}: can't tell whether it needs a restart: ${err.message}`);
          out.unread.set(name, err);
          // Its gateway must not be taken for one that nobody uses.
          return rec.mesh?.hub ? 'gateway' as const : undefined;
        });
        if (why) out[why].push(name);
      }));
      out.gateway.sort();
      out.networks.sort();
      return out;
    })().finally(() => {
      this.outdatedRun = undefined;
    }));
  }

  private async outdated(name: string, rec: TubRecord, networks: () => Promise<DockerNetworks>, images: Map<string, string>): Promise<'gateway' | 'networks' | undefined> {
    // Its owner starts it, and that start follows this tubd.
    if (rec.setup?.hold) return undefined;
    const dir = this.tubDir(name);
    const sn = this.cfg.subnets;
    // A mesh tub's gateway is in use whether or not its tub.yaml can be read, so that one is read below.
    if (!rec.mesh?.hub && (!sn || await runsShared(dir) || !(await readMeta(dir).catch(() => undefined)))) return undefined;
    const compose = this.compose(name, dir, rec);
    const services = await compose.ps();
    if (services.some((s) => s.state === 'paused')) return undefined;
    if (existsSync(this.restartMark(name, rec))) return rec.mesh?.hub ? 'gateway' : 'networks';
    if (!services.some((s) => s.state === 'running')) return undefined;
    const meta = await readMeta(dir);
    let moves = false;
    const { text, image } = await this.planOverride(name, dir, meta, rec, {
      deployment: async () => nextDeployment(this.placeNow(name, meta, rec), await readDeployment(dir)),
      edge: async () => this.requireEdge().network,
      hub: (mesh, hub) => this.plannedHub(name, mesh, hub),
      subnets: async (plan) => {
        if (!sn || await runsShared(dir)) return {};
        const { have, missing } = await this.knownSubnets(name, rec, plan, () => sn.knownRange(), networks);
        moves = missing.length > 0 || this.onOldNetwork(name, have, await networks());
        return have;
      },
    });
    if (image) {
      const sidecar = (yaml: string) => (parse(yaml, { logLevel: 'silent' }) as { services?: Record<string, unknown> } | null)?.services?.[MESH_SERVICE];
      const current = async () => {
        if (!isDeepStrictEqual(sidecar(await readFile(this.overrideFile(name), 'utf8').catch(() => '')), sidecar(text))) return false;
        const id = await compose.containerId(MESH_SERVICE);
        return !!id && (await run('docker', ['inspect', '--format', '{{.Config.Image}}', id])).trim() === image;
      };
      if (!(await current())) {
        images.set(name, image);
        return 'gateway';
      }
    }
    return moves ? 'networks' : undefined;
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
    const state = await this.state.read();
    const relay = Object.values(state.tubs).flatMap((r) => hostnamesOf(r)).filter((h) => h.endsWith(`.${RELAY_DOMAIN}`)).length;
    const dash = this.dashboardAddress();
    const dashOnRelay = [dash.host, dash.also].filter((h) => h?.endsWith(`.${RELAY_DOMAIN}`)).length;
    return svc.usage(relay + dashOnRelay, { meshHub: this.useHostedHub });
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

  async scanInfo(name: string) {
    const state = await this.known(name);
    return { nightly: !!state.tubs[name]!.nightlyScan, ...await this.scans.get(name) };
  }

  setScan(name: string, nightly: boolean) {
    return this.exclusive(async () => {
      const state = await this.known(name);
      state.tubs[name]!.nightlyScan = nightly;
      await this.state.write(state);
      return { nightly };
    });
  }

  async scanImages(name: string) {
    await this.known(name);
    if (this.activity.has(name)) throw new TubError(409, 'tub is busy');
    return this.scans.scan(name, PROJECT_PREFIX + name);
  }

  private scanning = false;
  async scheduledScans(now = new Date()) {
    if (this.scanning || now.getUTCHours() < 2) return;
    this.scanning = true;
    try {
      for (const [name, rec] of Object.entries((await this.state.read()).tubs)) {
        if (!rec.nightlyScan) continue;
        const status = await this.scanInfo(name);
        if (!status.nightly || status.attempted?.slice(0, 10) === now.toISOString().slice(0, 10)) continue;
        await this.scanImages(name).catch((e: Error) => console.error(name, e.message));
      }
    } finally {
      this.scanning = false;
    }
  }

  database(name: string, service: string, engine: Parameters<typeof databaseTransfer>[1], file: string, restore: boolean) {
    return this.busy(name, restore ? 'restoring database' : 'exporting database', async () => {
      await databaseTransfer(await this.terminalContainer(name, service), engine, file, restore);
    });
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
  setLimits(name: string, input: unknown, expected?: string): Promise<LimitsInfo & { restarted: boolean }> {
    return this.busy(name, 'changing limits', async () => {
      const state = await this.known(name);
      if (expected && state.tubs[name]!.createdAt !== expected) throw new TubError(409, 'deployment changed');
      const rec = state.tubs[name]!;
      const os = await import('node:os');
      const limits = parseLimits(input, os.availableParallelism());
      const control = this.cfg.cgroups;
      const support = (await control?.supported()) ?? { ok: false, reason: 'this tubd was started without limits' };
      if (!support.ok && limits.mode !== 'off' && limits.mode !== 'container') throw new TubError(409, support.reason ?? 'limits are not available on this host');
      const slice = sliceName(PROJECT_PREFIX, name);
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      let restarted = false;
      if (limits.mode === 'container' || rec.limits?.mode === 'container') {
        const compose = this.compose(name, dir, rec);
        const services = await compose.ps();
        if (services.some((s) => s.state === 'paused')) throw new TubError(409, 'unpause before changing container limits');
        if (limits.mode === 'off') delete rec.limits;
        else rec.limits = limits;
        if (limits.mode === 'fair' || limits.mode === 'capped') await control!.apply(slice, limits);
        await this.writeOverride(name, dir, meta, rec);
        if (services.some((s) => s.state === 'running')) {
          await this.compose(name, dir, rec).up();
          restarted = true;
        }
        if (support.ok && limits.mode === 'container') await control!.revert(slice);
      } else if (limits.mode === 'off') {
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
    if (!rec.limits || rec.limits.mode === 'off' || rec.limits.mode === 'container' || !this.cfg.cgroups || !(await this.cfg.cgroups.supported()).ok) return;
    await this.cfg.cgroups.apply(sliceName(PROJECT_PREFIX, name), rec.limits);
  }

  /** At start: every tub's limits on the host again (systemd forgets runtime properties at a reboot). */
  async startLimits(): Promise<void> {
    const state = await this.state.read();
    for (const [name, rec] of Object.entries(state.tubs)) {
      await this.reapplyLimits(name, rec).catch((e: Error) => console.error(`${name}: limits not applied: ${e.message}`));
    }
  }

  /**
   * Starts the services Docker gave up on when this machine came back up. One
   * that shares another container's network (a tub's app, in its mesh sidecar)
   * can't start before it; Docker starts them in any order, tries once, and
   * leaves the loser off. Only those: not one the owner stopped, nor one that
   * doesn't ask to be restarted, nor of an app that waits for its owner's
   * answers. Run at start and every minute.
   */
  async startStranded(): Promise<string[]> {
    const names = new Map(Object.entries((await this.state.read()).tubs).filter(([, rec]) => !rec.setup?.hold).map(([name]) => [`${PROJECT_PREFIX}${name}`, name]));
    const ids = (await run('docker', ['ps', '-aq', '--no-trunc', '--filter', 'status=exited', '--filter', 'label=com.docker.compose.project'])).trim().split('\n').filter(Boolean);
    if (!ids.length) return [];
    const started: string[] = [];
    // One removed meanwhile makes inspect fail: the next minute asks again.
    const found = JSON.parse(await run('docker', ['inspect', ...ids])) as { Id: string; Config: { Labels: Record<string, string> }; HostConfig: { NetworkMode: string; RestartPolicy: { Name: string } }; State: { Error: string } }[];
    for (const c of found) {
      const name = names.get(c.Config.Labels['com.docker.compose.project'] ?? ''), service = c.Config.Labels['com.docker.compose.service'];
      if (!name || !service || this.activity.has(name)) continue;
      if (!c.HostConfig.NetworkMode.startsWith('container:') || !/cannot join network namespace of a non[- ]running container/i.test(c.State.Error)) continue;
      if (!['always', 'unless-stopped'].includes(c.HostConfig.RestartPolicy.Name)) continue;
      const host = c.HostConfig.NetworkMode.slice('container:'.length);
      if ((await run('docker', ['inspect', '-f', '{{.State.Running}}', host]).catch(() => '')).trim() !== 'true') continue;
      const began = Date.now();
      const error = await run('docker', ['start', c.Id]).then(() => undefined, (e: Error) => e.message);
      if (error) console.error(`${name}: ${service} not started again: ${error}`);
      else started.push(`${name}/${service}`);
      await this.cfg.activity?.add({ actor: 'tubd', summary: `Started ${service} of ${name} again after a restart`, tub: name, ok: !error, ...(error ? { error } : {}), ms: Date.now() - began });
    }
    return started;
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
    return { disk: { snapshot: (d, dest) => disks.snapshot(d, dest), restore: (src, d) => disks.restoreSnapshot(src, d, rec.disk?.maxBytes) } };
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
  async groups(): Promise<{ name: string; tubs: string[]; open?: true; color?: string }[]> {
    return this.organizer.groups(Object.keys((await this.state.read()).tubs));
  }

  /** Puts tubs in a new group. */
  async makeGroup(tubs: unknown, name?: unknown): Promise<{ name: string; tubs: string[] }> {
    if (!Array.isArray(tubs) || !tubs.length || tubs.some((x) => typeof x !== 'string')) throw new TubError(400, 'tubs is a list of tub names, such as ["notes", "films"]');
    for (const t of tubs as string[]) await this.known(t);
    return this.organizer.makeGroup([...new Set(tubs as string[])], name);
  }

  /** Keeps a group open on the tubs page as a section, or shows it as a tile. */
  keepGroupOpen(group: string, on: boolean): Promise<{ name: string; open: boolean }> {
    return this.organizer.keepOpen(group, on);
  }

  /** Gives a group a color on the tubs page, or the standard one back. */
  paintGroup(group: string, color?: string): Promise<{ name: string; color: string | null }> {
    return this.organizer.paint(group, color);
  }

  /** The order of the tiles on the tubs page, the groups kept open and their colors. */
  pageOrder(): PageOrder {
    return this.organizer.page();
  }

  setPageOrder(scope: string, order: unknown): Promise<PageOrder> {
    return this.organizer.setOrder(scope, order);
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
    // The head agent has its own instance label, including on older installations.
    const agents = id ? parse(await run('docker', ['ps', '-a', '--filter', `label=tubd.mesh-head=${id}`, '--format', '{{json .}}']).catch(() => '')) : [];
    const result = rows.filter(r => !agents.some(a => a.ID === r.ID)).map(r => coreView(r, self));
    return result.concat(agents.map(r => coreView(r, self, true)));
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

  // Hostnames can collide across instances. Only the enrolled ID proves ownership on a hub.
  private async sidecarId(name: string, server: string, mesh?: { scope?: string }): Promise<string | undefined> {
    const raw = await readFile(path.join(this.meshDir(name, mesh), 'state.json'), 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return '';
    });
    if (!raw) return;
    const state = JSON.parse(raw);
    if (state.server?.replace(/\/$/, '') === server.replace(/\/$/, '')) return state.config?.node?.id;
  }

  private async leaveMesh(name: string, was: { scope?: string; hostname: string; loginServer: string; hub?: unknown }, moved = false): Promise<void> {
    const dir = this.meshDir(name, was);
    const mesh = this.meshApiFor(was, { dir, hostname: was.hostname });
    if (moved && was.hub && was.loginServer !== OWN_HEAD_SERVER) await this.departures.queue(dir, was.loginServer);
    else if (mesh) {
      const id = was.hub && await this.sidecarId(name, was.loginServer, was);
      const nodes = (await mesh.list()).nodes.filter((n) => was.hub ? n.id === id : n.hostname === was.hostname);
      for (const n of nodes) await mesh.remove(n.id);
    }
    if (was.hub && this.cfg.subnets) await removeGatewayLink(path.dirname(dir), name, this.cfg.holds);
    // The sidecar wrote it as root: remove it from a throwaway container if tubd can't.
    await rm(dir, { recursive: true, force: true }).catch(() =>
      run('docker', ['run', '--rm', '-v', `${path.dirname(dir)}:/m`, 'alpine:3', 'rm', '-rf', `/m/${name}`]).catch(() => undefined),
    );
  }

  /** The tub's machine on the mesh, as the mesh sees it: its name there, addresses and whether it is online. */
  async meshInfo(name: string): Promise<{ on: boolean; nodeId?: string; network?: string; hostname?: string; address?: string; addresses?: string[]; online?: boolean; controlStale?: boolean; lastSeen?: string; error?: string }> {
    const rec = (await this.known(name)).tubs[name];
    if (!rec.mesh) return { on: false };
    const domain = rec.mesh.hub ? 'mesh.internal' : 'tubs.internal';
    const out = { on: true, hostname: rec.mesh.hostname, address: `${rec.mesh.hostname}.${domain}` };
    try {
      const api = this.meshApiFor(rec.mesh);
      if (!api) return { ...out, error: 'tubd can\'t reach the mesh this tub is on' };
      const list = await api.list();
      const id = rec.mesh.hub && await this.sidecarId(name, rec.mesh.loginServer, rec.mesh);
      const node = list.nodes.find((n) => rec.mesh!.hub ? n.id === id : n.hostname === rec.mesh!.hostname);
      if (!node && rec.mesh.hub && !id) return { ...out, online: false, error: 'This tub was removed from the mesh. Turn its mesh off and back on to enroll it again.' };
      if (!node) return { ...out, online: false, error: 'not on the mesh yet: its sidecar has not joined' };
      return { ...out, nodeId: node.id, network: node.network, address: node.dnsName ?? `${node.name}.${list.domain ?? domain}`, addresses: node.addresses, online: node.online,
        ...(node.controlStale && { controlStale: true, error: 'The mesh client cannot refresh DNS or rules. Check its connection to the head.' }),
        ...(node.lastSeen ? { lastSeen: node.lastSeen } : {}) };
    } catch (err) {
      return { ...out, error: (err as Error).message };
    }
  }

  /** Match hub enrollments by ID and legacy Headscale machines by hostname. */
  async meshTubs() {
    const state = await this.state.read();
    const local = Object.entries(state.tubs).filter(([, rec]) => this.onWantedMesh(rec));
    return new Map(await Promise.all(local.map(async ([tub, rec]) => {
      const meta = await readMeta(this.tubDir(tub)).catch(() => undefined);
      const key = rec.mesh!.hub ? 'node:' + (await this.sidecarId(tub, rec.mesh!.loginServer, rec.mesh) ?? '') : rec.mesh!.hostname;
      return [key, { tub, look: await this.look(tub, meta) }] as const;
    })));
  }

  /** Every machine on the owner's mesh, with the tub each of this instance's is. */
  async meshList(): Promise<Omit<MeshList, 'nodes'> & { nodes: (MeshNode & { tub?: string; look?: Pick<TubInfo, 'icon' | 'iconUrl' | 'color' | 'app'> })[] }> {
    const list = await this.meshApi().list();
    const mine = await this.meshTubs();
    return { ...list, nodes: list.nodes.map((n) => ({ ...n, ...(mine.get('node:' + n.id) ?? mine.get(n.hostname)) })) };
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
   * `warn` hears what the person deploying should know.
   */
  private async syncAuth(name: string, dir: string, meta: TubMeta, rec: TubRecord, warn?: (message: string) => void): Promise<{ provider: ProviderId; client?: string } | undefined> {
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

    // The client .env holds now, read before anything is written. Its users move to the new client's app.
    let old: OldClient | undefined;
    if (want === 'sherlock') {
      const env = parseEnv(await readEnvFile(path.join(dir, '.env')));
      const found = providers.oldSherlockClient(env);
      if (!found && have?.provider === want && have.client && !env.get('SHEBANG_AUTH_CLIENT_SECRET')) {
        console.error(`${name}: starting as a new app because the old sign-in secret is gone and users can't be moved over`);
        warn?.(`The old sign-in secret for ${name} is missing from its .env, so ${name} got a new app at the shebang account. Its users couldn't be moved over. They may get new IDs when they sign in again. If they do, ${name} will see them as new people.`);
      }
      // A record that names this client expects the server to know it; one that doesn't (a template's, a lost address's) may carry dead credentials.
      if (found) old = { ...found, unknownOk: have?.client !== found.id };
    }

    if (have?.provider === want) {
      const fresh = await providers.readdress(want, name, have.client, redirects, origins, old);
      if (fresh) await setEnv(path.join(dir, '.env'), fresh.env);
      rec.auth = { ...have, provider: want, client: fresh?.client ?? have.client, redirects };
      // A new client that joined the client .env held (the record's own) is the same app, so its owner result stands; any other starts again.
      if (fresh?.client) {
        if (fresh.joined && old?.id === have.client && ownerKnown(have)) rec.auth.ownerOf = fresh.client;
        else {
          delete rec.auth.owner;
          delete rec.auth.ownerOf;
        }
      }
      // The suite is about .env's app. A record without a client lost its address, not that app.
      if (fresh?.client && !(fresh.joined && (!have.client || old?.id === have.client))) delete rec.suite;
      return fresh?.client ? { provider: want, client: fresh.client } : undefined;
    }
    const fresh = await providers.provision(want, name, redirects, origins, old);
    // A tub that arrives with a secret of its own (an import, say) keeps it, so its sessions stay valid.
    if (want === 'custom' && /^TUB_AUTH_SECRET=\S+/m.test(await readText(path.join(dir, '.env')))) delete fresh.env.TUB_AUTH_SECRET;
    await setEnv(path.join(dir, '.env'), fresh.env);
    if (have) {
      await providers.release(have.provider, name, have.client).catch((e: Error) => console.error(`could not delete ${name}'s ${have.provider} client: ${e.message}`));
    }
    rec.auth = { provider: want, client: fresh.client, redirects, ...(fresh.claimUrl ? { claimUrl: fresh.claimUrl } : {}) };
    if (want === 'sherlock' && !fresh.joined) delete rec.suite; // a new app, in no suite
    return { provider: want, client: fresh.client };
  }

  /** keepFile for the .env in `dir`. */
  private keepEnv(dir: string): Promise<() => Promise<void>> {
    return keepFile(path.join(dir, '.env'), path.join(this.stateDir, 'staging'));
  }

  /** syncAuth for a change that goes ahead without it: a failure is logged, and .env stays as it was. */
  private async trySyncAuth(name: string, dir: string, meta: TubMeta, rec: TubRecord): Promise<void> {
    let putEnvBack = async () => {};
    try {
      putEnvBack = await this.keepEnv(dir);
      await this.syncAuth(name, dir, meta, rec);
    } catch (err) {
      console.error(`${name}: sign-in callbacks not updated: ${(err as Error).message}`);
      await putEnvBack().catch((e: Error) => console.error(`${name}: could not put the sign-in values back: ${e.message}`));
    }
  }

  /**
   * Tells shebang services which account owns the tub's sign-in app, using the
   * client ID and secret in its .env, once the record is a shebang account
   * client with no result yet. A server without the call, or an error, stores
   * nothing, so the next deploy asks again. Never throws; says whether the
   * record changed (the caller saves it).
   */
  private async recordOwner(name: string, dir: string, rec: TubRecord): Promise<boolean> {
    const auth = rec.auth;
    const svc = this.cfg.shebang;
    if (auth?.provider !== 'sherlock' || !auth.client || ownerKnown(auth) || !svc?.connected) return false;
    try {
      const client = this.cfg.providers?.oldSherlockClient(parseEnv(await readEnvFile(path.join(dir, '.env'))));
      if (client?.id !== auth.client) return false;
      const owner = await svc.recordAppOwner(client);
      if (owner === 'off') return false;
      rec.auth = { ...auth, owner, ownerOf: auth.client };
      return true;
    } catch (err) {
      // The status only: nothing the server said, and no secret.
      console.error(`${name}: couldn't record who owns its sign-in app (${err instanceof TubError ? err.status : 'failed'}). Will try again on the next deploy`);
      return false;
    }
  }

  /** Makes the suites at the shebang account match tub.yaml once `name` is deployed or deleted. Returns notes for the deploy, and never throws. */
  private async syncSuites(name: string, recordedNow = false): Promise<string[]> {
    const providers = this.cfg.providers;
    if (!providers?.enabled('sherlock')) return [];
    try {
      const state = await this.state.read();
      const tubs = (await Promise.all(Object.entries(state.tubs).map(([n, rec]) => this.suiteTub(n, rec, providers)))).filter((t) => t !== undefined);
      const { notes, changed } = await syncSuites(name, tubs, providers, { connected: !!this.cfg.shebang?.connected, recordedNow });
      if (changed) await this.state.write(state);
      return notes;
    } catch (err) {
      // No message: one about the state file can quote it.
      console.error(`${name}: its suite was not updated (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
      return [];
    }
  }

  /** A tub as its suite sees it, or nothing when it is in none and wants none. Previews are left out: they are copies, some from strangers' forks. */
  private async suiteTub(name: string, rec: TubRecord, providers: Providers): Promise<SuiteTub | undefined> {
    if (rec.preview) return undefined;
    const dir = this.tubDir(name);
    // One whose tub.yaml can't be read stays where it is.
    const wants = await readMeta(dir).then((m) => m.auth?.suite, () => rec.suite?.name);
    if (wants === undefined && !rec.suite) return undefined;
    const found = providers.oldSherlockClient(parseEnv(await readEnvFile(path.join(dir, '.env')).catch(() => '')));
    // Without a client in the record (another provider, or no address), .env still holds the app that is in the suite.
    const id = (rec.auth?.provider === 'sherlock' ? rec.auth.client : undefined) ?? (rec.suite ? found?.id : undefined);
    return { name, rec, wants, id, client: found && found.id === id ? found : undefined };
  }

  private async relayGrant(name:string,rec:TubRecord) {
    if (!rec.shebang) return;
    const dir=this.tubDir(name);
    const meta=await readMeta(dir);
    const requested = meta.relay ?? meta.shebang;
    if (!requested?.length) return;
    const env=await readText(path.join(dir,'.env'));
    const services=requested.filter(k=>k==='mqtt' ? /^MQTT_PASSWORD=.+/m.test(env)
      : k==='email' ? /^SHEBANG_EMAIL_URL=.+/m.test(env) : /^SHEBANG_TURN_URL=.+/m.test(env));
    return {name,grant:rec.shebang.id,hosted:!rec.shebang.app.startsWith('relay:'),services};
  }

  async relayApps() {
    const state=await this.state.read();
    // Report provider names only. Tub-specific mail configuration stays in the tub.
    const records=await Promise.all(Object.entries(state.tubs).map(async ([name,rec])=>{
      const env=parseEnv(await readText(path.join(this.tubDir(name),'.env')).catch(()=>''));
      const providers=[];
      if (['SMTP_HOST','SMTP_URL','SMTP_SERVER','MAIL_HOST','EMAIL_HOST','EMAIL_SERVER_HOST'].some(k=>env.get(k)?.trim()) ||
          /^smtps?:\/\//i.test(env.get('MAIL_URL')??'')) providers.push('SMTP');
      if (env.get('RESEND_API_KEY')?.trim()) providers.push('Resend');
      return { name, providers, grant:await this.relayGrant(name,rec) };
    }));
    const apps=records.map(r=>r.grant);
    // Fetch once per provider and match by grant ID. An older or unreachable
    // broker must never prevent the owner from reviewing and revoking access.
    const [remote,local]=await Promise.all([
      apps.some(a=>a?.hosted) && this.cfg.shebang?.connected && this.cfg.consent?.agreed
        ? this.cfg.shebang.relayAppUsage?.().catch(()=>[]) : [],
      apps.some(a=>a && !a.hosted)
        ? relayClient(this.stateDir).then(c=>c?.appUsage()).catch(()=>[]) : [],
    ]);
    const grants=apps.flatMap(app=>{
      if (!app) return [];
      const usage=(app.hosted?remote:local)?.find(u=>u.id===app.grant);
      return [{...app,...(usage?{usage}:{})}];
    });
    return [...grants,...records.flatMap(({name,providers})=>providers.map(provider=>({
      name, provider, hosted:false, services:['email']
    })))];
  }

  revokeRelayApp(name:string,service:string,grant:string) {
    return this.exclusive(async()=>{
      const state=await this.known(name);
      const rec=state.tubs[name]!;
      const app=await this.relayGrant(name,rec);
      if (!app || app.grant!==grant || !rec.shebang || (service!=='all' && !app.services.some(k=>k===service)))
        throw new TubError(409,'Access changed. Refresh the app list.');
      const provider=app.hosted ? this.cfg.shebang : await relayClient(this.stateDir);
      if (!provider || provider.appName(name)!==rec.shebang.app || (app.hosted && !this.cfg.shebang?.connected))
        throw new TubError(409,'Reconnect the original relay before revoking this grant.');
      if (app.hosted && service!=='all') throw new TubError(409,'Hosted apps share one credential. Confirm removal of all relay access.');
      const remaining=service==='all' ? [] : app.services.filter(k=>k!==service);
      const file=path.join(this.tubDir(name),'.env');
      const env=await readText(file);
      const clear=Object.fromEntries(Object.values(SERVICES_ENV).flat().map(k=>[k,null]));
      if (!remaining.length) {
        await provider.release(name);
        await writeFile(file,editEnv(env,clear),{mode:0o600});
        delete rec.shebang;
      } else {
        const updated=await provider.provision(name,remaining,true);
        await writeFile(file,editEnv(env,{...clear,...updated.env}),{mode:0o600});
        rec.shebang.id=updated.id;
      }
      await this.state.write(state);
      return {removed:true};
    });
  }

  private async releaseApp(name: string, app: string) {
    const svc = app.startsWith('relay:') ? await relayClient(this.stateDir) : this.cfg.shebang;
    if (!svc || svc.appName(name) !== app) {
      console.error('Could not release ' + name + ' on its previous service provider');
      return;
    }
    await svc.release(name);
  }

  /** Return a cleanup action for a new app until the deploy records it. */
  private async syncShebang(name: string, dir: string, meta: TubMeta, rec: TubRecord): Promise<(() => Promise<void>) | undefined> {
    const uses = meta.relay ?? meta.shebang;
    if (!uses?.length && !rec.shebang) return;
    const file = path.join(dir, '.env');
    const env = await readText(file);
    const previousRelay = rec.shebang?.app.startsWith('relay:');
    const cleared = Object.fromEntries(Object.values(SERVICES_ENV).flat().map(k => [k, null]));
    if (!uses?.length) {
      if (previousRelay) await writeFile(file, editEnv(env, cleared), { mode: 0o600 });
      delete rec.shebang;
      return;
    }
    if (meta.relay) {
      const flags = relaySwitches(path.join(this.stateDir,'relay'));
      for (const service of meta.relay) if ((service==='mqtt' || service==='turn') && !flags[service])
        throw new TubError(409,service.toUpperCase()+' is off. Turn it on in Settings → App services.');
    }
    const hosted = !!meta.relay && usesHostedRelay(this.stateDir);
    if (hosted || !meta.relay) {
      const off = uses.find(id => this.cfg.consent?.disabled?.includes(id));
      if (off) throw new TubError(409, 'Turn on ' + off.toUpperCase() + ' in Shebang services first.');
    }
    const svc = hosted ? this.meshServices(false) : meta.relay ? await relayClient(this.stateDir) : this.cfg.shebang;
    if (!svc) throw new TubError(409, meta.relay ? 'Set up a fleet relay first in Settings > App services' : 'this tubd was started without shebang services');
    const app = svc.appName(name);
    const haveSecrets = rec.shebang?.app === app && /^SHEBANG_APP_KEY=./m.test(env) && (!uses.includes('mqtt') || /^MQTT_PASSWORD=./m.test(env));
    const got = await svc.provision(name, uses, haveSecrets);
    if ((meta.relay && !hosted) || previousRelay) await writeFile(file, editEnv(env, { ...cleared, ...got.env }), { mode: 0o600 });
    else await setEnv(file, got.env);
    rec.shebang = { app, id: got.id };
    return got.created ? () => svc.release(name) : undefined;
  }

  private async sharedValues(): Promise<Map<string, string>> {
    return (await this.cfg.keys?.values().catch(() => undefined)) ?? new Map();
  }

  /**
   * Writes the shared keys tub.yaml asks for into <dir>/.env where it has no
   * value of its own. Not for an app someone else wrote: it could name any key
   * the owner has, so its setup asks them first.
   */
  private async fillSharedKeys(dir: string, meta: TubMeta, rec: Pick<TubRecord, 'outside'>): Promise<string[]> {
    const asked = askedKeys(meta);
    if (!asked.length || !this.cfg.keys || rec.outside) return [];
    const shared = await this.sharedValues();
    const env = parseEnv(await readText(path.join(dir, '.env')));
    const fill: Record<string, string> = {};
    for (const { key } of asked) {
      const v = shared.get(key);
      if (v !== undefined && !env.get(key)) fill[key] = v;
    }
    if (Object.keys(fill).length) await editEnvFile(dir, fill);
    return Object.keys(fill);
  }

  /**
   * Whether the repository a tub follows is somebody else's: the owner can't
   * push there, or GitHub doesn't say. A tub from before tubd asked keeps the
   * shared keys it has, and their new values, and gets no others unasked.
   * Runs inside exclusive().
   */
  private async trustOf(name: string, src: Source): Promise<boolean> {
    if (src.outside !== undefined) return src.outside;
    let push: boolean | undefined;
    try {
      push = (await this.github().repo(src.repo)).push;
    } catch (err) {
      throw new TubError(502, `could not ask GitHub whose ${src.repo} is: ${(err as Error).message}`);
    }
    src.outside = push !== true;
    const state = await this.state.read();
    const rec = state.tubs[name];
    if (rec?.source?.repo === src.repo) {
      rec.source.outside = src.outside;
      if (src.outside && !rec.outside) await this.setApart(name, rec);
      await this.state.write(state);
    }
    return src.outside;
  }

  /** Marks a tub that was running already as somebody else's code: what it has from Shared keys, it keeps. */
  private async setApart(name: string, rec: TubRecord, guess = false): Promise<void> {
    const shared = await this.sharedValues();
    const has = [...parseEnv(await readText(path.join(this.tubDir(name), '.env')))].filter(([k, v]) => v !== '' && shared.get(k) === v).map(([k]) => k);
    rec.outside = true;
    if (guess) rec.guessed = has;
    else if (has.length) rec.granted = [...new Set([...(rec.granted ?? []), ...has])];
  }

  /**
   * Settles whose code a tub from before tubd kept that runs, before what says
   * so changes: the repository it follows. Nobody can tell: somebody else's.
   * Runs inside exclusive().
   */
  private async settleOwner(name: string): Promise<void> {
    const rec = (await this.state.read()).tubs[name];
    if (!rec || !foreign(rec) || rec.outside) return;
    if (rec.source && this.cfg.github?.connected && (await this.trustOf(name, rec.source).then(() => true, () => false))) return;
    const state = await this.state.read();
    await this.setApart(name, state.tubs[name]!, true);
    await this.state.write(state);
  }

  /** Tubs from before tubd kept whose code they run. Until it is known, foreign() keeps new shared keys from them. */
  async settleTrust(): Promise<void> {
    for (const [name, r] of Object.entries((await this.state.read()).tubs)) {
      if (!foreign(r) || r.outside || this.activity.has(name)) continue;
      await this.exclusive(async () => {
        const state = await this.state.read();
        const rec = state.tubs[name];
        if (!rec || !foreign(rec) || rec.outside) return;
        if (rec.source) {
          if (this.cfg.github?.connected) await this.trustOf(name, rec.source);
          return;
        }
        await this.setApart(name, rec);
        await this.state.write(state);
      }).catch((e: Error) => console.error(`${name}: ${e.message}`));
    }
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
      for (const n of meta && !foreign(state.tubs[tub]!) ? askedKeys(meta) : []) {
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
  async setSharedKey(key: string, value: string, o: { about?: string | null; by?: string; create?: boolean } = {}): Promise<SharedKeyView & { replaced: boolean; tubs: { name: string; applied?: boolean; error?: string }[] }> {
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
      const needs = !!meta && !foreign(state.tubs[tub]!) && askedKeys(meta).some((n) => n.key === key);
      const theirs = foreign(state.tubs[tub]!) && !state.tubs[tub]!.granted?.includes(key) && !state.tubs[tub]!.guessed?.includes(key);
      // A tub that took the old value from here gets the new one, needed or not; one with a value of its own keeps it,
      // and so does somebody else's app that happens to have the same.
      if (!(have !== '' && have === before && !theirs) && !(needs && have === '')) continue;
      if (have === value) continue;
      try {
        const r = await this.setEnvKeys(tub, { [key]: value }, { apply: true, shared: true, ...(o.by ? { by: o.by } : {}) });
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
      const addresses = addressesOf(rec, main);
      for (const a of addresses) {
        if (rec.paused?.includes(a.host)) continue; // kept, but offline
        const p = meta.publics.find((x) => x.service === a.service);
        if (!p) continue; // the service stopped being public; deploy refuses that while it has addresses
        const hostPort = a.service === main ? rec.port : rec.ports?.[a.service];
        // A files-only site is a port on the shared sites process, which joins the edge network for it.
        const shared = a.service === main ? this.sites.service(tub) : undefined;
        if (shared) sharedRouted = true;
        const redirect = rec.redirect?.from === a.host && addresses.some(x => x.host === rec.redirect!.to && x.service === a.service) ? rec.redirect.to : undefined;
        const rules = rec.maintenance ? { maintenance: { tub, ...(rec.maintenance.message ? { message: rec.maintenance.message } : {}) } } : redirect ? { redirect } : rec.gate ? { gate: { user: rec.gate.user, hash: rec.gate.hash } } : undefined;
        out.push({ tub, hostname: a.host, port: p.port, ...(hostPort ? { hostPort } : {}), ...(shared ? { service: shared } : a.service === main ? {} : { service: `http://${serviceAlias(tub, a.service, main)}:${p.port}` }), ...(rules ? { rules } : {}) });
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

  // Only the main, already published web app is eligible. Bind a grant to
  // this particular tub and address. Never accept a destination or port
  // from a peer, route an admin page or step around a gate or pause.
  async fleetApps(only?: string) {
    const state = await this.state.read();
    const apps = [];
    for (const [name, rec] of Object.entries(state.tubs)) {
      if (only && name !== only || !rec.domain || rec.maintenance || rec.gate || rec.paused?.includes(rec.domain) ||
          !this.cfg.edge?.domainOf(rec.domain) || this.sites.service(name)) continue;
      const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
      if (!meta?.public) continue;
      if (!addressesOf(rec, meta.public.service).some(a => a.host === rec.domain && a.service === meta.public!.service)) continue;
      apps.push({ name, domain: rec.domain, createdAt: rec.createdAt, port: meta.public.port });
    }
    return apps;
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
    const site = await siteResources(this.tubDir(name)).catch(() => undefined);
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
      ...(site ? { site } : {}),
      ...(rec.preview ? { previewOf: rec.preview.of } : {}),
      ...(!rec.maintenance && !rec.gate && rec.domain && !rec.paused?.includes(rec.domain) && this.fleetAddress
        ? { leaderUrl: this.fleetAddress(name, rec.createdAt, rec.domain) } : {}),
      ...(publics.length ? { publics } : {}),
      ...(rec.paused?.length ? { paused: rec.paused } : {}),
      ...(rec.gate ? { gate: { user: rec.gate.user, since: rec.gate.since } } : {}),
      ...(rec.hook ? { hook: { since: rec.hook.since } } : {}),
      ...(rec.redirect ? { redirect: rec.redirect } : {}),
      ...(rec.maintenance ? { maintenance: rec.maintenance } : {}),
      ...(rec.external?.length ? { external: rec.external.map((e) => ({ url: e.url, ...(e.via ? { via: e.via } : {}), service: e.service ?? main ?? services[0]?.service ?? name })) } : {}),
      ...(await this.look(name, meta)),
      shebangApp: rec.shebang?.id,
      ...(rec.mesh ? { mesh: rec.mesh.hostname, meshService: meta ? await meshService(this.tubDir(name), meta) : undefined } : {}),
      meshWanted: meshRequested(rec),
      ...(rec.meshOff ? { meshOff: true } : {}),
      ...(rec.limits ? { limits: rec.limits } : {}),
      ...(rec.disk ? { disk: rec.disk.kind } : {}),
      ...this.organizer.of(name),
      ...(meta?.project ? { project: meta.project } : {}),
      ...(meta?.network ? { network: meta.network } : {}),
      ...(rec.subnets ? { subnets: rec.subnets } : {}),
      authProvider: rec.auth?.provider,
      authClaimable: rec.auth?.claimUrl ? true : undefined,
      ...(rec.setup && (!rec.setup.go || rec.setup.failed) ? { setup: { hold: !!rec.setup.hold, ...(rec.setup.failed ? { failed: rec.setup.failed } : {}), ...(rec.setup.update ? { update: true } : {}), ...(rec.setup.later ? { later: true } : {}) } } : {}),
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
  deploy(name: string, zip: string, passphrase?: string, by?: string, build?: BuildChoice, opts: { noCache?: boolean; createOnly?: boolean; expectedCreatedAt?: string } = {}): Promise<DeployResult> {
    return this.busy(name, 'deploying', async () => {
      if (!TUB_NAME.test(name)) throw new TubError(400, `tub names must match ${TUB_NAME}`);
      if (opts.expectedCreatedAt) {
        const prev = (await this.known(name)).tubs[name]!;
        if (prev.createdAt !== opts.expectedCreatedAt || prev.source || prev.hook)
          throw new TubError(409, 'replica replaced or externally managed');
      }
      // Checked here, where nothing else can add it in between.
      if (opts.createOnly && ((await this.state.read()).tubs[name] || existsSync(this.tubDir(name))))
        throw new TubError(412, 'a tub or folder with this name already exists');
      const staging = this.stagingDir(name);
      let outside = false;
      try {
        // A tub zip, or one plain compose file (then the tub is just that file, and tubd writes its tub.yaml).
        if (await isZip(zip)) {
          await extractTubZip(zip, staging, passphrase);
          await rm(path.join(staging, RUN_GUIDE), { force: true });
          outside = existsSync(path.join(staging, OUTSIDE_MARK));
          await rm(path.join(staging, OUTSIDE_MARK), { recursive: true, force: true });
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
        return await this.deployStaged(name, staging, { message: 'Deployed an upload', by, push: true, ...(outside ? { outside } : {}), ...(build ? { build } : {}), ...(opts.noCache ? { noCache: true } : {}) });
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
    const log = await this.deploys.start(name, opts.message, opts.by, opts.facts);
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
      if (opts.waits && err instanceof NotHere) {
        await log.drop();
        throw err;
      }
      for (const i of err instanceof TubError ? (err.issues ?? []) : []) log.step(`${i.level === 'error' ? 'Error' : 'Warning'}${i.service ? ` (${i.service})` : ''}: ${i.message}`);
      await log.finish({ ok: false, error: (err as Error).message });
      const ev = opts.preview ? 'preview.failed' : 'deploy.failed';
      if (!opts.quiet) void this.cfg.alerts?.emit(ev, {
        tub: opts.preview?.of ?? name,
        title: opts.preview ? `The preview of ${opts.preview.pr ? `#${opts.preview.pr}` : opts.preview.branch} for ${opts.preview.of} would not deploy` : `${name} would not deploy`,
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
    let newApp: (() => Promise<void>) | undefined;
    let started = false;
    /** The images the version there now was built into: a build takes over their names. */
    let built: Map<string, string> | undefined;
    try {
      await rm(path.join(staging, '.git'), { recursive: true, force: true });
      checkOwnFiles(staging);
      // What the tub keeps. A restore brings an .env of its own.
      if (existing) checkOwn(live, ['data', 'restore', ...(opts.data ? [] : ['.env'])]);
      // No compose file at all: a build pack writes one (and what it builds from) into the tub.
      const packed = await applyPack(staging, name, opts.build ?? {}, { onOutput: log.output, sites: this.cfg.sitesBin });
      if (packed) {
        for (const n of packed.notes) log.step(n);
        log.step(`Wrote ${packed.wrote.join(', ')}`);
      } else if (await repairSiteCompose(staging, this.cfg.sitesBin)) {
        log.step('Updated the generated site command to load .env with --env-file');
      }
      // A plain compose project (no tub.yaml): tubd writes one.
      const adopted = await adoptCompose(staging, name);
      if (!existsSync(path.join(staging, 'compose.yaml'))) {
        throw new TubError(400, `there is no compose.yaml (or docker-compose.yml) in it. A project with tub.yaml needs a Compose file to define its services and storage. For a stateless Dockerfile or app, deploy a folder without tub.yaml using --name ${name}. Workers sites use wrangler.json or wrangler.jsonc.`);
      }
      let meta: TubMeta;
      try {
        meta = await readMeta(staging);
      } catch (err) {
        throw new TubError(400, (err as Error).message);
      }
      if (existing) await this.keepLook(live, staging, meta);
      log.step(`Checking ${name}: ${meta.publics.length ? `public on ${meta.publics.map((p) => `${p.service}:${p.port}`).join(', ')}` : 'private'}`);
      const loaded = await loadImages(staging);
      const kept = new Set<string>();
      for (const [svc, ref] of opts.images ?? []) {
        if (!loaded.has(svc)) {
          loaded.set(svc, ref);
          kept.add(svc);
        }
      }
      await rm(path.join(staging, 'images'), { recursive: true, force: true });

      const prevRec = state.tubs[name];
      // One nobody has asked about yet counts as somebody else's here, and stays undecided in its record.
      const outside = opts.outside ?? (prevRec ? foreign(prevRec) : false);
      const sent = parseEnv(await readText(path.join(staging, '.env')));
      // Somebody else's code takes the place of the owner's: the shared keys that one got don't go to it unasked.
      const withheld: string[] = [];
      if (existing) {
        let kept = opts.data?.env ?? (await readText(path.join(live, '.env')));
        // The same code found to be somebody else's was marked so before (trustOf) and keeps what it has.
        if (opts.outside && (!prevRec!.outside || prevRec!.guessed)) {
          const shared = await this.sharedValues();
          const its = [...parseEnv(kept)].filter(([k, v]) => v !== '' && !prevRec!.granted?.includes(k) && (shared.get(k) === v || prevRec!.setup?.withheld?.includes(k))).map(([k]) => k);
          if (its.length) kept = editEnv(kept, Object.fromEntries(its.map((k) => [k, null])));
          // A value of its own that came with it is no loss.
          withheld.push(...its.filter((k) => !sent.get(k)));
        }
        const merged = mergeEnv(kept, await readText(path.join(staging, '.env')));
        await rm(path.join(staging, '.env'), { force: true }); // so the 0600 mode applies
        await writeFile(path.join(staging, '.env'), merged, { mode: 0o600 });
      } else if (!existsSync(path.join(staging, '.env')) && meta.init?.length) {
        await run(meta.init[0], meta.init.slice(1), { cwd: staging });
      }
      if (opts.preview && existsSync(path.join(staging, '.env.preview'))) {
        checkOwn(staging, ['.env.preview']);
        const laid = overlayEnv(await readText(path.join(staging, '.env')), await readText(path.join(staging, '.env.preview')));
        await rm(path.join(staging, '.env'), { force: true });
        await writeFile(path.join(staging, '.env'), laid, { mode: 0o600 });
        log.step('Laid .env.preview over .env');
      }

      const buildServices = await buildServicesOf(staging);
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
      // A tub on the mesh stays on it: its sidecar keeps its state, so no new key.
      // The subnets it gets here go into the record below, or the next override would hand out new ones.
      const overRec: Partial<TubRecord> = { port, ...recPorts, domain, addresses, ...(prevRec?.mesh ? { mesh: prevRec.mesh } : {}), ...(prevRec?.subnets ? { subnets: prevRec.subnets } : {}) };
      await this.writeOverride(name, staging, meta, overRec);

      await this.fillSharedKeys(staging, meta, outside ? { outside: true } : {});
      // Checked before its owner has answered: a value the compose file insists on may still be missing.
      const unanswered = new Set(missingKeys(meta, parseEnv(await readText(path.join(staging, '.env')))));
      const staged = () => Object.assign(this.compose(name, staging, { port, ...recPorts, domain, addresses }), { unanswered });
      const { config, issues } = await this.examine(name, staging, staged(), meta, state, { dataOf: existing && !opts.data ? live : staging });
      const raw = parse(await readFile(path.join(staging, 'compose.yaml'), 'utf8')) as unknown;
      if (packed?.pack === 'dockerfile' || packed?.pack === 'railpack') {
        issues.push({
          level: 'warning',
          message: 'This build pack has no persistent volume. Local writes can disappear on redeploy. If the app saves files, include compose.yaml with a mount such as ./data:/app/data for writes to /app/data.',
        });
      }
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
      if (namedVolumes(raw).length) issues.push({ level: 'warning', message: `named volumes (${namedVolumes(raw).join(', ')}) are kept in data/volumes, so they travel with the tub` });
      const noAccount = accountRequired(meta, this.cfg.providers?.default);
      if (noAccount) issues.push({ level: 'error', message: noAccount });
      refuse(issues);
      if (meta.auth) issues.push(...(await authWarnings(staging, meta, this.cfg.providers)));
      issues.push(...(await this.iconWarnings(staging, meta)));
      if (withheld.length) issues.push({ level: 'warning', message: `${withheld.join(', ')} ${withheld.length === 1 ? 'was' : 'were'} withheld from this third-party version. The owner can set ${withheld.length === 1 ? 'it' : 'them'} on the tub` });

      const source = opts.source ?? prevRec?.source;
      const draft: TubRecord = {
        port,
        ...recPorts,
        // 1 stands in for a port nobody has given yet (TubCompose.unanswered).
        fixedPorts: fixedHostPorts(config, meta).filter((p) => p !== 1 || !unanswered.size),
        createdAt: prevRec?.createdAt ?? new Date().toISOString(),
        ...(domain ? { domain } : {}),
        ...(addresses?.length ? { addresses } : {}),
        ...(prevRec?.paused?.length ? { paused: prevRec.paused } : {}),
        // The owner's choices about the tub outlive its versions: a deploy must not drop a password, maintenance or a CI hook.
        ...(prevRec?.nightlyScan ? { nightlyScan: true } : {}),
        ...(prevRec?.gate ? { gate: prevRec.gate } : {}),
        ...(prevRec?.redirect ? { redirect: prevRec.redirect } : {}),
        ...(prevRec?.maintenance ? { maintenance: prevRec.maintenance } : {}),
        ...(prevRec?.hook ? { hook: prevRec.hook } : {}),
        ...(prevRec?.external?.length ? { external: prevRec.external } : {}),
        ...(prevRec?.auth ? { auth: prevRec.auth } : {}),
        ...(prevRec?.suite ? { suite: prevRec.suite } : {}),
        ...(prevRec?.shebang ? { shebang: prevRec.shebang } : {}),
        ...(prevRec?.mesh ? { mesh: prevRec.mesh } : {}),
        ...(prevRec?.meshWanted ? { meshWanted: true as const } : {}),
        ...(prevRec?.meshOff ? { meshOff: true as const } : {}),
        ...(prevRec?.limits ? { limits: prevRec.limits } : {}),
        ...(prevRec?.disk ? { disk: prevRec.disk } : {}),
        ...(overRec.subnets ? { subnets: overRec.subnets } : {}),
        ...(prevRec?.version ? { version: prevRec.version } : {}),
        ...(prevRec?.tasksOff?.length ? { tasksOff: prevRec.tasksOff } : {}),
        ...(source ? { source } : {}),
        ...(opts.outside ?? prevRec?.outside ? { outside: true as const } : {}),
        ...(prevRec?.granted?.length ? { granted: prevRec.granted } : {}),
        ...(prevRec?.guessed && opts.outside === undefined ? { guessed: prevRec.guessed } : {}),
        ...(prevRec?.setup ? { setup: prevRec.setup } : {}),
        ...(opts.preview ? { preview: { ...opts.preview, ...(prevRec?.preview?.seeded ? { seeded: prevRec.preview.seeded } : {}) } } : prevRec?.preview ? { preview: prevRec.preview } : {}),
      };
      // What somebody else's version was given is not for the next one that takes the owner's place.
      if (!foreign(draft)) delete draft.granted;
      const open = await this.planSetup(staging, meta, draft, opts, prevRec);
      // Before anything is made for it elsewhere (a sign-in client) or built: a required key with no value stops here,
      // unless its owner is asked for it before the first start.
      if (!draft.setup?.hold) {
        const steps = open.filter((x) => x.required && x.type !== 'card' && x.type !== 'todo');
        const missing = steps.flatMap((x) => (x.type === 'values' ? x.fields.filter((f) => f.required).map((f) => f.key) : wants(x)));
        if (missing.length) {
          const it = missing.length === 1 ? 'it' : 'them';
          if (prevRec && !opts.data && this.asksOwner(opts)) {
            // The version before keeps running. The owner is asked, and can answer without looking for where.
            prevRec.setup = { seen: [], at: new Date().toISOString(), ...(opts.by !== 'owner' ? { agent: true as const } : {}), update: steps.map((x) => (x.type === 'values' ? { ...x, fields: x.fields.filter((f) => f.required) } : x)), ...(opts.source ? { source: true as const } : {}), ...(withheld.length ? { withheld } : {}) };
            await this.state.write(state);
          }
          const how = opts.data ? 'the snapshot has none either, so restore only its data' : prevRec
            ? `set ${it} with tub.env.set (CLI: env ${name} KEY=value) and deploy again`
            : `send ${it} with the first deploy (CLI: deploy --add-env <file>; through the API, a .env in the zip), or keep ${it} as shared keys (keys.set) for every tub that needs ${it}`;
          throw new TubError(422, `.env has no value for ${missing.join(', ')}, which tub.yaml needs (required), so nothing was deployed: ${how}`);
        }
      }
      if (!this.asksOwner(opts)) {
        const undone = open.filter((x) => x.required && (x.type === 'card' || x.type === 'todo'));
        if (undone.length) issues.push({ level: 'warning', message: `nobody was asked here for ${undone.map((x) => x.title).join(', ')}, which its setup requires: see to it where the app was made` });
      }
      newClient = await this.syncAuth(name, staging, meta, draft, (message) => issues.push({ level: 'warning', message }));
      newApp = await this.syncShebang(name, staging, meta, draft);
      if (meta.shebang || meta.relay) issues.push(...(await shebangWarnings(staging, meta)));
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
      if (existing && !opts.data) built = await this.builtImages(name, live);
      // Images that arrived in the zip become this tub's images; the rest are built.
      const fromZip = new Set<string>();
      const files = await composeFiles(staging);
      // An image that came with it was made with the sender's settings: no use when other ones go into it here.
      const env = parseEnv(await readText(path.join(staging, '.env')));
      const own = setupKeys(meta).filter((k) => !sent.size || (env.get(k) ?? '') !== (sent.get(k) ?? ''));
      const stale = !opts.images && loaded.size > 0 && buildsWith(files, own);
      for (const svc of buildServices) {
        const ref = stale ? undefined : loaded.get(svc);
        if (ref) {
          await run('docker', ['tag', ref, builtImageName(name, svc)]);
          fromZip.add(svc);
        }
      }
      const hold = !!draft.setup?.hold;
      if (hold && fromZip.size) draft.setup!.images = [...fromZip];
      // A tub that waits for its owner is built when it has its answers (launch). Until then a build only shows
      // whether it works, so not when an answer goes into it.
      const toBuild = hold && buildsWith(files, setupKeys(meta)) ? [] : buildServices.filter((s) => !fromZip.has(s));
      // A site's runtime image, made before anything changes, like a build; and
      // its secrets and data kept from being served, whoever wrote its compose file.
      const composeText = await readText(path.join(staging, 'compose.yaml'));
      if (siteImagesIn(composeText).length) {
        // A folder with an already generated Compose file skips the build pack.
        // The CLI omits .env. Wait until after init and never replace a secret.
        if (composeText.startsWith(SITE_COMPOSE_MARK) && !existsSync(path.join(staging, '.env'))) {
          await writeFile(path.join(staging, '.env'), '', { flag: 'wx', mode: 0o600 });
        }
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
          if (opts.noCache) log.step('Without the build cache, pulling base images again');
          await staged().build(toBuild, log.output, builder, opts.noCache);
        } catch (err) {
          throw new TubError(422, `the build failed, so nothing changed: ${(err as Error).message}`);
        }
      }
      // Only the tub's own services that name an image: tubd's sidecars (the mesh) are built here and pulled from nowhere.
      const toPull = opts.pull && !hold ? await pulledServicesOf(staging) : [];
      if (toPull.length) {
        log.step(`Pulling newer images: ${toPull.join(', ')}`);
        try {
          await staged().pull(toPull, log.output);
        } catch (err) {
          throw new TubError(422, `pulling the images failed, so nothing changed: ${(err as Error).message}`);
        }
      }

      // Before anything changes: the version that is there now (a tub from
      // before history was kept gets its first one), and a snapshot of the data.
      let snapshot: string | undefined;
      if (existing) {
        if (!(await this.history.head(name))) {
          const old = await readMeta(live).catch(() => undefined);
          await this.history.commit(name, live, 'The version before history was kept', { exclude: old?.export.exclude, leftOut: logLeftOut(name) }).catch((e: Error) => console.error(`${name}: first version not recorded: ${e.message}`));
        }
        if (opts.data) {
          log.step('Putting the data of the snapshot back');
          snapshot = await opts.data.put(async (tree) => {
            await copyToCheck(staging, tree, KEEP_ON_UPDATE);
            await rm(path.join(tree, '.env'), { force: true });
            await copyFile(path.join(staging, '.env'), path.join(tree, '.env'));
            refuse((await this.examine(name, tree, Object.assign(this.compose(name, tree, draft), { unanswered }), meta, state)).issues);
          });
        } else if (opts.snapshot !== false && Snapshots.hasData(live)) {
          try {
            log.step('Taking a snapshot of the data');
            snapshot = (await this.takeSnapshot(name, prevRec!, { reason: opts.reason ?? 'deploy', by: opts.by, note: opts.message })).id;
          } catch (err) {
            issues.push({ level: 'warning', message: `no snapshot of the data was taken before this deploy: ${(err as Error).message}` });
          }
        }
      }

      if (existing) {
        await this.swapIn(name, staging, async () => {
          // With the data as it is now: the app may have changed it since, or `data` holds files that Compose reads.
          if (!opts.data) refuse((await this.examine(name, live, Object.assign(this.compose(name, live, draft), { unanswered }), meta, state)).issues);
        });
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
        await rename(this.overrideFile(name, staging), this.overrideFile(name));
      }
      built = undefined;

      // The new version in the history, before it is built: the history matches the folder even if the build fails.
      try {
        draft.version = (await this.history.commit(name, live, opts.message, {
          by: opts.by, exclude: meta.export.exclude, github: opts.github, outside: whose(draft),
          leftOut: (left) => issues.push(...leftOutNotes(left).map((message) => ({ level: 'warning' as const, message }))),
        })) ?? (await this.history.head(name));
      } catch (err) {
        issues.push({ level: 'warning', message: `this version was not added to the tub's history: ${(err as Error).message}` });
      }

      state.tubs[name] = draft;
      await this.state.write(state);
      if (!prevRec) await this.organizer.adopt(name, meta).catch(() => undefined);
      const releaseOld = async () => {
        if (prevRec?.shebang && prevRec.shebang.app !== draft.shebang?.app) await this.releaseApp(name, prevRec.shebang.app).catch((e: Error) => console.error(e.message));
      };
      // Recorded: from here on they are the tub's. A restore may still go back to the ones it had.
      if (!opts.data) {
        newClient = undefined;
        newApp = undefined;
        await releaseOld();
      }

      await this.volumeDirs(name, live);
      const compose = this.compose(name, live, draft);
      log.step(draft.setup?.hold ? 'Its owner sets it up first: it starts after that' : existing ? 'Starting the new version' : 'Starting it');
      started = true;
      try {
        await compose.up({ recreate: !!existing, onOutput: log.output });
      } catch (err) {
        // Its first start: its page says why it failed, and Start tries again.
        if (draft.setup?.first) await this.holdAgain(name, state, err as Error);
        throw err;
      }
      await rm(this.restartMark(name, draft), { force: true });
      if (draft.setup?.go) {
        delete draft.setup.go;
        delete draft.setup.first;
        if (!open.length) delete draft.setup;
        await this.state.write(state);
      }
      if (!hold && draft.version && buildServices.length) await this.keepImages(name, draft.version, buildServices).catch((e: Error) => log.step(`The images were not kept for going back later: ${e.message}`));
      await this.reapplyLimits(name, draft).catch((e: Error) => issues.push({ level: 'warning', message: `its limits were not applied again: ${e.message}` }));
      // The public service's port may have changed.
      if (hosts.length) await this.requireEdge().setRoutes(await this.routes(state));

      // The deploy has worked: now, and not before, say who owns the sign-in app.
      const recordedNow = await this.recordOwner(name, live, draft);
      if (recordedNow) await this.state.write(state).catch((e: Error) => console.error(`${name}: ${e.message}`));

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
      if (this.meshOn && meshRequested(draft)) setTimeout(() => void this.syncMesh().catch(() => undefined), 0);

      // Last, once the state is saved: it reads and writes the other tubs' records too.
      for (const message of await this.syncSuites(name, recordedNow)) issues.push({ level: 'warning', message });
      if (opts.data) await releaseOld();

      return {
        name,
        created: !existing,
        port,
        url: this.url(port),
        publicUrl: domain ? `https://${domain}` : undefined,
        // Agents asked for "online" kept hunting for how; the answer comes with the deploy.
        ...(!domain && meta.public ? { next: `Only on the owner's network so far. To put it online: shebang-tubs domain ${name}` } : {}),
        ...(draft.setup ? { setup: this.setupBrief(draft.setup, open), next: this.setupNext(name, draft.setup, open) } : {}),
        warnings: issues.filter((i) => i.level === 'warning'),
        built: toBuild,
        ...(draft.version ? { version: draft.version } : {}),
        ...(snapshot ? { snapshot } : {}),
        ...(pushed ? { pushed } : {}),
      };
    } catch (err) {
      await rm(this.overrideFile(name, staging), { force: true });
      if (built) await this.nameImages(name, built).catch((e: Error) => console.error(`${name}: images not named again: ${e.message}`));
      if (newClient) await this.cfg.providers?.release(newClient.provider, name, newClient.client).catch(() => undefined);
      if (newApp) await newApp().catch(() => undefined);
      throw opts.data ? await opts.data.back(err, started) : err;
    }
  }

  /**
   * The checks a version has to pass, on its files in `dir`: that they are the tub's own, and lintTub on what Compose
   * makes of them. Compose reads the tub only when `judge` has let the files pass that it would read. `dataOf`: where
   * the tub's data is, if not there.
   */
  private async examine(name: string, dir: string, compose: TubCompose, meta: TubMeta, state: InstanceState, { dataOf, judge = refuse }: { dataOf?: string; judge?: (issues: LintIssue[]) => void } = {}): Promise<{ config: ComposeConfig; issues: LintIssue[] }> {
    const own = strayFiles(dir);
    judge(own);
    const named = await lintFiles(dir, (values) => compose.fillIn(values));
    judge(named.always);
    const [config, exporting] = await Promise.all([compose.config(), compose.exportConfig()]).catch((err: unknown) => {
      // What Compose says may be about such a file, and quote it.
      const files = [...own, ...named.always, ...named.whileOn];
      refuse(files.length ? [...files, { level: 'error', message: 'Compose can\'t read this tub either. Correct the above to see why' }] : []);
      throw err;
    });
    const kept = new Set(namedVolumes(parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8'))));
    const issues = lintTub({ tubDir: dir, dataOf, config, exporting, meta, takenPorts: takenPorts(state, name), keptVolumes: kept });
    issues.push(...named.whileOn.filter((i) => Object.hasOwn(config.services, i.service!) || Object.hasOwn(exporting.services, i.service!)));
    return { config, issues };
  }

  /** Puts the version in `staging` in the place of the one the tub has, and runs `check`. If that fails, the tub has its files back. */
  private async swapIn(name: string, staging: string, check: () => Promise<void>): Promise<void> {
    const live = this.tubDir(name);
    const old = this.stagingDir(name);
    const via = path.join(this.stateDir, 'staging');
    const putBack = [await keepFile(path.join(live, '.env'), via), await keepFile(this.overrideFile(name), via)];
    let out = false;
    try {
      await moveCode(live, old);
      out = true;
      await moveCode(staging, live);
      await rename(path.join(staging, '.env'), path.join(live, '.env'));
      await rename(this.overrideFile(name, staging), this.overrideFile(name));
      await mkdir(path.join(live, 'restore'), { recursive: true });
      await check();
    } catch (err) {
      try {
        if (out) for (const entry of await readdir(live)) if (!KEEP_ON_UPDATE.has(entry)) await rm(path.join(live, entry), { recursive: true, force: true });
        await moveCode(old, live);
        for (const put of putBack) await put();
      } catch (e) {
        (err as Error).message += `. Going back failed too: ${(e as Error).message}. The files of the version before are in ${old}`;
        throw err;
      }
      await rm(old, { recursive: true, force: true });
      throw err;
    }
    await rm(old, { recursive: true, force: true }).catch((e: Error) => console.error(`${name}: the files of the version before are still in ${old}: ${e.message}`));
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
   * data stays as it is now), or the alert says what is in place when that
   * fails too. Each deploy can choose; the default is to keep the new version
   * and not wait.
   */
  async settle<R extends DeployResult>(name: string, result: R, opts: { wait?: boolean; onFailure?: 'keep' | 'revert'; timeoutMs?: number; by?: string }): Promise<R & { health?: HealthWait; reverted?: DeployResult & { from: string } }> {
    if (!opts.wait && opts.onFailure !== 'revert') return result;
    const health = await this.waitHealthy(name, { timeoutMs: opts.timeoutMs ?? 300_000 });
    // One that waits for its owner has not failed.
    if (health.state === 'healthy' || health.state === 'setup' || opts.onFailure !== 'revert' || result.created) return { ...result, health };
    const before = (await this.versions(name, 5)).versions.find((v) => v.sha !== result.version);
    if (!before) return { ...result, health };
    const reverted = await this.revert(name, before.sha, opts.by, true).catch(async (failed: unknown) => {
      const err = failed instanceof Error ? failed : new Error(String(failed));
      const version = (await this.state.read()).tubs[name]?.version;
      const left = version === result.version ? 'The version that failed is still in place' : `${before.short} is in place now, but its deploy failed`;
      const title = `${name} failed after its deploy and could not go back to ${before.short}`;
      const issues = (err instanceof TubError ? err.issues ?? [] : []).map((i) => `${i.service ? `${i.service}: ` : ''}${i.message}`);
      void this.cfg.alerts?.emit('deploy.failed', {
        tub: name,
        title,
        detail: `${health.reason ?? health.state}\nGoing back failed: ${[err.message, ...issues].join(': ')}\n${left}\nLogs: GET /v1/tubs/${name}/deploys`,
        key: `deploy.failed:${name}`,
      });
      err.message = `${title}: ${err.message}. ${left}`;
      throw err;
    });
    void this.cfg.alerts?.emit('deploy.failed', {
      tub: name,
      title: `${name} failed after its deploy, so it went back to ${before.short}`,
      detail: `${health.service ? `${health.service}: ` : ''}${health.reason ?? health.state}`,
      key: `deploy.reverted:${name}:${result.version ?? ''}`,
    });
    return { ...result, health, reverted: { ...reverted, from: result.version ?? '' } };
  }

  /**
   * Deploys the tub's current version again: builds afresh (without the
   * cache if asked) and pulls the images it doesn't build, such as a :latest
   * that CI just pushed. Its data stays, with a snapshot first.
   */
  redeploy(name: string, opts: { noCache?: boolean; by?: string } = {}): Promise<DeployResult> {
    return this.busy(name, 'deploying', async () => {
      await this.known(name);
      const sha = await this.history.head(name);
      if (!sha) throw new TubError(409, `${name} has no version to deploy again yet: deploy it first`);
      const subject = (await this.history.git(name, ['log', '-1', '--format=%s', sha])).trim();
      return this.deployVersion(name, sha, { by: opts.by, reason: 'deploy', message: `Redeployed ${sha.slice(0, 7)} (${subject.replace(/^Redeployed \w+ \((.*)\)$/, '$1')})${opts.noCache ? ' without the build cache' : ''}`, fresh: { noCache: opts.noCache } });
    });
  }

  /** A new deploy hook for CI (any earlier one stops working). The token is returned this once; only its sha256 is kept. */
  async createHook(name: string): Promise<{ token: string; path: string; url?: string }> {
    const token = `tubh_${randomBytes(24).toString('base64url')}`;
    await this.busy(name, 'updating', async () => {
      const state = await this.known(name);
      state.tubs[name].hook = { hash: createHash('sha256').update(token).digest('hex'), since: new Date().toISOString() };
      await this.state.write(state);
    });
    const p = `/v1/hooks/deploy/${name}`;
    const host = this.cfg.edge?.dashboardHost;
    return { token, path: p, ...(host ? { url: `https://${host}${p}` } : {}) };
  }

  /** Stops the tub's deploy hook. */
  deleteHook(name: string): Promise<TubInfo> {
    return this.busy(name, 'updating', async () => {
      const state = await this.known(name);
      delete state.tubs[name].hook;
      await this.state.write(state);
      return this.info(name, state);
    });
  }

  /**
   * CI calling the tub's deploy hook with its token: a tub that follows
   * GitHub deploys the branch's newest commit, any other deploys its current
   * version again, pulling newer images. Without `wait` it answers at once.
   */
  async runHook(name: string, token: string, opts: { wait?: boolean } = {}): Promise<{ accepted: true; deploy?: unknown }> {
    if (!TUB_NAME.test(name)) throw new TubError(404, 'no such hook');
    const rec = (await this.state.read()).tubs[name];
    const want = rec?.hook?.hash;
    const got = createHash('sha256').update(token).digest();
    if (!want || !timingSafeEqual(Buffer.from(want, 'hex'), got)) throw new TubError(401, 'no such hook, or the token is wrong');
    const go = async () => {
      if (rec.source) return this.checkSource(name, { force: true, by: 'hook' });
      return this.settle(name, await this.redeploy(name, { by: 'hook' }), { wait: true, by: 'hook' });
    };
    if (opts.wait) return { accepted: true, deploy: await go() };
    void go().catch((err: Error) => console.error(`deploy hook for ${name}: ${err.message}`));
    return { accepted: true };
  }

  /**
   * Puts an earlier version of the tub's code back, through a deploy: the
   * data stays as it is (a snapshot of it is taken first), and the revert is
   * itself a new version, so it can be undone the same way.
   */
  revert(name: string, ref: string, by?: string, quiet?: boolean): Promise<DeployResult> {
    return this.busy(name, 'reverting', async () => {
      await this.known(name);
      const sha = await this.history.resolve(name, ref);
      return this.deployVersion(name, sha, { by, reason: 'revert', quiet });
    });
  }

  private async deployVersion(name: string, sha: string, opts: { by?: string; reason?: SnapshotReason; data?: RestoredData; quiet?: boolean; message?: string; fresh?: { noCache?: boolean } }): Promise<DeployResult> {
    const subject = (await this.history.git(name, ['log', '-1', '--format=%s', sha])).trim();
    const staging = this.stagingDir(name);
    await mkdir(staging, { recursive: true });
    try {
      await this.history.extract(name, sha, staging);
      // A fresh redeploy builds again and pulls; a revert starts from the images it kept.
      const images = opts.fresh ? new Map<string, string>() : await this.keptImages(name, sha, await buildServicesOf(staging).catch(() => []));
      // An earlier version may be from when somebody else's code ran here, or the owner's still did.
      let outside = opts.fresh ? undefined : await this.history.outside(name, sha);
      // Nobody could tell then: not the owner's, who has the tub now.
      if (outside === 'unknown') outside = foreign((await this.known(name)).tubs[name]!) ? undefined : true;
      return await this.deployStaged(name, staging, {
        ...(images.size ? { images } : {}),
        ...(outside !== undefined ? { outside } : {}),
        ...(opts.fresh ? { pull: true, ...(opts.fresh.noCache ? { noCache: true } : {}) } : {}),
        message: opts.message ?? `Reverted to ${sha.slice(0, 7)} (${subject.replace(/^Reverted to \w+ \((.*)\)$/, '$1')})`,
        by: opts.by,
        reason: opts.reason,
        data: opts.data,
        quiet: opts.quiet,
        facts: await this.factsOf(name, sha, subject),
      });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** What a version put back was when it first ran, for the deploy graph. */
  private async factsOf(name: string, sha: string, subject: string): Promise<DeployFacts> {
    const first = (await this.deploys.list(name)).filter((r) => r.ok && r.version === sha).at(-1);
    const at = first?.code?.at ?? first?.startedAt ?? (await this.history.git(name, ['log', '-1', '--format=%aI', sha]).catch(() => '')).trim();
    const title = first?.code?.title ?? first?.git?.subject ?? titleOf(subject);
    return { ...(first?.git ? { git: first.git } : {}), ...(first?.from ? { from: first.from } : {}), ...(at ? { code: { version: first?.code?.version ?? sha, at, title } } : {}) };
  }

  /** After a deploy the owner asked for here: a tub set to roll back a deploy that fails does so for this one too. */
  async chosenSettle<R extends DeployResult>(name: string, result: R, by?: string): Promise<R & { health?: HealthWait; reverted?: DeployResult & { from: string } }> {
    const onFailure = (await this.state.read()).tubs[name]?.source?.onFailure;
    return this.settle(name, result, { ...(onFailure ? { onFailure } : {}), timeoutMs: 180_000, by });
  }

  /**
   * A version's code, as the key its kept images go by: the same code
   * reverted to later has the same tree. Somebody else's has images of its
   * own, since the owner's may have shared keys built in, and so may those
   * from while nobody could tell.
   */
  private async treeOf(name: string, sha: string): Promise<string> {
    const tree = (await this.history.git(name, ['rev-parse', `${sha}^{tree}`])).trim().slice(0, 16);
    const outside = await this.history.outside(name, sha);
    return outside === 'unknown' ? `${tree}-unknown` : outside ? `${tree}-outside` : tree;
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
    // One from while nobody could tell whose it was is built again, with the keys it may have now.
    if (!tree || tree.endsWith('-unknown')) return out;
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
      const rec = (await this.state.read()).tubs[name];
      const sha = await this.history.commit(name, dir, message, { by, exclude: meta?.export.exclude, ...(rec ? { outside: whose(rec) } : {}), leftOut: logLeftOut(name) });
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
      for (const tell of this.takers) tell(name, snapshot.id);
      return snapshot;
    } finally {
      if (paused.length) await compose.start(paused);
    }
  }

  /** The snapshots, for whoever keeps copies of them elsewhere. */
  readonly shelf: SnapshotShelf = {
    onTaken: (fn) => {
      this.takers.add(fn);
      return () => void this.takers.delete(fn);
    },
    tubs: async () => Object.keys((await this.state.read()).tubs),
    list: (tub) => this.snapshots.list(tub),
    file: (tub, id) => this.snapshots.downloadOf(tub, id),
    copied: (tub, id, at) => this.snapshots.mark(tub, id, { offsite: at }),
    takeIn: (tub, id, fetch, by) => this.busy(tub, 'fetching a snapshot', async () => {
      await this.known(tub);
      const have = await this.snapshots.get(tub, id).catch((err: unknown) => {
        // Not there is why it is fetched. Anything else is no id, and the file below is named after it.
        if (!(err instanceof TubError && err.status === 404)) throw err;
      });
      if (have) return have;
      const tmp = path.join(this.stateDir, 'staging', `pull-${tub}-${id}.zip`);
      try {
        await fetch(tmp);
        const at = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z/.exec(id);
        return await this.snapshots.adopt(tub, id, tmp, {
          at: at ? `${at[1]}-${at[2]}-${at[3]}T${at[4]}:${at[5]}:${at[6]}.${at[7]}Z` : new Date().toISOString(),
          reason: 'manual',
          ...(by ? { by } : {}),
          note: 'Fetched back from off-site storage',
          offsite: new Date().toISOString(),
        });
      } finally {
        await rm(tmp, { force: true });
      }
    }),
  };

  /**
   * Puts a snapshot's data back (data/, restore/ and .env); with `code`, the
   * code the tub ran when it was taken too. A snapshot of the data as it is
   * now comes first, so a restore can be undone. The tub runs on until that
   * code has passed every check and is built. If it fails after that, the tub
   * goes back to what it was.
   */
  restoreSnapshot(name: string, id: string, opts: { code?: boolean; by?: string } = {}): Promise<{ restored: string; safety?: string; deploy?: DeployResult; info: TubInfo }> {
    return this.busy(name, 'restoring', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      const snap = await this.snapshots.get(name, id);
      if (opts.code && !snap.code) throw new TubError(409, 'this snapshot is older than the tub\'s history, so it records no code version: restore its data only');
      const dir = this.tubDir(name);
      if (!existsSync(dir)) throw new TubError(409, `the folder of ${name} is gone: deploy it again, then restore the data`);
      checkOwn(dir, ['data', 'restore']);
      const taken = snap.at.slice(0, 16).replace('T', ' ');
      const compose = this.compose(name, dir, rec);
      const env = await readText(path.join(dir, '.env'));
      const managed = Object.fromEntries(
        env.split('\n').flatMap((l) => {
          const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l);
          return m && MANAGED_ENV.has(m[1]!) ? [[m[1]!, m[2]!]] : [];
        }),
      );
      const was: Before = { rec, deployment: this.deployments.get(name), images: await this.builtImages(name, dir), putOverrideBack: await keepFile(this.overrideFile(name), path.join(this.stateDir, 'staging')), code: this.stagingDir(name) };
      const put = async (check: (tree: string) => Promise<void>) => {
        was.cutShort = existsSync(this.restartMark(name, rec));
        was.ran = (await compose.ps()).some((s) => ['running', 'restarting', 'paused'].includes(s.state)) || was.cutShort;
        if (Snapshots.hasData(dir)) {
          // Its export starts services of the tub, by the names of their images: those must not be the other version's yet.
          const built = await this.builtImages(name, dir);
          await this.nameImages(name, was.images);
          try {
            was.safety = (await this.takeSnapshot(name, rec, { reason: 'restore', by: opts.by, note: `Before restoring ${taken}`, prune: false })).id;
          } finally {
            await this.nameImages(name, built);
          }
        }
        was.head = await this.history.head(name);
        was.leftOut = Snapshots.leftOut(dir, (await readMeta(dir)).export.exclude, this.snapshotDisk(rec));
        was.stopped = true;
        await compose.stop();
        await this.snapshots.restore(name, id, dir, { ...this.snapshotDisk(rec), swapping: async (tree) => { await check(tree); was.dataGone = true; } });
        if (Object.keys(managed).length) await setEnv(path.join(dir, '.env'), managed);
        return was.safety;
      };
      const back = (err: unknown, started: boolean) => this.goBack(name, was, err, started);
      let deploy: DeployResult | undefined;
      let safety: string | undefined;
      if (opts.code && snap.code !== (rec.version ?? (await this.history.head(name)))) {
        const sha = await this.history.resolve(name, snap.code!);
        const data: RestoredData = {
          env: withEnv(await this.snapshots.envOf(name, id, dir), managed),
          put: async (check) => {
            await put(check);
            await moveCode(dir, was.code);
            was.codeGone = true;
            return was.safety;
          },
          back,
        };
        deploy = await this.deployVersion(name, sha, { by: opts.by, data, message: `Restored the code and data of ${taken} (${sha.slice(0, 7)})` });
        safety = deploy.snapshot;
        await rm(was.code, { recursive: true, force: true }).catch((e: Error) => console.error(`${name}: its code from before the restore is still in ${was.code}: ${e.message}`));
      } else {
        try {
          // This version runs already. What refuses it is only what comes with that data.
          const meta = await readMeta(dir);
          const had: LintIssue[] = [];
          const note = (issues: LintIssue[] = []) => void had.push(...issues);
          await this.examine(name, dir, compose, meta, state, { judge: note }).then((r) => note(r.issues), (err: TubError) => note(err.issues));
          const judge = (issues: LintIssue[]) => refuse(issues.filter((i) => !had.some((h) => isDeepStrictEqual(h, i))));
          safety = await put(async (tree) => {
            await copyToCheck(dir, tree, KEEP_ON_UPDATE);
            const override = this.overrideFile(name, tree);
            await copyFile(this.overrideFile(name), override);
            try {
              judge((await this.examine(name, tree, this.compose(name, tree, rec, managed), meta, state, { judge })).issues);
            } finally {
              await rm(override, { force: true });
            }
          });
          await compose.up({ repair: was.cutShort });
          await rm(this.restartMark(name, rec), { force: true });
        } catch (err) {
          throw await back(err, false);
        }
      }
      await this.snapshots.prune(name).catch((e: Error) => console.error(`${name}: old snapshots not deleted: ${e.message}`));
      return { restored: id, ...(safety ? { safety } : {}), ...(deploy ? { deploy } : {}), info: await this.info(name, await this.state.read()) };
    });
  }

  /** After a restore that failed: the tub's code, data and record as they were, started if it ran. `started`: the snapshot's version was. Resolves to the error to give. */
  private async goBack(name: string, was: Before, failed: unknown, started: boolean): Promise<unknown> {
    const err = failed instanceof Error ? failed : new Error(String(failed));
    const dir = this.tubDir(name);
    const but = was.dataGone && was.leftOut?.length ? `, except ${was.leftOut.join(', ')}, which no snapshot holds` : '';
    try {
      // Also for a tub that was never stopped: a build has taken over these names, and the next start goes by them.
      await this.nameImages(name, was.images);
      if (!was.stopped) return failed;
      // While its files are here: that version may have services this one doesn't. The containers stay, since an app may
      // keep files in them, and the next start replaces those that aren't this version's.
      if (started) await this.compose(name, dir, (await this.state.read()).tubs[name]).stop();
      if (was.codeGone) for (const entry of await readdir(dir)) if (!KEEP_ON_UPDATE.has(entry)) await rm(path.join(dir, entry), { recursive: true, force: true });
      for (const entry of await readdir(was.code).catch(() => [])) await rename(path.join(was.code, entry), path.join(dir, entry));
      await rm(was.code, { recursive: true, force: true });
      await was.putOverrideBack();
      if (was.deployment) this.deployments.set(name, was.deployment);
      if (was.head) await this.history.git(name, ['update-ref', 'refs/heads/main', was.head]);
      const state = await this.state.read();
      state.tubs[name] = was.rec;
      await this.state.write(state);
      const compose = this.compose(name, dir, was.rec);
      if (!started) await compose.stop();
      if (was.dataGone && was.safety) await this.snapshots.restore(name, was.safety, dir, this.snapshotDisk(was.rec));
      if (was.ran) {
        await compose.up({ repair: started || was.cutShort });
        await rm(this.restartMark(name, was.rec), { force: true });
        await this.reapplyLimits(name, was.rec).catch((e: Error) => console.error(`${name}: limits not applied: ${e.message}`));
      }
      if (hostnamesOf(was.rec).length) await this.requireEdge().setRoutes(await this.routes(state)).catch((e: Error) => console.error(`${name}: routes not set again: ${e.message}`));
      err.message = `the restore failed, so ${name} is back on the code and data it had${but}: ${err.message}`;
    } catch (e) {
      const code = (await readdir(was.code).catch(() => [])).length ? `. Its code from before is in ${was.code}` : '';
      err.message = `the restore failed: ${err.message}. Going back failed too: ${(e as Error).message}${!was.dataGone ? '. Its data was not touched' : was.safety ? `. Its data from before is in snapshot ${was.safety}${but}` : ''}${code}`;
    }
    return err;
  }

  /** The images a tub built for its services, by id, for those that exist. */
  private async builtImages(name: string, dir: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const svc of await buildServicesOf(dir).catch(() => [])) {
      const id = (await run('docker', ['image', 'inspect', '--format', '{{.Id}}', builtImageName(name, svc)]).catch(() => '')).trim();
      if (id) out.set(svc, id);
    }
    return out;
  }

  /** Gives a tub's images, by id, the names its services start from. */
  private async nameImages(name: string, images: Map<string, string>): Promise<void> {
    for (const [svc, id] of images) await run('docker', ['tag', id, builtImageName(name, svc)]);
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
  setSnapshotLimits(name: string, l: { maxAgeDays?: number | null; maxCount?: number | null; maxBytes?: number | null; everyHours?: number | null }): Promise<Limits & { own: (keyof Limits)[] }> {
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
      if (this.activity.has(name)) continue;
      if (this.snapshots.limits(name).maxAgeDays) {
        await this.busy(name, 'pruning snapshots', () => this.snapshots.prune(name, now)).catch((e: Error) => console.error(e.message));
      }
      if (!Snapshots.hasData(this.tubDir(name)) || !(await this.snapshots.due(name, now))) continue;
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

  /** The time zone tubd's clock is in, which schedules follow. */
  private zone(): string {
    return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }

  /** The tub's tasks from its tub.yaml: each with whether it is on, its next run and its last; every run kept; and the time zone their schedules are in. */
  async tasks(name: string): Promise<{ tasks: (TaskDecl & { on: boolean; next?: string; last?: TaskRun; running: boolean })[]; runs: TaskRun[]; zone: string }> {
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
      runs,
      zone: this.zone(),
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
      // Nor in one that waits for its setup: there is nothing to run them in.
      if (this.activity.has(name) || state.tubs[name]!.setup?.hold) continue;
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

  private github(): CodeAccount {
    const gh = this.cfg.github;
    if (!gh) throw new TubError(409, 'GitHub is off. Turn it on in Settings.');
    if (!gh.connected) throw new TubError(409, 'connect GitHub first (Settings > GitHub)');
    return gh;
  }

  /** The commit at the tip of the branch, or undefined when the branch does not exist (an empty repository). */
  private async remoteSha(url: string, branch: string): Promise<string | undefined> {
    const out = await run('git', ['ls-remote', '--heads', '--', url, `refs/heads/${branch}`], { env: { GIT_TERMINAL_PROMPT: '0', ...this.github().gitEnv() } });
    return out.split('\n').map((l) => l.split('\t')).find(([, ref]) => ref === `refs/heads/${branch}`)?.[0];
  }

  /** A fetched commit's date and first line. */
  private async commitFacts(name: string, sha: string): Promise<{ at: string; subject: string }> {
    const [at = '', subject = ''] = (await this.history.git(name, ['log', '-1', '--format=%cI%x1f%s', sha])).trim().split('\x1f');
    return { at, subject };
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
      await this.settleOwner(name);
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
      // Somebody else's code, unless GitHub says the owner can push to it. The tub itself is marked once it runs it.
      src.outside = repo.push !== true;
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
      // Previews of the last repository or branch that never ran: their deploys stay in the graph.
      const now = await this.state.read();
      for (const [key, f] of Object.entries(prev?.previewFailed ?? {})) {
        if (f.tub && !now.tubs[f.tub]) await this.keepEnded(name, endedOf(key, f), { how: 'stopped', at: new Date().toISOString() });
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
      await this.settleOwner(name);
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
    const outside = await this.trustOf(name, src);
    try {
      sha = await this.fetchSource(name, src);
      const tree = `${sha}:${src.dir}`;
      const kind = (await this.history.git(name, ['cat-file', '-t', tree]).catch(() => '')).trim();
      if (kind !== 'tree') throw new TubError(422, `${src.repo} has no folder ${src.dir || '/'} on ${src.branch}`);
      const commit = await this.commitFacts(name, sha);
      const staging = this.stagingDir(name);
      await mkdir(staging, { recursive: true });
      try {
        await this.history.extract(name, tree, staging);
        const now = new Date().toISOString();
        const { failed: _f, error: _e, pending: _p, ...rest } = src;
        return await this.deployStaged(name, staging, {
          message: `Deployed ${src.repo}@${sha.slice(0, 7)}: ${commit.subject}`,
          facts: { git: { branch: src.branch, sha, ...commit } },
          by: by ?? 'github',
          github: `${src.repo}@${sha}`,
          source: { ...rest, sha, checkedAt: now },
          ...(src.build ? { build: src.build } : {}),
          outside,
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
        // An index of its own, and no folder: this only puts one tree inside another.
        const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
        await this.history.git(name, parent ? ['read-tree', parent] : ['read-tree', '--empty'], { env });
        await this.history.forget(name, src.dir, env);
        await this.history.git(name, ['read-tree', '-i', `--prefix=${src.dir}/`, tubTree], { env });
        tree = (await this.history.git(name, ['write-tree'], { env })).trim();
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

  /** How many tubs follow a GitHub repository. */
  async following(): Promise<number> {
    return Object.values((await this.state.read()).tubs).filter((t) => t.source).length;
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
      if (this.previewsAny(state, name)) await this.syncPreviews(name).catch((e: Error) => console.error(`${name} previews: ${e.message}`));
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

  /** Run every minute: looks for what to alert about while someone listens, and tidies up either way. */
  async watch(): Promise<void> {
    void this.departures.sweep();
    const { alerts } = this.cfg;
    if (!alerts) return;
    const limits = await alerts.limits();
    if (limits) await this.watchTubs(alerts, limits);
    await this.watchRest(alerts);
  }

  /**
   * Looks at every tub and the disk, for alerts: a service restarting,
   * unhealthy, or stopped with an error while the rest of its tub runs; and
   * the disk above the alert threshold. A tub tubd is busy with, or that is
   * stopped altogether, is left alone.
   */
  private async watchTubs(alerts: NonNullable<StoreConfig['alerts']>, { diskPercent: limit }: AlertLimits): Promise<void> {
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
      if (used >= limit) await alerts.emit('disk.full', { title: `The disk is ${used} % full`, detail: `Tubs live in ${this.tubsDir}. Free space: delete old snapshots, prune images (POST /v1/images/prune), or move data.`, key: 'disk.full' });
      else if (alerts.isOpen('disk.full') && used < limit - 2) await alerts.resolve('disk.full', { title: `The disk is back under ${limit} % (${used} %)`, key: 'disk.full' });
    } catch {
      // statfs unsupported: no disk alerts
    }
    await this.watchNetworks(alerts).catch((e: Error) => console.error(`tub networks: ${e.message}`));
  }

  /** The checks of src/watch.ts. */
  private async watchRest(alerts: NonNullable<StoreConfig['alerts']>): Promise<void> {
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
      cleanAbove: () => this.cfg.instance?.cleaningAbove,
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
  async deployTemplate(slug: string, opts: { name?: string; env?: Record<string, string>; by?: string; wait?: boolean; askFirst?: boolean } = {}): Promise<DeployResult & { template: string; health?: HealthWait }> {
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
        return await this.deployStaged(name, staging, { message: `Deployed the ${t.title} template${t.tested ? '' : ' (untested)'}`, by: opts.by, outside: true, template: slug, ...(opts.askFirst ? { askFirst: true } : {}) });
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

  // --- previews of pull requests and branches ---------------------------------

  /** Whether GitHub is to be asked about the tub's previews: they are on, one runs, or a branch's waits for a commit that works. */
  private previewsAny(state: InstanceState, name: string): boolean {
    const src = state.tubs[name]?.source;
    return !!src && (!!src.previews?.on || Object.values(state.tubs).some((r) => r.preview?.of === name) || Object.keys(src.previewFailed ?? {}).some((k) => k.startsWith('branch:')));
  }

  /** A tub's preview settings, its previews and those that would not deploy. */
  async previews(name: string): Promise<{ settings: PreviewSettings; previews: (PreviewOf & { name: string; port?: number; localUrl?: string; publicUrl?: string })[]; failed: Record<string, PreviewFailure> }> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    return {
      settings: src?.previews ?? { on: false },
      previews: Object.entries(state.tubs)
        .filter(([, r]) => r.preview?.of === name)
        .map(([n, r]) => ({ name: n, ...r.preview!, ...(r.port ? { port: r.port, localUrl: this.url(r.port) } : {}), ...(r.domain ? { publicUrl: `https://${r.domain}` } : {}) }))
        .sort((a, b) => (b.pr ?? 0) - (a.pr ?? 0) || a.branch.localeCompare(b.branch)),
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
   * Brings the tub's previews in line with GitHub: a new or updated pull
   * request is deployed, a closed one (or one previews no longer cover) is
   * removed, and a branch previewed by name follows its commits until it is
   * merged or deleted. A commit that failed is not tried again.
   */
  async syncPreviews(name: string, opts: { force?: boolean; by?: string } = {}): Promise<{ deployed: string[]; removed: string[]; failed: Record<string, string> }> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    if (!src) throw new TubError(409, `${name} does not follow a GitHub repository`);
    const settings = src.previews;
    const mine = Object.entries(state.tubs).filter(([, r]) => r.preview?.of === name && r.preview.pr);
    const open = settings?.on || mine.length ? await this.github().pulls(src.repo, src.branch) : [];
    const pulls = settings?.on ? wanted(open, settings) : [];
    // Previews deployed by hand stay while their pull request is open.
    for (const [, r] of mine) {
      const p = r.preview?.manual ? open.find((x) => x.number === r.preview!.pr) : undefined;
      if (p && !pulls.includes(p)) pulls.push(p);
    }
    const keep = new Map(pulls.map((p) => [previewName(name, p.number), p]));
    const out = { deployed: [] as string[], removed: [] as string[], failed: {} as Record<string, string> };
    for (const [n, r] of mine) {
      if (keep.has(n)) continue;
      const end = await this.pullEnd(src, r.preview!.pr!);
      await this.removeOne(n, end).then(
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
        await this.deployPreview(name, targetOf(p), opts.by);
        out.deployed.push(n);
      } catch (err) {
        out.failed[n] = (err as Error).message;
      }
    }
    // Failures of pull requests that are gone are forgotten; their deploys stay in the graph.
    const now = (await this.state.read()).tubs[name]?.source;
    for (const [key, f] of Object.entries(now?.previewFailed ?? {})) {
      if (!f.pr && key.startsWith('branch:')) continue;
      if (!open.some((p) => String(p.number) === key)) await this.dropFailure(name, key, await this.pullEnd(src, Number(key)));
    }
    await this.syncBranches(name, opts, out);
    return out;
  }

  /** The branches previewed by name: each follows its commits, and goes when it is merged or deleted. */
  private async syncBranches(name: string, opts: { force?: boolean; by?: string }, out: { deployed: string[]; removed: string[]; failed: Record<string, string> }): Promise<void> {
    const state = await this.state.read();
    const src = state.tubs[name]?.source;
    if (!src) return;
    const running = Object.entries(state.tubs).filter(([, r]) => r.preview?.of === name && !r.preview.pr).map(([n, r]) => ({ n, branch: r.preview!.branch, sha: r.preview!.sha, since: r.createdAt }));
    const waiting = Object.entries(src.previewFailed ?? {}).filter(([k, f]) => k.startsWith('branch:') && f.tub && !state.tubs[f.tub]).map(([, f]) => ({ n: f.tub!, branch: f.branch!, sha: f.sha, since: f.at }));
    for (const b of [...running, ...waiting]) {
      try {
        const now = await this.branchNow(src, b);
        if ('how' in now) {
          if (state.tubs[b.n]) await this.removeOne(b.n, now);
          await this.dropFailure(name, `branch:${b.branch}`, now);
          out.removed.push(b.n);
        } else if (opts.force || (now.sha !== b.sha && now.sha !== src.previewFailed?.[`branch:${b.branch}`]?.sha)) {
          if (await this.deployPreview(name, { branch: b.branch, sha: now.sha, update: true }, opts.by)) out.deployed.push(b.n);
        }
      } catch (err) {
        out.failed[b.n] = (err as Error).message;
      }
    }
  }

  /** How a pull request that is not covered any more ended. */
  private async pullEnd(src: Source, pr: number): Promise<Ending> {
    const now = new Date().toISOString();
    const p = await this.github().pull(src.repo, pr).catch(() => undefined);
    if (p?.mergedAt) return { how: 'merged', at: p.mergedAt };
    return p?.open ? { how: 'stopped', at: now } : { how: 'closed', at: p?.closedAt ?? now };
  }

  /** A branch's newest commit, or how it ended: merged (also squashed or rebased, by its pull request) or deleted. */
  private async branchNow(src: Source, b: { branch: string; sha: string; since: string }): Promise<{ sha: string } | Ending> {
    const gh = this.github();
    const sha = await this.remoteSha(src.url, b.branch);
    const now = new Date().toISOString();
    if (await gh.compare(src.repo, src.branch, sha ?? b.sha).then((c) => c.ahead === 0, (e: unknown) => { if (sha) throw e; return false; })) {
      // When what runs already holds it, that deploy is where it came in.
      const held = src.sha ? await gh.compare(src.repo, src.sha, sha ?? b.sha).then((c) => c.ahead === 0, () => false) : false;
      return { how: 'merged', at: now, ...(held ? { held: true } : {}) };
    }
    const pull = await gh.mergedPull(src.repo, b.branch).catch((e: unknown) => { if (sha) throw e; return undefined; });
    // A name can be used again: only a merge of this commit, or one since the preview began, is this branch's.
    if (pull && (sha ? pull.sha === sha : pull.sha === b.sha || Date.parse(pull.mergedAt) >= Date.parse(b.since))) return { how: 'merged', at: pull.mergedAt, pr: pull.number, url: pull.url };
    return sha ? { sha } : { how: 'closed', at: now };
  }

  /** Forgets a preview that would not deploy. One that never ran keeps its deploys in the graph. */
  private async dropFailure(name: string, key: string, end: Ending): Promise<void> {
    await this.exclusive(async () => {
      const state = await this.state.read();
      const src = state.tubs[name]?.source;
      const f = src?.previewFailed?.[key];
      if (!src || !f) return;
      delete src.previewFailed![key];
      if (!Object.keys(src.previewFailed!).length) delete src.previewFailed;
      await this.state.write(state);
      if (f.tub && !state.tubs[f.tub]) await this.keepEnded(name, endedOf(key, f), end);
    });
  }

  /** Keeps a preview's deploys under the tub it previewed. */
  private async keepEnded(parent: string, of: Omit<EndedBranch, 'how' | 'at' | 'into'>, end: Ending): Promise<void> {
    const { held, ...rest } = end;
    const into = held ? (await this.deploys.list(parent)).find((r) => r.ok && r.git && !r.code)?.id : undefined;
    await this.deploys.archive(parent, { ...of, ...rest, ...(into ? { into } : {}) }).catch((e: Error) => console.error(`${of.tub}: its deploys were not kept: ${e.message}`));
  }

  /**
   * Deploys one pull request's preview now, whatever the settings say (an
   * agent can preview a fork's pull request it has read). A new preview gets
   * an address beside the tub's and runs the seed command.
   */
  async previewPull(name: string, pr: number, by?: string): Promise<PreviewDeploy> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    if (!src) throw new TubError(409, `${name} does not follow a GitHub repository`);
    const pull = (await this.github().pulls(src.repo, src.branch)).find((p) => p.number === pr);
    if (!pull) throw new TubError(404, `${src.repo} has no open pull request #${pr} into ${src.branch}`);
    return (await this.deployPreview(name, targetOf(pull), by, true))!;
  }

  /** Deploys a preview of a branch of the followed repository, updated with its commits until it is stopped, merged or deleted. */
  async previewBranch(name: string, branch: string, by?: string): Promise<PreviewDeploy> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    if (!src) throw new TubError(409, `${name} does not follow a GitHub repository`);
    if (state.tubs[name].preview) throw new TubError(409, `${name} is itself a preview`);
    checkBranch(branch);
    if (branch === src.branch) throw new TubError(409, `${name} already follows ${branch}`);
    const sha = await this.remoteSha(src.url, branch);
    if (!sha) throw new TubError(404, `Branch ${branch} doesn't exist in ${src.repo}`);
    const has = Object.entries(state.tubs).find(([, r]) => r.preview?.of === name && r.preview.pr && !r.preview.fork && r.preview.branch === branch);
    if (has) throw new TubError(409, `${has[0]} already previews ${branch}`);
    if ((await this.github().compare(src.repo, src.branch, sha)).ahead === 0) throw new TubError(409, `${branch} has no new commits`);
    if ([...this.previewing.values()].some((x) => x.parent === name && !x.want.pr && x.want.branch === branch)) throw new TubError(409, `${branch} is already deploying`);
    return (await this.deployPreview(name, { branch, sha }, by, true))!;
  }

  /** Stops a branch's preview: the copy and its data go, its deploys stay in the graph. */
  async stopBranchPreview(name: string, branch: string): Promise<{ stopped: string }> {
    const state = await this.known(name);
    const end: Ending = { how: 'stopped', at: new Date().toISOString() };
    const run = Object.entries(state.tubs).find(([, r]) => r.preview?.of === name && !r.preview.pr && r.preview.branch === branch)?.[0];
    const failed = state.tubs[name].source?.previewFailed?.[`branch:${branch}`];
    if (!run && !failed) throw new TubError(404, `${name} has no preview of ${branch}`);
    if (run) await this.removeOne(run, end);
    await this.dropFailure(name, `branch:${branch}`, end);
    return { stopped: run ?? failed!.tub! };
  }

  /** Previews being deployed, by tub: the graph shows a first one while it builds. */
  private readonly previewing = new Map<string, { parent: string; want: PreviewTarget }>();

  /** Deploys a preview. Nothing, when it was to be updated and has been stopped since. */
  private async deployPreview(parent: string, want: PreviewTarget, by?: string, manual?: boolean): Promise<PreviewDeploy | undefined> {
    const what = want.pr ? `pull request #${want.pr}` : `branch ${want.branch}`;
    const key = want.pr ? String(want.pr) : `branch:${want.branch}`;
    const n = want.pr ? previewName(parent, want.pr) : await this.branchTub(parent, want.branch);
    const warnings: string[] = [];
    let sha: string | undefined;
    let deploy: DeployResult | undefined;
    const before = (await this.deploys.list(n, 1))[0]?.id;
    const now = { parent, want };
    this.previewing.set(n, now);
    try {
      deploy = await this.busy(n, 'deploying', async () => {
        const state = await this.state.read();
        const src = state.tubs[parent]?.source;
        if (!src) throw new TubError(409, `${parent} no longer follows GitHub`);
        const other = state.tubs[n];
        if (other && other.preview?.of !== parent) throw new TubError(409, `a tub named ${n} already exists and is not ${parent}'s preview`);
        if (other && !want.pr && other.preview?.branch !== want.branch) throw new TubError(409, `${n} already previews ${other.preview?.branch}`);
        if (want.update && !other && !src.previewFailed?.[key]) return undefined;
        await this.history.ensure(n);
        const ref = `refs/remotes/github/${want.pr ? `pr-${want.pr}` : 'branch'}`;
        const from = want.pr ? `refs/pull/${want.pr}/head` : `refs/heads/${want.branch}`;
        await this.history.git(n, ['fetch', '-q', '--depth=1', '--no-tags', '--', src.url, `+${from}:${ref}`], { env: this.github().gitEnv() });
        sha = (await this.history.git(n, ['rev-parse', `${ref}^{commit}`])).trim();
        const tree = `${sha}:${src.dir}`;
        if ((await this.history.git(n, ['cat-file', '-t', tree]).catch(() => '')).trim() !== 'tree') throw new TubError(422, `${what} has no folder ${src.dir || '/'}`);
        const commit = await this.commitFacts(n, sha);
        // Only the graph needs it, so GitHub not answering doesn't stop the deploy.
        const base = await this.github().compare(src.repo, src.branch, sha).then((c) => c.base, () => undefined);
        const title = want.title ?? commit.subject;
        const author = want.author ?? (await this.history.git(n, ['log', '-1', '--format=%an', sha])).trim();
        const url = want.url ?? `${this.cfg.github?.webUrl ?? 'https://github.com'}/${src.repo}/tree/${want.branch.split('/').map(encodeURIComponent).join('/')}`;
        // A pull request can come from anyone, and so can the app itself.
        await this.settleOwner(n);
        const outside = !!state.tubs[parent]!.outside || (await this.trustOf(parent, src)) || (want.pr !== undefined && want.fork !== false);
        const staging = this.stagingDir(n);
        await mkdir(staging, { recursive: true });
        try {
          await this.history.extract(n, tree, staging);
          return await this.deployStaged(n, staging, {
            message: `Preview of ${want.pr ? `#${want.pr}` : want.branch}: ${title} (${sha.slice(0, 7)})`,
            by: by ?? 'github',
            github: `${src.repo}@${sha}`,
            snapshot: false,
            ...(src.build ? { build: src.build } : {}),
            facts: { git: { branch: want.branch, sha, ...commit }, ...(base ? { base } : {}) },
            outside,
            preview: { of: parent, ...(want.pr ? { pr: want.pr } : {}), sha, title, url, author, branch: want.branch, ...(want.fork !== undefined ? { fork: want.fork } : {}), ...(manual || other?.preview?.manual ? { manual: true } : {}) },
          });
        } finally {
          await rm(staging, { recursive: true, force: true });
        }
      });
    } catch (err) {
      await this.exclusive(async () => {
        const state = await this.state.read();
        const src = state.tubs[parent]?.source;
        if (!src) return;
        // One that failed before it began (its code was not there to get) has a log all the same.
        const taken = state.tubs[n] && state.tubs[n].preview?.of !== parent;
        if (!taken && (await this.deploys.list(n, 1))[0]?.id === before) {
          const log = await this.deploys.start(n, `Preview of ${want.pr ? `#${want.pr}` : want.branch}: ${want.title ?? want.branch} (${want.sha.slice(0, 7)})`, by ?? 'github', { git: { branch: want.branch, sha: want.sha } });
          await log.finish({ ok: false, error: (err as Error).message });
        }
        src.previewFailed = {
          ...src.previewFailed,
          [key]: { sha: sha ?? want.sha, error: (err as Error).message.slice(0, 1000), at: new Date().toISOString(), tub: n, branch: want.branch, ...(want.pr ? { pr: want.pr } : {}), ...(want.url ? { url: want.url } : {}), ...(want.fork ? { fork: true } : {}) },
        };
        await this.state.write(state);
      });
      throw err;
    } finally {
      if (this.previewing.get(n) === now) this.previewing.delete(n);
    }
    if (!deploy) return undefined;
    await this.exclusive(async () => {
      const state = await this.state.read();
      const f = state.tubs[parent]?.source?.previewFailed;
      if (f?.[key]) {
        delete f[key];
        await this.state.write(state);
      }
    });
    // A pull request's preview takes over from the one its branch had by name.
    if (want.pr && !want.fork) await this.stopBranchPreview(parent, want.branch).catch((e: unknown) => { if (!(e instanceof TubError && e.status === 404)) warnings.push(`the branch's own preview was not removed: ${(e as Error).message}`); });
    const state = await this.state.read();
    const settings = state.tubs[parent]?.source?.previews;
    const parentHost = state.tubs[parent]?.domain;
    let address: string | undefined;
    if (deploy.created && settings?.address !== false && parentHost && this.cfg.edge?.enabled) {
      const { label, domain } = previewLabel(parentHost, n.startsWith(`${parent}-`) ? n.slice(parent.length + 1) : n.slice(n.lastIndexOf('-') + 1));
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
      const done = seeded;
      await this.exclusive(async () => {
        const st = await this.state.read();
        const rec = st.tubs[n];
        if (!rec?.preview) return;
        rec.preview.seeded = done;
        await this.state.write(st);
      });
    }
    return { name: n, deploy, ...(seeded ? { seeded } : {}), ...(address ? { address } : {}), warnings };
  }

  /** The name of a branch's preview: the one it has, or had when it would not deploy, or a new one. */
  private async branchTub(parent: string, branch: string): Promise<string> {
    const state = await this.state.read();
    const has = Object.entries(state.tubs).find(([, r]) => r.preview?.of === parent && !r.preview.pr && r.preview.branch === branch)?.[0];
    const failed = state.tubs[parent]?.source?.previewFailed ?? {};
    return has ?? failed[`branch:${branch}`]?.tub ?? branchPreviewName(parent, branch, (n) => !!state.tubs[n] || this.previewing.has(n) || Object.values(failed).some((f) => f.tub === n));
  }

  // --- the deploy graph --------------------------------------------------------

  /** The tub's deploys and its previews' as one tree, from what is kept here: GitHub is not asked. */
  async deployGraph(name: string): Promise<Graph & { repo?: string; keepsData: boolean; previews?: PreviewSettings }> {
    const state = await this.known(name);
    const rec = state.tubs[name];
    const src = rec.source;
    // Before forks were noted, one deployed by hand may be a fork's.
    const forkOf = (p: PreviewOf) => !!p.pr && (p.fork ?? (!!p.manual || !!src?.previews?.forks));
    const open: OpenBranch[] = [];
    for (const [n, r] of Object.entries(state.tubs)) {
      const p = r.preview;
      if (p?.of !== name) continue;
      const openUrl = r.domain ? `https://${r.domain}` : this.url(r.port);
      open.push({ tub: n, branch: p.branch, url: p.url, ...(p.pr ? { pr: p.pr } : { byHand: true }), ...(forkOf(p) ? { fork: true } : {}), ...(openUrl ? { openUrl } : {}), records: await this.deploys.list(n) });
    }
    for (const [key, f] of Object.entries(src?.previewFailed ?? {})) {
      const pr = f.pr ?? (/^\d+$/.test(key) ? Number(key) : undefined);
      const n = f.tub ?? (pr ? previewName(name, pr) : undefined);
      if (!n || state.tubs[n]) continue;
      open.push({ tub: n, branch: f.branch ?? `#${key}`, ...(f.url ? { url: f.url } : {}), ...(pr ? { pr } : { byHand: true }), ...(f.fork ? { fork: true } : {}), records: await this.deploys.list(n) });
    }
    for (const [n, { parent, want }] of this.previewing) {
      if (parent !== name || open.some((o) => o.tub === n)) continue;
      open.push({ tub: n, branch: want.branch, ...(want.url ? { url: want.url } : {}), ...(want.pr ? { pr: want.pr } : { byHand: true }), ...(want.fork ? { fork: true } : {}), records: await this.deploys.list(n) });
    }
    const graph = buildGraph({ name, ...(src ? { followed: src.branch } : {}), ...(rec.version ? { version: rec.version } : {}), main: await this.deploys.list(name), open, ended: await this.deploys.ended(name) });
    return { ...graph, ...(src ? { repo: src.repo, previews: src.previews ?? { on: false } } : {}), keepsData: Snapshots.hasData(this.tubDir(name)) };
  }

  /** Branches GitHub was last asked for, by repository and followed branch. */
  private readonly waitingBranches = new Map<string, { at: number; list: ReturnType<CodeAccount['waiting']> }>();

  /** The branches with commits the followed one lacks and no preview, the last changed first. GitHub is asked at most once a minute. */
  async branches(name: string): Promise<{ branches: { name: string; sha: string; at: string; subject: string; color: number }[] }> {
    const state = await this.known(name);
    const src = state.tubs[name].source;
    if (!src || state.tubs[name].preview) return { branches: [] };
    const key = `${src.repo} ${src.branch}`;
    let got = this.waitingBranches.get(key);
    if (!got || Date.now() - got.at > 60_000) {
      got = { at: Date.now(), list: this.github().waiting(src.repo, src.branch) };
      this.waitingBranches.set(key, got);
      // Not kept: the next look asks again.
      got.list.catch(() => this.waitingBranches.delete(key));
    }
    const list = await got.list;
    const graph = await this.deployGraph(name);
    const open = graph.branches.filter((b) => b.state === 'open' && !b.fork);
    const used = new Set(graph.branches.map((b) => b.color));
    return { branches: list.filter((b) => !open.some((o) => o.name === b.name)).map((b) => ({ ...b, color: pickColor(b.name, used) })) };
  }

  /**
   * Puts a build of a branch, or one a revert left behind, live in the tub:
   * its code, with the tub's own .env, data and addresses. GitHub is not
   * changed, so the next push to the followed branch deploys as usual.
   * `live` is the version the caller saw running: when another is live by
   * now, nothing is deployed.
   */
  async publishBuild(name: string, id: string, opts: { live?: string; by?: string } = {}): Promise<DeployResult & { health?: HealthWait; reverted?: DeployResult & { from: string } }> {
    const result = await this.busy(name, 'deploying', async () => {
      const state = await this.known(name);
      const src = state.tubs[name].source;
      const graph = await this.deployGraph(name);
      const d = graph.deploys.find((x) => x.id === id);
      const branch = graph.branches.find((b) => b.key === d?.branch);
      if (!d || !branch) throw new TubError(404, 'This build is gone. Preview the branch again.');
      if (opts.live !== undefined && opts.live !== graph.live?.version) throw new TubError(409, 'The live version changed. Check it before publishing.');
      if (d.state === 'failed') throw new TubError(409, "This build failed and can't be published");
      if (branch.fork) throw new TubError(409, "Can't publish builds from forks here");
      if (d.can !== 'publish') throw new TubError(409, d.live ? 'This build is already live' : 'You can only publish the latest build of a branch. It must be newer than the live version.');
      if (branch.main) {
        const sha = await this.history.resolve(name, d.version!);
        const subject = (await this.history.git(name, ['log', '-1', '--format=%s', sha])).trim();
        return this.deployVersion(name, sha, { by: opts.by, reason: 'deploy', message: `Published ${sha.slice(0, 7)} (${subject})` });
      }
      if (!src || !d.sha) throw new TubError(404, 'This build is gone. Preview the branch again.');
      const rec = await this.deploys.get(d.tub, id);
      const { repo, sha } = await this.buildCommit(name, src, branch.tub, d.sha);
      // The preview may be of a repository the tub followed before. Without it, the one it follows now must have the commit.
      const preview = branch.tub ? state.tubs[branch.tub] : undefined;
      const outside = (await this.trustOf(name, src)) || (preview ? foreign(preview)
        : !(await this.history.git(name, ['fetch', '-q', '--depth=1', '--no-tags', '--', src.url, sha], { env: this.github().gitEnv() }).then(() => true, () => false)));
      const staging = this.stagingDir(name);
      await mkdir(staging, { recursive: true });
      try {
        await this.history.extract(repo, `${sha}:${src.dir}`, staging);
        return await this.deployStaged(name, staging, {
          message: `Published ${branch.name}: ${d.title}`,
          by: opts.by,
          github: `${src.repo}@${sha}`,
          reason: 'deploy',
          outside,
          ...(src.build ? { build: src.build } : {}),
          facts: {
            ...(rec.git ? { git: rec.git } : {}),
            from: { branch: branch.name!, sha, ...(branch.pr ? { pr: branch.pr } : {}), ...(branch.url ? { url: branch.url } : {}) },
            code: { at: rec.startedAt, title: d.title },
          },
        });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
    return this.chosenSettle(name, result, opts.by);
  }

  /** Where a preview's commit is: its own history, or fetched from GitHub again. */
  private async buildCommit(name: string, src: Source, tub: string | undefined, sha: string): Promise<{ repo: string; sha: string }> {
    const find = (repo: string) => this.history.git(repo, ['rev-parse', '-q', '--verify', `${sha}^{commit}`]).then((x) => x.trim(), () => '');
    if (tub && this.history.has(tub)) {
      const full = await find(tub);
      if (full) return { repo: tub, sha: full };
    }
    await this.history.ensure(name);
    if (sha.length === 40) await this.history.git(name, ['fetch', '-q', '--depth=1', '--no-tags', '--', src.url, sha], { env: this.github().gitEnv() }).catch(() => undefined);
    const full = await find(name);
    if (!full) throw new TubError(404, 'This build is gone. Preview the branch again.');
    return { repo: name, sha: full };
  }

  /** GitHub reported a pull request opening, changing or closing: syncs the previews of the tubs that follow its base branch. */
  async githubPull(repo: string, base: string): Promise<string[]> {
    const state = await this.state.read();
    const names = Object.entries(state.tubs)
      .filter(([n, r]) => r.source && r.source.repo.toLowerCase() === repo.toLowerCase() && r.source.branch === base && this.previewsAny(state, n))
      .map(([n]) => n);
    for (const n of names) void this.syncPreviews(n).catch((e: Error) => console.error(`${n} previews: ${e.message}`));
    return names;
  }

  /** GitHub reported a push: checks the tubs that follow that branch at once, and updates the previews of it (or those it merged). */
  async githubPushed(repo: string, branch: string): Promise<string[]> {
    const state = await this.state.read();
    const names: string[] = [];
    for (const [n, r] of Object.entries(state.tubs)) {
      if (r.source?.repo.toLowerCase() !== repo.toLowerCase()) continue;
      const follows = r.source.branch === branch;
      const byName = [...Object.values(state.tubs).filter((x) => x.preview?.of === n && !x.preview.pr).map((x) => x.preview!.branch), ...Object.keys(r.source.previewFailed ?? {}).filter((k) => k.startsWith('branch:')).map((k) => k.slice(7))];
      if (!follows && !byName.includes(branch)) continue;
      names.push(n);
      void (async () => {
        if (follows) await this.checkSource(n);
      })().catch((e: Error) => console.error(`${n}: ${e.message}`)).then(() => (byName.length ? this.syncPreviews(n) : undefined)).catch((e: Error) => console.error(`${n} previews: ${e.message}`));
    }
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
  export(name: string, opts: { moving?: boolean; offline?: boolean; passphrase?: string; template?: boolean } = {}): Promise<string> {
    return this.busy(name, 'exporting', async () => {
      const state = await this.known(name);
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      const compose = this.compose(name, dir, state.tubs[name]);
      const template = opts.template === true;
      if (opts.offline && state.tubs[name]!.setup?.hold) throw new TubError(409, `Finish setting up ${name} to export its images, or export without them`);
      const hasExport = !template && 'export' in (await compose.config(['tub-export'])).services;

      const running = new Set((await compose.ps()).filter((s) => s.state === 'running').map((s) => s.service));
      if (opts.moving) {
        const rec = state.tubs[name]!;
        const config = await compose.config();
        const anonymous = Object.values(config.services).some(s => s.volumes?.some(v => v.type === 'volume' && !v.source));
        if (!running.size || hasExport || meta.export.exclude.length || meta.tasks?.length || anonymous ||
            rec.mesh || meshRequested(rec) || rec.source || rec.hook || rec.domain || rec.addresses?.length ||
            rec.external?.length || rec.gate || rec.auth || rec.shebang || rec.maintenance)
          throw new TubError(409, 'move requires a running private tub without integrations, tasks, anonymous volumes, export hooks or exclusions');
        // Keeping containers stopped is insufficient for restart: always. Remove
        // the runtime while retaining the source folder and all named volumes.
        await compose.down();
      }
      const paused = meta.export.quiesce.filter((s) => running.has(s));
      const extras = await tempDir('tubd-export-');
      try {
        if (hasExport) {
          if (paused.length) await compose.stop(paused);
          await mkdir(path.join(dir, 'restore'), { recursive: true });
          await compose.runOnce('tub-export', 'export');
        }
        await mkdir(path.join(extras, 'images'));
        const setup = state.tubs[name]!.setup;
        // One that waits for its owner has no images yet but those it came with.
        await saveImages(name, dir, meta, path.join(extras, 'images'), opts.offline ?? false, compose, setup?.hold ? setup.images ?? [] : undefined);
        if (foreign(state.tubs[name]!)) await writeFile(path.join(extras, OUTSIDE_MARK), 'Made by someone else: it gets a shared key only when the owner says so.\n');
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

  start(name: string, expected?: string): Promise<void> {
    return this.busy(name, 'starting', async () => {
      const state = await this.known(name);
      if (expected && state.tubs[name]!.createdAt !== expected) throw new TubError(409, 'deployment changed');
      const dir = this.tubDir(name);
      if (state.tubs[name]!.setup?.hold) {
        const needed = (await this.openSetup(name, state.tubs[name]!)).filter((x) => x.required).flatMap(wants);
        if (needed.length) throw new TubError(409, `${name} needs these before it can start: ${needed.join(', ')}. The owner can finish setup in the dashboard. Set any keys you know with tub.env.set`);
        return this.launch(name);
      }
      // An answer it was stopped for goes into its images.
      if (state.tubs[name]!.setup?.rebuild) return this.launch(name);
      // Brings deployment.yaml (and the override) up to date first: the tub may have moved while it was stopped.
      const meta = await readMeta(dir).catch(() => undefined);
      if (meta) await this.writeOverride(name, dir, meta, state.tubs[name]!).catch((e: Error) => console.error(`${name}: override not rewritten: ${e.message}`));
      const pending = this.restartMark(name, state.tubs[name]);
      const repair = existsSync(pending);
      await this.compose(name, dir, state.tubs[name]).up({ repair });
      if (repair) await rm(pending, { force: true });
      await this.reapplyLimits(name, state.tubs[name]!);
      if (this.meshOn && this.usesFleetMesh) void this.syncMesh().catch(() => {});
    });
  }

  stop(name: string, expected?: string): Promise<void> {
    return this.busy(name, 'stopping', async () => {
      const state = await this.known(name);
      if (expected && state.tubs[name]!.createdAt !== expected) throw new TubError(409, 'deployment changed');
      // An explicit stop supersedes an interrupted automatic upgrade.
      await rm(this.restartMark(name, state.tubs[name]), { force: true });
      // And a start after its setup that hasn't happened yet.
      if (state.tubs[name]!.setup?.go === 'start') {
        await this.dropStart(name, state.tubs[name]!);
        await this.state.write(state);
      }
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
    const child = await this.compose(name, this.tubDir(name), state.tubs[name]).followLogs(service, tail);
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
    // A successful one-shot is fine for a migration, never for a service
    // expected to accept requests. A surviving helper cannot serve its port.
    let listeners: Map<string, string> | undefined;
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
      // A deploy replaces the folder. Load the new manifest after the swap.
      if (busyWith) listeners = undefined;
      else if (!listeners) {
        const dir = this.tubDir(name);
        const rec = (await this.known(name)).tubs[name]!;
        if (rec.setup?.hold && rec.setup.failed) return { state: 'failed', reason: `${name} did not start after its setup: ${rec.setup.failed}`, services: [], ms: Date.now() - began };
        if (rec.setup?.hold) return { state: 'setup', reason: rec.setup.go === 'start' ? `${name} is set up and will start shortly` : rec.setup.go ? `${name} is set up but was stopped` : `${name} starts once its owner has set it up`, services: [], ms: Date.now() - began };
        const meta = await readMeta(dir);
        listeners = new Map(meta.publics.map(p => [p.service, 'its published port']));
        if (!meta.public && (await this.known(name)).tubs[name]?.mesh) {
          const main = await meshService(dir, meta);
          if (main) listeners.set(main, 'the mesh');
        }
      }
      const services = (await compose.ps().catch(() => [])).filter((s) => s.service !== MESH_SERVICE);
      const now = await restarts();
      const failed = busyWith ? undefined : services.find((s) =>
        s.health === 'unhealthy' || s.state === 'restarting' || (s.state === 'exited' && (s.exitCode !== 0 || listeners?.has(s.service))) || (now.get(s.service) ?? 0) > (first.get(s.service) ?? 0));
      const view = services.map((s) => ({ service: s.service, state: s.state, health: s.health, exitCode: s.exitCode }));
      if (failed) {
        const why = failed.health === 'unhealthy' ? 'fails its health check' : failed.state === 'restarting' || (now.get(failed.service) ?? 0) > (first.get(failed.service) ?? 0) ? 'keeps restarting' :
          failed.exitCode === 0 ? `exited successfully but must stay running to serve ${listeners?.get(failed.service)}` : `exited with code ${failed.exitCode}`;
        const logs = await compose.logs(failed.service, 30).catch(() => '');
        return { state: 'failed', service: failed.service, reason: `${failed.service} ${why}`, services: view, logs, ms: Date.now() - began };
      }
      const missing = [...(listeners?.keys() ?? [])].find(name => !services.some(s => s.service === name));
      if (!busyWith && missing && services.length && Date.now() - began >= settle) {
        return { state: 'failed', service: missing, reason: `${missing} is missing and cannot serve ${listeners?.get(missing)}. Check its Compose profile and service name.`, services: view, ms: Date.now() - began };
      }
      const ok = !busyWith && !missing && services.length > 0 && services.every((s) => (s.state === 'running' && s.health !== 'starting' && s.health !== 'unhealthy') || (s.state === 'exited' && s.exitCode === 0)) && services.some((s) => s.state === 'running');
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

  /** Standard overview skips container stats, folder walks and the Docker disk report. */
  async machineStats() {
    return { machine: await machineStats(this.tubsDir), history: this.machineHistory() };
  }

  private machineHistory() {
    const h = this.metrics?.series(null, '2h');
    const history: MachineHistory | undefined = h && { at: h.at, cpuPercent: h.cpuPercent, memoryPercent: h.memoryPercent.map((m) => m ?? 0) };
    return history;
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
        rxBytes: mine.reduce((x, c) => x + c.rx, 0),
        txBytes: mine.reduce((x, c) => x + c.tx, 0),
        cpuPercent: round(mine.reduce((x, c) => x + c.cpu, 0)),
        memoryBytes: mine.reduce((x, c) => x + c.mem, 0),
        diskBytes: await this.sized(`tub:${n}`, () => folderBytes(this.tubDir(n))),
      });
    }
    const history = this.machineHistory();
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
  async remove(name: string): Promise<void> {
    const all = (await this.state.read()).tubs;
    const previews = Object.entries(all).filter(([, r]) => r.preview?.of === name).map(([n]) => n);
    const never = Object.values(all[name]?.source?.previewFailed ?? {}).flatMap((f) => (f.tub && !all[f.tub] ? [f.tub] : []));
    await this.removeOne(name);
    for (const n of never) await this.deploys.remove(n).catch(() => undefined);
    // A tub's previews go with it.
    for (const p of previews) await this.removeOne(p).catch((e: Error) => console.error(`${p}: not removed with ${name}: ${e.message}`));
  }

  /** Removes one tub. A preview's deploys stay with the tub it previewed, with how it ended. */
  private removeOne(name: string, end: Ending = { how: 'stopped', at: new Date().toISOString() }): Promise<void> {
    return this.busy(name, 'deleting', async () => {
      const state = await this.known(name);
      const was = state.tubs[name].preview;
      await this.scans.forget(name);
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
      if (state.tubs[name].shebang) await this.releaseApp(name, state.tubs[name].shebang.app).catch((e: Error) => console.error(`could not delete ${name}'s shebang services app: ${e.message}`));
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
      await rm(this.restartMark(name, undefined), { force: true });
      delete state.tubs[name];
      this.lastNetworks = undefined;
      await this.state.write(state);
      if (src?.hook) await this.dropHook(src, state);
      await this.history.remove(name);
      this.metrics?.forget(name);
      await this.snapshots.removeAll(name);
      if (was && state.tubs[was.of]) await this.keepEnded(was.of, { tub: name, branch: was.branch, title: was.title, url: was.url, ...(was.pr ? { pr: was.pr } : {}), ...(was.fork ? { fork: true } : {}) }, end);
      else await this.deploys.remove(name).catch(() => undefined);
      await this.taskRuns.remove(name).catch(() => undefined);
      await this.organizer.forget(name);
      for (const n of await this.syncSuites(name)) console.error(`${name} was deleted: ${n}`);
    });
  }
  /**
   * Gives the tub a public address, https://<label>.<domain>, through the
   * instance's tunnel. The label defaults to the tub's name. Setting a new
   * label moves the address; the old record is deleted.
   */
  setDomain(name: string, label?: string, domain?: string): Promise<TubInfo> {
    return this.busy(name, 'publishing', async () => {
      const state = await this.known(name);
      await this.cfg.edge?.refreshFriend().catch(err => { if (!this.cfg.edge?.domains.length) throw err; });
      const edge = this.requireEdge();
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      if (!meta.public) throw new TubError(400, 'this tub has no public service (public in tub.yaml)');
      const hostname = edge.hostname(label || name, domain);
      const rec = state.tubs[name];
      const prev = rec.domain;
      if (prev === hostname) return this.info(name, state);
      this.checkUnclaimed(state, name, hostname);
      this.checkRules(name, state.tubs[name], hostname);
      await edge.checkFree(name, hostname);

      rec.domain = hostname;
      const prevAuth = rec.auth;
      // What a rollback puts back, without asking the account server again.
      const putEnvBack = await this.keepEnv(dir);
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
        // The client made for the new address still exists and goes unused; the old one still accepts the old address.
        await putEnvBack().catch((e: Error) => console.error(`${name}: could not put the sign-in values back: ${e.message}`));
        if (prevAuth) rec.auth = prevAuth;
        else delete rec.auth;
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
      await this.trySyncAuth(name, dir, meta, rec);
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
      await this.cfg.edge?.refreshFriend().catch(err => { if (!this.cfg.edge?.domains.length) throw err; });
      const edge = this.requireEdge();
      const dir = this.tubDir(name);
      const meta = await readMeta(dir);
      const hostname = edge.hostname(label, domain);
      this.checkUnclaimed(state, name, hostname);
      this.checkRules(name, state.tubs[name], hostname);
      await edge.checkFree(name, hostname);
      const rec = state.tubs[name];
      const before = rec.addresses;
      const added: Address = svc === main ? { host: hostname } : { host: hostname, service: svc };
      rec.addresses = [...(rec.addresses ?? []), added];
      const putEnvBack = await this.keepEnv(dir);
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
        await putEnvBack().catch((e: Error) => console.error(`${name}: could not put the sign-in values back: ${e.message}`));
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
      this.dropAddress(rec, hostname);
      await edge.setRoutes(await this.routes(state));
      await this.trySyncAuth(name, dir, meta, rec);
      await this.state.write(state);
      await this.writeOverride(name, dir, meta, rec);
      await this.compose(name, dir, rec).up();
      return this.info(name, state);
    });
  }

  /** Takes an address out of the record. The main service's next one (one that names no service) becomes the main address. */
  private dropAddress(rec: TubRecord, hostname: string): void {
    const next = rec.domain === hostname ? rec.addresses?.find((a) => !a.service) : undefined;
    if (next) rec.domain = next.host;
    else if (rec.domain === hostname) delete rec.domain;
    rec.addresses = rec.addresses?.filter((a) => a !== next && a.host !== hostname);
    if (!rec.addresses?.length) delete rec.addresses;
    rec.paused = rec.paused?.filter((h) => h !== hostname);
    if (!rec.paused?.length) delete rec.paused;
  }

  /**
   * Makes one address (by hostname or label) open another tub, or another
   * public service of the same one. `service` defaults to the main one. Its
   * DNS record stays, and so does a pause: the other tub is made ready, then
   * the routes change once, so visitors never find nothing there. A stopped
   * tub stays stopped. When any of it fails, all of it is put back.
   */
  moveAddress(name: string, label: string, to: string, service?: string): Promise<{ from: TubInfo; to: TubInfo }> {
    const what = 'moving an address';
    if (to !== name) this.activity.set(to, what);
    return this.busy(name, what, async () => {
      const state = await this.known(name);
      await this.known(to);
      const hostname = hostnamesOf(state.tubs[name]).find((h) => h === label || h.split('.')[0] === label);
      if (!hostname) throw new TubError(404, `${name} has no address ${label}`);
      const names = [...new Set([to, name])];
      for (const n of names) if (state.tubs[n]!.preview) throw new TubError(409, `${n} is a preview: its address comes and goes with it`);
      const metas = new Map<string, TubMeta>();
      for (const n of names) metas.set(n, await readMeta(this.tubDir(n)));
      const { public: main, publics } = metas.get(to)!;
      if (!main) throw new TubError(400, `${to} has no public service (public in tub.yaml)`);
      const svc = service || main.service;
      if (!publics.some((p) => p.service === svc)) throw new TubError(400, `${svc} is not a public service of ${to} (public in tub.yaml lists ${publics.map((p) => p.service).join(', ')})`);
      const infos = async () => ({ from: await this.info(name, state), to: await this.info(to, state) });
      if (to === name && addressesOf(state.tubs[to], main.service).some((a) => a.host === hostname && a.service === svc)) return infos();
      this.checkRules(to, state.tubs[to]!, hostname);
      const edge = this.requireEdge();
      const running = new Set<string>();
      for (const n of names) {
        const services = await this.compose(n, this.tubDir(n), state.tubs[n]).ps().catch(() => []);
        // Its containers are frozen as they are, so it could not join the network that visitors come from.
        if (n === to && services.some((s) => s.state === 'paused')) throw new TubError(409, `${to} is paused: resume it first`);
        if (services.some((s) => s.state === 'running' || s.state === 'restarting')) running.add(n);
      }
      /** Writes what tubd adds to the tub's Compose files, and has the tub take it on if it runs. */
      const refit = async (n: string) => {
        await this.writeOverride(n, this.tubDir(n), metas.get(n)!, state.tubs[n]!);
        if (running.has(n)) await this.compose(n, this.tubDir(n), state.tubs[n]).up();
      };

      const before = names.map((n) => [n, structuredClone(state.tubs[n]!)] as const);
      const envs: (() => Promise<void>)[] = [];
      for (const n of names) envs.push(await this.keepEnv(this.tubDir(n)));
      const dest = state.tubs[to]!;
      const paused = state.tubs[name]!.paused?.includes(hostname);
      this.dropAddress(state.tubs[name]!, hostname);
      if (svc === main.service && !dest.domain) dest.domain = hostname;
      else dest.addresses = [...(dest.addresses ?? []), svc === main.service ? { host: hostname } : { host: hostname, service: svc }];
      if (paused) dest.paused = [...(dest.paused ?? []), hostname];
      let handed = false;
      try {
        await this.syncAuth(to, this.tubDir(to), metas.get(to)!, dest);
        await refit(to);
        await edge.setRoutes(await this.routes(state));
        if (to !== name) {
          await edge.handRecord(name, to, hostname);
          handed = true;
          await this.trySyncAuth(name, this.tubDir(name), metas.get(name)!, state.tubs[name]!);
          await refit(name);
        }
        await this.state.write(state);
      } catch (err) {
        for (const [n, rec] of before) state.tubs[n] = rec;
        const undo = (what: string, p: Promise<unknown>) => p.catch((e: Error) => console.error(`${hostname}: could not put ${what} back: ${e.message}`));
        for (const back of envs) await undo('the sign-in values', back());
        if (handed) await undo('its DNS record', edge.handRecord(to, name, hostname));
        // The first tub is back on the network before visitors are sent there again.
        for (const n of [...names].reverse()) {
          await undo(n, refit(n));
          if (n === name) await undo('the routes', this.routes(state).then((r) => edge.setRoutes(r)));
        }
        throw err;
      }
      return infos();
    }).finally(() => {
      if (to !== name && this.activity.get(to) === what) this.activity.delete(to);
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
        // The edge applies the routes it was last given again by itself.
        await edge.setRoutes(await this.routes(state)).catch(() => undefined);
        throw err;
      }
      await this.state.write(state);
      return this.info(name, state);
    });
  }

  /** Refuses an address tubd's Caddy can't put the tub's password or maintenance page on. */
  private checkRules(name: string, rec: TubRecord, hostname: string): void {
    if (!rec.gate && !rec.maintenance) return;
    const why = this.cfg.edge ? this.requireEdge().rulesRefusal(hostname) : undefined;
    if (why) throw new TubError(409, `${name} has ${rec.gate ? 'a password' : 'a maintenance page'} in front of it, and ${why}`);
  }

  private async hash(password: string): Promise<string> {
    if (this.cfg.hashPassword) return this.cfg.hashPassword(password);
    // bcrypt, as Caddy checks it; the password goes in on stdin, never on a command line.
    const out = (await run('docker', ['run', '--rm', '-i', '--network', 'none', CADDY_IMAGE, 'caddy', 'hash-password'], { input: `${password}\n` })).trim().split('\n').pop()!.trim();
    if (!/^\$2[aby]\$\d\d\$.{53}$/.test(out)) throw new TubError(502, 'could not hash the password with Caddy');
    return out;
  }

  /** Only a pair already assigned to this tub and service can redirect. */
  setRedirect(name: string, domain: string, target: 'apex' | 'www' | 'off') {
    return this.rules(name, 'changing redirect', (rec) => {
      if (target === 'off') {
        delete rec.redirect;
        return;
      }
      const edge = this.requireEdge();
      const apex = edge.hostname('@', domain);
      const www = edge.hostname('www', domain);
      const addresses = addressesOf(rec, '');
      const root = addresses.find(a => a.host === apex);
      if (!root || !addresses.some(a => a.host === www && a.service === root.service)) {
        throw new TubError(409, 'add both @ and www on this domain to the same public service first');
      }
      const from = target === 'apex' ? www : apex;
      const why = edge.rulesRefusal(from);
      if (why) throw new TubError(409, why);
      rec.redirect = { from, to: target === 'apex' ? apex : www };
    });
  }

  /** Apply new rules to live addresses, rolling back if routing fails. */
  private rules(name: string, verb: string, change: (rec: TubRecord) => void): Promise<TubInfo> {
    return this.busy(name, verb, async () => {
      const state = await this.known(name);
      const rec = state.tubs[name];
      const { gate, maintenance, redirect } = rec;
      const restore = () => {
        if (redirect) rec.redirect = redirect;
        else delete rec.redirect;
        if (gate) rec.gate = gate;
        else delete rec.gate;
        if (maintenance) rec.maintenance = maintenance;
        else delete rec.maintenance;
      };
      change(rec);
      const hosts = hostnamesOf(rec);
      if (hosts.length && this.cfg.edge) {
        const edge = this.requireEdge();
        const why = rec.gate || rec.maintenance ? hosts.map((h) => edge.rulesRefusal(h)).find(Boolean) : undefined;
        if (why) {
          restore();
          throw new TubError(409, why);
        }
        try {
          await edge.setRoutes(await this.routes(state));
        } catch (err) {
          restore();
          // The edge applies the routes it was last given again by itself.
          await edge.setRoutes(await this.routes(state)).catch(() => undefined);
          throw err;
        }
      }
      await this.state.write(state);
      return this.info(name, state);
    });
  }

  /**
   * Puts a password in front of every public address of the tub (HTTP basic
   * auth in tubd's Caddy). With no password one is made; it is returned this
   * once and only its bcrypt hash is kept.
   */
  async setGate(name: string, opts: { user?: string; password?: string } = {}): Promise<TubInfo & { password?: string }> {
    const user = (opts.user ?? 'guest').trim();
    if (!/^[A-Za-z0-9._@-]{1,64}$/.test(user)) throw new TubError(400, 'user is 1 to 64 letters, digits, dots, dashes, underscores or @');
    const made = opts.password === undefined || opts.password === '';
    const password = made ? randomBytes(12).toString('base64url') : opts.password!;
    if (password.length < 8) throw new TubError(400, 'a password is at least 8 characters');
    if (password.length > 72) throw new TubError(400, 'a password is at most 72 characters (bcrypt reads no further)');
    await this.known(name);
    const hash = await this.hash(password);
    const info = await this.rules(name, 'locking', (rec) => {
      rec.gate = { user, hash, since: new Date().toISOString() };
    });
    return made ? { ...info, password } : info;
  }

  /** Takes the password off the tub's public addresses. */
  clearGate(name: string): Promise<TubInfo> {
    return this.rules(name, 'unlocking', (rec) => {
      delete rec.gate;
    });
  }

  /** Down for maintenance (or back): every public address shows a 503 page with the message, instead of the tub. */
  setMaintenance(name: string, on: boolean, message?: string): Promise<TubInfo> {
    const text = message?.trim();
    if (text && text.length > 500) throw new TubError(400, 'the message is at most 500 characters');
    return this.rules(name, on ? 'closing' : 'opening', (rec) => {
      if (on) rec.maintenance = { ...(text ? { message: text } : {}), since: rec.maintenance?.since ?? new Date().toISOString() };
      else delete rec.maintenance;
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
        // The edge applies the routes it was last given again by itself.
        await edge.setRoutes(await this.routes(state)).catch(() => undefined);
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
   * The tub's .env one key at a time: values only with `reveal`, or with
   * `plain` those of settings that don't look like a secret. Keys
   * tub.yaml needs are listed even when .env lacks them, and `missing` names
   * the ones with no value.
   */
  async env(name: string, { reveal = false, plain = false } = {}): Promise<EnvView> {
    await this.known(name);
    const dir = this.tubDir(name);
    const meta = await readMeta(dir).catch(() => undefined);
    return envView(await readText(path.join(dir, '.env')), { ...(meta?.needs ? { needs: meta.needs } : {}), managed: MANAGED_ENV, shared: await this.sharedValues(), reveal, plain });
  }

  /**
   * Sets keys in the tub's .env (null removes one), keeping every other line
   * as it is. With `apply`, services whose settings changed are recreated so
   * they read the new values; otherwise the next start or deploy does.
   */
  setEnvKeys(name: string, change: Record<string, string | null>, opts: { apply?: boolean; by?: string; /** A shared key's new value, not somebody setting one here. */ shared?: boolean } = {}): Promise<EnvView & { applied: boolean; changed: string[] }> {
    let finished: { starts: boolean; after: () => void } | undefined;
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
      const rec = state.tubs[name]!;
      const open = rec.setup && !rec.setup.go ? await this.openSetup(name, rec).catch(() => undefined) : undefined;
      if (rec.setup && open) {
        // Still being filled in: the owner is not asked yet.
        if (opts.by !== 'owner') rec.setup.at = new Date().toISOString();
        if (rec.setup.withheld && !opts.shared) {
          const shared = await this.sharedValues();
          const given = rec.setup.withheld.filter((k) => now.get(k) && k in change);
          // The owner may give it the shared key; from an agent, only a value of its own counts.
          if (opts.by === 'owner') rec.granted = [...new Set([...(rec.granted ?? []), ...given])];
          else rec.setup.withheld = rec.setup.withheld.filter((k) => !given.includes(k) || now.get(k) === shared.get(k));
        }
        if (await this.intoImages(dir, changed)) rec.setup.rebuild = true;
        if (!open.length) finished = await this.finishSetup(name, rec);
        else if (opts.apply && rec.setup.hold && !open.some((x) => x.required)) finished = this.release(name, rec);
        await this.state.write(state);
      } else if (opts.apply && changed.length && (rec.setup?.go === 'rebuild' ? await this.isUp(name, rec) : rec.setup?.failed)) {
        finished = { ...this.release(name, rec), starts: true };
        await this.state.write(state);
      }
      // A stopped tub stays stopped: it reads the values when it starts.
      const compose = this.compose(name, dir, rec);
      if (opts.apply && changed.length && (await compose.ps().catch(() => [])).some((x) => x.state === 'running' || x.state === 'restarting')) {
        await compose.up();
        await this.reapplyLimits(name, state.tubs[name]!);
        applied = true;
      }
      const meta = await readMeta(dir).catch(() => undefined);
      return { ...envView(after, { ...(meta?.needs ? { needs: meta.needs } : {}), managed: MANAGED_ENV, shared: await this.sharedValues() }), applied: applied || !!finished?.starts, changed };
    }).finally(() => finished?.after());
  }

  // --- setup: what an app asks its owner (src/setup.ts) -----------------------

  /** Whether there is an owner in front of this tub to ask: not for a preview, nor for one a fleet's controller places. */
  private asksOwner(opts: StagedDeploy): boolean {
    return !opts.preview && opts.by !== 'controller';
  }

  /** The steps of an app that are still to do, from the folder it runs from (or is about to). */
  private async openSetup(name: string, rec: TubRecord, dir = this.tubDir(name), meta?: TubMeta): Promise<SetupStep[]> {
    // A tub.yaml that can't be read asks nothing, which is not the same as having its answers: it throws.
    const steps = rec.setup?.update ?? setupOf(meta ?? (await readMeta(dir).catch((e: Error) => { throw new TubError(409, `${name}'s tub.yaml can't be read: ${e.message}`); })));
    const env = parseEnv(await readText(path.join(dir, '.env')).catch(() => ''));
    for (const k of rec.setup?.withheld ?? []) if (!rec.granted?.includes(k)) env.delete(k);
    return openSteps(steps, env, rec.setup?.seen ?? [], (card) => {
      if (card === 'github') return !!this.cfg.github?.connected && !this.cfg.github.status().refused;
      if (card === 'services') return !!this.servicesConsent().agreed && !!this.cfg.shebang?.connected;
      return !!rec.domain || !!rec.external?.length;
    });
  }

  /** What a deploy leaves for the owner: sets draft.setup, and answers with every step that is open. */
  private async planSetup(staging: string, meta: TubMeta, draft: TubRecord, opts: StagedDeploy, prev: TubRecord | undefined): Promise<SetupStep[]> {
    const was = prev?.setup?.update || prev?.setup?.go === 'update' ? undefined : prev?.setup;
    if (was) draft.setup = { ...was };
    else delete draft.setup;
    const open = await this.openSetup('', draft, staging, meta);
    const asks = this.asksOwner(opts);
    // Everything that can be asked was: only what it can't start without holds it now.
    const answered = was?.go === 'start' || (!!was?.hold && was.go === 'rebuild');
    if (was?.hold && !asks && !answered) throw new TubError(409, 'its owner has not set it up yet');
    const askFirst = opts.askFirst || opts.by === 'owner' || was?.hold;
    const hold = asks && (!prev || !!was?.hold) && open.some((x) => x.required || (askFirst && !answered));
    // In the record until it is up, so a restart of tubd right after the swap still starts it.
    const go: Pick<SetupRecord, 'go' | 'first'> = !!was && !hold && (was.hold || answered) ? { go: 'start' as const, ...(was.hold || was.first ? { first: true as const } : {}) } : {};
    // One that runs already was set up, or did without: only a missing required key matters now (the caller refuses it).
    const more = asks && open.length > 0 && (!prev || !!was);
    if (!more && !go.go) {
      delete draft.setup;
      return open;
    }
    draft.setup = {
      seen: was?.seen ?? [], at: new Date().toISOString(), ...go,
      ...(hold ? { hold: true as const } : {}),
      ...(opts.by !== 'owner' ? { agent: true as const } : {}),
      ...(was?.later ? { later: true as const } : {}),
      ...(opts.template ?? was?.template ? { template: opts.template ?? was!.template! } : {}),
    };
    return open;
  }

  private setupBrief(setup: SetupRecord, open: SetupStep[]): NonNullable<DeployResult['setup']> {
    return { hold: !!setup.hold, steps: open.map((x) => ({ type: x.type, title: x.title, ...('key' in x || x.type === 'values' ? { keys: wants(x) } : {}), ...(x.required ? { required: true as const } : {}) })) };
  }

  private setupNext(name: string, setup: SetupRecord, open: SetupStep[]): string {
    const keys = open.flatMap((x) => ('key' in x || x.type === 'values' ? wants(x) : []));
    return `${setup.hold ? `${name} is not running yet: its owner sets it up first, in the dashboard.` : `${name} has settings for its owner in the dashboard.`}${keys.length ? ` Set the ones you know with: shebang-tubs env ${name} KEY=value --apply` : ''}`;
  }

  /** Lets a tub start: the caller writes the state, and calls what comes back when it no longer holds the tub. */
  private release(name: string, rec: TubRecord): { starts: boolean; after: () => void } {
    const starts = !!rec.setup?.hold;
    if (rec.setup) rec.setup.go = 'start';
    return { starts, after: () => this.carryOn(name, 'start') };
  }

  /** Nothing is left to ask. */
  private async finishSetup(name: string, rec: TubRecord): Promise<{ starts: boolean; updates: boolean; after: () => void }> {
    const { update, source, ...rest } = rec.setup!;
    const updates = !!update && !!source && !!rec.source;
    const go = rest.hold ? 'start' as const : updates ? 'update' as const : rest.rebuild && !update ? (await this.isUp(name, rec)) ? 'start' as const : 'rebuild' as const : undefined;
    if (go) rec.setup = { ...rest, go };
    else delete rec.setup;
    return { starts: go === 'start', updates, after: () => { if (go === 'start' || go === 'update') this.carryOn(name, go, rest.template); } };
  }

  private async isUp(name: string, rec: TubRecord): Promise<boolean> {
    return (await this.compose(name, this.tubDir(name), rec).ps().catch(() => [])).some((x) => x.state === 'running' || x.state === 'restarting');
  }

  /**
   * Holds an app again whose first start didn't work. Held means off, so what came up of it stops. Its containers stay,
   * for their logs. A site of the shared process has to stop too, or it opens with the next change to that process.
   * `failed` says why, unless a part of tubd is still being downloaded: then it starts once that is here.
   */
  private async holdAgain(name: string, state: InstanceState, err: Error): Promise<void> {
    const rec = state.tubs[name]!, setup = rec.setup!;
    setup.hold = true;
    if (err instanceof NotHere) delete setup.failed;
    else setup.failed = err.message.slice(0, 1000);
    await this.compose(name, this.tubDir(name), rec).stop().catch((e: Error) => console.error(`${name}: not all of it stopped after a start that failed: ${e.message}`));
    await this.state.write(state);
  }

  /** A start after setup that isn't to happen now: the caller writes the state. Start still does all of it. */
  private async dropStart(name: string, rec: TubRecord): Promise<void> {
    const setup = rec.setup!;
    // It never ran: it stays off, with its answers.
    if (setup.hold || setup.first) Object.assign(setup, { hold: true, go: 'rebuild' });
    // What is still open (or can't be read now) stays open.
    else if ((await this.openSetup(name, rec).catch(() => [undefined])).length) delete setup.go;
    // Its image still lacks the answer: the next start builds it.
    else if (setup.rebuild) setup.go = 'rebuild';
    else delete rec.setup;
  }

  /** Apps whose start waits for a part of tubd that is still being downloaded, and which. */
  private readonly awaiting = new Map<string, WantedPart>();

  /** Whether that part is still not here. */
  private async partMissing(part: WantedPart | undefined): Promise<boolean> {
    try {
      if (part === 'sites') await sitesImage(this.cfg.sitesBin);
      if (part === 'gateway') await this.meshHere();
      return false;
    } catch (err) {
      return err instanceof NotHere;
    }
  }

  /** Setups being carried on with now; one in the state that isn't here was cut off by a restart. */
  private readonly carrying = new Set<string>();

  /** What follows an answered setup: the app starts, or its update goes out. A failure is an alert, and the app's page has the rest. */
  private carryOn(name: string, go: 'start' | 'update', template?: string): void {
    if (this.carrying.has(name)) return;
    this.carrying.add(name);
    void (async () => {
      if (!(await this.state.read()).tubs[name]?.setup?.go) return void this.carrying.delete(name);
      try {
        if (go === 'update') await this.checkSource(name, { force: true });
        else await this.busy(name, 'starting', async () => {
          // Its owner can have started or stopped it while this waited its turn.
          if ((await this.state.read()).tubs[name]?.setup?.go === 'start') await this.launch(name);
        });
      } catch (e) {
        console.error(`${name}: ${(e as Error).message}`);
        if (!(go === 'start' && e instanceof NotHere)) void this.cfg.alerts?.emit('deploy.failed', { tub: name, title: go === 'update' ? `${name} was not updated after its setup` : `${name} did not start after its setup`, detail: (e as Error).message, key: `deploy.failed:${name}` });
        template = undefined;
      }
      if (go === 'update') {
        await this.exclusive(async () => {
          const state = await this.state.read();
          // Refused again, it asks again: that is another setup, without `go`.
          if (state.tubs[name]?.setup?.go !== 'update') return;
          delete state.tubs[name]!.setup;
          await this.state.write(state);
        });
      }
      this.carrying.delete(name);
      if (template && (await this.waitHealthy(name, { timeoutMs: 300_000 })).state === 'healthy') await this.cfg.templates?.markTested(template, name);
    })().catch((e: Error) => {
      this.carrying.delete(name);
      console.error(`${name}: ${e.message}`);
    });
  }

  /**
   * Starts an app whose setup is answered: a deploy of the version it holds,
   * so it is checked, given its ports and built with the answers. What was
   * read or built before had only stand-ins for them. It stays held until
   * that worked, and `failed` says why it didn't. Runs inside busy().
   */
  private async launch(name: string): Promise<void> {
    this.awaiting.delete(name);
    await this.baseline(name);
    const state = await this.known(name);
    const rec = state.tubs[name]!;
    const setup = (rec.setup ??= { seen: [], at: new Date().toISOString() });
    setup.go = 'start';
    delete setup.failed;
    await this.state.write(state);
    const live = this.tubDir(name);
    const staging = this.stagingDir(name);
    try {
      const mine = !buildsWith(await composeFiles(live), setupKeys(await readMeta(live)));
      const images = new Map((mine ? setup.images ?? [] : []).map((s) => [s, builtImageName(name, s)]));
      const sha = await this.history.head(name);
      const subject = sha ? (await this.history.git(name, ['log', '-1', '--format=%s', sha])).trim() : name;
      // The folder itself, not its last version: that one lacks what the app keeps out of its history.
      await copyCode(live, staging);
      await this.deployStaged(name, staging, {
        by: 'tubd', reason: 'deploy', message: `Started after setup: ${subject}`, images,
        ...(sha ? { facts: await this.factsOf(name, sha, subject) } : {}), ...(setup.hold ? { snapshot: false } : {}),
        ...(setup.hold || setup.first ? { waits: true } : {}),
      });
    } catch (err) {
      const now = await this.state.read();
      const left = now.tubs[name]?.setup;
      if (left?.go) {
        if (left.hold || left.first) {
          if (err instanceof NotHere) this.awaiting.set(name, err.part);
          await this.holdAgain(name, now, err as Error);
          throw err;
        }
        // It runs as it was.
        await this.dropStart(name, now.tubs[name]!);
        await this.state.write(now);
      }
      throw err;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  /** Whether a value of one of these keys goes into the tub's images. */
  private async intoImages(dir: string, keys: string[]): Promise<boolean> {
    return keys.length > 0 && buildsWith(await composeFiles(dir), keys);
  }

  /** A running tub's containers read what changed in its .env. */
  private async applyEnv(name: string, rec: TubRecord): Promise<void> {
    const compose = this.compose(name, this.tubDir(name), rec);
    if (!(await compose.ps().catch(() => [])).some((x) => x.state === 'running' || x.state === 'restarting')) return;
    await compose.up();
    await this.reapplyLimits(name, rec);
  }

  /** What one app still asks its owner. */
  async setup(name: string): Promise<{ hold: boolean; update: boolean } & Pick<NonNullable<DeployResult['setup']>, 'steps'>> {
    const rec = (await this.known(name)).tubs[name]!;
    if (!rec.setup || rec.setup.go) return { hold: false, update: false, steps: [] };
    return { ...this.setupBrief(rec.setup, await this.openSetup(name, rec)), update: !!rec.setup.update };
  }

  /** Every app with something for its owner, in the order they were deployed. saved: the keys of it that are in Shared keys. */
  async setups(): Promise<{ tub: string; steps: SetupStep[]; saved: string[]; hold: boolean; update: boolean; waits: boolean; later: boolean }[]> {
    const state = await this.state.read();
    const shared = await this.sharedValues();
    const list = Object.entries(state.tubs).filter(([, r]) => r.setup && !r.setup.go).sort(([, a], [, b]) => a.setup!.at.localeCompare(b.setup!.at));
    const all = (await Promise.all(list.map(async ([tub, rec]) => {
      const steps = await this.openSetup(tub, rec).catch(() => undefined);
      const s = rec.setup!;
      // It can't be read now: it stays as it is.
      if (!steps) return [];
      return [{
        tub, steps, hold: !!s.hold, update: !!s.update, later: !!s.later,
        waits: !!s.agent && Date.now() - Date.parse(s.at) < AGENT_MS,
        saved: steps.flatMap((x) => (x.type === 'secret' ? [x.key] : x.type === 'values' ? x.fields.map((f) => f.key) : [])).filter((k) => shared.has(k)),
      }];
    }))).flat();
    if (all.some((x) => !x.steps.length)) void this.settleSetups().catch((e: Error) => console.error(`setups: ${e.message}`));
    return all.filter((x) => x.steps.length);
  }

  /**
   * Ends the setups that have nothing left to ask though nobody answered last:
   * the owner connected GitHub in Settings, say, or gave the app its address.
   * Run every minute, when the dashboard's list meets one, and when parts of tubd have arrived.
   */
  async settleSetups(): Promise<string[]> {
    const settled: string[] = [];
    for (const [name, rec] of Object.entries((await this.state.read()).tubs)) {
      if (!rec.setup || this.activity.has(name) || this.carrying.has(name)) continue;
      // Answered, then cut off by a restart of tubd.
      if (rec.setup.failed || rec.setup.go === 'rebuild') continue;
      if (rec.setup.go) {
        // Not a deploy every minute that can't work yet.
        if (!(await this.partMissing(this.awaiting.get(name)))) this.carryOn(name, rec.setup.go, rec.setup.template);
        continue;
      }
      if ((await this.openSetup(name, rec).catch(() => [undefined])).length || this.activity.has(name)) continue;
      const began = Date.now();
      const r = await this.answerSetup(name, { step: '', state: 'skipped' }).catch((e: Error) => console.error(`${name}: ${e.message}`));
      if (r?.starts === undefined) continue;
      settled.push(name);
      await this.cfg.activity?.add({ actor: 'tubd', summary: `Set up ${name}`, tub: name, ok: true, ms: Date.now() - began });
    }
    return settled;
  }

  /**
   * One answer from the owner. A step that has its answer already keeps it, so
   * two windows can't undo each other. saved: use the shared key of that name.
   */
  async answerSetup(name: string, o: { step: string; state: 'done' | 'skipped'; answer?: unknown; saved?: string[] }): Promise<{ state: 'open' | 'done'; starts?: boolean; updates?: boolean }> {
    let finished: { starts: boolean; updates: boolean; after: () => void } | undefined;
    try {
      return await this.busy(name, 'saving', async () => {
        const state = await this.known(name);
        const rec = state.tubs[name]!;
        if (!rec.setup || rec.setup.go) return { state: 'done' as const };
        const step = (await this.openSetup(name, rec)).find((x) => x.id === o.step);
        if (step) {
          if (o.state === 'skipped') {
            if (step.required) throw new TubError(400, `${step.title} is required`);
          } else {
            if (step.type === 'card' && step.required) throw new TubError(409, `${step.title} is not set up yet`);
            const shared = o.saved?.length ? await this.sharedValues() : undefined;
            const answer = (key: string, given: unknown) => {
              if (!o.saved?.includes(key)) return given;
              const v = shared!.get(key);
              if (v === undefined) throw new TubError(409, `Shared keys no longer has ${key}`);
              return v;
            };
            const given = step.type === 'values'
              ? await this.stillAsked(name, rec, { ...(o.answer as Record<string, unknown> | undefined), ...Object.fromEntries((o.saved ?? []).map((k) => [k, answer(k, undefined)])) }, step)
              : 'key' in step ? answer(step.key, o.answer) : undefined;
            const set = readAnswer(step, given);
            if (Object.keys(set).length) await editEnvFile(this.tubDir(name), set);
            if (await this.intoImages(this.tubDir(name), Object.keys(set))) rec.setup.rebuild = true;
            const gave = [...(o.saved ?? []), ...(rec.setup.withheld ?? [])].filter((k) => k in set);
            if (gave.length) rec.granted = [...new Set([...(rec.granted ?? []), ...gave])];
          }
          rec.setup.seen = [...new Set([...rec.setup.seen, step.id])];
        }
        const left = await this.openSetup(name, rec);
        if (left.length) {
          await this.state.write(state);
          return { state: 'open' as const };
        }
        finished = await this.finishSetup(name, rec);
        await this.state.write(state);
        // It runs already: give it what it was told.
        if (!finished.starts && !finished.updates) await this.applyEnv(name, rec);
        return { state: 'done' as const, starts: finished.starts, updates: finished.updates };
      });
    } finally {
      finished?.after();
    }
  }

  /** Values as sent, without the ones that were filled in since the owner's window asked: those stay as they are. */
  private async stillAsked(name: string, rec: TubRecord, given: Record<string, unknown>, open: Extract<SetupStep, { type: 'values' }>): Promise<Record<string, unknown>> {
    const all = (rec.setup?.update ?? setupOf(await readMeta(this.tubDir(name)))).find((x) => x.type === 'values');
    const filled = new Set(all?.type === 'values' ? all.fields.filter((f) => !open.fields.some((x) => x.key === f.key)).map((f) => f.key) : []);
    return Object.fromEntries(Object.entries(given).filter(([k]) => !filled.has(k)));
  }

  /** The owner put it aside: it no longer opens by itself. An app that runs without the rest gets the answers given so far. */
  setupLater(name: string): Promise<void> {
    let finished: { after: () => void } | undefined;
    return this.busy(name, 'saving', async () => {
      const state = await this.known(name);
      const rec = state.tubs[name]!;
      if (!rec.setup || rec.setup.go) return;
      rec.setup.later = true;
      if (rec.setup.rebuild && !rec.setup.hold && !rec.setup.update && (await this.isUp(name, rec))) finished = this.release(name, rec);
      await this.state.write(state);
      if (!finished && !rec.setup.hold && !rec.setup.update && rec.setup.seen.length) await this.applyEnv(name, rec);
    }).finally(() => finished?.after());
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

  /** What the dashboard draws for the tub: a library icon or its own image, and a colour; without either, the app it runs. */
  private async look(name: string, meta: TubMeta | undefined): Promise<Pick<TubInfo, 'icon' | 'iconUrl' | 'color' | 'app'>> {
    const out: Pick<TubInfo, 'icon' | 'iconUrl' | 'color' | 'app'> = {};
    if (meta?.color) out.color = meta.color;
    if (!meta?.icon) {
      const app = await (await this.cfg.templates?.apps())?.of(this.tubDir(name), meta);
      return app ? { ...out, app } : out;
    }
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
    const st = leavesTub(this.tubDir(name), file) ? undefined : await stat(file).catch(() => undefined);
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
        const stays = !leavesTub(staging, to);
        if (stays && existsSync(from) && !existsSync(to) && !leavesTub(live, from)) {
          await mkdir(path.dirname(to), { recursive: true });
          await copyFile(from, to);
        }
        if (stays && existsSync(to)) set.icon = old.icon;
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
    const host = rec.domain ?? hostnamesOf(rec)[0];
    if (!host && this.sites.has(name)) return this.sites.checkTarget(name);
    const meta = await readMeta(this.tubDir(name)).catch(() => undefined);
    const docker = (args: string[]) => run('docker', args);
    const ids = (await docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${PROJECT_PREFIX}${name}`]).catch(() => '')).trim().split('\n').filter(Boolean);
    // Each container's networks, following a service in the mesh sidecar's namespace to the sidecar.
    const nets: { service: string; networks: Record<string, { IPAddress?: string; GlobalIPv6Address?: string }> }[] = [];
    for (const id of ids) {
      const [service = '', mode = ''] = (await docker(['inspect', '-f', '{{index .Config.Labels "com.docker.compose.service"}} {{.HostConfig.NetworkMode}}', id]).catch(() => '')).trim().split(' ');
      const from = mode.startsWith('container:') ? mode.slice('container:'.length) : id;
      const networks = JSON.parse((await docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', from]).catch(() => '{}')).trim() || '{}') as Record<string, { IPAddress?: string; GlobalIPv6Address?: string }>;
      nets.push({ service, networks });
    }
    // Prefer the family used by the published LAN port. Docker lists the
    // IPv6-only bridge before the public service's IPv4 bridge on many hosts.
    const own = (n: typeof nets[number]['networks']) => {
      const names = Object.keys(n).filter(k => k.startsWith(`${PROJECT_PREFIX}${name}_`));
      return names.find(k => n[k]?.IPAddress) ?? names.find(k => n[k]?.GlobalIPv6Address);
    };
    if (host) {
      const network = nets.map((x) => own(x.networks)).find(Boolean) ?? 'bridge';
      return { base: `https://${host}`, network };
    }
    const pub = meta?.public;
    if (!pub) throw new TubError(409, `${name} has no page to open: no https address and no public service in tub.yaml`);
    const svc = nets.find((x) => x.service === pub.service);
    if (!svc) throw new TubError(409, `${name}'s ${pub.service} is not running: start it, or give it an https address (shebang-tubs domain ${name})`);
    const network = own(svc.networks) ?? Object.keys(svc.networks).find((k) => svc.networks[k]?.IPAddress || svc.networks[k]?.GlobalIPv6Address);
    const ip = network ? svc.networks[network]?.IPAddress || svc.networks[network]?.GlobalIPv6Address : undefined;
    if (!network || !ip) throw new TubError(409, `${name}'s ${pub.service} is on no network a browser can join`);
    return { base: `http://${isIPv6(ip) ? `[${ip}]` : ip}:${pub.port}`, network };
  }

  private providers(): Providers {
    if (!this.cfg.providers) throw new TubError(501, 'this tubd was started without sign-in providers');
    return this.cfg.providers;
  }

  async setHostedService(id: string, enabled: boolean) {
    return this.exclusive(async () => {
      const c = this.cfg.consent;
      if (!c?.agreed) throw new TubError(409, 'Turn on Shebang services first.');
      const svc = this.cfg.shebang;
      if (id === 'mesh' && !svc?.connected) throw new TubError(409, 'Connect your Shebang account first.');
      if (id !== 'sbis' && id !== 'mesh' && (!svc?.connected || !svc.beta)) throw new TubError(403, BETA_NEEDED);
      const disabled = c.disabled.filter(k => k !== id);
      if (!enabled) {
        disabled.push(id);
        if (id === 'sbis') {
          const apps = usedBy(await this.state.read()).sherlock ?? [];
          if (apps.length) throw new TubError(409, 'Change the sign-in provider first for ' + apps.join(', ') + '.');
        }
        if (id === 'addresses' && this.cfg.edge?.relayName)
          throw new TubError(409, 'Disconnect tubs.dev in Web addresses first so you keep access to this dashboard.');
        if (id === 'mesh' && this.meshOn && (this.cfg.instance?.meshHead?.kind ?? 'shebang') === 'shebang')
          throw new TubError(409, 'Switch off the hosted mesh or choose another head in Mesh first.');
        if (id === 'ports' && this.cfg.edge?.relayName && (await svc!.relayPorts(this.cfg.edge.relayName)).ports.length)
          throw new TubError(409, 'Remove published ports in App services first.');
      }
      const appServices = ['mqtt','turn','email','inbox'];
      const sync = (ids:string[]) => svc!.setAppServices(ids.filter(k => appServices.includes(k)));
      const remote = appServices.includes(id);
      if (remote) await sync(disabled);
      try { await c.set(true, disabled, c.when); }
      catch (err) {
        if (remote) await sync(c.disabled);
        throw err;
      }
      return this.servicesConsent();
    });
  }

  /** The owner's answer on Shebang services: true, false, or undefined while not asked yet. */
  servicesConsent(): { agreed?: boolean; at?: string; disabled?: string[]; terms?: string; outdated?: boolean } {
    const c = this.cfg.consent;
    return c?.choice === undefined ? {} : { agreed: c.choice, ...(c.disabled?.length ? {disabled:c.disabled} : {}), ...(c.when ? { at: c.when } : {}),
      ...(c.terms ? { terms: c.terms } : {}), ...(c.outdated ? { outdated: true } : {}) };
  }

  /**
   * Agrees to Shebang services, or withdraws. Withdrawing is refused while
   * they are in use: Shebang services connected (MQTT, TURN), or a tub signing
   * in with Sherlock. Say how to stop using them first. `terms` is the
   * version of the terms the owner was shown.
   */
  setServicesConsent(agreed: boolean, terms?: string): Promise<ReturnType<TubStore['servicesConsent']>> {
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
      await c.set(agreed, undefined, undefined, terms);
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
          agreed: this.cfg.consent?.allows('addresses') ?? false,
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

  /** Switches a domain's tunnel off, or on again. Its addresses stay with their tubs. */
  async pauseTunnel(domain: string, paused: boolean) {
    await this.exclusive(async () => {
      const edge = this.requireEdge();
      if (!edge.domains.includes(domain)) throw new TubError(404, `${domain} is not connected`);
      await edge.pause(domain, paused);
    });
    return this.tunnelStatus();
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
  publishCdn(): Promise<void> {
    return this.exclusive(async () => {
      const edge = this.cfg.edge;
      if (!edge?.cdnHost || edge.cdnReady) return;
      const state = await this.state.read();
      if (Object.values(state.tubs).some(t => hostnamesOf(t).includes(edge.cdnHost!)))
        throw new TubError(409, edge.cdnHost + ' is already assigned to a tub.');
      await edge.publishCdn(await this.routes(state));
    });
  }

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
      const going = (h: string) => !edge.friendAssignments()[h] && (all || edge.domainOf(h) === domain);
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
          await this.trySyncAuth(name, dir, meta, state.tubs[name]);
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

/** Moves all of a tub's folder but its data and its .env to another folder. */
async function moveCode(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from)) {
    if (KEEP_ON_UPDATE.has(entry)) continue;
    await rename(path.join(from, entry), path.join(to, entry)).catch(async (err: unknown) => {
      // An empty folder that Docker made for a mount: only root can move it, and it is no loss.
      await rmdir(path.join(from, entry)).catch(() => {
        throw err;
      });
    });
  }
}

/** The same, copied. */
async function copyCode(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from)) if (!KEEP_ON_UPDATE.has(entry)) await cp(path.join(from, entry), path.join(to, entry), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
}

/**
 * Copies a tub's folder only to check it: all that Compose could read, and the links, `but` for these. The tub is
 * stopped meanwhile, so many files at a time.
 */
async function copyToCheck(from: string, to: string, but?: ReadonlySet<string>): Promise<void> {
  const copied = await Promise.allSettled((await readdir(from, { withFileTypes: true })).filter((e) => !but?.has(e.name)).map(async (e) => {
    const [here, there] = [path.join(from, e.name), path.join(to, e.name)];
    await rm(there, { recursive: true, force: true });
    if (e.isSymbolicLink()) await symlink(await readlink(here), there);
    else if (e.isDirectory()) {
      await mkdir(there, { mode: 0o700 });
      await copyToCheck(here, there);
    } else if (e.isFile() && (await lstat(here)).size <= 1024 ** 2) await copyFile(here, there);
  }));
  // One that tubd can't read is as good as missing to Compose too.
  for (const c of copied) if (c.status === 'rejected' && !['EACCES', 'ENOENT'].includes((c.reason as NodeJS.ErrnoException).code!)) throw c.reason;
}

/**
 * Remembers a file as it is now. The function it returns puts it back byte for
 * byte, with its mode, or takes it away if there was none. It writes only when
 * something differs: a copy in the folder `via`, then moved over the file, so a
 * failure leaves the file that is there. `via` is on the same filesystem, and
 * not in a tub's folder: a copy left by a crash would get into its history.
 */
export async function keepFile(file: string, via: string): Promise<() => Promise<void>> {
  const now = async () => {
    try {
      return { bytes: await readFile(file), mode: (await stat(file)).mode & 0o777 };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
  };
  const was = await now();
  return async () => {
    if (!was) return rm(file, { force: true });
    const is = await now();
    if (is?.mode === was.mode && is.bytes.equals(was.bytes)) return;
    const tmp = path.join(via, `keep-${randomBytes(6).toString('hex')}`);
    try {
      await writeFile(tmp, was.bytes, { mode: was.mode & 0o600, flag: 'wx' });
      await chmod(tmp, was.mode);
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  };
}

/** A file's text; only a missing file counts as empty. */
async function readEnvFile(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  }
}

/** Sets these keys in a .env file, replacing earlier values; keeps it private. */
export async function setEnv(file: string, values: Record<string, string>): Promise<void> {
  const text = withEnv(await readText(file), values);
  await rm(file, { force: true });
  await writeFile(file, text, { mode: 0o600 });
}

/** An .env's text with these keys set, their values written as they are. */
function withEnv(text: string, values: Record<string, string>): string {
  if (!Object.keys(values).length) return text;
  const lines = text.split('\n').filter((l, i, all) => l !== '' || i < all.length - 1);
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
  return out.join('\n') + '\n';
}

/** Sets keys in the tub's .env with values from people, quoted where Compose would read them differently. */
async function editEnvFile(dir: string, values: Record<string, string>): Promise<void> {
  const file = path.join(dir, '.env');
  const text = editEnv(await readText(file), values);
  await rm(file, { force: true });
  await writeFile(file, text, { mode: 0o600 });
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
  return (meta.relay ?? meta.shebang ?? [])
    .filter((s) => !SERVICES_ENV[s].some((k) => text.includes(k)))
    .map((s) => ({ level: 'warning' as const, message: `tub.yaml asks for ${meta.relay ? 'relay' : 'shebang'} ${s}, but compose.yaml never passes ${SERVICES_ENV[s].join(', ')} to a service` }));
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

/** A fresh redeploy refreshes registry images. Locally built sites are prepared by ensureSiteImages. */
export async function pulledServicesOf(dir: string): Promise<string[]> {
  const raw = parse(await readFile(path.join(dir, 'compose.yaml'), 'utf8')) as { services?: Record<string, { build?: unknown; image?: unknown; pull_policy?: unknown }> };
  return Object.entries(raw.services ?? {})
    .filter(([, s]) => s && s.build === undefined && s.pull_policy !== 'never' && typeof s.image === 'string' && s.image !== '' && !isSiteImage(s.image))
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
async function saveImages(tub: string, dir: string, meta: TubMeta, out: string, offline: boolean, compose: TubCompose, only?: string[]) {
  for (const svc of only ?? await buildServicesOf(dir)) {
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

/** Loads the tub's images/*.tar; returns service name -> loaded image for <service>.tar files. */
async function loadImages(tubDir: string): Promise<Map<string, string>> {
  const loaded = new Map<string, string>();
  const dir = path.join(tubDir, 'images');
  if (!existsSync(dir)) return loaded;
  checkOwn(tubDir, ['images']);
  const saved = (await readdir(dir)).filter((f) => f.endsWith('.tar')).sort();
  checkOwn(tubDir, saved.map((f) => `images/${f}`));
  for (const f of saved) {
    const out = await run('docker', ['load', '-i', path.join(dir, f)]);
    const ref = /Loaded image(?: ID)?: (\S+)/.exec(out)?.[1];
    if (ref && !f.startsWith('pulled-')) loaded.set(f.slice(0, -4), ref);
  }
  return loaded;
}

/** The compose files a tub brings, parsed: Compose reads compose.override.yaml by itself, and so does tubd. */
async function composeFiles(dir: string): Promise<unknown[]> {
  return (await Promise.all(['compose.yaml', 'compose.override.yaml'].map((f) => readText(path.join(dir, f))))).map((t) => parse(t) as unknown);
}

/** Every key an app's setup and needs name. */
const setupKeys = (meta: TubMeta): string[] => setupOf(meta).flatMap((s) => (s.type === 'values' ? s.fields.map((f) => f.key) : 'key' in s ? [s.key] : []));

/**
 * Whether a shared key goes to a tub only when the owner says so: somebody
 * else's code, or code nobody has asked about yet (a repository followed, or
 * a fork previewed, since before tubd kept it).
 */
const foreign = (rec: TubRecord): boolean => !!rec.outside || (!!rec.source && rec.source.outside === undefined) || (rec.preview?.pr !== undefined && rec.preview.fork !== false);
/** What a version's history says of whose code it is. */
const whose = (rec: TubRecord): boolean | 'unknown' => (rec.guessed || (foreign(rec) && !rec.outside) ? 'unknown' : !!rec.outside);

/** For a version nobody waits for: what it is made without goes to tubd's log. */
const logLeftOut = (name: string) => (left: LeftOut): void => leftOutNotes(left).forEach((note) => console.error(`${name}: ${note}`));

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
