// tub.yaml: the shebang-only details of a tub. compose.yaml runs without it.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { ICON_COLOR, ICON_NAME, isIconFile } from './icons.ts';
import { isProvider, PROVIDERS, type ProviderId } from './providers.ts';
import { ENV_KEY, type EnvNeed } from './env.ts';
import { readSetup, type SetupStep } from './setup.ts';
import { isService, SERVICES, type ServiceId } from './shebang-services.ts';
import { parseTasks, type TaskDecl } from './tasks.ts';
import { TUB_NAME } from './tub-name.ts';

/** A service tubd can publish, and the container port it listens on. */
export interface PublicService {
  service: string;
  port: number;
}

export interface TubMeta {
  network?: import('./subnets.ts').NetworkMode;
  name: string;
  template?: string;
  /** The main public service: the first of `publics`. */
  public?: PublicService;
  /**
   * Every service tubd can publish, main first. Each gets a LAN port of its
   * own and can have public addresses of its own.
   */
  publics: PublicService[];
  export: {
    /** Services stopped while the dumps and files are copied. */
    quiesce: string[];
    /** Paths (relative to the tub) left out of the zip: live state carried another way. */
    exclude: string[];
  };
  /** Command run in the tub folder when it arrives without a .env (creates secrets). */
  init?: string[];
  /**
   * Sign-in for the tub's users. tubd gives the tub credentials for this
   * provider in its .env. `default` means the instance's default provider.
   */
  /**
   * login: the path that starts sign-in, where a test sign-in begins (default /).
   * suite: the tubs on this instance that name the same one can recognise the same person.
   */
  auth?: { provider: ProviderId | 'default'; callbacks: string[]; login?: string; suite?: string };
  /**
   * The app's own page where a signed-in user manages their account (at
   * least sign out and delete it), as a path. Required on deploy when the
   * tub signs users in with their shebang account (accountRequired).
   */
  account?: string;
  /**
   * Shebang services the tub uses (MQTT, TURN), on the owner's shebang
   * account. tubd gives the tub an app and writes its credentials into .env.
   */
  shebang?: ServiceId[];
  /** Use the fleet relay for these services. Never fall back to a hosted account. */
  relay?: ('mqtt' | 'turn')[];
  /**
   * .env keys the app needs a value for, each a name or {key, about}. A
   * deploy with one empty warns, and the environment editor asks for it.
   */
  needs?: EnvNeed[];
  /** What the app asks its owner before it first starts (src/setup.ts). */
  setup?: SetupStep[];
  /** Commands tubd runs in a service on a schedule (see src/tasks.ts). */
  tasks?: TaskDecl[];
  /**
   * The tub's icon in the dashboard: the name of an icon in the public
   * library (GET /v1/icons), or an image file in the tub folder.
   */
  icon?: string;
  /** The icon's colour, as #rrggbb. */
  color?: string;
  /** Labels for the dashboard, given to a new tub (the owner changes them there). `core` and `hidden` keep it out of the main list. */
  tags?: string[];
  /** The group a new tub joins on the tubs page. */
  group?: string;
  /**
   * The project the tub is a part of. Tubs with the same project, on this
   * instance or another on the same mesh head, are shown together and reach
   * each other by tub name over the mesh.
   */
  project?: string;
  /** Dashboard widgets the tub offers; tubd fetches their data, the dashboard draws them (src/widgets.ts). */
  widgets?: WidgetDecl[];
  /** Sections of the tub's own page, each a grid of its widgets. */
  pages?: PageDecl[];
}

/** What a widget shows; each has its own data shape (src/widgets.ts). */
export const WIDGET_KINDS = ['number', 'meter', 'list', 'chart', 'status', 'text', 'links'] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];
/** Where a widget appears until the owner moves it: the tub's Overview, the home Overview. */
export const WIDGET_PLACES = ['glance', 'overview'] as const;
export type WidgetPlace = (typeof WIDGET_PLACES)[number];
/** The grid: 12 columns; a widget is 1-12 wide and 1-8 rows tall. */
export const GRID_COLS = 12;
export const GRID_ROWS = 8;

