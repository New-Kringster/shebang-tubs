// Reading the steps of a popup: an agent's request (./summon.ts) and an app's
// setup (./setup.ts). Both come from outside, so they are words, never markup,
// and only the fields a step has. The owner reads them at a glance: short.
import { ENV_KEY } from './env.ts';
import { TubError } from './errors.ts';

export type Fields = Record<string, unknown>;
export interface Option { id: string; label: string; about?: string }

/** Words from outside, on one line: no control characters, and none that reverse the text. */
export function words(name: string, v: unknown, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new TubError(400, `${name} must be a string`);
  const clean = v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (clean.length > max) throw new TubError(400, `${name} is at most ${max} characters: the owner reads it at a glance`);
  return clean || undefined;
}

export function must(name: string, v: string | undefined): string {
  if (!v) throw new TubError(400, `${name} is required`);
  return v;
}

/** A page somewhere else: https, and nothing in it that hides where it goes. */
export function link(name: string, v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > 500 || !URL.canParse(v)) throw new TubError(400, `${name} must be a web address`);
  const u = new URL(v);
  if (u.protocol !== 'https:' || u.username || u.password) throw new TubError(400, `${name} must be an https address without a name or password in it`);
  return u.href;
}

/** A list of steps as objects with a type, at most `max`. */
export function stepList(raw: unknown, max: number, what = 'steps'): { at: string; o: Fields }[] {
  if (!Array.isArray(raw) || !raw.length) throw new TubError(400, `${what} must be a list with at least one step`);
  if (raw.length > max) throw new TubError(400, `${what} has at most ${max} steps`);
  return raw.map((r: unknown, i) => {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) throw new TubError(400, `${what}[${i}] must be an object with a type`);
    return { at: `${what}[${i}]`, o: r as Fields };
  });
}

/** Refuses a field the step doesn't have, so a typo is heard about. */
export function only(at: string, o: Fields, ...keys: string[]): void {
  const odd = Object.keys(o).find((k) => k !== 'type' && !keys.includes(k));
  if (odd) throw new TubError(400, `${at} has no field ${odd}; a ${String(o.type)} step takes ${keys.join(', ')}`);
}

export function envKey(at: string, v: unknown): string {
  const key = String(v ?? '');
  if (!ENV_KEY.test(key) || key.length > 80) throw new TubError(400, `${at}.key must be a variable name, such as OPENAI_API_KEY`);
  return key;
}
