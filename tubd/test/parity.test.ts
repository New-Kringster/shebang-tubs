// Agents can do whatever the dashboard does. Every request the dashboard
// makes is an action in the registry (or the sign-in plumbing before there is
// a caller), every action is open to an agent when agents have full access,
// MCP offers the same actions as tools, and docs/api.md is what the registry
// says. Plus the access modes: scoped groups, secrets, asking for more.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { allowed, GRANTABLE } from '../src/access.ts';
import { Activity } from '../src/activity.ts';
import { AgentKeys } from '../src/agents.ts';
import { createHandler, type Store } from '../src/api.ts';
import { envView } from '../src/env.ts';
import { Auth } from '../src/auth.ts';
import { Downloads } from '../src/downloads.ts';
import { InstanceSettings } from '../src/instance.ts';
import { TubError } from '../src/errors.ts';
import { WebAssets } from '../src/web.ts';
import { registry } from '../src/actions/catalog/index.ts';
import { apiDoc } from '../src/actions/doc.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.join(here, '..', 'web');

/** Requests the dashboard makes that come before there is a caller, or are the browser's own. */
const PLUMBING = [
  'GET /v1/setup', 'POST /v1/setup', 'POST /v1/session', 'DELETE /v1/session', 'POST /v1/recovery', 'POST /v1/recovery/finish',
  // Local owner identity and remote-control approvals require the actual
  // browser session. An agent key must never enroll another account.
  // A fleet invitation or role can bind the entire machine to another
  // owner. Only the signed-in owner can make or accept that decision.
  'GET /v1/leader', 'POST /v1/leader',
  'GET /v1/connect', 'POST /v1/connect', 'POST /v1/connect/sign-in', 'GET /v1/remote-dashboard',
  'GET /v1/owner/shebang/start', 'GET /v1/owner/shebang/embed', 'GET /v1/downloads/x',
];

