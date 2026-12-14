// tubd's HTTP API and dashboard. Two kinds of caller:
//
//   agents   Authorization: Bearer <key>: an agent's own key (from signing in with
//            the shebang-tubs command line tool), or the instance API key
//   owner    the dashboard's session cookie, after signing in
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
// Open:
//   GET    /health
//   GET    /, /app.js, ...                dashboard files
//   GET    /v1/tubs/:name/mesh            the tub on the owner's tubs mesh -> {on, hostname?, address?, addresses?, online?, error?}
//   PUT    /v1/tubs/:name/mesh            {on} puts the tub on the mesh (its own Tailscale sidecar, joined with a key from shebang services) or takes it off
//   GET    /v1/mesh                       the machines on the owner's mesh -> {loginServer, limit, nodes: [{id, name, hostname, addresses, online, tub?}]}
//   DELETE /v1/mesh/nodes/:id             removes a machine from the mesh (owner only; one of this instance's tubs is switched off instead)
//   PUT    /v1/tubs/:name/organize        {tags?, group?} where the tub sits on the tubs page (group: null leaves its group); tags core and hidden keep it out of the main list
//   GET    /v1/groups                     every group: [{name, tubs}]
//   PUT    /v1/groups/:group              {name} renames a group (to another group's name: merges them)
//   DELETE /v1/groups/:group              breaks a group up; its tubs stay
//   GET    /v1/core                       tubd's own containers (tubd, tunnel connectors): [{id, kind, label, image, state, status}]
//   GET    /v1/core/:id/logs?tail=        a core container's last lines (text)
//   GET    /v1/tubs/:name/boot?tail=     the boot log: every service's lines since the tub last started -> {since?, services, lines: [{at, service, text}], truncated}
//   POST   /v1/tubs/:name/power/pause     freezes every process of the tub with its memory (docker pause); .../power/resume carries on
//   GET    /v1/tubs/:name/wait?timeout=   waits (seconds, default 300) until the tub is up or has failed -> {state: healthy|failed|timeout, reason?, service?, logs?, services}
//                                         (a space every 20 s until then, so proxies keep the request open)
//   GET    /v1/tubs/:name/limits          the tub's limits: {mode: off|fair|capped, priority?, cpus?, memory?, memoryHigh?, memoryLow?, pids?, supported, reason?, inSlice, machine, usage?}
//   PUT    /v1/tubs/:name/limits          {mode, priority? (fair: low|normal|high), cpus?, memory?, memoryHigh?, memoryLow?, pids? (capped; sizes as bytes or "512M")}
//                                         changes them while the tub runs (the first time, its containers restart once to move into its slice) -> the same plus {restarted}
//   GET    /v1/tubs/:name/disk            the tub's disk: {kind: btrfs|sparse|folder, usedBytes, allocatedBytes?, sizeBytes?, maxBytes?, mounted?, machine: {kind, reason?, on}}
//   PUT    /v1/tubs/:name/disk            {disk: true|false} gives it a disk of its own or a plain folder (its data copied, the tub stopped meanwhile);
//                                         {maxBytes} raises a sparse disk's maximum while it runs ("200G" or bytes)
//   GET    /v1/disks                      this machine's disks: what a new tub gets {kind, reason?, on}
//   GET    /v1/stats?machine=1            machine readings and history, without querying Docker
//   GET    /v1/stats                      the machine (CPU, memory, disk, load) and each tub (CPU, memory, disk), and Docker's own disk use
//   GET    /v1/tubs/:name/stats           the machine and that tub
//   GET    /v1/images                     images tubd can clean up: old builds of this instance's tubs and builds for tubs that are gone -> {images, bytes}
//   POST   /v1/images/prune               removes them -> {removed, bytes, failed}
//   GET    /v1/mobile                     Mobile connect: {on, host?, state: healthy|connecting|off|failed|unavailable, error?}
//   GET    /v1/services/usage             the owner's Shebang services allowance and what is used: {tier, unlimited, items: [{id, label, used?, limit?, note?, local?}], source}
//   GET    /_shebang/analytics.js         on a tub's public address: the tracker, as the owner set analytics up (src/analytics.ts)
//   POST   /_shebang/analytics/e          on a tub's public address: a beacon, kept here when analytics are local
//   POST   /v1/recovery                   forgot password: prints a one-time code to tubd's console -> {expiresAt}
//   POST   /v1/recovery/finish            {code, username, password} the owner becomes this local account (the shebang sign-in is unlinked; Shebang services stay) and is signed in
//   GET    /v1/setup                      {needed, methods, shebang, name?}: whether an owner exists, how they sign in, and once set up the instance's name
//   POST   /v1/setup                      {username, password} creates the owner, signs in (no owner yet only)
//   POST   /v1/session                    {username, password} signs in
//   GET    /v1/owner/shebang/start        ?mode=setup|login|link&origin= -> 302 to sherlock (link: owner only)
//   GET    /v1/owner/shebang/embed        ?purpose=setup|login|link&origin=&<theme tokens> the same, for the frame on the sign-in page: -> 302 to sherlock's embedded sign-in
//   GET    /v1/owner/shebang/callback     sherlock's answer -> 302 back to the dashboard, signed in
//   GET    /v1/downloads/:token           one-time export download
//   GET    /v1/services/callback          shebang services' answer to Connect -> 302 back to Settings
//   POST   /v1/github/webhook             GitHub reporting a push (signed with the instance's webhook secret)
//   POST   /v1/agent-login/device         {name, url} an agent asks to sign in -> {device_code, user_code, verification_uri(_complete), expires_in, interval}
//   POST   /v1/agent-login/token          {device_code} -> {access_token} once the owner approves; else 400 {error: authorization_pending|slow_down|access_denied|expired_token|invalid_grant}
// Agents or owner:
//   GET    /v1/session                    who is calling ({kind: key, agent?: {id, name}} for an agent)
//   GET    /v1/guide[/<topic>]            how to build tubs and use this instance, for agents (Markdown)
//   DELETE /v1/agents/self                an agent signing out: its own key stops working
//   GET    /v1/tubs/:name/deployment      where the tub runs now: the contents of its deployment.yaml
//   GET    /v1/instance                   version, host address, port range, onboarded, services (the Shebang services agreement)
//   GET    /v1/tubs                       list tubs with service states
//   GET    /v1/tubs/:name                 one tub
//   PUT    /v1/tubs/:name                 deploy a tub zip, or one plain compose file (body); header x-tub-passphrase if encrypted
//   POST   /v1/tubs/:name/start|stop
//   POST   /v1/tubs/:name/export          JSON {kind?: full|template, offline?, passphrase?, download?} -> the zip, or {url} with download
//                                         (template: the code only, without data, secrets or deployment.yaml)
//   GET    /v1/tubs/:name/logs?service=&tail=&follow=1   (follow: streams new lines as they come, until the caller hangs up)
//   DELETE /v1/tubs/:name?confirm=:name   deletes the tub and its data
//   PUT    /v1/tubs/:name/domain          {label?, domain?} public address https://<label>.<domain> (domain: one of the connected ones; default the main one)
//   DELETE /v1/tubs/:name/domain          takes every public address down
//   POST   /v1/tubs/:name/addresses       {label, service?, domain?} one more address, https://<label>.<domain>, for a public service (default the main one)
//   DELETE /v1/tubs/:name/addresses/:label takes that one address down
//   POST   /v1/tubs/:name/addresses/:label/pause   takes it offline but keeps it; .../resume puts it back
//   POST   /v1/tubs/:name/pause           every address of the tub offline at once (it keeps running); .../resume brings them back
//   POST   /v1/tubs/:name/external        {url, via?, service?} records a way in set up outside tubd (a reverse proxy, a port forward)
//   DELETE /v1/tubs/:name/external?url=   forgets it (its URL or hostname)
//   GET    /v1/tubs/:name/files?path=     one folder of the tub: {path, entries: [{name, kind, size?, mtime?, editable?}]}
//   GET    /v1/tubs/:name/file?path=      one file: {path, size, mtime, text?, editable, reason?, lasts}
//   PUT    /v1/tubs/:name/file?path=      {text, mtime?} saves a config file (YAML, JSON, .env, ...) that exists
//   GET    /v1/icons                      the public icon library: {library, url, names}
//   GET    /v1/icons/:name.svg            one library icon
//   GET    /v1/tubs/:name/icon            the tub's own icon image, when it has one
//   PUT    /v1/tubs/:name/icon            {icon?, color?} (a library name, a hex colour; null clears), or an image as the body
//   DELETE /v1/tubs/:name/icon            back to the default icon and colour
//   GET    /v1/tunnel                     public address setup (Cloudflare Tunnel) and its health
//   GET    /v1/auth-providers             sign-in providers tubs can use, the default, how to wire each
//   GET    /v1/activity?after=            receipts: every change, by the owner or an agent, newest first
//   GET    /v1/services                   shebang services (MQTT, TURN): connected?, the account's tier and access (public or beta), how tubs use them
//   GET    /v1/analytics                  web analytics: {mode: local|shebang|off, shebang: {available, reason?}, tag, tubs: [{name, hostnames, off,
//                                         visitors24h?, pageviews24h?, live?}]}; pages carry the tag <script defer src="/_shebang/analytics.js">
//   GET    /v1/tubs/:name/analytics?range=24h|7d|30d|90d&tz=<minutes east of UTC>
//                                         the tub's figures from whoever collects them: {mode, source: local|shebang|null, unavailable?, totals,
//                                         previous, series, pages, referrers, countries, devices, browsers, systems, events, live}
//   PUT    /v1/tubs/:name/analytics       {off} turns the tub's analytics off (shebang services deletes what it collected) or back on
//   GET    /v1/tubs/:name/history?limit=  the tub's code versions, newest first: {versions: [{sha, at, message, by, files}], version}
//   POST   /v1/tubs/:name/revert          {version} puts that version of the code back (the data stays; a snapshot first)
//   GET    /v1/tubs/:name/snapshots       {snapshots: [{id, at, reason, bytes, code?}], limits, bytes, hasData}
//   POST   /v1/tubs/:name/snapshots       {note?} takes a snapshot of data/, restore/ and .env now
//   POST   /v1/tubs/:name/snapshots/:id/restore  {code?} puts that data back (code: true, the code it ran too)
//   GET    /v1/tubs/:name/snapshots/:id/download the snapshot's zip
//   DELETE /v1/tubs/:name/snapshots/:id
//   PUT    /v1/tubs/:name/snapshots/limits {maxCount?, maxBytes?, everyHours?} the tub's own (null: the instance's)
//   GET    /v1/snapshots/defaults         the limits every tub keeps unless it sets its own
//   PUT    /v1/tubs/:name/source          {repo, branch?, dir?, publish?} follows a GitHub repository (a new tub is deployed from it)
//   DELETE /v1/tubs/:name/source          stops following it (the tub keeps its code)
//   POST   /v1/tubs/:name/source/check    {force?} asks GitHub now, and deploys a new commit
//   GET    /v1/github                     the GitHub connection: {connected, login?, device, pending?}
//   GET    /v1/github/repos?q=            the owner's repositories
//   POST   /v1/github/repos               {name, private?, description?, org?} creates one (private unless private: false)
//   GET    /v1/github/repos/:owner/:repo/branches
// Owner only:
//   DELETE /v1/session                    signs out
//   POST   /v1/owner/password             {current, next}; signs out other sessions (no current when there is no password yet)
//   POST   /v1/owner/shebang/unlink       stops the shebang account signing in (needs a password)
//   GET    /v1/api-key                    {key}
//   POST   /v1/api-key/rotate             {key}; the old key stops working
//   POST   /v1/tunnel/login               Connect Cloudflare: -> status with login.url to open; turns on by itself
//   POST   /v1/tunnel/connect             {returnTo} -> {url}: OAuth sign-in (only with a registered client)
//   POST   /v1/tunnel/connect/finish      {code, state} from Cloudflare -> {zones} to pick from
//   POST   /v1/core/:id/restart           restarts a core container (not tubd itself)
//   GET    /v1/tubs/:name/terminal?service=  (plain HTTP) whether a terminal can open: it runs and has a shell -> {ok, reason?}
//   GET    /v1/tubs/:name/terminal?service=&cols=&rows=  (WebSocket) a terminal on a running service: a shell through docker exec.
//                                         Binary messages are keystrokes, text ones JSON {type: resize, cols, rows}; out come the
//                                         terminal's bytes, then {type: exit, code}. Same origin only; no agent access
//   PUT    /v1/tunnel                     {domain, token?} connects a domain (the first turns public addresses on; no token: the Cloudflare sign-in)
//   DELETE /v1/tunnel?domain=             disconnects that domain (its addresses go down); without domain, every one
//   PUT    /v1/auth-providers             {enabled, default, clerk?} sets which sign-in providers tubs may use
//   POST   /v1/tubs/:name/clerk-claim     {claimed, claimUrl?}: takes the tub's Clerk app into the owner's account
//   POST   /v1/onboarding                 marks the first-run steps done
//   POST   /v1/services/connect           {origin, back?} -> {url}: connect shebang services with the owner's shebang account (back: a #/ page to return to)
//   GET    /v1/instance/suggestion        another name to offer: <adjective>-tubs
//   GET    /v1/tunnel/relay               whether the instance's name is free on tubs.dev (a Shebang service) -> {name, hostname, available, reason?, message?}
//   PUT    /v1/tunnel/relay               connects tubs.dev under the instance's name: <name>.tubs.dev and <label>-<name>.tubs.dev
//   DELETE /v1/services                   disconnects (tubs' apps keep working)
//   PUT    /v1/services/consent           {agreed} agrees to Shebang services (Sherlock, MQTT, TURN), or withdraws
//   POST   /v1/services/access-code       {code} lets the connected shebang account into the Shebang services beta -> the services status
//   POST   /v1/github/connect             one-click GitHub: -> {pending: {userCode, verificationUri}}; connects by itself once approved
//   DELETE /v1/github/connect             stops waiting
//   PUT    /v1/github/token               {token} connects GitHub with a token instead
//   DELETE /v1/github                     disconnects GitHub (tubs keep their code and stop following)
//   PUT    /v1/snapshots/defaults         {maxCount?, maxBytes?, everyHours?}
//   PUT    /v1/instance                   {name?, dashboardPublic?} names the instance (its dashboard address), opens or closes the dashboard to the internet
//                                         {mobileConnect} switches Mobile connect: the dashboard through the owner's shebang account at m-<uuid>.tubs.dev -> {on, host?, state, error?}
//                                         {disks} gives new tubs a disk of their own, or plain folders -> {kind, reason?, on}
//                                         {mesh} switches the tubs mesh on or off for every tub -> {on, sync: {running, done, total, current?, errors}}
//   GET    /v1/agent-login/pending        agents waiting for approval: [{userCode, name, url, createdAt, expiresAt}]
//   POST   /v1/agent-login/approve        {code, name?} gives that agent its key
//   POST   /v1/agent-login/deny           {code}
//   GET    /v1/agents                     signed-in agents: [{id, name, prefix, createdAt, lastUsedAt}]
//   DELETE /v1/agents/:id                 revokes that agent's key
//   GET    /v1/devices                    phones signed in with the shebang tubs app: [{id, name, via, createdAt, lastUsedAt}]
//   DELETE /v1/devices/:id                signs that phone out
//   GET    /v1/widgets                    every tub's widgets and pages (tub.yaml)
//   GET    /v1/tubs/:name/widgets         one tub's widgets and pages
//   GET    /v1/tubs/:name/widgets/:id     a widget's data, fetched by tubd from the tub
//   GET    /v1/layouts/:scope             the owner's grid there (overview, tub/:name/glance, tub/:name/x-:page), or null
//   PUT    /v1/layouts/:scope             {items:[{id,w,h}], seen:[id]}
//   DELETE /v1/layouts/:scope             back to the default
// The phone's own API, /mobile/v1/*, is in src/mobile-api.ts.
import type { Duplex } from 'node:stream';
import { acceptWebSocket, bridge, refuseUpgrade, type ExecSession } from './terminal.ts';
import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { FILE_MAX_BYTES } from './files.ts';
import { ICON_MAX_BYTES, type IconLibrary } from './icons.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassphraseError, tempDir } from './archive.ts';
import { describe, type Activity } from './activity.ts';
import { AuthError, RECOVERY, SESSION_DAYS, type Auth } from './auth.ts';
import { CloudflareError } from './cloudflare.ts';
import type { Downloads } from './downloads.ts';
import type { Onboarding } from './onboarding.ts';
import { CALLBACK_PATH, EMBED_TOKENS, shebangOriginAllowed, type OwnerShebang, type ShebangMode } from './owner-shebang.ts';
import { suggestName } from './names.ts';
import { SERVICES_CALLBACK, type ShebangServices } from './shebang-services.ts';
import { GitHubError, type GitHub } from './github.ts';
import { GITHUB_HOOK_PATH, TubError, type TubStore } from './store.ts';
import type { WebAssets } from './web.ts';
import type { AgentKey, AgentKeys } from './agents.ts';
import type { InstanceSettings } from './instance.ts';
import { agentGuide, GUIDE_TOPICS, isGuideTopic } from './agent-guide.ts';
import type { Devices, SherlockTokens } from './devices.ts';
import type { Widgets } from './widgets.ts';
import type { TubAnalytics } from './analytics.ts';
import { MOBILE_PREFIX, mobileRoute } from './mobile-api.ts';

