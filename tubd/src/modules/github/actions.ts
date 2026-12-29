import { TubError, actionsFor, s } from 'tubd/module';
import type { GitHub } from './github.ts';

/** What the GitHub actions work with. */
export interface GitHubFeature {
  github: GitHub;
  /** The tubs that follow a repository, as last counted. */
  following: number;
}

const action = actionsFor<GitHubFeature>();
export const githubActions = [
  action({
    id: 'github.star', method: 'GET', path: '/v1/github/star', group: 'owner',
    title: 'Check the project star', doc: 'Whether the connected GitHub account stars New-Kringster/shebang-tubs. Read only.',
    input: {}, run: (_i, _c, { github }) => github.projectStar(),
  }),
  action({
    id: 'github.get', method: 'GET', path: '/v1/github', group: 'read',
    title: 'Show GitHub', doc: 'The GitHub connection: {connected, login?, refused?, device, pending?, error?}. `refused` means GitHub no longer accepts the account: the owner connects it again.',
    input: {},
    run: async (_i, _c, { github }) => {
      await github.check();
      return github.status();
    },
  }),
  action({
    id: 'github.connect', method: 'POST', path: '/v1/github/connect', group: 'settings',
    title: 'Connect GitHub', done: 'Started connecting GitHub', doc: 'One-click GitHub: -> {pending: {userCode, verificationUri}} for a person; connects by itself once approved.',
    input: {},
    run: (_i, _c, { github }) => github.startDevice(),
  }),
  action({
    id: 'github.connect.cancel', method: 'DELETE', path: '/v1/github/connect', group: 'settings',
    title: 'Stop connecting GitHub', done: 'Stopped connecting GitHub', doc: 'Stops waiting for the one-click approval.',
    input: {},
    run: (_i, _c, { github }) => {
      github.cancel();
      return github.status();
    },
  }),
  action({
    id: 'github.token', method: 'PUT', path: '/v1/github/token', group: 'settings',
    title: 'Connect GitHub with a token', done: 'Connected GitHub with a token', doc: 'Connects GitHub with a personal access token instead.',
    input: { token: s.str('a GitHub token') },
    run: (i, _c, { github }) => github.useToken(i.token),
  }),
  action({
    id: 'github.disconnect', method: 'DELETE', path: '/v1/github', group: 'settings', destructive: true,
    title: 'Disconnect GitHub', done: 'Disconnected GitHub', doc: 'Disconnects GitHub (tubs keep their code and stop following).',
    input: {},
    run: (_i, _c, { github }) => github.disconnect(),
  }),
  action({
    id: 'github.repos', method: 'GET', path: '/v1/github/repos', group: 'builds',
    title: 'List GitHub repositories', doc: 'The owner\'s repositories, filtered by q.',
    input: { q: s.opt(s.str('filter')) },
    run: (i, _c, { github }) => github.repos(i.q ?? ''),
  }),
  action({
    id: 'github.repo.create', method: 'POST', path: '/v1/github/repos', group: 'builds',
    title: 'Create a GitHub repository', done: 'Created a GitHub repository', doc: 'Creates one (private unless private: false).',
    input: { name: s.str('the new repository\'s name'), private: s.opt(s.bool('private, default true')), description: s.opt(s.str('a description')), org: s.opt(s.str('an organisation')) },
    run: (i, _c, { github }) => {
      if (!i.name.trim()) throw new TubError(400, 'name is required: the new repository\'s name');
      return github.createRepo(i.name.trim(), { private: i.private !== false, description: i.description || undefined, org: i.org || undefined });
    },
  }),
  action({
    id: 'github.branches', method: 'GET', path: '/v1/github/repos/:owner/:repo/branches', group: 'builds',
    title: 'List branches of {owner}/{repo}', doc: 'A repository\'s branches.',
    input: { owner: s.str('the owner'), repo: s.str('the repository') },
    run: (i, _c, { github }) => github.branches(`${i.owner}/${i.repo}`),
  }),
];
