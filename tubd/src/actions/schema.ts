// The inputs an action takes, described once: the HTTP layer reads and checks
// them, MCP and `GET /v1/actions` publish them as JSON Schema, and handlers
// get them typed. Deliberately small: strings, numbers, booleans, string
// lists, objects and "anything", each optional or nullable.
import { TubError } from '../errors.ts';

type Where = 'path' | 'query' | 'body';
interface Base {
  doc?: string;
  /** Leave out to take it from the path when the route names it, else the query for GET and DELETE, else the body. */
  in?: Where;
  opt?: true;
  nullable?: true;
}
export interface StrField extends Base {
  t: 'string';
  enum?: readonly string[];
  max?: number;
}
export interface NumField extends Base {
  t: 'integer' | 'number';
  min?: number;
  max?: number;
}
export interface BoolField extends Base {
  t: 'boolean';
}
export interface ListField extends Base {
  t: 'strings';
}
export interface ObjField extends Base {
  t: 'object';
}
export interface AnyField extends Base {
  t: 'any';
}
export type Field = StrField | NumField | BoolField | ListField | ObjField | AnyField;
export type Shape = Record<string, Field>;

type Val<F> = F extends { t: 'string'; enum: readonly (infer E)[] }
  ? E
  : F extends { t: 'string' }
    ? string
    : F extends { t: 'integer' | 'number' }
      ? number
      : F extends { t: 'boolean' }
        ? boolean
        : F extends { t: 'strings' }
          ? string[]
          : F extends { t: 'object' }
            ? Record<string, unknown>
            : unknown;
type Full<F> = Val<F> | (F extends { nullable: true } ? null : never);
type Req<S extends Shape> = { [K in keyof S as S[K] extends { opt: true } ? never : K]: Full<S[K]> };
type Opt<S extends Shape> = { [K in keyof S as S[K] extends { opt: true } ? K : never]?: Full<S[K]> };
/** The typed input a handler gets for a shape. */
export type Infer<S extends Shape> = Req<S> & Opt<S>;

// --- builders: s.str('the tub'), s.opt(s.int('lines')) ----------------------
export const s = {
  str: <const O extends Omit<StrField, 't'>>(doc: string, o?: O) => ({ t: 'string', doc, ...o }) as { t: 'string'; doc: string } & O,
  int: <const O extends Omit<NumField, 't'>>(doc: string, o?: O) => ({ t: 'integer', doc, ...o }) as { t: 'integer'; doc: string } & O,
  num: <const O extends Omit<NumField, 't'>>(doc: string, o?: O) => ({ t: 'number', doc, ...o }) as { t: 'number'; doc: string } & O,
  bool: <const O extends Omit<BoolField, 't'>>(doc: string, o?: O) => ({ t: 'boolean', doc, ...o }) as { t: 'boolean'; doc: string } & O,
  strs: <const O extends Omit<ListField, 't'>>(doc: string, o?: O) => ({ t: 'strings', doc, ...o }) as { t: 'strings'; doc: string } & O,
  obj: <const O extends Omit<ObjField, 't'>>(doc: string, o?: O) => ({ t: 'object', doc, ...o }) as { t: 'object'; doc: string } & O,
  any: <const O extends Omit<AnyField, 't'>>(doc: string, o?: O) => ({ t: 'any', doc, ...o }) as { t: 'any'; doc: string } & O,
  opt: <F extends Field>(f: F) => ({ ...f, opt: true }) as F & { opt: true },
};

/** Where a field is read from, for a route with these path parameters and this method. */
export function whereOf(name: string, f: Field, params: readonly string[], method: string): Where {
  if (f.in) return f.in;
  if (params.includes(name)) return 'path';
  return method === 'GET' || method === 'DELETE' ? 'query' : 'body';
}

export interface Sources {
  path: Record<string, string>;
  query: URLSearchParams;
  body: Record<string, unknown>;
}

