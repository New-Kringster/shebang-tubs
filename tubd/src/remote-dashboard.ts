// Owner-approved remote control. The channel itself carries a short list of
// commands and views. Full control is a separate link, which the machine
// opens itself when Connect vouches for the owner's Tubs Desktop.
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Activity } from './activity.ts';
import { TubError } from './errors.ts';
import { profile, isRole } from './fleet-data.ts';
import type { Approval } from './fleet-connect.ts';
import type { FleetRole } from './instance.ts';
import { TUB_NAME } from './meta.ts';
import { WebSocket as Socket } from 'ws';
import type { DesktopLink } from './desktop-link.ts';
import { viewQuery, type MachineView, type ViewQuery } from './machine-view.mjs';
import { termsVersion } from '../web/services-terms.js';

type Machine = {
  list(): Promise<{ name: string; services: { state: string }[] }[]>;
  start(name: string): Promise<void>;
  stop(name: string): Promise<void>;
};
type Options = {
  dir: string;
  owner(): string | undefined;
  consent(): boolean;
  bind?(subject?: string, session?: string): Promise<void>;
  /** `terms`: the version of the services terms the owner was shown. */
  agree?(terms?: string): Promise<void>;
  name(): string;
  profile?(): unknown;
  allowFleet?(role?: FleetRole): void;
  setRole?(role: FleetRole): Promise<void>;
  /** The role this machine takes when it joins a fleet. Nobody is asked. */
  pickRole?(): FleetRole | undefined;
  changed?(): void;
  store: Machine;
  /** The owner's own Tubs Desktop: the dashboard, files and terminals. */
  desktop?: Pick<DesktopLink, 'serve' | 'end'>;
  /** Status, usage and logs for the owner's own Desktop. */
  view?(query: ViewQuery): Promise<MachineView>;
  activity?: Pick<Activity, 'add'>;
  localPort?: number; // disposable loopback harness only
};
type Directory = { coordination?: { role: FleetRole; grant: string }; sub: string; key: string; connect: boolean; id?: string; retiring?: boolean };
type Grant = { sub: string; id: string; hash: string; grant: string };
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

async function load<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new TubError(409, 'Check the local Connect settings.');
  }
}
async function save(file: string, data: object) {
  const tmp = file + '.' + secret();
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
}

export class RemoteDashboard {
  private opts: Options;
  private base: string;
  private directory: string;
  private file: string;
  private grant?: Grant;
  private pendingDisable?: Grant;
  private disabling = false;
  private nextDisable = 0;
  private socket?: WebSocket;
  private ready = false;
  private checking = false;
  private advertising = false;
  private nextPresence = 0;
  private publishedName?: string;
  private publishedOwner?: string;
  private changing = false;
  private retry = 0;
  private last = 0;
  private recent = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private tunnels = new Set<Socket>();

