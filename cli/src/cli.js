#!/usr/bin/env node
// @ts-check
// shebang-tubs: the command line AI agents use to work with a shebang tubs
// instance (tubd). `login` gets a key through a device flow the owner approves
// in the dashboard; every other command calls tubd's HTTP API with that key,
// which the agent never sees.

import { backup, recover } from './recovery.js';
import { serve } from './balance.js';
import { spawn } from 'node:child_process';
import { openAsBlob, linkSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { hostname, userInfo, platform } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import {
  credentialsPath, forgetInstance, keyPrefix, normaliseUrl, readCredentials, readPending, resolve,
  saveInstance, writePending,
} from './credentials.js';
import { accountWarning, packTub, tubName } from './pack.js';
import { readSite, runSite, SiteError, WRANGLER_NAMES } from './site.js';
import { STARTERS, StarterError, TUB_NAME, writeStarter } from './starters.js';
import * as machines from './ssh.js';
import { ZipTooLarge } from './zip.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
/**
 * The assistant running this, for its logo on the owner's map: each marks the terminals it opens. Claude Code comes
 * last, because an assistant it starts has its mark as well as their own.
 */
const ASSISTANT = (() => {
  const e = process.env;
  if (e.CODEX_THREAD_ID || e.CODEX_SANDBOX || e.CODEX_CI) return 'codex';
  if (e.GEMINI_CLI) return 'gemini';
  if (e.CURSOR_AGENT) return 'cursor';
  if (e.OPENCODE || e.OPENCODE_CLIENT) return 'opencode';
  if (e.COPILOT_CLI) return 'copilot';
  if (e.CLAUDECODE) return 'claude';
  return /claude|codex|gemini|cursor|copilot|opencode/i.exec(e.AI_AGENT ?? '')?.[0].toLowerCase();
})();
const UA = `shebang-tubs/${VERSION}${ASSISTANT ? ` (${ASSISTANT})` : ''}`;
/**
 * How this copy was run, for the commands it suggests: `npx -y <address>` when npx installed it from an address
 * (an instance serves its own copy at /cli/<version>.tgz; npx records the address in its install folder), else the
 * npm name.
 */
const NPX = (() => {
  try {
    const install = new URL('../../../package.json', import.meta.url); // <npx folder>/node_modules/shebang-tubs/src/cli.js
    const spec = JSON.parse(readFileSync(install, 'utf8')).dependencies?.['shebang-tubs'];
    if (typeof spec === 'string' && /^https?:\/\/\S+$/.test(spec)) return `npx -y ${spec}`;
  } catch {
    // not run through npx from an address
  }
  return 'npx -y shebang-tubs';
})();
const MAX_ZIP = 1024 ** 3;

class CliError extends Error {
  /** @param {string} message @param {number} [code] */
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const usageError = (msg) => new CliError(msg, 2);
const notLoggedIn = (url) => new CliError(`Not logged in to ${url} (or the key was revoked). Run: ${NPX} login ${url}`);

// --- arguments -------------------------------------------------------------

const OPTIONS = /** @type {const} */ ({
  url: { type: 'string' },
  name: { type: 'string' },
  connect: { type: 'string' },
  'passphrase-env': { type: 'string' },
  'password-env': { type: 'string' },
  user: { type: 'string' },
  message: { type: 'string' },
  service: { type: 'string' },
  tail: { type: 'string' },
  limit: { type: 'string' },
  confirm: { type: 'string' },
  output: { type: 'string', short: 'o' },
  note: { type: 'string' },
  domain: { type: 'string' },
  start: { type: 'string' },
  color: { type: 'string' },
  description: { type: 'string' },
  branch: { type: 'string' },
  dir: { type: 'string' },
  template: { type: 'boolean' },
  offline: { type: 'boolean' },
  code: { type: 'boolean' },
  public: { type: 'boolean' },
  force: { type: 'boolean' },
  fresh: { type: 'boolean' },
  'signed-in': { type: 'boolean' },
  pages: { type: 'string' },
  shots: { type: 'string' },
  open: { type: 'boolean' },
  'no-wait': { type: 'boolean' },
  'no-ssh': { type: 'boolean' },
  'no-cache': { type: 'boolean' },
  'add-env': { type: 'string' },
  'revert-on-failure': { type: 'boolean' },
  reveal: { type: 'boolean' },
  apply: { type: 'boolean' },
  unset: { type: 'string', multiple: true },
  follow: { type: 'boolean', short: 'f' },
  wait: { type: 'boolean' },
  timeout: { type: 'string' },
  priority: { type: 'string' },
  cpus: { type: 'string' },
  memory: { type: 'string' },
  'memory-high': { type: 'string' },
  'memory-low': { type: 'string' },
  pids: { type: 'string' },
  max: { type: 'string' },
  input: { type: 'string' },
  secrets: { type: 'boolean' },
  why: { type: 'string' },
  tub: { type: 'string' },
  needs: { type: 'string' },
  about: { type: 'string' },
  json: { type: 'boolean' },
  stdin: { type: 'boolean' },
  pack: { type: 'string' },
  port: { type: 'string' },
  host: { type: 'string' },
  root: { type: 'string' },
  'build-cmd': { type: 'string' },
  'start-cmd': { type: 'string' },
  dockerfile: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
});

/** @typedef {{[k: string]: string | boolean | undefined}} Flags */

/** @param {string[]} argv */
function parse(argv) {
  try {
    const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
    return { flags: /** @type {Flags} */ (values), positionals };
  } catch (err) {
    throw usageError(`${err instanceof Error ? err.message : err}\nRun: ${NPX} help`);
  }
}

// --- output ----------------------------------------------------------------

/** @param {string} text @returns {void} */
const out = (text) => void process.stdout.write(text.endsWith('\n') ? text : text + '\n');
/** @param {unknown} value @returns {void} */
const json = (value) => out(JSON.stringify(value, null, 2));
/** @param {string} text @returns {void} */
const warn = (text) => void process.stderr.write(text + '\n');

// --- HTTP ------------------------------------------------------------------

/**
 * @param {string} url
 * @param {RequestInit} init
 */
async function reach(url, init) {
  try {
    return await fetch(url, { ...init, headers: { 'user-agent': UA, ...(init.headers ?? {}) } });
  } catch (err) {
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : err instanceof Error ? err.message : String(err);
    throw new CliError(`Could not reach ${new URL(url).origin}: ${cause}`);
  }
}

/** @param {Response} res */
async function bodyOf(res) {
  const text = await res.text();
  try {
    return { data: text ? JSON.parse(text) : null, text };
  } catch {
    return { data: null, text };
  }
}

/** Turns a tubd error response into a CliError: its {error, message?} or the status. */
async function failure(res) {
  const { data, text } = await bodyOf(res);
  if (data && typeof data === 'object' && typeof data.error === 'string') {
    const head = data.message && data.message !== data.error ? `${data.error}: ${data.message}` : data.error;
    // A deploy that fails its checks says which, one per line.
    const issues = Array.isArray(data.issues) ? data.issues.filter((i) => i && typeof i.message === 'string').map((i) => `- ${i.service ? `${i.service}: ` : ''}${i.message}`) : [];
    return new CliError(issues.length ? `${head}:\n${issues.join('\n')}` : head);
  }
  return new CliError(`HTTP ${res.status}${text ? `: ${text.slice(0, 500)}` : ''}`);
}

/** @param {Flags} flags */
function session(flags) {
  let r;
  try {
    r = resolve(/** @type {string | undefined} */ (flags.url));
  } catch (err) {
    throw usageError(err instanceof Error ? err.message : String(err));
  }
  if (!r.url) throw new CliError(`Not logged in. Run: ${NPX} login <instance url>`);
  if (!r.key) throw notLoggedIn(r.url);
  return /** @type {{url: string, key: string, saved?: import('./credentials.js').Saved, fromEnv: boolean}} */ (r);
}

/**
 * Calls tubd with the saved key. Exits on 401 and on tubd errors.
 * @param {{url: string, key: string}} s
 * @param {string} method
 * @param {string} p path and query
 * @param {{json?: unknown, body?: BodyInit, headers?: Record<string, string>, waitForCluster?: boolean}} [opts]
 */
async function call(s, method, p, opts = {}) {
  /** @type {Record<string, string>} */
  const headers = { authorization: `Bearer ${s.key}`, ...(opts.headers ?? {}) };
  let body = opts.body;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  const send = () => reach(s.url + p, { method, headers, body, ...(p.startsWith('/v1/cluster/') ? { redirect: 'error' } : {}) });
  let res = await send();
  // Only a controller's explicit pre-operation lock refusal is safe to retry.
  // Never replay a timeout, failed rollout, occupied name or ambiguous error.
  if (opts.waitForCluster) {
    const until = Date.now() + 120_000;
    for (let delay = 1000; res.status === 409 && Date.now() + delay <= until; delay = Math.min(15_000, delay * 2)) {
      const reason = await res.clone().json().catch(() => null);
      if (reason?.error !== 'cluster change in progress') break;
      await res.body?.cancel();
      if (delay === 1000) warn('Another cluster change is in progress. Waiting up to two minutes to start this deployment…');
      await sleep(delay);
      res = await send();
    }
  }
  if (res.status === 401) throw notLoggedIn(s.url);
  if (!res.ok) throw await failure(res);
  return res;
}

/** Whether the tub exists on the instance (any answer but 404 counts as yes, so nothing is assumed away). */
async function tubExists(s, name) {
  const res = await reach(s.url + tub(name), { method: 'GET', headers: { authorization: `Bearer ${s.key}` } });
  if (res.status === 401) throw notLoggedIn(s.url);
  await res.arrayBuffer().catch(() => undefined);
  return res.status !== 404;
}

/** Files in <dir>/<sub>, at any depth (stops at the first). */
function hasFiles(dir, sub) {
  const d = path.join(dir, sub);
  if (!existsSync(d) || !statSync(d).isDirectory()) return false;
  return readdirSync(d, { recursive: true, withFileTypes: true }).some((e) => e.isFile());
}

/** Prints a response: JSON pretty, text as it is. */
async function show(res) {
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('json')) {
    const { data, text } = await bodyOf(res);
    if (data !== null || !text) return json(data);
    return out(text);
  }
  if (type.startsWith('text/') || !type) {
    const text = await res.text();
    if (text) out(text);
    return;
  }
  process.stdout.write(Buffer.from(await res.arrayBuffer()));
}

/** @param {string} name */
const tub = (name) => `/v1/tubs/${encodeURIComponent(name)}`;

/** @param {Record<string, string | undefined>} q */
function query(q) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params.set(k, v);
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** The passphrase from the variable --passphrase-env names; never from argv. */
function passphrase(flags) {
  const name = flags['passphrase-env'];
  if (name === undefined) return undefined;
  if (typeof name !== 'string' || !name) throw usageError('--passphrase-env needs the name of an environment variable.');
  const value = process.env[name];
  if (!value) throw new CliError(`The environment variable ${name} (named by --passphrase-env) is not set or empty.`);
  return value;
}

/** --no-cache: build every image from scratch, pulling newer base images. */
const noCacheFlag = (flags) => (flags['no-cache'] ? { noCache: 'true' } : {});

/** The password from the variable --password-env names; never from argv. */
function passwordFlag(flags) {
  const name = flags['password-env'];
  if (name === undefined) return undefined;
  if (typeof name !== 'string' || !name) throw usageError('--password-env needs the name of an environment variable.');
  const value = process.env[name];
  if (!value) throw new CliError(`The environment variable ${name} (named by --password-env) is not set or empty.`);
  return value;
}

/** @param {string[]} args @param {number} n @param {string} usage */
function need(args, n, usage) {
  if (args.length < n) throw usageError(`Usage: ${NPX} ${usage}`);
}

// --- login -----------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} url @param {unknown} body */
async function postOpen(url, body) {
  const res = await reach(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const { data, text } = await bodyOf(res);
  return { status: res.status, ok: res.ok, data, text };
}

function openBrowser(url) {
  const os = platform();
  const cmd = os === 'darwin' ? 'open' : os === 'win32' ? 'cmd' : 'xdg-open';
  const args = os === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch {
    // The link is printed anyway.
  }
}

/** Revokes a key on the server; 401 and 404 count as already gone. */
async function revoke(url, key) {
  try {
    const res = await fetch(`${url}/v1/agents/self`, { method: 'DELETE', headers: { authorization: `Bearer ${key}`, 'user-agent': UA } });
    return res.ok || res.status === 401 || res.status === 404 ? 'revoked' : `HTTP ${res.status}`;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** @param {string[]} args @param {Flags} flags */
async function login(args, flags) {
  const given = args[0] ?? /** @type {string | undefined} */ (flags.url) ?? process.env.SHEBANG_TUBS_URL ?? readCredentials().default;
  if (!given) throw usageError(`Usage: ${NPX} login <instance url>`);
  let url;
  try {
    url = normaliseUrl(given);
  } catch (err) {
    throw usageError(err instanceof Error ? err.message : String(err));
  }
  const named = typeof flags.name === 'string' && flags.name.trim() ? flags.name.trim() : undefined;
  // With the instance's connect code (the owner's Connect an agent text): signed in at once, nobody approves.
  if (typeof flags.connect === 'string') {
    const name = named ?? defaultAgentName();
    const r = await postOpen(`${url}/v1/agent-login/code`, { code: flags.connect.trim(), name });
    const d = r.data;
    if (r.ok && d && typeof d.access_token === 'string') {
      writePending(url, undefined);
      await finishLogin(url, { name }, d, flags);
      return;
    }
    if (r.status === 404) throw new CliError(`${url} does not take connect codes (HTTP 404): it is older than tubd 0.41. Run ${NPX} login ${url} to sign in with the owner's approval instead.`);
    const why = d && typeof d.message === 'string' ? d.message : d && typeof d.error === 'string' ? d.error : `HTTP ${r.status}`;
    throw new CliError(`Login with the connect code failed: ${why}`);
  }
  let pending = readPending(url);
  // Carrying on needs no --name; a different --name asks again under that name.
  if (pending && named && pending.name !== named) pending = undefined;
  const name = pending?.name ?? named ?? defaultAgentName();
  if (pending) {
    out(`Continuing the login started earlier for ${url}.`);
  } else {
    const started = await postOpen(`${url}/v1/agent-login/device`, { name, url: given.trim() });
    const d = started.data;
    if (!started.ok || !d || typeof d.device_code !== 'string' || typeof d.user_code !== 'string') {
      const why = d && typeof d.error === 'string' ? d.error : `HTTP ${started.status}`;
      throw new CliError(started.status === 404 ? `${url} does not offer agent login (HTTP 404). Is it a shebang tubs instance, and up to date?` : `Login could not start: ${why}`);
    }
    pending = {
      device_code: d.device_code,
      user_code: d.user_code,
      verification_uri: d.verification_uri,
      verification_uri_complete: d.verification_uri_complete ?? d.verification_uri,
      interval: typeof d.interval === 'number' && d.interval >= 0 ? d.interval : 5,
      expiresAt: Date.now() + (typeof d.expires_in === 'number' && d.expires_in > 0 ? d.expires_in : 600) * 1000,
      name,
      instance: d.instance,
    };
    writePending(url, pending);
  }

  const link = pending.verification_uri_complete ?? `${url}/`;
  const minutes = Math.max(1, Math.round((pending.expiresAt - Date.now()) / 60000));
  out('');
  out(`  Code:  ${spaced(pending.user_code)}`);
  out(`  Link:  ${link}`);
  out('');
  out(`Send this link to the owner of ${pending.instance?.name ?? url} and wait for them to approve "${name}". The code expires in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  if (flags.open) openBrowser(link);

  if (flags['no-wait']) {
    out(`When they have approved it, run: ${NPX} login ${url}`);
    return;
  }
  out('Waiting for approval...');

  let interval = pending.interval * 1000;
  while (Date.now() < pending.expiresAt) {
    await sleep(Math.min(interval, Math.max(0, pending.expiresAt - Date.now())));
    let polled;
    try {
      polled = await postOpen(`${url}/v1/agent-login/token`, { device_code: pending.device_code });
    } catch {
      continue; // a network blip: try again at the next interval
    }
    const d = polled.data;
    if (polled.ok && d && typeof d.access_token === 'string') {
      writePending(url, undefined);
      await finishLogin(url, pending, d, flags);
      return;
    }
    const error = d && typeof d.error === 'string' ? d.error : undefined;
    if (error === 'authorization_pending' || error === undefined) continue;
    if (error === 'slow_down') {
      interval += 5000;
      continue;
    }
    writePending(url, undefined);
    if (error === 'access_denied') throw new CliError(`The owner declined this login. Run ${NPX} login ${url} to ask again.`);
    if (error === 'expired_token') throw new CliError(`The login code expired before it was approved. Run ${NPX} login ${url} for a new one.`);
    if (error === 'invalid_grant') throw new CliError(`The instance no longer knows this login code (already used or cancelled). Run ${NPX} login ${url} for a new one.`);
    throw new CliError(`Login failed: ${error}`);
  }
  writePending(url, undefined);
  throw new CliError(`The login code expired before it was approved. Run ${NPX} login ${url} for a new one.`);
}

/** @param {string} url @param {{ name: string, instance?: any }} pending @param {any} d the token response @param {Flags} flags */
async function finishLogin(url, pending, d, flags) {
  const key = d.access_token;
  const instance = d.instance && typeof d.instance === 'object' ? d.instance : pending.instance ?? {};
  const agentName = typeof d.name === 'string' && d.name ? d.name : pending.name;
  const earlier = readCredentials().instances[url];
  try {
    saveInstance(url, {
      key,
      keyId: typeof d.key_id === 'string' ? d.key_id : undefined,
      name: agentName,
      instance: { name: instance.name, version: instance.version },
      savedAt: new Date().toISOString(),
    });
  } catch (err) {
    // The key exists only in this process now; take it back rather than lose it.
    await revoke(url, key);
    throw new CliError(`Approved, but the key could not be saved to ${credentialsPath()}: ${err instanceof Error ? err.message : err}. It was revoked; fix the folder and log in again.`);
  }
  // Before the old key goes: an agent the owner already allowed keeps its place.
  machines.dropPasses();
  const replaced = earlier?.key && earlier.key !== key ? earlier.key : undefined;
  if (flags['no-ssh']) machines.tell(url, { off: true });
  const ssh = flags['no-ssh'] ? undefined : await setUpSsh({ url, key }, replaced).catch((err) => `SSH between your owner's machines is not set up: ${err instanceof Error ? err.message : err}`);
  // The key this login replaces was only ever in the file, so nothing else can be using it.
  if (replaced) await revoke(url, replaced);
  out(`Logged in to ${instance.name ?? new URL(url).host} (${url}) as ${agentName}. Key ${keyPrefix(key)} saved to ${credentialsPath()}.`);
  if (ssh) out(ssh);
}

function defaultAgentName() {
  let user = 'agent';
  try {
    user = userInfo().username || user;
  } catch {
    // no passwd entry (some containers)
  }
  return `${user}@${hostname()}`;
}

/** "ABCD-EFGH" -> "A B C D - E F G H" */
const spaced = (code) => String(code).split('').join(' ');

// --- logout and status -------------------------------------------------------

/** @param {string[]} args @param {Flags} flags */
async function logout(args, flags) {
  const c = readCredentials();
  const given = args[0] ?? /** @type {string | undefined} */ (flags.url);
  const url = given ? normaliseUrl(given) : c.default;
  const saved = url ? c.instances[url] : undefined;
  if (!url || !saved) {
    if (process.env.SHEBANG_TUBS_KEY) {
      throw new CliError('Nothing saved to log out of; the key comes from SHEBANG_TUBS_KEY. Unset it to stop using it.');
    }
    out(url ? `Not logged in to ${url}.` : 'Not logged in.');
    return;
  }
  const result = await revoke(url, saved.key);
  forgetInstance(url);
  closeSsh(url);
  out(`Logged out of ${saved.instance?.name ?? url} (${url}). Key ${keyPrefix(saved.key)} ${result === 'revoked' ? 'revoked and' : `could not be revoked (${result}) but was`} removed from ${credentialsPath()}.`);
}

/** @param {string[]} _args @param {Flags} flags */
async function status(_args, flags) {
  const s = session(flags);
  const res = await call(s, 'GET', '/v1/session');
  const { data } = await bodyOf(res);
  const lines = [
    `Instance: ${s.saved?.instance?.name ?? new URL(s.url).host} (${s.url})`,
    `Agent:    ${data?.agent?.name ?? s.saved?.name ?? (data?.kind === 'key' ? 'the instance API key' : '?')}`,
    `Key:      ${keyPrefix(s.key)}${s.fromEnv ? ' (from SHEBANG_TUBS_KEY)' : ''}`,
  ];
  if (s.saved?.instance?.version) lines.splice(1, 0, `Version:  ${s.saved.instance.version}`);
  const others = Object.keys(readCredentials().instances).filter((u) => u !== s.url);
  if (others.length) lines.push(`Also saved: ${others.join(', ')} (pick one with --url)`);
  out(lines.join('\n'));
}

// --- ssh ---------------------------------------------------------------------

/**
 * Tells the instance about this machine and lets its certificates in here.
 * @param {{url: string, key: string}} s @param {string} [previous] the key this login replaces @param {number} [port]
 * @param {boolean} [auto] nobody asked: it can't undo what the owner removed
 * @returns {Promise<string | undefined>} what to say about it
 */
async function setUpSsh(s, previous, port, auto) {
  const body = { publicKey: await machines.publicKey(), machine: await machines.facts(port), ...(previous ? { previous } : {}), ...(auto ? { auto } : {}) };
  const res = await reach(`${s.url}/v1/ssh/self`, { method: 'POST', headers: { authorization: `Bearer ${s.key}`, 'content-type': 'application/json' }, body: JSON.stringify(body), ...(auto ? { signal: AbortSignal.timeout(10_000) } : {}) });
  if (res.status === 404) return undefined; // an instance from before this
  if (!res.ok) throw await failure(res);
  const { data } = await bodyOf(res);
  const added = data.state !== 'off' && machines.trust(data.authority, data.principal);
  if (data.state !== 'off') machines.remember(s.url, data.authority);
  machines.toldNow(s.url, port);
  if (auto) return added ? `Tubs added one line to ~/.ssh/authorized_keys for SSH between the owner's machines. It won't work until the owner presses Allow in Settings › Agents. To undo, run: ${NPX} ssh off` : undefined;
  return [
    data.state === 'on' ? `SSH: on as ${data.machine}. List machines with: ${NPX} ssh` : 'SSH is waiting for approval. Ask the owner to press Allow in Settings › Agents.',
    ...(added ? ["Added one line to ~/.ssh/authorized_keys, so the owner's allowed agents can connect to this account. Undo it with: " + `${NPX} ssh off`] : []),
    ...(body.machine.sshd ? [] : [`Nothing answers on port ${body.machine.port} here, so other machines can't connect to this one yet. Ask the owner before turning on SSH (macOS: Remote Login).`]),
  ].join('\n');
}

/**
 * Keeps SSH set up without anyone running a command for it: an agent from
 * before SSH joins, and a machine with a new address says so. Never in the way:
 * it runs after the command, and what goes wrong waits for the next time.
 * @param {string | undefined} given --url
 */
async function keepSsh(given) {
  try {
    const s = resolve(given);
    if (!s.url || !s.key || s.fromEnv || !machines.due(s.url)) return;
    machines.tellLater(s.url);
    const said = await setUpSsh({ url: s.url, key: s.key }, undefined, machines.told(s.url).port, true);
    if (said) process.stderr.write(said + '\n');
  } catch {
    // SSH is extra: the command itself went fine
  }
}

/** Takes this machine's trust in the instance back. @param {string} url */
function closeSsh(url) {
  machines.dropPasses();
  const authority = machines.trusted()[url];
  if (!authority) return false;
  machines.remember(url, undefined);
  return machines.distrust(authority);
}

const SSH_USAGE = 'ssh | ssh <machine> [command...] | ssh setup [--port n] | ssh off';

/** Everything after the machine's name belongs to the command there, dashes and all. @param {string[]} argv */
async function ssh(argv) {
  let at = 0;
  while (at < argv.length && argv[at]?.startsWith('-')) at += argv[at] === '--url' ? 2 : 1;
  const { flags } = parse(argv.slice(0, at));
  if (flags.help) return out(commandHelp('ssh'));
  const [machine, ...command] = argv.slice(at);
  if (machine === 'off') {
    const s = session({ ...flags, ...parse(command).flags });
    const closed = closeSsh(s.url);
    machines.tell(s.url, { off: true });
    return out(closed ? 'Removed the line from ~/.ssh/authorized_keys. Agents can no longer connect to this account.' : 'This account was not open to agents.');
  }
  if (machine === 'setup') {
    const more = parse(command).flags;
    const port = more.port === undefined ? undefined : Number(more.port);
    if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw usageError('--port is a number from 1 to 65535');
    const said = await setUpSsh(session({ ...flags, ...more }), undefined, port);
    return out(said ?? 'This version of Tubs doesn’t support SSH between machines. Ask the owner to update Tubs.');
  }
  const s = session(flags);
  await keepSsh(s.url);
  if (machine === undefined) {
    const { data } = await bodyOf(await call(s, 'GET', '/v1/ssh/self'));
    if (flags.json) return json(data);
    if (data.state === 'unknown') return out(`SSH is off here. To turn it on, run: ${NPX} ssh setup`);
    if (data.state === 'off') return out('The owner removed this machine. They can allow it again in Settings › Agents.');
    if (data.state === 'waiting') return out('Waiting for the owner. They press Allow on the Agents page in Settings.');
    if (!data.machines.length) return out('No other machines yet. One appears when an agent signs in there.');
    return out(data.machines.map((/** @type {any} */ m) => `${m.name}  ${m.user}, ${m.os}  ${!m.ssh ? 'off' : m.sudo ? 'on, with sudo' : 'on, no sudo'}`).join('\n'));
  }
  const pass = await machines.passFor(s.url, machine, async () => (await bodyOf(await call(s, 'POST', '/v1/ssh/self/certificate', { json: { machine } }))).data);
  try {
    process.exitCode = await machines.open(pass, command);
  } catch (err) {
    throw new CliError(err instanceof Error ? err.message : String(err), 255);
  }
}

// --- the guide ---------------------------------------------------------------

/** The guide shipped in this package (guide/), or the repository's own while developing. */
const GUIDE_DIR = [new URL('../guide/', import.meta.url), new URL('../../guide/', import.meta.url)].map((u) => u.pathname).find((d) => existsSync(path.join(d, 'README.md')));
const GUIDE_TOPICS = ['sites', 'accounts', 'services', 'relay', 'data', 'ui', 'commands', 'format'];

/**
 * The instance's guide when logged in (it knows the instance's address and
 * version), else the copy in this package, so it works offline.
 * @param {string[]} args @param {Flags} flags
 */
async function guide(args, flags) {
  const topic = args[0];
  if (topic !== undefined && !GUIDE_TOPICS.includes(topic)) throw usageError(`No guide topic ${topic}. The topics: ${GUIDE_TOPICS.join(', ')}.`);
  const p = topic ? `/v1/guide/${topic}` : '/v1/guide';
  /** @type {string | undefined} */
  let url;
  let why = 'not logged in';
  try {
    const s = session(flags);
    url = s.url;
    const res = await call(s, 'GET', p);
    if ((res.headers.get('content-type') ?? '').includes('markdown')) return out((await res.text()).trimEnd());
    why = `${s.url} answered with something other than the guide`;
  } catch (err) {
    if (err instanceof CliError && err.code === 2) throw err;
    if (url) why = err instanceof Error ? err.message : String(err);
  }
  if (!GUIDE_DIR) throw new CliError(`The guide is not in this copy of shebang-tubs, and the instance did not answer (${why}).`);
  warn(`The guide bundled with shebang-tubs ${VERSION} (${why}). The instance's own may be newer.`);
  const text = readFileSync(path.join(GUIDE_DIR, topic ? `${topic}.md` : 'README.md'), 'utf8');
  out(text.replaceAll('{{rules}}', `## The owner's house rules\n\nRead them on the instance: ${NPX} rules`).replaceAll('{{cli}}', NPX).replaceAll('{{url}}', url ?? '<instance URL>').replaceAll('{{version}}', 'x.y.z').trimEnd());
}

const KEYS_USAGE = 'keys | keys set <NAME> [--about text] | keys rm <NAME>';

/**
 * Shared keys: kept once on the instance for every tub whose tub.yaml needs
 * them. A value never goes on the command line (shell history, process
 * lists): it is piped in, or typed at a prompt that does not echo it.
 * @param {string[]} args @param {Flags} flags
 */
async function keys(args, flags) {
  const s = session(flags);
  const [sub, name] = args;
  if (sub === undefined) {
    const r = /** @type {{keys: {key: string, about?: string, length: number, setAt: string, tubs: string[]}[], wanted: {key: string, about?: string, tubs: string[]}[]}} */ ((await bodyOf(await call(s, 'GET', '/v1/keys'))).data);
    if (flags.json) return json(r);
    const lines = r.keys.length
      ? ['Shared keys (values are never shown):', ...r.keys.map((k) => `  ${k.key}${k.about ? `  ${k.about}` : ''}  (${k.length} characters, ${k.tubs.length ? `in ${k.tubs.join(', ')}` : 'no tub uses it yet'})`)]
      : ['No shared keys yet.'];
    if (r.wanted.length) {
      lines.push('', 'Needed by tubs, and nobody has given them yet (ask the owner once, then keys set):');
      for (const w of r.wanted) lines.push(`  ${w.key}${w.about ? `  ${w.about}` : ''}  (${w.tubs.join(', ')})`);
    }
    return out(lines.join('\n'));
  }
  if (sub === 'set') {
    if (!name || args.length > 2 || name.includes('=')) throw usageError(`Usage: ${NPX} keys set <NAME> [--about text], with the value piped in or typed at the prompt (never on the command line)`);
    const value = (process.stdin.isTTY ? await askHidden(`Value for ${name} (not shown): `) : await readStdin()).replace(/\r?\n$/, '');
    if (!value) throw usageError('No value given: pipe it in, or type it at the prompt.');
    const r = /** @type {{key: string, replaced: boolean, tubs: {name: string, applied?: boolean, error?: string}[]}} */ ((await bodyOf(await call(s, 'PUT', `/v1/keys/${encodeURIComponent(name)}`, { json: { value, ...(typeof flags.about === 'string' ? { about: flags.about } : {}) } }))).data);
    if (flags.json) return json(r);
    const done = r.tubs.filter((t) => !t.error);
    const failed = r.tubs.filter((t) => t.error);
    out([
      `${r.replaced ? 'Replaced' : 'Kept'} ${r.key}.`,
      done.length ? `Now in ${done.map((t) => `${t.name}${t.applied ? ' (restarted)' : ''}`).join(', ')}.` : 'No tub needed it yet: tubs whose tub.yaml needs it get it when they deploy.',
      ...failed.map((t) => `Not in ${t.name}: ${t.error}`),
    ].join('\n'));
    return;
  }
  if (sub === 'rm' || sub === 'remove') {
    if (!name) throw usageError(`Usage: ${NPX} ${KEYS_USAGE}`);
    const r = /** @type {{removed: string, keptBy: string[]}} */ ((await bodyOf(await call(s, 'DELETE', `/v1/keys/${encodeURIComponent(name)}`))).data);
    if (flags.json) return json(r);
    return out(`Forgot ${r.removed}.${r.keptBy.length ? ` ${r.keptBy.join(', ')} still ${r.keptBy.length === 1 ? 'has' : 'have'} it in .env.` : ''}`);
  }
  throw usageError(`Usage: ${NPX} ${KEYS_USAGE}`);
}

/** Reads a line from the terminal without echoing it. @param {string} prompt @returns {Promise<string>} */
function askHidden(prompt) {
  return new Promise((resolve, reject) => {
    process.stderr.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    let got = '';
    /** @param {Buffer} buf */
    const onData = (buf) => {
      for (const ch of buf.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new CliError('Cancelled.', 130));
        if (ch === '\u007f' || ch === '\b') got = got.slice(0, -1);
        else got += ch;
      }
    };
    /** @param {Error} [err] */
    const finish = (err) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
      if (err) reject(err);
      else resolve(got);
    };
    stdin.on('data', onData);
  });
}

/** @param {string[]} _args @param {Flags} flags */
async function rules(_args, flags) {
  const r = /** @type {{ rules?: string[] }} */ (await (await call(session(flags), 'GET', '/v1/rules')).json());
  out(r.rules?.length ? r.rules.map((t) => `- ${t}`).join('\n') : 'The owner set no house rules.');
}

// --- tub commands ----------------------------------------------------------

/** @param {string[]} args @param {Flags} flags */
/**
 * @param {string[]} args
 * @param {Record<string, any>} flags
 */
async function dev(args, flags) {
  if (args.length !== 1) throw usageError(`Usage: ${NPX} dev <dir> [--port 8787] [--host 127.0.0.1]`);
  const port = flags.port === undefined ? 8787 : Number(flags.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || flags.port === '') throw usageError('--port is a port number, such as 8787, or 0 for a free port');
  try {
    const code = await runSite(path.resolve(args[0]), { port, host: flags.host ?? '127.0.0.1', label: args[0], deploy: `${NPX} deploy ${args[0]} --wait` });
    if (code) process.exitCode = 1;
  } catch (err) {
    if (err instanceof SiteError) throw new CliError(err.message, 1);
    throw err;
  }
}

/**
 * Copies a starter into a new folder, the tub's name filled in. No arguments: lists the starters.
 * @param {string[]} args @param {Flags} flags
 */
async function newTub(args, flags) {
  if (!args.length) {
    out([`Starters (${NPX} new <starter> <folder> [--name n]):`, ...Object.entries(STARTERS).map(([k, v]) => `  ${k.padEnd(5)} ${v}`)].join('\n'));
    return;
  }
  if (args.length !== 2) throw usageError(`Usage: ${NPX} new <starter> <folder> [--name n]`);
  const [starter, folder] = args;
  const name = typeof flags.name === 'string' && flags.name ? flags.name : path.basename(path.resolve(folder)).toLowerCase();
  let files;
  try {
    files = writeStarter(starter, path.resolve(folder), name);
  } catch (err) {
    if (err instanceof StarterError) throw usageError(err.message);
    throw err;
  }
  const site = starter === 'page' || starter === 'form';
  out([
    `Wrote ${folder} (${files.length} files), the tub ${name} from the ${starter} starter. Its README says what to change.`,
    '',
    site ? `Try it here:  ${NPX} dev ${folder}` : `Try it here:  cd ${folder} && node init.mjs && docker compose up -d --build`,
    `Deploy it:    ${NPX} deploy ${folder} --wait`,
  ].join('\n'));
}

/**
 * Makes a new tub from an export zip, as it is: its data, restore/ dumps and .env come along
 * (deploy carries code only). The name: --name, else the file's (<name>.tub.zip).
 * @param {string[]} args @param {Flags} flags
 */
async function importTub(args, flags) {
  need(args, 1, 'import <zip> [--name n] [--passphrase-env VAR] [--wait [--timeout s]]');
  const file = path.resolve(args[0]);
  if (!existsSync(file) || !statSync(file).isFile()) throw usageError(`${args[0]} is not a file.`);
  const base = path.basename(file).replace(/(-template)?(\.tub)?\.zip$/i, '').toLowerCase();
  const name = typeof flags.name === 'string' && flags.name ? flags.name : base;
  if (!/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(name)) throw usageError(`${name} can't be a tub name: 3 to 32 lowercase letters, digits and dashes, starting with a letter. Pass one with --name.`);
  const zip = readFileSync(file);
  if (zip.subarray(0, 2).toString('latin1') !== 'PK') throw usageError(`${args[0]} is not a zip file (an export from ${NPX} export).`);
  if (zip.length > MAX_ZIP) throw new CliError(`${args[0]} is larger than the 1 GB an import takes.`);
  const phrase = passphrase(flags);
  const s = session(flags);
  if (await tubExists(s, name)) throw usageError(`${name} already exists here: import makes a new tub. Give it another name with --name, or delete ${name} first.`);
  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/zip', 'content-length': String(zip.length) };
  if (phrase) headers['x-tub-passphrase'] = phrase;
  warn(`Importing ${args[0]} as ${name}, with its data…`);
  const res = await call(s, 'PUT', tub(name), { body: zip, headers });
  if (!flags.wait) return show(res);
  const result = /** @type {Record<string, unknown>} */ ((await bodyOf(res)).data ?? {});
  const health = await waitFor(s, /** @type {string} */ (result.name ?? name), flags);
  json({ ...result, health });
  if (!deployed(health)) process.exitCode = 1;
}

/**
 * Only infer a Workers name when tubd would actually deploy a site.
 * @param {string} dir
 * @param {Flags} flags
 */
async function deployName(dir, flags) {
  if (typeof flags.name === 'string' && flags.name) return flags.name;
  const has = (/** @type {string} */ file) => existsSync(path.join(dir, file));
  if (has('tub.yaml')) return tubName(dir);
  if (['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'].some(has)) return;
  const auto = !flags.pack || flags.pack === 'auto';
  if (auto && has(typeof flags.dockerfile === 'string' ? flags.dockerfile : 'Dockerfile')) return;
  if (!auto && flags.pack !== 'site') return;
  if (!WRANGLER_NAMES.some(has)) return;
  const site = await readSite(dir);
  if (!site.name || !TUB_NAME.test(site.name)) throw usageError(`${site.file} needs a valid tub name. Pass --name with 3 to 32 lowercase letters, digits or dashes, starting with a letter and ending with a letter or digit.`);
  return site.name;
}

/** Fleet deploys and pool updates accept code folders like deploy, plus prepared uploads. */
async function deploymentBody(input) {
  const source = path.resolve(input);
  const info = statSync(source, { throwIfNoEntry: false });
  if (!info) throw usageError(`No such deployment path: ${input}`);
  if (info.isFile() && info.size > 0) return openAsBlob(source);
  if (!info.isDirectory()) throw usageError(`Expected a tub folder, ZIP or nonempty Compose file at ${input}.`);
  if (!['tub.yaml', 'compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'].some(file => existsSync(path.join(source, file))))
    throw usageError(`${input} needs a tub.yaml or Compose file.`);
  try {
    const { zip } = await packTub(source, { maxBytes: MAX_ZIP, warn });
    return zip;
  } catch (err) {
    if (err instanceof ZipTooLarge) throw new CliError(`${input} is too large to deploy. Leave large files out with .tubignore.`);
    throw err;
  }
}

async function deploy(args, flags) {
  need(args, 1, 'deploy <dir> [--name n] [--wait] [--revert-on-failure] [--passphrase-env VAR] [--pack auto|dockerfile|site|static|railpack] [--port p]');
  const dir = path.resolve(args[0]);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw usageError(`${args[0]} is not a folder.`);
  const name = await deployName(dir, flags);
  if (!name) {
    if (existsSync(path.join(dir, 'tub.yaml'))) throw usageError(`${args[0]}/tub.yaml has no top-level name. Add a name field or pass --name <tub>.`);
    throw usageError(`${args[0]} has no tub.yaml. Pass --name <tub> to deploy this folder as it is. Run list first because an existing name updates that tub.`);
  }
  const phrase = passphrase(flags);
  const s = session(flags);
  // Deploys carry code only, so a redeploy never overwrites live data: say so before a new tub starts empty.
  const left = ['data', 'restore'].filter((d) => hasFiles(dir, d));
  if (left.length && !(await tubExists(s, name))) {
    warn(`Note: ${left.map((d) => `${d}/`).join(' and ')} stay${left.length === 1 ? 's' : ''} here: deploy carries code only, so ${name} starts with no data. To move a tub with its data, export it (${NPX} export <tub>) and import the zip (${NPX} import <file>).`);
  }
  const noAccount = await accountWarning(dir);
  if (noAccount) warn(`Warning: ${noAccount}`);
  /** --add-env: values for keys the tub has no value for yet (a required key on a first deploy); never replaces one. */
  let envFile;
  if (flags['add-env'] !== undefined) {
    if (typeof flags['add-env'] !== 'string' || !existsSync(flags['add-env'])) throw usageError(`--add-env ${flags['add-env']}: no such file.`);
    envFile = readFileSync(flags['add-env']);
  }
  let zip;
  try {
    ({ zip } = await packTub(dir, { maxBytes: MAX_ZIP, warn, ...(envFile === undefined ? {} : { env: envFile }) }));
  } catch (err) {
    if (err instanceof ZipTooLarge) throw new CliError(`${args[0]} is too large to deploy: ${err.message} (the limit is 1 GB). Leave large files out with .tubignore.`);
    throw err;
  }
  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/zip', 'content-length': String(zip.length) };
  if (phrase) headers['x-tub-passphrase'] = phrase;
  if (flags['revert-on-failure']) {
    // tubd waits, and puts the version before back if this one fails.
    warn(`Deploying ${name}; if it fails once up, it goes back to the version before…`);
    const res = await call(s, 'PUT', `${tub(name)}${query({ ...buildFlags(flags), ...noCacheFlag(flags), onFailure: 'revert' })}`, { body: zip, headers });
    return showSettled(res);
  }
  const res = await call(s, 'PUT', `${tub(name)}${query({ ...buildFlags(flags), ...noCacheFlag(flags) })}`, { body: zip, headers });
  if (!flags.wait) return show(res);
  const result = /** @type {Record<string, unknown>} */ ((await bodyOf(res)).data ?? {});
  // Long builds often run in the background. Surface issues in the progress
  // output before the wait, and leave the complete JSON on stdout for scripts.
  if (Array.isArray(result.warnings)) {
    for (const w of result.warnings) if (w?.message) warn(`Warning${w.service ? ` (${w.service})` : ''}: ${w.message}`);
  }
  const health = await waitFor(s, /** @type {string} */ (result.name ?? name), flags);
  json({ ...result, health });
  if (!deployed(health)) process.exitCode = 1;
}

/** Up, or there and waiting for its owner to set it up: nothing for the caller to fix. @param {{ state?: string } | undefined} health */
const deployed = (health) => health?.state === 'healthy' || health?.state === 'setup';

/** An accepted release can still have failed to start, even after a successful rollback. @param {Response} res */
async function showSettled(res) {
  const result = /** @type {{health?: {state?: string}}} */ ((await bodyOf(res)).data ?? {});
  json(result);
  if (!deployed(result.health)) process.exitCode = 1;
}

/** @param {string[]} args @param {Flags} flags */
async function redeploy(args, flags) {
  need(args, 1, 'redeploy <tub> [--no-cache] [--wait] [--revert-on-failure]');
  const res = await call(session(flags), 'POST', `${tub(args[0])}/redeploy`, { json: {
    ...(flags['no-cache'] ? { noCache: true } : {}),
    ...(flags.wait ? { wait: true } : {}),
    ...(flags['revert-on-failure'] ? { onFailure: 'revert' } : {}),
  } });
  return flags.wait || flags['revert-on-failure'] ? showSettled(res) : show(res);
}

/**
 * How to build a folder with no compose file (a build pack), from the flags given.
 * @param {Flags} flags @returns {Record<string, string>}
 */
function buildFlags(flags) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [flag, key] of /** @type {const} */ ([['pack', 'pack'], ['port', 'port'], ['root', 'root'], ['build-cmd', 'buildCmd'], ['start-cmd', 'startCmd'], ['dockerfile', 'dockerfile']])) {
    const v = flags[flag];
    if (typeof v === 'string' && v) out[key] = v;
  }
  return out;
}

/**
 * Waits on tubd until the tub is up or has failed (GET /v1/tubs/<name>/wait).
 * tubd sends spaces while it waits, so proxies keep the request open; the
 * answer is the JSON after them.
 * @param {{url: string, key: string}} s @param {string} name @param {Flags} flags
 * @returns {Promise<{state: string, reason?: string, service?: string, logs?: string}>}
 */
async function waitFor(s, name, flags) {
  const secs = typeof flags.timeout === 'string' ? Number(flags.timeout) : 300;
  if (!Number.isFinite(secs) || secs <= 0) throw usageError('--timeout is a number of seconds, such as 300.');
  warn(`Waiting for ${name} to be up (at most ${secs} s)…`);
  const res = await call(s, 'GET', `${tub(name)}/wait${query({ timeout: String(secs) })}`);
  return JSON.parse((await res.text()).trim());
}

/** Read-only health check for an existing tub. @param {string[]} args @param {Flags} flags */
async function health(args, flags) {
  need(args, 1, 'health <tub> [--timeout s]');
  const result = await waitFor(session(flags), args[0], { ...flags, timeout: flags.timeout ?? '30' });
  json(result);
  if (result.state !== 'healthy') process.exitCode = 1;
}

/** Prints a tub's logs as they come, until interrupted (Ctrl-C) or the tub's containers go. @param {string[]} args @param {Flags} flags */
async function logs(args, flags) {
  need(args, 1, 'logs <tub> [--service s] [--tail n] [--follow]');
  const s = session(flags);
  const q = query({ service: /** @type {string} */ (flags.service), tail: /** @type {string} */ (flags.tail), ...(flags.follow ? { follow: '1' } : {}) });
  const res = await call(s, 'GET', `${tub(args[0])}/logs${q}`);
  if (!flags.follow || !res.body) return show(res);
  // Byte for byte, as tubd sends them.
  await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), process.stdout, { end: false }).catch((err) => {
    if (err?.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw err;
  });
}

