// Full remote control for the owner's own Tubs Desktop. Each link is one
// encrypted connection that carries ordinary requests to this server, so a
// distant Desktop has the same dashboard, files and terminals as a local one.
//
// A link arrives in one of two ways:
//   connect  the machine dials out to Shebang Connect, which has checked the
//            linked account and that the caller is Tubs Desktop
//   direct   Desktop reaches this machine's own address and proves, with a key
//            both sides derive from its session, that they know each other
//
// A link by itself opens nothing. Every request still needs a session, and
// only a Connect link can ask for one. Turning off remote control ends both.
import { once } from 'node:events';
import http2, { type ServerHttp2Session } from 'node:http2';
import type { IncomingMessage, Server } from 'node:http';
import net from 'node:net';
import { Duplex } from 'node:stream';
import tls, { type TLSSocket } from 'node:tls';
import { WebSocketServer, createWebSocketStream, type WebSocket } from 'ws';
import type { Auth } from './auth.ts';

export const linkPath = '/v1/desktop/link';
export type Peer = { sub: string; via: 'connect' | 'direct'; session?: string };
type Link = { peer: Peer; end(): void; check(): void };
type Options = {
  auth: Pick<Auth, 'linkKey' | 'linkActive' | 'openLinkSession' | 'extendLinkSession' | 'endLinkSessions'>;
  /** Where this machine can be reached without Connect. */
  addresses(): (string | undefined)[];
};
const maxLinks = 24, maxStreams = 128;

// The bytes of one connection, inside one HTTP/2 stream.
class Pipe extends Duplex {
  private stream: Duplex & { close(code?: number): void };
  private waiting?: (error?: Error | null) => void;
  constructor(stream: Duplex & { close(code?: number): void }) {
    super({ allowHalfOpen: true });
    this.stream = stream;
    // node:http lets go of a socket after some answers. One that breaks later
    // must not take the whole process with it.
    this.on('error', () => {});
    let ended = false;
    stream.on('data', data => { if (!this.destroyed && !this.push(data)) stream.pause(); });
    stream.on('end', () => { ended = true; this.push(null); });
    stream.on('drain', () => this.written());
    stream.on('error', () => this.destroy());
    // What has arrived is still read. Only a cut connection drops it.
    stream.on('close', () => {
      this.written(Error('The link closed.'));
      if (!ended) this.destroy();
    });
  }
  private written(error?: Error) {
    const done = this.waiting;
    this.waiting = undefined;
    done?.(error);
  }
  override _read() { this.stream.resume(); }
  override _write(data: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    if (this.stream.destroyed) return done(Error('The link closed.'));
    if (this.stream.write(data)) done();
    else this.waiting = done;
  }
  override _final(done: () => void) { this.stream.end(() => done()); }
  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    // One that was cut short is cancelled. Unread data would keep it open.
    if (!this.stream.destroyed) this.stream.resume().close(this.writableFinished ? 0 : http2.constants.NGHTTP2_CANCEL);
    this.written(Error('The link closed.'));
    done(error);
  }
  setTimeout() { return this; }
}

function bytes(ws: WebSocket): Duplex {
  const stream = createWebSocketStream(ws);
  stream.on('error', () => ws.terminate());
  // One that was cut while its reader was busy would never say so itself.
  ws.on('close', () => stream.destroy());
  return stream;
}

// Node's TLS and HTTP/2 can stop the whole process with an internal assertion
// when they run on anything but a real socket and that ends while they are
// writing (js_stream_socket). A WebSocket is no real socket, so they get two
// ends of a connection that never leaves this process. Reading from it also
// gives pieces of at most 64 KB. Desktop and Connect take small messages only,
// so that no single one can fill their memory.
async function onSocket(stream: Duplex): Promise<net.Socket> {
  const server = net.createServer({ noDelay: true });
  let near: net.Socket | undefined, far: net.Socket | undefined;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const signal = AbortSignal.timeout(5000);
    const met = once(server, 'connection', { signal }) as Promise<[net.Socket]>;
    near = net.connect({ port: (server.address() as net.AddressInfo).port, host: '127.0.0.1', noDelay: true });
    [[far]] = await Promise.all([met, once(near, 'connect', { signal })]);
    // Nobody else on this machine may take the other end.
    if (far.remotePort !== near.localPort || stream.destroyed) throw Error('The link closed.');
  } catch (error) {
    near?.destroy();
    far?.destroy();
    throw error;
  } finally { server.close(); }
  // All three go at once. What reads the near end may be too busy to notice
  // by itself that the other one is gone.
  const ends = [stream, near, far] as const, close = () => { for (const end of ends) end.destroy(); };
  for (const end of ends) end.on('error', close).on('close', close);
  stream.pipe(far).pipe(stream);
  return near;
}

/** Web origins only, each once. Desktop tries them all at the same time. */
export function linkAddresses(values: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    if (!value || !URL.canParse(value)) continue;
    const { origin, protocol, username, password, hostname } = new URL(value);
    if (['http:', 'https:'].includes(protocol) && !username && !password && !['0.0.0.0', '[::]'].includes(hostname)) out.add(origin);
  }
  return [...out].slice(0, 6);
}

