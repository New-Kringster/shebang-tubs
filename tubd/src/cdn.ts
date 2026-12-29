import type { IncomingMessage, ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Functions } from './cdn-worker.ts';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { TubError } from './errors.ts';
import type { SitesFrom } from './sites.ts';
import { readAll } from './actions/util.ts';

const types: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', txt: 'text/plain', csv: 'text/csv', xml: 'application/xml', pdf: 'application/pdf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', woff: 'font/woff', woff2: 'font/woff2',
  wasm: 'application/wasm', zip: 'application/zip', webmanifest: 'application/manifest+json',
};
const encode = (path: string) => '/' + path.split('/').map(encodeURIComponent).join('/');
const index = (path: string) => path.endsWith('/') ? path + 'index.html' : path;
const parent = (path: string) => path.split('/').slice(0, -1).join('/');
const clean = (path: string) => path.length <= 512 && path.split('/').every(s => s && !s.startsWith('.') && s.trim() === s && !/[\\?#%\x00-\x1f\x7f]/.test(s));
const reserved = (path: string) => /^api(\/|$)/i.test(path);
type Item = { id: string; path: string; kind: 'page' | 'file' | 'function'; bytes: number; expires: number | null; refs: string; created: number };

// Resolve literal references relative to the page, including a link to a
// resource uploaded later. Never fetch the page or execute it to discover links.
function links(html: string, origin: string, path: string) {
  const refs = new Set<string>();
  const base = new URL(encode(path), origin);
  for (const hit of html.matchAll(/(?:\b(?:src|href|poster|action)\s*=\s*|\b(?:fetch|url|import)\s*\(\s*)["']([^"'\r\n]{1,1024})["']/gi)) {
    try {
      const u = new URL(hit[1], base);
      const raw = index(decodeURIComponent(u.pathname)).slice(1);
      const target = raw.startsWith('api/') ? raw.split('/').slice(0, 2).join('/') : raw;
      if (u.origin === base.origin && target !== path) refs.add(target);
    } catch { /* invalid link */ }
    if (refs.size >= 256) break;
  }
  return JSON.stringify([...refs]);
}

/** TUBD_CDN_HOST: one label on a domain. Compose passes '' when unset. */
export function cdnHostname(value?: string): string | undefined {
  const host = value?.trim().toLowerCase();
  if (!host) return undefined;
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 3 || !labels.every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)))
    throw new Error('TUBD_CDN_HOST must be a hostname such as cdn.example.com');
  return host;
}

