// @ts-check
// Sites on this machine: `shebang-tubs dev <folder>` runs a site with the
// runtime tubs runs it with, workerd (Cloudflare Workers' open-source
// runtime), fetched by npm at the version tubd carries. A site with
// functions runs as in its own container on tubs (workerd's wrangler mode);
// a files-only site runs on the same worker tubs' shared sites process
// uses, from a copy of its files less what is never served. Both reload on
// every change.
//
// The worker, the ignore rules and the versions are copies of tubd's
// (tubd/src/shared-sites.ts, tubd/src/sites.ts); a test keeps them equal.

import { spawn, execFile } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** tubd's workerd and esbuild (tubd/src/sites.ts). */
export const WORKERD_VERSION = '1.20261209.1';
export const ESBUILD_VERSION = '0.28.2';
export const WRANGLER_NAMES = ['wrangler.json', 'wrangler.jsonc'];
export const NEVER_SERVED = ['.env', '.env.*', 'compose.yaml', 'compose.override.yaml', 'tub.yaml', 'deployment.yaml', 'wrangler.json', 'wrangler.jsonc', '.assetsignore', '.dockerignore', '.git', 'data/', 'restore/', 'images/', 'node_modules/'];
const NOT_FOUND = ['none', '404-page', 'single-page-application'];

/** @param {string} text */
export function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

export class SiteError extends Error {}

/**
 * The folder's wrangler.json, checked as tubd checks it on deploy, so what
 * runs here deploys there.
 * @param {string} dir
 * @returns {Promise<{ file: string, name?: string, functions: boolean, assets?: string, notFound: string }>}
 */
export async function readSite(dir) {
  const file = WRANGLER_NAMES.find((n) => existsSync(path.join(dir, n)));
  if (!file) throw new SiteError(`${dir} has no wrangler.json: dev runs sites (read \`shebang-tubs guide sites\`)`);
  /** @type {any} */
  let w;
  try {
    w = parseJsonc(await readFile(path.join(dir, file), 'utf8'));
  } catch (err) {
    throw new SiteError(`${file} is not valid JSON: ${/** @type {Error} */ (err).message}`);
  }
  if (!w || typeof w !== 'object') throw new SiteError(`${file} must be an object`);
  /** @param {string} p @param {string} what */
  const inside = (p, what) => {
    const n = path.posix.normalize(String(p).replace(/\\/g, '/'));
    if (n.startsWith('..') || path.posix.isAbsolute(n)) throw new SiteError(`${file}: ${what} ${p} is outside the folder`);
    if (!existsSync(path.join(dir, n))) throw new SiteError(`${file}: ${what} ${p} is not in the folder`);
    return n;
  };
  if (w.main !== undefined) {
    if (typeof w.main !== 'string') throw new SiteError(`${file}: main must be the path of the functions' entry file`);
    inside(w.main, 'main');
    if (typeof w.compatibility_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w.compatibility_date)) {
      throw new SiteError(`${file}: functions need "compatibility_date": "YYYY-MM-DD" (today's date is fine), the Workers API version they are written for`);
    }
  }
  const assets = w.assets?.directory !== undefined ? inside(String(w.assets.directory), 'assets.directory') : undefined;
  if (assets && ['data', 'restore', 'images', '.git'].some((d) => assets === d || assets.startsWith(`${d}/`))) {
    throw new SiteError(`${file}: assets.directory ${assets} holds the tub's data, which is never served: put the files in public/`);
  }
  if (w.main === undefined && assets === undefined) throw new SiteError(`${file} needs main (functions), assets.directory (files), or both`);
  const notFound = w.assets?.not_found_handling ?? 'none';
  if (!NOT_FOUND.includes(notFound)) throw new SiteError(`${file}: assets.not_found_handling must be one of ${NOT_FOUND.join(', ')}`);
  return { file, ...(typeof w.name === 'string' ? { name: w.name } : {}), functions: w.main !== undefined, ...(assets ? { assets } : {}), notFound };
}

/**
 * gitignore's rules, as .assetsignore uses them (a copy of tubd's ignoreMatcher).
 * @param {readonly string[]} lines
 * @returns {(rel: string, isDir: boolean) => boolean}
 */
