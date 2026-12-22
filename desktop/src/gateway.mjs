import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as send } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { check, Unreachable } from './common.mjs';
import { direct, Refused, throughConnect } from './link.mjs';

// Every machine linked to the person's account gets one private address on
// this computer. Whatever is sent there reaches the machine by the best route
// there is: its own address when it answers (at home, on a tailnet or a mesh),
// otherwise Shebang Connect. Screens, dashboards and terminals only ever see
// this address, so nobody configures one and a changed network goes unnoticed.
//
// The address answers only to Tubs Desktop. The key it asks for never leaves
// this computer, and the machine's own session never enters a page.
const name = 'tubd_session';
const minutes = 60000;
const hop = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer', 'upgrade', 'http2-settings'];
const machineId = /^i_[a-z2-7]{20}$/;

function addresses(values) {
  const out = new Set();
  for (const value of Array.isArray(values) ? values.slice(0, 8) : []) {
    if (typeof value !== 'string' || value.length > 300 || !URL.canParse(value)) continue;
    const { origin, protocol, username, password } = new URL(value);
    if (['http:', 'https:'].includes(protocol) && !username && !password) out.add(origin);
  }
  return [...out];
}

class Gateway {
  constructor(id, { base, authorize, changed, extra, key, head = 1200, improveEvery = 30000 }) {
    Object.assign(this, { id, base, authorize, changed, extra, head, improveEvery });
    this.key = key ?? randomBytes(32).toString('base64url');
    this.addresses = [];
    this.stop = new AbortController();
    this.failures = this.retryAt = 0;
    this.sockets = new Set();
    this.links = new Set();
  }
  async listen(port) {
    const server = this.server = createServer({ requestTimeout: 0 }, (req, res) => void this.handle(req, res));
    server.on('upgrade', (req, socket, head) => void this.upgrade(req, socket, head));
    server.on('connection', socket => { this.sockets.add(socket); socket.on('close', () => this.sockets.delete(socket)); });
    for (const at of port ? [port, 0] : [0]) {
      server.listen(at, '127.0.0.1');
      if (await once(server, 'listening').then(() => true, () => false)) break;
      // Something else has the usual port and may be sent the key by a page.
      this.key = randomBytes(32).toString('base64url');
    }
    check(server.listening && !this.stop.signal.aborted);
    this.host = '127.0.0.1:' + server.address().port;
    this.origin = 'http://' + this.host;
    this.timer = setInterval(() => void this.tend(), 5000);
    this.timer.unref?.();
  }
  get cookie() { return name + '=' + this.key; }
  get via() { return this.route?.open ? this.route.via : undefined; }

  // --- the route -----------------------------------------------------------

