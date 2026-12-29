// SSH between machines for real: two containers, each a computer with its own
// sshd and an owner who has passwordless sudo, plus one logged in as root. The
// real command line tool signs in on each, against tubd's real routes.
// Run: node test/ssh-docker.ts (needs Docker and ssh-keygen).
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentKeys } from '../src/agents.ts';
import { createHandler, type HandlerDeps } from '../src/api.ts';
import { run } from '../src/run.ts';
import { registry } from '../src/actions/catalog/index.ts';
import { ModuleHost } from '../src/modules/host.ts';
import type { SshFeature } from '../src/modules/ssh/actions.ts';
import sshModule from '../src/modules/ssh/module.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = await mkdtemp(path.join(os.tmpdir(), 'tubd-ssh-docker-'));
const tag = `tubs-ssh-${process.pid}`;
const step = (s: string) => console.log(`- ${s}`);
const docker = (...args: string[]) => run('docker', args);

const agents = new AgentKeys(root);
await agents.init();
const modules = new ModuleHost({ stateDir: root, registry, services: { agents: agents.roster, 'tubs-places': () => [] } });
await modules.init([sshModule]);
const running = () => modules.call(sshModule, (self: SshFeature) => self.ssh);
let ssh = await running();
const deps = { agents, modules, store: {}, auth: { check: () => undefined, checkKey: () => false }, web: { serve: () => false }, instance: { version: 'test' }, onboarding: {}, downloads: {} } as unknown as HandlerDeps;
const server = http.createServer(createHandler(deps));
const { code } = await agents.connectCode();

/** A command on a machine as its owner: its exit code and all it said. */
const on = (machine: string, user: string, command: string) =>
  docker('exec', '-u', user, '-e', `HOME=${user === 'root' ? '/root' : `/home/${user}`}`, `${tag}-${machine}`, 'sh', '-c', `{ ${command}\n} 2>&1; echo "exit $?"`);
const tubs = (machine: string, args: string, user = 'braven') => on(machine, user, `node /cli/src/cli.js ${args}`);

