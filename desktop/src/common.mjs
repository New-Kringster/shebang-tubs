import { once } from 'node:events';
import { createServer } from 'node:http';

// Only errors written here for people may cross IPC. Transport and parser
// errors can contain credentials, server-supplied text or project contents.
export class Notice extends Error {}
export class Unreachable extends Notice {}
export class NameTaken extends Notice {}
export function check(condition, message = 'Check the details and try again.') {
  if (!condition) throw new Notice(message);
}

export function dashboardOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {}
  check(
    url &&
      !url.username &&
      !url.password &&
      url.href === url.origin + '/' &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))),
    'Use the dashboard’s HTTPS origin or a forwarded loopback address, without a path.',
  );
  return url.origin;
}

export async function listen(handler) {
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 }, (req, res) => {
    const host = '127.0.0.1:' + server.address()?.port;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET' || req.headers.host !== host) return res.writeHead(403).end();
    try {
      handler(req, res);
    } catch {
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

export async function request(url, options = {}, timeout = 8000) {
  const signal = AbortSignal.timeout(timeout);
  let received = false;
  try {
    const res = await fetch(url, {
      ...options,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
    });
    received = true;
    if (!res.ok) {
      await res.body?.cancel();
      return { ok: false, status: res.status };
    }
    const chunks = [];
    let size = 0;
    for await (const part of res.body ?? []) {
      if ((size += part.length) > 1024 * 1024) throw new Error();
      chunks.push(part);
    }
    if (options.text) return { ok: res.ok, status: res.status, data: Buffer.concat(chunks).toString() };
    return { ok: res.ok, status: res.status, data: size ? JSON.parse(Buffer.concat(chunks)) : {} };
  } catch (error) {
    if (
      !received &&
      (error.name === 'TimeoutError' ||
        [
          'ECONNRESET',
          'UND_ERR_SOCKET',
          'ECONNREFUSED',
          'ENETUNREACH',
          'EHOSTUNREACH',
          'ENOTFOUND',
          'ETIMEDOUT',
          'UND_ERR_CONNECT_TIMEOUT',
        ].includes(error.cause?.code))
    )
      throw new Unreachable('Machine unreachable.');
    throw new Notice('No response. Check the connection and address, then try again.');
  }
}

export function post(data) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}
