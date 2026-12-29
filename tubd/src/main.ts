// tubd entry point. Configured by environment:
//   TUBD_DIR           root folder (required, absolute; same path inside and outside the container)
//   TUBD_PORT          API and dashboard port (default 7070)
//   TUBD_HOST_ADDRESS  host name used in tub URLs (default localhost)
//   TUBD_PORT_RANGE    host ports handed to tubs (default 20000-20999)
//   TUBD_SUBNETS       the private range tub networks get a /26 each from (default: a free 10.x /16 tubd picks)
//   TUBD_HOST_API_PORT the host port tubd's API is reachable on from other machines, if it is (TUBD_BIND opened):
//                      a reverse proxy that reaches tubs through host ports then also sends /_shebang/ (analytics) there
//   TUBD_PROJECT_PREFIX  Docker project and image prefix for tubs (default tub-); a second instance on one machine needs its own
//   TUBD_RESERVED_NAMES  comma-separated labels tubs may not take as public
//                      addresses (default www,mail,api,auth,dash,docs,admin,status)
//   TUBD_SHERLOCK_ISSUER sherlock's OIDC issuer (default https://auth.shebang.pro/auth/v1)
//   TUBD_CLOUDFLARE_CLIENT_ID  OAuth client for Connect Cloudflare (default: shebang's; "off" turns it off)
//   TUBD_OAUTH_RELAY   the relay page registered as that client's redirect URI (default shebang's)
//   TUBD_SERVICES_URL  shebang services, MQTT and TURN for tubs (default https://services.shebang.pro; "off" turns it off)
//   TUBD_MESH          which mesh tubs join: "hub" for shebang's mesh hub; otherwise the tubs mesh (Headscale)
//   TUBD_CDN_HOST      the CDN's address on a connected domain, such as cdn.example.com
//                      (default cdn-<name> on the main domain); tubd makes its DNS record
//   TUBD_DASHBOARD_LABEL  the instance's name before the owner picks one in the dashboard; the
//                      dashboard's address is https://<name>.<domain> once a domain is connected
//                      (default tub; in Docker only; "off" never publishes it)
//   TUBD_MOBILE_CLIENT_ID  sherlock's client id for the shebang tubs app: phones sign in with
//                      shebang through it (default shebang's; "off" leaves phones the password)
//   TUBD_GITHUB_CLIENT_ID  GitHub OAuth app for one-click Connect GitHub (device flow; default
//                      shebang's; "off" leaves only connecting with a token)
import { InstanceDirectory } from './relay/directory.ts';
import { RelaySettings } from './relay/dashboard.ts';
import { IconLibrary } from './icons.ts';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import { cdnAddress, cdnHostname } from './cdn-host.ts';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientAddress, createHandler, createUpgradeHandler } from './api.ts';
import { Telemetry } from './telemetry.ts';
import { Visits } from './visits.ts';
import { Auth } from './auth.ts';
import { Downloads } from './downloads.ts';
import { CloudflareConnect, DEFAULT_CLOUDFLARE_CLIENT, DEFAULT_OAUTH_RELAY } from './cloudflare-connect.ts';
import { DEFAULT_RESERVED, Edge } from './edge.ts';
import { Fleet } from './fleet.ts';
import { MeshHead } from './mesh-head.ts';
import { Onboarding } from './onboarding.ts';
import { viewSource } from './view-source.ts';
import { ServicesConsent } from './consent.ts';
import { setProjectPrefix } from './override.ts';
import { DesktopLink } from './desktop-link.ts';
import { FleetLeader } from './fleet-leader.ts';
import { MeshConnect } from './mesh-connect.ts';
import { RemoteDashboard } from './remote-dashboard.ts';
import { OwnerShebang, SHERLOCK_EMBED, SHERLOCK_EMBED_OLD } from './owner-shebang.ts';
import { Widgets } from './widgets.ts';
import { Checks } from './check.ts';
import { Providers, SHERLOCK_ISSUER } from './providers.ts';
import { BETA_NEEDED, ShebangServices } from './shebang-services.ts';
import { Activity } from './activity.ts';
import { AgentKeys } from './agents.ts';
import { Summons } from './summon.ts';
import { DEFAULT_MOBILE_CLIENT, Devices, SherlockTokens } from './devices.ts';
import { InstanceSettings } from './instance.ts';
import { CodeHost } from './code-host.ts';
import { Templates } from './templates.ts';
import { SharedKeys } from './keys.ts';
import { AlertDesk } from './alert-desk.ts';
import { registry } from './actions/catalog/index.ts';
import { ModuleHost } from './modules/host.ts';
import { builtIn } from './modules/index.ts';
import { Holds } from './parts/hold.ts';
import { PartStore } from './parts/install.ts';
import { readBuild, SlimParts } from './parts/slim.ts';
import { ensureSitesImage } from './sites.ts';
import { TubStore } from './store.ts';
import { CgroupControl } from './limits.ts';
import { DiskControl } from './disks.ts';
import { Subnets } from './subnets.ts';
import { run } from './run.ts';
import { MobileConnect } from './mobile.ts';
import { isBeta, WebAssets } from './web.ts';

