// Private registry access as a module: off takes its logins out of Docker's config and nothing else, and forgets none.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import { registry } from '../src/actions/catalog/index.ts';
import type { CallCtx } from '../src/actions/registry.ts';
import { Activity } from '../src/activity.ts';
import { AgentKeys } from '../src/agents.ts';
import { createHandler, type HandlerDeps, type Store } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { TubError } from '../src/errors.ts';
import { InstanceSettings } from '../src/instance.ts';
import { ModuleHost } from '../src/modules/host.ts';
import registries from '../src/modules/registries/module.ts';

let dir: string, made = 0;
before(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-registries-module-')); });
after(() => rm(dir, { recursive: true, force: true }));

const auth = (user: string, password: string) => ({ auth: Buffer.from(`${user}:${password}`).toString('base64') });

/** Tubs' side of it: `docker login` writes the login into Docker's config, as the real one does. */
async function tubs(opts: { state?: string; login?: () => Promise<void>; drainMs?: number } = {}) {
  const state = opts.state ?? path.join(dir, String(++made)), config = path.join(state, 'docker', 'config.json');
  await mkdir(path.dirname(config), { recursive: true });
  const docker = async (): Promise<{ auths?: Record<string, unknown> } & Record<string, unknown>> => JSON.parse(await readFile(config, 'utf8').catch(() => '{}'));
  const run = async (args: string[], input: string) => {
    await opts.login?.();
    const was = await docker();
    await writeFile(config, JSON.stringify({ ...was, auths: { ...was.auths, [args[1]!]: auth(args[3]!, input) } }));
    return 'Login Succeeded';
  };
  const modules = new ModuleHost({ stateDir: state, registry, drainMs: opts.drainMs, services: { 'docker-login': { run, config } } });
  await modules.init([registries]);
  const act = (id: string, input: object = {}) => Promise.resolve(registry.get(id)!.run(input as never, { by: 'owner' } as unknown as CallCtx, { modules } as HandlerDeps)) as Promise<any>;
  const signIn = (host: string, username = 'braven', password = 'ghp_secret') => act('registries.set', { host, username, password });
  return { modules, act, signIn, docker, config, state };
}

it('off takes its logins out of Docker’s config and leaves the rest, and on puts them back', async () => {
  const t = await tubs();
  await writeFile(t.config, JSON.stringify({ currentContext: 'x', auths: { 'other.example.com': auth('someone', 'else') } }));
  await t.signIn('ghcr.io');
  await t.signIn('registry.gitlab.com');
  const { about, losing, without } = t.modules.list()[0]!;
  assert.deepEqual([about, losing, without], ['Use saved logins to download private images for your apps', '2 logins', 'will stay saved, but apps that need to download private images won’t deploy or update.']);

  assert.equal((await t.modules.set('registries', false)).state, 'off');
  assert.deepEqual(await t.docker(), { currentContext: 'x', auths: { 'other.example.com': auth('someone', 'else') } });
  await assert.rejects(t.act('registries.list'), (e: TubError) => e.status === 409 && /^Private registry access is off\./.test(e.message));
  await assert.rejects(t.signIn('docker.io'), (e: TubError) => e.status === 409);
  const file = path.join(t.state, 'registries.json');
  assert.match(await readFile(file, 'utf8'), /ghp_secret/, 'the logins are kept');
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  await t.modules.set('registries', true);
  assert.deepEqual(Object.keys((await t.docker()).auths!).sort(), ['ghcr.io', 'other.example.com', 'registry.gitlab.com']);
  assert.deepEqual((await t.act('registries.list')).registries.map((r: { host: string }) => r.host), ['ghcr.io', 'registry.gitlab.com']);
});

it('says how many logins there are, also right after a start and once one is forgotten', async () => {
  const t = await tubs();
  assert.deepEqual([t.modules.list()[0]!.losing, t.modules.list()[0]!.without], [undefined, undefined], 'with none it doesn’t ask');
  await t.signIn('ghcr.io');
  await t.signIn('docker.io');
  const again = await tubs({ state: t.state });
  assert.equal(again.modules.list()[0]!.losing, '2 logins');
  await again.act('registries.remove', { host: 'docker.io' });
  assert.equal(again.modules.list()[0]!.losing, '1 login');
});

it('a login someone else put in Docker’s config since then stays', async () => {
  const t = await tubs();
  await t.signIn('ghcr.io');
  await writeFile(t.config, JSON.stringify({ auths: { 'ghcr.io': auth('me', 'my own') } }));
  await t.modules.set('registries', false);
  assert.deepEqual((await t.docker()).auths, { 'ghcr.io': auth('me', 'my own') });
});

it('a sign-in that is still going on when it is turned off leaves nothing behind', async () => {
  let go!: () => void;
  const waiting = new Promise<void>((ok) => { go = ok; });
  const t = await tubs({ drainMs: 20, login: () => waiting });
  const signing = t.signIn('ghcr.io').then(() => 'saved', (e: Error) => e.message);
  await new Promise((r) => setTimeout(r, 20));
  const off = t.modules.set('registries', false);
  await new Promise((r) => setTimeout(r, 80));
  go();
  assert.equal(await signing, 'Private registry access is off. The login was not saved.');
  assert.equal((await off).state, 'off');
  assert.deepEqual((await t.docker()).auths, {});
  await assert.rejects(readFile(path.join(t.state, 'registries.json')), 'nothing was saved');
});

it('logins that a Tubs that was killed left in Docker’s config go when it starts with this off', async () => {
  const t = await tubs();
  await t.signIn('ghcr.io');
  await writeFile(path.join(t.state, 'modules.json'), JSON.stringify({ on: { registries: false } }));
  const again = await tubs({ state: t.state });
  for (let i = 0; i < 100 && Object.keys((await again.docker()).auths ?? {}).length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual((await again.docker()).auths, {});
  assert.equal(again.modules.list()[0]!.state, 'off');
});

it('logins that can’t be read are said, and never written over', async () => {
  const state = path.join(dir, String(++made)), file = path.join(state, 'registries.json');
  await mkdir(state, { recursive: true });
  await writeFile(file, '{"ghcr.io": {"username"');
  const t = await tubs({ state });
  const [view] = t.modules.list();
  assert.equal(view!.state, 'failed');
  assert.equal(view!.reason, 'The saved logins can’t be read (.tubd/registries.json).');
  await assert.rejects(t.signIn('ghcr.io'), (e: TubError) => e.status === 409);
  assert.equal(await readFile(file, 'utf8'), '{"ghcr.io": {"username"');
  // Off is still possible: there is nothing of it to take out.
  assert.equal((await t.modules.set('registries', false)).state, 'off');
});

it('an agent sees which registries there are, never a password, and one narrowed to apps can’t change them', async () => {
  const t = await tubs(), state = path.join(dir, 'api');
  await mkdir(state);
  const owner = new Auth(state), agents = new AgentKeys(state), settings = new InstanceSettings(state), activity = new Activity(state);
  await Promise.all([owner.init(), agents.init(), settings.init(), activity.init()]);
  const server = http.createServer(createHandler({ auth: owner, agents, settings, activity, modules: t.modules, store: { servicesConsent: () => ({}) } as unknown as Store,
    instance: { version: 'test', hostAddress: 'localhost', portRange: [20000, 20999] }, onboarding: { done: true, finish: async () => undefined } } as unknown as HandlerDeps));
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let headers: Record<string, string> = { 'x-tubd-csrf': '1' };
  const req = (method: string, p: string, body?: unknown, h = headers) => fetch(base + p, { method, headers: { ...h, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const setup = await req('POST', '/v1/setup', { username: 'braven', password: 'owner password 1' });
    headers = { ...headers, cookie: setup.headers.get('set-cookie')!.split(';')[0]! };
    assert.equal((await req('PUT', '/v1/registries', { host: 'ghcr.io', username: 'braven', password: 'ghp_secret' })).status, 200);
    await req('PUT', '/v1/access', { mode: 'scoped' });
    const login = agents.start('narrowed', 'http://localhost');
    await agents.approve(login.userCode, 'narrowed', { groups: ['apps'], secrets: true });
    const given = await agents.token(login.deviceCode);
    assert.ok(given.ok);
    const agent = { authorization: `Bearer ${given.key}` };
    const seen = await (await req('GET', '/v1/registries', undefined, agent)).text();
    assert.match(seen, /"host":"ghcr\.io","username":"braven"/);
    assert.doesNotMatch(seen, /ghp_secret/);
    assert.equal((await req('PUT', '/v1/registries', { host: 'docker.io', username: 'x', password: 'y' }, agent)).status, 403);
    assert.equal((await req('DELETE', '/v1/registries/ghcr.io', undefined, agent)).status, 403);
    assert.equal((await req('DELETE', '/v1/registries/ghcr.io')).status, 200);
    await t.modules.set('registries', false);
    const off = await req('GET', '/v1/registries', undefined, agent);
    assert.equal(off.status, 409);
    assert.match(await off.text(), /Private registry access is off/);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
