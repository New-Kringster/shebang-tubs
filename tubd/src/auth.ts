// Who may use an instance: agents with the API key, and the owner signed in
// to the dashboard. Everything lives in .tubd beside the instance state:
//
//   api-key        the instance API key (agents)
//   owner.json     the first owner: a user name with a scrypt password hash, a
//                  linked shebang account (sherlock), or both. `others` holds
//                  the other owners, who are equal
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
  name?: string;
  /** Apps get no email from newer account servers. */
  email?: string;
  avatar?: string | null;
}

/** Who an ID token or userinfo is about. The name is null when the account has none. */
export function identityFrom(claims: { sub: string; name?: unknown; email?: unknown }): ShebangIdentity {
  const text = (value: unknown) => (typeof value === 'string' && value.trim()) || undefined;
  return { sub: claims.sub, name: text(claims.name), email: text(claims.email) };
}

/** What to call a shebang account, or nothing when all it gave is its ID, which people never see. */
export function shebangLabel(who: ShebangIdentity): string | undefined {
  return who.name ?? who.email;
}

/** The saved account after a sign-in: what this one didn't say is kept. */
function updated(saved: ShebangIdentity, who: ShebangIdentity): ShebangIdentity {
  return { sub: who.sub, name: who.name ?? saved.name, email: who.email ?? saved.email, avatar: who.avatar === undefined ? saved.avatar : who.avatar };
}

interface OwnerFile {
  id: string;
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

// sha256(token) hex -> whose it is and when it ends, ms since epoch. `sub` is the shebang account that opened it.
// `link` marks one that Tubs Desktop got through remote control.
interface Session { owner: string; expires: number; sub?: string; until?: number; link?: true }
type Sessions = Record<string, Session>;
/** The first owner's id, also for files written before an instance could have several. */
const FIRST = 'legacy';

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
  private owners: OwnerFile[] = [];
  private get owner(): OwnerFile | undefined { return this.owners[0]; }
  private writing = false;
  private sessions: Sessions = {};
  private savingSessions = Promise.resolve();
  private readonly watchers = new Set<() => void>();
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
    if (owner) {
      const { others = [], ...first } = JSON.parse(owner) as OwnerFile & { others?: OwnerFile[] };
      this.owners = [{ ...first, id: first.id ?? FIRST }, ...others];
    }
    // Older files hold just the expiry, or a session without its owner. Both are from a single owner's time.
    const sessions = JSON.parse(await readText(this.file('sessions.json')) ?? '{}') as Record<string, number | Omit<Session, 'owner'> & { owner?: string }>;
    for (const [id, value] of Object.entries(sessions)) {
      this.sessions[id] = typeof value === 'number' ? { owner: FIRST, expires: value } : { ...value, owner: value.owner ?? FIRST };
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
    return { password: this.owners.some(o => !!o.password), sherlock: this.owners.some(o => !!o.sherlock),
      ...(this.owners.some(o => !!o.desktopHash) ? { desktop: true as const } : {}) };
  }

  /** The linked shebang account's email, if it gave one. Whether one is linked is in `methods`. */
  get shebangEmail(): string | undefined {
    return this.owner?.sherlock?.email;
  }

  get shebangAvatar(): string | undefined {
    return this.owner?.sherlock?.avatar ?? undefined;
  }

  /** The shebang account this browser signed in with. A linked account alone does not mean it used it. */
  sessionAccount(token: string): string | undefined {
    const session = this.sessions[hashHex(token)];
    const owner = session && this.owners.find(o => o.id === session.owner);
    if (!owner?.sherlock) return;
    const used = session.sub ? session.sub === owner.sherlock.sub : !owner.password && !owner.desktopHash;
    return used ? owner.sherlock.sub : undefined;
  }

  signedInWithShebang(token: string): boolean {
    return !!this.sessionAccount(token);
  }

  /** The linked shebang account's sherlock id, which a phone's sherlock token must name. */
  get shebangSub(): string | undefined {
    return this.owners.find(o => o.sherlock)?.sherlock?.sub;
  }

  /** The account Fleet is linked to. An approval stays with its account, whichever accounts other owners link. */
  get fleetSubject(): string | undefined {
    return this.owners.find(o => o.fleetSubject)?.fleetSubject ?? this.shebangSub;
  }

  /** The owner that account acts as through remote control. */
  private fleetOwner(sub: string): OwnerFile | undefined {
    return this.owners.find(o => o.fleetSubject === sub) ?? this.owners.find(o => o.sherlock?.sub === sub);
  }

