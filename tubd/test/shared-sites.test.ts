// Files-only sites in one shared workerd: what is copied, the configuration,
// the containers tubd asks Docker for, and how the worker answers.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, it, type TestContext } from 'node:test';
import { copyAssets, ignoreMatcher, SharedSites, SITE_COMPOSE_MARK, SiteCompose, WORKER, workerdConfig } from '../src/shared-sites.ts';
import { Holds } from '../src/parts/hold.ts';
import { ensureSitesImage, ensureSiteImages, NEVER_SERVED, SITES_IMAGE, siteImagesIn, writeSiteFiles } from '../src/sites.ts';
import { Functions } from '../src/modules/cdn/functions.ts';
import { NotHere } from '../src/parts/wanted.ts';
import { useDocker } from './docker-bin.ts';
import { partsOnTheirWay } from './parts-kit.ts';

const dirs: string[] = [];
async function folder(files: Record<string, string> = {}): Promise<string> {
  const d = await mkdtemp(path.join(os.tmpdir(), 'tubd-shared-'));
  dirs.push(d);
  for (const [f, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(d, f)), { recursive: true });
    await writeFile(path.join(d, f), text);
  }
  return d;
}
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

async function tree(d: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(path.join(d, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await tree(d, r)));
    else out.push(r);
  }
  return out.sort();
}

/** Docker as far as the shared sites need it: which containers run, and every call. */
function fakeDocker() {
  const running = new Map<string, string>();
  const published = new Map<string, Record<string, { HostIp: string; HostPort: string }[]>>();
  const calls: string[][] = [];
  /** Containers Docker can't answer about. */
  const unclear = new Set<string>();
  const docker = async (args: string[]): Promise<string> => {
    calls.push(args);
    const [cmd, ...rest] = args;
    if (cmd === 'inspect') {
      const name = rest.at(-1)!;
      if (unclear.has(name)) throw new Error('Cannot connect to the Docker daemon');
      if (!running.has(name)) throw new Error('no such container');
      if (rest.some(x => x.includes('PortBindings'))) return JSON.stringify(published.get(name) ?? {});
      return rest.some((x) => x.includes('Config.Image')) ? `true ${running.get(name)}\n` : 'true\n';
    }
    if (cmd === 'run') {
      const name = rest[rest.indexOf('--name') + 1]!;
      running.set(name, rest.find((x) => x.startsWith('shebang-tubs/sites:'))!);
      const ports = rest.filter((_, i) => rest[i - 1] === '--publish');
      published.set(name, Object.fromEntries(ports.map(p => {
        const [HostIp, HostPort, port] = p.split(':');
        return [port + '/tcp', [{ HostIp, HostPort }]];
      })));
    }
    if (cmd === 'rm') for (const n of rest.filter((x) => x !== '-f')) running.delete(n);
    if (cmd === 'image') return 'sha256:x\n';
    if (cmd === 'logs') return 'Reloading due to config change...\n' + [...Array(30)].map((_, i) => `Listening on http://localhost:${21000 + i}\n`).join('');
    return '';
  };
  return { docker, running, calls, published, unclear };
}

describe('the ignore list', () => {
  it('follows gitignore: basenames anywhere, anchored paths, folders, ! and **', () => {
    const m = ignoreMatcher(['# comment', '.env', '.env.*', 'data/', '/top.txt', 'docs/**/*.md', '*.log', '!keep.log', '']);
    assert.equal(m('.env', false), true);
    assert.equal(m('sub/.env', false), true);
    assert.equal(m('.env.local', false), true);
    assert.equal(m('data', true), true);
    assert.equal(m('data', false), false, 'a trailing slash is folders only');
    assert.equal(m('top.txt', false), true);
    assert.equal(m('sub/top.txt', false), false, 'a leading slash anchors');
    assert.equal(m('docs/a/b/c.md', false), true);
    assert.equal(m('docs/c.md', false), true);
    assert.equal(m('x.log', false), true);
    assert.equal(m('keep.log', false), false);
    assert.equal(m('index.html', false), false);
  });
});

