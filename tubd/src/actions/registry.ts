// Every change and every read tubd offers is an action, defined once here and
// in ./catalog/: its id, route, input, access group, wording and handler. The
// HTTP API (src/api.ts), MCP (src/mcp.ts), the command line tool and the
// dashboard all reach tubd through these, so an agent can do whatever the
// dashboard does, and a test (test/parity.test.ts) fails if that ever stops
// being true.
//
// Handlers know nothing about HTTP: they get their typed input, who is
// calling and the request's context, and return a value (sent as JSON) or a
// Reply for anything else (text, a file, bytes, a stream, a slow answer).
import type { Readable } from 'node:stream';
import type { Caller, Group } from '../access.ts';
import type { HandlerDeps } from '../api.ts';
import { jsonSchema, readInput, type Infer, type Shape, type Sources } from './schema.ts';

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** What a handler knows about the call besides its input. */
export interface CallCtx {
  caller: Caller;
  /** For receipts and history: who did it. */
  by: 'owner' | 'agent';
  /** The agent's name, when an agent signed in with the command line tool called. */
  agent?: string;
  /** The address the request came to (host[:port]), and whether over https. */
  host: string;
  https: boolean;
  /** The Origin header, or the request's own origin. */
  origin?: string;
  /** The client's address (through a trusted tunnel: the visitor's). */
  client: string;
  /** Whether the request came through a proxy (a tunnel) rather than straight from the network. */
  viaProxy: boolean;
  /** Whether it came to a private dashboard's public address. */
  onPrivateDash: boolean;
  /** It came through the owner's Tubs Desktop, so its address is only meaningful on their computer. */
  linked?: boolean;
  header(name: string): string | undefined;
  cookie(name: string): string | undefined;
  /** A raw body, for actions that take one (`body: 'raw'`). */
  raw(): AsyncIterable<Buffer>;
}

export type Reply =
  | { reply: 'json'; body: unknown; status?: number; cookies?: string[] }
  | { reply: 'text'; text: string; type?: string }
  | { reply: 'markdown'; text: string }
  | { reply: 'file'; file: string; filename: string; type: string; remove?: boolean }
  | { reply: 'bytes'; body: Buffer; type: string; cache?: string; headers?: Record<string, string> }
  | { reply: 'stream'; stream: Readable; stop: () => void }
  /** A long wait: HTTP sends headers now and a space every 20 s; MCP just waits. */
  | { reply: 'slow'; result: Promise<unknown>; failed: (err: Error) => unknown };

export const isReply = (v: unknown): v is Reply => typeof v === 'object' && v !== null && 'reply' in v && typeof (v as { reply: unknown }).reply === 'string';

export interface Action<S extends Shape = Shape> {
  /** Dotted, stable: tub.start. MCP tools are named with underscores (tub_start). */
  id: string;
  method: Method;
  /** With :params, which are input fields of the same name. */
  path: string;
  group: Group;
  /** What it does, imperative, with {field} placeholders and {field?yes:no}: the dashboard's slips and the command palette. */
  title: string;
  /** The receipt, past tense, same placeholders; changes without one get "<title>" as their receipt. */
  done?: string;
  /** For agents: a sentence or two on what it does and returns. */
  doc: string;
  input: S;
  /** Shows secrets (to the whole call, or depending on input). */
  sensitive?: boolean | ((input: Infer<S>) => boolean);
  /** Deletes or overwrites something that can't be had back. The dashboard asks first. */
  destructive?: boolean;
  /** The body is not JSON: the handler reads ctx.raw(). */
  body?: 'raw';
  /** The most a JSON body can be, in bytes (default 64 KiB). */
  maxBody?: number;
  /** The module it belongs to (src/modules/): it answers only while that one is on. */
  module?: string;
  run(input: Infer<S>, ctx: CallCtx, deps: HandlerDeps): Promise<unknown> | unknown;
}

/** Keeps the input's type through to the handler. */
export function action<const S extends Shape>(a: Action<S>): Action {
  return a as unknown as Action;
}

// --- routing ------------------------------------------------------------------

interface Compiled {
  action: Action;
  re: RegExp;
  params: string[];
}

function compile(a: Action): Compiled {
  const params: string[] = [];
  const re = new RegExp(
    '^' +
      a.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:([a-zA-Z]+)(\\\*)?/g, (_m, p: string, rest?: string) => {
        params.push(p);
        // :name is one path segment; :name* is the rest of the path, slashes and all.
        return rest ? '(.+)' : '([^/]+)';
      }) +
      '$',
  );
  return { action: a, re, params };
}

export class Registry {
  private compiled: Compiled[] = [];
  private byId = new Map<string, Action>();

  constructor(actions: readonly Action[]) {
    this.use(actions);
  }

  get actions(): readonly Action[] {
    return this.compiled.map((c) => c.action);
  }

