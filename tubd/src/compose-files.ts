// The compose files a tub is made of, and the files with variables and labels
// they name. Compose's resolved config, which lint.ts checks, shows what came
// of `include`, `extends`, `env_file` and `label_file`, but not which files
// they named, nor a service whose profile is off. So those are looked up here,
// from file to file as Compose does it, before Compose reads any of them.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseAllDocuments, visit } from 'yaml';
import { COMPOSE_NAMES } from './compose-import.ts';
import { leavesTub, OUTSIDE, PROVIDER, type LintIssue } from './lint.ts';
import { MESH_SERVICE } from './override.ts';

type Values = Record<string, unknown>;
/** Where a value was found: the file, the folder its paths start from, and whether an include on the way there has an env file of its own. */
interface Place {
  file: string;
  base: string;
  ownEnv: boolean;
}

/** What Compose fetches instead of looking in the folder, also when a file there has that name. */
const FETCHED = /^github\.com\/|^[^/]*@[^/]*:|:\/\//;

/** What tubd, a build pack or Compose reads or writes in a tub by itself, besides what compose.yaml and tub.yaml name. */
const OWN_FILES = [
  'tub.yaml', ...COMPOSE_NAMES, 'compose.override.yaml', '.env', '.env.preview', 'deployment.yaml', 'images', 'data', 'restore',
  'Dockerfile', '.dockerignore', 'railpack-plan.json', 'railpack-info.json', 'wrangler.json', 'wrangler.jsonc', '.assetsignore',
];

/** Checks that those are the tub's own: to do before any of them is opened. */
export function lintOwnFiles(tubDir: string): LintIssue[] {
  const images = path.join(tubDir, 'images');
  const saved = !leavesTub(tubDir, images) && existsSync(images) && statSync(images).isDirectory() ? readdirSync(images).map((f) => `images/${f}`) : [];
  return [...OWN_FILES, ...saved].flatMap((name) => {
    const why = leavesTub(tubDir, path.join(tubDir, name));
    return why ? [{ level: 'error' as const, message: `${name} ${why}` }] : [];
  });
}

const listOf = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const mapOf = (v: unknown): Values => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Values) : {});