/** Reads and checks the input. Strings from the path and query are converted to the field's type. */
export function readInput(shape: Shape, params: readonly string[], method: string, src: Sources): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(shape)) {
    const where = whereOf(name, f, params, method);
    let v: unknown;
    if (where === 'path') v = src.path[name] !== undefined && (f.t === 'integer' || f.t === 'number') && src.path[name] !== '' ? Number(src.path[name]) : src.path[name];
    else if (where === 'query') v = fromQuery(f, src.query, name);
    else v = src.body[name];
    if (v === undefined || (v === '' && where === 'query')) {
      if (!f.opt) throw new TubError(400, `${name} is required${f.doc ? `: ${f.doc}` : ''}`);
      continue;
    }
    out[name] = check(name, f, v);
  }
  return out;
}

function fromQuery(f: Field, q: URLSearchParams, name: string): unknown {
  if (f.t === 'strings') return q.has(name) ? q.getAll(name).flatMap((x) => x.split(',')).filter(Boolean) : undefined;
  const raw = q.get(name);
  if (raw === null) return undefined;
  if (f.t === 'integer' || f.t === 'number') return raw === '' ? '' : Number(raw);
  if (f.t === 'boolean') return raw === '1' || raw === 'true' ? true : raw === '0' || raw === 'false' ? false : raw;
  return raw;
}

/** One value against its field: the value, or a 400 saying what was expected. */
export function check(name: string, f: Field, v: unknown): unknown {
  if (v === null) {
    if (f.nullable) return null;
    throw new TubError(400, `${name} can't be null`);
  }
  switch (f.t) {
    case 'string':
      if (typeof v !== 'string') throw new TubError(400, `${name} must be a string`);
      if (f.enum && !f.enum.includes(v)) throw new TubError(400, `${name} must be one of ${f.enum.join(', ')}`);
      if (f.max !== undefined && v.length > f.max) throw new TubError(400, `${name} can be at most ${f.max} characters`);
      return v;
    case 'integer':
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v) || (f.t === 'integer' && !Number.isInteger(v))) throw new TubError(400, `${name} must be ${f.t === 'integer' ? 'a whole number' : 'a number'}`);
      if (f.min !== undefined && v < f.min) throw new TubError(400, `${name} must be at least ${f.min}`);
      if (f.max !== undefined && v > f.max) throw new TubError(400, `${name} can be at most ${f.max}`);
      return v;
    case 'boolean':
      if (typeof v !== 'boolean') throw new TubError(400, `${name} must be true or false`);
      return v;
    case 'strings':
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new TubError(400, `${name} must be a list of strings`);
      return v;
    case 'object':
      if (typeof v !== 'object' || Array.isArray(v)) throw new TubError(400, `${name} must be an object`);
      return v;
    default:
      return v;
  }
}

/** The shape as JSON Schema (draft 2020-12), for MCP tools and `GET /v1/actions`. */
export function jsonSchema(shape: Shape, extra: Record<string, object> = {}): { type: 'object'; properties: Record<string, object>; required: string[]; additionalProperties: boolean } {
  const properties: Record<string, object> = {};
  const required: string[] = [];
  for (const [name, f] of Object.entries(shape)) {
    properties[name] = fieldSchema(f);
    if (!f.opt) required.push(name);
  }
  return { type: 'object', properties: { ...properties, ...extra }, required, additionalProperties: false };
}

function fieldSchema(f: Field): object {
  const doc = f.doc ? { description: f.doc } : {};
  const base: Record<string, unknown> =
    f.t === 'string'
      ? { type: 'string', ...(f.enum ? { enum: [...f.enum] } : {}), ...(f.max !== undefined ? { maxLength: f.max } : {}) }
      : f.t === 'integer' || f.t === 'number'
        ? { type: f.t, ...(f.min !== undefined ? { minimum: f.min } : {}), ...(f.max !== undefined ? { maximum: f.max } : {}) }
        : f.t === 'boolean'
          ? { type: 'boolean' }
          : f.t === 'strings'
            ? { type: 'array', items: { type: 'string' } }
            : f.t === 'object'
              ? { type: 'object' }
              : {};
  if (f.nullable && typeof base.type === 'string') base.type = [base.type, 'null'];
  return { ...base, ...doc };
}
