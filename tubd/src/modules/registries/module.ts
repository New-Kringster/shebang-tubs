// Private registry access: the logins Tubs pulls private images with.
import { defineModule } from 'tubd/module';
import { registryActions } from './actions.ts';
import { Registries, type DockerLogin } from './registries.ts';

/** Runs docker with a password on stdin, and says which config file its other docker commands read. */
export interface DockerAccess { run: DockerLogin; config: string }

const open = (ctx: { use<T>(name: string): T; path(name: string): string }): Registries => {
  const docker = ctx.use<DockerAccess>('docker-login');
  return new Registries(ctx.path('registries.json'), docker.run, docker.config);
};

export default defineModule<Registries>({
  id: 'registries',
  title: 'Private registry access',
  about: 'Use saved logins to download private images for your apps',
  actions: registryActions,
  older: ['registries.json'],
  async start(ctx) {
    const registries = open(ctx);
    // Docker's config lives in Tubs' container, which is made anew.
    await registries.apply();
    ctx.onStop(() => registries.withdraw());
    return registries;
  },
  // A Tubs that was killed left them there, if its container is still the same.
  clear: (ctx) => open(ctx).withdraw(),
  losing: ({ saved }) => (saved ? `${saved} ${saved === 1 ? 'login' : 'logins'}` : undefined),
  without: 'will stay saved, but apps that need to download private images won’t deploy or update.',
});