  constructor(opts: Options) {
    this.opts = opts;
    this.base = opts.localPort ? 'http://127.0.0.1:' + opts.localPort : 'https://dash.tubs.dev';
    this.directory = path.join(opts.dir, 'directory.json');
    this.file = path.join(opts.dir, 'remote-dashboard.json');
  }
  async init() {
    this.grant = this.pendingDisable = undefined;
    const saved = await load<Grant & { revoked?: boolean }>(this.file);
    if (saved && typeof saved.sub === 'string' && /^i_[a-z2-7]{20}$/.test(saved.id) &&
        /^[\w-]{43}$/.test(saved.grant) && /^[a-f0-9]{64}$/.test(saved.hash)) {
      if (saved.revoked) this.pendingDisable = saved;
      else this.grant = saved;
    }
    if (!this.grant) await this.endDesktop();
    // Previous releases tied an explicit Connect opt-in to the dashboard
    // sign-in. Preserve that same account through a later login change, but
    // never infer consent or ownership from a directory key alone.
    if (this.opts.bind) {
      const entry = await load<Directory>(this.directory);
      if (entry?.connect === true && !entry.retiring && entry.sub && entry.sub === this.opts.owner() &&
          this.opts.consent() && /^tub_[\w-]{43}$/.test(entry.key)) {
        await this.opts.bind(entry.sub);
        const g = this.grant ?? this.pendingDisable;
        if (!entry.id && g?.sub === entry.sub && g.hash === digest(entry.key))
          await save(this.directory, { ...entry, id: g.id });
      }
    }
    this.timer = setInterval(() => void this.tick(), 500).unref();
    await this.tick();
  }
  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.disconnect();
    for (const tunnel of this.tunnels) tunnel.terminate();
  }
  // Without the owner's approval nothing opened by it stays.
  /** Remote control is approved, running and still the owner's choice. */
  get controlled(): boolean {
    const g = this.grant;
    return !!g && !!this.timer && this.opts.owner() === g.sub && this.opts.consent();
  }
  private async endDesktop() {
    for (const tunnel of this.tunnels) tunnel.terminate();
    await this.opts.desktop?.end();
  }
  // Connect has checked the account and the app, and waits for this machine
  // to come back with the ticket. It never learns an address to connect to.
  private dial(g: Grant, ticket: string) {
    if (this.tunnels.size >= 8) return;
    const ws = new Socket(this.base.replace(/^http/, 'ws') + '/device/tunnel', {
      headers: { authorization: 'Tubs ' + ticket }, followRedirects: false, maxPayload: 1 << 20,
      perMessageDeflate: false, handshakeTimeout: 9000,
    });
    this.tunnels.add(ws);
    let seen = Date.now();
    const watch = setInterval(() => { if (Date.now() - seen > 60000) ws.terminate(); }, 10000).unref();
    ws.on('ping', () => { seen = Date.now(); });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => { clearInterval(watch); this.tunnels.delete(ws); });
    ws.on('open', () => {
      if (this.grant !== g || !this.timer || this.opts.owner() !== g.sub || !this.opts.consent()) return ws.terminate();
      this.opts.desktop!.serve(ws, { sub: g.sub, via: 'connect' });
    });
  }
  private disconnect() {
    this.ready = false;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }
  // Desktop can join an authenticated direct address to a portal entry
  // without matching on a name or disclosing the Connect key.
  async fleetCredentials(): Promise<Approval | undefined> {
    const d = await load<Directory>(this.directory);
    const c = d?.coordination;
    if (d && d.connect && !d.retiring && this.opts.consent() && this.opts.owner() === d.sub && c && isRole(c.role) &&
        /^[\w-]{43}$/.test(c.grant) && /^tub_[\w-]{43}$/.test(d.key) && d.id && /^i_[a-z2-7]{20}$/.test(d.id))
      return { key: d.key, sub: d.sub, id: d.id, role: c.role, grant: c.grant, base: this.base };
  }
  async directoryId() {
    const d = await load<Directory>(this.directory).catch(() => undefined);
    if (d?.connect && d.sub === this.opts.owner() && this.opts.consent() && d.id && /^i_[a-z2-7]{20}$/.test(d.id))
      return d.id;
    if (this.grant && await this.credentials(this.grant).catch(() => undefined)) return this.grant?.id;
  }
  status() {
    return { enabled: !!this.grant, online: this.ready, localPort: this.opts.localPort };
  }
  private async configure(action: 'enable' | 'disable' | 'join' | 'hide' | 'presence', key: string, input: object) {
    const r = await fetch(this.base + '/device/' + action, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }).catch(() => { throw new TubError(503, 'Could not reach Remote Dashboard.'); });
    if (!r.ok) {
      if (action === 'presence' && (r.status === 401 || r.status === 403)) throw new TubError(403, 'Connect disabled.');
      if (action === 'hide' && r.status === 401) return '';
      // A missing or superseded grant is already disabled.
      if (action === 'disable' && r.status === 403) return '';
      throw new TubError(409, 'Check Connect and get a new approval from the linked owner.');
    }
    const { id } = await r.json();
    if (typeof id !== 'string' || !/^i_[a-z2-7]{20}$/.test(id)) throw new TubError(502, 'Check Remote Dashboard.');
    return id;
  }
  async approve(input: { scope: 'show' | 'manage'; agree: boolean; terms?: string; role?: FleetRole; view?: boolean; session?: string }, sub: string, accessToken: string) {
    const current = await this.connection();
    const id = current.subject === sub ? current.id : undefined;
    if (current.connected && !current.id) throw new TubError(409, 'Wait for this machine to reconnect to Fleet.');
    // A machine that has a role in this fleet keeps it.
    const role = input.role ?? (current.role ? undefined : this.opts.pickRole?.());
    const r = await fetch(this.base + '/v1/fleet/approvals', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json' },
      body: JSON.stringify({ scope: input.scope, instance: id ?? null, recover: true, role }),
    }).catch(() => { throw new TubError(503, 'Could not reach Shebang Connect.'); });
    if (!r.ok) throw new TubError(403, 'Sign in with the linked Shebang account.');
    const result = await r.json();
    if (!sub || result.sub !== sub) throw new TubError(403, 'Check the Shebang account.');
    await this.connect({ scope: input.scope, agree: input.agree, code: result.code, sub, role, view: input.view,
      ...(input.terms ? { terms: input.terms } : {}) }, input.session);
  }

  async connection() {
    const entry = await load<Directory>(this.directory);
    const id = await this.directoryId();
    const owner = this.opts.owner();
    const linked = entry?.sub === owner || !owner;
    // A legacy, opted-in entry can be waiting for its first presence
    // reply. Keep Disconnect available even offline, without making up an ID.
    const connected = !!id || !!(entry?.connect && !entry.retiring && owner && entry.sub === owner &&
      this.opts.consent() && /^tub_[\w-]{43}$/.test(entry.key));
    return { connected, ...(this.opts.setRole ? { leaderAvailable: true } : {}), ...(connected && entry?.coordination ? { role: entry.coordination.role } : {}), id: linked ? id ?? entry?.id : undefined, subject: owner ?? entry?.sub, bound: !!owner,
      enabled: !!id && !!this.grant, online: !!id && this.ready,
      ...(this.opts.view ? { viewAvailable: true, view: !!id && !!this.grant } : {}),
      ...(this.opts.desktop ? { fullAvailable: true, full: !!id && !!this.grant } : {}),
      // Desktop sends the version of the terms it showed only to a tubd that asks with this.
      agreed: this.opts.consent(), terms: termsVersion, retiring: !!entry?.retiring };
  }

  // A short-lived, scope-specific approval proves who asked. The machine
  // never receives a Desktop bearer and the account gets no login method.
  // `session` is the owner who asked, for an instance with several.
  async connect(input: Record<string, unknown>, session?: string) {
    if (this.changing) throw new TubError(409, 'Another change is in progress.');
    const { scope, sub, code, agree, role, view, terms } = input;
    if (scope === 'revoke' && Object.keys(input).length === 1) {
      await this.change({ enabled: false });
      return this.connection();
    }
    this.changing = true;
    try {
      const entry = await load<Directory>(this.directory);
      if (scope === 'hide' && Object.keys(input).length === 1) {
        await this.hide(entry);
      } else {
        if ((scope !== 'show' && scope !== 'manage') || typeof sub !== 'string' || !sub.trim() || sub.length > 256 ||
            typeof code !== 'string' || !/^[\w-]{43}$/.test(code) ||
            (role !== undefined && !isRole(role)) || (view !== undefined && (typeof view !== 'boolean' || view && scope !== 'manage')) ||
            (terms !== undefined && (typeof terms !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(terms))) || Object.keys(input).some(k => !['scope', 'code', 'sub', 'agree', 'role', 'view', 'terms'].includes(k)))
          throw new TubError(400, 'Approve this machine from your Shebang account.');
        this.opts.allowFleet?.(role);
        const previouslyAgreed = this.opts.consent();
        const owner = this.opts.owner();
        if ((owner && owner !== sub) || (!owner && !this.opts.bind))
          throw new TubError(403, 'Use the account linked to this machine.');
        if (!this.opts.consent() && (agree !== true || !this.opts.agree))
          throw new TubError(403, 'Agree to Shebang services to turn on Connect.');
        if (entry?.retiring || (entry?.connect && entry.sub !== sub))
          throw new TubError(409, 'Disconnect the previous account first.');
        const current = entry?.sub === sub ? entry : undefined;
        if (current && !/^tub_[\w-]{43}$/.test(current.key))
          throw new TubError(409, 'Check the local Connect settings.');
        const key = current?.key ?? 'tub_' + secret();
        const grant = scope === 'manage' ? secret() : undefined;
        const name = this.opts.name();
        const coordination = role ? { role, grant: secret() } : current?.coordination;
        const id = await this.configure('join', key, { name, sub, scope, grant, code, role,
          ...(role ? { coordination: coordination!.grant, profile: profile(this.opts.profile?.()) } : {}) });
        try {
          // The portal verifies the instance key and may reserve a fresh
          // ID only if the old directory record has been pruned.
          if (owner !== this.opts.owner())
            throw new TubError(409, 'The owner or machine changed.');
          if (previouslyAgreed && !this.opts.consent()) throw new TubError(409, 'Consent was withdrawn.');
          if (!previouslyAgreed && agree === true) await this.opts.agree?.(terms);
          await this.opts.bind?.(sub, session);
          if (this.opts.owner() !== sub || !this.opts.consent()) throw new TubError(409, 'Check this machine’s owner.');
          if (role) await this.opts.setRole?.(role);
          const next = { ...current, sub, key, id, connect: true, retiring: undefined, coordination };
          if (entry) await save(this.directory, next);
          else await writeFile(this.directory, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
          this.disconnect();
          this.grant = this.pendingDisable = undefined;
          if (grant) {
            const g: Grant = { sub, id, hash: digest(key), grant };
            await save(this.file, g);
            this.grant = g;
          } else {
            await rm(this.file, { force: true });
            await this.endDesktop();
          }
          this.retry = 0;
          this.nextPresence = Date.now() + 90000;
          this.publishedName = name;
          this.publishedOwner = sub;
        } catch (error) {
          await this.configure('hide', key, {}).catch(() => {});
          throw error;
        }
      }
    } finally { this.changing = false; this.opts.changed?.(); }
    await this.tick();
    return this.connection();
  }

  private async hide(entry?: Directory) {
    // Stop locally before contacting the service. An offline disconnect
    // remains pending on disk, never an instruction to re-enroll.
    this.grant = this.pendingDisable = undefined;
    this.disconnect();
    await this.endDesktop();
    if (entry) await save(this.directory, { ...entry, coordination: undefined, connect: false, retiring: true });
    await rm(this.file, { force: true });
    await this.opts.bind?.();
    if (!entry) return;
    try {
      const id = await this.configure('hide', entry.key, {});
      if (!id) await rm(this.directory, { force: true });
      else await save(this.directory, { ...entry, coordination: undefined, connect: false, retiring: undefined });
    } catch { this.nextPresence = Date.now() + 15000; }
  }

  private async announce() {
    if (this.advertising || this.changing || !this.timer || Date.now() < this.nextPresence) return;
    this.advertising = true;
    this.nextPresence = Date.now() + 15000;
    try {
      const entry = await load<Directory>(this.directory);
      if (!entry || this.changing || !this.timer) return;
      if (entry.retiring || (entry.connect && (entry.sub !== this.opts.owner() || !this.opts.consent()))) {
        await this.connect({ scope: 'hide' });
        return;
      }
      if (!entry.connect || !/^tub_[\w-]{43}$/.test(entry.key)) return;
      const name = this.opts.name();
      try {
        const id = await this.configure('presence', entry.key, { name, ...(entry.coordination ? {
          coordination: entry.coordination.grant, profile: profile(this.opts.profile?.()) ?? null,
        } : {}) });
        if (entry.id && id !== entry.id) throw new TubError(403, 'The machine changed.');
        // Older, visible-only entries can lack a cached ID. Use the
        // authenticated presence reply, never a name or a new registration.
        if (!entry.id && this.timer && !this.changing) {
          this.changing = true;
          try {
            const current = await load<Directory>(this.directory);
            if (current?.key === entry.key && current.connect && !current.id && !current.retiring &&
                current.sub === this.opts.owner() && this.opts.consent()) await save(this.directory, { ...current, id });
          } finally { this.changing = false; }
        }
        this.nextPresence = Date.now() + 90000;
        this.publishedName = name;
        this.publishedOwner = entry.sub;
      } catch (error) {
        if (error instanceof TubError && error.status === 403 && !this.changing &&
            (await load<Directory>(this.directory))?.key === entry.key) await this.connect({ scope: 'hide' });
      }
    } catch { /* A failed heartbeat never prevents local use. */ }
    finally { this.advertising = false; }
  }

  // Persist revocation before contacting the portal. An old disable can only
  // revoke its original grant. The portal compares it even if a newer join
  // overtakes us, and we must never remove that newer grant's local file.
  private async retireGrant() {
    const g = this.pendingDisable;
    if (!g || this.disabling || this.changing || !this.timer || Date.now() < this.nextDisable) return;
    this.disabling = true;
    this.nextDisable = Date.now() + 15000;
    try {
      const entry = await load<Directory>(this.directory);
      if (typeof entry?.key === 'string' && digest(entry.key) === g.hash)
        await this.configure('disable', entry.key, { grant: g.grant });
      if (this.pendingDisable !== g || this.changing || !this.timer) return;
      this.changing = true;
      try {
        await rm(this.file, { force: true });
        this.pendingDisable = undefined;
      } finally { this.changing = false; }
    } catch { /* Retry after an outage, including after a restart. */ }
    finally { this.disabling = false; }
  }

  async change(input: Record<string, unknown>) {
    if (this.changing) throw new TubError(409, 'Another change is in progress.');
    this.changing = true;
    try {
      if (Object.keys(input).some(k => k !== 'enabled' && k !== 'code')) throw new TubError(400, 'Invalid setting.');
      if (input.enabled === false) {
        const g = this.grant;
        if (g) {
          await save(this.file, { ...g, revoked: true });
          this.pendingDisable = g;
          this.nextDisable = 0;
          this.grant = undefined;
        }
        this.disconnect();
        await this.endDesktop();
      } else {
        if (input.enabled !== true || typeof input.code !== 'string' || !/^[\w-]{43}$/.test(input.code))
          throw new TubError(400, 'Enter the one-time approval.');
        const sub = this.opts.owner();
        if (!sub || !this.opts.consent()) throw new TubError(403, 'Link your Shebang account and agree to Shebang services first.');
        const entry = await load<Directory>(this.directory);
        if (entry && (entry.sub !== sub || entry.connect !== true || !/^tub_[\w-]{43}$/.test(entry.key)))
          throw new TubError(409, 'Check Shebang Connect for this owner.');
        const key = entry?.key ?? 'tub_' + secret();
        const grant = secret();
        const id = await this.configure('enable', key, { name: this.opts.name(), sub, grant, code: input.code });
        if (sub !== this.opts.owner() || !this.opts.consent() || (entry?.id && id !== entry.id))
          throw new TubError(409, 'The owner or Connect settings changed.');
        const g = { sub, id, hash: digest(key), grant };
        try {
          await this.opts.bind?.(sub);
          if (this.opts.owner() !== sub || !this.opts.consent()) throw new TubError(409, 'Check this machine’s owner.');
          if (!entry) {
            // Another Connect operation must never lose its directory key.
            await writeFile(this.directory, JSON.stringify({ sub, key, id, connect: true }), { flag: 'wx', mode: 0o600 });
          } else if (!entry.id) await save(this.directory, { ...entry, id });
          await save(this.file, g);
        } catch (error) {
          await this.configure('disable', key, { grant }).catch(() => {});
          throw error;
        }
        this.disconnect();
        this.pendingDisable = undefined;
        this.grant = g;
        this.retry = 0;
      }
    } finally { this.changing = false; }
    await this.retireGrant();
    await this.tick();
    return this.status();
  }

  private async credentials(g: Grant) {
    const entry = await load<Directory>(this.directory);
    if (g === this.grant && this.timer && entry?.connect === true && entry.sub === g.sub &&
        (!entry.id || entry.id === g.id) && this.opts.owner() === g.sub && this.opts.consent() &&
        typeof entry.key === 'string' && digest(entry.key) === g.hash) return entry.key;
  }
  private async tick() {
    if (this.publishedName && (this.publishedName !== this.opts.name() ||
        this.publishedOwner !== this.opts.owner() || !this.opts.consent())) {
      this.publishedName = this.publishedOwner = undefined;
      this.nextPresence = 0;
    }
    if (this.pendingDisable) void this.retireGrant();
    if (this.opts.bind) void this.announce();
    const g = this.grant;
    if (!g || this.checking || this.changing || !this.timer) return;
    this.checking = true;
    try {
      const key = await this.credentials(g);
      if (this.grant !== g || this.changing || !this.timer) return;
      if (!key) return await this.change({ enabled: false });
      if (this.socket && Date.now() - this.last > 15000) this.disconnect();
      if (this.socket || Date.now() < this.retry) return;
      this.retry = Date.now() + 3000;
      const socket = new WebSocket(this.base.replace(/^http/, 'ws') + '/device');
      this.socket = socket;
      this.last = Date.now();
      socket.onopen = () => {
        if (this.socket === socket && this.opts.owner() === g.sub && this.opts.consent())
          socket.send(JSON.stringify({ key, id: g.id, sub: g.sub, grant: g.grant, ...(this.opts.view ? { view: true } : {}), ...(this.opts.desktop ? { full: true } : {}) }));
        else socket.close();
      };
      socket.onclose = e => {
        if (this.socket !== socket) return;
        this.socket = undefined;
        this.ready = false;
        if (e.code === 4003 && !this.changing) void this.change({ enabled: false }).catch(() => {});
      };
      socket.onerror = () => {
        // Node can synchronously raise an error when close() interrupts a
        // handshake. Never re-enter close() on the failing socket.
        if (this.socket === socket) {
          this.socket = undefined;
          this.ready = false;
        }
        if (socket.readyState === WebSocket.OPEN) socket.close();
      };
      socket.onmessage = e => {
        if (this.socket !== socket) return;
        this.last = Date.now();
        void this.receive(socket, g, e.data).catch(() => socket.close());
      };
    } catch { this.disconnect(); }
    finally { this.checking = false; }
  }

  private async receive(socket: WebSocket, g: Grant, data: string) {
    if (typeof data !== 'string' || data.length > 2048) return socket.close();
    const m = JSON.parse(data);
    if (m.ping === true) return;
    if (m.id !== g.id || m.sub !== g.sub) return socket.close();
    if (m.ready === true) { this.ready = true; return; }
    const { request, name, op, expires, ticket } = m;
    const query = op === 'view' ? viewQuery(m.query) : undefined;
    const valid = () => this.socket === socket && this.ready && this.grant === g &&
      this.opts.owner() === g.sub && this.opts.consent() && socket.readyState === WebSocket.OPEN &&
      Number.isSafeInteger(expires) && expires > Date.now() && expires <= Date.now() + 35000;
    if (!valid() || typeof request !== 'string' || !/^[\w-]{43}$/.test(request) ||
      !['list', 'start', 'stop', 'restart', 'view', 'tunnel'].includes(op) || (op === 'view' && !this.opts.view) ||
      (op === 'tunnel' ? !this.opts.desktop || name !== undefined || !/^[\w-]{43}$/.test(ticket) : ticket !== undefined) || (op === 'view' ? !query || name !== undefined : m.query !== undefined) ||
      (['start', 'stop', 'restart'].includes(op) && (typeof name !== 'string' || !TUB_NAME.test(name))) ||
      Object.keys(m).some(k => !['request', 'name', 'op', 'query', 'ticket', 'expires', 'id', 'sub'].includes(k))) return socket.close();
    const started = Date.now();
    for (const [id, end] of this.recent) if (end <= started) this.recent.delete(id);
    if (this.recent.has(request) || this.recent.size >= 1024) return socket.close();
    this.recent.set(request, expires);
    if (!(await this.credentials(g)) || !valid()) return socket.close();
    if (op === 'tunnel') return this.dial(g, ticket);
    try {
      if (query) {
        const view = await this.opts.view!(query);
        if (await this.credentials(g) && valid()) socket.send(JSON.stringify({ request, view }));
        return;
      }
      if (op !== 'list') {
        let ok = false;
        try {
          if (op !== 'start') await this.opts.store.stop(name);
          if (op !== 'stop') await this.opts.store.start(name);
          ok = true;
        } finally {
          await this.opts.activity?.add({ actor: 'owner', tub: name, summary: `Remote Dashboard · ${op} ${name}`, ok, ms: Date.now() - started });
        }
      }
      if (!valid()) return;
      const tubs = (await this.opts.store.list()).map(t => ({
        name: t.name, state: t.services.some(s => s.state === 'running') ? 'running' : 'stopped',
      }));
      if (await this.credentials(g) && valid()) socket.send(JSON.stringify({ request, tubs }));
    } catch {
      if (valid()) socket.send(JSON.stringify({ request, error: true }));
    }
  }
}
