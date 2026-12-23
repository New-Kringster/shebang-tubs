// One workspace per process. A fresh grant invalidates the previous one.
import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const digest = value => createHash('sha256').update(value).digest();
export function workspace({ owner, files, read, apply, now = Date.now }) {
  if (!owner || owner.length < 32) throw Error('Set a random BOARD_OWNER first');
  const admin = digest(owner);
  let grant;
  return createServer({ requestTimeout: 15000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const send = (code, value) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      const path = req.url;
      if (req.method === 'GET' && Object.hasOwn(files, path)) {
        const [file, type] = files[path];
        const content = readFileSync(file);
        res.writeHead(200, { 'Content-Type': type });
        return res.end(content);
      }
      const key = /^Bearer ([a-zA-Z0-9_-]+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (!key) return send(401, { error: 'Key required' });
      const hash = digest(key);
      const isOwner = timingSafeEqual(hash, admin);
      const valid = () => isOwner || (grant && now() < grant.until && timingSafeEqual(hash, grant.hash));
      if (!valid()) return send(401, { error: 'Invalid or expired key' });
      if (path === '/agent') {
        if (!isOwner) return send(403, { error: 'Owner only' });
        if (req.method === 'DELETE') {
          grant = undefined;
          return send(200, { revoked: true });
        }
        if (req.method === 'POST') {
          const token = randomBytes(32).toString('base64url');
          grant = { hash: digest(token), until: now() + 3600000 };
          return send(201, { token, until: grant.until });
        }
      }
      if (path === '/state' && req.method === 'GET') return send(200, read());
      if (path !== '/actions' || req.method !== 'POST') return send(404, { error: 'Unknown operation' });
      if (req.headers['content-type'] !== 'application/json') return send(415, { error: 'Expected JSON' });
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4096) return send(413, { error: 'Action too large' });
        chunks.push(chunk);
      }
      let action;
      try { action = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return send(400, { error: 'Invalid JSON' }); }
      if (!valid()) return send(401, { error: 'Access expired' });
      const [status, result] = apply(action, isOwner ? 'owner' : 'agent');
      send(status, result);
    } catch { send(500, { error: 'Workspace unavailable' }); }
  });
}
