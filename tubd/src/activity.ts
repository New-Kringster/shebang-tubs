// Receipts: one line for every change anyone makes, the owner in the
// dashboard or an agent with the API key, whether it worked or not.
// Appended to .tubd/activity.jsonl; the newest 500 stay in memory for
// GET /v1/activity. Every change since then is counted by day for
// GET /v1/activity/days.
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface Receipt {
  /** Increasing; ask for receipts after one you have. */
  id: number;
  at: string;
  /** owner and agent through the API; github for a deploy GitHub set off (a push), tubd for its own schedule. */
  actor: 'owner' | 'agent' | 'github' | 'tubd';
  /** The agent's name, when it signed in with the command line tool. */
  agent?: string;
  owner?: string;
  /** What was done, in words: "Deployed notes", "Made notes public". */
  summary: string;
  /** The tub it was about, if any. */
  tub?: string;
  /** The feature it turned on or off, so open dashboards look again. */
  feature?: string;
  ok: boolean;
  /** Why it failed. */
  error?: string;
  ms: number;
}

const KEEP = 500;
/** Every time zone is a whole number of these from UTC. */
const QUARTER = 15 * 60_000;
/** A year and the days that fill its first week. */
const YEAR = 371 * 24 * 3600_000;

export class Activity {
  private readonly file: string;
  private list: Receipt[] = [];
  private seq = 0;
  /** Changes in each quarter of an hour. */
  private readonly quarters = new Map<number, number>();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'activity.jsonl');
  }

  async init(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    const lines = text.trim() ? text.trim().split('\n') : [];
    const all = lines.flatMap((l) => {
      try {
        return [JSON.parse(l) as Receipt];
      } catch {
        return [];
      }
    });
    for (const r of all) this.count(r);
    this.list = all.slice(-KEEP);
    this.seq = this.list.at(-1)?.id ?? 0;
  }

  async add(r: Omit<Receipt, 'id' | 'at'>): Promise<Receipt> {
    const receipt: Receipt = { id: ++this.seq, at: new Date().toISOString(), ...r };
    this.list.push(receipt);
    this.count(receipt);
    if (this.list.length > KEEP) this.list.splice(0, this.list.length - KEEP);
    await appendFile(this.file, JSON.stringify(receipt) + '\n', { mode: 0o600 }).catch((err: Error) =>
      console.error(`activity not saved: ${err.message}`),
    );
    return receipt;
  }

  /** What tubd does on its own schedule is no one's change, and what failed changed nothing. */
  private count(r: Receipt): void {
    const at = Date.parse(r.at);
    if (r.actor === 'tubd' || !r.ok || !(at > Date.now() - YEAR)) return;
    const quarter = Math.floor(at / QUARTER);
    this.quarters.set(quarter, (this.quarters.get(quarter) ?? 0) + 1);
  }

  /** Changes on each day of the last year that had any, by date in `zone`. Throws a RangeError for a zone there is not. */
  days(zone = 'UTC'): Record<string, number> {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const out: Record<string, number> = {};
    for (const [quarter, n] of this.quarters) {
      if (quarter * QUARTER < Date.now() - YEAR) continue;
      const day = date.format(quarter * QUARTER);
      out[day] = (out[day] ?? 0) + n;
    }
    return out;
  }

  /** Newest first: everything after `after`, at most `limit`. */
  since(after = 0, limit = 100): Receipt[] {
    return this.list.filter((r) => r.id > after).slice(-limit).reverse();
  }
}

/**
 * Words for a change, from its route. Undefined for requests that change
 * nothing worth a receipt (sign-in, reading).
 */
