// GitHub: the owner's account, for the tubs that follow a repository. Off, they keep running what they have.
import { defineModule, type CodeHostDesk } from 'tubd/module';
import { githubActions, type GitHubFeature } from './actions.ts';
import { GitHub, type GitHubOptions } from './github.ts';

export default defineModule<GitHubFeature>({
  id: 'github',
  title: 'GitHub',
  about: 'Deploy apps when you push code to GitHub',
  actions: githubActions,
  older: ['github.json', 'github-login.json'],
  async start(ctx) {
    const code = ctx.use<CodeHostDesk>('code-host');
    const github = new GitHub(ctx.path, ctx.use<GitHubOptions>('github-app'));
    await github.init();
    const self: GitHubFeature = { github, following: 0 };
    const count = async () => { self.following = await code.following(); };
    ctx.onStop(() => github.close());
    ctx.onStop(code.attach(github));
    ctx.every(10_000, count);
    void count().catch((err: Error) => ctx.log(err.message));
    return self;
  },
  losing: ({ github, following }) => (github.connected && following ? `${following} ${following === 1 ? 'app' : 'apps'}` : undefined),
  without: 'will keep running, but pushes won’t deploy them. GitHub will stay connected.',
});
