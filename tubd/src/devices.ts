// Phones signed in with the shebang tubs app: the owner, on their phone.
//
// A phone holds two P-256 keys in its Secure Enclave and never sends the
// private halves anywhere:
//   access   signs every request to the mobile API (src/mobile-api.ts)
//   approve  signs each approval or denial, and only opens with Face ID
// tubd keeps the public halves in .tubd/devices.json. Nothing a phone sends
// is a secret that works on its own, so the relay in between (Mobile
// connect's m-<uuid>.tubs.dev, through Shebang's VPS) can read the traffic
// but can't act as the phone.
//
// A phone gets on by proving it is the owner, without the dashboard:
//   password  the owner's user name and password, sent once
//   shebang   an ID token from sherlock for the tubs app's own client, for
//             the owner's linked account, whose nonce is keysNonce(access,
//             approve): sherlock vouches for these keys and no others
import { createHash, createPublicKey, randomBytes, verify, type JsonWebKey as NodeJwk, type KeyObject } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { identityFrom, type ShebangIdentity } from './auth.ts';
import { TubError } from './errors.ts';

export interface Device {
  ownerId?: string;
  id: string;
  name: string;
  /** How it proved it was the owner. */
  via: 'password' | 'shebang';
  createdAt: string;
  lastUsedAt?: string;
}

interface StoredDevice extends Device {
  /** Public keys, base64url of the uncompressed point (CryptoKit's x963Representation). */
  access: string;
  approve: string;
}

/** How far a phone's clock may be from tubd's, and how long a signature is remembered against replay. */
export const SKEW_MS = 2 * 60_000;
const TOUCH_MS = 60_000;
const MAX_DEVICES = 20;

/** What a phone signs for every request. `target` is the path with its query. */
export function requestMessage(instance: string, method: string, target: string, time: string, body: Buffer): string {
  return ['tubs-mobile-v1', instance, method.toUpperCase(), target, time, createHash('sha256').update(body).digest('base64url')].join('\n');
}

/** What a phone signs, with its Face ID key, to approve or deny a request. */
export function approvalMessage(instance: string, request: string, decision: 'approve' | 'deny', time: string): string {
  return ['tubs-approval-v1', instance, request, decision, time].join('\n');
}

/** The nonce a phone puts in its sherlock sign-in, binding the token to its two keys. */
export function keysNonce(access: string, approve: string): string {
  return createHash('sha256').update(Buffer.concat([point(access), point(approve)])).digest('base64url');
}

