// Temporary host-side process. No Docker socket, HTTP proxy, SSH or Mesh
// traffic is carried by this protocol. Only the installer knows the proof
// accepted by the private tubd bootstrap operation.
import { execFileSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:tls';
import { binding, confirmation, discoveryPort, group, hash, interfaces, inviteText, lifetime, locator, machineProof, messages, privateIP, relay, secret, service } from './transport.mjs';

export function parseInvitation(encoded) {
  try {
    const i = JSON.parse(Buffer.from(encoded, 'base64url').toString());
    if (!Number.isSafeInteger(i.until) || i.until <= Date.now() || i.until > Date.now() + lifetime ||
        ![i.publicKey, i.machine].every(s => typeof s === 'string' && /^[\w-]{43}$/.test(s))) throw Error();
    if (i.origin) {
      service(i.origin);
      if (!/^[\w-]{43}$/.test(i.ticket)) throw Error();
    }
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: i.publicKey }, format: 'jwk' });
    if (i.source !== undefined || !verify(null, inviteText(i), key, Buffer.from(i.signature, 'base64url'))) throw Error();
    return i;
  } catch {
    throw Error('Invalid or expired invitation. Copy a new command from Desktop.');
  }
}

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'tubs-setup-'));
  try {
    const file = join(dir, 'key');
    const cert = execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
      '-nodes', '-days', '1', '-subj', '/CN=Tubs Setup', '-keyout', file], { stdio: ['ignore', 'pipe', 'ignore'] });
    return { key: readFileSync(file), cert };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function startMachine({ invite, bootstrap, lan = interfaces(), print = console.log, label = hostname() }) {
  const website = invite.source === 'website';
  const id = website ? hash(secret()) : hash(invite.publicKey);
  const key = website ? undefined : createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: invite.publicKey }, format: 'jwk' });
  const tls = { ...certificate(), minVersion: 'TLSv1.3', handshakeTimeout: 8000 };
  const done = Promise.withResolvers();
  const sockets = new Set(), listeners = [], addresses = [];
  const call = invite.origin && service(invite.origin);
  const device = secret();
  let closed = false, active, channel, checking = false, finishing = false;

  function stopDiscovery() {
    for (const stop of listeners.splice(0)) stop();
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    clearInterval(check);
    stopDiscovery();
    for (const socket of sockets) socket.destroy();
    channel?.destroy();
    if (call) void call(device, { op: 'cancel', id }).catch(() => {});
    // Invalidate even a previously issued browser cookie on cancellation.
    if (Date.now() < invite.until && !finishing) {
      void bootstrap('cancel').catch(() => {}).finally(done.resolve);
    } else done.resolve();
  }
  const expiry = setTimeout(close, Math.max(0, invite.until - Date.now()));
  const check = setInterval(async () => {
    if (checking || finishing) return;
    checking = true;
    try {
      if (!(await bootstrap('check')).pending && !finishing) close();
    } catch { /* A tubd restart may briefly interrupt the check. */ }
    finally { checking = false; }
  }, 1000);

  async function accept(socket) {
    const io = messages(socket);
    const timeout = setTimeout(() => socket.destroy(), 15_000);
    try {
      const challenge = binding(socket, id);
      const exchange = website && confirmation(invite.code, id, challenge);
      if (exchange) io.send({ source: 'website', id, share: exchange.value });
      else io.send({ source: 'desktop', id, proof: machineProof(invite.machine, challenge).toString('base64url') });
      const response = await io.read();
      const peer = key ?? createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: response.publicKey }, format: 'jwk' });
      if (!verify(null, challenge, peer, Buffer.from(response.signature, 'base64url'))) return;
      let auth;
      if (exchange) {
        if (!(await bootstrap('attempt')).allowed) return;
        auth = exchange.derive(response.share, true, response.publicKey);
        auth.check(response.proof);
      }
      if (active || closed || Date.now() >= invite.until) return;
      if (auth) io.send({ proof: auth.proof });
      active = socket;
      stopDiscovery();
      clearTimeout(timeout);
      io.send({ label });
      while (!closed) {
        const request = await io.read();
        if (request.op !== 'finish' || closed || Date.now() >= invite.until) break;
        finishing = true;
        const { name, username, password, fleet, role, profile, invitation } = request;
        const result = await bootstrap('finish', { name, username, password, ...(role && { role }), ...(profile && { profile }),
          ...(invitation && { invitation }), ...(fleet ? { fleet } : {}) });
        io.send(result);
        if (result.ready) {
          // Let Desktop receive the final TLS records before retiring the
          // mailbox. Closing the client or cancelling the mailbox acks it.
          print('Owner created. Sign in on the private dashboard.');
          const drain = setTimeout(close, 8000);
          drain.unref();
          await io.read();
          break;
        }
        finishing = false;
      }
    } finally {
      clearTimeout(timeout);
      socket.destroy();
      if (active === socket) close();
    }
  }

  function server() {
    const s = createServer(tls, socket => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      void accept(socket).catch(() => socket.destroy());
    });
    s.maxConnections = 16;
    s.on('connection', raw => {
      sockets.add(raw);
      raw.on('close', () => sockets.delete(raw));
    });
    return s;
  }

  for (const host of lan) {
    if (active || closed || !privateIP(host)) continue;
    const s = server();
    s.listen(0, host);
    try { await once(s, 'listening'); } catch { continue; }
    if (closed || active) { s.close(); break; }
    const port = s.address().port;
    addresses.push(host + ':' + port);
    print('Desktop manual address ' + host + ':' + port);
    const udp = createSocket('udp4');
    udp.on('error', () => {});
    udp.bind(0, host, () => {
      try {
        if (active || closed) return;
        udp.setMulticastInterface(host);
        udp.setMulticastTTL(1);
        const announce = () => udp.send((website ? 'w' : '') + id + ':' + port, discoveryPort, group);
        announce();
        const timer = setInterval(announce, 1200);
        listeners.push(() => clearInterval(timer));
      } catch { /* Manual entry still works. */ }
    });
    listeners.push(() => { s.close(); udp.close(); });
  }

  if (call && !active && !closed) {
    try {
      if (website) await call(device, { op: 'publish', id, until: invite.until, locator: await locator(invite.code) });
      else await call(device, { op: 'register', id, ticket: invite.ticket });
      if (active || closed) await call(device, { op: 'cancel', id });
      else {
        channel = relay(call, device, id);
        channel.on('close', () => {
          // Losing Connect must not disable an independent local setup.
          if (!active && !closed && !website && !addresses.length) close();
        });
        // Start the TLS handshake timeout only after the ClientHello.
        channel.once('readable', () => {
          if (!closed && !active) server().emit('connection', channel);
        });
      }
    } catch {
      print(website ? 'Connect unavailable. Use a manual address or the private browser link.' : 'Connect unavailable. Try the private address with the original Desktop.');
    }
  }
  return { addresses, done: done.promise, close };
}