  async connected() {
    if (this.route?.open) return this.route;
    this.dialing ??= this.dial().finally(() => { this.dialing = undefined; });
    return this.dialing;
  }
  use(link) {
    const old = this.route;
    this.route = link;
    this.failures = 0;
    this.links.add(link);
    link.closed = () => {
      this.links.delete(link);
      if (this.route === link) { this.route = undefined; this.changed(); }
    };
    if (!link.open) link.closed();
    old?.retire();
    link.checked = Date.now();
    this.changed();
    return link;
  }
  async dial() {
    // Several screens ask at once. A machine that is away is not asked by each.
    if (Date.now() < this.retryAt) throw new Unreachable('Machine unreachable.');
    const lost = new AbortController();
    const signal = AbortSignal.any([this.stop.signal, lost.signal]);
    const near = this.near(signal);
    try {
      const link = await Promise.any([near, (async () => {
        // Its own address gets a short head start.
        await Promise.race([near.then(() => delay(60000, null, { signal }), () => {}), delay(this.head, null, { signal })]);
        return this.far(signal);
      })()]);
      this.stop.signal.throwIfAborted();
      this.keep(link, lost);
      return this.use(link);
    } catch (error) {
      lost.abort();
      this.retryAt = Date.now() + Math.min(15000, 1000 * 2 ** this.failures++);
      this.refused = error.errors?.find(e => e instanceof Refused)?.status;
      throw new Unreachable('Machine unreachable.');
    }
  }
  // Drop whatever else was still on its way, but not the one in use.
  keep(link, others) {
    link.kept = true;
    others.abort();
  }
  async near(signal) {
    const token = this.session?.token;
    const list = [...new Set([...this.extra(), ...this.addresses])];
    if (!token || !list.length) throw new Unreachable('No address yet.');
    return Promise.any(list.map(address => this.guard(own => direct(address, token, own), signal)));
  }
  async far(signal) {
    const token = await this.authorize();
    try { return await this.guard(own => throughConnect(this.base, this.id, token, own), signal); }
    catch (error) {
      if (error.status !== 401) throw error;
      const next = await this.authorize(token);
      return this.guard(own => throughConnect(this.base, this.id, next, own), signal);
    }
  }
  // A connection that finishes after another has won is closed, not leaked.
  async guard(open, signal) {
    signal.throwIfAborted();
    const own = new AbortController();
    let link;
    const cancel = () => { if (!link?.kept) { own.abort(); link?.close(); } };
    signal.addEventListener('abort', cancel, { once: true });
    link = await open(own.signal);
    if (signal.aborted) { link.close(); throw new Unreachable('Machine unreachable.'); }
    return link;
  }
  // While on Connect, keep looking for a shorter way. Also keep a long
  // connection's login fresh.
  async tend() {
    const link = this.route;
    if (this.tending) return;
    this.tending = true;
    try {
      // One that was replaced may still hold an open terminal.
      for (const each of this.links) if (each.renew && Date.now() - (each.shown ??= Date.now()) > 25 * minutes) {
        each.shown = Date.now();
        each.renew(await this.authorize());
      }
      if (link?.open && link.via === 'connect' && this.session && Date.now() - link.checked > this.improveEvery) {
        link.checked = Date.now();
        const others = new AbortController();
        const found = await this.near(AbortSignal.any([this.stop.signal, others.signal]));
        this.keep(found, others);
        if (this.route === link || !this.route?.open) this.use(found);
        else found.close();
      }
    } catch { /* Connect keeps working. */ }
    finally { this.tending = false; }
  }
  // After sleep or a network change. The next request finds a route that works.
  async wake() {
    this.retryAt = 0;
    const link = this.route;
    // Also those that only still carry a terminal.
    const [works] = await Promise.all([link, ...this.links].map(each => each?.alive(5000)));
    if (works && this.route === link) { link.checked = 0; await this.tend(); }
  }

  // --- the session ---------------------------------------------------------

  // Nobody signs in. The machine knows this account through Connect and gives
  // Desktop a session of its own.
  async signedIn(renew = false) {
    if (this.session && !renew && Date.now() < this.session.renewAt) return this.session.token;
    this.signing ??= this.signIn().finally(() => { this.signing = undefined; });
    try { return await this.signing; }
    catch (error) {
      if (this.session && !renew && Date.now() < this.session.until) return this.session.token;
      throw error;
    }
  }
  async signIn() {
    const ask = async link => {
      const reply = await this.plain(link, 'POST', '/v1/desktop/session');
      if (reply.status === 401) this.session = undefined;
      return reply;
    };
    let link = await this.connected();
    let reply = await ask(link);
    if (reply.status === 401 && link.via === 'direct') {
      // Only Connect can vouch for a new session.
      this.route = undefined;
      link.close();
      reply = await ask(await this.connected());
    }
    const { token = this.session?.token, seconds } = reply.data ?? {};
    check(reply.status === 200 && /^[\w-]{43}$/.test(token) && Number.isInteger(seconds) && seconds > 60, 'The machine did not accept this account.');
    this.session = { token, until: Date.now() + seconds * 1000, renewAt: Date.now() + Math.min(30 * minutes, seconds * 500) };
    this.addresses = addresses(reply.data.addresses);
    if (this.route?.via === 'connect' && !this.looked) {
      this.looked = true;
      this.route.checked = 0;
      void this.tend();
    }
    return token;
  }
  plain(link, method, path, ms = 9000) {
    return new Promise((resolve, reject) => {
      const headers = { host: this.host, 'x-tubd-csrf': '1', 'content-length': 0, ...(this.session && { cookie: name + '=' + this.session.token }) };
      const req = send({ method, path, headers, createConnection: () => link.connect(), signal: AbortSignal.timeout(ms) }, res => {
        const parts = [];
        let size = 0;
        res.on('data', part => { if ((size += part.length) > 65536) req.destroy(); else parts.push(part); });
        res.on('error', reject).on('close', () => reject(new Unreachable('Machine unreachable.')));
        if (res.destroyed) reject(new Unreachable('Machine unreachable.'));
        res.on('end', () => {
          let data;
          try { data = JSON.parse(Buffer.concat(parts)); } catch {}
          resolve({ status: res.statusCode, data });
        });
      });
      const lost = () => reject(new Unreachable('Machine unreachable.'));
      req.on('error', lost).on('close', lost).on('upgrade', (_reply, stream) => { stream.destroy(); lost(); });
      req.end();
    });
  }

