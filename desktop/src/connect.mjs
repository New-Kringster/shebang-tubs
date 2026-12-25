import { createHash, randomBytes } from 'node:crypto';
import { check, listen, post, request, Notice } from './common.mjs';
import { credentials } from './account-store.mjs';

const random = () => randomBytes(32).toString('base64url');
export const auth = 'https://auth.shebang.pro/auth/v1';
export const services = 'https://services.shebang.pro';

// Like tubd's owner sign-in, use Sherlock's public client flow. A services
// account key cannot identify a person for the preferences API.
export async function signIn(open, signal, issuer = auth) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
  const state = random(),
    verifier = random();
  const callback = Promise.withResolvers();
  const server = await listen((req, res) => {
    const url = new URL(req.url, server.origin);
    if (url.origin !== server.origin || url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
      return res.writeHead(400).end('Invalid sign-in request.');
    }
    res
      .writeHead(200, { 'Content-Type': 'text/plain', 'Content-Security-Policy': "default-src 'none'" })
      .end('Return to Tubs Desktop. You can close this tab.');
    callback.resolve(url.searchParams.get('code'));
  });
  try {
    async function json(url, init) {
      const target = new URL(url);
      check(target.origin === new URL(issuer).origin && !target.username && !target.password);
      const { ok, data } = await request(target, { ...init, signal: stop });
      check(ok, 'Shebang sign-in failed. Try again or continue locally.');
      return data;
    }
    const d = await json(issuer + '/.well-known/openid-configuration');
    check(!d.issuer || d.issuer === issuer);
    const redirect_uri = server.origin + '/callback';
    const { client_id } = await json(
      d.registration_endpoint ?? issuer + '/oauth/clients/register',
      post({
        client_name: 'Tubs Desktop',
        redirect_uris: [redirect_uri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    );
    const url = new URL(d.authorization_endpoint);
    check(typeof client_id === 'string' && client_id && url.origin === new URL(issuer).origin && !url.username && !url.password);
    url.search = new URLSearchParams({
      response_type: 'code',
      scope: 'openid email profile',
      client_id,
      state,
      redirect_uri,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    stop.throwIfAborted();
    await open(url.href);
    stop.throwIfAborted();
    stop.addEventListener('abort', () => callback.resolve(null), { once: true });
    const code = await callback.promise;
    check(code, 'Sign-in cancelled or expired.');
    const tokens = credentials(await json(d.token_endpoint, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri,
        client_id,
      }),
    }), client_id);
    const { sub, email } = await json(d.userinfo_endpoint, { headers: { authorization: 'Bearer ' + tokens.accessToken } });
    check(typeof sub === 'string' && sub.trim());
    return { subject: sub, ...tokens, label: typeof email === 'string' ? email : 'Shebang account' };
  } finally {
    server.close();
  }
}

// A machine receives only this short-lived permission, never the bearer.
// The portal reserves an ID for first contact and binds upgrades to that ID.
export async function approval(account, portal, scope, instance = null, agree = false, role, view = false, terms) {
  check(account?.accessToken && ['show', 'manage'].includes(scope), 'Sign in to Shebang Connect first.');
  const token = account.authorize ? await account.authorize() : account.accessToken;
  if (role !== undefined) check(['leader', 'node'].includes(role));
  const init = post({ scope, instance, recover: true, role });
  const result = await request(portal + '/v1/fleet/approvals', {
    ...init, headers: { ...init.headers, authorization: 'Bearer ' + token },
  });
  const { code, sub, id } = result.data ?? {};
  check(result.ok && /^[\w-]{43}$/.test(code) && /^i_[a-z2-7]{20}$/.test(id) &&
    sub === account.subject, 'Check the linked Shebang account and try again.');
  return { id, permission: { scope, code, sub, agree, ...(terms && { terms }), ...(role && { role }), ...(view && scope === 'manage' ? { view: true } : {}) } };
}

const choices = {
  version: [1],
  view: ['cards', 'table'],
  overview: ['standard', 'advanced'],
  advanced: [true, false],
  webChoice: ['own', 'none'],
};
export function defaults(value) {
  check(value && Object.getPrototypeOf(value) === Object.prototype && Object.hasOwn(value, 'version'));
  const result = {};
  for (const key of Object.keys(value)) {
    check(
      Object.hasOwn(choices, key) && choices[key].includes(value[key]),
      'Unknown default. Save only the four dashboard choices.',
    );
    result[key] = value[key];
  }
  return result;
}

// Low-level conditional reads and writes. A conflict invalidates the
// revision. A later read must never become a blind retry of this write.
export class Sync {
  constructor(account, client, origin = services) {
    if (!account) {
      this.api = client();
      return;
    }
    this.account = account;
    this.open = accessToken => client({ subject: account.subject, accessToken, origin, sync: true });
    this.token = account.accessToken;
    this.api = this.open(this.token);
  }
  async run(action, local) {
    check(action === 'get' || (this.snapshot && ['put', 'delete'].includes(action)), 'Check the cloud copy first.');
    const call = async rejected => {
      if (!this.account) return this.api[action](this.snapshot?.revision, defaults(local));
      const token = this.account.authorize ? await this.account.authorize(rejected) : this.account.accessToken;
      if (token !== this.token) {
        this.api = this.open(token);
        this.token = token;
      }
      return this.api[action](this.snapshot?.revision, defaults(local));
    };
    let result = await call();
    if (result.status === 'unauthorized' && this.account?.authorize) {
      // Never replay a write. A later reconciliation starts with a read.
      if (action === 'get') result = await call(this.token);
      else await this.account.authorize(this.token);
      check(result.status !== 'unauthorized', 'Couldn’t sync. Your local defaults are still available.');
    }
    if (result.status === 'unauthorized' || result.status === 'forbidden') {
      throw Object.assign(new Notice(result.status === 'unauthorized' ? 'Sign in again to sync defaults.' :
        'This account cannot sync defaults right now.'), { syncStatus: result.status });
    }
    if (result.status === 'conflict') {
      this.snapshot = null;
      throw new Notice('The cloud copy changed. Check it again before saving.');
    }
    check(
      result.status === 'ok',
      'Couldn’t sync. Your local defaults are still available. Check your connection or sign in again.',
    );
    this.snapshot = { revision: result.revision, preferences: result.preferences && defaults(result.preferences) };
  }
}

// Only a user choice starts synchronization. The last common copy belongs
// to the verified account in the OS vault, never to the shared local profile.
// Machines being paired keep the snapshot they started with.
const initial = { version: 1, view: 'cards', advanced: false, overview: 'standard' };
const same = (a, b) => !!a && !!b && Object.keys(choices).every(key => (a[key] ?? initial[key]) === (b[key] ?? initial[key]));
export class DefaultsSync extends Sync {
  constructor(account, client, origin, { current, read, apply, checkpoint }, saved) {
    super(account, client, origin);
    this.current = current;
    this.read = read;
    this.apply = apply;
    this.checkpoint = checkpoint;
    this.base = saved?.base && defaults(saved.base);
    this.phase = 'checking';
    this.tail = Promise.resolve();
    this.next = 0;
  }
  get saved() {
    return { enabled: true, base: this.base };
  }
  // Serialize all operations, including confirmed resolutions. Read local
  // choices after each network wait so incoming results cannot undo a save.
  update(action = 'get', revision) {
    const task = this.tail.then(() => this.reconcile(action, revision));
    this.tail = task.catch(() => {});
    return task;
  }
  async reconcile(action, revision) {
    if (!this.current()) return;
    const force = action !== 'get';
    if (force) check(this.snapshot && revision === this.snapshot.revision &&
      ['put', 'pull', 'delete'].includes(action), 'The cloud copy changed. Review both copies again.');
    this.next = Date.now() + 60000;
    try {
      await this.run('get', this.read());
      if (!this.current()) return;
      const cloud = this.snapshot.preferences;
      const local = defaults(this.read());
      if (force && revision !== this.snapshot.revision) {
        if (same(local, cloud)) this.accept(local);
        else this.phase = cloud ? 'conflict' : 'removed';
        return;
      }
      if (action === 'delete') {
        await this.run('delete', local);
        if (this.current()) this.phase = 'removed';
        return;
      }
      if (!cloud && action !== 'put' && (this.snapshot.revision > 0 || this.base)) {
        // Another computer deleted the copy. Never silently recreate it.
        this.phase = 'removed';
        return;
      }
      if (action === 'pull' && !cloud) { this.phase = 'removed'; return; }
      if (!cloud && !this.base && !force && Object.keys(local).length === 1) {
        // Don't create a cloud copy merely by opening a fresh profile.
        this.phase = 'synced';
      } else if (same(local, cloud)) {
        this.accept(local);
      } else if (action === 'pull' || (!force && cloud &&
          (this.base ? same(local, this.base) : Object.keys(local).length === 1))) {
        this.apply(cloud);
        this.accept(cloud);
      } else if (action === 'put' || (!force && (!cloud || same(cloud, this.base)))) {
        await this.run('put', local);
        if (!this.current()) return;
        this.accept(local);
        if (!same(local, this.read())) this.phase = 'checking';
      } else {
        // On first use, two different non-empty copies also need a choice.
        this.phase = 'conflict';
      }
    } catch (error) {
      if (!this.current()) return;
      if (this.pauseForAccount(error)) return;
      this.phase = this.snapshot === null ? 'conflict' : 'offline';
      this.next = Date.now() + 15000;
      if (this.phase === 'conflict') {
        // Re-read to show the alternatives, never to overwrite a newer save.
        try {
          await this.run('get', this.read());
          if (!this.current()) return;
          if (same(this.read(), this.snapshot.preferences)) return this.accept(this.read());
          if (!this.snapshot.preferences) this.phase = 'removed';
        } catch (failure) {
          if (this.pauseForAccount(failure)) return;
          this.phase = 'offline';
        }
      }
      if (force) throw error;
    }
  }
  pauseForAccount(error) {
    if (!error?.syncStatus) return false;
    this.phase = error.syncStatus === 'unauthorized' ? 'expired' : 'blocked';
    this.next = Infinity;
    return true;
  }
  accept(value) {
    this.phase = 'synced';
    if (same(value, this.base)) return;
    this.base = defaults(value);
    this.checkpoint(this.saved);
  }
}