export interface WidgetDecl {
  id: string;
  title: string;
  kind: WidgetKind;
  /** Where its data comes from: one of the tub's services, a port and a path. Absent when `data` is given. */
  from?: { service: string; port: number; path: string };
  /** Fixed data instead (a text, some links). */
  data?: unknown;
  /** Seconds between fetches, at least 5. */
  every: number;
  /** Its size until the owner changes it: columns and rows. */
  size: { w: number; h: number };
  show: WidgetPlace[];
}

export interface PageDecl {
  id: string;
  title: string;
  /** Widget ids, in order. */
  widgets: string[];
}

/** A widget's or page's id: short, lowercase. */
export const WIDGET_ID = /^[a-z][a-z0-9-]{0,23}$/;
const WIDGETS_MAX = 24;
const PAGES_MAX = 6;

/** A tag: short, lowercase. Two have a meaning: core (tubs core, out of the way) and hidden (under Hidden). */
export const TAG = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const SPECIAL_TAGS = ['core', 'hidden'] as const;
/** The group every core tub sits in, whatever group it names. */
export const CORE_GROUP = 'tubs core';
export const GROUP_MAX = 32;

/** A group name as stored: trimmed, single spaces, at most GROUP_MAX characters; undefined for none. */
export function groupName(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new MetaError('a group is a name, such as "media"');
  const g = v.trim().replace(/\s+/g, ' ');
  if (!g) return undefined;
  if (g.length > GROUP_MAX || /[\u0000-\u001f]/.test(g)) throw new MetaError(`a group name is at most ${GROUP_MAX} characters`);
  if (g.toLowerCase() === CORE_GROUP) throw new MetaError(`"${CORE_GROUP}" holds the tubs tagged core: tag the tub core instead`);
  return g;
}

/** Tags as stored: lowercase, unique, valid. */
export function tagList(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  const list = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(list)) throw new MetaError('tags is a list, such as [media, core]');
  const out: string[] = [];
  for (const t of list) {
    const tag = typeof t === 'string' ? t.trim().toLowerCase() : '';
    if (!TAG.test(tag)) throw new MetaError(`tag "${String(t)}" must be lowercase letters, digits and -, up to 24 characters`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > 12) throw new MetaError('a tub has at most 12 tags');
  return out;
}

export { TUB_NAME };

const DEFAULT_CALLBACK = '/auth/callback';

const SUITE_MAX = 60;
/** What the shebang account refuses in a suite's name: people read it at sign-in, so no control characters, line breaks or marks that reorder text. */
const NOT_IN_A_SUITE_NAME = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

/** A project's name: lowercase letters, digits and -, up to 32 characters (the mesh head checks the same). */
export const PROJECT_NAME = /^[a-z]([a-z0-9-]{0,30}[a-z0-9])?$/;

export class MetaError extends Error {}

