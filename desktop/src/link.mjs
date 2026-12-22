import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import http2 from 'node:http2';
import net from 'node:net';
import { Duplex } from 'node:stream';
import tls from 'node:tls';
import { WebSocket, createWebSocketStream } from 'ws';
import { check, Notice, Unreachable } from './common.mjs';

// One encrypted connection to a machine that carries any number of ordinary
// ones. The other end is tubd/src/desktop-link.ts.
export class Refused extends Notice {
  constructor(status) {
    super('The machine can’t be controlled from here right now.');
    this.status = status;
  }
}

// The bytes of one connection, inside one HTTP/2 stream.
class Pipe extends Duplex {
  constructor(stream) {
    super({ allowHalfOpen: true });
    this.stream = stream;
    // node:http lets go of a socket after some answers. One that breaks later
    // must not take the whole app with it.
    this.on('error', () => {});
    let ended = false;
    stream.on('data', data => { if (!this.destroyed && !this.push(data)) stream.pause(); });
    stream.on('end', () => { ended = true; this.push(null); });
    stream.on('drain', () => this.written());
    stream.on('error', () => this.destroy(closed()));
    stream.on('close', () => {
      this.written(closed());
      if (!ended) this.destroy(closed());
    });
  }
  written(error) {
    const done = this.waiting;
    this.waiting = undefined;
    done?.(error);
  }
  _read() { this.stream.resume(); }
  _write(data, _encoding, done) {
    if (this.stream.destroyed) return done(closed());
    if (this.stream.write(data)) done();
    else this.waiting = done;
  }
  _final(done) { this.stream.end(() => done()); }
  _destroy(error, done) {
    // One that was cut short is cancelled. Unread data would keep it open.
    if (!this.stream.destroyed) this.stream.resume().close(this.writableFinished ? 0 : http2.constants.NGHTTP2_CANCEL);
    this.written(closed());
    done(error);
  }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
}
const closed = () => Object.assign(new Error('The link closed.'), { code: 'ECONNRESET' });

export class Link {
  constructor(session, via, socket) {
    Object.assign(this, { session, via, socket, heard: 0 });
    socket.on('message', () => { this.heard++; });
    session.on('error', () => {}).on('close', () => this.close());
    this.beat = setInterval(() => void this.alive(), 10000);
    this.beat.unref?.();
  }
  get open() { return !this.done && !this.session.closed && !this.session.destroyed; }
  connect() {
    if (!this.open) throw closed();
    return new Pipe(this.session.request({ ':method': 'CONNECT', ':authority': 'tubs' }, { endStream: false }));
  }
  // A laptop that slept, or a network that changed, leaves connections that
  // look open. Hearing something is the only proof. The answer itself may be
  // stuck behind a large file.
  alive(ms = 20000) {
    if (!this.open && !this.busy) return Promise.resolve(false);
    const { heard } = this;
    // Several screens may ask at once. The most patient question answers all.
    if (this.asking && this.asking.ms <= ms) return this.asking.answer;
    const asking = this.asking = { ms };
    asking.answer = new Promise(resolve => {
      const timer = setTimeout(() => {
        if (this.heard === heard) this.close();
        resolve(this.open);
      }, ms);
      try {
        this.session.ping(error => { clearTimeout(timer); if (error) this.close(); resolve(!error); });
      } catch { clearTimeout(timer); this.close(); resolve(false); }
    }).finally(() => { if (this.asking === asking) this.asking = undefined; });
    return asking.answer;
  }
  // Finish what is running, such as an open terminal, then go.
  retire() {
    if (!this.open) return;
    this.busy = true;
    this.session.close();
  }
  close() {
    if (this.done) return;
    this.done = true;
    this.busy = false;
    clearInterval(this.beat);
    this.session.destroy();
    this.socket.terminate();
    this.closed?.();
  }
}

