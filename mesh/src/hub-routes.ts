// mesh hub routes (src/hub.ts). Three kinds of caller:
//
// The account's owner or their tools, with an account key (Authorization:
// Bearer shebang_acct_...), on the public API. 501 when the hub is not set up,
// 403 when the account is suspended:
//   GET    /v1/hub                       everything: {endpoint, ready, block, assistSubnet, limits, networks, nodes, rules, sshKeys, layout}
//   PUT    /v1/hub/networks/:name        {isolated?, enforce?, color?, description?} makes (201) or changes (200) a network; each
//                                        network gets a subnet of the account's block (15 at most; the 16th is for assist
//                                        guests). isolated: cut off from every other network. enforce: its traffic always
//                                        goes through the hub rather than straight between machines
//   DELETE /v1/hub/networks/:name        409 {reason: in-use} while machines, rules or sessions use it
//   GET    /v1/hub/nodes                 -> {nodes: [{id, name, kind, network, address, online, lastHandshakeAt,
//                                            endpoint, rxBytes, txBytes, inBps, outBps, disabled,
//                                            direct: {relay?: guest|off|enforced|client, peers: [{id, state, endpoint}]}, ...}]}
//   PATCH  /v1/hub/nodes/:id|:name       {name?, network?, disabled?, deviceType?}; a new network means a new address in its subnet
//   DELETE /v1/hub/nodes/:id|:name       removes the machine and the rules that name it
//   GET    /v1/hub/rules
//   PUT    /v1/hub/rules                 {rules: [{from, to, ports?, description?}]} replaces them all, checked first
//   POST   /v1/hub/rules                 {from, to, ports?, description?, bothWays?, viaHub?} adds a rule and optionally its reverse atomically (201)
//   PUT /v1/hub/rules/:id/route {viaHub} applies to both directions
//   PUT /v1/hub/rules/:id
//   DELETE /v1/hub/rules/:id
//                                        from/to: a network name, node:<name>, or * (every device);
//                                        ports: any (default), icmp, 22 (tcp and udp), 22/tcp, 53/udp, 8000-8100/tcp
//   PUT    /v1/hub/ssh-keys              {keys: [ssh public key]} the account's default keys for assist sessions
//   GET    /v1/hub/codes                 join codes still usable (never the codes themselves)
//   POST   /v1/hub/codes                 {network?, name?, uses?, ttlMinutes?, deviceType?} -> {code, commands: {unix, join, container}, ...} (201)
//   DELETE /v1/hub/codes/:id
//   GET    /v1/hub/assist                the account's assist sessions, newest first
//   POST   /v1/hub/assist                {label?, ownerName?, ttlMinutes?, from?, sshKeys?, forwards?: [{port, name}]}
//                                        -> {session, link} (201); send the link to the person being helped
//   GET    /v1/hub/assist/:id            -> the session, with guest.ssh and guest.knownHosts once it has joined; state is
//                                        waiting, joining (joined, but the hub hasn't seen its handshake yet), connected or ended
//   DELETE /v1/hub/assist/:id            ends it: the guest is cut off at the hub and its program removes itself
//   GET    /v1/hub/flows?since=&node=&verdict=allowed|denied&limit=   flows through the hub, newest first
//   GET    /v1/hub/traffic               live: {totals: {bps, hubBps, directBps}, links: [{via: hub|direct, from, to,
//                                          bps: {out, in}, bytes (last minute), ports}], denied: [{from, to, attempts, ports,
//                                          lastAt}], nodes: [{id, name, inBps, outBps, rxBps, txBps (the hub's side)}]}
//   PUT    /v1/hub/layout                {positions: {"hub" | "assist" | "net:<name>" | "node:<id>": {x, y}}} where the web UI's map puts things
//
// Machines, with the machine token they got when joining (Bearer shebang_node_...):
//   POST   /hub/v1/join                  {code, publicKey, hostname?, os?, hostKey? (assist)} -> {token, node, hub, ...} (201)
//   GET    /hub/v1/node?etag=&wait=<0-25 s>&caps=direct   its config (with its filter and direct peers); waits for a
//                                        change when etag is current. 410 once removed.
//   POST   /hub/v1/node/report           {listenPort, lan, peers: [{publicKey, state, endpoint, lastHandshake, rx, tx}], denied}
//   DELETE /hub/v1/node                  leaves (a guest's session ends)
//   POST   /hub/v1/node/events           {type: ssh-open|ssh-close, detail?} a guest's SSH activity, for its page
// Anyone:
//   GET    /j/:code                      the join script (sh), GET /a/:code and /a/:code.ps1 the assist scripts
//   GET    /hub/dl/:file                 client builds; GET /hub/dl/SHA256SUMS
//   GET    /assist/:token                the guest's page; /assist/:token/status, POST /assist/:token/stop (E-Stop)
//
// The hub agent, with HUB_AGENT_SECRET, on its own listener (HUB_AGENT_PORT, never public):
//   POST   /agent/hello                  {publicKey}
//   GET    /agent/state?after=<version>&wait=<0-25 s>   -> {version, state}
//   POST   /agent/report                 {peers, flows, denied}
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { assistPageHtml } from './assist-page.ts';
import { bearer, cookie, cookies, HttpError, readBody, send } from './http.ts';
import { Hub, normalizeCode } from './hub.ts';
import { assistPs1, assistScript, failPs1, failScript, joinScript, type ClientSums } from './hub-scripts.ts';
import type { Account } from './host.ts';