const dir = process.env.TUBD_DIR;
if (!dir || !path.isAbsolute(dir)) {
  console.error('TUBD_DIR must be set to an absolute path');
  process.exit(1);
}
// A new instance starts with an empty folder: its state folder comes first, before anything saves into it.
await mkdir(path.join(dir, '.tubd'), { recursive: true });
const [lo, hi] = (process.env.TUBD_PORT_RANGE ?? '20000-20999').split('-').map(Number);
if (!(lo > 0 && hi >= lo && hi < 65536)) {
  console.error('TUBD_PORT_RANGE must look like 20000-20999');
  process.exit(1);
}
const prefixEnv = process.env.TUBD_PROJECT_PREFIX?.trim(); // compose passes '' when unset
if (prefixEnv) {
  try {
    setProjectPrefix(prefixEnv);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
const hostAddress = process.env.TUBD_HOST_ADDRESS ?? 'localhost';
const port = Number(process.env.TUBD_PORT ?? 7070);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };

const reservedEnv = process.env.TUBD_RESERVED_NAMES?.trim(); // compose passes '' when unset
const reserved = reservedEnv ? reservedEnv.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : DEFAULT_RESERVED;
const cfEnv = process.env.TUBD_CLOUDFLARE_CLIENT_ID?.trim(); // compose passes '' when unset
const cfClient = cfEnv === 'off' ? '' : cfEnv || DEFAULT_CLOUDFLARE_CLIENT;
const connect = cfClient ? new CloudflareConnect(cfClient, process.env.TUBD_OAUTH_RELAY || DEFAULT_OAUTH_RELAY) : undefined;
// The dashboard gets tub.<domain> by default once a domain is connected (so
// GitHub can report pushes), which needs tubd in Docker to join the tunnel's network.
const labelEnv = process.env.TUBD_DASHBOARD_LABEL?.trim().toLowerCase(); // compose passes '' when unset
const inDocker = existsSync('/.dockerenv');
const instanceSettings = new InstanceSettings(path.join(dir, '.tubd'), labelEnv && labelEnv !== 'off' ? labelEnv : undefined);
await instanceSettings.init();
const dashboardLabel = labelEnv === 'off' || !inDocker ? undefined : instanceSettings.name;
// In Docker the hostname is the container id, which `docker network connect` takes.
const dashboard = dashboardLabel ? { label: dashboardLabel, container: os.hostname(), port: 7070 } : undefined;
// tubs.dev is a Shebang service: the connected account determines whether apps share one hostname.
// Traffic analytics (src/modules/analytics/) says whether tubd's Caddy goes in front of the addresses, through src/visits.ts.
let trafficOn = (): boolean => true;
// Small subnets for tub networks (and tubd's own new ones), so Docker's 31-network pools never fill up.
const subnets = inDocker || process.env.TUBD_SUBNETS ? new Subnets({ stateDir: path.join(dir, '.tubd'), docker: (args) => run('docker', args), range: process.env.TUBD_SUBNETS?.trim() || undefined }) : undefined;
// Helper containers keep the image they run until the owner agrees to a newer one.
const holds = new Holds(path.join(dir, '.tubd'));
await holds.init();
const edge = new Edge(path.join(dir, '.tubd'), { holds, front: () => trafficOn(), reserved, connect, dashboard, relay: () => (consent.allows('addresses') && services?.connected ? services.relay : undefined), keepDashboard: () => instanceSettings.mobileConnect, cdnHost: cdnHostname(process.env.TUBD_CDN_HOST), shebangPaths: () => true, hostAddress, dashboardHostPort: Number(process.env.TUBD_HOST_API_PORT) || undefined, ...(subnets ? { subnet: () => subnets.allocate([]) } : {}) });
const consent = new ServicesConsent(path.join(dir, '.tubd'));
const providers = new Providers(path.join(dir, '.tubd'), {
  sherlockIssuer: process.env.TUBD_SHERLOCK_ISSUER || undefined,
  instanceId: () => edge.instanceId,
  consent: () => consent.allows('sbis'),
});
const servicesEnv = process.env.TUBD_SERVICES_URL?.trim(); // compose passes '' when unset
const services = servicesEnv === 'off' ? undefined : new ShebangServices(path.join(dir, '.tubd'), {
  url: servicesEnv || undefined,
  instanceId: () => edge.instanceId,
  clientName: `shebang tubs on ${hostAddress}`,
});
const icons = await IconLibrary.load();
// The owner's GitHub account, while that feature is on.
const code = new CodeHost({ following: () => store.following() });
const activity = new Activity(path.join(dir, '.tubd'));
await activity.init();
const agents = new AgentKeys(path.join(dir, '.tubd'));
await agents.init();
// Phones with the shebang tubs app, and the mobile API they call (src/mobile-api.ts).
const devices = new Devices(path.join(dir, '.tubd'));
await devices.init();
const mobileEnv = process.env.TUBD_MOBILE_CLIENT_ID?.trim(); // compose passes '' when unset
const mobileClient = mobileEnv === 'off' ? '' : mobileEnv || DEFAULT_MOBILE_CLIENT;
// Mobile connect: the dashboard through the owner's shebang account, on a relay of its own named by the instance's UUID.
const mobile = new MobileConnect({
  stateDir: path.join(dir, '.tubd'),
  relay: () => (consent.agreed && services?.beta ? services.relay : undefined),
  instanceId: () => edge.instanceId,
  uuid: () => instanceSettings.uuid,
  attach: () => edge.attachDashboard(),
  network: () => edge.network,
});
const alerts = new AlertDesk();
const templates = new Templates(path.join(import.meta.dirname, '..', 'templates', 'coolify.json'), path.join(dir, '.tubd'));
// Without the other parts in this image, sites and the mesh run on those of the signed list.
const build = await readBuild(root);
const parts = build && new SlimParts(build, new PartStore(path.join(dir, '.tubd'), { docker: (args) => run('docker', args) }));
// This instance as its own mesh head, when the owner chooses it (Fleet > Network): only in Docker, beside its agent.
const meshHead = inDocker ? new MeshHead({ stateDir: path.join(dir, '.tubd'), holds, parts, id: () => edge.instanceId, self: os.hostname(), ownerName: () => instanceSettings.name, ...(subnets ? { subnet: () => subnets.allocate([]) } : {}) }) : undefined;
const store = new TubStore({
  siteLoopback: process.env.TUBD_DESKTOP === '1' && process.env.TUBD_SITE_LOOPBACK === '1',
  sitesBin: parts ?? process.env.TUBD_SITES_DIR ?? (inDocker ? '/opt/sites' : undefined), gatewayImage: parts && (() => parts.image('gateway')), alerts, agents, templates, holds, dir, hostAddress, portRange: [lo, hi], edge, providers, shebang: services, keys: new SharedKeys(path.join(dir, '.tubd')), icons, consent, get github() { return code.account; }, activity, instance: instanceSettings, version, mobile, meshHub: process.env.TUBD_MESH?.trim() === 'hub', meshHead, cgroups: process.env.TUBD_LIMITS === 'off' ? undefined : new CgroupControl(), disks: process.env.TUBD_DISKS === 'off' ? undefined : new DiskControl({ stateDir: path.join(dir, '.tubd'), tubsDir: path.join(dir, 'tubs') }), subnets });
// The dashboard doesn't wait for a slow download: that goes on in the background.
await parts?.start(20_000);
await store.init();
await services?.init();
// The agreement before the tunnels: tubs.dev's connector fetches its configuration only once Shebang services are agreed to.
const onboarding = new Onboarding(store.stateDir);
await onboarding.init();
await consent.init(onboarding.done);
await edge.init();
// After the edge: the shared sites container is named after the instance id.
await store.startSites().catch((e: Error) => console.error(`shared sites: ${e.message}`));
// How many tub networks are free, for the dashboard.
void store.networkUsage().catch((e: Error) => console.error(`tub networks: ${e.message}`));
await providers.init();
const auth = new Auth(store.stateDir);
const started = await auth.init();
if (process.env.TUBD_DESKTOP === '1') {
  if (auth.needsSetup) throw Error('Initialize this Desktop instance before starting.');
  const { desktopSessions } = await import('./desktop-owner.ts');
  await desktopSessions(auth);
}
const sherlockIssuer = process.env.TUBD_SHERLOCK_ISSUER || SHERLOCK_ISSUER;
// Where sherlock's embedded sign-in lives: the sign-in page frames it (and only it).
const sherlockEmbed = process.env.TUBD_SHERLOCK_EMBED || SHERLOCK_EMBED;
const web = await WebAssets.load(path.join(root, 'web'), { beta: isBeta(version), frameSrc: [...new Set([sherlockEmbed, SHERLOCK_EMBED_OLD])] });

// Widgets tubs offer: tubd fetches their data inside each tub's network, which it joins when it runs in Docker.
const widgets = new Widgets({ stateDir: store.stateDir, tubsDir: store.tubsDir, self: inDocker ? os.hostname() : undefined });
const checks = new Checks({
  instance: instanceSettings.uuid,
  docker: (args) => run('docker', args),
  self: inDocker ? os.hostname() : undefined,
  target: (tub) => store.checkTarget(tub),
  testLogin: (tub, o) => store.testLogin(tub, o),
});
void checks.sweep();

// The proxies whose CF-Connecting-IP names the visitor: the tunnels' connectors and Mobile connect's.
const trustedProxy = async () => [...(await edge.connectorAddresses()), ...[await mobile.address()].filter((a): a is string => !!a)];
// Visits: /_shebang/ on every tub address comes here (edge.ts).
const visits = new Visits({
  tubs: () => store.publicHostnames(),
  clientAddress: (req) => clientAddress(req, trustedProxy),
  log: edge.trafficLog,
  reroute: () => store.syncRoutes(),
});
trafficOn = () => visits.fronted;
const telemetry = new Telemetry(store.stateDir, {
  allowed: () => !!services && !['off', 'false', '0'].includes(process.env.TUBD_TELEMETRY?.trim().toLowerCase() ?? ''),
  ready: () => onboarding.done,
  metrics: () => visits.telemetry(),
});
// Telemetry used to follow the services agreement unless the owner chose otherwise.
await telemetry.init(onboarding.done ? consent.agreed : undefined);

const fleet = new Fleet(store.stateDir, instanceSettings.uuid);
await fleet.init();
// Never forward a sign-in token to a custom services endpoint or from a different issuer.
const remoteEnabled = process.env.TUBD_REMOTE_DASHBOARD === '1';
const instanceSubject = () => remoteEnabled ? auth.fleetSubject : auth.shebangSub;
const directory = sherlockIssuer === SHERLOCK_ISSUER && (!servicesEnv || servicesEnv === 'https://services.shebang.pro')
  ? new InstanceDirectory(store.stateDir, instanceSubject, () => instanceSettings.name) : undefined;
if (directory) directory.describe=async()=>{
  const view=instanceSettings.meshHead?.kind==='own' ? await store.meshHeadView() : undefined;
  const url=view?.own.on && view.own.ready && view.choice.kind==='own' ? view.choice.publicUrl : undefined;
  return {mesh:url?.startsWith('https://') ? new URL(url).origin : undefined, profile:instanceSettings.profile};
};
const relaySettings = inDocker ? new RelaySettings(store.stateDir, edge,
  () => consent.agreed && services?.connected && services.beta ? services : undefined, undefined, directory, id => consent.allows(id), { holds }) : undefined;
store.relay = relaySettings;
// The features that start and stop on their own, with what they need from here (src/modules/).
const cdnPort = inDocker ? 7072 : Number(process.env.TUBD_CDN_PORT || 7072);
let addressesUp!: () => void;
const cdnPlace = cdnAddress({ edge, publish: () => store.publishCdn(), ready: new Promise((ok) => { addressesUp = ok; }),
  local: inDocker ? '' : 'http://127.0.0.1:' + cdnPort, fixed: process.env.TUBD_CDN_ORIGIN?.trim().replace(/\/+$/, '') });
const githubEnv = process.env.TUBD_GITHUB_CLIENT_ID?.trim();
const modules = new ModuleHost({ stateDir: store.stateDir, registry, services: {
  // The config that the docker and compose commands run from here read.
  'docker-login': { run: (args: string[], input: string) => run('docker', args, { input }), config: path.join(process.env.DOCKER_CONFIG ?? path.join(os.homedir(), '.docker'), 'config.json') },
  'alert-desk': alerts,
  snapshots: store.shelf,
  agents: agents.roster,
  'code-host': code,
  'github-app': { clientId: githubEnv === 'off' ? '' : githubEnv || undefined },
  visits,
  relay: relaySettings,
  // This machine and the fleet's workers, to know them among the machines agents run on.
  'tubs-places': () => [{ id: 'here', host: hostAddress }, ...fleet.status().workers.map(({ id, url }) => ({ id, host: new URL(url).hostname.replace(/^\[|\]$/g, '') }))],
  'image-cleanup': { above: (percent: number) => instanceSettings.cleanAbove(percent) },
  'cdn-address': cdnPlace,
  'cdn-place': { port: cdnPort, host: inDocker ? '0.0.0.0' : '127.0.0.1', runtimeDir: inDocker ? store.stateDir : undefined },
  'functions-image': () => ensureSitesImage(parts ?? process.env.TUBD_SITES_DIR ?? '/opt/sites'),
} });
await modules.init(builtIn);
visits.ready();
// Its first report counts what the features know.
if (services) telemetry.start();
if (directory) {
  const heartbeat = () => {
    if (relaySettings) relaySettings.heartbeat();
    else void directory.sync().catch(()=>{});
  };
  heartbeat();
  setInterval(heartbeat, 120000).unref();
  if (relaySettings) setInterval(()=>void relaySettings.pollConnect().catch(()=>{}),5000).unref();
}
const meshConnect = meshHead && sherlockIssuer === SHERLOCK_ISSUER && (!servicesEnv || servicesEnv === 'https://services.shebang.pro')
  ? new MeshConnect(store.stateDir,instanceSubject,()=>instanceSettings.meshHead?.kind==='own'?meshHead.hub:undefined) : undefined;
meshConnect?.start();
let fleetLeader: FleetLeader | undefined;
const tailnetHost = process.env.TUBD_CONNECT_SERVE_HOST;
const tailnetOrigin = tailnetHost && /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::\d+)?$/.test(tailnetHost)
  ? 'https://' + tailnetHost : undefined;
