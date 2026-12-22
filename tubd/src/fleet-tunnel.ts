// One already published tub per connection. The leader gives Caddy a
// private Unix socket. Paired machines open outbound HTTPS connections for
// that socket only. No peer chooses a destination host, path, port or key.
import { createHash } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, createWebSocketStream } from 'ws';
import { TUB_NAME } from './meta.ts';
import { requireFleet, secret, token, uuid, machineId, origin } from './fleet-data.ts';

type Route = { hostname: string; socket: string; proof: string };
type Grant = { member: string; name: string; server: string; expires: number };
type Session = Omit<Grant, 'expires'> & {
  control: WebSocket; listener: Server; last: number; route: Route; clients: Set<Socket>;
};
type Dial = { session: Session; socket: Socket };
type Options = {
  dir: string;
  endpoint(): Promise<{ domain: string; server: string } | undefined>;
  authorized(member: string): Promise<boolean>;
  apply(routes: Route[]): Promise<void>;
};

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const prefix = (member: string, name: string) => 'fleet-' + name + '-' + hash(member).slice(0, 16);
export const tunnelPath = '/fleet/v1/proxy';

function bridge(ws: WebSocket, socket: Socket) {
  const stream = createWebSocketStream(ws);
  const close = () => { socket.destroy(); stream.destroy(); ws.terminate(); };
  socket.on('error', close).on('close', close);
  stream.on('error', close).on('close', close);
  socket.pipe(stream).pipe(socket);
}

export class FleetHost {
  private opts: Options;
  private root: string;
  private ws = new WebSocketServer({ noServer: true, maxPayload: 1 << 20, perMessageDeflate: false });
  private sessions = new Map<string, Session>();
  private waiting = new Map<string, Dial>();
  private grants = new Map<string, Grant>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private retry = false;
  constructor(opts: Options) {
    this.opts = opts;
    this.root = join(opts.dir, 'caddy', 'etc');
  }
  private serial(fn: () => Promise<void>) {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => {});
    return next;
  }
  private async update() {
    this.retry = true;
    await this.opts.apply(Array.from(this.sessions.values(), s => s.route));
    this.retry = false;
  }
  async issue(member: string, name: string, server: string) {
    requireFleet(TUB_NAME.test(name) && (uuid.test(member) || machineId.test(member)));
    requireFleet(!this.closed && this.grants.size < 128 && await this.opts.authorized(member) &&
      (await this.opts.endpoint())?.server === server, 'Check your leader’s web proxy.', 403);
    const ticket = secret();
    this.grants.set(ticket, { member, name, server, expires: Date.now() + 20000 });
    return ticket;
  }
  async accept(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const ticket = /^Tubs ([\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!ticket || this.closed || req.method !== 'GET' || req.url !== tunnelPath ||
        req.headers.cookie || req.headers.origin || req.headers['sec-websocket-protocol']) return false;
    const pending = this.waiting.get(ticket);
    const grant = this.grants.get(ticket);
    this.waiting.delete(ticket);
    this.grants.delete(ticket);
    if (pending) {
      const { socket: client, session } = pending;
      if (!await this.opts.authorized(session.member).catch(() => false) ||
          client.destroyed || session.control.readyState !== WebSocket.OPEN ||
          this.sessions.get(session.route.hostname) !== session) {
        client.destroy();
        return false;
      }
      this.ws.handleUpgrade(req, socket, head, ws => {
        client.setTimeout(0);
        bridge(ws, client);
      });
      return true;
    }
    if (!grant || grant.expires <= Date.now() || !await this.opts.authorized(grant.member)) return false;
    const endpoint = await this.opts.endpoint();
    if (!endpoint || endpoint.server !== grant.server || this.closed) return false;
    this.ws.handleUpgrade(req, socket, head, control => {
      control.on('error', () => control.terminate());
      void this.serial(() => this.attach(grant, endpoint.domain, control)).catch(() => control.terminate());
    });
    return true;
  }
  private async attach(grant: Grant, domain: string, control: WebSocket) {
    const { name, member, server } = grant;
    const hostname = prefix(member, name) + '.' + domain;
    if (this.closed || control.readyState !== WebSocket.OPEN || this.sessions.size >= 64 ||
        this.sessions.has(hostname) || !await this.opts.authorized(member)) return control.terminate();
    const route = { hostname, socket: 'fleet-' + hash(hostname).slice(0, 24) + '.sock', proof: secret() };
    const path = join(this.root, route.socket);
    requireFleet(Buffer.byteLength(path) < 108, 'The local proxy folder path is too long.');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await rm(path, { force: true });
    const listener = createServer({ pauseOnConnect: true }, client => this.dial(session, client));
    listener.maxConnections = 32;
    const session: Session = { control, member, name, server, route, listener, last: Date.now(), clients: new Set() };
    this.sessions.set(hostname, session);
    control.on('message', () => control.terminate());
    control.on('pong', () => { session.last = Date.now(); });
    const drop = () => void this.serial(() => this.remove(session)).catch(() => {});
    control.on('close', drop);
    try {
      await new Promise<void>((resolve, reject) => {
        listener.on('error', error => { reject(error); control.terminate(); });
        listener.listen(path, () => resolve());
      });
      if (this.closed || control.readyState !== WebSocket.OPEN) return this.remove(session);
      await this.update();
      control.send(JSON.stringify({ ready: hostname, proof: route.proof }));
    } catch { await this.remove(session); }
  }
  private async remove(session: Session) {
    const { control, route, listener, clients } = session;
    if (this.sessions.get(route.hostname) !== session) return;
    this.sessions.delete(route.hostname);
    control.terminate();
    for (const socket of clients) socket.destroy();
    if (listener.listening) await new Promise<void>(resolve => listener.close(() => resolve()));
    await this.update();
  }
  private dial(session: Session, socket: Socket) {
    socket.on('error', () => socket.destroy());
    if (session.control.readyState !== WebSocket.OPEN || this.waiting.size >= 256 ||
        this.sessions.get(session.route.hostname) !== session) return void socket.destroy();
    session.clients.add(socket);
    const ticket = secret();
    socket.once('close', () => {
      this.waiting.delete(ticket);
      session.clients.delete(socket);
    });
    socket.setTimeout(10000, () => socket.destroy());
    this.waiting.set(ticket, { session, socket });
    session.control.send(JSON.stringify({ dial: ticket }));
  }
  async tick() {
    for (const [id, grant] of this.grants) if (grant.expires <= Date.now()) this.grants.delete(id);
    if (this.retry) await this.serial(() => this.update()).catch(() => {});
    if (!this.sessions.size) return;
    const endpoint = await this.opts.endpoint().catch(() => undefined);
    for (const s of this.sessions.values()) {
      if (endpoint?.server !== s.server || !s.route.hostname.endsWith('.' + endpoint.domain) ||
          Date.now() - s.last > 45000 || !await this.opts.authorized(s.member).catch(() => false))
        s.control.terminate();
      else if (s.control.readyState === WebSocket.OPEN) s.control.ping();
    }
  }
  async close() {
    this.closed = true;
    this.grants.clear();
    await this.serial(async () => {
      for (const s of [...this.sessions.values()]) await this.remove(s).catch(() => {});
    });
    this.ws.close();
  }
}

