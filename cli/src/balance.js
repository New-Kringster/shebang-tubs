import { createServer, request } from 'node:http';
import { isIPv4 } from 'node:net';

function headers(input) {
  const result = { ...input };
  for (const k of ['connection', 'proxy-authorization', 'proxy-authenticate', 'keep-alive', 'upgrade',
    'transfer-encoding', 'te', 'trailer', 'host', ...(input.connection || '').toLowerCase().split(',')])
    delete result[k.trim()];
  return result;
}

export function meshTargets(members) {
  return members.flatMap(({ healthy, upstream }) => {
    if (!healthy || !upstream) return [];
    const u = new URL(upstream);
    const [a, b] = u.hostname.split('.').map(Number);
    if (u.protocol !== 'http:' || !isIPv4(u.hostname) || a !== 100 || b < 64 || b > 127 ||
        u.username || u.password || u.pathname !== '/' || u.search || u.hash) return [];
    return [u];
  });
}

// The controller key stays on the management connection. A pool never
// receives a controller credential or a replay of a write request.
export function balancer(resolveTargets) {
  let cursor = 0;
  return createServer(async (req, res) => {
    const fail = () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(503, { 'retry-after': '3' }).end('No healthy upstream');
    };
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host || '') || !req.url.startsWith('/'))
      return res.writeHead(400).end();
    let pool;
    try { pool = await resolveTargets(); } catch { return fail(); }
    if (!pool.length) return fail();
    const start = cursor++ % pool.length;
    const retry = ['GET', 'HEAD'].includes(req.method) && !req.headers['content-length'] && !req.headers['transfer-encoding'];
    let count = 0;
    function next() {
      if (res.destroyed || count >= pool.length) return fail();
      const target = pool[(start + count++) % pool.length];
      const upstream = request({ hostname: target.hostname, port: target.port || 80, method: req.method,
        path: req.url, headers: headers(req.headers) });
      const close = () => upstream.destroy();
      res.once('close', close);
      const timeout = setTimeout(close, 4000);
      upstream.once('response', response => {
        clearTimeout(timeout);
        res.writeHead(response.statusCode, headers(response.headers));
        response.on('error', () => res.destroy());
        response.pipe(res);
      });
      upstream.once('error', () => {
        clearTimeout(timeout);
        res.off('close', close);
        if (retry && !res.headersSent && !res.destroyed) next();
        else fail();
      });
      if (retry) upstream.end();
      else req.pipe(upstream);
    }
    next();
  });
}

export async function serve(port, load) {
  let cache, until = 0;
  const server = balancer(() => {
    if (Date.now() >= until) {
      until = Date.now() + 3000;
      cache = load().then(data => meshTargets(data.members));
    }
    return cache;
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  console.error('Balancing on http://127.0.0.1:' + port);
}
