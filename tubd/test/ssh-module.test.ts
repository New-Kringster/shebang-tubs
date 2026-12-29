// SSH for agents as a module: off, nothing opens and nothing is forgotten, and no agent turns it back on.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import type { CallCtx } from '../src/actions/registry.ts';
import { registry } from '../src/actions/catalog/index.ts';
import { AgentKeys } from '../src/agents.ts';
import type { HandlerDeps } from '../src/api.ts';
import type { TubError } from '../src/errors.ts';
import { ModuleHost } from '../src/modules/host.ts';
import module from '../src/modules/ssh/module.ts';
import { run } from '../src/run.ts';

let root: string, made = 0;
const keys: string[] = [], opened: ModuleHost[] = [];
const facts = (name: string, more = {}) => ({
  id: Buffer.from(name.padEnd(8, '.')).toString('hex').slice(0, 16), name, user: 'braven', os: 'linux', kind: 'server', root: false, docker: false, sshd: true,
  port: 22, addresses: ['192.168.1.20'], hostKeys: [`ssh-ed25519 ${name[0]!.repeat(68)}`], ...more,
});
const refused = (status: number, words = /./) => (e: unknown) => (e as TubError).status === status && words.test((e as TubError).message);
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tubd-ssh-module-'));
  for (const k of ['a', 'b']) {
    await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, k)]);
    keys.push((await readFile(path.join(root, `${k}.pub`), 'utf8')).split(' ').slice(0, 2).join(' '));
  }
});
after(async () => {
  await Promise.all(opened.map((m) => m.close().catch(() => undefined)));
  await rm(root, { recursive: true, force: true });
});

const owner = { by: 'owner', caller: { kind: 'owner', session: 's' } } as unknown as CallCtx;
const agent = (id: string) => ({ by: 'agent', caller: { kind: 'key', agent: { id, name: id } } }) as unknown as CallCtx;

/** Two agents, each allowed on a machine of its own. */
async function tubs(state = path.join(root, `s${made++}`)) {
  await mkdir(state, { recursive: true });
  const agents = new AgentKeys(state);
  await agents.init();
  const modules = new ModuleHost({ stateDir: state, registry, services: { agents: agents.roster, 'tubs-places': () => [{ id: 'here', host: 'alpha.lan' }] } });
  opened.push(modules);
  await modules.init([module]);
  const deps = { modules, agents } as unknown as HandlerDeps;
  const act = async (id: string, input: object, ctx: CallCtx): Promise<any> => registry.get(id)!.run(input as never, ctx, deps);
  const join = async (name: string, key: string) => {
    const { key: token, id } = (await agents.signIn((await agents.connectCode()).code, name))!;
    await act('ssh.enroll', { publicKey: key, machine: facts(name) }, agent(id));
    await act('ssh.allow', { id }, owner);
    return { id, token };
  };
  const saved = async () => JSON.parse(await readFile(path.join(state, 'ssh', 'access.json'), 'utf8')) as { agents: object };
  return { state, agents, modules, act, join, saved };
}

it('off, no agent opens a machine, and who may go where is kept', async () => {
  const t = await tubs(), a = await t.join('alpha', keys[0]!);
  assert.equal(t.modules.list()[0]!.losing, undefined, 'one machine: there is nowhere to go');
  const b = await t.join('beta', keys[1]!);
  await t.act('ssh.set', { id: a.id, machine: facts('beta').id, sudo: true }, owner);
  assert.equal(t.modules.list()[0]!.losing, '2 agents');
  assert.equal((await t.act('ssh.certificate', { machine: 'beta' }, agent(a.id))).sudo, true);
  assert.equal((await t.act('ssh.list', {}, owner)).machines.find((m: { name: string }) => m.name === 'alpha').instance, 'here');

  await t.act('module.set', { id: 'ssh', on: false }, owner);
  await assert.rejects(t.act('ssh.certificate', { machine: 'beta' }, agent(a.id)), refused(409, /^SSH for agents is off\. Only the owner can turn it on, in Settings\.$/));
  await t.act('module.set', { id: 'ssh', on: true }, owner);
  assert.equal((await t.act('ssh.certificate', { machine: 'beta' }, agent(a.id))).sudo, true);
  assert.equal((await t.act('ssh.self', {}, agent(b.id))).machines[0].sudo, false);
});

it('only the owner opens anything, whatever access agents have', async () => {
  const t = await tubs(), a = await t.join('alpha', keys[0]!);
  await t.join('beta', keys[1]!);
  const beta = facts('beta').id;
  for (const [action, input] of [['ssh.set', { id: a.id, machine: beta, sudo: true }], ['ssh.allow', { id: a.id }], ['ssh.machine.remove', { id: beta }]] as const) {
    await assert.rejects(t.act(action, input, agent(a.id)), refused(403), action);
    await assert.doesNotReject(t.act(action, input, owner), action);
  }
});

it('an agent can turn it off or try a failed start again, but not turn it on', async () => {
  const t = await tubs(), a = await t.join('alpha', keys[0]!);
  await t.act('module.set', { id: 'ssh', on: false }, agent(a.id));
  await assert.rejects(t.act('module.set', { id: 'ssh', on: true }, agent(a.id)), refused(403, /owner/));
  assert.equal(t.modules.list()[0]!.state, 'off');
  await t.act('module.set', { id: 'ssh', on: true }, owner);
  await t.act('module.set', { id: 'ssh', on: true }, agent(a.id));
  assert.equal(t.modules.list()[0]!.state, 'on');
});

it('forgets an agent whose key is revoked, also one revoked while it was off', async () => {
  const t = await tubs(), a = await t.join('alpha', keys[0]!), b = await t.join('beta', keys[1]!);
  await t.act('agents.revoke', { id: a.id }, owner);
  assert.deepEqual(Object.keys((await t.saved()).agents), [b.id]);
  await t.modules.set('ssh', false);
  await t.act('agents.self.signout', {}, agent(b.id));
  assert.deepEqual(Object.keys((await t.saved()).agents), [b.id]);
  await t.modules.set('ssh', true);
  assert.deepEqual(Object.keys((await t.saved()).agents), []);
});

it('an agent signing in again takes its old place, known by its old key', async () => {
  const t = await tubs(), a = await t.join('alpha', keys[0]!);
  await t.join('beta', keys[1]!);
  const { id } = (await t.agents.signIn((await t.agents.connectCode()).code, 'alpha'))!;
  assert.equal((await t.act('ssh.enroll', { publicKey: keys[0]!, machine: facts('alpha'), previous: a.token }, agent(id))).state, 'on');
});

it('with permissions it can’t read it says so, and nothing is written over them', async () => {
  const state = path.join(root, 'damaged'), file = path.join(state, 'ssh', 'access.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{"machines":');
  const t = await tubs(state), [m] = t.modules.list();
  assert.deepEqual([m!.state, m!.reason], ['failed', 'The SSH permissions can’t be read (.tubd/ssh/access.json).']);
  await assert.rejects(t.act('ssh.list', {}, owner), refused(409));
  assert.equal(await readFile(file, 'utf8'), '{"machines":');
});
