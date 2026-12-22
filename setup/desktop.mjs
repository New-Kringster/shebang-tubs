// Electron main only. Never pass a socket, private key or an arbitrary
// request method over IPC. Discovery is a hint, including manual addresses.
import { generateKeyPairSync, sign, timingSafeEqual } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { connect } from 'node:tls';
import { binding, confirmation, discoveryPort, group, hash, installCommand, interfaces, inviteText, lifetime,
  locator, machineProof, messages, privateIP, relay, secret, service } from './transport.mjs';

function endpoint(address) {
  const [host, port] = address.split(':');
  if (!privateIP(host) || !/^[\d.]+:\d{1,5}$/.test(address) || +port < 1 || +port > 65535)
    throw Error('Use the private IPv4 address and port printed on the server.');
  return { host, port: +port };
}

// Listen only. LAN packets are untrusted hints. Do not dial, request a
// mailbox or accept credentials until a person selects an installation.
function announcement(packet, peer) {
  if (packet.length > 71 || !privateIP(peer.address)) return;
  const match = /^(w?)([a-f0-9]{64}):([1-9]\d{0,4})$/.exec(packet.toString());
  if (!match || +match[3] > 65535) return;
  return { website: !!match[1], expected: match[2], address: peer.address + ':' + match[3] };
}

export function watchNearby(offer, { adapters = interfaces, socket = createSocket } = {}) {
  let listener, previous, stopped = false;
  function close() {
    const old = listener;
    listener = previous = undefined;
    try { old?.close(); } catch {}
  }
  function refresh() {
    if (stopped) return;
    let lan;
    try { lan = [...new Set(adapters())].sort(); } catch { return close(); }
    if (previous === lan.join(',')) return;
    close();
    if (!lan.length) return;
    previous = lan.join(',');
    try {
      const udp = listener = socket({ type: 'udp4', reuseAddr: true });
      udp.on('error', () => { if (listener === udp) close(); });
      udp.on('message', (packet, peer) => {
        if (listener !== udp) return;
        const hint = announcement(packet, peer);
        if (hint?.website) offer({ address: hint.address, expected: hint.expected });
      });
      udp.bind(discoveryPort, () => {
        if (listener !== udp) return;
        let joined = false;
        for (const ip of lan) {
          try { udp.addMembership(group, ip); joined = true; } catch {}
        }
        if (!joined) close();
      });
      udp.unref();
    } catch { close(); }
  }
  refresh();
  // Rejoin on wake, VPN changes and transient bind failures.
  const timer = setInterval(refresh, 5000);
  timer.unref();
  return () => { stopped = true; clearInterval(timer); close(); };
}