export function parseMeta(text: string): TubMeta {
  const raw: unknown = parse(text);
  if (!isRecord(raw)) throw new MetaError('tub.yaml must be a mapping');
  const name = raw.name;
  if (typeof name !== 'string' || !TUB_NAME.test(name)) {
    throw new MetaError(`tub.yaml name must match ${TUB_NAME}`);
  }
  const meta: TubMeta = { name, publics: [], export: { quiesce: [], exclude: [] } };
  if (raw.network !== undefined) {
    const mode = raw.network;
    if (mode !== 'auto' && mode !== 'ipv4' && mode !== 'ipv6' && mode !== 'dual') throw new MetaError('tub.yaml network must be auto, ipv4, ipv6 or dual');
    meta.network = mode;
  }
  if (typeof raw.template === 'string') meta.template = raw.template;

  if (raw.public !== undefined) {
    // One service ({service, port}) or a list of them, the main one first.
    const list = Array.isArray(raw.public) ? raw.public : [raw.public];
    for (const pub of list) {
      if (!isRecord(pub) || typeof pub.service !== 'string' || !isPort(pub.port)) {
        throw new MetaError('tub.yaml public needs a Compose service name and container port (1-65535). Use public: { service: app, port: 3000 } with your values, or a list of these entries.');
      }
      if (meta.publics.some((p) => p.service === pub.service)) throw new MetaError(`tub.yaml public lists ${pub.service} twice`);
      meta.publics.push({ service: pub.service, port: pub.port });
    }
    meta.public = meta.publics[0];
  }

  if (raw.export !== undefined) {
    if (!isRecord(raw.export)) throw new MetaError('tub.yaml export must be a mapping');
    meta.export.quiesce = stringList(raw.export.quiesce, 'export.quiesce');
    meta.export.exclude = stringList(raw.export.exclude, 'export.exclude').map((p) => {
      const norm = path.posix.normalize(p).replace(/\/$/, '');
      if (norm.startsWith('..') || path.posix.isAbsolute(norm)) {
        throw new MetaError(`export.exclude path ${p} must stay inside the tub`);
      }
      return norm;
    });
  }

  if (raw.init !== undefined) meta.init = stringList(raw.init, 'init');

  if (raw.auth !== undefined) {
    const given = typeof raw.auth === 'string' ? { provider: raw.auth } : raw.auth;
    // shebang is the user-facing name of the shebang account; sherlock is its id.
    const a = isRecord(given) && given.provider === 'shebang' ? { ...given, provider: 'sherlock' } : given;
    if (!isRecord(a) || !(isProvider(a.provider) || a.provider === 'default')) {
      throw new MetaError(`tub.yaml auth needs provider: one of default, shebang, ${PROVIDERS.join(', ')}`);
    }
    const callbacks = a.callbacks === undefined ? [DEFAULT_CALLBACK] : stringList(a.callbacks, 'auth.callbacks');
    for (const c of callbacks) {
      if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]*$/.test(c)) throw new MetaError(`tub.yaml auth callback ${c} must be a path starting with /`);
    }
    if (!meta.public) throw new MetaError('tub.yaml auth needs a public service to sign users in on');
    let login: string | undefined;
    if (a.login !== undefined) {
      if (typeof a.login !== 'string' || a.login.length > 200 || !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/?#-]*$/.test(a.login)) {
        throw new MetaError('tub.yaml auth login must be the path that starts sign-in, starting with /, like /login');
      }
      login = a.login;
    }
    let suite: string | undefined;
    if (a.suite !== undefined) {
      suite = typeof a.suite === 'string' ? a.suite.trim() : '';
      // `default` too: what it means can change, and a suite is only for the shebang account.
      if (a.provider !== 'sherlock' || !suite || [...suite].length > SUITE_MAX || NOT_IN_A_SUITE_NAME.test(suite)) {
        throw new MetaError(`In tub.yaml, an auth suite requires the shebang account and a name of 1 to ${SUITE_MAX} characters with no line breaks or other control characters. Example: auth: { provider: shebang, suite: my-suite }`);
      }
    }
    meta.auth = { provider: a.provider, callbacks, ...(login ? { login } : {}), ...(suite ? { suite } : {}) };
  }

  if (raw.account !== undefined) {
    if (typeof raw.account !== 'string' || raw.account.length > 200 || !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/?#-]*$/.test(raw.account)) {
      throw new MetaError('tub.yaml account must be the path of the app\'s account page, starting with /, like /settings/account');
    }
    meta.account = raw.account;
  }

  if (raw.relay !== undefined) {
    if (raw.shebang !== undefined) throw new MetaError('Choose relay or shebang in tub.yaml. They share app credentials.');
    const list = typeof raw.relay === 'string' ? [raw.relay] : raw.relay;
    if (!Array.isArray(list) || !list.length || !list.every(s => s === 'mqtt' || s === 'turn')) {
      throw new MetaError('tub.yaml relay must list mqtt, turn or both');
    }
    meta.relay = [...new Set(list)];
  }

  if (raw.shebang !== undefined) {
    const list = typeof raw.shebang === 'string' ? [raw.shebang] : raw.shebang;
    if (!Array.isArray(list) || !list.every(isService)) {
      throw new MetaError(`tub.yaml shebang must list shebang services: ${SERVICES.join(', ')}`);
    }
    if (list.length) meta.shebang = [...new Set(list)];
  }

  if (raw.needs !== undefined && raw.needs !== null) {
    const list = Array.isArray(raw.needs) ? raw.needs : [raw.needs];
    const needs: EnvNeed[] = [];
    for (const n of list) {
      const key = typeof n === 'string' ? n : isRecord(n) && typeof n.key === 'string' ? n.key : '';
      const about = isRecord(n) && typeof n.about === 'string' ? n.about.trim().slice(0, 300) : undefined;
      if (!ENV_KEY.test(key)) throw new MetaError('tub.yaml needs must list .env keys, each a name like SMTP_HOST or {key: SMTP_HOST, about: "the mail server", required: true}');
      if (isRecord(n) && n.required !== undefined && typeof n.required !== 'boolean') throw new MetaError(`tub.yaml needs ${key}: required is true or false`);
      const required = isRecord(n) && n.required === true;
      if (!needs.some((x) => x.key === key)) needs.push({ key, ...(about ? { about } : {}), ...(required ? { required } : {}) });
    }
    if (needs.length) meta.needs = needs;
  }

  if (raw.setup !== undefined && raw.setup !== null && !(Array.isArray(raw.setup) && !raw.setup.length)) {
    try {
      meta.setup = readSetup(raw.setup);
    } catch (err) {
      throw new MetaError(`tub.yaml ${(err as Error).message}`);
    }
    for (const s of meta.setup) if (s.type === 'card' && s.card === 'tub-addresses' && !meta.public) throw new MetaError('tub.yaml setup asks for an address, but the tub has no public service');
  }

  if (raw.tasks !== undefined && raw.tasks !== null) {
    try {
      const tasks = parseTasks(raw.tasks);
      if (tasks.length) meta.tasks = tasks;
    } catch (err) {
      throw new MetaError((err as Error).message);
    }
  }

  if (raw.icon !== undefined && raw.icon !== null) {
    const icon = typeof raw.icon === 'string' ? raw.icon.trim() : '';
    if (isIconFile(icon)) {
      const norm = path.posix.normalize(icon);
      if (norm.startsWith('..') || path.posix.isAbsolute(norm)) throw new MetaError(`tub.yaml icon ${icon} must be a file inside the tub`);
      meta.icon = norm;
    } else if (ICON_NAME.test(icon)) {
      meta.icon = icon;
    } else {
      throw new MetaError('tub.yaml icon must be the name of a library icon (GET /v1/icons lists them, such as rocket) or an image file in the tub (.svg, .png, .jpg, .webp)');
    }
  }
  const tags = tagList(raw.tags);
  if (tags.length) meta.tags = tags;
  if (raw.project !== undefined && raw.project !== null && raw.project !== '') {
    if (typeof raw.project !== 'string' || !PROJECT_NAME.test(raw.project)) throw new MetaError('tub.yaml project must be a project name: lowercase letters, digits and -, up to 32 characters, such as notes');
    meta.project = raw.project;
  }
  const group = groupName(raw.group);
  if (group) meta.group = group;
  if (raw.color !== undefined && raw.color !== null) {
    if (typeof raw.color !== 'string' || !ICON_COLOR.test(raw.color.trim())) throw new MetaError('tub.yaml color must be a hex colour such as "#ff5a36" (quote it: # starts a YAML comment)');
    meta.color = raw.color.trim().toLowerCase();
  }
  if (raw.widgets !== undefined && raw.widgets !== null) meta.widgets = widgetList(raw.widgets, meta);
  if (raw.pages !== undefined && raw.pages !== null) meta.pages = pageList(raw.pages, meta.widgets ?? []);
  return meta;
}