/** Every request path the dashboard's code names: [method or '*', path with placeholders as x]. */
async function dashboardCalls(): Promise<Array<[string, string]>> {
  const src = await readFile(path.join(webDir, 'app.js'), 'utf8');
  const norm = (lit: string) => {
    let p = lit.slice(1, -1).replace(/\$\{[^}]*\}/g, 'x').split('?')[0]!;
    if (p.endsWith('/')) p += 'x';
    return p.replace(/\/x\.svg$/, '/x.svg');
  };
  const out: Array<[string, string]> = [];
  for (const m of src.matchAll(/api\(\s*'(GET|POST|PUT|DELETE)'\s*,\s*(`[^`]*`|'[^']*')/g)) out.push([m[1]!, norm(m[2]!)]);
  for (const m of src.matchAll(/(`\/v1\/[^`]*`|'\/v1\/[^']*')/g)) out.push(['*', norm(m[1]!)]);
  return out.filter(([, p]) => p.startsWith('/v1/'));
}

describe('parity: agents can do whatever the dashboard does', () => {
  it('every request the dashboard makes is an action, or sign-in plumbing', async () => {
    const calls = await dashboardCalls();
    assert.ok(calls.length > 100, `found ${calls.length} dashboard requests`);
    const missing: string[] = [];
    for (const [method, p] of calls) {
      if (PLUMBING.some((x) => (method === '*' ? x.endsWith(` ${p}`) : x === `${method} ${p}`))) continue;
      const methods = method === '*' ? ['GET', 'POST', 'PUT', 'DELETE'] : [method];
      if (!methods.some((m) => typeof registry.match(m, p) === 'object')) missing.push(`${method} ${p}`);
    }
    assert.deepEqual([...new Set(missing)], [], 'the dashboard calls these, but no action answers them: add them to src/actions/catalog/');
  });

  it('with full access, an agent may run every action', () => {
    const agent = { kind: 'key' as const, agent: { id: 'a1', name: 'claude', prefix: 'tubs_x', createdAt: '', grant: { groups: [], secrets: false } } };
    for (const a of registry.actions) assert.ok(allowed('full', agent, { group: a.group, sensitive: true }, agent.agent.grant).ok, a.id);
  });

  it('every action is described for agents, and its path parameters are its inputs', () => {
    for (const a of registry.actions) {
      assert.ok(a.doc.length > 10, `${a.id} needs a doc`);
      assert.ok(a.title, `${a.id} needs a title`);
      assert.match(a.id, /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/, a.id);
      for (const p of registry.paramsOf(a)) assert.ok(p in a.input, `${a.id}: :${p} is not an input`);
    }
  });

  it('docs/api.md is what the registry says (npm run docs to regenerate)', async () => {
    const doc = await readFile(path.join(here, '..', '..', 'docs', 'api.md'), 'utf8');
    assert.equal(doc, apiDoc(), 'docs/api.md is out of date: run npm run docs in tubd/');
  });
});

describe('access modes, secrets and MCP over HTTP', () => {
  let dir: string;
  let base: string;
  let server: http.Server;
  let auth: Auth;
  let agents: AgentKeys;
  let settings: InstanceSettings;
  let activity: Activity;
  let cookie = '';
  const calls: string[] = [];

  const store = {
    list: async () => [{ name: 'notes', createdAt: '', services: [] }],
    get: async (name: string) => {
      if (name !== 'notes') throw new TubError(404, `no tub named ${name}`);
      return { name, createdAt: '', services: [] };
    },
    start: async (name: string) => void calls.push(`start ${name}`),
    env: async (_n: string, o: { reveal?: boolean; plain?: boolean } = {}) => envView('SECRET=1\nPORT=3000\n', o),
    file: async (_n: string, rel: string) => ({ path: rel, size: 3, mtime: 'm', text: rel === '.env' ? 'SECRET=1' : 'a: 1', editable: true, lasts: 'update' }),
    export: async (name: string, o: { template?: boolean }) => {
      calls.push(`export ${name} ${o.template ? 'template' : 'full'}`);
      const f = path.join(dir, `${name}-${Date.now()}.zip`);
      await writeFile(f, 'PK');
      return f;
    },
    servicesConsent: () => ({}),
    dashboardAddress: () => ({ name: 'tub', public: true, state: 'waiting' as const }),
    renameInstance: async (n: string) => (calls.push(`rename ${n}`), { name: n, public: true, state: 'waiting' as const }),
    tunnelStatus: async () => ({ enabled: false }),
  } as unknown as Store;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-parity-'));
    auth = new Auth(dir);
    await auth.init();
    agents = new AgentKeys(dir);
    await agents.init();
    settings = new InstanceSettings(dir);
    await settings.init();
    activity = new Activity(dir);
    await activity.init();
    server = http.createServer(
      createHandler({
        agents, settings, store, auth, activity,
        fleetLeader: {
          status: async () => ({ role: 'leader' }), change: async () => ({}), preferences: async () => ({}),
        } as unknown as import('../src/fleet-leader.ts').FleetLeader,
        connectProxy: { host: 'tub.example.ts.net:7070', proxy: '172.30.0.1' },
        web: await WebAssets.load(webDir),
        downloads: new Downloads(),
        instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] },
        onboarding: { done: true, finish: async () => undefined },
      }),
    );
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const r = await req('POST', '/v1/setup', { body: { username: 'braven', password: 'owner password 1' }, headers: { 'x-tubd-csrf': '1' } });
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const req = (method: string, p: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) =>
    fetch(base + p, {
      method,
      headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  const owner = () => ({ cookie, 'x-tubd-csrf': '1' });

  /** Signs an agent in through the device flow; the owner approves with these groups. */
  async function signIn(name: string, grant?: { groups: string[]; secrets?: boolean }): Promise<Record<string, string>> {
    const dev = await (await req('POST', '/v1/agent-login/device', { body: { name } })).json();
    const ok = await req('POST', '/v1/agent-login/approve', { body: { code: dev.user_code, ...(grant ?? {}) }, headers: owner() });
    assert.equal(ok.status, 200, await ok.text());
    const tok = await (await req('POST', '/v1/agent-login/token', { body: { device_code: dev.device_code } })).json();
    return { authorization: `Bearer ${tok.access_token}` };
  }

  const mcp = async (headers: Record<string, string>, method: string, params: Record<string, unknown> = {}) => {
    const r = await req('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method, params }, headers });
    assert.equal(r.status, 200);
    return (await r.json()).result;
  };

  it('scoped: an agent runs what its groups cover, and is told how to ask for the rest', async () => {
    await req('PUT', '/v1/access', { body: { mode: 'scoped' }, headers: owner() });
    const k = await signIn('builder', { groups: ['apps'] });
    assert.equal((await req('POST', '/v1/tubs/notes/start', { headers: k })).status, 200);
    const no = await req('PUT', '/v1/instance', { body: { name: 'mine' }, headers: k });
    assert.equal(no.status, 403);
    const why = await no.json();
    assert.equal(why.group, 'settings');
    assert.match(why.error, /agents\/self\/requests/);
    // It asks; the owner approves; now it can.
    const ask = await req('POST', '/v1/agents/self/requests', { body: { groups: ['settings'], why: 'to name the instance' }, headers: k });
    assert.equal(ask.status, 200, await ask.text());
    const list = await (await req('GET', '/v1/agents', { headers: owner() })).json();
    const me = list.find((a: { name: string }) => a.name === 'builder');
    assert.deepEqual(me.asked.groups, ['settings']);
    assert.equal((await req('POST', `/v1/agents/${me.id}/request`, { body: { approve: true }, headers: owner() })).status, 200);
    assert.equal((await req('PUT', '/v1/instance', { body: { name: 'mine' }, headers: k })).status, 200);
    assert.ok(calls.includes('rename mine'));
  });

  it('scoped: secrets need their own switch (.env, full exports), templates and other files do not', async () => {
    const k = await signIn('reader', { groups: ['apps'], secrets: false });
    assert.equal((await req('GET', '/v1/tubs/notes/file?path=compose.yaml', { headers: k })).status, 200);
    const env = await req('GET', '/v1/tubs/notes/file?path=.env', { headers: k });
    assert.equal(env.status, 403);
    assert.equal((await env.json()).secrets, true);
    assert.equal((await req('POST', '/v1/tubs/notes/export', { body: { kind: 'full' }, headers: k })).status, 403);
    assert.equal((await req('POST', '/v1/tubs/notes/export', { body: { kind: 'template' }, headers: k })).status, 200);
    const masked = await req('GET', '/v1/tubs/notes/env', { headers: k });
    assert.equal(masked.status, 200, 'the keys without values need no secrets');
    // Not even a port: only the owner reads plain settings without asking for values.
    assert.deepEqual((await masked.json()).vars.map((v: { value?: string }) => v.value), [undefined, undefined]);
    assert.deepEqual((await (await req('GET', '/v1/tubs/notes/env', { headers: owner() })).json()).vars.map((v: { value?: string }) => v.value), [undefined, '3000']);
    assert.equal((await req('GET', '/v1/tubs/notes/env?reveal=true', { headers: k })).status, 403);
    const k2 = await signIn('trusted', { groups: ['apps'], secrets: true });
    assert.equal((await req('GET', '/v1/tubs/notes/file?path=.env', { headers: k2 })).status, 200);
    assert.equal((await (await req('GET', '/v1/tubs/notes/env?reveal=true', { headers: k2 })).json()).vars[0].value, '1');
  });

  it('full: an agent can do what only the owner could, the owner\'s own account included', async () => {
    const k = await signIn('boss', { groups: [] });
    assert.equal((await req('GET', '/v1/api-key', { headers: k })).status, 403);
    assert.equal((await req('PUT', '/v1/access', { body: { mode: 'full' }, headers: owner() })).status, 200);
    assert.equal((await req('GET', '/v1/api-key', { headers: k })).status, 200);
    assert.equal((await req('GET', '/v1/agents', { headers: k })).status, 200);
    assert.equal((await req('PUT', '/v1/instance', { body: { name: 'agents-run-this' }, headers: k })).status, 200);
    // The device step should only offer roles on the same private routes
    // that accept the subsequent owner approval.
    const flags = async (headers: Record<string, string>) => (await req('GET', '/v1/instance', { headers })).json();
    assert.equal((await flags(owner())).canManageFleet, true);
    assert.equal((await flags({ ...owner(), 'x-forwarded-for': '192.0.2.11' })).canManageFleet, false);
    assert.equal((await flags(k)).canManageFleet, undefined);
    // From anywhere else the owner, and nobody else, is told where that private route is.
    assert.equal((await flags({ ...owner(), 'x-forwarded-for': '192.0.2.11' })).privateDashboard, 'https://tub.example.ts.net:7070');
    assert.equal((await flags(owner())).privateDashboard, undefined);
    assert.equal((await flags(k)).privateDashboard, undefined);
    for (const path of ['/v1/leader', '/v1/leader/defaults']) {
      assert.equal((await req('GET', path)).status, 401);
      assert.equal((await req('GET', path, { headers: owner() })).status, 200);
      assert.equal((await req('GET', path, { headers: k })).status, 403);
      assert.equal((await req('POST', path, { headers: k, body: { action: 'invite' } })).status, 403);
    }
    assert.equal((await req('POST', '/v1/leader', { headers: { cookie }, body: { action: 'invite' } })).status, 403);
    // An agent may even switch agents back to scoped.
    assert.equal((await req('PUT', '/v1/access', { body: { mode: 'scoped' }, headers: k })).status, 200);
    assert.equal((await req('GET', '/v1/api-key', { headers: k })).status, 403);
  });

  it('every change and every refusal leaves a receipt naming the agent', async () => {
    const list = await (await req('GET', '/v1/activity', { headers: owner() })).json();
    const refused = list.find((r: { summary: string; ok: boolean }) => r.summary.startsWith('Changed the instance') && !r.ok);
    assert.ok(refused, 'the refused instance change has a receipt');
    assert.equal(refused.agent, 'builder');
    assert.match(refused.error, /hasn't been given/);
  });

  it('MCP: the same actions as tools, only those the key may use, with receipts', async () => {
    const k = await signIn('mcp-agent', { groups: ['apps'] });
    const init = await mcp(k, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.protocolVersion, '2025-06-18');
    assert.match(init.instructions, /guide_get/);
    const names = (await mcp(k, 'tools/list')).tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes('tub_start'));
    assert.ok(names.includes('guide_get'));
    assert.ok(!names.includes('instance_set'), 'tools the key may not use are hidden');
    const started = await mcp(k, 'tools/call', { name: 'tub_start', arguments: { name: 'notes' } });
    assert.ok(!started.isError, JSON.stringify(started));
    assert.deepEqual(started.structuredContent, { started: 'notes' });
    const refused = await mcp(k, 'tools/call', { name: 'instance_set', arguments: { name: 'x' } });
    assert.equal(refused.isError, true);
    const bad = await mcp(k, 'tools/call', { name: 'tub_get', arguments: {} });
    assert.match(bad.content[0].text, /name is required/);
    const exported = await mcp(k, 'tools/call', { name: 'tub_export', arguments: { name: 'notes', kind: 'template' } });
    assert.match(exported.structuredContent.url, /\/v1\/downloads\//);
    assert.equal((await fetch(exported.structuredContent.url)).status, 200, 'the link downloads');
    const list = await (await req('GET', '/v1/activity', { headers: owner() })).json();
    assert.ok(list.some((r: { agent?: string; summary: string }) => r.agent === 'mcp-agent' && r.summary === 'Started notes'));
    // Without a key there is no MCP.
    assert.equal((await req('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: owner() })).status, 401);
  });

  it('lists every action with whether the caller may run it', async () => {
    const k = await signIn('lister', { groups: ['builds'] });
    const list = await (await req('GET', '/v1/actions', { headers: k })).json();
    assert.equal(list.length, registry.actions.length);
    const start = list.find((a: { id: string }) => a.id === 'tub.start');
    assert.equal(start.allowed, false);
    assert.equal(start.group, 'apps');
    assert.ok(list.find((a: { id: string }) => a.id === 'tub.source.set').allowed);
    assert.deepEqual(Object.keys(start.input.properties), ['name']);
    assert.ok(GRANTABLE.includes('terminal'));
  });
});
