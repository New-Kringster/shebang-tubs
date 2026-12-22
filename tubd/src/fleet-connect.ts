// A coordination session is independent of Remote Dashboard access. It
// carries the roster, the four opt-in preferences, service availability
// and short-lived Mesh invitations. It cannot run dashboard commands.
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { FleetRole } from './instance.ts';
import {
  code, candidates, machineName, read, requireFleet, save, secret, snapshot, token,
  type Candidate, type FleetData, type FleetHooks,
} from './fleet-data.ts';

export type Approval = { sub: string; id: string; role: FleetRole; grant: string; key: string; base: string };
type Backup = { id: string; sub: string; doc: FleetData };
type Options = FleetHooks & {
  dir: string;
  credentials(): Promise<Approval | undefined>;
  // Present when this controller can take over by itself. `steady` is a
  // machine that stays on, unlike a laptop that runs Tubs Desktop.
  auto?(): { steady: boolean };
};
type Request = { action: 'proxy' | 'enroll'; server: string; finish(value?: string): void };
type Packet = Record<string, unknown>;

export class FleetConnect {
  private opts: Options;
  private file: string;
  private ws?: WebSocket;
  private timer?: NodeJS.Timeout;
  private last = 0;
  private next = 0;
  private busy = false;
  private closed = false;
  private pulse = 0;
  private current?: Approval;
  private live = false;
  private pending = new Map<string, Request>();
  private chain: Promise<unknown> = Promise.resolve();
  private routes: Candidate[] = [];
  private backupMesh?: string;
  private stale?: NodeJS.Timeout;
  private attempts = 0;
  constructor(opts: Options) {
    this.opts = opts;
    this.file = join(opts.dir, 'fleet-backup.json');
  }
  get connected() { return this.live; }
  get leaders() { return this.routes; }
  get id() { return this.current?.id; }
  get role() { return this.current?.role; }
  get account() { return this.current?.sub; }
  // Connect puts the machine it elected first.
  get leading() { return this.live && !!this.id && this.routes[0]?.id === this.id; }
  private eligible(role?: FleetRole) { return role === 'leader' || !!role && !!this.opts.auto; }
  async authorized(id: string) {
    if (!this.connected || !this.eligible(this.role)) return false;
    const backup = await this.backup();
    return !!backup?.members.some(m => m.id === id && m.role && m.id !== this.id);
  }
  async backup() {
    const c = await this.opts.credentials();
    if (!c || !this.eligible(c.role)) return;
    const b = await read<Backup>(this.file);
    if (b?.id === c.id && b.sub === c.sub) return snapshot(b.doc);
  }
  start() {
    if (this.timer) return;
    this.closed = false;
    this.timer = setInterval(() => void this.tick(), 3000).unref();
    void this.tick();
  }
  private disconnect(forget = false) {
    const ws = this.ws;
    this.ws = undefined;
    this.live = false;
    ws?.close();
    for (const p of this.pending.values()) p.finish();
    const clear = () => {
      clearTimeout(this.stale);
      this.stale = undefined;
      if (this.routes.length || this.backupMesh) this.opts.route([], this.id);
      this.routes = [];
      this.backupMesh = undefined;
    };
    // A broker restart is not a withdrawal. Give a working data path time
    // to outlive it, but never reuse routes after an account or grant change.
    if (forget) clear();
    else if (!this.stale && (this.routes.length || this.backupMesh)) this.stale = setTimeout(clear, 60000).unref();
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.disconnect(true);
  }
  async tick() {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      const auth = await this.opts.credentials();
      if (this.closed) return;
      if (!isDeepStrictEqual(this.current, auth)) {
        this.disconnect(true);
        this.next = this.attempts = 0;
        this.current = auth;
      }
      if (!auth || !this.eligible(auth.role)) {
        if (!this.checked || this.checked !== (auth?.id ?? '-')) {
          await this.chain.catch(() => {});
          await rm(this.file, { force: true });
          this.checked = auth?.id ?? '-';
        }
      } else this.checked = undefined;
      if (!auth || this.closed) return;
      const now = Date.now();
      if (this.ws && now - this.last > (this.live ? 31000 : 10000)) this.disconnect();
      if (this.ws && (!this.live || now - this.pulse < 9500)) return;
      if (!this.ws && now < this.next) return;
      const offer = auth.role === 'leader' ? await this.opts.offer().catch(() => ({})) : {};
      if (this.closed || !isDeepStrictEqual(auth, await this.opts.credentials())) return;
      this.pulse = Date.now();
      if (this.ws) {
        if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'pulse', offer }));
        return;
      }
      const ws = this.ws = new WebSocket(auth.base.replace(/^http/, 'ws') + '/device/fleet');
      this.last = Date.now();
      this.next = this.last + Math.min(60000, 2000 * 2 ** this.attempts++);
      ws.addEventListener('open', async () => {
        if (this.ws !== ws) return;
        if (!isDeepStrictEqual(auth, await this.opts.credentials().catch(() => undefined))) return ws.close();
        if (this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        const { key, sub, id, grant } = auth;
        ws.send(JSON.stringify({ type: 'hello', key, sub, id, grant, offer, auto: this.opts.auto?.() }));
      });
      ws.addEventListener('message', ({ data }) => {
        if (this.ws !== ws || typeof data !== 'string' || data.length > 131072) return ws.close();
        this.last = Date.now();
        // Serialize mirror writes and reads. A slow enrollment must never
        // prevent a heartbeat or a read from using the current mirror.
        this.chain = this.chain.then(() => this.receive(ws, auth, JSON.parse(data)))
          .catch(() => { if (this.ws === ws) this.disconnect(); });
      });
      // Closing a handshake that is already failing raises another error.
      // disconnect() lets go of the socket first, so this runs once.
      ws.addEventListener('error', () => { if (this.ws === ws) this.disconnect(); });
      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.disconnect();
      });
    } catch { this.disconnect(); }
    finally { this.busy = false; }
  }
  private checked?: string;
  private async verified(ws: WebSocket, auth: Approval) {
    return this.ws === ws && !this.closed && isDeepStrictEqual(auth, await this.opts.credentials()) &&
      this.ws === ws && ws.readyState === WebSocket.OPEN;
  }
  private async receive(ws: WebSocket, auth: Approval, m: Packet) {
    if (this.ws !== ws) return;
    if (m.type === 'alive') return;
    if (!await this.verified(ws, auth)) return ws.close();
    if (m.type === 'ready') {
      requireFleet(m.id === auth.id && m.role === auth.role);
      this.live = true;
      this.attempts = 0;
      return;
    }
    requireFleet(this.live);
    if (m.type === 'routes') {
      const leaders = candidates(m.leaders);
      clearTimeout(this.stale);
      this.stale = undefined;
      this.routes = leaders;
      this.backupMesh = m.backup === 'https://services.shebang.pro' ? m.backup : undefined;
      this.opts.route(this.backupMesh ? [...leaders, { id: 'shebang', name: 'Shebang Mesh', mesh: this.backupMesh }] : leaders, auth.id);
      return;
    }
    if (m.type === 'result' && typeof m.id === 'string') {
      const request = this.pending.get(m.id);
      if (!request) return;
      request.finish(request.action === 'proxy'
        ? m.proxy === request.server && typeof m.ticket === 'string' && token.test(m.ticket) ? m.ticket : undefined
        : m.mesh === request.server && typeof m.code === 'string' && code.test(m.code) ? m.code : undefined);
      return;
    }
    requireFleet(this.eligible(auth.role));
    if (m.type === 'mirror') {
      const doc = snapshot(m.doc);
      requireFleet(doc.members.some(item => item.id === auth.id && item.role === auth.role));
      const backup = { id: auth.id, sub: auth.sub, doc };
      if (!isDeepStrictEqual(await read(this.file).catch(() => undefined), backup)) await save(this.file, backup);
      return;
    }
    requireFleet(m.type === 'request' && typeof m.id === 'string' && token.test(m.id));
    const reply = async (value?: unknown) => {
      if (await this.verified(ws, auth)) ws.send(JSON.stringify({ type: 'reply', id: m.id, value }));
    };
    if (m.op === 'read') return reply(await this.backup());
    requireFleet(typeof m.name === 'string' && machineName.test(m.name));
    const doc = await this.backup();
    requireFleet(doc?.members.some(item => item.id === m.member && item.id !== auth.id && item.role));
    if (m.op === 'proxy' && typeof m.member === 'string' && typeof m.proxy === 'string') {
      if (!this.opts.proxy) return reply();
      void this.opts.proxy(m.member, m.name, m.proxy).then(ticket => reply({ ticket }), () => reply()).catch(() => {});
      return;
    }
    requireFleet(m.op === 'enroll' && typeof m.mesh === 'string');
    void this.opts.enroll(m.name, m.mesh).then(code => reply({ code }), () => reply()).catch(() => {});
  }

  proxy(target: string, server: string, name: string) {
    return this.request('proxy', target, server, name);
  }
  enroll(target: string, server: string, name: string) {
    return this.request('enroll', target, server, name);
  }
  private async request(action: 'proxy' | 'enroll', target: string, server: string, name: string) {
    const auth = this.current, ws = this.ws;
    const unavailable = 'The Tub leader is unavailable.';
    requireFleet(auth && ws && this.live && this.pending.size < 12 && await this.verified(ws, auth) &&
      (target === 'shebang' ? action === 'enroll' && this.backupMesh && this.backupMesh === server :
        this.routes.some(r => r.id === target && r[action === 'proxy' ? 'proxy' : 'mesh'] === server)), unavailable, 503);
    const id = secret();
    const value = await new Promise<string | undefined>(resolve => {
      const timer = setTimeout(() => finish(), 8500).unref();
      const finish = (result?: string) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(result);
      };
      this.pending.set(id, { action, server, finish });
      ws.send(JSON.stringify({ type: action, id, target, name }));
    });
    requireFleet(value && await this.verified(ws, auth), unavailable, 503);
    return value;
  }
}