/** tub.yaml widgets: what each shows, where its data comes from, how often, how big and where it starts. */
function widgetList(v: unknown, meta: TubMeta): WidgetDecl[] {
  if (!Array.isArray(v)) throw new MetaError('tub.yaml widgets is a list');
  if (v.length > WIDGETS_MAX) throw new MetaError(`a tub offers at most ${WIDGETS_MAX} widgets`);
  const out: WidgetDecl[] = [];
  for (const w of v) {
    if (!isRecord(w)) throw new MetaError('each widget is a mapping with id, title, kind and from (or data)');
    const id = typeof w.id === 'string' ? w.id : '';
    const where = `tub.yaml widget ${id || JSON.stringify(w.title ?? '')}`;
    if (!WIDGET_ID.test(id)) throw new MetaError(`${where}: id must be lowercase letters, digits and -, up to 24 characters`);
    if (out.some((x) => x.id === id)) throw new MetaError(`tub.yaml lists widget ${id} twice`);
    const title = typeof w.title === 'string' ? w.title.trim() : '';
    if (!title || title.length > 40 || /[\u0000-\u001f]/.test(title)) throw new MetaError(`${where}: title is up to 40 characters`);
    if (!(WIDGET_KINDS as readonly unknown[]).includes(w.kind)) throw new MetaError(`${where}: kind is one of ${WIDGET_KINDS.join(', ')}`);
    const kind = w.kind as WidgetKind;
    const decl: WidgetDecl = { id, title, kind, every: 30, size: defaultSize(kind), show: ['glance'] };
    if (w.from !== undefined && w.data !== undefined) throw new MetaError(`${where}: give from or data, not both`);
    if (w.from !== undefined) decl.from = widgetSource(w.from, where, meta);
    else if (w.data !== undefined) decl.data = w.data;
    else throw new MetaError(`${where}: needs from (service:port/path, such as web:3000/tubs/queue.json) or data`);
    if (w.every !== undefined) {
      const n = typeof w.every === 'string' ? seconds(w.every) : w.every;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 5 || n > 86_400) throw new MetaError(`${where}: every is 5 seconds or more, such as 30 or 30s or 5m`);
      decl.every = Math.round(n);
    }
    if (w.size !== undefined) {
      const m = typeof w.size === 'string' ? /^(\d{1,2})x(\d)$/.exec(w.size.trim()) : null;
      const sw = Number(m?.[1]), sh = Number(m?.[2]);
      if (!m || sw < 1 || sw > GRID_COLS || sh < 1 || sh > GRID_ROWS) throw new MetaError(`${where}: size is columns x rows, 1-${GRID_COLS} by 1-${GRID_ROWS}, such as 4x2`);
      decl.size = { w: sw, h: sh };
    }
    if (w.show !== undefined) {
      const list = typeof w.show === 'string' ? [w.show] : w.show;
      if (!Array.isArray(list) || !list.every((x) => (WIDGET_PLACES as readonly unknown[]).includes(x))) throw new MetaError(`${where}: show lists ${WIDGET_PLACES.join(' and ')}, or is []`);
      decl.show = [...new Set(list as WidgetPlace[])];
    }
    out.push(decl);
  }
  return out;
}