describe('copying a site', () => {
  it('leaves out ignored files, symbolic links and folders it skips, and makes private files readable', async () => {
    const from = await folder({ 'index.html': 'hi', '.env': 'S=1', 'data/kv.sqlite': 'db', 'img/a.png': 'png', 'compose.yaml': 'x', 'private.txt': 'p' });
    await chmod(path.join(from, 'private.txt'), 0o600);
    await symlink('/etc/passwd', path.join(from, 'pw'));
    const to = path.join(await folder(), 'out');
    const n = await copyAssets(from, to, ignoreMatcher(NEVER_SERVED));
    assert.deepEqual(await tree(to), ['img/a.png', 'index.html', 'private.txt']);
    assert.equal(n, 3);
    assert.equal((await stat(path.join(to, 'private.txt'))).mode & 0o777, 0o644);
  });
});

describe('workerd configuration', () => {
  it('opens a port per site, each naming its site, all on one worker and the copied files', () => {
    const c = workerdConfig([['blog', { port: 21001, notFound: 'none' }], ['docs', { port: 21002, notFound: '404-page' }]]);
    assert.match(c, /address = "\*:21001", service = "sites", http = \(injectRequestHeaders = \[\(name = "x-tubs-site", value = "blog"\), \(name = "x-tubs-not-found", value = "none"\)\]\)/);
    assert.match(c, /value = "docs"\), \(name = "x-tubs-not-found", value = "404-page"\)/);
    assert.match(c, /disk = \(path = "\/sites\/www", writable = false, allowDotfiles = true\)/);
    assert.equal(c.match(/address =/g)?.length, 2);
  });
});

