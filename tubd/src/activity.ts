// Receipts: one line for every change anyone makes, the owner in the
// dashboard or an agent with the API key, whether it worked or not.
// Appended to .tubd/activity.jsonl; the newest 500 stay in memory for
// GET /v1/activity.
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface Receipt {
  /** Increasing; ask for receipts after one you have. */
  id: number;
  at: string;
  actor: 'owner' | 'agent';
  /** What was done, in words: "Deployed notes", "Made notes public". */
  summary: string;
  /** The tub it was about, if any. */
  tub?: string;
  ok: boolean;
  /** Why it failed. */
  error?: string;
  ms: number;
}

const KEEP = 500;

export class Activity {
  private readonly file: string;
  private list: Receipt[] = [];
  private seq = 0;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'activity.jsonl');
  }

  async init(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    const lines = text.trim() ? text.trim().split('\n') : [];
    this.list = lines.slice(-KEEP).flatMap((l) => {
      try {
        return [JSON.parse(l) as Receipt];
      } catch {
        return [];
      }
    });
    this.seq = this.list.at(-1)?.id ?? 0;
  }

  async add(r: Omit<Receipt, 'id' | 'at'>): Promise<Receipt> {
    const receipt: Receipt = { id: ++this.seq, at: new Date().toISOString(), ...r };
    this.list.push(receipt);
    if (this.list.length > KEEP) this.list.splice(0, this.list.length - KEEP);
    await appendFile(this.file, JSON.stringify(receipt) + '\n', { mode: 0o600 }).catch((err: Error) =>
      console.error(`activity not saved: ${err.message}`),
    );
    return receipt;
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
  const tub = /^\/v1\/tubs\/([^/]+)(?:\/([a-z-]+))?$/.exec(p);
  if (tub) {
    const [, name, action] = tub;
    if (!action && method === 'PUT') return { summary: `Deployed ${name}`, tub: name };
    if (!action && method === 'DELETE') return { summary: `Deleted ${name}`, tub: name };
    if (action === 'start') return { summary: `Started ${name}`, tub: name };
    if (action === 'stop') return { summary: `Stopped ${name}`, tub: name };
    if (action === 'export') return { summary: `Exported ${name}`, tub: name };
    if (action === 'domain' && method === 'PUT') return { summary: `Made ${name} public`, tub: name };
    if (action === 'domain' && method === 'DELETE') return { summary: `Made ${name} private`, tub: name };
    if (action === 'clerk-claim') return { summary: `Checked ${name}'s Clerk claim`, tub: name };
    return undefined;
  }
  const words: Record<string, string> = {
    'PUT /v1/tunnel': 'Turned public addresses on',
    'DELETE /v1/tunnel': 'Turned public addresses off',
    'POST /v1/tunnel/login': 'Started Connect Cloudflare',
    'PUT /v1/auth-providers': 'Saved sign-in providers',
    'POST /v1/auth-providers/auth0/connect': 'Started Connect Auth0',
    'POST /v1/services/connect': 'Started connecting shebang services',
    'DELETE /v1/services': 'Disconnected shebang services',
    'POST /v1/api-key/rotate': 'Replaced the API key',
    'POST /v1/owner/password': 'Changed the owner password',
    'POST /v1/owner/shebang/unlink': 'Unlinked the shebang account',
    'POST /v1/setup': 'Created the owner account',
    'POST /v1/onboarding': 'Finished setup',
  };
  const w = words[`${method} ${p}`];
  return w ? { summary: w } : undefined;
}
