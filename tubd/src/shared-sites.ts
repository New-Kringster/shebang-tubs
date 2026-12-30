// Files-only sites, served together. A site without functions needs no
// process of its own, so tubd runs one workerd for all of them (the "sites"
// container, tubd-<id>-sites) and gives each site its own port on it: the
// tub's host port, the same number inside and out. A tunnel or proxy on the
// edge network reaches a site at http://tubd-<id>-sites:<port>; anything
// that reaches tubs through the host's ports finds it where it always was.
//
// The container never sees a tub's folder. On every deploy tubd copies the
// site's files into .tubd/sites/www/<tub>/ (hard links where it can), less
// what .assetsignore and NEVER_SERVED leave out, so secrets, data and tubd's
// files are not even mounted in it. workerd reads that folder live: a new
// version replaces the old one in two renames, without touching the process.
// workerd reloads its ports in place. Docker Desktop also needs a new
// container when the set of ports forwarded out of its VM changes.
//
// One small worker of tubd's, the same for every site, serves the files the
// way Cloudflare's assets do: types, ETags, ranges, /page for page.html and
// /dir/ for dir/index.html, and the site's not_found_handling. Each port adds
// a request header naming its site, which workerd sets over anything a
// client sends.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { TubCompose, type ServiceStatus } from './compose.ts';
import { TubError } from './errors.ts';
import type { Holds } from './parts/hold.ts';
import { orRunning } from './parts/wanted.ts';
import { unlessMissing } from './run.ts';
import { ensureSitesImage, NEVER_SERVED, readSite, siteDocker, wranglerFile, type NotFound, type SitesFrom } from './sites.ts';

/** The first line of the compose file the site pack writes: only those run shared, never a compose file of the tub's own. */
export const SITE_COMPOSE_MARK = '# Written by shebang tubs from ';

/** Whether the tub in `dir` runs in the shared workerd: a site from the pack (its compose file) with files and no functions. */
export async function runsShared(dir: string): Promise<boolean> {
  const head = await readFile(path.join(dir, 'compose.yaml'), 'utf8').catch(() => '');
  if (!head.startsWith(SITE_COMPOSE_MARK) || !wranglerFile(dir)) return false;
  const s = await readSite(dir).catch(() => undefined);
  return !!s && !s.functions && !!s.assets;
}

export interface SharedSite {
  /** The tub's host port, which the container publishes and listens on. */
  port: number;
  notFound: NotFound;
  /** Stopped (or paused): kept, but its port is closed. */
  stopped?: boolean;
}

interface Registry {
  sites: Record<string, SharedSite>;
  /** The edge network the container joins, once a shared site has a public address. */
  network?: string;
}

type Docker = typeof siteDocker;

export interface SharedSitesOptions {
  /** tubd's state folder (.tubd): the sites live in its sites/. Mounted at the same path on the host. */
  stateDir: string;
  /** The container's name, tubd-<id>-sites. */
  container: () => string;
  /** Where workerd's binaries are (tubd's /opt/sites), to build the image the first time, or the installed parts. */
  binDir?: SitesFrom;
  /** Publish ports on the computer's loopback when host networking stops at a VM. */
  loopback?: boolean;
  /** Keeps running containers on their workerd until the owner agrees to a newer one; without it they are replaced at once. */
  holds?: Holds;
  docker?: Docker;
}

