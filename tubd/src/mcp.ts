// MCP over HTTP at POST /mcp: every action in the registry is a tool, typed
// from its input, named with underscores (tub.start is tub_start). Agents
// authenticate with the same key as the API (Authorization: Bearer), see only
// the tools their access allows, and every change gets a receipt, as over
// HTTP. Plain JSON responses (Streamable HTTP without a stream): tubd never
// sends requests or notifications to the client.
//
// Clients that speak MCP over stdio use `shebang-tubs mcp`, which forwards
// to this endpoint with the saved key.
import { copyFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { allowed, type Caller } from './access.ts';
import { errorReply, type HandlerDeps } from './api.ts';
import { tempDir } from './archive.ts';
import { registry } from './actions/catalog/index.ts';
import { fill, isReply, sensitiveFor, type Action, type CallCtx, type Reply } from './actions/registry.ts';
import { check, jsonSchema, type Shape } from './actions/schema.ts';
import { TubError } from './errors.ts';

export const MCP_PATH = '/mcp';
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `This is a shebang tubs instance (tubd): it hosts apps ("tubs"), each a folder with a compose.yaml, its data and secrets.
Read guide_get first: it says how to build and deploy tubs here. Every tool is also an HTTP route (GET /v1/actions lists them).
Changes leave receipts the owner sees. If a tool is missing or refused, your access doesn't cover it: agents_self_request asks the owner for more.
Do things yourself. Ask questions in your own chat. Only when the owner has to do something in Tubs (sign in to GitHub, enter a key), call ui_show to open that card in front of them, then ui_request_get with wait. Don't tell them where to click.`;

export const toolName = (id: string): string => id.replace(/[.-]/g, '_');

interface McpContext {
  deps: HandlerDeps;
  caller: Caller & { kind: 'key' };
  request: Omit<CallCtx, 'caller' | 'by' | 'agent' | 'raw'>;
}

interface RpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse, ctx: McpContext): Promise<void> {
  if (req.method === 'GET') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
    return void res.end(JSON.stringify({ error: 'this MCP endpoint answers POST only (no event stream)' }));
  }
  if (req.method === 'DELETE') {
    res.writeHead(200).end();
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end();
    return;
  }
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64 * 1024 * 1024) return rpcOut(res, 413, error(null, -32600, 'request too large'));
  }
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return rpcOut(res, 400, error(null, -32700, 'parse error: the body must be JSON-RPC'));
  }
  const batch = Array.isArray(msg);
  const answers = [];
  for (const m of (batch ? msg : [msg]) as RpcRequest[]) {
    const a = await answer(m, ctx);
    if (a) answers.push(a);
  }
  if (!answers.length) {
    res.writeHead(202).end();
    return;
  }
  return rpcOut(res, 200, batch ? answers : answers[0]);
}

