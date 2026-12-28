// Proves updates in parts on this machine's Docker: a slim core installs its parts from a signed list, a newer core
// leaves every tub alone, and finishing the update restarts only the tubs it named. Every tub is asked for a page every
// 100 ms throughout.
//
//   node ops/parts-docker.mjs [--builds FOLDER]
//
// It builds two updates from the committed revision with the real commands, signed with a key made for the run. FOLDER
// keeps them for the next run of the same revision, without the key. Real are tubd, Docker, the tubs, frp, Caddy, the
// mesh and the downloads. A container stands in for GitHub (over TLS, under its own names) and for shebang services.
//
// It needs Docker on amd64 or arm64 Linux, git, npm, openssl and 7z. Everything it makes carries a name made for the
// run, listens on 127.0.0.1 only and is removed again, also after a failure or Ctrl+C. What else is on this machine
// must be as it was, or the run fails, also when somebody else changed it meanwhile.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createWriteStream } from 'node:fs';
import { cp, link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { SIGNED, UNSIGNED, newParts, stampOf } from './updates.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const { values: options } = parseArgs({ options: { builds: { type: 'string' } } });
process.env.DOCKER_CONTEXT = 'default';

const run = randomBytes(3).toString('hex');
const LAB = 'partslab' + run;
const DOMAIN = 'parts-lab.test';
const FRPS = 'fatedier/frps:v0.72.0', CADDY = 'caddy:2.10-alpine', BUSYBOX = 'busybox:1.36';
const LOOPBACK = 'com.docker.network.bridge.host_binding_ipv4';
const began = Date.now();
const dir = await mkdtemp(path.join(tmpdir(), 'parts-lab-'));

// --- running things ------------------------------------------------------------

/** Aborted by Ctrl+C and by the first failure: whatever runs then stops, and cleaning up begins. */
const halt = new AbortController();
let cleaning = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => halt.abort(Error('interrupted')));
const wait = (ms) => delay(ms, undefined, cleaning ? {} : { signal: halt.signal });
const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
const say = (text) => console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(5)}s ${text}`);
const pass = (text) => console.log(`PASS ${text}`);

function sh(cmd, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, maxBuffer: 64 << 20, ...(cleaning ? {} : { signal: halt.signal }) }, (err, out, errors) =>
      err ? reject(Error(`${cmd} ${args.slice(0, 3).join(' ')}: ${(errors || out || err.message).trim().slice(-2000)}`)) : resolve(out.trim()));
  });
}
const docker = (...args) => sh('docker', args);
/** The id an image has here, or undefined without one of that name. */
const imageId = (ref) => docker('image', 'inspect', '--format', '{{.Id}}', ref).catch((err) => {
  if (!/no such image/i.test(err.message)) throw err;
});

async function until(what, seconds, fn, every = 250) {
  const end = Date.now() + seconds * 1000;
  for (let last; ; await wait(every)) {
    try {
      const got = await fn();
      if (got) return got;
    } catch (err) {
      halt.signal.throwIfAborted();
      last = err;
    }
    if (Date.now() > end) throw Error(`not within ${seconds} s: ${what}${last ? `: ${last.message}` : ''}`);
  }
}

// --- this machine --------------------------------------------------------------

/** All containers by id, images by tag, image ids, networks and volumes. */
async function machine() {
  const containers = new Map();
  for (let left = 5; ; left--) {
    const ids = lines(await docker('ps', '-aq', '--no-trunc'));
    const out = ids.length ? await docker('inspect', '--format', '{{.Id}} {{.Name}} {{.State.StartedAt}} {{.State.Status}} {{.Config.Image}}', ...ids).catch((err) => {
      // One was removed after it was listed.
      if (!left || !/no such/i.test(err.message)) throw err;
    }) : '';
    if (out === undefined) continue;
    for (const [id, name, startedAt, status, image] of lines(out).map((l) => l.split(' '))) containers.set(id, { name: name.slice(1), startedAt, status, image });
    break;
  }
  const tags = new Map(), images = new Set();
  for (const line of lines(await docker('images', '-a', '--no-trunc', '--format', '{{.ID}} {{.Repository}}:{{.Tag}}'))) {
    const [id, tag] = line.split(' ');
    images.add(id);
    if (!tag.includes('<none>')) tags.set(tag, id);
  }
  return {
    containers, tags, images,
    networks: new Set(lines(await docker('network', 'ls', '--format', '{{.Name}}'))),
    volumes: new Set(lines(await docker('volume', 'ls', '-q'))),
  };
}

/** What the lab made, to be removed by these names and ids alone. */
const made = { names: [LAB], tags: new Set(), images: new Set(), containers: new Set() };
/** Base images by the id their tag had. Builds pull newer ones. */
const bases = new Map();
/** Every name of the lab's starts with one of `names`, which nothing had before. */
const isMine = (name) => made.names.some((n) => name === n || name.startsWith(n));
/** Docker names the containers of builds. They run images whose tags were made for this run. */
const isOurs = (id, { name, image }) => isMine(name) || made.containers.has(id.slice(0, 12)) || (/^(tubs-update-build|shebang-tubs)\//.test(image) && made.tags.has(image) && !before.tags.has(image));

function claim(name) {
  for (const set of [[...before.containers.values()].map((c) => c.name), before.networks, before.volumes, before.tags.keys()]) {
    for (const have of set) if (have.startsWith(name)) throw Error(`${have} is on this machine already`);
  }
  made.names.push(name);
  return name;
}

/** Has an image of someone else's here. One that wasn't is removed again. */
async function need(ref) {
  if (await imageId(ref)) return;
  made.tags.add(ref);
  await docker('pull', '-q', ref);
}

async function basesBack() {
  for (const [ref, id] of bases) {
    const now = await imageId(ref);
    if (now === id) continue;
    if (now) made.images.add(now);
    if (id) await docker('tag', id, ref);
    else made.tags.add(ref);
  }
}

const number = (ip) => ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
/** The first part of a 10.x.0.0/16 that no Docker network and no route here touches. */
async function freeRange() {
  const taken = lines(await docker('network', 'inspect', '--format', '{{range .IPAM.Config}}{{.Subnet}} {{end}}', ...lines(await docker('network', 'ls', '-q'))))
    .flatMap((l) => l.split(' ')).filter((s) => /^[\d.]+\/\d+$/.test(s)).map((s) => s.split('/')).map(([ip, bits]) => [number(ip), 2 ** (32 - bits)]);
  for (const line of lines(await readFile('/proc/net/route', 'utf8')).slice(1)) {
    const [, to, , , , , , mask] = line.split(/\s+/), value = (hex) => Buffer.from(hex, 'hex').readUInt32LE();
    if (value(mask)) taken.push([value(to), 2 ** 32 - value(mask)]);
  }
  const from = 200 + randomBytes(1)[0] % 50;
  for (let i = 0; i < 50; i++) {
    const at = `10.${200 + (from + i) % 50}`, start = number(at + '.0.0');
    if (!taken.some(([base, size]) => base < start + 65536 && start < base + size)) return at;
  }
  throw Error('no free range of addresses');
}

/** The first of `count` ports in a row that nothing uses. */
async function freePorts(count) {
  const tcp = (port) => new Promise((r) => {
    const s = net.createServer().once('error', () => r(false)).listen(port, '0.0.0.0', () => s.close(() => r(true)));
  });
  const udp = (port) => new Promise((r) => {
    const s = createSocket('udp4').once('error', () => r(false)).bind(port, '0.0.0.0', () => s.close(() => r(true)));
  });
  for (let i = 0; i < 30; i++) {
    const first = 24000 + randomBytes(2).readUInt16LE() % 3800;
    if ((await Promise.all(Array.from({ length: count }, async (_, n) => await tcp(first + n) && udp(first + n)))).every(Boolean)) return first;
  }
  throw Error('no free ports');
}

// --- the two updates -----------------------------------------------------------

/** What the second update changes: a line in each part whose restart affects tubs, and another Caddy. */
const CHANGES = [
  ['mesh/src/gateway-agent.ts', /$/, "\nconsole.log('the second update of the parts lab');\n"],
  ['mesh/src/hub-agent.ts', /$/, "\nconsole.log('the second update of the parts lab');\n"],
  ['tubd/src/sites.ts', 'ENTRYPOINT ["/opt/sites/workerd"]\n', 'ENV PARTS_LAB=2\nENTRYPOINT ["/opt/sites/workerd"]\n'],
  ['tubd/src/proxies.ts', `CADDY_IMAGE = '${CADDY}'`, "CADDY_IMAGE = 'CADDY_TAG'"],
];

async function change(tree, file, from, to) {
  const text = await readFile(path.join(tree, file), 'utf8'), next = text.replace(from, () => to);
  assert.notEqual(next, text, `${file} is not what the lab changes`);
  await writeFile(path.join(tree, file), next);
}

const git = (tree, ...args) => sh('git', ['-C', tree, '-c', 'user.name=parts lab', '-c', 'user.email=lab@localhost', ...args]);

/** A command of ops/ in one of the lab's copies. What it leaves in Docker is noted from what it prints. */
async function ops(tree, name, ...args) {
  const log = path.join(dir, `${path.basename(tree)}-${name}.log`);
  const had = new Set(lines(await docker('images', '-aq', '--no-trunc')));
  const tmp = await mkdtemp(path.join(dir, 'tmp-'));
  try {
    const out = createWriteStream(log);
    const code = await new Promise((resolve, reject) => {
      halt.signal.throwIfAborted();
      // A group of its own, so that what it started stops with it.
      const child = spawn('node', [path.join(tree, 'ops', name + '.mjs'), ...args], { env: { ...process.env, TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      const stop = () => process.kill(-child.pid, 'SIGKILL');
      halt.signal.addEventListener('abort', stop);
      for (const stream of [child.stdout, child.stderr]) stream.pipe(out, { end: false });
      child.on('error', reject).on('close', (code) => {
        halt.signal.removeEventListener('abort', stop);
        resolve(code);
      });
    });
    halt.signal.throwIfAborted();
    if (code) throw Error(`${name} failed:\n${(await readFile(log, 'utf8')).slice(-3000)}`);
  } finally {
    const was = cleaning;
    cleaning = true; // also after an abort
    try {
      // Docker may still be ending a build that was cut short.
      if (halt.signal.aborted) await wait(3000);
      const text = await readFile(log, 'utf8').catch(() => '');
      const said = new Set([...text.matchAll(/(?:---> |Successfully built )([0-9a-f]{12})\b/g)].map((m) => m[1]));
      const fresh = lines(await docker('images', '-aq', '--no-trunc')).filter((id) => !had.has(id));
      const layers = new Set(fresh.filter((id) => said.has(id.slice(7, 19))));
      for (const id of layers) made.images.add(id);
      if (halt.signal.aborted) {
        // The steps it still did after its output was cut off are built on the ones it printed. On a base image others build too.
        for (const ref of bases.keys()) layers.delete(await imageId(ref));
        const parents = new Map();
        for (const id of fresh) parents.set(id, await docker('image', 'inspect', '--format', '{{.Parent}}', id).catch(() => ''));
        for (let size = -1; size !== layers.size; ) {
          size = layers.size;
          for (const [id, parent] of parents) if (layers.has(parent)) layers.add(id);
        }
        for (const id of layers) made.images.add(id);
      }
      for (const [, id] of text.matchAll(/Running in ([0-9a-f]{12})\b/g)) made.containers.add(id);
      // The classic builder and BuildKit say it differently.
      for (const [, tag] of text.matchAll(/(?:Successfully tagged |naming to docker\.io\/)(tubs-update-build\/[\w.-]+:[\w.-]+)/g)) made.tags.add(tag);
      await basesBack();
      await rm(tmp, { recursive: true, force: true });
    } finally {
      cleaning = was;
    }
  }
}

/** Joining takes a run of each architecture. This machine has one, so its files stand in for the other's. */
async function otherArch(from, to) {
  const list = JSON.parse(await readFile(path.join(from, UNSIGNED), 'utf8'));
  const other = { amd64: 'arm64', arm64: 'amd64' };
  const own = newParts(list).flatMap((p) => list.parts[p].artifacts).find((a) => a.arch).arch;
  const renamed = (name) => name.replace(`-${own}.tar.gz`, `-${other[own]}.tar.gz`);
  await mkdir(to);
  for (const name of await readdir(from)) await link(path.join(from, name), path.join(to, renamed(name)));
  for (const a of new Set(newParts(list).flatMap((p) => list.parts[p].artifacts))) if (a.arch) [a.arch, a.url] = [other[own], renamed(a.url)];
  await rm(path.join(to, UNSIGNED));
  await writeFile(path.join(to, UNSIGNED), JSON.stringify(list));
}

/** Both updates in `folder`, each in a folder named after its version. The second may still be under way: `next`. */
async function updates(folder) {
  const revision = await git(REPO, 'rev-parse', 'HEAD');
  const recipe = createHash('sha256').update(JSON.stringify([revision, CHANGES.map(String)])).digest('hex');
  await mkdir(folder, { recursive: true });
  const kept = await readFile(path.join(folder, 'made.json'), 'utf8').then(JSON.parse, () => undefined);
  if (kept) {
    if (kept.recipe !== recipe) throw Error(`${folder} has the updates of another revision: empty it, or name another folder`);
    say(`Using ${kept.first} and ${kept.second} from an earlier run`);
    return { ...kept, next: Promise.resolve() };
  }
  if ((await readdir(folder)).length) throw Error(`${folder} is not empty`);
  if (await git(REPO, 'status', '--porcelain', '--', 'tubd', 'mesh', 'ops', ':!ops/parts-docker.mjs')) throw Error('the lab builds what is committed, and the checkout has changes that are not');

  const base = JSON.parse(await readFile(path.join(REPO, 'tubd/package.json'), 'utf8')).version;
  const trees = [path.join(dir, 'tree1'), path.join(dir, 'tree2')], keyFile = path.join(dir, 'nightly.key');
  const caddy = `${CADDY.split(':')[0]}:parts-lab-${run}`;
  await sh('git', ['clone', '-q', '--no-hardlinks', REPO, trees[0]]);
  await git(trees[0], 'checkout', '-q', revision);
  const publicKey = await sh('node', [path.join(trees[0], 'ops/make-key.mjs'), 'nightly', keyFile]);
  await change(trees[0], 'tubd/src/parts/keys.ts', "nightly: ''", `nightly: ${JSON.stringify(publicKey + '\n')}`);
  await git(trees[0], 'commit', '-qam', 'the key of the parts lab');
  await sh('git', ['clone', '-q', '--no-hardlinks', trees[0], trees[1]]);
  for (const [file, from, to] of CHANGES) await change(trees[1], file, from, to.replace('CADDY_TAG', caddy));
  await git(trees[1], 'commit', '-qam', 'the second update of the parts lab');

  const versions = [60_000, 0].map((ago) => `${base}-nightly.${stampOf(Date.now() - ago)}`);
  for (const version of versions) for (const name of ['tubd', 'sites', 'gateway', 'mesh-hub']) made.tags.add(`shebang-tubs/${name}:${version}`);
  async function build(i, ...more) {
    const at = (name) => path.join(dir, `${name}${i}`), since = Date.now();
    await ops(trees[i], 'build-update', 'nightly', base, at('run'), '--stamp', versions[i].split('.').at(-1), ...more);
    await otherArch(at('run'), at('other'));
    await ops(trees[i], 'join-update', at('joined'), at('run'), at('other'));
    await ops(trees[i], 'sign-update', at('joined'), keyFile);
    await cp(at('joined'), path.join(folder, versions[i]), { recursive: true });
    for (const name of ['run', 'other', 'joined']) await rm(at(name), { recursive: true });
    say(`Built and signed ${versions[i]} in ${Math.round((Date.now() - since) / 1000)} s`);
  }
  say(`Building ${versions[0]}`);
  await build(0);
  const next = build(1, '--previous', path.join(folder, versions[0], SIGNED)).then(async () => {
    await rm(keyFile);
    await writeFile(path.join(folder, 'made.json'), JSON.stringify({ recipe, first: versions[0], second: versions[1], caddy }));
  });
  next.catch((err) => halt.abort(err));
  jobs.push(next);
  return { first: versions[0], second: versions[1], caddy, next };
}

// --- GitHub and shebang services -----------------------------------------------

const SERVER = String.raw`
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { pipeline } from 'node:stream/promises';
const { FEED, DOMAIN, FRPS } = process.env;
const state = { fault: '', asked: [], stalled: false, unknown: [] };
let go = () => {}, routes = [];