/** Starts a tub; with --wait, waits until it is up or has failed. @param {string[]} args @param {Flags} flags */
async function start(args, flags) {
  need(args, 1, 'start <tub> [--wait [--timeout s]]');
  const s = session(flags);
  const res = await call(s, 'POST', `${tub(args[0])}/start`);
  if (!flags.wait) return show(res);
  await res.arrayBuffer();
  const health = await waitFor(s, args[0], flags);
  json({ started: args[0], health });
  if (health.state !== 'healthy') process.exitCode = 1;
}

/**
 * A tub's limits, or setting them: off, fair [--priority], or capped with
 * any of --cpus, --memory, --memory-high, --memory-low, --pids.
 * @param {string[]} args @param {Flags} flags
 */
async function limits(args, flags) {
  const use = 'limits <tub> [off | fair [--priority low|normal|high] | capped|container [--cpus n] [--memory 512M] [--memory-high s] [--memory-low s] [--pids n]]';
  need(args, 1, use);
  const s = session(flags);
  const mode = args[1];
  if (mode === undefined) return show(await call(s, 'GET', `${tub(args[0])}/limits`));
  if (mode !== 'off' && mode !== 'fair' && mode !== 'capped' && mode !== 'container') throw usageError(`Usage: ${NPX} ${use}`);
  const str = (/** @type {string} */ k) => (typeof flags[k] === 'string' ? /** @type {string} */ (flags[k]) : undefined);
  const caps = { cpus: str('cpus') === undefined ? undefined : Number(str('cpus')), memory: str('memory'), memoryHigh: str('memory-high'), memoryLow: str('memory-low'), pids: str('pids') === undefined ? undefined : Number(str('pids')) };
  if ((mode === 'capped' || mode === 'container') && Object.values(caps).every((v) => v === undefined)) throw usageError('Provide a CPU, memory or process limit.');
  const body = mode === 'fair' ? { mode, ...(str('priority') ? { priority: str('priority') } : {}) } : mode === 'capped' || mode === 'container' ? { mode, ...Object.fromEntries(Object.entries(caps).filter(([, v]) => v !== undefined)) } : { mode };
  await show(await call(s, 'PUT', `${tub(args[0])}/limits`, { json: body }));
}

