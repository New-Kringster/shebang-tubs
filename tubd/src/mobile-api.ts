// The mobile API: what the shebang tubs app on the owner's phone calls, at
// /mobile/v1/ on any of the dashboard's addresses (Mobile connect's
// m-<uuid>.tubs.dev is the one meant for it). It is its own small API for
// what a phone does, not the dashboard's: a glance at the instance, the
// requests waiting for the owner, and the owner's answer.
//
// No cookies and no bearer keys. Every call but the first two is signed by
// the phone's access key (src/devices.ts), and every answer to a request is
// signed again by its Face ID key, so whatever carries the traffic can't act
// as the owner. Because nothing here rides on a cookie, there is no CSRF check.
//
//   GET    /mobile/v1/hello            open: the instance and how its owner proves who they are
//                                     -> {api: 1, instance: {uuid, name, version}, owner, signIn: {password, shebang: {issuer, clientId} | null}}
//   POST   /mobile/v1/devices          open: {name, keys: {access, approve}, proof: {password: {username, password}} | {shebang: {idToken}}}
//                                     -> 201 {device, instance}; a password only from the owner's own network while the dashboard is private
// Signed (headers tubs-device, tubs-time, tubs-signature over requestMessage):
//   GET    /mobile/v1/overview         -> {instance, tubs: [{name, state, url?, icon?, iconUrl?, color?, group?, activity?}], pending}
//   GET    /mobile/v1/requests         -> {requests: [{id, kind, title, detail, createdAt, expiresAt}]}
//   GET    /mobile/v1/alerts           -> {alerts: [{id, event, level, title, detail?, tub?, at}]}, newest first
//   POST   /mobile/v1/requests/:id     {decision: approve|deny}, plus tubs-approval over approvalMessage -> {id, decision}
//   GET    /mobile/v1/devices/self     -> {device}
//   DELETE /mobile/v1/devices/self     signs this phone out -> {device}
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Activity } from './activity.ts';
import type { Alerts } from './alerts.ts';
import { GROUP_WORDS, DEFAULT_GRANT, type AccessMode, type Group } from './access.ts';
import type { AgentKeys } from './agents.ts';
import type { Auth } from './auth.ts';
import { keysNonce, type Device, type Devices, type SherlockTokens } from './devices.ts';
import { TubError } from './errors.ts';
import type { TubInfo } from './store.ts';

export const MOBILE_PREFIX = '/mobile/v1/';
const MAX_BODY = 16 * 1024;

export interface MobileDeps {
  auth: Pick<Auth, 'needsSetup' | 'hasOwner' | 'methods' | 'shebangSub' | 'verifyOwner' | 'checkShebangOwner'>;
  devices: Pick<Devices, 'enroll' | 'revoke' | 'checkRequest' | 'checkApproval'>;
  /** sherlock ID tokens for the tubs app; without it phones sign in with the password only. */
  tokens?: Pick<SherlockTokens, 'issuer' | 'clientId' | 'check'>;
  store: { list(): Promise<TubInfo[]> };
  agents?: Pick<AgentKeys, 'pending' | 'approve' | 'deny'> & Partial<Pick<AgentKeys, 'list' | 'answer'>>;
  /** The agent access mode: grant requests only matter while scoped. */
  access?: () => AccessMode;
  activity?: Pick<Activity, 'add'>;
  /** The alert feed the app shows. */
  alerts?: Pick<Alerts, 'get'>;
  instance: { uuid: () => string; name: () => string; version: string };
}

/** What the phone shows for a tub at a glance. */
export type TubState = 'running' | 'stopped' | 'partial' | 'unhealthy' | 'busy';

export interface MobileRequest {
  /** <kind's short name>.<its own id>, e.g. agent.ABCD-EFGH. */
  id: string;
  kind: 'agent-sign-in' | 'agent-grant';
  /** In tubd's words, what saying yes does. */
  title: string;
  detail: Record<string, string>;
  createdAt: string;
  expiresAt: string;
}

/**
 * Answers a /mobile/v1/ request. `client` is the caller's address for
 * sign-in lockouts; `privateHere` says the request came through a public
 * address while the owner keeps the dashboard private.
 */
