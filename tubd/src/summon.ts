// Agents putting something in front of the owner: one of the dashboard's own
// cards, or a short flow of steps. The dashboard opens it as a popup, and the
// agent reads what came of it. Requests live in memory only, like sign-in
// codes. What an agent may ask for is decided in ./summon-cards.ts; here is
// how a request is read, kept, answered and forgotten.
//
// Agents give words, never markup, and only these kinds of step. A secret is
// saved by the dashboard as a shared key: it never comes through here.
import { randomBytes } from 'node:crypto';
import { ENV_KEY } from './env.ts';
import { TubError } from './errors.ts';

export type Step =
  | { type: 'card'; card: string; tub?: string; title: string; why?: string; needs?: string }
  | { type: 'choice'; title: string; about?: string; options: { id: string; label: string; about?: string }[]; many?: true }
  | { type: 'text'; title: string; about?: string; placeholder?: string; optional?: true }
  | { type: 'secret'; key: string; title: string; about?: string; url?: string; replace?: true }
  | { type: 'todo'; title: string; about?: string; url?: string };

export type StepResult = { state: 'done'; answer?: string | string[] } | { state: 'skipped' };
/** waiting: nobody has seen it. open: it is on the owner's screen, or was. */
export type SummonState = 'waiting' | 'open' | 'done' | 'closed' | 'expired';

export interface Summon {
  id: string;
  agent: { id: string; name: string };
  title: string;
  why: string;
  steps: Step[];
  results: (StepResult | null)[];
  state: SummonState;
  /** It waits in the bar instead of opening by itself: the owner just closed one from this agent. */
  quiet?: true;
  createdAt: string;
  expiresAt: string;
}

const LAST_MS = 30 * 60_000;
const QUIET_MS = 10 * 60_000;
const MAX_WAITING = 20;
export const MAX_STEPS = 8;
/** The longest one read waits for the owner. */
export const MAX_WAIT_SECONDS = 120;

/** Words an agent wrote, on one line: no control characters, and none that reverse the text. */
export function words(name: string, v: unknown, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new TubError(400, `${name} must be a string`);
  const clean = v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (clean.length > max) throw new TubError(400, `${name} is at most ${max} characters: the owner reads it at a glance`);
  return clean || undefined;
}
const must = (name: string, v: string | undefined): string => {
  if (!v) throw new TubError(400, `${name} is required`);
  return v;
};

function link(name: string, v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > 500 || !URL.canParse(v)) throw new TubError(400, `${name} must be a web address`);
  const u = new URL(v);
  if (u.protocol !== 'https:' || u.username || u.password) throw new TubError(400, `${name} must be an https address without a name or password in it`);
  return u.href;
}

/** What a text step may not ask for: it goes back to the agent as it was typed. */
const PRIVATE = /\b(pass(word|code|phrase)s?|pins?|otp|2fa|mfa|cvv|cvc|(card|account) number|(one.?time|verification|recovery|backup|security|login|sign.?in) codes?|(api|secret|private|access) keys?|tokens?|secrets?|codes?\b.{0,30}\b(e-?mails?|sms|texts?|phone|app|messages?|sent)|(sent|texted|e-?mailed)\b.{0,30}\bcodes?)\b/i;

/**
 * The steps an agent sent, read strictly. Card steps get their title from the
 * caller, which knows the cards. `around` is what else the owner reads beside them.
 */