describe('the shared sites process', () => {
  const site = (files: Record<string, string> = {}) => folder({ 'wrangler.json': '{"assets":{"directory":"."}}', 'index.html': '<h1>hi</h1>', '.env': 'SECRET=1', ...files });

  it('checks and builds a missing site image on the same Docker engine as the container', async () => {
    const binDir = await folder({ workerd: 'fixture' });
    const d = fakeDocker();
    const steps: string[] = [];
    const s = new SharedSites({
      stateDir: await folder(), container: () => 'tubd-abc-sites', binDir,
      docker: async (args, input) => {
        if (args[0] === 'image') {
          steps.push('inspect ' + args.at(-1));
          throw new Error('no such image');
        }
        if (args[0] === 'build') {
          steps.push('build');
          assert.deepEqual(args.slice(1), ['-q', '-t', SITES_IMAGE, '-f', '-', binDir]);
          assert.match(input ?? '', /COPY workerd esbuild/);
          return 'sha256:x';
        }
        if (args[0] === 'run') steps.push('run');
        return d.docker(args);
      },
    });
    await s.publish('blog', await site(), 21001);
    assert.deepEqual(steps, ['inspect ' + SITES_IMAGE, 'build', 'run']);
  });

  it('copies a site in, runs workerd on the host network watching its configuration, and adds sites without a new container', async () => {
    const state = await folder();
    const d = fakeDocker();
    const s = new SharedSites({ stateDir: state, container: () => 'tubd-abc-sites', docker: d.docker });
    await s.publish('blog', await site(), 21001);
    assert.deepEqual(await tree(path.join(state, 'sites/www/blog')), ['index.html']);
    const run = d.calls.find((c) => c[0] === 'run')!;
    assert.ok(run.includes('--network') && run[run.indexOf('--network') + 1] === 'host');
    assert.deepEqual(run.slice(-4), [SITES_IMAGE, 'serve', '--watch', '/sites/config.capnp']);
    for (const f of ['--read-only', '--cap-drop']) assert.ok(run.includes(f), f);
    assert.ok(run.includes(`${path.join(state, 'sites')}:/sites:ro`));
    assert.equal(await s.state('blog'), 'running');
    assert.equal(s.service('blog'), 'http://tubd-abc-sites-edge:21001');
    assert.equal(s.service('nope'), undefined);

    await s.publish('docs', await site(), 21002);
    assert.equal(d.calls.filter((c) => c[0] === 'run').length, 1, 'the running workerd reloads instead');
    assert.match(await readFile(path.join(state, 'sites/config.capnp'), 'utf8'), /\*:21002/);
  });

  it('publishes only active Docker Desktop sites on loopback and reuses unchanged bindings', async () => {
    const d = fakeDocker();
    const name = 'tubd-mac-sites';
    const opts = { stateDir: await folder(), container: () => name, docker: d.docker, loopback: true };
    const s = new SharedSites(opts);
    await s.publish('blog', await site(), 21001);
    const run = d.calls.find(c => c[0] === 'run')!;
    assert.ok(!run.includes('host'));
    assert.deepEqual(d.published.get(name), { '21001/tcp': [{ HostIp: '127.0.0.1', HostPort: '21001' }] });
    await s.publish('blog', await site({ 'index.html': 'new' }), 21001);
    await new SharedSites(opts).init();
    assert.equal(d.calls.filter(c => c[0] === 'run').length, 1);
    await s.publish('docs', await site(), 21002);
    assert.deepEqual(Object.keys(d.published.get(name)!), ['21001/tcp', '21002/tcp']);
    await s.attach('tubd-mac-edge');
    assert.deepEqual(d.published.get(s.edgeContainer), {});
    await s.stop('docs');
    assert.deepEqual(Object.keys(d.published.get(name)!), ['21001/tcp']);
    await s.start('docs');
    await s.remove('blog');
    assert.deepEqual(Object.keys(d.published.get(name)!), ['21002/tcp']);
    await s.remove('docs');
    assert.equal(d.running.size, 0);
  });

  it('restores the other sites if Docker Desktop cannot bind an added port, then allows a retry', async () => {
    const d = fakeDocker();
    const name = 'tubd-mac-sites';
    let busy = true;
    const s = new SharedSites({
      stateDir: await folder(), container: () => name, loopback: true,
      docker: async args => {
        if (busy && args.includes('127.0.0.1:21002:21002')) throw new Error('port is already allocated');
        return d.docker(args);
      },
    });
    await s.publish('blog', await site(), 21001);
    await assert.rejects(s.publish('docs', await site(), 21002), /already allocated/);
    assert.equal(await s.state('blog'), 'running');
    assert.equal(await s.state('docs'), 'exited');
    assert.deepEqual(Object.keys(d.published.get(name)!), ['21001/tcp']);
    busy = false;
    await s.start('docs');
    assert.equal(await s.state('docs'), 'running');
    assert.deepEqual(Object.keys(d.published.get(name)!), ['21001/tcp', '21002/tcp']);
  });

  it('closes a stopped site\'s port, and removes the container when no site is open', async () => {
    const state = await folder();
    const d = fakeDocker();
    const s = new SharedSites({ stateDir: state, container: () => 'tubd-abc-sites', docker: d.docker });
    await s.publish('blog', await site(), 21001);
    await s.publish('docs', await site(), 21002);
    await s.stop('blog');
    assert.equal(await s.state('blog'), 'exited');
    assert.doesNotMatch(await readFile(path.join(state, 'sites/config.capnp'), 'utf8'), /21001/);
    await s.remove('docs');
    assert.equal(existsSync(path.join(state, 'sites/www/docs')), false);
    assert.equal(d.running.size, 0, 'only a stopped site left: nothing runs');
    await s.start('blog');
    assert.equal(d.running.has('tubd-abc-sites'), true);
  });

  it('gives a browser the running site’s own host port even without an edge network', async () => {
    const d = fakeDocker();
    let gateway = '172.17.0.1\n';
    const s = new SharedSites({ stateDir: await folder(), container: () => 'tubd-abc-sites', docker: async (args) => {
      if (args[0] !== 'network') return d.docker(args);
      assert.equal(args.at(-1), 'bridge');
      return gateway;
    } });
    await s.publish('blog', await site(), 21001);
    await s.publish('docs', await site(), 21002);
    assert.deepEqual(await s.checkTarget('docs'), { base: 'http://172.17.0.1:21002', network: 'bridge' });
    await s.stop('docs');
    await assert.rejects(s.checkTarget('docs'), /docs is stopped/);
    gateway = 'fd00::1';
    assert.equal((await s.checkTarget('blog')).base, 'http://[fd00::1]:21001');
    gateway = '';
    await assert.rejects(s.checkTarget('blog'), /no gateway/);
  });

  it('runs a twin on the edge network when a site gets an address, and drops it again', async () => {
    const state = await folder();
    const d = fakeDocker();
    const s = new SharedSites({ stateDir: state, container: () => 'tubd-abc-sites', docker: d.docker });
    await s.publish('blog', await site(), 21001);
    await s.attach('tubd-abc-edge');
    const twin = d.calls.find((c) => c[0] === 'run' && c.includes('tubd-abc-sites-edge'))!;
    assert.equal(twin[twin.indexOf('--network') + 1], 'tubd-abc-edge');
    await s.detach('tubd-abc-edge');
    assert.equal(d.running.has('tubd-abc-sites-edge'), false);
    assert.equal(d.running.has('tubd-abc-sites'), true);
  });

  it('says so when a site\'s port is taken, and the other sites carry on', async () => {
    const state = await folder();
    const d = fakeDocker();
    const s = new SharedSites({ stateDir: state, container: () => 'tubd-abc-sites', docker: async (args) => {
      if (args[0] === 'logs') return 'Reloading due to config change...\nSocket "site-docs": bind(): Address already in use (os error 98)\nListening on http://localhost:21001\n';
      return d.docker(args);
    } });
    await s.publish('blog', await site(), 21001);
    await assert.rejects(s.publish('docs', await site(), 21002), /port 21002 is taken/);
    assert.equal(d.running.has('tubd-abc-sites'), true);
  });

  /** Two containers on an older workerd, as a newer tubd finds them, with the older image already pruned. */
  async function upgrade(opts: { loopback?: boolean } = {}) {
    const stateDir = await folder();
    const d = fakeDocker();
    const holds = new Holds(stateDir);
    const base = { stateDir, container: () => 'tubd-abc-sites', docker: d.docker, ...opts };
    const old = new SharedSites(base);
    await old.publish('blog', await site(), 21001);
    await old.attach('tubd-abc-edge');
    const OLD = 'shebang-tubs/sites:1';
    for (const name of d.running.keys()) d.running.set(name, OLD);
    d.calls.length = 0;
    const docker = async (args: string[]) => {
      if (args[0] === 'image' && args.at(-1) === OLD) throw new Error('no such image');
      return d.docker(args);
    };
    return { d, holds, OLD, stateDir, s: new SharedSites({ ...base, docker, holds }), replaced: () => d.calls.filter((c) => ['rm', 'run'].includes(c[0]!)) };
  }

  it('keeps an older workerd running until the owner agrees, and still adds sites to it', async () => {
    const { d, holds, OLD, s, replaced } = await upgrade();
    await s.init();
    await s.attach('tubd-abc-edge');
    await s.publish('docs', await site(), 21002);
    assert.deepEqual(replaced(), []);
    assert.deepEqual(holds.list(), ['tubd-abc-sites', 'tubd-abc-sites-edge'].map((container) => ({ part: 'sites', container, from: OLD, to: SITES_IMAGE })));
    await holds.approve('sites', []);
    await s.init();
    assert.deepEqual([...d.running.values()], [SITES_IMAGE, SITES_IMAGE]);
    assert.deepEqual(holds.list(), []);
  });

  it('leaves them and their holds alone while Docker gives no clear answer', async (t) => {
    const { d, holds, OLD, s, replaced } = await upgrade();
    await s.init();
    const waiting = holds.list();
    assert.equal(waiting.length, 2);
    const said = (t as TestContext).mock.method(console, 'error', () => undefined);
    d.unclear.add('tubd-abc-sites').add('tubd-abc-sites-edge');
    await assert.rejects(s.state('blog'), /Cannot connect/, 'not known to be stopped');
    await assert.rejects(s.attach('tubd-abc-edge'), /Cannot connect/);
    await assert.rejects(s.finishHeld(), /Cannot connect/);
    await s.init();
    assert.match(String(said.mock.calls.at(-1)?.arguments[0]), /Cannot connect/, 'tubd starts all the same');
    assert.deepEqual(holds.list(), waiting);
    assert.deepEqual(replaced(), []);
    assert.deepEqual([...d.running.values()], [OLD, OLD]);
    d.unclear.clear();
    assert.equal(await s.state('blog'), 'running');
  });

  it('counts every open site when only one of the two containers could be looked at', async (t) => {
    const { d, holds, s, replaced } = await upgrade();
    (t as TestContext).mock.method(console, 'error', () => undefined);
    d.unclear.add('tubd-abc-sites-edge');
    await s.init();
    assert.deepEqual(holds.list().map((h) => h.container), ['tubd-abc-sites']);
    assert.deepEqual(await s.open(), ['blog'], 'both serve the same sites');
    assert.deepEqual(replaced(), []);
  });

  it('moves to the new workerd when Docker Desktop has to publish another port', async () => {
    const { d, holds, OLD, s, replaced } = await upgrade({ loopback: true });
    await s.init();
    assert.deepEqual(replaced(), []);
    await s.publish('docs', await site(), 21002);
    assert.equal(d.running.get('tubd-abc-sites'), SITES_IMAGE);
    assert.equal(d.running.get('tubd-abc-sites-edge'), OLD, 'the twin publishes nothing');
    assert.deepEqual(holds.list().map((h) => h.container), ['tubd-abc-sites-edge']);
  });

  it('serves on, and takes new sites, while the installed parts are on their way', async () => {
    const { d, holds, OLD, stateDir, replaced } = await upgrade();
    const parts = partsOnTheirWay();
    const fresh = new SharedSites({ stateDir: await folder(), container: () => 'tubd-new-sites', docker: d.docker, holds, binDir: parts.wanted });
    await assert.rejects(fresh.publish('blog', await site(), 21001), { status: 503, message: 'Tubs is still setting up sites. Try again shortly.' });
    const running = new SharedSites({ stateDir, container: () => 'tubd-abc-sites', docker: d.docker, holds, binDir: parts.wanted });
    await running.publish('docs', await site(), 21002);
    assert.deepEqual(replaced(), []);
    assert.deepEqual(holds.list(), []);
    parts.come();
    // The same object, without a restart of tubd: what runs waits for the owner, what doesn't starts.
    await running.init();
    assert.deepEqual(replaced(), []);
    assert.deepEqual(holds.list(), ['tubd-abc-sites', 'tubd-abc-sites-edge'].map((container) => ({ part: 'sites', container, from: OLD, to: parts.images.sites })));
    await fresh.publish('blog', await site(), 21001);
    assert.equal(d.running.get('tubd-new-sites'), parts.images.sites);
    assert.equal(d.calls.some((c) => c[0] === 'build'), false, 'there is nothing to build it from');
    await holds.approve('sites', []);
    await running.init();
    assert.equal(d.running.get('tubd-abc-sites'), parts.images.sites);
  });

  it('has nothing waiting once its containers are gone', async () => {
    const { holds, s } = await upgrade();
    await s.init();
    await s.detach('tubd-abc-edge');
    assert.deepEqual(holds.list().map((h) => h.container), ['tubd-abc-sites']);
    await s.stop('blog');
    assert.deepEqual(holds.list(), []);
  });

  it('forgets sites whose tubs are gone when it starts', async () => {
    const state = await folder();
    const d = fakeDocker();
    const s = new SharedSites({ stateDir: state, container: () => 'tubd-abc-sites', docker: d.docker });
    await s.publish('gone', await site(), 21001);
    const again = new SharedSites({ stateDir: state, container: () => 'tubd-abc-sites', docker: d.docker });
    await again.init(() => false);
    assert.equal(again.has('gone'), false);
    assert.equal(existsSync(path.join(state, 'sites/www/gone')), false);
  });
});