  /** `session` is the owner who approved it. */
  async bindFleet(subject?: string, session?: string): Promise<void> {
    if (!this.owner || (subject && this.fleetSubject && this.fleetSubject !== subject))
      throw new AuthError(403, 'Use the Shebang account linked to this machine.');
    // Fleet is a separate, explicit grant. Remember it even when the
    // current dashboard login happens to use the same account.
    const bound = this.owners.find(o => o.fleetSubject);
    if (subject === bound?.fleetSubject) return;
    if (!subject) return void await this.replace(bound!, { ...bound!, fleetSubject: undefined });
    const owner = this.owners.find(o => o.sherlock?.sub === subject) ?? this.current(session);
    await this.replace(owner, { ...owner, fleetSubject: subject });
  }

  // Publish a complete owner file without ever replacing another claim.
  // All three paths can overlap while scrypt or a disk write is pending.
  private async claim(owner: OwnerFile): Promise<void> {
    const tmp = this.file('claim-' + randomBytes(16).toString('hex'));
    try {
      await writeFile(tmp, JSON.stringify(owner, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await link(tmp, this.file('owner.json'));
      this.owners = [owner];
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
    await this.claim({ id: FIRST, username: 'owner', desktopHash: hashHex(proof), createdAt: new Date().toISOString() });
  }

  private desktopOwner(proof: string): OwnerFile | undefined {
    if (!/^[\w-]{43}$/.test(proof)) return;
    return this.owners.find(o => !!o.desktopHash && equalHashes(sha256(proof), Buffer.from(o.desktopHash, 'hex')));
  }

  isDesktopOwner(proof: string): boolean {
    return !!this.desktopOwner(proof);
  }

  // This proof is never accepted by the HTTP API, the CLI or Connect.
  async desktopSession(proof: string): Promise<string> {
    const owner = this.desktopOwner(proof);
    if (!owner) throw new AuthError(403, 'Use this computer’s Desktop profile.');
    return this.newSession(owner.id);
  }

  async createPasswordOwner(username: string, password: string): Promise<void> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    if (!USERNAME.test(username)) throw new AuthError(400, 'user names are 1-64 letters, digits, and . _ @ -');
    checkPassword(password);
    await this.claim({ id: FIRST, username, password: await hashPassword(password), createdAt: new Date().toISOString() });
  }

  async setup(username: string, password: string): Promise<string> {
    await this.createPasswordOwner(username, password);
    return this.newSession(FIRST);
  }

  /** Creates the owner from a shebang account, and signs them in. */
  async setupShebang(who: ShebangIdentity): Promise<string> {
    if (this.owner) throw new AuthError(409, 'this instance already has an owner');
    const username = who.email && USERNAME.test(who.email) ? who.email : 'owner';
    await this.claim({ id: FIRST, username, sherlock: { sub: who.sub, name: who.name, email: who.email, avatar: who.avatar }, createdAt: new Date().toISOString() });
    return this.newSession(FIRST, who.sub);
  }

  /** Signs in the owner's linked shebang account; any other account is refused. */
  async loginShebang(client: string, who: ShebangIdentity): Promise<string> {
    return this.newSession(await this.checkShebangOwner(client, who), who.sub);
  }

  /** Throws unless this is the owner's linked shebang account (counted like a failed sign-in). No session: the mobile API uses it. */
  async checkShebangOwner(client: string, who: ShebangIdentity): Promise<string> {
    this.limit(client);
    const owner = this.owners.find(o => o.sherlock?.sub === who.sub);
    if (!owner?.sherlock) {
      this.fail(client);
      const label = shebangLabel(who);
      // Apple's Hide My Email makes a new shebang account that matches nobody: say how to join it to the real one.
      // Without an email there is no telling, so everyone gets the hint.
      const join = 'Sign in another way, then connect Apple under Sign-in methods at auth.shebang.pro/account.';
      const advice = !who.email ? `Sign in with the linked account. If you used Apple, it may have created a separate account. ${join}`
        : who.email.toLowerCase().endsWith('@privaterelay.appleid.com') ? `Apple hid your email, so shebang created a separate account. ${join}`
        : 'Sign in with the linked account.';
      throw new AuthError(403, `No owner of this instance has linked this shebang account${label ? ` (${label})` : ''}. ${advice}`);
    }
    const linked = owner.sherlock;
    const next = updated(linked, who);
    if (next.name !== linked.name || next.email !== linked.email || next.avatar !== linked.avatar) await this.replace(owner, { ...owner, sherlock: next });
    this.failures.delete(client);
    return owner.id;
  }

  hasOwner(id: string): boolean {
    return this.owners.some(o => o.id === id);
  }

  private current(session?: string): OwnerFile {
    const owner = session ? this.owners.find(o => o.id === this.sessions[hashHex(session)]?.owner) : this.owner;
    if (!owner || (session && !this.checkSession(session))) throw new AuthError(401, 'sign in again');
    if (!session && this.owners.length > 1) throw new AuthError(403, 'use a personal owner session');
    return owner;
  }

  /** What the owner behind a session sees of their own account. */
  profile(session?: string) {
    const o = this.current(session);
    const methods: SignInMethods = { password: !!o.password, sherlock: !!o.sherlock, ...(o.desktopHash ? { desktop: true } : {}) };
    return { username: o.username, methods, shebangName: o.sherlock?.name, shebangEmail: o.sherlock?.email, shebangAvatar: o.sherlock?.avatar ?? undefined };
  }

  /** Whether `sub` is the shebang account linked by the owner behind a session, however they signed in. */
  isLinked(sub: string, session?: string): boolean {
    return this.current(session).sherlock?.sub === sub;
  }

  listOwners() {
    return this.owners.map(({ username, createdAt }) => ({ username, createdAt }));
  }

  async addOwner(username: string, password: string, session?: string) {
    if (!USERNAME.test(username) || username === '.' || username === '..') throw new AuthError(400, 'invalid user name');
    checkPassword(password);
    const hash = await hashPassword(password);
    if (session) this.current(session);
    if (!this.owner || this.nameTaken(username)) throw new AuthError(409, 'owner unavailable or already exists');
    await this.saveOwners([...this.owners, { id: randomBytes(16).toString('hex'), username, password: hash, createdAt: new Date().toISOString() }]);
    return this.listOwners();
  }

  private nameTaken(username: string, except?: OwnerFile): boolean {
    return this.owners.some(o => o !== except && o.username.toLowerCase() === username.toLowerCase());
  }

  /** Their sessions end with them, and so does remote control for the account they linked to Fleet. */
  async removeOwner(username: string) {
    const owner = this.owners.find(o => o.username === username);
    if (!owner) throw new AuthError(404, 'unknown owner');
    if (this.owners.length === 1) throw new AuthError(409, 'cannot remove the last owner');
    await this.saveOwners(this.owners.filter(o => o !== owner));
    await this.revokeSessions(owner.id);
    return this.listOwners();
  }

  /** Lets this shebang account sign in as the owner (replacing any linked before). */
  async linkShebang(who: ShebangIdentity, session?: string): Promise<void> {
    const owner = this.current(session);
    if (this.owners.some(o => o !== owner && o.sherlock?.sub === who.sub)) throw new AuthError(409, 'account already linked');
    if (owner.fleetSubject && owner.fleetSubject !== who.sub)
      throw new AuthError(409, 'Disconnect this machine from Fleet before switching accounts.');
    await this.replace(owner, { ...owner, sherlock: updated(owner.sherlock?.sub === who.sub ? owner.sherlock : { sub: who.sub }, who) });
  }

  /** Stops the shebang account signing in. Needs a password to fall back on. */
  async unlinkShebang(session?: string): Promise<void> {
    const owner = this.current(session);
    if (!owner.sherlock) throw new AuthError(409, 'no shebang account is linked');
    if (!owner.password && !owner.desktopHash) throw new AuthError(409, 'set a password first, or you could not sign in at all');
    const { sherlock: _, ...rest } = owner;
    await this.replace(owner, rest);
  }

  private async replace(owner: OwnerFile, next: OwnerFile): Promise<void> {
    if (!this.owners.includes(owner)) throw new AuthError(409, 'sign-in changed, please reload');
    await this.saveOwners(this.owners.map(o => o === owner ? next : o));
  }

  private async saveOwners(owners: OwnerFile[]): Promise<void> {
    if (this.writing) throw new AuthError(409, 'another owner change is in progress');
    this.writing = true;
    try {
      const [first, ...others] = owners;
      await writeAtomic(this.file('owner.json'), JSON.stringify({ ...first, ...(others.length ? { others } : {}) }, null, 2) + '\n');
      this.owners = owners;
    } finally {
      this.writing = false;
    }
    this.checkWatchers();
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
   * with shebang) and signs out that owner's other sessions.
   */
  async changePassword(current: string, next: string, keepSession: string, localUsername?: string): Promise<void> {
    const owner = this.current(keepSession);
    if (owner.desktopHash && !localUsername) throw new AuthError(400, 'choose a username for password sign-in');
    if (localUsername !== undefined) {
      if (owner.password || (!owner.sherlock && !owner.desktopHash)) throw new AuthError(409, 'this owner already has local sign-in');
      if (!USERNAME.test(localUsername)) throw new AuthError(400, 'user names are 1-64 letters, digits, and . _ @ -');
      if (this.nameTaken(localUsername, owner)) throw new AuthError(409, 'that user name is taken');
    }
    if (owner.password && !(await verifyPassword(current, owner.password))) throw new AuthError(403, 'current password is wrong');
    checkPassword(next);
    const password = await hashPassword(next);
    // Converting a Shebang-only owner replaces the login in one atomic write.
    await this.replace(owner, localUsername === undefined ? { ...owner, password }
      : { id: owner.id, username: localUsername, password, createdAt: owner.createdAt, fleetSubject: owner.fleetSubject });
    await this.revokeSessions(owner.id, hashHex(keepSession));
  }

  private async revokeSessions(owner: string, keep?: string): Promise<void> {
    for (const [id, entry] of Object.entries(this.sessions)) if (entry.owner === owner && id !== keep) delete this.sessions[id];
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
    return this.valid(this.sessions[hashHex(token)]);
  }
  private valid(entry: Session | undefined): boolean {
    return !!entry && entry.expires > Date.now() && this.hasOwner(entry.owner) &&
      (!entry.link || this.remoteControl() && !!entry.sub && entry.sub === this.fleetSubject);
  }

  /** Calls `close` once the session no longer counts. Returns a function that stops watching. */
  watchSession(token: string, close: () => void): () => void {
    const check = () => { if (!this.checkSession(token)) close(); };
    this.watchers.add(check);
    check();
    return () => this.watchers.delete(check);
  }
  private checkWatchers(): void {
    for (const check of [...this.watchers]) check();
  }

  // --- Tubs Desktop through remote control ----------------------------------

  /** Whether remote control is on and working here. Off until something says so, so a saved session never outlives it. */
  remoteControl: () => boolean = () => false;

  /** For the linked account only. The caller has checked who is asking (src/desktop-link.ts). */
  async openLinkSession(sub: string): Promise<{ token: string; seconds: number }> {
    const owner = sub && this.fleetSubject === sub ? this.fleetOwner(sub) : undefined;
    if (!owner || !this.remoteControl()) throw new AuthError(403, 'Use the Shebang account linked to this machine.');
    const links = this.linkSessions().sort((a, b) => a[1].expires - b[1].expires);
    for (const [id] of links.slice(0, Math.max(0, links.length + 1 - LINK.most))) delete this.sessions[id];
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.sessions[hashHex(token)] = { owner: owner.id, expires: now + LINK.hours * 3_600_000, until: now + LINK.days * DAY, sub, link: true };
    await this.saveSessions();
    return { token, seconds: LINK.hours * 3600 };
  }
  /** Seconds left after adding time, or nothing when it has to be opened again. */
  async extendLinkSession(token: string): Promise<number | undefined> {
    const entry = this.sessions[hashHex(token)];
    if (!entry?.link || !this.valid(entry)) return;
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
    return Object.entries(this.sessions).filter(([, entry]) => !!entry.link);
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
    if (!entry || entry.expires <= now || !this.hasOwner(entry.owner)) return;
    if (entry.link) return this.extendLinkSession(token);
    const until = entry.until || entry.expires + (DESKTOP_SESSION_DAYS - SESSION_DAYS) * DAY;
    const next = Math.min(now + SESSION_DAYS * DAY, until);
    // Checkpoint at most once a day, keeping the original sign-in method.
    if (next - entry.expires >= DAY) {
      const sub = this.sessionAccount(token);
      this.sessions[id] = { owner: entry.owner, expires: next, until, ...(sub ? { sub } : {}) };
      await this.saveSessions();
    }
    const current = this.sessions[id];
    if (!current) return;
    const remaining = Math.floor((current.expires - Date.now()) / 1000);
    return remaining > 0 ? remaining : undefined;
  }

  async logout(token: string): Promise<void> {
    delete this.sessions[hashHex(token)];
    await this.saveSessions();
  }

  private async newSession(owner: string, sub?: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    this.sessions[hashHex(token)] = { owner, expires: Date.now() + SESSION_DAYS * DAY, ...(sub ? { sub } : {}) };
    await this.saveSessions();
    return token;
  }

  private async saveSessions(): Promise<void> {
    const now = Date.now();
    for (const [k, exp] of Object.entries(this.sessions)) if (exp.expires <= now || !this.hasOwner(exp.owner)) delete this.sessions[k];
    this.checkWatchers();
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
