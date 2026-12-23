// @ts-check
// A stand-in tubd on node:http, a way to run the CLI against it with its own
// config folder, and a zip reader to check what deploy uploads.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
export const KEY = 'tubs_live_0123456789abcdefghijklmnopqrstuvwxyz';

/**
 * @typedef {{method: string, path: string, query: URLSearchParams, headers: import('node:http').IncomingHttpHeaders, body: Buffer}} Seen
 */

/**
 * @param {{deploymentReplies?: Array<[number, any]>, tokenReplies?: Array<[number, any]>, device?: any, keys?: string[]}} [opts]
 */
export async function fakeTubd(opts = {}) {
  /** @type {Seen[]} */
  const seen = [];
  const keys = new Set(opts.keys ?? [KEY]);
  /** @type {{ set: boolean, design: unknown, css: string, markdown: string } | undefined} */
  let design;
  /** @type {Map<string, {value: string, about?: string}>} */
  const sharedKeys = new Map();
  const deploymentReplies = [...(opts.deploymentReplies ?? [])];
  const tokenReplies = [...(opts.tokenReplies ?? [[200, null]])];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = new URL(req.url ?? '/', 'http://x');
    const s = { method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: req.headers, body: Buffer.concat(chunks) };
    seen.push(s);
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };

    if (s.method === 'PUT' && s.path.startsWith('/v1/cluster/')) {
      const response = deploymentReplies.shift();
      if (response) return send(...response);
    }
    if (s.path === '/v1/agent-login/device' && s.method === 'POST') {
      return send(200, opts.device ?? {
        device_code: 'dev-secret-code',
        user_code: 'BCDF-GHJK',
        verification_uri: `${base}/#/approve`,
        verification_uri_complete: `${base}/#/approve/BCDF-GHJK`,
        expires_in: 600,
        interval: 0,
        instance: { name: 'Fake tubs', version: '9.9.9' },
      });
    }
    if (s.path === '/v1/tubs/notes/test-login' && s.method === 'POST') {
      const b = JSON.parse(s.body.toString() || '{}');
      return send(200, { url: 'https://auth.shebang.pro/oauth/test-login?ticket=t', linkExpiresAt: '2026-12-11T00:05:00Z', user: { id: 'u1', email: 'test-1@test-users.shebang.invalid', name: 'Test user', expiresAt: '2026-12-12T00:00:00Z' }, start: `https://notes.example.com${b.start ?? '/'}`, fresh: b.fresh === true });
    }
    if (s.path === '/v1/tubs/notes/browse' && s.method === 'POST') {
      const b = JSON.parse(s.body.toString() || '{}');
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
      const shot = b.shots ? { shot: jpeg } : {};
      const pages = (b.paths ?? ['/', '/settings']).map((p) => ({
        path: p, status: 200, title: 'Notes', ms: 820, errors: [], failed: [],
        ...(p === '/health' ? { kind: 'json' } : {}),
        phone: { width: 390, ...shot }, desktop: { width: 1280, ...shot },
        issues: p === '/settings' ? ['scrolls sideways at 390 px, by 120 px (table.list)'] : [],
      }));
      return send(200, { tub: 'notes', base: 'https://notes.example.com', signedIn: b.signedIn === true, ...(b.signedIn ? { user: { id: 'u1', email: 'test-1@test-users.shebang.invalid' } } : {}), pages, problems: pages.flatMap((pg) => pg.issues.map((i) => `${pg.path}: ${i}`)), ms: 2400 });
    }
    if (s.path === '/v1/agent-login/code' && s.method === 'POST') {
      const b = JSON.parse(s.body.toString() || '{}');
      if (b.code !== 'tubc_good') return send(401, { error: 'invalid_code', message: 'that connect code is not this instance\'s' });
      return send(200, { access_token: KEY, token_type: 'bearer', key_id: 'key_1', name: b.name, instance: { name: 'Fake tubs', version: '9.9.9' } });
    }
    if (s.path === '/v1/agent-login/token' && s.method === 'POST') {
      const [status, body] = tokenReplies.length > 1 ? tokenReplies.shift() : tokenReplies[0];
      return send(status, body ?? { access_token: KEY, token_type: 'bearer', key_id: 'key_1', name: 'tester@box', instance: { name: 'Fake tubs', version: '9.9.9' } });
    }

    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!bearer || !keys.has(bearer)) return send(401, { error: 'unauthorized' });

    if (s.path === '/v1/session' && s.method === 'GET') return send(200, { kind: 'key', agent: { id: 'key_1', name: 'tester@box' } });
    if (s.path === '/v1/agents/self' && s.method === 'DELETE') {
      keys.delete(bearer);
      return send(200, { revoked: true });
    }
    if (s.path === '/v1/design') {
      if (s.method === 'PUT') {
        const d = JSON.parse(s.body.toString() || '{}');
        if (!d.colors) return send(400, { error: 'bad_request', message: 'colors is an object of colours' });
        design = { set: true, design: d, css: `:root {\n  --ds-accent: ${d.colors.accent};\n}\n`, markdown: "## The owner's design system\n\nThe owner chose this look." };
      } else if (s.method === 'DELETE') design = undefined;
      return send(200, design ?? { set: false, markdown: "## The owner's design system\n\nNone set." });
    }
    if (s.path === '/v1/keys' && s.method === 'GET') {
      return send(200, { keys: [...sharedKeys].map(([key, k]) => ({ key, ...(k.about ? { about: k.about } : {}), length: k.value.length, setAt: '2026-12-12T00:00:00Z', tubs: key === 'OPENAI_API_KEY' ? ['notes'] : [] })), wanted: sharedKeys.has('STRIPE_KEY') ? [] : [{ key: 'STRIPE_KEY', about: 'Stripe secret key', tubs: ['shop'] }] });
    }
    const keyPath = /^\/v1\/keys\/([^/]+)$/.exec(s.path);
    if (keyPath && s.method === 'PUT') {
      const b = JSON.parse(s.body.toString() || '{}');
      const key = decodeURIComponent(keyPath[1]);
      const replaced = sharedKeys.has(key);
      sharedKeys.set(key, { value: b.value, about: b.about });
      return send(200, { key, length: b.value.length, setAt: '2026-12-12T00:00:00Z', replaced, tubs: key === 'OPENAI_API_KEY' ? [{ name: 'notes', applied: true }, { name: 'busy', error: 'busy deploying' }] : [] });
    }
    if (keyPath && s.method === 'DELETE') {
      const key = decodeURIComponent(keyPath[1]);
      if (!sharedKeys.delete(key)) return send(404, { error: 'not_found', message: `no shared key named ${key}` });
      return send(200, { removed: key, keptBy: key === 'OPENAI_API_KEY' ? ['notes'] : [] });
    }
    if (s.path === '/v1/rules') return send(200, { rules: ['Never spend money or sign me up for anything.', 'Use Postgres.'] });
    if (s.path === '/v1/guide') return send(200, '# How tubs work\n\nRead this first.\n', 'text/markdown; charset=utf-8');
    // An instance from before guide topics.
    if (s.path.startsWith('/v1/guide/')) return send(404, { error: 'not found' });
    const deploy = /^\/v1\/tubs\/([^/]+)$/.exec(s.path);
    const redeploy = /^\/v1\/tubs\/([^/]+)\/redeploy$/.exec(s.path);
    if (redeploy && s.method === 'POST') {
      const options = JSON.parse(s.body.toString());
      const name = redeploy[1];
      if (!options.wait && !options.onFailure) return send(200, { name });
      if (name === 'broken') return send(200, { name, health: { state: 'failed', reason: 'web keeps restarting' }, ...(options.onFailure === 'revert' ? { reverted: { from: 'broken-sha' } } : {}) });
      return send(200, { name, health: { state: 'healthy' } });
    }
    if (deploy && s.method === 'PUT' && s.query.get('onFailure') === 'revert') {
      return send(200, { name: deploy[1], health: { state: 'failed' }, reverted: { from: 'broken-sha' } });
    }
    if (s.path === '/v1/tubs/unchecked' && s.method === 'PUT') return send(422, { error: 'the tub did not pass checks', issues: [{ level: 'error', message: 'tub.yaml names no account page' }, { level: 'error', service: 'db', message: 'mounts the Docker socket' }] });
    if (s.path === '/v1/tubs/ephemeral' && s.method === 'PUT') return send(200, { name: 'ephemeral', warnings: [{ level: 'warning', message: 'No persistent volume' }] });
    if (deploy && s.method === 'PUT') return send(200, { deployed: decodeURIComponent(deploy[1]), bytes: s.body.length });
    if (/^\/v1\/tubs\/[^/]+\/export$/.test(s.path) && s.method === 'POST') return send(200, Buffer.from('PK-fake-zip-bytes'), 'application/zip');
    // deploy --wait: spaces while it waits (as tubd sends them), then the answer.
    const wait = /^\/v1\/tubs\/([^/]+)\/wait$/.exec(s.path);
    if (wait) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('  ');
      const broken = wait[1] === 'broken';
      return void setTimeout(() => res.end(JSON.stringify(broken ? { state: 'failed', service: 'web', reason: 'web keeps restarting', logs: 'boom\n', services: [] } : { state: 'healthy', services: [], timeout: s.query.get('timeout') })), 50);
    }
    // logs --follow: a few lines over time, then the stream ends.
    if (/^\/v1\/tubs\/[^/]+\/logs$/.test(s.path) && s.query.get('follow') === '1') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.write('web-1  | one\n');
      setTimeout(() => res.write('web-1  | two\n'), 30);
      return void setTimeout(() => res.end('web-1  | three\n'), 60);
    }
    if (s.path === '/v1/tubs/missing') return send(404, { error: 'no tub named missing' });
    let parsed;
    try {
      parsed = s.body.length ? JSON.parse(s.body.toString('utf8')) : undefined;
    } catch {
      parsed = undefined;
    }
    return send(200, { method: s.method, path: s.path, query: Object.fromEntries(s.query), body: parsed });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${addr.port}`;
  return { url: base, seen, keys, close: () => new Promise((r) => server.close(() => r(undefined))) };
}

/** A fresh config folder; remove it with the returned function. */
export function tempConfig() {
  const dir = mkdtempSync(path.join(tmpdir(), 'shebang-tubs-test-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Runs the CLI as a child process (async, so the in-process fake keeps serving).
 * @param {string[]} args
 * @param {{config: string, env?: Record<string, string>, cwd?: string, input?: string}} opts
 * @returns {Promise<{code: number | null, stdout: string, stderr: string}>}
 */
export function run(args, opts) {
  const env = { ...process.env, XDG_CONFIG_HOME: opts.config, ...(opts.env ?? {}) };
  delete env.SHEBANG_TUBS_URL;
  delete env.SHEBANG_TUBS_KEY;
  Object.assign(env, opts.env ?? {});
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd: opts.cwd, stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/**
 * Reads a zip through its central directory.
 * @param {Buffer} buf
 * @returns {Map<string, {data: Buffer, mode: number, flags: number}>}
 */
export function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const external = buf.readUInt32LE(p + 38);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const lNameLen = buf.readUInt16LE(offset + 26);
    const lExtraLen = buf.readUInt16LE(offset + 28);
    const start = offset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + csize);
    files.set(name, { data: method === 8 ? inflateRawSync(raw) : Buffer.from(raw), mode: external >>> 16, flags });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
