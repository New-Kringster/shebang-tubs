// Who may use an instance: agents with the API key, and the owner signed in
// to the dashboard. Everything lives in .tubd beside the instance state:
//
//   api-key        the instance API key (agents)
//   owner.json     the owner: a user name with a scrypt password hash, a
//                  linked shebang account (sherlock), or both
//   sessions.json  dashboard sessions, stored as sha256 of the cookie value
//   recovery.json  a recovery code from the recover command (its hash), until
//                  tubd picks it up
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
  id: string;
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

type Sessions = Record<string, { owner: string; expires: number }>; // sha256(token) hex -> expiry, ms since epoch

export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 10;
const USERNAME = /^[A-Za-z0-9._@-]{1,64}$/;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const LOGIN_LIMIT = { failures: 10, windowMs: 15 * 60 * 1000 };
/** Forgot password: a one-time code printed to tubd's console, so only someone with the machine can use it. */
export const RECOVERY = { ttlMs: 15 * 60 * 1000, tries: 5, everyMs: 30 * 1000 };
const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTVWXYZ'; // no 0/O, 1/I/L, U
const RECOVERY_FILE = 'recovery.json';

/** A fresh recovery code: the words to show (XXXX-XXXX) and the hash to keep. */
function newRecoveryCode(): { code: string; hash: Buffer } {
  const raw = [...randomBytes(8)].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, hash: sha256(raw) };
}

/**
 * The recover command (src/recover.ts): a code made by someone with a shell
 * on the machine, beside the running tubd. Only its hash is left in .tubd;
 * tubd picks it up when a code is entered on the sign-in page, and it voids
 * any code asked for before it, as asking again on the page does.
 */
export async function writeRecoveryCode(stateDir: string): Promise<{ code: string; expiresAt: string }> {
  if (!(await readText(path.join(stateDir, 'owner.json')))) throw new AuthError(409, 'this instance has no owner yet: open the dashboard to create one');
  const { code, hash } = newRecoveryCode();
  const issued = Date.now();
  const expires = issued + RECOVERY.ttlMs;
  await writeAtomic(path.join(stateDir, RECOVERY_FILE), JSON.stringify({ hash: hash.toString('hex'), issued, expires }) + '\n');
  return { code, expiresAt: new Date(expires).toISOString() };
}

export interface AuthInit {
  /** Set when this start created the API key. */
  createdKey?: string;
}

export class Auth {
  private readonly dir: string;
  private key = '';
  private keyHash: Buffer = Buffer.alloc(0);
  private owners: OwnerFile[] = [];
  private get owner() { return this.owners[0]; }
  private writing = false;
  private saving = Promise.resolve();
  private readonly watchers = new Set<() => void>();

