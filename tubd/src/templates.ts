// App templates: ready-made tubs an agent or the owner deploys by name. The
// catalogue comes from Coolify's service templates (Apache-2.0, credited in
// templates/NOTICE), converted once by scripts/import-coolify-templates.ts
// into tubs' own format: compose.yaml with Coolify's magic variables mapped to
// tubs' (SERVICE_URL_<NAME>_<PORT> becomes the public service and
// TUB_PUBLIC_URL), tub.yaml naming the public services, and init.sh that
// writes .env with fresh secrets. Every template starts out untested: it is
// marked tested on this instance once it has deployed and come up healthy.
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { guessPublics } from './compose-import.ts';
import { TubError } from './errors.ts';
import { KnownApps } from './known-app.ts';

export interface Template {
  /** Its name in the catalogue, and the tub's name by default. */
  slug: string;
  title: string;
  /** One line on what it is. */
  about: string;
  docs?: string;
  category?: string;
  tags: string[];
  /** The public services, main first. */
  publics: { service: string; port: number }[];
  /** Variables it needs a value for, with no default: given at deploy. */
  needs: string[];
  /** Secrets init.sh generates, by variable, with how (password, hex, base64…). */
  secrets: Record<string, string>;
  /** Its files: compose.yaml, tub.yaml, init.sh and any config files. */
  files: Record<string, string>;
  /** Where it came from: coolify@<commit>/<file>. */
  source: string;
}

export interface Skipped {
  slug: string;
  why: string;
}

/** Coolify's generated values (SERVICE_<COMMAND>_<NAME>), and how init.sh makes each. */
const GENERATORS: Record<string, string> = {
  PASSWORD: 'rnd A-Za-z0-9 32',
  PASSWORD_64: 'rnd A-Za-z0-9 64',
  PASSWORDWITHSYMBOLS: "rnd 'A-Za-z0-9!#%+,.:=?@^_~-' 32",
  PASSWORDWITHSYMBOLS_64: "rnd 'A-Za-z0-9!#%+,.:=?@^_~-' 64",
  BASE64: 'rnd A-Za-z0-9 32',
  BASE64_32: 'rnd A-Za-z0-9 32',
  BASE64_64: 'rnd A-Za-z0-9 64',
  BASE64_128: 'rnd A-Za-z0-9 128',
  REALBASE64: 'b64 32',
  REALBASE64_32: 'b64 32',
  REALBASE64_64: 'b64 64',
  REALBASE64_128: 'b64 128',
  HEX_32: 'rnd a-f0-9 32',
  HEX_64: 'rnd a-f0-9 64',
  HEX_128: 'rnd a-f0-9 128',
  USER: 'rnd A-Za-z0-9 16',
  LOWERCASEUSER: 'rnd a-z0-9 16',
};
const COMMANDS = Object.keys(GENERATORS).sort((a, b) => b.length - a.length);
/** Coolify commands tubs can't make (Supabase's signed JWTs need the signing key at deploy time). */
const UNSUPPORTED = ['SUPABASEANON', 'SUPABASESERVICE'];

/** The command and name of a generated variable (SERVICE_PASSWORD_64_DB: PASSWORD_64, DB), or undefined. */
export function magicVar(v: string): { command: string; name: string } | undefined {
  if (!v.startsWith('SERVICE_')) return undefined;
  const rest = v.slice('SERVICE_'.length);
  for (const c of [...COMMANDS, ...UNSUPPORTED]) {
    if (rest.startsWith(`${c}_`) && rest.length > c.length + 1) return { command: c, name: rest.slice(c.length + 1) };
  }
  return undefined;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Header lines Coolify puts at the top of a template: `# slogan: …`. */
function header(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    if (!line.startsWith('#')) break;
    const m = /^#\s*([a-z_]+):\s*(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.trim();
  }
  return out;
}