// Where the owner's Tubs Desktop can reach this machine without Connect.
const desktop = new DesktopLink({ auth, addresses: () => {
  const dash = store.dashboardAddress();
  return [tailnetOrigin, instanceSettings.ownerOrigin, dash.public && dash.host ? 'https://' + dash.host : undefined,
    hostAddress === 'localhost' ? undefined : `http://${hostAddress}:${process.env.TUBD_HOST_API_PORT || port}`];
} });
const remoteDashboard = remoteEnabled && directory
  ? new RemoteDashboard({ dir: store.stateDir, owner: () => auth.fleetSubject, consent: () => consent.agreed,
      bind: (sub, session) => auth.bindFleet(sub, session), agree: async terms => { await store.setServicesConsent(true, terms); },
      name: () => instanceSettings.name, profile: () => instanceSettings.profile,
      allowFleet: role => fleetLeader?.allowConnect(role), setRole: role => instanceSettings.setRole(role),
      pickRole: () => fleetLeader?.pickRole(),
      changed: () => void fleetLeader?.changed().catch(() => {}), store, activity, desktop, view: viewSource(store, activity) }) : undefined;
auth.remoteControl = () => remoteDashboard?.controlled ?? false;
// Remote access must never prevent local startup.
await remoteDashboard?.init().catch(() => console.error('Remote Dashboard unavailable. Check the local settings.'));
fleetLeader = new FleetLeader({ dir: store.stateDir, store, settings: instanceSettings, remote: remoteDashboard, mesh: meshHead, edge: inDocker ? edge : undefined,
  privateAddress: tailnetOrigin, steady: () => !auth.methods.desktop });
