import { setTimeout as wait } from 'node:timers/promises';
import { openAsBlob } from 'node:fs';
import { readFile, rename, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { TubError } from './errors.ts';
import { TUB_NAME } from './meta.ts';
import { saveRaw } from './actions/util.ts';
import { tempDir } from './archive.ts';
import type { MachineStats, TubInfo } from './store.ts';

type Needs = { cpu?: number; memoryMiB?: number; diskMiB?: number };
type Peer = { id: string; url: string };
type Member = { id: string; createdAt: string; standby?: boolean };
type Pool = { name: string; members: Member[] };
type Call = (id: string, op: string, name: string, file?: Blob, expected?: string) => Promise<any>;

export function capacity(m: MachineStats, needs: Needs) {
  const cpu = m.cpus * (1 - (m.cpuPercent ?? 100) / 100);
  const memoryMiB = Math.floor((m.memory?.availableBytes ?? 0) / 1048576);
  const diskMiB = Math.floor((m.disk?.freeBytes ?? 0) / 1048576);
  const eligible = cpu >= (needs.cpu ?? 0) && memoryMiB >= (needs.memoryMiB ?? 0) && diskMiB >= (needs.diskMiB ?? 0);
  return { cpu, memoryMiB, diskMiB, eligible, score: Math.min(cpu, memoryMiB / 512, diskMiB / 1024) };
}

export function healthy(tub: TubInfo) {
  const services = tub.services.filter(s => s.service !== 'tubd-mesh');
  const listeners = new Set(tub.publics?.map(p => p.service));
  if (tub.meshService) listeners.add(tub.meshService);
  return !tub.activity && !tub.maintenance && services.some(s => s.state === 'running') &&
    [...listeners].every(name => services.some(s => s.service === name && s.state === 'running')) &&
    services.every(s => s.state === 'running' && (!s.health || s.health === 'healthy') ||
      s.state === 'exited' && s.exitCode === 0 && !listeners.has(s.service));
}

export class Cluster {
  private pools: Pool[] = [];
  private file: string;
  private peers: () => Peer[];
  private call: Call;
  private draining?: Member & { name: string };
  busy = false;

  constructor(dir: string, peers: () => Peer[], call: Call) {
    this.file = path.join(dir, 'cluster.json');
    this.peers = peers;
    this.call = call;
  }
  async init() {
    try { this.pools = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  }
  private async save(next: Pool[]) {
    const tmp = this.file + '.' + randomUUID();
    await writeFile(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
    await rename(tmp, this.file);
    this.pools = next;
  }
  private async change<T>(name: string, fn: () => Promise<T>) {
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    if (this.busy) throw new TubError(409, 'cluster change in progress');
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }
  uses(id: string) { return this.pools.some(p => p.members.some(m => m.id === id)); }
  list() { return this.pools; }

  async plan(name: string, needs: Needs) {
    if (!TUB_NAME.test(name)) throw new TubError(400, 'invalid tub name');
    const plans = await Promise.all(this.peers().map(async ({ id }) => {
      try {
        const { machine, occupied } = await this.call(id, 'capacity', name);
        const free = capacity(machine, needs);
        return { id, ...free, eligible: !occupied && free.eligible, occupied };
      } catch { return { id, eligible: false, score: -1, unavailable: true }; }
    }));
    return plans.sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.score - a.score || a.id.localeCompare(b.id));
  }

  // Each successful copy is recorded before starting the next. Never replace
  // an existing worker tub or silently delete a partial deployment.
  place(name: string, replicas: number, needs: Needs, body: AsyncIterable<Buffer>) {
    return this.change(name, async () => {
      if (this.pools.some(p => p.name === name)) throw new TubError(409, 'service already exists');
      if (!Number.isInteger(replicas) || replicas < 1 || replicas > 32) throw new TubError(400, 'choose 1-32 replicas');
      const dir = await tempDir('tubd-place-');
      try {
        const file = path.join(dir, 'bundle');
        await saveRaw(body, file);
        const targets = (await this.plan(name, needs)).filter(p => p.eligible).slice(0, replicas);
        if (targets.length < replicas) throw new TubError(409, 'not enough eligible workers with this name free');
        const members: Member[] = [];
        for (const { id } of targets) {
          try {
            const { createdAt } = await this.call(id, 'create', name, await openAsBlob(file));
            if (!createdAt) throw new Error('missing deployment identity');
            members.push({ id, createdAt });
            await this.save([...this.pools.filter(p => p.name !== name), { name, members: [...members] }]);
          } catch (err) {
            throw new TubError(502, 'check worker ' + id + ' before retrying. Completed workers: ' +
              (members.map(m => m.id).join(', ') || 'none') + '. ' + (err as Error).message);
          }
        }
        return { name, members };
      } finally { await rm(dir, { recursive: true, force: true }); }
    });
  }

  async backends(name: string) {
    const pool = this.pools.find(p => p.name === name);
    if (!pool) throw new TubError(404, 'unknown service');
    const members = await Promise.all(pool.members.map(async ({ id, createdAt, standby }) => {
      if (standby) return { id, healthy: false, reason: 'standby' };
      try {
        if (this.draining?.name === name && this.draining.id === id)
          return { id, healthy: false, reason: 'draining' };
        const peer = this.peers().find(p => p.id === id)!;
        const { ready, port, createdAt: actual } = await this.call(id, 'probe', name);
        if (createdAt !== actual) return { id, healthy: false, reason: 'deployment changed' };
        const url = new URL(peer.url);
        const routable = url.protocol === 'http:' && Number.isInteger(port) && port > 0 && port <= 65535 && port !== Number(url.port || 80);
        return { id, healthy: ready === true, ...(ready && routable ? { upstream: 'http://' + url.hostname + ':' + port } : {}) };
      } catch { return { id, healthy: false, reason: 'unavailable' }; }
    }));
    return { name, members };
  }

  register(name: string, ids: string[]) {
    return this.change(name, async () => {
      if (this.pools.some(p => p.name === name)) throw new TubError(409, 'service already registered');
      if (!ids.length || ids.length > 32 || new Set(ids).size !== ids.length)
        throw new TubError(400, 'choose 1-32 distinct workers');
      const members = await Promise.all(ids.map(async id => {
        const { ready, createdAt } = await this.call(id, 'probe', name);
        if (ready !== true || typeof createdAt !== 'string' || !createdAt)
          throw new TubError(409, 'replica must be healthy on ' + id);
        return { id, createdAt };
      }));
      await this.save([...this.pools, { name, members }]);
      return { name, members };
    });
  }

  manage(name: string, id: string, expected: string, op: 'sleep' | 'wake' | 'heal' | 'quota', minimum: number, limits?: object) {
    return this.change(name, async () => {
      const pool = this.pools.find(p => p.name === name);
      const member = pool?.members.find(m => m.id === id);
      if (!member || !expected || member.createdAt !== expected) throw new TubError(409, 'unknown or replaced replica');
      const mark = async (standby: boolean) => {
        const next = this.pools.map(p => p.name !== name ? p : { name, members: p.members.map(m =>
          m.id !== id ? m : { id, createdAt: expected, standby }) });
        await this.save(next);
      };
      if (op === 'wake' || op === 'heal') {
        if (!!member.standby !== (op === 'wake')) throw new TubError(409, 'replica state changed');
        const result = await this.call(id, op, name, undefined, expected);
        if (result?.healthy !== true) throw new TubError(502, 'replica failed readiness');
        if (member.standby) await mark(false);
        return result;
      }
      if (member.standby || !Number.isInteger(minimum) || minimum < 1) throw new TubError(409, 'invalid drain');
      if (op === 'quota' && !limits) throw new TubError(400, 'missing limits');
      this.draining = { name, ...member };
      try {
        await wait(3500);
        const peers = (await this.backends(name)).members.filter(m => m.id !== id && m.healthy);
        if (peers.length < minimum) throw new TubError(409, 'insufficient healthy replicas');
        // Persist before stopping. An interrupted operation stays out of rotation until explicitly woken.
        if (op === 'sleep') await mark(true);
        return await this.call(id, op, name, limits ? new Blob([JSON.stringify(limits)]) : undefined, expected);
      } finally { this.draining = undefined; }
    });
  }

  roll(name: string, body: AsyncIterable<Buffer>) {
    return this.change(name, async () => {
      const pool = this.pools.find(p => p.name === name);
      if (!pool || pool.members.length < 2) throw new TubError(409, 'a rolling update requires at least two registered replicas');
      const dir = await tempDir('tubd-roll-');
      const updated: string[] = [];
      try {
        const file = path.join(dir, 'bundle');
        await saveRaw(body, file);
        for (const member of pool.members) {
          if (!(await this.backends(name)).members.every(m => m.healthy))
            throw new TubError(409, 'all replicas must be healthy before draining another. Updated: ' + (updated.join(', ') || 'none'));
          this.draining = { name, ...member };
          // Let the CLI's three-second discovery cache expire before replacing containers.
          await wait(3500);
          try {
            const others = (await this.backends(name)).members.filter(m => m.id !== member.id);
            if (!others.every(m => m.healthy)) throw new Error('another replica became unavailable');
            const result = await this.call(member.id, 'roll', name, await openAsBlob(file), member.createdAt);
            if (result?.healthy !== true) throw new Error('worker did not confirm readiness');
            updated.push(member.id);
          } catch (e) {
            throw new TubError(502, 'rollout halted at ' + member.id + '. Updated: ' + (updated.join(', ') || 'none') + '. ' + (e as Error).message);
          } finally { this.draining = undefined; }
        }
        return { name, updated };
      } finally { await rm(dir, { recursive: true, force: true }); }
    });
  }

  forget(name: string) {
    return this.change(name, async () => {
      if (!this.pools.some(p => p.name === name)) throw new TubError(404, 'unknown service');
      await this.save(this.pools.filter(p => p.name !== name));
      return { unregistered: name };
    });
  }

  move(name: string, source: string, destination: string) {
    return this.change(name, async () => {
      if (source === destination || this.pools.some(p => p.name === name))
        throw new TubError(409, 'choose distinct workers and an unpooled tub');
      const target = await this.call(destination, 'capacity', name);
      if (target.occupied) throw new TubError(409, 'destination already has this tub');
      const before: TubInfo = await this.call(source, 'get', name);
      if (!healthy(before) || before.meshWanted || before.mesh || before.domain || before.source || before.hook || before.external?.length || before.authProvider || before.gate || before.shebangApp)
        throw new TubError(409, 'move requires a healthy private tub without mesh, external integrations or automatic deployments');
      const dir = await tempDir('tubd-move-');
      let submitted = false;
      try {
        const archive: Response = await this.call(source, 'archive', name);
        const file = path.join(dir, 'move.zip');
        await saveRaw(archive.body as unknown as AsyncIterable<Buffer>, file);
        const stopped: TubInfo = await this.call(source, 'get', name);
        if (before.createdAt !== stopped.createdAt || stopped.services.some(s => s.state !== 'exited' && s.state !== 'created'))
          throw new TubError(409, 'source changed while exporting');
        const blob = await openAsBlob(file);
        submitted = true;
        const imported = await this.call(destination, 'create', name, blob);
        if (!imported?.createdAt) throw new Error('missing destination identity');
        return { name, source, destination, sourceStopped: true, destinationHealthy: true };
      } catch (err) {
        // Once submitted even a timeout might mean the destination is writing.
        if (submitted) throw new TubError(502, 'source left stopped. Inspect destination before recovery: ' + (err as Error).message);
        const current = await this.call(source, 'get', name).catch(() => undefined);
        if (current?.createdAt === before.createdAt && !current.services.some((s: {state: string}) => s.state === 'running'))
          await this.call(source, 'start', name);
        throw err;
      } finally { await rm(dir, { recursive: true, force: true }); }
    });
  }
}
