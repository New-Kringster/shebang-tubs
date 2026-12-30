// Where tubs' code comes from besides an upload: the owner's GitHub account. The GitHub feature (src/modules/github/) puts
// it here while it is on. Without it the tubs that follow a repository keep running what they have, and nothing asks GitHub.
import { TubError } from './errors.ts';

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
export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** owner/name, as GitHub spells repositories. */
export const REPO_NAME = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

export function checkRepoName(fullName: string): void {
  if (!REPO_NAME.test(fullName)) throw new TubError(400, 'a repository is owner/name, such as braven/notes');
}

/** The account, as the core uses it for the tubs that follow a repository. */
export interface CodeAccount {
  readonly connected: boolean;
  readonly login: string | undefined;
  /** https://github.com, for links. */
  readonly webUrl: string;
  status(): GitHubStatus;
  /** Finds out whether GitHub still accepts the account. */
  check(): Promise<void>;
  /** Who commits that Tubs pushes are by. */
  identity(): Record<string, string>;
  /** Environment that lets git reach GitHub as the owner. */
  gitEnv(): Record<string, string>;
  repo(fullName: string): Promise<Repo>;
  pulls(fullName: string, base: string): Promise<Pull[]>;
  pull(fullName: string, number: number): Promise<{ open: boolean; mergedAt?: string; closedAt?: string }>;
  mergedPull(fullName: string, branch: string): Promise<{ number: number; url: string; sha: string; mergedAt: string } | undefined>;
  compare(fullName: string, base: string, head: string): Promise<{ ahead: number; base?: { sha: string; at: string } }>;
  /** The branches with commits `followed` lacks, the last changed first. */
  waiting(fullName: string, followed: string): Promise<{ name: string; sha: string; at: string; subject: string }[]>;
  addHook(fullName: string, url: string): Promise<number>;
  updateHook(fullName: string, id: number): Promise<void>;
  removeHook(fullName: string, id: number): Promise<void>;
  /** Whether a webhook delivery is really from GitHub. */
  verifyHook(body: Buffer, signature: string | undefined): boolean;
}

/** What the core offers whoever has the account. */
export interface CodeHostDesk {
  /** Gives the tubs the account to follow their repositories with. The returned function takes it back. */
  attach(account: CodeAccount): () => void;
  /** How many tubs follow a repository. */
  following(): Promise<number>;
}

export class CodeHost implements CodeHostDesk {
  /** The owner's account, while the GitHub feature is on. */
  account?: CodeAccount;
  /** Run when an account comes while Tubs already runs: pushes may have been missed. */
  attached?: () => void;
  readonly following: CodeHostDesk['following'];

  constructor(opts: Pick<CodeHostDesk, 'following'>) {
    this.following = opts.following;
  }

  attach(account: CodeAccount): () => void {
    this.account = account;
    this.attached?.();
    return () => {
      if (this.account === account) this.account = undefined;
    };
  }
}
