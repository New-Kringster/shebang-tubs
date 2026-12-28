// The owner's GitHub account, for tubs that follow a repository. Connected
// with GitHub's device flow (the owner approves a code on github.com, no
// client secret on this machine), or with a token they paste. The token
// lives in .tubd/github.json, mode 0600, and only ever reaches git through
// its environment, never its command line or a remote URL.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TubError } from './errors.ts';

/** shebang tubs' OAuth app on GitHub, with device flow on. A client ID is public, so it ships. */
export const DEFAULT_GITHUB_CLIENT = 'Ov23liv1ID1jbPUMr1gB';
/** repo: create private repositories, push to them and add their webhooks. */
export const GITHUB_SCOPES = 'repo';

export interface GitHubOptions {
  /** The OAuth app's client id; without one, only a pasted token connects. */
  clientId?: string;
  /** https://api.github.com */
  api?: string;
  /** https://github.com */
  web?: string;
  fetch?: typeof fetch;
}

interface Saved {
  token: string;
  login: string;
  id: number;
  avatar?: string;
  /** How it was connected. */
  via: 'device' | 'token';
  at: string;
  /** Signs the webhooks tubd adds to repositories. */
  hookSecret: string;
  /** When the token stops working, if it has an expiry (fine-grained and some classic tokens): GitHub says so on every answer. */
  expiresAt?: string;
}

export interface GitHubStatus {
  connected: boolean;
  login?: string;
  avatar?: string;
  via?: 'device' | 'token';
  at?: string;
  /** When the token expires, if it does. */
  expiresAt?: string;
  /** Whether the one-click connection is available (an OAuth app is configured). */
  device: boolean;
  /** A connection waiting for the owner on github.com. */
  pending?: { userCode: string; verificationUri: string; expiresAt: string };
  /** GitHub no longer accepts this account's token (expired or revoked): connect again. */
  refused?: boolean;
  /** Why the last connection attempt failed. */
  error?: string;
}

export interface Repo {
  fullName: string;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
  htmlUrl: string;
  pushedAt?: string;
  description?: string;
  /** No commits yet. */
  empty?: boolean;
  /** Whether the connected account can push to it, when GitHub says. */
  push?: boolean;
}

interface ApiRepo {
  full_name: string;
  private: boolean;
  default_branch?: string;
  clone_url: string;
  html_url: string;
  pushed_at?: string;
  description?: string | null;
  size?: number;
  permissions?: { push?: boolean };
}

/** What tubd's webhook reports: pushes deploy, pull requests make previews. */
export const HOOK_EVENTS = ['push', 'pull_request'];

/** An open pull request, as previews need it. */
export interface Pull {
  number: number;
  title: string;
  /** The head commit. */
  sha: string;
  /** The head branch. */
  branch: string;
  author: string;
  url: string;
  /** From another repository (a fork): its code is a stranger's. */
  fork: boolean;
  draft: boolean;
}
interface ApiPull {
  number: number;
  title?: string;
  html_url?: string;
  draft?: boolean;
  state?: string;
  merged_at?: string | null;
  closed_at?: string | null;
  user?: { login?: string };
  head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null };
}

const BRANCHES = `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){refs(refPrefix:"refs/heads/",first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{name target{... on Commit{oid committedDate messageHeadline}} associatedPullRequests(states:MERGED,first:5,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{headRefOid}}}}}}`;

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A device login waiting for the owner. The device code is a secret: whoever holds it collects the token. */
interface Pending {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  interval: number;
  timer?: NodeJS.Timeout;
}

export class GitHub {
  private readonly file: string;
  private readonly clientId: string;
  private readonly api: string;
  private readonly web: string;
  private readonly fetch: typeof fetch;
  private saved?: Saved;
  private pending?: Pending;
  /** The waiting login on disk, so an update or restart does not lose it. */
  private readonly pendingFile: string;
  private pendingWrites: Promise<void> = Promise.resolve();
  private lastError?: string;
  /** The saved token GitHub answered 401 to, until it accepts it or another replaces it. */
  private refusedToken?: string;
  /** When GitHub last accepted or refused the saved token. */
  private heardAt = 0;

