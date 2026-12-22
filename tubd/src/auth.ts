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
// Traditional Compose installs let the first local visitor create the owner.
// The one-command installer adds a private bootstrap proof before tubd starts.
// Both paths publish the first owner with a single exclusive filesystem link.
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { Bootstrap } from './bootstrap.ts';
import { link, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
  avatar?: string | null;
}

interface OwnerFile {
  username: string;
  /** scrypt$N$r$p$salt$hash, salt and hash base64url. Absent for an owner who only signs in with shebang. */
  password?: string;
  /** Only a native Desktop profile on its own isolated container. */
  desktopHash?: string;
  /** The account Fleet is linked to. It signs in only through remote control (src/desktop-link.ts). */
  fleetSubject?: string;
  /** The shebang account that may sign in as the owner. */
  sherlock?: ShebangIdentity;
  createdAt: string;
}

/** How the owner can sign in. Safe to show anyone: it says nothing secret. */
export interface SignInMethods {
  password: boolean;
  sherlock: boolean;
  desktop?: true;
}

// Older sessions and new password sign-ins store just the expiry.
// `link` marks one that Tubs Desktop got through remote control.
type Sessions = Record<string, number | { expires: number; sub?: string; until?: number; link?: true }>;

export const SESSION_DAYS = 30;
const DESKTOP_SESSION_DAYS = 90;
const DAY = 86_400_000;
// Desktop asks again through Connect after a week, however often it is used.
const LINK = { hours: 24, days: 7, most: 32 };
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
  private owner?: OwnerFile;
  private sessions: Sessions = {};
  private savingSessions = Promise.resolve();
  private readonly failures = new Map<string, number[]>();
  private recovery?: { hash: Buffer; expires: number; tries: number };
  private recoveryAsked = 0;

  readonly bootstrap: Bootstrap;
  constructor(stateDir: string) {
    this.bootstrap = new Bootstrap(stateDir);
    this.dir = stateDir;
  }

  private file(name: string): string {
    return path.join(this.dir, name);
  }

  async init(): Promise<AuthInit> {
    await this.bootstrap.init();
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
    return { password: !!this.owner?.password, sherlock: !!this.owner?.sherlock, ...(this.owner?.desktopHash ? { desktop: true } : {}) };
  }

  /** The linked shebang account's email, for the owner's own settings page. */
  get shebangEmail(): string | undefined {
    return this.owner?.sherlock ? (this.owner.sherlock.email ?? this.owner.sherlock.sub) : undefined;
  }

  get shebangAvatar(): string | undefined {
    return this.owner?.sherlock?.avatar ?? undefined;
  }

  /** A linked account alone does not mean this browser used it to sign in. */
  signedInWithShebang(token: string): boolean {
    const session = this.sessions[hashHex(token)];
    if (!session || !this.shebangSub) return false;
    return typeof session === 'number' ? !this.owner?.password && !this.owner?.desktopHash : session.sub === this.shebangSub;
  }

  /** The linked shebang account's sherlock id, which a phone's sherlock token must name. */
  get shebangSub(): string | undefined {
    return this.owner?.sherlock?.sub;
  }

  get fleetSubject(): string | undefined {
    return this.shebangSub ?? this.owner?.fleetSubject;
  }

  async bindFleet(subject?: string): Promise<void> {
    if (!this.owner || (subject && this.fleetSubject && this.fleetSubject !== subject))
      throw new AuthError(403, 'Use the Shebang account linked to this machine.');
    // Fleet is a separate, explicit grant. Remember it even when the
    // current dashboard login happens to use the same account.
    if (subject !== this.owner.fleetSubject) await this.saveOwner({ ...this.owner, fleetSubject: subject });
  }

  // Publish a complete owner file without ever replacing another claim.
  // All three paths can overlap while scrypt or a disk write is pending.
  private async claim(owner: OwnerFile): Promise<void> {
    const tmp = this.file('claim-' + randomBytes(16).toString('hex'));
    try {
      await writeFile(tmp, JSON.stringify(owner, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await link(tmp, this.file('owner.json'));
      this.owner = owner;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new AuthError(409, 'this instance already has an owner');
      throw err;
    } finally {
      await rm(tmp, { force: true });
    }
  }

  // Called by the private, networkless Desktop initializer only. A profile
  // cannot enable this sign-in on an existing or headless installation.
  async createDesktopOwner(proof: string): Promise<void> {
    if (this.owner || this.bootstrap.protected || !/^[\w-]{43}$/.test(proof))
      throw new AuthError(409, 'Check this Desktop profile.');
    await this.claim({ username: 'owner', desktopHash: hashHex(proof), createdAt: new Date().toISOString() });
  }

  isDesktopOwner(proof: string): boolean {
    return !!this.owner?.desktopHash && /^[\w-]{43}$/.test(proof) &&
      equalHashes(sha256(proof), Buffer.from(this.owner.desktopHash, 'hex'));
  }

  // This proof is never accepted by the HTTP API, the CLI or Connect.
  async desktopSession(proof: string): Promise<string> {
    if (!this.isDesktopOwner(proof)) throw new AuthError(403, 'Use this computer’s Desktop profile.');
    return this.newSession();
  }

  async createPasswordOwner(username: string, password: string): Promise<void> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    if (!USERNAME.test(username)) throw new AuthError(400, 'user names are 1-64 letters, digits, and . _ @ -');
    checkPassword(password);
    await this.claim({ username, password: await hashPassword(password), createdAt: new Date().toISOString() });
  }

  async setup(username: string, password: string): Promise<string> {
    await this.createPasswordOwner(username, password);
    return this.newSession();
  }

  /** Creates the owner from a shebang account, and signs them in. */
  async setupShebang(who: ShebangIdentity): Promise<string> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    const username = who.email && USERNAME.test(who.email) ? who.email : 'owner';
    await this.claim({ username, sherlock: { sub: who.sub, email: who.email, avatar: who.avatar }, createdAt: new Date().toISOString() });
    return this.newSession(who.sub);
  }

  /** Signs in the owner's linked shebang account; any other account is refused. */
  async loginShebang(client: string, who: ShebangIdentity): Promise<string> {
    await this.checkShebangOwner(client, who);
    return this.newSession(who.sub);
  }

  /** Throws unless this is the owner's linked shebang account (counted like a failed sign-in). No session: the mobile API uses it. */
  async checkShebangOwner(client: string, who: ShebangIdentity): Promise<void> {
    this.limit(client);
    if (!this.owner?.sherlock || this.owner.sherlock.sub !== who.sub) {
      this.fail(client);
      // Apple's Hide My Email makes a new shebang account that matches nobody: say how to join it to the real one.
      const relay = who.email?.toLowerCase().endsWith('@privaterelay.appleid.com')
        ? '. Apple hid your email, so shebang made a new account for it. Sign in another way, then connect Apple under Sign-in methods on auth.shebang.pro/account'
        : '';
      throw new AuthError(403, `${who.email ?? 'that shebang account'} is not this instance's owner${relay}`);
    }
    const linked = this.owner.sherlock;
    const email = who.email ?? linked.email;
    const avatar = who.avatar === undefined ? linked.avatar : who.avatar;
    if (email !== linked.email || avatar !== linked.avatar) await this.saveOwner({ ...this.owner, sherlock: { sub: who.sub, email, avatar } });
    this.failures.delete(client);
  }

  /** Lets this shebang account sign in as the owner (replacing any linked before). */
  async linkShebang(who: ShebangIdentity): Promise<void> {
    if (!this.owner) throw new AuthError(409, 'no owner yet');
    if (this.owner.fleetSubject && this.owner.fleetSubject !== who.sub)
      throw new AuthError(409, 'Disconnect this machine from Fleet before switching accounts.');
    await this.saveOwner({ ...this.owner, sherlock: { sub: who.sub, email: who.email, avatar: who.avatar } });
  }

  /** Stops the shebang account signing in. Needs a password to fall back on. */
  async unlinkShebang(): Promise<void> {
    if (!this.owner?.sherlock) throw new AuthError(409, 'no shebang account is linked');
    if (!this.owner.password && !this.owner.desktopHash) throw new AuthError(409, 'set a password first, or you could not sign in at all');
    const { sherlock: _, ...rest } = this.owner;
    await this.saveOwner(rest);
  }

  private async saveOwner(owner: OwnerFile): Promise<void> {
    await writeAtomic(this.file('owner.json'), JSON.stringify(owner, null, 2) + '\n');
    this.owner = owner;
  }

  /** Returns a new session token, or throws 401 / 429. */
  async login(client: string, username: string, password: string): Promise<string> {
    await this.verifyOwner(client, username, password);
    return this.newSession();
  }

  /** Throws 401 / 429 unless these are the owner's user name and password. No session: the mobile API uses it. */
  async verifyOwner(client: string, username: string, password: string): Promise<void> {
    this.limit(client);
    const owner = this.owner;
    // Hash even when there is no owner or the name is wrong, so timing says nothing.
    const ok = await verifyPassword(password, owner?.password ?? DUMMY_HASH);
    if (!owner?.password || !ok || username !== owner.username) {
      this.fail(client);
      throw new AuthError(401, 'wrong user name or password');
    }
    this.failures.delete(client);
  }

  /**
   * Changes the password (or sets the first one, for an owner who signed up
   * with shebang) and signs out every other session.
   */
  async changePassword(current: string, next: string, keepSession: string, localUsername?: string): Promise<void> {
    if (!this.owner) throw new AuthError(409, 'no owner yet');
    const owner = this.owner;
    if (owner.desktopHash && !localUsername) throw new AuthError(400, 'choose a username for password sign-in');
    if (localUsername !== undefined) {
      if (owner.password || (!owner.sherlock && !owner.desktopHash)) throw new AuthError(409, 'this owner already has local sign-in');
      if (!USERNAME.test(localUsername)) throw new AuthError(400, 'user names are 1-64 letters, digits, and . _ @ -');
    }
    if (owner.password && !(await verifyPassword(current, owner.password))) throw new AuthError(403, 'current password is wrong');
    checkPassword(next);
    const password = await hashPassword(next);
    if (owner !== this.owner) throw new AuthError(409, 'sign-in changed, please reload');
    // Converting a Shebang-only owner replaces the login in one atomic write.
    await this.saveOwner(localUsername === undefined ? { ...owner, password }
      : { username: localUsername, password, createdAt: owner.createdAt, fleetSubject: owner.fleetSubject });
    const keep = hashHex(keepSession);
    this.sessions = this.sessions[keep] ? { [keep]: this.sessions[keep] } : {};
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
    this.recovery = undefined;
    this.failures.delete(client);
    await this.saveOwner({ username, password: await hashPassword(password), createdAt: this.owner.createdAt });
    this.sessions = {};
    return this.newSession();
  }

  // --- sessions ------------------------------------------------------------

  checkSession(token: string): boolean {
    return this.valid(this.sessions[hashHex(token)]);
  }
  private valid(entry: Sessions[string] | undefined): boolean {
    if (entry === undefined) return false;
    if (typeof entry === 'number') return entry > Date.now();
    return entry.expires > Date.now() && (!entry.link || this.remoteControl() && !!entry.sub && entry.sub === this.fleetSubject);
  }

  // --- Tubs Desktop through remote control ----------------------------------

  /** Whether remote control is on and working here. Off until something says so, so a saved session never outlives it. */
  remoteControl: () => boolean = () => false;

  /** For the linked account only. The caller has checked who is asking (src/desktop-link.ts). */
  async openLinkSession(sub: string): Promise<{ token: string; seconds: number }> {
    if (!this.owner || !this.remoteControl() || !sub || this.fleetSubject !== sub) throw new AuthError(403, 'Use the Shebang account linked to this machine.');
    const links = this.linkSessions().sort((a, b) => a[1].expires - b[1].expires);
    for (const [id] of links.slice(0, Math.max(0, links.length + 1 - LINK.most))) delete this.sessions[id];
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.sessions[hashHex(token)] = { expires: now + LINK.hours * 3_600_000, until: now + LINK.days * DAY, sub, link: true };
    await this.saveSessions();
    return { token, seconds: LINK.hours * 3600 };
  }
  /** Seconds left after adding time, or nothing when it has to be opened again. */
  async extendLinkSession(token: string): Promise<number | undefined> {
    const entry = this.sessions[hashHex(token)];
    if (typeof entry !== 'object' || !entry.link || !this.valid(entry)) return;
    const expires = Math.min(Date.now() + LINK.hours * 3_600_000, entry.until ?? 0);
    // Written at most once an hour.
    if (expires - entry.expires > 3_600_000) {
      entry.expires = expires;
      await this.saveSessions();
    }
    const left = Math.floor((entry.expires - Date.now()) / 1000);
    return left > 60 ? left : undefined;
  }
  private linkSessions() {
    return Object.entries(this.sessions).filter((e): e is [string, Exclude<Sessions[string], number>] => typeof e[1] === 'object' && !!e[1].link);
  }
  /** Whether a link may stay: for one session, one account, or anyone at all. */
  linkActive(sub?: string, session?: string): boolean {
    if (session) return this.valid(this.sessions[session]);
    if (sub) return this.remoteControl() && this.fleetSubject === sub;
    return this.linkSessions().some(([, entry]) => this.valid(entry));
  }
  /** The key a Desktop and this machine share, from the name Desktop gives for it. */
  linkKey(identity: string): { key: Buffer; sub: string; session: string } | undefined {
    if (!/^[a-f0-9]{64}$/.test(identity)) return;
    const given = Buffer.from(identity, 'hex');
    for (const [id, entry] of this.linkSessions())
      if (this.valid(entry) && timingSafeEqual(linkSecret(id, 'name'), given)) return { key: linkSecret(id, 'key'), sub: entry.sub!, session: id };
  }
  async endLinkSessions(): Promise<void> {
    const links = this.linkSessions();
    for (const [id] of links) delete this.sessions[id];
    if (links.length) await this.saveSessions();
  }

  /** An active Desktop can keep its existing owner session for up to 90
   * days from login. Idle, revoked and expired cookies cannot be revived. */
  async renewSession(token: string): Promise<number | undefined> {
    const id = hashHex(token);
    const entry = this.sessions[id];
    const now = Date.now();
    if (!entry) return;
    const expires = typeof entry === 'number' ? entry : entry.expires;
    if (expires <= now) return;
    if (typeof entry === 'object' && entry.link) return this.extendLinkSession(token);
    const until = (typeof entry === 'object' && entry.until) || expires + (DESKTOP_SESSION_DAYS - SESSION_DAYS) * DAY;
    const next = Math.min(now + SESSION_DAYS * DAY, until);
    // Checkpoint at most once a day, keeping the original sign-in method.
    if (next - expires >= DAY) {
      const sub = this.signedInWithShebang(token) ? this.shebangSub : undefined;
      this.sessions[id] = { expires: next, until, ...(sub ? { sub } : {}) };
      await this.saveSessions();
    }
    const current = this.sessions[id];
    if (!current) return;
    const remaining = Math.floor(((typeof current === 'number' ? current : current.expires) - Date.now()) / 1000);
    return remaining > 0 ? remaining : undefined;
  }

  async logout(token: string): Promise<void> {
    delete this.sessions[hashHex(token)];
    await this.saveSessions();
  }

  private async newSession(sub?: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const expires = Date.now() + SESSION_DAYS * DAY;
    this.sessions[hashHex(token)] = sub ? { expires, sub } : expires;
    await this.saveSessions();
    return token;
  }

  private async saveSessions(): Promise<void> {
    const now = Date.now();
    for (const [k, exp] of Object.entries(this.sessions)) if ((typeof exp === 'number' ? exp : exp.expires) <= now) delete this.sessions[k];
    // A simultaneous sign-out must always be the last write for its session.
    const save = () => writeAtomic(this.file('sessions.json'), JSON.stringify(this.sessions) + '\n');
    this.savingSessions = this.savingSessions.then(save, save);
    await this.savingSessions;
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

/** Both ends derive this from the session. `id` is the stored hash of its token. */
function linkSecret(id: string, use: 'name' | 'key'): Buffer {
  return createHmac('sha256', id).update('tubs-desktop-link/' + use).digest();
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