const MAX_UPLOAD = 4 * 1024 ** 3;
const COOKIE = 'tubd_session';

export type Store = Pick<
  TubStore,
  | 'list' | 'get' | 'deploy' | 'export' | 'start' | 'stop' | 'logs' | 'remove'
  | 'setDomain' | 'clearDomain' | 'addAddress' | 'removeAddress' | 'pauseAddress' | 'pauseTub' | 'setExternal' | 'clearExternal' | 'files' | 'file' | 'saveFile' | 'iconFile' | 'setLook' | 'tunnelStatus' | 'enableTunnel' | 'disableTunnel'
  | 'authProviders' | 'updateAuthProviders' | 'tunnelConnect' | 'tunnelConnectFinish' | 'tunnelLogin'
  | 'clerkClaim' | 'servicesConsent' | 'setServicesConsent'
  | 'versions' | 'revert' | 'snapshotList' | 'snapshot' | 'restoreSnapshot' | 'deleteSnapshot' | 'snapshotFile' | 'setSnapshotLimits'
  | 'snapshotDefaults' | 'setSnapshotDefaults' | 'setSource' | 'clearSource' | 'checkSource' | 'githubPushed'
  | 'dashboardAddress' | 'renameInstance' | 'setDashboardPublic' | 'setMobileConnect' | 'mobileStatus' | 'deployment' | 'relayCheck' | 'enableRelay'
  | 'setMesh' | 'meshInfo' | 'meshList' | 'meshRemove' | 'meshStatus' | 'setInstanceMesh'
  | 'organize' | 'groups' | 'renameGroup' | 'ungroup' | 'core' | 'coreLogs' | 'coreRestart' | 'servicesUsage' | 'bootLog' | 'openTerminal' | 'terminalCheck' | 'followLogs' | 'power' | 'waitHealthy' | 'stats' | 'machineStats' | 'images' | 'pruneImages' | 'limitsInfo' | 'setLimits' | 'diskInfo' | 'setDisk' | 'machineDisks' | 'setMachineDisks'