const seconds = (v: string | null, max: number): number => Math.min(max, Math.max(0, Number(v ?? 0) || 0)) * 1000;

export async function hubOwnerRoutes(hub: Hub | undefined, account: Account, req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<void> {
  if (!hub) throw new HttpError(501, 'the mesh hub is not set up');
  const p = url.pathname;
  if (p === '/v1/hub' && method === 'GET') return send(res, 200, await hub.open(account));
  if (p === '/v1/hub/nodes' && method === 'GET') return send(res, 200, { nodes: hub.view(account).nodes });
  if (p === '/v1/hub/rules' && method === 'GET') return send(res, 200, { rules: hub.view(account).rules });
  if (p === '/v1/hub/rules' && method === 'PUT') return send(res, 200, { rules: await hub.putRules(account, (await readBody(req)).rules) });
  if (p === '/v1/hub/rules' && method === 'POST') return send(res, 201, await hub.addRule(account, await readBody(req)));
  if (p === '/v1/hub/ssh-keys' && method === 'PUT') return send(res, 200, { keys: await hub.putSshKeys(account, (await readBody(req)).keys) });
  if (p === '/v1/hub/codes' && method === 'GET') return send(res, 200, { codes: hub.codes(account) });
  if (p === '/v1/hub/codes' && method === 'POST') return send(res, 201, await hub.createCode(account, await readBody(req)));
  if (p === '/v1/hub/assist' && method === 'GET') return send(res, 200, { sessions: hub.sessions(account) });
  if (p === '/v1/hub/assist' && method === 'POST') return send(res, 201, await hub.createSession(account, await readBody(req)));
  if (p === '/v1/hub/flows' && method === 'GET') return send(res, 200, hub.flows(account, url.searchParams));
  if (p === '/v1/hub/traffic' && method === 'GET') return send(res, 200, hub.liveTraffic(account));
  if (p === '/v1/hub/layout' && method === 'PUT') return send(res, 200, { positions: await hub.putLayout(account, (await readBody(req)).positions) });

  let m = /^\/v1\/hub\/networks\/([^/]+)$/.exec(p);
  if (m) {
    const name = decodeURIComponent(m[1]!);
    if (method === 'PUT') {
      const r = await hub.putNetwork(account, name, await readBody(req));
      return send(res, r.created ? 201 : 200, r.network);
    }
    if (method === 'DELETE') return (await hub.deleteNetwork(account, name), send(res, 200, { deleted: true }));
  }
  m = /^\/v1\/hub\/nodes\/([^/]+)$/.exec(p);
  if (m) {
    const id = decodeURIComponent(m[1]!);
    if (method === 'PATCH') return send(res, 200, await hub.patchNode(account, id, await readBody(req)));
    if (method === 'DELETE') return (await hub.removeNode(account, id), send(res, 200, { deleted: true }));
  }
  m = /^\/v1\/hub\/rules\/([^/]+)\/route$/.exec(p);
  if (m && method === 'PUT') return send(res, 200, await hub.setLinkRoute(account, decodeURIComponent(m[1]!), (await readBody(req)).viaHub));
  m = /^\/v1\/hub\/rules\/([^/]+)$/.exec(p);
  if (m && method === 'PUT') return send(res, 200, await hub.updateRulePorts(account, decodeURIComponent(m[1]!), await readBody(req)));
  if (m && method === 'DELETE') return (await hub.deleteRule(account, decodeURIComponent(m[1]!)), send(res, 200, { deleted: true }));
  m = /^\/v1\/hub\/codes\/([^/]+)$/.exec(p);
  if (m && method === 'DELETE') return (await hub.deleteCode(account, decodeURIComponent(m[1]!)), send(res, 200, { deleted: true }));
  m = /^\/v1\/hub\/assist\/([^/]+)$/.exec(p);
  if (m) {
    const id = decodeURIComponent(m[1]!);
    if (method === 'GET') return send(res, 200, hub.session(account, id));
    if (method === 'DELETE') return send(res, 200, await hub.endSession(account, id));
  }
  throw new HttpError(404, 'not found');
}

/** The client builds in HUB_CLIENT_DIR and their SHA-256, read once and again when the folder changes. */
export class ClientBuilds {
  private readonly dir?: string;
  private sums: ClientSums = {};
  private at = 0;
  constructor(dir?: string) {
    this.dir = dir;
  }
  async get(): Promise<ClientSums> {
    if (!this.dir) return {};
    const m = (await stat(this.dir).catch(() => undefined))?.mtimeMs ?? 0;
    if (m !== this.at) {
      const next: ClientSums = {};
      for (const f of await readdir(this.dir).catch(() => [] as string[])) {
        if (!/^shebang-mesh-[a-z]+-[a-z0-9]+(\.exe)?$/.test(f)) continue;
        next[f] = createHash('sha256').update(await readFile(path.join(this.dir, f))).digest('hex');
      }
      this.sums = next;
      this.at = m;
    }
    return this.sums;
  }
  file(name: string): string | undefined {
    return this.dir && name in this.sums ? path.join(this.dir, name) : undefined;
  }
}

const clientIp = (req: IncomingMessage): string => {
  const h = (k: string) => {
    const v = req.headers[k];
    return (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
  };
  return h('cf-connecting-ip') ?? h('x-real-ip') ?? h('x-forwarded-for') ?? req.socket.remoteAddress ?? 'unknown';
};

const text = (res: ServerResponse, body: string, type = 'text/x-shellscript') => {
  res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(body);
};

/**
 * Answers the hub's public paths, or returns false for anything else so the
 * rest of the public API can.
 */
export async function hubPublicRoutes(hub: Hub | undefined, builds: ClientBuilds, req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<boolean> {
  const p = url.pathname;
  const isHub = p.startsWith('/hub/') || p.startsWith('/assist/') || /^\/[ja]\/[^/]+$/.test(p);
  if (!isHub) return false;
  if (!hub) throw new HttpError(501, 'the mesh hub is not set up');
  const server = hub.cfg.publicUrl;

  // Validate without consuming a use. Keep codes out of request URLs and logs.
  if (p === '/hub/v1/join/check' && method === 'POST') {
    const { code } = await readBody(req);
    if (typeof code !== 'string' || !hub.codeUsable(code, 'device', clientIp(req)))
      throw new HttpError(400, 'This join code is invalid, expired or used up. Ask the head owner for a new code.');
    send(res, 200, { usable: true });
    return true;
  }
  if (p === '/hub/v1/join' && method === 'POST') return (send(res, 201, await hub.join(await readBody(req), clientIp(req))), true);
  if (p === '/hub/v1/gateway' && method === 'GET') return (send(res, 200, { version: 1 }), true);
  if (p === '/hub/v1/gateway' && method === 'POST') return (send(res, 200, hub.gateway(await readBody(req, 2 * 1024 * 1024))), true);
  if (p === '/hub/v1/node') {
    const node = hub.nodeByToken(bearer(req));
    if (method === 'GET') return (send(res, 200, await hub.pollConfig(node, url.searchParams.get('etag') ?? undefined, seconds(url.searchParams.get('wait'), 25), url.searchParams.get('caps') ?? undefined)), true);
    if (method === 'DELETE') return (await hub.leave(node), send(res, 200, { left: true }), true);
  }
  if (p === '/hub/v1/node/project') {
    const node = hub.nodeByToken(bearer(req));
    if (method === 'GET') return (send(res, 200, hub.projectOf(node)), true);
    if (method === 'PUT') return (send(res, 200, await hub.setProject(node, await readBody(req))), true);
  }
  if (p === '/hub/v1/node/report' && method === 'POST') return (send(res, 200, hub.nodeReport(hub.nodeByToken(bearer(req)), await readBody(req))), true);
  if (p === '/hub/v1/node/events' && method === 'POST') {
    await hub.guestEvent(hub.nodeByToken(bearer(req)), await readBody(req));
    return (send(res, 200, { ok: true }), true);
  }

  if (p.startsWith('/hub/dl/') && method === 'GET') {
    const sums = await builds.get();
    const name = p.slice('/hub/dl/'.length);
    if (name === 'SHA256SUMS') return (text(res, Object.entries(sums).map(([f, s]) => `${s}  ${f}\n`).join(''), 'text/plain'), true);
    const file = builds.file(name);
    if (!file) throw new HttpError(404, 'no such client build');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'cache-control': 'public, max-age=300', 'content-disposition': `attachment; filename="${name}"` });
    return (res.end(body), true);
  }

  const script = /^\/([ja])\/([^/]+?)(\.ps1)?$/.exec(p);
  if (script && method === 'GET') {
    const [, kind, raw, ps1] = script;
    const code = normalizeCode(decodeURIComponent(raw!));
    const pretty = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
    const ok = hub.codeUsable(code, kind === 'j' ? 'device' : 'assist', clientIp(req));
    const sums = await builds.get();
    if (kind === 'j') {
      if (ps1) return (text(res, failPs1('Joining Windows machines for good is not available yet; assist sessions work on Windows.'), 'text/plain'), true);
      return (text(res, ok ? joinScript(server, pretty, sums) : failScript('This join code is unknown, used up or expired. Ask for a new one.')), true);
    }
    if (ps1) return (text(res, ok ? assistPs1(server, pretty, sums) : failPs1('This assist link has ended or was already used. Ask for a new one.'), 'text/plain'), true);
    return (text(res, ok ? assistScript(server, pretty, sums) : failScript('This assist link has ended or was already used. Ask for a new one.')), true);
  }

  const page = /^\/assist\/([A-Za-z0-9_-]{20,64})(\/status|\/stop)?$/.exec(p);
  if (page) {
    const token = page[1]!;
    if (!page[2] && method === 'GET') {
      const opened = await hub.openPage(token, cookies(req).sbs_assist);
      const code = opened.mine ? await hub.pageCode(token) : undefined;
      const nonce = randomBytes(16).toString('base64');
      const headers: Record<string, string | string[]> = {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      };
      if (opened.claimNew) headers['set-cookie'] = cookie('sbs_assist', opened.claimNew, { maxAge: 86_400, path: `/assist/${token}`, secure: server.startsWith('https:') });
      res.writeHead(200, headers);
      res.end(assistPageHtml({ session: opened.session, mine: opened.mine, code, publicUrl: server, token, nonce }));
      return true;
    }
    if (page[2] === '/status' && method === 'GET') return (send(res, 200, hub.pageStatus(token)), true);
    if (page[2] === '/stop' && method === 'POST') {
      if (req.headers['x-shebang-assist'] !== '1') throw new HttpError(400, 'send x-shebang-assist: 1');
      await hub.stopByPage(token);
      return (send(res, 200, hub.pageStatus(token)), true);
    }
  }
  throw new HttpError(404, 'not found');
}

/** The hub agent's listener: a shared secret, compared in constant time. */
export function createHubAgentHandler(hub: Hub, secret: string) {
  const want = createHash('sha256').update(secret).digest();
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://agent');
    const method = req.method ?? 'GET';
    try {
      const got = createHash('sha256').update(bearer(req) ?? '').digest();
      if (!timingSafeEqual(got, want)) throw new HttpError(401, 'wrong agent secret');
      if (url.pathname === '/agent/hello' && method === 'POST') return (await hub.agentHello((await readBody(req)).publicKey), send(res, 200, { ok: true }));
      if (url.pathname === '/agent/state' && method === 'GET') {
        const after = url.searchParams.get('after');
        return send(res, 200, await hub.pollAgent(after ? Number(after) : undefined, seconds(url.searchParams.get('wait'), 25)));
      }
      if (url.pathname === '/agent/report' && method === 'POST') return send(res, 200, hub.agentReport(await readBodyLarge(req)));
      throw new HttpError(404, 'not found');
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error(`hub agent ${method} ${url.pathname}: ${(err as Error).stack ?? err}`);
      return send(res, 500, { error: 'internal error' });
    }
  };
}

/** Agent reports carry many flows: up to 8 MB. */
async function readBodyLarge(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 8 * 1024 * 1024) throw new HttpError(413, 'report too large');
    chunks.push(c as Buffer);
  }
  const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new HttpError(400, 'body must be a JSON object');
  return v as Record<string, unknown>;
}