export class Devices {
  private readonly file: string;
  private devices: StoredDevice[] = [];
  private readonly keys = new Map<string, KeyObject>();
  /**
   * Messages accepted in the last SKEW_MS * 2, so none is accepted twice. Keyed by
   * what was signed, not the signature: ECDSA signs the same thing many ways
   * (and (r, n-s) is as valid as (r, s)), so a replay can carry other bytes.
   */
  private readonly seen = new Map<string, number>();
  private saving = Promise.resolve();

  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'devices.json');
  }

  async init(): Promise<void> {
    try {
      this.devices = (JSON.parse(await readFile(this.file, 'utf8')) as { devices: StoredDevice[] }).devices ?? [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  list(): Device[] {
    return this.devices.map(pub).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Adds a phone whose owner proof the caller has already checked. The same access key again replaces the old entry. */
  async enroll(name: string, access: string, approve: string, via: Device['via'], ownerId?: string): Promise<Device> {
    toKey(access);
    toKey(approve);
    if (access === approve) throw new TubError(400, 'the access and approve keys must differ');
    const rest = this.devices.filter((d) => d.access !== access);
    if (rest.length >= MAX_DEVICES) throw new TubError(409, `at most ${MAX_DEVICES} phones: remove one in Settings first`);
    const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || 'phone';
    const d: StoredDevice = { ...(ownerId ? { ownerId } : {}), id: randomBytes(6).toString('hex'), name: clean, via, createdAt: new Date().toISOString(), access, approve };
    this.devices = [...rest, d];
    await this.save();
    return pub(d);
  }

  async revoke(id: string): Promise<Device> {
    const d = this.devices.find((x) => x.id === id);
    if (!d) throw new TubError(404, `no phone ${id}`);
    this.devices = this.devices.filter((x) => x !== d);
    await this.save();
    return pub(d);
  }

  /** Signs every phone out (the owner account was recovered). */
  async revokeAll(): Promise<number> {
    const n = this.devices.length;
    this.devices = [];
    await this.save();
    return n;
  }

  /**
   * The phone that signed this request, or a 401. `time` is milliseconds
   * since the epoch as the phone wrote it; the signature is raw r||s, base64url.
   */
  checkRequest(a: { instance: string; device: string; time: string; signature: string; method: string; target: string; body: Buffer }, now = Date.now()): Device {
    const d = this.devices.find((x) => x.id === a.device);
    if (!d) throw new TubError(401, 'this phone is not signed in to this instance');
    this.fresh(a.time, now);
    const message = requestMessage(a.instance, a.method, a.target, a.time, a.body);
    if (!this.verify(d.access, message, a.signature)) throw new TubError(401, 'bad signature');
    this.once(`r ${d.id} ${message}`, now);
    if (!d.lastUsedAt || now - Date.parse(d.lastUsedAt) > TOUCH_MS) {
      d.lastUsedAt = new Date(now).toISOString();
      void this.save().catch(() => undefined);
    }
    return pub(d);
  }

  /** Throws 403 unless the phone's Face ID key signed this decision just now. */
  checkApproval(device: string, a: { instance: string; request: string; decision: 'approve' | 'deny'; time: string; signature: string }, now = Date.now()): void {
    const d = this.devices.find((x) => x.id === device);
    if (!d) throw new TubError(401, 'this phone is not signed in to this instance');
    this.fresh(a.time, now, 403);
    const message = approvalMessage(a.instance, a.request, a.decision, a.time);
    if (!this.verify(d.approve, message, a.signature)) throw new TubError(403, 'the approval is not signed by this phone\'s Face ID key');
    this.once(`a ${d.id} ${message}`, now, 403);
  }

  private fresh(time: string, now: number, status = 401): void {
    const t = /^\d{1,16}$/.test(time) ? Number(time) : NaN;
    if (!Number.isFinite(t) || Math.abs(now - t) > SKEW_MS) throw new TubError(status, 'the phone\'s clock is off, or the request is old: set the time automatically and try again');
  }

  private once(what: string, now: number, status = 401): void {
    for (const [s, exp] of this.seen) if (exp <= now) this.seen.delete(s);
    const key = createHash('sha256').update(what).digest('base64url');
    if (this.seen.has(key)) throw new TubError(status, 'this request was already used');
    this.seen.set(key, now + 2 * SKEW_MS);
  }

  private verify(key: string, message: string, signature: string): boolean {
    let k = this.keys.get(key);
    if (!k) this.keys.set(key, (k = toKey(key)));
    const sig = Buffer.from(signature, 'base64url');
    if (sig.length !== 64) return false;
    return verify('sha256', Buffer.from(message), { key: k, dsaEncoding: 'ieee-p1363' }, sig);
  }

  private save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ devices: this.devices }, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, this.file);
    });
    return this.saving;
  }
}

function pub({ access: _a, approve: _b, ...d }: StoredDevice): Device {
  return d;
}

function point(key: string): Buffer {
  const b = Buffer.from(typeof key === 'string' ? key : '', 'base64url');
  if (b.length !== 65 || b[0] !== 4) throw new TubError(400, 'keys are P-256 public keys: base64url of the 65-byte uncompressed point');
  return b;
}

function toKey(key: string): KeyObject {
  const b = point(key);
  try {
    return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b.subarray(1, 33).toString('base64url'), y: b.subarray(33).toString('base64url') }, format: 'jwk' });
  } catch {
    throw new TubError(400, 'that is not a point on P-256');
  }
}

// --- sherlock ID tokens ------------------------------------------------------

