import { actionsFor, s } from 'tubd/module';
import type { Registries } from './registries.ts';

const action = actionsFor<Registries>();
export const registryActions = [
  action({
    id: 'registries.list', method: 'GET', path: '/v1/registries', group: 'read',
    title: 'List registry logins', doc: 'The private registries tubd signs in to before pulling images: each host and user, never the password.',
    input: {},
    run: async (_i, _c, registries) => ({ registries: await registries.list() }),
  }),
  action({
    id: 'registries.set', method: 'PUT', path: '/v1/registries', group: 'settings', sensitive: true,
    title: 'Sign in to {host}', done: 'Signed in to {host}',
    doc: 'A login for a private registry (ghcr.io, registry.gitlab.com, docker.io for private Docker Hub images), so tubs can use its images. tubd checks it with the registry first and keeps it in its state folder (mode 600); reads never show the password. Again to change it.',
    input: { host: s.str('the registry: ghcr.io, registry.gitlab.com, docker.io, or host:port'), username: s.str('the user name'), password: s.str('the password or an access token with read access to packages') },
    run: (i, c, registries) => registries.set(i.host, i.username, i.password, c.by),
  }),
  action({
    id: 'registries.remove', method: 'DELETE', path: '/v1/registries/:host', group: 'settings',
    title: 'Forget the login for {host}', done: 'Forgot the login for {host}', doc: 'tubd stops signing in to the registry; images already pulled stay.',
    input: { host: s.str('the registry, as registries.list shows it') },
    run: (i, _c, registries) => registries.remove(i.host),
  }),
];
