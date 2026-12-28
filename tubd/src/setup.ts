// An app's setup: what it asks the owner on first launch, from tub.yaml
// `setup` and `needs`. Here is how the steps are read and which are still
// open; the store (./store.ts) holds the app back meanwhile and saves the
// answers, and the dashboard shows them in the popup agents use.
//
// The words come from whoever wrote the app: short, plain text, and nothing
// that could be taken for Tubs asking (the popup names the app).
import { createHash } from 'node:crypto';
import type { EnvNeed } from './env.ts';
import { TubError } from './errors.ts';
import { envKey, link, must, only, stepList, words, type Fields, type Option } from './steps.ts';

/** The dashboard's cards an app may ask for. */
export const SETUP_CARDS = {
  github: 'GitHub',
  services: 'Shebang services',
  'tub-addresses': 'Addresses',
} as const;
export type SetupCard = keyof typeof SETUP_CARDS;

export interface SetupField { key: string; about?: string; required?: true; /** Typed out of sight. */ hidden?: true }

export type SetupStep = { id: string; title: string; about?: string; required?: true } & (
  | { type: 'choice'; key: string; options: Option[]; many?: true }
  | { type: 'text'; key: string; placeholder?: string }
  | { type: 'secret'; key: string; url?: string }
  | { type: 'todo'; url?: string }
  | { type: 'card'; card: SetupCard }
  /** The keys in `needs` that no step asks for. */
  | { type: 'values'; fields: SetupField[] }
);

/** What a tub remembers while its setup is open (TubRecord.setup). */
export interface SetupRecord {
  /** Not started until this is done: tubd starts nothing of it. */
  hold?: true;
  /** Steps finished or skipped that .env can't show. */
  seen: string[];
  /** When it was last deployed, and whether by an agent, which may still be filling values in. */
  at: string;
  agent?: true;
  /** The owner closed it: it no longer opens by itself. */
  later?: true;
  /** The catalogue's template it came from, marked tested once it is up. */
  template?: string;
  /** An update was refused for these; the version before it still runs. */
  update?: SetupStep[];
  /** That update came from the repository the tub follows, so tubd can get it again itself. */
  source?: true;
  /** Shared keys the version before has, which the update (somebody else's code) gets only if the owner says so. */
  withheld?: string[];
  /** Services whose image came with the app, not built here. */
  images?: string[];
  /** An answer goes into an image it already has: it is built again at the end, or when it next starts. */
  rebuild?: true;
  /**
   * Answered, and about to be started (or updated). Kept until that is done, so a restart of tubd in between doesn't
   * lose it. With `hold` nothing of it runs yet; without, the new version is in place and being started. `rebuild`: it
   * was stopped, so it stays stopped until someone starts it, which builds it with its answers.
   */
  go?: 'start' | 'update' | 'rebuild';
  /** With `go`: it has never run, so a start that fails holds it again. */
  first?: true;
  /** Why it did not start after its last answer. Start tries again. */
  failed?: string;
}

export const MAX_SETUP = 12;
/** How long an agent has to fill in what it knows before the popup opens by itself. */
export const AGENT_MS = 60_000;
export const VALUES = 'values';

/** Names whose value nobody should read over a shoulder. */
const HIDDEN = /KEY|SECRET|TOKEN|PASS|PWD|PRIVATE|CRED|SALT|DSN|JWT|COOKIE|SESSION|SEED|CRYPT|WEBHOOK|CONN(ECTION)?_?STR|(^|_)(DB|DATABASE|MONGO|MONGODB|POSTGRES|POSTGRESQL|MYSQL|MARIADB|REDIS|AMQP|SMTP)_(UR[IL]|CONNECTION)/i;
export const hiddenKey = (key: string): boolean => HIDDEN.test(key);

/** tub.yaml `setup`, read strictly: a mistake is refused at deploy, not found by the owner. */
export function readSetup(raw: unknown): SetupStep[] {
  const out: SetupStep[] = [];
  for (const { at, o } of stepList(raw, MAX_SETUP, 'setup')) {
    const step = readStep(at, o);
    if (out.some((s) => s.id === step.id)) throw new TubError(400, `setup asks for ${step.type === 'todo' ? step.title : step.id} twice`);
    out.push(step);
  }
  return out;
}