async function github(req, res) {
  const url = new URL(req.url, 'https://' + req.headers.host);
  state.asked.push(url.href);
  const [, tag, name] = /^\/New-Kringster\/shebang-tubs\/releases\/download\/([\w.-]+)\/([\w.-]+)$/.exec(url.pathname) ?? [];
  const file = '/builds/' + (tag === 'nightly' ? FEED : tag?.replace(/^v/, '')) + '/' + name;
  if (!tag || !existsSync(file)) return res.writeHead(404).end();
  // As GitHub does.
  if (url.host === 'github.com') return res.writeHead(302, { location: 'https://release-assets.githubusercontent.com' + url.pathname }).end();
  if (name === 'tubs.signed.json') {
    const list = JSON.parse(readFileSync(file, 'utf8'));
    // The same list to anyone who only parses it.
    if (state.fault === 'signature') list.body += ' ';
    return res.end(JSON.stringify(list));
  }
  const { size } = statSync(file), half = size >> 1;
  res.setHeader('content-length', size);
  await pipeline(createReadStream(file, { end: half - 1 }), res, { end: false });
  if (state.fault === 'stall') {
    state.stalled = true;
    await new Promise((r) => (go = r));
    state.stalled = false;
  }
  if (state.fault !== 'hash') return pipeline(createReadStream(file, { start: half }), res);
  const rest = readFileSync(file).subarray(half);
  rest[rest.length >> 1] ^= 1;
  res.end(rest);
}

