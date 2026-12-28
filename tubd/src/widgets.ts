// Tub-made dashboard widgets, and where the owner puts things on the grid.
//
// A tub offers widgets in tub.yaml (see meta.ts): a kind (a number, a meter,
// a list...), a title, and where its data comes from, one of its own
// services. tubd fetches that data itself, from the service's address on the
// tub's own Docker network (joining that network when it must), never from
// the browser, so it works on every dashboard address and on phones. What it
// passes on is a fixed shape per kind: strings cut short, numbers checked,
// links only http(s). No markup or code from a tub reaches the dashboard.
//
// Layouts are the owner's: which widgets sit on the Overview, a tub's At a
// glance and its pages, in what order and at what size, on a 12-column grid.
// One JSON file, .tubd/layouts.json.

import { readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Docker } from './edge.ts';
import { GRID_COLS, GRID_ROWS, MetaError, readMeta, TUB_NAME, WIDGET_ID, type PageDecl, type WidgetDecl, type WidgetKind } from './meta.ts';
import { PROJECT_PREFIX } from './override.ts';
import { run } from './run.ts';
import { TubError } from './errors.ts';
import { connectNetwork } from './docker-net.ts';

/** The largest answer a widget may give. */
export const WIDGET_MAX_BYTES = 64 * 1024;
const FETCH_MS = 4000;
/** How long a service's address is trusted before tubd looks it up again. */
const ADDRESS_MS = 60_000;

export type Tone = 'ok' | 'warn' | 'bad' | 'off';
const TONES: readonly string[] = ['ok', 'warn', 'bad', 'off'];

/** What the dashboard gets for each kind, and nothing else. */
export type WidgetValue =
  | { kind: 'number'; value: number | string; unit?: string; label?: string; change?: number; tone?: Tone }
  | { kind: 'meter'; value: number; max: number; unit?: string; label?: string; tone?: Tone }
  | { kind: 'list'; items: { title: string; detail?: string; value?: string; tone?: Tone; url?: string }[]; more?: number }
  | { kind: 'chart'; points: number[]; unit?: string; label?: string; min?: number; max?: number; tone?: Tone }
  | { kind: 'status'; state: string; detail?: string; tone: Tone }
  | { kind: 'text'; text: string }
  | { kind: 'links'; links: { title: string; url: string }[] };

/** One widget's answer: its data, or why there is none. */
export interface WidgetAnswer {
  kind: WidgetKind;
  value?: WidgetValue;
  error?: string;
  /** When tubd fetched it. */
  at: string;
}

/** A widget as the dashboard sees it: no source address. */
export type WidgetInfo = Omit<WidgetDecl, 'from' | 'data'>;

/** One place on a grid: a widget's id, its width in columns and its height in rows. */
export interface LayoutItem {
  id: string;
  w: number;
  h: number;
}
export interface Layout {
  items: LayoutItem[];
  /** Widgets the owner has already been offered here: a tub's widget that asks for this place is added once, and stays removed if removed. */
  seen: string[];
}

/** Overview; a tub's own Overview (glance) or one of its pages (x-<page>). */
export const LAYOUT_SCOPE = /^(overview|tub\/[a-z][a-z0-9-]{1,30}[a-z0-9]\/(glance|x-[a-z][a-z0-9-]{0,23}))$/;
/** A built-in panel (tubs, web...) or a tub's widget (<tub>/<widget>). */
const ITEM_ID = /^([a-z][a-z0-9-]{0,31}|[a-z][a-z0-9-]{1,30}[a-z0-9]\/[a-z][a-z0-9-]{0,23})$/;
const ITEMS_MAX = 60;
const SEEN_MAX = 300;

export class WidgetError extends TubError {}

export interface WidgetsOptions {
  /** tubd's state folder (.tubd). */
  stateDir: string;
  tubsDir: string;
  /** The tubs there are; by default, the folders in tubsDir. */
  tubs?: () => Promise<string[]>;
  docker?: Docker;
  /** tubd's own container, when it runs in Docker: it joins a tub's network to reach its services. */
  self?: string;
  fetch?: typeof fetch;
}