export async function mobileRoute(req: IncomingMessage, res: ServerResponse, url: URL, deps: MobileDeps, opts: { client: string; privateHere: boolean }): Promise<void> {
  const { auth, devices, tokens, store, agents, activity, instance } = deps;
  const method = req.method ?? 'GET';
  const p = url.pathname;
  const about = () => ({ uuid: instance.uuid(), name: instance.name(), version: instance.version });
  const body = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readBody(req);

  if (p === '/mobile/v1/hello' && method === 'GET') {
    const shebang = tokens?.clientId && auth.shebangSub ? { issuer: tokens.issuer, clientId: tokens.clientId } : null;
    return send(res, 200, { api: 1, instance: about(), owner: !auth.needsSetup, signIn: { password: auth.methods.password, shebang } });
  }

  if (p === '/mobile/v1/devices' && method === 'POST') {
    const b = json(body);
    const keys = isObj(b.keys) ? b.keys : {};
    const access = str(keys.access);
    const approve = str(keys.approve);
    const proof = isObj(b.proof) ? b.proof : {};
    let ownerId: string;
    let via: Device['via'];
    if (auth.needsSetup) throw new TubError(409, 'this instance has no owner yet: create one in the dashboard first');
    if (isObj(proof.shebang)) {
      if (!tokens?.clientId) throw new TubError(501, 'signing in with shebang from the app is not set up on this instance');
      const who = await tokens.check(str(proof.shebang.idToken), keysNonce(access, approve));
      ownerId = await auth.checkShebangOwner(opts.client, who);
      via = 'shebang';
    } else if (isObj(proof.password)) {
      // Like the dashboard's own sign-in: a private dashboard takes passwords only on the owner's network.
      if (opts.privateHere) throw new TubError(403, 'the dashboard is private: add this phone from your own network, or sign in with shebang');
      ownerId = await auth.verifyOwner(opts.client, str(proof.password.username), str(proof.password.password));
      via = 'password';
    } else {
      throw new TubError(400, 'proof is {password: {username, password}} or {shebang: {idToken}}');
    }
    const device = await devices.enroll(str(b.name), access, approve, via, ownerId);
    await activity?.add({ actor: 'owner', summary: `Signed in phone ${device.name} (${via === 'shebang' ? 'with shebang' : 'with the password'})`, ok: true, ms: 0 });
    return send(res, 201, { device, instance: about() });
  }

  // Everything else is signed by a phone.
  const device = devices.checkRequest({
    instance: instance.uuid(),
    device: header(req, 'tubs-device') ?? '',
    time: header(req, 'tubs-time') ?? '',
    signature: header(req, 'tubs-signature') ?? '',
    method,
    target: url.pathname + url.search,
    body,
  });

  if (!auth.hasOwner(device.ownerId ?? 'legacy')) throw new TubError(401, 'owner removed');
  if (p === '/mobile/v1/overview' && method === 'GET') {
    const tubs = (await store.list()).filter((t) => !t.tags?.includes('hidden')).map(glance);
    return send(res, 200, { instance: about(), tubs, pending: requests(agents, deps.access).length });
  }
  if (p === '/mobile/v1/requests' && method === 'GET') return send(res, 200, { requests: requests(agents, deps.access) });
  if (p === '/mobile/v1/alerts' && method === 'GET') {
    const recent = deps.alerts ? (await deps.alerts.get({ limit: 50 })).recent : [];
    return send(res, 200, { alerts: recent.map(({ sent: _s, ...a }) => a) });
  }

  const m = /^\/mobile\/v1\/requests\/([^/]+)$/.exec(p);
  if (m && method === 'POST') {
    const id = decodeURIComponent(m[1]!);
    const decision = str(json(body).decision);
    if (decision !== 'approve' && decision !== 'deny') throw new TubError(400, 'decision is approve or deny');
    devices.checkApproval(device.id, { instance: instance.uuid(), request: id, decision, time: header(req, 'tubs-time') ?? '', signature: header(req, 'tubs-approval') ?? '' });
    const want = requests(agents, deps.access).find((r) => r.id === id);
    if (!want) throw new TubError(404, 'that request is no longer waiting: it was answered or it expired');
    const began = Date.now();
    const what =
      want.kind === 'agent-grant'
        ? `${decision === 'approve' ? 'Gave' : 'Refused'} agent ${want.detail.name} ${want.detail.wants} from phone ${device.name}`
        : `${decision === 'approve' ? 'Approved' : 'Denied'} agent ${want.detail.name} from phone ${device.name}`;
    try {
      if (want.kind === 'agent-grant') await agents!.answer!(id.slice('grant.'.length), decision === 'approve', DEFAULT_GRANT);
      else if (decision === 'approve') await agents!.approve(id.slice('agent.'.length));
      else agents!.deny(id.slice('agent.'.length));
    } catch (err) {
      await activity?.add({ actor: 'owner', summary: what, ok: false, error: (err as Error).message, ms: Date.now() - began });
      throw err;
    }
    await activity?.add({ actor: 'owner', summary: what, ok: true, ms: Date.now() - began });
    return send(res, 200, { id, decision });
  }

  if (p === '/mobile/v1/devices/self' && method === 'GET') return send(res, 200, { device });
  if (p === '/mobile/v1/devices/self' && method === 'DELETE') {
    await devices.revoke(device.id);
    await activity?.add({ actor: 'owner', summary: `Signed out phone ${device.name}`, ok: true, ms: 0 });
    return send(res, 200, { device });
  }
  return send(res, 404, { error: 'not_found' });
}

