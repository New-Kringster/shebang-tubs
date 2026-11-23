// Who may use an instance: agents with the API key, and the owner signed in
// to the dashboard. Everything lives in .tubd beside the instance state:
//
//   api-key        the instance API key (agents)
//   owner.json     the owner: a user name with a scrypt password hash, a
//                  linked shebang account (sherlock), or both
//   sessions.json  dashboard sessions, stored as sha256 of the cookie value
//
// The first visitor creates the owner (no setup code since 0.7.0): the
// dashboard listens on 127.0.0.1 unless told otherwise, and it only goes on
// the internet through the tunnel, which only an owner can turn on.
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class AuthError extends Error {
  readonly status: number;
  readonly retryAfter?: number;
  constructor(status: number, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** A shebang account, as sherlock's userinfo endpoint names it. */
export interface ShebangIdentity {
  sub: string;
  email?: string;
}

interface OwnerFile {
  username: string;
  /** scrypt$N$r$p$salt$hash, salt and hash base64url. Absent for an owner who only signs in with shebang. */
  password?: string;
  /** The shebang account that may sign in as the owner. */
  sherlock?: ShebangIdentity;
  createdAt: string;
}

/** How the owner can sign in. Safe to show anyone: it says nothing secret. */
export interface SignInMethods {
  password: boolean;
  sherlock: boolean;
}

type Sessions = Record<string, number>; // sha256(token) hex -> expiry, ms since epoch

export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 10;
const USERNAME = /^[A-Za-z0-9._@-]{1,64}$/;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const LOGIN_LIMIT = { failures: 10, windowMs: 15 * 60 * 1000 };

export interface AuthInit {
  /** Set when this start created the API key. */
  createdKey?: string;
}

export class Auth {
  private readonly dir: string;
  private key = '';
  private keyHash: Buffer = Buffer.alloc(0);
  private owner?: OwnerFile;
  private sessions: Sessions = {};
  private readonly failures = new Map<string, number[]>();

  constructor(stateDir: string) {
    this.dir = stateDir;
  }

  private file(name: string): string {
    return path.join(this.dir, name);
  }

  async init(): Promise<AuthInit> {
    const out: AuthInit = {};
    const key = await readText(this.file('api-key'));
    if (key) this.setKey(key);
    else out.createdKey = await this.rotateKey();

    const owner = await readText(this.file('owner.json'));
    this.owner = owner ? (JSON.parse(owner) as OwnerFile) : undefined;
    const sessions = await readText(this.file('sessions.json'));
    this.sessions = sessions ? (JSON.parse(sessions) as Sessions) : {};

    await rm(this.file('setup-code'), { force: true }); // left by 0.6.0 and earlier
    return out;
  }

  // --- API key -------------------------------------------------------------

  get apiKey(): string {
    return this.key;
  }

  checkKey(token: string): boolean {
    return equalHashes(sha256(token), this.keyHash);
  }

  /** Replaces the API key; the old one stops working at once. */
  async rotateKey(): Promise<string> {
    const key = `tubd_${randomBytes(32).toString('base64url')}`;
    await writeAtomic(this.file('api-key'), key + '\n');
    this.setKey(key);
    return key;
  }

  private setKey(key: string): void {
    this.key = key;
    this.keyHash = sha256(key);
  }

  // --- owner ---------------------------------------------------------------

  get needsSetup(): boolean {
    return !this.owner;
  }

  get username(): string | undefined {
    return this.owner?.username;
  }

  get methods(): SignInMethods {
    return { password: !!this.owner?.password, sherlock: !!this.owner?.sherlock };
  }

  /** The linked shebang account's email, for the owner's own settings page. */
  get shebangEmail(): string | undefined {
    return this.owner?.sherlock ? (this.owner.sherlock.email ?? this.owner.sherlock.sub) : undefined;
  }

  /** Creates the owner with a user name and password, and signs them in. */
  async setup(username: string, password: string): Promise<string> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    if (!USERNAME.test(username)) throw new AuthError(400, 'user names are 1-64 letters, digits, and . _ @ -');
    checkPassword(password);
    await this.saveOwner({ username, password: await hashPassword(password), createdAt: new Date().toISOString() });
    return this.newSession();
  }

  /** Creates the owner from a shebang account, and signs them in. */
  async setupShebang(who: ShebangIdentity): Promise<string> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    const username = who.email && USERNAME.test(who.email) ? who.email : 'owner';
    await this.saveOwner({ username, sherlock: { sub: who.sub, email: who.email }, createdAt: new Date().toISOString() });
    return this.newSession();
  }

  /** Signs in the owner's linked shebang account; any other account is refused. */
  async loginShebang(client: string, who: ShebangIdentity): Promise<string> {
    this.limit(client);
    if (!this.owner?.sherlock || this.owner.sherlock.sub !== who.sub) {
      this.fail(client);
      throw new AuthError(403, `${who.email ?? 'that shebang account'} is not this instance's owner`);
    }
    if (who.email && who.email !== this.owner.sherlock.email) await this.saveOwner({ ...this.owner, sherlock: { sub: who.sub, email: who.email } });
    this.failures.delete(client);
    return this.newSession();
  }

  /** Lets this shebang account sign in as the owner (replacing any linked before). */
  async linkShebang(who: ShebangIdentity): Promise<void> {
    if (!this.owner) throw new AuthError(409, 'no owner yet');
    await this.saveOwner({ ...this.owner, sherlock: { sub: who.sub, email: who.email } });
  }

  /** Stops the shebang account signing in. Needs a password to fall back on. */
  async unlinkShebang(): Promise<void> {
    if (!this.owner?.sherlock) throw new AuthError(409, 'no shebang account is linked');
    if (!this.owner.password) throw new AuthError(409, 'set a password first, or you could not sign in at all');
    const { sherlock: _, ...rest } = this.owner;
    await this.saveOwner(rest);
  }

  private async saveOwner(owner: OwnerFile): Promise<void> {
    await writeAtomic(this.file('owner.json'), JSON.stringify(owner, null, 2) + '\n');
    this.owner = owner;
  }

  /** Returns a new session token, or throws 401 / 429. */
  async login(client: string, username: string, password: string): Promise<string> {
    this.limit(client);
    const owner = this.owner;
    // Hash even when there is no owner or the name is wrong, so timing says nothing.
    const ok = await verifyPassword(password, owner?.password ?? DUMMY_HASH);
    if (!owner?.password || !ok || username !== owner.username) {
      this.fail(client);
      throw new AuthError(401, 'wrong user name or password');
    }
    this.failures.delete(client);
    return this.newSession();
  }

  /**
   * Changes the password (or sets the first one, for an owner who signed up
   * with shebang) and signs out every other session.
   */
  async changePassword(current: string, next: string, keepSession: string): Promise<void> {
    if (!this.owner) throw new AuthError(409, 'no owner yet');
    if (this.owner.password && !(await verifyPassword(current, this.owner.password))) throw new AuthError(403, 'current password is wrong');
    checkPassword(next);
    await this.saveOwner({ ...this.owner, password: await hashPassword(next) });
    const keep = hashHex(keepSession);
    this.sessions = this.sessions[keep] ? { [keep]: this.sessions[keep] } : {};
    await this.saveSessions();
  }

  // --- sessions ------------------------------------------------------------

  checkSession(token: string): boolean {
    const exp = this.sessions[hashHex(token)];
    return exp !== undefined && exp > Date.now();
  }

  async logout(token: string): Promise<void> {
    delete this.sessions[hashHex(token)];
    await this.saveSessions();
  }

  private async newSession(): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    this.sessions[hashHex(token)] = Date.now() + SESSION_DAYS * 86_400_000;
    await this.saveSessions();
    return token;
  }

  private async saveSessions(): Promise<void> {
    const now = Date.now();
    for (const [k, exp] of Object.entries(this.sessions)) if (exp <= now) delete this.sessions[k];
    await writeAtomic(this.file('sessions.json'), JSON.stringify(this.sessions) + '\n');
  }

  // --- failed attempts -----------------------------------------------------

  private recent(client: string): number[] {
    const since = Date.now() - LOGIN_LIMIT.windowMs;
    const list = (this.failures.get(client) ?? []).filter((t) => t > since);
    this.failures.set(client, list);
    return list;
  }

  private limit(client: string): void {
    const list = this.recent(client);
    if (list.length >= LOGIN_LIMIT.failures) {
      const wait = Math.ceil((list[0] + LOGIN_LIMIT.windowMs - Date.now()) / 1000);
      throw new AuthError(429, 'too many failed attempts; try again later', wait);
    }
  }

  private fail(client: string): void {
    this.recent(client).push(Date.now());
  }
}

// --- helpers ---------------------------------------------------------------

function checkPassword(pw: string): void {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) {
    throw new AuthError(400, `passwords need at least ${MIN_PASSWORD} characters`);
  }
  if (pw.length > 1024) throw new AuthError(400, 'password too long');
}

function scrypt(pw: string, salt: Buffer, len: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCb(pw, salt, len, opts, (err, key) => (err ? reject(err) : resolve(key))));
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, 32, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = await scrypt(String(pw), Buffer.from(salt, 'base64url'), want.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return timingSafeEqual(got, want);
}

// A real hash of a random password, so a login without an owner costs the same.
const DUMMY_HASH = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$' + Buffer.alloc(32).toString('base64url');

function sha256(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

function hashHex(s: string): string {
  return sha256(s).toString('hex');
}

function equalHashes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return (await readFile(file, 'utf8')).trim() || undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/** Writes a file readable only by its owner, replacing it in one step. */
async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, text, { mode: 0o600 });
  await rename(tmp, file);
}