try { await fleetLeader.init(); } catch {
  fleetLeader.close();
  fleetLeader = undefined;
  console.error('Fleet unavailable. Check the local fleet settings.');
}
const handler = createHandler({
  fleetLeader,
  remoteDashboard,
  desktop,
  instanceDirectory: directory,
  meshConnect,
  registerInstance: (sub,token) => {
    if (relaySettings) relaySettings.register(sub,token);
    else void directory?.register(sub,token).catch(()=>{});
  },
  relaySettings,
  modules,
  fleet,
  meshHead,
  store,
  auth,
  web,
  downloads: new Downloads(),
  instance: { version, hostAddress, portRange: [lo, hi] },
  onboarding,
  trustedProxy,
  visits,
  telemetry,
  activity,
  shebang: new OwnerShebang(store.stateDir, { issuer: sherlockIssuer, embed: sherlockEmbed }),
  services,
  icons,
  code,
  agents,
  summons: new Summons(),
  settings: instanceSettings,
  devices,
  sherlockTokens: mobileClient ? new SherlockTokens({ issuer: sherlockIssuer, clientId: mobileClient }) : undefined,
  widgets,
  checks,
  alerts,
});
await store.syncDashboard().catch((e: Error) => console.error(`dashboard not published: ${e.message}`));
// The CDN's address before the routes are set, or they would drop it for a moment.
addressesUp();
await cdnPlace.settled();
await store.syncRoutes().catch((e: Error) => console.error(`routes not updated: ${e.message}`));
const syncHooks = () => store.syncHooks().catch((e: Error) => console.error(`webhooks not updated: ${e.message}`));
await syncHooks();
// GitHub turned on: the dashboard's address may have changed meanwhile, and pushes were missed.
code.attached = () => void syncHooks().then(() => store.pollSources(Infinity)).catch((e: Error) => console.error(`GitHub check: ${e.message}`));
// Mobile connect back up, when it is on.
void store.startMobile().catch((e: Error) => console.error(`mobile connect: ${e.message}`));
// Disks first: a tub's data/ must be its disk before anything uses it.
await store.startDisks().catch((e: Error) => console.error(`disks: ${e.message}`));
// Apps that lost the race with their mesh sidecar when the machine came up. The sidecar may still be starting: look again soon, then every minute.
const stranded = () => void store.startStranded().catch((e: Error) => console.error(`stopped apps: ${e.message}`));
stranded();
setTimeout(stranded, 15_000).unref();
setInterval(stranded, 60_000).unref();
// Apps whose setup was finished somewhere else, such as GitHub connected in Settings.
setInterval(() => void store.settleTrust().then(() => store.settleSetups()).catch((e: Error) => console.error(`setups: ${e.message}`)), 60_000).unref();
// Limits live in systemd's runtime state, which a reboot clears: set them again.
void store.startLimits().catch((e: Error) => console.error(`limits: ${e.message}`));
// The mesh switch: tubs join or leave in the background (an older instance's tubs keep their place).
// Last, now that everything runs: what a newer tubd wants restarted waits for the owner, unless nothing uses it.
const startMesh = () => store.startMesh().catch((e: Error) => console.error(`mesh: ${e.message}`));
const startRestarts = () => store.startRestarts().catch((e: Error) => console.error(`waiting restarts: ${e.message}`));
// While parts are on their way nobody can tell what they restart. Once they are here, whatever went without them starts,
// and what they would restart waits for the owner like the rest. Last, the apps whose owner has answered meanwhile.
let settling = startMesh().then(() => (parts && !parts.ready ? undefined : startRestarts()));
parts?.arrived(() => {
  settling = settling.then(() => store.startSites()).catch((e: Error) => console.error(`shared sites: ${e.message}`)).then(startMesh).then(startRestarts)
    .then(async () => void await store.settleSetups()).catch((e: Error) => console.error(`setups: ${e.message}`));
});