/** service:port/path, or service/path when the service is public (its port is known), or a mapping. */
function widgetSource(v: unknown, where: string, meta: TubMeta): { service: string; port: number; path: string } {
  let service: unknown, port: unknown, p: unknown;
  if (typeof v === 'string') {
    const m = /^([A-Za-z0-9][A-Za-z0-9_.-]*)(?::(\d{1,5}))?(\/.*)$/.exec(v.trim());
    if (!m) throw new MetaError(`${where}: from is service:port/path, such as web:3000/tubs/queue.json`);
    service = m[1];
    port = m[2] === undefined ? undefined : Number(m[2]);
    p = m[3];
  } else if (isRecord(v)) {
    ({ service, port, path: p } = v);
  }
  if (typeof service !== 'string' || !service) throw new MetaError(`${where}: from needs a service`);
  if (typeof p !== 'string' || !/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/?-]*$/.test(p) || p.length > 200) throw new MetaError(`${where}: from needs a path starting with /`);
  if (port !== undefined && !isPort(port)) throw new MetaError(`${where}: from's port is 1-65535`);
  const known = port ?? meta.publics.find((x) => x.service === service)?.port;
  if (known === undefined) throw new MetaError(`${where}: ${service} is not public, so from needs its port: ${service}:<port>${p}`);
  return { service, port: known as number, path: p };
}