export function readSteps(raw: unknown, cardTitle: (card: string, tub: string | undefined) => string, around = ''): Step[] {
  if (!Array.isArray(raw) || !raw.length) throw new TubError(400, 'steps must be a list with at least one step');
  if (raw.length > MAX_STEPS) throw new TubError(400, `a flow has at most ${MAX_STEPS} steps`);
  return raw.map((r: unknown, i): Step => {
    const at = `steps[${i}]`;
    if (typeof r !== 'object' || r === null || Array.isArray(r)) throw new TubError(400, `${at} must be an object with a type`);
    const o = r as Record<string, unknown>;
    const only = (...keys: string[]) => {
      const odd = Object.keys(o).find((k) => k !== 'type' && !keys.includes(k));
      if (odd) throw new TubError(400, `${at} has no field ${odd}; a ${String(o.type)} step takes ${keys.join(', ')}`);
    };
    const title = () => must(`${at}.title`, words(`${at}.title`, o.title, 80));
    const about = () => words(`${at}.about`, o.about, 200);
    switch (o.type) {
      case 'card': {
        only('card', 'tub', 'why', 'needs');
        const card = must(`${at}.card`, words(`${at}.card`, o.card, 40));
        const tub = words(`${at}.tub`, o.tub, 40);
        const why = words(`${at}.why`, o.why, 200);
        const needs = words(`${at}.needs`, o.needs, 60);
        return { type: 'card', card, ...(tub ? { tub } : {}), title: cardTitle(card, tub), ...(why ? { why } : {}), ...(needs ? { needs } : {}) };
      }
      case 'choice': {
        only('title', 'about', 'options', 'many');
        if (!Array.isArray(o.options) || o.options.length < 2 || o.options.length > 8) throw new TubError(400, `${at}.options must be 2 to 8 options`);
        const options = o.options.map((x: unknown, n) => {
          const v = typeof x === 'string' ? { label: x } : (x as Record<string, unknown> | null);
          if (typeof v !== 'object' || v === null) throw new TubError(400, `${at}.options[${n}] must be a string or {id?, label, about?}`);
          const label = must(`${at}.options[${n}].label`, words('an option', v.label, 60));
          const more = words('an option', (v as Record<string, unknown>).about, 120);
          return { id: words('an option', (v as Record<string, unknown>).id, 60) ?? label, label, ...(more ? { about: more } : {}) };
        });
        if (new Set(options.map((x) => x.id)).size !== options.length) throw new TubError(400, `${at}.options must differ from each other`);
        const more = about();
        return { type: 'choice', title: title(), ...(more ? { about: more } : {}), options, ...(o.many === true ? { many: true as const } : {}) };
      }
      case 'text': {
        only('title', 'about', 'placeholder', 'optional');
        const t = title(), more = about(), hint = words(`${at}.placeholder`, o.placeholder, 60);
        if (PRIVATE.test([around, t, more, hint].join(' '))) throw new TubError(400, `${at}, with the request's title and why, asks for something private, and a text step's answer comes back to you as it was typed. Use a secret step, or the card where the owner signs in.`);
        return { type: 'text', title: t, ...(more ? { about: more } : {}), ...(hint ? { placeholder: hint } : {}), ...(o.optional === true ? { optional: true as const } : {}) };
      }
      case 'secret': {
        only('key', 'title', 'about', 'url', 'replace');
        const key = String(o.key ?? '');
        if (!ENV_KEY.test(key) || key.length > 80) throw new TubError(400, `${at}.key must be a variable name, such as OPENAI_API_KEY: the value is kept in Shared keys under it`);
        const more = about(), url = link(`${at}.url`, o.url);
        return { type: 'secret', key, title: words(`${at}.title`, o.title, 80) ?? key, ...(more ? { about: more } : {}), ...(url ? { url } : {}), ...(o.replace === true ? { replace: true as const } : {}) };
      }
      case 'todo': {
        only('title', 'about', 'url');
        const more = about(), url = link(`${at}.url`, o.url);
        return { type: 'todo', title: title(), ...(more ? { about: more } : {}), ...(url ? { url } : {}) };
      }
      default:
        throw new TubError(400, `${at}.type must be card, choice, text, secret or todo`);
    }
  });
}

/** An answer the dashboard sent, held to what the step asked. */
function readResult(step: Step, raw: unknown): StepResult | null {
  if (raw === null || raw === undefined) return null;
  const r = raw as { state?: unknown; answer?: unknown };
  if (r.state === 'skipped') return { state: 'skipped' };
  if (r.state !== 'done') throw new TubError(400, 'a step is done or skipped');
  if (step.type === 'text') {
    if (typeof r.answer !== 'string' || r.answer.length > 2000) throw new TubError(400, 'a text answer is at most 2,000 characters');
    if (!r.answer.trim() && !step.optional) throw new TubError(400, 'the answer is empty');
    return { state: 'done', answer: r.answer.trim() };
  }
  if (step.type === 'choice') {
    const picked = step.many ? r.answer : [r.answer];
    if (!Array.isArray(picked) || !picked.length || picked.some((x) => !step.options.some((o) => o.id === x))) throw new TubError(400, 'choose from the options');
    return { state: 'done', answer: step.many ? [...new Set(picked as string[])] : (picked[0] as string) };
  }
  // A card, a secret or something done elsewhere has no words to pass on.
  return { state: 'done' };
}

const finished = (s: Summon) => s.state === 'done' || s.state === 'closed' || s.state === 'expired';

export class Summons {
  private all: Summon[] = [];
  /** When the owner last closed a request, by agent. */
  private readonly shut = new Map<string, number>();
  private readonly waiters = new Set<() => void>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private sweep(): void {
    const now = this.now();
    for (const s of this.all) if (!finished(s) && Date.parse(s.expiresAt) <= now) s.state = 'expired';
    // An answer stays readable for as long again.
    this.all = this.all.filter((s) => Date.parse(s.expiresAt) + LAST_MS > now);
    for (const [id, at] of this.shut) if (now - at >= QUIET_MS) this.shut.delete(id);
  }