describe('a site tub\'s compose project', () => {
  it('runs a files-only site from the pack shared, and says so in ps', async () => {
    const d = fakeDocker();
    const state = await folder();
    const shared = new SharedSites({ stateDir: state, container: () => 'tubd-abc-sites', docker: d.docker });
    const dir = await folder({ 'wrangler.json': '{"assets":{"directory":"public"}}', 'public/index.html': 'hi' });
    await writeSiteFiles(dir, 'blog');
    assert.ok((await readFile(path.join(dir, 'compose.yaml'), 'utf8')).startsWith(SITE_COMPOSE_MARK));
    const c = new SiteCompose({ name: 'blog', dir, port: 21001, own: false, shared }, 'blog', dir, path.join(dir, 'override.yaml'), {});
    // compose down for a container of its own from before: harmless when there is none.
    (c as unknown as { exec: () => Promise<string> }).exec = async () => '';
    await c.up();
    assert.equal(shared.has('blog'), true);
    assert.deepEqual(await c.ps(), [{ service: 'app', state: 'running', health: '', exitCode: 0 }]);
    assert.equal(await c.containerId('app'), undefined);
    await c.stop();
    assert.equal((await c.ps())[0]!.state, 'exited');
    await c.down();
    assert.equal(shared.has('blog'), false);
  });
});