export function ignoreMatcher(lines) {
  /** @type {{ re: RegExp, negate: boolean, dirOnly: boolean }[]} */
  const rules = [];
  for (const raw of lines) {
    let line = raw.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    if (!line) continue;
    let re = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '*' && line[i + 1] === '*') {
        if (line[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    rules.push({ re: new RegExp(anchored ? `^${re}$` : `(?:^|/)${re}$`), negate, dirOnly });
  }
  return (rel, isDir) => {
    let out = false;
    for (const r of rules) if ((!r.dirOnly || isDir) && r.re.test(rel)) out = !r.negate;
    return out;
  };
}

/**
 * Copies a site's files, less ignored ones and symbolic links (a copy of tubd's copyAssets).
 * @param {string} from @param {string} to @param {(rel: string, isDir: boolean) => boolean} ignored
 */
export async function copyAssets(from, to, ignored) {
  let count = 0;
  /** @param {string} rel */
  const walk = async (rel) => {
    await mkdir(path.join(to, rel), { recursive: true, mode: 0o755 });
    for (const e of await readdir(path.join(from, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!ignored(r, true)) await walk(r);
      } else if (e.isFile() && !ignored(r, false)) {
        const src = path.join(from, r), dst = path.join(to, r);
        const st = await lstat(src);
        if (st.mode & 0o004) await link(src, dst).catch(() => copyFile(src, dst));
        else {
          await copyFile(src, dst);
          await chmod(dst, 0o644);
        }
        count++;
      }
    }
  };
  await walk('');
  return count;
}

export const WORKER = String.raw`// Written by tubd: serves files-only sites the way Cloudflare's assets do.
const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json',
  map: 'application/json', webmanifest: 'application/manifest+json', txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8', xml: 'application/xml', rss: 'application/rss+xml',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
  otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav',
  ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', pdf: 'application/pdf', wasm: 'application/wasm',
  zip: 'application/zip', gz: 'application/gzip', glb: 'model/gltf-binary', gltf: 'model/gltf+json',
};
const typeOf = (p) => TYPES[(p.split('/').pop().split('.').slice(1).pop() || '').toLowerCase()] || 'application/octet-stream';

export default {
  async fetch(request, env) {
    const site = request.headers.get('x-tubs-site');
    const notFound = request.headers.get('x-tubs-not-found') || 'none';
    const plain = (status, text) => new Response(request.method === 'HEAD' ? null : text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    if (!site) return plain(404, 'Not Found');
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    const url = new URL(request.url);
    const p = url.pathname;
    let decoded;
    try { decoded = decodeURIComponent(p); } catch { return plain(400, 'Bad Request'); }
    if (/%2f|%5c/i.test(p) || /[\\\0]/.test(decoded) || decoded.split('/').some((s) => s.startsWith('.') && s !== '.well-known')) return plain(404, 'Not Found');

    const at = (q) => 'http://files/' + site + q;
    // A file answers with its bytes; a folder with a JSON listing, which is never sent on.
    const kind = async (q) => {
      const r = await env.FILES.fetch(at(q), { method: 'HEAD' });
      if (r.status !== 200) return undefined;
      return (r.headers.get('content-type') || '').startsWith('application/json') ? 'dir' : 'file';
    };
    const isFile = async (q) => (await kind(q)) === 'file';
    const redirect = (to) => new Response(null, { status: 307, headers: { location: to + url.search } });

    const serve = async (q, status) => {
      const headers = {};
      const range = request.headers.get('range');
      if (range && status === 200) headers.range = range;
      const r = await env.FILES.fetch(at(q), { method: request.method, headers });
      if (r.status !== 200 && r.status !== 206) return plain(404, 'Not Found');
      const size = (r.headers.get('content-range') || '').split('/')[1] || r.headers.get('content-length') || '0';
      const modified = r.headers.get('last-modified') || '';
      const etag = '"' + size + '-' + (Date.parse(modified) / 1000 || 0).toString(36) + '"';
      const out = {
        'content-type': typeOf(q), etag, 'cache-control': 'public, max-age=0, must-revalidate',
        'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff',
      };
      if (modified) out['last-modified'] = modified;
      if (status === 200 && request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: out });
      for (const h of ['content-length', 'content-range']) if (r.headers.get(h)) out[h] = r.headers.get(h);
      return new Response(request.method === 'HEAD' ? null : r.body, { status: r.status === 206 ? 206 : status, headers: out });
    };

    // Cloudflare's auto-trailing-slash: /page for page.html, /dir/ for dir/index.html.
    if (p.endsWith('/index.html')) {
      if (await isFile(p)) return redirect(p.slice(0, -'index.html'.length));
    } else if (p.endsWith('.html')) {
      if (await isFile(p)) return redirect(p.slice(0, -'.html'.length));
    } else if (p.endsWith('/')) {
      if (await isFile(p + 'index.html')) return serve(p + 'index.html', 200);
      if (p !== '/' && (await isFile(p.slice(0, -1) + '.html'))) return redirect(p.slice(0, -1));
    } else {
      const k = await kind(p);
      if (k === 'file') return serve(p, 200);
      if (await isFile(p + '.html')) return serve(p + '.html', 200);
      if (k === 'dir' && (await isFile(p + '/index.html'))) return redirect(p + '/');
    }

    if (notFound === 'single-page-application' && (await isFile('/index.html'))) return serve('/index.html', 200);
    if (notFound === '404-page') {
      const parts = p.split('/').slice(0, -1);
      for (let i = parts.length; i >= 1; i--) {
        const q = parts.slice(0, i).join('/') + '/404.html';
        if (await isFile(q)) return serve(q, 404);
      }
    }
    return plain(404, 'Not Found');
  },
};
`;

/** @param {string} s */
const capnpString = (s) => JSON.stringify(s);

/**
 * workerd's configuration for one files-only site on this machine: tubs' worker, the copied files, one port.
 * @param {string} root where worker.js and the files (www/) are @param {string} address host:port @param {string} notFound
 */
export function devConfig(root, address, notFound) {
  return [
    'using Workerd = import "/workerd/workerd.capnp";',
    'const config :Workerd.Config = (',
    '  services = [',
    '    (name = "sites", worker = .sites),',
    // The worker reads <site>/<path> from the files service: here the one site is www/.
    `    (name = "files", disk = (path = ${capnpString(root)}, writable = false, allowDotfiles = true)),`,
    '  ],',
    `  sockets = [(name = "site", address = ${capnpString(address)}, service = "sites", http = (injectRequestHeaders = [(name = "x-tubs-site", value = "www"), (name = "x-tubs-not-found", value = ${capnpString(notFound)})]))],`,
    ');',
    'const sites :Workerd.Worker = (',
    '  modules = [(name = "worker.js", esModule = embed "worker.js")],',
    '  compatibilityDate = "2026-11-01",',
    '  bindings = [(name = "FILES", service = "files")],',
    ');',
    '',
  ].join('\n');
}

/**
 * workerd and esbuild at tubd's versions, through npm's cache (fetched once).
 * @returns {Promise<{ workerd: string, esbuild: string }>}
 */
export async function siteTools() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const printPath = 'node -e "process.stdout.write(process.env.PATH)"';
  const PATH = await new Promise((resolve, reject) => {
    execFile(npm, ['exec', '--yes', `--package=workerd@${WORKERD_VERSION}`, `--package=esbuild@${ESBUILD_VERSION}`, '-c', printPath], { shell: process.platform === 'win32' }, (err, stdout, stderr) =>
      err ? reject(new SiteError(`npm could not fetch workerd ${WORKERD_VERSION}: ${(stderr || err.message).trim().split('\n').slice(-3).join(' ')}`)) : resolve(stdout));
  });
  const ext = process.platform === 'win32' ? '.cmd' : '';
  for (const dir of String(PATH).split(path.delimiter)) {
    const workerd = path.join(dir, `workerd${ext}`), esbuild = path.join(dir, `esbuild${ext}`);
    if (existsSync(workerd) && existsSync(esbuild)) return { workerd, esbuild };
  }
  throw new SiteError(`npm fetched workerd ${WORKERD_VERSION} but it is not where npm said`);
}

/**
 * Runs the site in `dir` at http://<host>:<port> until stopped, reloading on
 * every change. Resolves when workerd exits.
 * @param {string} dir
 * @param {{ host?: string, port?: number, say?: (line: string) => void, tools?: { workerd: string, esbuild: string }, signal?: AbortSignal, label?: string, deploy?: string }} [opts]
 *   label: the folder as the person wrote it; deploy: the command that deploys it.
 */
export async function runSite(dir, opts = {}) {
  const say = opts.say ?? ((l) => process.stderr.write(l + '\n'));
  const label = opts.label ?? dir;
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 8787;
  const site = await readSite(dir);
  const tools = opts.tools ?? (say(`workerd ${WORKERD_VERSION}, as tubs runs it (npm fetches it the first time)...`), await siteTools());
  const env = { ...process.env, WORKERD_ESBUILD: tools.esbuild };
  /** @type {string[]} */
  let args;
  /** @type {(() => Promise<void>) | undefined} */
  let cleanup;
  if (site.functions) {
    if (site.assets === '.') {
      // As a deploy does: the folder holds .env and data/, which must not be served.
      const file = path.join(dir, '.assetsignore');
      const was = existsSync(file) ? await readFile(file, 'utf8') : '';
      const have = new Set(was.split('\n').map((l) => l.trim()));
      const add = NEVER_SERVED.filter((l) => !have.has(l));
      if (add.length) {
        await writeFile(file, `${was}${was && !was.endsWith('\n') ? '\n' : ''}${was ? '\n' : ''}# Added by shebang tubs: the tub's own files, secrets and data are never served.\n${add.join('\n')}\n`);
        say('Added .assetsignore: with "directory": "." it keeps .env, data/ and tubs\' files from being served (a deploy does the same).');
      }
    }
    await mkdir(path.join(dir, 'data', 'workerd'), { recursive: true });
    args = ['serve', dir, '--experimental', '--watch', '-s', `http=${host}:${port}`, '--data-dir', path.join(dir, 'data', 'workerd'), ...(existsSync(path.join(dir, '.env')) ? ['--env-file', path.join(dir, '.env')] : [])];
    say(`${label}: functions (${site.file} main), as in a workerd of its own on tubs. KV is kept in data/workerd/, secrets come from .env.`);
  } else {
    const root = await mkdtemp(path.join(tmpdir(), 'shebang-tubs-dev-'));
    const from = path.join(dir, /** @type {string} */ (site.assets));
    const own = existsSync(path.join(dir, '.assetsignore')) ? await readFile(path.join(dir, '.assetsignore'), 'utf8') : '';
    const ignored = ignoreMatcher([...(site.assets === '.' ? NEVER_SERVED : ['.assetsignore']), ...own.split('\n')]);
    let n = 0;
    const copy = async () => {
      const fresh = path.join(root, `.www-${n++}`);
      await copyAssets(from, fresh, ignored);
      const live = path.join(root, 'www'), old = path.join(root, `.old-${n}`);
      if (existsSync(live)) await rename(live, old);
      await rename(fresh, live);
      await rm(old, { recursive: true, force: true });
    };
    await copy();
    await writeFile(path.join(root, 'worker.js'), WORKER);
    await writeFile(path.join(root, 'config.capnp'), devConfig(root, `${host}:${port}`, site.notFound));
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const watcher = watch(from, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(() => void copy().catch((err) => say(`copying the files: ${err.message}`)), 150);
    });
    cleanup = async () => {
      watcher.close();
      clearTimeout(timer);
      await rm(root, { recursive: true, force: true });
    };
    args = ['serve', '--watch', path.join(root, 'config.capnp')];
    say(`${label}: files only (no main in ${site.file}), served as tubs' shared sites process serves them: dot files, .env, data/ and tubs' files are left out.`);
  }
  // A successful spawn doesn't mean the port belongs to this process. workerd
  // reports its actual listener (including an OS-assigned port) on fd 3.
  const child = spawn(tools.workerd, [...args, '--control-fd', '3'], { env, stdio: ['ignore', 'inherit', 'inherit', 'pipe'], shell: process.platform === 'win32' });
  const events = createInterface({ input: /** @type {import('node:stream').Readable} */ (child.stdio[3]) });
  let ready = false;
  events.on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (ready || event?.event !== 'listen' || event.socket !== (site.functions ? 'http' : 'site') || !Number.isInteger(event.port) || event.port < 1) return;
    ready = true;
    say(`Serving at http://${host === '0.0.0.0' ? 'localhost' : host}:${event.port} (Ctrl-C stops). It reloads on every change. Deploy with ${opts.deploy ?? `shebang-tubs deploy ${label} --wait`}`);
  });
  const stop = () => child.kill('SIGTERM');
  opts.signal?.addEventListener('abort', stop);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code ?? (ready ? 0 : 1)));
    });
  } finally {
    events.close();
    opts.signal?.removeEventListener('abort', stop);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await cleanup?.();
  }
}
