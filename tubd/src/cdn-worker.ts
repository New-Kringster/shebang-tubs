// A single private workerd for the instance. Only the dispatcher can load
// modules. The guest receives a Web Request and a public-only network binding.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TubError } from './errors.ts';
import { run } from './run.ts';
import { ensureSitesImage, type SitesFrom } from './sites.ts';

const dispatcher = `
const check = 'import handler from "./worker.js"; export default { fetch() { return new Response(null, {status: typeof handler?.fetch === "function" ? 204 : 422}); } }';
export default {
  async fetch(input, env) {
    const { code, url, method, headers, body } = await input.json();
    try {
      const worker = env.LOADER.load({
        compatibilityDate: '2026-11-01',
        mainModule: url ? 'worker.js' : 'check.js',
        modules: url ? { 'worker.js': code } : { 'check.js': check, 'worker.js': code },
        globalOutbound: url ? env.OUT : null,
      });
      const entry = worker.getEntrypoint();
      if (!url) return await entry.fetch('https://check.invalid/');
      const data = body == null ? undefined : Uint8Array.fromBase64(body);
      return await entry.fetch(new Request(url, { method, headers, body: data, redirect: 'manual' }));
    } catch {
      return new Response(null, { status: url ? 502 : 422 });
    }
  }
};`;

const config = (socket: string) => `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "dispatch", worker = (
      modules = [(name = "dispatcher.js", esModule = embed "dispatcher.js")],
      compatibilityDate = "2026-11-01",
      bindings = [(name = "LOADER", workerLoader = ()), (name = "OUT", service = "internet")]
    )),
    (name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true)))
  ],
  sockets = [(name = "http", address = ${JSON.stringify('unix:' + socket)}, service = "dispatch", http = ())]
);\n`;

type Input = { url: string; method: string; headers: [string,string][]; body?: string };
type Reply = { status: number; headers: NodeJS.Dict<string | string[]>; body: Buffer };
type Runtime = { socket: string; dir: string; child: ChildProcess; container?: string };

export class Functions {
  private stateDir?: string;
  private starting?: Promise<Runtime>;
  private idle?: NodeJS.Timeout;
  private active = 0;
  private readonly sites: SitesFrom;
  constructor(stateDir?: string, sites: SitesFrom = process.env.TUBD_SITES_DIR ?? '/opt/sites') {
    this.stateDir = stateDir;
    this.sites = sites;
  }

  private async start(): Promise<Runtime> {
    const docker = this.stateDir;
    const name = docker && 'tubd-workers-' + createHash('sha256').update(docker).digest('hex').slice(0, 16);
    let image = '';
    if (name) {
      image = await ensureSitesImage(this.sites);
      // A previous dashboard process may have been restarted while serving.
      const prior = await run('docker', ['ps', '-aq', '--filter', 'label=tubd.worker=' + name, '--filter', 'name=^/' + name + '$']);
      if (prior.trim()) await run('docker', ['rm', '-f', prior.trim()]);
    }
    const dir = docker ? path.join(docker, 'cdn-runtime') : await mkdtemp(path.join(tmpdir(), 'tubd-workers-'));
    await mkdir(dir, { recursive: true });
    const socket = path.join(dir, 'http.sock');
    await rm(socket, { force: true });
    await writeFile(path.join(dir, 'dispatcher.js'), dispatcher, { mode: 0o644 });
    await writeFile(path.join(dir, 'config.capnp'), config(docker ? '/runtime/http.sock' : socket), { mode: 0o644 });
    // This directory contains only dispatcher code and its socket. The state
    // directory above it stays private and is never mounted into workerd.
    if (docker) await chmod(dir, 0o733);
    const child = name
      ? spawn('docker', ['run', '--rm', '--name', name, '--label', 'tubd.worker=' + name, '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
          '--user=' + (process.getuid?.() || 65532) + ':65532', '--memory=192m', '--cpus=1', '--pids-limit=128', '--log-driver=none',
          '-v', dir + ':/runtime', image, 'serve', '--experimental', '/runtime/config.capnp'], { stdio: 'ignore' })
      : spawn(path.resolve('node_modules/.bin/workerd'), ['serve', '--experimental', path.join(dir, 'config.capnp')], { stdio: 'ignore' });
    const runtime = { child, dir, socket, container: name };
    let exited = false;
    child.on('error', () => { exited = true; });
    child.on('exit', () => { exited = true; });
    for (let i = 0; i < 300 && !exited; i++) {
      if (existsSync(socket)) return runtime;
      await delay(20);
    }
    await this.stop(runtime);
    throw new TubError(503, 'Could not start the Workers runtime.');
  }

  private async stop(runtime: Runtime) {
    if (runtime.container) {
      const name = runtime.container;
      const id = await run('docker', ['ps', '-aq', '--filter', 'label=tubd.worker=' + name, '--filter', 'name=^/' + name + '$']).catch(() => '');
      if (id.trim()) await run('docker', ['rm', '-f', id.trim()]).catch(() => {});
    }
    else {
      runtime.child.kill('SIGKILL');
      await rm(runtime.dir, { recursive: true, force: true });
    }
  }
  private stopping: Promise<void> = Promise.resolve();
  close() {
    clearTimeout(this.idle);
    const current = this.starting;
    this.starting = undefined;
    if (current) this.stopping = current.then(r => this.stop(r), () => {});
    return this.stopping;
  }

  async run(code: string, input?: Input): Promise<Reply> {
    if (this.active >= 16) throw new TubError(503, 'Workers busy. Try again.');
    this.active++;
    clearTimeout(this.idle);
    const current = this.starting ??= this.stopping.then(() => this.start());
    // The next call starts it again: what was missing, such as the image, can be there by then.
    current.catch(() => { if (this.starting === current) this.starting = undefined; });
    try {
      const runtime = await current;
      const result = await new Promise<Reply>((resolve, reject) => {
        const req = request({ socketPath: runtime.socket, method: 'POST', agent: false, headers: { 'content-type': 'application/json' } }, res => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            if ((size += chunk.length) > 4 * 1024 * 1024) res.destroy(new TubError(502, 'Worker response too large.'));
            else chunks.push(chunk);
          });
          res.on('error', reject);
          res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
        });
        const timer = setTimeout(() => req.destroy(new TubError(504, 'Worker timed out.')), 5000);
        req.once('close', () => clearTimeout(timer));
        req.on('error', reject);
        req.end(JSON.stringify({ code, ...input }));
      });
      if (!input && result.status !== 204) throw new TubError(422, 'Export a default object with a fetch(request, env, ctx) handler. Check the module syntax.');
      return result;
    } catch (e) {
      // workerd has no per-request CPU limit. Discard a stuck process.
      if (current === this.starting && (!(e instanceof TubError) || e.status === 504)) void this.close();
      throw e instanceof TubError ? e : new TubError(502, 'Workers runtime unavailable.');
    } finally {
      if (!--this.active) this.idle = setTimeout(() => void this.close(), 60000).unref();
    }
  }
}
