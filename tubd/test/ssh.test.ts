// Who may open which machine, and that the certificates say so (src/ssh.ts).
// Real logins are in test/ssh-docker.ts.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { registry } from '../src/actions/catalog/index.ts';
import type { CallCtx } from '../src/actions/registry.ts';
import type { HandlerDeps } from '../src/api.ts';
import { run } from '../src/run.ts';
import { AgentSsh } from '../src/ssh.ts';

let root: string, n = 0, ssh: AgentSsh, dir: string;
const keys: string[] = [];
const hostKey = (c: string) => `ssh-ed25519 ${c.repeat(68)}`;
const facts = (name: string, more = {}) => ({
  id: Buffer.from(name.padEnd(8, '.')).toString('hex').slice(0, 16), name, user: 'braven', os: 'linux', kind: 'server', root: false, docker: false, sshd: true,
  port: 22, addresses: ['192.168.1.20'], hostKeys: [hostKey(name[0]!)], ...more,
});
const id = (name: string) => facts(name).id;
const names = (...ids: string[]) => ids.map((x) => ({ id: x, name: x }));
const refused = (status: number) => (e: unknown) => (e as { status: number }).status === status;

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tubd-ssh-'));
  for (const k of ['a', 'b', 'c']) {
    await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(root, k)]);
    keys.push((await run('cat', [path.join(root, `${k}.pub`)])).split(' ').slice(0, 2).join(' '));
  }
});
after(() => rm(root, { recursive: true, force: true }));
beforeEach(async () => { ssh = new AgentSsh((dir = path.join(root, `s${n++}`))); await ssh.init(); });

async function two() {
  await ssh.enroll('a1', keys[0]!, facts('alpha'));
  await ssh.enroll('b1', keys[1]!, facts('beta'));
  await ssh.allow('a1');
  await ssh.allow('b1');
}
async function read(certificate: string) {
  const file = path.join(root, `cert-${n++}.pub`);
  await writeFile(file, certificate);
  return run('ssh-keygen', ['-L', '-f', file]);
}