const frpc = (name) => ['serverAddr = "' + FRPS + '"', 'serverPort = 7000', 'user = "' + name + '"', 'loginFailExit = false',
  ...routes.flatMap((r) => {
    const { hostname, port } = new URL(r.service);
    return ['', '[[proxies]]', 'name = "web:' + r.hostname + '"', 'type = "http"', 'customDomains = ["' + r.hostname + '"]', 'localIP = "' + hostname + '"', 'localPort = ' + port];
  })].join('\n') + '\n';

async function services(req, res) {
  let body = '';
  for await (const chunk of req) body += chunk;
  const say = (value) => res.setHeader('content-type', 'application/json').end(JSON.stringify(value));
  const url = new URL(req.url, 'http://services'), what = req.method + ' ' + url.pathname, account = { email: 'lab@example.com', tier: 'approved', access: 'beta' };
  if (what === 'POST /v1/connect/token') return say({ key: 'lab', account });
  if (what === 'GET /v1/account') return say(account);
  if (what === 'PUT /v1/tubs/services') return say({});
  let [, name, rest = ''] = /^\/v1\/relay\/(?:names\/)?([\w-]+)(\/.*)?$/.exec(url.pathname) ?? [];
  if (name && url.pathname.startsWith('/v1/relay/names/')) return say({ name, hostname: name + '.' + DOMAIN, available: true });
  if (name && rest === '/ports') return say({ ports: [] });
  if (name && rest.startsWith('/hostnames/')) return say({ hostname: rest.slice(11), available: true });
  if (name && rest === '/routes') { routes = JSON.parse(body).routes; return say({}); }
  if (name && rest === '/frpc.toml') return res.end(frpc(name));
  if (name && !rest) return say(req.method === 'PUT' ? { name, domain: DOMAIN, hostname: name + '.' + DOMAIN, frp: { serverAddr: FRPS, serverPort: 7000, user: name, token: 'lab' } } : { status: 'healthy', connections: 1 });
  state.unknown.push(what);
  res.writeHead(404).end('{}');
}

