// Control traffic runs between tubd hosts. No app sidecar or mesh membership is required.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tempDir } from './archive.ts';
import { saveRaw } from './actions/util.ts';
import { TubError } from './errors.ts';
import { TUB_NAME } from './meta.ts';
import type { Store } from './api.ts';

interface Worker { id: string; url: string; key: string }
interface State { workers: Worker[]; controller?: { id: string; hash: string } }
const secret = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest();
const matches = (key: string, hash: string) => timingSafeEqual(digest(key), Buffer.from(hash, 'hex'));
export const operations = ['get', 'stats', 'logs', 'start', 'stop', 'pause', 'resume', 'redeploy', 'snapshot', 'scan', 'mesh', 'mesh-on', 'mesh-off'] as const;
type Operation = typeof operations[number];

export function workerOrigin(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new TubError(400, 'invalid worker URL'); }
  const parts = url.hostname.split('.').map(Number);
  const mesh = parts.length === 4 && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127 && parts.every(Number.isInteger);
  if (!(url.protocol === 'https:' || (mesh && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new TubError(400, 'use an HTTPS origin or an HTTP mesh address in 100.64.0.0/10');
  }
  return url.origin;
}

async function withUpload<T>(body: AsyncIterable<Buffer>, use: (file: string) => Promise<T>) {
  const dir = await tempDir('tubd-worker-');
  try {
    const file = path.join(dir, 'upload.zip');
    await saveRaw(body, file);
    return await use(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export class Fleet {
  private readonly file: string;
  private readonly id: string;
  private readonly request: typeof fetch;
  private state: State = { workers: [] };
  private pending?: { hash: string; until: number };
  private updating = false;

  constructor(dir: string, id: string, request = fetch) {
    this.file = path.join(dir, 'fleet.json');
    this.id = id;
    this.request = request;
  }

  async init() {
    try {
      this.state = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  private async update(change: () => Promise<State>) {
    if (this.updating) throw new TubError(409, 'fleet change in progress');
    this.updating = true;
    try {
      const next = await change();
      const tmp = this.file + '.' + secret() + '.tmp';
      await writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await rename(tmp, this.file);
      this.state = next;
    } finally { this.updating = false; }
  }

  status() {
    return {
      id: this.id, role: this.state.controller ? 'worker' : this.state.workers.length ? 'controller' : 'standalone',
      controller: this.state.controller?.id,
      workers: this.state.workers.map(({ id, url }) => ({ id, url })),
    };
  }

  pairing() {
    if (this.updating || this.state.controller || this.state.workers.length) throw new TubError(409, 'only a standalone instance can join a controller');
    const code = secret();
    this.pending = { hash: digest(code).toString('hex'), until: Date.now() + 600000 };
    return { code, expiresAt: new Date(this.pending.until).toISOString() };
  }

  async accept(code: string, controller: string) {
    const key = secret();
    await this.update(async () => {
      if (!this.pending || this.pending.until <= Date.now() || !matches(code, this.pending.hash)) throw new TubError(401, 'invalid or expired pairing code');
      if (!controller || controller === this.id || this.state.controller || this.state.workers.length) throw new TubError(409, 'cannot pair these instances');
      this.pending = undefined;
      return { workers: [], controller: { id: controller, hash: digest(key).toString('hex') } };
    });
    return { id: this.id, key };
  }

  async leave() {
    await this.update(async () => {
      if (this.state.workers.length) throw new TubError(409, 'remove the workers first');
      this.pending = undefined;
      return { workers: [] };
    });
    return this.status();
  }

  private async send(url: string, key: string, op: string, id?: string, name?: string, file?: Blob) {
    const headers = { authorization: 'Bearer ' + key, 'x-tubs-controller': this.id, 'x-tubs-worker': id ?? '', 'x-tubs-tub': name ?? '' };
    const res = await this.request(url + '/v1/node-control/' + op, {
      method: 'POST', headers, body: file, redirect: 'error',
      signal: AbortSignal.timeout(op === 'pair' || op === 'inventory' ? 15000 : 900000),
    }).catch(() => { throw new TubError(502, 'worker unreachable. Check its state before retrying a change'); });
    const result = await res.json().catch(() => { throw new TubError(502, 'invalid worker response'); });
    if (!res.ok) throw new TubError(res.status === 401 ? 502 : res.status, res.status === 401 ? 'worker rejected controller credentials' : String(result?.error ?? 'worker operation failed'));
    return result;
  }

  async add(address: string, code: string) {
    const url = workerOrigin(address);
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new TubError(400, 'expected a worker pairing code');
    await this.update(async () => {
      if (this.state.controller || this.state.workers.some(w => w.url === url)) throw new TubError(409, 'already paired');
      const { id, key } = await this.send(url, code, 'pair');
      if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(id) || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new TubError(502, 'invalid worker identity');
      if (id === this.id || this.state.workers.some(w => w.id === id)) throw new TubError(409, 'duplicate instance identity');
      this.pending = undefined;
      return { workers: [...this.state.workers, { id, key, url }] };
    });
    return this.status();
  }

  private worker(id: string) {
    const worker = this.state.workers.find(w => w.id === id);
    if (!worker) throw new TubError(404, 'unknown worker');
    return worker;
  }

  async remove(id: string, forget: boolean) {
    await this.update(async () => {
      const worker = this.worker(id);
      if (!forget) await this.send(worker.url, worker.key, 'leave', id);
      return { workers: this.state.workers.filter(w => w !== worker) };
    });
    return this.status();
  }

  async inventory() {
    const workers = await Promise.all(this.state.workers.map(async ({ id, url, key }) => {
      try {
        const { name, version, tubs } = await this.send(url, key, 'inventory', id);
        return { id, url, online: true, name, version, tubs };
      } catch (err) {
        return { id, url, online: false, error: (err as Error).message };
      }
    }));
    return { ...this.status(), workers };
  }

  run(id: string, name: string, op: Operation) {
    const w = this.worker(id);
    if (!TUB_NAME.test(name) || !operations.includes(op)) throw new TubError(400, 'invalid tub or operation');
    return this.send(w.url, w.key, op, id, name);
  }

  deploy(id: string, name: string, body: AsyncIterable<Buffer>) {
    const w = this.worker(id);
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    return withUpload(body, async file => {
      if (this.worker(id) !== w) throw new TubError(409, 'worker changed');
      return this.send(w.url, w.key, 'deploy', id, name, await openAsBlob(file));
    });
  }

  // The worker credential never enters dashboard or agent authentication.
  async execute(store: Store, instance: { name: string; version: string }, key: string, controller: string, worker: string, op: string, name: string, body: AsyncIterable<Buffer>) {
    if (op === 'pair') return this.accept(key, controller);
    const trust = this.state.controller;
    if (!trust || controller !== trust.id || worker !== this.id || !matches(key, trust.hash)) throw new TubError(401, 'invalid controller');
    if (op === 'leave') return this.leave();
    if (op === 'inventory') {
      const tubs = (await store.list()).map(({ name, services, mesh, meshWanted, publicUrl, port }) => ({ name, services, mesh, meshWanted, publicUrl, port }));
      return { ...instance, tubs };
    }
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    switch (op) {
      case 'deploy': return withUpload(body, file => store.deploy(name, file, undefined, 'controller'));
      case 'get': return store.get(name);
      case 'stats': return store.stats(name);
      case 'logs': return { logs: await store.logs(name, undefined, 200) };
      case 'start': await store.start(name); return { started: name };
      case 'stop': await store.stop(name); return { stopped: name };
      case 'pause': return store.power(name, 'paused');
      case 'resume': return store.power(name, 'running');
      case 'redeploy': return store.redeploy(name, { by: 'controller' });
      case 'snapshot': return store.snapshot(name, { by: 'controller' });
      case 'scan': return store.scanImages(name);
      case 'mesh': return store.meshInfo(name);
      case 'mesh-on': return store.setMesh(name, true);
      case 'mesh-off': return store.setMesh(name, false);
      default: throw new TubError(400, 'unsupported worker operation');
    }
  }
}