>;

export interface Instance {
  version: string;
  hostAddress: string;
  portRange: readonly [number, number];
}

export interface HandlerDeps {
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
  activity?: Pick<Activity, 'add' | 'since'>;
  /** Sign in with shebang for the owner; without it, only a password. */
  shebang?: Pick<OwnerShebang, 'start' | 'finish'> & { embedOrigin?: string };
  /** Shebang services (MQTT, TURN) for tubs; without it tubs can't ask for them. */
  services?: Pick<ShebangServices, 'status' | 'start' | 'finish' | 'disconnect' | 'redeem'>;
  /** The public icon library tubs pick their icon from. */
  icons?: IconLibrary;
  /** The owner's GitHub account, for tubs that follow a repository. */
  github?: Pick<GitHub, 'status' | 'startDevice' | 'cancel' | 'useToken' | 'disconnect' | 'repos' | 'createRepo' | 'branches' | 'verifyHook'>;
  /** Agents that signed in with the command line tool, each with its own key. */
  agents?: Pick<AgentKeys, 'check' | 'start' | 'token' | 'pending' | 'approve' | 'deny' | 'list' | 'revoke'>;
  /** The instance's name and whether its dashboard opens from the internet. */
  settings?: Pick<InstanceSettings, 'name' | 'named' | 'dashboardPublic' | 'ownerOrigin' | 'sawOwnerAt'> & Partial<Pick<InstanceSettings, 'uuid'>>;
  /** Phones signed in with the shebang tubs app, and the mobile API they call. */
  devices?: Pick<Devices, 'enroll' | 'revoke' | 'revokeAll' | 'list' | 'checkRequest' | 'checkApproval'>;
  /** sherlock ID tokens for the tubs app's native client: phones sign in with shebang. */
  sherlockTokens?: Pick<SherlockTokens, 'issuer' | 'clientId' | 'check'>;
  /** Widgets tubs offer, and the owner's grid layouts. */
  widgets?: Pick<Widgets, 'route'>;
  /** Web analytics: the /_shebang/ paths on tub addresses, and the owner's figures and settings. */
  analytics?: Pick<TubAnalytics, 'route' | 'settings' | 'setMode' | 'setTubOff' | 'report'>;
}

type Caller = { kind: 'key'; agent?: AgentKey } | { kind: 'owner'; session: string };

/**
 * WebSocket upgrades: the console's terminal, and nothing else. Owner only
 * (the session cookie; keys are refused, agents get no shell), from the
 * dashboard's own origin (a WebSocket carries cookies from any page, and
 * can't carry the CSRF header), and not through a private dashboard's public
 * address.
 */
export function createUpgradeHandler(deps: Pick<HandlerDeps, 'store' | 'auth' | 'activity'>) {
  const { store, auth, activity } = deps;
  return async (req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://tubd');
    const m = /^\/v1\/tubs\/([^/]+)\/terminal$/.exec(url.pathname);
    if (!m) return refuseUpgrade(socket, 404, 'not found');
    const host = (req.headers.host ?? '').toLowerCase();
    let origin = '';
    try {
      origin = new URL(header(req, 'origin') ?? '').host.toLowerCase();
    } catch {
      // no or bad origin: refused below
    }
    if (!origin || origin !== host) return refuseUpgrade(socket, 403, 'a terminal opens only from the dashboard itself');
    const dash = typeof store.dashboardAddress === 'function' ? store.dashboardAddress() : undefined;
    const bare = host.replace(/:\d+$/, '');
    if (dash?.host && !dash.public && (bare === dash.host || bare === dash.also)) return refuseUpgrade(socket, 403, 'the dashboard is private: open it on your own network');
    const session = cookie(req, COOKIE);
    if (!session || !auth.checkSession(session)) return refuseUpgrade(socket, 401, 'sign in first');
    const name = decodeURIComponent(m[1]!);
    const service = url.searchParams.get('service') ?? '';
    const began = Date.now();
    let exec: ExecSession;
    try {
      exec = await store.openTerminal(name, service, { cols: Number(url.searchParams.get('cols')), rows: Number(url.searchParams.get('rows')) });
    } catch (err) {
      const e = err as TubError;
      await activity?.add({ actor: 'owner', summary: `Open a terminal in ${name} (${service})`, tub: name, ok: false, error: e.message, ms: Date.now() - began });
      return refuseUpgrade(socket, e.status ?? 500, e.message);
    }
    const ws = acceptWebSocket(req, socket, head);
    if (!ws) return void exec.stream.destroy();
    await activity?.add({ actor: 'owner', summary: `Opened a terminal in ${name} (${service})`, tub: name, ok: true, ms: Date.now() - began });
    bridge(ws, exec);
  };
}