/** Everything waiting for the owner, newest first: agents signing in, and scoped agents asking for more. */
function requests(agents: MobileDeps['agents'], access: MobileDeps['access']): MobileRequest[] {
  const signIns: MobileRequest[] = (agents?.pending() ?? []).map((a) => ({ id: `agent.${a.userCode}`, kind: 'agent-sign-in', title: `Let agent ${a.name} sign in`, detail: { name: a.name, url: a.url, code: a.userCode }, createdAt: a.createdAt, expiresAt: a.expiresAt }));
  const scoped = (access?.() ?? 'scoped') === 'scoped';
  const asks: MobileRequest[] = scoped
    ? (agents?.list?.() ?? [])
        .filter((k) => k.asked)
        .map((k) => {
          const a = k.asked!;
          const wants = [...a.groups.map((g) => (GROUP_WORDS[g as Group] ?? g).split(':')[0]!.toLowerCase()), ...(a.secrets ? ['seeing secrets'] : [])].join(', ');
          // A request waits until answered; the phone shows it for a week.
          return { id: `grant.${k.id}`, kind: 'agent-grant', title: `Let agent ${k.name} do more: ${wants}`, detail: { name: k.name, wants, ...(a.why ? { why: a.why } : {}) }, createdAt: a.at, expiresAt: new Date(Date.parse(a.at) + 7 * 86_400_000).toISOString() };
        })
    : [];
  return [...signIns, ...asks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function glance(t: TubInfo): { name: string; state: TubState; url?: string; icon?: string; iconUrl?: string; color?: string; group?: string; activity?: string } {
  return {
    name: t.name,
    state: stateOf(t),
    ...(t.publicUrl ?? t.url ? { url: t.publicUrl ?? t.url } : {}),
    ...(t.icon ? { icon: t.icon } : {}),
    ...(t.iconUrl ? { iconUrl: t.iconUrl } : {}),
    ...(t.color ? { color: t.color } : {}),
    ...(t.group ? { group: t.group } : {}),
    ...(t.activity ? { activity: t.activity } : {}),
  };
}

export function stateOf(t: Pick<TubInfo, 'services' | 'activity'>): TubState {
  if (t.activity) return 'busy';
  const up = t.services.filter((s) => s.state === 'running');
  // A one-shot that finished cleanly (a migration) counts as done, not down.
  const down = t.services.filter((s) => s.state !== 'running' && !(s.state === 'exited' && s.exitCode === 0));
  if (!up.length) return 'stopped';
  if (up.some((s) => s.health === 'unhealthy')) return 'unhealthy';
  return down.length ? 'partial' : 'running';
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new TubError(413, 'body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function json(body: Buffer): Record<string, unknown> {
  if (!body.length) return {};
  let v: unknown;
  try {
    v = JSON.parse(body.toString('utf8'));
  } catch {
    throw new TubError(400, 'body must be JSON');
  }
  if (!isObj(v)) throw new TubError(400, 'body must be a JSON object');
  return v;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v || undefined;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body) + '\n');
}