  constructor(stateDir: string, opts: GitHubOptions = {}) {
    this.file = path.join(stateDir, 'github.json');
    this.pendingFile = path.join(stateDir, 'github-login.json');
    this.clientId = opts.clientId ?? DEFAULT_GITHUB_CLIENT;
    this.api = (opts.api ?? 'https://api.github.com').replace(/\/$/, '');
    this.web = (opts.web ?? 'https://github.com').replace(/\/$/, '');
    this.fetch = opts.fetch ?? fetch;
  }

  async init(): Promise<void> {
    try {
      this.saved = JSON.parse(await readFile(this.file, 'utf8')) as Saved;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const p = await readFile(this.pendingFile, 'utf8').then((t) => JSON.parse(t) as Pending).catch(() => undefined);
    if (p?.deviceCode && p.userCode && p.verificationUri && p.interval >= 1 && p.expiresAt > Date.now() && this.clientId) {
      this.pending = p;
      this.schedule(p);
    } else await rm(this.pendingFile, { force: true });
  }

  get connected(): boolean {
    return !!this.saved;
  }

  get login(): string | undefined {
    return this.saved?.login;
  }

  /** https://github.com, for links. */
  get webUrl(): string {
    return this.web;
  }

  /** Commits tubd pushes are the owner's, with their GitHub no-reply address. */
  identity(): Record<string, string> {
    if (!this.saved) return {};
    const email = `${this.saved.id}+${this.saved.login}@users.noreply.github.com`;
    return { GIT_AUTHOR_NAME: this.saved.login, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: this.saved.login, GIT_COMMITTER_EMAIL: email };
  }

  status(): GitHubStatus {
    const p = this.pending && this.pending.expiresAt > Date.now() ? this.pending : undefined;
    return {
      connected: !!this.saved,
      ...(this.saved ? { login: this.saved.login, avatar: this.saved.avatar, via: this.saved.via, at: this.saved.at, ...(this.saved.expiresAt ? { expiresAt: this.saved.expiresAt } : {}) } : {}),
      device: !!this.clientId,
      ...(p ? { pending: { userCode: p.userCode, verificationUri: p.verificationUri, expiresAt: new Date(p.expiresAt).toISOString() } } : {}),
      ...(this.saved && this.refusedToken === this.saved.token ? { refused: true } : {}),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  /**
   * Finds out whether GitHub still accepts the saved account, so status() does
   * not call a dead token connected. Asks at most every `maxAge`, and gives up
   * waiting (not asking) after `patience`: a slow GitHub never holds a page up.
   */
  async check(maxAge = 5 * 60_000, patience = 2500): Promise<void> {
    if (!this.saved || Date.now() - this.heardAt < maxAge) return;
    this.heardAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.call('GET', '/user').catch(() => undefined),
      new Promise((resolve) => { timer = setTimeout(resolve, patience); }),
    ]);
    clearTimeout(timer);
  }

  /**
   * Starts the device flow: returns the code the owner types on github.com.
   * tubd waits for GitHub in the background; status() shows when it is done.
   */
  async startDevice(): Promise<GitHubStatus> {
    if (!this.clientId) throw new TubError(501, 'one-click GitHub needs an OAuth app (TUBD_GITHUB_CLIENT_ID); connect with a token instead');
    this.cancel();
    this.lastError = undefined;
    const r = await this.form(`${this.web}/login/device/code`, { client_id: this.clientId, scope: GITHUB_SCOPES });
    if (!r.device_code) throw new GitHubError(502, `GitHub did not start the connection: ${r.error_description ?? r.error ?? 'no device code'}`);
    const p = {
      deviceCode: String(r.device_code),
      userCode: String(r.user_code),
      verificationUri: String(r.verification_uri ?? `${this.web}/login/device`),
      expiresAt: Date.now() + Number(r.expires_in ?? 900) * 1000,
      interval: Math.max(1, Number(r.interval ?? 5)),
    } as Pending;
    this.wait(p);
    await this.pendingWrites;
    return this.status();
  }

  /** Stops waiting for a device-flow approval. */
  cancel(): void {
    if (this.pending?.timer) clearTimeout(this.pending.timer);
    if (this.pending) this.wait(undefined);
  }

  /** Waits for this login, or for none, here and on disk. Writes keep their order. */
  private wait(p: Pending | undefined): void {
    this.pending = p;
    if (p) this.schedule(p);
    const text = p && JSON.stringify({ ...p, timer: undefined });
    this.pendingWrites = this.pendingWrites
      .then(() => (text ? writeFile(this.pendingFile, text, { mode: 0o600 }) : rm(this.pendingFile, { force: true })))
      .catch((err: Error) => console.error(`GitHub login: ${err.message}`));
  }

  private schedule(p: Pending): void {
    p.timer = setTimeout(() => void this.pollOnce(p), p.interval * 1000);
    p.timer.unref?.();
  }

  /** One check with GitHub on a waiting device flow. Exposed for tests. */
  async pollOnce(p = this.pending): Promise<'waiting' | 'done' | 'failed'> {
    if (!p || p !== this.pending) return 'failed';
    if (Date.now() > p.expiresAt) {
      this.lastError = 'the code expired before it was approved on GitHub; start again';
      this.wait(undefined);
      return 'failed';
    }
    let r: Record<string, unknown>;
    try {
      r = await this.form(`${this.web}/login/oauth/access_token`, {
        client_id: this.clientId,
        device_code: p.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
    } catch (err) {
      // GitHub unreachable for a moment: keep waiting.
      console.error(`GitHub device flow: ${(err as Error).message}`);
      if (p === this.pending) this.schedule(p);
      return 'waiting';
    }
    if (p !== this.pending) return 'failed';
    if (typeof r.access_token === 'string') {
      try {
        await this.save(r.access_token, 'device');
        this.wait(undefined);
        await this.pendingWrites;
        return 'done';
      } catch (err) {
        this.lastError = (err as Error).message;
        this.wait(undefined);
        return 'failed';
      }
    }
    if (r.error === 'authorization_pending' || r.error === 'slow_down') {
      if (r.error === 'slow_down') p.interval += 5;
      this.schedule(p);
      return 'waiting';
    }
    this.lastError = r.error === 'access_denied' ? 'you cancelled on GitHub' : r.error === 'expired_token' ? 'the code expired; start again' : String(r.error_description ?? r.error ?? 'GitHub refused');
    this.wait(undefined);
    return 'failed';
  }

  /** Connects with a token the owner made (classic with repo scope, or fine-grained). */
  async useToken(token: string): Promise<GitHubStatus> {
    const t = token.trim();
    if (!/^[A-Za-z0-9_]{20,255}$/.test(t)) throw new TubError(400, 'that does not look like a GitHub token');
    this.cancel();
    await this.save(t, 'token');
    return this.status();
  }

  private async save(token: string, via: Saved['via']): Promise<void> {
    const me = (await this.call('GET', '/user', undefined, token)) as { login: string; id: number; avatar_url?: string };
    const saved: Saved = {
      token,
      login: me.login,
      id: me.id,
      ...(me.avatar_url ? { avatar: me.avatar_url } : {}),
      via,
      at: new Date().toISOString(),
      hookSecret: this.saved?.hookSecret ?? randomBytes(32).toString('base64url'),
      ...(this.expiry?.token === token ? { expiresAt: this.expiry.at } : {}),
    };
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    this.saved = saved;
    this.lastError = undefined;
    this.refusedToken = undefined;
    this.heardAt = Date.now();
  }

  /** Forgets the token. It stays valid on GitHub until the owner revokes it there. */
  async disconnect(): Promise<GitHubStatus> {
    this.cancel();
    this.saved = undefined;
    this.lastError = undefined;
    await this.pendingWrites;
    await rm(this.file, { force: true });
    return this.status();
  }

  private requireToken(): string {
    if (!this.saved) throw new TubError(409, 'connect GitHub first (Settings > GitHub)');
    return this.saved.token;
  }

  /** The owner's repositories, most recently pushed first. */
  async repos(query = ''): Promise<Repo[]> {
    const list = (await this.call('GET', '/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member')) as ApiRepo[];
    const q = query.trim().toLowerCase();
    return list.filter((r) => !q || r.full_name.toLowerCase().includes(q)).map(toRepo);
  }

  async repo(fullName: string): Promise<Repo> {
    checkRepoName(fullName);
    return toRepo((await this.call('GET', `/repos/${fullName}`)) as ApiRepo);
  }

  /** Branch names of a repository, the default first. */
  async branches(fullName: string): Promise<string[]> {
    checkRepoName(fullName);
    const repo = await this.repo(fullName);
    const list = (await this.call('GET', `/repos/${fullName}/branches?per_page=100`)) as { name: string }[];
    const names = list.map((b) => b.name);
    if (!names.includes(repo.defaultBranch)) return names.length ? names : [repo.defaultBranch];
    return [repo.defaultBranch, ...names.filter((n) => n !== repo.defaultBranch)];
  }

  /** A new repository on the owner's account (or an organisation of theirs), private unless asked. */
  async createRepo(name: string, opts: { private?: boolean; description?: string; org?: string } = {}): Promise<Repo> {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) throw new TubError(400, 'a repository name uses letters, digits, ., - and _');
    const at = opts.org ? `/orgs/${encodeURIComponent(opts.org)}/repos` : '/user/repos';
    const r = (await this.call('POST', at, { name, private: opts.private ?? true, description: opts.description, auto_init: false })) as ApiRepo;
    return { ...toRepo(r), empty: true };
  }

  async addHook(fullName: string, url: string): Promise<number> {
    checkRepoName(fullName);
    const r = (await this.call('POST', `/repos/${fullName}/hooks`, {
      name: 'web',
      active: true,
      events: HOOK_EVENTS,
      config: { url, content_type: 'json', secret: this.saved?.hookSecret, insecure_ssl: '0' },
    })) as { id: number };
    return r.id;
  }

  /** Makes an existing webhook report the events tubd uses now (hooks from before previews report pushes only). */
  async updateHook(fullName: string, id: number): Promise<void> {
    checkRepoName(fullName);
    await this.call('PATCH', `/repos/${fullName}/hooks/${id}`, { events: HOOK_EVENTS, active: true });
  }

  /** The open pull requests into `base`, newest first. */
  async pulls(fullName: string, base: string): Promise<Pull[]> {
    checkRepoName(fullName);
    const out: Pull[] = [];
    for (let page = 1; page <= 5; page++) {
      const list = (await this.call('GET', `/repos/${fullName}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100&page=${page}`)) as ApiPull[];
      for (const p of list) {
        const head = p.head?.repo?.full_name ?? '';
        out.push({
          number: p.number,
          title: p.title ?? '',
          sha: p.head?.sha ?? '',
          branch: p.head?.ref ?? '',
          author: p.user?.login ?? '',
          url: p.html_url ?? '',
          fork: head.toLowerCase() !== fullName.toLowerCase(),
          draft: p.draft === true,
        });
      }
      if (list.length < 100) break;
    }
    return out;
  }

  /**
   * How `head` (a branch or a commit) stands to `base`: how many commits it
   * has that base lacks, and the commit where the two parted.
   */
  async compare(fullName: string, base: string, head: string): Promise<{ ahead: number; base?: { sha: string; at: string } }> {
    checkRepoName(fullName);
    const r = (await this.call('GET', `/repos/${fullName}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`)) as { ahead_by?: number; merge_base_commit?: { sha?: string; commit?: { committer?: { date?: string } } } };
    const sha = r.merge_base_commit?.sha;
    const at = r.merge_base_commit?.commit?.committer?.date;
    return { ahead: r.ahead_by ?? 0, ...(sha && at ? { base: { sha, at } } : {}) };
  }

  /** One pull request: whether it is open, and when it was merged or closed. */
  async pull(fullName: string, number: number): Promise<{ open: boolean; mergedAt?: string; closedAt?: string }> {
    checkRepoName(fullName);
    const p = (await this.call('GET', `/repos/${fullName}/pulls/${number}`)) as ApiPull;
    return { open: p.state === 'open', ...(p.merged_at ? { mergedAt: p.merged_at } : {}), ...(p.closed_at ? { closedAt: p.closed_at } : {}) };
  }

  /** The last merged pull request from a branch of the repository itself, with the commit it merged. */
  async mergedPull(fullName: string, branch: string): Promise<{ number: number; url: string; sha: string; mergedAt: string } | undefined> {
    checkRepoName(fullName);
    const list = (await this.call('GET', `/repos/${fullName}/pulls?state=closed&sort=updated&direction=desc&per_page=20&head=${encodeURIComponent(`${fullName.split('/')[0]}:${branch}`)}`)) as ApiPull[];
    const p = list.filter((x) => x.merged_at).sort((a, b) => b.merged_at!.localeCompare(a.merged_at!))[0];
    return p && { number: p.number, url: p.html_url ?? '', sha: p.head?.sha ?? '', mergedAt: p.merged_at! };
  }

  /**
   * The branches with commits `followed` lacks, the last changed first, at
   * most `max`. One whose pull request was merged is left out even when a
   * squash keeps its own commits off the followed branch.
   */
  async waiting(fullName: string, followed: string, max = 30): Promise<{ name: string; sha: string; at: string; subject: string }[]> {
    checkRepoName(fullName);
    const [owner, name] = fullName.split('/');
    interface Refs { nodes: { name: string; target?: { oid?: string; committedDate?: string; messageHeadline?: string }; associatedPullRequests?: { nodes: { headRefOid: string }[] } }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
    const all: { name: string; sha: string; at: string; subject: string }[] = [];
    let after: string | null = null;
    for (let page = 0; page < 5; page++) {
      const r = (await this.graphql(BRANCHES, { owner, name, after })) as { repository?: { refs?: Refs } };
      const refs: Refs | undefined = r.repository?.refs;
      if (!refs) break;
      for (const n of refs.nodes) {
        const sha = n.target?.oid;
        if (!sha || !n.target?.committedDate || n.name === followed) continue;
        if (n.associatedPullRequests?.nodes.some((p) => p.headRefOid === sha)) continue;
        all.push({ name: n.name, sha, at: n.target.committedDate, subject: n.target.messageHeadline ?? '' });
      }
      if (!refs.pageInfo.hasNextPage) break;
      after = refs.pageInfo.endCursor;
    }
    const newest = all.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, max);
    if (!newest.length) return [];
    // One question for all of them: how many commits each has that the followed branch lacks.
    const query = `query($owner:String!,$name:String!,$ref:String!,${newest.map((_, i) => `$h${i}:String!`).join(',')}){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){${newest.map((_, i) => `b${i}:compare(headRef:$h${i}){aheadBy}`).join(' ')}}}}`;
    const vars = Object.fromEntries(newest.map((b, i) => [`h${i}`, b.sha]));
    const c = (await this.graphql(query, { owner, name, ref: `refs/heads/${followed}`, ...vars })) as { repository?: { ref?: Record<string, { aheadBy: number } | null> | null } };
    return newest.filter((_, i) => (c.repository?.ref?.[`b${i}`]?.aheadBy ?? 1) > 0);
  }

  private async graphql(query: string, variables: Record<string, unknown>): Promise<unknown> {
    const r = (await this.call('POST', '/graphql', { query, variables })) as { data?: unknown; errors?: { message: string }[] };
    if (!r.data) throw new GitHubError(502, `GitHub said: ${r.errors?.[0]?.message ?? 'nothing'}`);
    return r.data;
  }

  async removeHook(fullName: string, id: number): Promise<void> {
    checkRepoName(fullName);
    await this.call('DELETE', `/repos/${fullName}/hooks/${id}`).catch((e: unknown) => {
      if (e instanceof GitHubError && e.status === 404) return; // already gone
      throw e;
    });
  }

  /** Whether a webhook delivery is really from GitHub, signed with this instance's secret. */
  verifyHook(body: Buffer, signature: string | undefined): boolean {
    if (!this.saved || !signature?.startsWith('sha256=')) return false;
    const want = Buffer.from(`sha256=${createHmac('sha256', this.saved.hookSecret).update(body).digest('hex')}`);
    const got = Buffer.from(signature);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  /**
   * Environment that lets git reach GitHub as the owner: the token as an
   * HTTP header for github.com only, through git's environment config.
   */
  gitEnv(): Record<string, string> {
    const token = this.saved?.token;
    if (!token) return {};
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.${this.web}/.extraheader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    };
  }

  /** The expiry GitHub last gave for a token. */
  private expiry?: { token: string; at: string };

  async projectStar() {
    const account = this.saved;
    if (!account) return { connected: false };
    try {
      const response = await this.call('GET', '/user/starred/New-Kringster/shebang-tubs', undefined, account.token);
      return { connected: true, login: account.login, starred: response === undefined };
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return { connected: true, login: account.login, starred: false };
      // A fine-grained token may lack star access, or the saved token may have expired.
      // Use GitHub's public list by immutable account ID, without sending credentials.
      const starred = await this.publicStar(account.id).catch(() => null);
      return { connected: true, login: account.login, starred };
    }
  }

  private async publicStar(id: number): Promise<boolean | null> {
    const signal = AbortSignal.timeout(5000);
    for (let page = 1; page <= 3; page++) {
      const response = await this.fetch(`${this.api}/user/${id}/starred?per_page=100&page=${page}`, {
        signal, redirect: 'error', headers: { 'user-agent': 'shebang-tubs' },
      });
      if (!response.ok) return null;
      const stars = await response.json();
      if (!Array.isArray(stars)) return null;
      if (stars.some(repo => repo.full_name?.toLowerCase() === 'new-kringster/shebang-tubs')) return true;
      if (!response.headers.get('link')?.includes('rel="next"')) return false;
    }
    return null;
  }

  private async call(method: string, at: string, body?: unknown, token = this.requireToken()): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetch(`${this.api}${at}`, {
        method,
        ...(at.startsWith('/user/starred/') ? { signal: AbortSignal.timeout(5000), redirect: 'error' as const } : {}),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'shebang-tubs',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      throw new GitHubError(502, `could not reach GitHub: ${(err as Error).message}`);
    }
    if (token === this.saved?.token) {
      this.refusedToken = res.status === 401 ? token : undefined;
      this.heardAt = Date.now();
    }
    const exp = tokenExpiry(res.headers.get('github-authentication-token-expiration'));
    if (exp) {
      this.expiry = { token, at: exp };
      if (this.saved?.token === token && this.saved.expiresAt !== exp) {
        this.saved.expiresAt = exp;
        await writeFile(this.file, JSON.stringify(this.saved, null, 2) + '\n', { mode: 0o600 }).catch(() => undefined);
      }
    }
    if (res.status === 204) return undefined;
    const data = (await res.json().catch(() => ({}))) as { message?: string; errors?: { message?: string }[] };
    if (!res.ok) {
      const why = [data.message, ...(data.errors ?? []).map((e) => e.message)].filter(Boolean).join(': ');
      if (res.status === 401) throw new GitHubError(401, 'GitHub refused the token: connect GitHub again');
      if (res.status === 404) throw new GitHubError(404, `GitHub has no ${at.split('?')[0]} this account can see`);
      throw new GitHubError(res.status === 422 ? 409 : 502, `GitHub: ${why || `HTTP ${res.status}`}`);
    }
    return data;
  }

  private async form(url: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await this.fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'shebang-tubs' },
      body: new URLSearchParams(fields).toString(),
    });
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  }
}