// Tubs that follow GitHub: asked every minute (every 15 with a webhook). Scheduled snapshots: checked every 5.
setInterval(() => void store.pollSources().catch((e: Error) => console.error(`GitHub check: ${e.message}`)), 10_000).unref();
setInterval(() => void store.scheduledScans().catch((e: Error) => console.error('image scans', e.message)), 15 * 60_000).unref();
setInterval(() => void store.scheduledSnapshots().catch((e: Error) => console.error(`snapshots: ${e.message}`)), 5 * 60_000).unref();
setTimeout(() => void store.scheduledSnapshots().catch(() => undefined), 60_000).unref();
// Usage over time: the machine and every tub, each half minute, kept a week.
store.metrics?.start();
// Out-of-memory kills, as Docker reports them.
store.startEvents();
// Services down or unhealthy, and the disk, every minute.
setInterval(() => void store.watch().catch((e: Error) => console.error(`alerts: ${e.message}`)), 60_000).unref();
setInterval(() => void store.scheduledTasks().catch((e: Error) => console.error(`tasks: ${e.message}`)), 20_000).unref();

// Browsers send every cookie for the parent domain (shebang sign-in cookies
// are large); Node's 16 KB default would answer 431 on a public address.
const server = http.createServer({ maxHeaderSize: 64 * 1024 }, handler);
// The console's terminals: WebSockets on the same port.
const upgrade = createUpgradeHandler({ desktop, fleetLeader, store, auth, activity, agents, settings: instanceSettings });
desktop.attach(server);
server.on('upgrade', (req, socket, head) => void upgrade(req, socket, head).catch(() => socket.destroy()));
server.listen(port, () => {
  console.log(`tubd ${version} listening on :${port}; tubs in ${store.tubsDir}`);
  // The state folder is root-owned when tubd runs in Docker, so show these here.
  if (started.createdKey && !auth.bootstrap.protected) console.log(`created API key (also in ${path.join(store.stateDir, 'api-key')}): ${started.createdKey}`);
  if (auth.needsSetup) console.log(auth.bootstrap.protected ? 'open the private link printed by the installer' : 'no owner yet: open the dashboard to create one');
});