const secure = https.createServer({ key: readFileSync('/lab/tls.key'), cert: readFileSync('/lab/tls.pem') }, (req, res) => void github(req, res).catch(() => res.destroy()));
secure.listen(443);
http.createServer((req, res) => void services(req, res).catch(() => res.writeHead(500).end())).listen(80);
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://control');
  if (url.pathname === '/fault') {
    state.fault = url.searchParams.get('is');
    state.asked = [];
    if (state.fault === 'down') { secure.close(); secure.closeAllConnections(); } else if (!secure.listening) secure.listen(443);
  }
  if (url.pathname === '/go') go();
  res.end(JSON.stringify(state));
}).listen(9000);
`;

// --- asking every tub, all the time --------------------------------------------

class Probes {
  /** By name: how to ask, how often it was, and what failed. */
  all = new Map();
  /** When which of them may fail. */
  windows = [];
  doing = '';

  constructor() {
    this.timer = setInterval(() => { for (const p of this.all.values()) void this.ask(p); }, 100);
  }

  add(name, { port, path: at = '/', host, body }) {
    this.all.set(name, { name, options: { host: '127.0.0.1', port, path: at, agent: false, headers: { ...(host ? { host } : {}), connection: 'close' } }, body, ok: 0, streak: 0, last: Date.now(), gap: 0, slowest: { ms: 0 }, failures: [] });
  }

  async ask(p) {
    const from = Date.now(), doing = this.doing;
    p.gap = Math.max(p.gap, from - p.last);
    p.last = from;
    const failed = await new Promise((resolve) => {
      const req = http.get({ ...p.options, signal: AbortSignal.timeout(2000) }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d)).on('error', (err) => resolve(err.message)).on('end', () =>
          resolve(res.statusCode === 200 && text.trim() === p.body ? undefined : `${res.statusCode} ${JSON.stringify(text.slice(0, 80))}`));
      });
      req.on('error', (err) => resolve(err.name === 'AbortError' || err.name === 'TimeoutError' ? 'no answer in 2 s' : err.code || err.message));
    });
    const to = Date.now();
    if (failed) p.failures.push({ from, to, failed, doing });
    else {
      p.ok++;
      const may = this.windows.some((w) => w.names.includes(p.name) && to >= w.from && from <= w.to);
      if (!may && to - from > p.slowest.ms) p.slowest = { ms: to - from, doing };
    }
    p.streak = failed ? 0 : p.streak + 1;
  }

  answer(names, seconds) {
    const at = names.map((n) => this.all.get(n));
    for (const p of at) p.streak = 0;
    return until(`${names.join(', ')} all answer`, seconds, () => at.every((p) => p.streak >= 10));
  }

  /** While `fn` runs, and until they answer again, these may fail. Returns how long that took. */
  async may(names, fn, seconds = 120) {
    const window = { names, from: Date.now(), to: Infinity };
    for (const name of names) assert.ok(this.all.has(name), name);
    this.windows.push(window);
    await fn();
    await this.answer(names, Math.max(1, seconds - Math.round((Date.now() - window.from) / 1000)));
    window.to = Date.now();
    return Math.round((window.to - window.from) / 1000);
  }

  /** Throws for each request that failed when it may not. */
  check() {
    const bad = [];
    assert.ok(this.all.size, 'nothing is asked');
    for (const p of this.all.values()) {
      assert.ok(p.gap < 1000, `${p.name} was not asked for ${p.gap} ms, so the lab can't tell whether it answered`);
      for (const f of p.failures) {
        if (!this.windows.some((w) => w.names.includes(p.name) && f.from <= w.to && f.to >= w.from)) bad.push(`${new Date(f.from).toISOString()} ${p.name}: ${f.failed} (${f.to - f.from} ms), during: ${f.doing}`);
      }
    }
    if (bad.length) throw Error(`${bad.length} requests failed that may not:\n  ${bad.slice(0, 40).join('\n  ')}`);
  }

  /** `fn` with every request answered. */
  async steady(doing, fn) {
    this.step(doing);
    const out = await fn();
    await wait(2500); // whatever is on its way
    this.check();
    return out;
  }

  step(doing) {
    this.doing = doing;
    say(doing);
  }

  stop() {
    clearInterval(this.timer);
  }
}

// --- an instance ---------------------------------------------------------------

/** Runs in the core that is there, as the updater of stage 2 will: fetches a list and its parts, and has them used. */
const UPDATER = `
import { run } from './src/run.ts';
import { download } from './src/parts/download.mjs';
import { NEEDED, PartStore } from './src/parts/install.ts';
import { KEYS, RELEASES } from './src/parts/keys.ts';
import { openList } from './src/parts/list.ts';
try {
  const list = openList(await (await download(RELEASES + 'download/v' + process.argv[1] + '/tubs.signed.json')).text(), 'nightly', KEYS);
  const store = new PartStore(process.env.TUBD_DIR + '/.tubd', { docker: (args) => run('docker', args) });
  for (const part of Object.keys(NEEDED)) await store.fetchPart(part, list.parts[part]);
  await store.adopt(list);
} catch (err) {
  console.error('updater: ' + err.message);
  process.exit(1);
}`;

/** A tub that answers with its name, and under /cgi-bin/peer?HOST with what that host answers. */
const tubOf = (name) => ({
  services: { app: {
    image: BUSYBOX, init: true, stop_grace_period: '1s', ports: ['${APP_PORT:-8080}:8080'],
    command: ['sh', '-c', `mkdir -p /www/cgi-bin && echo ${name} >/www/index.html &&
printf '#!/bin/sh\\nprintf "Content-Type: text/plain\\\\r\\\\n\\\\r\\\\n"\\nexec wget -qO- -T 2 "http://$$QUERY_STRING:8080/"\\n' >/www/cgi-bin/peer &&
chmod +x /www/cgi-bin/peer && exec httpd -f -p 8080 -h /www`],
  } },
  networks: { default: { driver_opts: { [LOOPBACK]: '127.0.0.1' } } },
});

class Instance {
  constructor(name, { range, third, ports, services, megabytes }) {
    this.name = name;
    this.id = randomBytes(3).toString('hex');
    this.project = `${LAB}-${name}`;
    this.prefix = `${LAB}${name}-`;
    this.at = (host) => `${range}.${third}.${host}`;
    this.net = `${this.at(0)}/24`;
    // Two more /24s for tubd's own networks, and a /18 for tubs.
    [this.edgeNet, this.headNet] = [`${range}.${third + 1}.0/24`, `${range}.${third + 2}.0/24`];
    this.tubNets = `${range}.${third === 0 ? 64 : 128}.0/18`;
    Object.assign(this, { ports, services, megabytes, probes: new Probes() });
  }

  get core() { return `${this.project}-tubd-1`; }

  /** Its data folder, on a small disk of its own, its networks, and the stand-in, which also keeps that disk mounted. */
  async create(first) {
    claim(`tubd-${this.id}-`);
    const volume = `${this.project}-data`;
    await docker('volume', 'create', '--driver', 'local', '--opt', 'type=tmpfs', '--opt', 'device=tmpfs', '--opt', `o=size=${this.megabytes}m,mode=755`, volume);
    this.dir = await docker('volume', 'inspect', '--format', '{{.Mountpoint}}', volume);
    this.gateway = claim(`tubd-${createHash('sha256').update(`${this.dir}/.tubd/mesh`).digest('hex').slice(0, 12)}-gateway`);
    const network = (name, subnet, ...labels) => docker('network', 'create', '--subnet', subnet, '-o', `${LOOPBACK}=127.0.0.1`, ...labels, name);
    await network(this.project, this.net);
    // As tubd makes them, but what is published on them stays on loopback.
    await network(`tubd-${this.id}-edge`, this.edgeNet, '--label', `tubd.instance=${this.id}`);
    await network(`tubd-${this.id}-head`, this.headNet, '--label', `tubd.mesh-head=${this.id}`);
    this.files = `${this.project}-files`;
    await docker('run', '-d', '--name', this.files, '--network', this.project, '--ip', this.at(2), '-p', '127.0.0.1::9000',
      '-e', `FEED=${first}`, '-e', `DOMAIN=${DOMAIN}`, '-e', `FRPS=${this.project}-frps`,
      '-v', `${dir}/lab:/lab:ro`, '-v', `${builds}:/builds:ro`, '-v', `${volume}:${this.dir}`, '--entrypoint', 'node', `shebang-tubs/tubd:${first}`, '/lab/server.mjs');
    this.image = `shebang-tubs/tubd:${first}`;
    // An owner from the start, which TUBD_DESKTOP asks for, and the id the networks are named after.
    await this.once(`
      import { mkdir, writeFile } from 'node:fs/promises';
      import { Auth } from './src/auth.ts';
      const dir = process.env.TUBD_DIR + '/.tubd';
      await mkdir(dir, { recursive: true });
      await writeFile(dir + '/instance-id', '${this.id}');
      const auth = new Auth(dir);
      await auth.init();
      await auth.setup('lab', '${this.password = randomBytes(12).toString('hex')}');`);
  }

  once(code) {
    return docker('run', '--rm', '-e', `TUBD_DIR=${this.dir}`, '-v', `${this.project}-data:${this.dir}`, '--entrypoint', 'node', this.image, '--input-type=module', '-e', code);
  }