export class Widgets {
  private readonly file: string;
  private readonly tubsDir: string;
  private readonly tubs: () => Promise<string[]>;
  private readonly docker: Docker;
  private readonly self?: string;
  private readonly fetch: typeof fetch;
  private layouts: Record<string, Layout> = {};
  private loaded = false;
  private writing: Promise<void> = Promise.resolve();
  private metas = new Map<string, { mtime: number; widgets: WidgetDecl[]; pages: PageDecl[] }>();
  private answers = new Map<string, { at: number; answer: WidgetAnswer }>();
  private inflight = new Map<string, Promise<WidgetAnswer>>();
  private addresses = new Map<string, { at: number; ip: string }>();

  constructor(o: WidgetsOptions) {
    this.file = path.join(o.stateDir, 'layouts.json');
    this.tubsDir = o.tubsDir;
    this.tubs = o.tubs ?? (async () => (await readdir(this.tubsDir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && TUB_NAME.test(d.name)).map((d) => d.name).sort());
    this.docker = o.docker ?? ((args) => run('docker', args));
    this.self = o.self;
    this.fetch = o.fetch ?? fetch;
  }

  // ---- What tubs offer ----------------------------------------------------

  /** A tub's widgets and pages, from its tub.yaml (read again when it changes). */
  async declared(tub: string): Promise<{ widgets: WidgetDecl[]; pages: PageDecl[] }> {
    if (!TUB_NAME.test(tub)) throw new WidgetError(404, `no tub named ${tub}`);
    const dir = path.join(this.tubsDir, tub);
    const mtime = await stat(path.join(dir, 'tub.yaml')).then((s) => s.mtimeMs, () => -1);
    if (mtime < 0) {
      if (!(await stat(dir).then(() => true, () => false))) throw new WidgetError(404, `no tub named ${tub}`);
      return { widgets: [], pages: [] };
    }
    const had = this.metas.get(tub);
    if (had && had.mtime === mtime) return had;
    let found: { widgets: WidgetDecl[]; pages: PageDecl[] };
    try {
      const meta = await readMeta(dir);
      found = { widgets: meta.widgets ?? [], pages: meta.pages ?? [] };
    } catch (e) {
      // A tub.yaml that no longer parses offers nothing; the deploy that wrote it said why.
      if (!(e instanceof MetaError)) throw e;
      found = { widgets: [], pages: [] };
    }
    this.metas.set(tub, { mtime, ...found });
    // What it offers changed: earlier answers may be for widgets that are now something else.
    for (const k of this.answers.keys()) if (k.startsWith(`${tub}/`)) this.answers.delete(k);
    return found;
  }

  /** What one tub offers, as the dashboard sees it. */
  async offered(tub: string): Promise<{ widgets: WidgetInfo[]; pages: PageDecl[] }> {
    const d = await this.declared(tub);
    return { widgets: d.widgets.map(info), pages: d.pages };
  }

  /** Every tub's widgets and pages (tubs that offer none are left out). */
  async all(): Promise<{ tub: string; widgets: WidgetInfo[]; pages: PageDecl[] }[]> {
    const out: { tub: string; widgets: WidgetInfo[]; pages: PageDecl[] }[] = [];
    for (const tub of await this.tubs()) {
      const d = await this.offered(tub).catch(() => undefined);
      if (d && (d.widgets.length || d.pages.length)) out.push({ tub, ...d });
    }
    return out;
  }

  // ---- Their data ---------------------------------------------------------

  /** A widget's data: fetched at most once per its `every`, however many pages ask. */
  async answer(tub: string, id: string): Promise<WidgetAnswer> {
    const decl = (await this.declared(tub)).widgets.find((w) => w.id === id);
    if (!decl) throw new WidgetError(404, `${tub} has no widget ${id}`);
    const key = `${tub}/${id}`;
    const had = this.answers.get(key);
    // A little early, so a page asking on the same rhythm is not always one beat behind.
    if (had && Date.now() - had.at < decl.every * 1000 - 1000) return had.answer;
    let p = this.inflight.get(key);
    if (!p) {
      p = this.load(tub, decl).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    const answer = await p;
    this.answers.set(key, { at: Date.now(), answer });
    return answer;
  }

  private async load(tub: string, decl: WidgetDecl): Promise<WidgetAnswer> {
    const at = new Date().toISOString();
    try {
      const raw = decl.from ? await this.get(tub, decl) : decl.data;
      return { kind: decl.kind, value: shape(decl.kind, raw), at };
    } catch (e) {
      return { kind: decl.kind, error: e instanceof Error ? e.message : String(e), at };
    }
  }

  /** GETs the widget's path from its service, inside the tub's network. */
  private async get(tub: string, decl: WidgetDecl): Promise<unknown> {
    const from = decl.from!;
    const port = from.port;
    const ip = await this.address(tub, from.service);
    let res: Response;
    try {
      res = await this.fetch(`http://${ip.includes(':') ? `[${ip}]` : ip}:${port}${from.path}`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_MS),
        headers: { accept: 'application/json', 'user-agent': 'tubd-widgets' },
      });
    } catch (e) {
      this.addresses.delete(`${tub}/${from.service}`);
      throw new Error(e instanceof Error && e.name === 'TimeoutError' ? `${from.service} did not answer within ${FETCH_MS / 1000} s` : `${from.service} did not answer on port ${port}`);
    }
    if (res.status !== 200) throw new Error(`${from.service} answered ${from.path} with HTTP ${res.status}`);
    const size = Number(res.headers.get('content-length') ?? 0);
    if (size > WIDGET_MAX_BYTES) throw new Error(`${from.path} is larger than ${WIDGET_MAX_BYTES / 1024} KB`);
    const text = await res.text();
    if (Buffer.byteLength(text) > WIDGET_MAX_BYTES) throw new Error(`${from.path} is larger than ${WIDGET_MAX_BYTES / 1024} KB`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${from.path} is not JSON`);
    }
  }

  /** The service's address on one of the tub's networks, with tubd on that network too. */
  private async address(tub: string, service: string): Promise<string> {
    const key = `${tub}/${service}`;
    const had = this.addresses.get(key);
    if (had && Date.now() - had.at < ADDRESS_MS) return had.ip;
    const ids = (await this.docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${PROJECT_PREFIX}${tub}`, '--filter', `label=com.docker.compose.service=${service}`]).catch(() => '')).trim().split('\n').filter(Boolean);
    if (!ids.length) throw new Error(`${service} is not running`);
    let id = ids[0]!;
    // A service in another's network namespace (the mesh sidecar's): ask that container instead.
    const mode = (await this.docker(['inspect', '-f', '{{.HostConfig.NetworkMode}}', id]).catch(() => '')).trim();
    if (mode.startsWith('container:')) id = mode.slice('container:'.length);
    const nets = JSON.parse((await this.docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', id]).catch(() => '{}')).trim() || '{}') as Record<string, { IPAddress?: string; GlobalIPv6Address?: string }>;
    const mine = this.self ? JSON.parse((await this.docker(['inspect', '-f', '{{json .NetworkSettings.Networks}}', this.self]).catch(() => '{}')).trim() || '{}') as Record<string, unknown> : {};
    const names = Object.keys(nets).filter((n) => nets[n]?.IPAddress || nets[n]?.GlobalIPv6Address);
    // One tubd is on already, else the tub's own (not the edge network shared with other tubs).
    const own = names.filter(n => n.startsWith(`${PROJECT_PREFIX}${tub}_`));
    const net = names.find(n => n in mine) ?? own.find(n => nets[n]?.IPAddress) ?? own[0] ?? names[0];
    if (!net) throw new Error(`${service} is on no network tubd can reach`);
    if (this.self && !(net in mine)) await connectNetwork(this.docker, net, this.self).catch(() => undefined);
    const ip = nets[net]!.IPAddress || nets[net]!.GlobalIPv6Address!;
    this.addresses.set(key, { at: Date.now(), ip });
    return ip;
  }

  // ---- Layouts ------------------------------------------------------------

  private async loadLayouts(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as unknown;
      if (raw && typeof raw === 'object') {
        for (const [scope, l] of Object.entries(raw as Record<string, unknown>)) {
          if (!LAYOUT_SCOPE.test(scope)) continue;
          try {
            this.layouts[scope] = layoutOf(l);
          } catch {
            // a layout that no longer checks out is dropped: that place shows its default
          }
        }
      }
    } catch {
      // none yet
    }
    this.loaded = true;
  }

  /** The owner's layout for a place, or null while it is the default. */
  async layout(scope: string): Promise<Layout | null> {
    if (!LAYOUT_SCOPE.test(scope)) throw new WidgetError(404, `no place called ${scope}`);
    await this.loadLayouts();
    return this.layouts[scope] ?? null;
  }

  async setLayout(scope: string, body: unknown): Promise<Layout> {
    if (!LAYOUT_SCOPE.test(scope)) throw new WidgetError(404, `no place called ${scope}`);
    await this.loadLayouts();
    const l = layoutOf(body);
    this.layouts[scope] = l;
    await this.save();
    return l;
  }

  /** Back to the default. */
  async resetLayout(scope: string): Promise<void> {
    if (!LAYOUT_SCOPE.test(scope)) throw new WidgetError(404, `no place called ${scope}`);
    await this.loadLayouts();
    delete this.layouts[scope];
    await this.save();
  }

  private save(): Promise<void> {
    const text = JSON.stringify(this.layouts, null, 2) + '\n';
    this.writing = this.writing.then(async () => {
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, text, { mode: 0o600 });
      await rename(tmp, this.file);
    });
    return this.writing;
  }

  // ---- Routes ---------------------------------------------------------------

  /**
   * GET  /v1/widgets                     every tub's widgets and pages
   * GET  /v1/tubs/:name/widgets          one tub's
   * GET  /v1/tubs/:name/widgets/:id      a widget's data
   * GET  /v1/layouts/:scope              the owner's layout there, or null
   * PUT  /v1/layouts/:scope              {items:[{id,w,h}], seen:[id]}
   * DELETE /v1/layouts/:scope            back to the default
   * Scopes: overview, tub/:name/glance, tub/:name/x-:page.
   * Undefined for any other route.
   */
  async route(method: string, p: string, body: () => Promise<unknown>): Promise<{ status: number; body: unknown } | undefined> {
    if (p === '/v1/widgets' && method === 'GET') return { status: 200, body: await this.all() };
    const tw = /^\/v1\/tubs\/([^/]+)\/widgets(?:\/([^/]+))?$/.exec(p);
    if (tw && method === 'GET') {
      const tub = decodeURIComponent(tw[1]!);
      if (!tw[2]) return { status: 200, body: await this.offered(tub) };
      const id = decodeURIComponent(tw[2]);
      if (!WIDGET_ID.test(id)) throw new WidgetError(404, `${tub} has no widget ${id}`);
      return { status: 200, body: await this.answer(tub, id) };
    }
    if (p.startsWith('/v1/layouts/')) {
      const scope = decodeURIComponent(p.slice('/v1/layouts/'.length));
      if (method === 'GET') return { status: 200, body: await this.layout(scope) };
      if (method === 'PUT') return { status: 200, body: await this.setLayout(scope, await body()) };
      if (method === 'DELETE') return { status: 200, body: (await this.resetLayout(scope), null) };
    }
    return undefined;
  }
}