  // --- requests ------------------------------------------------------------

  // Any program here can find a port. Only Desktop has the key.
  mine(req) {
    return !this.closed && req.headers.host === this.host && !!req.headers.cookie?.split(/; */).includes(this.cookie) &&
      (!req.headers.origin || req.headers.origin === this.origin);
  }
  headers(req, token, upgrade) {
    const headers = { ...req.headers };
    if (!upgrade) for (const key of hop) delete headers[key];
    headers.cookie = [...req.headers.cookie.split(/; */).filter(c => !c.startsWith(name + '=')), name + '=' + token].join('; ');
    return headers;
  }
  async handle(req, res) {
    if (!this.mine(req)) return void res.writeHead(403, { connection: 'close' }).end();
    res.on('error', () => {});
    // Only a read with nothing to send may be asked twice.
    const sent = !['GET', 'HEAD'].includes(req.method) || !!req.headers['content-length'] || !!req.headers['transfer-encoding'];
    let again = !sent;
    for (;;) {
      let link, token;
      try {
        token = await this.signedIn();
        link = await this.connected();
      } catch { return void req.socket.destroy(); }
      if (res.destroyed) return;
      const reply = await this.forward(link, req, res, this.headers(req, token), !sent).catch(() => undefined);
      if (res.destroyed) return void reply?.destroy();
      // An answer can be cut off in the moment it arrives.
      if (!reply || reply.destroyed) {
        if (!again) return void res.destroy();
        again = false;
        await link.alive(2500);
        continue;
      }
      if (reply.statusCode === 401 && again) {
        // The session ended on the machine. Get another and ask once more.
        const next = await this.signedIn(true).catch(() => undefined);
        again = false;
        if (next && next !== token) { reply.resume(); continue; }
      } else if (reply.statusCode === 401) void this.signedIn(true).catch(() => {});
      const headers = { ...reply.headers };
      for (const key of hop) delete headers[key];
      // The machine's session stays here. A page keeps the key it was given.
      if (headers['set-cookie']) {
        headers['set-cookie'] = headers['set-cookie'].filter(c => !/^(?:__Host-)?tubd_session=/.test(c));
        if (!headers['set-cookie'].length) delete headers['set-cookie'];
      }
      res.writeHead(reply.statusCode, headers);
      reply.on('error', () => res.destroy()).on('aborted', () => res.destroy());
      res.on('close', () => reply.destroy());
      return void reply.pipe(res);
    }
  }
  forward(link, req, res, headers, bodyless) {
    return new Promise((resolve, reject) => {
      const out = send({ method: req.method, path: req.url, headers, createConnection: () => link.connect() }, reply => {
        clearTimeout(slow);
        resolve(reply);
      });
      // Slow work, or a network that is gone? Don't leave a screen waiting.
      const slow = setTimeout(() => void link.alive(5000), 4000);
      slow.unref();
      out.on('close', () => { clearTimeout(slow); reject(new Unreachable('Machine unreachable.')); }).on('error', reject);
      // Nothing here asked to switch protocols.
      out.on('upgrade', (_reply, stream) => { stream.destroy(); reject(new Unreachable('Machine unreachable.')); });
      res.on('close', () => { if (!res.writableFinished) out.destroy(); });
      if (bodyless) return void out.end();
      req.on('error', () => out.destroy()).on('aborted', () => out.destroy());
      req.pipe(out);
    });
  }
  // Terminals.
  async upgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());
    if (!this.mine(req) || req.headers.origin !== this.origin) return void socket.destroy();
    try {
      const token = await this.signedIn(), link = await this.connected();
      const out = send({ method: 'GET', path: req.url, headers: this.headers(req, token, true), createConnection: () => link.connect() });
      out.on('upgrade', (reply, stream, first) => {
        const names = ['upgrade', 'connection', 'sec-websocket-accept', 'sec-websocket-protocol', 'sec-websocket-extensions'];
        socket.write('HTTP/1.1 101 Switching Protocols\r\n' +
          names.filter(key => typeof reply.headers[key] === 'string').map(key => key + ': ' + reply.headers[key] + '\r\n').join('') + '\r\n');
        if (first.length) socket.write(first);
        if (head.length) stream.write(head);
        const end = () => { socket.destroy(); stream.destroy(); };
        stream.on('error', end).on('close', end);
        socket.on('close', end);
        // One side has hung up. What it said last still gets through.
        const soon = () => setTimeout(end, 1000).unref();
        socket.on('end', soon);
        stream.on('end', soon);
        socket.pipe(stream).pipe(socket);
      });
      // Refused. The page learns that much, and nothing else is passed on.
      out.on('response', reply => {
        const { statusCode: code } = reply;
        socket.end('HTTP/1.1 ' + (code >= 400 && code < 600 ? code : 502) + ' Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        out.destroy();
      });
      out.on('error', () => socket.destroy());
      socket.on('close', () => out.destroy());
      out.end();
    } catch { socket.destroy(); }
  }

  async close(quick = false) {
    if (this.closed) return;
    // Nothing gets in or out from this moment, whatever the machine answers.
    this.closed = true;
    clearInterval(this.timer);
    this.server?.close();
    for (const socket of this.sockets) socket.destroy();
    const { route } = this;
    for (const link of this.links) if (link !== route) link.close();
    // Then give the session back. It would end by itself within a day.
    if (this.session && route?.open) await this.plain(route, 'DELETE', '/v1/session', quick ? 700 : 2000).catch(() => {});
    this.session = undefined;
    this.stop.abort();
    for (const link of this.links) link.close();
  }
}