  /** Has the core of this version run, in place of the one that did. */
  async up(version) {
    const file = path.join(dir, `${this.name}.json`);
    await writeFile(file, JSON.stringify({
      services: { tubd: {
        image: this.image = `shebang-tubs/tubd:${version}`, stop_grace_period: '1s',
        environment: {
          TUBD_DIR: this.dir, TUBD_PROJECT_PREFIX: this.prefix, TUBD_PORT_RANGE: `${this.ports}-${this.ports + 19}`, TUBD_SUBNETS: this.tubNets,
          TUBD_SERVICES_URL: this.services ? `http://${this.at(2)}` : 'off', TUBD_DASHBOARD_LABEL: LAB, TUBD_LIMITS: 'off', TUBD_DISKS: 'off', TUBD_TELEMETRY: 'off',
          TUBD_GITHUB_CLIENT_ID: 'off', TUBD_MOBILE_CLIENT_ID: 'off', TUBD_CLOUDFLARE_CLIENT_ID: 'off', TUBD_REMOTE_DASHBOARD: '0',
          // Shared sites on ports of loopback, not on the host's network.
          TUBD_DESKTOP: '1', TUBD_SITE_LOOPBACK: '1', NODE_EXTRA_CA_CERTS: '/tls.pem',
        },
        volumes: ['/var/run/docker.sock:/var/run/docker.sock', { type: 'bind', source: this.dir, target: this.dir, bind: { propagation: 'rslave' } }, `${dir}/lab/tls.pem:/tls.pem:ro`],
        extra_hosts: [`github.com:${this.at(2)}`, `release-assets.githubusercontent.com:${this.at(2)}`],
        ports: [`127.0.0.1:${this.ports + 20}:7070`], networks: ['lab'],
      } },
      networks: { lab: { external: true, name: this.project } },
    }));
    await docker('compose', '-p', this.project, '-f', file, 'up', '-d', '--pull', 'never', '--no-build');
    await this.healthy();
  }

  async healthy() {
    await until(`${this.core} answers`, 60, async () => (await fetch(`http://127.0.0.1:${this.ports + 20}/health`)).ok);
    if (!this.cookie) {
      const res = await this.ask('POST', '/v1/session', { username: 'lab', password: this.password });
      this.cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    }
  }

  ask(method, at, body) {
    const raw = Buffer.isBuffer(body);
    return fetch(`http://localhost:${this.ports + 20}${at}`, {
      method, redirect: 'manual', signal: AbortSignal.any([halt.signal, AbortSignal.timeout(180_000)]),
      headers: { 'x-tubd-csrf': '1', ...(this.cookie ? { cookie: this.cookie } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: raw ? body : JSON.stringify(body) } : {}),
    });
  }

  async api(method, at, body, status = 200) {
    const res = await this.ask(method, at, body), text = await res.text();
    assert.equal(res.status, status, `${method} ${at}: ${res.status} ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : undefined;
  }

  async control(what = '') {
    const at = (await docker('port', this.files, '9000')).split('\n')[0];
    return (await fetch(`http://${at}/${what}`)).json();
  }

  exec(...args) {
    return docker('exec', this.files, ...args);
  }

  async zip(name, files) {
    const from = await mkdtemp(path.join(dir, 'tub-'));
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(from, file)), { recursive: true });
      await writeFile(path.join(from, file), text);
    }
    await sh('7z', ['a', '-tzip', '-bso0', '-bsp0', `${from}.zip`, '.'], { cwd: from });
    return readFile(`${from}.zip`);
  }

  async deploy(name, files = { 'compose.yaml': JSON.stringify(tubOf(name)), 'tub.yaml': `name: ${name}\npublic:\n  service: app\n  port: 8080\n` }) {
    await this.api('PUT', `/v1/tubs/${name}?wait=true`, await this.zip(name, files));
    this.probes.add(name, { port: (await this.api('GET', `/v1/tubs/${name}`)).port, body: name });
    await this.probes.answer([name], 60);
  }

  site(name) {
    return this.deploy(name, { 'wrangler.json': JSON.stringify({ name, compatibility_date: '2026-11-01', assets: { directory: './public' } }), 'public/index.html': name });
  }

  /** This instance as its own mesh head. */
  async head() {
    await this.api('PUT', '/v1/mesh/head', { kind: 'own', host: '127.0.0.1', port: this.ports + 21, publicUrl: `http://127.0.0.1:${this.ports + 20}`, enable: true });
    await until('the mesh head is ready', 60, async () => (await this.api('GET', '/v1/mesh/head')).own.ready);
  }

  /** Puts it on the mesh, if it isn't yet: with the mesh on, tubs join by themselves. */
  async mesh(name) {
    await until(`${name} is on the mesh`, 120, async () => {
      const now = await this.api('GET', `/v1/tubs/${name}/mesh`);
      if (now.on && now.online) return true;
      if (!now.on) await this.api('PUT', `/v1/tubs/${name}/mesh`, { on: true });
    });
  }

  /** What runs for it but the core and what is the lab's own, by name. */
  async running() {
    const out = new Map();
    for (const [id, c] of (await machine()).containers) {
      if (isMine(c.name) && !c.name.startsWith(this.project) && (c.name.startsWith(this.prefix) || c.name.startsWith(`tubd-${this.id}-`) || c.name === this.gateway)) out.set(c.name, `${id} ${c.startedAt}`);
    }
    return out;
  }

  /** The names of this tub's containers. */
  of(tub, all) {
    return [...all.keys()].filter((n) => n.startsWith(`${this.prefix}${tub}-`));
  }

  async runs(container) {
    return docker('inspect', '--format', '{{.Config.Image}}', container);
  }

  updater(version) {
    return docker('exec', this.core, 'node', '--input-type=module', '-e', UPDATER, version);
  }

  async installed() {
    return JSON.parse(await this.exec('cat', `${this.dir}/.tubd/parts/installed.json`)).version;
  }

  async started() {
    return docker('inspect', '--format', '{{.Id}} {{.State.StartedAt}}', this.core);
  }

  logs(since) {
    return sh('sh', ['-c', 'docker logs --since "$2" "$1" 2>&1', 'sh', this.core, since]);
  }

  /** Until exactly this waits. */
  async waits(expected) {
    let got;
    await until('the right restarts wait', 60, async () => {
      ({ waiting: got } = await this.api('GET', '/v1/updates?waiting=true'));
      try {
        assert.deepEqual(got, expected);
        return true;
      } catch {}
    }).catch((err) => { throw Error(`${err.message}: got ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`); });
  }

  finished() {
    return until('the restarts are finished', 120, async () => {
      const { restarts } = await this.api('GET', '/v1/updates');
      if (restarts.failed) throw Error(JSON.stringify(restarts.failed));
      return !restarts.running;
    });
  }
}

const differ = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((n) => a.get(n) !== b.get(n)).sort();

// --- the checks ----------------------------------------------------------------

const PEERS = ['mesh-a to mesh-b', 'mesh-b to mesh-a'];
const imagesOf = (version) => ['sites', 'gateway', 'mesh-hub'].map((name) => `shebang-tubs/${name}:${version}`);

