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
import { run, TubError } from 'tubd/module';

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
/** The image functions run in. Asked for when one runs, since it may still be on its way. */
export type RuntimeImage = () => Promise<string>;
type Runtime = { socket: string; dir: string; child: ChildProcess; container?: string };

export class Functions {
  private stateDir?: string;
  private starting?: Promise<Runtime>;
  private idle?: NodeJS.Timeout;
  private active = 0;
  private ended = false;
  private giveUp!: (why: Error) => void;
  private readonly over = new Promise<never>((_, no) => { this.giveUp = no; });
  private readonly image?: RuntimeImage;
  /** With a folder for its socket, functions run in a container of `image`; without, in workerd itself (tests, local work). */
  constructor(stateDir?: string, image?: RuntimeImage) {
    this.stateDir = stateDir;
    this.image = image;
    this.over.catch(() => undefined);
  }

  get name() {
    return this.stateDir && 'tubd-workers-' + createHash('sha256').update(this.stateDir).digest('hex').slice(0, 16);
  }

  private async start(): Promise<Runtime> {
    const docker = this.stateDir, name = this.name;
    let image = '';
    if (name) {
      if (!this.image) throw new TubError(501, 'This Tubs has no functions runtime.');
      // Not waited for once functions have ended: it can take minutes.
      image = await Promise.race([this.image(), this.over]);
      // A previous dashboard process may have been restarted while serving.
      const prior = await this.container(name);
      if (prior) await run('docker', ['rm', '-f', prior]);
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

  /** The container functions run in, also one an earlier Tubs left running. */
  private async container(name: string) {
    return (await run('docker', ['ps', '-aq', '--filter', 'label=tubd.worker=' + name, '--filter', 'name=^/' + name + '$'])).trim();
  }
  private async stop(runtime: Runtime) {
    if (runtime.container) {
      const id = await this.container(runtime.container).catch(() => '');
      if (id) await run('docker', ['rm', '-f', id]).catch(() => {});
    }
    else {
      runtime.child.kill('SIGKILL');
      await rm(runtime.dir, { recursive: true, force: true });
    }
  }
  private stopping: Promise<void> = Promise.resolve();
  /** Stops the runtime. The next call starts it again. */
  close() {
    clearTimeout(this.idle);
    const current = this.starting;
    this.starting = undefined;
    if (current) this.stopping = current.then(r => this.stop(r), () => {});
    return this.stopping;
  }
  /** Stops it for good, and fails when its container is still there. */
  async end() {
    this.ended = true;
    this.giveUp(new TubError(503, 'Functions are off.'));
    await this.close();
    if (!this.name) return;
    const id = await this.container(this.name);
    if (id) await run('docker', ['rm', '-f', id]);
  }

  async run(code: string, input?: Input): Promise<Reply> {
    if (this.ended) throw new TubError(503, 'Functions are off.');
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
      if (!--this.active && !this.ended) this.idle = setTimeout(() => void this.close(), 60000).unref();
    }
  }
}
