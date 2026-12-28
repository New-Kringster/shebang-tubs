import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, Notice, request } from './common.mjs';

export class SessionExpired extends Notice {
  constructor() { super('Session expired. Sign in with Shebang again.'); }
}

// The ID is for comparing accounts. People see a name, or an email from an
// account server that still gives one.
export function accountLabel({ name, email }, known = 'Shebang account') {
  return [name, email].find(value => typeof value === 'string' && value.trim())?.trim() ?? known;
}

// Keep older, access-only logins usable until the issuer rejects them.
export function credentials(reply, clientId, previousRefresh) {
  check(typeof reply?.access_token === 'string' && reply.access_token.length > 0);
  const refreshToken = reply.refresh_token || previousRefresh;
  const result = { accessToken: reply.access_token };
  if (typeof refreshToken === 'string' && refreshToken && typeof clientId === 'string' && clientId) {
    Object.assign(result, { clientId, refreshToken });
    const seconds = Number(reply.expires_in);
    if (Number.isFinite(seconds) && seconds > 0) {
      result.refreshAt = Date.now() + 1000 * (seconds - Math.min(120, seconds / 5));
    }
  }
  return result;
}

// Keep both credentials out of fleet.json and out of renderer storage. If
// there isn't an OS key store (e.g. Linux basic_text), use memory only.
export class AccountStore {
  constructor(directory, storage, issuer, platform = process.platform) {
    this.path = join(directory, 'connect.bin');
    this.storage = storage;
    this.issuer = issuer;
    this.platform = platform;
    this.checking = new WeakMap();
    this.keychainPaused = false;
  }
  available() {
    try {
      return this.storage.isEncryptionAvailable() &&
        (this.platform !== 'linux' || ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(this.storage.getSelectedStorageBackend()));
    } catch { return false; }
  }
  retryKeychain() { this.keychainPaused = false; }
  access(operation) {
    // A denied macOS prompt is a user decision. A background Fleet poll
    // must never keep bringing the same system dialog to the front.
    check(!this.keychainPaused, 'Keychain access is paused.');
    try {
      check(this.available(), 'Waiting for the system keychain.');
      return operation();
    } catch (error) {
      if (this.platform === 'darwin') this.keychainPaused = true;
      throw error;
    }
  }
  forget() {
    this.restoration = undefined;
    this.saved = undefined;
    rmSync(this.path, { force: true });
    rmSync(this.path + '.tmp', { force: true });
  }
  save(account, paused, defaultsSync) {
    const syncing = defaultsSync?.enabled === true;
    try {
      // Keep the last encrypted copy in place until its replacement is ready.
      const payload = JSON.stringify({ issuer: this.issuer, ...account, paused, defaultsSync });
      const bytes = this.access(() => this.storage.encryptString(payload));
      rmSync(this.path + '.tmp', { force: true });
      writeFileSync(this.path + '.tmp', bytes, { mode: 0o600, flag: 'wx' });
      renameSync(this.path + '.tmp', this.path);
      this.saved = { account, paused, syncing };
      if (this.restoration?.account === account) this.restoration.bytes = bytes;
      else this.restoration = undefined;
      return true;
    } catch {
      // A locked keychain must not erase an otherwise usable login. Never
      // revive a different account, resume paused discovery or undo sync opt-out.
      if (this.saved?.account !== account || this.saved.paused !== paused || this.saved.syncing !== syncing) this.forget();
      else {
        rmSync(this.path + '.tmp', { force: true });
        this.saved.dirty = true;
      }
      return false;
    }
  }
  // A wake, a directory poll and a preferences read can coincide. Redeem a
  // rotating refresh token once. A late 401 for an older access token can
  // use the already-verified replacement.
  async token(account, { signal, save, rejected, verify = false } = {}) {
    signal?.throwIfAborted();
    const active = this.checking.get(account);
    if (active) return active;
    const renew = rejected === account.accessToken || Date.now() >= account.refreshAt;
    if (!verify && !renew && !account.pending) return account.accessToken;
    const task = this.validate(account, { signal, save, renew }).finally(() => this.checking.delete(account));
    this.checking.set(account, task);
    return task;
  }
  async validate(account, { signal, save, renew }) {
    const discovery = await request(this.issuer + '/.well-known/openid-configuration', { signal }, 5000);
    check(discovery.ok && (!discovery.data.issuer || discovery.data.issuer === this.issuer));
    const endpoint = value => {
      const u = new URL(value);
      check(!u.username && !u.password && u.origin === new URL(this.issuer).origin);
      return u;
    };
    const userinfo = endpoint(discovery.data.userinfo_endpoint);
    const rotate = async current => {
      if (!current.refreshToken || !current.clientId) throw new SessionExpired();
      const result = await request(endpoint(discovery.data.token_endpoint), {
        method: 'POST', signal, body: new URLSearchParams({
          grant_type: 'refresh_token', client_id: current.clientId, refresh_token: current.refreshToken,
        }),
      }, 8000);
      signal?.throwIfAborted();
      if ([400, 401, 403].includes(result.status)) throw new SessionExpired();
      check(result.ok, 'Couldn’t reach Shebang. Tubs will retry automatically.');
      // The previous refresh token can now be invalid. Checkpoint the new
      // pair before the next network hop, but keep it out of Fleet and sync
      // until userinfo confirms the same owner, including after a restart.
      account.pending = credentials(result.data, current.clientId, current.refreshToken);
      save?.();
    };
    let rotated = false;
    if (!account.pending && renew) { await rotate(account); rotated = true; }
    for (;;) {
      const candidate = account.pending ?? account;
      const reply = await request(userinfo, { signal, headers: { authorization: 'Bearer ' + candidate.accessToken } }, 5000);
      signal?.throwIfAborted();
      if (reply.status === 401 && !rotated && candidate.refreshToken) {
        await rotate(candidate);
        rotated = true;
        continue;
      }
      if ([401, 403].includes(reply.status) || (reply.ok && reply.data.sub !== account.subject))
        throw new SessionExpired();
      check(reply.ok);
      account.label = accountLabel(reply.data, account.label);
      if (account.pending) {
        delete account.refreshAt;
        Object.assign(account, account.pending);
        delete account.pending;
        save?.();
      }
      return account.accessToken;
    }
  }
  async resume(signal) {
    this.expired = undefined;
    if (!existsSync(this.path)) return;
    // A temporary network failure only needs a network retry. Reuse the
    // pending account while the encrypted checkpoint is byte-for-byte
    // unchanged. Never skip issuer, token or subject verification.
    const bytes = readFileSync(this.path);
    if (!this.restoration?.bytes.equals(bytes)) {
      this.restoration = undefined;
      const decrypted = this.access(() => this.storage.decryptString(bytes));
      let saved;
      try {
        saved = JSON.parse(decrypted);
        check(saved.issuer === this.issuer && typeof saved.accessToken === 'string' && typeof saved.subject === 'string');
      } catch { return; }
      const { issuer, paused, defaultsSync, ...account } = saved;
      this.restoration = { account, bytes, paused, defaultsSync };
      this.saved = { account, paused, syncing: defaultsSync?.enabled === true };
    }
    const { account, paused, defaultsSync } = this.restoration;
    const save = () => this.save(account, paused, defaultsSync);
    try {
      await this.token(account, { signal, save, verify: true });
    } catch (err) {
      if (signal.aborted) return;
      if (!(err instanceof SessionExpired)) throw err;
      // Only the same verified account may resume these choices in memory.
      this.expired = { subject: account.subject, paused: paused === true,
        saved: defaultsSync?.enabled === true ? defaultsSync : undefined };
      this.forget();
      return;
    }
    this.restoration = undefined;
    if (!signal.aborted) return { account, paused: paused === true,
      ...(defaultsSync?.enabled === true ? { defaultsSync } : {}) };
  }
}