/** 30, "30s", "5m", "1h". */
function seconds(s: string): number | undefined {
  const m = /^(\d+)\s*(s|m|h)?$/.exec(s.trim());
  return m ? Number(m[1]) * ({ s: 1, m: 60, h: 3600 }[(m[2] ?? 's') as 's' | 'm' | 'h']) : undefined;
}

function defaultSize(kind: WidgetKind): { w: number; h: number } {
  return kind === 'list' || kind === 'chart' ? { w: 6, h: 3 } : kind === 'text' || kind === 'links' ? { w: 4, h: 2 } : { w: 3, h: 2 };
}

/** tub.yaml pages: sections of the tub's page, each listing its widgets. */
function pageList(v: unknown, widgets: WidgetDecl[]): PageDecl[] {
  if (!Array.isArray(v)) throw new MetaError('tub.yaml pages is a list');
  if (v.length > PAGES_MAX) throw new MetaError(`a tub has at most ${PAGES_MAX} pages`);
  const out: PageDecl[] = [];
  for (const pg of v) {
    if (!isRecord(pg)) throw new MetaError('each page is a mapping with id, title and widgets');
    const id = typeof pg.id === 'string' ? pg.id : '';
    if (!WIDGET_ID.test(id)) throw new MetaError('tub.yaml page id must be lowercase letters, digits and -, up to 24 characters');
    if (out.some((x) => x.id === id)) throw new MetaError(`tub.yaml lists page ${id} twice`);
    const title = typeof pg.title === 'string' ? pg.title.trim() : '';
    if (!title || title.length > 24 || /[\u0000-\u001f]/.test(title)) throw new MetaError(`tub.yaml page ${id}: title is up to 24 characters`);
    const ids = stringList(pg.widgets, `page ${id} widgets`);
    for (const w of ids) if (!widgets.some((x) => x.id === w)) throw new MetaError(`tub.yaml page ${id} lists widget ${w}, which widgets does not declare`);
    out.push({ id, title, widgets: [...new Set(ids)] });
  }
  return out;
}

export async function readMeta(tubDir: string): Promise<TubMeta> {
  let text: string;
  try {
    text = await readFile(path.join(tubDir, 'tub.yaml'), 'utf8');
  } catch {
    throw new MetaError('tub.yaml is missing');
  }
  return parseMeta(text);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPort(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) > 0 && (v as number) < 65536;
}

function stringList(v: unknown, field: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((s) => typeof s === 'string')) {
    throw new MetaError(`tub.yaml ${field} must be a list of strings`);
  }
  return v;
}

/**
 * Why a deploy is refused when the tub signs users in with their shebang
 * account but names no account page; undefined when it is fine. `fallback`
 * is the instance's default provider, for `auth: default`.
 */
export function accountRequired(meta: TubMeta, fallback: ProviderId | undefined): string | undefined {
  const provider = meta.auth?.provider === 'default' ? fallback : meta.auth?.provider;
  if (provider !== 'sherlock' || meta.account) return undefined;
  return 'tub.yaml signs users in with their shebang account, so the app needs an account page of its own with at least sign-out and account deletion (use the account frame). Add its path to tub.yaml, for example account: /settings/account. How: shebang-tubs guide accounts';
}