/** The first core on an empty folder: it brings its parts itself. */
async function install(it, version) {
  const { probes } = it;
  probes.step(`${it.name}: starting ${version} on an empty folder`);
  await it.up(version);
  await until('the parts are installed', 120, async () => (await it.installed()) === version);
  assert.equal(await docker('exec', it.core, 'sh', '-c', 'ls -d /opt/sites /opt/mesh/dist 2>/dev/null || true'), '', 'this core has parts inside');
  const { asked } = await it.control();
  assert.ok(asked.includes(`https://github.com/New-Kringster/shebang-tubs/releases/download/v${version}/${SIGNED}`), 'it did not ask for the list of its version');
  assert.ok(asked.some((url) => url.includes('/gateway-clients.')), 'it did not download the mesh clients');
}

/** Two tubs on the mesh of this instance, which also fetch each other's page over it. */
async function meshTubs(it) {
  await it.head();
  for (const name of ['mesh-a', 'mesh-b']) await it.deploy(name);
  for (const name of ['mesh-a', 'mesh-b']) await it.mesh(name);
  const { nodes } = await it.api('GET', '/v1/mesh');
  for (const [from, to] of [['mesh-a', 'mesh-b'], ['mesh-b', 'mesh-a']]) {
    const { dnsName } = nodes.find((n) => n.name.startsWith(to));
    it.probes.add(`${from} to ${to}`, { port: (await it.api('GET', `/v1/tubs/${from}`)).port, path: `/cgi-bin/peer?${dnsName}`, body: to });
  }
  await it.probes.answer(PEERS, 60);
}

/** Nothing of the lab's can be reached from another machine. */
async function loopbackOnly() {
  for (const { name } of (await machine()).containers.values()) {
    if (!isMine(name)) continue;
    const [mode, ports] = (await docker('inspect', '--format', '{{.HostConfig.NetworkMode}} {{json .NetworkSettings.Ports}}', name)).split(/ (.*)/s);
    assert.notEqual(mode, 'host', name);
    for (const { HostIp } of Object.values(JSON.parse(ports) ?? {}).flat().filter(Boolean)) assert.equal(HostIp, '127.0.0.1', name);
  }
}

/** One instance through both updates, and back. */
async function main(it, { first, second, next }) {
  const { probes } = it;
  for (const image of imagesOf(first)) assert.equal(await imageId(image), undefined, `${image} was here before the core fetched it`);
  await install(it, first);
  for (const image of imagesOf(first)) assert.ok(await imageId(image), image);

  probes.step('deploying the tubs');
  await it.api('PUT', '/v1/services/consent', { agreed: true, terms: '2026-12-25' });
  const connect = await it.ask('POST', '/v1/services/connect', { origin: `http://localhost:${it.ports + 20}` });
  const state = new URL((await connect.json()).url).searchParams.get('state');
  it.cookie += '; ' + connect.headers.getSetCookie()[0].split(';')[0];
  assert.ok((await it.ask('GET', `/v1/services/callback?code=lab&state=${state}`)).status < 400);
  await it.api('POST', '/v1/onboarding', {});
  await docker('run', '-d', '--name', `${it.project}-frps`, '--network', `tubd-${it.id}-edge`, '-p', '127.0.0.1::8080', '-v', `${dir}/lab/frps.toml:/etc/frp/frps.toml:ro`, FRPS, '-c', '/etc/frp/frps.toml');
  // tubd connects tubs.dev only beside a domain that is there already.
  await it.api('POST', '/v1/proxies', { domain: 'other-lab.test', kind: 'caddy', manual: true });
  await it.api('PUT', '/v1/tunnel/relay', {});
  await it.api('DELETE', '/v1/proxies/other-lab.test');
  await meshTubs(it);
  await it.deploy('plain');
  await it.deploy('fronted');
  await it.site('site');
  const visitors = Number((await docker('port', `${it.project}-frps`, '8080')).split(':').at(-1));
  for (const name of ['fronted', 'site']) {
    await it.api('PUT', `/v1/tubs/${name}/domain`, {});
    probes.add(`${name} by its address`, { port: visitors, host: `${name}-${LAB}.${DOMAIN}`, body: name });
  }
  await probes.answer([...probes.all.keys()], 60);
  await loopbackOnly();
  // Deploying is over: from here on every request counts.
  for (const p of probes.all.values()) Object.assign(p, { ok: 0, slowest: { ms: 0 }, gap: 0, failures: [] });
  pass(`the slim core installed its parts from the signed list, and all ${probes.all.size - 4} tubs answer`);

  const helpers = ['caddy', 'sites', 'sites-edge', 'hub'].map((name) => `tubd-${it.id}-${name}`).concat(it.gateway);
  let runs = await it.running();
  for (const name of [...helpers, `tubd-${it.id}-tunnel-tubsdev`]) assert.ok(runs.has(name), `${name} does not run: ${[...runs.keys()]}`);
  await probes.steady('waiting for the second update', () => next);
  await load(second);

  // What the updater can't use.
  const parts = `${it.dir}/.tubd/parts`;
  const refused = async (message) => {
    const err = await it.updater(second).then(() => assert.fail('the updater took it'), (e) => e);
    assert.match(err.message, message);
    assert.equal(await it.installed(), first);
    for (const image of imagesOf(second)) assert.equal(await imageId(image), undefined, `${image} is here`);
    assert.equal(await it.exec('sh', '-c', `ls -d ${parts}/tmp-* 2>/dev/null || true`), '', 'a download was left behind');
  };
  const untouched = async (doing, fn) => {
    const core = await it.started();
    await probes.steady(doing, fn);
    assert.deepEqual(differ(runs, await it.running()), [], 'these were replaced or restarted');
    assert.equal(await it.started(), core, 'the core was restarted');
  };
  await it.control('fault?is=signature');
  await untouched('the updater gets a list with a bad signature', () => refused(/the signature of the list of parts is wrong/));
  await it.control('fault?is=hash');
  await untouched('the updater gets archives with a wrong hash', () => refused(/its sha256 is wrong/));
  const { bytes } = JSON.parse(JSON.parse(await readFile(path.join(builds, second, SIGNED), 'utf8')).body).parts.sites.artifacts.find((a) => a.arch === arch);
  const free = async () => Number((await it.exec('df', '-Pk', it.dir)).split('\n').at(-1).split(/\s+/)[3]) * 1024;
  /** Fills the lab's own disk up to the last `leave` bytes. */
  const fill = async (leave) => {
    // Asked for more than there is: it stops when the disk is full.
    await it.exec('sh', '-c', leave ? `head -c ${await free() - leave} /dev/zero >${it.dir}/filler` : `cat /dev/zero >${it.dir}/filler 2>/dev/null || true`);
    assert.ok(await free() <= leave, 'the disk was not filled');
  };
  await it.control('fault?is=');
  await untouched('the updater finds a disk without room', async () => {
    assert.ok(await free() > 2 * bytes, `the lab's disk is too small`);
    await fill(Math.floor(1.5 * bytes));
    await refused(/the disk has no room for sites/);
    await it.exec('rm', `${it.dir}/filler`);
  });
  await it.control('fault?is=stall');
  await untouched('the disk fills up during the download', async () => {
    const job = refused(/ENOSPC/);
    job.catch(() => {});
    await until('half the archive is here', 60, async () => (await it.control()).stalled);
    await fill(0);
    // Whatever else tubd writes has no room either.
    await wait(15_000);
    await it.api('GET', '/v1/tubs/plain');
    await it.control('go');
    await job;
    await it.exec('rm', `${it.dir}/filler`);
  });
  await it.control('fault?is=');
  pass('a bad signature, a wrong hash and a full disk left everything running');

  const all = [['addresses', 'fronted', 'site'], ['sites', 'site'], ['head', 'mesh-a', 'mesh-b'], ['gateway', 'mesh-a', 'mesh-b']];
  const waiting = (...not) => all.map(([part, ...tubs]) => ({ part, tubs: tubs.filter((t) => !not.includes(t)) }));
  const swap = async (version) => {
    await untouched(`the updater fetches ${version}`, () => it.updater(version));
    assert.equal(await it.installed(), version);
    await probes.steady(`replacing the core by ${version}`, async () => {
      await it.up(version);
      await it.waits(waiting());
      await wait(15_000);
      await it.waits(waiting());
    });
    assert.deepEqual(differ(runs, await it.running()), [], 'the new core replaced or restarted these');
  };
  /** The containers that changed since `runs` are these helpers and these tubs', and nothing else's. */
  const moved = async (names, ...tubs) => {
    const now = await it.running();
    assert.deepEqual(differ(runs, now), [...names, ...tubs.flatMap((t) => it.of(t, now))].sort());
    runs = now;
  };
  const sidecar = (tub) => it.runs(`${it.prefix}${tub}-tubd-mesh-1`);
  const [oldGateway, newGateway] = [first, second].map((v) => imagesOf(v)[1]);
  const byAddress = ['fronted by its address', 'site', 'site by its address'];

  await swap(second);
  assert.equal(await it.runs(it.gateway), oldGateway);
  pass('a core that wants other gateway, sites, head and Caddy images restarted nothing and dropped no request, and lists the right tubs');

  await probes.steady('finishing for one tub while more of them would restart', async () => {
    await it.api('POST', '/v1/updates/finish', { tubs: ['mesh-a'] }, 409);
    await it.waits(waiting());
  });
  await moved([]);
  pass('finishing is refused while it would restart a tub that was not named');

  probes.step('finishing for all but mesh-b, which is paused, and killing the core meanwhile');
  await probes.may(['mesh-a', ...PEERS, ...byAddress], async () => {
    await probes.may(['mesh-b'], async () => {
      await it.api('POST', '/v1/tubs/mesh-b/power/pause');
      await it.waits(waiting('mesh-b'));
      assert.deepEqual(await it.api('POST', '/v1/updates/finish', { tubs: ['fronted', 'mesh-a', 'site'] }), { started: true });
      await until('mesh-a is being restarted', 120, async () => (await it.api('GET', '/v1/updates')).restarts.tub === 'mesh-a', 20);
      await docker('kill', it.core);
      const { approved } = JSON.parse(await it.exec('cat', `${it.dir}/.tubd/holds.json`));
      assert.deepEqual(approved, { gateway: ['mesh-a'] }, 'it was not killed half way');
      for (const name of it.of('mesh-b', runs)) await docker('unpause', name);
    });
    probes.step('the core is down');
    await wait(5000);
    await docker('start', it.core);
    await it.healthy();
    probes.step('the core is back, and finishes');
    await it.waits([{ part: 'gateway', tubs: ['mesh-b'] }]);
    await it.finished();
  }, 180);
  await wait(2500);
  probes.check();
  await moved(helpers, 'mesh-a');
  assert.deepEqual([await it.runs(it.gateway), await sidecar('mesh-a'), await sidecar('mesh-b')], [newGateway, newGateway, oldGateway]);
  pass('a core killed while it finished went on when it was back, with the tubs that were approved and no other');

  await probes.steady('mesh-b waits on its old sidecar behind the newer gateway', () => wait(45_000));
  await moved([]);
  pass('a tub that waits on its old sidecar keeps working behind the newer gateway and head');

  probes.step('finishing for mesh-b');
  await probes.may(['mesh-b', ...PEERS], async () => {
    await it.api('POST', '/v1/updates/finish', { tubs: ['mesh-b'] });
    await it.finished();
    await it.waits([]);
  });
  await wait(2500);
  probes.check();
  await moved([], 'mesh-b');
  assert.equal(await sidecar('mesh-b'), newGateway);
  pass('finishing for the tub that was left restarted that one alone');

  // The other way round everything differs again.
  await swap(first);
  probes.step('finishing for all of them at once');
  const seconds = await probes.may(['mesh-a', 'mesh-b', ...PEERS, ...byAddress], async () => {
    await it.api('POST', '/v1/updates/finish', { tubs: ['fronted', 'mesh-a', 'mesh-b', 'site'] });
    await it.finished();
    await it.waits([]);
  });
  await wait(2500);
  probes.check();
  await moved(helpers, 'mesh-a', 'mesh-b');
  assert.deepEqual([await it.runs(it.gateway), await sidecar('mesh-a'), await sidecar('mesh-b')], [oldGateway, oldGateway, oldGateway]);
  await loopbackOnly();
  pass(`finishing restarted the tubs it listed and no others, and all answered again after ${seconds} s`);
}