function readStep(at: string, o: Fields): SetupStep {
  if (o.required !== undefined && typeof o.required !== 'boolean') throw new TubError(400, `${at}.required is true or false`);
  const about = words(`${at}.about`, o.about, 200);
  const more = { ...(about ? { about } : {}), ...(o.required === true ? { required: true as const } : {}) };
  const title = () => must(`${at}.title`, words(`${at}.title`, o.title, 80));
  switch (o.type) {
    case 'choice': {
      only(at, o, 'key', 'title', 'about', 'options', 'many', 'required');
      const key = envKey(at, o.key);
      if (!Array.isArray(o.options) || o.options.length < 2 || o.options.length > 8) throw new TubError(400, `${at}.options must be 2 to 8 options`);
      const options = o.options.map((x: unknown, n): Option => {
        const v = (typeof x === 'object' && x !== null ? x : { label: x }) as Fields;
        const label = must(`${at}.options[${n}].label`, words(`${at}.options[${n}].label`, typeof v.label === 'number' ? String(v.label) : v.label, 60));
        const said = words(`${at}.options[${n}].about`, v.about, 120);
        // The value .env gets: true, 25 and "monthly" all read well in YAML.
        const id = words(`${at}.options[${n}].value`, v.value === undefined ? label : typeof v.value === 'object' ? v.value : String(v.value), 200);
        return { id: must(`${at}.options[${n}].value`, id), label, ...(said ? { about: said } : {}) };
      });
      if (new Set(options.map((x) => x.id)).size !== options.length) throw new TubError(400, `${at}: each option must have a unique value`);
      if (o.many === true && options.some((x) => x.id.includes(','))) throw new TubError(400, `${at}: with many, a value can't have a comma in it, because .env gets them joined by commas`);
      return { id: key, type: 'choice', key, title: title(), options, ...(o.many === true ? { many: true as const } : {}), ...more };
    }
    case 'text': {
      only(at, o, 'key', 'title', 'about', 'placeholder', 'required');
      const key = envKey(at, o.key);
      if (hiddenKey(key)) throw new TubError(400, `${at}: ${key} looks like a secret. Use secret instead of text to hide what the owner types`);
      const placeholder = words(`${at}.placeholder`, o.placeholder, 60);
      return { id: key, type: 'text', key, title: title(), ...(placeholder ? { placeholder } : {}), ...more };
    }
    case 'secret': {
      only(at, o, 'key', 'title', 'about', 'url', 'required');
      const key = envKey(at, o.key), url = link(`${at}.url`, o.url);
      return { id: key, type: 'secret', key, title: words(`${at}.title`, o.title, 80) ?? key, ...(url ? { url } : {}), ...more };
    }
    case 'todo': {
      only(at, o, 'title', 'about', 'url', 'required');
      const url = link(`${at}.url`, o.url);
      const said = { title: title(), ...(url ? { url } : {}), ...more };
      // Named by what it says: another version's to-do is not taken for one that was done.
      return { id: `todo-${createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 10)}`, type: 'todo', ...said };
    }
    case 'card': {
      only(at, o, 'card', 'about', 'required');
      const card = String(o.card ?? '') as SetupCard;
      if (!Object.hasOwn(SETUP_CARDS, card)) throw new TubError(400, `${at}.card must be one of ${Object.keys(SETUP_CARDS).join(', ')}`);
      return { id: `card-${card}`, type: 'card', card, title: SETUP_CARDS[card], ...more };
    }
    default:
      throw new TubError(400, `${at}.type must be choice, text, secret, todo or card`);
  }
}

/** Every step of an app: its own, then the keys in `needs` no step asks for. */
export function setupOf(meta: { setup?: SetupStep[]; needs?: EnvNeed[] }): SetupStep[] {
  const must = new Set((meta.needs ?? []).filter((n) => n.required).map((n) => n.key));
  const own = (meta.setup ?? []).map((s) => ('key' in s && must.has(s.key) ? { ...s, required: true as const } : s));
  const asked = new Set(own.flatMap((s) => ('key' in s ? [s.key] : [])));
  const fields = (meta.needs ?? []).filter((n) => !asked.has(n.key)).map((n): SetupField => {
    const about = words('about', n.about?.slice(0, 200), 200);
    return { key: n.key, ...(about ? { about } : {}), ...(n.required ? { required: true as const } : {}), ...(hiddenKey(n.key) ? { hidden: true as const } : {}) };
  });
  if (!fields.length) return own;
  const required = fields.some((f) => f.required);
  return [...own, { id: VALUES, type: 'values', title: own.length ? 'More settings' : 'Settings', fields, ...(required ? { required: true as const } : {}) }];
}

/** The keys an app wants a value for from outside, which a shared key may fill: `needs`, and its setup's secrets. */
export function askedKeys(meta: { setup?: SetupStep[]; needs?: EnvNeed[] }): EnvNeed[] {
  const out = [...(meta.needs ?? [])];
  for (const s of meta.setup ?? []) if (s.type === 'secret' && !out.some((n) => n.key === s.key)) out.push({ key: s.key, about: s.title });
  return out;
}