/** gitignore's rules, as .assetsignore uses them: the last pattern that matches decides, ! re-includes, a trailing / is folders only. */
export function ignoreMatcher(lines: readonly string[]): (rel: string, isDir: boolean) => boolean {
  const rules: { re: RegExp; negate: boolean; dirOnly: boolean }[] = [];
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
      const c = line[i]!;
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
 * Copies a site's files into `to`: hard links when the file is readable by
 * anyone (workerd runs without the right to read other users' files), copies
 * otherwise. Symbolic links and anything that isn't a file or folder are left
 * out, as is what `ignored` says.
 */
export async function copyAssets(from: string, to: string, ignored: (rel: string, isDir: boolean) => boolean): Promise<number> {
  let count = 0;
  const walk = async (rel: string): Promise<void> => {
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

export class SharedSites {
  private readonly root: string;
  private readonly docker: Docker;
  private reg: Registry = { sites: {} };
  private loaded = false;
  /** One change to the container at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  private readonly opts: SharedSitesOptions;

  constructor(opts: SharedSitesOptions) {
    this.opts = opts;
    this.root = path.join(opts.stateDir, 'sites');
    this.docker = opts.docker ?? siteDocker;
  }

  /** The container on the host's network, which answers on the host ports. */
  get container(): string {
    return this.opts.container();
  }
  /** Its twin on the edge network, which tunnels and proxies there reach. */
  get edgeContainer(): string {
    return `${this.opts.container()}-edge`;
  }

  /** Reads the list of sites, forgets those `keep` no longer names, and starts the container if it should run. */
  async init(keep?: (name: string) => boolean): Promise<void> {
    await this.load();
    if (keep) {
      for (const name of Object.keys(this.reg.sites)) {
        if (keep(name)) continue;
        delete this.reg.sites[name];
        await rm(path.join(this.root, 'www', name), { recursive: true, force: true });
      }
      await this.save();
    }
    if (this.active().length) await this.serial(() => this.ensure()).catch((err: Error) => console.error(`shared sites did not start: ${err.message}`));
  }

  /** The sites that are open now: what a restart of the container affects. */
  async open(): Promise<string[]> {
    await this.load();
    return this.active().map(([name]) => name);
  }

  /** Moves the containers to the new image, once the owner agreed. Unlike init(), it says when that fails. */
  async finishHeld(): Promise<void> {
    await this.load();
    // The new image or nothing: on the one that runs, nothing would have moved.
    await this.serial(async () => this.ensure(this.active().length ? await ensureSitesImage(this.opts.binDir, this.docker) : undefined));
  }

  has(name: string): boolean {
    return name in this.reg.sites;
  }

  /** Where a tunnel or proxy on the edge network sends a shared site's traffic. */
  service(name: string): string | undefined {
    const s = this.reg.sites[name];
    return s ? `http://${this.edgeContainer}:${s.port}` : undefined;
  }

  /** Without a domain, a check reaches the shared listener on the host through Docker's bridge. */
  async checkTarget(name: string): Promise<{ base: string; network: string }> {
    const site = this.reg.sites[name];
    if (!site || (await this.state(name)) !== 'running') throw new TubError(409, `${name} is stopped: start it before checking its pages`);
    const network = 'bridge';
    const gateway = (await this.docker(['network', 'inspect', '-f', '{{(index .IPAM.Config 0).Gateway}}', network]).catch(() => '')).trim();
    if (!isIP(gateway)) throw new TubError(409, `the browser cannot reach ${name}: Docker's bridge has no gateway`);
    const host = isIP(gateway) === 6 ? `[${gateway}]` : gateway;
    return { base: `http://${host}:${site.port}`, network };
  }

  /** Copies the site in `dir` in, under port `port`, and opens it. */
  async publish(name: string, dir: string, port: number): Promise<void> {
    await this.load();
    const site = await readSite(dir);
    if (site.functions || !site.assets) throw new TubError(500, `${name} has functions: it runs in a workerd of its own`);
    const www = path.join(this.root, 'www');
    await mkdir(www, { recursive: true, mode: 0o755 });
    const own = await readFile(path.join(dir, '.assetsignore'), 'utf8').catch(() => '');
    const extra = site.assets === '.' ? NEVER_SERVED : ['.assetsignore'];
    const ignored = ignoreMatcher([...extra, ...own.split('\n')]);
    const tag = randomBytes(4).toString('hex');
    const fresh = path.join(www, `.${name}.new-${tag}`);
    try {
      await copyAssets(path.join(dir, site.assets), fresh, ignored);
      const live = path.join(www, name);
      const old = path.join(www, `.${name}.old-${tag}`);
      if (existsSync(live)) await rename(live, old);
      await rename(fresh, live);
      await rm(old, { recursive: true, force: true });
    } catch (err) {
      await rm(fresh, { recursive: true, force: true });
      throw err;
    }
    const failed = await this.serial(() => this.change(name, { port, notFound: site.notFound }));
    if (failed.includes(name)) throw new TubError(409, `${name}: port ${port} is taken on this machine, so the shared sites process can't listen on it`);
  }

  async stop(name: string): Promise<void> {
    await this.set(name, true);
  }
  async start(name: string): Promise<void> {
    await this.set(name, false);
  }

  private async set(name: string, stopped: boolean): Promise<void> {
    await this.load();
    await this.serial(async () => {
      const s = this.reg.sites[name];
      if (!s || !!s.stopped === stopped) return;
      await this.change(name, { port: s.port, notFound: s.notFound, ...(stopped && { stopped }) });
    });
  }

  private async change(name: string, next: SharedSite): Promise<string[]> {
    const previous = this.reg.sites[name];
    this.reg.sites[name] = next;
    await this.save();
    try {
      return await this.ensure();
    } catch (err) {
      // Docker rejects the whole container if a single new port is taken.
      // Restore the last working set and leave the failed site retryable.
      if (this.opts.loopback) {
        this.reg.sites[name] = previous ?? { ...next, stopped: true };
        await this.save();
        await this.ensure().catch((e: Error) => console.error(`shared sites could not recover: ${e.message}`));
      }
      throw err;
    }
  }

  /** Takes a site out altogether, its copied files too. */
  async remove(name: string): Promise<void> {
    await this.load();
    if (!this.has(name)) return;
    await this.serial(async () => {
      delete this.reg.sites[name];
      await this.save();
      await this.ensure();
    });
    await rm(path.join(this.root, 'www', name), { recursive: true, force: true });
  }

  /** 'running', 'exited' (stopped, or the container is down), or undefined: not a shared site. Throws when Docker gives no clear answer. */
  async state(name: string): Promise<'running' | 'exited' | undefined> {
    await this.load();
    const s = this.reg.sites[name];
    if (!s) return undefined;
    if (s.stopped) return 'exited';
    const running = (await this.docker(['inspect', '-f', '{{.State.Running}}', this.container]).catch(unlessMissing)).trim();
    return running === 'true' ? 'running' : 'exited';
  }

  /** Starts the twin on the edge network (where tunnels and proxies reach the sites), now and whenever sites are open. */
  async attach(network: string): Promise<void> {
    await this.load();
    if (this.reg.network === network) {
      if (!this.active().length) return;
      const running = (await this.docker(['inspect', '-f', '{{.State.Running}}', this.edgeContainer]).catch(unlessMissing)).trim();
      if (running === 'true') return;
    }
    await this.serial(async () => {
      this.reg.network = network;
      await this.save();
      await this.ensure();
    });
  }

  /** Removes the twin, so the edge network can be removed. */
  async detach(network: string): Promise<void> {
    await this.load();
    if (this.reg.network !== network) return;
    await this.serial(async () => {
      delete this.reg.network;
      await this.save();
      await this.drop(this.edgeContainer);
    });
  }

  private active(): [string, SharedSite][] {
    return Object.entries(this.reg.sites).filter(([, s]) => !s.stopped).sort(([a], [b]) => a.localeCompare(b));
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    const text = await readFile(path.join(this.root, 'sites.json'), 'utf8').catch(() => '');
    if (text) this.reg = JSON.parse(text) as Registry;
    this.reg.sites ??= {};
    this.loaded = true;
  }

  private async save(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o755 });
    const file = path.join(this.root, 'sites.json');
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(this.reg, null, 2) + '\n');
    await rename(tmp, file);
  }

  /**
   * Makes the containers match the list: none without open sites; otherwise
   * workerd on the host's network and, with an edge network, its twin there,
   * both reading the same configuration. workerd watches it (--watch) and
   * reloads in place when it changes, ports and all, in some tens of
   * milliseconds. Only a new image (once the owner agrees, with holds) or a
   * change to Docker Desktop's published ports requires replacing a container.
   * Without `image`, the containers stay on theirs while the wanted one is missing.
   */
  private async ensure(image?: string): Promise<string[]> {
    const sites = this.active();
    const host = this.container, edge = this.edgeContainer;
    if (!sites.length) {
      await this.drop(host, edge);
      return [];
    }
    const wanted = image ? { image, missing: false } : await orRunning(ensureSitesImage(this.opts.binDir, this.docker), host, this.docker);
    // Written in place, not renamed over: workerd watches the files it read.
    const config = workerdConfig(sites);
    const changed = await writeIfChanged(path.join(this.root, 'worker.js'), WORKER) | await writeIfChanged(path.join(this.root, 'config.capnp'), config);
    const since = new Date(Date.now() - 1000).toISOString();
    const ports = sites.map(([, s]) => s.port);
    const started = this.opts.loopback
      ? await this.run(host, wanted, ports.flatMap(p => ['--publish', `127.0.0.1:${p}:${p}`]), ports)
      : await this.run(host, wanted, ['--network', 'host']);
    if (this.reg.network) await this.run(edge, wanted, ['--network', this.reg.network]);
    else await this.drop(edge);
    // A running workerd reloads after a short wait: the new site answers once it says so.
    return changed && !started ? this.listening(host, since, ports) : [];
  }

  private async drop(...names: string[]): Promise<void> {
    await this.docker(['rm', '-f', ...names]).catch(() => undefined);
    for (const name of names) this.opts.holds?.pick('sites', name, undefined, '');
  }

  /** Docker's published ports can't be edited on a running container. */
  private async published(name: string, ports: number[]): Promise<boolean> {
    const raw = await this.docker(['inspect', '-f', '{{json .HostConfig.PortBindings}}', name]);
    const bindings = JSON.parse(raw) as Record<string, { HostIp: string; HostPort: string }[]> | null;
    return !!bindings && Object.keys(bindings).length === ports.length && ports.every(p => {
      const list = bindings[`${p}/tcp`];
      return list?.length === 1 && list[0].HostIp === '127.0.0.1' && list[0].HostPort === String(p);
    });
  }

  /** Starts `name` unless it runs this image (or an older one that is held) with the requested ports already. */
  private async run(name: string, wanted: { image: string; missing: boolean }, network: string[], ports?: number[]): Promise<boolean> {
    const found = (await this.docker(['inspect', '-f', '{{.State.Running}} {{.Config.Image}}', name]).catch(unlessMissing)).trim();
    const [running, image] = found.split(' ');
    // Other ports need a new container anyway, so it takes the new image too.
    const keep = running === 'true' && (!ports || await this.published(name, ports));
    const next = wanted.missing ? image : this.opts.holds?.pick('sites', name, keep ? { running: true, image: image! } : undefined, wanted.image) ?? wanted.image;
    if (keep && image === next) return false;
    if (found) await this.docker(['rm', '-f', name]);
    // tubd's state folder is at the same path on the host, so the Docker daemon finds it. Read-only: workerd only reads.
    await this.docker([
      'run', '-d', '--name', name, '--restart', 'unless-stopped', ...network,
      '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
      '-v', `${this.root}:/sites:ro`,
      wanted.image, 'serve', '--watch', '/sites/config.capnp',
    ]);
    return true;
  }

  /**
   * Waits (up to five seconds) for workerd to account for every port after
   * a reload: listening, or a bind error, which closes only that site.
   * Returns the sites whose port was taken.
   */
  private async listening(name: string, since: string, ports: number[]): Promise<string[]> {
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const log = await this.docker(['logs', '--since', since, name]).catch(() => '');
      const at = log.lastIndexOf('Reloading');
      if (at < 0) continue;
      const after = log.slice(at);
      const failed = [...after.matchAll(/Socket "site-([^"]+)": bind\(\)/g)].map((m) => m[1]!);
      const failedPorts = new Set(failed.map((n) => this.reg.sites[n]?.port));
      if (ports.every((p) => failedPorts.has(p) || new RegExp(`:${p}(?!\\d)`).test(after))) {
        for (const n of failed) console.error(`shared sites: ${n}'s port ${this.reg.sites[n]?.port} is taken on this machine`);
        return failed;
      }
    }
    console.error(`shared sites: workerd did not confirm it reloaded within five seconds`);
    return [];
  }
}