/** A tub's disk; `on` gives it one of its own, `off` a plain folder; --max raises a sparse disk's maximum. @param {string[]} args @param {Flags} flags */
async function disk(args, flags) {
  const use = 'disk <tub> [on | off] [--max 500G]';
  need(args, 1, use);
  if (args[1] !== undefined && args[1] !== 'on' && args[1] !== 'off') throw usageError(`Usage: ${NPX} ${use}`);
  const s = session(flags);
  const max = typeof flags.max === 'string' ? flags.max : undefined;
  if (args[1] === undefined && max === undefined) return show(await call(s, 'GET', `${tub(args[0])}/disk`));
  await show(await call(s, 'PUT', `${tub(args[0])}/disk`, { json: { ...(args[1] ? { disk: args[1] === 'on' } : {}), ...(max ? { maxBytes: max } : {}) } }));
}

/** What tubd can clean up, or with `prune`, cleaning it. @param {string[]} args @param {Flags} flags */
async function images(args, flags) {
  if (args[0] !== undefined && args[0] !== 'prune') throw usageError(`Usage: ${NPX} images [prune]`);
  const s = session(flags);
  await show(await call(s, args[0] === 'prune' ? 'POST' : 'GET', args[0] === 'prune' ? '/v1/images/prune' : '/v1/images'));
}