export class DesktopLink {
  private opts: Options;
  private server?: Server;
  private links = new Set<Link>();
  private peers = new WeakMap<object, Peer>();
  private keys = new WeakMap<TLSSocket, Peer>();
  private knocking = 0;
  private ws = new WebSocketServer({ noServer: true, maxPayload: 1 << 20, perMessageDeflate: false });
  private secure = tls.createServer({
    // The key proves both ends. No certificate is involved, which is what
    // lets this work over plain HTTP on a private network.
    ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', handshakeTimeout: 8000,
    pskCallback: (socket, identity) => {
      const found = this.opts.auth.linkKey(identity);
      if (!found) return null;
      this.keys.set(socket, { sub: found.sub, via: 'direct', session: found.session });
      return found.key;
    },
  }, socket => {
    const peer = this.keys.get(socket);
    if (peer) this.open(socket, peer);
    else socket.destroy();
  });
  private timer: NodeJS.Timeout;

  constructor(opts: Options) {
    this.opts = opts;
    this.secure.on('tlsClientError', (_error, socket) => socket.destroy());
    this.timer = setInterval(() => {
      for (const link of this.links) opts.auth.linkActive(link.peer.sub, link.peer.session) ? link.check() : link.end();
    }, 3000).unref();
  }
  /** The server whose requests the links carry. */
  attach(server: Server) { this.server = server; }

  /** A link that Connect has approved. */
  serve(ws: WebSocket, peer: Peer) {
    const stream = bytes(ws);
    if (!this.server || this.links.size >= maxLinks || !this.opts.auth.linkActive(peer.sub, peer.session)) return void stream.destroy();
    // Counted from now on, so that turning off remote control ends it even
    // before it has started.
    const link: Link = { peer, end: () => { this.links.delete(link); stream.destroy(); }, check: () => {} };
    this.links.add(link);
    void onSocket(stream).then(socket => {
      if (!this.links.delete(link)) return void socket.destroy();
      this.open(socket, peer);
    }, link.end);
  }
  private open(stream: Duplex, peer: Peer) {
    const { server } = this;
    if (!server || this.links.size >= maxLinks || !this.opts.auth.linkActive(peer.sub, peer.session)) return void stream.destroy();
    const session: ServerHttp2Session = http2.performServerHandshake(stream, {
      settings: { initialWindowSize: 1 << 20, maxConcurrentStreams: maxStreams, enablePush: false },
    });
    // A laptop that went to sleep leaves its link behind.
    let asked = Date.now(), answered = asked;
    const link: Link = { peer, end: () => { session.destroy(); stream.destroy(); }, check: () => {
      if (answered >= asked && Date.now() - asked > 30000) {
        asked = Date.now();
        session.ping(error => { if (!error) answered = Date.now(); });
      } else if (answered < asked && Date.now() - asked > 90000) link.end();
    } };
    this.links.add(link);
    const closed = () => { this.links.delete(link); link.end(); };
    session.on('error', closed).on('close', closed);
    stream.on('error', closed).on('close', closed);
    session.on('stream', (request, headers) => {
      request.on('error', () => {});
      if (headers[':method'] !== 'CONNECT') return request.close();
      request.respond({ ':status': 200 });
      const socket = new Pipe(request);
      this.peers.set(socket, peer);
      server.emit('connection', socket);
    });
  }

  /** Desktop at this machine's own address. False refuses the request. */
  accept(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    if (req.method !== 'GET' || req.headers.origin || req.headers.cookie || this.knocking >= 16 || !this.opts.auth.linkActive()) return false;
    // A slot for the handshake only, so a stranger can't use them all up for long.
    this.knocking++;
    let waiting = true;
    const settled = () => { if (waiting) this.knocking--; waiting = false; };
    setTimeout(settled, 8000).unref();
    socket.once('close', settled);
    this.ws.handleUpgrade(req, socket, head, ws => {
      void onSocket(bytes(ws)).then(socket => this.secure.emit('connection', socket), () => ws.terminate());
    });
    return true;
  }

  /** Who is behind a request, when it came through a link. */
  peer(req: IncomingMessage): Peer | undefined { return this.peers.get(req.socket); }

  /** A session for this Desktop, or more time for the one it has. */
  async session(peer: Peer, current?: string) {
    const addresses = linkAddresses(this.opts.addresses());
    const seconds = current && await this.opts.auth.extendLinkSession(current);
    if (seconds) return { seconds, addresses };
    if (peer.via !== 'connect') return;
    return { ...await this.opts.auth.openLinkSession(peer.sub), addresses };
  }

  /** Remote control was turned off, or the account changed. */
  async end() {
    for (const link of [...this.links]) link.end();
    await this.opts.auth.endLinkSessions();
  }
  close() {
    clearInterval(this.timer);
    for (const link of [...this.links]) link.end();
    this.ws.close();
  }
}