async function writeIfChanged(file: string, text: string): Promise<number> {
  if ((await readFile(file, 'utf8').catch(() => undefined)) === text) return 0;
  await writeFile(file, text);
  return 1;
}

const capnpString = (s: string) => JSON.stringify(s);

/** workerd's configuration: one worker, the copied files, and a port per open site that says which site it is. */
export function workerdConfig(sites: readonly [string, SharedSite][]): string {
  const sockets = sites.map(([name, s]) =>
    `    (name = ${capnpString(`site-${name}`)}, address = ${capnpString(`*:${s.port}`)}, service = "sites", http = (injectRequestHeaders = [(name = "x-tubs-site", value = ${capnpString(name)}), (name = "x-tubs-not-found", value = ${capnpString(s.notFound)})]))`,
  );
  return [
    'using Workerd = import "/workerd/workerd.capnp";',
    '# Written by tubd: every files-only site, each on its own port.',
    'const config :Workerd.Config = (',
    '  services = [',
    '    (name = "sites", worker = .sites),',
    '    (name = "files", disk = (path = "/sites/www", writable = false, allowDotfiles = true)),',
    '  ],',
    '  sockets = [',
    sockets.join(',\n'),
    '  ],',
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
 * The worker that serves every shared site from the files service. It never
 * reaches past /sites/www/<site>/: URLs are normalised before it sees them,
 * encoded slashes and backslashes are refused, and so is any name that starts
 * with a dot but .well-known.
 */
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

/**
 * A site tub's compose project, which runs it shared when it has no
 * functions (and doesn't want the mesh, which needs a container of its own)
 * and in a workerd of its own otherwise. Everything that reads or changes the
 * tub's containers goes through here, so the rest of tubd needn't know.
 */
export class SiteCompose extends TubCompose {
  private readonly site: { name: string; dir: string; port?: number; own: boolean; shared: SharedSites };

  constructor(site: SiteCompose['site'], ...args: ConstructorParameters<typeof TubCompose>) {
    super(...args);
    this.site = site;
  }

  /** Whether this version of the site runs in the shared workerd. */
  private async sharedNow(): Promise<boolean> {
    return !this.site.own && (await runsShared(this.site.dir));
  }

  override async up(opts: { recreate?: boolean; onOutput?: (chunk: string) => void } = {}): Promise<string> {
    if (this.held) return '';
    const { name, dir, port, shared } = this.site;
    if (!(await this.sharedNow())) {
      await shared.remove(name);
      return super.up(opts);
    }
    if (port === undefined) throw new TubError(409, `${name} has no port to serve on`);
    // A container of its own from before (it had functions, or an older tubd) holds the port: it goes first.
    await super.down().catch(() => undefined);
    await shared.publish(name, dir, port);
    opts.onOutput?.(`${name}: files only, served by the shared sites process on port ${port}\n`);
    return '';
  }
  override async stop(services: string[] = []): Promise<string> {
    if (!this.site.shared.has(this.site.name)) return super.stop(services);
    await this.site.shared.stop(this.site.name);
    return '';
  }
  override async start(services: string[] = []): Promise<string> {
    if (!this.site.shared.has(this.site.name)) return super.start(services);
    await this.site.shared.start(this.site.name);
    return '';
  }
  override pause(): Promise<string> {
    return this.site.shared.has(this.site.name) ? this.stop() : super.pause();
  }
  override unpause(): Promise<string> {
    return this.site.shared.has(this.site.name) ? this.start() : super.unpause();
  }
  override async down(opts: { volumes?: boolean } = {}): Promise<string> {
    await this.site.shared.remove(this.site.name);
    return super.down(opts);
  }
  override async ps(): Promise<ServiceStatus[]> {
    const state = await this.site.shared.state(this.site.name);
    if (!state) return super.ps();
    return [{ service: 'app', state, health: '', exitCode: 0 }];
  }
  override async logs(service: string | undefined, tail: number): Promise<string> {
    if (!this.site.shared.has(this.site.name)) return super.logs(service, tail);
    return 'app  | Files only: served by the shared sites process, which keeps no log of its own per site.\n';
  }
  override async logsSince(since: string, tail: number): Promise<string> {
    return this.site.shared.has(this.site.name) ? '' : super.logsSince(since, tail);
  }
  override async followLogs(service: string | undefined, tail: number): ReturnType<TubCompose['followLogs']> {
    if (!this.site.shared.has(this.site.name)) return super.followLogs(service, tail);
    // A shared site has no log of its own: a child that prints nothing and waits to be killed.
    return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: ['ignore', 'pipe', 'pipe'] });
  }
  override async containerId(service: string): Promise<string | undefined> {
    return this.site.shared.has(this.site.name) ? undefined : super.containerId(service);
  }
}
