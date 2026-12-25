// Control traffic runs between tubd hosts. No app sidecar or mesh membership is required.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tempDir } from './archive.ts';
import { saveRaw, readAll } from './actions/util.ts';
import { TubError } from './errors.ts';
import { TUB_NAME } from './meta.ts';
import type { Activity } from './activity.ts';
import { peerProfile, type InstanceSettings } from './instance.ts';
import type { Store } from './api.ts';

import { SharedObjects } from './shared-objects.ts';
import { Cluster, healthy } from './cluster.ts';

export class Transfer {
  file: string;
  constructor(file: string) { this.file = file; }
}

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
  readonly cluster: Cluster;
  readonly objects: SharedObjects;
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
    this.objects = new SharedObjects(dir);
    this.cluster = new Cluster(dir, () => this.status().workers, (id, op, name, file, expected) => {
      if (this.updating) throw new TubError(409, 'fleet change in progress');
      const worker = this.worker(id);
      return this.send(worker.url, worker.key, op, id, name, file, expected);
    });
  }

  async init() {
    await this.cluster.init();
    try {
      this.state = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  private async update(change: () => Promise<State>) {
    if (this.updating || this.cluster.busy) throw new TubError(409, 'fleet change in progress');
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

  private async send(url: string, key: string, op: string, id?: string, name?: string, file?: Blob, expected?: string, profiles = false) {
    const headers = { ...(profiles ? { 'x-tubs-profile': '1' } : {}), authorization: 'Bearer ' + key, 'x-tubs-controller': this.id, 'x-tubs-worker': id ?? '', 'x-tubs-tub': name ?? '', 'x-tubs-created': expected ?? '' };
    const res = await this.request(url + '/v1/node-control/' + op, {
      method: 'POST', headers, body: file, redirect: 'error',
      signal: AbortSignal.timeout(op === 'probe' ? 3500 : ['pair', 'inventory', 'capacity', 'audit', 'logs', 'metrics'].includes(op) ? 15000 : 900000),
    }).catch(() => { throw new TubError(502, 'worker unreachable. Check its state before retrying a change'); });
    if ((op === 'archive' || op === 'backup') && res.ok) {
      if (!res.body || res.headers.get('content-type') !== 'application/zip') throw new TubError(502, 'invalid worker archive');
      return res;
    }
    let result;
    try {
      const bytes = await readAll(res.body as unknown as AsyncIterable<Buffer>, 8 * 1024 * 1024);
      result = JSON.parse(bytes.toString('utf8'));
    } catch { throw new TubError(502, 'invalid or oversized worker response'); }
    if (!res.ok) throw new TubError(res.status === 401 ? 502 : res.status, res.status === 401 ? 'worker rejected controller credentials' : String(result?.error ?? 'worker operation failed'));
    return result;
  }

  async add(address: string, code: string) {
    const url = workerOrigin(address);
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new TubError(400, 'expected a worker pairing code');
    await this.update(async () => {
      if (this.state.controller || this.state.workers.some(w => w.url === url)) throw new TubError(409, 'already paired');
      const { id, key } = await this.send(url, code, 'pair');
      if (typeof id !== 'string' || id === 'local' || !/^[a-zA-Z0-9-]{1,64}$/.test(id) || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new TubError(502, 'invalid worker identity');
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
      if (this.cluster.uses(id)) throw new TubError(409, 'unregister this worker’s services first');
      if (!forget) await this.send(worker.url, worker.key, 'leave', id);
      return { workers: this.state.workers.filter(w => w !== worker) };
    });
    return this.status();
  }

  async inventory(profiles = false) {
    const workers = await Promise.all(this.state.workers.map(async ({ id, url, key }) => {
      try {
        const { name, version, tubs, profile } = await this.send(url, key, 'inventory', id, undefined, undefined, undefined, profiles);
        return { id, url, online: true, name, version, tubs, profile: profiles ? profile : undefined };
      } catch (err) {
        return { id, url, online: false, error: (err as Error).message };
      }
    }));
    return { ...this.status(), workers };
  }

  run(id: string, name: string, op: Operation) {
    const w = this.worker(id);
    if (this.cluster.busy && !['get', 'stats', 'logs', 'mesh'].includes(op)) throw new TubError(409, 'cluster change in progress');
    if (!TUB_NAME.test(name) || !operations.includes(op)) throw new TubError(400, 'invalid tub or operation');
    return this.send(w.url, w.key, op, id, name);
  }

  deploy(id: string, name: string, body: AsyncIterable<Buffer>) {
    const w = this.worker(id);
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    return withUpload(body, async file => {
      if (this.cluster.busy) throw new TubError(409, 'cluster change in progress');
      if (this.worker(id) !== w) throw new TubError(409, 'worker changed');
      return this.send(w.url, w.key, 'deploy', id, name, await openAsBlob(file));
    });
  }

  async collect(op: 'logs' | 'audit' | 'metrics', name: string, local: () => Promise<unknown>) {
    const sources = [{ id: 'local', read: local }, ...this.state.workers.map(w => ({
      id: w.id, read: () => this.send(w.url, w.key, op, w.id, name),
    }))];
    return { sources: await Promise.all(sources.map(async ({ id, read }) => {
      try { return { id, data: await read() }; }
      catch (e) { return { id, error: (e as Error).message }; }
    })) };
  }

  async backup(store: Store, id: string, name: string) {
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    if (id === 'local') return store.export(name);
    const w = this.worker(id);
    const response: Response = await this.send(w.url, w.key, 'backup', id, name);
    const file = path.join(path.dirname(this.file), 'backup-' + secret() + '.zip');
    try {
      await saveRaw(response.body as unknown as AsyncIterable<Buffer>, file);
      return file;
    } catch (e) { await rm(file, { force: true }); throw e; }
  }

  recover(store: Store, id: string, name: string, body: AsyncIterable<Buffer>) {
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    return withUpload(body, async file => {
      if (this.cluster.busy) throw new TubError(409, 'cluster change in progress');
      if (id === 'local') return createFresh(store, name, file);
      const w = this.worker(id);
      const result = await this.send(w.url, w.key, 'create', id, name, await openAsBlob(file));
      return { createdAt: result.createdAt };
    });
  }

  // The worker credential never enters dashboard or agent authentication.
  async execute(store: Store, instance: { name: string; version: string; profile?: InstanceSettings['profile'] }, key: string, controller: string, worker: string, op: string, name: string, body: AsyncIterable<Buffer>, expected?: string, activity?: Pick<Activity, 'since'>) {
    if (op === 'pair') return this.accept(key, controller);
    const trust = this.state.controller;
    if (!trust || controller !== trust.id || worker !== this.id || !matches(key, trust.hash)) throw new TubError(401, 'invalid controller');
    if (op === 'leave') return this.leave();
    if (op === 'metrics') return store.stats();
    if (op === 'audit') return { receipts: activity?.since(0, 500) ?? [] };
    if (op === 'inventory') {
      const tubs = (await store.list()).map(({ name, services, mesh, meshWanted, publicUrl, port }) => ({ name, services, mesh, meshWanted, publicUrl, port }));
      return { name: instance.name, version: instance.version, tubs,
        ...(instance.profile ? { profile: peerProfile(instance.profile) } : {}) };
    }
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    switch (op) {
      case 'sleep':
      case 'wake':
      case 'heal':
      case 'quota': {
        const t = await store.get(name);
        if (!expected || t.createdAt !== expected || t.activity || t.maintenance || t.gate || t.paused?.length)
          throw new TubError(409, 'replica changed or under maintenance');
        if (op === 'sleep') {
          await store.stop(name, expected);
          return { standby: true };
        }
        if (op === 'quota') {
          await store.setLimits(name, JSON.parse((await readAll(body, 4096)).toString()), expected);
        } else if (!healthy(t)) {
          if (op === 'heal') await store.stop(name, expected);
          await store.start(name, expected);
        }
        const health = await store.waitHealthy(name, { timeoutMs: 120000 });
        if (health.state !== 'healthy') throw new TubError(502, 'replica failed readiness');
        return { healthy: true };
      }
      case 'capacity': {
        const occupied = await store.get(name).then(() => true, e => {
          if (e instanceof TubError && e.status === 404) return false;
          throw e;
        });
        return { occupied, machine: (await store.machineStats()).machine };
      }
      case 'probe': {
        const t = await store.get(name);
        return { ready: healthy(t) && !t.gate && !t.paused?.length, port: t.port, createdAt: t.createdAt };
      }
      case 'archive': return new Transfer(await store.export(name, { moving: true }));
      case 'backup': return new Transfer(await store.export(name));
      case 'create': return withUpload(body, file => createFresh(store, name, file));
      case 'roll': return withUpload(body, async file => {
        if (!expected) throw new TubError(400, 'missing deployment identity');
        const before = await store.get(name);
        if (before.createdAt !== expected || !healthy(before) || !before.version)
          throw new TubError(409, 'replica changed, unhealthy or has no rollback history');
        const deployed = await store.deploy(name, file, undefined, 'controller', undefined, { expectedCreatedAt: expected });
        const health = await store.waitHealthy(name, { timeoutMs: 120000 });
        if (health.state !== 'healthy') {
          if (deployed.version && deployed.version !== before.version && (await store.get(name)).version === deployed.version) {
            await store.revert(name, before.version, 'controller');
            const rollback = await store.waitHealthy(name, { timeoutMs: 120000 });
            throw new TubError(502, 'new version failed. Previous code restored, health: ' + rollback.state);
          }
          throw new TubError(502, 'readiness failed. No safe code rollback available');
        }
        return { healthy: true };
      });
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

async function createFresh(store: Store, name: string, file: string) {
  await store.deploy(name, file, undefined, 'controller', undefined, { createOnly: true });
  const health = await store.waitHealthy(name, { timeoutMs: 120000 });
  if (health.state !== 'healthy') throw new TubError(502, 'deployed but failed readiness: ' + (health.reason ?? health.state));
  return { createdAt: (await store.get(name)).createdAt };
}
