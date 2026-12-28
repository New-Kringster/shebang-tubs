// Agents putting something in front of the owner: one of the dashboard's own
// cards, or a key only the owner has, or a few of these in a row. The
// dashboard opens it as a popup, and the agent reads what came of it. Requests
// live in memory only, like sign-in codes. What an agent may ask for is decided
// in ./summon-cards.ts; here is how a request is read, kept, answered and
// forgotten.
//
// Questions are not for here: the owner is talking to the agent already, and
// shouldn't sign in to Tubs to answer one. A secret is saved by the dashboard
// as a shared key: it never comes through here.
import { randomBytes } from 'node:crypto';
import { TubError } from './errors.ts';
import { envKey, link, must, only, stepList, words } from './steps.ts';

export type Step =
  | { type: 'card'; card: string; tub?: string; title: string; why?: string; needs?: string }
  | { type: 'secret'; key: string; title: string; about?: string; url?: string; replace?: true };

export type StepResult = { state: 'done' | 'skipped' };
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

/** The steps an agent sent, read strictly. Card steps get their title from the caller, which knows the cards. */
export function readSteps(raw: unknown, cardTitle: (card: string, tub: string | undefined) => string): Step[] {
  return stepList(raw, MAX_STEPS).map(({ at, o }): Step => {
    switch (o.type) {
      case 'card': {
        only(at, o, 'card', 'tub', 'why', 'needs');
        const card = must(`${at}.card`, words(`${at}.card`, o.card, 40));
        const tub = words(`${at}.tub`, o.tub, 40);
        const why = words(`${at}.why`, o.why, 200);
        const needs = words(`${at}.needs`, o.needs, 60);
        return { type: 'card', card, ...(tub ? { tub } : {}), title: cardTitle(card, tub), ...(why ? { why } : {}), ...(needs ? { needs } : {}) };
      }
      case 'secret': {
        only(at, o, 'key', 'title', 'about', 'url', 'replace');
        const key = envKey(at, o.key);
        const about = words(`${at}.about`, o.about, 200), url = link(`${at}.url`, o.url);
        return { type: 'secret', key, title: words(`${at}.title`, o.title, 80) ?? key, ...(about ? { about } : {}), ...(url ? { url } : {}), ...(o.replace === true ? { replace: true as const } : {}) };
      }
      case 'choice': case 'text': case 'todo':
        throw new TubError(400, `${at}: ask the owner this in your own chat, where they already talk to you. Tubs only takes settings (card) and keys (secret).`);
      default:
        throw new TubError(400, `${at}.type must be card or secret`);
    }
  });
}

/** What the dashboard sent for a step: done or skipped, and never a value. */
function readResult(raw: unknown): StepResult | null {
  if (raw === null || raw === undefined) return null;
  const { state } = raw as { state?: unknown };
  if (state !== 'done' && state !== 'skipped') throw new TubError(400, 'a step is done or skipped');
  return { state };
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
      const read = o.results.map((r, i) => { const x = readResult(r); return s.results[i] ?? x; });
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
      ...(step.type === 'secret' && s.results[i]?.state === 'done' ? { saved: 'Shared keys' } : {}),
    })),
  };
}
