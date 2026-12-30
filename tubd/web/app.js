// @ts-check
// shebang tubs dashboard. Plain browser JavaScript, no build step; typechecked
// with `npx tsc -p web`. All text from the API goes in through textContent
// (the h() helper), never innerHTML.

import { endpointPicker, rackColor, vlanInk } from './mesh/vlan.js';
import { area as dotArea, color, colors, cores as coreSquares, days as dotDays, dissolve, Dots, play, ring, ripples, still, tank, TANK } from './dots.js';
import { blend, ease, lineOf, read, within, zoom } from './zoom.js';
import { nightfall } from './night.js';
import { crossing, picture } from './pictures.js';
import { hoursDial, localMinutes, timeOfDay } from './dial.js';
import { worldPicture } from './world.js';
import { cronWords } from './cron.js';
import { calmScene, channelScene, setupScene, starScene } from './scene.js';
import { drawSea } from './tide.js';
import { pressure, pressureBands } from './pressure.js';
import { aquarium } from './aquarium.js';
import { desktopTools } from './desktop-tools.js';
import { serviceTerms, termsUpdates, termsVersion } from './services-terms.js';
import { machineList } from './machines.js';
import { fleetMap } from './fleet-map.js';
import { openers, stops, tunnelMap, wayOut, whatChanges } from './tunnel-map.js';
import { machineMenu } from './nearby.js';
import { FULL, LIGHT } from './logos.js';
import { paleColor, tubColor } from './tub-look.js';
import { RULE_NAMES } from './rule-names.js';
import { drawGraph, longAgo, placeRows } from './deploy-graph.js';
import { dustbin } from './bin.js';
import { summoner } from './summon.js';

/**
 * @typedef {{ service: string, state: string, health: string, exitCode: number }} Service
 * @typedef {{ name: string, site?: { assets?: string, entry?: string, kv?: boolean }, port?: number, url?: string, domain?: string, leaderUrl?: string, publicUrl?: string, publics?: { service: string, port: number, hostPort?: number, url?: string, addresses: string[] }[], paused?: string[], gate?: { user: string, since: string }, maintenance?: { message?: string, since: string }, external?: { url: string, via?: string, service: string }[], icon?: string, iconUrl?: string, color?: string, app?: string, authProvider?: string, authClaimable?: boolean, createdAt: string, services: Service[], activity?: string, version?: string, source?: TubSource, mesh?: string, meshWanted?: boolean, meshOff?: boolean, tags?: string[], group?: string, project?: string, limits?: TubLimits, disk?: 'btrfs' | 'sparse', setup?: { hold: boolean, update?: boolean, later?: boolean, failed?: string } }} Tub
 * @typedef {{ kind: 'btrfs' | 'sparse' | 'folder', reason?: string, on: boolean }} MachineDisks
 * @typedef {{ kind: 'btrfs' | 'sparse' | 'folder', usedBytes: number | null, allocatedBytes?: number, sizeBytes?: number, maxBytes?: number, mounted?: boolean, machine: MachineDisks }} DiskInfo
 * @typedef {{ t: string, visitors: number, pageviews: number }} AnalyticsPoint
 * @typedef {{ range: string, totals: { requests: number, views: number, visitors: number, bots: number, bytesIn: number, bytesOut: number, s2xx: number, s3xx: number, s4xx: number, s5xx: number, errorRate: number | null, p50: number | null, p95: number | null, p99: number | null }, previous: { requests: number, views: number, visitors: number }, series: { t: string, requests: number, views: number, visitors: number, errors: number, bytesOut: number }[], paths: { path: string, requests: number, views: number, errors: number, bytesOut: number, avgMs: number }[], pages: { path: string, pageviews: number }[], statuses: { status: string, requests: number }[], bots: { name: string, requests: number, ai: boolean }[], referrers: { source: string, visitors: number }[], countries: { country: string, visitors: number }[], devices: { name: string, visitors: number }[], browsers: { name: string, visitors: number }[], systems: { name: string, visitors: number }[], live: { requests: number, visitors: number } }} TrafficReport
 * @typedef {{ tub: string, mode: 'local' | 'off', trafficOn?: boolean, basis?: 'tag' | 'traffic' | null, traffic?: TrafficReport | null, off: boolean, hostnames: string[], tag: string, source: 'local' | null, range: string, totals: { visitors: number, pageviews: number, events: number, viewsPerVisitor: number | null }, previous: { visitors: number, pageviews: number }, series: AnalyticsPoint[], pages: { path: string, pageviews: number, visitors: number }[], referrers: { source: string, visitors: number }[], countries: { country: string, visitors: number }[], devices: { name: string, visitors: number }[], browsers: { name: string, visitors: number }[], systems: { name: string, visitors: number }[], events: { name: string, count: number, visitors: number, props: { key: string, values: { value: string, count: number }[] }[] }[], live?: { visitors: number, pages: { path: string, visitors: number }[] } }} AnalyticsReport
 * @typedef {{ mode: 'off' | 'fair' | 'capped', priority?: 'low' | 'normal' | 'high', cpus?: number, memory?: number, memoryHigh?: number, memoryLow?: number, pids?: number }} TubLimits
 * @typedef {{ cpuPercent: number, memoryBytes: number, pids?: number, memoryHighEvents?: number, memoryMaxEvents?: number, oomKills?: number, cpuThrottled?: number }} LimitUsage
 * @typedef {TubLimits & { supported: boolean, reason?: string, inSlice: boolean, machine: { cpus: number, memoryBytes: number }, usage?: LimitUsage, restarted?: boolean }} LimitsInfo
 * @typedef {{ id: 'sherlock' | 'clerk' | 'custom', enabled: boolean, blocked?: boolean, detail?: string, shared?: boolean, env: string[], guide: string }} Provider
 * @typedef {{ default: string, providers: Provider[], usedBy: Record<string, string[] | undefined> }} Providers
 * @typedef {{ connected: boolean, url: string, email?: string, avatar?: string, sameAccount?: boolean, tier?: string, access?: 'public' | 'beta', services: { id: 'mqtt' | 'turn' | 'email', env: string[], guide: string }[], appEnv: string[] }} ShebangServicesStatus
 * @typedef {{ domain: string, kind: 'direct' | 'npm' | 'caddy' | 'traefik', reach: 'network' | 'host', host?: string, container?: string, email?: string, url?: string, user?: string, password?: true, ssl?: boolean, server?: string, entryPoint?: string, certResolver?: string, manual?: boolean, appliedAt?: string, error?: string, connector?: string }} Proxy
 * @typedef {{ enabled: boolean, connect: boolean, sharedProxy?:{name:string,domain:string,avatar?:string,labels:string[],max:number}, proxies?: Proxy[], via?: 'login' | 'sign-in' | 'token', login?: { state: 'waiting' | 'setting-up' | 'failed', url?: string, error?: string }, zones?: string[], domain?: string, tunnelName?: string, status?: string, connections?: number, edges?: { colo: string, since?: string }[], connector?: string, error?: string, tunnels?: TunnelOne[], dashboard?: string, dashboardAddress?: DashAddr, relay?: Relay, through?: import('./tunnel-map.js').Through }} Tunnel
 * @typedef {{ domain: string, name: string, connected: boolean, agreed: boolean, account: boolean, beta?: boolean, mobile?: boolean }} Relay
 * @typedef {{ name: string, host?: string, also?: string, public: boolean, state: 'reserved' | 'taken' | 'waiting' | 'unavailable', error?: string }} DashAddr
 * @typedef {{ groups: string[], secrets: boolean }} Grant
 * @typedef {{ id: string, name: string, prefix: string, createdAt: string, lastUsedAt?: string, tools?: Record<string, string>, grant?: Grant, asked?: Grant & { why?: string, at: string } }} AgentKey
 * @typedef {{ mode: 'full' | 'scoped', chosen: boolean, groups: { id: string, words: string }[], defaultGrant: Grant }} Access
 * @typedef {{ userCode: string, name: string, url: string, createdAt: string, expiresAt: string }} PendingLogin
 * @typedef {{ domain: string, via: 'login' | 'sign-in' | 'token' | 'relay', tunnelName: string, status?: string, connections?: number, edges?: { colo: string, since?: string }[], connector?: string, error?: string, paused?: boolean }} TunnelOne
 * @typedef {{ level: string, service?: string, message: string }} Issue
 * @typedef {{ running: boolean, done: number, total: number, current?: string, errors: Record<string, string>, error?: string }} MeshSync
 * @typedef {{ icon?: string, iconUrl?: string, color?: string, app?: string }} IconLook
 * @typedef {{ leaderAvailable?: boolean, canManageFleet?: boolean, role?: string, connectAvailable?: boolean, profile?: IconLook, uptimeSeconds?: number, version: string, hostAddress: string, portRange: [number, number], onboarded: boolean, name?: string, named?: boolean, dashboard?: DashAddr, services?: { agreed?: boolean, at?: string, disabled?: string[], terms?: string, outdated?: boolean }, mesh?: { on: boolean, configured?:boolean, sync: MeshSync }, cli?: string | null, networks?: { range: string, total: number, used: number, free: number } }} Instance
 * @typedef {{ id: string, kind: 'tubd' | 'cloudflared' | 'frpc' | 'mesh' | 'other', label: string, image: string, state: string, status: string, createdAt?: string }} CoreContainer
 * @typedef {{ id: string, label: string, used?: number, limit?: number | null, note?: string, local?: boolean }} UsageItem
 * @typedef {{ tier?: string, unlimited: boolean, items: UsageItem[], source: 'services' | 'tubd' }} ServicesUsage
 * @typedef {{ id: number, at: string, actor: 'owner' | 'agent' | 'github' | 'tubd', agent?: string, summary: string, tub?: string, feature?: string, ok: boolean, error?: string, ms: number }} Receipt
 * @typedef {{ password: boolean, sherlock: boolean, desktop?: boolean }} Methods
 * @typedef {{ sha: string, short: string, at: string, message: string, by?: string, files: string[], moreFiles?: number, github?: string }} Version
 * @typedef {{ id: string, at: string, reason: string, by?: string, bytes: number, code?: string, note?: string, offsite?: string }} Snapshot
 * @typedef {{ maxCount: number, maxBytes: number, everyHours: number }} Limits
 * @typedef {{ snapshots: Snapshot[], limits: Limits & { own: string[] }, bytes: number, hasData: boolean }} SnapshotList
 * @typedef {{ repo: string, url: string, branch: string, dir: string, sha?: string, checkedAt?: string, error?: string, failed?: { sha: string, error: string, at: string }, htmlUrl: string, webhook: boolean, build?: { pack?: string, port?: number, root?: string, buildCmd?: string, startCmd?: string, dockerfile?: string }, onFailure?: 'keep' | 'revert', autoDeploy?: boolean, pending?: { sha: string, at: string }, skipped?: { sha: string, why: string, at: string } }} TubSource
 * @typedef {{ connected: boolean, login?: string, avatar?: string, via?: 'device' | 'token', at?: string, refused?: boolean, device: boolean, pending?: { userCode: string, verificationUri: string, expiresAt: string }, error?: string }} GitHubStatus
 * @typedef {{ fullName: string, private: boolean, defaultBranch: string, htmlUrl: string, pushedAt?: string, empty?: boolean }} Repo
 */

const TUB_NAME = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
/** @type {Record<string, string>} */
const PROVIDER_NAMES = { sherlock: 'shebang account', clerk: 'Clerk', custom: 'Custom (built into the app)' };
const POLL_MS = 5000;

// ---- API --------------------------------------------------------------------

class ApiError extends Error {
  /** @param {number} status @param {string} message @param {Issue[]} [issues] */
  constructor(status, message, issues) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

/** The machine runs a Tubs from before there was such a thing. */
class OlderTubs extends ApiError {
  /** @param {number} status */
  constructor(status) { super(status, 'Update Tubs on this machine to use this feature.'); }
}
/** Something else to go on with where the machine's Tubs is too old to answer. @template T @param {T} instead */
const ifOlder = (instead) => (/** @type {unknown} */ err) => { if (err instanceof OlderTubs) return instead; throw err; };

/** A request nothing answered: the network, or tubd itself, was gone. */
class Unreached extends Error {
  /** @param {string} method */
  constructor(method) {
    super(method === 'GET' ? 'Can’t reach this instance. Check your connection, then try again.' : 'No response from this instance. Check whether your change went through before trying again.');
  }
}

/** Counts the pages opened, so what an earlier page asked for can't draw over this one. */
let visit = 0;
/** While nothing answers: settles once tubd does. @type {Promise<void> | undefined} */
let away;

/** Whether tubd answered, rather than a proxy in front of it that could not reach it. @param {Response} res */
const fromTubd = (res) => !([502, 503, 504, 521, 522, 523, 524, 530].includes(res.status) && !res.headers.get('content-type')?.includes('json'));

/** Whether the middle of it can be seen now: not scrolled away, or under something else. @param {Element} el */
const uncovered = (el) => {
  const { left, top, width, height } = el.getBoundingClientRect();
  return width > 0 && el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};

/** Knocks until tubd answers. A moment's gap passes unsaid; a longer one shows. */
async function comeBack() {
  const bar = h('div', { class: 'away-bar', popover: 'manual' }, pending('Reconnecting'));
  const since = Date.now();
  const say = window.setInterval(() => {
    // Restarts the owner started cut the connection, and their row says what goes on: once is enough, while that is in
    // view. None of them takes this long without an answer: then tubd itself is gone.
    if (Date.now() - since < 120_000 && [...document.querySelectorAll('.restarts .pending')].some(uncovered)) return bar.remove();
    if (bar.isConnected) return;
    document.body.append(bar);
    bar.showPopover();
  }, 800);
  for (let wait = 250; ; wait = Math.min(wait * 2, 3000)) {
    await new Promise((next) => {
      const timer = window.setTimeout(next, wait);
      window.addEventListener('online', () => (clearTimeout(timer), next(undefined)), { once: true });
    });
    const res = await fetch('/v1/session', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000) }).catch(() => undefined);
    if (res && fromTubd(res)) break;
  }
  clearInterval(say);
  bar.remove();
  away = undefined;
}

/** The button pressed last (a click, or Enter or Space on it), for api() to show working. */
/** @type {{ el: HTMLButtonElement | null, at: number }} */
const pressed = { el: null, at: 0 };
document.addEventListener(
  'click',
  (e) => {
    const b = e.target instanceof Element ? e.target.closest('button') : null;
    if (b) Object.assign(pressed, { el: b, at: performance.now() });
  },
  true,
);

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @returns {Promise<any>}
 */
async function api(method, path, body) {
  /** @type {Record<string, string>} */
  const headers = { 'x-tubd-csrf': '1' };
  const raw = body instanceof Blob;
  if (body !== undefined) headers['content-type'] = raw ? body.type : 'application/json';
  // Every change prints a receipt, and the button that asked for it shows it is working.
  const domain = method === 'DELETE' && path.startsWith('/v1/tunnel?') ? new URLSearchParams(path.split('?')[1]).get('domain') : null;
  const meshTub = method === 'PUT' ? /^\/v1\/tubs\/([^/]+)\/mesh$/.exec(path)?.[1] : undefined;
  const meshWhat = meshTub && body && typeof body === 'object' && 'on' in body ? `${body.on ? 'Put' : 'Take'} ${decodeURIComponent(meshTub)} ${body.on ? 'on' : 'off'} the mesh` : undefined;
  const what = method === 'GET' ? undefined : domain ? `Disconnect ${domain}` : meshWhat ?? describe(method, path.split('?')[0]);
  const slip = what ? printSlip(what) : undefined;
  // The button just pressed, else the focused one for a change. Safari doesn't
  // focus a button on click, so focus alone would spin a dialog's Cancel.
  const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined;
  const trigger = pressed.el?.isConnected && performance.now() - pressed.at < 1500 ? pressed.el : method === 'GET' ? undefined : focused;
  trigger?.setAttribute('aria-busy', 'true');
  const send = async () => {
    try {
      const res = await fetch(path, {
        method,
        headers,
        credentials: 'same-origin',
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
      if (method === 'GET' && !fromTubd(res)) throw new Unreached(method);
      const type = res.headers.get('content-type') ?? '';
      return { res, data: type.includes('json') ? await res.json() : await res.text() };
    } catch (err) {
      throw err instanceof TypeError ? new Unreached(method) : err;
    }
  };
  const from = visit;
  try {
    /** @type {Awaited<ReturnType<typeof send>> | undefined} */
    let got;
    // Reading again is safe, so a read waits for the connection and goes on. A change may have
    // gone through before the answer was lost: that one is the owner's to try again.
    for (let tries = 1; !got; tries++) {
      try {
        got = await send();
      } catch (err) {
        if (method !== 'GET' || !(err instanceof Unreached) || tries > 3) throw err;
        await (away ??= comeBack());
        // The page that asked is gone, and so is what it would have done with the answer.
        if (from && from !== visit) {
          trigger?.removeAttribute('aria-busy');
          return await new Promise(() => undefined);
        }
      }
    }
    const { res, data } = got;
    if (!res.ok) {
      if (res.status === 401 && path !== '/v1/session') {
        slip?.remove();
        return void showSignIn();
      }
      // The dashboard can be newer than the machine it shows: Tubs Desktop and dash.tubs.dev bring their own.
      // tubd answers these two, and nothing else, for a path or method it doesn't have.
      if (!data?.message && (data?.error === 'not_found' || data?.error === 'method_not_allowed')) throw new OlderTubs(res.status);
      throw new ApiError(res.status, (data && (data.message || data.error)) || `request failed (${res.status})`, data?.issues);
    }
    slip?.done(true);
    return data;
  } catch (err) {
    slip?.done(false, err instanceof Error ? err.message : String(err));
    throw err;
  } finally {
    trigger?.removeAttribute('aria-busy');
  }
}

/**
 * Words for a change, as tubd's receipts word it. Undefined for requests not
 * worth a slip (signing in, finishing a step the page reports itself).
 * @param {string} method @param {string} path
 * @returns {string | undefined}
 */
function describe(method, path) {
  if (document.body.classList.contains('onboarding') &&
      (path === '/v1/instance/icon' || (method === 'PUT' && path === '/v1/tunnel'))) return;
  if (path === '/v1/instance/icon') return method === 'DELETE' ? 'Restore the sailor hat' : 'Change the instance icon';
  const pz = /^\/v1\/tubs\/([^/]+)\/addresses\/([^/]+)\/(pause|resume)$/.exec(path);
  if (pz) return `${pz[3] === 'pause' ? 'Pause' : 'Resume'} ${decodeURIComponent(pz[2])}`;
  const mv = /^\/v1\/tubs\/[^/]+\/addresses\/([^/]+)\/move$/.exec(path);
  if (mv) return `Change what opens at ${decodeURIComponent(mv[1])}`;
  const ic = /^\/v1\/tubs\/([^/]+)\/icon$/.exec(path);
  if (ic) return `Change ${decodeURIComponent(ic[1])}'s icon`;
  const fl = /^\/v1\/tubs\/([^/]+)\/file$/.exec(path.split('?')[0] ?? '');
  if (fl) return `Save a file in ${decodeURIComponent(fl[1])}`;
  const ex = /^\/v1\/tubs\/([^/]+)\/external$/.exec(path.split('?')[0] ?? '');
  if (ex) return method === 'DELETE' ? `Forget an external route of ${decodeURIComponent(ex[1])}` : `Record an external route for ${decodeURIComponent(ex[1])}`;
  const a = /^\/v1\/tubs\/([^/]+)\/addresses(?:\/([^/]+))?$/.exec(path);
  if (a) return method === 'POST' ? `Add an address to ${decodeURIComponent(a[1])}` : `Take ${decodeURIComponent(a[2] ?? '')} off ${decodeURIComponent(a[1])}`;
  const t = /^\/v1\/tubs\/([^/]+)(?:\/([a-z-]+))?$/.exec(path);
  if (t) {
    const name = decodeURIComponent(t[1]);
    /** @type {Record<string, string>} */
    const words = {
      'DELETE ': `Delete ${name}`,
      'POST start': `Start ${name}`,
      'POST stop': `Stop ${name}`,
      'POST pause': `Pause ${name} on the web`,
      'POST resume': `Resume ${name} on the web`,
      'POST export': `Export ${name}`,
      'PUT domain': `Make ${name} public`,
      'DELETE domain': `Make ${name} private`,
      'POST clerk-claim': `Check ${name}'s Clerk app`,
    };
    return words[`${method} ${t[2] ?? ''}`];
  }
  /** @type {Record<string, string>} */
  const words = {
    'PUT /v1/tunnel': 'Turn public addresses on',
    'DELETE /v1/tunnel': 'Turn public addresses off',
    'PUT /v1/tunnel/main': 'Change the primary domain',
    'POST /v1/tunnel/login': 'Connect Cloudflare',
    'PUT /v1/auth-providers': 'Save sign-in providers',
    'POST /v1/services/connect': 'Connect shebang services',
    'POST /v1/services/access-code': 'Enter the access code',
    'DELETE /v1/services': 'Disconnect shebang services',
    'POST /v1/api-key/rotate': 'Replace the API key',
    'POST /v1/owner/password': 'Change the password',
    'POST /v1/owner/shebang/unlink': 'Unlink the shebang account',
    'POST /v1/setup': 'Create the owner account',
    'POST /v1/onboarding': 'Finish setup',
  };
  return words[`${method} ${path}`];
}

/**
 * Uploads a tub zip with progress. Resolves with the deploy result.
 * @param {string} name @param {File} file @param {string} passphrase
 * @param {(fraction: number) => void} onProgress
 * @returns {Promise<any>}
 */
function uploadTub(name, file, passphrase, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/v1/tubs/${encodeURIComponent(name)}`);
    xhr.setRequestHeader('x-tubd-csrf', '1');
    xhr.setRequestHeader('content-type', /\.ya?ml$/i.test(file.name) ? 'application/yaml' : 'application/zip');
    if (passphrase) xhr.setRequestHeader('x-tub-passphrase', passphrase);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.upload.onload = () => onProgress(1);
    xhr.onerror = () => reject(new ApiError(0, 'the connection to tubd was lost'));
    xhr.onload = () => {
      let data;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = { error: xhr.responseText };
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.message || data.error || `deploy failed (${xhr.status})`, data.issues));
    };
    xhr.send(file);
  });
}

// ---- DOM helpers ------------------------------------------------------------

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, any>} [props]
 * @param {...any} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    // Through the CSSOM: tubd's Content-Security-Policy refuses style attributes.
    else if (k === 'style') el.style.cssText = String(v);
    else if (k in el && typeof v !== 'string') /** @type {any} */ (el)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const main = /** @type {HTMLElement} */ (document.getElementById('main'));

const side = /** @type {HTMLElement} */ (document.querySelector('.nav'));
/** @param {boolean} on */
function chrome(on) {
  side.hidden = !on;
  if (!on) {
    askedFleet = undefined;
    machines.forget();
  }
  showMachines();
}
/** The menu to the owner's other machines, once there are any. */
const machines = machineMenu({
  places: async (here) => {
    /** @type {[ProjectFleet, Leadership | null]} */
    const [fleet, leader] = await Promise.all([fleetWithLooks(),
      api('GET', '/v1/leader').catch((err) => { if (err instanceof ApiError && err.status === 404) return null; throw err; })]);
    return tubsPlaces(here, fleet, leader);
  },
  mark: (m) => {
    const look = m.id === 'here' ? m.profile : safeLook(m.profile);
    return look?.icon || look?.iconUrl ? dashboardMark(look) : undefined;
  },
});
const showMachines = () => machines.show(!side.hidden && !document.body.classList.contains('onboarding'));

/** @param {...Node} nodes */
function render(...nodes) {
  atDoor(false);
  sectionPage = undefined;
  main.replaceChildren(...nodes);
}

/** A strip of sea bed for the foot of a page: plants from /ocean, standing on a line. Not on any page by default: it draws the eye. @param {string[]} [plants] */
function seabed(plants = ['seagrass', 'coral-small', 'eelgrass', 'coral-fan', 'seagrass-small', 'starfish', 'kelp', 'coral-tube', 'seagrass']) {
  return h('div', { class: 'seabed', 'aria-hidden': 'true' }, plants.map((p) => h('span', { class: `o o-${p}` })));
}

/** The sign-in screens show the whole aquarium; every other page, a quiet sea. @param {boolean} on */
function atDoor(on) {
  if (document.body.classList.contains('at-door') === on) return;
  document.body.classList.toggle('at-door', on);
  showSea();
  repaintSea();
}
const sea = /** @type {HTMLCanvasElement} */ (document.getElementById('sea'));
/** Set to 'on' by the switch in Settings › General. Off until then, except on the sign-in screens, which always have the aquarium. */
const AQUARIUM = 'tubs.aquarium';
let swims = localStorage.getItem(AQUARIUM) === 'on';
/** The aquarium rests while it is hidden. */
const showSea = () => { sea.hidden = !swims && !document.body.classList.contains('at-door'); };
showSea();
const repaintSea = aquarium(sea);

// ---- Icons --------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';
/**
 * Line icons on a 24 grid. A string is a path; ['c', cx, cy, r] a circle;
 * ['r', x, y, w, h, rx] a rounded rectangle; ['f', d] a filled path (a brand mark).
 * @type {Record<string, (string | (string | number)[])[]>}
 */
const ICONS = {
  mail: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z','m3 6 9 7 9-7'],
  share: [['c',18,5,3],['c',6,12,3],['c',18,19,3],'M8.6 10.5l6.8-4M8.6 13.5l6.8 4'],
  grid: [['r', 3, 3, 7, 7, 1.5], ['r', 14, 3, 7, 7, 1.5], ['r', 3, 14, 7, 7, 1.5], ['r', 14, 14, 7, 7, 1.5]],
  clock: [['c', 12, 12, 9], 'M12 7v5l3 2'],
  gear: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    ['c', 12, 12, 3],
  ],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  check: ['M20 6 9 17l-5-5'],
  shuffle: ['m18 14 4 4-4 4', 'm18 2 4 4-4 4', 'M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22', 'M2 6h1.9c1.5 0 2.9.9 3.6 2.2', 'M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8'],
  x: ['M18 6 6 18', 'M6 6l12 12'],
  pause: ['M9 5v14', 'M15 5v14'],
  play: ['M7 4.5v15l12-7.5z'],
  stop: [['r', 6, 6, 12, 12, 2]],
  power: ['M12 2v10', 'M18.4 5.6a9 9 0 1 1-12.8 0'],
  alert: ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4', 'M12 17h.01'],
  loader: ['M21 12a9 9 0 1 1-6.2-8.6'],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  globe: [['c', 12, 12, 10], 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'],
  home: ['M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  lock: [['r', 4, 11, 16, 10, 2], 'M8 11V7a4 4 0 0 1 8 0v4'],
  box: ['M21 8v8a2 2 0 0 1-1 1.73l-7 4a2 2 0 0 1-2 0l-7-4A2 2 0 0 1 3 16V8a2 2 0 0 1 1-1.73l7-4a2 2 0 0 1 2 0l7 4A2 2 0 0 1 21 8z', 'M3.3 7 12 12l8.7-5', 'M12 22V12'],
  plus: ['M12 5v14', 'M5 12h14'],
  up: ['M12 19V5', 'M5 12l7-7 7 7'],
  down: ['M12 5v14', 'M19 12l-7 7-7-7'],
  upload: ['M12 15V3', 'M7 8l5-5 5 5', 'M5 21h14'],
  download: ['M12 3v12', 'M7 10l5 5 5-5', 'M5 21h14'],
  trash: ['M3 6h18', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'],
  copy: [['r', 9, 9, 12, 12, 2], 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  terminal: ['M4 17l6-5-6-5', 'M12 19h8'],
  key: [['c', 7.5, 15.5, 5.5], 'M11.5 11.5 21 2', 'M17 6l3 3', 'M14.5 8.5l2 2'],
  user: [['c', 12, 8, 4], 'M4 21a8 8 0 0 1 16 0'],
  bot: [['r', 4, 8, 16, 12, 2], 'M12 8V4', 'M9 13v2', 'M15 13v2', ['c', 12, 3, 1]],
  zap: ['M13 2 3 14h9l-1 8 10-12h-9l1-8z'],
  shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M9 12l2 2 4-4'],
  info: [['c', 12, 12, 9], 'M12 16v-4', 'M12 8h.01'],
  chevron: ['M9 6l6 6-6 6'],
  more: [['c', 5, 12, 1.2], ['c', 12, 12, 1.2], ['c', 19, 12, 1.2]],
  image: [['r', 3, 3, 18, 18, 2], ['c', 9, 9, 2], 'M21 15l-5-5L5 21'],
  back: ['M19 12H5', 'M12 19l-7-7 7-7'],
  refresh: ['M21 12a9 9 0 1 1-3-6.7', 'M21 3v6h-6'],
  calendar: [['r', 3, 5, 18, 16, 2], 'M3 10h18', 'M8 3v4', 'M16 3v4'],
  ship: ['M12 10.2V14', 'M12 2v3', 'M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6', 'M19.4 20A11.6 11.6 0 0 0 21 14l-8.2-3.6a2 2 0 0 0-1.6 0L3 14a11.6 11.6 0 0 0 2.8 7.8', 'M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1'],
  network: ['M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4'],
  laptop: [['r', 4, 4, 16, 13, 2], 'M4 17l-2 3h20l-2-3'],
  monitor: [['r', 2, 3, 20, 14, 2], 'M12 17v4M8 21h8'],
  router: [['r', 2, 9, 20, 10, 2], 'M6 14h.01M10 14h.01M14 14h4M5 9V3M19 9V3'],
  route: [['c', 6, 19, 3], 'M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15', ['c', 18, 5, 3]],
  folder: ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z'],
  file: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z', 'M14 2v4a2 2 0 0 0 2 2h4'],
  pencil: ['M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5z', 'M15 5l4 4'],
  history: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5', 'M12 7v5l4 2'],
  camera: ['M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z', ['c', 12, 13, 3]],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  github: [['f', 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12']],
  'pull-request': [['c', 18, 18, 3], ['c', 6, 6, 3], 'M13 6h3a2 2 0 0 1 2 2v7', 'M6 9v12'],
  branch: ['M6 3v12', ['c', 18, 6, 3], ['c', 6, 18, 3], 'M18 9a9 9 0 0 1-9 9'],
  tag: ['M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z', ['c', 7.5, 7.5, 0.6]],
  'eye-off': ['M10.7 5.1A10.7 10.7 0 0 1 22 12a11 11 0 0 1-1.4 2.5', 'M14.1 14.2a3 3 0 0 1-4.2-4.2', 'M17.5 17.5A10.7 10.7 0 0 1 2 12a10.8 10.8 0 0 1 4.4-5.4', 'M2 2l20 20'],
  eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', ['c', 12, 12, 3]],
  server: [['r', 2, 3, 20, 7, 2], ['r', 2, 14, 20, 7, 2], 'M6 6.5h.01', 'M6 17.5h.01'],
  layers: ['M12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8z', 'M2 12.5l9.2 4.2a2 2 0 0 0 1.6 0L22 12.5', 'M2 17.5l9.2 4.2a2 2 0 0 0 1.6 0L22 17.5'],
  cloud: ['M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9z'],
  phone: ['M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z', 'M12 18h.01'],
  gauge: ['M12 14l4-4', 'M3.3 19a10 10 0 1 1 17.4 0'],
  cpu: [['r', 4, 4, 16, 16, 2], ['r', 9, 9, 6, 6, 1], 'M15 2v2', 'M15 20v2', 'M2 15h2', 'M2 9h2', 'M20 15h2', 'M20 9h2', 'M9 2v2', 'M9 20v2'],
  memory: ['M6 19v-3', 'M10 19v-3', 'M14 19v-3', 'M18 19v-3', 'M8 11V9', 'M16 11V9', 'M12 11V9', 'M2 15h20', 'M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.84V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.06a2 2 0 0 0 0-3.84Z'],
  drive: ['M22 12H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z', 'M6 16h.01', 'M10 16h.01'],
  compass: [['c', 12, 12, 10], 'M16.2 7.8l-2.1 6.4-6.4 2.1 2.1-6.4z'],
  list: ['M9 6h12', 'M9 12h12', 'M9 18h12', ['c', 4.5, 6, 1], ['c', 4.5, 12, 1], ['c', 4.5, 18, 1]],
  grip: [['c', 9, 6, 1.2], ['c', 15, 6, 1.2], ['c', 9, 12, 1.2], ['c', 15, 12, 1.2], ['c', 9, 18, 1.2], ['c', 15, 18, 1.2]],
  minus: ['M5 12h14'],
  corner: ['M4 20a16 16 0 0 0 16-16'],
  search: [['c', 11, 11, 7], 'M20 20l-3.5-3.5'],
  layout: [['r', 3, 3, 18, 18, 2], 'M3 9h18', 'M9 21V9'],
  resize: ['M21 15v6h-6', 'M21 21l-7-7', 'M3 9V3h6', 'M3 3l7 7'],
  chart: ['M3 3v18h18', 'M7 15l4-4 3 3 6-6'],
  sparkle: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 'M19 17l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z'],
  sidebar: [['r', 3, 3, 18, 18, 2], 'M9 3v18'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
  star: ['M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9z'],
  table: [['r', 3, 4, 18, 16, 2], 'M3 10h18', 'M3 15h18', 'M9 10v10'],
  palette: [['c', 13.5, 6.5, 0.5], ['c', 17.5, 10.5, 0.5], ['c', 8.5, 7.5, 0.5], ['c', 6.5, 12.5, 0.5], 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.55-2.5 5.55-5.55C21.97 6.01 17.46 2 12 2z'],
  rocket: ['M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z', 'M12 15l-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z', 'M9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0', 'M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5'],
};

/** @param {string} name @param {number} [size] @returns {SVGSVGElement} */
function icon(name, size = 18) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  /** @type {Record<string, string>} */
  const attrs = { viewBox: '0 0 24 24', width: String(size), height: String(size), fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: `icon icon-${name}` };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const part of ICONS[name] ?? []) {
    /** @type {SVGElement} */
    let el;
    if (typeof part === 'string') {
      el = document.createElementNS(SVG_NS, 'path');
      el.setAttribute('d', part);
    } else if (part[0] === 'f') {
      // A filled shape, for a brand mark drawn in the text colour.
      el = document.createElementNS(SVG_NS, 'path');
      el.setAttribute('d', String(part[1]));
      el.setAttribute('fill', 'currentColor');
      el.setAttribute('stroke', 'none');
    } else if (part[0] === 'c') {
      el = document.createElementNS(SVG_NS, 'circle');
      for (const [i, k] of ['cx', 'cy', 'r'].entries()) el.setAttribute(k, String(part[i + 1]));
    } else {
      el = document.createElementNS(SVG_NS, 'rect');
      for (const [i, k] of ['x', 'y', 'width', 'height', 'rx'].entries()) el.setAttribute(k, String(part[i + 1]));
    }
    svg.append(el);
  }
  return svg;
}

// ---- Hover notes ---------------------------------------------------------------
// The page shows the short version; the rest sits one hover away. A note opens
// under the pointer and follows it, or under the element when it is reached by
// keyboard or touch. It lives in the top layer, so it also shows over a dialog.

const note = h('div', { class: 'pop', role: 'tooltip', id: 'pop' });
note.setAttribute('popover', 'manual');
document.body.append(note);
/** The element whose note is showing. @type {Element | undefined} */
let noted;
function closeNote() {
  noted = undefined;
  if (note.matches(':popover-open')) note.hidePopover();
}
/** @param {number} x @param {number} y */
function placeNote(x, y) {
  const w = note.offsetWidth;
  const hgt = note.offsetHeight;
  const left = Math.max(8, Math.min(x + 14, innerWidth - w - 8));
  // Under the pointer, or above it when there is no room below.
  const top = y + 20 + hgt > innerHeight - 8 ? Math.max(8, y - hgt - 12) : y + 20;
  note.style.left = `${left}px`;
  note.style.top = `${top}px`;
}
/**
 * Gives an element a note that shows on hover, focus or tap. `content` is
 * words, nodes, or a function making them when the note opens (so it is
 * always current). Returns the element, so it can wrap one where it is made.
 * @template {HTMLElement} T
 * @param {T} el @param {string | Node | (string | Node)[] | (() => string | Node | (string | Node)[])} content
 * @returns {T}
 */
function hint(el, content) {
  el.classList.add('has-note');
  el.setAttribute('aria-describedby', 'pop');
  if (el.tabIndex < 0 && !el.matches('a, button, input, select, textarea')) el.tabIndex = 0;
  /** @param {number} x @param {number} y */
  const open = (x, y) => {
    const made = typeof content === 'function' ? content() : content;
    note.replaceChildren(...[made].flat());
    noted = el;
    if (!note.matches(':popover-open')) note.showPopover();
    placeNote(x, y);
  };
  el.addEventListener('pointerenter', (e) => e.pointerType !== 'touch' && open(e.clientX, e.clientY));
  el.addEventListener('pointermove', (e) => noted === el && e.pointerType !== 'touch' && placeNote(e.clientX, e.clientY));
  el.addEventListener('pointerleave', (e) => e.pointerType !== 'touch' && noted === el && closeNote());
  el.addEventListener('focus', () => {
    if (!el.matches(':focus-visible')) return;
    const r = el.getBoundingClientRect();
    open(r.left - 14, r.bottom - 12);
  });
  el.addEventListener('blur', () => noted === el && closeNote());
  // A tap opens it under the element; a tap anywhere else closes it.
  el.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch') return;
    if (noted === el) return closeNote();
    const r = el.getBoundingClientRect();
    open(r.left - 14, r.bottom - 12);
  });
  return el;
}
document.addEventListener('pointerdown', (e) => noted && e.target instanceof Node && !noted.contains(e.target) && closeNote());
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeNote());
addEventListener('scroll', closeNote, { capture: true, passive: true });
// A view redrawn while its note is open takes the element away: close the note with it.
setInterval(() => noted && !noted.isConnected && closeNote(), 500);
// Icon buttons name themselves in a small tip above them, or below when the
// window has no room above. Like the notes, it sits in the top layer.
const tip = h('div', { class: 'tip', 'aria-hidden': 'true' });
tip.setAttribute('popover', 'manual');
document.body.append(tip);
/** @type {Element | undefined} */
let tipped;
function hideTip() {
  tipped = undefined;
  if (tip.matches(':popover-open')) tip.hidePopover();
}
/** @param {Element} el */
function showTip(el) {
  // A folded sidebar names each item on hover, beside it.
  const beside = !el.hasAttribute('data-tip') && document.body.classList.contains('side-mini') && innerWidth > 860;
  const words = el.getAttribute('data-tip') ?? (beside ? el.getAttribute('data-tip-mini') : null);
  // An open menu covers its own button's name.
  if (!words || el.getAttribute('aria-expanded') === 'true') return hideTip();
  tipped = el;
  tip.textContent = words;
  if (!tip.matches(':popover-open')) tip.showPopover();
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  const ht = tip.offsetHeight;
  if (beside) {
    tip.style.left = `${r.right + 10}px`;
    tip.style.top = `${r.top + r.height / 2 - ht / 2}px`;
    return;
  }
  tip.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8))}px`;
  tip.style.top = `${r.top - ht - 8 >= 8 ? r.top - ht - 8 : r.bottom + 8}px`;
}
/** Where the pointer last pressed: what comes to lie under it there, as a popup closes, was not pointed at. */
let pressedAt = '';
document.addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch' || !(e.target instanceof Element) || pressedAt === `${e.clientX} ${e.clientY}`) return;
  const el = e.target.closest('[data-tip], [data-tip-mini]');
  if (el && el !== tipped) showTip(el);
  else if (!el && tipped) hideTip();
});
document.addEventListener('pointerout', (e) => tipped && !(e.relatedTarget instanceof Node && tipped.contains(e.relatedTarget)) && hideTip());
document.addEventListener('focusin', (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-tip], [data-tip-mini]') : null;
  if (el?.matches(':focus-visible')) showTip(el);
});
document.addEventListener('focusout', () => tipped && hideTip());
document.addEventListener('pointerdown', (e) => {
  pressedAt = `${e.clientX} ${e.clientY}`;
  if (tipped) hideTip();
}, { capture: true });
document.addEventListener('keydown', (e) => e.key === 'Escape' && hideTip());
addEventListener('scroll', () => tipped && hideTip(), { capture: true, passive: true });
setInterval(() => tipped && !tipped.isConnected && hideTip(), 500);

/** A note's parts: a heading line, words, and a short list of label and value. @param {string} title @param {string} [words] @param {[string, string][]} [rows] */
function noteBody(title, words, rows = []) {
  return [
    h('strong', {}, title),
    words ? h('p', {}, words) : null,
    rows.length ? h('dl', {}, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : null,
  ].filter((n) => n !== null);
}

/** A button with an icon and a word. @param {string} ic @param {string} label @param {Record<string, any>} [props] */
function btn(ic, label, props = {}) {
  return h('button', { type: 'button', ...props, class: props.class ?? 'btn' }, icon(ic, 16), h('span', {}, label));
}

/** An icon-only button; its name shows on hover and to screen readers. @param {string} ic @param {string} label @param {Record<string, any>} [props] */
function iconBtn(ic, label, props = {}) {
  return h('button', { type: 'button', 'aria-label': label, 'data-tip': label, ...props, class: `btn btn-icon ${props.class ?? ''}` }, icon(ic));
}

/** @typedef {{ icon: string, label: string, href?: string, onclick?: () => void, danger?: boolean, disabled?: boolean, checked?: boolean, cls?: string } | { el: HTMLElement, shown: () => void } | 'sep' | null | undefined | false} MenuItem */
/**
 * A "more" button that opens a small menu. An item is a link (`href`), an
 * action (`onclick`) or an element of its own (`el`), told when the menu shows
 * it; 'sep' draws a line; anything falsy is skipped. Items
 * can come from a function, asked each time the menu opens, and the button
 * can be one of the caller's own (`face`). A link starting with # stays in
 * this tab; any other opens a new one. It opens in the top layer, so nothing
 * around the button cuts it off, and follows the button until that is gone.
 * @param {string} label
 * @param {MenuItem[] | (() => Promise<MenuItem[]> | MenuItem[])} items
 * @param {string} [cls]
 * @param {HTMLButtonElement} [face]
 */
function menu(label, items, cls = 'btn-quiet', face) {
  const list = h('div', { class: 'menu-list', role: 'menu', popover: 'manual', hidden: true });
  /** @type {(() => void)[]} */
  let shown = [];
  const toggle = face ?? iconBtn('more', label, { class: cls, 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const el = h('span', { class: 'menu' }, toggle, list);
  const outside = (/** @type {Event} */ e) => {
    if (!(e.target instanceof Node) || !el.contains(e.target)) close();
  };
  const esc = (/** @type {KeyboardEvent} */ e) => {
    if (e.key !== 'Escape') return;
    close();
    toggle.focus();
  };
  function close() {
    cancelAnimationFrame(following);
    if (list.matches(':popover-open')) list.hidePopover();
    list.hidden = true;
    el.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('keydown', esc);
  }
  let following = 0;
  /** Puts the list by its button, leaving room for the bottom navigation on phones and the sidebar on desktop. */
  const place = () => {
    const box = el.getBoundingClientRect();
    const rail = document.querySelector('.workspace .rail')?.getBoundingClientRect();
    const bottom = rail && rail.width > rail.height ? rail.top : innerHeight;
    const left = rail && rail.height > rail.width ? rail.right : 0;
    const above = box.top - 18;
    const below = bottom - box.bottom - 18;
    const up = list.scrollHeight > below && above > below;
    list.style.setProperty('--menu-room', `${Math.max(48, up ? above : below)}px`);
    list.style.left = `${Math.max(left + 12, Math.min(box.right, innerWidth - 12) - list.offsetWidth)}px`;
    list.style.top = up ? 'auto' : `${box.bottom + 6}px`;
    list.style.bottom = up ? `${document.documentElement.clientHeight - box.top + 6}px` : 'auto';
  };
  /** Moves the list along with its button, and closes it once the button is out of sight. */
  const follow = () => {
    const holder = el.parentElement?.closest('.tub-table-wrap, dialog');
    let was = el.getBoundingClientRect();
    const step = () => {
      const now = el.getBoundingClientRect(), edge = holder?.getBoundingClientRect();
      const [x, y] = [now.x + now.width / 2, now.y + now.height / 2];
      if (!el.isConnected || y < 0 || y > innerHeight || (edge && (x < edge.left || x > edge.right || y < edge.top || y > edge.bottom))) return close();
      if (now.x !== was.x || now.y !== was.y) place();
      was = now;
      following = requestAnimationFrame(step);
    };
    following = requestAnimationFrame(step);
  };
  const entries = () => /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.menu-item:not(:disabled),[role=group] [tabindex="0"]')]).filter((x) => x.getClientRects().length > 0);
  toggle.addEventListener('click', async (e) => {
    if (!list.hidden) return close();
    if (typeof items === 'function') fill(await items());
    // The page may have been drawn again while the items were asked for.
    if (!el.isConnected || !list.hidden) return;
    list.hidden = false;
    list.showPopover();
    hideTip();
    el.classList.add('open');
    place();
    follow();
    list.scrollTop = 0;
    shown.forEach(tell => tell());
    toggle.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', esc);
    // Opened from the keyboard, the first item takes focus; arrows move through them.
    if (/** @type {PointerEvent} */ (e).detail === 0) entries()[0]?.focus();
  });
  list.addEventListener('keydown', (e) => {
    const all = entries();
    const at = all.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to < 0 || !all.length) return;
    e.preventDefault();
    all[to]?.focus();
  });
  toggle.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' || !list.hidden) return;
    e.preventDefault();
    toggle.click();
    entries()[0]?.focus();
  });
  /** @param {MenuItem[]} all */
  function fill(all) {
    list.replaceChildren();
    shown = [];
    for (const it of all) {
      if (!it) continue;
      if (it === 'sep') {
        list.append(h('hr'));
      } else if ('el' in it) {
        list.append(it.el);
        shown.push(it.shown);
      } else if (it.href?.startsWith('#')) {
        list.append(h('a', { href: it.href, class: `menu-item ${it.cls ?? ''}`, role: 'menuitem', onclick: close }, icon(it.icon, 16), h('span', {}, it.label)));
      } else if (it.href) {
        list.append(out(it.href, { class: `menu-item ${it.cls ?? ''}`, role: 'menuitem', onclick: close }, icon(it.icon, 16), h('span', {}, it.label)));
      } else {
        const run = it.onclick;
        list.append(h('button', { type: 'button', class: it.danger ? 'menu-item danger' : 'menu-item', role: it.checked === undefined ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': it.checked === undefined ? undefined : String(it.checked), disabled: it.disabled, onclick: () => (close(), run?.()) }, icon(it.icon, 16), h('span', {}, it.label)));
      }
    }
  }
  if (typeof items !== 'function') fill(items);
  return el;
}

/** A status tile: an icon on its tone's tint. @param {string} tone @param {string} ic @param {string} [size] */
function disc(tone, ic, size = '') {
  return h('span', { class: `disc ${size}`, dataset: { tone } }, icon(ic, size === 'big' ? 26 : size === 'tiny' ? 14 : 20));
}

/** Something that has nothing to show, said beside a picture. @param {string} name @param {boolean} on @param {...any} words */
function besidePicture(name, on, ...words) {
  const text = h('div', {}, ...words);
  return h('div', { class: 'an-empty pictured', dataset: { picture: name } }, picture(name, { on, words: text }).el, text);
}

/** Puts a picture at the head of a section, whole while what it is about is on. @param {{ el: HTMLElement }} s @param {string} name */
function banner(s, name) {
  const pic = picture(name, { as: 'band', on: false, words: /** @type {HTMLElement} */ (s.el.querySelector('.fold-title')) });
  s.el.classList.add('pictured');
  s.el.append(pic.el);
  return pic;
}

/**
 * A row that opens: an icon, a title, a one-line status, and its details inside.
 * @param {string} ic @param {string} title @param {boolean} [open]
 */
function fold(ic, title, open) {
  const mark = disc('off', ic);
  const state = h('span', { class: 'fold-status' });
  const body = h('div', { class: 'fold-body' });
  const el = h('details', { class: 'fold', open: !!open, dataset: { icon: ic, title } }, h('summary', {}, mark, h('span', { class: 'fold-title' }, title), state, icon('chevron', 18)), body);
  return {
    el,
    body,
    /** @param {string} text @param {string} [tone] */
    status(text, tone = 'off') {
      setText(state, text);
      mark.dataset.tone = tone;
      // A page of sections shows this beside the section's name in its sidebar.
      el.dataset.status = text;
      el.dataset.statusTone = tone;
      el.dispatchEvent(new CustomEvent('foldstatus'));
    },
  };
}

/**
 * A page of sections (a tub's): a tab for each, every one of them always
 * there, and the stage with the one chosen. A section is a fold; showing it
 * opens it, which loads it. On a phone a button above the stage names the
 * section shown and opens the menu. A section can hold parts of its own
 * (`parts`), each with an address: opening one shows it there.
 * @typedef {{ has: (id: string) => boolean, show: (id: string | undefined, focus?: boolean) => void, close: () => void, title?: () => string }} Parts
 * @param {{ id: string, el: HTMLDetailsElement, label?: string, apart?: boolean, parts?: Parts }[]} secs apart: set off from the ones before it
 * @param {(id: string) => string} hrefOf @param {string} label
 */
function sectioned(secs, hrefOf, label) {
  const nav = h('nav', { class: 'secnav section-menu', 'aria-label': label });
  const here = h('span', { class: 'secnav-here' });
  const toggle = h('button', { class: 'secnav-toggle', type: 'button', 'aria-expanded': 'false', onclick: () => setOpen(!nav.classList.contains('open')) }, here, icon('chevron', 18));
  const list = h('div', { class: 'secnav-list' });
  nav.append(toggle, list);
  /** @param {boolean} on */
  const setOpen = (on) => {
    nav.classList.toggle('open', on);
    toggle.setAttribute('aria-expanded', String(on));
    // A phone scrolls the page, not the menu: move only as far as needed to show all of it.
    if (on) nav.scrollIntoView({ block: nav.getBoundingClientRect().top < 0 ? 'start' : 'nearest' });
  };
  /** @type {Map<string, HTMLAnchorElement>} */
  const items = new Map();
  let shown = '';
  const drawHere = () => {
    const a = items.get(shown);
    if (!a) return;
    renew(here, ...[...a.children].map((c) => settled(/** @type {Element} */ (c.cloneNode(true)))));
    toggle.setAttribute('aria-label', label + ', ' + a.getAttribute('aria-label'));
  };
  for (const sec of secs) {
    const title = sec.label ?? sec.el.dataset.title ?? sec.id;
    sec.el.classList.add('sec');
    sec.el.dataset.section = sec.id;
    const a = h('a', { class: sec.apart ? 'secnav-item apart' : 'secnav-item', href: hrefOf(sec.id), 'aria-label': title, dataset: { section: sec.id }, onclick: () => {
      if (sec.id === shown && nav.classList.contains('open')) toggle.focus();
      setOpen(false);
    } }, h('span', { class: 'secnav-icon' }, icon(sec.el.dataset.icon ?? 'box', 17), h('span', { class: 'state-dot' })), h('span', { class: 'secnav-title' }, title));
    // The dot says something there needs a look, and the tip says what.
    const sync = () => {
      const { statusTone: tone = 'off', status } = sec.el.dataset;
      const wrong = tone === 'bad' || tone === 'warn' ? status : '';
      a.dataset.tone = /** @type {HTMLElement} */ (a.querySelector('.state-dot')).dataset.tone = tone;
      if (wrong) {
        a.setAttribute('aria-description', wrong);
        a.dataset.tip = wrong;
      } else {
        a.removeAttribute('aria-description');
        delete a.dataset.tip;
      }
      if (sec.id === shown) drawHere();
    };
    sec.el.addEventListener('foldstatus', sync);
    // The tab names the section. Its summary stays as a focus target, not a switch.
    const summary = /** @type {HTMLElement | null} */ (sec.el.querySelector(':scope > summary'));
    summary?.addEventListener('click', (e) => e.preventDefault());
    summary?.setAttribute('tabindex', '-1');
    summary?.classList.add('sr-only');
    list.append(a);
    items.set(sec.id, a);
    sync();
  }
  nav.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !nav.classList.contains('open')) return;
    toggle.focus();
    e.preventDefault();
    setOpen(false);
  });
  nav.addEventListener('focusout', e => {
    if (e.relatedTarget instanceof Node && !nav.contains(e.relatedTarget)) setOpen(false);
  });
  const stage = h('div', { class: 'sec-stage' }, ...secs.map((x) => x.el));
  /** @param {string | undefined} id @param {boolean} [focus] moved by the reader, so the keyboard follows */
  const show = (id, focus = false) => {
    const target = secs.find((x) => x.id === id || (id && x.parts?.has(id))) ?? secs[0];
    if (!target) return;
    const part = target.id === id ? undefined : id;
    if (shown === target.id) {
      setOpen(false);
      return target.parts?.show(part, focus);
    }
    shown = target.id;
    for (const sec of secs) {
      const on = sec === target;
      sec.el.hidden = !on;
      if (sec.el.open !== on) sec.el.open = on;
      if (!on) sec.parts?.close();
      if (on) items.get(sec.id)?.setAttribute('aria-current', 'page');
      else items.get(sec.id)?.removeAttribute('aria-current');
    }
    drawHere();
    setOpen(false);
    if (focus && stage.getBoundingClientRect().top < 0) stage.scrollIntoView({ block: 'start' });
    if (target.parts) target.parts.show(part, focus);
    else if (focus) /** @type {HTMLElement | null} */ (target.el.querySelector(':scope > summary'))?.focus({ preventScroll: true });
    move(target.el, { opacity: [0, 1], transform: ['translateY(8px)', 'translateY(0)'] }, { duration: 0.24 });
  };
  return {
    el: h('div', { class: 'sectioned' }, nav, stage),
    show,
    title: () => secs.find((x) => x.id === shown)?.parts?.title?.() || (items.get(shown)?.getAttribute('aria-label') ?? ''),
  };
}

/**
 * Settings' pages: a menu of them, and every section of the page chosen, one
 * under the other, two that are short (`half`) beside each other. A section stays a fold, open while its page shows and
 * closed otherwise, since that is what loads it and stops its polling.
 * An address may name a page or a section (#/settings/network,
 * #/settings/relay); a section's opens its page there. On a phone
 * #/settings is the menu alone, and a page has a way back to it.
 * A tub's Settings are the same thing at the tub's address (`at`), and its
 * Usage one page of it with no menu (`alone`). Fleet's are tabs across the top
 * (`tabs`), on a phone too, so there is no menu to come back to.
 * @param {{ id: string, title: string, icon: string, about: string, apart?: boolean, secs: { id: string, el: HTMLDetailsElement, half?: boolean }[] }[]} pages apart: set off from the ones before it
 * @param {Record<string, string>} words what a section is for, where its name does not say it
 * @param {{ at?: string, home?: string, label?: string, alone?: boolean, tabs?: boolean }} [opts] at: what an address starts with; home: the menu's own address
 */
function settingsPages(pages, words, { at = '#/settings/', home = '#/settings', label = 'Settings', alone = false, tabs = false } = {}) {
  const nav = h('nav', { class: 'set-nav', 'aria-label': label, hidden: alone });
  const stage = h('div', { class: 'sec-stage set-stage' });
  const el = h('div', { class: `settings-page${alone ? ' alone' : tabs ? ' tabbed' : ''}` }, nav, stage);
  /** @type {(typeof pages)[number] | undefined} */
  let shown;
  const views = new Map(pages.map((page) => {
    const heading = h('h2', { class: 'set-title', tabindex: '-1' }, page.title);
    const dot = h('span', { class: 'state-dot' });
    const link = h('a', { class: page.apart ? 'set-link apart' : 'set-link', href: at + page.id, dataset: { page: page.id } },
      h('span', { class: 'set-icon' }, page.id === 'account' ? ownerMark(signedOwner) : icon(page.icon, 19), dot),
      h('span', { class: 'set-name' }, page.title, h('small', { 'aria-hidden': 'true' }, page.about)), icon('chevron', 17));
    link.setAttribute('aria-label', page.title);
    // The dot says something on the page needs a look, and its tip says what.
    const sync = () => {
      const wrong = page.secs.filter((x) => x.el.dataset.statusTone === 'bad' || x.el.dataset.statusTone === 'warn');
      const said = wrong.map((x) => `${x.el.dataset.title}: ${x.el.dataset.status}`).join(' · ');
      link.dataset.tone = wrong.some((x) => x.el.dataset.statusTone === 'bad') ? 'bad' : wrong.length ? 'warn' : 'off';
      if (said) link.setAttribute('aria-description', said);
      else link.removeAttribute('aria-description');
      if (said) link.dataset.tip = said;
      else delete link.dataset.tip;
    };
    for (const sec of page.secs) {
      sec.el.classList.add('set-sec');
      sec.el.classList.toggle('set-half', !!sec.half);
      sec.el.classList.toggle('same', sec.el.dataset.title === page.title);
      sec.el.dataset.section = sec.id;
      sec.el.addEventListener('foldstatus', sync);
      // The address follows the section being used, so a reload or a copied link comes back to it.
      sec.el.addEventListener('focusin', () => {
        // A tab with one section keeps its own address, which may say more.
        if (shown !== page || !(location.hash + '/').startsWith(at) || tabs && page.secs.length === 1) return;
        shownHash = at + sec.id;
        if (location.hash !== shownHash) history.replaceState(history.state, '', shownHash);
      });
      const summary = /** @type {HTMLElement | null} */ (sec.el.querySelector(':scope > summary'));
      // Its summary is a heading here, not a switch.
      summary?.addEventListener('click', (e) => e.preventDefault());
      summary?.setAttribute('tabindex', '-1');
      const title = summary?.querySelector('.fold-title');
      title?.setAttribute('role', 'heading');
      title?.setAttribute('aria-level', '3');
      if (words[sec.id]) summary?.after(h('p', { class: 'set-desc' }, words[sec.id]));
    }
    sync();
    nav.append(link);
    const view = h('section', { class: 'set-page', hidden: true, dataset: { page: page.id } },
      alone || tabs ? null : h('header', { class: 'set-head' }, h('a', { class: 'set-back', href: home }, icon('chevron', 17), 'Settings'), heading),
      ...page.secs.map((x) => x.el));
    stage.append(view);
    return [page, { link, view, heading }];
  }));
  let settle = 0;
  /** Sections above it are still loading: keep the one asked for in place until they are, or until the reader moves. @param {HTMLElement} target */
  function hold(target) {
    const at = ++settle;
    const place = () => target.scrollIntoView({ block: 'start' });
    const view = /** @type {HTMLElement} */ (target.parentElement);
    const sizes = new ResizeObserver(() => (at === settle && target.isConnected ? place() : sizes.disconnect()));
    const stop = () => {
      sizes.disconnect();
      clearTimeout(timer);
      for (const kind of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.removeEventListener(kind, stop);
    };
    const timer = window.setTimeout(stop, 3000);
    for (const kind of ['wheel', 'touchstart', 'pointerdown', 'keydown']) window.addEventListener(kind, stop, { passive: true });
    sizes.observe(view);
    place();
  }
  /** @param {string | undefined} id @param {boolean} [focus] moved by the reader, so the keyboard follows */
  const show = (id, focus = false) => {
    const page = pages.find((x) => x.id === id || x.secs.some((sec) => sec.id === id)) ?? pages[0];
    const view = views.get(page);
    if (!view) return;
    el.classList.toggle('at-menu', !id && !alone && !tabs);
    if (shown !== page) {
      shown = page;
      for (const [other, v] of views) {
        const on = other === page;
        v.view.hidden = !on;
        for (const sec of other.secs) if (sec.el.open !== on) sec.el.open = on;
        if (on) v.link.setAttribute('aria-current', 'page');
        else v.link.removeAttribute('aria-current');
      }
      move(view.view, { opacity: [0, 1] }, { duration: 0.2 });
    }
    // The first section is the top of its page already.
    const target = page.secs.slice(1).find((x) => x.id === id)?.el;
    settle++;
    if (target) hold(target);
    else if (focus) window.scrollTo({ top: 0 });
    if (focus && !(alone && !target)) (target?.querySelector('summary') ?? (id && !tabs ? view.heading : view.link)).focus({ preventScroll: true });
  };
  /** Off the screen: nothing on it loads or polls. */
  const close = () => {
    settle++;
    for (const page of pages) for (const sec of page.secs) if (sec.el.open) sec.el.open = false;
    shown = undefined;
  };
  return { el, show, close, title: () => shown?.title ?? '', has: (/** @type {string} */ id) => pages.some((x) => x.id === id || x.secs.some((sec) => sec.id === id)) };
}

/**
 * A tub's section made of cards, like Settings: a menu of pages, or one page
 * alone. What is wrong on any of its cards shows on its tab.
 * @param {string} id @param {string} ic @param {string} title @param {string} at @param {Parameters<typeof settingsPages>[0]} pages @param {Record<string, string>} [words]
 */
function cardSection(id, ic, title, at, pages, words = {}) {
  const f = fold(ic, title);
  f.el.classList.add('bare-fold');
  const parts = settingsPages(pages, words, { at, home: at + id, label: title, alone: pages.length === 1 });
  f.body.append(parts.el);
  const secs = pages.flatMap((x) => x.secs);
  const sync = () => {
    const wrong = secs.filter((x) => x.el.dataset.statusTone === 'bad' || x.el.dataset.statusTone === 'warn');
    f.status(wrong.map((x) => `${x.el.dataset.title}: ${x.el.dataset.status}`).join(' · '), wrong.some((x) => x.el.dataset.statusTone === 'bad') ? 'bad' : wrong.length ? 'warn' : 'off');
  };
  for (const sec of secs) sec.el.addEventListener('foldstatus', sync);
  return { id, el: f.el, parts };
}

/** Sections that moved into another: their addresses, in links people kept, go there. @type {Record<string, string>} */
const MOVED_SECTIONS = { metrics: 'resources', history: 'deploys', danger: 'general', away: 'general', mesh: 'addresses', disk: 'limits' };

/** Unsaved work on the page now: each says what would be lost, or nothing. @type {Set<() => string | undefined>} */
const unsavedWork = new Set();
/** What leaving the page would lose, or nothing. */
function lostWork() {
  for (const g of unsavedWork) {
    const w = g();
    if (w) return w;
  }
  return undefined;
}
window.addEventListener('beforeunload', (e) => {
  if (lostWork()) e.preventDefault();
});
/** "notes'" and "flashdeck's". @param {string} name */
const poss = (name) => (name.endsWith('s') ? `${name}'` : `${name}'s`);

/** What Settings' sections are for: the search box finds them by these too. @type {Record<string, string>} */
const SETTINGS_WORDS = {
  services: 'Ports and web addresses for each container.',
  analytics: 'Visitors, requests, errors and events across your web addresses.',
  mesh: 'Its own machine on your private network, so your other tubs reach it by name.',
  snapshots: 'Data saved before deployments and on a schedule.',
  public: 'Domains of your own, and the tunnels and proxies that carry them.',
  signin: 'How people sign in to the apps you run.',
  github: 'Deploy from a repository, and keep each tub\'s code there.',
  disks: 'Whether new tubs get a disk of their own.',
  agents: 'Let an agent deploy and manage tubs with a key of its own.',
  rules: 'How agents work here: they read these first, so they go ahead instead of stopping to ask.',
  key: 'The key scripts use. Agents should sign in instead.',
  about: 'This instance: its name, version and ports.',
  updates: 'When this instance updates itself, and to which release.',
  features: 'Turn parts of Tubs on or off.',
  account: 'How you sign in to this dashboard.',
  keys: 'Give a key once and every app that needs it gets it.',
  connect: 'Reach this machine from your other computers.',
  sharing: 'Share relays and mesh tunnels with other Tubs owners.',
  offsite: 'Save a copy of every snapshot in your own S3 bucket.',
};

/** The page of sections showing now, so moving between its sections doesn't build the page again. @type {{ key: string, show: (id: string | undefined, focus?: boolean) => void, title: () => string } | undefined} */
let sectionPage;


// ---- Motion and waiting --------------------------------------------------------
// Two rules. Nothing waits for an animation: motion.dev loads in the
// background, and until it has, things simply appear. And nothing claims a
// state it has not seen: after an action the page says what is happening
// ("Starting…") until tubd reports the result, never the old state first.

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** One strong ease-out for every move. */
const EASE = [0.23, 1, 0.32, 1];
/** motion.dev, once loaded. @type {typeof import('./vendor/motion.js') | null} */
let M = null;
import('./vendor/motion.js').then((m) => (M = m), () => undefined);

/**
 * Animates an element if motion has loaded and the reader allows motion;
 * otherwise leaves it as it is (already in its final state).
 * @param {Element | Element[] | null | undefined} el @param {Record<string, any>} frames @param {Record<string, any>} [opts]
 */
function move(el, frames, opts = {}) {
  if (!M || !el || calm() || (Array.isArray(el) && !el.length)) return;
  M.animate(el, frames, { duration: 0.22, ease: EASE, ...opts });
}
/** A list arriving: each item rises in a moment after the one before. First draws only. @param {Element[]} els */
function arrive(els) {
  if (!M || calm() || !els.length) return;
  M.animate(els, { opacity: [0, 1], transform: ['translateY(8px)', 'translateY(0)'] }, { duration: 0.32, ease: EASE, delay: M.stagger(0.03) });
}
/**
 * Puts new content in an element. The first real content (after a
 * placeholder, or into nothing) fades in once. After that, a redraw never
 * flashes: what reads the same stays still, a word or number that changed
 * rolls (the old one up and out, the new one in from below; a number that
 * fell rolls the other way), and a part that is new rises in.
 * @param {HTMLElement} el @param {...any} nodes
 */
function swap(el, ...nodes) {
  if (!renew(el, ...nodes)) move(el, { opacity: [0, 1] }, { duration: 0.18 });
}

/** Replaces an element's content, rolling what changed (see swap). Says whether there was earlier content to compare with. @param {Element} el @param {...any} nodes */
function renew(el, ...nodes) {
  const fresh = nodes.flat().filter((n) => n !== null && n !== undefined && n !== false).map((n) => (n instanceof Node ? n : document.createTextNode(String(n))));
  const before = el.querySelector('.skel') || !el.textContent?.trim() ? null : [...el.childNodes];
  el.replaceChildren(...fresh);
  if (before && M && !calm()) rollChanges(before, fresh);
  return !!before;
}

/** Who an element is, beyond its tag: a tub's tile stays that tub's tile when the order changes. @param {Node} n */
const keyOf = (n) => (n instanceof HTMLElement || n instanceof SVGElement ? `${n.tagName}.${n.getAttribute('class') ?? ''}#${n.dataset.tub ?? n.dataset.group ?? n.dataset.folder ?? n.dataset.key ?? ''}` : n.nodeType === 3 ? '#text' : `#${n.nodeType}`);

/** Walks the old and new content side by side: rolls changed words, raises new parts. @param {Node[]} was @param {Node[]} now */
function rollChanges(was, now) {
  // A roll still under way counts as the words it is rolling to.
  const a = was.map((n) => (n instanceof Element && n.classList.contains('roll') ? document.createTextNode(n.lastChild?.textContent ?? '') : n)).filter((n) => n.nodeType !== 3 || n.textContent?.trim());
  const b = now.filter((n) => n.nodeType !== 3 || n.textContent?.trim());
  if (a.length !== b.length || a.some((n, i) => keyOf(n) !== keyOf(/** @type {Node} */ (b[i])))) {
    // A different shape: keep what matches by key, raise what is new.
    /** @type {Map<string, Node[]>} */
    const left = new Map();
    for (const n of a) if (n.nodeType !== 3) left.set(keyOf(n), [...(left.get(keyOf(n)) ?? []), n]);
    for (const n of b) {
      const old = n.nodeType === 3 ? undefined : left.get(keyOf(n))?.shift();
      if (old) rollChanges([...old.childNodes], [...n.childNodes]);
      else if (n instanceof Element) move(n, { opacity: [0, 1], transform: ['translateY(4px)', 'translateY(0)'] }, { duration: 0.22 });
    }
    return;
  }
  b.forEach((n, i) => {
    const old = /** @type {Node} */ (a[i]);
    if (n.nodeType === 3) { if (old.textContent !== n.textContent) roll(/** @type {Text} */ (n), old.textContent ?? ''); }
    else rollChanges([...old.childNodes], [...n.childNodes]);
  });
}

/** Sets an element's words, rolling from the old ones when they change. @param {Element} el @param {string} text */
function setText(el, text) {
  const was = el.querySelector('.roll-in')?.textContent ?? el.textContent ?? '';
  if (was === text && !el.querySelector('.roll')) return;
  el.textContent = text;
  if (was.trim() && text.trim() && was !== text && el.firstChild && el.isConnected && M && !calm()) roll(/** @type {Text} */ (el.firstChild), was);
}

/** A copy without rolls under way: each shows only the words it rolls to. @param {Element} el */
function settled(el) {
  for (const r of el.querySelectorAll('.roll')) r.replaceWith(r.lastChild?.textContent ?? '');
  return el;
}

/** The first number in some words, if any. @param {string} s */
const numberIn = (s) => { const m = /-?\d[\d,]*(\.\d+)?/.exec(s); return m ? Number(m[0].replace(/,/g, '')) : undefined; };

/** Rolls a text from what it said to what it says now. @param {Text} t @param {string} from */
function roll(t, from) {
  if (!M) return;
  const to = t.data;
  const x = numberIn(from), y = numberIn(to);
  const dir = x !== undefined && y !== undefined && y < x ? -1 : 1;
  const out = h('span', { class: 'roll-out', 'aria-hidden': 'true' }, from);
  const into = h('span', { class: 'roll-in' }, to);
  const box = h('span', { class: 'roll' }, out, into);
  t.replaceWith(box);
  const opts = { duration: 0.34, ease: EASE };
  M.animate(out, { transform: ['translateY(0)', `translateY(${-100 * dir}%)`], opacity: [1, 0] }, opts);
  M.animate(into, { transform: [`translateY(${100 * dir}%)`, 'translateY(0)'], opacity: [0, 1] }, opts).finished.then(
    () => box.isConnected && box.replaceWith(document.createTextNode(to)),
    () => undefined,
  );
}

/** Words for something under way, with a spinner and a shimmer through the words. @param {string} text */
function pending(text) {
  return h('span', { class: 'pending', role: 'status' }, icon('loader', 15), h('span', { class: 'shimmer' }, text));
}

/** A placeholder block the shape of what is loading. @param {string} cls */
function skel(cls) {
  return h('span', { class: `skel ${cls}`, 'aria-hidden': 'true' });
}
/** Placeholder tiles while the tubs load. @param {number} [n] */
function skelTiles(n = 4) {
  return h(
    'div',
    { class: 'tiles', 'aria-busy': 'true', 'aria-label': 'Loading tubs' },
    Array.from({ length: n }, () => h('div', { class: 'tile tile-skel' }, skel('skel-mark'), h('div', { class: 'tile-main' }, skel('skel-line w-40'), skel('skel-line w-60 thin')))),
  );
}
/** Placeholder rows, for a list or a panel body. @param {number} [n] */
function skelRows(n = 3) {
  return h('div', { class: 'skel-rows', 'aria-busy': 'true', 'aria-label': 'Loading' }, Array.from({ length: n }, (_, i) => skel(`skel-line ${['w-80', 'w-60', 'w-70', 'w-40'][i % 4]}`)));
}

/**
 * Asks `check` every `every` ms until it says yes or `within` ms pass.
 * Resolves with whether it got there.
 * @param {() => Promise<boolean>} check @param {{ every?: number, within?: number }} [o]
 */
async function settle(check, o = {}) {
  const until = Date.now() + (o.within ?? 60_000);
  while (Date.now() < until) {
    if (await check().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, o.every ?? 1200));
  }
  return false;
}

/**
 * Tubs on their way somewhere after the owner asked: started, not yet
 * running; stopped, not yet stopped. Their status says so until tubd reports
 * the new state, or a minute passes.
 * @type {Map<string, { want: 'running' | 'stopped' | 'paused', label: string, until: number }>}
 */
const transit = new Map();
/** @param {Tub} tub */
function arrived(tub) {
  const t = transit.get(tub.name);
  if (!t) return true;
  const running = tub.services.some((s) => s.state === 'running' && s.health !== 'starting');
  const anyRunning = tub.services.some((s) => s.state === 'running');
  const paused = tub.services.some((s) => s.state === 'paused');
  const done = !tub.activity && (t.want === 'running' ? running && !paused : t.want === 'paused' ? paused && !anyRunning : !anyRunning && !paused);
  if (done || Date.now() > t.until) {
    transit.delete(tub.name);
    return true;
  }
  return false;
}

/** Where each run action goes, written out so test/parity.test.ts can check every one is an action. */
const RUN_PATHS = {
  start: (/** @type {string} */ n) => `/v1/tubs/${n}/start`,
  stop: (/** @type {string} */ n) => `/v1/tubs/${n}/stop`,
  pause: (/** @type {string} */ n) => `/v1/tubs/${n}/power/pause`,
  resume: (/** @type {string} */ n) => `/v1/tubs/${n}/power/resume`,
};
/** Taking a tub off the web and back, written out for the same reason. */
const WEB_PATHS = {
  pause: (/** @type {string} */ n) => `/v1/tubs/${n}/pause`,
  resume: (/** @type {string} */ n) => `/v1/tubs/${n}/resume`,
};

/**
 * Starts, stops, pauses or resumes a tub and waits until it has: the
 * caller's `redraw` runs at once (showing "Starting…", "Pausing…") and on
 * every check until tubd reports the new state.
 * @param {string} name @param {'start' | 'stop' | 'pause' | 'resume'} action @param {() => Promise<void>} redraw
 */
async function startStop(name, action, redraw) {
  const want = action === 'stop' ? 'stopped' : action === 'pause' ? 'paused' : 'running';
  const label = { start: 'Starting', stop: 'Stopping', pause: 'Pausing', resume: 'Resuming' }[action];
  transit.set(name, { want, label, until: Date.now() + 90_000 });
  await redraw().catch(() => undefined);
  try {
    await api('POST', RUN_PATHS[action](encodeURIComponent(name)));
  } catch {
    transit.delete(name); // the receipt says why
  }
  await settle(async () => {
    await redraw();
    return !transit.has(name);
  }, { every: 1000, within: 90_000 });
  transit.delete(name);
  await redraw().catch(() => undefined);
}

/**
 * Restarts a tub: stops it, then starts it, and says "Restarting…" the whole
 * way (first waiting for it to be down, then up again).
 * @param {string} name @param {() => Promise<void>} redraw
 */
async function restartTub(name, redraw) {
  const path = `/v1/tubs/${encodeURIComponent(name)}`;
  transit.set(name, { want: 'stopped', label: 'Restarting', until: Date.now() + 90_000 });
  await redraw().catch(() => undefined);
  try {
    await api('POST', `${path}/stop`);
    transit.set(name, { want: 'running', label: 'Restarting', until: Date.now() + 90_000 });
    await api('POST', `${path}/start`);
  } catch {
    transit.delete(name); // the receipt says why
  }
  await settle(async () => {
    await redraw();
    return !transit.has(name);
  }, { every: 1000, within: 90_000 });
  transit.delete(name);
  await redraw().catch(() => undefined);
}

const accountActions = document.getElementById('account-actions');
accountActions?.addEventListener('click', () => accountActions.hidePopover());

for (const item of document.querySelectorAll('.nav-item')) {
  const label = item.querySelector('span')?.textContent ?? '';
  item.setAttribute('aria-label',label);
  item.setAttribute('title',label);
}
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(/** @type {HTMLElement} */ (el).dataset.icon ?? '', 20));

// ---- Receipts -----------------------------------------------------------------

const slips = /** @type {HTMLElement} */ (document.getElementById('toasts'));
/** The last slip printed, so a message about the same action lands on it instead of on a new one. */
let lastSlip = /** @type {{ el: HTMLElement, at: number, ok?: boolean } | undefined} */ (undefined);

/** @param {Date} d */
const clock = (d) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
/** @param {number} ms */
const took = (ms) => (ms < 1000 ? `${ms} ms` : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 60_000 ? `${Math.floor(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

/**
 * Says what an action is doing: a spinner and a running clock until done()
 * settles it into a tick or a warning.
 * @param {string} what
 * @param {{ who?: string }} [opts]
 */
function printSlip(what, opts = {}) {
  const began = Date.now();
  let mark = icon('loader');
  const time = h('span', { class: 'time' });
  const el = h(
    'div',
    { class: 'toast', dataset: { tone: 'busy' }, role: 'status', title: 'Open activity', onclick: () => openReceipts() },
    mark,
    h('span', { class: 'what' }, opts.who === 'agent' ? [icon('bot', 14), ' '] : null, what),
    time,
  );
  slips.prepend(el);
  while (slips.children.length > 5) slips.lastElementChild?.remove();
  const tick = setInterval(() => (time.textContent = took(Date.now() - began)), 100);
  const entry = { el, at: Date.now(), ok: /** @type {boolean | undefined} */ (undefined) };
  lastSlip = entry;
  const tearOff = (/** @type {number} */ ms) =>
    setTimeout(() => {
      el.classList.add('out');
      el.addEventListener('animationend', () => el.remove(), { once: true });
    }, ms);
  return {
    /** @param {boolean} ok @param {string} [error] @param {number} [ms] */
    done(ok, error, ms) {
      clearInterval(tick);
      el.dataset.tone = ok ? 'ok' : 'bad';
      const settled = icon(ok ? 'check' : 'alert');
      mark.replaceWith(settled);
      mark = settled;
      const spent = ms ?? Date.now() - began;
      time.textContent = spent < 1000 ? '' : took(spent);
      if (error) el.append(h('div', { class: 'err' }, error));
      entry.ok = ok;
      entry.at = Date.now();
      tearOff(ok ? 5000 : 12_000);
    },
    remove() {
      clearInterval(tick);
      el.remove();
    },
    /** @param {string} text */
    note(text) {
      el.append(h('div', { class: 'note' }, text));
    },
  };
}

// ---- The receipts drawer: everything done here, by you or an agent ----------

let lastSeen = Number(localStorage.getItem('tubd.receipts.seen') ?? 0);
let newestId = 0;
/** @type {Receipt[]} */
let receipts = [];
const unseen = /** @type {HTMLElement} */ (document.getElementById('unseen'));

/** @param {string} iso */
function ago(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return when(iso);
}

/** @param {Receipt} r */
function receiptRow(r) {
  return h(
    'div',
    { class: 'receipt' },
    disc(r.ok ? 'ok' : 'bad', r.ok ? 'check' : 'x', 'tiny'),
    h('span', { class: 'what' }, r.summary),
    hint(
      h('span', { class: 'meta' }, icon(byWho(r.actor).ic, 13), `${r.agent ?? byWho(r.actor).word} · ${ago(r.at)} · ${took(r.ms)}`),
      noteBody({ agent: r.agent ? `Done by the agent ${r.agent}, with its own key` : 'Done by an agent, with the API key', owner: 'Done by you, in the dashboard', github: 'Set off by a push to GitHub', tubd: 'Done by tubd on its own, on a schedule' }[r.actor] ?? '', undefined, [['When', new Date(r.at).toLocaleString()], ['Took', took(r.ms)]]),
    ),
    r.error ? h('span', { class: 'err' }, r.error) : null,
  );
}

function setUnseen() {
  const fresh = receipts.filter((r) => r.id > lastSeen);
  const n = fresh.length;
  const failed = fresh.some((r) => !r.ok);
  unseen.hidden = n === 0;
  unseen.textContent = n > 99 ? '99+' : String(n);
  // A count of new entries is grey; red only when one of them failed.
  unseen.dataset.tone = failed ? 'bad' : 'off';
  unseen.title = failed ? 'Something failed' : `${n} new`;
}

/** New receipts since the last look. Agents' work prints a slip, so it is seen as it happens. */
async function pullReceipts() {
  /** @type {Receipt[] | undefined} */
  const fresh = await api('GET', `/v1/activity?after=${newestId}`).catch(() => undefined);
  if (!fresh?.length) return;
  const first = newestId === 0;
  receipts = [...fresh, ...receipts].slice(0, 500);
  newestId = Math.max(newestId, ...fresh.map((r) => r.id));
  if (!first) {
    if (fresh.some((r) => r.feature)) void pullFeatures();
    for (const r of [...fresh].reverse()) {
      if (r.actor !== 'agent') continue;
      printSlip(r.summary, { who: 'agent' }).done(r.ok, r.error, r.ms);
    }
  }
  setUnseen();
}

/** The top bar says what is under way right now, by anyone: a deploy an agent or a push set off shows wherever you are. */
const busyChip = /** @type {HTMLAnchorElement} */ (document.getElementById('busy'));
let busyTicks = 0;
async function pullBusy() {
  /** @type {Tub[] | null | undefined} */
  const tubs = await api('GET', '/v1/tubs').catch(() => undefined);
  if (!tubs) return;
  const busy = tubs.filter((t) => t.activity);
  busyChip.hidden = !busy.length;
  if (!busy.length) return;
  const one = busy.length === 1 ? busy[0] : undefined;
  const words = one ? `${(one.activity ?? '').replace(/^./, (c) => c.toUpperCase())} ${one.name}` : `${busy.length} tubs busy`;
  busyChip.href = one ? `#/tub/${encodeURIComponent(one.name)}` : '#/tubs';
  busyChip.title = busy.map((t) => `${t.name}: ${t.activity}`).join('\n');
  busyChip.replaceChildren(icon('loader', 15), h('span', {}, words));
}

function openReceipts() {
  const list = h('div', { class: 'list' });
  const draw = () =>
    list.replaceChildren(
      ...(receipts.length
        ? receipts.map(receiptRow)
        : [h('p', { class: 'muted small', style: 'padding: 16px 8px' }, 'Nothing yet. Every change you or an agent makes shows up here.')]),
    );
  const d = h('dialog', { class: 'drawer', 'aria-label': 'Activity' });
  d.append(
    h(
      'header',
      {},
      h('div', {}, h('h2', {}, 'Activity'), h('p', { class: 'muted small' }, 'Every change here, by you or an agent.')),
      iconBtn('x', 'Close', { class: 'btn-quiet', onclick: () => d.close() }),
    ),
    list,
  );
  d.addEventListener('click', (e) => e.target === d && d.close()); // a click on the backdrop
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  draw();
  d.showModal();
  lastSeen = newestId;
  localStorage.setItem('tubd.receipts.seen', String(lastSeen));
  setUnseen();
  pullReceipts().then(draw);
}

document.getElementById('goto')?.addEventListener('click', () => openGoTo());
document.getElementById('receipts')?.addEventListener('click', openReceipts);

/**
 * A message for the person. Said right after a receipt for the same action,
 * it is added to that receipt; otherwise it prints as a slip of its own.
 * @param {string} text @param {'ok' | 'bad'} [tone]
 */
function toast(text, tone = 'ok') {
  const recent = lastSlip && Date.now() - lastSlip.at < 2500 && lastSlip.el.isConnected && lastSlip.ok === (tone === 'ok');
  if (recent && lastSlip) {
    if (!lastSlip.el.querySelector('.err')?.textContent?.includes(text)) lastSlip.el.append(h('div', { class: tone === 'ok' ? 'note' : 'err' }, text));
    return;
  }
  const slip = printSlip(text);
  slip.done(tone === 'ok');
}

/** @param {unknown} err @returns {HTMLElement} */
function errorBox(err) {
  const e = err instanceof ApiError ? err : new ApiError(0, String(/** @type {any} */ (err)?.message ?? err));
  return h(
    'div',
    { class: 'form-error', role: 'alert' },
    e.message,
    e.issues?.length
      ? h('ul', {}, e.issues.map((i) => h('li', {}, `${i.level}${i.service ? ` in ${i.service}` : ''}: ${i.message}`)))
      : null,
  );
}

/** @param {string} iso */
function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * A summary of a tub's state from its services.
 * One-shot services (a restore that ran and exited 0) count as fine.
 * @param {Tub} tub
 * @returns {{ label: string, tone: 'ok' | 'warn' | 'bad' | 'busy' | 'paused' | 'off', icon: string }}
 */
function tubStatus(tub) {
  if (!arrived(tub)) return { label: `${transit.get(tub.name)?.label}…`, tone: 'busy', icon: 'loader' };
  if (tub.activity) return { label: tub.activity[0].toUpperCase() + tub.activity.slice(1), tone: 'busy', icon: 'loader' };
  if (tub.setup?.failed) return { label: 'Couldn’t start', tone: 'bad', icon: 'alert' };
  if (tub.setup?.hold) return { label: 'Needs setup', tone: 'warn', icon: 'alert' };
  const s = tub.services;
  const running = s.filter((x) => x.state === 'running');
  // Paused: frozen with its memory (docker pause), not stopped.
  if (s.some((x) => x.state === 'paused') && !running.length) return { label: 'Paused', tone: 'paused', icon: 'pause' };
  if (!running.length && s.some((x) => x.state === 'restarting')) return { label: 'Restarting', tone: 'warn', icon: 'alert' };
  if (!s.length || !running.length) return { label: 'Stopped', tone: 'off', icon: 'stop' };
  if (running.some((x) => x.health === 'unhealthy')) return { label: 'Unhealthy', tone: 'bad', icon: 'alert' };
  if (s.some((x) => x.state === 'restarting' || (x.state === 'exited' && x.exitCode !== 0))) return { label: 'Needs attention', tone: 'warn', icon: 'alert' };
  if (running.some((x) => x.health === 'starting')) return { label: 'Starting', tone: 'warn', icon: 'loader' };
  return { label: 'Running', tone: 'ok', icon: 'check' };
}

/** The container that puts a tub on the private network (src/override.ts, MESH_SERVICE): tubd's, not the owner's. */
const MESH_SERVICE = 'tubd-mesh';
/** The services the owner's compose.yaml has. @param {Tub} tub */
const ownServices = (tub) => tub.services.filter((s) => s.service !== MESH_SERVICE);

/**
 * One service: its tone, and words only when something is worth saying.
 * @param {Service | undefined} s
 * @returns {{ tone: 'ok' | 'warn' | 'bad' | 'paused' | 'off', text?: string }}
 */
function serviceStatus(s) {
  if (!s) return { tone: 'off', text: 'Not created' };
  if (s.state === 'running') {
    if (s.health === 'unhealthy') return { tone: 'bad', text: 'Unhealthy' };
    if (s.health === 'starting') return { tone: 'warn', text: 'Starting' };
    return { tone: 'ok' };
  }
  if (s.state === 'exited') return s.exitCode === 0 ? { tone: 'off', text: 'Finished' } : { tone: 'bad', text: `Stopped with an error (${s.exitCode})` };
  if (s.state === 'restarting') return { tone: 'bad', text: 'Keeps restarting' };
  if (s.state === 'paused') return { tone: 'paused', text: 'Paused' };
  return { tone: 'off', text: s.state[0].toUpperCase() + s.state.slice(1) };
}

// ---- Polling ----------------------------------------------------------------

/** @type {number | undefined} */
let pollTimer;
/** @type {(() => void) | undefined} */
let overviewCleanup;
/** @param {() => Promise<void>} fn */
function poll(fn) {
  if (pollTimer !== undefined) clearInterval(pollTimer);
  pollTimer = window.setInterval(() => {
    if (!away && !document.hidden && !document.querySelector('dialog[open]')) fn().catch(() => undefined);
  }, POLL_MS);
}
function stopPolling() {
  overviewCleanup?.();
  overviewCleanup = undefined;
  if (pollTimer !== undefined) clearInterval(pollTimer);
  pollTimer = undefined;
}

// ---- Sign-in and setup ------------------------------------------------------

/** The admin screen and the wizard share the dashboard's sailor. @param {HTMLElement} [steps] */
function setupRail(steps) {
  const mascot = h('div', { class: 'setup-sea', 'aria-hidden': 'true' }, h('img', { src: '/brands/sailor.png', alt: '' }));
  return h('div', { class: 'setup-rail' }, brandLarge(), steps ?? null, mascot);
}

function brandLarge() {
  return h(
    'div',
    { class: 'brand' },
    h('span', { class: 'app-name app-shebang' }, 'shebang', h('span', { class: 'suffix' }, '!')),
    h('span', { class: 'brand-sub' }, 'tub', h('span', { class: 'brand-s' }, 's')),
    h('span', { class: 'brand-beta' }, 'Beta'),
  );
}

/** Whether sherlock will send people back to this address (https, or this machine itself). */
function shebangHere() {
  return location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
}

/**
 * The Sign in with shebang button: a plain link, since the whole page goes to
 * sherlock and comes back signed in.
 * @param {'setup' | 'login' | 'link'} mode @param {string} label
 */
function shebangButton(mode, label) {
  if (!shebangHere()) {
    return h(
      'div',
      {},
      h('button', { class: 'btn btn-shebang', type: 'button', disabled: true }, label),
      h('p', { class: 'note' }, 'shebang only signs people in on https or on this machine itself. Open the dashboard at its Tailscale or public https address to use it.'),
    );
  }
  const q = new URLSearchParams({ mode, origin: location.origin });
  return h(
    'a',
    { class: `btn ${mode === 'link' ? '' : 'btn-primary btn-shebang'}`, href: `/v1/owner/shebang/start?${q}` },
    mode === 'link' ? label : [h('img', { class: 'btn-mark', src: '/brands/shebang.svg', alt: '', width: 20, height: 20 }), h('span', {}, 'Sign in with'), h('span', { class: 'app-name app-shebang' }, 'shebang', h('span', { class: 'suffix' }, '!'))],
  );
}


/** Where sherlock's embedded sign-in lives, as GET /v1/setup says; until it has, shebang's own. */
let sherlockOrigin = 'https://auth.shebang.pro';

/** The embedded sign-in, dressed like the dashboard: dark, Archivo, pill buttons, the white primary button, no panel of its own. */
const SHERLOCK_THEME = {
  layout: 'plain', mode: 'dark', font: 'archivo', size: 'md', controls: 'pill', fieldRadius: 8, heading: 'hide', border: 'off', shadow: 'none',
  bg: 'transparent', accent: '#f7f3f1', accentText: '#181414', field: '#0f0d0d', text: '#f7f3f1', muted: '#c6bebb', label: '#f7f3f1', danger: '#ff7a66',
};

/**
 * Sign in with shebang, inside the page: sherlock's own sign-in in a frame
 * (the password never touches the dashboard), themed like it. Until sherlock
 * says it is ready, a placeholder its shape; if it can't load, why, and the
 * old way (the whole page goes to shebang and back).
 * @param {'setup' | 'login' | 'link'} mode
 */
function shebangEmbed(mode) {
  if (!shebangHere()) return shebangButton(mode, 'Sign in with shebang');
  const holder = h('div', { class: 'sherlock-frame' });
  const placeholder = h('div', { class: 'sherlock-skel', 'aria-hidden': 'true' }, skel('skel-pill'), skel('skel-line w-30 thin'), skel('skel-field'), skel('skel-line w-30 thin'), skel('skel-field'), h('div', { class: 'sherlock-skel-row' }, skel('skel-pill half'), skel('skel-pill half')));
  const status = h('p', { class: 'sr-only', role: 'status' }, 'Loading the shebang sign-in');
  const fallback = h('div', { class: 'sherlock-fallback', hidden: true });
  const el = h('div', { class: 'sherlock-embed loading' }, placeholder, holder, fallback, status);
  let settled = false;
  /** @param {string} why */
  const fail = (why) => {
    if (settled) return;
    settled = true;
    el.classList.remove('loading');
    holder.hidden = true;
    placeholder.remove();
    status.textContent = 'The shebang sign-in did not load';
    fallback.hidden = false;
    const again = h('button', { class: 'linkish', type: 'button', onclick: () => el.replaceWith(shebangEmbed(mode)) }, 'Try again.');
    fallback.replaceChildren(h('p', { class: 'muted small' }, icon('alert', 14), ` ${/[.!?]$/.test(why) ? why : `${why},`} `, again), shebangButton(mode, mode === 'link' ? 'Link it on shebang instead' : 'Sign in with shebang'));
  };
  const words = { setup: 'Continue with shebang!', login: 'Sign in with shebang!', link: 'Link my shebang account' };
  import('./vendor/sherlock.js').then(({ mountSherlock }) => {
    // purpose, not mode: the theme's own mode (dark) is added to the same address.
    const q = new URLSearchParams({ purpose: mode, origin: location.origin });
    const s = mountSherlock(holder, {
      src: `/v1/owner/shebang/embed?${q}`,
      origin: sherlockOrigin,
      theme: {
        ...SHERLOCK_THEME, buttonText: words[mode],
        ...(mode === 'setup' ? {
          size: 'lg', fieldRadius: 14, field: '#050505', border: '#3a3a3a',
          accent: '#f5f5f2', accentText: '#050505', text: '#f5f5f2', label: '#edeeef', muted: '#bec1c6',
        } : {}),
      },
      minHeight: 0,
      title: 'Sign in with shebang',
      onReady: () => {
        if (settled) return;
        settled = true;
        placeholder.remove();
        el.classList.remove('loading');
        status.textContent = 'The shebang sign-in is ready';
        move(holder, { opacity: [0, 1] }, { duration: 0.2 });
      },
      onError: (message) => fail(message ? `shebang says: ${message}` : 'shebang could not show its sign-in.'),
    });
    // Still on the dashboard's own address after loading: tubd answered with why it could not start (the frame never reached shebang).
    s.frame.addEventListener('load', () => {
      try {
        if (s.frame.contentWindow?.location.origin === location.origin) fail(s.frame.contentDocument?.body?.textContent?.trim() || 'tubd could not start the sign-in.');
      } catch {
        // shebang's page: not ours to read, as it should be
      }
    });
    setTimeout(() => fail('The shebang sign-in did not load. Your network may block it.'), 15_000);
  }, () => fail('The sign-in helper did not load.'));
  return el;
}

/** Links a shebang account to the owner, in a dialog with the embedded sign-in. */
async function linkDialog() {
  const st = await api('GET', '/v1/setup').catch(() => undefined);
  if (st?.embed) sherlockOrigin = st.embed;
  const d = dialog((close) => [
    h('h2', {}, 'Link Shebang account'),
    shebangEmbed('link'),
    h('div', { class: 'actions' }, ),
  ]);
  d.classList.add('link-dialog');
}

/** Shebang or a local account, side by side, for the (i) on the sign-in screens. */
function servicesInfo() {
  /** @param {string} tone @param {string} ic @param {(string | Node)[]} title @param {string[]} points */
  const way = (tone, ic, title, points) =>
    h('section', { class: 'way' }, tone === 'brand' ? h('span', { class: 'disc disc-brand' }, h('img', { src: '/brands/shebang.svg', alt: '', width: 24, height: 24 })) : disc(tone, ic), h('div', {}, h('h3', {}, ...title), h('ul', {}, ...points.map((p) => h('li', {}, p)))));
  dialog((close) => [
    h('h2', {}, 'Sign-in options'),
    h(
      'div',
      { class: 'ways' },
      way('brand', 'zap', ['With ', h('span', { class: 'app-name app-shebang' }, 'shebang', h('span', { class: 'suffix' }, '!'))], [
        'Sign in with your shebang account.',
        'Your tubs can use Shebang services.',
      ]),
      way('off', 'home', ['Local account'], [
        'Sign in with a local username and password.',
        'No Shebang account or hosted services.',
      ]),
    ),
    h(
      'p',
      { class: 'ways-free' },
      icon('refresh', 16),
      h('span', {}, h('strong', {}, 'Switch in Settings.'), ' Turning off Shebang services may stop apps that need them.'),
    ),
  ]);
}

/**
 * The instance's picture on the sign-in page, so people can tell their
 * instances apart: Tubbie for now (blue on a beta build), an image (src) once
 * instances can have one of their own.
 * @param {string} _name @param {string} [src]
 */
function instanceMark(_name, src) {
  return h('span', { class: 'inst-mark' }, h('img', { src: src ?? '/favicon.svg', alt: '', width: 56, height: 56 }));
}

/**
 * The page around a sign-in card: the brand, a title (with the instance's
 * picture, once set up, or an (i) for Shebang services when they are
 * offered), and the card.
 * @param {string} title @param {boolean} info @param {HTMLElement} card @param {Node} [mark]
 */
function authPage(title, info, card, mark) {
  render(
    h(
      'section',
      { class: `auth${mark ? ' auth-centered' : ''}`, dataset: { grow: 'grass' } },
      brandLarge(),
      h('div', { class: `auth-head${mark ? ' auth-head-mark' : ''}` }, mark ?? null, h('h1', {}, title), info ? iconBtn('info', 'About Shebang services', { class: 'btn-quiet', 'data-tip': undefined, title: 'About Shebang services', onclick: servicesInfo }) : null),
      card,
    ),
  );
  atDoor(true);
}

/**
 * The dashboard left the address this page came through (its domain was
 * disconnected, or another domain became the main one): this page stops
 * working, so say where the dashboard is now, with a button to go there.
 * @param {string | undefined} host its new address; undefined when no domain is left to carry it
 */
function showMoved(host) {
  stopPolling();
  chrome(false);
  const card = h('div', { class: 'auth-body moved' });
  authPage(host ? 'The dashboard has moved' : 'The dashboard is off the internet', false, card, instanceMark(''));
  const was = location.hostname;
  card.append(
    ...(host
      ? [
          h('p', { class: 'lead' }, `${was} no longer opens this dashboard. It is now at:`),
          h('code', { class: 'moved-host' }, host),
          h('p', { class: 'muted small' }, 'It can take a minute to start answering there, and you sign in again on the new address.'),
          h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: `https://${host}/` }, `Go to ${host}`)),
        ]
      : [h('p', { class: 'lead' }, `${was} no longer opens this dashboard, and no other domain is connected to carry it. It opens on your network, and an agent with the instance API key still reaches it.`)]),
  );
}

/**
 * The owner switched off the tunnel this page came through: say where the
 * dashboard still opens, with a button to go there.
 * @param {string} name @param {{ url: string, host: string }} to
 */
function showOff(name, to) {
  stopPolling();
  chrome(false);
  const card = h('div', { class: 'auth-body moved' });
  authPage(`${name} is off`, false, card, instanceMark(''));
  card.append(h('p', { class: 'lead' }, `You can still open Tubs at ${to.host}.`),
    h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: to.url }, `Go to ${to.host}`)));
}

/**
 * One way to sign in at a time: shebang, or a local account. A text button
 * under the card switches between them.
 * @param {HTMLElement} card @param {{ shebang: () => Node[], local: () => Node[], focus: () => void }} ways @param {'shebang' | 'local'} first
 */
function oneWay(card, ways, first) {
  /** @param {'shebang' | 'local'} way */
  const show = (way) => {
    const other = way === 'shebang' ? 'local' : 'shebang';
    card.replaceChildren(
      ...ways[way](),
      h(
        'button',
        { class: 'switch', type: 'button', onclick: () => (show(other), other === 'local' && ways.focus()) },
        other === 'local' ? 'Use a local account instead' : ['Use ', h('span', { class: 'app-name app-shebang' }, 'shebang', h('span', { class: 'suffix' }, '!')), ' instead'],
      ),
    );
  };
  show(first);
}

/**
 * The sign-in page, titled with the instance's name.
 * @param {{ methods?: Methods, name?: string, desktopHost?: boolean, controller?: string }} [setup] what GET /v1/setup said, if it was just asked
 */
async function showSignIn(setup) {
  document.querySelectorAll('dialog[open]').forEach(d => /** @type {HTMLDialogElement} */ (d).close());
  stopPolling();
  chrome(false);
  const st = setup ?? (await api('GET', '/v1/setup').catch(() => undefined));
  homeProfile = undefined;
  homeName = st?.name ?? '';
  pageTitle('Sign in');
  if (st?.embed) sherlockOrigin = st.embed;
  const m = /** @type {Methods} */ (st?.methods ?? { password: true, sherlock: false });
  const error = h('div');
  const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Sign in');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        submit.disabled = true;
        error.replaceChildren();
        try {
          await api('POST', '/v1/session', { username: user.value, password: pass.value });
          start();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
          pass.select();
        }
      },
    },
    error,
    h('label', { class: 'field' }, h('span', {}, 'Username'), user),
    h('label', { class: 'field' }, h('span', {}, 'Password'), pass),
    h('div', { class: 'actions' }, submit),
  );
  const card = h('div', { class: 'auth-body' });
  authPage(st?.name ?? 'Sign in', false, card, st?.name ? instanceMark(st.name) : undefined);
  if (m.desktop && !m.password) {
    const here = document.documentElement.dataset.tubsOwned === 'true';
    card.append(identityCard(icon('laptop', 24), 'Tubs Desktop', here
      ? 'Choose Sign in at the top of this window to use this computer’s profile.'
      : 'Open Tubs Desktop on this computer to sign in.'));
    if (m.sherlock) card.append(shebangEmbed('login'));
  } else if (m.sherlock && m.password) oneWay(card, { shebang: () => [shebangEmbed('login')], local: () => [form], focus: () => user.focus() }, 'shebang');
  else card.append(m.sherlock ? shebangEmbed('login') : form);
  card.after(h('button', { class: 'linkish auth-forgot', type: 'button', onclick: () => showRecovery(st) }, m.desktop ? 'Recover access' : m.sherlock ? 'Can\'t sign in?' : 'Forgot password?'));
  if (m.password && !m.sherlock) user.focus();
}

/**
 * Forgot password (or shebang is down): a one-time code from the machine, made
 * by `recover` in tubd's container or printed in its logs, sets up a local
 * account. Only someone with the machine can finish, which is the point.
 * @param {{ methods?: Methods, name?: string, desktopHost?: boolean, controller?: string }} [st]
 */
function showRecovery(st) {
  pageTitle('Recover access');
  const card = h('div', { class: 'auth-body recovery' });
  authPage('Recover access', false, card, st?.name ? instanceMark(st.name) : undefined);
  const back = () => h('button', { class: 'switch', type: 'button', onclick: () => showSignIn(st) }, 'Back to sign in');
  const desktop = st?.desktopHost || st?.methods?.desktop;
  const controller = st?.controller && /^[0-9a-f]{12}$/.test(st.controller) ? st.controller : '';
  const where = desktop ? (controller ? 'Docker Desktop → Containers → ' + controller + ' → Logs'
    : 'On the host, open Docker Desktop → Containers → tubs-desktop → Logs.') : '';
  const ask = () => {
    const error = h('div');
    const have = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => enter() }, 'Enter the code');
    const go = h('button', { class: desktop ? 'btn btn-primary' : 'linkish', type: 'button' }, desktop ? 'Send code to Docker logs' : 'Print a code in the logs instead');
    if (desktop) have.className = 'linkish';
    go.addEventListener('click', async () => {
      error.replaceChildren();
      go.disabled = true;
      try {
        /** @type {{ expiresAt: string }} */
        const r = await api('POST', '/v1/recovery');
        enter(r.expiresAt);
      } catch (err) {
        error.replaceChildren(errorBox(err));
        go.disabled = false;
      }
    });
    card.replaceChildren(
      h('p', { class: 'lead' }, desktop ? 'Send a one-time code to this computer’s Docker logs to set a new password.'
        : 'Run this command on the machine that hosts Tubs to get a one-time code.'),
      desktop ? h('div', { class: 'recovery-where' }, where,
        controller ? h('div', {}, h('code', {}, 'docker logs ' + controller)) : null)
        : h('div', { class: 'recovery-where' }, icon('terminal', 16), ' ', h('code', {}, 'docker compose exec tubd recover')),
      error,
      h('div', { class: 'actions recovery-go' }, desktop ? go : have),
      h('p', { class: 'recovery-logs' }, desktop ? have : go, desktop ? null : h('code', {}, 'docker compose logs tubd')),
      back(),
    );
  };

  /** @param {string} [expiresAt] when a code printed in the logs stops working */
  const enter = (expiresAt) => {
    const error = h('div');
    const code = h('input', { type: 'text', name: 'code', autocomplete: 'one-time-code', required: true, placeholder: 'XXXX-XXXX', spellcheck: false, class: 'recovery-code' });
    const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true, pattern: '[A-Za-z0-9._@\\-]{1,64}' });
    const pass = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', required: true, minLength: 10 });
    const again = h('input', { type: 'password', name: 'again', autocomplete: 'new-password', required: true });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Switch to password');
    const until = expiresAt ? new Date(expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          error.replaceChildren();
          if (pass.value !== again.value) return error.replaceChildren(errorBox(new ApiError(400, 'the passwords do not match')));
          submit.disabled = true;
          try {
            await api('POST', '/v1/recovery/finish', { code: code.value, username: user.value, password: pass.value });
            toast('Signed in with your new local account');
            start();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            submit.removeAttribute('aria-busy');
          }
        },
      },
      until ? h('p', { class: 'recovery-sent' }, icon('check', 16), `Code sent. Expires at ${until}.`) : null,
      until && desktop ? h('div', { class: 'recovery-where' }, where) : null,
      error,
      h('label', { class: 'field' }, h('span', {}, 'Recovery code'), code),
      h('label', { class: 'field' }, h('span', {}, 'Username'), user),
      h('label', { class: 'field' }, h('span', {}, 'New password'), pass, h('span', { class: 'hint' }, 'At least 10 characters.')),
      h('label', { class: 'field' }, h('span', {}, 'New password again'), again),
      h(
        'p',
        { class: 'note recovery-note' },
        'This replaces all sign-in methods with a password and signs everyone out. ' +
          'If connected, this machine leaves Fleet and loses its shared connections. Account tunnels close if it was your last connected machine.',
      ),
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-quiet', type: 'button', onclick: ask }, 'Back'), submit),
    );
    card.replaceChildren(form, back());
    code.focus();
  };
  ask();
}

/** @param {boolean} shebang whether this tubd offers Sign in with shebang */
function showSetup(shebang) {
  pageTitle('Set up');
  stopPolling();
  chrome(false);
  const error = h('div');
  const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true, pattern: '[A-Za-z0-9._@\\-]{1,64}' });
  const pass = h('input', { type: 'password', name: 'password', autocomplete: 'new-password', required: true, minLength: 10 });
  const again = h('input', { type: 'password', name: 'again', autocomplete: 'new-password', required: true });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Create account', icon('back', 17));
  /** @param {string} label @param {HTMLInputElement} input @param {string} placeholder */
  const field = (label, input, placeholder) => {
    input.placeholder = placeholder;
    input.id = 'setup-' + input.name;
    const secret = input === again ? 'password confirmation' : 'password';
    const reveal = input.type === 'password' ? iconBtn('eye', 'Show ' + secret, { class: 'btn-quiet' }) : null;
    reveal?.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      reveal.replaceChildren(icon(show ? 'eye-off' : 'eye'));
      reveal.dataset.tip = (show ? 'Hide ' : 'Show ') + secret;
      reveal.setAttribute('aria-label', reveal.dataset.tip);
    });
    return h('div', { class: 'admin-field' },
      h('label', { for: input.id }, label),
      h('div', { class: 'admin-input' }, icon(reveal ? 'lock' : 'user', 18), input, reveal));
  };
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        if (pass.value !== again.value) return error.replaceChildren(errorBox(new ApiError(400, 'the passwords do not match')));
        submit.disabled = true;
        try {
          await api('POST', '/v1/setup', { username: user.value, password: pass.value });
          start();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
        }
      },
    },
    error,
    field('Username', user, 'Choose a username'),
    field('Password', pass, 'At least 10 characters'),
    field('Confirm password', again, 'Repeat your password'),
    h('div', { class: 'actions' }, submit),
  );

  // Signing in to the dashboard with shebang is part of how it works, not a Shebang service: nothing to agree to here.
  const withShebang = () => [shebangEmbed('setup')];

  const card = h('div', { class: 'auth-body' });
  document.body.classList.add('onboarding');
  const info = shebang ? iconBtn('info', 'About Shebang services', { class: 'btn-quiet', onclick: servicesInfo }) : null;
  render(h('section', { class: 'setup-shell setup-admin' }, setupRail(),
    h('div', { class: 'setup-page' },
      h('div', { class: 'auth-head' }, h('h1', {}, 'Create your admin account'), info), card)));
  if (shebang) oneWay(card, { shebang: withShebang, local: () => [form], focus: () => user.focus() }, shebangHere() ? 'shebang' : 'local');
  else card.append(form);
  if (!shebang || !shebangHere()) user.focus();
}

// ---- Tub list ---------------------------------------------------------------

/** Starts or stops a tub. @param {string} tub @param {'start' | 'stop'} action */
async function act(tub, action) {
  try {
    await api('POST', RUN_PATHS[action](encodeURIComponent(tub)));
  } catch {
    // the toast says why
  }
}

/** Opens in a new tab. @param {string} href @param {Record<string, any>} props @param {...any} children */
function out(href, props, ...children) {
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', ...props }, ...children);
}

const bare = (/** @type {string} */ url) => url.replace(/^https?:\/\//, '');

/** Tags that change where a tub is listed. */
const CORE = 'core';
/** A starred tub is first on the dashboard. */
const STAR = 'starred';
const HIDDEN = 'hidden';
/** The group every core tub (and tubd's own containers) sits in. */
const CORE_GROUP = 'tubs core';
// Sorting never depends on health, transit or service state.
/** @param {Tub} x @param {Tub} y */
function byName(x, y) { return x.name.localeCompare(y.name); }
/** @typedef {{ order: Record<string, string[]>, open: string[], colors?: Record<string, string> }} PageOrder */
/**
 * The order of the tiles, the folders kept open as sections and the folders'
 * colors, from tubd, so every browser shows the same page. A folder's key is `folder:<name>`.
 * @type {PageOrder}
 */
let pageOrder = { order: {}, open: [] };
/** Counts changes made here: an answer asked for before one is out of date. */
let orderRev = 0;
/** @param {string} name */
const folderKey = (name) => `folder:${name}`;

async function loadPageOrder() {
  const rev = orderRev;
  /** @type {PageOrder | null} */
  const got = await api('GET', '/v1/tubs-order').catch(() => null);
  if (!got || rev !== orderRev) return;
  pageOrder = got;
  // The order used to live in the browser. The first one to call hands it over.
  const old = 'tubs.order.';
  for (const k of Object.keys(localStorage).filter((x) => x.startsWith(old))) {
    const place = k.slice(old.length);
    const scope = place === `folder.${CORE_GROUP}` ? 'core' : place.replace(/^folder\./, 'folder:');
    try {
      const list = JSON.parse(localStorage.getItem(k) || '[]');
      localStorage.removeItem(k);
      if (Array.isArray(list) && list.length && !pageOrder.order[scope]) await saveOrder(scope, list.filter((x) => typeof x === 'string'), true);
    } catch { /* nothing to hand over */ }
  }
}

/** @param {string} scope @param {string[]} list @param {boolean} [quiet] */
async function saveOrder(scope, list, quiet) {
  orderRev++;
  if (scope === 'open') pageOrder.open = list;
  else pageOrder.order[scope] = list;
  try {
    await api('PUT', '/v1/tubs-order', { scope, order: list });
  } catch {
    if (!quiet) toast('Could not save the new order', 'bad');
  } finally {
    orderRev++;
  }
}

/**
 * Tubs, and folders by their key, in the order saved for a place: a new
 * folder goes first and a new tub last.
 * @template {{ name: string }} T @param {string} scope @param {T[]} items @returns {T[]}
 */
function sortedBy(scope, items) {
  const rank = new Map((pageOrder.order[scope] ?? []).map((name, i) => [name, i]));
  const at = (/** @type {T} */ x) => rank.get(x.name) ?? (x.name.startsWith('folder:') ? -1 : 1e6);
  return items.sort((a, b) => at(a) - at(b) || a.name.localeCompare(b.name));
}

/** Puts a tub in a folder, or takes it out (null). @param {string} tub @param {string | null} folder */
const putInFolder = (tub, folder) => api('PUT', `/v1/tubs/${encodeURIComponent(tub)}/organize`, { group: folder });

/** What a dragged tub would join if it were let go now. @typedef {{ el: HTMLElement, folder?: string, tub?: string, out?: boolean }} Joins */
/**
 * Hold a tile to lift it, then drag it to a new place. A tub let go on a
 * folder goes in; on another tub, the two make a folder; outside its own
 * folder, it comes out.
 * @param {HTMLElement} grid
 * @param {() => string} scope which order this is: main, hidden, core or folder:<name>
 * @param {() => Promise<void>} changed draws again after a tub changed folder
 */
function sortableTubs(grid, scope, changed) {
  grid.classList.add('sortable-tubs');
  const every = ':is(.tile[data-tub], .folder-tile)';
  const tiles = () => /** @type {HTMLElement[]} */ ([...grid.querySelectorAll(every)]);
  const keyOfTile = (/** @type {HTMLElement} */ t) => t.dataset.tub ?? folderKey(t.dataset.folder ?? '');
  /** The folder these tubs are in, if they are in one. */
  const inside = () => (scope().startsWith('folder:') ? scope().slice(7) : null);
  /** @type {HTMLElement|null} */
  let picked = null;
  /** @type {HTMLElement|null} */
  let floating = null;
  /** @type {HTMLElement|null} */
  let previous = null;
  /** @type {Joins | null} */
  let over = null;
  /** The tile under the dragged one, and since when. @type {{ to: HTMLElement, zone: string, since: number } | null} */
  let wait = null;
  let originalIndex = -1;
  let timer = 0, frame = 0, pointer = -1, x = 0, y = 0, left = 0, top = 0, moved = false;
  const dialog = grid.closest('dialog');
  const done = btn('check','Done',{class:'btn btn-primary finish-arranging', onclick:finish});
  const tile = (/** @type {EventTarget|null} */ node) => node instanceof Element ? /** @type {HTMLElement|null} */ (node.closest(every)) : null;
  function save() {
    const list = tiles().map(keyOfTile);
    if (scope() !== 'main') return void saveOrder(scope(), list);
    // Folders and tubs are two grids in one order, folders first.
    const folders = !!tiles()[0]?.dataset.folder;
    const others = (pageOrder.order.main ?? []).filter((x) => x.startsWith('folder:') !== folders);
    void saveOrder('main', folders ? [...list, ...others] : [...others, ...list]);
  }
  // Measure the layout slots independently of the ongoing slide and wiggle animations.
  /** @param {HTMLElement} from @param {HTMLElement} to */
  function shift(from,to) {
    if (from === to) return;
    const list = tiles();
    const before = list.map(t => t.getBoundingClientRect());
    if (list.indexOf(from) < list.indexOf(to)) to.after(from);
    else to.before(from);
    if (calm()) return;
    list.forEach((t,i) => {
      if (t === from && floating) return;
      t.getAnimations().filter(a => a.id === 'slide-tub').forEach(a => a.cancel());
      const after = t.getBoundingClientRect();
      const dx = before[i].x-after.x, dy = before[i].y-after.y;
      if (Math.abs(dx)+Math.abs(dy)>2) t.animate([
        {transform:`translate(${dx}px,${dy}px)`}, {transform:'none'}
      ],{id:'slide-tub',duration:265,easing:'cubic-bezier(.2,.85,.28,1)'});
    });
  }
  function follow() {
    if (!floating || !picked) return;
    const rect = grid.getBoundingClientRect();
    // In a single column, keep the full card on screen as the finger drifts.
    const single = rect.width < floating.offsetWidth * 2;
    const px = single ? rect.left : x-left;
    floating.style.translate = `${px}px ${y-top}px`;
    consider();
  }
  /** Marks what the tub would join, or clears the mark. @param {Joins | null} next */
  function mark(next) {
    if (over?.el === next?.el && over?.out === next?.out) return;
    over?.el.classList.remove('joining');
    over = next;
    if (next && !next.out) next.el.classList.add('joining');
    floating?.classList.toggle('joins', !!next);
    if (floating) {
      if (next?.out) floating.dataset.note = 'Drop to remove from folder';
      else delete floating.dataset.note;
    }
  }
  /** What the pointer is over outside this grid. @returns {Joins | null} */
  function elsewhere() {
    const mine = inside();
    if (dialog) {
      const box = dialog.getBoundingClientRect();
      return mine !== null && (x < box.left || x > box.right || y < box.top || y > box.bottom) ? { el: dialog, out: true } : null;
    }
    // A folder is smaller than the card, so the pointer decides, where the card shrinks to.
    const at = document.elementFromPoint(x, y);
    if (!at || grid.contains(at)) return null;
    const place = /** @type {HTMLElement | null} */ (at.closest('.folder-tile, .folder-section'));
    if (place?.contains(grid)) return null;
    if (place) return { el: place, folder: place.dataset.folder };
    return mine !== null && at.closest('.fleet-rest') ? { el: /** @type {HTMLElement} */ (at.closest('.fleet-rest')), out: true } : null;
  }
  // A tile makes room once the dragged one is past its middle, or waits at its
  // edge. A tub held over the middle of a folder or another tub joins it.
  function consider() {
    if (!floating || !picked || !moved) return;
    const tub = !!picked.dataset.tub && ['main', 'folder'].includes(scope().split(':')[0]);
    const place = tub ? elsewhere() : null;
    if (place) {
      wait = null;
      return mark(place);
    }
    const rect = grid.getBoundingClientRect();
    const [fx, fy] = floating.style.translate.split(' ').map(parseFloat);
    const cx = fx+floating.offsetWidth/2-rect.left, cy = (fy ?? 0)+floating.offsetHeight/2-rect.top;
    const off = (/** @type {HTMLElement} */ t) => [(cx-t.offsetLeft-t.offsetWidth/2)/t.offsetWidth, (cy-t.offsetTop-t.offsetHeight/2)/t.offsetHeight];
    const to = tiles().find(t => off(t).every(n => Math.abs(n) < .48));
    if (!to || to === picked) {
      wait = null;
      return mark(null);
    }
    if (!tub || scope() !== 'main') return shift(picked,to);
    const [dx, dy] = off(to);
    const ax = to.offsetLeft-picked.offsetLeft, ay = to.offsetTop-picked.offsetTop;
    const zone = Math.abs(dx) < .3 && Math.abs(dy) < .32 ? 'middle' : dx*to.offsetWidth*ax + dy*to.offsetHeight*ay > 0 ? 'past' : 'edge';
    const now = performance.now();
    if (wait?.to !== to || wait.zone !== zone) wait = { to, zone, since: now };
    if (zone !== 'middle') mark(null);
    const held = now-wait.since;
    if (zone === 'past' || (zone === 'edge' && held > 350)) {
      wait = null;
      shift(picked,to);
    } else if (zone === 'middle' && held > (to.dataset.folder ? 120 : 420)) mark({ el: to, folder: to.dataset.folder, tub: to.dataset.tub });
  }
  /** Lets go of the tub on what it joins. @param {Joins} place */
  async function join(place) {
    const tub = picked?.dataset.tub ?? '';
    const copy = floating;
    floating = null;
    const box = place.el.getBoundingClientRect();
    if (copy && !calm()) {
      const still = place.out ? copy.style.translate : `${box.x+box.width/2-copy.offsetWidth/2}px ${box.y+box.height/2-copy.offsetHeight/2}px`;
      copy.animate([{ translate: copy.style.translate, opacity: 1 }, { translate: still, scale: .4, opacity: 0 }], { duration: 190, easing: 'ease-in' }).finished.finally(() => copy.remove());
    } else copy?.remove();
    mark(null);
    finish();
    try {
      if (place.tub) {
        /** @type {{ name: string }} */
        const made = await api('POST', '/v1/groups', { tubs: [place.tub, tub] });
        openFolder(made.name, changed, { naming: true });
      } else await putInFolder(tub, place.out ? null : place.folder ?? null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not move the tub', 'bad');
    }
    await changed().catch(() => undefined);
  }
  function scrollEdge() {
    if (!floating) return;
    const bounds = dialog?.getBoundingClientRect();
    const delta = y < (bounds?.top ?? 0)+52 ? -9 : y > (bounds?.bottom ?? innerHeight)-52 ? 9 : 0;
    if (delta && moved) {
      (dialog || window).scrollBy(0,delta);
      follow();
    } else consider();
    frame = requestAnimationFrame(scrollEdge);
  }
  function release() {
    clearTimeout(timer);
    timer = 0;
    cancelAnimationFrame(frame);
    if (pointer >= 0 && grid.hasPointerCapture(pointer)) grid.releasePointerCapture(pointer);
    pointer = -1;
    grid.classList.remove('dragging');
    mark(null);
    wait = null;
    floating?.remove();
    floating = null;
    previous = null;
  }
  function cancel() {
    const home = tiles()[originalIndex];
    if (floating && picked && home) shift(picked,home);
    release();
  }
  function finish() {
    cancel();
    picked?.classList.remove('picked');
    picked = null;
    done.remove();
    grid.classList.remove('arranging');
    document.removeEventListener('pointerdown',outside,true);
    document.removeEventListener('keydown',escape,true);
    window.removeEventListener('hashchange',finish);
    window.removeEventListener('blur',finish);
    dialog?.removeEventListener('close',finish);
  }
  function outside(/** @type {PointerEvent} */ e) {
    if (e.target instanceof Node && !grid.contains(e.target) && !done.contains(e.target)) finish();
  }
  function escape(/** @type {KeyboardEvent} */ e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); }
  }
  function lift(/** @type {HTMLElement} */ item) {
    timer = 0;
    if (!grid.isConnected || !grid.contains(item)) return release();
    originalIndex = tiles().indexOf(item);
    previous = picked;
    previous?.classList.remove('picked');
    picked = item;
    const rect = item.getBoundingClientRect();
    left = x-rect.left; top = y-rect.top;
    floating = /** @type {HTMLElement} */ (item.cloneNode(true));
    delete floating.dataset.tub;
    delete floating.dataset.folder;
    floating.inert = true;
    floating.classList.add('floating-tub');
    floating.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    Object.assign(floating.style,{width:rect.width+'px',height:rect.height+'px',translate:`${rect.x}px ${rect.y}px`,transformOrigin:`${left}px ${top}px`});
    (dialog || document.body).append(done,floating);
    grid.classList.add('arranging','dragging');
    item.classList.add('picked');
    grid.setPointerCapture(pointer);
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('keydown',escape,true);
    window.addEventListener('hashchange',finish);
    window.addEventListener('blur',finish);
    dialog?.addEventListener('close',finish);
    frame = requestAnimationFrame(scrollEdge);
  }
  grid.addEventListener('pointerdown', e => {
    if (pointer !== -1 || e.button !== 0 || !e.isPrimary || !(e.target instanceof Element) || e.target.closest('button:not(.tile-name, .folder-card-name),.menu,.tile-actions,.tile-project')) return;
    const item = tile(e.target);
    const joins = !!item?.dataset.tub && scope() === 'main' && !!document.querySelector('.folder-tile, .folder-section');
    if (!item || (tiles().length < 2 && inside() === null && !joins)) return;
    pointer = e.pointerId;
    x = e.clientX; y = e.clientY; moved = false;
    if (done.isConnected) { e.preventDefault(); lift(item); }
    else timer = window.setTimeout(() => lift(item),400);
  });
  grid.addEventListener('pointermove', e => {
    if (e.pointerId !== pointer || (!moved && Math.hypot(e.clientX-x,e.clientY-y)<7)) return;
    if (!floating) return release();
    moved = true;
    x = e.clientX; y = e.clientY;
    follow();
  });
  grid.addEventListener('pointerleave', () => { if (timer) release(); });
  grid.addEventListener('touchmove', e => {
    if (floating && e.cancelable) e.preventDefault();
  }, {passive:false});
  grid.addEventListener('pointerup', e => {
    if (e.pointerId !== pointer) return;
    if (floating && picked) {
      if (moved) consider();
      // Let go early in the middle of a folder still means that folder; on a tub, its place.
      const late = !over && wait?.zone === 'middle' ? wait.to : null;
      if (late?.dataset.folder) mark({ el: late, folder: late.dataset.folder });
      if (over) {
        const joined = over;
        return void join(joined);
      }
      if (late) shift(picked,late);
      const place = !moved && previous && previous !== picked;
      if (place && previous) shift(previous,picked);
      if (place || moved) {
        save();
        const dest = picked.getBoundingClientRect();
        picked.classList.remove('picked');
        if (!calm() && !place) {
          const copy = floating;
          floating = null;
          copy.animate([{translate:copy.style.translate},{translate:`${dest.x}px ${dest.y}px`,scale:1,rotate:'0deg'}],
            {duration:170,easing:'ease-out'}).finished.finally(() => copy.remove());
        }
        picked = null;
      }
    }
    release();
  });
  grid.addEventListener('pointercancel', e => { if (e.pointerId === pointer) cancel(); });
  grid.addEventListener('lostpointercapture', e => { if (e.target === grid && e.pointerId === pointer) cancel(); });
  grid.addEventListener('contextmenu', e => { if (done.isConnected || timer) e.preventDefault(); });
  grid.addEventListener('dragstart', e => { if (tile(e.target)) e.preventDefault(); });
  grid.addEventListener('click', e => {
    if (done.isConnected) { e.preventDefault(); e.stopPropagation(); }
  },true);
  grid.addEventListener('keydown', e => {
    const from = tile(e.target);
    if (!from || floating || (!done.isConnected && !e.altKey) || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const list = tiles();
    const cols = list.filter(t => t.offsetTop === list[0].offsetTop).length;
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -cols : cols;
    const to = list[list.indexOf(from)+step];
    if (to) { shift(from,to); save(); /** @type {HTMLElement | null} */ (from.querySelector('.tile-name, .folder-card-name'))?.focus({preventScroll:true}); }
  });
  return {
    busy: () => !!timer || done.isConnected,
    /** @type {<T extends { name: string }>(items: T[]) => T[]} */
    sort: (items) => sortedBy(scope(), items),
  };
}


/** @param {Tub} t */
function fullTub(t) { return !t.site || !!t.site.kv; }

/** Where a tub shows on the tubs page. @param {Tub} t @returns {'core' | 'hidden' | 'list'} */
function placeOf(t) {
  if (t.tags?.includes(CORE)) return 'core';
  if (t.tags?.includes(HIDDEN)) return 'hidden';
  return 'list';
}

/**
 * One tub on the tubs page: its mark, name, where it answers (or what is
 * wrong), and Open, Start or Stop, and More.
 * @param {Tub} t @param {() => Promise<void>} refresh @param {{ compact?: boolean }} [o]
 */
function tubTile(t, refresh, o = {}) {
  const st = tubStatus(t);
  const hosts = t.publics?.flatMap((p) => p.addresses) ?? (t.domain ? [t.domain] : []);
  const first = t.domain ?? hosts[0];
  const ext = t.external?.[0];
  const running = t.services.some((s) => s.state === 'running');
  const frozen = st.tone === 'paused' || transit.get(t.name)?.label === 'Resuming';
  const busy = !!t.activity || transit.has(t.name);
  const go = (/** @type {'start' | 'stop' | 'pause' | 'resume'} */ a) => startStop(t.name, a, refresh);
  const where =
    st.tone === 'busy'
      ? h('span', { class: 'tile-state' }, pending(st.label))
      : st.tone === 'ok'
        ? h(
            'span',
            { class: 'tile-where' },
            ...(first && t.maintenance
              ? [icon('alert', 14), hint(h('b', {}, 'Maintenance'), noteBody('Down for maintenance', t.maintenance.message || 'Visitors see a page saying it will be back shortly.', hosts.map((x) => ['Shows the page', x])))]
              : first && hosts.every((x) => t.paused?.includes(x))
              ? [icon('pause', 14), h('b', {}, 'Off the web')]
              : first
                ? [t.gate ? hint(h('span', { class: 'tile-gate' }, icon('key', 14)), noteBody('Password', `Visitors sign in as ${t.gate.user} before they see it.`)) : icon('globe', 14), h('b', {}, first), hosts.length > 1 ? hint(h('span', { class: 'more' }, `+${hosts.length - 1}`), noteBody(`${hosts.length} web addresses`, undefined, hosts.map((x) => [t.paused?.includes(x) ? 'Paused' : 'Online', x]))) : null]
                : ext
                  ? [icon('route', 14), h('b', {}, bare(ext.url)), (t.external?.length ?? 0) > 1 ? h('span', { class: 'more' }, `+${(t.external?.length ?? 0) - 1}`) : null]
                  : [icon('lock', 14), hint(h('b', {}, 'Private'), noteBody('Private', 'It has no web address. It answers on your network only.', t.url ? [['On your network', bare(t.url)]] : []))]),
          )
        : h('span', { class: 'tile-state' }, st.label);
  const place = placeOf(t);
  return h(
    'article',
    { class: `tile${o.compact ? ' compact' : ''}`, dataset: { tone: st.tone, tub: t.name } },
    tubMark(t, st),
    h('div', { class: 'tile-main' }, h('span', { class: 'tile-title' }, h('a', { class: 'tile-name', href: `#/tub/${encodeURIComponent(t.name)}`, style: `view-transition-name: tub-${t.name}` }, t.name), t.tags?.includes(STAR) ? h('span', { class: 'tile-star', 'aria-label': 'Starred' }, icon('star', 13)) : null), t.project ? h('a', { class: 'tile-project', href: `#/project/${encodeURIComponent(t.project)}` }, icon('layers', 12), `Part of ${t.project}`) : null, where, limitLine(t)),
    h(
      'div',
      { class: 'tile-actions' },
      running && (t.publicUrl || ext || t.url) && st.tone !== 'busy'
        ? out(t.leaderUrl || t.publicUrl || ext?.url || t.url || '', { class: 'btn btn-icon btn-quiet', 'aria-label': `Open ${t.name}`, 'data-tip': 'Open' }, icon('external'))
        : null,
      frozen
        ? iconBtn('play', 'Resume', { class: 'btn-quiet', disabled: busy, 'aria-busy': transit.get(t.name)?.label === 'Resuming' ? 'true' : undefined, onclick: () => go('resume') })
        : running
          ? iconBtn('stop', 'Stop', { class: 'btn-quiet', disabled: busy, 'aria-busy': transit.get(t.name)?.want === 'stopped' ? 'true' : undefined, onclick: () => go('stop') })
          : t.setup?.hold && !t.setup.failed ? iconBtn('gear', 'Set up', { class: 'btn-quiet', disabled: busy, onclick: () => setUp(t.name) })
          : iconBtn('play', 'Start', { class: 'btn-quiet', disabled: busy, 'aria-busy': transit.get(t.name)?.label === 'Starting' ? 'true' : undefined, onclick: () => go('start') }),
      menu(`More for ${t.name}`, [
        running && (t.publicUrl || ext || t.url) ? { icon: 'external', label: 'Open', href: t.leaderUrl || t.publicUrl || ext?.url || t.url || '', cls: 'menu-open' } : null,
        running && !busy ? { icon: 'pause', label: 'Pause (freeze in memory)', onclick: () => go('pause') } : null,
        frozen && !busy ? { icon: 'stop', label: 'Stop', onclick: () => go('stop') } : null,
        place === 'list' ? { icon: 'folder', label: 'Move to folder', onclick: () => folderPicker(t, refresh) } : null,
        { icon: 'tag', label: 'Tags', onclick: () => tagsDialog(t, refresh) },
        { icon: 'star', label: t.tags?.includes(STAR) ? 'Unstar' : 'Star (first on the dashboard)', onclick: () => retag(t, (tags) => (tags.includes(STAR) ? tags.filter((x) => x !== STAR) : [...tags, STAR]), refresh) },
        place === 'hidden'
          ? { icon: 'eye', label: 'Show in the list', onclick: () => retag(t, (tags) => tags.filter((x) => x !== HIDDEN), refresh) }
          : place === 'list'
            ? { icon: 'eye-off', label: 'Hide', onclick: () => retag(t, (tags) => [...tags, HIDDEN], refresh) }
            : null,
        place === 'core'
          ? { icon: 'layers', label: 'Take out of tubs core', onclick: () => retag(t, (tags) => tags.filter((x) => x !== CORE), refresh) }
          : { icon: 'layers', label: 'Move to tubs core', onclick: () => retag(t, (tags) => [...tags.filter((x) => x !== HIDDEN), CORE], refresh) },
      ]),
    ),
  );
}

/**
 * Changes a tub's tags at once (the list shows it moving), then saves; on
 * an error the receipt says why and the list goes back.
 * @param {Tub} t @param {(tags: string[]) => string[]} change @param {() => Promise<void>} refresh
 */
async function retag(t, change, refresh) {
  const tags = [...new Set(change(t.tags ?? []))];
  try {
    await api('PUT', `/v1/tubs/${encodeURIComponent(t.name)}/organize`, { tags });
    const was = t.tags ?? [];
    toast(
      tags.includes(STAR) !== was.includes(STAR)
        ? tags.includes(STAR) ? `${t.name} is starred` : `${t.name} is no longer starred`
        : tags.includes(CORE) ? `${t.name} is in tubs core` : tags.includes(HIDDEN) ? `${t.name} is hidden` : `${t.name} is in the list`,
    );
  } catch (err) {
    toast(err instanceof Error ? err.message : `Could not change ${t.name}`, 'bad');
  }
  await refresh().catch(() => undefined);
}

/**
 * The tubs as a table: each on a line with its state, where it answers,
 * what it uses now and its folder, and the same actions as its tile.
 * @param {Tub[]} tubs @param {() => Promise<void>} refresh
 */
function tubTable(tubs, refresh) {
  const row = (/** @type {Tub} */ t) => {
    const st = tubStatus(t);
    const hosts = t.publics?.flatMap((p) => p.addresses) ?? (t.domain ? [t.domain] : []);
    const u = tubUsage.get(t.name);
    const running = t.services.some((x) => x.state === 'running');
    const tile = tubTile(t, refresh);
    // The tile's own buttons, so the table does exactly what the cards do.
    const acts = tile.querySelector('.tile-actions');
    return h(
      'tr',
      { dataset: { tone: st.tone, tub: t.name } },
      h('td', { class: 'tt-name' }, h('div', {}, h('a', { href: `#/tub/${encodeURIComponent(t.name)}` }, tubMark(t, st, 'mini'), h('span', {}, t.name)), t.tags?.includes(STAR) ? h('span', { class: 'tile-star', 'aria-label': 'Starred' }, icon('star', 12)) : null)),
      h('td', { class: 'tt-state' }, h('span', { class: 'state', dataset: { tone: st.tone } }, h('span', { class: 'state-dot' }), st.tone === 'busy' ? pending(st.label) : st.label)),
      h('td', { class: 'tt-where' }, hosts.length ? h('span', {}, hosts[0], hosts.length > 1 ? h('span', { class: 'muted' }, ` +${hosts.length - 1}`) : null, t.maintenance ? h('span', { class: 'muted' }, ' · maintenance') : t.gate ? h('span', { class: 'muted' }, ' · password') : null) : h('span', { class: 'muted' }, t.external?.[0] ? bare(t.external[0].url) : 'Private')),
      h('td', { class: 'tt-num' }, running && u ? cpuShare(u.cpuPercent) : h('span', { class: 'muted' }, '–')),
      h('td', { class: 'tt-num' }, running && u ? mem(u.memoryBytes) : h('span', { class: 'muted' }, '–')),
      h('td', { class: 'tt-group' }, placeOf(t) === 'core' ? CORE_GROUP : (t.group ? h('span', { class: 'tt-folder' }, folderGlyph(pageOrder.colors?.[t.group], 15), t.group) : h('span', { class: 'muted' }, '–'))),
      h('td', { class: 'tt-acts' }, acts),
    );
  };
  return h(
    'table',
    { class: 'tub-table' },
    h('thead', {}, h('tr', {}, ...['Tub', 'State', 'Web address', 'CPU', 'Memory', 'Folder', ''].map((x, i) => h('th', { class: i === 3 || i === 4 ? 'tt-num' : undefined, scope: 'col' }, x ? x : h('span', { class: 'sr-only' }, 'Actions'))))),
    h('tbody', {}, ...tubs.map(row)),
  );
}

/** How a folder's tubs are doing, in a few words. @param {Tub[]} members */
function folderState(members) {
  const trouble = members.filter((t) => ['warn', 'bad'].includes(tubStatus(t).tone)).length;
  const running = members.filter((t) => t.services.some((s) => s.state === 'running')).length;
  return trouble
    ? { tone: 'warn', words: `${trouble} need${trouble === 1 ? 's' : ''} attention` }
    : { tone: running ? 'ok' : 'off', words: `${running} of ${members.length} running` };
}

/** Members a Start all or Stop all would change. @param {Tub[]} members */
function folderPower(members) {
  const idle = members.filter((t) => !t.activity && !transit.has(t.name));
  const up = (/** @type {Tub} */ t) => t.services.some((s) => s.state === 'running');
  const paused = (/** @type {Tub} */ t) => tubStatus(t).tone === 'paused';
  return { start: idle.filter((t) => !up(t) || paused(t)), stop: idle.filter((t) => up(t) || paused(t)) };
}

/**
 * Starts or stops several tubs, one after the other.
 * @param {Tub[]} tubs @param {'start' | 'stop'} action @param {() => Promise<void>} redraw
 */
async function powerAll(tubs, action, redraw) {
  /** @type {string[]} */
  const failed = [];
  const until = Date.now() + 90_000 + tubs.length * 10_000;
  for (const t of tubs) transit.set(t.name, { want: action === 'stop' ? 'stopped' : 'running', label: action === 'stop' ? 'Stopping' : 'Starting', until });
  await redraw().catch(() => undefined);
  for (const t of tubs) {
    const op = action === 'start' && tubStatus({ ...t, activity: undefined }).tone === 'paused' ? 'resume' : action;
    try {
      await api('POST', RUN_PATHS[op](encodeURIComponent(t.name)));
    } catch {
      failed.push(t.name);
      transit.delete(t.name);
    }
    await redraw().catch(() => undefined);
  }
  if (failed.length) toast(`Could not ${action} ${new Intl.ListFormat('en').format(failed)}`, 'bad');
  await settle(async () => {
    await redraw();
    return !tubs.some((t) => transit.has(t.name));
  }, { every: 1000, within: 90_000 });
  for (const t of tubs) transit.delete(t.name);
  await redraw().catch(() => undefined);
}

/**
 * What can be done with a folder, from its tile or its section's heading.
 * @param {string} name @param {Tub[]} members @param {() => Promise<void>} refresh @returns {MenuItem[]}
 */
function folderMenu(name, members, refresh) {
  const url = `/v1/groups/${encodeURIComponent(name)}`;
  const { start, stop } = folderPower(members);
  const open = pageOrder.open.includes(name);
  const live = pageOrder.open;
  const at = live.indexOf(name);
  /** @param {() => Promise<unknown>} fn */
  const change = (fn) => async () => {
    orderRev++;
    try {
      await fn();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not change the folder', 'bad');
    }
    orderRev++;
    await refresh().catch(() => undefined);
  };
  /** @param {number} by */
  const shift = (by) => async () => {
    const next = live.filter((x) => x !== name);
    next.splice(at + by, 0, name);
    const saving = saveOrder('open', next);
    await refresh().catch(() => undefined);
    await saving;
  };
  return [
    folderColors(pageOrder.colors?.[name], (color) => {
      const drawn = document.querySelector(`.folder-tile[data-folder="${CSS.escape(name)}"], .folder-section[data-folder="${CSS.escape(name)}"] .folder-glyph`);
      if (drawn instanceof HTMLElement) tint(drawn, color);
    }, async (color) => {
      orderRev++;
      try {
        await api('PUT', `${url}/color`, { color });
        const colors = { ...pageOrder.colors };
        if (color) colors[name] = color;
        else delete colors[name];
        pageOrder.colors = colors;
      } finally {
        orderRev++;
      }
    }),
    start.length ? { icon: 'play', label: 'Start all', onclick: () => powerAll(start, 'start', refresh) } : null,
    stop.length ? { icon: 'stop', label: 'Stop all', onclick: () => powerAll(stop, 'stop', refresh) } : null,
    { icon: 'pencil', label: 'Rename', onclick: () => openFolder(name, refresh, { naming: true, members }) },
    open
      ? { icon: 'folder', label: 'Show as tile', onclick: change(() => api('PUT', `${url}/open`, { on: false })) }
      : { icon: 'layers', label: 'Keep open', onclick: change(() => api('PUT', `${url}/open`, { on: true })) },
    open && at > 0 ? { icon: 'up', label: 'Move up', onclick: shift(-1) } : null,
    open && at < live.length - 1 ? { icon: 'down', label: 'Move down', onclick: shift(1) } : null,
    'sep',
    { icon: 'trash', label: 'Delete folder', danger: true, onclick: () => {
      const at = `[data-folder="${CSS.escape(name)}"]`;
      const bin = binnedFolder(name, pageOrder.colors?.[name], () => document.querySelector(`.folder-tile${at}, .folder-section${at} .folder-glyph`));
      void confirmDialog({ title: ['Delete folder', name], words: members.length ? 'Its tubs stay.' : 'It’s empty.', act: 'Delete folder', danger: true, bin, run: async () => {
        orderRev++;
        try { await api('DELETE', url); }
        finally { orderRev++; }
        await refresh().catch(() => undefined);
      } });
    } },
  ];
}

/**
 * A folder above the tubs: up to three of its tubs looking out, its name and
 * how they are doing.
 * @param {string} name @param {Tub[]} members @param {() => Promise<void>} refresh
 */
function folderTile(name, members, refresh) {
  const st = folderState(members);
  const el = folderCard({
    sheets: members.slice(0, 3).map((t) => tubMark(t)),
    name: h('button', { type: 'button', class: 'folder-card-name', onclick: () => openFolder(name, refresh, { members }) }, name),
    words: [st.tone === 'warn' ? icon('alert', 13) : null, st.words],
    more: menu(`More for ${name}`, () => folderMenu(name, members, refresh)),
    color: pageOrder.colors?.[name],
  });
  el.classList.add('folder-tile');
  Object.assign(el.dataset, { tone: st.tone, folder: name });
  return el;
}

/**
 * A folder drawn as one: a tab and back, up to three sheets for what it
 * holds, and a front with its name. The CDN and the tubs page share it.
 * @param {{ sheets: Node[], name: HTMLElement, words: (Node | string | null)[], more: HTMLElement | null, color?: string }} o
 */
function folderCard(o) {
  return tint(h('article', { class: 'folder-card' },
    h('div', { class: 'folder-sheets', 'aria-hidden': 'true' }, o.sheets),
    h('div', { class: 'folder-card-front' }, o.name, h('small', {}, o.words), o.more)), o.color);
}

/** Where a folder could be: its outline, in dots. */
function folderOutline() {
  const line = svgEl('svg', { viewBox: '0 0 232 142', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  line.append(svgEl('path', { d: 'M16 2H86q7 0 11 5l7 9q3 4 9 4H216q14 0 14 14V126q0 14-14 14H16Q2 140 2 126V16Q2 2 16 2Z' }));
  return line;
}

/** A folder's small icon, in its color. @param {string | undefined} color @param {number} size */
const folderGlyph = (color, size) => tint(h('span', { class: 'folder-glyph', 'aria-hidden': 'true' }, icon('folder', size)), color);

/**
 * A folder kept open: a heading with its tubs beneath, on the page.
 * @param {string} name @param {() => Promise<void>} refresh
 */
function folderSection(name, refresh) {
  /** @type {Tub[]} */
  let members = [];
  const grid = h('div', { class: 'tiles fleet' });
  const ordering = sortableTubs(grid, () => folderKey(name), refresh);
  const state = h('span', { class: 'section-state' });
  const glyph = folderGlyph(pageOrder.colors?.[name], 19);
  const el = h('section', { class: 'folder-section', dataset: { folder: name } },
    h('div', { class: 'section-head' }, glyph, h('h2', {}, name), state, menu(`More for ${name}`, () => folderMenu(name, members, refresh))),
    grid);
  return {
    el,
    busy: ordering.busy,
    /** @param {Tub[]} tubs */
    draw(tubs) {
      members = ordering.sort(tubs);
      const st = folderState(members);
      state.dataset.tone = st.tone;
      tint(glyph, pageOrder.colors?.[name]);
      setText(state, st.words);
      renew(grid, ...members.map((t) => tubTile(t, refresh)));
    },
  };
}

/** @param {CoreContainer} c */
function coreIcon(c) {
  return c.kind === 'mesh' ? 'router' : c.kind === 'tubd' ? 'server' : c.kind === 'cloudflared' ? 'cloud' : c.kind === 'frpc' ? 'route' : 'box';
}
/** @param {CoreContainer} c */
function coreName(c) {
  return c.kind === 'mesh' ? 'Tubs Mesh' : c.kind === 'tubd' ? 'tubd' : c.kind === 'cloudflared' ? 'Cloudflare Tunnel' : c.kind === 'frpc' ? 'tubs.dev relay' : c.id;
}

/** One of tubd's own containers, as a tile in tubs core. @param {CoreContainer} c */
function coreTile(c) {
  const ok = c.state === 'running';
  return h(
    'article',
    { class: 'tile compact core-tile', dataset: { tone: ok ? 'ok' : 'warn' } },
    h('span', { class: 'mark' }, icon(coreIcon(c), 22), h('span', { class: 'badge', dataset: { tone: ok ? 'ok' : 'warn' } }, icon(ok ? 'check' : 'alert', 11))),
    h('div', { class: 'tile-main' }, h('a', { class: 'tile-name', href: `#/core/${encodeURIComponent(c.id)}` }, coreName(c)), h('span', { class: ok ? 'tile-where' : 'tile-state' }, ok ? c.label : c.status || c.state)),
  );
}

/** The tubs, tubs core and the order of the page, read together. */
async function tubsAndCore() {
  /** @type {[Tub[], CoreContainer[], void]} */
  const [tubs, core] = await Promise.all([api('GET', '/v1/tubs'), api('GET', '/v1/core').catch(() => []), loadPageOrder()]);
  return { tubs: (tubs ?? []).filter(fullTub), core: core ?? [] };
}

/**
 * A folder, opened: its tubs, its name to change, and Start all and Stop all.
 * tubs core opens the same way and lists tubd's own containers first.
 * Opened from its card, the tubs already known come out of it, and go back in
 * when it closes.
 * @param {string} name @param {() => Promise<void>} after
 * @param {{ naming?: boolean, members?: Tub[] }} [o] naming: starts with the name ready to change
 */
function openFolder(name, after, { naming = false, members: known } = {}) {
  const isCore = name === CORE_GROUP;
  let current = name;
  let renaming = false;
  const grid = h('div', { class: 'tiles folder-tiles' }, skelTiles(2).children);
  const title = h('h2', { class: 'folder-title' });
  const actions = h('div', { class: 'actions' });
  const showName = () => title.replaceChildren(isCore ? current : h('button', { type: 'button', class: 'folder-name', 'aria-label': `Rename ${current}`, onclick: rename }, current));
  function rename() {
    const input = h('input', { type: 'text', value: current, maxLength: 32, autocomplete: 'off', 'aria-label': 'Folder name' });
    let left = false;
    /** @param {boolean} keep */
    const leave = async (keep) => {
      if (left) return;
      left = true;
      const to = input.value.trim();
      const from = current;
      if (keep && to && to !== from) current = to;
      showName();
      if (current === from) return;
      orderRev++;
      renaming = true;
      try {
        await api('PUT', `/v1/groups/${encodeURIComponent(from)}`, { name: to });
      } catch (err) {
        current = from;
        showName();
        toast(err instanceof Error ? err.message : 'Could not rename the folder', 'bad');
      }
      renaming = false;
      orderRev++;
      await draw().catch(() => undefined);
      if (!d.isConnected) await after().catch(() => undefined);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') leave(true);
      if (e.key === 'Escape') (e.preventDefault(), leave(false));
    });
    // Leaving the name saves it, so there is nothing to discard.
    input.addEventListener('input', (e) => e.stopPropagation());
    input.addEventListener('blur', () => leave(true));
    title.replaceChildren(input);
    input.focus();
    input.select();
  }
  const d = dialog(() => [title, grid, isCore ? null : actions], name);
  d.classList.add('folder-dialog');
  const ordering = sortableTubs(grid, () => (isCore ? 'core' : folderKey(current)), () => draw());
  showName();
  if (naming) rename();
  let first = true;
  let asked = 0;
  /** @type {Promise<unknown>} */
  let dealt = Promise.resolve();
  /** The folder's card on the page behind, if it has one. */
  const card = /** @type {HTMLElement | null} */ (document.querySelector(`.folder-tile[data-folder="${CSS.escape(name)}"]`));
  const page = location.hash;
  const draw = async () => {
    const turn = ++asked;
    const { tubs, core } = await tubsAndCore();
    await dealt; // a redraw would cut the tiles off on their way out
    if (turn !== asked || renaming) return; // a later question has the newer answer
    show(tubs, core);
  };
  /** @param {Tub[]} tubs @param {CoreContainer[]} core */
  const show = (tubs, core) => {
    const members = tubs.filter((t) => (isCore ? placeOf(t) === 'core' : t.group === current && placeOf(t) === 'list'));
    if (ordering.busy()) return;
    if (!isCore && !first && !members.length && d.open) return d.close();
    ordering.sort(members);
    const tiles = [...(isCore ? core.map(coreTile) : []), ...members.map((t) => tubTile(t, draw, { compact: true }))];
    const shown = tiles.length ? tiles : [h('p', { class: 'muted small' }, isCore ? 'Nothing here yet.' : 'This folder is empty')];
    if (first) grid.replaceChildren(...shown);
    else renew(grid, ...shown);
    const { start, stop } = folderPower(members);
    actions.replaceChildren(
      ...(stop.length ? [h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => powerAll(stop, 'stop', draw) }, 'Stop all')] : []),
      ...(start.length ? [h('button', { type: 'button', class: 'btn btn-primary', onclick: () => powerAll(start, 'start', draw) }, 'Start all')] : []));
    if (first) {
      const out = known && card && dealOut(d, grid, card);
      if (out) dealt = out;
      else arrive([...grid.children]);
    }
    first = false;
  };
  if (known?.length) show(known, []);
  draw().catch((err) => grid.replaceChildren(errorBox(err)));
  // Kept current while it is open (the page behind pauses while a dialog is up).
  const timer = setInterval(() => d.isConnected ? !document.hidden && draw().catch(() => undefined) : clearInterval(timer), POLL_MS);
  // Where the tiles are has to be read before the dialog is gone.
  const shut = d.close.bind(d);
  d.close = () => {
    // Closed while they are still on their way out, they are simply gone.
    if (card && d.open) dealBack(d.classList.contains('dealing') || location.hash !== page ? [] : inView(grid), card);
    shut();
  };
  d.addEventListener('cancel', (e) => {
    if (e.target !== d || e.defaultPrevented) return;
    e.preventDefault();
    d.close();
  });
  // Pressing a tub goes to its page, which the folder would cover.
  const left = () => d.close();
  addEventListener('hashchange', left);
  d.addEventListener('close', () => {
    removeEventListener('hashchange', left);
    clearInterval(timer);
    if (location.hash === page) after().catch(() => undefined);
  });
}

/**
 * The way between a folder's card and its tiles. Each tile's logo starts on
 * the same logo in the card, no wider than the sheet it is on there, and the
 * tile unfolds as it reaches its place. Tubs the card has no sheet for come
 * from behind the last one.
 * @param {HTMLElement[]} tiles @param {HTMLElement} card
 */
function dealing(tiles, card) {
  const sheets = /** @type {HTMLElement[]} */ ([...card.querySelectorAll('.folder-sheets > *')]);
  /** The logo itself, not the status on its corner. @param {Element | null | undefined} mark */
  const logo = (mark) => (mark?.querySelector(':scope > :is(img, svg, i:not(.dot), .letter)') ?? mark)?.getBoundingClientRect();
  return tiles.map((el, i) => {
    const sheet = sheets[Math.min(i, sheets.length - 1)];
    // A logo that has just been drawn may have no size yet; its mark always has.
    const mark = el.querySelector('.mark');
    const a = logo(sheet), b = mark?.getBoundingClientRect(), t = el.getBoundingClientRect();
    if (!a?.width || !b?.width) return null;
    const cx = b.x + b.width / 2 - t.x, cy = b.y + b.height / 2 - t.y;
    const dx = a.x + a.width / 2 - t.x - cx, dy = a.y + a.height / 2 - t.y - cy;
    const scale = Math.min(1, a.width / (logo(mark)?.width || b.width));
    const tilt = (i % 2 ? 1 : -1) * (3 + (i % 3) * 2);
    const folded = `inset(0 ${Math.max(0, t.width - 2 * cx)}px 0 0 round 14px)`;
    return {
      el, origin: `${cx}px ${cy}px`, folded,
      inCard: `translate(${dx}px, ${dy}px) scale(${scale})`,
      above: `translate(${dx * 0.94}px, ${dy - 46}px) rotate(${tilt}deg) scale(${Math.min(1, scale * 1.25)})`,
    };
  }).filter((x) => x !== null);
}
/** How long after the one before each tile leaves: many tiles take no longer than a few. @param {number} count */
const dealGap = (count) => Math.min(55, 330 / count);

/**
 * Deals a folder's tubs out of its card into their places. Resolves when the
 * last has landed; null when there is nothing to see of it.
 * @param {HTMLDialogElement} d @param {HTMLElement} grid @param {HTMLElement} card
 */
function dealOut(d, grid, card) {
  if (calm() || !onScreen(card)) return null;
  const tiles = inView(grid);
  // Tiles fly from outside the list, which would cut them off: it stops
  // scrolling for the moment, keeping the room its scrollbar took.
  const bar = grid.offsetWidth - grid.clientWidth;
  d.classList.add('dealing'); // first, as it stills the popup's own arrival, which would skew the measures
  const ways = dealing(tiles, card);
  if (!ways.length) {
    d.classList.remove('dealing');
    return null;
  }
  card.classList.add('dealt');
  if (bar) grid.style.paddingInlineEnd = `${bar + 2}px`;
  const later = /** @type {HTMLElement[]} */ ([...grid.children]).filter((x) => !tiles.includes(/** @type {HTMLElement} */ (x)));
  for (const x of later) x.style.visibility = 'hidden';
  const gap = dealGap(ways.length);
  const flights = ways.map(({ el, origin, folded, inCard, above }, i) => {
    el.style.transformOrigin = origin;
    el.style.zIndex = String(ways.length - i);
    return el.animate([
      { transform: inCard, clipPath: folded, opacity: 0, easing: 'cubic-bezier(.3, 0, .4, 1)' },
      { transform: above, clipPath: folded, opacity: 1, offset: 0.26, easing: 'cubic-bezier(.2, .85, .28, 1)' },
      { transform: 'none', clipPath: 'inset(0 0 0 0 round 14px)', opacity: 1 },
    ], { duration: 560, delay: i * gap, fill: 'backwards' }).finished.catch(() => undefined);
  });
  return Promise.all(flights).then(() => {
    d.classList.remove('dealing');
    grid.style.paddingInlineEnd = '';
    for (const { el } of ways) el.style.transformOrigin = el.style.zIndex = '';
    for (const x of later) x.style.visibility = '';
    move(later, { opacity: [0, 1] });
  });
}

/**
 * And back in. The folder closes at once: these are pictures of its tiles,
 * over a page that can already be used.
 * @param {HTMLElement[]} tiles @param {HTMLElement} card
 */
function dealBack(tiles, card) {
  const done = () => card.classList.remove('dealt');
  const ways = calm() || !onScreen(card) ? [] : dealing(tiles, card);
  if (!ways.length) return done();
  const layer = h('div', { class: 'popup dealing-back', popover: 'manual', 'aria-hidden': 'true', inert: true });
  const gap = dealGap(ways.length) * 0.6;
  const flights = ways.map(({ el, origin, folded, inCard }, i) => {
    const at = el.getBoundingClientRect();
    const copy = /** @type {HTMLElement} */ (el.cloneNode(true));
    copy.removeAttribute('id');
    copy.style.cssText = `position:fixed;margin:0;left:${at.x}px;top:${at.y}px;width:${at.width}px;height:${at.height}px;transform-origin:${origin}`;
    layer.append(copy);
    return () => copy.animate([
      { transform: 'none', clipPath: 'inset(0 0 0 0 round 14px)', opacity: 1 },
      { opacity: 1, offset: 0.8 },
      { transform: inCard, clipPath: folded, opacity: 0 },
    ], { duration: 300, delay: (ways.length - 1 - i) * gap, easing: 'cubic-bezier(.5, 0, .3, 1)', fill: 'both' }).finished.catch(() => undefined);
  });
  document.body.append(layer);
  layer.showPopover();
  // The card's own sheets take over as the last tiles fade into it.
  setTimeout(done, 200 + gap * (ways.length - 1));
  Promise.all(flights.map((go) => go())).then(() => layer.remove());
}
/** @param {HTMLElement} el */
function onScreen(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.bottom > 0 && r.top < innerHeight;
}
/** The tiles of a list that can be seen without scrolling it. @param {HTMLElement} grid */
function inView(grid) {
  const g = grid.getBoundingClientRect();
  return /** @type {HTMLElement[]} */ ([...grid.querySelectorAll(':scope > .tile')]).filter((x) => {
    const r = x.getBoundingClientRect();
    return r.top < g.bottom - 4 && r.bottom > g.top + 4;
  });
}

/** @param {number} n */
const tubCount = (n) => `${n} tub${n === 1 ? '' : 's'}`;

/**
 * Puts a tub in a folder, a new one, or none. The folders are drawn as they
 * are on the page. The one picked takes the tub in, and becomes that folder
 * on the page behind.
 * @param {Tub} t @param {() => Promise<void>} after
 */
async function folderPicker(t, after) {
  /** @type {[{ name: string, color?: string }[], Tub[]]} */
  const [folders, tubs] = await Promise.all([api('GET', '/v1/groups').catch(() => []), api('GET', '/v1/tubs').catch(() => [])]);
  const d = dialog((close) => {
    let busy = false;
    /** Runs a choice, with the others out of the way. @param {HTMLElement} el @param {() => Promise<unknown>} go @param {() => Promise<void>} [then] */
    const choose = async (el, go, then) => {
      if (busy) return;
      busy = true;
      el.classList.add('picked');
      try {
        await go();
      } catch (err) {
        busy = false;
        el.classList.remove('picked');
        toast(err instanceof Error ? err.message : 'Could not move the tub', 'bad');
        return;
      }
      if (then) return then();
      close();
      await after();
    };
    /** @param {{ name: string, color?: string }} f */
    const choice = (f) => {
      const here = f.name === t.group;
      const members = tubs.filter((x) => x.group === f.name);
      const others = members.filter((x) => x.name !== t.name);
      const name = h('button', { type: 'button', class: 'folder-card-name', 'aria-current': here ? 'true' : undefined, onclick: () => (here ? close() : choose(el, put, land)) }, f.name);
      /** @param {Tub[]} inside */
      const card = (inside) => folderCard({ sheets: inside.slice(0, 3).map((x) => tubMark(x)), name, words: [tubCount(inside.length)], more: here ? h('span', { class: 'folder-here' }, icon('check', 15)) : null, color: f.color });
      const el = h('div', { class: 'folder-choice folder-tile' }, card(members));
      const put = async () => {
        el.replaceChildren(card([t, ...others]));
        const mark = el.querySelector('.folder-sheets > *');
        const dropped = calm() ? null : mark?.animate([{ transform: 'translateY(-64px) scale(1.15)', opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: 'none', opacity: 1 }], { duration: 380, easing: 'cubic-bezier(.3, 0, .2, 1)' }).finished;
        try {
          await Promise.all([putInFolder(t.name, f.name), dropped]);
        } catch (err) {
          el.replaceChildren(card(members));
          name.focus();
          throw err;
        }
      };
      // The page behind has to show the folder before this one can go there.
      const land = async () => {
        await after().catch(() => undefined);
        if (!d.open) return;
        const from = /** @type {HTMLElement} */ (el.firstElementChild), box = from.getBoundingClientRect();
        close();
        landFolder(from, box, f.name, t.name);
      };
      return el;
    };
    const fresh = h('button', { type: 'button', class: 'no-folder folder-choice', onclick: () => choose(fresh, async () => {
      /** @type {{ name: string }} */
      const made = await api('POST', '/v1/groups', { tubs: [t.name] });
      openFolder(made.name, after, { naming: true });
    }) }, folderOutline(), h('span', {}, icon('plus', 20), h('strong', {}, 'New folder')));
    const out = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => choose(out, () => putInFolder(t.name, null)) }, 'Take out of folder');
    return [
      headline(['Choose a folder for', t.name]),
      h('div', { class: 'folder-choices' }, folders.map(choice), fresh),
      t.group ? h('div', { class: 'actions' }, out) : null,
    ];
  }, `Choose a folder for ${t.name}`);
  d.classList.add('folder-picker');
}

/**
 * A folder picked in a popup becomes the same folder on the page: its card
 * there, or its small icon where it is kept open or the tubs are a list.
 * @param {HTMLElement} from @param {DOMRect} a where it was @param {string} folder @param {string} tub
 */
function landFolder(from, a, folder, tub) {
  const f = CSS.escape(folder);
  const card = /** @type {HTMLElement | null} */ (document.querySelector(`.gen-folder[data-in="${f}"], .folder-tile[data-folder="${f}"]`));
  const spot = card ?? document.querySelector(`.folder-section[data-folder="${f}"] .folder-glyph, tr[data-tub="${CSS.escape(tub)}"] .folder-glyph`);
  const b = spot?.getBoundingClientRect();
  // What opened the popup may be gone from the page: the keyboard goes on from the folder.
  const focus = () => {
    if (document.activeElement === document.body) /** @type {HTMLElement | null | undefined} */ (card?.querySelector('.folder-card-name'))?.focus({ preventScroll: true });
  };
  if (calm() || !b?.width) return focus();
  const copy = /** @type {HTMLElement} */ (from.cloneNode(true));
  copy.style.cssText += `;position:fixed;margin:0;left:${a.x}px;top:${a.y}px;width:${a.width}px;height:${a.height}px;transform-origin:0 0`;
  const layer = h('div', { class: 'popup dealing-back landing folder-tile', popover: 'manual', 'aria-hidden': 'true', inert: true }, copy);
  document.body.append(layer);
  layer.showPopover();
  if (card) card.style.visibility = 'hidden';
  const px = (/** @type {DOMRect} */ r) => ({ left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  const flight = copy.animate(card
    ? [px(a), px(b)]
    : [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.75 }, { transform: `translate(${b.x - a.x}px, ${b.y - a.y}px) scale(${b.width / a.width}, ${b.height / a.height})`, opacity: 0 }],
  { duration: 520, easing: 'cubic-bezier(.45, 0, .1, 1)', fill: 'both' });
  flight.finished.catch(() => undefined).then(async () => {
    if (card) {
      card.style.visibility = '';
      focus();
      // The page's own card may say more, so the copy fades into it.
      await copy.animate({ opacity: [1, 0] }, { duration: 140, fill: 'both' }).finished.catch(() => undefined);
    }
    layer.remove();
  });
}

/** A tub's own labels. Where it is listed has its own actions. @param {Tub} t @param {() => Promise<void>} after */
function tagsDialog(t, after) {
  dialog((close) => {
    const error = h('div');
    const fixed = (t.tags ?? []).filter((x) => x === CORE || x === HIDDEN);
    const tags = (t.tags ?? []).filter((x) => x !== CORE && x !== HIDDEN);
    const chips = h('div', { class: 'tag-input' });
    const tagInput = h('input', { type: 'text', placeholder: 'Add a tag', maxLength: 24, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Add a tag' });
    const drawChips = () =>
      chips.replaceChildren(
        ...tags.map((x) => h('span', { class: 'tag-chip' }, x, h('button', { type: 'button', class: 'tag-chip-x', 'aria-label': `Remove tag ${x}`, onclick: () => (tags.splice(tags.indexOf(x), 1), drawChips()) }, icon('x', 12)))),
        tagInput,
      );
    const addTag = () => {
      const v = tagInput.value.trim().toLowerCase().replace(/\s+/g, '-');
      tagInput.value = '';
      if (!v || tags.includes(v) || v === CORE || v === HIDDEN) return;
      if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(v)) return void error.replaceChildren(h('p', { class: 'form-error' }, 'A tag is lowercase letters, digits and dashes.'));
      error.replaceChildren();
      tags.push(v);
      drawChips();
      tagInput.focus();
    };
    tagInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !tagInput.value.trim()) return;
      if (e.key === 'Enter' || e.key === ',') (e.preventDefault(), addTag());
      if (e.key === 'Backspace' && !tagInput.value && tags.length) (tags.pop(), drawChips(), tagInput.focus());
    });
    tagInput.addEventListener('blur', addTag);
    drawChips();
    const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
    const form = h('form', {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        addTag();
        save.setAttribute('aria-busy', 'true');
        save.disabled = true;
        try {
          await api('PUT', `/v1/tubs/${encodeURIComponent(t.name)}/organize`, { tags: [...tags, ...fixed] });
          close();
          await after();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          save.removeAttribute('aria-busy');
          save.disabled = false;
        }
      },
    }, error, chips, h('div', { class: 'actions' }, save));
    saveOnEdit(form, save);
    return [headline(['Tags for', t.name]), form];
  });
}

/** @typedef {{id:string, kind:'page'|'function'|'file', path:string, folder:string, url:string, bytes:number, expires:number|null, refs:string[]}} CdnItem */
// Presets start at publication. A custom deadline is a local wall-clock time.
function expiryPicker() {
  const choices = ['Never', '1 hour', '1 day', '7 days', 'Custom'];
  let choice = 0;
  const date = new Date(Date.now() + 86400000);
  date.setSeconds(0, 0);
  const month = new Date(date.getFullYear(), date.getMonth(), 1);
  const days = h('div', { class: 'expiry-days' });
  const caption = h('strong', { 'aria-live': 'polite' });
  const summary = h('small', { class: 'muted', 'aria-live': 'polite' });
  const value = () => choice === 4 ? date.getTime() : choice ? Date.now() + [0,1,24,168][choice] * 3600000 : undefined;
  const describe = () => {
    const at = value();
    setText(summary, at ? new Date(at).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' }) : 'No expiry');
  };
  /** @param {string} label @param {number} count @param {number} current */
  function clock(label, count, current) {
    return h('select', { 'aria-label': label }, Array.from({length:count}, (_,i) =>
      h('option', { value:String(i), selected:i === current }, String(i).padStart(2,'0'))));
  }
  const hours = clock('Hour',24,date.getHours());
  const minutes = clock('Minute',60,date.getMinutes());
  function time() {
    date.setHours(Number(hours.value), Number(minutes.value));
    hours.value = String(date.getHours());
    minutes.value = String(date.getMinutes());
    describe();
  }
  hours.onchange = minutes.onchange = time;
  const prev = h('button', { type:'button', 'aria-label':'Previous month' }, '‹');
  const next = h('button', { type:'button', 'aria-label':'Next month' }, '›');
  function calendar() {
    const y = month.getFullYear(), m = month.getMonth();
    const today = new Date();
    today.setHours(0,0,0,0);
    prev.disabled = month <= today;
    setText(caption, month.toLocaleDateString(undefined, { month:'long', year:'numeric' }));
    days.replaceChildren(...['Mo','Tu','We','Th','Fr','Sa','Su'].map(s => h('small',{},s)));
    for (let i=0; i<(month.getDay()+6)%7; i++) days.append(h('span'));
    for (let i=1; i<=new Date(y,m+1,0).getDate(); i++) {
      const day = new Date(y,m,i);
      const button = h('button', { type:'button', disabled:day < today, 'aria-label':day.toLocaleDateString(undefined,{dateStyle:'full'}),
        'aria-pressed':String(day.toDateString() === date.toDateString()), onclick:() => {
          date.setFullYear(y,m,i);
          time();
          for (const el of days.querySelectorAll('button')) el.setAttribute('aria-pressed', String(el === button));
        } }, String(i));
      days.append(button);
    }
  }
  prev.onclick = () => { month.setMonth(month.getMonth()-1); calendar(); };
  next.onclick = () => { month.setMonth(month.getMonth()+1); calendar(); };
  const custom = h('div', { class:'expiry-custom', hidden:true },
    h('div', { class:'expiry-heading' }, prev,caption,next), days,
    h('div', { class:'expiry-time' }, icon('clock',16), 'Local time',hours,':',minutes));
  const presets = h('div', { class:'expiry-presets', role:'group', 'aria-label':'Expiry' },
    choices.map((label,i) => h('button',{ type:'button', 'aria-pressed':String(!i), onclick:() => {
      choice = i;
      presets.querySelectorAll('button').forEach((b,j) => b.setAttribute('aria-pressed',String(i===j)));
      custom.hidden = i !== 4;
      if (!custom.hidden) calendar();
      describe();
    } }, label)));
  describe();
  return { value, el:h('div',{class:'expiry-picker'}, h('div',{class:'expiry-heading'},h('strong',{},'Expires'),summary),presets,custom) };
}

/** @param {string} path */
const lastPart = (path) => path.slice(path.lastIndexOf('/') + 1);
/** @param {string} path */
const upFrom = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
/** @param {string} folder */
const cdnHash = (folder) => '#/cdn' + (folder ? '/' + folder.split('/').map(encodeURIComponent).join('/') : '');
/** @param {string} hash */
function cdnFolder(hash) {
  try { return hash.startsWith('#/cdn/') ? hash.slice(6).split('/').map(decodeURIComponent).filter(Boolean).join('/') : ''; }
  catch { return ''; }
}

/**
 * Paints a folder, its icon or its empty page. Without a color it stays yellow.
 * @template {HTMLElement} T @param {T} el @param {string} [color]
 */
function tint(el, color) {
  const [r, g, b] = [1, 3, 5].map(i => (parseInt((color ?? '#ffffff').slice(i, i + 2), 16) / 255) ** 2.2);
  el.classList.toggle('folder-tint', !!color);
  el.classList.toggle('folder-deep', 0.21 * r + 0.72 * g + 0.07 * b < 0.18);
  if (color) el.style.setProperty('--front', color);
  else el.style.removeProperty('--front');
  return el;
}

/** @type {[string, string | undefined][]} */
const FOLDER_COLORS = [['Yellow', undefined], ['Red', '#ff4d3d'], ['Orange', '#ff9f1c'], ['Green', '#3ddc97'], ['Teal', '#2ec4b6'], ['Blue', '#4d9de0'], ['Violet', '#9b7bff'], ['Pink', '#ff6fae'], ['White', '#f2f0ee']];

/**
 * A folder's colors as a row to scroll in its menu. A tap paints the folder
 * and saves; the menu stays open to try another.
 * @param {string | undefined} saved
 * @param {(color?:string) => void} paint @param {(color?:string) => Promise<void>} save
 * @returns {MenuItem}
 */
function folderColors(saved, paint, save) {
  let queue = Promise.resolve();
  const swatches = FOLDER_COLORS.map(([name, value]) => h('button', { type:'button', class:'swatch', role:'menuitemradio', style:'--c:' + (value ?? '#e9b949'), title:name, 'aria-label':name, onclick:() => { pick(value); keep(value); } }));
  const custom = h('input', { type:'color', 'aria-label':'Custom color', title:'Custom color', oninput:() => pick(custom.value), onchange:() => keep(custom.value) });
  const palette = h('label', { class:'folder-custom' }, icon('palette', 16), custom);
  const stops = [...swatches, custom];
  const row = h('div', { class:'folder-colors', role:'group', 'aria-label':'Color' }, swatches, palette);
  const center = (/** @type {ScrollBehavior} */ behavior) => {
    const on = swatches.find(s => s.ariaChecked === 'true') ?? palette;
    row.scrollTo({ left:on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2, behavior });
  };
  const show = (/** @type {string | undefined} */ color) => {
    const at = FOLDER_COLORS.findIndex(([, value]) => value === color);
    swatches.forEach((swatch, i) => { swatch.ariaChecked = String(i === at); });
    stops.forEach((stop, i) => { stop.tabIndex = i === (at < 0 ? swatches.length : at) ? 0 : -1; });
    tint(palette, at < 0 ? color : undefined);
    custom.value = color ?? '#e9b949';
  };
  const pick = (/** @type {string | undefined} */ color) => {
    show(color);
    paint(color);
    center(matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth');
  };
  // One at a time, so the last tap is the one that stays.
  const keep = (/** @type {string | undefined} */ color) => {
    queue = queue.then(() => save(color)).then(() => { saved = color; }, err => {
      pick(saved);
      toast(err instanceof Error ? err.message : String(err), 'bad');
    });
  };
  // A mouse wheel only turns up and down.
  row.addEventListener('wheel', e => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    row.scrollLeft += e.deltaY * (e.deltaMode ? 30 : 1);
  }, { passive:false });
  row.addEventListener('keydown', e => {
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = stops[stops.findIndex(stop => stop === e.target) + step];
    if (!next) return;
    for (const stop of stops) stop.tabIndex = stop === next ? 0 : -1;
    next.focus();
  });
  show(saved);
  return { el:row, shown:() => center('instant') };
}

/**
 * One field and one button about a folder. `run` gets the path typed.
 * @param {{title:Headline, words?:string, label:string, value?:string, act:string, folders?:string[], colors?:Record<string,string>, run:(path:string) => Promise<void>}} o
 */
function folderDialog(o) {
  dialog(close => {
    const input = h('input', { type:'text', value:o.value ?? '', placeholder:o.folders ? 'Top level' : '', autocomplete:'off', spellcheck:'false', maxlength:400 });
    const error = h('div', { class:'bad small', role:'alert' });
    const save = h('button', { type:'submit', class:'btn btn-primary' }, o.act);
    const typed = () => input.value.trim().replace(/^\/+|\/+$/g, '');
    const rows = (o.folders ? ['', ...o.folders] : []).map(path => tint(h('button', { type:'button', dataset:{ path }, style:'--depth:' + (path ? path.split('/').length : 0), onclick:() => { input.value = path; sync(); } },
      icon(path ? 'folder' : 'cloud', 17), h('span', {}, path ? lastPart(path) : 'Top level')), o.colors?.[path]));
    const sync = () => {
      const now = typed();
      for (const row of rows) row.setAttribute('aria-pressed', String(row.dataset.path === now));
      save.disabled = now === o.value || (!o.folders && !now);
      setText(error, '');
    };
    input.oninput = sync;
    sync();
    return [headline(o.title), o.words ? h('p', { class:'lead' }, o.words) : null,
      h('form', { class:'cdn-form', onsubmit:async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        if (save.disabled) return;
        save.disabled = true;
        try { await o.run(typed()); close(); }
        catch (err) { setText(error, err instanceof Error ? err.message : String(err)); save.disabled = false; }
      } },
        rows.length ? h('div', { class:'cdn-tree', role:'group', 'aria-label':'Folders' }, rows) : null,
        h('label', { class:'field' }, h('span', {}, o.label), input),
        error, h('div', { class:'actions' }, save))];
  });
}

/** The CDN's page while it isn't running: why, and the button that starts it. @returns {Promise<void>} */
async function showCdnOff() {
  const mine = visit;
  /** @type {Feature | undefined} */
  const cdn = (await api('GET', '/v1/modules')).find((/** @type {Feature} */ m) => m.id === 'cdn');
  if (!cdn) throw new Error('This Tubs has no CDN.');
  noteFeature(cdn);
  // Another page was opened meanwhile.
  if (mine !== visit) return;
  if (cdn.state === 'on') return showCdn();
  const failed = cdn.state === 'failed' && cdn.on;
  const error = h('div', { role: 'alert' });
  const start = btn(failed ? 'refresh' : 'power', failed ? 'Try again' : 'Turn on', { class: 'btn btn-primary', onclick: async () => {
    start.disabled = true;
    start.setAttribute('aria-busy', 'true');
    error.replaceChildren();
    try {
      await setFeature(cdn, true);
      if (root.isConnected) await showCdn();
    } catch (err) {
      error.replaceChildren(errorBox(err));
      start.disabled = false;
      start.removeAttribute('aria-busy');
    }
  } });
  const legacy = h('div');
  const root = h('div', { class: 'cdn' }, h('div', { class: 'empty cdn-off' }, picture('cloud', { as: 'page', on: false }).el,
    h('h1', {}, failed ? 'CDN & Functions isn’t running' : 'CDN & Functions is off'),
    h('p', { class: 'muted' }, failed ? cdn.reason ?? '' : 'Your files are still here. Turn it on to restore their links.'), start, error), legacy);
  render(root);
  await earlierSites(legacy);
}

/** Sites deployed before the library stay within reach, apart from what is uploaded. @param {HTMLElement} into */
async function earlierSites(into) {
  const old = /** @type {Tub[]} */ (await api('GET', '/v1/tubs').catch(() => []));
  const sites = old.filter(t => t.site && !t.site.kv && placeOf(t) === 'list');
  if (sites.length) into.append(h('details', { class: 'panel cdn-legacy' }, h('summary', {}, 'Earlier site deployments · ' + sites.length),
    sites.map(t => h('p', {}, t.publicUrl || t.url ? h('a', { href: t.publicUrl || t.url, target: '_blank', rel: 'noopener noreferrer' }, t.name, icon('external', 14)) : t.name))));
}

/** @returns {Promise<void>} */
async function showCdn() {
  if (signedOwner.modules && signedOwner.modules.cdn !== 'on') return showCdnOff();
  const address = h('p', { class: 'muted small' }, 'Checking address…');
  const results = h('div', { class: 'cdn-results' }, skelRows(3));
  const search = h('input', { type: 'search', placeholder: 'Search paths', 'aria-label': 'Search CDN paths' });
  const filters = h('div', { class: 'cdn-filters', role: 'group', 'aria-label': 'Resource type' });
  const upload = btn('upload', 'Upload files', { class: 'btn btn-primary cdn-upload', onclick: () => edit(false) });
  const create = btn('plus', 'New function', { class: 'btn cdn-create', onclick: () => edit(true) });
  const newFolder = btn('folder', 'New folder', { class: 'btn cdn-new-folder', onclick: () => folderDialog({
    title: folder ? ['New folder in', lastPart(folder)] : 'New folder', label: 'Name', act: 'Create',
    run: async name => { await api('POST', '/v1/cdn/folders', { path: within(folder, name) }); await refresh(); },
  }) });
  const crumbs = h('nav', { class: 'cdn-crumbs', 'aria-label': 'Folder', hidden: true });
  const picking = h('div', { class: 'cdn-picking', role: 'status', hidden: true });
  const legacy = h('div');
  const root = h('div', { class: 'cdn' },
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'CDN & Functions'), address), h('div', { class: 'row' }, newFolder, create, upload)),
    h('section', { class: 'panel cdn-library' }, h('div', { class: 'cdn-tools' }, filters, search), crumbs, picking, results), legacy);
  render(root);
  let filter = location.hash === '#/tubs/functions' ? 'function' : 'all';
  /** @type {CdnItem[]} */
  let items = [];
  /** @type {string[]} */
  let folders = [];
  /** @type {Record<string,string>} */
  let colors = {};
  let folder = cdnFolder(location.hash);
  /** Ids ticked to move together; null while not selecting. @type {Set<string> | null} */
  let picked = null;
  let origin = '';
  /** @param {string} base @param {string} rest */
  const within = (base, rest) => base && rest ? base + '/' + rest : base || rest;
  /** @param {string} at @param {string} top */
  const inside = (at, top) => !top || at === top || at.startsWith(top + '/');
  /** @param {number} n */
  const count = n => n + (n === 1 ? ' item' : ' items');
  const labels = { all: 'All', page: 'Pages', file: 'Files', function: 'Functions' };
  const symbols = { page: 'globe', file: 'file', function: 'terminal' };
  /** What was deleted stays deleted when the list can't be read again: that is only said. @param {Promise<void>} reading */
  const after = reading => reading.catch(err => toast(err instanceof Error ? err.message : String(err), 'bad'));
  /** @param {CdnItem} item */
  async function remove(item) {
    const used = items.filter(r => r.refs.includes(item.path)).map(r => r.path);
    if (!await confirmDialog({ title: ['Delete', item.path], words: ['The public link will stop working.', ...(used.length ? [' Linked from ', notable(used.join(', ')), '.'] : [])], act: 'Delete', danger: true,
      bin: {
        piece: h('span', { class: 'cdn-symbol', dataset: { kind: item.kind } }, icon(symbols[item.kind], 21)),
        from: () => results.querySelector(`.cdn-item[data-id="${CSS.escape(item.id)}"] .cdn-symbol`),
      },
      run: async () => { await api('DELETE', '/v1/cdn/' + item.id); await after(refresh()); } })) return;
  }
  /** @param {string} url */
  async function copy(url) {
    try { await navigator.clipboard.writeText(url); toast('Link copied'); }
    catch { toast('Copy unavailable. Open the link to copy its address.', 'bad'); }
  }
  /** @param {CdnItem[]} moving */
  function moveItems(moving) {
    const from = moving.every(i => i.folder === moving[0].folder) ? moving[0].folder : undefined;
    folderDialog({
      title: ['Move', moving.length === 1 ? lastPart(moving[0].path) : count(moving.length)], words: moving.length === 1 ? 'Its link stays the same.' : 'Their links stay the same.',
      label: 'Folder', value: from, act: 'Move', folders, colors,
      run: async to => { await api('POST', '/v1/cdn/move', { ids: moving.map(i => i.id), folder: to }); picked = null; await refresh(); },
    });
  }
  /** After a folder moves or goes, follow it: the page may be in it. @param {string} from @param {string} to */
  async function follow(from, to) {
    if (inside(folder, from)) {
      folder = within(to, folder.slice(from.length + 1));
      history.replaceState(null, '', cdnHash(folder));
      shownHash = location.hash;
    }
    await refresh();
  }
  /** @param {string} path */
  const folderMenu = path => { const more = menu('More for folder ' + path, [
    folderColors(colors[path], color => {
      const drawn = more.closest('.folder-card') ?? results.querySelector('.cdn-bare');
      if (drawn instanceof HTMLElement) tint(drawn, color);
    }, async color => {
      await api('PUT', '/v1/cdn/folders/color', { path, color });
      if (color) colors[path] = color;
      else delete colors[path];
    }),
    { icon: 'pencil', label: 'Rename', onclick: () => folderDialog({
      title: ['Rename', lastPart(path)], label: 'Name', value: lastPart(path), act: 'Rename',
      run: async name => { const to = within(upFrom(path), name); await api('PUT', '/v1/cdn/folders', { path, to }); await follow(path, to); },
    }) },
    { icon: 'folder', label: 'Move', onclick: () => folderDialog({
      title: ['Move', lastPart(path)], words: 'Links stay the same.', label: 'Folder', value: upFrom(path), act: 'Move', folders: folders.filter(f => !inside(f, path)), colors,
      run: async base => { const to = within(base, lastPart(path)); await api('PUT', '/v1/cdn/folders', { path, to }); await follow(path, to); },
    }) },
    { icon: 'trash', label: 'Delete folder', danger: true, onclick: async () => {
      const holds = items.some(i => inside(i.folder, path)) || folders.some(f => f !== path && inside(f, path));
      if (!await confirmDialog({ title: ['Delete folder', lastPart(path)], words: holds ? ['Everything in it moves to ', notable(upFrom(path) || 'the top level'), ' and keeps its link.'] : 'It’s empty.', act: 'Delete folder', danger: true,
        bin: binnedFolder(lastPart(path), colors[path], () => results.querySelector(`.folder-card[data-path="${CSS.escape(path)}"]`)),
        run: async () => { await api('DELETE', '/v1/cdn/folders?' + new URLSearchParams({ path })); await after(follow(path, upFrom(path))); } })) return;
    } },
  ]); return more; };
  /** @param {string} path @param {CdnItem[]} held */
  const folderTile = (path, held) => { const card = folderCard({
    sheets: held.slice(0, 3).map(i => h('span', { dataset: { kind: i.kind } }, icon(symbols[i.kind], 15))),
    name: h('a', { class: 'folder-card-name', href: cdnHash(path) }, lastPart(path)),
    words: [held.length ? count(held.length) + ' · ' + bytes(held.reduce((n, i) => n + i.bytes, 0)) : 'Empty'],
    more: folderMenu(path), color: colors[path],
  }); card.dataset.path = path; return card; };
  function drawPlace() {
    const parts = folder.split('/');
    crumbs.hidden = !folder || !!search.value.trim();
    if (folder) crumbs.replaceChildren(h('a', { href: cdnHash('') }, 'All'), ...parts.flatMap((part, i) => [icon('chevron', 14),
      i === parts.length - 1 ? h('strong', { 'aria-current': 'page' }, part) : h('a', { href: cdnHash(parts.slice(0, i + 1).join('/')) }, part)]), folderMenu(folder));
    picking.hidden = !picked;
    if (picked) {
      const chosen = items.filter(i => picked?.has(i.id));
      picking.replaceChildren(h('strong', {}, chosen.length + ' selected'),
        h('button', { type: 'button', class: 'btn btn-small btn-quiet', onclick: () => { picked = null; draw(); } }, 'Cancel'),
        btn('folder', 'Move', { class: 'btn btn-small btn-primary', disabled: !chosen.length, onclick: () => moveItems(chosen) }));
    }
  }
  const draw = () => {
    drawPlace();
    // A search looks through every folder. Browsing shows one, with the folders in it.
    const words = search.value.trim().toLowerCase();
    const scope = words ? items : items.filter(i => inside(i.folder, folder));
    filters.replaceChildren(...Object.entries(labels).map(([key, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(key === filter), onclick: () => {
        filter = key; draw(); filters.querySelectorAll('button')[Object.keys(labels).indexOf(key)]?.focus();
      } }, label, h('small', {}, String(scope.filter(i => key === 'all' || i.kind === key).length)))));
    const matching = scope.filter(i => filter === 'all' || filter === i.kind);
    const visible = matching.filter(i => words ? (i.path + '\n' + i.folder).toLowerCase().includes(words) : i.folder === folder);
    const subfolders = words ? [] : folders.filter(f => f !== folder && inside(f, folder) && upFrom(f) === folder)
      .map(path => ({ path, held: matching.filter(i => inside(i.folder, path)) })).filter(f => filter === 'all' || f.held.length)
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    const byPath = new Map(items.map(i => [i.path, i]));
    if (!visible.length && !subfolders.length) {
      const bare = folder && !words && filter === 'all';
      results.replaceChildren(tint(h('div', { class: bare ? 'empty cdn-empty cdn-bare' : 'empty cdn-empty' }, picture(bare ? 'shell' : items.length ? 'submarine' : 'cloud', { as: 'page' }).el,
        h('h2', {}, bare ? 'This folder is empty' : items.length ? 'No matches' : 'Publish your first file'),
        h('p', { class: 'muted' }, bare ? 'Upload files here, or move some in from their menu.' : items.length ? 'Try a different path or filter.' : 'Upload an HTML page, image or other file to get a public link. Add a function for requests that don’t need storage.')), colors[folder]));
      return;
    }
    results.replaceChildren(...(subfolders.length ? [h('div', { class: 'folder-cards' }, subfolders.map(f => folderTile(f.path, f.held)))] : []), ...visible.map(item => {
      const links = item.refs.map(ref => {
        const linked = byPath.get(ref);
        return linked ? h('a', { href: linked.url, target: '_blank', rel: 'noopener noreferrer' }, icon(symbols[linked.kind], 14), ref)
          : h('span', { class: 'muted' }, icon('alert', 14), ref + ' · Missing');
      });
      return h('article', { class: 'cdn-item', dataset: { kind: item.kind, id: item.id } },
        picked ? h('label', { class: 'cdn-symbol' }, h('input', { type: 'checkbox', checked: picked.has(item.id), 'aria-label': 'Select ' + item.path, onchange: (/** @type {Event} */ e) => {
          if (/** @type {HTMLInputElement} */ (e.target).checked) picked?.add(item.id); else picked?.delete(item.id);
          drawPlace();
        } })) : h('span', { class: 'cdn-symbol' }, icon(symbols[item.kind], 21)),
        h('div', { class: 'cdn-main' },
          h('a', { class: 'cdn-link', href: item.url, target: '_blank', rel: 'noopener noreferrer' }, item.kind === 'function' ? item.path : lastPart(item.path), icon('external', 14)),
          h('small', { class: 'muted' }, (item.kind === 'function' ? 'Worker · HTTP' : item.kind === 'page' ? 'Page' : 'File') + ' · ' + bytes(item.bytes),
            words && item.folder ? [' · in ', h('a', { href: cdnHash(item.folder) }, item.folder)] : null,
            // Moved: its address still says where it was published.
            item.kind !== 'function' && upFrom(item.path) !== item.folder ? ' · link /' + item.path : null),
          item.kind === 'page' ? h('div', { class: 'cdn-links' }, links.length ? links : 'No linked resources detected') : null),
        h('small', { class: 'cdn-time muted' }, item.expires ? 'Expires ' + new Date(item.expires).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'No expiry'),
        h('div', { class: 'cdn-actions' },
          iconBtn('copy', 'Copy link to ' + item.path, { class: 'btn-quiet', onclick: () => copy(item.url) }),
          menu('More for ' + item.path, [
            { icon: 'folder', label: 'Move', onclick: () => moveItems([item]) },
            { icon: 'check', label: 'Select', onclick: () => { (picked ??= new Set()).add(item.id); draw(); } },
            { icon: 'trash', label: 'Delete', danger: true, onclick: () => remove(item).catch(err => toast(err.message, 'bad')) },
          ])));
    }));
  };
  search.oninput = draw;
  // A folder that came with its files goes with the last of them, and Back can
  // lead to one that was deleted: show the nearest folder still there.
  function settle() {
    const was = folder;
    while (folder && !folders.includes(folder)) folder = upFrom(folder);
    if (was === folder) return;
    history.replaceState(null, '', cdnHash(folder));
    shownHash = location.hash;
  }
  let previous = '';
  async function refresh() {
    const data = await api('GET', '/v1/cdn');
    const next = JSON.stringify(data);
    if (!root.isConnected || next === previous) return;
    previous = next;
    items = data.items;
    folders = data.folders;
    colors = Object.assign(Object.create(null), data.colors);
    if (picked) picked = new Set(items.filter(i => picked?.has(i.id)).map(i => i.id));
    settle();
    origin = data.origin;
    setText(address, origin || 'Connect a domain in Settings to publish files.');
    upload.disabled = create.disabled = !origin;
    draw();
  }
  /** @param {boolean} fn */
  function edit(fn) {
    const picker = h('input', { type: 'file', multiple: true, required: true, 'aria-label': 'Choose files' });
    const name = h('input', { type: 'text', value: fn ? '' : folder, placeholder: fn ? 'greeting' : 'images/logos', required: fn, autocomplete: 'off' });
    const code = h('textarea', { rows: 8, spellcheck: false, required: true, maxlength: 65536, 'aria-label': 'Worker module' });
    code.value = "export default {\n  async fetch(request, env, ctx) {\n    const url = new URL(request.url);\n    const name = url.searchParams.get(\"name\") || \"world\";\n    return Response.json({ message: \"Hello, \" + name });\n  }\n};";
    const endpoint = h('p', { class: 'lead' });
    const previewPath = () => setText(endpoint, 'Anyone with the link can access ' + origin + (fn ? '/api/' + (name.value.trim() || 'greeting') : '/' + name.value.trim().replace(/^\/+|\/+$/g, '')));
    name.oninput = previewPath;
    previewPath();
    const moduleFile = h('input', { type: 'file', accept: '.js,.mjs', hidden: true });
    moduleFile.onchange = async () => {
      const file = moduleFile.files?.[0];
      if (!file) return;
      moduleFile.value = '';
      if (file.size > 65536) return setText(error, 'Use a JavaScript module up to 64 KiB.');
      try {
        code.value = await file.text();
        if (!name.value) name.value = file.name.replace(/\.m?js$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        previewPath();
        setText(error, '');
      } catch { setText(error, 'Couldn’t read this module.'); }
    };
    const expiry = expiryPicker();
    const error = h('div', { class: 'bad small', role: 'alert' });
    const publish = btn('upload', fn ? 'Publish' : 'Upload', { type: 'submit', class: 'btn btn-primary' });
    const done = new Set();
    dialog(close => {
      const form = h('form', { class: 'cdn-form' },
        endpoint,
        fn ? null : h('label', { class: 'field' }, h('span', {}, 'Files'), picker, h('span', { class: 'hint' }, 'Up to 32 MB each')),
        h('label', { class: 'field' }, h('span', {}, fn ? 'Name' : 'Folder'), name),
        fn ? [h('div', { class: 'cdn-module' }, h('label', { class: 'field' }, h('span', {}, 'Code'), code), moduleFile,
            btn('upload', 'Load .js', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => moduleFile.click() })),
          h('p', { class: 'muted small' }, 'Export a fetch handler returning a Response.')] :
          h('p', { class: 'muted small' }, 'HTML becomes pages. Call functions with fetch("/api/name").'),
        expiry.el, error,
        h('div', { class: 'actions' }, publish));
      picker.onchange = () => done.clear();
      form.onsubmit = async e => {
        e.preventDefault();
        const expires = expiry.value();
        if (expires !== undefined && !(expires > Date.now())) return setText(error, 'Choose a future expiry.');
        if (fn && new Blob([code.value]).size > 65536) return setText(error, 'Use a JavaScript module up to 64 KiB.');
        const path = name.value.trim().replace(/^\/+|\/+$/g, '');
        const files = Array.from(picker.files ?? []);
        if (files.some(f => f.size > 32 * 1024 * 1024)) return setText(error, 'Each file must be 32 MB or smaller.');
        publish.disabled = true;
        try {
          if (fn) await api('POST', '/v1/cdn/functions', { name: path, code: code.value, expires, folder });
          else for (const file of files) {
            if (done.has(file)) continue;
            const query = new URLSearchParams({ path: path ? path + '/' + file.name : file.name });
            if (expires) query.set('expires', String(expires));
            await api('PUT', '/v1/cdn/files?' + query, file);
            done.add(file);
          }
          filter = 'all';
          search.value = '';
          close();
          if (!fn && path !== folder) {
            folder = path;
            history.pushState(null, '', cdnHash(folder));
            shownHash = location.hash;
          }
          toast(fn ? 'Function published' : 'Files published');
        } catch (err) {
          setText(error, (done.size ? done.size + ' published. ' : '') + (err instanceof Error ? err.message : 'Upload failed.'));
        } finally {
          publish.disabled = false;
          await refresh().catch(() => toast('Couldn’t refresh the library', 'bad'));
        }
      };
      return [h('h2', {}, fn ? 'New Worker function' : 'Upload files'), form];
    });
  }
  upload.disabled = create.disabled = true;
  try { await refresh(); } catch (err) {
    // Turned off somewhere else, or it didn't start.
    if (err instanceof ApiError && err.status === 409 && root.isConnected) return showCdnOff();
    throw err;
  }
  if (!root.isConnected) return;
  // Folders open in place, each with an address of its own.
  sectionPage = { key: 'cdn', title: () => folder ? lastPart(folder) : '', show: () => {
    folder = cdnFolder(location.hash);
    picked = null;
    search.value = '';
    settle();
    draw();
    main.focus({ preventScroll: true });
    refresh().catch(() => undefined);
  } };
  poll(async () => { if (items.some(i => i.expires && i.expires <= Date.now())) await refresh(); });
  await earlierSites(legacy);
}

async function showTubs() {
  const tally = h('div', { class: 'tally' }, skel('skel-line w-30 thin'));
  const body = h('div', {}, skelTiles(4));
  const stage = h('div', { class: 'fleet-stage' }, body);
  const folderGrid = h('div', { class: 'folder-cards' });
  const grid = h('div', { class: 'tiles fleet' });
  /** The folders kept open, as sections. @type {Map<string, ReturnType<typeof folderSection>>} */
  const sections = new Map();
  const restHead = h('h2', { class: 'rest-head' }, 'Everything else');
  const rest = h('div', { class: 'fleet-rest' }, restHead, folderGrid, grid);
  const coreMenu = h('div', { class: 'core-group', hidden: true },
    iconBtn('layers', 'Tubs core', { class: 'group-open', onclick: () => openFolder(CORE_GROUP, refresh) }));
  const hiddenGrid = h('div', { class: 'tiles' });
  const ordering = sortableTubs(grid, () => 'main', () => refresh());
  const folderOrder = sortableTubs(folderGrid, () => 'main', () => refresh());
  const hiddenOrder = sortableTubs(hiddenGrid, () => 'hidden', () => refresh());
  // An open menu stays put: a folder's colors are tried from one.
  const busy = () => !!body.querySelector('.menu.open') || ordering.busy() || folderOrder.busy() || hiddenOrder.busy() || [...sections.values()].some((x) => x.busy());
  const hiddenCount = h('span', { class: 'fold-count' });
  const hidden = h('details', { class: 'hidden-tubs' }, h('summary', {}, icon('eye-off', 16), h('span', {}, 'Hidden'), hiddenCount, icon('chevron', 16)), hiddenGrid);
  // Cards (the tiles, grouped) or a table (every tub on a line, with what it uses), as in Coolify; remembered here.
  let view = localStorage.getItem('tubs.view') === 'table' ? 'table' : 'cards';
  const views = h(
    'div',
    { class: 'view-switch', role: 'group', 'aria-label': 'Show tubs as' },
    ...[['cards', 'grid', 'Cards'], ['table', 'table', 'Table']].map(([id, ic, word]) =>
      h('button', { type: 'button', class: 'view-opt', 'aria-pressed': String(view === id), 'aria-label': word, 'data-tip': word, dataset: { view: id }, onclick: async () => {
        if (id === view || stage.hasAttribute('aria-busy')) return;
        const before = view;
        const loading = h('div',{class:'view-loading'}, pending(id === 'table' ? 'Loading list' : 'Loading grid'));
        stage.setAttribute('aria-busy','true');
        body.inert = true;
        stage.append(loading);
        view = id;
        const paint = () => views.querySelectorAll('button').forEach(b => {
          b.disabled = stage.hasAttribute('aria-busy');
          b.setAttribute('aria-pressed',String(b.dataset.view === view));
        });
        paint();
        drawn = '';
        try {
          await refresh();
          try { localStorage.setItem('tubs.view',view); } catch { /* session only */ }
        } catch (err) {
          view = before;
          drawn = '';
          toast(err instanceof Error ? err.message : 'Could not switch views','bad');
        } finally {
          loading.remove();
          stage.removeAttribute('aria-busy');
          body.inert = false;
          paint();
        }
      } }, icon(ic, 16)),
    ),
  );
  const table = h('div', { class: 'tub-table-wrap' });
  const templates = h('a', { class: 'btn', 'aria-label': 'Templates', href: '#/templates' }, icon('box', 16), h('span', {}, 'Templates'));
  const github = btn('github', 'From GitHub', { 'data-tip': 'From GitHub', class: 'btn', onclick: () => sourceDialog(undefined, undefined) });
  const deploy = btn('upload', 'Deploy', { 'data-tip': 'Deploy', class: 'btn btn-primary', onclick: () => deployDialog() });
  render(
    h('div', { class: 'page-head fleet-head' }, h('div', {}, h('h1', { class: 'fleet-logo', 'aria-label': 'Tubs' }, 'tub', h('span', { class: 'brand-s' }, 's')), tally),
      h('div', { class: 'row' }, views, coreMenu, templates, github, deploy)),
    stage,
  );
  let drawn = '';
  const profiles = projectProfiles();
  let first = true;

  let asked = 0;
  const refresh = async () => {
    const turn = ++asked;
    const { tubs, core } = await tubsAndCore();
    if (busy() || turn !== asked) return; // a later question has the newer answer
    await freshUsage(tubs, view === 'table');
    const key = JSON.stringify([view, tubs, core, pageOrder, [...transit.keys()], [...tubUsage]]);
    if ((key === drawn && !profiles.expired()) || busy()) return;
    drawn = key;
    coreMenu.hidden = !core.length && !tubs.some(t => placeOf(t) === 'core');
    // A running controller is normal before the first app. Leave Core
    // accessible, and show one set of deployment actions in the empty state.
    const empty = !tubs.some(t => placeOf(t) !== 'core');
    for (const el of [views, templates, github, deploy]) el.hidden = empty;
    if (empty) {
      tally.replaceChildren();
      body.replaceChildren(
        h(
          'div',
          { class: 'panel empty first-tub' },
          calmScene(),
          h('h2', {}, 'Deploy your first tub'),
          h('p', {}, 'Start with a template or bring your own app.'),
          h('div', { class: 'row' },
            h('a', { class: 'btn btn-primary', href: '#/templates' }, icon('box', 16), 'Browse templates'),
            btn('upload', 'Upload ZIP or Compose', { class: 'btn', onclick: () => deployDialog() }),
            btn('github', 'From GitHub', { class: 'btn', onclick: () => sourceDialog(undefined, undefined) })),
        ),
      );
      return;
    }
    const listed = tubs.filter((t) => placeOf(t) === 'list');
    /** @type {Map<string, Tub[]>} */
    const groups = new Map();
    for (const t of listed.filter((x) => x.group)) groups.set(/** @type {string} */ (t.group), [...(groups.get(/** @type {string} */ (t.group)) ?? []), t]);
    const hid = hiddenOrder.sort(tubs.filter((t) => placeOf(t) === 'hidden'));

    // Core and hidden tubs have their own status inside their folders.
    const all = listed.map((t) => ({ t, st: tubStatus(t) }));
    const count = (/** @type {string[]} */ ...tones) => all.filter((x) => tones.includes(x.st.tone)).length;
    /** @type {[number, string, string, string][]} */
    const tallies = [
      [count('bad', 'warn'), 'warn', 'alert', count('bad', 'warn') === 1 ? 'needs attention' : 'need attention'],
      [count('busy'), 'busy', 'loader', 'under way'],
      [count('ok'), 'ok', 'check', 'running'],
      [count('paused'), 'paused', 'pause', 'paused'],
      [count('off'), 'off', 'stop', 'stopped'],
    ];
    /** @type {Record<string, string[]>} */
    const tonesOf = { warn: ['bad', 'warn'], busy: ['busy'], ok: ['ok'], paused: ['paused'], off: ['off'] };
    renew(tally,
      ...tallies
        .filter(([n]) => n)
        .map(([n, tone, ic, word]) =>
          hint(h('span', { dataset: { tone } }, icon(ic, 15), `${n} ${word}`), () =>
            noteBody(`${n} ${word}`, undefined, all.filter((x) => tonesOf[tone]?.includes(x.st.tone)).map((x) => [x.t.name, x.st.label])),
          ),
        ),
    );

    /** @type {Project[]} */
    const projects = tubs.some((t) => t.project) ? await api('GET', '/v1/projects').catch(() => []) : [];
    if (busy()) { drawn = ''; return; }
    const strip = projectStrip(projects,tubs,profiles,async () => { drawn = ''; await refresh(); });
    renew(hiddenGrid, ...hid.map((t) => tubTile(t, refresh)));
    hiddenCount.textContent = String(hid.length);
    hidden.hidden = !hid.length;
    if (view === 'table') {
      renew(table, tubTable(listed.sort(byName), refresh));
      body.replaceChildren(...(strip ? [strip] : []), table, hidden);
      fadeOff(body);
      return;
    }
    const open = pageOrder.open.filter((g) => groups.has(g));
    for (const g of [...sections.keys()]) if (!open.includes(g)) sections.delete(g);
    for (const g of open) {
      if (!sections.has(g)) sections.set(g, folderSection(g, refresh));
      sections.get(g)?.draw(groups.get(g) ?? []);
    }
    const closed = folderOrder.sort([...groups.keys()].filter((g) => !open.includes(g)).map((g) => ({ name: folderKey(g) })));
    const loose = ordering.sort(listed.filter((t) => !t.group));
    renew(folderGrid, ...closed.map(({ name }) => folderTile(name.slice(7), sortedBy(name, groups.get(name.slice(7)) ?? []), refresh)));
    renew(grid, ...loose.map((t) => tubTile(t, refresh)));
    folderGrid.hidden = !closed.length;
    grid.hidden = !loose.length;
    restHead.hidden = !open.length;
    rest.hidden = !closed.length && !loose.length;
    body.replaceChildren(...(strip ? [strip] : []), ...open.flatMap((g) => sections.get(g)?.el ?? []), rest, hidden);
    fadeOff(body);
    if (first) arrive([...folderGrid.children, ...grid.children]);
    first = false;
  };
  await refresh();
  poll(refresh);
}



// ---- Projects ---------------------------------------------------------------------
// A project is several tubs, here and on other instances on the same mesh head,
// that name it in tub.yaml (project:). The Tubs page lists them above the tubs;
// each project's page groups its parts by instance.

/** @typedef {{ part: string, place?: string, here: boolean, state?: 'running' | 'partial' | 'stopped', machine?: string, address?: string, online?: boolean, lastHandshakeAt?: string }} ProjectPart */
/** @typedef {{ name: string, parts: ProjectPart[], clashes: string[], note?: string }} Project */

/** Where a part runs. @param {ProjectPart} p */
const placeOfPart = (p) => p.place ?? 'another instance';

/** A part's tone: here from its services, elsewhere from whether the mesh head hears from it. @param {ProjectPart} p */
function partTone(p) {
  if (p.here) return p.state === 'running' ? 'ok' : p.state === 'partial' ? 'warn' : 'off';
  return p.online ? 'ok' : 'off';
}

/** A part's state, in words. @param {ProjectPart} p */
function partWord(p) {
  if (p.here) return p.state === 'running' ? 'Running' : p.state === 'partial' ? 'Partly running' : 'Stopped';
  return p.online ? 'On the mesh' : p.lastHandshakeAt ? `Last heard ${ago(p.lastHandshakeAt)}` : 'Not heard from';
}

// Each instance owns its parts. Keep the local machine separate even when a
// remote instance shares its name. Unnamed peers only have a machine identity.
/** @typedef {{name:string, here:boolean, parts:ProjectPart[]}} ProjectHost */
/** @param {Project} project */
function projectHosts(project) {
  /** @type {Map<string,ProjectHost>} */
  const hosts = new Map();
  for (const part of project.parts) {
    const key = part.here ? 'local' : part.place ? 'name:' + part.place : 'machine:' + (part.machine || part.part);
    if (!hosts.has(key)) hosts.set(key, { name: part.place || part.machine || placeOfPart(part), here: part.here, parts: [] });
    hosts.get(key)?.parts.push(part);
  }
  return [...hosts.values()];
}

/** @type {IconLook | undefined} */
let homeProfile;
let homeName = '';
/** @typedef {{id?:string, name:string, url?:string, online?:boolean, version?:string, profile?:IconLook, tubs?:{name:string,mesh?:string}[]}} ProfilePeer */
/** @typedef {{instances?:ProfilePeer[], workers?:ProfilePeer[]}} ProjectFleet */

/** @type {{ at: number, answer: Promise<ProjectFleet> } | undefined} */
let askedFleet;
/** The fleet with everyone's pictures. This asks every worker, so whoever wants it again within `age` gets the same answer. */
function fleetWithLooks(age = 120_000) {
  if (!askedFleet || Date.now() - askedFleet.at >= age) askedFleet = { at: Date.now(), answer: api('GET', '/v1/fleet?profiles=true') };
  return askedFleet.answer;
}

/** Load portraits independently so an unreachable worker never holds up the page. */
function projectProfiles() {
  /** @type {Promise<ProjectFleet> | undefined} */
  let pending;
  let expires = 0;
  const load = () => {
    if (!pending || Date.now() >= expires) {
      expires = Date.now() + 120000;
      pending = fleetWithLooks().catch(() => ({}));
    }
    return pending;
  };
  load.expired = () => !!pending && Date.now() >= expires;
  return load;
}

/** @param {ProjectHost} host @param {ProjectFleet} fleet */
function peerLook(host, fleet) {
  const workers = fleet.workers?.filter(w => w.name === host.name && w.profile && Array.isArray(w.tubs) && w.tubs.some(t =>
    t.mesh && host.parts.some(p => p.part === t.name && p.machine === t.mesh))) ?? [];
  const peers = workers.length ? workers : fleet.instances?.filter(i => i.name === host.name) ?? [];
  return peers.length === 1 ? safeLook(peers[0]?.profile) : undefined;
}

/** @param {IconLook} [look] @returns {IconLook | undefined} */
function safeLook(look) {
  // Remote profiles are data, never CSS declarations or URLs to fetch.
  const color = look?.color && /^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(look.color) ? look.color : undefined;
  if (typeof look?.iconUrl === 'string' && look.iconUrl.length < 700000 && /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(look.iconUrl))
    return { iconUrl: look.iconUrl, color };
  if (typeof look?.icon === 'string' && /^[a-z0-9-]{1,80}$/.test(look.icon)) return { icon: look.icon, color };
}

/** @param {ProjectHost} host @param {ReturnType<typeof projectProfiles>} profiles */
function hostIdentity(host, profiles) {
  const portrait = h('span', { class: 'host-portrait' });
  const el = h('span', { class: 'host-identity' }, portrait, h('strong', {}, host.name));
  const hue = Array.from(host.name).reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 360, 0);
  const fallback = host.here ? '#ff8064' : `hsl(${hue} 68% 73%)`;
  /** @param {IconLook} [look] */
  function paint(look) {
    const color = look?.color || fallback;
    el.style.setProperty('--host-color', color);
    const mark = host.here || look ? dashboardMark(look)
      : h('span', { class: 'host-initial' }, host.name[0]?.toUpperCase());
    portrait.replaceChildren(mark);
  }
  paint(host.here ? homeProfile : undefined);
  if (!host.here && host.parts[0]?.place) profiles().then(fleet => {
    const look = peerLook(host, fleet);
    if (look) paint(look);
  });
  return el;
}

/** @param {ProjectPart} part */
function partLink(part) {
  return part.here ? h('a', { href: '#/tub/' + encodeURIComponent(part.part) }, part.part) : h('span', {}, part.part);
}

/** @param {string} name @param {ProjectHost[]} hosts @param {ReturnType<typeof projectProfiles>} profiles */
function projectMap(name, hosts, profiles) {
  const linked = hosts.length > 1 && hosts.every(host => host.parts.some(part => part.machine));
  const cards = hosts.map(host => {
    const title = h('div', { class: 'pmap-place' }, hostIdentity(host, profiles),
      host.here ? h('small', {}, 'This instance') : null);
    const parts = host.parts.map(part =>
      h('div', { class: 'pmap-part' }, icon('box', 16), partLink(part), partState(part)));
    return h('section', { class: 'pmap-host', 'aria-label': host.name }, title, parts);
  });
  return h('section', { class: 'pmap-panel', 'aria-label': 'Tubs by instance' },
    linked ? h('a', { class: 'pmap-network', href: projectPath(name) + '/mesh', 'data-tip': 'View project on the mesh' },
      h('img', { src: '/brands/mesh.svg', alt: '' }), 'Mesh', icon('chevron', 14)) : null,
    h('div', { class: 'pmap', dataset: { count: hosts.length } }, cards));
}

/** @param {ProjectPart} part */
function partState(part) {
  return h('span', { class: 'part-state', dataset: { tone: partTone(part) } }, h('i', { class: 'dot' }), partWord(part));
}

/** @param {Project} project @param {ProjectPart} part */
function projectAddress(project, part) {
  if (!part.machine) return h('span', { class: 'muted' }, 'Not on the mesh');
  const address = project.clashes.includes(part.part) ? part.machine + '.mesh.internal' : part.part;
  return h('button', { class: 'project-address', type: 'button', 'aria-label': 'Copy ' + address, 'data-tip': 'Copy address',
    onclick: async () => {
      try { await navigator.clipboard.writeText(address); toast('Address copied'); }
      catch { toast('Couldn’t copy the address', 'bad'); }
    } }, h('code', {}, address), icon('copy', 14));
}

const projectBusy = new Set();
const projectPath = (/** @type {string} */ name) => '#/project/' + encodeURIComponent(name);

/** @param {Project} p @param {Tub[]} tubs @param {() => Promise<void>} refresh */
function projectActions(p, tubs, refresh) {
  const members = tubs.filter(t => t.project === p.name);
  const links = members.map(t => ({ name:t.name, url:t.publicUrl || t.external?.[0]?.url || t.url })).filter(t => t.url);
  const main = links.find(t => t.name === p.name) ?? links.find(t => members.some(m => m.publicUrl === t.url)) ?? links[0];
  const busy = projectBusy.has(p.name);
  /** @param {'start'|'stop'} action */
  async function power(action) {
    if (projectBusy.has(p.name)) return;
    projectBusy.add(p.name);
    for (const button of controls.querySelectorAll('button')) button.disabled = true;
    const status = h('small',{class:'muted',role:'status'},action === 'start' ? 'Starting…' : 'Stopping…');
    controls.append(status);
    const failed = [];
    try {
      /** @type {Project} */
      const current = await api('GET','/v1/projects/' + encodeURIComponent(p.name));
      /** @type {{id:string,name:string,online:boolean,tubs:Tub[]}[]} */
      const workers = current.parts.some(x => !x.here) ? (await api('GET','/v1/fleet').catch(() => null))?.workers ?? [] : [];
      /** @type {Tub[]} */
      const local = await api('GET','/v1/tubs');
      for (const part of current.parts) {
        try {
          const name = encodeURIComponent(part.part);
          const candidates = workers.filter(w => w.online && w.name === part.place && w.tubs.some(t => t.name === part.part && t.mesh && t.mesh === part.machine));
          const path = !part.here && candidates.length === 1 ? '/v1/fleet/workers/' + encodeURIComponent(candidates[0].id) + '/tubs/' + name : '';
          /** @type {Tub | undefined} */
          const tub = part.here ? local.find(t => t.name === part.part) : path ? (await api('POST',path,{operation:'get'})).result : undefined;
          if (!tub || tub.project !== p.name || (!part.here && tub.mesh !== part.machine) || tub.activity) throw new Error('Unavailable');
          const states = tub.services.map(s => s.state);
          if (action === 'start' && states.length && states.every(s => s === 'running')) continue;
          if (action === 'stop' && states.length && states.every(s => ['exited','dead','created'].includes(s))) continue;
          const operation = action === 'start' && states.includes('paused') ? 'resume' : action;
          if (path) await api('POST',path,{operation});
          else await api('POST',RUN_PATHS[operation](name));
        } catch { failed.push(part.here ? part.part : part.part + ' (' + placeOfPart(part) + ')'); }
      }
      toast(failed.length ? 'Could not ' + action + ' ' + failed.join(', ') : p.name + (action === 'start' ? ' started' : ' stopped'), failed.length ? 'bad' : 'ok');
    } catch { toast('Couldn’t read the project. Try again.','bad'); }
    finally {
      projectBusy.delete(p.name);
      status.remove();
      for (const button of controls.querySelectorAll('button')) button.disabled = false;
      await refresh().catch(() => undefined);
    }
  }
  const controls = h('div',{class:'project-actions'},
    main ? out(main.url || '',{class:'project-link',title:main.url},icon('external',14),h('span',{},bare(main.url || ''))) : null,
    iconBtn('copy','Copy project link',{class:'btn-quiet',onclick:async () => {
      try { await navigator.clipboard.writeText(new URL(projectPath(p.name),location.href).href); toast('Project link copied'); }
      catch { toast('Couldn’t copy the link','bad'); }
    }}),
    btn('play','Start all',{class:'btn btn-small',disabled:busy,onclick:() => power('start')}),
    btn('stop','Stop all',{class:'btn btn-small',disabled:busy,onclick:() => power('stop')}));
  return controls;
}

/** @param {Project[]} list @param {Tub[]} tubs @param {ReturnType<typeof projectProfiles>} profiles @param {() => Promise<void>} refresh */
function projectStrip(list,tubs,profiles,refresh) {
  if (!list.length) return null;
  return h('section',{class:'projects','aria-label':'Projects'},
    list.map(p => {
      const hosts = projectHosts(p);
      const count = hosts.length;
      return h('article',{class:'project-tile'},
        h('a',{class:'project-heading',href:projectPath(p.name)},icon('layers',20),h('strong',{},p.name),
          h('small',{class:'muted'},p.parts.length + ' ' + (p.parts.length === 1 ? 'tub' : 'tubs') + ' · ' + count + (count === 1 ? ' instance' : ' instances')), icon('chevron',16)),
        h('div', { class: 'project-members' }, hosts.map(host =>
          h('div', { class: 'project-group' }, hostIdentity(host, profiles),
            host.parts.map(x => h('span', { class: 'project-member', dataset: { tone: partTone(x) }, title: partWord(x) },
              h('i', { class: 'state-dot' }), partLink(x)))))),
        p.clashes.length ? h('small',{class:'bad'},'Duplicate names · '+p.clashes.join(', ')) : null,
        projectActions(p,tubs,refresh));
    }));
}

/** @param {string} name */
async function showProject(name) {
  const back = h('a', { class: 'back', href: '#/tubs' }, icon('back', 16), 'Tubs');
  const head = h('div', { class: 'page-head project-head' }, h('div', {}, h('h1', {}, name), h('p', { class: 'tally' }, skel('skel-line w-30 thin'))));
  const body = h('div', { class: 'project-page' }, h('div', { class: 'panel' }, skel('skel-line w-60'), skel('skel-line w-40')));
  render(back, head, body);
  const profiles = projectProfiles();
  let drawn = '';
  const draw = async () => {
    /** @type {Project} */
    let p;
    try {
      p = await api('GET', `/v1/projects/${encodeURIComponent(name)}`);
    } catch (err) {
      if (/** @type {any} */ (err)?.status !== 404) throw err;
      return void render(back, h('div', { class: 'panel empty' }, picture('submarine', { as: 'page' }).el, h('h2', {}, `No project named ${name}`), h('p', {}, 'A project is the tubs that say project: ', h('code', {}, name), ' in their tub.yaml. None here does.'), h('a', { class: 'btn', href: '#/tubs' }, icon('back', 16), 'All tubs')));
    }
    const tubs = await api('GET','/v1/tubs').catch(() => []);
    const key = JSON.stringify([p,tubs]);
    if (key === drawn && !profiles.expired()) return;
    drawn = key;
    const hosts = projectHosts(p);
    const count = p.parts.length;
    head.replaceChildren(h('div', {}, h('h1', {}, p.name), h('p', { class: 'muted' },
      `${count} ${count === 1 ? 'tub' : 'tubs'} on ${hosts.length} ${hosts.length === 1 ? 'instance' : 'instances'}`)),
      projectActions(p,tubs,async () => { drawn = ''; await draw(); }));
    const rows = hosts.flatMap(host => host.parts.map(part =>
      h('tr', {},
        h('td', {}, partLink(part)),
        h('td', {}, hostIdentity(host, profiles)),
        h('td', { class: 'project-status' }, partState(part)),
        h('td', {}, h('code', {}, part.address || '—')),
        h('td', {}, projectAddress(p, part)))));
    renew(
      body,
      projectMap(p.name, hosts, profiles),
      p.note ? h('p', { class: 'notice' }, icon('info', 16), h('span', {}, p.note)) : null,
      p.clashes.length
        ? h('p', { class: 'notice' }, icon('alert', 16), h('span', {}, `${p.clashes.join(', ')}: two parts share this name on different instances, so neither answers to it. Rename one of the tubs; until then each is reached by its machine name.`))
        : null,
      h(
        'div',
        { class: 'tub-table-wrap' },
        h('table', { class: 'tub-table project-parts' }, h('thead', {}, h('tr', {}, h('th', {}, 'Tub'), h('th', {}, 'Instance'), h('th', { class: 'project-status' }, 'State'), h('th', {}, 'Mesh IP'), h('th', {}, 'Reached as'))), h('tbody', {}, ...rows)),
      ),
    );
  };
  await draw();
  poll(draw);
}

// ---- Go to ------------------------------------------------------------------------
// Ctrl+K (or /) opens one box that finds any page, tub, section of a tub,
// setting, template or thing to do, by typing a few letters of it.

/** A tub's sections, and the pages and cards of its Settings, in words. */
const TUB_SECTION_NAMES = /** @type {[string, string, string?][]} */ ([
  ['glance', 'Overview', 'at a glance services open console terminal shell'], ['deploys', 'Deploys', 'history versions revert github branches'], ['logs', 'Logs', 'boot'],
  ['resources', 'Usage', 'resources metrics cpu memory network'], ['analytics', 'Visitors', 'analytics traffic requests'], ['files', 'Files'], ['snapshots', 'Snapshots', 'backup restore'],
  ['general', 'General settings', 'icon folder tags star export delete'], ['services', 'Addresses', 'services domain web port'], ['mesh', 'Private network', 'mesh'], ['env', 'Environment', 'secrets keys'],
  ['limits', 'Limits', 'cpu memory cap'], ['disk', 'Disk', 'size'], ['tasks', 'Tasks', 'schedule cron'], ['schedule', 'Snapshot schedule', 'retention'], ['previews', 'Deploy settings', 'github previews branch build'],
]);
/** Settings' sections, in words. */
const SETTINGS_NAMES = /** @type {[string, string][]} */ ([
  ['updates', 'Updates'], ['features', 'Features'],
  ['public', 'Web addresses'], ['signin', 'Sign-in for your apps'], ['services', 'Shebang services'],
  ['account', 'Your account'], ['github', 'GitHub'], ['snapshots', 'Snapshots'], ['offsite', 'Off-site copies'],
  ['keys', 'Shared keys'], ['relay', 'App services'], ['disks', 'Disks'], ['about', 'About this instance'], ['profile', 'Name and icon'],
]);

/** What Fleet holds, for the search box and for links to where it was before. */
const FLEET_NAMES = /** @type {[string, string][]} */ ([
  ['overview', 'Overview'], ['agents', 'Machines and agents'], ['connect', 'Connect'], ['rules', 'House rules'], ['key', 'Instance API key'], ['mesh', 'Mesh'], ['sharing', 'Sharing'],
]);

/** @typedef {{ label: string, sub?: string, ic: string, words: string, go: () => void, rank: number, tool?: string }} GoItem */

/** @type {TemplateItem[] | undefined} */
let templatesForGo;

/**
 * Start, stop, restart, pause or resume, as fits the tub's state now.
 * @param {Tub} t @returns {[string, string, () => void][]}
 */
function runsFor(t) {
  if (t.activity) return [];
  const redraw = async () => undefined;
  const paused = t.services.some((x) => x.state === 'paused');
  const running = t.services.some((x) => x.state === 'running');
  if (paused) return [['Resume', 'play', () => void startStop(t.name, 'resume', redraw)]];
  if (!running) return [['Start', 'play', () => void startStop(t.name, 'start', redraw)]];
  return [
    ['Restart', 'refresh', () => void restartTub(t.name, redraw)],
    ['Stop', 'stop', () => void startStop(t.name, 'stop', redraw)],
    ['Pause', 'pause', () => void startStop(t.name, 'pause', redraw)],
  ];
}

function openGoTo() {
  if (document.querySelector('dialog.goto')) return;
  const input = h('input', { type: 'search', placeholder: 'Go to a tub, a setting, a template, or something to do', 'aria-label': 'Go to', autocomplete: 'off', spellcheck: 'false', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'goto-list' });
  const list = h('ul', { class: 'goto-list', id: 'goto-list', role: 'listbox' });
  /** @type {GoItem[]} */
  let items = [];
  /** @type {GoItem[]} */
  let shown = [];
  let at = 0;
  const d = h('dialog', { class: 'goto', 'aria-label': 'Go to' }, h('div', { class: 'goto-box' }, icon('search', 18), input, h('kbd', {}, 'Esc')), list);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => e.target === d && d.close());
  document.body.append(d);
  d.showModal();
  input.focus();

  const go = (/** @type {GoItem | undefined} */ it) => {
    if (!it) return;
    d.close();
    it.go();
  };
  const to = (/** @type {string} */ hash) => () => {
    location.hash = hash;
  };
  const base = /** @type {GoItem[]} */ ([
    { label: 'Overview', ic: 'compass', words: 'overview home', go: to('#/'), rank: 0 },
    ...(signedOwner.modules?.cdn === 'off' ? [] : [{ label: 'CDN & Functions', ic: 'cloud', words: 'upload files assets pages functions', go: to('#/cdn'), rank: 0 }]),
    { label: 'Tubs', ic: 'grid', words: 'tubs apps all', go: to('#/tubs'), rank: 0 },
    { label: 'Metrics', sub: 'This machine\'s CPU, memory, load and disk over the last week', ic: 'chart', words: 'metrics usage monitoring cpu memory load disk graph over time', go: to('#/metrics'), rank: 0 },
    { label: 'Templates', sub: 'Ready-made apps to deploy', ic: 'box', words: 'templates apps ready-made catalogue install new', go: to('#/templates'), rank: 0 },
    { label: 'Fleet', sub: 'Machines, agents, private network and sharing', ic: 'ship', words: 'fleet machines agents ssh sudo network center map vlan connect sharing', go: to('#/fleet'), rank: 0 },
    { label: 'Settings', ic: 'gear', words: 'settings', go: to('#/settings'), rank: 0 },
    { label: 'Deploy a tub zip or compose file', ic: 'upload', words: 'deploy upload new zip compose add', go: () => deployDialog(), rank: 1 },
    { label: 'Deploy from GitHub', ic: 'github', words: 'deploy github repository repo git new', go: () => sourceDialog(undefined, undefined), rank: 1 },
    { label: 'Activity', sub: 'Every change, by you or an agent', ic: 'clock', words: 'activity changes receipts history log', go: () => openReceipts(), rank: 1 },
    ...SETTINGS_NAMES.filter(([id]) => id !== 'features' || signedOwner.modules).map(([id, w]) => ({ label: w, sub: 'Settings', ic: 'gear', words: `settings ${w} ${id} ${SETTINGS_WORDS[id] ?? ''}`, go: to(`#/settings/${id}`), rank: 2 })),
    ...FLEET_NAMES.map(([id, w]) => ({ label: w, sub: 'Fleet', ic: 'ship', words: `fleet settings ${w} ${id} ${SETTINGS_WORDS[id] ?? ''}`, go: to(`#/fleet/${id}`), rank: 2 })),
    { label: 'Show aquarium', sub: 'Settings', ic: 'gear', words: 'settings show aquarium background fish animation moving seaweed', go: to('#/settings/profile'), rank: 2 },
  ]);
  // Only a matching Desktop host provides these destinations. Keep the
  // empty search short. The isolated preload handles real clicks and Enter.
  if (document.documentElement.dataset.tubsWorkspace === 'true') {
    for (const { key, label, symbol, words } of desktopTools)
      base.push({ label, sub: 'Desktop', ic: symbol, words, rank: 2, tool: key, go: () => {} });
  }
  items = base;

  const draw = () => {
    const q = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const score = (/** @type {GoItem} */ it) => {
      const label = it.label.toLowerCase();
      if (!q.length) return it.rank < 2 && !it.label.includes(' · ') ? it.rank : -1;
      const hay = `${label} ${(it.sub ?? '').toLowerCase()} ${it.words.toLowerCase()}`;
      if (!q.every((w) => hay.includes(w))) return -1;
      // Starts of the name first, then words in the name, then anything that matched.
      return (label.startsWith(q[0] ?? '') ? 0 : q.every((w) => label.includes(w)) ? 10 : 20) + it.rank;
    };
    // Typed: best match first. Empty: as listed, pages and things to do before tubs.
    shown = items
      .map((it, i) => /** @type {[GoItem, number, number]} */ ([it, score(it), i]))
      .filter(([, s]) => s >= 0)
      .sort((x, y) => x[1] - y[1] || (q.length ? x[0].label.localeCompare(y[0].label) : x[2] - y[2]))
      .slice(0, 40)
      .map(([it]) => it);
    at = Math.min(at, Math.max(0, shown.length - 1));
    list.replaceChildren(
      ...(shown.length
        ? shown.map((it, i) =>
            h(
              'li',
              { role: 'option', id: `goto-${i}`, 'data-desktop-tool': it.tool, 'aria-selected': String(i === at), onclick: () => go(it), onmousemove: () => i !== at && ((at = i), mark()) },
              icon(it.ic, 16),
              h('span', { class: 'goto-label' }, it.label),
              it.sub ? h('span', { class: 'goto-sub' }, it.sub) : null,
            ),
          )
        : [h('li', { class: 'goto-none' }, 'Nothing by that name. Try fewer letters.')]),
    );
    mark();
  };
  const mark = () => {
    for (const [i, li] of [...list.children].entries()) li.setAttribute('aria-selected', String(i === at));
    input.setAttribute('aria-activedescendant', shown.length ? `goto-${at}` : '');
    list.children[at]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => {
    at = 0;
    draw();
    if (input.value.trim().length >= 2 && !templatesForGo) loadTemplates();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown.length) return;
      at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      mark();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(shown[at]);
    }
  });

  const loadTemplates = () => {
    templatesForGo = [];
    api('GET', '/v1/templates').then((/** @type {TemplateItem[] | null} */ t) => {
      templatesForGo = t ?? [];
      addTemplates();
    }, () => (templatesForGo = undefined));
  };
  const addTemplates = () => {
    items = [...items, ...(templatesForGo ?? []).map((t) => ({ label: t.title, sub: 'Template', ic: 'box', words: `template ${t.slug} ${t.about} ${t.category ?? ''} ${t.tags.join(' ')}`, go: () => templateDialog(t), rank: 4 }))];
    if (d.open) draw();
  };
  if (templatesForGo?.length) addTemplates();

  draw();
  tubsAndCore().then(({ tubs }) => {
    items = [
      ...items,
      ...tubs.flatMap((t) => [
        { label: t.name, sub: t.group ? `Tub in ${t.group}` : 'Tub', ic: 'box', words: `tub ${t.name} ${t.group ?? ''} ${(t.tags ?? []).join(' ')}`, go: to(`#/tub/${encodeURIComponent(t.name)}`), rank: 1 },
        ...TUB_SECTION_NAMES.map(([id, w, more]) => ({ label: `${t.name} · ${w}`, ic: 'chevron', words: `${t.name} ${w} ${id} ${more ?? ''}`, go: to(`#/tub/${encodeURIComponent(t.name)}/${id}`), rank: 3 })),
        // What can be done to it now, through the same actions an agent calls.
        ...runsFor(t).map(([verb, ic, run]) => ({ label: `${verb} ${t.name}`, ic, words: `${verb} ${t.name}`, go: run, rank: 2 })),
      ]),
    ];
    if (d.open) draw();
  }, () => undefined);
}

document.addEventListener('keydown', (e) => {
  if (document.body.classList.contains('onboarding') || document.querySelector('nav.nav')?.hasAttribute('hidden')) return;
  const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !!e.target.closest('.xterm'));
  if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) {
    if (document.querySelector('dialog[open]:not(.goto)')) return;
    e.preventDefault();
    openGoTo();
  }
});

// ---- Templates ---------------------------------------------------------------------
// Ready-made apps, converted from Coolify's templates: pick one, give it a name
// and the values it asks for, and it deploys as an ordinary tub.

/**
 * @typedef {{ slug: string, title: string, about: string, docs?: string, category?: string, tags: string[],
 *   publics: { service: string, port: number }[], needs: string[], source: string,
 *   tested?: { at: string, tub: string } }} TemplateItem
 */

/** A template category in words: ai → AI, home-automation → Home automation. @param {string} c */
function catWords(c) {
  const up = /** @type {Record<string, string>} */ ({ ai: 'AI', cms: 'CMS', rss: 'RSS', crm: 'CRM', erp: 'ERP', iot: 'IoT', vpn: 'VPN', dns: 'DNS', api: 'API', llm: 'LLM' });
  return up[c.toLowerCase()] ?? c.replace(/-/g, ' ').replace(/^./, (x) => x.toUpperCase());
}

/** The templates page: search, a category to narrow by, and a card for each. */
async function showTemplates() {
  pageTitle('Templates');
  const search = h('input', { type: 'search', placeholder: 'Search: notes, wiki, analytics, postgres…', 'aria-label': 'Search templates', autocomplete: 'off', spellcheck: 'false' });
  const cats = h('div', { class: 'tpl-cats', role: 'group', 'aria-label': 'Category' });
  const count = h('p', { class: 'muted small tpl-count' });
  const grid = h('div', { class: 'tpl-grid' }, skelTiles(6));
  render(
    h('a', { class: 'back', href: '#/tubs' }, icon('back', 16), 'Tubs'),
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Templates'), h('p', { class: 'muted' }, 'Ready-made apps. Each deploys as a tub of its own, with fresh secrets, that you can change like any other.'))),
    h('div', { class: 'tpl-tools' }, search, cats),
    count,
    grid,
  );
  /** @type {TemplateItem[]} */
  const all = (await api('GET', '/v1/templates')) ?? [];
  /** @type {Map<string, number>} */
  const byCat = new Map();
  for (const t of all) if (t.category) byCat.set(t.category, (byCat.get(t.category) ?? 0) + 1);
  let cat = '';
  const chip = (/** @type {string} */ c, /** @type {string} */ words, /** @type {number} */ n) =>
    h('button', { type: 'button', class: 'tpl-cat', 'aria-pressed': String(cat === c), onclick: () => ((cat = cat === c && c ? '' : c), draw()) }, words, h('span', {}, String(n)));
  const SHOWN = 120;
  let more = false;
  const draw = () => {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hits = all
      .filter((t) => !cat || t.category === cat)
      .filter((t) => words.every((w) => `${t.slug} ${t.title} ${t.about} ${t.category ?? ''} ${t.tags.join(' ')}`.toLowerCase().includes(w)))
      // Ones that have run here first, then by name.
      .sort((x, y) => Number(!!y.tested) - Number(!!x.tested) || x.title.localeCompare(y.title));
    cats.replaceChildren(
      chip('', 'All', all.length),
      ...[...byCat].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([c, n]) => chip(c, catWords(c), n)),
    );
    count.textContent = hits.length === all.length ? `${all.length} templates. Ones marked "Ran here" have deployed and come up healthy on this machine.` : `${hits.length} of ${all.length}`;
    const shown = more ? hits : hits.slice(0, SHOWN);
    grid.replaceChildren(
      ...shown.map((t) => templateCard(t)),
      ...(shown.length < hits.length ? [h('button', { type: 'button', class: 'btn tpl-more', onclick: () => ((more = true), draw()) }, `Show all ${hits.length}`)] : []),
    );
    if (!hits.length) grid.replaceChildren(h('div', { class: 'panel empty' }, picture('submarine', { as: 'page' }).el, h('h2', {}, 'Nothing matches'), h('p', {}, 'Try fewer words, or another category. A Docker Compose file of your own deploys too, from Deploy on the Tubs page.')));
  };
  search.addEventListener('input', () => ((more = false), draw()));
  draw();
  search.focus({ preventScroll: true });
}

/** One template as a card that opens its deploy dialog. @param {TemplateItem} t */
function templateCard(t) {
  return h(
    'button',
    { type: 'button', class: 'tpl-card', onclick: () => templateDialog(t) },
    h('span', { class: 'tpl-mark', 'aria-hidden': 'true' },
      h('img', { src: '/template-icons/' + encodeURIComponent(t.slug) + '.png', alt: '', loading: 'lazy', decoding: 'async',
        onerror: (/** @type {Event} */ e) => /** @type {Element} */ (e.currentTarget).replaceWith(t.title.slice(0, 1).toUpperCase()) })),
    h(
      'span',
      { class: 'tpl-words' },
      h('b', {}, t.title),
      h('span', { class: 'tpl-about' }, t.about || 'No description.'),
      h(
        'span',
        { class: 'tpl-meta' },
        t.tested ? h('span', { class: 'tpl-ran' }, icon('check', 13), 'Ran here') : null,
        t.category ? h('span', {}, catWords(t.category)) : null,
        t.needs.length ? h('span', {}, t.needs.length === 1 ? 'Asks for 1 value' : `Asks for ${t.needs.length} values`) : null,
      ),
    ),
  );
}

/** Deploy a template: its name, the values it asks for, and its files to read first. @param {TemplateItem} t */
function templateDialog(t) {
  dialog((close) => {
    const error = h('div');
    const name = h('input', { type: 'text', required: true, value: t.slug.slice(0, 32), pattern: '[a-z][a-z0-9\\-]{1,30}[a-z0-9]', autocomplete: 'off', spellcheck: 'false' });
    const nameHint = h('span', { class: 'hint' }, 'Lowercase letters, digits and dashes.');
    api('GET', '/v1/tubs').then((/** @type {Tub[] | null} */ list) => {
      const taken = new Set((list ?? []).map((x) => x.name));
      if (!taken.has(name.value)) return;
      let n = 2;
      while (taken.has(`${t.slug}-${n}`)) n++;
      name.value = `${t.slug}-${n}`;
      nameHint.textContent = `${t.slug} is taken. Using ${name.value}.`;
    }, () => undefined);
    const files = h('div', { class: 'tpl-files' }, pending('Reading its files'));
    const filesFold = h('details', { class: 'paste-fold' }, h('summary', {}, icon('file', 15), 'View files'), files);
    let loaded = false;
    filesFold.addEventListener('toggle', () => {
      if (loaded || !filesFold.open) return;
      loaded = true;
      api('GET', `/v1/templates/${encodeURIComponent(t.slug)}`).then(
        (/** @type {{ files: Record<string, string>, secrets: Record<string, string> }} */ full) => {
          const secrets = Object.keys(full.secrets ?? {});
          files.replaceChildren(
            ...(secrets.length ? [h('p', { class: 'muted small' }, `Generated in .env: ${secrets.join(', ')}.`)] : []),
            ...Object.entries(full.files).map(([f, text]) => h('details', { class: 'tpl-file' }, h('summary', {}, h('code', {}, f)), h('pre', { class: 'logs' }, text))),
          );
        },
        (err) => files.replaceChildren(errorBox(err)),
      );
    });
    const note = h('p', { class: 'muted small' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Deploy');
    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          error.replaceChildren();
          submit.disabled = true;
          submit.setAttribute('aria-busy', 'true');
          note.replaceChildren(pending('Deploying. Startup may take a few minutes.'));
          const slip = printSlip(`Deploy ${name.value} from the ${t.title} template`);
          try {
            /** @type {{ name: string, setup?: { hold: boolean }, health?: { state: string, reason?: string } }} */
            const r = await api('POST', `/v1/templates/${encodeURIComponent(t.slug)}/deploy`, {
              name: name.value,
              ask: true,
              wait: true,
            });
            if (r.setup?.hold) {
              slip.done(true);
              close();
              location.hash = `#/tub/${encodeURIComponent(r.name)}`;
              return setUp(r.name);
            }
            const up = r.health?.state === 'healthy';
            slip.done(up, up ? undefined : r.health?.reason ?? 'it did not come up in time');
            close();
            toast(up ? `${r.name} is up.` : `${r.name} is deployed but not up yet. Its page says why.`, up ? undefined : 'bad');
            location.hash = `#/tub/${encodeURIComponent(r.name)}`;
          } catch (err) {
            slip.done(false, err instanceof Error ? err.message : String(err));
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            submit.removeAttribute('aria-busy');
            note.replaceChildren();
          }
        },
      },
      error,
      h('label', { class: 'field' }, h('span', {}, 'Name'), name, nameHint),
      t.needs.length ? h('p', { class: 'muted small tpl-asks' }, 'You’ll set it up next.') : null,
      filesFold,
      note,
      h('div', { class: 'actions' }, submit),
    );
    return [
      h('h2', {}, t.title),
      h(
        'p',
        { class: 'muted small tpl-ran-note' },
        t.tested ? `Ran as ${t.tested.tub}, ${ago(t.tested.at)}. ` : 'Untested Coolify template. Check the settings. ',
        t.docs ? h('a', { href: t.docs, target: '_blank', rel: 'noopener' }, 'Documentation') : null,
      ),
      form,
    ];
  });
}

// ---- Disks ------------------------------------------------------------------------
// A disk of its own for each tub, under the same data/: a btrfs subvolume
// where the tubs folder is on btrfs, else a sparse file that takes only what
// is written; or a plain folder.

/** The kinds in words. */

/** What a machine without disks says, and what with. @param {MachineDisks} m */
function machineDiskWords(m) {
  if (m.kind === 'btrfs') return 'Each new tub\'s data/ is a btrfs subvolume: no size of its own, and snapshots are instant, even while it runs.';
  if (m.kind === 'sparse') return 'Each new tub\'s data/ is a disk of its own: one file that takes only what is written, gives space back when files are deleted, and can grow while the tub runs.';
  return `New tubs keep their data in a plain folder: ${m.reason ?? 'this machine can\'t give them a disk of their own'}.`;
}

/** Settings › Disks: whether new tubs get a disk of their own, and what kind this machine makes. @param {boolean} open */
function disksCard(open) {
  const f = fold('box', 'Disks', open);
  const body = h('div', { class: 'disks-body' }, skelRows(2));
  f.body.append(body);
  const draw = async () => {
    /** @type {MachineDisks} */
    const m = await api('GET', '/v1/disks');
    f.status(m.kind === 'folder' ? 'Plain folders' : !m.on ? 'Off' : m.kind === 'btrfs' ? 'btrfs subvolumes' : 'Sparse disks', m.kind !== 'folder' && m.on ? 'ok' : 'off');
    const sw = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: m.on && m.kind !== 'folder', disabled: m.kind === 'folder', 'aria-label': 'A disk of its own for each new tub' }));
    sw.addEventListener('change', async () => {
      sw.disabled = true;
      sw.setAttribute('aria-busy', 'true');
      try {
        await api('PUT', '/v1/instance', { disks: sw.checked });
      } catch {
        // the receipt says why
      }
      await draw();
    });
    swap(
      body,
      identityCard(null, 'Give each new tub its own disk', m.kind === 'folder' ? machineDiskWords(m) : m.kind === 'btrfs' ? 'Snapshots are instant, even while it runs.' : 'It takes only what is written, and can grow while the tub runs.', sw),
      oldImages(),
    );
  };
  draw().catch((err) => swap(body, errorBox(err)));
  return f.el;
}

/** Docker images tubd built that nothing uses: old builds, and builds of tubs that are gone. */
function oldImages() {
  const out = h('div', { class: 'old-images' });
  const look = async () => {
    out.replaceChildren(minorRow('Old images', 'Looking for builds nothing uses.', pending('Looking')));
    try {
      /** @type {{ images: { id: string, tags?: string[], bytes: number, created: string, why: string }[], bytes: number }} */
      const r = await api('GET', '/v1/images');
      const n = r.images.length;
      const remove = btn('trash', `Remove them (${bytes(r.bytes)})`, {
        class: 'btn btn-small',
        onclick: async () => {
          if (!(await confirmDialog({ title: ['Remove unused images', `${n} image${n === 1 ? '' : 's'}, ${bytes(r.bytes)}`], words: 'Rebuilt or downloaded again if needed.', act: 'Remove', danger: true, icon: 'trash' }))) return;
          const slip = printSlip('Clean up old images');
          try {
            /** @type {{ removed: number, bytes: number }} */
            const done = await api('POST', '/v1/images/prune', {});
            slip.done(true);
            toast(`Removed ${done.removed}, ${bytes(done.bytes)} back.`);
          } catch (err) {
            slip.done(false, err instanceof Error ? err.message : String(err));
          }
          await look();
        },
      });
      out.replaceChildren(
        minorRow('Old images', n ? `${n} unused, ${bytes(r.bytes)}. Recent builds kept for rollback are not counted.` : 'None unused. Recent builds are kept for rollback.', ...(n ? [remove] : [])),
        ...(n ? [h('ul', { class: 'old-image-list' }, ...r.images.slice(0, 8).map((i) => h('li', {}, h('span', { class: 'mono' }, i.tags?.[0] ?? i.id), h('span', { class: 'muted small' }, ` ${i.why} · ${bytes(i.bytes)}`))), n > 8 ? h('li', { class: 'muted small' }, `and ${n - 8} more`) : null)] : []));
    } catch (err) {
      out.replaceChildren(minorRow('Old images', 'Could not look for them.'), errorBox(err));
    }
  };
  out.append(minorRow('Old images', 'Builds no tub uses.', btn('search', 'Find unused', { class: 'btn btn-small', onclick: () => look() })));
  return out;
}

/**
 * One thing a tub can be held to (CPU, memory, its disk), drawn as a tank:
 * full to the brim is its limit. With no limit its rim is dotted, and it shows
 * how much of the machine the tub takes. Under it, that share of the machine
 * beside what everything else takes.
 * @param {'cpu' | 'mem' | 'disk'} kind @param {string} title @param {string} ic
 */
function limitTank(kind, title, ic) {
  const num = h('b', {}, '–');
  const cap = h('small', {}, ' ');
  const dots = new Dots(1, 1);
  const box = h('div', { class: 'lim-tank', role: 'img', 'aria-label': title }, dots.canvas);
  const mine = h('i', { class: 'mine' }), others = h('i', { class: 'others' }), free = h('span', {}, ' ');
  let level = 0, shown = 0, soft = 0, clock = 10.1;
  /** @param {number} time */
  const paint = (time) => {
    clock = time;
    const { clientWidth: wide, clientHeight: tall } = box;
    if (!wide || !tall) return;
    shown = still() ? level : shown + (level - shown) * 0.3;
    dots.resize(wide, tall);
    dots.clear();
    if (level > 0) tank(dots, Math.max(0.035, shown), time, tints(getComputedStyle(box).color));
    // Where it starts to slow down, a line across.
    if (soft) for (let x = 0; x < dots.w; x += 4) for (const i of [0, 1]) dots.set(x + i, dots.h * (1 - soft), 0xffffffff, 0.75);
    dots.show();
  };
  play(box, paint, 12);
  return {
    head: h('div', { class: 'lim-head' }, h('span', { class: 'lim-name' }, icon(ic, 17), title), h('span', { class: 'lim-now' }, num, cap)),
    box,
    strip: h('div', { class: 'lim-machine' }, h('div', { class: 'lim-strip' }, mine, others), h('div', { class: 'lim-share' }, h('span', {}, 'This machine'), free)),
    /** @param {{ used: number | null | undefined, limit?: number, machine?: number, slow?: number, words: (n: number) => string, none?: string }} r */
    set({ used, limit, machine, slow, words, none = 'No limit' }) {
      const full = used && (limit || machine) ? used / (limit || machine || 1) : 0;
      level = Math.min(1, full);
      soft = limit && slow ? Math.min(1, slow / limit) : 0;
      setText(num, used == null ? '–' : words(used));
      setText(cap, limit ? `Limit ${words(limit)}` : none);
      box.classList.toggle('open', !limit);
      num.dataset.level = limit && full >= 0.9 ? 'high' : limit && full >= 0.7 ? 'warm' : '';
      box.setAttribute('aria-label', `${title}: ${used == null ? 'no reading' : words(used)}, ${limit ? `limit ${words(limit)}` : none.toLowerCase()}`);
      paint(clock);
    },
    /** Shares of the machine, each 0-1. @param {number} own @param {number} all in use, this tub included */
    share(own, all) {
      mine.style.width = `${Math.max(own > 0 ? 1.2 : 0, own * 100)}%`;
      others.style.width = `${Math.max(0, all - own) * 100}%`;
      setText(free, `${Math.round((1 - Math.min(1, all)) * 100)}% free`);
    },
  };
}

/**
 * The tub's disk, a column of its Limits: a plain folder, or a disk of its own
 * that can hold so much (raised while it runs; moving between the two copies
 * the data with the tub stopped).
 * @param {string} name
 */
function diskLimit(name) {
  const base = `/v1/tubs/${encodeURIComponent(name)}/disk`;
  const gauge = limitTank('disk', 'Disk', 'drive');
  const kinds = h('div', { class: 'seg limit-modes lim-kinds', role: 'radiogroup', 'aria-label': 'Where its data is kept' });
  const control = h('div', { class: 'lim-control' });
  const el = h('section', { class: 'lim-col lim-disk sys-disk', 'aria-label': 'Disk' }, kinds, gauge.head, gauge.box, control, gauge.strip);
  /** @type {string | undefined} */
  let working;
  /** @type {DiskInfo | undefined} */
  let info;
  /** @type {MachineNow['disk'] | undefined} */
  let machine;

  /** @param {Record<string, unknown>} body @param {string} doing */
  const change = async (body, doing) => {
    working = doing;
    draw();
    try {
      info = await api('PUT', base, body);
      toast(body.maxBytes ? `${poss(name)} disk can grow further now` : body.disk ? `${name} has a disk of its own` : `${name} keeps its data in a plain folder`);
    } catch {
      // the receipt says why
    }
    working = undefined;
    await load().catch(() => undefined);
  };
  const read = () => {
    if (!info) return;
    gauge.set({ used: info.usedBytes, limit: info.kind === 'sparse' ? info.maxBytes : undefined, machine: machine?.totalBytes, words: bytes });
    if (machine) gauge.share((info.usedBytes ?? 0) / machine.totalBytes, 1 - machine.freeBytes / machine.totalBytes);
  };

  const draw = () => {
    if (!info) return;
    const i = info, own = i.kind !== 'folder', stuck = !own && i.machine.kind === 'folder';
    read();
    /** @param {boolean} disk @param {string} label @param {string} about */
    const kind = (disk, label, about) => {
      const input = h('input', { type: 'radio', name: `disk-${name}`, checked: own === disk, disabled: !!working || (disk && stuck) });
      input.addEventListener('change', () => {
        // Nothing has moved yet: the popup asks first.
        draw();
        confirmMove(disk);
      });
      return h('label', { class: 'seg-opt' }, input, h('span', {}, label, h('small', {}, about)));
    };
    kinds.replaceChildren(kind(false, 'Folder', 'No limit'), kind(true, 'Own disk', i.kind === 'btrfs' ? 'Instant snapshots' : 'Set a limit'));
    if (working) return swap(control, h('p', { class: 'mesh-wait' }, pending(`${working}…`)));
    if (stuck) return swap(control, h('p', { class: 'muted small' }, machineDiskWords(i.machine)));
    if (i.kind !== 'sparse') return swap(control);
    const current = i.maxBytes ?? 0;
    const grow = h('input', { type: 'text', placeholder: 'New size', autocomplete: 'off' });
    const raise = h('button', { class: 'btn btn-small btn-primary', type: 'submit', disabled: true }, 'Raise');
    const step = current < 16 * GiB ? 256 * MiB : GiB;
    const extra = sliderStops(Math.max(current * 3, 32 * GiB), [[16 * step, step], [64 * step, 4 * step], [512 * step, 16 * step], [4096 * step, 128 * step]]);
    const maximum = sliderField(grow, { label: 'New disk limit', symbol: 'drive', size: true, empty: current ? sizeValue(current) : 'Current', stops: extra.map((n) => current + n) });
    const foot = h('div', { class: 'limits-actions', hidden: true }, h('span', { class: 'muted small' }, 'You can’t make the disk smaller later.'), raise);
    maximum.el.addEventListener('input', () => {
      foot.hidden = raise.disabled = !grow.value.trim();
      const next = sizeBytes(grow.value);
      grow.setCustomValidity(raise.disabled || next > current ? '' : 'Enter a size above ' + sizeValue(current) + ', using M or G.');
      gauge.set({ used: i.usedBytes, limit: next > current ? next : current, words: bytes });
    });
    swap(control,
      i.mounted === false ? h('p', { class: 'notice' }, icon('alert', 16), h('span', {}, 'The disk is not mounted, so nothing new is saved. Start the tub to mount it.')) : null,
      h('form', { class: 'disk-grow', onsubmit: (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        if (grow.value.trim()) void change({ maxBytes: grow.value.trim() }, 'Raising its limit');
      } }, maximum.el, foot));
  };

  /** @param {boolean} toDisk */
  const confirmMove = (toDisk) => confirmDialog({
    title: [toDisk ? 'Move to a disk of its own' : 'Move to a plain folder', name],
    words: [notable('The tub stops'), ' while its data is copied, then starts again.', toDisk ? '' : ' It will have no disk limit.'],
    act: 'Move',
  }).then((yes) => yes && void change({ disk: toDisk }, toDisk ? 'Moving to its own disk' : 'Moving to a folder'));

  const load = async () => {
    info = await api('GET', base);
    // A size half chosen is not taken away.
    if (!/** @type {HTMLInputElement | null} */ (control.querySelector('.slider-exact'))?.value) draw();
  };
  return {
    el,
    load,
    /** @param {MachineNow} m */
    machine(m) {
      machine = m.disk;
      if (!control.querySelector('.limits-actions:not([hidden])')) read();
    },
  };
}

// ---- Limits -----------------------------------------------------------------------
// Off, Fair or Capped per tub, changed while it runs. The tubs page shows each
// limited tub's mode and usage (from /v1/stats, every 15 seconds); a tub's
// page has the controls and what the limits did.

/** The latest usage of each tub, from /v1/stats. @type {Map<string, { cpuPercent: number, memoryBytes: number }>} */
const tubUsage = new Map();
let usageAt = 0;
/** Refreshes tubUsage when it is older than 15 s and some tub has limits (or always, for the table). @param {Tub[]} tubs @param {boolean} [all] */
async function freshUsage(tubs, all = false) {
  if ((!all && !tubs.some((t) => t.limits)) || Date.now() - usageAt < 15_000) return false;
  usageAt = Date.now();
  /** @type {{ machine?: { cpus: number }, tubs: { name: string, cpuPercent: number, memoryBytes: number }[] }} */
  const st = await api('GET', '/v1/stats').catch(() => ({ tubs: [] }));
  countCores(st.machine);
  for (const t of st.tubs) tubUsage.set(t.name, { cpuPercent: t.cpuPercent, memoryBytes: t.memoryBytes });
  return true;
}

/** How many cores this machine has, from the last reading that said: Docker counts CPU in percent of one of them. */
let machineCpus = 0;
/** @param {{ cpus?: number } | null | undefined} machine */
const countCores = (machine) => void (machine?.cpus && (machineCpus = machine.cpus));
/** A share in percent, precise only while it is small: "42%", "3.5%", "<0.1%". @param {number} v */
const share = (v) => (v > 0 && v < 0.1 ? '<0.1%' : `${v < 10 ? +v.toFixed(1) : Math.round(v)}%`);
/** CPU as a share of the whole machine, all its cores being 100%. @param {number} pct of one core */
const cpuShare = (pct) => (machineCpus ? share(pct / machineCpus) : '–');

/** "1.5 GB", "512 MB" for memory figures. @param {number} n */
function mem(n) {
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB` : `${Math.round(n / 1024 ** 2)} MB`;
}

/** A tub's mode in a few words: "Fair · high", "Capped · 1.5 CPU · 512 MB". @param {TubLimits | undefined} l */
function limitWords(l) {
  if (!l || l.mode === 'off') return 'Off';
  if (l.mode === 'fair') return `Fair${l.priority && l.priority !== 'normal' ? ` · ${l.priority}` : ''}`;
  return ['Capped', l.cpus !== undefined ? `CPU ${cpuShare(l.cpus * 100)}` : '', l.memory !== undefined ? mem(l.memory) : l.memoryHigh !== undefined ? `${mem(l.memoryHigh)} soft` : '', l.pids !== undefined ? `${l.pids} processes` : ''].filter(Boolean).join(' · ');
}

/** On a tile: a limited tub's mode and, once known, its usage against its caps. @param {Tub} t */
function limitLine(t) {
  const l = t.limits;
  if (!l || l.mode === 'off') return null;
  const u = tubUsage.get(t.name);
  const parts = [l.mode === 'fair' ? limitWords(l) : 'Capped'];
  if (u) {
    parts.push(`CPU ${cpuShare(u.cpuPercent)}${l.cpus !== undefined ? `/${cpuShare(l.cpus * 100)}` : ''}`);
    parts.push(l.memory !== undefined ? `${mem(u.memoryBytes)}/${mem(l.memory)}` : mem(u.memoryBytes));
  } else if (l.mode === 'capped') {
    parts.push(limitWords(l).replace(/^Capped · /, ''));
  }
  const near = !!(u && l.memory && u.memoryBytes / l.memory > 0.85);
  return hint(h('span', { class: 'tile-limit', dataset: { tone: near ? 'warn' : 'off' } }, icon('gauge', 13), h('span', { class: 'tile-limit-text' }, parts.join(' · '))), noteBody(`Limits: ${limitWords(l)}`, l.mode === 'fair' ? 'Nothing is capped: under contention this tub gets its share of CPU and disk.' : 'A fixed box for the whole tub. Change it on the tub\'s page, while it runs.'));
}

// Slider stops favour small, commonly used values. The editable field stays
// authoritative, including exact values between stops and beyond the track.
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

/** @param {number} n */
function sizeValue(n) {
  if (n && n % GiB === 0) return n / GiB + 'G';
  if (n && n % MiB === 0) return n / MiB + 'M';
  return String(n);
}

/** Same binary units as parseSize in src/limits.ts. @param {string} raw */
function sizeBytes(raw) {
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt])?(?:i?b)?$/i.exec(raw.trim());
  if (!m) return NaN;
  const power = m[2] ? 'kmgt'.indexOf(m[2].toLowerCase()) + 1 : 0;
  return Math.round(Number(m[1]) * 1024 ** power);
}

/** @param {number} max @param {[number,number][]} bands [last value, step] */
function sliderStops(max, bands) {
  const stops = [];
  let prev = 0;
  for (const [end, step] of bands) {
    for (let i = 1; prev + i * step < Math.min(end, max); i++) stops.push(+(prev + i * step).toFixed(6));
    if (end >= max) break;
    stops.push(end);
    prev = end;
  }
  stops.push(max);
  return stops;
}

/**
 * Range and exact input share one value. A typed value gets its own stop,
 * so focus, tabbing or saving never rounds it to a convenient preset.
 * @param {HTMLInputElement} input
 * @param {{label:string, symbol:string, stops:number[], unit?:string, empty?:string,
 *   size?:boolean, hint?:string, describe?:(n:number)=>string}} opts
 */
function sliderField(input, opts) {
  const { label, symbol, empty, unit, size } = opts;
  const format = size ? sizeValue : String;
  const describe =
    opts.describe ??
    ((/** @type {number} */ n) => (size ? sizeValue(n) : n.toLocaleString('en-US', { maximumFractionDigits: 10 })) + (unit ? (unit === '%' ? '' : ' ') + unit : ''));
  const range = h('input', { type: 'range', class: 'tide-slider', min: 0, step: 1, 'aria-label': label });
  const start = h('span');
  const end = h('span');
  const hint = h('span', { class: 'slider-hint' }, opts.hint);
  input.classList.add('slider-exact');
  input.setAttribute('aria-label', label + ' exact value' + (unit ? ' in ' + unit : ''));
  const el = h(
    'div',
    { class: 'slider-field' },
    h('div', { class: 'slider-label' }, icon(symbol, 17), label),
    h('div', { class: 'slider-control' }, range, h('div', { class: 'slider-scale', 'aria-hidden': 'true' }, start, end)),
    h('div', { class: 'slider-value' }, input, unit ? h('span', {}, unit) : null),
    hint,
  );
  let stops = opts.stops;
  /** @type {number[]} */
  let values = [];
  const offset = empty ? 1 : 0;
  const paint = (/** @type {string} */ desc) => {
    range.setAttribute('aria-valuetext', desc);
    range.style.setProperty('--fill', (100 * Number(range.value)) / Math.max(1, Number(range.max)) + '%');
    if (opts.describe) hint.textContent = desc;
  };
  const sync = () => {
    const raw = input.value.trim();
    const n = size ? sizeBytes(raw) : Number(raw);
    const valid = raw !== '' && Number.isFinite(n) && n >= 0;
    values = valid && !stops.includes(n) ? [...stops, n].sort((a, b) => a - b) : stops;
    range.max = String(values.length - 1 + offset);
    range.value = String(valid ? values.indexOf(n) + offset : 0);
    start.textContent = empty ?? describe(values[0]);
    end.textContent = describe(values[values.length - 1]);
    paint(valid ? describe(n) : raw ? 'Invalid value' : empty || 'Enter a value');
  };
  input.addEventListener('input', sync);
  range.addEventListener('input', () => {
    const value = values[Number(range.value) - offset];
    input.value = value === undefined ? '' : format(value);
    // Keep the same stops while dragging past a custom value.
    paint(value === undefined ? empty || '' : describe(value));
  });
  sync();
  return {
    el,
    range,
    setStops(/** @type {number[]} */ next) {
      stops = next;
      sync();
    },
  };
}

/** A limit in cores as a share of the machine, as its field shows it. @param {number} n @param {number} of */
const coresShare = (n, of) => +((n / of) * 100).toFixed(2);

/** @param {LimitsInfo} i */
function capControls(i) {
  /** @param {string} name @param {number|undefined} n @param {boolean} [size] */
  const exact = (name, n, size = false) =>
    h('input', {
      type: 'text',
      name,
      value: n === undefined ? '' : size ? sizeValue(n) : String(n),
      placeholder: name === 'memoryLow' ? 'None' : 'No limit',
      autocomplete: 'off',
      spellcheck: 'false',
      inputMode: size ? 'text' : name === 'cpus' ? 'decimal' : 'numeric',
    });
  // Docker holds a tub to no less than a twentieth of a core.
  const least = 5 / i.machine.cpus;
  const cpu = sliderField(exact('cpus', i.cpus === undefined ? undefined : coresShare(i.cpus, i.machine.cpus)), {
    label: 'CPU',
    symbol: 'cpu',
    unit: '%',
    empty: 'No limit',
    stops: sliderStops(100, [[1, 0.5], [10, 1], [30, 2], [100, 5]]).filter((n) => n >= least),
  });
  const ram = exact('memory', i.memory, true);
  const host = Math.max(32 * MiB, Math.floor(i.machine.memoryBytes / MiB) * MiB);
  /** @param {number} max */
  const sizes = (max) =>
    sliderStops(max, [
      [32 * MiB, 32 * MiB],
      [64 * MiB, 32 * MiB],
      [GiB, 64 * MiB],
      [4 * GiB, 256 * MiB],
      [16 * GiB, GiB],
      [64 * GiB, 4 * GiB],
      [512 * GiB, 16 * GiB],
      [4096 * GiB, 128 * GiB],
    ]);
  const memory = sliderField(ram, { label: 'Memory', symbol: 'memory', empty: 'No limit', size: true, stops: sizes(host) });
  const subStops = () => sizes(Math.max(32 * MiB, sizeBytes(ram.value) || host));
  const high = sliderField(exact('memoryHigh', i.memoryHigh, true), {
    label: 'Slows down at',
    symbol: 'gauge',
    empty: 'No limit',
    size: true,
    stops: subStops(),
    hint: 'Slows the tub above this much memory.',
  });
  const low = sliderField(exact('memoryLow', i.memoryLow, true), {
    label: 'Protected memory',
    symbol: 'shield',
    empty: 'None',
    size: true,
    stops: subStops(),
    hint: 'Protected when memory runs low.',
  });
  const pids = sliderField(exact('pids', i.pids), {
    label: 'Processes',
    symbol: 'layers',
    empty: 'No limit',
    stops: sliderStops(1_000_000, [
      [16, 16],
      [20, 4],
      [100, 10],
      [1000, 25],
      [10000, 500],
      [100000, 5000],
      [1000000, 50000],
    ]),
  });
  // Moving the hard limit never silently changes another setting.
  const resize = () => {
    const next = subStops();
    high.setStops(next);
    low.setStops(next);
  };
  ram.addEventListener('input', resize);
  memory.range.addEventListener('input', resize);
  const rare = [i.memoryHigh !== undefined ? `Slows at ${mem(i.memoryHigh)}` : '', i.memoryLow !== undefined ? `${mem(i.memoryLow)} protected` : '', i.pids !== undefined ? `${i.pids} processes` : ''].filter(Boolean).join(' · ');
  return { cpu: cpu.el, memory: memory.el, more: h('div', { class: 'limit-caps' }, moreRows('More limits', rare, high.el, low.el, pids.el)) };
}

/**
 * What the tub uses (`el`, a card of Usage), and its limits (`limits`, a card
 * of its Settings): Off, Fair or Capped, and a tank each for CPU, memory and
 * disk. Moving a slider moves the water. Saving changes the limits at once,
 * while it runs.
 * @param {string} name
 * @param {(info: LimitsInfo|null) => void} onReading
 */
function resourcesPanel(name, onReading) {
  let checkedAt = 0;
  const base = `/v1/tubs/${encodeURIComponent(name)}/limits`;
  const charts = fold('chart', 'CPU, memory and network');
  const week = usageView(name, () => undefined);
  charts.body.append(week.el);
  charts.el.addEventListener('toggle', () => (charts.el.open ? week.start() : week.stop()));
  const f = fold('gauge', 'Limits');
  f.el.classList.add('limits-fold');
  /** @type {LimitsInfo | undefined} */
  let info;
  /** @type {MachineNow | undefined} */
  let machine;
  let editing = false;
  /** @type {number | undefined} */
  let timer;
  const cpu = limitTank('cpu', 'CPU', 'cpu'), memory = limitTank('mem', 'Memory', 'memory');
  const cpuControl = h('div', { class: 'lim-control' }), memoryControl = h('div', { class: 'lim-control' });
  const cpuCol = h('section', { class: 'lim-col sys-cpu', 'aria-label': 'CPU' }, cpu.head, cpu.box, cpuControl, cpu.strip);
  const memoryCol = h('section', { class: 'lim-col sys-mem', 'aria-label': 'Memory' }, memory.head, memory.box, memoryControl, memory.strip);
  const disk = diskLimit(name);
  const form = h('form', { class: 'limits-form' });
  const note = h('div'), events = h('div', { class: 'lim-events' });
  f.body.append(note, h('div', { class: 'limits-board' }, form, disk.el));
  unsavedWork.add(() => (editing && form.isConnected ? `${poss(name)} limits` : undefined));

  const mode = () => /** @type {HTMLInputElement | null} */ (form.querySelector('.limit-modes input:checked'))?.value ?? info?.mode ?? 'off';
  /** What a field says, or nothing. @param {string} k */
  const val = (k) => /** @type {HTMLInputElement | null} */ (form.elements.namedItem(k))?.value.trim() || undefined;

  /** The tanks, against the limits as the form has them now. */
  const drawUsage = () => {
    if (!info) return;
    const i = info, u = i.usage, capped = mode() === 'capped';
    const cores = Number(val('cpus')) > 0 ? (Number(val('cpus')) / 100) * i.machine.cpus * 100 : undefined;
    const hard = sizeBytes(val('memory') ?? '') || undefined, slow = sizeBytes(val('memoryHigh') ?? '') || undefined;
    cpu.set({ used: u?.cpuPercent, limit: capped ? cores : undefined, machine: i.machine.cpus * 100, words: cpuShare });
    memory.set({ used: u?.memoryBytes, limit: capped ? (hard ?? slow) : undefined, machine: i.machine.memoryBytes, slow: capped && hard ? slow : undefined, words: mem });
    if (machine) {
      cpu.share((u?.cpuPercent ?? 0) / (i.machine.cpus * 100), (machine.cpuPercent ?? 0) / 100);
      if (machine.memory) memory.share((u?.memoryBytes ?? 0) / machine.memory.totalBytes, 1 - machine.memory.availableBytes / machine.memory.totalBytes);
      disk.machine(machine);
    }
    const held = /** @type {[number | undefined, string][]} */ ([
      [u?.memoryHighEvents, 'slowed down to save memory'],
      [u?.oomKills, 'stopped for using too much memory'],
      [u?.cpuThrottled, 'held back by the CPU limit'],
    ]).filter(([n]) => n !== undefined && n > 0);
    renew(events, held.length ? h('p', { class: 'small limit-events', dataset: { tone: (u?.oomKills ?? 0) > 0 ? 'bad' : 'warn' } }, icon('alert', 14), held.map(([n, w]) => `${anShort(n ?? 0)}× ${w}`).join(' · ')) : null);
  };

  const drawForm = () => {
    if (!info) return;
    const i = info;
    const supported = i.supported;
    const radio = (/** @type {string} */ group, /** @type {string} */ v, /** @type {string} */ label, /** @type {string} */ cur, /** @type {string} */ about, disabled = false) =>
      h('label', { class: 'seg-opt' }, h('input', { type: 'radio', name: `${group}-${name}`, value: v, checked: v === cur, disabled }), h('span', {}, label, about ? h('small', {}, about) : null));
    const modes = h('div', { class: 'seg limit-modes', role: 'radiogroup', 'aria-label': 'Limits' }, radio('mode', 'off', 'Off', i.mode, 'No limits'), radio('mode', 'fair', 'Fair', i.mode, 'Shares when busy', !supported), radio('mode', 'capped', 'Capped', i.mode, 'Set maximums', !supported));
    const prio = h('div', { class: 'seg seg-small', role: 'radiogroup', 'aria-label': 'Share' }, radio('prio', 'low', 'Low', i.priority ?? 'normal', ''), radio('prio', 'normal', 'Normal', i.priority ?? 'normal', ''), radio('prio', 'high', 'High', i.priority ?? 'normal', ''));
    const caps = capControls(i);
    const fairBox = h('div', { class: 'lim-fair' }, h('span', {}, 'Priority when the machine is busy'), prio);
    const error = h('div');
    const save = h('button', { class: 'btn btn-small btn-primary', type: 'submit' }, 'Save');
    const foot = h('div', { class: 'limits-actions', hidden: true }, h('span', { class: 'muted small' }, i.mode === 'off' || !i.inSlice ? 'Saving these limits restarts the tub.' : 'No restart needed.'), save);
    const values = () => JSON.stringify(Array.from(new FormData(form)));
    let baseline = '';
    const touch = () => {
      editing = values() !== baseline;
      foot.hidden = !editing;
      f.status(editing ? 'Not saved' : limitWords(i), editing ? 'warn' : i.mode === 'off' ? 'off' : 'ok');
      drawUsage();
    };
    const sync = () => {
      const m = mode();
      fairBox.hidden = m !== 'fair';
      for (const el of [caps.cpu, caps.memory, caps.more]) el.hidden = m !== 'capped';
    };
    modes.addEventListener('change', () => (sync(), touch()));
    form.oninput = (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('.slider-field')) return;
      touch();
      error.replaceChildren();
      for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
    };
    prio.addEventListener('change', touch);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (foot.hidden) return;
      error.replaceChildren();
      const m = mode();
      const cpus = () => {
        const raw = val('cpus');
        // Left as it was, the limit keeps the exact number it was set to.
        if (raw === undefined || (i.cpus !== undefined && Number(raw) === coresShare(i.cpus, i.machine.cpus))) return raw && i.cpus;
        return Math.max(0.05, Math.min(i.machine.cpus, Math.round(Number(raw) * i.machine.cpus) / 100));
      };
      // Caught here, by the field, before anything is sent.
      if (m === 'capped') {
        const SIZE = /^\s*\d+(\.\d+)?\s*([kmgt](i?b)?)?\s*$/i;
        const share = Number(val('cpus') ?? 1);
        const bad = /** @type {[string, string][]} */ ([
          ['cpus', share > 0 && share <= 100 ? '' : 'Set CPU above 0% and up to 100%'],
          ['memory', SIZE.test(val('memory') ?? '1') ? '' : 'Memory is a size, such as 512M or 2G'],
          ['memoryHigh', SIZE.test(val('memoryHigh') ?? '1') ? '' : 'The slow-down point is a size, such as 768M'],
          ['memoryLow', SIZE.test(val('memoryLow') ?? '1') ? '' : 'Protected memory is a size, such as 256M'],
          ['pids', /^\s*\d+\s*$/.test(val('pids') ?? '1') ? '' : 'Processes is a whole number, such as 500'],
        ]).filter(([, w]) => w);
        const hard = sizeBytes(val('memory') ?? '');
        if (sizeBytes(val('memoryHigh') ?? '') > hard) bad.push(['memoryHigh', 'The slow-down point cannot exceed the memory limit']);
        if (sizeBytes(val('memoryLow') ?? '') > hard) bad.push(['memoryLow', 'Protected memory cannot exceed the memory limit']);
        if (bad.length) {
          for (const [k] of bad) /** @type {HTMLInputElement} */ (form.elements.namedItem(k)).setAttribute('aria-invalid', 'true');
          error.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, icon('alert', 15), bad.map(([, w]) => w).join('. ')));
          const first = /** @type {HTMLInputElement} */ (form.elements.namedItem(bad[0]?.[0] ?? 'cpus'));
          const folded = first.closest('details');
          if (folded) folded.open = true;
          first.focus();
          return;
        }
      }
      const body =
        m === 'fair'
          ? { mode: m, priority: /** @type {HTMLInputElement | null} */ (prio.querySelector('input:checked'))?.value ?? 'normal' }
          : m === 'capped'
            ? { mode: m, cpus: cpus(), memory: val('memory'), memoryHigh: val('memoryHigh'), memoryLow: val('memoryLow'), pids: val('pids') }
            : { mode: m };
      save.disabled = true;
      save.setAttribute('aria-busy', 'true');
      f.status('Applying…', 'busy');
      try {
        /** @type {LimitsInfo} */
        const r = await api('PUT', base, body);
        editing = false;
        info = r;
        onReading(r);
        toast(r.restarted ? `${name} restarted once. Its limits apply now.` : `${poss(name)} limits apply now`);
        drawForm();
      } catch (err) {
        error.replaceChildren(errorBox(err));
        save.disabled = false;
        save.removeAttribute('aria-busy');
        f.status(limitWords(info), info?.mode === 'off' ? 'off' : 'ok');
      }
    };
    note.replaceChildren(...(!supported ? [h('p', { class: 'notice' }, icon('info', 16), h('span', {}, `CPU and memory limits are not available here: ${i.reason ?? 'this host can\'t set them'}.`))] : []));
    cpuControl.replaceChildren(caps.cpu);
    memoryControl.replaceChildren(caps.memory);
    form.replaceChildren(modes, cpuCol, memoryCol, fairBox, h('div', { class: 'lim-under' }, caps.more, events, error, foot));
    sync();
    baseline = values();
    f.status(limitWords(i), i.mode === 'off' ? 'off' : 'ok');
    drawUsage();
  };

  const load = async () => {
    checkedAt = Date.now();
    /** @type {[LimitsInfo, MachineStatsAnswer | null]} */
    const [next, all] = await Promise.all([api('GET', base), api('GET', '/v1/stats?machine=1').catch(() => null)]);
    info = next;
    machine = all?.machine;
    onReading(next);
    if (!editing && !form.contains(document.activeElement)) drawForm();
    else drawUsage();
    clearTimeout(timer);
    if (f.el.open && f.el.isConnected) timer = window.setTimeout(() => load().catch(() => undefined), 5000);
  };
  f.el.addEventListener('toggle', () => {
    if (f.el.open) {
      if (!info) form.replaceChildren(skelRows(2));
      load().catch((err) => form.replaceChildren(errorBox(err)));
      disk.load().catch(() => undefined);
    } else clearTimeout(timer);
  });
  return {
    el: charts.el,
    limits: f.el,
    /** @param {Tub} t */
    update(t) {
      if (f.el.open) return;
      f.status(limitWords(t.limits), t.limits ? 'ok' : 'off');
      // Keep the header current across sections without a second poll while Limits is visible.
      if (Date.now() - checkedAt > 20_000) {
        const started = Date.now();
        checkedAt = started;
        api('GET', base).catch(() => null).then(reading => {
          if (checkedAt === started && !f.el.open) onReading(reading);
        });
      }
    },
  };
}

// ---- Console ----------------------------------------------------------------------
// A terminal on any running service (a shell through docker exec, owner only),
// and the tub's boot log: every service's lines since it last started, in
// order, like a VM's serial console.

/** Everything a tub printed since it last started, followed while it shows. @param {string} name */
function bootView(name) {
  const starts = h('div', { class: 'boot-starts' });
  const log = h('pre', { class: 'logs boot-log', tabindex: '0', 'aria-label': 'Boot log' });
  const el = h('div', { class: 'boot' }, skelRows(4));
  let drawn = '';
  let on = false;
  /** @type {number | undefined} */
  let timer;
  const load = async () => {
    /** @type {{ since?: string, services: (Service & { startedAt?: string, restarts: number })[], lines: { at: string, service: string, text: string }[], truncated: boolean }} */
    const b = await api('GET', `/v1/tubs/${encodeURIComponent(name)}/boot?tail=1500`);
    const key = JSON.stringify([b.since, b.lines.length, b.lines.at(-1), b.services.map((x) => [x.state, x.restarts])]);
    clearTimeout(timer);
    if (on && el.isConnected) timer = window.setTimeout(() => load().catch(() => undefined), 3000);
    if (key === drawn) return;
    drawn = key;
    if (!b.since) return swap(el, h('p', { class: 'muted small' }, 'Not started yet. Start the tub and its boot log appears here.'));
    const clock = (/** @type {string} */ iso) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    starts.replaceChildren(
      h('span', { class: 'muted small' }, `Started ${new Date(b.since).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}`),
      ...b.services.map((x) => {
        const st = serviceStatus(x);
        return hint(
          h('span', { class: 'boot-svc' }, h('span', { class: 'state-dot', dataset: { tone: st.tone } }), x.service, x.restarts ? h('span', { class: 'boot-restarts' }, `${x.restarts}×`) : null),
          noteBody(x.service, st.text ?? 'Running', [...(x.startedAt ? /** @type {[string, string][]} */ ([['Started', clock(x.startedAt)]]) : []), ...(x.restarts ? /** @type {[string, string][]} */ ([['Restarted', `${x.restarts} times`]]) : [])]),
        );
      }),
    );
    // Stays at the foot while it follows, unless the owner scrolled up to read.
    const atFoot = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const width = Math.max(...b.services.map((x) => x.service.length), 4);
    log.replaceChildren(
      ...(b.truncated ? [h('span', { class: 'boot-more' }, '… earlier lines left out\n')] : []),
      ...b.lines.map((l) => h('span', { class: 'boot-line' }, h('span', { class: 'boot-at' }, clock(l.at)), ' ', h('span', { class: 'boot-from' }, l.service.padEnd(width)), ' ', l.text, '\n')),
    );
    if (!el.contains(log)) swap(el, starts, log);
    if (atFoot || !drawn) log.scrollTop = log.scrollHeight;
  };
  return {
    el,
    /** @param {boolean} now */
    follow(now) {
      if (on === now) return;
      on = now;
      if (on) load().catch((err) => swap(el, errorBox(err)));
      else clearTimeout(timer);
    },
  };
}

/**
 * A terminal on a running service, in a large dialog: xterm.js on a
 * WebSocket to tubd, which runs a shell through docker exec. It says what it
 * is doing (Loading, Connecting, Connected, Ended) and can reconnect or move
 * to another service. Escape goes to the shell (vim needs it); Close closes.
 * @param {string} name @param {string} service @param {string[]} services the services running now
 */
async function terminalDialog(name, service, services) {
  let current = service;
  let moved = false;
  const status = h('span', { class: 'term-status' });
  const host = h('div', { class: 'term-host' });
  const veil = h('div', { class: 'term-veil' });
  const again = btn('refresh', 'Open new shell', { class: 'btn btn-small', hidden: true });
  const pick = /** @type {HTMLSelectElement} */ (h('select', { class: 'term-pick', 'aria-label': 'Service' }, ...services.map((x) => h('option', { value: x, selected: x === current }, x))));
  /** @type {WebSocket | undefined} */
  let ws;
  /** @type {import('./vendor/xterm/xterm.mjs').Terminal | undefined} */
  let term;
  /** @type {import('./vendor/xterm/addon-fit.mjs').FitAddon | undefined} */
  let fit;
  /** @type {ResizeObserver | undefined} */
  let watch;
  /** @param {string} text @param {string} tone @param {boolean} [busy] */
  const say = (text, tone, busy = false) => status.replaceChildren(busy ? pending(text) : h('span', { class: 'state', dataset: { tone } }, h('span', { class: 'state-dot', dataset: { tone } }), text));

  const d = dialog((close) => [
    h(
      'div',
      { class: 'term-top' },
      h('h2', { class: 'dlg-title' }, disc('off', 'terminal'), h('span', {}, name)),
      services.length > 1 ? pick : h('code', { class: 'term-svc' }, current),
      status,
      h('span', { class: 'spacer' }),
      again,
      iconBtn('x', 'Close the terminal', { class: 'btn-quiet', onclick: close }),
    ),
    h('div', { class: 'term-frame' }, host, veil),
    h('p', { class: 'muted small term-foot' }, 'Changes inside a container last until it is recreated (an update or a restart of the tub); lasting changes go in the tub\'s code or data/.'),
  ], undefined, false);
  d.classList.add('term-dialog');
  // Escape belongs to the shell, not the dialog.
  d.addEventListener('cancel', (e) => e.preventDefault());

  const connect = async () => {
    ws?.close();
    again.hidden = true;
    veil.hidden = false;
    veil.replaceChildren(pending(term ? `Connecting to ${current}…` : 'Loading the terminal…'));
    say(term ? 'Connecting…' : 'Loading…', 'busy', true);
    if (!term) {
      const { loadXterm } = await import('./xterm-csp.js');
      const X = await loadXterm();
      term = new X.Terminal({
        fontFamily: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
        fontSize: innerWidth < 600 ? 12 : 13.5,
        lineHeight: 1.2,
        cursorBlink: true,
        scrollback: 5000,
        allowProposedApi: false,
        theme: { background: '#000000', foreground: '#ece7e4', cursor: '#ec3013', cursorAccent: '#000000', selectionBackground: 'rgba(236, 48, 19, 0.35)', black: '#1c1817', brightBlack: '#6b625e' },
      });
      fit = new X.FitAddon();
      term.loadAddon(fit);
      term.open(host);
      fit.fit();
      watch = new ResizeObserver(() => fit?.fit());
      watch.observe(host);
      const enc = new TextEncoder();
      term.onData((data) => ws?.readyState === WebSocket.OPEN && ws.send(enc.encode(data)));
      term.onResize(({ cols, rows }) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'resize', cols, rows })));
      veil.replaceChildren(pending(`Connecting to ${current}…`));
      say('Connecting…', 'busy', true);
    } else if (moved) {
      term.reset();
    } else {
      // A new shell under what the last one showed. The old one can't come back.
      term.write('\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?2004l\x1b[0m\r\n\x1b[2m[new shell]\x1b[0m\r\n');
    }
    moved = false;
    // Asked first over plain HTTP, so a refusal comes with its reason (a refused WebSocket tells the page nothing).
    /** @type {{ ok: boolean, reason?: string }} */
    const can = await api('GET', `/v1/tubs/${encodeURIComponent(name)}/terminal?service=${encodeURIComponent(current)}`).catch((/** @type {Error} */ err) => ({ ok: false, reason: err.message }));
    if (!can.ok) {
      const why = can.reason ?? 'tubd would not open one';
      say('Could not connect', 'bad');
      again.hidden = false;
      veil.replaceChildren(h('div', { class: 'term-fail' }, icon('alert', 18), h('p', {}, `${why}${/[.!?]$/.test(why) ? '' : '.'}`)));
      return;
    }
    const q = new URLSearchParams({ service: current, cols: String(term.cols), rows: String(term.rows) });
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/v1/tubs/${encodeURIComponent(name)}/terminal?${q}`);
    sock.binaryType = 'arraybuffer';
    ws = sock;
    let opened = false;
    sock.onopen = () => {
      opened = true;
      veil.hidden = true;
      say(`Connected to ${current}`, 'ok');
      term?.focus();
    };
    sock.onmessage = (e) => {
      if (typeof e.data !== 'string') return void term?.write(new Uint8Array(e.data));
      try {
        const m = JSON.parse(e.data);
        if (m.type === 'exit') {
          say(m.code === 0 || m.code === null ? 'Ended' : `Ended with exit code ${m.code}`, 'off');
          term?.write('\r\n\x1b[2m[the shell ended]\x1b[0m\r\n');
          again.hidden = false;
        }
      } catch {
        // not a control message
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      again.hidden = false;
      if (!opened) {
        // A WebSocket refused before it opened tells the page nothing: say what is likely, and how to check.
        say('Could not connect', 'bad');
        veil.hidden = false;
        veil.replaceChildren(h('div', { class: 'term-fail' }, icon('alert', 18), h('p', {}, `The connection to ${current} closed before it opened. Try again. Activity says more if it keeps failing.`)));
      } else if (!status.textContent?.startsWith('Ended')) {
        say('Connection lost', 'warn');
        term?.write('\r\n\x1b[2m[connection lost. Open a new shell to continue.]\x1b[0m\r\n');
      }
    };
  };
  again.addEventListener('click', () => connect().catch((err) => say(err instanceof Error ? err.message : String(err), 'bad')));
  pick.addEventListener('change', () => {
    current = pick.value;
    moved = true;
    connect().catch(() => undefined);
  });
  d.addEventListener('close', async () => {
    ws?.close();
    watch?.disconnect();
    term?.dispose();
    (await import('./xterm-csp.js')).pruneSheets();
  });
  await connect().catch((err) => {
    say('Could not load the terminal', 'bad');
    veil.replaceChildren(errorBox(err));
  });
}

// ---- Overview -----------------------------------------------------------------
// The instance at a glance: what Shebang services allow and how much is used,
// then the tubs, the web, the mesh and the latest activity. Each panel loads
// on its own, with a placeholder its own shape until it has.

/** @param {UsageItem} it */
function usageMeter(it) {
  /** @type {Record<string,string>} */
  const names = {mesh:'Mesh devices','relay-addresses':'Web addresses','relay-ports':'Ports',
    apps:'Apps','mqtt-logins':'MQTT logins','turn-bytes':'TURN traffic','email-sends':'Emails · 24h',email:'Recipients · 24h'};
  const cap = it.limit, used = it.used;
  const ratio = typeof cap==='number' && cap>0 && typeof used==='number' ? Math.min(1,used/cap) : undefined;
  const value = used===undefined ? '—' : it.id==='turn-bytes' ? bytes(used) : used.toLocaleString();
  return h('div',{class:'account-stat',dataset:{tone:ratio!==undefined&&ratio>=.9?'warn':'ok'},
      title:used===undefined?'Usage unavailable':it.local?'This instance only':it.id==='turn-bytes'?'Completed sessions since the relay restarted':it.note},
    h('span',{class:'usage-label'},names[it.id]??it.label),
    h('div',{class:'account-number'},h('b',{class:'usage-num'},value),
      typeof cap==='number'?h('span',{},' / '+cap.toLocaleString()):null),
    ratio===undefined?null:h('div',{class:'stat-track'},h('span',{style:'width:'+100*ratio+'%'})));
}

/** @param {ServicesUsage} usage */
function usageItems(usage) {
  const order=['mesh','relay-addresses','relay-ports','apps','mqtt-logins','turn-bytes','email-sends','email'];
  const rows=order.map(id=>usage.items.find(x=>x.id===id)??{id,label:id});
  rows.push(...usage.items.filter(x=>typeof x.used==='number'&&!order.includes(x.id)));
  return rows;
}

/** @param {ServicesUsage} usage */
function accountMeters(usage) {
  return h('div',{class:'account-meters'},usageItems(usage).map(usageMeter));
}

// ---- Grids the owner arranges: the home and a tub's Overview, a tub's pages ---------
//
// Twelve columns on a wide screen, six on a narrow one, one on a phone. Each
// thing on a grid is some columns wide and some rows tall; a row is a
// minimum, so content taller than its rows makes them grow and is never cut.
// Customize, or a long press on any thing, turns the grid into its own
// editor, the way a phone's home screen does: everything wiggles, a thing is
// moved by dragging it and sized by dragging its corner, its badge removes
// it, and Add widget shows what is not there as live previews, each in the
// sizes it comes in. The keyboard does all of it too. Done keeps it for this instance
// (PUT /v1/layouts/:scope); back at the default, it keeps nothing, so what
// tubs offer later still arrives.

/**
 * @typedef {'number' | 'meter' | 'list' | 'chart' | 'status' | 'text' | 'links'} WidgetKind
 * @typedef {{ id: string, title: string, kind: WidgetKind, every: number, size: { w: number, h: number }, show: ('glance' | 'overview')[] }} WidgetInfo
 * @typedef {{ id: string, title: string, widgets: string[] }} PageInfo
 * @typedef {{ widgets: WidgetInfo[], pages: PageInfo[] }} TubWidgets
 * @typedef {{ kind: WidgetKind, value?: any, error?: string, at: string }} WidgetAnswer
 * @typedef {{ id: string, w: number, h: number }} LayoutItem
 * @typedef {{ items: LayoutItem[], seen: string[] }} Layout
 * @typedef {{ id: string, title: string, tub?: string, kind?: WidgetKind, size: { w: number, h: number }, offer?: boolean, make: () => HTMLElement, preview?: () => HTMLElement, about?: string, sizes?: { w: number, h: number }[] }} GridEntry
 */

const GRID_COLS = 12;
const GRID_ROWS = 8;
const NARROW = matchMedia('(max-width: 1000px)');
const PHONE = matchMedia('(max-width: 640px)');
/** The grid's columns at this width. */
const gridCols = () => (PHONE.matches ? 1 : NARROW.matches ? 6 : GRID_COLS);
/** How many of the screen's columns a width (in twelfths) takes. @param {number} w @param {number} cols */
const spanOf = (w, cols) => (cols === GRID_COLS ? w : cols === 1 ? 1 : Math.max(1, Math.round((w * cols) / GRID_COLS)));
const clampTo = (/** @type {number} */ n, /** @type {number} */ lo, /** @type {number} */ hi) => Math.min(hi, Math.max(lo, n));

const KIND_WORDS = /** @type {Record<WidgetKind, string>} */ ({ number: 'A number', meter: 'A meter', list: 'A list', chart: 'A chart', status: 'A status', text: 'Some text', links: 'Links' });
/** The sizes the Add widget sheet offers for each kind of tub widget, besides the one the tub asked for. */
const KIND_SIZES = /** @type {Record<WidgetKind, { w: number, h: number }[]>} */ ({
  number: [{ w: 3, h: 2 }, { w: 4, h: 2 }, { w: 6, h: 2 }],
  status: [{ w: 3, h: 2 }, { w: 6, h: 2 }],
  meter: [{ w: 3, h: 2 }, { w: 6, h: 2 }],
  list: [{ w: 4, h: 3 }, { w: 6, h: 3 }, { w: 6, h: 4 }, { w: 12, h: 3 }],
  chart: [{ w: 4, h: 3 }, { w: 6, h: 3 }, { w: 12, h: 3 }],
  text: [{ w: 4, h: 2 }, { w: 6, h: 2 }, { w: 6, h: 3 }],
  links: [{ w: 3, h: 3 }, { w: 4, h: 2 }, { w: 6, h: 3 }],
});

/**
 * A grid the owner arranges, kept for this instance under `scope`.
 * @param {{ scope: string, label: string, entries: GridEntry[], defaults: LayoutItem[], empty: string, onEdit?: (on: boolean) => void }} o
 */
function arrangeable(o) {
  const known = new Map(o.entries.map((e) => [e.id, e]));
  const grid = h('div', { class: 'wgrid', role: 'list', 'aria-label': o.label });
  const said = h('p', { class: 'sr-only', role: 'status' });
  const hint = h('p', { class: 'wgrid-hint muted small', hidden: true }, 'Drag a widget to move it and its corner to resize it. Arrow keys move the one in focus, Shift and arrows resize it.');
  /** @type {LayoutItem[]} */
  let items = [];
  /** @type {string[]} */
  let seen = [];
  let editing = false;
  let began = '';
  /** @type {Map<string, HTMLElement>} */
  const cells = new Map();
  const defaults = () => o.defaults.filter((x) => known.has(x.id)).map((x) => ({ ...x }));
  const nameOf = (/** @type {string} */ id) => {
    const e = known.get(id);
    return e?.tub ? `${e.tub}: ${e.title}` : e?.title ?? id;
  };
  const unsaved = () => (editing && JSON.stringify(items) !== began ? `Your changes to ${o.label}` : undefined);

  const customize = btn('layout', 'Customize', { class: 'btn btn-small btn-quiet', onclick: () => edit(true) });
  const addBtn = btn('plus', 'Add widget', { class: 'btn btn-small', hidden: true, onclick: () => void addSheet() });
  const resetBtn = h('button', { class: 'btn btn-small btn-quiet', type: 'button', hidden: true, onclick: () => resetAll() }, 'Reset');
  const doneBtn = btn('check', 'Done', { class: 'btn btn-small btn-primary', hidden: true, onclick: () => finish() });
  const tools = h('div', { class: 'wgrid-tools' }, customize, addBtn, resetBtn, doneBtn);

  /** Twelfths a cell spans on this screen (a phone's one column is all twelve). @param {LayoutItem} it */
  const twelfths = (it) => (gridCols() === 1 ? GRID_COLS : it.w);
  /** Puts a cell at its size for this screen. @param {HTMLElement} c @param {LayoutItem} it */
  const fit = (c, it) => {
    c.style.gridColumn = `span ${spanOf(it.w, gridCols())}`;
    c.style.gridRow = `span ${it.h}`;
    if (o.scope.startsWith('tub/')) c.style.setProperty('--rows', String(it.h));
    // Big things wiggle less, as on a phone's home screen.
    c.style.setProperty('--wig', `${Math.max(0.2, 0.95 / Math.sqrt((twelfths(it) * it.h) / 6)).toFixed(2)}deg`);
    const readout = c.querySelector('.wcell-readout');
    if (readout) readout.textContent = `${it.w} × ${it.h}`;
    if (editing) c.setAttribute('aria-label', `${nameOf(it.id)}, ${it.w} by ${it.h}`);
  };
  /** @param {LayoutItem} it */
  const cellOf = (it) => {
    let c = cells.get(it.id);
    if (!c) {
      const e = /** @type {GridEntry} */ (known.get(it.id));
      const body = h('div', { class: 'wcell-body' }, e.make());
      // Each one keeps its own beat, so they do not wiggle in step.
      body.style.animationDelay = `${(-Math.random() * 0.4).toFixed(2)}s`;
      c = h('div', { class: 'wcell', role: 'listitem', dataset: { key: it.id } }, body);
      hook(c, it.id);
      cells.set(it.id, c);
    }
    const body = /** @type {HTMLElement} */ (c.firstElementChild);
    if (editing && !body.querySelector(':scope > .wcell-del')) body.append(...handles(it.id, c));
    if (editing) c.tabIndex = 0;
    else {
      c.removeAttribute('tabindex');
      c.removeAttribute('aria-label');
    }
    fit(c, it);
    return c;
  };
  const draw = () => {
    const list = items.filter((it) => known.has(it.id));
    // Only the starting arrangement can stretch to the tallest widget in a row.
    grid.classList.toggle('even', o.scope.startsWith('tub/') && !editing && JSON.stringify(items) === JSON.stringify(defaults()));
    grid.replaceChildren(...(list.length ? list.map(cellOf) : [h('div', { class: 'wgrid-empty' }, h('p', { class: 'muted' }, o.empty))]));
  };
  /** Moves the cells to where `change` puts them, each sliding from where it was. @param {() => void} change @param {HTMLElement} [still] one the pointer holds */
  const flip = (change, still) => {
    const was = new Map([...cells].map(([k, c]) => [k, c.isConnected ? c.getBoundingClientRect() : null]));
    change();
    if (calm()) return;
    for (const [k, c] of cells) {
      const a = was.get(k);
      if (!a || !c.isConnected || c === still) continue;
      const b = c.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (Math.abs(dx) + Math.abs(dy) > 1) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' });
    }
  };
  const tell = (/** @type {string} */ text) => (said.textContent = text);
  const itemOf = (/** @type {string} */ id) => items.find((x) => x.id === id);

  /** Moves a thing to place `j`. @param {string} id @param {number} j @param {HTMLElement} [still] */
  const moveTo = (id, j, still) => {
    const i = items.findIndex((x) => x.id === id);
    j = clampTo(j, 0, items.length - 1);
    if (i < 0 || i === j) return;
    flip(() => {
      items.splice(j, 0, .../** @type {LayoutItem[]} */ (items.splice(i, 1)));
      draw();
    }, still);
    tell(`${nameOf(id)}: place ${j + 1} of ${items.length}`);
  };
  /** Sizes a thing to w twelfths by h rows. @param {string} id @param {number} w @param {number} hh */
  const sizeTo = (id, w, hh) => {
    const it = itemOf(id);
    const c = cells.get(id);
    if (!it || !c) return;
    w = clampTo(w, 1, GRID_COLS);
    hh = clampTo(hh, 1, GRID_ROWS);
    if (w === it.w && hh === it.h) return;
    flip(() => {
      it.w = w;
      it.h = hh;
      fit(c, it);
    });
    tell(`${nameOf(id)}: ${w} columns wide, ${hh} rows tall`);
  };

  /** What a cell wears while editing: the remove badge, the corner to size it by, the size while sizing. @param {string} id @param {HTMLElement} c */
  const handles = (id, c) => {
    const del = h('button', { class: 'wcell-del', type: 'button', 'aria-label': `Remove ${nameOf(id)}`, tabindex: -1, onclick: () => remove(id) }, icon('minus', 14));
    const corner = h('span', { class: 'wcell-corner', 'aria-hidden': 'true' }, icon('corner', 22));
    corner.addEventListener('pointerdown', (ev) => dragSize(ev, id, c));
    return [del, corner, h('span', { class: 'wcell-readout', 'aria-hidden': 'true' })];
  };
  const unhandle = () => {
    for (const c of cells.values()) c.querySelectorAll('.wcell-del, .wcell-corner, .wcell-readout').forEach((x) => x.remove());
  };

  // ---- Touch and pointer: hold to start, drag the thing itself ----------------
  /** @type {{ id: string, c: HTMLElement } | null} */
  let held = null;
  // A drag in progress stops the page scrolling under the finger (the first touchmove decides).
  grid.addEventListener('touchmove', (e) => held && e.cancelable && e.preventDefault(), { passive: false });

  /** @param {HTMLElement} c @param {string} id */
  const hook = (c, id) => {
    c.addEventListener('contextmenu', (e) => (c.classList.contains('pressing') || held) && e.preventDefault());
    c.addEventListener('keydown', (ev) => {
      if (!editing || ev.target !== c) return;
      const it = itemOf(id);
      if (!it) return;
      const dir = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[ev.key];
      if (dir && ev.shiftKey) {
        ev.preventDefault();
        const across = ev.key === 'ArrowLeft' || ev.key === 'ArrowRight';
        if (across) sizeTo(id, it.w + dir * (GRID_COLS / Math.max(1, gridCols() === 1 ? GRID_COLS : gridCols())), it.h);
        else sizeTo(id, it.w, it.h + dir);
      } else if (dir) {
        ev.preventDefault();
        moveTo(id, items.indexOf(it) + dir);
        c.focus();
      } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault();
        remove(id);
      }
    });
    c.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || held) return;
      const t = /** @type {Element} */ (ev.target);
      if (t.closest('.wcell-del, .wcell-corner')) return;
      if (editing) return pressToDrag(ev, c, id);
      // Not editing: a long press starts editing, and the finger keeps the thing.
      const x0 = ev.clientX, y0 = ev.clientY;
      c.classList.add('pressing');
      const timer = setTimeout(() => {
        c.classList.remove('pressing');
        stop();
        navigator.vibrate?.(8);
        swallowClick();
        edit(true, false);
        lift(ev, c, id, x0, y0);
      }, 480);
      const away = (/** @type {PointerEvent} */ e) => Math.hypot(e.clientX - x0, e.clientY - y0) > 8 && cancel();
      const cancel = () => {
        clearTimeout(timer);
        c.classList.remove('pressing');
        stop();
      };
      const stop = () => {
        window.removeEventListener('pointermove', away);
        window.removeEventListener('pointerup', cancel);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('scroll', cancel, true);
      };
      window.addEventListener('pointermove', away);
      window.addEventListener('pointerup', cancel);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('scroll', cancel, true);
    });
  };
  /** The click that ends a long press is not a click on what was under it. */
  const swallowClick = () => {
    const eat = (/** @type {Event} */ e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 700);
  };
  /** Editing: a mouse drags at once; a finger holds a moment first, so a swipe still scrolls. @param {PointerEvent} ev @param {HTMLElement} c @param {string} id */
  const pressToDrag = (ev, c, id) => {
    const x0 = ev.clientX, y0 = ev.clientY;
    const touch = ev.pointerType !== 'mouse';
    let timer = 0;
    const go = (/** @type {PointerEvent} */ e) => {
      stop();
      lift(e, c, id, x0, y0);
    };
    const onMove = (/** @type {PointerEvent} */ e) => {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < 5) return;
      if (touch) stop(); // moved before the hold: a scroll
      else go(e);
    };
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    if (touch) timer = window.setTimeout(() => go(ev), 220);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };
  /**
   * The thing comes off the grid and follows the pointer; the others make
   * room as it passes over them, and it settles into its place on release.
   * @param {PointerEvent} ev @param {HTMLElement} c @param {string} id @param {number} x0 @param {number} y0 where the press began
   */
  const lift = (ev, c, id, x0, y0) => {
    held = { id, c };
    const g0 = grid.getBoundingClientRect();
    const off = { x: x0 - (g0.left + c.offsetLeft), y: y0 - (g0.top + c.offsetTop) };
    let x = ev.clientX, y = ev.clientY;
    let quietUntil = 0;
    let tx = 0, ty = 0;
    c.classList.add('lifted');
    grid.classList.add('holding');
    const follow = () => {
      const g = grid.getBoundingClientRect();
      tx = x - off.x - (g.left + c.offsetLeft);
      ty = y - off.y - (g.top + c.offsetTop);
      c.style.translate = `${tx}px ${ty}px`;
    };
    const reorder = () => {
      if (performance.now() < quietUntil) return;
      const over = /** @type {HTMLElement | undefined} */ (document.elementsFromPoint(x, y).map((el) => el.closest('.wcell')).find((el) => el && el !== c && grid.contains(el)));
      if (!over) return;
      const to = items.findIndex((it) => it.id === over.dataset.key);
      const from = items.findIndex((it) => it.id === id);
      if (to < 0 || from < 0) return;
      const r = over.getBoundingClientRect();
      const after = gridCols() === 1 ? y > r.top + r.height / 2 : x > r.left + r.width / 2;
      let j = to + (after ? 1 : 0);
      if (j > from) j -= 1;
      if (j === from) return;
      quietUntil = performance.now() + 180;
      moveTo(id, j, c);
      follow();
    };
    // Near the window's top or bottom edge, the page scrolls along.
    let frame = 0;
    const edgeScroll = () => {
      const edge = 70;
      const by = y < edge ? -(edge - y) / 4 : y > innerHeight - edge ? (y - (innerHeight - edge)) / 4 : 0;
      if (by) {
        scrollBy(0, by);
        follow();
        reorder();
      }
      frame = requestAnimationFrame(edgeScroll);
    };
    frame = requestAnimationFrame(edgeScroll);
    const onMove = (/** @type {PointerEvent} */ e) => {
      x = e.clientX;
      y = e.clientY;
      follow();
      reorder();
    };
    const onUp = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      held = null;
      grid.classList.remove('holding');
      c.classList.remove('lifted');
      c.style.translate = '';
      if (!calm() && (tx || ty)) c.animate([{ translate: `${tx}px ${ty}px` }, { translate: '0px 0px' }], { duration: 300, easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)' });
    };
    follow();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  /** Dragging the corner: it snaps to the grid's columns and rows as it goes. @param {PointerEvent} ev @param {string} id @param {HTMLElement} c */
  const dragSize = (ev, id, c) => {
    const it = itemOf(id);
    if (ev.button !== 0 || !it) return;
    ev.preventDefault();
    ev.stopPropagation();
    held = { id, c };
    const handle = /** @type {HTMLElement} */ (ev.currentTarget);
    handle.setPointerCapture(ev.pointerId);
    c.classList.add('sizing');
    fit(c, it);
    const cs = getComputedStyle(grid);
    const gap = Number.parseFloat(cs.columnGap) || 14;
    const cols = gridCols();
    const colW = (grid.clientWidth - gap * (cols - 1)) / cols + gap;
    const rowH = (Number.parseFloat(cs.getPropertyValue('--row')) || 76) + gap;
    const start = { x: ev.clientX, y: ev.clientY, w: it.w, h: it.h };
    const onMove = (/** @type {PointerEvent} */ e) => {
      const w = cols === 1 ? it.w : Math.round(start.w + ((e.clientX - start.x) / colW) * (GRID_COLS / cols));
      sizeTo(id, w, Math.round(start.h + (e.clientY - start.y) / rowH));
    };
    const onUp = () => {
      held = null;
      c.classList.remove('sizing');
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  };

  /** @param {string} id */
  const remove = (id) => {
    const c = cells.get(id);
    const gone = () =>
      flip(() => {
        items = items.filter((x) => x.id !== id);
        draw();
      });
    if (c && !calm()) c.animate([{ scale: '1', opacity: 1 }, { scale: '0.7', opacity: 0 }], { duration: 170, easing: 'ease-in' }).finished.then(gone, gone);
    else gone();
    tell(`Removed ${nameOf(id)}. Add widget brings it back.`);
    const next = /** @type {HTMLElement | undefined} */ (c?.nextElementSibling ?? c?.previousElementSibling ?? undefined);
    (next?.classList.contains('wcell') ? next : addBtn).focus();
  };
  /** @param {GridEntry} e @param {{ w: number, h: number }} size */
  const put = (e, size) => {
    if (itemOf(e.id)) return;
    items.push({ id: e.id, w: size.w, h: size.h });
    draw();
    const c = cells.get(e.id);
    if (!c) return;
    c.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
    if (!calm()) c.animate([{ scale: '0.6', opacity: 0 }, { scale: '1', opacity: 1 }], { duration: 380, easing: 'cubic-bezier(0.2, 1.2, 0.3, 1)' });
    c.focus({ preventScroll: true });
    tell(`Added ${nameOf(e.id)}.`);
  };

  // ---- Add widget: a gallery of live previews, then one widget's sizes --------
  const addSheet = async () => {
    /** @type {Map<string, Tub>} */
    const looks = new Map((/** @type {Tub[] | null} */ (await api('GET', '/v1/tubs').catch(() => null)) ?? []).map((t) => [t.name, t]));
    const missing = o.entries.filter((e) => !itemOf(e.id));
    const srcName = (/** @type {string | undefined} */ tub) => tub ?? 'shebang tubs';
    const markOf = (/** @type {string | undefined} */ tub) =>
      tub ? tubMark(/** @type {Tub} */ (looks.get(tub) ?? { name: tub }), undefined, 'mini') : h('span', { class: 'mark mini wsrc-own' }, h('img', { src: '/favicon.svg', alt: '' }));
    const sources = [...new Set(missing.map((e) => e.tub ?? ''))].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
    const host = h('div', { class: 'wsheet-view' });
    /** @type {() => void} */
    let close = () => undefined;
    /** @param {HTMLElement} view @param {1 | -1 | 0} dir */
    const show = (view, dir) => {
      host.replaceChildren(view);
      if (dir && !calm()) view.animate([{ translate: `${dir * 28}px 0`, opacity: 0 }, { translate: '0 0', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
      /** @type {HTMLElement | null} */ (view.querySelector('[data-first]'))?.focus();
    };
    /** @param {HTMLElement | null} left @param {(string | Node)[]} title */
    const head = (left, ...title) => h('div', { class: 'wsheet-head' }, left ?? h('span', { class: 'wsheet-gap' }), h('div', { class: 'wsheet-title' }, ...title), iconBtn('x', 'Close', { class: 'btn-quiet', onclick: () => close() }));
    const back = (/** @type {() => void} */ to) => iconBtn('back', 'Back', { class: 'btn-quiet', onclick: to });

    /** @param {GridEntry} e @param {() => void} from */
    const tile = (e, from) =>
      h(
        'button',
        { class: `wtile ${e.size.w >= 7 ? 'wtile-wide' : ''}`, type: 'button', onclick: () => show(detail(e, from), 1) },
        widgetPreview(e, e.size, 240),
        h('span', { class: 'wtile-name' }, e.title),
        h('span', { class: 'wtile-src' }, srcName(e.tub)),
      );
    const gallery = () => {
      const search = h('input', { type: 'search', class: 'wsheet-search', placeholder: 'Search widgets', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search widgets', dataset: { first: '1' } });
      const tiles = missing.map((e) => ({ e, el: tile(e, () => show(gallery(), -1)) }));
      const none = h('p', { class: 'muted wsheet-none', hidden: true }, 'No widget matches that.');
      const srcs = h(
        'section',
        { class: 'wsheet-sec' },
        h('h3', {}, 'Sources'),
        h(
          'ul',
          { class: 'wsrc' },
          sources.map((s) => {
            const n = missing.filter((e) => (e.tub ?? '') === s).length;
            return h('li', {}, h('button', { class: 'wsrc-row', type: 'button', onclick: () => show(source(s || undefined), 1) }, markOf(s || undefined), h('span', { class: 'wsrc-name' }, srcName(s || undefined)), h('span', { class: 'muted small' }, `${n} widget${n === 1 ? '' : 's'}`), icon('chevron', 16)));
          }),
        ),
      );
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        let any = false;
        for (const t of tiles) {
          const hit = !q || `${t.e.title} ${srcName(t.e.tub)} ${t.e.kind ?? ''}`.toLowerCase().includes(q);
          t.el.hidden = !hit;
          any ||= hit;
        }
        none.hidden = any;
        srcs.hidden = !!q;
      });
      return h(
        'div',
        { class: 'wsheet-page' },
        head(null, h('span', { class: 'wsheet-search-wrap' }, icon('search', 16), search)),
        h(
          'div',
          { class: 'wsheet-scroll' },
          missing.length
            ? [h('section', { class: 'wsheet-sec' }, h('h3', {}, 'Widgets'), h('div', { class: 'wgal' }, tiles.map((t) => t.el)), none), sources.length > 1 ? srcs : null]
            : h('div', { class: 'wsheet-empty' }, icon('check', 22), h('p', {}, `All widgets are on ${o.label}.`)),
        ),
      );
    };
    /** @param {string | undefined} tub */
    const source = (tub) => {
      const list = missing.filter((e) => e.tub === tub);
      return h(
        'div',
        { class: 'wsheet-page' },
        head(back(() => show(gallery(), -1)), markOf(tub), h('span', {}, srcName(tub))),
        h('div', { class: 'wsheet-scroll' }, h('div', { class: 'wgal' }, list.map((e) => tile(e, () => show(source(tub), -1))))),
      );
    };
    /** One widget: its sizes side by side, swiped or stepped through, then added. @param {GridEntry} e @param {() => void} from */
    const detail = (e, from) => {
      const sizes = sizesOf(e);
      let at = Math.max(0, sizes.findIndex((s) => s.w === e.size.w && s.h === e.size.h));
      const pages = sizes.map((s) => h('div', { class: 'wpage' }, widgetPreview(e, s, 300), h('p', { class: 'wpage-size' }, sizeName(s), h('span', { class: 'muted' }, ` · ${s.w} × ${s.h}`))));
      const pager = h('div', { class: 'wpager', tabindex: 0, role: 'group', 'aria-label': 'Sizes. Arrow keys change the size.' }, pages);
      const dots = sizes.map((s, i) => h('button', { class: 'wdot', type: 'button', 'aria-label': `${sizeName(s)}, ${s.w} by ${s.h}`, onclick: () => go(i) }));
      const prev = iconBtn('chevron', 'Smaller', { class: 'btn-quiet wpager-step wpager-prev', onclick: () => go(at - 1) });
      const next = iconBtn('chevron', 'Larger', { class: 'btn-quiet wpager-step', onclick: () => go(at + 1) });
      const mark = () => {
        dots.forEach((d, i) => (i === at ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
        prev.disabled = at === 0;
        next.disabled = at === sizes.length - 1;
      };
      const go = (/** @type {number} */ i) => {
        at = clampTo(i, 0, sizes.length - 1);
        pager.scrollTo({ left: at * pager.clientWidth, behavior: calm() ? 'auto' : 'smooth' });
        mark();
      };
      pager.addEventListener('scroll', () => {
        const i = Math.round(pager.scrollLeft / Math.max(1, pager.clientWidth));
        if (i !== at) {
          at = i;
          mark();
        }
      });
      pager.addEventListener('keydown', (ev) => {
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
          ev.preventDefault();
          go(at + (ev.key === 'ArrowRight' ? 1 : -1));
        }
      });
      requestAnimationFrame(() => {
        pager.scrollLeft = at * pager.clientWidth;
        mark();
      });
      const add = btn('plus', 'Add', {
        class: 'btn btn-primary wsheet-add',
        dataset: { first: '1' },
        onclick: () => {
          close();
          put(e, sizes[at]);
        },
      });
      return h(
        'div',
        { class: 'wsheet-page' },
        head(back(from), markOf(e.tub), h('span', {}, srcName(e.tub))),
        h(
          'div',
          { class: 'wsheet-scroll wdetail' },
          h('h2', { class: 'wdetail-title' }, e.title),
          h('p', { class: 'muted wdetail-about' }, e.about ?? (e.kind ? `${KIND_WORDS[e.kind]} from ${e.tub}.` : '')),
          pager,
          sizes.length > 1 ? h('div', { class: 'wpager-nav' }, prev, h('div', { class: 'wdots' }, dots), next) : null,
        ),
        h('div', { class: 'wsheet-foot' }, add),
      );
    };
    const d = dialog((c) => {
      close = c;
      return [h('div', { class: 'wsheet-grab', 'aria-hidden': 'true' }), host];
    }, undefined, false);
    d.classList.add('wsheet');
    d.setAttribute('aria-label', `Add a widget to ${o.label}`);
    // A press on the dimmed page around the sheet closes it.
    d.addEventListener('click', (ev) => ev.target === d && close());
    show(gallery(), 0);
  };
  const resetAll = () => {
    flip(() => {
      items = defaults();
      draw();
    });
    tell(`${o.label} is back as it started. Done keeps it.`);
  };

  /** @param {boolean} on @param {boolean} [focus] */
  const edit = (on, focus = true) => {
    editing = on;
    grid.classList.toggle('editing', on);
    hint.hidden = !on;
    customize.hidden = on;
    addBtn.hidden = resetBtn.hidden = doneBtn.hidden = !on;
    o.onEdit?.(on);
    if (on) {
      began = JSON.stringify(items);
      unsavedWork.add(unsaved);
    } else {
      unsavedWork.delete(unsaved);
      unhandle();
    }
    draw();
    if (!focus) return;
    if (on) /** @type {HTMLElement | null} */ (grid.querySelector('.wcell'))?.focus({ preventScroll: true });
    else customize.focus();
  };
  // Esc, like a tap on Done.
  grid.addEventListener('keydown', (ev) => {
    if (editing && ev.key === 'Escape' && !held) {
      ev.preventDefault();
      void finish();
    }
  });
  const finish = async () => {
    const offered = o.entries.filter((e) => e.offer).map((e) => e.id);
    const scope = `/v1/layouts/${o.scope}`;
    try {
      // Back at the default: keep nothing, so what tubs offer later still arrives.
      if (JSON.stringify(items) === JSON.stringify(defaults())) await api('DELETE', scope);
      else await api('PUT', scope, { items, seen: (seen = [...new Set([...seen, ...offered])]) });
      edit(false);
    } catch (err) {
      toast(`${o.label} was not saved: ${err instanceof Error ? err.message : String(err)}`, 'bad');
    }
  };

  // Columns change with the screen's width; each cell's span with them.
  const refit = () => {
    if (!grid.isConnected && cells.size) {
      NARROW.removeEventListener('change', refit);
      PHONE.removeEventListener('change', refit);
      return;
    }
    for (const it of items) {
      const c = cells.get(it.id);
      if (c) fit(c, it);
    }
  };
  NARROW.addEventListener('change', refit);
  PHONE.addEventListener('change', refit);

  return {
    el: h('div', { class: 'wgrid-wrap' }, hint, grid, said),
    tools,
    /** Loads the owner's layout, or the default, and draws it. */
    async load() {
      /** @type {Layout | null} */
      const l = await api('GET', `/v1/layouts/${o.scope}`).catch(() => null);
      if (l) {
        seen = l.seen;
        items = l.items.filter((it) => known.has(it.id)).map((x) => ({ ...x }));
        // What a tub has offered here since: once, at the end.
        for (const e of o.entries) if (e.offer && !seen.includes(e.id) && !items.some((x) => x.id === e.id)) items.push({ id: e.id, w: e.size.w, h: e.size.h });
      } else {
        items = defaults();
      }
      draw();
    },
  };
}

/** The sizes the Add widget sheet offers for a thing: its own first, then the usual ones for its kind, smallest first. @param {GridEntry} e */
function sizesOf(e) {
  const usual = e.sizes ?? (e.kind ? KIND_SIZES[e.kind] : []);
  const all = [e.size, ...usual].filter((s, i, list) => list.findIndex((x) => x.w === s.w && x.h === s.h) === i);
  return all.sort((a, b) => a.w * a.h - b.w * b.h || a.w - b.w);
}
/** @param {{ w: number, h: number }} s */
const sizeName = (s) => (s.w >= 10 ? 'Wide' : s.w <= 4 && s.h <= 2 ? 'Small' : s.w * s.h >= 24 ? 'Large' : 'Medium');

/** How a grid is measured for a preview: a wide screen's, whatever this one is. */
const PREVIEW_GRID = { width: 1180, gap: 14, row: 76 };
/**
 * A live copy of a grid thing at a size, scaled down to fit where it is put
 * (never up), and inert: something to look at, not to use.
 * @param {GridEntry} e @param {{ w: number, h: number }} size @param {number} maxH the tallest it may be drawn
 */
function widgetPreview(e, size, maxH) {
  // On a phone every thing is the screen's width, so that is how it is shown.
  const col = (PREVIEW_GRID.width - PREVIEW_GRID.gap * (GRID_COLS - 1)) / GRID_COLS;
  const width = PHONE.matches ? Math.min(560, innerWidth - 32) : Math.round(col * size.w + PREVIEW_GRID.gap * (size.w - 1));
  const height = Math.round(PREVIEW_GRID.row * size.h + PREVIEW_GRID.gap * (size.h - 1));
  const stage = h('div', { class: 'wprev-stage' }, h('div', { class: 'wcell-body' }, (e.preview ?? e.make)()));
  stage.style.width = `${width}px`;
  stage.style.minHeight = `${height}px`;
  const box = h('div', { class: 'wprev-box' }, stage);
  const wrap = h('div', { class: 'wprev', 'aria-hidden': 'true' }, box);
  wrap.inert = true;
  const fitIt = () => {
    const avail = wrap.clientWidth;
    if (!avail) return;
    const k = Math.min(1, avail / width, maxH / Math.max(height, stage.offsetHeight));
    stage.style.transform = `scale(${k})`;
    box.style.width = `${width * k}px`;
    box.style.height = `${stage.offsetHeight * k}px`;
  };
  const ro = new ResizeObserver(fitIt);
  ro.observe(wrap);
  ro.observe(stage);
  return wrap;
}

/**
 * The grid entries for a tub's widgets. Away from the tub's own page they
 * are named, and carry the tub's icon unless it is one of tubs core's own.
 * @param {string} tub @param {WidgetInfo[]} widgets @param {'glance' | null} place
 */
function widgetEntries(tub, widgets, place) {
  return widgets.map((w) => /** @type {GridEntry} */ ({ id: `${tub}/${w.id}`, title: w.title, tub, kind: w.kind, size: w.size, about: `${KIND_WORDS[w.kind]} from ${tub}, fresh every ${w.every < 60 ? `${w.every} seconds` : `${Math.round(w.every / 60)} minutes`}.`, offer: place ? w.show.includes(place) : false, make: () => tubWidget(tub, w) }));
}

// ---- A tub's widgets ----------------------------------------------------------

/**
 * One of a tub's widgets: its title and its data, drawn here in the
 * dashboard's own look (tubd fetched and checked it), kept current at the
 * pace the tub asked for while it is on screen.
 * @param {string} tub @param {WidgetInfo} w
 */
function tubWidget(tub, w) {
  const body = h('div', { class: 'wg-body' }, skelRows(2));
  const el = h(
    'section',
    { class: 'panel wg', dataset: { kind: w.kind } },
    h('div', { class: 'ov-head' }, h('h2', {}, w.title)),
    body,
  );
  const path = `/v1/tubs/${encodeURIComponent(tub)}/widgets/${encodeURIComponent(w.id)}`;
  let away = 0;
  const load = async () => {
    /** @type {WidgetAnswer} */
    const a = await api('GET', path);
    swap(body, ...widgetBody(a));
  };
  const tick = async () => {
    // Off the page for two beats running (not just moved on the grid): stop.
    if (!el.isConnected) {
      if (++away > 1) return;
    } else away = 0;
    // Not while its section is closed, the tab hidden or a dialog up.
    if (el.isConnected && !el.closest('details:not([open])') && !document.hidden && !document.querySelector('dialog[open]')) await load().catch((err) => swap(body, errorBox(err)));
    setTimeout(tick, Math.max(5, w.every) * 1000);
  };
  load()
    .catch((err) => swap(body, errorBox(err)))
    .finally(() => setTimeout(tick, Math.max(5, w.every) * 1000));
  return el;
}

/** A number as people read it. @param {number | string} n */
const shown = (n) => (typeof n === 'number' ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : n);

/** What a widget's data looks like, by kind. @param {WidgetAnswer} a @returns {(Node | null)[]} */
function widgetBody(a) {
  if (a.error || !a.value) return [h('p', { class: 'wg-error' }, icon('alert', 15), h('span', {}, a.error ?? 'Nothing yet.'))];
  const v = a.value;
  const tone = (/** @type {string | undefined} */ t) => ({ tone: t ?? '' });
  switch (v.kind) {
    case 'number':
      return [
        h('div', { class: 'wg-num', dataset: tone(v.tone) }, h('b', {}, String(shown(v.value))), v.unit ? h('span', { class: 'wg-unit' }, v.unit) : null, typeof v.change === 'number' && v.change !== 0 ? h('span', { class: 'wg-change' }, `${v.change > 0 ? '+' : '−'}${shown(Math.abs(v.change))}`) : null),
        v.label ? h('p', { class: 'muted small' }, v.label) : null,
      ];
    case 'meter': {
      const frac = Math.min(1, Math.max(0, v.value / v.max));
      return [
        h('div', { class: 'wg-num', dataset: tone(v.tone) }, h('b', {}, String(shown(v.value))), h('span', { class: 'wg-unit' }, `of ${shown(v.max)}${v.unit ? ` ${v.unit}` : ''}`)),
        h('div', { class: 'meter wg-meter', dataset: tone(v.tone) }, h('span', { class: 'meter-fill', style: `transform: scaleX(${frac})` })),
        v.label ? h('p', { class: 'muted small' }, v.label) : null,
      ];
    }
    case 'list':
      if (!v.items.length) return [h('p', { class: 'muted small' }, 'Nothing here yet.')];
      return [
        h(
          'ul',
          { class: 'wg-list' },
          v.items.map((/** @type {{ title: string, detail?: string, value?: string, tone?: string, url?: string }} */ it) =>
            h(
              'li',
              { class: 'wg-item' },
              it.tone ? h('span', { class: 'state-dot', dataset: { tone: it.tone } }) : null,
              h('span', { class: 'wg-item-text' }, it.url ? h('a', { href: it.url, target: '_blank', rel: 'noopener noreferrer' }, it.title) : h('span', { class: 'wg-item-title' }, it.title), it.detail ? h('span', { class: 'muted small' }, it.detail) : null),
              it.value ? h('span', { class: 'wg-item-value', dataset: tone(it.tone) }, it.value) : null,
            ),
          ),
        ),
        v.more ? h('p', { class: 'muted small' }, `and ${v.more} more`) : null,
      ];
    case 'chart': {
      const pts = /** @type {number[]} */ (v.points);
      if (pts.length < 2) return [h('p', { class: 'muted small' }, 'Not enough points to draw yet.')];
      const lo = v.min ?? Math.min(...pts), hi = v.max ?? Math.max(...pts);
      const span = hi - lo || 1;
      const xy = pts.map((p, i) => `${((i / (pts.length - 1)) * 100).toFixed(2)},${(30 - ((p - lo) / span) * 28).toFixed(2)}`);
      const svg = document.createElementNS(SVG_NS, 'svg');
      for (const [k, val] of Object.entries({ viewBox: '0 0 100 32', preserveAspectRatio: 'none', class: 'wg-chart', 'aria-hidden': 'true' })) svg.setAttribute(k, val);
      const area = document.createElementNS(SVG_NS, 'polygon');
      area.setAttribute('points', `0,32 ${xy.join(' ')} 100,32`);
      area.setAttribute('class', 'wg-chart-area');
      const line = document.createElementNS(SVG_NS, 'polyline');
      line.setAttribute('points', xy.join(' '));
      line.setAttribute('class', 'wg-chart-line');
      line.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.append(area, line);
      const last = /** @type {number} */ (pts.at(-1));
      return [
        h('div', { class: 'wg-num', dataset: tone(v.tone) }, h('b', {}, String(shown(last))), v.unit ? h('span', { class: 'wg-unit' }, v.unit) : null),
        h('div', { class: 'wg-chart-box', dataset: tone(v.tone), role: 'img', 'aria-label': `${v.label ?? 'Chart'}: from ${shown(pts[0] ?? 0)} to ${shown(last)}${v.unit ? ` ${v.unit}` : ''}, low ${shown(Math.min(...pts))}, high ${shown(Math.max(...pts))}` }, svg),
        v.label ? h('p', { class: 'muted small' }, v.label) : null,
      ];
    }
    case 'status':
      return [h('div', { class: 'wg-status' }, h('span', { class: 'state-dot', dataset: { tone: v.tone } }), h('b', { dataset: tone(v.tone) }, v.state)), v.detail ? h('p', { class: 'muted small' }, v.detail) : null];
    case 'text':
      return String(v.text).split(/\n{2,}/).map((p) => h('p', { class: 'wg-text' }, p));
    case 'links':
      if (!v.links.length) return [h('p', { class: 'muted small' }, 'No links yet.')];
      return [h('ul', { class: 'wg-links' }, v.links.map((/** @type {{ title: string, url: string }} */ l) => h('li', {}, h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, icon('external', 14), h('span', {}, l.title)))))];
    default:
      return [h('p', { class: 'muted small' }, 'This dashboard does not know how to show this widget yet.')];
  }
}

/** Shebang services on the overview: the allowance, as meters and rates. */
function servicesOverview() {
  const body = h('div', { class: 'usage-grid' }, Array.from({ length: 4 }, () => h('div', { class: 'usage' }, skel('skel-line w-60 thin'), skel('skel-line w-30 tall'), skel('skel-line w-100 thin'))));
  const tier = h('span', {});
  const el = h('section', { class: 'panel ov-services' }, h('div', { class: 'ov-head' }, h('h2', {}, shebangMark(18), 'Shebang services'), tier), body);
  (async () => {
    /** @type {[Instance, ShebangServicesStatus | null]} */
    const [inst, st] = await Promise.all([api('GET', '/v1/instance'), api('GET', '/v1/services').catch(() => null)]);
    // The full usage comparison is only available in the beta.
    if (!inServicesBeta(inst, st)) {
      swap(
        body,
        h(
          'div',
          { class: 'ov-empty' },
          h('p', { class: 'muted' }, 'Use Shebang MESH to connect your devices and SbIS to sign in to your apps.'),
          h('a', { class: 'btn btn-small', href: '#/settings/services' }, !inst?.services?.agreed ? 'Set up Shebang services' : !st?.connected ? 'Connect your account' : 'Shebang services settings'),
        ),
      );
      return;
    }
    /** @type {ServicesUsage} */
    const u = await api('GET', '/v1/services/usage');
    tier.replaceChildren(h('a',{class:'ov-more',href:'#/settings/services'},'Limits',icon('chevron')));
    body.className='account-usage';
    swap(body,accountMeters(u));
  })().catch((err) => swap(body, errorBox(err)));
  return el;
}

/** One live destination per tub. An unrelated running worker cannot serve a stopped app.
 * @param {Tub} tub */
function appAddress(tub) {
  const running = new Set(tub.services.filter(s => s.state === 'running').map(s => s.service));
  if (!running.size || placeOf(tub) === 'hidden') return;
  const ports = tub.publics ?? [];
  const active = ports.filter(p => running.has(p.service));
  const hosts = active.flatMap(p => p.addresses).filter(host => !tub.paused?.includes(host));
  const primary = !ports.length || (tub.domain && hosts.includes(tub.domain));
  const choices = [
    primary && !tub.paused?.includes(tub.domain ?? '') ? tub.leaderUrl || tub.publicUrl : undefined,
    ...hosts.map(host => 'https://' + host),
    ...(tub.external ?? []).filter(e => running.has(e.service)).map(e => e.url),
    ...active.map(p => p.url),
    ports.length ? undefined : tub.url,
  ];
  return choices.find(url => url && /^https?:\/\//i.test(url));
}

function appsOverview() {
  const body = h('div', { class: 'app-links' }, skelRows(2));
  const count = h('span', { class: 'app-count' });
  const el = h('section', { class: 'panel ov-apps' },
    h('div', { class: 'ov-head' }, h('h2', {}, icon('grid'), 'Apps', count),
      h('a', { class: 'ov-more', href: '#/tubs', 'aria-label': 'View all tubs' }, icon('chevron'))), body);
  let last = '';
  return {
    el,
    /** @param {Tub[] | null} tubs */
    set(tubs) {
      const apps = (tubs ?? []).flatMap(t => {
        const url = appAddress(t);
        return url ? [{ name: t.name, icon: t.icon, iconUrl: t.iconUrl, color: t.color, app: t.app, url }] : [];
      }).sort((a, b) => a.name.localeCompare(b.name));
      const key = JSON.stringify(tubs ? apps : null);
      if (key === last) return;
      last = key;
      setText(count, tubs ? String(apps.length) : '');
      body.replaceChildren(...apps.map(app =>
        out(app.url, { title: app.url, 'aria-label': 'Open ' + app.name + ' in a new tab' },
          tubMark(app), h('span', {}, h('strong', {}, app.name), h('small', {}, bare(app.url))), icon('external'))));
      if (!apps.length) body.append(h('p', { class: 'muted small' }, tubs ? 'No running apps with a web link.' : 'Couldn’t check apps. Retrying…'));
    },
  };
}

/**
 * @typedef {{ name: string, hostname: string, addresses: string[], online: boolean, tub?: string, network?: string, disabled?: boolean, project?: { part: string, place?: string } }} MeshPeer
 * @typedef {{ nodes: MeshPeer[], networks?: { name: string, color?: string, isolated: boolean }[], rules?: { from: string, to: string, ports: string[] }[] }} MeshSnapshot
 * @typedef {{ nodes: {name:string, online:boolean, disabled?:boolean}[], networks: {name:string}[], rules: unknown[], layout?: unknown }} OverviewTopology
 */

/** Adapt the limited machine list available away from the head to the map.
 * @param {MeshSnapshot | null} snapshot @param {Tub[]} tubs @param {Instance} inst @param {boolean} joined */
function overviewTopology(snapshot, tubs, inst, joined) {
  const byName = new Map(tubs.map(t => [t.name, t]));
  const byHost = new Map(tubs.filter(t => t.mesh).map(t => [t.mesh, t]));
  const seen = new Set();
  const peers = snapshot?.nodes ?? [];
  const fallback = joined || peers.some(p => p.network) || snapshot?.networks?.length ? 'tubs' : 'Private mesh';
  const nodes = [];
  const look = (/** @type {Tub} */ t) => ({ icon: t.icon, iconUrl: t.iconUrl, color: t.color, app: t.app });
  for (const p of peers) {
    const tub = p.tub ? byName.get(p.tub) : byHost.get(p.hostname);
    if (tub) seen.add(tub.name);
    // Joined heads already return just the sidecars visible to this instance.
    if (joined) {
      nodes.push({ ...p, kind: 'device', deviceType: 'tub', network: p.network || fallback,
        address: p.addresses?.[0] ?? '', look: tub && look(tub) });
      continue;
    }
    if (p.disabled || (p.tub && !tub) || (tub && (tub.meshOff || !inst.mesh?.on || (!tub.mesh && !inst.mesh.sync?.errors?.[tub.name])))) continue;
    nodes.push({ ...p, kind: 'device', network: p.network || fallback, address: p.addresses?.[0] ?? '',
      ...(tub ? { deviceType: 'tub', look: look(tub) } : {}) });
  }
  for (const t of joined && snapshot ? [] : tubs) {
    if (seen.has(t.name) || !inst.mesh?.on || t.meshOff || !(t.mesh || inst.mesh.sync?.errors?.[t.name])) continue;
    nodes.push({ id: 'local:' + t.name, name: t.mesh || t.name, kind: 'device', deviceType: 'tub',
      look: look(t), network: fallback, address: '', online: false });
  }
  const addresses = new Map(nodes.slice().reverse().map(n => [n.network, n.address]));
  const networks = [...addresses.keys()].map(name => ({
    ...snapshot?.networks?.find(n => n.name === name), name, address: addresses.get(name),
  }));
  return { nodes, networks, rules: joined ? [] : snapshot?.rules ?? [] };
}

/**
 * @param {MeshHeadView | null} head
 */
function meshAdminHub(head) {
  if (head?.choice.kind === 'own' && head.own.on) return '/v1/mesh/head/hub';
  if (head?.choice.kind === 'shebang' && head.choice.via === 'hub') return '/v1/mesh/hosted/hub';
  return '';
}

/** Only a head's owner can manage its map. Headscale has no VLAN editor.
 * @param {MeshHeadView | null} head @param {Instance} inst @param {ShebangServicesStatus | null} st */
function networkCenterUrl(head, inst, st) {
  if (!inst.mesh?.on && !head?.own.on) return '';
  if (head?.choice.kind === 'join' || (head?.choice.kind === 'own' && head.own.on)) return '#/fleet/network';
  if (head?.choice.kind === 'shebang' && head.choice.via === 'hub' && st?.connected && inst.services?.agreed) {
    return '#/fleet/network';
  }
  return '';
}

/** @param {MeshHeadChoice} choice */
function meshHeadName(choice) {
  if (choice.kind === 'own') return 'This machine';
  if (choice.kind === 'shebang') return 'Shebang MESH';
  return choice.headName || new URL(choice.server).hostname;
}

function meshOverview() {
  const center = h('a', { class: 'network-center-link', href: '#/fleet/network' }, icon('route'), 'Mesh');
  const body = h('div', { class: 'mesh-body' }, skelRows(2));
  const el = h('section', { class: 'panel ov-mesh' }, h('div', { class: 'ov-head' }, h('h2', {}, center)), body);
  /** @type {Tub[] | null} */
  let tubs = null;
  /** @type {Instance | undefined} */
  let inst;
  /** @type {MeshSnapshot | null} */
  let snapshot = null;
  /** @type {OverviewTopology | null} */
  let hub = null;
  let joined = false;
  let last = '';
  const frame = h('iframe', { src: '/mesh/index.html?overview', title: 'Mesh map', tabindex: -1, inert: true });
  const preview = h('a', { class: 'mesh-preview', 'aria-label': 'Open mesh map' }, frame);
  const notices = h('div', { class: 'mesh-notices' });
  /** @type {OverviewTopology | null} */
  let topology = null;
  const update = () => frame.contentWindow?.postMessage({ type: 'mesh-preview', topology }, location.origin);
  frame.addEventListener('load', update);
  function renderMap() {
    if (!inst || !tubs) return;
    const sync = inst.mesh?.sync;
    topology = hub ?? overviewTopology(snapshot, tubs, inst, joined);
    const key = JSON.stringify([center.href, inst.mesh, topology, !!snapshot]);
    if (key === last) return;
    last = key;
    if (topology.networks.length) {
      preview.href = center.href;
      if (preview.parentElement !== body) body.replaceChildren(preview, notices);
      else update();
    } else {
      body.replaceChildren(h('p', { class: 'muted small' }, !inst.mesh?.on ? 'Mesh is off.' : snapshot || hub ? 'No machines have joined yet.' : 'Machine status unavailable.'), notices);
    }
    swap(notices,
      sync?.running ? pending(`${inst.mesh?.on ? 'Joining' : 'Leaving'}: ${sync.done} of ${sync.total}`) : null,
      sync && Object.keys(sync.errors).length ? h('a', { class: 'small tone', href: '#/fleet/network', dataset: { tone: 'warn' } }, 'Review mesh errors') : null);
  }
  const refresh = async () => {
    try {
      /** @type {[Instance, MeshHeadView | null, ShebangServicesStatus | null]} */
      const [info, hv, st] = await Promise.all([api('GET', '/v1/instance'), api('GET', '/v1/mesh/head').catch(() => null), api('GET', '/v1/services').catch(() => null)]);
      const url = networkCenterUrl(hv, info, st);
      if ((hv?.choice.kind ?? 'shebang') === 'shebang' && !url && !inServicesBeta(info, st)) {
        inst = undefined;
        return swap(body, h('p', { class: 'muted small' }, 'A private network across your tubs and machines. ', MESH_PICK));
      }
      joined = hv?.choice.kind === 'join';
      hub = url && meshAdminHub(hv) ? await api('GET', meshAdminHub(hv)).catch(() => null) : null;
      snapshot = hub ? null : await api('GET', '/v1/mesh').catch(() => null);
      inst = info;
      renderMap();
    } catch (err) {
      inst = undefined;
      last = '';
      swap(body, errorBox(err));
    }
    if (el.isConnected) setTimeout(() => el.isConnected && refresh(), inst?.mesh?.sync?.running ? 1500 : 30_000);
  };
  refresh();
  return {
    el,
    /** @param {Tub[] | null} list */
    set(list) {
      tubs = list;
      if (list) renderMap();
      else { last = ''; swap(body, h('p', {}, 'Tub status unavailable.')); }
    },
  };
}

/** Whole gigabytes, or terabytes past a thousand of them: "186 GB", "1.8 TB". @param {number} n */
const diskSize = (n) => (n >= 1024 ** 4 ? `${(n / 1024 ** 4).toFixed(1).replace(/\.0$/, '')} TB` : `${Math.round(n / 1024 ** 3)} GB`);

/** How long the machine has been up, roughly: "10 days", "5 hours". @param {number} s */
const upFor = (s) => (s >= 2 * 86400 ? `${Math.floor(s / 86400)} days` : s >= 7200 ? `${Math.floor(s / 3600)} hours` : `${Math.max(1, Math.floor(s / 60))} minutes`);

/** @param {string} tag @param {Record<string, string>} [attrs] */
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** How long ago, roughly, for a graph's axis: "2 h ago", "40 min ago". @param {number} ms */
const agoShort = (ms) => (ms >= 47.5 * 3600_000 ? `${Math.round(ms / 86_400_000)} days ago` : ms >= 55 * 60_000 ? `${Math.round(ms / 3600_000)} h ago` : `${Math.max(1, Math.round(ms / 60_000))} min ago`);

/** @param {ReturnType<typeof pressure>['peak']} peak */
function stressGauge(peak) {
  const circumference = 2 * Math.PI * 40;
  const arc = circumference * 0.75;
  const svg = svgEl('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true' });
  for (const [cls, fraction] of /** @type {const} */ ([['gauge-track', 1], ['gauge-fill', Math.min(1, peak?.value ?? 0)]])) {
    svg.append(svgEl('circle', { class: cls, cx: '50', cy: '50', r: '40', transform: 'rotate(135 50 50)', 'stroke-dasharray': `${arc * fraction} ${circumference}` }));
  }
  const score = peak ? Math.round(peak.value * 100) + '%' : '–';
  return h('div', { class: 'gauge', role: 'img', 'aria-label': 'Stress-o-meter ' + score, dataset: { level: peak?.tone ?? 'off' } },
    h('div', { class: 'gauge-dial' }, svg, h('div', { class: 'gauge-mid' }, h('b', { class: 'gauge-num' }, score))));
}

/**
 * A reading over time, with a crosshair that reads it off at any moment.
 * Gaps (tubd was not running) stay gaps. One line, so its widget's title
 * names it: no legend. By default a share, 0-100%; with `fmt` and `auto` any
 * figure, scaled to its highest. Going to another range zooms to it.
 * @param {string} name @param {string} cls
 * @param {{ fmt?: (v: number) => string, auto?: boolean, unit?: number }} [opts] unit: the scale rounds in these (1024 ** 2 for memory)
 */
function sysGraph(name, cls, opts = {}) {
  const fmt = opts.fmt ?? ((/** @type {number} */ v) => `${Math.round(v)}%`);
  const svg = svgEl('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', class: 'sys-svg', 'aria-hidden': 'true' });
  for (const y of [0, 50, 100]) svg.append(svgEl('line', { x1: '0', x2: '100', y1: String(y), y2: String(y), class: 'sys-grid-line', 'vector-effect': 'non-scaling-stroke' }));
  const line = svgEl('path', { class: `sys-line sys-${cls}`, 'vector-effect': 'non-scaling-stroke' });
  svg.append(line);
  const cross = h('span', { class: 'sys-cross', hidden: true });
  const dot = h('span', { class: `sys-dot sys-${cls}`, hidden: true });
  const tip = h('div', { class: 'sys-tip', hidden: true });
  const empty = h('p', { class: 'sys-wait muted small', hidden: true }, 'Collecting: this fills in over the next few minutes.');
  // Solid at the line, and dots below it.
  const dots = new Dots(1, 1);
  // While zooming, where the shorter range sits in the longer one.
  const part = h('span', { class: 'sys-part' });
  const area = h('div', { class: 'sys-area' }, part, dots.canvas, svg, cross, dot, tip, empty);
  const yTop = h('span', { class: 'sys-y', style: 'top: 0%' }, fmt(100));
  const yMid = h('span', { class: 'sys-y', style: 'top: 50%' }, fmt(50));
  const plot = h('div', { class: 'sys-plot', role: 'img' }, yTop, yMid, h('span', { class: 'sys-y', style: 'top: 100%' }, fmt(0)), area);
  const from = h('span', {});
  const mid = h('span', {});
  const axis = h('div', { class: 'sys-x muted' }, from, mid, h('span', {}, 'now'));
  /** @type {number[]} */ let at = [];
  /** @type {number[]} */ let vals = [];
  /** @type {import('./zoom.js').Line} */ let shown = { at, vals, cut: [] };
  let t0 = 0, t1 = 1, top = 100, moving = 0;
  /** @type {number[]} */ let palette = [];
  let wide = 0, tall = 0;
  const drawDots = () => {
    // Measuring makes the browser lay the page out, so not on every frame of a zoom.
    if (!moving) ({ clientWidth: wide, clientHeight: tall } = area);
    if (!wide || !tall) return;
    if (Math.ceil(wide / dots.dot) !== dots.w || Math.ceil(tall / dots.dot) !== dots.h) dots.resize(wide, tall);
    dots.clear();
    if (shown.at.length > 1) {
      if (!moving || !palette.length) palette = tints(getComputedStyle(line).stroke);
      dotArea(dots, Array.from({ length: dots.w }, (_, x) => {
        const v = read(shown, t0 + ((x + 0.5) / dots.w) * (t1 - t0));
        return typeof v === 'number' ? Math.min(top, v) / top : null;
      }), palette);
    }
    dots.show();
  };
  new ResizeObserver(() => {
    ({ clientWidth: wide, clientHeight: tall } = area);
    drawDots();
  }).observe(area);
  const xOf = (/** @type {number} */ t) => ((t - t0) / (t1 - t0 || 1)) * 100;
  const yOf = (/** @type {number} */ v) => 100 - (Math.min(v, top) / top) * 100;
  /** Draws a line over a span, up to a top. @param {import('./zoom.js').Line} next @param {import('./zoom.js').Span} span @param {number} high */
  const draw = (next, span, high) => {
    [shown, t0, t1, top] = [next, span.from, span.to, high];
    line.setAttribute('d', next.at.map((t, i) => `${next.cut[i] ? 'M' : 'L'}${xOf(t).toFixed(2)},${yOf(/** @type {number} */ (next.vals[i])).toFixed(2)}`).join(''));
    // Figures roll when a reading changes. On the way to another range they count.
    const write = moving ? (/** @type {HTMLElement} */ el, /** @type {string} */ text) => { if (el.textContent !== text) el.textContent = text; } : setText;
    if (opts.auto) {
      write(yTop, fmt(top));
      write(yMid, fmt(top / 2));
    }
    from.textContent = agoShort(t1 - t0);
    mid.textContent = t1 - t0 >= 20 * 60_000 ? agoShort((t1 - t0) / 2) : '';
    drawDots();
  };
  /** From what is on screen to another range. @param {import('./zoom.js').Line} next @param {import('./zoom.js').Span} span @param {number} high */
  const zoomTo = (next, span, high) => {
    const before = { from: t0, to: t1 }, low = top;
    const lines = blend(shown, next), spans = zoom(before, span);
    const shorter = before.from > span.from ? before : span;
    const began = performance.now();
    // Two ranges of a new machine can hold the same readings.
    const ratio = (t1 - t0) / (span.to - span.from);
    part.classList.toggle('on', ratio > 1.1 || ratio < 0.9);
    const step = (/** @type {number} */ time) => {
      const p = Math.min(1, Math.max(0, (time - began) / 850)), far = ease(p), s = spans(far);
      const seen = p === 1 ? next : within(lines(far), s);
      // A peak that comes into view early raises the scale rather than running into its top.
      draw(seen, s, p === 1 ? high : Math.max(low * (high / low) ** far, ...seen.vals));
      part.style.left = `${Math.max(0, xOf(shorter.from))}%`;
      moving = p === 1 ? 0 : requestAnimationFrame(step);
      if (!moving) part.classList.remove('on');
    };
    moving = requestAnimationFrame(step);
  };
  const readAt = (/** @type {number} */ clientX) => {
    if (at.length < 2 || moving) return;
    const r = area.getBoundingClientRect();
    const t = t0 + ((clientX - r.left) / r.width) * (t1 - t0);
    let i = 0;
    for (let k = 1; k < at.length; k++) if (Math.abs(/** @type {number} */ (at[k]) - t) < Math.abs(/** @type {number} */ (at[i]) - t)) i = k;
    const x = xOf(/** @type {number} */ (at[i]));
    cross.hidden = dot.hidden = tip.hidden = false;
    cross.style.left = dot.style.left = tip.style.left = `${x}%`;
    dot.style.top = `${yOf(/** @type {number} */ (vals[i]))}%`;
    const when = new Date(/** @type {number} */ (at[i]));
    const time = t1 - t0 > 20 * 3600_000 ? when.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    tip.replaceChildren(h('span', { class: 'sys-tip-time' }, time), h('span', { class: 'sys-tip-row' }, name, h('b', {}, fmt(/** @type {number} */ (vals[i])))));
    // Beside the crosshair, on whichever side has room.
    tip.classList.toggle('flip', x > 62);
  };
  const leave = () => (cross.hidden = dot.hidden = tip.hidden = true);
  area.addEventListener('pointermove', (ev) => readAt(ev.clientX));
  area.addEventListener('pointerdown', (ev) => readAt(ev.clientX));
  area.addEventListener('pointerleave', leave);
  return {
    el: h('div', { class: 'sys-graph' }, plot, axis),
    /**
     * @param {number[]} times @param {number[]} values @param {number} [step] the time between points, ms (30 s unless longer)
     * @param {boolean} [ranged] these are of another range than the last ones
     */
    set(times, values, step = 30_000, ranged = false) {
      at = times;
      vals = values;
      const n = at.length;
      cancelAnimationFrame(moving);
      moving = 0;
      part.classList.remove('on');
      leave();
      empty.hidden = n >= 2;
      if (n < 2) {
        shown = { at: [], vals: [], cut: [] };
        line.setAttribute('d', '');
        from.textContent = mid.textContent = '';
        return drawDots();
      }
      const unit = opts.unit ?? 1;
      const high = opts.auto ? niceTop(Math.max(...vals) / unit) * unit : 100;
      const span = { from: /** @type {number} */ (at[0]), to: /** @type {number} */ (at[n - 1]) };
      // More than three points' time between two: tubd was not running, so no line across it.
      const next = lineOf(at, vals, Math.max(90_000, step * 3));
      plot.setAttribute('aria-label', `${name} over the last ${agoShort(span.to - span.from).replace(' ago', '')}: now ${fmt(/** @type {number} */ (vals[n - 1]))}, lowest ${fmt(Math.min(...vals))}, highest ${fmt(Math.max(...vals))}.`);
      if (ranged && shown.at.length > 1 && area.clientWidth && !calm()) zoomTo(next, span, high);
      else draw(next, span, high);
    },
  };
}

/** A graph's color as steps into the dark. @param {string} css "rgb(1, 2, 3)" */
function tints(css) {
  const [r = 246, g = 246, b = 242] = (css.match(/[\d.]+/g) ?? []).map(Number);
  return [1, 0.8, 0.52, 0.3].map((k) => (0xff000000 | (Math.round(b * k) << 16) | (Math.round(g * k) << 8) | Math.round(r * k)) >>> 0);
}

/** A round top for a graph's scale: 1, 2 or 5 times a power of ten, at least the highest value. @param {number} v */
function niceTop(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

/**
 * @typedef {{ cpus: number, cpuPercent: number | null, cores?: number[], load: number[], memory: { totalBytes: number, availableBytes: number } | null, disk: { totalBytes: number, freeBytes: number } | null, uptimeSeconds: number | null }} MachineNow
 * @typedef {{ machine: MachineNow, history?: { at: number[], cpuPercent: number[], memoryPercent: number[] }, tubs: { name: string, containers: number, cpuPercent: number, memoryBytes: number, diskBytes: number | null }[], docker?: { type: string, bytes: number, reclaimableBytes: number }[] }} MachineStatsAnswer
 */

/** A square for each core, greener as it works. @param {number[]} load each 0-100 */
function coreSheet(load) {
  const sheet = new Dots(Math.min(320, Math.ceil(load.length / Math.max(1, Math.round(load.length / 24))) * 18), Math.max(1, Math.round(load.length / 24)) * 18);
  coreSquares(sheet, 0, 0, sheet.w, sheet.h, load.map((v) => v / 100));
  const el = sheet.show();
  el.removeAttribute('aria-hidden');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', 'Each core now: ' + load.map((v) => Math.round(v) + '%').join(', '));
  el.classList.add('core-sheet');
  return el;
}

/** @param {MachineNow} machine */
function stressPanel(machine) {
  const { peak, gauges } = pressure(machine);
  const { memory, disk } = machine;
  const detail = [
    `5 min · ${machine.cpus} cores`,
    memory && `${mem(memory.totalBytes - memory.availableBytes)} of ${mem(memory.totalBytes)}`,
    disk && `${mem(disk.totalBytes - disk.freeBytes)} of ${mem(disk.totalBytes)}`,
  ];
  return [
    h('div', { class: 'stress-reading' }, stressGauge(peak),
      h('div', {}, h('b', { class: 'stress-word', dataset: { tone: peak?.tone } }, peak?.word ?? 'Unavailable'),
        h('p', { class: 'muted small' }, peak ? peak.tone === 'ok' ? 'All available readings are below warning levels.' :
          gauges.filter(g => g.severity > 0).map(g => g.name + (g.severity === 2 ? ' is critical' : ' is stressed')).join(' · ') : 'No server readings yet'))),
    h('div', { class: 'stress-resources' }, gauges.map(({ name, icon: symbol, value, tone }, i) =>
      h('div', { dataset: { tone } },
        h('div', { class: 'stress-caption' }, icon(symbol, 16), h('b', {}, name),
          h('span', { class: 'muted small' }, value === null ? '' : detail[i]),
          h('b', {}, value === null ? 'Unavailable' : `${Math.round(value * 100)}%`)),
        value === null ? null : h('div', { class: 'meter' }, h('div', { class: 'meter-fill', style: `transform:scaleX(${Math.min(value, 1)})` })),
        i === 0 && machine.cores?.length ? coreSheet(machine.cores) : null))),
  ];
}

/**
 * @typedef {{ range: string, step: number, at: number[], cpuPercent: number[], memoryBytes: number[], memoryPercent: (number | null)[], rxPerSecond?: number[], txPerSecond?: number[], load?: number[], diskPercent?: (number | null)[], memoryTotalBytes?: number }} Usage
 */

/** The ranges usage can be shown over, as metrics.get and tub.metrics take them. */
const USAGE_RANGES = /** @type {const} */ ([['5m', '5 min'], ['30m', '30 min'], ['1h', '1 hour'], ['12h', '12 hours'], ['24h', '24 hours'], ['7d', '7 days']]);

/**
 * Usage over time, a tub's (with a name) or the machine's: a range to pick,
 * Live to follow it as it comes in (for ranges up to an hour), and a chart
 * per reading. start() loads it and follows; stop() stops following.
 * @param {string | null} name @param {(u: Usage) => void} [onData] after each load
 */
function usageView(name, onData) {
  const path = name ? `/v1/tubs/${encodeURIComponent(name)}/metrics` : '/v1/metrics';
  let range = sessionStorage.getItem('tubs.usage.range') ?? '1h';
  if (!USAGE_RANGES.some(([r]) => r === range)) range = '1h';
  let live = true;
  /** @type {number | undefined} */
  let timer;
  let on = false;
  const liveBox = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: true, 'aria-label': 'Live' }));
  const liveRow = h('label', { class: 'mx-live' }, liveBox, h('span', {}, 'Live'));
  const ranges = h('div', { class: 'seg seg-small mx-ranges', role: 'radiogroup', 'aria-label': 'Over' },
    USAGE_RANGES.map(([r, words]) => h('label', { class: 'seg-opt' }, h('input', { type: 'radio', name: `range-${name ?? 'machine'}`, value: r, checked: r === range }), h('span', {}, words))));
  /** @param {string} title @param {string} cls @param {{ fmt?: (v: number) => string, auto?: boolean, unit?: number }} [opts] */
  const card = (title, cls, opts) => {
    const g = sysGraph(title, cls, opts);
    const now = h('b', { class: 'mx-now' }, '–');
    const current = h('div', { class: 'mx-current muted small' }, 'Checking current use…');
    const el = h('section', { class: 'mx-card' },
      h('div', { class: 'mx-head' }, h('h3', {}, title), name ? now : h('span', { class: 'mx-sample muted small' }, 'Last sample ', now)),
      name ? null : current, g.el);
    return {
      el, current,
      /** @param {number[]} at @param {(number | null)[]} vals @param {number} step @param {(v: number) => string} f @param {boolean} ranged */
      set(at, vals, step, f, ranged) {
        // A reading that is missing at some point (a tub with no limit then) leaves a gap.
        const keep = vals.map((v, i) => [at[i], v]).filter((x) => x[1] !== null && x[1] !== undefined);
        g.set(keep.map((x) => /** @type {number} */ (x[0])), keep.map((x) => /** @type {number} */ (x[1])), step, ranged);
        const last = keep.at(-1)?.[1];
        setText(now, last === undefined || last === null ? '–' : f(last));
      },
    };
  };
  const pct = (/** @type {number} */ v) => `${Math.round(v)}%`;
  const rate = (/** @type {number} */ v) => `${bytes(Math.round(v))}/s`;
  /** @type {Record<string, ReturnType<typeof card>>} */
  const charts = name
    ? {
        cpu: card('CPU', 'cpu', { fmt: share, auto: true }),
        memory: card('Memory', 'mem', { fmt: mem, auto: true, unit: 1024 ** 2 }),
        pressure: card('Of its memory limit', 'mem'),
        rx: card('Network in', 'net', { fmt: rate, auto: true, unit: 1024 }),
        tx: card('Network out', 'net', { fmt: rate, auto: true, unit: 1024 }),
      }
    : {
        cpu: card('CPU', 'cpu'),
        memory: card('Memory', 'mem'),
        load: card('Load', 'cpu', { fmt: (v) => v.toFixed(v >= 10 ? 0 : 1), auto: true }),
        disk: card('Disk', 'disk'),
      };
  const note = h('p', { class: 'muted small mx-note' });
  const grid = h('div', { class: 'mx-grid' }, Object.values(charts).map((c) => c.el));
  const body = h('div', { class: 'mx-body' }, skelRows(3));
  const el = h('div', { class: 'mx' }, h('div', { class: 'mx-bar' }, ranges, liveRow), body);

  let drawn = '';
  const load = async () => {
    const asked = range;
    /** @type {Usage} */
    const u = await api('GET', `${path}?range=${asked}`);
    if (!grid.isConnected || body.classList.contains('missing')) {
      body.classList.remove('missing');
      swap(body, grid, note);
    }
    const c = charts;
    // The machine's reading is of all its cores already; a tub's is of one.
    if (name && !machineCpus) countCores((await api('GET', '/v1/stats?machine=1').catch(() => null))?.machine);
    // Another range was picked while this one was on its way.
    if (asked !== range) return;
    const ranged = drawn !== '' && drawn !== asked;
    drawn = asked;
    grid.removeAttribute('aria-busy');
    c.cpu?.set(u.at, name ? u.cpuPercent.map((v) => v / (machineCpus || 1)) : u.cpuPercent, u.step, name ? share : pct, ranged);
    if (name) {
      c.memory?.set(u.at, u.memoryBytes, u.step, mem, ranged);
      const limited = u.memoryPercent.some((v) => v !== null);
      if (c.pressure) c.pressure.el.hidden = !limited;
      if (limited) c.pressure?.set(u.at, u.memoryPercent, u.step, pct, ranged);
      c.rx?.set(u.at, u.rxPerSecond ?? [], u.step, rate, ranged);
      c.tx?.set(u.at, u.txPerSecond ?? [], u.step, rate, ranged);
      setText(note, limited ? 'CPU shows the share of all cores in use. Memory limits come from Settings › Limits or the tub’s containers.' : 'CPU shows the share of all cores in use. Memory has no limit.');
    } else {
      c.memory?.set(u.at, u.memoryPercent, u.step, pct, ranged);
      c.load?.set(u.at, u.load ?? [], u.step, (v) => v.toFixed(1), ranged);
      c.disk?.set(u.at, u.diskPercent ?? [], u.step, pct, ranged);
      setText(note, u.memoryTotalBytes ? `Memory: of ${mem(u.memoryTotalBytes)}. Load: processes waiting for a core, over a minute.` : '');
    }
    const step = u.step >= 3600_000 ? 'hour' : u.step >= 60_000 ? `${Math.round(u.step / 60_000)} minutes` : '30 seconds';
    grid.dataset.step = step;
    onData?.(u);
  };
  const follow = () => {
    clearTimeout(timer);
    if (on && live && el.isConnected) timer = window.setTimeout(() => load().then(follow, follow), 15_000);
  };
  const reload = () => load().then(follow, (err) => {
    // Current machine readings come from stats and can outlive a failed history request.
    body.classList.toggle('missing', !name);
    grid.removeAttribute('aria-busy');
    swap(body, name ? null : grid, errorBox(err));
  });
  ranges.addEventListener('change', (ev) => {
    range = /** @type {HTMLInputElement} */ (ev.target).value;
    sessionStorage.setItem('tubs.usage.range', range);
    // Live follows what changes by the half minute: up to an hour.
    const short = ['5m', '30m', '1h'].includes(range);
    liveBox.disabled = !short;
    liveRow.hidden = !short;
    live = short && liveBox.checked;
    grid.setAttribute('aria-busy', 'true');
    void reload();
  });
  liveBox.addEventListener('change', () => {
    live = liveBox.checked;
    if (live) void reload();
    else clearTimeout(timer);
  });
  liveBox.disabled = !['5m', '30m', '1h'].includes(range);
  liveRow.hidden = liveBox.disabled;
  live = !liveBox.disabled;
  return {
    el, charts,
    start() {
      on = true;
      void reload();
    },
    stop() {
      on = false;
      clearTimeout(timer);
    },
  };
}

/** The machine's usage over time: its own page. */
/**
 * Monitoring pairs current machine readings with each resource's history.
 */
async function showMetrics() {
  const view = usageView(null);
  const runningNow = h('span', { class: 'tub-count muted small' }, 'Checking tubs…');
  const busiest = h('div', { class: 'busiest' }, skelRows(3));
  render(
    h('div', { class: 'page-head monitoring-head' }, h('h1', {}, 'Monitoring'), runningNow),
    h('section', { class: 'panel' }, view.el),
    h('section', { class: 'panel mon-busiest' }, h('div', { class: 'ov-head' }, h('h2', {}, icon('gauge', 18), 'Busiest tubs'), h('a', { class: 'ov-more small', href: '#/tubs' }, 'All tubs')), busiest),
  );
  pageTitle('Monitoring');
  view.start();
  /** @param {string} key @param {string} value @param {string} sub @param {string} [tone] */
  const reading = (key, value, sub, tone = 'off') => {
    const current = view.charts[key]?.current;
    if (!current) return;
    current.dataset.tone = tone;
    renew(current, 'Now ', h('b', {}, value), ' ', sub);
  };
  /** @param {number | null} f */
  const toneOf = (f) => (f === null ? 'off' : f >= 0.9 ? 'bad' : f >= 0.75 ? 'warn' : 'ok');
  let drawn = '';
  const refresh = async () => {
    /** @type {[MachineStatsAnswer, Tub[] | null]} */
    const [st, list] = await Promise.all([api('GET', '/v1/stats'), api('GET', '/v1/tubs').catch(() => null)]);
    const m = st.machine;
    countCores(m);
    const cpu = m.cpuPercent === null ? null : m.cpuPercent / 100;
    const memUsed = m.memory ? m.memory.totalBytes - m.memory.availableBytes : null;
    const diskUsed = m.disk ? m.disk.totalBytes - m.disk.freeBytes : null;
    const running = list?.filter((t) => t.services.some((x) => x.state === 'running')).length;
    const trouble = list?.filter((t) => ['bad', 'warn'].includes(tubStatus(t).tone)).length;
    const key = JSON.stringify([m, st.tubs, running, list?.length, trouble]);
    if (key === drawn) return;
    drawn = key;
    reading('cpu', cpu === null ? '–' : `${Math.round(cpu * 100)}%`, `of ${m.cpus} cores`, toneOf(cpu));
    reading('memory', memUsed === null ? '–' : mem(memUsed), m.memory ? `of ${mem(m.memory.totalBytes)}` : 'Not measured', m.memory && memUsed !== null ? toneOf(memUsed / m.memory.totalBytes) : 'off');
    reading('disk', diskUsed === null ? '–' : diskSize(diskUsed), m.disk ? `of ${diskSize(m.disk.totalBytes)}` : 'Not measured', m.disk && diskUsed !== null ? toneOf(diskUsed / m.disk.totalBytes) : 'off');
    reading('load', m.load.length ? String(m.load[0]) : '–', m.load.length ? `· ${(m.load[0] / m.cpus).toFixed(2)} per core · ${m.load[2]} over 15 min` : 'Not measured', m.load.length && m.load[0] / m.cpus >= 1 ? 'warn' : 'off');
    runningNow.dataset.tone = trouble ? 'warn' : 'off';
    setText(runningNow, list ? `${running} of ${list.length} tubs running` + (trouble ? ` · ${trouble} need${trouble === 1 ? 's' : ''} a look` : '') : 'Tub count unavailable');
    const byName = new Map((list ?? []).map((t) => [t.name, t]));
    const top = st.tubs.filter((t) => t.containers > 0).sort((a, b) => b.cpuPercent - a.cpuPercent || b.memoryBytes - a.memoryBytes).slice(0, 8);
    renew(
      busiest,
      top.length
        ? h(
            'table',
            { class: 'tub-table busiest-table' },
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Tub'), h('th', { scope: 'col', class: 'tt-num' }, 'CPU'), h('th', { scope: 'col', class: 'tt-num' }, 'Memory'), h('th', { scope: 'col', class: 'tt-num' }, 'On disk'), h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Its metrics')))),
            h(
              'tbody',
              {},
              ...top.map((u) => {
                const t = byName.get(u.name);
                return h(
                  'tr',
                  {},
                  h('td', { class: 'tt-name' }, h('div', {}, h('a', { href: `#/tub/${encodeURIComponent(u.name)}` }, t ? tubMark(t, undefined, 'mini') : null, h('span', {}, u.name)))),
                  h('td', { class: 'tt-num' }, cpuShare(u.cpuPercent)),
                  h('td', { class: 'tt-num' }, mem(u.memoryBytes)),
                  h('td', { class: 'tt-num' }, u.diskBytes ? bytes(u.diskBytes) : h('span', { class: 'muted' }, '–')),
                  h('td', { class: 'tt-acts' }, h('a', { class: 'ov-more small', href: `#/tub/${encodeURIComponent(u.name)}/resources` }, 'Its week', icon('chevron', 14))),
                );
              }),
            ),
          )
        : h('p', { class: 'muted small' }, 'Nothing is running.'),
    );
  };
  const update = () => refresh().catch((err) => {
    drawn = '';
    for (const chart of Object.values(view.charts)) setText(chart.current, 'Current use unavailable');
    setText(runningNow, 'Tub count unavailable');
    renew(busiest, errorBox(err));
  });
  await update();
  poll(update);
}

/** @param {boolean} advanced */
function overviewMode(advanced) {
  return h('div', { class: 'modes overview-mode', role: 'group', 'aria-label': 'Overview mode' },
    ['Standard', 'Advanced'].map((label, i) => h('a', {
      href: i ? '#/advanced' : '#/standard',
      'aria-current': Boolean(i) === advanced ? 'page' : undefined,
    }, label)));
}

/** Inspect one series at full width. Reuse the on-screen two-hour readings so
 * opening a graph shows the same peaks and gaps as the resource card.
 * @param {number} initial @param {MachineStatsAnswer['history']} history */
function usageHistory(initial, history) {
  const metrics = ['CPU usage', 'Memory', 'Disk', 'Load'];
  const tabs = h('div', { class: 'history-tabs', role: 'group', 'aria-label': 'Resource' });
  const ranges = h('div', { class: 'history-ranges', role: 'group', 'aria-label': 'Time range' });
  const plot = h('div', { class: 'history-plot' });
  const view = dialog(close => [
    h('h2', {}, 'Usage history'),
    h('div', { class: 'history-controls' }, tabs, ranges), plot,
  ]);
  view.classList.add('usage-history');
  let selected = initial, range = '2h', revision = 0;
  /** @type {Map<string, Usage>} */
  const cache = new Map();
  /** The chart on screen. Another range zooms it; another resource gets its own. @type {{ of: number, graph: ReturnType<typeof sysGraph>, summary: HTMLElement, note: HTMLElement } | null} */
  let open = null;
  const instead = (/** @type {Node} */ el) => { open = null; plot.replaceChildren(el); };
  async function draw() {
    const request = ++revision;
    Array.from(tabs.children).forEach((tab, i) => tab.setAttribute('aria-pressed', String(selected === i)));
    for (const option of ranges.children) option.setAttribute('aria-pressed', String(option.textContent === range));
    const quick = range === '2h' && selected < 2 && history && history.at.length > 1;
    let data = cache.get(range);
    if (!quick && !data) {
      const asked = range;
      if (open?.of === selected) plot.setAttribute('aria-busy', 'true');
      else instead(skelRows(3));
      try {
        data = await api('GET', '/v1/metrics?range=' + asked);
        if (data) cache.set(asked, data);
        if (request !== revision || !data) return;
      } catch (err) {
        if (request === revision) {
          plot.removeAttribute('aria-busy');
          instead(errorBox(err));
        }
        return;
      }
    }
    plot.removeAttribute('aria-busy');
    const series = quick ? history : data;
    const values = selected === 0 ? series?.cpuPercent : selected === 1 ? series?.memoryPercent : selected === 2 ? data?.diskPercent : data?.load;
    /** @type {number[]} */
    const times = [];
    /** @type {number[]} */
    const readings = [];
    series?.at.forEach((t, i) => {
      const v = values?.[i];
      if (v != null && Number.isFinite(v)) { times.push(t); readings.push(v); }
    });
    if (readings.length < 2) return instead(h('p', { class: 'muted' }, 'Waiting for two readings in this range.'));
    const load = selected === 3;
    const fmt = (/** @type {number} */ v) => load ? v.toFixed(2) : Number(v.toFixed(1)) + '%';
    const high = Math.max(...readings);
    const figure = (/** @type {string} */ title, /** @type {number} */ value) => h('span', {}, title, h('b', {}, fmt(value)));
    if (open?.of !== selected) {
      const graph = sysGraph(metrics[selected] ?? '', ['cpu', 'mem', 'disk', 'cpu'][selected] ?? 'cpu', { fmt, auto: true });
      open = { of: selected, graph, summary: h('div', { class: 'history-summary' }), note: h('p', { class: 'muted small' }) };
      plot.replaceChildren(open.summary, graph.el, open.note);
    }
    open.summary.replaceChildren(figure('Latest', readings.at(-1) ?? 0), figure('Average', readings.reduce((sum, v) => sum + v, 0) / readings.length), figure('Peak', high));
    setText(open.note, (load ? 'One-minute load average' : metrics[selected]) +
      ' · ' + readings.length + ' samples · Peak ' + new Date(times[readings.indexOf(high)] ?? 0).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }));
    open.graph.set(times, readings, quick ? 30_000 : data?.step, true);
  }
  metrics.forEach((title, i) => tabs.append(h('button', { onclick: () => { selected = i; void draw(); } }, title)));
  for (const r of ['30m', '2h', '12h', '24h', '7d']) ranges.append(h('button', { onclick: () => { range = r; void draw(); } }, r));
  void draw();
}

/** @param {MachineStatsAnswer} stats @param {Tub[]} tubs */
function pressureContributors(stats, tubs) {
  const { peak } = pressure(stats.machine);
  if (!peak) return h('p', { class: 'muted' }, 'Waiting for readings.');
  const cpu = peak.name === 'CPU load', disk = peak.name === 'Disk';
  const rows = stats.tubs.map(t => ({ name: t.name, amount: disk ? t.diskBytes : cpu ? t.cpuPercent : t.memoryBytes }))
    .filter(t => t.amount != null && t.amount > 0).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0)).slice(0, 5);
  const highest = rows[0]?.amount || 1;
  const list = h('div', { class: 'stress-causes' }, h('h3', {}, disk ? 'Largest tub folders' : cpu ? 'Highest CPU usage' : 'Highest memory usage'));
  for (const row of rows) {
    const tub = tubs.find(t => t.name === row.name);
    const amount = row.amount ?? 0;
    list.append(h('a', { href: '#/tub/' + encodeURIComponent(row.name), onclick: () => list.closest('dialog')?.close() },
      tub ? tubMark(tub, undefined, 'mini') : icon('box'), h('span', {}, row.name),
      h('i', {}, h('i', { style: 'width:' + amount / highest * 100 + '%' })), cpu ? cpuShare(amount) : bytes(amount)));
  }
  if (!rows.length) list.append(h('p', { class: 'muted' }, 'No per-tub usage available.'));
  if (disk && stats.docker?.length) {
    const largest = [...stats.docker].sort((a,b) => b.bytes - a.bytes)[0];
    if (largest) list.append(h('p', {}, 'Largest Docker category · ' + largest.type + ' · ' + bytes(largest.bytes)));
  }
  list.append(h('p', { class: 'muted small' }, cpu ? 'Current CPU use can differ from five-minute load, which includes waiting processes.' :
    disk ? 'Disk use also includes system files and Docker storage outside tub folders.' : 'System processes and other services also use memory.'));
  return list;
}

/** Seven local calendar days, with one square per hour. @param {HTMLElement} grid */
function activityCalendar(grid) {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const key = [newestId, now.toDateString(), now.getHours()].join('/');
  if (grid.dataset.window === key) return;
  grid.dataset.window = key;
  const counts = new Map();
  const hour = (/** @type {Date} */ date) => date.toDateString() + '/' + date.getHours();
  for (const receipt of receipts) {
    const k = hour(new Date(receipt.at));
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const oldest = receipts.length >= 500 ? Date.parse(receipts[receipts.length - 1]?.at ?? '') : 0;
  grid.replaceChildren();
  for (let i = 0; i < 168; i++) {
    const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + Math.floor(i / 24), i % 24);
    const n = counts.get(hour(date)) ?? 0;
    const unknown = date.getTime() + 3600_000 <= oldest;
    const level = date > now ? 'future' : unknown ? 'unknown' : n === 0 ? 0 : n < 2 ? 1 : n < 4 ? 2 : n < 8 ? 3 : 4;
    const title = date.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' }) +
      ' · ' + (unknown ? 'Outside recent history' : n + (n === 1 ? ' change' : ' changes'));
    grid.append(h('span', { title, dataset: { level } }));
  }
}

/** A tub that is off breaks up into dots. Its status badge stays whole. @param {Element} root */
function fadeOff(root) {
  for (const mark of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll(':is(.tile, .quick-tub, tr)[data-tone=off] .mark:not(.mini)'))) {
    const size = mark.offsetWidth;
    if (size) mark.style.setProperty('--gone', dissolve(size));
  }
}

/** The fixed overview never reads tub-provided widgets or saved grid layouts.
 * @param {boolean} advanced */
async function showOverview(advanced) {
  const template = /** @type {HTMLTemplateElement} */ (document.querySelector('#tide-overview'));
  const deck = /** @type {HTMLElement} */ (template.content.firstElementChild?.cloneNode(true));
  const home = h('div', { class: 'overview' });
  const find = (/** @type {string} */ selector) => /** @type {HTMLElement} */ (deck.querySelector(selector));
  for (const el of deck.querySelectorAll('[data-icon]')) el.prepend(icon(el.getAttribute('data-icon') ?? '', 18));
  find('.modes').replaceWith(overviewMode(advanced));
  const summary = h('section', { class: 'panel tide-summary' }, skelRows(2));
  const apps = appsOverview();
  const mesh = meshOverview();
  const sides = h('aside', { class: 'tide-side', 'aria-label': 'Server and network' }, summary, apps.el, mesh.el);
  const board = h('div', { class: 'tide-board' }, h('div', { class: 'tide' }, deck), sides);
  const roster = find('.profiles');
  find('.status').append(h('span', { class: 'pressure-source' }));
  const warning = h('div', { class: 'tide-alert', hidden: true });
  const terms = h('div', { hidden: true });
  home.append(terms, board, warning);
  if (advanced) home.append(h('div', { class: 'tide-details' }, servicesOverview()));
  render(home);
  /** @type {Instance | null} */
  let instance = null;
  /** @type {MachineStatsAnswer | null} */
  let stats = null;
  /** @type {number|null} */
  let value = null;
  let level = 0;
  const resize = new ResizeObserver(() => {
    // Keep the ranking immediately after the cards when the side column folds away.
    if (advanced) {
      const compact = getComputedStyle(find('.center')).display === 'contents';
      if (compact && !deck.contains(summary)) deck.append(summary);
      if (!compact && !sides.contains(summary)) sides.prepend(summary);
    }
    drawSea(deck, value, level);
    drawTrends();
    fadeOff(roster);
  });
  resize.observe(find('.tide-sea'));
  const updateNews = /** @type {HTMLButtonElement} */ (find('[data-open="Updates"]'));
  /** @type {{title:string, body:string}[]} */
  let news = [];
  /** Ends the night over the scene. @type {(() => void) | undefined} */
  let dawn;
  let releaseStatus = 'Checking for updates…';
  let sampled = 0;
  const showUptime = () => {
    if (instance?.uptimeSeconds == null) return setText(find('#instance-online'), 'Uptime unavailable');
    const minutes = Math.floor((instance.uptimeSeconds + (performance.now()-sampled)/1000)/60);
    const hours = Math.floor(minutes/60);
    setText(find('#instance-online'), 'Online for ' + (hours >= 24 ? Math.floor(hours/24) + 'd ' + hours%24 + 'h' :
      hours ? hours + 'h ' + minutes%60 + 'm' : minutes ? minutes + 'm' : '<1m'));
  };
  async function refreshNews() {
    const [info, data, updates] = await Promise.all(['/v1/instance','/v1/telemetry','/v1/updates'].map(path => api('GET', path).catch(() => null)));
    if (!deck.isConnected) return;
    if (info) {
      instance = info;
      sampled = performance.now();
      if (terms.hidden === !!info.services?.outdated) {
        terms.hidden = !info.services?.outdated;
        terms.replaceChildren(...(terms.hidden ? [] : [termsNotice(info.services)]));
      }
    }
    setText(find('#instance-name'), instance?.name || 'Tubs');
    showUptime();
    const feed = data?.received && Date.now() - data.received < 3600000 ? data.feed : null;
    news = feed?.items ?? [];
    const current = instance?.version.split('-')[0];
    const latest = feed?.latest;
    const valid = (/** @type {string} */ v) => /^\d+\.\d+\.\d+$/.test(v);
    const newer = current && valid(current) && typeof latest === 'string' && valid(latest) && latest.localeCompare(current, 'en', { numeric: true }) > 0;
    const report = updates?.report;
    const channel = updates?.policy?.channel ?? report?.policy?.channel ?? 'stable';
    deck.classList.toggle('nightly', channel === 'nightly');
    if (channel !== 'nightly') dawn = void dawn?.();
    else dawn ??= nightfall(deck);
    const ready = updates?.online && report?.channel === channel && report.available;
    const version = ready || (newer && channel === 'stable' ? latest : '');
    const pending = updates?.pending;
    const label = pending ? (pending.command === 'update' ? 'Update queued' : 'Request queued') :
      version ? (ready?'Update Now':'View release') : feed || (updates?.online && report?.channel === channel) ? 'Up to date' : 'Unavailable';
    setText(find('#update-label'), label);
    setText(find('#release'), version && !pending ? 'v' + String(version).replace(/^v/,'') : '');
    updateNews.disabled = !!pending || !version;
    updateNews.classList.toggle('available', !updateNews.disabled);
    releaseStatus = version && !pending ? 'Version ' + version + ' available' : label;
    updateNews.onclick = async () => {
      if (!ready) {
        inspect('Version ' + version, [h('p', {}, updates?.online ? 'Check for this release in Update settings first.' : 'Install a host updater first.'), updateSettings()]);
        return;
      }
      if (!await confirmDialog({ title:['Update to', version], words:'Updating at the next check may briefly disconnect the dashboard.', act:'Update', icon:'download' })) return;
      updateNews.disabled = true;
      try {
        const fresh = await api('GET','/v1/updates');
        if (!fresh.online || fresh.pending || fresh.report?.available !== version || fresh.report.channel !== channel) {
          toast('Update status changed. Please check again.','bad');
        } else {
          await api('POST','/v1/updates/request',{command:'update'});
          toast('Update queued');
        }
      } catch (err) { toast(err instanceof Error ? err.message : 'Update failed','bad'); }
      await refreshNews();
    };
  }
  function updateSettings() {
    return h('a', { class:'btn btn-small', href:'#/settings/updates', onclick:(/** @type {Event} */ e) => (/** @type {HTMLElement} */ (e.currentTarget)).closest('dialog')?.close() }, 'Update settings');
  }
  void refreshNews();
  const timer = setInterval(refreshNews, 60000);
  const uptimeTimer = setInterval(showUptime, 15000);
  overviewCleanup = () => { dawn?.(); stopTank(); resize.disconnect(); clearInterval(timer); clearInterval(uptimeTimer); };

  /** @param {string} title @param {Node[]} nodes */
  function inspect(title, nodes) {
    dialog(() => [h('h2', {}, title), ...nodes]);
  }
  find('[data-open="History"]').onclick = () => usageHistory(0, stats?.history);
  const stressHelp = () => h('details',{class:'instance-more'},h('summary', {}, 'How the Stress-o-meter works'),
    h('p', {}, 'The highest alert level wins, then the highest percentage.'),
    h('div', { class: 'thresholds' }, h('b', {}, 'Resource'), h('b', {}, 'Stressed'), h('b', {}, 'Critical'),
      Object.entries(pressureBands).map(([name, limits]) => [h('span', {}, name), h('span', { dataset: { tone: 'warn' } }, limits.warning * 100 + '%'), h('span', { dataset: { tone: 'bad' } }, limits.critical * 100 + '%')])),
    h('p', { class: 'small muted' }, 'CPU compares five-minute load to cores. Memory excludes available RAM. Disk shows used space.'),
    h('p', { class: 'small muted' }, 'Missing readings don’t count.'));
  find('[data-open="Server"]').onclick = async () => {
    const causes = h('div', {}, skelRows(2));
    inspect(instance?.name || 'This server', [
      h('p', { class: 'muted small' }, instance ? 'tubd ' + instance.version + (stats?.machine?.uptimeSeconds != null ? ' · Host up for ' + upFor(stats.machine.uptimeSeconds) : '') : 'Instance details unavailable.'),
      h('details', { class:'instance-more' }, h('summary', {}, 'Updates · ' + releaseStatus),
        news.map(item => h('article', { class:'release-note' }, h('h3', {}, item.title), h('p', {}, item.body))), updateSettings()),
      stressHelp(), ...(stats ? stressPanel(stats.machine) : [h('p', {}, 'Server readings unavailable.')]), causes]);
    if (!stats) return causes.replaceChildren();
    const full = advanced ? stats : await api('GET', '/v1/stats').catch(() => null);
    causes.replaceChildren(full?.tubs ? pressureContributors({ ...full, machine: stats.machine }, rosterTubs ?? []) :
      h('p', { class: 'muted small' }, 'Per-tub readings unavailable.'));
  };
  find('[data-open="Tubs"]').onclick = () => { location.hash = '#/tubs'; };
  find('[data-open="Activity"]').onclick = openReceipts;
  const cards = ['CPU load', 'Memory', 'Disk'].map((title, i) => {
    const percent = h('b', {}, '–');
    const detail = h('span', { class: 'detail' });
    const graph = i === 2 ? null : sysGraph(i ? 'Memory' : 'CPU usage', i ? 'mem' : 'cpu', { auto: true });
    const label = h('span', { class: 'reading-label' });
    const peak = h('span', {});
    const chartHead = h('span', { class: 'chart-head' }, i ? 'Memory usage' : 'CPU usage', peak);
    // A closed card shows its last two hours behind its name. The disk is a tank.
    const back = new Dots(1, 1);
    back.canvas.classList.add(i === 2 ? 'tank' : 'trend');
    const card = h('button', { class: 'resource', type: 'button', onclick: () => {
      if (selected !== i) { manual = i; select(i); showSummary(); }
      else if (i === 2) find('[data-open="Server"]').click();
      else usageHistory(i, stats?.history);
    } }, h('span', { class: 'metric' }, h('span', { class: 'line' }, icon(['cpu','memory','drive'][i]), title), percent), detail, back.canvas);
    return { card, percent, detail, graph, label, peak, chartHead, back };
  });
  const TRENDS = [colors('#eafff6 #7df5d0 #24b98f #0d5a49'), colors('#f4efff #c9b6ff #7d62e0 #33246d')];
  const drawTrends = () => cards.slice(0, 2).forEach(({ card, back }, i) => {
    const data = i ? stats?.history?.memoryPercent : stats?.history?.cpuPercent, wide = card.clientWidth;
    back.canvas.hidden = !data || data.length < 2;
    if (!data || data.length < 2 || !wide) return;
    back.resize(wide, Math.max(34, (card.parentElement?.clientHeight ?? 0) * 0.095));
    const top = Math.max(i ? 100 : 25, ...data);
    dotArea(back, data.map((v) => v / top), TRENDS[i] ?? TANK);
    back.show();
  });
  /** @type {number | null} */
  let full = null;
  const store = /** @type {(typeof cards)[number]} */ (cards[2]);
  const TANKS = { ok: TANK, warn: colors('#f7c66c #c98a2e #8a5f20 #48320f #241a0b #151007'), bad: colors('#ff8b80 #d8483d #9a3229 #531d18 #2a0f0c #170908') };
  const stopTank = play(store.card, (time) => {
    const { clientWidth: wide, clientHeight: tall } = store.card, { back } = store;
    if (!wide || !tall) return;
    if (Math.ceil(wide / back.dot) !== back.w || Math.ceil(tall / back.dot) !== back.h) back.resize(wide, tall);
    back.clear();
    if (full !== null) tank(back, full, time, full >= pressureBands.Disk.critical ? TANKS.bad : full >= pressureBands.Disk.warning ? TANKS.warn : TANKS.ok);
    back.show();
  }, 6);
  // Standard counts individual services. Advanced follows the open resource
  // card and ranks tubs, with no second copy of the machine readings.
  /** @type {Tub[] | null} */
  let rosterTubs = null;
  /** @type {MachineStatsAnswer['tubs'] | undefined} */
  let usage;
  let lastSummary = '';
  function showSummary() {
    const key = JSON.stringify([advanced ? selected : -1, usage, rosterTubs?.map(t => [t.name, t.icon, t.color, t.iconUrl, t.app, t.services])]);
    if (key === lastSummary) return;
    lastSummary = key;
    const heading = h('div', { class: 'ov-head' }, h('h2', {}, icon(advanced ? 'layers' : 'server', 18), advanced ? 'Top tubs' : 'Services'),
      iconBtn('upload', 'Deploy', { onclick: () => deployDialog() }));
    if (advanced) {
      const unit = ['CPU', 'memory', 'disk'][selected];
      heading.querySelector('h2')?.append(' by ' + unit);
      const rows = (usage ?? []).map(t => ({
        name: t.name, size: selected === 2 ? t.diskBytes : t.containers ? (selected ? t.memoryBytes : t.cpuPercent) : null,
      })).filter(r => r.size != null && r.size > 0).sort((a,b) => Number(b.size) - Number(a.size)).slice(0, 4);
      const top = Number(rows[0]?.size);
      const byName = new Map(rosterTubs?.map(t => [t.name, t]));
      summary.replaceChildren(heading, rows.length ? h('div', { class: 'top-list' }, rows.map(({name, size}) => {
        const tub = byName.get(name);
        return h('a', { href: '#/tub/' + encodeURIComponent(name) }, tub ? tubMark(tub, undefined, 'mini') : icon('box',16),
          h('span', {}, name), h('b', {}, selected ? bytes(Number(size)) : cpuShare(Number(size))),
          h('i', { style: 'width:' + (100 * Number(size) / top) + '%' }));
      })) : h('p', { class: 'muted' }, usage ? 'No usage recorded.' : 'Tub usage unavailable.'));
      return;
    }
    if (!rosterTubs) {
      summary.replaceChildren(heading, h('p', {}, 'Services unavailable.'));
      return;
    }
    const states = rosterTubs.flatMap(t => t.services.map(service => serviceStatus(service).tone));
    const active = states.filter(tone => tone === 'ok').length;
    const alerts = states.filter(tone => tone === 'bad' || tone === 'warn').length;
    summary.replaceChildren(heading,
      h('div', { class: 'service-total' }, h('b', {}, String(active)), 'of ' + states.length + ' running'),
      h('div', { class: 'service-strip', 'aria-hidden': 'true' },
        ['ok', 'warn', 'bad', 'paused', 'off'].flatMap(tone => {
          const count = states.filter(t => t === tone).length;
          // Group large fleets so the gaps never overflow the strip.
          const parts = states.length <= 36 ? count : Math.ceil(count / states.length * 30);
          return Array.from({ length: parts }, () => h('i', { dataset: { tone } }));
        })),
      h('div', { class: 'service-key' },
        h('span', { dataset: { tone: 'warn' } }, icon('alert',15), alerts + (alerts === 1 ? ' needs attention' : ' need attention')),
        h('span', { dataset: { tone: 'off' } }, icon('stop',15), (states.length - active - alerts) + ' inactive')));
  }
  let selected = 1;
  /** @type {number | undefined} */
  let manual;
  /** @param {number} index */
  function select(index) {
    selected = index;
    cards.forEach(({ card, detail }, i) => {
      card.setAttribute('aria-expanded', String(index === i));
      detail.setAttribute('aria-hidden', String(index !== i));
    });
  }
  find('.resources').append(...cards.map(c => c.card));
  select(selected);
  const updateStats = async () => {
    /** @type {MachineStatsAnswer | null} */
    const reading = await api('GET', advanced ? '/v1/stats' : '/v1/stats?machine=1').catch(() => null);
    stats = reading;
    usage = reading?.tubs;
    if (!home.isConnected) return;

    const m = stats?.machine;
    countCores(m);
    const { peak, gauges } = m ? pressure(m) : { peak: null, gauges: [] };
    const next = peak?.value ?? null;
    const severity = peak?.tone === 'bad' ? 2 : peak?.tone === 'warn' ? 1 : 0;
    if (next !== value || level !== severity) { value = next; level = severity; drawSea(deck, value, level); }
    const caption = find('#condition');
    caption.className = 'stress-word';
    setText(caption, peak?.word ?? 'Unavailable');
    setText(find('.pressure-source'), peak?.name ?? '');
    find('.status').dataset.tone = peak?.tone ?? 'off';
    find('#score').replaceChildren(...(peak ? [String(Math.round(peak.value * 100)), h('small', {}, '%')] : ['–']));

    const memory = m?.memory, disk = m?.disk;
    const descriptions = [
      m && '5 min · ' + m.cpus + ' cores',
      memory && mem(memory.totalBytes - memory.availableBytes) + ' of ' + mem(memory.totalBytes),
      disk && diskSize(disk.totalBytes - disk.freeBytes) + ' of ' + diskSize(disk.totalBytes),
    ];
    full = gauges[2]?.value ?? null;
    drawTrends();
    cards.forEach(({ percent, detail, graph, label, peak, chartHead }, i) => {
      const ratio = gauges[i]?.value;
      setText(percent, ratio == null ? '–' : Math.round(ratio * 100) + '%');
      setText(label, ratio == null ? 'Reading unavailable' : descriptions[i] ?? '');
      if (ratio == null) return detail.replaceChildren(label);
      if (i === 2 && disk) {
        const free = h('span', { class: 'free-space' }, diskSize(disk.freeBytes) + ' free');
        detail.replaceChildren(label, free);
        const items = advanced ? reading?.docker : undefined;
        if (items?.length) {
          const largest = Math.max(1, ...items.map(item => item.bytes));
          detail.append(h('span', { class: 'disk-breakdown' }, h('strong', {}, 'Docker storage'),
            items.map(item => h('span', { class: 'disk-row' }, item.type,
              h('span', {}, h('i', { style: 'width:' + 100 * item.bytes / largest + '%' })), bytes(item.bytes)))));
        }
      } else if (graph) {
        const history = stats?.history;
        const data = i ? history?.memoryPercent : history?.cpuPercent;
        if (!data || data.length < 2 || !history) return detail.replaceChildren(label);
        setText(peak, 'Peak ' + Math.round(Math.max(...data)) + '%');
        if (!detail.contains(graph.el)) detail.replaceChildren(label, chartHead, graph.el);
        graph.set(history.at, data);
      }
    });
    select(manual ?? Math.max(0, gauges.findIndex(g => g.name === peak?.name)));
  };
  let last = '';
  const updateTubs = async () => {
    /** @type {Tub[] | null} */
    const list = (await api('GET', '/v1/tubs').catch(() => null))?.filter(fullTub) ?? null;
    if (!home.isConnected) return;
    rosterTubs = list;
    apps.set(list);
    mesh.set(list);
    const rows = list?.map(t => ({ t, st: tubStatus(t) }))
      .filter(({ t, st }) => placeOf(t) === 'list' || st.tone === 'bad' || st.tone === 'warn');
    const key = JSON.stringify(rows?.map(({ t, st }) => [t.name,t.color,t.icon,t.iconUrl,t.app,st,t.services]) ?? null);
    if (last === key) return;
    last = key;
    const count = find('#running');
    warning.replaceChildren();
    warning.hidden = true;
    setText(count, rows?.length ? rows.filter(r => r.st.tone === 'ok').length + ' of ' + rows.length + ' running' : '');
    if (!rows?.length) {
      roster.replaceChildren(!list ? h('p', {}, 'Couldn’t check tubs. Retrying…') : list.length ? h('a', { href: '#/tubs' }, 'View all tubs') :
        btn('upload','Deploy your first tub',{ class: 'btn btn-primary', onclick: () => deployDialog() }));
      return;
    }
    const links = rows.map(({t,st}) => {
      const href = '#/tub/' + encodeURIComponent(t.name);
      const problem = t.services.find(s => ['bad','warn'].includes(serviceStatus(s).tone));
      const reason = problem ? problem.service + ' · ' + serviceStatus(problem).text : st.label;
      if (['warn','bad'].includes(st.tone)) {
        warning.hidden = false;
        warning.append(h('a', {href, dataset:{tone:st.tone}}, icon('alert'), h('strong',{}, t.name), reason, icon('chevron')));
      }
      const mark = tubMark(t);
      mark.append(h('i', { class: 'dot', dataset:{tone:st.tone} }));
      return h('a', { class:'quick-tub tub-link', href, title:t.name+' · '+reason, 'aria-label':t.name+' · '+reason, dataset:{tub:t.name,tone:st.tone} },
        mark, h('span',{class:'tub-name'},t.name));
    });
    roster.replaceChildren(...links);
    fadeOff(roster);
  };
  function activity() {
    const latest = receipts[0];
    setText(find('#latest'), latest?.summary ?? 'No changes yet');
    setText(find('#when'), latest ? ago(latest.at) : '');
    activityCalendar(find('.signal'));
  }
  let busy = false;
  const refresh = async () => {
    if (busy) return;
    busy = true;
    try { activity(); await Promise.all([updateTubs(), updateStats()]); if (home.isConnected) showSummary(); } finally { busy=false; }
  };
  await refresh();
  if (home.isConnected) poll(refresh);
}

/** One of tubd's own containers: what it does, its state, its logs, and a restart. @param {string} id */
async function showCore(id) {
  const back = h('a', { class: 'back', href: '#/tubs', 'aria-label': 'Back to tubs', 'data-tip': 'Back to tubs' }, icon('back', 19));
  const head = h('div', { class: 'hero', 'aria-busy': 'true' }, skel('skel-mark big'), h('div', { class: 'hero-text' }, skel('skel-line w-40 tall'), skel('skel-line w-30 thin')));
  const logs = h('pre', { class: 'logs' }, 'Loading');
  const logFold = fold('terminal', 'Logs', true);
  logFold.el.classList.add('section');
  const loadLogs = async () => {
    const res = await fetch(`/v1/core/${encodeURIComponent(id)}/logs?tail=300`, { credentials: 'same-origin' });
    logs.textContent = (await res.text()) || 'Nothing printed yet.';
    logs.scrollTop = logs.scrollHeight;
  };
  logFold.body.append(h('div', { class: 'row' }, btn('refresh', 'Refresh', { class: 'btn btn-small', onclick: async (/** @type {Event} */ e) => { const b = /** @type {HTMLButtonElement} */ (e.currentTarget); b.setAttribute('aria-busy', 'true'); await loadLogs().catch(() => undefined); b.removeAttribute('aria-busy'); } })), logs);
  render(back, head, logFold.el);
  let restarting = false;
  const draw = async () => {
    /** @type {CoreContainer[]} */
    const list = await api('GET', '/v1/core');
    const c = list.find((x) => x.id === id);
    if (!c) return void render(back, h('div', { class: 'panel empty' }, picture('submarine', { as: 'page' }).el, h('h2', {}, `No core container named ${id}`)));
    const ok = c.state === 'running';
    const restart = c.kind === 'tubd' ? null : btn('refresh', 'Restart', {
      class: 'btn',
      disabled: restarting,
      'aria-busy': restarting ? 'true' : undefined,
      onclick: async () => {
        restarting = true;
        await draw();
        try {
          await api('POST', `/v1/core/${encodeURIComponent(id)}/restart`);
        } catch {
          // the receipt says why
        }
        restarting = false;
        await draw();
        await loadLogs().catch(() => undefined);
      },
    });
    head.removeAttribute('aria-busy');
    renew(head, 
      h('span', { class: 'mark big' }, icon(coreIcon(c), 30), h('span', { class: 'badge', dataset: { tone: restarting ? 'busy' : ok ? 'ok' : 'warn' } }, icon(restarting ? 'loader' : ok ? 'check' : 'alert', 13))),
      h(
        'div',
        { class: 'hero-text' },
        h('h1', {}, coreName(c)),
        h('div', { class: 'hero-meta' }, restarting ? h('span', { class: 'state', dataset: { tone: 'busy' } }, pending('Restarting…')) : h('span', { class: 'state', dataset: { tone: ok ? 'ok' : 'warn' } }, ok ? 'Running' : c.state), h('span', { class: 'tag tag-core' }, icon('layers', 13), 'tubs core'), h('span', { class: 'muted small' }, c.status)),
        h('p', { class: 'muted small core-what' }, c.label, ' · ', h('code', {}, c.image)),
      ),
      h('div', { class: 'hero-actions' }, restart),
    );
  };
  await draw();
  await loadLogs().catch(() => undefined);
  poll(draw);
}

// ---- One tub ----------------------------------------------------------------

/** @param {string} name */
/** @param {string} name @param {string} [section] */
async function showTub(name, section) {
  // The header's shape while the tub loads, so nothing jumps when it arrives.
  const head = h('div', { class: 'hero', 'aria-busy': 'true' }, skel('skel-mark big'), h('div', { class: 'hero-text' }, skel('skel-line w-40 tall'), skel('skel-line w-30 thin')));
  const services = servicesPanel(name, meshLink(name));
  const logs = logsPanel(name);
  const files = filesPanel(name);
  const snaps = snapshotsPanel(name);
  const general = generalPanel(name);
  const env = envPanel(name);
  const tasks = tasksPanel(name);
  const deploys = deploysPanel(name);
  // What the tub offers of its own: widgets for the Overview, and pages of its own among the tabs.
  /** @type {TubWidgets} */
  const own = await api('GET', `/v1/tubs/${encodeURIComponent(name)}/widgets`).catch(() => ({ widgets: [], pages: [] }));
  const at = `#/tub/${encodeURIComponent(name)}/`;
  const glance = glancePanel(name, own.widgets, {
    logs(service) {
      logs.of(service);
      location.hash = at + 'logs';
    },
    take: snaps.take,
  });
  const resources = resourcesPanel(name, glance.showUsage);
  const analytics = analyticsPanel(name);
  const pages = own.pages.map((pg) => tubPage(name, pg, own.widgets));
  const back = h('a', { class: 'back', href: '#/tubs', 'aria-label': 'Back to tubs', 'data-tip': 'Back to tubs' }, icon('back', 19));
  // What you look at, a tab each. What you can change is all in Settings.
  const page = sectioned(
    [
      { id: 'glance', el: glance.el },
      ...pages,
      { id: 'deploys', el: deploys.el },
      cardSection('usage', 'chart', 'Usage', at, [{ id: 'usage', title: 'Usage', icon: 'chart', about: '', secs: [{ id: 'analytics', el: analytics.el }, { id: 'resources', el: resources.el }] }]),
      { ...cardSection('settings', 'gear', 'Settings', at, [
        { id: 'general', title: 'General', icon: 'gear', about: 'Icon, folder, delete', secs: [{ id: 'dashboard', el: general.el }] },
        { id: 'addresses', title: 'Addresses', icon: 'globe', about: 'Internet and home network', secs: [{ id: 'services', el: services.el }, { id: 'visits', el: analytics.counting }] },
        { id: 'environment', title: 'Environment', icon: 'key', about: 'Settings and secrets', secs: [{ id: 'env', el: env.el }] },
        { id: 'limits', title: 'Limits', icon: 'gauge', about: 'CPU, memory, disk', secs: [{ id: 'caps', el: resources.limits }] },
        { id: 'automation', title: 'Automation', icon: 'clock', about: 'Deploys and tasks', secs: [{ id: 'previews', el: deploys.settings }, { id: 'tasks', el: tasks.el }] },
        { id: 'logs', title: 'Logs', icon: 'list', about: 'Messages from each service', apart: true, secs: [{ id: 'logs', el: logs.el }] },
        { id: 'files', title: 'Files', icon: 'folder', about: 'Read and edit', secs: [{ id: 'files', el: files.el }] },
        { id: 'snapshots', title: 'Snapshots', icon: 'camera', about: 'Save and restore data', secs: [{ id: 'snapshots', el: snaps.el }, { id: 'schedule', el: snaps.schedule }] },
      ]), apart: true },
    ],
    (id) => at + id,
    `${name}'s menu`,
  );
  render(h('header', { class: 'tub-banner' }, back, head, glance.warnings.el), page.el);
  /** The old Console is Logs since the start. @param {string | undefined} id @param {boolean} [focus] */
  const showSection = (id, focus) => {
    if (id === 'console') logs.sinceStart();
    page.show(id === 'console' ? 'logs' : id, focus);
  };
  showSection(section);
  sectionPage = { key: `tub:${name}`, show: showSection, title: page.title };
  pageTitle(`${page.title()} · ${name}`);
  /** @type {Tunnel | undefined} */
  let tunnel;
  let drawn = '';
  /** Kept across polls, so its state survives the redraw. @type {HTMLButtonElement | undefined} */
  let claim;

  const refresh = async () => {
    /** @type {Tub} */
    let tub;
    try {
      tub = await api('GET', `/v1/tubs/${encodeURIComponent(name)}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        stopPolling();
        render(h('div', { class: 'panel empty' }, picture('submarine', { as: 'page' }).el, h('h2', {}, `No tub named ${name}`), h('a', { class: 'btn', href: '#/tubs' }, icon('back', 16), 'All tubs')));
        return;
      }
      throw err;
    }
    if (!tub) return;
    const busy = !!tub.activity;
    const running = tub.services.some((s) => s.state === 'running');
    const st = tubStatus(tub);
    const go = (/** @type {'start' | 'stop' | 'pause' | 'resume'} */ a) => startStop(name, a, refresh);
    const frozen = st.tone === 'paused' || transit.get(name)?.label === 'Resuming';
    const moving = transit.get(name);
    const open = tub.leaderUrl || tub.publicUrl || tub.external?.[0]?.url || tub.url;
    // Redrawn only when it changes, so hover and focus survive polling.
    const hosts = tub.publics?.flatMap((p) => p.addresses) ?? (tub.domain ? [tub.domain] : []);
    const offWeb = hosts.length > 0 && hosts.every((x) => tub.paused?.includes(x));
    const key = JSON.stringify([st, running, open, tub.authProvider, tub.authClaimable, tub.createdAt, tub.icon, tub.iconUrl, tub.color, tub.app, hosts.length, offWeb, tunnel?.enabled, tub.tags, tub.group, moving, tub.limits, tub.source?.repo, tub.setup]);
    if (key !== drawn) {
      drawn = key;
      head.removeAttribute('aria-busy');
      const place = placeOf(tub);
      const ownTags = (tub.tags ?? []).filter((x) => x !== CORE && x !== HIDDEN && x !== STAR);
      renew(head, 
        h('button', { class: 'mark-btn', type: 'button', 'aria-label': 'Change icon', 'data-tip': 'Change icon', onclick: () => iconDialog(tub, refresh) }, tubMark(tub, st, 'big')),
        h(
          'div',
          { class: 'hero-text' },
          h('h1', { style: `view-transition-name: tub-${tub.name}` }, tub.name),
          h(
            'div',
            { class: 'hero-meta' },
            st.tone === 'busy' ? h('span', { class: 'state', dataset: { tone: 'busy' } }, pending(st.label)) : h('span', { class: 'state', dataset: { tone: st.tone } }, st.label),
            place === 'core' ? h('span', { class: 'tag tag-core' }, icon('layers', 13), 'tubs core') : place === 'hidden' ? h('span', { class: 'tag' }, icon('eye-off', 13), 'Hidden') : null,
            (tub.tags ?? []).includes(STAR) ? h('span', { class: 'tag tag-star' }, icon('star', 13), 'Starred') : null,
            tub.group ? h('span', { class: 'tag' }, icon('folder', 13), tub.group) : null,
            ...ownTags.map((x) => h('span', { class: 'tag' }, x)),
            offWeb ? hint(h('span', { class: 'state', dataset: { tone: 'warn' } }, icon('pause', 15), 'Off the web'), noteBody('Off the web', 'Every web address of this tub is paused. It keeps running and still answers on your network. Resume brings the addresses back.')) : null,
            tub.authProvider
              ? h('span', {}, hint(h('span', { class: 'meta-item' }, icon('shield', 15), PROVIDER_NAMES[tub.authProvider] ?? tub.authProvider), noteBody('Sign-in', 'How people sign in to this app. The tub chose it in its tub.yaml, and tubd gave it the credentials.')), tub.authClaimable ? (claim ??= claimButton(tub.name, refresh)) : null)
              : null,
            hint(h('span', { class: 'created-date', 'aria-label': 'Created '+when(tub.createdAt) }, icon('calendar', 15)), noteBody('Created', new Date(tub.createdAt).toLocaleString())),
          ),
        ),
        h(
          'div',
          { class: 'hero-actions' },
          open && running ? out(open, { class: 'btn btn-primary', 'data-tip':'Open' }, icon('external', 16), h('span', {}, 'Open')) : null,
          tub.setup && !tub.setup.failed ? btn('gear', tub.setup.update ? 'Finish update' : 'Finish setup', { 'data-tip': tub.setup.update ? 'Finish update' : 'Finish setup', class: tub.setup.hold ? 'btn btn-primary' : 'btn', disabled: busy || !!moving, onclick: () => setUp(name) }) : null,
          frozen
            ? btn('play', 'Resume', { 'data-tip': 'Resume', class: 'btn btn-primary', disabled: busy || !!moving, 'aria-busy': moving?.label === 'Resuming' ? 'true' : undefined, title: 'Carry on where it was', onclick: () => go('resume') })
            : tub.setup?.hold && !tub.setup.failed ? null : !running
              ? btn('play', 'Start', { 'data-tip': 'Start', class: 'btn btn-primary', disabled: busy || !!moving, 'aria-busy': moving?.label === 'Starting' ? 'true' : undefined, onclick: () => go('start') })
              : btn('stop', 'Stop', { 'data-tip': 'Stop', disabled: busy || !!moving, 'aria-busy': moving?.want === 'stopped' ? 'true' : undefined, onclick: () => go('stop') }),
          // The same power action as its tile shows (Stop); pausing and restarting are in here.
          menu('More', [
            tub.source ? { icon: 'rocket', label: 'Redeploy', disabled: busy || !!moving, onclick: async () => {
              try { await api('POST', `/v1/tubs/${encodeURIComponent(name)}/source/check`, { force: true }); }
              catch { /* reported by the request */ }
              await refresh().catch(() => undefined);
            } } : null,
            { icon: 'upload', label: 'Update code', disabled: busy, onclick: () => deployDialog(name) },
            running ? { icon: 'refresh', label: 'Restart', disabled: busy || !!moving, onclick: () => restartTub(name, refresh) } : null,
            running ? { icon: 'pause', label: 'Pause (keeps its memory)', disabled: busy || !!moving, onclick: () => go('pause') } : null,
            frozen ? { icon: 'stop', label: 'Stop', disabled: busy || !!moving, onclick: () => go('stop') } : null,
            { icon: 'star', label: (tub.tags ?? []).includes(STAR) ? 'Unstar' : 'Star', onclick: () => retag(tub, tags => tags.includes(STAR) ? tags.filter(x => x !== STAR) : [...tags, STAR], refresh) },
          ]),
        ),
      );
    }
    glance.update(tub, refresh);
    general.update(tub, refresh);
    services.update(tub, tunnel, refresh);
    snaps.update(tub, refresh);
    resources.update(tub);
    analytics.update();
    env.update(tub);
    tasks.update(tub);
    deploys.update(tub, refresh);
    const its = ownServices(tub);
    logs.setServices(its.map((s) => s.service), its.filter((s) => s.state === 'running').map((s) => s.service));
  };

  tunnel = await api('GET', '/v1/tunnel').catch(() => undefined);
  await refresh();
  poll(refresh);
}


/**
 * A page a tub made (tub.yaml pages): a section of its own in the sidebar,
 * a grid of its widgets the owner can arrange.
 * @param {string} name @param {PageInfo} pg @param {WidgetInfo[]} widgets
 * @returns {{ id: string, el: HTMLDetailsElement }}
 */
function tubPage(name, pg, widgets) {
  const f = fold('layout', pg.title, false);
  const entries = widgetEntries(name, widgets, null);
  const grid = arrangeable({
    scope: `tub/${name}/x-${pg.id}`,
    label: `${poss(name)} ${pg.title}`,
    entries,
    defaults: pg.widgets.flatMap((id) => entries.filter((e) => e.id === `${name}/${id}`)).map((e) => ({ id: e.id, ...e.size })),
    empty: 'Nothing on this page. Customize, then Add, to put widgets here.',
  });
  f.body.append(h('div', { class: 'glance-own-head' }, h('h3', {}, icon('layout', 16), `From ${name}`), grid.tools), grid.el);
  f.status(`${pg.widgets.length} widget${pg.widgets.length === 1 ? '' : 's'}`, 'off');
  void grid.load();
  return { id: `x-${pg.id}`, el: /** @type {HTMLDetailsElement} */ (f.el) };
}

// The header owns the alert order. Service state and resource readings arrive
// independently, so sort by severity before inserting either set of rows.
/** @param {string} name */
function tubWarnings(name) {
  const el = h('div', { class: 'tub-warnings', 'aria-live': 'polite', 'aria-label': 'Warnings', role: 'region' });
  const path = '#/tub/' + encodeURIComponent(name) + '/';
  /** @param {string} section @param {string} symbol @param {string} label */
  const link = (section, symbol, label) =>
    h('a', { class: 'btn btn-icon btn-quiet', href: path + section, 'aria-label': label, 'data-tip': label }, icon(symbol, 17));
  /** @type {{ tone: string, title: string, kind: string }[]} */
  let problems = [];
  /** @type {{ tone: string, title: string, kind: string } | null} */
  let pressure = null;
  let previous = '';
  /** @type {() => Promise<void>} */
  let refresh = async () => undefined;
  function draw() {
    const rows = [...problems, ...(pressure ? [pressure] : [])].sort((a, b) => Number(b.tone === 'bad') - Number(a.tone === 'bad'));
    const busy = transit.has(name);
    const current = JSON.stringify([rows, busy]);
    if (current === previous) return;
    previous = current;
    el.replaceChildren(
      ...rows.map(({ tone, title, kind }) =>
        h(
          'div',
          { class: 'tub-warning', dataset: { tone, kind } },
          icon(kind === 'limits' ? 'gauge' : kind === 'setup' ? 'gear' : 'alert', 18),
          h('strong', {}, title),
          h(
            'div',
            { class: 'warning-tools' },
            kind === 'start'
              ? link('deploys', 'chevron', 'See why')
              : kind === 'setup'
              ? iconBtn('chevron', title, { class: 'btn-quiet', onclick: () => setUp(name) })
              : kind === 'limits'
              ? link('limits', 'chevron', 'Review limits')
              : [
                  link('logs', 'list', 'Logs'),
                  iconBtn('refresh', 'Restart tub', { class: 'btn-quiet', disabled: busy, onclick: () => restartTub(name, refresh) }),
                ],
          ),
        ),
      ),
    );
  }
  return {
    el,
    /** @param {Tub} tub @param {() => Promise<void>} again */
    services(tub, again) {
      refresh = again;
      const states = tub.services.map((s) => ({ name: s.service === MESH_SERVICE ? 'Private network' : s.service, ...serviceStatus(s) }));
      problems = ['bad', 'warn'].flatMap((tone) => {
        const messages = states.filter((s) => s.tone === tone).map((s) => s.name + ' · ' + s.text);
        const title = messages.length > 2 ? messages[0] + ' and ' + (messages.length - 1) + ' more services' : messages.join('  /  ');
        return messages.length ? [{ kind: 'services', tone, title }] : [];
      });
      // Optional settings put aside stay a press away (the gear), without a notice.
      if (tub.setup?.failed) problems.unshift({ kind: 'start', tone: 'bad', title: 'Couldn’t start after setup' });
      else if (tub.setup && (tub.setup.hold || tub.setup.update || !tub.setup.later)) problems.unshift({ kind: 'setup', tone: tub.setup.hold ? 'warn' : 'info', title: tub.setup.hold ? 'Finish setup to start it' : tub.setup.update ? 'An update needs new settings' : 'Optional settings' });
      draw();
    },
    /** @param {LimitsInfo | null} info */
    limits(info) {
      const u = info?.usage;
      const near = u && info?.mode === 'capped' && info.memory && u.memoryBytes >= info.memory * 0.9;
      const title = u?.oomKills
        ? 'Out of memory · processes were killed'
        : near
          ? 'Memory is near its limit'
          : u?.cpuThrottled && u.memoryHighEvents
            ? 'CPU and memory limits slowed this tub'
            : u?.cpuThrottled
              ? 'CPU usage was throttled'
              : u?.memoryHighEvents
                ? 'Memory usage crossed the soft limit'
                : '';
      pressure = title ? { tone: u?.oomKills ? 'bad' : 'warn', title, kind: 'limits' } : null;
      draw();
    },
  };
}

/** Copies an address, beside it. @param {string} text @param {string} what */
const copyBtn = (text, what) => iconBtn('copy', `Copy ${what}`, { class: 'btn-quiet btn-small', onclick: async () => {
  try {
    await navigator.clipboard.writeText(text);
    toast('Address copied');
  } catch {
    toast('Copy is blocked here', 'bad');
  }
} });

/**
 * A reading with its last two hours as dots under it.
 * @param {'cpu' | 'mem' | 'disk'} kind @param {string} label
 */
function useReading(kind, label) {
  const num = h('b', {}, '–');
  const sub = h('small', {});
  const dots = new Dots(1, 1);
  const box = h('span', { class: `use-dots sys-${kind}` }, dots.canvas);
  /** @type {(number | null)[]} */
  let data = [];
  const draw = () => {
    const { clientWidth: wide, clientHeight: tall } = box;
    if (!wide || !tall) return;
    dots.resize(wide, tall);
    if (data.length) dotArea(dots, data, tints(getComputedStyle(box).color));
    dots.show();
  };
  new ResizeObserver(draw).observe(box);
  return {
    el: h('div', { class: 'use' }, h('span', { class: 'use-label' }, label), h('span', { class: 'use-now' }, num, sub), box),
    /** @param {string} now @param {string} [of] @param {'warm' | 'high' | ''} [level] */
    say(now, of = '', level = '') {
      setText(num, now);
      setText(sub, of);
      num.dataset.level = level;
    },
    /** @param {(number | null)[]} next each 0-1 */
    chart(next) {
      data = next;
      draw();
    },
  };
}

/**
 * The Overview, a tub's first tab: where to open it, what it is using, its
 * services with their logs and terminals, and what changed last. The other
 * tabs go deeper into each.
 * @param {string} name @param {WidgetInfo[]} widgets
 * @param {{ logs: (service: string) => void, take: () => Promise<void> }} acts
 */
function glancePanel(name, widgets, acts) {
  const f = fold('sparkle', 'Overview', true);
  f.el.classList.add('glance-fold', 'bare-fold');
  const warnings = tubWarnings(name);
  const path = '#/tub/' + encodeURIComponent(name) + '/';
  const base = '/v1/tubs/' + encodeURIComponent(name);
  /** @param {string} cls @param {string} title @param {Node | null} act @param {...Node} body */
  const card = (cls, title, act, ...body) => h('section', { class: 'glance-card ' + cls }, h('header', {}, h('h3', {}, title), act), ...body);
  const at = h('div', { class: 'open-at' }, skelRows(2));
  const open = card('glance-open', 'Open it at', h('a', { class: 'btn btn-small', href: path + 'services' }, icon('plus', 15), 'Add an address'), at);
  const cpu = useReading('cpu', 'CPU'), memory = useReading('mem', 'Memory'), disk = useReading('disk', 'Disk');
  const using = card('glance-uses', 'Using now', h('a', { class: 'glance-more', href: path + 'resources' }, 'Last 2 hours', icon('chevron', 15)), h('div', { class: 'uses' }, cpu.el, memory.el, disk.el));
  const list = h('ul', { class: 'glance-svcs' });
  const services = card('glance-services', 'Services', null, list);
  const changes = h('ul', { class: 'glance-list' }, skelRows(2));
  const lately = card('glance-lately', 'Recent changes', null, changes);
  const visits = visitorsCard(name, path + 'usage');
  f.body.append(h('div', { class: 'glance-grid' }, visits.el, open, using, services, lately));
  // The tub's own widgets, under the facts tubd knows: the owner arranges them.
  if (widgets.length) {
    const entries = widgetEntries(name, widgets, 'glance');
    const grid = arrangeable({
      scope: `tub/${name}/glance`,
      label: `${poss(name)} Overview`,
      entries,
      defaults: entries.filter((e) => e.offer).map((e) => ({ id: e.id, ...e.size })),
      empty: 'No widgets selected',
    });
    f.body.append(
      h(
        'section',
        { class: 'glance-own' },
        h('div', { class: 'glance-own-head' }, h('h3', {}, icon('layout', 16), `From ${name}`), grid.tools),
        grid.el,
      ),
    );
    void grid.load();
  }
  let loadedAt = 0;
  let drawn = '';
  /** @type {Tub | undefined} */
  let tub;
  /** @type {LimitsInfo | null | undefined} */
  let limits;
  function drawUsage() {
    if (limits === undefined) return;
    const u = limits?.usage;
    if (!u) {
      const why = limits ? 'Not running' : 'Unavailable';
      cpu.say('–', why);
      return memory.say('–', why);
    }
    const capped = limits?.mode === 'capped';
    /** The number is what it uses, and its limit stands under it. @param {ReturnType<typeof useReading>} reading @param {number} used @param {number | undefined} cap @param {(n: number) => string} words */
    const say = (reading, used, cap, words) => {
      if (!capped || !cap) return reading.say(words(used));
      const full = used / cap;
      reading.say(words(used), `Limit ${words(cap)}`, full >= 0.9 ? 'high' : full >= 0.7 ? 'warm' : '');
    };
    say(cpu, u.cpuPercent, limits?.cpus && limits.cpus * 100, cpuShare);
    say(memory, u.memoryBytes, limits?.memory, mem);
  }

  async function loadMore() {
    loadedAt = Date.now();
    void visits.load();
    /** @type {[DiskInfo|null, Usage|null, {versions: Version[]}|null, SnapshotList|null]} */
    const [space, usage, hist, snaps] = await Promise.all([
      api('GET', base + '/disk').catch(() => null),
      api('GET', base + '/metrics?range=2h').catch(() => null),
      api('GET', base + '/history?limit=1').catch(() => null),
      api('GET', base + '/snapshots').catch(() => null),
    ]);
    const full = space?.usedBytes != null && space.maxBytes ? space.usedBytes / space.maxBytes : 0;
    disk.say(space?.usedBytes != null ? bytes(space.usedBytes) : '–', space?.usedBytes == null ? 'Unavailable' : space.maxBytes ? `Limit ${bytes(space.maxBytes)}` : '', full >= 0.9 ? 'high' : full >= 0.7 ? 'warm' : '');
    disk.chart(space?.usedBytes ? [Math.max(0.08, full)] : []);
    /** Against its limit, or against its own highest. @param {number[]} values @param {number | undefined} cap @param {number} least */
    const against = (values, cap, least) => {
      const top = (limits?.mode === 'capped' && cap) || Math.max(least, ...values) * 1.15;
      return values.map((v) => v / top);
    };
    cpu.chart(usage && usage.at.length > 1 ? against(usage.cpuPercent, limits?.cpus && limits.cpus * 100, 5) : []);
    memory.chart(usage && usage.at.length > 1 ? against(usage.memoryBytes, limits?.memory, 1) : []);
    const v = hist?.versions[0],
      snap = snaps?.snapshots[0];
    /** @param {string} section @param {string} symbol @param {string} text @param {string|undefined} time */
    const item = (section, symbol, text, time) => h('li', {}, h('a', { href: path + section }, icon(symbol, 17), h('b', { title: text }, text), time ? h('span', {}, ago(time)) : icon('chevron', 16)));
    const take = btn('camera', 'Take snapshot', { class: 'btn btn-small', disabled: !!tub?.activity, onclick: async () => {
      take.disabled = true;
      take.setAttribute('aria-busy', 'true');
      await acts.take();
      await loadMore();
    } });
    renew(changes,
      item('deploys', 'upload', v?.message.split('\n')[0] || (hist ? 'Nothing deployed yet' : 'Deploys unavailable'), v?.at),
      snap || !snaps?.hasData
        ? item('snapshots', 'camera', snap ? `Snapshot · ${(snap.reason === 'manual' && snap.note) || (REASONS[snap.reason] ?? snap.reason)}` : snaps ? 'No data to snapshot yet' : 'Snapshots unavailable', snap?.at)
        : h('li', {}, h('span', { class: 'glance-none' }, icon('camera', 17), 'No snapshot yet'), take),
    );
  }

  /** Every address it answers at, the one Open goes to first. @param {Tub} t */
  function addresses(t) {
    /** @type {{ url: string, ic: string, what: string, off?: boolean }[]} */
    const all = [];
    const add = (/** @type {string | undefined} */ url, /** @type {string} */ ic, /** @type {string} */ what, off = false) => {
      if (url && !all.some((x) => bare(x.url).replace(/\/$/, '') === bare(url).replace(/\/$/, ''))) all.push({ url, ic, what, off });
    };
    const publics = t.publics ?? [];
    const many = publics.length > 1;
    for (const p of publics) for (const host of p.addresses) add('https://' + host, 'globe', many ? p.service : 'Web', t.paused?.includes(host));
    if (t.domain) add('https://' + t.domain, 'globe', 'Web', t.paused?.includes(t.domain));
    for (const e of t.external ?? []) add(e.url, 'route', e.via ? `Through ${e.via}` : 'Your proxy');
    add(t.leaderUrl, 'globe', 'Main instance');
    add(t.publicUrl, 'globe', 'Web');
    add(t.url, 'home', 'Home network');
    for (const p of publics) add(p.url, 'home', many ? p.service : 'Home network');
    const first = [t.leaderUrl, t.publicUrl, t.external?.[0]?.url, t.url].find(Boolean);
    const main = all.find((x) => !x.off && x.url === first) ?? all.find((x) => !x.off) ?? all[0];
    return main ? [main, ...all.filter((x) => x !== main)] : [];
  }
  /** @param {Tub} t */
  function drawOpen(t) {
    const all = addresses(t);
    open.classList.toggle('resting', !t.services.some((s) => s.state === 'running') && !t.site);
    if (!all.length) return renew(at, h('p', { class: 'muted' }, 'No address yet'));
    /** A long name breaks after a dot. @param {string} url */
    const name = (url) => bare(url).replace(/\/$/, '').split(/(?<=\.)/).flatMap((part, i) => (i ? [h('wbr'), part] : [part]));
    /** @param {typeof all[number]} x @param {boolean} big */
    const row = (x, big) => h('div', { class: big ? 'open-main' : 'open-row', dataset: x.off ? { off: 'true' } : {} },
      icon(x.off ? 'pause' : x.ic, big ? 24 : 17),
      big && !x.off ? out(x.url, {}, name(x.url)) : h('span', { class: 'open-text' }, out(x.url, {}, name(x.url)), h('small', {}, x.off ? 'Off the web' : x.what)),
      copyBtn(x.url, bare(x.url)));
    const [main, ...rest] = all;
    renew(at, row(/** @type {typeof all[number]} */ (main), true),
      h('div', { class: 'open-rest' }, rest.slice(0, 3).map((x) => row(x, false)),
        rest.length > 3 ? h('a', { class: 'glance-more', href: path + 'services' }, `${rest.length - 3} more`, icon('chevron', 15)) : null));
  }
  /** @param {Tub} t */
  function drawServices(t) {
    const own = ownServices(t);
    services.hidden = !own.length;
    services.classList.toggle('many', own.length > 4);
    const up = own.filter((s) => s.state === 'running').map((s) => s.service);
    list.replaceChildren(...own.map((s) => {
      const st = serviceStatus(s);
      return h('li', { dataset: { tone: st.tone } },
        icon(st.tone === 'ok' ? 'check' : st.tone === 'paused' ? 'pause' : st.tone === 'off' ? 'stop' : 'alert', 17),
        h('b', {}, s.service), h('span', {}, st.text ?? 'Running'),
        h('div', { class: 'svc-acts' },
          iconBtn('list', `Logs of ${s.service}`, { class: 'btn-quiet btn-small', onclick: () => acts.logs(s.service) }),
          iconBtn('terminal', `Terminal in ${s.service}`, { class: 'btn-quiet btn-small', disabled: s.state !== 'running', onclick: () => terminalDialog(name, s.service, up) })));
    }));
  }
  return {
    el: f.el,
    warnings,
    /** @param {LimitsInfo|null} info */
    showUsage(info) {
      countCores(info?.machine);
      warnings.limits(info);
      limits = info;
      drawUsage();
    },
    /** @param {Tub} t @param {() => Promise<void>} again */
    update(t, again) {
      // A deploy or a power change shows at once, not at the next look.
      if (tub && (tub.version !== t.version || tub.activity !== t.activity)) loadedAt = 0;
      tub = t;
      warnings.services(t, again);
      const st = tubStatus(t);
      f.status(st.label, st.tone);
      const key = JSON.stringify([t.services, t.publics, t.external, t.url, t.publicUrl, t.leaderUrl, t.paused, t.domain]);
      if (key !== drawn) {
        drawn = key;
        drawOpen(t);
        drawServices(t);
      }
      if (f.el.open && Date.now() - loadedAt > 20_000) void loadMore();
    },
  };
}

/**
 * A tub's Settings › General: its icon, large, with its tags; the folder it is
 * in; and taking it elsewhere or deleting it.
 * @param {string} name
 */
function generalPanel(name) {
  const f = fold('gear', 'General');
  f.el.classList.add('general-fold');
  f.body.append(skelRows(3));
  let drawn = '';
  /** @type {Tub | undefined} */
  let tub;
  const water = new Dots(1, 1);
  const pool = h('div', { class: 'gen-pool', 'aria-hidden': 'true' }, water.canvas);
  // Ripples from the icon in its own color, while the tub runs.
  play(pool, (time) => {
    const { clientWidth: wide, clientHeight: tall } = pool;
    if (!wide || !tub) return;
    water.resize(wide, tall);
    const on = tub.services.some((s) => s.state === 'running') || !!tub.site;
    ripples(water, on ? time : 0, color(on ? (tub.color ?? (tub.app || tub.iconUrl ? '#7df5d0' : tubColor(tub.name))) : '#8c97a8'), on);
    water.show();
  });

  /** The folder it is in, drawn as one, or the outline of the one it could be in. @param {Tub} t @param {() => Promise<void>} refresh */
  function folder(t, refresh) {
    const { group } = t;
    if (!group) {
      return h('button', { type: 'button', class: 'no-folder', onclick: () => folderPicker(t, refresh) },
        folderOutline(), h('span', {}, h('strong', {}, 'Not in a folder'), h('small', {}, icon('plus', 14), 'Choose a folder')));
    }
    /** @param {Tub[]} members */
    const card = (members) => folderCard({
      sheets: members.slice(0, 3).map((x) => tubMark(x)),
      name: h('button', { type: 'button', class: 'folder-card-name', onclick: () => openFolder(group, refresh, { members }) }, group),
      words: [tubCount(members.length)],
      more: menu(`Move ${name}`, [
        { icon: 'folder', label: 'Move to another folder', onclick: () => folderPicker(t, refresh) },
        { icon: 'x', label: 'Take out of folder', onclick: () => putInFolder(name, null).then(refresh, (err) => toast(err instanceof Error ? err.message : `Could not move ${name}`, 'bad')) },
      ]),
      color: pageOrder.colors?.[group],
    });
    const place = h('div', { class: 'gen-folder folder-tile', dataset: { in: group } }, card([t]));
    tubsAndCore().then(({ tubs }) => {
      const others = tubs.filter((x) => x.group === group);
      if (others.length) place.replaceChildren(card([...others.filter((x) => x.name === name), ...others.filter((x) => x.name !== name)]));
    }, () => undefined);
    return place;
  }

  return {
    el: f.el,
    /** @param {Tub} t @param {() => Promise<void>} refresh */
    update(t, refresh) {
      tub = t;
      const key = JSON.stringify([t.icon, t.iconUrl, t.color, t.app, t.tags, t.group, !!t.activity]);
      if (key === drawn) return;
      drawn = key;
      const busy = !!t.activity;
      const starred = !!t.tags?.includes(STAR);
      const tags = (t.tags ?? []).filter((x) => x !== CORE && x !== HIDDEN && x !== STAR);
      const star = h('button', { type: 'button', class: 'gen-chip gen-star', 'aria-pressed': String(starred), onclick: async () => {
        star.disabled = true;
        drawn = '';
        await retag(t, (was) => (starred ? was.filter((x) => x !== STAR) : [...was, STAR]), refresh);
      } }, icon('star', 15), starred ? 'Starred' : 'Star');
      const art = () => h('span', { class: 'gen-art' }, tubMark(t));
      const gone = art();
      /** @type {HTMLElement} */ (gone.firstElementChild).style.mask = `${dissolve(52)} 0 0 / 100% 100% no-repeat`;
      f.body.replaceChildren(
        h('div', { class: 'gen-hero' }, pool,
          h('button', { type: 'button', class: 'gen-icon', 'aria-label': 'Change icon', 'data-tip': 'Change icon', onclick: () => iconDialog(t, refresh) }, tubMark(t, undefined, 'big'), h('span', { class: 'gen-edit' }, icon('pencil', 15))),
          h('strong', { class: 'gen-name' }, name),
          h('div', { class: 'gen-chips' }, star, tags.map((x) => h('span', { class: 'gen-chip' }, x)),
            h('button', { type: 'button', class: 'gen-chip gen-tag', 'aria-label': 'Edit tags', onclick: () => tagsDialog(t, refresh) }, icon(tags.length ? 'pencil' : 'plus', 14), tags.length ? 'Edit' : 'Add tags'))),
        ...(placeOf(t) === 'list' ? [h('div', { class: 'gen-place' }, folder(t, refresh))] : []),
        h('div', { class: 'gen-acts' },
          h('button', { type: 'button', class: 'gen-act', disabled: busy, onclick: () => exportDialog(name) }, art(), h('span', {}, h('strong', {}, 'Export'), h('small', {}, 'App and data in one file')), icon('download', 20)),
          h('button', { type: 'button', class: 'gen-act gen-delete', disabled: busy, onclick: () => deleteDialog(t) }, gone, h('span', {}, h('strong', {}, 'Delete'), h('small', {}, 'App, data and snapshots')), icon('trash', 20))));
    },
  };
}

// ---- Analytics ----------------------------------------------------------------
// Who visits a tub's web addresses (src/modules/analytics/): live, over a range,
// its most popular pages, where people come from, and the events the app
// counts itself. Each tub says in its own Settings whether it is counted, and by whom.

const AN_RANGES = /** @type {const} */ ([['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days']]);


const anInt = (/** @type {number} */ n) => n.toLocaleString();
/** Whole visitors and pageviews read better short: 12.4k. @param {number} n */
const anShort = (n) => (n >= 10_000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k` : anInt(n));
const regionNames = (() => {
  try {
    return new Intl.DisplayNames(undefined, { type: 'region' });
  } catch {
    return undefined;
  }
})();
/** @param {string} code two letters, or Unknown */
const countryName = (code) => (/^[A-Z]{2}$/.test(code) ? regionNames?.of(code) ?? code : code);
/** @param {string} code */
const flag = (code) => (/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');

/** Up or down on the period before, as a small tag; nothing when there was nothing before. @param {number} now @param {number} before */
function anChange(now, before) {
  if (!before) return null;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return h('span', { class: 'an-change' }, 'same as before');
  return h('span', { class: 'an-change', dataset: { tone: pct > 0 ? 'up' : 'down' } }, `${pct > 0 ? '↑' : '↓'} ${Math.abs(pct)}%`);
}

/**
 * Who visits, from either kind of count: people on it now, visitors over the
 * range and the one before it, and a point for each hour or day. Nothing when
 * nobody counts.
 * @param {AnalyticsReport | null | undefined} r
 */
function visitorsOf(r) {
  if (!r || r.off) return null;
  const tr = r.basis === 'traffic' ? r.traffic : null;
  if (tr) return { live: tr.live.visitors, total: tr.totals.visitors, before: tr.previous.visitors, series: tr.series };
  return r.source ? { live: r.live?.visitors ?? 0, total: r.totals.visitors, before: r.previous.visitors, series: r.series } : null;
}

/** The two numbers most people come for, larger than anything beside them. @param {{ live: number, total: number, before: number }} v @param {string} [since] what the visitors are counted over @param {string} [sub] under the live ones */
function visitorHeads(v, since, sub = 'last 5 minutes') {
  return [
    h('div', { class: 'an-fig an-big an-live', dataset: { on: v.live ? 'yes' : '' } }, h('span', { class: 'an-fig-label' }, h('span', { class: 'an-pulse' }), 'Live visitors'), h('b', {}, anShort(v.live)), h('span', { class: 'an-fig-sub' }, sub)),
    h('div', { class: 'an-fig an-big' }, h('span', { class: 'an-fig-label' }, 'Unique visitors'), h('b', {}, anShort(v.total)), h('span', { class: 'an-fig-sub' }, anChange(v.total, v.before), since)),
  ];
}

/** The Overview's first card: who is on it now, and who came this week. @param {string} name @param {string} href */
function visitorsCard(name, href) {
  const dots = new Dots(1, 1);
  const chart = h('div', { class: 'vis-dots' }, dots.canvas);
  const columns = h('div', { class: 'vis-days' });
  const heads = h('div', { class: 'an-figures vis-heads' }, visitorHeads({ live: 0, total: 0, before: 0 }, 'last 7 days'));
  const el = h('section', { class: 'glance-card glance-visits', hidden: true, 'aria-label': 'Visitors' }, heads,
    h('div', { class: 'vis-week' }, chart, columns), h('a', { class: 'glance-more', href }, 'Usage', icon('chevron', 15)));
  /** @type {number[]} */
  let data = [];
  const draw = () => {
    const { clientWidth: wide, clientHeight: tall } = chart;
    if (!wide || !tall) return;
    dots.resize(wide, tall);
    const top = Math.max(1, ...data);
    if (data.length) dotDays(dots, data.map((v) => v / top), tints(getComputedStyle(chart).color));
    dots.show();
  };
  new ResizeObserver(draw).observe(chart);
  let drawn = '';
  return {
    el,
    async load() {
      /** @type {AnalyticsReport | null} */
      const r = featureRuns('analytics') ? await api('GET', `/v1/tubs/${encodeURIComponent(name)}/analytics?range=7d&tz=${-new Date().getTimezoneOffset()}`).catch(() => null) : null;
      const v = visitorsOf(r);
      el.hidden = !v;
      const key = JSON.stringify(v);
      if (!v || key === drawn) return;
      drawn = key;
      renew(heads, ...visitorHeads(v, 'last 7 days'));
      data = v.series.map((s) => s.visitors);
      renew(columns, ...v.series.map((s, i) => {
        const day = new Date(s.t), today = i === v.series.length - 1;
        const said = `${today ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'long' })}: ${anInt(s.visitors)} visitor${s.visitors === 1 ? '' : 's'}`;
        return h('span', { 'data-tip': said }, h('i', {}, anShort(s.visitors)), h('small', {}, today ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'short' })));
      }));
      draw();
    },
  };
}

/**
 * Visitors and pageviews over the range: a bar for each hour or day.
 * @param {AnalyticsReport} r
 */
function anChart(r) {
  return anColumns(r.range, r.series.map((s) => ({ t: s.t, back: s.pageviews, front: s.visitors })), { back: 'Pageviews', front: 'Visitors' });
}

/**
 * Two figures over the range, a column for each hour or day: the larger one
 * (pageviews, requests) behind, the smaller (visitors, errors) in front.
 * @param {string} range @param {{ t: string, back: number, front: number }[]} points
 * @param {{ back: string, front: string, tone?: 'warn' }} names
 */
function anColumns(range, points, names) {
  const series = points.map((p) => ({ t: p.t, pageviews: p.back, visitors: p.front }));
  const lower = (/** @type {string} */ w) => w.toLowerCase();
  const top = Math.max(1, ...series.map((s) => s.pageviews));
  const hourly = range === '24h';
  const label = (/** @type {string} */ t) => {
    const d = new Date(t);
    return hourly ? d.toLocaleTimeString(undefined, { hour: 'numeric' }) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };
  const W = series.length * 10;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} 100`, preserveAspectRatio: 'none', class: 'an-chart-svg', 'aria-hidden': 'true' });
  for (const f of [0.25, 0.5, 0.75]) svg.append(svgEl('line', { x1: '0', x2: String(W), y1: String(100 - f * 100), y2: String(100 - f * 100), class: 'an-gridline', 'vector-effect': 'non-scaling-stroke' }));
  series.forEach((s, i) => {
    const g = svgEl('g', { class: 'an-col' });
    const tip = svgEl('title');
    tip.textContent = `${hourly ? new Date(s.t).toLocaleString(undefined, { weekday: 'short', hour: 'numeric' }) : new Date(s.t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}: ${anInt(s.visitors)} ${lower(names.front)}, ${anInt(s.pageviews)} ${lower(names.back)}`;
    const vh = (s.pageviews / top) * 100;
    const uh = (s.visitors / top) * 100;
    g.append(
      tip,
      svgEl('rect', { x: String(i * 10), y: '0', width: '10', height: '100', class: 'an-hit' }),
      svgEl('rect', { x: String(i * 10 + 1.5), y: String(100 - vh), width: '7', height: String(vh), class: 'an-bar-views' }),
      svgEl('rect', { x: String(i * 10 + 1.5), y: String(100 - uh), width: '7', height: String(uh), class: 'an-bar-visitors' }),
    );
    svg.append(g);
  });
  const mid = series[Math.floor(series.length / 2)];
  const first = series[0];
  const last = series.at(-1);
  const busiest = series.reduce((a, b) => (b.pageviews > a.pageviews ? b : a), series[0] ?? { t: '', visitors: 0, pageviews: 0 });
  const sum = (/** @type {'visitors' | 'pageviews'} */ k) => series.reduce((n, s) => n + s[k], 0);
  return h(
    'figure',
    { class: 'an-chart', dataset: { tone: names.tone ?? '' }, role: 'img', 'aria-label': `${names.front} and ${lower(names.back)} over ${AN_RANGES.find(([k]) => k === range)?.[1] ?? range}: ${anInt(sum('pageviews'))} ${lower(names.back)}, ${anInt(sum('visitors'))} ${lower(names.front)}; the busiest ${hourly ? 'hour' : 'day'} had ${anInt(busiest.pageviews)} ${lower(names.back)}.` },
    h('div', { class: 'an-chart-key' }, h('span', { class: 'an-key an-key-visitors' }, names.front), h('span', { class: 'an-key an-key-views' }, names.back), h('span', { class: 'an-chart-top' }, `${anShort(top)} at most`)),
    h('div', { class: 'an-chart-box' }, svg),
    h('div', { class: 'an-chart-axis' }, h('span', {}, first ? label(first.t) : ''), h('span', {}, mid ? label(mid.t) : ''), h('span', {}, last ? (hourly ? 'Now' : 'Today') : '')),
  );
}

/**
 * A ranked list with a bar behind each row, widest for the most.
 * @param {string} ic @param {string} title @param {{ label: string | Node, value: number, sub?: string, title?: string }[]} rows @param {string} empty
 */
function anBars(ic, title, rows, empty) {
  const most = Math.max(1, ...rows.map((r) => r.value));
  return h(
    'section',
    { class: 'an-card' },
    h('h3', {}, icon(ic, 16), title),
    rows.length
      ? h(
          'ol',
          { class: 'an-bars' },
          ...rows.map((r) => h('li', { style: `--frac: ${(r.value / most).toFixed(3)}`, title: r.title }, h('span', { class: 'an-bar-label' }, r.label), r.sub ? h('span', { class: 'an-bar-sub' }, r.sub) : null, h('b', {}, anInt(r.value)))),
        )
      : h('p', { class: 'muted small' }, empty),
  );
}

/** The visitors' countries: a globe or a map, whichever was last chosen, and the list beside it. */
function countriesCard() {
  const KEY = 'tubd.countries';
  const tip = h('span', { class: 'an-spot', hidden: true });
  const list = h('ol', { class: 'an-bars' });
  /** @type {{ country: string, visitors: number }[]} */
  let rows = [];
  const label = (/** @type {string} */ code) => h('span', {}, flag(code) ? h('span', { class: 'an-flag', 'aria-hidden': 'true' }, flag(code)) : null, countryName(code));
  const world = worldPicture((code, x, y) => {
    for (const li of list.children) li.toggleAttribute('data-lit', !!code && /** @type {HTMLElement} */ (li).dataset.code === code);
    tip.hidden = !code || code === 'ZZ';
    if (tip.hidden) return;
    const n = rows.find((r) => r.country === code)?.visitors;
    tip.replaceChildren(label(code), ...(n ? [h('b', {}, anInt(n))] : []));
    tip.style.translate = `${x < 90 ? 0 : x > world.el.clientWidth - 90 ? -100 : -50}% ${y < 44 ? '18px' : 'calc(-100% - 12px)'}`;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  });
  world.el.append(tip);
  let shape = 'globe';
  try { shape = localStorage.getItem(KEY) === 'map' ? 'map' : 'globe'; } catch { /* the globe */ }
  world.flat(shape === 'map');
  const pick = h('div', { class: 'seg seg-small', role: 'radiogroup', 'aria-label': 'Countries' },
    ...[['globe', 'Globe'], ['map', 'Map']].map(([v, words]) => h('label', { class: 'seg-opt' }, h('input', { type: 'radio', name: 'an-world', value: v, checked: v === shape, onchange: () => {
      world.flat(v === 'map');
      try { localStorage.setItem(KEY, String(v)); } catch { /* until the page closes */ }
    } }), h('span', {}, words))));
  const el = h('section', { class: 'an-card an-world' }, h('div', { class: 'an-world-head' }, h('h3', {}, icon('globe', 16), 'Countries'), pick), world.el, list);
  return {
    el,
    /** @param {{ country: string, visitors: number }[]} next */
    show(next) {
      rows = next;
      const most = Math.max(1, ...rows.map((r) => r.visitors));
      list.replaceChildren(...(rows.length ? rows.map((r) => h('li', { style: `--frac: ${(r.visitors / most).toFixed(3)}`, dataset: { code: r.country }, onpointerenter: () => world.pick(r.country), onpointerleave: () => world.pick('') }, h('span', { class: 'an-bar-label' }, label(r.country)), h('b', {}, anInt(r.visitors)))) : [h('li', { class: 'muted' }, 'No countries yet.')]));
      world.show(rows);
      return el;
    },
  };
}

/** A response time: ms under a second, else seconds. @param {number | null} n */
const anMs = (n) => (n == null ? '—' : n < 1000 ? `${anInt(Math.round(n))} ms` : `${(n / 1000).toFixed(1)} s`);

/**
 * What only the requests show, on any tub: how many, the data they moved,
 * failures, response times, paths, status codes, bots and AI agents.
 * @param {string} range @param {TrafficReport} tr
 */
function anTraffic(range, tr) {
  const t = tr.totals;
  const words = AN_RANGES.find(([k]) => k === range)?.[1] ?? range;
  if (!t.requests) {
    return h('section', { class: 'an-traffic' }, h('h3', { class: 'an-traffic-head' }, icon('route', 16), 'Requests'), h('p', { class: 'muted small' }, `No requests in the last ${words}.`));
  }
  const err = t.errorRate ?? 0;
  return h(
    'section',
    { class: 'an-traffic' },
    h('h3', { class: 'an-traffic-head' }, icon('route', 16), 'Requests', h('span', { class: 'muted small' }, 'Includes pages, files, API calls and bots')),
    h(
      'div',
      { class: 'an-figures' },
      h('div', { class: 'an-fig' }, h('span', { class: 'an-fig-label' }, 'Requests'), h('b', {}, anShort(t.requests)), anChange(t.requests, tr.previous.requests) ?? h('span', { class: 'an-fig-sub' }, `${anInt(t.bots)} from bots`)),
      h('div', { class: 'an-fig' }, h('span', { class: 'an-fig-label' }, 'Data sent'), h('b', {}, bytes(t.bytesOut)), h('span', { class: 'an-fig-sub' }, `${bytes(t.bytesIn)} received`)),
      h('div', { class: 'an-fig', dataset: { tone: err >= 1 ? 'warn' : '' } }, h('span', { class: 'an-fig-label' }, 'Server errors'), h('b', {}, `${err.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`), h('span', { class: 'an-fig-sub' }, `${anInt(t.s5xx)} failed, ${anInt(t.s4xx)} not found or refused`)),
      h('div', { class: 'an-fig' }, h('span', { class: 'an-fig-label' }, 'Response time'), h('b', {}, anMs(t.p50)), h('span', { class: 'an-fig-sub' }, `${anMs(t.p95)} for the slowest 5%, ${anMs(t.p99)} for 1%`)),
    ),
    anColumns(range, tr.series.map((p) => ({ t: p.t, back: p.requests, front: p.errors })), { back: 'Requests', front: 'Server errors', tone: 'warn' }),
    h(
      'div',
      { class: 'an-grid' },
      h('div', { class: 'an-wide' }, anBars('file', 'Busiest paths', tr.paths.map((p) => ({ label: h('code', {}, p.path), value: p.requests, sub: `${anMs(p.avgMs)} on average${p.errors ? `, ${anInt(p.errors)} failed` : ''}`, title: `${p.path}: ${anInt(p.requests)} requests, ${bytes(p.bytesOut)} sent` })), 'No requests in this range.')),
      anBars('alert', 'Status codes', tr.statuses.map((x) => ({ label: h('code', {}, x.status), value: x.requests })), 'No requests in this range.'),
      anBars('bot', 'Bots and AI agents', tr.bots.map((b) => ({ label: h('span', {}, b.name, b.ai ? h('span', { class: 'an-ai' }, 'AI') : null), value: b.requests })), 'No bots came by.'),
    ),
  );
}

/**
 * Who visits the tub (`el`, a card of Usage), and whether visits are counted
 * (`counting`, a card of its Settings). One report draws both.
 * @param {string} name
 */
function analyticsPanel(name) {
  const f = fold('eye', 'Visitors', false);
  const counting = fold('eye', 'Visitors', false);
  const at = `#/tub/${encodeURIComponent(name)}/`;
  const base = `/v1/tubs/${encodeURIComponent(name)}/analytics`;
  /** @type {string} */
  let range = '7d';
  let loadedAt = 0;
  let loading = false;
  const tz = -new Date().getTimezoneOffset();
  const body = h('div', { class: 'an-body' }, skelRows(4));
  f.body.append(body);

  const rangeSeg = h(
    'div',
    { class: 'seg seg-small an-range', role: 'radiogroup', 'aria-label': 'Range' },
    ...AN_RANGES.map(([v, label]) =>
      h('label', { class: 'seg-opt' }, h('input', { type: 'radio', name: `an-range-${name}`, value: v, checked: v === range, onchange: () => ((range = v), void load()) }), h('span', {}, label)),
    ),
  );

  /** @type {ReturnType<typeof countriesCard> | undefined} */
  let world;
  /** Kept between readings, so the globe stays as it was turned. @param {{ country: string, visitors: number }[]} rows */
  const showWorld = (rows) => (world?.el.isConnected ? world : (world = countriesCard())).show(rows);

  /** @param {boolean} off */
  const setOff = async (off) => {
    try {
      await api('PUT', base, { off });
      toast(off ? `Visits to ${name} are not counted now` : `Counting visits to ${name}`);
    } catch {
      // the toast says why
    }
    await load();
  };

  /** Nobody is counted for any tub. @param {NonNullable<Awaited<ReturnType<typeof stoppedFeature>>>} feature */
  const drawStoppedVisits = (feature) => {
    const why = offWords(feature);
    f.status(feature.failed ? 'Failed' : 'Off', feature.failed ? 'bad' : 'off');
    counting.body.replaceChildren(identityCard(null, 'Count visits', why, startFeature(feature, load)));
    swap(body, besidePicture('periscope', false, h('strong', {}, why), h('p', { class: 'muted' }, feature.about ?? ''), h('div', {}, startFeature(feature, load))));
  };

  /** @param {AnalyticsReport} r */
  const draw = (r) => {
    const off = r.off || (r.mode === 'off' && !r.trafficOn);
    const what = off ? '' : r.mode === 'off' ? 'All requests' : r.trafficOn ? 'Pageviews and all requests' : 'Pageviews';
    const sw = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !off, 'aria-label': `Count visits to ${name}` }));
    sw.addEventListener('change', () => {
      sw.disabled = true;
      void setOff(!sw.checked);
    });
    counting.body.replaceChildren(identityCard(null, 'Count visits', what, sw));
    const head = !off ? h('div', { class: 'an-head' }, rangeSeg) : null;
    if (off) {
      f.status('Off for this tub', 'off');
      return swap(body, head, besidePicture('periscope', false, h('strong', {}, `Visits to ${name} aren’t counted`), h('p', { class: 'muted' }, h('a', { href: at + 'visits' }, 'Turn on counting in Settings'))));
    }
    if (r.basis === 'traffic' && r.traffic) return drawTraffic(r, r.traffic, head);

    const t = r.totals;
    const live = r.live?.visitors ?? 0;
    f.status(live ? `${anInt(live)} on it now` : `${anShort(t.visitors)} visitors in ${AN_RANGES.find(([k]) => k === r.range)?.[1]}`, live ? 'ok' : t.visitors ? 'ok' : 'off');
    const none = !t.pageviews && !t.events && !live;
    const figures = h(
      'div',
      { class: 'an-figures an-led' },
      visitorHeads({ live, total: t.visitors, before: r.previous.visitors }),
      h('div', { class: 'an-fig' }, h('span', { class: 'an-fig-label' }, 'Pageviews'), h('b', {}, anShort(t.pageviews)), anChange(t.pageviews, r.previous.pageviews) ?? h('span', { class: 'an-fig-sub' }, ' ')),
      h('div', { class: 'an-fig' }, h('span', { class: 'an-fig-label' }, 'Pages per visitor'), h('b', {}, t.viewsPerVisitor == null ? '—' : t.viewsPerVisitor.toLocaleString(undefined, { maximumFractionDigits: 1 })), h('span', { class: 'an-fig-sub' }, `${anInt(t.events)} custom event${t.events === 1 ? '' : 's'}`)),
    );
    if (none) {
      return swap(
        body,
        head,
        figures,
        besidePicture('periscope', true, h('strong', {}, `No visits counted in the last ${AN_RANGES.find(([k]) => k === r.range)?.[1]}`), r.hostnames.length ? h('p', { class: 'muted' }, 'Visits to ', ...r.hostnames.flatMap((x, i) => [i ? ', ' : '', out(`https://${x}`, {}, x)]), ' are counted here.') : h('p', { class: 'muted' }, `${name} has no web address yet, and only visits to one are counted.`)),
      );
    }
    const pages = r.pages.map((p) => ({ label: h('code', {}, p.path), value: p.pageviews, sub: `${anShort(p.visitors)} visitor${p.visitors === 1 ? '' : 's'}`, title: `${p.path}: ${anInt(p.pageviews)} pageviews by ${anInt(p.visitors)} visitors` }));
    const livePages = (r.live?.pages ?? []).map((p) => ({ label: h('code', {}, p.path), value: p.visitors }));
    const kinds = r.devices.map((d) => ({ label: `${d.name[0]?.toUpperCase() ?? ''}${d.name.slice(1)}`, value: d.visitors }));
    const events = r.events.length
      ? h(
          'section',
          { class: 'an-card an-events' },
          h('h3', {}, icon('sparkle', 16), 'Events the app counts'),
          h(
            'ul',
            { class: 'an-event-list' },
            ...r.events.map((e) =>
              h(
                'li',
                {},
                h('div', { class: 'an-event-head' }, h('code', {}, e.name), h('span', { class: 'muted small' }, `${anInt(e.visitors)} visitor${e.visitors === 1 ? '' : 's'}`), h('b', {}, anInt(e.count))),
                e.props.length
                  ? h('dl', { class: 'an-props' }, ...e.props.flatMap((p) => [h('dt', {}, p.key), h('dd', {}, ...p.values.map((v) => h('span', { class: 'an-prop' }, v.value, h('i', {}, anInt(v.count)))))]))
                  : null,
              ),
            ),
          ),
        )
      : h('section', { class: 'an-card an-events' }, h('h3', {}, icon('sparkle', 16), 'Events the app counts'), h('p', { class: 'muted small' }, `${name} hasn’t counted any events of its own in this range.`));
    swap(
      body,
      head,
      figures,
      anChart(r),
      showWorld(r.countries),
      h(
        'div',
        { class: 'an-grid' },
        h('div', { class: 'an-wide' }, anBars('file', 'Most popular pages', pages, 'No pageviews in this range.')),
        livePages.length ? anBars('eye', 'On it now', livePages, '') : null,
        anBars('route', 'Where they come from', r.referrers.map((x) => ({ label: x.source === 'Direct' ? 'Direct or unknown' : x.source, value: x.visitors })), 'Nobody followed a link here.'),
        anBars('layers', 'Devices', kinds, 'No devices yet.'),
        anBars('compass', 'Browsers', r.browsers.map((x) => ({ label: x.name, value: x.visitors })), 'No browsers yet.'),
        anBars('cpu', 'Systems', r.systems.map((x) => ({ label: x.name, value: x.visitors })), 'No systems yet.'),
        h('div', { class: 'an-wide' }, events),
      ),
      r.traffic ? anTraffic(r.range, r.traffic) : null,
      h('details', { class: 'an-howto' }, h('summary', {}, icon('info', 15), 'How pages are counted'), h('p', { class: 'muted small' }, 'Visitors stay anonymous: no cookies, and nothing is kept on their device. Someone counts as live while a page of theirs is open, for up to five minutes after it last checked in.'), r.traffic ? h('p', { class: 'muted small' }, 'Requests include files, API calls, errors and bots.') : null),
    );
  };

  /**
   * A tub whose pages don't carry the tag: its visitors, pages and where
   * they come from, all from the requests tubd's Caddy passed to it.
   * @param {AnalyticsReport} r @param {TrafficReport} tr @param {Node | null} head
   */
  const drawTraffic = (r, tr, head) => {
    const t = tr.totals;
    const words = AN_RANGES.find(([k]) => k === r.range)?.[1] ?? r.range;
    const live = tr.live.visitors;
    f.status(live ? `${anInt(live)} on it now` : `${anShort(t.visitors)} visitors in ${words}`, live || t.visitors ? 'ok' : 'off');
    const figures = h(
      'div',
      { class: 'an-figures an-led' },
      visitorHeads({ live, total: t.visitors, before: tr.previous.visitors }, undefined, `${anInt(tr.live.requests)} request${tr.live.requests === 1 ? '' : 's'} in 5 minutes`),
      h('div', { class: 'an-fig' }, h('span', { class: 'an-fig-label' }, 'Pages served'), h('b', {}, anShort(t.views)), anChange(t.views, tr.previous.views) ?? h('span', { class: 'an-fig-sub' }, ' ')),
      h('div', { class: 'an-fig' }, h('span', { class: 'an-fig-label' }, 'Requests'), h('b', {}, anShort(t.requests)), anChange(t.requests, tr.previous.requests) ?? h('span', { class: 'an-fig-sub' }, `${bytes(t.bytesOut)} sent`)),
    );
    const how = h(
      'details',
      { class: 'an-howto' },
      h('summary', {}, icon('info', 15), 'How visits are counted'),
      h('p', { class: 'muted small' }, 'Visitors are counted once a day per browser. No personal addresses are stored. Country data is available for Cloudflare tunnels.'),
    );
    if (!t.requests) {
      return swap(
        body,
        head,
        figures,
        besidePicture('periscope', true, h('strong', {}, `No visits counted in the last ${words}`), r.hostnames.length ? h('p', { class: 'muted' }, 'Requests to ', ...r.hostnames.flatMap((x, i) => [i ? ', ' : '', out(`https://${x}`, {}, x)]), ' are counted here.') : h('p', { class: 'muted' }, `${name} has no web address yet, and only requests to one are counted.`)),
        how,
      );
    }
    const kinds = tr.devices.map((d) => ({ label: `${d.name[0]?.toUpperCase() ?? ''}${d.name.slice(1)}`, value: d.visitors }));
    swap(
      body,
      head,
      figures,
      anColumns(r.range, tr.series.map((p) => ({ t: p.t, back: p.views, front: p.visitors })), { back: 'Pages served', front: 'Visitors' }),
      showWorld(tr.countries),
      h(
        'div',
        { class: 'an-grid' },
        h('div', { class: 'an-wide' }, anBars('file', 'Most popular pages', tr.pages.map((p) => ({ label: h('code', {}, p.path), value: p.pageviews })), 'No pages served to people in this range: its requests are files, API calls or bots.')),
        anBars('route', 'Where they come from', tr.referrers.map((x) => ({ label: x.source === 'Direct' ? 'Direct or unknown' : x.source, value: x.visitors })), 'Nobody followed a link here.'),
        anBars('layers', 'Devices', kinds, 'No devices yet.'),
        anBars('compass', 'Browsers', tr.browsers.map((x) => ({ label: x.name, value: x.visitors })), 'No browsers yet.'),
      ),
      anTraffic(r.range, tr),
      how,
    );
  };

  const load = async () => {
    if (loading) return;
    loading = true;
    loadedAt = Date.now();
    body.setAttribute('aria-busy', 'true');
    try {
      const stopped = await stoppedFeature('analytics');
      if (stopped) return drawStoppedVisits(stopped);
      // The request-only response can omit the range.
      const requested = range;
      /** @type {AnalyticsReport} */
      const r = await api('GET', `${base}?range=${requested}&tz=${tz}`);
      if (r) r.range ??= requested;
      if (r) draw(r);
    } catch (err) {
      f.status('Can’t read', 'off');
      counting.body.replaceChildren(errorBox(err));
      swap(body, errorBox(err));
    } finally {
      loading = false;
      body.removeAttribute('aria-busy');
    }
  };
  counting.body.append(skelRows(1));
  for (const card of [f.el, counting.el]) {
    card.addEventListener('toggle', () => {
      if (card.open && Date.now() - loadedAt > 5_000) void load();
    });
    followFeature('analytics', card, () => { if (card.open) void load(); });
  }
  return {
    el: f.el,
    counting: counting.el,
    update() {
      if (f.el.open && Date.now() - loadedAt > 30_000) void load();
    },
  };
}

/**
 * Takes a tub's own Clerk application into the owner's Clerk account. The
 * claim link is fetched on click (it is as good as the app's keys).
 * @param {string} name @param {() => Promise<void>} refresh
 */
function claimButton(name, refresh) {
  let opened = false;
  const btn = h(
    'button',
    {
      class: 'btn btn-small claim',
      type: 'button',
      onclick: async () => {
        // Opened now, while the click still counts, so no popup blocker stops it.
        const win = opened ? null : window.open('about:blank', '_blank');
        btn.disabled = true;
        try {
          const r = await api('POST', `/v1/tubs/${encodeURIComponent(name)}/clerk-claim`);
          if (r.claimed) {
            win?.close();
            toast(`${name}'s Clerk application is in your Clerk account`);
            await refresh();
            return;
          }
          if (win) {
            win.opener = null;
            win.location.href = r.claimUrl;
            opened = true;
            btn.textContent = 'Claimed it? Check';
          } else {
            toast('Not claimed yet. Finish in the Clerk tab, then check again.', 'bad');
          }
        } catch (err) {
          win?.close();
          toast(err instanceof Error ? err.message : String(err), 'bad');
        } finally {
          btn.disabled = false;
        }
      },
    },
    'Claim in Clerk',
  );
  return btn;
}

/**
 * One line of a drawing: moving while something goes along it, dotted when nothing does.
 * @param {string} d @param {string} side @param {'live' | 'off'} state @param {number[]} end where its plug is, or 0 for none @param {string} [tint]
 */
function netLine(d, side, state, end, tint) {
  const g = /** @type {SVGGElement} */ (svgEl('g', { class: `net-line ${side} ${state}` }));
  if (tint) g.style.setProperty('--line-c', tint);
  g.append(svgEl('path', { d }));
  if (state === 'live') g.append(svgEl('path', { d, class: 'flow' }));
  if (end[0]) g.append(svgEl('rect', { x: String((end[0] ?? 0) - 4), y: String((end[1] ?? 0) - 4), width: '8', height: '8', rx: '2' }));
  return g;
}

/**
 * How the tub is reached, as a drawing: its services in the middle, what is on
 * the home network to the left and what is on the internet to the right, with
 * a line from each address to the service that answers it. A live line is lit
 * and moves; a paused one is dots; a service with no line is only for the
 * others in its tub. On a phone the internet is above and the home below.
 * @param {string} name @param {ReturnType<typeof meshLink>} mesh
 */
function servicesPanel(name, mesh) {
  const f = fold('globe', 'Addresses');
  f.el.classList.add('fold-wide', 'net-fold');
  const note = h('div', { class: 'net-note' });
  const lines = svgEl('svg', { class: 'net-lines', 'aria-hidden': 'true' });
  const home = h('div', { class: 'net-col net-home' }), middle = h('div', { class: 'net-col net-tub' }), web = h('div', { class: 'net-col net-web' });
  const map = h('div', { class: 'net-map' }, web, middle, home);
  map.prepend(lines);
  f.body.append(note, map);
  const addrPath = `/v1/tubs/${encodeURIComponent(name)}/addresses`;
  const extPath = `/v1/tubs/${encodeURIComponent(name)}/external`;
  let drawn = '';
  /** @type {{ tub: Tub, tunnel: Tunnel | undefined, refresh: () => Promise<void> } | undefined} */
  let last;
  /** Each line: from a place outside to a service. @type {{ from: HTMLElement, to: HTMLElement, side: 'web' | 'home' | 'peer', state: 'live' | 'off', color?: string }[]} */
  let links = [];

  /** @param {() => Promise<unknown>} act */
  const run = async (act) => {
    try {
      await act();
    } catch {
      // the toast says why
    }
    await last?.refresh().catch(() => undefined);
  };
  /** A long address breaks after a dot. @param {string} text */
  const broken = (text) => text.split(/(?<=\.)/).flatMap((part, i) => (i ? [h('wbr'), part] : [part]));

  /**
   * One place outside the tub.
   * @param {{ ic: string | Node, title: string, href?: string, onclick?: () => void, sub?: string | Node | null, cls?: string, acts?: (Node | null)[], color?: string, label?: string }} o
   */
  const node = (o) => {
    const words = broken(o.title);
    const el = h('div', { class: `net-node ${o.cls ?? ''}` },
      h('span', { class: 'net-ic' }, typeof o.ic === 'string' ? icon(o.ic, 18) : o.ic),
      h('span', { class: 'net-copy' },
        o.href ? out(o.href, { class: 'net-name' }, words) : o.onclick ? h('button', { type: 'button', class: 'net-name', 'aria-label': o.label, onclick: o.onclick }, words) : h('span', { class: 'net-name' }, words),
        o.sub ? h('small', {}, o.sub) : null),
      o.acts?.length ? h('span', { class: 'net-acts' }, o.acts) : null);
    if (o.color) el.style.setProperty('--line-c', o.color);
    return el;
  };
  /** @param {string} title @param {string} sub @param {() => void} onclick @param {boolean} [disabled] */
  const empty = (title, sub, onclick, disabled = false) => h('button', { type: 'button', class: 'net-node net-empty', disabled, onclick },
    h('span', { class: 'net-ic' }, icon('plus', 18)), h('span', { class: 'net-copy' }, h('span', { class: 'net-name' }, title), sub ? h('small', {}, sub) : null));

  /** @param {Tub} tub @param {Tunnel | undefined} tunnel @param {() => Promise<void>} refresh */
  function update(tub, tunnel, refresh) {
    last = { tub, tunnel, refresh };
    mesh.update(tub, refresh);
    draw();
  }

  function draw() {
    if (!last) return;
    const { tub, tunnel } = last;
    const busy = !!tub.activity;
    const publics = tub.publics ?? (tub.port ? [{ service: ownServices(tub)[0]?.service ?? tub.name, port: 0, hostPort: tub.port, url: tub.url, addresses: tub.domain ? [tub.domain] : [] }] : []);
    const live = tunnel?.enabled ? tunnel : undefined;
    const paused = tub.paused ?? [];
    const net = mesh.view();
    const key = JSON.stringify([tub.services, publics, paused, tub.external, tub.leaderUrl, tub.icon, tub.iconUrl, tub.color, busy, live?.domain, live?.sharedProxy?.domain, net]);
    // A menu stays open while the page keeps itself up to date.
    if (key === drawn || (drawn && map.querySelector('.menu.open'))) return;
    drawn = key;
    links = [];
    const hosts = publics.flatMap((p) => p.addresses);
    const names = [...new Set([...publics.map((p) => p.service), ...ownServices(tub).map((s) => s.service)])];
    const many = publics.length > 1;
    renew(note, !names.length ? h('p', { class: 'notice' }, icon('pause'), h('span', {}, 'Nothing is running. Start the tub to create its services.')) : null);

    // The tub, a row for each service.
    /** @type {Map<string, HTMLElement>} */
    const rows = new Map();
    for (const svc of names) {
      const pub = publics.find((p) => p.service === svc);
      const st = serviceStatus(tub.services.find((x) => x.service === svc));
      const reached = !!pub || (tub.external ?? []).some((e) => e.service === svc);
      rows.set(svc, h('li', { class: reached ? 'net-svc' : 'net-svc inside', dataset: { tone: st.tone, service: svc } },
        h('i', { class: 'state-dot' }), h('b', {}, svc),
        h('small', {}, st.text ?? (reached ? (pub?.port ? `:${pub.port}` : '') : 'Internal'))));
    }
    const box = h('div', { class: 'net-box' }, h('div', { class: 'net-box-head' }, tubMark(tub), h('strong', {}, name)), names.length ? h('ul', {}, ...rows.values()) : null);
    middle.replaceChildren(box);
    /** @param {string | undefined} svc */
    const port = (svc) => rows.get(svc ?? '') ?? rows.get(publics[0]?.service ?? '') ?? box;
    /** Up, so what reaches it gets an answer. @param {string | undefined} svc */
    const answers = (svc) => !!tub.site || tub.services.some((s) => s.state === 'running' && (!svc || s.service === svc || !names.includes(svc)));

    // The internet.
    /** @type {HTMLElement[]} */
    const outside = [];
    for (const p of publics) {
      for (const host of p.addresses) {
        const off = paused.includes(host), url = `https://${host}`, at = `${addrPath}/${encodeURIComponent(host)}`;
        const el = node({ ic: off ? 'pause' : 'globe', title: host, href: url, cls: off ? 'off' : '', sub: off ? 'Paused' : many ? p.service : null, acts: [
          copyBtn(url, host),
          menu(`More for ${host}`, [
            { icon: off ? 'play' : 'pause', label: off ? 'Resume' : 'Pause', disabled: busy || !live, onclick: () => run(() => api('POST', `${at}/${off ? 'resume' : 'pause'}`)) },
            { icon: 'trash', label: 'Remove', danger: true, disabled: busy || !live, onclick: async () => {
              if (await confirmDialog({ title: ['Remove', host], words: 'The app stops answering at this address. It keeps running.', act: 'Remove', danger: true })) await run(() => api('DELETE', at));
            } },
          ], 'btn-quiet btn-small')] });
        outside.push(el);
        links.push({ from: el, to: port(p.service), side: 'web', state: off || !answers(p.service) ? 'off' : 'live' });
      }
    }
    for (const e of tub.external ?? []) {
      const el = node({ ic: 'route', title: bare(e.url).replace(/\/$/, ''), href: e.url, sub: e.via ? `Through ${e.via}` : 'Through your own proxy', acts: [
        copyBtn(e.url, bare(e.url)),
        menu(`More for ${bare(e.url)}`, [{ icon: 'trash', label: 'Remove', danger: true, disabled: busy, onclick: async () => {
          if (await confirmDialog({ title: ['Remove', bare(e.url)], words: 'Tubs removes the listing. The address still works until you change your proxy settings.', act: 'Remove', danger: true })) await run(() => api('DELETE', `${extPath}?url=${encodeURIComponent(e.url)}`));
        } }], 'btn-quiet btn-small')] });
      outside.push(el);
      links.push({ from: el, to: port(e.service), side: 'web', state: answers(e.service) ? 'live' : 'off' });
    }
    if (tub.leaderUrl && !hosts.some((x) => `https://${x}` === tub.leaderUrl?.replace(/\/$/, ''))) {
      const el = node({ ic: 'globe', title: bare(tub.leaderUrl).replace(/\/$/, ''), href: tub.leaderUrl, sub: 'Through your main instance', acts: [copyBtn(tub.leaderUrl, bare(tub.leaderUrl))] });
      outside.push(el);
      links.push({ from: el, to: port(undefined), side: 'web', state: answers(undefined) ? 'live' : 'off' });
    }
    const offWeb = hosts.length > 0 && hosts.every((x) => paused.includes(x));
    const sw = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !offWeb, disabled: busy, 'aria-label': 'On the web', 'data-tip': offWeb ? 'Resume every web address' : 'Pause every web address' });
    sw.addEventListener('change', () => {
      sw.disabled = true;
      drawn = '';
      void run(() => api('POST', WEB_PATHS[sw.checked ? 'resume' : 'pause'](encodeURIComponent(name))));
    });
    web.replaceChildren(
      h('h4', {}, icon('globe', 16), 'Internet', live && hosts.length ? h('span', { class: 'net-acts' }, sw, hosts.length > 1 ? menu('More for web addresses', [{ icon: 'trash', label: 'Remove every web address', danger: true, disabled: busy, onclick: () => makePrivate(name, refreshNow) }], 'btn-quiet btn-small') : null) : null),
      ...outside,
      names.length ? empty(outside.length ? 'Add an address' : 'No public address listed', outside.length ? '' : 'Add an address', () => addDialog(publics), busy) : h('span'));

    // Home, and the private network with who is on it.
    /** @type {HTMLElement[]} */
    const inside = [];
    for (const p of publics) {
      if (!p.url) continue;
      const el = node({ ic: 'home', title: bare(p.url).replace(/\/$/, ''), href: p.url, sub: many ? p.service : null, acts: [copyBtn(p.url, bare(p.url))] });
      inside.push(el);
      links.push({ from: el, to: port(p.service), side: 'home', state: answers(p.service) ? 'live' : 'off' });
    }
    if (net.shown) {
      const el = node({ ic: 'router', title: net.address ?? 'Private network', onclick: mesh.open, label: `Private network${net.address ? `, ${net.address}` : ''}`, cls: net.on ? 'net-private' : 'net-private off', color: net.color, sub: net.on ? [net.network, net.tone === 'ok' ? '' : net.status].filter(Boolean).join(' · ') : net.status, acts: net.on && net.address ? [copyBtn(net.address, net.address)] : [] });
      inside.push(el);
      if (net.on) links.push({ from: el, to: port(undefined), side: 'home', state: net.tone === 'ok' ? 'live' : 'off', color: net.color });
      /** @type {HTMLElement[]} */
      const peers = [];
      const shown = net.peers.length > 5 ? net.peers.slice(0, 4) : net.peers;
      peers.push(...shown.map((p) => node({ ic: mesh.face(p.id), title: p.title, onclick: () => mesh.connect(p.id), label: `Connection with ${p.title}`, cls: 'net-peer', color: p.color ?? net.color,
        sub: h('span', { class: 'net-ports' }, p.out ? h('span', { title: 'From this tub' }, `→ ${p.out}`) : null, p.incoming ? h('span', { title: 'To this tub' }, `← ${p.incoming}`) : null) })));
      if (shown.length < net.peers.length) peers.push(node({ ic: 'more', title: `${net.peers.length - shown.length} more`, onclick: mesh.open, cls: 'net-peer' }));
      if (net.canConnect) peers.push(h('button', { type: 'button', class: 'net-node net-empty net-peer', onclick: () => mesh.connect() }, h('span', { class: 'net-ic' }, icon('plus', 16)), h('span', { class: 'net-copy' }, h('span', { class: 'net-name' }, 'Connect'))));
      inside.push(...peers);
      for (const p of peers) if (!p.classList.contains('net-empty')) links.push({ from: p, to: el, side: 'peer', state: net.tone === 'ok' ? 'live' : 'off', color: p.style.getPropertyValue('--line-c') });
    }
    home.replaceChildren(h('h4', {}, icon('home', 16), 'Home network'), ...inside, inside.length ? h('span') : h('p', { class: 'muted small' }, 'No address on your network.'));
    const up = outside.length, asleep = paused.length;
    f.status(up ? `${up} on the internet${asleep ? `, ${asleep} paused` : ''}` : publics.length ? 'Home network only' : 'Internal', up ? 'ok' : 'off');
    wire();
  }
  const refreshNow = async () => last?.refresh();

  /** The lines, from where everything stands now. */
  function wire() {
    const all = map.getBoundingClientRect();
    if (!all.width) return;
    lines.setAttribute('viewBox', `0 0 ${all.width} ${all.height}`);
    const box = middle.firstElementChild?.getBoundingClientRect();
    if (!box) return;
    // One under the other on a phone: the lines run down the left edge.
    const stacked = web.getBoundingClientRect().left < box.right - 8;
    /** @type {SVGElement[]} */
    const paths = [];
    for (const l of links) {
      const a = l.from.getBoundingClientRect(), b = l.to.getBoundingClientRect();
      const ay = a.top + a.height / 2 - all.top, by = b.top + b.height / 2 - all.top;
      const left = box.left - all.left, right = box.right - all.left;
      let d = '', end = [0, 0];
      if (l.side === 'peer') {
        const x = b.left - all.left + 20, to = a.left - all.left;
        d = `M${to} ${ay}H${x + 8}Q${x} ${ay} ${x} ${ay - 8}V${b.bottom - all.top}`;
      } else if (stacked) {
        const x = l.side === 'web' ? 7 : 13, from = a.left - all.left, turn = by > ay ? 8 : -8;
        d = `M${from} ${ay}H${x + 8}Q${x} ${ay} ${x} ${ay + turn}V${by - turn}Q${x} ${by} ${x + 8} ${by}H${left}`;
        end = [left, by];
      } else {
        const x = l.side === 'web' ? a.left - all.left : a.right - all.left, to = l.side === 'web' ? right : left, mid = (x + to) / 2;
        d = `M${x} ${ay}C${mid} ${ay} ${mid} ${by} ${to} ${by}`;
        end = [to, by];
      }
      paths.push(netLine(d, l.side, l.state, end, l.color));
    }
    lines.replaceChildren(...paths);
  }
  new ResizeObserver(wire).observe(map);
  // A name that wraps moves its own node, not the drawing's size.
  mesh.onchange = draw;
  f.el.addEventListener('toggle', () => {
    mesh.watch(f.el.open);
    if (f.el.open) requestAnimationFrame(wire);
  });

  /** An address on the web, or one a proxy of the owner's already sends here. @param {NonNullable<Tub['publics']>} publics */
  function addDialog(publics) {
    if (!last) return;
    const { tub, tunnel } = last;
    const live = tunnel?.enabled && publics.length ? tunnel : undefined;
    const names = [...new Set([...publics.map((p) => p.service), ...ownServices(tub).map((s) => s.service)])];
    /** @param {string[]} list */
    const picker = (list) => {
      const pick = h('select', { 'aria-label': 'Service' }, list.map((s) => h('option', { value: s }, s)));
      return { pick, field: list.length > 1 ? h('label', { class: 'field' }, h('span', {}, 'Service'), pick) : null };
    };
    const d = dialog((close) => {
      const body = h('div', { class: 'add-body' });
      const error = h('div');
      /** @param {boolean} own */
      const show = (own) => {
        error.replaceChildren();
        body.replaceChildren(...(own ? proxied() : hosted()));
        /** @type {HTMLElement | null} */ (body.querySelector('input'))?.focus();
      };
      /** @param {(Node | null)[]} fields @param {string} act @param {() => Promise<string>} send @returns {HTMLElement} */
      const form = (fields, act, send) => {
        const go = h('button', { class: 'btn btn-primary', type: 'submit' }, act);
        return h('form', { onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          go.disabled = true;
          go.setAttribute('aria-busy', 'true');
          error.replaceChildren();
          try {
            const said = await send();
            close();
            toast(said);
            await last?.refresh().catch(() => undefined);
          } catch (err) {
            error.replaceChildren(errorBox(err));
            go.disabled = false;
            go.removeAttribute('aria-busy');
          }
        } }, fields, error, h('div', { class: 'actions' }, go));
      };
      const hosted = () => {
        if (!live) return [];
        const { pick, field } = picker(publics.map((p) => p.service));
        const free = publics.find((p) => !p.addresses.length)?.service;
        if (free) pick.value = free;
        /** What it would be called: the tub's name, with the service's when it is not the main one. */
        const suggest = () => (pick.value === publics[0]?.service ? name : `${name}-${pick.value}`);
        const taken = () => !!publics.find((p) => p.service === pick.value)?.addresses.length;
        const label = h('input', { type: 'text', required: true, maxLength: 63, value: taken() ? '' : suggest(), placeholder: suggest(), pattern: '[a-z0-9]([a-z0-9\\-]*[a-z0-9])?', title: 'Lowercase letters, digits and dashes', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Name' });
        pick.addEventListener('change', () => {
          label.value = taken() ? '' : suggest();
          label.placeholder = suggest();
        });
        const domains = [...(live.tunnels?.map((x) => x.domain) ?? []), ...(live.proxies?.map((x) => x.domain) ?? [])];
        if (live.sharedProxy) domains.push(live.sharedProxy.domain);
        if (!domains.length) domains.push(live.domain ?? '');
        const domain = h('select', { 'aria-label': 'Domain' }, domains.map((x) => h('option', { value: x }, x)));
        return [form([field, h('div', { class: 'add-host' }, label, h('span', {}, domains.length > 1 ? '.' : `.${domains[0]}`), domains.length > 1 ? domain : null)], 'Put online', async () => {
          const on = domain.value;
          await api('POST', addrPath, { label: label.value, service: pick.value, ...(domains.length > 1 || live.sharedProxy ? { domain: on } : {}) });
          return `Online at ${live.relay?.connected && on === live.relay.domain ? `${label.value}-${live.relay.name}` : label.value}.${on}`;
        }), h('button', { type: 'button', class: 'linkish', onclick: () => show(true) }, 'Use your own proxy instead')];
      };
      const proxied = () => {
        const { pick, field } = picker(names);
        const url = h('input', { type: 'text', required: true, maxLength: 300, placeholder: 'notes.example.com', autocomplete: 'off', spellcheck: 'false', inputMode: 'url' });
        const list = `via-${name}`;
        const via = h('input', { type: 'text', maxLength: 40, placeholder: 'Nginx Proxy Manager', autocomplete: 'off' });
        via.setAttribute('list', list);
        return [
          h('p', { class: 'muted small' }, live ? 'Enter an address that already reaches this tub through your proxy or tunnel. Tubs only lists it.' : ['Web addresses are off for this instance. ', h('a', { href: '#/settings/public', onclick: close }, 'Turn them on'), ' or list an address that already works through your proxy or tunnel.']),
          form([field, h('label', { class: 'field' }, h('span', {}, 'Address'), url), h('label', { class: 'field' }, h('span', {}, 'Proxy ', h('i', {}, '(optional)')), via),
            h('datalist', { id: list }, ...['Nginx Proxy Manager', 'Nginx', 'Caddy', 'Traefik', 'Port forward', 'Tailscale Funnel', 'Cloudflare Tunnel'].map((v) => h('option', { value: v })))], 'Add', async () => {
            const to = /^https?:\/\//i.test(url.value.trim()) ? url.value.trim() : `https://${url.value.trim()}`;
            await api('POST', extPath, { url: to, via: via.value.trim() || undefined, service: pick.value });
            return `${bare(to)} is listed`;
          }),
          live ? h('button', { type: 'button', class: 'linkish', onclick: () => show(false) }, 'Back') : null,
        ].filter((x) => x !== null);
      };
      body.replaceChildren(...(live ? hosted() : proxied()));
      return [h('h2', {}, 'Add an address'), body];
    });
    d.classList.add('add-address');
  }

  return { el: f.el, update };
}

/** Takes every address of a tub down for good. @param {string} name @param {() => Promise<void>} refresh */
async function makePrivate(name, refresh) {
  if (!(await confirmDialog({ title: ['Remove all addresses of', name], words: 'Web access ends until you add an address. Local access continues.', act: 'Remove', danger: true, icon: 'lock' }))) return;
  try {
    await api('DELETE', `/v1/tubs/${encodeURIComponent(name)}/domain`);
  } catch {
    // the toast says why
  }
  await refresh().catch(() => undefined);
}

/**
 * The tub's files: a tree that opens folder by folder, and beside it the file
 * picked. Config files (YAML, JSON, .env and the like) can be edited and
 * saved; everything else is read-only.
 * @param {string} name
 */
function filesPanel(name) {
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  const tree = h('div', { class: 'tree', role: 'tree', 'aria-label': `Files in ${name}` });
  const view = h('div', { class: 'file-view' });
  const f = fold('folder', 'Files');
  f.el.classList.add('section', 'fold-wide');
  f.body.append(h('div', { class: 'files' }, tree, view));
  /** The row of the open file. @type {HTMLElement | undefined} */
  let current;
  /** Unsaved text in the editor. */
  let dirty = false;

  const idle = () =>
    view.replaceChildren(h('div', { class: 'file-empty' }, icon('file', 22), h('p', {}, 'Pick a file to read it. Config files can be edited here.')));

  /** @param {string} rel @param {HTMLElement} into @param {number} depth */
  async function loadDir(rel, into, depth) {
    into.replaceChildren(h('p', { class: 'tree-note' }, 'Loading'));
    /** @type {{ path: string, entries: { name: string, kind: string, size?: number, editable?: boolean }[], truncated?: boolean }} */
    let listing;
    try {
      listing = await api('GET', `${base}/files?path=${encodeURIComponent(rel)}`);
    } catch (err) {
      into.replaceChildren(h('p', { class: 'tree-note bad' }, err instanceof Error ? err.message : String(err)));
      return;
    }
    if (!listing) return;
    if (!listing.entries.length) return into.replaceChildren(h('p', { class: 'tree-note' }, 'Empty'));
    into.replaceChildren(
      ...listing.entries.map((e) => {
        const child = rel ? `${rel}/${e.name}` : e.name;
        const pad = `padding-left: ${8 + depth * 16}px`;
        if (e.kind === 'dir') {
          const kids = h('div', { role: 'group', hidden: true });
          let loaded = false;
          const row = h(
            'button',
            {
              class: 'tree-row',
              type: 'button',
              role: 'treeitem',
              'aria-expanded': 'false',
              style: pad,
              onclick: () => {
                const open = kids.hidden;
                kids.hidden = !open;
                row.setAttribute('aria-expanded', String(open));
                if (open && !loaded) {
                  loaded = true;
                  void loadDir(child, kids, depth + 1);
                }
              },
            },
            icon('chevron', 14),
            icon('folder', 16),
            h('span', { class: 'tree-name' }, e.name),
          );
          return h('div', {}, row, kids);
        }
        if (e.kind !== 'file') {
          return h('div', { class: 'tree-row inert', style: pad, title: e.kind === 'link' ? 'A link: not followed here' : 'Not a regular file' }, h('span', { class: 'tree-gap' }), icon('external', 15), h('span', { class: 'tree-name' }, e.name));
        }
        const row = h(
          'button',
          { class: 'tree-row', type: 'button', role: 'treeitem', style: pad, onclick: () => openFile(child, row) },
          h('span', { class: 'tree-gap' }),
          icon('file', 16),
          h('span', { class: 'tree-name' }, e.name),
          e.editable ? hint(h('span', { class: 'tree-edit' }, icon('pencil', 13)), 'A config file you can edit here') : null,
          h('span', { class: 'tree-size' }, bytes(e.size ?? 0)),
        );
        return row;
      }),
      ...(listing.truncated ? [h('p', { class: 'tree-note' }, 'More files than are listed here.')] : []),
    );
  }

  /** @param {string} rel @param {HTMLElement} [row] */
  async function openFile(rel, row) {
    if (dirty && !(await confirmDialog({ title: 'Discard changes?', words: 'You’ll lose unsaved edits to this file.', act: 'Discard', danger: true, icon: 'file' }))) return;
    dirty = false;
    f.status('', 'off');
    current?.classList.remove('current');
    current = row;
    row?.classList.add('current');
    view.replaceChildren(h('p', { class: 'loading' }, 'Loading'));
    /** @type {{ path: string, size: number, mtime: string, text?: string, editable: boolean, reason?: string, lasts: 'kept' | 'update' }} */
    let file;
    try {
      file = await api('GET', `${base}/file?path=${encodeURIComponent(rel)}`);
    } catch (err) {
      view.replaceChildren(errorBox(err));
      return;
    }
    if (!file || current !== row) return;
    const title = h('div', { class: 'file-head' }, icon(file.editable ? 'pencil' : 'file', 16), h('span', { class: 'file-path' }, file.path), h('span', { class: 'file-meta' }, `${bytes(file.size)} · ${ago(file.mtime)}`));
    if (file.text === undefined) {
      view.replaceChildren(title, h('p', { class: 'notice' }, icon('info'), h('span', {}, file.reason ?? 'This file is not shown.')));
      return;
    }
    if (!file.editable) {
      view.replaceChildren(title, h('pre', { class: 'logs file-text', tabindex: '0' }, file.text || ' '), h('p', { class: 'hint' }, icon('lock', 14), file.reason ?? 'Read-only.'));
      return;
    }
    const error = h('div');
    const area = h('textarea', { class: 'file-edit', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-label': `Contents of ${file.path}` });
    area.value = file.text;
    const save = btn('check', 'Save', { class: 'btn btn-primary btn-small', disabled: true, hidden:true });
    const revert = btn('refresh', 'Revert', { class: 'btn btn-quiet btn-small', disabled: true, hidden: true });
    const mark = (/** @type {boolean} */ d) => {
      dirty = d;
      save.hidden = save.disabled = !d;
      revert.hidden = revert.disabled = !d;
      // The sidebar says so too, so switching sections doesn't hide it.
      f.status(d ? 'Not saved' : '', d ? 'warn' : 'off');
    };
    area.addEventListener('input', () => mark(area.value !== file.text));
    const doSave = async () => {
      if (save.disabled) return;
      save.disabled = true;
      error.replaceChildren();
      try {
        const saved = await api('PUT', `${base}/file?path=${encodeURIComponent(file.path)}`, { text: area.value, mtime: file.mtime });
        file = saved;
        area.value = saved.text ?? area.value;
        mark(false);
        toast(`Saved ${file.path}. Stop and start the tub to apply it.`);
      } catch (err) {
        error.replaceChildren(errorBox(err));
        save.disabled = false;
      }
    };
    save.addEventListener('click', doSave);
    revert.addEventListener('click', () => {
      area.value = file.text ?? '';
      mark(false);
    });
    area.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void doSave();
      }
    });
    view.replaceChildren(
      title,
      area,
      error,
      h(
        'div',
        { class: 'file-foot' },
        h(
          'p',
          { class: 'hint' },
          icon('info', 14),
          file.lasts === 'kept' ? 'Kept when the tub is updated. Takes effect when the tub restarts.' : 'Takes effect when the tub restarts. The next code update replaces this file, so make the change in the tub\'s code too.',
        ),
        revert,
        save,
      ),
    );
  }

  idle();
  let loaded = false;
  f.el.addEventListener('toggle', () => {
    if (!f.el.open || loaded) return;
    loaded = true;
    void loadDir('', tree, 0);
  });
  unsavedWork.add(() => (dirty && view.isConnected ? `A file in ${poss(name)} Files` : undefined));
  return { el: f.el };
}

/** Logs, folded away until someone wants them. @param {string} name */
function logsPanel(name) {
  const service = h('select', { 'aria-label': 'Service' }, h('option', { value: '' }, 'All services'));
  const tail = h(
    'select',
    { 'aria-label': 'Lines' },
    [100, 200, 1000].map((n) => h('option', { value: String(n), selected: n === 200 }, `Last ${n} lines`)),
  );
  const pre = h('pre', { class: 'logs', tabindex: '0' }, 'Loading logs');
  const load = async () => {
    const q = new URLSearchParams({ tail: tail.value });
    if (service.value) q.set('service', service.value);
    try {
      const text = await api('GET', `/v1/tubs/${encodeURIComponent(name)}/logs?${q}`);
      pre.textContent = typeof text === 'string' && text ? text : 'No log lines.';
      pre.scrollTop = pre.scrollHeight;
    } catch (err) {
      pre.textContent = err instanceof Error ? err.message : String(err);
    }
  };
  service.addEventListener('change', load);
  tail.addEventListener('change', load);
  const f = fold('list', 'Logs');
  f.el.classList.add('section');
  const boot = bootView(name);
  const latest = h('div', { class: 'row' }, service, tail, iconBtn('refresh', 'Refresh', { class: 'btn-small', onclick: load }));
  const kind = h('div', { class: 'seg seg-small', role: 'radiogroup', 'aria-label': 'Show' }, ...[['latest', 'Recent', 'list'], ['boot', 'Since start', 'power']].map(([v, w, ic]) =>
    h('label', { class: 'seg-opt' }, h('input', { type: 'radio', name: `logs-${name}`, value: v, checked: v === 'latest' }), icon(ic ?? '', 15), h('span', {}, w))));
  const show = () => {
    const booting = /** @type {HTMLInputElement | null} */ (kind.querySelector('input:checked'))?.value === 'boot';
    latest.hidden = pre.hidden = booting;
    boot.el.hidden = term.hidden = !booting;
    boot.follow(booting && f.el.open);
    if (!booting && f.el.open) void load();
  };
  kind.addEventListener('change', show);
  /** @type {string[]} */
  let up = [];
  // Tubs Desktop's Terminal page opens /console and works these two: keep their classes.
  const pick = h('select', { 'aria-label': 'Open a terminal in', class: 'term-pick' });
  const openBtn = btn('terminal', 'Open terminal', { class: 'btn btn-small', onclick: () => pick.value && terminalDialog(name, pick.value, up) });
  const term = h('div', { class: 'row console-head' }, pick, openBtn);
  f.body.append(h('div', { class: 'logs-head' }, kind, latest, term), pre, boot.el);
  show();
  f.el.addEventListener('toggle', show);
  /** @type {string[]} */
  let known = [];
  return {
    el: f.el,
    /** One service's lines, the recent ones. @param {string} one */
    of(one) {
      service.value = one;
      /** @type {HTMLInputElement} */ (kind.querySelector('[value=latest]')).checked = true;
      show();
    },
    /** Shows everything since the tub started, and its terminals. */
    sinceStart() {
      const boots = /** @type {HTMLInputElement} */ (kind.querySelector('[value=boot]'));
      if (boots.checked) return;
      boots.checked = true;
      show();
    },
    /** @param {string[]} names @param {string[]} running */
    setServices(names, running) {
      if (pick.dataset.key !== running.join()) {
        up = running;
        pick.dataset.key = up.join();
        const chosen = pick.value;
        pick.replaceChildren(...(up.length ? up.map((n) => h('option', { value: n, selected: n === chosen }, n)) : [h('option', { value: '' }, 'Nothing running')]));
        pick.disabled = openBtn.disabled = !up.length;
      }
      if (names.join() === known.join()) return;
      known = names;
      const current = service.value;
      service.replaceChildren(h('option', { value: '' }, 'All services'), ...names.map((n) => h('option', { value: n, selected: n === current }, n)));
    },
  };
}

// ---- History and snapshots ------------------------------------------------------

/** Who did something, in words and an icon. @param {string | undefined} by */
function byWho(by) {
  if (by === 'agent') return { ic: 'bot', word: 'Agent' };
  if (by === 'owner') return { ic: 'user', word: 'You' };
  if (by === 'github') return { ic: 'github', word: 'GitHub' };
  return { ic: 'clock', word: 'tubd' };
}

/** @param {number} n */
function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  const [of, unit] = n < 1024 ** 4 ? [1024 ** 3, 'GB'] : [1024 ** 4, 'TB'];
  return `${(n / of).toFixed(1).replace(/\.0$/, '')} ${unit}`;
}

/** @param {number} h */
function every(h) {
  if (!h) return 'never on a schedule';
  if (h === 24) return 'every day';
  if (h === 168) return 'every week';
  if (h % 24 === 0) return `every ${h / 24} days`;
  return `every ${h} h`;
}

/**
 * Where a tub's code comes from: a GitHub repository it follows, or an offer to follow one.
 * @param {string} name @param {() => Promise<void>} after
 */
function sourceRow(name, after) {
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  const source = h('div', { class: 'source' });
  followFeature('github', source, () => drawSource());
  let drawnSource = '';
  /** @type {Tub | undefined} */
  let tub;
  const drawSource = () => {
    const src = tub?.source;
    const off = !featureRuns('github');
    const key = JSON.stringify([src, tub?.activity, off]);
    if (key === drawnSource) return;
    drawnSource = key;
    if (!src) {
      source.replaceChildren(
        h(
          'div',
          { class: 'source-card' },
          h('img', { src: '/brands/github.svg', alt: '', width: 22, height: 22 }),
          h('div', { class: 'source-main muted' }, 'Connect to GitHub to deploy on every push'),
          btn('github', 'Connect a repository', { class: 'btn btn-small', disabled: !!tub?.activity, onclick: () => sourceDialog(name, undefined, after) }),
        ),
      );
      return;
    }
    const deploying = tub?.activity === 'deploying' || tub?.activity === 'checking';
    const failed = src.failed && src.failed.sha !== src.sha ? src.failed : undefined;
    const tone = off || src.error || src.pending ? 'warn' : failed ? 'bad' : 'ok';
    const state = off ? [h('span', { class: 'dot' }), 'GitHub is off'] : deploying
      ? [icon('loader', 14), 'Checking GitHub']
      : src.error
        ? [h('span', { class: 'dot' }), src.error]
        : failed
          ? [h('span', { class: 'dot' }), `${failed.sha.slice(0, 7)} did not deploy`]
          : src.pending
            ? [h('span', { class: 'dot' }), `${src.pending.sha.slice(0, 7)} waits for Deploy now`]
          : [h('span', { class: 'dot' }), src.sha ? `Up to date with ${src.sha.slice(0, 7)}` : 'Waiting for the first check'];
    const check = async (/** @type {boolean} */ force) => {
      try {
        const r = await api('POST', `${base}/source/check`, { force });
        toast(r.deployed ? `Deployed ${r.sha.slice(0, 7)}` : 'Already up to date');
      } catch {
        // the toast says why
      }
      await after();
    };
    const turnOn = h('div');
    if (off) void stoppedFeature('github').then((f) => f && turnOn.replaceChildren(startFeature(f, async () => { drawSource(); await after(); })), () => undefined);
    source.replaceChildren(
      h(
        'div',
        { class: 'source-card', dataset: { tone } },
        h('img', { src: '/brands/github.svg', alt: '', width: 22, height: 22 }),
        h(
          'div',
          { class: 'source-main' },
          h(
            'span',
            { class: 'source-name' },
            out(src.htmlUrl, { class: 'source-repo' }, src.repo),
            h('span', { class: 'tag' }, icon('branch', 12), src.branch),
            src.autoDeploy === false ? hint(h('span', { class: 'tag' }, icon('pause', 12), 'By hand'), noteBody('Deploys by hand', 'New commits wait until Deploy now. Change it in Settings › Automation.')) : null,
          ),
          h(
            'span',
            { class: 'source-state', dataset: { tone } },
            ...state,
            off ? '' : hint(
              h('span', { class: 'muted' }, src.webhook ? ' · instant' : ' · every minute'),
              noteBody(
                src.webhook ? 'GitHub tells tubd' : 'tubd asks GitHub',
                src.webhook
                  ? 'GitHub sends each push to the dashboard\'s public address, so it deploys within seconds. tubd also asks every 15 minutes, in case one was missed.'
                  : 'The dashboard has no public address for GitHub to reach, so tubd asks GitHub for new commits every minute. Connect a domain under Web addresses and pushes arrive at once.',
                src.checkedAt ? [['Last asked', ago(src.checkedAt)]] : [],
              ),
            ),
          ),
        ),
        off ? turnOn : btn('refresh', 'Deploy now', { class: 'btn btn-small', disabled: !!tub?.activity, title: 'Ask GitHub now and deploy the newest commit', onclick: () => check(!!failed || !!src.pending) }),
        menu('Repository', [
          { icon: 'external', label: 'Open on GitHub', href: src.htmlUrl },
          { icon: 'refresh', label: 'Deploy the newest commit again', disabled: off || !!tub?.activity, onclick: () => check(true) },
          { icon: 'gear', label: 'Deploy settings', href: `#/tub/${encodeURIComponent(name)}/previews` },
        ]),
      ),
      failed ? h('div', { class: 'form-error source-error' }, h('strong', {}, `${failed.sha.slice(0, 7)} did not deploy. `), failed.error.replace(/\.?$/, '.'), h('span', { class: 'muted' }, ` The tub keeps running ${src.sha ? src.sha.slice(0, 7) : 'its current version'}; the next push is tried again.`)) : '',
    );
  };

  return {
    el: source,
    /** @param {Tub} t */
    update(t) {
      tub = t;
      drawSource();
    },
  };
}

/** The build packs in words, for a folder with no compose file. */
const PACK_WORDS = /** @type {Record<string, [string, string]>} */ ({
  auto: ['Choose for me', 'Checks Dockerfile, wrangler.json, index.html, then Railpack.'],
  dockerfile: ['Its Dockerfile', 'Built with docker build.'],
  site: ['A site', 'workerd serves wrangler.json files and functions without building.'],
  static: ['Plain files', 'Serves files without building.'],
  railpack: ['Railpack', 'Detects build and start commands.'],
});

/**
 * How a tub's repository is built when it has no compose file. Whether pushes
 * deploy, and what happens when one fails, are switches on the page.
 * @param {string} name @param {TubSource} src @param {() => Promise<void>} after
 */
function buildSettingsDialog(name, src, after) {
  dialog((close) => {
    const error = h('div');
    const b = src.build ?? {};
    const pack = h('select', { name: 'pack' }, ...Object.entries(PACK_WORDS).map(([v, [w]]) => h('option', { value: v, selected: (b.pack ?? 'auto') === v }, w)));
    const packHint = h('span', { class: 'hint', id: 'pack-hint' });
    pack.setAttribute('aria-describedby', packHint.id);
    const text = (/** @type {string} */ key, /** @type {string | number | undefined} */ value, /** @type {string} */ placeholder) =>
      h('input', { type: key === 'port' ? 'number' : 'text', name: key, value: value === undefined ? '' : String(value), placeholder, autocomplete: 'off', spellcheck: 'false', ...(key === 'port' ? { min: '1', max: '65535' } : {}) });
    const port = text('port', b.port, 'Automatic');
    port.setAttribute('aria-describedby', packHint.id);
    const dockerfile = text('dockerfile', b.dockerfile, 'Dockerfile');
    const root = text('root', b.root, 'Found: ., public, dist, build…');
    const buildCmd = text('buildCmd', b.buildCmd, 'Automatic');
    const startCmd = text('startCmd', b.startCmd, 'Automatic');
    const fields = {
      dockerfile: h('label', { class: 'field' }, h('span', {}, 'Dockerfile'), dockerfile),
      static: h('label', { class: 'field' }, h('span', {}, 'Site folder'), root),
      railpack: h('div', { class: 'build-pair' }, h('label', { class: 'field' }, h('span', {}, 'Build command'), buildCmd), h('label', { class: 'field' }, h('span', {}, 'Start command'), startCmd)),
    };
    const shown = () => {
      packHint.textContent = [PACK_WORDS[pack.value]?.[1], 'EXPOSE overrides defaults (files 80, Railpack 8080).'].filter(Boolean).join(' ');
      for (const [k, el] of Object.entries(fields)) el.hidden = pack.value !== k;
    };
    pack.addEventListener('change', shown);
    shown();
    const save = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
    const form = h(
      'form',
      {
        class: 'build-form',
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          save.disabled = true;
          const p = pack.value;
          /** @type {Record<string, unknown>} */
          const body = { pack: p };
          if (port.value) body.port = Number(port.value);
          if (p === 'dockerfile' && dockerfile.value.trim()) body.dockerfile = dockerfile.value.trim();
          if (p === 'static' && root.value.trim()) body.root = root.value.trim();
          if (p === 'railpack') {
            if (buildCmd.value.trim()) body.buildCmd = buildCmd.value.trim();
            if (startCmd.value.trim()) body.startCmd = startCmd.value.trim();
          }
          try {
            await api('PUT', `/v1/tubs/${encodeURIComponent(name)}/source/settings`, body);
            close();
            toast('Saved. The next deploy uses it.');
            await after();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            save.disabled = false;
          }
        },
      },
      error,
      h('div', { class: 'build-pair' },
        h('label', { class: 'field' }, h('span', {}, 'Build with'), pack),
        h('label', { class: 'field' }, h('span', {}, 'App port'), port),
        packHint,
      ),
      fields.dockerfile,
      fields.static,
      fields.railpack,
      h('div', { class: 'actions' }, save),
    );
    saveOnEdit(form,save);
    return [headline(['Build', name]), h('p', { class: 'lead' }, 'Used when the repository has no Compose file.'), form];
  });
}

/**
 * Turn on pull-request previews, or change how each new one is filled with data.
 * @param {string} name @param {{ on: boolean, seed?: { service: string, command: string, timeout?: number } }} settings @param {string[]} services @param {() => Promise<void>} after
 */
function previewsDialog(name, settings, services, after) {
  dialog((close) => {
    const error = h('div');
    const seedOn = h('input', { type: 'checkbox', checked: !!settings.seed });
    const service = h('select', { name: 'service' }, ...services.map((x) => h('option', { value: x, selected: settings.seed?.service === x }, x)));
    const command = h('textarea', { rows: 3, class: 'paste mono', spellcheck: 'false', placeholder: 'npm run db:seed', 'aria-label': 'Command' });
    command.value = settings.seed?.command ?? '';
    const seedFields = h('div', { class: 'seed-fields' }, h('label', { class: 'field' }, h('span', {}, 'Service'), service), h('label', { class: 'field' }, h('span', {}, 'Run'), command, h('span', { class: 'hint' }, 'Runs once after startup (sh -c, five-minute limit).')));
    const shown = () => (seedFields.hidden = !seedOn.checked);
    seedOn.addEventListener('change', shown);
    shown();
    const go = h('button', { class: 'btn btn-primary', type: 'submit' }, settings.on ? 'Save' : 'Turn on');
    const form = h(
      'form',
      {
        class: 'build-form',
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          if (seedOn.checked && !command.value.trim()) return void error.replaceChildren(h('p', { class: 'form-error' }, 'Give the command that fills a preview, or untick it.'));
          go.disabled = true;
          try {
            await api('PUT', `/v1/tubs/${encodeURIComponent(name)}/previews`, {
              on: true,
              ...(seedOn.checked ? { seedService: service.value, seedCommand: command.value.trim() } : { seedCommand: null }),
            });
            close();
            toast(settings.on ? 'Saved. New previews are filled this way.' : 'Previews are on. Open pull requests get theirs in a minute.');
            await after();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            go.disabled = false;
          }
        },
      },
      error,
      h('p', { class: 'previews-intro' }, 'Each pull request gets an empty tub like ', h('code', {}, `${name}-pr12`), ' until it closes. .env.preview overrides .env.'),
      h('label', { class: 'check' }, seedOn, h('span', {}, 'Seed previews')),
      seedFields,
      h('div', { class: 'actions' }, go),
    );
    if(settings.on)saveOnEdit(form,go);
    return [h('h2', {}, settings.on ? 'Previews' : 'Turn on previews'), form];
  });
}

const REASONS = /** @type {Record<string, string>} */ ({ manual: 'Taken by hand', deploy: 'Before a deploy', schedule: 'Scheduled', restore: 'Before a restore', revert: 'Before a revert' });

/**
 * Snapshots of the tub's data: take one, put one back. When they are taken
 * and how many are kept is a card of its Settings (`schedule`).
 * @param {string} name
 */
function snapshotsPanel(name) {
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  const f = fold('camera', 'Snapshots');
  f.el.classList.add('section');
  const head = h('div', { class: 'snap-head' });
  const list = h('ul', { class: 'snaps' });
  const offList = h('div', { class: 'off-copies' });
  const off = h('details', { class: 'paste-fold off-fold', hidden: true }, h('summary', {}, icon('cloud', 15), 'Off-site copies'), offList);
  f.body.append(head, list, off);
  const schedule = fold('clock', 'Schedule');
  schedule.body.append(skelRows(1));
  // Copies in the bucket that are not here: fetched back, one becomes a snapshot to restore as usual.
  const loadOff = async () => {
    offList.replaceChildren(pending('Asking the bucket'));
    try {
      /** @type {{ id: string, at: string, bytes: number, encrypted: boolean }[]} */
      const copies = await api('GET', `/v1/offsite/copies?tub=${encodeURIComponent(name)}`);
      const here = new Set(shownIds);
      offList.replaceChildren(
        h('p', { class: 'muted small' }, copies.length ? 'Each snapshot is copied to the bucket set in Settings. Fetch one to make it a snapshot here again, then restore it.' : 'No copies in the bucket yet.'),
        ...copies.map((c) =>
          h(
            'div',
            { class: 'off-copy' },
            h('span', {}, hint(h('span', {}, ago(c.at)), noteBody('Taken', new Date(c.at).toLocaleString())), h('span', { class: 'muted small' }, ` · ${bytes(c.bytes)}${c.encrypted ? ' · encrypted' : ''}`)),
            here.has(c.id)
              ? h('span', { class: 'muted small' }, 'Here too')
              : btn('download', 'Fetch', {
                  class: 'btn btn-small btn-quiet',
                  onclick: async () => {
                    const slip = printSlip(`Fetch a copy of ${name} from off-site`);
                    try {
                      await api('POST', `${base}/offsite/${encodeURIComponent(c.id)}/pull`, {});
                      slip.done(true);
                      toast('Fetched. It is a snapshot here now: restore it from its menu.');
                    } catch (err) {
                      slip.done(false, err instanceof Error ? err.message : String(err));
                    }
                    await after();
                    await loadOff();
                  },
                }),
          ),
        ),
      );
    } catch (err) {
      offList.replaceChildren(errorBox(err));
    }
  };
  off.addEventListener('toggle', () => off.open && loadOff());
  /** @type {string[]} */
  let shownIds = [];
  // Shown only when copies go off-site.
  api('GET', '/v1/offsite').then((/** @type {{ endpoint?: string } | null} */ o) => (off.hidden = !o?.endpoint), () => undefined);
  let drawn = '';
  /** @type {Tub | undefined} */
  let tub;
  /** @type {(() => Promise<void>) | undefined} */
  let refreshTub;

  const load = async () => {
    /** @type {SnapshotList} */
    const s = await api('GET', `${base}/snapshots`);
    if (!s) return;
    const key = JSON.stringify([s, tub?.activity, tub?.version]);
    if (key === drawn) return;
    drawn = key;
    const l = s.limits;
    f.status(s.snapshots.length ? `${s.snapshots.length} · ${bytes(s.bytes)}` : s.hasData ? 'None yet' : 'No data to keep', s.snapshots.length ? 'ok' : 'off');
    const busy = !!tub?.activity;
    head.replaceChildren(
      hint(
        h('a', { class: 'snap-limits muted small', href: `#/tub/${encodeURIComponent(name)}/schedule` }, `Keeps ${l.maxCount}, up to ${bytes(l.maxBytes)} · ${every(l.everyHours)}`),
        noteBody(
          'What is kept',
          'A snapshot holds the tub\'s data/, restore/ and .env. One is taken before every deploy and revert, and on the schedule. When a new one would pass either limit, the oldest go first; the newest always stays.',
          [['Kept now', `${s.snapshots.length}, ${bytes(s.bytes)}`], ['Set by', l.own.length ? 'This tub\'s own Settings' : 'The instance\'s Settings']],
        ),
      ),
      btn('camera', 'Take a snapshot', { class: 'btn btn-small', disabled: busy || !s.hasData, title: s.hasData ? undefined : 'This tub has no data/, restore/ or .env to keep', onclick: () => take() }),
    );
    schedule.body.replaceChildren(
      sectionAct(btn('gear', 'Change', { class: 'btn btn-small', onclick: () => limitsDialog(name, l, () => ((drawn = ''), load())) })),
      snapshotFacts(l));
    shownIds = s.snapshots.map((x) => x.id);
    if (!s.snapshots.length) {
      list.replaceChildren(h('li', { class: 'snaps-empty muted' }, s.hasData ? 'No snapshots yet. The first is taken before the next deploy, or now with Take a snapshot.' : 'This tub keeps no data, so there is nothing to snapshot.'));
      return;
    }
    list.replaceChildren(
      ...s.snapshots.map((x) => {
        const who = byWho(x.by);
        return h(
          'li',
          { class: 'snap' },
          disc('off', x.reason === 'schedule' ? 'clock' : x.reason === 'manual' ? 'camera' : 'history', 'tiny'),
          h(
            'div',
            { class: 'snap-main' },
            h('span', { class: 'snap-when' }, hint(h('span', {}, ago(x.at)), noteBody('Taken', new Date(x.at).toLocaleString())), h('span', { class: 'tag' }, REASONS[x.reason] ?? x.reason)),
            h(
              'span',
              { class: 'snap-meta' },
              icon(who.ic, 13),
              `${who.word} · ${bytes(x.bytes)}`,
              x.code ? h('span', {}, ' · code ', hint(h('span', { class: 'mono' }, x.code.slice(0, 7)), noteBody('The code it ran', 'The version of the code the tub ran when this was taken. Restore data and code puts that back too.'))) : null,
              x.note ? h('span', { class: 'snap-note' }, ` · ${x.note}`) : null,
              x.offsite ? h('span', {}, ' · ', hint(h('span', { class: 'snap-off' }, icon('cloud', 13), 'off-site'), noteBody('Copied off-site', 'A copy is in the bucket set in Settings, so it survives losing this machine.'))) : null,
            ),
          ),
          menu(`Snapshot from ${new Date(x.at).toLocaleString()}`, [
            { icon: 'undo', label: 'Restore data', disabled: busy, onclick: () => restoreDialog(name, x, false, after) },
            x.code && x.code !== tub?.version ? { icon: 'history', label: 'Restore data and code', disabled: busy, onclick: () => restoreDialog(name, x, true, after) } : null,
            { icon: 'download', label: 'Download', href: `${base}/snapshots/${encodeURIComponent(x.id)}/download` },
            'sep',
            {
              icon: 'trash',
              label: 'Delete',
              danger: true,
              disabled: busy,
              onclick: async () => {
                try {
                  await api('DELETE', `${base}/snapshots/${encodeURIComponent(x.id)}`);
                } catch {
                  // the toast says why
                }
                await after();
              },
            },
          ]),
        );
      }),
    );
  };

  const after = async () => {
    drawn = '';
    await refreshTub?.();
    await load();
  };

  const take = async () => {
    const slip = printSlip(`Snapshot of ${name}`);
    try {
      const s = await api('POST', `${base}/snapshots`, {});
      slip.done(true);
      slip.note(bytes(s.bytes));
    } catch (err) {
      slip.done(false, err instanceof Error ? err.message : String(err));
    }
    await after();
  };

  for (const card of [f.el, schedule.el]) card.addEventListener('toggle', () => card.open && load().catch(() => undefined));
  return {
    el: f.el,
    schedule: schedule.el,
    take,
    /** @param {Tub} t @param {() => Promise<void>} refresh */
    update(t, refresh) {
      const moved = tub?.version !== t.version || tub?.activity !== t.activity;
      tub = t;
      refreshTub = refresh;
      if (moved || !drawn) load().catch(() => undefined);
    },
  };
}

/** "in 3 h", "in 12 min", or a date further off. @param {string} iso */
function until(iso) {
  const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (s < 45) return 'in a moment';
  if (s < 3600) return `in ${Math.round(s / 60)} min`;
  if (s < 86_400) return `in ${Math.round(s / 3600)} h`;
  return when(iso);
}

/**
 * Environment: the tub's .env, in the order it needs reading. First the values
 * the app is missing, then its settings, readable at once, then its secrets,
 * each shown when asked for. What Tubs fills in is folded away. Changes collect
 * in one bar and are saved together, with or without restarting what reads them.
 * @param {string} name
 */
function envPanel(name) {
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  const f = fold('key', 'Environment');
  f.el.classList.add('env-fold');
  const groups = h('div', { class: 'env-groups' });
  const bar = h('div', { class: 'savebar', hidden: true, role: 'region', 'aria-label': 'Unsaved changes' });
  f.body.append(sectionAct(btn('plus', 'Add', { class: 'btn btn-small', 'aria-label': 'Add a value', onclick: () => adder() })), groups, bar);
  /** @typedef {{ key: string, set: boolean, length: number, value?: string, plain?: boolean, needed?: boolean, about?: string, managed?: boolean, shared?: boolean }} EnvVar */
  /** @type {EnvVar[]} */
  let vars = [];
  /** Secrets asked for, by key. @type {Map<string, string>} */
  const seen = new Map();
  /** New values by key; null removes the key. @type {Map<string, string | null>} */
  const edits = new Map();
  /** Keys whose value is open to change. @type {Set<string>} */
  const opened = new Set();
  /** @type {Tub | undefined} */
  let tub;
  let drawn = '';
  unsavedWork.add(() => (edits.size && f.el.isConnected ? `${poss(name)} environment` : undefined));

  const load = async () => {
    /** @type {{ vars: EnvVar[], missing: string[] }} */
    const e = await api('GET', `${base}/env`);
    if (!e) return;
    vars = e.vars;
    // The same answer again leaves the field being typed in alone.
    draw();
  };

  /** @param {string} key */
  const reveal = async (key) => {
    if (seen.delete(key)) return draw();
    /** @type {{ vars: EnvVar[] } | null} */
    const e = await api('GET', `${base}/env?reveal=true`).catch(() => null);
    const value = e?.vars.find((v) => v.key === key)?.value;
    if (value === undefined) return;
    seen.set(key, value);
    draw();
  };
  /** @param {string} key */
  const open = (key) => {
    opened.add(key);
    draw();
    const field = /** @type {HTMLInputElement | null} */ (groups.querySelector(`[data-key="${key}"] input`));
    field?.focus();
    field?.select();
  };
  /** @param {string} key */
  const leave = (key) => {
    opened.delete(key);
    edits.delete(key);
    drawn = '';
    draw();
  };

  const draw = () => {
    const key = JSON.stringify([vars, [...seen], [...edits], [...opened], tub?.activity]);
    if (key === drawn) return;
    drawn = key;
    const missing = vars.filter((v) => v.needed && !(edits.has(v.key) ? !!edits.get(v.key) : v.set)).length;
    f.status(missing ? `${missing} needed ${missing === 1 ? 'value is' : 'values are'} empty` : vars.length ? `${vars.length} value${vars.length === 1 ? '' : 's'}` : 'Empty', missing ? 'warn' : vars.length ? 'ok' : 'off');
    const added = [...edits.keys()].filter((k) => !vars.some((v) => v.key === k)).map((k) => /** @type {EnvVar} */ ({ key: k, set: false, length: 0 }));
    // A row stays in its group while it is being filled in: only a save moves it.
    const wanted = vars.filter((v) => v.needed && !v.set);
    const rest = vars.filter((v) => !wanted.includes(v));
    const ours = rest.filter((v) => v.managed || v.shared);
    const own = rest.filter((v) => !ours.includes(v));
    const plain = [...own.filter((v) => v.plain || !v.set), ...added];
    const secret = own.filter((v) => !plain.includes(v));
    /** @param {string} ic @param {string} title @param {EnvVar[]} list @param {string} [tone] */
    const group = (ic, title, list, tone = '') => list.length ? h('section', { class: 'env-group', dataset: { tone } }, h('h4', {}, icon(ic, 17), title), h('div', { class: 'env-rows' }, list.map(row))) : null;
    renew(groups,
      !vars.length && !added.length ? besidePicture('chest', false, h('strong', {}, 'No values yet'), h('p', { class: 'muted' }, `${name} reads them when it starts.`)) : null,
      group('alert', 'Needs a value', wanted, 'warn'),
      group('gear', 'Settings', plain),
      group('lock', 'Secrets', secret),
      ours.length ? moreRows('Filled in by Tubs', `${ours.length}`, h('div', { class: 'env-rows' }, ours.map(row))) : null);
    drawBar();
  };

  /** @param {EnvVar} v */
  const row = (v) => {
    const isNew = !vars.includes(v), wanted = !!v.needed && !v.set;
    const gone = edits.get(v.key) === null;
    const changed = edits.has(v.key) && !gone;
    const known = v.value ?? seen.get(v.key);
    const editing = !gone && (wanted || isNew || opened.has(v.key));
    /** @type {HTMLElement} */
    let value;
    if (editing) {
      value = h('input', {
        class: 'env-value mono', type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': `${v.key}'s value`,
        value: changed ? edits.get(v.key) ?? '' : (known ?? ''),
        placeholder: v.set && known === undefined ? 'New value' : 'Enter a value',
        oninput: (/** @type {Event} */ e) => {
          const val = /** @type {HTMLInputElement} */ (e.target).value;
          if (!isNew && val === (known ?? '')) edits.delete(v.key);
          else edits.set(v.key, val);
          e.target instanceof HTMLElement && e.target.closest('.env-row')?.classList.toggle('changed', edits.has(v.key));
          drawBar();
        },
        onkeydown: (/** @type {KeyboardEvent} */ e) => {
          if (e.key === 'Escape' && !wanted) (e.stopPropagation(), leave(v.key));
          if (e.key === 'Enter' && edits.size) void save(false);
        },
      });
    } else if (gone) value = h('span', { class: 'env-gone' }, 'Removed when you save');
    else {
      value = h('button', { type: 'button', class: known === undefined && v.set ? 'env-show env-hidden mono' : 'env-show mono', 'aria-label': `Change ${v.key}`, onclick: () => open(v.key) },
        known ?? (v.set ? '•'.repeat(12) : h('span', { class: 'env-none' }, 'Empty')));
    }
    const about = v.about ?? (v.shared ? 'Shared key' : v.managed ? 'Set by Tubs' : '');
    return h('div', { class: `env-row${changed || isNew ? ' changed' : ''}${gone ? ' removed' : ''}`, dataset: { key: v.key } },
      h('div', { class: 'env-key' }, h('span', { class: 'mono' }, v.key), about ? h('small', {}, about) : null),
      value,
      h('div', { class: 'env-actions' },
        gone ? btn('undo', 'Keep', { class: 'btn btn-small btn-quiet', onclick: () => leave(v.key) })
          : editing ? (wanted ? null : [
            isNew ? null : iconBtn('trash', `Remove ${v.key}`, { class: 'btn-quiet btn-small', onclick: () => (opened.delete(v.key), edits.set(v.key, null), draw()) }),
            iconBtn('x', isNew ? `Remove ${v.key}` : 'Cancel', { class: 'btn-quiet btn-small', onclick: () => leave(v.key) })])
            : [
              v.set && !v.plain ? iconBtn(seen.has(v.key) ? 'eye-off' : 'eye', `${seen.has(v.key) ? 'Hide' : 'Show'} ${v.key}`, { class: 'btn-quiet btn-small', onclick: () => reveal(v.key) }) : null,
              iconBtn('pencil', `Change ${v.key}`, { class: 'btn-quiet btn-small', onclick: () => open(v.key) })]));
  };

  const adder = () => dialog((close) => {
    const error = h('div');
    const key = h('input', { class: 'mono', type: 'text', placeholder: 'LOG_LEVEL', autocomplete: 'off', spellcheck: 'false', required: true });
    const val = h('input', { class: 'mono', type: 'text', autocomplete: 'off', spellcheck: 'false' });
    // A whole line pasted in fills both.
    key.addEventListener('input', () => {
      const line = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(key.value);
      if (!line) return;
      key.value = line[1] ?? '';
      val.value = (line[2] ?? '').replace(/^(["'])(.*)\1$/, '$2');
      val.focus();
    });
    return [h('h2', {}, 'Add a value'), h('form', {
      class: 'env-new',
      onsubmit: (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        const k = key.value.trim();
        const why = !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? 'Use letters, numbers and underscores. Start with a letter or underscore.' : vars.some((v) => v.key === k) && edits.get(k) !== null ? `${k} already exists.` : '';
        if (why) return void error.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, why));
        edits.set(k, val.value);
        close();
        draw();
      },
    }, h('label', { class: 'field' }, h('span', {}, 'Name'), key), h('label', { class: 'field' }, h('span', {}, 'Value'), val), error,
    h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Add')))];
  });

  const drawBar = () => {
    bar.hidden = edits.size === 0;
    if (!edits.size) return bar.replaceChildren();
    const running = !!tub?.services.some((s) => s.state === 'running');
    const n = edits.size;
    renew(bar,
      h('span', { class: 'savebar-words' }, `${n} change${n === 1 ? '' : 's'}`),
      btn('x', 'Discard', { class: 'btn btn-small btn-quiet', onclick: () => (edits.clear(), opened.clear(), drawn = '', draw()) }),
      btn('check', 'Save', { class: running ? 'btn btn-small' : 'btn btn-small btn-primary', disabled: !!tub?.activity, title: running ? 'Used the next time it starts' : undefined, onclick: () => save(false) }),
      running ? btn('refresh', 'Save and restart', { class: 'btn btn-small btn-primary', disabled: !!tub?.activity, title: 'Restarts the services that read these values', onclick: () => save(true) }) : null);
  };

  /** @param {boolean} apply */
  const save = async (apply) => {
    const values = Object.fromEntries(edits);
    const slip = printSlip(`${poss(name)} environment`);
    try {
      /** @type {{ applied: boolean, changed: string[] }} */
      const r = await api('PUT', `${base}/env`, { values, ...(apply ? { apply: true } : {}) });
      slip.done(true);
      slip.note(r.changed.length ? `${r.changed.join(', ')}${r.applied ? ', and restarted what reads them' : ''}` : 'Nothing changed');
      edits.clear();
      opened.clear();
      seen.clear();
      drawn = '';
    } catch (err) {
      slip.done(false, err instanceof Error ? err.message : String(err));
    }
    await load();
  };

  f.el.addEventListener('toggle', () => f.el.open && !edits.size && load().catch(() => undefined));
  return {
    el: f.el,
    /** @param {Tub} t */
    update(t) {
      const first = !tub;
      tub = t;
      if (first) load().catch(() => undefined);
      else drawBar();
    },
  };
}

/**
 * Scheduled tasks: the commands its tub.yaml runs on a schedule, each with
 * when it runs next and how it went last, a way to run one now, and the
 * latest runs with what they printed.
 * @param {string} name
 */
function tasksPanel(name) {
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  const f = fold('clock', 'Tasks');
  const list = h('ul', { class: 'tasks' });
  /** The time zone schedules are in, and its short name when the reader's clock differs. */
  let zone = '', zoneName = '';
  f.body.append(list);
  /** @typedef {{ task: string, at: string, by: string, ok: boolean, exitCode?: number, timedOut?: boolean, ms: number, output: string, error?: string }} TaskRun */
  /** @typedef {{ name: string, service: string, command: string | string[], schedule: string, timeout?: number, on: boolean, next?: string, last?: TaskRun, running: boolean }} TaskInfo */
  let drawn = '';
  /** @type {Tub | undefined} */
  let tub;

  const load = async () => {
    /** @type {{ tasks: TaskInfo[], runs: TaskRun[], zone?: string }} */
    const t = await api('GET', `${base}/tasks`);
    if (!t) return;
    const key = JSON.stringify([t, tub?.activity]);
    if (key === drawn) return;
    drawn = key;
    const failing = t.tasks.filter((x) => x.last && !x.last.ok);
    f.status(!t.tasks.length ? 'None' : failing.length ? `${failing.length} failed last time` : `${t.tasks.length} task${t.tasks.length === 1 ? '' : 's'}`, !t.tasks.length ? 'off' : failing.length ? 'bad' : 'ok');
    if (!t.tasks.length) {
      list.replaceChildren(
        h(
          'li',
          { class: 'tasks-empty' },
          besidePicture('clock', true, h('p', { class: 'muted' }, `${name} has no scheduled tasks. Add one to its tub.yaml like this.`)),
          h('pre', { class: 'mono task-example' }, 'tasks:\n  - name: digest\n    service: app\n    command: php artisan digest\n    schedule: "0 8 * * *"   # each day at 8:00'),
        ),
      );
      return;
    }
    zone = t.zone ?? '';
    const now = new Date();
    try {
      zoneName = zone && now.toLocaleString('en', { timeZone: zone }) !== now.toLocaleString('en') ? now.toLocaleTimeString([], { timeZone: zone, timeZoneName: 'short' }).split(' ').at(-1) ?? zone : '';
    } catch {
      zoneName = zone; // a TZ this browser does not know
    }
    list.replaceChildren(...t.tasks.map((x) => taskRow(x, t.runs.filter((r) => r.task === x.name))));
  };

  /**
   * A task: a button to run it inside a ring that fills up until its next run,
   * what it does and when in words, then its past runs as bars, as tall as
   * they took long, with the next one as an outline.
   * @param {TaskInfo} x @param {TaskRun[]} runs newest first
   */
  const taskRow = (x, runs) => {
    const cmd = Array.isArray(x.command) ? x.command.join(' ') : x.command;
    const last = x.last, bad = !!last && !last.ok;
    // The schedule is on tubd's clock. Name its zone to someone whose own clock reads differently.
    let named = false;
    const said = cronWords(x.schedule, (hour, minute) => {
      named = true;
      return new Date(2000, 0, 1, hour, minute).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    });
    const words = said && named && zoneName ? `${said} ${zoneName}` : said;
    // The bars.
    const slowest = Math.max(1, ...runs.map((r) => r.ms));
    const past = runs.slice(0, RUNS).reverse();
    const bars = h('div', { class: 'task-bars' },
      Array.from({ length: RUNS - past.length }, () => h('i', { class: 'task-none' })),
      past.map((r) => {
        const bar = h('button', { type: 'button', class: 'task-bar', dataset: { tone: r.ok ? 'ok' : 'bad' }, 'data-tip': `${ago(r.at)}, ${r.ok ? took(r.ms) : runWords(r)}`, 'aria-label': `${x.name}, ${ago(r.at)}, ${r.ok ? `worked, ${took(r.ms)}` : runWords(r)}`, onclick: () => runDialog(x.name, runs, runs.indexOf(r)) }, h('i'));
        bar.style.setProperty('--tall', `${Math.round(25 + 75 * Math.sqrt(r.ms / slowest))}%`);
        return bar;
      }),
      x.on ? h('i', { class: 'task-next' }) : null);
    const lead = h('span'), next = h('b'), oldest = h('span'), due = h('small', { class: 'task-due' });
    // The ring.
    const dots = new Dots(RING, RING);
    const began = runs.find((r) => r.by === 'schedule');
    const go = h('button', { type: 'button', class: 'task-go', 'aria-label': `Run now, ${x.name}`, 'data-tip': x.running ? 'Running' : 'Run now', disabled: x.running || !!tub?.activity, onclick: () => runNow(x.name) },
      dots.canvas, x.running ? icon('loader', 20) : icon('play', 20));
    const row = h('li', { class: x.on ? 'task' : 'task off', dataset: { tone: x.running ? 'busy' : bad ? 'bad' : x.on ? 'ok' : 'off' } },
      h('div', { class: 'task-start' }, go, due),
      h('div', { class: 'task-main' },
        h('strong', {}, x.name),
        hint(h('span', { class: words ? 'task-when' : 'task-when mono' }, words ?? x.schedule), noteBody('Schedule', `${zone ? `Times are in ${zone}. ` : ''}Cron fields are minute, hour, day of month, month and day of week.`, [['Cron', x.schedule], ['Runs in', x.service], ['Stops after', took((x.timeout ?? 600) * 1000)]])),
        h('code', { class: 'task-cmd' }, cmd)),
      h('div', { class: 'task-past' }, bars, h('div', { class: 'task-axis' }, oldest, h('span', { class: 'task-until' }, lead, next))),
      menu(`Task ${x.name}`, [{ icon: x.on ? 'pause' : 'play', label: x.on ? 'Pause its schedule' : 'Resume its schedule', onclick: () => setOn(x.name, !x.on) }]),
      bad && last ? h('button', { type: 'button', class: 'task-why', onclick: () => runDialog(x.name, runs, 0) }, icon('alert', 15), h('span', {}, `Failed ${soon(last.at)}`), h('code', {}, lastLine(last) ?? runWords(last)), icon('chevron', 15)) : null);
    let asked = 0;
    play(dots.canvas, () => {
      const at = x.next ? new Date(x.next).getTime() : 0, from = began ? new Date(began.at).getTime() : 0, now = Date.now();
      dots.clear();
      ring(dots, 0, 0, Math.min(dots.w, dots.h), !x.on || x.running || !at || !from ? null : Math.min(1, Math.max(0.02, (now - from) / Math.max(1, at - from))), color(bad ? '#ff6b6b' : '#22e39a'));
      dots.show();
      const waits = x.on && !x.running && at > now;
      lead.textContent = waits ? 'Next ' : '';
      next.textContent = x.running ? 'Running' : !x.on ? 'Paused' : waits ? soon(x.next ?? '') : at ? 'Due now' : 'Never';
      due.textContent = lead.textContent + next.textContent;
      go.dataset.tip = x.running ? 'Running' : waits ? `Run now. Next run ${next.textContent}` : 'Run now';
      const first = past[0];
      oldest.textContent = first ? soon(first.at) : 'Never run';
      // It is due: ask how it went, but not on every tick.
      if (at && now > at + 4000 && now - asked > 15_000 && f.el.open) {
        asked = now;
        load().catch(() => undefined);
      }
    }, 1);
    return row;
  };
  /** How many runs tubd keeps of each task, and the ring's size. */
  const RUNS = 20, RING = 76;

  /** When, short enough for the end of a row: a span within a day, then the date. @param {string} iso */
  const soon = (iso) => {
    const off = new Date(iso).getTime() - Date.now();
    return Math.abs(off) > 86_400_000 ? new Date(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) : off > 0 ? until(iso) : ago(iso);
  };
  /** What went wrong, in a few words. @param {TaskRun} r */
  const runWords = (r) => (r.timedOut ? 'timed out' : r.error ? 'did not run' : `failed with exit code ${r.exitCode}`);
  /** The last thing it said is usually why. @param {TaskRun} r */
  const lastLine = (r) => (r.error ?? r.output).trim().split('\n').at(-1)?.trim() || undefined;

  /** One run and what it printed, with the ones around it a press away. @param {string} task @param {TaskRun[]} runs newest first @param {number} at */
  const runDialog = (task, runs, at) => {
    const head = headline([task, '']), when = /** @type {HTMLElement} */ (head.querySelector('.ask-key')), how = h('p', { class: 'task-run-how' }), output = h('pre', { class: 'task-output mono', tabIndex: 0 });
    const show = (/** @type {number} */ i) => {
      const r = runs[i];
      if (!r) return;
      at = i;
      when.textContent = new Date(r.at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      how.dataset.tone = r.ok ? 'ok' : 'bad';
      how.replaceChildren(icon(r.ok ? 'check' : 'alert', 16), h('b', {}, r.ok ? 'Worked' : runWords(r).replace(/^./, (c) => c.toUpperCase())), h('span', { class: 'muted' }, `${took(r.ms)} · ${r.by === 'schedule' ? 'On schedule' : `Started by ${r.by === 'owner' ? 'you' : byWho(r.by).word}`}`));
      output.textContent = r.error ?? (r.output || 'No output');
      // Marked, not disabled: a button that goes away under the finger loses the keyboard's place.
      older.setAttribute('aria-disabled', String(at >= runs.length - 1));
      newer.setAttribute('aria-disabled', String(at <= 0));
    };
    const older = btn('back', 'Older', { class: 'btn btn-small', onclick: () => show(at + 1) });
    const newer = btn('chevron', 'Newer', { class: 'btn btn-small', onclick: () => show(at - 1) });
    show(at);
    const d = dialog(() => [head, how, output, runs.length > 1 ? h('div', { class: 'task-turn' }, older, newer) : null]);
    d.classList.add('task-dialog');
  };

  /** @param {string} task */
  const runNow = async (task) => {
    const slip = printSlip(`Task ${task} in ${name}`);
    try {
      /** @type {TaskRun} */
      const r = await api('POST', `${base}/tasks/${encodeURIComponent(task)}/run`, {});
      slip.done(r.ok, r.ok ? undefined : r.error ?? (r.timedOut ? 'It ran past its timeout' : `It stopped with exit code ${r.exitCode}`), r.ms);
      if (r.output) slip.note(r.output.trim().split('\n').slice(-3).join('\n'));
    } catch (err) {
      slip.done(false, err instanceof Error ? err.message : String(err));
    }
    drawn = '';
    await load();
  };

  /** @param {string} task @param {boolean} on */
  const setOn = async (task, on) => {
    try {
      await api('PUT', `${base}/tasks/${encodeURIComponent(task)}`, { on });
    } catch {
      // the toast says why
    }
    drawn = '';
    await load();
  };

  f.el.addEventListener('toggle', () => f.el.open && load().catch(() => undefined));
  return {
    el: f.el,
    /** @param {Tub} t */
    update(t) {
      const first = !tub;
      tub = t;
      if (first || f.el.open) load().catch(() => undefined);
    },
  };
}

/** @typedef {import('./deploy-graph.js').DeployGraph} DeployGraph */
/** @typedef {import('./deploy-graph.js').GraphDeploy} GraphDeploy */
/** @typedef {import('./deploy-graph.js').GraphBranch} GraphBranch */
/** @typedef {import('./deploy-graph.js').GraphSnapshot} GraphSnapshot */

/** A line of text cut to fit a question. @param {string} text */
const clip = (text) => (text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text);

/**
 * How the tub deploys, a card of its Settings: the repository over a picture
 * that is whole while pushes deploy, then a switch for each thing it does.
 * @param {string} name @param {() => Promise<void>} after
 * @param {() => NonNullable<DeployGraph['previews']>} previews @param {() => GraphBranch[]} open the previews that run now @param {() => Promise<void>} toggle turns previews on or off
 */
function deploySettings(name, after, previews, open, toggle) {
  const f = fold('github', 'Deploys from GitHub');
  f.el.classList.add('fold-wide');
  const words = h('div', { class: 'repo-words' }), act = h('div', { class: 'repo-act' }), switches = h('div', { class: 'repo-switches' });
  const pic = picture('github', { on: false, words });
  f.body.append(h('div', { class: 'repo-card' }, pic.el, words, act), switches);
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  let drawn = '';
  /** @type {Tub | undefined} */
  let latest;

  /** @param {Tub} tub */
  const draw = (tub) => {
    latest = tub;
    const src = tub.source, p = previews(), running = open().length, busy = !!tub.activity, off = !featureRuns('github');
    const key = JSON.stringify([off, src && [src.repo, src.branch, src.htmlUrl, src.autoDeploy, src.onFailure, src.build, src.failed?.sha, src.error], p, running, busy]);
    if (key === drawn || (drawn && act.querySelector('.menu.open'))) return;
    drawn = key;
    const auto = !!src && src.autoDeploy !== false;
    pic.set(auto && !off);
    switches.hidden = !src;
    if (!src) {
      words.replaceChildren(h('strong', {}, 'No repository'), h('span', {}, 'Deploy automatically on push'),
        btn('github', 'Connect', { class: 'btn btn-primary', disabled: busy, onclick: () => sourceDialog(name, undefined, after) }));
      act.replaceChildren();
      switches.replaceChildren();
      return;
    }
    words.replaceChildren(
      out(src.htmlUrl, { class: 'repo-name' }, src.repo.split('/').flatMap((x, i) => (i ? ['/', h('wbr'), x] : [x]))),
      h('span', { class: 'repo-branch' }, icon('branch', 15), src.branch),
      off ? h('a', { class: 'repo-bad', href: '#/settings/github' }, icon('alert', 15), 'GitHub is off')
        : src.failed || src.error ? h('a', { class: 'repo-bad', href: `#/tub/${encodeURIComponent(name)}/deploys` }, icon('alert', 15), src.failed ? 'The last deploy failed' : 'Can’t check the branch') : '');
    act.replaceChildren(menu('More for the repository', [
      { icon: 'pencil', label: 'Change repository or branch', disabled: busy, onclick: () => sourceDialog(name, src, after) },
      { icon: 'gear', label: 'Build settings', onclick: () => buildSettingsDialog(name, src, after) },
      ...(p.on ? [/** @type {const} */ ({ icon: 'layers', label: 'Test data for previews', onclick: () => previewsDialog(name, p, ownServices(tub).map((x) => x.service), after) })] : []),
      'sep',
      { icon: 'x', label: 'Stop following', danger: true, disabled: busy, onclick: async () => {
        if (!(await confirmDialog({ title: ['Stop following', src.repo], words: 'This tub keeps its code. Open previews stay but stop updating.', act: 'Stop following', danger: true }))) return;
        try {
          await api('DELETE', `${base}/source`);
          toast('No longer following GitHub. The tub keeps its code.');
        } catch {
          // the toast says why
        }
        await after();
      } },
    ], 'btn-quiet btn-small'));

    /** A switch that changes something at once. @param {string} ic @param {string} title @param {string} about @param {boolean} on @param {(on: boolean) => Promise<unknown>} set */
    const row = (ic, title, about, on, set) => {
      const sw = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: on, disabled: busy, 'aria-label': title });
      sw.addEventListener('change', async () => {
        sw.disabled = true;
        await set(sw.checked).catch(() => undefined);
        await after().catch(() => undefined);
        // Drawn again from what is so now: a change that was refused puts the switch back.
        drawn = '';
        if (latest) draw(latest);
        /** @type {HTMLElement | null} */ (switches.querySelector(`.switch[aria-label="${title}"]`))?.focus({ preventScroll: true });
      });
      return h('label', { class: 'repo-switch' }, h('i', { class: 'repo-icon' }, icon(ic, 19)), h('span', {}, h('strong', {}, title), h('small', {}, about)), sw);
    };
    /** @param {Record<string, unknown>} body */
    const save = (body) => api('PUT', `${base}/source/settings`, body);
    switches.replaceChildren(
      row('upload', 'Deploy each push', auto ? 'Except with [skip cd]' : 'Use Deploy now instead', auto, (on) => save({ autoDeploy: on })),
      row('undo', 'Roll back failed deploys', 'Code only. Data stays.', src.onFailure === 'revert', (on) => save({ onFailure: on ? 'revert' : 'keep' })),
      row('pull-request', 'Preview pull requests', p.on && running ? `${running} running` : 'A copy of the app for each', p.on, () => toggle()));
  };
  return { el: f.el, draw };
}

/**
 * Deploys: when what runs now was deployed and from which branch, then every
 * deploy as a tree: a dot each, coloured by branch. An earlier build can be
 * gone back to, and a branch's newest build published. Snapshots join the
 * tree when switched on. Branches without a preview wait below it.
 * @param {string} name
 */
function deploysPanel(name) {
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  const f = fold('upload', 'Deploys');
  f.el.classList.add('section');
  const head = h('div', { class: 'dg-head' });
  /** @type {ReturnType<typeof picture> | undefined} */
  let dock;
  const tree = h('ol', { class: 'dg-rows' });
  const drawing = h('div', { class: 'dg-drawing' });
  const more = h('button', { type: 'button', class: 'btn btn-small dg-more', hidden: true, 'data-k': 'more', onclick: () => ((open = !open), draw()) });
  const waiting = h('section', { class: 'dg-waiting', hidden: true });
  const KEPT = 'tubd.deploys.snapshots';
  const snapsOn = h('button', { type: 'button', class: 'dg-switch', role: 'switch', 'aria-label': 'Snapshots', hidden: true, onclick: () => {
    showSnaps = !showSnaps;
    localStorage.setItem(KEPT, showSnaps ? '1' : '');
    setSwitch();
    void load(true).catch(() => undefined);
  } }, icon('camera', 16));
  const settings = menu('More', () => previewItems());
  settings.classList.add('dg-settings');
  const after = async () => {
    await refreshTub?.();
    await load(true);
  };
  const source = sourceRow(name, after);
  const previews = () => graph?.previews ?? { on: false };
  const setup = deploySettings(name, after, previews, () => graph?.branches.filter((b) => b.state === 'open' && b.pr && b.openUrl) ?? [], () => togglePreviews());
  // Versions of the code no deploy in the graph has: saved files, icon changes, and deploys from before.
  const others = h('ol', { class: 'dg-others' });
  const otherFold = h('details', { class: 'paste-fold dg-other', hidden: true }, h('summary', {}, 'Version history'), others);
  const pane = h('div', { class: 'dg' }, h('div', { class: 'dg-tools' }, settings, snapsOn), h('div', { class: 'dg-top' }, head, source.el), h('div', { class: 'dg-body' }, drawing, tree), more, waiting, otherFold);
  f.body.append(pane);

  let open = false;
  let showSnaps = localStorage.getItem(KEPT) === '1';
  /** @type {DeployGraph | undefined} */
  let graph;
  /** @type {GraphSnapshot[]} */
  let snaps = [];
  /** @type {{ name: string, at: string, subject: string, color: number }[]} */
  let branches = [];
  let branchesFailed = false;
  let allBranches = false;
  let askedBranches = 0;
  /** Branches whose preview was asked for here and is on its way. @type {Set<string>} */
  const starting = new Set();
  let drawn = '';
  /** @type {Version[]} */
  let versions = [];
  let versionsOf = '';
  /** @type {Tub | undefined} */
  let tub;
  /** @type {(() => Promise<void>) | undefined} */
  let refreshTub;

  const setSwitch = () => {
    snapsOn.setAttribute('aria-checked', String(showSnaps));
    snapsOn.dataset.tip = showSnaps ? 'Hide snapshots' : 'Show snapshots';
  };
  setSwitch();

  /** The time of a deploy or snapshot, kept current; the exact one shows on hover. @param {string} iso @param {string} [cls] */
  const time = (iso, cls = '') => h('time', { class: cls, datetime: iso, 'data-tip': new Date(iso).toLocaleString() }, longAgo(iso));
  /** @param {{ name?: string, color?: number }} b */
  const branchName = (b) => (b.name ? h('span', { class: 'dg-branch' }, b.name) : null);

  /** Does something to the tub, with a slip, and draws what came of it. @param {string} what @param {string} path @param {object} body @param {string} done */
  const send = async (what, path, body, done) => {
    const slip = printSlip(what);
    try {
      const r = await api('POST', path, body);
      const failed = Object.entries(r?.failed ?? {});
      slip.done(!failed.length, failed.map(([n, why]) => `${n}: ${why}`).join('\n') || undefined);
      if (failed.length) return;
      for (const w of r?.warnings ?? []) slip.note(`Warning: ${typeof w === 'string' ? w : w.message}`);
      if (r?.reverted) slip.note('The new version failed after startup. The previous version is live again.');
      else toast(done);
    } catch (err) {
      slip.done(false, err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      await load(true).catch(() => undefined);
    }
  };

  /** Asks, then goes back to an earlier build or publishes a newer one. @param {GraphDeploy} d */
  const act = (d) => {
    const g = /** @type {DeployGraph} */ (graph);
    const from = g.branches.find((b) => b.key === d.branch);
    return d.can === 'revert'
      ? confirmDialog({ title: ['Revert to', clip(d.title)], act: 'Revert', danger: true, cancel: true, run: () => send(`Revert ${name}`, `${base}/revert`, { version: d.version }, 'Reverted') })
      : confirmDialog({ title: ['Publish', clip(d.title)], act: 'Publish', cancel: true, run: () => send(`Publish to ${name}`, `${base}/publish`, { deploy: d.id, ...(g.live?.version ? { live: g.live.version } : {}) }, `Published ${from?.main ? clip(d.title) : from?.name}`) });
  };
  /** @param {GraphSnapshot} x */
  const restore = (x) => {
    const then = longAgo(x.at);
    return confirmDialog({
      title: [`Revert ${x.code ? 'app, data' : 'data'} and .env to`, then === 'just now' ? 'a moment ago' : then], act: 'Revert', danger: true, cancel: true,
      run: () => send(`Revert ${name}`, `${base}/snapshots/${encodeURIComponent(x.id)}/restore`, { code: !!x.code }, 'Reverted'),
    });
  };
  /** @param {GraphDeploy} d @param {(() => void)} [before] */
  const actButton = (d, before) =>
    d.can ? h('button', { type: 'button', class: `btn btn-small dg-act ${d.can === 'revert' ? 'dg-revert' : 'dg-publish'}`, disabled: !!tub?.activity, 'data-k': `act ${d.id}`, 'aria-label': `${d.can === 'revert' ? 'Revert to' : 'Publish'} ${d.title}`, onclick: () => (before?.(), void act(d)) }, d.can === 'revert' ? 'Revert' : 'Publish') : null;

  /** The state of a deploy, under its message. @param {GraphDeploy} d @param {GraphBranch} b @param {boolean} newest */
  const state = (d, b, newest) => {
    if (d.state === 'failed') return h('span', { class: 'dg-failed' }, 'Failed');
    if (d.state === 'running') return 'Deploying';
    if (d.live) return h('span', { class: 'dg-live-tag' }, 'Live');
    if (!b.main) return newest ? { open: b.pr ? `${phone ? '' : 'Preview '}#${b.pr}` : 'Preview', merged: 'Merged', closed: 'Closed', stopped: 'Stopped', main: '' }[b.state] : took(d.ms ?? 0);
    if (d.did === 'published' && d.from) return `Published from ${d.from.branch}`;
    return `${d.did ? { reverted: 'Reverted', redeployed: 'Redeployed', restored: 'Restored', published: 'Published' }[d.did] : byWho(d.by).word} · ${took(d.ms ?? 0)}`;
  };

  /** @param {GraphDeploy} d @param {number} fade @param {GraphBranch} b @param {boolean} newest */
  const buildRow = (d, fade, b, newest) => {
    const t = time(d.at, 'dg-time');
    const says = state(d, b, newest);
    const openLog = () => deployLogDialog(d.tub, d.id, (close) => actButton(d, close));
    const face = h('button', { type: 'button', class: 'dg-open', 'data-k': `row ${d.id}`, onclick: openLog, onfocus: () => face.matches(':focus-visible') && showTip(t), 'aria-description': `${new Date(d.at).toLocaleString()}, show log` },
      t,
      h('span', { class: 'dg-words' }, h('span', { class: 'dg-title' }, d.title), h('span', { class: 'dg-state' }, branchName(b), says)));
    const open = newest && b.state === 'open';
    const items = open ? menu(`${b.name}'s menu`, [
      { icon: 'file', label: 'Show log', onclick: openLog },
      b.tub && b.openUrl ? { icon: 'box', label: b.tub, href: `#/tub/${encodeURIComponent(b.tub)}` } : null,
      b.url ? { icon: 'github', label: b.pr ? `#${b.pr}` : 'GitHub', href: b.url } : null,
      b.byHand ? { icon: 'x', label: 'Stop preview', danger: true, onclick: () => void confirmDialog({ title: ['Stop the preview and delete the test data of', b.name ?? 'this branch'], act: 'Stop preview', danger: true, cancel: true, run: () => send(`Stop ${b.name}'s preview`, `${base}/branches/preview/stop`, { branch: b.name }, 'Preview stopped') }) } : null,
    ]) : null;
    items?.querySelector('button')?.setAttribute('data-k', `menu ${b.key}`);
    return h('li', { class: `dg-row${d.live ? ' is-live' : ''}${b.main ? '' : b.state === 'open' ? ' is-side' : ' is-ended'}`, dataset: { b: b.key, c: String(b.color), row: d.id }, style: `--fade:${fade}` },
      face,
      h('span', { class: 'dg-acts' },
        actButton(d),
        open && b.openUrl ? out(b.openUrl, { class: 'btn btn-small dg-visit' }, 'Open') : null,
items));
  };

  /** @param {GraphSnapshot} x @param {number} fade @param {string} key */
  const snapRow = (x, fade, key) =>
    h('li', { class: 'dg-row dg-snap', dataset: { b: key, c: '0' }, style: `--fade:${fade}` },
      h('span', { class: 'dg-open' }, time(x.at, 'dg-time'), h('span', { class: 'dg-words' }, h('span', { class: 'dg-state' }, x.reason === 'manual' && x.by === 'owner' ? 'You made this snapshot' : 'Automatic snapshot'))),
      h('span', { class: 'dg-acts' }, h('button', { type: 'button', class: 'btn btn-small dg-act dg-revert', disabled: !!tub?.activity, 'data-k': `snap ${x.id}`, 'aria-label': `Revert to the snapshot of ${longAgo(x.at)}`, onclick: () => void restore(x) }, 'Revert')));

  const drawHead = (/** @type {DeployGraph} */ g) => {
    const own = g.deploys.filter((d) => d.branch === g.branches[0]?.key);
    const live = own.find((d) => d.live);
    const last = own.find((d) => d.state !== 'running');
    const running = own.some((d) => d.state === 'running');
    const from = live?.from;
    f.status(running ? 'Deploying now' : last?.state === 'failed' ? 'Last deploy failed' : live ? longAgo(live.at) : 'None yet', running ? 'busy' : last?.state === 'failed' ? 'bad' : live ? 'ok' : 'off');
    const never = !own.length && !running;
    head.classList.toggle('pictured', never);
    head.replaceChildren(
      ...(never ? [(dock ??= picture('boat')).el] : []),
      live ? time(live.at, 'dg-when') : h('b', { class: 'dg-when dg-none' }, own.length && last ? 'No successful deploys yet' : running ? 'Deploying now' : 'No deploys recorded'),
      ...[
        live ? h('p', { class: 'dg-now', dataset: { c: '0' } }, h('span', { class: 'dg-live-tag' }, 'Live'), branchName(from ? { name: from.branch } : { name: g.followed }), h('span', {}, live.title)) : null,
        from && g.followed ? h('p', { class: 'dg-note' }, `Published from ${from.branch} `, from.pr && from.url ? ['(', out(from.url, {}, `#${from.pr}`), ') '] : null, `until the next push to ${g.followed}`) : null,
        running && live ? h('p', { class: 'dg-note' }, 'Deploying now') : null,
        last?.state === 'failed' ? h('p', { class: 'dg-note dg-failed' }, 'Last deploy failed ', time(last.at)) : null,
      ].filter((x) => x !== null),
    );
    if (never) dock?.words(/** @type {HTMLElement} */ (head.querySelector('.dg-none')));
    if (from) /** @type {HTMLElement | null} */ (head.querySelector('.dg-now'))?.setAttribute('data-c', String(g.branches.find((b) => b.name === from.branch)?.color ?? 1));
  };

  const drawWaiting = () => {
    // One whose first preview is building is in the graph already.
    const rest = branches.filter((b) => !graph?.branches.some((x) => x.state === 'open' && !x.fork && x.name === b.name));
    const shown = allBranches ? rest : rest.slice(0, 5);
    waiting.hidden = !rest.length && !branchesFailed;
    waiting.replaceChildren(
      ...(branchesFailed ? [h('p', { class: 'dg-note' }, "Couldn't load branches from GitHub")] : [
        h('h3', {}, 'Not deployed'),
        h('ul', {}, shown.map((b) => h('li', { class: 'dg-row dg-wait is-side', dataset: { b: `branch ${b.name}`, c: String(b.color) }, style: '--fade:1' },
          h('i', { 'aria-hidden': 'true' }),
          h('span', { class: 'dg-open' }, h('span', { class: 'dg-words' }, h('span', { class: 'dg-title' }, branchName(b)), h('span', { class: 'dg-state' }, 'Changed ', time(b.at)))),
          h('span', { class: 'dg-acts' }, h('button', { type: 'button', class: 'btn btn-small', disabled: starting.has(b.name) || !!tub?.activity, 'data-k': `preview ${b.name}`, 'aria-label': `Preview ${b.name}`, onclick: () => void preview(b.name) }, starting.has(b.name) ? 'Starting' : 'Preview'))))),
        rest.length > 5 && !allBranches ? h('button', { type: 'button', class: 'btn btn-small dg-more', 'data-k': 'branches', onclick: () => ((allBranches = true), draw()) }, `Show ${rest.length - 5} more`) : null,
      ].filter((x) => x !== null)),
    );
  };

  const drawOthers = (/** @type {DeployGraph} */ g) => {
    const shown = new Set(g.deploys.map((d) => d.version));
    const rest = versions.filter((v) => !shown.has(v.sha));
    otherFold.hidden = !rest.length;
    others.replaceChildren(...rest.map((v) => {
      const title = v.message.split('\n')[0] ?? '';
      return h('li', { class: 'dg-row dg-version' },
        h('span', { class: 'dg-open' }, h('span', { class: 'dg-words' }, h('span', { class: 'dg-title' }, title), h('span', { class: 'dg-state' }, `${byWho(v.by).word} · `, time(v.at)))),
        h('span', { class: 'dg-acts' }, v.sha === tub?.version ? h('span', { class: 'dg-live-tag' }, 'Live') : h('button', { type: 'button', class: 'btn btn-small dg-act dg-revert', disabled: !!tub?.activity, 'data-k': `version ${v.sha}`, 'aria-label': `Revert to ${title}`, onclick: () =>
          void confirmDialog({ title: ['Revert to', clip(title)], act: 'Revert', danger: true, cancel: true, run: () => send(`Revert ${name}`, `${base}/revert`, { version: v.sha }, 'Reverted') }) }, 'Revert')));
    }));
  };

  /** Starts a copy of the tub on a branch. @param {string} branch */
  const preview = async (branch) => {
    starting.add(branch);
    draw();
    await send(`Preview ${branch}`, `${base}/branches/preview`, { branch }, 'Preview ready').catch(() => undefined);
    starting.delete(branch);
    await loadBranches().catch(() => undefined);
    draw();
  };

  /** Every branch but the one under the pointer or focus steps back. @param {Element | null} row */
  const lookAt = (row) => {
    const b = row instanceof HTMLElement ? row.dataset.b : undefined;
    pane.classList.toggle('is-looking', !!b);
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (pane.querySelectorAll('[data-b]'))) {
      el.classList.toggle('is-on', !!b && el.dataset.b === b);
      el.classList.toggle('is-hot', el === row || (!!el.dataset.row && row instanceof HTMLElement && el.dataset.row === row.dataset.row));
    }
  };
  /** @param {EventTarget | null} at */
  const rowOf = (at) => (at instanceof Element ? at.closest('.dg-row') : null);
  pane.addEventListener('pointerover', (e) => e.pointerType !== 'touch' && lookAt(rowOf(e.target)));
  pane.addEventListener('pointerleave', () => lookAt(rowOf(document.activeElement?.matches(':focus-visible') ? document.activeElement : null)));
  pane.addEventListener('focusin', (e) => e.target instanceof Element && e.target.matches(':focus-visible') && lookAt(rowOf(e.target)));
  pane.addEventListener('focusout', (e) => !(e.relatedTarget instanceof Node && pane.contains(e.relatedTarget)) && lookAt(null));

  let phone = false;
  const draw = () => {
    if (!graph) return;
    const g = graph;
    // What has the keyboard keeps it through a redraw.
    const held = pane.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.k : undefined;
    phone = pane.clientWidth > 0 ? pane.clientWidth < 600 : innerWidth < 600;
    pane.classList.toggle('is-phone', phone);
    drawHead(g);
    settings.hidden = !g.previews;
    snapsOn.hidden = !g.keepsData;
    const placed = placeRows(g.deploys, showSnaps && g.keepsData ? snaps : [], { open, phone, main: g.branches[0]?.key });
    const byKey = new Map(g.branches.map((b) => [b.key, b]));
    const seen = new Set();
    const { el, width } = drawGraph(g, placed, { phone });
    drawing.replaceChildren(el);
    tree.style.setProperty('--dg-in', `${width}px`);
    tree.replaceChildren(...placed.shown.map((r) => {
      if (r.snap) return snapRow(r.snap, r.fade, g.branches[0]?.key ?? '');
      const d = /** @type {GraphDeploy} */ (r.deploy);
      const newest = !seen.has(d.branch);
      seen.add(d.branch);
      return buildRow(d, r.fade, /** @type {GraphBranch} */ (byKey.get(d.branch)), newest);
    }));
    more.hidden = g.deploys.length <= 3;
    more.textContent = open ? 'Show less' : `Show all ${g.deploys.length}`;
    drawWaiting();
    drawOthers(g);
    if (held) /** @type {HTMLElement | null} */ (pane.querySelector(`[data-k="${CSS.escape(held)}"]`))?.focus({ preventScroll: true });
  };
  new ResizeObserver(() => pane.clientWidth > 0 && (pane.clientWidth < 600) !== phone && draw()).observe(pane);

  /** @param {boolean} [again] */
  const load = async (again) => {
    /** @type {DeployGraph} */
    const g = await api('GET', `${base}/deploy-graph`);
    if (!g) return;
    if (showSnaps && g.keepsData && f.el.open) snaps = (await api('GET', `${base}/snapshots`))?.snapshots ?? [];
    if (f.el.open && (again || versionsOf !== tub?.version)) {
      versions = (await api('GET', `${base}/history?limit=30`).catch(() => null))?.versions ?? versions;
      versionsOf = tub?.version ?? '';
    }
    graph = g;
    if (tub) setup.draw(tub);
    const key = JSON.stringify([g, showSnaps, snaps, versions, branches, branchesFailed, tub?.activity]);
    if (!again && key === drawn) return;
    drawn = key;
    draw();
  };
  const loadBranches = async () => {
    askedBranches = Date.now();
    try {
      branches = (await api('GET', `${base}/branches`))?.branches ?? [];
      branchesFailed = false;
    } catch {
      branches = [];
      branchesFailed = true;
    }
  };
  const loadAll = async () => {
    await load();
    if (!graph?.followed || !f.el.open || Date.now() - askedBranches < 60_000) return;
    await loadBranches();
    await load();
  };

  const togglePreviews = async () => {
    const p = previews();
    const set = async () => {
      await api('PUT', `${base}/previews`, { on: !p.on });
      await load(true).catch(() => undefined);
    };
    // Off, the next check removes them.
    const some = p.on && graph?.branches.some((b) => b.state === 'open' && b.pr && b.openUrl);
    if (some) await confirmDialog({ title: ['Stop automatic previews and delete', 'their test data'], act: 'Stop previews', danger: true, cancel: true, run: set });
    else await set();
  };
  /** @returns {MenuItem[]} */
  const previewItems = () => {
    return [
      { icon: 'refresh', label: 'Check GitHub now', onclick: async () => {
        await send(`Check GitHub for ${name}`, `${base}/previews/sync`, {}, 'Up to date').catch(() => undefined);
        await loadBranches();
        await load(true).catch(() => undefined);
      } },
      { icon: 'gear', label: 'Deploy settings', href: `#/tub/${encodeURIComponent(name)}/previews` },
    ];
  };

  // Ages move on by themselves.
  /** @type {number | undefined} */
  let tick;
  const age = () => {
    if (!f.el.isConnected) return clearInterval(tick);
    for (const el of pane.querySelectorAll('time')) setText(el, longAgo(el.dateTime));
  };
  for (const card of [f.el, setup.el]) card.addEventListener('toggle', () => card.open && loadAll().catch(() => undefined));
  return {
    el: f.el,
    settings: setup.el,
    /** @param {Tub} t @param {() => Promise<void>} refresh */
    update(t, refresh) {
      const moved = !tub || tub.version !== t.version || tub.activity !== t.activity;
      tub = t;
      refreshTub = refresh;
      source.update(t);
      setup.draw(t);
      tick ??= window.setInterval(age, 20_000);
      if (moved || f.el.open) loadAll().catch(() => undefined);
    },
  };
}

/**
 * One deploy's log, large: every step and the build's output, with a search
 * that keeps only the lines that match, following while it runs, and a
 * download. `act` makes the button for what can be done with the deploy.
 * @param {string} name @param {string} id @param {(close: () => void) => HTMLElement | null} [act]
 */
function deployLogDialog(name, id, act) {
  const url = `/v1/tubs/${encodeURIComponent(name)}/deploys/${encodeURIComponent(id)}`;
  /** @type {number | undefined} */
  let timer;
  const dlg = dialog((close) => {
    const title = h('h2', {}, icon('upload', 18), 'Deploy');
    const meta = h('p', { class: 'muted small' });
    const search = h('input', { type: 'search', placeholder: 'Find in the log', 'aria-label': 'Find in the log', class: 'log-search' });
    const follow = h('input', { type: 'checkbox', checked: true });
    const pre = h('pre', { class: 'log-view mono', tabindex: '0' });
    const count = h('span', { class: 'muted small' });
    let text = '';
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const lines = text.split('\n');
      const shown = q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines;
      pre.textContent = shown.join('\n');
      setText(count, q ? `${shown.length} of ${lines.length} lines` : `${lines.length} lines`);
      if (follow.checked && !q) pre.scrollTop = pre.scrollHeight;
    };
    const load = async () => {
      /** @type {{ message: string, by?: string, startedAt: string, finishedAt?: string, ok?: boolean, error?: string, log: string }} */
      const d = await api('GET', url);
      title.replaceChildren(icon('upload', 18), d.message);
      setText(meta, `${byWho(d.by).word} · started ${new Date(d.startedAt).toLocaleString()} · ${!d.finishedAt ? 'running' : d.ok ? `done in ${took(new Date(d.finishedAt).getTime() - new Date(d.startedAt).getTime())}` : `failed: ${d.error ?? ''}`}`);
      text = d.log;
      draw();
      if (!d.finishedAt && follow.checked && title.isConnected) timer = window.setTimeout(() => void load().catch(() => undefined), 1500);
    };
    search.addEventListener('input', draw);
    follow.addEventListener('change', () => follow.checked && load().catch(() => undefined));
    const download = () => {
      const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: `${name}-deploy-${id}.log` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    void load().catch((err) => (pre.textContent = err instanceof Error ? err.message : String(err)));
    return [
      h('div', { class: 'dlg-head' }, title, iconBtn('x', 'Close', { onclick: close })),
      meta,
      h('div', { class: 'log-tools' }, act?.(close) ?? null, search, h('label', { class: 'check small' }, follow, 'Follow'), count, btn('download', 'Download', { class: 'btn btn-small btn-quiet', onclick: download }), btn('resize', 'Full screen', { class: 'btn btn-small btn-quiet', onclick: () => pre.closest('dialog')?.classList.toggle('full') })),
      pre,
    ];
  }, undefined, false);
  dlg.classList.add('log-dialog');
  dlg.addEventListener('close', () => clearTimeout(timer));
}

/**
 * A choice with a picture behind its words. The chosen one is whole and the others are dots.
 * @param {{ name: string, value: string, title: string, words: string, pic: ReturnType<typeof picture>, checked: boolean, tag?: string, change: () => void }} o
 */
function pictureChoice({ name, value, title, words, pic, checked, tag, change }) {
  const text = h('span', { class: 'kind-text' }, h('span', { class: 'kind-title' }, title, tag ? h('small', { class: 'kind-tag' }, tag) : null), h('span', { class: 'kind-words' }, words));
  pic.words(text);
  return h('label', { class: 'kind pictured', dataset: { kind: value }, onpointerenter: () => pic.look(true), onpointerleave: () => pic.look(false) },
    // Choosing saves nothing, so a popup may still close without asking.
    h('input', { type: 'radio', name, value, checked, oninput: (/** @type {Event} */ e) => e.stopPropagation(), onchange: change }),
    h('span', { class: 'kind-body' }, pic.el, text),
    h('span', { class: 'release-on' }, icon('check', 16)));
}

/** Where a shared service can run. */
const PLACES = {
  shebang: { look: 'satellite', title: 'Shebang', words: 'Ready to use. Nothing to install.' },
  own: { look: 'mast', title: 'This machine', words: 'Needs a public IP address.' },
  join: { look: 'tug', title: 'Another Tubs', words: 'One of yours or a friend’s.' },
};

/**
 * Where should this run? A picture for each answer. Until one is chosen they are all whole.
 * @param {string} name @param {(keyof typeof PLACES)[]} kinds @param {string} picked @param {string | undefined} now the one in use
 * @param {(kind: keyof typeof PLACES) => void} choose @param {Partial<Record<keyof typeof PLACES, Partial<(typeof PLACES)['own']>>>} [other] words of its own
 */
function placePicker(name, kinds, picked, now, choose, other = {}) {
  const all = kinds.map((kind) => ({ kind, ...PLACES[kind], ...other[kind] })).map((p) => ({ ...p, pic: picture(p.look) }));
  const show = (/** @type {string} */ kind) => { for (const p of all) p.pic.set(!kind || p.kind === kind); };
  show(picked);
  const el = h('fieldset', { class: 'kinds places' }, h('legend', {}, 'Where it runs'),
    all.map(({ kind, title, words, pic }) => pictureChoice({ name, value: kind, title, words, pic, checked: kind === picked, tag: kind === now ? 'In use' : undefined,
      change: () => {
        show(kind);
        choose(kind);
        // On a phone what it needs starts under the pictures, off the screen.
        el.nextElementSibling?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      } })));
  return el;
}

/**
 * @typedef {{ kind: 'shebang', via: 'hub' | 'tubs mesh' } | { kind: 'own', host: string, port: number, publicUrl: string, maxDevices?: number, paused?: boolean } | { kind: 'join', server: string, headName?: string, automatic?: boolean }} MeshHeadChoice
 * @typedef {{ choice: MeshHeadChoice, own: { on: boolean, ready: boolean, settings?: { endpoint: string, port: number, publicUrl: string }, agent?: string, machines: number, available: boolean, error?: string }, defaults: { port: number, publicUrl?: string, maxDevices: number, capacity: number, fleet?: string } }} MeshHeadView
 * @typedef {{ name: string, color?: string, subnet?: string, isolated: boolean, machines: number }} MeshNetwork
 * @typedef {{ id: string, from: string, to: string, ports: string[], description?: string }} MeshRule
 */

/** @typedef {{id:string,name:string,host:string,direct?:boolean,profile?:IconLook}} AvailableHead */
/** @param {AvailableHead[]} heads @param {(head:AvailableHead)=>void} choose */
function headPicker(heads,choose) {
  const list=h('div',{class:'head-picker',role:'group','aria-label':'Your machines'});
  for(const head of heads) {
    const button=h('button',{type:'button',class:'head-choice','aria-pressed':'false',onclick:()=>{
      for(const row of list.querySelectorAll('button')) row.setAttribute('aria-pressed',String(row===button));
      choose(head);
    }},dashboardMark(head.profile),h('span',{},h('strong',{},head.name),h('small',{},head.host),head.direct?h('small',{class:'connect-direct'},'Shebang Connect'):null),icon('check',18));
    list.append(button);
  }
  return list;
}

/**
 * One service in a list: its mark, its name, what it is for, what uses it and its control.
 * Pressing the row opens everything else about it.
 * @param {string} id @param {Node} mark @param {string} name @param {string} line @param {Node | null} control @param {(() => void) | null} [open]
 */
function serviceRow(id, mark, name, line, control, open = null) {
  const reading = h('div', { class: 'service-usage' });
  const el = h('div', { class: open ? 'svc-inc svc-open' : 'svc-inc', dataset: { service: id } }, mark,
    h('div', { class: 'svc-copy' },
      h('strong', {}, open ? h('button', { type: 'button', class: 'svc-name', 'aria-label': 'Open ' + name, onclick: open }, name, icon('chevron', 14)) : name),
      h('span', {}, line)),
    reading, control);
  return { el,
    /** @param {number} n @param {string} noun @param {number | null} [cap] said once it is near */
    reading(n, noun, cap) {
      const near = !!cap && n / cap >= .9;
      reading.replaceChildren(...(n ? [h('span', { class: 'svc-reading', dataset: { tone: near ? 'warn' : 'ok' } },
        h('b', {}, n.toLocaleString() + (near ? ' of ' + cap.toLocaleString() : '')), h('span', {}, ' ' + noun + (n === 1 ? '' : 's')))] : []));
    } };
}

/** Where a service runs, in the popup its row opens. @param {Node | null} mark @param {string} host @param {Node | null} change */
const serviceHost = (mark, host, change) => h('div', { class: 'service-host' }, mark,
  h('div', {}, h('small', {}, 'Runs on'), h('strong', {}, host)), change);

/** @param {string} service @param {string} title @param {RelayView} [state] @param {()=>void} [refresh] @param {boolean} [hostedOnly] @param {Node | null} [limits] what the account allows, under the apps */
function relayAppDialog(service,title,state,refresh,hostedOnly=false,limits=null) {
  const body=h('div',{class:'grant-list'});
  const error=h('div',{role:'alert'});
  const d=dialog(()=>[h('h2',{},title+' apps'),
    body,error,limits]);
  d.classList.add('relay-dialog');
  d.dataset.relay=service;
  /** @type {Map<string,Tub>} */
  const byName=new Map();
  /** @param {string} name @param {string} info @param {string} [words] @param {()=>Promise<unknown>} [revoke] */
  const row=(name,info,words='',revoke,stats='',local=true)=>{
    const tub=local ? byName.get(name) : undefined;
    if(hostedOnly||!revoke){
      const link=tub?'#/tub/'+encodeURIComponent(name)+'/services':undefined;
      return h('div',{class:'grant-row'},tub?tubMark(tub):icon('box',22),
        h('div',{class:'grant-info'},h('strong',{},name),
          h('small',{class:'grant-stats'},stats||info)),
        link?h('a',{href:link,class:'btn btn-small','aria-label':'Open '+name,onclick:()=>d.close()},'Open',icon('chevron',14)):null);
    }
    const remove=btn('x','Remove',{class:'btn btn-small',onclick:async()=>{
      if(!await confirmDialog({title:['Remove',name],act:'Remove',words,danger:true}))return;
      remove.disabled=true;
      try { await revoke(); toast('Access removed'); refresh?.(); await load(); }
      catch(e){error.replaceChildren(errorBox(e));remove.disabled=false;}
    }});
    return h('div',{class:'grant-row'},tub?tubMark(tub):icon(local?'box':'server',22),
      h('div',{class:'grant-info'},h('strong',{},name),h('small',{},info),
        stats?h('small',{class:'grant-stats'},stats):null),remove);
  };
  /** @param {number} n @param {string} noun */
  const count=(n,noun)=>n.toLocaleString()+' '+noun+(n===1?'':'s');
  /** @param {{clients?:number,published?:number,issued?:number,emails24h?:number,inboxes?:number,logins?:number,unlimited?:boolean,sessions?:number,kbps?:number}} [u] */
  const details=(u)=>{
    if(service==='email')return u?.emails24h===undefined?'Outbound email':count(u.emails24h,'email')+' · 24h';
    if(service==='inbox')return u?.inboxes===1?'1 inbox':u?.inboxes+' inboxes';
    if(service==='mqtt'){
      if(typeof u?.clients==='number' && typeof u.published==='number')
        return count(u.clients,'client')+' connected · '+count(u.published,'message')+' published since restart';
      if(typeof u?.logins==='number')return count(u.logins,'MQTT login');
    } else {
      if(typeof u?.issued==='number')return count(u.issued,'credential')+' issued since restart';
      if(u?.unlimited)return 'Unlimited TURN sessions';
      if(u?.sessions && u.kbps)return 'Up to '+count(u.sessions,'session')+' · '+u.kbps+' kbit/s each';
    }
    return 'Usage unavailable';
  };
  async function load(){
    error.replaceChildren();
    body.replaceChildren(pending('Checking access'));
    const rows=[];
    try {
      const tubs=await api('GET','/v1/tubs').catch(e=>{
        if(service==='mesh'||hostedOnly) throw e;
        return [];
      });
      byName.clear();
      for (const tub of tubs) byName.set(tub.name,tub);
      if(service==='sbis'||service==='addresses'){
        for(const tub of tubs){
          if(service==='sbis'&&tub.authProvider==='sherlock') rows.push(row(tub.name,'Shebang sign-in'));
          if(service==='addresses'){
            const names=[...new Set([tub.domain,...(tub.publics??[]).flatMap((/** @type {{addresses:string[]}} */ p)=>p.addresses)])]
              .filter(host=>host?.endsWith('.tubs.dev'));
            if(names.length)rows.push(row(tub.name,names.join(' · ')));
          }
        }
      } else if(service==='mesh'){
        const mesh=await api('GET','/v1/mesh').catch(()=>null);
        const hosted=!hostedOnly||(await api('GET','/v1/mesh/head')).choice?.kind==='shebang';
        for(const tub of tubs) if(hosted&&tub.mesh) {
          const node=mesh?.nodes?.find((/** @type {{tub?:string}} */ n)=>n.tub===tub.name);
          const status=node?[node.online?'Online':'Offline',...node.addresses].join(' · '):'Mesh status unavailable';
          rows.push(row(tub.name,tub.mesh,'This tub leaves Mesh and keeps running.',()=>api('PUT',`/v1/tubs/${encodeURIComponent(tub.name)}/mesh`,{on:false}),status));
        }
      } else if(service==='ports'){
        const s=await api('GET','/v1/relay/settings');
        if(s.relayName){
          const maps=await api('GET','/v1/relay/ports');
          for(const m of maps) rows.push(row(m.tub||m.name,'Shebang Services','Stop forwarding '+m.address+'?',()=>api('PUT','/v1/relay/settings',{kind:'unpublish',name:m.name,protocol:m.protocol}),m.protocol.toUpperCase()+' · '+m.address));
        }
        if(!hostedOnly)for(const m of /** @type {RelayMember[]} */ (s.privateKind==='join'?[s.member]:s.members)) {
          for(const r of m.routes) {
            const spec=r.type+':'+r.remotePort+':'+r.localPort;
            rows.push(row(m.name,'Private node','Forwarding stops for this port only.',()=>api('PUT','/v1/relay/settings',{kind:'unmap',name:m.name,routes:spec}),r.type.toUpperCase()+' · '+r.remotePort+' → '+r.localPort,false));
          }
        }
      } else {
        const apps=await api('GET','/v1/relay/apps');
        if(service==='inbox' && apps.some((/** @type {{hosted:boolean,usage?:{inboxes?:number}}} */ a)=>a.hosted&&a.usage?.inboxes===undefined))
          throw new Error('Inbox usage unavailable.');
        if(service==='email'){
          for(const app of apps) if(app.services.includes('email')&&(!hostedOnly||app.hosted)){
            const provider=app.hosted?'Shebang':app.provider;
            if(provider)rows.push(row(app.name,provider+(app.hosted&&app.usage?.emails24h!==undefined?' · '+details(app.usage):'')));
          }
        } else for(const app of apps) if((!hostedOnly||app.hosted)&&(service==='inbox'?app.usage?.inboxes>0:app.services.includes(service))){
          const scope=app.hosted?'all':service;
          const info=app.hosted?'Shebang Services':'Private relay';
          const words=(app.hosted?'Revoke the shared credential for '+app.services.join(' and ').toUpperCase()+'?':'Revoke '+title+' access?')+' Redeploy to request access again.';
          rows.push(row(app.name,info,words,()=>api('DELETE',`/v1/relay/apps/${encodeURIComponent(app.name)}/${scope}?grant=${encodeURIComponent(app.grant)}`),details(app.usage)));
        }
      }
      body.replaceChildren(...rows);
      if(!rows.length)body.append(h('p',{class:'muted small'},'No apps connected.'));
    }catch(e){body.replaceChildren(errorBox(e),btn('refresh','Retry',{onclick:load}));}
  }
  void load();
  return d;
}

/** @param {HTMLInputElement} address @param {HTMLElement} field */
function meshDirectory(address,field){
  const list=h('div',{class:'mesh-picker'},pending('Checking your heads'));
  const manual=h('details',{class:'relay-details'},h('summary',{},'Set up manually'),field);
  const root=h('div',{},list,manual);
  const fallback=()=>{list.replaceChildren(h('p',{class:'muted small'},'No other mesh heads available.'));};
  api('GET','/v1/relay/settings').then((/** @type {RelayView} */ s)=>{
    const heads=s.directory?.meshHeads||[];
    if(!heads.length)return fallback();
    list.replaceChildren(headPicker(heads,head=>{address.value=head.host;manual.open=false;}));
  }).catch(fallback);
  manual.ontoggle=()=>{if(manual.open)list.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'));};
  address.oninvalid=()=>{manual.open=true;};
  return root;
}

/**
 * @typedef {{name:string,host:string,control?:number,routes:{type:string,remotePort:number,localPort:number}[]}} RelayMember
 * @typedef {{web?:{domain:string,labels?:string[],max?:number},ports?:{port:number,limit:number,protocol:string},mqtt?:number,turn?:number}} ShareRules
 * @typedef {{id:string,name?:string,avatar?:string,access:string,rules?:ShareRules,expires:number,online?:boolean,connected?:number}} ShareGrant
 * @typedef {{sharing?:boolean,managed?:Record<string,{tub:string}>,usage?:Record<string,{web:number,ports:number,clients:number,published:number,issued:number,turn?:number}>,shareDomains?:string[],shareTargets?:{tub:string,port:number}[],forwards?:Record<string,{tub:string,port:number}>,kind?:string,privateKind?:string,hostedPorts?:boolean,configured?:string[],switches?:Record<string,boolean>,directory?:{unavailable?:boolean,connect?:boolean,shares?:ShareGrant[],shared?:{name:string,avatar?:string,access:string,rules?:ShareRules},heads?:AvailableHead[],meshHeads?:AvailableHead[],pending?:{id:string,host:string,ready:boolean,service?:string}},beta:boolean,tls:boolean,ip?:string,member?:RelayMember,members:RelayMember[],invitation?:RelayMember & {approval:string},relayName?:string,targets:string[]}} RelayView
 * What apps can use besides the web: each is one row, and pressing it opens its apps and where it runs.
 * @param {Instance} inst
 */
function relayCard(inst) {
  const f = fold('grid', 'App services');
  const root = h('div',{class:'relay-grid'},pending('Checking services'));
  /** @type {HTMLDialogElement|undefined} */
  let modal;
  let editing='';
  // The answer being looked at, kept while the popup is drawn again.
  let picked='';
  const dismiss=()=>{modal?.close();modal=undefined;editing='';picked='';};
  const note = (/** @type {string} */ text) => h('p',{class:'muted small'},text);
  const field = (/** @type {string} */ title, /** @type {HTMLElement} */ input) => h('label',{class:'field'},h('span',{},title),input);
  const input = (/** @type {string} */ placeholder, value = '') => h('input',{type:'text',placeholder,value,autocomplete:'off',spellcheck:false});
  const routes = (/** @type {RelayMember} */ m) => m.routes.map(r => [r.type,r.remotePort,r.localPort].join(':')).join(' ');
  const error = h('div',{role:'alert'});
  let saving = false, drawn = 0, watching = 0;
  /** @param {Record<string,unknown>} data @param {string} act @param {string | (Node | string)[]} words @param {Headline} [title] */
  async function save(data,act,words,title=act) {
    if (saving || (words && !await confirmDialog({title,words,act,danger:data.kind==='remove'}))) return;
    saving = true;
    root.inert = true;
    error.replaceChildren(...(data.kind==='pair'?[]:[pending('Applying relay settings')]));
    try {
      const state = data.kind==='claim' ? await api('POST','/v1/relay/sharing',data) : await api('PUT','/v1/relay/settings',{...(editing?{service:editing}:{}),...data});
      if (state) {
        error.replaceChildren();
        dismiss();
        draw(state);
        if (!state.directory?.pending) toast(data.kind==='pair'?'Connected to '+data.host:'Relay settings saved');
      }
    } catch (err) { error.replaceChildren(errorBox(err)); }
    finally { saving = false; root.inert = false; }
  }
  /** The other machine answers by itself, so look for it while someone is here. @param {{id:string,host:string}} request */
  function watch(request) {
    clearTimeout(watching);
    watching=setTimeout(async()=>{
      if(!root.isConnected) return;
      const state=document.hidden||saving?undefined:await api('GET','/v1/relay/settings').catch(()=>undefined);
      if(!state || saving || state.directory?.unavailable || state.directory?.pending?.id===request.id) return watch(request);
      const open=!!modal;
      dismiss();
      draw(state);
      if(state.privateKind==='join') toast('Connected to '+request.host);
      else if(open) toast('Stopped connecting to '+request.host);
    },6000);
  }
  /** @param {RelayView} s @param {string|null} [pick] */
  function draw(s,pick) {
    // A saved hosted selection is dormant until the account can use it again.
    if(!s.beta || !inst.services?.agreed){
      const hiddenBroker=s.kind==='shebang';
      const hiddenPorts=s.hostedPorts || !s.privateKind;
      s={...s,beta:false,hostedPorts:false,relayName:undefined,targets:[],
        kind:hiddenBroker?undefined:s.kind,
        configured:s.configured?.filter(key=>key==='ports'?!hiddenPorts:!hiddenBroker)};
    }
    const directory = s.directory;
    const heads = directory?.heads || [];
    const request = directory?.pending;
    const flags = s.switches || {mqtt:!!s.kind,turn:!!s.kind,ports:!!s.kind};
    /** @param {string} service @param {string} title */
    const toggle = (service,title) => {
      const enabled=!!flags[service];
      const sw=h('input',{type:'checkbox',role:'switch',class:'switch','aria-label':title,checked:enabled});
      sw.onchange=()=>{
        sw.checked=enabled;
        const words=service==='ports'
          ? (s.privateKind || s.relayName ? enabled ? 'TCP and UDP forwarding stops. Mappings stay saved.' : 'Resuming TCP and UDP forwarding may expose ports publicly.' : '')
          : s.privateKind==='own' ? 'This changes '+title+' for all nodes. The broker may briefly disconnect.'
          : enabled && s.kind ? 'New deployments requiring '+title+' will be blocked. Existing remote connections continue.' : '';
        void save({kind:'toggle',service,enabled:!enabled},(enabled?'Turn off ':'Turn on ')+title,words);
      };
      return sw;
    };
    /** @type {(keyof typeof PLACES)[]} */
    const choices = [...(s.beta ? /** @type {const} */ (['shebang']) : []), 'own', 'join'];
    const form = h('div',{class:'relay-form'});
    const guest = s.privateKind==='join' && /^guest-/.test(s.member?.name??'');
    const link = (/** @type {string} */ href, /** @type {string} */ words) => h('div',{class:'row'},h('a',{class:'btn btn-small',href,onclick:dismiss},words));
    const act = (/** @type {string} */ label, /** @type {() => void} */ fn) => h('div',{class:'row'},btn('check',label,{class:'btn btn-primary btn-small',onclick:fn}));
    const again = () => btn('refresh','Check again',{class:'btn btn-small',onclick:load});
    const entry = (/** @type {string} */ glyph, /** @type {string} */ name, /** @type {string} */ line, /** @type {Node[]} */ ...acts) => h('div',{class:'grant-row'},icon(glyph,22),
      h('div',{class:'grant-info'},h('strong',{},name),h('small',{},line)),acts.length>1?h('div',{class:'grant-acts'},acts):acts);
    const mapped = (/** @type {RelayMember} */ m) => m.routes.map(r=>r.type.toUpperCase()+' '+r.remotePort+' → '+r.localPort).join(' · ');

    /** Shebang runs it. @param {string | undefined} now */
    const onShebang = (now) => {
      if (editing!=='ports') {
        if (now==='shebang') return;
        if (now) form.append(note('Apps switch to Shebang the next time you deploy them.'));
        form.append(act('Use Shebang',()=>save({kind:'shebang'},'Use Shebang','')));
        return;
      }
      if (!s.relayName) return void form.append(note('Connect a tubs.dev address first to use Port relay.'),link('#/settings/public','Open Web addresses'));
      if (now!=='shebang') return void form.append(act('Use Shebang',()=>save({kind:'shebang'},'Use Shebang','')));
      const list = h('div',{class:'grant-list'},pending('Checking ports'));
      form.append(list);
      api('GET','/v1/relay/ports').then((/** @type {{name:string,protocol:string,address:string,service:string}[]} */ items)=>{
        list.replaceChildren(...items.map(p=>entry('route',p.name,p.protocol.toUpperCase()+' · '+p.address+' → '+p.service,
          btn('x','Remove',{class:'btn btn-small',onclick:()=>save({kind:'unpublish',name:p.name,protocol:p.protocol},'Remove port','Forwarding stops.',['Remove port',p.address])}))));
        if (!items.length) list.replaceWith(note('No ports open yet.'));
        if (!flags.ports) return void form.append(note('Turn on Port relay to open a port.'));
        if (!s.targets.length) return void form.append(note('Only public tubs without sign-in can open ports. You have none yet.'));
        const label = input('game');
        const protocol = h('select',{},...['tcp','udp'].map(k=>h('option',{value:k},k.toUpperCase())));
        const tub = h('select',{},...s.targets.map(k=>h('option',{value:k},k)));
        const port = h('input',{type:'number',min:1,max:65535,placeholder:'25565'});
        const add = [field('Name',label),field('Tub',tub),field('Container port',port),field('Protocol',protocol),
          act('Open port',()=>save({kind:'publish',name:label.value.trim(),protocol:protocol.value,tub:tub.value,port:Number(port.value)},'Open port',
            ['Anyone can reach it, ',notable('without web sign-in'),'.'],['Open port',tub.value+' '+port.value+'/'+protocol.value.toUpperCase()]))];
        if (items.length) form.append(h('details',{class:'relay-details'},h('summary',{},'Open another port'),h('div',{class:'relay-form'},add)));
        else form.append(...add);
      }).catch(err=>list.replaceChildren(errorBox(err)));
    };

    /** This machine runs it. @param {string | undefined} now */
    const onThis = (now) => {
      if (s.privateKind==='join') {
        form.append(note('This Tubs uses '+(s.member?.host??'another machine')+'. Disconnect from it before hosting here.'));
        if (guest) form.append(link('#/fleet/sharing','Open Sharing'));
        return;
      }
      const isPorts=editing==='ports';
      const instructions=[
        'Set up '+(isPorts?'Port relay':'MQTT and TURN')+' locally on the server running my Tubs dashboard at '+location.host+'.',
        'Identify the correct Tubs instance and read /opt/tubd/guide/relay.md in its tubd container. Check existing services, public IPv4, DNS, NAT and port conflicts before making changes.',
        'Reuse the existing private head if present. Otherwise confirm the DNS name, install a matching renewable TLS certificate in .tubd/relay and protect the private key.',
        isPorts?'Use TCP 8443. Confirm each node, control port and TCP or UDP mapping with me before exposing it.':'Use TCP 8443 and 8883, TCP and UDP 3478 and UDP 49160–49259. Confirm firewall changes with me first.',
        'Use relay.configure with kind own and service '+(isPorts?'ports':'broker')+'. Keep the dashboard private, preserve unrelated services and never paste secrets into chat.',
        isPorts?'Test each approved mapping externally and report how to revoke it.':'Verify MQTT authentication and a real TURN allocation externally. Report endpoints and certificate renewal.'
      ].join('\n');
      const prompt=h('textarea',{class:'local-setup-prompt',readOnly:true,rows:12,'aria-label':'Local setup prompt'},instructions);
      const seen=h('details',{class:'relay-details'},h('summary',{},'See the prompt'),prompt);
      const copy=async()=>{
        try{await navigator.clipboard.writeText(instructions);toast('Copied. Paste it into your agent’s chat.');}
        catch{seen.open=true;prompt.focus();prompt.select();toast('Select and copy the prompt.');}
      };
      if (!s.privateKind) return void form.append(note('Your agent sets this up. This machine needs a domain name, a public IP and open ports.'),act('Copy setup prompt',copy),seen);
      form.append(h('div',{class:'grant-list'},
        s.members.map(m=>entry('server',m.name,mapped(m)||'No ports',
          btn('x','Revoke',{class:'btn btn-small',onclick:()=>save({kind:'remove',name:m.name},'Revoke','Disconnects it and removes its grants.',['Revoke',m.name])})))));
      if (!s.members.length) form.replaceChildren(note('No other Tubs use this machine yet.'));
      if (!isPorts && now!=='own') form.append(act('Use this machine',()=>save({kind:'own'},'Use this machine','Apps switch the next time you deploy them. Current connections may drop for a moment.')));
      form.append(h('details',{class:'relay-details'},h('summary',{},'Change this setup'),
        h('div',{class:'relay-form'},h('div',{class:'row'},btn('copy','Copy setup prompt',{class:'btn btn-small',onclick:copy}),again()),seen)));
    };

    /** Another Tubs runs it. @param {string | undefined} now */
    const onAnother = (now) => {
      const invite = s.invitation;
      const m = invite || s.member;
      if (s.privateKind==='own') return void form.append(note('This machine already hosts the service. Remove it before using another host.'));
      if (m && (invite || s.privateKind)) {
        const opens=mapped(m);
        form.append(h('div',{class:'grant-list'},entry('server',m.host,(invite?'Joins as ':'Joined as ')+m.name+' · '+(opens||'No ports'))));
        if (invite || (now!=='join' && (editing!=='ports' || opens))) form.append(act(invite?'Join':'Use this machine',()=>save({kind:'join',approval:invite?.approval},invite?'Join':'Use',
          ['Public to local ports for ',m.name,': ',notable(routes(m)||'none'),'.'],[invite?'Join':'Use',m.host])));
        else if (editing==='ports' && !opens) form.append(note('Its owner opens ports for you there.'));
        if (guest) form.append(link('#/fleet/sharing','Open Sharing'));
        return;
      }
      if (request) {
        return void form.append(h('div',{class:'place-wait'},h('strong',{},'Connecting to '+request.host),
          note('This usually finishes within a minute. You can close this window.'),
          request.ready?null:h('p',{class:'muted small'},'If ',notable(request.host),' runs an older Tubs version, approve request ',notable(request.id.slice(-6)),' in App services there.')),
          h('div',{class:'row'},btn('x','Cancel connection',{class:'btn btn-small',onclick:()=>save({kind:'cancel'},'Cancel connection','')})));
      }
      const code = h('input',{type:'password',autocomplete:'off',maxlength:64,'aria-label':'Connect code'});
      const byCode = directory?.connect
        ? [field('Connect code',code),act('Connect',()=>{
            if(!code.value.trim())return code.focus();
            void save({kind:'claim',code:code.value.trim()},'Connect','');
          }),note('Your traffic goes through their server. Only use a code from someone you trust.')]
        : [note('Turn on Shebang Connect to use a code.'),link('#/settings/services','Open Shebang services')];
      if (heads.length) {
        let selected=heads[0];
        const connect=btn('check','Connect',{class:'btn btn-primary btn-small',disabled:true,onclick:async()=>{
          // It can take half a minute, so it shows where the person is looking.
          list.inert=true;
          row.replaceChildren(pending('Connecting to '+selected.name));
          await save({kind:'pair',peer:selected.id,host:selected.host},'Connect','');
          list.inert=false;
          row.replaceChildren(connect);
        }});
        const row=h('div',{class:'row'},connect);
        const list=headPicker(heads,head=>{selected=head;connect.disabled=false;});
        form.append(list,row);
        if (editing==='ports') form.append(note('Connecting won’t open any ports. Open them on the other machine.'));
        form.append(h('details',{class:'relay-details'},h('summary',{},'Use a Connect code'),h('div',{class:'relay-form'},byCode)));
      } else if (directory?.unavailable) form.append(note('Could not reach your other Tubs. Try again.'),h('div',{class:'row'},again()));
      else form.append(note('None of your other Tubs can host this yet.'),...byCode);
      form.append(h('details',{class:'relay-details'},h('summary',{},'Use SSH'),h('div',{class:'relay-form'},
        note('Copy the host’s node export to .tubd/relay/pending.json (owner read only). Check again.'),h('div',{class:'row'},again()))));
    };
    const configured=(/** @type {string} */ key)=>key==='broker' ? (s.configured?.some(k=>k==='mqtt'||k==='turn') ?? !!s.kind) : (s.configured?.includes(key) ?? !!s.kind);
    const hostedPorts=s.hostedPorts??(configured('ports') && !!s.relayName && !s.privateKind);
    const privateHost = s.kind !== 'shebang' && s.member?.host;
    /** @param {string} key @param {string} title */
    function configure(key,title){
      editing=key;
      const now=!configured(key)?undefined:key!=='ports'?s.kind:hostedPorts?'shebang':s.privateKind;
      // Something waiting for an answer comes first, then what is in use.
      const pick=picked || (s.invitation || (request && !s.privateKind) ? 'join' : now ?? '');
      const display=(/** @type {string} */ kind)=>{
        picked=kind;
        error.replaceChildren();
        form.replaceChildren();
        if(kind) ({shebang:onShebang,own:onThis,join:onAnother})[/** @type {keyof typeof PLACES} */ (kind)](now);
      };
      modal=dialog(()=>[
        headline([title,key==='ports'?'Where should this run?':'Where should these run?']),
        h('div',{class:'relay-provider'},placePicker('relay-place',choices,pick,now,display),form),
        error,
      ]);
      modal.classList.add('relay-dialog','place-dialog');
      const opened=modal;
      modal.addEventListener('close',()=>{if(opened===modal){modal=undefined;editing='';picked='';root.append(error);}});
      display(pick);
    }
    const host=s.privateKind==='own'?inst.name||'This machine':s.member?.host||'Not set up';
    /** @param {'mqtt'|'turn'|'ports'} key @param {string} title @param {string} logo @param {string[]} endpoints */
    const service=(key,title,logo,endpoints)=>{
      const group=key==='ports'?'ports':'broker', groupTitle=key==='ports'?'Port relay':'MQTT and TURN';
      const mark=h('img',{src:'/brands/'+logo+'.svg',width:32,height:32,alt:''});
      const line=key==='ports'&&configured('ports')&&!flags.ports?'Paused. Your ports are saved.':SERVICE_LINES[key];
      if(!configured(group)) return serviceRow(key,mark,title,line,
        btn('plus','Set up',{class:'btn btn-small service-setup','aria-label':'Set up '+title,onclick:()=>configure(group,groupTitle)}));
      const hosted=key==='ports'?hostedPorts:s.kind==='shebang';
      const open=()=>{
        const request='relay: ['+key+']';
        const d=relayAppDialog(key,title,s,load,false,h('div',{class:'service-about'},
          serviceHost(hosted?shebangMark(28):s.privateKind==='own'?dashboardMark(inst.profile):null,hosted?'Shebang':host,
            btn('gear','Configure',{class:'btn btn-small service-setup',onclick:()=>{d.close();configure(group,groupTitle);}})),
          endpoints.length?h('details',{class:'relay-details'},h('summary',{},'Connection details'),
            endpoints.map(value=>h('code',{},value)),note('Request this service in tub.yaml'),
            h('div',{class:'row'},h('code',{},request),iconBtn('copy','Copy '+title+' request',{onclick:async()=>{
              try { await navigator.clipboard.writeText(request); toast('Copied'); }
              catch { toast('Select the request to copy it.', 'bad'); }
            }}))):null));
      };
      return serviceRow(key,mark,title,line,toggle(key,title),open);
    };
    const mqtt=service('mqtt','MQTT','mqtt',privateHost
      ? ['mqtts://'+privateHost+':8883','wss://'+privateHost+':8443/mqtt'] : ['MQTT_URL','MQTT_WS_URL','MQTT_TOPIC_PREFIX']);
    const turn=service('turn','TURN','webrtc',privateHost
      ? ['turn:'+privateHost+':3478 · TCP / UDP','https://'+privateHost+':8443/v1/turn/credentials'] : ['SHEBANG_TURN_URL']);
    const port=service('ports','Port relay','portrelay',[]);
    // Mail credentials and provider settings belong to the individual tub.
    const email=serviceRow('email',h('img',{src:'/brands/email.svg',width:32,height:32,alt:''}),'Email',SERVICE_LINES.email,null,
      ()=>void relayAppDialog('email','Email',undefined,undefined,false));
    const waiting=request?[identityCard(null,'Connecting to '+request.host,'',
        btn('route','View',{class:'btn btn-small',onclick:()=>request.service==='ports'?configure('ports','Port relay'):configure('broker','MQTT and TURN')}))]:[];
    if (request) watch(request);
    f.status('','off');
    root.replaceChildren(...waiting,h('div',{class:'svc-incs'},mqtt.el,turn.el,port.el,email.el),error);
    const seq=++drawn;
    void api('GET','/v1/relay/apps').then((/** @type {{hosted:boolean,provider?:string,services:string[]}[]} */ apps)=>{
      if(seq!==drawn)return;
      const using=(/** @type {string} */ key)=>apps.filter(a=>a.services.includes(key));
      if(configured('broker')){mqtt.reading(using('mqtt').length,'app');turn.reading(using('turn').length,'app');}
      email.reading(using('email').filter(a=>a.hosted||a.provider).length,'app');
    }).catch(()=>{});
    if(configured('ports')){
      const own=(s.privateKind==='join'?s.member?[s.member]:[]:s.members).reduce((n,m)=>n+m.routes.length,0);
      port.reading(own,'port');
      if(s.relayName)void api('GET','/v1/relay/ports').then((/** @type {unknown[]} */ maps)=>{if(seq===drawn)port.reading(own+maps.length,'port');}).catch(()=>{});
    }
    if(editing)configure(editing,editing==='ports'?'Port relay':'MQTT and TURN');
  }
  async function load() {
    try {
      const state=await api('GET','/v1/relay/settings');
      if(modal){const key=editing,kind=picked;dismiss();editing=key;picked=kind;}
      draw(state);
    }
    catch(err) { if(modal)error.replaceChildren(errorBox(err));else root.replaceChildren(errorBox(err),btn('refresh','Retry',{onclick:load})); }
  }
  const prompt = [
    'Set up a private Tubs relay for my fleet. This dashboard is at ' + location.origin + '.',
    'Identify my public Linux server, DNS name, Tubs nodes and which TCP or UDP ports I want exposed. Ask for missing details and confirm public mappings before opening anything.',
    'Use the same Tubs image on head and nodes. Read /opt/tubd/guide/relay.md inside tubd and follow it for TLS, firewall rules, the mesh head, MQTT, TURN and port forwarding.',
    'Keep the dashboard private. Pipe relay export over SSH into .tubd/relay/pending.json on the target node (directory mode 700, file mode 600). Let the owner review the host and ports in App services before joining. Never paste secrets into chat. Leave existing deployments alone.',
    'Verify each service from outside the head, test isolation, and report endpoints, renewal and rollback steps.',
  ].join('\n');
  f.body.append(root, moreRows('Run your own server', '',
    h('p', { class: 'muted small' }, 'Use a server with a public IP for your fleet’s mesh, MQTT, TURN and TCP or UDP ports. Your agent can set it up and connect your nodes.'),
    h('div', { class: 'row' }, btn('copy', 'Copy setup prompt', { class: 'btn', onclick: async () => {
      try {
        await navigator.clipboard.writeText(prompt);
        toast('Copied. Paste it into your agent’s chat.');
      } catch {
        toast('Open the prompt below to copy it manually.', 'bad');
      }
    } })),
    h('details', { class: 'alt section' }, h('summary', {}, 'See the prompt'), h('pre', { class: 'logs agent-prompt', tabindex: '0' }, prompt))));
  root.addEventListener('sharingchange',load);
  void load();
  return f.el;
}

// Keep only a short-lived navigation hint. Registration never enables sharing.
let returningToConnect = false;
async function registerConnect() {
  if (!await confirmDialog({ title: 'Sign in with Shebang', icon: 'user', act: 'Sign in',
    words: 'Register this instance, then return here to enable Connect.' })) return;
  if (!shebangHere()) return toast('Open the HTTPS dashboard to sign in with Shebang.', 'bad');
  try { sessionStorage.setItem('connect-sign-in', String(Date.now())); } catch {}
  location.assign('/v1/owner/shebang/start?' + new URLSearchParams({ mode: 'login', origin: location.origin }));
}

/** @param {HTMLDetailsElement} services @param {boolean} linked */
function connectService(services, linked, connected = true) {
  const root = h('div', { class: 'connect-card', dataset: { service: 'connect' } });
  const error = h('div', { role: 'alert' });
  const manage = h('a', { class: 'btn btn-small', href: sherlockOrigin + '/account', target: '_blank', rel: 'noopener noreferrer' },
    'Manage devices', icon('external', 14));
  let busy = false;
  /** @param {Pick<RelayView, 'directory'>} state */
  function draw({ directory }) {
    const on = !!directory?.connect;
    const unavailable = !!directory?.unavailable;
    const toggle = h('input', { type: 'checkbox', class: 'switch', role: 'switch', 'aria-label': 'Shebang Connect',
      checked: on, disabled: !connected || unavailable, onchange: () => {
        toggle.checked = on;
        if (!directory) return linked ? registerConnect() : linkDialog();
        void change(!on);
      } });
    const detail = unavailable ? 'Could not reach your Shebang account.' : on ?
      'This instance is listed on your Shebang account. Your other instances can use its relays without a code.' :
      'Use your other heads and share relays and mesh tunnels.';
    const actions = unavailable ? [btn('refresh', 'Retry', { class: 'btn btn-small', onclick: load })] : directory ? [manage] : [];
    root.replaceChildren(identityCard(h('img', { src: '/brands/connect.svg', alt: '', width: 28, height: 28 }), 'Shebang Connect', detail, ...actions, toggle), error);
  }
  /** @param {boolean} enabled */
  async function change(enabled) {
    if (busy || !await confirmDialog({
      title: enabled ? 'Enable Shebang Connect?' : 'Turn off Shebang Connect?',
      act: enabled ? 'Enable' : 'Turn off', danger: !enabled,
      words: enabled ? 'Your account lists this instance and picture. Your other connected instances can join without approval. Public ports need permission.' :
        'Hides this instance and revokes all codes and guest access. Your connected nodes stay.'
    })) return;
    busy = true;
    root.inert = true;
    error.replaceChildren(pending('Updating Shebang Connect…'));
    try {
      const result = await api('PUT', '/v1/relay/settings', { kind: 'connect', enabled });
      error.replaceChildren();
      draw(result);
      services.closest('.sec-stage')?.querySelector('.relay-grid:not(.sharing-grid)')?.dispatchEvent(new Event('sharingchange'));
    } catch (e) {
      if (linked && e instanceof Error && /sign in with shebang again/i.test(e.message)) void registerConnect();
      else error.replaceChildren(errorBox(e));
    } finally { busy = false; root.inert = false; }
  }
  async function load() {
    if (!services.open || busy) return;
    busy = true;
    root.replaceChildren(pending('Checking Shebang Connect'));
    try {
      const returning = returningToConnect && linked;
      returningToConnect = false;
      let state = await api('GET', '/v1/relay/settings');
      // The login callback registers in the background. Wait for its reply.
      for (let i = 0; returning && !state.directory && i < 5 && services.open; i++) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        state = await api('GET', '/v1/relay/settings');
      }
      error.replaceChildren();
      if (returning && !state.directory) error.textContent = 'Registration did not finish. Check the connection to Shebang services and try again.';
      draw(state);
    }
    catch (e) { root.replaceChildren(errorBox(e), btn('refresh', 'Retry', { onclick: load })); }
    finally { busy = false; }
  }
  if (!connected) { draw({}); return root; }
  services.addEventListener('toggle', load);
  void load();
  return root;
}

/** @param {RelayView} s @param {(data:Record<string,unknown>,act?:string,words?:string | (Node | string)[],title?:Headline)=>Promise<void>} save */
function friendAddresses(s,save){
  const shared=s.directory?.shared, web=shared?.rules?.web,peer=s.member?.name;
  if(!shared||!web||!peer?.match(/^guest-[a-z2-7]{20}$/))return null;
  const labels=web.labels??[], max=web.max??labels.length;
  const root=h('div',{class:'friend-addresses'},h('div',{class:'relay-heading'},h('strong',{class:'friend-name'},accountPortrait(shared.avatar),web.domain),
    h('span',{class:'tag'},labels.length+' / '+max+' subdomains')),
    h('p',{class:'muted small'},'Proxied through '+shared.name+' · '+s.member?.host+'. The owner can see traffic. Only public tubs without an access gate are eligible.'));
  if(labels.length<max){
    const label=h('input',{type:'text',required:true,placeholder:'notes',maxlength:63,autocomplete:'off',spellcheck:false,'aria-label':'Subdomain',pattern:'[a-zA-Z0-9](?:[a-zA-Z0-9\\-]{0,61}[a-zA-Z0-9])?'});
    root.append(h('form',{class:'share-actions',onsubmit:(/** @type {SubmitEvent} */e)=>{
      e.preventDefault();
      void save({kind:'addAddress',peer,hostname:label.value.trim().toLowerCase()+'.'+web.domain});
    }},h('label',{class:'address-input'},label,h('span',{},'.'+web.domain)),h('button',{class:'btn btn-small btn-primary',type:'submit'},icon('plus',16),'Add subdomain')));
  }
  for(const name of labels){
    const hostname=name+'.'+web.domain,current=s.forwards?.['web:'+hostname];
    const managed=s.managed?.[hostname];
    if(managed){
      root.append(h('div',{class:'friend-host'},h('div',{class:'relay-heading'},h('strong',{},hostname),
        h('a',{class:'btn btn-small',href:'#/tub/'+encodeURIComponent(managed.tub)+'/services'},'Manage in '+managed.tub))));
      continue;
    }
    const tub=h('select',{'aria-label':'Destination tub'},h('option',{value:''},'Choose a public tub'),
      [...new Set(s.shareTargets?.map(t=>t.tub))].map(t=>h('option',{value:t,selected:current?.tub===t},t)));
    const data={peer,hostname,channel:'web'};
    root.append(h('div',{class:'friend-host'},h('div',{class:'relay-heading'},
      current?h('a',{href:'https://'+hostname,target:'_blank',rel:'noopener noreferrer'},hostname):h('strong',{},hostname),
      btn('x','Delete',{class:'btn btn-small btn-danger',onclick:()=>save({kind:'deleteAddress',peer,hostname},'Delete','Forwarding ends and the name becomes available.',['Delete subdomain',hostname])})),
      h('div',{class:'share-actions'},tub,btn('route',current?'Change app':'Publish',{class:'btn btn-small',onclick:()=>{
        if(!tub.value)return tub.focus();
        void save({...data,kind:'forward',tub:tub.value},'Publish',['Anyone can open it at ',notable('https://'+hostname),'.'],['Publish',tub.value]);
      }}),current?btn('x','Stop',{class:'btn btn-small',onclick:()=>save({...data,kind:'forward',tub:''})}):null)));
  }
  return root;
}

/** @param {string} domain @param {string} name @param {string|undefined} avatar @param {number} used @param {number} max @param {boolean} [off] */
function sharedProxyRow(domain,name,avatar,used,max,off){
  return h('div',{class:'tunnel-row shared-proxy'},h('div',{class:'tunnel'},
    accountPortrait(avatar),h('div',{class:'tunnel-main'},
      h('div',{class:'tunnel-domain'},domain),
      h('div',{class:'tunnel-state'},h('span',{class:'muted'},name+' · '+(off?'Sharing is off':used+' of '+max+' addresses used'))))));
}

function incomingProxyRows(){
  const root=h('div',{class:'shared-proxies'});
  root.addEventListener('refreshshares',()=>void api('GET','/v1/relay/settings').then((/** @type {RelayView} */ state)=>{
    lentAddresses.clear();
    for(const g of state.directory?.shares??[])if(g.connected&&g.rules?.web?.labels?.length)lentAddresses.set(g.rules.web.domain,(lentAddresses.get(g.rules.web.domain)??0)+g.rules.web.labels.length);
    root.replaceChildren(...(state.directory?.shares??[]).flatMap(g=>{
      const web=g.rules?.web;
      if(!g.connected||!web?.labels?.length)return [];
      return [sharedProxyRow(web.domain,g.name||'Shared domain',g.avatar,web.labels.length,web.max??web.labels.length,state.sharing===false)];
    }));
  }).catch(()=>{}));
  return root;
}

/** @param {boolean} open */
function sharingCard(open) {
  const f=fold('share','Sharing',open);
  const pic=banner(f,'ducks');
  const root=h('div',{class:'relay-grid sharing-grid'},pending('Checking Shebang Connect'));
  f.body.append(root);
  const note=(/** @type {string} */ text)=>h('p',{class:'muted small'},text);
  const error=h('div',{role:'alert'});
  /** @param {{access:string,rules?:ShareRules}} item */
  function summary(item) {
    const r=item.rules;
    if(!r) return item.access==='both'?'MQTT & TURN':item.access.toUpperCase();
    return [r.web&&r.web.domain+' · '+(r.web.labels?.length??0)+' / '+(r.web.max??r.web.labels?.length)+' subdomains',r.mqtt&&'MQTT · '+r.mqtt+' clients',
      r.turn&&'TURN · '+r.turn+'/hour',r.ports&&r.ports.protocol.toUpperCase()+' :'+r.ports.port+' · '+r.ports.limit+' connections'].filter(Boolean).join('  /  ');
  }
  let busy=false,version=0;
  /** @type {number|undefined} */
  let timer;
  /** @param {RelayView} state @param {ShareGrant} [grant] */
  function editor(state,grant) {
    const r=grant?.rules??{};
    const domains=state.shareDomains??[];
    const ready=state.directory?.connect && state.privateKind==='own';
    dialog(close=>{
      const number=(/** @type {string} */ name,/** @type {number} */ value,/** @type {number} */ max,min=1)=>
        h('input',{type:'number',min,max,value,required:true,'aria-label':name});
      const field=(/** @type {string} */ name,/** @type {HTMLElement} */ input)=>h('label',{class:'field'},h('span',{},name),input);
      const quota=number('Subdomain limit',r.web?.max??Math.max(3,r.web?.labels?.length??0),50);
      const domain=h('select',{required:true,'aria-label':'Shared domain'},domains.length?
        domains.map(d=>h('option',{value:d,selected:r.web?.domain===d},d)):h('option',{value:''},'No domains available'));
      const preview=h('div',{class:'address-preview muted small'},domains.length?null:h('a',{href:'#/settings/public',onclick:()=>close()},'Connect a domain in Web addresses'));
      const port=number('Public port',r.ports?.port??25565,65535,1024);

      const portLimit=number('Port connections',r.ports?.limit??10,500);
      const mqtt=number('MQTT clients',r.mqtt??10,1000);
      const turn=number('TURN credentials per hour',r.turn??60,10000);
      const protocol=h('select',{'aria-label':'Protocol'},['tcp','udp'].map(k=>h('option',{value:k,selected:r.ports?.protocol===k},k.toUpperCase())));
      const submit=btn('check',grant?'Save':'Create',{type:'submit',class:'btn btn-primary'});
      const warn=h('div',{role:'alert',class:'muted small'});
      /** @type {Record<string, HTMLInputElement>} */
      const switches={};
      function update(){
        submit.disabled=!Object.values(switches).some(v=>v.checked);
        if(switches.web?.checked&&!domain.value)submit.disabled=true;
        warn.textContent=switches.ports?.checked?'Allow this port through your firewall. Changes may briefly interrupt broker connections.':'';
      }
      /** @param {string} key @param {string} name @param {string} logo @param {string} description @param {boolean} checked @param {HTMLElement[]} inputs */
      function row(key,name,logo,description,checked,inputs){
        const fields=h('fieldset',{class:'share-fields',hidden:!checked,disabled:!checked},inputs);
        const sw=h('input',{type:'checkbox',role:'switch',class:'switch','aria-label':name,checked});
        switches[key]=sw;
        sw.onchange=()=>{fields.hidden=fields.disabled=!sw.checked;update();};
        return h('div',{class:'share-option'},h('label',{class:'share-choice'},key==='web'?icon('globe',25):h('img',{src:'/brands/'+logo+'.svg',width:25,height:25,alt:''}),
          h('span',{},h('strong',{},name),h('small',{},description)),sw),fields);
      }
      const options=[
        row('web','Web address','globe','Your friend chooses subdomains. Traffic passes through your server.',!!r.web,
          [field('Domain',domain),field('Subdomain limit',quota),preview]),
        h('div',{class:'share-broker'},h('strong',{},'MQTT & TURN'),
          row('mqtt','MQTT','mqtt',state.switches?.mqtt?'Publish and subscribe to messages.':'Paused until MQTT is switched on.',!!r.mqtt||['mqtt','both'].includes(grant?.access??''),[field('Simultaneous clients',mqtt)]),
          row('turn','TURN','webrtc',state.switches?.turn?'Relay WebRTC calls.':'Paused until TURN is switched on.',!!r.turn||['turn','both'].includes(grant?.access??''),[field('Credentials/hour',turn)])),
        row('ports','Port relay','portrelay','Forward TCP or UDP to a friend’s tub.',!!r.ports,[field('Protocol',protocol),field('Public port',port),field('Max connections',portLimit)])];
      update();
      const form=h('form',{class:'share-editor',onsubmit:(/** @type {SubmitEvent} */ e)=>{
        e.preventDefault();
        if(!ready || submit.disabled) return;
        /** @type {ShareRules} */ const rules={};
        if(switches.web.checked) rules.web={domain:domain.value,max:Number(quota.value)};
        if(switches.mqtt.checked) rules.mqtt=Number(mqtt.value);
        if(switches.turn.checked) rules.turn=Number(turn.value);
        if(switches.ports.checked) rules.ports={port:Number(port.value),limit:Number(portLimit.value),protocol:protocol.value};
        close();
        void save(grant?{kind:'access',peer:grant.id,rules}:{kind:'invite',rules});
      }},grant?note(grant.name||'Pending invitation'):null,
        options,warn,ready?null:note('Enable Shebang Connect and configure a relay head here first.'),
        h('div',{class:'actions'},ready?submit:
          h('a',{class:'btn btn-primary',onclick:()=>close(),href:state.directory?.connect?'#/settings/relay':'#/settings/services'},state.directory?.connect?'Set up a head':'Open Shebang services')));
      if(grant)saveOnEdit(form,submit);
      return [h('h2', {}, grant?'Edit share':'New share'),form];
    }).classList.add('relay-dialog');
  }
  /** @param {Record<string,unknown>} data @param {string} [act] @param {string | (Node | string)[]} [words] @param {Headline} [title] */
  async function save(data,act='',words='',title=act+'?') {
    if (busy || (words && !await confirmDialog({title,act,words,danger:data.kind==='revoke'||data.kind==='leave'||data.kind==='deleteAddress'}))) return;
    version++;
    busy=true;
    root.inert=true;
    error.replaceChildren(pending(data.kind==='claim'?'Connecting to the shared relay…':'Saving sharing settings…'));
    try {
      const result=await api('POST','/v1/relay/sharing',data);
      error.replaceChildren();
      draw(result);
      f.el.closest('.sec-stage')?.querySelector('.relay-grid:not(.sharing-grid)')?.dispatchEvent(new Event('sharingchange'));
      if(result.code){
        const code=result.code.toUpperCase().replace(/^(.....)(....)(....)(.....)(....)(....)$/,'$1-$2-$3-$4-$5-$6');
        const shown=dialog(close=>[h('h2', {}, 'Connect code'),
          note('Share privately. This single-use code expires in 15 minutes and won’t reappear.'),
          h('div',{class:'connect-entry'},h('code',{class:'connect-secret'},code),iconBtn('copy','Copy code',{onclick:async()=>{
            try {await navigator.clipboard.writeText(code);toast('Code copied');}catch{toast('Select the code to copy it.');}
          }})),h('div',{class:'actions'},btn('check','Done',{class:'btn btn-primary',onclick:close}))]);
        shown.classList.add('relay-dialog');
        shown.dataset.hold='It won’t be shown again. Press Done to close.';
      } else toast(data.kind==='claim'?'Relay connected':'Sharing updated');
    } catch(e){error.replaceChildren(errorBox(e));}
    finally{busy=false;root.inert=false;}
  }
  /** In place of what the card says while sharing is off. */
  const back=()=>{if(!root.isConnected){f.status('','off');f.body.replaceChildren(root);}};
  async function load(){
    if(!f.el.open || busy) return;
    const seq=++version;
    try {
      if(await drawStopped('sharing',f,pic,load)){f.el.classList.remove('set-half');return;}
      const state=await api('GET','/v1/relay/settings');
      if(seq!==version || !f.el.open) return;
      back();
      draw(state);
    } catch(e){if(seq===version){back();root.replaceChildren(errorBox(e),btn('refresh','Retry',{onclick:load}));}}
  }
  /** @param {RelayView} s */
  function draw(s){
    clearTimeout(timer);
    const directory=s.directory;
    const shares=directory?.shares??[];
    const shared=directory?.shared;
    const on=!!directory?.connect;
    pic.set(on);
    const card=(/** @type {string} */ title, /** @type {string} */ glyph)=>h('section',{class:'relay-box share-panel'},
      h('div',{class:'relay-heading'},h('h3',{},icon(glyph,21),title)));
    // With people in it the card needs the whole line, or it leaves a hole beside Connect.
    f.el.classList.toggle('set-half',!shares.length&&s.privateKind!=='join');
    root.replaceChildren();
    if(on && s.privateKind!=='join'){
      root.append(sectionAct(btn('plus','New share',{class:'btn btn-small',onclick:()=>editor(s)})));
    }
    if (!on) {
      const setup=card(directory?.unavailable?'Sharing is unavailable':'Sharing is off','share');
      setup.append(note(directory?.unavailable?'Could not reach your Shebang account.':'Turn on Connect in Shebang services to share relays and tunnels with friends.'),
        directory?.unavailable?btn('refresh','Retry',{class:'btn btn-small',onclick:load}):
          h('a',{class:'btn btn-small',href:'#/settings/services'},'Open Shebang services'));
      root.append(setup);
    }
    if(on){
      root.append(identityCard(null,'Devices and networks','Share devices or entire networks with a friend.',
        h('a',{class:'btn btn-small',href:'#/fleet/network'},'Open network')));
    }
    const guest=s.privateKind==='join' && s.member?.name.match(/^guest-[a-z2-7]{20}$/);
    if(guest && s.member){
      const peer=s.member.name;
      const joined=card('Shared with you','route');
      joined.append(note(shared?shared.name+' · '+s.member.host+' · '+summary(shared):directory?.unavailable?'Could not check this connection.':'Access has ended. Disconnect to use another head.'),
        btn('x','Disconnect',{class:'btn btn-small',onclick:()=>save({kind:'leave',peer},'Disconnect','Tubs using this shared relay will lose access.')}));
      const addresses=friendAddresses(s,save);
      if(addresses)joined.append(addresses);
      if(shared?.rules?.ports){
        const rule=shared.rules.ports, current=s.forwards?.ports;
        const address=rule.protocol+'://'+s.member.host+':'+rule.port;
        const tub=h('select',{'aria-label':'Port destination'},h('option',{value:''},'Choose a public tub'),(s.shareTargets??[]).map(t=>h('option',{value:t.tub,selected:current?.tub===t.tub},t.tub)));
        const port=h('input',{type:'number',min:1,max:65535,required:true,placeholder:'Container port','aria-label':'Container port',value:current?.port??''});
        joined.append(h('div',{class:'share-token'},h('strong',{},address),
          h('div',{class:'share-actions'},tub,port,btn('route','Publish port',{class:'btn btn-small',onclick:()=>{
            if(!tub.value)return tub.focus();
            if(!port.reportValidity())return;
            void save({kind:'forward',peer,channel:'ports',tub:tub.value,port:Number(port.value)},'Publish',['Anyone can reach it at ',notable(address),'.'],['Publish',tub.value]);
          }}),current?btn('x','Stop',{class:'btn btn-small btn-danger',onclick:()=>save({kind:'forward',peer,channel:'ports',tub:''})}):null)));
      }
      root.append(joined);
    } else if(on && s.privateKind==='own'){
      if(!shares.length){
        const none=card('No shares yet','share');
        none.append(note('Choose services and set limits for each friend. Each person gets a private, one-time code.'));
        root.append(none);
      }
      for(const g of [...shares].sort((a,b)=>Number(!!b.connected)-Number(!!a.connected))) {
        const who=g.name||'Pending invitation',r=g.rules,usage=s.usage?.[g.id];
        const section=card(who,g.connected?'server':'key');
        section.classList.add('share-row');
        if(g.connected)section.querySelector('h3')?.replaceChildren(accountPortrait(g.avatar),who);
        const status=g.connected?(g.online?'Connected':'Offline'):g.name?'Connecting…':'Expires '+new Date(g.expires).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
        section.querySelector('.relay-heading')?.append(h('div',{class:'share-actions'},
          btn('gear','Edit',{class:'btn btn-small',onclick:()=>editor(s,g)}),
          btn('x',g.name?'Revoke':'Cancel code',{class:'btn btn-small btn-danger',onclick:()=>save({kind:'revoke',peer:g.id},g.name?'Revoke':'Cancel code',
            g.name?'Disconnects them from the relay. TURN credentials work until expiry.':'This code will stop working.',g.name?['Revoke',who]:'Cancel code?')})));
        section.append(note(status+' · '+g.id.slice(-6)));
        if(!g.connected)section.append(note(summary(g)));
        else {
          const grid=h('div',{class:'friend-stats'});
          /** @param {string} logo @param {string} name @param {string} metric @param {string} detail */
          function stat(logo,name,metric,detail){
            grid.append(h('div',{class:'friend-stat',dataset:{metric:logo}},h('strong',{},h('img',{src:'/brands/'+logo+'.svg',width:20,height:20,alt:''}),name),
              h('b',{},metric),h('small',{},detail)));
          }
          if(r?.web){
            const web=r.web, names=web.labels??[];
            stat('tubsdev',web.domain,names.length+' / '+(web.max??names.length)+' subdomains',
              [usage?usage.web+' active connections':'',...names.map(l=>l+'.'+web.domain)].filter(Boolean).join(' · ')||'No subdomains yet');
          }
          if(r?.mqtt||['both','mqtt'].includes(g.access))stat('mqtt','MQTT',!s.switches?.mqtt?'Paused':usage?usage.clients+' connected clients':'Usage unavailable',
            [r?.mqtt?'Limit '+r.mqtt:'',usage?usage.published+' messages since restart':''].filter(Boolean).join(' · '));
          if(r?.turn||['both','turn'].includes(g.access))stat('webrtc','TURN',!s.switches?.turn?'Paused':usage?.turn!==undefined?usage.turn+' active sessions':'Sessions unavailable',
            r?.turn?(usage?usage.issued+' / ':'')+r.turn+' credentials this hour':'');
          if(r?.ports)stat('portrelay','Port relay',usage?usage.ports+(r.ports.protocol==='udp'?' UDP peers':' TCP connections'):'Usage unavailable',
            r.ports.protocol.toUpperCase()+' :'+r.ports.port+' · Limit '+r.ports.limit);
          section.append(grid);
        }
        root.append(section);
      }
      if(shares.length) {
        /** Avoid replacing controls while a picker is open. */
        const refresh=()=>{if(!f.el.isConnected || !f.el.open)return;
          if(busy || root.contains(document.activeElement) || document.querySelector('dialog[open]')) timer=window.setTimeout(refresh,5000);
          else void load();};
        timer=window.setTimeout(refresh,10000);
      }
    } else if(on && !s.privateKind){
      root.append(identityCard(null,'Use another relay','Enter a Connect code from another Tubs owner.',
        btn('key','Enter code',{class:'btn btn-small',onclick:()=>setupDialog('Enter Connect code',close=>{
          const input=h('input',{type:'password','aria-label':'Connect code',autocomplete:'off',spellcheck:false,maxlength:64,required:true});
          return h('form',{onsubmit:(/** @type {SubmitEvent} */ e)=>{e.preventDefault();close();void save({kind:'claim',code:input.value.trim()});}},
            note('Your traffic goes through their server, so only use a code from someone you trust.'+
              (s.kind==='shebang'?' On redeploy, apps switch from Shebang to this relay.':'')),
            h('label',{class:'field'},h('span',{},'Connect code'),input),h('div',{class:'actions'},h('button',{type:'submit',class:'btn btn-primary'},'Connect')));
        })})));
    } else if(on) root.append(note('This instance already uses a private head. Only the head can share its relay.'));
    root.append(error);
  }
  f.el.addEventListener('toggle',()=>{if(f.el.open)void load();else clearTimeout(timer);});
  return f.el;
}

/** The private network: where it runs, and its switch. In Fleet its map is under them.
 * @param {Instance} inst @param {boolean} [open] @param {ReturnType<typeof meshViews>} [views] */
function meshCard(inst, open, views) {
  const f = fold('route', 'Mesh', open);
  f.el.classList.add('mesh-settings');
  const pic = banner(f, 'buoys');
  const head = h('div', { class: 'svc-incs mesh-head' }, skelRows(2));
  const status = h('div', { class: 'mesh-sync' });
  f.body.append(head, status, ...(views ? [views.frame, ...(inst.leaderAvailable ? [fleetAddresses()] : [])] : []));
  f.el.addEventListener('mesh-lost', (e) => { e.preventDefault(); views?.set(''); void load(); });
  let timer = 0;
  const load = async () => {
    clearTimeout(timer);
    /** @type {MeshHeadView} */
    let v;
    /** @type {Instance} */
    let inst;
    /** @type {ShebangServicesStatus | null} */
    let st;
    try {
      [v, inst, st] = await Promise.all([api('GET', '/v1/mesh/head'), api('GET', '/v1/instance'), api('GET', '/v1/services').catch(() => null)]);
    } catch (err) {
      f.status('Could not check', 'bad');
      return void swap(head, errorBox(err), btn('refresh', 'Retry', { onclick: load }));
    }
    const c = v.choice;
    const canHost = !!v.defaults.fleet || (!!inst.services?.agreed && !!st?.connected && !inst.services.disabled?.includes('mesh'));
    const unavailable = c.kind==='shebang' && !canHost;
    const active = !unavailable && (!!inst.mesh?.on || (c.kind === 'own' && v.own.on && !c.paused));
    const sync = inst.mesh?.sync;
    const busy = !!sync?.running;
    const url = active ? networkCenterUrl(v, inst, st) : '';
    views?.set(url, v);
    f.el.classList.toggle('mesh-live', !!views && !!url);
    pic.set(active);
    f.status(active ? meshHeadName(c) : 'Off', active ? 'ok' : 'off');
    status.replaceChildren();
    if (busy) {
      status.append(pending((active ? 'Joining ' : 'Leaving ') + sync.done + ' of ' + sync.total + ' tubs'));
      timer = window.setTimeout(() => { if (f.el.isConnected) void load(); }, 1200);
    } else if (sync) {
      if (sync.error) status.append(h('p', { class: 'form-error' }, sync.error));
      if (Object.keys(sync.errors).length) status.append(h('ul', { class: 'mesh-errors' },
        Object.entries(sync.errors).map(([tub, why]) => h('li', {}, h('b', {}, tub), ' · ', why))));
    }
    const configure = () => dialog(close => [
      headline(['Mesh', 'Where should this run?']),
      ...meshHeadChooser(v, inst, async () => { close(); await load(); }, canHost, active, close),
    ]).classList.add('mesh-setup', 'place-dialog');
    const own = c.kind === 'own';
    if (!active && (unavailable || !inst.mesh?.configured && c.kind === 'shebang'))
      return void swap(head, serviceRow('mesh', h('img', { src: '/brands/mesh.svg', width: 32, height: 32, alt: '' }), 'No private network', 'Link your tubs and devices privately.',
        btn('plus', 'Set up', { class: 'btn btn-small mesh-setup-open', 'aria-label': 'Set up Mesh', disabled: busy, onclick: configure })).el);
    const sw = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: active, disabled: busy, 'aria-label': 'Mesh' });
    sw.onchange = async () => {
      sw.checked = active;
      if (active && !await confirmDialog({ title: 'Turn off Mesh?', act: 'Turn off', danger: true,
        words: 'Tubs disconnect but keep their Mesh settings. Direct rules may be removed.' +
          (own ? ' The local head stops, disconnecting its other devices.' : '') })) return;
      sw.disabled = true;
      try {
        await api('PUT', '/v1/instance', { mesh: !active });
        await load();
      } catch (err) {
        sw.disabled = false;
        status.replaceChildren(errorBox(err));
      }
    };
    const name = own ? inst.name || 'This machine' : c.kind === 'join' ? c.headName || 'Another machine' : 'Shebang MESH';
    const mark = () => own ? dashboardMark(inst.profile) : c.kind === 'join' ? h('img', { src: '/brands/mesh.svg', width: 32, height: 32, alt: '' }) : shebangMark(28);
    const line = own ? active && !v.own.ready ? v.own.error || 'Starting' : 'Hosts your private network'
      : c.kind === 'join' ? c.automatic ? 'Selected automatically for your fleet' : c.server : 'Hosted by Shebang';
    // Everything set once is in the popup: where it runs, how to reach it and its limits.
    const open = () => {
      const facts = h('dl', {});
      const fact = (/** @type {string} */ label, /** @type {string} */ value, cls = '') => facts.append(h('dt', {}, label), h('dd', { class: cls }, value));
      if (own) {
        fact('Address', v.own.settings?.endpoint ?? c.host);
        fact('Device limit', (c.maxDevices ?? v.defaults.maxDevices).toLocaleString(), 'mesh-capacity');
      } else if (c.kind === 'join') fact('Address', c.server);
      else if (active && c.via === 'hub') {
        // The hub reports this account's effective cap, including any exemptions.
        void api('GET', '/v1/mesh/hosted/hub').then(({limits}) => {
          if (typeof limits?.rateKbps === 'number') fact('Relay speed', limits.rateKbps ? limits.rateKbps / 1000 + ' Mbps, shared' : 'Uncapped');
        }).catch(() => {}); // Keep the network controls usable when the hub is down.
      }
      const d = relayAppDialog('mesh', 'Mesh', undefined, load, false, h('div', { class: 'service-about' },
        serviceHost(mark(), c.kind === 'shebang' ? 'Shebang' : name,
          btn('gear', 'Configure', { class: 'btn btn-small mesh-configure', disabled: busy, onclick: () => { d.close(); configure(); } })), facts));
    };
    const row = serviceRow('mesh', mark(), name, line, h('div', { class: 'service-actions' },
      views ? null : url ? h('a', { class: 'btn btn-small mesh-center', href: url }, 'Open network') : null, sw), open);
    row.el.classList.add('mesh-current');
    if (views && url) row.el.querySelector('.svc-copy')?.after(views.nav);
    swap(head, row.el);
    if (active && !busy) void api('GET', '/v1/mesh').then((/** @type {{ nodes?: unknown[], limit?: number | null }} */ m) =>
      row.reading(m.nodes?.length ?? 0, 'device', own ? c.maxDevices ?? v.defaults.maxDevices : m.limit)).catch(() => {});
  };
  void load();
  return f.el;
}

/**
 * The choice of head, with what each needs. Nothing changes until it is saved.
 * Shebang's hub is available to connected accounts with consent.
 * outside it, this instance is the first choice.
 * @param {MeshHeadView} v @param {Instance} inst @param {() => Promise<void>} reload @param {boolean} canHost @param {boolean} active @param {() => void} close
 */
function meshHeadChooser(v, inst, reload, canHost, active, close) {
  const c = v.choice;
  const fleet = v.defaults.fleet;
  const automatic = c.kind === 'join' && !!c.automatic;
  const legacy = active && !fleet && c.kind === 'shebang' && c.via === 'tubs mesh';
  /** @type {MeshHeadChoice['kind'][]} */
  const heads = canHost ? ['shebang', 'own', 'join'] : ['own', 'join'];
  /** @type {MeshHeadChoice['kind']} */
  let pick = automatic ? 'shebang' : heads.includes(c.kind) ? c.kind : 'own';
  const words = h('p', { class: 'muted' });
  const fields = h('div', { class: 'mesh-head-fields' });
  const error = h('div');
  const input = (/** @type {Record<string, unknown>} */ props) => /** @type {HTMLInputElement} */ (h('input', { autocomplete: 'off', spellcheck: false, ...props }));
  const hostIn = input({ type: 'text', value: c.kind === 'own' ? c.host : inst.hostAddress === 'localhost' ? '' : inst.hostAddress, placeholder: 'mesh.example.com or 203.0.113.7', required: true });
  const portIn = input({ type: 'number', min: 1, max: 65535, value: String(c.kind === 'own' ? c.port : v.defaults.port), required: true });
  const urlIn = input({ type: 'url', value: c.kind === 'own' ? c.publicUrl : v.defaults.publicUrl ?? '', placeholder: 'https://tub.example.com', required: true });
  const serverIn = input({ type: 'url', value: c.kind === 'join' ? c.server : '', placeholder: 'https://tub.example.com', required: true });
  const codeIn = input({ type: 'text', placeholder: 'XXXX-XXXX-XXXX', required: true });
  const maxIn = input({ type: 'number', min: Math.max(1, v.own.machines), max: v.defaults.capacity, required: true,
    value: String((c.kind === 'own' && c.maxDevices) || v.defaults.maxDevices) });
  const save = h('button', { class: 'btn btn-primary', type: 'submit' });
  const ownFields=[hostIn,portIn,urlIn,maxIn];
  const original=ownFields.map(input=>input.value);
  const syncSave=()=>{save.hidden=pick==='own'&&active&&c.kind==='own'&&ownFields.every((input,i)=>input.value===original[i]);};
  fields.addEventListener('input',syncSave);
  const field = (/** @type {string} */ label, /** @type {HTMLElement} */ el, /** @type {string} */ hint) => h('label', { class: 'field' }, h('span', {}, label), el, h('span', { class: 'hint' }, hint));
  const actions = () => h('div', { class: 'actions' }, save);
  const draw = () => {
    syncSave();
    const same = pick === (automatic ? 'shebang' : c.kind);
    words.textContent = '';
    error.replaceChildren();
    if (pick === 'shebang') {
      if (legacy) words.textContent = 'Switching to Shebang MESH changes tub addresses and ends active sessions.';
      if (fleet) words.textContent = 'Use ' + fleet + ' now and switch leaders automatically.';
      save.textContent = legacy ? 'Move to Shebang MESH' : active && same ? 'Done' : fleet ? 'Use fleet Mesh' : 'Use Shebang MESH';
      return void fields.replaceChildren(actions());
    }
    if (pick === 'own') {
      if (!v.own.available) return void fields.replaceChildren(h('p', { class: 'muted small relay-note' }, icon('lock', 14), `Not on this instance: ${v.own.error ?? 'not available here'}.`));
      save.textContent = active && same ? 'Save' : 'Start head';
      return void fields.replaceChildren(
        field('Head address', hostIn, 'Use a reachable hostname or IP address.'),
        field('UDP port', portIn, 'Forward this port for external devices.'),
        field('Dashboard address', urlIn, 'Only the dashboard URL tracks domain changes.'),
        field('Maximum devices', maxIn, 'Offline devices and enrolled tubs count.'),
        actions(),
      );
    }
    save.textContent = same ? 'Join again' : 'Join';
    fields.replaceChildren(
      meshDirectory(serverIn,field('Head address', serverIn, 'Use the head’s dashboard URL.')),
      field('Join code', codeIn, same ? 'A new code from that head.' : 'Ask for a code with one use per tub.'),
      actions(),
    );
  };
  const submit = async () => {
    error.replaceChildren();
    if (active && pick === 'shebang' && (automatic || c.kind === 'shebang')) {
      if (!legacy) return close();
      if (!await confirmDialog({ title: 'Move to Shebang MESH?', act: 'Move', words: 'Tubs leave the old network and get new addresses. Other devices must rejoin separately.' })) return;
    }
    const body = pick === 'own' ? { kind: 'own', host: hostIn.value.trim(), port: Number(portIn.value), maxDevices: Number(maxIn.value), publicUrl: urlIn.value.trim() } : pick === 'join' ? { kind: 'join', server: serverIn.value.trim(), code: codeIn.value.trim() } : fleet ? { kind: 'fleet' } : { kind: 'shebang', hosted: true };
    save.disabled = true;
    save.setAttribute('aria-busy', 'true');
    try {
      await api('PUT', '/v1/mesh/head', { ...body, ...(!active && { enable: true }) });
      toast(pick === 'own' ? 'This instance is the mesh head' : pick === 'join' ? 'Joined the head' : 'Mesh is ready. Choose which tubs join on their own pages.');
      await reload();
    } catch (err) {
      error.replaceChildren(errorBox(err));
      save.disabled = false;
      save.removeAttribute('aria-busy');
    }
  };
  // Leaving this instance's head cuts off whatever joined it with a code: say so first.
  const go = () =>
    active && c.kind === 'own' && pick !== 'own'
      ? dialog((close) => [
          h('h2', {}, 'Stop the local head?'),
          h('p', { class: 'lead' }, 'Tubs move first. Devices and instances connected by code lose Mesh until they join another head.'),
          h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => (close(), void submit()) }, 'Move')),
        ])
      : void submit();
  const places = placePicker('mesh-head', heads, pick, active ? (automatic ? 'shebang' : c.kind) : undefined, (kind) => ((pick = kind), draw()), {
    own: { words: 'Needs an address others can use.' },
    ...(fleet ? { shebang: { look: 'buoys', title: 'Automatic', words: 'Follows your fleet’s leader.' } } : {}),
  });
  places.classList.add('mesh-heads');
  draw();
  return [
    places,
    words,
    h('form', { class: 'mesh-head-form', onsubmit: (/** @type {SubmitEvent} */ e) => (e.preventDefault(), !save.hidden&&go()) }, fields, error),
  ];
}

/** @param {MeshNetwork[]} networks @param {string} name */
function meshVlanStyle(networks, name) {
  const net = networks.find(n => n.name === name);
  return net ? 'color:' + vlanInk(rackColor(net)) : '';
}

const MESH_PICK = 'Make this instance the head, or join another, and your tubs can go on the mesh.';

/**
 * @typedef {{id:string, name:string, network:string, address:string, disabled?:boolean, deviceType?:string, os?:string, look?:IconLook}} TubMeshNode
 * @typedef {{networks:MeshNetwork[], nodes:TubMeshNode[], rules:MeshRule[]}} TubMeshHub
 */

/** Who a tub may talk to on the private network, and through which ports each way. @param {TubMeshHub} hub @param {TubMeshNode} node */
function meshPeers(hub, node) {
  const self = 'node:' + node.name;
  const rules = hub.rules.filter(r => r.from === self || r.to === self);
  /** @param {MeshRule[]} list */
  const ports = list => [...new Set(list.flatMap(r => r.ports))].map(p => p === 'any' ? 'All ports' : p === 'icmp' ? 'Ping' : p).join(', ');
  return [...new Set(rules.map(r => r.from === self ? r.to : r.from))].map(id => ({
    id, other: id.startsWith('node:') ? hub.nodes.find(n => n.name === id.slice(5)) : undefined,
    out: ports(rules.filter(r => r.to === id)), incoming: ports(rules.filter(r => r.from === id)),
  }));
}
/** @param {TubMeshNode} other */
const peerMark = (other) => other.deviceType === 'tub' ? tubMark({ name: other.name, ...other.look }) : icon(other.os === 'darwin' ? 'laptop' : other.os === 'windows' ? 'monitor' : 'server');

/** The network map's own window for one connection, or a new one. @param {TubMeshNode} node @param {boolean} hosted @param {() => void} after @param {string} [peer] */
function meshConnection(node, hosted, after, peer) {
  const query = new URLSearchParams({ connection: node.id });
  if (hosted) query.set('hosted', '1');
  if (peer) query.set('peer', peer);
  const d = dialog(() => [h('iframe', { title: 'Mesh connection', src: '/mesh/index.html?' + query })], undefined, false);
  d.classList.add('tub-connection-dialog');
  d.addEventListener('close', after);
}

/** @param {TubMeshHub} hub @param {TubMeshNode} node @param {() => Promise<void>} reload @param {boolean} hosted */
function tubMeshControls(hub, node, reload, hosted) {
  const error = h('div');
  const control = h('fieldset', { class: 'tub-network' });
  /** @param {{network?:string, disabled?:boolean}} patch */
  async function change(patch) {
    control.disabled = true;
    error.replaceChildren();
    try {
      await api('PUT', (hosted ? '/v1/mesh/hosted/nodes/' : '/v1/mesh/head/nodes/') + encodeURIComponent(node.id), patch);
      await reload();
    } catch (e) {
      error.append(errorBox(e));
    } finally {
      control.disabled = false;
    }
  }
  /** @param {string} name */
  const vlan = name => h('span', { class: 'tub-vlan', style: meshVlanStyle(hub.networks, name) }, icon('router'), name);
  const networks = new Map(hub.networks.map(n => [n.name, n]));
  const picker = endpointPicker({
    label: 'VLAN', initial: node.network, choices: [...networks.keys()], vlanOnly: true,
    glyph: icon, text: name => name, keywords: name => name + ' ' + (networks.get(name)?.subnet ?? ''),
    identity: name => [
      h('span', { class: 'tub-vlan', style: meshVlanStyle(hub.networks, name) }, icon('router', 19),
        h('span', { class: 'endpoint-copy' }, h('strong', {}, name), h('small', {}, networks.get(name)?.subnet ?? ''))),
    ],
    async requestMove(name) {
      if (name === node.network) return;
      if (await confirmDialog({ title: ['Move to', name], words: 'Connections drop and the tub gets a new address. Direct rules stay.', act: 'Move', icon: 'router' })) {
        await change({ network: name });
      }
    },
  });
  /** @param {string} [peer] */
  const edit = (peer) => meshConnection(node, hosted, () => reload().catch(e => error.replaceChildren(errorBox(e))), peer);
  const rows = meshPeers(hub, node).map(({ id: peer, other, out: forward, incoming: reverse }) => {
    return h('button', { class: 'tub-peer', onclick: () => edit(peer) },
      other ? peerMark(other) : null,
      h('span', { class: 'peer-name' }, other ? other.name : peer === '*' ? 'Every machine' : vlan(peer),
        other ? vlan(other.network) : null),
      h('span', { class: 'muted small peer-ports' },
        forward ? h('span', {}, h('b', { title: 'Outgoing' }, '→'), forward) : null,
        reverse ? h('span', {}, h('b', { class: 'incoming', title: 'Incoming' }, '←'), reverse) : null), icon('chevron', 16));
  });
  control.append(
    h('div', { class: 'tub-net-head' }, h('strong', {}, 'VLAN'),
      btn('route', node.disabled ? 'Reconnect' : 'Unplug', { class: 'btn btn-small', onclick: async () => {
        if (node.disabled) return change({ disabled: false });
        const preview = h('div', { class: 'link-break', role: 'img', 'aria-label': 'Disconnect tub ' + node.name + ' from network ' + node.network },
          h('span', { class: 'link-end' }, tubMark({ name: node.name, ...node.look }), node.name),
          h('span', { class: 'link-cut' }, h('i')),
          h('span', { class: 'link-end' }, h('span', {}, icon('router', 27)), node.network));
        if (await confirmDialog({ title: 'Unplug from this network?', preview, icon: 'route',
          words: 'Mesh traffic stops. The address and rules stay.', act: 'Unplug' })) await change({ disabled: true });
      } })),
    picker.el,
    h('div', { class: 'tub-net-head' }, h('strong', {}, 'Connections'),
      btn('plus', 'Connect', { class: 'btn btn-small tub-connect', onclick: () => edit() })),
    ...rows, error);
  return control;
}

/**
 * The tub on the owner's tubs mesh, for the drawing of its addresses: `view`
 * is how it stands now and `open` its popup. With the mesh on for the instance every
 * tub with a web app is on it; here the owner keeps this one off, or brings
 * it back, and sees where it answers. Right after joining it says
 * "Connecting…" until the mesh sees the machine online: never "Offline"
 * before it has had a chance.
 * @param {string} name
 */
function meshLink(name) {
  const base = `/v1/tubs/${encodeURIComponent(name)}`;
  const body = h('div', { class: 'mesh-body' }, skelRows(2));
  /** The drawing is on the page. */
  let watched = false;
  /** @type {{ hub: TubMeshHub, node: TubMeshNode, hosted: boolean } | undefined} */
  let on;
  /** @type {{ shown: boolean, on: boolean, status: string, tone: string, address?: string, network?: string, color?: string, canConnect: boolean, peers: { id: string, title: string, color?: string, out: string, incoming: string }[] }} */
  let state = { shown: false, on: false, status: '', tone: 'off', canConnect: false, peers: [] };
  const membership = h('span', { class: 'mesh-switch' });
  const error = h('div');
  let drawn = '';
  /** @type {Tub | undefined} */
  let tub;
  /** @type {(() => Promise<void>) | undefined} */
  let refreshTub;
  /** While it joins or leaves on the owner's say: what it says. @type {string | undefined} */
  let working;
  /** Until when a machine that is on but not yet seen online counts as still connecting. */
  let connectingUntil = 0;
  /** @type {number | undefined} */
  let timer;

  let generation = 0;
  const load = async () => {
    const request = ++generation;
    /** @type {[{ on: boolean, nodeId?: string, network?: string, hostname?: string, address?: string, addresses?: string[], online?: boolean, lastSeen?: string, error?: string }, Instance]} */
    const [m, inst] = await Promise.all([api('GET', `${base}/mesh`), api('GET', '/v1/instance')]);
    if (!m || request !== generation) return;
    /** @type {MeshHeadView | null} */
    const head = m.on && m.nodeId && watched ? await api('GET', '/v1/mesh/head').catch(() => null) : null;
    /** @type {TubMeshHub | null} */
    const hub = meshAdminHub(head) ? await api('GET', meshAdminHub(head)).catch(() => null) : null;
    if (request !== generation) return;
    const node = hub?.nodes.find(n => n.id === m.nodeId);
    const meshOn = !!inst?.mesh?.on;
    const joining = working ?? (tub?.activity === 'joining the mesh' ? 'Joining the mesh' : tub?.activity === 'leaving the mesh' ? 'Leaving the mesh' : undefined);
    // Waiting for the sync to reach this tub, or just joined and not yet seen: connecting, not offline.
    const queued = meshOn && !m.on && !!tub?.meshWanted && !!inst.mesh?.sync.running && !!tub?.publics?.length;
    if (m.on && !m.online && !connectingUntil) connectingUntil = Date.now() + 90_000;
    if (m.online) connectingUntil = 0;
    const connecting = !node?.disabled && m.on && !m.online && Date.now() < connectingUntil;
    const key = JSON.stringify([m, head?.choice, hub, joining, meshOn, tub?.meshOff, queued, connecting, tub?.publics?.length]);
    clearTimeout(timer);
    if (joining || queued || connecting) timer = window.setTimeout(() => load().catch(() => undefined), 2000);
    if (key === drawn) return;
    drawn = key;
    const [text, tone] = joining
      ? [joining.startsWith('Joining') ? 'Joining…' : 'Leaving…', 'busy']
      : queued
        ? ['Waiting to join…', 'busy']
        : node?.disabled ? ['Unplugged', 'off']
        : connecting
          ? ['Connecting…', 'busy']
          : m.on
            ? m.online ? ['Online', 'ok'] : ['Not connected', 'warn']
            : !meshOn ? ['Mesh is off', 'off'] : tub?.meshOff ? ['Kept off', 'off'] : ['Off', 'off'];
    /** @param {string} network */
    const colorOf = (network) => hub ? meshVlanStyle(hub.networks, network).replace('color:', '') || undefined : undefined;
    on = hub && node ? { hub, node, hosted: head?.choice.kind === 'shebang' } : undefined;
    state = {
      shown: true, on: m.on, status: text ?? '', tone: tone ?? 'off',
      address: m.on ? m.address ?? `${m.hostname}.tubs.internal` : undefined, network: node?.network ?? m.network, color: node && colorOf(node.network), canConnect: !!on && !node?.disabled,
      peers: on ? meshPeers(on.hub, on.node).map((p) => ({ id: p.id, title: p.other?.name ?? (p.id === '*' ? 'Every machine' : p.id), color: colorOf(p.other?.network ?? p.id), out: p.out, incoming: p.incoming })) : [],
    };
    link.onchange();
    const v4 = node?.address || m.addresses?.find((a) => /^\d+\./.test(a));
    const noWeb = !tub?.publics?.length;
    /** @type {(Node | null)[]} */
    let parts;
    membership.replaceChildren();
    if (!meshOn && !m.on) {
      parts = [besidePicture('buoys', false, h('p', { class: 'muted' }, 'Off for this instance. Turn on the mesh in ', h('a', { href: '#/fleet/network' }, 'Fleet › Network'), '.'))];
    } else if (noWeb && !m.on) {
      parts = [h('p', { class: 'muted small' }, 'This tub has no web page for other machines to open.')];
    } else {
      const sw = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: joining ? joining.startsWith('Joining') : m.on || queued, disabled: !!joining || !!tub?.activity, 'aria-busy': joining ? 'true' : undefined, 'aria-label': 'On the private network' }));
      sw.addEventListener('change', async () => {
        error.replaceChildren();
        working = sw.checked ? 'Joining the mesh' : 'Leaving the mesh';
        drawn = '';
        await load().catch(() => undefined);
        try {
          await api('PUT', `${base}/mesh`, { on: sw.checked });
          if (sw.checked) connectingUntil = Date.now() + 90_000;
        } catch (err) {
          error.replaceChildren(errorBox(err));
        }
        working = undefined;
        drawn = '';
        await refreshTub?.();
        await load().catch(() => undefined);
      });
      membership.append(sw);
      const state = joining || queued || connecting
          ? h('p', { class: 'mesh-wait' }, pending(joining ? (joining.startsWith('Joining') ? 'Joining…' : 'Leaving…') : queued ? 'Waiting its turn to join…' : 'Connecting…'))
          : m.on
            ? h(
                'div',
                { class: 'tunnel-eg mesh-at' },
                h('span', { class: 'state-dot', dataset: { tone: node?.disabled ? 'off' : m.online ? 'ok' : 'warn' } }),
                h('span', {}, h('code', { class: 'eg-code' }, m.address ?? `${m.hostname}.tubs.internal`), v4 ? h('span', { class: 'muted small' }, ` · ${v4}`) : null),
              )
            : h('span', {}, 'Join the private network');
      parts = [
        h('div', { class: 'mesh-membership' }, state, membership),
        m.on && !node?.disabled && !joining && !connecting && !m.online ? h('p', { class: 'muted small mesh-note' }, m.error ?? 'Its machine joined but is not reachable right now. It reconnects by itself; check the tub is running.') : null,
        !joining && node && hub ? tubMeshControls(hub, node, load, head?.choice.kind === 'shebang')
          : !joining && meshAdminHub(head) && m.nodeId
            ? h('button', { class: 'btn', onclick: () => { drawn = ''; load().catch(e => error.replaceChildren(errorBox(e))); } }, 'Reload mesh settings')
            : !joining && head && m.network ? h('p', { class: 'muted small' }, m.network + ' · Managed by ' + meshHeadName(head.choice)) : null,
      ];
    }
    swap(body, ...parts.filter((x) => x !== null), error);
  };

  const link = {
    /** Told when how it stands has changed. */
    onchange() {},
    view: () => state,
    open() {
      const d = dialog(() => [h('h2', {}, 'Private network'), body]);
      d.classList.add('mesh-dialog');
      load().catch(() => undefined);
    },
    /** @param {string} [peer] */
    connect(peer) {
      if (on) meshConnection(on.node, on.hosted, () => load().catch(() => undefined), peer);
    },
    /** @param {string} id */
    face(id) {
      const other = id.startsWith('node:') ? on?.hub.nodes.find((n) => n.name === id.slice(5)) : undefined;
      return other ? peerMark(other) : icon('router', 16);
    },
    /** @param {boolean} is */
    watch(is) {
      watched = is;
      if (is) load().catch(() => undefined);
    },
    /** @param {Tub} t @param {() => Promise<void>} refresh */
    update(t, refresh) {
      const moved = tub?.mesh !== t.mesh || tub?.activity !== t.activity || tub?.meshOff !== t.meshOff;
      tub = t;
      refreshTub = refresh;
      if (watched && (moved || !drawn)) load().catch(() => undefined);
    },
  };
  return link;
}

/** @param {string} name @param {Snapshot} s @param {boolean} code @param {() => Promise<void>} after */
function restoreDialog(name, s, code, after) {
  dialog((close) => {
    const error = h('div');
    const go = h(
      'button',
      {
        class: 'btn btn-primary',
        type: 'button',
        onclick: async () => {
          go.disabled = true;
          go.textContent = 'Restoring';
          const slip = printSlip(`Restore ${name} to ${new Date(s.at).toLocaleString()}`);
          try {
            await api('POST', `/v1/tubs/${encodeURIComponent(name)}/snapshots/${encodeURIComponent(s.id)}/restore`, { code });
            slip.done(true);
            close();
            toast(code ? 'The data and code are back.' : 'The data is back.');
          } catch (err) {
            slip.done(false, err instanceof Error ? err.message : String(err));
            error.replaceChildren(errorBox(err));
            go.disabled = false;
            go.textContent = 'Restore';
          }
          await after();
        },
      },
      'Restore',
    );
    return [
      headline([code ? 'Restore data and code from' : 'Restore data from', dateTime(s.at)]),
      h(
        'p',
        { class: 'lead' },
        'Saves a snapshot, stops the tub, ',
        notable('overwrites data/, restore/ and .env'),
        ...(code ? [', restores code ', notable(s.code?.slice(0, 7) ?? '')] : []),
        ' and restarts.',
      ),
      h('p', { class: 'muted small' }, 'Sign-in and Shebang services credentials stay unchanged.'),
      error,
      h('div', { class: 'actions' }, go),
    ];
  });
}

/**
 * How many snapshots to keep and how often to take them: a tub's own, or
 * (with no name) the instance's.
 * @param {string | undefined} name @param {Limits & { own?: string[] }} l @param {() => void | Promise<void>} after
 */
function limitsDialog(name, l, after) {
  dialog((close) => {
    const error = h('div');
    const count = h('input', { type: 'number', min: 1, max: 1000, step: 1, required: true, value: String(l.maxCount) });
    const gb = h('input', { type: 'number', min: 1 / 1024, step: 'any', required: true, value: String(l.maxBytes / GiB) });
    const sched = h('input', { type: 'number', min: 0, max: 2160, step: 'any', required: true, value: String(l.everyHours) });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
    const own = name && l.own?.length;
    const reset = own
      ? h(
          'button',
          {
            class: 'btn btn-quiet',
            type: 'button',
            onclick: async () => {
              try {
                await api('PUT', `/v1/tubs/${encodeURIComponent(name)}/snapshots/limits`, { maxCount: null, maxBytes: null, everyHours: null });
                close();
                await after();
              } catch (err) {
                error.replaceChildren(errorBox(err));
              }
            },
          },
          'Use defaults',
        )
      : null;
    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          submit.disabled = true;
          error.replaceChildren();
          const body = { maxCount: Number(count.value), maxBytes: Math.round(Number(gb.value) * 1024 ** 3), everyHours: Number(sched.value) };
          try {
            await api('PUT', name ? `/v1/tubs/${encodeURIComponent(name)}/snapshots/limits` : '/v1/snapshots/defaults', body);
            close();
            toast(name ? `${name} keeps its own limits now` : 'Saved. Every tub without its own limits keeps these.');
            await after();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
          }
        },
      },
      error,
      h('div', { class: 'snapshot-sliders' },
        sliderField(count, { label: 'Snapshot limit', symbol: 'camera', stops: sliderStops(1000, [[25, 1], [100, 5], [1000, 25]]) }).el,
        sliderField(gb, { label: 'Storage budget', symbol: 'drive', unit: 'GB',
          stops: sliderStops(128, [[0.01, 0.01], [0.1, 0.09], [1, 0.1], [4, 0.25], [16, 1], [128, 4]]) }).el,
        sliderField(sched, { label: 'Schedule', symbol: 'clock', unit: 'hours',
          stops: [0, 1, 2, 3, 4, 6, 8, 12, 18, 24, 36, 48, 72, 96, 120, 144, 168, 336, 504, 720, 1440, 2160],
          describe: n => n ? every(n) : 'Off' }).el,
      ),
      h('div', { class: 'actions' }, reset, submit),
    );
    saveOnEdit(form,submit);
    return [
      headline(name ? ['Snapshots of', name] : 'Snapshot defaults'),
      h('p', { class: 'lead' }, 'Older snapshots are deleted to stay within these limits.'),
      form,
    ];
  });
}

/**
 * Follow a GitHub repository: pick one (or make a private one), the branch,
 * and the folder that holds the tub. With no name, deploys a new tub from it.
 * @param {string | undefined} name @param {TubSource | undefined} src @param {() => Promise<void>} [after]
 */
function sourceDialog(name, src, after) {
  dialog((close) => {
    const body = h('div', {}, h('p', { class: 'loading' }, 'Asking GitHub'));
    const lead = h('p', { class: 'lead' }, 'Each push to this branch deploys automatically.');
    followFeature('github', body, () => load().catch((err) => body.replaceChildren(errorBox(err))));
    const load = async () => {
      const off = await stoppedFeature('github');
      lead.hidden = !!off;
      if (off) {
        body.replaceChildren(h('p', { class: 'lead' }, offWords(off)), h('div', { class: 'actions' }, startFeature(off, load)));
        return;
      }
      /** @type {GitHubStatus} */
      const gh = await api('GET', '/v1/github');
      if (!gh?.connected) {
        body.replaceChildren(
          h('p', { class: 'lead' }, 'Connect GitHub to choose or create a repository.'),
          h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: '#/settings/github', onclick: close }, 'Settings')),
        );
        return;
      }
      /** @type {Repo[]} */
      const repos = await api('GET', '/v1/github/repos').catch(err => {
        if (!(err instanceof ApiError) || err.status !== 424) throw err;
        const error = h('div');
        const retry = async () => { if (body.closest('dialog[open]')) { close(); sourceDialog(name, src, after); } };
        body.replaceChildren(
          h('p', { class: 'lead github-rejected' }, 'GitHub rejected the token for ' + gh.login + '. Reconnect to see repositories.'),
          error, gh.device ? githubStart(retry, 'Connect again') : '', gh.device
            ? h('details',{class:'alt section'},h('summary',{},'Use token'),githubTokenForm(error,retry))
            : githubTokenForm(error, retry),
          h('div', { class: 'actions' }, 
            h('a', { class:'btn', href:'#/settings/github', onclick:close }, 'GitHub settings')));
        return null;
      });
      if (!repos) return;
      const error = h('div');
      const NEW = '+new';
      const repo = h(
        'select',
        { required: true },
        name && !src ? h('option', { value: NEW }, `New private repo: ${gh.login}/${name}`) : null,
        repos.map((r) => h('option', { value: r.fullName, selected: r.fullName === src?.repo }, `${r.fullName}${r.private ? '' : ' (public)'}`)),
      );
      const branch = h('input', { type: 'text', value: src?.branch ?? '', placeholder: 'Default branch', autocomplete: 'off', spellcheck: 'false' });
      const dir = h('input', { type: 'text', value: src?.dir ?? '', placeholder: 'Repository root', autocomplete: 'off', spellcheck: 'false' });
      const tubName = h('input', { type: 'text', required: true, value: name ?? '', pattern: '[a-z][a-z0-9\\-]{1,30}[a-z0-9]', autocomplete: 'off', spellcheck: 'false' });
      const what = h('p', { class: 'muted small' });
      const sync = () => {
        const fresh = repo.value === NEW;
        branch.disabled = fresh;
        what.textContent = fresh
          ? `Creates a private repository with code only, excluding data and .env.`
          : name
            ? 'Empty branches receive this tub’s code. Otherwise, the branch replaces its code now.'
            : 'Include tub.yaml, compose.yaml and all required files.';
        if (!name && !tubName.value && repo.value !== NEW) {
          const guess = repo.value.split('/')[1]?.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') ?? '';
          if (TUB_NAME.test(guess)) tubName.value = guess;
        }
      };
      repo.addEventListener('change', sync);
      sync();
      const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, name ? (src ? 'Save' : 'Connect') : 'Deploy');
      const form = h(
        'form',
        {
          onsubmit: async (/** @type {SubmitEvent} */ e) => {
            e.preventDefault();
            submit.disabled = true;
            error.replaceChildren();
            const target = name ?? tubName.value;
            const slip = printSlip(name ? `Connect ${target} to GitHub` : `Deploy ${target} from GitHub`);
            try {
              let full = repo.value;
              if (full === NEW) {
                slip.note('Making a private repository');
                full = (await api('POST', '/v1/github/repos', { name: target })).fullName;
              }
              const r = await api('PUT', `/v1/tubs/${encodeURIComponent(target)}/source`, { repo: full, branch: branch.value.trim() || undefined, dir: dir.value.trim() });
              slip.done(true);
              if (r.published) slip.note(`Pushed its code to ${full}`);
              for (const w of r.deploy?.warnings ?? []) slip.note(`Warning: ${w.message}`);
              close();
              toast(r.published ? `${full} holds this tub now` : `Following ${full}`);
              if (after) await after();
              else location.hash = `#/tub/${encodeURIComponent(target)}`;
              if (r.deploy?.setup) setUp(target);
            } catch (err) {
              slip.done(false, err instanceof Error ? err.message : String(err));
              error.replaceChildren(errorBox(err));
              submit.disabled = false;
            }
          },
        },
        error,
        name ? null : h('label', { class: 'field' }, h('span', {}, 'Tub name'), tubName),
        h('label', { class: 'field' }, h('span', {}, 'Repository'), repo, repos.length ? null : h('span', { class: 'hint' }, `No repositories on ${gh.login} yet.`)),
        h('div', { class: 'grid-2' },
          h('label', { class: 'field' }, h('span', {}, 'Branch'), branch),
          h('label', { class: 'field' }, h('span', {}, 'Folder'), dir),
        ),
        what,
        h('div', { class: 'actions' }, submit),
      );
      if(name&&src)saveOnEdit(form,submit);
      body.replaceChildren(form);
    };
    load().catch((err) => body.replaceChildren(errorBox(err)));
    return [
      headline(name ? [src ? 'GitHub settings for' : 'Connect to GitHub', name] : 'Deploy from GitHub'),
      lead,
      body,
    ];
  });
}

/** Connecting with a token the owner made. @param {HTMLElement} error @param {() => Promise<void>} after @param {string} [cls] */
function githubTokenForm(error, after, cls = 'btn') {
  const token = h('input', { type: 'password', autocomplete: 'off', required: true, placeholder: 'ghp_… or github_pat_…', spellcheck: 'false' });
  return h(
    'form',
    {
      class: 'stack',
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        try {
          await api('PUT', '/v1/github/token', { token: token.value });
          toast('GitHub is connected');
        } catch (err) {
          error.replaceChildren(errorBox(err));
          return;
        }
        await after();
      },
    },
    h('label', { class: 'field' }, h('span', {}, 'Token'), token, h('span', { class: 'hint' }, 'A classic token with the repo scope, or a fine-grained one with Contents, Administration and Webhooks on the repositories tubs use.')),
    h('div', { class: 'actions' }, h('button', { class: cls, type: 'submit' }, 'Connect')),
  );
}

/** How long the code shows before GitHub opens by itself: `.gh-count-bar` in style.css runs as long. */
const GITHUB_CODE_MS = 3000;

/** GitHub's logo and a label, for the buttons that go there. @param {string} label @param {() => unknown} onclick @param {string} [cls] */
function githubBtn(label, onclick, cls = 'btn btn-primary btn-github') {
  return h('button', { class: cls, type: 'button', onclick }, h('img', { src: '/brands/github.svg', alt: '', width: 18, height: 18 }), h('span', {}, label));
}

/** Copies the code to type on GitHub, and says whether the browser let it. @param {string} code */
async function copyGithubCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    return true;
  } catch {
    return false; // no clipboard on plain http, or no permission
  }
}

/**
 * Opens GitHub's code page in a small window of its own (a tab on a phone).
 * Null when the browser blocked it. `noopener` would answer null either way,
 * so the link back to this page is cut by hand instead.
 * @param {string} url
 */
function openGithubWindow(url) {
  const w = Math.min(560, screen.availWidth);
  const tall = Math.min(740, screen.availHeight);
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - tall) / 2));
  const win = window.open(url, '_blank', `popup,width=${w},height=${tall},left=${left},top=${top}`);
  if (win) try { win.opener = null; } catch { /* already on github.com */ }
  return win;
}

/**
 * Connects the owner's GitHub account: shows the code (copied) for three
 * seconds, opens GitHub by itself, and closes once GitHub says yes. A browser
 * that blocks the window gets a button instead. Closing the popup early keeps
 * the code: the page behind shows it, with Cancel. `after` runs once it closes.
 * @param {() => Promise<void>} after
 */
function githubConnect(after) {
  const flow = githubFlow(() => d.close());
  const d = dialog(() => [h('h2', { tabindex: -1 }, 'Connect GitHub'), flow.el]);
  d.classList.add('github-dialog');
  d.addEventListener('close', () => {
    flow.stop();
    after().catch(() => undefined);
  });
  flow.start();
}

/**
 * The code, the wait and GitHub's answer, for whichever popup shows them.
 * @param {() => void} connected
 */
function githubFlow(connected) {
  /** @type {number | undefined} */
  let timer;
  let run = 0;
  /** @type {Window | null} */
  let win = null;
  const stage = h('div', { class: 'gh-connect' });

  /** @param {unknown} err */
  const failed = (err) => stage.replaceChildren(errorBox(err), githubBtn('Try again', start));

  const start = async () => {
    const mine = ++run;
    const current = () => mine === run;
    clearTimeout(timer);
    stage.replaceChildren(h('p', { class: 'loading' }, 'Getting a code'));
    /** @type {GitHubStatus} */
    let st;
    try {
      st = await api('POST', '/v1/github/connect');
    } catch (err) {
      if (current()) failed(err);
      return;
    }
    if (!current()) return;
    if (!st?.pending) return failed(new ApiError(502, 'GitHub gave no code'));
    const { userCode, verificationUri } = st.pending;
    const was = st.at;

    const lead = h('p', { class: 'lead' }, 'Enter this code on GitHub');
    const copied = h('span', { class: 'device-copied', role: 'status' });
    const copy = async () => {
      const ok = await copyGithubCode(userCode);
      copied.replaceChildren(...(ok ? [icon('check', 15), 'Copied'] : ['Press the code to copy it']));
      return ok;
    };
    const code = h('button', { class: 'device-code', type: 'button', 'aria-label': `Copy ${userCode}`, onclick: copy }, userCode);
    const foot = h('div', { class: 'gh-connect-foot' });

    const open = () => {
      clearTimeout(timer);
      win = openGithubWindow(verificationUri);
      if (win) foot.replaceChildren(
        h('p', { class: 'waiting' }, icon('loader', 15), 'Waiting for your approval'),
        githubBtn('Open GitHub again', open, 'btn btn-quiet'));
      else foot.replaceChildren(
        h('p', { class: 'gh-blocked', role: 'status' }, 'Your browser blocked the GitHub window.'),
        githubBtn('Open GitHub', open));
    };

    const left = h('b', {}, String(GITHUB_CODE_MS / 1000));
    foot.replaceChildren(
      h('p', { class: 'gh-count' }, 'Opening GitHub in ', left),
      h('div', { class: 'gh-count-bar', 'aria-hidden': 'true' }, h('i')));
    stage.replaceChildren(lead, h('div', { class: 'device' }, code, copied), foot);
    copy();

    const opensAt = performance.now() + GITHUB_CODE_MS;
    const tick = () => {
      if (!current()) return;
      const ms = opensAt - performance.now();
      if (ms <= 0) return open();
      left.textContent = String(Math.ceil(ms / 1000));
      timer = window.setTimeout(tick, ms % 1000 || 1000);
    };
    tick();

    // The approval happens on GitHub, and tubd hears of it: keep asking tubd.
    while (current()) {
      await new Promise((r) => { setTimeout(r, 2000); });
      if (!current()) return;
      /** @type {GitHubStatus | undefined} */
      const now = await api('GET', '/v1/github').catch(() => undefined); // offline for a moment
      if (!current()) return;
      if (!now || now.pending?.userCode === userCode) continue;
      clearTimeout(timer);
      if (now.connected && now.at !== was) {
        try { win?.close(); } catch { /* GitHub cut the link */ }
        toast(`GitHub is connected${now.login ? ' as ' + now.login : ''}`);
        run++;
        return connected();
      }
      return failed(new ApiError(400, now.pending ? 'A newer code was started somewhere else' : now.error ?? 'Connecting was cancelled'));
    }
  };
  return { el: stage, start, stop: () => { clearTimeout(timer); run++; } };
}

/** A code still waiting for approval, on the page itself: after a reload, or once the popup is closed. @param {NonNullable<GitHubStatus['pending']>} pending @param {() => Promise<void>} after */
function githubCode(pending, after) {
  return h(
    'div',
    { class: 'device' },
    h('p', { class: 'muted small' }, 'Enter this code on GitHub:'),
    h('code', { class: 'device-code' }, pending.userCode),
    h(
      'div',
      { class: 'row' },
      githubBtn('Copy and open GitHub', () => {
        copyGithubCode(pending.userCode);
        openGithubWindow(pending.verificationUri);
      }),
      h('span', { class: 'waiting muted small' }, icon('loader', 14), 'Waiting for your approval'),
      h(
        'button',
        {
          class: 'btn btn-small btn-quiet',
          type: 'button',
          onclick: async () => {
            await api('DELETE', '/v1/github/connect').catch(() => undefined);
            await after();
          },
        },
        'Cancel',
      ),
    ),
  );
}

/** The button that starts it. `after` runs when the popup closes, connected or not. @param {() => Promise<void>} after @param {string} [label] */
function githubStart(after, label = 'Connect GitHub') {
  return githubBtn(label, () => githubConnect(after));
}

/** Onboarding: connect GitHub, said in one line with a picture of a push going live. */
function githubStep() {
  /** @type {HTMLElement} */
  const flow = h(
    'div',
    { class: 'gh-flow', 'aria-hidden': 'true' },
    h('div', { class: 'gh-end' }, h('span', { class: 'gh-tile' }, h('img', { src: '/brands/github.svg', alt: '', width: 30, height: 30 })), h('span', { class: 'gh-label mono' }, 'git push')),
    crossing(() => flow.classList.contains('on')),
    h('div', { class: 'gh-end' }, h('span', { class: 'gh-tile gh-tub' }, h('img', { src: '/favicon.svg', alt: '', width: 34, height: 34 })), h('span', { class: 'gh-label mono' }, 'live')),
  );
  const action = h('div', { class: 'gh-action' }, h('p', { class: 'loading' }, 'Checking GitHub'));
  followFeature('github', action, () => draw().catch((err) => action.replaceChildren(errorBox(err))));
  /** @type {number | undefined} */
  let timer;
  const draw = async () => {
    clearTimeout(timer);
    const off = await stoppedFeature('github');
    if (off) {
      action.replaceChildren(h('p', { class: 'muted' }, offWords(off)), h('div', { class: 'gh-start' }, startFeature(off, draw)));
      return;
    }
    /** @type {GitHubStatus} */
    const gh = await api('GET', '/v1/github');
    if (!gh) return;
    flow.classList.toggle('on', gh.connected);
    stepDone(gh.connected);
    if (gh.connected) {
      action.replaceChildren(
        h(
          'div',
          { class: 'gh-done' },
          ghAvatar(gh.avatar, 32),
          h('span', {}, 'Connected as ', h('strong', {}, gh.login ?? 'you')),
          icon('check', 18),
        ),
      );
      return;
    }
    const error = h('div');
    if (gh.error) error.append(errorBox(new ApiError(400, gh.error)));
    const tokenForm = githubTokenForm(error, draw);
    if (!gh.device) {
      action.replaceChildren(error, tokenForm);
      return;
    }
    if (gh.pending) {
      action.replaceChildren(error, githubCode(gh.pending, draw));
      timer = window.setTimeout(() => action.isConnected && draw().catch(() => undefined), 3000);
      return;
    }
    const alt = h('details', { class: 'gh-alt' }, h('summary', {}, 'Use a token instead'), tokenForm);
    action.replaceChildren(error, h('div', { class: 'gh-start' }, githubStart(draw), alt));
  };
  draw().catch((err) => action.replaceChildren(errorBox(err)));
  return h('div', { class: 'gh-step' }, flow, action);
}

/** The GitHub account's picture, or GitHub's logo when it cannot load. @param {string | undefined} src @param {number} size */
function ghAvatar(src, size) {
  const logo = () => h('img', { src: '/brands/github.svg', alt: '', width: Math.round(size * 0.7), height: Math.round(size * 0.7) });
  if (!src) return logo();
  const img = h('img', { class: 'avatar', src, alt: '', width: size, height: size, referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(logo()), { once: true });
  return img;
}

/**
 * GitHub's sign-in where an agent asked for it: one button, then the code in
 * the same popup. Connected, the agent's request moves on by itself.
 */
async function githubAsk() {
  if (await stoppedFeature('github')) return { el: await settingsCard('github'), wide: true };
  /** @type {GitHubStatus} */
  const gh = await api('GET', '/v1/github');
  // Connected already, or a code waiting on GitHub: Settings' own row shows it, and what can be done about it.
  if (gh?.pending || (gh?.connected && !gh.refused)) return { el: await settingsCard('github'), wide: true };
  const el = h('div', { class: 'gh-ask' });
  const flow = githubFlow(() => el.replaceChildren(h('p', { class: 'loading' }, 'Connected')));
  const token = () => {
    const error = h('div', { role: 'alert' });
    el.replaceChildren(githubTokenForm(error, async () => el.replaceChildren(h('p', { class: 'loading' }, 'Connected')), 'btn btn-primary'), error);
    el.querySelector('input')?.focus();
  };
  if (!gh?.device) token();
  else el.append(
    githubBtn(gh.refused ? 'Connect again' : 'Connect GitHub', () => {
      el.replaceChildren(flow.el);
      flow.start();
    }),
    h('button', { class: 'btn btn-quiet', type: 'button', onclick: token }, 'Use a token'));
  return { el, stop: flow.stop };
}

/** Connecting with a token instead, in a popup of its own. @param {() => Promise<void>} after */
function githubTokenDialog(after) {
  dialog((close) => {
    const error = h('div', { role: 'alert' });
    return [h('h2', {}, 'Connect with a token'), githubTokenForm(error, async () => { close(); await after(); }, 'btn btn-primary'), error];
  });
}

/** Settings: the owner's GitHub account, as one row: how it stands, and the one thing to press. @param {boolean} [open] */
function githubCard(open) {
  const s = fold('github', 'GitHub', open);
  s.el.querySelector('summary .disc')?.replaceChildren(h('img', { src: '/brands/github.svg', alt: '', width: 22, height: 22 }));
  s.el.querySelector('summary .disc')?.classList.add('disc-brand');
  s.body.append(h('p', { class: 'loading' }, 'Checking GitHub'));
  /** @type {number | undefined} */
  let timer;
  let shown = '';
  const again = () => draw().catch((err) => s.body.replaceChildren(errorBox(err)));
  followFeature('github', s.el, again);
  const draw = async () => {
    clearTimeout(timer);
    const off = await stoppedFeature('github');
    if (off) {
      shown = '';
      s.status(off.failed ? 'Failed' : off.moving ? '' : 'Off', off.failed ? 'bad' : 'off');
      const row = identityCard(null, off.failed ? 'GitHub isn’t running' : 'GitHub is off', (off.failed ? off.reason : off.about) ?? '', startFeature(off, again));
      row.classList.add('github-row');
      s.body.replaceChildren(row);
      return;
    }
    /** @type {[GitHubStatus, Tunnel | undefined]} */
    const [gh, t] = await Promise.all([api('GET', '/v1/github'), api('GET', '/v1/tunnel').catch(() => undefined)]);
    if (!gh) return;
    const { pending } = gh;
    // The approval happens on GitHub: keep looking until it lands.
    if (pending) timer = window.setTimeout(() => s.el.isConnected && draw().catch(() => undefined), 3000);
    // Drawn only when something changed, so a button being pressed stays put.
    const now = JSON.stringify([gh, !!t?.dashboard]);
    if (now === shown) return;
    shown = now;

    /** @param {string} path @param {string} [done] */
    const drop = (path, done) => async () => {
      try {
        await api('DELETE', path);
        if (done) toast(done);
      } catch {
        // the toast says why
      }
      await draw();
    };
    const quiet = (/** @type {string} */ label, /** @type {() => unknown} */ onclick) => h('button', { class: 'btn btn-quiet', type: 'button', onclick }, label);
    const disconnect = drop('/v1/github', 'GitHub is disconnected. Revoke tubd on GitHub too if you are done with it.');
    const token = () => githubTokenDialog(draw);
    const who = gh.login ?? 'GitHub';

    /** @type {HTMLElement} */
    let row;
    if (pending) {
      s.status('Waiting for you on GitHub', 'warn');
      row = identityCard(null, h('span', { class: 'github-code' }, pending.userCode), 'Enter this code on GitHub to connect',
        quiet('Cancel', drop('/v1/github/connect')),
        githubBtn('Open GitHub', () => {
          copyGithubCode(pending.userCode).then((ok) => ok && toast('Code copied'));
          openGithubWindow(pending.verificationUri);
        }));
    } else if (gh.connected && gh.refused) {
      s.status('Connect again', 'warn');
      row = identityCard(ghAvatar(gh.avatar, 38), `${who} was signed out`, 'Pushes don’t deploy until you connect again',
        quiet('Disconnect', disconnect),
        gh.device ? githubStart(draw, 'Connect again') : githubBtn('Use a token', token));
    } else if (gh.connected) {
      s.status(gh.login ?? 'Connected', 'ok');
      row = identityCard(ghAvatar(gh.avatar, 38),
        gh.login ? out('https://github.com/' + encodeURIComponent(gh.login), { class: 'github-profile' }, gh.login, icon('external', 14)) : 'GitHub',
        t?.dashboard ? 'Each push deploys right away' : hint(h('span', {}, 'Checks for new commits every minute'), noteBody('Every minute', 'GitHub has no public address to reach this dashboard at. Connect a domain under Web addresses and pushes deploy right away.')),
        h('button', { class: 'btn btn-small btn-danger', type: 'button', onclick: disconnect }, 'Disconnect'));
    } else {
      s.status('Not connected', 'off');
      row = identityCard(null, 'Not connected', 'Connect once, then each push goes live',
        ...(gh.device ? [quiet('Use a token', token), githubStart(draw)] : [githubBtn('Use a token', token)]));
    }
    row.classList.add('github-row');
    s.body.replaceChildren(gh.error && !pending ? errorBox(new ApiError(400, gh.error)) : '', row);
  };
  draw().catch((err) => s.body.replaceChildren(errorBox(err)));
  return s.el;
}

/** When snapshots are taken and how many are kept. @param {Limits} l @param {boolean} [each] for every tub, not one */
function snapshotFacts(l, each = false) {
  return h('div', { class: 'settings-facts snapshot-facts' },
    settingFact('Schedule', l.everyHours ? every(l.everyHours).replace(/^./, c => c.toUpperCase()) : 'Off'),
    settingFact(each ? 'Kept per tub' : 'Kept', `Up to ${l.maxCount} ${l.maxCount === 1 ? 'copy' : 'copies'}`),
    settingFact(each ? 'Storage limit per tub' : 'Storage limit', bytes(l.maxBytes)));
}

/** Settings: how many snapshots every tub keeps unless it sets its own. @param {boolean} [open] */
function snapshotsCard(open) {
  const s = fold('camera', 'Snapshots', open);
  const pic = banner(s, 'chest');
  const draw = async () => {
    /** @type {Limits} */
    const l = await api('GET', '/v1/snapshots/defaults');
    if (!l) return;
    pic.set(l.maxCount > 0);
    s.status(`${l.maxCount} ${l.maxCount === 1 ? 'copy' : 'copies'} · ${bytes(l.maxBytes)} · ${every(l.everyHours)}`);
    s.body.replaceChildren(
      sectionAct(btn('gear', 'Change', { class: 'btn btn-small', onclick: () => limitsDialog(undefined, l, draw) })),
      snapshotFacts(l, true));
  };
  draw().catch((err) => s.body.replaceChildren(errorBox(err)));
  return s.el;
}

/**
 * Settings > Off-site copies: a bucket (S3, R2, B2, MinIO) every snapshot is
 * copied to, encrypted with a passphrase the owner keeps.
 * @param {boolean} [open]
 */
function offsiteCard(open) {
  const s = fold('cloud', 'Off-site copies', open);
  const pic = banner(s, 'bottle');
  /** @typedef {{ on: boolean, endpoint: string, region: string, bucket: string, prefix: string, accessKeyId: string, secretAccessKey: boolean, encrypted: boolean, keep: number, last?: { at: string, ok: boolean, tub?: string, error?: string } }} OffsiteView */
  const draw = async () => {
    if (await drawStopped('offsite', s, pic, draw)) return;
    /** @type {OffsiteView} */
    const o = await api('GET', '/v1/offsite');
    if (!o) return;
    pic.set(o.on);
    s.status(!o.on ? 'Off' : o.last && !o.last.ok ? 'The last copy failed' : '', !o.on ? 'off' : o.last && !o.last.ok ? 'bad' : 'ok');
    /** @param {string} label @param {string} key @param {Record<string, unknown>} props @param {string} [hintText] */
    const field = (label, key, props, hintText) => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'text', name: key, autocomplete: 'off', spellcheck: 'false', ...props }), hintText ? h('span', { class: 'hint' }, hintText) : null);
    const configure = () => setupDialog('Off-site copies', close => {
      const error = h('div');
      const result = h('div', { role: 'status', class: 'small muted' });
      const form = h(
        'form',
        {
          class: 'offsite-form',
          onsubmit: async (/** @type {SubmitEvent} */ e) => {
            e.preventDefault();
            error.replaceChildren();
            const data = new FormData(form);
            /** @type {Record<string, unknown>} */
            const body = {};
            for (const k of ['endpoint', 'region', 'bucket', 'prefix', 'accessKeyId']) body[k] = String(data.get(k) ?? '');
            for (const k of ['secretAccessKey', 'passphrase']) if (String(data.get(k) ?? '')) body[k] = String(data.get(k));
            body.keep = Number(data.get('keep'));
            body.on = data.get('on') === 'on';
            try {
              await api('PUT', '/v1/offsite', body);
              close();
              toast('Saved');
              await draw();
            } catch (err) {
              error.replaceChildren(errorBox(err));
            }
          },
        },
        error,
        h('p', { class: 'muted' }, 'Use an S3-compatible bucket. Test and Copy use saved settings.'),
        h('div', { class: 'offsite-grid' },
          field('Endpoint', 'endpoint', { type: 'url', value: o.endpoint, placeholder: 'https://<account>.r2.cloudflarestorage.com' }),
          field('Region', 'region', { value: o.region, placeholder: 'auto' }, 'R2: auto. S3 and B2: bucket region.'),
          field('Bucket', 'bucket', { value: o.bucket, placeholder: 'tubs-backups' }),
          field('Folder', 'prefix', { value: o.prefix, placeholder: 'tubs' }),
          field('Key ID', 'accessKeyId', { value: o.accessKeyId }),
          field('Secret key', 'secretAccessKey', { type: 'password', placeholder: o.secretAccessKey ? 'Saved. Type to replace.' : '' }),
          field('Passphrase', 'passphrase', { type: 'password', placeholder: o.encrypted ? 'Saved. Type to replace.' : 'Recommended' }, 'Save it separately. Encrypted copies require it.'),
          field('Copies/tub', 'keep', { type: 'number', min: '1', max: '1000', value: String(o.keep) }),
        ),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'on', checked: o.on }), h('span', {}, 'Copy each new snapshot')),
        o.last ? h('p', { class: o.last.ok ? 'muted small' : 'small offsite-bad' }, o.last.ok ? `Last copy ${ago(o.last.at)}${o.last.tub ? `, of ${o.last.tub}` : ''}.` : `The last copy failed ${ago(o.last.at)}: ${o.last.error ?? ''}`) : null,
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn btn-primary btn-small', type: 'submit' }, 'Save'),
          btn('zap', 'Test', {
            class: 'btn btn-small btn-quiet',
            type: 'button',
            disabled: !o.endpoint,
            onclick: async () => {
              result.textContent = 'Testing saved destination…';
              const slip = printSlip('Off-site storage test');
              try {
                const r = await api('POST', '/v1/offsite/test', {});
                slip.done(true, undefined, r.ms);
                result.textContent = 'Connected in ' + r.ms + ' ms.';
              } catch (err) {
                result.replaceChildren(errorBox(err));
                slip.done(false, err instanceof Error ? err.message : String(err));
              }
            },
          }),
          btn('upload', 'Copy all', {
            class: 'btn btn-small btn-quiet',
            type: 'button',
            disabled: !o.on,
            onclick: async () => {
              result.textContent = 'Copying snapshots…';
              const slip = printSlip('Copying snapshots off-site');
              try {
                const r = await api('POST', '/v1/offsite/sync', {});
                slip.done(true);
                result.textContent = r.copied.length ? 'Copied ' + r.copied.length + ' snapshots.' : 'All snapshots are up to date.';
                slip.note(result.textContent);
              } catch (err) {
                result.replaceChildren(errorBox(err));
                slip.done(false, err instanceof Error ? err.message : String(err));
              }
              await draw();
            },
          }),
        ),
        result,
      );
      const save=form.querySelector('button[type=submit]');
      if(save instanceof HTMLButtonElement){
        form.append(h('div',{class:'actions offsite-save'},save));
        saveOnEdit(form,save);
      }
      return form;
    });
    s.body.replaceChildren(sectionAct(btn('gear', o.bucket ? 'Change' : 'Set up', { class: 'btn btn-small offsite-open', onclick: configure })),
      ...(o.bucket ? [h('div', { class: 'settings-facts' },
        settingFact(o.last && !o.last.ok ? 'Failed' : 'Last copy', o.last ? ago(o.last.at) : 'None yet'),
        settingFact('Kept per tub', `${o.keep} ${o.keep === 1 ? 'copy' : 'copies'}`),
        settingFact(o.encrypted ? 'Encrypted copies' : 'Unencrypted copies', o.bucket))] : [h('p', { class: 'muted small set-none' }, 'Keep a second copy of every snapshot in an S3-compatible bucket.')]));
  };
  draw().catch((err) => s.body.replaceChildren(errorBox(err)));
  return s.el;
}

/**
 * A popup's title. One that names what to check (a time, a build, a tub, an
 * address) is two parts: what happens, small and dim, then that name on a
 * line of its own, large.
 * @typedef {string | [act: string, key: string]} Headline
 */

/** @param {Headline} title @param {Node | null} [mark] */
function headline(title, mark = null) {
  if (typeof title === 'string') return h('h2', {}, mark, title);
  const key = title[1];
  // A long name is a step smaller. A path or address breaks after a slash or a dot, not inside a word.
  const long = key.length > 24 || key.split(/\s/).some((w) => w.length > 16);
  return h('h2', { class: 'ask' }, mark, h('span', { class: 'ask-act' }, title[0]), ' ',
    h('strong', { class: long ? 'ask-key long' : 'ask-key' }, ...key.split(/(?<=[/.@_])/).flatMap((part, i) => (i ? [h('wbr'), part] : [part]))));
}

/** The words to notice in a popup's explanation: a name, an address, what is lost. @param {string} text */
const notable = (text) => h('b', { class: 'ask-word' }, text);

/** When something was made, as a date and time to pick out: "25 Dec 2026, 15:45". @param {string} iso */
const dateTime = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Asks before something that can't be had back, in words: what will happen,
 * and a button named for it. Resolves true when the owner goes ahead. With
 * `cancel` it also draws a Cancel. With `run` it stays open until that is
 * done, and says why if it fails. With `bin` the thing hangs over a dustbin,
 * and pulling it in is the same as the button. `body` is something to fill in
 * first: `ready` gets what turns the button on.
 * @param {{ title: Headline, words?: string | (Node | string)[], act: string, danger?: boolean, icon?: string, preview?: HTMLElement, body?: HTMLElement, ready?: (set: (yes: boolean) => void) => void, cancel?: boolean, run?: () => Promise<void>, bin?: Binned }} o
 * @returns {Promise<boolean>}
 */
function confirmDialog(o) {
  return new Promise((resolve) => {
    let yes = false;
    /** @type {ReturnType<typeof dustbin> | undefined} */
    let bin;
    const d = dialog((close) => {
      const error = h('div');
      const go = h('button', { type: 'button', class: o.danger ? 'btn btn-danger' : 'btn btn-primary', onclick: async () => {
        if (go.disabled) return;
        const fell = bin?.drop();
        if (o.run) {
          go.disabled = true;
          go.setAttribute('aria-busy', 'true');
          error.replaceChildren();
          try {
            await o.run();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            go.disabled = false;
            go.removeAttribute('aria-busy');
            await fell;
            bin?.back();
            return;
          }
        }
        await fell;
        bin?.done();
        yes = true;
        close();
      } }, o.act);
      if (o.bin) bin = dustbin({ ...o.bin, onDrop: () => go.click() });
      o.ready?.((yes) => { if (!go.hasAttribute('aria-busy')) go.disabled = !yes; });
      return [
        bin?.el ?? null,
        headline(o.title),
        o.preview ?? null,
        o.body ?? null,
        o.words ? h('p', { class: 'lead' }, o.words) : null,
        o.run ? error : null,
        h('div', { class: 'actions' }, o.cancel ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: close }, 'Cancel') : null, go),
      ];
    }, [o.title, o.preview?.getAttribute('aria-label')].flat().filter(Boolean).join(' '));
    d.classList.add('confirm-dialog');
    d.addEventListener('close', () => resolve(yes));
    bin?.open(d);
  });
}

/**
 * confirmDialog for a change that the page shows. Closed before that is done,
 * it still waits for it, and says it when it fails.
 * @param {Parameters<typeof confirmDialog>[0] & { run: () => Promise<void> }} o
 * @returns {Promise<boolean | undefined>} whether it worked; undefined when it was never tried. One that
 *   failed can have gone through before the answer was lost, so the page is drawn again after that too.
 */
async function confirmChange(o) {
  /** @type {Promise<void> | undefined} */
  let going;
  let tried = false;
  const yes = await confirmDialog({ ...o, run: () => {
    tried = true;
    return going = o.run().finally(() => { going = undefined; });
  } });
  if (yes || !going) return tried ? yes : undefined;
  return going.then(() => true, (err) => { toast(err instanceof Error ? err.message : String(err), 'bad'); return false; });
}

/**
 * What hangs over the dustbin: how to find the thing on the page, and a
 * drawing for when it is not on it.
 * @typedef {{ piece: HTMLElement, from?: () => Element | null | undefined }} Binned
 */

/** A folder for the dustbin. @param {string} name @param {string | undefined} color @param {() => Element | null | undefined} from @returns {Binned} */
const binnedFolder = (name, color, from) => ({ piece: folderCard({ sheets: [], name: h('span', { class: 'folder-card-name' }, name), words: [], more: h('span'), color }), from });

// ---- Dialogs ----------------------------------------------------------------

/**
 * Opens a popup: a title, what it asks and one thing to press, straight on the
 * dimmed page. Escape or a press outside closes it, so it draws no Cancel;
 * once something is filled in, the first press outside only says so. The close
 * button is for keyboards and screen readers: it shows when focus is on it.
 * Popups that are tools of their own (a terminal, a log) pass `plain` false
 * and draw their own window.
 * @param {(close: () => void) => (Node | null)[]} build
 * @param {string} [label]
 * @param {boolean} [plain]
 */
function dialog(build, label, plain = true) {
  const d = h('dialog', {});
  const close = () => d.close();
  if (plain) {
    d.classList.add('popup');
    d.append(iconBtn('x', 'Close', { class: 'popup-close', onclick: close }));
  }
  d.append(...build(close).filter((x) => x !== null));
  if (label) {
    d.setAttribute('aria-label', label);
    const words = d.querySelector('p');
    if (words) {
      words.id = 'confirm-effect';
      d.setAttribute('aria-describedby', words.id);
    }
  }
  d.addEventListener('close', () => d.remove());
  if (plain) closeOutside(d);
  document.body.append(d);
  d.showModal();
  if (plain && !label) /** @type {HTMLElement | null} */ (d.querySelector(':is(input, select, textarea):not([type=file], [type=hidden], [readonly], :disabled)'))?.focus();
  return d;
}

/**
 * A press that begins and ends outside the popup closes it. What was typed is
 * not lost to one stray press: the first says so, the next closes. A popup
 * marked `hold` shows something once, and only its own button closes it.
 * @param {HTMLDialogElement} d
 */
function closeOutside(d) {
  let outside = false;
  let touched = false;
  let warned = false;
  const note = h('p', { class: 'popup-note', role: 'status' });
  d.append(note);
  d.addEventListener('input', (e) => {
    touched ||= !(e.target instanceof HTMLInputElement && e.target.type === 'search');
    warned = false;
    note.textContent = '';
  });
  d.addEventListener('pointerdown', (e) => {
    const box = d.getBoundingClientRect();
    const onBar = e.clientX > box.left + d.clientWidth && e.clientX < box.right;
    outside = e.target === d && !onBar;
  });
  d.addEventListener('mousedown', (e) => { if (outside) e.preventDefault(); }); // the field being typed in keeps the cursor
  d.addEventListener('click', (e) => {
    if (e.target !== d || !outside) return;
    if (d.querySelector('[aria-busy=true], progress:not([hidden])')) return;
    if ('hold' in d.dataset) return void (note.textContent = d.dataset.hold ?? '');
    if (touched && !warned) {
      warned = true;
      note.textContent = 'Press again to discard';
      return;
    }
    d.close();
  });
}

/**
 * Deploy a new tub, or update one when `existing` is given: a tub zip, or a
 * plain Docker Compose file (picked, dropped or pasted), which becomes a tub
 * as it is.
 * @param {string} [existing]
 */
function deployDialog(existing) {
  dialog((close) => {
    const error = h('div');
    const file = h('input', { type: 'file', accept: '.zip,application/zip,.yml,.yaml', class: 'drop-input' });
    /** @type {File | undefined} */
    let picked;
    const dropLabel = h('span', { class: 'drop-text' }, h('b', {}, 'Choose a file'), ' or drop it here', h('span', { class: 'hint' }, 'Tub zip, compose.yaml or docker-compose.yml'));
    const drop = h('label', { class: 'drop' }, icon('upload', 22), dropLabel, file);
    const paste = h('textarea', { class: 'paste', rows: 10, spellcheck: 'false', placeholder: 'services:\n  web:\n    image: nginx\n    ports: ["8080:80"]', 'aria-label': 'compose.yaml' });
    const pasteFold = h('details', { class: 'paste-fold' }, h('summary', {}, icon('file', 15), 'Paste Compose file'), paste);
    const name = h('input', {
      type: 'text',
      required: true,
      readOnly: !!existing,
      value: existing ?? '',
      // Escaped dash: browsers compile pattern attributes with the v flag.
      pattern: '[a-z][a-z0-9\\-]{1,30}[a-z0-9]',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    const pass = h('input', { type: 'password', autocomplete: 'off' });
    const passField = h('label', { class: 'field' }, h('span', {}, 'Passphrase'), pass, h('span', { class: 'hint' }, 'Encrypted zips only.'));
    const bar = h('progress', { max: 1, value: 0, hidden: true });
    const note = h('p', { class: 'muted small' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, existing ? 'Update' : 'Deploy');
    const title = headline(existing ? ['Update', existing] : 'Deploy');
    const nameHint = h('span', { class: 'hint' }, existing ? 'Replaces code. Keeps data, secrets and port.' : 'Lowercase letters, digits and dashes.');
    const replaces = h('p', { class: 'notice deploy-replaces', hidden: true });
    // A name already in use updates that tub: the dialog says so plainly before anyone presses the button.
    /** @type {Set<string>} */
    let taken = new Set();
    const named = () => {
      const hit = !existing && taken.has(name.value.trim());
      const label = hit ? `Update ${name.value.trim()}` : existing ? 'Update' : 'Deploy';
      submit.textContent = label;
      const updates = hit ? name.value.trim() : existing;
      const now = headline(updates ? ['Update', updates] : 'Deploy');
      title.className = now.className;
      title.replaceChildren(...now.childNodes);
      replaces.hidden = !hit;
      if (hit) replaces.replaceChildren(icon('alert', 16), h('span', {}, `Replaces code for ${name.value.trim()}. Data, secrets and port stay.`));
    };
    if (!existing) {
      api('GET', '/v1/tubs').then((/** @type {Tub[] | null} */ list) => {
        taken = new Set((list ?? []).map((t) => t.name));
        named();
      }, () => undefined);
      name.addEventListener('input', named);
    }

    /** @param {File | undefined} f */
    const pick = (f) => {
      picked = f;
      if (!f) return;
      const yaml = /\.ya?ml$/i.test(f.name);
      dropLabel.replaceChildren(icon(yaml ? 'file' : 'box', 16), h('b', {}, f.name), h('span', { class: 'hint' }, `${yaml ? 'Compose file' : 'Tub zip'} · ${bytes(f.size)}`));
      drop.classList.add('picked');
      passField.hidden = yaml;
      if (existing || name.value) return;
      // A compose file says little about its name: its folder is not sent, so only a name like shop.yaml helps.
      const base = yaml ? (/^(docker-)?compose\.ya?ml$/i.test(f.name) ? '' : f.name.replace(/\.ya?ml$/i, '')) : f.name.replace(/(\.tub)?\.zip$/i, '').replace(/-template$/i, '');
      const guess = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
      if (TUB_NAME.test(guess)) name.value = guess;
      named();
    };
    file.addEventListener('change', () => pick(file.files?.[0]));
    drop.addEventListener('dragover', (e) => (e.preventDefault(), drop.classList.add('over')));
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      pick(e.dataTransfer?.files?.[0]);
    });
    paste.addEventListener('input', () => (passField.hidden = !!paste.value.trim() || passField.hidden));

    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          const text = pasteFold.open ? paste.value.trim() : '';
          const f = text ? new File([text + '\n'], 'compose.yaml', { type: 'application/yaml' }) : picked;
          if (!f) return void error.replaceChildren(h('p', { class: 'form-error' }, 'Choose a tub zip or a compose file, or paste one.'));
          error.replaceChildren();
          submit.disabled = true;
          submit.setAttribute('aria-busy', 'true');
          bar.hidden = false;
          note.replaceChildren(pending('Uploading'));
          const slip = printSlip(`${existing ? 'Update' : 'Deploy'} ${name.value}`);
          slip.note(`${f.name} · ${bytes(f.size)}`);
          try {
            const r = await uploadTub(name.value, f, pass.value, (x) => {
              bar.value = x;
              if (x >= 1) {
                bar.removeAttribute('value'); // indeterminate while tubd works
                note.replaceChildren(pending('Deploying. Building images may take a few minutes.'));
              }
            });
            slip.done(true);
            close();
            if (!r.setup) toast(r.created ? 'A new tub.' : 'The code is new; its data was kept.');
            for (const w of r.warnings ?? []) slip.note(`Note${w.service ? ` on ${w.service}` : ''}: ${w.message}`);
            const target = `#/tub/${encodeURIComponent(r.name)}`;
            if (location.hash === target) route();
            else location.hash = target; // hashchange routes
            if (r.setup) setUp(r.name);
          } catch (err) {
            slip.done(false, err instanceof Error ? err.message : String(err));
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            submit.removeAttribute('aria-busy');
            bar.hidden = true;
            note.replaceChildren();
          }
        },
      },
      error,
      h('div', { class: 'field' }, h('span', {}, existing ? 'New version' : 'File'), drop, pasteFold),
      h(
        'label',
        { class: 'field' },
        h('span', {}, 'Name'),
        name,
        nameHint,
      ),
      replaces,
      passField,
      bar,
      note,
      h('div', { class: 'actions' }, submit),
    );
    return [
      title,
      form,
    ];
  });
}

/** Export a tub: all of it, or a template (the code only, to share). @param {string} name */
function exportDialog(name) {
  dialog((close) => {
    const error = h('div');
    /** @param {'full' | 'template'} value @param {string} title @param {string} words @param {string} ic */
    const kind = (value, title, words, ic) =>
      h(
        'label',
        { class: 'kind' },
        h('input', { type: 'radio', name: 'kind', value, checked: value === 'full' }),
        h('span', { class: 'kind-body' }, h('span', { class: 'kind-title' }, icon(ic, 16), title), h('span', { class: 'kind-words' }, words)),
      );
    const kinds = h(
      'fieldset',
      { class: 'kinds' },
      h('legend', {}, 'Contents'),
      kind('full', 'Full', 'Code, data and secrets.', 'box'),
      kind('template', 'Template', 'Code only. New copies start with fresh secrets.', 'copy'),
    );
    const offline = h('input', { type: 'checkbox' });
    const pass = h('input', { type: 'password', autocomplete: 'new-password' });
    const again = h('input', { type: 'password', autocomplete: 'new-password' });
    const bar = h('progress', { hidden: true });
    const note = h('p', { class: 'muted small' });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Export');
    const template = () => /** @type {HTMLInputElement | null} */ (kinds.querySelector('input:checked'))?.value === 'template';
    const passHint = h('span', { class: 'hint', id: 'export-hint' });
    pass.setAttribute('aria-describedby', passHint.id);
    const sync = () => {
      passHint.textContent = template() ? 'Optional. Templates contain no secrets.' : 'Optional. Encrypts secrets and files except the run guide.';
    };
    kinds.addEventListener('change', sync);
    sync();
    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          error.replaceChildren();
          if (pass.value !== again.value) return error.replaceChildren(errorBox(new ApiError(400, 'the passphrases do not match')));
          submit.disabled = true;
          bar.hidden = false;
          note.textContent = template() ? 'Exporting code.' : 'Services that write data pause during database backup.';
          try {
            const r = await api('POST', `/v1/tubs/${encodeURIComponent(name)}/export`, {
              kind: template() ? 'template' : 'full',
              offline: offline.checked,
              passphrase: pass.value || undefined,
              download: true,
            });
            const a = h('a', { href: r.url, download: r.filename, hidden: true });
            document.body.append(a);
            a.click();
            a.remove();
            close();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            bar.hidden = true;
            note.textContent = '';
          }
        },
      },
      error,
      kinds,
      h(
        'label',
        { class: 'check' },
        offline,
        h('span', {}, 'Include images', h('br'), h('span', { class: 'muted small' }, 'Larger zip for offline use.')),
      ),
      h('div', { class: 'build-pair' },
        h('label', { class: 'field' }, h('span', {}, 'Passphrase'), pass),
        h('label', { class: 'field' }, h('span', {}, 'Confirm passphrase'), again),
        passHint,
      ),
      bar,
      note,
      h('div', { class: 'actions' }, submit),
    );
    return [
      headline(['Export', name]),
      form,
    ];
  });
}

/**
 * Deletes a tub and everything it holds. Its name is typed first: until then
 * the lid of the bin stays shut.
 * @param {Tub} t
 */
function deleteDialog(t) {
  const { name } = t;
  /** @type {ReturnType<typeof dustbin> | undefined} */
  let bin;
  const d = dialog((close) => {
    const error = h('div');
    const confirm = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
    const submit = btn('trash', 'Delete', { class: 'btn btn-danger', type: 'submit', disabled: true });
    let deleting = false;
    confirm.addEventListener('input', () => (submit.disabled = deleting || confirm.value !== name));
    const form = h(
      'form',
      {
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          if (deleting || confirm.value !== name) return;
          deleting = confirm.readOnly = submit.disabled = true;
          submit.setAttribute('aria-busy', 'true');
          error.replaceChildren();
          const fell = bin?.drop();
          try {
            await api('DELETE', `/v1/tubs/${encodeURIComponent(name)}?confirm=${encodeURIComponent(confirm.value)}`);
            await fell;
            bin?.done();
            close();
            // The popup may have been closed and the page left before it was done.
            if (location.hash.split('/')[2] === encodeURIComponent(name)) location.hash = '#/tubs';
          } catch (err) {
            error.replaceChildren(errorBox(err));
            deleting = confirm.readOnly = submit.disabled = false;
            submit.removeAttribute('aria-busy');
            await fell;
            bin?.back();
          }
        },
      },
      error,
      h('label', { class: 'field' }, h('span', {}, `Type ${name}`), confirm),
      h('div', { class: 'actions' }, submit),
    );
    bin = dustbin({
      piece: tubMark(t),
      from: () => document.querySelector('.hero .mark-btn > .mark'),
      ready: () => confirm.value === name,
      onDrop: () => form.requestSubmit(),
      onShut: () => confirm.focus(),
    });
    return [
      bin.el,
      headline(['Delete', name]),
      h('p', { class: 'lead' }, 'This stops the tub and ', notable('permanently deletes'), ' its folder, data, secrets, images, snapshots and web addresses. Use Export first to keep a copy.'),
      form,
    ];
  }, `Delete ${name}`);
  bin?.open(d);
  d.querySelector('input')?.focus();
}

/** The names in the icon library, fetched once. @type {Promise<string[]> | undefined} */
let iconNames;
function loadIconNames() {
  return iconNames ??= api('GET', '/v1/icons').then(r => r?.names ?? []).catch(() => {
    iconNames = undefined;
    return [];
  });
}
/** Show popular icons first when browsing the full library. */
const STARTER_ICONS = ['box', 'rocket', 'globe', 'book-open', 'notebook-pen', 'camera', 'music', 'gamepad-2', 'shopping-cart', 'calendar', 'message-circle', 'mail', 'heart', 'star', 'zap', 'cloud', 'database', 'code', 'terminal', 'bot', 'cpu', 'wrench', 'house', 'map', 'image', 'film', 'file-text', 'chart-bar', 'wallet', 'users', 'lock', 'key', 'leaf', 'sun', 'moon', 'flame', 'coffee', 'gift', 'flag', 'bell', 'bookmark', 'archive', 'layers', 'package', 'radio', 'wifi', 'printer', 'palette', 'pen-tool', 'graduation-cap', 'flask-conical', 'dumbbell', 'plane', 'car', 'bike', 'utensils', 'paw-print', 'sprout', 'gem', 'trophy'];
const ICON_COLORS = ['#ff4d3d', '#ff9f1c', '#f5d547', '#3ddc97', '#2ec4b6', '#4d9de0', '#9b7bff', '#ff6fae', '#f2f0ee'];
const ICON_MAX_BYTES = 512 * 1024;

/** A library icon drawn in the current colour. @param {string} name */
function libraryIcon(name) {
  const g = h('i');
  const u = `url("/v1/icons/${name}.svg")`;
  g.style.maskImage = u;
  g.style.setProperty('-webkit-mask-image', u);
  return g;
}

/** The first letter of a tub's name, drawn like an icon so it scales as one. @param {string} name */
function letterIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'letter');
  svg.setAttribute('aria-hidden', 'true');
  const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  for (const [k, v] of [['x', '12'], ['y', '12'], ['text-anchor', 'middle'], ['dominant-baseline', 'central']]) text.setAttribute(k, v);
  text.textContent = [...name][0]?.toUpperCase() ?? '';
  svg.append(text);
  return svg;
}

/**
 * A tub's own mark, with its status as a small badge on the corner. The icon
 * the owner or the tub chose comes first: its own image, or a library icon
 * in white on its colour. Without one, a known app shows its logo and any
 * other tub its first letter, on a colour from its name.
 * @param {{ name?: string, app?: string, icon?: string, iconUrl?: string, color?: string }} t
 * @param {{ tone: string, icon: string, label: string }} [st] @param {string} [size]
 */
function tubMark(t, st, size = '') {
  const el = h('span', { class: `mark ${size}` });
  const solid = () => {
    const color = t.color ?? (t.name ? tubColor(t.name) : undefined);
    if (color) {
      el.classList.add('solid');
      el.classList.toggle('pale', paleColor(color));
      el.style.setProperty('--c', color);
    }
    return t.icon || !t.name ? libraryIcon(t.icon ?? 'box') : letterIcon(t.name);
  };
  if (t.iconUrl) el.append(h('img', { src: t.iconUrl, alt: '' }));
  else if (t.app && !t.icon) {
    el.classList.add('app-logo', ...(FULL.has(t.app) ? ['full'] : LIGHT.has(t.app) ? ['light'] : []));
    el.append(h('img', { src: `/template-icons/${encodeURIComponent(t.app)}.png`, alt: '', onerror: (/** @type {Event} */ e) => {
      el.classList.remove('app-logo', 'full', 'light');
      /** @type {Element} */ (e.currentTarget).replaceWith(solid());
    } }));
  } else el.append(solid());
  if (st) el.append(hint(h('span', { class: 'badge', dataset: { tone: st.tone } }, icon(st.icon, size === 'big' ? 13 : 11)), st.label));
  return el;
}

/**
 * The instance shares one mark between the Home link, About and the picker.
 * @param {IconLook} [look]
 */
function dashboardMark(look = {}) {
  const custom = look.icon || look.iconUrl;
  const mark = tubMark(custom ? look : { iconUrl: '/brands/instance-hat.svg' }, undefined,
    custom ? 'instance-mark' : 'instance-mark sailor');
  // The instance's icon stays a line on the dark rail, unlike its tubs.
  mark.classList.remove('solid', 'pale');
  if (look.iconUrl) mark.querySelector('img')?.addEventListener('error', () => mark.replaceWith(dashboardMark()), { once: true });
  return mark;
}

/** @param {Instance} inst */
function updateHomeMark(inst) {
  homeProfile = inst.profile;
  homeName = inst.name ?? '';
  pageTitle(tabPage);
  document.querySelector('.helm')?.replaceChildren(dashboardMark(inst.profile));
  const overview = document.querySelector('[data-nav=overview]');
  overview?.querySelector('.instance-mark')?.remove();
  overview?.append(dashboardMark(inst.profile));
  machines.is(inst);
}

/** @param {IconLook & {name: string}} target @param {(() => Promise<void>) | undefined} refresh @param {boolean} [instance]
 * @param {(look: IconLook, file?: File) => void} [draft] Onboarding commits the choice together with the name on Next. */
function iconDialog(target, refresh, instance = false, draft) {
  const path = instance ? '/v1/instance/icon' : '/v1/tubs/' + encodeURIComponent(target.name) + '/icon';
  const dialogEl = dialog((close) => {
    /** @type {IconLook} */
    const look = { icon: target.icon, iconUrl: target.iconUrl, color: target.color };
    /** @type {File | undefined} */
    let image;
    let changedIcon = false;
    const error = h('div');
    const preview = h('span');
    const grid = h('div', { class: 'pick-grid', role: 'listbox', 'aria-label': 'Icons' });
    const swatches = h('div', { class: 'swatches' });
    const search = h('input', { type: 'search', placeholder: 'Search icons', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search icons' });
    const count = h('span', { class: 'muted small' });
    /** @type {string[]} */
    let names = [];

    const drawPreview = () => {
      save.hidden=!image && look.icon===target.icon && look.iconUrl===target.iconUrl && look.color===target.color;
      preview.replaceChildren(instance ? dashboardMark(look) : tubMark({ ...look, name: target.name, app: target.app }, undefined, 'big'));
      swatches.hidden = !!draft || (instance && !look.icon);
    };
    /** @type {string[]} */
    let results = [];
    // Keep the scroll range, but only mount SVG masks near the visible rows.
    const visibleIcons = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) target.replaceChildren(libraryIcon(target.getAttribute('title') ?? ''));
        else target.replaceChildren();
      }
    }, { root: grid, rootMargin: '110px 0px' });
    const appendIcons = () => {
      const start = grid.childElementCount;
      const page = results.slice(start, start + 60);
      grid.append(...page.map((n, i) => {
        const option = h('button', {
          type: 'button', class: 'icon-pick', role: 'option', title: n,
          'aria-label': n, 'aria-selected': String(!look.iconUrl && look.icon === n),
          'aria-posinset': start + i + 1, 'aria-setsize': results.length,
          onclick: () => {
            look.icon = n;
            look.iconUrl = undefined;
            image = undefined;
            changedIcon = true;
            grid.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
            option.setAttribute('aria-selected', 'true');
            drawPreview();
          },
        });
        visibleIcons.observe(option);
        return option;
      }));
    };
    grid.addEventListener('scroll', () => {
      if (grid.scrollTop > 0 && grid.childElementCount < results.length && grid.scrollHeight - grid.scrollTop <= 2 * grid.clientHeight) appendIcons();
    });
    const drawGrid = () => {
      const q = search.value.trim().toLowerCase().replace(/\s+/g, '-');
      if (q) results = names.filter(n => n.includes(q));
      else {
        const remaining = new Set(names);
        results = [...STARTER_ICONS.filter(n => remaining.delete(n)), ...remaining];
      }
      count.textContent = q ? `${results.length} found` : '';
      visibleIcons.disconnect();
      grid.replaceChildren();
      grid.scrollTop = 0;
      if (q && !results.length) grid.append(h('p', { class: 'muted small' }, 'No icon by that name. Try another word, or upload your own.'));
      else appendIcons();
    };
    const drawSwatches = () => {
      const custom = h('input', { type: 'color', value: look.color ?? '#f2f0ee', 'aria-label': 'Another colour', title: 'Another colour' });
      custom.addEventListener('input', () => {
        look.color = custom.value;
        dialogEl.style.setProperty('--c', custom.value);
        drawPreview();
      });
      swatches.replaceChildren(
        h('button', { type: 'button', class: 'swatch none', title: 'No colour', 'aria-label': 'No colour', 'aria-pressed': String(!look.color), onclick: () => pick(undefined) }, icon('x', 14)),
        ...ICON_COLORS.map((c) => h('button', { type: 'button', class: 'swatch', style: `--c: ${c}`, title: c, 'aria-label': `Colour ${c}`, 'aria-pressed': String(look.color === c), onclick: () => pick(c) })),
        custom,
      );
    };
    const pick = (/** @type {string | undefined} */ c) => {
      look.color = c;
      if (c) dialogEl.style.setProperty('--c', c);
      else dialogEl.style.removeProperty('--c');
      drawPreview();
      drawSwatches();
    };

    const file = h('input', { type: 'file', accept: '.svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp', hidden: true });
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      if (!f) return;
      error.replaceChildren();
      if (f.size > ICON_MAX_BYTES) return error.replaceChildren(errorBox(new ApiError(413, `That image is ${(f.size / 1024).toFixed(0)} KB. An icon can be at most ${ICON_MAX_BYTES / 1024} KB.`)));
      const reader = new FileReader();
      const unreadable = () => {
        save.disabled = false;
        error.replaceChildren(errorBox(new ApiError(400, 'Choose a valid SVG, PNG, JPEG or WebP image.')));
      };
      save.disabled = true;
      reader.onerror = unreadable;
      reader.onload = async () => {
        const previewImage = new Image();
        previewImage.src = String(reader.result);
        try { await previewImage.decode(); } catch { return unreadable(); }
        save.disabled = false;
        image = f;
        look.icon = undefined;
        look.iconUrl = previewImage.src;
        changedIcon = true;
        grid.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
        drawPreview();
      };
      reader.readAsDataURL(f);
    });

    const save = btn('check', draft ? 'Choose' : 'Save', { class: 'btn btn-primary' });
    save.addEventListener('click', async () => {
      if (draft) {
        draft(look, image);
        close();
        return;
      }
      save.disabled = true;
      error.replaceChildren();
      try {
        if (image) await api('PUT', path, image);
        if (instance) {
          if (look.icon && !look.iconUrl) await api('PUT', path, { icon: look.icon, color: look.color });
        } else {
          await api('PUT', path, { ...(changedIcon && !image ? { icon: look.icon ?? null } : {}), color: look.color ?? null });
        }
        close();
        await refresh?.();
      } catch (err) {
        error.replaceChildren(errorBox(err));
        save.disabled = false;
      }
    });
    const reset = btn('refresh', 'Default', {
      class: 'btn btn-quiet',
      onclick: async () => {
        if (draft) {
          draft({});
          close();
          return;
        }
        try {
          await api('DELETE', path);
          close();
          await refresh?.();
        } catch (err) {
          error.replaceChildren(errorBox(err));
        }
      },
    });

    search.addEventListener('input', drawGrid);
    loadIconNames().then((n) => {
      if (!dialogEl.open) return;
      names = n;
      drawGrid();
    });
    drawPreview();
    drawSwatches();
    queueMicrotask(() => {
      dialogEl.addEventListener('close', () => visibleIcons.disconnect(), { once: true });
      if (look.color) dialogEl.style.setProperty('--c', look.color);
    });
    return [
      headline(instance ? 'Instance icon' : ['Icon for', target.name], preview),
      error,
      h('div', { class: 'icon-find' }, icon('search', 18), search, btn('upload', 'Upload', { class: 'btn btn-quiet btn-small', onclick: () => file.click() }), file),
      count,
      grid,
      swatches,
      h('div', { class: 'actions' }, reset, save),
    ];
  });
  dialogEl.classList.add('icon-dialog');
}

// ---- Settings ---------------------------------------------------------------

/** @param {ServicesUsage} [usage] */
function serviceComparison(usage) {
  /** @param {string} id @param {number} standard */
  const cap=(id,standard)=>{
    const n=usage?.items.find(x=>x.id===id)?.limit;
    return n===null?'Unlimited':(n??standard).toLocaleString();
  };
  const approved=!!usage?.unlimited;
  const rows=[
    ['SbIS','Included','Included'],['Shebang Connect','Included','Included'],
    ['Apps','—',cap('apps',50)],['Web addresses','—',cap('relay-addresses',300)],
    ['TCP / UDP ports','—',cap('relay-ports',2)],['Mesh devices','Included','Included'],
    ['MQTT logins / app','—','1,000'],['TURN sessions / app','—',approved?'Unlimited':'3'],
    ['TURN speed / session','—',approved?'Unlimited':'500 kbit/s'],
    ['Recipients / 24h','—',cap('email',approved?2000:100)],
    ['Recipients / email','—',approved?'50':'10'],['Webhook inbox','—','Included']
  ];
  const relaySpeed=usage?.items.find(x=>x.id==='relay-speed')?.note;
  const meshRate=usage?.items.find(x=>x.id==='mesh-relay')?.note?.match(/^([\d.]+) (?:Mbps|Mbit\/s) shared/i);
  const shared=meshRate ? meshRate[1]+' Mbps shared' : 'Shared';
  rows.push(['Relay speed','—',relaySpeed?.replace(/ per .*/,'').replace('1250KB/s','10 Mbit/s')??'10 Mbit/s'],
    ['Mesh relay',shared,approved?'Uncapped':shared],['Mesh direct','Uncapped','Uncapped']);
  return h('table',{class:'access-table',dataset:{active:'beta'}},
    h('thead',{},h('tr',{},...['Service','Public','Beta'].map(label=>h('th',{scope:'col'},label)))),
    h('tbody',{},rows.map(([name,a,b])=>h('tr',{},h('th',{scope:'row'},name),h('td',{},a),h('td',{},b)))));
}

/** What a service has used, in a few words: the limit is said once it is near. @param {ServicesUsage['items'][number]} it */
function serviceReading(it) {
  const used = it.used ?? 0, cap = it.limit;
  const near = typeof cap === 'number' && cap > 0 && used / cap >= .9;
  const one = used === 1 && !near;
  /** @type {Record<string, string>} */
  const units = { mesh: one ? 'device' : 'devices', 'relay-addresses': one ? 'address' : 'addresses', 'relay-ports': one ? 'port' : 'ports',
    'mqtt-logins': one ? 'login' : 'logins', 'turn-bytes': 'relayed', email: one ? 'recipient' : 'recipients' };
  return h('span', { class: 'svc-reading', dataset: { tone: near ? 'warn' : 'ok' } },
    h('b', {}, it.id === 'turn-bytes' ? bytes(used) : used.toLocaleString(), near ? ' of ' + cap.toLocaleString() : ''), h('span', {}, ' ' + (units[it.id] ?? '')));
}

/** @param {HTMLElement} agreement */
function servicesRates(agreement) {
  // A row says what it has used. Every total, with its limit, is in the fold below.
  const byService = new Map([
    ['mesh', 'mesh'], ['relay-addresses', 'addresses'], ['relay-ports', 'ports'],
    ['mqtt-logins', 'mqtt'], ['turn-bytes', 'turn'], ['email-sends', 'email'], ['email', 'email'],
  ]);
  const body=h('section',{class:'account-usage'});
  const table=h('div',{class:'limits-content'});
  const panel=h('div',{class:'limits-panel',id:'service-limits',inert:true},table);
  const state=h('span');
  const expand=h('button',{type:'button',class:'limits-disclosure','aria-expanded':'false','aria-controls':'service-limits',
    onclick:()=>{
      const open=expand.getAttribute('aria-expanded')!=='true';
      expand.setAttribute('aria-expanded',String(open));
      panel.inert=!open;
    }},h('strong',{},'Usage and limits'),state,icon('chevron',16));
  const comparison=h('div',{class:'limits-comparison'},expand,panel);
  /** @param {ServicesUsage} [usage] @param {boolean} [failed] */
  function render(usage,failed=false){
    table.replaceChildren(serviceComparison(usage));
    const totals = h('div', { class: 'account-meters' });
    for (const slot of agreement.querySelectorAll('.service-usage')) slot.replaceChildren();
    agreement.dataset.approved = String(!!usage?.unlimited);
    if (usage) for (const item of usageItems(usage)) {
      const id = byService.get(item.id);
      const slot = id && agreement.querySelector('.service-usage[data-for="' + id + '"]');
      totals.append(usageMeter(item));
      if (slot && item.used && item.id !== 'email-sends') slot.replaceChildren(serviceReading(item));
    }
    const apps=usage?.items.find(x=>x.id==='apps');
    state.textContent=failed?'Usage unavailable':typeof apps?.used==='number'&&apps.limit?apps.used+' of '+apps.limit+' apps':'';
    table.prepend(h('div',{class:'limits-tools'},
      h('small',{class:'muted'},usage?.source==='tubd'?'Partial usage · account totals unavailable':failed?'Usage unavailable.':''),
      btn('refresh','Refresh',{class:'btn btn-small',onclick:load})),totals);
    if(!comparison.isConnected||!body.contains(comparison))body.replaceChildren(comparison);
  }
  async function load(){
    if (body.ariaBusy === 'true') return;
    body.ariaBusy = 'true';
    try{render(await api('GET','/v1/services/usage'));}catch{render(undefined,true);}
    finally{body.ariaBusy = 'false';}
  }
  render();
  void load();
  return body;
}

/** @param {number} size */
function shebangMark(size) {
  return h('img', { src: '/brands/shebang.svg', alt: '', width: size, height: size });
}

/** @typedef {{ sub: string, clientId?: string }} ShebangAccount */
/** @typedef {{ username?: string, methods?: Methods, shebangName?: string, shebangEmail?: string, shebangAvatar?: string, shebangAccount?: ShebangAccount, modules?: Record<string, string> }} DashboardOwner */
/** @type {DashboardOwner} */
let signedOwner = {};
// The account frame can change the photo after the login snapshot was taken.
/** @type {{ sub: string, url?: string } | undefined} */
let framePhoto;

/** What to call the owner's shebang account, or nothing when only its ID is known: people never see that.
 * An older tubd, opened from Tubs Desktop, sends the ID as the email when it knows no email.
 * @param {DashboardOwner} me */
function shebangLabel(me) {
  return me.shebangName ?? (me.shebangEmail?.includes('@') ? me.shebangEmail : undefined);
}

/** The logo identifies the provider. The portrait identifies the person.
 * @param {string} [url] @param {boolean} [mine] the account the owner signs in with */
function accountPortrait(url, mine = false) {
  const owner = mine && signedOwner.shebangAccount;
  if (owner && framePhoto) url = framePhoto.url;
  const portrait = h('span', { class: 'account-portrait' + (owner ? ' owner-portrait' : ''), 'aria-hidden': 'true' },
    h('img', { class: 'account-default', src: '/favicon.svg', alt: '' }),
    h('span', { class: 'account-badge' }, shebangMark(14)));
  if (url) {
    try {
      const src = new URL(url, location.origin);
      const allowed = src.origin === location.origin || src.origin === 'https://avatars.githubusercontent.com' ||
        src.origin === 'https://lh3.googleusercontent.com' ||
        (src.origin === 'https://auth.shebang.pro' && ['/storage/v1/object/public/avatars/', '/oauth/avatar/'].some(at => src.pathname.startsWith(at)));
      if (allowed && !src.username && !src.password) {
        const photo = h('img', { class: 'account-photo', alt: '', referrerpolicy: 'no-referrer' });
        photo.addEventListener('error', () => photo.remove(), { once: true });
        photo.src = src.href;
        portrait.append(photo);
      }
    } catch { /* Keep Tubbie if the provider returns an invalid URL. */ }
  }
  return portrait;
}

/** @param {DashboardOwner} me */
function ownerMark(me) {
  const linked = !!me.methods?.sherlock;
  const mark = accountPortrait(me.shebangAvatar, linked);
  if (!linked) mark.classList.add('local');
  return mark;
}

/** @param {DashboardOwner} me */
function updateOwner(me) {
  if (framePhoto && framePhoto.sub !== me.shebangAccount?.sub) framePhoto = undefined;
  signedOwner = me;
  const rail = document.querySelector('[data-nav=account]');
  rail?.querySelector('.account-portrait')?.remove();
  if (me.methods?.sherlock || me.username) rail?.append(ownerMark(me));
  drawFeatures();
}

// ---- Features that turn on and off --------------------------------------------

/** @typedef {{ id: string, title: string, on: boolean, state: 'off' | 'starting' | 'on' | 'stopping' | 'failed', reason?: string, about?: string, ownSwitch?: true, losing?: string, without?: string }} Feature */

/** One with a switch of its own elsewhere is listed only while it isn't running. @param {Feature} f */
const listed = (f) => !f.ownSwitch || f.state !== 'on';

/** The page of a feature that is off leaves the sidebar, and Desktop's with it (desktop/src/seed.cjs). */
function drawFeatures() {
  const page = /** @type {HTMLElement | null} */ (document.querySelector('.rail [data-nav=cdn]'));
  if (page) page.hidden = signedOwner.modules?.cdn === 'off';
}

/** What draws each element that shows how a feature stands. @type {WeakMap<Element, () => unknown>} */
const followers = new WeakMap();
/** The one whose own button starts the feature: it is drawn once that is done. @type {Element | null} */
let starting = null;

/** Draws an element again whenever the feature starts or stops, here or anywhere else, for as long as it is on the page.
 * @param {string} id @param {HTMLElement} el @param {() => unknown} draw */
function followFeature(id, el, draw) {
  el.dataset.follows = id;
  followers.set(el, draw);
}

/** Notes how a feature stands now. @param {Feature} f */
function noteFeature(f) {
  const { [f.id]: was, ...others } = signedOwner.modules ?? {};
  signedOwner.modules = listed(f) ? { ...others, [f.id]: f.on ? f.state : 'off' } : others;
  drawFeatures();
  if (was === signedOwner.modules[f.id]) return;
  for (const el of document.querySelectorAll(`[data-follows="${f.id}"]`)) if (el !== starting) void followers.get(el)?.();
}

/** Whether a feature runs, as last heard. A machine from before it could be turned off says nothing of it. @param {string} id */
const featureRuns = (id) => (signedOwner.modules?.[id] ?? 'on') === 'on';

/** A feature that isn't running, or nothing while it does. @param {string} id @returns {Promise<Feature & { failed: boolean, moving: boolean } | undefined>} */
async function stoppedFeature(id) {
  if (featureRuns(id)) return undefined;
  /** @type {Feature | undefined} */
  const f = (await api('GET', '/v1/modules')).find((/** @type {Feature} */ m) => m.id === id);
  if (!f) return undefined;
  noteFeature(f);
  return f.state === 'on' ? undefined : { ...f, failed: f.on && f.state === 'failed', moving: f.state === 'starting' || f.state === 'stopping' };
}

/** Why a feature isn't running, in a line. @param {Feature & { failed: boolean }} f */
const offWords = (f) => (f.failed ? f.reason ?? '' : f.state === 'starting' ? 'Turning on…' : f.state === 'stopping' ? 'Turning off…' : `${f.title} is off`);

/** The button that starts a feature that isn't running. `after` draws what it is on again. @param {Feature & { failed: boolean, moving: boolean }} f @param {() => Promise<void>} after */
function startFeature(f, after) {
  const start = btn(f.failed ? 'refresh' : 'power', f.failed ? 'Try again' : 'Turn on', { class: 'btn btn-small', disabled: f.moving, onclick: async () => {
    start.disabled = true;
    start.setAttribute('aria-busy', 'true');
    starting = start.closest('[data-follows]');
    let why = '';
    try { await setFeature(f, true); } catch (err) { why = err instanceof Error ? err.message : String(err); }
    finally { starting = null; }
    void redrawFeatures?.();
    await after();
    // Still here when nothing changed: it can be pressed again.
    start.disabled = false;
    start.removeAttribute('aria-busy');
    // One that didn't start says why where this button is.
    if (why && signedOwner.modules?.[f.id] !== 'failed') toast(why, 'bad');
  } });
  return start;
}

/**
 * Draws a feature's own card while the feature isn't running: why, and the button that starts it.
 * Resolves false while it runs, when the card has its own things to show.
 * @param {string} id @param {ReturnType<typeof fold>} s @param {{ set: (on: boolean) => void }} pic @param {() => Promise<void>} draw
 */
async function drawStopped(id, s, pic, draw) {
  const again = () => draw().catch((err) => s.body.replaceChildren(errorBox(err)));
  followFeature(id, s.el, again);
  const f = await stoppedFeature(id);
  if (!f) return false;
  pic.set(false);
  s.status(f.failed ? 'Failed' : f.moving ? '' : 'Off', f.failed ? 'bad' : 'off');
  s.body.replaceChildren(sectionAct(startFeature(f, again)), h('p', { class: 'muted small set-none' }, f.failed ? f.reason ?? '' : f.about ?? ''));
  return true;
}

/** A feature was turned on or off, perhaps by an agent or in another window: the sidebar and the page here follow. */
async function pullFeatures() {
  /** @type {Feature[] | undefined} */
  const list = await api('GET', '/v1/modules').catch(() => undefined);
  if (!list) return;
  const was = signedOwner.modules?.cdn;
  list.forEach(noteFeature);
  void redrawFeatures?.();
  // Not under an open question or something half written.
  if (was !== signedOwner.modules?.cdn && cdnRoute(location.hash) && !document.querySelector('dialog[open]') && !lostWork()) {
    // The whole page changes, not a part of it.
    sectionPage = undefined;
    route();
  }
}

/** Draws the rows in Settings again, while they are on screen. @type {(() => Promise<void>) | undefined} */
let redrawFeatures;

/** Turns a feature on or off, asking first when something stops working with it. Resolves false when the owner keeps it.
 * @param {Feature} f @param {boolean} on */
async function setFeature(f, on) {
  const change = async () => noteFeature(await api('PUT', '/v1/modules/' + f.id, { on }));
  if (!on && f.losing) return confirmDialog({ title: ['Turn off', f.title], act: 'Turn off', danger: true, run: change,
    words: [notable(f.losing), ` ${f.without ?? 'will stop working.'}`] });
  await change();
  return true;
}

/** Settings › General: each part of Tubs that can be left out, with its switch. */
function featuresCard() {
  const f = fold('layers', 'Features');
  // As many rows as there will be, so nothing under them moves.
  const kept = Array.from(Object.keys(signedOwner.modules ?? { cdn: '' }), () => identityCard(null, skel('skel-line w-40'), skel('skel-line w-70')));
  const body = h('div', { class: 'features' }, h('div', { 'aria-busy': 'true', 'aria-label': 'Loading' }, kept));
  f.body.append(body);
  // An older Tubs has none that can be turned off: the card shows once there are some.
  f.el.hidden = !signedOwner.modules;
  /** @param {Feature} m */
  const row = (m) => {
    const failed = m.state === 'failed', moving = m.state === 'starting' || m.state === 'stopping';
    const line = h('span', { dataset: failed ? { tone: 'bad' } : {} }, failed ? m.reason ?? '' : moving ? pending(m.state === 'starting' ? 'Turning on…' : 'Turning off…') : m.about ?? '');
    const sw = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: m.on, disabled: moving, 'aria-label': m.title }));
    const change = async (/** @type {boolean} */ on) => {
      const asks = !on && !!m.losing;
      // It stays as it is while the question is open.
      if (asks) sw.checked = true;
      else line.replaceChildren(pending(on ? 'Turning on…' : 'Turning off…'));
      sw.disabled = !asks;
      let why = '';
      try { await setFeature(m, on); } catch (err) { why = err instanceof Error ? err.message : String(err); }
      const now = (await draw()).find((x) => x.id === m.id);
      // A feature that didn't start says why on its row.
      if (why && now?.state !== 'failed') toast(why, 'bad');
    };
    const go = (/** @type {boolean} */ on) => void change(on).catch((err) => swap(body, errorBox(err)));
    sw.addEventListener('change', () => go(sw.checked));
    return identityCard(null, m.title, line, ...(failed ? [btn('refresh', 'Try again', { class: 'btn btn-small', onclick: () => go(m.on) })] : []), sw);
  };
  const draw = async () => {
    /** @type {Feature[]} */
    const list = await api('GET', '/v1/modules');
    list.forEach(noteFeature);
    f.el.hidden = false;
    const failed = list.find((m) => m.state === 'failed');
    f.status(failed ? `${failed.title} isn’t running` : '', failed ? 'bad' : 'off');
    swap(body, ...list.filter(listed).map(row));
    // Turned on or off somewhere else just now.
    if (list.some((m) => m.state === 'starting' || m.state === 'stopping')) setTimeout(() => { if (body.isConnected) draw().catch(() => undefined); }, 1000);
    return list;
  };
  // A row whose own change is under way, or asks first, is drawn when that is through.
  redrawFeatures = async () => { if (body.isConnected && !body.querySelector('.switch:disabled') && !document.querySelector('dialog[open]')) await draw().catch(() => undefined); };
  draw().catch((err) => {
    f.el.hidden = err instanceof OlderTubs;
    swap(body, errorBox(err));
  });
  return f.el;
}

/** The provider owns the fields, verification and deletion confirmation.
 * @param {ShebangAccount} account */
function manageShebang(account) {
  const more = h('a', { class: 'btn btn-small', href: sherlockOrigin + '/account', target: '_blank', rel: 'noopener noreferrer' },
    icon('external', 16), 'Open account');
  const loading = h('p', { class: 'muted small', role: 'status' }, 'Loading account settings…');
  const content = h('div', { class: 'account-panel' }, loading);
  const d = setupDialog('Shebang account', () => content);
  const fallback = () => content.replaceChildren(
    h('div', { class: 'row' }, more, btn('logout', 'Sign out', { onclick: () => { d.close(); document.getElementById('signout')?.click(); } })),
    h('a', { class: 'muted small', href: sherlockOrigin + '/account#delete-account', target: '_blank', rel: 'noopener noreferrer' },
      'Delete Shebang account', icon('external', 13)));
  if (!account.clientId || !shebangHere()) return fallback();
  const url = new URL('/embed/account', sherlockOrigin);
  for (const [key, value] of Object.entries({ ...SHERLOCK_THEME, client_id: account.clientId, origin: location.origin, expect_sub: account.sub, share_avatar: 1 })) {
    url.searchParams.set(key, String(value));
  }
  const frame = h('iframe', { src: url.href, title: 'Manage your Shebang account', referrerpolicy: 'no-referrer' });
  const timer = setTimeout(fallback, 15000);
  /** @param {MessageEvent} event */
  const receive = event => {
    if (!frame.isConnected || event.origin !== url.origin || event.source !== frame.contentWindow ||
        event.data?.source !== 'shebang-account') return;
    const { type, height, sub, avatar_url } = event.data;
    if (type === 'avatar' && sub === account.sub && sub === signedOwner.shebangAccount?.sub &&
        (avatar_url === null || typeof avatar_url === 'string')) {
      framePhoto = { sub, url: avatar_url ?? undefined };
      for (const portrait of document.querySelectorAll('.owner-portrait')) {
        portrait.replaceWith(accountPortrait(framePhoto.url, true));
      }
    }
    if (type === 'resize' && Number.isFinite(height)) frame.style.height = Math.min(12000, Math.max(120, Math.ceil(height))) + 'px';
    if (type === 'ready') {
      clearTimeout(timer);
      loading.remove();
    }
    if (type === 'error') {
      clearTimeout(timer);
      fallback();
    }
    if (type === 'signed-out' && d.open) {
      d.close();
      void endSession();
    }
  };
  window.addEventListener('message', receive);
  d.addEventListener('close', () => {
    clearTimeout(timer);
    window.removeEventListener('message', receive);
  }, { once: true });
  content.append(frame);
}

/**
 * A settings row: what it is, a line on it, and its control at the end.
 * Only something with a face of its own (a person, a brand) has a mark.
 * @param {Node | null} mark @param {string | Node} title @param {string | Node} detail @param {...Node} actions
 */
function identityCard(mark, title, detail, ...actions) {
  return h('div', { class: 'linked identity-card' }, mark ? h('span', { class: 'identity-mark' }, mark) : null,
    h('div', { class: 'identity-copy' }, h('strong', {}, title), h('small', {}, detail)),
    h('div', { class: 'identity-actions' }, actions));
}

/** One reading in a strip of them: the value, and what it is. @param {string} label @param {string} value @param {Node | null} [visual] */
function settingFact(label, value, visual = null) {
  return h('div', { class: 'setting-fact' }, h('span', {}, label), h('strong', {}, value), visual);
}

/** The same row, small: for what is set once and rarely looked at again.
 * @param {string | Node} title @param {string | Node} detail @param {...Node} actions */
function minorRow(title, detail, ...actions) {
  const row = identityCard(null, title, detail, ...actions);
  row.classList.add('minor');
  return row;
}

/** The folds of Settings that are open: a card draws itself again after each change. @type {Set<string>} */
const openMore = new Set();
/**
 * What few people need, as one small line until it is opened.
 * @param {string} title @param {string} note how it stands now @param {...(Node | null)} rows
 */
function moreRows(title, note, ...rows) {
  const el = h('details', { class: 'set-more', open: openMore.has(title) },
    h('summary', {}, h('span', {}, title), note ? h('small', {}, note) : null, icon('chevron', 15)),
    h('div', { class: 'set-more-body' }, rows));
  el.addEventListener('toggle', () => el.isConnected && (el.open ? openMore.add(title) : openMore.delete(title)));
  return el;
}

/** A settings section's one action, level with its heading. @param {Node} action */
const sectionAct = (action) => h('div', { class: 'set-act' }, action);

/** @param {string} title @param {(close: () => void) => Node} contents */
function setupDialog(title, contents) {
  const d = dialog(close => [h('h2', {}, title), contents(close)]);
  d.classList.add('setup-dialog');
  d.setAttribute('aria-label', title);
  return d;
}

/** @typedef {{connected: boolean, agreed: boolean, enabled: boolean, online: boolean, retiring: boolean, viewAvailable?: boolean, view?: boolean, fullAvailable?: boolean, full?: boolean}} FleetConnection */

/** @param {string} name @param {boolean} computer @param {boolean} linked @param {boolean} [broken] */
function connectRoute(name, computer, linked, broken = false, peer = 'Fleet') {
  return h('div', { class: 'link-break connect-route', role: 'img',
    'aria-label': name + (broken ? ' disconnected from ' + peer : linked ? ' connected to ' + peer : ' and ' + peer) },
    h('span', { class: 'link-end' }, h('span', {}, icon(computer ? 'laptop' : 'server', 26)), name),
    broken ? h('span', { class: 'link-cut' }, h('i'))
      : h('span', { class: 'connect-line' + (linked ? ' linked' : '') }, icon('cloud', 24)),
    h('span', { class: 'link-end' }, h('span', {}, icon(peer === 'Fleet' ? 'monitor' : 'server', 26)), peer));
}

/** @typedef {{role?: string, source: string, active?: string, online: boolean,
 * web?: { domain?: string, apps: {name:string, enabled:boolean, available:boolean, url?:string}[] },
 * direct: {joined: boolean, pending: boolean, conflict: boolean, address?: string,
 * members: {id:string, name:string, role?:string, profile?:IconLook, address?:string}[]} }} Leadership */

/** What Connect knows of the fleet, for the map above it.
 * @typedef {{ show?: (st: FleetConnection, leader: Leadership | undefined, refresh: () => void) => void }} FleetLink */

/** Only the leader of a direct fleet takes devices out of it. @param {Leadership} status */
const canDisconnect = ({ direct, role }) => !!direct.members.length && role === 'leader' && !direct.joined;

/** @param {{ id: string, name: string }} member @param {() => void} after */
async function disconnectMember(member, after) {
  if (!await confirmDialog({ title: ['Disconnect', member.name],
    preview: connectRoute('This leader', false, false, true, member.name), words: 'Its apps will keep running.',
    act: 'Disconnect', danger: true })) return;
  if (!await api('POST', '/v1/leader', { action: 'remove', id: member.id, confirm: true })) throw Error('Check your connection and try again.');
  after();
}

/** @param {object} input @returns {Promise<any>} */
async function changeFleet(input) {
  const updated = await api('POST', '/v1/leader', input);
  if (!updated) throw Error('Check your connection and try again.');
  return updated;
}

/** Linking machines without a Shebang account: the private invitation, made on one and used on the other.
 * Tubs picks which of them leads. @param {Leadership} status @param {() => void} refresh */
function directLinks({ direct, role, source }, refresh) {
  const compact = 'btn btn-small';
  const primary = 'btn btn-primary';
  const invite = () => setupDialog('Invite a device', close => {
    const error = h('div');
    const input = h('input', { type: 'url', autocomplete: 'off', spellcheck: false, required: true,
      value: direct.address || '', placeholder: 'https://studio.example.com' });
    const standby = h('input', { type: 'checkbox' });
    const box = h('div', { class: 'setup-fields' });
    const create = btn('plus', 'Create', { class: primary, onclick: async () => {
      if (!input.reportValidity() || create.disabled) return;
      create.disabled = true;
      try {
        const result = await changeFleet({ action: 'invite', address: input.value.trim(), standby: standby.checked });
        const link = h('input', { type: 'password', 'aria-label': 'Private invitation', readOnly: true, autocomplete: 'off' });
        link.value = result.invitation;
        const copy = btn('copy', 'Copy', { class: primary, onclick: async () => {
          try { await navigator.clipboard.writeText(link.value); copy.replaceChildren(icon('check'), 'Copied'); }
          catch { link.type = 'text'; link.select(); toast('Copy the selected link'); }
        } });
        box.replaceChildren(h('p', {}, 'On the new device, choose Join with an invitation and paste this link.'),
          link, h('small', { class: 'muted' }, 'Share privately. One use within 30 minutes.'),
          h('div', { class: 'actions' }, btn('check', 'Done', { onclick: () => { link.value = ''; close(); } }), copy));
        copy.focus();
        const popup = box.closest('dialog');
        if (popup) popup.dataset.hold = 'It won’t be shown again. Press Done to close.';
      } catch (e) { error.replaceChildren(errorBox(e)); }
      finally { create.disabled = false; }
    } });
    box.append(h('label', { class: 'field' }, h('span', {}, 'This machine’s address'), input),
      h('small', { class: 'muted' }, 'Use an HTTPS address the device can reach.'),
      h('label', { class: 'check' }, standby, h('span', {}, 'Allow this device to take over',
        h('small', { class: 'hint' }, 'It keeps a copy of your fleet settings and takes over if this machine goes offline.'))),
      error, h('div', { class: 'actions' }, create));
    return box;
  });
  const join = () => setupDialog('Join with an invitation', close => {
    const error = h('div');
    const input = h('input', { type: 'password', required: true, autocomplete: 'off', maxLength: 512,
      placeholder: 'Paste link', spellcheck: false });
    const submit = btn('network', 'Join', { class: primary, onclick: async () => {
      if (!input.reportValidity()) return;
      submit.disabled = true;
      try {
        // The link says whether this machine may take over.
        const invitation = input.value.trim();
        await changeFleet({ action: 'join', invitation, role: invitation.endsWith('&standby=1') ? 'leader' : 'node' });
        input.value = '';
        close();
        refresh();
      } catch (e) { error.replaceChildren(errorBox(e)); }
      finally { submit.disabled = false; }
    } });
    return h('div', { class: 'setup-fields' }, h('label', { class: 'field' }, h('span', {}, 'Private invitation'), input),
      h('small', { class: 'muted' }, 'Trust the sender before joining. Devices share names, synced preferences and available Mesh services.'),
      error, h('div', { class: 'actions' }, submit));
  });
  const rows = [];
  if (!direct.joined && (role === 'leader' || source === 'local')) rows.push(minorRow('Invite a device', 'Link another machine directly without a Shebang account.',
    btn('plus', 'Invite', { class: compact, onclick: invite })));
  if (source === 'local' && !direct.members.length) rows.push(minorRow('Join with an invitation', 'Use the private link from another machine.',
    btn('network', 'Join', { class: compact, onclick: join })));
  return rows;
}

/** A machine linked directly to another: whether it is reached, and what only a person can settle.
 * @param {Leadership} status @param {() => void} refresh */
function directFleet(status, refresh) {
  const { direct, role } = status;
  const group = h('div', { class: 'direct-fleet' });
  const err = h('div');
  const report = (/** @type {unknown} */ e) => err.replaceChildren(errorBox(e));
  const compact = 'btn btn-small';
  const lead = role === 'leader';
  group.append(identityCard(null, status.online && status.active ? 'Linked to ' + status.active : 'Looking for your fleet',
    status.online ? 'Connected directly without Shebang Connect.' : 'Your apps are still running.', btn('x', 'Leave', { class: compact, onclick: async () => {
      if (!await confirmDialog({ title: 'Leave this fleet?', preview: connectRoute('This machine', false, false, true, status.active ?? 'Fleet'), words: 'Your apps will keep running.',
        act: 'Leave', danger: true })) return;
      try { await changeFleet({ action: 'leave', confirm: true }); refresh(); } catch (e) { report(e); }
    } })));
  if (direct.conflict) group.append(identityCard(icon('alert', 20), 'Both leaders changed preferences',
    'Choose the copy to keep.', ...[true, false].map(keepLocal => btn('check', keepLocal ? 'This copy' : 'Primary copy',
      { class: compact, onclick: async () => {
        try { await changeFleet({ action: 'resolve', keepLocal }); refresh(); } catch (e) { report(e); }
      } }))));
  if (direct.pending) group.append(h('small', { class: 'muted' }, 'Changes will sync when the primary leader returns.'));
  if (lead) {
    const address = h('input', { type: 'url', value: direct.address || '', required: true, placeholder: 'https://backup.example.com' });
    group.append(h('details', { class: 'connect-manual', open: !direct.address },
      h('summary', {}, 'Backup address'), h('label', { class: 'field' }, h('span', {}, 'Address other devices use to reach this machine'), address),
      btn('check', 'Save address', { class: compact, onclick: async () => {
        if (!address.reportValidity()) return;
        try { await changeFleet({ action: 'standby', address: address.value }); refresh(); } catch (e) { report(e); }
      } })));
  }
  group.append(err);
  return group;
}

/** Fleet > Network: a second public address for an app, through another machine's reverse proxy.
 * Nothing shows until one of them offers it. */
function fleetAddresses() {
  const box = h('div', { class: 'fleet-addresses' });
  const err = h('div');
  const compact = 'btn btn-small';
  const load = async () => {
    /** @type {Leadership | undefined} */
    const status = await api('GET', '/v1/leader').catch(() => undefined);
    const apps = status?.web?.apps ?? [];
    box.replaceChildren(...(apps.length ? [moreRows('Web addresses through your fleet', 'A second public address', ...apps.map(app => {
      const name = app.name;
      const on = app.enabled;
      const button = btn(on ? 'x' : 'globe', on ? 'Stop sharing' : 'Share', { class: compact, 'aria-label': (on ? 'Stop sharing ' : 'Share ') + name,
        disabled: !on && !app.available, onclick: async () => {
          if (!await confirmDialog({
            title: [on ? 'Remove the fleet address of' : 'Share publicly', name],
            words: on ? 'Your original web address stays available.' :
              'The new public address skips existing sign-in rules. The original stays.',
            act: on ? 'Stop sharing' : 'Share', danger: on,
          })) return;
          button.disabled = true;
          try { await changeFleet({ action: 'publish', name, enabled: !on, confirm: true }); err.replaceChildren(); await load(); }
          catch (e) { err.replaceChildren(errorBox(e)); }
          finally { button.disabled = false; }
        } });
      const link = app.url && /^https:\/\//.test(app.url)
        ? out(app.url, { class: compact, 'aria-label': 'Open ' + name }, icon('external', 16), 'Open') : null;
      const line = !on ? 'Original address' : link && app.url ? bare(app.url) :
        app.available ? 'Using the original address until HTTPS is ready.' : 'Waiting for another machine or a public address.';
      return minorRow(name, line, ...(link ? [link] : []), button);
    })), err] : []));
  };
  void load();
  return box;
}

/** @param {FleetConnection} st */
const remoteAllows = (st) => st.fullAvailable
  ? 'Anyone signed in to Tubs Desktop or dash.tubs.dev with your Shebang account can access this machine’s dashboard, files and terminals. Shebang Connect can read the traffic it relays.'
  : 'See this machine in Fleet, and start or stop its tubs.';

/** Agreeing is pressing the button these words sit beside. @param {string} before */
const termsLine = (before) => h('p', { class: 'muted small' }, before + ' you agree to the ',
  h('button', { type: 'button', class: 'linkish', onclick: () => termsDialog(() => {}, true) }, 'Shebang services terms'), '.');

/** First-run setup: remote control starts on, and leaving the step asks Shebang for the one approval it needs.
 * Off, or where Shebang can't sign in, setup goes on without it.
 * @param {FleetConnection} st @param {() => void} changed */
function remoteChoice(st, changed) {
  const here = shebangHere();
  const sw = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: here,
    'aria-label': 'Allow remote control', onchange: () => { note.hidden = !sw.checked; changed(); } }));
  const next = 'Next, approve remote control in Shebang.';
  const note = st.agreed ? h('p', { class: 'muted small' }, next) : termsLine(next + ' By continuing,');
  const el = h('div', { class: 'setup-remote' }, here
    ? identityCard(null, 'Allow remote control', remoteAllows(st), sw)
    : identityCard(null, 'Allow remote control', 'Approving here requires HTTPS or localhost. You can turn it on later in Fleet → Connect.'), ...(here ? [note] : []));
  return { el, on: () => sw.checked,
    off() { sw.checked = false; note.hidden = true; changed(); },
    /** Where Shebang asks, and where it comes back to. @param {'#/' | '#/welcome/2'} back @returns {Promise<string>} */
    async approval(back) {
      const reply = await api('POST', '/v1/connect/sign-in', { scope: 'manage', back, agree: !st.agreed,
        ...(st.agreed ? {} : { terms: termsVersion }), ...(st.viewAvailable ? { view: true } : {}) });
      if (!reply?.url) throw Error('Check your connection and try again.');
      return reply.url;
    } };
}

/** The owner's fleet choices: one switch, for being in Fleet and usable from it.
 * Machines linked without control before (or from Desktop) say so, and are never
 * widened without a press. Only device names and roles are shown.
 * @param {Instance} inst @param {boolean} computer @param {FleetLink} [link] */
function connectCard(inst, computer, link) {
  const s = fold('cloud', inst.leaderAvailable ? 'Connect' : 'Shebang Connect');
  const name = inst.name || (computer ? 'This computer' : 'This machine');
  s.body.classList.add('connect-body');
  const useDesktop = document.documentElement.dataset.tubsDesktop === 'true';
  const pic = banner(s, 'ship');
  // An older Tubs, drawn by a newer Desktop, takes this only from the machine itself.
  const older = () => {
    pic.set(false);
    s.status('');
    s.body.replaceChildren(identityCard(null, 'Remote access', 'Update Tubs or open the dashboard at localhost on this machine.'));
  };
  if (inst.canManageFleet === false) {
    older();
    return s.el;
  }
  let reading = false;
  let writing = false;
  let previous = '';
  const error = h('div');
  const report = (/** @type {unknown} */ err) => error.replaceChildren(errorBox(err));
  /** @type {Leadership | undefined} */
  let leader;
  const show = (/** @type {FleetConnection} */ st) => {
    link?.show?.(st, leader, () => { previous = ''; void refresh(); });
    pic.set(!!(leader?.direct.joined ? leader.online : st.connected && st.enabled));
    s.status(st.retiring ? 'Disconnecting' : !st.connected ? '' : !st.enabled
      ? 'Visible only' : st.online ? '' : 'Connecting', st.connected ? 'ok' : 'off');
    const rows = h('div', { class: 'connect-rows' });
    const again = () => { previous = ''; void refresh(); };
    if (leader?.direct.joined) {
      s.body.replaceChildren(directFleet(leader, again), error);
      s.status(leader.online ? '' : 'Reconnecting', leader.online ? 'ok' : 'off');
      return;
    }
    const direct = leader ? directLinks(leader, again) : [];
    s.body.replaceChildren(rows, error);
    if (!inst.connectAvailable) {
      rows.append(...direct);
      return;
    }
    if (st.retiring) {
      rows.append(identityCard(null, 'Leaving Fleet',
        'Remote access has stopped. This machine leaves Fleet when it reconnects.'));
      return;
    }
    // The guest never receives a Desktop bearer. A trusted user gesture
    // opens the same native sheet used by the Fleet and Connect tabs.
    if (useDesktop) {
      rows.append(identityCard(null, 'Allow remote control',
        !st.connected ? 'Off. It is not in Fleet.' : st.enabled ? 'On.' : 'Visible in Fleet. Remote control is off.',
        btn('laptop', st.connected ? 'Manage access' : 'Set up Connect',
          { class: 'btn btn-small', 'data-open-connect': 'true' })));
      if (direct.length) rows.append(moreRows('Other ways to connect', '', ...direct));
      return;
    }
    const change = async (/** @type {'manage'|'hide'} */ scope) => {
      if (writing) return;
      writing = true;
      error.replaceChildren();
      try {
        if (scope === 'manage') {
          const reply = await api('POST', '/v1/connect/sign-in', { scope, agree: !st.agreed, ...(st.agreed ? {} : { terms: termsVersion }),
            ...(st.viewAvailable ? { view: true } : {}) });
          if (reply?.url) location.assign(reply.url);
          return;
        }
        if (!await confirmDialog({
          title: ['Turn off', 'Connect'],
          preview: connectRoute(name, computer, false, true),
          words: 'Remote sessions and shared connections end now, and this machine leaves Fleet. If it is your last connected machine, tunnels close too. Tubs keep running. To turn it back on, open this dashboard without Connect.',
          act: 'Turn off', danger: true,
        })) return;
        const next = await api('POST', '/v1/connect', { scope });
        if (next) {
          show(next);
          previous = JSON.stringify(next);
          schedule(next);
          /** @type {HTMLElement | null} */ (s.body.querySelector('.switch, button'))?.focus({ preventScroll: true });
        }
      } catch (err) { report(err); }
      finally { writing = false; }
    };
    const on = st.connected && st.enabled;
    const sw = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: on,
      'aria-label': 'Allow remote control', onclick: (/** @type {MouseEvent} */ event) => {
        event.preventDefault();
        void change(on ? 'hide' : 'manage');
      } });
    // What turning it on allows is said before it is on, and stays there while it is.
    const allows = remoteAllows(st);
    rows.append(identityCard(null, 'Allow remote control',
      on && !st.online ? 'Connecting…' : !st.connected || on ? allows
        : `Visible in Fleet. Remote control is off.${st.fullAvailable ? ' Once on: ' + allows : ''}`, sw));
    if (st.connected && !on) rows.append(minorRow('Leave Fleet', '', btn('x', 'Leave', { class: 'btn btn-small', onclick: () => change('hide') })));
    if (!st.agreed) rows.append(termsLine('By turning this on,'));
    rows.append(moreRows('Other ways to connect', '', minorRow('Manual approval', 'Approve with a one-time code from dash.tubs.dev.',
      h('a', { class: 'btn btn-small', href: '/v1/remote-dashboard' }, 'Open')), ...direct));
  };
  let timer = 0;
  const schedule = (/** @type {FleetConnection} */ st) => {
    clearTimeout(timer);
    if (leader || st.retiring || st.enabled && !st.online)
      timer = window.setTimeout(() => {
        if (!s.el.isConnected || !s.el.open) return;
        if (document.hidden || writing || reading || s.body.contains(document.activeElement) || document.querySelector('.setup-dialog')) return schedule(st);
        void refresh();
      }, st.retiring || st.enabled && !st.online ? 4000 : 15000);
  };
  const refresh = async () => {
    if (reading || writing) return;
    reading = true;
    clearTimeout(timer);
    try {
      /** @type {FleetConnection} */
      const st = !inst.connectAvailable && inst.leaderAvailable
        ? { connected: false, agreed: false, enabled: false, online: false, retiring: false }
        : await api('GET', '/v1/connect');
      if (!st || writing) return;
      if (inst.leaderAvailable) leader = await api('GET', '/v1/leader');
      const next = JSON.stringify([st, leader]);
      if (previous !== next) {
        const expanded = Array.from(s.body.querySelectorAll('details[open]')).map(d => d.querySelector('summary')?.textContent);
        show(st);
        for (const detail of s.body.querySelectorAll('details'))
          if (expanded.includes(detail.querySelector('summary')?.textContent)) detail.open = true;
      }
      previous = next;
      schedule(st);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) return older();
      s.status('Unavailable');
      previous = '';
      s.body.replaceChildren(identityCard(null, 'Connect is unavailable', 'Check that Connect is enabled on this machine.',
        btn('refresh', 'Try again', { onclick: refresh })));
    } finally { reading = false; }
  };
  s.el.addEventListener('toggle', () => { if (s.el.open) void refresh(); });
  s.body.addEventListener('desktop-connect-return', refresh);
  void refresh();
  return s.el;
}

/**
 * Every section of Settings, or only one of them: a card on its own can be
 * shown elsewhere, as when an agent brings it to the owner.
 * @param {(id: string) => Promise<void>} redraw draws it anew after a change, at this section
 * @param {{ only?: string, open?: string, fleet?: ReturnType<typeof meshViews> }} [o] fleet: the sections Fleet shows instead
 */
async function settingsSections(redraw, o = {}) {
  /** @param {string} id */
  const want = (id) => o.only ? o.only === id : FLEET_NAMES.some(([x]) => x === id) === !!o.fleet;
  /** @type {[DashboardOwner, Instance]} */
  const [me, inst] = await Promise.all([api('GET', '/v1/session'), api('GET', '/v1/instance')]);
  if (!me || !inst) return;
  if (!o.only) {
    updateHomeMark(inst);
    updateOwner(me);
  }
  const hasPassword = me.methods?.password !== false;
  const desktopOwner = !!me.methods?.desktop;
  const linked = !!me.methods?.sherlock;

  const passwordDialog = () => setupDialog(hasPassword ? 'Change password' : desktopOwner ? 'Switch to a password' : 'Switch to local sign-in', close => {
    const error = h('div');
    const username = h('input', { type: 'text', name: 'username', autocomplete: 'username', required: true,
      value: hasPassword || desktopOwner ? me.username ?? '' : '', hidden: hasPassword, readOnly: hasPassword, maxLength: 64 });
    const current = h('input', { type: 'password', autocomplete: 'current-password', required: hasPassword });
    const next = h('input', { type: 'password', autocomplete: 'new-password', required: true, minLength: 10 });
    const again = h('input', { type: 'password', autocomplete: 'new-password', required: true });
    const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, hasPassword ? 'Save' : desktopOwner ? 'Switch' : 'Create');
    return h('form', { class: 'setup-fields', onsubmit: async (/** @type {SubmitEvent} */ e) => {
      e.preventDefault();
      if (next.value !== again.value) return error.replaceChildren(errorBox(new ApiError(400, 'The passwords do not match.')));
      submit.disabled = true;
      try {
        await api('POST', '/v1/owner/password', hasPassword ? { current: current.value, next: next.value } :
          { localUsername: username.value.trim(), next: next.value });
        close();
        toast(hasPassword ? 'Password changed. Other sessions were signed out.' : 'Local sign-in enabled. Shebang sign-in unlinked.');
        await redraw('account');
      } catch (err) {
        error.replaceChildren(errorBox(err));
        submit.disabled = false;
      }
    } },
    hasPassword ? username : h('p', { class: 'muted' }, desktopOwner
      ? 'Replaces automatic Desktop sign-in' + (me.methods?.sherlock ? ' and Shebang sign-in' : '') + ' and signs out other sessions. Tubs keep running.'
      : 'Replaces Shebang sign-in and signs out other sessions. Tubs and Shebang services stay connected.'),
    hasPassword ? h('label', { class: 'field' }, h('span', {}, 'Current password'), current) : h('label', { class: 'field' }, h('span', {}, 'Username'), username),
    h('label', { class: 'field' }, h('span', {}, 'New password'), next, h('span', { class: 'hint' }, 'At least 10 characters.')),
    h('label', { class: 'field' }, h('span', {}, 'Confirm password'), again), error,
    h('div', { class: 'actions' }, submit));
  });

  const keyBox = h('div', { class: 'stack' });
  const showKey = async () => {
    const { key } = await api('GET', '/v1/api-key');
    keyBox.replaceChildren(
      h('code', { class: 'secret' }, key),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn btn-small',
            type: 'button',
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(key);
                toast('API key copied');
              } catch {
                toast('Copy is blocked here; select the key and copy it', 'bad');
              }
            },
          },
          'Copy',
        ),
        h('button', { class: 'btn btn-small btn-quiet', type: 'button', onclick: hideKey }, 'Hide'),
      ),
    );
  };
  const hideKey = () =>
    keyBox.replaceChildren(minorRow('API key for scripts', 'Anyone with this key can manage this instance.',
      btn('key', 'Show', { class: 'btn btn-small', onclick: () => showKey().catch((e) => toast(e.message, 'bad')) }),
      btn('refresh', 'Replace', { class: 'btn btn-small btn-danger', onclick: rotateDialog })));
  function rotateDialog() {
    dialog((close) => {
      const error = h('div');
      const go = h(
        'button',
        {
          class: 'btn btn-primary',
          type: 'button',
          onclick: async () => {
            go.disabled = true;
            try {
              await api('POST', '/v1/api-key/rotate');
              close();
              await showKey();
            } catch (err) {
              error.replaceChildren(errorBox(err));
              go.disabled = false;
            }
          },
        },
        'Replace',
      );
      return [
        h('h2', {}, 'Replace API key?'),
        h('p', { class: 'lead' }, 'Agents using the old key stop working until they get the replacement.'),
        error,
        h('div', { class: 'actions' }, go),
      ];
    });
  }
  hideKey();

  // One row for everything tied to the owner's shebang account. Everyone gets the
  // agreement, the account and SbIS; what the beta brings shows once it is in.
  const shebang = fold('zap', 'Shebang services');
  const serviceAccount = h('div', { class: 'svc-footer' });
  const svcInst = inst;
  if (want('services')) {
    const svc = await api('GET', '/v1/services?profile=true').catch(() => null);
    const agreement = await servicesAgreement({ instance: svcInst, status: svc, footer: serviceAccount, changed: () => void redraw('services') });
    const needsAccount = !!svcInst.services?.agreed && !svc?.connected;
    shebang.el.classList.toggle('needs-account', needsAccount);
    shebang.status(!svcInst?.services?.agreed ? 'Off' : svc?.connected ? (svc.email && !svc.sameAccount ? svc.email : 'Connected') : 'Not connected', svcInst?.services?.agreed && svc?.connected ? 'ok' : 'off');
    const consent = agreement.querySelector('.svc-switch input');
    if (consent) {
      consent.addEventListener('click', e => e.stopPropagation());
      shebang.el.querySelector(':scope > summary')?.append(consent);
      agreement.querySelector('.svc-switch')?.remove();
    }
    if(needsAccount) shebang.body.append(serviceAccount);
    if(!inst.connectAvailable && svcInst?.services?.agreed) shebang.body.append(connectService(shebang.el, linked, !!svc?.connected));
    shebang.body.append(agreement);
    if(inServicesBeta(svcInst,svc)) {
      agreement.querySelector('.usage-choice')?.before(servicesRates(agreement));
      shebang.el.querySelector('.fold-title')?.after(hint(h('span', { class: 'tag tag-beta' }, 'Beta'), noteBody('Beta access', 'This account gets six more services while they are in beta.')));
    }
    if(svcInst?.services?.agreed && !needsAccount) shebang.body.append(serviceAccount);
  }

  // Who signs in here, and how: kept apart from the services account, which is a different thing.
  const account = fold('user', 'Your account');
  account.status(desktopOwner ? 'Desktop profile' : linked ? 'Shebang linked' : 'Local account');
  if (desktopOwner) account.body.append(identityCard(icon('laptop', 24), 'This computer', 'Desktop signs you in with this profile.',
    btn('lock', 'Switch to a password', { class: 'btn btn-small', onclick: passwordDialog })));
  const unlink = async () => {
    // Without a password there is nothing to go back to: this makes one.
    if (!hasPassword && !desktopOwner) return passwordDialog();
    if (!await confirmDialog({ title: 'Unlink Shebang?', words: desktopOwner ? 'Sign in through Tubs Desktop on this computer.' : 'Sign in with your local username and password.', act: 'Unlink', danger: true })) return;
    try {
      await api('POST', '/v1/owner/shebang/unlink');
      await redraw('account');
    } catch { /* the toast explains the failure */ }
  };
  if (hasPassword) account.body.append(identityCard(icon('user', 24), me.username || 'Local account', 'Local sign-in',
    btn('lock', 'Change password', { class: 'btn btn-small', onclick: passwordDialog })));
  const active = me.shebangAccount;
  account.body.append(linked
    ? identityCard(accountPortrait(me.shebangAvatar, true), shebangLabel(me) ?? 'Shebang account', 'Shebang sign-in',
        ...(active ? [btn('gear', 'Manage account', { class: 'btn btn-small', onclick: () => manageShebang(active) })] : []),
        btn('x', 'Unlink', { class: 'btn btn-small btn-quiet btn-danger', onclick: unlink }))
    : identityCard(shebangMark(26), 'Shebang', 'Sign in with your Shebang account',
        btn('plus', 'Link account', { class: 'btn btn-small', onclick: () => linkDialog() })));

  const apiKey = fold('key', 'Instance API key');
  apiKey.body.append(keyBox);

  const rules = fold('list', 'House rules');
  if (want('rules')) rules.body.append(rulesCard());

  const sharedKeys = fold('lock', 'Shared keys');
  if (want('keys')) sharedKeys.body.append(keysCard(sharedKeys.status));

  /** @type {FleetLink} */
  const link = {};
  const agents = fold('bot', 'Machines and agents');
  agents.body.append(sectionAct(btn('plus', 'Connect an agent', { class: 'btn btn-small agent-setup', onclick: () =>
      setupDialog('Connect an agent', () => agentCard({ renew: true })) })), want('agents') ? agentList(o.fleet && link) : '');

  const about = fold('info', 'About this instance');
  about.status(`${inst.name ?? ''} · version ${inst.version}`);
  about.el.classList.add('set-scene');
  const scene = want('about') ? instanceScene(inst) : undefined;
  if (scene) about.body.append(scene.el);

  // A star in dots until the reader has given one.
  const source = fold('github', 'Tubs on GitHub');
  source.el.classList.add('set-star');
  const sky = starScene();
  const starStatus = h('small', { role: 'status' }, 'New-Kringster/shebang-tubs');
  const repoWords = h('span', {}, 'Star on GitHub');
  const repo = h('a', { class: 'btn', href: 'https://github.com/New-Kringster/shebang-tubs', target: '_blank', rel: 'noopener noreferrer',
    onpointerenter: () => sky.look(true), onpointerleave: () => sky.look(false), onfocus: () => sky.look(true), onblur: () => sky.look(false) }, h('img', { src: '/brands/github.svg', alt: '', width: 17, height: 17 }), repoWords);
  const star = h('div', { class: 'star-card' }, sky.el, h('div', { class: 'star-copy' }, h('strong', {}, 'Tubs is open source'), starStatus), repo);
  source.body.append(star);
  let checking = false;
  async function checkStar() {
    if (checking || !star.offsetParent || !featureRuns('github')) return;
    checking = true;
    try {
      const result = await api('GET', '/v1/github/star');
      if (!result.connected) return starStatus.replaceChildren(h('a', { href: '#/settings/github' }, 'Connect GitHub to check your star'));
      if (result.starred === null) return;
      sky.set(!!result.starred);
      star.classList.toggle('starred', !!result.starred);
      setText(repoWords, result.starred ? 'View on GitHub' : 'Star on GitHub');
      setText(starStatus, result.starred ? 'Thanks for the star, @' + result.login : 'New-Kringster/shebang-tubs');
    } catch { /* the card still links to the project */ }
    finally { checking = false; }
  }
  repo.addEventListener('click', () => window.addEventListener('focus', checkStar, { once: true }));
  const pool = inst.networks;
  const profile = fold('server', 'Name and icon');
  profile.el.classList.add('set-profile');
  profile.body.append(h('div', { class: 'profile-card' },
    h('button', { type: 'button', class: 'instance-edit', 'aria-label': 'Change instance icon', 'data-tip': 'Change instance icon', onclick: () =>
      iconDialog({ ...inst.profile, name: inst.name || '' }, () => redraw('profile'), true) },
      dashboardMark(inst.profile), h('span', { class: 'instance-camera' }, icon('camera', 17))),
    h('strong', { class: 'profile-name' }, inst.name || 'This server'),
    inst.dashboard ? btn('pencil', 'Rename', { class: 'btn', onclick: () =>
        inst.dashboard && renameDialog(inst.dashboard, inst.dashboard.host?.split('.').slice(1).join('.'), () => redraw('profile')) }) : null));
  // This browser's own choice, so it stays out of the card an agent opens. Someone who
  // asked for less transparency or more contrast never sees the aquarium (style.css).
  if (!o.only && !o.fleet && !matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches) {
    const swim = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: swims, 'aria-label': 'Show aquarium', onchange: () => {
      swims = swim.checked;
      showSea();
      try { localStorage.setItem(AQUARIUM, swims ? 'on' : 'off'); } catch { /* until the page closes */ }
    } });
    profile.body.append(identityCard(null, 'Show aquarium', 'Animated background. Saved on this device only.', swim));
  }
  // Kept off the picture, which people post.
  const facts = () => h('div', { class: 'settings-facts' },
    settingFact('Tub address', inst.hostAddress, iconBtn('copy', 'Copy address', { onclick: () =>
      navigator.clipboard.writeText(inst.hostAddress).then(() => toast('Address copied'), () => toast('Copy unavailable', 'bad')) })),
    settingFact('Tub ports', inst.portRange.join('–')),
    pool ? settingFact('Networks free', pool.free + ' of ' + pool.total) : null);

  const asFold = (/** @type {HTMLElement} */ el) => /** @type {HTMLDetailsElement} */ (el);
  /** @param {string} id @param {() => HTMLDetailsElement} make @param {boolean} [half] */
  const sec = (id, make, half) => (want(id) ? [{ id, el: make(), ...(half ? { half } : {}) }] : []);
  // What is used least sits last on its page.
  const pages = [
    { id: 'general', title: 'General', icon: 'gear', about: 'Name, icon, updates and features', secs: [
      ...sec('about', () => about.el),
      ...sec('profile', () => profile.el),
      ...sec('updates', () => asFold(updatesCard(facts, scene?.night ?? (() => {})))),
      ...sec('features', () => asFold(featuresCard())),
      ...sec('source', () => source.el),
    ] },
    { id: 'account', title: 'Account', icon: 'user', about: 'Your sign-in, GitHub and Shebang services', secs: [
      ...sec('account', () => account.el, true),
      ...sec('github', () => asFold(githubCard(false)), true),
      ...sec('services', () => shebang.el),
    ] },
    { id: 'apps', title: 'Apps', icon: 'grid', about: 'App sign-in and shared keys', secs: [
      ...sec('signin', () => asFold(providersCard(false))),
      ...sec('keys', () => sharedKeys.el),
    ] },
    { id: 'network', title: 'Network', icon: 'globe', about: 'Web addresses and app services', secs: [
      ...sec('public', () => asFold(tunnelCard(false))),
      ...sec('relay', () => asFold(relayCard(inst))),
    ] },
    { id: 'storage', title: 'Storage', icon: 'drive', about: 'Snapshots, off-site copies and disks', secs: [
      ...sec('snapshots', () => asFold(snapshotsCard(false)), true),
      ...sec('offsite', () => asFold(offsiteCard(false)), true),
      ...sec('disks', () => asFold(disksCard(false))),
    ] },
    // Fleet's: whatever reaches another machine or person.
    { id: 'overview', title: 'Overview', icon: 'compass', about: '', secs: sec('overview', () => asFold(fleetOverview())) },
    { id: 'machines', title: 'Machines', icon: 'server', about: '', secs: [
      ...sec('agents', () => agents.el),
      ...(inst.leaderAvailable || inst.connectAvailable || o.open === 'connect' || o.only === 'connect' ? sec('connect', () => asFold(connectCard(inst, desktopOwner, link))) : []),
      ...sec('rules', () => rules.el),
      ...sec('key', () => apiKey.el),
    ] },
    { id: 'network', title: 'Network', icon: 'network', about: '', secs: sec('mesh', () => asFold(meshCard(inst, false, o.fleet))) },
    { id: 'sharing', title: 'Sharing', icon: 'share', about: '', secs: sec('sharing', () => asFold(sharingCard(false))) },
  ];
  return { pages: pages.filter((x) => x.secs.length), checkStar };
}

/**
 * One card of Settings by itself, drawn anew after a change.
 * @param {string} id
 */
async function settingsCard(id) {
  const { box, put } = loneCard();
  const draw = async () => {
    const parts = await settingsSections(draw, { only: id });
    const el = parts?.pages.flatMap((x) => x.secs)[0]?.el;
    if (!el) throw new Error('This machine doesn’t have that setting.');
    put([el], id);
  };
  await draw();
  return box;
}

/** The frame Settings draws its sections in, for a section by itself: open, and staying open. */
function loneCard() {
  const page = h('section', { class: 'set-page' });
  return {
    box: h('div', { class: 'lone-card workspace' }, h('div', { class: 'settings-page alone' }, page)),
    /** @param {HTMLElement[]} els @param {string} id */
    put(els, id) {
      for (const el of els) {
        el.classList.add('set-sec');
        el.dataset.section = id;
        if (!(el instanceof HTMLDetailsElement)) continue;
        el.open = true;
        const summary = el.querySelector(':scope > summary');
        summary?.addEventListener('click', (e) => e.preventDefault());
        summary?.setAttribute('tabindex', '-1');
      }
      page.replaceChildren(...els);
    },
  };
}

/**
 * One card of a tub's Settings by itself, kept up to date while it shows.
 * @param {string} name @param {string} id
 */
async function tubCard(name, id) {
  const { box, put } = loneCard();
  /** @type {Record<string, () => { els: HTMLElement[], update: (tub: Tub, after: () => Promise<void>) => void }>} */
  const kinds = {
    'tub-general': () => { const p = generalPanel(name); return { els: [p.el], update: p.update }; },
    'tub-addresses': () => { const p = servicesPanel(name, meshLink(name)); return { els: [p.el], update: (tub, after) => p.update(tub, tunnel, after) }; },
    'tub-environment': () => { const p = envPanel(name); return { els: [p.el], update: (tub) => p.update(tub) }; },
    'tub-limits': () => { const p = resourcesPanel(name, () => {}); return { els: [p.limits], update: (tub) => p.update(tub) }; },
    'tub-automation': () => { const p = deploysPanel(name), tasks = tasksPanel(name); return { els: [p.settings, tasks.el], update: (tub, after) => { p.update(tub, after); tasks.update(tub); } }; },
  };
  /** @type {Tunnel | undefined} */
  const tunnel = id === 'tub-addresses' ? await api('GET', '/v1/tunnel').catch(() => undefined) : undefined;
  const make = kinds[id];
  if (!make) throw new Error('This version of the dashboard doesn’t have that card.');
  const card = make();
  put(card.els, id);
  const refresh = async () => {
    /** @type {Tub} */
    const tub = await api('GET', `/v1/tubs/${encodeURIComponent(name)}`);
    if (tub) card.update(tub, refresh);
  };
  await refresh();
  const timer = setInterval(() => {
    if (!box.isConnected) return clearInterval(timer);
    if (!document.hidden) refresh().catch(() => undefined);
  }, POLL_MS);
  return box;
}

/** @param {string} [open] the section to show open */
async function showSettings(open) {
  const parts = await settingsSections((id) => showSettings(id), { open });
  if (!parts) return;
  const page = settingsPages(parts.pages, { // Only where the name alone does not say it.
    services: 'Optional services for your apps, run by Shebang.',
    keys: 'Add a key once and every app that needs it gets it.', design: 'One look for every app built here.' });
  const head = h('div', { class: 'page-head settings-head' }, h('h1', {}, 'Settings'));
  render(head, page.el);
  /** @param {string | undefined} id @param {boolean} [focus] */
  const show = (id, focus) => {
    page.show(id, focus);
    // A phone names the page alone.
    head.classList.toggle('in-page', !!id);
    void parts.checkStar();
  };
  show(open);
  sectionPage = { key: 'settings', show, title: page.title };
  pageTitle(`${page.title()} · Settings`);
}


/** Everything that connects this instance to other machines and people. @param {string} [open] a tab, a section, or a view of the network map (network/devices) */
async function showFleet(open = '') {
  const views = meshViews();
  const parts = await settingsSections((id) => showFleet(id), { open, fleet: views });
  if (!parts) return;
  const page = settingsPages(parts.pages, { rules: 'What every agent reads before it starts.' }, { at: '#/fleet/', home: '#/fleet', label: 'Fleet', tabs: true });
  render(h('div', { class: 'page-head settings-head' }, h('h1', {}, 'Fleet')), page.el);
  /** @param {string | undefined} id @param {boolean} [focus] */
  const show = (id = '', focus) => {
    const [tab, view = ''] = id.split('/');
    views.show(view);
    page.show(tab, focus && !view);
  };
  show(open);
  sectionPage = { key: 'fleet', show, title: page.title };
  pageTitle(`${page.title()} · Fleet`);
}


// Compare actual field values so undoing an edit hides Save again.
/** @param {HTMLElement} root @param {HTMLButtonElement} button */
function saveOnEdit(root,button) {
  const snapshot=()=>JSON.stringify(Array.from(root.querySelectorAll('input, select, textarea, [aria-pressed], .tag-chip'),el=>{
    if(el.classList.contains('tag-chip'))return el.textContent;
    if(el instanceof HTMLInputElement && ['checkbox','radio'].includes(el.type))return el.checked;
    if(el instanceof HTMLInputElement||el instanceof HTMLSelectElement||el instanceof HTMLTextAreaElement)return el.value;
    return el.getAttribute('aria-pressed');
  }));
  const original=snapshot();
  button.hidden=true;
  const sync=()=>{button.hidden=snapshot()===original;};
  for(const event of ['input','change','dirty','click'])root.addEventListener(event,sync);
  if(root instanceof HTMLFormElement)root.addEventListener('submit',e=>{
    if(button.hidden && !root.closest('.wizard')){e.preventDefault();e.stopImmediatePropagation();}
  },true);
}

/**
 * This instance as a picture worth posting: at sea, with its
 * readings and apps in the water.
 * @param {Instance} inst
 */
function instanceScene(inst) {
  const scene = setupScene(btn('upload', 'Share', { class: 'btn btn-primary scene-share', onclick: () => shareSetup(scene, inst.name || 'tubs') }), openReceipts);
  /** @type {{ at: number[], cpu: number[], step: number }} */
  let week = { at: [], cpu: [], step: 3600_000 };
  /** @type {Tub[] | null} */
  let tubs = null;
  /** @type {Record<string, number> | null} */
  let days = null;
  /** @type {{ since: string | null, bytesOut: number | null, visitors: number | null, days: { day: string, bytesOut: number, visitors: number }[] } | null} */
  let totals = null;
  let nightly = false, weekAt = 0, daysTo = -1;
  const load = async () => {
    const old = performance.now() - weekAt > 600_000 || !weekAt;
    if (old) weekAt = performance.now();
    // Counted again when something changed.
    const recount = old || daysTo !== newestId;
    daysTo = newestId;
    /** @type {[MachineStatsAnswer | null, Usage | null, Tub[] | null, { days: Record<string, number> } | null, typeof totals]} */
    const [stats, usage, list, changes, sums] = await Promise.all([
      api('GET', '/v1/stats?machine=1').catch(() => null),
      old ? api('GET', '/v1/metrics?range=7d').catch(() => null) : null,
      old ? api('GET', '/v1/tubs').catch(() => null) : null,
      recount ? api('GET', '/v1/activity/days?zone=' + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)).catch(() => null) : null,
      old && featureRuns('analytics') ? api('GET', '/v1/analytics/totals').catch(() => null) : null,
    ]);
    if (changes) days = changes.days;
    if (sums) totals = sums;
    if (usage) week = { at: usage.at, cpu: usage.cpuPercent, step: usage.step };
    if (list) tubs = list.filter((t) => fullTub(t) && placeOf(t) === 'list');
    const m = stats?.machine;
    /** @param {'bytesOut' | 'visitors'} key @param {(n: number) => string} text @param {(n: number) => string} tip */
    const total = (key, text, tip) => (totals && totals[key] !== null ? { text: text(totals[key]), since: totals.since, days: totals.days.map((d) => ({ day: d.day, n: d[key] })), tip } : null);
    const running = tubs?.filter((t) => t.services.some((x) => x.state === 'running')) ?? [];
    scene.set({
      name: inst.name || 'tubs', version: inst.version, nightly, week,
      uptime: m?.uptimeSeconds != null ? 'Up ' + upFor(m.uptimeSeconds) : '',
      cpu: m?.cpuPercent == null ? null : m.cpuPercent / 100, days,
      served: total('bytesOut', bytes, (n) => bytes(n) + ' served'),
      visitors: total('visitors', anInt, (n) => `${anInt(n)} ${n === 1 ? 'visitor' : 'visitors'}`),
      tubs: tubs?.length ?? null, marks: running.map((t) => tubMark(t)),
    });
  };
  void load();
  const timer = setInterval(() => {
    if (!scene.el.isConnected) return clearInterval(timer);
    if (scene.el.offsetParent && !document.hidden) void load();
  }, 6000);
  return { el: scene.el, night: (/** @type {boolean} */ on) => { nightly = on; scene.night(on); } };
}

/** The picture of this instance, to post or keep. It leaves out the address and ports. @param {ReturnType<typeof setupScene>} scene @param {string} name */
function shareSetup(scene, name) {
  const frame = h('div', { class: 'share-frame', 'aria-busy': 'true' });
  const marks = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: true, onchange: () => void draw() });
  /** @type {Blob | null} */
  let image = null;
  let turn = 0;
  const file = () => new File([/** @type {Blob} */ (image)], name.replace(/[^\w-]+/g, '-') + '-tubs.png', { type: 'image/png' });
  const save = () => {
    const url = URL.createObjectURL(/** @type {Blob} */ (image));
    h('a', { href: url, download: file().name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const sheets = !!navigator.canShare?.({ files: [new File([], 'a.png', { type: 'image/png' })] });
  const copies = isSecureContext && 'ClipboardItem' in window;
  const send = btn('upload', sheets ? 'Share' : 'Save picture', { class: 'btn btn-primary', disabled: true, onclick: () => {
    if (!sheets) return save();
    navigator.share({ files: [file()] }).catch((err) => { if (err?.name !== 'AbortError') save(); });
  } });
  const other = sheets ? btn('download', 'Save picture', { class: 'btn', disabled: true, onclick: save }) :
    copies ? btn('copy', 'Copy picture', { class: 'btn', disabled: true, onclick: () =>
      navigator.clipboard.write([new ClipboardItem({ 'image/png': /** @type {Blob} */ (image) })]).then(() => toast('Picture copied'), () => toast('Copy unavailable', 'bad')) }) : null;
  const draw = async () => {
    const mine = ++turn;
    const canvas = await scene.picture({ marks: marks.checked });
    if (!canvas || mine !== turn) return;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Preview of the picture');
    frame.replaceChildren(canvas);
    frame.removeAttribute('aria-busy');
    canvas.toBlob((blob) => {
      if (mine !== turn) return;
      image = blob;
      send.disabled = !blob;
      if (other) other.disabled = !blob;
    }, 'image/png');
  };
  const view = dialog(() => [
    h('h2', {}, 'Share your setup'), frame,
    h('label', { class: 'share-marks' }, h('span', {}, 'Show app icons'), marks),
    h('div', { class: 'actions' }, other, send),
  ]);
  view.classList.add('share-dialog');
  void draw();
}

/**
 * When updates may install, picked on a circle of the day. The hours are kept
 * in UTC and shown on the reader's own clock.
 * @typedef {{ automatic: boolean, start: number, end: number }} UpdateHours
 * @param {UpdateHours} now @param {(next: UpdateHours) => Promise<void>} save
 */
function updateHours(now, save) {
  const was = { automatic: now.automatic, start: now.start, end: now.end || 24 };
  const dial = hoursDial(was.start, was.end, { from: 'Start time', to: 'End time', off: 'Off' }, () => auto.click());
  const auto = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: was.automatic });
  const patches = h('p', { class: 'dial-note' }, 'Security patches may install at any time.');
  const d = dialog((close) => {
    const error = h('div');
    const go = h('button', { type: 'button', class: 'btn btn-primary', disabled: true, onclick: async () => {
      go.disabled = true;
      go.setAttribute('aria-busy', 'true');
      error.replaceChildren();
      try {
        await save({ automatic: auto.checked, ...dial.value() });
        close();
      } catch (err) {
        error.replaceChildren(errorBox(err));
        go.disabled = false;
        go.removeAttribute('aria-busy');
      }
    } }, 'Save');
    const body = h('div', { class: 'dial-form', oninput: () => {
      const next = dial.value();
      dial.set(auto.checked);
      patches.classList.toggle('gone', !auto.checked);
      go.disabled = auto.checked === was.automatic && next.start === was.start && next.end === was.end;
    } }, dial.el, h('label', { class: 'share-marks' }, h('span', {}, 'Update automatically'), auto), patches);
    return [h('h2', {}, 'Automatic updates'), body, error, h('div', { class: 'actions' }, go)];
  }, 'Automatic updates');
  d.classList.add('hours-dialog');
  dial.set(was.automatic);
  patches.classList.toggle('gone', !was.automatic);
}

/**
 * What a newer tubd still has to restart, from GET /v1/updates. `waiting` is there only when asked for: tubd looks at every tub for it.
 * @typedef {{ waiting?: { tubs: string[], elsewhere?: boolean, unknown?: boolean }[], restarts?: { running: boolean, tub?: string, failed?: { error: string, tub?: string } } }} Restarts
 */

/**
 * Asks before restarting these tubs, each once whatever parts it is in.
 * @param {{ names: string[], elsewhere: boolean, unknown: boolean }} affected unknown: it can't be told which others it affects
 * @param {Tub[]} tubs for their icons @param {() => Promise<void>} run
 */
function askRestart({ names, elsewhere, unknown }, tubs, run) {
  const [only = ''] = names;
  const mark = (/** @type {string} */ name, size = '') => tubMark(tubs.find((t) => t.name === name) ?? { name }, undefined, size);
  return confirmDialog({
    title: !names.length ? (unknown ? 'Finish updating now?' : 'Finish updating connections to other machines now?') : names.length === 1 ? `Restart ${only} now?` : `Restart these ${names.length} tubs now?`,
    // One tub is named in the title already.
    preview: !names.length ? undefined : names.length === 1 ? h('div', { class: 'ask-tubs' }, mark(only, 'big')) :
      h('ul', { class: 'ask-tubs' }, names.map((name) => h('li', {}, mark(name), h('span', {}, name)))),
    words: unknown ? 'Any tub on this or another machine may briefly lose connection.' : elsewhere ? 'Tubs on other machines may briefly lose connection.' : undefined,
    act: names.length ? 'Restart' : 'Finish update',
    run,
  });
}

/**
 * The row for those restarts: what needs one, the tub it is at, or what failed. Hidden when there is nothing to say.
 * They can cut this page's own connection, so while they run the row keeps looking, and no answer only means not yet.
 * @param {() => HTMLElement | null} next what gets the focus if the row goes away with it
 * @param {() => void} changed called when `status` may say something else
 */
function restartsRow(next, changed) {
  // The same title and button throughout: words are only read aloud when they change in place, and a new button would lose the focus.
  const title = h('span', { 'aria-live': 'polite' });
  const review = btn('refresh', 'Review', { class: 'btn btn-small', onclick: () => ask() });
  const el = h('div', { class: 'restarts', hidden: true, tabindex: '-1' }, minorRow(title, '', review));
  /** @type {Restarts} */
  let now = {};
  let drawn = '';
  let following = false, asking = false;
  /** The timer that takes "Update complete" away, while that shows. @type {ReturnType<typeof setTimeout> | undefined} */
  let done;
  const affected = () => ({ names: [...new Set(now.waiting?.flatMap((w) => w.tubs))].sort(), elsewhere: !!now.waiting?.some((w) => w.elsewhere), unknown: !!now.waiting?.some((w) => w.unknown) });
  /** What the card says of them while it is closed. */
  let status = '';
  const running = () => !!now.restarts?.running;
  /** @param {Restarts} data */
  const show = (data) => {
    const ran = running();
    // What waited before a run says nothing about after it.
    now = { waiting: data.restarts?.running ? undefined : data.waiting ?? now.waiting, restarts: data.restarts };
    if (running() || now.restarts?.failed || now.waiting?.length) {
      clearTimeout(done);
      done = undefined;
    } else if (ran && now.waiting) {
      done = setTimeout(() => {
        done = undefined;
        if (el.isConnected) draw();
      }, 5000);
    }
    draw();
    if (running()) void follow();
  };
  const draw = () => {
    const { names, elsewhere, unknown } = affected();
    const { tub, failed } = now.restarts ?? {};
    const hidden = !done && !running() && !failed && !now.waiting?.length;
    const key = JSON.stringify([hidden, !!done, running(), tub, failed, names, elsewhere, unknown]);
    if (key !== drawn) {
      drawn = key;
      const known = names.length > 0 || elsewhere;
      const words = done ? 'Update complete' : failed?.tub ? `Couldn’t restart ${failed.tub}` : failed || !known ? 'Couldn’t finish updating' :
        names.length > 1 ? `${names.length} tubs need a restart to finish updating` : names.length ? `${names[0]} needs a restart to finish updating` : unknown ? 'Finish updating' : 'Finish updating connections to other machines';
      const held = el.contains(document.activeElement) && (running() || hidden || document.activeElement !== review);
      const busy = pending(tub ? `Restarting ${tub}…` : 'Finishing update…');
      busy.removeAttribute('role'); // the title is read aloud already
      el.hidden = hidden;
      renew(title, hidden ? null : running() ? busy : failed ? hint(h('span', {}, words), failed.error) : words);
      setText(/** @type {Element} */ (review.lastElementChild), failed || !known ? 'Try again' : 'Review');
      review.hidden = running() || !!done;
      if (held) (hidden ? next() : el)?.focus();
      status = hidden || done ? '' : running() ? 'Finishing update…' : names.length ? 'Some tubs need restarting' : words;
      changed();
    }
  };
  const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  /** How they go or, with `waiting`, also what waits. A read on a cut connection can hang for minutes. */
  const read = (waiting = false) => Promise.race([api('GET', waiting ? '/v1/updates?waiting=true' : '/v1/updates').catch(() => null), wait(waiting ? 30_000 : 8000)]);
  const follow = async () => {
    if (following) return;
    following = true;
    do {
      await wait(1500);
      const data = el.isConnected && await read();
      // At the end, what still waits is looked at once.
      if (data) show(data.restarts?.running ? data : await read(true) ?? data);
    } while (running() && el.isConnected);
    following = false;
  };
  /** Restarts what was shown. Says whether tubd refused because more tubs need it now: then that is to be asked. @param {string[]} shown */
  const start = async (shown) => {
    try {
      await api('POST', '/v1/updates/finish', { tubs: shown });
    } catch (err) {
      // Its answer can be lost with the connection it cuts.
      const lost = err instanceof Unreached;
      const fresh = lost || (err instanceof ApiError && err.status === 409) ? await read(true) : null;
      if (fresh) show(fresh);
      if (running() || (lost && fresh?.waiting && !fresh.waiting.length)) return false;
      if (!fresh || affected().names.every((name) => shown.includes(name))) throw err;
      return true;
    }
    show({ restarts: { running: true } });
    return false;
  };
  const ask = async () => {
    if (asking) return;
    asking = true;
    // Busy until both reads are in: api() would only show it for the first to end.
    pressed.el = null;
    review.disabled = true;
    review.setAttribute('aria-busy', 'true');
    // The page can be older than what waits.
    const [fresh, tubs] = await Promise.all([read(true), Promise.race([api('GET', '/v1/tubs').catch(() => null), wait(30_000)])]);
    review.disabled = false;
    review.removeAttribute('aria-busy');
    // A disabled button loses the focus, and the question gives it back to what had it.
    if (document.activeElement === document.body) review.focus();
    if (fresh) show(fresh);
    // Not over another page, when this one was left meanwhile.
    for (let again = true; again && !running() && el.offsetParent;) {
      again = false;
      const { names, ...others } = affected();
      if (names.length || others.elsewhere) await askRestart({ names, ...others }, tubs ?? [], async () => { again = await start(names); });
      else again = await start(names).catch((err) => { toast(err instanceof Error ? err.message : String(err), 'bad'); return false; });
    }
    asking = false;
    // The button that had the focus is gone.
    if (running()) el.focus();
  };
  /** @type {Promise<void> | undefined} */
  let looking;
  /** What waits now: Settings or its section is opened. */
  const look = () => (looking ??= read(true).then((data) => {
    looking = undefined;
    if (data && !running()) show(data);
  }));
  // While they run only the row's own reads count: one the card began before then would say they wait.
  return { el, running, look, status: () => status, show: (/** @type {Restarts} */ data) => running() || show(data) };
}

/** @param {() => HTMLElement} facts this instance's own readings @param {(on: boolean) => void} night the channel picked, so the scene above can follow it */
function updatesCard(facts, night) {
  const s = fold('refresh', 'Updates', false);
  // Beside what each read draws again, so that it stays in place.
  const drawn = h('div');
  const restarts = restartsRow(() => drawn.querySelector(':is(input:checked, button):not(:disabled)'), () => tell());
  /** What the updater says. An update that is ready, requested or failed comes before restarts that wait. */
  let own = { text: '', tone: 'off', first: true };
  const tell = () => {
    const waits = own.first ? '' : restarts.status();
    if (own.text) s.status(waits || own.text, waits ? 'warn' : own.tone);
  };
  s.body.append(restarts.el, drawn);
  let generation = 0;
  const load = async () => {
    const n = ++generation;
    try {
      const data = await api('GET', '/v1/updates');
      if (generation !== n) return;
      const r = data.report ?? {};
      const p = data.policy ?? r.policy ?? { channel: 'stable', automatic: false, start: 2, end: 4 };
      const active = data.online && !data.pending;
      const available = active && r.configured && r.channel === p.channel && r.available;
      const status = data.pending ? { check: 'Check requested', rollback: 'Rollback requested' }[/** @type {string} */ (data.pending.command)] ?? 'Update requested' :
        r.configured===false ? 'No updater installed' : !data.online ? 'Waiting for the updater' : available ? available + ' is ready' :
        r.message ? 'No update ready' : r.channel === p.channel ? 'Up to date' : 'Not checked yet';
      own = { text: status, tone: data.online ? 'ok' : 'off', first: !!(data.pending || available || (r.configured !== false && data.online && r.message)) };
      tell();
      const channels = [['stable', 'Stable Beta'], ['nightly', 'Nightly Beta']];
      /** @param {string} label @param {string[][]} choices @param {string} value */
      const pick = (label, choices, value) => h('select', { 'aria-label': label, disabled: !!data.pending },
        choices.map(([v, text]) => h('option', { value: v, selected: value === v }, text)));
      let channel=p.channel;
      /** @type {Record<string, string>} */
      const about = { stable: 'Tested releases', nightly: 'New builds every night' };
      const skies = channels.map(([id]) => channelScene(id === 'nightly'));
      const unsaved = h('div', { class: 'release-foot', hidden: true }, h('small', {}, 'Save to switch'));
      const follow = () => {
        channels.forEach(([id], i) => skies[i]?.set(channel === id));
        unsaved.hidden = channel === p.channel;
        night(channel === 'nightly');
      };
      // The channel in use carries the version it put here, and the way to the next one.
      const installed = (/** @type {string} */ label) => h('div', { class: 'release-foot' },
        h('span', { class: 'release-version' }, h('strong', {}, 'Tubs ' + label.replace(' Beta', '') + ' ' + data.version),
          h('small', { role: 'status' }, data.pending ? icon('loader', 14) : null, status)),
        data.pending ? btn('x', 'Cancel', { class: 'btn', onclick: () => request('cancel') }) : available ? update : check);
      const choices = () => h('div', { class: 'release-options', role: 'radiogroup', 'aria-label': 'Release channel' },
        channels.map(([id = '', label = ''], i) => h('div', { class: 'release-choice', dataset: { channel: id },
          onpointerenter: () => skies[i]?.look(true), onpointerleave: () => skies[i]?.look(false) },
          skies[i]?.el,
          h('input', { type: 'radio', name: 'release-channel', value: id, checked: channel === id, disabled: !!data.pending, 'aria-label': label, onchange: () => { channel = id; follow(); } }),
          h('span', { class: 'release-name' }, h('strong', {}, label.replace(' Beta', '')), h('small', {}, about[id])),
          h('span', { class: 'release-on', 'aria-hidden': 'true' }, icon('check', 18)),
          id === p.channel ? installed(label) : unsaved)));
      follow();
      const when = h('small', { 'aria-live': 'polite' });
      const say = () => (when.textContent = p.automatic ? `Every day from ${timeOfDay(localMinutes(p.start))} to ${timeOfDay(localMinutes(p.end))}` : 'Off');
      // Saved on its own, so a channel picked but not saved stays picked.
      const schedule = h('button', { type: 'button', class: 'btn btn-small', 'aria-haspopup': 'dialog', 'aria-label': 'Change automatic updates', disabled: !!data.pending, onclick: () => updateHours(p, async (next) => {
        await api('PUT', '/v1/updates', { channel: p.channel, ...next, overrides: data.overrides ?? {} });
        Object.assign(p, next);
        say();
      }) }, 'Change');
      say();
      const overrides = { ...data.overrides };
      const projects = Object.keys(r.projects ?? {}).map(name => {
        const select = pick(name + ' updates', [['agent','Follow agent'],['manual','Manual'],...channels], overrides[name] ?? 'agent');
        select.onchange = () => { if (select.value === 'agent') delete overrides[name]; else overrides[name] = select.value; };
        return h('label', { class: 'update-row' }, h('span', {}, h('strong', {}, name), h('small', {}, r.projects[name])), select);
      });
      const save = btn('check', 'Save settings', {class:'btn btn-primary btn-small',hidden:true,onclick:async()=>{
        save.disabled=true;
        try{
          await api('PUT','/v1/updates',{channel,automatic:p.automatic,start:p.start,end:p.end||24,overrides});
          await load();
        }catch(err){save.disabled=false;toast(err instanceof Error?err.message:'Could not save update settings','bad');}
      }});
      /** @param {string} command */
      const request = async command => {
        const rollback = command === 'rollback';
        if ((rollback || command === 'update') && !await confirmDialog({
          title: rollback ? ['Roll back to', String(r.previous)] : ['Update to', String(available)],
          words: rollback ? 'Restores the last changed host and pauses automatic updates. Data changes stay.' :
            'Updates start at the next check, even outside schedule. Workers update first. The dashboard may briefly disconnect.',
          act:rollback ? 'Roll back' : 'Update', icon:rollback ? 'undo' : 'download'
        })) return;
        await api('POST','/v1/updates/request',{command});
        await load();
      };
      const check = btn('refresh', 'Check for updates', { class:'btn', disabled:!active || !r.configured, onclick:()=>request('check') });
      const update = btn('download', 'Update now', { class:'btn btn-primary', disabled:!active || !available, onclick:()=>request('update') });
      const back = btn('undo', 'Roll back', { class:'btn btn-small btn-quiet', disabled:!active || !r.previous, onclick:()=>request('rollback') });
      function sync() {
        const original=data.overrides??{};
        const dirty=channel!==p.channel || Object.keys({...original,...overrides}).some(k=>original[k]!==overrides[k]);
        save.hidden=!dirty || !!data.pending;
        save.disabled=false;
        check.disabled=dirty||!active||!r.configured;
        update.disabled=dirty||!active||!available;
        back.disabled=dirty||!active||!r.previous;
      }
      const message=data.pending ? 'Waiting for the external updater. Cancelling cannot stop work already started.' :
        r.configured===false ? 'Settings saved. Install an updater to check and install releases.' :
        !data.online ? (r.at ? 'The updater last checked in '+ago(r.at)+'. Installation is paused.' : 'No check-in yet. You can still save preferences.') : r.message;
      const last=r.history?.[0];
      const form = h('div',{class:'update-box',onchange:sync},
        h('div',{class:'update-row'},h('span',{},h('strong',{},'Automatic updates'),when),schedule),
        moreRows('Details and history',last?'Last change '+ago(new Date(last.at).toISOString()):'',
          facts(),
          ...projects,
          ...(r.history?.length ? r.history.map((/** @type {{at:number,text:string}} */ item)=>h('div',{class:'update-row'},h('span',{},item.text),h('small',{},new Date(item.at).toLocaleString()))) :
            [h('p',{class:'muted small set-none'},'No updates recorded yet.')]),
          r.previous ? minorRow('Go back to '+r.previous,'Pauses automatic updates.',back) : null));
      sync();
      const picker = choices();
      picker.addEventListener('change', sync);
      restarts.show(data);
      renew(drawn, h('div',{class:'update-panel'},
        picker,
        !data.pending && r.configured!==false && data.online && !r.message ? null : h('p',{class:'muted'}, message),
        form,
        save));
      if (data.pending) setTimeout(()=>{ if (s.el.isConnected && generation === n) void load(); },5000);
    } catch {
      // The restarts can cut the connection for a moment: what is on the card stays.
      if (restarts.running()) return void setTimeout(() => { if (s.el.isConnected && generation === n) void load(); }, 5000);
      own = { text: 'Unavailable', tone: 'off', first: true };
      tell();
      renew(drawn,btn('refresh','Retry',{class:'btn',onclick:()=>{void restarts.look();return load();}}));
    }
  };
  s.el.addEventListener('toggle', () => { if (s.el.open) void restarts.look(); });
  void load();
  // tubd looks at every tub for this, so the closed card asks once and not each time it reads.
  void restarts.look();
  return s.el;
}

/** Settings: public addresses through Cloudflare Tunnel. @param {boolean} [open] */
function tunnelCard(open) {
  const s = fold('globe', 'Web addresses', open);
  const refreshShares=()=>{if(s.el.open)s.body.querySelector('.shared-proxies')?.dispatchEvent(new Event('refreshshares'));};
  s.el.addEventListener('toggle',()=>{if(s.el.open && s.body.querySelector('.shared-proxies')) void draw().catch(fail);});
  // The shape of what is coming: a row like the ones that will arrive.
  const loadingRow = tunnelSkeleton(undefined, 'Checking the tunnels');
  loadingRow.classList.add('loading-row');
  s.body.append(loadingRow);
  const fail = (/** @type {unknown} */ err) => {
    s.status('Could not check', 'bad');
    s.body.replaceChildren(errorBox(err));
  };
  let wasBusy = false;
  let shown = 0;
  const map = open ? undefined : tunnelDrawing(() => draw());
  /** @type {number | undefined} */
  let again;
  const draw = async () => {
    /** @type {[Tunnel, Tub[] | undefined]} */
    const [t, tubs] = await Promise.all([api('GET', '/v1/tunnel'), map && api('GET', '/v1/tubs').catch(() => undefined)]);
    if (!t) return;
    // Drawn again, a switch or a row that had the focus keeps it.
    const named = (/** @type {Element} */ x) => x.getAttribute('aria-label') ?? (x instanceof HTMLElement && x.matches('.address-row > summary') ? x.parentElement?.dataset.domain : null);
    const held = document.activeElement, key = held && s.body.contains(held) ? named(held) : null;
    s.body.replaceChildren(...(map ? settingsAddresses(t, draw, map, tubs) : webAddresses(t, draw)).filter((x) => x !== null));
    if (key) [...s.body.querySelectorAll(held?.localName ?? '')].find((x) => x instanceof HTMLElement && named(x) === key && (x.focus({ preventScroll: true }), true));
    refreshShares();
    stepDone(hasOwnDomain(t) || !!t.relay?.connected);
    // Connect Cloudflare finishes on its own once the owner authorizes: keep looking.
    const busy = t.login?.state === 'waiting' || t.login?.state === 'setting-up';
    const n = (t.tunnels?.length ?? 0) + (t.proxies?.length ?? 0) + Number(!!t.sharedProxy);
    const starting = (t.tunnels ?? []).some(comingUp), off = (t.tunnels ?? []).filter((x) => x.paused).map(domainName);
    const sick = [...(t.tunnels ?? []).filter((x) => !x.paused && !comingUp(x) && (x.error || !carries(x))).map(domainName), ...(t.proxies ?? []).filter((x) => x.error).map((x) => x.domain)];
    if (busy) s.status('Connecting', 'warn');
    else if (t.zones) s.status('Pick a domain', 'warn');
    else if (sick.length) s.status(sick.length === 1 ? `${sick[0]} needs a look` : `${sick.length} domains need a look`, 'warn');
    else if (off.length) s.status(off.length === 1 ? `${off[0]} is off` : `${off.length} domains are off`, 'off');
    else if (n) s.status(n === 1 ? (t.domain ?? 'On') : `${t.domain} and ${n - 1} more`, 'ok');
    else s.status('Off', 'off');
    clearTimeout(again);
    if (busy || starting) {
      again = window.setTimeout(() => {
        if (s.el.isConnected) draw().catch(fail);
      }, starting ? 2000 : 3000);
    } else if (!open && wasBusy && n > shown) {
      toast(`${t.tunnels?.at(-1)?.domain ?? 'The domain'} is connected`);
    }
    wasBusy = busy;
    shown = n;
  };
  draw().catch(fail);
  return s.el;
}

/** After Connect Cloudflare: which of the account's domains tubs use. @param {string[]} zones @param {() => Promise<void>} redraw */
function pickZone(zones, redraw) {
  const error = h('div');
  const domain = h('select', { required: true, 'aria-label': 'Domain' }, zones.map((z) => h('option', { value: z }, z)));
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Connect');
  const address = h('code');
  const example = () => (address.textContent = `notes.${domain.value}`);
  domain.addEventListener('change', example);
  example();
  if (!zones.length) {
    return [
      h('p', { class: 'muted' }, 'Cloudflare is connected, but it gave tubd no domains. Add a domain to your Cloudflare account, or allow access to one, then connect again.'),
      h('div', { class: 'row section' }, connectButton('Connect again')),
    ];
  }
  return [
    h('form',
      {
        class: 'zone-picker',
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          error.replaceChildren();
          submit.disabled = true;
          submit.textContent = 'Creating the tunnel';
          const back = showCreating(/** @type {HTMLElement} */ (e.currentTarget), domain.value);
          try {
            await api('PUT', '/v1/tunnel', { domain: domain.value });
            await redraw();
          } catch (err) {
            back();
            error.replaceChildren(errorBox(err));
            submit.disabled = false;
            submit.textContent = 'Connect';
          }
        },
      },
      error,
      h('label', { class: 'field' }, h('span', {}, 'Domain'), domain),
      submit,
      h('p', { class: 'zone-preview', 'aria-live': 'polite' }, icon('globe', 15), h('span', {}, 'App addresses will look like ', address)),
    ),
  ];
}

/** Starts Connect Cloudflare: off to Cloudflare, back through the relay page to #/connect/cloudflare. @param {string} label */
function connectButton(label) {
  const btn = h(
    'button',
    {
      class: 'btn btn-primary',
      type: 'button',
      onclick: async () => {
        btn.disabled = true;
        try {
          const { url } = await api('POST', '/v1/tunnel/connect', { returnTo: location.origin });
          location.href = url;
        } catch (err) {
          btn.disabled = false;
          toast(err instanceof Error ? err.message : String(err), 'bad');
        }
      },
    },
    label,
  );
  return btn;
}

/** @param {Tunnel} t @param {() => Promise<void>} redraw */
function connectActions(t, redraw) {
  const error = h('div');
  const domain = h('input', { type: 'text', required: true, placeholder: 'example.com', autocomplete: 'off', spellcheck: 'false' });
  const token = h('input', { type: 'password', required: true, autocomplete: 'off', spellcheck: 'false' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Connect');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        submit.disabled = true;
        submit.textContent = 'Creating the tunnel';
        const back = showCreating(/** @type {HTMLElement} */ (e.currentTarget), domain.value.trim().toLowerCase());
        try {
          await api('PUT', '/v1/tunnel', { domain: domain.value, token: token.value });
          await redraw();
        } catch (err) {
          back();
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
          submit.textContent = 'Connect';
        }
      },
    },
    error,
    h('label', { class: 'field' }, h('span', {}, 'Domain'), domain, h('span', { class: 'hint' }, 'Use a domain in your Cloudflare account.')),
    h(
      'label',
      { class: 'field' },
      h('span', {}, 'Cloudflare API token'),
      token,
      h(
        'span',
        { class: 'hint' },
        'Create one at ',
        h('a', { href: 'https://dash.cloudflare.com/profile/api-tokens', target: '_blank', rel: 'noopener noreferrer' }, 'dash.cloudflare.com'),
        ' with Account > Cloudflare Tunnel > Edit, and Zone > Zone > Read and Zone > DNS > Edit for this domain only. tubd keeps it on this machine.',
      ),
    ),
    h('div', { class: 'actions' }, submit),
  );
  form.className = 'address-fields token-fields';
  trackDirty(form);
  const login = t.login;
  /** @type {Node} */
  let action;
  if (login?.state === 'waiting') {
    action = h(
      'div',
      { class: 'section connect' },
      h(
        'p',
        { class: 'row' },
        h('a', { class: 'btn btn-primary', href: login.url ?? '#', target: '_blank', rel: 'noopener noreferrer' }, 'Open Cloudflare'),
        h('span', { class: 'muted small' }, 'Pick your domain and click Authorize.'),
      ),
      h('p', { class: 'muted small' }, 'Waiting for Cloudflare…'),
    );
  } else if (login?.state === 'setting-up') {
    action = tunnelSkeleton();
  } else {
    action = h(
      'div',
      { class: 'section connect' },
      ...(login?.state === 'failed' ? [h('p', { class: 'error small' }, `Cloudflare was not connected: ${login.error ?? 'unknown error'}`)] : []),
      h('p', { class: 'row' }, loginButton(redraw)),
    );
  }
  return [action, h('details', { class: 'alt section' }, h('summary', {}, 'Use an API token instead'), form)];
}

/** Connect Cloudflare: opens Cloudflare's tunnel login; tubd collects the key it makes. @param {() => Promise<void>} redraw */
function loginButton(redraw) {
  const btn = h(
    'button',
    {
      class: 'btn btn-primary btn-cloudflare',
      type: 'button',
      onclick: async () => {
        // Opened now, while the click still counts, so no popup blocker stops it.
        const win = window.open('about:blank', '_blank');
        btn.disabled = true;
        try {
          /** @type {Tunnel} */
          const t = await api('POST', '/v1/tunnel/login');
          if (win && t.login?.url) {
            win.opener = null;
            win.location.href = t.login.url;
          } else {
            win?.close();
          }
          await redraw();
        } catch (err) {
          win?.close();
          btn.disabled = false;
          toast(err instanceof Error ? err.message : String(err), 'bad');
        }
      },
    },
    h('img', { src: '/brands/cloudflare.svg', alt: '', width: 20, height: 20 }),
    h('span', {}, 'Connect Cloudflare'),
  );
  return btn;
}

/** Subdomains the example address cycles through. */
const EXAMPLE_SUBS = ['notes', 'www', 'files', 'photos', 'chat', 'blog', 'recipes', 'games'];

/**
 * "Your tubs are accessible via notes.example.com", typed like someone
 * trying names: the subdomain is erased and the next typed every few
 * seconds, and with several domains the domain changes too (erased from the
 * end, then the new one typed after the subdomain). Still, on the first, for
 * people who ask for less motion. On tubs.dev the subdomain comes before
 * the instance's name with a dash (notes-sunny-tubs.tubs.dev): pass
 * { sep: '-', dom: 'sunny-tubs.tubs.dev' } for it.
 * @param {(string | { sep: string, dom: string })[]} domains
 */
function exampleAddress(domains) {
  const doms = (domains.length ? domains : ['yourdomain.com']).map((d) => (typeof d === 'string' ? { sep: '.', dom: d } : d));
  const sub = h('span', { class: 'eg-sub' });
  const dot = h('span', { class: 'eg-dot' });
  const dom = h('span', { class: 'eg-domain' });
  const caret = h('span', { class: 'eg-caret', 'aria-hidden': 'true' });
  // As wide as the longest address it will show, so nothing around it moves while it types.
  const longest = Math.max(...EXAMPLE_SUBS.flatMap((x) => doms.map((d) => x.length + 1 + d.dom.length)));
  const code = h('code', { class: 'eg-code', style: `min-width: calc(${longest + 1}ch + 18px)` }, sub, dot, dom, caret);
  let si = 0;
  let di = 0;
  /** @param {number} i @param {number} j */
  const address = (i, j) => `${EXAMPLE_SUBS[i]}${doms[j].sep}${doms[j].dom}`;
  let full = address(0, 0);
  code.setAttribute('aria-label', full);
  let n = full.length;
  /** Shows the first n characters of the address; the caret always sits at its end. */
  const show = () => {
    const cut = EXAMPLE_SUBS[si].length;
    sub.textContent = full.slice(0, Math.min(n, cut));
    dot.textContent = n > cut ? doms[di].sep : '';
    dom.textContent = n > cut + 1 ? full.slice(cut + 1, n) : '';
  };
  show();
  const el = h('p', { class: 'tunnel-eg' }, icon('globe', 15), h('span', {}, 'Your tubs are accessible via ', code));
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // Hold, erase back to nothing, type the next address; then hold again.
    let phase = 'hold';
    let ticks = 40;
    const timer = setInterval(() => {
      if (!el.isConnected) return clearInterval(timer);
      if (phase === 'hold') {
        if (--ticks > 0) return;
        phase = 'erase';
      } else if (phase === 'erase') {
        if (--n <= 0) {
          si = (si + 1) % EXAMPLE_SUBS.length;
          if (doms.length > 1) di = (di + 1) % doms.length;
          full = address(si, di);
          phase = 'type';
        }
      } else if (++n >= full.length) {
        phase = 'hold';
        ticks = 40;
        code.setAttribute('aria-label', full);
      }
      show();
    }, 45);
  }
  return el;
}

/**
 * Whether the dashboard opens from the internet. `changed` hears each new
 * answer once tubd has it.
 * @param {DashAddr} d @param {string} host @param {(on: boolean) => void} changed
 */
function dashboardSwitch(d, host, changed) {
  const sw = h('input', {
    type: 'checkbox',
    class: 'switch',
    role: 'switch',
    checked: d.public,
    disabled: d.state === 'taken',
    'aria-label': 'Publicly accessible dashboard',
    onchange: async () => {
      // Closing the address this page came through locks the owner out of it: say so first.
      if (!sw.checked && location.hostname === host) {
        const ok = await confirmDialog({
          title: ['Make private', host],
          words: `You’ll lose access through this address. Restore access locally or through an agent with the instance API key.`,
          act: 'Make private',
          danger: true,
          icon: 'lock',
        });
        if (!ok) {
          sw.checked = true;
          return;
        }
      }
      sw.disabled = true;
      try {
        await api('PUT', '/v1/instance', { dashboardPublic: sw.checked });
        changed(sw.checked);
        toast(sw.checked ? `The dashboard opens at ${host}` : `The dashboard is private; ${host} stays reserved`);
      } catch {
        sw.checked = !sw.checked;
      }
      sw.disabled = false;
    },
  });
  return sw;
}

/**
 * Under the example: where the dashboard is, whether its address is reserved,
 * and whether the dashboard opens from the internet.
 * @param {DashAddr} d @param {string | undefined} domain the main domain @param {() => Promise<void>} redraw
 * @param {HTMLElement} [visibility] Summary shown when dashboard access is collapsed.
 */
function dashboardRow(d, domain, redraw, visibility) {
  const host = d.host ?? `${d.name}.${domain ?? 'yourdomain.com'}`;
  const sw = dashboardSwitch(d, host, (on) => {
    if (visibility) visibility.textContent = on ? 'Public' : 'Private';
    const nextLabel = addressLabel();
    label.replaceWith(nextLabel);
    label = nextLabel;
  });
  const tag =
    d.state === 'reserved'
      ? h('span', { class: 'tag tag-ok' }, icon('check', 12), 'Reserved')
      : d.state === 'taken'
        ? h('span', { class: 'tag tag-bad' }, icon('alert', 12), 'Taken')
        : h('span', { class: 'tag' }, 'Reserved once a domain is connected');
  const addressLabel = () => {
    const addr = h('code', { class: 'eg-code' }, host);
    return h('span', { class: 'dash-label' }, icon('lock', 15), hint(h('span', {}, 'Access dashboard via'),
      noteBody(
        "The dashboard's address",
        'This address is reserved for certain dashboard processes like GitHub and the Agent API. You can disable public access to the dashboard, but the address will still remain reserved.',
        [['Name', d.name], ['Dashboard', sw.checked ? 'opens from the internet' : 'opens only on your network']],
      ),
    ), ' ', d.state === 'reserved' && sw.checked ? out(`https://${host}`, { class: 'dash-link' }, addr) : addr, ' ', tag);
  };
  let label = addressLabel();
  return h(
    'div',
    { class: 'tunnel-eg dash-row' },
    label,
    h('span', { class: 'dash-actions' }, btn('pencil', 'Rename', { class: 'btn btn-quiet btn-small', onclick: () => renameDialog(d, domain, redraw) }), h('label', { class: 'dash-switch' }, h('span', { class: 'muted small' }, 'Public'), sw)),
    d.state === 'taken'
      ? h('p', { class: 'dash-taken' }, `${host} already belongs to something else on ${domain ?? 'your domain'}. `, h('button', { class: 'linkish', type: 'button', onclick: () => renameDialog(d, domain, redraw) }, 'Choose another name'), '.')
      : null,
    dashAlso(d),
  );
}

/**
 * Under the dashboard's address: its second address on tubs.dev, when that
 * is on. Kept as an empty placeholder otherwise, so the switch can show it
 * loading.
 * @param {DashAddr} d
 */
function dashAlso(d) {
  // Mobile connect's address is quiet: shown with its switch (Web addresses), not as one of the dashboard's addresses.
  void d;
  return h('p', { class: 'dash-also', hidden: true });
}

/** The instance's name: also the dashboard's address. @param {DashAddr} d @param {string | undefined} domain @param {() => Promise<void>} [after] */
function renameDialog(d, domain, after) {
  const input = labelInput(d.name);
  const error = h('p', { class: 'rename-error', role: 'alert' });
  let saving = false;
  const box = dialog((close) => [
    h('form', {
      class: 'rename',
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        if (saving) return;
        const name = input.value.replace(/^-+|-+$/g, '');
        if (name === d.name && d.state !== 'taken') return close();
        error.textContent = '';
        saving = input.readOnly = true;
        try {
          await api('PUT', '/v1/instance', { name });
          homeName = name;
          tabTitle(name);
          close();
          toast(`This instance is ${name}`);
          await after?.();
        } catch (err) {
          error.textContent = err instanceof Error ? err.message : String(err);
        } finally {
          saving = input.readOnly = false;
        }
      },
    },
      h('label', { class: 'rename-field' },
        input,
        domain ? h('span', { class: 'rename-domain' }, `.${domain}`) : null),
      error,
      h('button', { class: 'sr-only', type: 'submit' }, 'Save')),
  ], 'Rename');
  box.classList.add('rename-dialog');
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/**
 * A field for a DNS label, made one as it is typed: lowercase, spaces to dashes.
 * @param {string} value
 */
function labelInput(value) {
  const input = /** @type {HTMLInputElement} */ (
    h('input', {
      type: 'text',
      required: true,
      value,
      maxLength: 63,
      // Escaped dash: browsers compile pattern attributes with the v flag.
      pattern: '[a-z0-9]([a-z0-9\\-]{0,61}[a-z0-9])?',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'none',
      enterKeyHint: 'done',
      'aria-label': 'Name',
    })
  );
  input.addEventListener('input', () => {
    const at = input.selectionStart;
    const next = input.value.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-{2,}/g, '-');
    if (next === input.value) return;
    input.value = next;
    if (at !== null) input.setSelectionRange(Math.min(at, next.length), Math.min(at, next.length));
  });
  return input;
}

/**
 * A name field with a live address preview and a button for
 * another suggestion. What is typed becomes a DNS label as it is typed:
 * lowercase, spaces to dashes.
 * @param {string} value @param {string | undefined} domain @param {Relay | undefined} relay for the tubs.dev address when there is no domain
 * @param {ReturnType<typeof welcomeIcon>} welcome
 * @returns {{ el: HTMLElement, value: () => string, input: HTMLInputElement }}
 */
function nameInput(value, domain, relay, welcome) {
  const preview = h('code', { class: 'name-preview' });
  const input = labelInput(value);
  const where = domain ?? (relay && relayBeta(relay) ? relay.domain : 'yourdomain.com');
  const sync = () => {
    tabTitle(input.value || homeName);
    preview.textContent = `${input.value.replace(/-+$/, '') || 'name'}.${where}`;
  };
  input.addEventListener('input', sync);
  sync();
  const another = iconBtn('shuffle', 'Randomize name, icon and color', {
    class: 'btn-quiet',
    onclick: async () => {
      /** @type {[{ name: string } | null, string[]]} */
      const [r, names] = await Promise.all([
        api('GET', '/v1/instance/suggestion').catch(() => null),
        loadIconNames(),
      ]);
      if (!r?.name) return;
      welcome.shuffle(names);
      input.value = r.name;
      sync();
      input.focus();
    },
  });
  const field = h('div', { class: 'name-address' },
    h('div', { class: 'name-row' }, welcome.preview,
      h('label', {}, h('span', { class: 'sr-only' }, 'Name'), input), another),
    preview);
  return {
    el: field,
    value: () => input.value.trim().replace(/^-+|-+$/g, ''),
    input,
  };
}

/**
 * The row a domain is about to get, while its tunnel is made: placeholders
 * where its details will go, and a spinner.
 * @param {string} [domain] @param {string} [doing] what it says it is doing
 */
function tunnelSkeleton(domain, doing = 'Creating the tunnel') {
  return h(
    'div',
    { class: 'tunnel-row skeleton', role: 'status', 'aria-live': 'polite' },
    h(
      'div',
      { class: 'tunnel' },
      h('span', { class: 'disc big sk-disc' }, icon('loader', 24)),
      h(
        'div',
        { class: 'tunnel-main' },
        domain ? h('div', { class: 'tunnel-domain' }, domain) : h('div', { class: 'sk-bar sk-title' }),
        h('div', { class: 'tunnel-state sk-state' }, h('span', {}, doing), h('span', { class: 'sk-bar sk-short' })),
      ),
    ),
    h('div', { class: 'sk-bar sk-line' }),
  );
}

/**
 * While a connect form waits on tubd, shows the skeleton of the new row in
 * place of the form; puts the form back if it fails.
 * @param {HTMLElement} form @param {string} [domain] @returns {() => void} restores the form
 */
function showCreating(form, domain) {
  const box = /** @type {HTMLElement | null} */ (form.closest('.tunnel-add'));
  if (!box) return () => undefined;
  const kept = [...box.childNodes];
  box.replaceChildren(tunnelSkeleton(domain));
  return () => box.replaceChildren(...kept);
}

/** A provider's logo and name, at the head of its list. @param {string} logo @param {string} name @param {Node | null} [extra] */
function providerHead(logo, name, extra) {
  return h('div', { class: 'prov-head' }, h('img', { src: `/brands/${logo}.svg`, alt: '', width: 22, height: 22 }), h('span', { class: 'prov-name' }, name), extra ?? null);
}

/** Where a domain's tubs are, for the example address: tubs.dev puts the tub before the instance's name. @param {TunnelOne} x @param {Relay | undefined} r */
const exampleDomain = (x, r) => (x.via === 'relay' && r ? { sep: '-', dom: `${r.name}.${x.domain}` } : x.domain);

/**
 * Where tubs and the dashboard are reached: shown above the providers.
 * @param {Tunnel} t @param {() => Promise<void>} redraw
 */
function reachedRows(t, redraw) {
  const tunnels = t.tunnels ?? [];
  return h(
    'div',
    { class: 'eg-group' },
    exampleAddress(tunnels.length ? tunnels.map((x) => exampleDomain(x, t.relay)) : ['yourdomain.com']),
    t.dashboardAddress && t.dashboardAddress.state !== 'unavailable' ? dashboardRow(t.dashboardAddress, tunnels[0]?.domain, redraw) : null,
  );
}

/** What a domain is called. The free address goes by its whole name: "tubs.dev" alone would read as a domain of the owner's own. @param {TunnelOne} t */
const domainName = (t) => (t.via === 'relay' ? `${t.tunnelName.replace(/^tubsdev-/, '')}.${t.domain}` : t.domain);
/** Whether visitors get through. tubs.dev's relay (frp) also says idle: it is up, with no addresses on it yet. @param {TunnelOne} t */
const carries = (t) => t.status === 'healthy' || t.status === 'idle';
/** The tunnels that were just switched on, and when. @type {Map<string, number>} */
const switchedOn = new Map();
/** Just switched on and not up yet, for as long as that is normal. @param {TunnelOne} t */
const comingUp = (t) => !t.paused && !carries(t) && Date.now() - (switchedOn.get(t.domain) ?? 0) < 30_000;
/** How many addresses friends have on a domain of the owner's, as last heard. @type {Map<string, number>} */
const lentAddresses = new Map();

/** The drawing on Settings › Network, and what its switches need to know about what goes through each domain. @param {() => Promise<void>} redraw */
function tunnelDrawing(redraw) {
  /** @type {Tub[]} */
  let all = [];
  const map = tunnelMap({ h, icon, svg: svgEl, line: netLine, open: (host) => out(`https://${host}`, { class: 'net-name' }),
    mark: (x, small) => { const tub = /** @type {Tub} */ (x); return small ? tubMark(tub, undefined, 'mini') : tubMark(tub, tubStatus(tub)); },
    more: (label, items, face) => menu(label, items, '', /** @type {HTMLButtonElement} */ (face)),
    change: (host, onto) => changeApp(host, all, onto, redraw) });
  /** @param {Tunnel} t @param {Tub[] | undefined} tubs @param {Map<string, { head: HTMLElement, toggle?: HTMLElement, name?: string }>} heads */
  const show = (t, tubs, heads) => {
    all = tubs ?? [];
    map.show({ tunnel: t, tubs, rising: new Set((t.tunnels ?? []).filter(comingUp).map((x) => x.domain)) }, heads);
  };
  /** How many public ports go through tubs.dev now. When they can't be counted there may be some. @returns {Promise<number>} */
  const ports = () => api('GET', '/v1/relay/ports').then((/** @type {unknown[]} */ list) => list?.length ?? 0, () => 1);
  return { el: map.el, show, ports };
}

/**
 * Settings: what an address opens. Dropped `onto` a tub it only asks; without
 * one, or when that tub has more than one service, it first asks which.
 * @param {string} host @param {Tub[]} tubs @param {string | undefined} onto @param {() => Promise<void>} redraw
 * @returns {Promise<boolean>} whether it changed
 */
async function changeApp(host, tubs, onto, redraw) {
  const every = openers(host, tubs), from = every.find((x) => x.now);
  const offered = onto ? every.filter((x) => x.tub === onto) : every, others = offered.filter((x) => !x.now);
  if (!from || !others.length) return false;
  /** @type {import('./tunnel-map.js').Opener | undefined} */
  let to = offered.length === 1 ? others[0] : undefined;
  const words = h('span', { role: 'status' });
  /** @type {(yes: boolean) => void} */
  let ready = () => undefined;
  const say = () => {
    ready(!!to);
    if (!to) return;
    const also = whatChanges(host, to, tubs);
    words.replaceChildren(...[
      ['This address will open ', notable(to.name), ' instead of ', notable(from.name), '.'],
      also.open ? [' Anyone with this address will reach ', notable(`${to.name}’s`), ' own page without entering a password.'] : [],
      also.first ? [' ', notable(to.name), ' will be reachable from the internet for the first time.'] : [],
      also.last ? [' ', notable(from.name), ' will no longer have a web address.'] : [],
      also.paused ? [' This address will stay paused.'] : [],
    ].flat());
  };
  const list = () => {
    const rows = offered.map((x) => {
      const tub = /** @type {Tub} */ (tubs.find((t) => t.name === x.tub));
      return h('label', { class: 'app-pick', dataset: { name: x.name.toLowerCase() } }, h('input', { type: 'radio', name: 'opens', value: x.name, disabled: x.now, autofocus: offered.length <= 7 && x === others[0], oninput: (/** @type {Event} */ e) => e.stopPropagation(), onchange: () => { to = x; say(); } }),
        tubMark(tub), h('span', { class: 'app-pick-name' }, x.name), x.now ? h('small', {}, 'Current') : icon('check', 16));
    });
    const none = h('p', { class: 'app-pick-none', hidden: true }, 'No apps match your search.');
    const search = rows.length > 7 ? h('input', { type: 'search', placeholder: 'Search apps', 'aria-label': 'Search apps', autocomplete: 'off', spellcheck: 'false', autofocus: matchMedia('(pointer: fine)').matches, oninput: () => {
      const q = search?.value.trim().toLowerCase() ?? '';
      for (const row of rows) row.hidden = !row.dataset.name?.includes(q);
      none.hidden = rows.some((row) => !row.hidden);
    } }) : null;
    return h('div', { class: 'app-picks' }, search, h('fieldset', {}, h('legend', { class: 'sr-only' }, 'Apps'), ...rows, none));
  };
  const picking = !to;
  const changed = await confirmChange({
    title: ['Change what opens at', host], act: 'Change app', words: [words], ...picking ? { body: list() } : {},
    ready: (set) => { ready = set; say(); },
    run: async () => { if (to) await api('POST', `/v1/tubs/${encodeURIComponent(from.tub)}/addresses/${encodeURIComponent(host)}/move`, { to: to.tub, service: to.service }); },
  });
  if (changed !== undefined) await redraw().catch((err) => void toast(err instanceof Error ? err.message : String(err), 'bad'));
  return !!changed;
}

/**
 * Settings: a tunnel's switch. On works at once; off says first what stops
 * with it, and won't cut off the page that it is pressed on.
 * @param {TunnelOne} x @param {Tunnel} t @param {(x: TunnelOne) => Promise<import('./tunnel-map.js').Known>} known @param {() => Promise<void>} redraw
 */
function tunnelSwitch(x, t, known, redraw) {
  const name = domainName(x);
  const set = (/** @type {boolean} */ paused) => api('PUT', '/v1/tunnel/pause', { domain: x.domain, paused });
  const say = (/** @type {unknown} */ err) => void toast(err instanceof Error ? err.message : String(err), 'bad');
  const drawn = () => redraw().catch(say);
  let busy = false;
  const sw = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !x.paused, 'aria-label': name, onchange: async () => {
    const on = sw.checked;
    // It shows how things are, so it turns once they have. Never disabled meanwhile: that would lose the focus.
    sw.checked = !on;
    if (busy) return;
    if (on) {
      busy = true;
      try {
        await set(false);
        switchedOn.set(x.domain, Date.now());
        await drawn();
      } catch (err) { say(err); }
      busy = false;
      return;
    }
    const { here, to } = wayOut(x.domain, t.through);
    if (here && !to) {
      dialog((close) => [
        headline(['Can’t turn off', name]),
        h('p', { class: 'lead' }, 'You’re using this domain now and have no other way back in. Open Tubs on your home network or allow remote control first.'),
        h('div', { class: 'actions' }, h('a', { class: 'btn btn-primary', href: '#/fleet/connect', onclick: close }, 'Allow remote control')),
      ], `Can’t turn off ${name}`);
      return;
    }
    busy = true;
    const lost = stops(x.domain, await known(x));
    busy = false;
    const off = async () => {
      try {
        await set(true);
      } catch (err) {
        // The tunnel that carries this page goes, and the answer often with it.
        if (!here || !lostOnTheWay(err)) throw err;
      }
    };
    const words = [
      here && to ? [`You’re using this domain now. You can reopen Tubs at `, notable(to.host), '.'] : null,
      lost.addresses ? [notable(lost.addresses === 1 ? '1 address' : `${lost.addresses} addresses`), ' will be unavailable from the internet until you turn it back on. Your tubs will still work at home.'] : null,
      lost.dashboard && !here ? ['You won’t be able to open Tubs at ', notable(lost.dashboard), '.'] : null,
      lost.ports ? [lost.addresses || lost.dashboard ? 'Your public ports will stop working too.' : 'Your public ports will stop working.'] : null,
    ].filter((part) => part !== null).flatMap((part, i) => (i ? [' ', ...part] : part));
    // With nothing on it, nothing stops.
    if (!words.length) {
      busy = true;
      await off().then(drawn, say);
      busy = false;
      return;
    }
    const gone = await confirmChange({ title: ['Turn off', name], words, act: here ? 'Turn off and continue' : 'Turn off', run: off });
    if (gone && here && to) return showOff(name, to);
    if (gone !== undefined) await drawn();
  } });
  return sw;
}

/**
 * Settings: every domain in one drawing however it comes in, with what it
 * leads to and one button to add another, then where the dashboard is.
 * @param {Tunnel} t @param {() => Promise<void>} redraw @param {ReturnType<typeof tunnelDrawing>} map @param {Tub[] | undefined} tubs
 */
function settingsAddresses(t, redraw, map, tubs) {
  const tunnels = t.tunnels ?? [];
  const proxies = t.proxies ?? [];
  const several = tunnels.length + proxies.length > 1;
  // As tubd picks it: the first tunnel's domain, or the first proxy's when there is no tunnel.
  const primary = tunnels[0]?.domain ?? proxies[0]?.domain;
  const adding = t.login?.state === 'setting-up';
  domainPopup?.(t);
  if (t.zones && fromCloudflare) {
    // Just back from Cloudflare: go on where the owner left off.
    fromCloudflare = false;
    addDomainDialog(t, redraw);
  }
  const d = t.dashboardAddress;
  const known = async (/** @type {TunnelOne} */ x) => ({ tunnel: t, tubs, lent: lentAddresses, ports: x.via === 'relay' ? await map.ports() : 0 });
  /** @type {Map<string, { head: HTMLElement, toggle?: HTMLElement, name?: string }>} */
  const heads = new Map();
  for (const x of tunnels) heads.set(x.domain, { head: tunnelRow(x, several && x.domain === primary, redraw, t, true), toggle: tunnelSwitch(x, t, known, redraw), name: domainName(x) });
  for (const p of proxies) heads.set(p.domain, { head: proxyRow(p, redraw, { primary: several && p.domain === primary }) });
  map.show(t, tubs, heads);
  return [
    h('section', { class: 'addresses' },
      h('div', { class: 'addresses-head' }, h('h2', {}, 'Your domains'),
        adding ? null : btn('plus', 'Add domain', { class: 'btn btn-small add-domain', onclick: () => addDomainDialog(t, redraw) })),
      heads.size ? map.el : null,
      h('div', { class: 'address-list' },
        adding ? tunnelSkeleton() : cloudflarePending(t, redraw),
        t.sharedProxy ? sharedProxyRow(t.sharedProxy.domain, t.sharedProxy.name, t.sharedProxy.avatar, t.sharedProxy.labels.length, t.sharedProxy.max) : null,
        incomingProxyRows()),
      heads.size ? null : h('p', { class: 'address-none' }, 'No domains yet. Your apps open only on your network.')),
    d && d.state !== 'unavailable' ? dashboardHome(d, tunnels[0]?.domain, redraw, tunnels.find((x) => x.paused && d.host?.endsWith('.' + x.domain))) : null,
  ];
}

/**
 * Settings: the dashboard's address, and whether it opens from the internet.
 * @param {DashAddr} d @param {string | undefined} domain the primary domain @param {() => Promise<void>} redraw
 * @param {TunnelOne} [off] the domain it is on, when its tunnel is switched off
 */
function dashboardHome(d, domain, redraw, off) {
  const host = d.host;
  const rename = () => renameDialog(d, domain, redraw);
  const mark = h('span', { class: 'dash-mark' });
  const at = h('strong', { class: 'dash-host' });
  const note = h('p', { class: 'dash-note' }, 'Your dashboard opens only on your network. This address stays reserved for GitHub webhooks and agents with a key.');
  const show = (/** @type {boolean} */ on) => {
    // A long address breaks after the dashboard's own name, never inside the domain.
    const dot = (host ?? '').indexOf('.') + 1;
    const words = host ? [host.slice(0, dot), h('wbr'), host.slice(dot)] : [d.name];
    at.replaceChildren(...(host && d.state === 'reserved' && on && !off ? [out(`https://${host}`, {}, ...words)] : words));
    mark.replaceChildren(icon(host && on && !off ? 'globe' : 'lock', 20));
    note.hidden = on || !host;
  };
  const sw = dashboardSwitch(d, host ?? d.name, show);
  show(d.public);
  const taken = d.state === 'taken';
  return h('section', { class: 'dash-home' },
    h('h2', {}, 'Your dashboard'),
    h('div', { class: 'dash-box' },
      mark,
      h('div', { class: 'dash-at' }, at, h('small', {}, h('span', { 'aria-hidden': 'true' }, 'This dashboard', off ? ' · ' : ''), off ? `${domainName(off)} is off` : null),
        host && d.state === 'reserved'
          ? iconBtn('copy', 'Copy address', { class: 'btn-small btn-quiet', onclick: () => navigator.clipboard.writeText(`https://${host}`).then(() => toast('Address copied'), () => toast('Copy is blocked here', 'bad')) })
          : null,
        iconBtn('pencil', 'Rename', { class: 'btn-small btn-quiet', onclick: rename })),
      taken
        ? h('p', { class: 'dash-taken' }, `${host} is already in use. `, h('button', { class: 'linkish', type: 'button', onclick: rename }, 'Choose another name'), '.')
        : h('label', { class: 'dash-public' }, h('span', {}, host ? 'Publicly accessible' : 'Publicly accessible once it has an address'), sw),
      taken ? null : note));
}

/** Set when the owner comes back from Cloudflare, so Settings goes on to choosing the domain. */
let fromCloudflare = false;
/** The Add domain popup while it is open: hears what tubd says each time the page is drawn. @type {((t: Tunnel) => void) | null} */
let domainPopup = null;

/**
 * Settings: a Cloudflare connection the owner has still to finish, as a row
 * that opens the popup where it was left.
 * @param {Tunnel} t @param {() => Promise<void>} redraw
 */
function cloudflarePending(t, redraw) {
  const failed = t.login?.state === 'failed';
  if (!t.zones && !t.login) return null;
  const [title, words, act] = t.zones
    ? ['Cloudflare connected', '', 'Choose domain']
    : failed
      ? ['Couldn’t connect to Cloudflare', t.login?.error ?? 'Something went wrong.', 'Try again']
      : ['Waiting for Cloudflare', 'Select your domain in Cloudflare and click Authorize.', 'Continue'];
  return h('div', { class: 'tunnel-row address-pending' },
    h('img', { class: 'address-logo', src: '/brands/cloudflare.svg', alt: '', width: 26, height: 26 }),
    h('div', {}, h('strong', {}, title), words ? h('p', { class: 'muted small' }, words) : null),
    h('button', { type: 'button', class: 'btn btn-small', onclick: () => addDomainDialog(t, redraw, true) }, act));
}

/**
 * Settings: the one way to add a domain, in a popup. First what it comes in
 * through, then that way's own steps. It follows Cloudflare's progress as the
 * page is drawn again, and closes once the new domain is there.
 * @param {Tunnel} t @param {() => Promise<void>} redraw @param {boolean} [resume] go straight to Cloudflare's steps
 */
function addDomainDialog(t, redraw, resume) {
  const count = (/** @type {Tunnel} */ x) => (x.tunnels?.length ?? 0) + (x.proxies?.length ?? 0);
  const had = count(t);
  // What the open step shows. It is drawn again only when this changes, so nothing typed is lost.
  const facts = () => JSON.stringify([t.login, t.zones, t.relay?.name]);
  let shown = facts();
  const body = h('div', { class: 'tunnel-add address-add' });
  const title = h('h2', { id: 'add-domain-title', tabIndex: -1 });
  const back = iconBtn('back', 'Back', { class: 'btn-quiet', onclick: () => choose() });
  let close = () => {};
  const d = dialog((x) => {
    close = x;
    return [h('header', { class: 'popup-head' }, back, title), body];
  });
  d.classList.add('setup-dialog', 'domain-dialog');
  d.setAttribute('aria-labelledby', title.id);
  /** The step on screen, to draw it again. @type {() => void} */
  let step = () => choose();
  /** @param {string} name @param {(Node | null)[]} nodes @param {boolean} [first] */
  const show = (name, nodes, first = false) => {
    title.textContent = name;
    back.hidden = first;
    body.replaceChildren(...nodes.filter((x) => x !== null));
    title.focus();
  };
  const cloudflare = () => {
    step = cloudflare;
    show('Domain on Cloudflare', t.login?.state === 'setting-up' ? [tunnelSkeleton()] : t.zones ? pickZone(t.zones, redraw) : connectActions(t, redraw));
  };
  const free = () => {
    step = free;
    const claim = relayClaim(t, redraw, `Use ${t.relay?.name}.${t.relay?.domain}`, true);
    claim.go.classList.add('btn-primary');
    show('Free tubs.dev address', [
      h('p', { class: 'muted small' }, 'Traffic crosses Cloudflare and Shebang’s relay, which stores no traffic. Free accounts get up to 10 Mbit/s per address.'),
      h('div', { class: 'row' }, claim.go), claim.slot, claim.error]);
  };
  const proxy = () => {
    step = () => {};
    show('Reverse proxy', [proxyForm(undefined, async () => redraw(), () => close())]);
  };
  const choose = () => {
    step = choose;
    /** @type {[string, string, string, () => void][]} */
    const ways = [['cloudflare', 'Domain on Cloudflare', 'Sign in and choose your domain.', cloudflare]];
    // tubs.dev can be connected once: as the free address, or as a domain of the owner's own.
    if (t.relay && relayBeta(t.relay) && !t.tunnels?.some((x) => x.domain === t.relay?.domain)) ways.push(['tubsdev', 'Free tubs.dev address', 'No domain needed.', free]);
    ways.push(['custom', 'Reverse proxy', 'For Nginx Proxy Manager, Caddy or Traefik.', proxy]);
    show('Add domain', ways.map(([logo, name, words, start]) =>
      h('button', { type: 'button', class: 'address-way', onclick: start },
        h('img', { src: `/brands/${logo}.svg`, alt: '', width: 24, height: 24 }),
        h('span', {}, h('strong', {}, name), h('span', { class: 'muted small' }, words)),
        icon('chevron', 17))), true);
  };
  /** @param {Tunnel} next */
  const hear = (next) => {
    t = next;
    if (count(t) > had) return close();
    if (facts() === shown) return;
    shown = facts();
    step();
  };
  domainPopup = hear;
  d.addEventListener('close', () => {
    if (domainPopup === hear) domainPopup = null;
  });
  if (resume || t.zones || t.login?.state === 'waiting') cloudflare();
  else choose();
}

/** Names of what a tunnel's domain comes in through, for its icon. */
const TUNNEL_VIA = { cloudflare: 'Cloudflare', tubsdev: 'Free tubs.dev address' };

/**
 * Settings: one domain. Its name, what it comes in through and how it is
 * doing; the rest opens under it. A row that was open stays open when the
 * list is drawn again.
 * @param {{ domain: string, name?: string, logo: string, via: string, primary: boolean, tone: string, word: string, problem?: string }} a
 * @param {(Node | null)[]} more
 */
function addressRow(a, more) {
  const open = [...document.querySelectorAll('.address-row[open]')].some((x) => x instanceof HTMLElement && x.dataset.domain === a.domain);
  return h('details', { class: 'tunnel-row address-row', open, dataset: { domain: a.domain } },
    h('summary', {},
      h('img', { class: 'address-logo', src: `/brands/${a.logo}.svg`, alt: a.via, title: a.via, width: 26, height: 26 }),
      h('span', { class: 'address-name' }, h('strong', {}, a.name ?? a.domain), a.primary ? h('span', { class: 'tag tag-primary' }, 'Primary') : null),
      h('span', { class: 'tunnel-state', dataset: { tone: a.tone } }, h('span', { class: 'dot' }), h('span', { class: 'address-word' }, a.word)),
      icon('chevron', 17),
      a.problem ? h('span', { class: 'address-problem' }, a.problem) : null),
    h('div', { class: 'address-more' }, ...more));
}

/**
 * Onboarding (with a domain): Cloudflare Tunnels (one row per connected
 * domain), tubs.dev and reverse proxies. Settings has its own page.
 * @param {Tunnel} t @param {() => Promise<void>} redraw
 */
function webAddresses(t, redraw) {
  const all = t.tunnels ?? [];
  const tunnels = all.filter((x) => x.via !== 'relay');
  const isMain = (/** @type {TunnelOne} */ x) => x === all[0] && all.length > 1;
  const creating = t.login?.state === 'setting-up';
  const adding = h('div', { class: 'tunnel-add', hidden: creating || (tunnels.length > 0 && !t.zones && !t.login) });
  if (!creating) adding.append(...(t.zones ? pickZone(t.zones, redraw) : connectActions(t, redraw)));
  const addBtn = tunnels.length && adding.hidden && !creating
    ? btn('plus', 'Add domain', {
        class: 'btn btn-small btn-quiet',
        onclick: () => {
          adding.hidden = false;
          addBtn?.remove();
        },
      })
    : null;
  const cloudflare = h(
    'section',
    { class: 'prov' },
    providerHead('cloudflare', 'Cloudflare Tunnels', tunnels.length > 1 ? h('span', { class: 'tag' }, `${tunnels.length} domains`) : null),
    ...tunnels.map((one) => tunnelRow(one, isMain(one), redraw, t)),
    creating ? tunnelSkeleton() : null,
    addBtn,
    adding,
  );
  const proxy = proxySection(t, redraw);
  const relay = t.relay?.connected ? relaySection(t, redraw, isMain) : null;

  // Keep the same disclosure through sign-in, domain selection and connection.
  const cfHint = t.zones ? 'Choose a domain from your Cloudflare account.' :
    creating ? 'Creating the tunnel…' : t.login?.state === 'waiting' ? 'Waiting for authorization…' :
    tunnels.length ? `Your apps get addresses like notes.${tunnels[0].domain}` : 'Connect a domain managed by Cloudflare.';
  const hasProxy = !!t.proxies?.length || !!t.sharedProxy;
  const d = t.dashboardAddress;
  const visibility = h('span', {}, d?.public ? 'Public' : 'Private');
  const dashboard = d && d.state !== 'unavailable'
    ? setupOption('lock', 'Dashboard access', d.host && d.state === 'reserved'
        ? h('span', {}, visibility, ' · ', d.host) : 'Choose whether your dashboard is public.',
        dashboardRow(d, all[0]?.domain, redraw, visibility), d.state === 'taken')
    : null;
  return [
    setupOption('cloudflare', tunnels.length > 1 ? 'Cloudflare Tunnels' : 'Cloudflare Tunnel', cfHint, cloudflare,
      !!(tunnels.length || t.login || t.zones)),
    setupOption('custom', 'Reverse proxy', hasProxy ? 'Manage your proxy domains.' : 'Use Caddy, Traefik or Nginx Proxy Manager.', proxy, hasProxy),
    relay,
    dashboard,
  ];
}

/** @param {string} mark @param {string} title @param {string | HTMLElement} hint @param {HTMLElement} content @param {boolean} [open] */
function setupOption(mark, title, hint, content, open = false) {
  return h('details', { class: 'setup-option', open },
    h('summary', {},
      mark === 'lock' ? icon('lock', 20) : h('img', { src: `/brands/${mark}.svg`, width: 22, height: 22, alt: '' }),
      h('span', {}, h('strong', {}, title), h('small', {}, hint)),
      icon('chevron', 17)),
    content);
}

const PROXY_NAMES = { direct: 'This machine', npm: 'Nginx Proxy Manager', caddy: 'Caddy', traefik: 'Traefik' };
const PROXY_LOGOS = { direct: 'caddy', npm: 'nginxproxymanager', caddy: 'caddy', traefik: 'traefikproxy' };
const PROXY_WORDS = {
  direct: 'tubd runs Caddy on this machine\'s ports 80 and 443, with certificates from Let\'s Encrypt. For a machine the internet reaches directly.',
  npm: 'Your Nginx Proxy Manager: tubd adds a proxy host for each address and asks it for a certificate.',
  caddy: 'Your Caddy: tubd adds its routes through the admin API, ahead of your own sites.',
  traefik: 'Your Traefik: tubd writes a file its file provider watches, a router and service per address.',
};

/**
 * Domains that come in through a reverse proxy instead of a tunnel: tubd's
 * own Caddy, or one the owner already runs. Onboarding.
 * @param {Tunnel} t @param {() => Promise<void>} redraw
 */
function proxySection(t, redraw) {
  const proxies = t.proxies ?? [];
  const adding = h('div', { class: 'tunnel-add', hidden: true });
  const addBtn = btn('plus', proxies.length||t.sharedProxy ? 'Add domain' : 'Use a reverse proxy', {
    class: 'btn btn-small btn-quiet',
    onclick: () => {
      adding.replaceChildren(proxyForm(undefined, async () => redraw(), () => {
        adding.hidden = true;
        addBtn.hidden = false;
      }));
      adding.hidden = false;
      addBtn.hidden = true;
    },
  });
  return h(
    'section',
    { class: 'prov prov-proxies' },
    providerHead('custom', 'Reverse proxies', hint(h('span', { class: 'tag' }, 'Your DNS'), noteBody('Without Cloudflare', 'For a domain whose DNS you manage yourself: point it, or *.yourdomain, at the proxy. tubd then gives the proxy a route for each address you add, and takes it away again, without touching anything else it serves.'))),
    proxies.length||t.sharedProxy ? null : h('p', { class: 'muted small' }, 'Already running Nginx Proxy Manager, Caddy or Traefik, or does this machine have ports 80 and 443 open? Tubs can get addresses through that instead.'),
    ...proxies.map((p) => proxyRow(p, redraw)),
    t.sharedProxy?sharedProxyRow(t.sharedProxy.domain,t.sharedProxy.name,t.sharedProxy.avatar,t.sharedProxy.labels.length,t.sharedProxy.max):null,
    incomingProxyRows(),
    addBtn,
    adding,
  );
}

/**
 * One proxy domain: how it is doing, and what can be done with it.
 * @param {Proxy} p @param {() => Promise<void>} redraw @param {{ primary: boolean }} [listed] drawn as a row of Settings' list
 */
function proxyRow(p, redraw, listed) {
  const tone = p.error ? 'bad' : p.kind === 'direct' && p.connector !== 'running' ? 'warn' : 'ok';
  const word = p.error ? 'Not applied' : p.manual ? 'You set it up' : p.kind === 'direct' ? (p.connector === 'running' ? 'Online' : `Caddy ${p.connector ?? 'missing'}`) : p.appliedAt ? `Updated ${ago(p.appliedAt)}` : 'Ready';
  const results = h('div');
  const check = async () => {
    results.replaceChildren(h('p', { class: 'muted small' }, 'Checking each address from here…'));
    try {
      /** @type {{ error?: string, addresses: { tub: string, hostname: string, dns?: string[], status?: number, problem?: string }[] }} */
      const r = await api('POST', `/v1/proxies/${encodeURIComponent(p.domain)}/check`);
      results.replaceChildren(
        ...(r.error ? [h('p', { class: 'error small' }, r.error)] : []),
        r.addresses.length
          ? h('ul', { class: 'proxy-checks' }, ...r.addresses.map((a) => h('li', { dataset: { tone: a.problem ? 'warn' : 'ok' } }, h('span', { class: 'dot' }), h('strong', {}, a.hostname), ' ', h('span', { class: 'muted small' }, a.problem ?? `answers ${a.status}${a.dns ? ` · ${a.dns.join(', ')}` : ''}`))))
          : h('p', { class: 'muted small' }, `No tub has an address on ${p.domain} yet.`),
      );
    } catch (err) {
      results.replaceChildren(errorBox(err));
    }
  };
  const off = () =>
    dialog((close) => {
      const error = h('div');
      const go = h('button', {
        class: 'btn btn-primary', type: 'button',
        onclick: async () => {
          go.disabled = true;
          try {
            await api('DELETE', `/v1/proxies/${encodeURIComponent(p.domain)}`);
            close();
            await redraw();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            go.disabled = false;
          }
        },
      }, 'Disconnect');
      return [
        headline(['Disconnect', p.domain]),
        h('p', { class: 'lead' }, notable('All its addresses stop working.'), ` ${p.manual ? 'Remove its proxy routes manually.' : p.kind === 'direct' ? 'tubd\'s Caddy stops when no domain uses it.' : `tubd removes its routes from ${PROXY_NAMES[p.kind]}.`} Tubs keep running locally.`),
        error,
        h('div', { class: 'actions' }, go),
      ];
    });
  const change = () =>
    dialog((close) => [
      headline(['Proxy for', p.domain]),
      proxyForm(p, async () => {
        close();
        await redraw();
      }, close),
    ]);
  const facts = h(
    'dl',
    { class: 'kv' },
    h('dt', {}, 'Reaches tubs'),
    h('dd', {}, p.reach === 'network' ? (p.kind === 'direct' ? 'On this machine' : `Over Docker, as container ${p.container}`) : `Through ports on ${p.host ?? 'this machine\'s address'}`),
    ...(p.url ? [h('dt', {}, p.kind === 'npm' ? 'Address' : 'Admin API'), h('dd', { class: 'mono' }, p.url)] : []),
    ...(p.user ? [h('dt', {}, 'Signs in as'), h('dd', {}, p.user)] : []),
    ...(p.kind === 'traefik' ? [h('dt', {}, 'Entry point'), h('dd', { class: 'mono' }, `${p.entryPoint ?? 'websecure'}${p.certResolver ? ` · ${p.certResolver}` : ''}`)] : []),
  );
  if (listed) {
    return addressRow({ domain: p.domain, logo: PROXY_LOGOS[p.kind], via: PROXY_NAMES[p.kind], primary: listed.primary, tone, word, problem: p.error }, [
      listed.primary ? h('p', { class: 'muted small' }, 'New apps use this domain by default. Existing apps keep their addresses.') : null,
      facts,
      results,
      h('div', { class: 'row' },
        btn('refresh', 'Check addresses', { class: 'btn btn-small', onclick: () => void check() }),
        btn('file', p.manual ? 'What to paste' : 'View configuration', { class: 'btn btn-small', onclick: () => proxyConfigDialog(p) }),
        btn('pencil', 'Edit proxy', { class: 'btn btn-small', onclick: change }),
        btn('x', 'Disconnect', { class: 'btn btn-small btn-danger', 'aria-label': `Disconnect ${p.domain}`, onclick: off })),
    ]);
  }
  return h(
    'div',
    { class: 'tunnel-row domain-row' },
    h(
      'div',
      { class: 'tunnel' },
      h('img', { class: 'proxy-logo', src: `/brands/${PROXY_LOGOS[p.kind]}.svg`, alt: '', width: 28, height: 28 }),
      h(
        'div',
        { class: 'tunnel-main' },
        h('div', { class: 'tunnel-domain' }, p.domain),
        h('div', { class: 'tunnel-state', dataset: { tone } }, h('span', { class: 'dot' }), word, h('span', { class: 'muted' }, ` · ${PROXY_NAMES[p.kind]}`)),
      ),
      iconBtn('refresh', 'Check addresses', { class: 'btn-quiet', onclick: () => void check() }),
    ),
    ...(p.error ? [h('p', { class: 'muted small' }, p.error)] : []),
    results,
    h(
      'details',
      { class: 'alt' },
      h('summary', { 'aria-label': 'Details for ' + p.domain }, 'Details'),
      facts,
      h(
        'div',
        { class: 'row section' },
        btn('file', p.manual ? 'What to paste' : 'View configuration', { class: 'btn btn-small btn-quiet', onclick: () => proxyConfigDialog(p) }),
        btn('pencil', 'Edit proxy', { class: 'btn btn-small btn-quiet', onclick: change }),
        btn('x', `Disconnect ${p.domain}`, { class: 'btn btn-small btn-danger', onclick: off }),
      ),
    ),
  );
}

/** What the proxy gets, in its own terms, to copy. @param {Proxy} p */
async function proxyConfigDialog(p) {
  /** @type {{ format: string, text: string, file?: string }} */
  let c;
  try {
    c = await api('GET', `/v1/proxies/${encodeURIComponent(p.domain)}/config`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'bad');
    return;
  }
  dialog((close) => [
    headline([`${PROXY_NAMES[p.kind]} setup for`, p.domain]),
    p.kind === 'traefik' && c.file
      ? h('p', { class: 'lead' }, 'tubd updates ', h('code', {}, c.file), '. Mount its folder in Traefik and add ', h('code', {}, `--providers.file.directory=<that folder> --providers.file.watch=true`), '.')
      : h('p', { class: 'lead' }, p.manual ? `Update ${PROXY_NAMES[p.kind]} with this configuration whenever addresses change.` : `Routes for ${p.domain} in ${PROXY_NAMES[p.kind]}.`),
    h('p', { class: 'muted small' }, c.format),
    h('pre', { class: 'code-block' }, c.text || '(no addresses yet)'),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => navigator.clipboard.writeText(c.text).then(() => toast('Copied'), () => toast('Copy is blocked here', 'bad')) }, 'Copy'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: close }, 'Done'),
    ),
  ]);
}

/**
 * Connects a domain through a proxy, or changes one: which proxy, how it
 * reaches the tubs, and what tubd needs to talk to it.
 * @param {Proxy | undefined} was @param {() => Promise<void>} done @param {() => void} cancel
 */
function proxyForm(was, done, cancel) {
  const error = h('div');
  const field = (/** @type {string} */ label, /** @type {HTMLElement} */ input, /** @type {string} */ words = '') => h('label', { class: 'field' }, h('span', {}, label), input, words ? h('span', { class: 'hint' }, words) : null);
  const text = (/** @type {string} */ value = '', /** @type {string} */ placeholder = '', type = 'text') => /** @type {HTMLInputElement} */ (h('input', { type, value, placeholder, autocomplete: 'off', spellcheck: 'false' }));
  const domain = text(was?.domain, 'example.com');
  if (was) domain.disabled = true;
  /** @type {'direct' | 'npm' | 'caddy' | 'traefik'} */
  let kind = was?.kind ?? 'npm';
  const explanation = h('p', { id: was ? 'proxy-edit-description' : 'proxy-description', class: 'hint' });
  const kinds = h(
    'fieldset',
    { class: 'kinds', 'aria-describedby': explanation.id },
    h('legend', {}, 'Through'),
    ...(/** @type {const} */ (['npm', 'caddy', 'traefik', 'direct'])).map((k) =>
      h(
        'label',
        { class: 'kind' },
        h('input', { type: 'radio', name: 'proxy-kind', value: k, checked: k === kind, onchange: () => ((kind = k), show()) }),
        h('span', { class: 'kind-body' }, h('span', { class: 'kind-title' }, h('img', { src: `/brands/${PROXY_LOGOS[k]}.svg`, alt: '', width: 16, height: 16 }), PROXY_NAMES[k])),
      ),
    ),
  );
  /** @type {'network' | 'host'} */
  let reach = was?.reach ?? 'host';
  const reachSeg = h(
    'div',
    { class: 'seg seg-small', role: 'radiogroup', 'aria-label': 'Where the proxy runs' },
    ...(/** @type {const} */ ([['host', 'Another machine, or any'], ['network', 'In Docker on this machine']])).map(([v, l]) =>
      h('label', { class: 'seg-opt' }, h('input', { type: 'radio', name: 'proxy-reach', value: v, checked: v === reach, onchange: () => ((reach = v), show()) }), h('span', {}, l)),
    ),
  );
  const container = text(was?.container, 'nginx-proxy-manager');
  const host = text(was?.host, location.hostname);
  const email = text(was?.email, 'you@example.com', 'email');
  const url = text(was?.url, '');
  const user = text(was?.user, 'admin@example.com');
  const password = text('', was?.password ? 'unchanged' : '', 'password');
  const ssl = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: was?.ssl ?? true }));
  const server = text(was?.server, 'srv0');
  const entryPoint = text(was?.entryPoint, 'websecure');
  const certResolver = text(was?.certResolver, 'letsencrypt');
  const manual = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: was?.manual ?? false, onchange: () => show() }));
  const parts = {
    reach: h('div', { class: 'field' }, h('span', {}, 'Where it runs'), reachSeg),
    container: field('Its container', container, 'tubd puts it on the tubs\' Docker network, so it reaches each tub by name.'),
    host: field('This machine’s address', host, 'Use the name or IP the proxy can reach.'),
    email: field('Email for certificate expiry notices', email),
    url: field('', url),
    user: field('Nginx Proxy Manager account', user),
    password: field('Password', password, 'Stored on this machine.'),
    ssl: h('label', { class: 'check' }, ssl, h('span', {}, 'Ask Let\'s Encrypt for a certificate for each address')),
    server: field('Server', server, 'Leave empty for the one listening on :443.'),
    entryPoint: field('Entry point', entryPoint),
    certResolver: field('Certificate resolver', certResolver, 'As named in Traefik\'s static configuration. Empty: Traefik\'s default certificate.'),
    manual: h('label', { class: 'check' }, manual, h('span', {}, h('strong', {}, 'I\'ll set it up myself'), h('span', { class: 'muted small' }, ' tubd shows what to paste, and changes nothing in the proxy'))),
  };
  const show = () => {
    const direct = kind === 'direct';
    parts.url.classList.toggle('wide', kind === 'npm');
    const auto = !manual.checked;
    explanation.textContent = PROXY_WORDS[kind];
    parts.reach.hidden = direct;
    parts.container.hidden = direct || reach !== 'network';
    parts.host.hidden = direct || reach !== 'host';
    parts.email.hidden = !(direct || (kind === 'npm' && ssl.checked && auto));
    email.disabled = parts.email.hidden; // A hidden address must not block native form validation.
    parts.url.hidden = !(kind === 'npm' || kind === 'caddy') || !auto;
    /** @type {HTMLElement} */ (parts.url.firstChild).textContent = kind === 'npm' ? 'Nginx Proxy Manager\'s address' : 'Caddy\'s admin API';
    url.placeholder = kind === 'npm' ? 'http://192.168.1.10:81' : 'http://caddy:2019';
    parts.user.hidden = parts.password.hidden = parts.ssl.hidden = kind !== 'npm' || !auto;
    parts.server.hidden = kind !== 'caddy' || !auto;
    parts.entryPoint.hidden = parts.certResolver.hidden = kind !== 'traefik';
    parts.manual.hidden = direct;
  };
  ssl.addEventListener('change', show);
  show();
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, was ? 'Save' : 'Connect');
  const form = h(
    'form',
    {
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        submit.disabled = true;
        const v = (/** @type {HTMLInputElement} */ i) => i.value.trim() || undefined;
        const body = {
          kind,
          ...(kind !== 'direct' ? { reach } : {}),
          ...(kind !== 'direct' && reach === 'network' ? { container: v(container) } : {}),
          ...(kind !== 'direct' && reach === 'host' && v(host) ? { host: v(host) } : {}),
          ...(!parts.email.hidden && v(email) ? { email: v(email) } : {}),
          ...(!parts.url.hidden ? { url: v(url) } : {}),
          ...(kind === 'npm' && !manual.checked ? { user: v(user), ...(v(password) ? { password: password.value } : {}), ssl: ssl.checked } : {}),
          ...(kind === 'caddy' && !manual.checked && v(server) ? { server: v(server) } : {}),
          ...(kind === 'traefik' ? { entryPoint: v(entryPoint) ?? 'websecure', ...(v(certResolver) ? { certResolver: v(certResolver) } : {}) } : {}),
          ...(manual.checked && kind !== 'direct' ? { manual: true } : {}),
        };
        try {
          if (was) await api('PUT', `/v1/proxies/${encodeURIComponent(was.domain)}`, body);
          else await api('POST', '/v1/proxies', { domain: domain.value.trim().toLowerCase(), ...body });
          toast(was ? `Saved how ${was.domain} comes in` : `${domain.value.trim()} comes in through ${PROXY_NAMES[kind]}`);
          await done();
        } catch (err) {
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
        }
      },
    },
    error,
    field('Domain', domain, 'Point the domain or its wildcard (*.example.com) at the proxy.'),
    kinds, explanation,
    parts.reach, parts.container, parts.host, parts.url, parts.server,
    parts.entryPoint, parts.certResolver, parts.user, parts.password, parts.ssl, parts.email, parts.manual,
    h('div', { class: 'actions' }, submit),
  );
  form.className = 'address-fields proxy-fields';
  if(was)saveOnEdit(form,submit);
  trackDirty(form);
  return form;
}

/** Where onboarding comes back to after connecting the shebang account. */
const WEB_STEP = '#/welcome/3';
/** The owner's answer to "Do you have a domain name?" in onboarding. */
const WEB_CHOICE = 'tubs.webChoice';
/** Why the name step was sent back to, for it to show. */
const NAME_PROBLEM = 'tubs.nameProblem';

/** Sends the owner to connect their shebang account, coming back to `back`. @param {string} back */
async function connectShebangAccount(back) {
  const r = await api('POST', '/v1/services/connect', { origin: location.origin, back });
  if (r?.url) location.assign(r.url);
}

/**
 * Connects tubs.dev under the instance's name, after asking shebang
 * services whether the name is free there. `refused` hears why not.
 * @param {(message: string) => void} refused
 * @returns {Promise<boolean>} whether it connected
 */
async function connectRelay(refused) {
  /** @type {{ name: string, hostname: string, available: boolean, message?: string, reason?: string }} */
  const c = await api('GET', '/v1/tunnel/relay');
  if (!c.available) {
    if (c.reason === 'limit') throw new ApiError(409, c.message ?? 'Your account already has a free address.');
    refused(c.message ?? `${c.hostname} is not available. Choose another name.`);
    return false;
  }
  await api('PUT', '/v1/tunnel/relay');
  return true;
}

/** Back to the name step, saying why. @param {string} message */
function backToName(message) {
  sessionStorage.setItem(NAME_PROBLEM, message);
  location.hash = '#/welcome/1';
}

/**
 * Setup's tubs.dev part: the connected address, or, in the no-domain branch,
 * the offer of one, which takes a separate click to claim.
 * @param {Tunnel} t @param {() => Promise<void>} redraw @param {(x: TunnelOne) => boolean} isMain
 * @param {boolean} [offer]
 */
function relaySection(t, redraw, isMain, offer = false) {
  const r = t.relay;
  if (!r) return null;
  const one = (t.tunnels ?? []).find((x) => x.via === 'relay');
  if (!one && (!relayBeta(r) || (offer && hasOwnDomain(t)))) return null;
  if (offer) {
    const { go, slot, error } = relayClaim(t, redraw, `Use ${r.name}.${r.domain}`);
    go.classList.add('claim-address');
    return h('section', { class: 'free-address' },
      h('div', { class: 'row' }, h('img', { src: '/brands/tubsdev.svg', width: 24, height: 24, alt: '' }),
        h('strong', {}, 'Use tubs.dev')),
      h('p', {}, `Give apps addresses like notes-${r.name}.tubs.dev. Your dashboard will use ${r.name}.tubs.dev.`),
      go, slot, error);
  }
  if (!one) return null;
  const what = noteBody(
    'tubs.dev by Shebang',
    `Free addresses on tubs.dev: each tub at <tub>-${r.name}.tubs.dev. Without a domain of your own, the dashboard is at ${r.name}.tubs.dev; beside one, it can be there too if you turn that on. Visitors reach this machine through Cloudflare and Shebang\'s relay server, which passes the traffic on without keeping it; free accounts get up to 10 Mbit/s per address.`,
  );
  return h('section', { class: 'prov relay' },
    providerHead('tubsdev', 'tubs.dev', hint(h('span', { class: 'tag' }, 'Shebang service'), what)),
    tunnelRow(one, isMain(one), redraw, t));
}

/**
 * The button that claims the instance's free tubs.dev address, where its row
 * shows while it connects, and where a refusal is said.
 * @param {Tunnel} t @param {() => Promise<void>} redraw @param {string} label @param {boolean} [say] a toast when it is connected
 */
function relayClaim(t, redraw, label, say) {
  const welcome = location.hash.startsWith('#/welcome');
  const error = h('div');
  const slot = h('div', { class: 'relay-slot' });
  const go = btn('plus', label, {
    class: 'btn btn-small',
    onclick: async () => {
      error.replaceChildren();
      go.disabled = true;
      go.replaceChildren(icon('loader', 15), 'Setting up');
      slot.replaceChildren(tunnelSkeleton('tubs.dev', 'Connecting tubs.dev'));
      try {
        const ok = await connectRelay((m) => error.replaceChildren(h('div', { class: 'form-error', role: 'alert' }, m, ' ', h('button', { class: 'linkish', type: 'button', onclick: () => (welcome ? backToName(m) : t.dashboardAddress && renameDialog(t.dashboardAddress, 'tubs.dev', redraw)) }, 'Change the name'))));
        if (ok) {
          if (say) toast(`Connected ${t.relay?.name}.${t.relay?.domain}`);
          await redraw();
          return;
        }
      } catch (err) {
        error.replaceChildren(errorBox(err));
      }
      slot.replaceChildren();
      go.disabled = false;
      go.replaceChildren(icon('plus', 15), h('span', {}, label));
    },
  });
  return { go, slot, error };
}

/** @param {Tunnel} t */
function hasOwnDomain(t) {
  return !!t.tunnels?.some(x => x.via !== 'relay') || !!t.proxies?.length || !!t.sharedProxy;
}

/** @param {Tunnel} t @param {() => Promise<void>} redraw */
function noDomain(t, redraw) {
  const one = t.tunnels?.find(x => x.via === 'relay');
  if (one) return [tunnelRow(one, false, redraw, t), reachedRows(t, redraw)];
  const offer = relaySection(t, redraw, () => false, true);
  if (offer) return [offer, h('p', { class: 'hint local-hint' }, icon('home', 16), 'Continue without claiming an address to keep your apps on your local network.')];
  return [h('div', { class: 'lan-only' },
    h('div', {}, h('h2', {}, 'Local access only'),
      h('p', {}, 'Only devices on your network can reach your tubs. You can connect a domain later in Settings › Web addresses.')))];
}

/** Onboarding only. Choosing an option never publishes or removes an address. */
function webStep() {
  const el = h('div', { class: 'web-step' }, h('p', { class: 'loading' }, 'Checking'));
  // Kept between drawings, so a choice plays instead of jumping.
  const pictures = { own: picture('lighthouse'), none: picture('cabin') };
  const draw = async () => {
    /** @type {Tunnel} */
    const t = await api('GET', '/v1/tunnel');
    if (!t) return;
    const all = t.tunnels ?? [];
    const own = hasOwnDomain(t);
    const stored = localStorage.getItem(WEB_CHOICE);
    // A local preference cannot turn off an existing tunnel or proxy.
    const stillPublic = stored === 'none' && own;
    const choice = stillPublic ? 'own' : stored === 'own' || stored === 'none' ? stored : all.length && !own ? 'none' : 'own';
    if (stillPublic) localStorage.setItem(WEB_CHOICE, 'own');
    stepDone(choice === 'none' || own || !!t.relay?.connected);
    /** @param {'own' | 'none'} v @param {string} title @param {string} sub */
    const option = (v, title, sub) => {
      const pic = pictures[v], text = h('span', { class: 'web-choice-text' }, h('strong', {}, title), h('span', {}, sub));
      pic.words(text);
      pic.set(choice === v);
      return h(
        'button',
        {
          class: 'web-choice',
          type: 'button',
          'aria-pressed': String(choice === v),
          onpointerenter: () => pic.look(true),
          onpointerleave: () => pic.look(false),
          onclick: async () => {
            if (v === choice) return;
            localStorage.setItem(WEB_CHOICE, v);
            draw().catch((e) => el.replaceChildren(errorBox(e)));
          },
        },
        pic.el,
        text,
        h('span', { class: 'release-on' }, icon('check', 16)),
      );
    };
    const choices = h(
      'div',
      { class: 'web-choices', role: 'group', 'aria-label': 'How people reach your apps' },
      option('own', 'Use my domain', 'Connect a domain you own.'),
      option('none', 'I don’t have a domain', t.relay?.connected ? 'Manage your current address.' : 'Start on your local network.'),
    );
    const below = choice === 'own' ? [tunnelCard(true)] : noDomain(t, draw);
    const notice = stillPublic ? [h('p', { class: 'hint', role: 'status' }, icon('info', 16),
      'A domain is still connected. Disconnect it below before choosing this option.')] : [];
    el.replaceChildren(choices, ...notice, ...below);
  };
  draw().catch((e) => el.replaceChildren(errorBox(e)));
  return el;
}

/**
 * Where the dashboard goes when this domain stops being the main one: it
 * lives at <name>.<main domain>, so it moves to the next domain (or to
 * `to`), or off the internet when none is left. Undefined when the domain
 * does not carry the dashboard.
 * @param {Tunnel | undefined} whole @param {string} domain @param {string} [to] the domain becoming the main one
 * @returns {{ from: string, to: string | undefined } | undefined}
 */
function dashboardMove(whole, domain, to) {
  const d = whole?.dashboardAddress;
  const all = whole?.tunnels ?? [];
  if (!d?.host || all[0]?.domain !== domain) return undefined;
  const after = all.find((x) => x.domain !== domain);
  // On a domain that is switched off, the dashboard opens nowhere.
  const next = to ?? (after?.paused ? undefined : after?.domain);
  return { from: d.host, to: next ? `${d.name}.${next}` : undefined };
}

/**
 * Whether a failed request still went through: the page's own address went
 * down under it (the network failed, or Cloudflare answered for a tunnel that
 * is gone) rather than tubd refusing it.
 * @param {unknown} err
 */
const lostOnTheWay = (err) => !(err instanceof ApiError) || err.status >= 500;

/**
 * One connected domain: its state at a glance, the rest in Details.
 * @param {TunnelOne} t @param {boolean} main @param {() => Promise<void>} redraw @param {Tunnel} [whole] every domain, for where the dashboard goes
 * @param {boolean} [listed] drawn as a row of Settings' list
 */
function tunnelRow(t, main, redraw, whole, listed) {
  const healthy = carries(t);
  const tone = t.paused ? 'off' : comingUp(t) ? 'warn' : t.error ? 'warn' : healthy ? 'ok' : t.status === 'degraded' || t.status === 'inactive' ? 'warn' : 'bad';
  const off = () =>
    dialog((close) => {
      const move = dashboardMove(whole, t.domain);
      // The page came through the address that goes: it stops working, so the warning comes first.
      const here = move && location.hostname === move.from;
      const act = here ? 'Disconnect and move' : 'Disconnect';
      const error = h('div');
      const go = h(
        'button',
        {
          class: here ? 'btn btn-danger' : 'btn btn-primary',
          type: 'button',
          onclick: async () => {
            go.disabled = true;
            go.textContent = 'Disconnecting';
            try {
              await api('DELETE', `/v1/tunnel?domain=${encodeURIComponent(t.domain)}`);
              close();
              if (here) return showMoved(move.to);
              await redraw();
            } catch (err) {
              // The tunnel carrying this page goes with the domain, and the answer often with it.
              if (here && lostOnTheWay(err)) return (close(), showMoved(move.to));
              error.replaceChildren(errorBox(err));
              go.disabled = false;
              go.textContent = act;
            }
          },
        },
        act,
      );
      return [
        headline(['Disconnect', t.domain]),
        ...(here
          ? [
              h(
                'div',
                { class: 'notice notice-bad', role: 'alert' },
                icon('alert', 16),
                h(
                  'span',
                  {},
                  h('strong', {}, `You’re using ${move.from}. `),
                  move.to
                    ? `Disconnecting ${t.domain} closes this address. Sign in again at ${move.to}.`
                    : `Disconnecting ${t.domain} closes this address. Only local dashboard access remains.`,
                ),
              ),
            ]
          : []),
        h('p', { class: 'lead' }, notable('All its addresses stop working.'), ' DNS records and the tunnel are deleted. Local access and other domains still work.', ...(move && !here ? (move.to ? [` The dashboard moves from ${move.from} to `, notable(move.to), '.'] : [' Dashboard access at ', notable(move.from), ' ends.']) : []), t.via === 'login' ? ' The Cloudflare key stays in My Profile > API Tokens until you delete it.' : ''),
        error,
        h('div', { class: 'actions' }, go),
      ];
    });
  // Another domain of the owner's own can become the main one; tubs.dev is main only when it is alone.
  const current = whole?.tunnels?.[0];
  const canLead = !!current && current.domain !== t.domain && t.via !== 'relay' && !t.paused;
  const lead = () =>
    dialog((close) => {
      const move = current ? dashboardMove(whole, current.domain, t.domain) : undefined;
      const here = move && location.hostname === move.from;
      const error = h('div');
      const go = h(
        'button',
        {
          class: 'btn btn-primary',
          type: 'button',
          onclick: async () => {
            go.disabled = true;
            try {
              /** @type {Tunnel} */
              const r = await api('PUT', '/v1/tunnel/main', { domain: t.domain });
              close();
              if (here) return showMoved(r.dashboardAddress?.host ?? move.to);
              toast(`${t.domain} is the primary domain${r.dashboardAddress?.host ? `; the dashboard is at ${r.dashboardAddress.host}` : ''}`);
              await redraw();
            } catch (err) {
              if (here && lostOnTheWay(err)) return (close(), showMoved(move.to));
              error.replaceChildren(errorBox(err));
              go.disabled = false;
            }
          },
        },
        'Make primary',
      );
      return [
        headline(['Make primary', t.domain]),
        h('p', { class: 'lead' }, 'New addresses use it by default. Existing tub addresses stay.', ...(move ? [` The dashboard and GitHub webhooks move from ${move.from} to `, notable(String(move.to)), '.'] : [])),
        ...(here ? [h('div', { class: 'notice notice-bad', role: 'alert' }, icon('alert', 16), h('span', {}, h('strong', {}, `You’re using ${move.from}. `), 'This address closes. Sign in again at the new address.'))] : []),
        error,
        h('div', { class: 'actions' }, go),
      ];
    });
  const word = t.paused ? 'Off' : comingUp(t) ? 'Connecting' : t.error ? 'Could not check' : t.status === 'idle' ? 'Ready' : healthy ? 'Online' : t.status === 'degraded' ? 'Degraded' : t.status === 'inactive' ? 'Not connected' : t.status === 'suspended' ? 'Suspended' : 'Offline';
  const links = `${t.connections ?? 0} connection${t.connections === 1 ? '' : 's'}`;
  const linksNote = () =>
    noteBody(
      `${links} to Cloudflare`,
      'The connector on this machine keeps several links open to Cloudflare at once, to more than one data centre, so your addresses stay up when a link or a data centre drops. Several at once is normal. They are not visitors.',
      (t.edges ?? []).map((e, i) => [`Link ${i + 1}`, `${e.colo}${e.since ? ` · since ${ago(e.since)}` : ''}`]),
    );
  const facts = h(
    'dl',
    { class: 'kv' },
    h('dt', {}, 'Tunnel'),
    h('dd', { class: 'mono' }, t.tunnelName),
    h('dt', {}, 'Connected with'),
    h('dd', {}, t.via === 'relay' ? 'Shebang services' : t.via === 'login' ? 'Connect Cloudflare' : t.via === 'sign-in' ? 'Cloudflare sign-in' : 'API token'),
    ...(t.paused ? [] : [h('dt', {}, 'Connector'), h('dd', {}, `${t.via === 'relay' ? 'frpc' : 'cloudflared'} ${t.connector ?? 'unknown'}`)]),
  );
  if (listed) {
    const logo = t.via === 'relay' ? 'tubsdev' : 'cloudflare';
    const name = domainName(t);
    return addressRow({ domain: t.domain, name, logo, via: TUNNEL_VIA[logo], primary: main, tone, word, problem: t.error }, [
      main ? h('p', { class: 'muted small' }, 'Your dashboard and new apps use this domain by default. Existing apps keep their addresses.') : null,
      t.error || t.paused ? null : t.via === 'relay'
        ? h('p', { class: 'muted small' }, 'Connected through Shebang\'s relay. Free accounts get up to 10 Mbit/s per address.')
        : h('p', { class: 'muted small' }, 'Connected through Cloudflare with ', hint(h('span', {}, `${t.connections ?? 0} link${t.connections === 1 ? '' : 's'}`), linksNote), '.'),
      facts,
      h('div', { class: 'row' },
        canLead ? btn('star', 'Make primary', { class: 'btn btn-small', onclick: lead }) : null,
        t.paused ? null : btn('refresh', 'Check again', { class: 'btn btn-small', onclick: () => redraw().catch((e) => toast(e.message, 'bad')) }),
        btn('x', 'Disconnect', { class: 'btn btn-small btn-danger', 'aria-label': `Disconnect ${t.domain}`, onclick: off })),
    ]);
  }
  return h(
    'div',
    { class: 'tunnel-row domain-row' },
    h(
      'div',
      { class: 'tunnel' },
      disc(tone, tone === 'ok' ? 'globe' : 'alert', 'big'),
      h(
        'div',
        { class: 'tunnel-main' },
        h('div', { class: 'tunnel-domain' }, t.via === 'relay' && main ? `${t.tunnelName.replace(/^tubsdev-/, '')}.${t.domain}` : t.domain, main ? hint(h('span', { class: 'tag' }, 'Primary'), noteBody('The primary domain', 'A tub put online without a domain chosen gets its address here, and so does the dashboard. To change it, open another domain\'s Details and choose Make primary.')) : null),
        h(
          'div',
          { class: 'tunnel-state', dataset: { tone } },
          h('span', { class: 'dot' }),
          word,
          t.error || t.via === 'relay'
            ? null
            : hint(h('span', { class: 'muted' }, ` · ${links}`), linksNote),
        ),
      ),
      iconBtn('refresh', 'Check again', { class: 'btn-quiet', onclick: () => redraw().catch((e) => toast(e.message, 'bad')) }),
    ),
    ...(t.error ? [h('p', { class: 'muted small' }, t.error)] : []),
    h(
      'details',
      { class: 'alt' },
      h('summary', { 'aria-label': 'Details for ' + t.domain }, 'Details'),
      facts,
      h('div', { class: 'row section' }, canLead ? btn('star', 'Make primary', { class: 'btn btn-small', onclick: lead }) : null, btn('x', `Disconnect ${t.domain}`, { class: 'btn btn-small btn-danger', onclick: off })),
    ),
  );
}

const TELEMETRY_COPY = 'Share uptime and visitor totals that don’t identify you. Optional, with or without Shebang services.';

function telemetryDetails() {
  const d = dialog(close => [
    h('h2', {}, 'What we collect'),
    h('p', { class: 'lead' }, 'Once a minute, Tubs sends totals across apps included in analytics. Visitor counts are estimates.'),
    h('ul', { class: 'usage-fields' },
      h('li', {}, 'Hours since Tubs started and the number of participating tubs.'),
      h('li', {}, 'Live visitors and page views in the last five minutes.'),
      h('li', {}, 'Visitors, page views and requests in the last 24 hours.'),
      h('li', {}, 'A random session ID that changes when Tubs restarts.')),
    h('p', { class: 'hint' }, 'Reports exclude tub names, URLs, IP addresses, account IDs and browser IDs.'),
    h('p', { class: 'hint' }, 'Shebang services keep their own records, such as account sign-ins and relayed traffic. Section 8 of the terms lists them.'),
  ]);
  d.classList.add('telemetry-dialog');
}

/**
 * The Shebang services terms, to agree to before they turn on. `done` hears
 * true for Agree, false for Cancel, Escape or closing it.
 * `since` is for an owner who agreed before: the version they agreed to, or ''
 * when that was not recorded. They see what changed first.
 * @param {(agreed: boolean) => void} done
 * @param {boolean} [readOnly]
 * @param {string} [since]
 */
function termsDialog(done, readOnly = false, since) {
  let agreed = false;
  const changes = since === undefined ? [] : termsUpdates.filter(u => u.version > since).flatMap(u => u.changes);
  const d = dialog((close) => [
    h('h2', {}, since === undefined ? 'Shebang services terms' : 'The Shebang services terms have changed'),
    since !== undefined ? h('div', { class: 'terms-changes' },
      h('p', {}, `They were updated on ${termsDate()}. Please read them and agree again. Your services keep running while you decide.`),
      h('h3', {}, 'What changed'),
      h('ul', {}, changes.map(c => h('li', {}, c)))) :
    h('p', { class: 'terms-usage' }, 'Services keep records of sign-ins and relayed traffic, listed in section 8. Telemetry stays your choice. ',
      h('button', { type: 'button', class: 'linkish', onclick: telemetryDetails }, 'See what telemetry sends.')),
    h(
      'div',
      { class: 'terms', tabindex: '0' },
      serviceTerms.map(([t, body, lead]) =>
        h('section', {}, h('h3', {}, t), lead ? h('p', {}, lead) : null, Array.isArray(body) ? h('ul', {}, body.map((x) => h('li', {}, x))) :
          h('p', {}, body, ...(t.startsWith('5. ') ? [' Read the ', out('https://shebang.pro/privacy', {}, 'Shebang privacy policy'), '.'] : []))),
      ),
    ),
    h(
      'div',
      { class: 'actions' },
      since === undefined ? null : h('button', { class: 'btn', type: 'button', onclick: close }, 'Not now'),
      readOnly ? null : h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ((agreed = true), close()) }, 'I agree'),
    ),
    since === undefined ? null : h('p', { class: 'hint terms-decline' }, h('span', {}, 'Don’t want to agree? You can turn Shebang services off in ',
      h('a', { href: '#/settings/services', onclick: close }, 'Settings'), '.')),
  ]);
  d.classList.add('terms-dialog');
  // It opens by itself: start at the top, not on Close.
  if (since !== undefined) { d.tabIndex = -1; d.focus(); }
  d.addEventListener('close', () => done(agreed), { once: true });
}

const termsDate = () => new Date(termsVersion + 'T00:00').toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });

const TERMS_ASKED = 'tubs.terms.asked';

/**
 * Asks an owner who agreed to older terms to agree to today's. Putting it off
 * leaves a notice on the overview and in Settings, and services as they are.
 * @param {Instance['services']} services
 */
function reviewTerms(services) {
  if (document.querySelector('.terms-dialog')) return;
  termsDialog(async (ok) => {
    try { localStorage.setItem(TERMS_ASKED, termsVersion); } catch { /* asks again next time */ }
    if (!ok) return;
    try {
      await api('PUT', '/v1/services/consent', { agreed: true, terms: termsVersion });
      for (const el of document.querySelectorAll('.terms-notice')) el.remove();
      toast('You agreed to the new terms');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Your answer was not saved. Try again.', 'bad');
    }
  }, false, services?.terms ?? '');
}

/** Opens by itself once in each browser. After that the notice is there to press. @param {Instance} inst */
function askTerms(inst) {
  if (!inst.services?.outdated || !inst.onboarded || !/^(#\/?)?$|^#\/(standard|advanced|widgets|tubs|settings)/.test(location.hash)) return;
  try { if (localStorage.getItem(TERMS_ASKED) === termsVersion) return; } catch { /* ask */ }
  reviewTerms(inst.services);
}

/** @param {Instance['services']} services */
const termsNotice = (services) => h('div', { class: 'notice terms-notice' }, icon('info', 16),
  h('span', {}, h('strong', {}, 'The Shebang services terms have changed.'), ' Please read them and agree again.'),
  h('button', { class: 'btn btn-small', type: 'button', onclick: () => reviewTerms(services) }, 'Review terms'));

/**
 * Beta access is separate from the public identity and hosted Mesh services.
 * @param {Instance | null | undefined} inst @param {ShebangServicesStatus | null | undefined} st
 */
const inServicesBeta = (inst, st) => !!inst?.services?.agreed && !!st?.connected && st.access !== 'public';

/** The same, asked of tubd. @returns {Promise<boolean>} */
async function servicesBeta() {
  const [inst, st] = await Promise.all([api('GET', '/v1/instance'), api('GET', '/v1/services').catch(() => null)]);
  return inServicesBeta(inst, st);
}

/** The same, as tubs.dev's status tells it. @param {Relay | undefined} r */
const relayBeta = (r) => !!r?.agreed && !!r.account && r.beta === true;

/**
 * Shebang services are in beta. Any shebang account signs in and connects,
 * but only one in the beta gets the services themselves; the owner of a
 * public one enters the access code Braven gave them here, in Settings only,
 * and `done` hears the new status.
 * @param {(st: ShebangServicesStatus) => void} done
 */
function accessCodeForm(done) {
  const input = /** @type {HTMLInputElement} */ (
    h('input', { type: 'text', name: 'code', required: true, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters', maxLength: 64, placeholder: 'XXXX-XXXX-XXXX', 'aria-label': 'Access code' })
  );
  const error = h('div');
  const go = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Join');
  return h(
    'form',
    {
      class: 'beta-code',
      onsubmit: async (/** @type {SubmitEvent} */ e) => {
        e.preventDefault();
        error.replaceChildren();
        go.disabled = true;
        try {
          /** @type {ShebangServicesStatus} */
          const st = await api('POST', '/v1/services/access-code', { code: input.value });
          toast('You are in the Shebang services beta');
          done(st);
        } catch (err) {
          error.replaceChildren(errorBox(err));
          go.disabled = false;
          input.select();
        }
      },
    },
    h('div', { class: 'beta-row' }, input, go),
    error,
    h('p', { class: 'hint' }, icon('info', 14), 'Ask Braven for a Shebang beta code.'),
  );
}

/** @param {string} service @param {string} name @param {boolean} agreed @param {Set<string>} disabled @param {HTMLElement} status */
function hostedSwitch(service,name,agreed,disabled,status) {
    const toggle = h('input', { type:'checkbox', role:'switch', class:'switch', 'aria-label':name,
      dataset:{hosted:service}, checked: agreed && !disabled.has(service), disabled: !agreed });
    toggle.addEventListener('change', async () => {
      const enabled = toggle.checked;
      toggle.checked = !enabled;
      toggle.disabled = true;
      status.replaceChildren();
      try {
        if (!enabled && !await confirmDialog({ title: ['Turn off', name], act: 'Turn off',
          words: service === 'turn' ? 'No new TURN credentials. Existing ones work until expiry.' :
            'Local tubs lose hosted access. Private heads are unaffected.' })) return;
        await api('PUT', '/v1/services/toggle', { service, enabled });
        if (enabled) disabled.delete(service); else disabled.add(service);
        toggle.checked = enabled;
        document.querySelectorAll('input[data-hosted="'+service+'"]').forEach(other=>{
          if(other instanceof HTMLInputElement) other.checked=enabled;
        });
      } catch (e) { status.replaceChildren(errorBox(e)); }
      finally { toggle.disabled = false; }
    });
    return toggle;
}

/** Settings says what a service is for in a few words: it is agreed to already. @type {Record<string, string>} */
const SERVICE_LINES = { sbis: 'Sign-in for your apps', mesh: 'Private network', addresses: 'Free web addresses', mqtt: 'Messages for devices',
  turn: 'Video and voice calls', email: 'Mail from your apps', inbox: 'Keeps webhooks while a tub is off', ports: 'Public TCP and UDP ports' };
/** @type {Record<string, string>} */
const SERVICE_NAMES = { sbis: 'Shebang Identity (SbIS)' };

/** What the account gets of a service that has limits of its own. Approval lifts them. @param {string} service @param {boolean} approved */
function serviceLimits(service, approved) {
  const mail = 'Mail comes from a Shebang address under your app’s name, and your app sets the reply address. Daily limits count recipients over the last 24 hours.';
  const said = service === 'turn' && !approved ? noteBody('Limits', 'Contact Braven to get your Shebang account approved and remove all TURN limits.', [
    ['Sessions', '3 at once, per app'],
    ['Speed', '500 kbit/s each way, per session'],
    ['Approved', 'No limits'],
  ]) : service !== 'email' ? null : approved ? noteBody('Limits', mail, [
    ['Each day', '2,000 recipients'],
    ['Each message', 'Up to 50 recipients'],
  ]) : noteBody('Limits', mail + ' Contact Braven for approval to send more.', [
    ['Each day', '100 recipients'],
    ['Each message', 'Up to 10 recipients'],
    ['Approved', '2,000 a day, 50 per message'],
  ]);
  return said && h('div', { class: 'service-limits' }, said);
}

/**
 * What Shebang services are, and the owner's agreement to use them: a
 * switch, then Agree. While the switch is off the services are greyed out.
 * Turning it off after agreeing withdraws at once; that is refused while
 * they are in use, and the switch goes back with the reason. Once agreed,
 * the shebang account can be connected here too.
 *
 * Connected accounts have SbIS and Shebang MESH. What the beta brings shows only in
 * Settings (which provides an account footer), and only once the account is in the beta; the access
 * code that lets it in is entered there too, never in onboarding. `changed`
 * hears an agreement, an account or an access code change, for Settings to
 * show what it opens.
 * @param {{ instance?: Instance, status?: ShebangServicesStatus | null, footer?: HTMLElement, changed?: () => void }} [o]
 */
async function servicesAgreement(o = {}) {
  /** @type {Instance} */
  const inst = o.instance ?? await api('GET', '/v1/instance');
  let agreed = inst?.services?.agreed === true;
  const error = h('div');
  const settings = !!o.footer;
  const needsAccount = settings && agreed && !o.status?.connected;
  const disabled = new Set(inst.services?.disabled ?? []);
  /** @param {string} service @param {string} logo @param {string} name @param {string} what */
  function item(service, logo, name, what) {
    const status = h('div', { role: 'alert' });
    const toggle=hostedSwitch(service,name,agreed&&!needsAccount,disabled,status);
    const called = settings ? SERVICE_NAMES[service] ?? name : name;
    // In Settings the row itself opens the apps that use it, and what the account allows.
    const open = settings && agreed && !needsAccount;
    return h('div', { class: open ? 'svc-inc svc-open' : 'svc-inc' },
      h('img', { src: logo, alt: '', width: 32, height: 32 }),
      h('div', {class:'svc-copy'},
        h('strong', {}, open ? h('button', { type: 'button', class: 'svc-name', 'aria-label': `Show apps using ${called}`,
          onclick: () => relayAppDialog(service, service === 'sbis' ? 'SbIS' : name.replace(' by shebang', ''), undefined, undefined, true, serviceLimits(service, form.dataset.approved === 'true')) }, called, icon('chevron', 14)) : called),
        h('span', {}, settings ? SERVICE_LINES[service] ?? what : what), status),
      settings ? h('div', { class: 'service-usage', dataset: { for: service } }) : null,
      settings ? toggle : null);
  }
  const usage = h('input', { type: 'checkbox', role: 'switch', class: 'switch', disabled: true, 'aria-label': 'Telemetry' });
  const usageStatus = h('div', { role: 'status' });
  const telemetry = h('div', { class: 'usage-choice' },
    h('label', {}, h('strong', {}, 'Telemetry'), usage),
    h('span', { class: 'hint', id: 'usage-details' }, settings ? 'Share uptime and visitor totals that don’t identify you, even with Shebang services off.' : TELEMETRY_COPY, ' ', h('button', { class: 'linkish', type: 'button', onclick: telemetryDetails }, 'See what we collect.')),
    usageStatus);
  if (settings) telemetry.classList.add('minor');
  usage.setAttribute('aria-describedby', 'usage-details');
  /** @param {boolean} [enabled] */
  const preference = async (enabled) => {
    usage.disabled = true;
    usageStatus.replaceChildren();
    try {
      const result = enabled === undefined ? await api('GET', '/v1/telemetry') : await api('PUT', '/v1/telemetry', { enabled });
      usage.checked = result.enabled === true;
      if (usage.checked && result.blocked) usageStatus.textContent = 'Reporting is disabled on this server.';
      usage.disabled = false;
    } catch (err) {
      if (enabled !== undefined) {
        usage.checked = !enabled;
        usage.disabled = false;
        usageStatus.replaceChildren(errorBox(err));
      } else {
        usageStatus.replaceChildren('Could not load your preference. ', btn('refresh', 'Retry', { class: 'btn btn-small', onclick: () => preference() }));
      }
    }
  };
  usage.addEventListener('change', () => preference(usage.checked));
  const sw = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: agreed, 'aria-label': 'Use Shebang services' }));
  const state = h('span', { class: 'tag' });
  const account = h('div', { class: 'svc-account' });
  const sbis = item('sbis', '/brands/sbis.svg', 'Shebang Identity Service (SbIS)', 'SSO, with email, Google, GitHub or Apple. With no setup required.');
  const mesh = item('mesh', '/brands/mesh.svg', 'Shebang MESH',
    'Connect tubs and devices on a private network. Direct traffic is uncapped. Relayed traffic shares your account’s bandwidth.');
  const list = h('div', { class: 'svc-incs' }, sbis, mesh);
  /** What the access code opens, for Settings once the account is in the beta. */
  const betaItems = () => [
    item('addresses', '/brands/tubsdev.svg', 'tubs.dev addresses', 'Free web addresses for your tubs when you have no domain of your own.'),
    item('mqtt', '/brands/mqtt.svg', 'MQTT by shebang', 'For IoT applications.'),
    item('turn', '/brands/webrtc.svg', 'TURN by shebang', 'WebRTC relay service for video streaming and calls, voice calls.'),
    item('email', '/brands/email.svg', 'Email by shebang', 'Send email from your tubs, such as sign-in links, receipts and alerts.'),
    item('inbox', '/brands/inbox.svg', 'Webhook inbox', 'A public address for webhooks that keeps them while a tub is offline and hands them over when it is back.'),
    item('ports', '/brands/portrelay.svg', 'Port relay', 'Forward TCP and UDP ports through a tubs.dev address.'),
  ];
  const info = h('p', { class: 'hint' }, icon('info', 14), 'Signing in to this dashboard with your shebang account is not a Shebang service. It works either way.');
  const beta = minorRow('Beta services', 'Ask Braven for a Shebang beta code.', btn('key', 'Enter beta code', { class: 'btn btn-small beta-open', onclick: () =>
    setupDialog('Join the beta', close => accessCodeForm(() => { close(); if (o.changed) o.changed(); else void drawAccount(); })) }));
  beta.hidden = true;
  let profile = o.status;
  const drawAccount = async () => {
    const welcome = location.hash.startsWith('#/welcome');
    if (welcome && !agreed) stepDone(false);
    if (!agreed) {
      profile = undefined;
      beta.hidden = true;
      list.replaceChildren(...(settings?[]:[sbis,mesh]));
      return void account.replaceChildren();
    }
    /** @type {ShebangServicesStatus} */
    const st = profile !== undefined ? profile : await api('GET', '/v1/services?profile=true').catch(() => null);
    profile = undefined;
    beta.hidden = !settings || !st?.connected || st.access !== 'public';
    if (!st) return void account.replaceChildren(h('div',{class:'row'},
      'Could not check your Shebang account.', btn('refresh','Retry',{onclick:()=>o.changed ? o.changed() : void drawAccount()})));
    if (welcome) stepDone(st.connected);
    list.replaceChildren(sbis, mesh, ...(settings && inServicesBeta({ ...inst, services: { agreed } }, st) ? betaItems() : []));
    const disconnect = btn('x', 'Disconnect', {
      class: 'btn btn-small btn-quiet btn-danger',
      onclick: () =>
        dialog((close) => {
          const err = h('div');
          const go = h(
            'button',
            {
              class: 'btn btn-danger',
              type: 'button',
              onclick: async () => {
                go.disabled = true;
                try {
                  await api('DELETE', '/v1/services');
                  close();
                  toast('Services account disconnected');
                  if (o.changed) o.changed();
                  else await drawAccount();
                } catch (e) {
                  err.replaceChildren(errorBox(e));
                  go.disabled = false;
                }
              },
            },
            'Disconnect',
          );
          return [
            h('h2', {}, 'Disconnect services account?'),
            h('p', { class: 'lead' }, 'Apps may lose Shebang services access. Dashboard sign-in stays unchanged.'),
            err,
            h('div', { class: 'actions' }, go),
          ];
        }),
    });
    const portrait = accountPortrait(st.avatar ?? (st.sameAccount ? signedOwner.shebangAvatar : undefined), st.sameAccount);
    const connect = btn('user', settings ? 'Connect your Shebang account' : 'Connect your shebang account', { class: settings ? 'btn btn-primary' : 'btn btn-small', onclick: () => connectShebangAccount(settings ? '#/settings/services' : '#/welcome/2').catch((e) => error.replaceChildren(errorBox(e))) });
    const label = (st.sameAccount ? shebangLabel(signedOwner) : undefined) ?? st.email;
    account.replaceChildren(
      st.connected && settings
        ? identityCard(portrait, label ?? 'Shebang account', 'Services account, can differ from your sign-in', disconnect)
        : st.connected
        ? h('div', { class: 'row' }, h('span', { class: 'svc-connected' }, portrait, 'Connected as ', h('strong', {}, label ?? 'your shebang account')), disconnect)
        : settings
        ? identityCard(shebangMark(26), 'No services account connected', 'Services account, can differ from your sign-in', connect)
        : h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Please read the Terms of Service (ToS) carefully.'), connect),
    );
  };
  const draw = () => {
    form.classList.toggle('off', !sw.checked);
    const identitySwitch = sbis.querySelector('input');
    if (identitySwitch) {
      identitySwitch.disabled = !agreed || needsAccount;
      identitySwitch.checked = agreed && !needsAccount && !disabled.has('sbis');
    }
    state.textContent = agreed ? 'Agreed' : sw.checked ? 'Not agreed yet' : 'Off';
    state.className = agreed ? 'tag tag-ok' : 'tag';
    drawAccount().catch(() => undefined);
  };
  const reviewConnect = () => error.replaceChildren(identityCard(null, 'Shebang Connect is on',
    'Disconnect this machine from Fleet before turning off services.',
    h('a', { class: 'btn btn-small review-connect', href: '#/fleet/connect' }, 'Review Connect')));
  /** @param {boolean} on */
  const save = async (on) => {
    error.replaceChildren();
    sw.disabled = true;
    try {
      // Check again on the way out. The owner may have just disconnected
      // from another tab. The server repeats this guard for all callers.
      if (!on && inst?.connectAvailable && (await api('GET', '/v1/instance'))?.directoryId) {
        sw.checked = true;
        sw.disabled = false;
        return reviewConnect();
      }
      await api('PUT', '/v1/services/consent', { agreed: on, ...(on ? { terms: termsVersion } : {}) });
      agreed = on;
      if (!on) form.querySelector('.terms-notice')?.remove();
      if (!on || (settings && !o.status?.connected)) o.changed?.();
    } catch (err) {
      error.replaceChildren(errorBox(err));
      if (!on && err instanceof ApiError && err.status === 409 && err.message.includes('Disconnect from Fleet'))
        reviewConnect();
      sw.checked = agreed;
    }
    sw.disabled = false;
    draw();
  };
  /** Once agreed, straight on to connecting the shebang account, unless it already is. */
  const connectAfter = async () => {
    if (!agreed) return;
    try {
      /** @type {ShebangServicesStatus} */
      const st = await api('GET', '/v1/services');
      if (!st?.connected) await connectShebangAccount(location.hash.startsWith('#/welcome') ? '#/welcome/2' : '#/settings/services');
      else o.changed?.();
    } catch (err) {
      error.replaceChildren(errorBox(err));
    }
  };
  sw.addEventListener('change', () => {
    // Off withdraws at once; on asks for the terms first, and goes back off without them.
    if (!sw.checked && agreed) return void save(false);
    error.replaceChildren();
    draw();
    if (sw.checked && !agreed) {
      termsDialog((ok) => {
        if (ok) return void save(true).then(connectAfter);
        sw.checked = false;
        draw();
      });
    }
  });
  const form = h(
    'form',
    { class: 'svc-agree', onsubmit: (/** @type {SubmitEvent} */ e) => e.preventDefault() },
    h('label', { class: 'svc-switch' }, h('img', { src: '/brands/shebang.svg', alt: '', width: 22, height: 22 }), h('strong', {}, settings ? 'Use Shebang services' : 'Shebang services'), state, sw),
    inst.services?.outdated ? termsNotice(inst.services) : null,
    error,
    list,
    settings ? beta : account,
    telemetry,
    settings ? null : info,
  );
  o.footer?.append(account);
  void preference();
  draw();
  return form;
}

/** Settings and onboarding: which sign-in options tubs may use. @param {boolean} [open] */
function providersCard(open) {
  const s = fold('shield', 'Sign-in for your apps', open);
  s.body.append(h('p', { class: 'loading' }, 'Loading'));
  const draw = async () => {
    /** @type {Providers} */
    const st = await api('GET', '/v1/auth-providers');
    if (!st) return;
    const on = st.providers.filter((p) => p.enabled).map((p) => SIGNIN[p.id].name);
    s.status(on.length ? on.join(', ') : 'None', on.length ? 'ok' : 'off');
    stepDone(on.length > 0);
    s.body.replaceChildren(h('section', { class: 'signins' }, open ? null : h('h2', {}, 'Sign-in options'), signinList(st, draw)));
  };
  draw().catch((err) => {
    s.status('Could not load', 'bad');
    s.body.replaceChildren(errorBox(err));
  });
  return s.el;
}

/** Each sign-in option: its name, the line under it, and how people can sign in with it. */
const SIGNIN = {
  sherlock: { name: 'shebang account', line: 'Free, no setup needed', methods: 'Email, Google, GitHub or Apple' },
  clerk: { name: 'Clerk', line: 'Separate or shared user accounts', methods: 'Email, Google, GitHub, Apple, Discord and more' },
  custom: { name: 'Custom', line: 'Built into each app', methods: 'Use any sign-in method. Everything stays on this machine.' },
};

/**
 * The sign-in options in one list: a switch each, the rest under the row.
 * Switches and the default save at once; only Clerk's options have a Save.
 * @param {Providers} st @param {() => Promise<void>} redraw
 */
function signinList(st, redraw) {
  const on = st.providers.filter((p) => p.enabled).map((p) => p.id);
  let busy = false;
  /**
   * Saves a change and draws the list again, with the keyboard back on `focus` in the row it left.
   * @param {Provider['id']} id @param {object} change @param {string} focus
   */
  const save = async (id, change, focus) => {
    await api('PUT', '/v1/auth-providers', change);
    const row = () => document.querySelector(`.signin-row[data-provider=${id}]`);
    const here = document.activeElement === document.body || !!row()?.contains(document.activeElement);
    await redraw();
    const next = row()?.querySelector(focus);
    if (here && next instanceof HTMLElement) next.focus({ preventScroll: true });
  };

  /** @param {Provider} p */
  const row = (p) => {
    const { name, line, methods } = SIGNIN[p.id];
    const usedBy = st.usedBy[p.id] ?? [];
    const apps = new Intl.ListFormat('en').format(usedBy);
    const note = h('p', { class: 'signin-note', role: 'alert' });
    /** Runs a save from this row; a refusal is said under it. @param {() => Promise<void>} run @param {() => void} [undo] */
    const attempt = async (run, undo) => {
      if (busy) return undo?.();
      busy = true;
      note.replaceChildren();
      try {
        await run();
      } catch (err) {
        undo?.();
        note.textContent = err instanceof Error ? err.message : String(err);
      }
      busy = false;
    };
    const flip = h('input', {
      type: 'checkbox', class: 'switch', checked: p.enabled, disabled: !!p.blocked, 'aria-label': `${name} on`,
      onchange: () => attempt(async () => {
        if (!flip.checked) {
          if (usedBy.length) throw new Error(`Switch ${apps} to another sign-in option first.`);
          if (on.length === 1) throw new Error('Keep at least one sign-in option on.');
          if (p.shared && !await confirmDialog({ title: 'Turn off Clerk?', words: 'This deletes your saved keys from this machine.', act: 'Turn off', danger: true })) {
            flip.checked = true;
            return;
          }
        }
        await save(p.id, { enabled: flip.checked ? [...on, p.id] : on.filter((x) => x !== p.id) }, '.switch');
      }, () => { flip.checked = p.enabled; }),
    });
    const head = [
      h('img', { class: 'signin-logo', src: `/brands/${p.id}.svg`, alt: '', width: 26, height: 26 }),
      h('span', { class: 'signin-text' },
        h('span', { class: 'address-name' }, h('strong', {}, name), on.length > 1 && st.default === p.id ? h('span', { class: 'tag tag-primary' }, 'Default') : null),
        h('span', { class: 'signin-line' }, p.blocked
          ? ['First, agree to the ', h('a', { href: location.hash.startsWith('#/welcome') ? '#/welcome/2' : '#/settings/services' }, 'Shebang services terms'), '.']
          : line)),
    ];
    const opened = !!document.querySelector(`.signin-row[data-provider=${p.id}] > details[open]`);
    return h('div', { class: 'signin-row', dataset: { provider: p.id, on: String(p.enabled) } },
      p.blocked
        ? h('div', { class: 'signin-head' }, head)
        : h('details', { open: opened },
            h('summary', { class: 'signin-head' }, head, icon('chevron', 17)),
            h('div', { class: 'address-more' },
              h('div', {}, h('p', {}, methods), usedBy.length ? h('p', { class: 'muted' }, `Used by ${apps}`) : null),
              p.enabled && st.default !== p.id
                ? h('div', {}, h('button', { type: 'button', class: 'btn btn-small', onclick: () => attempt(() => save(p.id, { default: p.id }, 'summary')) }, 'Set as default'))
                : null,
              p.id === 'clerk' && p.enabled ? clerkOptions(p, (change) => save('clerk', change, 'summary')) : null)),
      flip,
      note);
  };
  return h('div', { class: 'signin-list' }, st.providers.map(row));
}

/**
 * Clerk: a new app for each tub, or the owner's own app and its keys. Onboarding's Next saves it too.
 * @param {Provider} p @param {(change: object) => Promise<void>} save
 */
function clerkOptions(p, save) {
  // Keys being typed stay when another row's change draws the list again.
  const typing = document.querySelector('.clerk-options[data-dirty]');
  if (typing) return typing;
  const own = !!p.shared;
  const saved = 'Saved. Leave blank to keep it.';
  const pk = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: own ? saved : 'pk_test_... or pk_live_...' });
  const sk = h('input', { type: 'password', autocomplete: 'off', placeholder: own ? saved : 'sk_test_... or sk_live_...' });
  const perTub = h('input', { type: 'radio', name: 'clerk-mode', checked: !own });
  const shared = h('input', { type: 'radio', name: 'clerk-mode', checked: own });
  const keys = h('div', { class: 'clerk-keys', hidden: !own },
    h('label', { class: 'field' }, h('span', {}, 'Publishable key'), pk),
    h('label', { class: 'field' }, h('span', {}, 'Secret key'), sk),
    h('p', { class: 'hint' }, h('a', { href: 'https://dashboard.clerk.com', target: '_blank', rel: 'noopener noreferrer' }, 'dashboard.clerk.com'),
      ' → API keys. All tubs share this Clerk app’s users. A live Clerk app only works on subdomains of its own domain.'));
  const error = h('div');
  const submit = h('button', { class: 'btn btn-primary btn-small', type: 'submit' }, 'Save');
  const form = h('form', {
    class: 'clerk-options',
    onchange: () => { keys.hidden = !shared.checked; },
    onsubmit: async (/** @type {SubmitEvent} */ e) => {
      e.preventDefault();
      if (submit.disabled) return;
      error.replaceChildren();
      submit.disabled = true;
      submit.textContent = 'Checking';
      const saving = (async () => {
        try {
          form.removeAttribute('data-dirty');
          await save({ clerk: { shared: shared.checked, publishableKey: pk.value, secretKey: sk.value } });
          return true;
        } catch (err) {
          form.setAttribute('data-dirty', '');
          error.replaceChildren(errorBox(err));
          submit.disabled = false;
          submit.textContent = 'Save';
          return false;
        }
      })();
      saves.set(form, saving);
      await saving;
    },
  },
  h('label', { class: 'check' }, perTub, h('span', {}, 'A new Clerk app for each tub', h('small', {}, 'No setup needed. You can claim it later from the tub’s page.'))),
  h('label', { class: 'check' }, shared, h('span', {}, 'Share one of your Clerk apps across all tubs', own && p.detail ? h('small', {}, p.detail) : null)),
  keys, error, h('div', { class: 'actions provider-save' }, submit));
  trackDirty(form);
  saveOnEdit(form, submit);
  return form;
}

/** A form's save in flight, settling true if it worked. @type {WeakMap<HTMLFormElement, Promise<boolean>>} */
const saves = new WeakMap();

/** Marks a form data-dirty once someone changes it; it is redrawn after saving. @param {HTMLFormElement} form */
function trackDirty(form) {
  const mark = () => form.setAttribute('data-dirty', '');
  form.addEventListener('dirty', mark);
  form.addEventListener('input', mark);
  form.addEventListener('change', mark);
}

// ---- Onboarding -------------------------------------------------------------

/** What the step on screen last said about itself, for before its Next button exists. @type {boolean | null} */
let wizardDone = null;

/**
 * Onboarding: whether the step on screen is done. Until it is, Next reads a
 * grey Skip. Cards shared with Settings call this; it does nothing there.
 * @param {boolean} done
 */
function stepDone(done) {
  wizardDone = done;
  const b = document.querySelector('.wizard-nav .wizard-next');
  if (!b) return;
  b.replaceChildren(done ? 'Next' : 'Skip', icon('back', 17));
  b.className = `btn wizard-next ${done ? 'btn-primary' : 'btn-skip'}`;
}

/**
 * A closed strip is one button. Its preview is inert so Tab skips the faded
 * choices and a tap anywhere on them opens the strip without changing the pick.
 * @param {string} label @param {HTMLElement} list @param {HTMLElement} action
 */
function choiceRow(label, list, action) {
  const noun = label.toLowerCase() + 's';
  list.id = 'personal-' + noun;
  const toggle = iconBtn('chevron', 'Show ' + noun, { class: 'choice-toggle btn-quiet', 'aria-controls': list.id, 'aria-expanded': 'false' });
  list.inert = true;
  const strip = h('div', { class: 'choice-strip' }, list, toggle);
  toggle.addEventListener('click', e => {
    const opening = list.inert;
    list.inert = !opening;
    toggle.setAttribute('aria-expanded', String(opening));
    const text = (opening ? 'Hide ' : 'Show ') + noun;
    toggle.setAttribute('aria-label', text);
    toggle.dataset.tip = text;
    list.scrollLeft = 0;
    if (opening) {
      const pick = list.querySelector('button[aria-pressed=true]') ?? list.querySelector('button:not([hidden])');
      pick?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (!e.detail && pick instanceof HTMLButtonElement) pick.focus();
    }
  });
  list.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      toggle.click();
      toggle.focus();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const picks = [...list.querySelectorAll('button')].filter(b => !b.hidden);
      const at = picks.findIndex(b => b === e.target);
      picks[at + (e.key === 'ArrowLeft' ? -1 : 1)]?.focus();
      e.preventDefault();
    }
  });
  return h('div', { class: 'choice-row' }, h('span', {}, label), strip, action);
}

/**
 * Keep the icon local until Next, just like the name. An untouched, previously
 * named instance keeps its original mark, including an uploaded image.
 * @param {Instance} inst
 */
function welcomeIcon(inst) {
  const original = inst.profile ?? {};
  /** @type {IconLook} */
  let look = original;
  /** @type {File | undefined} */
  let file;
  const choices = ['house', 'sailboat', 'rocket', 'cloud', 'bot', 'server', 'sun'];
  const preview = h('span', { class: 'personal-mark' });
  const icons = h('div', { class: 'personal-icons', role: 'group', 'aria-label': 'Icon' });
  const colors = h('div', { class: 'swatches', role: 'group', 'aria-label': 'Color' });
  const custom = h('input', { type: 'color', 'aria-label': 'Custom color', title: 'Custom color' });
  const palette = h('label', { class: 'personal-custom' }, icon('palette', 19), custom);
  const colorRow = choiceRow('Color', colors, palette);
  const customChip = h('span', { class: 'swatch custom-chip', 'aria-hidden': 'true' });
  const upload = h('button', { type: 'button', class: 'icon-pick uploaded', 'aria-label': 'Uploaded image', onclick: () => browse() });
  const draw = () => {
    preview.replaceChildren(dashboardMark(look));
    tabIcon(look);
    icons.style.setProperty('--c', look.color ?? 'var(--ink)');
    // Keep a library selection visible alongside the quick picks.
    const extra = look.icon && !choices.includes(look.icon) ? look.icon : choices[choices.length - 1];
    if (icons.lastElementChild?.getAttribute('value') !== extra) icons.lastElementChild?.replaceWith(quickPick(extra));
    upload.hidden = !look.iconUrl;
    if (look.iconUrl) upload.replaceChildren(h('img', { src: look.iconUrl, alt: '' }));
    for (const b of icons.querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(look.iconUrl ? b === upload : b !== upload && b.value === (look.icon ?? '')));
    }
    colorRow.hidden = !look.icon;
    custom.value = look.color ?? '#f2f0ee';
    customChip.hidden = ICON_COLORS.includes(custom.value);
    customChip.style.setProperty('--c', custom.value);
    palette.style.setProperty('--c', customChip.hidden ? 'transparent' : custom.value);
    for (const b of colors.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.value === custom.value));
  };
  /** @param {IconLook} next @param {File} [image] */
  const choose = (next, image) => {
    look = next;
    file = image;
    draw();
    for (const list of [icons, colors]) {
      if (!list.inert) list.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };
  const browse = () => iconDialog({ ...look, name: inst.name ?? '' }, undefined, true, choose);
  /** @param {string} name */
  const quickPick = name => h('button', { type: 'button', class: 'icon-pick', value: name, 'aria-label': name, title: name,
    onclick: () => choose({ icon: name, color: look.color ?? '#4d9de0' }) }, libraryIcon(name));
  icons.append(upload, h('button', { type: 'button', class: 'icon-pick', 'aria-label': 'Sailor hat', title: 'Sailor hat', onclick: () => choose({}) },
    h('img', { src: '/brands/instance-hat.svg', alt: '', width: 30 })), ...choices.map(quickPick));
  const more = iconBtn('search', 'Browse icons', { class: 'personal-browse', onclick: browse });
  colors.append(customChip, ...ICON_COLORS.map(color => h('button', {
    type: 'button', class: 'swatch', value: color, title: color, 'aria-label': 'Color ' + color,
    style: '--c: ' + color, onclick: () => choose({ ...look, color }),
  })));
  custom.addEventListener('input', () => choose({ ...look, color: custom.value }));
  draw();
  return {
    preview,
    /** @param {string[]} library */
    shuffle(library) {
      /** @param {string[]} values @param {string | undefined} current */
      const different = (values, current) => {
        const options = values.filter(value => value !== current);
        return options[Math.floor(Math.random() * options.length)];
      };
      choose({ icon: different(library.length > 1 ? library : choices, look.icon), color: different(ICON_COLORS, look.color) });
    },
    el: h('div', { class: 'personal-options' },
      choiceRow('Icon', icons, more), colorRow),
    /** @param {string} name */
    save: async name => {
      const path = '/v1/instance/icon';
      if (file) await api('PUT', path, file);
      else if (look.icon && (look.icon !== original.icon || look.color !== original.color)) await api('PUT', path, look);
      else if (!look.icon && !look.iconUrl && inst.profile) await api('DELETE', path);
      updateHomeMark({ ...inst, name, profile: look });
    },
  };
}

const WELCOME_STEPS = ['Personalize', 'Services', 'Web addresses', 'App sign-in', 'GitHub', 'House rules', 'Agents'];
const WELCOME_ICONS = ['palette', 'shebang', 'globe', 'shield', 'github', 'list', 'bot'];
/** Steps shown with a brand's logo rather than a line icon. @type {Record<string, string>} */
const WELCOME_LOGOS = { shebang: '/brands/shebang.svg', github: '/brands/github.svg' };

/**
 * Onboarding lists that fold into a stack, so a step is not a wall of options.
 * list: the container; items: its options, in order; hide: what else under the
 * list's parent waits for it to open.
 * @type {{ list: string, items: string, peek: number, noun: string, hide?: string }[]}
 */
const WIZARD_STACKS = [
  { list: '.rules-card.stacked .rules', items: ':scope > .rule', peek: 4, noun: 'rules', hide: ':scope > .rules-own, :scope > .rule-add' },
];
/** @type {MutationObserver | undefined} */
let stackWatch;

/**
 * Folds each busy list in a wizard step: the first option clear, each one under
 * it a short preview, the rest hidden. A single button covers the previews. Steps redraw their parts as data arrives, so this watches
 * the step and folds whatever it draws.
 * @param {HTMLElement} root
 */
function foldWizardStacks(root) {
  stackWatch?.disconnect();
  /** Which stacks the owner opened on this step, kept through redraws. */
  const opened = new Set();
  /** @type {WeakMap<Element, HTMLButtonElement>} */
  const toggles = new WeakMap();
  const apply = () => {
    WIZARD_STACKS.forEach((cfg, key) => {
      for (const list of root.querySelectorAll(cfg.list)) {
        const items = /** @type {HTMLElement[]} */ ([...list.querySelectorAll(cfg.items)]);
        if (items.length < 3) continue;
        const open = opened.has(key);
        list.classList.add('fold-stack');
        list.classList.toggle('folded', !open);
        items.forEach((el, i) => {
          const faded = !open && i > 0;
          el.classList.add('stack-item');
          el.classList.toggle('faded', faded);
          el.classList.toggle('beyond', !open && i >= cfg.peek);
          el.style.setProperty('--depth', String(open ? 0 : Math.min(i, cfg.peek)));
          el.inert = faded;
        });
        const parent = list.parentElement;
        if (cfg.hide && parent) for (const el of parent.querySelectorAll(cfg.hide)) el.classList.toggle('stack-hidden', !open);
        let toggle = toggles.get(list);
        if (!toggle) {
          toggle = /** @type {HTMLButtonElement} */ (h('button', { class: 'btn btn-quiet btn-small stack-toggle', type: 'button', onclick: (/** @type {MouseEvent} */ e) => {
            const first = list.querySelector('.faded');
            if (opened.has(key)) opened.delete(key); else opened.add(key);
            apply();
            if (!e.detail) {
              const next = first?.querySelector('input:not(:disabled),button:not(:disabled),summary,a[href]');
              if (next instanceof HTMLElement) next.focus();
            }
          } }));
          toggles.set(list, toggle);
        }
        if (toggle.parentElement !== list) list.append(toggle);
        toggle.hidden = getComputedStyle(list).display === 'none';
        const more = items.length - 1;
        toggle.setAttribute('aria-expanded', String(open));
        const label = open ? 'Show fewer' : `Show ${more} more`;
        toggle.setAttribute('aria-label', label + ' ' + cfg.noun);
        if (toggle.textContent !== label) toggle.replaceChildren(h('span', {}, label), icon('chevron', 16));
      }
    });
  };
  let queued = false;
  stackWatch = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      apply();
      stackWatch?.takeRecords(); // what apply itself changed
    });
  });
  // Attributes too: choosing an option (aria-pressed) or showing a list changes what folds.
  stackWatch.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-pressed'] });
  apply();
}

/** @param {number} step 1-7 */
async function showWelcome(step) {
  step = Math.min(Math.max(step, 1), WELCOME_STEPS.length);
  // A form someone typed into but didn't submit would be lost by moving on.
  /** Saves what can save itself (the sign-in choices); says so for anything else left half done. */
  const unsaved = async () => {
    const form = /** @type {HTMLFormElement | null} */ (document.querySelector('main form[data-dirty]'));
    if (!form) return false;
    if (form.querySelector('.provider-save')) {
      form.requestSubmit();
      const ok = await (saves.get(form) ?? Promise.resolve(false));
      return !ok;
    }
    toast('Finish connecting, or clear the form first', 'bad');
    return true;
  };
  /** What a step does before moving on (the name step saves the name); false stays. @type {(() => Promise<boolean>) | undefined} */
  let leaving;
  const open = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => finish() });
  const openLabel = () => { open.textContent = remote?.on() ? 'Approve with Shebang' : 'Open dashboard'; };
  /** On the first step of a new setup: remote control, on until switched off. @type {ReturnType<typeof remoteChoice> | undefined} */
  let remote;
  /** Asks for the approval remote control needs, after `then`. False when there is nothing to ask.
   * @param {'#/' | '#/welcome/2'} back @param {() => Promise<unknown>} [then] */
  const approved = async (back, then) => {
    if (!remote?.on()) return false;
    const url = await remote.approval(back);
    await then?.();
    location.assign(url);
    return true;
  };
  const go = async (/** @type {number} */ n) => {
    if (n > step && leaving && !(await leaving())) return;
    if (step === 1 && n > 1) {
      try { if (await approved('#/welcome/2')) return; }
      catch (err) { remote?.off(); return void toast(err instanceof Error ? err.message : String(err), 'bad'); }
    }
    if (n < step || !(await unsaved())) location.hash = `#/welcome/${n}`;
  };
  const finish = async () => {
    if ((step === 1 && leaving && !await leaving()) || await unsaved()) return;
    const done = () => api('POST', '/v1/onboarding');
    try {
      if (await approved('#/', done)) return;
      await done();
      location.hash = '#/';
    } catch (err) {
      remote?.off();
      toast(err instanceof Error ? err.message : String(err), 'bad');
    }
  };
  const steps = h(
    'ol',
    { class: 'steps', 'aria-label': 'Setup steps' },
    WELCOME_STEPS.map((label, i) => {
      const past = i + 1 < step;
      const current = i + 1 === step;
      const mark = WELCOME_ICONS[i];
      const symbol = past ? icon('check', 16) : WELCOME_LOGOS[mark]
        ? h('img', { src: WELCOME_LOGOS[mark], alt: '', width: 17, height: 17 })
        : icon(mark, 17);
      return h('li', { class: current ? 'on' : past ? 'done' : '', 'aria-current': current ? 'step' : null, 'aria-label': label },
        h('span', { class: 'step-symbol' }, symbol),
        past ? h('button', { type: 'button', onclick: () => go(i + 1) }, label) : h('span', {}, label));
    }),
  );
  const rail = setupRail(steps);
  wizardDone = null;
  /** @type {Node} */
  let body;
  if (step === 1) {
    /** @type {[Instance, Tunnel]} */
    const [inst, t] = await Promise.all([api('GET', '/v1/instance'), api('GET', '/v1/tunnel')]);
    const domain = t?.tunnels?.[0]?.domain;
    const identity = welcomeIcon(inst);
    const field = nameInput(inst?.name ?? 'tub', domain, t?.relay, identity);
    // Only a new setup starts with remote control on. An existing machine is never switched on without a press.
    /** @type {FleetConnection | undefined} */
    const link = inst?.connectAvailable && !inst.onboarded ? await api('GET', '/v1/connect').catch(() => undefined) : undefined;
    if (link && !link.connected && !link.retiring) remote = remoteChoice(link, () => openLabel());
    const error = h('div');
    // Sent back here because the name is taken (or not allowed) on tubs.dev.
    const problem = sessionStorage.getItem(NAME_PROBLEM);
    sessionStorage.removeItem(NAME_PROBLEM);
    if (problem) {
      error.replaceChildren(h('div', { class: 'form-error', role: 'alert' }, problem));
      queueMicrotask(() => field.input.select());
    }
    leaving = async () => {
      error.replaceChildren();
      if (!field.input.reportValidity()) return false;
      try {
        const name = field.value();
        if (name !== inst.name || !inst.named || problem) {
          await api('PUT', '/v1/instance', { name });
        }
        await identity.save(name);
        return true;
      } catch (err) {
        error.replaceChildren(errorBox(err));
        field.input.focus();
        return false;
      }
    };
    body = h(
      'div',
      { class: 'wizard' },
      h('h1', {}, 'Personalize'),
      h('p', { class: 'lead' }, 'Give your instance a name and an icon you’ll recognize.'),
      h('form', { class: 'name-card', onsubmit: (/** @type {SubmitEvent} */ e) => (e.preventDefault(), finish()) }, error, field.el, identity.el, remote?.el),
    );
  } else if (step === 2) {
    body = h('div', { class: 'wizard' }, h('h1', {}, 'Shebang services'), h('p', { class: 'lead' }, 'Add shared sign-in and private networking to your apps. You can also run Tubs without these services.'), await servicesAgreement());
  } else if (step === 3) {
    body = h('div', { class: 'wizard' }, h('h1', {}, 'Web addresses'), h('p', { class: 'lead' }, 'Choose how people will reach your apps.'), webStep());
  } else if (step === 4) {
    body = h('div', { class: 'wizard' }, h('h1', {}, 'Sign-in for your apps'), h('p', { class: 'lead' }, 'Choose the sign-in options your apps can use and set a default.'), providersCard(true));
  } else if (step === 5) {
    body = h(
      'div',
      { class: 'wizard' },
      h('h1', {}, 'GitHub'),
      h('p', { class: 'lead' }, 'Connect a repository to deploy updates automatically when you push to its main branch.'),
      githubStep(),
    );
  } else if (step === 6) {
    // The rules as they start are a fine answer: moving on keeps them as chosen.
    leaving = async () => {
      try {
        /** @type {{ on: string[], own: string[], chosen: boolean }} */
        const r = await api('GET', '/v1/rules');
        if (!r.chosen) await api('PUT', '/v1/rules', { on: r.on, own: r.own });
        return true;
      } catch {
        return false;
      }
    };
    body = h('div', { class: 'wizard' }, h('h1', {}, 'House rules'), h('p', { class: 'lead' }, 'Choose the instructions your agents read before they start work.'), rulesCard({ stacked: true }));
  } else {
    body = h('div', { class: 'wizard' }, h('h1', {}, 'Connect an agent'), h('p', { class: 'lead' }, 'Choose what your agent can do, then paste the instructions into its chat.'), agentCard());
  }
  foldWizardStacks(/** @type {HTMLElement} */ (body));
  const last = step === WELCOME_STEPS.length;
  const heading = h('div', { class: 'setup-heading' },
    h('span', {}, `Step ${step} of ${WELCOME_STEPS.length}`),
    step === 1 || last ? null : h('button', { class: 'btn btn-quiet btn-small', type: 'button', onclick: finish }, 'Open dashboard'));
  openLabel();
  const actions = h('div', { class: 'wizard-nav' },
    step > 1 ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => go(step - 1) }, icon('back', 17), 'Back') : null,
    step === 1 ? h('button', { class:'btn btn-quiet', type:'button', onclick: () => go(2) }, 'Optional setup') : null,
    step === 1 ? open :
    last ? h('button', { class: 'btn btn-primary', type: 'button', onclick: finish }, 'Done', icon('check', 17))
      : h('button', { class: 'btn wizard-next btn-primary', type: 'button', onclick: () => go(step + 1) }, 'Next', icon('back', 17)));
  render(h('section', { class: 'setup-shell', 'aria-label': 'Set up Tubs' },
    rail, h('div', { class: 'setup-page' }, heading, body, actions)));
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (step !== 1 && wizardDone === null) stepDone(false);
  if (wizardDone !== null) stepDone(wizardDone);
}

/**
 * The owner's house rules: the common ones as checkboxes, then the owner's own
 * lines. Each change saves at once. In onboarding and Settings > House rules.
 */
/** @typedef {{ key: string, about?: string, length: number, setAt: string, setBy?: string, tubs: string[] }} SharedKey */
/** @typedef {{ keys: SharedKey[], wanted: { key: string, about?: string, tubs: string[] }[] }} SharedKeys */

/**
 * Settings: keys kept once for every tub that needs them. Values go in and
 * never come back out; each key says which apps use it.
 * @param {(text: string, tone?: string) => void} status
 */
function keysCard(status) {
  const box = h('div', { class: 'keys-card' }, skelRows(2));
  const tubLinks = (/** @type {string[]} */ tubs) => tubs.flatMap((t, i) => [i ? ', ' : '', h('a', { href: `#/tub/${encodeURIComponent(t)}/env` }, t)]);
  /** A form that keeps one key: its name (fixed when replacing), the value, what it is. @param {{ key?: string, about?: string, replace?: boolean, done: () => void }} o */
  const form = (o) => {
    const name = /** @type {HTMLInputElement} */ (h('input', { type: 'text', required: true, pattern: '[A-Za-z_][A-Za-z0-9_]*', placeholder: 'OPENAI_API_KEY', 'aria-label': 'Name', autocomplete: 'off', spellcheck: 'false', class: 'mono', value: o.key ?? '' }));
    const value = /** @type {HTMLInputElement} */ (h('input', { type: 'password', required: true, placeholder: o.key ? 'The new value' : 'The key itself', 'aria-label': 'Value', autocomplete: 'off' }));
    const about = /** @type {HTMLInputElement} */ (h('input', { type: 'text', maxlength: '200', placeholder: 'OpenAI, my account', 'aria-label': 'Description', value: o.about ?? '' }));
    if (o.key) name.readOnly = true;
    const error = h('div');
    return h(
      'form',
      {
        class: 'keys-form',
        onsubmit: async (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          try {
            /** @type {{ key: string, replaced: boolean, tubs: { name: string, error?: string }[] }} */
            const r = await api('PUT', `/v1/keys/${encodeURIComponent(name.value.trim())}`, { value: value.value, about: about.value.trim() });
            const got = r.tubs.filter((t) => !t.error).map((t) => t.name);
            toast(`${r.replaced ? 'Replaced' : 'Kept'} ${r.key}${got.length ? `: now in ${got.join(', ')}` : ''}`);
            for (const t of r.tubs.filter((x) => x.error)) toast(`${r.key} is not in ${t.name} yet: ${t.error}`, 'bad');
            o.done();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            value.focus();
          }
        },
      },
      h('label', { class: 'field' }, h('span', {}, 'Name'), name),
      h('label', { class: 'field' }, h('span', {}, 'Value'), value),
      h('label', { class: 'field' }, h('span', {}, 'Description'), about),
      error, h('div', { class: 'actions' }, btn('check', o.replace ? 'Replace' : 'Save', { class: 'btn btn-primary', type: 'submit' })),
    );
  };
  const load = async () => {
    /** @type {SharedKeys} */
    const r = await api('GET', '/v1/keys');
    draw(r);
  };
  /** @param {SharedKeys} r */
  const draw = (r) => {
    status(r.keys.length ? r.wanted.length ? `${r.wanted.length} wanted` : `${r.keys.length} kept` : r.wanted.length ? `${r.wanted.length} wanted` : 'None', r.wanted.length ? 'warn' : r.keys.length ? 'ok' : 'off');
    /** @param {string} [key] @param {string} [about] @param {boolean} [replace] */
    const openKey = (key, about, replace = false) => setupDialog(replace ? 'Replace key' : 'Add shared key', close => {
      const fields = form({ key, about, replace, done: () => { close(); void load(); } });
      return h('div', { class: 'setup-fields' }, h('p', { class: 'muted small' },
        replace ? 'All apps using this key get the new value.' : 'Requesting apps get this key automatically. You can’t view it again.'), fields);
    });
    const rows = () =>
      r.keys.map((k) =>
        h(
              'li',
              { class: 'key-row' },
              h('div', { class: 'key-main' }, h('span', { class: 'mono' }, k.key), k.about ? h('span', { class: 'muted' }, k.about) : null),
              h('div', { class: 'small muted', title: `Updated ${ago(k.setAt)}${k.setBy ? ` by ${k.setBy}` : ''}` }, k.tubs.length ? ['In ', ...tubLinks(k.tubs)] : 'Not used yet'),
              h(
                'div',
                { class: 'env-actions' },
                iconBtn('pencil', `Replace ${k.key}`, { onclick: () => openKey(k.key, k.about, true) }),
                iconBtn('trash', `Forget ${k.key}`, {
                  onclick: async () => {
                    const ok = await confirmDialog({ title: ['Forget', k.key], words: k.tubs.length ? [notable(k.tubs.join(', ')), ' keep the current value. Replace it first to update them.'] : 'No app uses it.', act: 'Forget', danger: true });
                    if (!ok) return;
                    try {
                      await api('DELETE', `/v1/keys/${encodeURIComponent(k.key)}`);
                      toast(`Forgot ${k.key}`);
                      await load();
                    } catch {
                      // the toast says why
                    }
                  },
                }),
              ),
            ),
      );
    const wanted = r.wanted.map((w) =>
      h(
        'li',
        { class: 'key-row wanted' },
        h('div', { class: 'key-main' }, h('span', { class: 'mono' }, w.key), w.about ? h('span', { class: 'muted' }, w.about) : null),
        h('div', { class: 'small muted' }, 'Needed by ', ...tubLinks(w.tubs)),
        h('div', { class: 'env-actions' }, btn('plus', 'Add key', { class: 'btn btn-small', onclick: () => openKey(w.key, w.about) })),
      ),
    );
    box.replaceChildren(
      sectionAct(btn('plus', 'Add key', { class: 'btn btn-small key-add', onclick: () => openKey() })),
      ...(!wanted.length && !r.keys.length ? [h('p', { class: 'muted small set-none' }, 'No shared keys yet.')] : []),
      ...(wanted.length || r.keys.length ? [h('ul', { class: 'keys-list' }, ...wanted, ...rows())] : []));
  };
  load().catch((err) => box.replaceChildren(errorBox(err)));
  return box;
}

/** Onboarding's order: what protects the owner first, then what saves them being asked. */
const RULES_RANK = ['money', 'data', 'online', 'defaults', 'test', 'redo', 'names'];
/**
 * @param {{ stacked?: boolean }} [opts] stacked: onboarding lists the rules
 *   most important first; foldWizardStacks folds them.
 */
function rulesCard(opts = {}) {
  const box = h('div', { class: 'rules-card' + (opts.stacked ? ' stacked' : '') }, skelRows(4));
  /** @typedef {{ rules: string[], on: string[], own: string[], chosen: boolean, common: { id: string, text: string, on: boolean }[] }} Rules */
  /** @param {string[]} on @param {string[]} own */
  const save = async (on, own) => {
    /** @type {Rules} */
    const r = await api('PUT', '/v1/rules', { on, own });
    draw(r);
    stepDone(true);
  };
  /** @param {Rules} r */
  const draw = (r) => {
    /** @type {Record<string, string>} */
    const marks = { online: 'globe', defaults: 'compass', names: 'tag', test: 'check', redo: 'refresh', data: 'shield', money: 'lock' };
    const rank = (/** @type {string} */ id) => (RULES_RANK.indexOf(id) + 1 || RULES_RANK.length + 1);
    const common = opts.stacked ? [...r.common].sort((a, b) => rank(a.id) - rank(b.id)) : r.common;
    const checks = common.map((c) =>
      h(
        'label',
        { class: 'rule' },
        icon(marks[c.id] ?? 'list', 19),
        h('span', {}, opts.stacked ? c.text : RULE_NAMES[c.id] ?? c.text),
        h('input', {
          type: 'checkbox', class: 'switch', role: 'switch', 'aria-label': c.text,
          checked: r.on.includes(c.id),
          onchange: (/** @type {Event} */ e) => {
            const on = /** @type {HTMLInputElement} */ (e.target).checked ? [...r.on, c.id] : r.on.filter((x) => x !== c.id);
            save(on, r.own).catch(() => draw(r));
          },
        }),
      ),
    );
    const own = r.own.map((line, i) =>
      h(
        'li',
        { class: 'rule own' },
        h('span', {}, line),
        btn('x', 'Remove', { class: 'btn btn-quiet btn-small icon-only', 'aria-label': `Remove: ${line}`, onclick: () => save(r.on, r.own.filter((_, j) => j !== i)).catch(() => undefined) }),
      ),
    );
    const input = /** @type {HTMLInputElement} */ (h('input', { type: 'text', maxlength: '300', placeholder: 'Add your own rule', 'aria-label': 'A rule of your own' }));
    const add = h(
      'form',
      {
        class: 'row rule-add',
        onsubmit: (/** @type {SubmitEvent} */ e) => {
          e.preventDefault();
          const line = input.value.trim();
          if (!line) return;
          save(r.on, [...r.own, line]).catch(() => input.focus());
        },
      },
      input,
      btn('plus', 'Add', { class: 'btn', type: 'submit' }),
    );
    const full = opts.stacked ? null : moreRows('What agents read', '', h('ul', { class: 'rules-full' }, common.filter(c => r.on.includes(c.id)).map(c => h('li', {}, c.text)), r.own.map(line => h('li', {}, line))));
    box.replaceChildren(...[h('div', { class: 'rules' }, ...checks), own.length ? h('ul', { class: 'rules-own' }, ...own) : null, add, full].filter((x) => x !== null));
    stepDone(true);
  };
  api('GET', '/v1/rules')
    .then(draw)
    .catch((err) => box.replaceChildren(errorBox(err)));
  return box;
}

/** Runs the command line tool: the instance's own copy when it has one, so it always matches; else the npm package. @param {string} url @param {string | null | undefined} version */
const cliRun = (url, version) => (version ? `npx -y ${url}/cli/${version}.tgz` : 'npx -y shebang-tubs@latest');

/** The address agents use from anywhere: the dashboard's public one when it is reserved. @param {Instance | undefined} inst */
const agentUrl = (inst) => (inst?.dashboard?.host && inst.dashboard.state === 'reserved' ? `https://${inst.dashboard.host}` : location.origin);

/** Signing in changes who can open the machine, so the agent and whoever reads its instructions are told. */
const SSH_NOTE = 'Signing in also adds a line to ~/.ssh/authorized_keys, so agents I allow can work on this machine over SSH. Add --no-ssh to skip that.';
const sshNote = () => (featureRuns('ssh') ? [SSH_NOTE] : []);

/**
 * The instructions an owner pastes into an agent, once: where this instance
 * is, and its connect code, so any agent signs in without an approval (no key:
 * each agent gets its own). Below them, the agents that signed in, and any
 * waiting for approval (the device flow, for whoever prefers it).
 * @param {{ renew?: boolean }} [o] renew: offer a new code (Settings)
 */
function agentCard(o = {}) {
  let url = location.origin;
  /** @type {string | null} the version of the tool this instance serves at /cli/<version>.tgz */
  let cliVersion = null;
  /** @type {string | null} the connect code, once read */
  let code = null;
  const cli = () => cliRun(url, cliVersion);
  const text = () =>
    code
      ? [
          `You can build and deploy apps on my shebang tubs instance at ${url}.`,
          'Sign in once with its command line tool. It keeps a key of its own on this machine; never print the key or this code:',
          `  ${cli()} login ${url} --connect ${code}`,
          ...sshNote(),
          'Then read the guide. It starts with my house rules, and explains how a tub is built and every command:',
          `  ${cli()} guide`,
        ].join('\n')
      : [
          `You can build and deploy apps on my shebang tubs instance at ${url}.`,
          'Sign in with its command line tool first:',
          `  ${cli()} login ${url} --no-wait`,
          'It prints a link and a code. Send me the link, then run the same command without --no-wait:',
          'it finishes once I approve, and the tool keeps the key for this instance on your machine.',
          'Never ask me for a key or print one.',
          ...sshNote(),
          'Then read the guide. It starts with my house rules, and explains how a tub is built and every command:',
          `  ${cli()} guide`,
        ].join('\n');
  const pre = h('pre', { class: 'logs agent-prompt', tabindex: '0', hidden: true, id: 'agent-instructions' }, text());
  const preview = btn('chevron', o.renew ? 'Preview' : 'Preview instructions', {
    class: 'btn btn-quiet agent-preview', 'aria-expanded': 'false', 'aria-controls': pre.id,
    onclick: () => {
      pre.hidden = !pre.hidden;
      preview.setAttribute('aria-expanded', String(!pre.hidden));
    },
  });
  // Agents reach the dashboard's public address from anywhere; use it when it is reserved.
  const note = h('span', { class: 'muted small' }, o.renew ? 'One key per agent.' : '');
  Promise.all([api('GET', '/v1/instance'), api('GET', '/v1/agents/connect').catch(() => null)])
    .then(([/** @type {Instance} */ inst, /** @type {{ code: string } | null} */ c]) => {
      url = agentUrl(inst);
      cliVersion = inst?.cli ?? null;
      code = c?.code ?? null;
      if (!code) note.textContent = 'Approve sign-in here.';
      pre.textContent = text();
    })
    .catch(() => undefined);
  const renew = o.renew
    ? btn('refresh', 'New code', {
        class: 'btn btn-quiet btn-small',
        title: 'The old code stops working; agents already signed in keep their keys',
        onclick: async () => {
          const ok = await confirmDialog({ title: 'Replace connect code?', words: 'Old instructions stop working. Agents already signed in keep access.', act: 'Replace', icon: 'refresh' });
          if (!ok) return;
          try {
            code = (/** @type {{ code: string }} */ (await api('POST', '/v1/agents/connect'))).code;
            pre.textContent = text();
            toast('New code made: copy the instructions again');
          } catch {
            // the toast says why
          }
        },
      })
    : null;
  return h(
    'div',
    { class: 'agent-card' },
    accessPanel(),
    h(
      'div',
      { class: 'row' },
      btn('copy', o.renew ? 'Copy' : 'Copy instructions', {
        class: o.renew ? 'btn btn-primary' : 'btn',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(text());
            toast('Copied');
          } catch {
            if (pre.hidden) preview.click();
            toast('Copy is blocked here; select the text below and copy it', 'bad');
          }
        },
      }),
      preview, renew, note,
    ),
    pre,
    o.renew ? null : agentList(),
  );
}

/** The access mode as last read: agent rows and the approval page word themselves by it. @type {Access | undefined} */
let accessNow;

/** A group's short name ("Apps"), from its words ("Apps: deploy, run, …"). @param {string} id */
function groupName(id) {
  const g = accessNow?.groups.find((x) => x.id === id);
  return g ? (g.words.split(':')[0] ?? id) : id;
}

/** What a grant lets an agent do, in words. @param {Grant | undefined} g */
function grantWords(g) {
  if (accessNow?.mode === 'full') return 'Full access';
  if (!g) return grantWords(accessNow?.defaultGrant ?? { groups: ['apps', 'builds', 'settings', 'terminal'], secrets: true });
  const names = g.groups.map(groupName);
  return `${names.length ? names.join(', ') : 'Read only'}${g.secrets ? ', secrets included' : ''}`;
}

/**
 * Full access or scoped: what agents may do. In onboarding and Settings > Agents.
 * @param {() => void} [changed] after the mode changes
 */
function accessPanel(changed) {
  const box = h('div', { class: 'access-panel' });
  // The same fish in the open sea, or in its bowl.
  const pictures = { full: picture('ocean'), scoped: picture('bowl') };
  const draw = async () => {
    /** @type {Access} */
    const a = await api('GET', '/v1/access');
    accessNow = a;
    const error = h('div');
    /** @param {'full' | 'scoped'} value @param {string} title @param {string} words */
    const opt = (value, title, words) => {
      const pic = pictures[value];
      pic.set(a.mode === value);
      return pictureChoice({ name: 'access-mode', value, title, words, pic, checked: a.chosen && a.mode === value, change: async () => {
        error.replaceChildren();
        try {
          await api('PUT', '/v1/access', { mode: value });
          await draw();
          changed?.();
        } catch (err) {
          error.replaceChildren(errorBox(err));
        }
      } });
    };
    box.replaceChildren(
      h(
        'fieldset',
        { class: 'kinds' },
        h('legend', {}, 'Tubs access'),
        opt('full', 'Full access', 'Includes sign-in and agent management.'),
        opt('scoped', a.chosen ? 'Scoped' : 'Scoped · Default', 'Apps, settings and secrets.'),
      ),
      error,
    );
  };
  draw().catch((err) => box.replaceChildren(errorBox(err)));
  return box;
}

/**
 * Ticks for a scoped agent's groups and secrets switch.
 * @param {Grant} start
 * @returns {{ el: HTMLElement, value: () => Grant }}
 */
function grantPicker(start) {
  const boxes = (accessNow?.groups ?? []).map((g) => /** @type {[string, HTMLInputElement]} */ ([g.id, /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: start.groups.includes(g.id) }))]));
  const secrets = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: start.secrets }));
  const el = h(
    'fieldset',
    { class: 'grant-picker' },
    h('legend', {}, 'It may'),
    ...boxes.map(([id, box]) => {
      const words = accessNow?.groups.find((g) => g.id === id)?.words ?? id;
      const [name, rest] = [words.split(':')[0], words.split(':').slice(1).join(':').trim()];
      return h('label', { class: 'check' }, box, h('span', {}, h('strong', {}, name), rest ? h('span', { class: 'muted small' }, ` ${rest}`) : null));
    }),
    h('label', { class: 'check' }, secrets, h('span', {}, h('strong', {}, 'See secrets'), h('span', { class: 'muted small' }, ' .env files, full exports, snapshot downloads'))),
  );
  return { el, value: () => ({ groups: boxes.filter(([, b]) => b.checked).map(([id]) => id), secrets: secrets.checked }) };
}

/** Changes what a scoped agent may do. @param {AgentKey} k @param {() => Promise<void>} after */
function grantDialog(k, after) {
  dialog((close) => {
    const error = h('div');
    const pick = grantPicker(k.grant ?? accessNow?.defaultGrant ?? { groups: ['apps', 'builds', 'settings', 'terminal'], secrets: true });
    const save = h(
      'button',
      {
        class: 'btn btn-primary',
        type: 'button',
        onclick: async () => {
          save.disabled = true;
          try {
            await api('PUT', `/v1/agents/${k.id}/grant`, pick.value());
            close();
            await after();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            save.disabled = false;
          }
        },
      },
      'Save',
    );
    saveOnEdit(pick.el,save);
    return [
      headline(['Permissions for', k.name]),
      h('p', { class: 'lead' }, 'Agents can always read. Other actions require permission.'),
      pick.el,
      error,
      h('div', { class: 'actions' }, save),
    ];
  });
}

/** Whose logo each assistant shows. @type {Record<string, [string, string]>} */
const ASSISTANTS = { claude: ['claude', 'Claude'], codex: ['openai', 'OpenAI'], gemini: ['gemini', 'Gemini'], cursor: ['cursor', 'Cursor'], copilot: ['copilot', 'GitHub Copilot'], opencode: ['opencode', 'OpenCode'] };

/**
 * The logos of the assistants that used an agent's key this month, the latest first. An agent that has not said goes
 * by its name, and one whose name says nothing is a robot.
 * @param {Record<string, string> | undefined} tools @param {string} name
 */
function assistantMarks(tools, name) {
  const month = Date.now() - 30 * 86_400_000;
  const used = Object.entries(tools ?? {}).filter(([t, at]) => ASSISTANTS[t] && Date.parse(at) > month).sort((a, b) => b[1].localeCompare(a[1])).map(([t]) => t);
  const said = Object.keys(ASSISTANTS).find((t) => name.split('@')[0]?.toLowerCase().includes(t));
  const marks = (used.length ? used : said ? [said] : []).slice(0, 3).map((t) => ASSISTANTS[t]);
  return marks.length ? marks.map((m) => h('img', { class: `am-mark ${m?.[0]}`, src: `/brands/${m?.[0]}.svg`, alt: m?.[1] ?? '', width: 17, height: 17 })) : [icon('bot', 17)];
}

/** Where Tubs is known to run: here, on fleet workers and members, and on the account's other instances.
 * @param {{ name?: string, profile?: IconLook } | undefined} inst @param {ProjectFleet} fleet @param {Leadership | null} [leader] @returns {import('./machines.js').Place[]} */
const tubsPlaces = (inst, fleet, leader) => [
  ...inst ? [{ kind: /** @type {const} */ ('here'), name: inst.name || 'tub', profile: inst.profile }] : [],
  ...(fleet.workers ?? []).map((w) => ({ kind: /** @type {const} */ ('worker'), id: w.id, name: w.name || bare(w.url ?? '').split(/[:/]/)[0] || 'tub',
    online: w.online, version: w.version, count: w.tubs?.length, profile: w.profile, url: w.url })),
  ...(leader?.direct.members ?? []).map((m) => ({ kind: /** @type {const} */ ('member'), member: m.id, name: m.name, role: m.role, profile: m.profile, address: m.address })),
  ...(fleet.instances ?? []).map((x) => ({ kind: /** @type {const} */ ('other'), account: x.id, name: x.name, profile: x.profile })),
];

/** The picture chosen in Personalize where Tubs runs on this machine. @param {import('./machines.js').Shown} m */
function machineLook(m) {
  const look = m.tubs?.kind === 'here' ? m.tubs.profile : safeLook(m.tubs?.profile);
  return look?.icon || look?.iconUrl ? dashboardMark(look) : null;
}

/** Fleet's first tab: how the owner's devices connect, in one drawing. It loads and refreshes while shown. */
function fleetOverview() {
  const f = fold('compass', 'Overview');
  const map = fleetMap({ h, icon, look: machineLook, person: (url) => accountPortrait(url), wait: () => skelRows(2) });
  const err = h('div');
  f.body.append(err, map.el);
  /** What was last read. Undefined is still loading, null could not be read. @type {Record<string, any>} */
  const got = {};
  /** @param {string} key @param {Promise<any>} asked */
  const read = async (key, asked) => {
    try { got[key] = await asked; } catch { got[key] ??= null; }
    draw();
  };
  const draw = () => {
    if (!got.inst || got.ssh === undefined) return;
    err.replaceChildren(...(got.ssh ? [] : [errorBox(Error('Tubs couldn’t load your fleet.'))]));
    /** @type {MeshHeadView | null | undefined} */
    const head = got.head;
    const c = head?.choice;
    map.show({
      here: /** @type {import('./machines.js').Place} */ (tubsPlaces(got.inst, {})[0]), places: tubsPlaces(got.inst, got.fleet ?? {}, got.leader),
      machines: got.ssh?.machines ?? [], agents: got.ssh?.agents ?? [], leader: got.leader,
      tubs: got.tubs, tunnel: got.tunnel, relay: got.relay,
      net: !head || !c ? head && null : got.net && { on: !!got.inst.mesh?.on || (c.kind === 'own' && head.own.on && !c.paused), kind: c.kind,
        nodes: got.net.nodes ?? [], tunnels: got.net.tunnels ?? [] },
    });
  };
  /** @returns {Promise<{ nodes?: any[], tunnels?: any[] }>} */
  const network = async () => {
    /** @type {[MeshHeadView, Instance]} */
    const [head, inst] = await Promise.all([api('GET', '/v1/mesh/head'), api('GET', '/v1/instance')]);
    got.head = head;
    if (!inst.mesh?.on && !head.own.on) return {};
    return api('GET', meshAdminHub(head) || '/v1/mesh');
  };
  let timer = 0, slow = 0;
  const load = async () => {
    clearTimeout(timer);
    if (!f.el.open || !f.el.isConnected) return;
    if (!document.hidden) {
      // These ask other machines, which can take a while to answer.
      const late = Date.now() - slow > 30_000;
      if (late) slow = Date.now();
      await Promise.all([
        read('inst', api('GET', '/v1/instance')), read('ssh', featureRuns('ssh') ? api('GET', '/v1/ssh').catch(ifOlder({ machines: [], agents: [] })) : Promise.resolve({ machines: [], agents: [] })), read('tubs', api('GET', '/v1/tubs')),
        ...(late ? [read('tunnel', api('GET', '/v1/tunnel')), read('net', network()), read('fleet', fleetWithLooks(5000)),
          read('leader', api('GET', '/v1/leader')), read('relay', api('GET', '/v1/relay/settings'))] : []),
      ]);
    }
    clearTimeout(timer);
    timer = window.setTimeout(load, 6000);
  };
  f.el.addEventListener('toggle', () => { if (f.el.open) void load(); else clearTimeout(timer); });
  return f.el;
}

/** Agents waiting for approval, then the machines with the agents on each. Refreshes while shown.
 * @param {FleetLink} [link] in Fleet: every machine Tubs is known to run on is listed too */
function agentList(link) {
  /** @type {AgentKey[]} */
  let agents = [];
  /** @type {Instance | undefined} */
  let inst;
  /** @type {ProjectFleet} */
  let fleet = {};
  /** @type {Leadership | undefined} */
  let leader;
  let reread = () => {};
  let looked = 0;
  /** The machine runs a Tubs from before it could list the machines. */
  let older = false;
  api('GET', '/v1/instance').then((i) => { inst = i; return draw(); }).catch(() => undefined);
  // An offline worker takes a while to give up on, so this is asked far less often than the rest.
  const look = () => {
    looked = Date.now();
    return fleetWithLooks(5000).then((f) => { fleet = f; return draw(); }).catch(() => undefined);
  };
  void look();
  if (link) link.show = (_st, lead, again) => { leader = lead; reread = again; void draw().catch(() => undefined); };
  const places = () => tubsPlaces(inst, fleet, leader);
  /** What is said of the Tubs on a machine. @param {import('./machines.js').Place} p */
  const tubsLine = (p) => {
    const { member } = p;
    return {
      items: member && leader && canDisconnect(leader) ? [{ icon: 'x', label: 'Disconnect', danger: true, onclick: () =>
        disconnectMember({ id: member, name: p.name }, reread).catch((err) => toast(err instanceof Error ? err.message : String(err), 'bad')) }] : [],
      ...(p.kind === 'here' ? { words: 'Hosts this dashboard' } : p.kind === 'worker' && !p.online ? { words: 'Offline', tone: 'warn' }
        : { words: p.role ? p.role === 'leader' ? 'Backup leader' : 'Fleet node' : p.kind === 'worker' ? `${p.count ?? 0} ${p.count === 1 ? 'tub' : 'tubs'}` : 'Tubs installed' }),
    };
  };
  const asks = h('div', { class: 'agent-list', role: 'group', 'aria-label': 'Waiting for you', 'aria-live': 'polite' });
  const list = machineList({
    h, api, icon, menu, dialog, headline, confirm: confirmDialog,
    tip: (el, title, words) => { hint(el, noteBody(title, words)); return el; },
    look: machineLook,
    places, every: !!link, tubs: tubsLine,
    // The agents are still listed while SSH is off: each has a key that can be taken back.
    stopped: async () => {
      const f = older ? undefined : await stoppedFeature('ssh');
      const known = agents.map(({ id, name }) => ({ id, name, state: /** @type {const} */ ('unknown'), access: {} }));
      if (older) return { words: 'Update Tubs here to see each agent’s machine and SSH access.', tone: '', start: () => null, agents: known };
      return f && { words: f.failed ? f.reason ?? '' : f.moving ? '' : `${f.title} is off`, tone: f.failed ? 'bad' : '', start: () => startFeature(f, draw), agents: known };
    },
    marks: (id, name) => assistantMarks(agents.find((x) => x.id === id)?.tools, name),
    detail: (id) => {
      const k = agents.find((x) => x.id === id);
      return k ? [h('div', { class: 'mc-grant' },
        h('div', {}, h('strong', {}, 'Tubs permissions'), h('small', {}, accessNow?.mode === 'full' ? 'Full access' : grantWords(k.grant))),
        accessNow?.mode === 'full' ? null : h('button', { class: 'btn btn-small', type: 'button', onclick: () => grantDialog(k, draw) }, 'Change')),
      h('div', { class: 'mc-end' }, h('small', {}, k.lastUsedAt ? `Used ${ago(k.lastUsedAt)}` : 'Never used'),
        h('button', { class: 'btn btn-small btn-quiet btn-danger', type: 'button', onclick: () => revokeAgent(k, draw) }, 'Revoke'))] : [];
    },
    copyFix: (m) => {
      const ask = m.os === 'macos' ? 'Turn on Remote Login on this Mac, or show me where to switch it on.' : 'Turn on the SSH server on this machine. If you have to install it, allow keys only, not passwords.';
      navigator.clipboard.writeText(`${ask} Then run \`${cliRun(agentUrl(inst), inst?.cli)} ssh setup\`.`)
        .then(() => toast(`Copied. Paste it into a chat with an agent on ${m.name}.`), () => toast('Copy unavailable', 'bad'));
    },
  });
  const none = h('p', { class: 'muted small agent-none', hidden: true }, 'No agents connected.');
  const box = h('div', { class: 'agents-box' }, asks, list.el, none);
  let asked = '';
  const draw = async () => {
    /** @type {[PendingLogin[], AgentKey[], Access]} */
    const [waiting, keys, access] = await Promise.all([api('GET', '/v1/agent-login/pending'), api('GET', '/v1/agents'), api('GET', '/v1/access')]);
    accessNow = access;
    agents = keys ?? [];
    none.hidden = !!link || !!waiting?.length || !!agents.length;
    const wanting = access.mode === 'full' ? [] : agents.filter((k) => k.asked);
    const next = JSON.stringify([waiting, wanting]);
    if (next !== asked) {
      asked = next;
      asks.replaceChildren(
        ...(waiting ?? []).map((w) => h('div', { class: 'agent-row waiting' },
          disc('warn', 'key', 'tiny'),
          h('div', { class: 'agent-main' }, h('strong', {}, w.name), h('span', { class: 'muted small' }, `wants to sign in · code ${w.userCode}`)),
          h('a', { class: 'btn btn-small btn-primary', href: `#/approve/${w.userCode}` }, 'Review'))),
        ...wanting.map((k) => h('div', { class: 'agent-row waiting' },
          disc('warn', 'shield', 'tiny'),
          h('div', { class: 'agent-main' }, h('strong', {}, `${k.name} asks for more`), h('span', { class: 'muted small' }, `${[...(k.asked?.groups ?? []).map(groupName), ...(k.asked?.secrets ? ['seeing secrets'] : [])].join(', ')}${k.asked?.why ? ` · "${k.asked.why}"` : ''}`)),
          h('button', { class: 'btn btn-small btn-quiet', type: 'button', onclick: () => answerRequest(k, false, draw) }, 'Refuse'),
          h('button', { class: 'btn btn-small btn-primary', type: 'button', onclick: () => answerRequest(k, true, draw) }, 'Give it'))));
    }
    // The minute matters, not the second: the popup says when each was last used.
    const now = JSON.stringify([access.mode, agents.map((k) => [k.id, k.name, k.grant, k.lastUsedAt && ago(k.lastUsedAt), k.tools]), leader?.direct]);
    try { await list.refresh(now); } catch (err) {
      if (!(err instanceof OlderTubs)) throw err;
      older = true;
      await list.refresh(now);
    }
  };
  draw().catch((err) => box.replaceChildren(errorBox(err)));
  const timer = setInterval(() => {
    if (!box.isConnected) return clearInterval(timer);
    if (document.hidden) return;
    if (Date.now() - looked > 30_000) void look();
    else draw().catch(() => undefined);
  }, 4000);
  return box;
}

/** Gives an agent what it asked for, or refuses. @param {AgentKey} k @param {boolean} yes @param {() => Promise<void>} after */
async function answerRequest(k, yes, after) {
  try {
    await api('POST', `/v1/agents/${k.id}/request`, { approve: yes });
    toast(yes ? `${k.name} has what it asked for` : `Refused ${k.name}'s request`);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), 'bad');
  }
  await after();
}

/** @param {AgentKey} k @param {() => Promise<void>} after */
function revokeAgent(k, after) {
  dialog((close) => {
    const error = h('div');
    const go = h(
      'button',
      {
        class: 'btn btn-primary',
        type: 'button',
        onclick: async () => {
          go.disabled = true;
          try {
            await api('DELETE', `/v1/agents/${k.id}`);
            close();
            await after();
          } catch (err) {
            error.replaceChildren(errorBox(err));
            go.disabled = false;
          }
        },
      },
      'Revoke',
    );
    return [
      headline(['Revoke', k.name]),
      h('p', { class: 'lead' }, 'The key stops working immediately. Signing in again requires your approval.'),
      h('dl', { class: 'agent-meta' },
        h('div', {}, h('dt', {}, 'Signed in'), h('dd', {}, when(k.createdAt))),
        h('div', {}, h('dt', {}, 'Last used'), h('dd', {}, k.lastUsedAt ? ago(k.lastUsedAt) : 'Never')),
        h('div', {}, h('dt', {}, 'Key'), h('dd', { class: 'mono' }, k.prefix + '…'))),
      error,
      h('div', { class: 'actions' }, go),
    ];
  });
}

/** An agent's sign-in, opened from the link it printed. @param {string} [code] */
async function showApprove(code) {
  /** @type {PendingLogin[]} */
  const waiting = (await api('GET', '/v1/agent-login/pending')) ?? [];
  accessNow = await api('GET', '/v1/access').catch(() => accessNow);
  const want = (code ?? '').toUpperCase();
  const it = waiting.find((w) => w.userCode === want) ?? (want ? undefined : waiting.length === 1 ? waiting[0] : undefined);
  const others = waiting.filter((w) => w !== it);
  const error = h('div');
  /** @type {Node} */
  let card;
  if (it) {
    const name = /** @type {HTMLInputElement} */ (h('input', { type: 'text', value: it.name, maxLength: 80, autocomplete: 'off', spellcheck: 'false' }));
    const scoped = accessNow?.mode === 'scoped';
    const pick = scoped ? grantPicker(accessNow?.defaultGrant ?? { groups: ['apps', 'builds', 'settings', 'terminal'], secrets: true }) : undefined;
    const decide = async (/** @type {boolean} */ yes) => {
      error.replaceChildren();
      for (const b of card instanceof HTMLElement ? card.querySelectorAll('button') : []) /** @type {HTMLButtonElement} */ (b).disabled = true;
      try {
        if (yes) await api('POST', '/v1/agent-login/approve', { code: it.userCode, name: name.value.trim() || undefined, ...(pick ? pick.value() : {}) });
        else await api('POST', '/v1/agent-login/deny', { code: it.userCode });
        toast(yes ? `${name.value.trim() || it.name} can use this instance` : 'Sign-in refused');
        location.hash = '#/fleet/agents';
      } catch (err) {
        error.replaceChildren(errorBox(err));
        for (const b of card instanceof HTMLElement ? card.querySelectorAll('button') : []) /** @type {HTMLButtonElement} */ (b).disabled = false;
      }
    };
    card = h(
      'div',
      { class: 'card approve-card' },
      disc('warn', 'bot', 'big'),
      h('h2', {}, 'An agent wants to use this instance'),
      h('p', { class: 'muted' }, 'Check that this code matches the one your agent shows.'),
      h('div', { class: 'device-code approve-code', 'aria-label': `Code ${it.userCode.split('').join(' ')}` }, it.userCode),
      h('dl', { class: 'kv' }, h('dt', {}, 'Reached at'), h('dd', { class: 'mono' }, it.url), h('dt', {}, 'Asked'), h('dd', {}, ago(it.createdAt))),
      h('label', { class: 'field' }, h('span', {}, 'Name'), name, h('span', { class: 'hint' }, 'How it shows in Fleet and in Activity.')),
      pick ? pick.el : h('p', { class: 'muted small' }, 'Agents have full access: approved, it can do everything you can here, until you revoke it.'),
      error,
      h('div', { class: 'actions' }, h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => decide(false) }, 'Deny'), h('button', { class: 'btn btn-primary', type: 'button', onclick: () => decide(true) }, 'Approve')),
    );
  } else {
    card = h(
      'div',
      { class: 'card approve-card' },
      disc('off', 'bot', 'big'),
      h('h2', {}, want ? `No agent is waiting with code ${want}` : 'No agent is waiting'),
      h('p', { class: 'muted' }, 'Codes last 10 minutes. Ask the agent to run its login command again.'),
    );
  }
  render(
    h('div', { class: 'page-head' }, h('h1', {}, 'Approve an agent')),
    card,
    ...(others.length ? [h('div', { class: 'section' }, h('h3', {}, 'Also waiting'), ...others.map((w) => h('p', {}, h('a', { href: `#/approve/${w.userCode}` }, `${w.name} · ${w.userCode}`))))] : []),
  );
}

/** Whether the owner is in the middle of something a popup would interrupt. */
function occupied() {
  const at = document.activeElement;
  return !!side.hidden || document.body.classList.contains('onboarding') || /^#\/(connect|approve)\b/.test(location.hash) || !!document.querySelector('dialog[open], :popover-open') || !!lostWork() ||
    at instanceof HTMLIFrameElement || at instanceof HTMLTextAreaElement || at instanceof HTMLSelectElement ||
    (at instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button'].includes(at.type)) || (at instanceof HTMLElement && at.isContentEditable);
}

/** What agents need from the owner: a card or a few steps, as a popup, or in the bar until there is a good moment. */
const summons = summoner({
  h, api, dialog, headline, icon, out, errorBox, toast,
  loading: () => skelRows(2),
  busy: occupied,
  changed: () => void pullPending(),
  card: async (step) => {
    if (step.card === 'github') return githubAsk();
    if (step.tub) return { el: await tubCard(step.tub, step.card) };
    return { el: await settingsCard(step.card) };
  },
});

/** Opens what an app still asks before it starts, or for its update. @param {string} name */
const setUp = (name) => void summons.openById(`setup-${name}`);

/** A bar while an agent waits for approval, wherever the owner is. */
const agentBar = h('a', { class: 'agent-bar', hidden: true, href: '#/approve' });
document.body.append(agentBar);
async function pullPending() {
  /** @type {[PendingLogin[] | undefined, import('./summon.js').Summon | undefined]} */
  const [waiting, wanted] = await Promise.all([api('GET', '/v1/agent-login/pending').catch(() => undefined), summons.pull()]);
  const first = waiting?.[0];
  if (!first && wanted) {
    agentBar.hidden = false;
    agentBar.href = `#/ask/${wanted.id}`;
    agentBar.replaceChildren(...(wanted.tub
      ? [icon('gear', 16), h('span', {}, wanted.update ? 'Finish updating ' : 'Set up ', h('strong', {}, wanted.tub))]
      : [icon('bot', 16), h('span', {}, h('strong', {}, wanted.agent), ` needs you: ${wanted.title}`)]), h('span', { class: 'agent-bar-go' }, 'Open'));
    return;
  }
  const here = location.hash.startsWith('#/approve') || !!document.querySelector('main .agent-list');
  if (!first) {
    // No sign-ins waiting: an agent asking for more access gets the bar instead.
    /** @type {AgentKey[] | undefined} */
    const keys = await api('GET', '/v1/agents').catch(() => undefined);
    const asking = keys?.filter((k) => k.asked) ?? [];
    agentBar.hidden = !asking.length || here || accessNow?.mode === 'full';
    if (!asking.length) return;
    agentBar.href = '#/fleet/agents';
    agentBar.replaceChildren(icon('shield', 16), h('span', {}, h('strong', {}, asking[0]?.name ?? 'An agent'), asking.length > 1 ? ` and ${asking.length - 1} more ask` : ' asks', ' for more access'), h('span', { class: 'agent-bar-go' }, 'Review'));
    return;
  }
  agentBar.hidden = here;
  agentBar.href = `#/approve/${first.userCode}`;
  agentBar.replaceChildren(icon('bot', 16), h('span', {}, h('strong', {}, first.name), waiting.length > 1 ? ` and ${waiting.length - 1} more want` : ' wants', ' to sign in'), h('span', { class: 'agent-bar-go' }, 'Review'));
}

/**
 * Where Cloudflare's answer lands (through the relay page). Hands the code to
 * tubd, then goes back to where the owner started: onboarding or Settings.
 * @param {URLSearchParams} q
 */
async function finishCloudflare(q) {
  /** @type {Instance} */
  const inst = await api('GET', '/v1/instance');
  const back = inst?.onboarded ? '#/settings/public' : '#/welcome/3';
  render(h('p', { class: 'loading' }, 'Connecting Cloudflare'));
  try {
    if (q.get('error')) throw new Error(q.get('error_description') || (q.get('error') === 'access_denied' ? 'access was not allowed' : q.get('error') || ''));
    await api('POST', '/v1/tunnel/connect/finish', { code: q.get('code') ?? '', state: q.get('state') ?? '' });
    fromCloudflare = true;
    toast('Cloudflare is connected. Pick a domain.');
  } catch (err) {
    toast(`Cloudflare was not connected: ${err instanceof Error ? err.message : String(err)}`, 'bad');
  }
  // Replace, so Back doesn't replay a used code.
  location.replace(back);
}

// The dashboard owns navigation. The editor has its own styles and polling
// lifecycle, and is discarded when the user leaves the page.
const meshTabs = [['', 'Map'], ['devices', 'Devices'], ['rules', 'Rules'], ['traffic', 'Traffic']];

/** @param {MeshHeadView} head @param {string} [project] */
function meshEditor(head, project = '') {
  const url = new URL('/mesh/index.html', location.origin);
  if (head.choice.kind === 'shebang') url.searchParams.set('hosted', '1');
  if (project) url.searchParams.set('project', project);
  return url.href;
}

/** The network map in Fleet, and the links between its views. */
function meshViews() {
  const nav = h('nav', { class: 'mesh-views', 'aria-label': 'Network' }, meshTabs.map(([id, label]) =>
    h('a', { href: '#/fleet/network' + (id && '/' + id), dataset: { view: id } }, label)));
  const frame = h('div', { class: 'mesh-frame', hidden: true });
  /** @type {HTMLIFrameElement | undefined} */
  let editor;
  let src = '', view = '';
  const mark = () => {
    for (const a of nav.querySelectorAll('a')) {
      if (a.dataset.view === view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    if (editor) editor.title = 'Network · ' + meshTabs.find(([id]) => id === view)?.[1];
  };
  mark();
  return { nav, frame,
    /** Where it runs, or nothing while there is no map to show. @param {string} url @param {MeshHeadView} [head] */
    set(url, head) {
      const next = url && head ? meshEditor(head) : '';
      nav.hidden = head?.choice.kind === 'join';
      frame.hidden = !next;
      if (next === src) return;
      src = next;
      editor = next ? h('iframe', { class: 'mesh-editor', src: next + '#/mesh/' + view }) : undefined;
      frame.replaceChildren(...(editor ? [editor] : []));
      mark();
    },
    /** @param {string} id */
    show(id) {
      if (id === view || !meshTabs.some(([x]) => x === id)) return;
      view = id;
      mark();
      // Replaced, so Back leaves the view in one press.
      editor?.contentWindow?.location.replace(src + '#/mesh/' + view);
    } };
}

/** The network map with one project's machines. @param {string} project */
async function showProjectNetwork(project) {
  const current = location.hash;
  const head = await api('GET', '/v1/mesh/head');
  if (location.hash !== current || side.hidden) return;
  pageTitle('Network · ' + project);
  const frame = h('iframe', { class: 'mesh-editor', title: 'Network · ' + project, src: meshEditor(head, project) + '#/mesh/' });
  render(h('div', { class: 'network-workspace' },
    h('div', { class: 'page-head settings-head' }, h('h1', {}, 'Network'),
      h('a', { class: 'btn btn-small project-return', href: projectPath(project), title: project }, icon('back', 16), h('span', {}, project))),
    h('div', { class: 'sectioned settings-page' }, frame)));
}

// ---- Router -----------------------------------------------------------------

/** The address of the page showing, to go back to if leaving it is cancelled. */
let shownHash = location.hash || '#/';
const PAGE_TITLES = /** @type {Record<string, string>} */ ({ overview: 'Dashboard', tubs: 'Tubs', cdn: 'CDN & Functions', fleet: 'Fleet', settings: 'Settings', metrics: 'Monitoring', templates: 'Templates' });
let tabPage = '';
let faviconKey = '';

/** Put the instance first so even narrow tabs distinguish dashboards. @param {string} name */
function tabTitle(name) {
  document.title = [name || 'shebang! tubs', tabPage].filter(Boolean).join(' · ');
}

/** Render the same local artwork as the home button, including its CSS mask tint.
 * @param {IconLook} [look] */
function tabIcon(look = {}) {
  const link = document.querySelector('link[rel="icon"]');
  if (!(link instanceof HTMLLinkElement)) return;
  const src = look.iconUrl || (look.icon ? `/v1/icons/${look.icon}.svg` : '/brands/instance-hat.svg');
  const color = look.icon && !look.iconUrl ? look.color || '#f2f0ee' : '';
  const key = color + ':' + src;
  if (faviconKey === key) return;
  faviconKey = key;
  const image = new Image();
  image.onload = () => {
    // A previous choice can finish loading after the user has shuffled again.
    if (key !== faviconKey) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.beginPath();
    ctx.roundRect(0, 0, 64, 64, 15);
    ctx.clip();
    if (look.iconUrl) {
      const scale = 64 / Math.min(image.naturalWidth, image.naturalHeight);
      const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
      ctx.drawImage(image, (64 - w) / 2, (64 - h) / 2, w, h);
    } else {
      if (color) {
        ctx.drawImage(image, 7, 7, 50, 50);
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 64, 64);
        ctx.globalCompositeOperation = 'destination-over';
      }
      // Keep dark custom colors legible on a dark browser theme.
      const rgb = parseInt(color.slice(1), 16);
      const light = (rgb >> 16) * .299 + ((rgb >> 8) & 255) * .587 + (rgb & 255) * .114;
      ctx.fillStyle = color && light < 112 ? '#f2f0ee' : '#303133';
      ctx.fillRect(0, 0, 64, 64);
      if (!color) ctx.drawImage(image, 3, 19, 58, 26);
    }
    link.type = 'image/png';
    link.href = canvas.toDataURL();
  };
  image.onerror = () => {
    if (key === faviconKey && (look.icon || look.iconUrl)) tabIcon();
  };
  image.src = src;
}

/** Restore the saved identity when leaving a preview or changing sections. @param {string} where */
function pageTitle(where) {
  tabPage = where;
  tabTitle(homeName);
  tabIcon(homeProfile);
}

/** Which of the sidebar's items an address is under. @param {string} hash */
function navKeyOf(hash) {
  if (cdnRoute(hash)) return 'cdn';
  const settings = /^#\/settings(?:\/([a-z]+))?/.exec(hash);
  if (/^#\/fleet(?:\/|$)/.test(hash) || /^#\/project\/[^/]+\/mesh$/.test(hash)) return 'fleet';
  if (hash === '#/settings/account') return 'account';
  if (settings) return 'settings';
  if (/^#\/(tubs?|core|project)\b/.test(hash)) return 'tubs';
  if (hash.startsWith('#/templates')) return 'templates';
  if (hash.startsWith('#/metrics')) return 'metrics';
  return 'overview';
}

/** Marks the sidebar's item for an address. @param {string} hash */
function markNav(hash) {
  const key = navKeyOf(hash);
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (/** @type {HTMLElement} */ (a).dataset.nav === key) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/** @param {string} hash */
function cdnRoute(hash) { return ['#/cdn', '#/tubs/cdn', '#/tubs/functions'].includes(hash) || hash.startsWith('#/cdn/'); }

function route() {
  const hash = location.hash || '#/';
  // An agent's link to what it needs: it opens over the page already showing, or over Overview.
  const ask = /^#\/ask\/([0-9a-f]{12}|setup-[a-z0-9-]{3,32})$/.exec(hash);
  if (ask) {
    const here = shownHash.startsWith('#/ask/') || !main.childElementCount ? '#/' : shownHash;
    history.replaceState(null, '', here);
    if (here !== shownHash) route();
    void summons.openById(ask[1]);
    return;
  }
  const tub = /^#\/tub\/([^/]+)(?:\/([a-z][a-z0-9-]*))?$/.exec(hash);
  const moved = tub?.[2] && MOVED_SECTIONS[tub[2]];
  if (moved) return void location.replace(`#/tub/${tub[1]}/${moved}`);
  // Network center and these sections of Settings were pages of their own before Fleet.
  const center = /^#\/mesh(?:\/(devices|rules|traffic))?\/?$/.exec(hash);
  if (center) return void location.replace('#/fleet/network' + (center[1] ? '/' + center[1] : ''));
  const was = /^#\/settings\/([a-z]+)$/.exec(hash)?.[1];
  if (FLEET_NAMES.some(([id]) => id === was)) return void location.replace('#/fleet/' + was);
  const core = /^#\/core\/([^/]+)$/.exec(hash);
  const project = /^#\/project\/([^/]+)(\/mesh)?$/.exec(hash);
  const fleet = /^#\/fleet(?:\/([a-z]+(?:\/[a-z]+)?))?\/?$/.exec(hash);
  const section = cdnRoute(hash) ? 'cdn' : (fleet || project?.[2]) ? 'fleet' : hash.startsWith('#/settings') ? 'settings' : tub || core || project || hash.startsWith('#/tubs') ? 'tubs' : hash.startsWith('#/templates') ? 'templates' : hash.startsWith('#/metrics') ? 'metrics' : 'overview';
  markNav(hash);
  const welcome = /^#\/welcome(?:\/(\d))?$/.exec(hash);
  const settings = /^#\/settings(?:\/([a-z]+))?$/.exec(hash);
  const connect = /^#\/connect\/cloudflare\?(.*)$/.exec(hash);
  const approve = /^#\/approve(?:\/([A-Za-z0-9-]+))?$/.exec(hash);
  // Another section of the page already showing: switch to it in place.
  const settingsHere = /^#\/settings(?:\/([a-z]+))?$/.exec(hash);
  const pageKey = tub ? `tub:${decodeURIComponent(tub[1])}` : settingsHere ? 'settings' : fleet ? 'fleet' : cdnRoute(hash) ? 'cdn' : '';
  if (pageKey && sectionPage?.key === pageKey) {
    sectionPage.show(tub ? tub[2] : (fleet ?? settingsHere)?.[1], true);
    pageTitle([sectionPage.title(), tub ? decodeURIComponent(tub[1]) : settingsHere ? 'Settings' : fleet ? 'Fleet' : PAGE_TITLES.cdn].filter(Boolean).join(' · '));
    shownHash = hash;
    return;
  }
  // Leaving the page loses what was typed and not saved: ask first, and stay if not.
  const lost = lostWork();
  if (lost) {
    const target = hash;
    history.replaceState(null, '', shownHash);
    // Stays put while it asks; leaving after all goes on to where the reader was going.
    void confirmDialog({ title: 'Leave without saving?', words: ['You’ll lose unsaved changes to ', notable(lost), '.'], act: 'Leave', danger: true, icon: 'pencil' }).then((go) => {
      if (!go) return;
      unsavedWork.clear();
      location.hash = target;
    });
    markNav(shownHash);
    return;
  }
  unsavedWork.clear();
  shownHash = hash;
  // Old widget bookmarks keep working. Overview returns to the mode last chosen.
  if (hash === '#/widgets' || hash === '#/advanced' || hash === '#/standard') {
    localStorage.setItem('tubd.overview.mode', hash === '#/standard' ? 'standard' : 'advanced');
  }
  const advanced = section === 'overview' && localStorage.getItem('tubd.overview.mode') === 'advanced';
  const mine = ++visit;
  pageTitle(welcome ? 'Set up' : advanced ? 'Advanced overview' : PAGE_TITLES[section] ?? '');
  stopPolling();
  document.body.dataset.page = welcome ? 'welcome' : section;
  // First-run setup has no side menu, so a stray click can't leave it; Open dashboard and Done are the ways out.
  document.body.classList.toggle('onboarding', !!welcome);
  showMachines();
  const go = () => {
    const show = fleet ? showFleet(fleet[1]) : connect
      ? finishCloudflare(new URLSearchParams(connect[1]))
      : approve
        ? showApprove(approve[1])
      : welcome
        ? showWelcome(Number(welcome[1] ?? 1))
        : tub
          ? showTub(decodeURIComponent(tub[1]), tub[2])
          : core
            ? showCore(decodeURIComponent(core[1]))
          : project
            ? (project[2] ? showProjectNetwork(decodeURIComponent(project[1])) : showProject(decodeURIComponent(project[1])))
            : settings
              ? showSettings(settings[1])
              : hash.startsWith('#/metrics')
                ? showMetrics()
              : hash.startsWith('#/templates')
                ? showTemplates()
              : cdnRoute(hash) ? showCdn()
              : hash.startsWith('#/tubs')
                ? showTubs()
                : showOverview(advanced);
    show.catch((err) => mine === visit && render(errorBox(err)));
    main.focus({ preventScroll: true });
  };
  // Pages cross-fade, and a tub's name carries from the list into its page.
  const vt = /** @type {any} */ (document).startViewTransition;
  if (vt && !matchMedia('(prefers-reduced-motion: reduce)').matches && main.childElementCount) {
    // A second navigation skips the first animation, and a busy or hidden
    // window can drop it. The DOM update still runs.
    vt.call(document, go).ready.catch((/** @type {unknown} */ error) => {
      if (!(error instanceof DOMException && ['AbortError', 'TimeoutError', 'InvalidStateError'].includes(error.name))) throw error;
    });
  } else go();
}

/** @type {number | undefined} */
let receiptTimer;
// Back at the dashboard: what an agent needs shows at once, not at the next round.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !side.hidden && receiptTimer !== undefined) void pullPending();
});

async function start() {
  // Sign in with shebang comes back with ?error= when something went wrong.
  const q = new URLSearchParams(location.search);
  const back = q.get('error');
  if (back) {
    history.replaceState(null, '', location.pathname + location.hash);
    toast(back, 'bad');
  }
  try {
    const setup = await api('GET', '/v1/setup');
    if (setup.embed) sherlockOrigin = setup.embed;
    if (setup.needed) return showSetup(setup.shebang);
    const me = await api('GET', '/v1/session').catch((err) => {
      if (err instanceof ApiError) return undefined;
      throw err;
    });
    if (!me) { updateOwner({}); return showSignIn(setup); }
    updateOwner(me);
    try {
      const started = Number(sessionStorage.getItem('connect-sign-in'));
      sessionStorage.removeItem('connect-sign-in');
      if (started && Date.now() - started < 600000 && (!location.hash || location.hash === '#/')) {
        returningToConnect = !back;
        history.replaceState(null, '', '/#/settings/services');
      }
    } catch {}
    await machines.ready();
    chrome(true);
    if (receiptTimer === undefined) {
      await pullReceipts();
      await pullPending();
      pullBusy();
      receiptTimer = window.setInterval(() => {
        if (!away && !document.hidden && !side.hidden) {
          pullReceipts();
          pullPending();
          // Every other time: the list of tubs costs more than the activity feed.
          if ((busyTicks = (busyTicks + 1) % 2) === 0) pullBusy();
        }
      }, POLL_MS);
    }
    /** @type {Instance} */
    const inst = await api('GET', '/v1/instance');
    if (inst) {
      updateHomeMark(inst);
    }
    if (inst && !inst.onboarded && !location.hash.startsWith('#/welcome') && !location.hash.startsWith('#/connect/') && !location.hash.startsWith('#/approve')) {
      location.hash = '#/welcome';
      return; // hashchange routes
    }
    route();
    // Coming back from signing in to Connect is something half done; the notice waits.
    if (inst && !returningToConnect) askTerms(inst);
  } catch (err) {
    render(errorBox(err));
  }
}

document.getElementById('signout')?.addEventListener('click', async () => {
  // Signing out loses unsaved edits as surely as leaving the page does.
  const lost = lostWork();
  if (lost && !(await confirmDialog({ title: 'Sign out?', words: ['You’ll lose unsaved changes to ', notable(lost), '.'], act: 'Sign out', danger: true, icon: 'logout' }))) return;
  await endSession();
});

async function endSession() {
  unsavedWork.clear();
  await api('DELETE', '/v1/session').catch(() => undefined);
  updateOwner({});
  showSignIn();
}
window.addEventListener('hashchange', () => {
  if (!side.hidden) {
    route();
    pullPending();
  }
});
start();