// Node's TLS and HTTP/2 can stop the whole process with an internal assertion
// when they run on anything but a real socket and that ends while they are
// writing (js_stream_socket). A WebSocket is no real socket, so they get two
// ends of a connection that never leaves this process. Reading from it also
// gives pieces of at most 64 KB. Both ends and Connect take small messages
// only, so that no single one can fill their memory.
async function onSocket(stream) {
  const server = net.createServer({ noDelay: true });
  let near, far;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const signal = AbortSignal.timeout(5000);
    const met = once(server, 'connection', { signal });
    near = net.connect({ port: server.address().port, host: '127.0.0.1', noDelay: true });
    [[far]] = await Promise.all([met, once(near, 'connect', { signal })]);
    // Nobody else on this computer may take the other end.
    if (far.remotePort !== near.localPort || stream.destroyed) throw closed();
  } catch {
    near?.destroy();
    far?.destroy();
    throw new Unreachable('Machine unreachable.');
  } finally { server.close(); }
  // All three go at once. What reads the near end may be too busy to notice
  // by itself that the other one is gone.
  const ends = [stream, near, far], close = () => { for (const end of ends) end.destroy(); };
  for (const end of ends) end.on('error', close).on('close', close);
  stream.pipe(far).pipe(stream);
  return near;
}

async function dial(url, headers, ms, signal) {
  const ws = new WebSocket(url.replace(/^http/, 'ws'), {
    headers, followRedirects: false, perMessageDeflate: false, handshakeTimeout: ms, maxPayload: 1 << 20,
  });
  // Reads from the first byte on. The machine speaks as soon as it is there.
  const stream = createWebSocketStream(ws);
  stream.on('error', () => {});
  const stop = () => ws.terminate();
  signal.addEventListener('abort', stop, { once: true });
  // One that was cut while its reader was busy would never say so itself.
  ws.on('close', () => { signal.removeEventListener('abort', stop); stream.destroy(); });
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('unexpected-response', (_request, response) => {
      response.resume();
      reject(new Refused(response.statusCode));
      ws.terminate();
    });
    ws.on('error', () => reject(new Unreachable('Machine unreachable.')));
    ws.on('close', () => reject(new Unreachable('Machine unreachable.')));
  });
  try {
    return { ws, socket: await onSocket(stream) };
  } catch (error) {
    ws.terminate();
    throw error;
  }
}

async function start(socket, ws, via, signal) {
  const session = http2.connect('http://tubs', { createConnection: () => socket,
    settings: { initialWindowSize: 2 << 20, enablePush: false } });
  session.on('error', () => {});
  const link = new Link(session, via, ws);
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Unreachable('Machine unreachable.'));
      const timer = setTimeout(fail, 8000);
      session.once('remoteSettings', () => { clearTimeout(timer); resolve(); });
      session.once('close', () => { clearTimeout(timer); fail(); });
    });
    signal.throwIfAborted();
    session.setLocalWindowSize(8 << 20);
    return link;
  } catch (error) {
    link.close();
    throw error;
  }
}

/** Through Shebang Connect, which checks the login and brings the machine. */
export async function throughConnect(base, id, token, signal) {
  const { ws, socket } = await dial(base + '/v1/fleet/' + id + '/tunnel', { authorization: 'Bearer ' + token }, 14000, signal);
  const link = await start(socket, ws, 'connect', signal);
  link.renew = next => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ token: next })); };
  return link;
}

/** At the machine's own address. Both ends prove they know the session, and nothing that could be reused is sent. */
export async function direct(address, token, signal) {
  const { ws, socket } = await dial(address + '/v1/desktop/link', {}, 4000, signal);
  const id = createHash('sha256').update(token).digest('hex');
  const derive = use => createHmac('sha256', id).update('tubs-desktop-link/' + use).digest();
  const secure = tls.connect({ socket, ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
    checkServerIdentity: () => undefined, pskCallback: () => ({ identity: derive('name').toString('hex'), psk: derive('key') }) });
  secure.on('error', () => {});
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Unreachable('Machine unreachable.'));
      const timer = setTimeout(fail, 5000);
      secure.once('secureConnect', () => { clearTimeout(timer); resolve(); });
      secure.once('error', fail).once('close', () => { clearTimeout(timer); fail(); });
    });
    check(secure.getCipher()?.name === 'ECDHE-PSK-CHACHA20-POLY1305');
  } catch (error) {
    ws.terminate();
    throw error;
  }
  return start(secure, ws, 'direct', signal);
}