try {
  await run('docker', ['build', '-q', '-t', 'tubs-ssh-test:1', '-'], { input: `FROM node:22-bookworm-slim
RUN apt-get update -qq && apt-get install -y -qq openssh-server sudo >/dev/null && mkdir -p /run/sshd && rm -f /etc/ssh/ssh_host_* \\
 && useradd -m -s /bin/bash braven && usermod -p '*' braven && usermod -p '*' root && echo 'braven ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/braven
CMD ssh-keygen -A >/dev/null && head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \\n' > /etc/machine-id && exec /usr/sbin/sshd -De
` });
  await docker('network', 'create', tag);
  const gateway = (await docker('network', 'inspect', '-f', '{{(index .IPAM.Config 0).Gateway}}', tag)).trim();
  await new Promise<void>((done) => server.listen(0, gateway, done));
  const url = `http://${gateway}:${(server.address() as AddressInfo).port}`;
  const names = ['desk', 'shelf', 'tower'];
  await Promise.all(names.map((name) => docker('run', '-d', '--name', `${tag}-${name}`, '--hostname', name, '--network', tag, '-v', `${path.join(repo, 'cli')}:/cli:ro`, 'tubs-ssh-test:1')));
  await new Promise((r) => setTimeout(r, 1500));

  step('signing in sets a machine up, and opens nothing');
  for (const name of names) assert.match(await tubs(name, `login ${url} --connect ${code} --name agent@${name}`, name === 'tower' ? 'root' : 'braven'), /waiting for approval[^]*exit 0/);
  assert.match(await tubs('desk', 'ssh shelf whoami'), /not allowed this agent yet[^]*exit 255|not allowed this agent yet[^]*exit 1/);
  const byName = Object.fromEntries(agents.list().map((a) => [a.name.split('@')[1]!, a.id]));

  step('once allowed, each opens the other, as the owner and without sudo');
  for (const name of names) await ssh.allow(byName[name]!);
  assert.match(await tubs('desk', 'ssh shelf "hostname; whoami"'), /^shelf\nbraven\nexit 0/);
  assert.match(await tubs('shelf', 'ssh desk "hostname; whoami"'), /^desk\nbraven\nexit 0/);
  assert.match(await tubs('desk', 'ssh shelf sudo -n id -u'), /no new privileges[^]*exit 1/);
  assert.match(await on('desk', 'braven', 'echo "it\'s \\"here\\"" | node /cli/src/cli.js ssh shelf "cat > note"; node /cli/src/cli.js ssh shelf cat note; node /cli/src/cli.js ssh shelf exit 7'), /^it's "here"\nexit 7/);

  step('sudo, once the owner turns it on for that agent there');
  const machine = (name: string) => ssh.view(agents.list()).machines.find((m) => m.name === name)!.id;
  await ssh.set(byName.desk!, machine('shelf'), { sudo: true });
  await on('desk', 'braven', 'rm -f ~/.config/shebang-tubs/ssh/pass-*');
  assert.match(await tubs('desk', 'ssh shelf sudo -n id -u'), /^0\nexit 0/);
  assert.match(await tubs('shelf', 'ssh desk sudo -n id -u'), /no new privileges[^]*exit 1/);

  step('nobody runs setup: an agent from before SSH joins, and a new address is passed on');
  await ssh.forget(byName.shelf!);
  await on('shelf', 'braven', 'rm -r ~/.config/shebang-tubs/ssh ~/.ssh');
  assert.match(await tubs('shelf', 'status'), /Agent: [^]*Tubs added one line[^]*exit 0/);
  assert.match(await tubs('desk', 'ssh shelf whoami'), /^braven\nexit 0/, 'the certificate from before still opens it: same machine, same authority');
  assert.match(await tubs('shelf', 'ssh desk whoami'), /not allowed this agent yet[^]*exit 1/);
  await ssh.allow(byName.shelf!);
  assert.match(await tubs('shelf', 'ssh desk whoami'), /^braven\nexit 0/);
  await docker('network', 'create', `${tag}-2`);
  await docker('network', 'connect', `${tag}-2`, `${tag}-shelf`);
  const second = (await docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${tag}-2").IPAddress}}`, `${tag}-shelf`)).trim();
  assert.doesNotMatch(await tubs('shelf', 'status'), /Tubs added/);
  await on('desk', 'braven', 'rm -f ~/.config/shebang-tubs/ssh/pass-*');
  assert.ok((await ssh.certificate(byName.desk!, 'shelf')).addresses.includes(second));

  step('an account that is root stays closed until it is opened');
  assert.match(await tubs('desk', 'ssh tower whoami'), /has not given this agent SSH to tower[^]*exit 1/);
  await ssh.set(byName.desk!, machine('tower'), { ssh: true });
  assert.match(await tubs('desk', 'ssh tower whoami'), /^root\nexit 0/);

  step('turned off, nothing new opens, and turned on it is as it was');
  await modules.set('ssh', false);
  await on('desk', 'braven', 'rm -f ~/.config/shebang-tubs/ssh/pass-*');
  assert.match(await tubs('desk', 'ssh shelf whoami'), /SSH for agents is off\. Only the owner can turn it on[^]*exit 1/);
  await modules.set('ssh', true);
  ssh = await running();
  assert.match(await tubs('desk', 'ssh shelf sudo -n id -u'), /^0\nexit 0/);

  step('a certificate for one machine opens no other');
  const stolen = `cd ~/.config/shebang-tubs/ssh; node -e 'const f=require("fs");for(const n of f.readdirSync("."))if(/^pass-/.test(n)){const p=JSON.parse(f.readFileSync(n));if(p.machine==="shelf")f.writeFileSync("/tmp/c.pub",p.certificate)}'; ssh -F /dev/null -i id_ed25519 -o CertificateFile=/tmp/c.pub -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=no root@tower whoami`;
  assert.match(await on('desk', 'braven', stolen), /Permission denied[^]*exit 255/);

  step('a machine that answers with another host key is refused');
  await on('shelf', 'root', 'rm /etc/ssh/ssh_host_*; ssh-keygen -A >/dev/null; kill -HUP 1');
  await new Promise((r) => setTimeout(r, 700));
  assert.match(await tubs('desk', 'ssh shelf whoami'), /shelf did not answer[^]*exit 255/);

  step('off takes out the one line, and leaves the rest of the file');
  await on('desk', 'braven', 'echo "ssh-ed25519 AAAAmine me" >> ~/.ssh/authorized_keys');
  assert.match(await tubs('desk', 'ssh off'), /exit 0/);
  assert.equal(await on('desk', 'braven', 'cat ~/.ssh/authorized_keys'), 'ssh-ed25519 AAAAmine me\nexit 0\n');
  assert.doesNotMatch(await tubs('desk', 'status'), /Tubs added/, 'and it stays off');
  await ssh.set(byName.tower!, machine('desk'), { ssh: true });
  assert.match(await tubs('tower', 'ssh desk whoami', 'root'), /Permission denied[^]*exit 255/);
  console.log('ok');
} finally {
  await Promise.all(['desk', 'shelf', 'tower'].map((name) => docker('rm', '-f', `${tag}-${name}`).catch(() => undefined)));
  for (const net of [tag, `${tag}-2`]) await docker('network', 'rm', net).catch(() => undefined);
  server.close();
  await rm(root, { recursive: true, force: true });
}
