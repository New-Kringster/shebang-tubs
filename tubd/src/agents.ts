// Agents that signed in with the shebang-tubs command line tool. Each gets a
// key of its own, named, listed in Settings and revocable on its own, instead
// of the owner pasting the instance key into a prompt.
//
// Signing in takes the instance's connect code: the owner hands it over once,
// in the Connect an agent text at setup, and any agent with it gets its key at
// once (Settings makes a new code, and the old one stops working). Or, for
// owners who want to approve each agent, a device flow (RFC 8628 in shape): the
// tool asks for a code, prints a link for its human, and polls; the owner
// approves the code in the dashboard; the next poll gets the key, once. Keys are
// stored as hashes in .tubd/agent-keys.json; device codes live in memory only;
// the connect code in .tubd/agent-connect.json (0600), so the dashboard can show
// it again.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';
import type { Grant, Grantable } from './access.ts';

export interface AgentKey {
  id: string;
  name: string;
  /** The first characters of the key, to recognise it. */
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
  /** The assistants that used it, and when each last did: several can share one account, and so one key. */
  tools?: Record<string, string>;
  /** What it may do while agents are scoped; unset for keys from before 0.36 (the default grant). */
  grant?: Grant;
  /** More it asked for, waiting for the owner. */
  asked?: GrantRequest;
  /** When the key stops working; unset: never. tubd alerts (expiry.soon) a few days before. */
  expiresAt?: string;
}

/** An agent asking for more than it was given. */
export interface GrantRequest {
  groups: Grantable[];
  secrets: boolean;
  why?: string;
  at: string;
}

interface StoredKey extends AgentKey {
  hash: string;
}

/** A sign-in waiting for the owner, as the dashboard shows it. */
export interface PendingLogin {
  userCode: string;
  name: string;
  /** Where the agent reached this instance. */
  url: string;
  createdAt: string;
  expiresAt: string;
}

interface Device extends PendingLogin {
  deviceHash: string;
  interval: number;
  lastPoll: number;
  state: 'pending' | 'approved' | 'denied';
  key?: string;
  keyId?: string;
}

export type TokenAnswer =
  | { ok: true; key: string; id: string; name: string }
  | { ok: false; error: 'authorization_pending' | 'slow_down' | 'access_denied' | 'expired_token' | 'invalid_grant'; interval?: number };

const CODE_MINUTES = 10;
const INTERVAL = 5;
const MAX_PENDING = 20;
/** No 0/O, 1/I/L: read aloud and typed by people. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** How an assistant names itself: in the command line tool's user agent, or its own when it calls the API or MCP directly. */
const TOOL = /claude|codex|gemini|cursor|copilot|opencode/i;
const TOOL_MS = 86_400_000;
/** How often a key's last use is written down. */
const TOUCH_MS = 60_000;

/** The instance's connect code, and when it was made. */
export interface ConnectCode {
  code: string;
  createdAt: string;
}

/** What a feature that has to do with agents may know of them. */
export interface AgentRoster {
  list(): { id: string; name: string }[];
  /** The agent a key belongs to, while the key works. */
  idOf(key: string): string | undefined;
  /** Tells `fn` when an agent signs out or is revoked, and waits for it. The returned function ends that. */
  onGone(fn: (id: string) => unknown): () => void;
}

