import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

export type ConnectProxy = { host: string; proxy: string };

// This check gates only the location of the Connect UI. It never identifies
// an owner. The caller still needs a personal session and explicit approval.
export function privateConnectHost(req: IncomingMessage, serve?: ConnectProxy): boolean {
  const host = req.headers.host ?? '';
  if (/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)) {
    return !Object.keys(req.headers).some(h => /^(forwarded$|x-forwarded-|cf-connecting-ip$|x-real-ip$)/.test(h));
  }
  // In an explicitly configured deployment, Serve proxies the tailnet-only
  // HTTPS listener to loopback. Docker presents the bridge gateway as peer.
  if (!serve || host !== serve.host || !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::\d+)?$/.test(host) ||
      !isIP(serve.proxy) || req.socket.remoteAddress?.replace(/^::ffff:/, '') !== serve.proxy) return false;
  const h = req.headers;
  if (h['x-forwarded-proto'] !== 'https' || !h['tailscale-user-login'] ||
      h['x-real-ip'] !== undefined || h.forwarded !== undefined || h['cf-connecting-ip'] !== undefined ||
      (h['x-forwarded-host'] !== undefined && h['x-forwarded-host'] !== host)) return false;
  const ip = h['x-forwarded-for'];
  if (typeof ip !== 'string') return false;
  return (isIP(ip) === 4 && /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) ||
    (isIP(ip) === 6 && /^fd7a:115c:a1e0:/i.test(ip));
}