export function describe(method: string, p: string): { summary: string; tub?: string } | undefined {
  const pause = /^\/v1\/tubs\/([^/]+)\/addresses\/([^/]+)\/(pause|resume)$/.exec(p);
  if (pause && method === 'POST') return { summary: `${pause[3] === 'pause' ? 'Paused' : 'Resumed'} ${pause[2]} on ${pause[1]}`, tub: pause[1] };
  const look = /^\/v1\/tubs\/([^/]+)\/icon$/.exec(p);
  if (look) return { summary: `Changed ${look[1]}'s icon`, tub: look[1] };
  const snap = /^\/v1\/tubs\/([^/]+)\/snapshots(?:\/([^/]+)(?:\/(restore))?)?$/.exec(p);
  if (snap) {
    const [, name, id, restore] = snap;
    if (restore) return { summary: `Restored a snapshot of ${name}`, tub: name };
    if (id === 'limits') return { summary: `Changed how many snapshots ${name} keeps`, tub: name };
    if (id && method === 'DELETE') return { summary: `Deleted a snapshot of ${name}`, tub: name };
    if (!id && method === 'POST') return { summary: `Took a snapshot of ${name}`, tub: name };
    return undefined;
  }
  const dsk = /^\/v1\/tubs\/([^/]+)\/disk$/.exec(p);
  if (dsk && method === 'PUT') return { summary: `Changed ${dsk[1]}'s disk`, tub: dsk[1] };
  const lim = /^\/v1\/tubs\/([^/]+)\/limits$/.exec(p);
  if (lim && method === 'PUT') return { summary: `Changed ${lim[1]}'s limits`, tub: lim[1] };
  const power = /^\/v1\/tubs\/([^/]+)\/power\/(pause|resume)$/.exec(p);
  if (power && method === 'POST') return { summary: `${power[2] === 'pause' ? 'Paused' : 'Resumed'} ${power[1]}`, tub: power[1] };
  if (p === '/v1/images/prune' && method === 'POST') return { summary: 'Cleaned up old images' };
  if (/^\/v1\/devices\/[^/]+$/.test(p) && method === 'DELETE') return { summary: 'Signed a phone out' };
  const check = /^\/v1\/tubs\/([^/]+)\/source\/check$/.exec(p);
  if (check && method === 'POST') return { summary: `Checked GitHub for ${check[1]}`, tub: check[1] };
  const branches = /^\/v1\/github\/repos\//.exec(p);
  if (branches) return undefined;
  const address = /^\/v1\/tubs\/([^/]+)\/addresses(?:\/([^/]+))?$/.exec(p);
  if (address) {
    const [, name, label] = address;
    if (method === 'POST') return { summary: `Gave ${name} another address`, tub: name };
    if (method === 'DELETE') return { summary: `Took ${label} off ${name}`, tub: name };
  }
  const tub = /^\/v1\/tubs\/([^/]+)(?:\/([a-z-]+))?$/.exec(p);
  if (tub) {
    const [, name, action] = tub;
    if (!action && method === 'PUT') return { summary: `Deployed ${name}`, tub: name };
    if (!action && method === 'DELETE') return { summary: `Deleted ${name}`, tub: name };
    if (action === 'external') return { summary: method === 'DELETE' ? `Forgot an external address of ${name}` : `Recorded an external address for ${name}`, tub: name };
    if (action === 'file' && method === 'PUT') return { summary: `Edited a file in ${name}`, tub: name };
    if (action === 'pause') return { summary: `Paused ${name} on the web`, tub: name };
    if (action === 'resume') return { summary: `Resumed ${name} on the web`, tub: name };
    if (action === 'start') return { summary: `Started ${name}`, tub: name };
    if (action === 'stop') return { summary: `Stopped ${name}`, tub: name };
    if (action === 'export') return { summary: `Exported ${name}`, tub: name };
    if (action === 'domain' && method === 'PUT') return { summary: `Made ${name} public`, tub: name };
    if (action === 'domain' && method === 'DELETE') return { summary: `Made ${name} private`, tub: name };
    if (action === 'clerk-claim') return { summary: `Checked ${name}'s Clerk claim`, tub: name };
    if (action === 'revert') return { summary: `Reverted ${name} to an earlier version`, tub: name };
    if (action === 'source' && method === 'PUT') return { summary: `Connected ${name} to GitHub`, tub: name };
    if (action === 'source' && method === 'DELETE') return { summary: `Stopped ${name} following GitHub`, tub: name };
    return undefined;
  }
  const words: Record<string, string> = {
    'PUT /v1/tunnel': 'Turned public addresses on',
    'DELETE /v1/tunnel': 'Turned public addresses off',
    'PUT /v1/tunnel/main': 'Changed the main domain',
    'POST /v1/tunnel/login': 'Started Connect Cloudflare',
    'PUT /v1/auth-providers': 'Saved sign-in providers',
    'POST /v1/services/connect': 'Started connecting shebang services',
    'DELETE /v1/services': 'Disconnected shebang services',
    'PUT /v1/services/consent': 'Answered the Shebang services agreement',
    'POST /v1/api-key/rotate': 'Replaced the API key',
    'POST /v1/owner/password': 'Changed the owner password',
    'POST /v1/owner/shebang/unlink': 'Unlinked the shebang account',
    'POST /v1/setup': 'Created the owner account',
    'POST /v1/onboarding': 'Finished setup',
    'POST /v1/github/connect': 'Started connecting GitHub',
    'PUT /v1/github/token': 'Connected GitHub with a token',
    'DELETE /v1/github': 'Disconnected GitHub',
    'POST /v1/github/repos': 'Created a GitHub repository',
    'PUT /v1/snapshots/defaults': 'Changed how many snapshots tubs keep',
  };
  const w = words[`${method} ${p}`];
  return w ? { summary: w } : undefined;
}