export async function begin({ source = 'desktop', mode, onState, candidate, accessToken, servicesUrl = 'https://services.shebang.pro', lan = interfaces() }) {
  if (!['local', 'connect'].includes(mode) || !['desktop', 'website'].includes(source)) throw Error('Choose a setup source and connection.');
  const website = source === 'website';
  if (candidate) {
    if (!website || mode !== 'local' || !/^[a-f0-9]{64}$/.test(candidate.expected)) throw Error('Invalid installation.');
    endpoint(candidate.address);
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x;
  const desktop = secret();
  const until = Date.now() + lifetime;
  let id = website ? undefined : hash(x);
  const invite = { publicKey: x, machine: secret(), until };
  let call;
  if (mode === 'connect') {
    if (!accessToken) throw Error('Sign in to Shebang Connect first.');
    call = service(servicesUrl);
    if (!website) {
      invite.origin = servicesUrl;
      invite.ticket = secret();
      await call(accessToken, { op: 'open', id, publicKey: x, until,
        ticketHash: hash(invite.ticket), desktopHash: hash(desktop) });
    }
  }
  let command;
  if (!website) {
    invite.signature = sign(null, inviteText(invite), privateKey).toString('base64url');
    command = installCommand(Buffer.from(JSON.stringify(invite)).toString('base64url'));
  }
  let active, listener, polling, selected, ended = false, finishing = false, confirming = false;
  const trying = new Map();
  const timeout = setTimeout(() => void stop('expired'), until - Date.now());
  timeout.unref();
  function stopDiscovery() {
    clearTimeout(polling);
    if (listener) {
      try { listener.close(); } catch {}
      listener = undefined;
    }
  }
  async function stop(state, message) {
    if (ended) return;
    ended = true;
    clearTimeout(timeout);
    stopDiscovery();
    for (const socket of trying.values()) socket.destroy();
    active?.socket.destroy();
    if (state) onState({ state, ...(message ? { message } : {}) });
    if (call && id) await call(desktop, { op: 'cancel', id }).catch(() => {});
  }

  async function pair(address, code, expected, stream) {
    if (ended || active || trying.has(address) || trying.size >= 8) {
      stream?.destroy();
      throw Error('Setup is not waiting.');
    }
    // No CA or domain on a fresh headless machine. Both sides authenticate
    // the TLS exporter before any identity or owner information crosses it.
    const socket = connect({ ...(stream ? { socket: stream } : endpoint(address)),
      minVersion: 'TLSv1.3', rejectUnauthorized: false });
    trying.set(address, socket);
    const timer = setTimeout(() => socket.destroy(Error('Setup timed out.')), stream ? 25_000 : 5000);
    socket.on('error', () => {});
    socket.on('close', () => {
      if (active?.socket === socket && !ended) void stop('error', 'Setup disconnected. Open the private dashboard to resume.');
    });
    try {
      await once(socket, 'secureConnect');
      const io = messages(socket);
      const hello = await io.read();
      if (!/^[a-f0-9]{64}$/.test(hello.id) || expected && hello.id !== expected || source !== hello.source) throw Error();
      const challenge = binding(socket, hello.id);
      const signature = sign(null, challenge, privateKey).toString('base64url');
      if (website) {
        const exchange = confirmation(code, hello.id, challenge);
        const auth = exchange.derive(hello.share, false, x);
        io.send({ signature, publicKey: x, share: exchange.value, proof: auth.proof });
        auth.check((await io.read()).proof);
      } else {
        const proof = Buffer.from(hello.proof, 'base64url');
        if (proof.length !== 32 || !timingSafeEqual(proof, machineProof(invite.machine, challenge))) throw Error();
        if (active || ended) throw Error();
        io.send({ signature });
      }
      const { label } = await io.read();
      if (typeof label !== 'string' || !label || active || ended || Date.now() >= until) throw Error();
      active = { socket, io };
      stopDiscovery();
      for (const other of trying.values()) if (other !== socket) other.destroy();
      if (!website) onState({ state: 'found', label, address });
      if (!ended) onState({ state: 'paired', label, address });
    } catch {
      socket.destroy();
      throw Error('Could not verify this installation.');
    } finally {
      clearTimeout(timer);
      trying.delete(address);
    }
  }

  // A Desktop invitation preselects the pending mailbox. Polling starts
  // before installation and never involves a code, even without multicast.
  async function waitRemote() {
    try {
      const status = await call(desktop, { op: 'status', id });
      if (active || ended) return;
      if (status.connected) {
        await pair('connect', undefined, id, relay(call, desktop, id));
        return;
      }
    } catch (e) {
      if (active || ended) return;
      if (e.status === 410) return stop('expired');
    }
    if (!active && !ended) polling = setTimeout(waitRemote, 1000);
  }

  async function select(address, expected) {
    endpoint(address);
    if (!website) return pair(address, undefined, id);
    if (ended || active || confirming) throw Error('Setup is not waiting.');
    selected = { address, expected };
    onState({ state: 'found', address });
  }

  onState({ state: 'waiting' });
  if (call && !website) void waitRemote();
  if (candidate) await select(candidate.address, candidate.expected);
  else if (lan.length && !(website && mode === 'connect')) {
    listener = createSocket({ type: 'udp4', reuseAddr: true });
    listener.on('error', () => { try { listener?.close(); } catch {} listener = undefined; });
    listener.on('message', (packet, peer) => {
      const hint = announcement(packet, peer);
      if (hint && hint.website === website && (website ? !selected : hint.expected === id))
        void select(hint.address, hint.expected).catch(() => {});
    });
    listener.bind(discoveryPort, () => {
      for (const ip of lan) {
        try { listener.addMembership(group, ip); } catch {}
      }
    });
  }
  return {
    ...(website ? {} : { command, expiresAt: until }),
    async connectAddress(address) {
      address = String(address).trim();
      if (candidate && candidate.address !== address) throw Error('Choose a different machine first.');
      return select(address, selected?.address === address ? selected.expected : undefined);
    },
    async enterCode(digits) {
      const code = String(digits).replace(/[ -]/g, '');
      if (!website || active || ended || confirming || !/^\d{8}$/.test(code)) throw Error('Enter eight digits for a website install.');
      confirming = true;
      try {
        if (selected) return await pair(selected.address, code, selected.expected);
        if (!call) throw Error('Wait for discovery or enter the private address first.');
        const result = await call(accessToken, { op: 'find', locator: await locator(code), desktopHash: hash(desktop) });
        id = result.id;
        if (ended) return await call(desktop, { op: 'cancel', id });
        await pair('connect', code, id, relay(call, desktop, id));
      } finally { confirming = false; }
    },
    async finish({ name, username, password, fleet, role, profile, invitation }) {
      if (!active || ended || finishing || Date.now() >= until) throw Error('Pair the machine first.');
      finishing = true;
      try {
        active.io.send({ op: 'finish', name, username, password, role, profile, invitation, ...(fleet ? { fleet } : {}) });
        const result = await active.io.read();
        if (result.ready !== true) throw Error(result.error || 'Open the private dashboard to continue.');
        await stop();
        return { ready: true, name: result.name, username: result.username,
          ...(invitation && { joined: result.joined === true }),
          ...(fleet && /^i_[a-z2-7]{20}$/.test(result.directoryId) ? { directoryId: result.directoryId } : {}) };
      } finally { finishing = false; }
    },
    cancel: () => stop('cancelled'),
  };
}