const DECL = /^SERVICE_(URL|FQDN)_([A-Z0-9_]+?)(?:_(\d{2,5}))?$/;
const REF = /\$\{?SERVICE_(URL|FQDN)_([A-Z0-9_]+?)(?:_(\d{2,5}))?(?=[}\s/"':@,;)]|$)\}?/g;

/**
 * Converts one Coolify template to a tubs template, or says why it can't.
 * Reads it as data only: nothing in it runs.
 */
export function convertCoolify(slug: string, text: string, source: string): Template | Skipped {
  const head = header(text);
  if (head.ignore === 'true') return { slug, why: 'Coolify hides it (ignore: true)' };
  let doc: unknown;
  try {
    // Merge keys (<<: *shared) resolved, so each service holds everything it uses.
    doc = parse(text, { merge: true, maxAliasCount: 10_000 });
  } catch (err) {
    return { slug, why: `not YAML: ${(err as Error).message.split('\n')[0]}` };
  }
  if (!isObj(doc) || !isObj(doc.services)) return { slug, why: 'no services' };
  // Extension blocks (x-…) only fed those merge keys.
  for (const k of Object.keys(doc)) if (k.startsWith('x-')) delete doc[k];
  const services = doc.services as Record<string, Obj>;
  const files: Record<string, string> = {};
  const declared = new Map<string, { service: string; port: number }>();
  const order: string[] = [];
  const headerPort = Number(head.port) || undefined;

  // Declarations (an environment entry SERVICE_URL_<NAME>_<PORT> with no value) say which service is public on which port.
  for (const [svc, def] of Object.entries(services)) {
    if (!isObj(def)) return { slug, why: `service ${svc} is not a mapping` };
    const env = def.environment;
    const take = (key: string, value: unknown): boolean => {
      const m = DECL.exec(key);
      if (!m) return false;
      const isDecl = value === undefined || value === null || value === '';
      if (!isDecl) return false;
      const port = Number(m[3]) || headerPort;
      if (!port) return true; // a bare declaration with no port: dropped
      if (!declared.has(m[2]!)) {
        declared.set(m[2]!, { service: svc, port });
        order.push(m[2]!);
      }
      return true;
    };
    if (Array.isArray(env)) {
      def.environment = env.filter((e) => {
        if (typeof e !== 'string') return true;
        const eq = e.indexOf('=');
        return !take(eq < 0 ? e : e.slice(0, eq), eq < 0 ? undefined : e.slice(eq + 1));
      });
    } else if (isObj(env)) {
      for (const [k, v] of Object.entries(env)) if (take(k, v)) delete env[k];
    }
  }
  const publics: { service: string; port: number }[] = [];
  for (const n of order) {
    const d = declared.get(n)!;
    if (!publics.some((p) => p.service === d.service)) publics.push(d);
  }
  // No declarations: the services that publish a web port, as for a plain compose project.
  if (!publics.length) publics.push(...guessPublics(doc));
  const main = publics[0]?.service;
  const envName = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const resolve = (name: string, port?: string): { service: string; port: number } | undefined => declared.get(name) ?? (port ? declared.get(`${name}_${port}`) : undefined);

  let problem: string | undefined;
  const rewrite = (s: string): string =>
    s.replace(REF, (_all, kind: string, name: string, port: string | undefined) => {
      const d = resolve(name, port) ?? (declared.size === 1 ? [...declared.values()][0] : undefined);
      if (!d) {
        problem ??= `it refers to SERVICE_${kind}_${name}, which no service declares`;
        return _all;
      }
      const suffix = d.service === main ? '' : `_${envName(d.service)}`;
      return kind === 'URL' ? `\${TUB_PUBLIC_URL${suffix}:-http://localhost:${d.port}}` : `\${TUB_PUBLIC_HOST${suffix}:-localhost:${d.port}}`;
    });
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return rewrite(v);
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };

  const secrets: Record<string, string> = {};
  const used = new Set<string>();
  for (const [svc, def0] of Object.entries(services)) {
    const def = walk(def0) as Obj;
    services[svc] = def;
    delete def.exclude_from_hc;
    if ((Array.isArray(def.environment) && !def.environment.length) || (isObj(def.environment) && !Object.keys(def.environment).length)) delete def.environment;
    if (def.network_mode === 'host') return { slug, why: `${svc} uses the host's network` };
    if (isObj(def.labels)) for (const k of Object.keys(def.labels)) if (k.startsWith('coolify.')) delete def.labels[k];
    if (Array.isArray(def.labels)) def.labels = def.labels.filter((l) => !(typeof l === 'string' && l.startsWith('coolify.')));
    // Volumes: inline file contents become files in the tub; host paths and the Docker socket are refused.
    if (Array.isArray(def.volumes)) {
      for (const v of def.volumes) {
        const src = typeof v === 'string' ? v.split(':')[0]! : isObj(v) && typeof v.source === 'string' ? v.source : '';
        if (/docker\.sock/.test(src)) return { slug, why: `${svc} mounts the Docker socket` };
        if (src.startsWith('/') || src.startsWith('~')) return { slug, why: `${svc} mounts a host path, ${src}` };
        if (isObj(v)) {
          const rel = typeof v.source === 'string' ? path.posix.normalize(v.source) : '';
          if ('content' in v) {
            if (!rel || rel.startsWith('..')) return { slug, why: `${svc} writes a file outside the tub` };
            files[rel.replace(/^\.\//, '')] = typeof v.content === 'string' ? v.content : '';
            delete v.content;
          }
          if (v.isDirectory || v.is_directory) {
            if (rel && !rel.startsWith('..')) files[`${rel.replace(/^\.\//, '')}/.keep`] ??= '';
            delete v.isDirectory;
            delete v.is_directory;
          }
        }
      }
    }
    // Every ${VAR} it uses: generated secrets, or values someone has to give.
    // `$$` is a literal dollar for the container's shell, not a variable.
    for (const m of JSON.stringify(def).replace(/\$\$/g, '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+][^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const name = m[1] ?? m[3]!;
      const op = m[2] ?? '';
      const magic = magicVar(name);
      if (magic) {
        if (UNSUPPORTED.includes(magic.command)) return { slug, why: `it needs ${name}, a Supabase key tubs can't make` };
        secrets[name] = GENERATORS[magic.command]!;
        continue;
      }
      if (name.startsWith('TUB_')) continue;
      if (op.startsWith('-') || op.startsWith(':-') || op.startsWith('+') || op.startsWith(':+')) continue;
      used.add(name);
    }
  }
  if (problem) return { slug, why: problem };
  // Coolify declares named volumes itself; compose needs them listed.
  const declaredVolumes = isObj(doc.volumes) ? doc.volumes : {};
  for (const def of Object.values(services)) {
    for (const v of Array.isArray(def.volumes) ? def.volumes : []) {
      const src = typeof v === 'string' ? (v.includes(':') ? v.split(':')[0]! : '') : isObj(v) && (v.type === 'volume' || v.type === undefined) && typeof v.source === 'string' ? v.source : '';
      if (src && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(src) && !(src in declaredVolumes)) declaredVolumes[src] = null;
    }
  }
  if (Object.keys(declaredVolumes).length) (doc as Obj).volumes = declaredVolumes;
  const needs = [...used].filter((n) => !(n in secrets)).sort();
  const compose = stringify({ ...doc, services }, { lineWidth: 0 });

  const title = head.title ?? slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const credit = `# From Coolify's ${slug} template (Apache-2.0, ${source}), converted by shebang tubs.`;
  files['compose.yaml'] = `${credit}\n${compose}`;
  files['tub.yaml'] = [
    credit,
    '# Untested until it has deployed once on your instance.',
    stringify({ name: slug.slice(0, 32), ...(publics.length === 1 ? { public: publics[0] } : publics.length ? { public: publics } : {}), init: ['sh', 'init.sh'] }),
  ].join('\n');
  files['init.sh'] = initScript(secrets, needs);
  return {
    slug,
    title,
    about: head.slogan ?? '',
    ...(head.documentation ? { docs: head.documentation } : {}),
    ...(head.category ? { category: head.category } : {}),
    tags: (head.tags ?? '').split(',').map((t) => t.trim()).filter(Boolean),
    publics,
    needs,
    secrets,
    files,
    source,
  };
}

/** Its tub.yaml with the values someone has to give, which its setup asks for; required where its compose file won't run without. */
function withNeeds(yaml: string, t: Template): string {
  if (!t.needs.length || 'needs' in (parse(yaml) as Obj)) return yaml;
  const compose = t.files['compose.yaml'] ?? '';
  return `${yaml.replace(/\n*$/, '\n')}${stringify({ needs: t.needs.map((key) => (new RegExp(`\\$\\{${key}:?\\?`).test(compose) ? { key, required: true } : key)) })}`;
}

/** init.sh: writes .env with fresh secrets when there is none, and an empty line for each value someone must give. */
export function initScript(secrets: Record<string, string>, needs: string[]): string {
  const lines = [
    '#!/bin/sh',
    '# Written by shebang tubs: makes .env with fresh secrets when the tub has none.',
    'set -e',
    '[ -f .env ] && exit 0',
    "rnd() { LC_ALL=C tr -dc \"$1\" </dev/urandom | head -c \"$2\"; }",
    "b64() { head -c \"$1\" /dev/urandom | base64 | tr -d '\\n'; }",
    'umask 077',
    '{',
    ...Object.entries(secrets).sort(([a], [b]) => a.localeCompare(b)).map(([k, how]) => `  echo "${k}=$(${how})"`),
    ...needs.map((k) => `  echo "${k}="`),
    '} > .env',
    '',
  ];
  return lines.join('\n');
}

/** The same values init.sh would make, made here so a deploy needs no shell. */
export function generateEnv(t: Pick<Template, 'secrets' | 'needs'>, given: Record<string, string> = {}): string {
  const rnd = (set: string, n: number) => {
    let s = '';
    while (s.length < n) s += set[randomInt(set.length)];
    return s;
  };
  const sets: Record<string, string> = {
    'A-Za-z0-9': 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    "'A-Za-z0-9!#%+,.:=?@^_~-'": 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#%+,.:=?@^_~-',
    'a-f0-9': 'abcdef0123456789',
    'a-z0-9': 'abcdefghijklmnopqrstuvwxyz0123456789',
  };
  const out: string[] = [];
  for (const [k, how] of Object.entries(t.secrets).sort(([a], [b]) => a.localeCompare(b))) {
    if (given[k] !== undefined) continue;
    const [fn, a, b] = how.match(/'[^']*'|\S+/g)!;
    out.push(`${k}=${fn === 'b64' ? randomBytes(Number(a)).toString('base64') : rnd(sets[a!]!, Number(b))}`);
  }
  for (const k of t.needs) if (given[k] === undefined) out.push(`${k}=`);
  for (const [k, v] of Object.entries(given)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new TubError(400, `${k} is not a variable name`);
    if (/[\n\r]/.test(v)) throw new TubError(400, `${k}'s value can't have a line break`);
    out.push(`${k}=${v}`);
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

/** The catalogue shipped with tubd, and which templates have deployed here. */
export class Templates {
  private all?: Map<string, Template>;
  private readonly bundle: string;
  private readonly testedFile: string;

  constructor(bundle: string, stateDir: string) {
    this.bundle = bundle;
    this.testedFile = path.join(stateDir, 'templates-tested.json');
  }

  private async load(): Promise<Map<string, Template>> {
    if (!this.all) {
      const list = existsSync(this.bundle) ? (JSON.parse(await readFile(this.bundle, 'utf8')) as { templates: Template[] }).templates : [];
      this.all = new Map(list.map((t) => [t.slug, t]));
    }
    return this.all;
  }

  private known?: Promise<KnownApps>;

  /** The apps the catalogue can recognise in a tub. */
  apps(): Promise<KnownApps> {
    return (this.known ??= this.load().then((all) => new KnownApps(all.values())));
  }

  private async tested(): Promise<Record<string, { at: string; tub: string }>> {
    return JSON.parse(await readFile(this.testedFile, 'utf8').catch(() => '{}')) as Record<string, { at: string; tub: string }>;
  }

  /** The catalogue without the files, filtered by words in its name, about, category or tags. */
  async list(q = ''): Promise<(Omit<Template, 'files' | 'secrets'> & { tested?: { at: string; tub: string } })[]> {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const tested = await this.tested();
    return [...(await this.load()).values()]
      .filter((t) => {
        const hay = `${t.slug} ${t.title} ${t.about} ${t.category ?? ''} ${t.tags.join(' ')}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .map(({ files: _f, secrets: _s, ...t }) => ({ ...t, ...(tested[t.slug] ? { tested: tested[t.slug] } : {}) }))
      .sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async get(slug: string): Promise<Template & { tested?: { at: string; tub: string } }> {
    const t = (await this.load()).get(slug);
    if (!t) throw new TubError(404, `there is no template ${slug}`);
    const tested = (await this.tested())[slug];
    return { ...t, ...(tested ? { tested } : {}) };
  }

  /** Writes a template's files into an empty folder, with .env (fresh secrets and the values given). */
  async write(slug: string, dir: string, name: string, env: Record<string, string> = {}): Promise<Template> {
    const t = await this.get(slug);
    for (const [f, text] of Object.entries(t.files)) {
      const at = path.join(dir, f);
      if (!at.startsWith(dir + path.sep)) throw new TubError(400, `template file ${f} is outside the tub`);
      await mkdir(path.dirname(at), { recursive: true });
      await writeFile(at, f === 'tub.yaml' ? withNeeds(t.files[f]!.replace(/^name: .*$/m, `name: ${name}`), t) : text, f.endsWith('.sh') ? { mode: 0o755 } : {});
    }
    await writeFile(path.join(dir, '.env'), generateEnv(t, env), { mode: 0o600 });
    return t;
  }

  async markTested(slug: string, tub: string): Promise<void> {
    const all = await this.tested();
    if (all[slug]) return;
    all[slug] = { at: new Date().toISOString(), tub };
    await mkdir(path.dirname(this.testedFile), { recursive: true });
    await writeFile(this.testedFile, JSON.stringify(all, null, 2) + '\n');
  }
}