  /** The actions with a module's changed for these, in the place its old ones had. */
  private changed(module: string, actions: readonly Action[]): Action[] {
    const all = [...this.actions], mine = actions.map((a) => ({ ...a, module }));
    const at = all.findIndex((a) => a.module === module);
    const rest = all.filter((a) => a.module !== module);
    return at < 0 ? [...rest, ...mine] : [...rest.slice(0, at), ...mine, ...rest.slice(at)];
  }

  /** Throws when a module's actions wouldn't fit beside the others. */
  check(module: string, actions: readonly Action[]): void {
    this.fit(this.changed(module, actions));
  }

  /** Puts a module's actions in place of the ones it had. */
  replace(module: string, actions: readonly Action[]): void {
    this.use(this.changed(module, actions));
  }

  private use(actions: readonly Action[]): void {
    this.byId = this.fit(actions);
    this.compiled = actions.map(compile);
    this.sorted = undefined;
  }

  private fit(actions: readonly Action[]): Map<string, Action> {
    const byId = new Map<string, Action>();
    for (const a of actions) {
      if (byId.has(a.id)) throw new Error(`two actions are called ${a.id}`);
      byId.set(a.id, a);
    }
    const routes = new Set<string>();
    for (const a of actions) {
      const key = `${a.method} ${a.path.replace(/:[a-zA-Z]+\*?/g, ':')}`;
      if (routes.has(key)) throw new Error(`two actions answer ${a.method} ${a.path}`);
      routes.add(key);
    }
    return byId;
  }

  get(id: string): Action | undefined {
    return this.byId.get(id);
  }

  /** The action at this path: {action, path params} for the method, or 'method' if the path exists with other methods. */
  match(method: string, path: string): { action: Action; path: Record<string, string> } | 'method' | undefined {
    let other = false;
    // Literal routes before ones with parameters, so /v1/tubs/:name/snapshots/limits wins over .../snapshots/:id.
    for (const c of this.ordered()) {
      const m = c.re.exec(path);
      if (!m) continue;
      if (c.action.method !== method) {
        other = true;
        continue;
      }
      const params: Record<string, string> = {};
      c.params.forEach((p, i) => {
        params[p] = decodeURIComponent(m[i + 1]!);
      });
      return { action: c.action, path: params };
    }
    return other ? 'method' : undefined;
  }

  private sorted?: Compiled[];
  private ordered(): Compiled[] {
    this.sorted ??= [...this.compiled].sort((a, b) => a.params.length - b.params.length);
    return this.sorted;
  }

  /** From its own path: a request may still be coming in for an action that was replaced meanwhile. */
  paramsOf(a: Action): string[] {
    return compile(a).params;
  }

  /** Reads and checks an action's input from its path, query and body. */
  input(a: Action, method: string, src: Sources): Record<string, unknown> {
    return readInput(a.input, this.paramsOf(a), method, src);
  }

  /** The catalogue as GET /v1/actions publishes it. */
  describe(a: Action): ActionInfo {
    const params = this.paramsOf(a);
    return {
      id: a.id,
      method: a.method,
      path: a.path,
      group: a.group,
      title: a.title,
      ...(a.done ? { done: a.done } : {}),
      doc: a.doc,
      input: jsonSchema(a.input),
      where: Object.fromEntries(Object.entries(a.input).map(([k, f]) => [k, f.in ?? (params.includes(k) ? 'path' : a.method === 'GET' || a.method === 'DELETE' ? 'query' : 'body')])),
      ...(a.sensitive ? { sensitive: a.sensitive === true ? true : 'depends' } : {}),
      ...(a.destructive ? { destructive: true } : {}),
      ...(a.body ? { body: a.body } : {}),
    };
  }
}

export interface ActionInfo {
  id: string;
  method: Method;
  path: string;
  group: Group;
  title: string;
  done?: string;
  doc: string;
  input: ReturnType<typeof jsonSchema>;
  where: Record<string, string>;
  sensitive?: true | 'depends';
  destructive?: true;
  body?: 'raw';
  /** For the caller asking: whether it may run it, and why not. */
  allowed?: boolean;
  reason?: string;
}

/** Whether this action, with this input, shows secrets. */
export function sensitiveFor(a: Action, input: Record<string, unknown>): boolean {
  return typeof a.sensitive === 'function' ? a.sensitive(input as never) : a.sensitive === true;
}

/**
 * Fills a title or receipt: {name} is the input's name; {on?Put {name} on:Take {name} off}
 * picks by whether `on` is truthy. Missing fields are left out (a refused
 * action's receipt has only its path), with the spaces around them.
 */
export function fill(template: string, input: Record<string, unknown>): string {
  const pick = template.replace(/\{(\w+)\?([^:{}]*(?:\{\w+\}[^:{}]*)*):([^{}]*(?:\{\w+\}[^{}]*)*)\}/g, (_m, k: string, yes: string, no: string) => (input[k] ? yes : no));
  return pick
    .replace(/\{(\w+)\}/g, (_m, k: string) => {
      const v = input[k];
      return v === undefined || v === null ? '' : String(v);
    })
    .replace(/ {2,}/g, ' ')
    .trim();
}