/** Another instance, whose core starts without its parts. */
async function late(it, { first }) {
  const { probes } = it;
  await install(it, first);
  await meshTubs(it);
  await it.deploy('plain');
  await it.site('site');
  await probes.answer([...probes.all.keys()], 60);
  for (const p of probes.all.values()) Object.assign(p, { ok: 0, slowest: { ms: 0 }, gap: 0, failures: [] });
  const runs = await it.running();
  const waits = 'sites and the mesh wait for their parts, next attempt in five minutes: ';
  /** Starts the core again without the parts it had. */
  const without = async (fault, says, ...gone) => {
    await docker('stop', it.core);
    await it.exec('rm', '-r', `${it.dir}/.tubd/parts`);
    for (const name of gone) await docker('rm', '-f', name);
    await it.control(`fault?is=${fault}`);
    const since = new Date().toISOString();
    await docker('start', it.core);
    await it.healthy();
    await until(`the core says ${says}`, 60, async () => (await it.logs(since)).split('\n').some((l) => l.startsWith(waits) && l.includes(says)));
  };
  for (const [fault, says] of [['signature', 'the signature of the list of parts is wrong'], ['hash', 'its sha256 is wrong']]) {
    await probes.steady(`late: the core starts, and gets a ${fault} that is wrong`, async () => {
      await without(fault, says);
      await wait(5000);
    });
    assert.deepEqual(differ(runs, await it.running()), []);
  }
  pass('a core that starts without its parts, and gets a bad signature or a wrong hash, left everything running');

  const gone = [`tubd-${it.id}-sites`, `tubd-${it.id}-hub`, it.gateway];
  let core;
  probes.step('late: the core starts without parts and what ran on them, and GitHub is down');
  await probes.may(['site', ...PEERS], async () => {
    await without('down', 'fetch failed', ...gone);
    core = await it.started();
    const res = await it.ask('PUT', '/v1/tubs/another?wait=true', await it.zip('another', { 'wrangler.json': '{"name":"another","assets":{"directory":"./public"}}', 'public/index.html': 'another' }));
    assert.equal(res.status, 503, await res.text());
    assert.deepEqual(differ(runs, await it.running()), [...gone].sort());
    await it.control('fault?is=');
    probes.step('late: GitHub is back');
    await until('the parts are installed', 330, async () => (await it.installed()) === first);
  }, 480);
  await wait(2500);
  probes.check();
  assert.equal(await it.started(), core, 'the core was restarted');
  assert.deepEqual(differ(runs, await it.running()), [...gone].sort());
  await it.waits([]);
  pass('a core that started while GitHub was down said so, and its tubs came back with the parts, without a restart of the core');
}

