// @ts-check
// Turns a tub folder into the zip `PUT /v1/tubs/:name` takes. Leaves out what
// belongs to a running tub rather than to its code (data/, restore/, images/,
// .env, deployment.yaml), version control and installed packages, and anything
// listed in the folder's .tubignore.

import { readdir, readFile, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { configDir } from './credentials.js';
import { ZipWriter } from './zip.js';

/** Left out at the top of the folder only. */
const TOP_LEVEL = new Set(['data', 'restore', 'images', '.env', 'deployment.yaml']);
/** Left out wherever they appear. */
const ANYWHERE = new Set(['.git', 'node_modules']);

/** Prefixes from <dir>/.tubignore: one per line, # comments, blank lines ignored. */
export async function readTubignore(dir) {
  let text;
  try {
    text = await readFile(path.join(dir, '.tubignore'), 'utf8');
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
    .filter(Boolean)
    .map((p) => p.replace(/^\.\//, '').replace(/^\/+/, ''));
}

/**
 * @param {string} rel path relative to the tub folder, forward slashes
 * @param {string[]} ignores
 */
function ignored(rel, ignores) {
  for (const p of ignores) {
    const bare = p.replace(/\/+$/, '');
    if (!bare) continue;
    if (rel === bare || rel.startsWith(bare + '/')) return true;
    // A prefix without a trailing slash also matches names that start with it ("build" -> "build.log").
    if (!p.endsWith('/') && rel.startsWith(p)) return true;
  }
  return false;
}

/** The tub's name from <dir>/tub.yaml (a top-level `name:` line), or undefined. */
export async function tubName(dir) {
  let text;
  try {
    text = await readFile(path.join(dir, 'tub.yaml'), 'utf8');
  } catch {
    return undefined;
  }
  const m = /^name:[ \t]*["']?([^"'#\s]+)["']?[ \t]*(?:#.*)?$/m.exec(text);
  return m?.[1];
}

/**
 * A warning when <dir>/tub.yaml signs users in with their shebang account
 * (auth: sherlock or shebang) but names no account page; tubd refuses that
 * deploy. Read line by line, like tubName: tubd has the final say.
 * @param {string} dir
 * @returns {Promise<string | undefined>}
 */
export async function accountWarning(dir) {
  let text;
  try {
    text = await readFile(path.join(dir, 'tub.yaml'), 'utf8');
  } catch {
    return undefined;
  }
  const word = `["']?(?:sherlock|shebang)["']?[ \t]*(?:#.*)?$`;
  const onShebang =
    new RegExp(`^auth:[ \t]*${word}`, 'm').test(text) ||
    new RegExp(`^auth:[ \t]*\\{[^}]*provider:[ \t]*["']?(?:sherlock|shebang)\\b`, 'm').test(text) ||
    new RegExp(`^auth:[ \t]*(?:#.*)?\\n(?:[ \t]+.*\\n)*?[ \t]+provider:[ \t]*${word}`, 'm').test(text);
  if (!onShebang || /^account:[ \t]*\S/m.test(text)) return undefined;
  return 'tub.yaml signs users in with their shebang account but names no account page, so tubd will refuse this deploy. The app needs a page with at least sign-out and account deletion; add its path to tub.yaml, for example account: /settings/account. How: shebang-tubs guide accounts';
}

/**
 * Zips the folder in memory.
 * @param {string} dir
 * @param {{maxBytes?: number, warn?: (msg: string) => void, env?: Buffer}} [opts]
 * @returns {Promise<{zip: Buffer, files: string[]}>}
 */
export async function packTub(dir, opts = {}) {
  const warn = opts.warn ?? ((m) => process.stderr.write(m + '\n'));
  const ignores = await readTubignore(dir);
  // A shell can change directory while loading a project's environment.
  // Stop before upload if the walk reaches our own login or pending sign-in.
  const config = await realpath(configDir()).catch(() => undefined);
  const loginDir = config && path.relative(await realpath(dir), config).split(path.sep).join('/');
  const writer = new ZipWriter({ maxBytes: opts.maxBytes });
  /** @type {string[]} */
  const files = [];

  /** @param {string} relDir */
  async function walk(relDir) {
    if (relDir === loginDir) {
      throw new Error('This folder includes the Tubs CLI sign-in directory. Deploy only the app folder or exclude the sign-in directory in .tubignore.');
    }
    const abs = path.join(dir, relDir);
    const entries = await readdir(abs, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (!relDir && TOP_LEVEL.has(e.name)) continue;
      if (ANYWHERE.has(e.name) && (e.isDirectory() || e.isSymbolicLink())) continue;
      if (ignored(rel, ignores)) continue;
      if (e.isSymbolicLink()) {
        warn(`Skipped symlink ${rel}`);
        continue;
      }
      if (e.isDirectory()) {
        await walk(rel);
        continue;
      }
      if (!e.isFile()) {
        warn(`Skipped ${rel} (not a regular file)`);
        continue;
      }
      const full = path.join(abs, e.name);
      const st = await lstat(full);
      writer.add(rel, await readFile(full), { mode: st.mode & 0o7777, mtime: st.mtime });
      files.push(rel);
    }
  }

  await walk('');
  // An .env given on purpose (deploy --add-env): tubd adds only the keys the tub doesn't have yet.
  if (opts.env !== undefined) {
    writer.add('.env', opts.env, { mode: 0o600, mtime: new Date() });
    files.push('.env');
  }
  return { zip: writer.finish(), files };
}