describe('the worker', () => {
  /** The worker against a folder, with the files service workerd's disk service is: bytes for a file, a JSON listing for a folder. */
  async function worker(files: Record<string, string>, notFound = 'none') {
    const root = await folder(Object.fromEntries(Object.entries(files).map(([k, v]) => [`site/${k}`, v])));
    const mod = path.join(await folder(), 'worker.mjs');
    await writeFile(mod, WORKER);
    const w = (await import(pathToFileURL(mod).href)).default as { fetch: (r: Request, env: unknown) => Promise<Response> };
    const FILES = {
      async fetch(url: string, init: { method?: string } = {}) {
        const p = path.join(root, decodeURIComponent(new URL(url).pathname));
        const st = await stat(p).catch(() => undefined);
        if (!st) return new Response('Not Found', { status: 404 });
        if (st.isDirectory()) return new Response(init.method === 'HEAD' ? null : '[]', { headers: { 'content-type': 'application/json', 'last-modified': st.mtime.toUTCString() } });
        const body = await readFile(p);
        return new Response(init.method === 'HEAD' ? null : body, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length), 'last-modified': st.mtime.toUTCString() } });
      },
    };
    return async (p: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
      const res = await w.fetch(new Request(`http://x${p}`, { ...init, headers: { 'x-tubs-site': 'site', 'x-tubs-not-found': notFound, ...init.headers } }), { FILES });
      return { status: res.status, type: res.headers.get('content-type'), location: res.headers.get('location'), etag: res.headers.get('etag'), body: await res.text() };
    };
  }

  it('serves pages the way Cloudflare does: /about for about.html, /dir/ for dir/index.html', async () => {
    const get = await worker({ 'index.html': 'home', 'about.html': 'about', 'docs/index.html': 'docs', 'img/a.png': 'png', 'data.json': '{}' });
    assert.deepEqual(await get('/'), { status: 200, type: 'text/html; charset=utf-8', location: null, etag: (await get('/')).etag, body: 'home' });
    assert.equal((await get('/about')).body, 'about');
    assert.equal((await get('/about.html')).location, '/about');
    assert.equal((await get('/about/')).location, '/about');
    assert.equal((await get('/index.html')).location, '/');
    assert.equal((await get('/docs')).location, '/docs/');
    assert.equal((await get('/docs/')).body, 'docs');
    assert.equal((await get('/docs/index.html')).location, '/docs/');
    assert.equal((await get('/img/a.png')).type, 'image/png');
    assert.equal((await get('/data.json')).type, 'application/json');
    assert.equal((await get('/about.html?x=1')).location, '/about?x=1');
  });

  it('answers a matching ETag with 304, and refuses anything but GET and HEAD', async () => {
    const get = await worker({ 'index.html': 'home' });
    const { etag } = await get('/');
    assert.equal((await get('/', { headers: { 'if-none-match': etag! } })).status, 304);
    assert.equal((await get('/', { method: 'POST' })).status, 405);
  });

  it('never lists a folder or serves dot files, encoded slashes or another site\'s path', async () => {
    const get = await worker({ 'index.html': 'home', 'sub/a.txt': 'a', '.hidden': 'h', '.well-known/security.txt': 'sec' });
    assert.equal((await get('/sub')).status, 404, 'a folder without index.html');
    assert.equal((await get('/.hidden')).status, 404);
    assert.equal((await get('/.well-known/security.txt')).body, 'sec');
    assert.equal((await get('/..%2fsite/index.html')).status, 404);
    assert.equal((await get('/sub%5ca.txt')).status, 404);
  });

  it('follows not_found_handling: a 404 page, or the app for every path', async () => {
    const nf = await worker({ 'index.html': 'home', '404.html': 'top', 'deep/404.html': 'deep' }, '404-page');
    assert.deepEqual([(await nf('/nope')).status, (await nf('/nope')).body], [404, 'top']);
    assert.equal((await nf('/deep/er/nope')).body, 'deep');
    const spa = await worker({ 'index.html': 'app' }, 'single-page-application');
    assert.deepEqual([(await spa('/users/7')).status, (await spa('/users/7')).body], [200, 'app']);
    const none = await worker({ 'index.html': 'home' });
    assert.equal((await none('/nope')).status, 404);
  });
});