export type Link = {
  close(): void;
  url?: string;
  healthy(): Promise<boolean>;
};
type Client = {
  member: string; name: string; server: string; ticket: string;
  open(): Promise<Socket | undefined>;
  ended(): void;
};

// A response on the new domain must prove it is this live proxy, including
// ordinary TLS validation. Until then links use the existing public URL.
export function publish(options: Client): Link {
  const endpoint = origin(options.server).replace(/^https:/, 'wss:') + tunnelPath;
  const active = new Set<WebSocket>();
  function connect(ticket: string) {
    requireFleet(token.test(ticket));
    const ws = new WebSocket(endpoint, {
      headers: { authorization: 'Tubs ' + ticket }, followRedirects: false,
      maxPayload: 1 << 20, perMessageDeflate: false, handshakeTimeout: 9000,
    });
    active.add(ws);
    ws.on('close', () => active.delete(ws));
    ws.on('error', () => ws.terminate());
    return ws;
  }
  const control = connect(options.ticket);
  let last = Date.now(), address = '', proof = '', open = true, opening = 0;
  const close = () => {
    if (!open) return;
    open = false;
    for (const ws of active) ws.terminate();
    options.ended();
  };
  control.on('close', close);
  control.on('ping', () => { last = Date.now(); });
  control.on('message', (raw, binary) => {
    if (binary || !Buffer.isBuffer(raw) || raw.length > 1024) return close();
    try {
      const { ready, dial, proof: challenge } = JSON.parse(raw.toString());
      if (!address) {
        requireFleet(typeof ready === 'string' && ready.startsWith(prefix(options.member, options.name) + '.') &&
          typeof challenge === 'string' && token.test(challenge));
        requireFleet(origin('https://' + ready) === 'https://' + ready);
        proof = challenge;
        address = 'https://' + ready;
        return;
      }
      requireFleet(typeof dial === 'string' && token.test(dial));
      if (active.size + opening > 32) return;
      opening++;
      void options.open().then(socket => {
        if (!socket) return close();
        if (!open) return void socket.destroy();
        socket.on('error', () => socket.destroy());
        const ws = connect(dial);
        ws.once('open', () => socket.destroyed ? ws.terminate() : bridge(ws, socket));
        ws.once('close', () => socket.destroy());
        socket.once('close', () => ws.terminate());
      }).catch(close).finally(() => { opening--; });
    } catch { close(); }
  });
  const result: Link = {
    close,
    async healthy() {
      if (!open || Date.now() - last > 45000) { close(); return false; }
      if (!address) return false;
      const response = await fetch(address + '/.well-known/tubs-fleet', {
        redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(4000), cache: 'no-store',
      }).catch(() => undefined);
      await response?.body?.cancel();
      const ok = open && response?.status === 204 && response.headers.get('x-tubs-fleet') === proof;
      result.url = ok ? address : undefined;
      return ok;
    },
  };
  return result;
}