  private wake(): void {
    for (const w of [...this.waiters]) w();
  }

  create(agent: { id: string; name: string }, o: { title: string; why: string; steps: Step[] }): Summon {
    this.sweep();
    const open = this.all.filter((s) => !finished(s));
    const mine = open.find((s) => s.agent.id === agent.id);
    if (mine) throw new TubError(409, `your request ${mine.id} is still with the owner: read it with ui.request.get, or take it back with ui.request.cancel. Put several things in one request as steps.`);
    if (open.length >= MAX_WAITING) throw new TubError(429, 'too many requests are waiting for the owner');
    const now = this.now();
    const s: Summon = {
      id: randomBytes(6).toString('hex'), agent: { id: agent.id, name: agent.name }, ...o,
      results: o.steps.map(() => null), state: 'waiting',
      ...(this.shut.has(agent.id) ? { quiet: true as const } : {}),
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + LAST_MS).toISOString(),
    };
    this.all.push(s);
    return s;
  }

  /** What the owner still has to see to, oldest first. `known` drops agents whose key is gone. */
  pending(known?: (agent: string) => boolean): Summon[] {
    this.sweep();
    if (known) for (const s of this.all) if (!finished(s) && !known(s.agent.id)) s.state = 'expired';
    return this.all.filter((s) => !finished(s));
  }

  /** An agent's own request; anyone else's does not exist to it. */
  get(id: string, agent: string): Summon {
    this.sweep();
    const s = this.all.find((x) => x.id === id && x.agent.id === agent);
    if (!s) throw new TubError(404, `no request ${id}; they are forgotten after an hour, and when tubd restarts`);
    return s;
  }

  /** The request once the owner is finished with it, or as it stands when the time is up. */
  async wait(id: string, agent: string, seconds: number): Promise<Summon> {
    const until = Date.now() + Math.min(Math.max(seconds, 0), MAX_WAIT_SECONDS) * 1000;
    for (;;) {
      const s = this.get(id, agent);
      const left = until - Date.now();
      if (finished(s) || left <= 0) return s;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(done);
          resolve();
        };
        // Wakes now and then too, so an expiry is noticed.
        const timer = setTimeout(done, Math.min(left, 5000));
        this.waiters.add(done);
      });
    }
  }

  /**
   * The owner's side: it is on screen, a step was answered, or it is over. A
   * step keeps its first answer, so two windows can't undo each other's, and
   * the last answer finishes it whichever window it came from.
   */
  answer(id: string, o: { state: 'open' | 'done' | 'closed'; results?: unknown }): Summon {
    this.sweep();
    const s = this.all.find((x) => x.id === id);
    if (!s || finished(s)) throw new TubError(409, 'that request is over: it was answered somewhere else, taken back, or it ran out');
    if (o.results !== undefined) {
      if (!Array.isArray(o.results) || o.results.length !== s.steps.length) throw new TubError(400, 'results must have one entry for each step');
      const read = o.results.map((r, i) => { const x = readResult(s.steps[i]!, r); return s.results[i] ?? x; });
      if (o.state === 'done' && read.includes(null)) throw new TubError(400, 'every step must be done or skipped first');
      s.results = read;
    }
    const all = !s.results.includes(null);
    if (o.state === 'done' && !all) throw new TubError(400, 'every step must be done or skipped first');
    s.state = o.state === 'open' && all ? 'done' : o.state;
    if (s.state === 'closed') this.shut.set(s.agent.id, this.now());
    if (finished(s)) this.wake();
    return s;
  }

  cancel(id: string, agent: string): void {
    const s = this.get(id, agent);
    if (!finished(s)) this.all = this.all.filter((x) => x !== s);
    this.wake();
  }
}

/** A request as its agent reads it. */
export function summonView(s: Summon): Record<string, unknown> {
  return {
    id: s.id, state: s.state, expiresAt: s.expiresAt,
    steps: s.steps.map((step, i) => ({
      type: step.type, title: step.title,
      ...(step.type === 'card' ? { card: step.card, ...(step.tub ? { tub: step.tub } : {}) } : {}),
      ...(step.type === 'secret' ? { key: step.key } : {}),
      state: s.results[i]?.state ?? 'waiting',
      ...(s.results[i]?.state === 'done' && 'answer' in s.results[i]! ? { answer: (s.results[i] as { answer?: unknown }).answer } : {}),
      ...(step.type === 'secret' && s.results[i]?.state === 'done' ? { saved: 'Shared keys' } : {}),
    })),
  };
}