/** Keys the app can't start without that have no value yet. */
export function missingKeys(meta: { setup?: SetupStep[]; needs?: EnvNeed[] }, env: Map<string, string>): string[] {
  return setupOf(meta).flatMap((s) => (s.type === 'values' ? s.fields.filter((f) => f.required).map((f) => f.key) : 'key' in s && s.required ? [s.key] : [])).filter((k) => !env.get(k));
}

/** The steps still to do: what has a value, was seen to or is done already is not asked. */
export function openSteps(steps: SetupStep[], env: Map<string, string>, seen: string[], cardDone: (card: SetupCard) => boolean): SetupStep[] {
  const out: SetupStep[] = [];
  for (const s of steps) {
    // Seen is enough for what can be skipped, and for a to-do, which nothing else tells of. The rest has to be there.
    if (seen.includes(s.id) && (s.type === 'values' ? !s.fields.some((f) => f.required && !env.get(f.key)) : s.type === 'todo' || !s.required)) continue;
    if (s.type === 'card') { if (!cardDone(s.card)) out.push(s); }
    else if (s.type === 'todo') out.push(s);
    else if (s.type === 'values') {
      const fields = s.fields.filter((f) => !env.get(f.key));
      if (!fields.length) continue;
      const { required: _r, ...rest } = s;
      out.push({ ...rest, fields, ...(fields.some((f) => f.required) ? { required: true as const } : {}) });
    } else if (!env.get(s.key)) out.push(s);
  }
  return out;
}

/**
 * Whether any of these keys goes into an image of the compose files: ${KEY} in
 * a `build:`, or a build argument named by the key alone, which Compose fills
 * from .env. The files are as parsed, before Compose fills anything in.
 */
export function buildsWith(files: unknown[], keys: Iterable<string>): boolean {
  const builds = files.flatMap((f) => Object.values((f as { services?: Record<string, { build?: unknown } | null> } | null)?.services ?? {}).flatMap((x) => (x?.build ? [x.build] : [])));
  const text = JSON.stringify(builds);
  const bare = new Set(builds.flatMap((b) => {
    const args = (b as { args?: unknown }).args;
    return Array.isArray(args) ? args.map(String).filter((a) => !a.includes('=')) : Object.entries((args ?? {}) as Fields).filter(([, v]) => v === null).map(([k]) => k);
  }));
  return [...keys].some((k) => bare.has(k) || new RegExp(`\\$\\{?${k}(?![A-Za-z0-9_])`).test(text));
}

/** What a step still needs, in a few words for an agent: the keys, or the card's or to-do's title. */
export const wants = (s: SetupStep): string[] => (s.type === 'values' ? s.fields.filter((f) => f.required || !s.required).map((f) => f.key) : 'key' in s ? [s.key] : [s.title]);

/** What the owner answered, as .env takes it. Refuses what the step didn't ask. */
export function readAnswer(step: SetupStep, answer: unknown): Record<string, string> {
  const line = (key: string, v: unknown, max: number) => {
    if (typeof v !== 'string') throw new TubError(400, `${key} must be a string`);
    const clean = v.trim();
    if (clean.length > max) throw new TubError(400, `${key} is at most ${max.toLocaleString('en')} characters`);
    if (/[\r\n\0]/.test(clean)) throw new TubError(400, `${key} has a line break; it must fit on one line`);
    return clean;
  };
  switch (step.type) {
    case 'choice': {
      const picked = step.many ? answer : [answer];
      if (!Array.isArray(picked) || !picked.length || picked.some((x) => !step.options.some((o) => o.id === x))) throw new TubError(400, 'choose from the options');
      return { [step.key]: [...new Set(picked as string[])].join(',') };
    }
    case 'text': case 'secret': {
      const v = line(step.key, answer, step.type === 'text' ? 2000 : 8192);
      if (!v) throw new TubError(400, 'the answer is empty');
      return { [step.key]: v };
    }
    case 'values': {
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw new TubError(400, 'the answer must be {"KEY": "value"}');
      const given = answer as Fields;
      const odd = Object.keys(given).find((k) => !step.fields.some((f) => f.key === k));
      if (odd) throw new TubError(400, `this step doesn't ask for ${odd}`);
      const out: Record<string, string> = {};
      for (const f of step.fields) {
        const v = given[f.key] === undefined ? '' : line(f.key, given[f.key], 8192);
        if (v) out[f.key] = v;
        else if (f.required) throw new TubError(400, `${f.key} is required`);
      }
      return out;
    }
    default:
      return {};
  }
}
