// tubd's HTTP API and dashboard. What tubd can do is in the action registry
// (src/actions/: every action's route, input, access group and handler);
// docs/api.md lists them, generated from it, and GET /v1/actions answers the
// same catalogue with what the caller may run. This file is the HTTP side:
// who is calling, the sign-in plumbing that comes before there is a caller,
// and turning an action's answer into a response.
//
// Two kinds of caller:
//   agents   Authorization: Bearer <key>: an agent's own key (from signing in
//            with the shebang-tubs command line tool), or the instance API key.
//            What they may run follows the access mode (src/access.ts).
//   owner    the dashboard's session cookie, after signing in: everything.
//
// When the owner turns public access to the dashboard off, its public address
// (<instance name>.<main domain>) answers only GitHub's webhook, agent sign-in
// and requests with a key; the dashboard itself opens only on their network.
//
// A request with a cookie (or none) that changes anything must carry
// `x-tubd-csrf: 1`. Browsers won't add a custom header cross-origin without a
// CORS preflight, which tubd never grants, so a page on another origin (a tub
// on a sibling subdomain counts as same-site, so SameSite alone is not enough)
// can't act as the owner.
//
// Outside the registry (sign-in plumbing, no caller yet, or the browser's own):
//   GET    /health
//   GET    /, /app.js, ...                dashboard files
//   GET    /_shebang/*                    on a tub's public address: analytics (src/analytics.ts)
//   /mobile/v1/*                          the phone's own API (src/mobile-api.ts)
//   POST   /v1/agent-login/device|token   an agent signing in (device flow)
//   POST   /v1/github/webhook             GitHub reporting a push (signed)
//   POST   /v1/hooks/deploy/<tub>         CI asking for a deploy (the tub's hook token)
//   GET    /v1/setup, POST /v1/setup      whether an owner exists; creating it
//   POST   /v1/session, DELETE /v1/session  the owner signing in and out
//   GET    /v1/owner/shebang/start|embed|callback  Sign in with shebang
//   GET    /v1/services/callback          Shebang services' answer to Connect
//   POST   /v1/recovery, /v1/recovery/finish  forgot password: a code on the console
//   GET    /v1/downloads/:token           one-time export download
//   POST   /mcp                           MCP (src/mcp.ts): the same actions as tools
//   GET    /v1/tubs/:name/terminal        (WebSocket) a terminal, see createUpgradeHandler
import type { Registries } from './registries.ts';
import type { Duplex } from 'node:stream';
import { acceptWebSocket, bridge, refuseUpgrade, type ExecSession } from './terminal.ts';
import { MAX_OBJECT } from './shared-objects.ts';
import { readAll as readObject } from './actions/util.ts';
import { Transfer } from './fleet.ts';
import { createReadStream } from 'node:fs';
import { cliPackage } from './cli-package.ts';
import { rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { linkPath, type DesktopLink } from './desktop-link.ts';
import { pipeline } from 'node:stream/promises';
import { hostname } from 'node:os';
import { PassphraseError } from './archive.ts';
import type { Activity } from './activity.ts';
import { browserLink, finishBootstrap, privateHost } from './bootstrap.ts';
import { AuthError, RECOVERY, SESSION_DAYS, shebangLabel, type Auth } from './auth.ts';
import { CloudflareError } from './cloudflare.ts';
import type { Downloads } from './downloads.ts';
import type { Onboarding } from './onboarding.ts';
import { remotePage } from './remote-page.ts';
import { CALLBACK_PATH, EMBED_TOKENS, type OwnerShebang, type ShebangMode } from './owner-shebang.ts';
import { SERVICES_CALLBACK, type ShebangServices } from './shebang-services.ts';
import { GitHubError, type GitHub } from './github.ts';
import { DEPLOY_HOOK_PREFIX, GITHUB_HOOK_PATH, TubError, type TubStore } from './store.ts';
import type { WebAssets } from './web.ts';
import type { AgentKeys } from './agents.ts';
import type { InstanceSettings } from './instance.ts';
import type { IconLibrary } from './icons.ts';
import type { Devices, SherlockTokens } from './devices.ts';
import type { Widgets } from './widgets.ts';
import type { Checks } from './check.ts';
import type { TubAnalytics } from './analytics.ts';
import { MOBILE_PREFIX, mobileRoute } from './mobile-api.ts';
import type { Alerts } from './alerts.ts';
import type { Offsite } from './offsite.ts';
import { allowed, DEFAULT_GRANT, type Caller } from './access.ts';
import { registry } from './actions/catalog/index.ts';
import { fill, isReply, sensitiveFor, type Action, type CallCtx, type Reply } from './actions/registry.ts';
import { handleMcp, MCP_PATH } from './mcp.ts';
import { HttpError as MeshError } from '../../mesh/src/http.ts';
import type { MeshHead } from './mesh-head.ts';

// A sibling on tubs.dev must not be able to supply a parent-domain dashboard cookie.
function sessionName(req: IncomingMessage): string {
  return /\.tubs\.dev\.?(?::\d+)?$/i.test(req.headers.host ?? '') ? '__Host-tubd_session' : 'tubd_session';
}

export type Store = Pick<
  TubStore,
  | 'list' | 'get' | 'deploy' | 'export' | 'start' | 'stop' | 'logs' | 'remove'
  | 'redeploy' | 'createHook' | 'deleteHook' | 'runHook'
  | 'setDomain' | 'clearDomain' | 'addAddress' | 'removeAddress' | 'moveAddress' | 'pauseAddress' | 'pauseTub' | 'setRedirect' | 'setGate' | 'clearGate' | 'setMaintenance' | 'setExternal' | 'clearExternal' | 'files' | 'file' | 'saveFile' | 'env' | 'setEnvKeys' | 'sharedKeys' | 'setSharedKey' | 'removeSharedKey' | 'tasks' | 'runTask' | 'setTask' | 'offsiteSync' | 'offsiteList' | 'offsitePull' | 'iconFile' | 'setLook' | 'tunnelStatus' | 'enableTunnel' | 'disableTunnel' | 'setMainDomain'
  | 'authProviders' | 'updateAuthProviders' | 'pauseTunnel' | 'tunnelConnect' | 'tunnelConnectFinish' | 'tunnelLogin'
  | 'clerkClaim' | 'testLogin' | 'servicesConsent' | 'setServicesConsent' | 'setHostedService'
  | 'setup' | 'setups' | 'answerSetup' | 'setupLater'
  | 'versions' | 'revert' | 'snapshotList' | 'snapshot' | 'restoreSnapshot' | 'deleteSnapshot' | 'snapshotFile' | 'setSnapshotLimits'
  | 'snapshotDefaults' | 'setSnapshotDefaults' | 'setSource' | 'setSourceSettings' | 'settle' | 'clearSource' | 'checkSource' | 'githubPushed' | 'githubPull' | 'templateList' | 'template' | 'deployTemplate' | 'previews' | 'setPreviews' | 'syncPreviews' | 'previewPull' | 'deployGraph' | 'branches' | 'previewBranch' | 'stopBranchPreview' | 'publishBuild' | 'chosenSettle'
  | 'dashboardAddress' | 'renameInstance' | 'setDashboardPublic' | 'setMobileConnect' | 'mobileStatus' | 'deployment' | 'relayCheck' | 'enableRelay'
  | 'setMesh' | 'meshInfo' | 'meshList' | 'meshTubs' | 'managedMesh' | 'meshRemove' | 'meshStatus' | 'setInstanceMesh' | 'meshHeadView' | 'setMeshHead'
  | 'organize' | 'groups' | 'makeGroup' | 'keepGroupOpen' | 'paintGroup' | 'pageOrder' | 'setPageOrder' | 'renameGroup' | 'ungroup' | 'core' | 'coreLogs' | 'coreRestart' | 'relayApps' | 'revokeRelayApp' | 'servicesUsage' | 'bootLog' | 'scanInfo' | 'setScan' | 'scanImages' | 'database' | 'openTerminal' | 'terminalCheck' | 'exec' | 'addProxy' | 'updateProxy' | 'removeProxy' | 'proxyConfig' | 'checkProxy' | 'followLogs' | 'power' | 'waitHealthy' | 'stats' | 'machineStats' | 'usage' | 'images' | 'pruneImages' | 'restartsView' | 'finishRestarts' | 'limitsInfo' | 'setLimits' | 'diskInfo' | 'setDisk' | 'machineDisks' | 'setMachineDisks'
> & Partial<Pick<TubStore, 'deploys' | 'networks' | 'networkUsage' | 'projects'>>;

export interface Instance {
  version: string;
  hostAddress: string;
  portRange: readonly [number, number];
}

export interface HandlerDeps {
  fleetLeader?: import('./fleet-leader.ts').FleetLeader;
  remoteDashboard?: Pick<import('./remote-dashboard.ts').RemoteDashboard, 'status' | 'change' | 'directoryId' | 'connection' | 'connect' | 'approve'>;
  meshConnect?: import('./mesh-connect.ts').MeshConnect;
  instanceDirectory?: Pick<import('./relay/directory.ts').InstanceDirectory, 'profiles'>;
  registerInstance?: (sub:string,token:string)=>void;
  relaySettings?: import('./relay/dashboard.ts').RelaySettings;
  /** The features that start and stop on their own (src/modules/). */
  modules?: import('./modules/host.ts').ModuleHost;
  fleet?: import('./fleet.ts').Fleet;
  store: Store;
  auth: Auth;
  web: WebAssets;
  downloads: Downloads;
  instance: Instance;
  onboarding: Pick<Onboarding, 'done' | 'finish'>;
  /**
   * The addresses of the proxies whose CF-Connecting-IP header names the real
   * client (the cloudflared connectors, when the dashboard is published). Sign-in lockouts
   * count per client, so without it every visitor would share one address.
   */
  trustedProxy?: () => Promise<string | string[] | undefined>;
  /** Receipts for every change. */
  activity?: Pick<Activity, 'add' | 'since'> & Partial<Pick<Activity, 'days'>>;
  /** Sign in with shebang for the owner; without it, only a password. */
  shebang?: Pick<OwnerShebang, 'start' | 'finish'> & Partial<Pick<OwnerShebang, 'embedOrigin' | 'accountClient' | 'flow'>>;
  /** Shebang services (MQTT, TURN) for tubs; without it tubs can't ask for them. */
  services?: Pick<ShebangServices, 'status' | 'ownerAvatar' | 'start' | 'finish' | 'disconnect' | 'redeem'>;
  /** The public icon library tubs pick their icon from. */
  icons?: IconLibrary;
  /** The owner's GitHub account, for tubs that follow a repository. */
  github?: Pick<GitHub, 'projectStar' | 'status' | 'check' | 'startDevice' | 'cancel' | 'useToken' | 'disconnect' | 'repos' | 'createRepo' | 'branches' | 'verifyHook'>;
  /** Agents that signed in with the command line tool, each with its own key. */
  agents?: Pick<AgentKeys, 'check' | 'start' | 'token' | 'pending' | 'approve' | 'deny' | 'list' | 'revoke'> & Partial<Pick<AgentKeys, 'setGrant' | 'ask' | 'answer' | 'setExpiry' | 'connectCode' | 'newConnectCode' | 'signIn'>>;
  /** SSH between the machines agents run on. */
  ssh?: import('./ssh.ts').AgentSsh;
  /** What agents asked to put in front of the owner (src/summon.ts). */
  summons?: import('./summon.ts').Summons;
  /** The instance's name, whether its dashboard opens from the internet, and what agents may do. */
  settings?: Pick<InstanceSettings, 'name' | 'named' | 'dashboardPublic' | 'ownerOrigin' | 'sawOwnerAt'> & Partial<Pick<InstanceSettings, 'role' | 'setRole' | 'meshHead' | 'meshChosen' | 'updates' | 'terminalLimits' | 'setTerminalLimits' | 'uuid' | 'access' | 'accessChosen' | 'setAccess' | 'rules' | 'rulesChosen' | 'setRules' | 'profile' | 'setProfile'>>;
  /** Phones signed in with the shebang tubs app, and the mobile API they call. */
  devices?: Pick<Devices, 'enroll' | 'revoke' | 'revokeAll' | 'list' | 'checkRequest' | 'checkApproval'>;
  /** sherlock ID tokens for the tubs app's native client: phones sign in with shebang. */
  sherlockTokens?: Pick<SherlockTokens, 'issuer' | 'clientId' | 'check'>;
  /** Full remote control from the owner's Tubs Desktop. */
  desktop?: Pick<DesktopLink, 'peer' | 'session' | 'accept'>;
  /** Widgets tubs offer, and the owner's grid layouts. */
  widgets?: Pick<Widgets, 'route'>;
  /** Browser checks of a tub's pages (src/check.ts). */
  checks?: Pick<Checks, 'run'>;
  /** Web analytics: the /_shebang/ paths on tub addresses, and the owner's figures and settings. */
  telemetry?: Pick<import('./telemetry.ts').Telemetry, 'status' | 'set'>;
  analytics?: Pick<TubAnalytics, 'route' | 'settings' | 'setMode' | 'setTraffic' | 'setTubOff' | 'report' | 'fleetTraffic' | 'totals'>;
  /** Private registry logins (src/registries.ts). */
  registries?: Pick<Registries, 'list' | 'set' | 'remove'>;
  /** Alerts: their settings, channels and the recent ones. */
  alerts?: Pick<Alerts, 'get' | 'set' | 'addChannel' | 'removeChannel' | 'test'>;
  /** Off-site storage for snapshots: its settings and a test. */
  offsite?: Pick<Offsite, 'get' | 'set' | 'test'>;
  /** This instance as its own mesh head: the machines' routes, and its hub for the owner's actions. */
  meshHead?: Pick<MeshHead, 'hub' | 'machines'>;
}


/**
 * WebSocket upgrades: a terminal on a running service. The
 * owner from the dashboard's own origin (a WebSocket carries cookies from any
 * page, and can't carry the CSRF header), not through a private dashboard's
 * public address; or an agent with a key whose access covers terminals (a
 * header a page can't set, so no origin check). The owner's Tubs Desktop also
 * opens its encrypted link here (src/desktop-link.ts).
 */
export function createUpgradeHandler(deps: Pick<HandlerDeps, 'store' | 'auth' | 'activity' | 'agents' | 'settings' | 'fleetLeader' | 'desktop'>) {
  const { store, auth, activity } = deps;
  let active = 0;
  return async (req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://tubd');
    if (url.pathname === '/fleet/v1/proxy') {
      if (!isHttps(req) || !await deps.fleetLeader?.proxy?.host.accept(req, socket, head))
        return refuseUpgrade(socket, 403, 'A private fleet approval is required.');
      return;
    }
    const dash = typeof store.dashboardAddress === 'function' ? store.dashboardAddress() : undefined;
    const host = (req.headers.host ?? '').toLowerCase();
    const bare = host.replace(/:\d+$/, '');
    const closed = !!dash?.host && !dash.public && (bare === dash.host || bare === dash.also);
    if (url.pathname === linkPath) {
      if (closed || url.search || !deps.desktop?.accept(req, socket, head)) refuseUpgrade(socket, 403, 'Open this machine in Tubs Desktop.');
      return;
    }
    const m = /^\/v1\/tubs\/([^/]+)\/terminal$/.exec(url.pathname);
    if (!m) return refuseUpgrade(socket, 404, 'not found');
    const caller = identify(req, auth, deps.agents);
    if (caller === 'bad-key') return refuseUpgrade(socket, 401, 'unauthorized');
    if (caller?.kind === 'key') {
      const verdict = allowed(deps.settings?.access ?? 'scoped', caller, { group: 'terminal', sensitive: false }, caller.agent?.grant);
      if (!verdict.ok) return refuseUpgrade(socket, 403, verdict.reason);
    } else {
      let origin = '';
      try {
        origin = new URL(header(req, 'origin') ?? '').host.toLowerCase();
      } catch {
        // no or bad origin: refused below
      }
      if (!origin || origin !== host) return refuseUpgrade(socket, 403, 'a terminal opens only from the dashboard itself');
      if (closed) return refuseUpgrade(socket, 403, 'the dashboard is private: open it on your own network');
      if (!caller) return refuseUpgrade(socket, 401, 'sign in first');
    }
    const actor = caller.kind === 'key' ? 'agent' : 'owner';
    const agent = caller.kind === 'key' && caller.agent ? { agent: caller.agent.name } : {};
    const name = decodeURIComponent(m[1]!);
    const service = url.searchParams.get('service') ?? '';
    const began = Date.now();
    const limits = deps.settings?.terminalLimits;
    if (limits?.concurrent && active >= limits.concurrent) return refuseUpgrade(socket, 429, 'terminal session limit reached');
    active++;
    let released = false;
    const release = () => {
      if (!released) active--;
      released = true;
    };
    socket.once('close', release);
    if (caller.kind === 'owner') {
      const unwatch = auth.watchSession(caller.session, () => socket.destroy());
      socket.once('close', unwatch);
    }
    let exec: ExecSession;
    try {
      exec = await store.openTerminal(name, service, { cols: Number(url.searchParams.get('cols')), rows: Number(url.searchParams.get('rows')) });
    } catch (err) {
      const e = err as TubError;
      await activity?.add({ actor, ...agent, summary: `Open a terminal in ${name} (${service})`, tub: name, ok: false, error: e.message, ms: Date.now() - began });
      return refuseUpgrade(socket, e.status ?? 500, e.message);
    }
    const ws = acceptWebSocket(req, socket, head);
    if (!ws || socket.destroyed) return void exec.stream.destroy();
    bridge(ws, exec, release, (limits?.idleMinutes ?? 0) * 60000);
    await activity?.add({ actor, ...agent, summary: `Opened a terminal in ${name} (${service})`, tub: name, ok: true, ms: Date.now() - began });

  };
}

export function createHandler(deps: HandlerDeps) {
  const { activity } = deps;
  return async (req: IncomingMessage, res: ServerResponse) => {
    const began = Date.now();
    const ctx: Ctx = {};
    try {
      await handle(req, res, deps, ctx);
    } finally {
      // A receipt for every change someone was allowed to attempt, and for every one refused.
      if (ctx.receipt && activity && ctx.actor) {
        const ok = res.statusCode < 400;
        await activity.add({ actor: ctx.actor, ...(ctx.owner ? { owner: ctx.owner } : {}), ...(ctx.agent ? { agent: ctx.agent } : {}), ...ctx.receipt, ok, ...(ok ? {} : { error: ctx.error ?? `HTTP ${res.statusCode}` }), ms: Date.now() - began });
      }
    }
  };
}

async function handle(req: IncomingMessage, res: ServerResponse, deps: HandlerDeps, ctx: Ctx): Promise<void> {
  const { store, auth, web, downloads, instance, trustedProxy, activity, shebang, services, github, agents, settings, devices, sherlockTokens } = deps;
  const url = new URL(req.url ?? '/', 'http://tubd');
  const p = url.pathname;
  const method = req.method ?? 'GET';
  try {
    if (p === '/health') return send(res, 200, { ok: true });
    if (p.startsWith('/fleet/v1') && deps.fleetLeader) {
      // Available independently of the public dashboard. Only the exact
      // protocol, never a dashboard cookie, browser call or general proxy.
      if (url.search || req.headers.origin || req.headers.cookie || !isHttps(req))
        return send(res, 403, { error: 'Use a secure machine connection.' });
      if (method === 'GET' && p === '/fleet/v1/health') return send(res, 200, await deps.fleetLeader.health());
      if (method !== 'POST' || p !== '/fleet/v1' ||
          req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
        return send(res, 404, { error: 'Unavailable.' });
      const invite = req.headers.authorization;
      if (invite && !/^Invite [\w-]{43}$/.test(invite)) return send(res, 403, { error: 'Check the invitation.' });
      const result = await deps.fleetLeader.direct.receive(await readJson(req, 32768), invite?.slice(7));
      return send(res, 200, result);
    }
    // The command line tool that matches this instance, for `npx -y <instance>/cli/<version>.tgz`: open, even on a
    // private dashboard, since an agent needs it before it can sign in (cli-package.ts).
    if (method === 'GET' && (p === '/cli.tgz' || p.startsWith('/cli/'))) {
      const cli = cliPackage();
      if (!cli) return send(res, 404, { error: 'this build of tubd has no command line tool; use npx -y shebang-tubs@latest' });
      if (p === '/cli.tgz' || p === '/cli/latest.tgz') {
        res.writeHead(302, { location: `/cli/${cli.version}.tgz`, 'cache-control': 'no-store' });
        return void res.end();
      }
      if (p !== `/cli/${cli.version}.tgz`) return send(res, 404, { error: `this instance serves version ${cli.version}: /cli/${cli.version}.tgz` });
      res.writeHead(200, { 'content-type': 'application/gzip', 'cache-control': 'public, max-age=31536000, immutable' });
      return void (await pipeline(createReadStream(cli.file), res));
    }
    // Machines on this instance's own mesh head (joining, their config, downloads, assist): their own tokens, and open
    // on a private dashboard too, as shebang services' are. False for any other path, or while the head is off.
    if (deps.meshHead && (await deps.meshHead.machines(req, res, url, method))) return;
    // Visitors of a tub's public address: its analytics script and beacons (edge.ts sends /_shebang/ here).
    if (p.startsWith('/_shebang/') && deps.analytics && (await deps.analytics.route(req, res, p, method))) return;
    // The dashboard's public address with public access off: only GitHub, agent sign-in and keys.
    // (Older test stand-ins have no dashboard.)
    const dash = typeof store.dashboardAddress === 'function' ? store.dashboardAddress() : { name: 'tub', public: true, state: 'unavailable' as const, host: undefined, also: undefined };
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    const onDash = !!dash.host && (host === dash.host || host === dash.also);
    if (onDash && !dash.public) {
      const machine = p === GITHUB_HOOK_PATH || p.startsWith(DEPLOY_HOOK_PREFIX) || p.startsWith(MOBILE_PREFIX) || p.startsWith('/v1/agent-login/device') || p.startsWith('/v1/agent-login/token') || p === '/v1/agent-login/code' || /^Bearer /.test(req.headers.authorization ?? '');
      if (!machine) {
        if (p.startsWith('/v1/') || p === MCP_PATH) return send(res, 403, { error: 'the dashboard is private: open it on your own network' });
        res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return void res.end(PRIVATE_PAGE);
      }
    }
    // The phone's API: signed by the phone's own keys, so before the dashboard's files, sessions and CSRF check.
    if (p.startsWith(MOBILE_PREFIX)) {
      if (!devices) return send(res, 501, { error: 'the mobile API is not set up on this instance' });
      const client = await clientAddress(req, trustedProxy);
      return await mobileRoute(req, res, url, {
        auth, devices, tokens: sherlockTokens, store, agents, activity, alerts: deps.alerts, access: () => settings?.access ?? 'scoped',
        instance: { uuid: () => settings?.uuid ?? '', name: () => settings?.name ?? dash.name, version: instance.version },
      }, { client, privateHere: onDash && !dash.public });
    }
    if (method === 'GET' && !p.startsWith('/v1/') && p !== MCP_PATH && web.serve(p, res)) return;

    // An agent signing in with the instance's connect code: its key at once (the owner handed the code over at setup).
    if (p === '/v1/agent-login/code' && method === 'POST') {
      if (!agents?.signIn) return send(res, 501, { error: 'agent sign-in is not set up on this instance' });
      const b = await readJson(req);
      const grant = settings?.accessChosen ? DEFAULT_GRANT : undefined;
      const t = await agents.signIn(str(b.code), str(b.name) || 'agent', grant);
      if (!t) return send(res, 401, { error: 'invalid_code', message: 'that connect code is not this instance\'s, or the owner made a new one: ask them for the Connect an agent text again' });
      await activity?.add({ actor: 'agent', agent: t.name, summary: `Signed in with the connect code`, ok: true, ms: 0 });
      return send(res, 200, { access_token: t.key, token_type: 'bearer', key_id: t.id, name: t.name, instance: { name: settings?.name ?? dash.name, version: instance.version } });
    }
    // Agents signing in with the command line tool: no session or key yet, so before the CSRF check.
    if ((p === '/v1/agent-login/device' || p === '/v1/agent-login/token') && method === 'POST') {
      if (!agents) return send(res, 501, { error: 'agent sign-in is not set up on this instance' });
      const b = await readJson(req);
      if (p === '/v1/agent-login/token') {
        const t = await agents.token(str(b.device_code));
        if (!t.ok) return send(res, 400, { error: t.error, ...(t.interval ? { interval: t.interval } : {}) });
        await activity?.add({ actor: 'owner', summary: `Signed in agent ${t.name}`, ok: true, ms: 0 });
        return send(res, 200, { access_token: t.key, token_type: 'bearer', key_id: t.id, name: t.name, instance: { name: settings?.name ?? dash.name, version: instance.version } });
      }
      // The approval link goes where the agent reached tubd, if that is this request's own address.
      const own = `${isHttps(req) ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
      let base = own;
      try {
        const given = new URL(str(b.url));
        if (given.host === req.headers.host) base = given.origin;
      } catch {
        // the request's own address
      }
      // Through the dashboard's address while the dashboard is private: the owner approves where they open it.
      if (onDash && !dash.public) base = settings?.ownerOrigin ?? base;
      const d = agents.start(str(b.name) || 'agent', base);
      return send(res, 200, {
        device_code: d.deviceCode,
        user_code: d.userCode,
        verification_uri: `${base}/#/approve`,
        verification_uri_complete: `${base}/#/approve/${d.userCode}`,
        expires_in: d.expiresIn,
        interval: d.interval,
        instance: { name: settings?.name ?? dash.name, version: instance.version },
      });
    }

    // CI asking for a deploy: the tub's hook token is the check (no session or key), so before the CSRF check.
    if (p.startsWith(DEPLOY_HOOK_PREFIX) && method === 'POST') {
      const name = decodeURIComponent(p.slice(DEPLOY_HOOK_PREFIX.length));
      const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      const token = bearer ?? url.searchParams.get('token') ?? '';
      if (!token) return send(res, 401, { error: 'the hook token goes in Authorization: Bearer <token>' });
      const began = Date.now();
      const wait = url.searchParams.get('wait') === '1' || url.searchParams.get('wait') === 'true';
      try {
        const r = await store.runHook(name, token, { wait });
        await activity?.add({ actor: 'agent', agent: 'deploy hook', summary: wait ? `Deployed ${name} from its deploy hook` : `Started a deploy of ${name} from its deploy hook`, tub: name, ok: true, ms: Date.now() - began }).catch(() => undefined);
        return send(res, wait ? 200 : 202, r);
      } catch (err) {
        const e = err as TubError;
        // A wrong token says nothing about whether the tub exists, and is not logged against it.
        if (e.status !== 401 && e.status !== 404) await activity?.add({ actor: 'agent', agent: 'deploy hook', summary: `Deploy ${name} from its deploy hook`, tub: name, ok: false, error: e.message, ms: Date.now() - began }).catch(() => undefined);
        return send(res, e.status ?? 500, { error: e.message });
      }
    }
    // GitHub reporting a push: no session or key, so before the CSRF check; the signature is the check.
    if (p === GITHUB_HOOK_PATH && method === 'POST') {
      if (!github) return send(res, 404, { error: 'not_found' });
      const body = await readRaw(req, 25 * 1024 * 1024);
      if (!github.verifyHook(body, header(req, 'x-hub-signature-256'))) return send(res, 401, { error: 'bad signature' });
      const event = header(req, 'x-github-event');
      if (event === 'ping') return send(res, 200, { pong: true });
      if (event !== 'push' && event !== 'pull_request') return send(res, 202, { ignored: event ?? 'no event' });
      let payload: { ref?: string; repository?: { full_name?: string }; pull_request?: { base?: { ref?: string } } };
      try {
        payload = JSON.parse(body.toString('utf8')) as typeof payload;
      } catch {
        return send(res, 400, { error: 'body must be JSON' });
      }
      const repo = payload.repository?.full_name ?? '';
      if (event === 'pull_request') {
        const base = payload.pull_request?.base?.ref ?? '';
        if (!repo || !base) return send(res, 202, { ignored: 'pull_request without a base' });
        return send(res, 202, { previews: await store.githubPull(repo, base) });
      }
      const ref = payload.ref ?? '';
      if (!ref.startsWith('refs/heads/') || !repo) return send(res, 202, { ignored: ref });
      return send(res, 202, { checking: await store.githubPushed(repo, ref.slice('refs/heads/'.length)) });
    }
    const object = /^\/v1\/shared\/([a-z0-9-]+)\/([a-zA-Z0-9_-]+)$/.exec(p);
    if (object && deps.fleet) {
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
      if (!token) return send(res, 401, { error: 'collection key required' });
      const result = await deps.fleet.objects.access(object[1]!, object[2]!, token, method,
        header(req, 'if-match'), header(req, 'if-none-match'), method === 'PUT' ? await readObject(req, MAX_OBJECT) : undefined);
      res.setHeader('cache-control', 'no-store');
      if (result.tag) res.setHeader('etag', result.tag);
      if (result.data) return reply(res, { reply: 'bytes', type: 'application/octet-stream', body: result.data });
      res.writeHead(204).end();
      return;
    }
    const control = /^\/v1\/node-control\/([a-z-]+)$/.exec(p);
    if (control && method === 'POST' && deps.fleet) {
      const key = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
      if (!key) return send(res, 401, { error: 'controller credential required' });
      const controller = header(req, 'x-tubs-controller') ?? '';
      if (!/^[a-zA-Z0-9-]{1,64}$/.test(controller)) return send(res, 401, { error: 'invalid controller' });
      const op = control[1]!;
      const name = header(req, 'x-tubs-tub') ?? '';
      const result = await deps.fleet.execute(store, { name: settings?.name ?? dash.name, version: deps.instance.version, profile: op === 'inventory' && header(req, 'x-tubs-profile') === '1' ? settings?.profile : undefined },
        key, controller, header(req, 'x-tubs-worker') ?? '', op, name, req, header(req, 'x-tubs-created'), activity);
      if (!['inventory', 'capacity', 'probe', 'audit', 'logs', 'metrics'].includes(op)) {
        ctx.actor = 'agent';
        ctx.agent = 'controller ' + controller;
        ctx.receipt = { summary: 'Controller: ' + op, ...(name ? { tub: name } : {}) };
      }
      if (result instanceof Transfer) return reply(res, { reply: 'file', file: result.file, filename: name + '.tub.zip', type: 'application/zip', remove: true });
      return send(res, 200, result);
    }
    const caller = identify(req, auth, agents);
    if (caller === 'bad-key') return send(res, 401, { error: 'unauthorized' });
    // MCP: keys only (an agent's tool), JSON-RPC in, JSON out.
    if (p === MCP_PATH) {
      if (caller?.kind !== 'key') return send(res, 401, { error: 'MCP needs a key: Authorization: Bearer <key> (shebang-tubs login gives one)' });
      return await handleMcp(req, res, { deps, caller, request: await requestInfo(req, trustedProxy, onDash && !dash.public) });
    }
    if (method !== 'GET' && method !== 'HEAD' && caller?.kind !== 'key' && req.headers['x-tubd-csrf'] !== '1') {
      return send(res, 403, { error: 'missing x-tubd-csrf header' });
    }
    // The owner's Tubs Desktop, through its own link: as private as this machine's own address.
    const peer = deps.desktop?.peer(req);
    const client = peer ? 'Tubs Desktop' : await clientAddress(req, trustedProxy);
    const viaProxy = !peer && client !== (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    if (caller) ctx.actor = caller.kind === 'key' ? 'agent' : 'owner';
    if (caller?.kind === 'owner') ctx.owner = auth.profile(caller.session).username;
    if (caller?.kind === 'key' && caller.agent) ctx.agent = caller.agent.name;

    if (p === '/v1/desktop/session' && deps.desktop) {
      if (!peer || method !== 'POST') return send(res, 404, { error: 'not_found' });
      const session = await deps.desktop.session(peer, caller?.kind === 'owner' ? caller.session : undefined);
      res.setHeader('cache-control', 'no-store');
      if (session && 'token' in session) ctx.actor = 'owner', ctx.receipt = { summary: 'Signed in from Tubs Desktop' };
      return send(res, session ? 200 : 401, session ?? { error: 'unauthorized' });
    }
    // Fleet and Connect change from any address the dashboard is served at.
    // The checks are the owner's own session (never an agent's key), the CSRF
    // header, and for Connect the account's approval, back at the same address.
    if (p === '/v1/leader/defaults' && deps.fleetLeader) {
      if (caller?.kind !== 'owner') return send(res, caller ? 403 : 401, { error: 'Sign in as the owner.' });
      if (method === 'GET') return send(res, 200, await deps.fleetLeader.preferences());
      if (method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
      const input = await readJson(req, 1024);
      ctx.receipt = { summary: 'Updated direct fleet preferences' };
      return send(res, 200, await deps.fleetLeader.preferences(input));
    }
    if (p === '/v1/leader' && deps.fleetLeader) {
      if (!caller) return send(res, 401, { error: 'Sign in as the owner.' });
      if (caller.kind !== 'owner') return send(res, 403, { error: 'Only the owner can manage a fleet.' });
      if (method === 'GET') return send(res, 200, await deps.fleetLeader.status());
      if (method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
      const input = await readJson(req, 4096);
      if (input.action !== 'defaults' || input.defaults !== undefined) ctx.receipt = {
        summary: input.action === 'invite' ? 'Created a private fleet invitation' : 'Updated this machine’s fleet options',
      };
      return send(res, 200, await deps.fleetLeader.change(input));
    }
    if ((p === '/v1/connect' || p === '/v1/connect/sign-in') && deps.remoteDashboard) {
      if (!caller) return send(res, 401, { error: 'Sign in as the owner.' });
      if (caller.kind !== 'owner')
        return send(res, 403, { error: 'Only the owner can change Connect.' });
      if (method === 'GET' && p === '/v1/connect') return send(res, 200, await deps.remoteDashboard.connection());
      if (method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
      const input = await readJson(req, 1024);
      if (p === '/v1/connect/sign-in') {
        const origin = header(req, 'origin') ?? '';
        if (!shebang || (input.scope !== 'show' && input.scope !== 'manage') || !hereOrigin(req, origin))
          throw new TubError(403, 'Choose Connect from the dashboard.');
        if (input.role !== undefined && input.role !== 'leader' && input.role !== 'node') throw new TubError(400, 'Choose a fleet role.');
        const flow = await shebang.start(origin, 'fleet', undefined, undefined, {
          role: input.role, scope: input.scope, session: caller.session, agree: input.agree === true, terms: typeof input.terms === 'string' ? input.terms : undefined, view: input.view === true && input.scope === 'manage',
          ...(input.back === '#/' || input.back === '#/welcome/2' ? { back: input.back } : {}),
        });
        res.setHeader('set-cookie', shebangCookie(req, flow.browser, 600));
        return send(res, 200, { url: flow.url });
      }
      ctx.receipt = { summary: input.scope === 'hide' ? 'Turned off Shebang Connect' : input.scope === 'manage'
        ? 'Allowed full remote control' : input.scope === 'revoke' ? 'Revoked remote control' : 'Connected to Fleet' };
      return send(res, 200, await deps.remoteDashboard.connect(input, caller.session));
    }
    if (p === '/v1/remote-dashboard' && deps.remoteDashboard) {
      if (!caller) return send(res, 401, { error: 'Sign in as the owner.' });
      if (caller.kind !== 'owner')
        return send(res, 403, { error: 'Only the owner can change Connect.' });
      if (method === 'GET') return remotePage(res, deps.remoteDashboard.status(), settings?.name);
      if (method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
      const input = await readJson(req, 1024);
      ctx.receipt = { summary: input.enabled ? 'Allowed Remote Dashboard' : 'Disconnected Remote Dashboard' };
      return send(res, 200, await deps.remoteDashboard.change(input));
    }

    // --- sign-in plumbing: before there is a caller ------------------------------
    const mayClaim = async () => !viaProxy && (!auth.bootstrap.protected ||
      (privateHost(req) && await auth.bootstrap.allows('browser', cookie(req, 'tubd_setup'))));
    if (auth.needsSetup && auth.bootstrap.protected && !viaProxy && privateHost(req)) {
      if (p === '/_setup' && method === 'GET' && await auth.bootstrap.browserAvailable()) return browserLink(res);
      if ((p === '/v1/bootstrap/browser' || p === '/v1/bootstrap') && method === 'POST') {
        const b = await readJson(req, 8192);
        const browser = p.endsWith('/browser');
        const proof = str(b.proof);
        if (browser) {
          const token = await auth.bootstrap.confirm(proof, str(b.code));
          if (!token) return send(res, 403, { error: 'invalid or expired setup proof' });
          res.setHeader('set-cookie', `tubd_setup=${token}; Path=/v1/; HttpOnly; SameSite=Lax; Max-Age=600`);
          return send(res, 200, { ok: true });
        }
        if (!await auth.bootstrap.allows('installer', proof)) return send(res, 403, { error: 'invalid or expired setup proof' });
        if (b.op === 'check') return send(res, 200, { pending: true });
        if (b.op === 'cancel') {
          await auth.bootstrap.cancel(proof);
          return send(res, 200, { cancelled: true });
        }
        if (b.op === 'attempt') return send(res, 200, { allowed: await auth.bootstrap.attempt('installer', proof) });
        if (b.op !== 'finish') return send(res, 400, { error: 'unknown setup operation' });
        ctx.receipt = { summary: 'Created the owner account from Desktop' };
        ctx.actor = 'owner';
        return send(res, 200, await finishBootstrap(deps, b));
      }
    }
    if (p === '/v1/setup' && method === 'GET') {
      // Private installer links start offline, without loading a hosted sign-in frame.
      if (auth.needsSetup && auth.bootstrap.protected) return send(res, 200, { needed: true, methods: auth.methods, shebang: false });
      // Once set up, the sign-in page is titled with the instance's name (its address already shows it).
      // A Desktop controller isn't a Compose service. Give its local owner
      // the correct Logs target even after they switch to a password.
      const desktopHost = process.env.TUBD_DESKTOP === '1';
      const controller = desktopHost && !onDash && !viaProxy && privateHost(req) &&
        /^[0-9a-f]{12}$/.test(hostname()) ? hostname() : undefined;
      return send(res, 200, { needed: auth.needsSetup, methods: auth.methods, shebang: !!shebang,
        ...(desktopHost ? { desktopHost, controller } : {}), ...(shebang?.embedOrigin ? { embed: shebang.embedOrigin } : {}), ...(auth.needsSetup || !settings ? {} : { name: settings.name }) });
    }
    if (p === '/v1/setup' && method === 'POST') {
      // The tunnel only exists once there is an owner, but never let the internet claim an instance.
      if (!await mayClaim()) return send(res, 403, { error: auth.bootstrap.protected ? 'open the private link printed by the installer' : 'create the owner from your own network' });
      const b = await readJson(req);
      ctx.receipt = { summary: 'Created the owner account' };
      const session = await auth.setup(str(b.username), str(b.password));
      ctx.actor = 'owner';
      setCookie(req, res, session, SESSION_DAYS * 86_400);
      return send(res, 200, { username: auth.profile(session).username });
    }
      const embedded = p === '/v1/owner/shebang/embed';
      if ((p === '/v1/owner/shebang/start' || embedded) && method === 'GET') {
        // In the frame, an error is a short page the sign-in screen reads (it is the dashboard's own origin), not a trip back to the dashboard.
        const fail = (code: number, message: string) => {
          if (!embedded) return send(res, code, { error: message });
          // 200: the page is read by the sign-in screen, not shown as a failed load; the status goes in a header.
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-tubd-status': String(code) });
          return void res.end(message);
        };
        // The frame's own theme has a token named mode (dark, light), so there it is purpose.
        const mode = ((embedded ? url.searchParams.get('purpose') : url.searchParams.get('mode')) ?? 'login') as ShebangMode;
        const origin = url.searchParams.get('origin') ?? '';
        if (!shebang) return fail(501, 'Sign in with shebang is not set up on this instance');
        if (!['setup', 'login', 'link'].includes(mode)) return fail(400, 'mode is setup, login or link');
        // Only send people back to the address they came from.
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          // checked below
        }
        if (!host || host !== req.headers.host) return fail(400, 'origin must be the dashboard address this request came to');
        if (mode === 'setup' && (!auth.needsSetup || !await mayClaim())) return embedded ? fail(409, 'this instance already has an owner') : backTo(res, '/', 'this instance already has an owner');
        if (mode === 'link' && caller?.kind !== 'owner') return fail(403, 'sign in first');
        try {
          const theme = embedded ? Object.fromEntries([...url.searchParams].filter(([k]) => (EMBED_TOKENS as readonly string[]).includes(k))) : undefined;
          const { url: to, browser } = await shebang.start(origin, mode, theme, mode === 'link' && caller?.kind === 'owner' ? caller.session : undefined);
          res.setHeader('set-cookie', shebangCookie(req, browser, 600));
          res.writeHead(302, { location: to, 'cache-control': 'no-store' });
          return void res.end();
        } catch (err) {
          if (embedded) return fail(502, (err as Error).message);
          return backTo(res, mode === 'link' ? '/#/settings' : '/', (err as Error).message);
        }
      }
      if (p === CALLBACK_PATH && method === 'GET') {
        if (!shebang) return send(res, 501, { error: 'Sign in with shebang is not set up on this instance' });
        res.setHeader('set-cookie', shebangCookie(req, '', 0));
        let mode: ShebangMode = 'login';
        // First-run setup goes on where it was. Anywhere else, back to Connect.
        let fleetBack = '/#/fleet/connect';
        try {
          const flow = shebang.flow?.(url.searchParams.get('state') ?? '', cookie(req, 'tubd_shebang'));
          if (flow?.mode === 'fleet') {
            mode = 'fleet';
            if (flow.fleet?.back) fleetBack = '/' + flow.fleet.back;
          }
          if (url.searchParams.get('error')) {
            throw new TubError(400, url.searchParams.get('error_description') || (url.searchParams.get('error') === 'access_denied' ? 'you declined in sherlock' : url.searchParams.get('error')!));
          }
          const done = await shebang.finish(url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '', cookie(req, 'tubd_shebang'),
            async (choice, sub, token, origin) => {
              // The Lax flow cookie and OIDC state bind the browser. The
              // owner cookie is Strict and may not accompany this redirect.
              // Revalidate the very session that initiated the CSRF-protected
              // request. Never accept a revoked or switched owner session.
              if (!deps.remoteDashboard || !auth.checkSession(choice.session) ||
                  (caller && (caller.kind !== 'owner' || caller.session !== choice.session)) ||
                  !hereOrigin(req, origin)) throw new TubError(403, 'Return to the same dashboard to connect.');
              ctx.actor = 'owner';
              ctx.owner = auth.profile(choice.session).username;
              ctx.receipt = { summary: choice.scope === 'manage' ? 'Allowed remote control' : 'Connected to Fleet' };
              await deps.remoteDashboard.approve(choice, sub, token);
            });
          const register = () => done.register?.(token => deps.registerInstance?.(done.who.sub,token));
          mode = done.mode;
          if (mode === 'fleet') return backTo(res, fleetBack);
          const started = Date.now();
          const account = shebangLabel(done.who);
          if (mode === 'link') {
            if (caller?.kind !== 'owner' || (done.ownerSession && done.ownerSession !== caller.session)) throw new TubError(403, 'sign in again before linking');
            await auth.linkShebang(done.who, caller.session);
            register();
            await activity?.add({ actor: 'owner', summary: account ? `Linked shebang account (${account})` : 'Linked a shebang account', ok: true, ms: Date.now() - started });
            return backTo(res, '/#/settings');
          }
          if (mode === 'setup' && !await mayClaim()) throw new TubError(403, 'create the owner from your own network');
          const session = mode === 'setup' ? await auth.setupShebang(done.who) : await auth.loginShebang(client, done.who);
          register();
          if (mode === 'setup') await activity?.add({ actor: 'owner', summary: `Created the first owner from a shebang account${account ? ` (${account})` : ''}`, ok: true, ms: Date.now() - started });
          res.setHeader('set-cookie', [shebangCookie(req, '', 0), sessionCookie(req, session, SESSION_DAYS * 86_400)]);
          return backTo(res, '/#/');
        } catch (err) {
          if (!(err instanceof TubError || err instanceof AuthError)) console.error(err);
          if ((mode as ShebangMode) === 'fleet') return backTo(res, fleetBack, fleetBack === '/#/fleet/connect' ? 'Could not connect. Check the linked account and try again.'
            : 'Remote control is off. You can turn it on in Fleet → Connect.');
          return backTo(res, mode === 'link' ? '/#/settings' : '/', (err as Error).message);
        }
      }
      if (p === SERVICES_CALLBACK && method === 'GET') {
        if (!services) return send(res, 501, { error: 'shebang services are not set up on this instance' });
        res.setHeader('set-cookie', servicesCookie(req, '', 0));
        try {
          if (url.searchParams.get('error')) throw new TubError(400, url.searchParams.get('error') === 'access_denied' ? 'you cancelled connecting shebang services' : url.searchParams.get('error')!);
          const started = Date.now();
          const done = await services.finish(url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '', cookie(req, 'tubd_services'));
          await activity?.add({ actor: 'owner', summary: `Connected shebang services (${done.email ?? 'shebang account'})`, ok: true, ms: Date.now() - started });
          return backTo(res, '/' + (done.back ?? '#/settings'));
        } catch (err) {
          if (!(err instanceof TubError)) console.error(err);
          return backTo(res, '/#/settings', (err as Error).message);
        }
      }
      // Forgot password: the code goes to the console only, so only someone with the machine can finish.
      if (p === '/v1/recovery' && method === 'POST') {
        const r = auth.startRecovery();
        console.log(
          [
            '',
            '================ tubd: forgot password ================',
            `  Recovery code: ${r.code}`,
            `  Enter it on the sign-in page within ${Math.round(RECOVERY.ttlMs / 60_000)} minutes to set up a local account.`,
            '  Did not ask for it? Ignore it; nothing changes until it is used.',
            '========================================================',
            '',
          ].join('\n'),
        );
        await activity?.add({ actor: 'tubd', summary: 'Someone asked for a recovery code on the sign-in page (printed in the console)', ok: true, ms: 0 });
        return send(res, 200, { expiresAt: r.expiresAt });
      }
      if (p === '/v1/recovery/finish' && method === 'POST') {
        const b = await readJson(req);
        const session = await auth.finishRecovery(client, str(b.code), str(b.username), str(b.password));
        ctx.actor = 'owner';
        // Whoever recovers the account signs every phone out with every session.
        await devices?.revokeAll();
        await activity?.add({ actor: 'owner', summary: `Recovered the owner account with a console code: now the local account ${auth.username}`, ok: true, ms: 0 });
        setCookie(req, res, session, SESSION_DAYS * 86_400);
        return send(res, 200, { username: auth.profile(session).username });
      }
      if (p === '/v1/session' && method === 'POST') {
        const b = await readJson(req);
        const session = await auth.login(client, str(b.username), str(b.password));
        setCookie(req, res, session, SESSION_DAYS * 86_400);
        return send(res, 200, { username: auth.profile(session).username });
      }
      const dl = /^\/v1\/downloads\/([A-Za-z0-9_-]+)$/.exec(p);
      if (dl && method === 'GET') {
        const item = downloads.take(dl[1]);
        if (!item) return send(res, 404, { error: 'this download link has been used or has expired' });
        try {
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="${item.filename}"`,
            'cache-control': 'no-store',
          });
          await pipeline(createReadStream(item.file), res);
        } finally {
          await rm(item.file, { force: true });
        }
        return;
      }

    if (p === '/v1/session/renew' && method === 'POST') {
      if (!caller) return send(res, 401, { error: 'unauthorized' });
      if (caller.kind !== 'owner' || req.headers.origin !== undefined) return send(res, 403, { error: 'Desktop owner session required' });
      const seconds = await auth.renewSession(caller.session);
      if (!seconds) return send(res, 401, { error: 'unauthorized' });
      res.setHeader('cache-control', 'no-store');
      return send(res, 200, { seconds });
    }

    if (p === '/v1/session' && method === 'DELETE') {
      if (caller?.kind !== 'owner') return send(res, caller ? 403 : 401, { error: caller ? 'an agent signs out with DELETE /v1/agents/self' : 'unauthorized' });
      await auth.logout(caller.session);
      setCookie(req, res, '', 0);
      return send(res, 200, { signedOut: true });
    }

    // --- the action registry -------------------------------------------------------
    const found = registry.match(method, p);
    if (!caller) return send(res, 401, { error: 'unauthorized' });
    if (found === undefined) return send(res, 404, { error: 'not_found' });
    if (found === 'method') return send(res, 405, { error: 'method_not_allowed' });
    const { action: a } = found;
    const mode = settings?.access ?? 'scoped';
    const grant = caller.kind === 'key' ? caller.agent?.grant : undefined;
    if (a.id === 'actions.list') {
      return send(res, 200, registry.actions.map((x) => {
        const v = allowed(mode, caller, { group: x.group, sensitive: x.sensitive === true }, grant);
        const reason = v.ok ? x.module && deps.modules?.off(x.module) : v.reason;
        return { ...registry.describe(x), allowed: !reason, ...(reason ? { reason } : {}) };
      }));
    }
    if (a.method !== 'GET') ctx.receipt = { summary: fill(a.done ?? a.title, found.path), ...subject(a, found.path) };
    const gate = allowed(mode, caller, { group: a.group, sensitive: false }, grant);
    if (!gate.ok) {
      ctx.error = gate.reason;
      return send(res, 403, { error: gate.reason, group: gate.group });
    }
    const hasBodyFields = Object.entries(a.input).some(([k, f]) => (f.in ?? (registry.paramsOf(a).includes(k) ? 'path' : a.method === 'GET' || a.method === 'DELETE' ? 'query' : 'body')) === 'body');
    const isJson = (header(req, 'content-type') ?? '').includes('json');
    const body = a.method === 'GET' || a.method === 'DELETE' ? {} : a.body === 'raw' && !(hasBodyFields && isJson) ? {} : await readJson(req, a.maxBody);
    const input = registry.input(a, method, { path: found.path, query: url.searchParams, body });
    if (a.method !== 'GET') ctx.receipt = { summary: fill(a.done ?? a.title, input), ...subject(a, input) };
    // The dashboard noting how far the owner got is no change of its own.
    if (a.id === 'ui.request.answer') ctx.receipt = undefined;
    // An agent told to do it itself is between the two of them: the owner sees only what reached them.
    const asked = a.id === 'ui.show' ? ctx.receipt : undefined;
    if (asked) ctx.receipt = undefined;
    // Setting an app up is one change, however many steps it takes.
    const settingUp = a.id === 'tub.setup.answer' ? ctx.receipt : undefined;
    if (settingUp) ctx.receipt = undefined;
    if (sensitiveFor(a, input)) {
      const secrets = allowed(mode, caller, { group: a.group, sensitive: true }, grant);
      if (!secrets.ok) {
        ctx.error = secrets.reason;
        return send(res, 403, { error: secrets.reason, group: secrets.group, secrets: true });
      }
    }
    const call: CallCtx = {
      caller,
      by: caller.kind === 'key' ? 'agent' : 'owner',
      ...(caller.kind === 'key' && caller.agent ? { agent: caller.agent.name } : {}),
      host: req.headers.host ?? '',
      https: isHttps(req),
      origin: header(req, 'origin') ?? (req.headers.host ? `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}` : undefined),
      client,
      viaProxy,
      onPrivateDash: onDash && !dash.public,
      ...(peer ? { linked: true } : {}),
      header: (n) => header(req, n),
      cookie: (n) => cookie(req, n),
      raw: () => req,
    };
    const out = await a.run(input as never, call, deps);
    if (asked) ctx.receipt = asked;
    if (settingUp && (out as { state?: string }).state === 'done') ctx.receipt = settingUp;
    return await reply(res, isReply(out) ? out : { reply: 'json', body: out });
  } catch (err) {
    if (res.headersSent) return void res.destroy(err as Error);
    const e = errorReply(err);
    ctx.error = e.message;
    if (e.retryAfter) res.setHeader('retry-after', String(e.retryAfter));
    return send(res, e.status, e.body);
  }
}

/** What a receipt is about: the tub, for actions on /v1/tubs/:name, or the feature that was turned on or off. */
export function subject(a: Action, input: Record<string, unknown>): { tub?: string; feature?: string } {
  if (a.id === 'module.set' && typeof input.id === 'string') return { feature: input.id };
  return a.path.startsWith('/v1/tubs/:name') && typeof input.name === 'string' ? { tub: input.name } : {};
}

/** An error as the API answers it: status, body, message for the receipt. */
export function errorReply(err: unknown): { status: number; body: Record<string, unknown>; message: string; retryAfter?: number } {
  const message = (err as Error).message;
  if (err instanceof TubError) return { status: err.status, body: { error: message, ...(err.issues ? { issues: err.issues } : {}) }, message };
  if (err instanceof AuthError) return { status: err.status, body: { error: message }, message, ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}) };
  if (err instanceof PassphraseError) return { status: 400, body: { error: message }, message };
  if (err instanceof CloudflareError) return { status: 502, body: { error: message }, message };
  // A rejected provider credential does not invalidate the dashboard session.
  if (err instanceof GitHubError) return { status: err.status === 401 ? 424 : err.status, body: { error: message }, message };
  if (err instanceof MeshError) return { status: err.status, body: { error: message, ...(err.extra ?? {}) }, message };
  console.error(err);
  return { status: 500, body: { error: message }, message };
}

/** Writes an action's answer. */
async function reply(res: ServerResponse, r: Reply): Promise<void> {
  switch (r.reply) {
    case 'json':
      if (r.cookies) res.setHeader('set-cookie', r.cookies);
      return send(res, r.status ?? 200, r.body);
    case 'text':
      res.writeHead(200, { 'content-type': r.type ?? 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return void res.end(r.text);
    case 'markdown':
      res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return void res.end(r.text);
    case 'bytes':
      res.writeHead(200, { ...(r.headers ?? {}), 'content-type': r.type, 'content-length': r.body.length, ...(r.cache ? { 'cache-control': r.cache } : {}) });
      return void res.end(r.body);
    case 'file':
      try {
        res.writeHead(200, { 'content-type': r.type, 'content-disposition': `attachment; filename="${r.filename}"`, 'cache-control': 'no-store' });
        await pipeline(createReadStream(r.file), res);
      } finally {
        if (r.remove) await rm(r.file, { force: true });
      }
      return;
    case 'stream':
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-accel-buffering': 'no' });
      res.on('close', r.stop);
      r.stream.on('data', (d: Buffer) => res.write(d));
      r.stream.on('end', () => res.end());
      return;
    case 'slow': {
      // Headers now and a space every 20 s keep proxies (Cloudflare gives up after 100 s) waiting.
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      const beat = setInterval(() => res.write(' '), 20_000);
      try {
        return void res.end(JSON.stringify(await r.result));
      } catch (err) {
        return void res.end(JSON.stringify(r.failed(err as Error)));
      } finally {
        clearInterval(beat);
      }
    }
  }
}

/** What an action's context needs from a request that isn't one of its own (MCP's). */
export async function requestInfo(req: IncomingMessage, trustedProxy: HandlerDeps['trustedProxy'], onPrivateDash: boolean): Promise<Omit<CallCtx, 'caller' | 'by' | 'agent' | 'raw'>> {
  const client = await clientAddress(req, trustedProxy);
  return {
    host: req.headers.host ?? '',
    https: isHttps(req),
    origin: header(req, 'origin') ?? (req.headers.host ? `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}` : undefined),
    client,
    viaProxy: client !== (req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''),
    onPrivateDash,
    header: (n) => header(req, n),
    cookie: (n) => cookie(req, n),
  };
}

type Ctx = { owner?: string; actor?: 'owner' | 'agent'; agent?: string; error?: string; receipt?: { summary: string; tub?: string; feature?: string } };

/** What the dashboard's public address shows while the owner keeps the dashboard private. */
const PRIVATE_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Private</title>
<body style="font: 16px/1.5 system-ui, sans-serif; background: #0b0b0c; color: #eee; display: grid; place-items: center; min-height: 100vh; margin: 0">
<main style="max-width: 32rem; padding: 24px"><h1 style="font-size: 1.4rem">This dashboard is private</h1>
<p>Its owner opens it on their own network. This address only answers GitHub and signed-in agents.</p></main></body>`;

/** Back to the dashboard, with an error for it to show if there is one. */
function backTo(res: ServerResponse, where: string, error?: string): void {
  const [pathPart, hash] = where.split('#');
  const loc = (pathPart || '/') + (error ? `?error=${encodeURIComponent(error)}` : '') + (hash ? `#${hash}` : '');
  res.writeHead(302, { location: loc, 'cache-control': 'no-store' });
  res.end();
}

/** Ties a Sign in with shebang flow to the browser that started it; Lax so it survives the redirect back. */
function servicesCookie(req: IncomingMessage, value: string, maxAge: number): string {
  const parts = [`tubd_services=${value}`, `Path=${SERVICES_CALLBACK}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function shebangCookie(req: IncomingMessage, value: string, maxAge: number): string {
  const parts = [`tubd_shebang=${value}`, 'Path=/v1/owner/shebang', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

/** The caller, `undefined` if anonymous, or 'bad-key' for a wrong bearer token. */
function identify(req: IncomingMessage, auth: Auth, agents?: Pick<AgentKeys, 'check'>): Caller | 'bad-key' | undefined {
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (bearer) {
    if (auth.checkKey(bearer[1]!)) return { kind: 'key' };
    const agent = agents?.check(bearer[1]!, header(req, 'user-agent'));
    return agent ? { kind: 'key', agent } : 'bad-key';
  }
  const session = cookie(req, sessionName(req));
  if (session && auth.checkSession(session)) return { kind: 'owner', session };
  return undefined;
}

/** The client's address: CF-Connecting-IP when the request came from a trusted proxy (a tunnel's connector). */
export async function clientAddress(req: IncomingMessage, trustedProxy?: () => Promise<string | string[] | undefined>): Promise<string> {
  const remote = (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
  const forwarded = header(req, 'cf-connecting-ip');
  if (forwarded && trustedProxy && [(await trustedProxy().catch(() => undefined)) ?? []].flat().includes(remote)) return forwarded;
  return remote;
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

function setCookie(req: IncomingMessage, res: ServerResponse, value: string, maxAge: number): void {
  res.setHeader('set-cookie', sessionCookie(req, value, maxAge));
}

function sessionCookie(req: IncomingMessage, value: string, maxAge: number): string {
  // Secure only over HTTPS (directly or through a proxy that says so): on a
  // LAN-only instance over plain HTTP a Secure cookie would never be sent.
  const parts = [`${sessionName(req)}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (isHttps(req) || sessionName(req).startsWith('__Host-')) parts.push('Secure');
  return parts.join('; ');
}

/** Whether an origin is the address this request came to. A proxy in front may take HTTPS without saying so. */
function hereOrigin(req: IncomingMessage, origin: string): boolean {
  return !!req.headers.host && (origin === 'https://' + req.headers.host || !isHttps(req) && origin === 'http://' + req.headers.host);
}

function isHttps(req: IncomingMessage): boolean {
  return req.headers['x-forwarded-proto'] === 'https' || 'encrypted' in req.socket;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v || undefined;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body) + '\n');
}

async function readRaw(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new TubError(413, 'body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, max = 64 * 1024): Promise<Record<string, unknown>> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > max) throw new TubError(413, 'body too large');
  }
  if (!text.trim()) return {};
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new TubError(400, 'body must be JSON');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TubError(400, 'body must be a JSON object');
  return v as Record<string, unknown>;
}