  watchSession(token: string, close: () => void) {
    const check = () => { if (!this.checkSession(token)) close(); };
    this.watchers.add(check);
    check();
    return () => this.watchers.delete(check);
  }
  private sessions: Sessions = {};
  private readonly failures = new Map<string, number[]>();
  private recovery?: { hash: Buffer; expires: number; tries: number };
  private recoveryAsked = 0;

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
    if (owner) {
      const { others = [], ...first } = JSON.parse(owner) as OwnerFile & { others?: OwnerFile[] };
      this.owners = [{ ...first, id: first.id ?? 'legacy' }, ...others];
    }
    const sessions = await readText(this.file('sessions.json'));
    for (const [key, value] of Object.entries(JSON.parse(sessions ?? '{}') as Record<string, number | Sessions[string]>)) {
      this.sessions[key] = typeof value === 'number' ? { owner: 'legacy', expires: value } : value;
    }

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
    return { password: this.owners.some(o => !!o.password), sherlock: this.owners.some(o => !!o.sherlock) };
  }

  /** The linked shebang account's email, for the owner's own settings page. */
  get shebangEmail(): string | undefined {
    return this.owner?.sherlock ? (this.owner.sherlock.email ?? this.owner.sherlock.sub) : undefined;
  }

  /** The linked shebang account's sherlock id, which a phone's sherlock token must name. */
  get shebangSub(): string | undefined {
    return this.owners.find(o => o.sherlock)?.sherlock?.sub;
  }

  /** Creates the owner with a user name and password, and signs them in. */
  async setup(username: string, password: string): Promise<string> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    if (!USERNAME.test(username)) throw new AuthError(400, 'user names are 1-64 letters, digits, and . _ @ -');
    checkPassword(password);
    const hash = await hashPassword(password);
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    await this.saveOwners([{ id: 'legacy', username, password: hash, createdAt: new Date().toISOString() }]);
    return this.newSession();
  }

  /** Creates the owner from a shebang account, and signs them in. */
  async setupShebang(who: ShebangIdentity): Promise<string> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    const username = who.email && USERNAME.test(who.email) ? who.email : 'owner';
    await this.saveOwners([{ id: 'legacy', username, sherlock: { sub: who.sub, email: who.email }, createdAt: new Date().toISOString() }]);
    return this.newSession();
  }

  /** Signs in the owner's linked shebang account; any other account is refused. */
  async loginShebang(client: string, who: ShebangIdentity): Promise<string> {
    return this.newSession(await this.checkShebangOwner(client, who));
  }

  /** Throws unless this is the owner's linked shebang account (counted like a failed sign-in). No session: the mobile API uses it. */
  async checkShebangOwner(client: string, who: ShebangIdentity): Promise<string> {
    this.limit(client);
    const owner = this.owners.find(o => o.sherlock?.sub === who.sub);
    if (!owner?.sherlock) {
      this.fail(client);
      // Apple's Hide My Email makes a new shebang account that matches nobody: say how to join it to the real one.
      const relay = who.email?.toLowerCase().endsWith('@privaterelay.appleid.com')
        ? '. Apple hid your email, so shebang made a new account for it. Sign in another way, then connect Apple under Sign-in methods on auth.shebang.pro/account'
        : '';
      throw new AuthError(403, `${who.email ?? 'that shebang account'} is not this instance's owner${relay}`);
    }
    if (who.email && who.email !== owner.sherlock.email) await this.replace(owner, { ...owner, sherlock: who });
    this.failures.delete(client);
    return owner.id;
  }

  hasOwner(id: string) {
    return this.owners.some(o => o.id === id);
  }

  private current(session?: string) {
    const owner = session ? this.owners.find(o => o.id === this.sessions[hashHex(session)]?.owner) : this.owner;
    if (!owner || (session && !this.checkSession(session))) throw new AuthError(401, 'sign in again');
    if (!session && this.owners.length > 1) throw new AuthError(403, 'use a personal owner session');
    return owner;
  }

  profile(session?: string) {
    const o = this.current(session);
    return { username: o.username, methods: { password: !!o.password, sherlock: !!o.sherlock }, shebangEmail: o.sherlock?.email ?? o.sherlock?.sub };
  }

  listOwners() {
    return this.owners.map(({ username, createdAt }) => ({ username, createdAt }));
  }

  async addOwner(username: string, password: string, session?: string) {
    if (!USERNAME.test(username) || username === '.' || username === '..') throw new AuthError(400, 'invalid user name');
    checkPassword(password);
    const hash = await hashPassword(password);
    if (session) this.current(session);
    if (!this.owner || this.owners.some(o => o.username.toLowerCase() === username.toLowerCase())) throw new AuthError(409, 'owner unavailable or already exists');
    await this.saveOwners([...this.owners, { id: randomBytes(16).toString('hex'), username, password: hash, createdAt: new Date().toISOString() }]);
    return this.listOwners();
  }

  async removeOwner(username: string) {
    const owner = this.owners.find(o => o.username === username);
    if (!owner) throw new AuthError(404, 'unknown owner');
    if (this.owners.length === 1) throw new AuthError(409, 'cannot remove the last owner');
    await this.saveOwners(this.owners.filter(o => o !== owner));
    await this.revokeSessions(owner.id);
    return this.listOwners();
  }

  async linkShebang(who: ShebangIdentity, session?: string): Promise<void> {
    const owner = this.current(session);
    if (this.owners.some(o => o !== owner && o.sherlock?.sub === who.sub)) throw new AuthError(409, 'account already linked');
    await this.replace(owner, { ...owner, sherlock: who });
  }

  async unlinkShebang(session?: string): Promise<void> {
    const owner = this.current(session);
    if (!owner.sherlock) throw new AuthError(409, 'no shebang account is linked');
    if (!owner.password) throw new AuthError(409, 'set a password first, or you could not sign in at all');
    const { sherlock: _, ...rest } = owner;
    await this.replace(owner, rest);
  }

  private replace(owner: OwnerFile, next: OwnerFile) {
    if (!this.owners.includes(owner)) throw new AuthError(409, 'owner changed, try again');
    return this.saveOwners(this.owners.map(o => o === owner ? next : o));
  }

  private async saveOwners(owners: OwnerFile[]) {
    if (this.writing) throw new AuthError(409, 'another owner change is in progress');
    this.writing = true;
    try {
      const [first, ...others] = owners;
      await writeAtomic(this.file('owner.json'), JSON.stringify({ ...first, others }, null, 2) + '\n');
      this.owners = owners;
    } finally {
      this.writing = false;
    }
  }

  /** Returns a new session token, or throws 401 / 429. */
  async login(client: string, username: string, password: string): Promise<string> {
    return this.newSession(await this.verifyOwner(client, username, password));
  }

  /** Throws 401 / 429 unless these are the owner's user name and password. No session: the mobile API uses it. */
  async verifyOwner(client: string, username: string, password: string): Promise<string> {
    this.limit(client);
    const owner = this.owners.find(o => o.username === username);
    // Hash even when there is no owner or the name is wrong, so timing says nothing.
    const ok = await verifyPassword(password, owner?.password ?? DUMMY_HASH);
    if (!owner?.password || !ok || !this.owners.includes(owner)) {
      this.fail(client);
      throw new AuthError(401, 'wrong user name or password');
    }
    this.failures.delete(client);
    return owner.id;
  }

  /**
   * Changes the password (or sets the first one, for an owner who signed up
   * with shebang) and signs out every other session.
   */
  async changePassword(current: string, next: string, keepSession: string): Promise<void> {
    const owner = this.current(keepSession);
    if (owner.password && !(await verifyPassword(current, owner.password))) throw new AuthError(403, 'current password is wrong');
    checkPassword(next);
    await this.replace(owner, { ...owner, password: await hashPassword(next) });
    await this.revokeSessions(owner.id, hashHex(keepSession));
  }

  private async revokeSessions(id: string, keep?: string) {
    for (const [key, s] of Object.entries(this.sessions)) if (s.owner === id && key !== keep) delete this.sessions[key];
    await this.saveSessions();
  }

  // --- forgot password -----------------------------------------------------

  /**
   * A new one-time recovery code (any earlier one stops working), for the
   * caller to print to the console and nowhere else. Asking again within
   * RECOVERY.everyMs is refused, so the console cannot be flooded.
   */
  startRecovery(): { code: string; expiresAt: string } {
    if (!this.owner) throw new AuthError(409, 'this instance has no owner yet: create one instead');
    const now = Date.now();
    const wait = Math.ceil((this.recoveryAsked + RECOVERY.everyMs - now) / 1000);
    if (wait > 0) throw new AuthError(429, `a code was just printed; ask for another in ${wait}s`, wait);
    const { code, hash } = newRecoveryCode();
    this.recovery = { hash, expires: now + RECOVERY.ttlMs, tries: 0 };
    this.recoveryAsked = now;
    return { code, expiresAt: new Date(this.recovery.expires).toISOString() };
  }

  /** A code the recover command left, if it is newer than the one asked for here. The file is used up either way. */
  private async pickUpRecovery(): Promise<void> {
    const text = await readText(this.file(RECOVERY_FILE));
    if (text === undefined) return;
    await rm(this.file(RECOVERY_FILE), { force: true });
    let f: { hash?: unknown; issued?: unknown; expires?: unknown };
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof f.hash !== 'string' || typeof f.issued !== 'number' || typeof f.expires !== 'number') return;
    if (this.recovery && f.issued < this.recoveryAsked) return;
    this.recovery = { hash: Buffer.from(f.hash, 'hex'), expires: f.expires, tries: 0 };
    this.recoveryAsked = f.issued;
  }

  /**
   * Uses a recovery code: the owner becomes a local account with this user
   * name and password, the linked shebang account stops signing in (Shebang
   * services are bound separately and stay as they are), and every session
   * is signed out. Returns a session for the person recovering.
   */
  async finishRecovery(client: string, code: string, username: string, password: string): Promise<string> {
    this.limit(client);
    await this.pickUpRecovery();
    const r = this.recovery;
    if (!this.owner || !r || r.expires <= Date.now()) {
      this.recovery = undefined;
      throw new AuthError(410, 'that code has expired: ask for a new one');
    }
    const given = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!equalHashes(sha256(given), r.hash)) {
      this.fail(client);
      if (++r.tries >= RECOVERY.tries) this.recovery = undefined;
      throw new AuthError(403, this.recovery ? 'wrong code' : 'wrong code, too many times: ask for a new one');
    }
    // Checked after the code, so a wrong code says nothing else; a bad name or password keeps the code.
    if (!USERNAME.test(username)) throw new AuthError(400, 'user names are 1-64 letters, digits, and . _ @ -');
    checkPassword(password);
    const target = this.owners.length === 1 ? this.owner : this.owners.find(o => o.username === username);
    if (!target) throw new AuthError(400, 'enter an existing owner name to recover that account');
    this.recovery = undefined;
    this.failures.delete(client);
    await this.replace(target, { id: target.id, username, password: await hashPassword(password), createdAt: target.createdAt });
    this.sessions = {};
    return this.newSession(target.id);
  }

  // --- sessions ------------------------------------------------------------

  checkSession(token: string): boolean {
    const exp = this.sessions[hashHex(token)];
    return exp !== undefined && exp.expires > Date.now() && this.hasOwner(exp.owner);
  }

  async logout(token: string): Promise<void> {
    delete this.sessions[hashHex(token)];
    await this.saveSessions();
  }

  private async newSession(owner = this.owner!.id): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    this.sessions[hashHex(token)] = { owner, expires: Date.now() + SESSION_DAYS * 86_400_000 };
    await this.saveSessions();
    return token;
  }

  private async saveSessions(): Promise<void> {
    const now = Date.now();
    for (const [k, exp] of Object.entries(this.sessions)) if (exp.expires <= now || !this.hasOwner(exp.owner)) delete this.sessions[k];
    for (const check of this.watchers) check();
    const save = () => writeAtomic(this.file('sessions.json'), JSON.stringify(this.sessions) + '\n');
    this.saving = this.saving.then(save, save);
    await this.saving;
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
