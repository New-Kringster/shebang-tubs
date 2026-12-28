// A tub's .env, one key at a time: what the dashboard's environment editor and
// an agent's tub.env / tub.env.set read and change. Values stay out of a read
// unless it asks to see them; the keys tub.yaml `needs` and tubd's own keys
// are marked.
import { TubError } from './errors.ts';

export interface EnvVar {
  key: string;
  /** Has a value (an empty one counts as not set). */
  set: boolean;
  /** The value's length, so a read without values still tells a short one from a long one. */
  length: number;
  /** Only when the read asked to see values, or for a plain setting the owner reads. */
  value?: string;
  /** Neither its name nor its value looks like a secret. Told only to the owner. */
  plain?: boolean;
  /** tub.yaml needs it. */
  needed?: boolean;
  /** What tub.yaml says it is for. */
  about?: string;
  /** tubd writes it (sign-in, shebang services): a change lasts until tubd writes it again. */
  managed?: boolean;
  /** Its value is the instance's shared key of that name: replacing the shared key replaces it here. */
  shared?: boolean;
}

export interface EnvNeed {
  key: string;
  about?: string;
  /** A deploy is refused while it has no value (otherwise it only warns). */
  required?: boolean;
}

export interface EnvView {
  vars: EnvVar[];
  /** Keys tub.yaml needs that have no value. */
  missing: string[];
}

export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LINE_KEY = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/** The .env's keys and values, in order; a later line for the same key wins, as in docker compose. */
export function parseEnv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    const m = LINE_KEY.exec(line);
    if (!m) continue;
    out.set(m[1]!, unquote(line.slice(m[0].length).trim()));
  }
  return out;
}

const SECRET_NAME = /KEY|SECRET|TOKEN|PASS|PWD|AUTH|CRED|PRIVATE|SALT|HASH|SIGN|CERT|DSN|HOOK|COOKIE|SESSION|SEED|JWT|PIN(?!G)|OTP|CODE|LICEN[CS]E|CRYPT|CONN|DATABASE_URL|DB_URL|(^|_)(URI|USER|LOGIN|EMAIL)/i;
/**
 * Whether a setting can be read on the page without asking for it: a port, a
 * log level, a time zone. Anything in doubt counts as a secret.
 */
export function plainSetting(key: string, value: string): boolean {
  if (SECRET_NAME.test(key) || value.length > 120 || /[^\x20-\x7e]/.test(value)) return false;
  // An address with a sign-in or a query, and an address of a person.
  if (/@|\?|^data:/.test(value)) return false;
  // A long run of letters and digits is a key, whatever it is called.
  return !/[A-Za-z0-9]{20,}/.test(value) && !/[A-Za-z0-9+/=_-]{16,}/.test(value.replace(/^https?:\/\/[a-z0-9.-]+(:\d+)?/i, '').replace(/[A-Za-z]+(?=[-_/ ]|$)/g, ''));
}

export function envView(text: string, o: { needs?: EnvNeed[]; managed?: Set<string>; shared?: Map<string, string>; reveal?: boolean; plain?: boolean } = {}): EnvView {
  const values = parseEnv(text);
  const needs = new Map((o.needs ?? []).map((n) => [n.key, n] as const));
  const keys = [...values.keys(), ...[...needs.keys()].filter((k) => !values.has(k))];
  const vars = keys.map((key): EnvVar => {
    const v = values.get(key) ?? '';
    const need = needs.get(key);
    const plain = o.plain && v !== '' && plainSetting(key, v);
    return {
      key,
      set: v !== '',
      length: v.length,
      ...((o.reveal && values.has(key)) || plain ? { value: v } : {}),
      ...(plain ? { plain } : {}),
      ...(need ? { needed: true, ...(need.about ? { about: need.about } : {}) } : {}),
      ...(o.managed?.has(key) ? { managed: true } : {}),
      ...(v !== '' && o.shared?.get(key) === v ? { shared: true } : {}),
    };
  });
  return { vars, missing: vars.filter((x) => x.needed && !x.set).map((x) => x.key) };
}

/**
 * The .env with keys set (a new key at the end) or removed (null), leaving
 * every other line, comment and order as it was.
 */
export function editEnv(text: string, change: Record<string, string | null>): string {
  for (const [k, v] of Object.entries(change)) {
    if (!ENV_KEY.test(k)) throw new TubError(400, `${k} is not a variable name: letters, digits and _, not starting with a digit`);
    if (typeof v === 'string' && /[\r\n\0]/.test(v)) throw new TubError(400, `${k}'s value has a line break; .env holds one line per value`);
    if (v !== null && typeof v !== 'string') throw new TubError(400, `${k} must be a string, or null to remove it`);
  }
  const left = new Map(Object.entries(change));
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const k = LINE_KEY.exec(line)?.[1];
    if (k === undefined || !Object.hasOwn(change, k)) {
      out.push(line);
      continue;
    }
    const v = change[k];
    // The first line for a key takes the value; later ones for it go.
    if (v !== null && left.has(k)) out.push(`${k}=${quote(v!)}`);
    left.delete(k);
  }
  for (const [k, v] of left) if (v !== null) out.push(`${k}=${quote(v)}`);
  return out.length ? out.join('\n') + '\n' : '';
}

/** A value as docker compose reads it: single quotes literal, double quotes with \\ escapes, a bare value up to a # after a space. */
function unquote(v: string): string {
  if (v.length >= 2 && v[0] === "'" && v.at(-1) === "'") return v.slice(1, -1);
  if (v.length >= 2 && v[0] === '"' && v.at(-1) === '"') return v.slice(1, -1).replace(/\\(.)/g, '$1');
  return v.replace(/\s+#.*$/, '');
}

/** Quotes a value docker compose would otherwise read differently (spaces at the ends, #, quotes, $). */
function quote(v: string): string {
  if (!/^\s|\s$|[#"'$`\\]/.test(v)) return v;
  if (!v.includes("'")) return `'${v}'`;
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$')}"`;
}