// --- all of it -----------------------------------------------------------------

async function load(version) {
  await docker('load', '-q', '-i', path.join(builds, version, `core-${arch}.tar.gz`));
}

/** Removes what the lab made, and throws unless everything else is as it was. */
async function clean() {
  cleaning = true;
  const wrong = [], others = [];
  const attempt = (...args) => docker(...args).catch((err) => void wrong.push(err.message));
  await basesBack().catch((err) => wrong.push(err.message));
  // The cores first: they start the others again. More than once, because Docker may still be making one for a core that is gone.
  const cores = instances.map((it) => it.core);
  for (const which of [(name) => cores.includes(name), () => true, () => true]) {
    for (const [id, c] of (await machine()).containers) {
      if (!before.containers.has(id) && isOurs(id, c) && which(c.name)) await attempt('rm', '-f', '-v', id);
    }
    await wait(1000);
  }
  let now = await machine();
  for (const name of now.networks) if (!before.networks.has(name) && isMine(name)) await attempt('network', 'rm', name);
  for (const name of now.volumes) if (!before.volumes.has(name) && isMine(name)) await attempt('volume', 'rm', name);
  for (const tag of now.tags.keys()) if (!before.tags.has(tag) && (made.tags.has(tag) || isMine(tag))) await attempt('image', 'rm', tag);
  // Layers of builds: each goes once nothing is built on it. One that somebody named since is theirs.
  const ours = [...made.images].filter((id) => !before.images.has(id));
  for (let removed = true; removed; ) {
    removed = false;
    now = await machine();
    for (const id of ours) if (now.images.has(id) && ![...now.tags.values()].includes(id)) removed = await docker('image', 'rm', id).then(() => true, () => removed);
  }
  await rm(dir, { recursive: true, force: true });

  now = await machine();
  for (const [id, c] of before.containers) {
    const is = now.containers.get(id);
    if (!is) wrong.push(`the container ${c.name} is gone`);
    else if (is.startedAt !== c.startedAt || is.status !== c.status) wrong.push(`the container ${c.name} was ${c.status} since ${c.startedAt}, and is ${is.status} since ${is.startedAt}`);
  }
  for (const [tag, id] of before.tags) if (now.tags.get(tag) !== id) wrong.push(`the image ${tag} was ${id}, and is ${now.tags.get(tag)}`);
  for (const [id, c] of now.containers) if (!before.containers.has(id)) (isOurs(id, c) ? wrong : others).push(`the container ${c.name} is new`);
  for (const tag of now.tags.keys()) if (!before.tags.has(tag)) (made.tags.has(tag) || isMine(tag) ? wrong : others).push(`the image ${tag} is new`);
  for (const id of now.images) if (!before.images.has(id)) (made.images.has(id) ? wrong : others).push(`the image ${id} is new`);
  for (const id of before.images) if (!now.images.has(id)) wrong.push(`the image ${id} is gone`);
  for (const kind of ['networks', 'volumes']) {
    for (const name of before[kind]) if (!now[kind].has(name)) wrong.push(`${name} is gone from the ${kind}`);
    for (const name of now[kind]) if (!before[kind].has(name)) (isMine(name) ? wrong : others).push(`${name} is new in the ${kind}`);
  }
  if (others.length) console.log(`Not the lab's, and changed meanwhile:\n  ${others.join('\n  ')}`);
  if (wrong.length) throw Error(`not as it was:\n  ${wrong.join('\n  ')}`);
}

const before = await machine();
const builds = path.resolve(options.builds ?? path.join(dir, 'builds'));
const instances = [];
/** What runs side by side. */
const jobs = [];
let arch;
try {
  claim(LAB);
  arch = await docker('version', '--format', '{{.Server.Arch}}');
  for (const file of ['tubd/Dockerfile', 'mesh/gateway.Dockerfile', 'mesh/agent.Dockerfile', 'tubd/src/sites.ts']) {
    for (const [, ref] of (await readFile(path.join(REPO, file), 'utf8')).matchAll(/^(?:export const SITES_RECIPE = `)?FROM (\S+[:@]\S+)/gm)) bases.set(ref, await imageId(ref));
  }
  const both = await updates(builds);

  await mkdir(path.join(dir, 'lab'));
  await mkdir(path.join(dir, 'caddy'));
  await writeFile(path.join(dir, 'lab/server.mjs'), SERVER);
  await writeFile(path.join(dir, 'lab/frps.toml'), 'bindPort = 7000\nvhostHTTPPort = 8080\n');
  await sh('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=parts lab',
    '-addext', 'subjectAltName=DNS:github.com,DNS:release-assets.githubusercontent.com', '-keyout', 'tls.key', '-out', 'tls.pem'], { cwd: path.join(dir, 'lab') });
  for (const ref of [CADDY, FRPS, FRPS.replace('frps', 'frpc'), BUSYBOX, 'alpine:3']) await need(ref);
  // Another image under another tag, as a newer Caddy would be.
  made.tags.add(both.caddy);
  await writeFile(path.join(dir, 'caddy/Dockerfile'), `FROM ${CADDY}\nLABEL pro.shebang.tubs.lab=${LAB}\n`);
  for (const version of [both.first, both.second]) for (const image of [`shebang-tubs/tubd:${version}`, ...imagesOf(version)]) made.tags.add(image);
  for (const tag of made.tags) if (before.tags.has(tag)) throw Error(`${tag} is on this machine already, and may be in use`);
  await docker('build', '-q', '-t', both.caddy, path.join(dir, 'caddy'));
  await load(both.first);

  const range = await freeRange(), ports = await freePorts(50);
  instances.push(new Instance('main', { range, third: 0, ports, services: true, megabytes: 600 }), new Instance('late', { range, third: 4, ports: ports + 25, megabytes: 400 }));
  for (const it of instances) {
    jobs.push(it.create(both.first).then(() => (it.name === 'main' ? main : late)(it, both)).catch((err) => {
      halt.abort(err);
      throw err;
    }));
  }
  await Promise.all(jobs);
  for (const { name, probes } of instances) {
    for (const p of probes.all.values()) console.log(`${name}: ${p.name}: answered ${p.ok} times and failed ${p.failures.length} times, each in a restart of its own. The slowest otherwise took ${p.slowest.ms} ms: ${p.slowest.doing}`);
  }
} catch (err) {
  process.exitCode = 1;
  if (!halt.signal.aborted) halt.abort(err);
  console.error(`FAIL ${halt.signal.reason.stack}`);
  await Promise.allSettled(jobs);
  cleaning = true;
  for (const it of instances) {
    console.error(`\nThe last of ${it.core}:\n${await docker('logs', '--tail', '30', it.core).catch((e) => e.message)}`);
    console.error(`Asked of the stand-in and not known: ${JSON.stringify((await it.control().catch(() => ({}))).unknown)}`);
  }
} finally {
  for (const it of instances) it.probes.stop();
  try {
    await clean();
    pass(`everything the lab made is gone, and the rest of this machine is as it was, after ${Math.round((Date.now() - began) / 1000)} s`);
  } catch (err) {
    process.exitCode = 1;
    console.error(`FAIL ${err.message}`);
  }
}