export class AgentKeys {
  private readonly watching = new Set<(id: string) => unknown>();
  readonly roster: AgentRoster = {
    list: () => this.list().map(({ id, name }) => ({ id, name })),
    idOf: (key) => this.check(key)?.id,
    onGone: (fn) => {
      this.watching.add(fn);
      return () => void this.watching.delete(fn);
    },
  };
  private readonly file: string;
  private readonly connectFile: string;
  private connect?: ConnectCode;
  private making?: Promise<ConnectCode>;
  private keys: StoredKey[] = [];
  private devices: Device[] = [];
  private saving = Promise.resolve();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'agent-keys.json');
    this.connectFile = path.join(stateDir, 'agent-connect.json');
  }

  async init(): Promise<void> {
    try {
      this.keys = (JSON.parse(await readFile(this.file, 'utf8')) as { keys: StoredKey[] }).keys ?? [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    try {
      const c = JSON.parse(await readFile(this.connectFile, 'utf8')) as ConnectCode;
      if (typeof c.code === 'string' && c.code.startsWith('tubc_')) this.connect = c;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  // --- the connect code -----------------------------------------------------

  /** The connect code, made the first time it is asked for. */
  async connectCode(): Promise<ConnectCode> {
    if (this.connect) return this.connect;
    // Two first asks at once make one code.
    this.making ??= this.newConnectCode().finally(() => (this.making = undefined));
    return this.making;
  }

  /** A new connect code; the old one stops working. Keys already given keep working. */
  async newConnectCode(): Promise<ConnectCode> {
    const c: ConnectCode = { code: `tubc_${randomBytes(24).toString('base64url')}`, createdAt: new Date().toISOString() };
    const tmp = `${this.connectFile}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.connectFile);
    this.connect = c;
    return c;
  }

  /** An agent signing in with the connect code: its own key at once, or undefined for a wrong code. */
  async signIn(code: string, name: string, grant?: Grant): Promise<{ key: string; id: string; name: string } | undefined> {
    if (!this.connect || !equal(sha256(code), sha256(this.connect.code))) return undefined;
    const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || 'agent';
    const { key, id } = await this.mint(clean, grant);
    return { key, id, name: clean };
  }

  private save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ keys: this.keys }, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, this.file);
    });
    return this.saving;
  }

  list(): AgentKey[] {
    return this.keys.map(({ hash: _h, ...k }) => k).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** The agent a key belongs to, or undefined. Notes when it was used, and by which assistant. */
  check(token: string, userAgent = ''): AgentKey | undefined {
    if (!token.startsWith('tubs_')) return undefined;
    const h = sha256(token);
    const k = this.keys.find((x) => equal(Buffer.from(x.hash, 'hex'), h));
    if (!k) return undefined;
    const now = Date.now();
    if (k.expiresAt && Date.parse(k.expiresAt) <= now) return undefined;
    if (!k.lastUsedAt || now - Date.parse(k.lastUsedAt) > TOUCH_MS) {
      k.lastUsedAt = new Date(now).toISOString();
      void this.save().catch(() => undefined);
    }
    const tool = TOOL.exec(userAgent)?.[0].toLowerCase();
    if (tool && !(now - Date.parse(k.tools?.[tool] ?? '') < TOOL_MS)) {
      k.tools = { ...k.tools, [tool]: new Date(now).toISOString() };
      void this.save().catch(() => undefined);
    }
    const { hash: _h, ...pub } = k;
    return pub;
  }

  async revoke(id: string): Promise<AgentKey> {
    const k = this.keys.find((x) => x.id === id);
    if (!k) throw new TubError(404, `no agent key ${id}`);
    this.keys = this.keys.filter((x) => x !== k);
    await this.save();
    for (const tell of this.watching) await tell(id);
    const { hash: _h, ...pub } = k;
    return pub;
  }

  /** Changes what an agent may do while agents are scoped; answers any request it had waiting. */
  async setGrant(id: string, grant: Grant): Promise<AgentKey> {
    const k = this.keys.find((x) => x.id === id);
    if (!k) throw new TubError(404, `no agent key ${id}`);
    k.grant = grant;
    delete k.asked;
    await this.save();
    const { hash: _h, ...pub } = k;
    return pub;
  }

  /** Sets when a key stops working, in days from now; null: never. */
  async setExpiry(id: string, days: number | null): Promise<AgentKey> {
    const k = this.keys.find((x) => x.id === id);
    if (!k) throw new TubError(404, `no agent key ${id}`);
    if (days === null) delete k.expiresAt;
    else k.expiresAt = expiryIn(days);
    await this.save();
    const { hash: _h, ...pub } = k;
    return pub;
  }

  /** An agent asking for more; a newer request replaces an older one. */
  async ask(id: string, req: Omit<GrantRequest, 'at'>): Promise<GrantRequest> {
    const k = this.keys.find((x) => x.id === id);
    if (!k) throw new TubError(404, `no agent key ${id}`);
    k.asked = { ...req, at: new Date().toISOString() };
    await this.save();
    return k.asked;
  }

  /** The owner (or an agent allowed to) answers a request: approve adds what was asked to the grant. */
  async answer(id: string, approve: boolean, base: Grant): Promise<AgentKey> {
    const k = this.keys.find((x) => x.id === id);
    if (!k?.asked) throw new TubError(404, `agent ${id} has no request waiting`);
    if (approve) {
      const was = k.grant ?? base;
      k.grant = { groups: [...new Set([...was.groups, ...k.asked.groups])], secrets: was.secrets || k.asked.secrets };
    }
    delete k.asked;
    await this.save();
    const { hash: _h, ...pub } = k;
    return pub;
  }

  private async mint(name: string, grant?: Grant, expiresAt?: string): Promise<{ key: string; id: string }> {
    const key = `tubs_${randomBytes(32).toString('base64url')}`;
    const id = randomBytes(4).toString('hex');
    this.keys.push({ id, name, prefix: key.slice(0, 10), createdAt: new Date().toISOString(), hash: sha256(key).toString('hex'), ...(grant ? { grant } : {}), ...(expiresAt ? { expiresAt } : {}) });
    await this.save();
    return { key, id };
  }

  // --- the device flow ------------------------------------------------------

  private sweep(now = Date.now()): void {
    // Approved ones whose key was never collected go too; the key with them.
    this.devices = this.devices.filter((d) => Date.parse(d.expiresAt) > now);
  }

  /** A new sign-in. `url` is where the agent reached this instance; the approval link is built on it. */
  start(name: string, url: string): { deviceCode: string; userCode: string; expiresIn: number; interval: number } {
    this.sweep();
    if (this.devices.filter((d) => d.state === 'pending').length >= MAX_PENDING) throw new TubError(429, 'too many sign-ins are waiting; try again in a few minutes');
    const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || 'agent';
    const deviceCode = randomBytes(32).toString('base64url');
    let userCode: string;
    do userCode = code();
    while (this.devices.some((d) => d.userCode === userCode));
    const now = Date.now();
    this.devices.push({
      deviceHash: sha256(deviceCode).toString('hex'),
      userCode,
      name: clean,
      url,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + CODE_MINUTES * 60_000).toISOString(),
      interval: INTERVAL,
      lastPoll: 0,
      state: 'pending',
    });
    return { deviceCode, userCode, expiresIn: CODE_MINUTES * 60, interval: INTERVAL };
  }

  /** The agent polling with its device code. */
  async token(deviceCode: string, now = Date.now()): Promise<TokenAnswer> {
    const h = sha256(deviceCode).toString('hex');
    const d = this.devices.find((x) => x.deviceHash === h);
    if (!d) return { ok: false, error: 'invalid_grant' };
    if (Date.parse(d.expiresAt) <= now) {
      this.devices = this.devices.filter((x) => x !== d);
      return { ok: false, error: 'expired_token' };
    }
    if (d.state === 'denied') {
      this.devices = this.devices.filter((x) => x !== d);
      return { ok: false, error: 'access_denied' };
    }
    if (d.state === 'approved' && d.key) {
      this.devices = this.devices.filter((x) => x !== d);
      return { ok: true, key: d.key, id: d.keyId!, name: d.name };
    }
    if (now - d.lastPoll < (d.interval - 1) * 1000) {
      d.interval += 5;
      d.lastPoll = now;
      return { ok: false, error: 'slow_down', interval: d.interval };
    }
    d.lastPoll = now;
    return { ok: false, error: 'authorization_pending' };
  }

  pending(): PendingLogin[] {
    this.sweep();
    return this.devices.filter((d) => d.state === 'pending').map(({ userCode, name, url, createdAt, expiresAt }) => ({ userCode, name, url, createdAt, expiresAt }));
  }

  private find(userCode: string): Device {
    this.sweep();
    const want = normalCode(userCode);
    const d = this.devices.find((x) => x.userCode === want && x.state === 'pending');
    if (!d) throw new TubError(404, `no sign-in is waiting with code ${userCode}; it may have expired (codes last ${CODE_MINUTES} minutes)`);
    return d;
  }

  /** The owner approves: the agent's next poll collects its key. `name` renames the agent. */
  async approve(userCode: string, name?: string, grant?: Grant, expiresInDays?: number): Promise<AgentKey> {
    const d = this.find(userCode);
    if (name?.trim()) d.name = name.trim().slice(0, 80);
    const { key, id } = await this.mint(d.name, grant, expiresInDays === undefined ? undefined : expiryIn(expiresInDays));
    d.state = 'approved';
    d.key = key;
    d.keyId = id;
    return this.list().find((k) => k.id === id)!;
  }

  deny(userCode: string): void {
    this.find(userCode).state = 'denied';
  }
}

/** XXXX-XXXX from the code alphabet. */
function code(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** What someone typed, as stored: upper case, with the dash. */
export function normalCode(s: string): string {
  const c = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

function sha256(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

function equal(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A key's expiry, days from now (1 to 365). */
function expiryIn(days: number): string {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new TubError(400, 'days is 1 to 365 (or leave it out for never)');
  return new Date(Date.now() + days * 86_400_000).toISOString();
}