/** sherlock's client for the shebang tubs iOS app (public, PKCE, redirect pro.shebang.tubs://oauth/callback). */
export const DEFAULT_MOBILE_CLIENT = '2982bc0b-61ed-4d84-be04-6dbf9cb49b75';

export type ShebangProof = Pick<ShebangIdentity, 'sub' | 'name' | 'email'>;

type Fetch = typeof fetch;
type Jwk = NodeJwk & { kid?: string };
const JWKS_MS = 60 * 60_000;
/** How old a sign-in may be when the phone hands its token over. */
const TOKEN_AGE_S = 10 * 60;

/**
 * Checks ID tokens sherlock issued to the tubs app's native client. Offline
 * but for the signing keys, which are fetched from sherlock and kept an hour.
 */
export class SherlockTokens {
  readonly issuer: string;
  readonly clientId: string;
  private readonly fetch: Fetch;
  private jwks?: { at: number; keys: Jwk[] };

  constructor(opts: { issuer: string; clientId: string; fetch?: Fetch }) {
    this.issuer = opts.issuer.replace(/\/$/, '');
    this.clientId = opts.clientId;
    this.fetch = opts.fetch ?? fetch;
  }

  async check(token: string, nonce: string, now = Date.now()): Promise<ShebangProof> {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3) throw new TubError(400, 'idToken is not a JWT');
    let head: { alg?: string; kid?: string };
    let claims: { iss?: string; aud?: string | string[]; sub?: string; name?: unknown; email?: unknown; exp?: number; iat?: number; nonce?: string };
    try {
      head = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    } catch {
      throw new TubError(400, 'idToken is not a JWT');
    }
    const alg = head.alg === 'ES256' ? { hash: 'sha256', dsa: true } : head.alg === 'RS256' ? { hash: 'sha256', dsa: false } : undefined;
    if (!alg) throw new TubError(401, `sherlock tokens are ES256 or RS256, not ${head.alg}`);
    const jwk = await this.key(head.kid, now);
    const ok = verify(alg.hash, Buffer.from(`${parts[0]}.${parts[1]}`), alg.dsa ? { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' } : createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2]!, 'base64url'));
    if (!ok) throw new TubError(401, 'the sherlock token\'s signature is wrong');
    const s = Math.floor(now / 1000);
    if (claims.iss !== this.issuer) throw new TubError(401, 'the token is not from this instance\'s sherlock');
    if (!(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).includes(this.clientId)) throw new TubError(401, 'the token was not issued to the shebang tubs app');
    if (!claims.exp || claims.exp <= s) throw new TubError(401, 'the sherlock token has expired: sign in again');
    if (!claims.iat || claims.iat < s - TOKEN_AGE_S || claims.iat > s + 120) throw new TubError(401, 'the sherlock sign-in is too old: sign in again');
    if (claims.nonce !== nonce) throw new TubError(401, 'the sherlock token is for other keys');
    if (!claims.sub) throw new TubError(401, 'the sherlock token names no account');
    return identityFrom({ ...claims, sub: claims.sub });
  }

  private async key(kid: string | undefined, now: number): Promise<Jwk> {
    const find = () => this.jwks?.keys.find((k) => (kid ? k.kid === kid : true));
    // An unknown kid fetches again (sherlock rotated its key), at most once a minute so tokens with made-up kids can't flood sherlock.
    if (!this.jwks || now - this.jwks.at > JWKS_MS || (!find() && now - this.jwks.at > 60_000)) this.jwks = { at: now, keys: await this.fetchKeys() };
    const k = find();
    if (!k) throw new TubError(401, 'sherlock does not know the key this token was signed with');
    return k;
  }

  private async fetchKeys(): Promise<Jwk[]> {
    try {
      const disco = (await (await this.fetch(`${this.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10_000) })).json()) as { jwks_uri?: string };
      const r = await this.fetch(disco.jwks_uri ?? `${this.issuer}/.well-known/jwks.json`, { signal: AbortSignal.timeout(10_000) });
      return ((await r.json()) as { keys?: Jwk[] }).keys ?? [];
    } catch (err) {
      throw new TubError(502, `could not reach sherlock: ${(err as Error).message}`);
    }
  }
}