/** The documents in a compose file, read as YAML the way Compose does. undefined when it is none. */
async function documentsIn(file: string): Promise<Values[] | undefined> {
  const at = await stat(file).catch(() => undefined);
  // Compose says itself which file is missing.
  if (!at) return [];
  if (!at.isFile()) return undefined;
  try {
    const text = await readFile(file, 'utf8');
    // UTF-16, which Compose reads and this doesn't.
    if (text.includes('\0')) return undefined;
    const docs = [...parseAllDocuments(text, { merge: true, customTags: ['binary'], logLevel: 'silent' })].map((doc) => {
      if (doc.errors.length) throw doc.errors[0]!;
      visit(doc, { Scalar: (_, node) => void (node.value instanceof Uint8Array && (node.value = Buffer.from(node.value).toString())) });
      return (doc.toJS() ?? {}) as unknown;
    });
    return docs.every((d) => typeof d === 'object' && !Array.isArray(d)) ? (docs as Values[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks the compose files of the tub in `tubDir`: each is in its folder, with
 * the files it names, and no service in them starts a program. `fill` fills in the variables of the
 * tub's own .env, as Compose does (TubCompose.fillIn).
 *
 * `whileOn` counts only for services that are on, as with what lintTub checks:
 * Compose doesn't read the env and label files of one whose profile is off.
 */
export async function lintFiles(tubDir: string, fill: <T>(values: T) => Promise<T>): Promise<{ always: LintIssue[]; whileOn: LintIssue[] }> {
  const issues = new Map<string, { key: string; issue: LintIssue }>();
  const seen = new Set<string>();
  /** Services with a profile. */
  const canBeOff = new Set<string>();
  /** Services that another one, in another file, starts from. It may be on while they are off. */
  const bases = new Set<string>();
  const tell = (key: string, message: string, service?: string) => void issues.set(`${service} ${message}`, { key, issue: { level: 'error', ...(service ? { service } : {}), message } });

  /** A value as text. One with a variable from an include's own env file is unknown here. */
  const plain = (key: string, value: unknown, from: Place, service?: string): string | undefined => {
    if (typeof value === 'string' && !(from.ownEnv && value.includes('$'))) return value;
    tell(key, `${key} ${typeof value === 'string' ? value : JSON.stringify(value)} can't be checked: ${typeof value === 'string' ? 'it has a variable in it, and the include it is in has an env file of its own' : 'it is no path'}`, service);
    return undefined;
  };
  /** The full path of what a key names, if that is in the tub's folder. */
  const within = (key: string, value: unknown, from: Place, service?: string): string | undefined => {
    const text = plain(key, value, from, service);
    if (text === undefined) return undefined;
    const at = path.resolve(from.base, text);
    const why = (/_file$/.test(key) ? /^~/ : FETCHED).test(text) ? OUTSIDE : leavesTub(tubDir, at);
    if (!why) return at;
    tell(key, `${key} ${text} ${why}`, service);
    return undefined;
  };

  /** What a compose file says of other files, a document at a time. */
  const read = async (key: string, { file, ownEnv }: Place, service?: string): Promise<{ include?: unknown; services: Record<string, Values> }[]> => {
    const docs = await documentsIn(file);
    if (!docs) tell(key, `${key} ${path.relative(tubDir, file)} can't be checked: it is no compose file tubd can read`.trimStart(), service);
    const named = (docs ?? []).map((doc) => ({
      include: doc.include,
      services: Object.fromEntries(Object.entries(mapOf(doc.services)).map(([name, svc]) => {
        const { provider, extends: from, env_file, label_file, profiles } = mapOf(svc);
        return [name, { provider: !!provider, extends: from, env_file, label_file, profiles: !!profiles }];
      })),
    }));
    return !ownEnv && JSON.stringify(named).includes('$') ? fill(named) : named;
  };

  const checkService = async (svc: Values, from: Place, name: string): Promise<void> => {
    if (svc.profiles) canBeOff.add(name);
    if (svc.provider) tell('provider', PROVIDER, name);
    for (const f of listOf(svc.env_file)) within('env_file', mapOf(f).path ?? f, from, name);
    for (const f of listOf(svc.label_file)) within('label_file', f, from, name);
    if (!svc.extends) return;
    const { file, service } = typeof svc.extends === 'string' ? { file: undefined, service: svc.extends } : mapOf(svc.extends);
    let there = from;
    if (file !== undefined && file !== null) {
      const at = within('extends', file, from, name);
      if (!at) return;
      there = { file: at, base: path.dirname(at), ownEnv: from.ownEnv };
    }
    const base = plain('extends', service, from, name);
    const step = JSON.stringify([name, there, base]);
    if (base === undefined || seen.has(step)) return;
    seen.add(step);
    const found = (await read('extends', there, name)).filter((doc) => Object.hasOwn(doc.services, base));
    if (!found.length) bases.add(base);
    for (const doc of found) await checkService(doc.services[base]!, there, name);
  };

  const checkFile = async (key: string, from: Place): Promise<void> => {
    const step = JSON.stringify(from);
    if (seen.has(step)) return;
    seen.add(step);
    for (const doc of await read(key, from)) {
      for (const entry of listOf(doc.include)) {
        const inc = typeof entry === 'string' ? { path: entry } : mapOf(entry);
        const files = listOf(inc.path).map((p) => within('include', p, from));
        // Compose takes /dev/null for none.
        const envFiles = listOf(inc.env_file).filter((f) => f !== '/dev/null').map((f) => within('include env_file', f, from));
        const base = inc.project_directory ? within('include project_directory', inc.project_directory, from) : files[0] && path.dirname(files[0]);
        if (!base) continue;
        // When it names none at all, Compose reads the .env there, if any.
        if (!listOf(inc.env_file).length) {
          const beside = within('include env_file', path.relative(tubDir, path.join(base, '.env')), { ...from, base: tubDir, ownEnv: false });
          if (!beside || existsSync(beside)) envFiles.push(beside);
        }
        const ownEnv = from.ownEnv || envFiles.some((f) => f !== path.join(tubDir, '.env'));
        for (const file of files) if (file) await checkFile('include', { file, base, ownEnv });
      }
      for (const [name, svc] of Object.entries(doc.services)) {
        // lintTub takes the one of that name for tubd's.
        if (name === MESH_SERVICE) tell('name', 'has the name of a service shebang tubs adds itself; give it another', name);
        await checkService(svc, from, name);
      }
    }
  };

  for (const file of ['compose.yaml', 'compose.override.yaml']) await checkFile('', { file: path.join(tubDir, file), base: tubDir, ownEnv: false });
  const always: LintIssue[] = [];
  const whileOn: LintIssue[] = [];
  for (const { key, issue } of issues.values()) {
    const waits = (key === 'env_file' || key === 'label_file') && canBeOff.has(issue.service!) && !bases.has(issue.service!);
    (waits ? whileOn : always).push(issue);
  }
  return { always, whileOn };
}
