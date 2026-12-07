// A tub's files, for the dashboard's explorer: list a folder, read a text
// file, and save a config file in place. Every path is checked against the
// tub's folder after links are resolved, so nothing reaches outside it.
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { TubError } from './errors.ts';

/** The most text a file can hold and still be shown or edited. */
export const FILE_MAX_BYTES = 512 * 1024;
/** The most entries listed for one folder. */
export const DIR_MAX_ENTRIES = 2000;

const CONFIG_EXT = new Set(['.yaml', '.yml', '.json', '.jsonc', '.json5', '.toml', '.ini', '.conf', '.cfg', '.cnf', '.env', '.properties', '.xml', '.txt', '.md', '.caddyfile']);
const CONFIG_NAME = /^(\.env(\..+)?|.*\.env|Dockerfile(\..+)?|Caddyfile|Procfile|\.dockerignore|\.gitignore|\.npmrc)$/;

export interface FileEntry {
  name: string;
  kind: 'dir' | 'file' | 'link' | 'other';
  /** Bytes, for files. */
  size?: number;
  mtime?: string;
  /** A config file the dashboard can save. */
  editable?: boolean;
}

export interface FileListing {
  path: string;
  entries: FileEntry[];
  /** More entries than are listed. */
  truncated?: boolean;
}

export interface FileText {
  path: string;
  size: number;
  mtime: string;
  /** Absent when the file is not text or too large to show. */
  text?: string;
  editable: boolean;
  /** Why it can't be shown or edited. */
  reason?: string;
  /** How long an edit lasts: 'kept' across updates, or until the next 'update' replaces the tub's code. */
  lasts: 'kept' | 'update';
}

/** Whether a file is a config file by its name: the kinds the explorer saves. */
export function isConfigFile(name: string): boolean {
  return CONFIG_EXT.has(path.extname(name).toLowerCase()) || CONFIG_NAME.test(name);
}

/** Why the dashboard won't save this file, if it won't. */
function locked(rel: string): string | undefined {
  if (rel === 'tub.yaml') return 'tubd reads tub.yaml when a tub is deployed. Change it in the tub\'s code and update the tub.';
  if (!isConfigFile(path.basename(rel))) return 'Only config files (YAML, JSON, TOML, .env and the like) can be edited here.';
  return undefined;
}

/** A path inside the tub, as its parts. Refuses anything that could leave the folder. */
function parts(rel: string): string[] {
  if (rel.includes('\0')) throw new TubError(400, 'bad path');
  const list = rel.split('/').filter((s) => s !== '' && s !== '.');
  if (rel.startsWith('/') || list.some((s) => s === '..' || s.includes('\\'))) throw new TubError(400, 'path must be relative to the tub and stay inside it');
  return list;
}

/** The real location of `rel` in the tub; 404 when missing, 403 when a link leads outside. */
async function locate(root: string, rel: string): Promise<{ file: string; rel: string }> {
  const list = parts(rel);
  const base = await realpath(root);
  let file: string;
  try {
    file = await realpath(path.join(base, ...list));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new TubError(404, `no file at ${list.join('/') || '/'}`);
    if (code === 'EACCES') throw new TubError(403, `tubd can't read ${list.join('/')}`);
    throw err;
  }
  if (file !== base && !file.startsWith(base + path.sep)) throw new TubError(403, `${list.join('/')} links outside the tub`);
  return { file, rel: list.join('/') };
}