function info(w: WidgetDecl): WidgetInfo {
  const { from: _from, data: _data, ...rest } = w;
  return rest;
}

/** A layout as stored: known shapes only, sizes on the grid. */
export function layoutOf(v: unknown): Layout {
  if (!v || typeof v !== 'object' || !Array.isArray((v as Layout).items)) throw new WidgetError(400, 'a layout is {items: [{id, w, h}], seen: [id]}');
  const { items, seen } = v as { items: unknown[]; seen?: unknown };
  if (items.length > ITEMS_MAX) throw new WidgetError(400, `a layout holds at most ${ITEMS_MAX} widgets`);
  const out: LayoutItem[] = [];
  for (const it of items) {
    const { id, w, h } = (it ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !ITEM_ID.test(id)) throw new WidgetError(400, `${JSON.stringify(id)} is not a widget id`);
    if (out.some((x) => x.id === id)) throw new WidgetError(400, `${id} is in the layout twice`);
    if (!Number.isInteger(w) || (w as number) < 1 || (w as number) > GRID_COLS) throw new WidgetError(400, `${id}: w is 1-${GRID_COLS} columns`);
    if (!Number.isInteger(h) || (h as number) < 1 || (h as number) > GRID_ROWS) throw new WidgetError(400, `${id}: h is 1-${GRID_ROWS} rows`);
    out.push({ id, w: w as number, h: h as number });
  }
  const s = Array.isArray(seen) ? [...new Set(seen.filter((x): x is string => typeof x === 'string' && ITEM_ID.test(x)))].slice(-SEEN_MAX) : [];
  return { items: out, seen: s };
}