/** @param {string[]} args @param {Flags} flags */
async function exportTub(args, flags) {
  need(args, 1, 'export <tub> [--template] [--offline] [--passphrase-env VAR] [-o file]');
  const name = args[0];
  const phrase = passphrase(flags);
  const s = session(flags);
  const file = path.resolve(typeof flags.output === 'string' && flags.output ? flags.output : flags.template ? `${name}-template.tub.zip` : `${name}.tub.zip`);
  const res = await call(s, 'POST', `${tub(name)}/export`, {
    json: { kind: flags.template ? 'template' : 'full', offline: flags.offline === true, ...(phrase ? { passphrase: phrase } : {}) },
  });
  if (!res.body) throw new CliError('The instance sent an empty export.');
  const tmp = `${file}.${process.pid}.part`;
  try {
    await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), createWriteStream(tmp));
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new CliError(`Could not write ${file}: ${err instanceof Error ? err.message : err}`);
  }
  json({ saved: file, bytes: statSync(file).size, kind: flags.template ? 'template' : 'full' });
}

const IMAGE_TYPES = { '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

/** @param {string[]} args @param {Flags} flags */
async function icon(args, flags) {
  need(args, 2, "icon <tub> <name|image file> [--color '#rrggbb']");
  const [name, which] = args;
  const s = session(flags);
  const type = IMAGE_TYPES[/** @type {keyof typeof IMAGE_TYPES} */ (path.extname(which).toLowerCase())];
  if (type && existsSync(which)) {
    return show(await call(s, 'PUT', `${tub(name)}/icon`, { body: await readFile(which), headers: { 'content-type': type } }));
  }
  return show(await call(s, 'PUT', `${tub(name)}/icon`, { json: { icon: which, ...(flags.color ? { color: flags.color } : {}) } }));
}

/** @param {string[]} args @param {Flags} flags */
async function putFile(args, flags) {
  need(args, 3, 'put-file <tub> <path> <localfile|->');
  const [name, p, local] = args;
  const text = local === '-' ? await readStdin() : await readFile(local, 'utf8').catch((err) => {
    throw new CliError(`Could not read ${local}: ${err.message}`);
  });
  const s = session(flags);
  return show(await call(s, 'PUT', `${tub(name)}/file${query({ path: p })}`, { json: { text } }));
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

/** @param {string[]} args @param {Flags} flags */
async function cat(args, flags) {
  need(args, 2, 'cat <tub> <path>');
  const s = session(flags);
  const res = await call(s, 'GET', `${tub(args[0])}/file${query({ path: args[1] })}`);
  const { data } = await bodyOf(res);
  if (typeof data?.text !== 'string') throw new CliError(`Can't show ${args[1]}${data?.reason ? `: ${data.reason}` : ' as text'}.`);
  process.stdout.write(data.text);
}

/** @param {string[]} args @param {Flags} flags */
async function github(args, flags) {
  const s = session(flags);
  const [sub, ...rest] = args;
  if (!sub) return show(await call(s, 'GET', '/v1/github'));
  if (sub === 'repos') return show(await call(s, 'GET', `/v1/github/repos${query({ q: rest.join(' ') })}`));
  if (sub === 'create') {
    need(rest, 1, 'github create <name> [--public] [--description d]');
    return show(await call(s, 'POST', '/v1/github/repos', {
      json: { name: rest[0], private: flags.public !== true, ...(flags.description ? { description: flags.description } : {}) },
    }));
  }
  throw usageError(`Unknown github command "${sub}". Usage: ${NPX} github [repos [q] | create <name>]`);
}

/** @param {string[]} args @param {Flags} flags */
async function api(args, flags) {
  need(args, 2, 'api <METHOD> <path> [json | @file]');
  const method = args[0].toUpperCase();
  const p = args[1];
  if (!p.startsWith('/')) throw usageError('The path starts with /, like /v1/tubs.');
  const s = session(flags);
  if (args[2] === undefined) return show(await call(s, method, p));
  const raw = args[2];
  if (raw.startsWith('@')) {
    const buf = await readFile(raw.slice(1)).catch((err) => {
      throw new CliError(`Could not read ${raw.slice(1)}: ${err.message}`);
    });
    let parsed;
    try {
      parsed = { value: JSON.parse(buf.toString('utf8')) };
    } catch {
      // not JSON: send the file as it is
    }
    if (parsed) return show(await call(s, method, p, { json: parsed.value }));
    const type = raw.endsWith('.zip') ? 'application/zip' : 'application/octet-stream';
    return show(await call(s, method, p, { body: buf, headers: { 'content-type': type } }));
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw usageError('The body is not valid JSON. Pass JSON, or @file to send a file.');
  }
  return show(await call(s, method, p, { json: body }));
}


// --- any action: the registry ---------------------------------------------------

/**
 * Every action the instance offers (GET /v1/actions), with whether this key may run it.
 * @param {{url: string, key: string}} s
 * @returns {Promise<Array<{id: string, method: string, path: string, group: string, title: string, doc: string, input: {properties: Record<string, {type?: string | string[], description?: string}>, required: string[]}, where: Record<string, string>, body?: string, allowed?: boolean, reason?: string}>>}
 */
async function catalogue(s) {
  return /** @type {any} */ (await (await call(s, 'GET', '/v1/actions')).json());
}

/** @param {string[]} args @param {Flags} flags */
async function actions(args, flags) {
  const s = session(flags);
  const all = await catalogue(s);
  const want = (args[0] ?? '').toLowerCase();
  const shown = all.filter((a) => !want || a.id.includes(want) || a.title.toLowerCase().includes(want) || a.group === want);
  if (flags.json) return json(shown);
  for (const a of shown) {
    const fields = Object.keys(a.input.properties).map((k) => (a.input.required.includes(k) ? k : `${k}?`)).join(' ');
    out(`${a.allowed === false ? '-' : '+'} ${a.id.padEnd(26)} ${`${a.method} ${a.path}`.padEnd(48)} ${fields}`);
  }
  out(`\n+ you may run it, - your access doesn't cover it (${NPX} request <group> asks the owner). Run one: ${NPX} do <action> field=value ...`);
}

/** A field=value argument's value: JSON when it parses (numbers, true, lists), else the text. @param {string} v */
function fieldValue(v) {
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** @param {string[]} args @param {Flags} flags */
async function doAction(args, flags) {
  need(args, 1, 'do <action> [field=value ...] [--input json|@file]');
  const s = session(flags);
  const all = await catalogue(s);
  const a = all.find((x) => x.id === args[0] || x.id.replace(/[.-]/g, '_') === args[0]);
  if (!a) throw usageError(`No action ${args[0]}. ${NPX} actions lists them.`);
  /** @type {Record<string, unknown>} */
  let input = {};
  if (typeof flags.input === 'string') {
    const raw = flags.input.startsWith('@') ? await readFile(flags.input.slice(1), 'utf8') : flags.input;
    try {
      input = JSON.parse(raw);
    } catch {
      throw usageError('--input is JSON, or @file holding JSON.');
    }
  }
  /** @type {Buffer | undefined} */
  let rawBody;
  for (const arg of args.slice(1)) {
    const i = arg.indexOf('=');
    if (i < 1) throw usageError(`${arg}: give fields as field=value`);
    const k = arg.slice(0, i);
    const v = arg.slice(i + 1);
    if (k === 'body' && a.body === 'raw') {
      rawBody = v.startsWith('@') ? await readFile(v.slice(1)) : Buffer.from(v);
      continue;
    }
    input[k] = v.startsWith('@') ? await readFile(v.slice(1), 'utf8') : fieldValue(v);
  }
  let p = a.path.replace(/:([a-zA-Z]+)(\*)?/g, (_m, k, rest) => {
    if (input[k] === undefined) throw usageError(`${a.id} needs ${k}: ${a.input.properties[k]?.description ?? ''}`);
    const v = String(input[k]);
    delete input[k];
    return rest ? v.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(v);
  });
  /** @type {Record<string, string>} */
  const q = {};
  /** @type {Record<string, unknown>} */
  const body = {};
  for (const [k, v] of Object.entries(input)) {
    if ((a.where[k] ?? (a.method === 'GET' || a.method === 'DELETE' ? 'query' : 'body')) === 'query') q[k] = typeof v === 'string' ? v : JSON.stringify(v);
    else body[k] = v;
  }
  p += query(q);
  if (rawBody) return show(await call(s, a.method, p, { body: rawBody, headers: { 'content-type': 'application/octet-stream' } }));
  return show(await call(s, a.method, p, Object.keys(body).length || (a.method !== 'GET' && a.method !== 'DELETE') ? { json: body } : {}));
}

/** @param {string[]} args @param {Flags} flags */
async function request(args, flags) {
  if (!args.length && !flags.secrets) throw usageError(`Usage: ${NPX} request <group ...> [--secrets] [--why text]. Groups: apps, builds, settings, terminal, agents.`);
  const s = session(flags);
  return show(await call(s, 'POST', '/v1/agents/self/requests', { json: { groups: args, ...(flags.secrets ? { secrets: true } : {}), ...(flags.why ? { why: flags.why } : {}) } }));
}

/** How long `ask --wait` stays with a request, and how long tubd holds each answer. */
const ASK_WAIT_MS = 10 * 60_000;
const ASK_HOLD_SECONDS = 50;

/**
 * Puts one of the dashboard's cards, or a few steps, in front of the owner.
 * @param {string[]} args @param {Flags} flags
 */
async function ask(args, flags) {
  const [card, ...rest] = args;
  if (rest.length || (card && typeof flags.input === 'string')) throw usageError(`Usage: ${NPX} ask <card> --why text [--tub name] [--needs action] [--wait], or ask --input json|@file --why text [--wait]`);
  const s = session(flags);
  // On its own, it lists what can be asked for.
  if (!card && typeof flags.input !== 'string') return show(await call(s, 'GET', '/v1/ui/cards'));
  /** @type {Record<string, unknown>} */
  let body = {};
  if (typeof flags.input === 'string') {
    const raw = flags.input.startsWith('@') ? await readFile(flags.input.slice(1), 'utf8') : flags.input;
    let given;
    try {
      given = JSON.parse(raw);
    } catch {
      throw usageError('--input is not JSON');
    }
    body = Array.isArray(given) ? { steps: given } : given;
  } else body.card = card;
  if (typeof flags.tub === 'string') body.tub = flags.tub;
  if (typeof flags.needs === 'string') body.needs = flags.needs;
  if (typeof flags.why === 'string') body.why = flags.why;
  const res = await call(s, 'POST', '/v1/ui/requests', { json: body });
  if (!flags.wait) return show(res);
  const { data } = await bodyOf(res);
  warn(`Waiting for the owner: ${data.link}`);
  const until = Date.now() + ASK_WAIT_MS;
  let now = data;
  while (['waiting', 'open'].includes(now.state) && Date.now() < until) {
    now = (await bodyOf(await call(s, 'GET', `/v1/ui/requests/${encodeURIComponent(data.id)}?wait=${ASK_HOLD_SECONDS}`))).data;
    if (!now?.state) throw new CliError(now?.error ?? 'The instance did not say how the request went.');
  }
  json({ ...now, link: data.link });
  if (now.state !== 'done') process.exitCode = 1;
}

/**
 * MCP over stdio for clients that want a command: each JSON-RPC line on stdin
 * goes to the instance's /mcp with the saved key; answers come back on stdout.
 * @param {string[]} _args @param {Flags} flags
 */
async function mcp(_args, flags) {
  const s = session(flags);
  const { createInterface } = await import('node:readline');
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let pending = Promise.resolve();
  for await (const line of lines) {
    if (!line.trim()) continue;
    pending = pending.then(async () => {
      let id = null;
      try {
        id = JSON.parse(line).id ?? null;
      } catch {
        // tubd answers the parse error
      }
      try {
        const res = await fetch(`${s.url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${s.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA }, body: line });
        if (res.status === 202) return;
        const text = await res.text();
        process.stdout.write(text.trim() + '\n');
      } catch (err) {
        if (id !== null) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `could not reach ${s.url}: ${err instanceof Error ? err.message : err}` } }) + '\n');
      }
    });
  }
  await pending;
}

/**
 * One command in a running service, without a terminal: its output as it
 * printed it, and its exit code as ours. One word after -- runs through the
 * shell; more run as they are.
 * @param {string[]} args @param {Flags} flags
 */
async function execCmd(args, flags) {
  need(args, 3, 'exec <tub> <service> -- <command ...>');
  const [name, service, ...cmd] = args;
  const s = session(flags);
  const stdin = flags.stdin ? await readStdin() : undefined;
  const res = await call(s, 'POST', `${tub(name)}/exec`, {
    json: { service, ...(cmd.length === 1 ? { command: cmd[0] } : { argv: cmd }), ...(stdin ? { stdin } : {}), ...(flags.timeout ? { timeout: Number(flags.timeout) } : {}) },
  });
  /** @type {{ exitCode: number | null, stdout: string, stderr: string, truncated?: boolean, timedOut?: boolean }} */
  const r = await res.json();
  if (flags.json) json(r);
  else {
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    if (r.truncated) process.stderr.write('shebang-tubs: the output was long; only its end is shown\n');
    if (r.timedOut) process.stderr.write('shebang-tubs: it ran past the timeout; it may still be running\n');
  }
  process.exitCode = r.exitCode ?? 124;
}

/**
 * A command that maps straight to one request.
 * @param {(args: string[], flags: Flags) => [string, string, unknown?]} build method, path, JSON body
 */
/** @param {string[]} args @param {Flags} flags */
async function testLogin(args, flags) {
  need(args, 1, 'test-login <tub> [--start /path] [--fresh]');
  const body = { ...(typeof flags.start === 'string' ? { start: flags.start } : {}), ...(flags.fresh ? { fresh: true } : {}) };
  const res = await call(session(flags), 'POST', `${tub(args[0])}/test-login`, { json: body });
  if (flags.json) return show(res);
  const d = /** @type {{url: string, linkExpiresAt: string, user: {email: string, expiresAt: string}, start: string}} */ ((await bodyOf(res)).data);
  out(`${d.url}

Signs in as ${d.user.email}, a test user of this app alone (until ${d.user.expiresAt}).
Open it before ${d.linkExpiresAt}: in a headless browser, or curl -sSL -c jar -b jar "<url>".
It starts at ${d.start} and follows the app's own sign-in.`);
}

/**
 * Opens the tub's pages in a headless browser on the instance and prints what is wrong on each.
 * Exits 1 when there is anything to fix, so it works as a test.
 * @param {string[]} args @param {Flags} flags
 */
async function browse(args, flags) {
  const usage = 'browse <tub> [/path ...] [--signed-in [--fresh] [--start /path]] [--pages n] [--shots dir]';
  need(args, 1, usage);
  const [name, ...paths] = args;
  const pages = typeof flags.pages === 'string' ? Number(flags.pages) : undefined;
  if (pages !== undefined && !(Number.isInteger(pages) && pages >= 1)) throw usageError('--pages is a whole number of pages, such as 8.');
  const shots = typeof flags.shots === 'string' ? flags.shots : undefined;
  const body = {
    ...(paths.length ? { paths } : {}),
    ...(pages !== undefined ? { pages } : {}),
    ...(flags['signed-in'] ? { signedIn: true } : {}),
    ...(flags.fresh ? { fresh: true } : {}),
    ...(typeof flags.start === 'string' ? { start: flags.start } : {}),
    ...(shots ? { shots: true } : {}),
  };
  if (!flags.json) process.stderr.write(`Checking ${name} in a browser on the instance…\n`);
  const res = await call(session(flags), 'POST', `${tub(name)}/browse`, { json: body });
  /** @type {{tub: string, base: string, signedIn: boolean, user?: {email?: string}, ms: number, problems: string[], pages: {path: string, kind?: 'json'|'download', status?: number, finalUrl?: string, ms: number, issues: string[], phone: {width: number, shot?: string}, desktop: {width: number, shot?: string}}[]}} */
  const r = /** @type {any} */ ((await bodyOf(res)).data);
  /** @type {string[]} */
  const saved = [];
  if (shots) {
    mkdirSync(shots, { recursive: true });
    for (const pg of r.pages) {
      const slug = pg.path.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'home';
      for (const w of [pg.phone, pg.desktop]) {
        if (!w.shot) continue;
        const file = path.join(shots, `${slug}-${w.width}.jpg`);
        writeFileSync(file, Buffer.from(w.shot, 'base64'));
        w.shot = file;
        saved.push(file);
      }
    }
  }
  if (flags.json) json(r);
  else {
    const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
    const lines = [`${r.pages.length} page${r.pages.length === 1 ? '' : 's'} of ${r.tub} at ${r.base}, ${r.signedIn ? `signed in as ${r.user?.email ?? 'a test user'}` : 'signed out'} (${secs(r.ms)}), at 390 and 1280 px:`, ''];
    for (const pg of r.pages) {
      lines.push(`${pg.path}  ${pg.status ?? '-'}  ${secs(pg.ms)}${pg.finalUrl ? `  -> ${pg.finalUrl}` : ''}${pg.issues.length ? '' : '  fine'}`);
      if (pg.kind) lines.push(`  ${pg.kind === 'json' ? 'JSON' : 'File download'} response. Only HTTP was checked. Verify the contents separately.`);
      for (const i of pg.issues) lines.push(`  - ${i}`);
    }
    const other = r.problems.filter((p) => !r.pages.some((pg) => pg.issues.some((i) => p === `${pg.path}: ${i}`)));
    for (const p of other) lines.push(`- ${p}`);
    if (saved.length) lines.push('', `Screenshots: ${saved.join(', ')}`);
    lines.push('', r.problems.length ? `${r.problems.length} thing${r.problems.length === 1 ? '' : 's'} to fix.` : 'Nothing to fix.');
    out(lines.join('\n'));
  }
  if (r.problems.length) process.exitCode = 1;
}

const simple = (build) => async (args, flags) => {
  const [method, p, body] = build(args, flags);
  const s = session(flags);
  await show(await call(s, method, p, body === undefined ? {} : { json: body }));
};

/**
 * @param {number} n @param {string} usage
 * @param {(args: string[], flags: Flags) => [string, string, unknown?]} build
 */
const needing = (n, usage, build) => (args, flags) => {
  need(args, n, usage);
  return build(args, flags);
};

/**
 * The request for `env`: a read without pairs, a change with them.
 * @param {string[]} a @param {Flags} f @returns {[string, string, unknown?]}
 */
function envRequest(a, f) {
  const [name, ...pairs] = a;
  const unset = /** @type {string[] | undefined} */ (f.unset) ?? [];
  if (!pairs.length && !unset.length) return ['GET', `${tub(name)}/env${query(f.reveal ? { reveal: 'true' } : {})}`];
  /** @type {Record<string, string | null>} */
  const values = {};
  for (const p of pairs) {
    const i = p.indexOf('=');
    if (i < 1) throw usageError(`${p} is not KEY=value.`);
    values[p.slice(0, i)] = p.slice(i + 1);
  }
  for (const k of unset) values[k] = null;
  return ['PUT', `${tub(name)}/env`, { values, ...(f.apply ? { apply: true } : {}) }];
}

/**
 * @typedef {{usage: string, summary: string, run: (args: string[], flags: Flags) => Promise<void>}} Command
 * @type {Record<string, Command>}
 */
const COMMANDS = {
  login: { usage: 'login <instance url> [--connect <code>] [--name n] [--no-wait] [--open] [--no-ssh]', summary: "Signs in and saves this agent's key: at once with the owner's connect code (from their Connect an agent text), or by asking the owner to approve. Also sets up SSH between the owner's machines, which waits for the owner; --no-ssh leaves that out.", run: login },
  ssh: {
    usage: SSH_USAGE,
    summary: "Work on the owner's other machines. Alone, lists them. With a name, opens a shell or runs a command there as the owner's account: pipe files through it (`cat f | shebang-tubs ssh mac 'cat > f'`). Sudo works only where the owner turned it on. setup adds this machine, off takes it out.",
    run: (args) => ssh(args),
  },
  rules: { usage: 'rules', summary: "The owner's house rules: what you may do without asking, and what not to do.", run: rules },
  logout: { usage: 'logout [url]', summary: 'Revoke the saved key on the instance and forget it.', run: logout },
  status: { usage: 'status', summary: 'Which instance and agent the saved key belongs to; exits 1 if not logged in.', run: status },
  whoami: { usage: 'whoami', summary: 'Show the current instance and agent, as with status.', run: status },
  guide: { usage: 'guide [topic]', summary: `Read first. See format for IPv6 and services for mesh. Topics: ${GUIDE_TOPICS.join(', ')}. Works offline.`, run: guide },
  instance: { usage: 'instance', summary: 'The instance: version, host address, port range, services.', run: simple(() => ['GET', '/v1/instance']) },
  list: { usage: 'list', summary: 'Every tub and the state of its services.', run: simple(() => ['GET', '/v1/tubs']) },
  get: { usage: 'get <tub>', summary: 'One tub.', run: simple(needing(1, 'get <tub>', (a) => ['GET', tub(a[0])])) },
  health: { usage: 'health <tub> [--timeout s]', summary: 'Wait up to 30 seconds for the existing services to be healthy. Exits 1 on failure or timeout. Use browse or test the URL to check HTTP.', run: health },
  deploy: {
    usage: 'deploy <dir> [--name n] [--passphrase-env VAR] [--wait [--timeout s]] [--revert-on-failure] [--no-cache] [--add-env f]',
    summary: "Deploy a folder using --name, tub.yaml, or a site's wrangler.json or wrangler.jsonc. Apps that save local files need a Compose volume such as ./data:/app/data for writes to /app/data. A restart can keep files that a redeploy loses. The folder's .env stays here. Use --wait to return once it is up or has failed (exit 1 with the reason and its last lines). Use --no-cache to build from scratch. Use --add-env for keys the tub has no value for yet.",
    run: deploy,
  },
  redeploy: {
    usage: 'redeploy <tub> [--no-cache] [--wait] [--revert-on-failure]',
    summary: "Deploy the same code again with fresh images and rebuilds. Use --no-cache to rebuild from scratch. With --wait or --revert-on-failure, an unhealthy release exits 1.",
    run: redeploy,
  },
  hook: {
    usage: 'hook <tub> [off]',
    summary: 'Make a deploy hook for CI (a URL and a token, shown once; again replaces it), or stop it. CI POSTs to the URL with Authorization: Bearer <token>.',
    run: simple(needing(1, 'hook <tub> [off]', (a) => {
      if (a[1] === 'off') return ['DELETE', `${tub(a[0])}/hook`];
      if (a[1] !== undefined) throw usageError(`hook ${a[0]}: the only word after the tub is off`);
      return ['POST', `${tub(a[0])}/hook`];
    })),
  },
  registry: {
    usage: 'registry [<host> --user name --password-env VAR | <host> off]',
    summary: 'Private registry logins for pulling images (ghcr.io, registry.gitlab.com, docker.io): list them, add one (checked with the registry first), or forget one.',
    run: simple((a, f) => {
      if (!a[0]) return ['GET', '/v1/registries'];
      if (a[1] === 'off') return ['DELETE', `/v1/registries/${encodeURIComponent(a[0])}`];
      if (a[1] !== undefined) throw usageError(`registry ${a[0]}: the only word after the host is off`);
      const password = passwordFlag(f);
      if (!f.user || !password) throw usageError('registry <host> --user name --password-env VAR: the password or token comes from that environment variable, never the command line.');
      return ['PUT', '/v1/registries', { host: a[0], username: f.user, password }];
    }),
  },
  new: {
    usage: 'new [<starter> <folder> [--name n]]',
    summary: `Start a tub from a starter, ready to deploy: ${Object.keys(STARTERS).join(', ')}. The name defaults to the folder's. No arguments: what each one is.`,
    run: newTub,
  },
  dev: {
    usage: 'dev <dir> [--port 8787] [--host 127.0.0.1]',
    summary: 'Run a site locally with automatic reloads. Use --port 0 for a free port. Wait for “Serving at” and use the URL it prints.',
    run: dev,
  },
  logs: { usage: 'logs <tub> [--service s] [--tail n] [--follow]', summary: "A tub's recent logs, as text. --follow (-f): keep printing new lines until Ctrl-C.", run: logs },
  start: { usage: 'start <tub> [--wait [--timeout s]]', summary: 'Start a tub. --wait: return once it is up or has failed.', run: start },
  stop: { usage: 'stop <tub>', summary: 'Stop a tub.', run: simple(needing(1, 'stop <tub>', (a) => ['POST', `${tub(a[0])}/stop`])) },
  exec: {
    usage: 'exec <tub> <service> [--stdin] [--timeout s] [--json] -- <command ...>',
    summary: "Run one command in a running service and wait: its output, and its exit code as this command's. --stdin passes what is piped in. One word runs through sh -c.",
    run: execCmd,
  },
  pause: { usage: 'pause <tub>', summary: 'Freeze every process of a tub with its memory; resume carries on at once.', run: simple(needing(1, 'pause <tub>', (a) => ['POST', `${tub(a[0])}/power/pause`])) },
  resume: { usage: 'resume <tub>', summary: 'Let a paused tub carry on where it was.', run: simple(needing(1, 'resume <tub>', (a) => ['POST', `${tub(a[0])}/power/resume`])) },
  stats: { usage: 'stats [tub]', summary: 'CPU, memory and disk: the machine and every tub (or one), and what Docker keeps on disk.', run: simple((a) => ['GET', a[0] ? `${tub(a[0])}/stats` : '/v1/stats']) },
  limits: {
    usage: 'limits <tub> [off | fair [--priority p] | capped|container [--cpus n] [--memory s] [--memory-high s] [--memory-low s] [--pids n]]',
    summary: "A tub's limits and usage, or set them while it runs. Off: none. Fair: a share of CPU and disk under contention, no caps. Capped: one limit per tub. Container: a separate limit per service, without systemd.",
    run: limits,
  },
  disk: { usage: 'disk <tub> [on | off] [--max 500G]', summary: "A tub's disk: what it holds and takes. on: a disk of its own (its data copied, the tub stopped meanwhile); off: a plain folder; --max: grow a sparse disk or set a btrfs quota.", run: disk },
  images: { usage: 'images [prune]', summary: 'Old images tubd can clean up (old builds, builds for deleted tubs); prune removes them.', run: images },
  delete: {
    usage: 'delete <tub> --confirm <tub>',
    summary: 'Delete a tub and all its data. --confirm must repeat the name.',
    run: simple(needing(1, 'delete <tub> --confirm <tub>', (a, f) => {
      if (f.confirm !== a[0]) throw usageError(`Deleting removes ${a[0]} and all its data. Repeat its name to confirm: ${NPX} delete ${a[0]} --confirm ${a[0]}`);
      return ['DELETE', `${tub(a[0])}${query({ confirm: a[0] })}`];
    })),
  },
  export: { usage: 'export <tub> [--template] [--offline] [--passphrase-env VAR] [-o file]', summary: 'Download a tub as a zip (--template: code and settings without data).', run: exportTub },
  import: { usage: 'import <zip> [--name n] [--passphrase-env VAR] [--wait [--timeout s]]', summary: "Make a new tub from an export zip, with its data, dumps and secrets (deploy carries code only). The name defaults to the file's.", run: importTub },
  deployment: { usage: 'deployment <tub>', summary: "The tub's per-deployment config on this instance.", run: simple(needing(1, 'deployment <tub>', (a) => ['GET', `${tub(a[0])}/deployment`])) },
  history: {
    usage: 'history <tub> [--limit n]',
    summary: "The tub's code versions, newest first.",
    run: simple(needing(1, 'history <tub>', (a, f) => ['GET', `${tub(a[0])}/history${query({ limit: /** @type {string} */ (f.limit) })}`])),
  },
  revert: { usage: 'revert <tub> <version>', summary: 'Put an earlier code version back (data stays; a snapshot is taken first).', run: simple(needing(2, 'revert <tub> <version>', (a) => ['POST', `${tub(a[0])}/revert`, { version: a[1] }])) },
  'terminal-limits': { usage: 'terminal-limits [concurrent idleMinutes]', summary: 'Show or set WebSocket limits. Zero disables a limit.', run: simple((a) => {
    if (!a.length) return ['GET', '/v1/terminal/limits'];
    if (a.length !== 2 || a.some(v => !/^\d+$/.test(v))) throw usageError('Expected concurrent and idleMinutes');
    return ['PUT', '/v1/terminal/limits', { concurrent: Number(a[0]), idleMinutes: Number(a[1]) }];
  }) },
  channel: { usage: 'channel <add|test|remove> <JSON file|id>', summary: 'Add a channel from a private JSON file, test delivery or remove a channel.', run: simple(needing(2, 'channel <add|test|remove> <file|id>', (a) => {
    const p = '/v1/alerts/channels';
    if (a[0] === 'add') return ['POST', p, JSON.parse(readFileSync(a[1], 'utf8'))];
    if (a[0] === 'test') return ['POST', p + '/' + encodeURIComponent(a[1]) + '/test'];
    if (a[0] === 'remove') return ['DELETE', p + '/' + encodeURIComponent(a[1])];
    throw usageError('Expected add, test or remove');
  })) },
  scan: { usage: 'scan <tub> [run|nightly|off]', summary: 'Show the latest Trivy report, scan now or change nightly scanning.', run: simple(needing(1, 'scan <tub> [run|nightly|off]', (a) => {
    const p = tub(a[0]) + '/scan';
    if (!a[1]) return ['GET', p];
    if (a[1] === 'run') return ['POST', p];
    if (a[1] === 'nightly' || a[1] === 'off') return ['PUT', p, { nightly: a[1] === 'nightly' }];
    throw usageError('Expected run, nightly or off');
  })) },
  database: {
    usage: 'database <tub> <service> <postgres|mysql|mariadb|mongo> <export|restore> <file> [--confirm tub]',
    summary: 'Save a native dump or restore trusted data over matching objects. Back up before restoring.',
    async run(args, flags) {
      need(args, 5, 'database <tub> <service> <engine> <export|restore> <file>');
      const [name, service, engine, op, file] = args;
      const url = tub(name) + '/database/' + encodeURIComponent(service) + '/' + encodeURIComponent(engine);
      const s = session(flags);
      if (op === 'restore' && flags.confirm === name) return show(await call(s, 'POST', url + '?confirm=' + encodeURIComponent(name), { body: await openAsBlob(file) }));
      if (op !== 'export') throw usageError('Use export or restore --confirm ' + name);
      const res = await call(s, 'GET', url);
      const tmp = file + '.' + crypto.randomUUID() + '.part';
      try {
        await pipeline(Readable.fromWeb(/** @type {any} */ (res.body)), createWriteStream(tmp, { mode: 0o600, flags: 'wx' }));
        linkSync(tmp, file); // Never replace an existing backup.
      } finally { rmSync(tmp, { force: true }); }
    },
  },
  retention: { usage: 'retention <tub> <days|default>', summary: 'Expire older snapshots after whole days. Zero disables expiry. Always keeps the newest.', run: simple(needing(2, 'retention <tub> <days|default>', (a) => {
    if (a[1] !== 'default' && !/^\d+$/.test(a[1])) throw usageError('Expected whole days or default');
    return ['PUT', tub(a[0]) + '/snapshots/limits', { maxAgeDays: a[1] === 'default' ? null : Number(a[1]) }];
  })) },
  snapshots: { usage: 'snapshots <tub>', summary: "The tub's data snapshots.", run: simple(needing(1, 'snapshots <tub>', (a) => ['GET', `${tub(a[0])}/snapshots`])) },
  snapshot: {
    usage: 'snapshot <tub> [--note text]',
    summary: 'Take a snapshot of the data now.',
    run: simple(needing(1, 'snapshot <tub> [--note text]', (a, f) => ['POST', `${tub(a[0])}/snapshots`, f.note ? { note: f.note } : {}])),
  },
  restore: {
    usage: 'restore <tub> <id> [--code]',
    summary: "Put a snapshot's data back (--code: and the code it ran).",
    run: simple(needing(2, 'restore <tub> <id> [--code]', (a, f) => ['POST', `${tub(a[0])}/snapshots/${encodeURIComponent(a[1])}/restore`, { code: f.code === true }])),
  },
  cluster: {
    usage: 'cluster [list | backup DIR --passphrase-env VAR | verify DIR --passphrase-env VAR | restore DIR INDEX TARGET --confirm NAME --passphrase-env VAR | register NAME WORKERS... --confirm NAME | roll NAME SOURCE | logs NAME | metrics | audit | plan NAME [CPU MEMORY_MIB DISK_MIB] | place NAME SOURCE REPLICAS [CPU MEMORY_MIB DISK_MIB] | status NAME | serve NAME PORT | move NAME FROM TO --confirm NAME | forget NAME --confirm NAME | key NAME --confirm NAME | revoke NAME --confirm NAME]',
    summary: 'Place stateless replicas, move private tubs or manage a shared collection. SOURCE accepts a tub folder, ZIP or Compose file. Serve runs on this CLI host and needs a route to each worker over the mesh.',
    async run(args, flags) {
      const [op, name, x, y] = args;
      if (op === 'verify' && name) return json(await recover(name, passphrase(flags)));
      const s = session(flags);
      const base = '/v1/cluster/';
      const request = (method, route, opts) => call(s, method, base + route, opts);
      if (op === 'audit' || op === 'metrics') return show(await call(s, 'GET', base + op));
      if (op === 'backup' && name) return json(await backup(name, passphrase(flags), request));
      if (op === 'restore' && name && x && y) return json(await recover(name, passphrase(flags), request, { index: Number(x), target: y, confirm: flags.confirm }));
      if (!op || op === 'list') return show(await call(s, 'GET', base + 'services'));
      if (!name || !/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(name)) throw usageError('Expected a valid tub name');
      const url = base + 'services/' + name;
      if (op === 'logs') return show(await call(s, 'GET', base + 'logs/' + name));
      if (op === 'roll' && x) return show(await call(s, 'PUT', base + 'roll/' + name, { waitForCluster: true, body: await deploymentBody(x) }));
      if (op === 'plan' || op === 'place') {
        const [cpu, memoryMiB, diskMiB] = args.slice(op === 'plan' ? 2 : 4);
        const limits = { cpu, memoryMiB, diskMiB };
        if (op === 'plan') return show(await call(s, 'GET', base + 'plan/' + name + query(limits)));
        if (!x || !y) throw usageError('cluster place NAME SOURCE REPLICAS');
        return show(await call(s, 'PUT', url + query({ replicas: y, ...limits }), { waitForCluster: true, body: await deploymentBody(x) }));
      }
      if (op === 'status') return show(await call(s, 'GET', url));
      if (op === 'serve' && Number.isInteger(Number(x)) && Number(x) > 0 && Number(x) <= 65535)
        return serve(Number(x), async () => (await call(s, 'GET', url)).json());
      if (flags.confirm === name) {
        if (op === 'register' && x) return show(await call(s, 'POST', base + 'register/' + name, { json: { workers: args.slice(2), confirm: name } }));
        if (op === 'move' && x && y) return show(await call(s, 'POST', base + 'move/' + name, { json: { source: x, destination: y, confirm: name } }));
        if (op === 'forget') return show(await call(s, 'DELETE', url + query({ confirm: name })));
        if (op === 'key' || op === 'revoke') return show(await call(s, 'POST', base + 'storage/' + name, { json: { confirm: name, revoke: op === 'revoke' } }));
      }
      throw usageError('See tubs help cluster for syntax and confirmation');
    },
  },
  fleet: {
    usage: 'fleet [pair | add <url> --password-env VAR | leave | remove <id> --confirm <id> | <id> <tub> <operation> [file]]',
    summary: 'Manage workers from the controller. Deploy takes a tub folder, ZIP or Compose file. Operations include get, stats, logs, start, stop, pause, resume, deploy, redeploy, snapshot, scan, mesh, mesh-on and mesh-off.',
    async run(args, flags) {
      const s = session(flags);
      const [id, name, op, file] = args;
      const p = '/v1/fleet';
      if (!id) return show(await call(s, 'GET', p));
      if (id === 'pair') return show(await call(s, 'POST', p + '/pair'));
      if (id === 'leave') return show(await call(s, 'DELETE', p + '/controller'));
      if (id === 'add' && name && passwordFlag(flags)) return show(await call(s, 'POST', p + '/workers', { json: { url: name, code: passwordFlag(flags) } }));
      if (id === 'remove' && name && flags.confirm === name) return show(await call(s, 'DELETE', p + '/workers/' + encodeURIComponent(name) + query({ confirm: name, forget: op === 'forget' ? '1' : undefined })));
      if (!op || !name || ['add', 'remove'].includes(id)) throw usageError('See tubs help fleet for pairing, removal and worker operations');
      const url = p + '/workers/' + encodeURIComponent(id) + '/tubs/' + encodeURIComponent(name);
      if (op === 'deploy') {
        if (!file) throw usageError('fleet <id> <tub> deploy <tub folder, ZIP or Compose file>');
        return show(await call(s, 'PUT', url, { waitForCluster: true, body: await deploymentBody(file) }));
      }
      return show(await call(s, 'POST', url, { json: { operation: op } }));
    },
  },
  owners: { usage: 'owners [add <name> --password-env VAR | remove <name> --confirm <name>]', summary: 'List or manage equal owners with full access.', run: simple((a, f) => {
    if (!a.length) return ['GET', '/v1/owners'];
    const username = a[1];
    if (a[0] === 'add' && username && passwordFlag(f)) return ['POST', '/v1/owners', { username, password: passwordFlag(f) }];
    if (a[0] === 'remove' && username && f.confirm === username) return ['DELETE', '/v1/owners/' + encodeURIComponent(username) + query({ confirm: username })];
    throw usageError('owners add <name> --password-env VAR | owners remove <name> --confirm <name>');
  }) },
  network: {
    usage: 'network [set <name> <cidr|auto> <restricted|shared|isolated> | move <node> <network> | allow <from> <to> <ports...> | revoke <rule-id> | check <from> <to> <tcp|udp|icmp> [port] | traffic [since] | remove <network> --confirm <network>]',
    summary: 'Manage virtual networks on the local mesh head. Use mesh or fleet to opt in individual tubs.',
    run: simple((a, flags) => {
      const base = '/v1/mesh/head/';
      const [op, x, y, mode, port] = a;
      if (!op) return ['GET', base + 'hub'];
      if (op === 'set' && a.length === 4 && ['restricted', 'shared', 'isolated'].includes(mode))
        return ['PUT', base + 'networks/' + encodeURIComponent(x), {
          ...(y === 'auto' ? {} : { subnet: y }), defaultDeny: mode === 'restricted', isolated: mode === 'isolated', enforce: true,
        }];
      if (op === 'move' && a.length === 3) return ['PUT', base + 'nodes/' + encodeURIComponent(x), { network: y }];
      if (op === 'allow' && a.length >= 4) return ['POST', base + 'rules', { from: x, to: y, ports: a.slice(3) }];
      if (op === 'revoke' && a.length === 2) return ['DELETE', base + 'rules/' + encodeURIComponent(x)];
      if (op === 'check' && (mode === 'icmp' ? a.length === 4 : ['tcp', 'udp'].includes(mode) && a.length === 5))
        return ['GET', base + 'check' + query({ from: x, to: y, protocol: mode, port })];
      if (op === 'traffic' && a.length <= 2)
        return x ? ['GET', base + 'conversations' + query({ since: x })] : ['GET', base + 'traffic'];
      if (op === 'remove' && a.length === 2 && flags.confirm === x) return ['DELETE', base + 'networks/' + encodeURIComponent(x)];
      throw usageError('See tubs help network for syntax and confirmation');
    }),
  },
  mesh: { usage: 'mesh <tub> [on|off]', summary: 'Show, request or disable a mesh sidecar for one tub.', run: simple(needing(1, 'mesh <tub> [on|off]', (a) => {
    const p = tub(a[0]) + '/mesh';
    if (!a[1]) return ['GET', p];
    if (!['on', 'off'].includes(a[1])) throw usageError('Expected on or off');
    return ['PUT', p, { on: a[1] === 'on' }];
  })) },
  address: { usage: 'address <tub> <label> <domain>', summary: 'Add a second address. Use @ for the domain itself.', run: simple(needing(3, 'address <tub> <label> <domain>', (a) => ['POST', tub(a[0]) + '/addresses', { label: a[1], domain: a[2] }])) },
  redirect: { usage: 'redirect <tub> <domain> <apex|www|off>', summary: 'Choose the destination for a pair of @ and www addresses.', run: simple(needing(3, 'redirect <tub> <domain> <apex|www|off>', (a) => ['PUT', tub(a[0]) + '/redirect', { domain: a[1], target: a[2] }])) },
  domain: {
    usage: 'domain <tub> [label] [--domain d]',
    summary: 'Give the tub a public address, https://<label>.<domain>.',
    run: simple(needing(1, 'domain <tub> [label] [--domain d]', (a, f) => ['PUT', `${tub(a[0])}/domain`, { ...(a[1] ? { label: a[1] } : {}), ...(f.domain ? { domain: f.domain } : {}) }])),
  },
  'test-login': {
    usage: 'test-login <tub> [--start /path] [--fresh]',
    summary: 'A link that signs a browser in to the tub as a test user, to check signed-in pages yourself.',
    run: testLogin,
  },
  browse: {
    usage: 'browse <tub> [/path ...] [--signed-in [--fresh] [--start /path]] [--pages n] [--shots dir]',
    summary: "Open the tub's pages in a headless browser on the instance, at 390 and 1280 px, and list what to fix: console errors, failed requests, sideways scrolling, small tap targets, low contrast, missing labels. Exits 1 when there is something to fix.",
    run: browse,
  },
  password: {
    usage: 'password <tub> [off] [--user name] [--password-env VAR]',
    summary: "Put a password in front of the tub's public addresses (one is made and shown once unless --password-env names a variable holding it), or take it off.",
    run: simple(needing(1, 'password <tub> [off] [--user name] [--password-env VAR]', (a, f) => {
      if (a[1] === 'off') return ['DELETE', `${tub(a[0])}/gate`];
      if (a[1] !== undefined) throw usageError(`password ${a[0]}: the only word after the tub is off`);
      const password = passwordFlag(f);
      return ['PUT', `${tub(a[0])}/gate`, { ...(f.user ? { user: f.user } : {}), ...(password ? { password } : {}) }];
    })),
  },
  maintenance: {
    usage: 'maintenance <tub> on|off [--message text]',
    summary: "Show a 'down for maintenance' page on the tub's public addresses instead of the tub, or stop.",
    run: simple(needing(2, 'maintenance <tub> on|off [--message text]', (a, f) => {
      if (a[1] === 'off') return ['DELETE', `${tub(a[0])}/maintenance`];
      if (a[1] !== 'on') throw usageError('maintenance <tub> on|off [--message text]');
      return ['POST', `${tub(a[0])}/maintenance`, f.message ? { message: f.message } : {}];
    })),
  },
  undomain: { usage: 'undomain <tub>', summary: "Take the tub's public addresses down.", run: simple(needing(1, 'undomain <tub>', (a) => ['DELETE', `${tub(a[0])}/domain`])) },
  files: { usage: 'files <tub> [path]', summary: 'List one folder of the tub.', run: simple(needing(1, 'files <tub> [path]', (a) => ['GET', `${tub(a[0])}/files${query({ path: a[1] })}`])) },
  cat: { usage: 'cat <tub> <path>', summary: 'Print one file of the tub.', run: cat },
  'put-file': { usage: 'put-file <tub> <path> <localfile|->', summary: 'Replace a config file of the tub with a local file (- for stdin).', run: putFile },
  icon: { usage: "icon <tub> <name|image file> [--color '#rrggbb']", summary: 'Set the tub icon from the icon library, or upload an image.', run: icon },
  github: { usage: 'github [repos [q] | create <name> [--public] [--description d]]', summary: 'The GitHub connection; list or create repositories.', run: github },
  source: {
    usage: 'source <tub> <owner/repo> [--branch b] [--dir d] [--pack p] [--port n] [--root d] [--build-cmd c] [--start-cmd c] [--dockerfile f]',
    summary: 'Make the tub follow a GitHub repository. A folder with no compose file is built with a build pack.',
    run: simple(
      needing(2, 'source <tub> <owner/repo> [--branch b] [--dir d]', (a, f) => {
        const b = buildFlags(f);
        const port = b.port === undefined ? {} : { port: Number(b.port) };
        return ['PUT', `${tub(a[0])}/source`, { repo: a[1], ...(f.branch ? { branch: f.branch } : {}), ...(f.dir ? { dir: f.dir } : {}), ...b, ...port }];
      }),
    ),
  },
  templates: { usage: 'templates [words]', summary: 'Find a ready-made app to deploy (do template.deploy slug=<slug> to deploy it).', run: simple((a) => ['GET', `/v1/templates${query({ q: a.join(' ') || undefined })}`]) },
  unsource: { usage: 'unsource <tub>', summary: 'Stop following the repository (the tub keeps its code).', run: simple(needing(1, 'unsource <tub>', (a) => ['DELETE', `${tub(a[0])}/source`])) },
  keys: {
    usage: KEYS_USAGE,
    summary: "Keys kept once for every tub that needs them (API keys, passwords): list them (never their values), keep one (the value piped in or typed, never as an argument; tubs whose tub.yaml needs it get it in .env, and replacing it replaces it everywhere), or forget one. Ask the owner for a key once and keep it here rather than in one tub.",
    run: keys,
  },
  env: {
    usage: 'env <tub> [KEY=value …] [--unset KEY]… [--apply] [--reveal]',
    summary: 'Show the tub\'s .env key by key (values with --reveal), or set and remove keys (--apply recreates what changed now).',
    run: simple(needing(1, 'env <tub> [KEY=value …] [--unset KEY]… [--apply] [--reveal]', (a, f) => envRequest(a, f))),
  },
  check: { usage: 'check <tub> [--force]', summary: 'Ask GitHub now and deploy a new commit.', run: simple(needing(1, 'check <tub> [--force]', (a, f) => ['POST', `${tub(a[0])}/source/check`, { force: f.force === true }])) },
  mesh: { usage: 'mesh <tub> [on|off]', summary: 'Show, request or disable a mesh sidecar for one tub.', run: simple(needing(1, 'mesh <tub> [on|off]', (a) => {
    const p = tub(a[0]) + '/mesh';
    if (!a[1]) return ['GET', p];
    if (!['on', 'off'].includes(a[1])) throw usageError('Expected on or off');
    return ['PUT', p, { on: a[1] === 'on' }];
  })) },
  projects: {
    usage: 'projects [project]',
    summary: 'Projects the tubs here are part of (project: in tub.yaml), with every part on this instance and on others on the same mesh head. After mesh <tub> on for each part, they reach each other by tub name.',
    run: simple((a) => ['GET', a[0] ? `/v1/projects/${encodeURIComponent(a[0])}` : '/v1/projects']),
  },
  services: { usage: 'services', summary: 'Shebang services (MQTT, TURN): connected, tier, how tubs use them.', run: simple(() => ['GET', '/v1/services']) },
  'auth-providers': { usage: 'auth-providers', summary: 'Sign-in providers tubs can use and how to wire each.', run: simple(() => ['GET', '/v1/auth-providers']) },
  activity: { usage: 'activity', summary: 'Every change, by the owner or an agent, newest first.', run: simple(() => ['GET', '/v1/activity']) },
  api: { usage: 'api <METHOD> <path> [json | @file]', summary: 'Call any API path with the saved key.', run: api },
  actions: { usage: 'actions [filter] [--json]', summary: 'Everything the instance can do, and whether this key may: every dashboard action is here.', run: actions },
  do: { usage: 'do <action> [field=value ...] [--input json|@file]', summary: 'Run any action by its id (from actions), e.g. do tub.start name=notes. A value is JSON when it parses; @file reads a file.', run: doAction },
  request: { usage: 'request <group ...> [--secrets] [--why text]', summary: 'Ask the owner for more access (scoped agents): apps, builds, settings, terminal, agents; --secrets to see secrets.', run: request },
  ask: { usage: 'ask | ask <card> [--tub name] [--needs action] --why text [--wait] | ask --input json|@file --why text [--wait]', summary: 'Ask the owner to complete a card or a few steps. Run without arguments to list cards.', run: ask },
  mcp: { usage: 'mcp', summary: `MCP over stdio: every action as a tool, for MCP clients (Claude Code: claude mcp add tubs -- ${NPX} mcp).`, run: mcp },
};

function usage() {
  return [
    `shebang-tubs ${VERSION}: work with a shebang tubs instance.`,
    '',
    `Usage: ${NPX} <command> [args] [--url <instance url>]`,
    '',
    'Commands:',
    ...Object.values(COMMANDS).map((c) => `  ${c.usage}\n      ${c.summary}`),
    `  help [command]\n      This text, or one command's.`,
    '',
    'Start with login, then read the guide:',
    `  ${NPX} login https://tubs.example.com`,
    `  ${NPX} guide`,
    '',
    'If your tool waits for a command to end before showing its output, run',
    'login with --no-wait, send the link to the owner, then run login again to',
    'wait for the approval.',
    '',
    `--url picks one of several saved instances. SHEBANG_TUBS_URL and SHEBANG_TUBS_KEY`,
    'together use that instance and key without the saved file.',
    'Passphrases come only from an environment variable named with --passphrase-env.',
  ].join('\n');
}

/** @param {string} name */
function commandHelp(name) {
  const c = COMMANDS[name];
  return `Usage: ${NPX} ${c.usage}\n\n${c.summary}${'more' in c && c.more ? `\n\n${c.more}` : ''}`;
}

async function main() {
  // Before the options are read: a command for another machine keeps its own.
  if (process.argv[2] === 'ssh') return ssh(process.argv.slice(3));
  const { flags, positionals } = parse(process.argv.slice(2));
  const [command, ...args] = positionals;
  if (flags.version) return out(VERSION);
  if (!command || command === 'help') {
    const topic = args[0];
    if (topic && COMMANDS[topic]) return out(commandHelp(topic));
    if (topic) {
      process.stderr.write(usage() + '\n');
      throw usageError(`Unknown command "${topic}".`);
    }
    if (!command && !flags.help) {
      process.stderr.write(usage() + '\n');
      process.exitCode = 2;
      return;
    }
    return out(usage());
  }
  const c = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!c) {
    process.stderr.write(usage() + '\n');
    throw usageError(`Unknown command "${command}".`);
  }
  if (flags.help) return out(commandHelp(command));
  await c.run(args, flags);
  if (!['login', 'logout'].includes(command)) await keepSsh(/** @type {string | undefined} */ (flags.url));
}

main().catch((err) => {
  if (err instanceof CliError) {
    warn(err.message);
    process.exitCode = err.code;
    return;
  }
  warn(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