export function createHandler(deps: HandlerDeps) {
  const { activity } = deps;
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://tubd');
    const p = url.pathname;
    const method = req.method ?? 'GET';
    const what = method !== 'GET' && method !== 'HEAD' ? describe(method, p) : undefined;
    const began = Date.now();
    const ctx: Ctx = {};
    try {
      await handle(req, res, url, p, method, deps, ctx);
    } finally {
      // A receipt for every change someone was allowed to attempt.
      if (what && activity && ctx.actor) {
        const ok = res.statusCode < 400;
        await activity.add({ actor: ctx.actor, ...(ctx.agent ? { agent: ctx.agent } : {}), ...what, ok, ...(ok ? {} : { error: ctx.error ?? `HTTP ${res.statusCode}` }), ms: Date.now() - began });
      }
    }
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  p: string,
  method: string,
  { store, auth, web, downloads, instance, onboarding, trustedProxy, activity, shebang, services, github, agents, settings, devices, sherlockTokens, widgets, ...deps }: HandlerDeps,
  ctx: Ctx,
): Promise<void> {
    try {
      if (p === '/health') return send(res, 200, { ok: true });
      // Visitors of a tub's public address: its analytics script and beacons (edge.ts sends /_shebang/ here).
      if (p.startsWith('/_shebang/') && deps.analytics && (await deps.analytics.route(req, res, p, method))) return;
      // The dashboard's public address with public access off: only GitHub, agent sign-in and keys.
      // (Older test stand-ins have no dashboard.)
      const dash = typeof store.dashboardAddress === 'function' ? store.dashboardAddress() : { name: 'tub', public: true, state: 'unavailable' as const, host: undefined, also: undefined };
      const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
      const onDash = !!dash.host && (host === dash.host || host === dash.also);
      if (onDash && !dash.public) {
        const machine = p === GITHUB_HOOK_PATH || p.startsWith(MOBILE_PREFIX) || p.startsWith('/v1/agent-login/device') || p.startsWith('/v1/agent-login/token') || /^Bearer /.test(req.headers.authorization ?? '');
        if (!machine) {
          if (p.startsWith('/v1/')) return send(res, 403, { error: 'the dashboard is private: open it on your own network' });
          res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          return void res.end(PRIVATE_PAGE);
        }
      }
      // The phone's API: signed by the phone's own keys, so before the dashboard's files, sessions and CSRF check.
      if (p.startsWith(MOBILE_PREFIX)) {
        if (!devices) return send(res, 501, { error: 'the mobile API is not set up on this instance' });
        const client = await clientAddress(req, trustedProxy);
        return await mobileRoute(req, res, url, {
          auth, devices, tokens: sherlockTokens, store, agents, activity,
          instance: { uuid: () => settings?.uuid ?? '', name: () => settings?.name ?? dash.name, version: instance.version },
        }, { client, privateHere: onDash && !dash.public });
      }
      if (method === 'GET' && !p.startsWith('/v1/') && web.serve(p, res)) return;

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

      // GitHub reporting a push: no session or key, so before the CSRF check; the signature is the check.
      if (p === GITHUB_HOOK_PATH && method === 'POST') {
        if (!github) return send(res, 404, { error: 'not_found' });
        const body = await readRaw(req, 25 * 1024 * 1024);
        if (!github.verifyHook(body, header(req, 'x-hub-signature-256'))) return send(res, 401, { error: 'bad signature' });
        const event = header(req, 'x-github-event');
        if (event === 'ping') return send(res, 200, { pong: true });
        if (event !== 'push') return send(res, 202, { ignored: event ?? 'no event' });
        let payload: { ref?: string; repository?: { full_name?: string } };
        try {
          payload = JSON.parse(body.toString('utf8')) as typeof payload;
        } catch {
          return send(res, 400, { error: 'body must be JSON' });
        }
        const ref = payload.ref ?? '';
        const repo = payload.repository?.full_name ?? '';
        if (!ref.startsWith('refs/heads/') || !repo) return send(res, 202, { ignored: ref });
        return send(res, 202, { checking: await store.githubPushed(repo, ref.slice('refs/heads/'.length)) });
      }
      const caller = identify(req, auth, agents);
      if (caller === 'bad-key') return send(res, 401, { error: 'unauthorized' });
      if (method !== 'GET' && method !== 'HEAD' && caller?.kind !== 'key' && req.headers['x-tubd-csrf'] !== '1') {
        return send(res, 403, { error: 'missing x-tubd-csrf header' });
      }
      const client = await clientAddress(req, trustedProxy);
      const viaProxy = client !== (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
      if (caller) ctx.actor = caller.kind === 'key' ? 'agent' : 'owner';
      if (caller?.kind === 'key' && caller.agent) ctx.agent = caller.agent.name;

      // --- open routes -------------------------------------------------------
      if (p === '/v1/setup' && method === 'GET') {
        // Once set up, the sign-in page is titled with the instance's name (its address already shows it).
        return send(res, 200, { needed: auth.needsSetup, methods: auth.methods, shebang: !!shebang, ...(shebang?.embedOrigin ? { embed: shebang.embedOrigin } : {}), ...(auth.needsSetup || !settings ? {} : { name: settings.name }) });
      }
      if (p === '/v1/setup' && method === 'POST') {
        // The tunnel only exists once there is an owner, but never let the internet claim an instance.
        if (viaProxy) return send(res, 403, { error: 'create the owner from your own network' });
        const b = await readJson(req);
        const session = await auth.setup(str(b.username), str(b.password));
        ctx.actor = 'owner';
        setCookie(req, res, session, SESSION_DAYS * 86_400);
        return send(res, 200, { username: auth.username });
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
        if (mode === 'setup' && (!auth.needsSetup || viaProxy)) return embedded ? fail(409, 'this instance already has an owner') : backTo(res, '/', 'this instance already has an owner');
        if (mode === 'link' && caller?.kind !== 'owner') return fail(403, 'sign in first');
        try {
          const theme = embedded ? Object.fromEntries([...url.searchParams].filter(([k]) => (EMBED_TOKENS as readonly string[]).includes(k))) : undefined;
          const { url: to, browser } = await shebang.start(origin, mode, theme);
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
        try {
          if (url.searchParams.get('error')) {
            throw new TubError(400, url.searchParams.get('error_description') || (url.searchParams.get('error') === 'access_denied' ? 'you declined in sherlock' : url.searchParams.get('error')!));
          }
          const done = await shebang.finish(url.searchParams.get('code') ?? '', url.searchParams.get('state') ?? '', cookie(req, 'tubd_shebang'));
          mode = done.mode;
          const started = Date.now();
          if (mode === 'link') {
            await auth.linkShebang(done.who);
            await activity?.add({ actor: 'owner', summary: `Linked shebang account ${done.who.email ?? done.who.sub}`, ok: true, ms: Date.now() - started });
            return backTo(res, '/#/settings');
          }
          if (mode === 'setup' && viaProxy) throw new TubError(403, 'create the owner from your own network');
          const session = mode === 'setup' ? await auth.setupShebang(done.who) : await auth.loginShebang(client, done.who);
          if (mode === 'setup') await activity?.add({ actor: 'owner', summary: `Created the owner account (shebang: ${done.who.email ?? done.who.sub})`, ok: true, ms: Date.now() - started });
          res.setHeader('set-cookie', [shebangCookie(req, '', 0), sessionCookie(req, session, SESSION_DAYS * 86_400)]);
          return backTo(res, '/#/');
        } catch (err) {
          if (!(err instanceof TubError || err instanceof AuthError)) console.error(err);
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
        return send(res, 200, { username: auth.username });
      }
      if (p === '/v1/session' && method === 'POST') {
        const b = await readJson(req);
        const session = await auth.login(client, str(b.username), str(b.password));
        setCookie(req, res, session, SESSION_DAYS * 86_400);
        return send(res, 200, { username: auth.username });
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

      if (!caller) return send(res, 401, { error: 'unauthorized' });

      // --- agents or owner ---------------------------------------------------
      if (p === '/v1/session' && method === 'GET') {
        return send(
          res,
          200,
          caller.kind === 'owner'
            ? { kind: 'owner', username: auth.username, methods: auth.methods, shebangEmail: auth.shebangEmail }
            : { kind: 'key', ...(caller.agent ? { agent: { id: caller.agent.id, name: caller.agent.name } } : {}) },
        );
      }
      if (p === '/v1/activity' && method === 'GET') {
        return send(res, 200, activity?.since(Number(url.searchParams.get('after')) || 0) ?? []);
      }
      // Widgets and grid layouts: src/widgets.ts.
      if (widgets && (p === '/v1/widgets' || p.startsWith('/v1/layouts/') || /^\/v1\/tubs\/[^/]+\/widgets(\/[^/]+)?$/.test(p))) {
        const r = await widgets.route(method, p, () => readJson(req));
        if (r) return send(res, r.status, r.body);
      }
      if (p === '/v1/instance' && method === 'GET') {
        if (caller.kind === 'owner') {
          const origin = header(req, 'origin') ?? (req.headers.host ? `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}` : undefined);
          if (origin && !(onDash && !dash.public)) await settings?.sawOwnerAt(origin);
        }
        return send(res, 200, { ...instance, name: settings?.name ?? dash.name, named: settings?.named ?? false, dashboard: dash, onboarded: onboarding.done, services: store.servicesConsent(), ...(typeof store.meshStatus === 'function' ? { mesh: store.meshStatus() } : {}) });
      }
      const guide = /^\/v1\/guide(?:\/([a-z]+))?$/.exec(p);
      if (guide && method === 'GET') {
        const topic = guide[1];
        if (topic !== undefined && !isGuideTopic(topic)) return send(res, 404, { error: `no guide topic ${topic}; the topics are ${GUIDE_TOPICS.join(', ')}` });
        const base = dash.host && dash.state === 'reserved' ? `https://${dash.host}` : `${isHttps(req) ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
        res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return void res.end(agentGuide({ url: base, version: instance.version }, topic));
      }
      if (p === '/v1/agents/self' && method === 'DELETE') {
        if (caller.kind !== 'key' || !caller.agent || !agents) return send(res, 400, { error: 'only an agent signed in with the command line tool can sign itself out' });
        await agents.revoke(caller.agent.id);
        return send(res, 200, { revoked: caller.agent.id });
      }
      if (p === '/v1/auth-providers' && method === 'GET') return send(res, 200, await store.authProviders());
      if (p === '/v1/tubs' && method === 'GET') return send(res, 200, await store.list());
      if (p === '/v1/tunnel' && method === 'GET') return send(res, 200, await store.tunnelStatus());
      if (p === '/v1/services' && method === 'GET') {
        if (!services) return send(res, 501, { error: 'shebang services are not set up on this instance' });
        return send(res, 200, await services.status());
      }

      if (p === '/v1/icons' && method === 'GET') {
        const lib = deps.icons;
        return send(res, 200, { library: lib?.name ?? 'none', url: lib?.url, names: lib?.list() ?? [] });
      }
      const libIcon = /^\/v1\/icons\/([a-z0-9-]+)\.svg$/.exec(p);
      if (libIcon && method === 'GET') {
        if (!deps.icons?.has(libIcon[1]!)) return send(res, 404, { error: `no icon named ${libIcon[1]}` });
        const body = await deps.icons.read(libIcon[1]!);
        res.writeHead(200, { ...ICON_HEADERS, 'content-type': 'image/svg+xml', 'content-length': body.length, 'cache-control': 'private, max-age=86400' });
        return void res.end(body);
      }
      const by = caller.kind === 'key' ? 'agent' : 'owner';
      if (p === '/v1/snapshots/defaults' && method === 'GET') return send(res, 200, store.snapshotDefaults());
      if (p === '/v1/github' && method === 'GET') {
        if (!github) return send(res, 501, { error: 'this tubd was started without GitHub support' });
        return send(res, 200, github.status());
      }
      if (p === '/v1/github/repos' && method === 'GET') {
        if (!github) return send(res, 501, { error: 'this tubd was started without GitHub support' });
        return send(res, 200, await github.repos(url.searchParams.get('q') ?? ''));
      }
      if (p === '/v1/github/repos' && method === 'POST') {
        if (!github) return send(res, 501, { error: 'this tubd was started without GitHub support' });
        const b = await readJson(req);
        if (!str(b.name).trim()) return send(res, 400, { error: 'name is required: the new repository\'s name' });
        return send(res, 200, await github.createRepo(str(b.name).trim(), { private: b.private !== false, description: str(b.description) || undefined, org: str(b.org) || undefined }));
      }
      const branches = /^\/v1\/github\/repos\/([^/]+)\/([^/]+)\/branches$/.exec(p);
      if (branches && method === 'GET') {
        if (!github) return send(res, 501, { error: 'this tubd was started without GitHub support' });
        return send(res, 200, await github.branches(`${decodeURIComponent(branches[1]!)}/${decodeURIComponent(branches[2]!)}`));
      }
      const snap = /^\/v1\/tubs\/([^/]+)\/snapshots(?:\/([^/]+)(?:\/(restore|download))?)?$/.exec(p);
      if (snap) {
        const name = decodeURIComponent(snap[1]!);
        const id = snap[2] && decodeURIComponent(snap[2]);
        if (!id && method === 'GET') return send(res, 200, await store.snapshotList(name));
        if (!id && method === 'POST') return send(res, 200, await store.snapshot(name, { by, note: str((await readJson(req)).note) || undefined }));
        if (id === 'limits' && method === 'PUT') {
          const b = await readJson(req);
          const n = (v: unknown): number | null | undefined => (v === null ? null : typeof v === 'number' ? v : undefined);
          return send(res, 200, await store.setSnapshotLimits(name, { maxCount: n(b.maxCount), maxBytes: n(b.maxBytes), everyHours: n(b.everyHours) }));
        }
        if (id && snap[3] === 'restore' && method === 'POST') return send(res, 200, await store.restoreSnapshot(name, id, { code: (await readJson(req)).code === true, by }));
        if (id && snap[3] === 'download' && method === 'GET') {
          const { file, filename } = await store.snapshotFile(name, id);
          res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' });
          await pipeline(createReadStream(file), res);
          return;
        }
        if (id && !snap[3] && method === 'DELETE') return send(res, 200, (await store.deleteSnapshot(name, id), { deleted: id }));
        return send(res, 405, { error: 'method_not_allowed' });
      }
      const check = /^\/v1\/tubs\/([^/]+)\/source\/check$/.exec(p);
      if (check && method === 'POST') return send(res, 200, await store.checkSource(decodeURIComponent(check[1]!), { force: (await readJson(req)).force === true, by }));
      const pause = /^\/v1\/tubs\/([^/]+)\/addresses\/([^/]+)\/(pause|resume)$/.exec(p);
      if (pause && method === 'POST') {
        return send(res, 200, await store.pauseAddress(decodeURIComponent(pause[1]!), decodeURIComponent(pause[2]!), pause[3] === 'pause'));
      }
      // tubs mesh: a tub on the owner's private network, and the machines on it.
      const meshTub = /^\/v1\/tubs\/([^/]+)\/mesh$/.exec(p);
      if (meshTub && method === 'GET') return send(res, 200, await store.meshInfo(decodeURIComponent(meshTub[1]!)));
      if (meshTub && method === 'PUT') {
        const b = await readJson(req);
        if (typeof b.on !== 'boolean') return send(res, 400, { error: 'on must be true or false' });
        return send(res, 200, await store.setMesh(decodeURIComponent(meshTub[1]!), b.on));
      }
      if (p === '/v1/mesh' && method === 'GET') return send(res, 200, await store.meshList());
      const organize = /^\/v1\/tubs\/([^/]+)\/organize$/.exec(p);
      if (organize && method === 'PUT') {
        const b = await readJson(req);
        return send(res, 200, await store.organize(decodeURIComponent(organize[1]!), { tags: b.tags, group: b.group }));
      }
      if (p === '/v1/groups' && method === 'GET') return send(res, 200, await store.groups());
      const group = /^\/v1\/groups\/([^/]+)$/.exec(p);
      if (group && method === 'PUT') return send(res, 200, await store.renameGroup(decodeURIComponent(group[1]!), (await readJson(req)).name));
      if (group && method === 'DELETE') return send(res, 200, await store.ungroup(decodeURIComponent(group[1]!)));
      if (p === '/v1/core' && method === 'GET') return send(res, 200, await store.core());
      const coreLogs = /^\/v1\/core\/([^/]+)\/logs$/.exec(p);
      if (coreLogs && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        return void res.end(await store.coreLogs(decodeURIComponent(coreLogs[1]!), Number(url.searchParams.get('tail') ?? 300) || 300));
      }
      if (p === '/v1/mobile' && method === 'GET') return send(res, 200, await store.mobileStatus());
      if (p === '/v1/services/usage' && method === 'GET') return send(res, 200, await store.servicesUsage());
      const power = /^\/v1\/tubs\/([^/]+)\/power\/(pause|resume)$/.exec(p);
      if (power && method === 'POST') return send(res, 200, await store.power(decodeURIComponent(power[1]!), power[2] === 'pause' ? 'paused' : 'running'));
      const wait = /^\/v1\/tubs\/([^/]+)\/wait$/.exec(p);
      if (wait && method === 'GET') {
        const name = decodeURIComponent(wait[1]!);
        const secs = Number(url.searchParams.get('timeout') ?? 300) || 300;
        const waiting = store.waitHealthy(name, { timeoutMs: secs * 1000 });
        // A missing tub answers at once with its error; otherwise the headers go now and a space every 20 s keeps proxies (Cloudflare gives up after 100 s) waiting.
        const early = await Promise.race([waiting.then(() => 'done' as const, () => 'done' as const), new Promise<'later'>((r) => setTimeout(() => r('later'), 300))]);
        if (early === 'done') return send(res, 200, await waiting);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        const beat = setInterval(() => res.write(' '), 20_000);
        try {
          return void res.end(JSON.stringify(await waiting));
        } catch (err) {
          return void res.end(JSON.stringify({ state: 'failed', reason: (err as Error).message, services: [], ms: 0 }));
        } finally {
          clearInterval(beat);
        }
      }
      const disk = /^\/v1\/tubs\/([^/]+)\/disk$/.exec(p);
      if (disk && method === 'GET') return send(res, 200, await store.diskInfo(decodeURIComponent(disk[1]!)));
      if (disk && method === 'PUT') {
        const b = await readJson(req);
        return send(res, 200, await store.setDisk(decodeURIComponent(disk[1]!), { disk: b.disk, maxBytes: b.maxBytes }));
      }
      if (p === '/v1/disks' && method === 'GET') return send(res, 200, await store.machineDisks());
      const limits = /^\/v1\/tubs\/([^/]+)\/limits$/.exec(p);
      if (limits && method === 'GET') return send(res, 200, await store.limitsInfo(decodeURIComponent(limits[1]!)));
      if (limits && method === 'PUT') return send(res, 200, await store.setLimits(decodeURIComponent(limits[1]!), await readJson(req)));
      if (p === '/v1/stats' && method === 'GET') {
        if (url.searchParams.get('machine') === '1') return send(res, 200, await store.machineStats());
        return send(res, 200, await store.stats());
      }
      const tubStats = /^\/v1\/tubs\/([^/]+)\/stats$/.exec(p);
      if (tubStats && method === 'GET') return send(res, 200, await store.stats(decodeURIComponent(tubStats[1]!)));
      if (p === '/v1/images' && method === 'GET') return send(res, 200, await store.images());
      if (p === '/v1/images/prune' && method === 'POST') return send(res, 200, await store.pruneImages());
      const boot = /^\/v1\/tubs\/([^/]+)\/boot$/.exec(p);
      if (boot && method === 'GET') return send(res, 200, await store.bootLog(decodeURIComponent(boot[1]!), Number(url.searchParams.get('tail') ?? 2000) || 2000));
      const meshNode = /^\/v1\/mesh\/nodes\/([^/]+)$/.exec(p);
      if (meshNode && method === 'DELETE') {
        if (caller.kind !== 'owner') return send(res, 403, { error: 'only the signed-in owner can do this' });
        return send(res, 200, await store.meshRemove(decodeURIComponent(meshNode[1]!)));
      }
      const addr = /^\/v1\/tubs\/([^/]+)\/addresses(?:\/([^/]+))?$/.exec(p);
      if (addr && method === 'POST' && !addr[2]) {
        const b = await readJson(req);
        const label = str(b.label).trim().toLowerCase();
        if (!label) return send(res, 400, { error: 'label is required: the address is https://<label>.<domain>' });
        return send(res, 200, await store.addAddress(decodeURIComponent(addr[1]!), label, str(b.service) || undefined, str(b.domain) || undefined));
      }
      if (addr && method === 'DELETE' && addr[2]) return send(res, 200, await store.removeAddress(decodeURIComponent(addr[1]!), decodeURIComponent(addr[2])));
      if (p === '/v1/analytics' && method === 'GET') {
        if (!deps.analytics) return send(res, 501, { error: 'analytics are not set up on this instance' });
        return send(res, 200, await deps.analytics.settings());
      }
      const tubAnalytics = /^\/v1\/tubs\/([^/]+)\/analytics$/.exec(p);
      if (tubAnalytics && (method === 'GET' || method === 'PUT')) {
        if (!deps.analytics) return send(res, 501, { error: 'analytics are not set up on this instance' });
        const name = decodeURIComponent(tubAnalytics[1]!);
        if (method === 'GET') return send(res, 200, await deps.analytics.report(name, url.searchParams));
        const b = await readJson(req);
        if (typeof b.off !== 'boolean') return send(res, 400, { error: 'off must be true or false' });
        return send(res, 200, await deps.analytics.setTubOff(name, b.off));
      }
      const m = /^\/v1\/tubs\/([^/]+)(?:\/(start|stop|pause|resume|export|logs|domain|icon|external|files|file|history|revert|source|deployment))?$/.exec(p);
      if (m) return await tubRoute(req, res, url, method, m[1], m[2], store, downloads, by);
      const claim = /^\/v1\/tubs\/([^/]+)\/clerk-claim$/.exec(p);

      // --- owner only --------------------------------------------------------
      const ownerRoute =
        (p === '/v1/session' && method === 'DELETE') ||
        (p === '/v1/owner/password' && method === 'POST') ||
        (p === '/v1/owner/shebang/unlink' && method === 'POST') ||
        (p === '/v1/api-key' && method === 'GET') ||
        (p === '/v1/api-key/rotate' && method === 'POST') ||
        (p === '/v1/tunnel' && (method === 'PUT' || method === 'DELETE')) ||
        (p === '/v1/tunnel/relay' && (method === 'GET' || method === 'PUT')) ||
        (p === '/v1/instance/suggestion' && method === 'GET') ||
        ((p === '/v1/tunnel/connect' || p === '/v1/tunnel/connect/finish' || p === '/v1/tunnel/login') && method === 'POST') ||
        (p === '/v1/auth-providers' && method === 'PUT') ||
        (claim !== null && method === 'POST') ||
        (p === '/v1/onboarding' && method === 'POST') ||
        (p === '/v1/services/connect' && method === 'POST') ||
        (p === '/v1/services/consent' && method === 'PUT') ||
        (p === '/v1/services/access-code' && method === 'POST') ||
        (p === '/v1/services' && method === 'DELETE') ||
        (p === '/v1/analytics' && method === 'PUT') ||
        (p === '/v1/github/connect' && (method === 'POST' || method === 'DELETE')) ||
        (p === '/v1/github/token' && method === 'PUT') ||
        (p === '/v1/github' && method === 'DELETE') ||
        (p === '/v1/snapshots/defaults' && method === 'PUT') ||
        (p === '/v1/instance' && method === 'PUT') ||
        (/^\/v1\/core\/[^/]+\/restart$/.test(p) && method === 'POST') ||
        (/^\/v1\/tubs\/[^/]+\/terminal$/.test(p) && method === 'GET') ||
        (p === '/v1/agent-login/pending' && method === 'GET') ||
        ((p === '/v1/agent-login/approve' || p === '/v1/agent-login/deny') && method === 'POST') ||
        (p === '/v1/agents' && method === 'GET') ||
        (/^\/v1\/agents\/[a-f0-9]+$/.test(p) && method === 'DELETE') ||
        (p === '/v1/devices' && method === 'GET') ||
        (/^\/v1\/devices\/[a-f0-9]+$/.test(p) && method === 'DELETE');
      if (!ownerRoute) return send(res, 404, { error: 'not_found' });
      if (caller.kind !== 'owner') return send(res, 403, { error: 'only the signed-in owner can do this' });

      if (p === '/v1/session') {
        await auth.logout(caller.session);
        setCookie(req, res, '', 0);
        return send(res, 200, { signedOut: true });
      }
      if (p === '/v1/owner/password') {
        const b = await readJson(req);
        await auth.changePassword(str(b.current), str(b.next), caller.session);
        return send(res, 200, { changed: true });
      }
      if (p === '/v1/api-key') return send(res, 200, { key: auth.apiKey });
      // Who collects decides where visitors' data goes, so only the owner changes it.
      if (p === '/v1/analytics') {
        if (!deps.analytics) return send(res, 501, { error: 'analytics are not set up on this instance' });
        return send(res, 200, await deps.analytics.setMode((await readJson(req)).mode));
      }
      if (p === '/v1/owner/shebang/unlink') return send(res, 200, (await auth.unlinkShebang(), { methods: auth.methods }));
      if (p === '/v1/tunnel' && method === 'PUT') {
        const b = await readJson(req);
        return send(res, 200, await store.enableTunnel(str(b.domain), str(b.token) || undefined));
      }
      if (p === '/v1/instance/suggestion') return send(res, 200, { name: suggestName() });
      if (p === '/v1/tunnel/relay' && method === 'GET') return send(res, 200, await store.relayCheck());
      if (p === '/v1/tunnel/relay') return send(res, 200, await store.enableRelay());
      if (p === '/v1/tunnel/login') return send(res, 200, await store.tunnelLogin());
      if (p === '/v1/tunnel/connect') return send(res, 200, store.tunnelConnect(str((await readJson(req)).returnTo)));
      if (p === '/v1/tunnel/connect/finish') {
        const b = await readJson(req);
        return send(res, 200, await store.tunnelConnectFinish(str(b.code), str(b.state)));
      }
      if (claim) return send(res, 200, await store.clerkClaim(claim[1]));
      if (p === '/v1/tunnel') return send(res, 200, await store.disableTunnel(url.searchParams.get('domain') || undefined));
      if (p === '/v1/auth-providers') {
        const b = await readJson(req);
        return send(res, 200, await store.updateAuthProviders({
          default: typeof b.default === 'string' ? b.default : undefined,
          enabled: Array.isArray(b.enabled) ? b.enabled.filter((x): x is string => typeof x === 'string') : undefined,
          clerk: isObj(b.clerk)
            ? { publishableKey: str(b.clerk.publishableKey), secretKey: str(b.clerk.secretKey), shared: typeof b.clerk.shared === 'boolean' ? b.clerk.shared : undefined }
            : undefined,
        }));
      }
      if (p === '/v1/onboarding') return send(res, 200, (await onboarding.finish(), { onboarded: true }));
      if (p === '/v1/instance') {
        const b = await readJson(req);
        if (b.dashboardPublic !== undefined && typeof b.dashboardPublic !== 'boolean') return send(res, 400, { error: 'dashboardPublic must be true or false' });
        if (b.mobileConnect !== undefined && typeof b.mobileConnect !== 'boolean') return send(res, 400, { error: 'mobileConnect must be true or false' });
        if (typeof b.mobileConnect === 'boolean') return send(res, 200, await store.setMobileConnect(b.mobileConnect));
        if (b.mesh !== undefined && typeof b.mesh !== 'boolean') return send(res, 400, { error: 'mesh must be true or false' });
        if (typeof b.mesh === 'boolean') return send(res, 200, await store.setInstanceMesh(b.mesh));
        if (b.disks !== undefined && typeof b.disks !== 'boolean') return send(res, 400, { error: 'disks must be true or false' });
        if (typeof b.disks === 'boolean') return send(res, 200, await store.setMachineDisks(b.disks));
        let out = store.dashboardAddress();
        if (typeof b.name === 'string') out = await store.renameInstance(b.name);
        if (typeof b.dashboardPublic === 'boolean') out = await store.setDashboardPublic(b.dashboardPublic);
        return send(res, 200, out);
      }
      const termCheck = /^\/v1\/tubs\/([^/]+)\/terminal$/.exec(p);
      if (termCheck) return send(res, 200, await store.terminalCheck(decodeURIComponent(termCheck[1]!), url.searchParams.get('service') ?? ''));
      const coreRestart = /^\/v1\/core\/([^/]+)\/restart$/.exec(p);
      if (coreRestart) return send(res, 200, await store.coreRestart(decodeURIComponent(coreRestart[1]!)));
      if (p === '/v1/devices' || p.startsWith('/v1/devices/')) {
        if (!devices) return send(res, 501, { error: 'the mobile API is not set up on this instance' });
        if (method === 'GET') return send(res, 200, devices.list());
        return send(res, 200, await devices.revoke(p.slice('/v1/devices/'.length)));
      }
      if (p.startsWith('/v1/agent-login/') || p.startsWith('/v1/agents')) {
        if (!agents) return send(res, 501, { error: 'agent sign-in is not set up on this instance' });
        if (p === '/v1/agent-login/pending') return send(res, 200, agents.pending());
        if (p === '/v1/agents') return send(res, 200, agents.list());
        if (method === 'DELETE') return send(res, 200, await agents.revoke(p.slice('/v1/agents/'.length)));
        const b = await readJson(req);
        if (!str(b.code)) return send(res, 400, { error: 'code is required: the code the agent shows' });
        if (p === '/v1/agent-login/deny') return send(res, 200, (agents.deny(str(b.code)), { denied: true }));
        return send(res, 200, await agents.approve(str(b.code), str(b.name) || undefined));
      }
      if (p === '/v1/snapshots/defaults') {
        const b = await readJson(req);
        const n = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
        return send(res, 200, await store.setSnapshotDefaults({ maxCount: n(b.maxCount), maxBytes: n(b.maxBytes), everyHours: n(b.everyHours) }));
      }
      if (p.startsWith('/v1/github')) {
        if (!github) return send(res, 501, { error: 'this tubd was started without GitHub support' });
        if (p === '/v1/github/connect' && method === 'POST') return send(res, 200, await github.startDevice());
        if (p === '/v1/github/connect') return send(res, 200, (github.cancel(), github.status()));
        if (p === '/v1/github/token') return send(res, 200, await github.useToken(str((await readJson(req)).token)));
        return send(res, 200, await github.disconnect());
      }
      if (p === '/v1/services/consent') {
        const b = await readJson(req);
        if (typeof b.agreed !== 'boolean') return send(res, 400, { error: 'agreed must be true or false' });
        return send(res, 200, await store.setServicesConsent(b.agreed));
      }
      if (p === '/v1/services/access-code') {
        if (!services) return send(res, 501, { error: 'shebang services are not set up on this instance' });
        if (!store.servicesConsent().agreed) return send(res, 409, { error: 'agree to Shebang services first (Settings > Shebang services)' });
        const code = str((await readJson(req)).code).trim();
        if (!code || code.length > 64) return send(res, 400, { error: 'enter the access code you were given' });
        return send(res, 200, await services.redeem(code));
      }
      if (p.startsWith('/v1/services')) {
        if (!services) return send(res, 501, { error: 'shebang services are not set up on this instance' });
        if (method === 'POST' && !store.servicesConsent().agreed) return send(res, 409, { error: 'agree to Shebang services first (Settings > Shebang services)' });
        if (method === 'DELETE') {
          const relay = typeof store.tunnelStatus === 'function' ? (await store.tunnelStatus()).relay : undefined;
          if (relay?.connected) return send(res, 409, { error: `${relay.domain} runs through Shebang services: disconnect it in Web addresses first` });
          if (relay?.mobile) return send(res, 409, { error: 'Mobile connect runs through Shebang services: switch it off in Web addresses first' });
          return send(res, 200, (await services.disconnect(), { connected: false }));
        }
        const body = await readJson(req);
        const origin = str(body.origin);
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {
          // checked below
        }
        if (!host || host !== req.headers.host) return send(res, 400, { error: 'origin must be the dashboard address this request came to' });
        if (!shebangOriginAllowed(origin)) {
          return send(res, 400, { error: `connecting needs the dashboard on https or http://localhost; ${origin} is neither. Use the Tailscale https address or the public address.` });
        }
        const { url: to, browser } = services.start(origin, str(body.back) || undefined);
        res.setHeader('set-cookie', servicesCookie(req, browser, 600));
        return send(res, 200, { url: to });
      }
      return send(res, 200, { key: await auth.rotateKey() });
    } catch (err) {
      if (res.headersSent) return void res.destroy(err as Error);
      ctx.error = (err as Error).message;
      if (err instanceof TubError) return send(res, err.status, { error: err.message, issues: err.issues });
      if (err instanceof AuthError) {
        if (err.retryAfter) res.setHeader('retry-after', String(err.retryAfter));
        return send(res, err.status, { error: err.message });
      }
      if (err instanceof PassphraseError) return send(res, 400, { error: err.message });
      if (err instanceof CloudflareError) return send(res, 502, { error: err.message });
      if (err instanceof GitHubError) return send(res, err.status, { error: err.message });
      console.error(err);
      return send(res, 500, { error: (err as Error).message });
    }
}

type Ctx = { actor?: 'owner' | 'agent'; agent?: string; error?: string };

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

async function tubRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  name: string,
  action: string | undefined,
  store: Store,
  downloads: Downloads,
  by: string,
): Promise<void> {
  if (!action && method === 'GET') return send(res, 200, await store.get(name));
  if (action === 'deployment' && method === 'GET') return send(res, 200, await store.deployment(name));
  if (action === 'history' && method === 'GET') return send(res, 200, await store.versions(name, Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 500)));
  if (action === 'revert' && method === 'POST') {
    const b = await readJson(req);
    if (!str(b.version)) return send(res, 400, { error: 'version is required: a commit id from GET /v1/tubs/<name>/history' });
    return send(res, 200, await store.revert(name, str(b.version), by));
  }
  if (action === 'source' && method === 'PUT') {
    const b = await readJson(req);
    if (!str(b.repo)) return send(res, 400, { error: 'repo is required: owner/name on GitHub' });
    return send(res, 200, await store.setSource(name, { repo: str(b.repo).trim(), branch: str(b.branch) || undefined, dir: str(b.dir), publish: b.publish === true }, by));
  }
  if (action === 'source' && method === 'DELETE') return send(res, 200, await store.clearSource(name));
  if (!action && method === 'PUT') {
    const dir = await tempDir('tubd-upload-');
    try {
      const zip = path.join(dir, 'upload.zip');
      await receive(req, zip);
      return send(res, 200, await store.deploy(name, zip, header(req, 'x-tub-passphrase'), by));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  if (!action && method === 'DELETE') {
    if (url.searchParams.get('confirm') !== name) {
      return send(res, 400, { error: 'confirm_required', message: `add ?confirm=${name} to delete this tub and all its data` });
    }
    await store.remove(name);
    return send(res, 200, { removed: name });
  }
  if (action === 'domain' && method === 'PUT') {
    const b = await readJson(req);
    return send(res, 200, await store.setDomain(name, str(b.label) || undefined, str(b.domain) || undefined));
  }
  if (action === 'domain' && method === 'DELETE') return send(res, 200, await store.clearDomain(name));
  if (action === 'icon' && method === 'GET') {
    const { file, type } = await store.iconFile(name);
    const body = await readFile(file);
    res.writeHead(200, { ...ICON_HEADERS, 'content-type': type, 'content-length': body.length, 'cache-control': 'private, max-age=31536000, immutable' });
    return void res.end(body);
  }
  if (action === 'icon' && method === 'PUT') {
    const type = (header(req, 'content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type.startsWith('image/')) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > ICON_MAX_BYTES) throw new TubError(413, `an icon image can be at most ${ICON_MAX_BYTES / 1024} KB`);
        chunks.push(chunk as Buffer);
      }
      return send(res, 200, await store.setLook(name, { image: { data: Buffer.concat(chunks), type } }, by));
    }
    const b = await readJson(req);
    const pick = (v: unknown): string | null | undefined => (v === null || v === '' ? null : typeof v === 'string' ? v.trim() : undefined);
    return send(res, 200, await store.setLook(name, { icon: pick(b.icon), color: pick(b.color) }, by));
  }
  if (action === 'icon' && method === 'DELETE') return send(res, 200, await store.setLook(name, { icon: null, color: null }, by));
  if (action === 'external' && method === 'POST') {
    const b = await readJson(req);
    if (!str(b.url).trim()) return send(res, 400, { error: 'url is required: where people reach the service, such as https://notes.example.com' });
    return send(res, 200, await store.setExternal(name, { url: str(b.url).trim(), via: str(b.via) || undefined, service: str(b.service) || undefined }));
  }
  if (action === 'external' && method === 'DELETE') {
    const which = url.searchParams.get('url') ?? '';
    if (!which) return send(res, 400, { error: 'add ?url= with the external address to forget' });
    return send(res, 200, await store.clearExternal(name, which));
  }
  if (action === 'files' && method === 'GET') return send(res, 200, await store.files(name, url.searchParams.get('path') ?? ''));
  if (action === 'file' && method === 'GET') return send(res, 200, await store.file(name, url.searchParams.get('path') ?? ''));
  if (action === 'file' && method === 'PUT') {
    const b = await readJson(req, FILE_MAX_BYTES * 2 + 4096);
    if (typeof b.text !== 'string') return send(res, 400, { error: 'text is required: the file\'s new contents' });
    return send(res, 200, await store.saveFile(name, url.searchParams.get('path') ?? '', b.text, str(b.mtime) || undefined, by));
  }
  if ((action === 'pause' || action === 'resume') && method === 'POST') return send(res, 200, await store.pauseTub(name, action === 'pause'));
  if (action === 'start' && method === 'POST') return send(res, 200, (await store.start(name), { started: name }));
  if (action === 'stop' && method === 'POST') return send(res, 200, (await store.stop(name), { stopped: name }));
  if (action === 'logs' && method === 'GET' && url.searchParams.get('follow') === '1') {
    const tail = Math.min(Number(url.searchParams.get('tail') ?? 50) || 50, 5000);
    const f = await store.followLogs(name, url.searchParams.get('service') || undefined, tail);
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-accel-buffering': 'no' });
    res.on('close', f.stop);
    f.stream.on('data', (d: Buffer) => res.write(d));
    f.stream.on('end', () => res.end());
    return;
  }
  if (action === 'logs' && method === 'GET') {
    const tail = Math.min(Number(url.searchParams.get('tail') ?? 200) || 200, 5000);
    const text = await store.logs(name, url.searchParams.get('service') || undefined, tail);
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return void res.end(text);
  }
  if (action === 'export' && method === 'POST') {
    const b = await readJson(req);
    if (b.kind !== undefined && b.kind !== 'full' && b.kind !== 'template') return send(res, 400, { error: 'kind is full (code, data and secrets) or template (the code only)' });
    const template = b.kind === 'template';
    const file = await store.export(name, { offline: b.offline === true, passphrase: str(b.passphrase) || undefined, template });
    const filename = template ? `${name}-template.tub.zip` : `${name}.tub.zip`;
    if (b.download === true) {
      return send(res, 200, { url: `/v1/downloads/${downloads.add(file, filename)}`, filename });
    }
    try {
      res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${filename}"` });
      await pipeline(createReadStream(file), res);
    } finally {
      await rm(file, { force: true });
    }
    return;
  }
  return send(res, 405, { error: 'method_not_allowed' });
}

/** The caller, `undefined` if anonymous, or 'bad-key' for a wrong bearer token. */
function identify(req: IncomingMessage, auth: Auth, agents?: Pick<AgentKeys, 'check'>): Caller | 'bad-key' | undefined {
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (bearer) {
    if (auth.checkKey(bearer[1]!)) return { kind: 'key' };
    const agent = agents?.check(bearer[1]!);
    return agent ? { kind: 'key', agent } : 'bad-key';
  }
  const session = cookie(req, COOKIE);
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
  const parts = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function isHttps(req: IncomingMessage): boolean {
  return req.headers['x-forwarded-proto'] === 'https' || 'encrypted' in req.socket;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v || undefined;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body) + '\n');
}

async function receive(req: IncomingMessage, file: string): Promise<void> {
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_UPLOAD) req.destroy(new TubError(413, 'upload too large'));
  });
  await pipeline(req, createWriteStream(file));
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

/** For images tubs or the library supply: never run as a page, even an SVG opened on its own. */
const ICON_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'x-content-type-options': 'nosniff',
};