// ---- Shaping a tub's answer -------------------------------------------------

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** Text: control characters out, whitespace folded, cut at `max`. */
function text(v: unknown, max: number): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/[ \t]+/g, ' ').trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
const tone = (v: unknown): Tone | undefined => (typeof v === 'string' && TONES.includes(v) ? (v as Tone) : undefined);
/** Only http and https links leave tubd. */
function link(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 2000) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
/** Drops the keys whose value is undefined. */
function clean<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/** A tub's answer, made into exactly what the dashboard draws for its kind. Throws why it can't be. */
export function shape(kind: WidgetKind, raw: unknown): WidgetValue {
  const r = rec(raw);
  switch (kind) {
    case 'number': {
      const value = num(r.value) ?? text(r.value, 24);
      if (value === undefined) throw new Error('a number widget needs value');
      return clean({ kind, value, unit: text(r.unit, 16), label: text(r.label, 60), change: num(r.change), tone: tone(r.tone) });
    }
    case 'meter': {
      const value = num(r.value), max = num(r.max);
      if (value === undefined || max === undefined || max <= 0) throw new Error('a meter widget needs value and a max above 0');
      return clean({ kind, value, max, unit: text(r.unit, 16), label: text(r.label, 60), tone: tone(r.tone) });
    }
    case 'list': {
      if (!Array.isArray(r.items)) throw new Error('a list widget needs items: [{title}]');
      const items = r.items.slice(0, 20).map(rec).flatMap((it) => {
        const title = text(it.title, 80);
        return title ? [clean({ title, detail: text(it.detail, 120), value: text(it.value, 24), tone: tone(it.tone), url: link(it.url) })] : [];
      });
      return clean({ kind, items, more: r.items.length > 20 ? r.items.length - 20 : undefined });
    }
    case 'chart': {
      if (!Array.isArray(r.points)) throw new Error('a chart widget needs points: [numbers]');
      const points = r.points.slice(-200).map((p) => num(typeof p === 'object' && p ? rec(p).v ?? rec(p).value : p)).filter((p): p is number => p !== undefined);
      return clean({ kind, points, unit: text(r.unit, 16), label: text(r.label, 60), min: num(r.min), max: num(r.max), tone: tone(r.tone) });
    }
    case 'status': {
      const state = text(r.state, 40);
      if (!state) throw new Error('a status widget needs state');
      return clean({ kind, state, detail: text(r.detail, 160), tone: tone(r.tone) ?? 'off' });
    }
    case 'text': {
      const t = typeof raw === 'string' ? raw : r.text;
      if (typeof t !== 'string') throw new Error('a text widget needs text');
      // Paragraphs survive; nothing else that looks like markup means anything.
      const body = t.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 2000).trim();
      return { kind, text: body };
    }
    case 'links': {
      const list = Array.isArray(raw) ? raw : r.links;
      if (!Array.isArray(list)) throw new Error('a links widget needs links: [{title, url}]');
      const links = list.slice(0, 20).map(rec).flatMap((l) => {
        const title = text(l.title, 60), url = link(l.url);
        return title && url ? [{ title, url }] : [];
      });
      return { kind, links };
    }
  }
}
