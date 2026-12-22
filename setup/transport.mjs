// Both paths carry exactly the same TLS 1.3 stream. Connect sees opaque
// records, never a destination, HTTP request to tubd or bootstrap proof.
import { createHash, createHmac, getDiffieHellman, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export const secret = () => randomBytes(32).toString('base64url');
export const hash = text => createHash('sha256').update(text).digest('hex');
export const lifetime = 600_000;
export const group = '239.255.77.70';
export const discoveryPort = 47770;
export const privateIP = ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(ip);
export const interfaces = () => Object.values(networkInterfaces()).flat()
  .filter(i => !i.internal && privateIP(i.address)).map(i => i.address);

// Bind both proofs to *this* handshake. Only the pasted command carries
// the random machine secret. The relay receives a separate enrollment ticket.
export function binding(socket, id) {
  return socket.exportKeyingMaterial(32, 'EXPORTER-shebang-tubs-setup-v1', Buffer.from(id));
}
export const machineProof = (key, challenge) => createHmac('sha256', key).update(challenge).digest();

export function messages(socket) {
  const chunks = socket[Symbol.asyncIterator]();
  let buffer = '';
  return {
    send(value) { socket.write(JSON.stringify(value) + '\n'); },
    async read() {
      while (!buffer.includes('\n')) {
        const { done, value } = await chunks.next();
        if (done) throw Error('The setup channel closed.');
        buffer += value.toString('utf8');
        if (buffer.length > 16384) throw Error('Oversized setup message.');
      }
      const cut = buffer.indexOf('\n');
      const line = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 1);
      return JSON.parse(line);
    },
  };
}

export function service(origin) {
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))))
    throw Error('Use a trusted HTTPS Connect origin.');
  return async (token, body) => {
    const r = await fetch(origin + '/v1/tubs/pairing', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw Object.assign(Error(r.status === 429 ? 'Too many attempts. Start again.' :
      r.status === 403 ? 'Check the setup code and the signed-in account.' : 'Connect pairing unavailable.'), { status: r.status });
    return r.json();
  };
}

// The mailbox only stores a bounded transcript for this invitation. Retry
// the exact same offsets and bytes after a lost response.
export function relay(call, token, id) {
  let pending = '', read = 0, offset = 0;
  const socket = new Duplex({
    read() {},
    write(chunk, _, cb) {
      pending += chunk.toString('hex');
      cb();
    },
  });
  socket.on('error', () => {});
  async function run() {
    while (!socket.destroyed) {
      const data = pending;
      let result;
      for (let tries = 0; !socket.destroyed; tries++) {
        try {
          result = await call(token, { op: 'exchange', id, data, offset, read });
          break;
        } catch (e) {
          if (e.status || tries >= 2) throw e;
          await delay(250);
        }
      }
      if (socket.destroyed) return;
      if (!result.waiting) {
        if (typeof result.data !== 'string' || result.data.length > 98304) throw Error('Invalid setup response.');
        pending = pending.slice(data.length);
        offset += data.length;
        if (result.data) {
          read += result.data.length;
          socket.push(Buffer.from(result.data, 'hex'));
        }
      }
      await delay(result.waiting ? 800 : result.data || pending ? 30 : 250);
    }
  }
  run().catch(() => socket.destroy(Error('Connect pairing ended.')));
  return socket;
}

// Website installs have no pinned Desktop key. Confirm the printed password
// inside TLS with SPEKE (safe-prime MODP group 15). Don't transmit the code
// or a MAC keyed directly by eight digits to an unverified LAN peer.
// computeSecret(base) does the private exponentiation in OpenSSL, including
// for the password-derived generator. Use fresh exponents on each attempt.
export function confirmation(code, id, challenge) {
  const dh = getDiffieHellman('modp15');
  dh.generateKeys();
  const h = createHash('sha512').update('tubs-website-v1:' + id + ':' + code).digest('hex');
  const n = BigInt('0x' + h);
  const share = dh.computeSecret(Buffer.from((n * n).toString(16).padStart(256, '0'), 'hex'));
  return {
    value: share.toString('base64url'),
    derive(peer, machine, publicKey) {
      const other = Buffer.from(peer, 'base64url');
      if (other.length !== share.length || other.equals(share)) throw Error('Invalid confirmation.');
      const shared = dh.computeSecret(other);
      const mac = role => createHmac('sha256', shared).update(role).update(challenge).update(publicKey)
        .update(machine ? share : other).update(machine ? other : share).digest();
      return {
        proof: mac(machine ? 'machine' : 'desktop').toString('base64url'),
        check(proof) {
          const value = Buffer.from(proof, 'base64url');
          if (value.length !== 32 || !timingSafeEqual(value, mac(machine ? 'desktop' : 'machine'))) throw Error('Wrong setup code.');
        },
      };
    },
  };
}

// Only a short-lived lookup handle for Connect. A match still requires the
// device credential, a signed-in user and the end-to-end password exchange.
export async function locator(code) {
  const bytes = await promisify(scrypt)(code, 'tubs-website-lookup-v1', 32, { N: 32768, maxmem: 64 * 1024 * 1024 });
  return hash(bytes);
}

export function inviteText({ publicKey, machine, until, origin, ticket }) {
  return Buffer.from(JSON.stringify(['desktop-v1', publicKey, machine, until, origin, ticket]));
}

// Development can run in a staged checkout. A distributor may instead pin
// a published archive in Desktop and the website. Never pipe a download to
// a shell, or fetch executable code from a discovered peer.
export function installCommand(encoded, archive = process.env.TUBS_SETUP_ARCHIVE, digest = process.env.TUBS_SETUP_SHA256) {
  if (encoded !== undefined && !/^[\w-]+$/.test(encoded)) throw Error('Invalid invitation.');
  const run = encoded ? "printf '%s' '" + encoded + "' | node setup/install.mjs --invitation" : 'node setup/install.mjs';
  if (!archive && !digest) return run;
  if (!/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/[a-zA-Z0-9._/-]+$/.test(archive) || !/^[a-f0-9]{64}$/.test(digest))
    throw Error('Set a trusted HTTPS setup archive and its SHA-256 digest.');
  return `(d=$(mktemp -d) && cd "$d" && curl -fsS --proto '=https' '${archive}' -o tubs.tgz && printf '%s  tubs.tgz\\n' '${digest}' | sha256sum -c - && tar xzf tubs.tgz && ${run})`;
}