/** owner/name, as GitHub spells repositories. */
export const REPO_NAME = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

export function checkRepoName(fullName: string): void {
  if (!REPO_NAME.test(fullName)) throw new TubError(400, 'a repository is owner/name, such as braven/notes');
}

function toRepo(r: ApiRepo): Repo {
  return {
    fullName: r.full_name,
    private: r.private,
    defaultBranch: r.default_branch ?? 'main',
    cloneUrl: r.clone_url,
    htmlUrl: r.html_url,
    ...(r.pushed_at ? { pushedAt: r.pushed_at } : {}),
    ...(r.description ? { description: r.description } : {}),
    ...(r.size === 0 ? { empty: true } : {}),
    ...(typeof r.permissions?.push === 'boolean' ? { push: r.permissions.push } : {}),
  };
}

/** GitHub's token expiry header ("2026-12-31 00:00:00 UTC", or with an offset such as -0700) as ISO, or undefined. */
export function tokenExpiry(h: string | null): string | undefined {
  const m = h && /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) (UTC|[+-]\d{4})$/.exec(h.trim());
  if (!m) return undefined;
  const zone = m[3] === 'UTC' ? 'Z' : `${m[3]!.slice(0, 3)}:${m[3]!.slice(3)}`;
  const t = Date.parse(`${m[1]}T${m[2]}${zone}`);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}