export async function listDir(root: string, rel: string): Promise<FileListing> {
  const at = await locate(root, rel);
  const st = await stat(at.file);
  if (!st.isDirectory()) throw new TubError(400, `${at.rel} is a file; read it with /file`);
  let names;
  try {
    names = await readdir(at.file, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EACCES') throw new TubError(403, `tubd can't read ${at.rel}`);
    throw err;
  }
  // Folders first, then names as a person would sort them.
  names.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, 'en', { numeric: true }));
  const entries: FileEntry[] = [];
  for (const d of names.slice(0, DIR_MAX_ENTRIES)) {
    const kind = d.isDirectory() ? 'dir' : d.isFile() ? 'file' : d.isSymbolicLink() ? 'link' : 'other';
    const entry: FileEntry = { name: d.name, kind };
    if (kind === 'file') {
      const s = await lstat(path.join(at.file, d.name)).catch(() => undefined);
      if (s) {
        entry.size = s.size;
        entry.mtime = s.mtime.toISOString();
        const childRel = at.rel ? `${at.rel}/${d.name}` : d.name;
        if (s.size <= FILE_MAX_BYTES && !locked(childRel)) entry.editable = true;
      }
    }
    entries.push(entry);
  }
  return { path: at.rel, entries, ...(names.length > DIR_MAX_ENTRIES ? { truncated: true } : {}) };
}

export async function readText(root: string, rel: string): Promise<FileText> {
  const at = await locate(root, rel);
  const st = await stat(at.file);
  if (st.isDirectory()) throw new TubError(400, `${at.rel || '/'} is a folder; list it with /files`);
  if (!st.isFile()) throw new TubError(400, `${at.rel} is not a regular file`);
  const top = at.rel.split('/')[0]!;
  const out: FileText = { path: at.rel, size: st.size, mtime: st.mtime.toISOString(), editable: false, lasts: top === 'data' || top === 'restore' || at.rel === '.env' ? 'kept' : 'update' };
  if (st.size > FILE_MAX_BYTES) return { ...out, reason: `Larger than ${FILE_MAX_BYTES / 1024} KB, so it is not shown.` };
  let data: Buffer;
  try {
    const fh = await open(at.file, 'r');
    try {
      data = await fh.readFile();
    } finally {
      await fh.close();
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EACCES') throw new TubError(403, `tubd can't read ${at.rel}`);
    throw err;
  }
  let text: string;
  try {
    if (data.includes(0)) throw new Error('binary');
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return { ...out, reason: 'Not a text file, so it is not shown.' };
  }
  const why = locked(at.rel);
  return { ...out, text, editable: !why, ...(why ? { reason: why } : {}) };
}

/**
 * Saves a config file that already exists. Written in place, not swapped for
 * a new file, so a container that has the file itself mounted sees the change.
 * `mtime` is the one the caller read; a file changed since is not overwritten.
 */
export async function writeText(root: string, rel: string, text: string, mtime?: string): Promise<FileText> {
  const at = await locate(root, rel);
  const st = await stat(at.file);
  if (!st.isFile()) throw new TubError(400, `${at.rel || '/'} is not a file`);
  const why = locked(at.rel);
  if (why) throw new TubError(403, why);
  const data = Buffer.from(text, 'utf8');
  if (data.length > FILE_MAX_BYTES) throw new TubError(413, `a file edited here can be at most ${FILE_MAX_BYTES / 1024} KB`);
  if (text.includes('\0')) throw new TubError(400, 'the text holds a NUL character');
  if (mtime && mtime !== st.mtime.toISOString()) throw new TubError(409, `${at.rel} changed since you opened it. Reload it, then make your change again.`);
  const bad = syntaxError(at.rel, text);
  if (bad) throw new TubError(400, `${path.basename(at.rel)} is not valid: ${bad}`);
  try {
    const fh = await open(at.file, 'r+');
    try {
      await fh.truncate(0);
      await fh.write(data, 0, data.length, 0);
    } finally {
      await fh.close();
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new TubError(403, `tubd can't write ${at.rel}`);
    throw err;
  }
  return readText(root, at.rel);
}

/** A syntax problem in a YAML or JSON file, in words; undefined when it parses (or is another kind). */
export function syntaxError(name: string, text: string): string | undefined {
  const ext = path.extname(name).toLowerCase();
  try {
    if (ext === '.json') JSON.parse(text);
    else if (ext === '.yaml' || ext === '.yml') parseYaml(text);
  } catch (err) {
    return (err instanceof Error ? err.message : String(err)).split('\n')[0];
  }
  return undefined;
}