describe('SSH between machines', () => {
  it('opens nothing until the owner allows the agent', async () => {
    assert.equal((await ssh.enroll('a1', keys[0]!, facts('alpha'))).state, 'waiting');
    await ssh.enroll('b1', keys[1]!, facts('beta'));
    await ssh.allow('b1');
    await assert.rejects(ssh.certificate('a1', 'beta'), refused(403));
    // Nor can an allowed agent be sent to a machine nobody let in.
    await assert.rejects(ssh.certificate('b1', 'alpha'), refused(404));
    assert.deepEqual(ssh.view(names('a1', 'b1')).machines.map((m) => [m.name, m.waiting]), [['beta', false], ['alpha', true]]);
  });

  it('says which machines run Tubs, by address or by name', async () => {
    await ssh.enroll('a1', keys[0]!, facts('alpha', { addresses: ['100.64.0.1', '192.168.1.20'] }));
    await ssh.enroll('b1', keys[1]!, facts('beta', { addresses: ['100.64.0.2'] }));
    const on = (...hosts: string[]) => ssh.view(names('a1', 'b1'), hosts.map((host, i) => ({ id: i ? `w${i}` : 'here', host })))
      .machines.map((m) => m.instance);
    assert.deepEqual(on('100.64.0.1', 'Beta.example.ts.net'), ['here', 'w1']);
    assert.deepEqual(on('localhost', '100.64.0.9'), [undefined, undefined]);
    assert.ok(!JSON.stringify(ssh.view(names('a1', 'b1'))).includes('100.64'), 'addresses stay on the server');
  });

  it('then SSH is on both ways and sudo is off', async () => {
    await two();
    const v = ssh.view(names('a1', 'b1'));
    assert.deepEqual(v.agents.map((a) => a.access), [{ [id('beta')]: { ssh: true, sudo: false } }, { [id('alpha')]: { ssh: true, sudo: false } }]);
    const text = await read((await ssh.certificate('a1', 'beta')).certificate);
    assert.match(text, new RegExp(`Principals:\\s+tubs-${id('beta')}\\s+Critical Options:\\s+force-command`));
    assert.match(text, /no-new-privs/);
    assert.doesNotMatch(text, new RegExp(id('alpha')));
  });

  it('sudo brings SSH with it, and goes with it', async () => {
    await two();
    await ssh.set('a1', id('beta'), { ssh: false });
    await assert.rejects(ssh.certificate('a1', 'beta'), refused(403));
    assert.deepEqual(await ssh.set('a1', id('beta'), { sudo: true }), { ssh: true, sudo: true });
    assert.doesNotMatch(await read((await ssh.certificate('a1', 'beta')).certificate), /force-command/);
    assert.deepEqual(await ssh.set('a1', id('beta'), { ssh: false }), { ssh: false, sudo: false });
    // The other direction is its own.
    assert.equal((await ssh.certificate('b1', 'alpha')).sudo, false);
  });

  it('keeps an account that is root closed until the owner opens it', async () => {
    await two();
    await ssh.enroll('c1', keys[2]!, facts('tower', { root: true, user: 'root' }));
    await ssh.allow('c1');
    await assert.rejects(ssh.certificate('a1', 'tower'), refused(403));
    assert.deepEqual(await ssh.set('a1', id('tower'), { ssh: true }), { ssh: true, sudo: true });
    assert.deepEqual(await ssh.set('a1', id('tower'), { sudo: false }), { ssh: false, sudo: false });
  });

  it('a stranger can neither replace a known machine nor inherit its place', async () => {
    await two();
    await assert.rejects(ssh.enroll('x', keys[2]!, facts('alpha', { hostKeys: [hostKey('x')] })), refused(409));
    // The host keys are public, so matching them only gets it as far as waiting.
    const said = await ssh.enroll('x', keys[2]!, facts('alpha', { hostKeys: [hostKey('a'), hostKey('x')], addresses: ['203.0.113.9'] }));
    assert.equal(said.state, 'waiting');
    const pass = await ssh.certificate('b1', 'alpha');
    assert.deepEqual([pass.addresses, pass.hostKeys], [['192.168.1.20'], [hostKey('a')]]);
  });

  it('signing in again keeps its place and rules; moving machine does not', async () => {
    await two();
    await ssh.set('a1', id('beta'), { sudo: true });
    assert.equal((await ssh.enroll('a2', keys[0]!, facts('alpha'), { previous: 'a1' })).state, 'on');
    await ssh.forget('a1');
    assert.equal((await ssh.certificate('a2', 'beta')).sudo, true);
    assert.equal((await ssh.enroll('a2', keys[0]!, facts('gamma'))).state, 'waiting');
    await assert.rejects(ssh.certificate('a2', 'beta'), refused(403));
  });

  it('a removed machine stays away until the owner allows it again', async () => {
    await two();
    await ssh.set('b1', id('alpha'), { sudo: true });
    await ssh.removeMachine(id('beta'));
    await assert.rejects(ssh.certificate('a1', 'beta'), refused(404));
    await assert.rejects(ssh.certificate('b1', 'alpha'), refused(403));
    // The tool keeping itself current doesn't bring it back.
    assert.equal((await ssh.enroll('b1', keys[1]!, facts('beta'), { auto: true })).state, 'off');
    const v = ssh.view(names('a1', 'b1'));
    assert.deepEqual(v.machines.map((m) => m.name), ['alpha']);
    assert.deepEqual(v.agents[1], { id: 'b1', name: 'b1', was: 'beta', state: 'off', access: {} });
    await ssh.allow('b1');
    assert.equal((await ssh.certificate('b1', 'alpha')).sudo, false, 'its old sudo is gone');
    // Asked for on the machine, it waits like a new one.
    await ssh.removeMachine(id('beta'));
    assert.equal((await ssh.enroll('b1', keys[1]!, facts('beta'))).state, 'waiting');
  });

  it('keeps itself current: a new address counts, another machine does not', async () => {
    await two();
    assert.equal((await ssh.enroll('b1', keys[1]!, facts('beta', { addresses: ['192.168.1.77'] }), { auto: true })).state, 'on');
    assert.deepEqual((await ssh.certificate('a1', 'beta')).addresses, ['192.168.1.77']);
    await assert.rejects(ssh.enroll('b1', keys[1]!, facts('gamma'), { auto: true }), refused(409));
    assert.equal((await ssh.certificate('b1', 'alpha')).machine, 'alpha');
    // One nobody set up waits, as at sign-in.
    assert.equal((await ssh.enroll('c1', keys[2]!, facts('gamma'), { auto: true })).state, 'waiting');
  });

  it('gives two machines of one name different names', async () => {
    await two();
    await ssh.enroll('c1', keys[2]!, facts('gamma', { name: 'beta' }));
    await ssh.allow('c1');
    assert.equal((await ssh.certificate('a1', 'beta-2')).id, id('gamma'));
  });

  it('refuses what could reach ssh as an option or a second line', async () => {
    for (const bad of [{ name: '-oProxyCommand=x' }, { user: '-lroot' }, { addresses: ['-p'] }, { addresses: ['evil.example'] }, { hostKeys: [`${hostKey('a')}\nx`] }, { id: '../ca' }, { port: '22' }])
      await assert.rejects(ssh.enroll('a1', keys[0]!, facts('alpha', bad)), refused(400), JSON.stringify(bad));
    await assert.rejects(ssh.enroll('a1', `${keys[0]}\n${keys[1]}`, facts('alpha')), refused(400));
  });

  it('survives a restart, with the authority private', async () => {
    await two();
    const again = new AgentSsh(dir);
    await again.init();
    assert.equal((await again.certificate('a1', 'beta')).machine, 'beta');
    assert.equal((await stat(path.join(dir, 'ssh', 'ca'))).mode & 0o777, 0o600);
    assert.equal((await stat(path.join(dir, 'ssh'))).mode & 0o777, 0o700);
  });

  it('only the owner opens anything, whatever access agents have', async () => {
    await two();
    const deps = { ssh, agents: { list: () => names('a1', 'b1') } } as unknown as HandlerDeps;
    const agent = { caller: { kind: 'key', agent: { id: 'a1', name: 'a1' } } } as unknown as CallCtx;
    const owner = { caller: { kind: 'owner', session: 's' } } as unknown as CallCtx;
    const call = async (action: string, input: object, ctx: CallCtx) => registry.get(action)!.run(input as never, ctx, deps);
    for (const [action, input] of [['ssh.set', { id: 'a1', machine: id('beta'), sudo: true }], ['ssh.allow', { id: 'a1' }], ['ssh.machine.remove', { id: id('beta') }]] as const) {
      await assert.rejects(call(action, input, agent), refused(403), action);
      await assert.doesNotReject(call(action, input, owner), action);
    }
  });
});