export class Cdn {
  private db: DatabaseSync;
  private functions: Functions;
  private origin: () => string;
  private publish: () => Promise<void>;
  constructor(file: string, origin: () => string, publish = async () => {}, runtimeDir?: string, sites?: SitesFrom) {
    this.functions = new Functions(runtimeDir, sites);
    this.origin = origin;
    this.publish = publish;
    this.db = new DatabaseSync(file);
    this.db.exec('CREATE TABLE IF NOT EXISTS resources(id TEXT PRIMARY KEY, path TEXT UNIQUE, kind TEXT, created INTEGER, expires INTEGER, refs TEXT, data BLOB)');
    // Folders arrange the library; what a link serves is only ever its path.
    // They have tables of their own, so an older tubd still opens this file.
    // Without a place, an upload is in the folder its path names. A folder
    // row keeps a folder that holds nothing.
    this.db.exec('CREATE TABLE IF NOT EXISTS places(id TEXT PRIMARY KEY, folder TEXT NOT NULL); CREATE TABLE IF NOT EXISTS folders(path TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS folder_colors(path TEXT PRIMARY KEY, color TEXT NOT NULL)');
  }
  close() { this.db.close(); return this.functions.close(); }
  sweep() {
    this.db.prepare('DELETE FROM resources WHERE expires <= ?').run(Date.now());
    this.db.exec('DELETE FROM places WHERE id NOT IN (SELECT id FROM resources)');
  }
  hasItems() { return !!this.db.prepare('SELECT 1 FROM resources WHERE expires IS NULL OR expires > ? LIMIT 1').get(Date.now()); }
  private folderOf(row: Pick<Item, 'path' | 'kind'> & { place?: string | null }) {
    return row.place ?? (row.kind === 'function' ? '' : parent(row.path));
  }
  list() {
    this.sweep();
    const origin = this.origin();
    const rows = this.db.prepare('SELECT id,path,kind,created,expires,refs,length(data) AS bytes,places.folder AS place FROM resources LEFT JOIN places USING(id) ORDER BY path').all() as (Item & { place: string | null })[];
    const items = rows.map(({ refs, place, ...row }) => ({
      ...row, folder: this.folderOf({ ...row, place }), url: origin + encode(row.path), refs: JSON.parse(refs) as string[],
    }));
    const folders = new Set<string>();
    const kept = this.db.prepare('SELECT path FROM folders').all() as { path: string }[];
    for (let at of [...items.map(i => i.folder), ...kept.map(f => f.path)]) for (; at; at = parent(at)) folders.add(at);
    // A color goes with its folder, so a new one of that name starts plain.
    const colors: Record<string, string> = Object.create(null);
    for (const { path, color } of this.colors()) {
      if (folders.has(path)) colors[path] = color;
      else this.db.prepare('DELETE FROM folder_colors WHERE path=?').run(path);
    }
    return { origin, folders: [...folders].sort(), colors, items };
  }
  private colors() { return this.db.prepare('SELECT path, color FROM folder_colors ORDER BY path').all() as { path: string; color: string }[]; }
  private folderPath(path: string) {
    if (!clean(path)) throw new TubError(400, 'Name the folder without hidden or empty segments, or special URL characters.');
    if (reserved(path)) throw new TubError(400, '/api/ is reserved for functions. Choose another folder name.');
    return path;
  }
  private all(change: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try { change(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  private place(id: string, folder: string) { this.db.prepare('INSERT OR REPLACE INTO places VALUES (?,?)').run(id, folder); }
  addFolder(path: string) {
    if (this.list().folders.includes(this.folderPath(path))) throw new TubError(409, `The folder ${path} already exists.`);
    this.db.prepare('INSERT INTO folders VALUES (?)').run(path);
    return { folder: path };
  }
  /** Paints a folder, or without a color gives it back the standard one. */
  colorFolder(path: string, color?: string) {
    if (!this.list().folders.includes(path)) throw new TubError(404, `No folder ${path}.`);
    if (!color) this.db.prepare('DELETE FROM folder_colors WHERE path=?').run(path);
    else if (!/^#[0-9a-f]{6}$/i.test(color)) throw new TubError(400, 'Write the color as six hex digits, like #4d9de0.');
    else this.db.prepare('INSERT OR REPLACE INTO folder_colors VALUES (?,?)').run(path, color.toLowerCase());
    return { folder: path, color: color ? color.toLowerCase() : null };
  }
  /** Puts resources in a folder, '' for the top level. Links stay. */
  move(ids: string[], folder: string) {
    if (folder) this.folderPath(folder);
    const known = new Set(this.list().items.map(i => i.id));
    if (!ids.every(id => known.has(id))) throw new TubError(404, 'One of these resources has expired or been deleted. Nothing moved.');
    this.all(() => { for (const id of ids) this.place(id, folder); });
    return { moved: ids, folder };
  }
  /** Renames a folder or moves it into another, with everything in it. */
  moveFolder(path: string, to: string) {
    const { folders } = this.list();
    if (!folders.includes(path)) throw new TubError(404, `No folder ${path}.`);
    this.folderPath(to);
    if (to.startsWith(path + '/')) throw new TubError(400, 'A folder can’t go inside itself.');
    if (to !== path && folders.includes(to)) throw new TubError(409, `The folder ${to} already exists.`);
    this.relocate(path, to);
    return { folder: to };
  }
  /** Takes a folder away. What it held moves up a level. */
  removeFolder(path: string) {
    if (!this.list().folders.includes(path)) throw new TubError(404, `No folder ${path}.`);
    this.relocate(path, parent(path));
    return { removed: path };
  }
  private relocate(from: string, to: string) {
    const next = (at: string) => at === from ? to : at.startsWith(from + '/') ? (to ? to + '/' : '') + at.slice(from.length + 1) : undefined;
    const { items } = this.list();
    this.all(() => {
      for (const { id, folder } of items) {
        const at = next(folder);
        if (at !== undefined) this.place(id, at);
      }
      for (const { path } of this.db.prepare('SELECT path FROM folders').all() as { path: string }[]) {
        const at = next(path);
        if (at === undefined) continue;
        this.db.prepare('DELETE FROM folders WHERE path=?').run(path);
        if (at) this.db.prepare('INSERT OR IGNORE INTO folders VALUES (?)').run(at);
      }
      // A deleted folder's color goes; one that merges into a colored folder takes that color.
      const painted = this.colors().filter(c => next(c.path) !== undefined);
      for (const { path } of painted) this.db.prepare('DELETE FROM folder_colors WHERE path=?').run(path);
      for (const { path, color } of painted) if (path !== from || to !== parent(from)) this.db.prepare('INSERT OR IGNORE INTO folder_colors VALUES (?,?)').run(next(path)!, color);
    });
  }
  async put(path: string, data: Buffer, expires?: number, fn = false, folder?: string) {
    if (fn) {
      if (!/^[a-z][a-z0-9-]{0,62}$/.test(path)) throw new TubError(400, 'Use a short lowercase function name with letters, digits or dashes.');
      path = 'api/' + path;
    } else if (reserved(path)) throw new TubError(400, '/api/ is reserved for functions.');
    if (!clean(path))
      throw new TubError(400, 'Choose a relative path without hidden files, empty segments or special URL characters.');
    if (folder) this.folderPath(folder);
    const kind = fn ? 'function' : /\.html?$/i.test(path) ? 'page' : 'file';
    if (fn && data.length > 65536) throw new TubError(413, 'Use a JavaScript module up to 64 KiB.');
    if (fn) await this.functions.run(data.toString());
    if (expires !== undefined && (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > 8640000000000000))
      throw new TubError(400, 'Choose a future expiry.');
    if (!this.origin()) throw new TubError(409, 'Connect a domain or configure a CDN address first.');
    const refs = kind === 'page' ? links(data.toString(), this.origin(), path) : '[]';
    await this.publish();
    this.sweep();
    if (expires && expires <= Date.now()) throw new TubError(400, 'The expiry passed during upload.');
    const id = randomUUID();
    const r = this.db.prepare('INSERT OR IGNORE INTO resources VALUES (?,?,?,?,?,?,?)').run(id, path, kind, Date.now(), expires ?? null, refs, data);
    if (!r.changes) {
      const at = this.list().items.find(i => i.path === path)?.folder;
      throw new TubError(409, 'This path is in use' + (at && at !== parent(path) ? ' by an item in ' + at : '') + '. Choose another name or delete the existing resource.');
    }
    if (folder !== undefined) this.place(id, folder);
    return { id, url: this.origin() + encode(path) };
  }
  remove(id: string) {
    if (!this.db.prepare('DELETE FROM resources WHERE id=?').run(id).changes) throw new TubError(404, 'This resource has already expired or been deleted.');
    return { removed: id };
  }
  // Only this public listener serves uploaded bytes. It has no dashboard,
  // credentials, cookies, WebSockets, or owner/management routes.
  async serve(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const fail = (status: number) => { res.writeHead(status); res.end(); };
    try {
      if (req.headers['service-worker']) return fail(403);
      const url = new URL(req.url ?? '/', 'http://cdn');
      const path = index(decodeURIComponent(url.pathname)).slice(1);
      const target = path.startsWith('api/') ? path.split('/').slice(0, 2).join('/') : path;
      const row = this.db.prepare('SELECT kind,expires,length(data) AS bytes,id FROM resources WHERE path=? AND (expires IS NULL OR expires>?)').get(target, Date.now()) as Item | undefined;
      if (!row) return fail(404);
      const method = req.method ?? 'GET';
      if (row.kind === 'function') {
        if (!['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(method)) return fail(405);
        const body = method === 'GET' || method === 'HEAD' ? undefined : (await readAll(req, 1024 * 1024)).toString('base64');
        const current = this.db.prepare('SELECT data FROM resources WHERE id=? AND (expires IS NULL OR expires>?)').get(row.id, Date.now());
        if (!current) return fail(404);
        const headers: [string, string][] = [];
        for (const [name, value] of Object.entries(req.headers)) {
          if (!value || /^(host|cookie|connection|upgrade|transfer-encoding|content-length|proxy-.*|x-forwarded-.*|cf-access-.*)$/i.test(name)) continue;
          for (const v of Array.isArray(value) ? value : [value]) headers.push([name, v]);
        }
        const reply = await this.functions.run(Buffer.from(current.data as Uint8Array).toString(), {
          url: this.origin() + url.pathname + url.search, method, headers, body,
        });
        if (reply.status < 200 || reply.status > 599) return fail(502);
        res.removeHeader('Access-Control-Allow-Origin');
        for (const [name, value] of Object.entries(reply.headers)) {
          if (!value || /^(connection|keep-alive|content-length|transfer-encoding|upgrade|trailer|set-cookie2?|cache-control|clear-site-data|service-worker-allowed|x-content-type-options|proxy-.*|alt-svc)$/i.test(name)) continue;
          res.setHeader(name, value);
        }
        res.statusCode = reply.status;
        return void res.end(method === 'HEAD' ? undefined : reply.body);
      }
      if (!['GET', 'HEAD'].includes(method)) return fail(405);
      const type = types[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream';
      res.setHeader('Content-Type', type.startsWith('text/') ? type + '; charset=utf-8' : type);
      res.setHeader('Accept-Ranges', 'bytes');
      let start = 0, end = row.bytes - 1;
      if (req.headers.range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
        if (match) {
          start = match[1] ? Number(match[1]) : Math.max(0, row.bytes - Number(match[2]));
          end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
        }
        if (!match || start > end) { res.setHeader('Content-Range', 'bytes */' + row.bytes); return fail(416); }
        res.statusCode = 206;
        res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + row.bytes);
      }
      res.setHeader('Content-Length', end - start + 1);
      if (method === 'HEAD') return void res.end();
      const file = this.db.prepare('SELECT substr(data,?,?) AS data FROM resources WHERE id=?').get(start + 1, end - start + 1, row.id);
      res.end(file?.data as Uint8Array);
    } catch (error) {
      fail(error instanceof TubError ? error.status : error instanceof URIError ? 400 : 500);
    }
  }
}