export class Gateways {
  constructor({ base, authorize, ports = {}, savePorts = () => {}, changed = () => {}, extra = () => [], ...timing }) {
    Object.assign(this, { base, authorize, ports, savePorts, changed, extra, timing });
    this.open = new Map();
    this.keys = new Map();
  }
  /** The machines this account controls fully right now. */
  async sync(ids) {
    const wanted = new Set(ids.filter(id => machineId.test(id)));
    for (const [id, gateway] of this.open) if (!wanted.has(id)) {
      this.open.delete(id);
      void gateway.close();
    }
    await Promise.all([...wanted].filter(id => !this.open.has(id)).map(async id => {
      const gateway = new Gateway(id, { base: this.base, authorize: this.authorize, changed: () => this.changed(id), extra: () => this.extra(id), key: this.keys.get(id), ...this.timing });
      this.open.set(id, gateway);
      // The same address each time, so a dashboard finds its saved choices.
      await gateway.listen(this.ports[id]).catch(() => { if (this.open.get(id) === gateway) this.open.delete(id); });
      // A page that stays open still has its key when the machine is back.
      this.keys.set(id, gateway.key);
      const port = Number(gateway.host?.split(':')[1]);
      if (port && this.ports[id] !== port) { this.ports[id] = port; this.savePorts(this.ports); }
    }));
  }
  has(id) { return this.open.has(id); }
  origin(id) { return this.open.get(id)?.origin; }
  cookie(id) { return this.open.get(id)?.cookie; }
  via(id) { return this.open.get(id)?.via; }
  refused(id) { return this.open.get(id)?.refused; }
  wake() { return Promise.all([...this.open.values()].map(gateway => gateway.wake())); }
  /** Another sign-in gets other keys, so a page left open can't follow it. */
  forget() { this.keys.clear(); }
  async close(quick) {
    const all = [...this.open.values()];
    this.open.clear();
    await Promise.all(all.map(gateway => gateway.close(quick)));
  }
}