describe('a site on the installed parts', () => {
  it('is refused before anything is written while they are on their way, and names their image after that', async () => {
    const parts = partsOnTheirWay();
    const dir = await folder({ 'index.html': 'hi', 'wrangler.json': '{"name":"blog","assets":{"directory":"."}}' });
    await assert.rejects(writeSiteFiles(dir, 'blog', parts.wanted), { status: 503, message: 'Tubs is still setting up sites. Try again shortly.' });
    assert.deepEqual(await tree(dir), ['index.html', 'wrangler.json']);
    parts.come();
    await writeSiteFiles(dir, 'blog', parts.wanted);
    assert.deepEqual(siteImagesIn(await readFile(path.join(dir, 'compose.yaml'), 'utf8')), [parts.images.sites]);
    assert.equal(await ensureSitesImage(parts.wanted, async () => assert.fail('nothing is built')), parts.images.sites);
  });

  it('starts on the image it has while they are on their way', async (t) => {
    const parts = partsOnTheirWay();
    const dir = await folder({ 'compose.yaml': `services:\n  site:\n    image: ${SITES_IMAGE}\n` });
    const docker = useDocker(dir, { containers: {}, networks: {} });
    (t as TestContext).after(() => docker.restore());
    await ensureSiteImages(path.join(dir, 'compose.yaml'), parts.wanted, 'blog');
    docker.change((w) => void (w.fail = { '^image inspect': 'No such image' }));
    await assert.rejects(ensureSiteImages(path.join(dir, 'compose.yaml'), parts.wanted, 'blog'), { status: 503 });
    parts.come();
    await assert.rejects(ensureSiteImages(path.join(dir, 'compose.yaml'), parts.wanted, 'blog'), { status: 409, message: /deploy it again to move it to shebang-tubs\/sites:0\.70\.0/ });
    assert.deepEqual(docker.changes(), []);
  });

  it('runs a function once they are here, though the first call came too early', async () => {
    let asked = 0;
    const sites = { image: async () => { asked++; throw new NotHere('sites'); } };
    const functions = new Functions(await folder(), sites.image);
    for (const n of [1, 2]) {
      await assert.rejects(functions.run('export default {}'), { status: 503, message: 'Tubs is still setting up sites. Try again shortly.' });
      assert.equal(asked, n, 'each call asks anew');
    }
    await functions.close();
  });
});