function rpcOut(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const ok = (id: RpcRequest['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
const error = (id: RpcRequest['id'] | null, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function answer(m: RpcRequest, ctx: McpContext): Promise<object | undefined> {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return error(m?.id ?? null, -32600, 'not a JSON-RPC 2.0 request');
  // Notifications (no id) get no answer.
  if (m.id === undefined) return undefined;
  switch (m.method) {
    case 'initialize': {
      const asked = typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : PROTOCOLS[0]!;
      return ok(m.id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'tubd', title: 'shebang tubs', version: ctx.deps.instance.version },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok(m.id, {});
    case 'tools/list':
      return ok(m.id, { tools: tools(ctx) });
    case 'tools/call':
      return ok(m.id, await call(String(m.params?.name ?? ''), (m.params?.arguments ?? {}) as Record<string, unknown>, ctx));
    case 'resources/list':
      return ok(m.id, { resources: [] });
    case 'prompts/list':
      return ok(m.id, { prompts: [] });
    default:
      return error(m.id, -32601, `no method ${m.method}`);
  }
}

function mode(ctx: McpContext) {
  return ctx.deps.settings?.access ?? 'scoped';
}

/** The tools this caller may use: the actions its access allows, without those of a feature that is off. */
export function tools(ctx: McpContext): object[] {
  return registry.actions
    .filter((a) => a.id !== 'actions.list' && allowed(mode(ctx), ctx.caller, { group: a.group, sensitive: a.sensitive === true }, ctx.caller.agent?.grant).ok
      && !(a.module && ctx.deps.modules?.off(a.module)))
    .map((a) => ({
      name: toolName(a.id),
      title: fill(a.title, {}).replace(/\s+/g, ' ').trim() || a.id,
      description: `${a.doc} (${a.method} ${a.path})`,
      inputSchema: jsonSchema(a.input, a.body === 'raw' ? RAW_FIELDS : {}),
      annotations: { readOnlyHint: a.method === 'GET', destructiveHint: a.destructive === true, ...(a.method === 'GET' ? { openWorldHint: false } : {}) },
    }));
}

const RAW_FIELDS = {
  body: { type: 'string', description: 'the body: text (a compose file), or base64 with bodyBase64 (a zip, an image)' },
  bodyBase64: { type: 'boolean', description: 'body is base64' },
  contentType: { type: 'string', description: 'the body\'s type, such as application/zip or image/png' },
};

type ToolResult = { content: object[]; isError?: boolean; structuredContent?: unknown };

async function call(tool: string, args: Record<string, unknown>, ctx: McpContext): Promise<ToolResult> {
  const a = registry.actions.find((x) => toolName(x.id) === tool);
  if (!a) return fail(`no tool named ${tool}`);
  const began = Date.now();
  let input: Record<string, unknown> = {};
  let receipt: { summary: string; tub?: string } | undefined;
  let result: ToolResult;
  try {
    const gate = allowed(mode(ctx), ctx.caller, { group: a.group, sensitive: false }, ctx.caller.agent?.grant);
    if (a.method !== 'GET') receipt = { summary: fill(a.done ?? a.title, args), ...(a.path.startsWith('/v1/tubs/:name') && typeof args.name === 'string' ? { tub: args.name } : {}) };
    if (!gate.ok) throw new TubError(403, gate.reason);
    input = readArgs(a.input, args);
    if (sensitiveFor(a, input)) {
      const secrets = allowed(mode(ctx), ctx.caller, { group: a.group, sensitive: true }, ctx.caller.agent?.grant);
      if (!secrets.ok) throw new TubError(403, secrets.reason);
    }
    const contentType = typeof args.contentType === 'string' ? args.contentType : args.bodyBase64 ? 'application/octet-stream' : 'text/plain';
    const raw = typeof args.body === 'string' ? Buffer.from(args.body, args.bodyBase64 ? 'base64' : 'utf8') : Buffer.alloc(0);
    const callCtx: CallCtx = {
      ...ctx.request,
      caller: ctx.caller,
      by: 'agent',
      ...(ctx.caller.agent ? { agent: ctx.caller.agent.name } : {}),
      header: (n) => (n === 'content-type' ? contentType : n === 'x-tub-passphrase' && typeof args.passphrase === 'string' ? args.passphrase : ctx.request.header(n)),
      raw: () => Readable.from([raw]),
    };
    const out = await a.run(input as never, callCtx, ctx.deps);
    result = await toResult(isReply(out) ? out : { reply: 'json', body: out }, ctx);
  } catch (err) {
    const e = errorReply(err);
    result = fail(e.message);
  }
  // As over HTTP: a request that never reached the owner is not theirs to read about.
  if (receipt && ctx.deps.activity && !(result.isError === true && a.id === 'ui.show')) {
    const failed = result.isError === true;
    const message = failed ? String((result.content[0] as { text?: string })?.text ?? 'failed') : undefined;
    await ctx.deps.activity.add({ actor: 'agent', ...(ctx.caller.agent ? { agent: ctx.caller.agent.name } : {}), ...receipt, summary: fill(a.done ?? a.title, { ...args, ...input }), ok: !failed, ...(failed ? { error: message } : {}), ms: Date.now() - began });
  }
  return result;
}

/** Tool arguments against the action's input: every field is read from the arguments, whatever its HTTP place. */
function readArgs(shape: Shape, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(shape)) {
    const v = args[name];
    if (v === undefined) {
      if (!f.opt) throw new TubError(400, `${name} is required${f.doc ? `: ${f.doc}` : ''}`);
      continue;
    }
    out[name] = check(name, f, v);
  }
  return out;
}

const fail = (message: string): ToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

async function toResult(r: Reply, ctx: McpContext): Promise<ToolResult> {
  switch (r.reply) {
    case 'json': {
      const failed = (r.status ?? 200) >= 400;
      return { content: [{ type: 'text', text: JSON.stringify(r.body, null, 2) }], ...(failed ? { isError: true } : {}), ...(!failed && isObject(r.body) ? { structuredContent: r.body } : {}) };
    }
    case 'text':
    case 'markdown':
      return { content: [{ type: 'text', text: r.text }] };
    case 'bytes':
      return r.type.startsWith('image/') && r.type !== 'image/svg+xml'
        ? { content: [{ type: 'image', data: r.body.toString('base64'), mimeType: r.type }] }
        : { content: [{ type: 'text', text: r.type === 'image/svg+xml' ? r.body.toString('utf8') : r.body.toString('base64') }] };
    case 'file': {
      // A one-time download link: the agent fetches it with any HTTP client (no key needed, once, within 15 minutes).
      let file = r.file;
      if (!r.remove) {
        const dir = await tempDir('tubd-mcp-');
        file = path.join(dir, r.filename);
        await copyFile(r.file, file);
      }
      const token = ctx.deps.downloads.add(file, r.filename);
      const base = `${ctx.request.https ? 'https' : 'http'}://${ctx.request.host || 'localhost'}`;
      const body = { url: `${base}/v1/downloads/${token}`, filename: r.filename, note: 'a one-time link, valid 15 minutes' };
      return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body };
    }
    case 'stream':
      r.stop();
      return fail('following logs streams over HTTP only (GET /v1/tubs/<name>/logs?follow=1); over MCP, call again without follow');
    case 'slow':
      try {
        const v = await r.result;
        return { content: [{ type: 'text', text: JSON.stringify(v, null, 2) }], ...(isObject(v) ? { structuredContent: v } : {}) };
      } catch (err) {
        return { content: [{ type: 'text', text: JSON.stringify(r.failed(err as Error)) }], isError: true };
      }
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

