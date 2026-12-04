// @ts-check
// Where the CLI keeps the keys it was issued:
// $XDG_CONFIG_HOME/shebang-tubs/credentials.json (~/.config/... by default),
// the folder 0700 and the file 0600, always replaced by a rename so a reader
// never sees half a file.

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * @typedef {{name?: string, version?: string}} InstanceInfo
 * @typedef {{key: string, keyId?: string, name?: string, instance?: InstanceInfo, savedAt: string}} Saved
 * @typedef {{default?: string, instances: Record<string, Saved>}} Credentials
 * @typedef {{device_code: string, user_code: string, verification_uri?: string, verification_uri_complete?: string,
 *   interval: number, expiresAt: number, name: string, instance?: InstanceInfo}} Pending
 */

export function configDir() {
  const base = process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(base, 'shebang-tubs');
}

export function credentialsPath() {
  return path.join(configDir(), 'credentials.json');
}

function pendingPath() {
  return path.join(configDir(), 'pending.json');
}

/**
 * The origin of an instance address: scheme, host and port, no path or trailing slash.
 * @param {string} raw
 */
export function normaliseUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!/^https?:\/\//i.test(text)) {
    throw new Error(`Give the instance's full address, starting with https:// or http:// (got "${text}").`);
  }
  return new URL(text).origin;
}

/** At most the first 10 characters of a key. */
export function keyPrefix(key) {
  return `${String(key).slice(0, 10)}…`;
}

function readJson(file, fallback) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    process.stderr.write(`Warning: ${file} is not valid JSON; ignoring it.\n`);
    return fallback;
  }
}

/** Writes JSON to `file` through a 0600 temp file in the same folder and a rename. */
function writeJsonAtomic(file, value) {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** @returns {Credentials} */
export function readCredentials() {
  const c = readJson(credentialsPath(), {});
  return { default: typeof c.default === 'string' ? c.default : undefined, instances: c.instances && typeof c.instances === 'object' ? c.instances : {} };
}

/** @param {Credentials} c */
export function writeCredentials(c) {
  if (Object.keys(c.instances).length === 0) {
    rmSync(credentialsPath(), { force: true });
    return;
  }
  writeJsonAtomic(credentialsPath(), c);
}

/** @param {string} url @param {Saved} saved */
export function saveInstance(url, saved) {
  const c = readCredentials();
  c.instances[url] = saved;
  c.default = url;
  writeCredentials(c);
}

/** Forgets one instance; the default moves to another saved one if it was this. */
export function forgetInstance(url) {
  const c = readCredentials();
  delete c.instances[url];
  if (c.default === url) c.default = Object.keys(c.instances)[0];
  writeCredentials(c);
}

/** @returns {Pending | undefined} */
export function readPending(url) {
  const all = readJson(pendingPath(), {});
  const p = all[url];
  return p && typeof p.device_code === 'string' && p.expiresAt > Date.now() ? p : undefined;
}

/** @param {string} url @param {Pending | undefined} pending */
export function writePending(url, pending) {
  const all = readJson(pendingPath(), {});
  for (const [u, p] of Object.entries(all)) if (!p || p.expiresAt <= Date.now()) delete all[u];
  if (pending) all[url] = pending;
  else delete all[url];
  if (Object.keys(all).length === 0) rmSync(pendingPath(), { force: true });
  else writeJsonAtomic(pendingPath(), all);
}

/**
 * Which instance and key a command uses. SHEBANG_TUBS_URL and SHEBANG_TUBS_KEY
 * together bypass the file. Otherwise --url (or SHEBANG_TUBS_URL) picks a saved
 * instance, else the default one; SHEBANG_TUBS_KEY alone replaces its key.
 * @param {string | undefined} flagUrl
 * @returns {{url?: string, key?: string, saved?: Saved, fromEnv: boolean}}
 */
export function resolve(flagUrl) {
  const envUrl = process.env.SHEBANG_TUBS_URL;
  const envKey = process.env.SHEBANG_TUBS_KEY;
  if (envUrl && envKey && (!flagUrl || normaliseUrl(flagUrl) === normaliseUrl(envUrl))) {
    return { url: normaliseUrl(envUrl), key: envKey, fromEnv: true };
  }
  const c = readCredentials();
  const url = flagUrl ? normaliseUrl(flagUrl) : envUrl ? normaliseUrl(envUrl) : c.default;
  const saved = url ? c.instances[url] : undefined;
  if (envKey && url) return { url, key: envKey, saved, fromEnv: true };
  return { url, key: saved?.key, saved, fromEnv: false };
}
